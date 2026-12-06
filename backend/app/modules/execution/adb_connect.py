"""连接计划（D410，计划 §5）：给 (通路, serial, 读数) → 该发哪几个 adb 动词。

**纯函数，一个 subprocess 都不发**，这是刻意的：矩阵有 4 通路 × 若干读数格子，只有把它做成
纯函数才能逐格钉死（`tests/test_d410_connect_plan.py`）。真正发指令的是 `adb_core.py` 的
建连段与心跳，它们读这张表而不是自己判——同一个判定在两处各写一遍就一定会长歪。

两条不可让的口径：

1. **USB 永不调 `adb connect`**（§0 缺口 1 / D412-b）：`adb connect R58N123ABC` 会被当
   主机名解析，必失败，然后把一台插着线的好设备判成"连不上"。所以 usb 那格的 verbs 里
   没有 connect，`connect_attempt` 因此是**派生属性**而不是可填字段。
2. **两道闸门的两种病历分开**（§5 末段，`adb_core.py:577-580` 的原注释是口径来源）：
   主机侧 adb 太老（`platform_tools_*`）与设备侧系统太老（`device_sdk_*` / `sdk_unknown`）
   修的法子完全不同，合成一句"设备连不上"就是把可修的故障写成不可修的。

关键字参数**故意不给乐观缺省**（`pt_gte_30` / `mdns_ok` 必须显式传）：给了 `= True` 的缺省，
调用方忘传就等于"默认版本够新"——那正是本卡要消灭的那类假绿。缺省便利放在测试取样器里。

契约 4：只依赖 stdlib + 同包（`adb_state`）；`TRANSPORTS` 从 adb_test 拿不到（反向依赖），
所以这里自己声明一份并由测试钉两者一字不差。
"""
from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any

# 与 `adb_test.models.TRANSPORTS` 必须一字不差（顺序也要一致：出参枚举顺序按它走）。
# 复制而非 import 的原因就是上面那条契约——由 test_models_declares_transports... 与
# test_transport_word_is_validated_at_the_schema_edge 共同钉住两侧不漂移。
TRANSPORTS: tuple[str, ...] = ("tcpip", "wireless_tls", "wireless_mdns", "usb")

# 无线调试（wireless_tls / wireless_mdns）走的是 `adb pair` 引入的那套 TLS 配对，
# platform-tools 30.0.0 才有 pair 子命令（§2.8 版本节点表）。
PT_PAIR_MIN = "30.0.0"
# 设备侧：`adb pair`/无线调试是 Android 11 = SDK 30 引入（§2.1）。
SDK_WIRELESS_TLS_MIN = 30

# 闸门词表：排错抽屉按 gate 出出处置建议，所以一条 gate 对应一句能照着修的话。
GATES = ("unknown_transport", "platform_tools_too_old", "platform_tools_unknown",
         "device_sdk_unsupported", "sdk_unknown", "mdns_unavailable", "mdns_unprobed")

# **只有设备侧**缺读数的闸门（advisory）：它说的是「这台设备我现在读不到」，不是「这台不行」。
# 为什么必须与另外几道分开：建连与重连这两个动作恰恰是**产生设备侧读数**的动作——设备现在连不上，
# 所以读不到 sdk；这时拿 sdk_unknown 拒绝重连，等于「因为设备 offline 所以不许 reconnect」，
# 是自我拆台的门。反过来越界也不行：advisory 只许跳过判定，**不许**被当成「支持」
# （那正是本卡要消灭的乐观缺省），调用方必须发完 connect 拿真 sdk 复算一次。
#
# 另外两道「读不出来」（`platform_tools_unknown` / `mdns_unprobed`）**不在这里**，而且不是疏漏：
# 它们读的是**宿主机**（`adb version` / `adb mdns check`），设备连不上照样读得到，
# 所以它们是当场可修的硬门（跑一次自检就有答案），不该被降级成"先连上再说"。
# affirmative 的那几道（platform_tools_too_old / device_sdk_unsupported / mdns_unavailable /
# unknown_transport）都是**实读到**的否定，一律硬拦。
ADVISORY_GATES = ("sdk_unknown",)

