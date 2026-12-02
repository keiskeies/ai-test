"""D393 场景参数化变量 · RANDOM（§178.5；D352 的 RANDOM 腿，无状态、变量轴、seed-once）。

本文件是 `backend/tests/test_d393_random.py` 的草稿（①-safe、放 `.tmp/` 不碰在飞的 D392 ①）。
D392 ① 落地后照抄进 `backend/tests/`。腿分三类（对齐 D391 COUNTER 的纪律，减掉 COUNTER 独有
的「行为腿」——RANDOM 无状态、无 h_foreach 推进）：

- **纯函数腿**：`unpack_random`/`expand_random_vars` 行为契约（3 格打包串 maxsplit=2 尾余、
  非整/段数不足响亮 ValueError、seed-once 同 seed 恒同值、无预留键、不碰 counter 键、幂等）。
  逻辑已在 `.tmp/d393_draft_random.py` 独立自证全绿；本处是「搬进 vars.py 后走真 import」的同一份断言。
- **接线腿（第 13 道「写入→读取」）**：`orchestration.py` 两个 run 装配点各调一次
  `expand_random_vars`（＝2）、且从权威 `app.shared.vars` 导入；COUNTER 那两条装配点未被碰掉。
  摘掉任一处/改本地第二份实现必红。
- **rerun 不喂腿**：单步重跑 (B)（`runner.py`）`expand_random_vars` 调用数＝0（重跑一行不按场景
  重抽随机值，同 D392 `tree_dataset` 的 (B) 不喂那格；rerun 走 `vars_snapshot` 既有路径）。
"""
from __future__ import annotations

import ast
import pathlib

from app.shared.vars import (
    CTR_PREFIX,
    Rnd,
    expand_ctr_vars,
    expand_random_vars,
    pack_random,
    unpack_random,
)

BACKEND = pathlib.Path(__file__).resolve().parents[1]
ORCH = BACKEND / "app" / "modules" / "scenario" / "orchestration.py"
VARS = BACKEND / "app" / "shared" / "vars.py"
RUNNER = BACKEND / "app" / "modules" / "scenario" / "engine" / "runner.py"


# ── 纯函数腿：3 格打包串 + seed-once + 无预留键的行为契约 ─────────────────


def test_unpack_random_roundtrip_and_format_with_colon():
    assert unpack_random(pack_random(0, 9)) == Rnd(0, 9, "")
    assert pack_random(5, 7) == "5:7:", "空 format 保留尾分隔符（区别 3 格 format 空 vs 2 格旧串）"
    assert unpack_random("5:7:") == Rnd(5, 7, "")
    # format 可含分隔符 ':'（如 a:b:c）：maxsplit=2 保证整段归 format、不误切
    assert unpack_random(pack_random(0, 3, "a:b:c")) == Rnd(0, 3, "a:b:c")
    # 数值格可负、可 0
    assert unpack_random(pack_random(-5, 1)) == Rnd(-5, 1, "")
    # 宽容腿：2 格旧/手改串（无尾分隔符）补 format=""
    assert unpack_random("1:3") == Rnd(1, 3, "")


def test_unpack_random_malformed_raises_loudly():
    # 格式错**响亮失败**（不静默吞、不编默认值，同 unpack_ctr）
    for bad in ("notapack", "5", "5.0:7:", "x:3:", ""):
        try:
            unpack_random(bad)
        except ValueError:
            pass
        else:
            raise AssertionError(f"unpack_random {bad!r} 该抛 ValueError（段数/数值格非法）")
    for bad in ("notapack", "5", "x:3:"):
        try:
            expand_random_vars({"r": bad}, {"r": "random"}, seed="s")
        except ValueError:
            pass
        else:
            raise AssertionError(f"expand_random_vars {bad!r} 该抛 ValueError（格式错未响亮）")


def test_expand_random_seed_once_stable_and_in_range():
    s = expand_random_vars({"r": "5:10"}, {"r": "random"}, seed="X")
    assert set(s) == {"r"}, f"random 无预留键：只改普通键、不造任何随机预留键，实得 {s}"
    assert 5 <= int(s["r"]) <= 10, s
    # seed-once（变量轴口径）：同 seed 同 name 恒同值＝run 内恒定、不逐 occurrence 重抽
    again = expand_random_vars({"r": "5:10"}, {"r": "random"}, seed="X")
    assert again["r"] == s["r"], "同 seed 同 name 必须恒同值（seed-once，run 内不重抽）"
    # 不同 seed（＝不同 run_id）大概率不同值：只钉「存在不同值」、不钉具体值
    different = {expand_random_vars({"r": "0:99"}, {"r": "random"}, seed=sid)["r"]
                 for sid in ("a", "b", "c", "d", "e")}
    assert len(different) > 1, f"跨 seed 全撞同一个值＝seed 没起作用，实得 {different}"


