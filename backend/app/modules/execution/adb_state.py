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
  connection refused…）归 D407 的 `shared/adb_errors.py`；这里只带上从 state 就能定性的
  两种宿主机文本，因为它们是 `get-state` 的输出、心跳每轮都会碰到，等 D407 会让本卡的
  `error_kind` 出参缺一大截。

契约 4：只依赖 stdlib。
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Any

# 六档词表（§4.2）：卡片着色、筛选与 `online` 派生都只看这六个值。
AUTH_STATES = ("ready", "authorizing", "unauthorized", "connecting", "offline", "error",
               "unknown")

# 病历归属词表（§4.2 的 error_kind）：`auth`=设备侧授权、`connection`=连不上/掉线、
# `host`=**宿主机**问题（驱动/端口，与设备无关）、`other`=有错但归不了类。
# 注意与 §4.2 那串 `credential|permission|pairing|network|host|unknown` 的关系：那几个是
# **建连动作**的病历（D406/D407 才有素材区分 credential 与 pairing），这里只覆盖
# **状态读数**能定性的那一截；两套词表由 D407 的 adb_errors 合流，本模块不预先发明。
ERROR_KINDS = ("auth", "connection", "host", "other")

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
# 为什么放在**这里**而不是等 D407 的 `shared/adb_errors.py`：`devices` 那一列只给状态词、
# 不给错误原文，心跳抓到 `unauthorized` 时如果 last_error 留 None，卡片上就只有一个冷冰冰的
# 「离线」——用户看不出「其实连着，只差在设备上点一下允许」。D407 合流时按 auth_state 复用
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


def classify_state(raw: str | None, *, error_text: str | None = None) -> DeviceState:
    """把 adb 的 state 原文归成六档 + 病历；None/空 = 「没读到」= `unknown`。

    `error_text` 是配套的 adb 原文（比如 get-state 的 stderr），只用来定 host 类病历；
    全量原文分类在 D407，这里不做。
    """
    text = (raw or "").strip()
    err = clip_error(error_text)
    if not text:
        return DeviceState(auth_state="unknown", raw_state=None, online=False,
                           error_kind=None, last_error=err)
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
    return classify_state(None, error_text=err)


# `adb devices` 的表头与噪声行：它们不是设备，混进返回值就等于凭空多一台机器。
# `* daemon not running; starting now ...` 与 `* daemon started successfully` 是 adb
# 自己起的守护进程提示（第一枚在未登录过的主机上必然出现），也在这一层滤掉。
_DEVICES_NOISE = ("list of devices attached", "* daemon", "error:", "adb server")


def parse_devices(text: str | None) -> list[tuple[str, str]]:
    """`adb devices` 的 stdout → `[(serial, 原文 state)]`（D410 的端口找回与 D403 的枚举共用）。

    放这里而不是 adb_cli：CLI 层的职责是「发指令、收字节」，解析 state 与归一 state 是同一
    件事的两半，分在两个文件就会各认一种 state（§2.2 的 11 档里新加一档时必漏一处）。
    只剥到「serial + state」两列——`-l` 的扩展列由 D403 的 `adb_devices_detailed` 自己解析，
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


__all__ = ["AUTH_HINTS", "AUTH_STATES", "ERROR_KINDS", "DeviceState", "auth_hint",
           "classify_state", "clip_error", "parse_devices", "parse_get_state"]
