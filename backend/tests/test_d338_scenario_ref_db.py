"""D338 ②：场景引用场景的**落库与真解析**半边（连本机 MySQL，与纯函数层互补）。

分工（口径同 test_d338_scenario_engine.py 的模块头）：
  - `test_d338_scenario_ref_graph.py` = 跨图纯函数（validate 看不见的四条守卫）；
  - `test_d338_scenario_engine.py` = handler 语义（REGISTRY 替身，不连库）；
  - 本文件 = 真 `scenario_resolve` + 真 `run_graph` 落到 `run_step_result` 上的后果。

为什么这些判据必须在库里跑：加前缀的唯一理由是 `(run_id, step_key, row_no)` 这条唯一键
与 `write_step` 的 upsert——替身里「key 不重叠」只是字符串比较，真正的「同一个子场景调
两次会不会自覆盖明细、attempts 会不会虚增」只有 MySQL 的唯一键说了才算。同理，
`summary_graph` 少子步骤这件事，后果是**单步重跑 409**，那是 HTTP 面的行为。

正对照口径（记忆 第 21/26 条）：每条「不该发生」都配一条同源的存在断言。缺席断言只证明
「这一路没跑到」，不证明「规则生效」——所以每个 409/404 旁边都有一次同端点的成功调用，
每处 attempts==1 旁边都有一次请求计数的正数，每处「字段不存在」旁边都有同字段在详情面
存在的读数。
"""
from __future__ import annotations

import pytest
from fakeredis import FakeAsyncRedis
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from httpx import ASGITransport
from sqlalchemy import select

from app.core.errors import ApiError
from app.core.eventbus import get_bus, init_bus
from app.core.registry import REGISTRY
from app.core.service import ServiceCtx, resolve_project_perms
from app.modules.execution.models import RunRecord, RunStepResult
from app.modules.scenario.engine.runner import run_graph
from app.modules.scenario.graph import (
    MAX_SUB_SCENARIO_DEPTH,
    iter_nodes,
)

target = FastAPI()
_hits: list[str] = []


@target.get("/order")
async def order(request: Request):
    # 把头与 query 原样回显：变量渲染成了什么、这一步到底发没发出去，都读得到内容
    _hits.append("order:" + request.headers.get("authorization", "") + ":"
                 + request.query_params.get("state", "?"))
    return JSONResponse({"state": request.query_params.get("state", "?")})


TR = ASGITransport(app=target)
BASE = "http://tp-target"


@pytest.fixture(autouse=True)
def _reset_hits():
    _hits.clear()
    yield
    _hits.clear()


@pytest.fixture(autouse=True)
def _boot_registry():
    """真 scenario_resolve / env_resolve 都要装配后才在 REGISTRY 里（与 worker._boot 同法）。"""
    from app.main import create_app

    create_app()


@pytest.fixture(autouse=True)
def _fake_global_bus():
    """全局总线换成 fakeredis：本进程不碰 6379，且 HTTP 面那条腿拿到的也是内存总线。"""
    init_bus(client=FakeAsyncRedis(decode_responses=True))


@pytest.fixture(autouse=True)
def _transport_hook():
    """HTTP 面那条腿（run_rerun_step）的 transport 走模块钩子：递不进 JSON 请求体。"""
    from app.modules.scenario.services import set_debug_transport

    set_debug_transport(lambda: TR)
    yield
    set_debug_transport(None)


@pytest.fixture()
def bus():
    """就是全局那条 fakeredis 总线：run_graph 显式收 bus，HTTP 那条腿走 get_bus()，
    两处必须同源，否则「取消旗标 / 租约」这类跨调用读会各看一份内存键空间。"""
    return get_bus()


# —— 脚手架 ——————————————————————————————————————————


def node(key, kind, *, config=None, ref=None, children=None, **extra) -> dict:
    n = {"key": key, "kind": kind, "name": key, "ref": ref,
         "config": config or {}, "children": children or []}
    n.update(extra)
    return n


def graph(*nodes) -> dict:
    return {"version": 1, "nodes": list(nodes)}


def hd(url, **kw) -> dict:
    cfg = {"url": url, "method": "GET"}
    cfg.update(kw)
    return cfg


