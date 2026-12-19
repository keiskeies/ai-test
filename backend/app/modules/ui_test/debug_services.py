"""UI 用例的执行出口（计划 T9）：`ui_case_resolve` + 独立用例调试/执行端点。

三件事住一个文件，因为它们共享同一条执行链（resolve → run_ui → 落库三件套），
拆开只会制造三份漂移的「怎么算 passed」：

- **`ui_case_resolve`**（内部件，`http=None`）：把 UI 用例解析成驱动器认识的形状
  （commands / elements / variables / base_url）。与 `api_case_resolve` 一对一镜像：
  **跑不了回 `executable=False` + `reason`，绝不 422**——「跑不了」是数据事实不是请求
  非法（`api_test/schemas.py:303-305` 的既有口径；引擎据此把步骤标 error 写进报告，
  而不是炸掉整场执行）。`base_url` **不是列**（实测 `Environment` 没有 base_url 列）：
  R105/D3 裁定 URL 走环境变量 `${base_url}`，所以这里从**解析后的变量**里读。
  base_url 缺失而命令是相对 `open` → 仍然 `executable=True` + `base_url=None`：
  缺 base URL 是**运行期**的定位问题（`open` 命令自己会在 message 里说「打开 /ui/…」
  这种坏 URL / 报错），不是 resolve 期的资产问题——在 resolve 期拦，等于替驱动器
  宣告它算不出的结论。
- **`ui_case_debug`**（进程内，api_debug 同档）：不投 worker，请求内 await 跑完返回。
  落 `run_record(subject_type="ui_case", trigger="debug")` + R102 的
  「一命令一行 `run_step_result` + 一个 `case` 汇总节点」+ `summary_graph` 单节点图 +
  制品入库。**debug 绝不回写 `ui_case.last_run_*`**（调试是过程不是结论，
  orchestration._run_claimed 同款裁定；report_list 默认也过滤 debug）。
- **`ui_case_run`**（投 worker）：R42 按名字投递 `ui_case.run`，web 侧不 import 引擎；
  先探 broker → 落 queued 行 → send，投不出去删行 503，绝不留孤儿 queued。
  worker 任务体（`app/worker.py`）复用**同一个** `_execute_ui_run`，trigger 是唯一差别。

**契约 1 的代价说破**：ui_test 不许 import scenario，所以 broker 探针 / NullPool
task session / run_end 事件 / 租约键这几件与 `scenario/orchestration.py`、
`scenario/engine/events.py` 同形的件在本文件**自带一份**（同 `execution/services.py`
对 `run.lease.` 前缀的先例）。键名必须与 scenario 侧逐字相等：取消键 `cancel.<run_id>`
（scenario 的 `run_cancel` 端点据此能停 UI run）、租约键 `run.lease.<run_id>`
（`settle_dead_run` 据此判「执行进程中断」）。

并发闸 `ui_run_gate()`（对计划 Interfaces 那句「进程级 asyncio.Semaphore」的**实测修正**，
2026-11-16 复测）：信号量若有 waiter 排队时事件循环关闭，会被那次 acquire **永久绑死**
在旧 loop 上，同进程下一个 `asyncio.run` 里任何 `async with` 直接
`RuntimeError: ... is bound to a different event loop`——而 worker 的真实形态恰是
`--pool=solo` 下每任务一个 `asyncio.run`，模块级信号量在第二个任务的第二次重叠起就炸。
所以闸**按事件循环缓存**：`WeakKeyDictionary` 以 running loop 为键（普通 dict 会把每代
loop 的闸泄漏到进程终老）。语义不变：**每事件循环、每进程**限 `ui_concurrency` 路并发，
**跨进程不共享**；`--pool=solo` 下同一时刻只有一个 loop 在跑，所以默认 4 是有效默认
而不是摆设（这条必须写进手册）。

Debug 出参刻意**不是** `DebugOut` 形状：`DebugPanel.tsx:7-20` 是 HTTP 载荷
（status/headers/body_text），UI 运行没有这些东西，塞假值就是撒谎（§13 纪律 1）。
跨面板真正共享的是 **R108 断言行契约** `{type,passed,expected,actual,error,path}`——
`ui_core` 产出的行原样进 `commands[]`，一个键不改；T17 的 UiDebugPanel 读命令时间线。
"""
from __future__ import annotations

import asyncio
import os
import socket
import time
import weakref
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, Field
from sqlalchemy import select

from app.core.automation_sync import sync_automation_case_status
from app.core.config import get_settings
from app.core.errors import ApiError
from app.core.service import ctx_from_actor, ensure_project_access, service, trigger_from_entry
from app.modules.execution.artifacts import save_artifact
from app.modules.execution.models import RunEvent, RunRecord
from app.modules.execution.services import new_run
from app.modules.ui_test.case_services import _case, _element_ids
from app.modules.ui_test.models import STATUS_RECYCLED, UiCase, UiElement, UiScenario
from app.shared.env_domains import default_domain
from app.shared.failure_kind import classify_failure
from app.shared.visibility import assert_row_visible

UI_RUN_TASK_NAME = "ui_case.run"
# MeterSphere 复刻 W1：ui_scenario 的 worker 任务名（与 ui_case.run 同款纪律：web 侧
# 按名字投递 R42，worker 侧才 import 执行体）。键名住这里、worker.py 逐字相等。
UI_SCENARIO_RUN_TASK_NAME = "ui_scenario.run"
# 与 scenario/engine/events.py 逐字相等的跨模块键（docstring 有账）
_CANCEL_KEY = "cancel."
_LEASE_KEY = "run.lease."
LEASE_TTL_S = 90
TERMINAL = ("passed", "failed", "error", "cancelled")


def _now() -> datetime:
    return datetime.now(UTC).replace(tzinfo=None)


# —— 并发闸：每事件循环一个信号量，见模块 docstring 的实测修正 ————————

_GATES: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Semaphore] = (
    weakref.WeakKeyDictionary())


class _GateCtx:
    """`async with ui_run_gate()`：按 running loop 取/建信号量。

    限流值是**该 loop 首次建闸时**的 `get_settings().ui_concurrency`；运行中改配置
    不追溯已建的闸（改设置要重启 worker 才全量生效——这是诚实边界，不是缺陷）。
    """

    def __init__(self) -> None:
        self._sem: asyncio.Semaphore | None = None

    async def __aenter__(self) -> None:
        loop = asyncio.get_running_loop()
        sem = _GATES.get(loop)
        if sem is None:
            sem = asyncio.Semaphore(max(1, get_settings().ui_concurrency))
            _GATES[loop] = sem
        self._sem = sem
        await sem.acquire()

    async def __aexit__(self, *exc: Any) -> None:
        assert self._sem is not None
        self._sem.release()


def ui_run_gate() -> _GateCtx:
    """并发闸：`async with ui_run_gate():` 包住一次 UI 执行。

    **每事件循环、每进程**限 `ui_concurrency`（默认 4）路并发，**跨进程不共享**。
    Celery `--pool=solo` 下同一时刻只有一个 loop 活着（worker 每任务一个 `asyncio.run`），
    所以「每 loop」=「每进程当下」，默认 4 是真实生效的默认而不是摆设。
    闸按 loop 缓存在 `WeakKeyDictionary`（普通 dict 会把每代 loop 的闸泄漏到进程终老）。
    不许「简化」回模块级 Semaphore——tests/test_ui_debug.py::test_gate_survives_loop_era_change
    是这条的回归钉：模块级信号量在 waiter 排队时 loop 关闭后，会被那次 acquire 永久
    绑死在旧 loop 上，下一次 `asyncio.run` 里 `async with` 直接 RuntimeError（实测复现）。
    """
    return _GateCtx()


