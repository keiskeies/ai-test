"""工作台统计（§11.5.2 一期简化版）：一屏聚合，一个端点。

落点为什么是独立 composition 模块 `app/modules/workbench/`（与 search/ 同族）：
统计要同时读 api_test / scenario / ui_test / adb_test 的资产模型和 execution 的
run_record——从任何一边 import 另一边都破契约 1（领域模块互相独立）。composition 层才允许正向读
领域模块；execution 是底座（契约 4 只禁 execution→modules 的反向），正向读它合法。

口径（数字会被团队当事实读，逐条写死）：
- 窗口：近 7 天 = 展示时区 Asia/Shanghai 的「含今天的 7 个日历日」（§3.4-6 展示口径）。
  时刻存储是 UTC naive（core/db 约定），窗口起点在 Shanghai 本地零点算好再换回 UTC，
  **不在 UTC 上切日**——UTC 切日会把东八区 0~8 点的运行划进昨天。
- 运行时刻排序键 = COALESCE(started_at, created_at)，与 report_list / R70 同一把尺。
- 通过率 = Σpass / Σ(total−skip)（§8.6 口径按窗口聚合；stats 缺行的运行不进分母，
  全 skip / 无 stats 时返回 None，前端画「-」，不画 0%）。
- 触发方式：工作台是活跃度视角，debug 也算一次执行，不过滤（与报告中心「结论视角」
  默认滤 debug 是两把尺，各自在注释里写明，不互相冒充）。
- 失败 TOP1：subject_type=scenario、status ∈ {failed, error} 的运行按场景计次取最大。
- 每日趋势：按 Shanghai 日历日分桶；当日无运行 → pass_rate=null（缺，不是 0%）。
- 我最近编辑：**只覆盖 scenario / ui_case**——这两张表有 updated_by 列；
  api_definition / api_case 没有编辑者列；adb_case（1D T8 有 updated_by）暂不进
  本榜单——前端「我最近编辑」的分节在 T9 之后按 my_recent_edits_types 加宽，
  与其悄悄多一类让口径与前端对不上，不如留到加宽同批改。
  与其伪造一份不存在的编辑历史（§13 纪律 1），不如少给两列并在响应里带上
  `my_recent_edits_types` 让前端如实标注覆盖范围。
- 可见性：资产计数与「我最近编辑」都过 visible_clause（与 search 同一把尺）；
  运行不受私有资产可见性影响（run_record 没有 owner 语义，报告中心同样全见）。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from pydantic import BaseModel, Field
from sqlalchemy import String, cast, func, select

from app.core.service import ensure_project_access, service
from app.modules.adb_test.models import AdbCase
from app.modules.api_test.models import ApiCase, ApiDefinition
from app.modules.execution.models import RunRecord
from app.modules.execution.timefmt import APP_USER, iso_dt
from app.modules.scenario.models import Scenario
from app.modules.ui_test.models import UiCase
from app.modules.workbench.follow_queries import (
    created_case_src,
    created_defect_src,
    followed_case_src,
    followed_defect_src,
    followed_plan_src,
)
from app.modules.workbench.todo_queries import exec_todo_src, review_todo_src
from app.shared.visibility import visible_clause

# 展示时区（蓝图 §3.4-6 写死；后端要切「上海日历日」就必须自己算，不能指望前端）
DISPLAY_TZ = ZoneInfo("Asia/Shanghai")
WINDOW_DAYS = 7
# 「失败」的运行状态：断言失败 + 请求失败都算失败（queued/running 不是失败）
FAIL_STATUSES = ("failed", "error")


class WorkbenchStatsIn(BaseModel):
    project_id: str


class AssetCounts(BaseModel):
    api_definition: int = 0
    api_case: int = 0
    scenario: int = 0
    ui_case: int = 0
    adb_case: int = 0


class TopFailScenario(BaseModel):
    subject_id: str
    subject_name: str
    fail_count: int


class DailyPoint(BaseModel):
    date: str  # Shanghai 日历日 YYYY-MM-DD
    runs: int = 0
    pass_rate: float | None = None  # 当日无运行或分母为 0 → None（缺，不是 0）


class RecentRunItem(BaseModel):
    id: str
    subject_name: str
    subject_type: str
    trigger: str
    status: str
    started_at: str | None = None
    # §11.4.1 最近执行行的「耗时」：与运行记录/报告中心同一列 elapsed_ms（同一把尺，
    # 不在工作台另算 finished−started——1A 老记录 elapsed_ms 可为空，前端画「—」）
    elapsed_ms: int | None = None
    created_by_name: str | None = None
    pass_rate: float | None = None


class RecentEditItem(BaseModel):
    id: str
    name: str
    type: str  # scenario | ui_case（见模块 docstring：其余两类无 updated_by 列）
    updated_at: str | None = None


class TodoExecutionItem(BaseModel):
    """待我执行的一条：计划里指派给我、尚无人工结论的功能用例关联。"""
    plan_id: str
    plan_name: str
    link_id: str
    case_id: str
    case_name: str
    num: int | None = None
    priority: str | None = None


class TodoReviewItem(BaseModel):
    """待我评审的一条：我是评审人、且我名下仍有 pending 用例的评审。"""
    review_id: str
    review_name: str
    num: int


class WorkbenchTodos(BaseModel):
    """工作台「我的待办」（D227）：两桶各自 total + 至多 10 条。

    total 与 items 是两条查询吃同一份谓词（count 不受 limit 影响），
    不把「本页条数」冒充总数——待办卡上「待我执行 12」而列表只有 3 条时
    必须能说出差在哪：总数是全部，items 是前 10 条。
    """
    my_execution_total: int = 0
    my_executions: list[TodoExecutionItem] = Field(default_factory=list)
    my_review_total: int = 0
    my_reviews: list[TodoReviewItem] = Field(default_factory=list)


class WorkbenchContribution(BaseModel):
    """工作台「我的关注与创建」（D238）。

    只收**有真列**的两种「我创建的」：功能用例（`functional_case.created_by`）与缺陷
    （`defect.created_by`）。接口/场景/UI/ADB 资产表没有创建者列（只有部分表有
    `updated_by`），MS 的「我创建的用例 ×4 类」在本仓算不出来——不拿资产总数冒充。

    关注三桶是 D191/D231/D234 三张关注表在本项目内的行数；`followed_total` 是三者之和，
    与分桶同一条 where（project + user），不另算一份。
    """

    functional_case_created: int = 0
    defect_created_7d: int = 0
    followed_plan: int = 0
    followed_functional_case: int = 0
    followed_defect: int = 0
    followed_total: int = 0


class WorkbenchStatsOut(BaseModel):
    window: dict  # {days, since, until}（ISO UTC，前端展示换算交给 shared/timefmt）
    assets: AssetCounts
    runs_7d: int = 0
    pass_rate: float | None = None  # 窗口聚合；无有效分母 → None
    top_fail: TopFailScenario | None = None
    daily: list[DailyPoint] = Field(default_factory=list)  # 恒 7 个点，缺日是 runs=0
    recent_runs: list[RecentRunItem] = Field(default_factory=list)
    my_recent_edits: list[RecentEditItem] = Field(default_factory=list)
    # 诚实标注「我最近编辑」覆盖了哪些资产类型（api_definition/api_case 无编辑者列）
    my_recent_edits_types: list[str] = Field(default_factory=lambda: ["scenario", "ui_case"])
    # D227：我的待办（待我执行 / 待我评审）
    todos: WorkbenchTodos = Field(default_factory=WorkbenchTodos)
    # D238：我的关注与创建（只含本仓有创建者列的两种；口径见类 docstring）
    contribution: WorkbenchContribution = Field(default_factory=WorkbenchContribution)


# ——————— 7.1（G18）：三张列表页端点。计数与 stats 的对应数字吃 todo_queries /
# follow_queries 的同一份 Select——「计数与对应列表一致」由共享谓词在结构上保证，
# 不靠两处代码碰巧写一样。分页只动 offset/limit，不动 WHERE。 ———————

class WorkbenchTodosIn(BaseModel):
    project_id: str
    page: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=100)


class WorkbenchTodoPageOut(BaseModel):
    """待办列表页：两桶各带 total + 当页 items。

    my_execution_total / my_review_total 与 /workbench-stats 的 todos.* 是**同一个
    count(select_from(src.subquery()))**，src 来自 todo_queries——工作台卡与本页
    不存在第二份谓词。items 是当页，总数不是当页长度。
    """
    my_execution_total: int = 0
    my_executions: list[TodoExecutionItem] = Field(default_factory=list)
    my_review_total: int = 0
    my_reviews: list[TodoReviewItem] = Field(default_factory=list)
    page: int = 1
    size: int = 20


class WorkbenchFocusIn(BaseModel):
    project_id: str
    page: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=100)


class FocusPlanItem(BaseModel):
    plan_id: str
    plan_name: str
    archived: bool | None = None  # None = 计划行已不在（理论形状，见 follow_queries 模块注）
    followed_at: str | None = None


class FocusCaseItem(BaseModel):
    case_id: str
    case_name: str
    num: int | None = None
    case_status: str | None = None  # normal / recycled / None（用例行已不在）
    followed_at: str | None = None


class FocusDefectItem(BaseModel):
    defect_id: str
    title: str
    num: int | None = None
    recycled: bool | None = None
    followed_at: str | None = None


class WorkbenchFocusOut(BaseModel):
    """我的关注列表页：三桶各带 total + 当页 items。

    三个 total 与 /workbench-stats 的 contribution.followed_* 同源（follow_queries）。
    计数吃关注表行数、列表对回收态对象**不过滤**（status 如实带出）——回收站里的
    关注行还挂在计数里，列表若滤掉就成了「计数 5、列表 4」。
    """
    plan_total: int = 0
    plans: list[FocusPlanItem] = Field(default_factory=list)
    case_total: int = 0
    cases: list[FocusCaseItem] = Field(default_factory=list)
    defect_total: int = 0
    defects: list[FocusDefectItem] = Field(default_factory=list)
    followed_total: int = 0
    page: int = 1
    size: int = 20


class WorkbenchCreatedIn(BaseModel):
    project_id: str
    page: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=100)


class CreatedCaseItem(BaseModel):
    case_id: str
    case_name: str
    num: int | None = None
    priority: str | None = None
    created_at: str | None = None


class CreatedDefectItem(BaseModel):
    defect_id: str
    title: str
    num: int | None = None
    status: str | None = None
    created_at: str | None = None


class WorkbenchCreatedOut(BaseModel):
    """我创建的列表页：功能用例 / 缺陷两桶（只有这两张表有 created_by，D238 口径）。

    case_total 与 stats 的 contribution.functional_case_created 同源；
    defect_total 是**全部**非回收缺陷，defect_total_7d 才是贡献卡那个近 7 天数——
    两数同源于 created_defect_src（7 天版只是多叠一个 since），页面必须把两把尺说明白。
    """
    case_total: int = 0
    cases: list[CreatedCaseItem] = Field(default_factory=list)
    defect_total: int = 0
    defect_total_7d: int = 0
    defects: list[CreatedDefectItem] = Field(default_factory=list)
    page: int = 1
    size: int = 20


def _utc_naive(dt: datetime) -> datetime:
    """列值归一：UtcDateTime 读回是 aware UTC，裸 DateTime 列读回是 naive UTC——都折成 naive UTC。"""
    return dt.astimezone(UTC).replace(tzinfo=None) if dt.tzinfo is not None else dt


def window_start_utc(now_utc: datetime, days: int = WINDOW_DAYS) -> datetime:
    """近 N 天窗口起点（含今天）：Asia/Shanghai 的 (今天−(N−1)) 日 00:00 → UTC naive。

    先换到 Shanghai 日历、再归零、再回 UTC——顺序反了（UTC 先归零）就会把
    东八区 00:00~08:00 的运行划到前一天去。
    入参 naive 视为 UTC（naive.astimezone 会按**系统时区**解读——Windows 开发机与
    服务器时区不同结果就漂移，这是 R68 的变种，先把口径钉进函数里）。
    """
    if now_utc.tzinfo is None:
        now_utc = now_utc.replace(tzinfo=UTC)
    today_local = now_utc.astimezone(DISPLAY_TZ).date()
    start_local = datetime.combine(today_local - timedelta(days=days - 1), datetime.min.time(), tzinfo=DISPLAY_TZ)
    return start_local.astimezone(UTC).replace(tzinfo=None)


def _day_local(dt_utc_naive: datetime) -> str:
    """UTC naive 运行时刻 → Shanghai 日历日字符串（分桶唯一入口，测试钉边界）。"""
    return dt_utc_naive.replace(tzinfo=UTC).astimezone(DISPLAY_TZ).strftime("%Y-%m-%d")


def _rate(pass_sum: int, total_sum: int, skip_sum: int) -> float | None:
    """窗口聚合通过率，口径同 report_services._pass_rate（Σ 版）：分母 ≤ 0 → None。"""
    denom = total_sum - skip_sum
    if denom <= 0:
        return None
    return float(pass_sum / denom)


@service(
    perm="workbench:read", effect="read", name="workbench_stats",
    description="工作台统计（§11.5.2）：资产数 / 近 7 天执行 / 通过率 / 失败 TOP1 场景 / "
                "每日趋势 / 最近执行 10 条 / 我最近编辑 10 条（后者仅 scenario+ui_case，见 description 口径）",
    http={"method": "GET", "path": "/workbench-stats", "tags": ["workbench"]},
    resident=False,
)
async def workbench_stats(payload: WorkbenchStatsIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("workbench:read")
    assert ctx.db is not None
    db = ctx.db
    pid = payload.project_id
    now = datetime.now(UTC)
    since = window_start_utc(now)

    # —— 统计卡 1：资产数（可见口径同 search；回收站不进数） ——
    async def _asset_count(model, *extra) -> int:
        stmt = select(func.count()).select_from(model).where(
            model.project_id == pid, visible_clause(model, ctx), *extra)
        return int((await db.execute(stmt)).scalar_one())

    assets = AssetCounts(
        api_definition=await _asset_count(ApiDefinition, ApiDefinition.status != "recycled"),
        api_case=await _asset_count(ApiCase, ApiCase.status != "recycled"),
        scenario=await _asset_count(Scenario, Scenario.status != "recycled"),
        ui_case=await _asset_count(UiCase, UiCase.status != "recycled"),
        adb_case=await _asset_count(AdbCase, AdbCase.status != "recycled"),
    )

    # —— 窗口内运行（一次取回，runs_7d / 通过率 / TOP1 / 趋势四个数同一份数据，
    # 不各查各的——分叉的口径才是统计页最危险的 bug） ——
    # 口径（D362）：这份 rows **含 debug**，与下面「最近执行」那条一致——工作台整体是
    # 活跃度视角，一次调试确实是一次真发生过的执行。这**不是**计划侧那条洞（计划问的是
    # 「这条用例作为计划结论跑过没有」，那里 debug 必须排除，见 testplan/services.py
    # `_link_results`）。改动这份 rows 前先问：我要动的是活跃度还是结论——四个数共用一份
    # 数据，只按其中一个的口径改就会把另外三个悄悄带偏。
    sort_key = func.coalesce(RunRecord.started_at, RunRecord.created_at)
    rows = (await db.execute(
        select(RunRecord.subject_id, RunRecord.subject_name, RunRecord.subject_type,
               RunRecord.status, RunRecord.stats, RunRecord.started_at, RunRecord.created_at)
        .where(RunRecord.project_id == pid, sort_key >= since)
    )).all()
    runs_7d = len(rows)
    p_sum = t_sum = s_sum = 0
    fails: dict[str, dict] = {}
    by_day: dict[str, list[int]] = {}  # day → [runs, pass, total, skip]（runs 恒计，stats 缺行也计）
    for sid, sname, stype, status, stats, started_at, created_at in rows:
        if stats:
            p_sum += int(stats.get("pass") or 0)
            t_sum += int(stats.get("total") or 0)
            s_sum += int(stats.get("skip") or 0)
        if stype == "scenario" and status in FAIL_STATUSES:
            f = fails.setdefault(sid, {"subject_id": sid, "subject_name": sname, "fail_count": 0})
            f["fail_count"] += 1
            f["subject_name"] = sname  # 名称快照取最近一条
        d = _day_local(_utc_naive(started_at or created_at))
        cell = by_day.setdefault(d, [0, 0, 0, 0])
        cell[0] += 1
        if stats:
            cell[1] += int(stats.get("pass") or 0)
            cell[2] += int(stats.get("total") or 0)
            cell[3] += int(stats.get("skip") or 0)
    top_fail = max(fails.values(), key=lambda f: f["fail_count"], default=None)

    today_local = now.astimezone(DISPLAY_TZ).date()
    daily: list[DailyPoint] = []
    for i in range(WINDOW_DAYS - 1, -1, -1):
        day = (today_local - timedelta(days=i)).isoformat()
        n, p, t, s = by_day.get(day, [0, 0, 0, 0])
        daily.append(DailyPoint(date=day, runs=n, pass_rate=_rate(p, t, s)))

    # —— 最近执行 10 条（含 debug：工作台是活跃度视角；执行人名字走 APP_USER 表名 join） ——
    recent_rows = (await db.execute(
        select(RunRecord, APP_USER.c.name)
        .outerjoin(APP_USER, RunRecord.created_by == cast(APP_USER.c.id, String(36)))
        .where(RunRecord.project_id == pid)
        .order_by(sort_key.desc(), RunRecord.id.desc())
        .limit(10)
    )).all()
    recent_runs = [
        RecentRunItem(id=r.id, subject_name=r.subject_name, subject_type=r.subject_type,
                      trigger=r.trigger, status=r.status, started_at=iso_dt(r.started_at),
                      elapsed_ms=r.elapsed_ms,
                      created_by_name=n,
                      pass_rate=_rate(int((r.stats or {}).get("pass") or 0),
                                      int((r.stats or {}).get("total") or 0),
                                      int((r.stats or {}).get("skip") or 0)) if r.stats else None)
        for r, n in recent_rows
    ]

    # —— 我最近编辑 10 条：仅 scenario / ui_case（其余表无 updated_by 列，见 docstring） ——
    edits: list[RecentEditItem] = []
    for model, label in ((Scenario, "scenario"), (UiCase, "ui_case")):
        rows2 = (await db.execute(
            select(model.id, model.name, model.updated_at)
            .where(model.project_id == pid, model.status != "recycled",
                   model.updated_by == ctx.user_id, visible_clause(model, ctx))
            .order_by(model.updated_at.desc()).limit(10)
        )).all()
        edits.extend(RecentEditItem(id=i, name=n, type=label, updated_at=iso_dt(u)) for i, n, u in rows2)
    edits.sort(key=lambda e: e.updated_at or "", reverse=True)

    # —— 我的待办（D227）：两桶各自「total + 前 10 条」，谓词只此一份 ——
    #
    # 谓词住在 todo_queries（7.1 收口）：/workbench-todos 列表端点从这里拿**同一个
    # Select**，count 用 subquery、items 用 limit——工作台说「12 条」而列表页第一屏
    # 只有 10 条时，差的是分页，绝不是两把尺。
    # 口径（为何只认 functional_case）见 todo_queries 模块 docstring 与 D227 用例。
    exec_src = exec_todo_src(pid, ctx.user_id)
    exec_total = int((await db.execute(
        select(func.count()).select_from(exec_src.subquery()))).scalar_one())
    exec_rows = (await db.execute(exec_src.limit(10))).all()
    my_executions = [
        TodoExecutionItem(plan_id=r[1], plan_name=r[2], link_id=r[0], case_id=r[3],
                          case_name=r[4], num=r[5], priority=r[6])
        for r in exec_rows
    ]

    # 待我评审：谓词与评审页 my_todo 共用 review/queries.my_todo_review_ids（同一把尺）。
    review_src = review_todo_src(pid, ctx.user_id)
    review_total = int((await db.execute(
        select(func.count()).select_from(review_src.subquery()))).scalar_one())
    review_rows = (await db.execute(review_src.limit(10))).all()
    my_reviews = [TodoReviewItem(review_id=i, review_name=n, num=num)
                  for i, n, num in review_rows]

    # D238：我创建（功能用例 / 近 7 天缺陷）+ 我关注（计划/功能用例/缺陷三张表）。
    # 谓词住在 follow_queries（7.1 收口）：/workbench-focus 与 /workbench-created
    # 从这里拿同一份源，计数与列表页逐桶对得上。
    async def _src_count(src) -> int:
        return int((await db.execute(
            select(func.count()).select_from(src.subquery()))).scalar_one())

    fc_created = await _src_count(created_case_src(pid, ctx.user_id))
    defect_created = await _src_count(created_defect_src(pid, ctx.user_id, since=since))
    followed_plan = await _src_count(followed_plan_src(pid, ctx.user_id))
    followed_case = await _src_count(followed_case_src(pid, ctx.user_id))
    followed_defect = await _src_count(followed_defect_src(pid, ctx.user_id))

    return WorkbenchStatsOut(
        window={"days": WINDOW_DAYS, "since": since.isoformat(), "until": now.isoformat()},
        assets=assets, runs_7d=runs_7d, pass_rate=_rate(p_sum, t_sum, s_sum),
        top_fail=TopFailScenario(**top_fail) if top_fail else None,
        daily=daily, recent_runs=recent_runs, my_recent_edits=edits[:10],
        todos=WorkbenchTodos(
            my_execution_total=exec_total, my_executions=my_executions,
            my_review_total=review_total, my_reviews=my_reviews),
        contribution=WorkbenchContribution(
            functional_case_created=fc_created, defect_created_7d=defect_created,
            followed_plan=followed_plan, followed_functional_case=followed_case,
            followed_defect=followed_defect,
            followed_total=followed_plan + followed_case + followed_defect),
    )


@service(
    perm="workbench:read", effect="read", name="workbench_todos",
    description="我的待办列表页（7.1/G18）：待我执行 / 待我评审两桶，各带 total 与当页 items；"
                "谓词与 /workbench-stats 的 todos 计数同源（todo_queries），总数不是当页长度",
    http={"method": "GET", "path": "/workbench-todos", "tags": ["workbench"]},
    resident=False,
)
async def workbench_todos(payload: WorkbenchTodosIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("workbench:read")
    assert ctx.db is not None
    db = ctx.db
    offset = (payload.page - 1) * payload.size

    exec_src = exec_todo_src(payload.project_id, ctx.user_id)
    exec_total = int((await db.execute(
        select(func.count()).select_from(exec_src.subquery()))).scalar_one())
    exec_rows = (await db.execute(exec_src.offset(offset).limit(payload.size))).all()

    review_src = review_todo_src(payload.project_id, ctx.user_id)
    review_total = int((await db.execute(
        select(func.count()).select_from(review_src.subquery()))).scalar_one())
    review_rows = (await db.execute(review_src.offset(offset).limit(payload.size))).all()

    return WorkbenchTodoPageOut(
        my_execution_total=exec_total,
        my_executions=[TodoExecutionItem(plan_id=r[1], plan_name=r[2], link_id=r[0],
                                         case_id=r[3], case_name=r[4], num=r[5], priority=r[6])
                       for r in exec_rows],
        my_review_total=review_total,
        my_reviews=[TodoReviewItem(review_id=i, review_name=n, num=num)
                    for i, n, num in review_rows],
        page=payload.page, size=payload.size,
    )


@service(
    perm="workbench:read", effect="read", name="workbench_focus",
    description="我的关注列表页（7.1/G18）：计划/功能用例/缺陷三桶，各带 total 与当页 items；"
                "三个 total 与 /workbench-stats 的 contribution.followed_* 同源（follow_queries）",
    http={"method": "GET", "path": "/workbench-focus", "tags": ["workbench"]},
    resident=False,
)
async def workbench_focus(payload: WorkbenchFocusIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("workbench:read")
    assert ctx.db is not None
    db = ctx.db
    offset = (payload.page - 1) * payload.size

    async def _page(src):
        total = int((await db.execute(
            select(func.count()).select_from(src.subquery()))).scalar_one())
        rows = (await db.execute(src.offset(offset).limit(payload.size))).all()
        return total, rows

    plan_total, plan_rows = await _page(followed_plan_src(payload.project_id, ctx.user_id))
    case_total, case_rows = await _page(followed_case_src(payload.project_id, ctx.user_id))
    defect_total, defect_rows = await _page(followed_defect_src(payload.project_id, ctx.user_id))

    return WorkbenchFocusOut(
        plan_total=plan_total,
        plans=[FocusPlanItem(plan_id=r[0], plan_name=r[1] or "", archived=r[2],
                             followed_at=iso_dt(r[3])) for r in plan_rows],
        case_total=case_total,
        cases=[FocusCaseItem(case_id=r[0], case_name=r[1] or "", num=r[2],
                             case_status=r[3], followed_at=iso_dt(r[4])) for r in case_rows],
        defect_total=defect_total,
        defects=[FocusDefectItem(defect_id=r[0], title=r[1] or "", num=r[2],
                                 recycled=r[3], followed_at=iso_dt(r[4])) for r in defect_rows],
        followed_total=plan_total + case_total + defect_total,
        page=payload.page, size=payload.size,
    )


@service(
    perm="workbench:read", effect="read", name="workbench_created",
    description="我创建的列表页（7.1/G18）：功能用例 / 缺陷两桶（仅这两张表有 created_by）；"
                "case_total 与 /workbench-stats 的 functional_case_created 同源，"
                "defect_total_7d 与 contribution.defect_created_7d 同源（follow_queries）",
    http={"method": "GET", "path": "/workbench-created", "tags": ["workbench"]},
    resident=False,
)
async def workbench_created(payload: WorkbenchCreatedIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("workbench:read")
    assert ctx.db is not None
    db = ctx.db
    since = window_start_utc(datetime.now(UTC))
    offset = (payload.page - 1) * payload.size

    async def _page(src):
        total = int((await db.execute(
            select(func.count()).select_from(src.subquery()))).scalar_one())
        rows = (await db.execute(src.offset(offset).limit(payload.size))).all()
        return total, rows

    case_total, case_rows = await _page(created_case_src(payload.project_id, ctx.user_id))
    # 全部与近 7 天是同一份源叠一枚 since——与 stats 的 defect_created_7d 逐字同一调用形状。
    defect_total, defect_rows = await _page(created_defect_src(payload.project_id, ctx.user_id))
    defect_total_7d = int((await db.execute(select(func.count()).select_from(
        created_defect_src(payload.project_id, ctx.user_id, since=since).subquery()))).scalar_one())

    return WorkbenchCreatedOut(
        case_total=case_total,
        cases=[CreatedCaseItem(case_id=r[0], case_name=r[1], num=r[2], priority=r[3],
                               created_at=iso_dt(r[4])) for r in case_rows],
        defect_total=defect_total,
        defect_total_7d=defect_total_7d,
        defects=[CreatedDefectItem(defect_id=r[0], title=r[1], num=r[2], status=r[3],
                                   created_at=iso_dt(r[4])) for r in defect_rows],
        page=payload.page, size=payload.size,
    )
