"""D411 心跳重写（计划 §6 六步 + 批次 B 验收 `:620`）：推送枚举、认领、二次确认、重放、退避、采样。

对照计划 `:594` 测试矩阵点名的七项，每项一枚可判红的门：

  ① 推送帧驱动状态        稳态一轮 0 个枚举 subprocess（验收原文「现状 91」的反面）
  ② 清单变化那一轮只多 1 次 `devices -l`（不是 0、不是 2、不是下一轮还来）
  ③ 流断 → 重启流 + 补一次全量枚举，且**本轮清单不丢**；沉默**不**算流断（反向对照）
  ④ 认领搬锁              serial 改 + 排队键搬同批（锁键经心跳永远搬不到：占用中不搬）；
                          占用中本轮不搬；新键被占整单作废；
                          身份键读空/歧义/未登记/mDNS 四种不认领
  ⑤ 二次确认才降级        清单缺位但 get-state 说活着 ⇒ 不判离线（反向对照 + 门本身）
  ⑥ 重放 + 退避           失败留 adb 原话；退避**按设备**复位（不是整表清零）
  ⑦ 采样降频计数          读数每 SAMPLE_EVERY_ROUNDS 轮一次；缺的身份键在采样轮补读

与 `tests/test_adb_heartbeat.py` 的分工：那个文件钉**改造前后不许变的三条纪律**（缺 adb /
无设备静默、帧形状、周期任务不外抛）与 beat 周期；本文件钉**新长出来的六步**。
两份都走假设备（`scripts/fake_device`），没有一条腿需要真机或 emulator。
`migrate_keys` 这把工具自身的三条口径在 `tests/test_adb_lock.py`（本文件只观测它的外部效果）。

## 推送流的两条时间账（写反任何一条，下面的腿都会红得跟本腿无关）

**① 派生流为常态，`"@__exit__"` 那格例外用显式脚本。** 派生流每 `track_interval_s` 看一眼
状态文件、**清单变了才发**，且**睡完才读**（`fake_adb.py:391-400`）。显式 `track_frames` 是
一次性脚本（`fake_adb.py:441-470`：按序播完就永远沉默、进程不退），测试中途改状态文件它
不会回头再看——本文件大半的腿是「跑一轮 → 改清单 → 再跑一轮」，所以只能用派生流。
唯一例外是 `test_stream_exit_restarts_and_cross_checks_without_losing_round`：派生流的
`while True: time.sleep(...)`（`fake_adb.py:391`）永不返回，`@__exit__` 在那条分支里**根本
不可达**，要造 EOF 只能给显式脚本。

**② `_INTERVAL_S` 必须明显小于 `_PROBE_S = 0.05`，现在取 `0.005`。** 这条是实测出来的，
不是保守取值。消费侧手里已有稳定读数时，每轮**至多付一次**探针宽的等待
（`adb_cli.py:455-466` 的 `if probed: break`，防「发送方连发把每轮拖满 timeout」）。于是
推送周期大于探针窗时，新帧在探针那 50ms 里还没写出来 ⇒ **本轮读到的是旧清单**，
「改了清单再跑一轮」要跑两轮才见效。症状全是同一形状：`确认只付一次最廉价探活 / assert
0 == 1`、`两台各重放一次 / 实际 []`、降级腿读到 `online is True`。派生流是**睡完才读状态
文件**（`fake_adb.py:391-400`），所以窗口预算是「一个睡眠周期 + 一次状态文件读写」；本机
`time.sleep` 粒度实测：`sleep(0.001)` 中位 1.0ms、`sleep(0.005)` 5.1ms、`sleep(0.01)` 10.2ms、
`sleep(0.05)` 50.3ms ⇒ 5ms 给到 10 倍余量，仍远小于 `_STREAM_READ_WAIT_S = 2.0`，
0 台定档那格照样在 2s 窗口内跑几百个周期。

于是有两条操作口径：

- **不需要 sleep**：每个 round 一开始向流要清单，等待窗是 `_STREAM_READ_WAIT_S`，变化必然在
  这一轮之内被看到。**别为了"保险"加 sleep**——那只会拖慢而买不到任何确定性。
- **一次 round 之间不要做两次 `set_state`**：每份快照都是完整清单（`0000` 收尾），
  消费侧 `_drain` 逐份比较，一个 round 之内「A 上线又消失」会同时得到 `changed=True` 与
  最终清单不含 A——等于在同一格里塞两件事。

`changed` 只在「清单与上一份**不同**」时为真，而认领搬走的 serial 只改 DB、不改假设备的
清单——所以「认领成功之后」的 round 里那份清单其实一直没变（`_last` 由上一轮
`note_cross_check` 建立），那正是下面多条腿用 `n == 1` 区分「变化轮」与「稳态轮」的依据。

## 读回数据库要 `rollback()` **加** `populate_existing`

`heartbeat_once` 用**另一个** session 写并 commit，而本夹具的 `session` 是
`expire_on_commit=False, autoflush=False`（`conftest.py:154-162`）。这里有两道独立的墙，
少一道都是同一形状的红（读到心跳动手**之前**那帧）：

1. **快照**：MySQL REPEATABLE READ 下，测试事务里第一条 SELECT 打开的快照只有
   commit/rollback 才释放 ⇒ 读前 `await session.rollback()`（`tests/test_adb_heartbeat.py:54`）。
2. **身份映射**：`expire_on_commit=False` 让本会话 add+commit 过的那行**永远不过期**，
   而后面的 SELECT 主键命中同一行时 SQLAlchemy 直接返回 identity map 里那个实例、
   **不覆盖已加载的属性** ⇒ rollback 换了快照也没用，读到的还是 `_dev()` 写进去的种子帧。
   本仓产品代码早就为同一个洞写了口径：`app/modules/adb_test/debug_services.py:1007`
   「new_run 建的行还躺在本会话 identity map 里」用的是 `populate_existing=True`，
   `_row()` 照它。**这一条只在"种子帧与心跳帧不同"的腿上暴露**（重放/降级腿拿
   `_online_frame()` 当种子），所以 `tests/test_adb_heartbeat.py` 那八条不种子、全绿，
   不能拿它当"rollback 就够了"的对照。

`expire_all()` 两条都不解决（过期只丢 ORM 身份缓存、不换快照），另外还会造出
`MissingGreenlet`：之后任何一次 ORM 属性访问（`d.id`）都在 greenlet 之外同步补读。
`_row()` 因此 rollback + populate_existing，`_id_of()` 只取主键列、没有属性要刷新，rollback 即可。
"""
from __future__ import annotations

import os

import fakeredis
import pytest
from fakeredis import FakeAsyncRedis

from app.core.config import get_settings

