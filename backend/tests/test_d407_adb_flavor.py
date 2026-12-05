"""D407 版本→能力表的逐格门（shared/adb_flavor：闸门与展示的唯一读数点）。

为什么单独钉这张表：它是**代码内 tuple**（D407-a，不进 kv_setting），也就是说改表就是改口径，
没有测试的表会被顺手改成"客户要的答复"。逐格断言 = 每次改区间都要先红一次，红的那次逼人来
说清"为什么 A12 现在支持了"。

三件事各挡一种走样：
- **区间不得重叠**（结构不变式，不靠人眼）：重叠要靠"谁覆盖谁"的隐式顺序决胜负，
  加行的人必须读完全表才敢下手。这条把纪律变成断言。
- **未知 ≠ 不支持**：sdk=None → 全 None。把未知画成 False，UI 会对一台没探过的设备
  说"你这台不能无线调试"。
- **两个主语不混表**：设备侧按 SDK、主机侧按 platform-tools + 运行时探活。混表的经典假绿是
  "设备是 A14 ⇒ 判定 mDNS 可用"——mDNS 可不可达是执行机的事，与手机型号无关。

`pt_gte` 的分段补齐单独钉：`37` 与 `37.0.0`、`30.0` 与 `30.0.0` 比较不能靠字符串
（字符串比 `"37.0" > "37.0.0"` 为 False，会把刚好卡在闸门上的机器判成不支持）。
"""
from __future__ import annotations

import pytest

from app.shared.adb_flavor import (
    SDK_CAPABILITY_ROWS,
    AdbVersion,
    device_sdk_capabilities,
    host_capabilities,
    parse_adb_version,
)

# 本机真实 `adb version` 的两行（2026-12-06 实测取证，不是编的样例）。
_REAL_37 = "Android Debug Bridge version 1.0.41\nVersion 37.0.0-14910828\n"
# 老 adb（platform-tools 之前）只有第一行。
_OLD_ONLY_CLIENT = "Android Debug Bridge version 1.0.32\n"


# ── 解析 ────────────────────────────────────────────────────────────────

def test_parse_reads_both_lines() -> None:
    v = parse_adb_version(_REAL_37)
    assert v.client == "1.0.41"
    assert v.platform_tools == "37.0.0", "截掉 -14910828 的构建号：能力比较只看点分"


def test_parse_missing_pt_line_is_none_not_guess() -> None:
    v = parse_adb_version(_OLD_ONLY_CLIENT)
    assert v.client == "1.0.32"
    assert v.platform_tools is None
    # 关键：1.0.32 那行**不能**被当成版本号用来判闸门（它十几年没动过，用它判等于闸门全开）。
    assert v.pt_gte_30 is None


def test_parse_empty_is_all_none() -> None:
    for blob in ("", "adb: unknown command", "Connection to 5037 failed"):
        v = parse_adb_version(blob)
        assert v.client is None and v.platform_tools is None
        assert v.pt_gte_30 is None, "读不出一律未知，不许顺手给个 True/False"


# ── pt_gte 的分段与边界 ──────────────────────────────────────────────────

@pytest.mark.parametrize("pt,want30", [
    ("29.0.6", False),
    ("30.0.0", True),   # 刚好卡在闸门上：必须 True（"30" >= "30.0.0" 字符串比是 False，故必须数值比）
    ("30.0", True),
    ("30", True),
    ("31.0.1", True),
    ("9.0.3", False),   # 单位数主版本：字符串比会判成 "9" > "3"，数值比才对
])
def test_pt_gte_30_boundaries(pt: str, want30: bool) -> None:
    assert AdbVersion(platform_tools=pt).pt_gte_30 is want30


def test_pt_gte_minor_patch_precision() -> None:
    """37.0.3 才有的能力（`adb pair --qr`）要能按 patch 判：只比 major.minor 会把 37.0.0 放行。"""
    assert AdbVersion(platform_tools="37.0.0").pt_gte(37, 0, 3) is False
    assert AdbVersion(platform_tools="37.0.3").pt_gte(37, 0, 3) is True
    assert AdbVersion(platform_tools="37.1").pt_gte(37, 0, 3) is True


def test_host_caps_qr_pairing_is_absent_by_design() -> None:
    """主机侧能力位里**没有** qr_pairing：它是 PT 37.0.3 的主机能力，不该住在按 SDK 的表里。

    这条是钉设计决定，不是钉功能。当年草稿把它塞进 SDK 表造成"所有 SDK 都 False"的重叠行，
    改表的人会以为改这里就能打开它。如果将来真要支持，先加主机侧键、再加 --qr 调用路径。
    """
    assert "qr_pairing" not in host_capabilities(True, True, True)
    assert "qr_pairing" not in device_sdk_capabilities(34)


# ── 设备侧矩阵逐格 ───────────────────────────────────────────────────────

@pytest.mark.parametrize("sdk,wireless_tls,tv_wear", [
    (21, False, False),   # A5
    (29, False, False),   # A10：只有经典 adb tcpip
    (30, True, False),    # A11：无线调试上线，TV/Wear 还没有
    (32, True, False),    # A12L
    (33, True, True),     # A13：TV/Wear 无线
    (34, True, True),     # A14
    (36, True, True),     # 未来版本：上界 None 必须一直有效（加行不许把新版挤出支持列）
])
def test_device_matrix_cells(sdk: int, wireless_tls: bool, tv_wear: bool) -> None:
    caps = device_sdk_capabilities(sdk)
    assert caps["wireless_tls"] is wireless_tls, f"SDK {sdk}"
    assert caps["tv_wear_wireless"] is tv_wear, f"SDK {sdk}"


