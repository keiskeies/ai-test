"""环境级全局认证 / 全局断言 / 全局提取 / 双超时（D397）。

钉住的事实：
- 环境 auth 默认生效；请求自带 auth（含显式 none）优先。
- 环境断言对每次响应求值、行带 scope=env、失败判 fail；环境断言失败时误报规则不得免罪。
- 环境提取写回 result.extracted；环境级先、请求/用例级后（同名后者覆盖）。
- D397 双超时映射到 httpx.Timeout(connect/read)；缺省回退旧 timeout_ms。
"""
from __future__ import annotations

import base64
import json

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse

from app.modules.execution.core import _build_kwargs
from app.shared.request_auth import build_auth_kwargs

target = FastAPI()


@target.get("/echo")
async def echo(request: Request):
    return JSONResponse({"auth": request.headers.get("authorization")})


@target.get("/known-bug")
async def known_bug():
    return JSONResponse({"msg": "known bug"})


@target.get("/trace")
async def trace():
    resp = JSONResponse({"ok": True})
    resp.headers["x-trace-id"] = "trace-123"
    return resp


TR = httpx.ASGITransport(app=target)
BASE = "/api/v1"


@pytest.fixture(autouse=True)
def _inject_transport():
    from app.modules.api_test import services as svc

    svc.set_debug_transport(lambda: TR)
    yield
    svc.set_debug_transport(None)


async def _project(client, h, name: str) -> str:
    r = await client.post(BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _env(client, h, pid: str, name: str, config: dict) -> str:
    r = await client.post(BASE + "/envs", headers=h,
                          json={"project_id": pid, "name": name, "config": config})
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _debug(client, h, pid: str, eid: str, request: dict):
    r = await client.post(BASE + "/api-debug", headers=h, json={
        "project_id": pid, "env_id": eid, "request": request})
    assert r.status_code == 200, r.text
    return r.json()


def test_build_kwargs_digest_and_split_timeout():
    kw = _build_kwargs({"method": "GET", "url": "http://x"},
                       env_auth={"type": "digest",
                                 "config": {"username": "u", "password": "p"}})
    assert isinstance(kw["auth"], httpx.DigestAuth)
    kw2 = _build_kwargs({"method": "GET", "url": "http://x",
                         "timeouts": {"connect_ms": 1500, "response_ms": 2500}})
    timeout = kw2["timeout"]
    assert isinstance(timeout, httpx.Timeout)
    assert timeout.connect == 1.5 and timeout.read == 2.5
    kw3 = _build_kwargs({"method": "GET", "url": "http://x", "timeout_ms": 3000})
    assert kw3["timeout"] == 3.0


def test_request_auth_overrides_env_auth_shape():
    assert isinstance(build_auth_kwargs({"type": "digest", "config": {
        "username": "u", "password": "p"}})["auth"], httpx.DigestAuth)
    assert build_auth_kwargs({"type": "none"}) == {}


async def test_env_basic_auth_applied_and_request_override(client, make_user):
    _, h = await make_user("ga1")
    pid = await _project(client, h, "ga1p")
    eid = await _env(client, h, pid, "认证", {
        "auth": {"type": "basic", "config": {"username": "u", "password": "p"}},
    })
    out = await _debug(client, h, pid, eid, {"method": "GET", "url": "http://target/echo"})
    expect = "Basic " + base64.b64encode(b"u:p").decode()
    assert json.loads(out["body_text"])["auth"] == expect

    out2 = await _debug(client, h, pid, eid, {
        "method": "GET", "url": "http://target/echo",
        "auth": {"type": "bearer", "config": {"token": "req-token"}}})
    assert json.loads(out2["body_text"])["auth"] == "Bearer req-token"

    out3 = await _debug(client, h, pid, eid, {
        "method": "GET", "url": "http://target/echo", "auth": {"type": "none"}})
    assert json.loads(out3["body_text"])["auth"] is None


async def test_env_assertions_and_extractors(client, make_user):
    _, h = await make_user("ga2")
    pid = await _project(client, h, "ga2p")
    eid = await _env(client, h, pid, "断言", {
        "assertions": [{"type": "status_code", "expected": 201}],
        "extractors": [{"var": "trace", "from": "header", "expr": "x-trace-id"}],
    })
    out = await _debug(client, h, pid, eid, {"method": "GET", "url": "http://target/trace"})
    assert out["extracted"] == {"trace": "trace-123"}
    env_rows = [a for a in out["assertions"] if a.get("scope") == "env"]
    assert len(env_rows) == 1 and env_rows[0]["passed"] is False
    assert out["passed"] is False


async def test_env_assertion_failure_blocks_fake_error(client, make_user):
    _, h = await make_user("ga3")
    pid = await _project(client, h, "ga3p")
    rule = await client.post(BASE + "/fake-errors", headers=h, json={
        "project_id": pid, "name": "已知误报", "pattern": "known bug",
        "subject": "body", "match_type": "contains", "enabled": True})
    assert rule.status_code in (200, 201), rule.text
    eid = await _env(client, h, pid, "误报环境", {
        "fake_error": {"enabled": True, "higher_than_error": True},
        "assertions": [{"type": "status_code", "expected": 201}],
    })
    out = await _debug(client, h, pid, eid, {"method": "GET", "url": "http://target/known-bug"})
    assert out["fake_error"] is None
    assert out["run_status"] == "failed"


async def test_fake_error_still_works_without_env_assertions(client, make_user):
    _, h = await make_user("ga4")
    pid = await _project(client, h, "ga4p")
    rule = await client.post(BASE + "/fake-errors", headers=h, json={
        "project_id": pid, "name": "已知误报", "pattern": "known bug",
        "subject": "body", "match_type": "contains", "enabled": True})
    assert rule.status_code in (200, 201), rule.text
    eid = await _env(client, h, pid, "误报环境2", {
        "fake_error": {"enabled": True, "higher_than_success": True,
                       "higher_than_error": True},
    })
    out = await _debug(client, h, pid, eid, {"method": "GET", "url": "http://target/known-bug"})
    assert out["fake_error"] is not None
    assert out["run_status"] == "fake_error"
