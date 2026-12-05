"""D397 tcp_request 步骤：三种 read_mode、环境 tcp 选项、编码、超时与零字节。

socket 执行器本体已在 tests/test_tcp_exec.py 覆盖；这一层钉 handler 契约：配置解析、
环境 tcp 段（nodelay/re_use_connection/close_connection）真实传到执行器、结果进
last_response、环境断言/提取与断言失败判 fail。
"""
from __future__ import annotations

import asyncio

from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import h_tcp_request
from app.shared.tcp_exec import close_tcp_cache


async def _server(handler):
    srv = await asyncio.start_server(handler, "127.0.0.1", 0)
    port = srv.sockets[0].getsockname()[1]
    return srv, port


async def _stop(srv) -> None:
    srv.close()
    await srv.wait_closed()


def make_ctx(**kw):
    return ExecutionContext(None, None, "run-tcp", "p1", {}, **kw)


def node(config):
    return {"key": "t1", "kind": "tcp_request", "name": "发指令", "config": config}


async def test_echo_one_mode_passes_with_assertions() -> None:
    async def echo(reader, writer):
        data = await reader.read(1024)
        if data:
            writer.write(data)
            await writer.drain()
        writer.close()

    srv, port = await _server(echo)
    try:
        ctx = make_ctx()
        out = await h_tcp_request(node({
            "host": "127.0.0.1", "port": port, "payload": "PING",
            "read_mode": "one",
            "assertions": [{"type": "status_code", "expected": 200},
                           {"type": "body_contains", "expected": "PING"}],
        }), ctx, run_children=None)
        assert out.status == "pass", out.message
        assert ctx.last_response is not None
        assert ctx.last_response["body"] == "PING"
        assert out.detail["response"]["headers"]["x-tcp-remote"] == "127.0.0.1:" + str(port)
        assert out.detail["response"]["headers"]["x-tcp-encoding"] == "utf-8"
    finally:
        await _stop(srv)


async def test_bytes_mode_reads_exact_length() -> None:
    async def echo(reader, writer):
        data = await reader.read(1024)
        writer.write(data)
        await writer.drain()
        writer.close()

    srv, port = await _server(echo)
    try:
        out = await h_tcp_request(node({
            "host": "127.0.0.1", "port": port, "payload": "12345",
            "read_mode": "bytes", "read_bytes": 5,
            "assertions": [{"type": "body_contains", "expected": "12345"}],
        }), make_ctx(), run_children=None)
        assert out.status == "pass", out.message
        assert out.detail["response"]["body"] == "12345"
    finally:
        await _stop(srv)


async def test_until_close_mode_reads_until_peer_closes() -> None:
    async def echo_close(reader, writer):
        data = await reader.read(1024)
        writer.write(data)
        await writer.drain()
        writer.close()
        await writer.wait_closed()

    srv, port = await _server(echo_close)
    try:
        out = await h_tcp_request(node({
            "host": "127.0.0.1", "port": port, "payload": "END",
            "read_mode": "until_close",
            "assertions": [{"type": "body_contains", "expected": "END"}],
        }), make_ctx(), run_children=None)
        assert out.status == "pass", out.message
    finally:
        await _stop(srv)


async def test_hex_payload_is_decoded() -> None:
    received: list[bytes] = []

    async def echo(reader, writer):
        data = await reader.read(1024)
        received.append(data)
        writer.write(data)
        await writer.drain()
        writer.close()

    srv, port = await _server(echo)
    try:
        out = await h_tcp_request(node({
            "host": "127.0.0.1", "port": port, "payload": "70696e67",
            "encoding": "hex",
            "assertions": [{"type": "body_contains", "expected": "70696e67"}],
        }), make_ctx(), run_children=None)
        assert out.status == "pass", out.message
        # 发出的是解码后的字节；响应按同一编码回显成 hex 文本
        assert received == [b"ping"]
        assert out.detail["response"]["body"] == "70696e67"
    finally:
        await _stop(srv)


async def test_zero_byte_response_is_error() -> None:
    async def close_now(reader, writer):
        writer.close()
        await writer.wait_closed()

    srv, port = await _server(close_now)
    try:
        out = await h_tcp_request(node({
            "host": "127.0.0.1", "port": port, "payload": "x",
        }), make_ctx(), run_children=None)
        assert out.status == "error"
        assert "TCP" in out.message
    finally:
        await _stop(srv)


async def test_read_timeout_is_error() -> None:
    async def silent(reader, writer):
        await reader.read(1024)
        await asyncio.sleep(0.5)
        writer.close()

    srv, port = await _server(silent)
    try:
        out = await h_tcp_request(node({
            "host": "127.0.0.1", "port": port, "payload": "x",
            "read_timeout_ms": 50,
        }), make_ctx(), run_children=None)
        assert out.status == "error"
        assert "超时" in out.message
    finally:
        await _stop(srv)


async def test_env_tcp_options_forwarded_to_executor(monkeypatch) -> None:
    captured: dict = {}

    async def fake_roundtrip(host, port, payload, **kw):
        from app.shared.tcp_exec import TcpOutcome
        captured.update(host=host, port=port, payload=payload, **kw)
        return TcpOutcome(body=b"ok", elapsed_ms=1, remote=host + ":" + str(port))

    monkeypatch.setattr("app.modules.scenario.engine.handlers.tcp_roundtrip", fake_roundtrip)
    ctx = make_ctx(tcp={"classname": "TCPClientImpl", "re_use_connection": False,
                        "nodelay": True, "close_connection": True})
    out = await h_tcp_request(node({"host": "h", "port": 9000, "payload": "PING"}),
                              ctx, run_children=None)
    assert out.status == "pass", out.message
    assert captured["payload"] == b"PING"
    assert captured["nodelay"] is True
    assert captured["close_connection"] is True
    assert captured["re_use_connection"] is False
    assert captured["cache"] is ctx.tcp_cache


async def test_reuse_connection_keeps_single_socket() -> None:
    connections = 0

    async def echo_loop(reader, writer):
        nonlocal connections
        connections += 1
        while True:
            data = await reader.read(1024)
            if not data:
                break
            writer.write(data)
            await writer.drain()
        writer.close()

    srv, port = await _server(echo_loop)
    ctx = make_ctx(tcp={"re_use_connection": True})
    try:
        for _ in range(2):
            out = await h_tcp_request(node({"host": "127.0.0.1", "port": port,
                                            "payload": "PING"}), ctx, run_children=None)
            assert out.status == "pass", out.message
        assert connections == 1
    finally:
        await close_tcp_cache(ctx.tcp_cache)
        await _stop(srv)


async def test_assertion_failure_is_fail() -> None:
    async def echo(reader, writer):
        data = await reader.read(1024)
        writer.write(data)
        await writer.drain()
        writer.close()

    srv, port = await _server(echo)
    try:
        out = await h_tcp_request(node({
            "host": "127.0.0.1", "port": port, "payload": "PING",
            "assertions": [{"type": "body_contains", "expected": "NOPE"}],
        }), make_ctx(), run_children=None)
        assert out.status == "fail"
        assert "断言" in out.message
    finally:
        await _stop(srv)


async def test_bad_config_is_error() -> None:
    for cfg in ({"host": "h", "port": 0, "payload": "x"},
                {"host": "h", "port": 9000, "payload": "x", "encoding": "bogus"},
                {"host": "h", "port": 9000, "payload": "x", "read_mode": "bytes"},
                {"host": "h", "port": 9000, "payload": "x", "read_mode": "all"}):
        out = await h_tcp_request(node(cfg), make_ctx(), run_children=None)
        assert out.status == "error", (cfg, out.message)
