"""D411 心跳的四枚 warning 旗标：`global` 声明 + 生命周期（一次性 + 病因消失即复位）。

## 这文件为什么存在（不是补覆盖率，是补一条会崩的路）

`heartbeat_once` 的 `global` 那句原本只列了
`_warned_missing_adb, _warned_no_devices, _round_no, _failure_count, _cooling_until`
——**四枚旗标里漏了两枚**（`_warned_stream_down` / `_warned_read_failed`）。Python 的作用域
规则不看"模块里有没有同名全局"，只看函数内有没有出现过赋值：出现过就是**局部名**。于是
`heartbeat.py:489` / `:494` 两处「先读后写」读的是还没绑定的局部名 ⇒ 走到就
`UnboundLocalError`，心跳恰好在"流废了 / 清单读不出"这两格崩掉——正是最需要它兜底的两格。

三条让它溜过去的因素，逐条由本文件的腿堵住：

1. **`tests/test_d411_heartbeat.py::test_stream_exit_restarts_and_cross_checks_without_losing_round`
   名字像、走的路不像**：它造的是"读得到一份 ended 的读数"，那一支里 `_warned_stream_down`
   **只写不读**（写局部名照样成功）⇒ 24 条腿全绿。真正先读后写的是 `reading is None`
   （流压根起不来）与"兜底枚举也读不出"两支——假设备的旋钮都在"子进程对 adb 协议说什么"
   这一层，造不出"持有者线程本身起不来"，所以那两格从来没被走到过。
2. **mypy 报了 4 条 `used-before-def`**，但 mypy 不在提交前的快门清单里（清单是
   `tsc -b` / `vitest` / `pytest`），报了就报了。所以本文件把这条 bug 类做成**静态门**进
   pytest：下次谁加一枚旗标而忘了 `global`，红在测试而不是红在某个人的 beat log 里。
3. 周期任务的崩是**静默的**：`run_heartbeat` 由 celery 调，异常进 worker log，
   没有前端会因此变红，症状只是"排障提示一次都没出现过"。

## 四条旗标各自的口径（`heartbeat.py:87-94` 的注释是口径来源）

| 旗标 | 病因 | 复位时机 | 原本缺声明时的崩点 |
|---|---|---|---|
| `_warned_missing_adb` | adb 缺位/指错 | adb 可用 | 已声明（只写不读的那格也绿） |
| `_warned_no_devices` | 库里没有启用设备 | 有设备 | 同上 |
| `_warned_stream_down` | 常驻流起不来/断了 | 读到一份可用清单 | 先读后写那一行 |
| `_warned_read_failed` | adb 在但整轮清单读不出 | 读成功 | 先读后写那一行 |

前两条的"一次性 warning 后静默"在 `tests/test_adb_heartbeat.py:89-135` 已有行为腿；
本文件补后两条 + 复位 + 把整类 bug 钉死的静态门。

## 为什么这里的读数用 monkeypatch 而不走假设备

`_track_reading` 返回 `None` 只有一种来源：`owner.read` 抛异常（宽 catch 咽掉一切）。
假设备能造 EOF、造沉默、造错帧，**造不出"流起不来"**；同理 `devices -l` 那侧没有任何状态键
能让它非 0。这两格正是本文件要钉的两格，所以只替换这两个模块级协程（它们是心跳观察宿主的
全部出口），其余一律真跑：`adb_executable` 闸门、认领、二次确认、分类、落帧、commit 都是真的。
夹具的 `hb`/`fake_bus` 在本文件**本地定义**（与仓内 17 个用假 adb 的文件同一形状），
`_dev/_state/_dev_row/_online_frame` 这四枚种子工具从 `tests/test_d411_heartbeat.py` import
而不抄第二份：它们是"六步行为"的属地，本文件换的是旗标语义，抄一份会让两边对同一份种子
语义负责、改哪边都牵动另一边的红。
"""
from __future__ import annotations

import ast
import contextlib
import logging
import pathlib

import pytest

# 种子工具复用 D411 主文件（见模块 docstring 末段），**夹具在本地定义**：pytest 的 autouse
# 只覆盖 fixture 自己所在的模块，import 名字并不会把那边的 `fake_bus` 带过来；而把 fixture
# 名直接 import 进来当参数名会撞 ruff F811（函数参数与模块同名）。仓内 17 个用假 adb 的文件
# 都是"各自持有夹具"这个形状（`grep -l FakeDeviceManager tests/`），本文件跟着它。
from tests.test_d411_heartbeat import _dev, _dev_row, _online_frame, _state

