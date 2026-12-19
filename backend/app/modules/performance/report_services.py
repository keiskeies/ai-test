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

import base64
import io
import json
import zipfile
from collections.abc import Sequence
from html import escape
from typing import Literal

from pydantic import BaseModel, Field
from sqlalchemy import select, text

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.modules.performance.models import PerfRun, PerfRunSample
from app.modules.performance.schemas import PerfFileOut, PerfReportExportOut, PerfRunGetIn, iso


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
    """时间序列的一个桶（读 perf_run_sample 原行；含空桶——0 请求也要画在轴上）。
    0129 三列可空：NULL = 存量 run 当时没采该维度（不画 0 冒充测量值）。"""

    second: int
    requests: int
    success: int
    rps: float
    avg_ms: float
    failed: int
    error: int
    p90_ms: float | None = None
    response_bytes: int | None = None
    active_threads: int | None = None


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
    p90_ms: float | None = None
    response_bytes: int | None = None
    active_threads: int | None = None


class PerfReportLogResource(BaseModel):
    """日志详情页的资源实例。本仓压测在进程内执行，只有「本地执行实例」这一档。"""

    id: str
    name: str
    note: str


class PerfReportMonitorOut(BaseModel):
    """报告监控段：监控器配置来自执行时快照（0129），本仓无 Prometheus 采集源 → not_collected。"""

    name: str
    ip: str = ""
    port: int = 0
    description: str = ""
    metrics: list[dict] = Field(default_factory=list)
    state: Literal["not_collected"] = "not_collected"
    note: str = "未采集：本仓压测进程未接入 Prometheus/监控数据源，仅回显当时配置的监控器"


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
    # ── 0129：报告详情补齐 ──
    # 统计粒度（秒，读 config_snapshot.advanced_config.granularity，缺省 1）。
    granularity: int = 1
    # 错误样本（请求/响应摘要头部，来自 error_log.samples；存量 run 只有 details 时
    # 降级映射，response 段为 null 如实说明当时没记摘要）。
    error_samples: list[dict] = Field(default_factory=list)
    # 日志资源实例（本仓仅本地执行实例一档；无远程 jmeter.log 资源）。
    log_resources: list[PerfReportLogResource] = Field(default_factory=list)
    # 监控器配置回显（快照里的 monitors；state=not_collected 如实说没采集）。
    monitors: list[PerfReportMonitorOut] = Field(default_factory=list)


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
    snapshot = dict(r.config_snapshot or {})
    adv = snapshot.get("advanced_config") if isinstance(snapshot.get("advanced_config"), dict) else {}
    gran = adv.get("granularity") if isinstance(adv, dict) else None
    granularity = int(gran) if isinstance(gran, int) and gran > 0 else 1
    error_log = dict(r.error_log or {})
    error_samples = list(error_log.get("samples") or [])
    if not error_samples and error_log.get("details"):
        # 存量报告只有 details（无请求/响应摘要）：降级映射成同形状，response=null 如实说明。
        error_samples = [{
            "no": d.get("no"), "kind": d.get("kind"), "label": d.get("label"),
            "reason": d.get("reason"), "status": d.get("status"),
            "request": {"method": d.get("method"), "url": d.get("url")},
            "response": None,
        } for d in error_log.get("details") or [] if isinstance(d, dict)]
    monitors_raw = adv.get("monitors") if isinstance(adv, dict) else None
    monitors = [PerfReportMonitorOut(
        name=str(m.get("name") or ""), ip=str(m.get("ip") or ""),
        port=int(m.get("port") or 0), description=str(m.get("description") or ""),
        metrics=[dict(x) for x in (m.get("metrics") or []) if isinstance(x, dict)])
        for m in (monitors_raw or []) if isinstance(m, dict)]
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
                                     rps=s.rps, avg_ms=s.avg_ms, failed=s.failed, error=s.error,
                                     p90_ms=s.p90_ms, response_bytes=s.response_bytes,
                                     active_threads=s.active_threads)
                     for s in samples],
        environment=await _env_info(ctx.db, payload.project_id, r.env_id),
        # 四页签数据：三列 JSON 直接投影（NULL → 空容器，D10「没产出该维度」≠「占比 0%」），
        # 日志详情逐秒桶原样回出。全部读同一行 perf_run / perf_run_sample，不重算。
        request_stats=list(r.request_stats or []),
        error_log=error_log,
        sample_logs=[PerfReportSampleLog(second=s.second, requests=s.requests, success=s.success,
                                         failed=s.failed, error=s.error, rps=s.rps, avg_ms=s.avg_ms,
                                         p90_ms=s.p90_ms, response_bytes=s.response_bytes,
                                         active_threads=s.active_threads)
                     for s in samples],
        config_snapshot=snapshot,
        granularity=granularity,
        error_samples=error_samples,
        log_resources=[PerfReportLogResource(
            id="local", name="本地执行实例",
            note="本仓压测在后端进程内执行，无远程资源实例；日志为本次执行汇总与逐秒采样")],
        monitors=monitors,
    )


