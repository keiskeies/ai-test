"""D401/D409-b 的 argv 形状门：新动词与端点前缀都从假 adb 的调用留痕里读。

为什么测 argv 而不是测返回值：这几条动词的语义**就在参数上**——全局选项 `-H/-P` 必须在
子命令之前（真 adb 放到后面直接 `adb: unknown command`，实测过），`mdns` 是两段而不是一个
`discover` 动词（`adb discover -s` 是中文博客讹传，源码与文档都不存在）。返回值对这些一无所知。

证据源是 fake 的调用留痕（`FakeDeviceManager.calls()`），不是真 adb server：门禁不许依赖
本机有没有起 server、是不是被 IDE 抢了端口。

三条反直觉的口径：
- **未配置端点时一个参数都不发**。断言的是"argv 里没有 -H/-P"，不是"等于默认值"——
  发默认值会短路 adb 自己的解析链（运维的 `ADB_SERVER_SOCKET` 静默失效，比报错更难查）。
- **阳性对照同命名空间**：每条"没有 -P"的阴性都配一条"同一份代码路径上有 -P"的阳性，
  否则测试可能只是什么都没测（本仓反复栽过的假绿形状）。
- **fake 不认识的动词必须报错**，测试不许把"fake 没实现"读成"产品没调用"。
"""
from __future__ import annotations

import os

import pytest

from app.core.config import get_settings

# 一份可预期的 platform-tools 版本（37.0.0 是本机真实取证的值，见计划 §2.8）。
_VERSION_STATE = {"client": "1.0.41", "platform_tools": "37.0.0-14910828"}


@pytest.fixture()
def fake_adb(request):
    """假 adb + 状态文件 + 调用留痕白板；`adb_path` 指过去，settings 用完还原。

    还原是必须的：`get_settings()` 是 lru_cache 的单例，改了 adb_server_port 不还原，
    下一个用例（乃至 test_adb_device.py 的整套）会带着这枚端口跑，而它恰好没有
    "argv 该不该带 -P"的断言——一个用例污染全仓，且症状是别人的测试变绿/变红。
    """
    from scripts.fake_device import FakeDeviceManager

    mgr = FakeDeviceManager()
    mgr.with_device(serial="192.168.1.50:5555")
    s = get_settings()
    old_path, old_host, old_port = s.adb_path, s.adb_server_host, s.adb_server_port
    s.adb_path = str(mgr.adb())
    os.environ["FAKE_ADB_STATE"] = str(mgr.state_path)
    # 参数化：`@pytest.mark.parametrize` 用 indirect 传想要的 mdns 形状；默认给可用的一台。
    mdns = getattr(request, "param", {"check_ok": True, "services": []})
    mgr.set_state({"version": _VERSION_STATE, "mdns": mdns})
    mgr.clear_calls()
    try:
        yield mgr
    finally:
        s.adb_path, s.adb_server_host, s.adb_server_port = old_path, old_host, old_port


def _cmds(mgr) -> list[str]:
    return [c["cmd"] for c in mgr.calls()]


# ── 三个新动词的 argv 形状 ──────────────────────────────────────────────

async def test_version_is_global_no_serial(fake_adb) -> None:
    """`adb version` 不带 -s：版本问的是**这台机器的 adb**，与哪台设备无关。

    带 -s 会怎样？真 adb 允许 `-s X version`，但那问的是 transport 语境下的版本，
    且设备不在线时行为不同——自检页在"一台设备都没连"时必须能出版本。
    """
    from app.modules.execution.adb_cli import adb_version

    res = await adb_version()
    assert res.ok, res.error
    calls = fake_adb.calls()
    assert len(calls) == 1, calls
    assert calls[0]["cmd"] == "version"
    assert calls[0]["serial"] is None, "version 不许带 -s"
    assert "-s" not in calls[0]["argv"]


async def test_mdns_check_and_services_are_two_words(fake_adb) -> None:
    """`mdns` 后面必须紧跟 check/services：fake 对未知子命令 rc=1，形状错就红。

    这条同时钉住「不许出现 discover 这个动词」——计划 §2.9 明确 `adb discover -s` 不存在，
    写进代码就是一条永远报错的通路。
    """
    from app.modules.execution.adb_cli import adb_mdns_check, adb_mdns_services

    assert (await adb_mdns_check()).ok
    services = await adb_mdns_services()
    assert services.ok, services.error
    argvs = [c["argv"] for c in fake_adb.calls()]
    assert argvs == [["mdns", "check"], ["mdns", "services"]], argvs
    assert "discover" not in " ".join(" ".join(a) for a in argvs)


async def test_mdns_check_unavailable_is_not_raised(fake_adb) -> None:
    """探活不通 → ok=False 而不是抛：自检页的第一职责是把坏情况说清楚。"""
    from app.modules.execution.adb_cli import adb_mdns_check

    fake_adb.set_state({"version": _VERSION_STATE, "mdns": {"check_ok": False}})
    res = await adb_mdns_check()
    assert res.ok is False
    assert res.rc == 1


