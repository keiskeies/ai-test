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
from pydantic import ValidationError
from sqlalchemy import column, func, or_, select, table

from app.core.db import new_id
from app.core.errors import ApiError, Page, paginate, paginate_page
from app.core.permissions import match_perm
from app.core.registry import REGISTRY
from app.core.service import ServiceResult, ensure_project_access, service
from app.core.versioning import assert_version, resolve_version_id, version_names
from app.modules.performance import schemas
from app.modules.performance.executor_map import assert_ok as _assert_ok
from app.modules.performance.executor_map import build_run_plan as _build_run_plan
from app.modules.performance.executor_map import execute_plan as _execute_plan
from app.modules.performance.executor_map import percentile as _percentile
from app.modules.performance.jmx_schemas import ON_SAMPLE_ERRORS
from app.modules.performance.models import PerfCase, PerfRun, PerfRunSample
from app.shared.env_domains import DomainMissing, apply_domain, default_domain
from app.shared.filters import _like
from app.shared.pairs import pair_enabled, pair_kv, pair_rows
from app.shared.plan_refs import plan_blocked, plan_refs
from app.shared.project_gate import ensure_project_writable
from app.shared.quota_gate import quota_gate
from app.shared.vars import MissingVar, render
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


_ENVIRONMENT = table("environment", column("id"), column("name"))


async def _env_names(db, env_ids: set[str]) -> dict[str, str]:
    """环境名回填（跨域零横向 import：与 ui_test/case_services 同一条表名反射纪律）。"""
    if not env_ids:
        return {}
    rows = (await db.execute(
        select(_ENVIRONMENT.c.id, _ENVIRONMENT.c.name)
        .where(_ENVIRONMENT.c.id.in_(sorted(env_ids))))).all()
    return {e: n for e, n in rows}


async def _run_counts(db, case_ids: set[str]) -> dict[str, int]:
    """F-16 列表「报告数」：一页一次 `GROUP BY`，**不许逐行查**。

    形状逐字照 `_env_names`（同族先例，「一页一次 IN」）：空集合直接返回 `{}`——把空 IN
    发给 MySQL 是 `IN (NULL)` 那种「语法过了但永远查不到」的假查；`sorted()` 让 SQL 文本
    可复现（同 `_env_names:106`），否则同一条请求两次生成两种 SQL 文本，缓存与日志对不上。

    为什么这一列不能像「最近结果」那样逐行查：`perf_case_list` 已经在
    `items=[await _case_out(...) for c in page.items]` 里每行发一条 `_last_run`
    （那是改前就有的账，本任务不修，理由见 `_last_run` docstring），报告数是**第二笔**
    ——同一页上叠两个 N+1 等于把「列表变慢」从一条 SQL/行变成两条，而它没有任何
    「必须逐行才能算」的理由（COUNT 天生可聚合）。

    零份的用例在 GROUP BY 结果里根本没有那一行，所以「跑过几次」的三态只能由**这一层的参数
    本身**表达：调用方传 dict = 「这一页查过了」⇒ 缺席的 case_id 是真 0；调用方传 None
    （或缺省不传）= 「这一份读面没算它」⇒ 出参 `run_count=None`。把缺席一律读成 None 会
    把「确实零份」说成「没查」，一律读成 0 会把「无权限」说成「没有」——两种都是撒谎，
    三态口径见 schemas.PerfCaseOut.run_count 的注释。
    """
    if not case_ids:
        return {}
    rows = (await db.execute(
        select(PerfRun.case_id, func.count())
        .where(PerfRun.case_id.in_(sorted(case_ids)))
        .group_by(PerfRun.case_id))).all()
    return {cid: n for cid, n in rows}


async def _case_out(db, c: PerfCase, vnames: dict[str, str] | None = None,
                    env_names: dict[str, str] | None = None,
                    run_counts: dict[str, int] | None = None) -> schemas.PerfCaseOut:
    """一条 PerfCase → 出参。三个可选参数都是「列表端点在循环外先批量查好、逐行只查表」
    的回填集（D295 版本名 / 环境名 / F-16 报告数），单行调用方一律不传 = 各列不填或现查。

    `run_counts` 与其他两个的**区别**要说清（不然会被照抄成第三种）：vnames/env_names 缺席
    时这里会自己补查一次（查不到就是 None，一个真实的「没绑定环境」），而 run_counts 缺席时
    **不补查** —— 那一列的门是 `performance:report:read`，与这里的 db 无关；单行读面
    （get/create/update/copy/convert）本来就不该给这个数，缺位补查等于绕开那枚位白拿一个数。
    见 `perf_case_list` 里 match_perm 那一支。
    """
    last = await _last_run(db, c.id)
    # D295：版本名。列表传已查好的 map（一页一次 IN），单行调用由此处补查一次。
    if vnames is None:
        vnames = await version_names(db, c.project_id, {c.version_id})
    if env_names is None:
        env_names = await _env_names(db, {c.env_id} if c.env_id else set())
    return schemas.PerfCaseOut(
        id=c.id, project_id=c.project_id, name=c.name, method=c.method, url=c.url,
        headers=[list(h) for h in (c.headers or [])], body=dict(c.body or {}),
        assertions=[dict(a) for a in (c.assertions or [])],
        concurrency=c.concurrency, duration_seconds=c.duration_seconds,
        ramp_up_seconds=c.ramp_up_seconds, think_time_seconds=c.think_time_seconds,
        timeout_ms=c.timeout_ms, on_sample_error=c.on_sample_error or "continue",
        env_id=c.env_id, env_name=env_names.get(c.env_id or ""),
        tags=_tags_load(c.tags),
        description=c.description, status=c.status, project_public=c.project_public,
        created_by=c.created_by, created_by_name=c.created_by_name,
        version_id=c.version_id, version_name=vnames.get(c.version_id or ""),
        updated_at=schemas.iso(c.updated_at),
        last_run_id=last.id if last else None,
        last_run_status=last.status if last else None,
        last_run_at=schemas.iso(last.created_at) if last else None,
        # F-16 三态在这里收口：dict 传了 → 缺席就是真 0（GROUP BY 里没有那一行 = 一份都没有）；
        # dict 没传 → None（这一份读面没算它）。两种「拿不到」的措辞不同，出参也必须不同。
        run_count=None if run_counts is None else run_counts.get(c.id, 0),
        source=c.source or "request", jmx_file_id=c.jmx_file_id,
        thread_groups=[dict(g) for g in (c.thread_groups or [])],
        csv_files=[dict(f) for f in (c.csv_files or [])],
        source_scenario_id=c.source_scenario_id,
    )


