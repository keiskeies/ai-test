"""顺序解释执行 + 数据集行展开（§8.6 + §8.2 + Review Focus 2/8/10）。

分工按 handlers.py 模块 docstring 的原文：handler 只管「每种 kind 做什么」，
本模块管「按顺序取节点、落库、发事件、展开数据集行」。run_children 的兄弟循环
语义（取消边界 / fail_fast / optional / break|continue 消化 / BranchResult 聚合）
与 handlers.make_runner 逐条对齐——那里没有可注入的持久化接缝（它直接调模块级
dispatch），计划勘误⑤ 因此写明「T8 的 runner 实现同一契约」：容器递归用的
run_children 就是我们这份（dispatch 把它交回容器），所以一棵树只有一层兄弟循环，
不存在第二套语义。跨模块取数只走 REGISTRY（契约 4），本文件不 import 领域模块。

runner 这层独有的三件事，handlers 里都不该有：
① 两层状态词的唯一映射点：步骤层 pass/fail/error/skip/cancelled → run 层
   passed/failed/error/cancelled。optional 节点的 fail/error 不参与 run 判定
   （「这步挂了不影响后面」是画布上的真实承诺，run 色必须兑现它）。
② 数据集行展开（§8.6）：api_case 且 resolve 出行 → 逐行执行，行级变量最优先
   （merge_vars(全局⊕环境, 场景) 打底、行覆盖，Review Focus 8）；落 (step_key,
   row_no) 明细，节点终态=全行通过才 pass；行事件带 row_progress="3/10"。
   行变量的作用域只到本步骤：跑完恢复场景层，下一行/下一步都不继承上一行
   extract 的残留——数据集的每一步都从同一份四层变量出发，报告才可复现。
③ 展开上限（Review Focus 2 执行期半边）：保存期算不出 while/foreach 的实际次数，
   执行期每展开一批行就**整批**记账，超 limit 立即终止。终止用 BaseException：
   dispatch 对 handler 的设计是「吸收一切 Exception 保 run 不炸穿」，而超限必须
   炸穿出整棵树——只有 BaseException 能穿过那道 except Exception。这不是疏漏，
   是「运行级熔断」与「单步异常」本来就不同的类型学。

超时与取消都只在步骤边界生效（§8.2；长等待内部的取消切片是 sleep handler 的事）。
超时/fail_fast 之后剩余顶层步骤写 skip 行——「没跑」必须在报告里可见且说明原因，
静默消失等于把 12 步的场景报成 3 步。取消则不补写：§8.2 只承诺已完成步骤保留可读。

每步落 vars_snapshot（§8.3 重跑依据）；终态把 graph ⊕ 每 key 结果写进
summary_graph（Review Focus 10：purge 掉场景后报告仍自包含）。
"""
from __future__ import annotations

import copy
import time
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

from app.core.errors import ApiError
from app.core.eventbus import get_bus
from app.core.registry import REGISTRY
from app.core.service import ServiceCtx
from app.modules.execution.artifacts import offload_detail
from app.modules.execution.models import RunRecord
from app.modules.scenario.engine.context import DEFAULT_TIMEOUT_MS, ExecutionContext
from app.modules.scenario.engine.events import is_cancelled, publish, write_step
from app.modules.scenario.engine.handlers import (
    BranchResult,
    StepOutcome,
    _is_true,
    _resolve_case,
    _worst,
    dispatch,
)
from app.modules.scenario.graph import iter_nodes
from app.shared.vars import merge_vars


class _Stop(BaseException):
    """运行级熔断（超时/展开超限）。BaseException：dispatch 刻意吸收一切
    Exception 兜单步异常，运行级终止必须穿过它（见模块 docstring ③）。"""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


class _Timeout(_Stop):
    pass


class _Overflow(_Stop):
    pass


def _now() -> datetime:
    """与 events._now 同口径：naive UTC，aware 值会被 asyncmy 静默裁掉。"""
    return datetime.now(UTC).replace(tzinfo=None)


def _key_kind(node: Any) -> tuple[str, str]:
    if not isinstance(node, Mapping):
        return "?", ""
    return str(node.get("key") or "?"), str(node.get("kind") or "")


def _nodes_of(graph: Any) -> list:
    if isinstance(graph, Mapping) and isinstance(graph.get("nodes"), list):
        return [n for n in graph["nodes"] if isinstance(n, Mapping)]
    return []