# —— 注册表小件：env_resolve 只经 REGISTRY（契约 1：绝不 import app.modules.env） ——


async def _env_via_registry(ctx, project_id: str, env_id: str | None) -> dict[str, Any]:
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("env_resolve")
    if spec is None:
        raise ApiError("internal_error", "env_resolve 未注册（服务尚未初始化完成）", 500)
    out = await spec.handler(spec.model.model_validate(
        {"project_id": project_id, "env_id": env_id}), ctx)
    data = out.model_dump()
    return {"vars": {str(k): str(v) for k, v in data["vars"]},
            "env_name": data.get("env_name") or None,
            # 域名设置按 API 模块配置；UI 执行核只有 base_url 变量，没有模块概念，
            # 因此只取「默认域名」（模块键为空串那条）做兜底，绝不猜某个模块。
            "domains": data.get("domains") or []}


# ══════════════════════════ resolve（内部件） ══════════════════════════


class UiCaseResolveIn(BaseModel):
    project_id: str
    case_id: str


class UiCaseResolveOut(BaseModel):
    """UI 用例的**有效**执行形态（与 CaseResolveOut 同族语义，docstring 见模块头）。"""

    case_id: str
    case_name: str
    priority: str = "P2"
    env_id: str | None = None
    env_name: str | None = None
    commands: list[dict] = Field(default_factory=list)
    elements: dict[str, dict] = Field(default_factory=dict)  # id → {name, locator_type, locator}
    variables: dict[str, str] = Field(default_factory=dict)
    base_url: str | None = None
    # G04 §L15：执行剖面两字段（浏览器 channel 最终值 + 自动取证开关）。放进**出参**
    # 而不是让两个调用点各自从列重算，是单一真相源的要求：debug/worker 走
    # _execute_ui_run、场景走 ui_case_resolve，谁都不许再碰 settings 兜底逻辑。
    browser_channel: str = ""
    performance_mode: bool = False
    executable: bool = True
    reason: str | None = None


def _exec_profile(case: UiCase) -> tuple[str, bool]:
    """ui_case 两列 → 执行核入参的唯一一份解析（§L15 裁定 A/B）。

    为什么在这里解析、而不是 debug 与 scenario 两个调用点各写一遍：
    - 两个调用点（`_execute_ui_run` 与场景引擎的 ui_case 处理器）必须对同一条用例
      得出**同一个**浏览器与取证结论。解析规则一旦有两份，改一份漏一份就是
      「调试能跑、场景里换浏览器」这类分裂 bug 的标准产地。
    - 场景侧被契约 1 挡着（不许 import 本模块），只能经 `ui_case_resolve` 出参拿值——
      所以规则的本体必须落在 resolve 经过的这里，出参字段就是它的传送带。
    - settings 兜底也收在这一个函数里：调用点侧看不到「NULL 意味着读全局」这件事，
      它们只看见最终值。

    规则（裁定 B，与前端 web/src/api/uiSuite.ts 的 BROWSER_VALUES 手抄对齐）：
    - browser == "chromium" → ""（执行器内置引擎，不传 channel）
    - browser in ("chrome", "msedge") → 原值（Playwright channel，用系统浏览器）
    - browser is None → 跟随全局 settings.ui_browser_channel（"" = 内置 chromium）
    词表之外的值不可能从 API 进来（schemas.BROWSER_VALUES 在写侧闸住），这里不再设防——
    多写一层"防御"反而暗示存在第四种值，那是对词表的第二次撒谎。
    """
    settings = get_settings()
    if case.browser == "chromium":
        channel = ""
    elif case.browser in ("chrome", "msedge"):
        channel = case.browser
    else:  # None = 从未设置，跟随全局；其余值被写侧词表挡住，理论不可达
        channel = settings.ui_browser_channel
    return channel, bool(case.performance_mode)


# commands 是**列表**（§7.2 扁平命令序列），当年声明手滑写成 dict：dict 一路传给
# UiCaseResolveOut.commands 与 run_ui(commands=...)，两处都报「dict 不是 list」。
# 改声明，两处下游错误随之消失——运行期本来就是 list，只是类型在说谎。
async def _resolve_parts(db, ctx, c: UiCase) -> tuple[dict[str, dict], dict[str, str], list[dict],
                                                      str | None, str | None, list[str]]:
    """共用解析：返回 (elements, variables, commands, base_url, env_name, problems)。

    problems 非空 = executable=False 的素材（点名到元素名/id）。不抛——resolve 的
    不可执行是返回值，不是异常。
    """
    commands = [s for s in (c.steps or []) if isinstance(s, dict)]
    env = await _env_via_registry(ctx, c.project_id, c.env_id)
    # 变量三层，从弱到强：域名设置默认值 < 环境 vars < 用例 variables。
    # 用例层必须在这里并进——`case.variables` 有列、有 PATCH（case_services.py:553 一族）、
    # 有场景面板，唯独没消费方时，面板就是一块撒谎的 UI（D10）。合并顺序与面板口径一致：
    # 用例覆盖环境，因为写用例的人敲的是「这一条要换的值」，环境是别人定的底。
    # `None`（从未配置）与 `{}`（配置过又清空）在**这一层**同义——都不贡献键；
    # 两态的可分辨性属于 wire 与编辑器（保存时要能区分），不属于解析结果。
    case_vars = {str(k): str(v) for k, v in (c.variables or {}).items()}
    variables = {**env["vars"], **case_vars}
    # 环境「域名设置」的默认项兜底成 base_url（MeterSphere 的 UI 用例同样吃 base_url）。
    # 只在变量层（含用例层）没有 base_url 时才填：显式变量永远比域名设置的默认值更具体。
    if "base_url" not in variables:
        d = default_domain(env.get("domains"))
        if d:
            variables = {**variables, "base_url": d}
    ids = _element_ids(c.steps)
    elements: dict[str, dict] = {}
    problems: list[str] = []
    if ids:
        rows = (await db.execute(select(UiElement).where(
            UiElement.project_id == c.project_id, UiElement.id.in_(ids)))).scalars().all()
        found = {e.id: e for e in rows}
        for i in ids:
            e = found.get(i)
            if e is None:
                problems.append("element_id " + i + " 在本项目里不存在（可能已被彻底删除）："
                                "引用它的命令没有定位目标")
            elif e.status == STATUS_RECYCLED:
                problems.append("元素「" + e.name + "」在回收站里（" + e.id + "）："
                                "先恢复它，或在这一步改用别的元素")
            else:
                elements[e.id] = {"name": e.name, "locator_type": e.locator_type,
                                  "locator": e.locator}
    base_url = variables.get("base_url")
    return elements, variables, commands, base_url, env["env_name"], problems