def _perf_html_filename(name: str, created_at: str | None) -> str:
    """文件名 = 报告名-日期.html；Windows 禁用字符逐个换成 _（plan_report_export 同法）。"""
    base = (name or "性能报告") + "-" + ((created_at or "")[:10] or "report")
    for ch in '\\/:*?"<>|':
        base = base.replace(ch, "_")
    return base.strip() + ".html"


def _perf_report_html(r: PerfRun, samples: Sequence[PerfRunSample]) -> str:
    """把一行 perf_run + 它的逐秒采样渲染成自包含 HTML（内联 CSS、零外链、零取数）。

    采样显式传进来（PerfRun 没有 samples 关系属性）：渲染器只碰传进来的两样东西，
    不 join 别的表、不复算率（rps/error_rate/分位直接读 PerfRun 列）、不翻译词表外的值。
    值一律 html.escape：用例名都是用户输入，导出文件会在浏览器里打开。空数据诚实口径
    同详情页：total=0 不画错误分布、分位 0.0 是占位。
    """
    esc = escape
    total = r.total_requests
    enough = total > 0  # 分位 0.0 是引擎占位（_percentile 空列表），不是测量值

    def ms(v: float) -> str:
        return f"{v:.1f} ms"

    percentiles = (
        f"耗时分位：P50 {ms(r.p50_ms)} · P90 {ms(r.p90_ms)} · P95 {ms(r.p95_ms)}"
        f" · P99 {ms(r.p99_ms)}（最小 {ms(r.min_ms)} / 最大 {ms(r.max_ms)}）"
        if enough else
        "耗时分位：样本不足（总请求为 0，分位列的 0 是占位，不是测出来的耗时）"
    )
    if enough:
        parts = []
        if r.failed > 0:
            parts.append(f"断言失败 {r.failed} 条（{r.failed / total * 100:.2f}%）")
        if r.error > 0:
            parts.append(f"请求异常 {r.error} 条（{r.error / total * 100:.2f}%）")
        errdist = "；".join(parts) if parts else "本次没有断言失败，也没有请求异常（这是测量结果，不是缺数据）"
    else:
        errdist = "总请求为 0——没有分母的「0%」是假测量，不画分布"

    rows: list[str] = []
    for s in samples:
        rows.append(
            "<tr><td>" + str(s.second) + "</td>"
            + "<td>" + str(s.requests) + "</td><td>" + str(s.success) + "</td>"
            + "<td>" + str(s.failed) + "</td><td>" + str(s.error) + "</td>"
            + "<td>" + f"{s.rps:.1f}" + "</td><td>" + f"{s.avg_ms:.1f}" + "</td></tr>")
    sample_rows = chr(10).join(rows) if rows else \
        '<tr><td colspan="7" class="empty">（本次执行没有逐秒采样）</td></tr>'

    status_label = {"passed": "通过", "failed": "未通过", "error": "执行错误"}.get(r.status, r.status)
    name = r.name or r.case_name
    err_msg = f'<p class="err">执行信息：{esc(r.error_message)}</p>' if r.error_message else ""
    html_text = "".join([
        '<!DOCTYPE html>',
        '<html lang="zh-CN"><head><meta charset="utf-8">',
        '<title>性能报告 · ' + esc(name) + '</title>',
        '<style>',
        'body{font-family:-apple-system,"Segoe UI","Microsoft YaHei",sans-serif;margin:32px;color:#1f2329;background:#fff}',
        'h1{font-size:20px;margin:0 0 6px}',
        '.meta{color:#646a73;font-size:12px;margin-bottom:18px}',
        '.cards{display:flex;gap:12px;flex-wrap:wrap;margin-bottom:18px}',
        '.card{border:1px solid #dee0e3;border-radius:8px;padding:10px 16px;min-width:96px}',
        '.card b{display:block;font-size:20px}',
        '.card span{color:#646a73;font-size:12px}',
        'table{border-collapse:collapse;width:100%;font-size:13px}',
        'th,td{border-bottom:1px solid #dee0e3;padding:8px 10px;text-align:left}',
        'th{background:#f5f6f7;font-weight:600}',
        'td.empty{color:#646a73;text-align:center}',
        'h2{font-size:15px;margin:20px 0 6px}',
        '.err{color:#b03a33;font-size:13px}',
        '.note{color:#646a73;font-size:12px}',
        'footer{margin-top:18px;color:#8f959e;font-size:12px}',
        '</style></head><body>',
        '<h1>性能报告 · ' + esc(name) + '</h1>',
        '<div class="meta">用例：' + esc(r.case_name) + ' ｜ 状态：' + esc(status_label)
        + ' ｜ 执行时间：' + esc(iso(r.created_at) or "—") + ' ｜ 报告 ID：' + esc(r.id) + '</div>',
        '<div class="cards">',
        '<div class="card"><b>' + str(total) + '</b><span>总请求</span></div>',
        '<div class="card"><b>' + str(r.success) + '</b><span>成功</span></div>',
        '<div class="card"><b>' + str(r.failed) + '</b><span>失败</span></div>',
        '<div class="card"><b>' + str(r.error) + '</b><span>异常</span></div>',
        '<div class="card"><b>' + f"{r.rps:.1f}" + '</b><span>RPS</span></div>',
        '<div class="card"><b>' + f"{r.error_rate * 100:.2f}" + '%</b><span>错误率</span></div>',
        '<div class="card"><b>' + f"{r.avg_ms:.1f}" + ' ms</b><span>平均耗时</span></div>',
        '<div class="card"><b>' + str(r.concurrency) + ' / ' + str(r.duration_seconds) + 's</b><span>并发 / 持续</span></div>',
        '<div class="card"><b>' + f"{r.actual_seconds:.1f}" + 's</b><span>实际耗时</span></div>',
        '</div>',
        '<p class="note">' + esc(percentiles) + '</p>',
        '<p class="note">错误分布：' + esc(errdist) + '</p>',
        err_msg,
        '<h2>每秒采样明细（含空桶）</h2>',
        '<table><thead><tr><th>秒</th><th>请求数</th><th>成功</th><th>失败</th><th>异常</th><th>RPS</th><th>平均耗时(ms)</th></tr></thead>',
        '<tbody>' + sample_rows + '</tbody></table>',
        _extra_sections_html(r),
        '<footer>汇总与 GET /performance-runs 列表行读同一行 perf_run，不重算。TestPilot 导出。</footer>',
        '</body></html>',
    ])
    return html_text