# ── 执行引擎（真实 HTTP 并发） ─────────────────────────────────────────────
# 断言器与分位数从 executor_map 导入（import 在本文件顶部）——Phase 4.3 说"断言复用
# 现有断言器"，复用的诚实形态是只有一份代码：词表实现住在那边，run_load（单请求形态）
# 与 execute_plan（JMX/场景形态）调同一个函数。改名 _assert_ok/_percentile 保留旧调用点
# 零改动。


def _merged_headers(env_headers: list | None, own_headers: list | None) -> list:
    """环境公共头打底、用例自己的头覆盖同名（大小写不敏感，同 API 执行链）。"""
    own = [p for p in (own_headers or []) if pair_enabled(p)]
    own_keys = {pair_kv(p)[0].lower() for p in own}
    base = [p for p in (env_headers or [])
            if pair_enabled(p) and pair_kv(p)[0].lower() not in own_keys]
    return base + own


async def _resolve_perf_env(c: PerfCase, ctx) -> dict[str, Any]:
    """性能执行的环境层（全局 ⊕ 环境）。ctx=None 只出现在直接调执行器的单测里，
    保持旧行为（不解析变量/域名）；HTTP 与 worker 两条路都带 ctx，走 env_resolve。"""
    if ctx is None:
        return {"vars": {}, "headers": [], "domains": [], "env_name": None}
    spec = REGISTRY.get("env_resolve")
    if spec is None:
        raise ApiError("internal_error", "env_resolve 未注册（服务尚未初始化完成）", 500)
    out = await spec.handler(spec.model.model_validate(
        {"project_id": c.project_id, "env_id": c.env_id}), ctx)
    data = out.model_dump()
    return {
        "vars": {str(k): str(v) for k, v in (data.get("vars") or [])},
        "headers": list(data.get("headers") or []),
        "domains": list(data.get("domains") or []),
        "env_name": data.get("env_name") or None,
    }