def test_expand_random_no_cross_interference_with_ctr():
    # random expander 不碰 counter 键、不造 __ctr_（护住 D391 那格）
    r = expand_random_vars({"r": "5:10", "c": "1:9:1:"}, {"r": "random", "c": "counter"}, seed="s")
    assert [k for k in r if k.startswith(CTR_PREFIX)] == [], "random expander 不得造 __ctr_"
    assert r["c"] == "1:9:1:", "random expander 不得动 counter 的普通键活值"
    # 反向：ctr expander 不碰 random 键、不造随机预留键（护 D391 :105 正对照形状）
    c = expand_ctr_vars({"r": "5:10", "c": "1:9:1:"}, {"r": "random", "c": "counter"})
    assert c["r"] == "5:10", "ctr expander 不得动 random 键"
    assert [k for k in c if k.startswith(CTR_PREFIX)] == ["__ctr_c"], c
    # 幂等无副作用：返回新 dict、不改入参（同 expand_ctr_vars 纪律）
    src = {"r": "5:10"}
    expand_random_vars(src, {"r": "random"}, seed="s")
    assert src == {"r": "5:10"}, "expand_random_vars 不得改入参"


def test_expand_random_none_or_empty_is_noop():
    src = {"r": "5:10", "a": "1"}
    assert expand_random_vars(src, None, seed="s") == {"r": "5:10", "a": "1"}
    assert expand_random_vars(src, {}, seed="s") == {"r": "5:10", "a": "1"}
    assert src == {"r": "5:10", "a": "1"}
    # 类型表指了个值层没有的键：不造值、跳过（同 expand_ctr_vars 纪律）
    assert expand_random_vars({}, {"ghost": "random"}, seed="s") == {}


# ── 接线腿（第 13 道「写入→读取」）：var_types 存了 random 就得有读点 ─────────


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


def test_orchestration_dispatches_random_at_both_run_paths():
    # 两个 run 装配点（debug/快照支 + 手动支）各调用一次；期望「2」从操作推——
    # 摘掉任一处读数变 1、导入改名/搬本地第二份实现变 0，都红。
    calls = _call_sites_of(ORCH, "expand_random_vars")
    assert calls == 2, f"orchestration.py 调 expand_random_vars {calls} 次，应为 2（两个 run 装配点）"
    assert "expand_random_vars" in _imports_from(ORCH, "app.shared.vars"), \
        "orchestration.py 不再从 app.shared.vars 导入 ⇒ 权威变了"
    # COUNTER 两条装配点未被本刀碰掉（本刀只加 RANDOM、同路共 var_types）
    assert _call_sites_of(ORCH, "expand_ctr_vars") == 2, "COUNTER 装配点被动了（本刀只该加 RANDOM）"
    src = ORCH.read_text(encoding="utf-8-sig")
    assert "variables = expand_random_vars(variables, dict(_vt or {}), seed=run_id)" in src, \
        "快照支没喂 expand_random_vars"
    assert "variables = expand_random_vars(variables, dict(scen.var_types or {}), seed=run_id)" in src, \
        "手动支没喂 expand_random_vars"


def test_rerun_path_does_not_reseed_random():
    # 单步重跑 (B)（runner.py）不喂 random：重跑一行不该按场景重抽随机值（同 D392 tree_dataset
    # 的 (B) 不喂那格；rerun 走 vars_snapshot 既有路径，random 值随快照稳定重现、不重抽）。
    assert _call_sites_of(RUNNER, "expand_random_vars") == 0, \
        "runner.py 不该调 expand_random_vars（rerun 不重抽随机值，钉『不喂』这一格）"


def test_random_positive_control_probe_discriminates():
    # 同一个 _call_sites_of 探测器在「定义处」vs「派发处」给出不同读数 ⇒ 分子口径不是死的。
    # vars.py 只**定义** expand_random_vars、从不自己裸调用 ⇒ 0；orchestration.py 在两个装配点调用 ⇒ 2。
    assert _call_sites_of(VARS, "expand_random_vars") == 0, "权威 vars.py 把定义误数成调用 ⇒ 口径本身是死的"
    assert _call_sites_of(ORCH, "expand_random_vars") == 2
    assert _call_sites_of(ORCH, "expand_random_vars") != 1, "摘一个装配点仍判 2 ⇒ 接线恒假"
