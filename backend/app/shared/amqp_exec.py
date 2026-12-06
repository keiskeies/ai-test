"""AMQP 0-9-1 一次性执行器（D405）：建连 → publish 或 get → 断开。

口径与 MQTT 同源（见 `broker_common`）：
- `publish` 成功 = broker 确认（aio_pika 默认开 publisher confirms），body 为空串；
- `get` 取到一条消息即返回，body = 消息体（utf-8 解不出回退 hex）；零消息 = error；
- `declare` 显式打开才声明交换机/队列并绑定——默认不去动 broker 拓扑，
  测试工具不应该悄悄在别人的生产 broker 上创建 durable 队列；
- 消息体本批只发文本（utf-8）。二进制载荷要新增 `payload_encoding` 键，
  而 AMQP 的覆盖键已登记为固定集合，加键是独立的一刀。
"""
from __future__ import annotations

import asyncio
import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.shared.broker_common import (
    BrokerExecError,
    broker_target,
    connect_timeout_s,
    ssl_context,
)
from app.shared.tcp_exec import decode_payload

AMQP_DEFAULT_PORT = 5672
AMQP_OPERATIONS = ("publish", "get")
AMQP_EXCHANGE_TYPES = ("direct", "fanout", "topic", "headers")


@dataclass(frozen=True)
class AmqpOutcome:
    body_text: str
    payload_encoding: str
    payload_bytes: int
    queue: str
    exchange: str
    routing_key: str
    message_count: int
    broker: str
    elapsed_ms: int


def _int_or(value: Any, default: int, *, low: int, high: int) -> int:
    if isinstance(value, int) and not isinstance(value, bool) and low <= value <= high:
        return value
    return default


def _message_properties(aio_pika: Any, props: Mapping[str, Any]) -> dict[str, Any]:
    """只挑 Message 认识的键；headers 必须是 str→str（AMQP table 的合法子集）。"""
    out: dict[str, Any] = {}
    content_type = props.get("content_type")
    if isinstance(content_type, str) and content_type:
        out["content_type"] = content_type
    headers = props.get("headers")
    if isinstance(headers, Mapping) and headers:
        out["headers"] = {str(k): str(v) for k, v in headers.items()}
    for key in ("correlation_id", "reply_to"):
        val = props.get(key)
        if isinstance(val, str) and val:
            out[key] = val
    return out


async def _get_with_timeout(queue: Any, timeout_ms: int) -> Any:
    """在预算内轮询队列；取不到就报「等到超时」，与「连不上」区分开。

    `Queue.get(fail=False)` 在队列空时**立刻**回 None（broker 回的是 GetEmpty，不是等超时），
    所以每轮必须自己 sleep 一下，否则整个预算会变成 RPC 空转。单轮 timeout 也压到 1s，
    这样 broker 卡住时还能在预算内重试，而不是一次等死。
    """
    deadline = time.monotonic() + timeout_ms / 1000
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            break
        msg = await queue.get(no_ack=True, fail=False, timeout=min(remaining, 1.0))
        if msg is not None:
            return msg
        await asyncio.sleep(min(0.1, max(0.0, deadline - time.monotonic())))
    raise BrokerExecError(
        "等待 " + str(timeout_ms) + " ms 未从队列 " + str(queue.name) + " 取到消息："
        "连接正常，但队列里没有可消费的消息（检查发布端是否已发送、"
        "routing_key 与绑定是否匹配）"
    )


