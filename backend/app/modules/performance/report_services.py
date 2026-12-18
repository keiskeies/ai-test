"""性能报告详情读面（4.4 / G29，Wave 1 E2）。

**为什么不改 E1 的 services.py**：`perf_report_get`（GET /performance-reports/{run_id}）
已经把 PerfRun + 全部 per-second 采样原样回出。任务卡 4.4 要的是在它之上补三件事：
① 错误分布（failed / error 两类占比，全部读同一行 PerfRun，不重算）；
② 环境信息（env_id → 环境名）；③ 资源池（**本仓没有这个数据源**，如实回显不编）。
E1 正在改 services.py（JMX/执行映射），这里开的是只增不改的第二条读腿：
GET /performance-reports/{run_id}/detail。

**「与列表汇总一致」的实现口径**：汇总字段直接投影列表页读的同一行 `perf_run` 的同一批
列（字段名/取值与 `PerfRunOut` 逐字段相同），页面拿到的汇总与 `/performance-runs` 列表行
不可能分叉——因为它们是同一次 SELECT 的同一行，不是第二套算式。

**「空数据不画 0」（计划 D10）**：引擎对零请求场次把分位存成 0.0（services._percentile
空列表 → 0.0）。0.0 是「没测」的占位，不是测量值——所以出参带 `samples_enough`
（total_requests > 0），分位为 0 与否由前端按这个布尔决定画「样本不足」还是画数值；
错误分布在 total=0 时回空列表（不是一根 0% 的假柱）。

**契约 1（独立模块）**：本文件不 import env / schedule / testplan——环境名走表名 SQL
（R28 先例，同 schedule/service.py 的 `_env_name`），执行器/资源池压根没有表可读，
就如实写 not_collected，不为了「有数」去编一个。
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field
from sqlalchemy import select, text

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.modules.performance.models import PerfRun, PerfRunSample
from app.modules.performance.schemas import iso


class PerfReportDetailIn(BaseModel):
    project_id: str
    run_id: str


class PerfReportErrorBucket(BaseModel):
    """错误分布的一格：断言失败（failed）或请求异常（error）。

    share 是占**总请求**的比例（0..1）。total_requests=0 时整个列表为空——
    「没有样本」和「占比 0%」是两件事，后者只在真的有分母时才允许出现。
    """

    kind: Literal["failed", "error"]
    label: str
    count: int
    share: float


class PerfReportPoint(BaseModel):
    """时间序列的一个每秒桶（读 perf_run_sample 原行；含空桶——0 请求也要画在轴上）。"""

    second: int
    requests: int
    success: int
    rps: float
    avg_ms: float
    failed: int
    error: int


class PerfReportSampleLog(BaseModel):
    """日志详情的一行（perf_run_sample 逐条明细，按秒桶原样回出）。

    perf_run_sample 是每秒一桶（不是每请求一行），所以这里的「明细」= 逐秒桶；
    每条含该秒的成功/失败/异常计数与均值耗时。每请求级明细在 request_stats（按 label
    聚合）与 error_log.details（失败原因头部）里，二者口径不同、不混用。"""

    second: int
    requests: int
    success: int
    failed: int
    error: int
    rps: float
    avg_ms: float


class PerfReportEnvOut(BaseModel):
    """执行环境：bound=名字解析成功 / none=用例没绑 / missing=绑过但环境已删。"""

    state: Literal["bound", "none", "missing"]
    env_id: str | None = None
    name: str | None = None
    detail: str


class PerfReportPoolOut(BaseModel):
    """资源池：本仓压测是后端进程内 asyncio 协程（见 services.py 文件头），没有
    JMeter 资源池这一层——state 恒为 not_collected，note 说清为什么没有。
    画一栏「0 台 / 空闲」才是撒谎。"""

    state: Literal["not_collected"] = "not_collected"
    note: str = "未采集：本仓压测在后端进程内以协程执行，无资源池/执行器数据源"


class PerfReportDetailOut(BaseModel):
    # ── 汇总：与列表行同源（同一行 perf_run 的同一批列，与 PerfRunOut 逐字段同名同值）──
    id: str
    project_id: str
    case_id: str
    case_name: str
    status: str
    total_requests: int
    success: int
    failed: int
    error: int
    avg_ms: float
    min_ms: float
    max_ms: float
    p50_ms: float
    p90_ms: float
    p95_ms: float
    p99_ms: float
    rps: float
    error_rate: float
    duration_seconds: int
    actual_seconds: float
    concurrency: int
    env_id: str | None = None
    error_message: str | None = None
    created_by: str | None = None
    created_at: str | None = None
    # ── 4.4 新增 ──
    # p95/p99 确定性答案的钥匙：False = 本场一条请求都没成过样本（分位列的 0 是占位）。
    samples_enough: bool
    error_distribution: list[PerfReportErrorBucket] = Field(default_factory=list)
    time_series: list[PerfReportPoint] = Field(default_factory=list)
    environment: PerfReportEnvOut
    resource_pool: PerfReportPoolOut = PerfReportPoolOut()
    summary_note: str = "汇总与 GET /performance-runs 列表行读同一行 perf_run，不重算"
    # ── W1 报告四页签（0111 三列 + 逐秒明细）：全读 perf_run 已有列，不重算 ──
    # ① 请求统计：按 label 聚合的统计数组（多采样器看得出哪个接口慢）。存量 run 为 NULL
    #    → 空列表（「这次没产出该维度明细」与「占比 0%」分开说，D10 口径）。
    request_stats: list[dict] = Field(default_factory=list)
    # ② 错误日志：失败原因聚合 {groups, top, details}（MS ErrorLog 分组结构）。无失败 →
    #    groups/top/details 全空；存量 run NULL → 空结构。
    error_log: dict = Field(default_factory=dict)
    # ③ 日志详情：perf_run_sample 逐条（逐秒桶）明细。与 time_series 同源，字段更贴近
    #    「日志」语义（含 failed/error 分列），供报告页直接逐行展示。
    sample_logs: list[PerfReportSampleLog] = Field(default_factory=list)
    # ④ 配置：本次执行生成时刻的配置快照（并发/时长/线程组…）。存量 run NULL → 空 dict。
    config_snapshot: dict = Field(default_factory=dict)


async def _env_info(db, project_id: str, env_id: str | None) -> PerfReportEnvOut:
    """环境名走表名 SQL（R28 先例，schedule/service.py:_env_name 同法），不 import env 模块。"""
    if not env_id:
        return PerfReportEnvOut(state="none", detail="未绑定环境：压测直打用例里配置的 URL")
    row = (await db.execute(
        text("SELECT name FROM environment WHERE id=:e AND project_id=:p"),
        {"e": env_id, "p": project_id})).scalar_one_or_none()
    if row is None:
        return PerfReportEnvOut(state="missing", env_id=env_id,
                                detail="执行时绑定的环境已删除，名字无从考证（不猜）")
    return PerfReportEnvOut(state="bound", env_id=env_id, name=str(row), detail="执行时绑定的环境")


@service(
    perm="performance:report:read", effect="read", name="perf_report_detail",
    description="性能报告详情增强读面（4.4/G29）：汇总与 /performance-runs 列表行同源；"
                "补错误分布（failed/error，total=0 回空不画假柱）、时间序列（含空桶）、"
                "执行环境（表名 SQL 解析名字，缺失如实 missing）与资源池（本仓无数据源，如实 not_collected）。"
                "samples_enough=false 时分位列的 0 是占位，前端按它画「样本不足」。",
    http={"method": "GET", "path": "/performance-reports/{run_id}/detail", "tags": ["performance"]},
    resident=False,
)
async def perf_report_detail(payload: PerfReportDetailIn, ctx) -> PerfReportDetailOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:report:read")
    assert ctx.db is not None
    r = (await ctx.db.execute(
        select(PerfRun).where(PerfRun.id == payload.run_id,
                              PerfRun.project_id == payload.project_id)
    )).scalar_one_or_none()
    if r is None:
        # 与 perf_report_get 同一口径：不存在就说「不存在」，不蹭权限话术。
        raise ApiError("not_found", "性能报告不存在", 404, {"run_id": payload.run_id})
    samples = (await ctx.db.execute(
        select(PerfRunSample).where(PerfRunSample.run_id == r.id).order_by(PerfRunSample.second)
    )).scalars().all()

    total = r.total_requests
    dist: list[PerfReportErrorBucket] = []
    if total > 0:  # 空样本不算分布：没有分母的「0%」是假测量（D10）
        if r.failed > 0:
            dist.append(PerfReportErrorBucket(kind="failed", label="断言失败",
                                              count=r.failed, share=r.failed / total))
        if r.error > 0:
            dist.append(PerfReportErrorBucket(kind="error", label="请求异常",
                                              count=r.error, share=r.error / total))
    return PerfReportDetailOut(
        id=r.id, project_id=r.project_id, case_id=r.case_id, case_name=r.case_name,
        status=r.status, total_requests=total, success=r.success, failed=r.failed,
        error=r.error, avg_ms=r.avg_ms, min_ms=r.min_ms, max_ms=r.max_ms,
        p50_ms=r.p50_ms, p90_ms=r.p90_ms, p95_ms=r.p95_ms, p99_ms=r.p99_ms,
        rps=r.rps, error_rate=r.error_rate, duration_seconds=r.duration_seconds,
        actual_seconds=r.actual_seconds, concurrency=r.concurrency, env_id=r.env_id,
        error_message=r.error_message, created_by=r.created_by,
        created_at=iso(r.created_at),
        samples_enough=total > 0,
        error_distribution=dist,
        time_series=[PerfReportPoint(second=s.second, requests=s.requests, success=s.success,
                                     rps=s.rps, avg_ms=s.avg_ms, failed=s.failed, error=s.error)
                     for s in samples],
        environment=await _env_info(ctx.db, payload.project_id, r.env_id),
        # 四页签数据：三列 JSON 直接投影（NULL → 空容器，D10「没产出该维度」≠「占比 0%」），
        # 日志详情逐秒桶原样回出。全部读同一行 perf_run / perf_run_sample，不重算。
        request_stats=list(r.request_stats or []),
        error_log=dict(r.error_log or {}),
        sample_logs=[PerfReportSampleLog(second=s.second, requests=s.requests, success=s.success,
                                         failed=s.failed, error=s.error, rps=s.rps, avg_ms=s.avg_ms)
                     for s in samples],
        config_snapshot=dict(r.config_snapshot or {}),
    )