# 派生流轮询周期：与主文件同值、同理由（必须明显小于探针的 `_PROBE_S = 0.05`，
# 详见 `tests/test_d411_heartbeat.py` 模块 docstring 的时间账 ②）。
_INTERVAL_S = 0.005

BACKEND = pathlib.Path(__file__).resolve().parents[1]
APP = BACKEND / "app"
HEARTBEAT_PY = APP / "modules" / "adb_test" / "heartbeat.py"

FLAGS = ("_warned_missing_adb", "_warned_no_devices", "_warned_stream_down", "_warned_read_failed")

# 三句 warning 的锚点（口径：诚实文案一字不动，所以按原文子串匹配而不是正则）
WARN_STREAM_DOWN = "改用 adb devices -l 兜底"
# 锚点刻意取**尾巴**而不是「ADB 心跳跳过本轮」那个开头：`heartbeat.py:470`（adb 缺位那一格）
# 与 `:499`（清单读不出这一格）共用同一个开头，只在尾巴上分岔（`直到 adb 可用` vs
# `直到读取恢复`）。按前缀数会把两格混成一格——那正是本文件要分开的两枚旗标。
WARN_READ_SKIPPED = "（首次提醒，之后静默直到读取恢复）"
WARN_CROSS_CHECK = "需要全量枚举但 devices -l 失败"


# ───────────────────────────── 夹具（本地持有） ─────────────────────────────

@pytest.fixture(autouse=True)
def fake_bus():
    """每用例独立 fakeredis server（`init_bus` 是进程内单例，换掉再还）。

    认领那一步要 Redis 锁，所以哪怕本文件的腿多半不认领，也不能继承上一测留下的 bus。
    """
    import fakeredis
    from fakeredis import FakeAsyncRedis

    from app.core.eventbus import init_bus

    init_bus(client=FakeAsyncRedis(server=fakeredis.FakeServer(), decode_responses=True))
    yield
    init_bus(client=FakeAsyncRedis(server=fakeredis.FakeServer(), decode_responses=True))


@pytest.fixture()
def hb(fake_bus):
    """假 adb + 干净的跨调用状态（与 `tests/test_d411_heartbeat.py:110` 同一份口径）。

    `settings.adb_path` 指向假 adb 包装脚本是**必需**的：`heartbeat_once` 第一行就过
    `adb_executable()` 闸门，真机不在时它直接落到 `_warned_missing_adb` 那一格 return 0，
    本文件的旗标一行都走不到——而那正是一条"绿着什么都没测"的形状。
    """
    import os

    from app.core.config import get_settings
    from app.modules.adb_test import heartbeat
    from app.modules.execution import adb_probe
    from scripts.fake_device import FakeDeviceManager

    mgr = FakeDeviceManager()
    s = get_settings()
    prev_adb = s.adb_path
    s.adb_path = str(mgr.adb())
    # 假 adb 是子进程，自己按 FAKE_ADB_STATE 找状态文件；不指过来时本夹具写的清单它一个都
    # 读不到。teardown 还原：别的测试文件依赖默认路径。
    prev_state_env = os.environ.get("FAKE_ADB_STATE")
    os.environ["FAKE_ADB_STATE"] = str(mgr.state_path)
    mgr.set_state({"track_interval_s": _INTERVAL_S})
    heartbeat.reset_warning_flags()
    adb_probe.reset_cache()
    mgr.clear_calls()
    yield mgr
    heartbeat.reset_warning_flags()
    adb_probe.reset_cache()
    s.adb_path = prev_adb
    if prev_state_env is None:
        os.environ.pop("FAKE_ADB_STATE", None)
    else:
        os.environ["FAKE_ADB_STATE"] = prev_state_env


# ───────────────────────────── ① 静态门：整类 bug ─────────────────────────────

