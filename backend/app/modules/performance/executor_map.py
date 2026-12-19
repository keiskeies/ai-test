"""执行映射（G07/4.3）：JMX 解析结果 → 本进程 asyncio 并发池；翻译与执行分层。

**分层**：`build_run_plan()` 是纯翻译——把 `perf_case.thread_groups/csv_files`（0095 列，
落库的解析快照）翻成 `RunPlan`（并发池规格 + 数据集行），不碰网络不碰数据库；
`execute_plan()` 是执行——吃 RunPlan 真发请求，产出与 `services.run_load` **同一形状**的
指标 dict（外加 failure_details），`services._finish_run` 原样落 perf_run / perf_run_sample。

**D5 硬约束**：不接 JMeter、不起 fork 引擎。线程组→协程 worker 池（并发=同时在跑的
worker 数，爬坡=启动错峰，与单请求形态 run_load 同语义，只是每组独立窗口、逐采样器
顺序发）；CSV→数据集；断言**复用**同一实现（本模块就是词表的唯一出处，run_load 反过来
从这里 import——"复用"不是口号，是只有一份代码）。

**CSV 迭代语义（定义 + 单测钉住）**：
- 行分配：线程号 t（池内 0 起）、第 k 轮迭代（0 起）取第 `(t % n + k) mod n` 行
  （n=行数）。等价 JMeter 的"每线程一个游标、每迭代前进一步"，线程多于行数时从头部
  重新错开。
- recycle=true（JMeter 默认）：游标越过末尾回到首行继续（可无限循环）。
- recycle=false（不回收）：JMeter 语义是读尽后变量保持**最后一行**值——本引擎照此实现
  （越界后恒取末行）。JMX 里 stopThread=true（读尽停线程）在解析层就 rejected，
  不会走到这里。
- 变量替换：URL/请求头/请求体里的 `${列名}` 渲染为该线程本轮行的值；不在任何数据集
  列里的 `${x}` 渲染成空串（与 jmx 审计里 Arguments"无变量池按空"的口径一致，
  提交期列校验保证数据集列不会漏接）。

**失败样本可定位**：每条 failed/error 记录带 (秒桶, 采样器名, 线程号, 迭代轮次, 原因)。
`perf_run_sample` 是按秒桶表（唯一键 run_id+second），**没有**逐采样明细列，本轮禁改表，
明细落 `perf_run.error_message`（Text），条数上限 FAILURE_DETAIL_MAX，超出如实标注截断。
明细进正经表需要一条迁移（leader 待办，见交付报告）。
"""
from __future__ import annotations

import asyncio
import json
import math
import time
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
from pydantic import BaseModel, Field

from app.core.errors import ApiError
from app.modules.performance.jmx_schemas import (
    CSV_MAX_BYTES,
    FAILURE_DETAIL_MAX,
    ON_SAMPLE_ERRORS,
    OnSampleError,
)
from app.shared.env_domains import apply_domain
from app.shared.pairs import pair_rows

# ── 断言词表（唯一出处；run_load 从这里 import，"复用断言器"落实为同一份代码） ──

def json_get(obj: Any, path: str) -> Any:
    cur = obj
    for part in (p for p in path.split(".") if p):
        if isinstance(cur, dict):
            cur = cur.get(part)
        elif isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            return None
    return cur


def assert_fail_reason(assertions: list[dict], status: int, headers: Any, text: str,
                       elapsed_ms: float) -> str | None:
    """逐条断言，返回第一条不满足的中文原因（全过 → None）。

    词表与 performance/schemas.ASSERTION_TYPES 同源（单测钉住集合相等）。
    exp 缺失 = 断言没写完，判失败（跳过的断言等于没判——沿用 run_load 的裁定）。
    """
    for idx, a in enumerate(assertions or [], 1):
        if a.get("enabled") is False:
            continue
        typ, exp = a.get("type"), a.get("expected")
        if typ == "status_code":
            if exp is None or status != int(exp):
                return f"断言{idx} status_code：期望 {exp}，实际 {status}"
        elif typ == "body_contains":
            if str(exp) not in text:
                return f"断言{idx} body_contains：响应体不含 {str(exp)[:60]!r}"
        elif typ == "json_path_equals":
            try:
                body = json.loads(text) if text else None
            except (ValueError, TypeError):
                return f"断言{idx} json_path_equals：响应体不是合法 JSON"
            got = json_get(body, str(a.get("path") or ""))
            if got != exp:
                return f"断言{idx} json_path_equals({a.get('path')})：期望 {exp!r}，实际 {got!r}"
        elif typ == "header_exists":
            if str(a.get("path") or "") not in headers:
                return f"断言{idx} header_exists：响应头无 {a.get('path')}"
        elif typ == "response_time_lt":
            if exp is None or elapsed_ms >= float(exp):
                return f"断言{idx} response_time_lt：{elapsed_ms:.0f}ms ≥ {exp}ms"
        else:
            return f"断言{idx} 类型 {typ!r} 不在词表，按失败处理"
    return None


def assert_ok(assertions: list[dict], status: int, headers: Any, text: str, elapsed_ms: float) -> bool:
    return assert_fail_reason(assertions, status, headers, text, elapsed_ms) is None


def percentile(sorted_vals: list[float], p: float) -> float:
    """最近秩分位数（nearest-rank）：p=95 → 第 ceil(0.95*N) 个（1-based）。"""
    if not sorted_vals:
        return 0.0
    rank = max(1, math.ceil(len(sorted_vals) * p))
    return float(sorted_vals[rank - 1])


# ── 报告补齐的三样 JSON 聚合（0111：request_stats / error_log，报告页签读它们） ──

# ── 报告补齐的三样 JSON 聚合（0111：request_stats / error_log，报告页签读它们） ──
# 设计依据见 migrations/versions/0111_perf_async.py 文件头：request_stats 按 label 聚合
# （多采样器用例要看得出「哪个接口慢」），error_log 按失败原因分类（MS ErrorLog 的分组结构）。
# 两条执行路径（run_load 单请求形态 / execute_plan 多采样器形态）都收 ReqRecord 再调这两个
# 纯函数——聚合只有一份实现，口径不会分叉。config_snapshot 不在这（它要读 PerfCase 列，
# executor_map 按契约 1 不 import ORM，由 services 侧 build_config_snapshot 生成）。

# error_log.details 的明细上限：与 failure_details 同款口径（MS ErrorLog 只展开头部几条，
# 完整分类计数在 groups，这里只取信息量最高的前若干条做明细，超出如实标注）。
ERROR_LOG_DETAIL_MAX = 5


