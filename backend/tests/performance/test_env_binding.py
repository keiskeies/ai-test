"""性能执行链的环境接线：变量/域名/公共头都必须真正参与压测。

钉四件事：
① 请求形态：URL/头/体渲染环境变量，相对路径按环境默认域名补齐（与 API 同尺子）；
② JMX/场景形态：`${base_url}` 不再被"没有数据集列接得住"拦下，相对 sampler URL 用环境域名补；
③ 执行入口：`perf_case_run` 读用例 env_id（不是摆设），报告 env_id 一致；
④ 变量缺失仍是 422（不静默空串发出去）。
"""
from __future__ import annotations

import asyncio
import time

import httpx
import pytest

from app.core.errors import ApiError
from app.modules.performance.executor_map import build_run_plan, execute_plan
from app.modules.performance.models import PerfRun
from app.modules.performance.services import set_transport  # noqa: F401  顶层触发注册

_BASE = "/api/v1"


async def _wait_perf_terminal(session, run_id, timeout=20.0):
    """异步化后轮询到终态。inline 兜底任务用独立连接提交终态，测试会话的 RR 快照看不见
    ——每轮先 rollback 再 get+refresh。终态=passed/failed/error。"""
    t0 = time.perf_counter()
    rec = None
    while True:
        await session.rollback()
        rec = await session.get(PerfRun, run_id)
        if rec is not None:
            await session.refresh(rec)
            if rec.status in ("passed", "failed", "error"):
                return rec
        if time.perf_counter() - t0 > timeout:
            raise AssertionError("perf run 未在 " + str(timeout) + "s 内进入终态："
                                 + (rec.status if rec is not None else "缺行"))
        await asyncio.sleep(0.05)


def _raw(url: str, *, variables: list[str] | None = None, headers: list | None = None) -> dict:
    return {
        "name": "组", "threads": 1, "ramp_seconds": 0, "duration_seconds": 1,
        "samplers": [{"name": "S1", "method": "GET", "url": url,
                      "variables": variables or [], "headers": headers or []}],
    }


def test_相对sampler用环境默认域名补齐() -> None:
    plan = build_run_plan([_raw("/api/home")], [], default_domain="http://env.test")
    assert plan.pools[0].samplers[0].url == "http://env.test/api/home"


def test_没有环境域名时相对路径仍是422() -> None:
    with pytest.raises(ApiError) as exc:
        build_run_plan([_raw("/api/home")], [])
    assert exc.value.http_status == 422


def test_环境变量可作为模板来源_数据集之外不再409() -> None:
    plan = build_run_plan([_raw("${base_url}/api", variables=["base_url"])], [],
                          env_vars={"base_url": "http://env.test"})
    assert plan.pools[0].samplers[0].url == "${base_url}/api"


async def test_execute_plan渲染环境变量与环境公共头() -> None:
    seen: list[httpx.Request] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        return httpx.Response(200, json={"ok": True})

    plan = build_run_plan([_raw("${base_url}/ping", variables=["base_url"],
                                headers=[["X-Own", "own"]])], [],
                          env_vars={"base_url": "http://env.test"})
    out = await execute_plan(plan, transport=httpx.MockTransport(handler),
                             env_vars={"base_url": "http://env.test"},
                             env_headers=[["X-Env", "1"]])
    assert out["total_requests"] > 0
    assert str(seen[0].url) == "http://env.test/ping"
    assert seen[0].headers["x-env"] == "1"
    assert seen[0].headers["x-own"] == "own"


# ── 执行入口：env_id 真的生效 ────────────────────────────────────────────────
async def _project(client, h, name: str) -> str:
    r = await client.post(_BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def test_性能用例执行吃env_id_列表回显环境名(client, make_user, session) -> None:
    _, h = await make_user("perfenv1", admin=True)
    pid = await _project(client, h, "性能环境绑定")
    env = (await client.post(_BASE + "/envs", headers=h, json={
        "project_id": pid, "name": "本地", "config": {
            "vars": [["base_url", "http://env.test"]],
            "headers": [["X-Env", "1"]],
        }})).json()
    created = (await client.post(_BASE + "/performance-cases", headers=h, json={
        "project_id": pid, "name": "吃环境", "method": "GET", "url": "${base_url}/ping",
        "concurrency": 1, "duration_seconds": 1, "env_id": env["id"],
    })).json()
    assert created["env_name"] == "本地"

    seen: list[httpx.Request] = []

    def handler(req: httpx.Request) -> httpx.Response:
        seen.append(req)
        return httpx.Response(200, json={"ok": True})

    # 异步化：transport 必须保持注入到 run 真跑完——inline 兜底任务在执行时才读模块级
    # _transport（perf_case_run 不转发 transport），过早置 None 会让任务发真请求。
    set_transport(httpx.MockTransport(handler))
    try:
        r = await client.post(_BASE + f"/performance-cases/{created['id']}/run", headers=h,
                              json={"project_id": pid, "case_id": created["id"]})
        assert r.status_code == 200, r.text
        out = r.json()
        assert out["status"] == "queued"
        done = await _wait_perf_terminal(session, out["run_id"])
        assert done.status == "passed"
        assert done.total_requests > 0
        assert str(seen[0].url) == "http://env.test/ping"
        assert seen[0].headers["x-env"] == "1"
    finally:
        set_transport(None)

    rows = (await client.get(_BASE + "/performance-cases",
                             params={"project_id": pid}, headers=h)).json()["items"]
    assert rows[0]["env_name"] == "本地"


async def test_变量缺失是422而不是把空串发出去(client, make_user) -> None:
    _, h = await make_user("perfenv2", admin=True)
    pid = await _project(client, h, "性能变量缺失")
    c = (await client.post(_BASE + "/performance-cases", headers=h, json={
        "project_id": pid, "name": "缺变量", "method": "GET", "url": "${nope}/ping",
        "concurrency": 1, "duration_seconds": 1,
    })).json()
    set_transport(httpx.MockTransport(lambda req: httpx.Response(200)))
    try:
        r = await client.post(_BASE + f"/performance-cases/{c['id']}/run", headers=h,
                              json={"project_id": pid, "case_id": c["id"]})
    finally:
        set_transport(None)
    assert r.status_code == 422, r.text
    assert r.json()["details"]["var"] == "nope"
