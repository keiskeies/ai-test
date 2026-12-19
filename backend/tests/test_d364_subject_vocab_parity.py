"""D364：`subject_type` 三簇词表的消费者必须与各自域内的权威集合**相等**。

测绘结论（台账 §189.2，34 份词表定义全量面扫过）：这不是「一份词表的 4 处抄本」，
而是三簇语义不同的轴，各自 2~4 份手抄，且**互不相等**——所以本文件钉三条独立腿，
不引入 `app/shared/SUBJECT_TYPES`：并集会造出「计划能收 perf_case 但计划状态机没人算它」
那种谎（§177.4 的同名不同轴病灶）。

权威（各自域内，共三条）：
  A = testplan/schemas.py:PLAN_LINK_SUBJECT_TYPES  —— 可排进计划的对象
  R = scenario/graph.py:REF_KINDS                  —— 步骤「缺 ref 就没得跑」的资产 kind
  E = execution/services.py:SUBJECT_TYPE_PATTERN    —— run 会写、可被统计/筛选的对象

被钉的站点（全量面扫出来的，不是我以为该有值的）：
  S1 testplan/services.py        counts = {t: 0 for t in (...)}   要 == A
  S2 core/automation_sync.py     if subject_type not in (...)     要 == A - EXCLUDED
  S3 scenario/export_services.py _REF_KINDS = (...)                要 == R
  S4 scenario/import_services.py _REF_KINDS = (...)                要 == R

为什么钉「相等」而不是「⊆」：S1 的 `if lk.subject_type in counts` 与 S2 的 `not in (...)`
都是白名单式静默丢弃——往权威里加一个类，站点不报错、只少一格，已有的
`testplan/services.py:290`（SUBJECT_TABLES == PLAN_LINK_SUBJECT_TYPES）完全不红。
⊆ 永远绿，所以这里一律用 !=。

E 簇的前端腿不在本文件：`web/src/shared/runVocab.test.ts:74` 已钉 `SUBJECT_TYPES`，
`workbench.tsx` 的 `ASSET_TYPE_ORDER` 那条跨端腿随 vitest 侧另开（同仓已有 11 个
`*.contract.test.ts` 先例）。本文件只管后端↔后端。
"""
from __future__ import annotations

import ast
import pathlib

import pytest

BACKEND = pathlib.Path(__file__).resolve().parents[1]
APP = BACKEND / "app"
# 功能用例走自己的状态链（plan_functional_exec）；性能用例（D340）只写 perf_run、从不产
# run_record（§173.2 全仓 0 命中），也没有任何 run handler 会调 sync_automation_case_status
# ⇒ 两者都不在自动同步面。显式减掉而非让 S2 白名单静默少一格（本文件纪律：静默丢弃必须开口）。
EXCLUDED_IN_SYNC = frozenset({"functional_case", "perf_case"})


def _read(rel: str) -> str:
    p = APP / rel
    # utf-8-sig：app/ 里确实有带 BOM 的文件（见 test_d369_encoding_hygiene.py 的白名单），
    # 用 utf-8 读会让 ast.parse 抛「invalid non-printable character U+FEFF」——
    # 那是尺子自己的病，不是被测代码的病。这里绝不套 try/except：吞掉解析失败就等于
    # 把「站点藏起来了」伪装成「站点是干净的」（同一套教训见 test_d369 第 ⑤ 条）。
    return p.read_text(encoding="utf-8-sig")


def _lit_strs(node: ast.AST | None) -> tuple[str, ...] | None:
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) \
            and node.func.id in {"frozenset", "set", "tuple", "list"} and len(node.args) == 1:
        node = node.args[0]
    if isinstance(node, (ast.Tuple, ast.List, ast.Set)):
        vals = [e.value for e in node.elts
                if isinstance(e, ast.Constant) and isinstance(e.value, str)]
        if len(vals) == len(node.elts):
            return tuple(vals)
    return None


def _named_const(tree: ast.Module, name: str) -> tuple[str, ...] | None:
    for n in ast.walk(tree):
        if isinstance(n, ast.Assign):
            for t in n.targets:
                if isinstance(t, ast.Name) and t.id == name:
                    got = _lit_strs(n.value)
                    if got is not None:
                        return got
        if isinstance(n, ast.AnnAssign) and isinstance(n.target, ast.Name) \
                and n.target.id == name:
            got = _lit_strs(n.value)
            if got is not None:
                return got
    return None


def _authority(rel: str, name: str) -> tuple[str, ...]:
    got = _named_const(ast.parse(_read(rel)), name)
    assert got, f"权威 {name} 没解析出来（{rel}）——尺子本身失效，不许当绿"
    return got


def _site_counts_dict(tree: ast.Module) -> tuple[str, ...]:
    """counts = {t: 0 for t in (<字面量>)} —— 生成式里的字面量元组。"""
    for n in ast.walk(tree):
        if not isinstance(n, ast.DictComp):
            continue
        for gen in n.generators:
            got = _lit_strs(gen.iter)
            if got and len(got) >= 3:
                return got
    raise AssertionError("找不到 counts 字典的字面量来源：站点形状变了，门要人工重写")


