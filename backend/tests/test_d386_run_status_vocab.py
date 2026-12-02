"""D386：run 状态词表只留 execution 一份权威，其余抄本按「归属桶」钉死，不并成一份全局常量。

台账 §210.27.3 的裁定（先判据后动手）：
  ① 全状态权威收成一个——`execution/services.py:RUN_STATUS_PATTERN` 是**唯一**手写全词表；
     taskcenter 那份逐字相同但零消费的 `RUN_STATUSES` 连同它唯一的消费点 `_STATUS_PATTERN`
     一起删掉（词边界 grep 全仓只命中定义行；阳性对照 `functional` 的 `_CASE_STATUS_PATTERN`
     是被两处 `Field` 消费的真活体，证明「零命中」是读数不是尺子瞎）。
  ② 给其余抄表行接**归属门**：每个消费点声明属「终态 / 在途 / 不计」哪一桶。
     分两类钉法（区别是语义，不是省事）：
       - **分区域**（taskcenter、testplan）：它的归属桶并集必须 == 权威、桶间不重叠——
         它把「每个 run 落在哪一格」说全了，权威哪天加第八个状态，桶没认领就红。
       - **子集域**（api_test / ui_test / adb_test / scenario）：它的桶是**签过字的口径**
         （§210.27.3 逐行裁定表），只钉「值 ⊆ 权威」，不强行要求并集 == 权威——
         比如 api_test 摘要刻意不把 `cancelled` 算进已执行（D370 已记账），
         ui/adb 的 debug 终态还停在 4 值（没接 fake_error，§210.27.3 裁「加注释即止」）。
         成员口径一律不动，本文件只把「这些值没跑出去」钉成门。
  ③ **不合并成一份全局常量了事**：门加在权威处（分区域并集 == 权威）才拦得住
     「新状态漏归属」；合并常量只拦得住「写法不一致」。testplan/services.py:1884-1902
     的 import 期守卫（D363 那条门红过）已经钉住 testplan 自己那一份，本文件从测试侧
     再钉一遍、并补上 testplan 守卫视线外的 taskcenter / api_test / ui / adb / scenario。

为什么走**测试侧 AST**而不是在各模块里加 import 期断言（testplan 形状）：taskcenter 的设计
意图是「表名反射、不 import execution」（services.py:3），给它塞一条 import execution 的
守卫会破这个解耦；而 AST 门只在测试进程里读源码、读权威，不引入任何 app↔app 依赖。
（testplan 那条 import 期守卫继续留在它自己模块里，两不相扰。）
"""
from __future__ import annotations

import ast
import pathlib

BACKEND = pathlib.Path(__file__).resolve().parents[1]
APP = BACKEND / "app"

# 权威只认 execution 这一份（§210.27.3 主刀①：全状态权威收成一个）。
AUTHORITY_REL = "modules/execution/services.py"
AUTHORITY_NAME = "RUN_STATUS_PATTERN"

# 子集域：每个命名常量 / 行内元组都 ⊆ 权威，但**不**要求并集 == 权威（签过字的口径）。
SUBSET_CONST_SITES: tuple[tuple[str, str, str], ...] = (
    # (rel, const_name, 一句话说明为什么它不是全分区)
    ("modules/api_test/services.py", "_TERMINAL", "摘要口径：cancelled 不算已执行（D370）"),
    ("modules/api_test/services.py", "_FAILING", "误报不是失败（D325）"),
    ("modules/api_test/services.py", "_INFLIGHT", "在途两值"),
    ("modules/ui_test/debug_services.py", "TERMINAL", "debug 终态尚未接 fake_error（§210.27.3 裁「加注释即止」）"),
    ("modules/adb_test/debug_services.py", "TERMINAL", "同 ui：debug 终态尚未接 fake_error"),
    ("modules/scenario/orchestration.py", "TERMINAL", "场景「最近结果」回写终态（含 cancelled）"),
)

