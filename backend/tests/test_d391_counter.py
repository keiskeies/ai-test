"""D391 场景参数化变量 · 第二刀：COUNTER（§178.5；D352 的 COUNTER 腿，线程内/按 run 游标）。

MeterSphere 的类型化变量五种（CONSTANT/LIST/CSV/COUNTER/RANDOM）。第一刀已落无状态 LIST
（`expand_list_vars`，test_d352_list_vars.py）；本刀落**有状态** COUNTER：4 格配置
（start/end/increment/format）整包编码进值层一个字符串，`var_types[名]=="counter"`，装配期
seed、场景内 foreach 循环每轮推进，随 run 消亡（线程内/按 run，非全局跨 run）。

两键分工（reader-seam，防「存了不读」假绿）：
- **普通键 `ctx.vars[名]`＝活计数器值**（str）：装配期 `expand_ctr_vars` seed 成 str(start)；
  `${名}` 走 `render` 纯查普通键（context.py:130-134）才读得到。值若藏进预留键，`${名}` 会
  渲染出 4 格配置串本身（"1:3:1:"）而非计数＝假绿的精确形状。
- **预留键 `ctx.vars["__ctr_"+名]`＝4 格配置串**：handler 推进时读它拿 start/end/increment。
  config（配置）与 value（活值）分住两键、互不污染。

推进粒度＝per-iteration（enclosing foreach 每轮一次，迭代内定值）；嵌套 foreach 各自只推进
**绑到本层**的 counter（`config.counters`，每个 counter 只绑一个循环）⇒ 不共享游标、不双推。

腿分四类（对齐 D353/D352 的「纯函数腿＋接线腿＋行为腿＋正对照」纪律）：
- **纯函数腿**：`unpack_ctr`/`ctr_next`/`expand_ctr_vars` 的行为契约（7 不变式＋两键 seed＋响亮
  ValueError＋非 counter 键原样带过不造 `__ctr_`）。
- **接线腿（第 13 道「写入→读取」）**：`orchestration.py` 两个 run 装配点确实调用
  `expand_ctr_vars`、且从权威 `app.shared.vars` 导入——摘掉任一处/改本地第二份实现这里必红。
- **行为腿**：驱动**真** `h_foreach`（reset-on-entry＋advance-after-body 两行契约），单层
  [1,2,3]、嵌套外 3×内 2 → 外层 [1,2,3]／内层 [1,2,1,2,1,2]（钉「不双推」）。
- **正对照**：同一个 AST 探测器在「定义处」读数 0、在「派发处」读数 2，且摘一个派发点变 1。
"""
from __future__ import annotations

import ast
import json
import pathlib

from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import BranchResult, h_foreach
from app.shared.vars import CTR_PREFIX, Ctr, ctr_next, expand_ctr_vars, pack_ctr, unpack_ctr

BACKEND = pathlib.Path(__file__).resolve().parents[1]
ORCH = BACKEND / "app" / "modules" / "scenario" / "orchestration.py"
VARS = BACKEND / "app" / "shared" / "vars.py"


# ── 纯函数腿：4 格打包串 + 有界推进 + 两键 seed 的行为契约 ─────────────────

def _drive(cfg_str: str, rounds: int) -> list[str]:
    """用 shipped 的 unpack_ctr/ctr_next 驱动 N 轮（JMeter `__counter`：推进前取值、有界锁 end）。"""
    c = unpack_ctr(cfg_str)
    cur = c.start
    out: list[str] = []
    for _ in range(max(0, rounds)):
        out.append(str(cur))
        cur = ctr_next(cur, c.end, c.increment)
    return out


def test_ctr_next_bounded_and_directions():
    # 7 不变式（与 .tmp 机 spec 对齐，走 shipped 函数）：
    assert _drive("1:3:1:", 3) == ["1", "2", "3"], _drive("1:3:1:", 3)
    assert _drive("1:3:1:", 10) == ["1", "2", "3", "3", "3", "3", "3", "3", "3", "3"]  # 有界锁 end
    assert _drive("5:7:3:", 4) == ["5", "7", "7", "7"], "越上界不能吐 8（有界口径）"
    assert _drive("5:1:-1:", 7) == ["5", "4", "3", "2", "1", "1", "1"], "倒计数到 end=1 锁死"
    assert _drive("4:9:0:", 5) == ["4", "4", "4", "4", "4"], "inc==0 恒值"
    assert _drive("1:3:1:", 0) == [], "无循环＝不推进任何值"
    assert _drive("7:7:1:", 3) == ["7", "7", "7"], "start==end 恒值"