# 派生流的轮询周期（夹具值）：必须**明显小于** `_PROBE_S = 0.05`，理由见模块 docstring ②。
_INTERVAL_S = 0.005
# 「0 台设备」的清单在消费侧要**等满** `_STREAM_READ_WAIT_S` 才定档（`adb_cli.py:470-486`：
# 只有开场那枚恒空快照时，必须把整个等待窗看完才能断定"这不是 server 卡住，是真 0 台"）。
# 所以任何把清单置空起流的夹具，第一 round 一定读到 `timed_out`（ok=True、rows 空），
# 第二 round 起才有一份定档的基准。凡是"第一 round 之后还要看到效果"的腿都得把这格算进去。
_PROBE_ROUNDS = 1
# 上面那条的边界要说准，两头都会踩：
#  - **`devices` 整个键缺失也算"没设备"**：假 adb 的派生分支按 `server.get("devices") or []`
#    开场（`fake_adb.py:381-390`），`_state(hb, [], connect_fail=[…])` 这种整体覆盖顺手把
#    设备清单抹了。于是"第 1 轮建立在线事实"如果发生在 `track_frames` 或空清单之后，
#    那读到的 `online=True` 其实是 `devices -l` 兜底 + 二次确认得来的，**不是**推送流的清单。
#  - **`timed_out` 不是断流**：owner 只在 `ended` / 分帧错位时重建流（`heartbeat.py:262-268`），
#    所以定档那一格不会重启流，也就不会因"新建流 ⇒ needs_full"多付一次枚举。


@pytest.fixture()
def hb(fake_bus):
    """一台可控假设备 + 干净的跨调用状态（流、轮次、退避、warning 旗标、主机读数缓存）。

    `fake_bus` 是 autouse：认领那几条腿要用 adb_lock（Redis），不认领的腿也不能继承
    上一测留下的全局 bus 单例。
    """
    from app.modules.adb_test import heartbeat
    from app.modules.execution import adb_probe
    from scripts.fake_device import FakeDeviceManager

    mgr = FakeDeviceManager()
    s = get_settings()
    s.adb_path = str(mgr.adb())
    # 假 adb 是**子进程**，它自己按 `FAKE_ADB_STATE` 找状态文件（`fake_adb.py:127-131`：
    # 没设就落到 `%TEMP%/tp_fake_adb_state.json`）。不指过来时本夹具写的 devices /
    # connect_fail / track_interval_s 子进程一个都读不到，症状是「枚举 0 次、重放 0 次、
    # 设备一律离线」——全是绿的假象背后的空清单。teardown 必须还原：别的测试文件
    # 依赖默认路径。
    prev_state_env = os.environ.get("FAKE_ADB_STATE")
    os.environ["FAKE_ADB_STATE"] = str(mgr.state_path)
    # 放在 adb_path 之后：派生流的周期靠这个状态文件传（`track_interval_s`），
    # 而流是 owner 在**第一次 read** 时才起的，一定读得到本夹具写的值。
    mgr.set_state({"track_interval_s": _INTERVAL_S})
    heartbeat.reset_warning_flags()
    # 主机闸门读数带 90s TTL 缓存（adb_probe）：上一测探到的 platform-tools / mdns 结论会
    # 串进本测的连接计划——心跳重放 wireless_tls 时那决定「发不发 connect」。
    adb_probe.reset_cache()
    mgr.clear_calls()
    yield mgr
    heartbeat.reset_warning_flags()
    adb_probe.reset_cache()
    if prev_state_env is None:
        os.environ.pop("FAKE_ADB_STATE", None)
    else:
        os.environ["FAKE_ADB_STATE"] = prev_state_env


@pytest.fixture(autouse=True)
def fake_bus():
    """每用例独立 fakeredis server（`init_bus` 是进程内单例，换掉再还）。"""
    from app.core.eventbus import init_bus

    init_bus(client=FakeAsyncRedis(server=fakeredis.FakeServer(), decode_responses=True))
    yield
    init_bus(client=FakeAsyncRedis(server=fakeredis.FakeServer(), decode_responses=True))


async def _dev(session, serial: str, *, name: str, transport: str = "tcpip",
               hw_serial: str | None = None, last_state: dict | None = None):
    from app.modules.adb_test.models import AdbDevice

    d = AdbDevice(project_id="p-d411", name=name, serial=serial, transport=transport,
                  enabled=1, hw_serial=hw_serial, last_state=last_state)
    session.add(d)
    await session.commit()
    return d


def _online_frame(serial: str) -> dict:
    """一帧「上一轮还好好连着」的 last_state（步 3 的 prev_online 前提）。

    键集合与 `device_services._state_frame` 一字对齐：步 5 落帧时缺键会被 `.get()` 兜住，
    但这里少写一个键就会让「非采样轮沿用上一帧」那条腿读到 None，看着像产品丢了读数。
    """
    return {"model": "Pixel 3a (fake)", "os": "12", "online": True, "battery_level": 87,
            "auth_state": "ready", "raw_state": "device", "error_kind": None,
            "last_error": None, "auth_hint": None, "sdk": 33, "hw_serial": None,
            "transport_id": None, "last_check_at": "2026-12-06T00:00:00+00:00"}


def _dev_row(serial: str) -> dict:
    """状态文件里一台在线设备（假设备的 get-state / getprop 都从这份清单派生）。"""
    return {"serial": serial, "state": "device"}


def _state(mgr, devices: list[dict], **extra) -> None:
    """把「当前清单」写进夹具（保留周期与 file_root，其余按 extra 覆盖）。"""
    mgr.set_state(dict({"track_interval_s": _INTERVAL_S, "devices": devices}, **extra))


def _calls(mgr) -> list[dict]:
    return mgr.calls()


def _cmds(mgr, cmd: str) -> list[dict]:
    return [c for c in _calls(mgr) if c.get("cmd") == cmd]


def _enumerations(mgr) -> list[dict]:
    """枚举子进程 = `devices` / `track-devices` 两类（宽窄格式与首建都算）。"""
    return [c for c in _calls(mgr) if c.get("cmd") in ("devices", "track-devices")]


def _long_enums(mgr) -> list[dict]:
    """宽列枚举 = `adb devices -l`（只有它给 product/model/usb/transport_id，§2.2 分工）。"""
    return [c for c in _enumerations(mgr) if c.get("cmd") == "devices"
            and "-l" in (c.get("argv") or [])]


def _replays(mgr, serial: str | None = None) -> list[dict]:
    out = _cmds(mgr, "connect")
    return out if serial is None else [c for c in out
                                       if serial in " ".join(c.get("argv") or [])]


def _shell_reads(mgr, first_arg: str, serial: str, *, argv_contains: str | None = None) -> list[dict]:
    """`adb -s <serial> shell <first_arg> …`：mode=shell 时记录的 cmd 是 shell 后第一个词。

    （`fake_adb.py:738-805` 的全局旗标消费让 `cmd` 是**子命令**而不是 "shell"；
    `tests/test_adb_cli_verbs.py:154` 是同一口径的既有阳性对照。）

    `argv_contains` 把口径收到**单个属性键**上：采样轮一共发三枚 `getprop`（model、release、
    缺时才发的 ro.serialno），只数 `getprop` 分母就把三种动机混成一格。
    """
    out = [c for c in _calls(mgr)
           if c.get("cmd") == first_arg and c.get("serial") == serial]
    if argv_contains is not None:
        out = [c for c in out if argv_contains in " ".join(c.get("argv") or [])]
    return out