def send(key, state="open"):
    """一个会真发请求的步骤：key 是图里的原始 key，state 进 query 供回显对表。"""
    return node(key, "http_direct",
                config=hd("${base}/order", params=[["state", state]],
                          headers=[["Authorization", "Bearer ${tok}"]]))


async def _actor(session, u, pid) -> dict:
    """身份快照按**真解析器**取权限位（与 HTTP 触发运行时的 `_actor_from(ctx)` 同源）。

    这里刻意不写 `perms=set()`：`scenario_resolve` 体内有 `ctx.require("scenario:read")`，
    纯内存层把整张 REGISTRY 换成替身时看不见这道门——写死空集合会让引用步骤一律
    「子场景不可用」，那才是这半边真正要跑的判据被脚手架挡掉。
    """
    perms = await resolve_project_perms(session, u.id, u.is_system_admin, pid)
    assert perms is not None, "发起人应当看得见这个项目（否则执行期拿到的就是空权限）"
    return {"user_id": u.id, "user_name": u.name, "is_system_admin": u.is_system_admin,
            "perms": set(perms), "entry": "http"}


async def _proj(client, h, name) -> str:
    return (await client.post("/api/v1/projects", json={"name": name}, headers=h)).json()["id"]


async def _env_row(client, h, pid, name) -> str:
    """真环境行：scenario_create 会按 (id, project_id) 校验 env_id，编不出合法的假 id。"""
    r = await client.post("/api/v1/envs", headers=h, json={
        "project_id": pid, "name": name,
        "config": {"vars": [["base_url", BASE]]}})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _scene(client, h, pid, name, g, **kw) -> str:
    r = await client.post("/api/v1/scenarios", headers=h,
                          json={"project_id": pid, "name": name, "step_graph": g, **kw})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _mk_run(session, pid, rid, sid="sc-none"):
    session.add(RunRecord(id=rid, project_id=pid, subject_type="scenario", subject_id=sid,
                          subject_name="D338 引用链", trigger="manual", status="running"))
    await session.commit()


async def _rows(session, rid) -> dict:
    rs = (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == rid)
        .order_by(RunStepResult.step_key, RunStepResult.row_no))).scalars().all()
    return {r.step_key: r for r in rs}


async def _msg(session, rid, key) -> str:
    """某一步的 message：只在 `summary_graph` 的节点 result 里（run_step_result 没这列）。

    口径见 runner 的 `_summary`/`note`：message 进内存 results 与 run.error，
    落库那份只有 detail。报告页那句「第 N 个子步骤 …」就是从快照读的。
    """
    rec = await session.get(RunRecord, rid)
    assert rec is not None and rec.summary_graph is not None, rid
    for n, _p, _d in iter_nodes(rec.summary_graph):
        if n.get("key") == key:
            return str((n.get("result") or {}).get("message") or "")
    raise AssertionError("快照里没有这个 key：" + key)


async def _resolve(session, u, pid, sid, *, perms=None):
    """真服务的调用点：与 handlers._resolve_sub_scenario 同款构造 ServiceCtx。"""
    spec = REGISTRY.get("scenario_resolve")
    assert spec is not None, "scenario_resolve 未注册（create_app 之后才有）"
    ctx = ServiceCtx(entry="http", user_id=u.id, user_name=u.name,
                     is_system_admin=u.is_system_admin, db=session,
                     perms=perms if perms is not None else {"scenario:read"})
    return await spec.handler(spec.model.model_validate({"project_id": pid,
                                                         "scenario_id": sid}), ctx)


async def _resolve_err(session, u, pid, sid, **kw) -> ApiError:
    try:
        await _resolve(session, u, pid, sid, **kw)
    except ApiError as e:
        return e
    raise AssertionError("应当抛 ApiError")


# —— ① 注册形状：内部件不开 HTTP 面 ——————————————————


async def test_resolve_is_internal_and_read(client) -> None:
    """http=None / tool=False：与 api_case_resolve 同族（引擎内部件不进模型视野）。"""
    r = await client.post("/api/v1/scenario_resolve", json={"project_id": "x",
                                                            "scenario_id": "y"})
    assert r.status_code == 404, "内部服务不得暴露 HTTP 路由"
    spec = REGISTRY.get("scenario_resolve")
    assert spec is not None
    assert spec.http is None and spec.tool is False
    assert spec.effect == "read" and spec.perm == "scenario:read"


