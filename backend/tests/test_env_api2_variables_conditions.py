"""0139：接口测试环境补齐（变量类型化 / HTTP 条件表 / useErrorCode 兼容 / 数据库连接校验 / 环境组解析）。

钉住的事实：
- var_defs 写侧坏形状 422；存量 vars 无 var_defs 时解析结果一字不变。
- 执行核 resolve_env_variables 真解析：CSV 按 1 起行/列取单元格（含引号逗号）、LIST
  random/round_robin、COUNTER 有界自增、RANDOM 闭区间、同名类型定义覆盖常量。
- env_resolve 把解析后的具体字符串放进 vars（所有执行入口拿到同一份）。
- HTTP 条件表：写侧校验 422；run_api 按最终 URL 匹配条件，条件头同名覆盖、overrides
  覆盖环境 http 开关；无命中则请求逐字不变。
- useErrorCode/higherThan* 顶层别名映射到 fake_error，explicit fake_error 优先。
- 数据库连接校验：真实调执行器（注入替身）并解密口令；失败是 ok=false 结论不是 500。
- env_resolve(env_group_id)：按组内 sort/env_id 取首个可用环境；组空 422、不存在 404。
"""
from __future__ import annotations

import httpx
import pytest
from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse, RedirectResponse

from app.modules.execution.core import (
    match_http_condition,
    reset_env_var_state,
    resolve_env_variables,
    run_api,
)

BASE = "/api/v1"
target = FastAPI()


@target.get("/echo")
async def echo(request: Request):
    return JSONResponse({"path": "/echo", "headers": dict(request.headers)})


@target.get("/v1/orders")
async def orders(request: Request):
    return JSONResponse({"path": "/v1/orders", "headers": dict(request.headers)})


@target.get("/r")
async def redirect():
    return RedirectResponse("/echo", status_code=302)


TR = httpx.ASGITransport(app=target)


@pytest.fixture(autouse=True)
def _clean_state():
    reset_env_var_state()
    yield
    reset_env_var_state()


async def _project(client, h, name: str) -> str:
    r = await client.post(BASE + "/projects", json={"name": name}, headers=h)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _env(client, h, pid: str, name: str, config: dict | None):
    return await client.post(BASE + "/envs", headers=h,
                             json={"project_id": pid, "name": name, "config": config})


async def _resolve(client, h, session, pid: str, eid: str | None = None, *,
                   group_id: str | None = None):
    from app.core.registry import REGISTRY
    from app.core.service import ServiceCtx, resolve_project_perms

    me = (await client.get(BASE + "/auth/me", headers=h)).json()
    perms = await resolve_project_perms(session, me["id"], me["is_system_admin"], pid)
    ctx = ServiceCtx(entry="http", user_id=me["id"], user_name="tester",
                     is_system_admin=me["is_system_admin"], perms=set(perms), db=session)
    spec = REGISTRY.get("env_resolve")
    assert spec is not None
    payload = {"project_id": pid, "env_id": eid}
    if group_id is not None:
        payload["env_group_id"] = group_id
    return await spec.handler(spec.model.model_validate(payload), ctx)


# ── 变量类型化：纯解析核 ────────────────────────────────────────────────────────
def test_resolve_env_variables_types():
    base = {"base_url": "http://x", "c": "legacy", "keep": "1"}
    defs = [
        {"name": "c", "type": "constant", "value": "typed"},
        {"name": "cell", "type": "csv", "value": 'a,"b,c"\n1,2\n', "row": 1, "col": 2},
        {"name": "cell2", "type": "csv", "value": "a;b\n1;2", "delimiter": ";", "row": 2, "col": 2},
        {"name": "pick", "type": "list", "value": "x, y ,z", "mode": "round_robin"},
        {"name": "rnd", "type": "list", "value": "only", "mode": "random"},
        {"name": "seq", "type": "counter", "start": 1, "end": 3, "increment": 1},
        {"name": "num", "type": "random", "min": 5, "max": 5},
    ]
    out = resolve_env_variables(base, defs, scope="p:e")
    assert out["base_url"] == "http://x" and out["keep"] == "1"
    assert out["c"] == "typed"  # 同名类型定义覆盖常量层
    assert out["cell"] == "b,c"  # RFC 4180 引号内逗号不切列
    assert out["cell2"] == "2"
    assert out["rnd"] == "only"
    assert out["num"] == "5"
    assert out["seq"] == "1"

    # 再次解析：COUNT 自增、LIST 轮询前进；到 end 锁死（ctr_next 有界语义）
    vals = [resolve_env_variables({}, defs, scope="p:e") for _ in range(4)]
    assert [v["seq"] for v in vals] == ["2", "3", "3", "3"]
    assert [v["pick"] for v in vals] == ["y", "z", "x", "y"]
    # 基变量不污染入参
    assert base["c"] == "legacy"


