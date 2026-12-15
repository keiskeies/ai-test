"""失败步的「上次成功对照」（S-1 / D682 ⑤）。

**为什么这个端点在 execution 而不是 defect**：它回答的是「**这一步**上次通过时是什么样子」，
主语是 (run, step)，不是缺陷。今天只有报告页的失败详情面板用它（计划 ⑤ 的原话「失败详情
三栏对照」），但摆放位置按**主语**而不是按当前调用者数量定：缺陷详情的现场卡手里就有那根
`(source_run_id, source_step_key, source_row_no)` 指针，哪天要接同一份对照，读这个端点就行；
而把查询挂在 defect 上，报告页就得反过来 import 缺陷域（契约 1 不许），或者把同一套对齐判据
抄第二份（两份口径早晚分叉）。所以这里出一份，谁要比这一步都读同一份。

**为什么"上次成功"必须按**步**判，不能按 run.status 判**：可选步骤失败时整场运行仍是
`passed`（`scenario/engine/runner.py` 的 `_top_status` 归并口径），拿 run.status=passed 当
基线会挑出一次「整体通过、但**这一步当时根本没跑**」的执行，然后把"没跑"的空白当成
"上次是对的"来比 —— 这正是这条链路最坏的一种假绿。所以判据落在该步那一行的 `pass` 上。

**跨 run 认「同一步」的三道门**（在真库 dev 上探针量出来的，不是设计出来的 —— 下面的数字
就是那次量的读数，探针本身是一次性的，留在 `.tmp/` 里不进仓）：
1. 同一个 `subject_type` + `subject_id`（同一个对象的下一次执行）；
2. 同一个 `step_key` + `row_no`（`step_key` 是 step_graph 的 node.key，容器子步带父前缀
   `poll.q`；跨 run 只在**图没动过**时指同一步，所以还要第 3 道）；
3. 这一步的**身份**相同 = 明细行自己的 `kind`，两边都能在图里找到该 key 的节点时再加一条
   节点的 `(kind, name)` 相同。`subject_name` **不进**身份，理由写在 `_identity` 旁边。
   为什么不能只看图：UI/ADB 那两类执行的 summary_graph 只有一个 `key="case"` 的节点，
   步骤明细却是逐命令落行的 —— 实测 99 行里只有 15 行能在图里找到键，其余 84 行两侧都取到
   `None`，而 `None == None` 会让这道门**形同虚设**：同一个 UI 用例的四次执行里 s2 的 kind
   依次是 assert_element / assert_element / wait_text / assert_title —— key 复用而含义已变。
   `kind` 每行都有（models 里 nullable=False），两类执行都吃得开，所以拿它当主锁。
   画布上把某步插到中间、改名、换类型时 key 同样可能复用，这时**宁可不比**（假对照比没对照
   更坏：人会把两个不同步骤的差异当成一次回归）。

拿不到基线时如实回 `no_baseline` 并说清扫了几次，**不许退化成"没有差异"**。
"""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, Field
from sqlalchemy import select

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.modules.execution.models import (
    RunArchive,
    RunRecord,
    RunStepKnownIssue,
    RunStepResult,
)
from app.modules.execution.timefmt import APP_USER, iso_dt

# 基线扫描窗口：**从这次往前最多看这么多次执行，命中即停**。
# 依据：这是"环境抖动几轮内会修完"的宽度上限，再往远拿就是拿半个月前的响应体和今天比 ——
# 那种差异十有八九来自被测系统自己变了，不是这次改动引入的，画成"差异"是在骗人。
# 同族判法：flaky 判定也用一个显式样本窗口（execution/failure_services.py 的
# FLAKY_WINDOW_DEFAULT = 15 条样本、FLAKY_MIN_SAMPLES = 5 条地板），不是一个"全部"。
COMPARE_SCAN_RUNS = 10

# 参与对照的步级结论。`pass` 是唯一的"这一步通过了"（引擎发的是 pass/fail，
# 不是 run 级的 passed/failed —— 两套词表，别混用，shared/runVocab.ts 也钉着这条）。
_STEP_PASS = "pass"

# 断言行的比对键取这两样（实测 `shared/assertions.py` 的 `_row()` 形状）：类型 + path。
# 为什么不用整行 JSON 当键：expected/actual 正是会变的那两半，拿它们当键则"改了预期值"
# 会变成"另一条断言"，差异列上就只剩"两边各有一条对不上"，读不出是同一句断言变了。
_ASSERT_KEY_PARTS = ("type", "path")

CompareStatus = Literal["ok", "no_baseline", "no_step", "archived"]


class RunStepCompareIn(BaseModel):
    project_id: str
    run_id: str
    step_key: str
    row_no: int = 0


