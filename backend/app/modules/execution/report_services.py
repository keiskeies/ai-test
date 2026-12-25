"""报告中心查询面（§6.6 / §11.4.15 / §11.4.16）：列表、详情、单步明细。

与运行记录页（services.py 的 run_record_list / run_get）分文件的理由不是「功能不同」，
而是读面口径不同：运行记录页看过程（含 trigger=debug），报告中心看结论（默认过滤
debug，Review Focus 11）。合在一个文件里会一路涨过计划的 400 行判据。

自包含纪律（§14 / Review Focus 10）：本文件只读 run_record / run_step_result /
run_archive / run_artifact / run_step_known_issue，**不 join 也不 import 任何领域模块**
（契约 4）。subject_name / summary_graph / detail / vars_snapshot 都是执行时落库的快照，
场景与用例被彻底删除后报告页依然完整可读；created_by_name 与标记人姓名走
timefmt.APP_USER 表名 join。
"""
from __future__ import annotations

import json
from datetime import UTC, datetime

from pydantic import BaseModel, Field
from sqlalchemy import String, cast, func, select

from app.core.errors import ApiError, Page, paginate_desc, paginate_page
from app.core.service import ServiceResult, ensure_project_access, service
from app.modules.execution.models import (
    RunArchive,
    RunArtifact,
    RunRecord,
    RunStepKnownIssue,
    RunStepResult,
)
from app.modules.execution.services import RUN_STATUS_PATTERN, SUBJECT_TYPE_PATTERN, settle_dead_run
from app.modules.execution.timefmt import APP_USER, iso_dt
from app.shared.filter_registry import FieldDecl, ListViewFilter, register

# D215：报告中心的可筛面（D47-a 三件套铺到报告页）。字段全是 run_record 上真实存在的
# 业务列；project_id / include_debug / since / until / cursor / current / size 仍是顶层
# 参数——前三个管越权与视图口径，后四个是取数机制，进了 filter 就是让两套开关抢同一个名字。
# env_name 是执行时快照（RunRecord.env_name），与 env_id 并列给出：按 id 精确筛，按名字
# 做人话核对，两者不互相替代（快照名可能与人话环境列表不同步，但报告本就该如实回放当时）。
REPORT_LIST_FILTER = ListViewFilter(
    view_type="report",
    label="报告中心",
    fields={
        "subject_name": FieldDecl(RunRecord.subject_name, "text", "对象名称", nullable=False),
        "subject_type": FieldDecl(RunRecord.subject_type, "enum", "对象类型", nullable=False),
        "trigger": FieldDecl(RunRecord.trigger, "enum", "触发方式", nullable=False),
        "status": FieldDecl(RunRecord.status, "enum", "执行结果", nullable=False),
        "env_id": FieldDecl(RunRecord.env_id, "id", "环境"),
        "env_name": FieldDecl(RunRecord.env_name, "text", "环境名称"),
        "created_by": FieldDecl(RunRecord.created_by, "id", "执行人"),
        "status_code": FieldDecl(RunRecord.status_code, "number", "响应码"),
        "elapsed_ms": FieldDecl(RunRecord.elapsed_ms, "number", "耗时(ms)"),
        "started_at": FieldDecl(RunRecord.started_at, "time", "开始时间"),
        "finished_at": FieldDecl(RunRecord.finished_at, "time", "结束时间"),
        "created_at": FieldDecl(RunRecord.created_at, "time", "创建时间", nullable=False),
        "updated_at": FieldDecl(RunRecord.updated_at, "time", "更新时间", nullable=False),
    },
)
register(REPORT_LIST_FILTER)


# 报告列表页字段（1A run_record_list 是"运行记录页"，这里多统计口径与调试开关）
REPORT_TYPES = {
    "scenario": "场景测试报告",
    "api_case": "接口用例报告",
    "api_definition": "接口调试报告",
    "inline": "接口调试报告",
    "ui_case": "UI 测试报告",
    "adb_case": "ADB 测试报告",
    "functional_case": "功能用例报告",
    "perf_case": "性能测试报告",
}


def report_type(subject_type: str) -> str:
    """D295：报告类型（MS 报告列表列）。从执行对象类型派生，不新增冗余列。"""
    return REPORT_TYPES.get(subject_type, subject_type)


