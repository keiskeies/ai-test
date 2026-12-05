"""性能域 @service（D293）：本进程内 httpx 真实并发 HTTP 压测。

**与 MS(JMeter) 引擎的差异（不是「还没接 JMeter」，是路径不同）**
- JMeter 是独立 JVM 进程，用线程组 + 定时器调度，结果写 JTL；本模块在 FastAPI 同一
  进程用 asyncio 协程并发发请求，采样与分位数现算后落 perf_run / perf_run_sample。
- 因此没有 .jmx、没有线程组/循环控制器/监听器这些 JMeter 概念：并发数=同时存在的
  协程 worker 数，爬坡=worker 的错峰启动，思考时间=每轮请求后的 sleep，持续时间=
  全局 deadline。语义对齐但实现不共享，报告读的是我们自己的表，不解析 JTL。
- 不接 JMeter 是有意的：少一个 JVM 依赖与一层 JTL 解析，指标口径（p95/RPS/错误率）
  只有一处实现，前端图表的每一秒都能回溯到 perf_run_sample 的一行。

执行链的 transport 可注入（set_transport / run_load(transport=...)）：生产走 httpx 默认
TCP transport；测试注入 httpx.MockTransport，仍然是真发请求、真并发、真统计，只是
字节不出进程。这不是假门——指标全部来自响应与耗时，没有一条是写死的。
"""
from __future__ import annotations

import asyncio
import copy
import json
import time
from typing import TYPE_CHECKING, Any

import httpx
from sqlalchemy import or_, select

from app.core.db import new_id
from app.core.errors import ApiError, Page, paginate
from app.core.registry import REGISTRY
from app.core.service import ServiceResult, ensure_project_access, service
from app.core.versioning import assert_version, resolve_version_id, version_names
from app.modules.performance import schemas
from app.modules.performance.models import PerfCase, PerfRun, PerfRunSample
from app.shared.filters import _like
from app.shared.plan_refs import plan_blocked, plan_refs
from app.shared.visibility import assert_row_visible, visible_clause

if TYPE_CHECKING:  # 运行期不把 AsyncSession 拉进依赖图
    from sqlalchemy.ext.asyncio import AsyncSession


# ── transport 注入点（测试用；生产 None = httpx 默认 TCP） ──────────────────
_transport: httpx.AsyncBaseTransport | None = None


def set_transport(transport: httpx.AsyncBaseTransport | None) -> None:
    """注入 HTTP transport。None 恢复默认真实网络；测试注入 MockTransport。"""
    global _transport
    _transport = transport


def _tags_dump(tags: list[str]) -> str | None:
    out = list(dict.fromkeys(t.strip() for t in tags if t and t.strip()))
    return ",".join(out) or None


def _tags_load(raw: str | None) -> list[str]:
    return [t for t in (raw or "").split(",") if t]


def _body_dump(body: schemas.RequestBody | None) -> dict:
    return {"type": body.type, "content": body.content} if body else {"type": "none", "content": None}


async def _case(db: AsyncSession, project_id: str, case_id: str) -> PerfCase:
    c = (await db.execute(select(PerfCase).where(PerfCase.id == case_id,
                                                PerfCase.project_id == project_id))).scalar_one_or_none()
    if c is None:
        raise ApiError("not_found", "性能用例不存在", 404, {"case_id": case_id})
    return c


async def _visible_case(db, ctx, project_id: str, case_id: str) -> PerfCase:
    c = await _case(db, project_id, case_id)
    assert_row_visible(c, ctx, what="性能用例不存在")
    return c


async def _last_run(db, case_id: str) -> PerfRun | None:
    """列表「最近结果」列：**仅展示用**的近似最新（created_at 秒精度 + uuid 无全序），
    与 testplan 步 3 的裁定同款——不把它当严格「最近一次」参与任何判定。"""
    return (await db.execute(
        select(PerfRun).where(PerfRun.case_id == case_id)
        .order_by(PerfRun.created_at.desc(), PerfRun.id.desc()).limit(1))).scalar_one_or_none()


