"""D338 ①：跨图（场景引用场景）的纯函数校验。

覆盖的是 `validate()` 物理上看不见的四类问题——它一次只有一张图，而 scenario 步骤的
执行语义在被引用场景的图里（设计 §7.4 + 审计 A20）。口径逐条写在
`graph.check_scenario_refs` 的 docstring，这里只钉行为。

本文件不连库：子图由 `sub_graph_of` 桩提供。这既是「纯函数」的证明（无 IO 就能验完），
也是本层可测的原因——真 DB 接线归 ③ 的保存期门，不在这里重复。

正对照口径（记忆第 21/26 条）：每条守卫都要有一条「植入即红」的用例，且分母哨要证明
`scan_nodes` 真在遍历、因子规则真在乘——否则「零 issue」只是桩没喂到东西。
"""
from __future__ import annotations

from typing import Any

from app.modules.scenario.graph import (
    CONTAINER_KINDS,
    KINDS,
    MAX_KEY_LENGTH,
    MAX_KEY_SEGMENTS,
    MAX_SUB_SCENARIO_DEPTH,
    REF_KINDS,
    REF_REQUIRED_KINDS,
    check_scenario_refs,
    scan_nodes,
    validate,
)


def wrap(*nodes: dict) -> dict:
    return {"version": 1, "nodes": list(nodes)}


def codes(issues: list[dict]) -> list[str]:
    return [i["code"] for i in issues]


def graph_of(*nodes: dict) -> dict:
    return wrap(*nodes)


def sub(children: list[dict]) -> dict:
    return {"version": 1, "nodes": children}


def by_id(mapping: dict[str, Any]):
    return lambda ref: mapping.get(ref)


# ───────────────────── ① kind 本身：单图这一端 ─────────────────────

def test_scenario_kind_is_known_and_ref_required() -> None:
    assert "scenario" in KINDS
    assert "scenario" in REF_REQUIRED_KINDS
    assert codes(validate(wrap({"key": "s1", "kind": "scenario"}))) == ["missing_ref"]
    assert codes(validate(wrap({"key": "s1", "kind": "scenario", "ref": "sc-child"}))) == []


def test_scenario_is_not_an_asset_ref_kind() -> None:
    """有意分歧（钉住现状）：scenario 不进 REF_KINDS。

    REF_KINDS 是「资产 → 谁引用了它」反查轴的分桶（export/import 的 _REF_KINDS、
    scenario_references 都按它分桶），子场景反查走场景级那条轴。有人图省事把它加进
    REF_KINDS 会让子场景 id 被当成用例 id 送去查 api_case 表——静默查不到，不报错。
    """
    assert "scenario" not in REF_KINDS
    assert "scenario" not in CONTAINER_KINDS


def test_scenario_rejects_children_and_still_validates_siblings() -> None:
    out = validate(wrap({"key": "s1", "kind": "scenario", "ref": "sc",
                         "children": [{"key": "s1.1", "kind": "sleep", "config": {"ms": 1}}]}))
    assert codes(out) == ["children_not_allowed"], out
    # 兄弟步骤照常被校验：scenario 分支不能把遍历打断
    out2 = validate(wrap({"key": "s1", "kind": "scenario", "ref": "sc"},
                         {"key": "x", "kind": "nope"}))
    assert codes(out2) == ["unknown_kind"], out2


def test_broken_graphs_never_raise() -> None:
    """与 validate 同尺：任何输入返回 issue/[]，跨图这层也不许抛。"""
    for bad in (None, [], {}, {"version": 1, "nodes": "x"},
                {"version": 1, "nodes": [None, 3, "s"]},
                {"version": 1, "nodes": [{"kind": "scenario"}]}):
        for g in (bad, {"version": 1, "nodes": [{"key": "s", "kind": "scenario", "ref": "r"}],
                        "extra": bad}):
            assert isinstance(check_scenario_refs(
                g, self_id="root", sub_graph_of=lambda _r, _sub=bad: _sub), list)


# ───────────────────── ② 环：含自引用与「不经过自己」 ─────────────────────

