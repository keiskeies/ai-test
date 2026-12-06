"""D413 无线调试配对与端口漂移刷新（计划 §7 第 528/529 行）。

两个端点，一条贯穿的口径：**配对成功不等于设备可用**。

- `POST /adb-devices/pair` —— `adb pair <配对地址> <六位码>`，成功即按 §5 矩阵的动词
  connect + getprop 验证，验证通过才落表（复用 `create_device_row`，与 create/import 同一套
  验证与 §4.3 冲突检测）。失败 422 带 **adb 原话 + `error_kind`**（§9 的分诊表）。
- `POST /adb-devices/{device_id}/refresh-addr` —— 无线调试的连接端口每次设备重启即变
  （§2.5），库里那把 `ip:port` 是会被时间追过期的字符串。这里按 mDNS → USB 读数 → 手填
  三源找回此刻的地址，**重验通过后才改 serial**，并按心跳同一口径把执行锁键一起搬过去。

五条这里特有的口径：

1. **六位码不落任何持久化介质**。它进不了库（§4.1 明文 `pair_addr` 都不进库，码更不进）、
   进不了审计（`core/service.py` 的失败审计把 `exc.message` 原文写进 `audit_log.diff`，
   所以任何 `ApiError.message` 都不许插值这六位）、进不了 Redis 会话键的值。
2. **配对成功的判定只用 rc（`.ok`）**，不按回显文本（`adb_cli.adb_pair` 的 docstring 记了
   实测理由：成功句的后半段从未在真机取到证）；「现在在不在线」永远另有状态读数。
3. **闸门分两问**：配对前问宿主侧（`sdk=None` 如实传，`sdk_unknown` 是 advisory 故放行），
   验证后设备侧那一问由 `create_device_row` 内部 `_connect_verify` 末尾的 final gate 负责。
   本模块不建第三问。
4. **serial 与锁键同批搬**，谁也不许先走（`heartbeat.py:534-552` 的既有口径）：改完 serial
   `flush` → `migrate_keys` → 搬不动就把 serial 撤回原值、正常响应「本轮没改成」。
5. **多命中绝不替用户挑**（§13 纪律 1）：候选 >1 就报名单让人选，与
   `device_services._rediscover_serial` 那条「多命中就大声」同一条尺。
"""
from __future__ import annotations

import ipaddress
import re
from typing import Any

from app.core.errors import ApiError
from app.core.eventbus import get_bus
from app.core.service import ensure_project_access, service
from app.modules.adb_test import schemas
from app.modules.adb_test.device_services import (
    _ADDR_TRANSPORTS,
    _connect_verify,
    _device,
    _hw_identity,
    _out,
    _serial_conflict,
    _state_frame,
    _wifi_addr_from_serial,
    _wifi_addr_of,
    create_device_row,
)
from app.modules.adb_test.discover_services import (
    _name_seed,
    _project_rows,
    _read_hw_serial_safe,
    _uniq_name,
)
from app.modules.adb_test.models import STATUS_RECYCLED, AdbDevice
from app.modules.execution.adb_cli import (
    adb_devices_detailed,
    adb_executable,
    adb_getprop,
    adb_mdns_services,
    adb_pair,
)
from app.modules.execution.adb_connect import Plan, connect_plan
from app.modules.execution.adb_lock import migrate_keys
from app.modules.execution.adb_probe import host_readings
from app.modules.execution.adb_state import classify_state, parse_devices_detailed, parse_mdns_services
from app.shared.adb_errors import classify_error, ownership_note
from app.shared.visibility import assert_row_visible