async def _case_out(db, c: PerfCase, vnames: dict[str, str] | None = None) -> schemas.PerfCaseOut:
    last = await _last_run(db, c.id)
    # D295：版本名。列表传已查好的 map（一页一次 IN），单行调用由此处补查一次。
    if vnames is None:
        vnames = await version_names(db, c.project_id, {c.version_id})
    return schemas.PerfCaseOut(
        id=c.id, project_id=c.project_id, name=c.name, method=c.method, url=c.url,
        headers=[list(h) for h in (c.headers or [])], body=dict(c.body or {}),
        assertions=[dict(a) for a in (c.assertions or [])],
        concurrency=c.concurrency, duration_seconds=c.duration_seconds,
        ramp_up_seconds=c.ramp_up_seconds, think_time_seconds=c.think_time_seconds,
        timeout_ms=c.timeout_ms, env_id=c.env_id, tags=_tags_load(c.tags),
        description=c.description, status=c.status, project_public=c.project_public,
        created_by=c.created_by, created_by_name=c.created_by_name,
        version_id=c.version_id, version_name=vnames.get(c.version_id or ""),
        updated_at=schemas.iso(c.updated_at),
        last_run_id=last.id if last else None,
        last_run_status=last.status if last else None,
        last_run_at=schemas.iso(last.created_at) if last else None,
    )


# ── 执行引擎（真实 HTTP 并发） ─────────────────────────────────────────────


def _json_get(obj: Any, path: str) -> Any:
    cur = obj
    for part in (p for p in path.split(".") if p):
        if isinstance(cur, dict):
            cur = cur.get(part)
        elif isinstance(cur, list) and part.isdigit() and int(part) < len(cur):
            cur = cur[int(part)]
        else:
            return None
    return cur


def _assert_ok(assertions: list[dict], status: int, headers: Any, text: str, elapsed_ms: float) -> bool:
    """逐条断言；一条不满足即失败。词表与 schemas.ASSERTION_TYPES 同源。"""
    for a in assertions or []:
        if a.get("enabled") is False:
            continue
        typ, exp = a.get("type"), a.get("expected")
        if typ == "status_code":
            # exp 缺失 = 断言没写完，判失败（不是「跳过」——跳过的断言等于没判）
            if exp is None or status != int(exp):
                return False
        elif typ == "body_contains":
            if str(exp) not in text:
                return False
        elif typ == "json_path_equals":
            try:
                body = json.loads(text) if text else None
            except (ValueError, TypeError):
                return False
            if _json_get(body, str(a.get("path") or "")) != exp:
                return False
        elif typ == "header_exists":
            if str(a.get("path") or "") not in headers:
                return False
        elif typ == "response_time_lt":
            if exp is None or elapsed_ms >= float(exp):
                return False
    return True


def _percentile(sorted_vals: list[float], p: float) -> float:
    """最近秩分位数（nearest-rank）：p=95 → 第 ceil(0.95*N) 个（1-based）。"""
    if not sorted_vals:
        return 0.0
    import math

    rank = max(1, math.ceil(len(sorted_vals) * p))
    return float(sorted_vals[rank - 1])


def _build_request_kwargs(c: PerfCase) -> dict[str, Any]:
    kwargs: dict[str, Any] = {}
    if c.headers:
        kwargs["headers"] = {str(h[0]): str(h[1]) for h in c.headers if len(h) == 2}
    body = dict(c.body or {})
    typ, content = body.get("type", "none"), body.get("content")
    if typ == "json" and content:
        try:
            kwargs["json"] = json.loads(content)
        except (ValueError, TypeError):
            kwargs["content"] = content
    elif typ == "form" and content:
        try:
            kwargs["data"] = json.loads(content)
        except (ValueError, TypeError):
            kwargs["content"] = content
    elif content:
        kwargs["content"] = content
    return kwargs


