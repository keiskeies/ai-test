"""1B T11：scenario_run / scenario_debug / run_cancel / run_rerun_step @service。

计划 Step 1 判据 + T11 落地裁定：
  ① scenario_run（inline）→ 轮询到终态、明细齐全、summary_graph 每 key 有状态、
     冗余列回写、trigger=manual、created_by 落库；
  ② scenario_debug 跑**传入**图而非库里的（Review Focus 11 / §11.5.6），trigger=debug，
     图快照随 run 行走（裁定①：queued 自包含），且 **debug 不回写 last_run_***——
     debug 是过程不是结论，「最近结果」只认真执行；
  ③ run_cancel 落在 sleep 中间 → cancelled；已完成步骤保留；终态再取消 → 409；
  ④ run_rerun_step 经 HTTP：靶场计数 ==1、上游 extract 的 ${uid} 仍可用、
     stats.rerun_of 指回原 run；bogus step_key → 409 snapshot_missing；
  ⑤ Agent 入口 trigger 自动 agent（ctx.entry），HTTP 入口恒 manual——trigger 是事实，
     不许调用方自选（schedule/webhook 链路 1B 还不存在）；
  ⑥ 重复投递同一 run 不双写步骤（幂等）。

手法沿用 T9：inline 档 + fakeredis 全局 bus + set_debug_transport 注内存靶
（裁定②：HTTP 通道递不进 transport，走 1A 同款模块钩子）。
"""
from __future__ import annotations

import asyncio
import time

import pytest
from fakeredis import FakeAsyncRedis
from fastapi import FastAPI
from fastapi.responses import JSONResponse
from httpx import ASGITransport
from sqlalchemy import func, select

from app.core.eventbus import init_bus
from app.modules.execution.models import RunEvent, RunRecord, RunStepResult

target = FastAPI()
_hits: list[str] = []


@target.get("/ping")
async def ping():
    _hits.append("ping")
    return JSONResponse({"pong": True})


@target.get("/login")
async def login():
    _hits.append("login")
    return JSONResponse({"uid": 42})


@target.get("/order/{oid}")
async def order(oid: str):
    _hits.append("order:" + oid)
    return JSONResponse({"ok": True})


TR = ASGITransport(app=target)
BASE = "http://tp-target"


@pytest.fixture(autouse=True)
def _reset_hits():
    _hits.clear()
    yield
    _hits.clear()


@pytest.fixture(autouse=True)
def _boot_registry():
    from app.main import create_app

    create_app()


@pytest.fixture()
def fake_bus():
    return init_bus(client=FakeAsyncRedis(decode_responses=True))


@pytest.fixture(autouse=True)
def _transport_hook():
    from app.modules.scenario.services import set_debug_transport

    set_debug_transport(lambda: TR)
    yield
    set_debug_transport(None)


def _graph(*nodes):
    return {"version": 1, "nodes": list(nodes)}


def _node(key, kind, *, config=None, children=None, **extra):
    n = {"key": key, "kind": kind, "name": key, "ref": None,
         "config": config or {}, "children": children or []}
    n.update(extra)
    return n


async def _setup(client, make_user, tag, *, graph=None, **scen_kw):
    u, h = await make_user("t11" + tag)
    pid = (await client.post("/api/v1/projects", json={"name": "t11p" + tag},
                             headers=h)).json()["id"]
    g = graph if graph is not None else _graph(
        _node("s1", "set_var", config={"vars": {"a": "1"}}),
        _node("s2", "http_direct", config={"url": BASE + "/ping", "method": "GET"}))
    sid = (await client.post("/api/v1/scenarios", headers=h,
                             json={"project_id": pid, "name": "场景" + tag,
                                   "step_graph": g, **scen_kw})).json()["id"]
    return u, h, pid, sid


async def _wait_terminal(session, run_id, timeout=20.0):
    """与 T9 同法：终态 + run_end 事件都到位才算完（run_end 在 commit 之后补发）。"""
    t0 = time.perf_counter()
    while True:
        await session.rollback()
        rec = await session.get(RunRecord, run_id)
        await session.refresh(rec)
        if rec.status in ("passed", "failed", "error", "cancelled"):
            n = await session.scalar(select(func.count()).select_from(RunEvent)
                                     .where(RunEvent.run_id == run_id,
                                            RunEvent.type == "run_end"))
            if n:
                return rec
        if time.perf_counter() - t0 > timeout:
            raise AssertionError("run 未在 " + str(timeout) + "s 内进入终态+run_end："
                                 + rec.status)
        await asyncio.sleep(0.05)


