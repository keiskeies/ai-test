"""D411 推送流消费面（`adb_cli.TrackStream`）的门（计划 §6 步骤 1、§11 批次 B 验收）。

为什么不并进 `test_d403_device_state.py`：那边钉的是**解析器**（给定字节给什么结论），
这边钉的是**消费侧**（给定一条活着的流什么时候返回、返回什么）。两层的假绿形状不同——
解析器错在"全仓一起错而且安静"，消费侧错在**只有真并发/真时序才暴露**（等待窗口、
EOF 与超时的分家、进程树杀不干净），所以必须各立一文件、各一套形状。

四条反直觉口径（都是 2026-12-06 用真 adb PT 37.0.0 逐帧量出来的，见 adb_cli.TrackSnapshot 正文）：

① **这条流变化驱动、没有 keepalive**：0 设备的空闲 server 在 6s/16s 两个窗口里除 attach
   那枚裸 `0000` 外**零帧**。所以"这一轮没新帧"是正常，**不许**判流死；`timeout` 只在
   还没有任何读数时才是等待窗口。
② **开场恒为一枚裸 `0000`（server 的初始快照，恒空）**：插着 1 台设备时也是先 `0000`、
   约 91ms 后清单才作为**第一次变化**推来；0 台设备时整场只有这一枚。所以消费侧既不许
   "扔掉第一帧"（那样"没插设备"与"流没建立"字节相同），也不许把开场帧当清单真相
   （那样插着设备时第一份可读数是"0 台"）。
③ **`devices -l` 的 stdout 不是分帧格式**：只有 `track-devices` 用长度前缀。
④ **`@__exit__` 是夹具构造，不是 adb 会发的内容**（adb.exe 里 `__exit__` 0 命中）；
   真机流断＝EOF/进程退。

夹具与真机的字节保真由 `test_fake_frames_byte_match_real_capture` 钉住：假设备发的字节
与真机取证逐字节相同，"打假设备绿"才有资格推"打真机也绿"。
"""
from __future__ import annotations

import ast
import asyncio
import os
import sys
from pathlib import Path

import pytest

from app.core.config import get_settings
from app.modules.execution import adb_cli
from scripts.fake_device import FakeDeviceManager

_BACKEND = Path(__file__).resolve().parents[1]
if str(_BACKEND) not in sys.path:
    sys.path.insert(0, str(_BACKEND))

# 2026-12-06 用真 adb（PT 37.0.0）在**全新私有 server**（`-P 5039` / `-P 5044`）上逐字节取证，
# 不碰 IDE 的 5037。原文一字不改地当金样本用。
REAL_NARROW_FRAME = b"0016emulator-5580\toffline\r\n"
REAL_DETAILED_FRAME = b"0031emulator-5580          offline transport_id:1362\r\n"

# 一台假设备的通用形状（夹具每 track_interval_s 轮询一次状态文件，变了才推）
_FAST = 0.05


def _mgr(monkeypatch, state: dict) -> FakeDeviceManager:
    m = FakeDeviceManager()
    m.set_state(state)
    monkeypatch.setattr(get_settings(), "adb_path", m.adb())
    os.environ["FAKE_ADB_STATE"] = str(m.state_path)  # .cmd 包装起的子进程要继承
    m.clear_calls()
    return m


def _dev(serial: str, state: str = "device", **extra) -> dict:
    return {"serial": serial, "state": state, **extra}


async def _open(m: FakeDeviceManager, *, detailed: bool = True) -> adb_cli.TrackStream:
    stream = await adb_cli.adb_track_devices(detailed=detailed)
    _TRACKS.append(stream)
    return stream


_TRACKS: list[adb_cli.TrackStream] = []


@pytest.fixture(autouse=True)
async def _cleanup():
    yield
    for s in _TRACKS:
        await s.close()
    _TRACKS.clear()


# ── ② 开场帧：可读，但不是清单真相 ─────────────────────────────────────

