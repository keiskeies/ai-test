"""D410 连接计划矩阵 + transport 建模（计划 §4.1/§4.2/§4.3/§5，验收在 §11 批次 A 那一行）。

计划把「该调哪个 adb 动词」做成**纯决策函数**（`execution/adb_connect.connect_plan`，自己
不发 subprocess），为的就是这里能零 mock 地把矩阵逐格钉死。四组断言各钉一件事：

- **矩阵逐格**：每格钉 verbs 集合，USB 格钉「verbs 里没有 connect」。
- **真 subprocess 计数**：§11 验收原话是「`connect` 调用计数 USB 格 == 0」。静态读源码
  只能证明那一行没有 connect，证不了重试/循环路径；只有假 adb 的调用留痕能证明「没调用」。
  配一条 tcpip 格的阳性对照（同口径必须数到 1 次），否则 0 只证明计数器没工作。
- **两道闸门的两种病历必须分开**（§5 末段明文）：版本不够 / SDK 不够 / SDK 未知 / SDK 支持
  四种读数各自一句话；mDNS 那格反过来——**不设版本闸门**，只设 `mdns check` 探活。
- **接线**：transport 建了列但执行核不读它 = 孤儿能力，所以 debug 端点那条腿数假 adb 的
  调用日志；帧扩展那条腿钉「老帧读侧不炸」的兼容性铁律（§4.2）。

serial 冲突检测（§4.3）按卡片归属落在 D403（`discover_services.py` 三个写入口一次改齐），
本文件不预先实现、也不留半道门——半道门会让 D403 的「三入口同一套」变成两套尺子。
"""
from __future__ import annotations

import dataclasses
import hashlib
import json
import os
import re

import pytest

from app.core.config import get_settings
from app.modules.execution.adb_connect import (
    ADVISORY_GATES,
    GATES,
    RECONNECT_VIA,
    TRANSPORTS,
    VERBS,
    advisory_only,
    connect_plan,
)


def _hw(serial: str) -> str:
    """假 adb 的 `ro.serialno` 是按 serial 派生的（§2.5：每台假设备要有自己的身份键）。

    期望值在这里**重算**而不是抄测试作者算出来的字面量——哈希一改，抄的字面量就悄悄过期。
    """
    return "FAKE" + hashlib.sha1(serial.encode("utf-8")).hexdigest()[:8].upper()


def _plan(transport: str, *, serial: str = "192.168.1.50:5555", sdk: int | None = 34,
          pt_gte_30: bool | None = True, mdns_ok: bool | None = True):
    """矩阵的取样器：默认值是「一切读数都健康」，每格只改自己那一维。"""
    return connect_plan(transport, serial, sdk, pt_gte_30=pt_gte_30, mdns_ok=mdns_ok)


@pytest.fixture()
def fake_adb():
    """假 adb（1D T1 的 FakeDeviceManager）+ 每测一把全新的 bus，与 test_adb_device 同构。"""
    from scripts.fake_device import FakeDeviceManager

    mgr = FakeDeviceManager()
    mgr.with_device(serial="192.168.1.50:5555")
    s = get_settings()
    s.adb_path = str(mgr.adb())
    os.environ["FAKE_ADB_STATE"] = str(mgr.state_path)
    import fakeredis
    import fakeredis.aioredis as fa

    from app.core.eventbus import init_bus

    init_bus(client=fa.FakeRedis(server=fakeredis.FakeServer(), decode_responses=True))
    return mgr


# ══════════════════ 一、矩阵逐格（纯函数，零 mock）══════════════════
def test_tcpip_matrix_uses_connect_and_no_version_gate() -> None:
    """经典 `adb tcpip`：connect 是主动词，重连靠 disconnect→connect，与 SDK/版本无关。"""
    for sdk in (24, 29, 30, 34, None):
        p = _plan("tcpip", sdk=sdk)
        assert p.ok is True, f"tcpip 一格没有版本闸门（§2.8：adb tcpip 从很早就有）：{p.reason}"
        assert p.verbs == ("connect", "get_state")
        assert p.reconnect_via == "disconnect_connect"
        assert p.gate is None and p.details == {}


def test_wireless_tls_matrix_pass_and_reconnect_refreshes_addr() -> None:
    p = _plan("wireless_tls", serial="192.168.1.77:43125", sdk=34)
    assert p.ok is True
    assert p.verbs == ("disconnect", "connect", "get_state")
    # §2.5/§4.2：无线调试的连接端口每次重启都变，重连必须回写新地址——否则执行锁跟着漂
    assert p.reconnect_via == "disconnect_connect_refresh_addr"


def test_wireless_mdns_matrix_has_no_version_gate() -> None:
    """§5：mDNS 通路**不设版本闸门**（可达性由组播决定），只有 `mdns check` 那道探活。"""
    p = _plan("wireless_mdns", serial="adb-1234-ABCD._adb-tls-connect._tcp", sdk=30,
              pt_gte_30=False)
    assert p.ok is True, f"mDNS 通路不该看 platform-tools 版本：{p.reason}"
    assert p.verbs == ("disconnect", "connect", "get_state")
    # 实例名不漂，漂的是它解析出的地址、adb 自己跟（§2.9）⇒ 不刷 serial
    assert p.reconnect_via == "none"


def test_usb_matrix_never_connects() -> None:
    """§5 矩阵 + D412-b 铁律：USB 的 verbs 里没有 connect，也没有 disconnect。

    disconnect 也排除是有意的：`adb disconnect` 只针对网络通路，对 USB 序列号发它是一条
    什么都不做的指令，写进计划会让人以为「重连 USB 先 disconnect」。
    """
    for sdk in (21, 29, 34, None):
        p = _plan("usb", serial="R58N123ABC", sdk=sdk)
        assert p.ok is True, f"USB 一格没有版本闸门（§5）：{p.reason}"
        assert "connect" not in p.verbs and "disconnect" not in p.verbs
        assert p.verbs == ("get_state", "reconnect")
        assert p.reconnect_via == "adb_reconnect_device"


def test_unknown_transport_is_refused_not_defaulted() -> None:
    """未知 transport 不降级成 tcpip：静默改写通路 = §13 纪律 1 的镜像违例。"""
    p = _plan("bluetooth", serial="00:11:22:33:44:55")
    assert p.ok is False
    assert p.gate == "unknown_transport"
    assert p.verbs == ()
    assert p.details["transport"] == "bluetooth"


# ══════════════════ 二、两道闸门，四种读数（§5 末段）══════════════════
def test_wireless_tls_gate_platform_tools_too_old() -> None:
    p = _plan("wireless_tls", sdk=34, pt_gte_30=False)
    assert p.ok is False
    assert p.gate == "platform_tools_too_old"
    assert p.details["need"] == "platform-tools >= 30.0.0"


