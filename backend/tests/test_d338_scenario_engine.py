"""D338 ②：`scenario` kind 的执行语义（h_scenario 的隔离、前缀、深度与失败口径）。

这一层的分工：`prefix_graph_keys` 与 `check_scenario_refs` 的纯函数部分由
tests/test_d338_scenario_ref_graph.py 钉，真 `scenario_resolve` 的可见性与落库由
tests/test_d338_scenario_ref_db.py 钉。本文件只钉 handler 自己那几条承诺：

1. **key 前缀真的到了执行里**：子步骤的 key 是 `引用步骤key.子key`，同一个子场景调两次
   得到两组互不相交的 key。这条不成立时报告会自覆盖（唯一键是 (run_id, step_key, row_no)
   且写入是 upsert），而"报告少了几个步骤"在绿色结论下没人会去看。
2. **变量作用域**：子场景的 variables 覆盖父层同名键、父变量对子可见、子内部写出的变量
   不回灌。`last_response` 同理（子场景第一步之前没有"上一步"）。
3. **公共断言取父 ∪ 子并按内容去重**，子场景那道门必须真的能判红。
4. **深度闸与保存期同一把尺**：链上最多 `MAX_SUB_SCENARIO_DEPTH` 张图，自引用与并发保存
   绕环靠这一层兜，且必须收得住（不能靠 RecursionError）。
5. 所有"这一步没法执行"的形状一律 error，绝不抛穿 run，也绝不判绿。

正对照口径（记忆 第 21/26 条）：每条"不许发生"的断言都配一条"同一路径上确实发生了"的
存在断言，且证据来自靶子回显的内容而不是"调用过几次"。

resolve 用替身：整体替掉 handlers.REGISTRY，只回答 `scenario_resolve` 这一个名字，
但**入参出参走真的 ScenarioResolveIn/Out**（替身替的是查表，不是契约）。
"""
from __future__ import annotations

import asyncio
import copy
import json
import time

import pytest
from fakeredis import FakeAsyncRedis
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from httpx import ASGITransport

from app.core.errors import ApiError
from app.core.eventbus import EventBus
from app.core.registry import ToolSpec
from app.modules.scenario import schemas
from app.modules.scenario.engine import handlers
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.events import request_cancel
from app.modules.scenario.graph import (
    MAX_KEY_LENGTH,
    MAX_KEY_SEGMENTS,
    MAX_SUB_SCENARIO_DEPTH,
    KeyPrefixOverflow,
    iter_nodes,
    prefix_graph_keys,
)

# —— 内存靶 ——————————————————————————————————————————

target = FastAPI()
_hits: list[str] = []


@target.get("/order")
async def order(request: Request):
    _hits.append("order:" + request.headers.get("authorization", "")
                 + ":" + request.query_params.get("state", "?"))
    return JSONResponse({"id": 7, "state": request.query_params.get("state", "?")})


@target.get("/who")
async def who(request: Request):
    # 把头原样回显：变量到底渲染成了什么，测试看得见内容而不是"发过一次请求"
    _hits.append("who:" + request.headers.get("x-who", ""))
    return JSONResponse({"who": request.headers.get("x-who", "")})


TR = ASGITransport(app=target)
BASE = "http://tp-target"

ACTOR = {"user_id": "d338-u", "user_name": "d338-u", "is_system_admin": False,
         "perms": {"scenario:read"}, "entry": "web"}


@pytest.fixture(autouse=True)
def _reset_hits():
    _hits.clear()
    yield
    _hits.clear()


# —— 脚手架 —————————————————————————————————————————


def make_ctx(vars_=None, *, bus=None, run_id="run-d338", transport=TR, actor=ACTOR):
    """`tok` 与 `base` 一起打底：子场景里的步骤照常用 ${tok}，缺它会让那一步判
    「缺少变量」的 error，于是「这一步没跑」冒充「这一步跑挂了」——调查方向全错。
    """
    raw = FakeAsyncRedis(decode_responses=True)
    return ExecutionContext(None, bus or EventBus(raw), run_id, "p-h",
                            {"base": BASE, "tok": "tk-9", **(vars_ or {})}, {}, 10_000,
                            actor=actor, transport=transport)


