"""测试管理首页统计 schemas（D388 / MS TrackController 只读投影面，§210.58）。

三条只读 slice 的 out-shape。`state` 复用 analysis/workbench 的 PanelState 形状（一段
取数状态：`ok=false` 时前端画说明条，不画 0）——**不**跨组合层 import 它们的类，各自
包内声明一份，语义逐字同形（composition→composition 允许，但一份本地类让 track 的契约
自包含、可单测）。

诚实条款（§210.58.3 假缺口四条）钉在 out-shape 字段上：
- TrackBugOut 无「每计划 bug 数」列（defect_case_link 无 plan_id，画 0＝伪造数据源）。
- TrackFailedOut 只给「当前失败态」，无 failureTimes 累计列（本仓无该累积列）。
- TrackRelevanceOut.buckets 只装 MS 那 4 显示类；其余 2 类（adb_case/functional_case）
  进 undisplayed 如实回显——它们在本仓 6 类词表**之内**，只是没进那 4 卡，故命名
  undisplayed 而非 out_of_vocab（后者是 analysis 域「词表外实见值」的语义，别混）。
- TrackBugOut.this_week 走项目全域（不带 created_by 过滤），区别于 workbench 的 per-user。
"""
from __future__ import annotations

from pydantic import BaseModel, Field

# out-shape 的 `state` 默认给一份（ok=True）：service 先构造空 out、再按内容位回填降级态。
# 不写默认值则 `TrackBugOut()` 缺命名参数 mypy 报 call-arg（照 analysis CaseTrendOut 的写法）。


def _default_state() -> SectionState:
    return SectionState()

# 本仓权威 subject_type 词表＝testplan/schemas.PLAN_LINK_SUBJECT_TYPES（6 值）的中文显示名。
# 4 显示类进 buckets，2 隐藏类的实见值进 undisplayed。词表值本身不在此重列（见 services）。
SUBJECT_TYPE_LABELS: dict[str, str] = {
    "api_case": "接口用例",
    "scenario": "场景用例",
    "ui_case": "UI 用例",
    "adb_case": "ADB 用例",
    "functional_case": "功能用例",
    "perf_case": "性能用例",
}
# MS 那 4 张卡（本仓 6 类里显出的 4 类）：顺序＝前端 buckets 的出卡序。
TRACK_DISPLAY_TYPES: tuple[str, ...] = ("api_case", "scenario", "perf_case", "ui_case")


class SectionState(BaseModel):
    """一段取数状态（analysis/workbench 的 PanelState 形状，本地一份）：`ok=false` 画说明条。"""

    ok: bool = True
    reason: str | None = None       # 稳定码：no_perm / not_found
    detail: str | None = None       # 人话说明（点名缺哪一位）


class TrackIn(BaseModel):
    project_id: str


# ── slice ① /track/bug（BugStatistics 的诚实投影）─────────────────────
class TrackBugOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    total: int = 0                 # 未回收缺陷总数（recycled=False，项目全域）
    unclosed: int = 0             # 未结：status 不在 DEFECT_END_STATUSES
    by_status: dict[str, int] = Field(default_factory=dict)
    # 词表三档：DEFECT_STATUSES 固定列出 + 词表外实见值另起（同 workbench 缺陷统计轴：词表改过、存量行不改）
    statuses: list[str] = Field(default_factory=list)
    this_week: int = 0            # 近 7 天新建（展示时区含今天，项目全域，**不带** created_by 过滤）
    note: str = "项目全域缺陷计数；不含「每计划 bug」与「累计失败次数」（本仓无此数据源）"


# ── slice ② /track/relevance（四类用例关联计数）─────────────────────────
class TrackRelevanceBucket(BaseModel):
    type: str                     # 本仓 subject_type 值（4 显示类之一）
    label: str
    count: int


class TrackRelevanceOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    buckets: list[TrackRelevanceBucket] = Field(default_factory=list)  # 只 4 显示类（有数的才出卡）
    undisplayed: list[str] = Field(default_factory=list)               # 本仓 6 类里有、但没进那 4 卡的实见值
    note: str = "内部 6 类 subject_type，本视图显 4 类（其余进 undisplayed 如实回显）"


# ── slice ③ /track/failed-cases（ExecutedCaseInfoDTO 形：当前失败态清单）──
class TrackFailedCase(BaseModel):
    id: str                       # 关联行 id（plan_case_link.id，MS caseID 同位，稳定 rowKey）
    subject_type: str
    subject_name: str
    plan_name: str


class TrackFailedOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    total: int = 0                # 当前失败态的关联行总数（不裁；items 才裁到上限）
    items: list[TrackFailedCase] = Field(default_factory=list)
    note: str = "「当前失败态」非累计：接口/场景/UI/ADB 走 run_record(FAILING)，性能走 perf_run(PERF_FAILING)，功能走人工 result=fail"
