"""发现层（D403 / D409-a，计划 §7）：`GET /adb-devices/discover` + `POST /adb-devices/import`。

discover 是**纯读**：一行库都不写，只把「这台执行机现在看得见什么」如实报出来。
两路合并（§7 原文）：

- **枚举路**（`adb devices -l`）：唯一能给出 `auth_state` 的一路——设备已经建好 transport，
  所以 state 列有内容。缺了它就只能看到"有个地址"，看不到"那台没点允许"。
- **mDNS 路**（`adb mdns services`）：唯一能给出**未建 transport 的设备**的一路，也是
  `wireless_mdns` 那条通路的唯一地址来源（§4.1：存实例名，端口漂移由 adb 自己跟）。

两条口径贯穿全文件：

1. **「这条路没探」与「这台机器上没有设备」必须是两个形状**（§2.9 反复点名的假阴性）。
   所以出参有 `enumeration_ok` / `mdns_probed` / `mdns_ok` 三枚健康度，而不是只给一个
   空数组——空数组配上"发现层根本没起"就是骗人。
2. **不自动 connect 任何一台**。发现层看到 unauthorized 的设备就报 unauthorized，
   把「点一下允许」这件事留给人（§2.6：user 版镜像上没有任何免弹窗授权的手段，
   替用户"试一下"只会换来一串必失败的子进程）。

契约 1：本模块在 `adb_test` 内（`pyproject.toml:129-131` 清单里），可以 import `execution`；
`_same_device` 从 `device_services` 拿——同一套"同一台"判据只许有一份（§4.3）。
"""
from __future__ import annotations

from sqlalchemy import select

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.modules.adb_test import schemas
from app.modules.adb_test.device_services import _hw_identity, _out, _same_device, create_device_row
from app.modules.adb_test.models import STATUS_RECYCLED, AdbDevice
from app.modules.execution.adb_cli import (
    adb_devices_detailed,
    adb_executable,
    adb_getprop,
    adb_mdns_check,
    adb_mdns_services,
)
from app.modules.execution.adb_state import (
    MDNS_SERVICE_TYPES,
    MdnsService,
    auth_hint,
    classify_state,
    parse_devices_detailed,
    parse_mdns_services,
)

_DISCOVER_TIMEOUT_S = 8.0

# §2.9：三类服务里只有这两类是"连接口"。`_adb-tls-pairing._tcp` 是**配对口**，
# 拿它去 connect 必然失败——adb 自己的 `ADB_MDNS_AUTO_CONNECT=all` 就犯这个错，
# 我们不开 all，也不把它列成可入库的候选（列了就是邀请用户点一个必失败的按钮）。
_CONNECTABLE_MDNS_TYPES = ("_adb._tcp", "_adb-tls-connect._tcp")
# 从词表取而不是再抄一遍字面量：`MDNS_SERVICE_TYPES` 改了而这里没改，
# 提示语里就会出现一个 adb 根本没有的服务名。
_MDNS_PAIRING_TYPE = MDNS_SERVICE_TYPES[2]

# 发现层给每条候选**建议**的通路（前端默认选中值，用户仍可改）。mdns 那两格的差别是
# §4.1 的取值域：存 dns-sd 实例名才不漂（真机确实会广播无实例名的服务），
# 没有实例名就只剩 `host:port` 那条会漂的老路。
_SUGGEST_TRANSPORT: dict[str, str] = {
    "mdns_instance": "wireless_mdns",
    "mdns_addr": "tcpip",
    # 枚举那一路的默认建议是 tcpip，但** `-l` 里带 `usb:` 列的那一行除外**：那是真 USB
    # transport（§2.2 实测：`usb:` 只在 USB 上出现）。给它 tcpip 会让 import 去
    # `adb connect R58N…`，而 adb 把串号当主机名解析、必失败（D412-b）。
    "enumerated": "tcpip",
    "enumerated_usb": "usb",
}


def _name_seed(raw: str) -> str:
    """设备名缺省值：机型名优先，没有就用 serial；压到 200（列宽）并去掉换行。"""
    s = " ".join((raw or "").split()).strip()
    return (s or "ADB 设备")[:200]


def _model_of_row(row) -> str | None:
    """`devices -l` 的 model 列（fake 给的是 `model:Pixel_3a__fake_` 那串下划线名）。"""
    return row.model