async def test_zero_device_is_a_reading_not_a_timeout(monkeypatch) -> None:
    """真机 0 设备整场只有那一枚裸 `0000` ⇒ 必须给读数 `()`，不是 `timed_out`。

    这是本文件最重要的一条：把 0 台设备读成"流没建立"，心跳会把最后一批设备永远标成
    在线（拔光设备后界面还亮着）。它必须**等满**建流窗口才敢定档成 0 台（见下一条），
    但定档之后不许再判 `timed_out`。
    这条腿在"扔掉第一帧"的实现下必红——那个实现曾真实存在过，它把空清单当纯同步帧，
    33 份空快照全被丢掉、最后报 timed_out。
    """
    m = _mgr(monkeypatch, {"track_frames": [[]], "track_interval_s": _FAST})
    stream = await _open(m)
    res = await stream.read_snapshot(timeout=1.5)
    assert res.ok and not res.timed_out and not res.ended, res
    assert res.rows == () and res.snapshots >= 1, res
    # 定档后第二轮走探针宽：把"每次都白等满窗口"钉成可红的断言，而不是靠人眼看日志。
    t0 = asyncio.get_running_loop().time()
    again = await stream.read_snapshot(timeout=5.0)
    waited = asyncio.get_running_loop().time() - t0
    assert again.rows == () and not again.timed_out, again
    assert waited < 1.0, f"空清单已定档，第二轮还在白等 {waited:.2f}s（会把心跳拖死）"


async def test_devices_arrive_after_the_opening_empty_snapshot(monkeypatch) -> None:
    """插着设备时开场也是 `0000`：第一份**交得出去**的读数必须是清单，不是"0 台"。

    真机 2026-12-06 逐毫秒取证：`0000` 在 +16ms，清单在 +91ms（server 自己枚举到设备才
    推）。所以"收到快照就立刻返回"会在建档/首屏给出"0 台"，而且只在机器快的时候出现。
    夹具的派生流现在照这个两帧开场复刻，这条腿才测的是真形状。
    """
    m = _mgr(monkeypatch, {"devices": [_dev("a:5555")], "track_interval_s": _FAST})
    stream = await _open(m)
    res = await stream.read_snapshot(timeout=3.0)
    assert [r.serial for r in res.rows] == ["a:5555"], f"开场空快照被当成清单交了出去：{res}"
    assert res.changed, "空 → 有设备是一次真实变化，心跳据此重算这批设备的健康度"


async def test_fresh_stream_does_not_settle_on_the_opening_frame(monkeypatch) -> None:
    """反向对照：一条只发开场 `0000`、枚举还没跑完的流，**在窗口内**不许提前定档。

    上一条证"最终能拿到清单"，这条证"不会在拿到之前就宣布 0 台"。形状用显式帧：
    只发一份空快照后就永远沉默，窗口 0.6s —— 提前交出去就会在这里红。
    与 `test_zero_device_is_a_reading_not_a_timeout` 合起来才是完整口径：
    **等满窗口 → 认 0 台**，而不是"永远等"或"立刻说没有"。
    """
    m = _mgr(monkeypatch, {"track_frames": [[]], "track_interval_s": 30.0})
    stream = await _open(m)
    res = await stream.read_snapshot(timeout=0.6)
    assert res.rows == () and not res.timed_out, res
    assert res.snapshots == 1, f"窗口内应当只有一枚开场快照：{res}"


async def test_silence_after_attach_is_not_death(monkeypatch) -> None:
    """attach 之后一条 `devices -l` 都没有、也一帧不再发 ⇒ 稳态读**立刻**拿到旧读数。

    真机口径：清单不变就一直沉默（空闲 server 连测 6s/16s 除 attach 帧外 0 帧）。
    若实现"每轮都要读出一帧"，这里会等满 timeout 并报 timed_out——心跳从 15s 拖成 20s
    且天天误报流死。所以断言两件事：**不 timed_out**，而且**几乎不花时间**。
    """
    m = _mgr(monkeypatch, {"devices": [_dev("a:5555")], "track_interval_s": _FAST})
    stream = await _open(m)
    first = await stream.read_snapshot(timeout=3.0)
    assert first.rows and not first.timed_out, first
    t0 = asyncio.get_running_loop().time()
    again = await stream.read_snapshot(timeout=5.0)
    waited = asyncio.get_running_loop().time() - t0
    assert not again.timed_out, again
    assert [r.serial for r in again.rows] == ["a:5555"], again
    assert not again.changed, "同一份清单不该报 changed"
    assert waited < 1.0, f"有读数时不该等下一帧（等了 {waited:.2f}s）"