def _extra_sections_html(r: PerfRun) -> str:
    """0129 导出补三段：请求统计 / 失败原因分组 / 配置快照（只有数据在时才出，空不造假表）。"""
    esc = escape
    parts: list[str] = []

    def cell(v: object) -> str:
        return "<td>" + esc("" if v is None else str(v)) + "</td>"

    stats = list(r.request_stats or [])
    if stats:
        rows = []
        for s in stats:
            if not isinstance(s, dict):
                continue
            rows.append(
                "<tr>" + cell(s.get("label")) + cell(s.get("method")) + cell(s.get("url"))
                + cell(s.get("total")) + cell(s.get("success")) + cell(s.get("failed"))
                + cell(s.get("error"))
                + cell(f"{float(s.get('avg_ms') or 0):.1f}")
                + cell(f"{float(s.get('p90_ms') or 0):.1f}")
                + cell(f"{float(s.get('p95_ms') or 0):.1f}")
                + cell(f"{float(s.get('p99_ms') or 0):.1f}")
                + cell(f"{float(s.get('throughput') or 0):.1f}")
                + "</tr>")
        parts.append(
            "<h2>请求统计（按请求标签聚合）</h2>"
            "<table><thead><tr><th>请求</th><th>方法</th><th>地址</th><th>总数</th><th>成功</th>"
            "<th>失败</th><th>异常</th><th>均值(ms)</th><th>P90</th><th>P95</th><th>P99</th>"
            "<th>吞吐/s</th></tr></thead><tbody>" + "".join(rows) + "</tbody></table>")

    elog = dict(r.error_log or {})
    groups = [g for g in (elog.get("groups") or []) if isinstance(g, dict)]
    if groups:
        rows = []
        for g in groups:
            rows.append("<tr>" + cell(g.get("kind")) + cell(g.get("group"))
                        + cell(g.get("count")) + cell(g.get("label")) + "</tr>")
        parts.append(
            "<h2>失败原因分组</h2>"
            "<table><thead><tr><th>类型</th><th>原因</th><th>次数</th><th>请求</th></tr></thead>"
            "<tbody>" + "".join(rows) + "</tbody></table>")

    snap = dict(r.config_snapshot or {})
    if snap:
        rows = []
        for k in sorted(snap.keys()):
            v = snap[k]
            rows.append("<tr>" + cell(k) + cell(json.dumps(v, ensure_ascii=False)
                                                if isinstance(v, (dict, list)) else v) + "</tr>")
        parts.append("<h2>配置快照（执行时刻副本）</h2>"
                     "<table><thead><tr><th>项</th><th>值</th></tr></thead><tbody>"
                     + "".join(rows) + "</tbody></table>")
    return "".join(parts)