async def test_mdns_services_lists_instances(fake_adb) -> None:
    """清单原文里有实例名：D409-a 要把 dns-sd 实例名当 serial 存，原文丢了就无从取。"""
    from app.modules.execution.adb_cli import adb_mdns_services

    fake_adb.set_state({"version": _VERSION_STATE, "mdns": {
        "check_ok": True,
        "services": [{"instance": "Pixel-7", "host": "192.168.1.23", "port": 42611}]}})
    text = (await adb_mdns_services()).text
    assert "Pixel-7" in text
    assert "192.168.1.23" in text


# ── D413：`adb pair` 的形状与「不许按回显判成败」────────────────────────


async def test_pair_is_positional_without_serial(fake_adb) -> None:
    """`adb pair <addr> <code>` 是位置参数、**没有 `-s`**，且它是全局动词（带 `-H/-P` 前缀）。

    为什么这条值得单独立腿：`-s` 在这一刻根本没有对象可指——配对发生在设备进入 adb 清单
    **之前**（§2.1），写成 `-s X pair …` 真 adb 会先去找那台不存在的 transport。这个错误
    在返回值上表现为"配对失败"，与本卡要处理的真失败混在一起，只有 argv 能分开。
    """
    from app.modules.execution import adb_cli
    from app.modules.execution.adb_cli import adb_pair

    fake_adb.set_state({"version": _VERSION_STATE, "mdns": {"check_ok": True},
                        "pair": {"ok": True}})
    res = await adb_pair("192.168.1.55:37123", "246813")
    assert res.ok, res.error
    calls = fake_adb.calls()
    assert len(calls) == 1, calls
    assert calls[0]["argv"] == ["pair", "192.168.1.55:37123", "246813"], calls[0]["argv"]
    assert calls[0]["serial"] is None, "pair 不许带 -s"
    # 超时那一格：配对要人在手机上点确认，比一条 getprop 慢两个数量级，但也不是 install
    # 那种长任务（§13 第 2 条待验的是 TLS 握手，不是安装）——钉住常数，改的人是在改口径。
    assert adb_cli._PAIR_TIMEOUT_S == 30


async def test_pair_default_is_fail_and_rc_is_the_only_verdict(fake_adb) -> None:
    """忘配 `pair` 状态 ⇒ 失败（保守缺省），且成功句的字面量**不进入**产品判定。

    这条是 `adb_pair` docstring 那条纪律（"不许按回显文本判成败"）的可执行证明：
    假 adb 这里刻意把成功句配成一句极像失败的原文，若实现去 match `Successfully paired`，
    这条会红。理由记在 `adb_pair`：真机成功句后半段未取证，同族另一句
    `Successfully paired but server returned unknown response=` 极性都判不出来。
    """
    from app.modules.execution.adb_cli import adb_pair

    s = {"version": _VERSION_STATE, "mdns": {"check_ok": True}}
    fake_adb.set_state({**s, "pair": {"ok": True,
                                      "ok_text": "error: looks-like-failure but rc==0"}})
    res = await adb_pair("192.168.1.55:37123", "246813")
    assert res.ok is True, "判定只看 rc：成功句长什么样都不许翻案"
    assert "error" in res.text

    # 反方向：默认态（没配 pair）必须是失败，否则"忘了配"就等於"配对成功"＝假绿。
    fake_adb.set_state(s)
    nope = await adb_pair("192.168.1.55:37123", "246813")
    assert nope.ok is False
    assert nope.rc == 1


async def test_pair_empty_code_is_adb_side_rejection(fake_adb) -> None:
    """空码：fake 照 PT 37.0.0 实测回 protocol fault + rc 1，产品侧只会看到 rc!=0。

    这条不是给 fake 写的回归，而是钉住「形状错时 adb 的原话我们拿得到、且不会误判成成功」：
    排错抽屉要展示原文（§9 规则 2）。真实产品链路里六位码由 schema 正则先拦（test_d413
    的形状门），走到这里的空码只剩内部直调——所以本腿只需证明 adb 层不吞原话、不谎报 ok。
    """
    from app.modules.execution.adb_cli import adb_pair

    fake_adb.set_state({"version": _VERSION_STATE, "mdns": {"check_ok": True},
                        "pair": {"ok": True}})
    empty = await adb_pair("192.168.1.55:37123", "")
    assert empty.ok is False
    assert "protocol fault" in empty.error, empty.error
    # 状态键说 ok 也翻不了案：adb 在解析阶段就拒了，设备侧根本没发生任何事


# ── D409-b：端点前缀进每一条 argv ───────────────────────────────────────

