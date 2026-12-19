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
import math
import os
import socket
import time
from collections.abc import Awaitable, Callable, Mapping
from datetime import UTC, datetime
from typing import TYPE_CHECKING, Any

import httpx
from pydantic import ValidationError
from sqlalchemy import and_, column, func, or_, select, table
from sqlalchemy import delete as sa_delete

from app.core.db import new_id
from app.core.errors import (
    ApiError,
    Page,
    # count_of：D602b 键集路径要回 total（with_total=True 时），与页码路径同一个计数实现，
    # 不在这里另写一条 COUNT —— 两处各数一次就是「页脚数字和翻页对不上」的温床。
    count_of,
    decode_cursor,
    encode_cursor,
    paginate,
    paginate_page,
)
from app.core.permissions import match_perm
from app.core.registry import REGISTRY
from app.core.service import ServiceResult, ensure_project_access, service
from app.core.versioning import assert_version, resolve_version_id, version_names
from app.modules.performance import schemas
from app.modules.performance.executor_map import (
    ExternalStopWatcher,
    ReqRecord,
    _http_timeout,
    _request_bytes,
    aggregate_request_stats,
    apply_domain_bind,
    build_error_log,
    custom_code_reason,
    normalize_bindings,
)
from app.modules.performance.executor_map import assert_fail_reason as _assert_fail_reason
from app.modules.performance.executor_map import build_run_plan as _build_run_plan
from app.modules.performance.executor_map import execute_plan as _execute_plan
from app.modules.performance.executor_map import percentile as _percentile
from app.modules.performance.jmx_schemas import ON_SAMPLE_ERRORS
from app.modules.performance.models import (
    PerfCase,
    PerfCaseFollower,
    PerfCaseVersion,
    PerfRun,
    PerfRunSample,
)
from app.shared.env_domains import DomainMissing, apply_domain, default_domain
from app.shared.filters import _like
from app.shared.object_change import ObjectChange, record_change
from app.shared.pairs import pair_enabled, pair_kv, pair_rows
from app.shared.plan_refs import plan_blocked, plan_refs
from app.shared.project_gate import ensure_project_writable
from app.shared.quota_gate import quota_gate
from app.shared.reorder import ReorderIn, ReorderOut, reorder_subset, sort_key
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


# ── 运行期取消旗标（D590：运行中停止）──────────────────────────────────────
#
# 形状抄 scenario 引擎的取消先例（scenario/engine/events.py）：停止指令写进事件总线的
# 一个带 TTL 的键，执行侧按 EXTERNAL_STOP_POLL_S 的节奏轮询。perf 一期是单进程执行，
# 但取消旗标必须走进程外通道——停止请求可能落在另一个 worker/进程上，同进程标志位
# 看不见它。TTL 同 scenario 的 CANCEL_TTL_S（24h）：旗标是"这次运行的意图"，不是
# 实时状态，执行最长 duration 秒（上限 60s，见 schemas），24h 远大于它，过期只可能是
# 清理遗漏，宁可多留不可早丢。
PERF_CANCEL_TTL_S = 86_400


def perf_cancel_key(run_id: str) -> str:
    """取消旗标键名。与 scenario 的 "cancel."+run_id 同形但不同命名空间——
    两个域各自一套 run_id，分开前缀避免互踩（eventbus 键是全局的）。"""
    return "perf.cancel." + run_id


async def request_perf_cancel(run_id: str, reason: str = "user") -> None:
    """写取消旗标：执行侧下一个轮询点（≤0.5s）就会收敛停止。"""
    from app.core.eventbus import get_bus

    await get_bus().set_key(perf_cancel_key(run_id), reason, ttl=PERF_CANCEL_TTL_S)


async def clear_perf_cancel(run_id: str) -> None:
    """清旗标（运行收敛后调用，避免残留旗标误伤下一次同 run_id 的执行——run_id
    是 new_id() 每次新发，残留主要防的是同 id 重放与键堆积）。"""
    from app.core.eventbus import get_bus

    await get_bus().del_key(perf_cancel_key(run_id))


def perf_stop_signal_factory(run_id: str) -> Callable[[], Awaitable[bool]]:
    """造一个「该 run 是否被要求停止」的轮询回调，交给执行引擎（stop_signal 参数）。

    信号源异常 = 不停：取消通道（Redis）抖动不该误杀一场正跑着的压测——
    与 ExternalStopWatcher 的容错口径一致（见 executor_map 同名类 docstring）。"""
    async def _signal() -> bool:
        from app.core.eventbus import get_bus

        try:
            return await get_bus().exists_key(perf_cancel_key(run_id))
        except Exception:  # noqa: BLE001  信号源异常 = 不停（见 docstring）
            return False

    return _signal


PERF_CASE_RUN_TASK_NAME = "perf_case.run"  # 与 schedule.service、app.worker 三处同名一致

# inline 兜底：celery 任务在 web 进程内 asyncio.create_task 起的强引用（防 GC 回收未完成协程）。
# 形状逐字同 scenario/orchestration._PENDING（同一条「任务不能被提前回收」的理由）。
_PENDING: set[asyncio.Task] = set()


def _clean_actor(actor: Mapping | None) -> dict | None:
    """身份快照转 JSON 原生：set 进不了 Celery 的 json 序列化，也不该进。"""
    if not actor:
        return None
    out: dict[str, Any] = {}
    for k, v in dict(actor).items():
        out[k] = sorted(str(x) for x in v) if isinstance(v, (set, frozenset)) else v
    return out


def _celery_client():
    """惰性 Celery 客户端（形状逐字同 scenario/orchestration._celery_client）。

    broker 跟着**当前** settings.redis_url 走（不是模块 import 时烘焙），测试才能换 URL 验
    「broker 不可达 → 503」。任务名投递不 import worker 引擎（R42：不静默降级）。
    """
    from celery import Celery

    from app.core.config import get_settings

    s = get_settings()
    return Celery("testpilot-perf-enqueue", broker=s.redis_url, backend=s.redis_url)


async def _broker_alive() -> bool:
    """探一次 broker（不排队不重试）：连不上与 worker 没起同一处理——都是「现在没人能跑」，
    同一个 503 文案足以指路。形状逐字同 scenario/orchestration._broker_alive。

    探针用 kombu（Celery 自带）连 settings.redis_url，跟着当前配置走；同步 socket 探针在 async
    端点里是一次受 timeout=2s 约束的阻塞——换来「投不出去的 run 根本不会被建出来」。
    """
    from kombu import Connection

    from app.core.config import get_settings

    try:
        with Connection(get_settings().redis_url) as conn:
            conn.ensure_connection(max_retries=0, timeout=2)
    except Exception:
        return False
    return True


def _worker_owner() -> str:
    """租约持有人的可辨识名：崩溃排查时「被谁持有」是唯一可观察证据（同 scenario）。"""
    return "worker-" + socket.gethostname() + "-" + str(os.getpid())


def _actor_from_ctx(ctx) -> dict:
    """HTTP 入口（登录态）→ 身份快照随 run 走（同 scenario/services._actor_from）。

    perf 引擎不反查 IAM；csv blob 读取按快照里的创建者权限过 filelib 门（同 schedule 口径）。
    """
    return {"user_id": ctx.user_id, "user_name": ctx.user_name,
            "is_system_admin": bool(ctx.is_system_admin),
            "perms": set(ctx.perms or set()), "entry": ctx.entry}


def _advanced_runtime(c: PerfCase) -> dict[str, Any]:
    """高级配置 → 执行核可直接消费的参数集（缺省/None 全是我安全默认）。

    params 的 enable=false 行不参与变量表（MS 参数表有启用开关）；params 优先级在环境
    变量之后、数据集之前（run_load/execute_plan 的变量合并口径）。其余属性/脚本缓存
    本引擎无消费方（不跑 JVM），不在这假装能生效。
    """
    adv = getattr(c, "advanced_config", None) or {}
    params: dict[str, str] = {}
    for row in adv.get("params") or []:
        if isinstance(row, dict) and row.get("name") and row.get("enable", True) is not False:
            params[str(row["name"])] = str(row.get("value") or "")
    gran = adv.get("granularity")
    return {
        "connect_timeout_ms": adv.get("connect_timeout_ms"),
        "response_timeout_ms": adv.get("response_timeout_ms"),
        "granularity": int(gran) if isinstance(gran, int) and gran > 0 else 1,
        "custom_http_codes": [int(x) for x in (adv.get("custom_http_codes") or [])
                              if isinstance(x, int)],
        "domain_bind": list(adv.get("domain_bind") or []),
        "params": params,
    }


async def _preflight_perf_case(c: PerfCase, ctx) -> None:
    """预检变量/域名：入队前把「缺变量 / 域名没配」这类**确定会炸**的输入拦成 422。

    与 run_load 的渲染口径同源（_resolve_perf_env + apply_domain + render），但**只验不发**：
    异步化后请求是入队后在 worker 里真发的，若不预检，一条缺变量的用例会先落 queued 行再
    在 worker 里炸成 error run——用户看见一个永远 queued 或凭空 error 的报告。预检把这个
    确定性失败留在点「运行」的当场（422），不落任何 run 行。MissingVar/DomainMissing 是
    render/apply_domain 唯一会抛的可预期校验错，其余异常一律不在此吞（那不是入参问题）。
    """
    env = await _resolve_perf_env(c, ctx)
    vars_with_params = {**env["vars"], **_advanced_runtime(c)["params"]}
    # apply_domain 只在相对路径补域名；缺域名会在这里抛。kwargs 一并预检：body/headers 的
    # 渲染错误与 url 同源，别等 worker 里才炸。真发请求时 run_load 会按同一套重算一遍。
    # 预检当场把 MissingVar/DomainMissing 转成与 run_load 同形的 422（不落 run 行）——
    # 异步化后请求在 worker 里才真发，不在这拦就会变成一条凭空 error 的 queued 报告。
    try:
        apply_domain(render(c.url, vars_with_params), env["domains"], [])
        _build_request_kwargs(c, vars_with_params, env["headers"])
    except MissingVar as e:
        raise ApiError("validation_error", "缺少变量： + e.name + ", 422,
                       {"var": e.name}) from e
    except DomainMissing as e:
        raise ApiError("validation_error", str(e), 422) from e


