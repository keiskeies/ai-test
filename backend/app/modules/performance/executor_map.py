"""执行映射（G07/4.3）：JMX 解析结果 → 本进程 asyncio 并发池；翻译与执行分层。

**分层**：`build_run_plan()` 是纯翻译——把 `perf_case.thread_groups/csv_files`（0095 列，
落库的解析快照）翻成 `RunPlan`（并发池规格 + 数据集行），不碰网络不碰数据库；
`execute_plan()` 是执行——吃 RunPlan 真发请求，产出与 `services.run_load` **同一形状**的
指标 dict（外加 failure_details），`_persist_run` 原样落 perf_run / perf_run_sample。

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
from typing import Any

import httpx
from pydantic import BaseModel, Field

from app.core.errors import ApiError
from app.modules.performance.jmx_schemas import CSV_MAX_BYTES, FAILURE_DETAIL_MAX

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
    samplers: list[PlanSampler]


class PlanDataset(BaseModel):
    name: str
    basename: str = ""
    columns: list[str] = Field(default_factory=list)
    rows: list[list[str]] = Field(default_factory=list)
    recycle: bool = True


class RunPlan(BaseModel):
    pools: list[PlanPool] = Field(default_factory=list)
    datasets: list[PlanDataset] = Field(default_factory=list)

    def columns(self) -> set[str]:
        out: set[str] = set()
        for d in self.datasets:
            out.update(d.columns)
        return out


class _DatasetView:
    """执行期数据集视图：列名 → 列下标 + 行。行分配语义见模块头。"""

    def __init__(self, d: PlanDataset):
        self.name = d.name
        self.columns = d.columns
        self.rows = d.rows
        self.recycle = d.recycle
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
        return self.rows[-1]  # 不回收且读尽：保持末行值（JMeter 语义）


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
                   csv_bytes: dict[str, bytes] | None = None) -> RunPlan:
    """thread_groups/csv_files（DB 快照 JSON）+ CSV 字节 → RunPlan。

    csv_bytes：{file_id → 原始字节}，由调用方（services）经 filelib 读好传入；
    本函数纯翻译：解析 CSV 行、钉列、校验每个 ${var} 有数据集列接得住。
    """
    csv_bytes = csv_bytes or {}
    datasets: list[PlanDataset] = []
    for entry in csv_entries or []:
        name = str(entry.get("name") or "数据集")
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
        if entry.get("has_header", True) is not False and cols and parsed and parsed[0] and \
                [c.strip() for c in parsed[0]] == cols:
            parsed = parsed[1:]  # 首行是表头（与列名一致才剥；不一致说明 JMX 声明优先，保留全部行）
        for r in parsed:
            if len(r) < len(cols):
                raise ApiError("validation_error",
                               f"CSV 数据集「{name}」有行只有 {len(r)} 列（声明 {len(cols)} 列）", 422,
                               {"dataset": name, "row_preview": r[:3]})
            rows.append([c.strip() for c in r[:len(cols)]])
        datasets.append(PlanDataset(name=name, basename=str(entry.get("basename") or ""),
                                    columns=cols, rows=rows,
                                    recycle=entry.get("recycle", True) is not False))
    pools: list[PlanPool] = []
    for g in thread_groups or []:
        pools.append(PlanPool(
            name=str(g.get("name") or "线程组"), threads=int(g.get("threads") or 1),
            ramp_seconds=float(g.get("ramp_seconds") or 0),
            duration_seconds=int(g.get("duration_seconds") or 1),
            samplers=[PlanSampler.model_validate({
                "name": s.get("name"), "method": s.get("method", "GET"), "url": s.get("url", ""),
                "headers": [list(h) for h in (s.get("headers") or [])],
                "body": dict(s.get("body") or {"type": "none", "content": None}),
                "think_ms": int(s.get("think_ms") or 0),
                "assertions": [dict(a) for a in (s.get("assertions") or [])],
                "variables": [str(v) for v in (s.get("variables") or [])],
            }) for s in (g.get("samplers") or [])]))
    plan = RunPlan(pools=pools, datasets=datasets)
    _validate_plan(plan)
    return plan


def _validate_plan(plan: RunPlan) -> None:
    """执行前最后一道闸：域名齐不齐、${var} 有没有数据集列接得住。"""
    cols = plan.columns()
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

def _request_kwargs(s: PlanSampler, values: dict[str, str]) -> dict[str, Any]:
    kwargs: dict[str, Any] = {}
    hdrs = {render(str(h[0]), values): render(str(h[1]), values) for h in s.headers if len(h) == 2}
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


async def execute_plan(plan: RunPlan, *, transport: httpx.AsyncBaseTransport | None = None,
                       _client: httpx.AsyncClient | None = None,
                       timeout_ms: int = 10000) -> dict[str, Any]:
    """多池并发执行；返回 run_load 同形状指标 + failure_details（模块头口径）。

    池间并发（JMeter 默认行为：线程组并行跑），池内 threads 个 worker 错峰启动、
    每轮按 samplers 顺序各发一次请求、请求后 sleep think_ms；全局 deadline = 各池自身
    duration。记录带完成秒桶（全局起点对齐，空桶保留）。
    """
    views = [(_DatasetView(d), d.columns) for d in plan.datasets]
    total_dur = max((p.duration_seconds for p in plan.pools), default=1)
    timeout_s = max(timeout_ms / 1000.0, 0.001)
    # record = (bucket, elapsed_ms, kind)；failure = (bucket, sampler, worker, iteration, reason)
    records: list[tuple[int, float, str]] = []
    failures: list[tuple[int, str, int, int, str]] = []
    lock = asyncio.Lock()
    start = time.monotonic()

    def values_for(worker: int, iteration: int) -> dict[str, str]:
        vals: dict[str, str] = {}
        for view, cols in views:
            row = view.row_for(worker, iteration)
            if row is None:
                continue
            for c in cols:
                i = view.index.get(c)
                if i is not None and i < len(row):
                    vals[c] = row[i]
        return vals

    owns_client = _client is None
    client = _client or httpx.AsyncClient(transport=transport, timeout=timeout_s, trust_env=False)
    try:
        async def run_pool(pool: PlanPool) -> None:
            dur = pool.duration_seconds
            stop = start + dur
            conc = max(pool.threads, 1)
            ramp = max(0.0, pool.ramp_seconds)

            async def worker(idx: int) -> None:
                allowed_at = start + (ramp * idx / conc)
                iteration = 0
                while True:
                    now = time.monotonic()
                    if now >= stop:
                        return
                    if now < allowed_at:
                        await asyncio.sleep(min(allowed_at - now, stop - now))
                        continue
                    values = values_for(idx, iteration)
                    for s in pool.samplers:
                        if time.monotonic() >= stop:
                            break
                        url = render(s.url, values)
                        kwargs = _request_kwargs(s, values)
                        t0 = time.monotonic()
                        kind, reason = "error", None
                        elapsed = 0.0
                        try:
                            resp = await client.request(s.method.upper(), url, **kwargs)
                            elapsed = (time.monotonic() - t0) * 1000
                            text = resp.text
                            reason = assert_fail_reason(s.assertions, resp.status_code, resp.headers,
                                                        text, elapsed)
                            kind = "failed" if reason else "success"
                        except Exception as exc:  # noqa: BLE001 连接/超时统一 error，不中断整场
                            elapsed = (time.monotonic() - t0) * 1000
                            kind, reason = "error", f"{type(exc).__name__}: {str(exc)[:160]}"
                        done = time.monotonic()
                        bucket = max(0, min(int(done - start), total_dur - 1))
                        async with lock:
                            records.append((bucket, elapsed, kind))
                            if kind != "success":
                                failures.append((bucket, s.name, idx, iteration, reason or "未知错误"))
                        if s.think_ms > 0:
                            left = stop - time.monotonic()
                            if left <= 0:
                                break
                            await asyncio.sleep(min(s.think_ms / 1000.0, left))
                    iteration += 1

            await asyncio.gather(*(worker(i) for i in range(conc)))

        await asyncio.gather(*(run_pool(p) for p in plan.pools))
    finally:
        if owns_client:
            await client.aclose()

    actual = max(0.001, time.monotonic() - start)
    buckets: list[dict[str, Any]] = [
        {"second": i, "requests": 0, "success": 0, "failed": 0, "error": 0, "elapsed": []}
        for i in range(total_dur)]
    elapsed_all: list[float] = []
    counts = {"success": 0, "failed": 0, "error": 0}
    for bucket, ms, kind in records:
        b = buckets[bucket]
        b["requests"] += 1
        b[kind] += 1
        b["elapsed"].append(ms)
        counts[kind] += 1
        elapsed_all.append(ms)
    total = len(records)
    sorted_all = sorted(elapsed_all)
    for b in buckets:
        n = b["requests"]
        b["rps"] = float(n)
        b["avg_ms"] = sum(b["elapsed"]) / n if n else 0.0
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
        "error_message": message,
        "failure_details": details,
        "concurrency": total_threads,  # 汇总行并发：各池并发之和（_persist_run 不读，调用方取用）
        "duration_seconds": total_dur,
    }
