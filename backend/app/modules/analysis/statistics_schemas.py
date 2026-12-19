"""项目统计 schemas（0129/0131 报表统计对齐，对位 MS report-stat）。

配套 `statistics_services.py`。两组能力：
1. **项目统计**（对位 MS `TestCaseCountService` / `TestAnalysisService`）：
   - 用例统计（`/analysis/project-statistics/case-count`）：横轴 × 四类用例纵轴 × 时间窗 ×
     高级筛选（And/Or，最多 5 条，MS TestCaseCountFilter.vue:279 `filters.length < 5`）。
   - 用例分析（`/analysis/project-statistics/case-analysis`）：功能用例的逐日新增/修改
     活动序列，支持多项目/模块/优先级/维护人筛选（对位 MS `TestAnalysisService`）。
   - 选项初始化（`/analysis/project-statistics/init`）：筛选候选值（项目成员 / 用例类型 /
     等级 / 状态），对位 MS `/report/test/case/count/initData`。
2. **历史报表**（对位 MS `/history/report/*` + `ReportStatisticsService`）：存「查询配置 +
   当时展示数据」两份 JSON；动态时间配置读取时按当前时间重算（MS `reportHasUpdated` 同义）。
   与既有 `analysis_report`（固定看板存档）和 `report_definition`（数据集构建器）是三张
   不同语义的表，不合并（见 models.py 各表 docstring）。

口径纪律（与 analysis 其余端点一致）：
- 缺某类用例的内容权限位时，该类计数是 `None` 而不是 0（前端画「—」+ 点名），
  且 `total_partial=true` 提醒合计不含未取数类型；
- 因口径本身不参与的类型（如按维护人统计时的接口/性能用例，MS 同口径）进 `excluded`
  并写清原因，不静默丢弃；
- 时间窗边界、分组列、过滤语义都在服务层注释里逐条写明，不在前端二次推断。
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

# 四类用例：与 MS TestCaseCountService 的 testCase/apiCase/scenarioCase/loadCase 逐字对应。
# 顺序即图例/表列默认顺序（MS 默认 yAxis 同序，TestCaseCountFilter.vue:196）。
CASE_TYPE_KEYS: tuple[str, ...] = ("testCase", "apiCase", "scenarioCase", "loadCase")
CASE_TYPE_LABELS: dict[str, str] = {
    "testCase": "功能用例",
    "apiCase": "接口用例",
    "scenarioCase": "场景用例",
    "loadCase": "性能用例",
}

# 横轴与高级筛选的封闭词表（MS TestCaseCountFilter.vue xAxisOptions / moreOptionsSelectorKeys）。
XAXIS_VALUES: tuple[str, ...] = ("creator", "maintainer", "casetype", "casestatus", "caselevel")
FILTER_TYPES: tuple[str, ...] = ("casetype", "creator", "maintainer", "casestatus", "caselevel")
# MS TestCaseCountFilter.vue:279 `option.filters.length < 5`：更多筛选最多 5 条。
MAX_MORE_FILTERS = 5


# ── 选项初始化（initData）────────────────────────────────────────────────
class ProjectStatInitIn(BaseModel):
    project_id: str


class OptionItem(BaseModel):
    id: str
    label: str


class ProjectStatInitOut(BaseModel):
    casetype: list[OptionItem] = []
    caselevel: list[OptionItem] = []
    casestatus: list[OptionItem] = []
    creator: list[OptionItem] = []
    maintainer: list[OptionItem] = []
    notes: list[str] = []


# ── 用例统计（case-count）─────────────────────────────────────────────────
class TimeFilterIn(BaseModel):
    """动态时间窗：最近 N 个时间单位（MS TimeFilter）。"""

    # 上限按 MS TestCaseCountFilter.vue timeRangeNumberMax：day=31 / month=12 / year=1；
    # 这里放宽到 schema 上限，服务层再按单位校验（day≤31、month≤12、year≤1）。
    time_range: int = Field(default=7, ge=1, le=366)
    time_range_unit: Literal["day", "month", "year"] = "day"


class CaseCountFilterIn(BaseModel):
    type: str
    values: list[str] = Field(default_factory=list, max_length=500)


class CaseCountIn(BaseModel):
    project_id: str
    xaxis: str = "creator"
    yaxis: list[str] = Field(default_factory=lambda: list(CASE_TYPE_KEYS), max_length=4)
    time_type: Literal["fixedTime", "dynamicTime"] = "dynamicTime"
    # fixedTime 用的毫秒时间戳（[start, end]）；dynamicTime 由 time_filter 算。
    times: list[int] | None = Field(default=None, max_length=2)
    time_filter: TimeFilterIn = Field(default_factory=TimeFilterIn)
    order: Literal["default", "desc", "asc"] = "default"
    filter_type: Literal["And", "Or"] = "And"
    filters: list[CaseCountFilterIn] = Field(default_factory=list, max_length=MAX_MORE_FILTERS)


class CaseCountGroup(BaseModel):
    key: str
    label: str
    # 四类计数：参与的已取数类型是 int（含真实 0）；未取数/口径排除是 None（不是 0）。
    counts: dict[str, int | None] = {}
    total: int | None = None


class CaseCountSeries(BaseModel):
    type: str
    label: str
    values: list[int | None] = []


class ExclusionOut(BaseModel):
    """某类用例未参与本次统计的原因（区分「缺权限」与「口径排除」）。"""

    type: str
    label: str
    reason: str
    perm: str | None = None


class CaseCountOut(BaseModel):
    project_id: str
    xaxis: str
    yaxis: list[str] = []
    categories: list[str] = []
    groups: list[CaseCountGroup] = []
    series: list[CaseCountSeries] = []
    excluded: list[ExclusionOut] = []
    unavailable: list[ExclusionOut] = []
    computed_types: list[str] = []
    total_partial: bool = False
    scanned: int = 0
    window: dict = {}
    note: str = ""
    caliber: list[str] = []


# ── 用例分析（case-analysis，趋势/活动）───────────────────────────────────
class CaseAnalysisIn(BaseModel):
    project_id: str
    create_case: bool = True
    update_case: bool = True
    # 毫秒时间戳 [start, end]；缺省 = 最近 7 天（MS TestAnalysisService:34-36）。
    times: list[int] | None = Field(default=None, max_length=2)
    # 多项目：缺省 = [project_id]；跨项目需要逐个过数据权限门（服务层）。
    projects: list[str] = Field(default_factory=list, max_length=50)
    modules: list[str] = Field(default_factory=list, max_length=200)
    prioritys: list[str] = Field(default_factory=list, max_length=16)
    users: list[str] = Field(default_factory=list, max_length=200)


class CaseAnalysisChild(BaseModel):
    user_id: str
    name: str
    create_count: int = 0
    update_count: int = 0


class CaseAnalysisRow(BaseModel):
    date: str
    create_count: int = 0
    update_count: int = 0
    children: list[CaseAnalysisChild] = []


class CaseAnalysisSeries(BaseModel):
    key: str
    name: str
    kind: Literal["create", "update"]
    user_id: str | None = None
    values: list[int] = []


class CaseAnalysisOut(BaseModel):
    project_id: str
    projects: list[str] = []
    dates: list[str] = []
    rows: list[CaseAnalysisRow] = []
    series: list[CaseAnalysisSeries] = []
    total_create: int = 0
    total_update: int = 0
    window: dict = {}
    note: str = ""
    caliber: list[str] = []


# ── 历史报表（history/report）─────────────────────────────────────────────
REPORT_TYPES: tuple[str, ...] = ("TEST_CASE_COUNT", "TEST_CASE_ANALYSIS")


class StatisticsHistoryListIn(BaseModel):
    project_id: str
    report_type: str | None = None
    name: str | None = None
    tab: Literal["all", "mine"] = "all"


class StatisticsHistoryItem(BaseModel):
    id: str
    project_id: str
    name: str
    report_type: str
    created_by: str | None
    created_at: str | None
    updated_at: str | None
    is_mine: bool = False


class StatisticsHistoryListOut(BaseModel):
    items: list[StatisticsHistoryItem] = []


class StatisticsHistoryIn(BaseModel):
    project_id: str
    name: str | None = Field(default=None, max_length=200)
    report_type: str
    select_option: dict = Field(default_factory=dict)
    data_option: dict = Field(default_factory=dict)


class StatisticsHistoryGetIn(BaseModel):
    project_id: str
    report_id: str


class StatisticsHistoryOut(StatisticsHistoryItem):
    select_option: dict = {}
    data_option: dict = {}
    # 动态时间报表读取时按当前时间重算（MS reportHasUpdated 同义），true 表示本次返回的是重算结果。
    recomputed: bool = False
    note: str = ""


class StatisticsHistoryUpdateIn(BaseModel):
    project_id: str
    report_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    report_type: str | None = None
    select_option: dict | None = None
    data_option: dict | None = None


class StatisticsHistoryDeleteIn(BaseModel):
    project_id: str
    report_id: str