def test_resolve_env_variables_errors_and_random_range():
    with pytest.raises(ValueError, match="取不到第 2 行"):
        resolve_env_variables({}, [{"name": "c", "type": "csv", "value": "a\n", "row": 2}])
    with pytest.raises(ValueError, match="取不到第 3 列"):
        resolve_env_variables({}, [{"name": "c", "type": "csv", "value": "a,b\n", "col": 3}])
    with pytest.raises(ValueError, match="类型不支持"):
        resolve_env_variables({}, [{"name": "c", "type": "nope", "value": "x"}])
    out = resolve_env_variables({}, [{"name": "n", "type": "random", "min": 7, "max": 9}])
    assert 7 <= int(out["n"]) <= 9


# ── 变量类型化：写侧校验 + env_resolve 端到端 ───────────────────────────────────
async def test_var_defs_validation_and_resolve(client, make_user, session):
    _, h = await make_user("envv1")
    pid = await _project(client, h, "envv1p")
    bad_cases = [
        {"name": "x", "type": "bogus"},
        {"name": "bad-name", "type": "constant", "value": "1"},
        {"name": "x", "type": "constant", "value": "1", "extra": 1},
        {"name": "x", "type": "csv", "value": ""},
        {"name": "x", "type": "csv", "value": "a,b", "row": 0},
        {"name": "x", "type": "csv", "value": "a,b", "delimiter": ",,"},
        {"name": "x", "type": "list", "value": " , "},
        {"name": "x", "type": "list", "value": "a", "mode": "seq"},
        {"name": "x", "type": "counter", "start": 1, "end": 3, "increment": 0},
        {"name": "x", "type": "counter", "start": 5, "end": 1, "increment": 1},
        {"name": "x", "type": "random", "min": 3, "max": 1},
    ]
    for item in bad_cases:
        r = await _env(client, h, pid, "坏定义", {"var_defs": [item]})
        assert r.status_code == 422, (item, r.text)
    dup = await _env(client, h, pid, "重名", {"var_defs": [
        {"name": "x", "type": "constant", "value": "1"},
        {"name": "x", "type": "constant", "value": "2"}]})
    assert dup.status_code == 422

    config = {
        "vars": [["legacy", "v0"], ["seq", "0"]],
        "var_defs": [
            {"name": "seq", "type": "counter", "start": 10, "end": 11, "increment": 1},
            {"name": "cell", "type": "csv", "value": "h1,h2\nv1,v2\n", "row": 2, "col": 2},
        ],
    }
    r = await _env(client, h, pid, "类型化", config)
    assert r.status_code == 201, r.text
    eid = r.json()["id"]
    out1 = await _resolve(client, h, session, pid, eid)
    vars1 = dict((k, v) for k, v in out1.vars)
    assert vars1["legacy"] == "v0"
    assert vars1["seq"] == "10" and vars1["cell"] == "v2"
    out2 = await _resolve(client, h, session, pid, eid)
    vars2 = dict((k, v) for k, v in out2.vars)
    assert vars2["seq"] == "11"


async def test_legacy_vars_without_var_defs_unchanged(client, make_user, session):
    _, h = await make_user("envv2")
    pid = await _project(client, h, "envv2p")
    r = await _env(client, h, pid, "旧环境", {"vars": [["a", "1"], ["b", "2"]]})
    assert r.status_code == 201
    out = await _resolve(client, h, session, pid, r.json()["id"])
    assert dict((k, v) for k, v in out.vars) == {"a": "1", "b": "2"}