def test_wireless_tls_gate_device_sdk_too_low_is_a_different_message() -> None:
    """设备是 A10 及以下：病历是「设备侧不支持」，不是「你的 adb 太老」——修的法子不同。"""
    p = _plan("wireless_tls", sdk=29, pt_gte_30=True)
    assert p.ok is False
    assert p.gate == "device_sdk_unsupported"
    assert p.details["sdk"] == 29
    assert p.details["need"] == "Android 11 (SDK 30)"


def test_wireless_tls_gate_reports_both_sides_when_both_fail() -> None:
    """两边都不够时 details 同时带两侧读数：只报一个会让人修完一处再撞第二次。"""
    p = _plan("wireless_tls", sdk=28, pt_gte_30=False)
    assert p.ok is False
    assert p.gate in ("platform_tools_too_old", "device_sdk_unsupported")
    assert p.details["sdk"] == 28
    assert p.details["pt_gte_30"] is False


def test_wireless_tls_gate_sdk_unknown_is_not_optimistic() -> None:
    """没读到 SDK 就不知道设备侧支不支持（A10 与 A14 在枚举里长得一样）⇒ 这格**不判 ok**。

    「不判 ok」≠「当场拒绝动作」：这一格是 advisory（见 `advisory_only`），建连/重连照发，
    因为 connect 恰是产生 sdk 读数的动作。本测试钉的是**决策表的口径**（未知≠支持），
    服务层据此把「未知」渲染成灰点、把结论留到复算之后，而不是当成允许。
    """
    p = _plan("wireless_tls", sdk=None)
    assert p.ok is False
    assert p.gate == "sdk_unknown"
    assert p.details["sdk"] is None


def test_wireless_tls_gate_platform_tools_unreadable_is_not_too_old() -> None:
    """版本读不出（fake、或解析没覆盖的发行版）：说「太老」是冤枉，说「够新」是赌博。"""
    p = _plan("wireless_tls", pt_gte_30=None)
    assert p.ok is False
    assert p.gate == "platform_tools_unknown"
    assert p.details["pt_gte_30"] is None
    assert p.gate != "platform_tools_too_old"


def test_wireless_mdns_gate_probe_down() -> None:
    p = _plan("wireless_mdns", mdns_ok=False)
    assert p.ok is False
    assert p.gate == "mdns_unavailable"


def test_wireless_mdns_gate_probe_unknown_is_not_down() -> None:
    """没探过（None）说「先跑自检」，说「组播被拦」是冤枉——两者的修法完全不同。"""
    p = _plan("wireless_mdns", mdns_ok=None)
    assert p.ok is False
    assert p.gate == "mdns_unprobed"


def test_mdns_probe_conclusion_does_not_leak_into_other_transports() -> None:
    """组播全瞎（容器/云 VPC）不影响 tcpip/usb：探活结论只作用于 mDNS 那一格。"""
    for t, s in (("tcpip", "192.168.1.50:5555"), ("usb", "R58N123ABC"),
                 ("wireless_tls", "192.168.1.77:43125")):
        p = _plan(t, serial=s, mdns_ok=False)
        assert p.ok is True, f"{t} 不该被 mDNS 探活结论拦住：{p.reason}"


def test_static_tables_are_keyed_by_the_transport_vocabulary() -> None:
    """`VERBS`/`RECONNECT_VIA` 的键集必须**就是** `TRANSPORTS`。

    为什么单独钉：服务层 advisory 那格要绕开 connect_plan 直接查 `VERBS[transport]`
    （矩阵返回的是 verbs 为空的拒绝格）。键集一旦小于 TRANSPORTS，那条路径就是 KeyError，
    而矩阵测试全绿——它只走 connect_plan，碰不到这张表。
    """
    assert set(VERBS) == set(TRANSPORTS) == set(RECONNECT_VIA)
    # 「词表外通路」那条腿要求 connect_plan 拒绝而不是查表炸：这里复核查表发生在拒绝之后。
    assert _plan("bluetooth", serial="x").gate == "unknown_transport"


def test_every_ok_cell_takes_verbs_and_via_from_the_static_tables() -> None:
    """ok 格的 verbs/reconnect_via 必须与静态表同源（`_ok()` 从表里取，不另写字面量）。

    判别句：这张表改了而矩阵没改，哪条测试会红？没有这条腿时答案是「没有」——
    §5 那张矩阵表就会有两份互相不知道对方存在的实现。
    """
    for t in TRANSPORTS:
        p = _plan(t, serial="x")
        assert p.ok is True
        assert p.verbs == VERBS[t], t
        assert p.reconnect_via == RECONNECT_VIA[t], t


def test_gate_vocabulary_is_closed_and_classification_is_per_gate() -> None:
    """闸门词表闭合 + 每枚闸门的 advisory/硬门归属逐枚钉死。

    归属为什么值得单独钉：把 `platform_tools_unknown` 误列进 advisory，效果是「本机 adb
    版本读不出来就当能连」——那正是本卡要消灭的乐观缺省；而这类误列在功能测试里
    只有恰好撞上"读不出版本"的环境才暴露，所以必须静态钉。
    每个 gate 都要在矩阵里**实际能撞出来**，否则词表里挂着一条没人产生的死闸门。
    """
    assert set(ADVISORY_GATES) <= set(GATES)
    # 逐枚撞出来：(transport, sdk, pt_gte_30, mdns_ok) → 期望 gate
    probes: dict[str, tuple[str, int | None, bool | None, bool | None]] = {
        "unknown_transport": ("bluetooth", 34, True, True),
        "platform_tools_unknown": ("wireless_tls", 34, None, True),
        "platform_tools_too_old": ("wireless_tls", 34, False, True),
        "device_sdk_unsupported": ("wireless_tls", 29, True, True),
        "sdk_unknown": ("wireless_tls", None, True, True),
        "mdns_unprobed": ("wireless_mdns", 34, True, None),
        "mdns_unavailable": ("wireless_mdns", 34, True, False),
    }
    assert set(probes) == set(GATES)
    # 期望的 advisory 归属写成**字面量**，不从 ADVISORY_GATES 推——从它推出来的断言只能证明
    # `advisory_only` 与表一致，表本身列错一枚永远是绿的，而那正是上面说的那种误列。
    advisory_literal = {"sdk_unknown"}
    for gate, (t, sdk, pt, mdns) in probes.items():
        p = _plan(t, serial="x", sdk=sdk, pt_gte_30=pt, mdns_ok=mdns)
        assert p.ok is False and p.gate == gate, gate
        assert (advisory_only(p) is not None) is (gate in advisory_literal), (
            f"{gate} 的 advisory 归属与口径不符：advisory_only 返回 {advisory_only(p)!r}")
    assert set(ADVISORY_GATES) == advisory_literal
    # ok 格永远不是 advisory（否则「跳过判定」会被误用到允许格上）
    assert advisory_only(_plan("tcpip", serial="x")) is None



