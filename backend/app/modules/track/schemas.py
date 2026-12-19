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

from typing import Literal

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
    "ui_scenario": "UI 场景",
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


class TrackReviewListIn(TrackIn):
    scope: Literal["reviewer", "creator"] = "reviewer"
    current: int = Field(default=1, ge=1)
    size: int = Field(default=10, ge=1, le=100)


# ── slice ① /track/bug（BugStatistics 的诚实投影）─────────────────────
class TrackBugOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    total: int = 0                 # 未回收缺陷总数（recycled=False，项目全域）
    unclosed: int = 0             # 未结：status 不在 DEFECT_END_STATUSES
    residual_rate: float | None = None  # 遗留率＝unclosed/total（MS 测试计划遗留缺陷统计的率维度）；分母 0 → None（无率可画，非 0%）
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


# ═══ G13 扩展 slice（④–⑧，2026-12-08 派工 1.3）：老三条的字段集被 test_d388 钉死，═══
# ═══ 新面板各起新 out-shape，绝不动 TrackBugOut / TrackFailedOut 的字段集合。     ═══

# ── ④ /track/priority（功能用例按等级计数）──────────────────────────────
class TrackPriorityBucket(BaseModel):
    level: str                    # 本仓 functional.models.PRIORITIES 词表值（P0–P3）
    count: int


class TrackPriorityOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    buckets: list[TrackPriorityBucket] = Field(default_factory=list)  # 词表 4 档恒出
    out_of_vocab: list[str] = Field(default_factory=list)  # 词表外实见值（存量行不改，另起如实回显）
    total: int = 0
    note: str = "分母＝未回收功能用例数；本仓等级词表是 P0–P3 四档（MS 首页为 P0/P1/P2 三档，本页按本仓词表如实四档）"


# ── ⑤ /track/coverage（自动化覆盖率）────────────────────────────────────
class TrackCoverageOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    case_total: int = 0           # 分母：未回收功能用例数
    covered: int = 0              # 分子：其中挂有自动化关联（functional_case_automation_link）的用例数
    rate: float | None = None     # 分母 0 ⇒ None（前端画「—」，不拿 0% 冒充）
    note: str = "覆盖率＝挂有自动化关联的未回收功能用例数 ÷ 未回收功能用例数；分母 0 时无率（非 0%）"


# ── ⑥ /track/owner（功能用例责任人分布）─────────────────────────────────
class TrackOwnerItem(BaseModel):
    user_id: str | None = None    # None＝没定责（真实状态，不是脏数据）
    name: str = ""                # 批量补一次的名字；查不到 user 也保留 id 段
    count: int


class TrackOwnerOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    items: list[TrackOwnerItem] = Field(default_factory=list)  # 按用例数降序，裁到 TOP 上限
    total: int = 0                # 未回收功能用例总数（items 是它的分布，不是它的全集）
    other_count: int = 0          # TOP 上限之外的长尾合计（不静默丢数）
    note: str = "未回收功能用例按 owner_id 分布（TOP 上限外的长尾进 other_count）；空 owner＝未定责"


# ── ⑦ /track/review-rate（用例评审率）───────────────────────────────────
class TrackReviewRateOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    total: int = 0                # 分母：进入评审的用例行（case_review_case）总数
    reviewed: int = 0             # 分子：结论终态（pass/fail）的行
    pending: int = 0              # 仍 pending 的行
    rate: float | None = None     # 分母 0 ⇒ None（前端画「—」）
    note: str = "评审率＝结论为终态（通过/不通过）的评审用例行 ÷ 进入评审的评审用例行；分母是「进入评审的行」，不是功能用例全集；分母 0 时无率（非 0%）"


# ── ⑧ /track/my-review（待我评审，per-user）─────────────────────────────
class TrackMyReviewOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    review_count: int = 0         # 我名下仍有 pending 待办的评审个数
    case_count: int = 0           # 其中指派给我、仍 pending 的用例行数
    note: str = "per-user 口径：我是评审人且该行结论仍为待评审（复用 review 域 my_todo_review_ids 同一谓词）"