async def test_stale_is_a_hint_not_a_verdict(monkeypatch) -> None:
    """读数太旧只打 `stale`（提示去交叉核对），**不**改 rows、也**不**判流死。

    为什么单独钉：把 stale 当"设备掉了"是最容易写错的一格——沉默在物理上无法区分
    "server 卡住"与"今天没人动设备"，所以它只能导出"再核一次"，不能导出任何掉线结论。
    """
    m = _mgr(monkeypatch, {"devices": [_dev("a:5555")], "track_interval_s": _FAST})
    stream = await _open(m)
    await stream.read_snapshot(timeout=3.0)
    stream.last_snapshot_at = 0.0  # 假装上一次读数是纪元时刻
    res = await stream.read_snapshot(timeout=1.0, stale_after=0.01)
    assert res.stale and not res.timed_out and not res.ended, res
    assert [r.serial for r in res.rows] == ["a:5555"], "stale 不许清空已有读数"


async def test_note_cross_check_resets_clock_and_baseline(monkeypatch) -> None:
    """交叉核对后必须把新鲜度时钟与比较基准一起拨正。

    漏拨时钟 ⇒ 一次空闲过后 stale 永远为真，每次心跳白跑一条 `devices -l`，
    把兜底变成常态轮询（正撞本卡"稳态 0 次枚举 subprocess"的验收）；
    漏拨基准 ⇒ 核对时已看到的设备会在下一帧被误报成"新出现的设备"。
    """
    m = _mgr(monkeypatch, {"devices": [_dev("a:5555")], "track_interval_s": _FAST})
    stream = await _open(m)
    await stream.read_snapshot(timeout=3.0)
    stream.last_snapshot_at = 0.0
    from app.modules.execution.adb_state import DeviceRow

    stream.note_cross_check((DeviceRow("z:5555", "device", {}),))
    res = await stream.read_snapshot(timeout=1.0, stale_after=5.0)
    assert not res.stale, "核对过就不该还 stale"
    assert [r.serial for r in res.rows] == ["z:5555"], res
    assert not res.changed, "基准没跟上就会把已核对的设备误报成新设备"


async def test_no_reading_yet_is_the_only_timeout(monkeypatch) -> None:
    """只有"建流后一帧都没收到"才是 timed_out（真机对应 server 卡住但进程还活着）。

    夹具形状 `track_frames: []` 在真机上**不存在**（空闲也会发 attach 帧），它专门造这一格。
    """
    m = _mgr(monkeypatch, {"track_frames": [], "track_interval_s": _FAST})
    stream = await _open(m)
    res = await stream.read_snapshot(timeout=0.5)
    assert res.timed_out and not res.ended and res.ok, res
    assert res.rows == () and res.snapshots == 0, res


# ── ② 变化推送与 changed 语义 ──────────────────────────────────────────

async def test_change_is_pushed_without_reopening_stream(monkeypatch) -> None:
    """中途 set_state 改清单 ⇒ 同一一路流把新清单推出来（`changed=True`）。

    这是 D409-c 立身之本：不重开子进程就能看见插拔。断言里带上 calls() 分母——
    读流本身不许再跑 `devices`/`devices -l`，否则"常驻"只是换了个说法。
    """
    m = _mgr(monkeypatch, {"devices": [_dev("192.168.1.50:5555")], "track_interval_s": _FAST})
    stream = await _open(m)
    first = await stream.read_snapshot(timeout=3.0)
    assert [r.serial for r in first.rows] == ["192.168.1.50:5555"], first
    m.set_state({"devices": [_dev("192.168.1.60:5555", "unauthorized")],
                 "track_interval_s": _FAST})
    # 等夹具自己把这一"变化"广播出来（它的轮询周期 = 模拟的"从物理插拔到 adb 开口"的延迟）。
    # 真机上 adb 是事件驱动、毫秒级就发，所以产品侧只付一个探针宽；夹具必须先把帧
    # 放进管道，否则本条测的是"等得够不够久"，不是"同一路流能不能看见变化"。
    await asyncio.sleep(4 * _FAST)
    second = await stream.read_snapshot(timeout=3.0)
    assert second.changed, second
    assert [(r.serial, r.raw_state) for r in second.rows] == [
        ("192.168.1.60:5555", "unauthorized")], second
    verbs = [c.get("cmd") for c in m.calls()]
    assert verbs.count("devices") == 0, f"读流期间白跑了 devices：{verbs}"