def _uniq_name(base: str, taken: set[str]) -> str:
    """缺省名撞车时补序号：`Pixel 3a` → `Pixel 3a (2)`。

    这不是"替用户编名字"（§13 纪律 1 说的是改写他**填**的值）：用户一个名字都没填，
    系统总得给一个；而且最终名原样回在响应里，前端弹窗也预填同一个算法。
    """
    if base not in taken:
        return base
    n = 2
    while f"{base} ({n})" in taken:
        n += 1
    return f"{base} ({n})"


async def _project_rows(db, project_id: str) -> list[AdbDevice]:
    """本项目全部行（**含回收站**）：§4.3 的冲突检测口径，回收站行照样占 serial 与锁键。"""
    return list((await db.execute(select(AdbDevice).where(
        AdbDevice.project_id == project_id))).scalars().all())


def _match_registered(rows: list[AdbDevice], serial: str,
                      hw: str | None) -> tuple[AdbDevice | None, str | None]:
    """发现了的这台是否已登记？返回 (行, 命中判据)。判据与建档冲突检测共用同一个函数。"""
    for row in rows:
        via = _same_device(serial, hw, row.serial, row.hw_serial)
        if via is not None:
            return row, via
    return None, None


def _match_host(rows: list[AdbDevice], host: str | None) -> tuple[AdbDevice | None, str | None]:
    """**同主机**的已有行（§2.5 端口漂移专用），返回 (行, 该行的连接地址)。

    为什么不直接把它当 `registered_device_id`：同主机不等于同设备——两台设备走同一个
    NAT、或一台机器同时开着 `adb tcpip` 与无线调试，主机名就撞了。把它报成"已登记"
    会让人以为发现层漏了一台，所以它是**另一个字段**（`likely_same_host`），
    前端文案说"可能是同一台的旧地址"而不是"就是"。

    两路都需要它：mDNS 记录存的是实例名（与库里的 `ip:port` 字面永不相同），
    枚举那一路在**端口漂移之后**同样是"新字面 + 旧行"——hw 键要连上才读得到，
    而漂移后的第一条枚举恰恰是还没连的时候。
    """
    if not host:
        return None, None
    for row in rows:
        row_host = row.serial.rsplit(":", 1)[0] if ":" in row.serial else row.serial
        if row_host == host:
            return row, row.serial
    return None, None


def _serial_from_mdns(svc: MdnsService) -> tuple[str, str]:
    """mdns 记录 → (可直接入库的 serial, 建议通路的键)。

    有实例名就存实例名（§4.1/§2.9：`socket_spec.cpp` 认它并在重连时跟随地址，
    这是端口漂移的官方解）；没有实例名才退回 `host:port` 并按 tcpip 建议。
    两条都是"能发给 adb 的选择器"，但**只有前者不会漂**，所以 suggested_transport 分开给。
    """
    if svc.instance:
        return svc.instance, "mdns_instance"
    if svc.host:
        return (svc.host + ":" + str(svc.port) if svc.port else svc.host), "mdns_addr"
    return "", "mdns_addr"


async def _read_hw_serial_safe(serial: str) -> str | None:
    """只对已在线的 transport 读硬件键；读不到 / 占位读数 → None（还没读到，不是"没有"）。"""
    try:
        res = await adb_getprop(serial, "ro.serialno")
    except Exception:  # noqa: BLE001  发现层是读接口：任何故障都只意味着「这条读数没拿到」
        return None
    return _hw_identity(res.text.strip()) if res.ok else None


