"""T20b 场景级公共断言（common_assertions）专项测试（计划 R85 落地修正）。

钉住的口径（缺一即是回归）：
  ① 全过 → run 仍 passed，公共断言不影响原结论；
  ② 任一失败 → run 判 **failed**（不是 error：断言没过与跑不动是两个世界，§8.6），
     message 指名是哪条断言没过（复用 _describe_assertions 口径），逐行结果进 stats；
  ③ last_response 为 None（末步没发请求）→ **不判**：run 结论照旧、无断言行——
     拿「没响应」冒充「断言失败」是假红；
  ④ 步骤层已有 failed 时不被公共断言改写 message（更高的事实层优先），但求值行照记；
  ⑤ 资产往返：保存 → GET 原样；UpdateIn 用 common_assertions_set 显式声明位
     （None=不改，set+[]=清空，不许一值两义——与 max_runtime_set 同款）；
  ⑥ debug 也生效：公共断言随入队快照走（裁定①同源），且 debug 仍不回写 last_run_*。

手法沿用 test_scenario_run：inline 档 + fakeredis 全局 bus + set_debug_transport 注内存靶。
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


TR = ASGITransport(app=target)
BASE = "http://tp-target"

PASS_CA = [{"type": "status_code", "expected": 200}, {"type": "body_contains", "expected": "pong"}]
FAIL_CA = [{"type": "status_code", "expected": 599}]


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
    _u, h = await make_user("t20b" + tag)
    pid = (await client.post("/api/v1/projects", json={"name": "t20bp" + tag},
                             headers=h)).json()["id"]
    g = graph if graph is not None else _graph(
        _node("s1", "set_var", config={"vars": {"a": "1"}}),
        _node("s2", "http_direct", config={"url": BASE + "/ping", "method": "GET"}))
    sid = (await client.post("/api/v1/scenarios", headers=h,
                             json={"project_id": pid, "name": "场景" + tag,
                                   "step_graph": g, **scen_kw})).json()["id"]
    return h, pid, sid


async def _wait_terminal(session, run_id, timeout=20.0):
    """与 T9/T11 同法：终态 + run_end 事件都到位才算完。
    每轮先 rollback：库是 REPEATABLE-READ，事务快照在首次 SELECT 就冻结，
    不 rollback 的轮询永远读旧值（见 test_scenario_run._wait_terminal 的教训）。"""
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


# —— ① 全过 → passed ——————————————————————————————————


async def test_common_assertions_all_pass_keeps_passed(session, client, make_user,
                                                        fake_bus) -> None:
    h, pid, sid = await _setup(client, make_user, "pass", common_assertions=PASS_CA)
    run_id = (await client.post(f"/api/v1/scenarios/{sid}/run", headers=h,
                                json={"project_id": pid})).json()["run_id"]
    done = await _wait_terminal(session, run_id)
    assert done.status == "passed", (done.status, done.error)
    assert done.stats.get("common_assertions") and all(
        r["passed"] for r in done.stats["common_assertions"]), \
        "启用且有响应时逐行结果要进 stats（报告页逐行展示的数据源）"


# —— ② 有败 → failed + message 指名 ——————————————————————


async def test_common_assertions_failure_fails_run(session, client, make_user,
                                                   fake_bus) -> None:
    h, pid, sid = await _setup(client, make_user, "fail", common_assertions=FAIL_CA)
    run_id = (await client.post(f"/api/v1/scenarios/{sid}/run", headers=h,
                                json={"project_id": pid})).json()["run_id"]
    done = await _wait_terminal(session, run_id)
    # failed 不是 error：步骤全过、跑是跑动了，只是质量门没过（§8.6 两个世界）
    assert done.status == "failed", (done.status, done.error)
    assert "公共断言未通过" in (done.error or ""), done.error
    assert "status_code" in (done.error or "") and "599" in (done.error or ""), \
        "message 必须指名是哪条断言没过（_describe_assertions 口径）：" + str(done.error)
    rows = done.stats.get("common_assertions")
    assert rows and rows[0]["passed"] is False and rows[0]["expected"] == 599
    # 步骤本身全过：败因只在场景级质量门
    steps = (await session.execute(
        select(RunStepResult).where(RunStepResult.run_id == run_id))).scalars().all()
    assert all(s.status == "pass" for s in steps)


# —— ③ 无响应 → 不判（假红禁令）————————————————————————


async def test_common_assertions_no_response_not_judged(session, client, make_user,
                                                        fake_bus) -> None:
    """纯 set_var 场景：末步没发请求，last_response 为 None。
    拿「没响应」冒充「断言失败」是假红——必须不判、不报错、不产生断言行。"""
    g = _graph(_node("s1", "set_var", config={"vars": {"a": "1"}}))
    h, pid, sid = await _setup(client, make_user, "noresp", graph=g,
                               common_assertions=FAIL_CA)
    run_id = (await client.post(f"/api/v1/scenarios/{sid}/run", headers=h,
                                json={"project_id": pid})).json()["run_id"]
    done = await _wait_terminal(session, run_id)
    assert done.status == "passed", \
        "没响应 ≠ 断言失败：" + str((done.status, done.error))
    assert "common_assertions" not in done.stats, "不判就不许产生断言行"
    assert not _hits


# —— ④ 步骤层结论优先，求值行照记 ——————————————————————


async def test_common_assertions_do_not_rewrite_step_failure_message(
        session, client, make_user, fake_bus) -> None:
    """步骤已经 fail（run=failed，message 归步骤）时，公共断言不抢话术；
    但求值行仍要进 stats——报告页不能因为结论已红就丢掉质量门明细。"""
    g = _graph(_node("s1", "http_direct", config={
        "url": BASE + "/ping", "method": "GET",
        "assertions": [{"type": "status_code", "expected": 599}]}))
    h, pid, sid = await _setup(client, make_user, "prio", graph=g,
                               common_assertions=FAIL_CA)
    run_id = (await client.post(f"/api/v1/scenarios/{sid}/run", headers=h,
                                json={"project_id": pid})).json()["run_id"]
    done = await _wait_terminal(session, run_id)
    assert done.status == "failed"
    assert "公共断言" not in (done.error or ""), \
        "步骤失败的 message 是更高的事实层，不被公共断言改写：" + str(done.error)
    assert done.stats.get("common_assertions"), "求值行照记"


# —— ⑤ 资产往返 + UpdateIn 显式声明位 ——————————————————


async def test_common_assertions_asset_roundtrip(client, make_user) -> None:
    h, pid, sid = await _setup(client, make_user, "rt")

    async def _get():
        r = await client.get(f"/api/v1/scenarios/{sid}", params={"project_id": pid},
                             headers=h)
        assert r.status_code == 200, r.text
        return r.json()

    async def _patch(**kw):
        cur = await _get()
        r = await client.patch(f"/api/v1/scenarios/{sid}", headers=h,
                               json={"project_id": pid, "scenario_id": sid,
                                     "version": cur["version"], **kw})
        assert r.status_code == 200, r.text
        return r.json()

    assert (await _get())["common_assertions"] == [], "未配置 = 空列表语义"
    out = await _patch(common_assertions=PASS_CA, common_assertions_set=True)
    assert out["common_assertions"] == PASS_CA, "保存 → 响应原样"
    assert (await _get())["common_assertions"] == PASS_CA, "保存 → GET 原样（资产往返）"
    # 不带声明位的 PATCH 不许把它悄悄清掉（None 只表示「不改」）
    out = await _patch(name="改名后的场景")
    assert out["common_assertions"] == PASS_CA, "缺省 = 不改"
    out = await _patch(common_assertions=[], common_assertions_set=True)
    assert out["common_assertions"] == [], "set=True + [] = 清空并停用"
    assert (await _get())["common_assertions"] == []


# —— ⑥ debug 同路：读入队快照 ——————————————————————————


async def test_common_assertions_applies_to_debug(session, client, make_user,
                                                  fake_bus) -> None:
    h, pid, sid = await _setup(client, make_user, "dbg", common_assertions=FAIL_CA)
    dbg = _graph(_node("dbg", "http_direct",
                       config={"url": BASE + "/ping", "method": "GET"}))
    r = await client.post(f"/api/v1/scenarios/{sid}/debug", headers=h,
                          json={"project_id": pid, "graph": dbg, "variables": {}})
    assert r.status_code == 200, r.text
    done = await _wait_terminal(session, r.json()["run_id"])
    assert done.status == "failed", "debug 与 manual 同路：公共断言必须生效"
    assert "公共断言未通过" in (done.error or "")
    assert done.request_snapshot.get("common_assertions") == FAIL_CA, \
        "裁定①同源：公共断言随入队快照走，执行以快照为准"
    assert done.trigger == "debug"
    from app.modules.scenario.models import Scenario

    sc = await session.get(Scenario, sid)
    await session.refresh(sc)
    assert sc.last_run_status is None, "debug 不回写「最近结果」（既有裁定不许动）"