@service(
    perm="ui:case:read", effect="read", name="ui_case_resolve",
    description="解析 UI 用例的有效执行形态（命令/元素/变量/base_url/浏览器 channel/性能模式）；"
                "不可执行回 executable=False + reason，绝不 422；供执行链与调试端点内部调用",
    http=None, tool=False, resident=False,
)
async def ui_case_resolve(payload: UiCaseResolveIn, ctx) -> UiCaseResolveOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:read")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    assert_row_visible(c, ctx, what="UI 用例不存在")
    if c.status == STATUS_RECYCLED:
        raise ApiError("not_found", "UI 用例不存在（在回收站）", 404, {"case_id": c.id})
    elements, variables, commands, base_url, env_name, problems = await _resolve_parts(
        ctx.db, ctx, c)
    channel, perf = _exec_profile(c)
    return UiCaseResolveOut(
        case_id=c.id, case_name=c.name, priority=c.priority, env_id=c.env_id,
        env_name=env_name, commands=commands, elements=elements, variables=variables,
        base_url=base_url, browser_channel=channel, performance_mode=perf,
        executable=not problems,
        reason="；".join(problems) if problems else None)


# ══════════════════════════ 执行体（debug 与 worker 共用） ══════════════════════════


def _owner() -> str:
    return "ui-worker-" + socket.gethostname() + "-" + str(os.getpid())


async def _renew_lease(bus: Any, run_id: str, owner: str) -> bool:
    key = _LEASE_KEY + run_id
    cur = await bus.get_key(key)
    if cur is not None and cur != owner:
        return False
    await bus.set_key(key, owner, ttl=LEASE_TTL_S)
    return True


async def _release_lease(bus: Any, run_id: str, owner: str) -> None:
    key = _LEASE_KEY + run_id
    if await bus.get_key(key) == owner:
        await bus.del_key(key)


async def _publish(db: Any, bus: Any, run_id: str, type_: str, payload: dict) -> None:
    """先落 run_event + commit 再广播（R47 顺序）；与 scenario events 同信封形状。

    R-1 T3：`run_end` 这一腿在 commit 之后问一次计划域「我这批是否收口了」。三个条件缺一不可：

    - **只在 `run_end`**：run 的终态只随这一条事件落（中间步骤事件也走本函数，
      每条都通知的话一份报告会重算 N 遍聚合，而中间那些时刻算出来的都是半截数）。
    - **在函数内部那次 commit 之后**：这次 commit 同时落 run_event **和**调用方刚改的
      `rec.status`（同一个 session），所以它是「终态已在库里」的证人。收尾读 run 行算七个
      计数，通知早于 commit 就读到旧状态 —— 算出旧数还把报告标成已收口。
    - **经 shared 的名字桥**：本模块不许 import testplan（契约 1 零横向 import），而吞点
      只有桥里那一处（裁决 4/9），这里不加 try/except。
    """
    from sqlalchemy import func

    from app.shared.plan_terminal import notify_plan_run_terminal

    last = await db.scalar(select(func.max(RunEvent.seq)).where(RunEvent.run_id == run_id))
    ts = _now()
    row = RunEvent(run_id=run_id, seq=int(last or 0) + 1, type=type_, payload=payload or {},
                   ts=ts)
    db.add(row)
    await db.commit()
    if type_ == "run_end":
        await notify_plan_run_terminal(db, run_id)
    await bus.publish("run." + run_id, {"seq": row.seq,
                                        "ts": ts.replace(tzinfo=UTC).isoformat(),
                                        "type": type_, "payload": payload or {}})


def _run_status(result: Any) -> tuple[str, str | None]:
    """UiResult → run 终态。两层词表（同 runner._top_status 的尺子）：
    cancelled > error（没跑成）> failed（跑成了但没过）> passed。"""
    rows = result.commands or []
    if any(r.get("status") == "cancelled" for r in rows):
        return "cancelled", "运行已被取消"
    if not result.ok:
        return "error", (result.error or "执行核异常")[:300]
    if any(r.get("status") == "error" for r in rows):
        bad = next(r for r in rows if r.get("status") == "error")
        return "error", str(bad.get("message") or "存在 error 命令")[:300]
    if not result.passed:
        bad = next((r for r in rows if r.get("status") == "fail"), None)
        return "failed", str((bad or {}).get("message") or "断言未通过")[:300]
    if result.error:  # 全过但有说出口的账（如制品溢出）：结论仍按跑成的来
        return "passed", None
    return "passed", None


_CASE_STATUS = {"passed": "pass", "failed": "fail", "error": "error", "cancelled": "cancelled"}