class ReqRecord:
    """一条已发请求的最小事实：聚合 request_stats / error_log 的输入。

    kind ∈ success/failed/error（与 records 元组同义）；status 是 HTTP 状态码，error（连接/超时）
    时为 None；reason 是断言失败或异常原因（success 时 None）；bytes 是响应体字节数（取不到 0）。
    response_excerpt / req_bytes 是 0129 为错误样本与请求统计补齐的可选事实：旧调用方
    不传时保持空串 / 0，聚合输出里对应字段是空/0，不编造。
    """

    __slots__ = ("label", "method", "url", "kind", "elapsed_ms", "status", "reason", "bytes",
                 "response_excerpt", "req_bytes")

    def __init__(self, label: str, method: str, url: str, kind: str, elapsed_ms: float,
                 status: int | None, reason: str | None, nbytes: int, *,
                 response_excerpt: str = "", req_bytes: int = 0) -> None:
        self.label = label
        self.method = method
        self.url = url
        self.kind = kind
        self.elapsed_ms = elapsed_ms
        self.status = status
        self.reason = reason
        self.bytes = nbytes
        self.response_excerpt = response_excerpt
        self.req_bytes = req_bytes


def aggregate_request_stats(records: list[ReqRecord], total_seconds: float) -> list[dict[str, Any]]:
    """按 label（采样器名 / 单请求形态的 method+url）聚合，返回 0111 文档形状数组。

    空 records → 空列表（「这次没产出请求级明细」与「按秒桶照常画」分开说，NULL 语义在列上）。
    throughput = 该 label 成功+失败+异常总数 / 窗口秒数；error_rate = 非成功 / 该 label 总数。
    0129 补 status_counts（按 HTTP 状态码分桶，null 记 error），供报告 ResponseCode 图。
    """
    by_label: dict[str, list[ReqRecord]] = {}
    order: list[str] = []
    for r in records:
        if r.label not in by_label:
            by_label[r.label] = []
            order.append(r.label)
        by_label[r.label].append(r)
    secs = max(0.001, float(total_seconds))
    out: list[dict[str, Any]] = []
    for label in order:
        rs = by_label[label]
        n = len(rs)
        ok = [r.elapsed_ms for r in rs if r.kind == "success"]
        s_ok = sum(1 for r in rs if r.kind == "success")
        s_failed = sum(1 for r in rs if r.kind == "failed")
        s_error = sum(1 for r in rs if r.kind == "error")
        bad = s_failed + s_error
        ok_sorted = sorted(ok)
        status_counts: dict[str, int] = {}
        for r in rs:
            key = str(r.status) if r.status is not None else "error"
            status_counts[key] = status_counts.get(key, 0) + 1
        out.append({
            "label": label, "method": rs[0].method, "url": rs[0].url,
            "total": n, "success": s_ok, "failed": s_failed, "error": s_error,
            "error_rate": bad / n if n else 0.0,
            "avg_ms": sum(ok) / len(ok) if ok else 0.0,
            "min_ms": ok_sorted[0] if ok_sorted else 0.0,
            "max_ms": ok_sorted[-1] if ok_sorted else 0.0,
            "p50_ms": percentile(ok_sorted, 0.50), "p90_ms": percentile(ok_sorted, 0.90),
            "p95_ms": percentile(ok_sorted, 0.95), "p99_ms": percentile(ok_sorted, 0.99),
            "throughput": n / secs,
            "req_bytes": sum(r.req_bytes for r in rs),
            "resp_bytes": sum(r.bytes for r in rs),
            "status_counts": status_counts,
        })
    return out


def build_error_log(records: list[ReqRecord]) -> dict[str, Any]:
    """失败原因聚合（0111 文档形状）：groups 按「kind + 原因/状态」分类计数，top 取前 5，
    details 是头部明细。无失败 → groups/top/details/samples 全空（空列表，不是编造的 0%）。

    分类键：断言失败按 reason 文本（同一条断言失败归一组）；请求异常按「异常类型: 原因」；
    无 reason 的 failed（理论上不该有）兜底按 status。分组按计数降序、同计数按首次出现序。
    0129 补 samples：失败样本的请求/响应摘要（响应体头部 200 字，由执行侧传入，
    没有摘要时响应段为 null——不编造请求响应）。
    """
    fails = [r for r in records if r.kind != "success"]
    groups: list[dict[str, Any]] = []
    gindex: dict[str, dict[str, Any]] = {}
    for r in fails:
        if r.kind == "error":
            gkey = f"请求异常：{r.reason or "连接/超时"}"
            kind_label = "请求异常"
        else:
            gkey = f"断言失败：{r.reason or "未知"}"
            kind_label = "断言失败"
        g = gindex.get(gkey)
        if g is None:
            g = {"group": gkey, "kind": kind_label, "count": 0,
                 "status": r.status, "label": r.label, "method": r.method, "url": r.url}
            gindex[gkey] = g
            groups.append(g)
        g["count"] += 1
    groups.sort(key=lambda g: g["count"], reverse=True)
    top = groups[:ERROR_LOG_DETAIL_MAX]
    details: list[dict[str, Any]] = []
    samples: list[dict[str, Any]] = []
    for i, r in enumerate(fails[:ERROR_LOG_DETAIL_MAX], 1):
        details.append({"no": i, "kind": r.kind, "reason": r.reason or "未知错误",
                        "label": r.label, "method": r.method, "url": r.url,
                        "status": r.status, "sample": r.reason or ""})
        samples.append({
            "no": i, "kind": r.kind, "label": r.label, "reason": r.reason or "未知错误",
            "status": r.status,
            "request": {"method": r.method, "url": r.url},
            "response": ({"status": r.status, "excerpt": r.response_excerpt}
                         if r.response_excerpt else None),
        })
    return {"groups": groups, "top": top, "details": details, "samples": samples}


def _plan_snapshot(plan: RunPlan, advanced_config: dict | None = None) -> dict[str, Any]:
    """JMX/场景形态的 config_snapshot（0111）：本次执行的池/采样器配置副本。

    execute_plan 不接 PerfCase（契约 1：执行核不 import ORM），快照只能从 RunPlan 自取——
    线程组名/线程数/爬坡/时长/循环/采样器清单。改过用例再回看旧报告对不上当时配置的
    问题，靠这份生成时刻副本兜住（与 services._config_snapshot 同一口径，只是数据源不同）。
    0129 追加每组运行模式/迭代/RPS/阶梯与全局串行/自动停止；advanced_config 里的
    granularity/timeout/params 等进快照，报告配置页签可只读展示。
    """
    out: dict[str, Any] = {
        "source": "jmx_or_scenario",
        "pools": [
            {"name": p.name, "threads": int(p.threads), "ramp_seconds": float(p.ramp_seconds),
             "duration_seconds": int(p.duration_seconds), "loops": int(p.loops),
             "on_sample_error": p.on_sample_error,
             "mode": p.mode, "iterations": p.iterations,
             "step_seconds": float(p.step_seconds),
             "rps_limit": p.rps_limit,
             "samplers": [{"name": s.name, "method": s.method, "url": s.url,
                           "think_ms": int(s.think_ms)} for s in p.samplers]}
            for p in plan.pools
        ],
        "serialize_threadgroups": bool(plan.serialize_threadgroups),
        "autostop_threadgroups": bool(plan.autostop_threadgroups),
        "reaches_duration": float(plan.reaches_duration),
    }
    if advanced_config:
        out["advanced_config"] = dict(advanced_config)
    return out


