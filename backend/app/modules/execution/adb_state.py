"""adb 设备状态的分类器（D403-a，计划 §2.2/§2.3/§4.2）：原文 → 六档 + 病历归属。

为什么单独一个文件、且是**纯函数零 IO**：这张表同时被心跳、建连首帧、执行核和排错抽屉
读，任何一处自己判一遍就会漂移（本仓「同一个谓词两处手抄」栽过太多次）。判定用粗六档、
排错用原文——`raw_state` 与 `last_error` 一并留着，**不丢信息才敢收档**（§4.2 D403-a）。

三条口径：

- **`online = (auth_state == "ready")`**，其他五档一律 False。这两个字段最容易互相打架，
  所以 online 由本模块**派生**而不是由调用方填。
- **未知 state 归 `error` 并保留原文**（§2.2：adb 有 11 种 state，硬编码白名单一定会漏）。
  归 error 而不是 unknown：unknown 只留给「根本没读到 state」——两者病历不同。
- **本模块只认状态串本身**。§2.3 那张完整错误原文表（配对码错、protocol fault、
  connection refused…）归 D415 的 `shared/adb_errors.py`；这里只带上从 state 就能定性的
  两种宿主机文本，因为它们是 `get-state` 的输出、心跳每轮都会碰到，等 D415 会让本卡的
  `error_kind` 出参缺一大截。

契约 4：只依赖 stdlib + `app.shared`（见下面 import `adb_errors` 处那段理由）。
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from typing import Any

# 病历归属词表（§4.2 的 error_kind）：值域是 D415 合流表（`shared/adb_errors.ERROR_KINDS`，
# 九值）的**子集**——状态读数这一侧只发得出 auth/connection/host/other 这四枚，
# credential/permission/pairing/network/unknown 是**建连动作**的病历（D413 才有素材区分）。
# 取引用而不是在这里再抄一份四元组：抄一份就出现「同一词表两处定义」，将来合流表加值
# 这里必然漏。子集关系由 tests/test_d415_adb_errors.py 静态钉住。
#
# 为什么 import `app.shared` 不算破坏上面那句「只依赖 stdlib + 同包」：那条口径要挡的是
# **别人反向指我**（adb_state 被心跳、执行核、服务层同时读）。同目录先例是
# `execution/adb_probe.py` 早就 import `shared/adb_flavor.py`。这条边的方向性有实测依据：
# `app/shared/*.py` 全树**零 `app.modules.*` import**（对 `app.core` 有依赖，但 core 在
# 本模块下方，指不到 execution ⇒ 无环；由 `tests/test_d415_adb_errors.py` 的 AST 腿钉住，
# 那条腿同时把 `shared/adb_errors.py` 自己钉成零 app.* —— 它是本模块唯一的 shared 依赖，
# 它若开始 import 领域模块，环就从这里长出来）。
# 契约 4（pyproject.toml:249）禁的也只是 `app.modules.*`。
from app.shared.adb_errors import STATE_ERROR_KINDS as ERROR_KINDS
from app.shared.adb_errors import classify_error

# 六档词表（§4.2）：卡片着色、筛选与 `online` 派生都只看这六个值。
AUTH_STATES = ("ready", "authorizing", "unauthorized", "connecting", "offline", "error",
               "unknown")

# `last_error` 进 JSON 帧前的截断长度：原文一字不改地存会随每轮心跳把行撑大
# （libusb 那条权限提示一行就几百字节），但排错抽屉要能看见开头——截尾不截头。
_ERROR_CLIP = 400

# state → (auth_state, error_kind)。表里没有的一律 ("error", "other")。
# 逐行为什么这么归（§2.2 的 11 档 + STF 六档口径）：
#   device        正常，唯一算在线的一档
#   unauthorized  transport 在但主机 RSA 密钥未被接受 → 用户要点「允许 USB 调试」
#   authorizing   授权协商中（等 2–5s，别急着重连）
#   connecting    连接中（新档：track-devices 会推它，旧代码当离线会假红）
#   offline       transport 在但 adbd 未就绪 / TCP 半开 → 先 reconnect
#   bootloader / recovery / rescue / sideload / detached  无跑测试意义 → error
#   host          adb 自己列出的伪设备行，不是设备 → error
_STATE_TABLE: dict[str, tuple[str, str | None]] = {
    "device": ("ready", None),
    "unauthorized": ("unauthorized", "auth"),
    "authorizing": ("authorizing", "auth"),
    "connecting": ("connecting", None),
    "offline": ("offline", "connection"),
    "bootloader": ("error", "other"),
    "recovery": ("error", "other"),
    "rescue": ("error", "other"),
    "sideload": ("error", "other"),
    "detached": ("error", "other"),
    "host": ("error", "host"),
}

# 状态串位置偶尔出现的不是 state 而是宿主机文本（Linux 的 `no permissions (...)`，§2.2
# 末行：它出现在 devices 输出的 state 列）。归 host = 运维问题不是设备问题。
_HOST_MARKERS = ("no permissions (", "protocol fault (couldn't read status")

# 六档 → 一句能照着做的话（§2.3 的「该给用户的话」列，逐字取自那张表）。
# 为什么放在**这里**而不是等 D415 的 `shared/adb_errors.py`：`devices` 那一列只给状态词、
# 不给错误原文，心跳抓到 `unauthorized` 时如果 last_error 留 None，卡片上就只有一个冷冰冰的
# 「离线」——用户看不出「其实连着，只差在设备上点一下允许」。D415 合流时按 auth_state 复用
# 这张表即可，别再手抄第二份。
AUTH_HINTS: dict[str, str] = {
    "unauthorized": ("设备未授权：点亮屏幕，在「允许 USB 调试」上点允许；"
                     "Android 11+ 的授权可能 7 天到期，需要重新授权"),
    "authorizing": "设备正在协商授权，等 2–5 秒再刷新，先别急着重连",
    "connecting": "正在连接这台设备，稍后刷新",
    "offline": "设备离线：先重连（USB 用 adb reconnect，网络通路断开再连），"
               "不行就拔插一次线或重启 adbd",
}


def auth_hint(auth_state: str) -> str | None:
    """六档里「用户能自己做点什么」的那几档的人话；ready/unknown 没有可给的指引。"""
    return AUTH_HINTS.get(auth_state)


@dataclass(frozen=True)
class DeviceState:
    """一台设备一次读数的归一结果（进 `last_state` 帧的就是这四个键 + online）。"""

    auth_state: str
    raw_state: str | None
    online: bool
    error_kind: str | None
    last_error: str | None


def clip_error(text: str | None) -> str | None:
    """截断 adb 原文（不翻译、不改写、不吞；只裁长度）。空串回 None。"""
    if not text:
        return None
    one = " ".join(text.split())
    return one[:_ERROR_CLIP] + "…" if len(one) > _ERROR_CLIP else one


def classify_state(raw: str | None, *, error_text: str | None = None,
                   error_kind: str | None = None) -> DeviceState:
    """把 adb 的 state 原文归成六档 + 病历；None/空 = 「没读到」= `unknown`。

    `error_text` 是配套的 adb 原文（比如 get-state 的 stderr），只用来定 host 类病历。
    `error_kind` 是**兜底归属**：由调用方（`parse_get_state` 末段）从 D415 的分诊表拿到的
    病历值，**只在本模块 marker 表全不命中时**采用——命中 marker 时以本模块为准，因为 state
    列的文本比配套的错误原文更贴近「这台设备现在怎么了」。传 None（直接调用）时，
    行为与 D415 之前一字不差——这条是既有 8 个调用点的兼容保证，由测试钉住。
    """
    text = (raw or "").strip()
    err = clip_error(error_text)
    if not text:
        return DeviceState(auth_state="unknown", raw_state=None, online=False,
                           error_kind=error_kind, last_error=err)
    hit = _STATE_TABLE.get(text)
    if hit is None:
        for marker in _HOST_MARKERS:
            if text.startswith(marker) or (err is not None and err.startswith(marker)):
                return DeviceState(auth_state="error", raw_state=text, online=False,
                                   error_kind="host", last_error=err or clip_error(text))
        # 词表外的新 state（adb 会加，§2.2 明文）：归 error，原文必须留在 raw_state
        return DeviceState(auth_state="error", raw_state=text, online=False,
                           error_kind="other", last_error=err or clip_error(text))
    auth, kind = hit
    return DeviceState(auth_state=auth, raw_state=text, online=auth == "ready",
                       error_kind=kind, last_error=err)


# `get-state` 失败时的原文 → state 词。§2.3 的表在这里第一次被真正用上：判据是**原文子串**，
# 不是退出码（`adb reconnect` 对不存在的 serial 实测 rc=0 零输出，说明 adb 这一层"没报错"
# 从来不等于"做到了"）。顺序有意义：先具体（still authorizing）后泛（unauthorized/offline）。
_ERROR_STATE_MARKERS: tuple[tuple[str, str], ...] = (
    ("no permissions (", "no permissions ("),
    ("protocol fault (couldn't read status", "protocol fault (couldn't read status"),
    ("still authorizing", "authorizing"),
    ("still connecting", "connecting"),
    ("unauthorized", "unauthorized"),
    ("offline", "offline"),
)

# 「这台 server 的 transport 表里没有它」的两种原文（PT 37.0.0 实测/字面量各一枚）。
# §2.3：≈还没 connect 或被 kill-server 冲掉，**≠设备坏了**——所以归 offline（走重放），
# 不归 error；也不许对用户说"设备不存在"。
_NOT_FOUND_MARKERS = ("not found", "no such device")


def parse_get_state(result: Any) -> DeviceState:
    """`adb get-state` 的结果 → 归一状态（唯一解析点，心跳/建连/重连端点共用）。

    参数用鸭子类型（ok/text/error/verbatim 四件）而不是 import AdbResult：本模块必须零依赖，
    而 adb_cli 在心跳与设备服务里已经是另一个 import——两边互相指就会绕出循环。

    失败原文取 `verbatim`（stderr→stdout→退出码）而不是 `error`：`error` 在 rc≠0 且 stderr
    为空时给的是我们编的「adb 命令退出码 N」，拿它去撞上面那两张 marker 表永远撞不中，
    于是所有读不到 state 的失败都退化成 `unknown`——而 §2.3 那张表本来是能让它们各归各档的。
    """
    if result.ok:
        return classify_state(result.text.strip())
    err = (getattr(result, "verbatim", "") or result.error or "").strip()
    for marker in _NOT_FOUND_MARKERS:
        if marker in err:
            return DeviceState(auth_state="offline", raw_state=None, online=False,
                               error_kind="connection", last_error=clip_error(err))
    for marker, raw in _ERROR_STATE_MARKERS:
        if marker in err:
            return classify_state(raw, error_text=err)
    # marker 表全不命中：这段原文本模块认不得，交给 D415 的分诊表（`shared/adb_errors.py`）
    # 归一次病历。归不了它也给 `unknown` + 原文照抄——所以这里**不是**"看不懂就当 other"，
    # 而是把"看不懂"如实写进帧里，排错抽屉据此展示原文而不是我们的猜测。
    return classify_state(None, error_text=err, error_kind=classify_error(err).kind)


# `adb devices` 的表头与噪声行：它们不是设备，混进返回值就等于凭空多一台机器。
# `* daemon not running; starting now ...` 与 `* daemon started successfully` 是 adb
# 自己起的守护进程提示（第一枚在未登录过的主机上必然出现），也在这一层滤掉。
_DEVICES_NOISE = ("list of devices attached", "* daemon", "error:", "adb server")


def parse_devices(text: str | None) -> list[tuple[str, str]]:
    """`adb devices` 的 stdout → `[(serial, 原文 state)]`（D410 的端口找回与 D403 的枚举共用）。

    放这里而不是 adb_cli：CLI 层的职责是「发指令、收字节」，解析 state 与归一 state 是同一
    件事的两半，分在两个文件就会各认一种 state（§2.2 的 11 档里新加一档时必漏一处）。
    只剥到「serial + state」两列——`-l` 的扩展列由本模块的 `parse_devices_detailed` 自己解析，
    它拿到的 raw_state 与本函数同源。
    """
    rows: list[tuple[str, str]] = []
    for line in (text or "").splitlines():
        ln = line.strip()
        if not ln or ln.lower().startswith(_DEVICES_NOISE):
            continue
        # 分隔符是制表符，但 Windows 上有人手工拼的 fixture 用空格；两样都认，
        # 而 serial 本身不含空白，所以切第一段永远安全。
        parts = ln.replace("\t", " ").split(" ", 1)
        if len(parts) != 2:
            continue
        serial, state = parts[0], parts[1].strip()
        if serial and state:
            rows.append((serial, state))
    return rows


# `-l` 长格式与 track 帧的扩展列（本机 PT 37.0.0 实测：`product:` `model:` `device:`
# `transport_id:` 都在，`usb:` 只在真 USB transport 上出现）。
# 为什么**扫 key 而不是按列序切**：§4.1 里 serial 的取值域含 dns-sd 实例名，那玩意可以带空格
# （实例名 `Pixel 7` 的 serial 就是 `Pixel 7:45123`——见 §4.1）。按第 1/2/3 个空格切列会把
# `Pixel` 当 serial、`7:45123` 当 state；扫固定 key 与 serial 里有没有空格彻底无关。
_EXTRAS_RE = re.compile(r"\b(product|model|device|usb|transport_id):(\S+)")

# 长度前缀的合法形状：**恰好四位** `[0-9a-fA-F]`。为什么不直接 `int(head, 16)` 包 try：
# Python 的 int() 接受 `-0016`（负数 → 后面切片悄悄歪一位，整份清单读歪且不报错）、
# `0_16`（下划线分隔）、` 016`（前导空格），这些都不是 adb 会发的字节。把它们当"合法但读歪"
# 是最坏的一种假绿：流继续活着、清单继续变。所以先匹配形状，形状不对＝错位＝重启流。
_HEAD_RE = re.compile(r"[0-9a-fA-F]{4}")

# 一帧 payload 的长度上限：实测最长行约 100 字节，adb 自己的 DDPMSVC 上限是 4096。
# 超过它只可能是**错位**（长度前缀读歪了），此时"再等等就齐了"是假的——等下去就是
# 计划 §13 风险表点名的「状态冻在上一轮」。判流断重启比等待诚实。
_FRAME_MAX = 4096


@dataclass(frozen=True)
class DeviceRow:
    """`devices -l` / track 帧里的一行：serial + state 原文 + 扩展列。

    `raw_state` 保持**原文**（判定仍走 classify_state）；`extras` 只放 adb 真给了的 key，
    缺的 key 是"没有这个字段"而不是"空字符串"——`usb` 在网络上就没有，编个空串会让
    排错抽屉显示一条假的"USB 口：无"。
    """

    serial: str
    raw_state: str
    extras: dict[str, str] = field(default_factory=dict)

    @property
    def transport_id(self) -> str | None:
        return self.extras.get("transport_id") or None

    @property
    def model(self) -> str | None:
        return self.extras.get("model") or None

    @property
    def usb(self) -> bool:
        """这一行是**真 USB transport** 吗：判据 = `-l` 给了 `usb:` 列（物理端口路径）。

        为什么用「有没有这一列」而不是「serial 里有没有冒号」：serial 的取值域里
        tcpip / wireless_tls 是 `ip:port`、wireless_mdns 是 dns-sd 实例名（§4.1），
        实例名里也可以有冒号；而 `usb:` 是 adb 只在 USB transport 上打的列（§2.2 实测），
        网络那一侧一个字都不给。拿列判是 adb 给的证据，拿串号形状判是我们猜的。
        """
        return bool(self.extras.get("usb"))


def parse_device_row(line: str | None) -> DeviceRow | None:
    """一行（窄或 `-l`）**共用**的解析：列归属只在这里判一次。

    serial/state 的切分顺序：① 制表符（窄格式的真分隔符）；② 连续 ≥2 空格（`-l` 的
    22 宽补齐字段，本机实测 13 字符串号后正好 10 个空格）；③ 单个空格（老 fixture 手写的
    `serial state`）。为什么留 ③：本机没有真 USB 设备，`usb:` 列的确切摆放**没取到证**，
    真机万一在这里少补一个空格，宁可退回"两列读对、extras 少读"，也不要 serial 读歪——
    serial 读歪是把一台好设备登记成一台不存在的机器，extras 少读只是少一列展示。
    """
    ln = (line or "").strip()
    if not ln or ln.lower().startswith(_DEVICES_NOISE):
        return None
    hits = list(_EXTRAS_RE.finditer(ln))
    prefix = ln[: hits[0].start()] if hits else ln
    cut = -1
    for sep in ("\t", "  "):
        idx = prefix.find(sep)
        if idx > 0:
            cut = idx
            break
    if cut > 0:
        serial, state = prefix[:cut].strip(), prefix[cut:].strip()
    else:
        parts = prefix.split(" ", 1)
        if len(parts) != 2:
            return None
        serial, state = parts[0].strip(), parts[1].strip()
    if not serial or not state:
        return None
    extras = {m.group(1): m.group(2) for m in hits}
    return DeviceRow(serial=serial, raw_state=state, extras=extras)


def parse_devices_detailed(text: str | None) -> list[DeviceRow]:
    """`adb devices -l` 的 stdout → `DeviceRow` 列表（表头与 daemon 噪声同 parse_devices 滤）。"""
    rows: list[DeviceRow] = []
    for line in (text or "").splitlines():
        row = parse_device_row(line)
        if row is not None:
            rows.append(row)
    return rows


# ── `adb mdns services` 的清单解析（D403 发现层与 D401 自检页共用）────────────
# 为什么也放这里：`mdns services` 的原文有两处要读（自检页数条数、发现层逐条列设备），
# 各切一遍就会在「一处认得表头、一处把表头当服务」时分叉出两个数字（§2.9）。
# 数数与列清单必须是同一个解析结果的 len 与它自己。
_MDNS_SERVICES_HEADER = "List of discovered mdns services"

# 三类服务类型（§2.9 逐字来自 `adb_mdns.h` / `daemon/mdns.cpp`）。**认识它们才敢决定
# 哪一条能连**：把 `_adb-tls-pairing._tcp`（配对口）当连接口去 connect 是 §2.9 明确禁止
# 的动作（adb 的 `ADB_MDNS_AUTO_CONNECT=all` 就犯这个错，我们不许开 all）。
MDNS_SERVICE_TYPES = ("_adb._tcp", "_adb-tls-connect._tcp", "_adb-tls-pairing._tcp")


@dataclass(frozen=True)
class MdnsService:
    """一条已发现的 dns-sd 服务。

    `instance` 就是 §4.1 里 `wireless_mdns` 通路存进 `serial` 列的那个值——
    `socket_spec.cpp` 认它并在重连时跟随地址变化（§2.9），所以它是端口漂移的官方解。
    没有实例名（真机确实会广播没有实例名的服务，adb 自己那一列给空）时它是 None：
    **没有实例名就没法存成 `wireless_mdns`**，只能退回 `host:port`（会漂）。
    """

    service: str
    instance: str | None
    host: str | None
    port: int | None
    raw: str


def _mdns_tail(tokens: list[str]) -> tuple[str, str | None, int | None]:
    """从「service 之后的所有列」还原 (instance, host, port)，右端锚定。

    为什么要这个函数而不是 `parts[1], parts[2], parts[3]`：真机与 fake 都用制表符分列
    （空字段留空串，所以恒 4 段），但**空白分列时空字段会塌掉**——实例名为空的那台
    （厂商固件真有这样的）只剩 3 段，按位置取就把 host 当 instance、port 当 host。
    右端锚定的依据是各字段的性质：port 恒纯数字、host 恒不含空白，只有 instance 可能含空格，
    所以「从右数」是唯一能保住 instance 里空格的切法。
    某些 adb 版本把 host 与 port 合成一列 `192.168.1.23:42611`，一并在这里拆开。
    """
    port: int | None = None
    host: str | None = None
    rest = list(tokens)
    if rest and rest[-1].isdigit():
        port = int(rest.pop())
    elif rest and ":" in rest[-1] and rest[-1].rsplit(":", 1)[1].isdigit():
        host_txt, port_txt = rest[-1].rsplit(":", 1)
        port = int(port_txt)
        rest[-1] = host_txt
    if rest:
        host = rest.pop() or None
    return " ".join(rest).strip(), host, port


def parse_mdns_services(text: str | None) -> list[MdnsService]:
    """`adb mdns services` 的 stdout → 结构化清单（唯一解析点）。

    表头、空行与 daemon 提示都不算服务：真机空清单也只有表头 + 空行，
    数非空行会恒得 1（platform_services 原来那句注释记的就是这个坑，解析收拢到
    这里之后由本函数一处负责，自检页的条数与发现层的清单构造上是同一个 len）。

    认不出来的行**整行跳过**，但认得出的行把原文留在 `raw` 里，排错抽屉要能看见
    adb 到底打过什么——静默丢弃 + 不留原文＝「清单少了两条但没人知道为什么」。
    """
    out: list[MdnsService] = []
    for line in (text or "").splitlines():
        ln = line.strip()
        if not ln or ln.lower() == _MDNS_SERVICES_HEADER.lower() \
                or ln.lower().startswith(_DEVICES_NOISE):
            continue
        # 制表符分列保留空字段（列位固定），空白分列会塌掉空字段——两种都交给
        # `_mdns_tail` 的右端锚定处理，所以这里只按分隔符切开、空白切法顺手去空串。
        tokens = ln.split("\t") if "\t" in ln else [t for t in ln.split() if t]
        if len(tokens) < 2:
            continue
        service, tail = tokens[0], tokens[1:]
        # 制表符分列时列位是固定的（adb 按 `%s\t%s\t%s\t%s` 打，空字段是空串），
        # 所以段数不足 4 也不能按位置硬取——统一交给右端锚定，两种分列法走同一条路。
        instance, host, port = _mdns_tail(tail)
        out.append(MdnsService(service=service, instance=instance or None,
                               host=host, port=port, raw=ln))
    return out


@dataclass(frozen=True)
class TrackRead:
    """track-devices 字节缓冲的一次消费结果。

    - `snapshots`：本次读出的**完整清单**，每份都是全量（不是增量）；空清单是 `()` 而不是
      缺席——「设备被拔干净」必须是一个能表达的事实，见 parse_track_read 里那段 0 台设备的推演。
    - `rest`：还没凑齐一帧的尾巴，下一轮把新字节接在后面再喂进来。
    - `ok=False` + `error`：分帧错位（长度前缀不是十六进制、或声明长度超上限）。这不是"再等等"，
      是流读坏了：调用方按 §6 步骤 1 的口径**重启流并补一次全量枚举**。
    """

    ok: bool
    snapshots: tuple[tuple[DeviceRow, ...], ...]
    rest: bytes
    error: str | None = None


def parse_track_read(data: bytes) -> TrackRead:
    """消费 track-devices 的字节流（DDPMSVC 分帧），唯一解析点。

    本机 PT 37.0.0 逐帧实测（2026-12-06，私有 `-P 5039`，`track-devices[-l]`）：

        `0000` `0016``emulator-5580\\toffline\\r``\\n` `0000` `0016`…`\\n` `0000` …

    - 每帧 = 4 位 ASCII 十六进制长度 + payload（长度**含** payload 自己的 `\\r`）+ 一个 `\\n`；
    - 一份清单以 `0000` 收尾，而**同一枚 `0000` 同时是下一份的开始**（连接后 t=0.01s 先发
      一枚 `0000`，t=0.6s 才是第一份清单）——所以每个 `0000` 都产出一份快照（可能为空）；
    - `-l` 的帧里带 `transport_id`（实测 `0030` + `…offline transport_id:299`），
      所以推送流自己就能给宽列，不必"窄流 + 变化时再发 `devices -l`"两段拼。

    **0 台设备为什么必须给空快照**（这里想过两种口径，取诚实的那种）：清单为空时 adb 只会
    持续发裸 `0000`——它**没有别的字节**。若"空清单=不产快照"，那么「拔光所有设备」在字节上
    与"流活着但什么都没变"完全一样，推送式心跳会把最后一批设备永远标成在线。所以这里
    每个边界都产出一份，**包括开场那枚裸 `0000`**（2026-12-06 逐毫秒取证：它是 server 的
    *初始快照*，恒空——插着 1 台设备时也是先 `0000`、约 91ms 后才来清单那一份）。
    解析器**不**判断"这枚空快照能不能对外用"：那是流持有方（`TrackStream`）的活，
    它才知道"我这台流刚建起来、server 还没跑完自己的枚举"。早先这里写着"第一枚由
    `TrackStream` 丢弃"，两个后果都真实存在过：① 0 台设备被误判成 `timed_out`；
    ② 插着设备时第一份可交出去的读数是"0 台"。丢弃解决不了这两种形状，
    "等一等再定档"才行——见 `adb_cli.TrackStream.read_snapshot`。

    **本函数无状态，靠"`rest` 从最后一枚已产出的边界算起"实现跨次读**（不靠调用方传
    pending 行）：还没等到收尾 `0000` 的那几行帧，会被原样退回 `rest` 里下一轮重解析。
    若在这里就地消费行帧再等边界，一次 `read()` 恰好切在"行已完整、边界还没来"的位置时，
    下一轮就会把那份清单读成 0 台设备——**假绿里最难查的一种**（设备明明在，界面说拔光了）。
    重解析是幂等的：行帧只是 append 到 current，产快照的唯一入口是 `0000`。
    """
    buf = bytes(data or b"")
    snapshots: list[tuple[DeviceRow, ...]] = []
    current: list[DeviceRow] = []
    pos = 0
    snap_start = 0  # 最后一枚已产出边界之后的位置＝未凑齐那份快照的起点
    while True:
        if len(buf) - pos < 4:
            break
        head = buf[pos:pos + 4]
        head_text = head.decode("latin-1")
        if _HEAD_RE.match(head_text) is None:
            return TrackRead(ok=False, snapshots=tuple(snapshots), rest=b"",
                             error="track-devices 分帧错位：长度前缀 " + repr(head) + " 不是四位十六进制")
        size = int(head_text, 16)
        if size > _FRAME_MAX:
            return TrackRead(ok=False, snapshots=tuple(snapshots), rest=b"",
                             error="track-devices 声明帧长 " + str(size) + " 超过上限 "
                                   + str(_FRAME_MAX) + "（分帧错位）")
        if size == 0:
            pos += 4
            snapshots.append(tuple(current))
            current = []
            snap_start = pos
            continue
        if len(buf) - pos - 4 < size + 1:
            break  # 半帧（含帧尾那枚 `\n`）：整份未收尾快照退回 rest 等下一轮
        payload = buf[pos + 4: pos + 4 + size]
        pos += 4 + size
        # 行帧后面实测恒为一枚 `\n`（`0000` 边界**没有**这个分隔符，上面那支不加）。
        # 不是换行就是错位：继续按"下一枚四位是长度前缀"读，会把这枚垃圾字节并进
        # 下一段前缀——偏移一位后仍能凑出合法十六进制的概率不低，那样会得到一份
        # 看起来正常、其实整份歪掉的清单。宁可红也不要歪。
        if buf[pos:pos + 1] != b"\n":
            return TrackRead(ok=False, snapshots=tuple(snapshots), rest=b"",
                             error="track-devices 分帧错位：帧尾 "
                                   + repr(buf[pos:pos + 1]) + " 不是换行")
        pos += 1
        row = parse_device_row(payload.decode("utf-8", "replace").replace("\r", "").strip())
        if row is not None:
            current.append(row)
    return TrackRead(ok=True, snapshots=tuple(snapshots), rest=buf[snap_start:])


__all__ = ["AUTH_HINTS", "AUTH_STATES", "ERROR_KINDS", "DeviceRow", "DeviceState",
           "MDNS_SERVICE_TYPES", "MdnsService", "TrackRead", "auth_hint", "classify_state",
           "clip_error", "parse_device_row", "parse_devices", "parse_devices_detailed",
           "parse_get_state", "parse_mdns_services", "parse_track_read"]
