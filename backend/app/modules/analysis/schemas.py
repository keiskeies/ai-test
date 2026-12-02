"""分析域 schemas（D343 / 审计 A2）。

四条只读端点 + 存档 CRUD。所有端点都带 project_id（数据权限门 ensure_project_access
+ 内容权限位）；读端点进门位 `analysis:read`，内容位逐段复用 functional:read /
testplan:read（缺内容位该段 ok=false 点名，不拖垮整页——workbench 面板同形）。
"""
from __future__ import annotations

from pydantic import BaseModel, Field


class PanelState(BaseModel):
    """一段取数状态（复用 workbench 面板形状）：`ok=false` 时前端画说明条，不画 0。"""

    ok: bool = True
    reason: str | None = None      # 稳定码：no_perm / not_found
    detail: str | None = None     # 人话说明（点名缺哪一位）


# ── ① /analysis/case-trend ──────────────────────────────────────────────
class CaseTrendIn(BaseModel):
    project_id: str
    days: int = Field(default=30, ge=1, le=365)


class CaseTrendPoint(BaseModel):
    """逐日一行。`created`＝当天新建（事件时间＝created_at，MS ADD 序列同义）。
    `changed`＝**当天最后改动过的用例数**（updated_at 是行变更时间，口径＝MS 的
    `create_time != update_time` 判「动过」）——**不是改动次数**，图上必须标这句。"""
    date: str
    created: int
    changed: int


class CaseTrendOut(BaseModel):
    project_id: str
    days: int
    since: str | None
    until: str | None
    points: list[CaseTrendPoint] = []
    total_created: int = 0
    total_changed: int = 0
    note: str = "「变更」按最后改动时间计，非改动次数"


# ── ② /analysis/case-count ──────────────────────────────────────────────
# 维度交叉表（不假装是趋势）：按某维分组计数。dim 是封闭枚举，前端逐格点选。
# 三个维度都是 functional_case 的真实列（module_id / priority / case_status）——
# 不列第四维：造一个没有对应列的维度等于画一张算不出的表（§139.3 的可算性分档红线）。
CASE_COUNT_DIMS: tuple[str, ...] = ("module", "priority", "case_status")


class CaseCountIn(BaseModel):
    project_id: str
    dim: str = Field(default="module", pattern=r"^(module|priority|case_status)$")


class CaseCountBucket(BaseModel):
    key: str              # 维度值；NULL 归 "未分类"（module）/「未设置」（其余），不合成 0
    label: str            # 显示名（module 查模块树名，其余原值）
    count: int


class CaseCountOut(BaseModel):
    project_id: str
    dim: str
    total: int
    buckets: list[CaseCountBucket] = []
    # 维度词表外的实见值另起（同 workbench 缺陷统计轴：词表改过、存量行不改）
    out_of_vocab: list[str] = []


# ── ③ /analysis/plan-trend ─────────────────────────────────────────────
class PlanTrendIn(BaseModel):
    project_id: str
    limit: int = Field(default=20, ge=1, le=200)   # 最近 N 份计划报告（按生成时间倒序）


class PlanTrendPoint(BaseModel):
    report_id: str
    plan_id: str
    name: str                       # 报告名（生成时刻的计划名快照）
    generated_at: str | None        # 报告创建时刻（ISO UTC，展示换算交 shared/timefmt）
    pass_rate: float | None         # passed/total（与 testplan._rates 逐字同：分母恒为 total，
                                     # 未执行/执行中/取消都拉低通过率；total==0→None 画「—」不画 0%）
    total: int
    passed: int
    failed: int
    not_executed: int


class PlanTrendOut(BaseModel):
    project_id: str
    limit: int
    points: list[PlanTrendPoint] = []
    is_extension: bool = True       # 「我方扩展」：MS 没有这条，靠 plan_functional_exec_history/plan_report 有
    note: str = "计划通过率跨计划序列（我方扩展，非 MS 复刻项）"


# ── ④ /analysis/saved-reports ──────────────────────────────────────────
class AnalysisReportIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    select_option: dict = Field(default_factory=dict)
    display_option: dict = Field(default_factory=dict)


class AnalysisReportListIn(BaseModel):
    project_id: str


class AnalysisReportItem(BaseModel):
    id: str
    name: str
    select_option: dict
    display_option: dict
    created_by: str | None
    created_at: str | None
    updated_at: str | None


class AnalysisReportListOut(BaseModel):
    items: list[AnalysisReportItem] = []


class AnalysisReportDeleteIn(BaseModel):
    project_id: str
    report_id: str
