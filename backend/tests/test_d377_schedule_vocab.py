"""D377 定时域词表门：白名单 ↔ 派发器 ↔ 文案 ↔ 前端，四端同一份词表（台账 §210.10）。

洞的形状（测绘见 `docs/2026-11-28-metersphere-v210-parity-audit.md`）：
`SUBJECT_TYPES`（`schedule/service.py:81`）是白名单，`fire_task`（`:548`）按 `subject_type`
派发，但它只对 `plan` / `plan_report` 写了显式分支，之后**无条件**落到 scenario 腿。于是
白名单加第 4 个词（D350 的 `api_case`、D366 的 `perf_case` 正在排队）时，症状不是「没实现」，
而是拿第 4 类的 id 去查 scenario 表、查不到、回执「场景不存在，未投递」——把用户支去查错的
域。`_check_subject_type`（`:94`）的 422 文案同样硬编码了三个类型名，加词后白名单放行、
文案还在宣称「只支持这三类」。

两条都是**反扩展门**（加词不加分支/不改文案会红），不是今天能被用户点出来的 bug：创建与
更新面都有 `_check_subject_type` 挡着，第 4 个词进不了库。

钉的四条：

1. **S1 派发器覆盖白名单**：白名单里最多一个值可以走兜底腿（那是合法主类型 `scenario`——
   它的实现就是兜底本身），且兜底必须**说人话**（文案含 `未实现派发`，或函数体里有
   `raise`/`assert`）。【为什么不写成「白名单 == 显式分支」】那样今天的盘差集
   `['scenario']`，把合法主类型判成违规；下一位作者会去给 `scenario` 补一条 `if`，那才是
   真 bug。这条选择由 `test_positive_control_s1_is_subset_not_equality` 自己钉着。
2. **S2 「计划类」子集三份一致**：后端两份手抄（`:109` 裸名、`:263` `payload.`）+ 前端
   `isPlanSubject` 必须同为 `{plan, plan_report}`。
3. **S3 前后端值集合相等**：`SUBJECT_TYPES` ↔ `web/src/ui/ScheduleTaskDrawer.tsx` 的
   `SUBJECT_OPTIONS`。
4. **S4 422 文案对当前白名单兑现**：把 `SUBJECT_TYPES` / `SUBJECT_LABELS` 当场加宽一项，
   再拿一个不存在的名字去撞 422，消息必须把**加宽后**的名录全数列出。今天硬编码 ⇒ 红；
   文案改成从 `SUBJECT_LABELS` 派生 ⇒ 绿。这条是运行期的，不是 AST 数注释。

【基线读数（量于 `.tmp/d377_pre/baseline.log`：14:47:41，rc=1，`2 failed, 6 passed`）】
红 = `test_s1b_fallback_speaks_plainly`（今天的 `fire_task` 既没 raise/assert，兜底文案也不是
「未实现派发」——这是**现在就在**的洞）+ `test_s4_message_lags_when_vocab_widens`（文案硬编码）。
绿 = `test_s1a_*`、`test_positive_control_s1_*`、S2 两条、S3、S4 的不加宽对照。
落笔前我以为红的是 S1a + S4，实测正相反：**反扩展腿（S1a）天生今天绿**——它绿是因为
「还没人加第 4 个词」，不是因为它没牙（`test_positive_control_s1_is_subset_not_equality`
量的是它的判据形状）。**只有「当下已经错」的腿才会基线红**，这条区别决定判绿判据怎么读：
判据 = 恰好这 8 条全绿。**本文件与 (a)(d) 补丁必须同批落地**，否则下一轮门禁 ① 白红两条。

【落地回执】(a)(d) 于 15:49:23 落盘（`service.py` 34966 -> 36057 B / md5 29abf4c7cb98 ->
185bc12b5326），本文件同批移入 `backend/tests/` ⇒ 15:50:57 实测 `8 passed`，正是上面
判据要的形状（基线那两条红翻绿，其余 6 条不动）。移动时改掉一处 `E741`（循环变量 `l`）：
门禁 ② 只收 `app tests` 两个路径，`.tmp/` 里的存量一直看不见，进 `tests/` 当场现身。

【不证明什么】不证明兜底腿运行期真返回那句人话回执（(a) 落地后要补运行期探针）；不证明
D350/D366 的 `api_case`/`perf_case` 分支存在——门要的是「没有分支时必须说清」。
"""
from __future__ import annotations

import ast
import pathlib
import re

import pytest

from app.core.errors import ApiError
from app.modules.schedule import service

# 路径从被测模块自己推，不从 __file__ 推：本文件在 `.tmp/d377_pre/` 量基线、落地后在
# `backend/tests/`，两种位置都要能跑（用 parents[N] 会在暂存位置指到不存在的目录）。
_SVC_PATH = pathlib.Path(service.__file__)
BACKEND = _SVC_PATH.parents[3]                      # …/schedule→modules→app→backend
# 正向对照：parents[3] 必须是 backend 本身。少写/多写一层时，下面那次 read_text 会
# FileNotFoundError（收集期炸，好读），但 S1/S2/S4 这几条只读 SVC_SRC 的腿会照常绿——
# 所以这里显式点名，而不是靠一次偶然成功的读盘。
assert (BACKEND / "app" / "modules" / "schedule" / "service.py").samefile(_SVC_PATH), \
    "路径层级推导错位：BACKEND = " + str(BACKEND)