# —— ② 解析出来的就是引擎要跑的那几样 ——————————————————


async def test_resolve_returns_only_the_executable_shape(
    session, client, make_user
) -> None:
    """字段面钉死：给执行的那几样有，管理属性与一次-run-范围的 env 没有。

    `priority` 与 `env_id` 缺席是裁定（见 ScenarioResolveOut 的 docstring），而
    `max_runtime_ms` **刻意带上又让引擎忽略**——所以它必须在字段面出现。正对照拿同一条
    详情响应读 priority/env_id：证明上面的缺席是「这个契约不含」，不是「库里没这列」。
    """
    u, h = await make_user("d338a1", admin=True)
    pid = await _proj(client, h, "d338a")
    env_id = await _env_row(client, h, pid, "d338a-env")
    kid = await _scene(client, h, pid, "子", graph(send("c.send")),
                       variables={"state": "from-child"}, fail_fast=False,
                       max_runtime_ms=1234, env_id=env_id,
                       common_assertions=[{"type": "status_code", "expected": 200}])
    out = await _resolve(session, u, pid, kid)
    assert out.scenario_id == kid and out.scenario_name == "子"
    assert [n["key"] for n in out.step_graph["nodes"]] == ["c.send"]
    assert out.variables == {"state": "from-child"}
    assert out.fail_fast is False and out.max_runtime_ms == 1234
    assert out.common_assertions == [{"type": "status_code", "expected": 200}]
    dumped = out.model_dump()
    assert "env_id" not in dumped and "priority" not in dumped, \
        "环境是一次 run 的范围，优先级没有执行侧的读者——都不许出现在这个契约里"
    det = await client.get(f"/api/v1/scenarios/{kid}", params={"project_id": pid}, headers=h)
    assert det.status_code == 200, det.text
    assert det.json()["priority"] == "P2" and det.json()["env_id"] == env_id, \
        "正对照：同一行在详情面两个字段都在"


async def test_scenario_variables_are_string_by_contract(
    session, client, make_user
) -> None:
    """契约把 variables 声明成 dict[str,str]（与 ScenarioCreateIn 同一处）→ 写入即挡。

    为什么这条重要：resolve 出口那句 `str(v)` 是第二道保险，不是契约本身。若有人把
    ScenarioCreateIn.variables 放宽成 dict[str, Any]，int 就能进库，模板渲染处
    （render_deep 只吃字符串）会把这一步炸成 error——而场景保存是 201，红要到执行才看见。
    所以两头各钉一次：入口挡住非字符串，出口把「已经存在的脏行」也 stringify。
    """
    u, h = await make_user("d338a2", admin=True)
    pid = await _proj(client, h, "d338b")
    r = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "非 str 变量",
        "step_graph": graph(send("c.send")), "variables": {"n": 7}})
    assert r.status_code == 422, "非字符串变量必须在保存期就挡下：" + r.text
    sid = await _scene(client, h, pid, "子", graph(send("c.send")), variables={"state": "ok"})
    # 正对照：复制出来的场景走同一句出口 stringify（duplicate 那条腿自己 dict(src.variables)）
    cp = await client.post(f"/api/v1/scenarios/{sid}/duplicate", headers=h,
                           json={"project_id": pid, "scenario_id": sid})
    assert cp.status_code in (200, 201), cp.text
    assert (await _resolve(session, u, pid, cp.json()["id"])).variables == {"state": "ok"}


# —— ③ 取不到子场景：一律 not_found，不许退化成「没引用」 ————