def _build_request_kwargs(c: PerfCase, variables: dict[str, str] | None = None,
                          env_headers: list | None = None) -> dict[str, Any]:
    variables = variables or {}
    kwargs: dict[str, Any] = {}
    headers = _merged_headers(env_headers, c.headers)
    if headers:
        # 读法走 pair_rows（= pair_kv 取前两位 + 第五位开关过滤）：`if len(h) == 2` 看着像防御，
        # 实际是 D378 那个洞——宽端的头存得进来（`perf_case_convert` 把 api 的 headers 原样塞进
        # PerfCase，绕过 perf 的窄校验），到这个推导里就静默消失，压测照跑照报成功，只是少发一个头。
        kwargs["headers"] = {render(str(k), variables): render(str(v), variables)
                             for k, v in pair_rows(headers)}
    body = dict(c.body or {})
    typ, content = body.get("type", "none"), body.get("content")
    if content:
        content = render(str(content), variables)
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
                   _client: httpx.AsyncClient | None = None,
                   on_sample_error: str = "continue",
                   variables: dict[str, str] | None = None,
                   env_headers: list | None = None,
                   domains: list | None = None) -> dict[str, Any]:
    """真发请求直到 duration 截止，返回汇总指标 + 每秒样本（不落库，落库由调用方做）。

    concurrency 个 worker 同时在跑；ramp_up 把它们的**启动时刻**错峰摊到 [0, ramp_up]；
    每个 worker 每轮请求后 sleep think_time（被 deadline 截断）。所有记录带完成时刻，
    按秒分桶。

    失败样本策略（词表 jmx_schemas.ON_SAMPLE_ERRORS，由 `_metrics_for_case` 从
    perf_case.on_sample_error 列传入；默认 continue = 历史行为"异常记 error 不中断整场"）。
    **本形态的关键事实（不假装与多采样器形态对称）**：一个 worker 每轮只发一条请求，
    "一轮迭代"就是"这一条请求"——所以 `startnextloop`（放弃本轮剩余 sampler）在这里
    与 `continue` **行为完全等价**：无"剩余 sampler"可放弃。代码里它显式并进 continue
    分支并在注释写明，而不是编造一个可观测差异。其余四值在本形态都有真实差别：
    - continue / startnextloop：记失败，下一轮照开。
    - stopthread：当前 worker 结束，其他 worker 与整场不受影响。
    - stoptest：优雅全局停——置位后不再有任何新请求发出；已在途的请求跑完并记录，
      各 worker 在检查点（轮顶 / think 前）收敛退出。
    - stoptestnow：立即全局停——置位后无新请求；在途请求跑完后**结果不进报表**
      （与 stoptest 的唯一可观测区别；触发停的那条失败样本本身已先入表，是既成事实）。
      think 不睡。
    提前收场时 actual_seconds 是真实墙钟，秒桶仍按 duration 铺满、后段为真实的 0。
    """
    dur = int(c.duration_seconds)
    conc = int(c.concurrency)
    ramp = max(0.0, float(c.ramp_up_seconds))
    think = max(0.0, float(c.think_time_seconds))
    timeout = c.timeout_ms / 1000.0
    assertions = [dict(a) for a in (c.assertions or [])]
    variables = variables or {}
    try:
        # 环境语义与 API 执行链同一套：先渲染 ${var}，相对路径再按默认域名补齐；
        # 绝对地址原样发（imported 的 localhost URL 不会被环境域名偷偷改写）。
        url = apply_domain(render(c.url, variables), domains or [], [])
        kwargs = _build_request_kwargs(c, variables, env_headers)
    except MissingVar as e:
        raise ApiError("validation_error", "缺少变量：${" + e.name + "}", 422,
                       {"var": e.name}) from e
    except DomainMissing as e:
        raise ApiError("validation_error", str(e), 422) from e
    policy = on_sample_error if on_sample_error in ON_SAMPLE_ERRORS else "continue"
    # record = (second_bucket, elapsed_ms, kind)  kind ∈ success/failed/error
    records: list[tuple[int, float, str]] = []
    records_lock = asyncio.Lock()
    start = time.monotonic()
    stop = start + dur
    stop_all = asyncio.Event()
    stop_now = False

    def request_stop(p: str) -> None:
        nonlocal stop_now
        if p == "stoptestnow":
            stop_now = True
        stop_all.set()

    owns_client = _client is None
    client = _client or httpx.AsyncClient(transport=transport if transport is not None else _transport,
                                          timeout=timeout, trust_env=False)
    try:
        async def worker(idx: int) -> None:
            allowed_at = start + (ramp * idx / conc if conc else 0)
            while True:
                # 检查点：开新轮之前（全局停在此收口）
                if stop_all.is_set():
                    return
                now = time.monotonic()
                if now >= stop:
                    return
                if now < allowed_at:
                    try:
                        await asyncio.wait_for(stop_all.wait(), min(allowed_at - now, stop - now))
                    except TimeoutError:
                        pass
                    continue
                t0 = time.monotonic()
                kind = "error"
                elapsed = (time.monotonic() - t0) * 1000
                try:
                    resp = await client.request(c.method.upper(), url, **kwargs)
                    elapsed = (time.monotonic() - t0) * 1000
                    text = resp.text
                    ok = _assert_ok(assertions, resp.status_code, resp.headers, text, elapsed)
                    kind = "success" if ok else "failed"
                except Exception:  # noqa: BLE001  连接/超时/断言解析失败统一记 error
                    elapsed = (time.monotonic() - t0) * 1000
                    kind = "error"
                done = time.monotonic()
                bucket = max(0, min(int(done - start), dur - 1))
                # 记录闸（stoptestnow）：全局立即停已置位，这条在途请求的结果不进报表。
                # 触发者自己不会误伤——stop_now 总在"自己的记录已进表"之后才置位。
                if stop_now:
                    return
                async with records_lock:
                    records.append((bucket, elapsed, kind))
                if kind != "success":
                    if policy == "stoptest":
                        request_stop(policy)
                        return
                    if policy == "stoptestnow":
                        request_stop(policy)
                        return
                    if policy == "stopthread":
                        return  # 只结束这个 worker，其他 worker 无感知
                    # continue / startnextloop：本形态每轮只有这一条请求，"跳过本轮剩余"
                    # 无剩余可跳——startnextloop 与 continue 等价（见 docstring），落回继续。
                # think 前检查点：等待不是请求，被全局停叫醒就别再等
                if think > 0:
                    left = stop - time.monotonic()
                    if left <= 0:
                        return
                    try:
                        await asyncio.wait_for(stop_all.wait(), min(think, left))
                    except TimeoutError:
                        pass
                    if stop_all.is_set():
                        return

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


# ── source 分派执行（Phase 4.3） ────────────────────────────────────────────
# models.py 的纪律：source != "request" 时 method/url/headers/body 是占位快照，
# 执行侧不许读。request → run_load（单请求形态，原路）；jmx/scenario → 读落库的
# thread_groups/csv_files 快照翻译成 RunPlan 再执行（executor_map）。
# 失败样本策略同纪律：request 读 perf_case.on_sample_error 列（下面唯一一处读点）；
# jmx/scenario 的组级策略在快照 thread_groups[].on_sample_error 里，由 build_run_plan
# 翻进 RunPlan.pools——引擎不接 case 列，"非 request 形态不读列"由签名保证。