# ── 翻译层：解析快照 → 执行计划 ──────────────────────────────────────────────

class PlanSampler(BaseModel):
    name: str
    method: str = "GET"
    url: str = ""
    headers: list[list[str]] = Field(default_factory=list)
    body: dict[str, Any] = Field(default_factory=lambda: {"type": "none", "content": None})
    think_ms: int = 0
    assertions: list[dict] = Field(default_factory=list)
    variables: list[str] = Field(default_factory=list)


class PlanPool(BaseModel):
    name: str
    threads: int
    ramp_seconds: float
    duration_seconds: int
    # -1 = 无限循环（JMeter continue_forever），只被 duration 窗口截停；>0 = 每个 worker
    # 跑满 loops 轮迭代即退出。loops 与 duration 同时设置时**谁先到谁生效**（JMeter 同口径）。
    loops: int = -1
    # 组级失败样本策略（词表 jmx_schemas.ON_SAMPLE_ERRORS，五值语义见 execute_plan 注释）。
    # 老快照没这一键 → 默认 continue，与列的 server_default 同口径。
    on_sample_error: OnSampleError = "continue"
    # ── 0129 负载配置（对齐 MS PerformancePressureConfig；老快照缺键全部落到下面默认，
    #    行为与既有逐字一致） ──
    # mode=DURATION（按窗口，原行为）| ITERATION（每 worker 跑满 iterations 轮）。
    mode: str = "DURATION"
    iterations: int | None = None       # mode=ITERATION 时每 worker 轮数
    step_seconds: float = 0             # 阶梯爬坡：每 step_seconds 起一批线程（0=线性）
    iterate_ramp_up_seconds: float = 0  # ITERATION 模式的爬坡秒数（0=用 ramp_seconds）
    rps_limit: float | None = None      # 组级总 RPS 上限（None=不限）
    samplers: list[PlanSampler]


class PlanDataset(BaseModel):
    name: str
    basename: str = ""
    columns: list[str] = Field(default_factory=list)
    rows: list[list[str]] = Field(default_factory=list)
    recycle: bool = True
    # 0129 CSV 高级选项：读尽停线程（false=保持末行，既有行为）；共享模式 thread/all/group。
    stop_thread: bool = False
    share_mode: str = "thread"
    csv_split: bool = False             # 仅记录（单进程引擎无 JMeter CSV 分片文件语义）


class RunPlan(BaseModel):
    pools: list[PlanPool] = Field(default_factory=list)
    datasets: list[PlanDataset] = Field(default_factory=list)
    # 0129 全局负载选项：线程组串行 / 自动停止（某组跑完后再等 reaches_duration 秒收停其余组）。
    serialize_threadgroups: bool = False
    autostop_threadgroups: bool = False
    reaches_duration: float = 0

    def columns(self) -> set[str]:
        out: set[str] = set()
        for d in self.datasets:
            out.update(d.columns)
        return out


class _DatasetView:
    """执行期数据集视图：列名 → 列下标 + 行。行分配语义见模块头。

    0129：share_mode=thread 走既有按 worker/iteration 的行分配（老行为逐字不变）；
    all/group 走游标（cursor）分配：all 全局共享一份游标，group 每个线程组池一份游标。
    stop_thread=true 且 recycle=false 时读尽返回 None 并在 exhausted 标志上置位
    （调用方据此结束当前 worker —— JMeter CSVDataSet stopThread 语义）。
    """

    def __init__(self, d: PlanDataset):
        self.name = d.name
        self.columns = d.columns
        self.rows = d.rows
        self.recycle = d.recycle
        self.stop_thread = d.stop_thread
        self.share_mode = d.share_mode
        self.csv_split = d.csv_split
        self.index = {c: i for i, c in enumerate(d.columns)}

    def row_for(self, worker: int, iteration: int) -> list[str] | None:
        n = len(self.rows)
        if n == 0:
            return None
        idx = (worker % n) + iteration
        if idx < n:
            return self.rows[idx]
        if self.recycle:
            return self.rows[idx % n]
        if self.stop_thread:
            return None  # 读尽且 stopThread：调用方结束该 worker
        return self.rows[-1]  # 不回收且读尽：保持末行值（JMeter 语义）

    def row_at_cursor(self, cursor: int) -> list[str] | None:
        n = len(self.rows)
        if n == 0:
            return None
        if cursor < n:
            return self.rows[cursor]
        if self.recycle:
            return self.rows[cursor % n]
        if self.stop_thread:
            return None
        return self.rows[-1]


def render(template: str, values: dict[str, str]) -> str:
    """${var} 渲染：命中数据集列 → 行值；否则空串（模块头口径）。"""
    if "${" not in template:
        return template
    out = template
    for k, v in values.items():
        out = out.replace("${" + k + "}", v)
    # 剩余的 ${...}（无数据集列命中）置空：与审计里 Arguments"按空串处理"同一口径
    import re
    return re.sub(r"\$\{[^{}]*\}", "", out)


