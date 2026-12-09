"""D459 判据刀：平铺 CASE 视图真的能把 run_record 的最近结果读出来。

钉的契约（都是这页被写出来却没被任何一条测试跑过时漏掉的那一类）：

1. **表名反射的列必须真在真表上。** 本文件的第一个断言没有任何业务含义——它只是
   GET 一次 `/api-case-view` 并要求 200。这条腿出生时就是红的：`case_view_services`
   反射 run_record 时漏了 `project_id`，而 WHERE 里用了它，SQLAlchemy 在**查询构造期**
   抛 `AttributeError: project_id` → 端点 500 → 前端 `silent: true` 把错误咽成空表。
   反射列名的唯一真源是 `execution/models.py`，跨模块又不许 import 模型（契约 1），
   所以只有"真发一次请求"能证明反射没写错。
2. **最近结果取的是真数据，不是占位。** 跑一次用例后 `last_run_status` 必须是
   run_record.status 的原值（passed），`last_run_at` 非空；没跑过的另一个用例两列皆
   null —— 这一对照排除「永远返回 null」和「永远返回同一格」两种假绿。
3. **回收接口的用例不进平铺视图**（文件头写死的行集口径：可达性跟着定义走）。
"""
from __future__ import annotations

import httpx
from fastapi import FastAPI

_BASE = "/api/v1"


def _make_target():
    app = FastAPI()

    @app.get("/ping")
    async def ping() -> dict:
        return {"pong": True}

    return app


TARGET = _make_target()


def _inject() -> None:
    from app.modules.api_test import services as svc

    svc.set_debug_transport(lambda: httpx.ASGITransport(app=TARGET))


def _reset() -> None:
    from app.modules.api_test import services as svc

    svc.set_debug_transport(None)


async def _proj(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _definition(client, h, pid: str, name: str) -> str:
    r = await client.post(_BASE + "/api-definitions", json={
        "project_id": pid, "name": name, "method": "GET", "path": "/ping",
        "request": {"method": "GET", "url": "http://target/ping",
                    "assertions": [{"type": "status_code", "expected": 200}]},
    }, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _case(client, h, pid: str, did: str, name: str) -> str:
    r = await client.post(_BASE + "/api-cases", json={
        "project_id": pid, "definition_id": did, "name": name, "priority": "P2",
    }, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _view(client, h, pid: str) -> dict:
    r = await client.get(_BASE + "/api-case-view",
                         params={"project_id": pid, "current": 1, "size": 20}, headers=h)
    assert r.status_code == 200, r.text
    return r.json()


async def test_flat_case_view_reads_run_record(client, session, make_user) -> None:
    """跑过的用例带最近结果；没跑过的两列皆 null；反射列名跟着真表走。"""
    _inject()
    try:
        _, h = await make_user("d459a", admin=True)
        pid = await _proj(client, h, "D459平铺")
        ran = await _case(client, h, pid, await _definition(client, h, pid, "接口甲"), "跑过的")
        idle = await _case(client, h, pid, await _definition(client, h, pid, "接口乙"), "没跑过的")

        body = await _view(client, h, pid)
        assert body["total"] == 2, body
        by_id = {it["id"]: it for it in body["items"]}
        assert set(by_id) == {ran, idle}
        # 两条都没跑过：口径是「null = 从没跑过」，不是空串也不是「unknown」
        assert by_id[ran]["last_run_status"] is None
        assert by_id[ran]["last_run_at"] is None
        assert by_id[ran]["definition_name"] == "接口甲"

        r = await client.post(_BASE + f"/api-cases/{ran}/run",
                              json={"project_id": pid, "case_id": ran}, headers=h)
        assert r.status_code == 200, r.text
        assert r.json()["run_id"]

        after = {it["id"]: it for it in (await _view(client, h, pid))["items"]}
        assert after[ran]["last_run_status"] == "passed", after[ran]
        assert after[ran]["last_run_at"], "跑过了却没有时间，等于报告页画不出最近结果"
        # 对照行必须仍然是 null：否则「最近结果」这一列是全局值而不是按用例取数
        assert after[idle]["last_run_status"] is None, after[idle]
        assert after[idle]["last_run_at"] is None, after[idle]

        # 页码分页给真 total（paginate_page 的 D47-b 纪律：页脚画得出真数才配页码）
        first = await client.get(_BASE + "/api-case-view",
                                 params={"project_id": pid, "current": 1, "size": 1}, headers=h)
        assert first.status_code == 200, first.text
        assert first.json()["total"] == 2
        assert len(first.json()["items"]) == 1
    finally:
        _reset()


async def test_recycled_definition_hides_its_cases(client, session, make_user) -> None:
    """回收站接口下的用例不进平铺视图（可达性跟着定义走，见模块文件头）。"""
    _inject()
    try:
        _, h = await make_user("d459b", admin=True)
        pid = await _proj(client, h, "D459回收")
        did = await _definition(client, h, pid, "要回收的接口")
        await _case(client, h, pid, did, "挂在回收接口上")
        assert (await _view(client, h, pid))["total"] == 1

        # 回收走命令式 POST /{id}/delete（test_api_def_recycle.py:42 同款），不是 DELETE
        r = await client.post(_BASE + f"/api-definitions/{did}/delete",
                              json={"project_id": pid}, headers=h)
        assert r.status_code == 200 and r.json()["ok"] is True, r.text
        assert (await _view(client, h, pid))["total"] == 0
    finally:
        _reset()
