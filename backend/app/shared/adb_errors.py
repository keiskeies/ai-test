"""adb 错误原文 → 病历归属（D415 = 计划 §9 的「排错知识库」，原编号 D407）。

**为什么单独一个文件、而且在 `app/shared/` 而不是 `execution/`**：这张表的使用方横跨三层——
`execution/adb_state.py`（状态读数的病历）、`execution/adb_cli.py`（动词回显）、
`adb_test/pair_services.py`（配对）与 `adb_test/device_services.py`（建连/测试连接）。
放 `execution/` 之下会让 `adb_test` 为了一句排错文案去 import 执行核；放 `shared/` 则谁都能拿，
而且本目录的既有先例就在旁边：`shared/adb_flavor.py` 正是同样形状的「adb 原文 → 结构化读数」
纯函数，`execution/adb_probe.py:1` 已经在 import 它。契约 4（`pyproject.toml:249`）禁的是
`app.modules.*`，`app.shared` 不在其列。

**它同时是 `adb_state.ERROR_KINDS` 那张四值词表的合流点。** `adb_state.py:31-35` 的原注释
写的就是「两套词表由 adb_errors 合流，本模块不预先发明」——这里就是那次合流，
合流结果见下面 `ERROR_KINDS` 那段。

三条口径（§9 的四条规则里属于本文件的三条，第四条 CVE 黄条归 D408-b）：

1. **匹配键逐字来自计划 §2.3 的源码字面量**（那份表是从 adb 源码字面量抄的），
   不自造文案、不做模糊匹配。键一律小写，原文也小写后再比——理由见 `_RULES` 上面那段。
2. **未知原文 → `kind="unknown"` 且原文照抄，`message`/`action` 给 None**。
   绝不套一句"通用排错建议"：装了懂比装死更贵（同仓口径见 `shared/adb_host.py:10`
   「未取证的能力要明说不支持，不许装懂」）。UI 那一侧的处置是把 `<pre>` 里的原文原样展示，
   这已经比一句假建议有用。
3. **每条带 `where`（这事的归属）**，`host` 与 `platform` 两档必须配一句
   「这不是你的设备的问题」（`ownership_note`），否则用户会拿着我们的宿主机/代码问题
   去折腾手机——排错抽屉最容易造成的次生伤害就是这个。
"""
from __future__ import annotations

from dataclasses import dataclass

# ── 词表（§4.2 与 `adb_state.py:35` 的合流点）────────────────────────────────
#
# `adb_state` 原来只有四值（auth/connection/host/other），那四值是**状态读数**能定性的那一截；
# §4.2 那串 `credential|permission|pairing|network|host|unknown` 是**建连动作**的病历。
# 两边取并集，一条都没丢（丢了就是把已经在库帧里的值判成非法）。逐值口径：
#
#   auth        设备侧**授权**没成（RSA 密钥未接受 / 弹框没点 / 7 天到期）→ 用户在设备上点
#   credential  用户名口令这类凭据本身错（本仓目前没有产生它的动作，留位见 §4.2）
#   permission  拿到了凭据但权限不够（§4.2 的 `permission` 腿；同样暂无产生方）
#   pairing     **配对**这一步的失败（六位码、配对端口）——D413 是第一个产生方
#   network     地址/路由层：连都没连上（refused、failed to connect、组播不可达）
#   connection  transport 建过之后断了/找不到（offline、serial not found）
#   host        宿主机问题（驱动、udev、端口被占、adb 版本互踢）
#   other       **状态词表**没命中（adb 加了新的 state 词）→ 归不了类的设备读数
#   unknown     **本表**没命中（一段没见过的错误原文）→ 归不了类的错误文本
#
# `other` 与 `unknown` 都留（§4.2 要 unknown、`adb_state` 在用 other），差别是**发现没认出来的
# 是哪张表**：红的是 other ⇒ 该补 `_STATE_TABLE`；红的是 unknown ⇒ 该补本文件的 `_RULES`。
# 合成一格就得先翻日志才知道去哪张表加行。
ERROR_KINDS = ("auth", "credential", "permission", "pairing", "network", "connection",
               "host", "other", "unknown")