class ReportListIn(BaseModel):
    project_id: str
    # D295：MS 报告中心的「场景 / 用例」分栏。all=不过滤；scene=只场景；case=非场景。
    report_group: str | None = Field(default=None, pattern="^(all|scene|case)$")
    subject_id: str | None = None
    # 触发方式（§11.4.15 第二筛选）——词表与 RunListIn 同一张（R46）
    trigger: str | None = Field(default=None, pattern="^(debug|manual|schedule|agent|webhook)$")
    # T9：词表与 RunListIn 同一张（queued/running/cancelled 库里真会写，报告中心也要筛得出）
    status: str | None = Field(default=None, pattern=RUN_STATUS_PATTERN)
    # 1C T11（R112）：对象类型筛选，词表与 RunListIn 同一张；缺这个条件 UI 运行
    # 会出现在报告列表里却筛不出来。非法值 422，不静默忽略。
    subject_type: str | None = Field(default=None, pattern=SUBJECT_TYPE_PATTERN)
    env_id: str | None = None
    created_by: str | None = None
    since: str | None = None   # COALESCE(started_at, created_at) >= since（ISO，闭区间，§11.4.15 时间筛选）
    until: str | None = None   # COALESCE(started_at, created_at) <= until
    # 调试开关：默认过滤 trigger=debug（Review Focus 11——报告是结论，调试过程去运行记录页看）
    include_debug: bool = False
    # D215：高级搜索条件（JSON 串，形状与 shared/filters.py 一致）。与上面各顶层筛选
    # 并行 AND；空串=没筛选，坏条件 400 且带本页可筛清单。
    filter: str | None = None
    cursor: str | None = None
    # current（D47-b）：页码分页入口，MS 页脚的 {current, pageSize, total} 口径。
    # 与 cursor 是互斥而非优先级：键集只能往前走，「跳到第 5 页」没有上一批末位可续，
    # 只能另开一制；两者同时到场必须先 400（判据在 handler），静默择一 = 把调用方的
    # bug 藏进另一套「我在哪」的真相里。
    current: int | None = None
    size: int = Field(default=20, ge=1, le=200)


class ReportListItemOut(BaseModel):
    id: str
    subject_name: str
    # W1（迁移 0113）：报告中心「重命名」的展示名。空 = 回落 subject_name 快照名
    # （前端 name: r.title ?? r.subject_name），不编造。run_record 本体不可变，
    # title 是叠在上面的展示层。
    title: str | None = None
    subject_type: str
    # D295：MS「报告类型」列（从 subject_type 派生，无冗余列）。
    report_type: str = ""
    trigger: str
    env_name: str | None = None
    created_by_name: str | None = None
    status: str
    stats: dict | None = None
    pass_rate: float | None = None  # pass/(total-skip)；分母为 0 时 None（前端画「-」）
    elapsed_ms: int | None = None
    started_at: str | None = None
    # D813：MS 接口报告列表列头有「创建人 / 创建时间 / 结束时间」。列表此前只发 started_at，
    # 前端拿它顶「创建时间」是给开始时间贴错标签。这两根字段 run_record 本来就有
    # （TimestampMixin.created_at、RunRecord.finished_at），这里只是把出参补上，无迁移。
    # iso_dt 原样透传 None（未结束的运行没有 finished_at，前端画「—」不编时刻）。
    created_at: str | None = None
    finished_at: str | None = None


class ReportGetIn(BaseModel):
    project_id: str
    run_id: str


class ReportUpdateIn(BaseModel):
    """报告中心「重命名 / 删除=隐藏」的写面（W1，迁移 0113，设计 §29/§38 P1）。

    裁定 D：rename = 只加 title（run_record 本体不可变）；delete = 从报告列表隐藏的
    投影（hidden=1），**run_record 永不物理删**——没有 DELETE 端点，「删除」就是
    PATCH hidden=1。两个动作合一在一条 PATCH：body 里给哪个改哪个，都不给 = 422
    （避免「点了个寂寞」还被当成功）。
    """
    project_id: str
    run_id: str
    # title：空串 = 清空（回落快照名）；None = 本次不改。>200 字 422（与 plan-reports
    # 改名同尺，test_d210 钉过这个形状）。
    title: str | None = Field(default=None, max_length=200)
    # hidden：0=可见，1=隐藏。None = 本次不改。
    hidden: int | None = Field(default=None, ge=0, le=1)


class ReportUpdateOut(BaseModel):
    id: str
    title: str | None = None
    hidden: int


class ReportBatchHideIn(BaseModel):
    """0133：批量「从报告列表移除」（隐藏投影，不是物理删除）。

    与 report_update.hidden=1 同一语义、同一权限位：run_record 本体不可变、永不物理删，
    只是从报告列表（report_list 默认 hidden==0）消失。ids 上限 500 与仓内批量口径同尺。
    """

    project_id: str
    run_ids: list[str] = Field(min_length=1, max_length=500)


class ReportBatchHideOut(BaseModel):
    ok: bool = True
    updated: int = 0


class ReportStepSummary(BaseModel):
    step_key: str
    kind: str
    status: str
    parent_step_key: str | None = None
    subject_name: str | None = None
    elapsed_ms: int | None = None
    attempts: int = 1
    row_no: int = 0
    pass_rows: int | None = None  # 数据集步：通过行数（节点展示 3/10 用，§8.6）
    total_rows: int | None = None  # 数据集步：总行数
    # 0140（MS 报告导出模板逐步骤明细字段）：全部可选、存量数据/归档报告/非 HTTP 阶为空。
    # 值从 `run_step_result.detail` 现算/现取，**没采集的字段留空（None）**——导出里画「—」，
    # 不拿空对象/0 冒充「有大小/零断言」。
    request_method: str | None = None
    request_url: str | None = None
    request_summary: str | None = None
    request_size: int | None = None
    response_status: int | None = None
    response_size: int | None = None
    assertions_total: int | None = None
    assertions_passed: int | None = None