async def _row(session, device_id: str):
    from sqlalchemy import select

    from app.modules.adb_test.models import AdbDevice

    # 见模块 docstring：心跳在**另一条连接**上提交，本会话不 rollback 就读不到它写的。
    await session.rollback()
    return (await session.execute(
        select(AdbDevice).where(AdbDevice.id == device_id)
        .execution_options(populate_existing=True))).scalar_one()


def _bus():
    """当前用例的 fakeredis 封装（认领腿要直接看 `queue_key` 里的 token）。

    `occupied()` 无锁时根本不读队列（`adb_lock.py:189-199`），用它断言排队人数会得到恒为 0
    的假绿；`get_bus()` 是 `init_bus` 换掉的那个进程内单例，夹具已经换成本测的 server。
    """
    from app.core.eventbus import get_bus

    return get_bus()


def _cooling(serial: str) -> bool:
    from app.modules.adb_test.heartbeat import _failure_cooling

    return _failure_cooling(serial)


def _clear_backoff(*serials: str) -> None:
    """只清**退避表**、不清流/轮次/旗标。

    「第 1 次失败的退避是 30s」而一次 round 只有零点几秒，所以凡是想连跑两轮重放的腿
    都得越过这堵墙。退避本身由 `test_failed_replay_keeps_adb_words_and_backs_off`
    和 `test_backoff_cap_is_reached_and_monotonic` 专门钉住，这里清它不会让退避失去测试；
    反过来若不清，「第 2 轮不发 connect」测到的是墙钟而不是本轮该测的东西（歧义＝假绿）。
    """
    from app.modules.adb_test import heartbeat as hb_mod

    for s in serials:
        hb_mod._failure_count.pop(s, None)
        hb_mod._cooling_until.pop(s, None)


# ————————————————————— ① 稳态：推送帧驱动，一轮 0 个枚举 subprocess —————————————————————


async def test_steady_state_uses_zero_enumeration_subprocesses(session, hb) -> None:
    """验收口径（`:620`「30 台假设备稳态一轮新起 0 个枚举 subprocess（现状 91）」）。

    数的是**分母**：整轮心跳新起的 `devices` / `track-devices` 子进程数。第一遍建流要付一次
    宽列交叉核对（新流的开场快照与上一路基准无关），第二遍流已建、清单未变 ⇒ 必须 0。

    阳性对照用的是**帧的新旧**，不是单台读数：稳态轮按 §6 步 5 本来就不该发任何 adb 子进程
    （读数在采样轮，`SAMPLE_EVERY_ROUNDS` 把 3 台里 2 轮的读数全省了），所以「这一轮真的
    跑了」只能从它写回的帧上读——`last_check_at` 换了 ⇒ 分类确实执行过，
    「0 子进程」是推送流省出来的，不是整轮被 `return 0` 跳过。
    """
    from app.modules.adb_test import heartbeat

    serial = "192.168.1.60:5555"
    _state(hb, [_dev_row(serial)])
    d = await _dev(session, serial, name="稳态机")

    assert await heartbeat.heartbeat_once() == 1        # 第 1 轮：建流 + 交叉核对
    first = (await _row(session, d.id)).last_state
    hb.clear_calls()
    assert await heartbeat.heartbeat_once() == 1        # 第 2 轮：稳态

    assert _enumerations(hb) == [], "稳态一轮不许起任何枚举子进程：" + str(_enumerations(hb))
    second = (await _row(session, d.id)).last_state
    assert second["last_check_at"] != first["last_check_at"], \
        "帧没更新 ⇒ 这一轮根本没分类设备，那 0 枚举是假绿：" + str(second)
    assert second["online"] is True, "稳态轮判出来的还是在连：" + str(second)


async def test_only_the_changing_round_pays_one_devices_l(session, hb) -> None:
    """清单变化那一轮**只多 1 次** `devices -l`（不是 0、不是 2、不是下一轮还来）。

    钉 §6 步 1 的分工：常态用推送流的窄清单，只有「变了」才付一次宽列枚举。
    三条断言各判一种偷懒的红：每轮都枚举（第 2 段 >0）、变化了不核对（==0）、
    用窄格式 `devices` 冒充交叉核对（`_enumerations` 里出现非 `-l` 的项）。
    """
    from app.modules.adb_test import heartbeat

    a, b = _dev_row("192.168.1.61:5555"), _dev_row("192.168.1.62:5555")
    _state(hb, [a])
    await _dev(session, a["serial"], name="变化机")
    await heartbeat.heartbeat_once()                    # 第 1 轮：建流 + 核对
    hb.clear_calls()

    _state(hb, [a, b])                                  # 清单多了一台 ⇒ 变化
    await _dev(session, b["serial"], name="新来的")
    assert await heartbeat.heartbeat_once() == 2

    longs = _long_enums(hb)
    assert len(longs) == 1, "变化那一轮恰好 1 次 devices -l，实际 " + str(len(longs))
    assert _enumerations(hb) == longs, \
        "变化轮只补宽列，不许再发窄格式 devices/track：" + str(_enumerations(hb))

    hb.clear_calls()
    assert await heartbeat.heartbeat_once() == 2        # 清单没再变 ⇒ 稳态
    assert _enumerations(hb) == [], "没变化就不许再枚举：" + str(_enumerations(hb))


# ————————————————————— ② 流断：重启流 + 补一次全量枚举，本轮清单不丢 —————————————————————


async def test_stream_exit_restarts_and_cross_checks_without_losing_round(session, hb) -> None:
    """假 adb 退进程（EOF）⇒ 重启流 + 补恰好一次全量枚举，且**这一轮照常分类**。

    钉 §6 步 1「流断只能由 EOF/进程退出判定」的另一半：断流是运维事件，不是「设备全掉了」
    的证据。实现若把断流当离线，这台连着设备会拿到一帧 online=False；若只是「本轮跳过」，
    卡片墙停更一拍且没有兜底清单——两种偷懒各被一条断言判红。

    造流断的方式是 `track_frames: [[]]`（脚本里没有内容帧 ⇒ 第一帧都没发就继续沉默）：
    消费侧永远读不到快照，`timeout` 到点报 `timed_out` 并**重建**流，第二路同样卡死 ⇒
    每轮都是「起不来」。这正是 §14 看门狗要的「adb 在但这条流废了」的极端口径：
    整轮改走 `devices -l` 兜底，而不是整轮罢工。
    """
    from app.modules.adb_test import heartbeat
    from app.modules.adb_test.heartbeat import get_stream_owner

    serial = "192.168.1.63:5555"
    _state(hb, [_dev_row(serial)], track_frames=[[]])
    d = await _dev(session, serial, name="废流机", last_state=_online_frame(serial))

    assert await heartbeat.heartbeat_once() == 1

    assert len(_long_enums(hb)) == 1, "流起不来必须用恰好一次全量枚举兜底"
    assert get_stream_owner() is not None
    st = (await _row(session, d.id)).last_state
    assert st["online"] is True, "流废了不等于设备掉了（兜底清单里有它）：" + str(st)
    assert st["auth_state"] == "ready" and st["raw_state"] == "device"