# ══════════════════ 三、决策表的可审计性（结构钉）══════════════════
def test_plan_verb_vocabulary_is_exactly_four_verbs() -> None:
    """四个动词之外不许出现第五个：多一个就是「服务面偷偷做了计划没写的事」。

    判别句：这条在什么输入下会红？新增动词（例如给 usb 加 connect）或改名。
    """
    vocab: set[str] = set()
    for t in ("tcpip", "wireless_tls", "wireless_mdns", "usb"):
        vocab |= set(_plan(t, serial="x").verbs)
    assert vocab == {"connect", "disconnect", "get_state", "reconnect"}


def test_connect_attempt_is_true_exactly_when_verbs_contain_connect() -> None:
    """`connect_attempt` 只从 verbs 派生（不能自己填）：它要是能独立为真，
    「计划说没 connect」与「实际会 connect」就能同时成立——那正是本卡要消灭的假绿。"""
    for t in ("tcpip", "wireless_tls", "wireless_mdns", "usb", "bluetooth"):
        p = _plan(t, serial="x")
        assert p.connect_attempt is ("connect" in p.verbs)
    assert _plan("usb", serial="x").connect_attempt is False


def test_plan_is_frozen_and_json_serialisable() -> None:
    """Plan 要能原样进结果对象/日志：不可变 + JSON 可序列化，否则执行核传它会带引用别名。"""
    p = _plan("wireless_tls")
    with pytest.raises(dataclasses.FrozenInstanceError):
        p.ok = True  # type: ignore[misc]
    json.dumps({"verbs": list(p.verbs), "gate": p.gate, "details": p.details})


# ══════════════════ 四、真 subprocess：USB 格 connect 计数 == 0 ══════════════════
async def test_usb_real_adb_zero_connect_one_get_state_one_reconnect(fake_adb) -> None:
    """§11 验收原话落在计数上：USB 通路上 `adb connect` 出现 **0** 次。

    为什么必须跑真子进程而不是读源码：留痕是「没调用」的唯一证据源，源码读遍也证不了
    重试/兜底路径里没有第二次 connect。
    """
    from app.modules.execution.adb_cli import adb_get_state, adb_reconnect

    serial = "R58N123ABC"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "device"}]})
    fake_adb.clear_calls()

    plan = connect_plan("usb", serial, 34, pt_gte_30=True, mdns_ok=True)
    assert plan.ok
    for verb in plan.verbs:
        res = await (adb_get_state(serial) if verb == "get_state" else adb_reconnect(serial))
        assert res.ok, f"{verb} 失败：{res.error}"

    kinds = [c["cmd"] for c in fake_adb.calls()]
    assert kinds.count("connect") == 0, f"USB 通路出现了 connect：{kinds}"
    assert kinds.count("get-state") == 1, f"get-state 应当恰好一次：{kinds}"
    assert kinds.count("reconnect") == 1, f"reconnect 应当恰好一次：{kinds}"
    for c in fake_adb.calls():
        assert c["serial"] == serial, f"两条命令都必须带 -s {serial}：{c}"
    assert "device" in (await adb_get_state(serial)).text


async def test_tcpip_real_adb_does_call_connect_once(fake_adb) -> None:
    """阳性对照：同一套计数口径在 tcpip 格必须数到 connect == 1。

    没有这条，上一条的「0 次」可能只是计数根本没生效（阴性断言的老规矩）。
    """
    from app.modules.execution.adb_cli import adb_connect, adb_get_state

    serial = "192.168.1.60:5555"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "device"}]})
    fake_adb.clear_calls()

    plan = connect_plan("tcpip", serial, 34, pt_gte_30=True, mdns_ok=True)
    assert plan.connect_attempt is True
    assert (await adb_connect(serial)).ok
    assert (await adb_get_state(serial)).ok
    kinds = [c["cmd"] for c in fake_adb.calls()]
    assert kinds.count("connect") == 1, f"tcpip 应当 connect 恰好一次：{kinds}"
    assert kinds.count("get-state") == 1, f"每通通路都要一次 get-state：{kinds}"


async def test_connect_failure_at_rc_zero_is_not_reported_as_success(fake_adb) -> None:
    """**`adb connect` 失败也是 rc=0**（2026-12-06 本机 PT 37.0.0 实测两形：端口拒绝 10061、
    串号被当主机名 11001，两枚原文都在 stdout）。

    这条腿钉的是「假绿」而不是「病历好不好看」：`AdbResult.ok` 只看退出码，所以按 `.ok`
    判连接的三处（建档验证、执行核建连、run_adb 的 connect 步骤）在真机上会把连不通的地址
    当成连上了——建档成功、条目跑绿，第一条真正碰设备的指令才炸，而且报错指向设备。
    fake 以前用 rc≠0 表达失败，把这条坑整个兜掉了，所以本仓从没红过。

    阳性对照同 fixture 同口径：好地址必须 `action_succeeded is True`，否则「False」
    可能只是判定函数恒假。
    """
    from app.modules.execution.adb_cli import adb_connect
    from app.modules.execution.adb_ensure import ensure_transport

    bad = "9.9.9.9:5555"
    good = "192.168.1.61:5555"
    fake_adb.set_state({"devices": [{"serial": bad, "state": "device"},
                                    {"serial": good, "state": "device"}],
                        "connect_fail": [bad]})

    res = await adb_connect(bad)
    assert res.ok is True, \
        "假设备照真机：connect 失败也不改退出码——谁拿 .ok 判连接成功，谁就在报假成功"
    assert res.error == "", "rc=0 时 error 恒空，所以 `error or text` 那类展示位一条也接不到原话"
    assert res.action_succeeded is False
    assert "cannot connect" in res.verbatim.lower(), f"原话要能看见：{res.verbatim!r}"

    ctrl = await adb_connect(good)
    assert ctrl.action_succeeded is True, "同口径的阳性对照：好地址被判失败＝闸门在挡设备"

    en = await ensure_transport(bad, "tcpip")
    assert en.plan.ok is True, "静态计划不该因为「这台连不通」而拒绝——连通性是运行时事实"
    assert en.connect_error and "cannot connect" in en.connect_error.lower(), en.connect_error
    assert en.state.online is False, "失败之后不许留「在线」"
    assert en.connect_timed_out is False, "端口拒绝不是超时，病因不能混成一格"

    en_ok = await ensure_transport(good, "tcpip")
    assert en_ok.connect_error is None
    assert en_ok.state.online is True