# 0140：导出/步骤摘要里的请求摘要上限（字符）。依据：MS 报告导出模板的请求列是一行
# 摘要而非完整报文；超过 300 字符的多为超长查询串，会把 HTML 表格撑到不可读。截断加
# 「…」，完整报文仍在报告步骤详情/制品里，不丢原文。
_SUMMARY_MAX = 300


def _step_summary_fields(detail: dict | None) -> dict:
    """从步骤 detail 提取导出摘要字段（纯函数，report_get 与单测共用同一口径）。

    detail 是执行时落库的形状 `{request, response, assertions, logs, ...}`（见
    scenario/engine/handlers._detail）。旧报告/归档报告 detail 缺失或形状不全时逐字段
    返回 None，绝不补默认值（「没采集」与「采到 0」是两件事）。
    """
    d = detail if isinstance(detail, dict) else {}
    req = d.get("request") if isinstance(d.get("request"), dict) else None
    resp = d.get("response") if isinstance(d.get("response"), dict) else None
    method = req.get("method") if isinstance(req, dict) and isinstance(req.get("method"), str) else None
    url = req.get("url") if isinstance(req, dict) and isinstance(req.get("url"), str) else None
    summary: str | None = None
    if method and url:
        summary = method + " " + url
    elif url:
        summary = url
    elif method:
        summary = method
    if summary is not None and len(summary) > _SUMMARY_MAX:
        summary = summary[:_SUMMARY_MAX] + "…"
    # 请求大小只在真实 HTTP 请求快照上算（与 api_test/services.py:1868 同一条公式）；
    # UI/ADB 步骤的 request 是元数据占位（case_id/commands 数），拿它算「请求大小」是假读数。
    request_size: int | None = None
    if isinstance(req, dict) and any(k in req for k in ("method", "url", "headers", "params", "body")):
        try:
            request_size = len(json.dumps(req, ensure_ascii=False, default=str).encode("utf-8"))
        except (TypeError, ValueError):
            request_size = None
    status_raw = resp.get("status") if isinstance(resp, dict) else None
    if not isinstance(status_raw, int) or isinstance(status_raw, bool):
        status_raw = resp.get("status_code") if isinstance(resp, dict) else None
    response_status = status_raw if (isinstance(status_raw, int)
                                     and not isinstance(status_raw, bool)) else None
    size_raw = resp.get("body_size") if isinstance(resp, dict) else None
    response_size = size_raw if (isinstance(size_raw, int) and not isinstance(size_raw, bool)
                                 and size_raw >= 0) else None
    assertion_rows = d.get("assertions")
    assertions_total: int | None = None
    assertions_passed: int | None = None
    if isinstance(assertion_rows, list):
        evaluated = [r for r in assertion_rows if isinstance(r, dict) and "passed" in r]
        assertions_total = len(evaluated)
        assertions_passed = sum(1 for r in evaluated if bool(r.get("passed")))
    return {
        "request_method": method, "request_url": url, "request_summary": summary,
        "request_size": request_size, "response_status": response_status,
        "response_size": response_size, "assertions_total": assertions_total,
        "assertions_passed": assertions_passed,
    }


class StepKnownIssueOut(BaseModel):
    """一条步骤级「已知问题」标记（S-1 / D682 ⑤）。

    **为什么平铺在载荷里、不折进 `steps`**：`steps` 是按节点折叠的（§8.6：row_no>0 的展开行
    只贡献 pass_rows/total_rows，节点自己那一行的 row_no 被写成 0）。把逐行事实塞进逐节点的
    结构里就是形状撒谎（口径纪律），而且折叠之后 row_no 恒 0，「这一节点的第三行被标了」
    这种状态根本没地方说。平铺之后 join 键与写腿入参逐字同一把 (step_key, row_no)。
    `marked_by` 必填而 `marked_by_name` 可空：前者是库里的 NOT NULL 列，后者只在
    那个人已被删时取不到名字 —— 那时界面说「不知道谁标的」，比顶上一串 uuid 诚实。
    """

    step_key: str
    row_no: int
    note: str | None = None
    marked_by: str
    marked_by_name: str | None = None
    marked_at: str | None = None


class ReportConsoleLine(BaseModel):
    """P1-12：报告 console 聚合的一条步骤日志（MS ApiReportDetail 的 console Tab）。

    形状 = 一步的日志块（不是一行一模型）：日志按步骤分组，前端按步骤名展开/过滤。
    `offloaded=True` 时正文已外置成制品，这里只带 head 开头 + ref/bytes 让人知道被截了；
    绝不把 head 冒充完整日志。
    """

    step_key: str
    row_no: int = 0
    subject_name: str | None = None
    lines: list[str] = Field(default_factory=list)
    offloaded: bool = False
    ref: str | None = None
    bytes: int | None = None