async def amqp_run(conn: Mapping[str, Any], *, operation: str, exchange: str = "",
                   routing_key: str = "", queue: str = "",
                   declare: Mapping[str, Any] | None = None, payload: str = "",
                   properties: Mapping[str, Any] | None = None,
                   timeout_ms: int = 5000) -> AmqpOutcome:
    """执行一次 AMQP 操作。配置/网络/超时错误一律 BrokerExecError。"""
    try:
        import aio_pika
    except ImportError as exc:  # pragma: no cover - 依赖缺失时才有
        raise BrokerExecError("未安装 aio-pika：AMQP 执行需要 `pip install aio-pika`") from exc

    host = str(conn.get("host") or "").strip()
    if not host:
        raise BrokerExecError("AMQP 连接缺少 host")
    if operation not in AMQP_OPERATIONS:
        raise BrokerExecError("不支持的 AMQP 操作：" + repr(operation))
    port = _int_or(conn.get("port"), AMQP_DEFAULT_PORT, low=1, high=65535)
    target = broker_target(conn, AMQP_DEFAULT_PORT)
    decl = declare or {}
    props = properties or {}
    # 词表错误在**建连之前**判：配置写错不该先花一次握手，也不该被「连不上」盖住。
    if decl.get("enabled") is True and exchange:
        ex_type = str(decl.get("exchange_type") or "direct")
        if ex_type not in AMQP_EXCHANGE_TYPES:
            raise BrokerExecError("不支持的交换机类型：" + repr(ex_type)
                                 + "（可选：" + " / ".join(AMQP_EXCHANGE_TYPES) + "）")
    body = payload.encode("utf-8")

    kwargs: dict[str, Any] = {
        "host": host,
        "port": port,
        "login": str(conn.get("username") or "guest"),
        "password": str(conn.get("password") or "guest"),
        "virtualhost": str(conn.get("vhost") or "/"),
        "timeout": connect_timeout_s(timeout_ms),
    }
    if conn.get("tls") is True:
        kwargs["ssl"] = True
        kwargs["ssl_context"] = ssl_context(conn.get("tls_verify") is not False)

    started = time.monotonic()

    def _elapsed() -> int:
        return int((time.monotonic() - started) * 1000)

    try:
        connection = await aio_pika.connect_robust(**kwargs)
    except Exception as exc:  # noqa: BLE001 - 驱动异常族不稳定，统一折成一句人话
        raise BrokerExecError(
            "AMQP 连接失败（" + target + "）：" + str(exc)[:200]
        ) from exc

    try:
        async with connection:
            channel = await connection.channel()
            declared_queue = None
            if decl.get("enabled") is True:
                if exchange:
                    ex_type = str(decl.get("exchange_type") or "direct")
                    await channel.declare_exchange(
                        exchange, aio_pika.ExchangeType(ex_type),
                        durable=decl.get("exchange_durable") is not False)
                if queue:
                    declared_queue = await channel.declare_queue(
                        queue, durable=decl.get("queue_durable") is not False)
                if declared_queue is not None and exchange and decl.get("bind") is not False:
                    bound = await channel.get_exchange(exchange)
                    await declared_queue.bind(bound, routing_key=routing_key)

            if operation == "publish":
                message = aio_pika.Message(body=body,
                                           **_message_properties(aio_pika, props))
                target_exchange = (await channel.get_exchange(exchange)
                                   if exchange else channel.default_exchange)
                await target_exchange.publish(
                    message, routing_key=routing_key,
                    timeout=connect_timeout_s(timeout_ms))
                return AmqpOutcome("", "utf-8", 0, queue, exchange, routing_key, 0,
                                   target, _elapsed())

            target_queue = declared_queue or await channel.get_queue(queue)
            message = await _get_with_timeout(target_queue, timeout_ms)
    except BrokerExecError:
        raise
    except Exception as exc:  # noqa: BLE001 - 同上：声明冲突/权限不足/超时都归一句
        raise BrokerExecError(
            "AMQP 执行失败（" + target + "）：" + str(exc)[:200]
        ) from exc

    raw = bytes(message.body)
    text, encoding = decode_payload(raw, "utf-8")
    return AmqpOutcome(text, encoding, len(raw), queue,
                       str(message.exchange or exchange), str(message.routing_key or ""),
                       1, target, _elapsed())