# ── HTTP 条件表 ────────────────────────────────────────────────────────────────
async def test_http_conditions_validation_and_resolve(client, make_user, session):
    _, h = await make_user("envc1")
    pid = await _project(client, h, "envc1p")
    bad = [
        {"match": "module"},
        {"match": "path_contains", "value": ""},
        {"match": "all"},  # 既无 headers 也无 overrides：命中也不改配置
        {"match": "all", "headers": [["", "v"]]},
        {"match": "all", "headers": "x"},
        {"match": "all", "overrides": {"cookie_share": True}},  # 不在可覆盖面
        {"match": "all", "overrides": {"verify_ssl": "no"}},
        {"match": "all", "headers": [["X", "1"]], "typo": 1},
    ]
    for cond in bad:
        r = await _env(client, h, pid, "坏条件", {"http": {"conditions": [cond]}})
        assert r.status_code == 422, (cond, r.text)

    good = {"match": "path_contains", "value": "/orders",
            "headers": [["X-Tenant", "cond"]],
            "overrides": {"verify_ssl": False}}
    r = await _env(client, h, pid, "条件", {"http": {"conditions": [good]}})
    assert r.status_code == 201, r.text
    out = await _resolve(client, h, session, pid, r.json()["id"])
    assert out.http["conditions"] == [good]
    assert out.http["verify_ssl"] is True  # 环境自身开关不被条件改写


def test_match_http_condition_semantics():
    conds = [
        {"match": "path_contains", "value": "/orders", "headers": [["X", "a"]]},
        {"match": "path_equals", "value": "/orders", "headers": [["X", "b"]]},
        {"match": "url_contains", "value": "q=1", "headers": [["X", "c"]]},
        {"match": "all", "headers": [["X", "d"]]},
    ]
    assert match_http_condition("http://h/v1/orders?q=1", conds)["headers"][0][1] == "a"
    assert match_http_condition("http://h/orders", conds)["headers"][0][1] == "a"
    assert match_http_condition("http://h/x?q=1", conds)["headers"][0][1] == "c"
    assert match_http_condition("http://h/other", conds)["headers"][0][1] == "d"
    assert match_http_condition("", conds) is None
    assert match_http_condition("http://h/x", [{"match": "path_equals", "value": "/y"}]) is None


async def test_run_api_applies_matched_condition_headers_and_overrides():
    conditions = [
        {"match": "path_equals", "value": "/v1/orders",
         "headers": [["X-Cond", "on"], ["Authorization", "Bearer cond-tok"]]},
        {"match": "path_equals", "value": "/r",
         "headers": [["X-Cond", "redirect"]],
         "overrides": {"follow_redirects": True}},
    ]
    opts = {"follow_redirects": False, "verify_ssl": True,
            "http2": False, "cookie_share": False, "conditions": conditions}
    # 命中 path_equals：条件头同名覆盖请求头（大小写不敏感），不命中条件不生效
    res = await run_api(
        {"method": "GET", "url": "http://target/v1/orders",
         "headers": [["authorization", "Bearer req-tok"], ["X-Keep", "1"]]},
        variables={}, transport=TR, http_options=opts)
    assert res.ok and res.status == 200, res.error
    body = res.body_text or ""
    assert '"x-cond"' in body and '"on"' in body
    assert "Bearer cond-tok" in body and "Bearer req-tok" not in body
    assert '"x-keep"' in body

    # 命中条件的 overrides 覆盖环境 http 开关：默认不跟随 → 条件开 follow_redirects
    res2 = await run_api({"method": "GET", "url": "http://target/r"},
                         variables={}, transport=TR, http_options=opts)
    assert res2.ok and res2.status == 200, res2.error
    assert res2.headers.get("content-type", "").startswith("application/json")

    # 未命中任何条件：请求头逐字不变、仍不跟随重定向
    res3 = await run_api({"method": "GET", "url": "http://target/echo",
                          "headers": [["X-Keep", "1"]]},
                         variables={}, transport=TR, http_options=opts)
    assert res3.ok and res3.status == 200
    assert '"x-cond"' not in (res3.body_text or "")


# ── useErrorCode / higherThan* 兼容 ────────────────────────────────────────────
async def test_use_error_code_aliases(client, make_user, session):
    _, h = await make_user("enve1")
    pid = await _project(client, h, "enve1p")
    bad = await _env(client, h, pid, "坏别名", {"use_error_code": "yes"})
    assert bad.status_code == 422
    r = await _env(client, h, pid, "MS别名", {
        "use_error_code": True, "higherThanError": False, "higherThanSuccess": True})
    assert r.status_code == 201, r.text
    out = await _resolve(client, h, session, pid, r.json()["id"])
    assert out.fake_error == {"enabled": True, "higher_than_error": False,
                              "higher_than_success": True}
    # explicit fake_error 优先于别名
    r2 = await _env(client, h, pid, "显式优先", {
        "use_error_code": True,
        "fake_error": {"enabled": False, "higher_than_error": True,
                       "higher_than_success": False}})
    assert r2.status_code == 201, r2.text
    out2 = await _resolve(client, h, session, pid, r2.json()["id"])
    assert out2.fake_error == {"enabled": False, "higher_than_error": True,
                               "higher_than_success": False}