# —— ① scenario_run 端到端 ——————————————————————————————


async def test_scenario_run_end_to_end(session, client, make_user, fake_bus) -> None:
    u, h, pid, sid = await _setup(client, make_user, "a")
    uid = u.id  # 先取标量：_wait_terminal 的 rollback 会过期实例（MissingGreenlet 的坑）
    r = await client.post(f"/api/v1/scenarios/{sid}/run", headers=h,
                          json={"project_id": pid})
    assert r.status_code == 200, r.text
    body = r.json()
    run_id = body["run_id"]
    assert body["status"] == "queued", "投递语义：返回时还没跑完"
    done = await _wait_terminal(session, run_id)
    assert done.status == "passed", (done.status, done.error)
    assert done.trigger == "manual" and done.created_by == uid
    assert done.summary_graph and all("result" in n for n in done.summary_graph["nodes"]), \
        "summary_graph 每 key 有状态（报告页整树上色的前提）"
    steps = (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == run_id))).scalars().all()
    assert {s.step_key for s in steps} == {"s1", "s2"} and all(s.status == "pass" for s in steps)
    from app.modules.scenario.models import Scenario

    # 「最近结果」的回写排在 run_end 发布之后（_run_claimed 的刻意顺序：先让 SSE 消费方
    # 拿到终态，冗余列是派生数据），所以这里必须等。
    # **每轮先 rollback**：库是 REPEATABLE-READ（实测 @@transaction_isolation），
    # 事务的快照在首次 SELECT 就定死，此后 refresh 只会被同一份快照答同一个旧值——
    # 光加超时轮询等于「闭着眼睛多等 10 秒」，满载下必红（本条上一版就这么红给我看的）。
    # rollback 结束当前事务，下一轮才看得到别的连接在那之后 commit 的回写。同法见 _wait_terminal。
    t0 = time.perf_counter()
    while True:
        await session.rollback()
        sc = await session.get(Scenario, sid)
        await session.refresh(sc)
        if sc.last_run_status is not None or time.perf_counter() - t0 > 10:
            break
        await asyncio.sleep(0.05)
    assert sc.last_run_status == "passed", "真执行必须回写「最近结果」（T10 列表页数据源）"


async def test_scenario_run_recycled_404(session, client, make_user, fake_bus) -> None:
    _u, h, pid, sid = await _setup(client, make_user, "gone")
    assert (await client.post(f"/api/v1/scenarios/{sid}/delete",
                              json={"project_id": pid}, headers=h)).status_code == 200
    before = await session.scalar(select(func.count()).select_from(RunRecord))
    r = await client.post(f"/api/v1/scenarios/{sid}/run", headers=h,
                          json={"project_id": pid})
    assert r.status_code == 404
    after = await session.scalar(select(func.count()).select_from(RunRecord))
    assert after == before, "回收站场景不许留下 queued 孤儿 run"


# —— ② debug 跑传入图；不回写冗余列 ——————————————————————


async def test_debug_runs_passed_graph_not_saved(session, client, make_user,
                                                 fake_bus) -> None:
    saved = _graph(_node("keep", "set_var", config={"vars": {"k": "1"}}))
    u, h, pid, sid = await _setup(client, make_user, "dbg", graph=saved)
    dbg = _graph(_node("dbg", "http_direct",
                       config={"url": BASE + "/ping", "method": "GET"}))
    r = await client.post(f"/api/v1/scenarios/{sid}/debug", headers=h,
                          json={"project_id": pid, "graph": dbg,
                                "variables": {}})
    assert r.status_code == 200, r.text
    run_id = r.json()["run_id"]
    done = await _wait_terminal(session, run_id)
    assert done.status == "passed", (done.status, done.error)
    assert _hits == ["ping"], "跑的是传入图里的 dbg 步，不是库里的 keep"
    assert done.trigger == "debug"
    assert done.request_snapshot and done.request_snapshot["graph"]["nodes"][0]["key"] == "dbg", \
        "裁定①：debug 的图随 run 行走，queued 自包含"
    from app.modules.scenario.models import Scenario

    sc = await session.get(Scenario, sid)
    await session.refresh(sc)
    assert sc.last_run_status is None, "debug 是过程不是结论：不许污染「最近结果」"
    # 报告中心默认过滤 debug（Review Focus 11），运行记录页可见
    assert (await client.get("/api/v1/reports", params={"project_id": pid},
                             headers=h)).json()["items"] == []
    assert len((await client.get("/api/v1/runs", params={"project_id": pid},
                                 headers=h)).json()["items"]) == 1