# §7 原文「会话态进 Redis TTL 900s」。900s 是照抄的口径，不是算出来的：
# 配对码本身是分钟级即废的（§2.1），15 分钟只用来回答「这台刚刚配成过、别重复配对」。
PAIR_SESSION_TTL_S = 900
# 无线调试的连接口缺省值。与配对口是**两个不同端口**（§2.1：同一屏上两行不同的 `IP:端口`），
# 所以这一格只在调用方没填 connect_addr 时当便利缺省；真机这里通常是随机高位端口，
# 缺省大概率连不上，连不上就 422 指路——**缺省是便利，不是猜想**。
DEFAULT_CONNECT_PORT = 5555
# 配对口/连接口的字面校验到此为止：只要求「有端口且端口在合法区间」。IPv6 与 mDNS 主机名
# 都得放行（见 schemas._ADDR_MAX_LEN 那段），可达性由实发的 adb 判，不在这里按 IPv4 正则猜。
_ADDR_PORT_RE = re.compile(r"^(?P<host>[^:\[\]]+|\[[0-9a-fA-F:.]+\]):(?P<port>\d{1,5})$")
_PAIR_CODE_RE = re.compile(r"^\d{6}$")
# USB 读数里无线调试的监听端口（§2.7：`adb tcpip` 写的是 `service.adb.port`，
# 无线调试写的是这一条 `tls.port`，两键不是一回事，取错键等于读一个永远为空的属性）。
PROP_TLS_PORT = "service.adb.tls.port"
# `adb mdns services` 里唯一能当**连接口**用的类型。`_adb-tls-pairing._tcp` 是配对口，
# 拿它回填 serial 等于把「正在配对」的端口登记成连接口（§2.9 点名禁止 adb 自己的
# `ADB_MDNS_AUTO_CONNECT=all` 犯的系统错误）。discover_services 有一份同名单，但那是
# discover 的私有件、伴随它自己的建议逻辑；为改它而动了另一张已验收的清单，风险大于收益，
# 所以这里各写一处并把「为什么不用那条」写清楚（`adb_state.MDNS_SERVICE_TYPES[1]` 是同一枚）。
_MDNS_CONNECT_TYPE = "_adb-tls-connect._tcp"


def _pair_session_key(project_id: str, pair_addr: str) -> str:
    """会话键：`adb.pair.<项目>.<配对地址>`。

    键里带地址、值里也是地址，看着冗余，但两者职责不同：键是「按地址查配没配成」的索引，
    值留同一句是为了 `get_key` 回来即可判非空。**值里永不含六位码**（口径 1）。
    """
    return "adb.pair." + project_id + "." + pair_addr


def _split_addr(addr: str) -> tuple[str, int] | None:
    """`host:port` → (host, port)；读不出端口返回 None（**不猜 5555**）。

    主机侧刻意宽松：只要求「冒号左边非空、右边是 1-5 位数字」。IPv6 要方括号形式
    （`[fe80::1]:5555`）或经 `_host_port` 补好括号后才进得来；mDNS 主机名 `pixel-3a.local`
    也放行——按 IPv4 正则收窄会把合法写法判成非法，而可达性反正由实发的 adb 判，
    这里拦的只是「根本没读端口」这一种必然失败的输入。
    """
    m = _ADDR_PORT_RE.match((addr or "").strip())
    if m is None:
        return None
    port = int(m.group("port"))
    if port <= 0 or port > 65535:
        return None
    return m.group("host"), port


def _host_port(host: str, port: int) -> str:
    """拼 `host:port`；裸 IPv6 补方括号（`fe80::1:5555` 不成立，adb 会当主机名解析）。"""
    h = (host or "").strip()
    if ":" in h and not h.startswith("["):
        h = "[" + h + "]"
    return h + ":" + str(port)


def _wireless_gate(addr: str, transport: str, *, pt_gte_30: bool | None,
                   mdns_ok: bool | None) -> Plan:
    """配对前的**宿主侧**闸门，走 `connect_plan` 而不是自己比版本号（§5 矩阵唯一实现）。

    `sdk=None` 是如实：这一刻还没连上，设备侧 Android 版本确实没读到。于是两格「读不到」
    会被拒，处置各不相同——
    - `sdk_unknown` 在 `ADVISORY_GATES` 里（「因为连不上所以读不到，所以不许连」是自我拆台的
      门），放行：配对正是**产生**这个读数的动作。
    - `mdns_unprobed` **不放行**：mDNS 可用性是宿主侧事实，与设备连没连上无关，探一次就有答案；
      没探过去配对是白等一次 TLS 握手。所以 `host_readings()` 在这里必须是当场探的那一趟
      （它把含未知的读数**不缓存**，见 adb_probe:79-81，所以本函数拿到的 mdns_ok 从构造上
      不会是「上一轮的不知道」）。
    """
    return connect_plan(transport, addr, None, pt_gte_30=pt_gte_30, mdns_ok=mdns_ok)