async def run_load(c: PerfCase, *, transport: httpx.AsyncBaseTransport | None = None,
                   _client: httpx.AsyncClient | None = None) -> dict[str, Any]:
    """真发请求直到 duration 截止，返回汇总指标 + 每秒样本（不落库，落库由调用方做）。

    concurrency 个 worker 同时在跑；ramp_up 把它们的**启动时刻**错峰摊到 [0, ramp_up]；
    每个 worker 每轮请求后 sleep think_time（被 deadline 截断）。所有记录带完成时刻，
    按秒分桶。异常一律记 error，不中断整场——一次超时不该让整轮压测消失。
    """
    dur = int(c.duration_seconds)
    conc = int(c.concurrency)
    ramp = max(0.0, float(c.ramp_up_seconds))
    think = max(0.0, float(c.think_time_seconds))
    timeout = c.timeout_ms / 1000.0
    assertions = [dict(a) for a in (c.assertions or [])]
    kwargs = _build_request_kwargs(c)
    # record = (second_bucket, elapsed_ms, kind)  kind ∈ success/failed/error
    records: list[tuple[int, float, str]] = []
    records_lock = asyncio.Lock()
    start = time.monotonic()
    stop = start + dur

    owns_client = _client is None
    client = _client or httpx.AsyncClient(transport=transport if transport is not None else _transport,
                                          timeout=timeout, trust_env=False)
    try:
        async def worker(idx: int) -> None:
            allowed_at = start + (ramp * idx / conc if conc else 0)
            while True:
                now = time.monotonic()
                if now >= stop:
                    return
                if now < allowed_at:
                    await asyncio.sleep(min(allowed_at - now, stop - now))
                    continue
                t0 = time.monotonic()
                kind = "error"
                elapsed = (time.monotonic() - t0) * 1000
                try:
                    resp = await client.request(c.method.upper(), c.url, **kwargs)
                    elapsed = (time.monotonic() - t0) * 1000
                    text = resp.text
                    ok = _assert_ok(assertions, resp.status_code, resp.headers, text, elapsed)
                    kind = "success" if ok else "failed"
                except Exception:  # noqa: BLE001  连接/超时/断言解析失败统一记 error
                    elapsed = (time.monotonic() - t0) * 1000
                    kind = "error"
                done = time.monotonic()
                bucket = max(0, min(int(done - start), dur - 1))
                async with records_lock:
                    records.append((bucket, elapsed, kind))
                if think > 0:
                    left = stop - time.monotonic()
                    if left <= 0:
                        return
                    await asyncio.sleep(min(think, left))

        await asyncio.gather(*(worker(i) for i in range(conc)))
    finally:
        if owns_client:
            await client.aclose()

    actual = max(0.001, time.monotonic() - start)
    buckets: list[dict[str, Any]] = [
        {"second": i, "requests": 0, "success": 0, "failed": 0, "error": 0,
         "elapsed": []} for i in range(dur)
    ]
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
        b["rps"] = float(n)              # 1 秒桶窗口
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
    return {
        "status": status,
        "total_requests": total,
        "success": counts["success"],
        "failed": counts["failed"],
        "error": counts["error"],
        "avg_ms": avg,
        "min_ms": sorted_all[0] if sorted_all else 0.0,
        "max_ms": sorted_all[-1] if sorted_all else 0.0,
        "p50_ms": _percentile(sorted_all, 0.50),
        "p90_ms": _percentile(sorted_all, 0.90),
        "p95_ms": _percentile(sorted_all, 0.95),
        "p99_ms": _percentile(sorted_all, 0.99),
        "rps": total / actual,
        "error_rate": err / total if total else 0.0,
        "actual_seconds": actual,
        "samples": buckets,
        "error_message": "压测窗口内未发出任何请求" if total == 0 else None,
    }


async def _persist_run(db, c: PerfCase, metrics: dict, actor_id: str | None) -> PerfRun:
    run = PerfRun(
        id=new_id(), project_id=c.project_id, case_id=c.id, case_name=c.name,
        status=metrics["status"], total_requests=metrics["total_requests"],
        success=metrics["success"], failed=metrics["failed"], error=metrics["error"],
        avg_ms=metrics["avg_ms"], min_ms=metrics["min_ms"], max_ms=metrics["max_ms"],
        p50_ms=metrics["p50_ms"], p90_ms=metrics["p90_ms"], p95_ms=metrics["p95_ms"],
        p99_ms=metrics["p99_ms"], rps=metrics["rps"], error_rate=metrics["error_rate"],
        duration_seconds=c.duration_seconds, actual_seconds=metrics["actual_seconds"],
        concurrency=c.concurrency, env_id=c.env_id, created_by=actor_id,
        error_message=metrics["error_message"],
    )
    db.add(run)
    for s in metrics["samples"]:
        db.add(PerfRunSample(
            id=new_id(), project_id=c.project_id, run_id=run.id, second=s["second"],
            requests=s["requests"], success=s["success"], failed=s["failed"], error=s["error"],
            rps=s["rps"], avg_ms=s["avg_ms"],
        ))
    await db.commit()
    return run


# ── @service 注册（perm / http path 见各装饰器） ───────────────────────────