def _undeclared_global_writes(src: str) -> list[tuple[str, str, int]]:
    """返回 `(函数名, 全局名, 行号)`：函数写了模块级名字却没在 `global` 里声明。

    判定只用 AST，不猜语义：模块顶层被赋过值的名字 = 全局候选；函数内对候选做 `Store`
    而 `global` 没列它 = 命中。**只报写、不报读**——写才是原因（写了才使局部化成立），
    读崩只是后果；把读也数进去会让 `x = x + 1` 这同一个洞报两遍，分母就不干净了。
    """
    tree = ast.parse(src)
    tops: set[str] = set()
    for n in tree.body:
        targets: list[ast.expr] = []
        if isinstance(n, ast.Assign):
            targets = list(n.targets)
        elif isinstance(n, (ast.AnnAssign, ast.AugAssign)):
            targets = [n.target]
        for t in targets:
            if isinstance(t, ast.Name):
                tops.add(t.id)

    out: list[tuple[str, str, int]] = []
    for fn in (x for x in ast.walk(tree)
               if isinstance(x, (ast.FunctionDef, ast.AsyncFunctionDef))):
        declared: set[str] = set()
        for n in ast.walk(fn):
            if isinstance(n, ast.Global):
                declared |= set(n.names)
        for n in ast.walk(fn):
            if isinstance(n, ast.Name) and isinstance(n.ctx, ast.Store) \
               and n.id in tops and n.id not in declared:
                out.append((fn.name, n.id, n.lineno))
    return out


def _declared_globals(src: str, fname: str) -> set[str]:
    tree = ast.parse(src)
    fn = next(x for x in ast.walk(tree)
              if isinstance(x, (ast.FunctionDef, ast.AsyncFunctionDef)) and x.name == fname)
    declared: set[str] = set()
    for n in ast.walk(fn):
        if isinstance(n, ast.Global):
            declared |= set(n.names)
    return declared


def test_heartbeat_flags_are_declared_global() -> None:
    """四枚旗标在 `heartbeat_once` 里不许编译成局部名——用编译结果判，不用正则。

    `co_varnames` 是编译器的答案：名字在里面就是局部。这比读源码文本硬（我第一版想 grep
    `global` 那行数字符，那条尺子对"分两行写 global"会假红，而这次**正是**分两行写的）。
    """
    from app.modules.adb_test import heartbeat

    leaked = [n for n in FLAGS if n in heartbeat.heartbeat_once.__code__.co_varnames]
    assert not leaked, (f"heartbeat_once 把 {leaked} 编译成了**局部名**：函数里有赋值却没写 "
                        "`global`，于是「流起不来」与「兜底枚举失败」那两行的先读后写当场 "
                        "UnboundLocalError，心跳在最该兜底的那一格直接崩掉。")


def test_no_module_global_written_without_declaration_anywhere_in_app() -> None:
    """全 `app/` 扫：函数不许写模块级名字却不声明 `global`（口径见 helper docstring）。

    修 heartbeat 之前这条命中 7 处、全在 heartbeat.py 一个文件；修完为零。
    **故意不做白名单**：哪天有正当写法需要这形状，正确动作是改成显式容器（dict / 类字段）
    或把状态搬进类，而不是往白名单加一行——静默漏 `global` 在本仓的后果是"周期任务静默
    不干活"，值得为它付一次显式改写的成本。
    """
    hits: list[str] = []
    for f in sorted(APP.rglob("*.py")):
        if "__pycache__" in f.parts:
            continue
        for fn, name, lineno in _undeclared_global_writes(f.read_text(encoding="utf-8-sig")):
            hits.append(f"{f.relative_to(BACKEND).as_posix()}:{lineno} {fn} 写 {name} 未声明 global")
    assert not hits, "以下位置写了模块级名字却没声明 global：\n" + "\n".join(hits)


def test_static_gate_is_not_a_ruler_that_cannot_see() -> None:
    """正对照：植入的形状必须被扫出来，否则上一条的"零命中"只是对尺子的信任。

    四格一起钉，漏任何一格都会让"扫到 0 条"变成假绿：
    ① 该报的报了（漏写 global）；② 写了 global 的没报；
    ③ 类属性 / 全新局部名不算模块全局（分母口径）；④ 只读不写不算（读崩是后果不是原因）。
    """
    planted = """
_flag = False
_count = 0

def leaks():
    global _count
    _count = 1
    _flag = True      # 未声明 ⇒ 局部化：本门要抓的就是这一行

def clean():
    global _flag
    _flag = True

class Holder:
    attr = 0

    def also_clean(self):
        self.attr = 1          # 属性赋值，不是 Name Store
        local = 2              # 全新局部名，不在模块全局候选里
        return local

def readonly():
    return _flag               # 只读：不报（崩不崩由前面那次写决定）
"""
    got = _undeclared_global_writes(planted)
    assert [(fn, name) for fn, name, _ in got] == [("leaks", "_flag")], got