async def test_stream_silence_is_not_reported_as_a_break(session, hb) -> None:
    """反向对照：清单不变 ⇒ 流一路沉默，这**不是**断流（不许重启、不许兜底枚举）。

    上一条只证明「读不到清单 ⇒ 走兜底」，把「沉默」也判成断流的实现同样能过它——
    于是每次空闲心跳都白起一路新流 + 白跑一次全量枚举，把验收「稳态 0 枚举」破成「每轮 2」。
    真机没有 keepalive（§2 实测：空闲 server 连测 16s 除开场帧外 0 帧），所以这一格必须绿。
    和上一条合起来才是「只有 EOF/读不到才判断流」这一句的两个方向。
    """
    from app.modules.adb_test import heartbeat

    serial = "192.168.1.64:5555"
    _state(hb, [_dev_row(serial)])
    d = await _dev(session, serial, name="沉默机", last_state=_online_frame(serial))

    assert await heartbeat.heartbeat_once() == 1        # 建流 + 开场核对
    hb.clear_calls()
    assert await heartbeat.heartbeat_once() == 1        # 一路沉默的稳态轮

    assert _enumerations(hb) == [], "沉默不是断流：不许兜底枚举、也不许重启流后重建基准"
    st = (await _row(session, d.id)).last_state
    assert st["online"] is True, "沿用上一份清单的判定必须仍是在线：" + str(st)


# ————————————————————— ③ 重放：缺席的无线设备走 connect，成功即复位 —————————————————————


async def test_absent_wireless_device_is_replayed_and_recovers(session, hb) -> None:
    """库里 transport=tcpip 的设备从清单消失 ⇒ 心跳重放 connect（§2.4：server 不持久化远程清单）。

    形状是「上一轮在线 ⇒ 这一轮清单里没有 ⇒ 单台确认也说没有 ⇒ connect 把它捞回来」。
    假设备的 `get-state` 默认从 `devices` 派生（`fake_adb.py:509-543`），所以「确认缺席」
    在测试里是真跑出来的，不是靠覆盖造出来的矛盾。

    `connect_online` 是假设备的"这一下 connect 真把 transport 建回来"开关
    （`fake_adb.py:499-510`：成功才写回清单并派生 transport_id）。不给它，connect 只会打印
    `connected to`，清单仍是空的 ⇒ 测出来的是"adb 撒了个谎而我们信了"，不是重放能力。

    `transport_id` 只能在**下一轮**断言：重放成功那一轮的设备是心跳自己合成的
    （`heartbeat.py:592`，只有 serial 与 raw_state），真机也一样——connect 的输出里没有
    transport_id，它是 `devices -l` / 推送帧的列。把断言放在合成那一轮等于要求实现去猜。
    """
    from app.modules.adb_test import heartbeat

    serial = "192.168.1.65:5555"
    _state(hb, [_dev_row(serial)])
    d = await _dev(session, serial, name="掉线的无线机", transport="tcpip",
                   last_state=_online_frame(serial))
    assert await heartbeat.heartbeat_once() == 1
    hb.clear_calls()

    _state(hb, [], connect_online=[serial])             # 设备从清单里消失，connect 能捞回来
    assert await heartbeat.heartbeat_once() == 1

    assert len(_replays(hb, serial)) == 1, "缺席的无线设备重放一次，实际 " + str(_replays(hb))
    assert len(_long_enums(hb)) == 1, \
        "connect 之后清单多回这台 ⇒ 变化轮一次宽列；多于 1 就是在同一轮里枚举两次"
    st = (await _row(session, d.id)).last_state
    assert st["online"] is True, "重放成功 ⇒ 在线：" + str(st)
    assert st["transport_id"] is None, "重放那一轮的帧是合成的，transport_id 只能来自清单：" + str(st)

    hb.clear_calls()
    assert await heartbeat.heartbeat_once() == 1        # 已在清单里 ⇒ 稳态
    assert _replays(hb, serial) == [], "已在线的设备不许每轮重放（那是风暴的另一半）"
    st2 = (await _row(session, d.id)).last_state
    assert st2["online"] is True and st2["transport_id"], \
        "下一轮从清单读回，才拿得到 connect 新建的那枚 transport_id：" + str(st2)


async def test_failed_replay_keeps_adb_words_and_backs_off(session, hb) -> None:
    """重放失败 ⇒ last_error 是 adb 原话（不是我们编的「没找到」），且退避窗口内不再发 connect。

    两枚钉子：
    - 病历**覆盖**而不是补空：`get-state` 只会说 `not found`，端口拒绝的原话在 connect 的
      stdout 里（§2.3）。实现若只是「补空」，卡片上会出现「设备不存在」这种指错方向的句子。
    - 退避：紧接的下一轮**不清表**（一次 round 只有零点几秒，30s 窗口必然还活着）⇒
      一条 connect 都不发，而且病历里要看得懂「为什么没试」。

      这里刻意不调 `_clear_backoff`：清了就把本轮要测的窗口自己抹掉了，「只记账不发 connect」
      会退化成"看运气"——那正是本腿存在的理由被自己拆掉。
    """
    from app.modules.adb_test import heartbeat

    serial = "192.168.1.66:5555"
    _state(hb, [_dev_row(serial)], connect_fail=[serial])
    d = await _dev(session, serial, name="连不上的无线机", transport="tcpip",
                   last_state=_online_frame(serial))
    await heartbeat.heartbeat_once()                    # 建立「上一轮在线」的事实
    hb.clear_calls()

    _state(hb, [], connect_fail=[serial])
    assert await heartbeat.heartbeat_once() == 1        # 第 1 次失败：发 connect
    assert len(_replays(hb, serial)) == 1, "缺席的无线设备该重放一次：" + str(_replays(hb, serial))
    st = (await _row(session, d.id)).last_state
    assert st["online"] is False
    assert st["last_error"] and "cannot connect to" in st["last_error"], st["last_error"]
    assert st["error_kind"] == "connection", st
    assert "not found" not in (st["last_error"] or ""), "端口拒绝的原话不该被「没找到」盖掉"

    hb.clear_calls()
    assert await heartbeat.heartbeat_once() == 1        # 第 2 轮：仍在窗口内 ⇒ 只记账
    assert _replays(hb, serial) == [], "退避窗口内不许再发 connect"
    st2 = (await _row(session, d.id)).last_state
    assert "退避中" in (st2["last_error"] or ""), "这一轮要能看出为什么没试：" + str(st2)
    assert _cooling(serial) is True


