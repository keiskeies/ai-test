"""MQTT 一次性执行器（D404）：建连 → publish 或 subscribe_once → 断开。

口径：
- 一次调用只做一次操作，**不复用会话**——跨步骤的会话状态（未读消息、会话存在性）
  会互相污染，比「每次多一次握手」贵得多；
- `publish` 成功 = broker 回了 PUBACK（QoS 1/2）或已写出（QoS 0），此时 body 为空串；
- `subscribe_once` 收到第一条消息即返回，body = 消息载荷（utf-8 解不出回退 hex）；
  零消息 = error，不是「通过」——没有响应就没有可断言的东西；
- 订阅发生在等待之前，但**消息不会补发**：先发后订会丢，除 retained 消息。
  这一点写在字段提示里，不让用户以为是平台漏收。
"""
from __future__ import annotations

import time
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any

from app.shared.broker_common import (
    BrokerExecError,
    broker_target,
    connect_timeout_s,
    ssl_context,
    wait_first,
)
from app.shared.tcp_exec import decode_payload, encode_payload

MQTT_DEFAULT_PORT = 1883
MQTT_OPERATIONS = ("publish", "subscribe_once")
MQTT_DEFAULT_KEEPALIVE_S = 60


@dataclass(frozen=True)
class MqttOutcome:
    body_text: str
    payload_encoding: str
    payload_bytes: int
    topic: str
    qos: int
    retain: bool
    broker: str
    elapsed_ms: int


def _int_or(value: Any, default: int, *, low: int, high: int) -> int:
    if isinstance(value, int) and not isinstance(value, bool) and low <= value <= high:
        return value
    return default


async def mqtt_run(conn: Mapping[str, Any], *, operation: str, topic: str, qos: int = 0,
                   retain: bool = False, payload: str = "", payload_encoding: str = "utf-8",
                   timeout_ms: int = 5000) -> MqttOutcome:
    """执行一次 MQTT 操作。配置/网络/超时错误一律 BrokerExecError。"""
    try:
        import aiomqtt
    except ImportError as exc:  # pragma: no cover - 依赖缺失时才有
        raise BrokerExecError("未安装 aiomqtt：MQTT 执行需要 `pip install aiomqtt`") from exc

    host = str(conn.get("host") or "").strip()
    if not host:
        raise BrokerExecError("MQTT 连接缺少 host")
    if operation not in MQTT_OPERATIONS:
        raise BrokerExecError("不支持的 MQTT 操作：" + repr(operation))
    if not topic.strip():
        raise BrokerExecError("MQTT 缺少 topic")
    port = _int_or(conn.get("port"), MQTT_DEFAULT_PORT, low=1, high=65535)
    target = broker_target(conn, MQTT_DEFAULT_PORT)
    try:
        body = encode_payload(payload, payload_encoding)
    except ValueError as exc:  # TcpExecError 是 ValueError：折成同一族的错误
        raise BrokerExecError(str(exc)) from exc

    kwargs: dict[str, Any] = {
        "hostname": host,
        "port": port,
        "timeout": connect_timeout_s(timeout_ms),
        "keepalive": _int_or(conn.get("keepalive_s"), MQTT_DEFAULT_KEEPALIVE_S,
                             low=1, high=3600),
    }
    username = conn.get("username")
    if isinstance(username, str) and username:
        kwargs["username"] = username
        password = conn.get("password")
        kwargs["password"] = password if isinstance(password, str) else None
    client_id = conn.get("client_id")
    if isinstance(client_id, str) and client_id.strip():
        kwargs["identifier"] = client_id.strip()
    if conn.get("tls") is True:
        kwargs["tls_context"] = ssl_context(conn.get("tls_verify") is not False)

    started = time.monotonic()

    def _elapsed() -> int:
        return int((time.monotonic() - started) * 1000)

    try:
        async with aiomqtt.Client(**kwargs) as client:
            if operation == "publish":
                await client.publish(topic, body, qos=qos, retain=retain,
                                     timeout=connect_timeout_s(timeout_ms))
                return MqttOutcome("", "utf-8", 0, topic, qos, retain, target, _elapsed())
            await client.subscribe(topic, qos=qos)
            msg = await wait_first(client.messages, timeout_ms, "主题 " + topic + " 的消息")
    except aiomqtt.MqttError as exc:
        raise BrokerExecError(
            "MQTT 连接/收发失败（" + target + "）：" + str(exc)[:200]
        ) from exc

    raw = bytes(msg.payload)
    text, encoding = decode_payload(raw, "utf-8")
    return MqttOutcome(text, encoding, len(raw), str(msg.topic),
                       int(msg.qos or 0), bool(msg.retain), target, _elapsed())