def test_self_reference_is_a_cycle() -> None:
    g = wrap({"key": "s1", "kind": "scenario", "ref": "A"})
    out = check_scenario_refs(g, self_id="A", sub_graph_of=by_id({"A": g}))
    assert codes(out) == ["scenario_ref_cycle"]
    assert "A" in out[0]["message"] and "s1" in out[0]["message"], "文案要给出环路径与步骤"


def test_two_hop_cycle_is_caught() -> None:
    a = wrap({"key": "go", "kind": "scenario", "ref": "B"})
    b = wrap({"key": "back", "kind": "scenario", "ref": "A"})
    out = check_scenario_refs(a, self_id="A", sub_graph_of=by_id({"A": a, "B": b}))
    assert codes(out) == ["scenario_ref_cycle"]
    assert "B" in out[0]["message"] and "A" in out[0]["message"]


def test_cycle_not_through_self_is_still_caught() -> None:
    """A→B→C→B：环不在本场景身上，A 也必须拦。

    放行只是把「跑不完」推到运行时——保存期能算出来的东西不留给运行期。
    """
    a = wrap({"key": "go", "kind": "scenario", "ref": "B"})
    b = wrap({"key": "toC", "kind": "scenario", "ref": "C"})
    c = wrap({"key": "back", "kind": "scenario", "ref": "B"})
    out = check_scenario_refs(a, self_id="A", sub_graph_of=by_id({"A": a, "B": b, "C": c}))
    assert codes(out) == ["scenario_ref_cycle"], out
    assert "C" in out[0]["message"]


def test_diamond_is_not_a_cycle() -> None:
    """A→B、A→C、B→D、C→D 是合法的：只有回到同一条路径上的祖先才算环。"""
    a = wrap({"key": "b", "kind": "scenario", "ref": "B"},
             {"key": "c", "kind": "scenario", "ref": "C"})
    b = wrap({"key": "d", "kind": "scenario", "ref": "D"})
    c = wrap({"key": "d", "kind": "scenario", "ref": "D"})
    d = wrap({"key": "sleep", "kind": "sleep", "config": {"ms": 1}})
    out = check_scenario_refs(a, self_id="A", sub_graph_of=by_id({"A": a, "B": b, "C": c, "D": d}))
    assert out == [], out


# ───────────────────── ③ 引用层数 ─────────────────────

def _chain(depth: int) -> tuple[dict, dict[str, dict]]:
    """构造引用链图集：s0 → s1 → … → s{depth}，最里层是 sleep。返回 (根图, 图字典)。"""
    mapping: dict[str, dict] = {}
    mapping["s" + str(depth)] = sub([{"key": "z", "kind": "sleep", "config": {"ms": 1}}])
    for i in range(depth, 0, -1):
        mapping["s" + str(i - 1)] = sub([{"key": "n" + str(i), "kind": "scenario",
                                          "ref": "s" + str(i)}])
    return mapping["s0"], mapping


def test_depth_limit_boundary() -> None:
    """本场景算第 1 层：3 层（root→s1→s2）合法，第 4 层（→s3）拦。"""
    assert MAX_SUB_SCENARIO_DEPTH == 3
    g3, m3 = _chain(2)
    assert check_scenario_refs(g3, self_id="root", sub_graph_of=by_id(m3)) == []
    g4, m4 = _chain(3)
    out = check_scenario_refs(g4, self_id="root", sub_graph_of=by_id(m4))
    assert codes(out) == ["scenario_ref_depth"], out
    assert "第 4 层" in out[0]["message"]


def test_depth_over_limit_does_not_cascade() -> None:
    """超限那一格不再下钻：只报最靠外的一条，否则一条链能报出一片重复 issue。"""
    _g, m = _chain(6)
    out = check_scenario_refs(m["s0"], self_id="s0", sub_graph_of=by_id(m))
    assert codes(out) == ["scenario_ref_depth"]


# ───────────────────── ④ 组合键：64 字符 / 10 段 ─────────────────────