def node(key, kind, *, config=None, ref=None, children=None, name=None, **extra):
    n = {"key": key, "kind": kind, "name": name or key, "ref": ref,
         "config": config or {}, "children": children or []}
    n.update(extra)
    return n


def hd(url, **kw):
    cfg = {"url": url, "method": "GET"}
    cfg.update(kw)
    return cfg


def n_order() -> int:
    return sum(1 for h in _hits if h.startswith("order:"))


def _flatten(out) -> list:
    """把 StepOut 树摊平（容器的 children + 循环的 iterations），按声明序。

    只用于「这棵子里有没有某一步」这一类判定。别拿它数请求次数——那要读目标应用的
    回显（`_hits`），摊平只能证明树上有这个节点，证明不了它真发过包。
    """
    acc = [out]
    for c in out.children or []:
        acc.extend(_flatten(c))
    for it in out.iterations or []:
        acc.extend(_flatten(it))
    return acc


class FakeResolve:
    """注册表替身：只回答 `scenario_resolve`，查表替掉、契约不替。

    整体换 REGISTRY 而不是换那一个条目：`REGISTRY` 没有可改单条目的公开面，而这个名字
    全仓只有 h_scenario 在读（真身那条由 test_d338_scenario_ref_db.py 覆盖），
    换整张表还顺手能造「服务没装配」那条腿。
    """

    def __init__(self) -> None:
        self.rows: dict[str, dict] = {}
        self.errors: dict[str, ApiError] = {}
        self.calls: list[dict] = []
        self.registered = True

    def add(self, sid: str, *, name: str | None = None, nodes=None, variables=None,
            fail_fast: bool = True, common_assertions=None, max_runtime_ms=None) -> None:
        self.rows[sid] = {"scenario_id": sid, "scenario_name": name or sid,
                          "step_graph": {"version": 1, "nodes": list(nodes or [])},
                          "variables": dict(variables or {}), "fail_fast": fail_fast,
                          "common_assertions": list(common_assertions or []),
                          "max_runtime_ms": max_runtime_ms}

    async def handler(self, payload, ctx):
        self.calls.append({"project_id": payload.project_id,
                           "scenario_id": payload.scenario_id,
                           "user_id": ctx.user_id, "perms": set(ctx.perms or set())})
        if payload.scenario_id in self.errors:
            raise self.errors[payload.scenario_id]
        row = self.rows.get(payload.scenario_id)
        if row is None:
            raise ApiError("not_found", "场景不存在", 404, {"scenario_id": payload.scenario_id})
        return schemas.ScenarioResolveOut.model_validate(row)

    def get(self, name: str):
        if not self.registered or name != "scenario_resolve":
            return None
        return ToolSpec(name="scenario_resolve", description="测试替身", json_schema={},
                        perm="scenario:read", effect="read", handler=self.handler,
                        model=schemas.ScenarioResolveIn, tool=False, resident=False, http=None)


@pytest.fixture()
def fake(monkeypatch) -> FakeResolve:
    fx = FakeResolve()
    monkeypatch.setattr(handlers, "REGISTRY", fx)
    return fx


def child(key, kind, **kw):
    """子场景图里的节点：与外层 node 同形状，但 key 是**未加前缀**的原始 key。"""
    return node(key, kind, **kw)


def order_step(key, state="open"):
    return child(key, "http_direct", config=hd("${base}/order", params=[["state", state]],
                                               headers=[["Authorization", "Bearer ${tok}"]]))


def chain(fake: FakeResolve, n: int) -> str:
    """造 n 张图串成的引用链（第 n 张是叶子），返回最外层那张的 id。

    顶层跑的那张图不算在内，所以「链上几张图」= n + 1。层数一律由 MAX_SUB_SCENARIO_DEPTH
    算出来，不写死 3——上限改了要跟着动的只有这条算式，写死的断言只会假装自己还有效。
    """
    kid = None
    for i in range(n, 0, -1):
        nodes = ([order_step("leaf.send")] if kid is None
                 else [child("nest.sub", "scenario", ref=kid)])
        fake.add("sc-" + str(i), name="第" + str(i) + "层", nodes=nodes)
        kid = "sc-" + str(i)
    return kid


