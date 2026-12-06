"""D408-b 黄条判据（`app/shared/adb_risk.py`）的门：三态不塌、只提示不阻断。

这条黄条是**安全提示**，它的失效方向和一般功能相反，值得单独立一个文件：

- 判据少认一台设备 ⇒ **沉默**。界面上看不出任何异常，没人会来报 bug。
  所以本文件最重要的腿不是「命中时给话」，而是「三种缺失读数各自必须落在哪一格」。
- 判据多认一台设备 ⇒ 对一台已经用 TLS 无线调试的机器喊 CVE，是狼来了，两次之后没人再看黄条。
- 最阴的一种：把 `sdk=None`（从没读过心跳）当成「< 30 所以不受影响」。
  这与把未知画成「不支持」是同一个洞的反方向，而且这边**安全后果更重**（那边冤枉设备，
  这边漏报风险）。`test_unknown_never_collapses_to_no_risk` 就是钉这一格的。

阳性对照配在同命名空间（规则 121 的口径）：每条阴性都用同一组构造器、同一个函数造，
否则「没触发」与「函数根本没在工作」分不清。

`triggered` 与 `text` 的绑定也单独钉（`test_text_iff_triggered`）：黄条有没有那句话
必须**只**由判据决定。若允许 `triggered=False` 也带一句正文，前端就会出现
「按 triggered 不画、但正文里躺着一句吓人的话」这种两不靠的渲染。
"""
from __future__ import annotations

import ast
import pathlib

import pytest

from app.shared.adb_risk import (
    ADB_LEGACY_PORT,
    CVE_2026_0073_TEXT,
    SDK_ANDROID_11,
    serial_port,
    tcpip_cve_risk,
)

BACKEND = pathlib.Path(__file__).resolve().parents[1]
RISK_PY = BACKEND / "app" / "shared" / "adb_risk.py"


# ── 命中格（阳性对照的地基：先证明它认得出真风险）────────────────────────────

def test_tri_condition_triggers() -> None:
    r = tcpip_cve_risk("tcpip", "192.168.1.50:5555", 30)
    assert r.triggered is True
    assert r.port == 5555 and r.sdk == 30
    assert r.sdk_ok is True and r.transport_ok is True and r.port_ok is True
    assert r.text == CVE_2026_0073_TEXT


@pytest.mark.parametrize("sdk", [30, 31, 34, 36])
def test_any_a11_or_newer_sdk_triggers(sdk: int) -> None:
    """判据是 `>= 30` 不是 `== 30`：只认 Android 11 会把 A12–A15 全放过。"""
    assert tcpip_cve_risk("tcpip", "10.0.0.9:5555", sdk).triggered is True


def test_a10_does_not_trigger_and_says_why() -> None:
    r = tcpip_cve_risk("tcpip", "10.0.0.9:5555", 29)
    assert r.triggered is False
    assert r.sdk_ok is False          # 能回答「凭什么不提示」＝ sdk 那维实读到且不成立
    assert r.port_ok is True
    assert r.text is None


# ── 反方向：多认一台也是错（TLS 那半边不在影响面）────────────────────────────

@pytest.mark.parametrize("transport", ["wireless_tls", "wireless_mdns", "usb"])
def test_other_transports_never_trigger(transport: str) -> None:
    """§2.6：A11 无线调试是强制 TLS + pairing，风险描述点名的是经典明文 tcpip。

    这一格若判 True，一台已经按我们建议迁到无线调试的设备会被继续催——两三次之后
    用户对所有黄条免疫，那时候真风险的黄条也没人看了。
    """
    r = tcpip_cve_risk(transport, "10.0.0.9:5555", 34)
    assert r.triggered is False
    assert r.transport_ok is False
    # 非 tcpip 压根没有端口这一说：port 保持 None（不是 0，不是"读到了 5555"）
    assert r.port is None
    assert r.port_ok is False


def test_non_legacy_port_does_not_trigger() -> None:
    """`adb tcpip 5556` 不在 CVE 描述的那一格（§2.6 回退监听口才是 5555）。"""
    r = tcpip_cve_risk("tcpip", "10.0.0.9:5556", 34)
    assert r.triggered is False
    assert r.port == 5556 and r.port_ok is False


def test_legacy_port_constant_is_what_the_cve_names() -> None:
    """钉住 5555 本身：改成别的数会让黄条对全部真实风险设备永久沉默。"""
    assert ADB_LEGACY_PORT == 5555
    assert SDK_ANDROID_11 == 30


# ── 三态：读不到 ≠ 不受影响（本文件的核心）──────────────────────────────────

def test_unknown_sdk_is_unknown_not_no_risk() -> None:
    r = tcpip_cve_risk("tcpip", "10.0.0.9:5555", None)
    assert r.triggered is None, "sdk 没读到不许判 False（那是安全侧假绿）"
    assert r.sdk_ok is None
    assert r.transport_ok is True and r.port_ok is True
    assert r.text is None


def test_unknown_transport_is_unknown_not_no_risk() -> None:
    """transport 列没填（脏行）时不许掉进「非 tcpip ⇒ 不成立」那一支。

    这条是写代码时真踩过的形状：`if transport != "tcpip"` 把 None 也算成"不是 tcpip"，
    于是库上一行 transport 为空的记录会被判成"确认无风险"。分维读数会说出真话。
    """
    r = tcpip_cve_risk(None, "10.0.0.9:5555", 34)
    assert r.triggered is None
    assert r.transport_ok is None and r.port_ok is None