def _pair_failure(verbatim: str, *, pair_addr: str, transport: str,
                  extra: dict[str, Any] | None = None) -> ApiError:
    """配对失败 → 422：adb 原话进 message + 分诊进 details（§9 规则 1/2/3）。

    **原话进 message 而不是只进 details**：§9 规则 2 要求未命中的原文「原文照抄」，而排错
    抽屉与审计的 `diff.error` 拿的都是 message——只塞 details 的话 adb 说过的字在审计里
    一个字都不剩，只剩我们自己的分诊句。

    分诊不许覆盖归因：`classify_error` 命中时 `where` 由规则表定，`default_where` 只在未命中
    那格生效。这里传 `host`：配对失败又不在已知病里，最可能的是执行机与设备之间网络不通
    （§9 规则 3 的免责句因此会带上「这不是你的设备的问题」）。

    原话先 `strip()`（同 `discover_services.py:205/218` 的既有口径）：Windows 的 adb 每行带
    `\r\n`，尾随控制符进了 message 就进了排错抽屉的 `<pre>` 与审计 `diff.error`——
    「原文照抄」指的是字不许换，不含替 adb 转达换行。
    """
    raw = verbatim.strip()
    know = classify_error(raw, default_where="host")
    details: dict[str, Any] = {
        "pair_addr": pair_addr,
        "transport": transport,
        "error_kind": know.kind,
        "error_where": know.where,
        # 命中与否都回这一格：排错抽屉要能区分「查过词表、没命中」（None）与「这个端点
        # 压根没分诊」（键缺失）。hint/action 是可选建议，缺了就是没话说；marker 是**归因
        # 依据**（§9 规则 2「你凭什么这么说」），未命中时它的答案就是 None 本身。
        "matched_marker": know.marker,
        "raw": raw,
    }
    if know.message:
        details["hint"] = know.message
    if know.action:
        details["action"] = know.action
    own = ownership_note(know.where)
    if own:
        details["ownership_note"] = own
    if extra:
        details.update(extra)
    return ApiError("pair_failed", raw, 422, details)


def _default_connect_addr(pair_addr: str) -> str:
    """没填连接地址时的缺省：配对地址的主机 + `DEFAULT_CONNECT_PORT`。

    端口读不出来是**报错**而不是缺省（在调用点已拦），因为「配对地址不带端口」意味着
    调用方没照 §2.1 读对话框，猜一个端口只会换来一句含义不明的「连不上」。
    """
    host, _port = _split_addr(pair_addr) or ("", 0)
    return _host_port(host, DEFAULT_CONNECT_PORT)


async def _take_names(db, project_id: str) -> set[str]:
    """本项目已占用的设备名（**含回收站**）。

    缺省名的避让分母必须与 `create_device_row` 的查重分母同宽（它按
    `project_id + name` 查全表、不排回收站），否则算出来的「不撞车」名字会在落库那一刀
    撞 409——用户看到的是「系统自己起的名字说我设备名重复」。
    """
    return {r.name for r in await _project_rows(db, project_id)}


async def _read_model_safe(serial: str) -> str | None:
    """缺省设备名要机型：读一次 `ro.product.model`，读不到回 None（**不让命名失败拖垮建档**）。

    为什么不复用 `_connect_verify` 的成果：那份成果在 `create_device_row` 内部，而名字要进
    它的入参。多一次 getprop 的代价，远小于把命名逻辑搬进建档函数（那会让建档背上
    与建档无关的职责，那份函数已经被 create/import/pair 三处共用）。
    """
    try:
        txt = (await adb_getprop(serial, "ro.product.model")).text.strip()
    except Exception:  # noqa: BLE001  命名是便利件，任何读数失败都不该把建档变成 500
        return None
    return txt or None


