"""G07 JMX 解析的审计腿（jmx.py 的 `_audit` / `parse_jmx`）——纯函数，不起服务不连库。

为什么补这一份：jmx.py 是已提交代码（6bceb2f），但它一条测试都没有。前端那份
（pages/performance/PerfCreateTabs.test.tsx）测的是"界面怎么摆这份清单"，没有一条钉
"清单本身对不对"。三判定、拒绝理由、逐元素归属这些口径全留在实现里裸奔，
下一个改解析的人没有任何东西会为他变红。

钉住的三条：
① **审计行的归属**（补这份测试的直接起因）：每行 nodes 报的是它自己那个元素的
   tag/testclass/name。`push` 早先定义在 for 体内、抓的是逐轮重建的 dict——ruff B023
   报的就是这个：今天每轮都立刻调用所以不出错，谁把调用延后（攒一批再记账）就会
   整批拿到最后一轮的元素。现在 push 收在循环外、元素显式作参数传入，这条是它的回归网。
② **三判定各有其形**：认不出的元素必须拒绝（白名单制，不猜语义）；已知的"不产流量"
   元素忽略并说明为什么等价；禁用元素整块跳过。
③ **counts 由 nodes 数出来**、**没有可执行线程组就报错**——不返回一份"看着能用"的预览。
"""
from __future__ import annotations

import pytest

from app.core.errors import ApiError
from app.modules.performance.jmx import parse_jmx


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


def _group(testname: str, inner: str, *, threads: str = "5", duration: str = "10",
           scheduler: str = "true", enabled: str = "true") -> str:
    """一个线程组 + 它的 hashTree（JMX 的父子关系靠"元素后面紧跟一个 hashTree"表达）。"""
    return (
        f'    <ThreadGroup testclass="ThreadGroup" testname="{testname}" enabled="{enabled}">\n'
        f'      <boolProp name="ThreadGroup.scheduler">{scheduler}</boolProp>\n'
        f'      <stringProp name="ThreadGroup.num_threads">{threads}</stringProp>\n'
        f'      <stringProp name="ThreadGroup.duration">{duration}</stringProp>\n'
        '      <stringProp name="ThreadGroup.ramp_time">1</stringProp>\n'
        "    </ThreadGroup>\n"
        "    <hashTree>\n"
        f"{inner}"
        "    </hashTree>\n"
    )


def _el(tag: str, testname: str, *, testclass: str | None = None, enabled: str = "true",
        props: str = "") -> str:
    cls = testclass if testclass is not None else tag
    return (f'    <{tag} testclass="{cls}" testname="{testname}" enabled="{enabled}">'
            f"{props}</{tag}>\n"
            "    <hashTree />\n")


# ── ① 审计行的归属 ────────────────────────────────────────────────────────────

def test_每行审计报的是它自己那个元素而不是最后一个():
    """B023 回归网：三个兄弟元素的 name/testclass 必须与文档顺序一一对应。

    放在线程组**外面**（TestPlan 的子层）：线程组内没有 HTTP 采样器时，定时器一类
    元素会被判"线程组外的定时器无请求可附着"，那是另一条口径，会干扰这里的断言。
    如果 push 又变回闭包捕获循环变量、且调用被延后，这里会看到三行同名，立刻红。
    """
    body = (_el("ConstantTimer", "甲", props='<stringProp name="ConstantTimer.delay">1</stringProp>')
            + _el("HeaderManager", "乙")
            + _el("CookieManager", "丙"))
    pv = parse_jmx(_plan(_group("下单", "") + body), source_file="归属.jmx")
    three = [n for n in pv.nodes if n.name in ("甲", "乙", "丙")]
    assert [n.name for n in three] == ["甲", "乙", "丙"], f"审计行归属错位：{[n.name for n in three]}"
    assert [n.testclass for n in three] == ["ConstantTimer", "HeaderManager", "CookieManager"]


def test_审计行的_tag_是标签名_testclass_是属性值():
    """JMX 里 tag 与 testclass 可以不同（如 ConfigTestElement 挂 HttpDefaultsGui）。

    两列都进 JmxNode（api/performance.ts 的 JmxNode 镜像有 testclass），归属错了
    前端就没法告诉用户到底是哪个元素被拒。
    """
    body = _group("组", _el("HTTPSamplerProxy", "取样", testclass="HTTPSamplerProxy"))
    pv = parse_jmx(_plan(body), source_file="两列.jmx")
    hit = next(n for n in pv.nodes if n.name == "取样")
    assert hit.tag == "HTTPSamplerProxy"
    assert hit.testclass == "HTTPSamplerProxy"
    # source_file 是预览级字段（整份文件一个名），不在节点上——这里钉住它挂在哪一层
    assert pv.source_file == "两列.jmx"
    assert not hasattr(hit, "source_file")


