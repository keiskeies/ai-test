"""D399 多协议地基：协议词表、接口定义协议、用例覆盖层、TCP 执行与边界保护。

只钉本批真实上线的 HTTP/TCP/SQL；Dubbo 等未上线协议只钉「写不进来、词表置灰」。
"""
from __future__ import annotations

import asyncio
import json

from fakeredis import FakeAsyncRedis

from app.core.db import get_engine
from app.core.eventbus import EventBus
from app.modules.execution.protocols import run_protocol
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import dispatch, make_runner

HTTP_REQ = {
    "method": "GET",
    "url": "http://127.0.0.1:9999/order/1",
    "headers": [["X-Tenant", "t1"]],
    "params": [["lang", "zh"]],
    "body": {"type": "none"},
    "timeout_ms": 5000,
    "assertions": [{"type": "status_code", "expected": 200}],
}
TCP_REQ = {
    "host": "127.0.0.1",
    "port": 9,
    "payload": "PING",
    "encoding": "utf-8",
    "read_mode": "one",
    "max_bytes": 4096,
    "connect_timeout_ms": 2000,
    "read_timeout_ms": 2000,
    "assertions": [{"type": "status_code", "expected": 200}],
}
SQL_REQ = {"data_source": "main", "sql": "SELECT 1", "params": {}, "max_rows": 10}


async def _setup(client, make_user, tag="d399"):
    _, h = await make_user("d399" + tag)
    r = await client.post("/api/v1/projects", json={"name": "d399_" + tag}, headers=h)
    return h, r.json()["id"]


async def _create_def(client, headers, pid, name, protocol, request, method="GET", path="/x"):
    payload = {"project_id": pid, "name": name, "method": method, "path": path,
               "request": request}
    if protocol is not None:
        payload["protocol"] = protocol
    return await client.post("/api/v1/api-definitions", json=payload, headers=headers)


async def test_protocols_service_lists_all(client, make_user) -> None:
    h, pid = await _setup(client, make_user, "list")
    r = await client.get("/api/v1/api-protocols", params={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert [x["value"] for x in body["items"]] == [
        "http", "tcp", "sql", "dubbo", "websocket", "mqtt", "amqp", "ssh"]
    enabled = {x["value"]: x["enabled"] for x in body["items"]}
    assert enabled["http"] and enabled["tcp"] and enabled["sql"]
    # D400/D402/D404/D405/D406：WebSocket、SSH、MQTT、AMQP、Dubbo 全部上线，
    # 词表里不再有置灰占位（翻开关必须同步改这条）
    assert enabled["websocket"] and enabled["ssh"] and enabled["mqtt"] and enabled["amqp"]
    assert enabled["dubbo"]
    assert body["batch"] == "D399"


async def test_http_default_protocol_unchanged(client, make_user) -> None:
    """不传 protocol 的旧客户端：出参多一个 protocol=http，其余逐字不变（含草稿）。"""
    h, pid = await _setup(client, make_user, "http")
    r = await _create_def(client, h, pid, "旧接口", None, HTTP_REQ)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["protocol"] == "http"
    assert body["method"] == "GET" and body["path"] == "/x"
    assert body["status"] == "complete"
    # 草稿：HTTP 仍允许无请求
    r2 = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "草稿", "method": "GET", "path": "/draft"}, headers=h)
    assert r2.status_code == 201, r2.text
    assert r2.json()["status"] == "draft" and r2.json()["protocol"] == "http"


async def test_tcp_definition_projection_and_filter(client, make_user) -> None:
    h, pid = await _setup(client, make_user, "tcp")
    r = await _create_def(client, h, pid, "TCP 回显", "tcp", TCP_REQ,
                          method="IGNORED", path="/ignored")
    assert r.status_code == 201, r.text
    body = r.json()
    # 非 HTTP 的 method/path 是后端派生投影：客户端传值不参与
    assert body["protocol"] == "tcp"
    assert body["method"] == "TCP"
    assert body["path"] == "127.0.0.1:9"
    assert body["status"] == "complete"
    tcp_id = body["id"]

    r_http = await _create_def(client, h, pid, "HTTP 接口", "http", HTTP_REQ, path="/h")
    assert r_http.status_code == 201, r_http.text
    http_id = r_http.json()["id"]

    r_list = await client.get("/api/v1/api-definitions",
                              params={"project_id": pid, "protocol": "tcp"}, headers=h)
    assert [x["id"] for x in r_list.json()["items"]] == [tcp_id]
    r_all = await client.get("/api/v1/api-definitions", params={"project_id": pid}, headers=h)
    assert {x["id"] for x in r_all.json()["items"]} == {tcp_id, http_id}
    r_bad = await client.get("/api/v1/api-definitions",
                             params={"project_id": pid, "protocol": "carrier-pigeon"}, headers=h)
    assert r_bad.status_code == 422