# —— ① 正常展开：key 前缀、children 树、detail 身份键 ————————————————


async def test_child_runs_under_the_referencing_key(fake) -> None:
    fake.add("sc-1", name="登录取单", nodes=[order_step("a.send"),
                                             child("a.check", "assert",
                                                   config={"assertions": [{"type": "status_code",
                                                                           "expected": 200}]})])
    ctx = make_ctx({"tok": "tk-9"})
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "pass", out.message
    assert (out.key, out.kind) == ("flow", "scenario"), "dispatch 补的自身身份不许丢"
    # 前缀来自「引用方那一步的 key」，所以报告里能看出是谁调的子场景
    assert [o.key for o in out.children] == ["flow.a.send", "flow.a.check"]
    assert [o.status for o in out.children] == ["pass", "pass"]
    assert out.detail["scenario_id"] == "sc-1" and out.detail["scenario_name"] == "登录取单"
    assert "执行 2 步" in out.message
    # 正对照：子步骤真的发了请求，且父层变量（tok）在子里照样渲染得出来
    assert _hits == ["order:Bearer tk-9:open"], _hits


async def test_detail_keeps_the_fixed_keys_next_to_the_asset_identity(fake) -> None:
    """extra 是追加口子：资产身份不许把 request/response 挤掉（报告页按固定键取数）。"""
    fake.add("sc-1", nodes=[order_step("a.send")])
    ctx = make_ctx()
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert {"request", "response", "assertions", "logs"} <= set(out.detail)
    assert {"scenario_id", "scenario_name"} <= set(out.detail)


async def test_same_child_twice_gets_disjoint_keys(fake) -> None:
    """两个引用步骤调同一个子场景：两组 key 互不相交，两趟都完整跑。

    不加前缀时这两趟落进同一个 (run_id, step_key, row_no)，后一趟覆盖前一趟的明细并把
    attempts 加成 2——报告会说"这步重跑过一次"，其实是两个步骤被写成了一个。
    """
    fake.add("sc-1", nodes=[order_step("c.send")])
    ctx = make_ctx()
    sub = await handlers.make_runner(ctx)([node("q1", "scenario", ref="sc-1"),
                                           node("q2", "scenario", ref="sc-1")], None)
    assert [o.children[0].key for o in sub.outcomes] == ["q1.c.send", "q2.c.send"]
    assert n_order() == 2, "两个引用步骤都要真的打一遍目标系统"


# —— ② 变量作用域 ————————————————————————————————————


async def test_child_variable_layer_overrides_then_restores(fake) -> None:
    fake.add("sc-1", variables={"state": "child"},
             nodes=[child("v.send", "http_direct",
                          config=hd("${base}/order", params=[["state", "${state}"]],
                                    headers=[["Authorization", "Bearer ${tok}"]]))])
    ctx = make_ctx({"tok": "t", "state": "parent"})
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "pass", out.message
    # 两段都读：state=child 证明子层盖住了父层同名键，Bearer t 证明父层的其余键没被换掉
    assert _hits == ["order:Bearer t:child"], "子场景的 variables 必须盖住父层同名键"
    assert ctx.vars["state"] == "parent", "出了子场景要回到调用前那一份"


async def test_child_local_vars_do_not_leak_upward(fake) -> None:
    """子场景内部写出的变量不回灌父层（与 MeterSphere 的有意分歧：它整包拷回调用方）。

    正反两条同批：靶子回显 who:inside-1 证明这个变量在子场景里**确实活着**，
    否则「不在 ctx.vars 里」只是"这步压根没跑"的另一种说法（记忆 第 26 条）。
    """
    fake.add("sc-1", variables={"from_child": "child-wins"},
             nodes=[child("w.set", "set_var", config={"vars": {"written_inside": "inside-1"}}),
                    child("w.echo", "http_direct",
                          config=hd("${base}/who", headers=[["X-Who", "${written_inside}"]]))])
    ctx = make_ctx({"tok": "t", "from_child": "parent-value"})
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "pass", out.message
    assert _hits == ["who:inside-1"], _hits
    assert "written_inside" not in ctx.vars, "子场景内部的临时变量不得改写父场景"
    assert ctx.vars["from_child"] == "parent-value", "子场景自己的 variables 同样不回灌"