async def _enqueue_perf_case(db, c: PerfCase, actor: dict, *, transport: Any = None) -> str:
    """建 queued run 行并投递，返回 run_id。异步化核心，顺序抄 scenario/orchestration.enqueue。

    先探 broker → 再落 queued 行 → 再 send：投不出去就不该留下永远 queued 的孤儿 run 行。
    send 万一失败（探完活后 broker 恰死）：删行后 503，同样不留孤儿。inline 模式（pytest/e2e）
    同进程 create_task 跑 _run_perf_queued，返回 queued——测试轮询到终态。
    """
    from app.core.config import get_settings

    mode = get_settings().exec_mode
    if mode == "celery" and not await _broker_alive():
        raise ApiError("executor_unavailable",
                       "执行器不可用：worker 未启动或 broker 不可达。启动命令："
                       "celery -A app.worker:celery_app worker --pool=solo（R42：不静默降级）",
                       503)
    run_id = new_id()
    run = PerfRun(id=run_id, project_id=c.project_id, case_id=c.id, case_name=c.name,
                  status="queued", created_by=actor.get("user_id") if actor else None,
                  env_id=c.env_id,
                  # D593 前置：本函数是**界面上点执行**那条腿，所以这一档恒为 manual。
                  # 定时腿在 schedule.service._precreate_perf_run 里自己写 schedule——两个
                  # 投递点各写自己那一档，不在这里靠调用方传参（传参就能传错，而这条腿
                  # 只有一个调用方，来源是确定的）。
                  trigger_source="manual",
                  # 0134：报告版本快照 = 投递时刻用例所属版本（之后用例换版本不回头改历史报告）。
                  version_id=c.version_id)
    db.add(run)
    await db.commit()
    if mode == "celery":
        try:
            _celery_client().send_task(PERF_CASE_RUN_TASK_NAME,
                                       args=[c.project_id, c.id, _clean_actor(actor), run_id],
                                       task_id=run_id, queue=get_settings().task_queue)
        except Exception as e:
            await db.delete(run)  # 行是这次调用建的，删它不伤任何人
            await db.commit()
            raise ApiError("executor_unavailable",
                           "任务投递失败（broker 不可达）：worker 未启动？" + str(e)[:120],
                           503) from e
    else:
        task = asyncio.create_task(_run_perf_queued(run_id, actor=actor, transport=transport))
        _PENDING.add(task)
        task.add_done_callback(_PENDING.discard)
    return run_id


async def _run_perf_queued(run_id: str, *, actor: dict | None = None,
                           transport: Any = None) -> None:
    """inline 兜底的任务壳（形状逐字同 scenario/orchestration._amain）：领取 → 执行 → 回写。

    引擎 import 全在 amain_perf_case 体内（_task_session 函数体内），本壳只碰 core 层与 DB。
    """
    eng, maker = _task_session()
    try:
        await _execute_claimed(run_id, actor=actor, transport=transport, maker=maker)
    finally:
        await eng.dispose()  # NullPool：不 dispose 会把连接泄漏在这个任务的循环里（同 scenario）


async def _execute_claimed(run_id: str, *, actor: dict | None, transport: Any, maker) -> None:
    """真正跑一次已领取的 queued run：running → 真压测 → 指标回写终态。

    认领口径同 scenario：非 queued 直接退（重复投递不双跑）。run 行是预建的，这里 UPDATE。
    """
    async with maker() as db:
        r = await db.get(PerfRun, run_id)
        if r is None or r.status != "queued":
            return
        c = (await db.execute(select(PerfCase).where(
            PerfCase.id == r.case_id, PerfCase.project_id == r.project_id))).scalar_one_or_none()
        if c is None or c.status != "normal":
            r.status = "error"
            r.error_message = "性能用例不存在" if c is None else "性能用例在回收站"
            # D604：这条早退分支也要有结束时刻，但它**没有开跑时刻**——用例在回收站时
            # 一个请求都没发出去。所以只写 ended_at、started_at 留 NULL：
            # 「排队后被判死」与「跑了一半失败」在列表里是两句不同的话。
            r.ended_at = datetime.now(UTC)
            await db.commit()
            return
        # 0134：定时任务预建的 queued 行走 raw SQL（不写 version_id），开跑时补抄用例版本；
        # 手工投递的行已在建行时写好，这里只在缺失时兜底，不覆盖已有快照。
        if r.version_id is None:
            r.version_id = c.version_id
        r.status = "running"
        # D604：开跑时刻。这一行与 status=running 同一次 commit —— 分成两次写会让
        # 「running 但 started_at 为空」成为可能，而那个中间态在列表里读不出来是
        # 「还没跑」还是「跑丢了」。queued 行的 started_at 保持 NULL（还没开跑）。
        r.started_at = datetime.now(UTC)
        await db.commit()
        from app.core.service import ctx_from_actor
        stop_signal = perf_stop_signal_factory(run_id)
        # transport 注入：run_load/execute_plan 只读模块级 _transport（_metrics_for_case 不转发），
        # 这里临时置位、执行完恢复——测试注入 MockTransport 走的就是这条（生产 transport=None）。
        global _transport
        saved = _transport
        if transport is not None:
            _transport = transport
        try:
            metrics = await _metrics_for_case(c, ctx_from_actor(actor, db),
                                             stop_signal=stop_signal)
        except Exception as e:  # noqa: BLE001  执行期异常记进 error 行，不抛回任务壳
            r.status = "error"
            r.error_message = str(e)[:500]
            # D604：跑挂了也有结束时刻（started_at 已在上面写过，两格都齐）。
            r.ended_at = datetime.now(UTC)
            await db.commit()
            return
        finally:
            _transport = saved
        await _finish_run(db, r, c, metrics)


async def _finish_run(db, r: PerfRun, c: PerfCase, metrics: dict[str, Any]) -> None:
    """把执行指标落进已存在的 run 行（异步化：行是预建的，这里 UPDATE 不是 INSERT）。

    三张 JSON 明细列（request_stats/error_log/config_snapshot）在这里现算落库（0111 预留，
    D590/D592/D605）。样本另落 perf_run_sample（先删后插：重试/重复执行不留旧秒桶）。
    """
    for k in ("status", "total_requests", "success", "failed", "error", "avg_ms", "min_ms",
              "max_ms", "p50_ms", "p90_ms", "p95_ms", "p99_ms", "rps", "error_rate",
              "actual_seconds"):
        setattr(r, k, metrics[k])
    r.duration_seconds = int(metrics.get("duration_seconds") or c.duration_seconds)
    r.concurrency = int(metrics.get("concurrency") or c.concurrency)
    r.error_message = metrics["error_message"]
    # 0134：兜底补版本快照（老 queued 行、替身 metrics 路径都走这里收口）。
    if r.version_id is None:
        r.version_id = c.version_id
    # D604：结束时刻。error 行也要有——失败的那次跑「什么时候结束的」照样要问得出来。
    # 与终态指标同一次 commit（本函数末尾统一 commit），不产生「终态但无结束时刻」的中间态。
    r.ended_at = datetime.now(UTC)
    r.request_stats = metrics.get("request_stats")
    r.error_log = metrics.get("error_log")
    r.config_snapshot = metrics.get("config_snapshot")
    # 先清后插：重试/重复执行不留旧秒桶（run_id 不变）。ORM 逐行删（同 perf_report_delete），
    # 不用 __table__.delete() 的 Core 批量删——那条 mypy 认不出 delete() 的返回类型。
    old = (await db.execute(select(PerfRunSample).where(
        PerfRunSample.run_id == r.id))).scalars().all()
    for s0 in old:
        await db.delete(s0)
    for s in metrics["samples"]:
        db.add(PerfRunSample(
            id=new_id(), project_id=c.project_id, run_id=r.id, second=s["second"],
            requests=s["requests"], success=s["success"], failed=s["failed"], error=s["error"],
            rps=s["rps"], avg_ms=s["avg_ms"],
            # 0129 采样器维度：老执行结果 dict 没这三键（替身测试）→ 写 None（= 未采集）。
            p90_ms=s.get("p90_ms"), response_bytes=s.get("response_bytes"),
            active_threads=s.get("active_threads"),
        ))
    await db.commit()


def _tags_dump(tags: list[str]) -> str | None:
    out = list(dict.fromkeys(t.strip() for t in tags if t and t.strip()))
    return ",".join(out) or None


def _tags_load(raw: str | None) -> list[str]:
    return [t for t in (raw or "").split(",") if t]


def _body_dump(body: schemas.RequestBody | None) -> dict:
    return {"type": body.type, "content": body.content} if body else {"type": "none", "content": None}