async def test_replay_backoff_resets_per_device(session, hb) -> None:
    """§6 步 6「成功即复位」是**同一设备**口径：一台恢复不许抹掉另一台的退避。

    这条是 §12 风险表点名的风暴（「30 台全离线时一轮 30 次 connect」）的守门人。
    若实现把复位做成「本轮有任一台成功 ⇒ 整表清零」，第 3 步那台仍在失败的设备会立刻重新
    connect——本测在第 3 步断言它**不**发 connect，正好把那个实现判红。
    good 那一半也在钉：它恢复之后同样不许再 connect（复位是为了「下次故障从零开始」）。
    """
    from app.modules.adb_test import heartbeat

    bad, good = "192.168.1.67:5555", "192.168.1.68:5555"
    _state(hb, [_dev_row(bad), _dev_row(good)], connect_fail=[bad])
    await _dev(session, bad, name="一直连不上", transport="tcpip", last_state=_online_frame(bad))
    await _dev(session, good, name="会回来的", transport="tcpip", last_state=_online_frame(good))
    await heartbeat.heartbeat_once()
    hb.clear_calls()

    _state(hb, [], connect_fail=[bad, good])            # 两台都缺席，两声 connect 都失败
    assert await heartbeat.heartbeat_once() == 2
    assert len(_replays(hb)) == 2, "两台各重放一次：" + str(_replays(hb))
    assert _cooling(bad) and _cooling(good)

    _state(hb, [_dev_row(good)], connect_fail=[bad])    # good 回到清单里（不靠 connect）
    hb.clear_calls()                                    # 上一轮那两声 connect 不能算在本轮头上
    assert await heartbeat.heartbeat_once() == 2
    assert _replays(hb) == [], "清单里就有 ⇒ 不该走重放"
    assert _cooling(good) is False, "good 命中清单 ⇒ 它自己的计数与窗口清零"
    assert _cooling(bad) is True, "good 的成功不许把 bad 的退避一起抹掉"


# ————————————————————— ④ 二次确认：清单缺位但 get-state 说活着 ⇒ 不降级 —————————————————————


async def test_transient_enumeration_gap_does_not_mark_offline(session, hb) -> None:
    """§6 步 3：「上一轮在、这一轮不在」要先付一次 `get-state`，确认后才降级。

    假设备的 `get_state` 覆盖专门用来造这一格（清单里没这台、单台探活说 device，
    `fake_adb.py:519-527`）——没有它，这条分支只能靠改产品代码触发，那是假绿。
    """
    from app.modules.adb_test import heartbeat

    serial = "192.168.1.69:5555"
    _state(hb, [_dev_row(serial)])
    d = await _dev(session, serial, name="错位机", last_state=_online_frame(serial))
    await heartbeat.heartbeat_once()
    hb.clear_calls()

    _state(hb, [], get_state={serial: "device"})        # 清单抹掉它，单台探活仍说活着
    assert await heartbeat.heartbeat_once() == 1

    st = (await _row(session, d.id)).last_state
    assert st["online"] is True, "二次确认说活着就不许判离线：" + str(st)
    assert st["raw_state"] == "device"
    assert len(_cmds(hb, "get-state")) == 1, "确认只付一次最廉价探活"
    assert _replays(hb) == [], "确认已经证明在线，不许再动 connect"


async def test_confirmed_absence_downgrades_to_offline(session, hb) -> None:
    """反向对照：单台探活也说没有 ⇒ 才真的降级为离线（否则上一条是「怎么改都不红」）。

    没有这一枚，「把确认结果当成永远在线」的实现也能过上一测。
    USB 通路额外钉一条：拔掉就是拔掉，心跳**不许**对它发 connect
    （§0 缺口 1 / D412-b：connect 会把 USB 串号当主机名解析，把一台好设备判成连不上）。
    """
    from app.modules.adb_test import heartbeat

    serial = "192.168.1.70:5555"
    _state(hb, [_dev_row(serial)])
    d = await _dev(session, serial, name="真掉了", transport="usb",
                   last_state=_online_frame(serial))
    await heartbeat.heartbeat_once()
    hb.clear_calls()

    _state(hb, [])
    assert await heartbeat.heartbeat_once() == 1

    st = (await _row(session, d.id)).last_state
    assert st["online"] is False, "清单没有 + 探活也没有 ⇒ 必须降级"
    assert st["error_kind"] in ("connection", "host"), st
    # 离线帧保留「最后一次看到的样子」（卡片墙灰态要的是机型，不是空白）
    assert st["model"] == "Pixel 3a (fake)" and st["battery_level"] == 87
    assert _replays(hb) == [], "USB 缺席绝不发 connect（把串号当主机名解析是 D412 的根因）"
    assert _cmds(hb, "get-state"), "降级之前必须付过那次二次确认"


async def test_steady_absent_device_pays_no_get_state(session, hb) -> None:
    """确认只付给「上一轮在、这一轮不在」：一直离线的新建设备每轮零探活。

    步 3 的准入门是 `prev_online`。少了它，库里 30 台已下线的设备每轮要白烧 30 次
    `get-state`（§12 成本行、也是「现状 91」的一半来源）。这条钉门，不钉降级本身。
    """
    from app.modules.adb_test import heartbeat

    _state(hb, [])
    await _dev(session, "R58X000FAKE", name="闲置的 USB 机", transport="usb")

    assert await heartbeat.heartbeat_once() == 1        # 建流那轮（0 台设备要等满窗口定档）
    hb.clear_calls()
    assert await heartbeat.heartbeat_once() == 1

    assert _cmds(hb, "get-state") == [], "上一轮就不在 ⇒ 不必二次确认"
    assert _replays(hb) == []
    assert _enumerations(hb) == [], "0 台且清单没变 ⇒ 稳态一轮零枚举"


# ————————————————————— ⑤ 认领：serial 改 + 锁键搬同批；占用中本轮不搬 —————————————————————


async def test_claim_moves_run_queue_to_new_serial_with_serial(session, hb) -> None:
    """§6 步 2：端口漂移的新 serial 按 hw_serial 认领回既有行，**排队键一起搬**。

    造的正是 §2.5 的原始形状：库里 `:5555` 连不上了，同一主机上 `:40785` 活着。
    假设备默认按 serial 派生身份键（`fake_adb.py:486-499`），所以显式把 `getprops`
    指到同一枚 `ro.serialno`，两地址才像同一台物理机。

    为什么这一腿用**队列键**而不是锁键：认领的第 6 道闸就是「旧 serial 上有锁 ⇒ 本轮不搬」
    （`heartbeat.py:411`，与 `test_claim_refused_while_device_is_occupied` 是同一枚硬币的两面），
    所以经心跳成功的认领**永远搬不到锁键**——能搬的只有"有人在排队"这个事实。锁随 serial
    搬迁的三条口径（TTL 照抄 / 目标占位拒绝 / 保序）由 `tests/test_adb_lock.py` 直接钉
    （`test_migrate_queue_follows_lock_and_keeps_fifo`），本腿只观测心跳这一侧的外部效果。

    排队键留在旧 serial 的代价是真事故：那几个人排的是已经不存在的地址，等新 serial 上
    有人 `acquire` 时队首永远不会晋升 ⇒ 设备空闲却没人上机。所以钉的是"键在新地址上且
    顺序没乱"，晋升本身由 `test_adb_lock.py` 钉。
    """
    from app.modules.adb_test import heartbeat
    from app.modules.execution import adb_lock

    old, new = "192.168.1.71:5555", "192.168.1.71:40785"
    hw = "FAKEHWDRIFT"
    _state(hb, [_dev_row(old)])
    d = await _dev(session, old, name="端口漂移", transport="tcpip", hw_serial=hw,
                   last_state=_online_frame(old))
    waiter = adb_lock.make_token("run-queue-1")
    # 只造「有人在排队、没人持锁」这一格：直接 rpush 队列键（`test_adb_lock.py:310` 同一形状，
    # 即"锁已自然过期但排队事实还在"）。不能用 force_release 清锁——它连队列一起删
    # （`adb_lock.py:177-187`），那会把本腿的前置抹掉；也不能 acquire 后再 release——
    # release 会把队首晋升成持有者，那就变成「占用中」，第 6 道闸直接把认领判停。
    await _bus().rpush(adb_lock.queue_key(old), waiter)

    _state(hb, [_dev_row(new)], getprops={"ro.serialno": hw})   # 漂到新端口
    assert await heartbeat.heartbeat_once() == 1

    row = await _row(session, d.id)
    assert row.serial == new, "认领必须把 serial 改到新地址：" + row.serial
    assert row.hw_serial == hw, "身份键留在行上（只补空不覆盖）"
    bus = _bus()
    assert await bus.lrange(adb_lock.queue_key(new), 0, -1) == [waiter], \
        "排队键必须跟着 serial 搬到新地址（否则那几个人排在已消失的地址上，永远不晋升）"
    assert await bus.lrange(adb_lock.queue_key(old), 0, -1) == [], "旧地址不许留幽灵队列"
    assert (await adb_lock.occupied(new))["holder"] is None, "搬队列不许顺手造出一把持有者未知的锁"


