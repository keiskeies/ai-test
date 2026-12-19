"""测试管理首页统计 @service（D388 / MS TrackController 只读投影面，§210.58）。

composition 模块（与 analysis/workbench 同族）：三条只读 GET slice 正向读 defect /
testplan 领域模型。形状照 `workbench/panels.py` 的 `defect_handlers` 段（`@service(effect="read")`
+ 逐段判内容权限位、缺位降级不拖垮整页）与 `analysis/services.py` 的两层权限位。

**两层权限位**（§140.1 同形）：进门位统一 `track:read`（`ctx.require`，缺位 403——
纯代码通配位，零迁移：READONLY 的 `*:read` 已覆盖）；内容位逐 slice 复用
`defect:defect:read`（slice①）／`testplan:plan:read`（slice②③）。缺内容位时该 slice
**降级为空 + 点名**（200，`state.ok=False`），不拖垮整页——track 首页一次打三条。

**词表 B4 同源红线**：本文件不抄第三份词表——缺陷轴复用 `defect.models` 的
`DEFECT_STATUSES`/`DEFECT_END_STATUSES`（workbench 缺陷处理人段同口径）；失败判定复用
`testplan.services` 的 `FAILING_STATUSES`/`PERF_FAILING_STATUSES` 命名常量（不是手抄
`("failed","error")`）；分桶复用 `shared/daywindow` 的 `window_start_utc`（全仓一份尺）；
G13 扩展段再复用 `functional.models.PRIORITIES`（等级四档）、`review.models` 的结论词表值
（经 `CaseReviewCase.result` 列语义）与 `review.queries.my_todo_review_ids`（待我评审谓词
全仓一份，workbench 同先例）、`execution.timefmt.APP_USER`（表名反射，执行人/责任人名字批量补）。

**G13 扩展（1.3 派工）**：八条新只读 slice（priority/coverage/owner/review-rate/my-review/
pass-rate/failed-top/schedules），全部收在本文件（main.py 已登记本模块，零新增登记）。
老三条的假缺口口径**不推翻**：slice③ 仍是「当前失败态」；新增的 failed-top 是**执行次数**
聚合（run_record/perf_run 历史失败次数），与「关联行当前态」是两把尺、两张卡，note 各自点名。
「每计划 bug」维持不做（defect_case_link 无 plan_id 的事实没变）。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from pydantic import BaseModel
from sqlalchemy import String, and_, column, func, or_, select, table

from app.core.permissions import match_perm
from app.core.service import ensure_project_access, service
from app.modules.defect.models import DEFECT_END_STATUSES, DEFECT_STATUSES, Defect
from app.modules.execution.timefmt import APP_USER
from app.modules.functional.models import PRIORITIES, FunctionalCase, FunctionalCaseAutomationLink
from app.modules.review.models import (
    REVIEW_STAGES,
    CaseReview,
    CaseReviewCase,
    CaseReviewReviewer,
)
from app.modules.review.queries import my_todo_review_ids
from app.modules.schedule.models import ScheduleTask
from app.modules.testplan.models import (
    PlanCaseLink,
    PlanFunctionalExec,
    PlanRecord,
    PlanReport,
)
from app.modules.testplan.services import (
    FAILING_STATUSES,
    PERF_FAILING_STATUSES,
    PERF_RUN,
    RUN_RECORD,
)
from app.modules.track import schemas
from app.shared.daywindow import (
    DEFAULT_WINDOW_DAYS,
    DISPLAY_TZ,
    day_local,
    window_start_utc,
    window_until_naive,
)

# slice ② 的 4 显示类＝本仓 6 类 subject_type 里 MS 那 4 张卡（见 schemas.TRACK_DISPLAY_TYPES）。
# 失败判定按 type 分三路（§210.58.2 第 3 条）：接口/场景/UI/ADB 走 run_record（非 debug 失败），
# 性能走 perf_run，功能走人工结论。这里只挑「本仓算得出」的，其余不假装。
_AUTO_TYPES: frozenset[str] = frozenset(("api_case", "scenario", "ui_case", "adb_case", "ui_scenario"))
_FUNC_TYPE: str = "functional_case"
_PERF_TYPE: str = "perf_case"
# slice ③ 首页清单的上限（total 仍按全量失败行报，items 裁到这条线；同 workbench HANDLER_LIMIT 纪律）。
FAILED_ITEM_LIMIT = 100
# G13 的 TOP 类清单上限：MS 首页失败 TOP 榜是 10 行（对位值，非拍脑袋）；owner/schedules
# 同借这条线——首页卡片只画 TOP，长尾进 other_count/enabled_total 如实报，不静默丢数。
TOP_LIMIT = 10
# 评审结论终态两值＝review.models.CASE_RESULTS 里除 "pending" 外的两支（写入方是评审域
# 自己；这里用字面量是因为它就是列注释钉死的 stable wire 值，与 workbench 直传 result 同源）。
_REVIEW_DONE: tuple[str, ...] = ("pass", "fail")
# SQLite/MySQL 绑定参数上限的既有分块纪律（照 _link_results 的 300，见 testplan/services.py:2205）。
_CHUNK = 300


def _no_perm(perm: str) -> schemas.SectionState:
    return schemas.SectionState(ok=False, reason="no_perm", detail="缺 " + perm)


# ═══════════ ① /track/bug（BugStatistics 的诚实投影：只画本仓算得出的） ═══════════
@service(
    perm="track:read", effect="read", name="track_bug",
    description="缺陷计数（D388，对位 MS BugStatistics 的诚实投影）：项目全域未回收缺陷的"
                "total/未结/按状态/近 7 天新建。只画本仓算得出的——不含「每计划 bug」与"
                "「累计失败次数」（defect_case_link 无 plan_id、无失败累计列，画 0＝伪造数据源）。"
                "缺 defect:defect:read 时该段降级为空 + 点名（200，不 403）。",
    http={"method": "GET", "path": "/track/bug", "tags": ["track"]},
    resident=False,
)
async def track_bug(payload: schemas.TrackIn, ctx) -> BaseModel:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("track:read")
    assert ctx.db is not None
    db = ctx.db
    out = schemas.TrackBugOut()
    if not match_perm(ctx.perms, "defect:defect:read"):
        out.state = _no_perm("defect:defect:read")
        return out

    since = window_start_utc(datetime.now(UTC))
    # 一条 GROUP BY status 拿齐 总数/按状态/未结（回收站不进数，同 workbench 缺陷处理人段）；
    # 近 7 天新建单起一条（created_at 谓词与 status 分组正交，塞进同一查询只会造出多一维）。
    rows = (await db.execute(
        select(Defect.status, func.count()).where(
            Defect.project_id == pid, Defect.recycled.is_(False)
        ).group_by(Defect.status)
    )).all()
    seen: set[str] = set()
    for status, n in rows:
        out.total += int(n)
        out.by_status[str(status)] = out.by_status.get(str(status), 0) + int(n)
        seen.add(str(status))
        if str(status) not in DEFECT_END_STATUSES:
            out.unclosed += int(n)
    # 词表三档固定列出 + 词表外实见值另起（同 workbench 缺陷统计轴：词表改过、存量行不改）
    out.statuses = list(DEFECT_STATUSES) + sorted(seen - set(DEFECT_STATUSES))
    out.this_week = int((await db.execute(
        select(func.count()).select_from(Defect).where(
            Defect.project_id == pid, Defect.recycled.is_(False), Defect.created_at >= since
        )
    )).scalar_one())
    # 遗留率＝未结/总数（对位 MS 测试计划遗留缺陷统计的「遗留率」维度）；复用 _rate：分母 0 ⇒ None。
    out.residual_rate = _rate(out.unclosed, out.total)
    return out


# ═══════════ ② /track/relevance（四类用例关联计数） ═════════════════════
@service(
    perm="track:read", effect="read", name="track_relevance",
    description="用例关联计数（D388，对位 MS 用例相关统计）：本项目 plan_case_link 按"
                "subject_type 分桶计数。本仓 6 类，本视图只显 MS 那 4 类（有数的出卡，count 可为 0）；"
                "其余 2 类（功能/ADB）若存在进 undisplayed 如实回显，不假装能画。"
                "缺 testplan:plan:read 时该段降级为空 + 点名（200）。",
    http={"method": "GET", "path": "/track/relevance", "tags": ["track"]},
    resident=False,
)
async def track_relevance(payload: schemas.TrackIn, ctx) -> BaseModel:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("track:read")
    assert ctx.db is not None
    db = ctx.db
    out = schemas.TrackRelevanceOut()
    if not match_perm(ctx.perms, "testplan:plan:read"):
        out.state = _no_perm("testplan:plan:read")
        return out

    counts: dict[str, int] = {
        str(st): int(n) for st, n in (await db.execute(
            select(PlanCaseLink.subject_type, func.count()).where(
                PlanCaseLink.project_id == pid
            ).group_by(PlanCaseLink.subject_type)
        )).all()
    }
    # 4 显示类恒出卡（count 可为 0＝该类型确实没挂关联）；MS 只显 4 类，不假装 6 类都能画。
    for t in schemas.TRACK_DISPLAY_TYPES:
        out.buckets.append(schemas.TrackRelevanceBucket(
            type=t, label=schemas.SUBJECT_TYPE_LABELS[t], count=counts.get(t, 0)))
    # 其余 2 类（本仓 6 类里有、但没进那 4 卡的）：真有数的才进 undisplayed 如实回显。
    for t in schemas.SUBJECT_TYPE_LABELS:
        if t not in schemas.TRACK_DISPLAY_TYPES and counts.get(t, 0) > 0:
            out.undisplayed.append(t)
    return out


# ═══════════ ③ /track/failed-cases（ExecutedCaseInfoDTO 形：当前失败态清单） ═══════════
@service(
    perm="track:read", effect="read", name="track_failed_cases",
    description="计划里处于失败态的用例清单（D388，对位 MS ExecutedCaseInfoDTO）：接口/场景/UI/ADB"
                "＝存在失败 run_record（status∈FAILING_STATUSES、非 debug）、性能＝存在失败 perf_run"
                "（status∈PERF_FAILING_STATUSES）、功能＝人工结论为 fail。失败判定复用 testplan 步 3 那把尺，"
                "不手抄。只给「当前失败态」不给累计次数（本仓无 failureTimes 列）。"
                "缺 testplan:plan:read 时该段降级为空 + 点名（200）。",
    http={"method": "GET", "path": "/track/failed-cases", "tags": ["track"]},
    resident=False,
)
async def track_failed_cases(payload: schemas.TrackIn, ctx) -> BaseModel:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("track:read")
    assert ctx.db is not None
    db = ctx.db
    out = schemas.TrackFailedOut()
    if not match_perm(ctx.perms, "testplan:plan:read"):
        out.state = _no_perm("testplan:plan:read")
        return out

    raw = (await db.execute(
        select(PlanCaseLink.id, PlanCaseLink.plan_id,
               PlanCaseLink.subject_type, PlanCaseLink.subject_id, PlanCaseLink.subject_name)
        .where(PlanCaseLink.project_id == pid)
    )).all()
    # 拆成纯字符串五元组（Row 索引对 mypy/驱动类型不友好，照 _link_results 的 str() 折形）：
    # (link_id, plan_id, subject_type, subject_id, subject_name)。
    links: list[tuple[str, str, str, str, str]] = [
        (str(a), str(b), str(c), str(d), str(e)) for a, b, c, d, e in raw
    ]
    if not links:
        return out  # 无关联行：total 0 / items 空（真空，不是没取到）

    # 三路失败源各取「本项目的失败键」集合，再回落到关联行上判定。分块照 300 纪律（_link_results 同款）。
    auto_pairs = sorted({(stype, sid) for _, _, stype, sid, _ in links if stype in _AUTO_TYPES})
    failing_pairs: set[tuple[str, str]] = set()
    for i in range(0, len(auto_pairs), _CHUNK):
        chunk = auto_pairs[i:i + _CHUNK]
        rows = (await db.execute(
            select(RUN_RECORD.c.subject_type, RUN_RECORD.c.subject_id).where(
                RUN_RECORD.c.project_id == pid,
                RUN_RECORD.c.status.in_(FAILING_STATUSES),
                RUN_RECORD.c.trigger != "debug",
                or_(*[and_(RUN_RECORD.c.subject_type == st, RUN_RECORD.c.subject_id == sid)
                      for st, sid in chunk]),
            ).distinct()
        )).all()
        failing_pairs.update((str(st), str(sid)) for st, sid in rows)

    perf_ids = sorted({sid for _, _, stype, sid, _ in links if stype == _PERF_TYPE})
    failing_perf: set[str] = set()
    for i in range(0, len(perf_ids), _CHUNK):
        chunk_ids = perf_ids[i:i + _CHUNK]
        failing_perf.update(
            str(c) for c in (await db.execute(
                select(PERF_RUN.c.case_id).where(
                    PERF_RUN.c.project_id == pid,
                    PERF_RUN.c.status.in_(PERF_FAILING_STATUSES),
                    PERF_RUN.c.case_id.in_(chunk_ids),
                ).distinct()
            )).scalars().all())

    func_case_ids = sorted({sid for _, _, stype, sid, _ in links if stype == _FUNC_TYPE})
    failing_func: set[str] = set()
    if func_case_ids:
        failing_func.update(
            str(c) for c in (await db.execute(
                select(PlanFunctionalExec.case_id).where(
                    PlanFunctionalExec.project_id == pid,
                    PlanFunctionalExec.result == "fail",
                    PlanFunctionalExec.case_id.in_(func_case_ids),
                ).distinct()
            )).scalars().all())

    failing_links: list[tuple[str, str, str, str]] = []
    for link_id, plan_id, stype, sid, sname in links:
        if stype in _AUTO_TYPES:
            hit = (stype, sid) in failing_pairs
        elif stype == _PERF_TYPE:
            hit = sid in failing_perf
        else:  # functional_case
            hit = sid in failing_func
        if hit:
            failing_links.append((link_id, plan_id, stype, sname))

    out.total = len(failing_links)
    # plan_name 批量补一次（同 workbench 的「处理人名字批量补一次」纪律）。
    plan_names = {
        str(p): str(n) for p, n in (await db.execute(
            select(PlanRecord.id, PlanRecord.name).where(
                PlanRecord.id.in_(sorted({pl for _, pl, _, _ in failing_links})))
        )).all()
    } if failing_links else {}
    # total 全量报、items 裁到上限（首页清单，不整页拉全量失败行）。
    for link_id, plan_id, stype, sname in failing_links[:FAILED_ITEM_LIMIT]:
        out.items.append(schemas.TrackFailedCase(
            id=link_id, subject_type=stype, subject_name=sname,
            plan_name=plan_names.get(plan_id, ""),
        ))
    return out


# ═══════════════ G13 扩展 slice（④–⑪，2026-12-08 派工 1.3）═══════════════
#
# 跨域读法沿本文件既有口径：组合层正向读领域模型（workbench 同族先例），人名批量补
# 一次走 execution.timefmt.APP_USER 表名反射。failed-top 需要 RUN_RECORD 反射里没有的
# subject_name/聚合列，本地补一只带名列的反射（列对 execution.models.RunRecord 现核，
# 照 testplan 反射 RUN_RECORD 的同款做法——不改共享表对象，那文件不归 track）。

# 列对 execution/models.py::RunRecord 现核（subject_name 是出生快照名，删对象后仍可读）。
RUN_RECORD_NAMED = table(
    "run_record",
    column("project_id"),
    column("subject_type"),
    column("subject_id"),
    column("subject_name"),
    column("status"),
    column("trigger"),
)
# 列对 performance/models.py::PerfRun 现核（case_name 同为快照名；比共享 PERF_RUN 反射多带它）。
PERF_RUN_NAMED = table(
    "perf_run",
    column("project_id"),
    column("case_id"),
    column("case_name"),
    column("status"),
)


def _rate(numer: int, denom: int) -> float | None:
    """率：分母 0 ⇒ None（前端画「—」）——D10「不拿 0 冒充没数据」的算术侧。"""
    return numer / denom if denom else None


async def _user_names(db, ids: set[str]) -> dict[str, str]:
    """user_id → 名字，批量补一次（APP_USER 表名反射，同 workbench 的名字批量补纪律）。

    反射列无类型，比对统一两侧转字符串（与 workbench 的 `cast(APP_USER.c.id, String(36))`
    join 同一事实的另一种写法）。
    """
    if not ids:
        return {}
    rows = (await db.execute(
        select(APP_USER.c.id, APP_USER.c.name).where(func.cast(APP_USER.c.id, String(36)).in_(sorted(ids)))
    )).all()
    return {str(i): str(n) for i, n in rows}


# ═══════════ ④ /track/priority（功能用例按等级计数，MS 首页「用例数量按等级」）═══════════
@service(
    perm="track:read", effect="read", name="track_priority",
    description="未回收功能用例按等级计数（G13）：词表复用 functional.models.PRIORITIES"
                "（本仓是 P0–P3 四档，不是 MS 首页的三档，按本仓词表如实出四档）；"
                "词表外存量值另起 out_of_vocab 如实回显。缺 functional:case:read 时降级为空 + 点名（200）。",
    http={"method": "GET", "path": "/track/priority", "tags": ["track"]},
    resident=False,
)
async def track_priority(payload: schemas.TrackIn, ctx) -> BaseModel:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("track:read")
    assert ctx.db is not None
    db = ctx.db
    out = schemas.TrackPriorityOut()
    if not match_perm(ctx.perms, "functional:case:read"):
        out.state = _no_perm("functional:case:read")
        return out

    rows = (await db.execute(
        select(FunctionalCase.priority, func.count()).where(
            FunctionalCase.project_id == pid, FunctionalCase.status != "recycled"
        ).group_by(FunctionalCase.priority)
    )).all()
    counts: dict[str, int] = {str(p): int(n) for p, n in rows}
    for lv in PRIORITIES:  # 词表四档恒出（count 0＝该档确实没用例，不是没取到）
        out.buckets.append(schemas.TrackPriorityBucket(level=lv, count=counts.get(lv, 0)))
        out.total += counts.get(lv, 0)
    out.out_of_vocab = sorted(set(counts) - set(PRIORITIES))
    out.total += sum(counts[k] for k in out.out_of_vocab)
    return out


# ═══════════ ⑤ /track/coverage（自动化覆盖率，分子分母都摆到页面上）═══════════
@service(
    perm="track:read", effect="read", name="track_coverage",
    description="功能用例自动化覆盖率（G13）：分子＝挂有自动化关联"
                "（functional_case_automation_link）的未回收功能用例数，分母＝未回收功能用例数。"
                "分母 0 ⇒ rate=None（前端画「—」，不画 0%）。缺 functional:case:read 时降级为空 + 点名（200）。",
    http={"method": "GET", "path": "/track/coverage", "tags": ["track"]},
    resident=False,
)
async def track_coverage(payload: schemas.TrackIn, ctx) -> BaseModel:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("track:read")
    assert ctx.db is not None
    db = ctx.db
    out = schemas.TrackCoverageOut()
    if not match_perm(ctx.perms, "functional:case:read"):
        out.state = _no_perm("functional:case:read")
        return out

    out.case_total = int((await db.execute(
        select(func.count()).select_from(FunctionalCase).where(
            FunctionalCase.project_id == pid, FunctionalCase.status != "recycled"
        )
    )).scalar_one())
    # 分子走 join：只数「关联挂在未回收用例上」的 distinct 用例——挂在回收站用例上的关联
    # 不进分子（分子分母同一把尺，否则覆盖数可虚高于分母）。
    out.covered = int((await db.execute(
        select(func.count(func.distinct(FunctionalCaseAutomationLink.case_id)))
        .select_from(FunctionalCaseAutomationLink)
        .join(FunctionalCase, FunctionalCase.id == FunctionalCaseAutomationLink.case_id)
        .where(FunctionalCaseAutomationLink.project_id == pid,
               FunctionalCase.status != "recycled")
    )).scalar_one())
    out.rate = _rate(out.covered, out.case_total)
    return out


# ═══════════ ⑥ /track/owner（功能用例责任人分布，TOP + 长尾如实报）═══════════
@service(
    perm="track:read", effect="read", name="track_owner",
    description="未回收功能用例按责任人（owner_id）分布（G13）：按用例数降序裁到 TOP 上限，"
                "长尾进 other_count 不静默丢数；owner 为空＝未定责（真实状态，单列一段）。"
                "名字批量补一次（APP_USER 反射）。缺 functional:case:read 时降级为空 + 点名（200）。",
    http={"method": "GET", "path": "/track/owner", "tags": ["track"]},
    resident=False,
)
async def track_owner(payload: schemas.TrackIn, ctx) -> BaseModel:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("track:read")
    assert ctx.db is not None
    db = ctx.db
    out = schemas.TrackOwnerOut()
    if not match_perm(ctx.perms, "functional:case:read"):
        out.state = _no_perm("functional:case:read")
        return out

    rows = (await db.execute(
        select(FunctionalCase.owner_id, func.count()).where(
            FunctionalCase.project_id == pid, FunctionalCase.status != "recycled"
        ).group_by(FunctionalCase.owner_id)
        # 排序确定性：同数按 owner_id 升序（NULL 在两库都按最小参与排序，方向一致），
        # 未定责段与并列段都可复现，TOP 裁线不因驱动差异抖动。
        .order_by(func.count().desc(), FunctionalCase.owner_id)
    )).all()
    buckets: list[tuple[str | None, int]] = [
        (None if uid is None else str(uid), int(n)) for uid, n in rows
    ]
    out.total = sum(n for _, n in buckets)
    head, tail = buckets[:TOP_LIMIT], buckets[TOP_LIMIT:]
    out.other_count = sum(n for _, n in tail)
    name_map = await _user_names(db, {u for u, _ in head if u is not None})
    for uid, n in head:
        out.items.append(schemas.TrackOwnerItem(
            user_id=uid, name=name_map.get(uid, "") if uid else "", count=n))
    return out


# ═══════════ ⑦ /track/review-rate（用例评审率：分母＝进入评审的行）═══════════
@service(
    perm="track:read", effect="read", name="track_review_rate",
    description="用例评审率（G13）：分母＝进入评审的用例行（case_review_case）总数，"
                "分子＝结论终态（pass/fail）的行——分母**不是**功能用例全集（页面文案必须写明）。"
                "分母 0 ⇒ rate=None（前端画「—」）。缺 review:review:read 时降级为空 + 点名（200）。",
    http={"method": "GET", "path": "/track/review-rate", "tags": ["track"]},
    resident=False,
)
async def track_review_rate(payload: schemas.TrackIn, ctx) -> BaseModel:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("track:read")
    assert ctx.db is not None
    db = ctx.db
    out = schemas.TrackReviewRateOut()
    if not match_perm(ctx.perms, "review:review:read"):
        out.state = _no_perm("review:review:read")
        return out

    # 一条 GROUP BY result 拿齐三档（词表 CASE_RESULTS=pending/pass/fail；词表外实见值并进
    # 分母如实计，不单列——同 track_bug 的「词表改过、存量行不改」轴）。
    rows = (await db.execute(
        select(CaseReviewCase.result, func.count()).where(
            CaseReviewCase.project_id == pid
        ).group_by(CaseReviewCase.result)
    )).all()
    for result, n in rows:
        out.total += int(n)
        if str(result) in _REVIEW_DONE:
            out.reviewed += int(n)
        elif str(result) == "pending":
            out.pending += int(n)
    out.rate = _rate(out.reviewed, out.total)
    return out


# ═══════════ ⑧ /track/my-review（待我评审，per-user）═══════════
@service(
    perm="track:read", effect="read", name="track_my_review",
    description="待我评审（G13）：我是评审人且结论仍为待评审的评审数与用例行数。"
                "谓词复用 review.queries.my_todo_review_ids（全仓一份，workbench 同先例），"
                "不抄第二份。缺 review:review:read 时降级为空 + 点名（200）。",
    http={"method": "GET", "path": "/track/my-review", "tags": ["track"]},
    resident=False,
)
async def track_my_review(payload: schemas.TrackIn, ctx) -> BaseModel:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("track:read")
    assert ctx.db is not None
    db = ctx.db
    out = schemas.TrackMyReviewOut()
    if not match_perm(ctx.perms, "review:review:read"):
        out.state = _no_perm("review:review:read")
        return out

    todo = my_todo_review_ids(ctx.user_id)
    # 评审个数走 workbench 同款谓词：CaseReview ∈ 我的待办评审集（my_todo_review_ids 一份尺）。
    out.review_count = int((await db.execute(
        select(func.count()).select_from(CaseReview).where(
            CaseReview.project_id == pid, CaseReview.id.in_(todo)
        )
    )).scalar_one())
    # 用例行数另数一遍：我是该行评审人且该行仍 pending（个数≠行数，两个口径都要）。
    out.case_count = int((await db.execute(
        select(func.count())
        .select_from(CaseReviewCase)
        .join(CaseReviewReviewer, and_(
            CaseReviewReviewer.review_id == CaseReviewCase.review_id,
            CaseReviewReviewer.case_id == CaseReviewCase.case_id))
        .where(CaseReviewCase.project_id == pid,
               CaseReviewReviewer.user_id == ctx.user_id,
               CaseReviewCase.result == "pending")
    )).scalar_one())
    return out


# ═══════════ ⑨ /track/pass-rate（计划通过率：最近一次报告快照求和）═══════════
@service(
    perm="track:read", effect="read", name="track_pass_rate",
    description="计划通过率（G13）：各计划「最近一次报告快照」（plan_report 按 created_at 取最新）"
                "的 passed 之和 ÷ total 之和。快照口径、生成后不重算；没生成过报告的计划不进分母"
                "（plan_with_report 如实给出有几个）。分母 0 ⇒ rate=None（前端画「—」）。"
                "缺 testplan:plan:read 时降级为空 + 点名（200）。",
    http={"method": "GET", "path": "/track/pass-rate", "tags": ["track"]},
    resident=False,
)
async def track_pass_rate(payload: schemas.TrackIn, ctx) -> BaseModel:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("track:read")
    assert ctx.db is not None
    db = ctx.db
    out = schemas.TrackPassRateOut()
    if not match_perm(ctx.perms, "testplan:plan:read"):
        out.state = _no_perm("testplan:plan:read")
        return out

    out.plan_total = int((await db.execute(
        select(func.count()).select_from(PlanRecord).where(PlanRecord.project_id == pid)
    )).scalar_one())
    # 每计划最近一份报告：按 (plan_id, created_at, id) 全序取每组末条。created_at 同秒
    # 并列时以 id 定序（id 是 uuid4 hex，仅保证确定性，不声称时间序）。组数远小于分页线，
    # 直接拉本项目报告行内存分组，不用窗口函数（MySQL 5.7/SQLite 形状都要跑）。
    rows = (await db.execute(
        select(PlanReport.plan_id, PlanReport.total, PlanReport.passed, PlanReport.failed)
        .where(PlanReport.project_id == pid)
        .order_by(PlanReport.plan_id, PlanReport.created_at, PlanReport.id)
    )).all()
    latest: dict[str, tuple[int, int, int]] = {}
    for plan_id, total, passed, failed in rows:
        latest[str(plan_id)] = (int(total), int(passed), int(failed))
    out.plan_with_report = len(latest)
    for total, passed, failed in latest.values():
        out.total += total
        out.passed += passed
        out.failed += failed
    out.rate = _rate(out.passed, out.total)
    return out


# ═══════════ ⑩ /track/failed-top（失败执行次数 TOP：历史累计聚合）═══════════
@service(
    perm="track:read", effect="read", name="track_failed_top",
    description="失败执行次数 TOP（G13）：run_record（status∈FAILING、非 debug）按"
                "(subject_type,subject_id) 聚合次数、perf_run（PERF_FAILING）按用例聚合次数，"
                "合并降序裁到 TOP 上限。**执行次数**口径（历史累计、查询时聚合），区别于 "
                "/track/failed-cases 的「关联行当前失败态」——两把尺两张卡，note 各自点名。"
                "缺 testplan:plan:read 时降级为空 + 点名（200，与失败清单同内容位：同一页同一数据面）。",
    http={"method": "GET", "path": "/track/failed-top", "tags": ["track"]},
    resident=False,
)
async def track_failed_top(payload: schemas.TrackIn, ctx) -> BaseModel:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("track:read")
    assert ctx.db is not None
    db = ctx.db
    out = schemas.TrackFailedTopOut()
    if not match_perm(ctx.perms, "testplan:plan:read"):
        out.state = _no_perm("testplan:plan:read")
        return out

    # 自动执行体按 (subject_type, subject_id) 聚合；subject_name 取该对象**最近一次** run 的
    # 快照名（GROUP BY 里取 MAX(created_at) 对应行不便宜，直接按对象分批：先聚合计数，
    # 名字从上表任取一列——subject_name 是出生快照，同对象各次 run 可能不同名，取 MAX
    # 定序值＝最近一次改名的语义近似，note 不声称精确名次）。
    agg: dict[tuple[str, str], list] = {}  # (type,id) -> [次数, 名字MAX]
    rows = (await db.execute(
        select(RUN_RECORD_NAMED.c.subject_type, RUN_RECORD_NAMED.c.subject_id,
               func.count(), func.max(RUN_RECORD_NAMED.c.subject_name)).where(
            RUN_RECORD_NAMED.c.project_id == pid,
            RUN_RECORD_NAMED.c.status.in_(FAILING_STATUSES),
            RUN_RECORD_NAMED.c.trigger != "debug",
            RUN_RECORD_NAMED.c.subject_type.in_(sorted(_AUTO_TYPES)),
        ).group_by(RUN_RECORD_NAMED.c.subject_type, RUN_RECORD_NAMED.c.subject_id)
    )).all()
    for stype, sid, n, sname in rows:
        agg[(str(stype), str(sid))] = [int(n), str(sname or "")]
    perf_rows = (await db.execute(
        select(PERF_RUN_NAMED.c.case_id, func.count(), func.max(PERF_RUN_NAMED.c.case_name)).where(
            PERF_RUN_NAMED.c.project_id == pid,
            PERF_RUN_NAMED.c.status.in_(PERF_FAILING_STATUSES),
        ).group_by(PERF_RUN_NAMED.c.case_id)
    )).all()
    for cid, n, cname in perf_rows:
        key = (_PERF_TYPE, str(cid))
        cur = agg.get(key, [0, ""])
        cur[0] += int(n)
        if not cur[1]:
            cur[1] = str(cname or "")
        agg[key] = cur

    ranked = sorted(agg.items(), key=lambda kv: (-kv[1][0], kv[0]))
    out.exec_total = sum(v[0] for v in agg.values())
    out.subject_total = len(agg)
    for (stype, sid), (n, sname) in ranked[:TOP_LIMIT]:
        out.items.append(schemas.TrackFailedTopItem(
            subject_type=stype, subject_id=sid, subject_name=sname, fail_count=n))
    return out


# ═══════════ ⑪ /track/schedules（启用中定时任务 + 最近回执，诚实口径）═══════════
@service(
    perm="track:read", effect="read", name="track_schedules",
    description="启用中定时任务清单（G13）：本仓定时触发是**同步落回执**，没有「运行中」"
                "瞬时态——如实画「启用中任务 + 最近一次触发回执」，last_ok=None 表示从没触发过"
                "（不代表失败）。按 updated_at 降序裁到 TOP 上限，enabled_total 全量报。"
                "缺 schedule:task:read 时降级为空 + 点名（200）。",
    http={"method": "GET", "path": "/track/schedules", "tags": ["track"]},
    resident=False,
)
async def track_schedules(payload: schemas.TrackIn, ctx) -> BaseModel:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("track:read")
    assert ctx.db is not None
    db = ctx.db
    out = schemas.TrackSchedulesOut()
    if not match_perm(ctx.perms, "schedule:task:read"):
        out.state = _no_perm("schedule:task:read")
        return out

    out.enabled_total = int((await db.execute(
        select(func.count()).select_from(ScheduleTask).where(
            ScheduleTask.project_id == pid, ScheduleTask.enabled == 1
        )
    )).scalar_one())
    rows = (await db.execute(
        select(ScheduleTask).where(
            ScheduleTask.project_id == pid, ScheduleTask.enabled == 1
        ).order_by(ScheduleTask.updated_at.desc(), ScheduleTask.id)
    )).scalars().all()
    for row in rows[:TOP_LIMIT]:
        receipt = row.last_run if isinstance(row.last_run, dict) else {}
        fired = receipt.get("fired_at")
        ok = receipt.get("ok")
        out.items.append(schemas.TrackScheduleItem(
            id=row.id, name=row.name, subject_type=row.subject_type,
            subject_id=row.subject_id, cron=row.cron,
            last_fired_at=str(fired) if fired is not None else None,
            last_ok=bool(ok) if isinstance(ok, bool) else None,
            consecutive_failures=int(row.consecutive_failures),
        ))
    return out


# ═══════════ ⑫ /track/case-maintenance（功能用例维护趋势）═══════════
@service(
    perm="track:read", effect="read", name="track_case_maintenance",
    description="未回收功能用例近 7 天维护趋势（上海日历日分桶）：created 取 created_at、"
                "updated 取 updated_at（同一天可能既新建又被更新，两列不互斥）；窗口天数复用 "
                "shared.daywindow.DEFAULT_WINDOW_DAYS。缺 functional:case:read 时降级为空 + 点名（200）。",
    http={"method": "GET", "path": "/track/case-maintenance", "tags": ["track"]},
    resident=False,
)
async def track_case_maintenance(payload: schemas.TrackIn, ctx) -> BaseModel:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("track:read")
    assert ctx.db is not None
    db = ctx.db
    out = schemas.TrackCaseMaintenanceOut(days=DEFAULT_WINDOW_DAYS)
    if not match_perm(ctx.perms, "functional:case:read"):
        out.state = _no_perm("functional:case:read")
        return out

    now = datetime.now(UTC)
    start = window_start_utc(now, days=DEFAULT_WINDOW_DAYS)
    until = window_until_naive(now)
    today_local = now.astimezone(DISPLAY_TZ).date()
    days = [(today_local - timedelta(days=i)).strftime("%Y-%m-%d")
            for i in range(DEFAULT_WINDOW_DAYS - 1, -1, -1)]
    created_map: dict[str, int] = {d: 0 for d in days}
    updated_map: dict[str, int] = {d: 0 for d in days}
    created_rows = (await db.execute(
        select(FunctionalCase.created_at).where(
            FunctionalCase.project_id == pid,
            FunctionalCase.status != "recycled",
            FunctionalCase.created_at >= start,
            FunctionalCase.created_at <= until,
        )
    )).scalars().all()
    for ts in created_rows:
        if ts is None:
            continue
        d = day_local(ts)
        if d in created_map:
            created_map[d] += 1
    updated_rows = (await db.execute(
        select(FunctionalCase.updated_at).where(
            FunctionalCase.project_id == pid,
            FunctionalCase.status != "recycled",
            FunctionalCase.updated_at >= start,
            FunctionalCase.updated_at <= until,
        )
    )).scalars().all()
    for ts in updated_rows:
        if ts is None:
            continue
        d = day_local(ts)
        if d in updated_map:
            updated_map[d] += 1
    for d in days:
        out.items.append(schemas.TrackCaseTrendBucket(
            date=d, created=created_map[d], updated=updated_map[d]))
        out.total_created += created_map[d]
        out.total_updated += updated_map[d]
    return out


# ═══════════ ⑬ /track/review-list（我评审的 / 我创建的 评审表）═══════════
@service(
    perm="track:read", effect="read", name="track_review_list",
    description="评审列表（首页 ReviewList 对位）：scope=reviewer 我是评审人的评审（case_review_reviewer）、"
                "scope=creator 我创建的评审；行带状态/阶段/创建人/评审人/结论分布（通过/不通过/待评审/词表外）"
                "与分页 total。缺 review:review:read 时降级为空 + 点名（200）。",
    http={"method": "GET", "path": "/track/review-list", "tags": ["track"]},
    resident=False,
)
async def track_review_list(payload: schemas.TrackReviewListIn, ctx) -> BaseModel:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("track:read")
    assert ctx.db is not None
    db = ctx.db
    out = schemas.TrackReviewListOut(scope=payload.scope)
    if not match_perm(ctx.perms, "review:review:read"):
        out.state = _no_perm("review:review:read")
        return out

    base = select(CaseReview).where(CaseReview.project_id == pid)
    if payload.scope == "reviewer":
        mine = select(CaseReviewReviewer.review_id).where(
            CaseReviewReviewer.project_id == pid,
            CaseReviewReviewer.user_id == ctx.user_id,
        )
        base = base.where(CaseReview.id.in_(mine))
    else:
        base = base.where(CaseReview.created_by == ctx.user_id)
    total = int((await db.execute(
        select(func.count()).select_from(base.order_by(None).subquery())
    )).scalar_one())
    out.total = total
    if total == 0:
        return out
    rows = (await db.execute(
        base.order_by(CaseReview.created_at.desc(), CaseReview.id)
        .offset((payload.current - 1) * payload.size).limit(payload.size)
    )).scalars().all()
    ids = [r.id for r in rows]

    # 结论分布一次 GROUP BY 取齐（不逐评审 N+1）
    dist: dict[str, dict[str, int]] = {}
    if ids:
        for rid, result, n in (await db.execute(
            select(CaseReviewCase.review_id, CaseReviewCase.result, func.count())
            .where(CaseReviewCase.project_id == pid, CaseReviewCase.review_id.in_(ids))
            .group_by(CaseReviewCase.review_id, CaseReviewCase.result)
        )).all():
            bucket = dist.setdefault(str(rid), {})
            bucket[str(result)] = int(n)
    # 评审人名一次取齐（review_id → distinct user_id）
    reviewer_ids: dict[str, set[str]] = {}
    if ids:
        for rid, uid in (await db.execute(
            select(CaseReviewReviewer.review_id, CaseReviewReviewer.user_id)
            .where(CaseReviewReviewer.project_id == pid, CaseReviewReviewer.review_id.in_(ids))
            .distinct()
        )).all():
            reviewer_ids.setdefault(str(rid), set()).add(str(uid))
    all_users: set[str] = set()
    for uids in reviewer_ids.values():
        all_users |= uids
    all_users |= {r.created_by for r in rows if r.created_by}
    names = await _user_names(db, all_users)

    for r in rows:
        bucket = dist.get(r.id, {})
        case_count = sum(bucket.values())
        pass_n = bucket.get("pass", 0)
        fail_n = bucket.get("fail", 0)
        pending_n = bucket.get("pending", 0)
        other_n = case_count - pass_n - fail_n - pending_n
        resolved = pass_n + fail_n
        if not r.started:
            status = "not_started"
        elif case_count > 0 and resolved == case_count:
            status = "completed"
        else:
            status = "in_review"
        if r.stage in REVIEW_STAGES:
            stage = r.stage
        else:
            stage = {"not_started": "prepare", "in_review": "underway",
                     "completed": "completed"}.get(status, "prepare")
        rnames = sorted(names.get(u, u) for u in reviewer_ids.get(r.id, set()))
        out.items.append(schemas.TrackReviewItem(
            id=r.id, num=r.num, name=r.name, status=status, stage=stage,
            creator_name=names.get(r.created_by or "", r.created_by or ""),
            reviewer_names=rnames,
            case_count=case_count, pass_count=pass_n, fail_count=fail_n,
            pending_count=pending_n, other_count=other_n,
            created_at=r.created_at.isoformat() if r.created_at else None,
            end_at=r.end_at.isoformat() if r.end_at else None,
        ))
    return out