def _case_snapshot(c: PerfCase) -> dict[str, Any]:
    """用例可编辑字段的快照（0129 版本历史）：只收「改了什么会生效」的字段。

    运行/统计派生列（列表的最近结果、run_count、关注态）不进快照——版本对比看的是
    配置前后值，不是「当时跑过没」。payload 形态与 perf_case_update 的白名单同源。
    """
    return {
        "name": c.name, "method": c.method, "url": c.url,
        "headers": copy.deepcopy(c.headers or []),
        "body": copy.deepcopy(c.body or {"type": "none", "content": None}),
        "assertions": copy.deepcopy(c.assertions or []),
        "concurrency": c.concurrency, "duration_seconds": c.duration_seconds,
        "ramp_up_seconds": c.ramp_up_seconds, "think_time_seconds": c.think_time_seconds,
        "timeout_ms": c.timeout_ms, "on_sample_error": c.on_sample_error,
        "env_id": c.env_id, "tags": _tags_load(c.tags), "description": c.description,
        "project_public": c.project_public, "version_id": c.version_id,
        "source": c.source or "request", "jmx_file_id": c.jmx_file_id,
        "thread_groups": copy.deepcopy(c.thread_groups or []),
        "csv_files": copy.deepcopy(c.csv_files or []),
        "source_scenario_id": c.source_scenario_id,
        "load_config": copy.deepcopy(c.load_config) if c.load_config is not None else None,
        "advanced_config": (copy.deepcopy(c.advanced_config)
                            if c.advanced_config is not None else None),
    }


async def _save_case_version(db, c: PerfCase, ctx) -> PerfCaseVersion:
    """落一条用例版本快照（version_no = 当前最大 + 1，从 1 起）。调用方负责 commit。"""
    current = (await db.execute(
        select(func.max(PerfCaseVersion.version_no)).where(PerfCaseVersion.case_id == c.id)
    )).scalar_one_or_none()
    v = PerfCaseVersion(
        case_id=c.id, project_id=c.project_id, version_no=int(current or 0) + 1,
        snapshot=_case_snapshot(c), created_by=ctx.user_id,
        created_by_name=ctx.user_name or ctx.user_id,
        created_at=datetime.now(UTC),
    )
    db.add(v)
    return v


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

# D601：变更流水的对象类型词（object_change 是 append-only 共享表，本域只认这一个词）。
# 同 functional CHANGE_OBJECT_TYPE="functional_case" / api_test "api_definition" 的形状。
CHANGE_OBJECT_TYPE = "perf_case"

# 跨域零横向 import：变更历史的 actor 名按表名反射（同 functional services.py:55 的纪律）。
APP_USER = table("app_user", column("id"), column("name"))


async def _user_names(db, ids: set[str | None]) -> dict[str, str]:
    """变更历史的 actor 名现查（流水表只存 actor_id，名字不是不可变事实）。"""
    real = {i for i in ids if i}
    if not real:
        return {}
    rows = (await db.execute(select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(real)))).all()
    return {r.id: r.name for r in rows}


async def _followed_ids(db, case_ids: set[str], user_id: str) -> set[str]:
    """D601：一页一条 IN 查完「我关注了哪几条」，不逐行问（同 D234 功能用例口径）。

    空集短路：列表空页 / 无用户身份时不发 SQL（_run_counts 的 F-16 教训：空集合发 IN ()
    在部分方言上是语法错，且白问一次数据库）。
    """
    if not case_ids or not user_id:
        return set()
    rows = (await db.execute(select(PerfCaseFollower.case_id).where(
        PerfCaseFollower.case_id.in_(case_ids),
        PerfCaseFollower.user_id == user_id))).scalars().all()
    return set(rows)


async def _follower_count(db, case_id: str) -> int:
    return int((await db.execute(select(func.count()).select_from(PerfCaseFollower).where(
        PerfCaseFollower.case_id == case_id))).scalar_one())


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
        # 0129：两列 JSON 原样出（NULL = 存量没配过）；sort 0 = 未排过。
        load_config=copy.deepcopy(c.load_config) if c.load_config is not None else None,
        advanced_config=copy.deepcopy(c.advanced_config) if c.advanced_config is not None else None,
        sort=c.sort or 0,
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


def _config_snapshot(c: PerfCase) -> dict[str, Any]:
    """本次执行**生成时刻**的配置副本（0111 config_snapshot，报告「测试配置」页签读它）。

    改过用例再回看旧报告，对不上当时的并发/时长/线程组——这里存的是执行那一刻的列值副本，
    用例后来改了不回头动历史报告（D605 的口径）。只挑报告要展示的执行参数，不整行 dump
    （assertions/thread_groups 这类大对象按秒桶/请求统计已能回溯，快照只存「当时怎么配的」）。
    """
    # getattr 兜底：纯执行测试（test_perf_stop_signal 的 FakeCase）只挂 run_load 真正读的
    # 那批属性，快照额外读的列（source/on_sample_error/thread_groups/env_id）在那些替身上
    # 不存在——用 getattr 取缺省，别因为报告快照的扩展列把纯执行测试拖红。
    return {
        "method": c.method, "url": c.url, "source": getattr(c, "source", None) or "request",
        "concurrency": int(c.concurrency), "duration_seconds": int(c.duration_seconds),
        "ramp_up_seconds": float(c.ramp_up_seconds),
        "think_time_seconds": float(c.think_time_seconds),
        "timeout_ms": int(c.timeout_ms),
        "on_sample_error": getattr(c, "on_sample_error", None) or "continue",
        "thread_groups": [dict(g) for g in (getattr(c, "thread_groups", None) or [])],
        "env_id": getattr(c, "env_id", None),
        # 0129：负载/高级配置进快照（报告配置页签只读展示；旧用例两键为 None）。
        "load_config": copy.deepcopy(getattr(c, "load_config", None)),
        "advanced_config": copy.deepcopy(getattr(c, "advanced_config", None)),
    }