def test_ctr_pack_unpack_roundtrip_and_format_with_colon():
    assert unpack_ctr(pack_ctr(1, 9, 1, "第{v}轮")) == Ctr(1, 9, 1, "第{v}轮")
    assert pack_ctr(5, 7, 3) == "5:7:3:", "空 format 保留尾分隔符（区别 4 格 format 空 vs 3 格旧串）"
    assert unpack_ctr("5:7:3:") == Ctr(5, 7, 3, "")
    # format 可含分隔符 ':'（如 a:b:c）：maxsplit=3 保证整段归 format、不误切
    assert unpack_ctr(pack_ctr(0, 3, 1, "a:b:c")) == Ctr(0, 3, 1, "a:b:c")
    # 数值格可负、可 0
    assert unpack_ctr(pack_ctr(5, 1, -1)) == Ctr(5, 1, -1, "")
    assert unpack_ctr(pack_ctr(4, 9, 0)) == Ctr(4, 9, 0, "")
    # 宽容腿：3 格旧/手改串（无尾分隔符）补 format=""
    assert unpack_ctr("1:3:1") == Ctr(1, 3, 1, "")


def test_ctr_malformed_pack_raises_loudly():
    # expand_ctr_vars / unpack_ctr 对格式错都**响亮失败**（不静默吞、不编默认值）
    for bad in ("notapack", "1:2", "1.0:3:1:", "x:3:1:", ""):
        try:
            expand_ctr_vars({"c": bad}, {"c": "counter"})
        except ValueError:
            pass
        else:
            raise AssertionError(f"expand_ctr_vars {bad!r} 该抛 ValueError（格式错未响亮）")
    for bad in ("", "1", "1:3", "1::1"):
        try:
            unpack_ctr(bad)
        except ValueError:
            pass
        else:
            raise AssertionError(f"unpack_ctr {bad!r} 该抛 ValueError（段数/数值格非法）")


def test_expand_ctr_vars_seeds_two_keys_and_ignores_non_counter():
    s = expand_ctr_vars({"c": "1:9:1:"}, {"c": "counter"})
    assert s["c"] == "1", "普通键活值须 seed 成 str(start)"
    assert s["__ctr_c"] == "1:9:1:", "预留键须存 4 格配置串（h_foreach 读它推进）"
    assert set(s) == {"c", "__ctr_c"}, s
    # 倒计数负格如实 seed
    got2 = expand_ctr_vars({"cd": "5:1:-1:"}, {"cd": "counter"})
    assert got2["cd"] == "5" and got2["__ctr_cd"] == "5:1:-1:", got2
    # 非 counter 键（list/random/csv/未标）原样带过、**不造任何 __ctr_**（护住 LIST 正对照形状）
    n = expand_ctr_vars({"L": "a,b", "r": "x", "csv": "1,2", "plain": "v", "c": "1:3:1:"},
                        {"L": "list", "r": "random", "csv": "csv", "plain": "", "c": "counter"})
    assert n["L"] == "a,b" and n["r"] == "x" and n["csv"] == "1,2" and n["plain"] == "v"
    assert n["c"] == "1" and n["__ctr_c"] == "1:3:1:"
    assert [k for k in n if k.startswith(CTR_PREFIX)] == ["__ctr_c"], \
        f"非 counter 键不得造预留键，多出 {[k for k in n if k.startswith(CTR_PREFIX)]}"
    # 幂等无副作用：返回新 dict、不改入参（同 expand_list_vars 纪律）
    src = {"c": "1:9:1:"}
    expand_ctr_vars(src, {"c": "counter"})
    assert src == {"c": "1:9:1:"}, "expand_ctr_vars 不得改入参"
    assert expand_ctr_vars({"a": "1"}, None) == {"a": "1"}
    assert expand_ctr_vars({"a": "1"}, {}) == {"a": "1"}


# ── 接线腿（第 13 道「写入→读取」）：var_types 存了 counter 就得有读点 ─────────

def _call_sites_of(p: pathlib.Path, name: str) -> int:
    """该文件以裸名字 `name(...)` 调用过的次数（属性调用与字符串里的名字都不算）。"""
    tree = ast.parse(p.read_text(encoding="utf-8-sig"))
    return sum(
        1 for n in ast.walk(tree)
        if isinstance(n, ast.Call) and isinstance(n.func, ast.Name) and n.func.id == name
    )


def _imports_from(p: pathlib.Path, module: str) -> set[str]:
    tree = ast.parse(p.read_text(encoding="utf-8-sig"))
    out: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module == module:
            out |= {a.name for a in node.names}
    return out


def test_orchestration_dispatches_ctr_at_both_run_paths():
    # 两个 run 装配点（debug/快照支 + 手动支）各调用一次；期望「2」从操作推——
    # 摘掉任一处读数变 1、导入改名/搬本地第二份实现变 0，都红。
    calls = _call_sites_of(ORCH, "expand_ctr_vars")
    assert calls == 2, f"orchestration.py 调 expand_ctr_vars {calls} 次，应为 2（两个 run 装配点）"
    imported = _imports_from(ORCH, "app.shared.vars")
    assert "expand_ctr_vars" in imported, "orchestration.py 不再从 app.shared.vars 导入 ⇒ 权威变了"
    # COUNTER 与 LIST 同路共用一份 var_types，且 LIST 那两条读点未被本刀碰掉
    assert _call_sites_of(ORCH, "expand_list_vars") == 2, "LIST 装配点被动了（本刀只该加 COUNTER）"
    src = ORCH.read_text(encoding="utf-8-sig")
    assert '"var_types" in snap' in src, "debug 路径缺「旧快照回落保存行」判据"
    assert "variables = expand_ctr_vars(variables, dict(_vt or {}))" in src, "快照支的 _vt 没喂 expand_ctr_vars"
    assert "variables = expand_ctr_vars(variables, dict(scen.var_types or {}))" in src, "手动支没喂 expand_ctr_vars"