async def _metrics_for_case(c: PerfCase, ctx=None) -> dict[str, Any]:
    source = (c.source or "request").lower()
    if source not in ("request", "jmx", "scenario"):
        raise ApiError("conflict", f"暂不支持的执行来源：{source}", 409, {"source": source})
    env = await _resolve_perf_env(c, ctx)
    if source == "request":
        return await run_load(c, on_sample_error=c.on_sample_error or "continue",
                              variables=env["vars"], env_headers=env["headers"],
                              domains=env["domains"])
    if not (c.thread_groups or []):
        raise ApiError("conflict", "用例没有落库的线程组快照，无法执行（请重新导入 JMX）", 409,
                       {"case_id": c.id})
    csv_bytes: dict[str, bytes] = {}
    if ctx is not None:
        csv_bytes = await _load_csv_blobs(ctx, c)
    base = default_domain(env["domains"])
    plan = _build_run_plan(list(c.thread_groups or []), list(c.csv_files or []), csv_bytes,
                           default_domain=base, env_vars=env["vars"])
    return await _execute_plan(plan, timeout_ms=c.timeout_ms,
                               env_vars=env["vars"], env_headers=env["headers"],
                               default_domain=base)


async def _load_csv_blobs(ctx, c: PerfCase) -> dict[str, bytes]:
    """按 csv_files[].file_id 经 REGISTRY 的 filelib 内部服务读原始字节（契约 1：零横向
    import，形状同 env/advanced_config 的证书读取先例）。file_id 是 file_entry.id，
    先 file_get 拿 blob id，再 file_blob_resolve 拿 base64 内容。"""
    import base64

    out: dict[str, bytes] = {}
    for entry in c.csv_files or []:
        file_id = str(entry.get("file_id") or "")
        if not file_id:
            continue
        fspec = REGISTRY.get("file_get")
        bspec = REGISTRY.get("file_blob_resolve")
        assert fspec is not None and bspec is not None, "filelib 内部服务未注册"
        finfo = await fspec.handler(fspec.model.model_validate(
            {"project_id": c.project_id, "file_id": file_id}), ctx)
        blob_id = getattr(getattr(finfo, "blob", None), "id", None)
        if not blob_id:
            continue
        bout = await bspec.handler(bspec.model.model_validate(
            {"project_id": c.project_id, "blob_id": blob_id}), ctx)
        out[file_id] = base64.b64decode(bout.content_b64)
    return out