async def run_load(c: PerfCase, *, transport: httpx.AsyncBaseTransport | None = None,
                   _client: httpx.AsyncClient | None = None,
                   on_sample_error: str = "continue",
                   variables: dict[str, str] | None = None,
                   env_headers: list | None = None,
                   domains: list | None = None,
                   stop_signal: Callable[[], Awaitable[bool]] | None = None,
                   connect_timeout_ms: int | None = None,
                   response_timeout_ms: int | None = None,
                   granularity: int = 1,
                   custom_http_codes: list[int] | None = None,
                   domain_bind: list[dict] | None = None) -> dict[str, Any]:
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

    0129 高级配置：connect/response 超时进 httpx.Timeout（缺省/0 = 沿用 timeout_ms）；
    granularity 是采样桶宽（秒，默认 1 = 既有逐秒桶）；custom_http_codes 非空时不在表内
    的状态码判 failed；domain_bind 把域名换成 IP 并带原 Host 头。
    """
    dur = int(c.duration_seconds)
    conc = int(c.concurrency)
    ramp = max(0.0, float(c.ramp_up_seconds))
    think = max(0.0, float(c.think_time_seconds))
    g = max(1, int(granularity or 1))
    n_buckets = max(1, math.ceil(dur / g))
    timeout = _http_timeout(c.timeout_ms, connect_timeout_ms, response_timeout_ms)
    assertions = [dict(a) for a in (c.assertions or [])]
    variables = variables or {}
    bindings = normalize_bindings(domain_bind)
    codes = list(custom_http_codes or [])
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
    bound_host: str | None = None
    if bindings:
        url, bound_host = apply_domain_bind(url, bindings)
        if bound_host:
            hdrs = dict(kwargs.get("headers") or {})
            if not any(k.lower() == "host" for k in hdrs):
                hdrs["Host"] = bound_host
            kwargs["headers"] = hdrs
    req_len = _request_bytes(kwargs)
    policy = on_sample_error if on_sample_error in ON_SAMPLE_ERRORS else "continue"
    # record = (second_bucket, elapsed_ms, kind, nbytes, worker_key)  kind ∈ success/failed/error
    records: list[tuple[int, float, str, int, str]] = []
    # 单请求形态每条请求的最小事实（报告 request_stats/error_log 的输入）；label 即
    # "METHOD url"——本形态一个用例只打一个地址，聚合后天然是一格。
    label = f"{c.method.upper()} {url}"
    req_records: list[ReqRecord] = []
    records_lock = asyncio.Lock()
    start = time.monotonic()
    stop = start + dur
    stop_all = asyncio.Event()
    stop_now = False
    # 外部停止桥（stop_signal 非空时）：后台任务按 EXTERNAL_STOP_POLL_S 轮询外部信号，
    # 为真则置位 stop_all——优雅停语义：在途请求照常记录，stop_now 保持 False（记录闸不动）。
    ext_stop = ExternalStopWatcher(stop_signal, stop_all) if stop_signal is not None else None
    if ext_stop is not None:
        ext_stop.start()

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
                # 检查点：开新轮之前（全局停 / 外部停置位在此收口）
                if stop_all.is_set():
                    return
                now = time.monotonic()
                if now >= stop:
                    return
                if now < allowed_at:
                    # 爬坡错峰等待：等到位或被全局停（含外部停置位的 stop_all）叫醒。
                    try:
                        await asyncio.wait_for(stop_all.wait(), min(allowed_at - now, stop - now))
                    except TimeoutError:
                        pass
                    continue
                t0 = time.monotonic()
                kind = "error"
                elapsed = (time.monotonic() - t0) * 1000
                status: int | None = None
                reason: str | None = None
                nbytes = 0
                excerpt = ""
                try:
                    resp = await client.request(c.method.upper(), url, **kwargs)
                    elapsed = (time.monotonic() - t0) * 1000
                    text = resp.text
                    status = resp.status_code
                    # 断言裁定与 _assert_ok 同一实现（assert_ok = fail_reason is None）：
                    # reason 为 None = 全过 = success；非 None = 断言失败 = failed。
                    reason = _assert_fail_reason(assertions, resp.status_code, resp.headers,
                                                text, elapsed)
                    if reason is None:
                        reason = custom_code_reason(resp.status_code, codes)
                    kind = "success" if reason is None else "failed"
                    nbytes = len(resp.content) if resp.content else 0
                    if kind != "success":
                        excerpt = (text or "")[:200]
                except Exception as exc:  # noqa: BLE001  连接/超时/断言解析失败统一记 error
                    elapsed = (time.monotonic() - t0) * 1000
                    kind = "error"
                    reason = f"{type(exc).__name__}: {str(exc)[:160]}"
                done = time.monotonic()
                bucket = max(0, min(int((done - start) // g), n_buckets - 1))
                # 记录闸（stoptestnow）：全局立即停已置位，这条在途请求的结果不进报表。
                # 触发者自己不会误伤——stop_now 总在"自己的记录已进表"之后才置位。
                if stop_now:
                    return
                async with records_lock:
                    records.append((bucket, elapsed, kind, nbytes, str(idx)))
                    req_records.append(ReqRecord(label, c.method.upper(), url, kind,
                                                 elapsed, status, reason, nbytes,
                                                 response_excerpt=excerpt, req_bytes=req_len))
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
                # think==0 的协作让出：零思考时间的紧循环会占满事件循环，ExternalStopWatcher
                # 的 0.5s 轮询任务一次都排不上——「点停止」对零 think 压测永远不生效（实测
                # 3s 打 4.9 万枪）。sleep(0) 让出一次控制权给 watcher，不引入固定节流、不改
                # 吞吐口径；think>0 时下方 wait_for 已自带让出，不重复让。
                if think <= 0:
                    await asyncio.sleep(0)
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
        if ext_stop is not None:
            await ext_stop.stop()
        if owns_client:
            await client.aclose()

    actual = max(0.001, time.monotonic() - start)
    buckets: list[dict[str, Any]] = [
        {"second": i * g, "requests": 0, "success": 0, "failed": 0, "error": 0,
         "elapsed": [], "bytes": 0, "workers": set()} for i in range(n_buckets)
    ]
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
        b["rps"] = float(n) / g              # 桶宽 g 秒
        b["avg_ms"] = sum(b["elapsed"]) / n if n else 0.0
        b["p90_ms"] = _percentile(el_sorted, 0.90) if el_sorted else 0.0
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
        # 报告补齐的三样（0111）：按请求聚合 / 失败原因聚合 / 配置快照。run_load 是单请求
        # 形态，request_stats 天然只有一格；error_log 无失败时 groups/top/details 全空。
        "request_stats": aggregate_request_stats(req_records, actual),
        "error_log": build_error_log(req_records),
        "config_snapshot": _config_snapshot(c),
        "error_message": "压测窗口内未发出任何请求" if total == 0 else None,
        # 0129：本次实际统计粒度（秒）。报告读面从 config_snapshot 也可得，这里供 _finish_run
        # 写 config_snapshot 兜底/校验用。
        "granularity": g,
    }


# ── source 分派执行（Phase 4.3） ────────────────────────────────────────────
# models.py 的纪律：source != "request" 时 method/url/headers/body 是占位快照，
# 执行侧不许读。request → run_load（单请求形态，原路）；jmx/scenario → 读落库的
# thread_groups/csv_files 快照翻译成 RunPlan 再执行（executor_map）。
# 失败样本策略同纪律：request 读 perf_case.on_sample_error 列（下面唯一一处读点）；
# jmx/scenario 的组级策略在快照 thread_groups[].on_sample_error 里，由 build_run_plan
# 翻进 RunPlan.pools——引擎不接 case 列，"非 request 形态不读列"由签名保证。

async def _metrics_for_case(c: PerfCase, ctx=None,
                            stop_signal: Callable[[], Awaitable[bool]] | None = None) -> dict[str, Any]:
    source = (c.source or "request").lower()
    if source not in ("request", "jmx", "scenario"):
        raise ApiError("conflict", f"暂不支持的执行来源：{source}", 409, {"source": source})
    env = await _resolve_perf_env(c, ctx)
    adv = _advanced_runtime(c)
    lc = getattr(c, "load_config", None) or {}
    vars_with_params = {**env["vars"], **adv["params"]}
    exec_adv = {
        "connect_timeout_ms": adv["connect_timeout_ms"],
        "response_timeout_ms": adv["response_timeout_ms"],
        "granularity": adv["granularity"],
        "custom_http_codes": adv["custom_http_codes"],
        "domain_bind": adv["domain_bind"],
        "case_params": adv["params"],
        "advanced_config": getattr(c, "advanced_config", None),
    }
    if source == "request":
        # 0129：request 形态配了多线程组负载（load_config.groups）→ 走统一的 RunPlan/执行映射
        # （与 jmx/scenario 同一执行核，inline 与 celery 同源）；没配 → 原单请求 run_load 路径。
        groups_in = [g for g in (lc.get("groups") or []) if isinstance(g, dict)]
        if not groups_in:
            return await run_load(c, on_sample_error=c.on_sample_error or "continue",
                                  variables=vars_with_params, env_headers=env["headers"],
                                  domains=env["domains"], stop_signal=stop_signal,
                                  connect_timeout_ms=adv["connect_timeout_ms"],
                                  response_timeout_ms=adv["response_timeout_ms"],
                                  granularity=adv["granularity"],
                                  custom_http_codes=adv["custom_http_codes"],
                                  domain_bind=adv["domain_bind"])
        csv_bytes: dict[str, bytes] = {}
        if ctx is not None:
            csv_bytes = await _load_csv_blobs(ctx, c)
        base = default_domain(env["domains"])
        sampler = {
            "name": (c.url[:100] or "请求"), "method": c.method, "url": c.url,
            "headers": [list(h) for h in (c.headers or [])],
            "body": dict(c.body or {"type": "none", "content": None}),
            "think_ms": int(max(0.0, float(c.think_time_seconds)) * 1000),
            "assertions": [dict(a) for a in (c.assertions or [])], "variables": [],
        }
        groups = []
        for g in groups_in:
            groups.append({
                "name": str(g.get("name") or "线程组"),
                "threads": int(g.get("threads") or c.concurrency),
                "ramp_seconds": float(g.get("ramp_seconds") or 0),
                "duration_seconds": int(g.get("duration_seconds") or c.duration_seconds),
                "loops": -1, "mode": g.get("mode") or "DURATION",
                "iterations": g.get("iterations"),
                "step_seconds": g.get("step_seconds") or 0,
                "iterate_ramp_up_seconds": g.get("iterate_ramp_up_seconds") or 0,
                "rps_limit_enable": bool(g.get("rps_limit_enable")),
                "rps_limit": g.get("rps_limit"),
                "on_sample_error": g.get("on_sample_error") or "continue",
                "samplers": [sampler],
            })
        plan = _build_run_plan(groups, list(c.csv_files or []), csv_bytes,
                               default_domain=base, env_vars=vars_with_params,
                               load_config=lc, advanced_config=getattr(c, "advanced_config", None))
        return await _execute_plan(plan, timeout_ms=c.timeout_ms,
                                   env_vars=vars_with_params, env_headers=env["headers"],
                                   default_domain=base, stop_signal=stop_signal, **exec_adv)
    if not (c.thread_groups or []):
        raise ApiError("conflict", "用例没有落库的线程组快照，无法执行（请重新导入 JMX）", 409,
                       {"case_id": c.id})
    csv_bytes = {}
    if ctx is not None:
        csv_bytes = await _load_csv_blobs(ctx, c)
    base = default_domain(env["domains"])
    plan = _build_run_plan(list(c.thread_groups or []), list(c.csv_files or []), csv_bytes,
                           default_domain=base, env_vars=vars_with_params,
                           load_config=lc, advanced_config=getattr(c, "advanced_config", None))
    return await _execute_plan(plan, timeout_ms=c.timeout_ms,
                               env_vars=vars_with_params, env_headers=env["headers"],
                               default_domain=base, stop_signal=stop_signal, **exec_adv)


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


# _persist_run 已随异步化删除：run 行由派发方预建（queued），worker 经 _finish_run
# UPDATE 终态（含三张 JSON 明细列），不再有「执行收尾现建 run 行」这条 INSERT 路径。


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
        load_config=(payload.load_config.model_dump() if payload.load_config is not None else None),
        advanced_config=(payload.advanced_config.model_dump()
                         if payload.advanced_config is not None else None),
        env_id=payload.env_id, tags=_tags_dump(payload.tags),
        description=payload.description, project_public=payload.project_public,
        version_id=await resolve_version_id(ctx.db, payload.project_id, payload.version_id),
        created_by=ctx.user_id, created_by_name=ctx.user_name or ctx.user_id,
    )
    ctx.db.add(c)
    await ctx.db.flush()
    await _save_case_version(ctx.db, c, ctx)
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
    # 0129：拖拽排序位（shared/reorder.sort_key：0 排最后，全 0 时按 id 升序 = 既有行为）。
    stmt = (select(PerfCase).where(PerfCase.project_id == payload.project_id,
                                   visible_clause(PerfCase, ctx),
                                   PerfCase.status == ("recycled" if payload.recycled else "normal"))
            .order_by(*sort_key(PerfCase), PerfCase.id))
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
    # D600：三个新筛选轴下推（台账 :71）。口径照抄 perf_run_list（同文件 :1487-1492）——
    # created_by 精确匹配；since/until 是 [since, until) 半开区间，上界用 < 而不是 <=，
    # 「到某日为止」指那日之前，含上界会把当天 00:00:00 整点那条也圈进来。naive 输入按 UTC
    # 补齐（列是 UtcDateTime，存的是 aware）。⚠️ 这里用 updated_at 而非 created_at：台账原文
    # 是「更新时间区间」，报告页那三枚筛的是 created_at（创建轴），两者是不同的轴——别照抄成
    # created_at 把「更新时间」筛成「创建时间」。
    if payload.created_by:
        stmt = stmt.where(PerfCase.created_by == payload.created_by)
    if payload.since is not None:
        stmt = stmt.where(PerfCase.updated_at >= payload.since.replace(tzinfo=UTC))
    if payload.until is not None:
        stmt = stmt.where(PerfCase.updated_at < payload.until.replace(tzinfo=UTC))
    # 环境精确匹配（PerfCase.env_id 有索引，models.py:46）。env_id 是 NULL 的用例不匹配任何
    # 具体环境值（SQL 的 = 对 NULL 恒假），这与「不做未配环境档」的口径一致。
    if payload.env_id:
        stmt = stmt.where(PerfCase.env_id == payload.env_id)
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
    # D601：关注星是**现查**的（真相在 perf_case_follower，无冗余列），一页一条 IN 问完。
    # 列表行只带 followed 不带总数（plans.tsx:212 同款取舍）；总数只有详情画。
    followed = await _followed_ids(ctx.db, {c.id for c in page.items}, ctx.user_id)
    items = [await _case_out(ctx.db, c, vnames, env_names, run_counts) for c in page.items]
    for out in items:
        out.followed = out.id in followed
    return Page(items=items, next_cursor=page.next_cursor, total=page.total)


@service(
    perm="performance:case:read", effect="read", name="perf_case_get",
    description="获取性能用例详情",
    http={"method": "GET", "path": "/performance-cases/{case_id}", "tags": ["performance"]},
)
async def perf_case_get(payload: schemas.PerfCaseGetIn, ctx) -> schemas.PerfCaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:read")
    assert ctx.db is not None
    c = await _visible_case(ctx.db, ctx, payload.project_id, payload.case_id)
    out = await _case_out(ctx.db, c)
    # D601：详情现查关注（换人看翻 followed、count 是全局数不按人变——同 D231/D234 口径）。
    out.followed = c.id in await _followed_ids(ctx.db, {c.id}, ctx.user_id)
    out.follower_count = await _follower_count(ctx.db, c.id)
    return out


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
    # D601 变更流水（写法照 functional_case_update 的 D344 口径）：旧值必须在动手**之前**取，
    # 下面逐字段比对、只收「真变了」的进 changes（每条 append 都写在该字段赋值之前）；
    # 没改任何东西的保存不往时间线塞空流水（record_change 对空 changes 返回 0、不落行）。
    changes: list[dict] = []
    simple = ("name", "method", "url", "concurrency", "duration_seconds", "ramp_up_seconds",
              "think_time_seconds", "timeout_ms", "on_sample_error", "project_public")
    for field in simple:
        v = getattr(payload, field)
        if v is not None:
            if v != getattr(c, field):
                changes.append({"field": field, "from": getattr(c, field), "to": v})
            setattr(c, field, v)
    if payload.headers is not None:
        new_headers = [list(h) for h in payload.headers]
        if new_headers != (c.headers or []):
            changes.append({"field": "headers", "from": c.headers, "to": new_headers})
        c.headers = new_headers
    if payload.body is not None:
        new_body = _body_dump(payload.body)
        if new_body != (c.body or {"type": "none", "content": None}):
            changes.append({"field": "body", "from": c.body, "to": new_body})
        c.body = new_body
    if payload.assertions is not None:
        new_assertions = [a.model_dump(exclude_none=False) for a in payload.assertions]
        if new_assertions != (c.assertions or []):
            changes.append({"field": "assertions", "from": c.assertions, "to": new_assertions})
        c.assertions = new_assertions
    if payload.env_id_set:
        if payload.env_id != c.env_id:
            changes.append({"field": "env_id", "from": c.env_id, "to": payload.env_id})
        c.env_id = payload.env_id
    if payload.tags is not None:
        new_tags = _tags_dump(payload.tags)
        if new_tags != c.tags:
            changes.append({"field": "tags", "from": c.tags, "to": new_tags})
        c.tags = new_tags
    if payload.description_set:
        if payload.description != c.description:
            changes.append({"field": "description", "from": c.description,
                            "to": payload.description})
        c.description = payload.description
    # D295：版本三态（version_set=true 时 version_id 可为 null 清空）
    if payload.version_set:
        if payload.version_id:
            await assert_version(ctx.db, c.project_id, payload.version_id)
        if payload.version_id != c.version_id:
            changes.append({"field": "version_id", "from": c.version_id,
                            "to": payload.version_id})
        c.version_id = payload.version_id
    # 0129：负载配置 / 高级配置三态（*_set=true 才认，含 null=清空）。整份替换而非深合并
    # ——前端编辑弹窗回填的是整份 JSON，合并会让「删掉一个线程组」永远删不掉。
    if payload.load_config_set:
        new_lc = (payload.load_config.model_dump()
                  if payload.load_config is not None else None)
        if new_lc != c.load_config:
            changes.append({"field": "load_config", "from": c.load_config, "to": new_lc})
            c.load_config = new_lc
    if payload.advanced_config_set:
        new_adv = (payload.advanced_config.model_dump()
                   if payload.advanced_config is not None else None)
        if new_adv != c.advanced_config:
            changes.append({"field": "advanced_config", "from": c.advanced_config,
                            "to": new_adv})
            c.advanced_config = new_adv
    # D601：变更流水与用例本体同事务落库（下面 commit 一并提交）；actor 记当前操作人。
    # 空 changes 不落行（record_change 的既有语义），与功能用例同一条纪律。
    await record_change(
        ctx.db, project_id=c.project_id, object_type=CHANGE_OBJECT_TYPE, object_id=c.id,
        action="perf_case_update", changes=changes or None, actor_id=ctx.user_id,
    )
    # 0129：有实质变更才落一条版本快照（没改任何东西的保存不产生重复版本）。
    if changes:
        await _save_case_version(ctx.db, c, ctx)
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
    perm="performance:case:update", effect="write", name="perf_case_follow",
    description="关注性能用例（幂等；回执现查关注人数）",
    http={"method": "POST", "path": "/performance-cases/{case_id}/follow", "tags": ["performance"]},
    tool=False,
)
async def perf_case_follow(payload: schemas.PerfCaseFollowIn, ctx) -> schemas.PerfCaseFollowOut:
    """D601：关注是个人行为，但写副作用一律走写位（`performance:case:update`），
    不借 read——只读角色不该改动关注行（同 D234 功能用例的裁定）。
    回收站里的用例仍可关注（用户可能先关注等恢复；`_case` 不过滤 status）。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:update")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    existing = (await ctx.db.execute(select(PerfCaseFollower).where(
        PerfCaseFollower.case_id == c.id,
        PerfCaseFollower.user_id == ctx.user_id))).scalar_one_or_none()
    if existing is None:
        ctx.db.add(PerfCaseFollower(case_id=c.id, user_id=ctx.user_id,
                                     project_id=c.project_id,
                                     created_at=datetime.now(UTC)))
        await ctx.db.commit()
    return schemas.PerfCaseFollowOut(following=True,
                                     follower_count=await _follower_count(ctx.db, c.id))