async def test_unauthorized_state_survives_the_whole_stream(monkeypatch) -> None:
    """`unauthorized` 一路从字节走到 DeviceRow，中途不许被"洗"成 ready。

    授权态是无线调试链路里最常见的停留态（计划 §2.2/§5），消费侧任何一处把它归并成
    "在线"都会让界面显示一台其实点不动的设备。
    """
    m = _mgr(monkeypatch, {"devices": [_dev("emulator-5580", "unauthorized")],
                           "track_interval_s": _FAST})
    stream = await _open(m)
    res = await stream.read_snapshot(timeout=3.0)
    row = res.rows[0]
    assert row.raw_state == "unauthorized", row
    from app.modules.execution.adb_state import classify_state

    st = classify_state(row.raw_state)
    assert st.auth_state == "unauthorized" and not st.online, st


async def test_disconnect_then_reconnect_still_reports_changed(monkeypatch) -> None:
    """掉线又回来（净结果与基线相同）也必须报 changed：排空时**逐份**比，不只比首末。

    形状刻意先睡够再把两份状态都写进管道，然后**一次** read 把它们一起吞掉——这样
    "中间那帧空清单"必然落在同一次排空里，测的是比较口径而不是时序。真机对应
    设备在一次心跳窗口内抖了一下：只比首末会得到"没变"，于是这批设备的健康度不重算。
    """
    m = _mgr(monkeypatch, {"devices": [_dev("a:5555")], "track_interval_s": _FAST})
    stream = await _open(m)
    first = await stream.read_snapshot(timeout=3.0)
    assert [r.serial for r in first.rows] == ["a:5555"], first
    m.set_state({"devices": [], "track_interval_s": _FAST})
    await asyncio.sleep(4 * _FAST)          # 让夹具确实在两次轮询里各看见一份状态
    m.set_state({"devices": [_dev("a:5555")], "track_interval_s": _FAST})
    await asyncio.sleep(4 * _FAST)
    second = await stream.read_snapshot(timeout=3.0)
    assert [r.serial for r in second.rows] == ["a:5555"], second
    assert second.snapshots >= 2, f"两份快照没落在同一次排空里，本条没测到逐份比较：{second}"
    assert second.changed, "掉线又回来被当成没变，心跳就不会重算这批设备的健康度"


# ── ③ 坏形状：EOF / 错位，两者都不许静默 ────────────────────────────────

async def test_stream_break_reports_ended_and_keeps_last_rows(monkeypatch) -> None:
    """进程自己退了 ⇒ `ended=True`，且已经读到的那份照给（调用方据此重启+补全量枚举）。"""
    m = _mgr(monkeypatch, {"track_interval_s": _FAST,
                           "track_frames": [[_dev("a:5555")], "@__exit__"]})
    stream = await _open(m)
    await stream.read_snapshot(timeout=3.0)
    res = await stream.read_snapshot(timeout=3.0)
    assert res.ended, res
    assert not res.timed_out, "流断与超时是两件事，合并就没法分别重启"
    await asyncio.sleep(0.2)
    assert not stream.alive()


