"""WebSocket 协议全链（D400）：写侧校验 → 执行核 → 场景步骤 → 接口定义投影。

靶子同 test_ws_exec.py：`websockets` 自带 asyncio server，真握手、真收发。
这里比执行器单测多钉三件事：
- 写侧模型（WsRequest/WsOverlay）把非法配置挡在入库前，且 HTTP 专用键不能混进来；
- `run_protocol` 对未知/未上线协议与网络失败一律 ok=False，不抛；
- 场景 ws_request 走的是同一个执行核（环境 `ws` 段真生效），零帧是 error 不是 pass。
"""
from __future__ import annotations

import pytest
import pytest_asyncio
from fakeredis import FakeAsyncRedis
from pydantic import ValidationError
from websockets.asyncio.server import serve

from app.core.eventbus import EventBus
from app.modules.api_test.protocol_schemas import (
    WsRequest,
    normalize_overlay,
    normalize_request,
)
from app.modules.execution.protocols import run_protocol
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import dispatch, make_runner
from app.shared.protocol_specs import derive_identity, require_enabled
from app.shared.ws_exec import WsExecError


@pytest_asyncio.fixture
async def echo_server():
    async def handler(conn):
        try:
            async for msg in conn:
                await conn.send("echo:" + str(msg))
        except Exception:  # pragma: no cover - 客户端提前断开
            pass

    server = await serve(handler, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        yield port
    finally:
        server.close()
        await server.wait_closed()


@pytest_asyncio.fixture
async def silent_server():
    async def handler(conn):
        await conn.wait_closed()

    server = await serve(handler, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        yield port
    finally:
        server.close()
        await server.wait_closed()


# —— 写侧模型 ——————————————————————————————————————————————


def test_ws_request_rejects_non_ws_scheme() -> None:
    with pytest.raises(ValidationError) as exc:
        WsRequest.model_validate({"url": "http://x/y"})
    assert "ws:// 或 wss://" in str(exc.value)


def test_ws_request_count_mode_requires_count() -> None:
    with pytest.raises(ValidationError) as exc:
        WsRequest.model_validate({"url": "ws://h/p", "receive": {"mode": "count"}})
    assert "count" in str(exc.value)


def test_ws_request_rejects_http_only_keys() -> None:
    """method/body 这些 HTTP 键写进 WS 请求必须当场 422，不能静默丢掉。"""
    with pytest.raises(ValidationError):
        WsRequest.model_validate({"url": "ws://h/p", "method": "GET"})
    with pytest.raises(ValidationError):
        WsRequest.model_validate({"url": "ws://h/p", "receive": {"mode": "first", "x": 1}})


def test_ws_request_headers_must_be_pairs() -> None:
    with pytest.raises(ValidationError):
        WsRequest.model_validate({"url": "ws://h/p", "headers": [["only-one"]]})


def test_normalize_request_and_overlay_dispatch_by_protocol() -> None:
    req = normalize_request("websocket", {"url": "ws://h/p", "send": "hi"})
    assert req is not None and req["url"] == "ws://h/p" and req["receive"]["mode"] == "first"
    assert normalize_overlay("websocket", {}) is None
    ov = normalize_overlay("websocket", {"send": "PONG"})
    assert ov == {"send": "PONG"}
    with pytest.raises(ValidationError):
        normalize_overlay("websocket", {"method": "GET"})


def test_identity_projection_and_enabled() -> None:
    assert derive_identity("websocket", {"url": "ws://h:9000/p"}) == ("WS", "ws://h:9000/p")
    require_enabled("websocket")  # 不抛 = 已上线


# —— 执行核 ——————————————————————————————————————————————


async def test_run_protocol_round_trip_and_assertions(echo_server) -> None:
    req = {"url": "ws://127.0.0.1:" + str(echo_server), "send": "PING",
           "assertions": [{"type": "status_code", "expected": 200},
                          {"type": "body_contains", "expected": "echo:PING"}]}
    out = await run_protocol("websocket", req)
    assert out.ok, out.error
    assert out.passed(), out.assertions
    assert out.status == 200 and out.body_text == "echo:PING"
    assert out.headers["x-ws-frames"] == "1"
    assert out.headers["x-ws-closed"] == "true"
    assert out.headers["x-ws-verified"] == "true"
    assert out.headers["x-ws-remote"].startswith("127.0.0.1:")
    # 快照不含断言（报告里断言单列一行，不重复进请求体）
    assert "assertions" not in (out.sent_request or {})


async def test_run_protocol_renders_variables(echo_server) -> None:
    req = {"url": "ws://127.0.0.1:" + str(echo_server), "send": "${greeting}"}
    out = await run_protocol("websocket", req, variables={"greeting": "你好"})
    assert out.ok, out.error
    assert out.body_text == "echo:你好"
    assert (out.sent_request or {})["send"] == "你好"


async def test_run_protocol_zero_frames_is_not_ok(silent_server) -> None:
    """零帧 → ok=False 且 passed() 为 False：不能靠「没断言」蒙成绿。"""
    req = {"url": "ws://127.0.0.1:" + str(silent_server),
           "receive": {"mode": "first", "timeout_ms": 200}}
    out = await run_protocol("websocket", req)
    assert out.ok is False
    assert "没有收到任何帧" in (out.error or "")
    assert out.passed() is False


async def test_run_protocol_bad_scheme_returns_error_not_raise() -> None:
    out = await run_protocol("websocket", {"url": "ftp://x/y"})
    assert out.ok is False and "ws:// 或 wss://" in (out.error or "")


async def test_run_protocol_unreachable_port_returns_error() -> None:
    # 端口 1 上没有监听者：连接被拒也必须是 ok=False，不许抛 OSError 穿透
    out = await run_protocol("websocket", {"url": "ws://127.0.0.1:1/x"})
    assert out.ok is False and out.error


async def test_ws_options_verify_tls_flows_into_report(echo_server) -> None:
    """环境 ws 段生效的证据：关掉校验必须写进响应头，报告里能看见「这次没校验证书」。"""
    req = {"url": "ws://127.0.0.1:" + str(echo_server), "send": "x"}
    out = await run_protocol("websocket", req, ws_options={"verify_tls": False})
    assert out.ok, out.error
    assert out.headers["x-ws-verified"] == "false"


# —— 场景步骤 ——————————————————————————————————————————————


async def _ctx(session, pid, user, ws=None) -> ExecutionContext:
    return ExecutionContext(
        session, EventBus(FakeAsyncRedis(decode_responses=True)), "run-d400", pid,
        {}, {}, 10000,
        actor={"user_id": user.id, "user_name": user.name, "is_system_admin": user.is_system_admin,
               "perms": {"api:case:read", "api:def:read"}, "entry": "web"},
        databases=[], tcp={}, ws=ws or {})


async def test_scenario_ws_step_passes(session, make_user, echo_server) -> None:
    u, _h = await make_user("d400ws")
    ctx = await _ctx(session, "p-d400", u)
    node = {"key": "w1", "kind": "ws_request", "name": "发一帧",
            "config": {"url": "ws://127.0.0.1:" + str(echo_server), "send": "PING",
                       "assertions": [{"type": "body_contains", "expected": "echo:PING"}]},
            "children": []}
    out = await dispatch(node, ctx, run_children=make_runner(ctx))
    assert out.status == "pass", out.message
    assert out.detail["response"]["status"] == 200
    assert out.detail["response"]["body"] == "echo:PING"
    assert out.detail["assertions"][0]["passed"] is True


async def test_scenario_ws_step_zero_frames_is_error(session, make_user, silent_server) -> None:
    u, _h = await make_user("d400ws0")
    ctx = await _ctx(session, "p-d400", u)
    node = {"key": "w1", "kind": "ws_request", "name": "等不到帧",
            "config": {"url": "ws://127.0.0.1:" + str(silent_server),
                       "receive": {"mode": "first", "timeout_ms": 200}},
            "children": []}
    out = await dispatch(node, ctx, run_children=make_runner(ctx))
    assert out.status == "error", "零帧静默通过 = 假绿"
    assert "没有收到任何帧" in out.message


async def test_scenario_ws_step_missing_url_is_error(session, make_user) -> None:
    u, _h = await make_user("d400ws2")
    ctx = await _ctx(session, "p-d400", u)
    out = await dispatch({"key": "w1", "kind": "ws_request", "name": "没 url",
                          "config": {}, "children": []}, ctx, run_children=make_runner(ctx))
    assert out.status == "error" and "缺少 url" in out.message


async def test_scenario_ws_step_missing_variable_is_error(session, make_user) -> None:
    u, _h = await make_user("d400ws3")
    ctx = await _ctx(session, "p-d400", u)
    node = {"key": "w1", "kind": "ws_request", "name": "变量没给",
            "config": {"url": "ws://127.0.0.1:1/${path}"}, "children": []}
    out = await dispatch(node, ctx, run_children=make_runner(ctx))
    assert out.status == "error" and "缺少变量" in out.message


# —— 接口定义（写入口 + 列表投影） ——————————————————————————————


async def test_create_ws_definition_and_project_identity(client, make_user) -> None:
    _u, h = await make_user("d400api")
    pid = (await client.post("/api/v1/projects", json={"name": "d400_api"}, headers=h)).json()["id"]
    r = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "WS 回显", "protocol": "websocket",
        "method": "IGNORED", "path": "/ignored",
        "request": {"url": "ws://127.0.0.1:9000/ws", "send": "PING"}}, headers=h)
    assert r.status_code == 201, r.text
    body = r.json()
    # 非 HTTP 的 method/path 是后端派生投影：客户端传值不参与
    assert body["protocol"] == "websocket"
    assert body["method"] == "WS"
    assert body["path"] == "ws://127.0.0.1:9000/ws"
    assert body["status"] == "complete"

    r_bad = await client.post("/api/v1/api-definitions", json={
        "project_id": pid, "name": "坏 url", "protocol": "websocket",
        "request": {"url": "http://x/y"}}, headers=h)
    assert r_bad.status_code == 422 and "ws:// 或 wss://" in r_bad.text


async def test_ws_debug_against_fake_server(client, make_user, echo_server) -> None:
    _u, h = await make_user("d400dbg")
    pid = (await client.post("/api/v1/projects", json={"name": "d400_dbg"}, headers=h)).json()["id"]
    r = await client.post("/api/v1/api-debug", json={
        "project_id": pid, "protocol": "websocket",
        "request": {"url": "ws://127.0.0.1:" + str(echo_server), "send": "PING",
                    "assertions": [{"type": "body_contains", "expected": "echo:PING"}]}},
        headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True and body["passed"] is True
    assert body["status"] == 200 and body["body_text"] == "echo:PING"
    assert body["run_id"]


def test_ws_exec_error_type_is_value_error() -> None:
    """WsExecError 必须仍是 ValueError 家族：调用方按 ValueError 兜底的地方不会漏。"""
    assert issubclass(WsExecError, ValueError)