@service(
    perm="performance:case:update", effect="write", name="perf_case_unfollow",
    description="取消关注性能用例（幂等；回执现查关注人数）",
    http={"method": "POST", "path": "/performance-cases/{case_id}/unfollow", "tags": ["performance"]},
    tool=False,
)
async def perf_case_unfollow(payload: schemas.PerfCaseFollowIn, ctx) -> schemas.PerfCaseFollowOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:update")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    await ctx.db.execute(sa_delete(PerfCaseFollower).where(
        PerfCaseFollower.case_id == c.id,
        PerfCaseFollower.user_id == ctx.user_id))
    await ctx.db.commit()
    return schemas.PerfCaseFollowOut(following=False,
                                     follower_count=await _follower_count(ctx.db, c.id))


@service(
    perm="performance:case:read", effect="read", name="perf_case_change_list",
    description="性能用例变更历史（object_change 流水，seq 最新在前）",
    http={"method": "GET", "path": "/performance-cases/{case_id}/changes",
          "tags": ["performance"]},
)
async def perf_case_change_list(payload: schemas.PerfCaseChangeListIn,
                                 ctx) -> schemas.PerfCaseChangeListOut:
    """性能用例的变更时间线读面（D601，台账 gap-E :76「变更历史可复用 objectchange」）。

    为什么不复用 `object_change_list`（POST /object-changes）：那张读面的
    `_TYPE_READ_PERM` 只认 defect / env，未知类型 400（D344 第一刀口径），而
    objectchange 模块在只读名单里不许动。查询形状逐字同源：同一张
    `app.shared.object_change`、同样按 (object_type, object_id) 过滤 + seq 降序 +
    paginate_page 翻页——读的是同一份事实，只是权限位换成性能域的读位。

    诚实边界：流水自 perf_case_update 接入 record_change 那天起才有；此前改过
    多少轮，没有可考的记录，空列表就渲染空态，不编历史。

    回收站里的用例仍可看历史（`_case` 不过滤 status）：历史是既成事实，回收不抹去它。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:read")
    assert ctx.db is not None
    await _case(ctx.db, payload.project_id, payload.case_id)
    stmt = (
        select(ObjectChange)
        .where(
            ObjectChange.project_id == payload.project_id,
            ObjectChange.object_type == CHANGE_OBJECT_TYPE,
            ObjectChange.object_id == payload.case_id,
        )
        .order_by(ObjectChange.seq.desc())
    )
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    names = await _user_names(ctx.db, {r.actor_id for r in page.items})
    return schemas.PerfCaseChangeListOut(
        items=[schemas.PerfCaseChangeOut(
            id=r.id, seq=r.seq, action=r.action, entry=r.entry,
            actor_id=r.actor_id, actor_name=names.get(r.actor_id or ""),
            ts=schemas.iso(r.ts), changes=r.changes,
        ) for r in page.items],
        total=page.total,
    )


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
        load_config=copy.deepcopy(src.load_config),
        advanced_config=copy.deepcopy(src.advanced_config),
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
    await ctx.db.flush()
    await _save_case_version(ctx.db, c, ctx)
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
    """异步执行受理（W1 异步化）：点「运行」只建 queued run 行并投递，立即返回回执。

    与 scenario 单跑同款（orchestration.enqueue）：**不再在本进程里同步跑完压测再回**——
    真发请求发生在 worker（或 inline 兜底进程）里，指标由前端轮询报告读取。这里的职责收敛为
    三件事：① 同步预检（缺变量/域名 → 422，不落 run 行）；② 探 broker（不可达 → 503，不建
    孤儿行）；③ 落 queued 行 + 投递 → 返回 {run_id, status="queued"}。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:run")
    assert ctx.db is not None
    c = await _visible_case(ctx.db, ctx, payload.project_id, payload.case_id)
    if c.status != "normal":
        raise ApiError("not_found", "性能用例不存在（已回收）", 404, {"case_id": c.id})
    # 入参级校验留在受理当场：缺变量/缺域名是确定性失败，不该先落 queued 行再到 worker 里炸。
    await _preflight_perf_case(c, ctx)
    run_id = await _enqueue_perf_case(ctx.db, c, _actor_from_ctx(ctx))
    return schemas.PerfCaseRunOut(run_id=run_id, status="queued")