def test_ctr_positive_control_probe_discriminates():
    # 同一个 _call_sites_of 探测器在「定义处」vs「派发处」给出不同读数 ⇒ 分子口径不是死的。
    # vars.py 只**定义** expand_ctr_vars、从不自己裸调用 ⇒ 0；orchestration.py 在两个装配点调用 ⇒ 2。
    assert _call_sites_of(VARS, "expand_ctr_vars") == 0, "权威 vars.py 把定义误数成调用 ⇒ 口径本身是死的"
    assert _call_sites_of(ORCH, "expand_ctr_vars") == 2
    assert _call_sites_of(ORCH, "expand_ctr_vars") != 1, "摘一个装配点仍判 2 ⇒ 接线恒假"


# ── 行为腿：驱动**真** h_foreach 的两行契约（reset-on-entry + advance-after-body）────

def _mk_ctx(vars: dict, var_types: dict) -> ExecutionContext:
    # 装配读点就是把 expand_ctr_vars 的产物喂给 ctx（orchestration.py:262 run_graph(variables=…) 同形）。
    return ExecutionContext(db=None, bus=None, run_id="run-d391", project_id="p1",
                           base_vars=expand_ctr_vars(vars, var_types))


def _ctr_node(key: str, list_var: str, item_var: str, counters: list[str]) -> dict:
    return {"id": key, "key": key, "kind": "foreach",
            "config": {"list_var": list_var, "item_var": item_var, "counters": counters}}


async def test_single_loop_advances_bound_counter_per_iteration():
    ctx = _mk_ctx({"A": "1:9:1:"}, {"A": "counter"})
    ctx.vars["items"] = json.dumps([0, 1, 2])
    seen: list[str] = []

    async def run_children(nodes, parent_key=None, *, in_loop=False, run_lists=None):
        seen.append(ctx.vars["A"])  # 本轮子树看到推进前的值
        return BranchResult("pass", False, [], None)

    out = await h_foreach(_ctr_node("f", "items", "it", ["A"]), ctx, run_children=run_children)
    assert out.status == "pass", out.message
    assert seen == ["1", "2", "3"], f"单层 3 轮 start=1/inc=1 必须逐轮 1/2/3，实得 {seen}"


async def test_nested_loops_advance_each_bound_counter_without_double_advance():
    # 外 3 轮 × 内 2 轮，外层绑 A、内层绑 B：外层 A=[1,2,3]（外推 3 次）、内层 B=[1,2,1,2,1,2]
    # （每外轮内推 2 次、共 6 次、**不是** 3+6=9 那次「共享游标」假绿）。
    ctx = _mk_ctx({"A": "1:9:1:", "B": "1:9:1:"}, {"A": "counter", "B": "counter"})
    ctx.vars["items"] = json.dumps([0, 1, 2])      # 外层 3 行
    ctx.vars["subitems"] = json.dumps([0, 1])      # 内层 2 行
    seen_a: list[str] = []
    seen_b: list[str] = []

    inner_node = _ctr_node("g", "subitems", "it2", ["B"])

    async def inner_body(nodes, parent_key=None, *, in_loop=False, run_lists=None):
        seen_b.append(ctx.vars["B"])
        return BranchResult("pass", False, [], None)

    async def outer_body(nodes, parent_key=None, *, in_loop=False, run_lists=None):
        seen_a.append(ctx.vars["A"])
        inner_out = await h_foreach(inner_node, ctx, run_children=inner_body)
        return BranchResult(inner_out.status, False, [inner_out], None)

    outer_node = _ctr_node("f", "items", "it", ["A"])
    res = await h_foreach(outer_node, ctx, run_children=outer_body)
    assert res.status == "pass", res.message
    assert seen_a == ["1", "2", "3"], f"外层 A 应走 [1,2,3]（各外轮 reset 后推进），实得 {seen_a}"
    assert seen_b == ["1", "2", "1", "2", "1", "2"], \
        f"内层 B 应走 [1,2,1,2,1,2]（每外轮内 reset 归 start），实得 {seen_b}（共享游标假绿会走 1..6）"


async def test_unbound_foreach_does_not_touch_counters():
    # 未绑 counters 的 foreach＝原样不动（既有场景零变化、零副作用）
    ctx = _mk_ctx({"A": "1:9:1:"}, {"A": "counter"})
    ctx.vars["items"] = json.dumps([0, 1, 2])
    seen: list[str] = []

    async def run_children(nodes, parent_key=None, *, in_loop=False, run_lists=None):
        seen.append(ctx.vars["A"])
        return BranchResult("pass", False, [], None)

    out = await h_foreach(_ctr_node("f", "items", "it", []), ctx, run_children=run_children)
    assert out.status == "pass"
    assert seen == ["1", "1", "1"], f"未绑 counter 时活值须恒 start（不推进），实得 {seen}"