SVC_SRC = _SVC_PATH.read_text(encoding="utf-8")
TSX_SRC = (BACKEND.parent / "web" / "src" / "ui" / "ScheduleTaskDrawer.tsx").read_text(encoding="utf-8")

# (a) 的兜底文案标记。S1b 认它作为「兜底说人话」的证据；措辞改了要同步改这里——
# 那会读到红，这是想要的：证据链断了必须重连，不许静默放行。
MARK = "未实现派发"
# 正对照与 S4 用的「还没实现的第 4 类」：D350 排队中的值。
EXTRA = "api_case"


def _fn(name: str) -> ast.AST:
    for n in ast.parse(SVC_SRC).body:
        if isinstance(n, (ast.FunctionDef, ast.AsyncFunctionDef)) and n.name == name:
            return n
    raise AssertionError("找不到函数 " + name + " ⇒ 被测形状变了，锚点要重定，不许判绿")


def _subject_sides(node: ast.Compare) -> list[ast.expr]:
    """比较式两边里那些「读 subject_type」的一侧（裸名与 `payload.` 两种形状都认）。"""
    sides = [node.left] + list(node.comparators)
    return [s for s in sides
            if (isinstance(s, ast.Attribute) and s.attr == "subject_type")
            or (isinstance(s, ast.Name) and s.id == "subject_type")]


def _strings_eq_subject_type(fn: ast.AST) -> set[str]:
    """函数体里对 `subject_type` 用 `==` 显式判过的那些字符串字面量。"""
    out: set[str] = set()
    for node in ast.walk(fn):
        if not (isinstance(node, ast.Compare)
                and any(isinstance(o, ast.Eq) for o in node.ops)
                and _subject_sides(node)):
            continue
        for s in [node.left] + list(node.comparators):
            if isinstance(s, ast.Constant) and isinstance(s.value, str):
                out.add(s.value)
    return out


def _in_tuple_subsets() -> list[frozenset[str]]:
    """所有 `subject_type in (字面量, …)` 的元组（「计划类」手抄位）。"""
    out: list[frozenset[str]] = []
    for node in ast.walk(ast.parse(SVC_SRC)):
        if not (isinstance(node, ast.Compare) and isinstance(node.ops[0], ast.In)
                and _subject_sides(node)):
            continue
        tup = node.comparators[0]
        if isinstance(tup, ast.Tuple):
            vals = [e.value for e in tup.elts
                    if isinstance(e, ast.Constant) and isinstance(e.value, str)]
            if len(vals) == len(tup.elts):        # 含非字面量元素的不算手抄
                out.append(frozenset(vals))
    return out


def _tsx_slice(start_marker: str, end_marker: str) -> str:
    i = TSX_SRC.index(start_marker)
    return TSX_SRC[i:TSX_SRC.index(end_marker, i)]


def _front_values() -> set[str]:
    return set(re.findall(r'value:\s*"([^"]+)"', _tsx_slice("const SUBJECT_OPTIONS = [", "];")))


def _front_plan_subset() -> set[str]:
    line = next(ln for ln in TSX_SRC.splitlines() if "const isPlanSubject" in ln)
    return set(re.findall(r'"([^"]+)"', line))


# ── S1 派发器覆盖白名单 ───────────────────────────────────────────────────────
def test_s1a_fallback_leg_handles_only_the_primary_type() -> None:
    """白名单里落到兜底腿的值最多一个，且那个必须是 `scenario`。"""
    explicit = _strings_eq_subject_type(_fn("fire_task"))
    fallback = set(service.SUBJECT_TYPES) - explicit
    assert len(fallback) <= 1, ("落到兜底腿的主体类型有 " + str(sorted(fallback))
                                + " 个：白名单加了词而派发器没分支，兜底腿会拿别的域的 id 去查"
                                  "scenario 表，回执「场景不存在」——用户被支去查错的域")
    assert fallback <= {"scenario"}, ("走兜底的必须只有合法主类型 scenario，实得 "
                                      + str(sorted(fallback)))


def test_s1b_fallback_speaks_plainly() -> None:
    """兜底腿要么 raise/assert，要么文案里写清「未实现派发」。

    这条与 S1a 分开放才有牙：**S1a 是反扩展腿（今天绿，加词才红），S1b 钉的是当下就在的洞**
    （今天的兜底腿把「白名单不认」演成「场景不存在」）。只写 S1a，加词前这段永远绿；
    只写 S1b，白名单加词、兜底承载了两个域这件事没人管。
    """
    fn = _fn("fire_task")
    has_stop = any(isinstance(n, (ast.Raise, ast.Assert)) for n in ast.walk(fn))
    has_plain = any(isinstance(n, ast.Constant) and isinstance(n.value, str)
                    and MARK in n.value for n in ast.walk(fn))
    assert has_stop or has_plain, ("fire_task 的兜底腿既没有 raise/assert，也没写明「"
                                   + MARK + "」：白名单加词后它会静默演成场景缺失")