@service(
    perm="adb:device:create", effect="write", name="adb_device_pair",
    description="无线调试配对（D413）：adb pair 配对地址+六位码 → 成功才按通路 verbs 验证 → 落表；"
                "失败 422 带 adb 原话与 error_kind；六位码不入库不入审计，会话键 TTL 900s",
    http={"method": "POST", "path": "/adb-devices/pair", "tags": ["adb"], "status": 201},
)
async def adb_device_pair(payload: schemas.AdbDevicePairIn,
                          ctx) -> schemas.AdbDevicePairOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:create")
    assert ctx.db is not None

    pair_addr = payload.pair_addr.strip()
    connect_addr = (payload.connect_addr or "").strip()
    instance = (payload.mdns_instance or "").strip()
    code = payload.pair_code.strip()

    # ── 形状门（先于任何子进程）──────────────────────────────────────────
    # adb 对六位码零校验（实测 `abc` / `12` / 十六位全都拿去握手然后吃 protocol fault），
    # 所以在门口拦。schema 的 pattern 已拦过 HTTP 那一遍，这里再拦是给内部调用与
    # 「带路径参数的路由用 create_model 重建 body 模型」留的兜底（见 schemas 里的说明）。
    if not _PAIR_CODE_RE.match(code):
        raise ApiError("validation_failed",
                       "配对码必须是 6 位数字（设备「使用配对码配对设备」对话框里那行数字）",
                       422, {"pair_addr": pair_addr})
    if _split_addr(pair_addr) is None:
        raise ApiError("validation_failed",
                       "配对地址必须写成 地址:端口（无线调试页「使用配对码配对设备」里那行 IP:端口，"
                       "它是配对口、不是下面那行连接口）",
                       422, {"pair_addr": pair_addr})
    if connect_addr and _split_addr(connect_addr) is None:
        raise ApiError("validation_failed", "连接地址必须写成 地址:端口",
                       422, {"connect_addr": connect_addr})
    if payload.transport == "wireless_mdns" and not instance:
        raise ApiError("validation_failed",
                       "通路 wireless_mdns 的 serial 存的是 dns-sd 实例名（§4.1），"
                       "请从发现结果里带 mdns_instance；只想用 ip:port 请选 wireless_tls",
                       422, {"transport": payload.transport, "pair_addr": pair_addr})

    # adb 缺位要在**发配对之前**说清楚。`_connect_verify` 里也有一道，但那时 `adb pair`
    # 已经试过一轮：配对是要用户在手机上操作的长流程，等他点完确认才告知
    # 「这台执行机没装 adb」是最坏的一种失败。
    try:
        adb_executable()
    except RuntimeError as e:
        raise ApiError("validation_failed", str(e), 422, {"pair_addr": pair_addr}) from e

    # ── 宿主侧闸门 ─────────────────────────────────────────────────────
    host = await host_readings()
    gate = _wireless_gate(pair_addr, payload.transport,
                          pt_gte_30=host.pt_gte_30, mdns_ok=host.mdns_ok)
    if not gate.ok and gate.gate != "sdk_unknown":
        raise ApiError("validation_failed", str(gate.reason), 422,
                       {"pair_addr": pair_addr, "transport": payload.transport,
                        "gate": gate.gate, **gate.details})
    if not connect_addr:
        connect_addr = _default_connect_addr(pair_addr)

    # ── adb pair ──────────────────────────────────────────────────────
    res = await adb_pair(pair_addr, code)
    if not res.ok:
        # 判定只用 rc：见 adb_cli.adb_pair（实测所有可观测失败都是 rc=1 且原文在 stderr，
        # 而成功句后半段从未在真机取到证 ⇒ 不许按文本判）。超时也走这一格，
        # verbatim 会给出退出码兜底句，error_kind 由分诊表定。
        raise _pair_failure(res.verbatim, pair_addr=pair_addr,
                            transport=payload.transport,
                            extra={"timed_out": res.timed_out, "rc": res.rc})
    pair_text = res.text.strip()

    # ── 验证 + 建档（与 create/import 同一套，§7「走与 create 同一套验证与冲突检测」）──
    # 库里存什么由通路定（§4.1）：wireless_tls 存 `ip:port`、wireless_mdns 存实例名。
    serial = instance if payload.transport == "wireless_mdns" else connect_addr
    name = (payload.name or "").strip()
    if not name:
        name = _uniq_name(_name_seed(await _read_model_safe(serial) or serial),
                          await _take_names(ctx.db, payload.project_id))

    # 「已配对、只是没连上」必须与「配对本身失败」分得开：前者最贵的不是连接，是配对——
    # 端口一重启就变，而重新配对要在设备上重开对话框、可能换一个六位码。而此刻**库里没有行**
    # （建档是验证通过才 commit 的，见 create_device_row），所以「刷新地址」这一把还用不上：
    # 它需要已有档案。故这句话引导的是「改对连接地址再提交一次」——凭据已在执行机的
    # adb_known_hosts.pb 里，第二次提交不会再配对；等档案建起来，端口再漂才轮到「刷新地址」。
    try:
        d = await create_device_row(
            ctx.db, project_id=payload.project_id, user_id=ctx.user_id, name=name,
            serial=serial, transport=payload.transport, enabled=payload.enabled,
            project_public=payload.project_public)
    except ApiError as e:
        if e.code == "connect_failed":
            e.details.update({
                "paired": True,
                "pair_addr": pair_addr,
                "pair_text": pair_text,
                "refresh_hint": "配对已成功，只是没连上：连接端口每次设备重启都变。"
                                "请在设备上确认新端口后，把连接地址改对再提交一次即可建档。"
                                "配对码未过期期间不必重新配对，凭据已存进执行机；"
                                "建档之后端口再漂用「刷新地址」",
            })
        raise

    # ── 会话态（best-effort）───────────────────────────────────────────
    # 放在建档之后：Redis 故障不许把一次成功的配对+建档变成 500（那会让人重配一次，
    # 而重配可能因为设备侧「已配对」被拒）。session_saved=None 如实说「没读到」，
    # 不塌缩成 False（§13 纪律 1 的三态口径）。
    session_saved: bool | None = True
    try:
        await get_bus().set_key(_pair_session_key(payload.project_id, pair_addr),
                                pair_addr, ttl=PAIR_SESSION_TTL_S)
    except Exception:  # noqa: BLE001  Redis 挂了不改变「设备已建好」这个事实
        session_saved = None

    return schemas.AdbDevicePairOut(device=_out(d), paired_addr=pair_addr,
                                    connect_addr=connect_addr, pair_text=pair_text,
                                    session_saved=session_saved)


