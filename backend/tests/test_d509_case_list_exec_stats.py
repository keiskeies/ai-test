"""D509 用例列表补 MS 的「执行结果 / 通过率」两列。

MS 口径（源码 ExtApiTestCaseMapper.xml 核实，只读语义不抄代码）：
- `execResult` = 这条用例**最近一次**执行的结果（api_definition_exec_result 按
  resource_id 取最新一条）；
- `passRate` = **历史全量**的通过次数 / 总执行次数（SUM(status='success')/COUNT(*)）。
两者都落在用例行上。我方 run_record（subject_type="api_case"）就是那张历史表。

钉五条：
1. 没跑过的用例：last_run_status=None、last_run_at=None、pass_total=0——前端据此画
   「—」，不是「失败」也不是 0%（「没数据」与「跑挂了」是两句话）。
2. 多次执行取**最新**：先 failed 后 passed → last_run_status=passed；
   pass_rate 是历史口径 1/2=0.5，**不许**被最新一次抹成 1.0（MS 同款分母）。
3. 批量不是逐行：一页 N 条用例，聚合查询次数不随 N 涨（N+1 就是 N）。
4. 跨项目不串味：另一项目同名 subject 的 run 不许贴到本项目的行上。
5. 造不出假数据：api_case_run 之后列表必须立刻看得见结果（执行是唯一的写入方）。
"""
from __future__ import annotations

import asyncio

import httpx
from fastapi import FastAPI

_BASE = "/api/v1"


def _make_target():
    app = FastAPI()

    @app.get("/ping")
    async def ping(q: str = ""):
        return {"pong": True, "q": q}

    return app


def _inject() -> None:
    from app.modules.api_test import services as svc

    svc.set_debug_transport(lambda: httpx.ASGITransport(app=_make_target()))


def _reset() -> None:
    from app.modules.api_test import services as svc

    svc.set_debug_transport(None)


async def _setup(client, make_user, tag):
    _, hb = await make_user("c509boss" + tag)
    r = await client.post(_BASE + "/projects", json={"name": "p509" + tag}, headers=hb)
    pid = r.json()["id"]
    return hb, pid


async def _mk(client, h, pid, name="查询订单"):
    r = await client.post(_BASE + "/api-definitions", json={
        "project_id": pid, "name": name, "method": "GET", "path": "/ping",
        "request": {"method": "GET", "url": "http://target/ping",
                    "assertions": [{"type": "status_code", "expected": 200}]}}, headers=h)
    assert r.status_code == 201, r.text
    d = r.json()
    r = await client.post(_BASE + "/api-cases", json={
        "project_id": pid, "definition_id": d["id"], "name": name + "用例"}, headers=h)
    assert r.status_code == 201, r.text
    return d["id"], r.json()["id"]


def _fail_run(client, h, pid, cid):
    """把断言期望改成 500 再跑：请求真发、断言必挂 → run_record 落 failed。"""
    return client.patch(_BASE + "/api-cases/" + cid, json={
        "project_id": pid, "assertions": [{"type": "status_code", "expected": 500}]}, headers=h)