@service(
    perm="performance:case:create", effect="write", name="perf_case_create",
    description="创建性能用例（HTTP 请求形态 + 并发/持续/爬坡/思考时间/超时等负载参数）",
    http={"method": "POST", "path": "/performance-cases", "tags": ["performance"], "status": 201},
)
async def perf_case_create(payload: schemas.PerfCaseCreateIn, ctx) -> schemas.PerfCaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:create")
    assert ctx.db is not None
    c = PerfCase(
        project_id=payload.project_id, name=payload.name, method=payload.method, url=payload.url,
        headers=[list(h) for h in payload.headers], body=_body_dump(payload.body),
        assertions=[a.model_dump(exclude_none=False) for a in payload.assertions],
        concurrency=payload.concurrency, duration_seconds=payload.duration_seconds,
        ramp_up_seconds=payload.ramp_up_seconds, think_time_seconds=payload.think_time_seconds,
        timeout_ms=payload.timeout_ms, env_id=payload.env_id, tags=_tags_dump(payload.tags),
        description=payload.description, project_public=payload.project_public,
        version_id=await resolve_version_id(ctx.db, payload.project_id, payload.version_id),
        created_by=ctx.user_id, created_by_name=ctx.user_name or ctx.user_id,
    )
    ctx.db.add(c)
    await ctx.db.commit()
    return await _case_out(ctx.db, c)


@service(
    perm="performance:case:read", effect="read", name="perf_case_list",
    description="列出性能用例（默认不含回收站；含最近一次执行结果列）",
    http={"method": "GET", "path": "/performance-cases", "tags": ["performance"]},
)
async def perf_case_list(payload: schemas.PerfCaseListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:read")
    assert ctx.db is not None
    stmt = (select(PerfCase).where(PerfCase.project_id == payload.project_id,
                                   visible_clause(PerfCase, ctx),
                                   PerfCase.status == ("recycled" if payload.recycled else "normal"))
            .order_by(PerfCase.id))
    if payload.version_id:
        stmt = stmt.where(PerfCase.version_id == payload.version_id)
    if payload.keyword and payload.keyword.strip():
        kw = payload.keyword.strip()
        # 三列 OR 自己带括号（self_group）：裸 or_ 编译出来不带括号，会与可见性谓词抢优先级。
        # 转义复用 _like：用户敲的 % / _ 是字面量。
        stmt = stmt.where(or_(
            PerfCase.name.like(f"%{_like(kw)}%", escape="\\"),
            PerfCase.url.like(f"%{_like(kw)}%", escape="\\"),
            PerfCase.tags.like(f"%{_like(kw)}%", escape="\\"),
        ).self_group())
    page = await paginate(ctx.db, stmt, cursor_col=PerfCase.id, row_key=lambda r: r.id,
                          cursor=payload.cursor, size=payload.size)
    vnames = await version_names(ctx.db, payload.project_id, {c.version_id for c in page.items})
    return Page(items=[await _case_out(ctx.db, c, vnames) for c in page.items],
                next_cursor=page.next_cursor)


@service(
    perm="performance:case:read", effect="read", name="perf_case_get",
    description="获取性能用例详情",
    http={"method": "GET", "path": "/performance-cases/{case_id}", "tags": ["performance"]},
)
async def perf_case_get(payload: schemas.PerfCaseGetIn, ctx) -> schemas.PerfCaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:read")
    assert ctx.db is not None
    return await _case_out(ctx.db, await _visible_case(ctx.db, ctx, payload.project_id, payload.case_id))


@service(
    perm="performance:case:update", effect="write", name="perf_case_update",
    description="更新性能用例（未传字段不改；tags=[] 清空、env_id_set=true 才认 env_id 含 null）",
    http={"method": "PATCH", "path": "/performance-cases/{case_id}", "tags": ["performance"]},
)
async def perf_case_update(payload: schemas.PerfCaseUpdateIn, ctx) -> schemas.PerfCaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:update")
    assert ctx.db is not None
    c = await _visible_case(ctx.db, ctx, payload.project_id, payload.case_id)
    simple = ("name", "method", "url", "concurrency", "duration_seconds", "ramp_up_seconds",
              "think_time_seconds", "timeout_ms", "project_public")
    for field in simple:
        v = getattr(payload, field)
        if v is not None:
            setattr(c, field, v)
    if payload.headers is not None:
        c.headers = [list(h) for h in payload.headers]
    if payload.body is not None:
        c.body = _body_dump(payload.body)
    if payload.assertions is not None:
        c.assertions = [a.model_dump(exclude_none=False) for a in payload.assertions]
    if payload.env_id_set:
        c.env_id = payload.env_id
    if payload.tags is not None:
        c.tags = _tags_dump(payload.tags)
    if payload.description_set:
        c.description = payload.description
    # D295：版本三态（version_set=true 时 version_id 可为 null 清空）
    if payload.version_set:
        if payload.version_id:
            await assert_version(ctx.db, c.project_id, payload.version_id)
        c.version_id = payload.version_id
    await ctx.db.commit()
    return await _case_out(ctx.db, c)


@service(
    perm="performance:case:delete", effect="destructive", name="perf_case_delete",
    description="回收性能用例（软删，可恢复；关联的执行记录仍可按 run_id 读，不连带删除）",
    http={"method": "POST", "path": "/performance-cases/{case_id}/delete", "tags": ["performance"]},
    resident=False,
)
async def perf_case_delete(payload: schemas.PerfCaseDeleteIn, ctx) -> schemas.OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:delete")
    assert ctx.db is not None
    c = await _visible_case(ctx.db, ctx, payload.project_id, payload.case_id)
    if c.status != "normal":
        raise ApiError("not_found", "性能用例不存在", 404, {"case_id": c.id})
    # D335① 计划轴：被未归档计划挂着也拦（回收 ≠ 解绑，无 force 出口，出口是 plan_link_delete）。
    # perf_case 无 purge（彻底删除），硬拦落 delete 这一格；restore 方向相反不拦。
    pref = (await plan_refs(ctx, payload.project_id, "perf_case", [c.id])).get(c.id)
    if pref:
        raise plan_blocked(pref, action="回收", subject_id=c.id)
    c.status = "recycled"
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="performance:case:update", effect="write", name="perf_case_restore",
    description="从回收站恢复性能用例（用例本体与历史报告均保留）",
    http={"method": "POST", "path": "/performance-cases/{case_id}/restore"},
)
async def perf_case_restore(payload: schemas.PerfCaseDeleteIn, ctx) -> schemas.PerfCaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:update")
    assert ctx.db is not None
    c = await _visible_case(ctx.db, ctx, payload.project_id, payload.case_id)
    if c.status != "recycled":
        raise ApiError("conflict", "性能用例不在回收站", 409, {"case_id": c.id})
    c.status = "normal"
    await ctx.db.commit()
    return await _case_out(ctx.db, c)