class CompareSide(BaseModel):
    """对照的一侧 = 某一次执行的这一步。只给比对要用的那几样，不复制整份步骤明细
    （完整报文的家在 `report_step_detail`，这张卡是入口不是副本）。"""

    run_id: str
    # 运行级信息只带人辨认"是哪一次"要用的：什么时候、怎么触发的。
    # subject_name 单独带上：改名之后基线那次叫别的名字，得能说出来（否则人看到
    # 一个陌生的名字会以为比错了对象）。
    started_at: str | None = None
    trigger: str | None = None
    subject_name: str | None = None
    step_kind: str = ""
    run_status: str
    step_status: str
    elapsed_ms: int | None = None
    # 这一步"做了什么"的一句话（引擎与 UI 命令行为它落的是 `detail.message`，
    # 实测形如 `click 登录页-密码登录Tab[text:密码登录]` / `打开 https://…/login`）。
    # UI/ADB 那两类步骤**只有**这一样 + 断言（没有请求/响应），所以它是 UI 路上
    # 「请求体」的对应物：定位器改了、目标 URL 换了，都落在这句里。
    message: str | None = None
    request: dict | None = None
    response: dict | None = None
    assertions: list[dict] = Field(default_factory=list)
    # 哪几样的正文被外置成了制品（`artifacts.offload_detail` 留下 {"truncated":true,"head":…}
    # 替身）。**必须逐样记，不能记一个 side 级 bool**：只有响应体被外置、请求体还在时，
    # 拿"请求体在不在"判会连带把请求体判成不可比（假阴）；而拿 side 级 flag 判响应体，
    # 另一侧的完整 body 会去和 2KB 预览比 —— 那是一条**假差异**，比没差异更坏。
    # 取值："response"（响应整体是替身）/ "response.body" / "logs"。
    offloaded: list[str] = Field(default_factory=list)
    # 任一样被外置过（界面用它挂一句"部分正文已外置"的角标）。
    truncated: bool = False


def _is_offloaded(v: Any) -> bool:
    """这个值是外置替身吗（形状由 `execution/artifacts.py:170` 的 `_marker` 定死：
    `{"_ref", "truncated": True, "bytes", "head"}` —— 三个键同时认，防误判一个恰好带
    truncated 字段的真实响应）。"""
    return isinstance(v, dict) and v.get("truncated") is True and "_ref" in v


def _side(run: RunRecord, step: RunStepResult | RunArchive) -> CompareSide:
    detail = getattr(step, "detail", None)
    detail = detail if isinstance(detail, dict) else None
    d = detail or {}
    req = d.get("request")
    res = d.get("response")
    asserts = d.get("assertions")
    body = res.get("body") if isinstance(res, dict) else None
    # 三处各自判：整体替身（response 整个被换成 marker）、只有 body、只有 logs。
    off: list[str] = []
    if _is_offloaded(res):
        off.append("response")
    elif _is_offloaded(body):
        off.append("response.body")
    if _is_offloaded(d.get("logs")):
        off.append("logs")
    msg = d.get("message")
    return CompareSide(
        run_id=run.id,
        started_at=iso_dt(run.started_at),
        trigger=run.trigger,
        subject_name=step.subject_name or run.subject_name,
        step_kind=step.kind,
        run_status=run.status,
        step_status=step.status,
        elapsed_ms=step.elapsed_ms,
        message=msg if isinstance(msg, str) and msg else None,
        request=req if isinstance(req, dict) else None,
        response=res if isinstance(res, dict) else None,
        assertions=[a for a in asserts if isinstance(a, dict)] if isinstance(asserts, list) else [],
        offloaded=off,
        truncated=bool(off),
    )


class CompareField(BaseModel):
    """差异列的一行：这一项两边比过了没有、差在哪几个键。"""
    key: str
    label: str
    # comparable=False 表示**这一项没法比**（任一侧缺内容 / 该项正文被外置过），
    # 与 comparable=True 且 changed=False 的「比过了、确实一样」是两句话 ——
    # 把前者画成后者就是把"不知道"说成"没问题"。
    comparable: bool
    # 「有没有变」单独一格，不靠界面去数 diff_keys：耗时这类项**没有键**可比，
    # 拿 diff_keys 的长度当"变了没有"会让它永远显示成"一样"。
    changed: bool
    # 变了的具体位置（顶层键名 / 断言的 类型·path）。空 = 没差或这一项是整值比对。
    diff_keys: list[str] = Field(default_factory=list)
    note: str | None = None


