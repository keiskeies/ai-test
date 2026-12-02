"""TCP 执行器（环境「TCP 配置」+ 场景 tcp_request 步骤）。

只做明文 TCP（TCP over TLS 不在本批范围）。连接选项来自环境 tcp 段：
- nodelay → TCP_NODELAY；
- re_use_connection → 同一 run 内按 host:port 复用 socket（坏连接重连一次）；
- close_connection → 读完立即关闭，不进入复用缓存。

结果按字节返回，由 handler 解码成 body_text；零字节响应判 error，避免无断言时假绿。
"""
from __future__ import annotations

import asyncio
import base64
import socket
import time
from dataclasses import dataclass

TcpConnection = tuple[asyncio.StreamReader, asyncio.StreamWriter]
TcpCache = dict[tuple[str, int], TcpConnection]

READ_MODES = ("one", "until_close", "bytes")
ENCODINGS = ("utf-8", "hex", "base64")


class TcpExecError(ValueError):
    """TCP 配置非法 / 连接失败 / 读写超时 / 零字节响应。"""


@dataclass(frozen=True)
class TcpOutcome:
    body: bytes
    elapsed_ms: int
    remote: str


def encode_payload(payload: str, encoding: str) -> bytes:
    if encoding == "utf-8":
        return payload.encode("utf-8")
    try:
        if encoding == "hex":
            return bytes.fromhex(payload.strip())
        if encoding == "base64":
            return base64.b64decode(payload, validate=True)
    except (ValueError, TypeError) as exc:
        raise TcpExecError("payload 不是合法的 " + encoding + "：" + str(exc)[:160]) from exc
    raise TcpExecError("不支持的编码：" + repr(encoding))


def decode_payload(body: bytes, encoding: str) -> tuple[str, str]:
    """返回 (文本, 实际编码)；utf-8 解不出时回退 hex，调用方把实际编码写进响应头。"""
    if encoding == "hex":
        return body.hex(), "hex"
    if encoding == "base64":
        return base64.b64encode(body).decode("ascii"), "base64"
    try:
        return body.decode("utf-8"), "utf-8"
    except UnicodeDecodeError:
        return body.hex(), "hex"


async def open_tcp(host: str, port: int, *, connect_timeout_ms: int,
                   nodelay: bool = False) -> TcpConnection:
    try:
        reader, writer = await asyncio.wait_for(
            asyncio.open_connection(host, port),
            timeout=max(0.05, connect_timeout_ms / 1000),
        )
    except TimeoutError as exc:
        raise TcpExecError("TCP 连接超时（" + host + ":" + str(port) + "）") from exc
    except OSError as exc:
        raise TcpExecError("TCP 连接失败（" + host + ":" + str(port) + "）：" + str(exc)[:200]) from exc
    if nodelay:
        sock = writer.get_extra_info("socket")
        if sock is not None:
            try:
                sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            except OSError:
                pass
    return reader, writer


async def close_tcp(conn: TcpConnection) -> None:
    _, writer = conn
    try:
        writer.close()
        # 对端不主动关连接时 wait_closed 可能一直等；这里只做尽力而为的优雅关闭。
        await asyncio.wait_for(writer.wait_closed(), timeout=1.0)
    except (TimeoutError, OSError, ConnectionError):
        pass


async def close_tcp_cache(cache: TcpCache | None) -> None:
    for conn in list((cache or {}).values()):
        await close_tcp(conn)
    if cache is not None:
        cache.clear()


async def _read_once(reader: asyncio.StreamReader, size: int, timeout_s: float) -> bytes:
    try:
        return await asyncio.wait_for(reader.read(size), timeout=timeout_s)
    except TimeoutError as exc:
        raise TcpExecError("TCP 读取超时（" + str(int(timeout_s * 1000)) + "ms）") from exc
    except OSError as exc:
        raise TcpExecError("TCP 读取失败：" + str(exc)[:200]) from exc