async def test_recycled_child_resolves_to_not_found(
    session, client, make_user
) -> None:
    """回收站＝执行侧的「不存在」；保存期那道 unresolved 门是另一头，不互相顶。

    正对照：删除前同一次调用是成功的——否则「404」可能只是 id 传错了。
    """
    u, h = await make_user("d338b1", admin=True)
    pid = await _proj(client, h, "d338c")
    kid = await _scene(client, h, pid, "子", graph(send("c.send")))
    out = await _resolve(session, u, pid, kid)
    assert out.scenario_id == kid, "正对照：删除前查得到"
    r = await client.post("/api/v1/scenario-batch-delete",
                          json={"project_id": pid, "scenario_ids": [kid]}, headers=h)
    assert r.status_code == 200, r.text
    e = await _resolve_err(session, u, pid, kid)
    assert e.http_status == 404 and "回收站" in e.message, e.message
    # 恢复后又查得到：证明判定读的是 status 这一列，不是删除时留下的别的痕迹
    rr = await client.post("/api/v1/scenario-batch-restore",
                           json={"project_id": pid, "scenario_ids": [kid]}, headers=h)
    assert rr.status_code == 200, rr.text
    assert (await _resolve(session, u, pid, kid)).scenario_id == kid


async def test_cross_project_child_is_not_found_not_forbidden(
    session, client, make_user
) -> None:
    """跨项目 id：404「场景不存在」，不是 403——不泄露那个 id 在别处存在。"""
    boss, hb = await make_user("d338b2", admin=True)
    pid_a = await _proj(client, hb, "d338d-a")
    pid_b = await _proj(client, hb, "d338d-b")
    kid = await _scene(client, hb, pid_b, "别家子", graph(send("c.send")))
    e = await _resolve_err(session, boss, pid_a, kid)
    assert e.http_status == 404 and "回收站" not in e.message, e.message
    assert (await _resolve(session, boss, pid_b, kid)).scenario_id == kid, "正对照：自家查得到"


async def test_non_member_is_denied_before_the_row_lookup(
    session, client, make_user
) -> None:
    """不是项目成员 → 403 无此项目权限（身份由发起人 actor 带入，权限不因此放宽）。"""
    boss, hb = await make_user("d338b3", admin=True)
    other, _hh = await make_user("d338b4")
    pid = await _proj(client, hb, "d338e")
    kid = await _scene(client, hb, pid, "子", graph(send("c.send")))
    assert (await _resolve(session, boss, pid, kid)).scenario_id == kid, "正对照：管理员查得到"
    e = await _resolve_err(session, other, pid, kid)
    assert e.http_status == 403 and e.code == "forbidden", e.message


async def test_missing_perm_is_403_naming_the_key(
    session, client, make_user
) -> None:
    """成员但没 scenario:read → 403 且 details 指名这把钥匙（引擎侧折成那一步的 error）。

    两次调用都带成员身份（管理员短路成员校验），唯一变量是 perms 这一层——否则 403 可能
    只是「不是成员」，那条 require 有没有生效根本读不出来。
    """
    boss, hb = await make_user("d338b5", admin=True)
    pid = await _proj(client, hb, "d338f")
    kid = await _scene(client, hb, pid, "子", graph(send("c.send")))
    assert (await _resolve(session, boss, pid, kid)).scenario_id == kid, "正对照：带钥匙查得到"
    e = await _resolve_err(session, boss, pid, kid, perms=set())
    assert e.http_status == 403 and e.code == "insufficient_permission", e.message
    assert e.details == {"perm": "scenario:read"}, e.details


# —— ④ 落库：父步骤与子步骤各占一行，父子靠 parent_step_key 连 ————


