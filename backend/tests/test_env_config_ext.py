"""环境配置对齐 MeterSphere：域名设置 / HTTP 配置 / 前后置脚本 / 环境复制。

四条面各自钉住的「事实」：
- 域名设置：相对路径按**接口所属模块就近**取域名、无匹配回落默认、没有可用域名时 422
  且一个请求都不发（不能拿 UnsupportedProtocol 让用户猜是环境少配了一条）。
- HTTP 配置：默认值等于上线前行为（不跟随重定向），开启后生效。
- 环境脚本：前置改的变量参与本次渲染；前置失败不发请求；后置失败该步 error 但保留响应。
- 环境复制：config 深拷贝（改副本不影响源）、名称 `_副本` 去重、同权 create 权限。
"""
from __future__ import annotations

from fakeredis import FakeAsyncRedis
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, RedirectResponse
from httpx import ASGITransport
from sqlalchemy import select

from app.core.eventbus import EventBus
from app.modules.execution.models import RunRecord, RunStepResult
from app.modules.scenario.engine.runner import run_graph

target = FastAPI()
hits: list[str] = []


@target.get("/ping")
async def ping():
    hits.append("ping")
    return {"pong": True}


@target.get("/who")
async def who(request: Request):
    hits.append("who")
    return {"who": request.headers.get("x-who"), "want": request.headers.get("x-want")}


@target.get("/set")
async def set_cookie():
    hits.append("set")
    resp = JSONResponse({"ok": True})
    resp.set_cookie("sid", "abc123", path="/")
    return resp


@target.get("/cookie")
async def read_cookie(request: Request):
    hits.append("cookie")
    return {"sid": request.cookies.get("sid")}


@target.get("/r")
async def redirect():
    hits.append("redirect")
    return RedirectResponse("/ping", status_code=302)


TR = ASGITransport(app=target)


def _reset():
    hits.clear()


