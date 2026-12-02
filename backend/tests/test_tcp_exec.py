"""TCP 执行器单测：三种 read_mode、超时、零字节、复用/关闭、编码（D395）。"""
from __future__ import annotations

import asyncio

import pytest
import pytest_asyncio

from app.shared.tcp_exec import (
    TcpExecError,
    close_tcp_cache,
    decode_payload,
    encode_payload,
    tcp_roundtrip,
)


@pytest_asyncio.fixture
async def echo_server():
    state = {"connections": 0}

    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        state["connections"] += 1
        try:
            while True:
                data = await reader.read(4096)
                if not data:
                    break
                writer.write(data)
                await writer.drain()
        finally:
            writer.close()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]  # type: ignore[union-attr]
    try:
        yield port, state
    finally:
        server.close()
        await server.wait_closed()


async def _serve_once(payload: bytes, *, delay: float = 0.0):
    async def handle(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        await reader.read(4096)
        if delay:
            await asyncio.sleep(delay)
        writer.write(payload)
        await writer.drain()
        writer.close()

    server = await asyncio.start_server(handle, "127.0.0.1", 0)
    port = server.sockets[0].getsockname()[1]  # type: ignore[union-attr]
    return server, port


@pytest.mark.asyncio
async def test_read_one(echo_server):
    port, _ = echo_server
    out = await tcp_roundtrip("127.0.0.1", port, b"ping")
    assert out.body == b"ping"
    assert out.remote == "127.0.0.1:" + str(port)


@pytest.mark.asyncio
async def test_read_bytes():
    server, port = await _serve_once(b"hello", delay=0.2)
    try:
        out = await tcp_roundtrip("127.0.0.1", port, b"x", read_mode="bytes", read_bytes=5)
        assert out.body == b"hello"
    finally:
        server.close()
        await server.wait_closed()


@pytest.mark.asyncio
async def test_read_until_close():
    server, port = await _serve_once(b"bye")
    try:
        out = await tcp_roundtrip("127.0.0.1", port, b"x", read_mode="until_close")
        assert out.body == b"bye"
    finally:
        server.close()
        await server.wait_closed()


@pytest.mark.asyncio
async def test_zero_bytes_is_error():
    server, port = await _serve_once(b"")
    try:
        with pytest.raises(TcpExecError, match="未收到任何数据"):
            await tcp_roundtrip("127.0.0.1", port, b"x")
    finally:
        server.close()
        await server.wait_closed()


@pytest.mark.asyncio
async def test_reuse_connection(echo_server):
    port, state = echo_server
    cache: dict = {}
    await tcp_roundtrip("127.0.0.1", port, b"a", re_use_connection=True, cache=cache)
    await tcp_roundtrip("127.0.0.1", port, b"b", re_use_connection=True, cache=cache)
    assert state["connections"] == 1
    await close_tcp_cache(cache)
    assert not cache


@pytest.mark.asyncio
async def test_close_connection_skips_cache(echo_server):
    port, state = echo_server
    cache: dict = {}
    await tcp_roundtrip("127.0.0.1", port, b"a", re_use_connection=True,
                        close_connection=True, cache=cache)
    await tcp_roundtrip("127.0.0.1", port, b"b", re_use_connection=True,
                        close_connection=True, cache=cache)
    assert state["connections"] == 2
    assert not cache


@pytest.mark.asyncio
async def test_read_timeout():
    server, port = await _serve_once(b"late", delay=0.5)
    try:
        with pytest.raises(TcpExecError, match="读取超时"):
            await tcp_roundtrip("127.0.0.1", port, b"x", read_timeout_ms=50)
    finally:
        server.close()
        await server.wait_closed()


def test_payload_encoding():
    assert encode_payload("中文", "utf-8") == "中文".encode()
    assert encode_payload("6869", "hex") == b"hi"
    assert encode_payload("aGk=", "base64") == b"hi"
    with pytest.raises(TcpExecError):
        encode_payload("zz", "hex")
    assert decode_payload(b"hi", "utf-8") == ("hi", "utf-8")
    assert decode_payload(b"\xff", "utf-8") == ("ff", "hex")
    assert decode_payload(b"hi", "base64") == ("aGk=", "base64")