async def _usb_transport_serials(d: AdbDevice) -> list[str]:
    """枚举**当前活着的 USB transport**，并只留下硬件键能认领这台设备的那些。

    为什么不能拿库里那把 serial 直接读属性（这是本函数存在的理由）：走到 USB 兜底这一格
    的前提就是「无线那把地址已经连不上了」，而 `getprop` 和 connect 一样要用 `-s <串号>`
    选 transport——端口一漂，这个选择器指向的就是一个不存在的东西。所以必须先枚举，
    再从**真的在**的那几条里挑。

    认领口径照 §4.3 的两判据：
    - 档案里有硬件键 ⇒ 只认硬件键相同的那条 USB transport（两台机器都插在执行机上时，
      读错一台等于把 A 的 serial 改成 B 的端口，比不改更糟）；两条以上相同就都不认（多命中不猜）。
    - 档案里没有硬件键 ⇒ 全场只有一条 USB transport 才敢认，这是「唯一」而不是「猜」。
    """
    res = await adb_devices_detailed()
    if not res.ok:
        return []
    online_usb = [r.serial for r in parse_devices_detailed(res.text)
                  if r.usb and classify_state(r.raw_state).online]
    if not online_usb:
        return []
    hw = _hw_identity(d.hw_serial)
    if hw is None:
        return online_usb[:1] if len(online_usb) == 1 else []
    matched: list[str] = []
    for one in online_usb:
        # 命中两枚就可以停了：再多读一台也不会把「谁才是这台」读清楚，而多命中一律不猜。
        if len(matched) >= 2:
            break
        if await _read_hw_serial_safe(one) == hw:
            matched.append(one)
    return matched if len(matched) == 1 else []


async def _usb_tls_port(d: AdbDevice) -> str | None:
    """USB 通道读无线调试监听口：`getprop service.adb.tls.port`（§7「可走 USB」那一格）。

    值形态本机未取到证（§13 待实机），所以**只认纯数字**：空串、带单位、任何解析不出来的
    字符串都当「没读到」，绝不拿一个没把握的读数去改 serial。

    主机位沿用库里那把 serial 的主机：这条属性只给端口不给主机，而设备 IP 本身通常没变
    （变的是端口）；真换了 IP 会由下面的连接重验拦下，不会静默改错。
    """
    transports = await _usb_transport_serials(d)
    if not transports:
        return None
    txt = (await adb_getprop(transports[0], PROP_TLS_PORT)).text.strip()
    if not txt.isdigit():
        return None
    port = int(txt)
    if port <= 0 or port > 65535:
        return None
    return _host_port(_wifi_addr_from_serial(d.serial), port)


def _ip_literal(host: str) -> str | None:
    """把主机写成**规范 IP 字面量**；读不出 IP 一律回 None（交回字符串比较那一步）。

    为什么要这一层：`connect localhost:40123` 与 `connect 127.0.0.1:40123` 是同一台设备
    （就是这台宿主机自己），但档案里的 wifi_addr 会原样留下 `localhost`，而 mDNS 那一列
    打的是解析后的地址 —— 不做归一化，这台明明连得上的机器会被报成「本机 mDNS 清单里没有
    这台设备的无线调试广播」，一句听起来像设备不在线、实际是我们自己筛错的话。回环是这一类
    里唯一**不需要问 DNS** 就能判的一段（RFC 6761 把 `localhost` 固定解析到 127.0.0.1/::1），
    所以在这里钉死；其它主机名继续走字面比较，不做 DNS 反查。
    """
    h = (host or "").strip().rstrip(".").lower()
    if not h:
        return None
    if h.startswith("[") and h.endswith("]"):
        h = h[1:-1]
    zone = ""
    if "%" in h:  # 链路本地地址的 zone id（fe80::1%wlan0）不是地址的一部分
        h, _, zone = h.partition("%")
        zone = "%" + zone
    try:
        ip = ipaddress.ip_address(h)
    except ValueError:
        if h == "localhost":
            return "127.0.0.1"
        return None
    if ip.is_loopback:
        return "127.0.0.1"
    return ip.compressed + zone