# 行内 `<lhs> in (...)` 元组（runner 双写 + scenario.services 取消校验）：全部 ⊆ 权威。
# 按 **LHS 标签**锁定（见 _inline_status_tuples）：每格 = (rel, lhs_labels, 说明)。
#  - runner 的 :590/:592/:762 都是裸 `status in (...)` ⇒ LHS 名 `status`。
#  - scenario/services.py:1423 是 `rec.status in (...)` ⇒ LHS 名 `rec.status`。
# 同文件的 `out.status`（步骤词表「fail/error」:400）/`out.control`（:268）/`br.status`（:545）/
# `kind`（:1008）标签都不同 ⇒ 天然不入此门射程，不会把别的轴误判成状态漂移。
INLINE_TUPLE_SITES: tuple[tuple[str, tuple[str, ...], str], ...] = (
    ("modules/scenario/engine/runner.py", ("status",), "场景冗余列回写 / 摘要终态（:590/:592/:762 同一口径）"),
    ("modules/scenario/services.py", ("rec.status",), "取消一个已终态 run 的校验（:1423）"),
)

# 在途桶三份手抄必须逐值相等（谁单独少一格，「在途」就漂了）。
INFLIGHT_CONST_SITES: tuple[tuple[str, str], ...] = (
    ("modules/api_test/services.py", "_INFLIGHT"),
    ("modules/testplan/services.py", "INFLIGHT_STATUSES"),
    ("modules/taskcenter/services.py", "ACTIVE"),
)


# ── 静态读盘（与 test_d364 同一套纪律：utf-8-sig、绝不套 try/except）─────────────

def _read(rel: str) -> str:
    p = APP / rel
    # app/ 里有带 BOM 的文件（test_d369 白名单）；utf-8 读会让 ast.parse 抛
    # 「invalid non-printable character U+FEFF」。吞掉解析失败＝把「站点藏起来了」
    # 伪装成「站点是干净的」，绝不套 try/except。
    return p.read_text(encoding="utf-8-sig")


def _lit_strs(node: ast.AST | None) -> tuple[str, ...] | None:
    """字面量字符串集合（Tuple/List/Set，或它们的单参构造调用）。全非 str 元素返回 None。"""
    if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) \
            and node.func.id in {"frozenset", "set", "tuple", "list"} and len(node.args) == 1:
        node = node.args[0]
    if isinstance(node, (ast.Tuple, ast.List, ast.Set)):
        vals = [e.value for e in node.elts
                if isinstance(e, ast.Constant) and isinstance(e.value, str)]
        if len(vals) == len(node.elts):
            return tuple(vals)
    return None


def _str_const(tree: ast.Module, name: str) -> str | None:
    """模块级 `NAME = "<字符串字面量>"` 的值（RUN_STATUS_PATTERN 这种正则串）。"""
    for n in ast.iter_child_nodes(tree):
        if isinstance(n, ast.Assign):
            for t in n.targets:
                if isinstance(t, ast.Name) and t.id == name:
                    if isinstance(n.value, ast.Constant) and isinstance(n.value.value, str):
                        return n.value.value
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


def _all_named_const_sets(tree: ast.Module) -> dict[str, frozenset[str]]:
    """所有模块级「字面量字符串集合」命名常量：{名字: 值集合}。"""
    out: dict[str, frozenset[str]] = {}
    for n in ast.iter_child_nodes(tree):
        if isinstance(n, ast.Assign):
            for t in n.targets:
                if isinstance(t, ast.Name):
                    got = _lit_strs(n.value)
                    if got is not None:
                        out[t.id] = frozenset(got)
    return out


def _lhs_label(lhs: ast.AST) -> str | None:
    """LHS 的可读标签：裸 Name→`status`，Attribute→`<value>.status`。

    同文件里步骤/记录各自的 `.status`（`out.status` 步骤词表、`br.status`）标签不同，
    靠这一维区分「run 状态的局部量」与「别的轴」。非 Name/非 Name 基底一律返回 None。
    """
    if isinstance(lhs, ast.Name):
        return lhs.id
    if isinstance(lhs, ast.Attribute) and isinstance(lhs.value, ast.Name):
        return f"{lhs.value.id}.{lhs.attr}"
    return None


