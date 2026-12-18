"""kind handler 注册表：18 个 kind 全部能跑（1B 的 13 个 + 1C 补 ui_case + 1D T8 补 adb_case + D338 补 scenario + D397 补 sql_request/tcp_request；§8.1 §7.4 §8.2 §8.5 §8.6）。

分工要说清：runner（T8）负责「按顺序取节点、落库、发事件、展开数据集行」，本模块只负责
**每种 kind 到底做什么**。所以每个 handler 都遵守同一份契约：

    Handler = async (node, ctx, *, run_children, in_loop=False, run_lists=None) -> StepOutcome

- 状态词只用 RunStepResult 那一套（pass/fail/skip/error/cancelled）。run_record 那套
  （passed/failed/error）由 T9 汇总时映射，两层混用会让报告出现「步骤全绿但运行是红的」。
- fail = 断言不成立（业务结论），error = 这一步没能执行完（网络、脚本崩、配置缺）。
  两者在报告页是不同颜色、不同处置动作，绝不能合并成「失败」。
- handler **不写 ctx.vars**：变量通过返回值的 vars 交出，由 dispatch 单点合并。这样
  「这一步改了哪些变量」是可审计的（§8.3 单步重跑要据此回滚重放）。
- detail 结构在这里钉死：{request, response, assertions, logs, error, script?}，
  报告页（T12）与单步重跑（T11）都按它取数。
- **容器是唯一的例外**：foreach 要在每一轮开始前把 item_var 写进 ctx.vars，因为子节点
  在 run_children 内部执行，等返回值合并就晚了。scenario（D338）同理，且它是**整层换掉
  再换回**（子场景的 variables 覆盖父层同名键、子内部写出的变量不回灌）。除这些作用域
  预置，handler 一律通过返回值交变量。

两处刻意的产品取向，都写在测试里钉住：
- adb_case（1D T8 起注册 h_adb_case）与 ui_case 同骨架：resolve 经注册表、执行经
  adb_test 的内部件 `adb_case_engine_run`（它进程内跑 R102 那份唯一执行体，R145）——
  「保存期 BLOCKED_1B + 执行期 PENDING_KINDS + 注册表」三处成对，两表清空但机制保留
  （未来批次再拦新 kind 时三处一起写）。执行失败绝不静默跳过：一条其实什么都没测的
  场景显示绿色，比显示红色危险得多。
- loop.while 是**先判条件再跑**（标准 while，不是 do-while）：§7.4 的轮询写法
  「ctx.vars.get('state', 'Pending') == 'Pending'」首轮之前就有确定真值，先判条件
  既能正常收束也让「条件写坏」在第一步就暴露；想要「至少跑一次」请自己套一层 group。
  条件求值失败（碰红线/语法错）时 while 直接判 error 并退出，不静默当假收工——
  「循环跑了 0 轮」和「循环成功收工」在报告里必须长得不一样。
"""
from __future__ import annotations

import asyncio
import json
import time
from collections.abc import Mapping
from dataclasses import dataclass, field
from typing import Any

from app.core.errors import ApiError
from app.core.registry import REGISTRY
from app.core.service import ctx_from_actor
from app.modules.execution.core import RunResult, run_api
from app.modules.execution.protocols import run_protocol
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.events import is_cancelled
from app.modules.scenario.graph import (
    MAX_SUB_SCENARIO_DEPTH,
    KeyPrefixOverflow,
    prefix_graph_keys,
)
from app.shared.assertions import ResponseView, evaluate
from app.shared.env_domains import DomainMissing, apply_domain
from app.shared.env_scripts import run_phase
from app.shared.extract import extract_response
from app.shared.fake_error import (
    FAKE_ERROR_STATUS,
    MATCH_TYPE_LABELS,
    STEP_NOT_FAILING,
    SUBJECT_LABELS,
    decide,
    response_view,
)
from app.shared.pairs import pair_enabled, pair_kv
from app.shared.sandbox import evaluate_condition, run_script
from app.shared.sql_exec import SqlExecError, execute_sql
from app.shared.tcp_exec import (
    ENCODINGS,
    READ_MODES,
    TcpExecError,
    decode_payload,
    encode_payload,
    tcp_roundtrip,
)
from app.shared.vars import CTR_PREFIX, MissingVar, ctr_next, merge_vars, unpack_ctr

# 步骤级状态词表（与 execution.models.RunStepResult.status 同一套，勿增删）
# D325 加 fake_error：命中误报规则并被环境允许免罪的那一步。它既不算 pass 也不算 fail
# （口径同 run_record.status 的 fake_error：已执行、已知有问题、这次不追究）。
STATUS = ("pass", "fail", "error", "skip", "cancelled", "fake_error")
# sleep 的取消检查粒度（§8.2）：500ms 兼顾「点停止立刻生效」与「Redis 别被打爆」
SLEEP_SLICE_MS = 500
# 尚无执行器的 kind → 开放期次（R48：拒绝执行但要说清几期能用）。
# 1C T10 摘掉 ui_case、1D T8 摘掉 adb_case（handler 见 h_ui_case / h_adb_case）——表清空
# 但 dispatch 的闸保留：它是「未注册 kind 说清几期开放」的机制本体，未来批次要用。
# 这一处与 graph.BLOCKED_1B、模块底部 HANDLERS 的注释成对出现——
# dispatch 先查本表再查 HANDLERS，两边必须同时改。
PENDING_KINDS: dict[str, str] = {}


@dataclass
class StepOutcome:
    """一个步骤的执行结论。children/iterations 只对容器 kind 有意义。"""

    status: str
    message: str | None = None
    detail: dict[str, Any] | None = None
    vars: dict[str, str] | None = None
    control: str | None = None          # None | "break" | "continue"
    key: str | None = None
    kind: str | None = None
    children: list[StepOutcome] = field(default_factory=list)
    iterations: int = 0
    elapsed_ms: int | None = None
    # 1C T10：ui_case 步骤的原始制品（含 bytes blob）。**不进 detail**——
    # run_step_result.detail 是 JSON 列，bytes 会在绑参时炸 json.dumps；
    # blob 走这条通道交给 runner 的 persist 路径 save_artifact 落盘。
    artifacts: list[dict] = field(default_factory=list)


@dataclass
class BranchResult:
    """一组子节点的聚合结论（勘误⑤）。

    stopped 表示因 fail_fast / cancel / break|continue 提前中断，容器据此不再起下一轮。
    control 是穿透容器的控制信号：break 可以藏在 loop > group > if > break 的任意深度，
    聚合点是 run_children，所以控制信号必须在聚合处出现——让容器自己递归扫子树去找
    等于把语义藏进遍历里，加一层容器就漏一次。
    """

    status: str
    stopped: bool = False
    outcomes: list[StepOutcome] = field(default_factory=list)
    control: str | None = None


def _stringify(value: Any) -> str:
    """进 vars 的值一律 str（T6 口径）；dict/list 用 ensure_ascii=False 保中文（勘误⑥）。"""
    if isinstance(value, str):
        return value
    if isinstance(value, (dict, list)):
        return json.dumps(value, ensure_ascii=False)
    return str(value)


def _key_of(node: Mapping) -> str:
    return str(node.get("key") or "?")


def _cfg(node: Mapping) -> dict:
    cfg = node.get("config")
    return dict(cfg) if isinstance(cfg, Mapping) else {}


def _detail(ctx: ExecutionContext, *, key: str, request: Any = None, response: Any = None,
            assertions: list | None = None, error: str | None = None,
            script: str | None = None, extra: dict | None = None) -> dict:
    """detail 的唯一构造点：结构漂移会让报告页与重跑同时坏掉，且很难发现。

    `extra` 是刻意留的**追加**口子（不是替换）：asset 类步骤要带自己的身份键
    （api_case 的 case_id、scenario 的 scenario_id）才能在报告里点回资产页。四个固定键
    的顺序与语义照旧，extra 不许覆盖它们——否则一个资产名就能把 request 挤掉。
    """
    d: dict[str, Any] = {
        "request": request,
        "response": response,
        "assertions": assertions or [],
        "logs": ctx.logs_for(key),
    }
    if error:
        d["error"] = error
    if script is not None:
        d["script"] = script      # 报告页要能回看脚本原文（§8.5）
    for k, v in (extra or {}).items():
        if k not in d:
            d[k] = v
    return d


def _response_view(result: Any) -> dict:
    """RunResult → last_response / detail.response 的统一形状（§7.5 供 assert/extract 速取）。

    **不截断**。这里曾按 8000 字符砍 body 并打 `body_inline_truncated`：报告页于是显示
    一份被砍剩的响应，用户以为目标系统就返回这么点——静默毁证据，比报错更糟，而且没有任何
    测试钉住它。落库体积由 runner 的 `offload_detail` 统一处理（§8.8 的 64KB 线：超阈值
    整段外置成制品、DB 只留 ref + 2KB head），阈值以内**照原样存**才是对的口径。
    唯一的上游上限是 `execution.core.MAX_BODY_CHARS`（Review Focus 2），那是防 OOM 的
    硬闸门，与「报告该不该给用户看全文」是两件事。
    """
    return {"status": result.status, "headers": result.headers,
            "elapsed_ms": result.elapsed_ms, "body_size": result.body_size,
            "truncated": bool(result.truncated), "body": result.body_text}


def _describe_assertions(rows: list) -> str:
    bad = [r for r in rows if not r.get("passed")]
    if not bad:
        return str(len(rows)) + " 条断言全部通过"
    first = bad[0]
    # 场景级门、环境级门与步骤自己的断言，处置动作不同（分别改场景/环境/这一步），
    # 说清是谁在说话，报告里才不用反查「这条红到底该去哪改」。
    who = {"common": "场景公共断言", "env": "环境全局断言"}.get(
        str(first.get("scope") or ""), "断言")
    return (str(len(bad)) + "/" + str(len(rows)) + " 条" + who + "未通过：" + str(first.get("type"))
            + " 期望 " + repr(first.get("expected")) + " 实际 " + repr(first.get("actual")))


def _extract_step(extractors: list | None, result: Any, view: dict) -> tuple[dict, list]:
    """用例声明的提取器（D356 腿 B）→ (要回传的变量, 证据行)。

    只在 `result.ok` 时取值：没有响应就没有「从响应里取」，而 `not ok` 已经把这一步判成
    error（`_send` 在那条路上直接 return，走不到这里），再补一条「提取失败」只会把
    「靶场没起」说成「提取器写错」。但**声明了提取器却没提取**这件事本身必须留痕，
    否则那一步的报告里提取这一栏是空的——用户分不清「没写提取器」与「没跑到提取器」。
    所以 `extractors` 非空而没收到响应时补一行没有 `passed` 键的说明行（缺键为假值 ⇒
    不参与「全绿」判定，这一步的结论由请求失败那一层给出，不由这里改判）。

    `type="extract"` 与 `scope="extract"` 沿用 `shared/extract._row` 的形状：报告页
    两张断言表按 `type` 渲染「类型」列，另造一套词表等于让同一个动作在前端有两种显示。
    """
    if not extractors:
        return {}, []
    if not result.ok:
        return {}, [{"type": "extract", "scope": "extract", "var": "", "from": "",
                     "path": "", "expected": "按用例声明提取 " + str(len(extractors)) + " 个变量",
                     "actual": None,
                     "error": "请求未收到响应，本次未执行提取（不是提取器写错）"}]
    out = extract_response(extractors, view)
    return (dict(out.vars) if out.ok else {}), out.rows


# —— API 类步骤：http_direct / api_case ——————————————————


def _apply_env_timeouts(req: dict, ctx: ExecutionContext, *, explicit: bool) -> None:
    """D397：环境双超时只在请求自身没显式超时时生效；缺省回退旧的单超时。

    与 api 模块的 `_apply_env_timeouts` 同一口径：显式超时（哪怕是从用例/步骤配置
    来的）优先；否则环境 `timeouts` 覆盖旧的 `timeout_ms`。两处各写一遍必然会漂，
    但 handler 不能 import api 模块私有件（independence 契约），所以这行口径由
    `test_env_global_auth_assertions.py` 与场景侧测试各自钉住。
    """
    if explicit:
        return
    if ctx.timeouts:
        req["timeouts"] = dict(ctx.timeouts)
    elif ctx.timeout_ms:
        req.setdefault("timeout_ms", ctx.timeout_ms)


def _build_request(cfg: Mapping, ctx: ExecutionContext) -> dict:
    """http_direct 的 config 自身就是请求描述（勘误①，以 T4 已提交的 graph.py 为准）。

    环境/全局超时只在请求自己没写 timeout_ms 时生效 —— 与 1A api_debug 同口径。
    否则「环境里配了 3s」会悄悄让所有单步设过长超时的请求一起超时。
    """
    req: dict[str, Any] = {}
    # auth 必须在白名单里：漏了它 = 步骤配了认证却裸奔出发（静默丢 = 撒谎的绿）
    for k in ("method", "url", "headers", "params", "body", "auth", "timeout_ms", "assertions"):
        if cfg.get(k) is not None:
            req[k] = cfg[k]
    req.setdefault("method", "GET")
    _apply_env_timeouts(req, ctx, explicit="timeout_ms" in req)
    return req


def _apply_headers(req: dict, ctx: ExecutionContext) -> dict:
    """环境/全局头打底，步骤自带头按键覆盖（大小写不敏感，§7.5）。

    两边都是 [[k, v]] 对表（1A 口径）。必须先去重：httpx 会把重名头拼成逗号串，
    于是 Authorization 变成 "tk-a, tk-b" —— 一个谁也没写过、却像正常头的值。

    整行原样保留（`list(p)`），**不许**在这里裁成两位：第四位描述与第五位启用开关（D491）
    在这一层之后才由执行核消费，这里截断就等于「带环境的运行会把关着的头复活」。

    去重表 `seen` 只数**启用**的行（D491）：关掉一行 = 这一行在这次请求里不存在，
    于是环境同名头照常打底。另一种读法（关掉的行仍压住环境头）会让同一个开关有两副面孔——
    在 `core._build_kwargs` 那层它意味着"不发"，在这一层却意味着"替环境做了决定"。
    要"整条都不要"就删行，这是行开关管不到的那一步。
    """
    own = [list(p) for p in (req.get("headers") or []) if isinstance(p, (list, tuple))]
    seen = {pair_kv(p)[0].lower() for p in own if pair_enabled(p)}
    merged = list(own)
    for k, v in (ctx.headers or {}).items():
        if str(k).lower() not in seen:
            merged.append([k, v])
    req["headers"] = merged
    return req