async def test_misframing_is_error_and_drops_buffer(monkeypatch) -> None:
    """坏字节 ⇒ ok=False 且**丢缓冲**；隔一段沉默之后的好帧必须能正常读回来。

    为什么不能只断言"第二轮不再报错"：那种断言测的是夹具会不会再吐一次好帧，而不是产品
    能不能恢复。真正要钉的是两件事——① 错位后缓冲被清空（留着半截歪字节下一轮还是歪＝
    瞬时错位变永久卡死），② 同一路流**恢复**后能正常出读数（否则"重启流"是唯一出路，
    而调用方是按"这一轮不可信"处理的）。

    中间那枚 `@__gap__` 是这条腿成立的前提：消费侧一批字节读完后还会宽等 50ms 攒突发，
    贴着写的好帧会落进**同一轮**读、跟着错位一起被丢掉（那是真行为）。没有 gap，
    第 ② 段断言就只是在等夹具补吐——夹具原先"播完重复最后一帧"正好把这一点洗成绿灯。
    """
    good = (b"0000" + REAL_NARROW_FRAME + b"0000").hex()
    m = _mgr(monkeypatch, {"track_interval_s": _FAST,
                           "track_frames": ["@__raw:7a7a7a7a", "@__gap__",
                                            "@__raw:" + good]})
    stream = await _open(m)
    res = await stream.read_snapshot(timeout=2.0)
    assert not res.ok and res.error, res
    assert "track-devices" in res.error, res.error
    assert stream._buf == b"", f"错位后缓冲没清：{stream._buf!r}"
    again = await stream.read_snapshot(timeout=2.0)
    assert again.ok, f"缓冲清空后同一路流仍读不回好帧：{again}"
    assert [r.serial for r in again.rows] == ["emulator-5580"], again


async def test_bursty_frames_do_not_burn_the_whole_timeout(monkeypatch) -> None:
    """连发（一次插上一排设备）时，定档后**只付一次探针**就交读数。

    形状：夹具先交一枚恒空开场帧（真机必发，见文件头②），再以 10ms 一枚的速度连发 300 份
    同一清单（真机对应插一个带 N 台设备的 hub，server 连发 N 份快照），`timeout` 给 3.0s。
    早先的实现把"缓冲干不干净"当要不要再探针的判据，于是发送方一发得比探针窗（50ms）快
    就永远不干净：每轮探针恰好捞一帧、攒完又空、再探针……白等满整个 timeout
    （夹具"播完重复最后一帧"的版本实测 5.03s）。心跳 15s 会被拖成 20s，
    而且是在设备最多的时候最慢——正好是最不能慢的时候。

    断言不要求"这一轮读到最后一份"：口径是"手里有一份可信读数 + 几乎不花时间"，
    没攒完的字节留在 `_buf` 由下一轮接着用。所以第二段量的是**下一轮也一样快**——
    探针省下来不许变成"把剩下的字节推到下一轮再白等一次"。
    """
    frames: list = [[]] + [[_dev("a:5555")] for _ in range(300)]
    m = _mgr(monkeypatch, {"track_frames": frames, "track_interval_s": 0.01})
    stream = await _open(m)
    loop = asyncio.get_running_loop()
    t0 = loop.time()
    first = await stream.read_snapshot(timeout=3.0)
    waited = loop.time() - t0
    assert [r.serial for r in first.rows] == ["a:5555"], first
    assert first.changed and first.snapshots >= 2, first
    assert not first.timed_out and not first.ended, first
    assert waited < 1.0, f"连发时把 timeout 当等待窗口白等了 {waited:.2f}s（心跳会被拖死）"
    t1 = loop.time()
    second = await stream.read_snapshot(timeout=3.0)
    waited2 = loop.time() - t1
    assert [r.serial for r in second.rows] == ["a:5555"], second
    assert not second.timed_out, second
    assert waited2 < 1.0, f"连发还没吐完，第二轮又白等 {waited2:.2f}s"


# ── ④ 字节保真：假设备必须发真机那批字节 ───────────────────────────────