class RunStepCompareOut(BaseModel):
    compare_status: CompareStatus
    reason: str | None = None
    current: CompareSide | None = None
    baseline: CompareSide | None = None
    fields: list[CompareField] = Field(default_factory=list)
    # 扫过几次执行、在第几次上命中基线（0 = 没命中）。这个数字**只在 reason 那句话里出现**
    # （_no_baseline_reason 用它说"往前找了 N 次、各卡在哪道门上"），字段本身留给排查与单测：
    # 界面若另拼一句"找了 N 次没有"，就有了第二个数字出处，窗口一改必先漂在界面上。
    candidates_scanned: int = 0
    baseline_at: int | None = None
    # 这次比上次慢/快了多少毫秒（正 = 更慢）。放在**信封**而不是差异行的 diff_keys 里，两条理由：
    # ① 界面有两处要读它（差异列的「耗时」行 + 三栏顶部的耗时对照），一处出数两处读；
    # ② 单位与精度归前端 `shared/numfmt.fmtDuration`（本仓口径：单位只住 numfmt，页面不拼），
    #    后端发 "+3766ms" 那种串就是第二把尺子 —— 它会跟着中文文案走，而单位该跟着界面语言走。
    # None = 没法算（任一侧没有耗时），与 0（两侧一样快）是两句话。
    elapsed_delta_ms: int | None = None


def _node_of(summary_graph: Any, step_key: str) -> tuple[str, str] | None:
    """summary_graph 里该 key 的 (kind, name)；图里没有这个 key（UI/ADB 那类执行）→ None。

    children 有两处：容器的 `node.children` 与 if 的 `config.branches[].children`，
    两处都走 —— 与引擎 `scenario/graph.py:_iter` 同一走法。为什么照抄走法而不是 import 它：
    契约 4 要求执行核的依赖闭包最小（不许 import 任何 app.modules.*），而这里要的只是
    「按 key 找一个节点」，不是整套图协议。CONTAINER_KINDS 抄不全的后果也温和：
    走漏的分支两侧都取到 None，只是少一道锁，不会误配成同一步（身份还压在 step.kind 上）。
    """
    nodes = summary_graph.get("nodes") if isinstance(summary_graph, dict) else None
    if not isinstance(nodes, list):
        return None

    def walk(items: list[Any]) -> tuple[str, str] | None:
        for n in items:
            if not isinstance(n, dict):
                continue
            if n.get("key") == step_key:
                return (str(n.get("kind")), str(n.get("name")))
            kids = n.get("children")
            found = walk(kids) if isinstance(kids, list) else None
            if found is None:
                cfg = n.get("config")
                branches = cfg.get("branches") if isinstance(cfg, dict) else None
                for br in (branches if isinstance(branches, list) else []):
                    bc = br.get("children") if isinstance(br, dict) else None
                    if isinstance(bc, list):
                        found = walk(bc)
                        if found is not None:
                            break
            if found is not None:
                return found
        return None

    return walk(nodes)


def _identity(step: RunStepResult, graph_node: tuple[str, str] | None) -> tuple[Any, ...]:
    """「同一步」的指纹。主锁是**明细行自己的 kind**，图上节点的 (kind,name) 只在两侧都有节点
    时叠加 —— 见模块 docstring 门 3：UI/ADB 的步骤行在图里根本没有键，只靠图等于没锁。

    为什么**不**把 `subject_name` 放进来：UI 步骤行每行都带**用例名**（实测），场景步骤行带的是
    被调用的用例/接口名。前者改个用例名就会让全部步骤失去基线（改名不改步骤，那是假阴性），
    后者与图上节点的 name 是同一件事（抄两遍只会多一处漂移源）。数据集展开行（row_no>0）的
    subject_name 是数据行名，数据换了内容本来就该在差异列里看见，不该把它变成「没得比」。
    """
    return (step.kind, graph_node)


def _diff_keys(before: Any, after: Any) -> list[str]:
    """顶层键并集上判不等（与本仓既有的对照实现同一粒度：`settings/AuditDiffModal.tsx`
    的 `diffRows` 也是顶层键、不递归 —— 键级足够定位"改了哪一段"，值级高亮留给明细编辑器）。

    **只吃 dict**。给两个字符串它会返回空表（两侧都被兜成 `{}`）而空表的意思是"比过了、一样"
    —— 那是假绿，所以标量必须走 _diff_values，不许直接调这里。
    """
    b = before if isinstance(before, dict) else {}
    a = after if isinstance(after, dict) else {}
    out: list[str] = []
    for k in sorted({*b.keys(), *a.keys()}):
        if b.get(k) != a.get(k):
            out.append(k)
    return out


# 标量项（如「操作」那句话）变了以后差异列上的那一个标记。为什么不是空表：空表 = "比过了、
# 一样"（口径纪律）；为什么不是整段旧文案：差异列是"差在哪"的索引，全文左右两栏都有，
# 把两句话塞进一个 chip 里既撑破版面又让人误以为差异只有这么多。
_CONTENT_CHANGED = "内容不同"