# 状态读数那一侧只许发这四值（`adb_state._STATE_TABLE` 的值域）。单独留一个子集是为了
# 让「心跳新增了没见过的病历值」在静态门里就能红，而不是等前端着色分支漏一档。
STATE_ERROR_KINDS = ("auth", "connection", "host", "other")

# 归属词表（§9 规则 3）。只有这三档：第四档"不知道"等于没做分诊。
ERROR_WHERE = ("device_ui", "host", "platform")

# host / platform 两句必须带上的那句话（§9 规则 3 的硬要求）。放在常量里而不是手抄进每条
# `message`：文案要改的地方只该有一处。
OWNERSHIP_NOT_HOST = "这不是你的设备的问题，是这台执行机（宿主机）的问题。"
OWNERSHIP_NOT_PLATFORM = "这不是你的设备的问题，是我们这个平台的缺陷，请带原文报障。"


def ownership_note(where: str) -> str | None:
    """`host` / `platform` 两句免责句；`device_ui` 返回 None（那确实是设备侧要点一下）。

    由 UI 拼在原文下方，而不是塞进每行 `message`——避免「改一句措辞要改九行」。
    """
    if where == "host":
        return OWNERSHIP_NOT_HOST
    if where == "platform":
        return OWNERSHIP_NOT_PLATFORM
    return None


# ── 规则表 ──────────────────────────────────────────────────────────────────
#
@dataclass(frozen=True)
class _Rule:
    marker: str
    kind: str
    where: str
    message: str
    action: str


@dataclass(frozen=True)
class ErrorKnow:
    """一段 adb 原文的分诊结果（会原样进排错抽屉与 `last_state` 帧）。

    `text` 是**原样**的那段原文（未截断，截断由调用方的 `adb_state.clip_error` 负责），
    `marker` 是命中的那枚键——留着它是为了让排错抽屉能回答「你凭什么这么说」。
    没命中时 `marker`/`message`/`action` 全 None，UI 必须把 `text` 原样展示（§9 规则 2）。
    """

    kind: str
    where: str
    message: str | None
    action: str | None
    marker: str | None
    text: str | None