@service(
    perm="performance:case:create", effect="write", name="perf_case_copy",
    description="复制性能用例（请求、断言、负载参数与版本完整复制，不复制历史报告）",
    http={"method": "POST", "path": "/performance-cases/{case_id}/copy", "status": 201},
)
async def perf_case_copy(payload: schemas.PerfCaseCopyIn, ctx) -> schemas.PerfCaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:create")
    assert ctx.db is not None
    src = await _visible_case(ctx.db, ctx, payload.project_id, payload.case_id)
    if src.status != "normal":
        raise ApiError("not_found", "性能用例不存在（已回收）", 404, {"case_id": src.id})
    name = (payload.name or src.name + " - 副本").strip()
    if not name:
        raise ApiError("validation_error", "副本名称不能为空白", 422)
    dup = (await ctx.db.execute(select(PerfCase.id).where(
        PerfCase.project_id == src.project_id, PerfCase.name == name,
        PerfCase.status == "normal").limit(1))).first()
    if dup is not None:
        raise ApiError("conflict", "性能用例名已存在", 409, {"name": name})
    c = PerfCase(
        project_id=src.project_id, name=name, method=src.method, url=src.url,
        headers=copy.deepcopy(src.headers), body=copy.deepcopy(src.body),
        assertions=copy.deepcopy(src.assertions), concurrency=src.concurrency,
        duration_seconds=src.duration_seconds, ramp_up_seconds=src.ramp_up_seconds,
        think_time_seconds=src.think_time_seconds, timeout_ms=src.timeout_ms,
        env_id=src.env_id, tags=src.tags, description=src.description,
        project_public=src.project_public, version_id=src.version_id,
        created_by=ctx.user_id, created_by_name=ctx.user_name or ctx.user_id,
    )
    ctx.db.add(c)
    await ctx.db.commit()
    return await _case_out(ctx.db, c)


# —————————————————————————— D365：接口/场景一键转压测 ——————————————————————————
# 请求面到 PerfCase 的搬移只认「能 1:1 落进 PerfCase 的字段」：method/url/headers/body/
# timeout_ms。性能域没有槽位的（params 查询参数、auth 认证、assertions 断言、提取器、
# 数据集、场景图里被跳过的步骤）全部进 discarded 如实回显——不静默丢、不假装搬全了。
# 源请求经 REGISTRY 的 api_case_resolve / scenario_resolve 取有效形态（契约 1 零横向 import）。