@pytest.mark.parametrize("flag", FLAGS)
def test_every_flag_is_declared_in_both_entry_points(flag: str) -> None:
    """每枚旗标都要同时在 `heartbeat_once` 与 `reset_warning_flags` 的 `global` 里。

    按名字逐条参数化，红字直接指名"哪一枚缺哪一处"——这次事故的形状正是"四枚里缺一枚"，
    一条汇总断言的红字只会说"不全等"，看不出缺谁。
    `reset_warning_flags` 那一半是另一条独立的坑：夹具靠它隔离用例，漏一枚就跨用例串味，
    表现为"某条腿永远收不到 warning"而本地单跑是绿的。
    """
    src = HEARTBEAT_PY.read_text(encoding="utf-8-sig")
    for fname in ("heartbeat_once", "reset_warning_flags"):
        assert flag in _declared_globals(src, fname), f"{flag} 没出现在 {fname} 的 global 声明里"


def test_flag_module_docstring_promise_is_kept() -> None:
    """口径钉：注释里"四条互相独立的一次性提醒旗标"是可证伪断言，门去核对它数的数。

    常驻口径：注释/文档串里「由 X 兜底」「一共 N 枚」写之前要 grep 被指的东西在不在。
    这里反过来做——数模块级 `_warned_*` 的真集合，与文档串那句话一起钉住。
    """
    src = HEARTBEAT_PY.read_text(encoding="utf-8-sig")
    tree = ast.parse(src)
    tops = {t.id for n in tree.body if isinstance(n, ast.Assign)
            for t in n.targets if isinstance(t, ast.Name) and t.id.startswith("_warned_")}
    assert tops == set(FLAGS), f"旗标集合漂了：{sorted(tops)}"
    assert "四条**互相独立**" in src, "口径句子动了要连本文件一起改"


# ─────────────────────── ② 行为腿：四枚旗标的生命周期 ───────────────────────

def _reading(*, ok: bool = True, ended: bool = False, rows: tuple = (),
             needs_full: bool = False, stale: bool = False, reason: str | None = None) -> dict:
    """一份 `_StreamOwner.read` 形状的读数（键集合与 `heartbeat.py` 的 `_flat` 一字对齐）。"""
    return {"rows": rows, "changed": False, "stale": stale, "ended": ended,
            "timed_out": False, "ok": ok, "needs_full": needs_full, "restart_reason": reason}


def _rows(serial: str) -> dict:
    """兜底枚举成功时的一份清单（真 `DeviceRow`，不是我自己编的 dict）。

    走 `parse_device_row` 而不是手搓 dataclass：构造参数、`extras` 语义、`raw_state` 原文
    口径都由产品代码回答。行文本按 `adb devices -l` 的宽列写（含 `model:`），
    下游采样那一步读 `model` 才不会拿到 None 又去补发一次 getprop，把
    「本轮付了几次 shell」的分母搅浑。
    """
    from app.modules.execution.adb_state import parse_device_row

    row = parse_device_row(f"{serial}          device product:fake model:Pixel_3a__fake_ "
                           f"device:fake transport_id:7")
    assert row is not None and row.serial == serial, "夹具行文本没被认出来，本文件全绿都是假的"
    return {serial: row}


@contextlib.contextmanager
def _scripted(*, reading, enumeration):
    """钉住心跳的两个出口：`_track_reading` 与 `_enumeration_detailed`。

    传 None 表示"这一路读不出"（返回 `(None, 原因)`），传别的就原样给回去。
    两个都是**模块属性**，心跳按 `heartbeat._track_reading()` 的写法调（模块全局查名），
    所以替换模块属性即可生效——这与 D411 主文件对 `_probe` 的替换同一手法。
    """
    from app.modules.adb_test import heartbeat

    async def fake_track():
        return (reading, "脚本：常驻流起不来") if reading is None else (reading, None)

    async def fake_enum():
        return (enumeration, None if enumeration is not None else "脚本：devices -l 非 0")

    orig_track, orig_enum = heartbeat._track_reading, heartbeat._enumeration_detailed
    heartbeat._track_reading = fake_track
    heartbeat._enumeration_detailed = fake_enum
    try:
        yield
    finally:
        heartbeat._track_reading = orig_track
        heartbeat._enumeration_detailed = orig_enum


