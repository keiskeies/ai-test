"""MQTT 执行器（D404）：对真 broker（amqtt）跑 publish / subscribe_once。

钉的是**语义**而不是「函数被调到」：
- 收到的那条消息 = 响应体，topic/qos/retain 进响应头；
- 零消息必须是 error（不是「通过」），且文案要说「等待超时」而不是「连接失败」；
- 二进制载荷回退 hex，不让 UTF-8 解不出变成「空响应」。
"""
from __future__ import annotations

import asyncio
import socket

import pytest

from app.shared.broker_common import BrokerExecError
from app.shared.mqtt_exec import mqtt_run
from tests.broker_targets import MqttBrokerThread, event_loop_policy  # noqa: F401


@pytest.fixture
def broker():
    """匿名 broker（允许无凭据连接）。"""
    b = MqttBrokerThread().start()
    try:
        yield b
    finally:
        b.stop()


@pytest.fixture
def auth_broker():
    """要口令的 broker：用户名 tester / 口令 secret（argon2 口令文件）。"""
    b = MqttBrokerThread(username="tester", password="secret").start()
    try:
        yield b
    finally:
        b.stop()


def _conn(port: int, **over) -> dict:
    """匿名 broker 的连接（不带 username 就是匿名连接）。"""
    row: dict = {"id": "itest", "host": "127.0.0.1", "port": port}
    row.update(over)
    return row


def _dead_port() -> int:
    """占一个端口再放开：连它必然被拒（不依赖 1 号端口那种可能被占的假设）。"""
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = int(sock.getsockname()[1])
    sock.close()
    return port


async def test_publish_then_retained_subscribe(broker) -> None:
    """retain 消息在订阅时立刻下发——这是唯一不需要「先订后发」时序的确定路径。"""
    conn = _conn(broker.port)
    pub = await mqtt_run(conn, operation="publish", topic="demo/retained",
                         payload="hello", qos=1, retain=True)
    assert pub.body_text == "" and pub.payload_bytes == 0
    assert pub.topic == "demo/retained" and pub.qos == 1 and pub.retain is True

    sub = await mqtt_run(conn, operation="subscribe_once", topic="demo/retained",
                         qos=1, timeout_ms=5000)
    assert sub.body_text == "hello"
    assert sub.payload_encoding == "utf-8"
    assert sub.payload_bytes == 5
    assert sub.topic == "demo/retained"
    assert sub.retain is True
    assert sub.broker == "127.0.0.1:" + str(broker.port)


async def test_subscribe_once_receives_live_message(broker) -> None:
    conn = _conn(broker.port)
    sub_task = asyncio.create_task(
        mqtt_run(conn, operation="subscribe_once", topic="demo/live", qos=1,
                 timeout_ms=5000))
    await asyncio.sleep(0.5)      # 给订阅留出 SUBACK 的时间，避免「先发后订」丢消息
    await mqtt_run(conn, operation="publish", topic="demo/live", payload="live", qos=1)
    out = await asyncio.wait_for(sub_task, 10)
    assert out.body_text == "live" and out.qos == 1


async def test_zero_message_is_an_error_not_a_pass(broker) -> None:
    with pytest.raises(BrokerExecError) as exc:
        await mqtt_run(_conn(broker.port), operation="subscribe_once",
                       topic="demo/nothing", timeout_ms=300)
    msg = str(exc.value)
    assert "等待 300 ms 未收到" in msg
    # 关键：文案必须指向「没有消息到达」，不是「连不上」——两者排查方向完全不同
    assert "没有消息到达" in msg and "连接/收发失败" not in msg


async def test_connection_refused_is_a_connect_error() -> None:
    with pytest.raises(BrokerExecError) as exc:
        await mqtt_run(_conn(_dead_port()), operation="publish", topic="t", payload="x",
                       timeout_ms=1000)
    assert "MQTT 连接/收发失败" in str(exc.value)


async def test_hex_payload_is_decoded_back_to_hex(broker) -> None:
    """发 hex、收到的是非 UTF-8 字节 → 响应体回退 hex（与 TCP 同口径）。"""
    conn = _conn(broker.port)
    await mqtt_run(conn, operation="publish", topic="demo/bin", payload="fffe00",
                   payload_encoding="hex", qos=1, retain=True)
    out = await mqtt_run(conn, operation="subscribe_once", topic="demo/bin", qos=1,
                         timeout_ms=5000)
    assert out.payload_encoding == "hex"
    assert out.body_text == "fffe00"
    assert out.payload_bytes == 3


async def test_utf8_text_survives_round_trip(broker) -> None:
    conn = _conn(broker.port)
    await mqtt_run(conn, operation="publish", topic="demo/中文", payload="温度 26℃",
                   qos=0, retain=True)
    out = await mqtt_run(conn, operation="subscribe_once", topic="demo/#", qos=0,
                         timeout_ms=5000)
    assert out.body_text == "温度 26℃" and out.topic == "demo/中文"


async def test_bad_input_is_an_error_not_a_crash(broker) -> None:
    with pytest.raises(BrokerExecError):
        await mqtt_run({"id": "x", "host": ""}, operation="publish", topic="t")
    with pytest.raises(BrokerExecError):
        await mqtt_run(_conn(broker.port), operation="publish", topic="")
    with pytest.raises(BrokerExecError):
        await mqtt_run(_conn(broker.port), operation="nope", topic="t")
    with pytest.raises(BrokerExecError) as exc:
        await mqtt_run(_conn(broker.port), operation="publish", topic="t",
                       payload="zz", payload_encoding="hex")
    assert "不是合法的 hex" in str(exc.value)


async def test_username_password_are_used(auth_broker) -> None:
    """要口令的 broker：口令对了能发；错了/没给都是 Not authorized（不是「超时」）。"""
    conn = _conn(auth_broker.port, username="tester", password="secret")
    out = await mqtt_run(conn, operation="publish", topic="auth/ok", payload="1",
                         qos=1, retain=True)
    assert out.body_text == ""

    with pytest.raises(BrokerExecError) as exc:
        await mqtt_run(_conn(auth_broker.port, username="tester", password="wrong"),
                       operation="publish", topic="auth/bad", payload="1", qos=1)
    assert "Not authorized" in str(exc.value)

    with pytest.raises(BrokerExecError) as exc:
        await mqtt_run(_conn(auth_broker.port), operation="publish",
                       topic="auth/anon", payload="1", qos=1)
    assert "Not authorized" in str(exc.value)


async def test_tls_against_plain_broker_fails_loudly(broker) -> None:
    """配了 tls 连明文端口 = 配错，必须报错；静默降级成明文会让「以为在加密」跑很久。"""
    with pytest.raises(BrokerExecError):
        await mqtt_run(_conn(broker.port, tls=True), operation="publish",
                       topic="t", payload="x", timeout_ms=1500)