async def test_debug_invalid_graph_422(session, client, make_user, fake_bus) -> None:
    _u, h, pid, sid = await _setup(client, make_user, "dbg2")
    r = await client.post(f"/api/v1/scenarios/{sid}/debug", headers=h, json={
        "project_id": pid, "graph": _graph(_node("x", "no_such_kind"))})
    assert r.status_code == 422, r.text


async def test_debug_draft_fail_fast_wins_over_saved(session, client, make_user,
                                                     fake_bus) -> None:
    """T11 裁定①的补刀：debug 快照里 fail_fast 必须取**草稿**，不是库里的行。

    抽屉里改了「忽略继续」（draft fail_fast=false）但没保存就点调试：
    执行必须按草稿继续跑后续步骤。旧行为拿的是 SAVED 行的 fail_fast=true，
    抽屉显示草稿策略、执行用旧策略——同一个函数里自相矛盾（截图即穿帮）。
    """
    _u, h, pid, sid = await _setup(client, make_user, "ff1", fail_fast=True)
    failing = _graph(
        _node("bad", "http_direct",
              config={"url": BASE + "/ping", "method": "GET",
                      "assertions": [{"type": "status_code", "expected": 599}]}),
        _node("after", "set_var", config={"vars": {"z": "1"}}))
    r = await client.post(f"/api/v1/scenarios/{sid}/debug", headers=h, json={
        "project_id": pid, "graph": failing, "fail_fast": False})
    assert r.status_code == 200, r.text
    done = await _wait_terminal(session, r.json()["run_id"])
    assert done.request_snapshot["fail_fast"] is False, \
        "入队快照必须记草稿的 fail_fast（执行了什么以入队快照为准）"
    rows = {s.step_key: s.status for s in (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == done.id))).scalars().all()}
    assert rows["bad"] == "fail" and rows["after"] == "pass", \
        "草稿 fail_fast=false：首步失败后续照跑，不许 skip（" + str(rows) + "）"
    assert done.status == "failed"


async def test_debug_fail_fast_defaults_to_saved_row(session, client, make_user,
                                                     fake_bus) -> None:
    """不带 fail_fast 的 debug 继承保存行（缺省不是第三种策略，是「没改」）。"""
    _u, h, pid, sid = await _setup(client, make_user, "ff2", fail_fast=True)
    failing = _graph(
        _node("bad", "http_direct",
              config={"url": BASE + "/ping", "method": "GET",
                      "assertions": [{"type": "status_code", "expected": 599}]}),
        _node("after", "set_var", config={"vars": {"z": "1"}}))
    r = await client.post(f"/api/v1/scenarios/{sid}/debug", headers=h, json={
        "project_id": pid, "graph": failing})
    assert r.status_code == 200, r.text
    done = await _wait_terminal(session, r.json()["run_id"])
    assert done.request_snapshot["fail_fast"] is True
    rows = {s.step_key: s.status for s in (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == done.id))).scalars().all()}
    assert rows["bad"] == "fail" and rows["after"] == "skip", \
        "继承保存行的 fail_fast=true：后续必须 skip（" + str(rows) + "）"


# —— ③ 取消 ——————————————————————————————————————————


async def test_run_cancel_mid_sleep_and_recancel_409(session, client, make_user,
                                                     fake_bus) -> None:
    g = _graph(_node("s1", "set_var", config={"vars": {"kept": "yes"}}),
               _node("s2", "sleep", config={"ms": 30000}))
    _u, h, pid, sid = await _setup(client, make_user, "c", graph=g)
    run_id = (await client.post(f"/api/v1/scenarios/{sid}/run", headers=h,
                                json={"project_id": pid})).json()["run_id"]
    t0 = time.perf_counter()
    while True:  # sleep 真在睡了（两条 step/running 事件）才叫「落在中间」
        await session.rollback()
        n = await session.scalar(select(func.count()).select_from(RunEvent)
                                 .where(RunEvent.run_id == run_id,
                                        RunEvent.type == "step/running"))
        if n >= 2 or time.perf_counter() - t0 > 10:
            break
        await asyncio.sleep(0.05)
    assert n >= 2
    r = await client.post(f"/api/v1/runs/{run_id}/cancel", headers=h,
                          json={"project_id": pid})
    assert r.status_code == 200, r.text
    done = await _wait_terminal(session, run_id, timeout=8.0)
    assert done.status == "cancelled"
    await session.rollback()
    s1 = (await session.execute(select(RunStepResult).where(
        RunStepResult.run_id == run_id, RunStepResult.step_key == "s1"))).scalar_one()
    assert s1.status == "pass", "已完成步骤保留可读（§8.2）"
    again = await client.post(f"/api/v1/runs/{run_id}/cancel", headers=h,
                              json={"project_id": pid})
    assert again.status_code == 409 and again.json()["code"] == "already_finished", \
        "取消一个跑完的 run 是点错了，不许假装成功"