async def test_fake_frames_byte_match_real_capture(monkeypatch) -> None:
    """阳性对照：假设备吐的字节与真 adb 取证**逐字节相同**。

    没有这条，上面所有"打假设备绿"都不能外推到真机——夹具只要把长度前缀算错一位
    （比如忘了长度含 payload 自己的 `\\r`），全套消费侧的门照样全绿。

    断言的形状也是取证的形状：**先一枚裸 `0000`（开场空快照），随后才是清单帧**。
    夹具若改成"attach 直接发当前清单"，这里会在 `raw[:4]` 就红。
    """
    m = _mgr(monkeypatch, {"devices": [_dev("emulator-5580", "offline")],
                           "track_interval_s": _FAST})
    narrow = await _open(m, detailed=False)
    raw = await narrow._proc.stdout.readexactly(len(REAL_NARROW_FRAME) + 4)
    assert raw[:4] == b"0000", raw          # 开场：恒空的初始快照
    assert raw[4:] == REAL_NARROW_FRAME, raw[4:]
    await narrow.close()

    m2 = _mgr(monkeypatch, {"devices": [_dev("emulator-5580", "offline", transport_id="1362")],
                            "track_interval_s": _FAST})
    wide = await _open(m2, detailed=True)
    raw2 = await wide._proc.stdout.readexactly(len(REAL_DETAILED_FRAME) + 4)
    assert raw2[4:] == REAL_DETAILED_FRAME, raw2[4:]
    await wide.close()


async def test_devices_command_stdout_is_not_framed(monkeypatch) -> None:
    """`devices -l` 的 stdout 仍是人类窄文本表：长度前缀一个字节都没有。

    钉它的理由：一旦有人给 `adb_devices_detailed` 也套上分帧解析（或给 track 流改成
    按 `devices` 的表格解析），两边立刻分叉，症状是"清单永远空"。
    """
    _mgr(monkeypatch, {"devices": [_dev("a:5555", "device", transport_id="7")]})
    res = await adb_cli.adb_devices_detailed()
    assert res.ok, res.verbatim
    text = res.text
    assert "a:5555" in text and "transport_id:7" in text, text
    assert "0016" not in text and "0000" not in text, f"devices 不该是分帧格式：{text!r}"
    from app.modules.execution.adb_state import parse_devices_detailed

    rows = parse_devices_detailed(text)
    assert [r.serial for r in rows] == ["a:5555"], rows


# ── ⑤ 唯一解析点：长度/帧尾判断不许搬回 CLI 层 ──────────────────────────

def test_stream_layer_does_not_reframe() -> None:
    """静态门：`adb_cli` 里不许出现第二套分帧逻辑（长度前缀解析 / 帧尾校验）。

    为什么必须静态：两处手抄切帧时，分叉点在"帧尾那枚 `\\n` 算不算 payload"这种细节上，
    运行时表现是"解析器说这帧合法、CLI 却愿意为它等到超时"——测试全绿而心跳卡死。
    长度上限同理：两侧各一枚常量时，改一侧漏一侧就得到两套"什么算错位"。

    阳性对照在同一文件里：解析器那一侧确实有这些形状（`int(head_text, 16)`、
    `_FRAME_MAX`），所以"扫不到"是因为位置对，而不是因为谓词写死为假。
    """
    src = (_BACKEND / "app" / "modules" / "execution" / "adb_cli.py").read_text(encoding="utf-8")
    tree = ast.parse(src)
    banned_names = {"_FRAME_MAX", "_HEAD_RE"}
    hex_radix_calls: list[int] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.Attribute) and node.attr in banned_names:
            pytest.fail(f"adb_cli 引用了分帧常量 {node.attr}：切帧只许在 adb_state")
        if isinstance(node, ast.Name) and node.id in banned_names:
            pytest.fail(f"adb_cli 定义了分帧常量 {node.id}：切帧只许在 adb_state")
        if (isinstance(node, ast.Call) and isinstance(node.func, ast.Name)
                and node.func.id == "int" and len(node.args) == 2
                and isinstance(node.args[1], ast.Constant) and node.args[1].value == 16):
            hex_radix_calls.append(node.lineno)
    assert not hex_radix_calls, (
        f"adb_cli:{hex_radix_calls} 自己按十六进制解析长度前缀＝第二套分帧逻辑")
    # 谓词没写死为假：解析器那一侧应当命中同样两条，否则说明本门在扫一个空集合
    state_src = (_BACKEND / "app" / "modules" / "execution" / "adb_state.py"
                  ).read_text(encoding="utf-8")
    assert "_FRAME_MAX" in state_src and 'int(head_text, 16)' in state_src, (
        "解析器里找不到被禁的那两个形状 ⇒ 本门的谓词已经过期，扫不出真问题")