def _inline_status_tuples(tree: ast.Module, lhs_labels: tuple[str, ...]) -> list[tuple[str, ...]]:
    """`<lhs> in (...)` / `<lhs> not in (...)` 且 LHS 标签命中 `lhs_labels`、右元组是字面量字符串集合的元组。

    只收 `ast.Compare` 的 in/not-in——SQLAlchemy 的 `.in_(...)` 是 `ast.Call`，天然不入
    （scenario/services.py:296 那条**签过字**的「分母不含 fake_error」谓词就是 `.in_()`，
    本函数看不见它，正合 §210.27.3「只查值没跑没出去，不重开已裁口径」）。

    按 LHS 标签锁定本域 run 状态局部量（见 INLINE_TUPLE_SITES）：同文件的
    `out.status`（步骤词表「fail/error」）/`out.control`（break/continue）/`br.status`/`kind`
    标签都不同 ⇒ 天然不入射程，不会把「另一套词表」误判成「状态漂了」。
    """
    out: list[tuple[str, ...]] = []
    for n in ast.walk(tree):
        if not isinstance(n, ast.Compare):
            continue
        if _lhs_label(n.left) not in lhs_labels:
            continue
        for op, cmp in zip(n.ops, n.comparators, strict=True):
            if isinstance(op, (ast.In, ast.NotIn)):
                got = _lit_strs(cmp)
                if got:
                    out.append(got)
    return out



# ── 权威自身的取值（钉「我读的是哪一份」，规则 49 的分母）─────────────────────

def _authority() -> frozenset[str]:
    s = _str_const(ast.parse(_read(AUTHORITY_REL)), AUTHORITY_NAME)
    assert s, f"权威 {AUTHORITY_NAME}（{AUTHORITY_REL}）没解析出字符串字面量——尺子自身失效，不许当绿"
    # 与 testplan/services.py:1917 的取法逐字一致（strip("^$()").split("|")），
    # 保证「门」和「已有守卫」读同一份值，不因取法分歧各读各的。
    vals = [v for v in s.strip("^$()").split("|") if v]
    assert len(vals) == len(set(vals)), f"权威有重复值：{vals}"
    return frozenset(vals)


def test_authority_is_the_single_full_vocabulary() -> None:
    """权威 = execution 一份全词表；钉它的锚点成员，保证下面各桶是在同一把尺下量的。"""
    auth = _authority()
    # 在途两值是权威的真子集（权威至少 3 个值），fake_error 是 D325 加进来的最年轻一格：
    # 这两条锚点在「权威被读成空/读错文件」时先红，不靠硬编 7 个全值（那正是 testplan
    # 守卫拒绝的「把词表钉成不变式」反模式）。
    assert {"queued", "running"} < auth, f"在途锚点不在权威里：{sorted(auth)}"
    assert "fake_error" in auth, f"权威丢了 fake_error（D325 的第七格）：{sorted(auth)}"
    assert "passed" in auth and "failed" in auth, f"权威丢了终态锚点：{sorted(auth)}"


# ── 主刀①：taskcenter 不再有「第二份全词表」─────────────────────────────────

def test_taskcenter_has_no_second_full_vocabulary() -> None:
    """§210.27.3 主刀①：全状态权威收成一个。

    taskcenter 的 schemas+services 里**不许**再出现一个值集合等于权威的全词表常量
    （RUN_STATUSES / _STATUS_PATTERN 已删；若哪天有人为「省事」把 7 值全词表抄回
    taskcenter，这条红——那等于把主刀①的成果悄悄撤销）。
    """
    auth = _authority()
    for rel in ("modules/taskcenter/schemas.py", "modules/taskcenter/services.py"):
        tree = ast.parse(_read(rel))
        for name, valset in _all_named_const_sets(tree).items():
            assert valset != auth, (
                f"{rel}:{name} = {sorted(valset)} 抄了一份全词表 == 权威 —— taskcenter 只按"
                " ACTIVE/TERMINAL 归属桶分流 run，不该自带全词表（主刀①收成一个被撤销）"
            )


# ── 主刀②：分区域「桶并集 == 权威、桶间不重叠」─────────────────────────────