async def _env_layers(db: Any, project_id: str, env_id: str | None,
                      actor: Mapping | None) -> tuple[dict, dict, int]:
    """全局⊕环境两层经 REGISTRY 的 env_resolve 取（契约 4，与 handlers 取用例同族）。

    没有发起人身份（系统触发未配归属人）时返回空层：这不是「查了没有」，
    是「没资格查」，不能共用一句错话；但执行也不在这里崩——api_case 步骤自己的
    身份防御会把真正的问题暴露在该暴露的那一步上。
    """
    if not actor or not actor.get("user_id"):
        return {}, {}, DEFAULT_TIMEOUT_MS
    spec = REGISTRY.get("env_resolve")
    if spec is None:
        raise ApiError("internal_error", "env_resolve 未注册（服务尚未初始化完成）", 500)
    sctx = ServiceCtx(entry=str(actor.get("entry") or "web"),
                      user_id=str(actor.get("user_id")),
                      user_name=str(actor.get("user_name") or ""),
                      is_system_admin=bool(actor.get("is_system_admin")),
                      perms=set(actor.get("perms") or set()),
                      db=db, session_id=None)
    out = await spec.handler(spec.model.model_validate({"project_id": project_id,
                                                        "env_id": env_id}), sctx)
    data = out.model_dump()
    timeout = data.get("timeout_ms")
    return ({str(k): str(v) for k, v in (data.get("vars") or [])},
            {str(k): str(v) for k, v in (data.get("headers") or [])},
            int(timeout) if isinstance(timeout, int) and timeout > 0 else DEFAULT_TIMEOUT_MS)