def _first_http_requests(graph: dict | None) -> list[dict]:
    """DFS 收集 step_graph 里所有带 url 的 http_direct config（顺序＝节点出现顺序）。"""
    found: list[dict] = []

    def _walk(nodes: list) -> None:
        for n in nodes:
            if n.get("kind") == "http_direct" and (n.get("config") or {}).get("url"):
                found.append(n.get("config") or {})
            if n.get("children"):
                _walk(n["children"])

    _walk((graph or {}).get("nodes") or [])
    return found


def _perf_from_request(req: dict) -> tuple[dict, list[schemas.ConvertDiscard]]:
    """request 形态 → PerfCase 构造字段 + 请求面丢弃清单。"""
    discarded: list[schemas.ConvertDiscard] = []
    method = (req.get("method") or "GET").upper()
    url = req.get("url") or ""
    headers = [list(h) for h in (req.get("headers") or []) if h]
    if req.get("params"):
        discarded.append(schemas.ConvertDiscard(
            field="params", reason="性能用例无查询参数槽位（只压 method+url+headers+body）"))
    if req.get("auth"):
        discarded.append(schemas.ConvertDiscard(field="auth", reason="性能用例无认证槽位"))
    if req.get("assertions"):
        discarded.append(schemas.ConvertDiscard(
            field="assertions", reason="按口径不搬断言（压测看吞吐/时延，不看逐条断言）"))
    body = req.get("body") or {"type": "none", "content": None}
    body_dict = {"type": body.get("type", "none"), "content": body.get("content")}
    fields = {
        "method": method, "url": url, "headers": headers, "body": body_dict,
        "timeout_ms": int(req.get("timeout_ms") or 10000),
    }
    return fields, discarded


async def _resolve_source(ctx, payload: schemas.PerfCaseConvertIn) -> tuple[dict, str, list[schemas.ConvertDiscard]]:
    """取源对象的有效请求形态 + 源名 + 源专属丢弃项。"""
    if payload.source_type == "api_case":
        spec = REGISTRY.get("api_case_resolve")
        assert spec is not None, "api_case_resolve 服务未注册"
        out = await spec.handler(spec.model.model_validate({
            "project_id": payload.project_id, "case_id": payload.source_id,
        }), ctx)
        if not getattr(out, "executable", True):
            raise ApiError("conflict", "接口用例不可执行，无法转出", 409,
                           {"case_id": payload.source_id, "reason": out.reason or "用例未定义 url"})
        protocol = getattr(out, "protocol", "http") or "http"
        if protocol != "http":
            # D399：性能用例只装 HTTP 请求面；非 HTTP 没有 method/url/headers/body 可搬
            raise ApiError("conflict", "该接口用例不是 HTTP 协议，暂不支持转压测", 409,
                           {"case_id": payload.source_id, "protocol": protocol})
        req = out.request or {}
        extra: list[schemas.ConvertDiscard] = []
        if out.extractors:
            extra.append(schemas.ConvertDiscard(
                field="extractors", reason="提取器是执行期动作，性能用例无此层"))
        if out.dataset:
            extra.append(schemas.ConvertDiscard(
                field="dataset", reason="数据集逐行展开，压测不搬数据集"))
        return req, out.case_name, extra

    spec = REGISTRY.get("scenario_resolve")
    assert spec is not None, "scenario_resolve 服务未注册"
    out = await spec.handler(spec.model.model_validate({
        "project_id": payload.project_id, "scenario_id": payload.source_id,
    }), ctx)
    reqs = _first_http_requests(out.step_graph)
    if not reqs:
        raise ApiError("conflict", "场景里没有可直接压测的 HTTP 请求步骤", 409,
                       {"scenario_id": payload.source_id})
    extra = []
    if len(reqs) > 1:
        extra.append(schemas.ConvertDiscard(
            field="steps", reason=f"场景共 {len(reqs)} 个 HTTP 请求步骤，压测只取首个，其余不搬"))
    return reqs[0], out.scenario_name, extra