async def _read_body(reader: asyncio.StreamReader, *, read_mode: str, read_bytes: int | None,
                     max_bytes: int, read_timeout_ms: int) -> bytes:
    timeout_s = max(0.05, read_timeout_ms / 1000)
    if read_mode == "one":
        return await _read_once(reader, max_bytes, timeout_s)
    if read_mode == "bytes":
        target = min(read_bytes or max_bytes, max_bytes)
        chunks: list[bytes] = []
        got = 0
        while got < target:
            chunk = await _read_once(reader, target - got, timeout_s)
            if not chunk:
                break
            chunks.append(chunk)
            got += len(chunk)
        return b"".join(chunks)
    if read_mode == "until_close":
        chunks = []
        got = 0
        while got < max_bytes:
            chunk = await _read_once(reader, max_bytes - got, timeout_s)
            if not chunk:
                break
            chunks.append(chunk)
            got += len(chunk)
        return b"".join(chunks)
    raise TcpExecError("不支持的 read_mode：" + repr(read_mode))


async def _roundtrip(conn: TcpConnection, payload: bytes, *, read_mode: str,
                     read_bytes: int | None, max_bytes: int, read_timeout_ms: int) -> bytes:
    reader, writer = conn
    timeout_s = max(0.05, read_timeout_ms / 1000)
    try:
        writer.write(payload)
        await asyncio.wait_for(writer.drain(), timeout=timeout_s)
    except TimeoutError as exc:
        raise TcpExecError("TCP 发送超时") from exc
    except OSError as exc:
        raise TcpExecError("TCP 发送失败：" + str(exc)[:200]) from exc
    return await _read_body(reader, read_mode=read_mode, read_bytes=read_bytes,
                            max_bytes=max_bytes, read_timeout_ms=read_timeout_ms)


async def tcp_roundtrip(
    host: str,
    port: int,
    payload: bytes,
    *,
    read_mode: str = "one",
    read_bytes: int | None = None,
    max_bytes: int = 65536,
    connect_timeout_ms: int = 5000,
    read_timeout_ms: int = 5000,
    nodelay: bool = False,
    close_connection: bool = False,
    re_use_connection: bool = False,
    cache: TcpCache | None = None,
) -> TcpOutcome:
    if read_mode not in READ_MODES:
        raise TcpExecError("不支持的 read_mode：" + repr(read_mode))
    if read_mode == "bytes" and (not isinstance(read_bytes, int) or read_bytes <= 0):
        raise TcpExecError("read_mode=bytes 时 read_bytes 必须是正整数")
    started = time.monotonic()
    key = (host, port)
    conn = cache.get(key) if (re_use_connection and cache is not None) else None
    if conn is not None and conn[1].is_closing():
        if cache is not None:
            cache.pop(key, None)
        conn = None
    fresh = conn is None
    if conn is None:
        conn = await open_tcp(host, port, connect_timeout_ms=connect_timeout_ms, nodelay=nodelay)
    try:
        try:
            body = await _roundtrip(conn, payload, read_mode=read_mode, read_bytes=read_bytes,
                                    max_bytes=max_bytes, read_timeout_ms=read_timeout_ms)
        except TcpExecError:
            if fresh:
                raise
            await close_tcp(conn)
            if cache is not None:
                cache.pop(key, None)
            conn = await open_tcp(host, port, connect_timeout_ms=connect_timeout_ms,
                                  nodelay=nodelay)
            body = await _roundtrip(conn, payload, read_mode=read_mode, read_bytes=read_bytes,
                                    max_bytes=max_bytes, read_timeout_ms=read_timeout_ms)
    except TcpExecError:
        await close_tcp(conn)
        if cache is not None:
            cache.pop(key, None)
        raise
    if not body:
        await close_tcp(conn)
        if cache is not None:
            cache.pop(key, None)
        raise TcpExecError("TCP 连接已建立但未收到任何数据")
    if re_use_connection and cache is not None and not close_connection:
        cache[key] = conn
    else:
        await close_tcp(conn)
    return TcpOutcome(body=body, elapsed_ms=int((time.monotonic() - started) * 1000),
                      remote=host + ":" + str(port))