def _diff_values(before: Any, after: Any) -> list[str]:
    """两边都是 dict 时按键级比，否则整项当一个值比（UI 步骤的「操作」是一句话，不是对象）。"""
    if isinstance(before, dict) and isinstance(after, dict):
        return _diff_keys(before, after)
    return [] if before == after else [_CONTENT_CHANGED]


def _assert_key(row: dict[str, Any], idx: int) -> str:
    parts = [str(row.get(p)) for p in _ASSERT_KEY_PARTS if row.get(p) is not None]
    return "·".join(parts) if parts else f"#{idx}"


def _assert_diff(before: list[dict[str, Any]], after: list[dict[str, Any]]) -> list[str]:
    """断言差异：按 (类型·path) 对齐，比 expected / actual / passed。

    重复键（同一句断言出现两次，数据集步骤常见）加 `#n` 后缀区分 —— 不加就会两边各自的
    第二行互相配上，把"两条都变了"算成"一条变了两次"。
    """

    def index(rows: list[dict[str, Any]]) -> dict[str, tuple[Any, Any, Any]]:
        seen: dict[str, int] = {}
        out: dict[str, tuple[Any, Any, Any]] = {}
        for i, r in enumerate(rows):
            k = _assert_key(r, i)
            n = seen.get(k, 0)
            seen[k] = n + 1
            out[k if n == 0 else f"{k}#{n + 1}"] = (r.get("expected"), r.get("actual"), r.get("passed"))
        return out

    b, a = index(before), index(after)
    out: list[str] = []
    for k in sorted({*b.keys(), *a.keys()}):
        if k not in b:
            out.append(k + " 只在这次")
        elif k not in a:
            out.append(k + " 只在上次")
        elif b[k] != a[k]:
            out.append(k)
    return out


async def _step_row(db: Any, run_id: str, step_key: str, row_no: int) -> RunStepResult | None:
    return (await db.execute(
        select(RunStepResult).where(
            RunStepResult.run_id == run_id,
            RunStepResult.step_key == step_key,
            RunStepResult.row_no == row_no,
        )
    )).scalars().first()