async def test_non_http_requires_request_and_protocol_immutable(client, make_user) -> None:
    h, pid = await _setup(client, make_user, "guard")
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "没有请求", "protocol": "tcp"}, headers=h)
    assert r.status_code == 422 and "必须填写请求配置" in r.text

    r_off = await _create_def(client, h, pid, "Dubbo 直连", "dubbo",
                              {"registry": "dubbo://127.0.0.1:20880",
                               "interface": "com.example.DemoService", "method": "sayHello"})
    # D406：词表里已经没有「未开放」的协议了，所以这里改钉「最后一个上线的也能建」。
    assert r_off.status_code == 201, r_off.text

    r_bad = await _create_def(client, h, pid, "未知协议", "gopher", {})
    assert r_bad.status_code == 422 and "不支持的协议" in r_bad.text

    r_tcp = await _create_def(client, h, pid, "可改协议检查", "tcp", TCP_REQ)
    assert r_tcp.status_code == 201, r_tcp.text
    did = r_tcp.json()["id"]
    r_patch = await client.patch("/api/v1/api-definitions/" + did, json={
        "project_id": pid, "protocol": "sql", "request": SQL_REQ, "version": 1}, headers=h)
    assert r_patch.status_code == 409 and "协议创建后不可修改" in r_patch.text
    # 同协议显式传一遍不算冲突；改名照常成功
    r_ok = await client.patch("/api/v1/api-definitions/" + did, json={
        "project_id": pid, "protocol": "tcp", "name": "TCP 回显V2", "version": 1}, headers=h)
    assert r_ok.status_code == 200, r_ok.text
    assert r_ok.json()["version"] == 2 and r_ok.json()["protocol"] == "tcp"


async def test_case_overlay_follows_definition_protocol(client, make_user) -> None:
    h, pid = await _setup(client, make_user, "case")
    r = await _create_def(client, h, pid, "TCP 用例宿主", "tcp", TCP_REQ)
    assert r.status_code == 201, r.text
    did = r.json()["id"]
    r_case = await client.post("/api/v1/api-cases", json={
        "project_id": pid, "definition_id": did, "name": "改 payload",
        "request": {"payload": "PONG"}}, headers=h)
    assert r_case.status_code == 201, r_case.text
    case = r_case.json()
    assert case["request"] == {"payload": "PONG"}
    # 覆盖层合并：定义 host/port 保留，payload 被替换
    assert case["effective_request"]["host"] == "127.0.0.1"
    assert case["effective_request"]["payload"] == "PONG"
    # HTTP 专用键不能出现在 TCP 覆盖层（extra=forbid，当场 422）
    r_bad = await client.post("/api/v1/api-cases", json={
        "project_id": pid, "definition_id": did, "name": "写错键",
        "request": {"url": "http://x"}}, headers=h)
    assert r_bad.status_code == 422
    # request_unset 也按协议键集判定
    r_unset = await client.patch("/api/v1/api-cases/" + case["id"], json={
        "project_id": pid, "request_unset": ["url"]}, headers=h)
    assert r_unset.status_code == 422


