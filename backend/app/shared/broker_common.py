"""消息中间件（MQTT / AMQP）执行器的公共件。

两个协议的执行骨架同形——建连 → 一次操作 → 拿「一条消息」或「一个 ack」→ 断开，
差别只在客户端库与字段名。把「等消息」这件事抽在这里，是为了让两边的超时口径**逐字相同**：
零消息一律 error，且文案必须说清是「等到超时」而不是「连接失败」——两者排查方向完全不同
（一个是发布端没发/QoS 不匹配，一个是地址/凭据/网络不对）。

依赖全部惰性 import：没装 aiomqtt / aio-pika 时后端照常启动，只有执行到该协议才报
「未安装依赖」。
"""
from __future__ import annotations

import asyncio
import ssl
from collections.abc import AsyncIterator, Mapping
from typing import Any


class BrokerExecError(ValueError):
    """配置非法 / 连接失败 / 等待消息超时。调用方折成 ok=False，不向上抛。"""


def broker_target(conn: Mapping[str, Any], default_port: int) -> str:
    """`host:port` 展示串（响应头与错误文案共用，端口缺省按协议默认值补）。"""
    host = str(conn.get("host") or "").strip()
    port = conn.get("port")
    if not isinstance(port, int) or isinstance(port, bool) or port <= 0:
        port = default_port
    return host + ":" + str(port)


def ssl_context(verify: bool) -> ssl.SSLContext:
    """TLS 上下文：verify=False 时关校验（报告里另有响应头留证，不静默降级）。"""
    ctx = ssl.create_default_context()
    if not verify:
        ctx.check_hostname = False
        ctx.verify_mode = ssl.CERT_NONE
    return ctx


def connect_timeout_s(timeout_ms: int) -> float:
    """建连超时：跟随本次等待预算，但夹在 1..60s——建连卡 5 分钟没有诊断价值。"""
    return max(1.0, min(60.0, timeout_ms / 1000))


async def wait_first(stream: AsyncIterator[Any], timeout_ms: int, what: str) -> Any:
    """等第一条消息；超时抛 BrokerExecError（**不是** asyncio.TimeoutError）。

    `what` 是「等的是什么」，调用方拼成一句能指导排查的话：订阅已建立但没消息到达，
    与连不上 broker 是两类问题，不能共用一句「超时」。
    """
    try:
        return await asyncio.wait_for(stream.__anext__(), timeout_ms / 1000)
    except TimeoutError as exc:
        raise BrokerExecError(
            "等待 " + str(timeout_ms) + " ms 未收到" + what
            + "：连接与订阅都已建立，但没有消息到达（检查发布端是否已发送、"
              "topic/队列是否一致、QoS 是否匹配；retain 消息会在订阅时立刻到达）"
        ) from exc
    except StopAsyncIteration as exc:  # pragma: no cover - 客户端库不会主动结束消息流
        raise BrokerExecError("消息流已关闭，未收到" + what) from exc