def test_partition_domains_cover_authority_exactly() -> None:
    """分区域（taskcenter / testplan）的归属桶并集 == 权威、桶间不重叠。

    这是拦「新状态漏归属」的那道门（D363 那条 import 期守卫红过的形状）：权威加第八个
    状态而某域没给它认领一桶，并集 != 权威 ⇒ 当场红。
    """
    auth = _authority()

    def _const(rel: str, name: str) -> frozenset[str]:
        tree = ast.parse(_read(rel))
        got = _named_const(tree, name)
        assert got, f"{rel}:{name} 没解析出常量（改名或改成推导式 ⇒ 覆盖面归零）"
        return frozenset(got)

    # taskcenter：TERMINAL(schemas) ∪ ACTIVE(services) 必须恰好铺满权威、两桶不相交。
    tc_buckets = {
        "TERMINAL": _const("modules/taskcenter/schemas.py", "TERMINAL"),
        "ACTIVE": _const("modules/taskcenter/services.py", "ACTIVE"),
    }
    _assert_partition("taskcenter", tc_buckets, auth)

    # testplan：三桶（终态/在途/不计）铺满权威、互不重叠。这是把它自己 import 期守卫
    # 的口径再钉一遍（守卫在 app 里跑，本条从测试侧独立量，两把尺各读各的源码）。
    tp_rel = "modules/testplan/services.py"
    tp_buckets = {
        "TERMINAL_STATUSES": _const(tp_rel, "TERMINAL_STATUSES"),
        "INFLIGHT_STATUSES": _const(tp_rel, "INFLIGHT_STATUSES"),
        "UNCOUNTED_STATUSES": _const(tp_rel, "UNCOUNTED_STATUSES"),
    }
    _assert_partition("testplan", tp_buckets, auth)


def _assert_partition(domain: str, buckets: dict[str, frozenset[str]], auth: frozenset[str]) -> None:
    owned: set[str] = set()
    for name, valset in buckets.items():
        dup = owned & valset
        assert not dup, f"{domain} 归属桶重叠：{name} 与已有桶共 {sorted(dup)} ⇒ 一条 run 会被重复计数"
        owned |= valset
    miss, extra = sorted(auth - owned), sorted(owned - auth)
    assert owned == set(auth), (
        f"{domain} 归属桶并集 != 权威：缺={miss} 多={extra}（新状态没桶认领 ⇒ 静默漏归属；"
        "先现查 execution 的写入点再改这里）"
    )


# ── 主刀②：子集域「值 ⊆ 权威」（签过字的口径，成员不动）────────────────────

def test_subset_domains_stay_inside_authority() -> None:
    """子集域每个命名常量的值都 ⊆ 权威；不要求并集铺满（口径已签字，见各格说明）。"""
    auth = _authority()
    for rel, name, note in SUBSET_CONST_SITES:
        tree = ast.parse(_read(rel))
        got = _named_const(tree, name)
        assert got, f"{rel}:{name} 没解析出常量（{note}）——覆盖面归零"
        stray = frozenset(got) - auth
        assert not stray, (
            f"{rel}:{name} 出现权威外的状态值 {sorted(stray)}（{note}）——要么写串了词表，"
            "要么权威缩了而这里没跟着改；先现查 execution 写入点"
        )


def test_inline_status_tuples_stay_inside_authority() -> None:
    """行内 `<lhs> in (...)` 状态元组的值都 ⊆ 权威（runner 双写 / scenario 取消校验）。

    按 LHS 标签锁定本域 run 状态局部量（见 INLINE_TUPLE_SITES）：同文件的
    `out.status`（步骤词表）/`out.control`（控制流）/`br.status`/`kind` 标签不同，
    天然不入射程，不会被误判成状态漂移。漂掉的状态元组只要还带这个 LHS 标签，
    超出权威的那格就会被 ⊆ 判据抓出。
    """
    auth = _authority()
    for rel, lhs_labels, note in INLINE_TUPLE_SITES:
        tree = ast.parse(_read(rel))
        status_tuples = _inline_status_tuples(tree, lhs_labels)
        assert status_tuples, (
            f"{rel} 一个 LHS 标签在 {lhs_labels} 里的行内状态元组都没扫到（{note}）——"
            "形状变了，门要人工重写（不是没漂移，是尺子没对准状态轴）"
        )
        for vals in status_tuples:
            stray = frozenset(vals) - auth
            assert not stray, f"{rel} 行内元组 {vals} 出现权威外的值 {sorted(stray)}（{note}）"