def _mdns_host_matches(svc_host: str | None, host: str) -> bool:
    """mDNS 的 host 列能否认定就是库里那台主机。

    为什么要归一化而不是 `==`：`adb mdns services` 这一列在**部分 platform-tools 版本**上打的是
    `pixel-3a-abc123.local` 而不是点分 IP（本机 PT 37.0.0 的真实输出未取得证 ⇒ 两形态都按
    可能处理）。按 IP 精确相等去比会把"其实同一台"整列筛空，而筛空的表现是「没找到地址」——
    一句听起来像设备不在线、实际是我们自己筛错的话，比报错更难查。

    归一化只做**不会误伤**的那几步：转小写、去末尾根点、去 `.local` 后缀、回环主机收成
    `127.0.0.1`（见 `_ip_literal`）。
    做的是前缀比较而不是子串：`pixel-3a` 不许匹配上 `pixel-3ab`（那是另一台）。
    库里是**非回环** IP、清单里是主机名时**不匹配**——两者之间没有字符串桥梁，硬猜等于替用户
    编故事，那一格由调用方如实报「清单里有 N 条但主机列对不上」。
    """
    want = (host or "").strip().rstrip(".").lower()
    got = (svc_host or "").strip().rstrip(".").lower()
    if not want or not got:
        return False
    if got == want:
        return True
    want_ip, got_ip = _ip_literal(want), _ip_literal(got)
    if want_ip is not None and got_ip is not None:
        return want_ip == got_ip
    if got.endswith(".local") and got[: -len(".local")] == want:
        return True
    return False


async def _discover_addrs(d: AdbDevice, host: str) -> tuple[list[str], str, int]:
    """自动找回地址：mDNS 优先、USB 读数兜底（§7「mDNS 优先、手填兜底、可走 USB」）。

    返回 `(候选, 来源, 主机列对不上的连接口条数)`。第三枚不是装饰：它是
    「设备在广播但对不上号」与「设备压根没广播」的唯一区分依据，缺了它两种完全不同的
    故障会共用同一句「没找到」。

    `adb devices` 那一路刻意不用：端口漂移之后新端口**还没 connect**，压根不在枚举清单里
    （fake 的 `disconnect_drops` 一开，旧那条还会被删掉），拿枚举当来源等于在最需要它的
    时刻失明。mDNS 是 adb 官方给的漂移解，所以它排第一。

    USB 兜底只对 `wireless_tls` 开：`service.adb.tls.port` 是无线调试写的那个键，
    而 tcpip 走的是 `service.adb.port`（§2.7 两个键不是一回事），且固定 5555 根本不漂——
    对 tcpip 行读 tls.port 是拿一个与本通路无关的读数去改 serial。

    只取 `_adb-tls-connect._tcp`：`_adb-tls-pairing._tcp` 是**配对口**，把正在配对的端口
    登记成连接口正是 §2.9 点名批评 adb `ADB_MDNS_AUTO_CONNECT=all` 犯的那个错。
    `wireless_mdns` 通路在上面就被拒了（实例名行不许人回填地址），所以这里不再按实例名筛。
    """
    res = await adb_mdns_services()
    if not res.ok:
        return [], "mdns", 0
    out: list[str] = []
    unmapped = 0
    for svc in parse_mdns_services(res.text):
        if svc.service != _MDNS_CONNECT_TYPE or svc.port is None:
            continue
        if svc.host is None or svc.host == "":
            # 没有 host 列就没法归属到某台设备。但库里这把 serial 的主机就是用户填的那一位，
            # 无 host 时按「同一条广播」处理比丢掉更接近 adb 自己的做法（它也是拿这条去连的）。
            addr = _host_port(host, svc.port)
        elif _mdns_host_matches(svc.host, host):
            # 命中的是 .local 名时**仍用库里的 IP** 拼地址：这台设备在用户手上就是那个 IP 可达，
            # `.local` 在 Windows 上能不能解析取决于机型与 mDNS 解析器，我们不该赌。
            addr = _host_port(host, svc.port)
        else:
            unmapped += 1
            continue
        if addr not in out:
            out.append(addr)
    if out:
        return out, "mdns", unmapped
    if d.transport == "wireless_tls":
        usb = await _usb_tls_port(d)
        if usb:
            return [usb], "usb_tls_port", unmapped
    return [], "mdns", unmapped


