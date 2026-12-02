"""D352 场景参数化变量 · 第一刀：无状态 LIST 展开（§178.5 / §210.34 裁定口径）。

MeterSphere 的类型化变量有五种（CONSTANT/LIST/CSV/COUNTER/RANDOM）。本仓只有常量层；
§178.5 裁定把存储放在新增的 `Scenario.var_types`（JSON 列，值仍存 `variables`），第一刀
只做**无状态**的 LIST：run 装配期把逗号串 `k` 切成 `k_1…k_n`（1 起，与 MS 下标一致）。
COUNTER/RANDOM/CSV 各有自己的读点（counter→expand_ctr_vars D391、random→expand_random_vars
D393、csv→tree_dataset D392），本条只测无状态 LIST 展开、不冒充其余三条腿。

腿分三类（对齐 D353 的「纯函数腿＋运行接线腿＋正对照」纪律）：

- **纯函数腿**（`expand_list_vars` 的行为契约）：LIST 加法展开、逐段 strip 丢空段、
  空/全空不加下标键、非 list 类型一律不动、None/空 var_types 零变化、指向不存在的键不造值。
- **接线腿（第 13 道差集「写入→读取」）**：`services.py` 把 `var_types` 存进场景行，
  但存了不读＝死列——本条钉住「`orchestration.py` 确实在两个 run 装配点**调用**了
  `expand_list_vars`，且是从权威 `app.shared.vars` 导入的」，不是本地第二份实现。
  摘掉任一处调用点（把能力关掉）这里必然红。
- **快照回落腿**：debug 路径「旧快照没有 `var_types` 键时回落到保存行」的判据
  （与 `common_assertions` 同款），钉住字面 `"var_types" in snap`，别让旧部署的快照把
  类型层静默丢掉。

变异自证：接线腿的期望（调用点＝2）是从「操作」推的——摘掉一个调用点读数变 1、
导入改名/搬到本地变 0，两条方向都会红；纯函数腿各喂一个判别输入（加法 vs 替换、
strip 与否、空段丢弃）。
"""
from __future__ import annotations

import ast
import pathlib

from app.shared.vars import expand_list_vars

BACKEND = pathlib.Path(__file__).resolve().parents[1]
ORCH = BACKEND / "app" / "modules" / "scenario" / "orchestration.py"

# ── 纯函数腿：LIST 展开的行为契约 ─────────────────────────────────────────

def test_list_expands_additive_and_keeps_base_name():
    out = expand_list_vars({"k": "a,b,c"}, {"k": "list"})
    # 加法不是替换：基名 k 原样保留（＝那条逗号串本身，可被 ${k} 引用），另加 k_1…k_3
    assert out["k"] == "a,b,c", out
    assert out["k_1"] == "a" and out["k_2"] == "b" and out["k_3"] == "c", out
    assert set(out) == {"k", "k_1", "k_2", "k_3"}, out


def test_list_strips_segments_and_drops_blanks():
    out = expand_list_vars({"k": " a , ,b,"}, {"k": "list"})
    # 逐段 strip；空段丢弃；尾随逗号不产生第 4 段
    assert out["k_1"] == "a" and out["k_2"] == "b", out
    assert "k_3" not in out and "k_4" not in out, out


def test_empty_and_all_blank_add_no_indexed_keys():
    for value in ("", ",,"):
        out = expand_list_vars({"k": value}, {"k": "list"})
        assert out["k"] == value, (value, out)  # 基名保留
        assert [k for k in out if k.startswith("k_") and k[2:].isdigit()] == [], (value, out)


def test_non_list_types_are_untouched():
    # 本刀只认 "list"：counter（读走 expand_ctr_vars，D391）/random（读走 expand_random_vars，
    # D393）/csv（读走 tree_dataset，D392）各有自己的读点，本函数（LIST 展开器）一律只透传
    # 不碰；未知类型（如 "list??"）不展开、存了不读。
    out = expand_list_vars(
        {"c": "1", "r": "x", "csv": "a,b", "weird": "z"},
        {"c": "counter", "r": "random", "csv": "csv", "weird": "list??"},
    )
    assert out == {"c": "1", "r": "x", "csv": "a,b", "weird": "z"}, out
    assert "c_1" not in out and "csv_1" not in out, out