def build_run_plan(thread_groups: list[dict], csv_entries: list[dict],
                   csv_bytes: dict[str, bytes] | None = None,
                   *, default_domain: str | None = None,
                   env_vars: dict[str, str] | None = None,
                   load_config: dict | None = None,
                   advanced_config: dict | None = None) -> RunPlan:
    """thread_groups/csv_files（DB 快照 JSON）+ CSV 字节 → RunPlan。

    csv_bytes：{file_id → 原始字节}，由调用方（services）经 filelib 读好传入；
    本函数纯翻译：解析 CSV 行、钉列、校验每个 ${var} 有数据集列接得住。
    default_domain / env_vars 来自绑定环境（可选）：前者给 JMX 里只写了路径的
    sampler 补主机，后者让 ${base_url} 这类环境变量通过列校验、并在执行期参与渲染。
    load_config / advanced_config（0129 可空）：负载全局选项（串行/自动停止/组级覆盖）
    与 CSV 高级选项；缺省/None 时逐字走既有翻译（老快照、老调用方零变化）。
    """
    lc = load_config or {}
    adv = advanced_config or {}
    csv_cfgs = adv.get("csv_configs") or {}
    csv_bytes = csv_bytes or {}
    datasets: list[PlanDataset] = []
    for entry in csv_entries or []:
        name = str(entry.get("name") or "数据集")
        basename = str(entry.get("basename") or "")
        # 高级配置按数据集名或文件名（不含目录）对齐 CSV 选项；两套都没配 → 沿用默认。
        cfg = csv_cfgs.get(name) or find_csv_cfg(csv_cfgs, basename)
        cols = [str(c) for c in (entry.get("columns") or [])]
        rows: list[list[str]] = []
        data = csv_bytes.get(str(entry.get("file_id") or ""))
        if data is None:
            raise ApiError("validation_error", f"CSV 数据集「{name}」的内容不可用（file_id 缺失或文件已删）",
                           422, {"dataset": name})
        if len(data) > CSV_MAX_BYTES:
            raise ApiError("validation_error",
                           f"CSV 数据集「{name}」超过 {CSV_MAX_BYTES // (1024 * 1024)}MB 上限", 422,
                           {"dataset": name})
        text = None
        for enc in ("utf-8-sig", "gbk"):
            try:
                text = data.decode(enc)
                break
            except UnicodeDecodeError:
                continue
        if text is None:
            raise ApiError("validation_error", f"CSV 数据集「{name}」编码无法识别（试了 utf-8/gbk）",
                           422, {"dataset": name})
        import csv as _csv
        import io as _io
        try:
            parsed = [r for r in _csv.reader(_io.StringIO(text)) if r]
        except _csv.Error as exc:
            raise ApiError("validation_error", f"CSV 数据集「{name}」解析失败：{exc}", 422,
                           {"dataset": name}) from exc
        has_header = bool(cfg.get("csv_has_header", entry.get("has_header", True)))
        if has_header and cols and parsed and parsed[0] and \
                [c.strip() for c in parsed[0]] == cols:
            parsed = parsed[1:]  # 首行是表头（与列名一致才剥；不一致说明 JMX 声明优先，保留全部行）
        for r in parsed:
            if len(r) < len(cols):
                raise ApiError("validation_error",
                               f"CSV 数据集「{name}」有行只有 {len(r)} 列（声明 {len(cols)} 列）", 422,
                               {"dataset": name, "row_preview": r[:3]})
            rows.append([c.strip() for c in r[:len(cols)]])
        recycle = bool(cfg["recycle"]) if "recycle" in cfg else entry.get("recycle", True) is not False
        datasets.append(PlanDataset(name=name, basename=basename,
                                    columns=cols, rows=rows,
                                    recycle=recycle,
                                    stop_thread=bool(cfg.get("stop_thread", False)),
                                    share_mode=str(cfg.get("share_mode") or "thread"),
                                    csv_split=bool(cfg.get("csv_split", False))))
    # load_config.groups 按组名覆盖快照里的压力参数（MS 压力页签：形状仍在 JMX/场景快照，
    # 并发/模式/RPS 等可逐组编辑）。覆盖白名单与 schemas.LoadGroupIn 同源。
    by_name: dict[str, dict] = {}
    for g in (lc.get("groups") or []):
        if isinstance(g, dict) and g.get("name"):
            by_name[str(g["name"])] = g
    pools: list[PlanPool] = []
    for g in thread_groups or []:
        raw_ose = str(g.get("on_sample_error") or "continue")
        ov = by_name.get(str(g.get("name") or ""), {})
        mode = str(ov.get("mode") or g.get("mode") or "DURATION").upper()
        if mode not in ("DURATION", "ITERATION"):
            mode = "DURATION"
        iterations = ov.get("iterations", g.get("iterations"))
        if mode == "ITERATION":
            iterations = int(iterations) if iterations is not None else 1
        else:
            iterations = int(iterations) if iterations is not None else None
        rps_enabled = bool(ov.get("rps_limit_enable", g.get("rps_limit_enable", False)))
        rps_raw = ov.get("rps_limit", g.get("rps_limit"))
        rps_limit = float(rps_raw) if rps_enabled and rps_raw else None
        ose = str(ov.get("on_sample_error") or raw_ose)
        pools.append(PlanPool(
            name=str(g.get("name") or "线程组"),
            threads=int(ov.get("threads") if ov.get("threads") is not None else (g.get("threads") or 1)),
            ramp_seconds=float(ov.get("ramp_seconds") if ov.get("ramp_seconds") is not None
                               else (g.get("ramp_seconds") or 0)),
            duration_seconds=int(ov.get("duration_seconds") if ov.get("duration_seconds") is not None
                                 else (g.get("duration_seconds") or 1)),
            # loops 快照里可能是 int/None/数字串；缺键 = 无限（老快照与 from_scenario 都缺省 -1）。
            loops=int(g.get("loops") if g.get("loops") is not None else -1),
            # 快照正常由 jmx 解析归一化过（词表外值在解析层已折 continue 并在审计里说明）；
            # 手改库等极端情况在这里兜底为 continue——执行层不猜词表外语义。
            on_sample_error=ose if ose in ON_SAMPLE_ERRORS else "continue",  # type: ignore[arg-type]
            mode=mode,
            iterations=iterations,
            step_seconds=float(ov.get("step_seconds", g.get("step_seconds")) or 0),
            iterate_ramp_up_seconds=float(ov.get("iterate_ramp_up_seconds",
                                                 g.get("iterate_ramp_up_seconds")) or 0),
            rps_limit=rps_limit,
            samplers=[PlanSampler.model_validate({
                "name": s.get("name"), "method": s.get("method", "GET"), "url": s.get("url", ""),
                "headers": [list(h) for h in (s.get("headers") or [])],
                "body": dict(s.get("body") or {"type": "none", "content": None}),
                "think_ms": int(s.get("think_ms") or 0),
                "assertions": [dict(a) for a in (s.get("assertions") or [])],
                "variables": [str(v) for v in (s.get("variables") or [])],
            }) for s in (g.get("samplers") or [])]))
    plan = RunPlan(pools=pools, datasets=datasets,
                   serialize_threadgroups=bool(lc.get("serialize_threadgroups", False)),
                   autostop_threadgroups=bool(lc.get("autostop_threadgroups", False)),
                   reaches_duration=float(lc.get("reaches_duration") or 0))
    # 环境域名只补「JMX 里只写了路径」的 sampler；绝对地址/模板原样（与 API 同一条尺子）。
    if default_domain:
        for p in plan.pools:
            for s in p.samplers:
                if s.url and not s.url.startswith(("http://", "https://")) and "${" not in s.url:
                    s.url = apply_domain(s.url, [["", default_domain]], [])
    _validate_plan(plan, extra_cols=set((env_vars or {}).keys()))
    return plan


def find_csv_cfg(mapping: dict, key: str) -> dict:
    """按 basename 找 CSV 高级配置（大小写不敏感）；找不到回空 dict（= 全走默认）。"""
    if not key:
        return {}
    low = key.lower()
    for k, v in mapping.items():
        if str(k).lower() == low and isinstance(v, dict):
            return v
    return {}