async def test_child_first_step_has_no_inherited_response(fake) -> None:
    """子场景第一步之前没有"上一步"：拿父场景的响应补断言会判出一个凭空的绿。"""
    ctx = make_ctx()
    await handlers.dispatch(node("p", "http_direct", config=hd("${base}/order")), ctx,
                            run_children=handlers.make_runner(ctx))
    assert ctx.last_response is not None
    fake.add("sc-1", nodes=[child("z.assert", "assert",
                                  config={"assertions": [{"type": "status_code",
                                                          "expected": 200}]})])
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.children[0].status == "error"
    assert "前面还没有任何响应" in out.children[0].message
    # 子步骤的 error 在容器这一层归并成 fail（容器自己没坏，是里面的步骤没过）
    assert out.status == "fail"
    assert "z.assert" in out.message, "容器结论要点名是哪个子步骤"


async def test_parents_response_survives_the_childs_requests(fake) -> None:
    fake.add("sc-1", nodes=[order_step("r.send", state="child")])
    ctx = make_ctx({"tok": "t"})
    await handlers.dispatch(node("p", "http_direct",
                                 config=hd("${base}/order", params=[["state", "parent"]]),
                                 ), ctx, run_children=handlers.make_runner(ctx))
    saved = json.loads(ctx.last_response["body"])
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "pass"
    assert _hits[-1] == "order:Bearer t:child", "正对照：子场景真的换了响应"
    assert json.loads(ctx.last_response["body"]) == saved, "子场景最后一步不是父场景的上一步"


# —— ③ 公共断言：父 ∪ 子、按内容去重、判得出红 ——————————————


async def test_common_assertions_union_dedup_and_restore(fake) -> None:
    same = {"type": "status_code", "expected": 200}
    child_only = {"type": "body_contains", "expected": "open"}
    ctx = make_ctx()
    ctx.common_assertions = [dict(same)]
    # 同一条在父子各写一遍：不该把同一判定跑两次
    fake.add("sc-1", common_assertions=[dict(same), dict(child_only), dict(child_only)],
             nodes=[order_step("u.send")])
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    rows = out.children[0].detail["assertions"]
    assert [r["scope"] for r in rows] == ["common", "common"], rows
    assert out.children[0].detail["common_assertions"] == [same, child_only], \
        "落库的判定配置要是「当时生效的那份门」，重跑才复现得了"
    assert ctx.common_assertions == [same], "出了子场景要收回父层那一份"


async def test_child_common_assertion_can_reddn_a_passing_request(fake) -> None:
    """子场景那道门必须真的能判红：并集不是展示用的装饰品。"""
    ctx = make_ctx()
    fake.add("sc-1", common_assertions=[{"type": "body_contains", "expected": "绝不会出现"}],
             nodes=[order_step("u.send")])
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.children[0].status == "fail"
    assert out.status == "fail"


# —— ④ 执行策略：fail_fast 取子场景自己那份，时限不取 —————————————————


async def test_child_fail_fast_false_runs_past_the_first_failure(fake) -> None:
    fake.add("sc-1", fail_fast=False,
             nodes=[child("f.a", "http_direct",
                          config=hd("${base}/order",
                                    assertions=[{"type": "status_code", "expected": 500}])),
                    order_step("f.b")])
    ctx = make_ctx()  # make_runner 默认 fail_fast=True，被子场景的 False 覆盖
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert [o.status for o in out.children] == ["fail", "pass"], \
        "子场景自己关了 fail_fast，就该把剩下的步骤跑完"
    assert out.status == "fail", "跑完不等于通过"


async def test_child_fail_fast_true_stops_at_the_first_failure(fake) -> None:
    fake.add("sc-1", fail_fast=True,
             nodes=[child("f.a", "http_direct",
                          config=hd("${base}/order",
                                    assertions=[{"type": "status_code", "expected": 500}])),
                    order_step("f.b")])
    ctx = make_ctx()
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert [o.key for o in out.children] == ["flow.f.a"]
    assert n_order() == 1, "第二个子步骤不得再打目标系统"