def test_none_or_empty_var_types_is_noop_and_fresh_dict():
    src = {"k": "v", "n": "3"}
    out1 = expand_list_vars(src, None)
    out2 = expand_list_vars(src, {})
    assert out1 == {"k": "v", "n": "3"} and out2 == {"k": "v", "n": "3"}
    # 返回新 dict、不共享入参（改产物不污染入参）
    assert out1 is not src and out2 is not src
    out1["k"] = "mutated"
    assert src["k"] == "v", "入参被改写了（expand 必须返回新 dict）"
    # 契约是 dict[str, str]：非字符串值被 str() 归一（防御性，真实 variables 已是字符串）
    assert expand_list_vars({"a": 1}, None) == {"a": "1"}


def test_type_pointing_at_absent_key_is_skipped():
    # 类型表指了个变量层没有的键：不造值、不抛，静默跳过
    out = expand_list_vars({"k": "a,b"}, {"ghost": "list", "k": "list"})
    assert "ghost" not in out and "ghost_1" not in out, out
    assert out["k"] == "a,b" and out["k_1"] == "a" and out["k_2"] == "b", out


# ── 接线腿（第 13 道差集）：var_types 存了就要有读点，不是死列 ─────────────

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


def test_orchestration_dispatches_the_type_layer_at_both_run_paths():
    # 两个 run 装配点（debug/快照路径 + 手动路径）各调用一次；期望「2」从操作推——
    # 摘掉任一处（把 LIST 能力关掉）读数变 1，导入改本地第二份实现（不从权威导入）变 0，都红。
    calls = _call_sites_of(ORCH, "expand_list_vars")
    assert calls == 2, f"orchestration.py 调 expand_list_vars {calls} 次，应为 2（两个 run 装配点）"
    imported = _imports_from(ORCH, "app.shared.vars")
    assert "expand_list_vars" in imported, (
        "orchestration.py 不再从 app.shared.vars 导入 expand_list_vars ⇒ 词法/行为搬到本地，权威变了"
    )


def test_debug_path_falls_back_to_saved_row_for_old_snapshots():
    # 旧快照没有 `var_types` 键时必须回落到保存行（与 common_assertions 同款判据）：
    # 摘掉这个回落＝旧部署的快照把类型层静默丢掉。钉住字面判据，不是同名概念。
    src = ORCH.read_text(encoding="utf-8-sig")
    assert '"var_types" in snap' in src, (
        "debug 路径缺「旧快照回落保存行」的 `\"var_types\" in snap` 判据 ⇒ 旧快照把类型层丢了"
    )
    # 正对照：这条判据确实挂在展开那一支上（紧邻 expand_list_vars 调用），不是浮在别处的死字面。
    assert 'variables = expand_list_vars(variables, dict(_vt or {}))' in src, (
        "快照回落的 `_vt` 没有喂进 expand_list_vars ⇒ 回落接错了地方"
    )


# ── 正对照：尺子自检（摘点/改导入/挪字面都会红，而不是恒真） ──────────────

def test_positive_control_the_wiring_legs_red_when_weakened():
    authority = BACKEND / "app" / "shared" / "vars.py"
    # 权威只**定义** expand_list_vars、从不自己调用 ⇒ 对它读「裸名字调用点」应为 0；
    # 若这里读到 >0 说明把「定义 / import / 字符串提及」误数成了「调用」（分子口径错）。
    assert _call_sites_of(authority, "expand_list_vars") == 0, (
        "权威 vars.py 里把定义/引用误数成了调用 ⇒ _call_sites_of 的口径本身是死的"
    )
    # 正对照必须与阴性项**同一探测器**：同一个 _call_sites_of，在「存了不读」的反面上给出
    # 非 0 读数。orchestration 确实在两个装配点调用 ⇒ 2（与接线腿同值）。两者差 2 ⇒ 探测器
    # 能区分「定义/导入」与「真的调用」，接线腿的 2 才有判别力。
    assert _call_sites_of(ORCH, "expand_list_vars") == 2
    # 变异三：把接线判据的期望改小（模拟「摘掉一个装配点」）⇒ 探测腿必须给出不同读数
    assert _call_sites_of(ORCH, "expand_list_vars") != 1, "摘一个调用点后仍判 2 ⇒ 接线恒假"