async def test_claim_refused_while_device_is_occupied(session, hb) -> None:
    """§6 步 2 原文「被占用中的设备本轮不换 serial」：持锁 ⇒ serial 与锁键都留在原地。

    反向钉的是锁分裂：serial 先搬走而锁还在旧键，持锁的 run 释放时会删一把不存在的键，
    而新 serial 上留一把没人认领的锁，直到 TTL 到期谁都不能上机。
    第二条断言防另一个方向：「本轮不搬」不许变成「永远不搬」——serial 会被时间追过期
    （AGENTS.md 常驻口径 ②：卡片前提会被时间追过期）。
    """
    from app.modules.adb_test import heartbeat
    from app.modules.execution import adb_lock

    old, new = "192.168.1.72:5555", "192.168.1.72:40786"
    hw = "FAKEHWBUSY"
    _state(hb, [_dev_row(old)])
    d = await _dev(session, old, name="跑着的机", transport="tcpip", hw_serial=hw,
                   last_state=_online_frame(old))
    tok = adb_lock.make_token("run-busy-1")
    await adb_lock.acquire(old, tok)

    _state(hb, [_dev_row(new)], getprops={"ro.serialno": hw})
    assert await heartbeat.heartbeat_once() == 1

    assert (await _row(session, d.id)).serial == old, "占用中不许搬 serial：" + \
        (await _row(session, d.id)).serial
    assert (await adb_lock.occupied(old))["holder"] == tok, "锁必须还在旧地址上"
    assert (await adb_lock.occupied(new))["holder"] is None, "新地址不许凭空出现一把锁"

    await adb_lock.release(old, tok)                    # 空下来
    assert await heartbeat.heartbeat_once() == 1
    assert (await _row(session, d.id)).serial == new, "空下来之后必须补上认领"


async def test_claim_void_when_new_serial_already_held(session, hb) -> None:
    """新 serial 上已有别人的锁 ⇒ 整单作废：serial 必须退回旧值（不许只成一半）。

    §6 步 2 的原子性：**serial 改了而锁没搬**＝锁分裂，所以宁可本轮什么都不改。
    形状是「另一个 run 已经占着那个地址」——漂移撞车时完全可能出现。
    """
    from app.modules.adb_test import heartbeat
    from app.modules.execution import adb_lock

    old, new = "192.168.1.73:5555", "192.168.1.73:40787"
    hw = "FAKEHWCOLLIDE"
    _state(hb, [_dev_row(old)])
    d = await _dev(session, old, name="漂移撞车", transport="tcpip", hw_serial=hw,
                   last_state=_online_frame(old))
    other = adb_lock.make_token("run-other")
    assert (await adb_lock.acquire(new, other))["acquired"] is True

    _state(hb, [_dev_row(new)], getprops={"ro.serialno": hw})
    assert await heartbeat.heartbeat_once() == 1

    assert (await _row(session, d.id)).serial == old, "锁搬不动时 serial 必须一起回退"
    assert (await adb_lock.occupied(new))["holder"] == other, "别人的锁一个字都不许动"
    assert (await adb_lock.occupied(old))["holder"] is None, "旧地址也不该被留一把幽灵锁"


async def test_claim_ambiguous_hw_serial_moves_nothing(session, hb) -> None:
    """同一 hw_serial 命中两行 ⇒ 谁也不搬（搬错一台 = 把两条执行队列并成一条）。

    假设备默认按 serial 派生身份键，所以要让两台报**同一枚** `ro.serialno` 才造得出这一格。

    形状要说准：第 5 道闸的候选集是**这一轮掉了的行**（`heartbeat.py:384-385`），所以两行都得
    从清单里消失、只剩一枚报同一身份键的新地址，才叫"不知道是哪台"。若像先前那样让乙还在
    清单里，候选只剩甲一枚——那是**合法的认领**，本腿会把正确实现判红。
    """
    from app.modules.adb_test import heartbeat

    a, b, drift = "192.168.1.74:5555", "192.168.1.74:5556", "192.168.1.74:41000"
    hw = "FAKEHWDUP"
    _state(hb, [_dev_row(a), _dev_row(b)])
    da = await _dev(session, a, name="重复甲", transport="tcpip", hw_serial=hw,
                    last_state=_online_frame(a))
    db = await _dev(session, b, name="重复乙", transport="tcpip", hw_serial=hw,
                    last_state=_online_frame(b))
    assert await heartbeat.heartbeat_once() == 2

    _state(hb, [_dev_row(drift)], getprops={"ro.serialno": hw})   # 两地址都没了，只剩一枚新的
    assert await heartbeat.heartbeat_once() == 2
    assert (await _row(session, da.id)).serial == a, "歧义身份键不许搬任何一行：" + \
        (await _row(session, da.id)).serial
    assert (await _row(session, db.id)).serial == b, "两行都在 missing 里 ⇒ 两条都不许动：" + \
        (await _row(session, db.id)).serial


async def test_unregistered_serial_is_never_claimed(session, hb) -> None:
    """没有在册设备掉线时，清单里冒出来的新 serial 一个字都不认领，也不为它付 getprop。

    第 3 道闸的存在理由：同事在同一台宿主机上插了台**我们没登记**的手机。
    没有这道闸，它会每轮白吃一次 `getprop ro.serialno`；更要紧的是没有任何证据说它就是
    掉了的那台（§6 步 2「绝不按型号/主机名猜」）。
    """
    from app.modules.adb_test import heartbeat

    mine = "192.168.1.75:5555"
    _state(hb, [_dev_row(mine)])
    d = await _dev(session, mine, name="在册的机")
    assert await heartbeat.heartbeat_once() == 1
    hb.clear_calls()

    _state(hb, [_dev_row(mine), _dev_row("R9YN123ABCXYZ")])   # 别人插了台 USB 机
    assert await heartbeat.heartbeat_once() == 1

    assert [c for c in _calls(hb) if c.get("cmd") == "getprop"
            and c.get("serial") == "R9YN123ABCXYZ"] == [], \
        "没掉过在册设备 ⇒ 连身份键都不该为陌生 serial 去读"
    assert (await _row(session, d.id)).serial == mine


