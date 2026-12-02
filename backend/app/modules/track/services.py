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
`("failed","error")`）；分桶复用 `workbench.services` 的 `window_start_utc`（全仓一份尺）。
"""
from __future__ import annotations

from datetime import UTC, datetime

from pydantic import BaseModel
from sqlalchemy import and_, func, or_, select

from app.core.permissions import match_perm
from app.core.service import ensure_project_access, service
from app.modules.defect.models import DEFECT_END_STATUSES, DEFECT_STATUSES, Defect
from app.modules.testplan.models import PlanCaseLink, PlanFunctionalExec, PlanRecord
from app.modules.testplan.services import (
    FAILING_STATUSES,
    PERF_FAILING_STATUSES,
    PERF_RUN,
    RUN_RECORD,
)
from app.modules.track import schemas
from app.modules.workbench.services import window_start_utc

# slice ② 的 4 显示类＝本仓 6 类 subject_type 里 MS 那 4 张卡（见 schemas.TRACK_DISPLAY_TYPES）。
# 失败判定按 type 分三路（§210.58.2 第 3 条）：接口/场景/UI/ADB 走 run_record（非 debug 失败），
# 性能走 perf_run，功能走人工结论。这里只挑「本仓算得出」的，其余不假装。
_AUTO_TYPES: frozenset[str] = frozenset(("api_case", "scenario", "ui_case", "adb_case"))
_FUNC_TYPE: str = "functional_case"
_PERF_TYPE: str = "perf_case"
# slice ③ 首页清单的上限（total 仍按全量失败行报，items 裁到这条线；同 workbench HANDLER_LIMIT 纪律）。
FAILED_ITEM_LIMIT = 100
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