def test_device_caps_unknown_sdk_is_all_none() -> None:
    caps = device_sdk_capabilities(None)
    assert caps and all(v is None for v in caps.values()), caps
    # 阳性对照：同一个键名，给了 SDK 就必须出布尔——否则上面那条"全是 None"
    # 可能只是因为表是空的（本仓红线：阴性断言要配同命名空间阳性）。
    assert isinstance(device_sdk_capabilities(34)["wireless_tls"], bool)


def test_device_caps_excludes_mdns() -> None:
    """mDNS 不在按 SDK 的表里：可达性是执行机组播的事，与手机型号无关。

    没有这条，早晚有人加一行 `(30, None, "mdns", True)`，然后在 Docker 执行机上
    对着一片空白说"你的设备不支持自动发现"。
    """
    assert "mdns" not in device_sdk_capabilities(34)
    assert all(name != "mdns" for _, _, name, _ in SDK_CAPABILITY_ROWS)


# 结构不变式 ────────────────────────────────────────────────────────────

def _overlap_conflicts(rows: list[tuple[int, int | None, str, bool]]) -> list[str]:
    """把表按能力名分组，返回同名下界相交的区间描述（空 = 无冲突）。

    抽成函数而不是把循环写在断言里，是为了能喂一张**故意重叠**的表进来当阳性对照——
    否则"真实表返回空"在对重叠永不成立的谓词上也是绿的。
    """
    by_name: dict[str, list[tuple[int, int]]] = {}
    for lo, hi, name, _ in rows:
        by_name.setdefault(name, []).append((lo, hi if hi is not None else 10_000))
    bad: list[str] = []
    for name, ranges in by_name.items():
        norm = sorted(ranges)
        for (a_lo, a_hi), (b_lo, b_hi) in zip(norm, norm[1:], strict=False):
            if a_hi >= b_lo:
                bad.append(f"{name}: {a_lo}-{a_hi} 与 {b_lo}-{b_hi}")
    return bad


def test_sdk_rows_do_not_overlap() -> None:
    """同一能力名的区间两两不相交（改表时最容易埋的雷，所以用断言而不是注释守着）。"""
    assert _overlap_conflicts(list(SDK_CAPABILITY_ROWS)) == []


def test_overlap_predicate_bites_on_synthetic_table() -> None:
    """阳性对照：谓词必须能抓出真重叠，也要放过"首尾相接"（(0,29) 与 (30,…) 不算相交）。

    没有这条，上面那条绿只是对尺子的假设（本仓红线：「0 发现」在植入正对照打红之前不算结论）。
    """
    assert _overlap_conflicts([(0, 29, "x", False), (30, None, "x", True)]) == []
    conflicts = _overlap_conflicts([(0, 30, "x", False), (30, None, "x", True)])
    assert len(conflicts) == 1, "SDK 30 同时落进两行：谁覆盖谁变成隐式顺序"
    assert "x" in conflicts[0]


def test_sdk_rows_are_the_full_domain_of_their_names() -> None:
    """每个能力名都要覆盖 sdk≥0 的全体：留洞会让"没写"读成 False 而没人发现。

    device_sdk_capabilities 先铺 False 再按表覆盖，所以洞=False。这条断言保证今天的表
    没有洞，从而"False"只可能是显式写的。
    """
    by_name = {n: [] for _, _, n, _ in SDK_CAPABILITY_ROWS}
    for lo, hi, name, _ in SDK_CAPABILITY_ROWS:
        by_name[name].append((lo, hi))
    for name, ranges in by_name.items():
        covered: set[int] = set()
        for lo, hi in ranges:
            top = hi if hi is not None else 60
            covered.update(range(lo, top + 1))
        missing = [s for s in range(0, 61) if s not in covered]
        assert not missing, f"{name} 在 SDK {missing[:5]}… 上没有定义"


# ── 主机侧 ───────────────────────────────────────────────────────────────

def test_host_caps_three_subjects() -> None:
    """三个键各吃各的输入：pair_cli←PT30、mdns←探活、wifi2←PT37，互不借光。"""
    caps = host_capabilities(pt_gte_30=True, pt_gte_37=False, mdns_ok=False)
    assert caps == {"pair_cli": True, "mdns": False, "adb_wifi2_auto_reconnect": False}


def test_host_caps_unknown_propagates() -> None:
    """三个入参各自 None → 各自 None：主机侧同样不许把"没读到"塌成"不支持"。"""
    assert host_capabilities(None, None, None) == {
        "pair_cli": None, "mdns": None, "adb_wifi2_auto_reconnect": None}


def test_helper_is_really_table_driven(monkeypatch: pytest.MonkeyPatch) -> None:
    """改表必须真的改行为：把某格翻过来，读数就得跟着翻。

    挡的走样是有人把 device_sdk_capabilities 重写成硬编码 if 链——那时逐格断言照样绿
    （它读的是同一套硬编码），但表成了装饰品，评审对着表点的每一格都不作数。
    """
    from app.shared import adb_flavor

    assert adb_flavor.device_sdk_capabilities(34)["wireless_tls"] is True, "先钉住未改表的基线"
    flipped = tuple(
        (lo, hi, name, not val) for lo, hi, name, val in adb_flavor.SDK_CAPABILITY_ROWS)
    monkeypatch.setattr(adb_flavor, "SDK_CAPABILITY_ROWS", flipped)
    assert adb_flavor.device_sdk_capabilities(34)["wireless_tls"] is False, "整表取反后仍为 True＝函数在硬编码"
    monkeypatch.setattr(adb_flavor, "SDK_CAPABILITY_ROWS",
                        ((0, None, "wireless_tls", False), (33, None, "tv_wear_wireless", True)))
    assert adb_flavor.device_sdk_capabilities(34)["tv_wear_wireless"] is True