# ── 数据库连接校验 ────────────────────────────────────────────────────────────
async def test_database_check_endpoint(client, make_user):
    from app.modules.env import services as env_svc

    _, h = await make_user("envd1")
    pid = await _project(client, h, "envd1p")
    r = await _env(client, h, pid, "库环境", {"databases": [{
        "id": "db1", "name": "订单", "type": "mysql", "host": "127.0.0.1",
        "database": "orders", "username": "u", "password": "p@ss",
        "connect_timeout_ms": 2500,
    }, {
        "id": "db_ora", "name": "Oracle", "type": "oracle", "host": "127.0.0.1",
        "database": "ORCL", "username": "u", "password": "p",
    }]})
    assert r.status_code == 201, r.text
    eid = r.json()["id"]
    seen: list[tuple] = []

    async def fake_exec(cfg, sql, timeout_ms):
        seen.append((cfg, sql, timeout_ms))

    env_svc.set_db_check_executor(fake_exec)
    try:
        ok = await client.post(BASE + f"/envs/{eid}/database-check", headers=h, json={
            "project_id": pid, "db_id": "db1"})
        assert ok.status_code == 200, ok.text
        assert ok.json()["ok"] is True and ok.json()["message"] is None
        assert seen[0][1] == "SELECT 1" and seen[0][2] == 2500
        assert seen[0][0]["password"] == "p@ss"  # 执行侧解密（GET 不返明文）

        ok2 = await client.post(BASE + f"/envs/{eid}/database-check", headers=h, json={
            "project_id": pid, "db_id": "db_ora"})
        assert ok2.status_code == 200 and ok2.json()["ok"] is True
        assert seen[1][1] == "SELECT 1 FROM DUAL"

        async def boom(cfg, sql, timeout_ms):
            raise RuntimeError("连接被拒绝")

        env_svc.set_db_check_executor(boom)
        bad = await client.post(BASE + f"/envs/{eid}/database-check", headers=h, json={
            "project_id": pid, "db_id": "db1"})
        assert bad.status_code == 200
        assert bad.json()["ok"] is False and "连接被拒绝" in bad.json()["message"]

        missing = await client.post(BASE + f"/envs/{eid}/database-check", headers=h, json={
            "project_id": pid, "db_id": "nope"})
        assert missing.status_code == 422
    finally:
        env_svc.set_db_check_executor(None)


# ── 环境组解析到 env ───────────────────────────────────────────────────────────
async def test_env_resolve_env_group_id(client, make_user, session):
    _, h = await make_user("envg1")
    pid = await _project(client, h, "envg1p")
    e1 = (await _env(client, h, pid, "环境甲", {"vars": [["k", "1"]]})).json()["id"]
    e2 = (await _env(client, h, pid, "环境乙", {"vars": [["k", "2"]]})).json()["id"]
    g = await client.post(BASE + "/env-groups", headers=h, json={
        "project_id": pid, "name": "组", "env_ids": [e2, e1]})
    assert g.status_code == 201, g.text
    gid = g.json()["id"]
    out = await _resolve(client, h, session, pid, None, group_id=gid)
    assert out.env_name == "环境乙" and dict((k, v) for k, v in out.vars)["k"] == "2"
    # 显式 env_id 优先于 group
    out2 = await _resolve(client, h, session, pid, e1, group_id=gid)
    assert out2.env_name == "环境甲"
    # 空组 422、不存在 404
    empty = await client.post(BASE + "/env-groups", headers=h, json={
        "project_id": pid, "name": "空组"})
    egid = empty.json()["id"]
    with pytest.raises(Exception) as ei:
        await _resolve(client, h, session, pid, None, group_id=egid)
    assert getattr(ei.value, "http_status", None) == 422
    with pytest.raises(Exception) as ei2:
        await _resolve(client, h, session, pid, None, group_id="nope")
    assert getattr(ei2.value, "http_status", None) == 404