@service(
    perm="adb:device:read", effect="read", name="adb_device_discover",
    description="发现这台执行机看得见的 ADB 设备（枚举 + mDNS 两路合并，每项带是否已登记；"
                "纯读，不写库、不自动 connect）",
    http={"method": "GET", "path": "/adb-devices/discover", "tags": ["adb"]},
)
async def adb_device_discover(payload: schemas.AdbDiscoverIn,
                              ctx) -> schemas.AdbDiscoverOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:read")
    assert ctx.db is not None

    out = schemas.AdbDiscoverOut()
    try:
        out.adb_path = adb_executable()
    except RuntimeError as exc:
        # adb 没配/配错：一条子进程都不发，直接报"没探"。这是自检页要回答的问题，不是 500。
        out.enumeration_ok = False
        out.enumeration_error = str(exc)
        out.hints.append(schemas.AdbPlatformHintOut(
            code="adb_missing", level="error", text=str(exc)))
        return out

    rows = await _project_rows(ctx.db, payload.project_id)
    by_serial: dict[str, schemas.AdbDiscoveredItem] = {}

    # ── 枚举路 ────────────────────────────────────────────────────────
    # `devices -l` 而不是 `devices`：只有 -l 给得出 model / transport_id（§2.2 的分工）。
    enum = await adb_devices_detailed(timeout=_DISCOVER_TIMEOUT_S)
    if enum.ok:
        out.enumeration_ok = True
        for r in parse_devices_detailed(enum.text):
            st = classify_state(r.raw_state)
            hw = await _read_hw_serial_safe(r.serial) if st.online else None
            # note 给「能照着做的那句话」而不是状态词的复读：unauthorized 在 devices 里
            # 就是裸一个词，卡片只写"未授权"等于没写（§2.3 的「该给用户的话」列）。
            note = "" if st.online else (st.last_error or auth_hint(st.auth_state)
                                         or st.raw_state or "未读到状态")
            by_serial[r.serial] = schemas.AdbDiscoveredItem(
                serial=r.serial, source="enumerated", auth_state=st.auth_state,
                raw_state=r.raw_state, model=_model_of_row(r), transport_id=r.transport_id,
                hw_serial=hw,
                suggested_transport=_SUGGEST_TRANSPORT["enumerated_usb" if r.usb
                                                        else "enumerated"],
                suggested_name=_name_seed(r.model or r.serial),
                connectable=st.online,
                note=note)
    else:
        out.enumeration_error = (enum.verbatim or enum.error or "adb devices 未成功返回").strip()
        out.hints.append(schemas.AdbPlatformHintOut(
            code="enumeration_failed", level="warn",
            text="枚举这一路没跑通（下面只可能有 mDNS 那一半结果）：" + out.enumeration_error))

    # ── mDNS 路 ───────────────────────────────────────────────────────
    if payload.include_mdns:
        check = await adb_mdns_check(timeout=_DISCOVER_TIMEOUT_S)
        # 三态照 adb_probe._mdns_verdict：超时是「未知」，不是「不可用」（判成不可用会让
        # 运维去装 platform-tools，而真凶是组播拥塞/防火墙）。
        out.mdns_ok = True if check.ok else (None if check.timed_out else False)
        out.mdns_probed = True
        if out.mdns_ok is not True:
            out.mdns_error = (check.verbatim or check.error or "adb mdns check 未通过").strip()
            out.hints.append(schemas.AdbPlatformHintOut(
                code="mdns_unavailable", level="info",
                text="本机 mDNS 发现层" + ("探测超时，结果未知：" if out.mdns_ok is None else "不可用：")
                     + out.mdns_error + "；该环境请只用枚举那一栏，通路选「无线调试·存地址」"))
        else:
            svc_res = await adb_mdns_services(timeout=_DISCOVER_TIMEOUT_S)
            services = parse_mdns_services(svc_res.text)
            pairing = [s for s in services if s.service not in _CONNECTABLE_MDNS_TYPES]
            for svc in services:
                if svc.service not in _CONNECTABLE_MDNS_TYPES:
                    continue
                serial, kind = _serial_from_mdns(svc)
                if not serial:
                    continue
                exist = by_serial.get(serial)
                if exist is not None:
                    exist.source = "both"
                    exist.mdns_service = svc.service
                    exist.host = exist.host or svc.host
                    exist.port = exist.port if exist.port is not None else svc.port
                    if kind == "mdns_instance":
                        exist.suggested_transport = _SUGGEST_TRANSPORT[kind]
                    continue
                by_serial[serial] = schemas.AdbDiscoveredItem(
                    serial=serial, source="mdns", auth_state="unknown", raw_state=None,
                    host=svc.host, port=svc.port, mdns_service=svc.service,
                    suggested_transport=_SUGGEST_TRANSPORT[kind],
                    suggested_name=_name_seed(svc.instance or svc.host or serial),
                    # mdns-only = 还没建 transport。它**可以**一键入库（connect 会建），
                    # 但通路闸门仍要在 import 里过 connect_plan，所以这里只说"没读数"。
                    connectable=True,
                    note="尚未连接，入库时会先 adb connect 验证"
                         + ("" if kind == "mdns_instance" else "；该记录没有实例名，端口会随重启变化"))
            if pairing:
                # 只报数量不列条目：配对口是**同一台设备**的另一张脸，列成候选会让人
                # 多登记一台连不上的"设备"（§2.9 对 auto_connect=all 的批评正是这个）。
                out.hints.append(schemas.AdbPlatformHintOut(
                    code="mdns_pairing_visible", level="info",
                    text="另外看到 " + str(len(pairing)) + " 条配对端口（" +
                         _MDNS_PAIRING_TYPE + "）：那是配对口，不能直接连，"
                         "请在设备上取六位码走配对流程"))
    else:
        out.hints.append(schemas.AdbPlatformHintOut(
            code="mdns_skipped", level="info", text="本轮按参数跳过了 mDNS 探测（include_mdns=false）"))

    # ── 与库里已有行对账（§7：每项带 registered_device_id|None）──────────
    for item in by_serial.values():
        row, _via = _match_registered(rows, item.serial, item.hw_serial)
        if row is not None:
            item.registered_device_id = row.id
            item.registered_recycled = row.status == STATUS_RECYCLED
            continue
        # 没命中才看主机名：命中了就没必要再给一个"可能是"（两个字段同时非空会让前端
        # 在"已登记"和"可能是同一台"之间画出两句互相矛盾的话）。
        host = item.host or (item.serial.rsplit(":", 1)[0] if ":" in item.serial else None)
        near, near_serial = _match_host(rows, host)
        if near is not None:
            item.likely_same_host_device_id = near.id
            item.likely_same_host_serial = near_serial

    out.items = sorted(by_serial.values(), key=lambda x: (x.registered_device_id is None,
                                                          x.serial))
    return out