@service(
    perm="performance:report:read", effect="read", name="perf_report_export",
    description="导出单份性能报告为自包含 HTML（返回 JSON 载体 {filename,media_type,content}，"
                "由前端落地为文件；内容是 perf_run 存量行的换壳，零现算零 join——"
                "格式偏差：MS 导出 PDF，本仓无 PDF 依赖，HTML 可离线打开/直接打印为 PDF）",
    http={"method": "GET", "path": "/performance-reports/{run_id}/export", "tags": ["performance"]},
    resident=False,
)
async def perf_report_export(payload: PerfRunGetIn, ctx) -> PerfReportExportOut:
    """报告导出（D591）：读同一行 perf_run + 逐秒采样，渲染成 HTML 字符串。

    三处裁决同 plan_report_export（D230）：
    1. **不新建权限位**：纯读，复用 performance:report:read。
    2. **载体 = JSON 文本**（content），不是 FileResponse：本仓所有端点在 @service
       注册表里（权限/审计/OpenAPI 同一张网），前端 downloadBlob 落地为 .html。
    3. **不重算**：率与分位直接读 PerfRun 列，采样读 perf_run_sample 原行。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:report:read")
    assert ctx.db is not None
    r = (await ctx.db.execute(
        select(PerfRun).where(PerfRun.id == payload.run_id,
                              PerfRun.project_id == payload.project_id)
    )).scalar_one_or_none()
    if r is None:
        # 与 perf_report_get / perf_report_detail 同一口径：不存在就说「不存在」。
        raise ApiError("not_found", "性能报告不存在", 404, {"run_id": payload.run_id})
    samples = (await ctx.db.execute(
        select(PerfRunSample).where(PerfRunSample.run_id == r.id).order_by(PerfRunSample.second)
    )).scalars().all()
    # 采样显式传给渲染器（PerfRun 无 samples 关系属性，async 下懒加载会 MissingGreenlet）。
    return PerfReportExportOut(
        filename=_perf_html_filename(r.name or r.case_name, iso(r.created_at)),
        media_type="text/html; charset=utf-8",
        content=_perf_report_html(r, samples),
        sample_count=len(samples),
    )


def _safe_stem(name: str) -> str:
    base = name or "性能报告"
    for ch in '\\/:*?"<>|':
        base = base.replace(ch, "_")
    return base.strip()


def _log_text(r: PerfRun, samples: Sequence[PerfRunSample]) -> str:
    """生成可下载的本地执行实例日志文本（每行都来自 perf_run / perf_run_sample 真值）。"""
    lines = [
        "TestPilot 性能执行日志（本地执行实例）",
        "run_id=" + str(r.id),
        "case=" + str(r.case_name),
        "status=" + str(r.status),
        "started_at=" + str(iso(r.started_at) or "—"),
        "ended_at=" + str(iso(r.ended_at) or "—"),
        "total_requests=" + str(r.total_requests) + " success=" + str(r.success)
        + " failed=" + str(r.failed) + " error=" + str(r.error),
        "rps=" + f"{r.rps:.2f}" + " avg_ms=" + f"{r.avg_ms:.1f}"
        + " p90_ms=" + f"{r.p90_ms:.1f}" + " p95_ms=" + f"{r.p95_ms:.1f}"
        + " p99_ms=" + f"{r.p99_ms:.1f}",
    ]
    if r.error_message:
        lines.append("error_message=" + str(r.error_message))
    lines.append("--- 逐桶采样（second requests success failed error rps avg_ms）---")
    for smp in samples:
        lines.append(
            f"{smp.second} {smp.requests} {smp.success} {smp.failed} {smp.error} "
            f"{smp.rps:.2f} {smp.avg_ms:.1f}")
    return "\n".join(lines) + "\n"


@service(
    perm="performance:report:read", effect="read", name="perf_report_log_download",
    description="下载性能报告本地执行日志文本（逐桶采样真值；本仓无远程 jmeter.log 资源）",
    http={"method": "GET", "path": "/performance-reports/{run_id}/log/download",
          "tags": ["performance"]},
    resident=False,
)
async def perf_report_log_download(payload: PerfRunGetIn, ctx) -> PerfFileOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:report:read")
    assert ctx.db is not None
    r = (await ctx.db.execute(
        select(PerfRun).where(PerfRun.id == payload.run_id,
                              PerfRun.project_id == payload.project_id)
    )).scalar_one_or_none()
    if r is None:
        raise ApiError("not_found", "性能报告不存在", 404, {"run_id": payload.run_id})
    samples = (await ctx.db.execute(
        select(PerfRunSample).where(PerfRunSample.run_id == r.id).order_by(PerfRunSample.second)
    )).scalars().all()
    return PerfFileOut(
        filename=_safe_stem(r.name or r.case_name) + "-local.log",
        media_type="text/plain; charset=utf-8",
        content=_log_text(r, samples),
    )


@service(
    perm="performance:report:read", effect="read", name="perf_report_export_zip",
    description="导出性能报告 zip 包（JSON 载体 content_b64）：report.html + request_stats.csv "
                "+ error_samples.json + config_snapshot.json + manifest.json",
    http={"method": "GET", "path": "/performance-reports/{run_id}/export-zip",
          "tags": ["performance"]},
    resident=False,
)
async def perf_report_export_zip(payload: PerfRunGetIn, ctx) -> PerfFileOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:report:read")
    assert ctx.db is not None
    r = (await ctx.db.execute(
        select(PerfRun).where(PerfRun.id == payload.run_id,
                              PerfRun.project_id == payload.project_id)
    )).scalar_one_or_none()
    if r is None:
        raise ApiError("not_found", "性能报告不存在", 404, {"run_id": payload.run_id})
    samples = (await ctx.db.execute(
        select(PerfRunSample).where(PerfRunSample.run_id == r.id).order_by(PerfRunSample.second)
    )).scalars().all()
    html = _perf_report_html(r, samples)
    stats = list(r.request_stats or [])
    csv_lines = ["label,method,url,total,success,failed,error,error_rate,avg_ms,min_ms,max_ms,"
                 "p50_ms,p90_ms,p95_ms,p99_ms,throughput,req_bytes,resp_bytes"]
    for row in stats:
        if not isinstance(row, dict):
            continue
        vals = [row.get(k) for k in (
            "label", "method", "url", "total", "success", "failed", "error", "error_rate",
            "avg_ms", "min_ms", "max_ms", "p50_ms", "p90_ms", "p95_ms", "p99_ms",
            "throughput", "req_bytes", "resp_bytes")]
        csv_lines.append(",".join('"' + str(v if v is not None else "").replace('"', '""')
                                  + '"' for v in vals))
    elog = dict(r.error_log or {})
    manifest = {
        "run_id": r.id, "case_id": r.case_id, "case_name": r.case_name,
        "status": r.status, "created_at": iso(r.created_at),
        "sample_count": len(samples), "request_stat_count": len(stats),
        "files": ["report.html", "request_stats.csv", "error_samples.json",
                  "config_snapshot.json", "manifest.json"],
    }
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("report.html", html)
        zf.writestr("request_stats.csv", "\ufeff" + "\r\n".join(csv_lines) + "\r\n")
        zf.writestr("error_samples.json", json.dumps(
            list(elog.get("samples") or elog.get("details") or []), ensure_ascii=False, indent=2))
        zf.writestr("config_snapshot.json", json.dumps(
            dict(r.config_snapshot or {}), ensure_ascii=False, indent=2))
        zf.writestr("manifest.json", json.dumps(manifest, ensure_ascii=False, indent=2))
    return PerfFileOut(
        filename=_safe_stem(r.name or r.case_name) + ".zip",
        media_type="application/zip",
        content="",
        content_b64=base64.b64encode(buf.getvalue()).decode("ascii"),
    )