def test_composed_key_length_overflow() -> None:
    """两张图各自合规，拼起来才溢出——这一条只有跨图才存在。"""
    parent_key, child_key = "p" * 40, "c" * 24  # 各自 40/24 字符：单图都合法
    g = wrap({"key": parent_key, "kind": "scenario", "ref": "B"})
    leaf = {"key": child_key, "kind": "sleep", "config": {"ms": 1}}
    assert validate(wrap(leaf)) == [], "子图自己必须合规，否则测的不是组合"
    assert len(parent_key) + 1 + len(child_key) == MAX_KEY_LENGTH + 1
    out = check_scenario_refs(g, self_id="A", sub_graph_of=by_id({"B": sub([leaf])}))
    assert codes(out) == ["scenario_ref_key_overflow"], out
    assert "run_step_result.step_key" in out[0]["message"]
    # 短一号就过：证明判定的是组合长度，不是恒红
    short = {"key": child_key[:-1], "kind": "sleep", "config": {"ms": 1}}
    assert check_scenario_refs(g, self_id="A", sub_graph_of=by_id({"B": sub([short])})) == []


def test_composed_key_segment_overflow() -> None:
    child_key = ".".join(["x"] * MAX_KEY_SEGMENTS)  # 单图里刚好卡在段数上限
    assert validate(wrap({"key": child_key, "kind": "sleep", "config": {"ms": 1}})) == []
    g = wrap({"key": "p", "kind": "scenario", "ref": "B"})
    b = sub([{"key": child_key, "kind": "sleep", "config": {"ms": 1}}])
    out = check_scenario_refs(g, self_id="A", sub_graph_of=by_id({"B": b}))
    assert codes(out) == ["scenario_ref_key_overflow"], out
    assert "段" in out[0]["message"]


# ───────────────────── ⑤ 组合展开量 ─────────────────────

def _loop(n: int, key: str = "L") -> dict:
    return {"key": key, "kind": "loop", "config": {"mode": "count", "max_iter": n},
            "children": [{"key": key + ".1", "kind": "sleep", "config": {"ms": 1}}]}


def test_composed_expansion_multiplies_across_the_boundary() -> None:
    """外层 loop × scenario 步骤 × 子场景内部 loop：单图各自都不超，乘起来才超。"""
    outer = {"key": "O", "kind": "loop", "config": {"mode": "count", "max_iter": 5},
             "children": [{"key": "O.s", "kind": "scenario", "ref": "B"}]}
    assert validate(wrap(outer)) == [], "外层自己合规"
    for inner_iter, expect in ((100, []), (101, ["scenario_ref_expansion"])):
        b = sub([_loop(inner_iter)])
        assert validate(b) == []
        out = check_scenario_refs(wrap(outer), self_id="A", sub_graph_of=by_id({"B": b}))
        assert codes(out) == expect, (inner_iter, out)


def test_expansion_counts_disabled_scenario_steps_too() -> None:
    """disable 是跳过不是删除：与 _check_expansion 同口径。"""
    outer = {"key": "O", "kind": "loop", "config": {"mode": "count", "max_iter": 5},
             "children": [{"key": "O.s", "kind": "scenario", "ref": "B", "disable": True}]}
    out = check_scenario_refs(wrap(outer), self_id="A",
                              sub_graph_of=by_id({"B": sub([_loop(120)])}))
    assert codes(out) == ["scenario_ref_expansion"], out


def test_expansion_multiplies_two_hops() -> None:
    """跨两层也要乘：外层 2 × B 里 3 × C 里 84 = 504 > 500。"""
    c = sub([_loop(84)])
    b = sub([_loop(3, "LB")])
    b["nodes"][0]["children"] = [{"key": "LB.s", "kind": "scenario", "ref": "C"}]
    a = wrap({"key": "O", "kind": "loop", "config": {"mode": "count", "max_iter": 2},
              "children": [{"key": "O.s", "kind": "scenario", "ref": "B"}]})
    assert validate(a) == [] and validate(b) == [] and validate(c) == []
    out = check_scenario_refs(a, self_id="A", sub_graph_of=by_id({"B": b, "C": c}))
    assert "scenario_ref_expansion" in codes(out), out
    assert "504" in [i["message"] for i in out if i["code"] == "scenario_ref_expansion"][0]


# ───────────────────── ⑥ 取不到子图 ─────────────────────

