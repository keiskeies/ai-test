"""`tcpip:5555` 设备的安全读数（D408-b = 计划 §9 规则 4 的 CVE-2026-0073 黄条）。

**为什么单独一个文件、而且和 `adb_errors.py` 做邻居**：这条黄条的**使用方有两个**——
设备卡片（§3 D408-b 明写「给一条卡片黄条」）与排错抽屉（§9 规则 4 明写「附加黄条」）。
放任何一边的 service 文件里，另一边就得为一个纯判断去 import 兄弟模块的私有函数；
而 `execution/` 更不行：契约 4（`pyproject.toml` 的「execution 执行核依赖闭包最小」）
禁 `app.modules.execution → app.modules.*`，执行核不可能为了安全文案认识 adb_test。
同形状先例就在旁边：`shared/adb_errors.py`（adb 原文 → 病历）与 `shared/adb_flavor.py`
（版本串 → 能力位）都是「adb 事实 → 结构化读数」的纯函数，谁都能拿。

**它同时是「只提示不阻断」这句话的落点。** 本模块只出**读数**，没有任何调用方能拿它拦一次
建连：函数签名里没有 `allow`/`blocked` 这类字段，返回体里也没有。§3 D408-b 的口径是
「老设备只有这条路」——把黄条做成门，等于对一台只有经典 tcpip 可用路径的设备说「你不配连」。
判据成立时我们说的是一句**建议**，界面上它必须长得像建议（`level="warn"`，不是 error，
也不进任何拦截分支）。这条口径由 `tests/test_d414_adb_risk.py` 钉住：
本模块被 import 的地方**不许**出现在建连/重连的成功判定路径上。

判据三个条件（§2.6 + §9 规则 4，逐字）：
1. **A11+** ⇒ `sdk >= 30`。SDK 30 = Android 11（§2.4 的版本↔SDK 表）。
2. **`transport == "tcpip"`** ⇒ 经典网络 adb。A11 的「无线调试」那半边是 TLS + pairing
   （§2.5：`persist.adb.tls_server.enable`），不在本读数的触发范围。
3. **端口 5555** ⇒ 落回退监听口。§2.6 源码链：`service.adb.listen_addrs` →
   `service.adb.tcp.port` → `persist.adb.tcp.port` 三者皆无时 adbd **回退监听 5555**；
   而 `adb tcpip <n>` 手开的口可以是任意值，风险描述里点名的那一格就是没配过属性的 5555。

三态纪律（本仓 adb 侧反复用过的那条）：`sdk=None` 是**没读到**，不是「小于 30」。
把未知塌缩成 False，黄条就对一台从没跑过心跳的设备保持沉默——而沉默在这里是**安全侧的假绿**
（与把未知画成「不支持」是同一个洞的反方向：那边冤枉了设备，这边漏报了风险）。
所以 `sdk=None` → `triggered=None`（未知），UI 不画黄条但**也不画「无风险」**。
端口读不出来（serial 不是 `host:port` 形态）同理走 `port=None` + `port_ok=None`，不猜 5555。

CVE 本身只写「补丁级」一句，不复述利用细节：这屏是给排错的人看的，不是漏洞库。
"""
from __future__ import annotations

from dataclasses import dataclass

# A11 的 API level（计划 §2.4 版本↔SDK 表）。与 `adb_connect.SDK_WIRELESS_TLS_MIN`
# **同数值但不同语义**：那一枚说的是「能不能用无线调试」，这一枚说的是「CVE 影响面从哪版起」。
# 刻意不复用那个常量——两个数将来各自被上游改动的概率是真实的，合并成一枚就是把两件事绑死，
# 改一边就静默改了另一边（同仓口径：两个理由不同的阈值不共享一个名字）。
SDK_ANDROID_11 = 30

# adbd 的属性全缺省时的回退监听口（§2.6 源码链的最后一格）。
ADB_LEGACY_PORT = 5555