# 矩阵的「建连动作」列，静态表（§5 那张表的第二列，逐格与 connect_plan 的 ok 格同源——
# connect_plan 的每个 ok 格都从这里取 verbs，所以两张表**构造上**不可能分叉）。
# 单独暴露它的原因：advisory 闸门下 connect_plan 返回的是拒绝格（verbs 为空），
# 而「该发哪几个动词」这个问题本身并不依赖闸门读数。
VERBS: dict[str, tuple[str, ...]] = {
    "usb": ("get_state", "reconnect"),
    "tcpip": ("connect", "get_state"),
    "wireless_tls": ("disconnect", "connect", "get_state"),
    "wireless_mdns": ("disconnect", "connect", "get_state"),
}

# 幂等重连策略（§5 第四列），按通路静态归属——它是通路的属性，不是读数的函数。
# 这张表的值域**就是**重连策略词表（心跳/重连端点按它分派，不许自创第五种），
# 所以不再另抄一份同内容的 tuple：两份表总有一天会一份改了另一份没改。
RECONNECT_VIA: dict[str, str] = {
    "usb": "adb_reconnect_device",             # 只有 adb reconnect device 这一条路
    "tcpip": "disconnect_connect",              # 断开再连同一地址
    "wireless_tls": "disconnect_connect_refresh_addr",  # 端口每次重启即变，须回写新地址
    "wireless_mdns": "none",                    # 实例名不漂，adb 自己跟地址（§2.9）
}


@dataclass(frozen=True)
class Plan:
    """一次连接动作的完整决策（可 JSON 序列化，会原样进 run 详情与日志）。"""

    transport: str
    serial: str
    ok: bool
    verbs: tuple[str, ...] = ()
    reconnect_via: str = "none"
    reason: str | None = None
    gate: str | None = None
    details: dict[str, Any] = field(default_factory=dict)

    @property
    def connect_attempt(self) -> bool:
        """这次会不会发 `adb connect`——**只能**从 verbs 派生。

        若允许自己填，就能构造出「verbs 里没有 connect 但 connect_attempt=True」这种自相
        矛盾的计划，而 USB 那一格的验收判据（connect 调用计数 == 0）恰好要靠它。
        """
        return "connect" in self.verbs


def _gate(transport: str, serial: str, gate: str, reason: str,
          details: dict[str, Any]) -> Plan:
    return Plan(transport=transport, serial=serial, ok=False, verbs=(),
                reconnect_via=RECONNECT_VIA.get(transport, "none"),
                reason=reason, gate=gate, details=details)


def advisory_only(plan: Plan) -> str | None:
    """这格拒绝**只**因为缺设备侧读数吗？是就返回那枚 gate，否则 None（含 ok 格）。

    调用方拿到非 None 时的正确姿势是「先把能产生读数的动词发了，再拿真读数复算」，
    而不是「当作通过」。见 `ADVISORY_GATES` 上面那段为什么这类门不许硬拦。
    """
    if plan.ok or plan.gate is None:
        return None
    return plan.gate if plan.gate in ADVISORY_GATES else None


def _ok(transport: str, serial: str, reason: str) -> Plan:
    return Plan(transport=transport, serial=serial, ok=True, verbs=VERBS[transport],
                reconnect_via=RECONNECT_VIA[transport], reason=reason)