def test_unresolved_ref_is_reported() -> None:
    g = wrap({"key": "s", "kind": "scenario", "ref": "gone"})
    out = check_scenario_refs(g, self_id="A", sub_graph_of=by_id({}))
    assert codes(out) == ["scenario_ref_unresolved"], out
    assert "gone" in out[0]["message"]


def test_no_sub_graph_hook_skips_the_cross_graph_axis() -> None:
    """不传 sub_graph_of：只走单图口径，跨图四条一律不产（导出/导入按文件自洽校验）。"""
    g = wrap({"key": "s", "kind": "scenario", "ref": "A"})
    assert check_scenario_refs(g, self_id="A") == []
    assert check_scenario_refs(g, self_id="A", sub_graph_of=None) == []


# ───────────────────── ⑦ 分母哨 + 正对照 ─────────────────────

def test_scan_nodes_denominator_and_factor_rule() -> None:
    """scan_nodes 的因子规则必须与 _walk 同源：漏了这哨，上面所有乘法守卫都可能恒绿。"""
    g = wrap({"key": "top", "kind": "sleep", "config": {"ms": 1}},
             _loop(4),
             {"key": "G", "kind": "group", "children": [
                 {"key": "G.a", "kind": "scenario", "ref": "B"},
                 {"key": "G.i", "kind": "if", "config": {"branches": [
                     {"cond": "else", "children": [{"key": "G.i.1", "kind": "sleep",
                                                    "config": {"ms": 1}}]}]}}]})
    rows = {(k): (kind, ref, factor) for k, kind, ref, _p, factor in scan_nodes(g)}
    assert rows["top"] == ("sleep", "", 1)
    assert rows["L.1"] == ("sleep", "", 4), "loop 内的因子必须乘上 max_iter"
    assert rows["G.a"] == ("scenario", "B", 1)
    assert rows["G.i.1"][2] == 1, "if 分支不是循环，因子不变"
    # 畸形图静默空表（issue 归 validate）——分母为空时上面那些断言就得靠这条发现
    assert scan_nodes(None) == [] and scan_nodes({"nodes": "x"}) == []


def test_guards_fire_when_a_ref_is_injected() -> None:
    """统一正对照：同一张合规图，塞一条引用就红——证明四条守卫各自是活的。"""
    clean = wrap({"key": "a", "kind": "sleep", "config": {"ms": 1}})
    child = sub([{"key": "z", "kind": "sleep", "config": {"ms": 1}}])
    assert check_scenario_refs(clean, self_id="A", sub_graph_of=by_id({"B": child})) == []
    inject = {"key": "s", "kind": "scenario", "ref": "B"}
    assert codes(check_scenario_refs(wrap(inject), sub_graph_of=by_id({}))) == \
        ["scenario_ref_unresolved"]
    # 自引用（chain 里就有自己）
    assert codes(check_scenario_refs(wrap({"key": "s", "kind": "scenario", "ref": "A"}),
                                     self_id="A", sub_graph_of=by_id({"A": wrap(inject)}))) == \
        ["scenario_ref_cycle"]
    # 深度：把子图换成一条深链（deep 的 key 是 root/s1…s6，直接引到 s1）
    _g, deep = _chain(6)
    assert codes(check_scenario_refs(wrap({"key": "s", "kind": "scenario", "ref": "s1"}),
                                     self_id="A",
                                     sub_graph_of=by_id(deep))) == ["scenario_ref_depth"]
    # 组合展开量：外层不带循环，靠子场景内部两层循环相乘超限
    b = sub([_loop(3, "LB")])
    b["nodes"][0]["children"] = [{"key": "LB.s", "kind": "scenario", "ref": "C"}]
    out = check_scenario_refs(wrap(inject), self_id="A",
                              sub_graph_of=by_id({"B": b, "C": sub([_loop(200)])}))
    assert "scenario_ref_expansion" in codes(out), out
    # 组合键长：父 key 与子 key 各自合规、拼起来超
    long_child = {"key": "c" * 24, "kind": "sleep", "config": {"ms": 1}}
    out = check_scenario_refs(wrap({"key": "p" * 40, "kind": "scenario", "ref": "B"}),
                              self_id="A", sub_graph_of=by_id({"B": sub([long_child])}))
    assert codes(out) == ["scenario_ref_key_overflow"], out