@service(
    perm="performance:case:run", effect="write", name="perf_run_stop",
    description="停止一次正在执行的压测：写取消旗标，执行侧下一个轮询点（≤0.5s）优雅收口；"
                "已完成/不存在的 run 如实报错，不假装受理",
    http={"method": "POST", "path": "/performance-runs/{run_id}/stop", "tags": ["performance"]},
)
async def perf_run_stop(payload: schemas.PerfRunStopIn, ctx) -> schemas.PerfRunStopOut:
    """D590 运行中停止。与 scenario run_cancel 同构：先读 run 行定域，再写旗标。

    异步化后 run 行是派发方预建的（queued），worker 认领后才转 running——所以这里
    查不到 run 行 ≠ 一定不在跑（投递与建行的间隙、或行已被删）。判定口径：
    **旗标按 run_id 写，不依赖 run 行存在**；run 行存在且已收口（终态）才拒。
    查不到行时照写旗标——写了就有下一个轮询点收口，没人在跑则旗标 TTL 内自然过期，
    不留永久残留。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:run")
    assert ctx.db is not None
    r = (await ctx.db.execute(
        select(PerfRun).where(PerfRun.id == payload.run_id,
                              PerfRun.project_id == payload.project_id)
    )).scalar_one_or_none()
    if r is not None and r.status in ("passed", "failed", "error", "stopped"):
        # 已收口的 run 再喊停是点错了，不是成功 no-op（同 scenario :1487 口径）。
        raise ApiError("already_finished", "执行已结束（" + r.status + "），无需停止",
                       409, {"run_id": payload.run_id, "status": r.status})
    await request_perf_cancel(payload.run_id, reason=payload.mode)
    return schemas.PerfRunStopOut(ok=True, run_id=payload.run_id, mode=payload.mode)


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
                          actor: dict | None = None,
                          run_id: str | None = None) -> dict:
    """worker 领取 perf_case.run：认领预建 run 行 → 真压测 → 指标回写终态。

    异步化后 run 行由**派发方**（perf_case_run / schedule fire）在投递前预建成 status="queued"，
    worker 不再自己 new_id() 落行，而是**认领**它：queued → running → 终态（认领口径同 scenario
    的 _run_claimed，非 queued 直接退，重复投递不双跑）。

    run_id 现在是**必填**（投递 args 恒带它）。历史/异常路径若缺 run_id，如实回执 ok=False 而不是
    兜底新建——没有预建行就没有「认领」语义，静默新建会让 queued→running 的认领账本对不上。
    返回 {"ok": True, "run_id", "case_id", "status"}；用例被删/回收 → ok=False，不留孤儿。
    """
    if run_id is None:
        return {"ok": False, "case_id": case_id, "reason": "缺少预建 run 行，无法认领执行"}
    eng, maker = _task_session()
    try:
        async with maker() as db:
            r = await db.get(PerfRun, run_id)
            if r is None or r.status != "queued":
                return {"ok": False, "run_id": run_id, "case_id": case_id,
                        "reason": "run 行不存在或非 queued，未认领"}
            if r.project_id != project_id or r.case_id != case_id:
                return {"ok": False, "run_id": run_id, "case_id": case_id,
                        "reason": "run 行与任务参数不一致，未认领"}
        await _execute_claimed(run_id, actor=actor, transport=None, maker=maker)
        async with maker() as db:
            r = await db.get(PerfRun, run_id)
            return {"ok": True, "run_id": run_id, "case_id": case_id,
                    "status": r.status if r else "error"}
    finally:
        await eng.dispose()  # NullPool：不 dispose 会把连接泄漏在这个任务的循环里（同 scenario）


# D604：报告列表的排序轴白名单（列 key → 列对象）。**白名单而不是自由字段名**：
# 自由字段名会把 `getattr(PerfRun, 用户输入)` 这种口子开进 ORM——能排序的列只有这几根，
# 其余列传进来一律 422（不静默回落到默认序：回落等于把「你要的排序没生效」藏起来）。
#
# 每根轴都**必须**带 id 兜底：报告列表允许同秒建多条（同一用例连点两次），只按值排
# 会出现并列——并列行在键集分页里会被反复取到或整段跳过。id 是 CHAR(36) 唯一键，
# 拼在轴后面当第二排序键，翻页才稳定。
# D593 前置：触发方式的合法档位。两个投递点各写一档（manual=界面点的，schedule=定时投的），
# 这份名单是它们的**唯一出处**——筛选校验与前端下拉的取值域都按它对齐。
PERF_RUN_TRIGGERS: frozenset[str] = frozenset({"manual", "schedule"})

PERF_RUN_SORTS: dict[str, Any] = {
    "created_at": PerfRun.created_at,
    "started_at": PerfRun.started_at,
    "ended_at": PerfRun.ended_at,
    "actual_seconds": PerfRun.actual_seconds,
    "total_requests": PerfRun.total_requests,
    "success": PerfRun.success,
    "failed": PerfRun.failed,
    "error": PerfRun.error,
    "rps": PerfRun.rps,
    "error_rate": PerfRun.error_rate,
    "avg_ms": PerfRun.avg_ms,
    "p95_ms": PerfRun.p95_ms,
    "concurrency": PerfRun.concurrency,
    # D593 前置：触发方式可排序（MS 那一列带 sorter）。可空列排序时 MySQL 把 NULL 排
    # 在最前（升序）——这与「未知档在最前」的读法一致，不做额外处理：把 NULL 折到末尾
    # 需要显式 CASE，而这一列的 NULL 只来自加列前的存量，为它们牺牲排序可读性不值。
    "trigger_source": PerfRun.trigger_source,
}


def _sort_axes(field: str | None, order: str):
    """排序轴解析 → (排序键列表, 游标键列表, 是否倒序)。非法输入 422，不静默回落。

    order 缺省 asc 只在 field 缺省时一并生效：给了 field 却不给 order 时按 asc，
    因为 antd 的 sorter 点第一次就是升序。order 非法 → 422（同 field 的口径）。
    """
    if field is None:
        if order not in ("ascend", "descend"):
            raise ApiError("validation_error", "排序方向只认 ascend / descend", 422, {"order": order})
        # 默认序保持既有行为不变：按 id 升序（老游标口径，前端不传排序时逐字不变）。
        return [PerfRun.id], ["id"], False
    col = PERF_RUN_SORTS.get(field)
    if col is None:
        raise ApiError("validation_error", "不支持按该列排序：" + str(field), 422,
                       {"field": field, "allowed": sorted(PERF_RUN_SORTS)})
    if order not in ("ascend", "descend"):
        raise ApiError("validation_error", "排序方向只认 ascend / descend", 422, {"order": order})
    return [col, PerfRun.id], [field, "id"], order == "descend"


def _decode_run_cursor(cursor: str, key_names: list[str]) -> list[str]:
    """游标 → 值列表。长度与排序键不符 → bad_cursor 400（不静默按新键集读旧游标：
    那会把「换了排序轴后拿旧游标翻页」演成一份看似正常、实则错位的数据）。

    换了排序轴时前端必须丢游标重查（见 web/src/pages/performanceReports.tsx 的 onChange）；
    这里挡的是绕过前端直接调接口的路径。
    """
    try:
        parts = json.loads(decode_cursor(cursor))
        if not isinstance(parts, list) or len(parts) != len(key_names):
            raise ValueError("游标长度与排序键不符")
        return [str(p) for p in parts]
    except ApiError:
        raise
    except (ValueError, TypeError) as e:
        raise ApiError("bad_cursor", "游标非法", 400, {"cursor": cursor}) from e


def _keyset_conds(axes: list, vals: list[str], desc: bool):
    """复合键集谓词：升序 (a>v) 或 (a=v 且 b>w)；倒序同形换 <。

    与 core/errors.py:_desc_conds 同形，但那份写死全列降序且用 SQLA 列比较；这里比的是
    **游标里的字符串值**，要按轴的类型转回可比值（数字轴转数、时间轴转 iso 串）——
    直接把 "12" 拿去和 Integer 列比，MySQL 会做隐式转换，跨版本行为不稳。
    """
    conds = []
    for i, col in enumerate(axes):
        target = _coerce_axis_value(col, vals[i])
        parts = [axes[j] == _coerce_axis_value(axes[j], vals[j]) for j in range(i)]
        parts.append(col > target if not desc else col < target)
        conds.append(and_(*parts))
    return or_(*conds)


def _coerce_axis_value(col: Any, raw: str):
    """游标字符串 → 列可比值。时间轴走 iso 串（字典序 == 时间序，见 _run_cursor_key）；
    数字轴转 int/float；转不动就原样比（id 这类 CHAR(36) 轴）。
    """
    name = col.name
    if raw == "" and name in ("started_at", "ended_at"):
        return None
    if name in ("created_at", "started_at", "ended_at"):
        return datetime.fromisoformat(raw) if raw else None
    try:
        return int(raw)
    except ValueError:
        pass
    try:
        return float(raw)
    except ValueError:
        return raw


def _run_cursor_key(r: PerfRun, keys: list[str]) -> list[str]:
    """行 → 游标值列表（顺序与 keys 一致）。时间列走 iso 串：字典序 == 时间序
    （UTC ISO 带 Z 的定长串），省一次 datetime 往返；NULL 轴（起止时刻的空值）用空串。
    """
    out: list[str] = []
    for k in keys:
        v = getattr(r, k)
        if v is None:
            out.append("")
        elif k in ("created_at", "started_at", "ended_at"):
            out.append(schemas.iso(v) or "")
        else:
            out.append(str(v))
    return out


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
    # D602：筛选下推（台账 :129）。created_by 精确匹配；since/until 是 [since, until)
    # 半开区间——上界用 < 而不是 <=，因为「到某日为止」在报告列表里指的是「那日之前
    # 建的」，含上界会把当天 00:00:00 整点那条也圈进来，和日历格「点某天看那天」的
    # 直觉差一天。naive 输入按 UTC 补齐（列是 UtcDateTime，存的是 aware）。
    if payload.created_by:
        stmt = stmt.where(PerfRun.created_by == payload.created_by)
    if payload.since is not None:
        stmt = stmt.where(PerfRun.created_at >= payload.since.replace(tzinfo=UTC))
    if payload.until is not None:
        stmt = stmt.where(PerfRun.created_at < payload.until.replace(tzinfo=UTC))
    # D593 前置：触发方式筛选。白名单在这里挡（不在 pydantic 用 Literal——这个值前端要
    # 从后端读得到合法集，写死在 schemas 里会让「有哪些档」散成两处）。
    # 校验与谓词必须在**同一个 if 里一次做完**：拆成前后两段（先前校验、后加谓词）时，
    # 中间夹着 order_by 与游标谓词，读的人会以为校验过了却没生效；而这里 raise 之后
    # 根本不会走到后半段，那种「分两处写」的排版迟早骗到某次改动。
    if payload.trigger_source:
        if payload.trigger_source not in PERF_RUN_TRIGGERS:
            raise ApiError("validation_error",
                           "触发方式筛选只支持：" + "、".join(sorted(PERF_RUN_TRIGGERS)),
                           422, {"allowed": sorted(PERF_RUN_TRIGGERS)})
        stmt = stmt.where(PerfRun.trigger_source == payload.trigger_source)
    # 0134：按报告版本筛。NULL（存量/未知版本）不匹配任何具体版本，与触发方式的 NULL 同口径。
    if payload.version_id:
        stmt = stmt.where(PerfRun.version_id == payload.version_id)
    # D604：排序轴下推 + 复合键集游标。原实现固定 `order_by(PerfRun.id)` + 单列游标；
    # 换成用户选的轴之后**游标必须跟着换**，否则第二页的谓词还是「id > 上页末位 id」，
    # 而 ORDER BY 已经是别的列——那是「翻页错位」的教科书写法（同页重复行 / 整段跳过）。
    #
    # 谓词按方向生成：升序 (a > v) 或 (a = v 且 b > w)；倒序把两处 > 换成 <。
    # 与 core/errors.py:_desc_conds 同形，但那份**只支持全列降序**，这里的轴可升可降，
    # 所以不复用也不改它（改 core 会影响别的列表页，超出本条范围）。
    # D602b：total 数的是「当前**筛选条件**下有多少条」，所以它必须在 order_by 与
    # 游标谓词**之前**取。放后面就是数「这一页往后还剩多少条」——第一页时两者恰好
    # 相等（于是测试很容易假绿），翻到第二页就变成「总共 2 条」这种假数字。
    # 用一份**独立的** stmt 副本，不动下面要继续加 LIMIT 的那条：同一条 stmt 先数
    # 再 limit 会让 count 的子查询也带上 limit（SQLAlchemy 的 stmt.limit() 是原地
    # 改属性，不是返回副本），那就是「数了当页那几行」。
    total: int | None = None
    if payload.with_total:
        total = await count_of(ctx.db, stmt)

    axes, key_names, desc = _sort_axes(payload.sort_field, payload.sort_order)
    stmt = stmt.order_by(*(a.desc() if desc else a.asc() for a in axes))
    if payload.cursor:
        vals = _decode_run_cursor(payload.cursor, key_names)
        stmt = stmt.where(_keyset_conds(axes, vals, desc))

    size = max(1, min(int(payload.size or 50), 200))
    stmt = stmt.limit(size + 1)
    res = await ctx.db.execute(stmt)
    rows = list(res.scalars().unique().all())
    has_more = len(rows) > size
    rows = rows[:size]
    nxt = (encode_cursor(json.dumps(_run_cursor_key(rows[-1], key_names), ensure_ascii=False))
           if has_more and rows else None)
    vnames = await version_names(ctx.db, payload.project_id,
                                 {r.version_id for r in rows if r.version_id})
    return Page(items=[_run_out(r, version_name=vnames.get(r.version_id or "")) for r in rows],
                next_cursor=nxt, total=total)


def _run_out(r: PerfRun, samples: list[PerfRunSample] | None = None,
             version_name: str | None = None) -> schemas.PerfRunOut:
    return schemas.PerfRunOut(
        id=r.id, project_id=r.project_id, case_id=r.case_id, case_name=r.case_name,
        name=r.name,
        status=r.status, total_requests=r.total_requests, success=r.success,
        failed=r.failed, error=r.error, passed=r.success,
        avg_ms=r.avg_ms, min_ms=r.min_ms, max_ms=r.max_ms,
        p50_ms=r.p50_ms, p90_ms=r.p90_ms, p95_ms=r.p95_ms, p99_ms=r.p99_ms,
        rps=r.rps, error_rate=r.error_rate,
        duration_seconds=r.duration_seconds, actual_seconds=r.actual_seconds,
        concurrency=r.concurrency, env_id=r.env_id, error_message=r.error_message,
        created_by=r.created_by, created_at=schemas.iso(r.created_at),
        # D604：起止时刻。NULL 原样出 NULL（不填 created_at 兜底）——「推不出来」不许
        # 假装成「排队时刻」，前端据此画哨兵。
        started_at=schemas.iso(r.started_at), ended_at=schemas.iso(r.ended_at),
        # D593 前置：触发方式原样出（NULL 就是 NULL，不在这里兜成 manual）。
        trigger_source=r.trigger_source,
        # 0134：版本快照与人话名（查不到名 → None，不编版本名）。
        version_id=r.version_id, version_name=version_name,
        samples=[] if samples is None else [schemas.PerfSampleOut(
            id=s.id, run_id=s.run_id, second=s.second, requests=s.requests,
            success=s.success, failed=s.failed, error=s.error, rps=s.rps, avg_ms=s.avg_ms,
            p90_ms=s.p90_ms, response_bytes=s.response_bytes,
            active_threads=s.active_threads)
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
    vnames = await version_names(ctx.db, payload.project_id,
                                 {r.version_id} if r.version_id else set())
    return _run_out(r, list(samples), version_name=vnames.get(r.version_id or ""))


@service(
    perm="performance:report:update", effect="write", name="perf_report_rename",
    description="给性能报告改自有名称（D593）。空串 = 清除自有名，列表回落显示用例名快照",
    http={"method": "POST", "path": "/performance-reports/{run_id}/rename"},
)
async def perf_report_rename(payload: schemas.PerfReportRenameIn, ctx) -> schemas.PerfRunOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:report:update")
    assert ctx.db is not None
    run = (await ctx.db.execute(select(PerfRun).where(
        PerfRun.id == payload.run_id, PerfRun.project_id == payload.project_id))).scalar_one_or_none()
    if run is None:
        raise ApiError("not_found", "性能报告不存在", 404, {"run_id": payload.run_id})
    # 空串 = 清除自有名（NULL），不是存空串——「没改名」与「改成了空名」是两件事。
    run.name = payload.name.strip() or None
    await ctx.db.commit()
    return _run_out(run)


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
                              ("on_sample_error", o.on_sample_error),
                              ("mode", o.mode), ("iterations", o.iterations),
                              ("step_seconds", o.step_seconds),
                              ("iterate_ramp_up_seconds", o.iterate_ramp_up_seconds),
                              ("rps_limit_enable", o.rps_limit_enable),
                              ("rps_limit", o.rps_limit)) if v is not None}))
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


# ── 0129：拖拽排序 / 版本历史 / 同步场景 / 导出 JMX / 报告批量删除 ──────────────

@service(
    perm="performance:case:update", effect="write", name="perf_case_sort",
    description="性能用例列表拖拽排序（ids 的先后即新顺序；只含本次可见的行，"
                "共享 shared/reorder 的位置槽位重编号）",
    http={"method": "POST", "path": "/performance-cases/sort", "tags": ["performance"]},
)
async def perf_case_sort(payload: ReorderIn, ctx) -> ReorderOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:update")
    assert ctx.db is not None
    updated = await reorder_subset(
        ctx.db, PerfCase,
        (PerfCase.project_id == payload.project_id, PerfCase.status == "normal",
         visible_clause(PerfCase, ctx)),
        payload.ids)
    return ReorderOut(updated=updated)


def _version_out(v: PerfCaseVersion) -> schemas.PerfCaseVersionOut:
    return schemas.PerfCaseVersionOut(
        id=v.id, case_id=v.case_id, version_no=v.version_no,
        created_at=schemas.iso(v.created_at), created_by=v.created_by,
        created_by_name=v.created_by_name, snapshot=dict(v.snapshot or {}),
    )


@service(
    perm="performance:case:read", effect="read", name="perf_case_version_list",
    description="性能用例版本快照列表（version_no 倒序；含每个版本的可编辑字段快照，供对比）",
    http={"method": "GET", "path": "/performance-cases/{case_id}/versions",
          "tags": ["performance"]},
)
async def perf_case_version_list(payload: schemas.PerfCaseVersionListIn,
                                 ctx) -> schemas.PerfCaseVersionListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:read")
    assert ctx.db is not None
    await _case(ctx.db, payload.project_id, payload.case_id)
    stmt = (select(PerfCaseVersion)
            .where(PerfCaseVersion.project_id == payload.project_id,
                   PerfCaseVersion.case_id == payload.case_id)
            .order_by(PerfCaseVersion.version_no.desc()))
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    return schemas.PerfCaseVersionListOut(
        items=[_version_out(v) for v in page.items], total=page.total)


@service(
    perm="performance:case:read", effect="read", name="perf_case_version_get",
    description="取一个性能用例版本快照（按 version_no）",
    http={"method": "GET", "path": "/performance-cases/{case_id}/versions/{version_no}",
          "tags": ["performance"]},
)
async def perf_case_version_get(payload: schemas.PerfCaseVersionGetIn,
                                ctx) -> schemas.PerfCaseVersionOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:read")
    assert ctx.db is not None
    await _case(ctx.db, payload.project_id, payload.case_id)
    v = (await ctx.db.execute(
        select(PerfCaseVersion).where(
            PerfCaseVersion.project_id == payload.project_id,
            PerfCaseVersion.case_id == payload.case_id,
            PerfCaseVersion.version_no == payload.version_no))).scalar_one_or_none()
    if v is None:
        raise ApiError("not_found", "版本快照不存在", 404,
                       {"case_id": payload.case_id, "version_no": payload.version_no})
    return _version_out(v)


@service(
    perm="performance:case:delete", effect="destructive", name="perf_case_version_delete",
    description="删除一个性能用例版本快照（只删历史快照，不动用例本体）",
    http={"method": "POST",
          "path": "/performance-cases/{case_id}/versions/{version_no}/delete",
          "tags": ["performance"]},
)
async def perf_case_version_delete(payload: schemas.PerfCaseVersionDeleteIn,
                                   ctx) -> schemas.OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:delete")
    assert ctx.db is not None
    v = (await ctx.db.execute(
        select(PerfCaseVersion).where(
            PerfCaseVersion.project_id == payload.project_id,
            PerfCaseVersion.case_id == payload.case_id,
            PerfCaseVersion.version_no == payload.version_no))).scalar_one_or_none()
    if v is None:
        raise ApiError("not_found", "版本快照不存在", 404,
                       {"case_id": payload.case_id, "version_no": payload.version_no})
    await ctx.db.delete(v)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="performance:case:update", effect="write", name="perf_case_sync_scenario",
    description="同步来源场景：重新抄一次源场景的 HTTP 步骤到当前用例的采样器（source=scenario）",
    http={"method": "POST", "path": "/performance-cases/{case_id}/sync-scenario",
          "tags": ["performance"]},
)
async def perf_case_sync_scenario(payload: schemas.PerfCaseSyncScenarioIn,
                                  ctx) -> schemas.PerfCaseConvertOut:
    """MS syncScenario：把源场景最新步骤重新抄进性能用例（抄一次后再各自演化）。

    只允许 source == "scenario" 且 source_scenario_id 非空；重新解析源场景并替换
    快照的采样器列表（线程组负载参数保留用户当前值，不覆盖压力配置）。源场景被删/
    无 HTTP 步骤 → 409 明说，不保留旧快照冒充同步成功。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:update")
    assert ctx.db is not None
    c = await _visible_case(ctx.db, ctx, payload.project_id, payload.case_id)
    if (c.source or "request") != "scenario" or not c.source_scenario_id:
        raise ApiError("conflict", "只有从场景创建的压测用例才能同步场景", 409,
                       {"case_id": c.id})
    spec = REGISTRY.get("scenario_resolve")
    assert spec is not None, "scenario_resolve 服务未注册"
    try:
        out = await spec.handler(spec.model.model_validate({
            "project_id": payload.project_id, "scenario_id": c.source_scenario_id,
        }), ctx)
    except ApiError as e:
        raise ApiError("conflict", "来源场景不可用，无法同步：" + e.message, 409,
                       {"scenario_id": c.source_scenario_id}) from e
    reqs = _first_http_requests(out.step_graph)
    if not reqs:
        raise ApiError("conflict", "来源场景里没有可压测的 HTTP 请求步骤", 409,
                       {"scenario_id": c.source_scenario_id})
    old_groups = [dict(g) for g in (c.thread_groups or [])]
    old_samplers = (old_groups[0].get("samplers") or []) if old_groups else []
    think_ms = int((old_samplers[0].get("think_ms") or 0) if old_samplers else 0)
    samplers = []
    for req in reqs:
        fields, _ = _perf_from_request(req)
        samplers.append({
            "name": (fields["url"][:100] or "请求"), "method": fields["method"],
            "url": fields["url"], "headers": fields["headers"], "body": fields["body"],
            "think_ms": int(think_ms or 0), "assertions": [],
            "variables": jmx_parse._vars_in(
                fields["url"], str(fields["body"].get("content") or "")),
        })
    if old_groups:
        old_groups[0]["samplers"] = samplers
    else:
        old_groups = [{"name": (out.scenario_name or "场景")[:100], "threads": c.concurrency,
                       "ramp_seconds": c.ramp_up_seconds, "loops": -1,
                       "duration_seconds": c.duration_seconds,
                       "on_sample_error": c.on_sample_error or "continue",
                       "samplers": samplers}]
    new_groups = copy.deepcopy(old_groups)
    if new_groups != (c.thread_groups or []):
        await record_change(
            ctx.db, project_id=c.project_id, object_type=CHANGE_OBJECT_TYPE,
            object_id=c.id, action="perf_case_sync_scenario",
            changes=[{"field": "thread_groups", "from": c.thread_groups, "to": new_groups}],
            actor_id=ctx.user_id,
        )
        c.thread_groups = new_groups
        await _save_case_version(ctx.db, c, ctx)
        await ctx.db.commit()
    discarded = [
        schemas.ConvertDiscard(
            field="steps",
            reason=f"场景共 {len(reqs)} 个 HTTP 步骤全部重新映射为顺序采样器；"
                   "步骤间变量传递与非 HTTP 步骤不参与压测"),
        schemas.ConvertDiscard(field="extractors", reason="提取器是执行期动作，压测引擎无变量池"),
    ]
    return schemas.PerfCaseConvertOut(
        perf_case=await _case_out(ctx.db, c),
        source={"kind": "scenario", "id": c.source_scenario_id,
                "name": out.scenario_name or c.source_scenario_id},
        discarded=discarded,
    )