async def test_child_rows_persist_under_prefixed_keys_with_parent(
    session, conn, client, make_user, bus
) -> None:
    """一次引用 = 父一行 + 子各一行；子行的 parent_step_key 指向引用它的那一步。

    报告页脱离 step_graph 重建树靠的就是这一列（models.py 的注释），所以树形不能只在
    StepOutcome.children 里存在过——那出了进程就没了。
    """
    u, h = await make_user("d338c1", admin=True)
    pid = await _proj(client, h, "d338g")
    kid = await _scene(client, h, pid, "子", graph(send("c.one"), send("c.two", "two")))
    await _mk_run(session, pid, "r-pair", sid=await _scene(
        client, h, pid, "父", graph(node("flow", "scenario", ref=kid))))
    stats = await run_graph(session, project_id=pid, run_id="r-pair",
                            graph=graph(send("pre"), node("flow", "scenario", ref=kid)),
                            variables={"base": BASE, "tok": "tk"}, transport=TR, bus=bus,
                            actor=await _actor(session, u, pid))
    assert stats["status"] == "passed", stats
    assert _hits == ["order:Bearer tk:open", "order:Bearer tk:open",
                     "order:Bearer tk:two"], "父那一步 + 子场景两步各真发一次"
    rows = await _rows(session, "r-pair")
    assert sorted(rows) == ["flow", "flow.c.one", "flow.c.two", "pre"], sorted(rows)
    assert rows["flow"].kind == "scenario"
    assert [rows["flow"].status, rows["flow.c.one"].status] == ["pass", "pass"]
    assert rows["flow.c.one"].parent_step_key == "flow"
    assert rows["pre"].parent_step_key is None, "顶层步骤没有父：不许把 None 写成空串"
    assert all(r.attempts == 1 for r in rows.values()), "第一次执行不许虚增 attempts"
    # 子行自带请求快照：报告右栏与单步重跑都从这里重建，而不是回头读场景表
    assert rows["flow.c.one"].detail["request"]["url"].endswith("/order")
    assert rows["flow"].detail["scenario_id"] == kid, "父行要能点回被引用的那个场景"


async def test_same_child_twice_writes_disjoint_rows(
    session, conn, client, make_user, bus
) -> None:
    """加前缀的全部理由：同一子场景调两次，明细互不覆盖、attempts 保持 1。

    去掉前缀的话第二次调用会命中同一 (run_id, step_key, row_no) 走 upsert ——
    「这一步又跑了一遍」的假痕迹，而库里只剩一份明细。这里用**两次请求 + 四行 + 全 1
    attempts** 三个读数同时钉住（记忆 第 26 条：缺席断言要有同源的计数）。
    """
    u, h = await make_user("d338c2", admin=True)
    pid = await _proj(client, h, "d338h")
    kid = await _scene(client, h, pid, "子", graph(send("c.send")))
    await _mk_run(session, pid, "r-twice")
    stats = await run_graph(session, project_id=pid, run_id="r-twice",
                            graph=graph(node("q1", "scenario", ref=kid),
                                        node("q2", "scenario", ref=kid)),
                            variables={"base": BASE, "tok": "tk"}, transport=TR, bus=bus,
                            actor=await _actor(session, u, pid))
    assert stats["status"] == "passed", stats
    assert len(_hits) == 2, "两次引用各发一次请求"
    rows = await _rows(session, "r-twice")
    assert sorted(rows) == ["q1", "q1.c.send", "q2", "q2.c.send"], sorted(rows)
    assert all(r.attempts == 1 for r in rows.values()), \
        "两处引用的 key 必须互不相交，否则后一次 upsert 前一次"
    assert rows["q1.c.send"].detail["response"] and rows["q2.c.send"].detail["response"], \
        "两行各自留了响应，不是一份明细被挪了个 key"


async def test_scenario_step_inside_a_loop_keeps_one_row_per_key(
    session, conn, client, make_user, bus
) -> None:
    """循环里的引用步骤：每趟 upsert 同一行，attempts 记趟数（与循环自身同口径）。

    这条是**现状的钉子**，不是新行为：加前缀只区分「哪一步调的」，不区分「第几趟」。
    趟数在 attempts 里、报告取最后一趟的快照（见 _RunState.results 的注释）。
    """
    u, h = await make_user("d338c3", admin=True)
    pid = await _proj(client, h, "d338i")
    kid = await _scene(client, h, pid, "子", graph(send("c.send")))
    await _mk_run(session, pid, "r-loop")
    await run_graph(session, project_id=pid, run_id="r-loop",
                    graph=graph({"key": "L", "kind": "loop", "name": "L", "ref": None,
                                 "disable": False,
                                 "config": {"mode": "count", "max_iter": 3},
                                 "children": [node("L.s", "scenario", ref=kid)]}),
                    variables={"base": BASE, "tok": "tk"}, transport=TR, bus=bus,
                    actor=await _actor(session, u, pid))
    assert len(_hits) == 3, "三趟各发一次"
    rows = await _rows(session, "r-loop")
    assert sorted(rows) == ["L", "L.s", "L.s.c.send"], sorted(rows)
    assert [rows["L.s.c.send"].attempts] == [3], "同一 key 的三趟并成一行的痕迹"


