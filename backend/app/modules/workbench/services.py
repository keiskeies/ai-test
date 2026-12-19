"""工作台统计（§11.5.2 一期简化版）：一屏聚合，一个端点。

落点为什么是独立 composition 模块 `app/modules/workbench/`（与 search/ 同族）：
统计要同时读 api_test / scenario / ui_test / adb_test 的资产模型和 execution 的
run_record——从任何一边 import 另一边都破契约 1（领域模块互相独立）。composition 层才允许正向读
领域模块；execution 是底座（契约 4 只禁 execution→modules 的反向），正向读它合法。

口径（数字会被团队当事实读，逐条写死）：
- 窗口：近 7 天 = 展示时区 Asia/Shanghai 的「含今天的 7 个日历日」（§3.4-6 展示口径）。
  时刻存储是 UTC naive（core/db 约定），窗口起点在 Shanghai 本地零点算好再换回 UTC，
  **不在 UTC 上切日**——UTC 切日会把东八区 0~8 点的运行划进昨天。
  这套算术原先住在本模块，现搬 `app/shared/daywindow.py`：analysis / track / api_test
  要的只是算术，从 composition 层 import 算术会把本模块整张领域依赖网拖进它们（契约 1
  一次红 7 条）。本模块与它们读同一份，仍是全仓一把尺。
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

from pydantic import BaseModel, Field
from sqlalchemy import Boolean, DateTime, String, cast, column, func, select, table

from app.core.db import new_id
from app.core.errors import ApiError
from app.core.permissions import match_perm
from app.core.service import ensure_project_access, service
from app.modules.adb_test.models import AdbCase
from app.modules.api_test.models import ApiCase, ApiDefinition
from app.modules.execution.models import RunRecord
from app.modules.execution.timefmt import APP_USER, iso_dt
from app.modules.performance.models import PerfRun
from app.modules.scenario.models import Scenario
from app.modules.ui_test.models import UiCase, UiScenario
from app.modules.workbench.dashboard_queries import (
    CreatedTypeCount,
    created_type_counts,
    my_defect_status_counts,
    week_start_utc,
)
from app.modules.workbench.follow_queries import (
    created_case_src,
    created_defect_src,
    created_perf_case_src,
    created_scenario_src,
    followed_api_case_src,
    followed_api_definition_src,
    followed_case_src,
    followed_defect_src,
    followed_perf_case_src,
    followed_plan_src,
    followed_review_src,
    followed_scenario_src,
)
from app.modules.workbench.models import WorkbenchIgnoredItem
from app.modules.workbench.todo_queries import (
    exec_todo_src,
    review_todo_src,
    todo_api_case_src,
    todo_api_def_src,
    todo_case_src,
    todo_defect_src,
    todo_perf_case_src,
    todo_plan_src,
    todo_scenario_src,
)
from app.shared.daywindow import DEFAULT_WINDOW_DAYS, DISPLAY_TZ, day_local, utc_naive, window_start_utc
from app.shared.visibility import visible_clause

# 「失败」的运行状态：断言失败 + 请求失败都算失败（queued/running 不是失败）
FAIL_STATUSES = ("failed", "error")


class WorkbenchStatsIn(BaseModel):
    project_id: str


class AssetCounts(BaseModel):
    api_definition: int = 0
    api_case: int = 0
    scenario: int = 0
    ui_case: int = 0
    # MeterSphere 复刻 W1：UI 场景实体（多步骤合一执行一份报告）是第 6 类可运行资产，
    # 与 execution SUBJECT_TYPE_PATTERN 的 ui_scenario 同尺——工作台统计卡/分节都不许漏。
    ui_scenario: int = 0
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


class TodoCaseItem(BaseModel):
    """待我处理的功能用例（D614）：我创建、未完结。"""
    case_id: str
    case_name: str
    num: int | None = None
    case_status: str | None = None


class TodoPlanItem(BaseModel):
    """待我处理的计划（D614）：我是负责人、未归档。"""
    plan_id: str
    plan_name: str


class TodoDefectItem(BaseModel):
    """待我处理的缺陷（D614）：我提的、未关闭。"""
    defect_id: str
    title: str
    num: int | None = None
    status: str | None = None


class TodoApiDefItem(BaseModel):
    """待我处理的接口定义（D614）：我负责、未完成。"""
    definition_id: str
    definition_name: str
    status: str | None = None


class TodoApiCaseItem(BaseModel):
    """待我处理的接口用例（D614）：我负责、未回收。"""
    case_id: str
    case_name: str
    status: str | None = None


class TodoScenarioItem(BaseModel):
    """待我处理的场景（D614）：我负责、未回收。"""
    scenario_id: str
    scenario_name: str
    status: str | None = None


class TodoPerfCaseItem(BaseModel):
    """待我处理的压测用例（0137）：我创建、未回收。

    report_count / latest_report_id 是「报告链接」所需字段：压测用例在列表里没有独立详情页，
    MS 的 PerformanceTableList 用 reportCount 链接到该用例的报告列表；本仓报告路由是
    `/performance-reports/:runId`，所以给最新一份报告的 id（没有报告 = None，不编一个）。
    """
    case_id: str
    case_name: str
    status: str | None = None
    report_count: int = 0
    latest_report_id: str | None = None


class WorkbenchDashboardCard(BaseModel):
    """「我的仪表盘」8 项计数卡之一（对齐 MS MyDashboardCard.vue）。

    allowed=False 表示缺该卡的内容权限位：total 一律 None（前端置灰不画数），
    不拿 0 冒充「没有待办」。bucket 是 /workbench/todo?bucket= 的落点（perf_case 为 0137 新桶）。
    """
    key: str
    label: str
    bucket: str
    perm: str
    allowed: bool = True
    total: int | None = None


class WorkbenchDashboard(BaseModel):
    cards: list[WorkbenchDashboardCard] = Field(default_factory=list)


class CreationSummary(BaseModel):
    """我创建的分布 + 本周新增（对齐 MS MyCaseCard / MyFlawCard）。

    types 逐类给 total/mine/mine_week/unrecorded（unrecorded = created_by 没记录，不归任何人）；
    defect_status_counts 是我创建的非回收缺陷按状态计数（饼图数据源）。
    """
    week_start: str | None = None
    types: list[CreatedTypeCount] = Field(default_factory=list)
    mine_total: int = 0
    mine_week_total: int = 0
    defect_status_counts: dict[str, int] = Field(default_factory=dict)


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
    # D614：待办补六桶（用例/计划/缺陷/接口定义/接口用例/场景）。各桶 total + 至多 10 条，
    # 谓词与 /workbench-todos 同源（todo_queries.todo_*_src），计数不是当页长度。
    todo_case_total: int = 0
    todo_cases: list[TodoCaseItem] = Field(default_factory=list)
    todo_plan_total: int = 0
    todo_plans: list[TodoPlanItem] = Field(default_factory=list)
    todo_defect_total: int = 0
    todo_defects: list[TodoDefectItem] = Field(default_factory=list)
    todo_api_def_total: int = 0
    todo_api_defs: list[TodoApiDefItem] = Field(default_factory=list)
    todo_api_case_total: int = 0
    todo_api_cases: list[TodoApiCaseItem] = Field(default_factory=list)
    todo_scenario_total: int = 0
    todo_scenarios: list[TodoScenarioItem] = Field(default_factory=list)
    # 0137：性能测试待办桶（我创建、未回收的压测用例）。谓词住 todo_queries，计数与列表同源。
    todo_perf_case_total: int = 0
    todo_perf_cases: list[TodoPerfCaseItem] = Field(default_factory=list)


class WorkbenchContribution(BaseModel):
    """工作台「我的关注与创建」（D238 语义，覆盖面按 D612 从 2 类补到 4 类）。

    收**有真列且建时真写值**的四类「我创建的」：功能用例（`functional_case.created_by`，
    normal）、缺陷（`defect.created_by`，非回收）、场景（`scenario.created_by`，非回收）、
    性能用例（`perf_case.created_by`，非回收）。后两桶是 D612 补的——两段判据各住在
    follow_queries.created_scenario_src / created_perf_case_src，那里逐列点名了模型行号与
    写入点，本类只收数不重述判据。

    **另四类（接口定义 / 接口用例 / UI 用例 / ADB 用例）不在这里，且这不是「还没做」**：
    那四张表没有 `created_by` 列（逐域 grep 过，证据抄在 follow_queries 模块注里）。要补
    得走「加列 + 迁移 + 回填历史行」，本刀不做。所以这里**不给它们字段**——给一个恒 0 的
    字段等于把「算不出来」谎报成「一个都没建」，而前端画出来的会是一句假话。

    `defect_created_7d` 是四桶里唯一带窗口的（近 7 天，卡专用第二把尺，见 follow_queries
    模块注）；另三桶与 `workbench_created` 的对应 total 都是全量同一条谓词。

    关注三桶是 D191/D231/D234 三张关注表在本项目内的行数；`followed_total` 是三者之和，
    与分桶同一条 where（project + user），不另算一份。
    """

    functional_case_created: int = 0
    defect_created_7d: int = 0
    # D612：补两桶。命名沿用既有两桶的「<域>_created」形状（缺陷那个带 _7d 后缀，因为它
    # 真的换了尺；这两桶与功能用例同尺 = 全量，所以不带窗口后缀）。
    scenario_created: int = 0
    perf_case_created: int = 0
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
    # 0137：我的仪表盘 8 项计数卡（按权限置灰/可下钻）+ 创建分布与本周新增。
    # 独立于 contribution——contribution 的既有键集被 D238 测试逐键钉死，不往里加键。
    dashboard: WorkbenchDashboard = Field(default_factory=WorkbenchDashboard)
    creation: CreationSummary = Field(default_factory=CreationSummary)


# ——————— 7.1（G18）：三张列表页端点。计数与 stats 的对应数字吃 todo_queries /
# follow_queries 的同一份 Select——「计数与对应列表一致」由共享谓词在结构上保证，
# 不靠两处代码碰巧写一样。分页只动 offset/limit，不动 WHERE。 ———————

class WorkbenchTodosIn(BaseModel):
    project_id: str
    # 0137：版本选择（只作用于有 version_id 列的类型：功能用例/接口定义/接口用例/场景/
    # 压测用例；计划/缺陷/评审没有版本列，不受它影响——见各源谓词 docstring）。
    version_id: str | None = None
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
    # D614：六桶 total + 当页 items（谓词与 stats 的 todos.* 同源，见 todo_queries）。
    todo_case_total: int = 0
    todo_cases: list[TodoCaseItem] = Field(default_factory=list)
    todo_plan_total: int = 0
    todo_plans: list[TodoPlanItem] = Field(default_factory=list)
    todo_defect_total: int = 0
    todo_defects: list[TodoDefectItem] = Field(default_factory=list)
    todo_api_def_total: int = 0
    todo_api_defs: list[TodoApiDefItem] = Field(default_factory=list)
    todo_api_case_total: int = 0
    todo_api_cases: list[TodoApiCaseItem] = Field(default_factory=list)
    todo_scenario_total: int = 0
    todo_scenarios: list[TodoScenarioItem] = Field(default_factory=list)
    todo_perf_case_total: int = 0
    todo_perf_cases: list[TodoPerfCaseItem] = Field(default_factory=list)
    page: int = 1
    size: int = 20


class WorkbenchFocusIn(BaseModel):
    project_id: str
    version_id: str | None = None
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


class FocusScenarioItem(BaseModel):
    scenario_id: str
    scenario_name: str
    scenario_status: str | None = None  # normal / recycled / None（场景行已不在）
    followed_at: str | None = None


class FocusReviewItem(BaseModel):
    review_id: str
    review_name: str
    num: int | None = None
    followed_at: str | None = None


class FocusApiDefItem(BaseModel):
    definition_id: str
    definition_name: str
    definition_status: str | None = None  # draft / complete / None
    followed_at: str | None = None


class FocusApiCaseItem(BaseModel):
    case_id: str
    case_name: str
    case_status: str | None = None  # normal / recycled / None
    followed_at: str | None = None


class FocusPerfCaseItem(BaseModel):
    # D601：压测用例桶（台账 gap-E :76）。形状与 FocusApiCaseItem 同构。
    case_id: str
    case_name: str
    case_status: str | None = None  # normal / recycled / None
    followed_at: str | None = None
    # 0137：报告链接字段（同 TodoPerfCaseItem；无报告 = 0 / None）。
    report_count: int = 0
    latest_report_id: str | None = None


class WorkbenchFocusOut(BaseModel):
    """我的关注列表页：八桶各带 total + 当页 items（D613 补四桶、D601 补压测用例桶）。

    各桶 total 与 /workbench-stats 的 contribution.followed_* 同源（follow_queries）。
    计数吃关注表行数、列表对回收态对象**不过滤**（status 如实带出）——回收站里的
    关注行还挂在计数里，列表若滤掉就成了「计数 5、列表 4」。
    """
    plan_total: int = 0
    plans: list[FocusPlanItem] = Field(default_factory=list)
    case_total: int = 0
    cases: list[FocusCaseItem] = Field(default_factory=list)
    defect_total: int = 0
    defects: list[FocusDefectItem] = Field(default_factory=list)
    scenario_total: int = 0
    scenarios: list[FocusScenarioItem] = Field(default_factory=list)
    review_total: int = 0
    reviews: list[FocusReviewItem] = Field(default_factory=list)
    api_def_total: int = 0
    api_defs: list[FocusApiDefItem] = Field(default_factory=list)
    api_case_total: int = 0
    api_cases: list[FocusApiCaseItem] = Field(default_factory=list)
    # D601：压测用例桶（perf_case_follower 表，follow_queries.followed_perf_case_src）。
    perf_case_total: int = 0
    perf_cases: list[FocusPerfCaseItem] = Field(default_factory=list)
    followed_total: int = 0
    page: int = 1
    size: int = 20


class WorkbenchCreatedIn(BaseModel):
    project_id: str
    version_id: str | None = None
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


class CreatedScenarioItem(BaseModel):
    scenario_id: str
    scenario_name: str
    scenario_status: str | None = None
    created_at: str | None = None


class CreatedPerfCaseItem(BaseModel):
    case_id: str
    case_name: str
    case_status: str | None = None
    created_at: str | None = None
    report_count: int = 0
    latest_report_id: str | None = None


class WorkbenchCreatedOut(BaseModel):
    """我创建的列表页：四桶（D238 两桶 + D612 补场景/性能用例）。

    四桶的 total 与 stats 的 contribution 逐桶同源（同一对谓词，不叠 since）：
      case_total          ↔ contribution.functional_case_created
      defect_total        ↔ 全部非回收缺陷（defect_total_7d 才是贡献卡那个近 7 天数）
      scenario_total      ↔ contribution.scenario_created
      perf_case_total     ↔ contribution.perf_case_created

    defect_total 与 defect_total_7d 同源于 created_defect_src（7 天版只多叠一个 since），
    页面必须把两把尺说明白——**卡上那个是 7 天，本页这个列表是全部**。
    """
    case_total: int = 0
    cases: list[CreatedCaseItem] = Field(default_factory=list)
    defect_total: int = 0
    defect_total_7d: int = 0
    defects: list[CreatedDefectItem] = Field(default_factory=list)
    # D612：补两桶（total + 当页 items）。分页与另两桶共用同一个 offset/limit：
    # 这一页是「按桶翻页」，不是「四桶各翻一遍」，所以 page/size 是全桶共用的同一对。
    scenario_total: int = 0
    scenarios: list[CreatedScenarioItem] = Field(default_factory=list)
    perf_case_total: int = 0
    perf_cases: list[CreatedPerfCaseItem] = Field(default_factory=list)
    # 0137：创建人覆盖汇总（七类 total/mine/mine_week/unrecorded）——与 stats 的 creation.types
    # 同源（dashboard_queries.created_type_counts），不另算一份。
    creator_summary: list[CreatedTypeCount] = Field(default_factory=list)
    page: int = 1
    size: int = 20


def _rate(pass_sum: int, total_sum: int, skip_sum: int) -> float | None:
    """窗口聚合通过率，口径同 report_services._pass_rate（Σ 版）：分母 ≤ 0 → None。"""
    denom = total_sum - skip_sum
    if denom <= 0:
        return None
    return float(pass_sum / denom)


async def _perf_report_map(db, case_ids: list[str]) -> dict[str, tuple[int, str | None]]:
    """压测用例 → (报告数, 最新报告 id)。没有报告的用例不进 map（前端画「—」而不是 0 条链接）。

    报告 = perf_run 行；最新 = created_at desc, id desc 的第一条（与报告列表同序）。
    """
    ids = [i for i in dict.fromkeys(case_ids) if i]
    if not ids:
        return {}
    rows = (await db.execute(
        select(PerfRun.case_id, PerfRun.id)
        .where(PerfRun.case_id.in_(ids))
        .order_by(PerfRun.created_at.desc(), PerfRun.id.desc())
    )).all()
    out: dict[str, tuple[int, str | None]] = {}
    latest: dict[str, str] = {}
    for cid, rid in rows:
        latest.setdefault(cid, rid)
        prev = out.get(cid)
        out[cid] = ((prev[0] if prev else 0) + 1, latest[cid])
    return out


async def _attach_perf_reports(db, items) -> None:
    """给 TodoPerfCaseItem / FocusPerfCaseItem / CreatedPerfCaseItem 补报告字段（就地填）。"""
    if not items:
        return
    rmap = await _perf_report_map(db, [getattr(it, "case_id", "") for it in items])
    for it in items:
        n, rid = rmap.get(it.case_id, (0, None))
        it.report_count = n
        it.latest_report_id = rid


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
        ui_scenario=await _asset_count(UiScenario, UiScenario.status != "recycled"),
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
        d = day_local(utc_naive(started_at or created_at))
        cell = by_day.setdefault(d, [0, 0, 0, 0])
        cell[0] += 1
        if stats:
            cell[1] += int(stats.get("pass") or 0)
            cell[2] += int(stats.get("total") or 0)
            cell[3] += int(stats.get("skip") or 0)
    top_fail = max(fails.values(), key=lambda f: f["fail_count"], default=None)

    today_local = now.astimezone(DISPLAY_TZ).date()
    daily: list[DailyPoint] = []
    for i in range(DEFAULT_WINDOW_DAYS - 1, -1, -1):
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

    # D614：六桶计数 + 前 10 条（谓词与 /workbench-todos 同源，todo_queries.todo_*_src）。
    async def _todo_bucket(src, mk):
        total = int((await db.execute(
            select(func.count()).select_from(src.subquery()))).scalar_one())
        rows = (await db.execute(src.limit(10))).all()
        return total, [mk(r) for r in rows]

    case_total, todo_cases = await _todo_bucket(
        todo_case_src(pid, ctx.user_id),
        lambda r: TodoCaseItem(case_id=r[0], case_name=r[1], num=r[2], case_status=r[3]))
    plan_total, todo_plans = await _todo_bucket(
        todo_plan_src(pid, ctx.user_id),
        lambda r: TodoPlanItem(plan_id=r[0], plan_name=r[1]))
    defect_total, todo_defects = await _todo_bucket(
        todo_defect_src(pid, ctx.user_id),
        lambda r: TodoDefectItem(defect_id=r[0], title=r[1], num=r[2], status=r[3]))
    api_def_total, todo_api_defs = await _todo_bucket(
        todo_api_def_src(pid, ctx.user_id),
        lambda r: TodoApiDefItem(definition_id=r[0], definition_name=r[1], status=r[2]))
    api_case_total, todo_api_cases = await _todo_bucket(
        todo_api_case_src(pid, ctx.user_id),
        lambda r: TodoApiCaseItem(case_id=r[0], case_name=r[1], status=r[2]))
    scenario_total, todo_scenarios = await _todo_bucket(
        todo_scenario_src(pid, ctx.user_id),
        lambda r: TodoScenarioItem(scenario_id=r[0], scenario_name=r[1], status=r[2]))
    # 0137：性能测试待办桶（我创建、未回收的压测用例；谓词与 /workbench-todos 同源）。
    perf_total, todo_perf_cases = await _todo_bucket(
        todo_perf_case_src(pid, ctx.user_id),
        lambda r: TodoPerfCaseItem(case_id=r[0], case_name=r[1], status=r[2]))
    await _attach_perf_reports(db, todo_perf_cases)

    # D238 + D612：我创建（四桶）+ 我关注（计划/功能用例/缺陷三张表）。
    # 谓词住在 follow_queries（7.1 收口）：/workbench-focus 与 /workbench-created
    # 从这里拿同一份源，计数与列表页逐桶对得上。
    async def _src_count(src) -> int:
        return int((await db.execute(
            select(func.count()).select_from(src.subquery()))).scalar_one())

    fc_created = await _src_count(created_case_src(pid, ctx.user_id))
    defect_created = await _src_count(created_defect_src(pid, ctx.user_id, since=since))
    # D612 两桶与列表端点 workbench_created 吃**同一对谓词**（不叠 since）：卡上这两个数
    # 与创建页那两桶的 total 必须逐桶相等，否则就是两把尺。
    scenario_created = await _src_count(created_scenario_src(pid, ctx.user_id))
    perf_case_created = await _src_count(created_perf_case_src(pid, ctx.user_id))
    followed_plan = await _src_count(followed_plan_src(pid, ctx.user_id))
    followed_case = await _src_count(followed_case_src(pid, ctx.user_id))
    followed_defect = await _src_count(followed_defect_src(pid, ctx.user_id))

    # —— 0137：我的仪表盘 8 项计数卡（对齐 MS MyDashboardCard：按权限置灰、按桶下钻） ——
    # 卡上的数与 todos 同一份 Select（不另算）；缺内容权限位时 allowed=False 且 total=None
    # （置灰不画数——0 会被读成「没有待办」）。
    card_defs = (
        ("track_case", "功能用例", "case", "functional:case:read", case_total),
        ("track_plan", "计划", "plan", "testplan:plan:read", plan_total),
        ("track_review", "用例评审", "review", "review:review:read", review_total),
        ("track_issue", "缺陷", "defect", "defect:defect:read", defect_total),
        ("api_definition", "接口定义", "api_def", "api:def:read", api_def_total),
        ("api_case", "接口用例", "api_case", "api:case:read", api_case_total),
        ("api_automation", "场景", "scenario", "scenario:read", scenario_total),
        ("performance", "性能测试", "perf_case", "performance:case:read", perf_total),
    )
    dashboard = WorkbenchDashboard(cards=[
        WorkbenchDashboardCard(
            key=key, label=label, bucket=bucket, perm=perm,
            allowed=match_perm(ctx.perms, perm),
            total=(total if match_perm(ctx.perms, perm) else None),
        )
        for key, label, bucket, perm, total in card_defs
    ])

    # —— 0137：我创建的分布与本周新增（七类；接口/UI 的 created_by 为 0137 补列） ——
    week_start = week_start_utc(now)
    type_counts = await created_type_counts(db, pid, ctx.user_id, week_start)
    creation = CreationSummary(
        week_start=week_start.isoformat(),
        types=type_counts,
        mine_total=sum(t.mine for t in type_counts),
        mine_week_total=sum(t.mine_week for t in type_counts),
        defect_status_counts=await my_defect_status_counts(db, pid, ctx.user_id),
    )

    return WorkbenchStatsOut(
        window={"days": DEFAULT_WINDOW_DAYS, "since": since.isoformat(), "until": now.isoformat()},
        assets=assets, runs_7d=runs_7d, pass_rate=_rate(p_sum, t_sum, s_sum),
        top_fail=TopFailScenario(**top_fail) if top_fail else None,
        daily=daily, recent_runs=recent_runs, my_recent_edits=edits[:10],
        todos=WorkbenchTodos(
            my_execution_total=exec_total, my_executions=my_executions,
            my_review_total=review_total, my_reviews=my_reviews,
            todo_case_total=case_total, todo_cases=todo_cases,
            todo_plan_total=plan_total, todo_plans=todo_plans,
            todo_defect_total=defect_total, todo_defects=todo_defects,
            todo_api_def_total=api_def_total, todo_api_defs=todo_api_defs,
            todo_api_case_total=api_case_total, todo_api_cases=todo_api_cases,
            todo_scenario_total=scenario_total, todo_scenarios=todo_scenarios,
            todo_perf_case_total=perf_total, todo_perf_cases=todo_perf_cases),
        contribution=WorkbenchContribution(
            functional_case_created=fc_created, defect_created_7d=defect_created,
            scenario_created=scenario_created, perf_case_created=perf_case_created,
            followed_plan=followed_plan, followed_functional_case=followed_case,
            followed_defect=followed_defect,
            followed_total=followed_plan + followed_case + followed_defect),
        dashboard=dashboard,
        creation=creation,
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
    vid = payload.version_id

    exec_src = exec_todo_src(payload.project_id, ctx.user_id, version_id=vid)
    exec_total = int((await db.execute(
        select(func.count()).select_from(exec_src.subquery()))).scalar_one())
    exec_rows = (await db.execute(exec_src.offset(offset).limit(payload.size))).all()

    review_src = review_todo_src(payload.project_id, ctx.user_id)
    review_total = int((await db.execute(
        select(func.count()).select_from(review_src.subquery()))).scalar_one())
    review_rows = (await db.execute(review_src.offset(offset).limit(payload.size))).all()

    # D614：六桶 total + 当页 items（谓词与 stats 的 todos.* 同源，todo_queries.todo_*_src）。
    async def _todo_page(src, mk):
        total = int((await db.execute(
            select(func.count()).select_from(src.subquery()))).scalar_one())
        rows = (await db.execute(src.offset(offset).limit(payload.size))).all()
        return total, [mk(r) for r in rows]

    case_total, todo_cases = await _todo_page(
        todo_case_src(payload.project_id, ctx.user_id, version_id=vid),
        lambda r: TodoCaseItem(case_id=r[0], case_name=r[1], num=r[2], case_status=r[3]))
    plan_total, todo_plans = await _todo_page(
        todo_plan_src(payload.project_id, ctx.user_id),
        lambda r: TodoPlanItem(plan_id=r[0], plan_name=r[1]))
    defect_total, todo_defects = await _todo_page(
        todo_defect_src(payload.project_id, ctx.user_id),
        lambda r: TodoDefectItem(defect_id=r[0], title=r[1], num=r[2], status=r[3]))
    api_def_total, todo_api_defs = await _todo_page(
        todo_api_def_src(payload.project_id, ctx.user_id, version_id=vid),
        lambda r: TodoApiDefItem(definition_id=r[0], definition_name=r[1], status=r[2]))
    api_case_total, todo_api_cases = await _todo_page(
        todo_api_case_src(payload.project_id, ctx.user_id, version_id=vid),
        lambda r: TodoApiCaseItem(case_id=r[0], case_name=r[1], status=r[2]))
    scenario_total, todo_scenarios = await _todo_page(
        todo_scenario_src(payload.project_id, ctx.user_id, version_id=vid),
        lambda r: TodoScenarioItem(scenario_id=r[0], scenario_name=r[1], status=r[2]))
    # 0137：性能测试桶（与 stats 同源）；补报告链接字段。
    perf_total, todo_perf_cases = await _todo_page(
        todo_perf_case_src(payload.project_id, ctx.user_id, version_id=vid),
        lambda r: TodoPerfCaseItem(case_id=r[0], case_name=r[1], status=r[2]))
    await _attach_perf_reports(db, todo_perf_cases)

    return WorkbenchTodoPageOut(
        my_execution_total=exec_total,
        my_executions=[TodoExecutionItem(plan_id=r[1], plan_name=r[2], link_id=r[0],
                                         case_id=r[3], case_name=r[4], num=r[5], priority=r[6])
                       for r in exec_rows],
        my_review_total=review_total,
        my_reviews=[TodoReviewItem(review_id=i, review_name=n, num=num)
                    for i, n, num in review_rows],
        todo_case_total=case_total, todo_cases=todo_cases,
        todo_plan_total=plan_total, todo_plans=todo_plans,
        todo_defect_total=defect_total, todo_defects=todo_defects,
        todo_api_def_total=api_def_total, todo_api_defs=todo_api_defs,
        todo_api_case_total=api_case_total, todo_api_cases=todo_api_cases,
        todo_scenario_total=scenario_total, todo_scenarios=todo_scenarios,
        todo_perf_case_total=perf_total, todo_perf_cases=todo_perf_cases,
        page=payload.page, size=payload.size,
    )


@service(
    perm="workbench:read", effect="read", name="workbench_focus",
    description="我的关注列表页（7.1/G18）：计划/功能用例/缺陷/场景/评审/接口定义/接口用例/"
                '压测用例八桶，各带 total 与当页 items；total 与 /workbench-stats 的 '
                'contribution.followed_* 同源（follow_queries）',
    http={"method": "GET", "path": "/workbench-focus", "tags": ["workbench"]},
    resident=False,
)
async def workbench_focus(payload: WorkbenchFocusIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("workbench:read")
    assert ctx.db is not None
    db = ctx.db
    offset = (payload.page - 1) * payload.size
    vid = payload.version_id

    async def _page(src):
        total = int((await db.execute(
            select(func.count()).select_from(src.subquery()))).scalar_one())
        rows = (await db.execute(src.offset(offset).limit(payload.size))).all()
        return total, rows

    plan_total, plan_rows = await _page(followed_plan_src(payload.project_id, ctx.user_id))
    case_total, case_rows = await _page(
        followed_case_src(payload.project_id, ctx.user_id, version_id=vid))
    defect_total, defect_rows = await _page(followed_defect_src(payload.project_id, ctx.user_id))
    scenario_total, scenario_rows = await _page(
        followed_scenario_src(payload.project_id, ctx.user_id, version_id=vid))
    review_total, review_rows = await _page(
        followed_review_src(payload.project_id, ctx.user_id))
    api_def_total, api_def_rows = await _page(
        followed_api_definition_src(payload.project_id, ctx.user_id, version_id=vid))
    api_case_total, api_case_rows = await _page(
        followed_api_case_src(payload.project_id, ctx.user_id, version_id=vid))
    # D601：压测用例桶与 stats 的 contribution 同源谓词（follow_queries 同一条 Select）。
    perf_case_total, perf_case_rows = await _page(
        followed_perf_case_src(payload.project_id, ctx.user_id, version_id=vid))
    perf_case_items = [
        FocusPerfCaseItem(case_id=r[0], case_name=r[1] or "",
                          case_status=r[2], followed_at=iso_dt(r[3]))
        for r in perf_case_rows
    ]
    await _attach_perf_reports(db, perf_case_items)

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
        scenario_total=scenario_total,
        scenarios=[FocusScenarioItem(scenario_id=r[0], scenario_name=r[1] or "",
                                     scenario_status=r[2], followed_at=iso_dt(r[3]))
                   for r in scenario_rows],
        review_total=review_total,
        reviews=[FocusReviewItem(review_id=r[0], review_name=r[1] or "", num=r[2],
                                 followed_at=iso_dt(r[3])) for r in review_rows],
        api_def_total=api_def_total,
        api_defs=[FocusApiDefItem(definition_id=r[0], definition_name=r[1] or "",
                                  definition_status=r[2], followed_at=iso_dt(r[3]))
                  for r in api_def_rows],
        api_case_total=api_case_total,
        api_cases=[FocusApiCaseItem(case_id=r[0], case_name=r[1] or "",
                                    case_status=r[2], followed_at=iso_dt(r[3]))
                   for r in api_case_rows],
        perf_case_total=perf_case_total,
        perf_cases=perf_case_items,
        followed_total=(plan_total + case_total + defect_total + scenario_total
                        + review_total + api_def_total + api_case_total
                        + perf_case_total),
        page=payload.page, size=payload.size,
    )


@service(
    perm="workbench:read", effect="read", name="workbench_created",
    description="我创建的列表页（7.1/G18）：功能用例 / 缺陷 / 场景 / 性能用例四桶"
                "（D612；只有这四张表有 created_by 且建时写值，接口/UI/ADB 三类缺列不给数）；"
                "case_total 与 /workbench-stats 的 functional_case_created 同源，"
                "scenario_total / perf_case_total 与 contribution 同名两桶同源，"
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
    vid = payload.version_id

    async def _page(src):
        total = int((await db.execute(
            select(func.count()).select_from(src.subquery()))).scalar_one())
        rows = (await db.execute(src.offset(offset).limit(payload.size))).all()
        return total, rows

    case_total, case_rows = await _page(
        created_case_src(payload.project_id, ctx.user_id, version_id=vid))
    # 全部与近 7 天是同一份源叠一枚 since——与 stats 的 defect_created_7d 逐字同一调用形状。
    defect_total, defect_rows = await _page(created_defect_src(payload.project_id, ctx.user_id))
    defect_total_7d = int((await db.execute(select(func.count()).select_from(
        created_defect_src(payload.project_id, ctx.user_id, since=since).subquery()))).scalar_one())
    # D612 两桶：谓词与 stats 的 contribution.scenario_created / perf_case_created 逐字同一
    # 调用（都不叠 since），所以「卡上 N」与「点进来看见 N 条」结构上必然相等。
    scenario_total, scenario_rows = await _page(
        created_scenario_src(payload.project_id, ctx.user_id, version_id=vid))
    perf_case_total, perf_case_rows = await _page(
        created_perf_case_src(payload.project_id, ctx.user_id, version_id=vid))
    perf_case_items = [
        CreatedPerfCaseItem(case_id=r[0], case_name=r[1],
                            case_status=r[2], created_at=iso_dt(r[3]))
        for r in perf_case_rows
    ]
    await _attach_perf_reports(db, perf_case_items)
    week_start = week_start_utc(datetime.now(UTC))
    creator_summary = await created_type_counts(
        db, payload.project_id, ctx.user_id, week_start)

    return WorkbenchCreatedOut(
        case_total=case_total,
        cases=[CreatedCaseItem(case_id=r[0], case_name=r[1], num=r[2], priority=r[3],
                               created_at=iso_dt(r[4])) for r in case_rows],
        defect_total=defect_total,
        defect_total_7d=defect_total_7d,
        defects=[CreatedDefectItem(defect_id=r[0], title=r[1], num=r[2], status=r[3],
                                   created_at=iso_dt(r[4])) for r in defect_rows],
        # 两桶的列序各由自己的 Select 定（场景/性能用例没有 num/priority 列），
        # 这里按列序取值，不按名字取——列序变了这行会 KeyError，是**想要的响亮失败**。
        scenario_total=scenario_total,
        scenarios=[CreatedScenarioItem(scenario_id=r[0], scenario_name=r[1],
                                       scenario_status=r[2], created_at=iso_dt(r[3]))
                   for r in scenario_rows],
        perf_case_total=perf_case_total,
        perf_cases=perf_case_items,
        creator_summary=creator_summary,
        page=payload.page, size=payload.size,
    )


# ——————— 0137：待办忽略 + 项目侧栏（项目切换） ———————

# 可忽略的待办桶（我创建/负责的对象桶；exec/review 是别人派给我的活，不提供忽略）。
IGNORABLE_BUCKETS: tuple[str, ...] = (
    "case", "plan", "defect", "api_def", "api_case", "scenario", "perf_case")

# 项目侧栏用表名反射（不 import iam.models——同 panels.model_usage 的表名 join 口径）。
PROJECT_TBL = table(
    "project",
    column("id", String(36)), column("name", String(200)),
    column("archived", Boolean()), column("deleted_at", DateTime()),
    column("created_at", DateTime()),
)
PROJECT_MEMBER_TBL = table(
    "project_member", column("project_id", String(36)), column("user_id", String(36)))


class WorkbenchIgnoreIn(BaseModel):
    project_id: str
    bucket: str
    subject_ids: list[str] = Field(min_length=1, max_length=200)


class WorkbenchIgnoreOut(BaseModel):
    bucket: str
    ignored: int = 0
    already_ignored: int = 0


@service(
    perm="workbench:update", effect="write", name="workbench_ignore",
    description="工作台待办批量忽略（0137）：把指定桶里的若干条从当前用户待办隐藏（幂等）；"
                "被忽略对象本身不动，只从该用户待办计数与列表消失",
    http={"method": "POST", "path": "/workbench-ignore", "tags": ["workbench"]},
    resident=False,
)
async def workbench_ignore(payload: WorkbenchIgnoreIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("workbench:update")
    if payload.bucket not in IGNORABLE_BUCKETS:
        raise ApiError("validation_failed", "该桶不支持忽略", 422, {"bucket": payload.bucket})
    assert ctx.db is not None
    db = ctx.db
    ids = [i for i in dict.fromkeys(payload.subject_ids) if i]
    if not ids:
        raise ApiError("validation_failed", "subject_ids 不能为空", 422)
    existing = set((await db.execute(
        select(WorkbenchIgnoredItem.subject_id).where(
            WorkbenchIgnoredItem.project_id == payload.project_id,
            WorkbenchIgnoredItem.user_id == ctx.user_id,
            WorkbenchIgnoredItem.bucket == payload.bucket,
            WorkbenchIgnoredItem.subject_id.in_(ids),
        )
    )).scalars().all())
    added = 0
    for sid in ids:
        if sid in existing:
            continue
        db.add(WorkbenchIgnoredItem(id=new_id(), project_id=payload.project_id,
                                    user_id=ctx.user_id, bucket=payload.bucket,
                                    subject_id=sid))
        added += 1
    await db.commit()
    return WorkbenchIgnoreOut(bucket=payload.bucket, ignored=added,
                              already_ignored=len(ids) - added)


class WorkbenchProjectsIn(BaseModel):
    # 侧栏总是挂在某个项目页里：project_id 必填，既定「当前」标记也走项目成员门。
    project_id: str


class WorkbenchProjectItem(BaseModel):
    id: str
    name: str
    archived: bool = False
    current: bool = False


class WorkbenchProjectsOut(BaseModel):
    items: list[WorkbenchProjectItem] = Field(default_factory=list)


@service(
    perm="workbench:read", effect="read", name="workbench_projects",
    description="工作台项目侧栏（0137）：当前用户可见的活项目（系统管理员=全部；成员=所在项目），"
                "标注 current；最多 200 条（与工作台项目墙同尺）",
    http={"method": "GET", "path": "/workbench-projects", "tags": ["workbench"]},
    resident=False,
)
async def workbench_projects(payload: WorkbenchProjectsIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("workbench:read")
    assert ctx.db is not None
    db = ctx.db
    stmt = (select(PROJECT_TBL.c.id, PROJECT_TBL.c.name, PROJECT_TBL.c.archived)
            .where(PROJECT_TBL.c.deleted_at.is_(None)))
    if not ctx.is_system_admin:
        stmt = (stmt.join(PROJECT_MEMBER_TBL,
                          PROJECT_MEMBER_TBL.c.project_id == PROJECT_TBL.c.id)
                .where(PROJECT_MEMBER_TBL.c.user_id == ctx.user_id))
    stmt = stmt.order_by(PROJECT_TBL.c.created_at.desc(), PROJECT_TBL.c.id.desc()).limit(200)
    rows = (await db.execute(stmt)).all()
    return WorkbenchProjectsOut(items=[
        WorkbenchProjectItem(id=i, name=n, archived=bool(a), current=(i == payload.project_id))
        for i, n, a in rows
    ])