async def _execute_ui_run(db: Any, rec: RunRecord, *, actor: Mapping | None, bus: Any) -> dict:
    """领取 queued 的 ui_case run 并跑完：闸内 run_ui → R102 落库 → run_end。

    调用方给 db session 与已确认 status=queued 的行；本函数负责 running→终态、
    commit、run_end、租约、非 debug 的 last_run_* 回写。返回终态摘要 dict（worker 无返回值需求）。
    """
    from app.modules.execution.ui_core import run_ui

    run_id = rec.id
    owner = _owner()
    settings = get_settings()
    if not await _renew_lease(bus, run_id, owner):
        return {"status": rec.status, "skipped": "lease_held"}
    actor_ctx = ctx_from_actor(actor, db)
    try:
        case = await db.get(UiCase, rec.subject_id)
        if case is None or case.status == STATUS_RECYCLED:
            rec.status = "error"
            rec.error = "UI 用例不存在或已被回收，无法执行"
            # D422：定论同刻归因（词表 shared/failure_kind.py，config_missing 信号句）
            rec.failure_kind = classify_failure(status="error", message=rec.error)
            rec.finished_at = _now()
            await db.commit()
            await _publish(db, bus, run_id, "run_end", {"status": "error",
                                                        "message": rec.error})
            return {"status": "error"}
        elements, variables, commands, base_url, env_name, problems = await _resolve_parts(
            db, actor_ctx, case)
        cmd_by_id: dict[str, dict] = {
            str(s.get("id")): s for s in commands if isinstance(s, dict) and s.get("id") is not None}
        if problems:
            # 跑不了 = error（resolve 的 executable=False 在执行侧的落点：是**数据事实**
            # 进了 run 记录，不是 422——debug 点按钮的人看到的也是这条 error 行）。
            # 命令一行都不跑，但按 R102 逐行留 skip 痕迹，报告页指得出「差在哪一步之前」。
            rec.env_name = env_name or rec.env_name
            rec.status = "running"
            rec.started_at = _now()
            rec.lease_owner = owner
            await db.commit()
            reason = "；".join(problems)
            for s in (case.steps or []):
                if isinstance(s, dict):
                    await _write_step(db, run_id, str(s.get("id") or "?"), status="skip",
                                      kind=str(s.get("type") or "?"), parent_step_key="case",
                                      subject_name=case.name,
                                      detail={"message": "用例不可执行，未执行", "command": s})
            await _write_step(db, run_id, "case", status="error", kind="ui_case",
                              subject_name=case.name, elapsed_ms=0,
                              detail={"commands": [], "vars": {}, "error": reason,
                                      "artifacts": []})
            stats = {"total": len(case.steps or []), "pass": 0, "fail": 0,
                     "skip": len(case.steps or []), "error": 0, "cancelled": 0,
                     "elapsed_ms": 0, "rows_total": 0}
            rec.status = "error"
            rec.error = ("用例不可执行：" + reason)[:300]
            rec.failure_kind = classify_failure(status="error", message=rec.error)
            rec.elapsed_ms = 0
            rec.finished_at = _now()
            rec.stats = stats
            rec.summary_graph = {"version": 1, "edges": [], "nodes": [{
                "key": "case", "kind": "ui_case", "name": case.name, "config": {},
                "result": {"status": "error", "message": reason[:300]}}]}
            await db.commit()
            await _publish(db, bus, run_id, "run_end",
                           {"status": "error", "stats": stats, "message": reason[:300]})
            if rec.trigger != "debug":  # 真执行才回写「最近结果」（error 也是结论）
                c2 = await db.get(UiCase, rec.subject_id)
                if c2 is not None:
                    c2.last_run_at = _now()
                    c2.last_run_status = "error"
                    await db.commit()
                await sync_automation_case_status(db, run=rec, status="error", actor=actor)
            return {"status": "error", "run_id": run_id, "result": None,
                    "artifacts": [], "elapsed_ms": 0, "env_name": env_name,
                    "message": reason[:300]}
        rec.env_name = env_name or rec.env_name
        rec.status = "running"
        rec.started_at = _now()
        rec.lease_owner = owner
        await db.commit()
        max_runtime = int(rec.max_runtime_ms or settings.ui_default_max_runtime_ms)

        async def should_cancel() -> bool:
            # 每命令边界 + sleep 切片都会打到这里：顺手续租，活着的人不会被打断标「中断」
            await _renew_lease(bus, run_id, owner)
            return await bus.exists_key(_CANCEL_KEY + run_id)

        t0 = time.perf_counter()
        # G04 §L15：浏览器与取证开关吃用例列（经 _exec_profile 的唯一解析），不再
        # 硬填全局——全局只在 browser IS NULL 时经 helper 兜底。headless 仍走全局：
        # 那是部署形态不是用例语义（裁定 A 明确 performance_mode ≠ headless）。
        browser_channel, performance_mode = _exec_profile(case)
        async with ui_run_gate():
            result = await run_ui(
                commands, elements=elements, variables=variables, base_url=base_url,
                headless=settings.ui_headless, browser_channel=browser_channel,
                auto_capture=not performance_mode,
                timeout_ms=settings.ui_command_timeout_ms, max_runtime_ms=max_runtime,
                should_cancel=should_cancel)
        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        status, message = _run_status(result)

        # R102：一命令一行（step_key=命令 id、kind=命令 type、parent=case 汇总节点）
        counts = {"pass": 0, "fail": 0, "skip": 0, "error": 0, "cancelled": 0}
        for r in result.commands or []:
            st = str(r.get("status") or "error")
            if st in counts:
                counts[st] += 1
            rid_key = str(r.get("id") or "?")
            msg = r.get("message")
            await _write_step(
                db, run_id, rid_key, status=st, kind=str(r.get("type") or "?"),
                parent_step_key="case", subject_name=case.name,
                elapsed_ms=int(r.get("elapsed_ms") or 0),
                detail={"message": msg, "assertions": r.get("assertions") or [],
                        # 报告闭环：步骤级「请求/动作参数」快照 + 日志（message 原文）。
                        # command 取自本次执行的命令快照（自包含，资产删了报告仍可读）；
                        # 老行没有这两个键 → 读面如实回 None（不伪造空对象）。
                        "command": cmd_by_id.get(rid_key),
                        "logs": [str(msg)] if msg else []})
        art_refs = []
        for a in result.artifacts or []:
            ref = await save_artifact(db, project_id=rec.project_id, run_id=run_id,
                                      kind=str(a.get("kind") or "SCREENSHOT"),
                                      blob=a.get("blob") or b"", step_key=str(a.get("step_id")))
            art_refs.append({"kind": str(a.get("kind")), "step_key": str(a.get("step_id")),
                             "ref": ref, "bytes": len(a.get("blob") or b""),
                             "reason": a.get("reason")})
        case_status = _CASE_STATUS[status]
        await _write_step(
            db, run_id, "case", status=case_status, kind="ui_case", subject_name=case.name,
            elapsed_ms=elapsed_ms, vars_snapshot=dict(result.vars or {}),
            detail={"commands": result.commands or [], "vars": dict(result.vars or {}),
                    "error": result.error, "artifacts": art_refs})
        stats = {"total": len(result.commands or []), **counts, "elapsed_ms": elapsed_ms,
                 "rows_total": 0}
        rec.status = status
        rec.elapsed_ms = elapsed_ms
        rec.finished_at = _now()
        rec.stats = stats
        rec.summary_graph = {"version": 1, "edges": [], "nodes": [{
            "key": "case", "kind": "ui_case", "name": case.name, "config": {},
            "result": {"status": case_status, "message": message}}]}
        if message and status != "passed":
            rec.error = message
        # D422：定论同刻归因。cancelled 是状态事实直写；failed/error 吃 _run_status
        # 的定论句（命令消息，如「定位器 … 没找到」「已达 max_runtime_ms 上限」）。
        if status in ("failed", "error", "cancelled"):
            rec.failure_kind = classify_failure(status=status, message=message)
        await db.commit()
        await _publish(db, bus, run_id, "run_end",
                       {"status": status, "stats": stats, "message": message})
        # 终态回写冗余列：debug 不回写（调试是过程不是结论）
        if rec.trigger != "debug" and status in TERMINAL:
            c2 = await db.get(UiCase, rec.subject_id)
            if c2 is not None:
                c2.last_run_at = _now()
                c2.last_run_status = status
                await db.commit()
            # D292：计划开关打开时回填关联功能用例状态；失败不影响 run 终态。
            await sync_automation_case_status(db, run=rec, status=status, actor=actor)
        return {"status": status, "run_id": run_id, "result": result,
                "artifacts": art_refs, "elapsed_ms": elapsed_ms, "env_name": env_name,
                "message": message}
    finally:
        await _release_lease(bus, run_id, owner)


async def _write_step(db: Any, run_id: str, step_key: str, *, status: str, kind: str,
                      parent_step_key: str | None = None, subject_name: str | None = None,
                      elapsed_ms: int | None = None, detail: dict | None = None,
                      vars_snapshot: dict | None = None) -> dict:
    """run_step_result 的 upsert（(run_id, step_key, row_no=0) 唯一）。

    与 scenario/engine/events.write_step 同形而**不 import**（契约 1）：UI 独立执行
    的 step_key 是命令 id、row_no 恒 0（无数据集展开），语义上是它的真子集。
    只 flush——一个 run 的结论要么全可见要么全不可见，commit 归 _publish/调用方。
    """
    from app.modules.execution.models import RunStepResult

    row = (await db.execute(select(RunStepResult).where(
        RunStepResult.run_id == run_id, RunStepResult.step_key == step_key,
        RunStepResult.row_no == 0))).scalars().first()
    if row is None:
        row = RunStepResult(run_id=run_id, step_key=step_key, row_no=0, kind=kind,
                            status=status, attempts=1)
        db.add(row)
    else:
        row.attempts = int(row.attempts or 0) + 1
    row.kind = kind
    row.status = status
    if parent_step_key is not None:
        row.parent_step_key = parent_step_key
    if subject_name is not None:
        row.subject_name = subject_name
    if elapsed_ms is not None:
        row.elapsed_ms = int(elapsed_ms)
    if detail is not None:
        row.detail = detail
    if vars_snapshot is not None:
        row.vars_snapshot = vars_snapshot
    await db.flush()
    return {"step_key": step_key, "status": status, "kind": kind}