async def test_child_runtime_limit_does_not_shorten_the_run(fake) -> None:
    """子场景的 max_runtime_ms 不参与执行：一次 run 只有一个 deadline（父的）。

    这条是"字段带上但引擎不读"的钉子：把它接进 deadline 会让父场景后续步骤被掐死。
    """
    fake.add("sc-1", max_runtime_ms=1,  # 真被读到的话这一步必然超时
             nodes=[order_step("t.send")])
    ctx = make_ctx()
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "pass", out.message
    assert n_order() == 1


# —— ⑤ 深度闸：与保存期 check_scenario_refs 同一把尺 ————————————————


async def test_chain_at_the_limit_runs(fake) -> None:
    """链上正好 MAX 张图（顶层 + MAX-1 张子图）：必须跑得通，别把门做得比保存期还严。"""
    top = chain(fake, MAX_SUB_SCENARIO_DEPTH - 1)
    ctx = make_ctx()
    out = await handlers.dispatch(node("flow", "scenario", ref=top), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "pass", out.message
    assert n_order() == 1
    assert ctx.child_depth == 0, "逐层进出必须对称，否则第二步骤会在错误的层数上被拦"


async def test_chain_over_the_limit_is_blocked_at_the_deep_hop(fake) -> None:
    """MAX+1 张图：最深那一跳判 error，而已经跑掉的部分不炸。

    保存期 check_scenario_refs 的 scenario_ref_depth 用同一把尺，所以两头对不齐时
    这里会红——那是有意的（执行期多放一层 = 保存期那道门成了摆设）。
    """
    top = chain(fake, MAX_SUB_SCENARIO_DEPTH)
    ctx = make_ctx()
    out = await handlers.dispatch(node("flow", "scenario", ref=top), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "fail", "深处的 error 归并成容器的 fail，run 层再映射成 error/fail"
    # 判定读**撞闸那一步**自己说的话：祖先容器是 fail、message 里原样转述了子孙那句「上限」，
    # 所以只看关键词会一层算一层。error 这个态只有撞闸那一步会产出（容器只会是 fail）。
    deep = [o for o in _flatten(out) if o.status == "error" and "上限" in str(o.message)]
    assert len(deep) == 1, "应当只有最深那一跳撞闸，逐层都报等于把同一个问题说三遍"
    assert deep[0].key == "flow.nest.sub.nest.sub", deep[0].key
    assert "第 " + str(MAX_SUB_SCENARIO_DEPTH + 1) + " 层" in deep[0].message
    assert "flow.nest.sub.nest.sub" in out.message, "最深那一跳要点名到最外层，否则没人知道改哪"
    assert n_order() == 0, "撞闸的那一步不展开，里面的步骤一步都不该跑"
    assert ctx.child_depth == 0, "被拦的那条路也要把深度记回来"


async def test_self_reference_terminates_without_blowing_the_stack(fake) -> None:
    """自引用保存期永远合法（自己一张图无环），执行期必须自己收住。"""
    fake.add("me", name="自引用",
             nodes=[child("s.me", "scenario", ref="me"), order_step("s.after")])
    ctx = make_ctx()
    t0 = time.perf_counter()
    out = await handlers.dispatch(node("flow", "scenario", ref="me"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert time.perf_counter() - t0 < 5, "递归没有收住（撞 RecursionError 才会这么慢）"
    assert out.status == "fail"
    assert "互相引用" in out.message or "上限" in out.message
    # fail_fast=True：撞闸那步之后同层后续步骤不跑
    assert [o.key for o in out.children][0] == "flow.s.me"


# —— ⑥ 这一步没法执行的形状：一律 error，绝不抛穿、绝不判绿 ———————————


async def test_missing_ref_is_an_error_naming_the_fix(fake) -> None:
    ctx = make_ctx()
    out = await handlers.dispatch(node("flow", "scenario", ref=None), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "error"
    assert "选择一个场景" in out.message
    assert fake.calls == [], "没 ref 就不该去查库"


async def test_missing_actor_identity_is_error_and_never_calls_resolve(fake) -> None:
    ctx = make_ctx(actor=None)  # 系统触发没配归属人
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "error"
    assert "缺少发起人身份" in out.message
    assert fake.calls == [], "身份缺失与「有身份但无权限」要能分开说，就不能先撞 403"


async def test_resolve_identity_and_project_are_forwarded(fake) -> None:
    """经注册表取子图时带的是 ctx 里的身份快照与本次 run 的项目，不是硬编码。"""
    fake.add("sc-1", nodes=[order_step("a.send")])
    ctx = make_ctx()
    await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                            run_children=handlers.make_runner(ctx))
    assert fake.calls == [{"project_id": "p-h", "scenario_id": "sc-1",
                           "user_id": ACTOR["user_id"], "perms": {"scenario:read"}}]


async def test_unavailable_child_becomes_the_steps_error_not_the_runs(fake) -> None:
    """resolve 抛 403/404 → 这一步 error，兄弟步骤照跑（抛穿会丢掉整场明细）。"""
    ctx = make_ctx()
    fake.errors["gone"] = ApiError("forbidden", "无此项目权限", 403)
    sub = await handlers.make_runner(ctx, fail_fast=False)(
        [node("flow", "scenario", ref="gone"),
         node("after", "set_var", config={"vars": {"seen": "1"}})], None)
    assert [o.status for o in sub.outcomes] == ["error", "pass"]
    assert "子场景不可用：无此项目权限" in sub.outcomes[0].message
    assert ctx.vars["seen"] == "1"


async def test_unregistered_service_says_so(fake) -> None:
    fake.registered = False
    ctx = make_ctx()
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "error"
    assert "scenario_resolve 未注册" in out.message, "装配错要说清，不能含糊成「场景不存在」"


async def test_broken_resolve_payload_still_lands_as_a_step_error(fake) -> None:
    """resolve 出的东西连自家 schema 都过不了 = 内部契约违约，也必须落成这一步的 error。"""
    ctx = make_ctx()
    fake.rows["bad"] = {"scenario_id": "bad"}  # 缺 step_graph
    sub = await handlers.make_runner(ctx, fail_fast=False)(
        [node("flow", "scenario", ref="bad"),
         node("after", "set_var", config={"vars": {"seen": "1"}})], None)
    assert [o.status for o in sub.outcomes] == ["error", "pass"]
    assert sub.outcomes[0].detail["error"]


async def test_empty_child_graph_is_error_not_green(fake) -> None:
    """validate() 不拦 nodes: []，所以空图会跑到执行期：空图判绿等于什么都没测。"""
    fake.add("sc-1", name="空场景", nodes=[])
    ctx = make_ctx()
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "error"
    assert "没有任何可执行步骤" in out.message
    assert out.detail["scenario_name"] == "空场景", "要说清是哪个场景空了"
    assert n_order() == 0


async def test_child_graph_of_junk_nodes_is_error(fake) -> None:
    """nodes 里全是非对象（Agent 直出的脏数据）与空图同口径：过滤完没东西就是没得跑。"""
    fake.rows["junk"] = {"scenario_id": "junk", "scenario_name": "脏图",
                         "step_graph": {"version": 1, "nodes": ["x", 3, None]}}
    ctx = make_ctx()
    out = await handlers.dispatch(node("flow", "scenario", ref="junk"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "error"
    assert "没有任何可执行步骤" in out.message


@pytest.mark.parametrize("graph,needle", [
    # 真到 handler 这一层的畸形图只有这两种：step_graph 列里存了 null/数组的历史行经
    # scenario_resolve 的 `if isinstance(..., dict) else {}` 会变成 {}，同样落在这里。
    ({"version": 1}, "没有 nodes 数组"),
    ({"nodes": "不是数组"}, "没有 nodes 数组"),
])
async def test_malformed_child_graph_names_the_real_reason(fake, graph, needle) -> None:
    """同一出口两种原因（key 超长 / 图形状不对），文案要指出真原因。

    否则读者会去缩 key 名字，而真正的问题是那张图根本跑不了。
    """
    fake.rows["mg"] = {"scenario_id": "mg", "scenario_name": "畸形", "step_graph": graph}
    ctx = make_ctx()
    out = await handlers.dispatch(node("flow", "scenario", ref="mg"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "error"
    assert "无法按引用展开" in out.message
    assert needle in out.message


async def test_composed_key_overflow_is_error(fake) -> None:
    long_key = "k" * (MAX_KEY_LENGTH - len("flow.")) + "z"  # 加前缀后正好超长
    fake.add("sc-1", name="超长键", nodes=[order_step(long_key)])
    ctx = make_ctx()
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    assert out.status == "error"
    assert str(MAX_KEY_LENGTH) in out.message


# —— ⑦ 容器语义：取消 / break / disable / run_lists ————————————————


async def test_cancel_stops_inside_the_child(fake) -> None:
    """取消落在子场景内部：旗标检查在子图那一层也成立，不是只在顶层。"""
    fake.add("sc-1", nodes=[child("s.slow", "sleep", config={"ms": 3000}),
                            order_step("s.after")])
    ctx = make_ctx()

    async def cancel_soon() -> None:
        await asyncio.sleep(0.08)
        await request_cancel(ctx.bus, ctx.run_id, reason="user")

    task = asyncio.create_task(cancel_soon())
    t0 = time.perf_counter()
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx,
                                 run_children=handlers.make_runner(ctx))
    elapsed = time.perf_counter() - t0
    await task
    assert out.status == "cancelled"
    assert elapsed < 1.5, "等了 " + format(elapsed, ".2f") + "s：子图里没查旗标"
    assert [o.key for o in out.children] == ["flow.s.slow"]
    assert n_order() == 0, "取消之后的步骤不得再打目标系统"
    assert ctx.child_depth == 0


async def test_break_in_a_child_only_propagates_inside_a_loop(fake) -> None:
    """break 的「我在不在循环里」判断跨图照样成立：in_loop 必须一路传下去。"""
    fake.add("sc-1", nodes=[child("b.out", "break"), order_step("b.after")])
    ctx = make_ctx()
    sub = await handlers.make_runner(ctx)([node("flow", "scenario", ref="sc-1")], None,
                                          in_loop=True)
    assert sub.control == "break", "子场景里的 break 要能跳出父层的外层循环"
    assert sub.outcomes[0].control == "break"
    assert [o.key for o in sub.outcomes[0].children] == ["flow.b.out"]
    assert n_order() == 0

    # 同图同数据，但不在循环里：break 是配置错，判 error 而不是静默当 pass
    ctx2 = make_ctx()
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx2,
                                  run_children=handlers.make_runner(ctx2))
    assert out.children[0].status == "error"
    assert "循环之外" in out.children[0].message


async def test_disabled_scenario_step_never_resolves(fake) -> None:
    fake.add("sc-1", nodes=[order_step("a.send")])
    ctx = make_ctx()
    out = await handlers.dispatch(node("flow", "scenario", ref="sc-1", disable=True), ctx,
                                  run_children=handlers.make_runner(ctx))
    assert out.status == "skip"
    assert fake.calls == [] and n_order() == 0


async def test_run_lists_reach_a_foreach_inside_the_child(fake) -> None:
    """数据集行（run_lists）跨图照样可见：不转发的话子场景里的 foreach 会找不到列表。"""
    fake.add("sc-1", nodes=[child("e.each", "foreach",
                                  config={"list_var": "items", "item_var": "it"},
                                  children=[child("e.each.one", "set_var",
                                                  config={"vars": {"last": "${it}"}})])])
    ctx = make_ctx()
    sub = await handlers.make_runner(ctx)([node("flow", "scenario", ref="sc-1")], None,
                                          run_lists={"items": ["x", "y"]})
    assert sub.outcomes[0].status == "pass", sub.outcomes[0].message
    assert sub.outcomes[0].children[0].iterations == 2

    # 正对照：同一张图不给 run_lists 就是「找不到列表变量」——证明上面那绿来自转发
    ctx2 = make_ctx()
    out2 = await handlers.dispatch(node("flow", "scenario", ref="sc-1"), ctx2,
                                   run_children=handlers.make_runner(ctx2))
    assert out2.children[0].status == "error"
    assert "找不到列表变量" in out2.children[0].message


# —— ⑧ prefix_graph_keys 单测（纯函数，补齐"到了执行里"之外的形状） ———


def base_child_graph() -> dict:
    return {"version": 1, "nodes": [
        {"key": "top.a", "kind": "group", "children": [
            {"key": "top.a.deep", "kind": "sleep", "config": {"ms": 1}, "children": []}]},
        {"key": "top.b", "kind": "if", "config": {"branches": [
            {"cond": "1", "children": [{"key": "top.b.in", "kind": "sleep",
                                        "config": {"ms": 1}}]},
            {"cond": "else", "children": [{"key": "top.b.else", "kind": "sleep",
                                           "config": {"ms": 1}}]}]}},
    ]}


def test_prefix_reaches_nested_children_and_branch_children() -> None:
    out = prefix_graph_keys(base_child_graph(), "flow.")
    keys = sorted(n["key"] for n, _p, _d in iter_nodes(out))
    assert keys == sorted(["flow.top.a", "flow.top.a.deep", "flow.top.b",
                           "flow.top.b.in", "flow.top.b.else"])
    # if 的 children 藏在 config.branches[i]，漏改一处的话那里的 key 与 detail 变量桶对不上
    branches = out["nodes"][1]["config"]["branches"]
    assert [n["key"] for n in branches[0]["children"]] == ["flow.top.b.in"]


def test_prefix_never_mutates_the_input() -> None:
    """resolve 出来的图可能是共享对象，就地改 key 等于改了别人的场景。"""
    src = base_child_graph()
    before = copy.deepcopy(src)
    prefix_graph_keys(src, "flow.")
    assert src == before


def test_prefix_leaves_missing_or_non_string_keys_alone() -> None:
    """脏 key 不该让整张图跑不了：没有 key 的节点由 validate 管，前缀函数不产 issue。"""
    out = prefix_graph_keys({"nodes": [{"kind": "sleep"}, {"key": 7, "kind": "sleep"}]}, "p.")
    assert "key" not in out["nodes"][0]
    assert out["nodes"][1]["key"] == 7


@pytest.mark.parametrize("prefix,key,needle", [
    ("flow.", "k" * (MAX_KEY_LENGTH - 4) + "z", "长度"),
    # 6 段前缀 + 5 段 = 11 段（点号层级就是嵌套深度），长度这条要先把不到的距离留足
    ("a.b.c.d.e.f.", "k1.k2.k3.k4.k5", str(MAX_KEY_SEGMENTS) + " 段"),
])
def test_prefix_rejects_overflowing_composed_keys(prefix, key, needle) -> None:
    with pytest.raises(KeyPrefixOverflow) as e:
        prefix_graph_keys({"nodes": [{"key": key, "kind": "sleep"}]}, prefix)
    assert needle in str(e.value)


# —— ⑨ handler 契约形状（注册表条目本身）———————————————————


def test_scenario_handler_matches_the_container_contract() -> None:
    """h_scenario 与 group/foreach 同签名：容器复用的前提，签名漂了就复用自己的循环不了。"""
    import inspect

    fn = handlers.HANDLERS["scenario"]
    sig = inspect.signature(fn)
    assert inspect.iscoroutinefunction(fn)
    assert list(sig.parameters)[:2] == ["node", "ctx"]
    assert "run_children" in sig.parameters
    assert list(sig.parameters) == list(inspect.signature(handlers.h_group).parameters)


def test_scenario_step_is_registered_as_a_ref_kind() -> None:
    """保存期与执行期共用一份 kind 词表：scenario 必须带 ref，否则 missing_ref 会放行空引用。"""
    from app.modules.scenario import graph as g

    assert g.SCENARIO_KIND == "scenario" in g.KINDS
    assert g.SCENARIO_KIND in g.REF_REQUIRED_KINDS
    assert g.SCENARIO_KIND not in g.CONTAINER_KINDS, \
        "子图不在自己的节点里，画布上不许给它挂 children"