async def test_mdns_rows_never_take_part_in_claim(session, hb) -> None:
    """§2.9：`transport=wireless_mdns` 的行不参与认领——实例名不漂，漂的是它解析出的地址。

    同命名空间的阳性对照：同一轮里另一台在册 tcpip 设备**会**被认走。
    只有阴性断言的话，「serial 没变」可能只是整段认领没跑，而不是 mDNS 被排除。
    """
    from app.modules.adb_test import heartbeat

    mdns = "Pixel-3a-abcdef._adb-tls-connect._tcp"
    old = "192.168.1.76:5555"
    drift = "192.168.1.76:40788"
    hw = "FAKEHWMDNS"
    _state(hb, [_dev_row(old)])
    dm = await _dev(session, mdns, name="mDNS 机", transport="wireless_mdns", hw_serial=hw)
    dt = await _dev(session, old, name="同批 tcpip", transport="tcpip", hw_serial=hw,
                    last_state=_online_frame(old))
    assert await heartbeat.heartbeat_once() == 2

    _state(hb, [_dev_row(drift)], getprops={"ro.serialno": hw})
    assert await heartbeat.heartbeat_once() == 2

    assert (await _row(session, dm.id)).serial == mdns, \
        "mDNS 行的 serial 是 dns-sd 实例名，不许被 ip:port 覆盖"
    assert (await _row(session, dt.id)).serial == drift, \
        "同一轮同批的 tcpip 行应当被认走（阳性对照：证明排除只针对 mDNS，不是整段没跑）"


async def test_claim_stops_when_identity_key_is_unreadable(session, hb) -> None:
    """第 4 道闸：新 serial 读不到 `ro.serialno` ⇒ 不认领，也不许按型号/主机名猜。

    §2.5 的端口漂移只给了「同主机」这一条弱证据：同一台宿主机上完全可以插着两台手机，
    它们的 `:5555` 同时掉线、又同时冒出 `:40xxx`。身份键读空时若退化成"同主机 ⇒ 同一台"，
    就会把 A 的 serial 写到 B 的行上——两条执行队列并成一条，而且没有任何地方能看出来。

    阳性对照用同一轮的 `getprop` 调用本身：读**确实发生了**（第 3 道闸只对候选 serial 付费，
    这台是候选），只是读回来是空串。只断言"serial 没变"分不清「闸门拦住」与「压根没去看」。
    """
    from app.modules.adb_test import heartbeat

    old, drift = "192.168.1.77:5555", "192.168.1.77:40789"
    _state(hb, [_dev_row(old)])
    d = await _dev(session, old, name="身份键读不到", transport="tcpip", hw_serial="FAKEHWGONE",
                   last_state=_online_frame(old))
    assert await heartbeat.heartbeat_once() == 1
    hb.clear_calls()

    _state(hb, [_dev_row(drift)], getprops={"ro.serialno": ""})   # 漂了，但身份键读空
    assert await heartbeat.heartbeat_once() == 1

    row = await _row(session, d.id)
    assert row.serial == old, "身份键读空不许靠同主机猜：" + row.serial
    assert row.hw_serial == "FAKEHWGONE", "读空也不许把已登记的身份键抹掉"
    assert _shell_reads(hb, "getprop", drift, argv_contains="ro.serialno"), \
        "阳性对照：这台是候选，身份键确实去读过（否则阴性断言分不清闸门拦住与压根没跑）"


# ————————————————————— ⑥ 采样降频：model/os/battery 每 SAMPLE_EVERY_ROUNDS 轮一次 ———————————


async def test_readings_sampled_every_n_rounds_not_every_round(session, hb) -> None:
    """§6 步 6：`model/os/battery` 每 4 轮一次，其余轮只更状态（§12 的成本行）。

    分母口径要说清楚：数的是**挂在这台 serial 上的 shell 读数调用**（`getprop` + `dumpsys`）。
    一轮采样的调用数 = 2 枚 getprop（model、release）+ 1 次 dumpsys battery；身份键齐全时
    不再补读，所以恰好 3。用「4 轮里恰好 1 轮非零」这个形状而不是硬编码总数，
    改 SAMPLE_EVERY_ROUNDS 时这条腿跟着走。
    """
    from app.modules.adb_test import heartbeat

    serial = "192.168.1.78:5555"
    _state(hb, [_dev_row(serial)])
    await _dev(session, serial, name="采样机",
               last_state=dict(_online_frame(serial), sdk=33, hw_serial="HWSET"))

    per_round: list[int] = []
    for _ in range(heartbeat.SAMPLE_EVERY_ROUNDS):
        hb.clear_calls()
        await heartbeat.heartbeat_once()
        per_round.append(len(_shell_reads(hb, "getprop", serial))
                         + len(_shell_reads(hb, "dumpsys", serial)))

    sampled = [n for n in per_round if n > 0]
    assert len(sampled) == 1, "每 4 轮恰好采样 1 次：" + str(per_round)
    assert sampled[0] == 3, "采样轮 = model + release + battery 三读，实际 " + str(sampled)
    assert per_round[0] == 3, "首轮就采（新建设备不该等满 60s 才有机型与电量）：" + str(per_round)

    st = (await _row(session, await _id_of(session, serial))).last_state
    assert st["model"] == "Pixel 3a (fake)" and st["battery_level"] == 87, "非采样轮沿用上一帧"
    assert st["sdk"] == 33 and st["hw_serial"] == "HWSET", "已有身份键不许被非采样轮抹掉"


async def _id_of(session, serial: str) -> str:
    from sqlalchemy import select

    from app.modules.adb_test.models import AdbDevice

    await session.rollback()
    return (await session.execute(select(AdbDevice.id).where(
        AdbDevice.serial == serial))).scalar_one()