# —— ⑤ 变量分层的落库后果：快照里能看到子层，父层不受污染 ————


async def test_child_layer_appears_in_child_snapshot_only(
    session, conn, client, make_user, bus
) -> None:
    """子场景的 variables 进子步骤的 vars_snapshot，出子场景后父层快照回到调用前那一份。"""
    u, h = await make_user("d338d1", admin=True)
    pid = await _proj(client, h, "d338j")
    kid = await _scene(client, h, pid, "子", graph(send("c.send", "whatever")),
                       variables={"state": "child"})
    await _mk_run(session, pid, "r-var")
    await run_graph(session, project_id=pid, run_id="r-var",
                    graph=graph(node("flow", "scenario", ref=kid),
                                send("post", "parent")),
                    variables={"base": BASE, "tok": "tk", "state": "parent"},
                    transport=TR, bus=bus, actor=await _actor(session, u, pid))
    rows = await _rows(session, "r-var")
    assert rows["flow.c.send"].vars_snapshot["state"] == "child"
    assert rows["post"].vars_snapshot["state"] == "parent", "出子场景要回到调用前那一份"
    assert rows["flow"].vars_snapshot["state"] == "parent", "容器行记的是调用方的层"
    assert _hits == ["order:Bearer tk:whatever", "order:Bearer tk:parent"]


# —— ⑥ 公共断言并集随子步骤落库（R88 那道门的父子半边） ————


async def test_child_rows_carry_the_union_of_common_assertions(
    session, conn, client, make_user, bus
) -> None:
    """子步骤的明细带「父 ∪ 子」那份门，作用域标 scope=common。

    并集这件事在纯内存层已由 test_d338_scenario_engine.py 钉过行为，这里钉的是**落库**：
    报告页与单步重跑读的是 detail.common_assertions（不是场景行），所以那份并集必须
    出现在**子步骤**的行上——挂在父容器行上等于门没作用到任何请求。
    """
    u, h = await make_user("d338e1", admin=True)
    pid = await _proj(client, h, "d338k")
    kid = await _scene(client, h, pid, "子", graph(send("c.send")),
                       common_assertions=[{"type": "header_exists", "expected": "content-type"}])
    parent_only = {"type": "body_contains", "expected": "state"}
    await _mk_run(session, pid, "r-ca")
    stats = await run_graph(session, project_id=pid, run_id="r-ca",
                            graph=graph(node("flow", "scenario", ref=kid)),
                            variables={"base": BASE, "tok": "tk"}, transport=TR, bus=bus,
                            actor=await _actor(session, u, pid), common_assertions=[parent_only])
    assert stats["status"] == "passed", stats
    rows = await _rows(session, "r-ca")
    child = rows["flow.c.send"]
    cfg = child.detail["common_assertions"]
    assert {"type": "header_exists", "expected": "content-type"} in cfg
    assert parent_only in cfg, "父场景的门也要在子步骤上兑现"
    assert [r["scope"] for r in child.detail["assertions"] if r.get("scope")] == \
        ["common", "common"], "两条门各自一条求值行"
    assert all(r["passed"] for r in child.detail["assertions"]), "两条门都得是真判过的绿"
    assert "common_assertions" not in rows["flow"].detail, "容器不发请求，门不落它头上"


async def test_child_gate_reddens_the_run_through_the_parent(
    session, conn, client, make_user, bus
) -> None:
    """子场景自己的门没过 → 子步骤 fail → 父步骤 fail → run failed，且逐层点名。

    点名口径：run.error 抄的是顶层那一步的 message，顶层 message 由 `_named_failure` 生成，
    里面带的是**子步骤的完整 key**。所以这里读的是「父步骤的 message 里有没有那个完整
    key」，不是 message 里随便出现的某个词（祖先容器会转述子孙的话，关键词匹配一层算一层）。
    """
    u, h = await make_user("d338e2", admin=True)
    pid = await _proj(client, h, "d338l")
    kid = await _scene(client, h, pid, "子", graph(send("c.send")),
                       common_assertions=[{"type": "body_contains", "expected": "绝不会出现"}])
    await _mk_run(session, pid, "r-gate")
    stats = await run_graph(session, project_id=pid, run_id="r-gate",
                            graph=graph(node("flow", "scenario", ref=kid)),
                            variables={"base": BASE, "tok": "tk"}, transport=TR, bus=bus,
                            actor=await _actor(session, u, pid))
    assert stats["status"] == "failed", stats
    rows = await _rows(session, "r-gate")
    assert rows["flow.c.send"].status == "fail" and rows["flow"].status == "fail"
    assert [r["scope"] for r in rows["flow.c.send"].detail["assertions"]
            if r.get("scope")] == ["common"], "红是那道门造成的，不是别处"
    assert "第 1 个子步骤 flow.c.send 未通过（fail）" in await _msg(session, "r-gate", "flow")
    rec = await session.get(RunRecord, "r-gate")
    assert rec.status == "failed", rec.status
    assert "flow.c.send" in (rec.error or ""), "结论要点名是哪一步：" + repr(rec.error)