# ══════════════════════════ debug（进程内） ══════════════════════════


class UiCaseDebugIn(BaseModel):
    project_id: str
    case_id: str


class UiDebugOut(BaseModel):
    """调试载荷：**不是** DebugOut（模块 docstring 有话）。R108 断言行在 commands[] 里。"""

    run_id: str
    status: str                      # passed/failed/error/cancelled
    ok: bool
    passed: bool
    elapsed_ms: int = 0
    error: str | None = None
    env_name: str | None = None
    vars: dict[str, str] = Field(default_factory=dict)
    commands: list[dict] = Field(default_factory=list)   # ui_core 行，逐键不改（R108）
    artifacts: list[dict] = Field(default_factory=list)  # {kind, step_key, ref, bytes, reason}


@service(
    perm="ui:case:debug", effect="write", name="ui_case_debug",
    description="调试 UI 用例：进程内真跑 Playwright（不投 worker），落调试 run + "
                "逐命令明细 + 制品；不回写用例「最近结果」；返回 UI 形状调试载荷",
    http={"method": "POST", "path": "/ui-cases/{case_id}/debug", "tags": ["ui"]},
)
async def ui_case_debug(payload: UiCaseDebugIn, ctx) -> UiDebugOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:debug")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    assert_row_visible(c, ctx, what="UI 用例不存在")
    if c.status == STATUS_RECYCLED:
        raise ApiError("not_found", "UI 用例不存在（在回收站）", 404, {"case_id": c.id})
    # 与 api_debug 同档：不可执行在这里就该说「跑不了」，而不是跑出一个假结论。
    # （resolve 不 422 是给引擎的；debug 是人点按钮，422 是它该看到的话。）
    _, _, _, _, _, problems = await _resolve_parts(ctx.db, ctx, c)
    if problems:
        raise ApiError("validation_failed", "用例不可执行：" + "；".join(problems), 422,
                       {"case_id": c.id, "problems": problems})
    from app.core.eventbus import get_bus

    env = await _env_via_registry(ctx, payload.project_id, c.env_id)
    rec = await new_run(ctx.db, project_id=payload.project_id, subject_type="ui_case",
                        subject_id=c.id, subject_name=c.name, env_id=c.env_id,
                        env_name=env["env_name"],
                        trigger="agent" if ctx.entry == "agent" else "debug",
                        created_by=ctx.user_id,
                        max_runtime_ms=get_settings().ui_default_max_runtime_ms,
                        # R-1 T2：调试入口的 ctx.report_id 恒 None（计划投递走 ui_case_run），
                        # 与同文件 adb/ui 的 run 腿一样如实透传。
                        report_id=ctx.report_id)
    rid = rec.id  # 先取标量（commit 过期实例坑）
    await ctx.db.commit()
    actor = {"user_id": ctx.user_id, "user_name": ctx.user_name,
             "is_system_admin": bool(ctx.is_system_admin), "perms": set(ctx.perms or set()),
             "entry": ctx.entry}
    fresh = await ctx.db.get(RunRecord, rid)
    assert fresh is not None
    out = await _execute_ui_run(ctx.db, fresh, actor=actor, bus=get_bus())
    result = out.get("result")
    return UiDebugOut(
        run_id=rid, status=out["status"], ok=bool(getattr(result, "ok", False)),
        passed=bool(getattr(result, "passed", False)),
        elapsed_ms=int(out.get("elapsed_ms") or 0),
        error=(out.get("message") if isinstance(out.get("message"), str) else None)
        or getattr(result, "error", None),
        env_name=out.get("env_name"),
        vars=dict(getattr(result, "vars", {}) or {}),
        commands=list(getattr(result, "commands", []) or []),
        artifacts=list(out.get("artifacts") or []))


class UiScenarioDebugIn(BaseModel):
    project_id: str
    scenario_id: str