@service(
    perm="api:run:read", effect="read", name="run_step_compare",
    description="失败步对照：这一步**上一次通过**时（请求体 / 响应体 / 断言 / 耗时）与这次的差异；"
                "取不到可比基线时如实回 no_baseline，不退化成「没有差异」",
    http={"method": "GET", "path": "/runs/{run_id}/step-compare", "tags": ["execution"]},
    resident=False,
)
async def run_step_compare(payload: RunStepCompareIn, ctx) -> RunStepCompareOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:read")
    assert ctx.db is not None

    run = (await ctx.db.execute(
        select(RunRecord).where(RunRecord.id == payload.run_id,
                                RunRecord.project_id == payload.project_id)
    )).scalars().first()
    if run is None:
        # 跨项目一律 404（与 report_get / report_step_detail 同尺：不泄露存在性）。
        raise ApiError("not_found", "报告不存在", 404, {"run_id": payload.run_id})

    cur = await _step_row(ctx.db, run.id, payload.step_key, payload.row_no)
    if cur is None:
        arch = (await ctx.db.execute(
            select(RunArchive).where(
                RunArchive.run_id == run.id,
                RunArchive.step_key == payload.step_key,
                RunArchive.row_no == payload.row_no,
            )
        )).scalars().first()
        if arch is not None:
            # 冷表就没有 detail 列 —— 这一步的 body 随保留期 shed 了。
            # 这是"曾经可比、现在不可比"，与"从来就没有步骤明细"是两句话。
            return RunStepCompareOut(
                compare_status="archived",
                reason="这一步的明细已过报告保留期，只剩状态与耗时，没有可比对的请求/响应内容。",
                current=_side(run, arch),
            )
        # 热冷两表都没这一行。两种成因各有各的话，用一次廉价计数分开（run_id 上有索引）：
        # 整场执行一条步骤行都没有 = 这类执行本就不产步骤明细（接口/用例直跑只有 run_record
        # 上的整次快照）；有别的步骤行而没有这一行 = 指到了不存在的步骤。
        others = (await ctx.db.execute(
            select(RunStepResult.id).where(RunStepResult.run_id == run.id).limit(1)
        )).first()
        return RunStepCompareOut(
            compare_status="no_step",
            reason=("这次执行不产步骤级明细（直跑的接口/用例只留整次执行的请求与响应快照）"
                    if others is None else
                    "这一步没有明细行（可能是命令行或容器节点，只有叶子步骤落明细）。"),
        )

    current = _side(run, cur)
    # 这一步的身份。图上的节点只是身份的一半（UI/ADB 的步骤行在图里没有键），
    # 主锁是明细行自己的 kind —— 见模块 docstring 门 3 与 _identity。
    cur_ident = _identity(cur, _node_of(run.summary_graph, payload.step_key))

    # 候选：同一个对象、比这次更早、排除 debug（调试台随手跑的那几次口径与正式执行不同源，
    # 与 analysis/datasets.py 默认视图、api_test/home_services 的 fail_rate 同一条排除）。
    # 这里**不做** run_get / report_get 那条 `settle_dead_run` 查询即自愈：那是给状态上色用的，
    # 本端点的基线腿已经用 finished_at 挡掉了「没有结论」的那几次，当前这次即便僵在 running，
    # 这一步已落的明细也照实呈现（自愈要写库，一个 GET 不该有副作用）。
    stmt = (
        select(RunRecord)
        .where(RunRecord.project_id == payload.project_id,
               RunRecord.subject_type == run.subject_type,
               RunRecord.subject_id == run.subject_id,
               RunRecord.trigger != "debug",
               RunRecord.id != run.id,
               RunRecord.created_at < run.created_at)
        .order_by(RunRecord.created_at.desc(), RunRecord.id.desc())
        .limit(COMPARE_SCAN_RUNS)
    )
    candidates = list((await ctx.db.execute(stmt)).scalars().all())

    # 各道门各跳过几次，只为把「为什么没有基线」说成实话（见 _no_baseline_reason）。
    skipped = {"unfinished": 0, "not_same_step": 0, "not_passed": 0}
    for i, cand in enumerate(candidates, start=1):
        # 没跑完的执行不能当基线：用 finished_at 而非一份状态词表 —— 有结束时刻就有结论，
        # 不必再维护一份"哪些状态算终态"的副本（那份在 taskcenter 里，执行域不许 import）。
        if cand.finished_at is None:
            skipped["unfinished"] += 1
            continue
        prev = await _step_row(ctx.db, cand.id, payload.step_key, payload.row_no)
        if prev is None:
            # 那次执行没有这一步（图里插/删过这一步）。归进「不是同一步」而不是「没通过」：
            # 这一步当时压根不存在，说它"没通过"是给它扣了一顶没跑过的帽子。
            skipped["not_same_step"] += 1
            continue
        if _identity(prev, _node_of(cand.summary_graph, payload.step_key)) != cur_ident:
            # 同一个 key 上的步骤换了类型 / 画布改过名 → 不是同一步。跳过，继续往前找。
            skipped["not_same_step"] += 1
            continue
        if prev.status != _STEP_PASS:
            skipped["not_passed"] += 1
            continue
        base = _side(cand, prev)
        return RunStepCompareOut(
            compare_status="ok", current=current, baseline=base,
            fields=_fields(current, base), candidates_scanned=len(candidates), baseline_at=i,
            elapsed_delta_ms=_elapsed_delta(current, base),
        )

    return RunStepCompareOut(
        compare_status="no_baseline",
        reason=_no_baseline_reason(run, candidates, skipped),
        current=current, candidates_scanned=len(candidates),
    )


def _no_baseline_reason(run: RunRecord, candidates: list[RunRecord], skipped: dict[str, int]) -> str:
    """把「为什么没有基线」分情况说成实话：扫了几次、各卡在哪道门上。

    要分清楚是因为这三句话的**下一步动作完全不同**：往前找完都没通过 ⇒ 这一步可能一直没通过
    （该看失败趋势，不是看对照）；都不是同一步 ⇒ 用例改过（对照在这里天然无意义，别当成回归）；
    一次候选都没有 ⇒ 这就是头几次执行。含糊成「没有可比记录」会让人以为数据缺失、去查库。
    措辞避开「画布」「summary_graph」这类只对场景成立或纯属内部的名字（UI 用例没有画布）。
    """
    if not candidates:
        return (f"这是「{run.subject_name}」在这次口径下最早的一次执行"
                "（更早的正式执行还没有过），没有可比的历史。")
    parts: list[str] = []
    if skipped["not_passed"]:
        parts.append(f"{skipped['not_passed']} 次这一步当时也没通过")
    if skipped["not_same_step"]:
        parts.append(f"{skipped['not_same_step']} 次这一步当时还不存在或已经改了（加删过步骤、换过类型）")
    if skipped["unfinished"]:
        parts.append(f"{skipped['unfinished']} 次当时还没跑完")
    tail = "、".join(parts) if parts else "往前找到的执行都没能进入比对"
    # 扫描窗口装满时必须说「再往前没看」：窗口外的执行里可能正有一次是通过的，
    # 而「往前找了 10 次，没有一次通过」听起来像把历史翻完了 —— 那句话会让人放弃排查、
    # 接受"这一步本来就从来没对过"，而它只是没被看到。（装满 = 拿到的条数正好等于窗口上限，
    # 不必再查一次"还有没有更早的"：没装满时那半句不说就是实话。）
    capped = len(candidates) >= COMPARE_SCAN_RUNS
    scanned = f"最近 {len(candidates)} 次" if capped else f"{len(candidates)} 次"
    return (f"往前找了 {scanned}正式执行，没有一次是「同一步且通过」的：{tail}。"
            + ("再往前的执行不在这次扫描范围里，没有看过。" if capped else ""))