async def test_missing_identity_key_is_re_read_on_sampling_rounds(session, hb) -> None:
    """旧口径「只在上一帧缺时读」的自锁：一次抖动读空 ⇒ 永久没有 hw_serial ⇒ 认领永远失效。

    新口径「采样轮缺就再读」把成本摊在 SAMPLE_EVERY_ROUNDS 上，身份键不再靠一次运气。
    第一遍把 `ro.serialno` 置空（模拟读空），后面几遍恢复正常值 ⇒ 列与帧都必须补上，
    而且补读只发生在采样轮（其余轮不该为零那枚 None 反复白跑）。

    循环长度是 `SAMPLE_EVERY_ROUNDS` 而不是 `-1`：采样条件是 `rnd % 4 == 1`（首轮已占掉 1），
    再跑 3 轮只覆盖 2/3/4 —— **一个采样轮都没有**，那条腿会红成「身份键永远补不回来」，
    而实现是对的。跑满 4 轮覆盖 2/3/4/5，恰好最后一轮是采样轮。
    """
    from app.modules.adb_test import heartbeat

    serial = "192.168.1.79:5555"
    _state(hb, [_dev_row(serial)], getprops={"ro.serialno": ""})
    d = await _dev(session, serial, name="身份键抖动",
                   last_state=dict(_online_frame(serial), sdk=33, hw_serial=None))
    assert await heartbeat.heartbeat_once() == 1
    st1 = (await _row(session, d.id)).last_state
    assert st1["hw_serial"] is None, "读空就说没读到，不许编一个"
    assert st1["online"] is True

    _state(hb, [_dev_row(serial)], getprops={"ro.serialno": "REBORN"})
    probes_per_round: list[int] = []
    id_reads_per_round: list[int] = []
    for _ in range(heartbeat.SAMPLE_EVERY_ROUNDS):
        hb.clear_calls()
        await heartbeat.heartbeat_once()
        probes_per_round.append(len(_shell_reads(hb, "getprop", serial)))
        id_reads_per_round.append(
            len(_shell_reads(hb, "getprop", serial, argv_contains="ro.serialno")))

    row_db = await _row(session, d.id)
    assert row_db.hw_serial == "REBORN", "缺的身份键要在采样轮被补回来（列）"
    assert row_db.last_state["hw_serial"] == "REBORN", "列补了帧也要补（卡片读的是帧）"
    assert id_reads_per_round == [0, 0, 0, 1], \
        "补读只在采样轮、一轮一次：" + str(id_reads_per_round)
    assert probes_per_round == [0, 0, 0, 3], \
        "非采样轮 0 读数，采样轮 model+release+ro.serialno 三读：" + str(probes_per_round)


# ————————————————————— ⑦ 静态结构钉 + 退避读数与档位 —————————————————————


def test_heartbeat_module_has_no_plain_devices_poll() -> None:
    """结构钉：心跳模块不许再出现不带 `-l` 的窄格式 `devices` 调用点。

    §6 步 1 的分工是「常态 = 推送流，宽列 = 变化时一次 `devices -l`」。留一条
    `adb_devices()` 在心跳里就等于把 15s 轮询偷偷请回来（而且拿不到宽列）。
    """
    import inspect

    from app.modules.adb_test import heartbeat

    src = inspect.getsource(heartbeat)
    assert "adb_devices_detailed" in src, "兜底/交叉核对要用宽列枚举"
    assert "adb_devices(" not in src, "心跳里不许调窄格式 adb_devices()（那是被替换掉的旧常态）"
    assert "adb_track_devices" in src, "推送式枚举必须住在心跳模块里"
    assert "_state_frame" in src, "帧必须走唯一构造点（与建连首帧同形状）"


def test_backoff_state_shape_is_readable_by_reconnect_endpoint() -> None:
    """§7 表里 reconnect 端点要回显「连续失败退避」：读数形状今天就得钉住。

    退避是**进程内**状态（`time.monotonic`），跨 worker 不共享——这点必须能从读数里读出来，
    所以门盯的是形状（有 cooling、有 cap_s）而不是某个具体数字。
    """
    from app.modules.adb_test.heartbeat import SAMPLE_EVERY_ROUNDS, backoff_state

    st = backoff_state()
    assert set(st) == {"cooling", "max_failures", "cap_s"}, st
    assert st["cap_s"] == 120, "§6 步 6 的上限是 120s"
    assert st["cooling"] == 0 and st["max_failures"] == 0, "干净进程不该有退避残留"
    assert SAMPLE_EVERY_ROUNDS == 4, "§6 步 6「每 4 轮（≈60s）」是死的"


def test_backoff_cap_is_reached_and_monotonic() -> None:
    """退避按 30/60/120 爬、到顶不再爬（否则连续故障会把设备判死到不可用）。

    直接测 `_register_failure` 的次数语义，不靠等 30s 墙钟——本测只碰单调钟的相对量。

    量的是**每次记账时「截止时刻 − 现在」的余量**，不是相邻两次截止时刻之差：后者把
    「这轮之间过了多久」混进档位里，而 `_register_failure` 本身几乎不花时间，两次之差
    等于「上一次档位」而不是「这一次的档位」（第一版就栽在这里——它在 n=5 之后才抓第一个
    样本，于是"第 1 档 30s"实际比的是两个已封顶的 120s，读到 0）。
    """
    import time

    from app.modules.adb_test import heartbeat as hb_mod

    serial = "cap-probe"
    _clear_backoff(serial)
    try:
        ns: list[int] = []
        tails: list[float] = []
        for _ in range(8):
            ns.append(hb_mod._register_failure(serial))
            tails.append(hb_mod._cooling_until[serial] - time.monotonic())
        assert ns == [1, 2, 3, 4, 5, 6, 7, 8], "计数按设备累加：" + str(ns)
        assert 29.0 <= tails[0] <= 31.0, "第 1 档 30s，实际 " + str(tails[0])
        assert 59.0 <= tails[1] <= 61.0, "第 2 档 60s，实际 " + str(tails[1])
        assert all(119.0 <= t <= 121.0 for t in tails[2:]), \
            "第 3 档起恒为 120s 上限，实际余量 " + str(tails[2:])
        assert hb_mod._failure_cooling(serial) is True
    finally:
        _clear_backoff(serial)


def test_owner_start_waits_for_its_loop() -> None:
    """持有者线程起不来时必须响亮抛错，不能留下「有 owner 但没有 loop」的半初始化态。

    `_ready` 那道闸钉的是一个真竞态：`Thread.start()` 不等待就返回，第一次 `read()` 会撞上
    `self._loop is None`，抛 RuntimeError 后被 `_track_reading` 的宽 catch 咽成「本轮兜底枚举」，
    于是**每轮都白跑一次全量枚举**且只有一条一次性 warning。判别句：去掉这行等待，
    本文件里哪条腿会红？——第一条稳态腿（第 1 轮白付一次枚举，`_enumerations` 不为 1）。
    """
    import inspect

    from app.modules.adb_test import heartbeat as hb_mod

    src = inspect.getsource(hb_mod._StreamOwner.start)
    assert "_ready.wait" in src, "start 必须等持有者线程把 loop 立起来"
    assert "RuntimeError" in src, "等不到就响亮报错，不许返回半初始化的 owner"


def test_heartbeat_swallows_per_device_failure_and_keeps_going() -> None:
    """结构钉：坏一台继续下一台（周期任务没有炸穿 beat 的理由）。

    行为腿太脆（要 monkeypatch 掉 `_one_device`），这里钉的是形状：逐台循环外面那圈
    `except` 在，且异常也计入退避——否则一台每轮抛异常的设备永远躲在退避网外，
    每 15s 白烧一次子进程（§12 的重放风暴）。
    """
    import inspect

    from app.modules.adb_test import heartbeat as hb_mod

    src = inspect.getsource(hb_mod.heartbeat_once)
    assert "_one_device(d, rows" in src
    tail = src.split("for d in devices:", 1)[1]
    assert "except Exception" in tail, "逐台循环必须有兜底"
    assert "_register_failure(d.serial)" in tail, "异常也要计入退避（躲在网外＝每轮白烧）"