@service(
    perm="ui:scenario:debug", effect="write", name="ui_scenario_debug",
    description="调试 UI 场景：进程内真跑 Playwright（不投 worker），落调试 run（subject_type="
                "ui_scenario）+ 逐命令明细 + 制品；不回写场景「最近结果」；返回 UI 形状调试载荷",
    http={"method": "POST", "path": "/ui-scenarios/{scenario_id}/debug", "tags": ["ui"]},
)
async def ui_scenario_debug(payload: UiScenarioDebugIn, ctx) -> UiDebugOut:
    """与 ui_case_debug 同款：不可执行在调用前 422 说人话（调试是人点按钮），执行链复用
    _execute_scenario_run，trigger=debug 不计结论。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:debug")
    assert ctx.db is not None
    s = (await ctx.db.execute(select(UiScenario).where(
        UiScenario.id == payload.scenario_id,
        UiScenario.project_id == payload.project_id))).scalar_one_or_none()
    if s is None:
        raise ApiError("not_found", "UI 场景不存在", 404, {"scenario_id": payload.scenario_id})
    assert_row_visible(s, ctx, what="UI 场景不存在")
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "UI 场景不存在（在回收站）", 404, {"scenario_id": s.id})
    _, _, _, _, _, problems = await _resolve_scenario_parts(ctx.db, ctx, s)
    if problems:
        raise ApiError("validation_failed", "场景不可执行：" + "；".join(problems), 422,
                       {"scenario_id": s.id, "problems": problems})
    from app.core.eventbus import get_bus

    env = await _env_via_registry(ctx, payload.project_id, s.env_id)
    rec = await new_run(ctx.db, project_id=payload.project_id, subject_type="ui_scenario",
                        subject_id=s.id, subject_name=s.name, env_id=s.env_id,
                        env_name=env["env_name"],
                        trigger="agent" if ctx.entry == "agent" else "debug",
                        created_by=ctx.user_id,
                        max_runtime_ms=get_settings().ui_default_max_runtime_ms,
                        report_id=ctx.report_id)
    rid = rec.id
    await ctx.db.commit()
    actor = {"user_id": ctx.user_id, "user_name": ctx.user_name,
             "is_system_admin": bool(ctx.is_system_admin), "perms": set(ctx.perms or set()),
             "entry": ctx.entry}
    fresh = await ctx.db.get(RunRecord, rid)
    assert fresh is not None
    out = await _execute_scenario_run(ctx.db, fresh, actor=actor, bus=get_bus())
    result = out.get("result")
    return UiDebugOut(
        run_id=rid, status=out["status"], ok=bool(getattr(result, "ok", False)),
        passed=bool(getattr(result, "passed", False)),
        elapsed_ms=int(out.get("elapsed_ms") or 0),
        error=(out.get("message") if isinstance(out.get("message"), str) else None)
        or getattr(result, "error", None),
        env_name=out.get("env_name"),
        vars=dict(getattr(result, "vars", {}) or {}),
        commands=list(getattr(result, "commands", []) or []),
        artifacts=list(out.get("artifacts") or []))


# ══════════════════════════ run（投 worker / inline） ══════════════════════════


class UiCaseRunIn(BaseModel):
    project_id: str
    case_id: str


class UiRunEnqueueOut(BaseModel):
    run_id: str
    status: str = "queued"


_PENDING: set[asyncio.Task] = set()   # asyncio 只持弱引用，inline 协程句柄必须握住


def _celery_client():
    """按名字投递的惰性客户端。队列名与 worker 侧同源：投递时显式带
    `queue=settings.task_queue`（D10/R118，见 config.task_queue 的来历注释），
    演示 lane 的常驻 worker 从此领不到测试 lane 的任务。"""
    from celery import Celery

    url = get_settings().redis_url
    c = Celery("testpilot-enqueue-ui", broker=url, backend=url)
    c.conf.update(task_serializer="json", accept_content=["json"],
                  broker_transport_options={"max_retries": 0})
    return c


async def _broker_alive() -> bool:
    """与 orchestration._broker_alive 同形（kombu 探针、读**当前** settings）——契约 1
    不许 import scenario，所以自带；两边行为被 test_run_endpoint 的 503+无孤儿钉住。"""
    from kombu import Connection

    try:
        with Connection(get_settings().redis_url) as conn:
            conn.ensure_connection(max_retries=0, timeout=2)
    except Exception:
        return False
    return True


def _clean_actor(actor: Mapping | None) -> dict | None:
    if not actor:
        return None
    out: dict[str, Any] = {}
    for k, v in dict(actor).items():
        out[k] = sorted(str(x) for x in v) if isinstance(v, (set, frozenset)) else v
    return out


async def _enqueue_case_run(db, ctx, case: UiCase, env_id_override: str | None = None) -> str:
    """一条 UI 用例的完整入列，返回 run_id。G04 补口③抽出的共用体：`ui_case_run`
    与 `suite_services.ui_suite_run` 共吃这一份——四条判定（可见性 / 回收站 / D308
    停用 / broker 探针）与 R42 的「投不出去删行 503、绝不留 queued 孤儿」只住一处，
    复制粘贴必然漂移（两条路径各自圆自己的谎是这套系统最贵的 bug 形态）。

    抛出的 `ApiError` 原样向上冒泡：单跑口整个请求因它而败，套件批量口把它转译成
    `failed[{case_id, code, message}]` 里的一行——同一颗雷，两种播报半径，词表只有一个。
    投递失败（503）时已就地删行并 commit：批量口继续跑下一条时，事务里绝不残留
    上一条没清理干净的 queued 行。

    `env_id_override` 只做统一覆盖，None = 用例各用自己保存的 env_id——口径与
    `UiSuiteRunIn.env_id` 的字段注释同一句话。调用方负责权限（本函数不 require：
    单跑口 require 的是 ui_case_run 自己的门位，批量口同理，门位归门位、入列归入列）。
    """
    assert_row_visible(case, ctx, what="UI 用例不存在")
    if case.status == STATUS_RECYCLED:
        raise ApiError("not_found", "UI 用例不存在（在回收站）", 404, {"case_id": case.id})
    # D308：停用 = 拒绝执行（业主定调「停用按拒绝入列」的执行侧延伸）。
    # 这里拦的是**正式执行**（进 run 记录、进报告、进计划）；调试（ui_case_debug）不拦——
    # 调试的定义就是「不产生正式结论的试跑」，停用要拦的恰恰是产生结论的那条路。
    # 409 而非 404：与 plan_link_create 的 subject_disabled 同码同义（数据在、能看、不许跑），
    # 把可修复的状态说成不存在会让用户去找一条明明还在的用例。
    if not case.enabled:
        raise ApiError("subject_disabled", "UI 用例已停用，不能执行（先启用再跑）", 409,
                       {"case_id": case.id, "name": case.name})
    mode = get_settings().exec_mode
    if mode == "celery" and not await _broker_alive():
        raise ApiError("executor_unavailable",
                       "执行器不可用：worker 未启动或 broker 不可达。启动命令："
                       "celery -A app.worker:celery_app worker --pool=solo（R42：不静默降级）",
                       503)
    env_id = env_id_override or case.env_id
    env = await _env_via_registry(ctx, case.project_id, env_id)
    rec = await new_run(db, project_id=case.project_id, subject_type="ui_case",
                        subject_id=case.id, subject_name=case.name, env_id=env_id,
                        env_name=env["env_name"],
                        trigger=trigger_from_entry(ctx.entry),
                        created_by=ctx.user_id,
                        max_runtime_ms=get_settings().ui_default_max_runtime_ms,
                        plan_id=ctx.plan_id, report_id=ctx.report_id)
    rid = rec.id  # 先取标量（commit 过期实例坑）
    await db.commit()
    actor = {"user_id": ctx.user_id, "user_name": ctx.user_name,
             "is_system_admin": bool(ctx.is_system_admin), "perms": set(ctx.perms or set()),
             "entry": ctx.entry}
    if mode == "celery":
        try:
            _celery_client().send_task(UI_RUN_TASK_NAME, args=[rid, _clean_actor(actor)],
                                       queue=get_settings().task_queue)
        except Exception as e:
            row = await db.get(RunRecord, rid)
            if row is not None:
                await db.delete(row)  # 行是这次调用建的，删它不伤任何人
            await db.commit()
            raise ApiError("executor_unavailable",
                           "任务投递失败（broker 不可达）：worker 未启动？" + str(e)[:120],
                           503) from e
    else:
        task = asyncio.create_task(amain_ui_run(rid, actor=actor))
        _PENDING.add(task)
        task.add_done_callback(_PENDING.discard)
    return rid


@service(
    perm="ui:case:run", effect="write", name="ui_case_run",
    description="执行 UI 用例：投 worker（trigger=manual，R42 按名字投递）；"
                "broker 不可达 503 且不留 queued 孤儿；返回 queued 的 run_id",
    http={"method": "POST", "path": "/ui-cases/{case_id}/run", "tags": ["ui"]},
)
async def ui_case_run(payload: UiCaseRunIn, ctx) -> UiRunEnqueueOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:run")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    rid = await _enqueue_case_run(ctx.db, ctx, c)
    return UiRunEnqueueOut(run_id=rid, status="queued")


def _task_session():
    """一次执行一副 NullPool 引擎（连接绝不跨 asyncio.run 活命）——orchestration 同因
    同形的件，契约 1 不许 import 所以自带。"""
    from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
    from sqlalchemy.pool import NullPool

    eng = create_async_engine(get_settings().db_url, poolclass=NullPool)
    return eng, async_sessionmaker(bind=eng, expire_on_commit=False, autoflush=False,
                                   class_=AsyncSession)


async def amain_ui_run(run_id: str, *, actor: Mapping | None = None) -> None:
    """worker / inline 的执行入口：领取 queued → _execute_ui_run。幂等（非 queued 退出）。"""
    from app.core.eventbus import get_bus

    eng, maker = _task_session()
    try:
        async with maker() as db:
            rec = await db.get(RunRecord, run_id)
            if rec is None or rec.status != "queued" or rec.subject_type != "ui_case":
                return
            await _execute_ui_run(db, rec, actor=actor, bus=get_bus())
    finally:
        await eng.dispose()




# ══════════════════════════ ui_scenario（多步骤合一执行一份报告） ══════════════════════════
#
# MeterSphere 复刻 W1：ui_scenario 是「把多条步骤组合起来、带自己的环境与变量、跑一次出
# 一份报告」的第三个 UI 一等对象（与 ui_case 单命令、ui_suite 纯分组并列）。它与 ui_case
# 共用整条执行链（resolve → run_ui → 落库三件套），差别只有两处，所以这里**复用**而不是
# 复制 _execute_ui_run：
#
# ① 入列口径（_enqueue_scenario_run）：单实体没有「名单」，四条判定（可见性 / 回收站 /
#    D308 停用 / broker 探针）与 R42「投不出去删行 503、绝不留 queued 孤儿」照搬 ui_case，
#    只是 subject_type 换成 ui_scenario、判定对象换成 UiScenario。
# ② 执行入参（_resolve_scenario_parts）：UiScenario 没有 browser / performance_mode 两列
#    （场景级浏览器选择不是 W1 的范围），所以执行 profile 走全局兜底（与 _exec_profile 的
#    browser=None 分支逐字同解），性能模式恒 False（auto_capture 恒 True）。其余解析（环境、
#    变量三层、元素、base_url）与 ui_case 逐字同源——直接复用 _resolve_parts 的骨架。
#
# 为什么不复用 _execute_ui_run 本体：它从 rec.subject_id 读 UiCase 并按 UiCase 的列解析
# （case.steps / case.variables / case.browser / case.performance_mode / case.name）。这些
# 列在 UiScenario 上不存在（steps/variables/name 有，browser/performance_mode 没有），硬塞
# 会让「场景用哪条用例的浏览器」变成一句谎。两份执行体共享同一批小件（_resolve_parts 的
# 解析骨架、_write_step、_publish、_run_status、ui_run_gate、租约），漂移面只剩「读哪些列」
# 这一处——而那处正是两个实体的真实差异，不是可以合并的重复。


async def _resolve_scenario_parts(db, ctx, s: UiScenario) -> tuple[dict[str, dict], dict[str, str],
                                                       list[dict], str | None, str | None,
                                                       list[str]]:
    """ui_scenario 的执行解析：与 _resolve_parts 同形同口径，差别只在变量层读场景的
    variables、命令读场景的 steps。返回 (elements, variables, commands, base_url, env_name,
    problems)——problems 非空 = 不可执行（点名到元素），绝不抛。"""
    commands = [step for step in (s.steps or []) if isinstance(step, dict)]
    env = await _env_via_registry(ctx, s.project_id, s.env_id)
    # 变量三层与 ui_case 逐字同源（_resolve_parts:219-232）：域名默认值 < 环境 vars <
    # 场景 variables。None（从未配）与 {}（配过清空）在这一层同义——都不贡献键。
    scen_vars = {str(k): str(v) for k, v in (s.variables or {}).items()}
    variables = {**env["vars"], **scen_vars}
    if "base_url" not in variables:
        d = default_domain(env.get("domains"))
        if d:
            variables = {**variables, "base_url": d}
    ids = _element_ids(s.steps)
    elements: dict[str, dict] = {}
    problems: list[str] = []
    if ids:
        rows = (await db.execute(select(UiElement).where(
            UiElement.project_id == s.project_id, UiElement.id.in_(ids)))).scalars().all()
        found = {e.id: e for e in rows}
        for i in ids:
            e = found.get(i)
            if e is None:
                problems.append("element_id " + i + " 在本项目里不存在（可能已被彻底删除）："
                                "引用它的命令没有定位目标")
            elif e.status == STATUS_RECYCLED:
                problems.append("元素「" + e.name + "」在回收站里（" + e.id + "）："
                                "先恢复它，或在这一步改用别的元素")
            else:
                elements[e.id] = {"name": e.name, "locator_type": e.locator_type,
                                  "locator": e.locator}
    base_url = variables.get("base_url")
    return elements, variables, commands, base_url, env["env_name"], problems


async def _execute_scenario_run(db: Any, rec: RunRecord, *, actor: Mapping | None,
                                bus: Any) -> dict:
    """领取 queued 的 ui_scenario run 并跑完。与 _execute_ui_run 同一条链（resolve →
    run_ui → R102 落库 → run_end → 终态回写），差别只在读 UiScenario 的列（无 browser /
    performance_mode）。docstring 的「为什么不复用本体」见上方块注释。"""
    from app.modules.execution.ui_core import run_ui

    run_id = rec.id
    owner = _owner()
    settings = get_settings()
    if not await _renew_lease(bus, run_id, owner):
        return {"status": rec.status, "skipped": "lease_held"}
    actor_ctx = ctx_from_actor(actor, db)
    try:
        scen = await db.get(UiScenario, rec.subject_id)
        if scen is None or scen.status == STATUS_RECYCLED:
            rec.status = "error"
            rec.error = "UI 场景不存在或已被回收，无法执行"
            rec.failure_kind = classify_failure(status="error", message=rec.error)
            rec.finished_at = _now()
            await db.commit()
            await _publish(db, bus, run_id, "run_end", {"status": "error",
                                                        "message": rec.error})
            return {"status": "error"}
        elements, variables, commands, base_url, env_name, problems = await _resolve_scenario_parts(
            db, actor_ctx, scen)
        sc_cmd_by_id: dict[str, dict] = {
            str(s.get("id")): s for s in commands if isinstance(s, dict) and s.get("id") is not None}
        rec.env_name = env_name or rec.env_name
        if problems:
            # 跑不了 = error（数据事实进 run 记录，不是 422）；命令一行都不跑，但按 R102
            # 逐行留 skip 痕迹——与 _execute_ui_run 的 problems 分支同形。
            rec.status = "running"
            rec.started_at = _now()
            rec.lease_owner = owner
            await db.commit()
            reason = "；".join(problems)
            for st in (scen.steps or []):
                if isinstance(st, dict):
                    await _write_step(db, run_id, str(st.get("id") or "?"), status="skip",
                                      kind=str(st.get("type") or "?"), parent_step_key="scenario",
                                      subject_name=scen.name,
                                      detail={"message": "场景不可执行，未执行", "command": st})
            await _write_step(db, run_id, "scenario", status="error", kind="ui_scenario",
                              subject_name=scen.name, elapsed_ms=0,
                              detail={"commands": [], "vars": {}, "error": reason,
                                      "artifacts": []})
            stats = {"total": len(scen.steps or []), "pass": 0, "fail": 0,
                     "skip": len(scen.steps or []), "error": 0, "cancelled": 0,
                     "elapsed_ms": 0, "rows_total": 0}
            rec.status = "error"
            rec.error = ("场景不可执行：" + reason)[:300]
            rec.failure_kind = classify_failure(status="error", message=rec.error)
            rec.elapsed_ms = 0
            rec.finished_at = _now()
            rec.stats = stats
            rec.summary_graph = {"version": 1, "edges": [], "nodes": [{
                "key": "scenario", "kind": "ui_scenario", "name": scen.name, "config": {},
                "result": {"status": "error", "message": reason[:300]}}]}
            await db.commit()
            await _publish(db, bus, run_id, "run_end",
                           {"status": "error", "stats": stats, "message": reason[:300]})
            if rec.trigger != "debug":
                s2 = await db.get(UiScenario, rec.subject_id)
                if s2 is not None:
                    s2.last_run_at = _now()
                    s2.last_run_status = "error"
                    await db.commit()
                await sync_automation_case_status(db, run=rec, status="error", actor=actor)
            return {"status": "error", "run_id": run_id, "result": None,
                    "artifacts": [], "elapsed_ms": 0, "env_name": env_name,
                    "message": reason[:300]}
        rec.status = "running"
        rec.started_at = _now()
        rec.lease_owner = owner
        await db.commit()
        max_runtime = int(rec.max_runtime_ms or settings.ui_default_max_runtime_ms)

        async def should_cancel() -> bool:
            await _renew_lease(bus, run_id, owner)
            return await bus.exists_key(_CANCEL_KEY + run_id)

        t0 = time.perf_counter()
        # 场景没有 browser / performance_mode 两列：浏览器跟随全局 settings.ui_browser_channel
        # （与 _exec_profile 的 browser=None 分支逐字同解），性能模式恒 False → auto_capture
        # 恒 True。这是两个实体的真实差异，不是可合并的重复（见块注释）。
        browser_channel = settings.ui_browser_channel
        performance_mode = False
        async with ui_run_gate():
            result = await run_ui(
                commands, elements=elements, variables=variables, base_url=base_url,
                headless=settings.ui_headless, browser_channel=browser_channel,
                auto_capture=not performance_mode,
                timeout_ms=settings.ui_command_timeout_ms, max_runtime_ms=max_runtime,
                should_cancel=should_cancel)
        elapsed_ms = int((time.perf_counter() - t0) * 1000)
        status, message = _run_status(result)

        counts = {"pass": 0, "fail": 0, "skip": 0, "error": 0, "cancelled": 0}
        for r in result.commands or []:
            st = str(r.get("status") or "error")
            if st in counts:
                counts[st] += 1
            rid_key = str(r.get("id") or "?")
            msg = r.get("message")
            await _write_step(
                db, run_id, rid_key, status=st, kind=str(r.get("type") or "?"),
                parent_step_key="scenario", subject_name=scen.name,
                elapsed_ms=int(r.get("elapsed_ms") or 0),
                detail={"message": msg, "assertions": r.get("assertions") or [],
                        "command": sc_cmd_by_id.get(rid_key),
                        "logs": [str(msg)] if msg else []})
        art_refs = []
        for a in result.artifacts or []:
            ref = await save_artifact(db, project_id=rec.project_id, run_id=run_id,
                                      kind=str(a.get("kind") or "SCREENSHOT"),
                                      blob=a.get("blob") or b"", step_key=str(a.get("step_id")))
            art_refs.append({"kind": str(a.get("kind")), "step_key": str(a.get("step_id")),
                             "ref": ref, "bytes": len(a.get("blob") or b""),
                             "reason": a.get("reason")})
        scen_status = _CASE_STATUS[status]
        await _write_step(
            db, run_id, "scenario", status=scen_status, kind="ui_scenario", subject_name=scen.name,
            elapsed_ms=elapsed_ms, vars_snapshot=dict(result.vars or {}),
            detail={"commands": result.commands or [], "vars": dict(result.vars or {}),
                    "error": result.error, "artifacts": art_refs})
        stats = {"total": len(result.commands or []), **counts, "elapsed_ms": elapsed_ms,
                 "rows_total": 0}
        rec.status = status
        rec.elapsed_ms = elapsed_ms
        rec.finished_at = _now()
        rec.stats = stats
        rec.summary_graph = {"version": 1, "edges": [], "nodes": [{
            "key": "scenario", "kind": "ui_scenario", "name": scen.name, "config": {},
            "result": {"status": scen_status, "message": message}}]}
        if message and status != "passed":
            rec.error = message
        if status in ("failed", "error", "cancelled"):
            rec.failure_kind = classify_failure(status=status, message=message)
        await db.commit()
        await _publish(db, bus, run_id, "run_end",
                       {"status": status, "stats": stats, "message": message})
        if rec.trigger != "debug" and status in TERMINAL:
            s2 = await db.get(UiScenario, rec.subject_id)
            if s2 is not None:
                s2.last_run_at = _now()
                s2.last_run_status = status
                await db.commit()
            await sync_automation_case_status(db, run=rec, status=status, actor=actor)
        return {"status": status, "run_id": run_id, "result": result,
                "artifacts": art_refs, "elapsed_ms": elapsed_ms, "env_name": env_name,
                "message": message}
    finally:
        await _release_lease(bus, run_id, owner)


async def _enqueue_scenario_run(db, ctx, scen: UiScenario, env_id_override: str | None = None) -> str:
    """一条 UI 场景的完整入列，返回 run_id。与 _enqueue_case_run 同款四条判定与 R42 纪律，
    只是判定对象是 UiScenario、subject_type 是 ui_scenario。抛出的 ApiError 原样冒泡。"""
    assert_row_visible(scen, ctx, what="UI 场景不存在")
    if scen.status == STATUS_RECYCLED:
        raise ApiError("not_found", "UI 场景不存在（在回收站）", 404, {"scenario_id": scen.id})
    if not scen.enabled:
        raise ApiError("subject_disabled", "UI 场景已停用，不能执行（先启用再跑）", 409,
                       {"scenario_id": scen.id, "name": scen.name})
    mode = get_settings().exec_mode
    if mode == "celery" and not await _broker_alive():
        raise ApiError("executor_unavailable",
                       "执行器不可用：worker 未启动或 broker 不可达。启动命令："
                       "celery -A app.worker:celery_app worker --pool=solo（R42：不静默降级）",
                       503)
    env_id = env_id_override or scen.env_id
    env = await _env_via_registry(ctx, scen.project_id, env_id)
    rec = await new_run(db, project_id=scen.project_id, subject_type="ui_scenario",
                        subject_id=scen.id, subject_name=scen.name, env_id=env_id,
                        env_name=env["env_name"],
                        trigger=trigger_from_entry(ctx.entry),
                        created_by=ctx.user_id,
                        max_runtime_ms=get_settings().ui_default_max_runtime_ms,
                        plan_id=ctx.plan_id, report_id=ctx.report_id)
    rid = rec.id
    await db.commit()
    actor = {"user_id": ctx.user_id, "user_name": ctx.user_name,
             "is_system_admin": bool(ctx.is_system_admin), "perms": set(ctx.perms or set()),
             "entry": ctx.entry}
    if mode == "celery":
        try:
            _celery_client().send_task(UI_SCENARIO_RUN_TASK_NAME, args=[rid, _clean_actor(actor)],
                                       queue=get_settings().task_queue)
        except Exception as e:
            row = await db.get(RunRecord, rid)
            if row is not None:
                await db.delete(row)
            await db.commit()
            raise ApiError("executor_unavailable",
                           "任务投递失败（broker 不可达）：worker 未启动？" + str(e)[:120],
                           503) from e
    else:
        task = asyncio.create_task(amain_scenario_run(rid, actor=actor))
        _PENDING.add(task)
        task.add_done_callback(_PENDING.discard)
    return rid


async def amain_scenario_run(run_id: str, *, actor: Mapping | None = None) -> None:
    """worker / inline 的执行入口：领取 queued → _execute_scenario_run。幂等（非 queued
    或 subject_type 不对则退出）。与 amain_ui_run 同形，只是认 ui_scenario。"""
    from app.core.eventbus import get_bus

    eng, maker = _task_session()
    try:
        async with maker() as db:
            rec = await db.get(RunRecord, run_id)
            if rec is None or rec.status != "queued" or rec.subject_type != "ui_scenario":
                return
            await _execute_scenario_run(db, rec, actor=actor, bus=get_bus())
    finally:
        await eng.dispose()


__all__ = ["UI_RUN_TASK_NAME", "UI_SCENARIO_RUN_TASK_NAME", "amain_ui_run",
           "amain_scenario_run", "ui_case_debug", "ui_case_resolve",
           "ui_case_run", "ui_run_gate"]