async def _project(client, h, name: str) -> str:
    r = await client.post("/api/v1/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _env(client, h, pid: str, name: str, config: dict) -> str:
    r = await client.post("/api/v1/envs", headers=h,
                          json={"project_id": pid, "name": name, "config": config})
    assert r.status_code == 201, r.text
    return r.json()["id"]


def _inject():
    from app.modules.api_test import services as svc

    svc.set_debug_transport(lambda: TR)


def _reset_transport():
    from app.modules.api_test import services as svc

    svc.set_debug_transport(None)


async def test_env_layers_expose_domains_http_scripts(client, session, make_user) -> None:
    from app.modules.env.services import HTTP_DEFAULTS, resolve_env_layers

    _, h = await make_user("envext1")
    pid = await _project(client, h, "envext1p")
    config = {
        "vars": [["k", "v"]],
        "headers": [["X-Env", "1"]],
        "timeout_ms": 2500,
        "domains": [["", "http://default.test"], ["m1", "http://m1.test"]],
        "http": {"follow_redirects": True, "verify_ssl": False},
        "scripts": {"setup": {"enabled": True, "code": "ctx.vars['a']='1'"},
                    "teardown": {"enabled": False, "code": ""}},
    }
    eid = await _env(client, h, pid, "ext", config)
    layers = await resolve_env_layers(session, project_id=pid, env_id=eid)
    assert layers.vars == {"k": "v"}
    assert layers.headers == [["X-Env", "1"]]
    assert layers.timeout_ms == 2500
    assert layers.domains == [["", "http://default.test"], ["m1", "http://m1.test"]]
    assert layers.http == {**HTTP_DEFAULTS, "follow_redirects": True, "verify_ssl": False}
    assert layers.scripts["setup"]["enabled"] is True
    assert layers.scripts["teardown"]["enabled"] is False
    assert layers.env_name == "ext"


async def test_env_copy_deep_copies_and_dedupes_name(client, session, make_user) -> None:
    _, h = await make_user("envext2")
    pid = await _project(client, h, "envext2p")
    eid = await _env(client, h, pid, "生产", {
        "vars": [["base", "http://p"]],
        "domains": [["", "http://p"]],
        "scripts": {"setup": {"enabled": True, "code": "ctx.vars['t']='1'"},
                    "teardown": {"enabled": False, "code": ""}},
    })
    r = await client.post("/api/v1/envs/" + eid + "/copy", json={"project_id": pid}, headers=h)
    assert r.status_code == 201, r.text
    copy1 = r.json()
    assert copy1["name"] == "生产_副本" and copy1["position"] == 1
    assert copy1["config"] == {
        "vars": [["base", "http://p"]],
        "domains": [["", "http://p"]],
        "scripts": {"setup": {"enabled": True, "code": "ctx.vars['t']='1'"},
                    "teardown": {"enabled": False, "code": ""}},
    }
    r2 = await client.post("/api/v1/envs/" + eid + "/copy", json={"project_id": pid}, headers=h)
    assert r2.status_code == 201 and r2.json()["name"] == "生产_副本2"
    assert r2.json()["position"] == 2

    # 改副本不影响源（深拷贝）：PATCH 副本的嵌套列表后，源仍是原值
    await client.patch("/api/v1/envs/" + copy1["id"], headers=h, json={
        "project_id": pid, "config": {"vars": [["base", "http://changed"]],
                                      "domains": [["", "http://changed"]]}})
    src = (await client.get("/api/v1/envs", params={"project_id": pid}, headers=h)).json()["items"]
    by_id = {x["id"]: x for x in src}
    assert by_id[eid]["config"]["vars"] == [["base", "http://p"]]
    assert by_id[copy1["id"]]["config"]["vars"] == [["base", "http://changed"]]


async def test_env_copy_requires_create_and_project_membership(client, make_user) -> None:
    _, h = await make_user("envext3")
    _, h2 = await make_user("envext3out")
    pid = await _project(client, h, "envext3p")
    eid = await _env(client, h, pid, "源", {"vars": []})
    r = await client.post("/api/v1/envs/" + eid + "/copy", json={"project_id": pid}, headers=h2)
    assert r.status_code == 403, r.text
    # 跨项目猜 id 也是 404，不泄露存在性
    pid2 = await _project(client, h, "envext3other")
    r2 = await client.post("/api/v1/envs/" + eid + "/copy", json={"project_id": pid2}, headers=h)
    assert r2.status_code == 404, r2.text


async def test_domain_from_module_chain(client, make_user) -> None:
    _reset()
    _inject()
    try:
        _, h = await make_user("envext4")
        pid = await _project(client, h, "envext4p")
        mod = (await client.post("/api/v1/api-modules", headers=h, json={
            "project_id": pid, "name": "商城"})).json()
        child = (await client.post("/api/v1/api-modules", headers=h, json={
            "project_id": pid, "name": "登录", "parent_id": mod["id"]})).json()
        did = (await client.post("/api/v1/api-definitions", headers=h, json={
            "project_id": pid, "name": "ping", "method": "GET", "path": "/ping",
            "module_id": child["id"],
            "request": {"method": "GET", "url": "/ping"},
        })).json()["id"]
        eid = await _env(client, h, pid, "域名", {
            "domains": [["", "http://wrong.test"], [mod["id"], "http://target"]]})
        r = await client.post("/api/v1/api-debug", headers=h, json={
            "project_id": pid, "definition_id": did, "env_id": eid})
        assert r.status_code == 200, r.text
        assert r.json()["ok"] and r.json()["status"] == 200, r.text
        assert hits == ["ping"]
    finally:
        _reset_transport()


async def test_relative_url_without_domain_is_422_and_not_sent(client, make_user) -> None:
    _reset()
    _inject()
    try:
        _, h = await make_user("envext5")
        pid = await _project(client, h, "envext5p")
        did = (await client.post("/api/v1/api-definitions", headers=h, json={
            "project_id": pid, "name": "ping2", "method": "GET", "path": "/ping",
            "request": {"method": "GET", "url": "/ping"},
        })).json()["id"]
        eid = await _env(client, h, pid, "无域名", {"vars": [["base_url", "http://target"]]})
        r = await client.post("/api/v1/api-debug", headers=h, json={
            "project_id": pid, "definition_id": did, "env_id": eid})
        assert r.status_code == 422, r.text
        assert "域名设置" in r.text
        assert hits == []
    finally:
        _reset_transport()


async def test_http_follow_redirects_default_off(client, make_user) -> None:
    _reset()
    _inject()
    try:
        _, h = await make_user("envext6")
        pid = await _project(client, h, "envext6p")
        plain = await _env(client, h, pid, "默认", {})
        follow = await _env(client, h, pid, "跟随", {"http": {"follow_redirects": True}})
        body = {"project_id": pid,
                "request": {"method": "GET", "url": "http://target/r"}}
        r1 = await client.post("/api/v1/api-debug", headers=h, json={**body, "env_id": plain})
        assert r1.status_code == 200 and r1.json()["status"] == 302, r1.text
        r2 = await client.post("/api/v1/api-debug", headers=h, json={**body, "env_id": follow})
        assert r2.status_code == 200 and r2.json()["status"] == 200, r2.text
    finally:
        _reset_transport()


async def test_env_setup_script_feeds_rendering_and_failure_blocks_request(client, make_user) -> None:
    _reset()
    _inject()
    try:
        _, h = await make_user("envext7")
        pid = await _project(client, h, "envext7p")
        okid = await _env(client, h, pid, "前置ok", {
            "scripts": {"setup": {"enabled": True, "code": "ctx.vars['t']='http://target'"},
                        "teardown": {"enabled": False, "code": ""}}})
        r = await client.post("/api/v1/api-debug", headers=h, json={
            "project_id": pid, "env_id": okid,
            "request": {"method": "GET", "url": "${t}/ping"}})
        assert r.status_code == 200 and r.json()["status"] == 200, r.text
        assert hits == ["ping"]

        bad = await _env(client, h, pid, "前置坏", {
            "scripts": {"setup": {"enabled": True, "code": "raise ValueError('boom')"},
                        "teardown": {"enabled": False, "code": ""}}})
        r2 = await client.post("/api/v1/api-debug", headers=h, json={
            "project_id": pid, "env_id": bad,
            "request": {"method": "GET", "url": "http://target/ping"}})
        assert r2.status_code == 422 and "前置脚本" in r2.text, r2.text
        assert hits == ["ping"]  # 前置失败一个请求都不发
    finally:
        _reset_transport()


async def test_env_teardown_failure_marks_run_failed_but_keeps_response(client, make_user) -> None:
    _reset()
    _inject()
    try:
        _, h = await make_user("envext8")
        pid = await _project(client, h, "envext8p")
        eid = await _env(client, h, pid, "后置坏", {
            "scripts": {"setup": {"enabled": False, "code": ""},
                        "teardown": {"enabled": True, "code": "raise AssertionError('boom')"}}})
        r = await client.post("/api/v1/api-debug", headers=h, json={
            "project_id": pid, "env_id": eid,
            "request": {"method": "GET", "url": "http://target/ping",
                        "assertions": [{"type": "status_code", "expected": 200}]}})
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["ok"] is True and body["status"] == 200
        assert body["passed"] is False
        env_rows = [a for a in body["assertions"] if a["type"] == "env_script"]
        assert len(env_rows) == 1 and env_rows[0]["scope"] == "env"
        assert "后置" in env_rows[0]["expected"]
    finally:
        _reset_transport()


# —— 场景内：Cookie 共享 + 环境脚本跨步骤 ——


def _node(key: str, url: str, *, headers: list[list[str]] | None = None) -> dict:
    cfg: dict = {"url": url, "method": "GET"}
    if headers:
        cfg["headers"] = headers
    return {"key": key, "kind": "http_direct", "name": key, "ref": None,
            "config": cfg, "children": []}


async def _mk_run(session, pid: str, rid: str) -> None:
    session.add(RunRecord(id=rid, project_id=pid, subject_type="scenario", subject_id="sc-1",
                          subject_name="环境配置测试", trigger="manual", status="running"))
    await session.commit()


def _sysadmin() -> dict:
    return {"user_id": "env-ext-sys", "user_name": "env-ext-sys",
            "is_system_admin": True, "perms": {"*"}, "entry": "web"}


async def test_scenario_cookie_share_and_env_scripts(client, session, make_user) -> None:
    _reset()
    _, h = await make_user("envext9")
    pid = await _project(client, h, "envext9p")
    eid = await _env(client, h, pid, "共享", {
        "http": {"cookie_share": True},
        "scripts": {"setup": {"enabled": True, "code": "ctx.vars['tag']='via-script'"},
                    "teardown": {"enabled": True,
                                 "code": "ctx.vars['seen']=str(ctx.last_response['status'])"}},
    })
    await _mk_run(session, pid, "r-env-ext-1")
    graph = {"version": 1, "nodes": [
        _node("s1", "http://target/set"),
        _node("s2", "http://target/cookie"),
        _node("s3", "http://target/who", headers=[["X-Who", "${seen}"]]),
    ]}
    bus = EventBus(FakeAsyncRedis(decode_responses=True))
    stats = await run_graph(session, project_id=pid, run_id="r-env-ext-1", graph=graph,
                            env_id=eid, transport=TR, actor=_sysadmin(), bus=bus)
    assert stats["status"] == "passed", stats
    rows = (await session.execute(select(RunStepResult).where(
        RunStepResult.run_id == "r-env-ext-1").order_by(RunStepResult.step_key))).scalars().all()
    detail = {r.step_key: (r.detail or {}) for r in rows}
    # Cookie 共享：第二步读到了第一步 Set-Cookie 的 sid
    import json as _json

    assert _json.loads(detail["s2"]["response"]["body"])["sid"] == "abc123"
    # 后置脚本把 status 写进变量，第三步渲染进了请求头
    step3_headers = {k.lower(): v for k, v in detail["s3"]["request"]["headers"]}
    assert step3_headers["x-who"] == "200"
