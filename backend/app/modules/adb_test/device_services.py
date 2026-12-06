"""设备服务面（§4.5 / §11.4.14 / D2）：CRUD + 按通路计划验证再入库 + 测试即拍 + 重连。

三条这里特有的口径：
- **先验证再入库**（§4.5 原文「先 adb connect 验证再入库」）：验证动作是
  `connect_plan(transport).verbs`，不是无条件 `adb connect`（D410 把这句话里的动词
  变成了按通路分派）。都要 getprop 拉得到机型。失败 → 422 `connect_failed` + 排错提示
  （那是人话，不是 500）。成功才 201 且落 last_state 首帧。
- **D412-a（翻案 1D 的 D14）：USB 写入口开放**，验证动作按 `connect_plan` 的 usb 格
  （枚举命中 + 状态 `ready` 即已验证，一个 `adb connect` 都不发）。`connect_type` 由
  `transport` **派生**，不再是客户端可自主表达的意图（见 `create_device_row`）。
- **删除前占用检测**（D167，已实现）：delete/purge 动数据前都查执行锁（occupied），
  被占 ⇒ 409 in_use（holder 按 adb:device:read 隐瞒）；purge 里锁检测在引用检测之前
  （物理约束优先）。「被 adb_case.default_device 引用」的 purge 拦截与 detach 仍在
  （引用完整性是 1A 起的老规矩）。引用数量与列表徽标同一次扫描（schemas 模块注释的
  「安全数字」口径）。
"""
from __future__ import annotations

import base64
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel
from sqlalchemy import func, select

from app.core.errors import ApiError, Page, paginate, paginate_page
from app.core.permissions import match_perm
from app.core.service import ServiceResult, ensure_project_access, service
from app.modules.adb_test import schemas
from app.modules.adb_test.case_services import _user_names
from app.modules.adb_test.models import STATUS_RECYCLED, AdbCase, AdbDevice
from app.modules.execution.adb_cli import (
    adb_devices,
    adb_disconnect,
    adb_executable,
    adb_getprop,
    adb_reconnect,
    adb_screencap,
)
from app.modules.execution.adb_connect import Plan, advisory_only, connect_plan
from app.modules.execution.adb_ensure import ensure_transport
from app.modules.execution.adb_lock import force_release, occupation_batch, occupied
from app.modules.execution.adb_probe import host_readings
from app.modules.execution.adb_state import (
    DeviceState,
    auth_hint,
    classify_state,
    parse_devices,
)
from app.shared.adb_risk import tcpip_cve_risk
from app.shared.filter_registry import FieldDecl, ListViewFilter, register
from app.shared.visibility import assert_row_visible, visible_clause

# 引用明细上限（notify/service.py:35、iam/role_services.py:34 同款尺）：count 全量照报，
# 明细只给前 REF_DETAIL_CAP 条，截了必须用 details_truncated 说出口。
REF_DETAIL_CAP = 20

# D224：设备卡片墙的可筛面（D47-a 三件套铺到设备页）。白名单只收 `adb_device` 上真实
# 存在的列：name / serial / connect_type / enabled / project_public / created_at /
# updated_at。刻意不进的四项，理由各自写明：
# - `state`（空闲/占用/离线）不是 SQL 列：占用一半在 Redis，本页已有自己的 Segmented
#   三档轴（含两阶段取数 + 超限大声报错）。把它再塞进条件组 = 两把尺子量同一个词；
# - `recycled` / `status` 是视图轴（回收站开关），进 UI 是「换个视图」不是「按属性筛」；
# - `owner_id` / `updated_by` 是裸 id：界面上没有人名可比，按 id 筛是给调用方用的；
# - `last_state` 是心跳 JSON 帧（机型/电量/在线），不是属性列。
#
# D410（§7）加 `transport`，显示名用「连接通路」而不是「连接方式」：后者已被
# `connect_type` 占着，且那句话是 AGENTS.md 冻结的诚实口径——两列同名会让「按连接方式筛」
# 出现两把尺子（裁定 D410-a 说的正是"一列两义"，反过来一名两列同样是要防的形状）。
# `hw_serial` 与 `last_state` 按计划继续不进白名单：前者是裸标识符（没有人按串号筛一整类
# 设备，精确找一台用 keyword/serial 就够），后者是 JSON 帧（进不了 WHERE，见上）。
ADB_DEVICE_LIST_FILTER = ListViewFilter(
    view_type="adb_device",
    label="设备管理",
    fields={
        "name": FieldDecl(AdbDevice.name, "text", "设备名", nullable=False),
        "serial": FieldDecl(AdbDevice.serial, "text", "连接地址", nullable=False),
        "connect_type": FieldDecl(AdbDevice.connect_type, "enum", "连接方式", nullable=False),
        "transport": FieldDecl(AdbDevice.transport, "enum", "连接通路", nullable=False),
        "enabled": FieldDecl(AdbDevice.enabled, "bool", "启用", nullable=False),
        "project_public": FieldDecl(AdbDevice.project_public, "bool", "项目内公开", nullable=False),
        "created_at": FieldDecl(AdbDevice.created_at, "time", "创建时间", nullable=False),
        "updated_at": FieldDecl(AdbDevice.updated_at, "time", "更新时间", nullable=False),
    },
    # 只搜人认得的东西：设备名。连接地址（serial/IP）不进去——没有人按 192.168. 找设备。
    keyword_fields=("name",),
)
register(ADB_DEVICE_LIST_FILTER)

# D47-b 步 5e 两阶段取数（state=occupied/idle）的 SQL 全集硬上限。超限**报错**而不是
# 只数本页：Redis 读数进不了 SQL，「筛完全集再数 total」的前提是全集取回；给不出真
# total 时宁可报错也不发一个「共 N 台」的说谎页脚（§三禁令，§五·实测前提 3）。
# 码取 400：这是「本次请求的筛选组合给不出真 total」，换更小的页/换个 state 就能重试，
# 不是条件头不满足的 412（仓内零处用 412，无先例）；本函数抛的就是 400
# state_filter_too_broad，测试钉的也是 400（test_d47b_adb_device_page.
# test_state_scan_cap_is_loud_error）——注释先前写 412 属漂，以代码与用例为准。
# 2000 = 单请求一次 mget + 一次全行取回的舒适区；真到了这个量级，缩小范围的出口是
# project（本查询本就锁死单项目）→ 这一页的数据形态本身需要人看一眼。
_STATE_SCAN_CAP = 2000


def _online_cond():
    """在线谓词 = `json_extract(last_state,'$.online') IS TRUE`（判据的**唯一**构造点）。

    `== True` 不是笔误：对 JSON 表达式它是 SQL 比较，不是 Python 真值比较。两种形态的
    渲染结果现跑核过（MySQL 8.4.13 dialect 编译）：`== True` → `json_extract(adb_device.
    last_state, '$.online') = true`（JSON 比较，只有 JSON true 命中；NULL 列/缺键交 NULL，
    作 WHERE 条件即被排除——正是「在线」全集该有的边界），`.is_(True)` 才是 `IS true`，
    `.is_not(True)` → `... IS NOT true`（_offline_cond 用）。`== True` 触发 ruff E712 的
    误报，故 noqa——把它「顺手改成」`= false` / `~(...)` 都是行为改变，见 _offline_cond。
    """
    return func.json_extract(AdbDevice.last_state, "$.online") == True  # noqa: E712


def _offline_cond():
    """离线谓词 = 在线取反的 **IS NOT TRUE** 形态，不是 `= false`，也不是 `NOT (= true)`。

    真库七行真值表（MySQL 8.4.13 现跑）：NULL 列 / 空对象 / 缺 online 键让 json_extract
    交出 SQL NULL，`= true` 对它们是 NULL 而非 0，`NOT NULL` 仍不为真——取反写法会把
    这批行**整批漏掉**（实测 `NOT (=true)` 命中 {false,null,数字1} 三行，`IS NOT TRUE`
    命中六行，`json_extract=false` 只命中 {false} 一行）。数字 1 也算离线——与前端
    adbDevices.tsx cardStateOf 的 `row.last_state?.online !== true`（严格不等）逐字同尺，
    筛选下推因此不改变现有行为。last_state 整列为 NULL（从没探测过）= 离线，同样覆盖。
    """
    return _online_cond().is_not(True)