def _console_lines(rows: list[RunStepResult]) -> list[ReportConsoleLine]:
    """从热表步骤明细里抽 logs（detail 已在 report_get 里整行读回，零额外查询）。

    日志有三种存量形态：list[str]、str、外置替身 dict {_ref, truncated, bytes, head}。
    空/缺失一律跳过（不为没日志的步骤造空块）；外置替身只带 head 并标 offloaded。
    """
    out: list[ReportConsoleLine] = []
    for sr in rows:
        d = sr.detail if isinstance(sr.detail, dict) else None
        if not d:
            continue
        logs = d.get("logs")
        if logs is None or logs == [] or logs == "":
            continue
        if isinstance(logs, dict) and logs.get("truncated") is True:
            head = str(logs.get("head") or "")
            out.append(ReportConsoleLine(
                step_key=sr.step_key, row_no=sr.row_no, subject_name=sr.subject_name,
                lines=head.splitlines(), offloaded=True,
                ref=str(logs.get("_ref")) if logs.get("_ref") is not None else None,
                bytes=int(logs["bytes"]) if isinstance(logs.get("bytes"), int) else None,
            ))
        elif isinstance(logs, list):
            lines = [str(x) for x in logs]
            if lines:
                out.append(ReportConsoleLine(
                    step_key=sr.step_key, row_no=sr.row_no,
                    subject_name=sr.subject_name, lines=lines))
        elif isinstance(logs, str):
            lines = logs.splitlines()
            if lines:
                out.append(ReportConsoleLine(
                    step_key=sr.step_key, row_no=sr.row_no,
                    subject_name=sr.subject_name, lines=lines))
    return out


class ReportGetOut(BaseModel):
    id: str
    subject_name: str
    # W1（迁移 0113）：重命名展示名，空 = 回落 subject_name 快照名（前端 ?? 回落）。
    title: str | None = None
    subject_type: str
    # L-1：报告详情要把「执行对象」这一格链回用例/场景详情，而 href 只能由 id 拼出
    # （web/src/shared/subjectRoute.ts）。此前详情只发 name，前端唯一的退路是拿名字去
    # 列表里搜 —— 名字不唯一，那是「大概能找到」冒充「就是这一条」。列表端点**没有**
    # 跟着加这一格：报告中心行首链接的去处是报告本身（pages/reports.tsx:376 的
    # reports-row-link，pages/reports.filters.test.tsx:560 逐字钉住，且这一去处与
    # MeterSphere 报告中心一致），在同一个单元格里再塞一条去用例的链接只会让两枚链接
    # 抢一个词。列表不动，响应逐字节不变。
    # RunRecord.subject_id 是 NOT NULL + index（execution/models.py:21），r 本来就在手上。
    # 必填、不给默认值：这列不可能为空，给个 "" 就是把「忘了接线」预先批准成合法状态。
    subject_id: str
    report_type: str = ""
    trigger: str
    env_id: str | None = None
    env_name: str | None = None
    created_by_name: str | None = None
    # P1⑨：报告露出「本次运行用的资源池」——③ 落进 request_snapshot 的 id+名（不加列）。
    resource_pool_id: str | None = None
    resource_pool_name: str | None = None
    status: str
    error: str | None = None
    # D422：与 error 同刻写入的归因列（shared/failure_kind.py 词表）。报告页的
    # 「失败类型」胶囊与 Pilot 归因段都读这一列——列表端点已带（RunOut），详情缺
    # 就是同一字段两套口径；None = 未判定（存量行），前端如实显示「未分类」。
    failure_kind: str | None = None
    started_at: str | None = None
    finished_at: str | None = None
    elapsed_ms: int | None = None
    stats: dict | None = None
    pass_rate: float | None = None
    summary_graph: dict | None = None  # 快照自包含（§14）
    steps: list[ReportStepSummary] = Field(default_factory=list)
    # S-1 ⑤：这一步的失败被谁认成了已知问题。平铺、只带**有标记的**那些（不是逐步一个
    # null 的镜像数组）：绝大多数步骤没被标过，逐步给 null 就是把「没有」画成一格内容。
    known_issues: list[StepKnownIssueOut] = Field(default_factory=list)
    artifacts: list[dict] = Field(default_factory=list)
    # P1-12：console Tab 的日志聚合（按步骤分组；热表步骤才有正文）。
    console: list[ReportConsoleLine] = Field(default_factory=list)
    # 热表查空回落冷表时为 True：步骤正文已随保留期 shed，console 日志不可读是归档不是「没日志」。
    console_archived: bool = False


class ReportStepDetailIn(BaseModel):
    project_id: str
    run_id: str
    step_key: str
    row_no: int = 0


class ReportStepDetailOut(BaseModel):
    step_key: str
    kind: str
    status: str
    row_no: int
    parent_step_key: str | None = None
    subject_name: str | None = None
    elapsed_ms: int | None = None
    attempts: int = 1
    vars_snapshot: dict | None = None
    detail: dict | None = None