async def _run(client, h, pid, cid, *, ok=True):
    if not ok:
        assert (await _fail_run(client, h, pid, cid)).status_code == 200
    else:
        assert (await client.patch(_BASE + "/api-cases/" + cid, json={
            "project_id": pid, "assertions": [{"type": "status_code", "expected": 200}]},
            headers=h)).status_code == 200
    r = await client.post(_BASE + "/api-cases/" + cid + "/run",
                          json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def _list(client, h, pid, did):
    r = await client.get(_BASE + "/api-cases",
                         params={"project_id": pid, "definition_id": did}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()["items"]


async def test_never_run_case_says_none_not_zero(client, make_user) -> None:
    """没跑过：三格全空（None/None/0）——前端画「—」，不是 0% 也不是失败。"""
    _reset()
    h, pid = await _setup(client, make_user, "A")
    did, cid = await _mk(client, h, pid)
    rows = await _list(client, h, pid, did)
    assert rows[0]["last_run_status"] is None
    assert rows[0]["last_run_at"] is None
    assert rows[0]["pass_total"] == 0
    assert rows[0]["pass_passed"] == 0
    assert rows[0]["pass_rate"] is None


async def test_latest_result_and_historical_rate(client, make_user) -> None:
    """先挂后过：结果=最新（passed），通过率=历史（1/2）。"""
    _reset()
    try:
        _inject()
        h, pid = await _setup(client, make_user, "B")
        did, cid = await _mk(client, h, pid)
        await _run(client, h, pid, cid, ok=False)
        rows = await _list(client, h, pid, did)
        assert rows[0]["last_run_status"] == "failed"
        assert rows[0]["pass_total"] == 1 and rows[0]["pass_rate"] == 0.0
        assert rows[0]["pass_passed"] == 0
        # run_record.created_at 是 DATETIME（无 fsp，MySQL 按秒四舍五入）：同一秒里的两次
        # 执行**分不出先后**（id 是 uuid4，无时序），「取最新」在这种情况下无从判定。
        # 跨过一秒再跑，测的才是「取最新」这条口径本身，而不是赌存储顺序。
        await asyncio.sleep(1.1)
        await _run(client, h, pid, cid, ok=True)
        rows = await _list(client, h, pid, did)
        r = rows[0]
        assert r["last_run_status"] == "passed"
        assert r["last_run_id"], "结果徽标要能点开最近报告，得带回 run id"
        assert r["last_run_at"], "跑过一次就该有最近执行时间"
        assert r["pass_total"] == 2
        # 历史口径：1 过 1 挂 = 0.5；被最新一次抹成 1.0 就丢了「曾经挂过」的事实
        assert r["pass_rate"] == 0.5, r["pass_rate"]
    finally:
        _reset()


async def test_aggregation_is_batched_not_per_row(client, make_user, monkeypatch) -> None:
    """一页 3 条用例，run 聚合查询 ≤2 次（最新态 + 通过率各一次批量），不逐行问。"""
    _reset()
    h, pid = await _setup(client, make_user, "C")
    did, _cid = await _mk(client, h, pid, name="甲")
    for n in ("乙", "丙"):
        assert (await client.post(_BASE + "/api-cases", json={
            "project_id": pid, "definition_id": did, "name": n + "用例"},
            headers=h)).status_code == 201

    from app.modules.api_test import case_services as cs

    calls = {"n": 0}
    orig = cs._run_exec_stats

    async def counting(db, project_id, case_ids):
        calls["n"] += 1
        return await orig(db, project_id, case_ids)

    monkeypatch.setattr(cs, "_run_exec_stats", counting)
    rows = await _list(client, h, pid, did)
    assert len(rows) == 3
    assert calls["n"] <= 2, f"run 聚合跑了 {calls['n']} 次（应按页批量）"


async def test_other_project_runs_do_not_leak(client, make_user) -> None:
    """subject_id 不设跨项目外键：另一项目的同名 run 不许贴到本项目的行上。"""
    _reset()
    h_a, pid_a = await _setup(client, make_user, "D")
    h_b, pid_b = await _setup(client, make_user, "E")
    did_a, cid_a = await _mk(client, h_a, pid_a)
    did_b, cid_b = await _mk(client, h_b, pid_b)
    assert cid_a != cid_b
    # B 项目真跑一次；A 项目的列表必须毫发无损
    _inject()
    try:
        await _run(client, h_b, pid_b, cid_b, ok=True)
    finally:
        _reset()
    rows = await _list(client, h_a, pid_a, did_a)
    assert rows[0]["last_run_status"] is None
    assert rows[0]["pass_total"] == 0
    rows_b = await _list(client, h_b, pid_b, did_b)
    assert rows_b[0]["last_run_status"] == "passed"
