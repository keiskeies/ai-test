"""UI 测试报告读面（G06 / 计划 §6.3）的入参/出参模型。

与 ui_test/schemas.py 分文件的理由同 execution 那边「报告读面与运行面分文件」：
读者口径不同（报告看结论，运行面看过程），字段各自演进不互相牵制。

自包含口径（§14）：所有出参字段都取自 run_record / run_step_result / run_artifact
的执行时快照——subject_name / env_name / steps / artifacts 在用例与元素被彻底删除后
依然完整可读，不 join 任何 UI 领域表。
"""
from __future__ import annotations

from typing import Any

from pydantic import BaseModel, Field

from app.modules.execution.services import RUN_STATUS_PATTERN

# 触发方式词表（R46）：与 execution 的 RunListIn/ReportListIn 同一张——词表漂移的
# 教训（runVocab 注释：老 TRIGGERS 里的 `case` 后端根本不收）不允许在这里复发，
# 所以直接引用 execution 的常量而不是再抄一遍字面量（ui_test → execution 正向依赖
# 是契约 1 允许的既有路线，debug_services.py 同例）。
TRIGGER_PATTERN = "^(debug|manual|schedule|agent|webhook)$"
# 报告总结长度上限：60000 字符，逐字对齐 MeterSphere 的 report_summary_length_tips
# （"报告总结不能超过60000个字符"）；超了 422，不静默截断。
REPORT_SUMMARY_MAX = 60_000
# 批量隐藏一次最多处理的报告数：与批量动作的 500 上限（case_services.MAX_SELECT_ALL）同尺，
# 防调用方塞超长 body；超过 422 而不是静默截断。
MAX_BATCH_REPORT_IDS = 500
# 对象类型筛选词表（0138）：UI 报告页同时收 ui_case 与 ui_scenario 两种 UI 资产，
# 列表按 subject_type 精确筛；词表外 422，不静默忽略（与 status/trigger 同尺）。
UI_REPORT_SUBJECT_PATTERN = "^(ui_case|ui_scenario)$"


class UiReportListIn(BaseModel):
    project_id: str
    # 结果/触发筛选词表与执行域同一张（R46/T9）；非法值 422，不静默忽略。
    status: str | None = Field(default=None, pattern=RUN_STATUS_PATTERN)
    trigger: str | None = Field(default=None, pattern=TRIGGER_PATTERN)
    # 0138：按对象类型筛（用例 / 场景）；None = 两类都看（存量行为）。
    subject_type: str | None = Field(default=None, pattern=UI_REPORT_SUBJECT_PATTERN)
    # 时间窗口径与报告中心逐字同尺（R70/D177）：窗口与排序共用
    # COALESCE(started_at, created_at)，ISO 闭区间；naive 输入按 UTC 解读（R62）。
    since: str | None = None
    until: str | None = None
    # 关键词打 subject_name 快照列（用例删了报告名还在），不 join ui_case。
    keyword: str | None = None
    # 调试开关（Review Focus 11）：默认过滤 trigger=debug——报告是结论，调试去运行记录页。
    include_debug: bool = False
    # 分页两制互斥（D47-b）：cursor 与 current 同时到场 400（判据在 handler）。
    cursor: str | None = None
    current: int | None = None
    size: int = Field(default=20, ge=1, le=200)


class UiReportItemOut(BaseModel):
    id: str
    subject_id: str
    subject_name: str
    # P1-5 裁定 A：重命名后的报告名（run_record.title）。null = 从未重命名，前端回落
    # subject_name 快照（§14 自包含）。hidden 不进列表出参——列表已过滤 hidden=0。
    title: str | None = None
    trigger: str
    env_name: str | None = None
    created_by_name: str | None = None
    status: str
    # 2026-12：报告页同时收 ui_case 与 ui_scenario 两种 UI 资产（subject_type 决定对象链接
    # 去哪一页）；缺省 ui_case 兼容旧响应形状。
    subject_type: str = "ui_case"
    stats: dict | None = None
    pass_rate: float | None = None  # pass/(total−skip)；分母 ≤0 或缺 stats → None（画「-」）
    elapsed_ms: int | None = None   # 老数据缺耗时就是 None，不伪造 0（D10）
    started_at: str | None = None
    # D834：列表原样透传 run_record 的创建时刻与结束时刻（与报告中心 D813 同尺）。
    # created_at 是行落库时间（排队/入队时刻），与 started_at（真正开跑）不是同一格；
    # finished_at 对 queued/running 行是 null，前端如实画「—」，不拿 elapsed 现算。
    created_at: str | None = None
    finished_at: str | None = None


class UiReportGetIn(BaseModel):
    project_id: str
    run_id: str


class UiReportStepOut(BaseModel):
    """一条命令一行（R102）：step_key=命令 id、kind=命令 type。

    message/assertions 取自 detail 快照；老行缺 detail 时两字段都是 None——
    「没记」与「记了但为空」不混写（assertions=[] 是真·零断言，None 是没存）。
    """

    step_key: str
    kind: str
    status: str
    elapsed_ms: int | None = None
    message: str | None = None
    assertions: Any = None
    # 2026-12 报告闭环：步骤级动作参数快照（命令原始 JSON，自包含快照）+ 日志行。
    # 老行 detail 没存这两个键 → None（「没记」与「记了但为空」不混写，同 message/assertions）。
    command: Any = None
    logs: Any = None


class UiReportArtifactOut(BaseModel):
    """制品引用（截图/DOM/DOWNLOAD）：ref 是 artifacts 根下相对路径。

    下载走已有统一端点 GET /api/v1/artifacts/{run_id}/{name}?project_id=
    （execution/artifacts.py::artifact_download，perm api:run:read），本读面只给引用。
    """

    step_key: str | None = None
    kind: str
    ref: str
    bytes: int | None = None
    created_at: str | None = None


class UiReportGetOut(BaseModel):
    id: str
    subject_id: str
    subject_name: str
    # P1-5 裁定 A：重命名后的报告名（run_record.title）。null = 从未重命名，回落 subject_name。
    title: str | None = None
    trigger: str
    subject_type: str = "ui_case"
    env_id: str | None = None
    env_name: str | None = None
    created_by_name: str | None = None
    status: str
    error: str | None = None
    # D422：与 error 同刻写入的归因列；None = 未判定（存量行），前端如实显示「未分类」。
    failure_kind: str | None = None
    started_at: str | None = None
    finished_at: str | None = None
    elapsed_ms: int | None = None
    stats: dict | None = None
    pass_rate: float | None = None
    summary_graph: dict | None = None  # 快照自包含（§14）
    # 2026-12 报告总结（ui_report_meta，迁移 0128）：null = 没写过总结（旧报告不占行）。
    summary: str | None = None
    steps: list[UiReportStepOut] = Field(default_factory=list)
    artifacts: list[UiReportArtifactOut] = Field(default_factory=list)


class UiReportSummaryIn(BaseModel):
    project_id: str
    run_id: str
    summary: str | None = Field(default=None, max_length=REPORT_SUMMARY_MAX)


class UiReportSummaryOut(BaseModel):
    ok: bool = True
    run_id: str
    summary: str | None = None


class UiReportBatchHideIn(BaseModel):
    project_id: str
    run_ids: list[str] = Field(default_factory=list, max_length=MAX_BATCH_REPORT_IDS)


class UiReportBatchHideOut(BaseModel):
    ok: bool = True
    hidden: int = 0
