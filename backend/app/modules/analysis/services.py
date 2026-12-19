"""分析域 @service（D343 / 审计 A2）：四条只读聚合端点 + 存档 CRUD。

形状照 `workbench/panels.py`（同族 composition 模块，`@service(effect="read")` +
逐段判内容权限位、缺位降级不拖垮整页）。**分桶复用 `shared/daywindow` 的
`window_start_utc`/`day_local`/`utc_naive`**（台账 §139.4：全仓 0 处 SQL
strftime/DATE(，别再写第四份分桶；composition 层跨组合层 import 私有 helper 是既有先例）。

**两层权限位**（§140.1）：进门位统一 `analysis:read`（`ctx.require`，缺位 403——
分析页需要**至少**这一位）；内容位逐端点复用现有 `*:read`（case-* 复用
`functional:case:read`、plan-trend 复用 `testplan:plan:read`）。缺内容位时该端点
**降级为空 + 点名**（200，不是 403）——分析页一次打四条，缺某内容位只让那一段空白，
不拖垮整页（workbench「一块卡 403 不拖垮整页」的同形）。

存档写位用 `analysis:update`（§140.3 留的裁定，取最小维护面：一份角色默认值管住
存/删两动作）。

不做的（§139.4 写明理由）：缺陷状态趋势、用例存量趋势（无数据源，硬做＝造一张
暗示它有数据的图）、快照作业、邮件与企业版报表。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta

from pydantic import BaseModel
from sqlalchemy import func, select

from app.core.errors import ApiError
from app.core.permissions import match_perm
from app.core.service import ensure_project_access, service
from app.modules.analysis import schemas
from app.modules.analysis.models import AnalysisReport
from app.modules.functional.models import CASE_STATUSES, FunctionalCase, FunctionalModule
from app.modules.testplan.models import PlanReport
from app.shared.daywindow import DISPLAY_TZ, day_local, utc_naive, window_start_utc

# 「未分类」固定名：模块维里 module_id 为空的用例归它。同 workbench 的 UNASSIGNED 纪律——
# 它是「没归到任何模块」这个真实状态，不写成空串（空会被读成数据丢了）。
UNFILED = "未分类"
UNSET = "未设置"


def _iso(dt: datetime | None) -> str | None:
    """UtcDateTime 读回（naive 或 aware UTC）→ ISO 串；展示时区换算交给前端 shared/timefmt。"""
    if dt is None:
        return None
    return dt.astimezone(UTC).isoformat() if dt.tzinfo is not None else dt.isoformat()


def _in_window(day_local_str: str, start_day: str, end_day: str) -> bool:
    return start_day <= day_local_str <= end_day


# ═══════════ ① /analysis/case-trend ═══════════════════════════════════
@service(
    perm="analysis:read", effect="read", name="analysis_case_trend",
    description="用例趋势（D343/A2，对位 MS TestAnalysisController）：近 N 天两条序列——"
                "created（当天新建，事件时间＝created_at）+ changed（当天最后改动过的用例数，"
                "按最后改动时间计、非改动次数）＋逐日合计。缺 functional:case:read 时该段降级为空。",
    http={"method": "GET", "path": "/analysis/case-trend", "tags": ["analysis"]},
    resident=False,
)
async def analysis_case_trend(payload: schemas.CaseTrendIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    db = ctx.db
    pid = payload.project_id
    days = payload.days
    now = datetime.now(UTC)
    since = window_start_utc(now, days)
    start_day = day_local(since)
    end_day = day_local(now)

    out = schemas.CaseTrendOut(project_id=pid, days=days,
                               since=since.isoformat(), until=now.isoformat())
    if not match_perm(ctx.perms, "functional:case:read"):
        out.note = "缺 functional:case:read，趋势未出数（非 0）"
        return out

    # 只要「窗口内新建过或窗口内改动过」的行：更早且从未动的行不进任何一天。
    rows = (await db.execute(
        select(FunctionalCase.created_at, FunctionalCase.updated_at).where(
            FunctionalCase.project_id == pid,
            FunctionalCase.status != "recycled",
            (FunctionalCase.created_at >= since) | (FunctionalCase.updated_at >= since),
        )
    )).all()
    created_by_day: dict[str, int] = {}
    changed_by_day: dict[str, int] = {}
    for created_at, updated_at in rows:
        c = utc_naive(created_at)
        d = day_local(c)
        if _in_window(d, start_day, end_day):
            created_by_day[d] = created_by_day.get(d, 0) + 1
        # 「变更」＝最后改动时间（updated_at）且非纯新建（updated_at != created_at）：
        # 一条刚建未改的行只进 created，不进 changed（对齐 MS 的 create_time != update_time 判「动过」）。
        if updated_at is not None and utc_naive(updated_at) != c:
            ud = day_local(utc_naive(updated_at))
            if _in_window(ud, start_day, end_day):
                changed_by_day[ud] = changed_by_day.get(ud, 0) + 1
    today_local = now.astimezone(DISPLAY_TZ).date()
    for i in range(days - 1, -1, -1):
        day = (today_local - timedelta(days=i)).isoformat()
        out.points.append(schemas.CaseTrendPoint(
            date=day,
            created=created_by_day.get(day, 0),
            changed=changed_by_day.get(day, 0),
        ))
    out.total_created = sum(p.created for p in out.points)
    out.total_changed = sum(p.changed for p in out.points)
    return out


# ═══════════ ② /analysis/case-count ══════════════════════════════════
@service(
    perm="analysis:read", effect="read", name="analysis_case_count",
    description="用例数交叉分析（D343/A2，对位 MS TestCaseCountController）：按某维度分组计数"
                "（module/priority/case_status），是交叉表不是趋势。回收站不进数。"
                "缺 functional:case:read 时该段降级为空。",
    http={"method": "GET", "path": "/analysis/case-count", "tags": ["analysis"]},
    resident=False,
)
async def analysis_case_count(payload: schemas.CaseCountIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    db = ctx.db
    pid = payload.project_id
    out = schemas.CaseCountOut(project_id=pid, dim=payload.dim, total=0)
    if not match_perm(ctx.perms, "functional:case:read"):
        return out  # 空桶 + total 0；前端据（无 functional:case:read）判降级，不画 0 表

    base = (FunctionalCase.project_id == pid, FunctionalCase.status != "recycled")
    if payload.dim == "module":
        rows = (await db.execute(
            select(FunctionalCase.module_id).where(*base)
        )).all()
        mod_ids = {r[0] for r in rows if r[0]}
        names = {mid: n for mid, n in (await db.execute(
            select(FunctionalModule.id, FunctionalModule.name)
            .where(FunctionalModule.id.in_(sorted(mod_ids)))
        )).all()} if mod_ids else {}
        agg: dict[str, int] = {}
        for (mid,) in rows:
            key = mid or "__unfiled__"
            agg[key] = agg.get(key, 0) + 1
        for key, n in sorted(agg.items(), key=lambda kv: (-kv[1], kv[0])):
            if key == "__unfiled__":
                out.buckets.append(schemas.CaseCountBucket(key=UNFILED, label=UNFILED, count=n))
            else:
                out.buckets.append(schemas.CaseCountBucket(key=key, label=names.get(key, UNSET), count=n))
        out.total = sum(agg.values())
        return out

    if payload.dim == "priority":
        rows = (await db.execute(
            select(FunctionalCase.priority, func.count()).where(*base)
            .group_by(FunctionalCase.priority).order_by(FunctionalCase.priority)
        )).all()
        out.buckets = [schemas.CaseCountBucket(key=(k or UNSET), label=(k or UNSET), count=int(n))
                       for k, n in rows]
        out.total = sum(int(n) for _, n in rows)
        return out

    # case_status：词表 CASE_STATUSES 内的逐格 + 词表外实见值另起（同 workbench 缺陷统计轴）
    rows = (await db.execute(
        select(FunctionalCase.case_status, func.count()).where(*base)
        .group_by(FunctionalCase.case_status)
    )).all()
    seen: dict[str, int] = {k: int(n) for k, n in rows}
    for s in sorted(seen, key=lambda x: CASE_STATUSES.index(x) if x in CASE_STATUSES else 999):
        out.buckets.append(schemas.CaseCountBucket(key=s, label=s, count=seen[s]))
        if s not in CASE_STATUSES:
            out.out_of_vocab.append(s)
    out.total = sum(b.count for b in out.buckets)
    return out


# ═══════════ ③ /analysis/plan-trend ══════════════════════════════════
@service(
    perm="analysis:read", effect="read", name="analysis_plan_trend",
    description="计划通过率跨计划序列（D343/A2，**我方扩展**——MS 没有这条）：按 plan_report "
                "不可变快照（生成时刻的 total/passed）自旧到新出序列。缺 testplan:plan:read 时该段降级。",
    http={"method": "GET", "path": "/analysis/plan-trend", "tags": ["analysis"]},
    resident=False,
)
async def analysis_plan_trend(payload: schemas.PlanTrendIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    db = ctx.db
    pid = payload.project_id
    out = schemas.PlanTrendOut(project_id=pid, limit=payload.limit)
    if not match_perm(ctx.perms, "testplan:plan:read"):
        out.note = "缺 testplan:plan:read，计划通过率未出数（非 0）"
        return out

    rows = (await db.execute(
        select(PlanReport.created_at, PlanReport.id, PlanReport.plan_id,
               PlanReport.name, PlanReport.total, PlanReport.passed,
               PlanReport.failed, PlanReport.executed)
        .where(PlanReport.project_id == pid)
        .order_by(PlanReport.created_at.asc(), PlanReport.id.asc())
    )).all()
    tail = rows[-payload.limit:]  # 自旧到新取最近 limit 份（rows 已按 created_at 升序）
    for created_at, rid, plan_id, name, total, passed, failed, executed in tail:
        denom = int(total or 0)
        prate = (int(passed or 0) / denom) if denom else None  # 与 testplan._rates 逐字同口径
        out.points.append(schemas.PlanTrendPoint(
            report_id=rid, plan_id=plan_id, name=name,
            generated_at=_iso(created_at),
            pass_rate=prate,
            total=denom, passed=int(passed or 0), failed=int(failed or 0),
            not_executed=denom - int(executed or 0),
        ))
    return out


# ═══════════ ④ /analysis/saved-reports ════════════════════════════════
def _report_out(r: AnalysisReport) -> schemas.AnalysisReportItem:
    return schemas.AnalysisReportItem(
        id=r.id, name=r.name,
        select_option=r.select_option or {}, display_option=r.display_option or {},
        created_by=r.created_by,
        created_at=_iso(r.created_at), updated_at=_iso(r.updated_at),
    )


@service(
    perm="analysis:read", effect="read", name="analysis_report_list",
    description="分析报表存档列表（D343/A2）：存的是查询+展示配置，不是数据；点开按配置实时重查。",
    http={"method": "GET", "path": "/analysis/saved-reports", "tags": ["analysis"]},
    resident=False,
)
async def analysis_report_list(payload: schemas.AnalysisReportListIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    rows = (await ctx.db.execute(
        select(AnalysisReport).where(AnalysisReport.project_id == payload.project_id)
        .order_by(AnalysisReport.created_at.desc(), AnalysisReport.id.desc())
    )).scalars().all()
    return schemas.AnalysisReportListOut(items=[_report_out(r) for r in rows])


@service(
    perm="analysis:update", effect="write", name="analysis_report_create",
    description="存一份分析报表配置（D343/A2）：name + select_option + display_option。"
                "只存配置不存数据；删存档不碰其引用的领域数据。",
    http={"method": "POST", "path": "/analysis/saved-reports", "tags": ["analysis"], "status": 201},
    resident=False,
)
async def analysis_report_create(payload: schemas.AnalysisReportIn, ctx) -> schemas.AnalysisReportItem:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    rep = AnalysisReport(
        project_id=payload.project_id, name=payload.name,
        select_option=payload.select_option, display_option=payload.display_option,
        created_by=ctx.user_id,
    )
    ctx.db.add(rep)
    await ctx.db.commit()
    await ctx.db.refresh(rep)
    return _report_out(rep)


@service(
    perm="analysis:update", effect="destructive", name="analysis_report_delete",
    description="删一份分析报表存档（D343/A2，幂等）：只删配置行，不级联删领域数据。",
    http={"method": "POST", "path": "/analysis/saved-reports/{report_id}/delete",
          "tags": ["analysis"]},
    resident=False,
)
async def analysis_report_delete(payload: schemas.AnalysisReportDeleteIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    row = (await ctx.db.execute(
        select(AnalysisReport).where(
            AnalysisReport.id == payload.report_id,
            AnalysisReport.project_id == payload.project_id,
        )
    )).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "分析报表存档不存在", 404, {"report_id": payload.report_id})
    await ctx.db.delete(row)
    await ctx.db.commit()
    return schemas.AnalysisReportListOut(items=[])


# ── 0129/0131：项目统计与历史报表服务随本已登记模块一起注册（main.py 的 _SERVICE_MODULES
# 不可改；statistics_services 只依赖 schemas/models/datasets/core，不反向 import 本文件）。 ──
from app.modules.analysis import statistics_services  # noqa: E402,F401