# ── ② 三判定各有其形 ──────────────────────────────────────────────────────────

def test_白名单外的类被拒且点名类名():
    """不猜语义：认不出又不在忽略表里的元素必须拒绝并说出类名（静默忽略＝少压流量）。

    用 CSVDataSource 而不是 JSR223Sampler：后者在 _IGNORED 表里有明确裁定
    （"不是 HTTP 请求，跳过"），走的是忽略那条路，钉不到"白名单外→拒绝"这一支。
    """
    body = _group("组", _el("CSVDataSource", "新数据源", testclass="CSVDataSource"))
    pv = parse_jmx(_plan(body), source_file="未知.jmx")
    hit = next(n for n in pv.nodes if n.name == "新数据源")
    assert hit.verdict == "rejected"
    assert "CSVDataSource" in hit.reason or "CSV Data Source" in hit.reason


def test_已知的不产流量元素走忽略并说明为什么等价():
    """CookieManager 在忽略表里的理由要跟着行走——用户看到"已忽略"得知道凭什么叫忽略。"""
    body = _group("组", _el("CookieManager", "cookie"))
    pv = parse_jmx(_plan(body), source_file="忽略.jmx")
    hit = next(n for n in pv.nodes if n.name == "cookie")
    assert hit.verdict == "ignored"
    assert "Cookie" in hit.reason


def test_禁用元素整块忽略并说明不产生流量():
    body = _group("组", _el("ConstantTimer", "静音", enabled="false",
                            props='<stringProp name="ConstantTimer.delay">1</stringProp>'))
    pv = parse_jmx(_plan(body), source_file="禁用.jmx")
    hit = next(n for n in pv.nodes if n.name == "静音")
    assert hit.verdict == "ignored"
    assert "已禁用" in hit.reason


def test_线程组嵌在线程组里被拒():
    body = _group("外层", _group("内层", "", threads="2", duration="5"))
    pv = parse_jmx(_plan(body), source_file="嵌套.jmx")
    hit = next(n for n in pv.nodes if n.name == "内层")
    assert hit.verdict == "rejected"
    assert "嵌套" in hit.reason


def test_三判定的计数与逐行清单一字不差():
    """counts 是从 nodes 数出来的——两处不一致时前端顶栏的总数就和下面的清单互相打假。"""
    body = _group("组",
                  _el("HTTPSamplerProxy", "取样", testclass="HTTPSamplerProxy")
                  + _el("CSVDataSource", "新数据源", testclass="CSVDataSource"))
    pv = parse_jmx(_plan(body), source_file="计数.jmx")
    counted = {"supported": 0, "ignored": 0, "rejected": 0}
    for n in pv.nodes:
        counted[n.verdict] += 1
    assert pv.counts == counted
    assert sum(pv.counts.values()) == len(pv.nodes)
    # has_rejects 是 commit 阻断的开关（services.py:923），必须由 rejected 计数推出
    assert pv.has_rejects is (pv.counts["rejected"] > 0)


# ── ③ 没有可用线程组 / 线程组语义不合规 ───────────────────────────────────────

def test_没有线程组时报错而不是给一份空预览():
    with pytest.raises(ApiError) as got:
        parse_jmx(_plan(_el("CookieManager", "cookie")), source_file="空.jmx")
    assert "线程组" in got.value.message


def test_调度器没开的线程组判为拒绝并说明引擎按时间窗驱动():
    """本仓执行口径是"固定时长压测窗口"，没有 JMeter 的"跑完 N 圈即停"概念。

    钉这条是因为 _audit 与 _extract 在这里**故意不对称**：审计把这种组判 rejected，
    抽取那边仍会产出一个 JmxThreadGroup（结构照抄）。后果是预览既给出线程组又挂着
    rejected，前端因此禁用提交、后端 commit 再 409 兜底（services.py:923）。
    也就是说"能预览出来"不等于"能提交"——这条测试把 rejected 判定钉住，
    谁哪天想让调度器关闭的组蒙混过关，这里先红。
    """
    body = _group("循环组", _el("HTTPSamplerProxy", "取样", testclass="HTTPSamplerProxy"),
                  scheduler="false")
    pv = parse_jmx(_plan(body), source_file="无调度.jmx")
    hit = next(n for n in pv.nodes if n.name == "循环组")
    assert hit.verdict == "rejected"
    assert "调度器" in hit.reason
    assert pv.has_rejects is True