def _validate_plan(plan: RunPlan, *, extra_cols: set[str] | None = None) -> None:
    """执行前最后一道闸：域名齐不齐、${var} 有没有数据集列接得住。

    extra_cols = 环境变量键：JMX 里引用 ${base_url} 这类环境变量时，不该再被
    「没有数据集列接得住」拦下——它的来源是环境层，不是 CSV。
    """
    cols = set(plan.columns()) | set(extra_cols or ())
    missing: dict[str, list[str]] = {}
    for p in plan.pools:
        if not p.samplers:
            raise ApiError("validation_error", f"线程组「{p.name}」没有任何 HTTP 请求，跑起来也是空转", 422,
                           {"pool": p.name})
        for s in p.samplers:
            if not s.url.startswith(("http://", "https://", "${")):
                raise ApiError("validation_error",
                               f"请求「{s.name}」的 URL「{s.url}」缺域名：请在 JMX 里填域名或配 HTTP 请求默认值",
                               422, {"sampler": s.name})
            unresolved = [v for v in s.variables if v not in cols]
            if unresolved:
                missing[s.name] = unresolved
    if missing:
        raise ApiError("conflict", "请求引用的变量没有数据集列接得住（提供对应 CSV 或在 JMX 里删掉引用）",
                       409, {"missing": missing})


# ── 执行层：RunPlan → 与 run_load 同形状的指标 dict ─────────────────────────

def _request_kwargs(s: PlanSampler, values: dict[str, str],
                    env_headers: list | None = None) -> dict[str, Any]:
    kwargs: dict[str, Any] = {}
    own = list(pair_rows(s.headers))
    own_keys = {str(k).lower() for k, _ in own}
    hdrs = {render(str(k), values): render(str(v), values)
            for k, v in (env_headers or []) if str(k).lower() not in own_keys}
    hdrs.update({render(k, values): render(v, values) for k, v in own})
    if hdrs:
        kwargs["headers"] = hdrs
    body = dict(s.body or {})
    typ, content = body.get("type", "none"), body.get("content")
    if content:
        content = render(str(content), values)
        if typ == "json":
            try:
                kwargs["json"] = json.loads(content)
            except (ValueError, TypeError):
                kwargs["content"] = content
        elif typ == "form":
            try:
                kwargs["data"] = json.loads(content)
            except (ValueError, TypeError):
                kwargs["content"] = content
        else:
            kwargs["content"] = content
    return kwargs


# 外部停止的轮询粒度（秒）：500ms 兼顾「点停止立刻生效」与「别把 Redis/取消信号源打爆」。
# 依据：场景引擎的 sleep 取消检查同款粒度（scenario/engine/handlers.py:83 §8.2）。
EXTERNAL_STOP_POLL_S = 0.5


class ExternalStopWatcher:
    """把「外部停止信号」桥进引擎内部的 stop_all 事件（优雅停语义）。

    压测是长任务（可达 duration 上限），停止指令来自进程外（另一 HTTP 请求写取消旗标）。
    引擎内部只有 asyncio.Event，看不见外部信号；本类起一个后台任务按 EXTERNAL_STOP_POLL_S
    的节奏轮询 stop_signal（可 await 的无参回调，返回 True = 该停了），一旦为真就**置位调用方
    的 stop_all**——worker 的既有检查点（轮顶 / think 前 / 记录闸）与既有等待
    （wait_for(stop_all.wait(), …)）自然收敛，无需在等待点再合成第二条事件。

    为什么直接置位 stop_all 而不是自持一条 event 让调用方等两条：外部停止就是 stoptest
    （优雅停），stop_now 保持 False，记录闸语义不变；而等待点若改成等两条事件，Python 3.12
    的 asyncio.wait 超时既不抛 TimeoutError 也不取消未决 Future（实测），会每轮漏一个桥任务。
    置位 stop_all 让所有等待点零改动，是唯一不漏任务的做法。

    信号异常 = 不停：取消信号源（Redis）抖动不该误杀一场正跑着的压测，宁可多跑几轮。
    stop() 取消本任务并吞掉 CancelledError；用 async with 保证退出路径必调 stop()。
    """

    def __init__(self, stop_signal, stop_all: asyncio.Event) -> None:
        self._signal = stop_signal
        self._stop_all = stop_all
        self._task: asyncio.Task | None = None

    async def _loop(self) -> None:
        while True:
            try:
                if await self._signal():
                    self._stop_all.set()
                    return
            except Exception:  # noqa: BLE001  信号源异常 = 不停（见类 docstring）
                pass
            await asyncio.sleep(EXTERNAL_STOP_POLL_S)

    def start(self) -> None:
        if self._task is None:
            self._task = asyncio.get_running_loop().create_task(self._loop())

    async def stop(self) -> None:
        if self._task is not None:
            self._task.cancel()
            try:
                await self._task
            except (asyncio.CancelledError, Exception):  # noqa: BLE001
                pass
            self._task = None

    async def __aenter__(self) -> ExternalStopWatcher:
        self.start()
        return self

    async def __aexit__(self, *exc) -> None:
        await self.stop()


def _http_timeout(timeout_ms: int, connect_timeout_ms: int | None,
                  response_timeout_ms: int | None) -> httpx.Timeout:
    """0129 高级配置的连接/响应超时 → httpx.Timeout。

    语义：connect_timeout_ms > 0 覆盖连接超时；response_timeout_ms > 0 覆盖读写超时；
    缺省或 0（MS 的 min=0 表示未启用）时沿用用例既有 timeout_ms —— 老用例零行为变化。
    """
    base = max(timeout_ms / 1000.0, 0.001)
    conn = connect_timeout_ms / 1000.0 if connect_timeout_ms and connect_timeout_ms > 0 else base
    resp = response_timeout_ms / 1000.0 if response_timeout_ms and response_timeout_ms > 0 else base
    return httpx.Timeout(connect=max(conn, 0.001), read=max(resp, 0.001),
                         write=max(resp, 0.001), pool=max(conn, 0.001))


def normalize_bindings(domain_bind: list | None) -> list[tuple[str, str]]:
    """高级配置 domain_bind（[{domain, ip, enable}]）→ [(domain_lower, ip)]。

    只收 enable 为真且 domain/ip 都非空的行；重复域名取第一条（校验层已拒绝重名）。
    """
    out: list[tuple[str, str]] = []
    seen: set[str] = set()
    for row in domain_bind or []:
        if isinstance(row, dict):
            if row.get("enable") is False:
                continue
            dom = str(row.get("domain") or "").strip().lower()
            ip = str(row.get("ip") or "").strip()
        elif isinstance(row, (list, tuple)) and len(row) >= 2:
            dom, ip = str(row[0]).strip().lower(), str(row[1]).strip()
        else:
            continue
        if dom and ip and dom not in seen:
            seen.add(dom)
            out.append((dom, ip))
    return out