# —— ④ 单步重跑接线 ————————————————————————————————————


async def test_rerun_step_via_http(session, client, make_user, fake_bus) -> None:
    g = _graph(_node("lg", "http_direct",
                     config={"url": BASE + "/login", "method": "GET"}),
               _node("xt", "extract", config={"rules": [{"var": "uid", "expr": "$.uid"}]}),
               _node("pb", "http_direct",
                     config={"url": BASE + "/order/${uid}", "method": "GET"}))
    _u, h, pid, sid = await _setup(client, make_user, "rs", graph=g)
    src = (await client.post(f"/api/v1/scenarios/{sid}/run", headers=h,
                             json={"project_id": pid})).json()["run_id"]
    await _wait_terminal(session, src)
    assert _hits.count("order:42") == 1

    r = await client.post(f"/api/v1/runs/{src}/rerun-step", headers=h,
                          json={"project_id": pid, "step_key": "pb"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "passed", body  # 同步等待：响应即终态（裁定⑤）
    assert _hits.count("order:42") == 2 and _hits.count("login") == 1, \
        "只重跑 pb 一步，且快照里的 uid 还在（上游 extract 没重放）"
    new = await session.get(RunRecord, body["run_id"])
    assert new.stats["rerun_of"] == src and new.stats["rerun_step"] == "pb"

    bad = await client.post(f"/api/v1/runs/{src}/rerun-step", headers=h,
                            json={"project_id": pid, "step_key": "nope"})
    assert bad.status_code == 409 and bad.json()["code"] == "snapshot_missing"


# —— ⑤ trigger 口径 ——————————————————————————————————


async def test_agent_entry_trigger_agent_http_manual(session, client, make_user,
                                                     fake_bus) -> None:
    """trigger 是事实记录：HTTP 入口恒 manual，Agent 入口（ctx.entry=agent）自动 agent。"""
    from app.core.service import ServiceCtx
    from app.modules.scenario import schemas, services

    u, h, pid, sid = await _setup(client, make_user, "trig")
    uid, uname, uadmin = u.id, u.name, bool(u.is_system_admin)  # 先取标量（同 ① 的坑）
    run_id = (await client.post(f"/api/v1/scenarios/{sid}/run", headers=h,
                                json={"project_id": pid})).json()["run_id"]
    assert (await session.get(RunRecord, run_id)).trigger == "manual"

    actx = ServiceCtx(entry="agent", user_id=uid, user_name=uname,
                      is_system_admin=uadmin, perms=set(), db=session)
    out = await services.scenario_run(
        schemas.ScenarioRunIn(project_id=pid, scenario_id=sid), actx)
    assert (await session.get(RunRecord, out.run_id)).trigger == "agent"


# —— ⑥ 幂等：重复投递同一 run 不双写 ————————————————————


async def test_double_delivery_is_idempotent(session, client, make_user,
                                             fake_bus) -> None:
    """重复投递同一 run（消息重投的最坏形状）：第二次 _amain 必须直接退出，不双写。

    先 new_run 造 queued 行再手工投两次：走 HTTP 的 run 第一次就被 inline 协程领走，
    没法在它之后可靠地再投同一条——幂等门判的是「非 queued 直接退出」，直接喂给它。
    """
    from app.modules.execution.services import new_run
    from app.modules.scenario.orchestration import _amain

    _u, _h, pid, sid = await _setup(client, make_user, "idem")
    rec = await new_run(session, project_id=pid, subject_type="scenario",
                        subject_id=sid, subject_name="幂等", trigger="manual",
                        created_by=None, env_id=None, env_name=None)
    rid = rec.id
    await session.commit()
    await _amain(rid, bus=fake_bus, transport=TR)
    await session.rollback()
    mid = (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == rid))).scalars().all()
    assert mid and all(r.attempts == 1 for r in mid)
    await _amain(rid, bus=fake_bus, transport=TR)  # 第二次投递：必须直接退出
    await session.rollback()
    rows = (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == rid))).scalars().all()
    assert len(rows) == len(mid) and all(r.attempts == 1 for r in rows), \
        "重复投递不双写步骤（非 queued 直接退出，T9 幂等门的对外承诺）"
    assert (await session.get(RunRecord, rid)).status == "passed"
