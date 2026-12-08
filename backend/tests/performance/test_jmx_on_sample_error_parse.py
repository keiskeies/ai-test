"""JMX 解析层的 on_sample_error / loops 口径 —— 纯函数，不起服务不连库。

词表外值的裁定（本次审计落定）：**continue + 审计偏移说明，不 reject**。理由在生产
docstring：combo 驱动的 JMeter 写不出第六值，出现它只能来自手改/第三方生成；JMeter
运行期对不认识的失败策略就是落 continue 分支；静默 continue 才是罪，所以偏移必须进
reason 让用户看得见。这里把"收编/兜底/省略"三档各自的返回与审计文案逐字钉死——
文案是给用户的承诺，改一个字都算口径漂移。

loops 住在 ThreadGroup 的子 elementProp `ThreadGroup.main_controller` 里
（LoopController.loops / LoopController.continue_forever），三档：
continue_forever=true → -1；数字 → int；整块缺失 → -1。
"""
from __future__ import annotations

from app.modules.performance.jmx import _on_sample_error, parse_jmx
from app.modules.performance.jmx_schemas import ON_SAMPLE_ERRORS


def _plan(body: str) -> bytes:
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        '<jmeterTestPlan version="1.2" properties="5.0">\n'
        "  <hashTree>\n"
        '    <TestPlan testclass="TestPlan" testname="计划" enabled="true" />\n'
        "    <hashTree>\n"
        f"{body}"
        "    </hashTree>\n"
        "  </hashTree>\n"
        "</jmeterTestPlan>\n"
    ).encode()


def _group(testname: str, *, ose: str | None = None, loops: str | None = None,
           continue_forever: str | None = None, threads: str = "5",
           duration: str = "10", scheduler: str = "true") -> str:
    extra = ""
    if ose is not None:
        extra += f'      <stringProp name="ThreadGroup.on_sample_error">{ose}</stringProp>\n'
    ctrl = ""
    if continue_forever is not None:
        ctrl += (f'        <boolProp name="LoopController.continue_forever">'
                 f"{continue_forever}</boolProp>\n")
    if loops is not None:
        ctrl += f'        <stringProp name="LoopController.loops">{loops}</stringProp>\n'
    if ctrl:
        extra += ('      <elementProp name="ThreadGroup.main_controller"'
                  f' elementType="LoopController">\n{ctrl}      </elementProp>\n')
    return (
        f'    <ThreadGroup testclass="ThreadGroup" testname="{testname}" enabled="true">\n'
        f'      <boolProp name="ThreadGroup.scheduler">{scheduler}</boolProp>\n'
        f'      <stringProp name="ThreadGroup.num_threads">{threads}</stringProp>\n'
        f'      <stringProp name="ThreadGroup.duration">{duration}</stringProp>\n'
        '      <stringProp name="ThreadGroup.ramp_time">1</stringProp>\n'
        f"{extra}"
        "    </ThreadGroup>\n"
        "    <hashTree />\n"
    )


# ── 纯函数三档 ───────────────────────────────────────────────────────────────

def test_词表五值逐字定死_顺序也是口径():
    # 前端下拉按这个顺序摆五个中文项；元组顺序变了，前端镜像就得跟着改——先在这里红。
    assert ON_SAMPLE_ERRORS == ("continue", "startnextloop", "stopthread",
                                "stoptest", "stoptestnow")


def test_缺失空串都收continue_不记偏移():
    assert _on_sample_error(None) == ("continue", None)
    assert _on_sample_error("") == ("continue", None)
    assert _on_sample_error("   ") == ("continue", None)


def test_小写词表值原样收_不记偏移():
    assert _on_sample_error("stoptest") == ("stoptest", None)
    assert _on_sample_error("startnextloop") == ("startnextloop", None)


def test_大小写脏值归一化收编_偏移文案逐字钉死():
    got, shift = _on_sample_error("StopTest")
    assert got == "stoptest"
    assert shift == "on_sample_error 原值「StopTest」按大小写归一化收编为「stoptest」"


def test_词表外第六值_收continue加偏移说明_不reject():
    got, shift = _on_sample_error("halt_everything")
    assert got == "continue"
    assert shift == ("on_sample_error 原值「halt_everything」不在五值词表"
                     f"（{'/'.join(ON_SAMPLE_ERRORS)}），按 JMeter 运行期兜底行为视作 continue")


# ── parse_jmx：字段与审计行两头都要对上 ──────────────────────────────────────

def test_文件缺on_sample_error属性_预览continue且审计不啰嗦():
    pv = parse_jmx(_plan(_group("组")), source_file="缺省.jmx")
    assert pv.thread_groups[0].on_sample_error == "continue"
    row = next(n for n in pv.nodes if n.name == "组")
    assert row.verdict == "supported"
    assert "失败样本策略按「continue」执行" in row.reason
    assert "on_sample_error" not in row.reason  # 省略不是错误，不该有偏移碎碎念


def test_文件里的大小写脏值_入库值与审计偏移同时到位():
    pv = parse_jmx(_plan(_group("组", ose="StopThread")), source_file="脏大小写.jmx")
    assert pv.thread_groups[0].on_sample_error == "stopthread"
    row = next(n for n in pv.nodes if n.name == "组")
    assert "失败样本策略按「stopthread」执行（on_sample_error 原值「StopThread」" in row.reason


def test_词表外值不拦预览_审计行把兜底讲明白():
    # "不 reject"的可证伪形态：supported + has_rejects=False + reason 里能读到偏移。
    pv = parse_jmx(_plan(_group("组", ose="halt_everything")), source_file="第六值.jmx")
    assert pv.has_rejects is False
    assert pv.thread_groups[0].on_sample_error == "continue"
    row = next(n for n in pv.nodes if n.name == "组")
    assert row.verdict == "supported"
    assert "不在五值词表" in row.reason and "视作 continue" in row.reason


def test_loops三档_forever优先_数字收int_缺块兜底负一():
    forever = parse_jmx(_plan(_group("A", continue_forever="true", loops="9")))
    assert forever.thread_groups[0].loops == -1  # continue_forever 压过数字
    numeric = parse_jmx(_plan(_group("B", continue_forever="false", loops="7")))
    assert numeric.thread_groups[0].loops == 7
    bare = parse_jmx(_plan(_group("C")))
    assert bare.thread_groups[0].loops == -1  # 整块 main_controller 缺失 → 无限