def _parse_iso(value: str | None) -> datetime | None:
    """用户 ISO → 库内 naive UTC（§3.4 时刻约定：存储一律 UTC naive，R62 的坑）。

    aware 输入转 UTC 后剥偏移；naive 输入视为 UTC 原样放行——不做 astimezone，
    否则 Windows 本机会把 naive 当本地时间再偏 8 小时。
    """
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value)
    except ValueError as e:
        raise ApiError("bad_request", "时间筛选格式应为 ISO 8601", 400,
                       {"field": value}) from e
    if dt.tzinfo is not None:
        dt = dt.astimezone(UTC).replace(tzinfo=None)
    return dt


def _pass_rate(stats: dict | None) -> float | None:
    """口径 §8.6：数据集步骤按节点计 1 步；pass_rate = pass / (total - skip)。

    stats 是执行器终态回写的唯一权威（T9 汇总），步骤表只是明细——两者冲突以
    stats 为准。分母 ≤ 0（全 skip / 缺 stats）不除零：返回 None，列表页画「-」。
    """
    if not stats:
        return None
    denom = int(stats.get("total") or 0) - int(stats.get("skip") or 0)
    if denom <= 0:
        return None
    return float(int(stats.get("pass") or 0) / denom)


def _decode_cursor_dt(value: str) -> datetime:
    """游标里的排序键 → 库内 naive UTC（aware 输入先归零偏移，与 _parse_iso 同口径）。

    抛 ValueError 而不是 ApiError：让 paginate_desc 统一归成 bad_cursor 400——
    「游标坏了」与「筛选参数格式错」是两个错，信封 code 不该混用。
    """
    try:
        dt = datetime.fromisoformat(value)
    except ValueError as e:
        raise ValueError("bad cursor datetime") from e
    if dt.tzinfo is not None:
        dt = dt.astimezone(UTC).replace(tzinfo=None)
    return dt