def _warns(caplog, needle: str) -> list[str]:
    return [r.getMessage() for r in caplog.records if needle in r.getMessage()]


async def test_stream_down_warning_is_one_shot(session, hb, caplog) -> None:
    """流连续起不来 3 轮 ⇒ 「改用兜底」只提醒一次，且**每轮都照常分类**（不崩、不刷屏）。

    这条是那次 UnboundLocalError 的直接复现：`_track_reading` 返回 `(None, why)` 就是修复前
    读 `_warned_stream_down` 的第一行——修之前这里不是断言失败，是异常把 `heartbeat_once`
    整个炸出来。反向对照同批：`changed`/兜底枚举仍每轮发生（返回 1 三次于是就是证据）。
    """
    from app.modules.adb_test import heartbeat

    serial = "192.168.1.70:5555"
    _state(hb, [_dev_row(serial)])
    await _dev(session, serial, name="流废机", last_state=_online_frame(serial))

    with caplog.at_level(logging.WARNING, logger="testpilot"):
        for _ in range(3):
            with _scripted(reading=None, enumeration=_rows(serial)):
                assert await heartbeat.heartbeat_once() == 1, "流起不来不等于本轮罢工"

    assert len(_warns(caplog, WARN_STREAM_DOWN)) == 1, \
        "断流提醒必须一次性（§6「首次提醒，之后静默」）：" + str(_warns(caplog, WARN_STREAM_DOWN))


async def test_stream_down_flag_resets_after_one_good_reading(session, hb, caplog) -> None:
    """断 → 好 → 断 ⇒ 提醒**两次**：复位的是"病因消失"，不是"提醒过一次就永远闭嘴"。

    反向对照同样重要：实现若删掉复位那行，第三条腿就静音——第二次真断流正好落在运维
    最需要看的那一格上，静音它是丢信息。中间那轮用的是"读到一份可用清单"（`ok=True`、
    `ended=False`），它同时是 `_warned_stream_down = False` 的**唯一**触发形状。
    """
    from app.modules.adb_test import heartbeat

    serial = "192.168.1.71:5555"
    _state(hb, [_dev_row(serial)])
    await _dev(session, serial, name="断续机", last_state=_online_frame(serial))
    rows = _rows(serial)

    with caplog.at_level(logging.WARNING, logger="testpilot"):
        with _scripted(reading=None, enumeration=rows):
            await heartbeat.heartbeat_once()
        with _scripted(reading=_reading(rows=tuple(rows.values())), enumeration=None):
            await heartbeat.heartbeat_once()
        with _scripted(reading=None, enumeration=rows):
            await heartbeat.heartbeat_once()

    assert len(_warns(caplog, WARN_STREAM_DOWN)) == 2, \
        "读到一份可用清单之后必须重新提醒一次：" + str(_warns(caplog, WARN_STREAM_DOWN))


async def test_fallback_enumeration_failure_skips_with_one_warning(session, hb, caplog) -> None:
    """流起不来 **且** `devices -l` 也读不出 ⇒ 整轮返回 0 + 一次性"跳过本轮"warning。

    这是 `_warned_read_failed` 的先读后写点（第二格）。口径区分两件事：
    「宿主枚举读不出」= 整轮跳过并**保留上一帧**；「枚举里没这台」才是这台设备的缺席证据。
    所以这里除了 warning 次数，还要断言上一帧没被改写成离线——读不出 ≠ 设备掉了。
    """
    from sqlalchemy import select

    from app.modules.adb_test import heartbeat
    from app.modules.adb_test.models import AdbDevice

    serial = "192.168.1.72:5555"
    _state(hb, [_dev_row(serial)])
    d = await _dev(session, serial, name="双废机", last_state=_online_frame(serial))

    with caplog.at_level(logging.WARNING, logger="testpilot"):
        for _ in range(3):
            with _scripted(reading=None, enumeration=None):
                assert await heartbeat.heartbeat_once() == 0, "两路都读不出必须整轮跳过"

    warns = _warns(caplog, WARN_READ_SKIPPED)
    assert len(warns) == 1, "读不出的提醒也是一次性：" + str(warns)
    await session.rollback()
    row = (await session.execute(select(AdbDevice).where(AdbDevice.id == d.id)
                                 .execution_options(populate_existing=True))).scalar_one()
    assert row.last_state["online"] is True, \
        "整轮跳过不许把上一帧改写成离线（读不出 ≠ 设备掉了）：" + str(row.last_state)