@service(
    perm="adb:device:create", effect="write", name="adb_device_import",
    description="把发现结果一键入库（名称可自动生成；与 POST /adb-devices 同一套连接验证与"
                "serial 冲突检测，逐条返回成功/失败）",
    http={"method": "POST", "path": "/adb-devices/import", "tags": ["adb"], "status": 201},
)
async def adb_device_import(payload: schemas.AdbDeviceImportIn,
                            ctx) -> schemas.AdbDeviceImportOut:
    """批量入库：**逐条**走 create 那套门，共用同一个会话但**逐条各自 commit**。

    「同一会话」是为了让第 2 条看得见第 1 条刚落库的行（否则同批里的重复项拦不住，§4.3）；
    「逐条 commit」是为了让已经连上的那条留得住——失败的那条只失败它自己。

    为什么不做"整批一个事务、一条失败全滚"：发现到 5 台、其中 1 台没授权是常态，
    把已经连上的 4 台回滚掉会让人重做一遍——而重做那 4 台的代价是 4 次 connect。
    为什么不让前端循环调 `POST /adb-devices`：那样每条各记一次审计，且并发调用之间
    互相看不见对方的行 ⇒ §4.3 的冲突检测在同一批重复项上直接失效。

    transport 词表在 schema 层已按 `TRANSPORTS` 校验（词表边界的既有口径），这里再挡一次
    空数组——空数组是 200 + 零结果还是 422？按 422：调用方八成是把选中项传丢了，
    静默成功会把 bug 藏起来。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:create")
    assert ctx.db is not None
    if not payload.items:
        raise ApiError("validation_failed", "没有要入库的设备（items 为空）", 422,
                       {"count": 0})

    out = schemas.AdbDeviceImportOut()
    rows = await _project_rows(ctx.db, payload.project_id)
    taken = {r.name for r in rows}
    for one in payload.items:
        name = (one.name or "").strip() or _uniq_name(_name_seed(one.serial), taken)
        try:
            d = await create_device_row(
                ctx.db, project_id=payload.project_id, user_id=ctx.user_id, name=name,
                serial=one.serial, transport=one.transport,
                enabled=one.enabled, project_public=one.project_public)
        except ApiError as exc:
            out.results.append(schemas.AdbDeviceImportItemOut(
                serial=one.serial, ok=False, error_code=exc.code,
                error_message=exc.message, error_details=dict(exc.details)))
            out.failed += 1
            continue
        taken.add(d.name)
        out.results.append(schemas.AdbDeviceImportItemOut(
            serial=one.serial, ok=True, device=_out(d)))
        out.created += 1
    return out