def _unchanged_out(row: AdbDevice, *, source: str, old_serial: str, new_serial: str,
                   lock_migrated: bool | None = None, note: str | None = None,
                   candidates: list[str] | None = None,
                   ) -> schemas.AdbDeviceRefreshAddrOut:
    """「本轮什么都没改成」的响应，三格共用一个构造点。

    这是**正常响应**而不是失败（幂等重跑的正当形状）：地址本就一致、上一轮已经搬完、
    或新地址上正挂着执行锁——三种都不该让人以为操作出错了，但必须各给一句原因，
    否则"改了没改"在界面上看不出来。
    """
    return schemas.AdbDeviceRefreshAddrOut(
        device=_out(row), source=source, old_serial=old_serial, new_serial=new_serial,
        changed=False, lock_migrated=lock_migrated,
        candidates=list(candidates or []), note=note)


@service(
    perm="adb:device:update", effect="write", name="adb_device_refresh_addr",
    description="无线端口漂移刷新（D413）：mDNS → USB getprop service.adb.tls.port → 手填三源找回"
                "此刻的连接地址，**重验通过才改 serial**，并按心跳口径把执行锁键同批搬过去",
    http={"method": "POST", "path": "/adb-devices/{device_id}/refresh-addr", "tags": ["adb"]},
    resident=False,
)
async def adb_device_refresh_addr(payload: schemas.AdbDeviceRefreshAddrIn,
                                  ctx) -> schemas.AdbDeviceRefreshAddrOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("adb:device:update")
    assert ctx.db is not None
    d = await _device(ctx.db, payload.project_id, payload.device_id)
    assert_row_visible(d, ctx, what="ADB 设备不存在")
    if d.status == STATUS_RECYCLED:
        raise ApiError("not_found", "ADB 设备不存在（在回收站，请先恢复）", 404,
                       {"device_id": d.id})
    if d.transport not in _ADDR_TRANSPORTS:
        # usb 的串号由 USB 栈给、wireless_mdns 存的是实例名（adb 自己跟地址，§2.9）——
        # 两条都没有「端口漂移要人回填」这件事。对 mdns 行改 serial 更是把实例名换成
        # 一把会漂的 ip:port，**主动**把这台设备退回老路。
        raise ApiError("validation_failed",
                       "只有无线调试（存地址）需要刷新地址：通路 " + d.transport +
                       (" 的地址由 adb 自己跟随，不需要人回填"
                        if d.transport == "wireless_mdns" else " 的串号由 USB 栈决定"),
                       422, {"device_id": d.id, "transport": d.transport})

    old_serial = d.serial
    host = _wifi_addr_from_serial(old_serial)
    new_addr = (payload.new_addr or "").strip()
    unmapped = 0
    if new_addr:
        if _split_addr(new_addr) is None:
            raise ApiError("validation_failed", "手填地址必须写成 地址:端口",
                           422, {"device_id": d.id, "new_addr": new_addr})
        candidates: list[str] = [new_addr]
        source = "manual"
    else:
        candidates, source, unmapped = await _discover_addrs(d, host)

    if not candidates:
        # 「没找到」必须分两格说：清单里一条都没有＝设备没广播/不在线；有但对不上号＝
        # 主机列形态与库里那把 serial 对不上（§2.9 部分 PT 打 .local 名）。后者的处置是
        # 手填，前者的处置是去设备上开无线调试——说错的那句会让人查错方向。
        raise ApiError("not_found",
                       "没有找到设备 " + old_serial + " 此刻的连接地址："
                       + (str(unmapped) + " 条无线调试广播的主机列与 " + host +
                          " 对不上（部分 platform-tools 打的是 .local 主机名而非 IP），"
                          "请按设备「无线调试」页当前 IP:端口手填 new_addr"
                          if unmapped else
                          "本机 mDNS 清单里没有这台设备的无线调试广播"
                          "（未广播 / 组播不可达 / 设备不在线），也没有可读的 USB 通道；"
                          "请在设备「无线调试」页读当前 IP:端口后手填 new_addr"),
                       422, {"device_id": d.id, "transport": d.transport, "host": host,
                             "mdns_unmapped": unmapped})
    if len(candidates) > 1:
        raise ApiError("ambiguous",
                       "同一主机 " + host + " 上找到 " + str(len(candidates)) +
                       " 个无线调试连接口，无法唯一确定；请用 new_addr 指定",
                       422, {"device_id": d.id, "host": host, "candidates": candidates,
                             "source": source})
    new_serial = candidates[0]
    if new_serial == old_serial:
        return _unchanged_out(d, source=source, old_serial=old_serial,
                              new_serial=new_serial, candidates=candidates,
                              note="找到的地址与库里一致，无需刷新")

    # ── 重验（改 serial 之前）─────────────────────────────────────────
    # PATCH 拒改 serial 那条纪律在这里靠这一刀兑现：连不上的对象不该静默入库。
    # 验证不过 ⇒ serial 保持原值、锁键不动、库一行都不写（下面没有任何赋值在此之前）。
    try:
        v = await _connect_verify(new_serial, transport=d.transport)
    except ApiError as e:
        e.details.setdefault("device_id", d.id)
        e.details.setdefault("old_serial", old_serial)
        e.details.setdefault("candidates", candidates)
        e.details.setdefault("source", source)
        raise

    # ── 硬件身份复核 ──────────────────────────────────────────────────
    # 端口漂移只改端口，不改物理设备。硬件键**读得到**却与库里不同 ⇒ 那个端口上是
    # 另一台设备，落库就是把这行档案改指向别人的机器（§4.3 抢锁的另一个成因）。
    # 新键读不到（None / `????????????` 占位）时**放行**：读不到 ≠ 不是同一台，
    # 与 `_hw_identity` 把占位读数排除出比对的口径同源。
    new_hw = _hw_identity(v.hw_serial)
    if new_hw is not None and _hw_identity(d.hw_serial) not in (None, new_hw):
        raise ApiError("conflict",
                       "新地址 " + new_serial + " 上的设备硬件序列号是 " + str(new_hw) +
                       "，与这行档案登记的 " + str(d.hw_serial) + " 不是同一台物理设备——"
                       "端口漂移只改端口不改设备，请核对后手填正确地址",
                       422, {"device_id": d.id, "old_serial": old_serial,
                             "new_serial": new_serial, "source": source,
                             "old_hw_serial": d.hw_serial, "new_hw_serial": new_hw,
                             "candidates": candidates})

    # 项目内已有别的行认领这台设备（含回收站）⇒ 两行会抢同一枚按 serial 命名的执行锁。
    # 命中就**不改**，并把那一行原样回出去：这是上一轮已经搬完的幂等重跑形状，
    # 前端据此直接跳到那台设备，而不是再点一次刷新（点了也还是这个结果）。
    hit = await _serial_conflict(ctx.db, payload.project_id, serial=new_serial,
                                 hw_serial=v.hw_serial, exclude_id=d.id)
    if hit is not None:
        return _unchanged_out(hit, source=source, old_serial=old_serial,
                              new_serial=new_serial, lock_migrated=None,
                              candidates=candidates,
                              note="新地址这台设备已由「" + hit.name + "」（" + hit.serial +
                                   "）认领，两行会抢同一把执行锁，故不改动本行")

    # ── serial 与锁键同批搬（heartbeat.py:534-552 的既有口径）──────────
    d.serial = new_serial
    await ctx.db.flush()
    mig = await migrate_keys(old_serial, new_serial)
    if not mig.migrated:
        # 目标键上正挂着执行锁 = 那把设备此刻有人在用。整单撤回，本轮不改：serial 搬了
        # 而锁键没搬，正在跑的 run 释放时会去删一把不存在的键，而新 serial 上那把没人认领的
        # 锁要占到 TTL 到期才放（adb_lock.migrate_keys 的 reason=target_exists）。
        d.serial = old_serial
        await ctx.db.flush()
        return _unchanged_out(d, source=source, old_serial=old_serial,
                              new_serial=old_serial, lock_migrated=False,
                              candidates=candidates,
                              note="新地址上正挂着执行锁（" + str(mig.reason) +
                                   "），说明这台设备此刻有人在用，本轮不改，请稍后再试")

    # 硬件键只在**读得到**时才更新：`????????????` 是 adb 对「此刻读不到」的固定输出，
    # 照 `v.hw_serial or ...` 那种写法它会被当成一个读数存进档案，把好端端的身份键换成
    # 一串问号——比对时占位串已被 `_hw_identity` 排除，于是这行从此失去硬件判据，
    # 下次漂移刷新只能靠 serial 字面认设备（正是 §4.3 要避免的那半条腿）。
    d.hw_serial = _hw_identity(v.hw_serial) or d.hw_serial
    d.wifi_addr = _wifi_addr_of(d.transport, new_serial, None)
    d.last_state = _state_frame(model=v.model_name, os_version=v.os_version,
                                online=v.state.online, battery_level=None,
                                st=v.state, sdk=v.sdk, hw_serial=v.hw_serial)
    d.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.AdbDeviceRefreshAddrOut(
        device=_out(d), source=source, old_serial=old_serial, new_serial=new_serial,
        changed=True, lock_migrated=True, candidates=list(candidates))


__all__ = ["DEFAULT_CONNECT_PORT", "PAIR_SESSION_TTL_S", "PROP_TLS_PORT",
           "adb_device_pair", "adb_device_refresh_addr"]
