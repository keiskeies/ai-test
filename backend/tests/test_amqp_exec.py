"""AMQP 执行器（D405）：对真实 RabbitMQ 跑 publish / get。

没有纯 Python 的 AMQP 0-9-1 broker，所以这组测试**需要真实 broker**：连不上就显式 skip
（`tests/broker_targets.amqp_url_or_skip`），不允许用假 mock 让测试变绿（计划 §8 R7）。
起法：`docker run -d -p 127.0.0.1:5673:5672 -e RABBITMQ_DEFAULT_USER=$TEST_USER -e RABBITMQ_DEFAULT_PASS=$TEST_PASS rabbitmq:3-alpine`，
再设 `TESTPILOT_AMQP_URL="amqp://${TEST_USER}:${TEST_PASS}@127.0.0.1:5673/"`（guest 只许 broker 本机回环，
走 Docker 端口映射会被拒；端口只绑回环避免弱口令 broker 暴露到局域网，详见 `broker_targets.py` 顶部）。
"""
from __future__ import annotations

import uuid

import pytest

from app.shared.amqp_exec import amqp_run
from app.shared.broker_common import BrokerExecError
from tests.broker_targets import amqp_conn, amqp_url_or_skip


def _name(prefix: str) -> str:
    return prefix + "." + uuid.uuid4().hex[:10]


def _declare(queue: str, **over) -> dict:
    row = {"enabled": True, "exchange_type": "direct", "exchange_durable": False,
           "queue_durable": False, "bind": True}
    row.update(over)
    return row


async def test_publish_then_get_round_trip() -> None:
    url = amqp_url_or_skip()
    conn = amqp_conn(url)
    queue = _name("it.round")
    declare = _declare(queue)

    pub = await amqp_run(conn, operation="publish", routing_key=queue,
                         queue=queue, declare=declare, payload="hello", timeout_ms=5000)
    assert pub.body_text == "" and pub.payload_bytes == 0
    assert pub.broker.endswith(":5672") or ":" in pub.broker

    got = await amqp_run(conn, operation="get", queue=queue, declare=declare, timeout_ms=5000)
    assert got.body_text == "hello"
    assert got.payload_encoding == "utf-8" and got.payload_bytes == 5
    assert got.message_count == 1


async def test_get_from_empty_queue_times_out_with_clear_wording() -> None:
    url = amqp_url_or_skip()
    conn = amqp_conn(url)
    queue = _name("it.empty")
    with pytest.raises(BrokerExecError) as exc:
        await amqp_run(conn, operation="get", queue=queue, declare=_declare(queue),
                       timeout_ms=400)
    msg = str(exc.value)
    assert "等待 400 ms 未从队列" in msg
    # 必须是「队列里没有消息」，不是「连不上」
    assert "没有可消费的消息" in msg and "连接失败" not in msg


async def test_connection_refused_is_a_connect_error() -> None:
    conn = {"id": "x", "host": "127.0.0.1", "port": 1, "vhost": "/",
            "username": "guest", "password": "guest"}
    with pytest.raises(BrokerExecError) as exc:
        await amqp_run(conn, operation="publish", routing_key="q", payload="x", timeout_ms=1500)
    assert "AMQP 连接失败" in str(exc.value)


async def test_exchange_declare_bind_and_publish() -> None:
    url = amqp_url_or_skip()
    conn = amqp_conn(url)
    exchange = _name("it.ex")
    queue = _name("it.q")
    declare = _declare(queue, exchange_type="topic")

    await amqp_run(conn, operation="publish", exchange=exchange, routing_key="a.b.c",
                   queue=queue, declare=declare, payload="routed", timeout_ms=5000)
    got = await amqp_run(conn, operation="get", queue=queue, declare=declare, timeout_ms=5000)
    assert got.body_text == "routed"
    assert got.exchange == exchange
    assert got.routing_key == "a.b.c"


async def test_binary_body_falls_back_to_hex() -> None:
    """执行器只发文本；但队列里的消息可能是别人发的二进制——解不出必须回退 hex。"""
    import aio_pika

    url = amqp_url_or_skip()
    conn = amqp_conn(url)
    queue = _name("it.bin")
    declare = _declare(queue)
    # 先用 aio_pika 自己建队列并塞一条非 UTF-8 消息（模拟「别的系统发过来的」）
    connection = await aio_pika.connect_robust(url)
    async with connection:
        channel = await connection.channel()
        await channel.declare_queue(queue, durable=False)
        await channel.default_exchange.publish(
            aio_pika.Message(body=b"\xff\xfe\x00"), routing_key=queue)

    got = await amqp_run(conn, operation="get", queue=queue, declare=declare, timeout_ms=5000)
    assert got.payload_encoding == "hex"
    assert got.body_text == "fffe00"


async def test_unknown_exchange_is_an_error_not_a_crash() -> None:
    url = amqp_url_or_skip()
    with pytest.raises(BrokerExecError):
        await amqp_run(amqp_conn(url), operation="publish",
                       exchange=_name("it.missing"), routing_key="x", payload="x",
                       timeout_ms=3000)


async def test_bad_input_is_an_error_not_a_crash() -> None:
    with pytest.raises(BrokerExecError):
        await amqp_run({"id": "x", "host": ""}, operation="publish", routing_key="q")
    with pytest.raises(BrokerExecError):
        await amqp_run({"id": "x", "host": "127.0.0.1"}, operation="nope", routing_key="q")
    with pytest.raises(BrokerExecError) as exc:
        await amqp_run({"id": "x", "host": "127.0.0.1"}, operation="publish", routing_key="q",
                       declare={"enabled": True, "exchange_type": "nope"}, exchange="e")
    assert "不支持的交换机类型" in str(exc.value)


# —— 无 broker 也能跑的契约检查 ————————————————————————————————
# 这组不是替代真 broker 测试，而是「API 漂移」的早警报：aio_pika 改参数名时，
# 真 broker 测试会 skip（CI 没起 rabbitmq 的话），而这里一定会红。


def test_aio_pika_api_shape_matches_our_calls() -> None:
    import inspect

    import aio_pika
    from aio_pika.abc import AbstractQueue

    connect_params = set(inspect.signature(aio_pika.connect_robust).parameters)
    for name in ("host", "port", "login", "password", "virtualhost", "ssl",
                 "ssl_context", "timeout"):
        assert name in connect_params, "connect_robust 少了参数 " + name

    msg_params = set(inspect.signature(aio_pika.Message.__init__).parameters)
    for name in ("body", "headers", "content_type", "correlation_id", "reply_to"):
        assert name in msg_params, "Message 少了参数 " + name

    assert {"direct", "fanout", "topic", "headers"} <= {
        e.value for e in aio_pika.ExchangeType}

    get_params = set(inspect.signature(AbstractQueue.get).parameters)
    assert {"no_ack", "fail", "timeout"} <= get_params