# 黄条正文。**为什么写成常量而不让前端自己拼**：诚实口径的句子在本仓是冻结项，
# 两处（卡片 + 抽屉）各抄一份就一定会漂；前端只渲染这一句 + `where` 决定配色。
CVE_2026_0073_TEXT = (
    "CVE-2026-0073：Android 11 及以上的设备走经典网络 adb 的 5555 端口时，官方 2026-05 "
    "安全补丁修复了 adbd 的 TLS 认证绕过。建议改用「无线调试」（TLS + 配对码）或把网络 adb "
    "开在非 5555 端口。这只是一条建议——本平台不会因此拦你连接这台设备。"
)


@dataclass(frozen=True)
class TcpipRisk:
    """一台设备是否落在 CVE-2026-0073 的影响面里（三态）。

    `triggered`：True = 三个条件都实读到并成立；False = **至少一条实读到且不成立**；
    None = 有读数缺失，判不了。False 与 None 在 UI 上是两件事：前者可以理直气壮地不画，
    后者连「这台没风险」都不该说出口。

    三个 `*_ok` 每枚都带**自己的**三态，是为了让排错抽屉能回答「你凭什么没提示」——
    答案是「因为 sdk 那一格还没读到」，而不是让人以为我们没检查端口。
    """

    triggered: bool | None
    sdk: int | None
    port: int | None
    sdk_ok: bool | None
    transport_ok: bool | None
    port_ok: bool | None
    text: str | None


def serial_port(serial: str | None) -> int | None:
    """从 serial 取端口；读不出来返回 None（**不猜** 5555）。

    serial 在本仓有三种形态（§4.1）：`host:port`、USB 串号、dns-sd 实例名。后两种没有端口，
    返回 None 后由调用方把 `port_ok` 记成未知或 False（取决于 transport 该不该有端口）。
    """
    if not serial:
        return None
    _, sep, tail = serial.rpartition(":")
    if not sep:
        return None
    try:
        port = int(tail)
    except ValueError:
        return None
    return port if 0 < port <= 65535 else None


def tcpip_cve_risk(transport: str | None, serial: str | None,
                   sdk: int | None) -> TcpipRisk:
    """CVE-2026-0073 黄条判据（§9 规则 4）。纯函数、零 I/O、不发子进程、不抛。"""
    t_ok: bool | None = None if transport is None else transport == "tcpip"
    s_ok: bool | None = None if sdk is None else sdk >= SDK_ANDROID_11
    port = serial_port(serial) if transport == "tcpip" else None
    # 端口这一维分三种：**transport 自己没读到**（无从谈端口 ⇒ 未知，不能替它下结论）、
    # 非 tcpip 通路压根没有端口这个概念（⇒ 该维不成立 False）、
    # tcpip 的 serial 按 §4.1 就是 host:port 却读不出端口（脏行/老数据 ⇒ 未知）。
    # 第一种若并进第二种，一台 transport 列没填的行会被判成「确认无风险」——那是安全侧假绿。
    p_ok: bool | None
    if transport is None:
        p_ok = None
    elif transport != "tcpip":
        p_ok = False
    else:
        p_ok = None if port is None else port == ADB_LEGACY_PORT

    parts = (t_ok, s_ok, p_ok)
    triggered: bool | None
    if all(x is True for x in parts):
        triggered = True
    elif any(x is False for x in parts):
        triggered = False
    else:
        triggered = None

    return TcpipRisk(
        triggered=triggered,
        sdk=sdk,
        port=port if transport == "tcpip" else None,
        sdk_ok=s_ok,
        transport_ok=t_ok,
        port_ok=p_ok,
        text=CVE_2026_0073_TEXT if triggered is True else None,
    )


__all__ = ["ADB_LEGACY_PORT", "SDK_ANDROID_11", "CVE_2026_0073_TEXT",
           "TcpipRisk", "serial_port", "tcpip_cve_risk"]