def _present(side: CompareSide) -> set[str]:
    """这一侧**实际落了**哪些可对照项（"这一项有内容"的判据 = 至少一侧有内容，见 _fields）。

    为什么必须按数据决定行集而不是固定四行：实测 UI/ADB 的步骤明细只有 `{message, assertions}`
    （没有 request/response），场景与接口步则是 `{request, response, assertions, logs}`。
    固定四行会让 D682 那条路（UI 用例失败提的缺陷）上来就挂着两行永远灰着的
    「请求体／响应体 —— 有一侧没有这项内容」，把"这类执行本来就不产这项"说成"数据好像缺了"，
    这正是口径纪律要禁的那种噪音。"""
    got: set[str] = set()
    if side.message:
        got.add("message")
    if side.request:
        got.add("request")
    if side.response:
        got.add("response")
    if side.assertions:
        got.add("assertions")
    return got


def _fields(cur: CompareSide, base: CompareSide) -> list[CompareField]:
    """差异列。**行集按数据决定**（见 _present），每行**逐条判可比性**：任一侧缺内容、
    或这项正文被外置过，就标「没法比」，绝不当成"一样"；也绝不拿 2KB 预览去和完整正文
    比出一条假差异（口径纪律：不知道 ≠ 没问题；假差异会让人去查一段根本不存在的改动）。"""
    out: list[CompareField] = []
    have = _present(cur) | _present(base)

    def body_offloaded(side: CompareSide) -> bool:
        # 响应体是否被裁过 = 整体替身 或 只有 body 被替身
        return "response" in side.offloaded or "response.body" in side.offloaded

    def add(key: str, label: str, before: Any, after: Any, *, off_any: bool = False) -> None:
        if not before or not after:
            # 有一侧为空。注意空串/空 dict 也算空（`not` 而不是 `is None`）：
            # 一边落了 `{}`、另一边落了整份报文，那是"那次没发请求"，不是"报文全变了"。
            out.append(CompareField(key=key, label=label, comparable=False, changed=False,
                                    note="有一侧没有这项内容（那次执行可能没发请求，或这一步当时没跑到）"))
            return
        if off_any:
            out.append(CompareField(key=key, label=label, comparable=False, changed=False,
                                    note="有一侧的正文已按报告保留策略外置，库里只剩前 2KB 预览，"
                                         "全文要点开那一次报告的制品看"))
            return
        # 参数序是（上次, 这次）：`_diff_keys` 报的是"从上次到这次动了哪些键"，
        # 传反了会报成"这次改回去的方向"，界面上一切二（差异列的箭头方向就是这个语义）。
        keys = _diff_values(before, after)
        out.append(CompareField(key=key, label=label, comparable=True,
                                changed=bool(keys), diff_keys=keys))

    # 「这一步做了什么」排在最前：UI 路上它是唯一有内容的正文项，场景路上它也是最先看的一行
    # （定位器与目标 URL 的改动都在这一句里，比报文键名更早指认"是不是同一步操作"）。
    if "message" in have:
        add("message", "操作", base.message, cur.message)
    if "request" in have:
        add("request", "请求体", base.request, cur.request)
    if "response" in have:
        add("response", "响应体", base.response, cur.response,
            off_any=body_offloaded(cur) or body_offloaded(base))
    if "assertions" in have:
        keys = _assert_diff(base.assertions, cur.assertions)
        out.append(CompareField(key="assertions", label="断言", comparable=True,
                                changed=bool(keys), diff_keys=keys))

    # 耗时恒出行：两侧都有 elapsed_ms 列（nullable 但引擎必落），拿不到时是"没记录"而非"没这项"。
    # 差值不在这里出串（单位归前端 numfmt），只出 changed：差异列只说"变了/没变/没法比"。
    delta = _elapsed_delta(cur, base)
    if delta is None:
        out.append(CompareField(key="elapsed", label="耗时", comparable=False, changed=False,
                                note="有一侧没有耗时记录"))
    else:
        out.append(CompareField(key="elapsed", label="耗时", comparable=True,
                                changed=delta != 0))
    return out


