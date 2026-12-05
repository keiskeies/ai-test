"""WebSocket 执行器单测（D400）：收帧三模式、零帧、握手失败、子协议、二进制帧。

靶子用 `websockets` 自带的 asyncio server 起在随机端口（同库、零额外依赖、零外部 broker），
不 mock 传输层——这些结论（握手被拒是 error、零帧不判通过）只有在真握手时才有意义。
"""
from __future__ import annotations

import pytest
import pytest_asyncio
from websockets.asyncio.server import serve
from websockets.datastructures import Headers
from websockets.http11 import Response

from app.shared.ws_exec import WsExecError, ws_roundtrip


@pytest_asyncio.fixture
async def echo_server():
    """回显：收到什么发回什么；收到 "BYE" 后主动关闭（code 1000）。"""
    async def handler(conn):
        try:
            async for msg in conn:
                await conn.send(msg)
                if msg == "BYE":
                    await conn.close(code=1000, reason="bye")
                    return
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
async def multi_frame_server():
    """建连后立刻连发三帧，然后保持连接（不主动关）——用来钉 count 与 until_close。"""
    async def handler(conn):
        for i in range(3):
            await conn.send("f" + str(i))
        # 不关：让 count 模式靠「收够就走」，until_close 靠读超时收尾
        await conn.wait_closed()

    server = await serve(handler, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        yield port
    finally:
        server.close()
        await server.wait_closed()


@pytest_asyncio.fixture
async def silent_server():
    """建连成功但一帧都不发：零帧必须判 error，而不是「通过但没内容」。"""
    async def handler(conn):
        await conn.wait_closed()

    server = await serve(handler, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        yield port
    finally:
        server.close()
        await server.wait_closed()


async def test_send_and_receive_first_frame(echo_server) -> None:
    out = await ws_roundtrip("ws://127.0.0.1:" + str(echo_server), send="PING")
    assert out.frames == ["PING"]
    assert out.body_text == "PING"
    assert out.remote.startswith("127.0.0.1:")
    assert out.close_code == 1000


async def test_receive_count_stops_at_n(multi_frame_server) -> None:
    out = await ws_roundtrip("ws://127.0.0.1:" + str(multi_frame_server),
                             receive_mode="count", receive_count=2)
    assert out.frames == ["f0", "f1"]


async def test_receive_until_close_reads_all_then_times_out(multi_frame_server) -> None:
    """对端不关也不发了：until_close 按读超时收尾，已收到的三帧都要在。"""
    out = await ws_roundtrip("ws://127.0.0.1:" + str(multi_frame_server),
                             receive_mode="until_close", receive_timeout_ms=300)
    assert out.frames == ["f0", "f1", "f2"]
    assert out.truncated is True


async def test_until_close_sees_peer_close_code(echo_server) -> None:
    out = await ws_roundtrip("ws://127.0.0.1:" + str(echo_server), send="BYE",
                             receive_mode="until_close", receive_timeout_ms=1000)
    assert out.close_code == 1000


async def test_zero_frames_is_error_not_pass(silent_server) -> None:
    with pytest.raises(WsExecError) as exc:
        await ws_roundtrip("ws://127.0.0.1:" + str(silent_server), receive_timeout_ms=200)
    assert "没有收到任何帧" in str(exc.value)


async def test_receive_timeout_message_distinguishes_wait_from_connect(silent_server) -> None:
    """「等消息超时」与「连不上」必须是两句话——排查方向完全不同。"""
    with pytest.raises(WsExecError) as exc:
        await ws_roundtrip("ws://127.0.0.1:" + str(silent_server), receive_timeout_ms=100)
    msg = str(exc.value)
    assert "没有收到任何帧" in msg and "连接失败" not in msg


async def test_bad_scheme_rejected_before_connecting() -> None:
    with pytest.raises(WsExecError) as exc:
        await ws_roundtrip("http://127.0.0.1:1/x")
    assert "ws:// 或 wss://" in str(exc.value)


async def test_count_mode_requires_count(echo_server) -> None:
    with pytest.raises(WsExecError) as exc:
        await ws_roundtrip("ws://127.0.0.1:" + str(echo_server), receive_mode="count")
    assert "count 必须是正整数" in str(exc.value)


async def test_unknown_receive_mode_rejected(echo_server) -> None:
    with pytest.raises(WsExecError) as exc:
        await ws_roundtrip("ws://127.0.0.1:" + str(echo_server), receive_mode="forever")
    assert "不支持的收帧方式" in str(exc.value)


async def test_handshake_401_is_error_with_status() -> None:
    """握手被拒不能伪装成「连上了但没消息」：文案要点名 HTTP 状态码。"""
    def reject(conn, request):
        return Response(401, "Unauthorized", Headers(), b"")

    server = await serve(lambda conn: None, "127.0.0.1", 0, process_request=reject)
    port = server.sockets[0].getsockname()[1]
    try:
        with pytest.raises(WsExecError) as exc:
            await ws_roundtrip("ws://127.0.0.1:" + str(port), send="x")
        msg = str(exc.value)
        assert "握手失败" in msg and "401" in msg
    finally:
        server.close()
        await server.wait_closed()


async def test_subprotocol_negotiated() -> None:
    async def handler(conn):
        await conn.send("hi")

    server = await serve(handler, "127.0.0.1", 0, subprotocols=["chat", "log"])
    port = server.sockets[0].getsockname()[1]
    try:
        out = await ws_roundtrip("ws://127.0.0.1:" + str(port), subprotocols=["chat"])
        assert out.subprotocol == "chat"
    finally:
        server.close()
        await server.wait_closed()


async def test_binary_frame_decodes_to_hex_when_not_utf8() -> None:
    async def handler(conn):
        await conn.send(b"\xff\xfe\x00")

    server = await serve(handler, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        out = await ws_roundtrip("ws://127.0.0.1:" + str(port))
        # 解不出 utf-8 就回 hex（与 tcp_exec.decode_payload 同一口径），不抛 UnicodeDecodeError
        assert out.body_text == "fffe00"
    finally:
        server.close()
        await server.wait_closed()


async def test_headers_reach_the_server() -> None:
    seen: dict[str, str] = {}

    async def handler(conn):
        seen.update(dict(conn.request.headers))
        await conn.send("ok")

    server = await serve(handler, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]
    try:
        await ws_roundtrip("ws://127.0.0.1:" + str(port),
                           headers=[["X-Tenant", "t1"], ["X-Trace", "abc"]])
        # HTTP 头名大小写不敏感：服务端存的是它收到的那份写法，比较一律按小写
        lowered = {k.lower(): v for k, v in seen.items()}
        assert lowered.get("x-tenant") == "t1"
        assert lowered.get("x-trace") == "abc"
    finally:
        server.close()
        await server.wait_closed()