# **匹配是大小写不敏感的**（原文与本表都 `.lower()` 后比子串）。这不是偷懒：§2.3 里那两句话
# 只差一个字母的大小写（`unable to create pairing client.` / `Unable to start pairing client.`），
# 按原样建两枚键就是把"同一个成因两种拼写"当成两个病因，将来补第三枚拼写变体必然漏。
# 大小写不敏感**不放宽**任何一条判别力：这几句原文里没有靠大小写区分语义的键。
#
# 顺序有意义：**先具体后泛**。`protocol fault (couldn't read status` 必须在最前——
# PT 34.0.4 起**配对失败**也回这句（§2.3 最后一列明文），把它放到配对两条之后，
# 同一段文本在两台 PT 版本上会得到两种病历；而它是唯一一句「归 host、让用户去查端口占用」的
# 强判据，先命中它的代价（配对失败被说成端口冲突）远小于后命中的代价（端口冲突被说成配对码错，
# 用户去翻手机而端口其实被 IDE 占了）。
#
# 每枚键都是 §2.3 表里的**原文或其稳定前缀**（右列注释指出自哪一行）；
# 只有最后两条例外，标了「本机实测」——它们来自 2026-12-06 在本机 PT 37.0.0 的
# `adb pair` 逐形实测（§2.3.1），§2.3 那张源码表里没有。
_RULES: tuple[tuple[str, str, str, str, str], ...] = (
    # 原文键（小写）                        kind          where        message / action
    ("protocol fault (couldn't read status", "host", "host",
     "对端不是 adb server：这个端口上跑着别的进程（常见是 IDE 自带的 adb、或别的后端占了端口）"
     "，也可能是配对流程被打断（platform-tools 34.0.4 起配对失败就是这个文案 + 退出码 1）。",
     "确认 adb 用的端口没被别的程序占用；同一台机器上只留一个 platform-tools，并关掉 IDE 自带的 adb。"),

    ("more than one device/emulator", "host", "platform",
     "同一条指令里出现了多台设备且选择器有歧义。本平台每条指令都带 `-s <serial>`，"
     "出现这句话说明那条指令没带选择器。",
     "带这段原文报障（含当时点的是哪台设备、哪一步）。"),

    ("check for a confirmation dialog on your device", "auth", "device_ui",
     "设备还没接受这台主机的 RSA 密钥：屏幕上应该有「允许 USB 调试」的确认框。",
     "点亮屏幕，在「允许 USB 调试」上点允许；Android 11+ 的授权 7 天会到期，到期后要重新点一次。"),

    ("device unauthorized.", "auth", "device_ui",
     "设备未授权：transport 已经建好，只差设备上没有接受这台主机的调试密钥。",
     "点亮屏幕点「允许 USB 调试」；A11+ 若是 7 天到期，撤销后重新授权即可。"),

    ("device still authorizing", "auth", "device_ui",
     "设备正在和主机协商授权，这一步需要几秒。",
     "等 2–5 秒再刷新，先别急着重连（重连会把这次协商打断）。"),

    ("failed to authenticate to ", "auth", "device_ui",
     "transport 建起来了但设备侧没通过认证：多半是那个确认框没弹或没点允许。",
     "看设备屏幕有没有待确认的调试弹框；没有就撤销授权后重连一次。"),

    ("failed: wrong password or connection was dropped.", "pairing", "device_ui",
     "配对码错误或配对对话框已关闭，请在设备上重新打开『使用配对码配对设备』取新码",
     "配对码只在对话框开着的那几十秒内有效：重新打开对话框、重新取码、立刻提交。"),

    ("unable to create pairing client.", "pairing", "host",
     "配对端口不可达：确认手机与本机在同一网段、无 AP 隔离、配对对话框还开着",
     "核对配对地址是「配对」那页的端口而不是「无线调试」主页显示的连接端口；"
     "确认两端同网段、路由器没开 AP 隔离、本机防火墙放行。"),

    ("unable to start pairing client.", "pairing", "host",
     "配对端口不可达：确认手机与本机在同一网段、无 AP 隔离、配对对话框还开着",
     "同上；另外确认设备没有休眠（对话框一关，配对端口就随之关闭）。"),

    ("no pairing code provided", "pairing", "platform",
     "`adb pair` 没收到配对码，于是 adb 想从键盘读——服务进程后面没有人敲键盘。"
     "服务面应当在下发之前自己校验六位码并带上。",
     "带这段原文报障：界面上应该已经被表单校验挡住，走到这一步说明那条校验没生效。"),

    ("usage: adb pair", "pairing", "platform",
     "`adb pair` 的参数形状不对（它只有位置参数 `HOST[:PORT] [CODE]`，没有任何选项）。",
     "带这段原文报障：这是下发形状的问题，不是设备的问题。"),

    ("device offline", "connection", "device_ui",
     "transport 在但设备上那个 adbd 没就绪，或 TCP 那半边已经半开。",
     "先重连（USB 用 adb reconnect，网络通路断开再连）；不行就拔插一次线或重启 adbd。"),

    ("no permissions (", "host", "host",
     "宿主机拿不到这个 USB 设备：Linux 缺 plugdev 组/udev 规则，Windows 缺厂商驱动。"
     "adb 的原话会带上具体缺哪一样。",
     "照原话补驱动或 udev 规则；换一根**数据线**（只供电的线也是这个症状的高频成因）。"),

    ("adb server version (", "host", "host",
     "同一台机器上混装了多个版本的 adb，客户端把 server 踢了重来"
     "（这条会顺带打断所有在途会话）。",
     "固定一个 platform-tools 路径（本项目的 `TP_ADB_PATH`）；关掉 IDE 自带的 adb，"
     "或按端口隔离给本平台一个专属 adb server 端口。"),

    ("doesn't match this client", "host", "host",
     "同一条：adb 客户端与它连的 server 版本不一致，客户端会自行杀 server 重启。",
     "固定一个 platform-tools 路径（`TP_ADB_PATH`），别让两套 adb 共用 5037。"),

    ("connection refused", "network", "device_ui",
     "那个端口上没人监听：`adb tcpip` 没开、设备重启后复位成默认状态、或端口填错了。"
     "这和「连上了但没授权」是两件不同的事。",
     "在设备上重新开一次「网络 ADB」（或 adb tcpip 5555）；无线调试设备请回到开发者选项"
     "读**当前**的连接端口——它每次重启都会变。"),

    ("failed to connect to ", "network", "host",
     "socket 层就没通：不可达、跨网段、AP 隔离或防火墙拦了。设备侧根本没收到过这次连接。",
     "先确认本机与设备同网段能互 ping，再怀疑设备；容器里跑后端时注意 NAT 网络到不了设备网段。"),

    ("already connected to ", "connection", "device_ui",
     "这条连接早就在了——这是**幂等成功**（退出码 0），不是错误。",
     "无需处置。重放逻辑不许把它记成失败，否则会把一台在线设备越退避判得越死。"),

    ("no such device", "connection", "device_ui",
     "这个 adb server 的 transport 表里没有这台：还没 connect，或被 kill-server 冲掉了。"
     "**不代表设备坏了**。",
     "先走一次重连/重放把 transport 建回来，再判断设备是不是真的不在。"),

    # PT 37.0.0 的实际措辞是 `error: device '<serial>' not found`（§2.3 表里记的是
    # `no such device '<x>'` 那一族）。键取的是**引号 + not found** 而不是裸 `not found`：
    # 后者会顺带命中 `command not found`、`No such file or directory … not found`
    # 这类与设备无关的文本，把它们都说成"这台不在 transport 表里"是错的归因。
    ("' not found", "connection", "device_ui",
     "这个 adb server 的 transport 表里没有这台：还没 connect，或被 kill-server 冲掉了。"
     "**不代表设备坏了**。",
     "先走一次重连/重放把 transport 建回来，再判断设备是不是真的不在。"),
)