async def _send(ctx: ExecutionContext, key: str, req: dict, *, subject: str | None = None,
                extra_detail: dict | None = None,
                extractors: list | None = None) -> StepOutcome:
    """发一次请求并归一状态：网络不通 = error，断言不过 = fail，全过 = pass。

    状态判定只在这一处（照 execution.core.RunResult 的结论），T9 汇总运行状态时不再
    二次判定 —— 两层各自判定迟早对不上，出现「步骤全绿但运行是红的」。

    detail 里存的是**渲染后**的请求：报告页要说「实际发出去的到底是什么」，而不是
    「用户写的模板长什么样」（§8.3 单步重跑也按这份请求复现）。这份来自
    `RunResult.sent_request` = 执行核自己渲染的那一份，本函数**不再渲染第二遍**：
    D352 的计数器与 D353 的 `${__*}` 让 render 带上状态之后，「再渲染一遍只是给 detail 用、
    不影响任何东西」是假话——它会凭空多消耗一次计数、把函数库的随机值换掉。发给 run_api 的
    仍是模板（单次展开）：把渲染结果再喂回去会让变量值里的 `${...}` 字面量展开第二遍
    （数据集里一个「价格 ${100}」就能触发）。

    `extractors`（D356 腿 B）是**用例自己声明的**提取器（`api_case_resolve` 随有效形态交出）。
    作用时机 = 拿到响应之后、判定之前，与单接口侧 `_run_env_request` 同一时机同一份实现；
    取到的变量走 StepOutcome.vars 这个既有出口回传，dispatch 处 `ctx.vars.update` 认领。
    在这里做而不是在 h_api_case 里 post-process：那里已经拿不到 `result.ok`（只有步骤状态），
    而「没收到响应就不提取」这条判据必须由看得见响应的人来执行。
    """
    # D397：证书材料在 env_resolve 已规范化；构建 SSLContext 失败时这里点名报错，
    # 不带着半个证书材料发请求（那会把「配置坏」演成「目标系统握手失败」）。
    if ctx.tls_error:
        msg = ctx.tls_error
        return StepOutcome("error", msg, _detail(ctx, key=key, request=req, error=msg))
    # 环境前置脚本（MeterSphere 对齐）：先跑脚本再渲染——脚本里写的变量必须参与本次
    # 请求渲染，否则「脚本里设了 token 但请求还是旧 token」是最难查的一类问题。
    # 前置失败不发请求：拿半个模板去打目标系统，坏了也算目标系统的。
    step_vars = ctx.vars
    script_vars: dict[str, str] | None = None
    if ctx.env_scripts:
        new_vars, pre_logs, pre_err = run_phase(
            {"scripts": ctx.env_scripts}, "setup", variables=dict(ctx.vars))
        for line in pre_logs:
            ctx.log(key, "环境前置: " + line)
        if pre_err:
            msg = "环境前置脚本失败：" + pre_err
            return StepOutcome("error", msg, _detail(ctx, key=key, request=req, error=msg))
        if new_vars != dict(ctx.vars):
            step_vars = dict(new_vars)
            script_vars = dict(new_vars)
    try:
        # 只渲染一次，且由执行核渲染。`variables=step_vars` 而不是 ctx.render：后者永远读
        # ctx.vars，会绕过前置脚本刚写的变量。缺变量在执行核的**第一遍**渲染就抛，那时压根
        # 不存在「渲染后的请求」这个东西 ⇒ detail 存模板（如实）。这是全文件唯一存模板的腿。
        result = await run_api(req, variables=step_vars, transport=ctx.transport,
                               http_options=ctx.http_options, cookies=ctx.cookies,
                               env_auth=ctx.env_auth or None, ssl_context=ctx.ssl_context,
                               # D503：场景里直连的 HTTP 同样要能跑请求级前后置 SQL。
                               databases=ctx.databases)
    except MissingVar as e:  # 不发半个模板：拿半渲染的请求打目标系统，坏了也算在它头上
        msg = "缺少变量：${" + e.name + "}"
        return StepOutcome("error", msg, _detail(ctx, key=key, request=req, error=msg),
                           vars=script_vars)
    # last_response 与落库那份现在同形（都不截断）；落库前由 runner 过 offload_detail。
    # 两份各存一份：detail 会被塞进 vars_snapshot / 制品替身，共享同一个 dict 迟早串味。
    view = _response_view(result)
    ctx.last_response = view
    # 环境后置脚本：只在**真的收到响应**时跑（没有「响应之后」可言）；它写的变量交给
    # dispatch 合并进 ctx.vars，供后续步骤使用。失败不吞——环境配置坏了要判该步 error。
    teardown_err: str | None = None
    if result.ok and ctx.env_scripts:
        td_vars, td_logs, teardown_err = run_phase(
            {"scripts": ctx.env_scripts}, "teardown", variables=dict(step_vars),
            last_response=view)
        for line in td_logs:
            ctx.log(key, "环境后置: " + line)
        if teardown_err is None:
            step_vars = dict(td_vars)
            script_vars = dict(td_vars)
    # 判定与 detail 的唯一出口：HTTP/SQL/TCP 三类请求步骤共用（见 `_finalize_result`）。
    return _finalize_result(ctx, key, result, subject=subject, extra_detail=extra_detail,
                            extractors=extractors, script_vars=script_vars,
                            teardown_err=teardown_err, variables=step_vars)


def _finalize_result(ctx: ExecutionContext, key: str, result: Any, *,
                     request: dict | None = None, subject: str | None = None,
                     extra_detail: dict | None = None, extractors: list | None = None,
                     script_vars: dict[str, str] | None = None,
                     teardown_err: str | None = None,
                     variables: dict[str, str] | None = None,
                     common: bool = True, fake: bool = True,
                     error_prefix: str | None = "请求失败") -> StepOutcome:
    """把一次已完成、已拿到响应的执行折成 StepOutcome（D397 抽出的唯一判定口）。

    顺序固定：last_response → 提取（环境级先、步骤/用例级后）→ 环境断言 → 场景公共断言
    → 状态判定。与 api 模块 `_run_env_request` 同序，两处各自判定迟早对不上。

    - 环境断言行打 `scope="env"`；失败使本步 **fail**（不是 error），且不参与误报免罪
      （环境配置写错却被一条响应正则免成「已知问题」是最危险的假绿）。
    - `request` 用于 SQL/TCP 这类没有 `sent_request` 的执行；HTTP 传 None 取执行核
      真正发出去的那一份（D368 A 腿）。
    - SQL/TCP 传 `fake=False`（无 HTTP 响应主体可套误报规则）且不跑环境前后置脚本
      （那是 HTTP 请求的钩子，见计划 §二）。
    """
    view = _response_view(result)
    ctx.last_response = view
    # 环境级提取器排在用例/步骤提取器之前：同名变量后写覆盖前者（请求级优先于环境级）。
    all_extractors = list(ctx.env_extractors) + list(extractors or [])
    extract_vars, extract_rows = _extract_step(all_extractors, result, view)
    rows = list(result.assertions or []) + extract_rows
    detail = _detail(ctx, key=key,
                     request=result.sent_request if request is None else request,
                     response=view, assertions=rows, error=result.error)
    if extract_vars:
        # 提取到的变量叠在「前置/后置脚本刚写的那一份」之上：脚本先、提取后 = 与
        # shared/extract 里「提取读的是终态响应」同一时机口径。
        script_vars = {**(script_vars or {}), **extract_vars}
    if extra_detail:
        detail.update(extra_detail)
    if not result.ok:
        # 请求根本没跑成（网络不通/超时/SQL 连不上）：error 是比「断言没过」更高的事实层，
        # 这时再去判断言只会把「靶场没起」伪装成「质量门没过」。
        msg = (error_prefix + "：" if error_prefix else "") + str(result.error)
        return StepOutcome("error", msg, detail, vars=script_vars, elapsed_ms=result.elapsed_ms)
    if teardown_err is not None:
        # 响应拿到了，但环境配置（后置脚本）坏了：这一步不能算跑完。detail 里响应证据
        # 完整保留，报告能同时看到「请求成功」与「脚本失败」，不用二选一。
        msg = "环境后置脚本失败：" + teardown_err
        detail["error"] = msg
        return StepOutcome("error", msg, detail, vars=script_vars, elapsed_ms=result.elapsed_ms)
    base_vars = ctx.vars if variables is None else variables
    # 用 result 原始字段构造 ResponseView，**不是**从 detail.response 那个 dict 反读：
    # _response_view 的键是 body / status，而 ResponseView 要 body_text / elapsed_ms，
    # 字段名对不上会让 evaluate 在每条断言里抛 AttributeError → 被 evaluate 兜底成
    # 「失败行」。result.headers 已小写（execution.core），与 header_exists 口径一致。
    # ok=True 蕴含「收到响应」→ status 必非 None（执行核只在网络失败时给 None）。
    assert result.status is not None, "ok=True 却没有状态码：执行核自相矛盾"
    env_assert_failed = False
    if ctx.env_assertions:
        env_rows = evaluate(
            ctx.env_assertions,
            ResponseView(status=result.status, headers=dict(result.headers),
                         body_text=result.body_text, elapsed_ms=result.elapsed_ms),
            variables={**base_vars, **extract_vars})
        for r in env_rows:
            r["scope"] = "env"
            if not r.get("passed"):
                env_assert_failed = True
        rows = rows + env_rows
        detail["assertions"] = rows
        # 判定用的配置随步骤落库（同 common_assertions 的理由：script 断言正文不在结果行里）。
        detail["env_assertions"] = [dict(a) for a in ctx.env_assertions]
    # T20b 公共断言（R88 业主裁定：作用在**每一个请求步骤**上，不是末步判一次）。
    # 求值行打 scope="common"；与步骤自己的断言同一轮判定，不另开第二套。
    if common and ctx.common_assertions:
        common_rows = evaluate(
            ctx.common_assertions,
            ResponseView(status=result.status, headers=dict(result.headers),
                         body_text=result.body_text, elapsed_ms=result.elapsed_ms),
            variables=base_vars)
        rows = rows + [{**r, "scope": "common"} for r in common_rows]
        detail["assertions"] = rows
        detail["common_assertions"] = [dict(a) for a in ctx.common_assertions]
    if all(r.get("passed") for r in rows):
        head = (subject + "：" if subject else "") + _describe_assertions(rows)
        fe = (_fake_error_outcome(ctx, key, result, rows, detail, script_vars, head, passed=True)
              if fake and not env_assert_failed else None)
        if fe is not None:
            return fe
        return StepOutcome("pass", head, detail, vars=script_vars, elapsed_ms=result.elapsed_ms)
    fe_msg = _describe_assertions(rows)
    fe = (_fake_error_outcome(ctx, key, result, rows, detail, script_vars, fe_msg, passed=False)
          if fake and not env_assert_failed else None)
    if fe is not None:
        return fe
    return StepOutcome("fail", fe_msg, detail, vars=script_vars,
                       elapsed_ms=result.elapsed_ms)


def _fake_error_outcome(ctx: ExecutionContext, key: str, result: Any, rows: list,
                        detail: dict, script_vars: dict | None, message: str, *,
                        passed: bool) -> StepOutcome | None:
    """误报判定（D325）：命中 + 环境允许 → 返回该步的 fake_error 结论，否则 None。

    判定点刻意放在 `result.ok` / teardown 两道 error return **之后**：请求没发出去或环境
    脚本坏了，压根没有可比对的响应，也不该被一条响应正则免罪（口径与被 `api_case_resolve`
    派发的 `_run_env_request` 一致，两侧各写一遍迟早对不上）。

    结论与证据都在这一刻记下：detail 之后可能被 `offload_detail` 整段外置成制品，
    届时响应体不在 DB 里，事后再也补不出「凭哪条规则免的罪」。
    """

    if not ctx.fake_rules:
        return None
    report = decide(ctx.fake_rules, response_view(result),
                    flags=ctx.fake_flags, passed=passed)
    rec = report.as_record()
    if rec is None:
        return None
    detail["fake_error"] = rec
    rows.append({
        "type": "fake_error", "path": "误报规则", "passed": True,
        "expected": "命中已知误报规则：" + "、".join(report.hit_names),
        "actual": "、".join(sorted({SUBJECT_LABELS.get(h.subject, h.subject) + "（"
                                    + MATCH_TYPE_LABELS.get(h.match_type, h.match_type)
                                    + "）" for h in report.hits})),
        "error": None, "scope": "fake_error",
    })
    # 回写而不是原地 append：`_detail` 的 `assertions or []` 在 rows 为空时会换一只新列表
    # （无任何断言的请求步骤就是这种形状），只 append 的话证据进了 rows、报告里看不见。
    detail["assertions"] = rows
    head = "命中误报规则：" + "、".join(report.hit_names) + ("｜" + message if message else "")
    return StepOutcome("fake_error", head[:280], detail, vars=script_vars,
                       elapsed_ms=result.elapsed_ms)


def _apply_domain(req: dict, ctx: ExecutionContext, chain: list[str] | None = None) -> str | None:
    """环境「域名设置」：相对路径补域名。返回错误人话（None = 可以发）。

    http_direct 没有所属模块，只用默认域名；api_case 用解析出的模块链就近匹配。
    绝对地址/`${var}` 模板原样不动（见 shared/env_domains 的三条口径）。
    """
    try:
        req["url"] = apply_domain(req.get("url") or "", ctx.domains, chain or [])
    except DomainMissing as e:
        return str(e)
    return None