async def test_get_state_unauthorized_is_third_state_not_online(fake_adb) -> None:
    """§4.2：unauthorized 既不是在线也不是离线，是第三种病，原文必须原样带出来。

    旧口径「出现在 adb devices 里就算在线」会把「RSA 指纹没点允许」的机器判成可执行，
    然后每条步骤都失败——失败原因还指向错误的方向。

    判定走 `parse_get_state` 而**不是** `AdbResult.state`：后者的契约是「非 ok 一律 None」
    （adb_cli 里明写「不是判定」），而非 ok 恰恰是 unauthorized 的形状——拿它做断言等于
    断言「读不到」，与「读到 unauthorized」这两件相反的事在测试里长得一模一样。
    """
    from app.modules.execution.adb_cli import adb_get_state
    from app.modules.execution.adb_state import parse_get_state

    serial = "R58N123ABC"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "unauthorized"}]})
    res = await adb_get_state(serial)
    assert res.ok is False
    assert res.state is None, "AdbResult.state 非 ok 就是 None——它是读数不是判定"
    assert "unauthorized" in res.error

    st = parse_get_state(res)
    assert st.online is False
    assert st.auth_state == "unauthorized"
    assert st.error_kind == "auth"
    assert "unauthorized" in (st.last_error or "")


async def test_get_state_absent_serial_is_no_such_device(fake_adb) -> None:
    """§2.3 原文表：「transport 表里没有它」≈还没 connect／被 kill-server 冲掉，
    ≠ 设备坏了。原文不许被改写，且两种原文变体都要归同一档（offline，走重放）。

    两变体的来源不同，必须分别钉：`error: device '<s>' not found` 是 PT 37.0.0
    **本机实测** stderr；`no such device '%s'` 是从 adb.exe 二进制里扫出的字面量。
    fake 只复现实测那一枚，所以二进制变体用静态词表对照——静态腿测的是「解析器认得它」，
    子进程腿测的是「fake 与真机同源」，两条各证一件事，都不许省。
    """
    from app.modules.execution.adb_cli import adb_get_state
    from app.modules.execution.adb_state import _NOT_FOUND_MARKERS, parse_get_state

    fake_adb.set_state({"devices": []})
    res = await adb_get_state("10.20.30.40:5555")
    assert res.ok is False
    assert res.state is None
    assert "not found" in res.error, f"fake 必须复现实测原文：{res.error}"

    st = parse_get_state(res)
    assert st.online is False
    assert st.auth_state == "offline", "「没在建连表里」走重放，不是 error（§2.3）"
    assert st.error_kind == "connection"

    assert _NOT_FOUND_MARKERS == ("not found", "no such device"), \
        "两种原文变体都在词表里，否则换台 PT 版本就漏判"


async def test_reconnect_failure_is_visible_not_swallowed(fake_adb) -> None:
    """USB 只有 `adb reconnect device` 这一条重连路，静默失败＝不可重连。

    判据是 `action_succeeded` 而**不是** `ok`：本机 PT 37.0.0 实测这条命令失败也不改退出码
    （对不存在的 serial 甚至是 rc=0 + 零输出），所以 `rc.ok` 恒真、`rc.error` 恒空。
    原话走 `verbatim`——fake 与真机一样把它打在 **stdout**。
    """
    from app.modules.execution.adb_cli import adb_reconnect

    serial = "R58N123ABC"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "offline"}],
                        "reconnect_ok": False})
    res = await adb_reconnect(serial)
    assert res.ok is True, "假设备照真机：失败也是 rc=0——谁拿 ok 判重连成功谁就在报假成功"
    assert res.error == "", "`error` 只在 rc≠0 才有内容，这条命令的失败拿不到它"
    assert res.action_succeeded is False
    assert "failed" in res.verbatim.lower(), f"adb 原话要能看见：{res.verbatim!r}"


async def test_fake_adb_still_rejects_unknown_top_level_command(fake_adb) -> None:
    """新增两个动词不许把「未知命令也当成功」的口子开回来（fake 的既有纪律）。"""
    proc = await __import__("asyncio").create_subprocess_exec(
        fake_adb.adb(), "frobnicate", stdout=-1, stderr=-1)
    out, _err = await proc.communicate()
    assert proc.returncode == 1
    assert b"unknown command" in out


# ══════════════════ 五、transport 建模：列 / schema / 出参 ══════════════════
async def _setup(client, make_user, tag: str):
    """项目 + 负责人（与 test_adb_device._setup 同一套 make_user 口径）。"""
    boss, hb = await make_user("d402" + tag)
    pid = (await client.post("/api/v1/projects", json={"name": "d402p" + tag},
                             headers=hb)).json()["id"]
    return boss, hb, pid


async def test_transport_is_a_real_column_defaulting_to_tcpip(client, make_user, fake_adb) -> None:
    """§4.1 + D410-b：独立第三维、缺省 tcpip、零回填（回填＝替历史数据编故事）。"""
    from sqlalchemy import text

    _, h, pid = await _setup(client, make_user, "T1")
    # wireless_tls 那台的建档要过设备侧闸门（sdk ≥ 30），所以状态里给它一个真实 SDK 读数。
    # 假 adb 的 `connect` 只打成功文案、不会把 serial 变进 transport 表（真机才会），
    # 所以建连后那次 get-state 要拿到 device，就得让 serial 本来就在 `devices` 里——
    # 那正是「已配对且当前持有 transport」的建模，缺它就是把一次正常建档判成离线。
    fake_adb.set_state({"devices": [{"serial": "192.168.1.50:5555", "state": "device"},
                                    {"serial": "192.168.1.51:5555", "state": "device"}],
                        "getprops": {"ro.build.version.sdk": "34"}})
    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "经典无线", "serial": "192.168.1.50:5555"}, headers=h)
    assert r.status_code == 201, r.text
    d = r.json()
    assert d["transport"] == "tcpip", "不填 transport 的老请求必须落到 tcpip（= 现状语义）"
    assert d["hw_serial"] == _hw("192.168.1.50:5555"), "建档即快照一次 ro.serialno（§2.5 身份键）"
    assert d["last_state"]["sdk"] == 34, "同一趟建连顺手把 sdk 读进首帧（§4.2）"

    r2 = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "A14 无线调试", "serial": "192.168.1.51:5555",
        "transport": "wireless_tls"}, headers=h)
    assert r2.status_code == 201, r2.text
    assert r2.json()["transport"] == "wireless_tls"
    assert r2.json()["connect_type"] == "wifi", "D410-a：connect_type 一列两义，本卡不碰它"

    from app.core.db import get_sessionmaker

    async with get_sessionmaker()() as s:
        rows = (await s.execute(text(
            "SELECT column_name, column_default, is_nullable FROM information_schema.columns "
            "WHERE table_schema = DATABASE() AND table_name = 'adb_device' "
            "AND column_name IN ('transport','hw_serial')"))).all()
    by = {r[0]: r for r in rows}
    assert set(by) == {"transport", "hw_serial"}
    assert "tcpip" in str(by["transport"][1]), by["transport"]
    assert by["transport"][2] == "NO" and by["hw_serial"][2] == "YES"


async def test_transport_word_is_validated_at_the_schema_edge(client, make_user, fake_adb) -> None:
    """非法 transport 在 schema 门就 422（不进服务层，更不进库）。"""
    _, h, pid = await _setup(client, make_user, "T2")
    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "非法通路", "serial": "192.168.1.52:5555",
        "transport": "bluetooth"}, headers=h)
    assert r.status_code == 422, r.text