async def _safe_occupation_batch(serials: list[str]) -> tuple[dict[str, dict[str, Any]], bool]:
    """占用读数的故障降级：返回 (读数表, 是否读失败)。空入参 ({}, False)——没读不等于读挂。

    Redis 挂掉既不意味着设备空闲（异常穿门 → 列表整条 500，设备清单本是 MySQL 的照看不了；
    吞掉给空读数 → 卡片全画「空闲」，是说谎），所以这里把失败如实带出去，由调用方分路：
    无 state 筛选 → 行 occupation=None（「没读到」，前端画读数缺失）；
    state=occupied/idle → 整个 503（total 由锁算出，读不到锁就没有可信的列表形状）。
    serial 去重再发（两行同 serial 共用一次锁读——物理设备只有一台，读数天然同值）。
    """
    if not serials:
        return {}, False
    try:
        occ = await occupation_batch(list(dict.fromkeys(serials)))
    except Exception:  # noqa: BLE001  读数故障面 = bus 连接/命令的一切异常；语义按「读不到」统一降级
        return {}, True
    return occ, False


def _row_occupation(d: AdbDevice, occ: dict[str, dict[str, Any]]) -> schemas.AdbDeviceRowOccupation | None:
    """行 → 占用读数。读数表里没这台 = **没读到** → None，不许塌缩成 occupied:false 的空闲。

    Redis 故障时调用方拿到的是空表（_safe_occupation_batch 的降级形状），整页逐行 None；
    「没读到」与「读到空闲」在响应里是两个形状（null vs occupied:false），页脚/卡片各自如实。
    """
    snap = occ.get(d.serial)
    if snap is None:
        return None
    return schemas.AdbDeviceRowOccupation(occupied=snap["holder"] is not None,
                                          holder=snap["holder"], queued=int(snap["queued"]))


def _wifi_addr_from_serial(serial: str) -> str:
    """WiFi serial `host:port` → host；给了完整 serial 时 wifi_addr 自动带出。"""
    return serial.rsplit(":", 1)[0] if ":" in serial else serial


def _connect_type_of(transport: str) -> str:
    """粗分类 `connect_type` 是 `transport` 的投影：usb ⇒ usb，其余三条网络通路 ⇒ wifi。

    D412-a 之前这里是两件事：客户端用 `connect_type` 表达意图、服务层硬写 `"wifi"` 入库。
    于是 transport=usb 的行（D410 起能建成）全被标成「连接方式 = WiFi」，而筛选面板上
    「连接方式 = USB」那一项永远筛不出东西——同一件事有两种说法且互相打脸，正是 D410-a
    要避免的一列两义。派生之后口径只有一句：**人说的是通路，粗分类是它的投影**。
    """
    return "usb" if transport == "usb" else "wifi"


# 只有这两条通路的 serial 里**有地址**可提（§4.1：serial 的取值域跟着 transport 变）。
# usb 存设备串号、wireless_mdns 存 dns-sd 实例名——后者按冒号切还会切出个假主机名。
_ADDR_TRANSPORTS = ("tcpip", "wireless_tls")


def _wifi_addr_of(transport: str, serial: str, provided: str | None) -> str | None:
    """`wifi_addr` 只给地址型通路；非地址型通路一律 None（不许拿串号/实例名冒充地址）。

    老写法是 `wifi_addr or _wifi_addr_from_serial(serial)`，而那个函数对**不含冒号**的值
    回退成整串原值 ⇒ USB 行会躺一个 `R58N123ABC`、mdns 行躺一个实例名在这一列里。
    消费方把它当地址用（卡片回落显示、§2.5 端口漂移的同主机认领），填了非地址就是让它撒谎。
    前端 `d.wifi_addr ?? d.serial` 早按可空画，所以 None 只是让界面走它已有的那条分支。
    """
    if provided:
        return provided
    return _wifi_addr_from_serial(serial) if transport in _ADDR_TRANSPORTS else None


def _state_frame(*, model: str | None, os_version: str | None, online: bool,
                 battery_level: int | None, st: DeviceState | None = None,
                 sdk: int | None = None, hw_serial: str | None = None,
                 transport_id: str | None = None) -> dict[str, Any]:
    """设备 last_state 帧的唯一构造点（建连首帧、心跳帧、重连帧同一形状）。

    §4.2 的兼容性铁律写在读侧（一律 `.get()`），不在这里：本函数**总是**给全键，
    缺的键来自历史行或别的工具写的行——那才是洞的真实来源。
    """
    s = st or classify_state(None)
    return {
        "model": model, "os": os_version, "online": online,
        "battery_level": battery_level,
        "last_check_at": datetime.now(UTC).isoformat(),
        # ↓ D410（§4.2）：会互相打架的两维分开存——online 由 auth_state 派生，
        #   raw_state/last_error 留原文，排错抽屉（D415）按 error_kind 出处置建议。
        "auth_state": s.auth_state, "raw_state": s.raw_state,
        "error_kind": s.error_kind, "last_error": s.last_error,
        # `last_error` 按 §4.2 是 **adb 原话**，而 `devices` 那一列只给状态词、不给错误原文
        # （unauthorized 在枚举里就是裸一个词）。没有原话时卡片仍要给一句能照着做的
        # 话 ⇒ 单独一格，不与 adb 原文混写（混了就分不清哪句是 adb 说的、哪句是我们说的）。
        "auth_hint": auth_hint(s.auth_state),
        "sdk": sdk, "hw_serial": hw_serial, "transport_id": transport_id,
    }


async def _device(db, project_id: str, device_id: str) -> AdbDevice:
    d = (await db.execute(select(AdbDevice).where(
        AdbDevice.id == device_id, AdbDevice.project_id == project_id))).scalar_one_or_none()
    if d is None:
        raise ApiError("not_found", "ADB 设备不存在", 404, {"device_id": device_id})
    return d


def _frame_val(d: AdbDevice, key: str) -> Any:
    """读 last_state 帧里的一格（§4.2 铁律：一律 .get()，缺键来自历史行是常态不是异常）。

    帧不是本模块独占的：别的工具、更早版本的代码都写过这张 JSON。所以这里不做
    「键一定在」的假设，也不 `str()`/`int()` 强转——强转会把一个坏读数变成一句看着能用的话。
    """
    frame = d.last_state if isinstance(d.last_state, dict) else {}
    return frame.get(key)


def _frame_str(d: AdbDevice, key: str) -> str | None:
    v = _frame_val(d, key)
    return v.strip() if isinstance(v, str) and v.strip() else None


def _frame_sdk(d: AdbDevice) -> int | None:
    """SDK 读数：只认 int（bool 是 int 的子类，帧里塞 True 也算坏数据，一并拒）。"""
    v = _frame_val(d, "sdk")
    return v if isinstance(v, int) and not isinstance(v, bool) else None


def _risk_of(d: AdbDevice) -> schemas.AdbDeviceRiskOut:
    """CVE-2026-0073 三态读数（D408-b）。判据在 shared/adb_risk，这里只做形状转换。

    放在 `_out` 能拿到的位置是刻意的：**卡片黄条与排错抽屉必须是同一个函数算出来的**
    （§3 D408-b 说卡片、§9 规则 4 说抽屉，两处各算一份迟早一个改了一个没改）。
    成本是零子进程 + 一次整数比较，所以列表 30 行也无感。
    """
    r = tcpip_cve_risk(d.transport, d.serial, _frame_sdk(d))
    return schemas.AdbDeviceRiskOut(
        triggered=r.triggered, sdk=r.sdk, port=r.port,
        sdk_ok=r.sdk_ok, transport_ok=r.transport_ok, port_ok=r.port_ok, text=r.text)