def _site_membership(tree: ast.Module, var: str) -> tuple[str, ...]:
    """`if <var> not in (<字面量>)` —— 白名单式静默丢弃的形状。"""
    for n in ast.walk(tree):
        if not isinstance(n, ast.Compare):
            continue
        if not (isinstance(n.left, ast.Name) and n.left.id == var):
            continue
        # Compare 节点的 ops/comparators 按构造等长，strict=True 不会抛，只是把
        # 「不等长＝AST 不是我想的形状」这件事留在类型里（ruff B905）。
        for cmp_op, comparator in zip(n.ops, n.comparators, strict=True):
            if isinstance(cmp_op, (ast.In, ast.NotIn)):
                got = _lit_strs(comparator)
                if got:
                    return got
    raise AssertionError(f"找不到 `{var} in (...)` 的字面量：站点形状变了，门要人工重写")


# ── 权威自身的分母 ────────────────────────────────────────────────────────────

def test_authorities_have_the_measured_denominators() -> None:
    """三簇成员数＝测绘实测值；分母一变就红，逼着人回来重数站点（规则 49）。"""
    a = _authority("modules/testplan/schemas.py", "PLAN_LINK_SUBJECT_TYPES")
    r = _authority("modules/scenario/graph.py", "REF_KINDS")
    # 2026-12-12：A 是七类（加 ui_scenario 进计划侧）；分母一变就红，逼着人回来重数站点。
    assert len(a) == 7, f"A 的分母变了（{len(a)}={a}），先重数 S1/S2 再谈读数"
    assert len(r) == 3, f"R 的分母变了（{len(r)}={r}），先重数 S3/S4 再谈读数"
    # 三簇互不相等＝「不许并成一份全局权威」的实证。哪天真的相等了，这条红，
    # 那时合并才是安全的（现在合并会把「计划能收」与「反查得到」混成一个口径）。
    assert set(a) != set(r), "A 与 R 集合已相同 ⇒ 可以合并权威，本文件口径要重写"
    assert "scenario" not in r, (
        "scenario 进了资产反查轴：graph.py:37-39 写明它走场景↔场景那条独立轴，"
        "混进来会让 export/import 把子场景当资产反查"
    )


# ── A 簇（计划权威）的两条后端腿 ──────────────────────────────────────────────

def test_s1_plan_status_counts_dict_equals_plan_authority() -> None:
    tree = ast.parse(_read("modules/testplan/services.py"))
    got = _site_counts_dict(tree)
    want = _authority("modules/testplan/schemas.py", "PLAN_LINK_SUBJECT_TYPES")
    assert set(got) == set(want), (
        f"S1 counts 字典 != 计划权威：多={sorted(set(got) - set(want))} "
        f"少={sorted(set(want) - set(got))}——少的那一类会被 "
        f"`if lk.subject_type in counts` 静默丢掉，计划概览凭空少一格"
    )


def test_s2_automation_sync_whitelist_equals_authority_minus_excluded() -> None:
    tree = ast.parse(_read("core/automation_sync.py"))
    got = _site_membership(tree, "subject_type")
    want = set(_authority("modules/testplan/schemas.py", "PLAN_LINK_SUBJECT_TYPES")) - EXCLUDED_IN_SYNC
    assert set(got) == want, (
        f"S2 automation_sync 白名单 != 权威减排除项：多={sorted(set(got) - want)} "
        f"少={sorted(want - set(got))}——`not in (...)` 是 continue，少的那一类"
        f"不会报错，只会永远不同步状态"
    )


# ── R 簇（反查轴）的两条后端抄本 ─────────────────────────────────────────────

@pytest.mark.parametrize("rel", [
    "modules/scenario/export_services.py",
    "modules/scenario/import_services.py",
])
def test_ref_kinds_copies_equal_graph_authority(rel: str) -> None:
    got = _named_const(ast.parse(_read(rel)), "_REF_KINDS")
    assert got, f"{rel} 的 _REF_KINDS 没解析出来（改名或改成推导式 ⇒ 覆盖面归零）"
    want = _authority("modules/scenario/graph.py", "REF_KINDS")
    assert set(got) == set(want), (
        f"{rel}._REF_KINDS != graph.REF_KINDS：多={sorted(set(got) - set(want))} "
        f"少={sorted(set(want) - set(got))}——导出少一格＝那个 kind 的步骤静默不出现在"
        f"包里，导入再跑一遍就把步骤丢了（数据丢失，不是显示问题）"
    )


# ── 覆盖面：基线全绿只是「没抓到」，植入正对照红才算覆盖面 ──────────────────────