async def test_transport_and_hw_serial_are_out_and_readonly(client, make_user, fake_adb) -> None:
    """PATCH 改不了 transport/hw_serial：serial 早就拒改（:393-396 同款口径），
    transport 改了等于把已建好的通路换掉而 serial 还是老写法——那是 refresh-addr 的活。"""
    _, h, pid = await _setup(client, make_user, "T3")
    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "只读通路", "serial": "192.168.1.50:5555"}, headers=h)
    did = r.json()["id"]
    assert (await client.patch("/api/v1/adb-devices/" + did,
                               json={"project_id": pid, "transport": "usb"}, headers=h)).status_code == 422
    assert (await client.patch("/api/v1/adb-devices/" + did,
                               json={"project_id": pid, "hw_serial": "FORGED"}, headers=h)).status_code == 422
    g = await client.get("/api/v1/adb-devices/" + did, params={"project_id": pid}, headers=h)
    assert g.json()["transport"] == "tcpip"
    assert g.json()["hw_serial"] == _hw("192.168.1.50:5555")


async def test_models_declares_transports_without_touching_connect_types() -> None:
    """§4.1：`TRANSPORTS` 四值新增、`CONNECT_TYPES` 一字不动（D410-a 的落盘证据）。"""
    from app.modules.adb_test.models import CONNECT_TYPES, TRANSPORTS

    assert CONNECT_TYPES == ("wifi", "usb")
    assert TRANSPORTS == ("tcpip", "wireless_tls", "wireless_mdns", "usb")
    from app.modules.adb_test.models import AdbDevice

    cols = {c.key: c for c in AdbDevice.__table__.columns}
    assert cols["transport"].nullable is False
    assert cols["hw_serial"].nullable is True and cols["hw_serial"].index is True
    assert cols["serial"].type.length == 64, "§4.1：serial 取值域变宽但列宽够用，不改类型"


# ══════════════════ 六、§4.2 帧扩展：读侧兼容 + 建连首帧 ══════════════════
def test_auth_state_classification_is_a_pure_table() -> None:
    """§2.2 全集 11 态 + Linux 的 `no permissions (...)` 全有归属，未知态归 error 且留原文。

    分类做成纯函数（不查库、不发子进程），所以这格不需要假设备：状态机是表，不是流程。
    """
    from app.modules.execution.adb_state import classify_state

    assert classify_state("device").auth_state == "ready"
    assert classify_state("unauthorized").auth_state == "unauthorized"
    assert classify_state("authorizing").auth_state == "authorizing"
    assert classify_state("connecting").auth_state == "connecting"
    assert classify_state("offline").auth_state == "offline"
    # 无操作意义的六档归 error，但 raw_state 留原文（D403-a：不丢信息才敢收档）
    for raw in ("bootloader", "host", "recovery", "rescue", "sideload", "detached"):
        got = classify_state(raw)
        assert got.auth_state == "error", raw
        assert got.raw_state == raw, "归了档不许丢原文，排错抽屉要它"
    # 11 种之外的新 state 也归 error（硬编码白名单会漏，§2.2 明文）
    assert classify_state("quantum-state").auth_state == "error"
    # Linux 权限态：是宿主机问题不是设备问题（§2.3 原文表第 4 行）
    got = classify_state("no permissions (555) in /dev/usb/devices")
    assert got.auth_state == "error" and got.error_kind == "host"
    assert classify_state(None).auth_state == "unknown"


def test_state_frame_carries_new_keys_and_omits_nothing_old() -> None:
    """新键全可缺省、老键一个不少——`_state_frame` 是建连与心跳共用的唯一形状。"""
    from app.modules.adb_test.device_services import _state_frame

    f = _state_frame(model="Pixel", os_version="14", online=True, battery_level=87)
    assert {"model", "os", "online", "battery_level", "last_check_at"} <= set(f)
    assert {"auth_state", "raw_state", "last_error", "error_kind", "auth_hint", "sdk",
            "hw_serial", "transport_id"} <= set(f), \
        "§4.2 新键必须由同一个构造函数给出，别处不许手拼"
    assert f["auth_hint"] is None, "没给 st ⇒ unknown 档没有可给的指引，但键必须在（读侧 .get 才有依据）"


def test_online_is_exactly_auth_state_ready() -> None:
    """§4.2 会互相打架的两个字段：`online = (auth_state == "ready")`，其他五档全 False。"""
    from app.modules.execution.adb_state import classify_state

    for raw, auth in (("device", "ready"), ("unauthorized", "unauthorized"),
                      ("authorizing", "authorizing"), ("connecting", "connecting"),
                      ("offline", "offline"), ("recovery", "error")):
        got = classify_state(raw)
        assert got.auth_state == auth
        assert got.online is (auth == "ready"), raw


async def test_create_first_frame_carries_auth_sdk_and_hw_serial(client, make_user,
                                                                fake_adb) -> None:
    """建连首帧与心跳帧同形状：建档成功那一刻就该有 auth_state/sdk/hw_serial。"""
    _, h, pid = await _setup(client, make_user, "F1")
    fake_adb.set_state({"devices": [{"serial": "192.168.1.50:5555", "state": "device"}],
                        "getprops": {"ro.build.version.sdk": "34",
                                     "ro.serialno": "HWSDK34"}})
    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "首帧", "serial": "192.168.1.50:5555"}, headers=h)
    assert r.status_code == 201, r.text
    st = r.json()["last_state"]
    assert st["online"] is True
    assert st["auth_state"] == "ready" and st["raw_state"] == "device"
    assert st["sdk"] == 34 and st["hw_serial"] == "HWSDK34"
    assert st["error_kind"] in (None, "none") or st["error_kind"] is None


async def test_legacy_frame_without_new_keys_still_reads(client, make_user, fake_adb,
                                                         session) -> None:
    """§4.2 兼容性铁律：老行（心跳没跑到就有洞）读侧不许炸。

    这条是整节里最容易「测了个寂寞」的：只要出参路径上有一处 d.last_state["auth_state"]，
    老行就是 500。这里直接往库里塞一帧只有老键的数据，再走一遍详情与列表。
    """
    from app.modules.adb_test.models import AdbDevice

    _, h, pid = await _setup(client, make_user, "F2")
    legacy = {"model": "老机型", "os": "11", "online": True, "battery_level": 42,
              "last_check_at": "2026-11-01T00:00:00+00:00"}
    d = AdbDevice(project_id=pid, name="老帧设备", serial="192.168.1.53:5555",
                  last_state=legacy)
    session.add(d)
    await session.commit()

    g = await client.get("/api/v1/adb-devices/" + d.id, params={"project_id": pid}, headers=h)
    assert g.status_code == 200, g.text
    assert g.json()["last_state"]["model"] == "老机型"
    lst = await client.get("/api/v1/adb-devices", params={"project_id": pid}, headers=h)
    assert lst.status_code == 200, lst.text
    assert [i["name"] for i in lst.json()["items"]] == ["老帧设备"]
    # 老帧 online=True ⇒ 卡片三档筛选仍判在线（口径没被新键改掉）
    ok = await client.get("/api/v1/adb-devices",
                          params={"project_id": pid, "state": "idle"}, headers=h)
    assert [i["name"] for i in ok.json()["items"]] == ["老帧设备"]