def _out(d: AdbDevice, updated_by_name: str | None = None, *,
         occupation: schemas.AdbDeviceRowOccupation | None = None) -> schemas.AdbDeviceOut:
    return schemas.AdbDeviceOut(
        id=d.id, project_id=d.project_id, name=d.name, serial=d.serial,
        connect_type=d.connect_type, wifi_addr=d.wifi_addr, enabled=bool(d.enabled),
        transport=d.transport, hw_serial=d.hw_serial,
        last_state=d.last_state, owner_id=d.owner_id, project_public=d.project_public,
        status=d.status, updated_by=d.updated_by, updated_by_name=updated_by_name,
        created_at=schemas.iso(d.created_at), updated_at=schemas.iso(d.updated_at),
        occupation=occupation, risk=_risk_of(d),
    )


# 读不出来的 `ro.serialno` 占位读数（§2.5：`????????????` 是 adb 拿不到序列号时打的原话，
# 不是某台设备的身份）。**它必须不参与身份比对**：否则两台都读不出序列号的真设备会被判成
# 同一台，第二台永远建不了档——正是本检测要防止的"把不同的东西当成同一个"。
_HW_SERIAL_PLACEHOLDERS = frozenset({"", "?" * 12})


def _hw_identity(hw_serial: str | None) -> str | None:
    """硬件身份键的可比形式；占位/空读数 → None（= 这台没有可用的身份键）。"""
    s = (hw_serial or "").strip()
    return None if s in _HW_SERIAL_PLACEHOLDERS else s


def _same_device(new_serial: str, new_hw: str | None,
                 row_serial: str, row_hw: str | None) -> str | None:
    """§4.1 的"同一台"判据：命中则返回命中的那一判（`hw_serial` / `serial`），否则 None。

    两判的顺序有意义，它决定 409 details 里给人看的是哪一句：
    - **先比 `hw_serial`**：serial 会漂（§2.5 无线端口每次重启即变），硬件键不会。同一台物理
      设备改过一次端口就有两个 serial 字面，只看字面会放它过、然后在项目里堆出第二行，
      **两行去抢同一枚按 serial 命名的执行锁**（`adb_lock.py:38-40`）——抢锁是真故障，
      不是数据洁癖（§4.3）。
    - **再比 serial 字面**：`hw_serial` 读不到（None / `????????????`）时判据只剩这一条。
      反过来同一字面 serial 却挂着不同 hw_serial 也算冲突（设备被换过、或 fake 里两行同址），
      不能因为"硬件键不一样"就放行——同一台机器上不可能有两个 transport 共用一个 `-s` 目标。
    """
    new_hw_c = _hw_identity(new_hw)
    row_hw_c = _hw_identity(row_hw)
    if new_hw_c is not None and row_hw_c is not None and new_hw_c == row_hw_c:
        return "hw_serial"
    if new_serial == row_serial:
        return "serial"
    return None


async def _serial_conflict(db, project_id: str, *, serial: str,
                           hw_serial: str | None, exclude_id: str | None = None,
                           ) -> AdbDevice | None:
    """同项目内是否已有**同一台**设备的行（含回收站）？有就返回那一行。

    为什么含回收站：回收站行仍然占着 serial 与执行锁的键空间，恢复出来就是两台抢一把锁。
    为什么只在本项目内比：跨项目的设备归属是另一件事（§13 第 7 条待实机），
    跨项目拦死会让两个团队无法各自登记同一台测试机——那是比"重复行"更糟的可用性。
    """
    conds = [AdbDevice.project_id == project_id]
    if exclude_id:
        conds.append(AdbDevice.id != exclude_id)
    rows = (await db.execute(select(AdbDevice).where(*conds))).scalars().all()
    for row in rows:
        if _same_device(serial, hw_serial, row.serial, row.hw_serial) is not None:
            return row
    return None


def _conflict_error(existing: AdbDevice, *, serial: str, hw_serial: str | None,
                    matched_by: str) -> ApiError:
    """409 `conflict`：把已存在行的 id 放进 details，供前端给"改已有的"入口（§4.3）。

    `matched_by` 如实说明凭哪一条判成同一台——只看 serial 的人会以为系统在胡说
    （"我填的是新端口，你凭什么说重复"），这一格就是那句话的答案。
    """
    via = ("硬件序列号相同（ro.serialno=" + str(_hw_identity(hw_serial)) + "，连接地址会变但设备是同一台）"
           if matched_by == "hw_serial" else "连接地址一字不差")
    return ApiError(
        "conflict",
        "这台设备已经登记过：" + existing.name + "（" + existing.serial + "，" + via + "）"
        + ("；该行为回收站状态，可先恢复它" if existing.status == STATUS_RECYCLED else
           "；请直接使用已有设备，或改连接地址后再建档"),
        409,
        {"device_id": existing.id, "device_name": existing.name, "serial": existing.serial,
         "matched_by": matched_by, "recycled": existing.status == STATUS_RECYCLED})


async def _read_sdk(serial: str) -> int | None:
    """`ro.build.version.sdk` → int；读不到就是 None（未知），不是 0、不是"够新"。"""
    txt = (await adb_getprop(serial, "ro.build.version.sdk")).text.strip()
    return int(txt) if txt.isdigit() else None


async def _read_hw_serial(serial: str) -> str | None:
    """`ro.serialno` → 硬件身份键；读不到 None = **还没读到**，≠「这台没有序列号」(§2.5)."""
    txt = (await adb_getprop(serial, "ro.serialno")).text.strip()
    return txt or None


async def _transport_plan(transport: str, serial: str, sdk: int | None) -> Plan:
    """按通路取连接计划；主机侧两枚闸门读数走 adb_probe 的 TTL 缓存（一处探、多处共用）。"""
    host = await host_readings()
    return connect_plan(transport, serial, sdk, pt_gte_30=host.pt_gte_30, mdns_ok=host.mdns_ok)


def _frame_of(model: str | None, osver: str | None, st: DeviceState, *,
              battery_level: int | None, sdk: int | None,
              hw_serial: str | None) -> dict[str, Any]:
    """把「一次读到的东西」组装成帧——online 与 auth_state 的绑定在这一处完成，不在各处手算。"""
    return _state_frame(model=model, os_version=osver, online=st.online,
                        battery_level=battery_level, st=st, sdk=sdk, hw_serial=hw_serial)


class _Verify(BaseModel):
    """一次「连接 + 读数」的完整成果（建连首帧、测试连接、重连三处共用同一个返回形状）。"""

    model_name: str | None
    os_version: str | None
    state: DeviceState
    sdk: int | None
    hw_serial: str | None
    plan: Plan
    battery_level: int | None = None
    # 这一遍**实发**过 `adb connect` 吗（= 机器上多了一条我们刚建的 transport）。
    # 撤销清理只能看这个，不能看 transport 的静态建连表：见 `create_device_row` 的 409 分支。
    connect_sent: bool = False


async def _rediscover_serial(d: AdbDevice, cause: ApiError) -> str:
    """无线调试（存地址）的**端口找回**：原串号连不上时，在同一主机上找活着的那个端口。

    连接端口每次重启即变（§2.5），所以库里那把 `ip:port` 是会被时间追过期的字符串。
    找回依据**只用主机名**，不用 hw_serial：硬件身份键的认领策略要等 §13 第 9 条实机验完
    才定（D413 的 `refresh-addr` 端点做完整版）。这里只承认「同主机唯一命中」这一格，
    多命中就把名单原样报出来让人选——绝不替用户猜一个端口，那是 §13 纪律 1 的镜像。
    """
    host = _wifi_addr_from_serial(d.serial)
    rows = parse_devices((await adb_devices()).text)
    cands = sorted({s for s, state in rows if state == "device"
                    and _wifi_addr_from_serial(s) == host and s != d.serial})
    if len(cands) == 1:
        return cands[0]
    raise ApiError(
        "connect_failed",
        str(cause.message)
        + ("；同一主机 " + host + " 上还有 " + str(len(cands)) + " 台在线设备，端口漂移后无法唯一确定——"
           "请重新配对，或改用「无线调试·自动发现」通路"
           if len(cands) > 1 else
           "；同一主机 " + host + " 上没有其它在线 transport，端口多半已随设备重启变化——"
           "请在设备上重新打开无线调试并回填新端口"),
        422, {"device_id": d.id, "transport": d.transport, "host": host, "candidates": cands})