def connect_plan(transport: str, serial: str, sdk: int | None, *,
                 pt_gte_30: bool | None, mdns_ok: bool | None) -> Plan:
    """§5 矩阵的唯一实现。

    参数
    ----
    transport: `TRANSPORTS` 之一；词表外一律 `unknown_transport` 拒绝，**不降级成 tcpip**
        （§13 纪律 1：静默改写通路＝替用户编一个他没选的_story_）。
    serial: 将要下发给 adb 的选择器（`ip:port` / USB 串号 / dns-sd 实例名，§4.1 取值域）。
    sdk: 设备侧 `ro.build.version.sdk` 读数；None = 还没读到（先跑心跳或测试连接）。
    pt_gte_30: 主机侧 platform-tools 是否 ≥ 30.0.0；None = 读不出来（fake、未覆盖的发行版）。
    mdns_ok: `adb mdns check` 是否通；None = 本轮没探过。只作用于 wireless_mdns 那一格。
    """
    t = (transport or "").strip()
    if t not in TRANSPORTS:
        return _gate(t, serial, "unknown_transport",
                     "通路 " + repr(transport) + " 不是本系统认识的写法（可选：" +
                     "/".join(TRANSPORTS) + "）", {"transport": transport})

    if t == "usb":
        # 枚举里有它 = 已经建好 transport；没有它 = 线没插好/没授权，connect 也救不回来。
        return _ok(t, serial,
                   "USB 设备由 USB 栈建连，平台只确认状态与必要时 adb reconnect device")

    if t == "tcpip":
        return _ok(t, serial, "网络 adb（adb tcpip 5555）：connect 建 transport")

    # ↓ 以下两格都是「无线调试」，同一套配对与授权语义，只差寻址方式（§5）
    host_details = {"pt_gte_30": pt_gte_30, "sdk": sdk, "need_host": "platform-tools >= " + PT_PAIR_MIN,
                    "need_device": "Android 11 (SDK " + str(SDK_WIRELESS_TLS_MIN) + ")"}
    if t == "wireless_tls":
        if pt_gte_30 is None:
            return _gate(t, serial, "platform_tools_unknown",
                         "读不出本机 adb 的 platform-tools 版本，无法判断是否支持 adb pair（"
                         "请先跑 ADB 环境自检）", host_details)
        if pt_gte_30 is False:
            return _gate(t, serial, "platform_tools_too_old",
                         "本机 platform-tools 低于 " + PT_PAIR_MIN + "，没有 adb pair，"
                         "用不了无线调试（升级 platform-tools，或改用网络 adb tcpip）",
                         {**host_details, "need": "platform-tools >= " + PT_PAIR_MIN})
        if sdk is None:
            return _gate(t, serial, "sdk_unknown",
                         "还没读到这台设备的 Android 版本（SDK），无法判断它是否支持无线调试；"
                         "请先用 USB 或网络 adb 让它上线跑一次心跳", host_details)
        if sdk < SDK_WIRELESS_TLS_MIN:
            return _gate(t, serial, "device_sdk_unsupported",
                         "这台设备是 Android " + str(sdk - 10) + "（SDK " + str(sdk) +
                         "），无线调试要 Android 11 起（可先用网络 adb tcpip，或先插一次 USB）",
                         {**host_details, "need": "Android 11 (SDK " + str(SDK_WIRELESS_TLS_MIN) + ")"})
        return _ok(t, serial,
                   "无线调试（存地址）：连接端口随机且每次重启即变，重连须回写新端口")

    # wireless_mdns：**不看版本号**，只看运行时组播探活（§5 版本→能力表下方那段说明）
    if mdns_ok is None:
        return _gate(t, serial, "mdns_unprobed",
                     "本轮还没探过 mDNS，先跑一次 ADB 环境自检（adb mdns check）再建档",
                     {"mdns_ok": None})
    if mdns_ok is False:
        return _gate(t, serial, "mdns_unavailable",
                     "本机 mDNS 发现层不可用（容器 NAT / 云 VPC / 组播被拦），"
                     "该设备请改用无线调试（存地址）", {"mdns_ok": False})
    return _ok(t, serial,
               "无线调试（自动发现）：库里存 dns-sd 实例名，端口漂移由 adb 自己跟")


__all__ = ["ADVISORY_GATES", "GATES", "PT_PAIR_MIN", "RECONNECT_VIA",
           "SDK_WIRELESS_TLS_MIN", "TRANSPORTS", "VERBS", "Plan", "advisory_only",
           "connect_plan"]