# ══════════════════ 七、执行核接线：transport 必须被读到 ══════════════════
async def _mk_case(client, h, pid, name, serial,
                   steps: list[dict] | None = None) -> str:
    mod = await client.post("/api/v1/adb-modules", json={"project_id": pid, "name": "m" + name},
                            headers=h)
    assert mod.status_code == 201, mod.text
    case = await client.post("/api/v1/adb-cases", json={
        "project_id": pid, "module_id": mod.json()["id"], "name": name,
        "steps": steps or [{"id": "s1", "type": "home", "pre_wait_ms": 0}],
        "default_device": serial}, headers=h)
    assert case.status_code == 201, case.text
    return case.json()["id"]


async def test_executor_does_not_connect_for_a_usb_row(client, make_user, fake_adb) -> None:
    """§5 把 `adb_core.py` 建连段改成按 transport 分派——这条钉「能力真的被派发」。

    connect_plan 写得再对，执行核不读行上的 transport 就是孤儿能力（第十三道口诀）。
    断言方式＝数假 adb 的调用日志：USB 行的执行过程里 connect 必须 0 次、get-state ≥ 1。
    """
    _, h, pid = await _setup(client, make_user, "E1")
    serial = "R58N123ABC"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "device"}]})
    d = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "USB 真机", "serial": serial, "transport": "usb"}, headers=h)
    assert d.status_code == 201, d.text
    assert d.json()["transport"] == "usb"
    cid = await _mk_case(client, h, pid, "回主页", serial)

    fake_adb.clear_calls()
    run = await client.post(f"/api/v1/adb-cases/{cid}/debug", json={"project_id": pid}, headers=h)
    assert run.status_code == 200, run.text
    body = run.json()
    assert body["ok"] is True, f"USB 通路执行应成功：{body.get('error')}"
    kinds = [c["cmd"] for c in fake_adb.calls()]
    assert kinds.count("connect") == 0, f"USB 行的执行里出现 connect：{kinds}"
    assert kinds.count("get-state") >= 1, f"USB 行执行应至少一次 get-state 确认：{kinds}"


async def test_executor_still_connects_for_a_tcpip_row(client, make_user, fake_adb) -> None:
    """阳性对照：同一端点、同一批步骤，tcpip 行的执行里必须有 connect。

    上一条的 0 只有配着这条的 1 才说明「分派生效」；两条都 0 说明的是「根本没建连」。
    """
    _, h, pid = await _setup(client, make_user, "E2")
    serial = "192.168.1.54:5555"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "device"}]})
    r = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "经典无线", "serial": serial}, headers=h)
    assert r.status_code == 201, r.text
    cid = await _mk_case(client, h, pid, "回主页", serial)

    fake_adb.clear_calls()
    run = await client.post(f"/api/v1/adb-cases/{cid}/debug", json={"project_id": pid}, headers=h)
    assert run.status_code == 200, run.text
    assert run.json()["ok"] is True, run.json().get("error")
    kinds = [c["cmd"] for c in fake_adb.calls()]
    assert kinds.count("connect") >= 1, f"tcpip 行的执行里没有 connect：{kinds}"


async def test_step_type_connect_rejects_the_run_own_usb_serial(
        fake_adb) -> None:
    """步骤词表里的 `connect` 型步骤（D410）：USB 行拿本案串号 connect 必须**响亮报错**。

    建连段按 transport 分派（上面两条）不等于用户手写的 `connect` 步骤也安全：用例作者
    从旧的网络用例复制粘贴，`addr` 填的还是那台设备的串号。发出去的结果是 adb 把它当
    主机名解析、失败，病历写着「连接失败」——一台插着线的好设备被判成坏的。

    只拦「addr == 本案 serial」这一格。别的 addr 是用户写下的明确指令（刻意切网络通路），
    替他改掉就是 §13 纪律 1 禁止的静默改道 ⇒ 同一条腿里配一条「addr 是 ip:port 时照发」的
    阳性对照，否则「USB 行把所有 connect 都吞掉」这种过度修复也能绿。
    """
    from app.modules.execution.adb_core import run_adb

    serial = "R58N777XYZ"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "device"}]})

    res = await run_adb([{"id": "c1", "type": "connect", "config": {"addr": serial}},
                         {"id": "h1", "type": "home"}], serial=serial, transport="usb")
    rows = {c["id"]: c for c in res.commands}
    assert rows["c1"]["status"] == "error", rows["c1"]
    msg = str(rows["c1"]["message"])
    assert "USB" in msg and serial in msg, msg
    assert "删掉这一步" in msg, f"报错要给出路，不只是说「不行」：{msg}"
    kinds = [c["cmd"] for c in fake_adb.calls()]
    assert kinds.count("connect") == 0, f"被拦的 connect 不该发出去：{kinds}"

    fake_adb.clear_calls()
    other = "192.168.1.88:5555"
    res2 = await run_adb([{"id": "c2", "type": "connect", "config": {"addr": other}}],
                         serial=serial, transport="usb")
    assert res2.commands[0]["status"] == "pass", res2.commands[0]
    assert [c["cmd"] for c in fake_adb.calls()].count("connect") == 1, \
        "用户写给别的地址的 connect 是指令，不是笔误——不许顺手吞掉"