async def _persist_run(db, c: PerfCase, metrics: dict, actor_id: str | None) -> PerfRun:
    # 并发/时长优先取**本次执行实际使用**的值（execute_plan 带回）；run_load（单请求
    # 形态）不带这两个键，回落用例列——两条路径的 run 行都记真话而不是抄快照。
    run = PerfRun(
        id=new_id(), project_id=c.project_id, case_id=c.id, case_name=c.name,
        status=metrics["status"], total_requests=metrics["total_requests"],
        success=metrics["success"], failed=metrics["failed"], error=metrics["error"],
        avg_ms=metrics["avg_ms"], min_ms=metrics["min_ms"], max_ms=metrics["max_ms"],
        p50_ms=metrics["p50_ms"], p90_ms=metrics["p90_ms"], p95_ms=metrics["p95_ms"],
        p99_ms=metrics["p99_ms"], rps=metrics["rps"], error_rate=metrics["error_rate"],
        duration_seconds=int(metrics.get("duration_seconds") or c.duration_seconds),
        actual_seconds=metrics["actual_seconds"],
        concurrency=int(metrics.get("concurrency") or c.concurrency),
        env_id=c.env_id, created_by=actor_id,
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


async def _gate_new_case(ctx, project_id: str) -> None:
    """新建性能用例前的两道项目级门（G10 归档 / G25 配额），五个建入口共用一个口子。

    为什么是这五个而不是只有 perf_case_create：配额数的是 `perf_case` 行数
    （iam/quota_services.py:133 `_perf_case`），所以**任何一条长出 PerfCase 行的路都必须
    过门**——只钉 create 等于给了四条绕门路线（copy / convert / import-jmx /
    from-scenario 全吃 `performance:case:create`，谁都不会去找 create 那条门）。
    api 域当初只有两个插入点，所以那里写成两处；这里是五个，改成收敛成一个函数——
    五个调用点各写一遍顺序，早晚会有一处写反。

    顺序 = 归档 → 配额，且都在任何"这一条行不行"的判断（重名、JMX 节点拒绝、
    数据集缺 CSV）之前：先答「这个地方能不能长新资产」，再答「这一条行不行」。
    反过来的话，配额已满的空间里用户会先被引去改名/改文件，白跑一趟还会让他以为
    409 是那一步搞出来的。见 shared/project_gate 与 shared/quota_gate 的文件头。

    `adding` 全为 1：这五个服务每个都只落一行（JMX 导入再怎么多线程组也只建一条
    PerfCase，与 api 域 import 一次落几百行不是一回事）。
    """
    await ensure_project_writable(ctx, project_id)
    await quota_gate(ctx, project_id, kind="performance", module="performance")


@service(
    perm="performance:case:create", effect="write", name="perf_case_create",
    description="创建性能用例（HTTP 请求形态 + 并发/持续/爬坡/思考时间/超时等负载参数）",
    http={"method": "POST", "path": "/performance-cases", "tags": ["performance"], "status": 201},
)
async def perf_case_create(payload: schemas.PerfCaseCreateIn, ctx) -> schemas.PerfCaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:create")
    assert ctx.db is not None
    await _gate_new_case(ctx, payload.project_id)
    c = PerfCase(
        project_id=payload.project_id, name=payload.name, method=payload.method, url=payload.url,
        headers=[list(h) for h in payload.headers], body=_body_dump(payload.body),
        assertions=[a.model_dump(exclude_none=False) for a in payload.assertions],
        concurrency=payload.concurrency, duration_seconds=payload.duration_seconds,
        ramp_up_seconds=payload.ramp_up_seconds, think_time_seconds=payload.think_time_seconds,
        timeout_ms=payload.timeout_ms, on_sample_error=payload.on_sample_error,
        env_id=payload.env_id, tags=_tags_dump(payload.tags),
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
    # D47-b 步 5a 口径（逐字对齐 adb_test/case_services.py:157-168 的先例）：
    # cursor 与 current 二选一。「我在哪」的两套真相一起到场是调用方的 bug，
    # 静默择一会把错位藏进翻页里，所以大声 400。
    if payload.current is not None and payload.cursor is not None:
        raise ApiError("bad_request", "cursor 与 current 只能给一个", 400,
                       {"cursor": payload.cursor, "current": payload.current})
    # 本页没有手工排序轴（不像 adb 的 sort_key），两种模式的 ORDER BY 同一条 id，
    # total 与 items 吃同一份 WHERE（筛选在前、数数在后）。
    page = (await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
            if payload.current is not None else
            await paginate(ctx.db, stmt, cursor_col=PerfCase.id, row_key=lambda r: r.id,
                           cursor=payload.cursor, size=payload.size))
    vnames = await version_names(ctx.db, payload.project_id, {c.version_id for c in page.items})
    env_names = await _env_names(ctx.db, {c.env_id for c in page.items if c.env_id})
    # F-16「报告数」跨两枚权限位：本页的门是 performance:case:read（上面 ctx.require），
    # 而报告列表的门是 performance:report:read（perf_run_list）。两枚可以一个有一个无，
    # 所以这里**必须**用 match_perm 而不是 ctx.require —— 后者缺位抛 403，会把整页打死，
    # 而缺位只该让这一列为空（三态里的 None），列表照常 200。
    # 判位的写法与本仓同族先例一致：adb_test/device_services.py:908 `may_see =
    # match_perm(ctx.perms, ...)`（「明细按读位给不给、整请求不放行」的同一把尺）。
    # 没有报告读位的人看到「报告数 7」却点不进任何报告，是把权限裂缝画成 UI bug。
    may_read_runs = match_perm(ctx.perms, "performance:report:read")
    run_counts = (await _run_counts(ctx.db, {c.id for c in page.items})
                  if may_read_runs else None)
    return Page(items=[await _case_out(ctx.db, c, vnames, env_names, run_counts)
                       for c in page.items],
                next_cursor=page.next_cursor, total=page.total)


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
              "think_time_seconds", "timeout_ms", "on_sample_error", "project_public")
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
    await _gate_new_case(ctx, payload.project_id)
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
        on_sample_error=src.on_sample_error,
        env_id=src.env_id, tags=src.tags, description=src.description,
        project_public=src.project_public,
        # 「版本完整复制」照旧，但只在源**有**版本时成立：源是 NULL（老数据、或版本开关
        # 关着时建的）时不跟着造一个新 NULL，而是走 `resolve_version_id` 的默认口径 ——
        # 复制是个新资产，就该和另外四条创建路径（本文件里那四处 resolve_version_id）
        # 同一个落法。复制是全模块唯一绕过那个出口的创建路径，绕过的后果就是「明明项目
        # 有默认版本，副本却筛不出来」。代价要认：用户刻意把源解绑（NULL）后复制，
        # 副本会落到默认版本而不是跟着解绑 —— 宁要「新资产落默认」这条统一口径，
        # 也不要一个只有复制路径才有的例外。
        version_id=src.version_id or await resolve_version_id(ctx.db, src.project_id, None),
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
    # 关掉的行整行不参与转换，所以「宽度没搬全」也只量**搬得过来的那些行**：一个用户
    # 关掉了带描述的头，说他"有元信息没搬"是白挨一条噪音。量 `kept_src` 而不是量
    # `headers`（那是 pair_kv 之后的两位表，永远不会有 >2 的行）。
    kept_src = [h for h in (req.get("headers") or []) if h and pair_enabled(h)]
    headers = [list(pair_kv(h)) for h in kept_src]
    if any(len(h) > 2 for h in kept_src):
        # perf 的 headers 词表按口径只认二元（`performance/schemas.check_pairs` 的刻意窄）。
        # 转换这一头绕过 pydantic 直接构造 PerfCase，不整理就会存进 perf 自己写入口拒绝的档
        # （下次在页面上改这个用例 ⇒ 422）。多出来的槽位是必填/描述，本来就不参与发请求。
        discarded.append(schemas.ConvertDiscard(
            field="headers", reason="压测用例的请求头只存名与值，源接头的必填/描述两列不搬"))
    if any(not pair_enabled(h) for h in (req.get("headers") or []) if h):
        # 关掉的行不搬（D491）。不写这一句就是"源接口关着的头，转成压测之后自己开了"——
        # 压测看的是吞吐，多一个本不该发的头会改变被测系统的行为，比"少发一个"更坏。
        # 这条与上面那条是**两个洞**：上面那条是"宽度不搬"（元信息本来不发），
        # 这一条是"关掉的行被搬成开着的行"（语义反了）。所以两份清单分开、各自点名。
        discarded.append(schemas.ConvertDiscard(
            field="headers", reason="压测用例无启用开关，源接口关掉的请求头整行不搬"))
    if req.get("params"):
        discarded.append(schemas.ConvertDiscard(
            field="params", reason="性能用例无查询参数槽位（只压 method+url+headers+body）"))
    if req.get("auth"):
        discarded.append(schemas.ConvertDiscard(field="auth", reason="性能用例无认证槽位"))
    if req.get("assertions"):
        discarded.append(schemas.ConvertDiscard(
            field="assertions", reason="按口径不搬断言（压测看吞吐/时延，不看逐条断言）"))
    body = req.get("body") or {"type": "none", "content": None}
    # perf 的词表比 api 窄（perf `RequestBody.type` 没有 D489 的 form-data，压测也没有字段表的
    # 概念位）。这里必须**显式**拦：本函数产出的字典是直接塞进 `PerfCase(body=...)` 的，
    # 绕过了 pydantic——不拦就存进一个压测执行层读不出的档（`_build_request_kwargs` 把它当裸
    # content 发出去，没有 boundary，服务端读到坏请求），存得进来、跑得起来、结果照绿。
    # 词表只问 pydantic 自己拿，不再手抄一份 set（抄一份 = 迟早和 Literal 对不上）。
    try:
        body_dict = schemas.RequestBody.model_validate(
            {"type": body.get("type", "none"), "content": body.get("content")}).model_dump()
    except ValidationError:
        discarded.append(schemas.ConvertDiscard(
            field="body", reason=f"压测用例不支持 body 类型 {body.get('type')}，"
                                 "按无体转换（源接口不受影响）"))
        body_dict = {"type": "none", "content": None}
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
    await _gate_new_case(ctx, payload.project_id)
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
    metrics = await _metrics_for_case(c, ctx)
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
            # source 分派同 perf_case_run：worker 侧没有登录态 ctx，用创建者快照重建
            # （csv blob 读取按创建者权限过 filelib 门，同 schedule 的 actor 口径）
            from app.core.service import ctx_from_actor
            metrics = await _metrics_for_case(c, ctx_from_actor(actor, db))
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


# ── G07：JMX 导入（预览 + 提交） ─────────────────────────────────────────────
# 预览 = 解析（jmx.parse_jmx 纯函数）；提交 = 同一份 JmxPreview 原样回传 + 压力覆盖，
# 落进 thread_groups/csv_files 快照。"预览与落库同一份解析结果"钉在类型上：commit 的
# 入参模型就是预览的返回模型（jmx_schemas.JmxPreview），没有第二条解析路径。

import base64  # noqa: E402  （放使用点附近：与文件既有"函数体内 import"纪律同一取向）

from app.modules.performance import jmx as jmx_parse  # noqa: E402
from app.modules.performance import jmx_schemas  # noqa: E402


async def _registry_call(name: str, payload: dict, ctx) -> Any:
    spec = REGISTRY.get(name)
    if spec is None:
        raise ApiError("internal_error", name + " 未注册（服务尚未初始化完成）", 500)
    return await spec.handler(spec.model.model_validate(payload), ctx)


async def _blob_bytes(ctx, project_id: str, file_id: str) -> tuple[str, bytes]:
    """file_entry.id → (文件名, 原始字节)。经 filelib 内部服务，契约 1 零横向 import。"""
    finfo = await _registry_call("file_get", {"project_id": project_id, "file_id": file_id}, ctx)
    blob_id = getattr(getattr(finfo, "blob", None), "id", None)
    if not blob_id:
        raise ApiError("not_found", "文件内容不存在", 404, {"file_id": file_id})
    bout = await _registry_call("file_blob_resolve",
                                {"project_id": project_id, "blob_id": blob_id}, ctx)
    return finfo.name, base64.b64decode(bout.content_b64)


@service(
    perm="performance:case:create", effect="read", name="perf_case_import_preview",
    description="JMX 导入预览：解析线程组/请求/CSV/断言，逐节点给出 支持/忽略/拒绝 三张清单；"
                "返回体原样作为提交入参（预览与落库同一份解析结果）",
    http={"method": "POST", "path": "/performance-cases/import-jmx/preview", "tags": ["performance"]},
)
async def perf_case_import_preview(payload: jmx_schemas.ImportPreviewIn,
                                   ctx) -> jmx_schemas.JmxPreview:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:create")
    assert ctx.db is not None
    jmx_name, jmx_bytes = await _blob_bytes(ctx, payload.project_id, payload.file_id)
    csv_bytes: dict[str, bytes] = {}
    for f in payload.csv_files:
        _, data = await _blob_bytes(ctx, payload.project_id, f.file_id)
        csv_bytes[f.name] = data
    return jmx_parse.parse_jmx(jmx_bytes, source_file=jmx_name, csv_bytes=csv_bytes)


def _apply_overrides(preview: jmx_schemas.JmxPreview, overrides: list[jmx_schemas.LoadOverrideIn],
                     ) -> jmx_schemas.JmxPreview:
    """压力页签的显式覆盖写回线程组（改完再校验上限）——这是"预览即落库"的唯一合法
    变形通道：用户没覆盖的字段保持 JMX 原值，覆盖了什么前端预览里就显示什么。"""
    by_name = {o.name: o for o in overrides}
    if not by_name:
        return preview
    groups = []
    for g in preview.thread_groups:
        o = by_name.get(g.name)
        if o is None:
            groups.append(g)
            continue
        groups.append(g.model_copy(update={
            k: v for k, v in (("threads", o.threads), ("ramp_seconds", o.ramp_seconds),
                              ("duration_seconds", o.duration_seconds),
                              ("on_sample_error", o.on_sample_error)) if v is not None}))
    unknown = set(by_name) - {g.name for g in preview.thread_groups}
    if unknown:
        raise ApiError("validation_error", "压力覆盖里的线程组名在预览里不存在：" + "、".join(sorted(unknown)),
                       422, {"groups": sorted(unknown)})
    return preview.model_copy(update={"thread_groups": groups})


def _validate_loaded_preview(preview: jmx_schemas.JmxPreview) -> None:
    """覆盖合并后的最终校验：JMX 里的原始值可以超限显示（预览必须说真话），但落库/执行
    不许超过本仓引擎承诺的能力（jmx_schemas 模块头的出处注释）。"""
    for g in preview.thread_groups:
        if g.threads > jmx_schemas.THREADS_MAX:
            raise ApiError("validation_error",
                           f"线程组「{g.name}」并发 {g.threads} 超过引擎上限 {jmx_schemas.THREADS_MAX}"
                           "（单进程 asyncio 池口径），请在压力页签改小后提交", 422,
                           {"group": g.name, "threads": g.threads})
        if g.duration_seconds > jmx_schemas.DURATION_MAX_SECONDS:
            raise ApiError("validation_error",
                           f"线程组「{g.name}」持续 {g.duration_seconds}s 超过引擎上限 "
                           f"{jmx_schemas.DURATION_MAX_SECONDS}s，请在压力页签改小后提交", 422,
                           {"group": g.name, "duration_seconds": g.duration_seconds})
        if g.ramp_seconds > g.duration_seconds:
            raise ApiError("validation_error", f"线程组「{g.name}」爬坡秒数不能大于持续时间", 422,
                           {"group": g.name})


@service(
    perm="performance:case:create", effect="write", name="perf_case_import_commit",
    description="JMX 导入提交：预览结果原样回传（可带压力覆盖），拒绝节点非空则阻断；"
                "解析快照落 thread_groups/csv_files，执行读快照不重解 XML",
    http={"method": "POST", "path": "/performance-cases/import-jmx", "tags": ["performance"], "status": 201},
)
async def perf_case_import_commit(payload: jmx_schemas.ImportCommitIn,
                                  ctx) -> schemas.PerfCaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:create")
    assert ctx.db is not None
    await _gate_new_case(ctx, payload.project_id)
    if payload.preview.has_rejects or payload.preview.counts.get("rejected"):
        rejects = [n.model_dump() for n in payload.preview.nodes if n.verdict == "rejected"]
        raise ApiError("conflict", "JMX 含不支持且影响流量结论的节点，先按清单改文件再提交", 409,
                       {"rejected": rejects})
    preview = _apply_overrides(payload.preview, payload.load_overrides)
    _validate_loaded_preview(preview)
    # JMX 本体必须真实存在于本项目文件库（预览与提交之间可能被删）；字节不再解析——
    # 落库的就是预览那份快照，重解析反而制造"第二份真相"。
    await _blob_bytes(ctx, payload.project_id, payload.jmx_file_id)
    # CSV：每个数据集必须匹配到一个提交文件（执行期要读行）；列名以提交时重读为准
    # （预览与提交之间 CSV 可能被换掉，列对不上会被执行期列校验拦，这里先给明确报错）。
    csv_rows: list[dict] = []
    for ds in preview.csv_datasets:
        match = next((f for f in payload.csv_files if f.name.lower().rsplit("/", 1)[-1]
                      == ds.basename.lower()), None)
        if match is None:
            raise ApiError("conflict", f"数据集「{ds.name}」缺少对应 CSV 文件：{ds.basename}", 409,
                           {"dataset": ds.name, "basename": ds.basename})
        _, data = await _blob_bytes(ctx, payload.project_id, match.file_id)
        cols = jmx_parse.csv_columns(data, ds.has_header) or ds.columns
        if not cols:
            raise ApiError("validation_error",
                           f"数据集「{ds.name}」无法读出列名（缺表头且 JMX 未声明 variableNames）", 422,
                           {"dataset": ds.name})
        csv_rows.append({"name": ds.name, "file_id": match.file_id, "basename": ds.basename,
                         "columns": cols, "has_header": ds.has_header, "recycle": ds.recycle})
    first = preview.thread_groups[0].samplers[0] if preview.thread_groups and \
        preview.thread_groups[0].samplers else None
    c = PerfCase(
        project_id=payload.project_id, name=payload.name,
        # 占位快照（models.py 纪律：source != request 时执行侧不许读这几列）：
        # 取首个请求只为列表页"长得像有内容"，不代表执行形状。截到列宽（2000/10）。
        method=(first.method if first else "GET")[:10], url=(first.url if first else "")[:2000],
        headers=[list(h) for h in (first.headers if first else [])],
        body=dict(first.body if first else {"type": "none", "content": None}),
        assertions=[a.model_dump() for a in (first.assertions if first else [])],
        concurrency=max(g.threads for g in preview.thread_groups),
        duration_seconds=max(g.duration_seconds for g in preview.thread_groups),
        ramp_up_seconds=preview.thread_groups[0].ramp_seconds,
        think_time_seconds=0, timeout_ms=payload.timeout_ms,
        env_id=payload.env_id, tags=_tags_dump(payload.tags), description=payload.description,
        project_public=payload.project_public,
        version_id=await resolve_version_id(ctx.db, payload.project_id, payload.version_id),
        created_by=ctx.user_id, created_by_name=ctx.user_name or ctx.user_id,
        source="jmx", jmx_file_id=payload.jmx_file_id,
        thread_groups=[g.model_dump() for g in preview.thread_groups],
        csv_files=csv_rows,
    )
    ctx.db.add(c)
    await ctx.db.commit()
    return await _case_out(ctx.db, c)


@service(
    perm="performance:case:create", effect="write", name="perf_case_from_scenario",
    description="引用接口场景建压测用例：场景内全部 HTTP 步骤按顺序映射为线程组采样器，"
                "负载参数入参给定；抄一次后各自演化（source_scenario_id 只做溯源不级联）",
    http={"method": "POST", "path": "/performance-cases/from-scenario", "tags": ["performance"], "status": 201},
)
async def perf_case_from_scenario(payload: jmx_schemas.FromScenarioIn,
                                  ctx) -> schemas.PerfCaseConvertOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:create")
    assert ctx.db is not None
    await _gate_new_case(ctx, payload.project_id)
    spec = REGISTRY.get("scenario_resolve")
    assert spec is not None, "scenario_resolve 服务未注册"
    out = await spec.handler(spec.model.model_validate({
        "project_id": payload.project_id, "scenario_id": payload.scenario_id,
    }), ctx)
    reqs = _first_http_requests(out.step_graph)
    if not reqs:
        raise ApiError("conflict", "场景里没有可直接压测的 HTTP 请求步骤", 409,
                       {"scenario_id": payload.scenario_id})
    # 与 convert 同口径的诚实清单：非 HTTP 步骤/提取器/步骤间变量传递不搬，逐条回显
    discarded = [
        schemas.ConvertDiscard(
            field="steps", reason=f"场景共 {len(reqs)} 个 HTTP 步骤全部映射为顺序采样器；"
                                  "步骤间变量传递与非 HTTP 步骤不参与压测"),
        schemas.ConvertDiscard(
            field="extractors", reason="提取器是执行期动作，压测引擎无变量池"),
    ]
    think_ms = int(payload.think_time_seconds * 1000)
    from app.modules.performance.jmx import _vars_in
    samplers = []
    for req in reqs:
        fields, _ = _perf_from_request(req)
        samplers.append({
            "name": (fields["url"][:100] or "请求"), "method": fields["method"], "url": fields["url"],
            "headers": fields["headers"], "body": fields["body"], "think_ms": think_ms,
            "assertions": [], "variables": _vars_in(fields["url"], str(fields["body"].get("content") or "")),
        })
    groups = [{"name": (out.scenario_name or "场景")[:100], "threads": payload.threads,
               "ramp_seconds": payload.ramp_seconds, "loops": -1,
               # 快照显式带组级失败策略（执行读快照不读列，services.py:316-318 的纪律）：
               # 缺键虽会兜底 continue，但快照里写明才是"预览即落库"的诚实形态——所以这一键
               # 取用户选的 payload.on_sample_error，而不是硬编码 continue。
               "on_sample_error": payload.on_sample_error,
               "duration_seconds": payload.duration_seconds, "samplers": samplers}]
    src_name = out.scenario_name or payload.scenario_id
    name = (payload.name or src_name + "（压测）").strip()
    dup = (await ctx.db.execute(select(PerfCase.id).where(
        PerfCase.project_id == payload.project_id, PerfCase.name == name,
        PerfCase.status == "normal").limit(1))).first()
    if dup is not None:
        name = name + " - 副本"
    first = samplers[0]
    c = PerfCase(
        project_id=payload.project_id, name=name,
        method=first["method"][:10], url=first["url"][:2000],  # 占位快照，同 jmx 提交口径
        headers=first["headers"], body=first["body"],
        concurrency=payload.threads, duration_seconds=payload.duration_seconds,
        ramp_up_seconds=payload.ramp_seconds, think_time_seconds=payload.think_time_seconds,
        timeout_ms=payload.timeout_ms, env_id=payload.env_id, tags=_tags_dump(payload.tags),
        description=payload.description, project_public=payload.project_public,
        version_id=await resolve_version_id(ctx.db, payload.project_id, payload.version_id),
        created_by=ctx.user_id, created_by_name=ctx.user_name or ctx.user_id,
        source="scenario", source_scenario_id=payload.scenario_id,
        thread_groups=groups, csv_files=[],
    )
    ctx.db.add(c)
    await ctx.db.commit()
    return schemas.PerfCaseConvertOut(
        perf_case=await _case_out(ctx.db, c),
        source={"kind": "scenario", "id": payload.scenario_id, "name": src_name},
        discarded=discarded,
    )
