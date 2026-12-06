"""按通路把设备「弄到可用状态」的唯一循环（D410，计划 §5）。

`adb_connect.py` 是纯决策层（一个 subprocess 都不发，所以能零 mock 逐格断言），但总得有人
把 `plan.verbs` **发出去**。这个循环原本只活在建档验证（`device_services._connect_verify`）里；
执行核现在也要按通路建连（§5「执行核建连按 transport 分支」），如果它自己再写一遍
disconnect → connect → get-state 的顺序，同一份口径就有两份手抄——本仓栽过太多次，改一处
漏一处时漂掉的永远是「没人看的那份」。所以循环搬到这里，建档、执行核、心跳（D411）共用。

调用方的差别只在**拿到坏病历之后干什么**，这一层不管：服务面把结果翻成 422，执行核把它们
写成 skip 行与 `result.error`（run_adb 永不抛穿）。

`reconnect` 动词在这里默认**不发**（`include_reconnect=False`）：它是「重连端点」的动词
（`reconnect_via=adb_reconnect_device`）。对一台状态已经是 device 的 USB 设备发 reconnect
会把 transport 拆掉重建——用户只是点了一下「运行」，设备却闪断一次，更不该因此还需要
「重建后再确认一遍」的第二回 get-state。
"""
from __future__ import annotations

from dataclasses import dataclass

from app.modules.execution.adb_cli import adb_connect, adb_disconnect, adb_get_state
from app.modules.execution.adb_connect import VERBS, Plan, advisory_only, connect_plan
from app.modules.execution.adb_probe import HostReadings, host_readings
from app.modules.execution.adb_state import DeviceState, classify_state, parse_get_state

# 只有无线调试这两格会被主机侧闸门判（§5 矩阵：usb / tcpip 的版本闸门列是「无」）。
# 拿这个当准入门，是为了让最常见的两条通路**一个探活子进程都不发**——否则每条用例执行前
# 都要 version + mdns check 两次，30 台设备的场景就是 60 次白跑的 subprocess。
_PROBED_TRANSPORTS = ("wireless_tls", "wireless_mdns")


@dataclass(frozen=True)
class Ensure:
    """一次「按通路确保 transport 可用」的完整成果（不含机型/电量那类读数）。

    `state` 的初值是 `classify_state(None)`（「没读到」，online=False）：将来谁给某条通路
    加了不含 get_state 的 verbs，调用方拿到的是「没确认过」的响亮失败，而不是
    「没确认过就当在线」。
    """

    state: DeviceState
    plan: Plan
    verbs_sent: tuple[str, ...] = ()
    connect_error: str | None = None
    connect_timed_out: bool = False


async def resolve_readings(transport: str, *, pt_gte_30: bool | None = None,
                           mdns_ok: bool | None = None) -> HostReadings:
    """缺哪一枚主机读数就补哪一枚；不需要读数的通路一个子进程都不发。

    调用方已经探过的（自检页、建档）直接传进来，避免同一动作里探两次。
    """
    if pt_gte_30 is not None and mdns_ok is not None:
        return HostReadings(pt_gte_30=pt_gte_30, mdns_ok=mdns_ok)
    if transport not in _PROBED_TRANSPORTS:
        return HostReadings(pt_gte_30=pt_gte_30, mdns_ok=mdns_ok)
    base = await host_readings()
    return HostReadings(pt_gte_30 if pt_gte_30 is not None else base.pt_gte_30,
                        mdns_ok if mdns_ok is not None else base.mdns_ok)


async def ensure_transport(serial: str, transport: str, *, sdk: int | None = None,
                           pt_gte_30: bool | None = None, mdns_ok: bool | None = None,
                           include_reconnect: bool = False) -> Ensure:
    """发 `connect_plan` 给的动词序列，返回真读到的状态。永不抛（ADB 层理念同 adb_cli）。

    两遍闸门的口径（建档验证与执行核同一条）：第一遍不带 sdk 也可能被 advisory 门
    （`sdk_unknown`）拒——那一格只说「设备侧还没读到数」，而发 connect 恰恰是**产生**读数
    的动作，所以 advisory 拒绝时按静态 `VERBS[transport]` 照发；宿主侧硬门（platform-tools
    / mDNS）照拦：设备连不上照样读得到，那是当场可修的运维问题，返回 `plan.ok=False` + gate，
    一个动词都不发。
    """
    host = await resolve_readings(transport, pt_gte_30=pt_gte_30, mdns_ok=mdns_ok)
    plan = connect_plan(transport, serial, sdk, pt_gte_30=host.pt_gte_30, mdns_ok=host.mdns_ok)
    if not plan.ok and advisory_only(plan) is None:
        return Ensure(state=classify_state(None), plan=plan)
    verbs = plan.verbs if plan.ok else VERBS[transport]

    state = classify_state(None)
    sent: list[str] = []
    for verb in verbs:
        if verb == "reconnect" and not include_reconnect:
            continue
        sent.append(verb)
        if verb == "disconnect":
            await adb_disconnect(serial)
        elif verb == "connect":
            c = await adb_connect(serial)
            # 判据是 `action_succeeded`，不是 `ok`：本机 PT 37.0.0 实测 `adb connect` 失败
            # 也是 **rc=0**（端口拒绝 `cannot connect to …(10061)`、串号被当主机名
            # `cannot resolve host …(11001)`，两枚原文都在 stdout）。用 `.ok` 判就是
            # 「连接失败 → 建档成功」：地址进了库，第一条用例才在设备上炸。
            # 原文走 `verbatim`（stderr→stdout→退出码），不是 `error or text`：后者在 rc≠0 时
            # 永远拿到我们编的那句退出码，adb 的原话一个字也递不出去。
            if not c.action_succeeded:
                return Ensure(state=state, plan=plan, verbs_sent=tuple(sent),
                              connect_error=c.verbatim,
                              connect_timed_out=bool(c.timed_out))
        elif verb == "get_state":
            state = parse_get_state(await adb_get_state(serial))
    return Ensure(state=state, plan=plan, verbs_sent=tuple(sent))


__all__ = ["Ensure", "ensure_transport", "resolve_readings"]