@service(
    perm="performance:case:create", effect="write", name="perf_case_convert",
    description="接口/场景一键转压测：搬请求面（method/url/headers/body/timeout），负载参数走默认，"
                "搬不走的进 discarded 如实回显",
    http={"method": "POST", "path": "/performance-cases/convert", "tags": ["performance"], "status": 201},
)
async def perf_case_convert(payload: schemas.PerfCaseConvertIn, ctx) -> schemas.PerfCaseConvertOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:create")
    assert ctx.db is not None
    req, src_name, extra = await _resolve_source(ctx, payload)
    fields, req_discard = _perf_from_request(req)
    discarded = req_discard + extra
    name = (payload.name or src_name + "（压测）").strip()
    dup = (await ctx.db.execute(select(PerfCase.id).where(
        PerfCase.project_id == payload.project_id, PerfCase.name == name,
        PerfCase.status == "normal").limit(1))).first()
    if dup is not None:
        name = name + " - 副本"
    c = PerfCase(
        project_id=payload.project_id, name=name,
        method=fields["method"], url=fields["url"], headers=fields["headers"],
        body=fields["body"], timeout_ms=fields["timeout_ms"],
        description="由 " + payload.source_type + " " + payload.source_id + " 转出（D365）",
        version_id=await resolve_version_id(ctx.db, payload.project_id, None),
        created_by=ctx.user_id, created_by_name=ctx.user_name or ctx.user_id,
    )
    ctx.db.add(c)
    await ctx.db.commit()
    return schemas.PerfCaseConvertOut(
        perf_case=await _case_out(ctx.db, c),
        source={"kind": payload.source_type, "id": payload.source_id, "name": src_name},
        discarded=discarded,
    )


@service(
    perm="performance:case:run", effect="write", name="perf_case_run",
    description="执行性能用例：本进程 httpx 真并发发请求到 duration 截止，统计指标落 perf_run + perf_run_sample",
    http={"method": "POST", "path": "/performance-cases/{case_id}/run", "tags": ["performance"]},
)
async def perf_case_run(payload: schemas.PerfCaseRunIn, ctx) -> schemas.PerfCaseRunOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:run")
    assert ctx.db is not None
    c = await _visible_case(ctx.db, ctx, payload.project_id, payload.case_id)
    if c.status != "normal":
        raise ApiError("not_found", "性能用例不存在（已回收）", 404, {"case_id": c.id})
    metrics = await run_load(c)
    run = await _persist_run(ctx.db, c, metrics, ctx.user_id)
    return schemas.PerfCaseRunOut(
        run_id=run.id, status=run.status,
        passed=run.status == "passed", total_requests=run.total_requests,
        success=run.success, failed=run.failed, error=run.error,
        rps=run.rps, error_rate=run.error_rate,
    )


# ── D366：worker 侧执行入口（perf_case.run 任务体调的） ───────────────────────
#
# 与 perf_case_run 的分野：那条是 @service（HTTP 面，ctx 带 db + 权限门 + 版本），执行的是
# 「当前登录用户在浏览器里点跑」。这条是给 solo worker 用的：fire 腿投 perf_case.run 时没有
# 前置 run 行（perf 的 PerfRun 在任务体内才 new_id() 落，与 scenario 领 run_id 相反），
# 于是这里领 project_id + case_id，actor 是任务创建者快照（R144 的 run 侧语义，同 scenario）。


def _task_session():
    """一次执行一副 NullPool 引擎（形状逐字同 scenario/orchestration._task_session）。

    solo 池每任务一个 asyncio.run——asyncmy 连接绑死首次使用的 loop，全局 sessionmaker 跨循环
    必炸 "attached to a different loop"。函数体内 import：只有 worker 侧才建这副连接，web 进程
    不加载执行模块的结构钉（test_execution_worker 扫 worker 模块级 import）不被打破。
    """
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
    from sqlalchemy.pool import NullPool

    from app.core.config import get_settings

    eng = create_async_engine(get_settings().db_url, poolclass=NullPool)
    return eng, async_sessionmaker(bind=eng, expire_on_commit=False, autoflush=False,
                                   class_=AsyncSession)


def _actor_id(actor: dict | None) -> str | None:
    """PerfRun.created_by 记任务创建者的 user_id；定时触发无登录态，取创建者快照（None=创建者已删）。"""
    return actor.get("user_id") if actor else None


async def amain_perf_case(project_id: str, case_id: str, *,
                          actor: dict | None = None) -> dict:
    """worker 领取 perf_case.run：读用例 → 真压测（run_load ≤60s）→ 指标落 perf_run/sample。

    返回**回执 dict 不是 run_id**（perf 没有前置 run 行可回报，scenario.run 才返回 run_id）：
    - 正常 → {"ok": True, "run_id": …, "case_id": …, "status": …}
    - 用例在 fire 与 worker 之间被删/回收（窗口很小）→ {"ok": False, "reason": …}，不留孤儿。
    fire 腿（schedule.service）已经在派发前 brief 检过 name/status，这里是二次防御：真 worker
    消费可能滞后数分钟，用例态会漂移，静默吞成 ok 会让 last_run 撒谎。
    """
    eng, maker = _task_session()
    try:
        async with maker() as db:
            c = (await db.execute(select(PerfCase).where(
                PerfCase.id == case_id, PerfCase.project_id == project_id))).scalar_one_or_none()
            if c is None or c.status != "normal":
                return {"ok": False, "case_id": case_id,
                        "reason": "性能用例不存在" if c is None else "性能用例在回收站"}
            metrics = await run_load(c)
            run = await _persist_run(db, c, metrics, _actor_id(actor))
            return {"ok": True, "run_id": run.id, "case_id": case_id, "status": run.status}
    finally:
        await eng.dispose()  # NullPool：不 dispose 会把连接泄漏在这个任务的循环里（同 scenario）