class _RunState:
    """一次 run_graph 调用的全部可变态：步骤循环 + 记账 + 落库。"""

    def __init__(self, ctx: ExecutionContext, *, fail_fast: bool, expansion_limit: int,
                 deadline: float | None) -> None:
        self.ctx = ctx
        self.db = ctx.db
        self.bus = ctx.bus
        self.run_id = ctx.run_id
        self.fail_fast = fail_fast
        self.expansion_limit = expansion_limit
        self.expansions = 0
        self.rows_total = 0
        self.deadline = deadline
        # key → 该节点最近一次执行的结果快照（summary_graph 与 run 判定的数据源）。
        # 循环里的同名节点反复执行：报告快照取最后一次，逐次痕迹在 run_step_result
        # 的 attempts 里，两处各有各的口径。
        self.results: dict[str, dict] = {}
        self.optional: dict[str, bool] = {}
        self.done: set[str] = set()

    # —— 记账 ——————————————————————————————————

    def add_expansion(self, n: int, key: str) -> None:
        """展开一批行前先整批记账：跑一半才发现超限 = 半个数据集打在目标系统上。"""
        if self.expansions + n > self.expansion_limit:
            raise _Overflow("expansion_overflow：数据集展开总数 " + str(self.expansions + n)
                            + " 超过上限 " + str(self.expansion_limit) + "（§8.6），步骤 "
                            + key + " 起未执行，运行已立即终止")
        self.expansions += n

    def check_timeout(self) -> None:
        if self.deadline is not None and time.perf_counter() >= self.deadline:
            raise _Timeout("运行超时：已达 max_runtime_ms 上限，剩余步骤已跳过")

    # —— 落库与事件：write_step 只 flush，publish 提交（events 模块的事务边界） ——

    async def persist(self, out: StepOutcome, parent_key: str | None, *, row_no: int = 0,
                      row_total: int | None = None, subject_name: str | None = None,
                      vars_snapshot: dict | None = None, extra: dict | None = None) -> None:
        # §8.8 的 64KB 线：唯一落库通道上裁一次，容器/数据集行/http_direct 都跑不掉。
        # 不能放在 handler 里——那只管 http 类步骤，sleep/assert/脚本的 logs 一样能撑爆 JSON 列。
        detail = await offload_detail(self.db, project_id=self.ctx.project_id,
                                      run_id=self.run_id, step_key=out.key or "?",
                                      detail=out.detail)
        await write_step(self.db, self.run_id, out.key or "?", status=out.status,
                         kind=out.kind or "?", parent_step_key=parent_key,
                         subject_name=subject_name, elapsed_ms=out.elapsed_ms,
                         detail=detail, row_no=row_no, row_total=row_total,
                         vars_snapshot=vars_snapshot if vars_snapshot is not None
                         else self.ctx.vars_snapshot())
        payload: dict[str, Any] = {"key": out.key or "?", "kind": out.kind,
                                   "status": out.status, "message": out.message,
                                   "elapsed_ms": out.elapsed_ms}
        if row_no:
            payload["row_no"] = row_no
        if row_total is not None:
            payload["row_total"] = row_total
        if extra:
            payload.update(extra)
        await publish(self.db, self.run_id, "step/" + out.status, payload, bus=self.bus)

    def note(self, node: Any, out: StepOutcome, *, row_total: int | None = None,
             pass_rows: int | None = None) -> None:
        key, kind = _key_kind(node)
        self.done.add(key)
        self.optional[key] = _is_true(node.get("optional")) if isinstance(node, Mapping) else False
        entry: dict[str, Any] = {"status": out.status, "message": out.message, "kind": kind}
        if row_total is not None:
            entry["row_total"] = row_total
            entry["pass_rows"] = pass_rows or 0
        self.results[key] = entry

    # —— 兄弟循环（与 handlers.make_runner 同一契约，见模块 docstring） ————

    async def run_children(self, nodes: list, parent_key: str | None = None, *,
                           in_loop: bool = False, run_lists: Mapping | None = None,
                           fail_fast: bool | None = None) -> BranchResult:
        stop_fast = self.fail_fast if fail_fast is None else fail_fast
        outcomes: list[StepOutcome] = []
        for child in nodes or []:
            if await is_cancelled(self.bus, self.run_id):
                key, kind = _key_kind(child)
                out = StepOutcome("cancelled", "运行已被取消，后续步骤未执行", None,
                                  key=key, kind=kind)
                await self.persist(out, parent_key)
                # note 必须在 return 之前：run 状态映射读的是 results，不记这一笔
                # 的话「取消后一步没跑」会被映射成「没有失败步骤」→ passed。
                self.note(child, out)
                outcomes.append(out)
                return BranchResult("cancelled", True, outcomes, None)
            out = await self.step(child, parent_key, in_loop=in_loop, run_lists=run_lists)
            outcomes.append(out)
            optional = _is_true(child.get("optional")) if isinstance(child, Mapping) else False
            if out.status == "cancelled":
                return BranchResult("cancelled", True, outcomes, None)
            if out.control in ("break", "continue"):
                return BranchResult(out.status, True, outcomes, out.control)
            if stop_fast and not optional and out.status not in ("pass", "skip"):
                return BranchResult(out.status, True, outcomes, None)
        return BranchResult(_worst(outcomes), False, outcomes, None)

    # —— 单步执行：running → （数据集展开 | dispatch）→ 落库 → 终态事件 ————

    async def step(self, node: Any, parent_key: str | None, *, in_loop: bool = False,
                   run_lists: Mapping | None = None) -> StepOutcome:
        key, kind = _key_kind(node)
        self.check_timeout()
        rows: tuple[int, int] | None = None
        if kind == "api_case":
            out, rows = await self._api_case_step(node, parent_key, key, in_loop=in_loop,
                                                  run_lists=run_lists)
        else:
            await publish(self.db, self.run_id, "step/running", {"key": key, "kind": kind},
                          bus=self.bus)
            out = await dispatch(node, self.ctx, run_children=self.run_children,
                                 in_loop=in_loop, run_lists=run_lists)
            await self.persist(out, parent_key)
        if rows is not None:
            self.note(node, out, row_total=rows[0], pass_rows=rows[1])
        else:
            self.note(node, out)
        return out

    async def _api_case_step(self, node: Any, parent_key: str | None, key: str, *,
                             in_loop: bool,
                             run_lists: Mapping | None) -> tuple[StepOutcome, tuple[int, int] | None]:
        """api_case 步骤的数据集分支。无行可展时回落普通 dispatch：多 resolve 一次，
        换「无数据集的路径与 handler 完全一致」——少一处会漂移的复制粘贴。"""
        ctx = self.ctx
        case_id = str(node.get("ref") or "")
        resolved: dict | None = None
        if case_id and (ctx.actor or {}).get("user_id"):
            try:
                resolved = await _resolve_case(ctx, case_id)
            except ApiError:
                resolved = None  # 缺身份/坏引用：交给 dispatch 走 handler 的文案防御
        rows = ((resolved or {}).get("dataset") or {}).get("rows") or []
        if not resolved or not resolved.get("executable") or not rows:
            await publish(self.db, self.run_id, "step/running", {"key": key,
                                                                 "kind": "api_case"},
                          bus=self.bus)
            out = await dispatch(node, ctx, run_children=self.run_children,
                                 in_loop=in_loop, run_lists=run_lists)
            await self.persist(out, parent_key)
            return out, None
        assert resolved is not None
        columns = [str(c) for c in (resolved["dataset"].get("columns") or [])]
        name = str(resolved.get("case_name") or node.get("name") or "用例")
        total = len(rows)
        # 整批预算：超了就在发出第一个请求之前停下（Review Focus 2 的「立即」）。
        # error 行先落库再抛熔断：报告里必须能指认是哪一步把运行熔断的。
        try:
            self.add_expansion(total, key)
        except _Overflow as e:
            out = StepOutcome("error", e.message,
                              {"request": None, "response": None, "assertions": [],
                               "logs": ctx.logs_for(key), "error": e.message},
                              key=key, kind="api_case")
            await self.persist(out, parent_key, row_total=total, subject_name=name)
            raise
        await publish(self.db, self.run_id, "step/running", {"key": key, "kind": "api_case",
                                                             "row_total": total}, bus=self.bus)
        scene_vars = ctx.vars
        last_detail: dict | None = None
        statuses: list[str] = []
        pass_rows = 0
        for i, row in enumerate(rows, 1):
            self.check_timeout()
            if await is_cancelled(self.bus, self.run_id):
                out = StepOutcome("cancelled", "运行已被取消，第 " + str(i) + " 行起未执行",
                                  None, key=key, kind="api_case")
                await self.persist(out, parent_key, row_no=i, row_total=total,
                                   subject_name=name)
                statuses.append("cancelled")
                break
            # 行级合并：四层里行最高（RF8）。每行都从场景层重新出发，行内 extract
            # 的增量不回灌场景层——第 2 行读到第 1 行提取的 token 是最难查的脏数据。
            ctx.vars = merge_vars(scene_vars, dict(zip(columns, list(row)[:len(columns)],
                                                       strict=False)))
            ctx.last_response = None  # 行与行不共享响应：提取错行比漏行更难查
            out = await dispatch(node, ctx, run_children=self.run_children,
                                 in_loop=in_loop, run_lists=run_lists)
            self.rows_total += 1
            statuses.append(out.status)
            if out.status == "pass":
                pass_rows += 1
            last_detail = out.detail
            await self.persist(out, parent_key, row_no=i, row_total=total, subject_name=name,
                               extra={"row_progress": str(i) + "/" + str(total)})
            if out.status in ("fail", "error") and self.fail_fast:
                break  # §8.6：行失败 + 场景 fail_fast → 终止后续行（run 判定交回节点结论）
        ctx.vars = scene_vars  # 行级作用域到此为止；last_response 留末行（供下游提取）
        status = ("cancelled" if "cancelled" in statuses
                  else "error" if "error" in statuses
                  else "fail" if "fail" in statuses else "pass")
        message = ("数据集 " + str(len(statuses)) + "/" + str(total) + " 行已执行，通过 "
                   + str(pass_rows) + " 行" + ("" if status == "pass" else "，结论 " + status))
        head = StepOutcome(status, message,
                           {**(last_detail or {}), "rows": [
                               {"row_no": j + 1, "status": s} for j, s in enumerate(statuses)]},
                           key=key, kind="api_case")
        # 节点行 row_no=0：报告节点显示 pass_rows/total_rows（§8.6），快照是场景层
        await self.persist(head, parent_key, row_total=total, subject_name=name,
                           vars_snapshot=copy.deepcopy(scene_vars))
        return head, (total, pass_rows)