def test_positive_control_s1_is_subset_not_equality() -> None:
    """正对照：S1 若写成「白名单 == 显式分支」，今天的盘会差出合法主类型。

    本测试不测产品代码，测的是**门自己的形状**。有人把 S1a 改成等号时，这里的读数是证据。
    少了它，「为什么写 ⊆」只剩一句随时会过期的注释。
    """
    types = set(service.SUBJECT_TYPES)
    explicit = _strings_eq_subject_type(_fn("fire_task"))
    assert types ^ explicit == {"scenario"}, (
        "等号版差集读数变了：" + str(sorted(types ^ explicit))
        + "。若 scenario 也有显式分支了，本测试口径要重定，别让它默默退化成恒真")
    assert types - explicit == {"scenario"}, "⊆ 版与等号版此刻必须给出不同结论，否则正对照零覆盖面"


# ── S2 计划类子集三份一致 ─────────────────────────────────────────────────────
def test_s2_plan_subset_copies_agree() -> None:
    """后端两份手抄 + 前端 `isPlanSubject` 必须同为 `{plan, plan_report}`。"""
    copies = _in_tuple_subsets()
    # 分母门：手抄位少于 2 处 ⇒ 锚点/形状变了，本门覆盖面已缩水，不许把「少了一份可红」读成绿。
    assert len(copies) >= 2, ("后端 `subject_type in (...)` 手抄位只找到 " + str(len(copies))
                              + " 处（测绘时是 2 处：:109 裸名 / :263 payload.）⇒ 分母要重定")
    want = frozenset({"plan", "plan_report"})
    assert all(c == want for c in copies), "后端手抄不一致：" + str([sorted(c) for c in copies])
    assert frozenset(_front_plan_subset()) == want, (
        "前端 isPlanSubject 与后端不等：" + str(sorted(_front_plan_subset())))


def test_positive_control_narrowing_plan_subset_reddens_s2() -> None:
    """阳性对照：子集少抄一个时，S2 的判据表达式必须给出不等。

    对照打在**另一份输入**上、要**相反的读数**——与结论共用表达式等于没测。
    """
    narrow = frozenset({"plan"})
    assert (narrow == frozenset({"plan", "plan_report"})) is False
    assert narrow != frozenset(_front_plan_subset())


# ── S3 前后端值集合相等 ───────────────────────────────────────────────────────
def test_s3_front_and_back_values_equal() -> None:
    assert _front_values() == set(service.SUBJECT_TYPES), (
        "前端 SUBJECT_OPTIONS = " + str(sorted(_front_values())) + "，后端 SUBJECT_TYPES = "
        + str(sorted(service.SUBJECT_TYPES)) + " ⇒ 一端能选、另一端 422（或反之）")


# ── S4 422 文案对当前白名单兑现 ───────────────────────────────────────────────
def _msg_for(probe: str) -> str:
    with pytest.raises(ApiError) as got:
        service._check_subject_type(probe)
    assert got.value.http_status == 422, "422 变成了别的状态码：口径要重定"
    return got.value.message


def test_s4_baseline_wording_honors_current_vocab() -> None:
    """不加宽时的对照：今天的硬编码文案对**当前**白名单是兑现的（三类都点名）。

    这条与下一条成对，作用是把「门坏了」与「洞在」分开读：两条都红＝文案对现状也不兑现
    （更严重的洞）；只加宽那条红＝反扩展洞（D377 登记的就是这个）。少了本条，下一条的红
    有两种解释。
    """
    msg = _msg_for("nope")
    for key, label in service.SUBJECT_LABELS.items():
        assert key in msg or label in msg, ("422 文案没提 " + key + "（" + label + "）："
                                            "白名单里有、消息里没有，用户照消息改不到对的")


def test_s4_message_lags_when_vocab_widens(monkeypatch: pytest.MonkeyPatch) -> None:
    """把白名单当场加宽一项 ⇒ 422 消息必须跟着列出它。今天不跟（硬编码）⇒ 红。

    运行期腿而非 AST：`_check_subject_type` 在白名单里查、消息在函数体里构造，所以
    monkeypatch 两个模块级常量就能让「加词」这一步真的发生一次，不用等 D350 落地。
    这正是第八道「文案承诺→兑现」的可观察形状——不数注释，量消息。
    """
    monkeypatch.setattr(service, "SUBJECT_TYPES", tuple(service.SUBJECT_TYPES) + (EXTRA,))
    monkeypatch.setattr(service, "SUBJECT_LABELS",
                        {**service.SUBJECT_LABELS, EXTRA: "接口用例"})
    msg = _msg_for("nope")
    missing = [k for k in service.SUBJECT_LABELS if k not in msg
               and service.SUBJECT_LABELS[k] not in msg]
    assert not missing, ("白名单加宽到 " + str(service.SUBJECT_TYPES) + " 后，422 文案仍在宣称"
                         "旧的名录，漏掉：" + ", ".join(missing)
                         + "。文案要从 SUBJECT_LABELS 派生，别手抄第三份。")
