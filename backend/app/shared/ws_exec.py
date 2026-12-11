"""WebSocket 执行器（接口协议 websocket + 场景 ws_request 步骤）。

本批只做**一次往返**：建连 → 可选发一帧 → 按模式收帧 → 关闭。
- 不做跨步骤长连接复用：TCP 那套缓存能成立是因为 TCP 没有消息边界语义；WS 一旦复用，
  上一步残留的帧会被这一步读走，报告里两处结论互相污染。要长连接会话是另一个批次的事。
- 发送恒文本帧；收到二进制帧按 utf-8 解，解不出回退 hex 并在响应头标出实际编码
  （与 tcp_exec.decode_payload 同一套口径，直接复用，不再抄一份编码词表）。
- **零帧判 error**：没有响应就没有可断言的东西，静默通过等于假绿。
- 对端 close code ≠ 1000 不算失败（业务正常关闭），但写进响应头供断言。

依赖 `websockets` 是惰性的（本模块内 import）：没装它时后端照常启动，只有执行 WS 时报错。
"""
from __future__ import annotations

import asyncio
import ssl
import time
from dataclasses import dataclass, field
from typing import Any

from app.shared.pairs import pair_kv
from app.shared.tcp_exec import decode_payload

RECEIVE_MODES = ("first", "count", "until_close")


class WsExecError(ValueError):
    """url 非法 / 握手失败 / 建连或收帧超时 / 零帧响应 / 依赖缺失。"""


@dataclass(frozen=True)
class WsOutcome:
    frames: list[str] = field(default_factory=list)
    close_code: int | None = None
    subprotocol: str | None = None
    remote: str = ""
    elapsed_ms: int = 0
    truncated: bool = False

    @property
    def body_text(self) -> str:
        """最后一帧就是「这次的响应」；多帧时前面的只进计数，不拼成一个大字符串。"""
        return self.frames[-1] if self.frames else ""


def _ssl_context(verify_tls: bool) -> ssl.SSLContext | None:
    ctx = ssl.create_default_context()
    if not verify_tls:
        # 显式关校验必须由环境配置写死（默认 True），报告里由调用方标 x-ws-verified=false
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
    return ctx


def _remote_of(conn: Any) -> str:
    addr = getattr(conn, "remote_address", None)
    if isinstance(addr, tuple) and len(addr) >= 2:
        return str(addr[0]) + ":" + str(addr[1])
    return str(addr or "")


def _decode_frame(frame: str | bytes) -> tuple[str, str]:
    """返回 (文本, 实际编码)。文本帧原样；二进制帧 utf-8 解不出回退 hex。"""
    if isinstance(frame, str):
        return frame, "utf-8"
    return decode_payload(frame, "utf-8")


async def ws_roundtrip(
    url: str,
    *,
    headers: list[list[str]] | None = None,
    subprotocols: list[str] | None = None,
    send: str = "",
    receive_mode: str = "first",
    receive_count: int | None = None,
    receive_timeout_ms: int = 5000,
    open_timeout_ms: int = 5000,
    close_after: bool = True,
    verify_tls: bool = True,
    max_frames: int = 1000,
) -> WsOutcome:
    """执行一次 WS 往返。任何失败都抛 WsExecError（调用方折成 ok=False，不向上抛）。"""
    if receive_mode not in RECEIVE_MODES:
        raise WsExecError("不支持的收帧方式：" + repr(receive_mode)
                          + "（可选：" + " / ".join(RECEIVE_MODES) + "）")
    if receive_mode == "count" and (isinstance(receive_count, bool)
                                    or not isinstance(receive_count, int) or receive_count <= 0):
        raise WsExecError("收帧方式为 count 时，count 必须是正整数")
    if not url.startswith(("ws://", "wss://")):
        raise WsExecError("url 必须以 ws:// 或 wss:// 开头，收到 " + repr(url))

    try:
        from websockets.asyncio.client import connect
        from websockets.exceptions import (
            ConnectionClosed,
            InvalidHandshake,
            InvalidStatus,
            InvalidURI,
        )
    except ImportError as exc:  # pragma: no cover - 依赖缺失时的人话
        raise WsExecError("未安装 websockets 依赖，无法执行 WebSocket 请求") from exc

    pair_headers = [pair_kv(p) for p in (headers or [])]
    # websockets 的 Subprotocol 是 str 的 NewType，静态类型不接受 list[str]；
    # 这里按 Any 传（运行时就是字符串），不为一个 NewType 在模块顶层 import websockets。
    subs: list[Any] | None = list(subprotocols) if subprotocols else None
    ssl_ctx = _ssl_context(verify_tls) if url.startswith("wss://") else None
    started = time.monotonic()
    frames: list[str] = []
    truncated = False
    close_code: int | None = None
    subprotocol: str | None = None
    remote = ""

    try:
        async with connect(
            url,
            additional_headers=pair_headers or None,
            subprotocols=subs,
            open_timeout=max(0.05, open_timeout_ms / 1000),
            close_timeout=2,
            ssl=ssl_ctx,
            max_size=None,
            # 不主动 ping：心跳会让「等一条业务消息」的超时口径变糊
            ping_interval=None,
        ) as conn:
            remote = _remote_of(conn)
            subprotocol = getattr(conn, "subprotocol", None)
            if send:
                await conn.send(send)
            want = receive_count if receive_mode == "count" else None
            while True:
                if want is not None and len(frames) >= want:
                    break
                if len(frames) >= max_frames:
                    truncated = True
                    break
                try:
                    frame = await asyncio.wait_for(conn.recv(),
                                                   timeout=max(0.05, receive_timeout_ms / 1000))
                except TimeoutError:
                    # until_close：对端没关也没再发，按「收完了」处理；
                    # first/count：等不到就是没响应，下面统一判 error。
                    truncated = True
                    break
                except ConnectionClosed as exc:
                    close_code = exc.code
                    break
                text, _enc = _decode_frame(frame)
                frames.append(text)
                if receive_mode in ("first",):
                    break
            if close_after:
                await conn.close()
            close_code = getattr(conn, "close_code", None) or close_code
    except (InvalidURI, InvalidHandshake, InvalidStatus) as exc:
        # 握手失败：401/403/404 与 subprotocol 不协商都属于这里。不伪造 200。
        detail = str(exc)[:300]
        status = getattr(getattr(exc, "response", None), "status_code", None)
        raise WsExecError("WebSocket 握手失败"
                          + ("（HTTP " + str(status) + "）" if status else "")
                          + "：" + detail) from exc
    except TimeoutError as exc:
        raise WsExecError("WebSocket 建连超时（" + url + "）") from exc
    except OSError as exc:
        raise WsExecError("WebSocket 连接失败（" + url + "）：" + str(exc)[:200]) from exc

    elapsed = int((time.monotonic() - started) * 1000)
    if not frames:
        raise WsExecError("WebSocket 在 " + str(receive_timeout_ms) + " ms 内没有收到任何帧"
                          "（零帧响应不做断言依据）")
    return WsOutcome(frames=frames, close_code=close_code, subprotocol=subprotocol,
                     remote=remote, elapsed_ms=elapsed, truncated=truncated)