def _summary(graph: Any, results: dict[str, dict]) -> dict:
    """graph ⊕ 每 key 结果（Review Focus 10）：报告页不 join 场景表也能整树上色。"""
    sg = copy.deepcopy(graph) if isinstance(graph, Mapping) else {"nodes": []}
    for n, _parent, _depth in iter_nodes(sg):
        r = results.get(str(n.get("key") or ""))
        if r is not None:
            n["result"] = dict(r)
    return sg


def _top_status(state: _RunState, top: list) -> tuple[str, str]:
    """两层词表的唯一映射点。optional 的 fail/error 不参与 run 判定（docstring ①）。"""
    considered = [(state.results[k], state.optional.get(k, False))
                  for k, _ in (_key_kind(n) for n in top) if k in state.results]
    if any(r["status"] == "cancelled" for r, _o in considered):
        return "cancelled", "运行已被取消"
    hard = [r for r, o in considered if not o]
    bad = next((r for r in hard if r["status"] == "error"), None) or \
        next((r for r in hard if r["status"] not in ("pass", "skip")), None)
    if bad is not None:
        word = "error" if bad["status"] == "error" else "failed"
        return word, str(bad["message"] or "存在未通过步骤")[:280]
    return "passed", ""


async def run_graph(db: Any, *, project_id: str, run_id: str, graph: Any,
                    env_id: str | None = None, fail_fast: bool = True,
                    max_runtime_ms: int = 1_800_000, expansion_limit: int = 500,
                    transport: Any = None, variables: Mapping | None = None,
                    actor: Mapping | None = None, bus: Any = None) -> dict:
    """顺序执行 step_graph，返回 stats（含 run 层 status 与 message）。

    变量四层：env_resolve 出的「全局⊕环境」打底，调用方给的场景 variables 次之，
    api_case 数据集行在本步骤内覆盖一切（Review Focus 8）。
    """
    t0 = time.perf_counter()
    if bus is None:
        bus = get_bus()
    started = _now()
    state_error: str | None = None
    try:
        env_vars, headers, timeout_ms = await _env_layers(db, project_id, env_id, actor)
    except ApiError as e:
        state_error = "环境不可用：" + e.message
        env_vars, headers, timeout_ms = {}, {}, DEFAULT_TIMEOUT_MS
    ctx = ExecutionContext(db, bus, run_id, project_id, merge_vars(env_vars, variables),
                           headers, timeout_ms, actor=actor, transport=transport)
    deadline = t0 + max_runtime_ms / 1000.0 if max_runtime_ms and max_runtime_ms > 0 else None
    state = _RunState(ctx, fail_fast=fail_fast, expansion_limit=expansion_limit,
                      deadline=deadline)
    top = _nodes_of(graph)
    timed_out = False
    overflow_msg: str | None = None
    br = BranchResult("pass")
    if state_error is None and not top:
        state_error = "step_graph 没有可执行的节点：nodes 需为非空数组"
    if state_error is not None:
        br = BranchResult("error", True, [StepOutcome("error", state_error, None)], None)
    else:
        try:
            br = await state.run_children(top, None)
        except _Timeout as e:
            timed_out = True
            state_error = e.message
        except _Overflow as e:
            overflow_msg = e.message
        except Exception as e:  # noqa: BLE001 run 级兜底：循环自身出了 bug 也要出完整报告
            state_error = "运行异常：" + type(e).__name__ + ": " + str(e)[:200]

    skip_reason: str | None = None
    if timed_out:
        skip_reason = "运行超时（max_runtime_ms），未执行"
    elif overflow_msg is None and state_error is None and fail_fast \
            and br.stopped and br.status not in ("cancelled",) and br.control is None:
        skip_reason = "因 fail_fast 在上一个未通过步骤后终止，未执行"
    if skip_reason:
        for n in top:
            key, kind = _key_kind(n)
            if key in state.done:
                continue
            out = StepOutcome("skip", skip_reason, {"request": None, "response": None,
                                                    "assertions": [], "logs": [],
                                                    "error": skip_reason},
                              key=key, kind=kind)
            await state.persist(out, None, vars_snapshot=ctx.vars_snapshot())
            state.note(n, out)

    status, message = _top_status(state, top)
    if timed_out:
        status, message = "error", state_error or "运行超时"
    elif overflow_msg is not None:
        status, message = "error", overflow_msg
    elif state_error is not None and status == "passed":
        status, message = "error", state_error

    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    counts = {"pass": 0, "fail": 0, "skip": 0, "error": 0, "cancelled": 0}
    for key, _ in (_key_kind(n) for n in top):
        r = state.results.get(key)
        if r is not None and r["status"] in counts:
            counts[r["status"]] += 1
    stats: dict[str, Any] = {"total": len(top), **counts, "elapsed_ms": elapsed_ms,
                             "rows_total": state.rows_total, "status": status,
                             "message": message}
    summary = _summary(graph, state.results)

    rec = await db.get(RunRecord, run_id)
    if rec is not None:
        rec.status = status
        rec.stats = {k: v for k, v in stats.items() if k != "message"}
        rec.summary_graph = summary
        rec.elapsed_ms = elapsed_ms
        rec.started_at = rec.started_at or started
        rec.finished_at = _now()
        if status in ("failed", "error", "cancelled"):
            rec.error = (message or status)[:300]
        await db.commit()
    return stats


__all__ = ["run_graph"]