def apply_domain_bind(url: str, bindings: list[tuple[str, str]] | None
                      ) -> tuple[str, str | None]:
    """DNS 域名绑定：把 URL 主机名替换成绑定 IP，并返回原 Host 头。

    只改 netloc 的主机位（保留端口/路径/查询）；返回的 host 用于显式发 Host 头。
    说明：HTTPS 下 TLS SNI/证书校验仍按 URL 主机（IP）走，与 JMeter 的 DNS 绑定同样
    不保证证书按原域名通过——这是网络层的客观事实，不在此伪造。
    """
    if not url or not bindings:
        return url, None
    from urllib.parse import urlsplit, urlunsplit
    try:
        parts = urlsplit(url)
    except ValueError:
        return url, None
    host = (parts.hostname or "").lower()
    if not host:
        return url, None
    for dom, ip in bindings:
        if host == dom:
            netloc = ip + ((":" + str(parts.port)) if parts.port else "")
            if parts.username:
                cred = parts.username + ((":" + parts.password) if parts.password else "") + "@"
                netloc = cred + netloc
            return urlunsplit((parts.scheme, netloc, parts.path, parts.query, parts.fragment)), host
    return url, None


def custom_code_reason(status: int | None, custom_http_codes: list[int] | None) -> str | None:
    """0129 自定义响应码：配了非空表且响应状态不在表内 → 判失败原因（空表 = 不启用）。"""
    if not custom_http_codes or status is None:
        return None
    if status in custom_http_codes:
        return None
    return ("状态码 " + str(status) + " 不在自定义响应码表（"
            + ",".join(str(c) for c in custom_http_codes) + "）")