async def test_debug_tcp_inline_hits_fake_server(client, make_user) -> None:
    async def echo(reader, writer):
        data = await reader.read(1024)
        if data:
            writer.write(data)
            await writer.drain()
        writer.close()

    srv = await asyncio.start_server(echo, "127.0.0.1", 0)
    port = srv.sockets[0].getsockname()[1]
    try:
        h, pid = await _setup(client, make_user, "tcprun")
        req = dict(TCP_REQ, port=port,
                   assertions=[{"type": "status_code", "expected": 200},
                               {"type": "body_contains", "expected": "PING"}])
        r = await client.post("/api/v1/api-debug", json={
            "project_id": pid, "protocol": "tcp", "request": req}, headers=h)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["ok"] is True and body["passed"] is True
        assert body["status"] == 200 and body["body_text"] == "PING"
        assert body["run_id"]
    finally:
        srv.close()
        await srv.wait_closed()


async def test_debug_sql_missing_data_source_is_evidence_not_500(client, make_user) -> None:
    h, pid = await _setup(client, make_user, "sqlrun")
    r = await client.post("/api/v1/api-debug", json={
        "project_id": pid, "protocol": "sql", "request": SQL_REQ}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is False
    assert "数据源" in (body["error"] or "")


async def test_export_skips_non_http_with_notes(client, make_user) -> None:
    h, pid = await _setup(client, make_user, "export")
    assert (await _create_def(client, h, pid, "HTTP 接口", "http", HTTP_REQ, path="/h")).status_code == 201
    assert (await _create_def(client, h, pid, "TCP 接口", "tcp", TCP_REQ)).status_code == 201
    r = await client.post("/api/v1/api-export", json={"project_id": pid}, headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["exported"] == 1
    assert any("TCP" in n and "未导出" in n for n in body["notes"])


async def test_run_protocol_sql_against_real_mysql() -> None:
    """SQL 全链走真库（测试库自身）：SELECT → columns/rows body → 断言 → 密码不进快照。"""
    url = get_engine().url
    cfg = {"id": "itest", "type": "mysql", "name": "itest", "host": url.host,
           "port": url.port or 3306, "database": url.database,
           "username": url.username, "password": url.password}
    req = {"data_source": "itest", "sql": "SELECT 1 AS n", "params": {}, "max_rows": 10,
           "assertions": [{"type": "body_contains", "expected": '"n": 1'}]}
    out = await run_protocol("sql", req, databases=[cfg])
    assert out.ok, out.error
    assert out.passed(), out.assertions
    body = json.loads(out.body_text or "{}")
    assert body["columns"] == ["n"] and body["rows"] == [{"n": 1}]
    assert "password" not in (out.sent_request or {})


async def test_scenario_api_case_step_runs_tcp(client, session, make_user) -> None:
    """场景 h_api_case 对非 HTTP 用例走 run_protocol（与调试/用例同一条执行核）。"""
    async def echo(reader, writer):
        data = await reader.read(1024)
        if data:
            writer.write(data)
            await writer.drain()
        writer.close()

    srv = await asyncio.start_server(echo, "127.0.0.1", 0)
    port = srv.sockets[0].getsockname()[1]
    try:
        u, h = await make_user("d399scn")
        pid = (await client.post("/api/v1/projects", json={"name": "d399_scn"}, headers=h)).json()["id"]
        req = dict(TCP_REQ, port=port,
                   assertions=[{"type": "body_contains", "expected": "PING"}])
        d = await _create_def(client, h, pid, "场景 TCP 用例宿主", "tcp", req)
        assert d.status_code == 201, d.text
        c = await client.post("/api/v1/api-cases", json={
            "project_id": pid, "definition_id": d.json()["id"], "name": "场景里跑 TCP"}, headers=h)
        assert c.status_code == 201, c.text
        cid = c.json()["id"]

        ctx = ExecutionContext(
            session, EventBus(FakeAsyncRedis(decode_responses=True)), "run-d399", pid,
            {}, {}, 10000,
            actor={"user_id": u.id, "user_name": u.name, "is_system_admin": u.is_system_admin,
                   "perms": {"api:case:read", "api:def:read"}, "entry": "web"},
            databases=[], tcp={})
        out = await dispatch({"key": "c1", "kind": "api_case", "name": "c1", "ref": cid,
                              "config": {}, "children": []}, ctx, run_children=make_runner(ctx))
        assert out.status == "pass", out.message
        assert out.detail["response"]["status"] == 200
        assert out.detail["response"]["body"] == "PING"
    finally:
        srv.close()
        await srv.wait_closed()