async def _connect_verify(serial: str, *, transport: str = "tcpip") -> _Verify:
    """按通路「先验证再入库」（§5）：verbs 由 `connect_plan` 给，服务面不自己判该发什么。

    与 D410 之前那五行的差别，和差别背后的三条理由：

    1. **发的就是 `plan.verbs`，顺序也照它**。这张表是 §5 矩阵的唯一实现，服务面再自己排
       一遍顺序等于把同一份口径抄第二遍（本仓栽过太多次）。所以 tcpip 是
       `connect → get-state`、wireless_* 是 `disconnect → connect → get-state`、usb 只有
       `get-state`。把 get-state 排在 connect 之前是错的：一台还没 connect 的网络设备
       本来就该回 `device ... not found`，先探活会把一次正常建档判成离线。
       D410 收口后这段循环住在 `execution/adb_ensure.ensure_transport`（建档、执行核、
       将来的心跳共用同一个发指令循环）——本函数只负责把它的成果翻成 422。
    2. **状态确认排在任何 getprop 之前**（§4.2 要消灭的那类假绿）：`unauthorized` 的设备在
       fake 和真机上对 `getprop` 都会照常吐机型文本，先拉读数就把「没点允许」的机器画成
       在线好机器。状态不是 `device` 就地 422，一条读数指令都不发。
    3. **USB 格一个 connect 都不发**（§0 缺口 1 / D412-b）：`adb connect R58N...` 会被当
       主机名解析，失败后把一台插着线的好设备判成"连不上"。走 verbs 分派，而不是
       「connect 失败再想想」。

    `plan.verbs` 里的 `reconnect` 在这里**跳过**（`ensure_transport` 的
    `include_reconnect=False`）：它是「重连端点」的动词（reconnect_via=adb_reconnect_device），
    不是建档验证的动词。对一台状态已经是 device 的 USB 设备发 adb reconnect 会把 transport
    拆掉重建——建档不该让设备闪断一次，更不该因此需要「重建后再确认一遍」的第二回 get-state。
    """
    try:
        adb_executable()
    except RuntimeError as e:
        raise ApiError("connect_failed", str(e), 422, {"serial": serial}) from e

    # 第一遍不带 sdk：两道闸门里只有 wireless_tls 的**设备侧**那一格会被它判，而这台设备还没
    # 连上、必然读不到。那一格是 advisory（`adb_connect.ADVISORY_GATES`）：「因为连不上所以
    # 读不到 sdk，所以不许连」是自我拆台的门，所以先按静态 verbs 把设备连起来，拿到真 sdk
    # 再复算。宿主侧那两道（platform-tools / mDNS）不在此列——设备连不上照样读得到，硬门照拦，
    # 而且 ensure 只在 wireless_* 两格才去探宿主（usb/tcpip 一格都不发探测子进程）。
    en = await ensure_transport(serial, transport)
    if en.connect_error is not None:
        # connect 的 stderr/stdout 原样回显 + 排错提示（§4.5「原样回显」）
        raise ApiError("connect_failed", "adb connect " + serial + " 失败：" + en.connect_error,
                       422, {"serial": serial, "transport": transport,
                             "timed_out": en.connect_timed_out})
    if not en.plan.ok and advisory_only(en.plan) is None:
        raise ApiError("connect_failed", en.plan.reason or "连接计划拒绝该通路", 422,
                       {"serial": serial, "transport": transport, "gate": en.plan.gate,
                        **en.plan.details})

    # 唯一的 online 判口。st 的初值是「没读到状态」（online=False），所以将来谁给某条通路加了
    # 不含 get_state 的 verbs，得到的是响亮 422，而不是「没确认过就当在线」。
    st = en.state
    if not st.online:
        # 「差一步就能用」与「连不上」是两种病历：前者把 auth_hint 原样递出去
        hint = auth_hint(st.auth_state)
        detail = st.last_error or st.raw_state or "未读到设备状态"
        raise ApiError("connect_failed",
                       "设备 " + serial + " 状态是 " + str(st.auth_state) + "，未接入执行：" + detail
                       + ("；" + hint if hint else ""),
                       422, {"serial": serial, "transport": transport,
                             "auth_state": st.auth_state, "error_kind": st.error_kind})

    model = (await adb_getprop(serial, "ro.product.model")).text.strip()
    osver = (await adb_getprop(serial, "ro.build.version.release")).text.strip()
    sdk = await _read_sdk(serial)
    hw = await _read_hw_serial(serial)
    final = await _transport_plan(transport, serial, sdk)
    if not final.ok:
        # 真读数到手，闸门不再含糊（多半是 device_sdk_unsupported）：如实拒绝，并把刚建好的
        # transport 收掉——留一条半开连接是最难查的脏状态（§2.4 的半开必须显式 disconnect）。
        # 判据是**这一遍真发过 connect**（`"connect" in en.verbs_sent`），不是通路的静态建连表：
        # `VERBS["tcpip"]` 是 (connect, get_state)，**没有 disconnect**，拿它当"该不该撤销"
        # 的准绳会让 tcpip 这条最常见的通路正好漏掉清理——留一条没人认领的 transport。
        # 而 disconnect 对 tcpip 是正当撤销（tcpip 自己的 reconnect_via 就是
        # disconnect_connect，见 adb_connect.VERBS/RECONNECT_VIA），不存在"发不得"的问题；
        # 唯一发不得的是 USB，而 USB 的 verbs 里根本没有 connect，用这个判据自动不会发。
        if "connect" in en.verbs_sent:
            await adb_disconnect(serial)
        raise ApiError("connect_failed", final.reason or "该通路不被这台设备支持", 422,
                       {"serial": serial, "transport": transport, "gate": final.gate,
                        **final.details})
    return _Verify(model_name=model or "未知机型", os_version=osver or "未知系统",
                   state=st, sdk=sdk, hw_serial=hw, plan=final,
                   # 「刚才有没有为这台发过 connect」= 撤销清理的依据（消费点在下面
                   # create_device_row 的 409 分支）。
                   # 取 ensure 的**实发**动词表，既不复用入参 transport 的静态建连表、也不看
                   # final：final 在 advisory 门被拒时回的是拒绝格（verbs 为空），拿它判就是
                   # 「闸门拒了 ⇒ 没发过 connect」，而 connect 恰恰为了拿 sdk 已经发出去了
                   # （两遍闸门口径的必然结果）。
                   connect_sent="connect" in en.verbs_sent)