async def test_endpoint_prefix_on_every_verb(fake_adb) -> None:
    """配了专属端口后，**每个**动词的 argv 都带同一枚 `-H/-P`（含带 -s 与不带 -s 两类）。

    分母是这里逐个调过的动词：顶层的 version/mdns/devices/connect/disconnect 与带 -s 的
    getprop/shell。少一条就是"配了专属 server，但这句话打到 IDE 那台 server 上"——
    正是本卡要消除的互踢假象。
    """
    from app.modules.execution.adb_cli import (
        adb_connect,
        adb_devices,
        adb_disconnect,
        adb_getprop,
        adb_mdns_check,
        adb_shell,
        adb_version,
    )

    s = get_settings()
    s.adb_server_host = "127.0.0.1"
    s.adb_server_port = 5038
    await adb_version()
    await adb_devices()
    await adb_mdns_check()
    await adb_connect("192.168.1.50:5555")
    await adb_disconnect("192.168.1.50:5555")
    await adb_getprop("192.168.1.50:5555", "ro.serialno")
    await adb_shell("192.168.1.50:5555", ["getprop", "ro.serialno"])

    calls = fake_adb.calls()
    assert len(calls) == 7, calls
    for c in calls:
        argv = c["argv"]
        assert argv[:4] == ["-H", "127.0.0.1", "-P", "5038"], f"{c['cmd']} 漏了端点前缀：{argv}"
        # 全局选项必须在子命令之前：fake 消费不了后置的 -P，位置错会直接 unknown command。
        assert c["server"] == {"host": "127.0.0.1", "port": "5038"}, c
    # 带 -s 的那几条：端点在前、serial 在后，顺序不能反（真 adb 只认这个次序）。
    gp = next(c for c in calls if c["cmd"] == "getprop")
    assert gp["argv"][:6] == ["-H", "127.0.0.1", "-P", "5038", "-s", "192.168.1.50:5555"], gp["argv"]


async def test_no_endpoint_args_when_unset(fake_adb) -> None:
    """未配置 → argv 里一个端点参数都没有。

    判别句：**这条在什么输入下会红？** 如果实现"顺手"把默认值 `127.0.0.1:5037` 也发出去，
    这条立刻红——那正是我们要拦的短路（发出来的参数会盖掉 `ADB_SERVER_SOCKET`）。
    与上一条同命名空间互为阴阳：上一条证明留痕能看见 -P，这一条才敢断言"看不见"。
    """
    from app.modules.execution.adb_cli import adb_devices, adb_version

    s = get_settings()
    assert s.adb_server_host == "" and s.adb_server_port == 0, "夹具没把配置留在未配置态"
    await adb_version()
    await adb_devices()
    for c in fake_adb.calls():
        assert "-P" not in c["argv"] and "-H" not in c["argv"], c["argv"]
        assert c["server"] is None, c


async def test_host_only_config_gets_default_port(fake_adb) -> None:
    """只配 host 不配端口 → 端口补 adb 自己的默认 5037（"只换主机、不改端口"是合法配法）。

    反过来说：host 配了端口留 0 时**不能**把 0 发出去——真 adb 直接拒
    （`must be a positive number less than 65535: got "0"`，本机实测）。
    """
    from app.modules.execution.adb_cli import adb_devices

    s = get_settings()
    s.adb_server_host = "192.168.1.77"
    s.adb_server_port = 0
    await adb_devices()
    c = fake_adb.calls()[0]
    assert c["argv"][:4] == ["-H", "192.168.1.77", "-P", "5037"], c["argv"]


def test_flags_helper_three_shapes() -> None:
    """纯函数面：未配置 / 只配 host / 只配 port 三种形状的返回值。

    与上面的 subprocess 门重复吗？不重复——这里能测到"越界端口响亮报错"，
    那种配置根本发不出子进程，argv 门测不到它。
    """
    from app.modules.execution.adb_path import (
        adb_server_endpoint,
        adb_server_endpoint_display,
        adb_server_flags,
    )

    s = get_settings()
    old_host, old_port = s.adb_server_host, s.adb_server_port
    try:
        s.adb_server_host, s.adb_server_port = "", 0
        assert adb_server_endpoint() is None
        assert adb_server_flags() == []
        # 未配置的展示串不许谎称 127.0.0.1:5037（那是"我们决定了端点"，与实际不符）。
        assert "127.0.0.1" not in adb_server_endpoint_display()
        assert "5037" not in adb_server_endpoint_display()

        s.adb_server_host, s.adb_server_port = "", 5038
        assert adb_server_endpoint() == ("127.0.0.1", 5038)
        assert adb_server_flags() == ["-H", "127.0.0.1", "-P", "5038"]
        assert adb_server_endpoint_display() == "127.0.0.1:5038"

        s.adb_server_host, s.adb_server_port = "", 70000
        with pytest.raises(RuntimeError, match="TP_ADB_SERVER_PORT"):
            adb_server_flags()
    finally:
        s.adb_server_host, s.adb_server_port = old_host, old_port