def ramp_offset(idx: int, conc: int, ramp: float, step: float = 0) -> float:
    """线程 idx 的启动延迟（秒）。

    step<=0：既有线性错峰 ramp*idx/conc（老行为逐字不变）。
    step>0：每 step 秒起一批，批大小 = ceil(conc*step/ramp) —— n 批覆盖 ramp 时长、
    向上取整保证每批至少 1 个线程且 n*batch >= conc（推导口径，不是拍脑袋的数）。
    """
    if ramp <= 0 or conc <= 0:
        return 0.0
    if step and step > 0:
        batch = max(1, math.ceil(conc * step / ramp))
        return min(ramp, (idx // batch) * step)
    return ramp * idx / conc


def _request_bytes(kwargs: dict[str, Any]) -> int:
    """请求体字节数的诚实估算：有 content/str 就 utf-8 长度，json/data 走 json 序列化。"""
    if "content" in kwargs and isinstance(kwargs.get("content"), (str, bytes)):
        v = kwargs["content"]
        return len(v) if isinstance(v, bytes) else len(v.encode("utf-8"))
    for key in ("json", "data"):
        if isinstance(kwargs.get(key), (dict, list)):
            try:
                return len(json.dumps(kwargs[key], ensure_ascii=False).encode("utf-8"))
            except (TypeError, ValueError):
                return 0
    return 0


async def execute_plan(plan: RunPlan, *, transport: httpx.AsyncBaseTransport | None = None,
                       _client: httpx.AsyncClient | None = None,
                       timeout_ms: int = 10000,
                       env_vars: dict[str, str] | None = None,
                       env_headers: list | None = None,
                       default_domain: str | None = None,
                       stop_signal: Callable[[], Awaitable[bool]] | None = None,
                       connect_timeout_ms: int | None = None,
                       response_timeout_ms: int | None = None,
                       granularity: int = 1,
                       custom_http_codes: list[int] | None = None,
                       domain_bind: list[dict] | None = None,
                       case_params: dict[str, str] | None = None,
                       advanced_config: dict | None = None) -> dict[str, Any]:
    """多池并发执行；返回 run_load 同形状指标 + failure_details（模块头口径）。

    池间并发（JMeter 默认行为：线程组并行跑），池内 threads 个 worker 错峰启动、
    每轮按 samplers 顺序各发一次请求、请求后 sleep think_ms；全局 deadline = 各池自身
    duration。记录带完成秒桶（全局起点对齐，空桶保留）。

    **终止条件（loops × duration，谁先到谁生效——JMeter 同口径）**：
    - `duration_seconds`：窗口截止，到点即停（原行为）。
    - `loops > 0`：每个 worker 完成 loops 轮迭代后自己退出，不再开新一轮。
    - `loops == -1`（continue_forever）：只被 duration 截停（原行为）。
    - 两者同时设置：迭代数先到 loops 或时间先到 deadline，任一满足即停，互不等待。
    - 0129：pool.mode == "ITERATION" 时以 pool.iterations 作为轮数上限（duration 仍是安全窗口）。

    **0129 压力配置**：serialize_threadgroups=true 时各池顺序跑（总桶长按各池时长之和铺）；
    autostop_threadgroups=true 时首个池跑完后等 reaches_duration 秒收停其余池；
    rps_limit 是池级总速率上限（令牌间隔 1/rps_limit，跨池内所有 worker 共享）；
    step_seconds>0 时爬坡按阶梯启动；connect/response 超时进 httpx.Timeout；
    custom_http_codes 非空时不在表内的状态码判 failed；domain_bind 把域名换成 IP 并带 Host 头；
    granularity 是采样桶宽（秒，默认 1 = 既有逐秒桶）。

    **失败样本策略五语义**（词表 jmx_schemas.ON_SAMPLE_ERRORS；组级，取自快照；
    某 worker 一轮里多条 sampler 连续失败时按"最先提出的诉求"生效——已经触发的全局/
    线程级停不会后来者居上）。一个"失败"= kind != success（断言 failed 与连接 error 同权）：
    - continue：记失败，本轮剩余 sampler 照发、下一轮照开（= 历史行为，异常从不中断整场）。
    - startnextloop：本轮该 worker 剩余 sampler 全部放弃，直接进下一轮
      （JMeter 的"跳到下一循环"，跳过的是本轮后续采样器，不是整轮）。
    - stopthread：当前 worker（= JMeter 的一个线程）立即结束；同场其他 worker、其他池不受影响。
    - stoptest：**优雅**全局停。置位后：没有任何 sampler 会在检查点之后再被发出；
      已在途的 sampler 自然跑完、正常记录；各 worker 在下一个检查点（开新轮前 / 本轮
      sampler 循环顶 / think 前）收敛退出。
    - stoptestnow：**立即**全局停。置位后没有任何 sampler 会在置位后启动；已在途的 sampler
      无法收回，跑完后**结果不进报表**（直接丢弃）——这正是与 stoptest 的可观测区别：
      优雅停记录在途请求的结果，立即停在触发那一刻之后完成的结果一律不算数。
      触发停的那条失败样本本身照常记录（它是既成事实，JMeter 报表也留着它）。
      think 不睡、各 worker 到检查点即退。
    """
    views = [(_DatasetView(d), d.columns) for d in plan.datasets]
    g = max(1, int(granularity or 1))
    if plan.serialize_threadgroups:
        total_dur = max(1, sum(p.duration_seconds for p in plan.pools))
    else:
        total_dur = max((p.duration_seconds for p in plan.pools), default=1)
    n_buckets = max(1, math.ceil(total_dur / g))
    timeout_s = max(timeout_ms / 1000.0, 0.001)
    bindings = normalize_bindings(domain_bind)
    codes = list(custom_http_codes or [])
    base_vals: dict[str, str] = dict(env_vars or {})
    if case_params:
        base_vals.update(case_params)
    # record = (bucket, elapsed_ms, kind, nbytes, worker_key)
    records: list[tuple[int, float, str, int, str]] = []
    failures: list[tuple[int, str, int, int, str]] = []
    req_records: list[ReqRecord] = []
    cursors: dict[tuple[int, str], int] = {}
    lock = asyncio.Lock()
    cursor_lock = asyncio.Lock()
    start = time.monotonic()
    stop_all = asyncio.Event()
    stop_now = False
    ext_stop = ExternalStopWatcher(stop_signal, stop_all) if stop_signal is not None else None
    if ext_stop is not None:
        ext_stop.start()

    def request_stop(policy: str) -> None:
        nonlocal stop_now
        if policy == "stoptestnow":
            stop_now = True
        stop_all.set()

    async def values_for(worker: int, iteration: int, pool_idx: int
                         ) -> tuple[dict[str, str], bool]:
        """本轮变量 + 是否触发 stopThread（CSV 读尽且 stop_thread=true）。"""
        vals: dict[str, str] = dict(base_vals)
        stop_me = False
        for view, cols in views:
            if view.share_mode in ("all", "group") and not view.csv_split:
                scope = 0 if view.share_mode == "all" else pool_idx + 1
                async with cursor_lock:
                    cur = cursors.get((scope, view.name), 0)
                    cursors[(scope, view.name)] = cur + 1
                row = view.row_at_cursor(cur)
            else:
                row = view.row_for(worker, iteration)
            if row is None:
                if view.stop_thread:
                    stop_me = True
                continue
            for c in cols:
                i = view.index.get(c)
                if i is not None and i < len(row):
                    vals[c] = row[i]
        return vals, stop_me

    owns_client = _client is None
    client = _client or httpx.AsyncClient(
        transport=transport,
        timeout=_http_timeout(timeout_ms, connect_timeout_ms, response_timeout_ms),
        trust_env=False)
    try:
        async def run_pool(pool: PlanPool, pool_idx: int) -> None:
            pstart = time.monotonic()
            dur = pool.duration_seconds
            stop = pstart + dur
            conc = max(pool.threads, 1)
            if pool.mode == "ITERATION":
                ramp = max(0.0, pool.iterate_ramp_up_seconds or pool.ramp_seconds)
                max_iters: int | None = max(int(pool.iterations or 0), 0)
            else:
                ramp = max(0.0, pool.ramp_seconds)
                max_iters = None
            loops = pool.loops
            policy = pool.on_sample_error
            step = max(0.0, float(pool.step_seconds or 0))
            pace_lock = asyncio.Lock()
            next_slot = [pstart]

            async def pace() -> bool:
                if not pool.rps_limit or pool.rps_limit <= 0:
                    return True
                async with pace_lock:
                    now = time.monotonic()
                    slot_t = max(now, next_slot[0])
                    next_slot[0] = slot_t + 1.0 / float(pool.rps_limit)
                    wait = slot_t - now
                if wait > 0:
                    left = stop - time.monotonic()
                    if left <= 0:
                        return False
                    try:
                        await asyncio.wait_for(stop_all.wait(), min(wait, left))
                    except TimeoutError:
                        pass
                return not stop_all.is_set() and time.monotonic() < stop

            async def worker(idx: int) -> None:
                allowed_at = pstart + ramp_offset(idx, conc, ramp, step)
                iteration = 0
                while True:
                    # 检查点 1：开新轮之前——全局停（含外部停置位）/ 窗口截止 / 轮数上限。
                    if stop_all.is_set():
                        return
                    now = time.monotonic()
                    if now >= stop:
                        return
                    if max_iters is not None:
                        if iteration >= max_iters:
                            return
                    elif loops != -1 and iteration >= max(loops, 0):
                        # **只认 -1 这一个无限哨兵**（jmx.py 的 continue_forever 就产 -1）。
                        # 不许写成 `if loops > 0`：解析层对 loops 不做钳制（脏值真能走到这里），
                        # 非哨兵的非正值一律按"没有轮次可跑"就地收口。
                        return
                    if now < allowed_at:
                        try:
                            await asyncio.wait_for(stop_all.wait(), min(allowed_at - now, stop - now))
                        except TimeoutError:
                            pass
                        continue
                    values, stop_me = await values_for(idx, iteration, pool_idx)
                    if stop_me:
                        return
                    for s in pool.samplers:
                        # 检查点 2：本轮 sampler 循环顶（stoptest 的"在途跑完、新请求不发"
                        # 正是靠这里 + 记录前的全局停检实现的）。
                        if stop_all.is_set():
                            return
                        if time.monotonic() >= stop:
                            break
                        if not await pace():
                            return
                        url = render(s.url, values)
                        if default_domain and url and not url.startswith(("http://", "https://")):
                            # 模板渲染后才暴露出的相对路径（如 ${base_url} 没配）也要补域名，
                            # 否则请求会以相对 URL 发出去，httpx 直接报错。
                            url = apply_domain(url, [["", default_domain]], [])
                        bound_host: str | None = None
                        if bindings:
                            url, bound_host = apply_domain_bind(url, bindings)
                        kwargs = _request_kwargs(s, values, env_headers)
                        if bound_host:
                            hdrs = dict(kwargs.get("headers") or {})
                            if not any(k.lower() == "host" for k in hdrs):
                                hdrs["Host"] = bound_host
                            kwargs["headers"] = hdrs
                        req_len = _request_bytes(kwargs)
                        t0 = time.monotonic()
                        kind, reason = "error", None
                        elapsed = 0.0
                        status: int | None = None
                        nbytes = 0
                        excerpt = ""
                        try:
                            resp = await client.request(s.method.upper(), url, **kwargs)
                            elapsed = (time.monotonic() - t0) * 1000
                            text = resp.text
                            status = resp.status_code
                            reason = assert_fail_reason(s.assertions, resp.status_code, resp.headers,
                                                        text, elapsed)
                            if reason is None:
                                reason = custom_code_reason(resp.status_code, codes)
                            kind = "failed" if reason else "success"
                            nbytes = len(resp.content) if resp.content else 0
                            if kind != "success":
                                excerpt = (text or "")[:200]
                        except Exception as exc:  # noqa: BLE001 连接/超时统一 error；是否中断按失败策略
                            elapsed = (time.monotonic() - t0) * 1000
                            kind, reason = "error", f"{type(exc).__name__}: {str(exc)[:160]}"
                        done = time.monotonic()
                        bucket = max(0, min(int((done - start) // g), n_buckets - 1))
                        # 记录闸：stoptestnow 已置位时才完成的在途请求——结果不进报表，直接退。
                        # 触发者自己不会误伤：stop_now 总是在"自己的记录已进表"之后才置位，
                        # 所以触发失败样本一定留表，只有"停之后才跑完的别人"被丢弃。
                        # stoptest（优雅）不走这道闸：在途结果照常进表，只在检查点收口。
                        if stop_now:
                            return
                        wkey = str(pool_idx) + ":" + str(idx)
                        async with lock:
                            records.append((bucket, elapsed, kind, nbytes, wkey))
                            req_records.append(ReqRecord(
                                s.name, s.method.upper(), url, kind, elapsed, status, reason,
                                nbytes, response_excerpt=excerpt, req_bytes=req_len))
                            if kind != "success":
                                failures.append((bucket, s.name, idx, iteration, reason or "未知错误"))
                        if kind != "success":
                            if policy in ("stoptest", "stoptestnow"):
                                request_stop(policy)
                                return  # 本 worker 没有在途了，收工；别人在检查点/记录闸收敛
                            if policy == "stopthread":
                                return  # 只结束这个 worker（线程），其他 worker 无感知
                            if policy == "startnextloop":
                                break  # 本轮剩余 sampler 放弃，直接进下一轮
                            # continue（含词表外兜底）：本轮剩余 sampler 照发，什么都不做
                        # 检查点 3 + think：think 是等待不是请求，被全局停叫醒就别再等
                        if s.think_ms > 0:
                            left = stop - time.monotonic()
                            if left <= 0:
                                break
                            try:
                                await asyncio.wait_for(stop_all.wait(), min(s.think_ms / 1000.0, left))
                            except TimeoutError:
                                pass
                            if stop_all.is_set():
                                return
                        else:
                            # think=0 时协作让出一次控制权：否则 MockTransport/极快响应下
                            # 事件循环不被让出，自动停止计时器与外部停止轮询永远排不上
                            # （同 run_load 的 sleep(0) 口径，不引入节流）。
                            await asyncio.sleep(0)
                    iteration += 1

            await asyncio.gather(*(worker(i) for i in range(conc)))

        if plan.serialize_threadgroups:
            # 串行：前一组跑完再起下一组（MS serialize_threadgroups）。
            for i, p in enumerate(plan.pools):
                await run_pool(p, i)
        elif plan.autostop_threadgroups and len(plan.pools) > 1:
            # 自动停止：首个线程组收工后再等 reaches_duration 秒，其余组到点被收停。
            tasks = [asyncio.create_task(run_pool(p, i)) for i, p in enumerate(plan.pools)]
            done, pending = await asyncio.wait(tasks, return_when=asyncio.FIRST_COMPLETED)
            for t in done:
                # 取一次结果：把子任务异常抛出来（不静默吞）
                t.result()
            delay = max(0.0, float(plan.reaches_duration or 0))
            if pending and delay > 0:
                try:
                    await asyncio.wait_for(stop_all.wait(), delay)
                except TimeoutError:
                    pass
            stop_all.set()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
        else:
            await asyncio.gather(*(run_pool(p, i) for i, p in enumerate(plan.pools)))
    finally:
        if ext_stop is not None:
            await ext_stop.stop()
        if owns_client:
            await client.aclose()

    actual = max(0.001, time.monotonic() - start)
    buckets: list[dict[str, Any]] = [
        {"second": i * g, "requests": 0, "success": 0, "failed": 0, "error": 0,
         "elapsed": [], "bytes": 0, "workers": set()}
        for i in range(n_buckets)]
    elapsed_all: list[float] = []
    counts = {"success": 0, "failed": 0, "error": 0}
    for bucket, ms, kind, nbytes, wkey in records:
        b = buckets[bucket]
        b["requests"] += 1
        b[kind] += 1
        b["elapsed"].append(ms)
        b["bytes"] += nbytes
        b["workers"].add(wkey)
        counts[kind] += 1
        elapsed_all.append(ms)
    total = len(records)
    sorted_all = sorted(elapsed_all)
    for b in buckets:
        n = b["requests"]
        el_sorted = sorted(b["elapsed"])
        b["rps"] = float(n) / g
        b["avg_ms"] = sum(b["elapsed"]) / n if n else 0.0
        b["p90_ms"] = percentile(el_sorted, 0.90) if el_sorted else 0.0
        b["response_bytes"] = b.pop("bytes")
        b["active_threads"] = len(b["workers"])
        b.pop("workers", None)
        b.pop("elapsed", None)
    avg = sum(elapsed_all) / total if total else 0.0
    err = counts["error"] + counts["failed"]
    if total == 0 or counts["success"] == 0:
        status = "error"
    elif err > 0:
        status = "failed"
    else:
        status = "passed"
    total_threads = sum(max(p.threads, 1) for p in plan.pools)
    details = [
        f"第{b}s 线程{w} 第{k}轮 「{s}」→ {r}" for (b, s, w, k, r) in failures[:FAILURE_DETAIL_MAX]]
    message = None
    if total == 0:
        message = "压测窗口内未发出任何请求"
    elif failures:
        head = f"失败样本定位（前 {len(details)} 条 / 共 {len(failures)} 条）："
        message = head + "；".join(details)
        if len(failures) > FAILURE_DETAIL_MAX:
            message += f"…（超出 {FAILURE_DETAIL_MAX} 条截断）"
    return {
        "status": status,
        "total_requests": total,
        "success": counts["success"],
        "failed": counts["failed"],
        "error": counts["error"],
        "avg_ms": avg,
        "min_ms": sorted_all[0] if sorted_all else 0.0,
        "max_ms": sorted_all[-1] if sorted_all else 0.0,
        "p50_ms": percentile(sorted_all, 0.50),
        "p90_ms": percentile(sorted_all, 0.90),
        "p95_ms": percentile(sorted_all, 0.95),
        "p99_ms": percentile(sorted_all, 0.99),
        "rps": total / actual,
        "error_rate": err / total if total else 0.0,
        "actual_seconds": actual,
        "samples": buckets,
        # 报告补齐的三样（0111）：request_stats 按采样器名聚合（多采样器用例看得出哪个慢），
        # error_log 按失败原因分类，config_snapshot 是本次执行的线程组/池配置副本。
        "request_stats": aggregate_request_stats(req_records, actual),
        "error_log": build_error_log(req_records),
        "config_snapshot": _plan_snapshot(plan, advanced_config),
        "error_message": message,
        "failure_details": details,
        "concurrency": total_threads,  # 汇总行并发：各池并发之和（_finish_run 取用）
        "duration_seconds": total_dur,
    }