async def test_close_kills_the_whole_tree_not_just_the_wrapper(monkeypatch) -> None:
    """`close()` 杀整棵树：Windows 上假 adb 是 `cmd.exe → py.exe → python.exe` 三代。

    2026-12-06 实测：`subprocess.kill()` 只杀那层 `.cmd` 包装，python 子进程变孤儿继续
    占着 stdout 管道——表现是"测试永远等不到 EOF"而不是变红。所以用夹具的
    `live_streams()`（按夹具根归属，与命令行里没有根这件事无关）量三代进程真的都没了：
    起两路 ⇒ 2；close 一路 ⇒ 1；再 close ⇒ 0。**没有 live_streams 这一层，
    "杀了 0 个"与"本来就没起"读起来一模一样**（本卡的夹具曾经就这样静默失灵过：
    旧的过滤器要求同一条命令行同时含夹具根与 `fake_adb.py`，而这两样分处两代进程，
    实测命中 0——一个都没杀却返回 0）。
    """
    m = _mgr(monkeypatch, {"devices": [_dev("a:5555")], "track_interval_s": _FAST})
    assert m.live_streams() == 0, "夹具起点不干净，后面的分母都不可信"
    s1 = await _open(m)
    await s1.read_snapshot(timeout=3.0)
    assert m.live_streams() > 0, "阳性对照：流起来了却数不到进程 ⇒ 归属谓词失灵"
    n_with_one = m.live_streams()
    s2 = await _open(m)
    await s2.read_snapshot(timeout=3.0)
    assert m.live_streams() > n_with_one, "第二路流没被数到 ⇒ 归属只认第一路"
    await s1.close()
    await asyncio.sleep(0.3)
    assert m.live_streams() == n_with_one, "close() 只杀了包装层，子进程还在"
    await s2.close()
    await asyncio.sleep(0.3)
    assert m.live_streams() == 0, m.live_streams()


async def test_kill_streams_positive_control_is_scoped(monkeypatch) -> None:
    """`kill_streams()` 杀得掉、且**只**杀自己夹具根下的进程。

    两个方向都要钉：杀不掉＝孤儿占管道（挂死）；杀太宽＝别的工具/e2e 的假设备被误杀
    （本仓多工具同仓并行，这条是真风险）。所以起两路夹具、只杀其中一路的根，
    另一路必须还活着。

    两路必须各自把 `settings.adb_path` 指向**自己的**包装：只换 `FAKE_ADB_STATE` 而不换
    可执行（第一版就是这么错的），第二个进程的命令行走的是第一个夹具的根，归属计数会把
    它算进 a 头上——于是"只杀 a"看起来杀对了，其实压根没测到隔离。
    """
    a = _mgr(monkeypatch, {"devices": [_dev("a:5555")], "track_interval_s": _FAST})
    b = FakeDeviceManager()
    b.set_state({"devices": [_dev("b:5555")], "track_interval_s": 30.0})
    try:
        sa = await adb_cli.adb_track_devices()
        await sa.read_snapshot(timeout=3.0)
        _TRACKS.append(sa)
        os.environ["FAKE_ADB_STATE"] = str(b.state_path)
        monkeypatch.setattr(get_settings(), "adb_path", b.adb())
        sb = await adb_cli.adb_track_devices()
        await sb.read_snapshot(timeout=3.0)
        _TRACKS.append(sb)
        assert a.live_streams() > 0 and b.live_streams() > 0, "两路都要在计数里"
        b_alive_before = b.live_streams()
        assert a.kill_streams() >= 1, "杀不掉＝孤儿继续占管道，测试会挂死而不是变红"
        assert a.live_streams() == 0, a.live_streams()
        assert b.live_streams() == b_alive_before, "误杀了别的夹具根下的进程"
    finally:
        b.kill_streams()