def _elapsed_delta(cur: CompareSide, base: CompareSide) -> int | None:
    """这次比上次慢了多少毫秒（正 = 更慢）。None = 有一侧没记录，与 0（一样快）是两句话。"""
    if cur.elapsed_ms is None or base.elapsed_ms is None:
        return None
    return cur.elapsed_ms - base.elapsed_ms


# —————————————————————————— 「标记为已知问题」腿 ——————————————————————————
# 计划 ⑤ 原话：「底部三个动作：重跑这一条 / 重跑本次全部失败 / 提缺陷；『标记为已知问题』
# 写 fake_error 并留操作人」。**业主 2026-12-15 裁定「新列不改口径」**，所以这里的落点是：
# 只记「谁在什么时候把这一步认成已知问题、说了句什么」，**不写 `fake_error`、不动
# `run_record.status`、不碰任何通过率**。为什么不写 fake_error：它是 D325 由误报规则**算出来**
# 的结论（`api_test/services.py:745`），它参与的终态/分母谓词散在五个模块五个常量里
# （core/automation_sync、api_test/services、scenario/orchestration、taskcenter/schemas、
# testplan/services），人手一按就把一次真实故障从分子挪进「已执行、不追究」—— 那是产品裁定，
# 不是这条记录该顺手替业主做的事。标记因此是**给人读的一句人话**，不是给机器算的一个数。
#
# 存哪：`run_step_known_issue`（迁移 0107），不是 `run_step_result` 上的列 —— 后者会被保留期
# 清理整批 DELETE，标记活不过 90 天；理由与列选型逐条写在那张表的建表迁移与模型 docstring 里。
# 一行 = 当前是标记状态，撤销 = 删行（两态列会让每个读腿多背一条 WHERE，漏一处就复活旧标记）。

# 备注长度上限。**不是设计出来的数**：这个字段是 Text（无库级上限），限长只为挡掉
# 把整段排查记录灌进标记里（那该写在缺陷单上，缺陷单才有正文与附件）。取 2000 的依据是
# 本仓既有自由文本字段的同一档（`shared/` 里没有更小的通用常量；缺陷正文走的是 Text 不限长，
# 而这条不是正文）。422 而不是截断：截断会静默改人写的话。
NOTE_MAX_CHARS = 2000


class KnownIssueIn(BaseModel):
    project_id: str
    run_id: str
    step_key: str
    row_no: int = 0
    # 可空：标记这个动作本身已经说完主事实（「这一步的失败我们认了」），逼人写一段话才准标记
    # 会把「先标掉、回头补说明」这条路堵死，而那条路才是这个功能在告警刷屏里的真实用法。
    note: str | None = Field(default=None, max_length=NOTE_MAX_CHARS)


class KnownIssueOut(BaseModel):
    ok: bool = True
    step_key: str
    row_no: int
    marked: bool
    note: str | None = None
    marked_by: str | None = None
    marked_by_name: str | None = None
    marked_at: str | None = None


async def _run_in_project(db: Any, project_id: str, run_id: str) -> RunRecord:
    """取 run 并校项目；跨项目一律 404（与 report_get / run_step_compare 同尺：不泄露存在性）。"""
    run = (await db.execute(
        select(RunRecord).where(RunRecord.id == run_id, RunRecord.project_id == project_id)
    )).scalars().first()
    if run is None:
        raise ApiError("not_found", "报告不存在", 404, {"run_id": run_id})
    return run


async def _mark_row(db: Any, run_id: str, step_key: str, row_no: int) -> RunStepKnownIssue | None:
    return (await db.execute(
        select(RunStepKnownIssue).where(
            RunStepKnownIssue.run_id == run_id,
            RunStepKnownIssue.step_key == step_key,
            RunStepKnownIssue.row_no == row_no,
        )
    )).scalars().first()


async def _mark_out(db: Any, row: RunStepKnownIssue | None) -> KnownIssueOut:
    """出参带**标记人姓名**，所以走一次 app_user 表名 join（同 report_services 的 created_by_name，
    契约 4 不许 import iam.models）。查不到名字时 marked_by_name 为 None 而不是把 id 顶上去：
    界面那一格是给人读的，一串 uuid 比「不知道」更难解释。"""
    if row is None:
        return KnownIssueOut(ok=True, step_key="", row_no=0, marked=False)
    name = (await db.execute(
        select(APP_USER.c.name).where(APP_USER.c.id == row.marked_by)
    )).scalar_one_or_none()
    return KnownIssueOut(
        ok=True, step_key=row.step_key, row_no=row.row_no, marked=True,
        note=row.note, marked_by=row.marked_by, marked_by_name=name,
        marked_at=iso_dt(row.marked_at),
    )