# —— ⑦ summary_graph 只有父图 → 子步骤单步重跑 409 ————————


async def test_child_step_is_not_rerunnable_and_parent_is(
    session, conn, client, make_user, bus
) -> None:
    """已知的刻意分歧：子步骤不在 summary_graph 里 → 单步重跑它 409 snapshot_missing。

    `summary_graph` 是「场景图 ⊕ 每 key 结果」的自包含快照（RF10），子场景的图**不在**
    那次 deep-copy 里——所以重跑只能重建到「引用那一步」这一层（重跑它 = 重跑整个子场景）。
    这条测试同时钉住两半：子步骤 409（限制成立）**且**父步骤 200（不是整条路都坏）。
    """
    u, h = await make_user("d338f1", admin=True)
    pid = await _proj(client, h, "d338m")
    kid = await _scene(client, h, pid, "子", graph(send("c.send")))
    await _mk_run(session, pid, "r-rr")
    await run_graph(session, project_id=pid, run_id="r-rr",
                    graph=graph(node("flow", "scenario", ref=kid)),
                    variables={"base": BASE, "tok": "tk"}, transport=TR, bus=bus,
                    actor=await _actor(session, u, pid))
    rec = await session.get(RunRecord, "r-rr")
    keys = [n["key"] for n, _p, _d in iter_nodes(rec.summary_graph)]
    assert keys == ["flow"], "快照只含本场景的图（子步骤在库里，不在快照里）"
    assert rec.summary_graph["nodes"][0]["result"]["status"] == "pass", "快照给自己上了色"

    bad = await client.post("/api/v1/runs/r-rr/rerun-step", headers=h,
                            json={"project_id": pid, "step_key": "flow.c.send"})
    assert bad.status_code == 409 and bad.json()["code"] == "snapshot_missing", bad.text
    assert "flow.c.send" in bad.json()["message"]

    _hits.clear()
    ok = await client.post("/api/v1/runs/r-rr/rerun-step", headers=h,
                           json={"project_id": pid, "step_key": "flow"})
    assert ok.status_code == 200, ok.text
    assert ok.json()["status"] == "passed", ok.json()
    assert _hits == ["order:Bearer tk:open"], "重跑引用步骤 = 重跑整个子场景"
    child_rows = await _rows(session, ok.json()["run_id"])
    assert sorted(child_rows) == ["flow", "flow.c.send"], "重跑的那场 run 里父子两行齐全"
    assert child_rows["flow.c.send"].detail["request"]["url"].endswith("/order"), \
        "子步骤的请求是从 detail 重建的，不是回头读场景表"


# —— ⑧ 执行期深度闸与保存期那道门用同一把尺 ————


