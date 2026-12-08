"""build_run_plan 的翻译口径 —— 老快照缺键与脏值的兜底全在这里，一条不许漂。

生产注释定的三条纪律逐条钉死：
- 缺 loops / loops=None → -1（无限，只被窗口截停）。注意 **0 不是缺省**：快照写了 0
  就原样 0（执行层 `loops > 0` 不成立 → 同样落为无限，但字段口径必须是 0，不许悄悄
  归一成 -1 让两处语义混成一团）。
- loops 数字串 "12" → int 12（JMX/JSON 快照里数字常以字符串形态出现）。
- on_sample_error 词表外（含大小写脏值）→ continue。翻译层**不做大小写归一化**——
  那是 jmx 解析层的职责（归一化必须伴随审计偏移说明）；走到执行翻译的脏值已经是
  "手改库"级别的异常，兜底 continue 而不猜语义。
"""
from __future__ import annotations

from app.modules.performance.executor_map import build_run_plan
from app.modules.performance.jmx_schemas import ON_SAMPLE_ERRORS


def _raw(**over) -> dict:
    g = {"name": "组", "threads": 2, "ramp_seconds": 0, "duration_seconds": 1,
         "samplers": [{"name": "S1", "method": "GET", "url": "http://x.test/a"}]}
    g.update(over)
    return g


def _pool(g: dict):
    return build_run_plan([g], []).pools[0]


def test_老快照缺loops与on_sample_error键_兜底负一与continue() -> None:
    # 0099 之前入库的 thread_groups 快照根本没有这两个键（_raw 基座就是那个形状）。
    p = _pool(_raw())
    assert p.loops == -1
    assert p.on_sample_error == "continue"


def test_loops键为None等价缺键_数字串按int收() -> None:
    assert _pool(_raw(loops=None)).loops == -1
    assert _pool(_raw(loops="12")).loops == 12  # JSON 快照里的数字串照收
    assert _pool(_raw(loops=3)).loops == 3


def test_loops零是显式值_原样保留不归一成无限() -> None:
    # 0 ≠ 缺省。执行层 `loops > 0` 不成立所以行为同无限，但翻译层不许改写事实值。
    assert _pool(_raw(loops=0)).loops == 0


def test_五值词表在翻译层原样通过() -> None:
    for v in ON_SAMPLE_ERRORS:
        assert _pool(_raw(on_sample_error=v)).on_sample_error == v


def test_词表外脏值一律落continue_含大小写脏值不归一化() -> None:
    # "StopThread" 不在词表：解析层才负责小写收编（带审计说明），翻译层兜底 continue。
    # 变异把 `raw_ose in ON_SAMPLE_ERRORS` 的守卫摘掉 → 这里全红（词表外值灌进执行层）。
    assert _pool(_raw(on_sample_error="")).on_sample_error == "continue"
    assert _pool(_raw(on_sample_error=None)).on_sample_error == "continue"
    assert _pool(_raw(on_sample_error="halt_everything")).on_sample_error == "continue"
    assert _pool(_raw(on_sample_error="StopThread")).on_sample_error == "continue"


def test_多池各带各的策略与loops_互不串门() -> None:
    plan = build_run_plan(
        [_raw(name="A", loops=2, on_sample_error="stopthread"),
         _raw(name="B", loops=-1, on_sample_error="stoptestnow")], [])
    a, b = plan.pools
    assert (a.name, a.loops, a.on_sample_error) == ("A", 2, "stopthread")
    assert (b.name, b.loops, b.on_sample_error) == ("B", -1, "stoptestnow")