@service(
    perm="performance:case:read", effect="read", name="perf_case_export_jmx",
    description="从性能用例导出 JMeter .jmx 文本（自包含 XML；MS 私有监控器/资源池不导出）",
    http={"method": "GET", "path": "/performance-cases/{case_id}/export-jmx",
          "tags": ["performance"]},
)
async def perf_case_export_jmx(payload: schemas.PerfCaseGetIn, ctx) -> schemas.PerfFileOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:case:read")
    assert ctx.db is not None
    c = await _visible_case(ctx.db, ctx, payload.project_id, payload.case_id)
    out = await _case_out(ctx.db, c)
    content = jmx_parse.export_jmx(out.model_dump())
    base = c.name or "性能用例"
    for ch in '\\/:*?"<>|':
        base = base.replace(ch, "_")
    return schemas.PerfFileOut(
        filename=base + ".jmx",
        media_type="application/xml; charset=utf-8",
        content=content,
    )


@service(
    perm="performance:report:delete", effect="destructive", name="perf_report_batch_delete",
    description="批量删除性能报告及其每秒采样（不改用例；不存在的 id 如实回缺）",
    http={"method": "POST", "path": "/performance-reports/batch-delete",
          "tags": ["performance"]},
)
async def perf_report_batch_delete(payload: schemas.PerfReportBatchDeleteIn,
                                   ctx) -> schemas.PerfReportBatchDeleteOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("performance:report:delete")
    assert ctx.db is not None
    runs = (await ctx.db.execute(select(PerfRun).where(
        PerfRun.project_id == payload.project_id,
        PerfRun.id.in_(payload.run_ids)))).scalars().all()
    found = {r.id: r for r in runs}
    missing = [rid for rid in payload.run_ids if rid not in found]
    deleted = 0
    for r in runs:
        samples = (await ctx.db.execute(select(PerfRunSample).where(
            PerfRunSample.run_id == r.id))).scalars().all()
        for sample in samples:
            await ctx.db.delete(sample)
        await ctx.db.delete(r)
        deleted += 1
    await ctx.db.commit()
    return schemas.PerfReportBatchDeleteOut(deleted=deleted, missing=missing)