# 「幂等成功」的那句原文单独说明一句：`adb_cli` 的 connect 失败矫正表
# （`_CONNECT_FAIL_MARKERS`，adb_cli.py:94-95）**刻意不含**它——那张表只列失败词
# （理由在 `adb_cli.py:90` 的注释）。本表这一条不是给矫正表用的，是给排错抽屉用的：
# 心跳或测试连接把 `already connected to …` 原样回显时，界面不许把它渲染成一条红字。
# 这条关系由 `tests/test_d415_adb_errors.py` 钉住：本表的这句**必须不出现**在
# `_CONNECT_FAIL_MARKERS` 里（出现了就意味着我们把幂等成功记成失败 → 在线设备被越退避判得越死）。


_RULES_PARSED = tuple(_Rule(*r) for r in _RULES)


def classify_error(text: str | None, *, default_where: str = "device_ui") -> ErrorKnow:
    """adb 原文 → (病历归属, 人话, 动作)。没命中就 kind=`unknown` 且原文照抄（§9 规则 2）。

    `default_where` 只给**未命中**那一格用：没匹配上就不知道该归谁，但出参的 `where` 要给 UI
    一个可渲染的值，缺省取最保守的 `device_ui`（=「按设备侧问题展示，不加免责句」）。
    命中时本参数一律不起作用——归属由规则表说了算，调用方不许覆盖归因。
    """
    raw = (text or "").strip()
    if not raw:
        return ErrorKnow(kind="unknown", where=default_where, message=None, action=None,
                         marker=None, text=None)
    low = raw.lower()
    for rule in _RULES_PARSED:
        if rule.marker in low:
            return ErrorKnow(kind=rule.kind, where=rule.where, message=rule.message,
                             action=rule.action, marker=rule.marker, text=raw)
    return ErrorKnow(kind="unknown", where=default_where, message=None, action=None,
                     marker=None, text=raw)


def error_kind(text: str | None) -> str:
    """只要病历值（进 `last_state.error_kind` 的那枚）。空原文 → `unknown`。"""
    return classify_error(text).kind


__all__ = ["ERROR_KINDS", "ERROR_WHERE", "STATE_ERROR_KINDS",
           "ErrorKnow", "classify_error", "error_kind", "ownership_note"]