async def _assert_step_exists(db: Any, run_id: str, step_key: str, row_no: int) -> None:
    """这一步得真有那么一行明细，否则标记会挂在一个不存在的坐标上。

    为什么这算错误而不是无害：标记按 (run_id, step_key, row_no) 精确寻址，而报告页那个按钮
    就在明细行上 —— 能点就说明行在。走到这里行却不在，只有两种可能：入参是别人手搓的
    （404 比静默成功诚实），或者刚被保留期清理搬走（那时该说「已过保留期」，因为标记还会
    留下一条**永远不会再被显示**的孤儿行 —— 那种"标上了但谁也看不到"的状态必须当场拒绝）。
    冷表 `run_archive` 也查：它的行没被删，只是热表行没了，此时报告页仍显示这一步。
    """
    hot = (await db.execute(
        select(RunStepResult.id).where(
            RunStepResult.run_id == run_id,
            RunStepResult.step_key == step_key,
            RunStepResult.row_no == row_no,
        ).limit(1)
    )).first()
    if hot is not None:
        return
    cold = (await db.execute(
        select(RunArchive.run_id).where(
            RunArchive.run_id == run_id,
            RunArchive.step_key == step_key,
            RunArchive.row_no == row_no,
        ).limit(1)
    )).first()
    if cold is not None:
        raise ApiError("archived", "这一步的明细已过报告保留期，不能再标记为已知问题", 409,
                       {"run_id": run_id, "step_key": step_key, "row_no": row_no})
    raise ApiError("not_found", "这一步没有明细行", 404,
                   {"run_id": run_id, "step_key": step_key, "row_no": row_no})


@service(
    perm="api:run:update", effect="write", name="run_step_known_issue_mark",
    description="把某次执行的某一步标记为已知问题（只记录操作人与备注，**不改通过率、不写 fake_error、"
                "不动执行状态**）；再标一次是改备注，不是叠一条",
    http={"method": "POST", "path": "/runs/{run_id}/steps/{step_key}/known-issue", "tags": ["execution"]},
    tool=False, resident=False,
)
async def run_step_known_issue_mark(payload: KnownIssueIn, ctx) -> KnownIssueOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:update")
    assert ctx.db is not None
    await _run_in_project(ctx.db, payload.project_id, payload.run_id)
    await _assert_step_exists(ctx.db, payload.run_id, payload.step_key, payload.row_no)

    row = await _mark_row(ctx.db, payload.run_id, payload.step_key, payload.row_no)
    if row is None:
        ctx.db.add(RunStepKnownIssue(
            run_id=payload.run_id, step_key=payload.step_key, row_no=payload.row_no,
            note=payload.note, marked_by=ctx.user_id,
        ))
    else:
        # 重复标记 = 改备注（幂等）。不 409：界面上「又点了一次」与「想补一句话」按点击区分
        # 不出来，而 409 会让人以为没标上、去重试，重试又撞一次 —— 一个只会让人怀疑界面的错误码。
        # marked_by/marked_at **不更新**：那两个字段回答的是「谁最早认的这件事、什么时候认的」，
        # 后一个人补备注不该把结论改成自己的名字。（撤销过再重标会换人，那是新的一次认定，
        # 语义正确。）
        row.note = payload.note
    await ctx.db.flush()
    return await _mark_out(ctx.db, await _mark_row(ctx.db, payload.run_id, payload.step_key, payload.row_no))


@service(
    perm="api:run:update", effect="destructive", name="run_step_known_issue_clear",
    description="撤销某一步的已知问题标记（删这一行；通过率与执行状态本来就没被它改过，因此无需回滚）",
    http={"method": "DELETE", "path": "/runs/{run_id}/steps/{step_key}/known-issue",
          "tags": ["execution"]},
    tool=False, resident=False,
)
async def run_step_known_issue_clear(payload: KnownIssueIn, ctx) -> KnownIssueOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:update")
    assert ctx.db is not None
    await _run_in_project(ctx.db, payload.project_id, payload.run_id)
    row = await _mark_row(ctx.db, payload.run_id, payload.step_key, payload.row_no)
    if row is None:
        # 幂等成功，不 404：撤销的语义是「我要它处于未标记状态」，本来就没标 ⇒ 诉求已满足。
        # 报 404 会让「两个人同时点撤销」里的后一个人看到一个红色错误，而那件事毫无异常。
        # 与标记腿不对称是有意的：那边入参指向一个不存在的步骤是**错**，这边"没标过"不是错。
        # 因此这里也不查 _assert_step_exists：撤销一条孤儿标记同样应当成功（并顺手清掉它）。
        return KnownIssueOut(ok=True, step_key=payload.step_key, row_no=payload.row_no, marked=False)
    await ctx.db.delete(row)
    await ctx.db.flush()
    return KnownIssueOut(ok=True, step_key=payload.step_key, row_no=payload.row_no, marked=False)