async def test_read_failed_flag_resets_when_fallback_recovers(session, hb, caplog) -> None:
    """兜底枚举坏了 → 好了 → 又坏 ⇒ 提醒两次（复位那行在兜底成功之后）。

    与 `test_stream_down_flag_resets_after_one_good_reading` 是**两枚不同的旗标**：
    中间那轮这里给的是"流仍起不来但 `devices -l` 成功"，它复位的是 `_warned_read_failed`
    而不是 `_warned_stream_down`（后者此时仍是 True）——所以本腿只数 `跳过本轮` 那句，
    不数断流那句；两枚旗标各自独立正是 §6 那句话的意思。
    """
    from app.modules.adb_test import heartbeat

    serial = "192.168.1.73:5555"
    _state(hb, [_dev_row(serial)])
    await _dev(session, serial, name="枚举抖动机", last_state=_online_frame(serial))
    rows = _rows(serial)

    with caplog.at_level(logging.WARNING, logger="testpilot"):
        with _scripted(reading=None, enumeration=None):
            assert await heartbeat.heartbeat_once() == 0
        with _scripted(reading=None, enumeration=rows):
            assert await heartbeat.heartbeat_once() == 1
        with _scripted(reading=None, enumeration=None):
            assert await heartbeat.heartbeat_once() == 0

    assert len(_warns(caplog, WARN_READ_SKIPPED)) == 2, \
        "兜底恢复过一次之后再坏，要重新提醒：" + str(_warns(caplog, WARN_READ_SKIPPED))


async def test_stale_cross_check_enumeration_failure_warns_once(session, hb, caplog) -> None:
    """`stale` 交叉核对要 `devices -l` 而它失败 ⇒ 响亮一次。

    这一格是 `_warned_read_failed` 的**只写**落点（修复前局部名照样写成功，所以 D411 主文件
    全绿）——修好之后它的口径才真正生效：核对失败**不**影响本轮分类（清单仍用流里那份），
    只是新鲜度时钟没拨回去，所以要让人知道核对一直没做成，但也不许每 15s 刷一次屏。
    """
    from app.modules.adb_test import heartbeat

    serial = "192.168.1.74:5555"
    _state(hb, [_dev_row(serial)])
    await _dev(session, serial, name="核对失败机", last_state=_online_frame(serial))
    stale = _reading(stale=True)

    with caplog.at_level(logging.WARNING, logger="testpilot"):
        for _ in range(3):
            with _scripted(reading=stale, enumeration=None):
                assert await heartbeat.heartbeat_once() == 1

    warns = _warns(caplog, WARN_CROSS_CHECK)
    assert len(warns) == 1, "交叉核对失败要响亮、但只响亮一次：" + str(warns)
    assert not _warns(caplog, WARN_READ_SKIPPED), \
        "交叉核对失败不许走「整轮跳过」那一格（清单还在，只是没拨时钟）"


async def test_reset_warning_flags_rearms_every_flag(session, hb, caplog) -> None:
    """`reset_warning_flags` 之后必须重新提醒——夹具靠它隔离用例，漏一枚就串味。

    用真跑造一次 warning，reset，再跑一次 ⇒ 两条。若 reset 漏了某枚旗标，本文件其余腿会
    被上一用例的残留静音掉，变成"看着绿其实没测"（静态腿
    `test_every_flag_is_declared_in_both_entry_points` 钉的是声明，这条钉的是行为）。
    """
    from app.modules.adb_test import heartbeat

    serial = "192.168.1.75:5555"
    _state(hb, [_dev_row(serial)])
    await _dev(session, serial, name="复位机", last_state=_online_frame(serial))
    rows = _rows(serial)

    with caplog.at_level(logging.WARNING, logger="testpilot"):
        with _scripted(reading=None, enumeration=rows):
            await heartbeat.heartbeat_once()
        heartbeat.reset_warning_flags()
        with _scripted(reading=None, enumeration=rows):
            await heartbeat.heartbeat_once()

    assert len(_warns(caplog, WARN_STREAM_DOWN)) == 2, \
        "reset 之后必须重新提醒：" + str(_warns(caplog, WARN_STREAM_DOWN))