@service(
    perm="performance:report:read", effect="read", name="perf_run_list",
    description="列出性能执行记录（可按 case_id 过滤；用例列表的「最近结果」由用例出口单独现查）",
    http={"method": "GET", "path": "/performance-runs", "tags": ["performance"]},
)
async def perf_run_list(payload: schemas.PerfRunListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:report:read")
    assert ctx.db is not None
    stmt = select(PerfRun).where(PerfRun.project_id == payload.project_id)
    if payload.case_id:
        stmt = stmt.where(PerfRun.case_id == payload.case_id)
    stmt = stmt.order_by(PerfRun.id)
    page = await paginate(ctx.db, stmt, cursor_col=PerfRun.id, row_key=lambda r: r.id,
                          cursor=payload.cursor, size=payload.size)
    return Page(items=[_run_out(r) for r in page.items], next_cursor=page.next_cursor)


def _run_out(r: PerfRun, samples: list[PerfRunSample] | None = None) -> schemas.PerfRunOut:
    return schemas.PerfRunOut(
        id=r.id, project_id=r.project_id, case_id=r.case_id, case_name=r.case_name,
        status=r.status, total_requests=r.total_requests, success=r.success,
        failed=r.failed, error=r.error, passed=r.success,
        avg_ms=r.avg_ms, min_ms=r.min_ms, max_ms=r.max_ms,
        p50_ms=r.p50_ms, p90_ms=r.p90_ms, p95_ms=r.p95_ms, p99_ms=r.p99_ms,
        rps=r.rps, error_rate=r.error_rate,
        duration_seconds=r.duration_seconds, actual_seconds=r.actual_seconds,
        concurrency=r.concurrency, env_id=r.env_id, error_message=r.error_message,
        created_by=r.created_by, created_at=schemas.iso(r.created_at),
        samples=[] if samples is None else [schemas.PerfSampleOut(
            id=s.id, run_id=s.run_id, second=s.second, requests=s.requests,
            success=s.success, failed=s.failed, error=s.error, rps=s.rps, avg_ms=s.avg_ms)
            for s in samples],
    )


@service(
    perm="performance:report:read", effect="read", name="perf_report_get",
    description="性能报告详情：汇总指标 + 每秒采样（rps/avg_ms/error_count），全部读真表不编造",
    http={"method": "GET", "path": "/performance-reports/{run_id}", "tags": ["performance"]},
)
async def perf_report_get(payload: schemas.PerfRunGetIn, ctx) -> schemas.PerfRunOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:report:read")
    assert ctx.db is not None
    r = (await ctx.db.execute(
        select(PerfRun).where(PerfRun.id == payload.run_id, PerfRun.project_id == payload.project_id)
    )).scalar_one_or_none()
    if r is None:
        raise ApiError("not_found", "性能报告不存在", 404, {"run_id": payload.run_id})
    samples = (await ctx.db.execute(
        select(PerfRunSample).where(PerfRunSample.run_id == r.id).        order_by(PerfRunSample.second)
    )).scalars().all()
    return _run_out(r, list(samples))


@service(
    perm="performance:report:delete", effect="destructive", name="perf_report_delete",
    description="删除一份性能报告及其每秒采样（不改用例，也不影响其它报告）",
    http={"method": "POST", "path": "/performance-reports/{run_id}/delete"},
)
async def perf_report_delete(payload: schemas.PerfRunDeleteIn, ctx) -> schemas.OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:report:delete")
    assert ctx.db is not None
    run = (await ctx.db.execute(select(PerfRun).where(
        PerfRun.id == payload.run_id, PerfRun.project_id == payload.project_id))).scalar_one_or_none()
    if run is None:
        raise ApiError("not_found", "性能报告不存在", 404, {"run_id": payload.run_id})
    samples = (await ctx.db.execute(select(PerfRunSample).where(
        PerfRunSample.run_id == run.id))).scalars().all()
    for sample in samples:
        await ctx.db.delete(sample)
    await ctx.db.delete(run)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)
