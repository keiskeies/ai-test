"""adb / platform-tools 的版本解析与版本→能力表（D401 自检 + §5 闸门的唯一读数点）。

为什么单独一个文件、而且必须是**唯一**解析点：`adb version` 的输出被三处要（自检页、
`wireless_tls` 的 422 闸门 D406-c、排错抽屉 D407）。各处自己 split 一遍，就会在
「一处认得 platform-tools 那行、一处不认」时分叉出两种结论——同一台机器上自检页说
「支持无线调试」、建档时却说 422。闸门与展示读同一个解析结果才有得辩。

放 `app/shared/`（不是 execution/）的理由：执行核契约 4 禁 `execution → app.modules.*`，
而 `adb_test` 与 `execution` 两侧都要读版本；shared 是双方共同的正向下游。

诚实口径（本仓 §13 纪律 1）：
- **版本读不出 ≠ 版本够新**。解析失败一律「未知」，能力位随之未知或 False，
  绝不因为「本机大概率是新 adb」就补一个看着对的默认值。
- 能力位用 `bool | None`：`None` 是「没读到设备 SDK，所以不知道」，与 `False`
  「读了，确认不支持」是两回事。把未知画成不支持，UI 会对一台没探过的设备说瞎话。
"""
from __future__ import annotations

import re
from dataclasses import dataclass

# `adb version` 的两行真值（本机 37.0.0 实测原样）：
#   Android Debug Bridge version 1.0.41
#   Version 37.0.0-14910828
# 第二行才是 platform-tools 版本，第一行那个 1.0.41 十几年没变过、**不能**用来判能力
# （拿它判闸门等于闸门永远全开）。老 adb（PT 之前）只有第一行，所以两条都是 Optional。
_CLIENT_RE = re.compile(r"Android Debug Bridge version\s+(\d+(?:\.\d+)*)")
_PT_RE = re.compile(r"^Version\s+(\d+(?:\.\d+)*)", re.M)


def _dotted(v: str) -> tuple[int, ...]:
    return tuple(int(x) for x in v.split("."))


@dataclass(frozen=True)
class AdbVersion:
    """一次 `adb version` 的解析结果；两个字段都可能解析不到（None），那时一切能力未知。"""

    client: str | None = None
    platform_tools: str | None = None

    @property
    def pt_tuple(self) -> tuple[int, ...] | None:
        return _dotted(self.platform_tools) if self.platform_tools else None

    def pt_gte(self, major: int, minor: int = 0, patch: int = 0) -> bool | None:
        """platform-tools ≥ major.minor.patch；**读不出版本返回 None**（未知，不是 False）。

        返回三态是有意的：D406-c 的 422 需要一个「我确实知道它太老」才说出口的口径，
        版本读不出时报「版本太老」是冤枉（可能是 fake、可能是解析规则没覆盖到的发行版）。
        """
        t = self.pt_tuple
        if t is None:
            return None
        want = (major, minor, patch)
        padded = t + (0,) * (3 - len(t)) if len(t) < 3 else t[:3]
        return padded >= want

    @property
    def pt_gte_30(self) -> bool | None:
        """§2.8：PT 30.0.0 引入 `adb pair` 与无线调试——这是配对的**最低闸门**。"""
        return self.pt_gte(30)


def parse_adb_version(text: str) -> AdbVersion:
    """从 `adb version` 的 stdout 抽两个版本号；认不出来就是 None，不猜。"""
    c = _CLIENT_RE.search(text or "")
    p = _PT_RE.search(text or "")
    return AdbVersion(client=c.group(1) if c else None, platform_tools=p.group(1) if p else None)


# ── 版本→能力表（§5，D407-a：代码内 tuple，不进 kv_setting、不做运行时配置）──────────
# 能力由 adb/Android 决定，不是用户偏好；做成配置项就出现「配置说不需要 PT 30」这种自欺。
#
# 每格 = (下界 SDK, 上界 SDK 或 None=无上界, 能力位名, 值)。写区间表而不是 if 链：
# 区间边界是审计面（评审要逐格对 §2.8/§2.9），链式 if 会把边界藏进控制流。
# **区间互不重叠**是有意的：重叠要靠「谁覆盖谁」的隐式顺序决出胜负，改表的人必须读完
# 全表才知道加一行会不会推翻上面一行——不重叠则每格独立可判，加行只可能填洞不可能覆写。
#
# 刻意**不**含 `wireless_mdns`：§5 末段——它由主机侧组播可达性决定、与设备 SDK 无关，
# 因此走运行时 `adb mdns check` 探活，不写静态版本闸门。
#
# 刻意**不**含 `qr_pairing` 的 SDK 区间：§5 的原文对全部 SDK 都写 `qr_pairing=False`
# （扫码配对是**设备侧** A12+ 的 UI，但我们的配对走 `adb pair <addr> <code>` 口令路径，
# 全 SDK 通用），而 `adb pair --qr` 是**主机侧** PT 37.0.3+ 的能力、与设备 SDK 无关。
# 造一行「所有 SDK 都 False」的表项只会让人以为改这里就能打开它——真正的前置在主机侧。
SDK_CAPABILITY_ROWS: tuple[tuple[int, int | None, str, bool], ...] = (
    (0, 29, "wireless_tls", False),          # A10 及以下：只有经典 adb tcpip
    (30, 32, "wireless_tls", True),          # A11–12L：无线调试（口令配对路径全支持）
    (33, None, "wireless_tls", True),        # A13+
    (0, 32, "tv_wear_wireless", False),
    (33, None, "tv_wear_wireless", True),    # A13+ 的 TV/Wear 无线
)


def device_sdk_capabilities(sdk: int | None) -> dict[str, bool | None]:
    """设备侧（按 Android SDK 级别）的能力位；sdk 未知 → 全 None。

    未知 SDK 给 None 而不是 False：前者是「没探到所以不知道」，后者是「探到了且确认不支持」，
    画在卡片上是两句话（对一台没跑过心跳的设备说「不支持无线调试」就是说谎）。
    已知 SDK 但表里某位没覆盖到 → 补 False（表即定义域）。
    """
    names = {name for _, _, name, _ in SDK_CAPABILITY_ROWS}
    if sdk is None:
        return {name: None for name in sorted(names)}
    out: dict[str, bool | None] = {name: False for name in sorted(names)}
    for lo, hi, name, val in SDK_CAPABILITY_ROWS:
        if lo <= sdk and (hi is None or sdk <= hi):
            out[name] = val
    return out


def host_capabilities(pt_gte_30: bool | None, pt_gte_37: bool | None, mdns_ok: bool | None) -> dict[str, bool | None]:
    """主机侧（执行机上的 adb 本体）能力位——自检页 D401 的出参主体。

    与设备侧分开的理由见 SDK_CAPABILITY_ROWS 上方注释：同一张表混两类主语，
    就会出现「设备是 A14 所以判定 mDNS 可用」这种跨主语的假绿。
    """
    return {
        # `adb pair` 存在与否（§2.8 PT 30.0.0）
        "pair_cli": pt_gte_30,
        # mDNS 发现层：探活结果，不是版本推断
        "mdns": mdns_ok,
        # §2.8 PT 37.0.0 的 adb Wi-Fi 2.0（心跳可放宽重放频率，D404 用）
        "adb_wifi2_auto_reconnect": pt_gte_37,
    }