def test_tcpip_without_parseable_port_is_unknown() -> None:
    """tcpip 的 serial 按 §4.1 就是 host:port；读不出端口是脏数据 ⇒ 未知，**不猜 5555**。"""
    for serial in ["10.0.0.9", "", "10.0.0.9:http", "10.0.0.9:0", "10.0.0.9:70000"]:
        r = tcpip_cve_risk("tcpip", serial, 34)
        assert r.port is None, serial
        assert r.port_ok is None, serial
        assert r.triggered is None, serial


def test_unknown_never_collapses_to_no_risk() -> None:
    """三枚读数任意一枚缺失 ⇒ 整格未知。这条是上面三条的合取式，也是判别式。

    为什么再来一条：前三条各自只缺一维，如果有人把 `triggered` 改成
    「不全 False 就算 True/False」的两值写法，前三条里只有部分会红。这条把
    「缺哪一维都不许给出结论」一次说死。
    """
    cases = [
        (None, "10.0.0.9:5555", 34),      # transport 未知
        ("tcpip", "10.0.0.9:5555", None),  # sdk 未知
        ("tcpip", "10.0.0.9", 34),         # port 未知
        (None, None, None),                # 全未知
    ]
    for transport, serial, sdk in cases:
        assert tcpip_cve_risk(transport, serial, sdk).triggered is None, (transport, serial, sdk)


def test_false_requires_an_actually_read_reason() -> None:
    """`triggered is False` 的那一格，三枚分维里必须**至少一枚是 False**（不能全是 None）。

    这条把「未知」与「判过且没事」在出参层分干净：界面因此可以理直气壮地对 False 什么都不画，
    而对 None 说明「有一维还没读到」。
    """
    for transport, serial, sdk in [("usb", "R58ABC", 34), ("tcpip", "10.0.0.9:5556", 34),
                                   ("tcpip", "10.0.0.9:5555", 29)]:
        r = tcpip_cve_risk(transport, serial, sdk)
        assert r.triggered is False, (transport, serial, sdk)
        assert (r.transport_ok is False or r.sdk_ok is False or r.port_ok is False), (
            transport, serial, sdk)


def test_text_iff_triggered() -> None:
    """正文只跟判据走：`text is not None` ⟺ `triggered is True`。"""
    for transport, serial, sdk in [("tcpip", "1.2.3.4:5555", 34),
                                   ("tcpip", "1.2.3.4:5555", None),
                                   ("tcpip", "1.2.3.4:5556", 34),
                                   ("usb", "R58ABC", 34), (None, None, None)]:
        r = tcpip_cve_risk(transport, serial, sdk)
        assert (r.text is not None) == (r.triggered is True), (transport, serial, sdk)


# ── serial_port：三种 serial 形态（§4.1 取值域）──────────────────────────────

@pytest.mark.parametrize("serial, want", [
    ("192.168.1.50:5555", 5555),
    ("10.0.0.9:40785", 40785),        # 无线调试的连接口（每次重启即变）
    ("[fe80::1%eth0]:5555", 5555),    # IPv6 带作用域：rpartition 仍然取得到端口
    ("R58ABC123", None),              # USB 串号：没有端口
    ("adb-1234-abcd", None),          # dns-sd 实例名前缀形态
    ("", None),
    (":5555", 5555),                  # 只有端口：解析得出来就如实给（不是我们的校验层）
])
def test_serial_port_shapes(serial: str, want: int | None) -> None:
    assert serial_port(serial) == want, serial


def test_serial_port_does_not_invent_5555() -> None:
    """阴性配阳性同批（规则 121）：同一段里必须也有一次真读到端口，否则 0 不说明任何事。"""
    assert serial_port("R58ABC") is None
    assert serial_port("192.168.1.50:5555") == 5555


def test_usb_serial_never_reads_as_legacy_port() -> None:
    """USB 串号里恰好含冒号的脏值也不许被算成 5555（判据靠 transport 已经挡住了，
    这里钉的是**第二道**：`tcpip` 之外的通路连解析端口都不做）。"""
    r = tcpip_cve_risk("usb", "weird:5555", 34)
    assert r.port is None and r.triggered is False


# ── 结构门：只提示不阻断（§3 D408-b 那句「只提示不阻断」的可执行化）────────────

def test_module_exposes_no_block_vocabulary() -> None:
    """出参里不许出现 allow/blocked/deny/forbidden 这类字段名。

    「只提示不阻断」如果只写在 docstring 里，下一个人加一个 `blocked` 字段就破功，
    而且他会认为自己在做一件正经事。钉住字段名词表是让这件事必须过评审。
    """
    tree = ast.parse(RISK_PY.read_text(encoding="utf-8-sig"))
    annames: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.AnnAssign) and isinstance(node.target, ast.Name):
            annames.add(node.target.id)
    banned = {"allow", "allowed", "blocked", "block", "deny", "denied",
              "forbidden", "reject", "should_block"}
    assert not (annames & banned), sorted(annames & banned)
    # 阳性对照：这条腿扫的确实是我们改的那个文件（字段名解析器工作正常）。
    assert "triggered" in annames and "port_ok" in annames, sorted(annames)


def test_risk_module_imports_nothing_from_app() -> None:
    """与 `adb_errors.py` 同规格：shared 层零 `app.*`，所以谁都能拿、且不会被拖进领域依赖。

    阴性配阳性对照由 `test_d415_adb_errors.py::test_shared_tree_scanner_is_not_blind` 负责
    （那把尺子已经证过自己扫得出 `app.core.*`），本文件不重造一把。
    """
    tree = ast.parse(RISK_PY.read_text(encoding="utf-8-sig"))
    mods: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            mods += [a.name for a in node.names]
        elif isinstance(node, ast.ImportFrom) and node.module:
            mods.append(node.module)
    assert [m for m in mods if m.startswith("app.")] == []
    assert mods, "import 列表为空说明这文件什么都不 import，那上面那条腿是空扫"