def test_positive_control_widening_authority_reddens_both_a_legs() -> None:
    """权威加宽（塞进一个站点还没抄的值）会让 S1/S2 两条腿同时红。

    这里比的不是「站点里没有某值」（那只是前提），而是把加宽后的权威喂回
    S1/S2 的**相等判定**：两条都必须 False。只有一条 False 就说明另一条腿其实没在
    读权威（红集不比基线多＝覆盖面 0，规则 73）。

    D340 前哨兵是 perf_case（预排给 D340 的加宽，落地后成了 A 的正式成员）；D340 落地后
    换一个新哨兵 _D340_NEXT_SENTINEL——哨兵必须**不是**当前权威成员，否则注入等于没加宽、
    两条腿恒绿，本门退化成「只 import 不调用」的死重。
    """
    _D340_NEXT_SENTINEL = "mock_case"
    a = tuple(_authority("modules/testplan/schemas.py", "PLAN_LINK_SUBJECT_TYPES")) + (_D340_NEXT_SENTINEL,)
    assert _D340_NEXT_SENTINEL not in a[:-1], "哨兵已是权威成员 ⇒ 加宽是空的，本对照失效"
    s1 = set(_site_counts_dict(ast.parse(_read("modules/testplan/services.py"))))
    s2 = set(_site_membership(ast.parse(_read("core/automation_sync.py")), "subject_type"))
    leg_s1_would_redden = s1 != set(a)
    leg_s2_would_redden = s2 != set(a) - EXCLUDED_IN_SYNC
    assert leg_s1_would_redden and leg_s2_would_redden, (
        f"权威加宽后 S1/S2 竟保持相等（S1={sorted(s1)} S2={sorted(s2)}）"
        "⇒ 站点不是被权威驱动的，本门对 A 簇只有 0 覆盖面"
    )


def test_a_and_r_clusters_are_independent_axes() -> None:
    """A 簇（计划）与 R 簇（反查轴）各读各的权威：往 A 里塞东西不该动 R 的两份抄本。

    这条独立成腿是因为它原先挂在上面那条正对照里——结果变异驱动显示：注入 R 侧故障时
    A 簇的正对照也跟着红（它读了 R 的抄本）。红集要能解释，一条腿只讲一件事。
    """
    r = set(_authority("modules/scenario/graph.py", "REF_KINDS"))
    a = set(_authority("modules/testplan/schemas.py", "PLAN_LINK_SUBJECT_TYPES"))
    assert r < a, f"R 应是 A 的真子集（三类资产既可排进计划也可被反查），实得 R\\A={sorted(r - a)}"
    for rel in ("modules/scenario/export_services.py", "modules/scenario/import_services.py"):
        got = set(_named_const(ast.parse(_read(rel)), "_REF_KINDS") or ())
        # 这里不重复比「== R」（上面参数化那条腿已经管了），只钉「A 的值没渗进来」：
        # 两条腿各红各的，红集才解释得清。
        assert "functional_case" not in got, (
            "反查轴收进了 functional_case：功能用例没有 step_graph，"
            "反查会把它当资产步骤统计（A 簇的值不该渗进 R 簇）"
        )


def test_positive_control_narrowing_ref_authority_reddens_both_copies() -> None:
    """R 变窄（后端把 adb_case 从反查轴摘掉）：export/import 两份抄本必须同时红。"""
    r = set(_authority("modules/scenario/graph.py", "REF_KINDS")) - {"adb_case"}
    assert len(r) == 2, "R 少不到 2 ⇒ adb_case 本来就不在权威里，正对照是假的"
    for rel in ("modules/scenario/export_services.py", "modules/scenario/import_services.py"):
        got = set(_named_const(ast.parse(_read(rel)), "_REF_KINDS") or ())
        assert "adb_case" in got, f"{rel} 已经不抄 adb_case ⇒ 覆盖面洞：抄本与权威已脱钩"
        assert got != r, f"{rel} 与收窄后的权威竟然相等——尺子读的不是同一份东西"


def test_scam_site_shape_change_raises_instead_of_passing() -> None:
    """站点形状变了要抛错，不许退化成「没找到＝没违反」。

    这是本文件唯一的「尺子自检」：把一份**不含**这些形状的源码喂给两个站点探测函数，
    它们必须抛 AssertionError（返回空元组 = 整份文件被静默放过）。
    """
    empty = ast.parse("X = 1\ndef f(a):\n    return a\n")
    with pytest.raises(AssertionError):
        _site_counts_dict(empty)
    with pytest.raises(AssertionError):
        _site_membership(empty, "subject_type")
    # 阳性侧：植入形状必须被读出来（否则上面两条 raise 只是「函数不会返回」而已）。
    probe = ast.parse('counts = {t: 0 for t in ("api_case", "scenario", "ui_case")}\n'
                      'if subject_type not in ("api_case", "scenario", "ui_case"):\n'
                      "    continue\n")
    assert _site_counts_dict(probe) == ("api_case", "scenario", "ui_case")
    assert _site_membership(probe, "subject_type") == ("api_case", "scenario", "ui_case")