@service(
    perm="api:run:read", effect="read", name="report_list",
    description="报告中心列表：时间/场景/对象类型/触发/执行人/环境/结果筛选，默认不含调试运行",
    http={"method": "GET", "path": "/reports", "tags": ["execution"]},
    resident=False,
)
async def report_list(payload: ReportListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:read")
    assert ctx.db is not None
    stmt = (
        select(RunRecord, APP_USER.c.name)
        .outerjoin(APP_USER, RunRecord.created_by == cast(APP_USER.c.id, String(36)))
        .where(RunRecord.project_id == payload.project_id)
        # D215：高级搜索条件与项目/可见性谓词同一条 SQL（AND）。返回的是**单个**谓词组，
        # OR 模式自带括号，不会把 project_id 或 include_debug 的谓词吃进 OR 里。
        .where(REPORT_LIST_FILTER.parse(payload.filter))
    )
    if not payload.include_debug:
        # Review Focus 11：报告中心默认过滤 debug（调试过程去运行记录页看，不污染结论）
        stmt = stmt.where(RunRecord.trigger != "debug")
    # W1（迁移 0113，裁定 D）：报告中心只列可见报告。「删除」= hidden=1 的隐藏投影，
    # 行还在 run_record（执行真相永不物理删），但不出现在报告中心列表。
    stmt = stmt.where(RunRecord.hidden == 0)
    if payload.subject_id:
        stmt = stmt.where(RunRecord.subject_id == payload.subject_id)
    if payload.subject_type:
        stmt = stmt.where(RunRecord.subject_type == payload.subject_type)
    # D295：分栏谓词与 subject_type 并行 AND（都是顶层轴），scene=场景、case=非场景。
    if payload.report_group == "scene":
        stmt = stmt.where(RunRecord.subject_type == "scenario")
    elif payload.report_group == "case":
        stmt = stmt.where(RunRecord.subject_type != "scenario")
    if payload.trigger:
        stmt = stmt.where(RunRecord.trigger == payload.trigger)
    if payload.status:
        stmt = stmt.where(RunRecord.status == payload.status)
    if payload.env_id:
        stmt = stmt.where(RunRecord.env_id == payload.env_id)
    if payload.created_by:
        stmt = stmt.where(RunRecord.created_by == payload.created_by)
    since = _parse_iso(payload.since)
    until = _parse_iso(payload.until)
    # R70：排序键必须 COALESCE(started_at, created_at)。queued/running 与 1A 老行
    # started_at IS NULL，而 MySQL DESC 把 NULL 排最后 + 游标键吐 "" → 下一页必 400
    # bad_cursor（实测：e2e 库 113 行全是 NULL）。COALESCE 永不为 NULL（created_at
    # NOT NULL），_desc_conds 的 < 谓词因此也永远可判。对外仍回真 started_at：
    # 「没开始」如实显示「—」，但不再从时间线里消失。
    sort_key = func.coalesce(RunRecord.started_at, RunRecord.created_at)
    # D177：时间窗与排序键共用同一 COALESCE（workbench services.py 同尺）。窗口若用裸
    # started_at，NULL 开始行可排序却永不可命中——前端默认必带 since，queued/老行会
    # 从默认 7 天视图里静默消失。口径二处不一致才是本缺陷本体，故只允许一个 sort_key。
    if since:
        stmt = stmt.where(sort_key >= since)
    if until:
        stmt = stmt.where(sort_key <= until)
    stmt = stmt.order_by(sort_key.desc(), RunRecord.id.desc())
    # D47-b：cursor 与 current 二选一。同时给 = 调用方对「我在哪」递上来两套真相，
    # 悄悄择一会在两套对不上时把错位藏进翻页里，所以大声 400，不静默。
    if payload.current is not None and payload.cursor is not None:
        raise ApiError("bad_request", "cursor 与 current 只能给一个", 400,
                       {"cursor": payload.cursor, "current": payload.current})
    if payload.current is not None:
        # 页码模式在排好序的同一个 stmt 上 OFFSET（R70：排序键仍是那条 COALESCE 单表达式，
        # 两制共用一条时间线，否则两页口径会各排各的）；键集模式一行不动。
        page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    else:
        page = await paginate_desc(
            ctx.db, stmt, key_cols=[sort_key, RunRecord.id],
            row_key=lambda row: [(row[0].started_at or row[0].created_at).isoformat(), row[0].id],
            decode_key=lambda parts: [_decode_cursor_dt(str(parts[0])), str(parts[1])],
            cursor=payload.cursor, size=payload.size,
        )
    items = []
    for r, n in page.items:
        items.append(ReportListItemOut(
            id=r.id, subject_name=r.subject_name, title=r.title, subject_type=r.subject_type,
            report_type=report_type(r.subject_type),
            trigger=r.trigger, env_name=r.env_name, created_by_name=n, status=r.status,
            stats=r.stats, pass_rate=_pass_rate(r.stats),
            elapsed_ms=r.elapsed_ms, started_at=iso_dt(r.started_at),
            created_at=iso_dt(r.created_at), finished_at=iso_dt(r.finished_at),
        ))
    # total 透传（D47-b）：键集路径 page.total 恒 None → _dump 不写这个键，响应逐字节不变；
    # 页码路径把 count_of 的筛选后总数带出去给页脚。
    return Page(items=items, next_cursor=page.next_cursor, total=page.total)


@service(
    perm="api:run:read", effect="read", name="report_get",
    description="报告详情：概要 + summary_graph 快照 + 步骤摘要（数据集步带 pass_rows/total_rows）+ 制品",
    http={"method": "GET", "path": "/reports/{run_id}", "tags": ["execution"]},
    resident=False,
)
async def report_get(payload: ReportGetIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:read")
    assert ctx.db is not None
    row = (await ctx.db.execute(
        select(RunRecord, APP_USER.c.name)
        .outerjoin(APP_USER, RunRecord.created_by == cast(APP_USER.c.id, String(36)))
        # W1（迁移 0113，裁定 D）：已隐藏的报告与不存在同 404——不泄露「这条被删过」。
        .where(RunRecord.id == payload.run_id, RunRecord.project_id == payload.project_id,
               RunRecord.hidden == 0)
    )).first()
    if row is None:
        raise ApiError("not_found", "报告不存在", 404, {"run_id": payload.run_id})
    r, n = row
    await settle_dead_run(ctx.db, r)  # 与 run_get 同一判据：报告中心也要给中断态上色（RF6）

    rows = (await ctx.db.execute(
        select(RunStepResult).where(RunStepResult.run_id == payload.run_id)
        .order_by(RunStepResult.step_key, RunStepResult.row_no)
    )).scalars().all()
    archived = False
    if not rows:
        # D389：热表 run_step_result 查空——run 可能已归档（步骤明细转冷表 run_archive，body
        # 随保留期 shed），回落查冷表出「步骤树形状＋状态＋时延」。冷表也空＝run 本就无步骤，
        # 保持今日 steps=[] 行为（不把这腿误读成「归档」）。
        archived = True
        rows = (await ctx.db.execute(
            select(RunArchive).where(RunArchive.run_id == payload.run_id)
            .order_by(RunArchive.step_key, RunArchive.row_no)
        )).scalars().all()
    # 数据集步骤按节点折叠为 1 步（§8.6）：row_no=0 行承载节点状态与 kind；
    # row_no>0 的展开行贡献 pass_rows/total_rows。runner 可能只写展开行没有 base 行，
    # 所以 base 行缺失时节点状态由展开行归并（全部 pass → pass，否则取首个非 pass）。
    by_key: dict[str, dict] = {}
    for sr in rows:
        b = by_key.setdefault(sr.step_key, {
            "kind": sr.kind, "status": None, "parent_step_key": sr.parent_step_key,
            "subject_name": sr.subject_name, "elapsed_ms": sr.elapsed_ms,
            "attempts": sr.attempts, "pass_rows": 0,
            "total_rows": int(sr.row_total or 0), "row_statuses": [],
            "detail": None,
        })
        # 0140：只取节点基准行（row_no=0）的 detail 做摘要；展开行的 detail 属于具体数据行，
        # 拿第一行冒充节点整体会失真。归档行没有 detail 属性 → getattr 得 None（诚实留空）。
        if sr.row_no == 0 and isinstance(getattr(sr, "detail", None), dict):
            b["detail"] = sr.detail
        if sr.row_no > 0:
            b["total_rows"] = max(b["total_rows"], int(sr.row_total or 0))
            if sr.status == "pass":
                b["pass_rows"] += 1
        b["row_statuses"].append((sr.row_no, sr.status))
    steps: list[ReportStepSummary] = []
    for key, b in by_key.items():
        base = [s for rn, s in b["row_statuses"] if rn == 0]
        if base:
            status = base[0]
        else:  # 无 base 行：全部展开行决定节点状态
            expanded = [s for rn, s in b["row_statuses"] if rn > 0]
            if not expanded:
                status = b["row_statuses"][0][1]
            else:
                status = "pass" if all(s == "pass" for s in expanded) else next(
                    s for s in expanded if s != "pass")
        steps.append(ReportStepSummary(
            step_key=key, kind=b["kind"], status=status,
            parent_step_key=b["parent_step_key"], subject_name=b["subject_name"],
            elapsed_ms=b["elapsed_ms"], attempts=b["attempts"], row_no=0,
            pass_rows=b["pass_rows"] or None,
            total_rows=b["total_rows"] or None,
            **_step_summary_fields(b.get("detail")),
        ))

    arts = (await ctx.db.execute(
        select(RunArtifact).where(RunArtifact.run_id == payload.run_id)
        .order_by(RunArtifact.created_at)
    )).scalars().all()
    # P1⑨：报告露出「本次运行用的资源池」——从 request_snapshot 读 ③ 落的 id+名（不加列）。
    _snap = r.request_snapshot if isinstance(r.request_snapshot, dict) else {}
    out = ReportGetOut(
        id=r.id, subject_name=r.subject_name, title=r.title, subject_type=r.subject_type,
        subject_id=r.subject_id,
        report_type=report_type(r.subject_type),
        trigger=r.trigger, env_id=r.env_id, env_name=r.env_name, created_by_name=n,
        resource_pool_id=_snap.get("resource_pool_id"),
        resource_pool_name=_snap.get("resource_pool_name"),
        status=r.status, error=r.error, failure_kind=r.failure_kind,
        started_at=iso_dt(r.started_at),
        finished_at=iso_dt(r.finished_at), elapsed_ms=r.elapsed_ms, stats=r.stats,
        pass_rate=_pass_rate(r.stats),
        summary_graph=r.summary_graph,
        steps=steps,
        known_issues=await _known_issues(ctx.db, payload.run_id),
        artifacts=[{"step_key": a.step_key, "kind": a.kind, "ref": a.ref,
                    "bytes": a.bytes, "created_at": iso_dt(a.created_at)} for a in arts],
        console=_console_lines(rows) if not archived else [],
        console_archived=archived,
    )
    return out


async def _known_issues(db, run_id: str) -> list[StepKnownIssueOut]:
    """这一场执行的所有「已知问题」标记（S-1 ⑤）。一次查表 + 一次名字批量解析，不逐步查。

    读路径就这一条（报告详情），按 `run_id` 过滤 —— 那是复合 PK (run_id, step_key, row_no)
    的最左前缀，所以这里天然走主键，不需要第二条索引（判据记在迁移 0107）。
    名字批量解析用 `.in_()` 一次取完，同 defect/services.py:230 与 defect_scene 的写法；
    逐步查会在一份几十步的报告上打出 N 条 SELECT。
    """
    rows = list((await db.execute(
        select(RunStepKnownIssue).where(RunStepKnownIssue.run_id == run_id)
        .order_by(RunStepKnownIssue.step_key, RunStepKnownIssue.row_no)
    )).scalars().all())
    if not rows:
        return []
    ids = {x.marked_by for x in rows if x.marked_by}
    names: dict[str, str] = {}
    if ids:
        names = {i: nm for i, nm in (await db.execute(
            select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(sorted(ids)))
        )).all()}
    return [StepKnownIssueOut(
        step_key=x.step_key, row_no=x.row_no, note=x.note,
        marked_by=x.marked_by, marked_by_name=names.get(x.marked_by),
        marked_at=iso_dt(x.marked_at),
    ) for x in rows]


@service(
    perm="api:run:read", effect="read", name="report_step_detail",
    description="报告步骤明细：步骤 detail（request/response/断言/logs）+ vars_snapshot；"
                "response body/logs 超阈值时以 head + 制品 ref 替身呈现，未超阈值原样返回",
    http={"method": "GET", "path": "/reports/{run_id}/steps", "tags": ["execution"]},
    resident=False,
)
async def report_step_detail(payload: ReportStepDetailIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:read")
    assert ctx.db is not None
    # 跨项目 run_id 一律 404（与 report_get 同尺：不泄露存在性）
    run = (await ctx.db.execute(
        select(RunRecord.id).where(RunRecord.id == payload.run_id,
                                   RunRecord.project_id == payload.project_id)
    )).first()
    if run is None:
        raise ApiError("not_found", "报告不存在", 404, {"run_id": payload.run_id})
    sr = (await ctx.db.execute(
        select(RunStepResult).where(
            RunStepResult.run_id == payload.run_id,
            RunStepResult.step_key == payload.step_key,
            RunStepResult.row_no == payload.row_no,
        )
    )).scalars().first()
    if sr is None:
        # D389：热表单步查空——run 可能已归档（步骤明细在冷表 run_archive），先回落查冷表同键。
        arch = (await ctx.db.execute(
            select(RunArchive).where(
                RunArchive.run_id == payload.run_id,
                RunArchive.step_key == payload.step_key,
                RunArchive.row_no == payload.row_no,
            )
        )).scalars().first()
        if arch is not None:
            # 归档步：出步骤引用面；body 已随保留期 shed ⇒ detail/vars_snapshot＝None（字段本就 nullable）。
            return ReportStepDetailOut(
                step_key=arch.step_key, kind=arch.kind, status=arch.status, row_no=arch.row_no,
                parent_step_key=arch.parent_step_key, subject_name=arch.subject_name,
                elapsed_ms=arch.elapsed_ms, attempts=arch.attempts,
                vars_snapshot=None, detail=None,
            )
        # 冷表也没这步＝真不存在，保留今日 404（不误报成「归档」）。
        raise ApiError("not_found", "步骤明细不存在", 404,
                       {"run_id": payload.run_id, "step_key": payload.step_key, "row_no": payload.row_no})
    return ReportStepDetailOut(
        step_key=sr.step_key, kind=sr.kind, status=sr.status, row_no=sr.row_no,
        parent_step_key=sr.parent_step_key, subject_name=sr.subject_name,
        elapsed_ms=sr.elapsed_ms, attempts=sr.attempts,
        vars_snapshot=sr.vars_snapshot, detail=sr.detail,
    )


@service(
    perm="api:run:update", effect="write", name="report_update",
    description="报告中心「重命名 / 删除=隐藏」写面（W1，迁移 0113，裁定 D）："
                "rename 只加 title（run_record 本体不可变）；delete=hidden=1 的隐藏投影，"
                "run_record 永不物理删，没有 DELETE 端点。两个动作合一在一条 PATCH，"
                "body 给哪个改哪个，都不给 = 422（不让人「点了个寂寞」还被当成功）。",
    http={"method": "PATCH", "path": "/reports/{run_id}", "tags": ["execution"]},
    tool=False, resident=False,
)
async def report_update(payload: ReportUpdateIn, ctx) -> ReportUpdateOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:update")
    assert ctx.db is not None
    # 都不给 = 422：PATCH 一个空 body 是调用方 bug，静默当成功会把「没改」说成「改了」。
    if payload.title is None and payload.hidden is None:
        raise ApiError("validation_error", "重命名要给 title、删除要给 hidden，至少给一个", 422,
                       {"run_id": payload.run_id})
    # 跨项目 / 不存在同 404（与 report_get 同码，不泄露「这条存在但你没权限」）。
    r = (await ctx.db.execute(
        select(RunRecord).where(RunRecord.id == payload.run_id,
                               RunRecord.project_id == payload.project_id)
    )).scalars().first()
    if r is None:
        raise ApiError("not_found", "报告不存在", 404, {"run_id": payload.run_id})
    if payload.title is not None:
        # 空串 = 清空（回落 subject_name 快照名）；None 已在上面拦掉。run_record 本体
        # 不可变——只动 title 这个展示层叠加列，subject_name 快照逐字节不动（test_d210 同尺）。
        r.title = payload.title.strip() or None
    if payload.hidden is not None:
        r.hidden = payload.hidden
    await ctx.db.flush()
    return ReportUpdateOut(id=r.id, title=r.title, hidden=r.hidden)


@service(
    perm="api:run:update", effect="write", name="report_batch_hide",
    description="批量把报告从列表隐藏（0133）：hidden=1 的隐藏投影，与 report_update 同一语义——"
                "run_record 本体不可变、永不物理删；全有或全无（任一 id 不存在/跨项目 → 404 整批不动）",
    http={"method": "POST", "path": "/reports/batch-hide", "tags": ["execution"]},
    tool=False, resident=False,
)
async def report_batch_hide(payload: ReportBatchHideIn, ctx) -> ReportBatchHideOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:update")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.run_ids))
    if len(uniq) != len(payload.run_ids):
        raise ApiError("validation_failed", "run_ids 不能重复", 422,
                       {"run_ids": payload.run_ids})
    rows = (await ctx.db.execute(select(RunRecord).where(
        RunRecord.project_id == payload.project_id,
        RunRecord.id.in_(uniq)))).scalars().all()
    found = {r.id for r in rows}
    missing = [i for i in uniq if i not in found]
    if missing:
        raise ApiError("not_found", "报告不存在", 404, {"run_ids": missing})
    for r in rows:
        r.hidden = 1
    await ctx.db.commit()
    return ReportBatchHideOut(ok=True, updated=len(rows))