async def h_http_direct(node: Mapping, ctx: ExecutionContext, *, run_children,
                        in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """HTTP 直连：一次性的临时请求，不落接口资产（画布上顺手加一步校验请求）。"""
    key = _key_of(node)
    cfg = _cfg(node)
    if not cfg.get("url"):
        msg = "HTTP 直连步骤缺少 url：请在步骤配置里填写完整地址"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    req = _apply_headers(_build_request(cfg, ctx), ctx)
    bad = _apply_domain(req, ctx)
    if bad:
        return StepOutcome("error", bad, _detail(ctx, key=key, request=req, error=bad))
    return await _send(ctx, key, req)


# —— SQL / TCP（D397）：环境「数据库配置 / TCP 配置」的真实执行入口 ———————————


def _int_cfg(cfg: Mapping, name: str, default: int | None, *, minimum: int = 1,
             maximum: int | None = None) -> tuple[int | None, str | None]:
    """读一个整数配置项；返回 (值, 人话错误)。缺省且 default=None 时合法返回 None。"""
    raw = cfg.get(name, default)
    if raw is None:
        return None, None
    if isinstance(raw, bool) or not isinstance(raw, int):
        return None, "config." + name + " 必须是整数，收到 " + repr(raw)
    if raw < minimum or (maximum is not None and raw > maximum):
        bound = (str(minimum) + ".." + str(maximum)) if maximum is not None else ">= " + str(minimum)
        return None, "config." + name + " 必须在 " + bound + " 之间，收到 " + repr(raw)
    return int(raw), None


def _step_assertions(cfg: Mapping, ctx: ExecutionContext, *, status: int,
                     headers: dict[str, str], body_text: str, elapsed_ms: int) -> list[dict]:
    """SQL/TCP 步骤自己的断言：与 HTTP 步骤同一份 `evaluate`，变量表取当前 ctx.vars。"""
    items = cfg.get("assertions")
    if not isinstance(items, list) or not items:
        return []
    return evaluate(items, ResponseView(status=status, headers=dict(headers),
                                        body_text=body_text, elapsed_ms=elapsed_ms),
                    variables=ctx.vars)


async def h_sql_request(node: Mapping, ctx: ExecutionContext, *, run_children,
                        in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """SQL 步骤：按环境 `databases[].id` 取数据源 → 参数化执行 → 复用统一判定口。

    不跑环境前后置脚本（那是 HTTP 请求的钩子）、不参与误报免罪（无 HTTP 响应主体）；
    环境级提取/断言与场景公共断言照样生效（`_finalize_result` 的唯一出口）。
    detail 的 request 快照**不含数据库密码**（密码只在连接串里，且错误文案会打码）。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    data_source = cfg.get("data_source")
    if not isinstance(data_source, str) or not data_source.strip():
        msg = "SQL 步骤缺少数据源：请在步骤配置里选择环境中的数据库"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    sql_raw = cfg.get("sql")
    if not isinstance(sql_raw, str) or not sql_raw.strip():
        msg = "SQL 步骤缺少 SQL 语句"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    db = next((d for d in ctx.databases if str(d.get("id")) == data_source), None)
    if db is None:
        msg = ("环境未配置数据源「" + data_source + "」：请先在环境面板「数据库配置」中添加，"
               "或在步骤中选择其他数据源")
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    max_rows, bad = _int_cfg(cfg, "max_rows", 1000, maximum=100000)
    if bad:
        return StepOutcome("error", bad, _detail(ctx, key=key, error=bad))
    timeout_ms, bad = _int_cfg(cfg, "timeout_ms", 10000, maximum=600000)
    if bad:
        return StepOutcome("error", bad, _detail(ctx, key=key, error=bad))
    commit = cfg.get("commit", True)
    if not isinstance(commit, bool):
        msg = "config.commit 必须是布尔值，收到 " + repr(commit)
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    params_raw = cfg.get("params")
    if params_raw is None:
        params_raw = {}
    if not isinstance(params_raw, Mapping):
        msg = "config.params 必须是对象（命名参数 :name），收到 " + type(params_raw).__name__
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    try:
        sql = ctx.render(sql_raw)
        params = ctx.render(dict(params_raw))
    except MissingVar as e:
        msg = "缺少变量：${" + e.name + "}"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    assert max_rows is not None and timeout_ms is not None
    snapshot = {"data_source": data_source, "sql": sql, "params": params,
                "max_rows": max_rows, "timeout_ms": timeout_ms, "commit": commit}
    ct = db.get("connect_timeout_ms")
    connect_timeout_ms = ct if isinstance(ct, int) and not isinstance(ct, bool) and ct > 0 \
        else timeout_ms
    try:
        outcome = await execute_sql(db, sql, params, max_rows=max_rows, timeout_ms=timeout_ms,
                                    connect_timeout_ms=connect_timeout_ms, commit=commit)
    except SqlExecError as e:
        msg = str(e)
        return StepOutcome("error", msg, _detail(ctx, key=key, request=snapshot, error=msg))
    body = outcome.body_text()
    headers = {"content-type": "application/json"}
    result = RunResult(ok=True, status=200, headers=headers, body_text=body,
                       truncated=outcome.truncated, body_size=len(body.encode("utf-8")),
                       elapsed_ms=outcome.elapsed_ms, error=None, sent_request=snapshot)
    result.assertions = _step_assertions(cfg, ctx, status=200, headers=headers,
                                         body_text=body, elapsed_ms=outcome.elapsed_ms)
    name = str(db.get("name") or data_source)
    return _finalize_result(ctx, key, result, subject="SQL " + name, fake=False,
                            error_prefix=None)


async def h_tcp_request(node: Mapping, ctx: ExecutionContext, *, run_children,
                        in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """TCP 步骤：明文 socket 往返 → 解码 → 复用统一判定口（环境 tcp 段真实生效）。

    环境 `tcp.re_use_connection` 时连接缓存在 ctx.tcp_cache，run 结束由 runner 统一关闭；
    `nodelay/close_connection` 逐次传给执行器。零字节响应判 error（没有响应就没有断言）。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    host_raw = cfg.get("host")
    if not isinstance(host_raw, str) or not host_raw.strip():
        msg = "TCP 步骤缺少 host"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    port_raw = cfg.get("port")
    if isinstance(port_raw, bool) or not isinstance(port_raw, (int, str)):
        msg = "config.port 必须是 1..65535 的整数，收到 " + repr(port_raw)
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    payload_raw = cfg.get("payload")
    if not isinstance(payload_raw, str):
        msg = "TCP 步骤缺少 payload（要发送的内容）"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    encoding = cfg.get("encoding", "utf-8")
    if encoding not in ENCODINGS:
        msg = "config.encoding 不支持：" + repr(encoding) + "（可选：" + " / ".join(ENCODINGS) + "）"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    read_mode = cfg.get("read_mode", "one")
    if read_mode not in READ_MODES:
        msg = ("config.read_mode 不支持：" + repr(read_mode) + "（可选："
               + " / ".join(READ_MODES) + "）")
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    read_bytes, bad = _int_cfg(cfg, "read_bytes", None, maximum=10 * 1024 * 1024)
    if bad:
        return StepOutcome("error", bad, _detail(ctx, key=key, error=bad))
    if read_mode == "bytes" and read_bytes is None:
        msg = "read_mode=bytes 时必须填写 read_bytes（要读多少字节）"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    max_bytes, bad = _int_cfg(cfg, "max_bytes", 65536, maximum=10 * 1024 * 1024)
    if bad:
        return StepOutcome("error", bad, _detail(ctx, key=key, error=bad))
    connect_timeout_ms, bad = _int_cfg(cfg, "connect_timeout_ms", 5000, maximum=600000)
    if bad:
        return StepOutcome("error", bad, _detail(ctx, key=key, error=bad))
    read_timeout_ms, bad = _int_cfg(cfg, "read_timeout_ms", 5000, maximum=600000)
    if bad:
        return StepOutcome("error", bad, _detail(ctx, key=key, error=bad))
    assert max_bytes is not None and connect_timeout_ms is not None and read_timeout_ms is not None
    try:
        host = ctx.render(host_raw)
        port_text = str(ctx.render(port_raw)).strip()
        payload_text = ctx.render(payload_raw)
    except MissingVar as e:
        msg = "缺少变量：${" + e.name + "}"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    try:
        port = int(port_text)
    except ValueError:
        msg = "config.port 渲染后不是整数：" + repr(port_text)
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    if not 1 <= port <= 65535:
        msg = "config.port 必须在 1..65535 之间，收到 " + str(port)
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    try:
        payload = encode_payload(payload_text, encoding)
    except TcpExecError as e:
        return StepOutcome("error", str(e), _detail(ctx, key=key, error=str(e)))
    snapshot = {"host": host, "port": port, "payload": payload_text, "encoding": encoding,
                "read_mode": read_mode, "read_bytes": read_bytes, "max_bytes": max_bytes}
    opts = ctx.tcp if isinstance(ctx.tcp, Mapping) else {}
    try:
        out = await tcp_roundtrip(
            host, port, payload, read_mode=read_mode, read_bytes=read_bytes,
            max_bytes=max_bytes, connect_timeout_ms=connect_timeout_ms,
            read_timeout_ms=read_timeout_ms,
            nodelay=bool(opts.get("nodelay", False)),
            close_connection=bool(opts.get("close_connection", False)),
            re_use_connection=bool(opts.get("re_use_connection", True)),
            cache=ctx.tcp_cache)
    except TcpExecError as e:
        msg = str(e)
        return StepOutcome("error", msg, _detail(ctx, key=key, request=snapshot, error=msg))
    text, actual_encoding = decode_payload(out.body, encoding)
    headers = {"content-type": "application/octet-stream", "x-tcp-remote": out.remote,
               "x-tcp-encoding": actual_encoding}
    result = RunResult(ok=True, status=200, headers=headers, body_text=text,
                       truncated=False, body_size=len(out.body), elapsed_ms=out.elapsed_ms,
                       error=None, sent_request=snapshot)
    result.assertions = _step_assertions(cfg, ctx, status=200, headers=headers,
                                         body_text=text, elapsed_ms=out.elapsed_ms)
    return _finalize_result(ctx, key, result, subject="TCP " + out.remote, fake=False,
                            error_prefix=None)


async def h_ws_request(node: Mapping, ctx: ExecutionContext, *, run_children,
                       in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """WebSocket 步骤：一次建连 → 发一帧 → 按模式收帧 → 关。

    校验/执行都交给 `run_protocol("websocket", …)`——它与接口调试、用例运行共用同一份
    请求模型与执行器。本函数只做两件场景特有的事：把缺失变量折成步骤 error（不让
    MissingVar 抛穿 runner），以及把结论交给统一判定口。
    环境 `ws` 段（verify_tls / open_timeout_ms）在这里真实生效。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    url_raw = cfg.get("url")
    if not isinstance(url_raw, str) or not url_raw.strip():
        msg = "WebSocket 步骤缺少 url（ws:// 或 wss://）"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    try:
        result = await run_protocol("websocket", dict(cfg), variables=ctx.vars,
                                    ws_options=ctx.ws)
    except MissingVar as e:
        msg = "缺少变量：${" + e.name + "}"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    sent = result.sent_request if isinstance(result.sent_request, Mapping) else {}
    subject = "WS " + str(sent.get("url") or url_raw)
    return _finalize_result(ctx, key, result, subject=subject, fake=False, error_prefix=None)


async def h_ssh_request(node: Mapping, ctx: ExecutionContext, *, run_children,
                        in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """SSH 步骤：按环境连接 id 建连 → 跑一条命令 → 收 stdout/退出码 → 统一判定口。

    与 ws_request 同一分工：校验与执行都交给 `run_protocol("ssh", …)`（接口调试/用例运行
    共用一份执行核），本函数只把 MissingVar 折成步骤 error、把结论交给 _finalize_result。
    凭据在环境段（已解密），这一步的 request 快照里只有连接 id 与命令，报告不会带出私钥。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    conn_raw = cfg.get("connection")
    if not isinstance(conn_raw, str) or not conn_raw.strip():
        msg = "SSH 步骤缺少连接：请在步骤配置里选择环境中的 SSH 连接"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    try:
        result = await run_protocol("ssh", dict(cfg), variables=ctx.vars,
                                    ssh_options=ctx.ssh)
    except MissingVar as e:
        msg = "缺少变量：${" + e.name + "}"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    return _finalize_result(ctx, key, result, subject="SSH " + conn_raw.strip(),
                            fake=False, error_prefix=None)


async def h_mqtt_request(node: Mapping, ctx: ExecutionContext, *, run_children,
                         in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """MQTT 步骤：按环境连接 id 建连 → publish 或 subscribe_once → 统一判定口。

    与 ssh/ws 同一分工：校验与执行都交给 `run_protocol("mqtt", …)`；本函数只把 MissingVar
    折成步骤 error、把结论交给 _finalize_result。凭据在环境段（已解密），快照里只有
    连接 id 与 topic，报告不会带出口令。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    conn_raw = cfg.get("connection")
    if not isinstance(conn_raw, str) or not conn_raw.strip():
        msg = "MQTT 步骤缺少连接：请在步骤配置里选择环境中的 MQTT 连接"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    try:
        result = await run_protocol("mqtt", dict(cfg), variables=ctx.vars,
                                    mqtt_options=ctx.mqtt)
    except MissingVar as e:
        msg = "缺少变量：${" + e.name + "}"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    return _finalize_result(ctx, key, result, subject="MQTT " + str(cfg.get("topic") or ""),
                            fake=False, error_prefix=None)


async def h_amqp_request(node: Mapping, ctx: ExecutionContext, *, run_children,
                         in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """AMQP 步骤：按环境连接 id 建连 → publish 或 get → 统一判定口（同 MQTT）。"""
    key = _key_of(node)
    cfg = _cfg(node)
    conn_raw = cfg.get("connection")
    if not isinstance(conn_raw, str) or not conn_raw.strip():
        msg = "AMQP 步骤缺少连接：请在步骤配置里选择环境中的 AMQP 连接"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    try:
        result = await run_protocol("amqp", dict(cfg), variables=ctx.vars,
                                    amqp_options=ctx.amqp)
    except MissingVar as e:
        msg = "缺少变量：${" + e.name + "}"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    target = str(cfg.get("queue") or cfg.get("routing_key") or "")
    return _finalize_result(ctx, key, result, subject="AMQP " + target,
                            fake=False, error_prefix=None)


async def h_dubbo_request(node: Mapping, ctx: ExecutionContext, *, run_children,
                          in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """Dubbo 步骤：按 registry（直连地址或环境连接 id）泛化调用 → 统一判定口。

    provider 抛业务异常时这一步仍是 pass/fail 的**正常响应**（status=200 + 异常头），
    与 ssh/mqtt 的「网络失败判 error」不同——区别写在 `run_protocol` 的 _run_dubbo 里。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    registry = cfg.get("registry")
    if not isinstance(registry, str) or not registry.strip():
        msg = "Dubbo 步骤缺少 registry：请填 dubbo://host:port，或选环境中的 Dubbo 连接"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    try:
        result = await run_protocol("dubbo", dict(cfg), variables=ctx.vars,
                                    dubbo_options=ctx.dubbo)
    except MissingVar as e:
        msg = "缺少变量：${" + e.name + "}"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    subject = str(cfg.get("interface") or "") + "#" + str(cfg.get("method") or "")
    return _finalize_result(ctx, key, result, subject="Dubbo " + subject,
                            fake=False, error_prefix=None)


async def _resolve_case(ctx: ExecutionContext, case_id: str) -> dict:
    """经注册表取「用例有效请求」（R44：引擎不 import 接口领域模块，也不复用 api_debug）。

    与界面共用同一个 merge_request，所以「界面看到的」与「实际跑掉的」不可能分叉。
    """
    spec = REGISTRY.get("api_case_resolve")
    if spec is None:
        raise ApiError("internal_error", "api_case_resolve 未注册（服务尚未初始化完成）", 500)
    sctx = ctx_from_actor(ctx.actor, ctx.db)
    out = await spec.handler(spec.model.model_validate({"project_id": ctx.project_id,
                                                        "case_id": case_id}), sctx)
    return dict(out.model_dump())


async def _script_code(ctx: ExecutionContext, cfg: Mapping) -> tuple[str | None, str | None]:
    """D351：script 步骤正文解析——`config.script_id`（公共脚本引用）优先，缺省时落 `config.code`。

    返回 (code, 人话错误)：两者都缺 → (None, None)，由调用方报「缺正文」；引用解析失败
    （REGISTRY 未装配 / 脚本不存在或跨项目）→ (None, 错误句)，**不**把 ApiError 抛穿 runner
    （与 _resolve_case 同口径：一个失效引用不该毁整条 run，该步判 error 即可）。
    取数只经 REGISTRY（契约 1：引擎不 import project_settings 域）。
    """
    ref = cfg.get("script_id")
    if isinstance(ref, str) and ref.strip():
        spec = REGISTRY.get("public_script_resolve")
        if spec is None:
            return None, "公共脚本解析不可用：public_script_resolve 未注册（服务尚未初始化完成）"
        sctx = ctx_from_actor(ctx.actor, ctx.db)
        try:
            out = await spec.handler(spec.model.model_validate(
                {"project_id": ctx.project_id, "script_id": ref}), sctx)
        except ApiError as e:
            return None, "公共脚本不可用：" + e.message
        return str(out.content), None
    code = cfg.get("code")
    return (code if isinstance(code, str) else None), None


async def h_api_case(node: Mapping, ctx: ExecutionContext, *, run_children,
                     in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """接口用例步骤：resolve → 渲染 → 发送 → 提取 → 断言 → 更新 last_response。

    「提取」这一步在 `_send` 里做（那里才看得见 `result.ok`），这里只把用例自己声明的
    提取器随有效请求一起交下去 —— `api_case_resolve` 已把 `extractors` 放进有效形态。
    """
    key = _key_of(node)
    case_id = str(node.get("ref") or "")
    if not case_id:
        msg = "接口用例步骤没有引用具体用例：请在画布上选择一个用例"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    if not (ctx.actor or {}).get("user_id"):
        # 系统触发（定时/webhook）没有可用发起人：这是配置缺失，与「有身份但没权限」
        # 是两回事。合并成一句「没权限」会让定时任务全红时完全查不出原因。
        msg = ("缺少发起人身份：场景由系统触发时需要有归属人才能读取接口用例与环境配置，"
               "请检查场景归属人是否仍存在")
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    try:
        resolved = await _resolve_case(ctx, case_id)
    except ApiError as e:
        # ApiError 不许抛穿 runner：一个失效引用会毁掉整条 run，报告里还只剩一个 404
        msg = "接口用例不可用：" + e.message
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    if not resolved.get("executable") or not resolved.get("request"):
        msg = "接口用例不可执行：" + str(resolved.get("reason") or "无法确定请求地址")
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    req = dict(resolved["request"])
    # resolve 已把「定义断言 + 用例断言」追加进 request["assertions"]；顶层 assertions
    # 是同一份的副本。只交给执行核评估一次，重复传会得到双份断言行（报告翻倍）。
    req.setdefault("assertions", resolved.get("assertions") or [])
    name = str(resolved.get("case_name") or node.get("name") or "用例")
    protocol = str(resolved.get("protocol") or "http")
    if protocol != "http":
        # D399：非 HTTP 用例没有域名/环境头/环境脚本/误报这些 HTTP 概念；
        # 环境变量、环境断言、提取器与场景公共断言仍由 _finalize_result 统一处理。
        try:
            result = await run_protocol(protocol, req, variables=ctx.vars,
                                        databases=ctx.databases, tcp_options=ctx.tcp,
                                        ws_options=ctx.ws, ssh_options=ctx.ssh,
                                        mqtt_options=ctx.mqtt, amqp_options=ctx.amqp,
                                        dubbo_options=ctx.dubbo)
        except MissingVar as e:
            msg = "缺少变量：${" + e.name + "}"
            return StepOutcome("error", msg, _detail(ctx, key=key, request=req, error=msg))
        return _finalize_result(ctx, key, result, subject=name,
                                extra_detail={"case_id": case_id, "case_name": name},
                                extractors=list(resolved.get("extractors") or []),
                                variables=ctx.vars, fake=False, error_prefix=None)
    _apply_env_timeouts(req, ctx, explicit=bool(resolved.get("timeout_explicit")))
    bad = _apply_domain(req, ctx, [str(x) for x in (resolved.get("module_chain") or [])])
    if bad:
        return StepOutcome("error", bad, _detail(ctx, key=key, request=req, error=bad))
    req = _apply_headers(req, ctx)
    return await _send(ctx, key, req, subject=name,
                       extractors=list(resolved.get("extractors") or []),
                       extra_detail={"case_id": case_id, "case_name": name})


async def _resolve_ui_case(ctx: ExecutionContext, case_id: str) -> dict:
    """经注册表取 UI 用例的有效执行形态（与 _resolve_case 同族：引擎不 import UI 领域模块）。"""
    spec = REGISTRY.get("ui_case_resolve")
    if spec is None:
        raise ApiError("internal_error", "ui_case_resolve 未注册（服务尚未初始化完成）", 500)
    sctx = ctx_from_actor(ctx.actor, ctx.db)
    out = await spec.handler(spec.model.model_validate({"project_id": ctx.project_id,
                                                        "case_id": case_id}), sctx)
    return dict(out.model_dump())


def _ui_status(result: Any, *, started: bool) -> tuple[str, str]:
    """UiResult → 步骤层状态（pass/fail/error/cancelled）。

    判定尺子与 T9 的 debug_services._run_status 同序（cancelled > error > fail > pass），
    只是落在步骤层词表上：两层各说各的话，但顺序不一致会让「取消的 UI 步骤」在一边
    显示灰、在另一边冒成红。started=False 连浏览器都没起来 = 没跑成 = error。
    """
    rows = result.commands or []
    if any(r.get("status") == "cancelled" for r in rows):
        return "cancelled", "运行已被取消"
    if not started:
        return "error", str(result.error or "执行核异常")[:280]
    bad = next((r for r in rows if r.get("status") == "error"), None)
    if bad is not None:
        return "error", ("命令 " + str(bad.get("id")) + " 未执行完成："
                         + str(bad.get("message") or "命令异常"))[:280]
    if not result.passed:
        bad = next((r for r in rows if r.get("status") == "fail"), None)
        if bad is not None:
            return "fail", ("命令 " + str(bad.get("id")) + " 判定未通过："
                            + str(bad.get("message") or "断言不成立"))[:280]
        return "fail", "断言未通过"
    return "pass", str(len(rows)) + " 条命令全部通过"


async def h_ui_case(node: Mapping, ctx: ExecutionContext, *, run_children,
                    in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """UI 用例步骤（1C）：resolve → execution.ui_core.run_ui → 折成 StepOutcome。

    与 h_api_case 同骨架（ref/身份/不可执行的三道 error 防御同口径），差别在结论折法：
    - 断言全过 → pass，断言没过 → fail，没跑成 → error（两色纪律同 ui_core 模块头）；
    - vars 增量 = run_ui 出参里**新出现或变化**的键（驱动器把入参变量整个打底带回，
      原样交回会让 dispatch 把打底也算成「这一步改的」，审计就废了）；
    - 制品：blob 走 StepOutcome.artifacts 交 runner 的 persist 落盘，detail 里只留摘要
      （bytes 进 JSON 列 = 绑参时 TypeError，offload_detail 不会替我们剥它）。
    """
    from app.core.config import get_settings

    # 延迟 import：ui_core 顶层 import playwright（驱动器内部还有二次惰性），
    # 「后端没装浏览器」绝不能表现为「场景引擎 import 不起来」（R95）。
    from app.modules.execution.ui_core import run_ui

    key = _key_of(node)
    case_id = str(node.get("ref") or "")
    if not case_id:
        msg = "UI 用例步骤没有引用具体用例：请在画布上选择一个 UI 用例"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    if not (ctx.actor or {}).get("user_id"):
        # 与 api_case 同一句话的理由：系统触发没有可用发起人，「没身份」与「没权限」
        # 是两回事，合并成一句会让定时任务全红时完全查不出原因。
        msg = ("缺少发起人身份：场景由系统触发时需要有归属人才能读取 UI 用例与环境配置，"
               "请检查场景归属人是否仍存在")
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    try:
        resolved = await _resolve_ui_case(ctx, case_id)
    except ApiError as e:
        msg = "UI 用例不可用：" + e.message
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    if not resolved.get("executable"):
        msg = "UI 用例不可执行：" + str(resolved.get("reason") or "无法确定执行形态")
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    settings = get_settings()
    input_vars = dict(ctx.vars)
    # base_url 与命令里的 ${base_url} 必须同源（R105/D3）：命令由 run_ui 按本层变量渲染，
    # 驱动器的相对 open 前缀却吃 base_url 参数——两个来源会在「场景临时换了运行环境」时
    # 劈叉成「命令拼出来是 A 站、前缀指 B 站」。运行期变量层（ctx.vars）优先，
    # 用例自己环境里解析出的 base_url 兜底（与 resolve 的可执行判定口径兼容）。
    base_url = ctx.vars.get("base_url") or resolved.get("base_url")
    # 浏览器与取证开关取 resolve 出参的最终值（G04 §L15）：解析规则住在用例侧模块的
    # 单一 helper 里，本处理器只是传送带的另一头——这里再读一遍全局 settings 就会
    # 出现「调试入口按用例换浏览器、场景入口永远跟随全局」的分裂行为。
    # ctx.vars 优先口径只适用于 base_url（运行期换环境），不适用浏览器/取证开关：
    # 那是用例资产，不是运行期变量。
    t0 = time.perf_counter()
    result = await run_ui(
        list(resolved.get("commands") or []),
        elements=dict(resolved.get("elements") or {}),
        variables=input_vars,
        base_url=base_url,
        headless=settings.ui_headless,
        browser_channel=str(resolved.get("browser_channel") or ""),
        auto_capture=not bool(resolved.get("performance_mode") or False),
        timeout_ms=settings.ui_command_timeout_ms,
        should_cancel=lambda: is_cancelled(ctx.bus, ctx.run_id))
    elapsed_ms = int((time.perf_counter() - t0) * 1000)
    started = bool(result.ok)
    status, message = _ui_status(result, started=started)
    name = str(resolved.get("case_name") or node.get("name") or "UI 用例")

    # 制品：blob → StepOutcome.artifacts（runner 落盘），detail 只留摘要（无 blob）。
    # step_key 用**画布步骤 key**（report_get 的制品按 run 步骤对得上号），命令 id 留在
    # command 键里保 provenance；摘要形状（kind/step_key/bytes）与 T9 的 art_refs 同族。
    artifacts: list[dict] = []
    summaries: list[dict] = []
    for a in result.artifacts or []:
        blob = a.get("blob") or b""
        artifacts.append({"kind": str(a.get("kind") or "SCREENSHOT"), "blob": blob,
                          "step_key": key, "command": str(a.get("step_id") or ""),
                          "reason": a.get("reason")})
        summaries.append({"kind": str(a.get("kind") or "SCREENSHOT"), "step_key": key,
                          "command": str(a.get("step_id") or ""), "bytes": len(blob),
                          "reason": a.get("reason")})

    # response：UI 步没有 HTTP 响应，这里放的是**占位，不是假状态码**——
    # runner 的单步重跑（runner.py 的 detail.response 读取）靠这个键存在而不去
    # _fallback_response 找邻居步骤（邻居是 api 步，把它的响应冒充成 UI 步的更糟）。
    detail = _detail(ctx, key=key, request={"case_id": case_id, "case_name": name,
                                            "commands": len(result.commands or [])},
                     response={"status": None, "body": None},
                     assertions=[a for c in (result.commands or [])
                                 for a in (c.get("assertions") or [])],
                     error=result.error)
    detail["commands"] = result.commands or []
    detail["artifacts"] = summaries
    detail["case_id"] = case_id
    detail["case_name"] = name

    new_vars = {k: v for k, v in (result.vars or {}).items()
                if k not in input_vars or input_vars[k] != v}
    return StepOutcome(status, message, detail, vars=new_vars,
                       elapsed_ms=elapsed_ms, artifacts=artifacts)


# —— adb_case（1D T8）：执行经 adb_test 的引擎入口，不在这里另起执行体 ——————————————


async def _resolve_adb_case(ctx: ExecutionContext, case_id: str,
                            cfg: Mapping | None = None) -> dict:
    """经注册表取 ADB 用例的有效执行形态（与 _resolve_case/_resolve_ui_case 同族）。

    画布那一步的设备策略一并带下去：预检与执行必须用同一把尺（否则面板上选了台不
    存在的设备，预检说「可以跑」、执行时才红，那才是真吓人的第 7 步才报错）。
    """
    spec = REGISTRY.get("adb_case_resolve")
    if spec is None:
        raise ApiError("internal_error", "adb_case_resolve 未注册（服务尚未初始化完成）", 500)
    sctx = ctx_from_actor(ctx.actor, ctx.db)
    out = await spec.handler(spec.model.model_validate({
        "project_id": ctx.project_id, "case_id": case_id,
        "device_policy": _adb_device_policy(cfg)[0],
        "device_serial": _adb_device_policy(cfg)[1]}), sctx)
    return dict(out.model_dump())


def _adb_device_policy(cfg: Mapping | None) -> tuple[str | None, str | None]:
    """从节点 config 里取设备策略（PropsPanel 存的两个键，§11.4.12）。

    没配 = (None, None) = 不覆盖用例自己的 default_device。这里不校验取值：校验住在
    adb_test 的 `_step_device`（一把尺子），残缺会在 resolve 那道变成点名到原因的
    「这一步没有设备可跑」，而不是引擎里长出的第二套判断。
    """
    c = cfg if isinstance(cfg, Mapping) else {}
    policy = c.get("device_policy")
    serial = c.get("device_serial")
    return ((policy.strip() if isinstance(policy, str) and policy.strip() else None),
            (serial.strip() if isinstance(serial, str) and serial.strip() else None))


async def _adb_engine_run(ctx: ExecutionContext, case_id: str,
                          cfg: Mapping | None = None) -> dict:
    """经注册表跑一步 adb_case：真正执行在 adb_test 的 `adb_case_engine_run`，
    它进程内 await R102 那份唯一执行体（R145）。引擎不 import adb_test——与 ui_case
    走 `ui_case_resolve`/`ui_core.run_ui` 同一族间接层。

    engine_vars 带 ctx.vars 快照：设备策略在执行体里按 trigger=manual 分流（场景档
    可排队、debug 永不排队），取消由服务端把 cancel.<场景 run> 翻译成 cancel.<adb run>。
    """
    spec = REGISTRY.get("adb_case_engine_run")
    if spec is None:
        raise ApiError("internal_error", "adb_case_engine_run 未注册（服务尚未初始化完成）", 500)
    sctx = ctx_from_actor(ctx.actor, ctx.db)
    policy, serial = _adb_device_policy(cfg)
    out = await spec.handler(spec.model.model_validate({
        "project_id": ctx.project_id, "case_id": case_id,
        "engine_run_id": ctx.run_id, "engine_vars": dict(ctx.vars),
        "device_policy": policy, "device_serial": serial}), sctx)
    return dict(out.model_dump())


# run_record 终态词 → 步骤层词（_ui_status 同款两词表桥；adb 侧执行体已按
# cancelled > error > failed > passed 判好，这里只翻译不重判——两层各判一次迟早对不上）。
_ADB_RUN_STATUS = {"passed": "pass", "failed": "fail", "error": "error",
                   "cancelled": "cancelled"}


def _adb_step_status(outcome: dict, rows: list) -> tuple[str, str]:
    """引擎入口出参 → (步骤状态, message)。尺子与 _ui_status 同序（cancelled >
    error行 > fail > pass），只是判定在执行体做过一次，这里对逐行结论只取首因。"""
    status = _ADB_RUN_STATUS.get(str(outcome.get("status") or ""), "error")
    if status == "cancelled":
        return "cancelled", "运行已被取消"
    if status == "error":
        return "error", str(outcome.get("error") or "ADB 执行体异常")[:280]
    bad = next((r for r in rows if r.get("status") == "error"), None)
    if bad is not None:
        # run 判 pass/fail 但行里藏着 error 行：run_status 判定优先于行级——
        # 理论到不了（执行体两层同判），到了说明两层对不上，按最高事实层报
        return "error", ("命令 " + str(bad.get("id")) + " 未执行完成："
                         + str(bad.get("message") or "命令异常"))[:280]
    if status == "failed":
        bad = next((r for r in rows if r.get("status") == "fail"), None)
        if bad is not None:
            return "fail", ("命令 " + str(bad.get("id")) + " 判定未通过："
                            + str(bad.get("message") or "断言不成立"))[:280]
        return "fail", "断言未通过"
    return "pass", str(len(rows)) + " 条命令全部通过"


async def h_adb_case(node: Mapping, ctx: ExecutionContext, *, run_children,
                     in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """ADB 用例步骤（1D T8）：resolve 预检 → `adb_case_engine_run`（内部件，R102 同源）
    → 折成 StepOutcome。

    与 h_ui_case 同骨架（ref/身份/不可执行三道 error 防御同口径），差别在两处：
    - 执行不在本文件调执行核——adb 的「执行核入口」含设备锁/排队/租约，是 adb_test
      的领域知识，经 `adb_case_engine_run` 整段复用（R145：引擎里长出第二份设备策略
      等于给 R102 挖坑）；
    - vars 增量：执行体把入参变量打底带回（与 run_ui 同款语义），原样交回会把打底
      算成「这一步改的」——同样只交新值/变化值。
    制品：执行体已把 blob 落成 run_artifact（返回的是带 ref 的摘要），所以这里没有
    StepOutcome.artifacts 通道——blob 不经过引擎，detail 直接收摘要（含 ref，报告页
    按 ref 走 /artifacts 下载，与 UI 步的本地落盘殊途同归）。
    """
    key = _key_of(node)
    case_id = str(node.get("ref") or "")
    if not case_id:
        msg = "ADB 用例步骤没有引用具体用例：请在画布上选择一个 ADB 用例"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    if not (ctx.actor or {}).get("user_id"):
        # 与 api/ui 同一句话的理由：系统触发没有可用发起人，「没身份」与「没权限」
        # 是两回事，合并成一句会让定时任务全红时完全查不出原因。
        msg = ("缺少发起人身份：场景由系统触发时需要有归属人才能读取 ADB 用例与设备配置，"
               "请检查场景归属人是否仍存在")
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    try:
        resolved = await _resolve_adb_case(ctx, case_id, node.get("config"))
    except ApiError as e:
        # 腐坏引用（删除/回收/换项目）= error 且点名，绝不静默跳过（假绿比红危险）
        msg = "ADB 用例不可用：" + e.message
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    if not resolved.get("executable"):
        msg = "ADB 用例不可执行：" + str(resolved.get("reason") or "无法确定执行形态")
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    name = str(resolved.get("case_name") or node.get("name") or "ADB 用例")
    try:
        out = await _adb_engine_run(ctx, case_id, node.get("config"))
    except ApiError as e:
        msg = "ADB 步骤执行失败：" + e.message
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    rows = list(out.get("commands") or [])
    status, message = _adb_step_status(out, rows)
    input_vars = dict(ctx.vars)
    result_vars = {str(k): str(v) for k, v in (out.get("vars") or {}).items()}
    new_vars = {k: v for k, v in result_vars.items()
                if k not in input_vars or input_vars[k] != v}
    # 队列痕迹（D17 只显真实位次）：场景内设备被占是排队不是失败，位次进 detail 可见
    queued = list(out.get("queued") or [])
    # response 占位与 UI 步同理由（单步重跑不许去邻居步找响应冒充）
    detail = _detail(ctx, key=key, request={"case_id": case_id, "case_name": name,
                                            "commands": len(rows)},
                     response={"status": None, "body": None},
                     assertions=[a for c in rows for a in (c.get("assertions") or [])],
                     error=out.get("error"))
    detail["commands"] = rows
    detail["artifacts"] = list(out.get("artifacts") or [])
    detail["case_id"] = case_id
    detail["case_name"] = name
    detail["adb_run_id"] = out.get("run_id")
    detail["mode"] = out.get("mode")      # 降级看得见（T6 交接，同一把尺）
    detail["device"] = out.get("device")
    if queued:
        detail["device_queued"] = queued
    return StepOutcome(status, message, detail, vars=new_vars,
                       elapsed_ms=int(out.get("elapsed_ms") or 0))


# —— sleep：取消要落在长等待里（§8.2） ——————————————————


async def h_sleep(node: Mapping, ctx: ExecutionContext, *, run_children,
                  in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """按 SLEEP_SLICE_MS 切片睡眠，每片查一次取消旗标。

    一口气睡满 config.ms 的话，用户点「停止」要等到超时才生效，定时队列会被一个
    卡住的场景堵死。500ms 是「立刻生效」与「Redis 别被打爆」的折中。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    ms = cfg.get("ms")
    if not isinstance(ms, int) or isinstance(ms, bool) or ms < 0:
        msg = "等待步骤的 ms 必须是非负整数，收到 " + repr(ms)
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    left = int(ms)
    t0 = time.perf_counter()
    while True:
        if await is_cancelled(ctx.bus, ctx.run_id):
            spent = int((time.perf_counter() - t0) * 1000)
            msg = "等待被取消：计划 " + str(ms) + "ms，实际等待 " + str(spent) + "ms"
            return StepOutcome("cancelled", msg,
                               _detail(ctx, key=key, request={"ms": ms}, error=msg),
                               elapsed_ms=spent)
        if left <= 0:
            break
        piece = min(left, SLEEP_SLICE_MS)
        await asyncio.sleep(piece / 1000.0)
        left -= piece
    spent = int((time.perf_counter() - t0) * 1000)
    return StepOutcome("pass", "等待 " + str(ms) + "ms",
                       _detail(ctx, key=key, request={"ms": ms}), elapsed_ms=spent)


# —— 变量与断言类步骤：set_var / extract / assert / script ——————————————


async def h_set_var(node: Mapping, ctx: ExecutionContext, *, run_children,
                    in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """写死若干变量（画布上的「设变量」）。值一律 str，与 T6 的 vars 口径一致。"""
    key = _key_of(node)
    cfg = _cfg(node)
    raw = cfg.get("vars")
    if not isinstance(raw, Mapping) or not raw:
        msg = "设变量步骤至少要设一个变量：config.vars 需为非空对象"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    # 值可能是 dict/list（Agent 直接生成），json.dumps 保中文，脚本里再 json.loads 回来
    new = {str(k): _stringify(v) for k, v in raw.items()}
    return StepOutcome("pass", "设了 " + str(len(new)) + " 个变量：" + "、".join(sorted(new)),
                       _detail(ctx, key=key, request={"vars": new}), vars=new)


async def h_extract(node: Mapping, ctx: ExecutionContext, *, run_children,
                    in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """从上一步响应里提变量（§7.5）。取不到 = error 且点名是哪条规则、哪个表达式。

    `from` 三选一：缺省/`last_response` = 响应体走 JSONPath；`header` = expr 是响应头名
    （键已小写，与 assert 的 `header_exists` 同一口径）；`status` = 取 HTTP 状态码，expr 忽略。
    `cookie`/`url` **不做**：响应对象上没有（cookie 在 `ctx.cookies`），硬接要先定「请求 cookie
    还是 Set-Cookie」，那是语义分叉不是补分支（审计 B11 裁定，台账 §143.3）。

    刻意不做「取不到就当空串」的宽容：提取失败通常意味着上游接口换了字段，
    静默给空值会让后面每一步都拿着空 token 去跑，报错时报在第三步第四节。

    D356：取值本体搬到 `app/shared/extract.py`（接口用例的提取器与这里必须同一份口径；
    接口用例模块与 scenario 在 independence 契约两侧，唯一都能到达的层是 shared。
    ⚠ 这里刻意不写那个模块的包名：`test_engine_runner.py` 对本文件做的是**整文件子串**
    禁词扫描，注释里提到它也会红。那道门要拦的是 import，但我不动它——为了让一句注释
    通过而放宽一道门禁，下次就没人记得它原本还拦得住什么）。
    这里只保留「步骤形状」的判定：缺规则/没响应这两种配置错在本步说清楚，
    取值失败则按共享实现的证据行原样交出去。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    rules = cfg.get("rules")
    if not isinstance(rules, list) or not rules:
        msg = "提取步骤至少要有一条规则：config.rules 需为含 var 与 expr 的数组"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    resp = ctx.last_response
    if resp is None:
        msg = "前面还没有任何响应：提取步骤必须排在某个接口步骤之后"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    out = extract_response(rules, resp)
    if not out.ok:
        row = out.rows[out.stopped_at or 0]
        msg = str(row.get("error") or "提取失败")
        return StepOutcome("error", msg, _detail(ctx, key=key, assertions=out.rows, error=msg))
    return StepOutcome("pass", "提取到 " + str(len(out.vars)) + " 个变量："
                       + "、".join(sorted(out.vars)),
                       _detail(ctx, key=key, assertions=out.rows), vars=dict(out.vars))


async def h_assert(node: Mapping, ctx: ExecutionContext, *, run_children,
                   in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """对**上一步响应**补断言（§7.5）。断言引擎与 1A 调试共用同一份，不分叉。"""
    key = _key_of(node)
    cfg = _cfg(node)
    items = cfg.get("assertions")
    if not isinstance(items, list) or not items:
        msg = "断言步骤至少要有一条断言：config.assertions 需为数组"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    resp = ctx.last_response
    if resp is None:
        msg = "前面还没有任何响应：断言步骤必须排在某个接口步骤之后"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    view = ResponseView(status=int(resp.get("status") or 0),
                        headers=dict(resp.get("headers") or {}),
                        body_text=resp.get("body"),
                        elapsed_ms=int(resp.get("elapsed_ms") or 0))
    rows = evaluate(items, view, variables=ctx.vars)
    detail = _detail(ctx, key=key, response={"status": view.status, "headers": view.headers,
                                             "body": view.body_text,
                                             "elapsed_ms": view.elapsed_ms}, assertions=rows)
    if all(r.get("passed") for r in rows):
        return StepOutcome("pass", _describe_assertions(rows), detail)
    return StepOutcome("fail", _describe_assertions(rows), detail)


# 沙箱把断言失败也归一成 ok=False + "AssertionError: ..."。断言不成立是业务结论（fail），
# 脚本崩了才是执行异常（error），两者在报告页是两种红，只能靠这个前缀在这一处分开。
_ASSERT_PREFIX = "AssertionError: "


async def h_script(node: Mapping, ctx: ExecutionContext, *, run_children,
                   in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """脚本步骤（§8.5）：沙箱执行，vars 增量回写，log() 进 detail.logs。

    D351：正文可二选一——`config.script_id`（公共脚本引用，经 REGISTRY 的
    public_script_resolve 取回）或 `config.code`（内联）；`script_id` 优先，两者都缺才报
    「缺正文」。取回的 code 走**同一个** `run_script`，不另开沙箱。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    code, ref_err = await _script_code(ctx, cfg)
    if ref_err is not None:
        return StepOutcome("error", ref_err, _detail(ctx, key=key, error=ref_err, script=cfg.get("code")))
    if not (isinstance(code, str) and code.strip()):
        msg = ("脚本步骤缺少正文：填 config.script_id（选一条公共脚本）或 config.code（内联脚本）")
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    res = run_script(code, ctx_vars=ctx.vars, last_response=ctx.last_response)
    for line in res.logs:
        ctx.log(key, line)
    if not res.ok:
        err = str(res.error)
        # 脚本失败时沙箱回的 vars 是干净的入参快照，所以这里**不**交回任何变量
        if err.startswith(_ASSERT_PREFIX):
            return StepOutcome("fail", "断言不成立：" + err[len(_ASSERT_PREFIX):],
                               _detail(ctx, key=key, error=err, script=code))
        return StepOutcome("error", "脚本执行失败：" + err,
                           _detail(ctx, key=key, error=err, script=code))
    new = {str(k): _stringify(v) for k, v in (res.vars or {}).items()}
    msg = "脚本执行通过" + ("（日志 " + str(len(res.logs)) + " 行）" if res.logs else "")
    if res.truncated:
        msg += "；日志超上限已截断（§8.5）"
    return StepOutcome("pass", msg, _detail(ctx, key=key, script=code), vars=new)


# —— 控制信号：break / continue ——————————————————————————


async def h_break(node: Mapping, ctx: ExecutionContext, *, run_children,
                  in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """break：只交出控制信号，本身不做任何事（真正消化它的是 loop / foreach）。"""
    return _control_outcome(node, "break", in_loop)


async def h_continue(node: Mapping, ctx: ExecutionContext, *, run_children,
                     in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    return _control_outcome(node, "continue", in_loop)


def _control_outcome(node: Mapping, signal: str, in_loop: bool) -> StepOutcome:
    word = "break（跳出循环）" if signal == "break" else "continue（进入下一轮）"
    # 控制信号本身不产生请求/响应，detail 里没有 ctx 可取的日志，故不走 _detail
    detail: dict[str, Any] = {"request": None, "response": None, "assertions": [], "logs": []}
    if not in_loop:
        # 保存期 T4 已拦一遍，这里是第二道：step_graph 也可能来自 Agent 生成或直接改库
        msg = word + " 出现在循环之外：只有 loop / foreach 的子树里才能用它"
        return StepOutcome("error", msg, {**detail, "error": msg})
    return StepOutcome("pass", word, detail, control=signal)



# —— 容器：if / loop / foreach / group ——————————————————


def _worst(outcomes: list[StepOutcome]) -> str:
    """容器状态：**容器自己没坏**的前提下，子步骤要么过、要么就是没过。

    子步骤的 error 到这里归并成 fail 是有意的：容器这一层的 error 只表示「容器自己
    跑不下去」（条件写坏、config 缺失），子步骤各自的 fail/error 原样留在自己的行里，
    报告页看细节、看汇总，两层各说各的话。把 error 直接冒上来会让「第 3 步网络不通」
    与「整个循环结构不对」在列表里长成一个样。

    D325：误报既不过也没被追究，所以自成一层（回落 pass 会把「已知问题」演成全绿，
    归并成 fail 等于让规则库白配——run 层的 `_top_status` 随后就把它当真实故障）。
    """
    if any(o.status == "cancelled" for o in outcomes):
        return "cancelled"
    if any(o.status not in STEP_NOT_FAILING for o in outcomes):
        return "fail"
    if any(o.status == FAKE_ERROR_STATUS for o in outcomes):
        return FAKE_ERROR_STATUS
    return "pass"


def _named_failure(outcomes: list[StepOutcome]) -> str:
    bad = next((o for o in outcomes if o.status not in STEP_NOT_FAILING), None)
    if bad is None:
        return ""
    return "第 " + str(outcomes.index(bad) + 1) + " 个子步骤 " + str(bad.key or "?") + \
        " 未通过（" + bad.status + "）：" + str(bad.message or "")[:180]


def _branches_of(cfg: Mapping) -> list:
    br = cfg.get("branches")
    return [b for b in br] if isinstance(br, list) else []


def _is_else(cond: Any) -> bool:
    """画布上的「否则」存成 cond="else"（T4 的 empty_cond 校验同一口径）。"""
    return not (isinstance(cond, str) and cond.strip()) or cond.strip().lower() in ("else", "否则")


def _child_nodes(parent: Mapping) -> list:
    ch = parent.get("children")
    return [c for c in ch if isinstance(c, Mapping)] if isinstance(ch, list) else []


def _skip_child(child: Mapping, reason: str) -> StepOutcome:
    return StepOutcome("skip", reason, None, key=str(child.get("key") or "?"),
                       kind=str(child.get("kind") or ""))


async def h_if(node: Mapping, ctx: ExecutionContext, *, run_children,
               in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """if：按顺序求值分支，**命中第一个就停**；未命中分支的子节点标 skip 进结果。

    未命中也要出现在结果里是产品要求：报告页看不出「有条路没走」，就等于把分支执行
    伪装成直线执行。条件写坏按假处理（走 else）并把原因留在对应 skip 的 message 里，
    一个手滑的表达式不该毁掉已经跑完的二十步。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    if _is_true(cfg.get("parallel_branches")):
        msg = "if 分支并发执行（config.parallel_branches）为二期能力（§7.4），一期不执行"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    branches = _branches_of(cfg)
    if not branches:
        msg = "if 步骤没有分支：config.branches 需为至少一个 {cond, children}"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    taken: int | None = None
    notes: dict[int, str] = {}
    for i, br in enumerate(branches):
        if not isinstance(br, Mapping):
            msg = "if 的第 " + str(i + 1) + " 个分支必须是对象，收到 " + repr(br)[:60]
            return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
        cond = br.get("cond")
        if _is_else(cond):
            taken = i
            break
        res = evaluate_condition(str(cond), ctx_vars=ctx.vars, last_response=ctx.last_response)
        if not res.ok:
            notes[i] = "分支条件求值失败，按不成立处理：" + str(res.error)[:200]
            continue
        if res.true_:
            taken = i
            break
    children: list[StepOutcome] = []
    control: str | None = None
    stopped = False
    for i, br in enumerate(branches):
        kids = _child_nodes(br) if isinstance(br, Mapping) else []
        if i == taken:
            sub = await run_children(kids, key, in_loop=in_loop)
            children.extend(sub.outcomes)
            control, stopped = sub.control, sub.stopped
        else:
            why = notes.get(i) or ("分支未命中" if taken is not None else "所有分支条件都不成立")
            children.extend(_skip_child(c, why) for c in kids)
    status = "cancelled" if any(o.status == "cancelled" for o in children) else \
        (_worst(children) if taken is not None else "pass")
    if taken is None:
        msg = "所有分支条件都不成立，未执行任何子步骤" + \
              ("（" + next(iter(notes.values())) + "）" if notes else "")
    else:
        branch_children = _child_nodes(branches[taken])
        msg = "走第 " + str(taken + 1) + " 个分支"
        if branch_children:
            msg += "，执行 " + str(len(branch_children)) + " 步"
        else:
            msg += "（该分支没有子步骤）"
        if notes:
            # 痕迹要留在**步骤**的 message 上，不能只留在 skip 行里：报告列表默认折叠子节点，
            # 用户先看到的是这一行。notes 的键是出错那个分支的下标，不是命中分支的下标，
            # 所以判「有没有」而不是「命中分支是不是它」——后者几乎永远不成立。
            msg += "；" + next(iter(notes.values()))
        bad = _named_failure([o for o in children if o.status not in ("skip",)])
        if bad and status != "pass":
            msg += "；" + bad
    return StepOutcome(status, msg, _detail(ctx, key=key), children=children,
                       control=control if stopped else None)


def _is_true(x: Any) -> bool:
    return x is True or (isinstance(x, str) and x.strip().lower() in ("1", "true", "yes"))


async def h_group(node: Mapping, ctx: ExecutionContext, *, run_children,
                  in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """group：一期只是串行容器（§7.4 明写并发是二期）。"""
    key = _key_of(node)
    cfg = _cfg(node)
    if _is_true(cfg.get("parallel")):
        # 静默按串行跑 = 用户以为并发了。宁可红着，也不给一个假的绿
        msg = "group 并发执行（config.parallel）为二期能力（§7.4），一期只作串行容器"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    kids = _child_nodes(node)
    sub = await run_children(kids, key, in_loop=in_loop)
    bad = _named_failure(sub.outcomes)
    status = _worst(sub.outcomes)
    msg = "分组内 " + str(len(kids)) + " 步串行执行"
    if bad and status != "pass":
        msg += "；" + bad
    return StepOutcome(status, msg, _detail(ctx, key=key), children=sub.outcomes,
                       control=sub.control if sub.stopped else None)


async def h_transaction(node: Mapping, ctx: ExecutionContext, *, run_children,
                        in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """transaction（事务控制器，MeterSphere TransactionController 对齐）：串行容器 + 报告聚合。

    与 group 同款串行执行子步骤，区别在报告语义：事务要聚合「这一段整体耗时」与
    「子步骤成功率」——报告页一眼看出「下单这一段共花了多久、有几步没通过」。
    时长只算真实执行的部分（time.monotonic 包住 run_children）；成功率用子步骤里
    「非未通过」（pass/skip/fake_error 计入分母）÷ 全部子步骤。**不编造**：没有子步骤
    时分母为 0，成功率写 None（报告页画「—」而不是「0%」），耗时照实算（≈0）。
    """
    key = _key_of(node)
    kids = _child_nodes(node)
    started = time.monotonic()
    sub = await run_children(kids, key, in_loop=in_loop)
    elapsed_ms = int((time.monotonic() - started) * 1000)
    status = _worst(sub.outcomes)
    bad = _named_failure(sub.outcomes)
    # 成功率：分母 = 全部子步骤；分子 = 其中「未失败」的（pass/skip/fake_error）。
    # 分母 0（没有子步骤）→ success_rate = None，让报告页画「—」，绝不写 0%。
    total = len(sub.outcomes)
    ok = sum(1 for o in sub.outcomes if o.status in STEP_NOT_FAILING)
    success_rate: float | None = (ok / total) if total else None
    msg = "事务内 " + str(len(kids)) + " 步串行执行"
    if bad and status != "pass":
        msg += "；" + bad
    extra = {"aggregate": {"total": total, "passed": ok, "elapsed_ms": elapsed_ms,
                          "success_rate": success_rate}}
    return StepOutcome(status, msg,
                       _detail(ctx, key=key, extra=extra), children=sub.outcomes,
                       elapsed_ms=elapsed_ms, control=sub.control if sub.stopped else None)


async def h_customize(node: Mapping, ctx: ExecutionContext, *, run_children,
                       in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """customize（自定义请求，MeterSphere ApiCustomize 对齐）：一段「请求装配」容器。

    MS 的自定义请求 = 在场景里就地拼一个不落资产的一次性请求（HTTP/SQL/TCP/DUBBO）。
    本仓一期落成：config.request 是一段与 http_direct 同形的请求描述，走同一份
    `_build_request` → `_send` 出口；同时它还是容器——config.request 之后可以串子步骤
    （children），子步骤用真 runner 递归，与 group 同口径聚合。缺 request.url 就报缺
    （不静默发空请求）；子步骤的失败经 _worst 归并进本步状态，不吞。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    req_cfg = cfg.get("request")
    req_cfg = req_cfg if isinstance(req_cfg, Mapping) else {}
    if not req_cfg.get("url"):
        msg = "自定义请求缺少 config.request.url：请在步骤配置里填写完整地址"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    req = _apply_headers(_build_request(req_cfg, ctx), ctx)
    bad = _apply_domain(req, ctx)
    if bad:
        return StepOutcome("error", bad, _detail(ctx, key=key, request=req, error=bad))
    sent = await _send(ctx, key, req)
    # 容器语义：请求发完还要跑 children（若有）；子步骤结论用真 runner 递归。
    kids = _child_nodes(node)
    if not kids:
        return sent
    sub = await run_children(kids, key, in_loop=in_loop)
    status = _worst([sent, *sub.outcomes])
    cbad = _named_failure(sub.outcomes)
    msg = str(sent.message or "") + "；自定义请求后续 " + str(len(kids)) + " 步子步骤执行"
    if cbad and status != "pass":
        msg += "；" + cbad
    return StepOutcome(status, msg,
                       _detail(ctx, key=key, request=req, extra={"children_summary": len(kids)}),
                       children=[sent, *sub.outcomes],
                       control=sub.control if sub.stopped else None)


async def _h_jdbc(node: Mapping, ctx: ExecutionContext, *, kind: str, run_children,
                  in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """jdbc_pre / jdbc_post（MeterSphere JDBCProcessor 对齐）：环境数据源上跑一条 SQL，
    把结果列回写进场景变量（result_variable / variable_names）。

    与 sql_request 共用「取环境数据源 → execute_sql → 判定」这套执行核；差别只在语义：
    JDBC 处理器是「前置/后置」定位——跑完把指定列塞进变量给后续步骤用。失败一律判
    error（配置坏 / SQL 坏 / 连不上），不吞成 pass；成功把 result_variable（单值，取首行
    首列）或 variable_names（逗号分隔的列名，逐列取首行）写进 ctx.vars。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    label = "前置" if kind == "jdbc_pre" else "后置"
    data_source = cfg.get("data_source")
    if not isinstance(data_source, str) or not data_source.strip():
        msg = "JDBC " + label + "步骤缺少数据源：请在步骤配置里选择环境中的数据库"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    sql_raw = cfg.get("sql")
    if not isinstance(sql_raw, str) or not sql_raw.strip():
        msg = "JDBC " + label + "步骤缺少 SQL 语句"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    db = next((d for d in ctx.databases if str(d.get("id")) == data_source), None)
    if db is None:
        msg = ("环境未配置数据源「" + data_source + "」：请先在环境面板「数据库配置」中添加")
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    max_rows, bad = _int_cfg(cfg, "max_rows", 1000, maximum=100000)
    if bad:
        return StepOutcome("error", bad, _detail(ctx, key=key, error=bad))
    timeout_ms, bad = _int_cfg(cfg, "timeout_ms", 10000, maximum=600000)
    if bad:
        return StepOutcome("error", bad, _detail(ctx, key=key, error=bad))
    params_raw = cfg.get("params")
    if params_raw is None:
        params_raw = {}
    if not isinstance(params_raw, Mapping):
        msg = "config.params 必须是对象（命名参数 :name），收到 " + type(params_raw).__name__
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    try:
        sql = ctx.render(sql_raw)
        params = ctx.render(dict(params_raw))
    except MissingVar as e:
        msg = "缺少变量：${" + e.name + "}"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    assert max_rows is not None and timeout_ms is not None
    ct = db.get("connect_timeout_ms")
    connect_timeout_ms = ct if isinstance(ct, int) and not isinstance(ct, bool) and ct > 0 else timeout_ms
    try:
        outcome = await execute_sql(db, sql, params, max_rows=max_rows, timeout_ms=timeout_ms,
                                    connect_timeout_ms=connect_timeout_ms, commit=True)
    except SqlExecError as e:
        msg = "JDBC " + label + "执行失败：" + str(e)
        return StepOutcome("error", msg, _detail(ctx, key=key,
                            request={"data_source": data_source, "sql": sql}, error=msg))
    # 回写变量：result_variable（单值 = 首行首列）或 variable_names（逗号分隔列名）。
    new_vars: dict[str, str] = {}
    rows = outcome.rows
    first = rows[0] if rows else {}
    rv = cfg.get("result_variable")
    if isinstance(rv, str) and rv.strip() and outcome.columns:
        col = outcome.columns[0]
        new_vars[rv.strip()] = _stringify(first.get(col))
    vn = cfg.get("variable_names")
    if isinstance(vn, str) and vn.strip():
        for name in (s.strip() for s in vn.split(",")):
            if name and name in first:
                new_vars[name] = _stringify(first.get(name))
    msg = "JDBC " + label + " 执行成功（" + str(outcome.rowcount) + " 行）"
    return StepOutcome("pass", msg,
                       _detail(ctx, key=key,
                               request={"data_source": data_source, "sql": sql, "params": params},
                               extra={"rowcount": outcome.rowcount, "columns": outcome.columns}),
                       vars=new_vars)


async def h_jdbc_pre(node: Mapping, ctx: ExecutionContext, *, run_children,
                     in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    return await _h_jdbc(node, ctx, kind="jdbc_pre", run_children=run_children,
                         in_loop=in_loop, run_lists=run_lists)


async def h_jdbc_post(node: Mapping, ctx: ExecutionContext, *, run_children,
                      in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    return await _h_jdbc(node, ctx, kind="jdbc_post", run_children=run_children,
                         in_loop=in_loop, run_lists=run_lists)


async def _h_jsr223(node: Mapping, ctx: ExecutionContext, *, kind: str, run_children,
                    in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """jsr223_pre / jsr223_post（MeterSphere Jsr223ProcessorContent 对齐）：脚本处理器。

    MS 的 JSR223 处理器 = 在场景某处挂一段脚本（Groovy/JS…）做前/后置加工。本仓一期
    复用既有 `run_script` 沙箱（与 script 步骤同一实现）：跑完把 vars 增量回写，日志进
    detail.logs。缺正文报 error（不静默跑空）；脚本失败按 h_script 同口径折成 fail/error。
    与 script 步骤的唯一差别是语义定位（前/后置处理器）与 detail 里的 phase 标。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    label = "前置" if kind == "jsr223_pre" else "后置"
    code, ref_err = await _script_code(ctx, cfg)
    if ref_err is not None:
        return StepOutcome("error", ref_err,
                           _detail(ctx, key=key, error=ref_err, script=cfg.get("code")))
    if not (isinstance(code, str) and code.strip()):
        msg = "JSR223 " + label + "处理器缺少正文：填 config.script_id 或 config.code"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    res = run_script(code, ctx_vars=ctx.vars, last_response=ctx.last_response)
    for line in res.logs:
        ctx.log(key, line)
    if not res.ok:
        err = str(res.error)
        if err.startswith(_ASSERT_PREFIX):
            return StepOutcome("fail", "断言不成立：" + err[len(_ASSERT_PREFIX):],
                               _detail(ctx, key=key, error=err, script=code))
        return StepOutcome("error", "JSR223 " + label + "脚本执行失败：" + err,
                           _detail(ctx, key=key, error=err, script=code))
    new = {str(k): _stringify(v) for k, v in (res.vars or {}).items()}
    msg = "JSR223 " + label + "脚本执行通过"
    return StepOutcome("pass", msg, _detail(ctx, key=key, script=code), vars=new)


async def h_jsr223_pre(node: Mapping, ctx: ExecutionContext, *, run_children,
                       in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    return await _h_jsr223(node, ctx, kind="jsr223_pre", run_children=run_children,
                           in_loop=in_loop, run_lists=run_lists)


async def h_jsr223_post(node: Mapping, ctx: ExecutionContext, *, run_children,
                        in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    return await _h_jsr223(node, ctx, kind="jsr223_post", run_children=run_children,
                          in_loop=in_loop, run_lists=run_lists)


async def h_loop(node: Mapping, ctx: ExecutionContext, *, run_children,
                 in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """loop：count 跑满 max_iter；while **先判条件再跑**，max_iter 是死循环硬上限。

    子树里的 break/continue 在这里消化：break 立刻结束整个循环，continue 立刻结束本轮。
    控制信号从 run_children 的返回值里拿（它能藏在 if/group 的任意深度），容器自己不去
    递归扫子树 —— 加一层容器就漏一次的坑就是这么埋下的。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    kids = _child_nodes(node)
    mode = str(cfg.get("mode") or "count")
    if mode not in ("count", "while"):
        msg = "loop 的 mode 只支持 count / while，收到 " + repr(cfg.get("mode"))
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    mx = cfg.get("max_iter")
    if not isinstance(mx, int) or isinstance(mx, bool) or mx <= 0:
        msg = "loop 必须有正整数 config.max_iter（防死循环的硬上限），收到 " + repr(mx)
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    cond = cfg.get("cond")
    if mode == "while" and not (isinstance(cond, str) and cond.strip()):
        msg = "loop 的 while 模式必须填 config.cond"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))

    outcomes: list[StepOutcome] = []
    iterations = 0
    control: str | None = None
    stopped = False
    note = ""
    for _round in range(mx):
        if mode == "while":
            res = evaluate_condition(str(cond), ctx_vars=ctx.vars, last_response=ctx.last_response)
            if not res.ok:
                # 条件本身求值失败：静默当假收工会把错误藏成「循环成功跑了 0 轮」
                msg = "循环条件求值失败：" + str(res.error)[:200]
                return StepOutcome("error", msg, _detail(ctx, key=key, error=msg),
                                   children=outcomes, iterations=iterations)
            if not res.true_:
                note = "条件不再成立，正常退出"
                break
        iterations += 1
        sub = await run_children(kids, key, in_loop=True)
        outcomes.extend(sub.outcomes)
        if sub.stopped:
            if sub.control == "break":
                control, stopped = None, False  # break 被循环消化掉了，不再向外层传
                note = "第 " + str(iterations) + " 轮遇到 break，提前结束循环"
                break
            if sub.control == "continue":
                control, stopped = None, False  # 同上：continue 只到本层循环为止
                continue
            control, stopped = sub.control, True  # cancel / fail_fast：循环管不了，交出去
            break
    else:
        if mode == "while":
            # for…else 落到这里 = 一轮都没 break ⇒ 上面 :991 的 `if not res.true_` 从未命中，
            # cond 在这 mx 轮里**每轮都成立**。旧文案「仍未等到条件成立」说的正好是反面，
            # 照它去查「条件为什么不成立」会南辕北辙——要查的是「为什么一直没停下来」。
            note = "已到 max_iter=" + str(mx) + " 上限：条件始终成立，循环被上限截停"
    status = _worst(outcomes)
    head = "循环执行 " + str(iterations) + " 轮"
    msg = head + ("；" + note if note else "")
    bad = _named_failure(outcomes)
    if bad and status != "pass":
        msg += "；" + bad
    return StepOutcome(status, msg, _detail(ctx, key=key), children=outcomes,
                       control=control if stopped else None, iterations=iterations)


def _resolve_list(cfg: Mapping, ctx: ExecutionContext, run_lists: Mapping | None) -> tuple[list | None, str | None]:
    """foreach 的数据源：先取 run_lists（真 list/dict），再回落 vars 里的 JSON 串。

    两条路都要：数据集行展开由 runner 直接喂真 list（§8.6），而 Agent 或脚本写的
    列表变量只能走 vars。两边都支持，用户不必猜「我该 JSON 化还是不该」。
    """
    name = str(cfg.get("list_var") or "")
    if not name:
        return None, "foreach 必须填 config.list_var（要遍历哪个变量）"
    if run_lists and name in run_lists:
        raw = run_lists[name]
    elif name in ctx.vars:
        raw = ctx.vars[name]
        try:
            raw = json.loads(raw)
        except (ValueError, TypeError):
            return None, ("foreach 的列表变量 " + name + " 不是 JSON 数组，收到 "
                          + repr(ctx.vars[name])[:80])
    else:
        return None, "foreach 找不到列表变量 " + name + "：请先在上游提取或设值"
    if not isinstance(raw, list):
        # 含 dict 情形：不替它发明「按值遍历还是按键遍历」的语义。猜错的 foreach
        # 会安静地少跑几行，比一句「必须是数组」难查一个数量级。
        return None, ("foreach 的列表变量 " + name + " 必须是数组，收到 " + type(raw).__name__
                      + "：字典请先在上游转成数组（script 步骤里 list(d.values())）")
    return raw, None



async def h_foreach(node: Mapping, ctx: ExecutionContext, *, run_children,
                    in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """foreach：逐行把 item_var 写进 ctx.vars 再跑子树（§7.4 + §8.6 的数据驱动入口）。

    这是容器**唯一**直接写 ctx.vars 的地方，也是本模块「handler 不写变量表」那条规矩
    的例外：子节点在 run_children 里就要看到本行的值，等返回值合并就晚了。
    """
    key = _key_of(node)
    cfg = _cfg(node)
    item_var = str(cfg.get("item_var") or "")
    if not item_var:
        msg = "foreach 必须填 config.item_var（每行的值写进哪个变量）"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    rows, err = _resolve_list(cfg, ctx, run_lists)
    if err:
        return StepOutcome("error", err, _detail(ctx, key=key, error=err))
    assert rows is not None
    # D391：本 foreach 显式绑定的 COUNTER（config.counters，列表）。每个 counter 只绑一个循环、
    # 绑哪层哪层推进（嵌套各推各的、不共享游标⇒防双推假绿）。未绑/空＝原样不动，既有场景零变化。
    ctr_names = [str(c) for c in (cfg.get("counters") or [])]
    outcomes: list[StepOutcome] = []
    iterations = 0
    kids = _child_nodes(node)
    # 两行契约之①（进入本实例 reset）：把绑到本层的 counter 活值（普通键 ctx.vars[名]）归 start。
    # start 从预留键 __ctr_<名>（4 格配置串）解出；未 seed（预留键不在）的跳过。嵌套被父每轮
    # 重入＝重进本函数＝每实例归 start（线程内/按 run 那格，非全局跨 run）。
    for _name in ctr_names:
        _pack = ctx.vars.get(CTR_PREFIX + _name)
        if _pack is None:
            continue
        ctx.vars[_name] = str(unpack_ctr(_pack).start)
    for row in rows:
        ctx.vars[item_var] = _stringify(row)  # 作用域预置：本轮子树必须看得见它
        iterations += 1
        sub = await run_children(kids, key, in_loop=True)
        outcomes.extend(sub.outcomes)
        # 两行契约之②（循环内每行推进一次）：对本层绑定的 counter 读活值（普通键）＋配置
        # （预留键 __ctr_<名>）推进一格、写回普通键。放在 body 之后＝「本轮子树看到推进前的值」
        # （嵌套机 §drive_flat_ctx 时序一致）；每个**已开始**的行都推进一次——continue 行也算
        # 推进（它消耗了一次迭代），终止行（break/cancel/fail_fast）多推一次无害（值随 run 消亡、
        # 之后不再读）。未 seed（无预留键）的跳过。
        for _name in ctr_names:
            _pack = ctx.vars.get(CTR_PREFIX + _name)
            if _pack is None:
                continue
            _cell = unpack_ctr(_pack)
            ctx.vars[_name] = str(ctr_next(int(ctx.vars[_name]), _cell.end, _cell.increment))
        if sub.stopped and sub.control == "break":
            break
        if sub.stopped and sub.control == "continue":
            continue
        if sub.stopped:
            # cancel / fail_fast：循环管不了，原样交出去（内层循环的 break/continue
            # 在上面已经消化掉，不会走到这里）
            return StepOutcome(_worst(outcomes), "foreach 提前中断",
                               _detail(ctx, key=key), children=outcomes,
                               control=sub.control, iterations=iterations)
    msg = "遍历 " + str(iterations) + " 行" + ("" if rows else "（列表为空，未执行任何子步骤）")
    bad = _named_failure(outcomes)
    status = _worst(outcomes)
    if bad and status != "pass":
        msg += "；" + bad
    return StepOutcome(status, msg, _detail(ctx, key=key), children=outcomes, iterations=iterations)


# —— 子场景（D338）————————————————————————————————


async def _resolve_sub_scenario(ctx: ExecutionContext, scenario_id: str) -> dict:
    """经注册表取子场景的可执行形态（与 `_resolve_case` 同族：引擎不 import 领域模块）。

    同一份 `scenario_resolve` 与界面详情共用的读取路径，所以「画布上引用的那个场景」与
    「实际跑掉的那个场景」在可见性口径上不可能分叉。
    """
    spec = REGISTRY.get("scenario_resolve")
    if spec is None:
        raise ApiError("internal_error", "scenario_resolve 未注册（服务尚未初始化完成）", 500)
    sctx = ctx_from_actor(ctx.actor, ctx.db)
    out = await spec.handler(spec.model.model_validate({"project_id": ctx.project_id,
                                                        "scenario_id": scenario_id}), sctx)
    return dict(out.model_dump())


def _assert_key(a: Mapping) -> str:
    """公共断言行的去重键：同一份配置在父子场景各写一遍时不该把同一判定跑两次。"""
    return json.dumps(a, sort_keys=True, ensure_ascii=False, default=str)


async def h_scenario(node: Mapping, ctx: ExecutionContext, *, run_children,
                     in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """scenario：把被引用场景的图当作本步骤的子树跑（D338，对齐 MeterSphere 的子场景）。

    与 group 的差别只有三件，其余语义刻意复用容器那套（取消、fail_fast、optional、
    break/continue 全部由同一个 run_children 负责）：

    ① 步骤 key 加 `父key.` 前缀（`prefix_graph_keys`）：一次 run 只有一个 run_id，而
       `run_step_result` 的唯一键是 (run_id, step_key, row_no) 且写入是 upsert——同一个
       子场景被调两次（两个引用步骤，或它本身在 loop 里）时不加前缀会自覆盖明细并虚增
       attempts。前缀让「哪个步骤调的子场景、第几趟」在报告里可读且互不覆盖。
    ② 变量作用域：子场景的 variables 覆盖父层同名键，父变量对子可见；子场景内部
       extract/set_var/script/foreach 写出的变量**不回灌**父层（下面是刻意与 MeterSphere
       的分歧：它把子场景变量整包拷回调用方，于是子场景里一个临时 token 会改写父场景的
       同名变量——「谁改了它」在几十步的编排里查不动）。last_response 同样回到调用前的
       那一份：子场景最后一步的响应不是「这一步的响应」。
    ③ 深度闸在这里，不在 dispatch：本函数是进入子图的唯一一道门（dispatch 对所有 kind
       成立，塞 scenario 专属判定会让那道门变成第二套 kind 词表）。保存期的
       `check_scenario_refs` 看不见并发保存（A→B 存好后 B→A 也存得下，各自保存时无环），
       自引用更是自己一张图永远合法——所以执行期必须自己数层。撞闸判 error 而不是让
       递归把协程栈打爆。

    三件**一次 run 的范围**，子场景改不了（有意的限制，画布提示里要告诉用户）：
    环境（env_id：域名/HTTP 配置/前后置脚本开跑时解析一次）、运行时限（max_runtime_ms
    是整场 run 的 deadline，子场景擅自缩短会掐死父场景后续步骤）、取消信号。
    共享的部分同理：数据集展开预算 `add_expansion` 是同一个 500 额度（保存期
    scenario_ref_expansion 的执行期对应物），公共断言取「父 ∪ 子」——两边都是质量门，
    少算一边就是承诺没兑现。
    """
    key = _key_of(node)
    sub_id = str(node.get("ref") or "")
    if not sub_id:
        msg = "子场景步骤没有引用具体场景：请在画布上选择一个场景"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    if not (ctx.actor or {}).get("user_id"):
        msg = ("缺少发起人身份：读取子场景需要发起人权限，请检查场景归属人是否仍存在"
               "（与「有身份但无权限」是两回事，后者报在 scenario_resolve 的 403 上）")
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    # 与保存期 check_scenario_refs 的 scenario_ref_depth 用**同一把尺**：那里的 layer 是
    # 「正在扫的这张图处在第几层」（本场景 = 第 1 层），被引用的子场景落在 child_depth + 2。
    # 写成 `child_depth >= MAX_SUB_SCENARIO_DEPTH` 会多放一层（A→B→C→D 保存期拦、执行期放），
    # 那道保存期门就成了摆设——两头都数一遍层数，就是为了任何一头改口径时行为对不齐能红。
    if ctx.child_depth + 2 > MAX_SUB_SCENARIO_DEPTH:
        msg = ("子场景嵌套即将到第 " + str(ctx.child_depth + 2) + " 层（上限 "
               + str(MAX_SUB_SCENARIO_DEPTH) + " 层）：这一步引用的场景要么真的太深，"
               "要么与上层场景互相引用（并发保存可以绕过保存期的环检测）。"
               "请把公共步骤抽成 group 或另建一个被双方引用的场景")
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    try:
        resolved = await _resolve_sub_scenario(ctx, sub_id)
    except ApiError as e:
        # 抛穿会毁掉整场 run 与已跑完的明细（同 h_api_case 那道防御）
        msg = "子场景不可用：" + e.message
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    name = str(resolved.get("scenario_name") or node.get("name") or "子场景")
    try:
        prefixed = prefix_graph_keys(resolved.get("step_graph"), key + ".")
    except KeyPrefixOverflow as e:
        # 同一个出口两种原因：key 拼超长，或那张图根本不是「nodes 数组」的形状（step_graph
        # 列里存了 null/数组的历史行经 resolve 会变成 {}）。文案别只写「超限」，否则读者
        # 会去缩 key 名字，而真正的问题是那张图跑不了。
        msg = "子场景「" + name + "」无法按引用展开：" + str(e)[:180]
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg))
    kids = [n for n in (prefixed.get("nodes") or []) if isinstance(n, Mapping)]
    if not kids:
        # 空图跑成绿色 = 这一步其实什么都没测（口径同 run_graph 的「没有可执行的节点」）
        msg = "子场景「" + name + "」没有任何可执行步骤：step_graph.nodes 需为非空数组"
        return StepOutcome("error", msg,
                           _detail(ctx, key=key, error=msg,
                                   extra={"scenario_id": sub_id, "scenario_name": name}))

    saved_vars, saved_resp = ctx.vars, ctx.last_response
    saved_ca = ctx.common_assertions
    # 父 ∪ 子，按内容去重（不是按父子两侧去重）：子场景自己写两遍同样会把同一判定跑两遍。
    # 为什么这里要并、而 env 那些层不并：公共断言是**质量门**，两边都是承诺，少算一边就是
    # 门没兑现；而「子场景改了父场景的门」这种写法去重要靠内容相等，本来就是同一把尺。
    union_ca = [dict(a) for a in saved_ca]
    seen_ca = {_assert_key(a) for a in union_ca}
    for a in (resolved.get("common_assertions") or []):
        if _assert_key(a) not in seen_ca:
            seen_ca.add(_assert_key(a))
            union_ca.append(dict(a))
    if len(union_ca) != len(saved_ca):
        ctx.common_assertions = union_ca
    ctx.vars = merge_vars(ctx.vars, resolved.get("variables") or {})
    ctx.last_response = None  # 子场景第一步之前没有「上一步」：父场景的响应不该被当成它
    ctx.child_depth += 1
    try:
        sub = await run_children(kids, key, in_loop=in_loop, run_lists=run_lists,
                                 fail_fast=bool(resolved.get("fail_fast")))
    finally:
        ctx.vars, ctx.last_response = saved_vars, saved_resp
        ctx.common_assertions = saved_ca
        ctx.child_depth -= 1
    status = _worst(sub.outcomes)
    msg = "子场景「" + name + "」执行 " + str(len(sub.outcomes)) + " 步"
    bad = _named_failure(sub.outcomes)
    if bad and status != "pass":
        msg += "；" + bad
    return StepOutcome(status, msg,
                       _detail(ctx, key=key,
                               extra={"scenario_id": sub_id, "scenario_name": name}),
                       children=sub.outcomes,
                       control=sub.control if sub.stopped else None)


# —— 注册表与分发 ——————————————————————————————————

HANDLERS: dict = {
    "api_case": h_api_case,
    "ui_case": h_ui_case,
    "adb_case": h_adb_case,
    "http_direct": h_http_direct,
    "sleep": h_sleep,
    "loop": h_loop,
    "if": h_if,
    "foreach": h_foreach,
    "break": h_break,
    "continue": h_continue,
    "script": h_script,
    "extract": h_extract,
    "assert": h_assert,
    "set_var": h_set_var,
    "group": h_group,
    "scenario": h_scenario,
    "sql_request": h_sql_request,
    "tcp_request": h_tcp_request,
    "ws_request": h_ws_request,
    "ssh_request": h_ssh_request,
    "mqtt_request": h_mqtt_request,
    "amqp_request": h_amqp_request,
    "dubbo_request": h_dubbo_request,
    # W1（MeterSphere 全功能复刻）：事务 / 自定义请求 / JDBC 前后置 / JSR223 前后置。
    "transaction": h_transaction,
    "customize": h_customize,
    "jdbc_pre": h_jdbc_pre,
    "jdbc_post": h_jdbc_post,
    "jsr223_pre": h_jsr223_pre,
    "jsr223_post": h_jsr223_post,
}
# 23/23 个 kind 全部注册（1B 的 13 个 + 1C 的 ui_case + 1D T8 的 adb_case + D338 的
# scenario + D397 的 sql/tcp + D400 的 ws + D402 的 ssh + D404/D405 的 mqtt/amqp
# + D406 的 dubbo）；W1 再加 6 个（transaction/customize/jdbc_pre/jdbc_post/jsr223_pre/jsr223_post）。
# PENDING_KINDS 清空但 dispatch 的闸保留——它是未来批次「未注册 kind 说清几期开放」的机制。


async def dispatch(node: Mapping, ctx: ExecutionContext, *, run_children,
                   in_loop: bool = False, run_lists: Mapping | None = None) -> StepOutcome:
    """按 kind 查表执行一个节点，并把结论归一成 StepOutcome。

    三道防御都在这一处，因为它们对每个 kind 都成立：
    ① disable=true → skip，绝不发请求（画布上灰掉的步骤不该真的打目标系统）；
    ② 未注册 kind → error 并说清几期开放，不静默跳过（假绿比红危险）；
    ③ handler 抛任何异常 → error，**绝不抛穿 runner**：一个 handler 的意外 bug
       不该把已经跑完的二十步和它们的明细全部丢掉。
    """
    if not isinstance(node, Mapping):
        return StepOutcome("error", "步骤必须是对象，收到 " + type(node).__name__, None)
    key = _key_of(node)
    kind = str(node.get("kind") or "")
    if node.get("disable") is True or _is_true(node.get("disable")):
        return StepOutcome("skip", "步骤已停用（disable=true），未执行",
                           {"request": None, "response": None, "assertions": [], "logs": []},
                           key=key, kind=kind)
    if kind in PENDING_KINDS:
        msg = ("该步骤类型 " + kind + " 要到 " + PENDING_KINDS[kind] + " 才能执行："
               "现在跑等于什么都没测，因此判为失败而不是跳过")
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg), key=key, kind=kind)
    fn = HANDLERS.get(kind)
    if fn is None:
        msg = "未知的步骤类型：" + repr(kind) + "（一期白名单见 §7.4）"
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg), key=key, kind=kind)
    try:
        out = await fn(node, ctx, run_children=run_children, in_loop=in_loop, run_lists=run_lists)
    except Exception as e:  # noqa: BLE001 执行期必须吸收一切意外，见 docstring ③
        msg = "步骤执行异常：" + type(e).__name__ + ": " + str(e)[:200]
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg), key=key, kind=kind)
    if not isinstance(out, StepOutcome):
        msg = "handler 返回类型不对（应为 StepOutcome），收到 " + type(out).__name__
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg), key=key, kind=kind)
    if out.key is None:
        out.key = key
    if out.kind is None:
        out.kind = kind
    if out.status not in STATUS:
        msg = "handler 返回了未知状态 " + repr(out.status)
        return StepOutcome("error", msg, _detail(ctx, key=key, error=msg), key=key, kind=kind)
    # vars 由 dispatch 单点合并进上下文（handler 只交出增量，可审计，见模块 docstring）
    if out.vars:
        ctx.vars.update(out.vars)
    return out


def make_runner(ctx: ExecutionContext, *, fail_fast: bool = True):
    """造一个 run_children：按顺序跑一组兄弟节点，边界检查取消，聚合出 BranchResult。

    这是 runner（T8）与本模块的接缝，也是「每步边界查取消与超时」那个检查点本身，
    所以容器与 T8 共用同一份实现，不各写一套循环（两套循环迟早对不上）。

    fail_fast=True：首个非 optional 的子步骤没过就中断（其余不再跑，由调用方标 skip）；
    optional=true 的节点失败继续往下走 —— 「这步挂了不影响后面」是画布上的真实诉求。
    """

    _default_fail_fast = fail_fast  # 工厂参数：闭包里要读它，不能被同名内层参数遮蔽

    async def run_children(nodes: list, parent_key: str | None = None, *,
                           in_loop: bool = False, run_lists: Mapping | None = None,
                           fail_fast: bool | None = None) -> BranchResult:
        stop_fast = fail_fast if fail_fast is not None else _default_fail_fast
        outcomes: list[StepOutcome] = []
        for child in nodes or []:
            if await is_cancelled(ctx.bus, ctx.run_id):
                outcomes.append(StepOutcome("cancelled", "运行已被取消，后续步骤未执行", None,
                                            key=str((child or {}).get("key") or "?")
                                            if isinstance(child, Mapping) else "?"))
                return BranchResult("cancelled", True, outcomes, None)
            out = await dispatch(child, ctx, run_children=run_children,
                                 in_loop=in_loop, run_lists=run_lists)
            outcomes.append(out)
            optional = _is_true(child.get("optional")) if isinstance(child, Mapping) else False
            if out.status == "cancelled":
                return BranchResult("cancelled", True, outcomes, None)
            if out.control in ("break", "continue"):
                return BranchResult(out.status, True, outcomes, out.control)
            if stop_fast and not optional and out.status not in STEP_NOT_FAILING:
                return BranchResult(out.status, True, outcomes, None)
        return BranchResult(_worst(outcomes), False, outcomes, None)

    return run_children


__all__ = ["BranchResult", "HANDLERS", "PENDING_KINDS",
           "SLEEP_SLICE_MS", "STATUS", "StepOutcome", "dispatch", "make_runner"]