def test_inflight_copies_are_value_identical() -> None:
    """在途桶三份手抄（api_test / testplan / taskcenter）逐值相等——谁单独少一格就红。"""
    sites = [(rel, name) for rel, name in INFLIGHT_CONST_SITES]
    ref_rel, ref_name = sites[0]
    ref = _named_const(ast.parse(_read(ref_rel)), ref_name)
    assert ref, f"{ref_rel}:{ref_name} 没解析出在途桶"
    ref = set(ref)
    for rel, name in sites[1:]:
        got = _named_const(ast.parse(_read(rel)), name)
        assert got, f"{rel}:{name} 没解析出在途桶"
        assert set(got) == ref, (
            f"{rel}:{name}={sorted(set(got))} 与 {ref_rel}:{ref_name}={sorted(ref)} 不一致——"
            "在途桶本应三份逐字相同，漂了就是「谁把 running 漏了」"
        )


# ── 覆盖面：基线全绿只是「没抓到」，植入加宽必须红（规则 73）──────────────────

def test_widening_authority_would_redden_partition_domains() -> None:
    """权威加第八个状态（例：archived）而分区域没认领 ⇒ 两条分区腿必须都转红。

    比的是「注入加宽后的权威 vs 现在的桶」，两条分区域都必须 != 加宽权威；只有一条 !=
    就漏了，说明那条域其实没在读权威（红集不比基线多＝覆盖面 0）。
    """
    auth = _authority()
    wide = auth | {"archived"}
    assert len(wide) == len(auth) + 1, "注入后权威应恰好 +1，否则正对照是假的"

    def _const(rel: str, name: str) -> frozenset[str]:
        got = _named_const(ast.parse(_read(rel)), name)
        assert got is not None, f"{rel}:{name} 解析失败，正对照无效"
        return frozenset(got)

    tc_union = (
        _const("modules/taskcenter/schemas.py", "TERMINAL")
        | _const("modules/taskcenter/services.py", "ACTIVE")
    )
    tp_union = (
        _const("modules/testplan/services.py", "TERMINAL_STATUSES")
        | _const("modules/testplan/services.py", "INFLIGHT_STATUSES")
        | _const("modules/testplan/services.py", "UNCOUNTED_STATUSES")
    )
    assert tc_union != wide, f"taskcenter 桶 {sorted(tc_union)} 竟铺满了加宽权威——它没在跟权威比"
    assert tp_union != wide, f"testplan 桶 {sorted(tp_union)} 竟铺满了加宽权威——它没在跟权威比"


# ── 尺子自检：站点形状变了要抛，不许退化成「没找到＝没违反」（同 test_d364）──

def test_extractors_raise_on_shapeless_source() -> None:
    empty = ast.parse("X = 1\ndef f(a):\n    return a\n")
    assert _named_const(empty, "TERMINAL") is None
    assert _inline_status_tuples(empty, ("status",)) == []
    assert _str_const(empty, AUTHORITY_NAME) is None
    # 阳性侧：形状必须被读出来（否则上面「没找到」只是函数不返回值，不是「没违反」）。
    probe = ast.parse(
        'RUN_STATUS_PATTERN = "^(queued|running|passed|failed|error|cancelled|fake_error)"\n'
        "TERMINAL = (\"passed\", \"failed\", \"error\", \"cancelled\", \"fake_error\")\n"
        "def f(status):\n"
        "    if status in (\"passed\", \"failed\", \"error\", \"cancelled\", \"fake_error\"):\n"
        "        return True\n"
        "    return False\n"
    )
    assert _str_const(probe, AUTHORITY_NAME) == "^(queued|running|passed|failed|error|cancelled|fake_error)"
    assert _named_const(probe, "TERMINAL") == ("passed", "failed", "error", "cancelled", "fake_error")
    # 同 LHS 标签才入射程；`out.control` / `out.status`（步骤轴）标签不同 ⇒ 必须被排除。
    assert _inline_status_tuples(probe, ("status",)) == [
        ("passed", "failed", "error", "cancelled", "fake_error")
    ]
    step_probe = ast.parse("out = None\n"
                          "if out.control in (\"break\", \"continue\"):\n"
                          "    pass\n")
    assert _inline_status_tuples(step_probe, ("status",)) == []