# ── ⑨ /track/pass-rate（计划通过率：最近一次报告快照）───────────────────
class TrackPassRateOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    plan_total: int = 0           # 本项目计划数（含无报告的）
    plan_with_report: int = 0     # 其中生成过至少一份报告的（＝进分母的计划数）
    total: int = 0                # 分母：各计划「最近一次报告快照」total 之和
    passed: int = 0               # 分子：同口径 passed 之和
    failed: int = 0               # 同口径 failed 之和（如实多给一列，不算率）
    rate: float | None = None     # 分母 0 ⇒ None（前端画「—」）
    note: str = "通过率＝有报告的计划「最近一次报告快照」的 passed 之和 ÷ total 之和；快照口径（生成后不重算），没生成报告的计划不进分母（不算 0）；分母 0 时无率（非 0%）"


# ── ⑩ /track/failed-top（失败执行次数 TOP）─────────────────────────────
class TrackFailedTopItem(BaseModel):
    subject_type: str
    subject_id: str
    subject_name: str
    fail_count: int               # 失败执行次数（历史累计、不含 debug）


class TrackFailedTopOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    items: list[TrackFailedTopItem] = Field(default_factory=list)  # 按 fail_count 降序，裁到 TOP 上限
    exec_total: int = 0           # 全部失败执行次数合计（items 只是 TOP，不是全集）
    subject_total: int = 0        # 有失败执行记录的对象数
    note: str = "失败执行次数（历史累计、不含 debug）：自动/场景/UI/ADB 聚合 run_record(FAILING)，性能聚合 perf_run(PERF_FAILING)。本仓无 failureTimes 累积列，此数是查询时聚合，不是存量列"


# ── ⑪ /track/schedules（启用中定时任务 + 最近回执）──────────────────────
class TrackScheduleItem(BaseModel):
    id: str
    name: str
    subject_type: str
    subject_id: str = ""
    cron: str
    last_fired_at: str | None = None   # 最近回执 fired_at（ISO）；从没触发过＝None
    last_ok: bool | None = None        # 回执 ok；None＝从没触发过或回执无该键（不是「失败」）
    consecutive_failures: int = 0      # 连续失败计数（告警阈值之账，schedule 域原值）


class TrackSchedulesOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    items: list[TrackScheduleItem] = Field(default_factory=list)  # 启用中任务，按最近更新降序，裁到 TOP 上限
    enabled_total: int = 0        # 启用中任务全量数（items 是它的 TOP 段）
    note: str = "本仓定时触发为同步落回执，没有「运行中」瞬时态——此清单是启用中任务 + 最近一次触发回执（None＝从没触发过，不代表失败）"


# ── ⑫ /track/case-maintenance（用例维护趋势：近 7 天新建/更新按上海日历日分桶）──
class TrackCaseTrendBucket(BaseModel):
    date: str                      # 上海日历日 YYYY-MM-DD
    created: int = 0               # 当天新建的未回收功能用例数
    updated: int = 0               # 当天 updated_at 落在窗口内的未回收功能用例数（可能含当天新建）


class TrackCaseMaintenanceOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    days: int = 7
    items: list[TrackCaseTrendBucket] = Field(default_factory=list)
    total_created: int = 0
    total_updated: int = 0
    note: str = ("未回收功能用例按上海日历日分桶：新建取 created_at、更新取 updated_at（同一天可能既新建又被更新，"
                 "两列各自计数、不互斥）；窗口默认近 7 天（shared.daywindow.DEFAULT_WINDOW_DAYS）")


# ── ⑬ /track/review-list（我评审的 / 我创建的 评审表）────────────────────
class TrackReviewItem(BaseModel):
    id: str
    num: int
    name: str
    status: str                    # not_started / in_review / completed（读时聚合口径）
    stage: str = "prepare"         # 生命周期阶段（REVIEW_STAGES）
    creator_name: str = ""
    reviewer_names: list[str] = Field(default_factory=list)
    case_count: int = 0
    pass_count: int = 0
    fail_count: int = 0
    pending_count: int = 0
    other_count: int = 0           # 词表外结论值，如实计数不并入三档
    created_at: str | None = None
    end_at: str | None = None


class TrackReviewListOut(BaseModel):
    state: SectionState = Field(default_factory=_default_state)
    scope: str = "reviewer"
    items: list[TrackReviewItem] = Field(default_factory=list)
    total: int = 0
    note: str = ("scope=reviewer 我是评审人（case_review_reviewer）的评审；scope=creator 我创建的评审；"
                 "status 读时聚合（started + 结论终态），与评审域 review_list 同口径")