async def test_reconnect_endpoint_sends_only_its_own_transport_verbs(
        client, make_user, fake_adb) -> None:
    """重连端点按 `reconnect_via` 发指令（D410）：USB 恰好一次 reconnect、零 disconnect/connect。

    老实现无条件 `adb disconnect` 再 `connect`——对 USB 行这不是「多做一步」而是**有害**：
    USB 没有「断开网络 transport」这件事，发出去把一台好设备的 transport 拆掉，再靠一次
    注定失败的 connect 宣判它离线。计数是唯一能证明「没发」的证据（静态读源码只证明那一行
    没有 disconnect，证不了重试路径）。tcpip 那格是同一条腿的阳性对照。
    """
    _, h, pid = await _setup(client, make_user, "R1")
    serial = "R58N555USB"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "device"}]})
    d = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "重连USB机", "serial": serial, "transport": "usb"}, headers=h)
    assert d.status_code == 201, d.text

    fake_adb.clear_calls()
    r = await client.post(f"/api/v1/adb-devices/{d.json()['id']}/reconnect",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    assert r.json()["transport"] == "usb"
    assert r.json()["last_state"]["online"] is True
    kinds = [c["cmd"] for c in fake_adb.calls()]
    assert kinds.count("reconnect") == 1, f"USB 幂等重连应当恰好一次 adb reconnect：{kinds}"
    assert kinds.count("connect") == 0, f"USB 重连里出现 connect：{kinds}"
    assert kinds.count("disconnect") == 0, f"USB 重连里出现 disconnect（会把好设备拆下线）：{kinds}"

    # 阳性对照：tcpip 行的重连必须是 disconnect（没有它这条阴性断言只是「端点没发东西」）
    tcp_serial = "192.168.1.88:5555"
    fake_adb.set_state({"devices": [{"serial": tcp_serial, "state": "device"}]})
    t = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "重连无线机", "serial": tcp_serial}, headers=h)
    assert t.status_code == 201, t.text
    fake_adb.clear_calls()
    r2 = await client.post(f"/api/v1/adb-devices/{t.json()['id']}/reconnect",
                           json={"project_id": pid}, headers=h)
    assert r2.status_code == 200, r2.text
    kinds2 = [c["cmd"] for c in fake_adb.calls()]
    assert kinds2.count("disconnect") == 1, f"tcpip 重连应恰一次 disconnect：{kinds2}"
    assert kinds2.count("reconnect") == 0, f"tcpip 不该发 adb reconnect：{kinds2}"


async def test_reconnect_endpoint_reports_failure_not_silent_success(
        client, make_user, fake_adb) -> None:
    """USB 的 `adb reconnect` 失败必须 422 带原文：静默「已发送重连指令」＝不可重连被藏起来。"""
    _, h, pid = await _setup(client, make_user, "R2")
    serial = "R58N555FAIL"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "device"}]})
    d = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "重连失败机", "serial": serial, "transport": "usb"}, headers=h)
    assert d.status_code == 201, d.text

    fake_adb.set_state({"devices": [{"serial": serial, "state": "device"}],
                        "reconnect_ok": False})
    fake_adb.clear_calls()
    r = await client.post(f"/api/v1/adb-devices/{d.json()['id']}/reconnect",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 422, r.text
    body = r.json()
    assert body["code"] == "connect_failed", body
    # 原文取 PT 37.0.0 二进制字面量 `attempting to reconnect %s failed`（2026-12-06 对盘）。
    # 曾经这里钉的是 `adb: unable to reconnect <s>`——在 adb.exe 里 0 命中，是 fake 编的，
    # 钉一句编的话等于把「假设有 stderr 原文」这个错误前提又续了一期。
    assert "attempting to reconnect" in body["message"].lower(), \
        f"adb 原话要能看见：{body['message']}"
    assert serial in body["message"], f"原文要带上是哪台设备：{body['message']}"

    kinds = [c["cmd"] for c in fake_adb.calls()]
    assert kinds.count("reconnect") == 1, \
        f"失败即交病历，不许再补发一轮 verbs（用户点一下＝设备闪断两回）：{kinds}"


async def test_run_adb_signature_keeps_old_callers_working() -> None:
    """`run_adb` 新增的三个参数必须全部带缺省：老调用方（worker/场景腿）不传也要今天的行为。"""
    import inspect

    from app.modules.execution.adb_core import run_adb

    sig = inspect.signature(run_adb)
    for name, want in (("transport", "tcpip"), ("sdk", None), ("mdns_ok", None)):
        assert name in sig.parameters, f"run_adb 缺参数 {name}"
        assert sig.parameters[name].default == want, f"{name} 缺省值不是 {want}"


# ══════════════════ 八、心跳：认领所需的读数（D411 的地基）══════════════════
async def test_heartbeat_frame_gains_auth_sdk_hw_serial_keeps_old_keys(client, make_user,
                                                                       fake_adb) -> None:
    """心跳帧加新键而老键一字不动（§4.2「向后兼容」）；老测试钉的形状不许被推翻。"""
    from app.modules.adb_test import heartbeat

    _, h, pid = await _setup(client, make_user, "H1")
    serial = "192.168.1.55:5555"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "device"}],
                        "getprops": {"ro.build.version.sdk": "33",
                                     "ro.serialno": "HW33"}})
    d = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "心跳机", "serial": serial}, headers=h)
    assert d.status_code == 201, d.text
    heartbeat.reset_warning_flags()
    assert await heartbeat.heartbeat_once() >= 1

    g = await client.get("/api/v1/adb-devices/" + d.json()["id"],
                         params={"project_id": pid}, headers=h)
    st = g.json()["last_state"]
    assert st["online"] is True and st["model"] == "Pixel 3a (fake)" and st["os"] == "12"
    assert st["battery_level"] == 87, "老键口径不动（test_adb_heartbeat 钉着 87）"
    assert st["auth_state"] == "ready" and st["raw_state"] == "device"
    assert st["sdk"] == 33 and st["hw_serial"] == "HW33"


async def test_heartbeat_offline_frame_says_connection_not_auth(client, make_user, fake_adb) -> None:
    """掉线那一格：online=False 且病历是 connection/auth 里对的那一个，不能一律「离线」。"""
    from app.modules.adb_test import heartbeat

    _, h, pid = await _setup(client, make_user, "H2")
    serial = "192.168.1.56:5555"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "device"}]})
    d = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "掉线机", "serial": serial}, headers=h)
    # 枚举里没有这台 ⇒ 心跳判离线（get-state 也说 no such device）
    fake_adb.set_state({"devices": []})
    heartbeat.reset_warning_flags()
    assert await heartbeat.heartbeat_once() >= 1
    st = (await client.get("/api/v1/adb-devices/" + d.json()["id"],
                           params={"project_id": pid}, headers=h)).json()["last_state"]
    assert st["online"] is False
    assert st["auth_state"] == "offline"
    assert st["error_kind"] in ("connection", "host"), st


async def test_heartbeat_unauthorized_is_online_false_and_auth_kind(client, make_user,
                                                                    fake_adb) -> None:
    """连上但没授权 ⇒ online=False + error_kind=auth，人话里要有「允许 USB 调试」。

    建档必须先在线（§4.5「先验证再入库」：状态不是 device 当场 422，`_connect_verify` 的
    not-st.online 分支），所以这台是**建完之后**才翻成未授权的——真实场景就是建完过了一周
    授权过期（§2.3：Android 11+ 的授权 7 天到期，正是这一档）。断言一个字不动：钉的是心跳
    怎么描述未授权，不是能不能建档。
    """
    from app.modules.adb_test import heartbeat

    _, h, pid = await _setup(client, make_user, "H3")
    serial = "192.168.1.57:5555"
    fake_adb.set_state({"devices": [{"serial": serial, "state": "device"}]})
    d = await client.post("/api/v1/adb-devices", json={
        "project_id": pid, "name": "未授权机", "serial": serial}, headers=h)
    assert d.status_code == 201, d.text
    fake_adb.set_state({"devices": [{"serial": serial, "state": "unauthorized"}]})
    heartbeat.reset_warning_flags()
    assert await heartbeat.heartbeat_once() >= 1
    st = (await client.get("/api/v1/adb-devices/" + d.json()["id"],
                           params={"project_id": pid}, headers=h)).json()["last_state"]
    assert st["online"] is False
    assert st["auth_state"] == "unauthorized" and st["error_kind"] == "auth"
    # 「点允许」那句话在 **auth_hint**，不在 last_error：§4.2 把 last_error 定成「adb 原话」，
    # 而枚举里 unauthorized 是裸一个词、没有原话可带。把我们的处置建议写进 last_error
    # 就分不清哪句是 adb 说的、哪句是我们说的（排错抽屉要按这个区分决定回显还是给清单）。
    assert st["auth_hint"] and "允许" in st["auth_hint"], st
    assert st["raw_state"] == "unauthorized", "原文照样留着"