async def test_runtime_and_save_time_depth_rulers_agree(
    session, conn, client, make_user, bus
) -> None:
    """同一条链两头各判一次：保存期 422 报「第 4 层」，执行期在最深那一跳撞闸。

    这条是本批最值钱的钉子：`check_scenario_refs` 接进保存路径（③）之后，任何人改一头的
    层数口径都会让另一头失配——保存期放行而执行期多放一层 = 保存期那道门成摆设；
    反过来则会拦掉一个跑得通的场景。两头都在真库数据上判，纯函数层的桩替不了。

    链的形状：链上共 MAX_SUB_SCENARIO_DEPTH 张已保存的图（恰好合规），再加顶层那跳就是
    上限 + 1 层。保存这一腿现在只能判**拒绝**（越界的图根本存不进库），所以执行期那一腿
    沿用旧形状：顶层图直接交给 `run_graph`，不经保存——这正是「门上线之前既存的那一行」，
    也是执行期那道闸至今不能删的理由。

    正对照有两处，各挡一种假绿：少一层的图在**同一个端点**是 201（证明那发 422 是层数
    带来的，不是「带 scenario 步骤就拦」），以及 422 之后列表里查不到那一行（证明拒绝没
    留下半成品）。
    """
    u, h = await make_user("d338g1", admin=True)
    pid = await _proj(client, h, "d338n")
    # 由内向外建：每张图建之前被引用方的 id 已知；每张图自己单层合规，越界只在跨图那一端存在
    chain = [await _scene(client, h, pid, "链叶", graph(send("leaf.send")))]
    for i in range(MAX_SUB_SCENARIO_DEPTH - 1):
        chain.append(await _scene(client, h, pid, "链中" + str(i),
                                  graph(node("n", "scenario", ref=chain[-1]))))
    assert len(chain) == MAX_SUB_SCENARIO_DEPTH, "脚手架自检：链上图数就是上限"

    # 保存期口径：多一层 → 422，且 issue 指名越界的那一步
    over = graph(node("n", "scenario", ref=chain[-1]))
    r = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "链顶", "step_graph": over})
    assert r.status_code == 422, r.text
    issues = r.json()["details"]["issues"]
    assert [i["code"] for i in issues] == ["scenario_ref_depth"], issues
    assert issues[0]["node_key"] == "n"
    assert "第 " + str(MAX_SUB_SCENARIO_DEPTH + 1) + " 层" in issues[0]["message"]
    # 正对照：同一条链少一层，同一个端点就是 201
    ok = await client.post("/api/v1/scenarios", headers=h, json={
        "project_id": pid, "name": "链顶少一层",
        "step_graph": graph(node("n", "scenario", ref=chain[-2]))})
    assert ok.status_code == 201, "同一条链少一层必须存得下：" + ok.text
    lr = await client.get("/api/v1/scenarios", params={"project_id": pid}, headers=h)
    assert lr.status_code == 200, lr.text
    assert "链顶" not in {x["name"] for x in lr.json()["items"]}, \
        "被 422 拒绝的那一行不许留在库里"

    # 执行期口径：同样越界的一条链不经保存直接投进引擎（顶层那一步换了个 key 名，形状与
    # 上面那张 422 的图一致——门的判据是层数，不是 key）
    await _mk_run(session, pid, "r-deep")
    stats = await run_graph(session, project_id=pid, run_id="r-deep",
                            graph=graph(node("flow", "scenario", ref=chain[-1])),
                            variables={"base": BASE, "tok": "tk"}, transport=TR, bus=bus,
                            actor=await _actor(session, u, pid))
    assert stats["status"] == "failed", stats
    rows = await _rows(session, "r-deep")
    # 撞闸的那一步：child_depth 到 MAX-1 时 h_scenario 自己判 error，父链各留一行容器。
    # key 段数就是层数（每一层加一段 `父key.`），所以这里点出来的段数与保存期那句
    # 「第 4 层」必须是同一个数——两头对不上就是有人改了其中一头的层数口径。
    deep = sorted(k for k, r in rows.items() if r.status == "error")
    assert len(deep) == 1, "只有最深那一跳撞闸：" + repr(sorted(rows))
    assert deep[0] == "flow." + ".".join(["n"] * (MAX_SUB_SCENARIO_DEPTH - 1)), deep[0]
    assert "第 " + str(MAX_SUB_SCENARIO_DEPTH + 1) + " 层" in rows[deep[0]].detail["error"]
    assert _hits == [], "撞闸那一步不展开：一步都不该发出去"
    # 撞闸之前跑掉的父步骤仍在库里（撞闸不是熔断，已跑的部分要留得下来）
    assert sorted(rows) == ["flow"] + ["flow." + ".".join(["n"] * d)
                                       for d in range(1, MAX_SUB_SCENARIO_DEPTH)], sorted(rows)