async def create_device_row(db, *, project_id: str, user_id: str | None, name: str,
                            serial: str, transport: str, wifi_addr: str | None = None,
                            enabled: bool = True, project_public: bool = True) -> AdbDevice:
    """建档的**唯一实现**：名字查重 → 前置 serial 查重 → 连接验证 → 权威查重 → 落库。

    为什么是函数而不是「import 端点再去调 create 服务」：service 装饰器把权限、审计、
    事务边界都绑在 HTTP 那一层，端点调端点会重复记审计、且拿不到调用方那一份 `ctx.db`
    （批量入库必须共用同一个会话：逐条各开各的会话，第 2 条就看不见第 1 条刚落库的行，
    §4.3 的冲突检测在同一批重复项上直接失效）。§7 说 import「走与 create 同一套验证与
    冲突检测」，落到代码上就是共用这个函数——两份实现必然长歪，这套码里已经吃过三次。
    注意"共用会话"不等于"一次原子提交"：本函数**逐条 commit**，所以批量端点是
    「成功的一条留得住、失败的一条只失败它自己」，见 `discover_services.adb_device_import`。

    失败一律 `ApiError`（422 connect_failed / 409 conflict），由调用方决定是变成
    HTTP 状态（create）还是批量结果里的一格（import）。
    """
    dup = (await db.execute(select(AdbDevice).where(
        AdbDevice.project_id == project_id, AdbDevice.name == name))).scalar_one_or_none()
    if dup is not None:
        msg = "设备名在回收站占位，请先恢复或改名" if dup.status == STATUS_RECYCLED else "设备名已存在"
        raise ApiError("conflict", msg, 409, {"name": name})
    # §4.3 冲突检测的**前置廉价一遍**：只比 serial 字面（这时还没连过，拿不到 ro.serialno）。
    # 它不是"够用就行"的近似——它的职责是别为一台重复设备白等一次 connect（默认超时 10s），
    # 权威的按硬件键判定在下面的 verify 之后。
    early = await _serial_conflict(db, project_id, serial=serial, hw_serial=None)
    if early is not None:
        raise _conflict_error(early, serial=serial, hw_serial=None, matched_by="serial")
    verify = await _connect_verify(serial, transport=transport)
    hit = await _serial_conflict(db, project_id, serial=serial, hw_serial=verify.hw_serial)
    if hit is not None:
        # 权威一遍命中 ⇒ 撤掉刚建的 transport（§2.4：半开连接是最难查的脏状态）再报 409。
        # 「刚建过」= verify.connect_sent（ensure 实发过 connect），不是通路静态表：tcpip 的
        # 建连表里没有 disconnect，拿它判会让这条**最常见的通路**留一条活 transport 在机器上，
        # 而它正是本函数要避免的那种残留。
        if verify.connect_sent:
            await adb_disconnect(serial)
        raise _conflict_error(hit, serial=serial, hw_serial=verify.hw_serial,
                              matched_by=_same_device(serial, verify.hw_serial,
                                                      hit.serial, hit.hw_serial) or "serial")
    d = AdbDevice(project_id=project_id, name=name, serial=serial,
                  connect_type=_connect_type_of(transport),
                  wifi_addr=_wifi_addr_of(transport, serial, wifi_addr),
                  transport=transport, hw_serial=verify.hw_serial,
                  enabled=1 if enabled else 0,
                  last_state=_frame_of(verify.model_name, verify.os_version, verify.state,
                                       battery_level=None, sdk=verify.sdk,
                                       hw_serial=verify.hw_serial),
                  owner_id=user_id, project_public=project_public, updated_by=user_id)
    db.add(d)
    await db.commit()
    return d


@service(
    perm="adb:device:create", effect="write", name="adb_device_create",
    description="创建 ADB 设备（按 transport 计划的动词先验证再入库：连不上 → 422 排错提示；"
                "成功才 201；USB 格发的是 get-state 不是 connect，见 connect_plan）",
    http={"method": "POST", "path": "/adb-devices", "tags": ["adb"], "status": 201},
)
async def adb_device_create(payload: schemas.AdbDeviceCreateIn, ctx) -> schemas.AdbDeviceOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:create")
    assert ctx.db is not None
    # D412-a（翻案 D14）：USB 写入口开放，但 connect_type 不再是客户端可自主表达的意图，
    # 而是 transport 的投影（`_connect_type_of`）。**没发表态**（这一列缺省 → None）走派生：
    # 老请求、以及只说 transport=usb 的新请求都走这条路。**明发了**却与派生值矛盾才拒——
    # 「connect_type=usb + transport=tcpip」发进来若静默建成 wifi 行，就是 D14 注释当年
    # 点名禁止的「静默改写成 WIFI」；响亮拒才是把那条纪律继承下来，删掉的是封锁而不是纪律。
    #
    # 判据是**值是不是 None**，不是 `model_fields_set`：HTTP 包装层把 body 过一遍
    # `dict(body)` 再 `model_validate`（service.py 的 merged），pydantic 遍历模型会连**默认值**
    # 一起灌进去，于是 model_fields_set 恒含这一列、分不出"没发"与"发了默认值"。所以缺省
    # 值本身必须能表达"没说过"（schemas.AdbDeviceCreateIn.connect_type 因此是 `str | None`）。
    derived = _connect_type_of(payload.transport)
    if payload.connect_type is not None and payload.connect_type != derived:
        raise ApiError("validation_failed",
                       "connect_type 由 transport 派生（D412-a）：连 USB 设备请发 transport=\"usb\""
                       "（connect_type 会自动落 usb），把 connect_type=\"usb\" 和 transport=\""
                       + payload.transport + "\" 一起发是一行自相矛盾的档案",
                       422, {"connect_type": payload.connect_type, "transport": payload.transport,
                             "connect_type_derived": derived})
    d = await create_device_row(
        ctx.db, project_id=payload.project_id, user_id=ctx.user_id, name=payload.name,
        serial=payload.serial, transport=payload.transport, wifi_addr=payload.wifi_addr,
        enabled=payload.enabled, project_public=payload.project_public)
    return _out(d)