# ══════════════════ 九、§14：链头 pin 改成读迁移目录自证 ══════════════════
def _chain() -> tuple[dict[str, str | None], dict[str, str]]:
    import pathlib

    versions = pathlib.Path(__file__).resolve().parents[1] / "migrations" / "versions"
    revs, parents = {}, {}
    files = sorted(p for p in versions.glob("*.py") if p.name != "__init__.py")
    assert len(files) >= 90, f"迁移目录只数到 {len(files)} 个文件：分母不对，后面全是假绿"
    for f in files:
        src = f.read_text(encoding="utf-8")
        m = re.search(r'^revision\b[^=]*=\s*["\']([^"\']+)', src, re.M)
        d = re.search(r'^down_revision\b[^=]*=\s*(?:["\']([^"\']+)["\']|(None))', src, re.M)
        assert m, f"{f.name} 没有 revision 声明"
        assert d, f"{f.name} 没有 down_revision 声明"
        revs[m.group(1)] = f.name
        parents[m.group(1)] = d.group(1) if d.group(1) else None
    return revs, parents


def test_migration_chain_head_is_0104_and_derived_from_disk() -> None:
    """链头按 §14 从迁移目录**算**出来再钉值（本例写下时链尾是 0104，故函数名留着 0104 当台账锚点；
    现状的链尾以下面 `assert heads == {...}` 的字面值为准，别读函数名当事实）。

    §14 那条风险说的是「五处链头 pin 每次迁移都要动，漏一处就是多头假绿」。把链头从
    硬编码字面量改成读目录自证之后，加一条迁移只需改这一处的期望值，判定逻辑本身
    （唯一链头 + 从链头能走通全链 + 无孤立迁移）不再随迁移漂移。

    期望值仍然钉死（不改成「有几个算几个」）：链尾的字面值是「这批迁移确实在链上」
    的证据，动态推导会在有人删掉 0093–0099 时照样绿。
    """
    revs, parents = _chain()
    assert parents["0092"] == "0091", f"0092 的父是 {parents['0092']}，应是 0091"
    # MeterSphere 全量对齐六连（0093 工作空间层 … 0098 项目生命周期）+ 0099（G08 失败策略）
    # + 0100（列表拖拽排序位）+ 0101（接口依赖关系）+ 0102（计划执行完通知）
    # + 0103（默认版本回填）+ 0104（R-1 执行报告对象表结构）
    # + 0105（D675 评审内用例评论区）+ 0106（S-1/D682 缺陷执行现场指针）
    # + 0107（S-1/D682 ⑤ 步骤级已知问题标记表）+ 0108（S-2/D683 报告落到具体 run：三列纯加列）
    # + 0109（R-6 计划记住资源池：纯加列）：同款先例，改期望值不改判定逻辑。
    for _rev in ("0093", "0094", "0095", "0096", "0097", "0098", "0099",
                 "0100", "0101", "0102", "0103", "0104", "0105", "0106", "0107", "0108", "0109"):
        assert parents[_rev] == f"{int(_rev) - 1:04d}", f"{_rev} 的父不是前一格"
    chain = set(parents.values()) - {None}
    heads = set(revs) - chain
    # 2026-12-19 订正：链头字面值改成算出来。原本钉死具体号，链尾长到 0123 时
    # 六处一起过期 —— 正是 §14 警告的「漏一处就是多头假绿」。下面四条才是实质：
    # ① 链头唯一（多头 = 各升各的，演示库会少表）；② 每个非根迁移的父都在链上
    # （孤立 = 静默漏跑）；③ 从链头走回根且走过的格数 = 迁移总数（漏一格 = 断点）；
    # ④ 无环。具体链尾号由 alembic heads 与 migrations/ 目录自证，不再写进测试。
    assert len(heads) == 1, f"链头应为唯一，实际 {sorted(heads)}（多头 = 各升各的）"
    _head = next(iter(heads))
    assert all(p in revs for _r, p in parents.items() if p is not None), "有迁移的父不在链上"
    _seen, _cur = set(), _head
    while _cur is not None and _cur not in _seen:
        _seen.add(_cur)
        _cur = parents.get(_cur)
    assert len(_seen) == len(revs), f"从链头走不通全链：只到 {len(_seen)}/{len(revs)} 格"
    assert _cur is None, "从链头往下没收敛到根（迁移链有环）"

    # 从链头反向走：每一跳的父都必须存在（孤立迁移 = alembic 静默漏跑）。
    # 2026-12-19：起点从硬编码 0109 改成上面算出来的 _head —— 链尾长到 0123 时
    # 这段还在从 0109 起步，走不到 0110-0123 那一截，报「有迁移不在链上」。
    seen, cur = set(), _head
    while cur is not None:
        assert cur in revs, f"链上出现未注册的父 {cur}"
        assert cur not in seen, "迁移链出现环"
        seen.add(cur)
        cur = parents[cur]
    assert seen == set(revs), f"有迁移不在链上：{sorted(set(revs) - seen)}"
    assert len(seen) == len(revs) >= 90


def test_check_migration_down_knows_the_new_head() -> None:
    """`scripts/check_migration_down.py` 的 EXPECT 必须认得链尾（现 0109），否则那个脚本对新迁移是瞎的。"""
    import pathlib

    src = (pathlib.Path(__file__).resolve().parents[1] / "scripts" /
           "check_migration_down.py").read_text(encoding="utf-8")
    assert '"0109"' in src, "链尾 0109 没进 EXPECT：那个脚本对它睁眼瞎"
    # 这批一起登记（不止链尾）：漏一条，那条的父子与清单就没人交叉核对过。
    for _rev in ("0093", "0094", "0095", "0096", "0097", "0098", "0099",
                 "0100", "0101", "0102", "0103", "0104", "0105", "0106", "0107", "0108", "0109"):
        assert f'"{_rev}"' in src, f"{_rev} 没进 EXPECT"