@service(
    perm="adb:device:read", effect="read", name="adb_device_list",
    description="列出项目下的 ADB 设备（默认不含回收站；last_state 是最新心跳帧；"
                "state=offline/occupied/idle 按卡片三档筛选、每行带占用读数、页码模式报真 total）",
    http={"method": "GET", "path": "/adb-devices", "tags": ["adb"]},
)
async def adb_device_list(payload: schemas.AdbDeviceListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:read")
    assert ctx.db is not None
    stmt = select(AdbDevice).where(
        AdbDevice.project_id == payload.project_id,
        visible_clause(AdbDevice, ctx),
        AdbDevice.status == (STATUS_RECYCLED if payload.recycled else "normal"),
    )
    # D224：高级搜索条件组进同一个 WHERE，位置在 order_by 与两条取数腿之前——
    # ① 白名单外 400 带本页清单（parse 的文案），不降级成「忽略这条继续查」；
    # ② 两阶段腿（occupied/idle）筛的是同一份条件后的在线全集，total 与状态轴不吃两套口径；
    # ③ visible_clause 已在上面，条件组绕不过「非公开仅 owner 可见」。
    stmt = stmt.where(ADB_DEVICE_LIST_FILTER.parse(payload.filter))
    # 判据 5 的「同一个表达式」在本函数内只有一个来源：两腿（SQL 分页腿 / 两阶段腿）都吃
    # 这条已排序 stmt，ORDER BY AdbDevice.id 一次定死，谁都不许另排。
    stmt = stmt.order_by(AdbDevice.id)
    # cursor 与 current 互斥（逐字照姊妹刀 ui_element_list 步 5c）：两套「我在哪」的真相
    # 一起到场是调用方的 bug，静默择一会把错位藏进翻页里。
    if payload.current is not None and payload.cursor is not None:
        raise ApiError("bad_request", "cursor 与 current 只能给一个", 400,
                       {"cursor": payload.cursor, "current": payload.current})
    if payload.state == "offline":
        # 纯 SQL 腿：离线谓词见 _offline_cond（IS NOT TRUE 形态）。游标/页码两种模式都能用，
        # total 与 items 吃同一份 WHERE（筛完再数，MS PageHelper 同构）。
        stmt = stmt.where(_offline_cond())
    elif payload.state in ("occupied", "idle"):
        # 两阶段腿（§五·实测前提 3）：occupied/idle 的真相一半在 Redis，做不成 SQL 谓词。
        # 先按「在线」把 SQL 层筛完（occupied 也必须先 AND 在线——离线设备照样持锁，只查锁
        # 会把界面画成「离线」的机器选进「占用」，筛选与卡片各说一套就是这刀要消灭的说谎）。
        # 整集取回 → 一次 mget 批量读锁 → Python 筛 → 切页 + 数 total。
        if payload.cursor is not None:
            # 游标切片的前提「按 id 走到哪都只回看 SQL」在这里不成立：锁读不全取完根本
            # 筛不了。与其给一个游标语义名存实亡的响应，不如大声 400 指路。
            raise ApiError("bad_request",
                           "state=occupied/idle 依赖 Redis 锁全集读数，无法用游标翻页；请用 current 页码",
                           400, {"state": payload.state, "cursor": payload.cursor})
        stmt = stmt.where(_online_cond())
        # 上限 +1 一次取回：行数本身就是「超没超」的证据，不用另发 COUNT。
        rows_all = (await ctx.db.execute(stmt.limit(_STATE_SCAN_CAP + 1))).scalars().unique().all()
        if len(rows_all) > _STATE_SCAN_CAP:
            # 说谎页脚的另一个形状：超限后「只数这一页/只筛这一页」就是假 total（§三禁令）。
            # 报错并把缩小范围的出口说清——本端点没有设备子集参数，缩范围只剩 recycled
            # 视图、state=offline（纯 SQL 不受上限约束）或按项目拆。
            raise ApiError(
                "state_filter_too_broad",
                "在线设备超过 " + str(_STATE_SCAN_CAP) + " 台：occupied/idle 需要整集读锁才报得出真 total，"
                "本次拒绝给一个只数了部分行的假「共 N 台」。缩小范围：改用 state=offline 先排除离线的、"
                "切 recycled 视图、或按项目拆小。", 400,
                {"state": payload.state, "cap": _STATE_SCAN_CAP})
        occ, read_failed = await _safe_occupation_batch([d.serial for d in rows_all])
        if read_failed:
            # 「读不到」不能塌缩成空读数（那等于宣布整页空闲），也不能整条 500（设备清单
            # 本身是 MySQL 的——无 state 路径会照常服务）。可 total 是锁算出来的，此刻列表
            # 形状无从谈起：503 + 指路，比一个「看起来正常的空列表」诚实（评审补刀 §13 纪律 1）。
            raise ApiError("lock_store_unavailable",
                           "设备锁读数不可用（Redis 故障），state=occupied/idle 无法给出可信的列表与 total；"
                           "请去掉 state 先看设备清单，或稍后重试", 503, {"state": payload.state})
        want_held = payload.state == "occupied"
        kept = [d for d in rows_all if ((occ.get(d.serial) or {}).get("holder") is not None) == want_held]
        # 与 paginate_page 同款的钳位（default 走 schema 的 50；越界 422 在 schema 层已拦）。
        size = max(1, min(int(payload.size or 20), 200))
        current = max(1, int(payload.current or 1))
        rows = kept[(current - 1) * size:current * size]
        names = await _user_names(ctx.db, {d.updated_by for d in rows if d.updated_by})
        # total 恒为筛完全集长度（两阶段腿的 total 就是 len(kept)，天然「筛完再数」）；
        # next_cursor=None：页码模式不产游标（两套真相并存禁止，姊妹刀同款）。
        return Page(items=[_out(d, updated_by_name=names.get(d.updated_by or ""),
                                occupation=_row_occupation(d, occ)) for d in rows],
                    next_cursor=None, total=len(kept))
    # 无 state / state=offline：SQL 分页腿。双参互斥已在上面拦过。
    if payload.current is not None:
        page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    else:
        page = await paginate(ctx.db, stmt, cursor_col=AdbDevice.id, row_key=lambda r: r.id,
                              cursor=payload.cursor, size=payload.size)
    # 行上的占用读数（D47-b 步 5e）：一次 mget 顶掉前端逐台 GET /occupation 的 N+1。
    # 只读本页 serial（页码/游标两模式都只要页内这几台）；Redis 挂 → 逐行 None（未知），
    # total/清单不受影响——设备清单是 MySQL 的，「读不到占用」不许拖垮它，也不许画成空闲。
    occ, _read_failed = await _safe_occupation_batch([d.serial for d in page.items])
    # 回收站「删除人」列（§11.4.18）：分页出结果后按页内 updated_by 去重一次 IN 查
    # （case_services._user_names，手法 B）；查不到人留 None，前端画「—」。
    names = await _user_names(ctx.db, {d.updated_by for d in page.items if d.updated_by})
    return Page(items=[_out(d, updated_by_name=names.get(d.updated_by or ""),
                            occupation=_row_occupation(d, occ)) for d in page.items],
                next_cursor=page.next_cursor, total=page.total)


@service(
    perm="adb:device:read", effect="read", name="adb_device_get",
    description="获取单个 ADB 设备",
    http={"method": "GET", "path": "/adb-devices/{device_id}", "tags": ["adb"]},
)
async def adb_device_get(payload: schemas.AdbDeviceGetIn, ctx) -> schemas.AdbDeviceOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:read")
    assert ctx.db is not None
    d = await _device(ctx.db, payload.project_id, payload.device_id)
    assert_row_visible(d, ctx, what="ADB 设备不存在")
    if d.status == STATUS_RECYCLED:
        raise ApiError("not_found", "ADB 设备不存在（在回收站）", 404, {"device_id": d.id})
    return _out(d)


@service(
    perm="adb:device:read", effect="read", name="adb_device_occupation",
    description="读取设备占用快照（谁在占用/几人在排队）——卡片墙「占用/排队」与执行前的空闲判定",
    http={"method": "GET", "path": "/adb-devices/{device_id}/occupation", "tags": ["adb"]},
    resident=False,
)
async def adb_device_occupation(payload: schemas.AdbDeviceOccupationIn, ctx) -> schemas.AdbDeviceOccupationOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:read")
    assert ctx.db is not None
    d = await _device(ctx.db, payload.project_id, payload.device_id)
    assert_row_visible(d, ctx, what="ADB 设备不存在")
    snap = await occupied(d.serial)
    return schemas.AdbDeviceOccupationOut(device_id=d.id, occupied=snap["holder"] is not None,
                                          holder=snap["holder"] if snap["holder"] is not None else None,
                                          queued=int(snap["queued"]))


@service(
    perm="adb:device:manage", effect="write", name="adb_device_force_release",
    description="强制释放被占用的设备（管理员，D16）：删锁 + 清队；被释放的原持有者此后不再能续期/释放",
    http={"method": "POST", "path": "/adb-devices/{device_id}/force-release", "tags": ["adb"]},
    resident=False,
)
async def adb_device_force_release(payload: schemas.AdbDeviceForceReleaseIn, ctx) -> schemas.AdbDeviceForceReleaseOut:
    await ensure_project_access(ctx, payload.project_id)
    # D159：门禁位与「管理员」承诺对齐——:manage 被 MEMBER 的 -*:manage 拒掉，只剩项目管理员及以上
    ctx.require("adb:device:manage")
    assert ctx.db is not None
    d = await _device(ctx.db, payload.project_id, payload.device_id)
    assert_row_visible(d, ctx, what="ADB 设备不存在")
    before = await occupied(d.serial)
    released = before["holder"] if before["holder"] is not None else None
    await force_release(d.serial)
    # 审计：service 写入口自动落 audit_log（entry=http，action=adb_device_force_release）
    return schemas.AdbDeviceForceReleaseOut(ok=True, device_id=d.id, released_holder=released)


@service(
    perm="adb:device:update", effect="write", name="adb_device_update",
    description="更新 ADB 设备浅字段（name/enabled/可见性；改 serial/connect_type 用测试连接端点重验）",
    http={"method": "PATCH", "path": "/adb-devices/{device_id}", "tags": ["adb"]},
)
async def adb_device_update(payload: schemas.AdbDeviceUpdateIn, ctx) -> schemas.AdbDeviceOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:update")
    assert ctx.db is not None
    d = await _device(ctx.db, payload.project_id, payload.device_id)
    assert_row_visible(d, ctx, what="ADB 设备不存在")
    if d.status == STATUS_RECYCLED:
        raise ApiError("not_found", "ADB 设备不存在（在回收站，请先恢复）", 404, {"device_id": d.id})
    if payload.name is not None and payload.name != d.name:
        same = (await ctx.db.execute(select(AdbDevice).where(
            AdbDevice.project_id == payload.project_id, AdbDevice.name == payload.name,
            AdbDevice.id != d.id))).scalars().first()
        if same is not None:
            raise ApiError("conflict",
                           ("设备名在回收站占位，请先恢复" if same.status == STATUS_RECYCLED
                            else "设备名已存在"), 409, {"name": payload.name})
        d.name = payload.name
    if payload.serial is not None and payload.serial != d.serial:
        # 改串号 = 改连接对象，必须重验（不本地改，走测试连接端点）
        raise ApiError("validation_failed", "改 serial/connect_type 请用设备的「测试连接」端点完成重验，"
                       "不直接 PATCH——连不上的对象不该静默入库", 422, {"device_id": d.id, "serial": payload.serial})
    if payload.transport is not None and payload.transport != d.transport:
        # 口径同上但理由不同：transport 是「这把 serial 该怎么连」，改了它而 serial 还是老写法
        # = 一行自相矛盾的档案（拿 dns-sd 实例名去发 adb connect ip:port）。换通路只有两条正路：
        # 重新建档，或 refresh-addr（D413）在重验之后一起改 serial+transport。
        raise ApiError("validation_failed", "改 transport 请重新建档，或用「测试连接/刷新地址」端点重验后再改"
                       "——通路和串号写法必须一起变，只改其一会让这行档案自相矛盾", 422,
                       {"device_id": d.id, "transport": payload.transport})
    if payload.hw_serial is not None and payload.hw_serial != d.hw_serial:
        # 硬件身份键是 §4.3 冲突判定与 §2.5 地址认领的**依据**，能随手 PATCH 就等于让人
        # 伪造"这两台是同一台物理机"（或反过来让认领失效）。只由建连/心跳读数写入。
        raise ApiError("validation_failed", "hw_serial 是设备硬件身份键，只由连接读数写入，不接受 PATCH",
                       422, {"device_id": d.id, "hw_serial": payload.hw_serial})
    if payload.enabled is not None:
        d.enabled = 1 if payload.enabled else 0
    if payload.project_public is not None:
        d.project_public = payload.project_public
    d.updated_by = ctx.user_id
    await ctx.db.commit()
    return _out(d)


@service(
    perm="adb:device:read", effect="read", name="adb_device_test",
    description="测试连接设备：按通路计划连接 + getprop 原样回显 + 截一张 screencap 缩略图（bytes→base64）；"
                "不写库，卡片墙「测试连接」按钮",
    http={"method": "POST", "path": "/adb-devices/{device_id}/test", "tags": ["adb"]},
)
async def adb_device_test(payload: schemas.AdbDeviceTestIn, ctx) -> schemas.AdbDeviceTestOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:read")
    assert ctx.db is not None
    d = await _device(ctx.db, payload.project_id, payload.device_id)
    assert_row_visible(d, ctx, what="ADB 设备不存在")
    if d.status == STATUS_RECYCLED:
        raise ApiError("not_found", "ADB 设备不存在（在回收站）", 404, {"device_id": d.id})
    try:
        v = await _connect_verify(d.serial, transport=d.transport)
    except ApiError as e:
        # 失败也带 auth_state：抽屉要按它出「去设备上点允许」还是「检查网络」，
        # 只回一句 message 就把 D403 的六档又压回成「连不上」两种。
        # auth_hint 在服务面重算而不是从 details 取：details 是给日志用的最小集
        # （serial/transport/gate），把整句指引塞进 details 会让日志里同一段话出现两次。
        hint = auth_hint(str(e.details.get("auth_state") or ""))
        return schemas.AdbDeviceTestOut(ok=False, connected=False, message=str(e.message),
                                        transport=d.transport,
                                        auth_state=e.details.get("auth_state"),
                                        error_kind=e.details.get("error_kind"),
                                        auth_hint=hint)
    shot = await adb_screencap(d.serial)
    b64 = None
    if shot.ok and shot.out[:4] == b"\x89PNG":
        b64 = base64.b64encode(shot.out).decode("ascii")
    return schemas.AdbDeviceTestOut(ok=True, connected=True,
                                    message="连接成功：" + d.serial,
                                    model=v.model_name, os_version=v.os_version,
                                    battery_level=None, screenshot_b64=b64,
                                    auth_state=v.state.auth_state, last_error=v.state.last_error,
                                    auth_hint=auth_hint(v.state.auth_state),
                                    error_kind=v.state.error_kind,
                                    transport=d.transport, sdk=v.sdk, hw_serial=v.hw_serial)


@service(
    perm="adb:device:update", effect="write", name="adb_device_reconnect",
    description="重连设备：按通路的 reconnect_via 分派（usb=adb reconnect device / "
                "tcpip=断开重连 / 无线调试=断开重连并回写新端口 / mdns=只确认状态），刷新 last_state",
    http={"method": "POST", "path": "/adb-devices/{device_id}/reconnect", "tags": ["adb"]},
    resident=False,
)
async def adb_device_reconnect(payload: schemas.AdbDeviceReconnectIn, ctx) -> schemas.AdbDeviceOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:update")
    assert ctx.db is not None
    d = await _device(ctx.db, payload.project_id, payload.device_id)
    assert_row_visible(d, ctx, what="ADB 设备不存在")
    # D410：动词由计划的 reconnect_via 给，不再无条件 adb disconnect 再 connect。
    # 无条件 disconnect 对 USB 行是**有害**的——USB 没有「断开网络 transport」这件事，
    # 发出去只会把一台好设备的 transport 拆掉，再靠一次注定失败的 connect 宣判它离线。
    # 读数在这一步可能仍然是缺的（设备正 offline ⇒ sdk 读不到），所以拒绝格只认硬闸门：
    # 「因为连不上所以读不到 sdk，所以不许重连」是自我拆台的门（见 ADVISORY_GATES）。
    pre = await _transport_plan(d.transport, d.serial, None)
    if not pre.ok and advisory_only(pre) is None:
        raise ApiError("connect_failed", pre.reason or "连接计划拒绝该通路", 422,
                       {"device_id": d.id, "transport": d.transport, "gate": pre.gate,
                        **pre.details})
    via = pre.reconnect_via
    serial = d.serial
    if via == "adb_reconnect_device":
        rc = await adb_reconnect(serial)
        if not rc.action_succeeded:
            # 「静默失败＝不可重连」：原文回显，不许降级成「已发送重连指令」。
            # 判据是 `action_succeeded` 而不是 `ok`：本机实测 adb reconnect 失败也 rc=0
            # （对不存在的 serial 甚至零输出），`rc.ok` 在这条命令上永远为真。
            # 原文走 `verbatim`：adb 把它写在 **stdout**，`rc.error` 只会给一句我们编的退出码。
            raise ApiError("connect_failed",
                           "adb reconnect " + serial + " 失败：" + rc.verbatim, 422,
                           {"device_id": d.id, "transport": d.transport, "reconnect_via": via,
                            "reconnect_refused": True})
    elif via == "disconnect_connect":
        # tcpip 的幂等重连是 disconnect → connect（§2.4：半开连接必须显式断开再连）。
        # wireless_* 不在这里发：它们的**建连 verbs 里已经含 disconnect**，再发一次是
        # 对同一台设备发两条同义指令——两条都留痕，排错的人就要多猜一条为什么来了两次。
        await adb_disconnect(serial)
    # via == "none"（wireless_mdns）不是「什么都不做」，是「**没有地址要刷**」：
    # 库里存的是 dns-sd 实例名，端口漂移由 adb 自己跟（§2.9），所以 §5 那一格的幂等重连
    # 仍是 disconnect → connect（同一个实例名，不需要人回填端口）。这正是 _connect_verify
    # 按 verbs 会做的事，所以这里不需要额外动作——需要额外动作的只有存地址那一格。
    try:
        v = await _connect_verify(serial, transport=d.transport)
    except ApiError as e:
        # adb 已经**明说** reconnect 做不到：直接把这一步的病历交出去，不再补发一轮 verbs。
        # 不拦这一条会很难看——USB 的 verbs 是 (get_state, reconnect)，`ensure_transport` 的
        # include_reconnect=False 只挡"建档顺手拆设备"，走到这里等于对同一台设备连发两次
        # adb reconnect，用户点一下按钮设备闪断两回，而第一回的「failed」已经在手上了。
        if e.details.get("reconnect_refused"):
            raise
        # 只有「存地址的无线调试」值得找回端口：它的端口每次重启即变，库里那把串号会被时间
        # 追过期。tcpip 的端口是设备侧 adb tcpip 5555 定死的，找回别的端口＝替用户编配置。
        if via != "disconnect_connect_refresh_addr" or e.code != "connect_failed":
            raise
        serial = await _rediscover_serial(d, e)
        v = await _connect_verify(serial, transport=d.transport)
    d.serial = serial
    if v.hw_serial:
        # 读到才覆盖：None 是「这次没读到」，不是「这台没有序列号」——抹掉旧值会把
        # 一次读数失败说成永久事实（§2.5 身份键的三态口径）
        d.hw_serial = v.hw_serial
    # 地址这一列只跟**地址型通路**说话（§4.1 取值域）。非地址型通路必须显式清成 None，
    # 不能靠「新 serial 里没有冒号所以不会覆盖」蒙过去——dns-sd 实例名里是可以有冒号的
    # （`Pixel-3a:_adb-tls-connect._tcp` 那种写法），拿冒号左边当主机名是编出来的地址。
    d.wifi_addr = (_wifi_addr_from_serial(serial)
                   if d.transport in _ADDR_TRANSPORTS else None)
    d.last_state = _frame_of(v.model_name, v.os_version, v.state, battery_level=None,
                             sdk=v.sdk, hw_serial=v.hw_serial)
    d.updated_by = ctx.user_id
    await ctx.db.commit()
    return _out(d)


async def _assert_not_locked(d: AdbDevice, ctx) -> None:
    """D167：delete/purge 动数据前的执行锁门。被占 ⇒ 409 in_use（锁只有一个 holder，
    不需要 count）。holder 是 run 身份串，occupation 端点在 adb:device:read 下给它——
    delete 位不隐含 read 位，明细按 read 位隐瞒（D175 purge 引用检测同款尺）。"""
    snap = await occupied(d.serial)
    if snap["holder"] is None:
        return
    may_see = match_perm(ctx.perms, "adb:device:read")
    raise ApiError("in_use", "设备正被执行锁占用，先等执行结束（或在设备卡片强制释放）再删", 409,
                   {"device_id": d.id, "holder": snap["holder"] if may_see else None,
                    "details_hidden": not may_see})


@service(
    perm="adb:device:delete", effect="destructive", name="adb_device_delete",
    description="把 ADB 设备放入回收站（软删；被 adb_case 引用时仍可删——default_device 变 unbound，"
                "执行时 tell；硬拦留在 purge）",
    http={"method": "POST", "path": "/adb-devices/{device_id}/delete", "tags": ["adb"]},
    resident=False,
)
async def adb_device_delete(payload: schemas.AdbDeviceGetIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:delete")
    assert ctx.db is not None
    d = await _device(ctx.db, payload.project_id, payload.device_id)
    assert_row_visible(d, ctx, what="ADB 设备不存在")
    if d.status != "normal":
        raise ApiError("not_found", "ADB 设备不存在", 404, {"device_id": d.id})
    await _assert_not_locked(d, ctx)
    d.status = STATUS_RECYCLED
    d.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="adb:device:update", effect="write", name="adb_device_restore",
    description="从回收站恢复 ADB 设备",
    http={"method": "POST", "path": "/adb-devices/{device_id}/restore", "tags": ["adb"]},
    resident=False,
)
async def adb_device_restore(payload: schemas.AdbDeviceGetIn, ctx) -> schemas.AdbDeviceOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:update")
    assert ctx.db is not None
    d = await _device(ctx.db, payload.project_id, payload.device_id)
    assert_row_visible(d, ctx, what="ADB 设备不存在")
    if d.status != STATUS_RECYCLED:
        raise ApiError("not_found", "ADB 设备不在回收站", 404, {"device_id": d.id})
    dup = (await ctx.db.execute(select(AdbDevice).where(
        AdbDevice.project_id == payload.project_id, AdbDevice.name == d.name,
        AdbDevice.status == "normal", AdbDevice.id != d.id))).scalars().first()
    if dup is not None:
        raise ApiError("conflict", "回收期间这个名字已被另一台设备占用：先处理它再恢复", 409,
                       {"name": d.name, "name_exists": True})
    d.status = "normal"
    d.updated_by = ctx.user_id
    await ctx.db.commit()
    return _out(d)


@service(
    perm="adb:device:delete", effect="destructive", name="adb_device_purge",
    description="彻底删除回收站中的 ADB 设备（物理删除；被用例 default_device 引用时确认 detach；不可恢复）",
    http={"method": "POST", "path": "/adb-devices/{device_id}/purge", "tags": ["adb"]},
    tool=False, resident=False,
)
async def adb_device_purge(payload: schemas.AdbDevicePurgeIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:delete")
    assert ctx.db is not None
    d = await _device(ctx.db, payload.project_id, payload.device_id)
    assert_row_visible(d, ctx, what="ADB 设备不存在")
    if d.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "只能彻底删除回收站里的设备：请先放入回收站", 409,
                       {"device_id": d.id})
    if payload.confirm_name != d.name:
        raise ApiError("name_mismatch", "确认名称与设备名不一致，未删除", 409, {"device_id": d.id})
    # D167：锁检测在 refs 检测之前（物理约束优先——正被执行的设备连 detach 都不该谈）
    await _assert_not_locked(d, ctx)
    refs = (await ctx.db.execute(select(AdbCase).where(
        AdbCase.project_id == payload.project_id, AdbCase.default_device == d.serial)
        .order_by(AdbCase.id))).scalars().all()
    if refs and not payload.detach_referencing:
        # D175：notify_channel_delete / role_delete 同款尺——count 照报（拦不拦由数据决定，
        # 不由权限决定），明细按 adb:case:read 隐瞒：调用方可以只有 adb:device:delete，
        # 别人私有用例的名字不该摊给他。查询本身不加 status/visibility 过滤（与 notify/iam
        # 同形）：refs 同时驱动拦截与 detach 的物理清引用，回收站里的引用也算数、也清得掉。
        may_see = match_perm(ctx.perms, "adb:case:read")
        items = [{"id": c.id, "name": c.name} for c in refs[:REF_DETAIL_CAP]]
        msg = ("有 " + str(len(refs)) + " 条 ADB 用例把该设备设为 default_device："
               "勾选「释放引用」才能删除（或先改那些用例）")
        if not may_see:
            # api_test/case_services.py:119 同款人话：隐瞒本身可见、出口可操作
            msg += "；用例明细需要 adb:case:read 权限，请联系有该权限的成员先解绑"
        # details_hidden 与 details_truncated 分开（notify/service.py:164 口径）：
        # count 报 25、明细给 20 条时，不告知截断前端会把 20 条当全量。
        raise ApiError("in_use", msg, 409,
                       {"device_id": d.id, "count": len(refs),
                        "referring_cases": items if may_see else [],
                        "details_hidden": not may_see,
                        "details_truncated": len(refs) > len(items)})
    for c in refs:
        c.default_device = None
    await ctx.db.delete(d)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)
