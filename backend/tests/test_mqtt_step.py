"""MQTT 协议全链（D404）：写侧校验 → 环境连接（加密/解密）→ 执行核 → 场景步骤 → 接口链路。

靶子是 tests/broker_targets.py 里的进程内 amqtt（真 broker）。这里多钉三件事：
- 凭据只存在环境段：请求 JSON 与 `sent_request` 快照里**不许出现**口令；
- 零消息必须是 error，且文案指向「等待超时」而不是「连不上」；
- 场景 mqtt_request 与接口调试走同一个执行核（`run_protocol("mqtt", …)`）。
"""
from __future__ import annotations

import pytest
from fakeredis import FakeAsyncRedis
from pydantic import ValidationError

from app.core.eventbus import EventBus
from app.modules.api_test.protocol_schemas import (
    MqttRequest,
    normalize_overlay,
    normalize_request,
)
from app.modules.env import advanced_config as adv
from app.modules.execution.protocols import run_protocol
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import dispatch, make_runner
from app.shared.protocol_specs import derive_identity, require_enabled
from tests.broker_targets import MqttBrokerThread, event_loop_policy  # noqa: F401

BASE = "/api/v1"


@pytest.fixture
def broker():
    b = MqttBrokerThread().start()
    try:
        yield b
    finally:
        b.stop()


def _conn(port: int) -> dict:
    """执行侧形状（env_resolve 的产物）：口令已解密。"""
    return {"id": "itest", "name": "本机 broker", "host": "127.0.0.1", "port": port,
            "username": "", "password": ""}


def _mqtt_options(port: int) -> dict:
    return {"connections": [_conn(port)]}


# —— 写侧模型 ——————————————————————————————————————————————


def test_mqtt_request_requires_connection_and_topic() -> None:
    with pytest.raises(ValidationError) as exc:
        MqttRequest.model_validate({"operation": "publish", "topic": "a"})
    assert "connection" in str(exc.value)
    with pytest.raises(ValidationError) as exc:
        MqttRequest.model_validate({"connection": "c1", "operation": "publish"})
    assert "topic" in str(exc.value)


def test_mqtt_request_rejects_credentials_and_unknown_keys() -> None:
    """凭据留在环境段：写进请求当场 422（请求会被复制到用例/导出/报告）。"""
    with pytest.raises(ValidationError):
        MqttRequest.model_validate({"connection": "c1", "operation": "publish", "topic": "a",
                                    "password": "p"})
    with pytest.raises(ValidationError):
        MqttRequest.model_validate({"connection": "c1", "operation": "publish", "topic": "a",
                                    "host": "broker"})


def test_publish_topic_cannot_have_wildcards() -> None:
    with pytest.raises(ValidationError) as exc:
        MqttRequest.model_validate({"connection": "c1", "operation": "publish", "topic": "a/#"})
    assert "通配符" in str(exc.value)
    # 订阅允许通配符
    ok = MqttRequest.model_validate({"connection": "c1", "operation": "subscribe_once",
                                     "topic": "a/#"})
    assert ok.topic == "a/#"


def test_qos_and_payload_encoding_bounds() -> None:
    with pytest.raises(ValidationError):
        MqttRequest.model_validate({"connection": "c1", "operation": "publish",
                                    "topic": "a", "qos": 3})
    with pytest.raises(ValidationError):
        MqttRequest.model_validate({"connection": "c1", "operation": "publish",
                                    "topic": "a", "payload_encoding": "utf-16"})
    # 非法 hex 当场拒；但带 ${变量} 的载荷要放行（渲染后才知道内容）
    with pytest.raises(ValidationError) as exc:
        MqttRequest.model_validate({"connection": "c1", "operation": "publish", "topic": "a",
                                    "payload": "zz", "payload_encoding": "hex"})
    assert "不是合法的 hex" in str(exc.value)
    templated = MqttRequest.model_validate({"connection": "c1", "operation": "publish",
                                            "topic": "a", "payload": "${hex_body}",
                                            "payload_encoding": "hex"})
    assert templated.payload == "${hex_body}"


def test_normalize_request_and_overlay() -> None:
    req = normalize_request("mqtt", {"connection": "c1", "operation": "publish", "topic": "a"})
    assert req is not None and req["qos"] == 0 and req["wait"] == {"timeout_ms": 5000}
    assert normalize_overlay("mqtt", {}) is None
    assert normalize_overlay("mqtt", {"wait": {"timeout_ms": 100}}) == {"wait": {"timeout_ms": 100}}
    with pytest.raises(ValidationError):
        normalize_overlay("mqtt", {"topic2": "x"})


def test_identity_and_enabled() -> None:
    assert derive_identity("mqtt", {"connection": "m1", "topic": "sensors/temp"}) == (
        "MQTT", "m1 sensors/temp")
    from app.shared.protocol_specs import ProtocolSpecError

    with pytest.raises(ProtocolSpecError):
        derive_identity("mqtt", {"topic": "no-connection"})
    require_enabled("mqtt")          # 不抛 = 已上线


# —— 环境段：加密 / 脱敏 / 解密 ——————————————————————————————


def test_env_mqtt_secrets_are_sealed_and_masked() -> None:
    cfg = {"mqtt": {"connections": [dict(_conn(1883), username="tester", password="p@ss")]}}
    sealed = adv.seal_config(cfg, None)
    row = sealed["mqtt"]["connections"][0]
    assert "password" not in row and row["password_enc"]
    masked = adv.sanitize_config(sealed)["mqtt"]["connections"][0]
    assert masked["password_set"] is True and "password_enc" not in masked
    assert adv.resolve_mqtt(sealed["mqtt"])["connections"][0]["password"] == "p@ss"


def test_env_mqtt_keeps_old_ciphertext_when_field_omitted() -> None:
    first = adv.seal_config({"mqtt": {"connections": [dict(_conn(1883), password="p@ss")]}}, None)
    second = adv.seal_config(
        {"mqtt": {"connections": [{"id": "itest", "host": "127.0.0.1", "port": 1883}]}}, first)
    row = second["mqtt"]["connections"][0]
    assert row["password_enc"] == first["mqtt"]["connections"][0]["password_enc"]
    assert adv.resolve_mqtt(second["mqtt"])["connections"][0]["password"] == "p@ss"


def test_env_mqtt_validation_rejects_bad_shapes() -> None:
    def bad(cfg: dict) -> str:
        with pytest.raises(Exception) as exc:      # ApiError(422)
            adv.validate_config({"mqtt": cfg})
        return str(exc.value)

    assert "id 不能为空" in bad({"connections": [{"host": "h"}]})
    assert "host 不能为空" in bad({"connections": [{"id": "a"}]})
    assert "id 重复" in bad({"connections": [{"id": "a", "host": "h"},
                                            {"id": "a", "host": "h2"}]})
    assert "port 必须在 1..65535" in bad({"connections": [{"id": "a", "host": "h",
                                                           "port": 70000}]})
    assert "必须是布尔值" in bad({"connections": [{"id": "a", "host": "h", "tls": "yes"}]})
    assert "不支持的字段" in bad({"connections": [{"id": "a", "host": "h", "vhost": "/"}]})


# —— 执行核 ——————————————————————————————————————————————


async def test_run_protocol_publish_then_subscribe(broker) -> None:
    opts = _mqtt_options(broker.port)
    pub = await run_protocol("mqtt", {"connection": "itest", "operation": "publish",
                                      "topic": "it/round", "payload": "hello",
                                      "qos": 1, "retain": True}, mqtt_options=opts)
    assert pub.ok, pub.error
    assert pub.status == 200 and pub.body_text == ""
    assert pub.headers["x-mqtt-operation"] == "publish"
    assert pub.headers["x-mqtt-qos"] == "1" and pub.headers["x-mqtt-retain"] == "true"

    sub = await run_protocol("mqtt", {
        "connection": "itest", "operation": "subscribe_once", "topic": "it/round", "qos": 1,
        "assertions": [{"type": "status_code", "expected": 200},
                       {"type": "body_contains", "expected": "hello"}]}, mqtt_options=opts)
    assert sub.ok, sub.error
    assert sub.passed(), sub.assertions
    assert sub.body_text == "hello"
    assert sub.headers["x-mqtt-topic"] == "it/round"
    # 凭据不在快照里（这份 JSON 会进报告与导出）
    assert "password" not in (sub.sent_request or {})


async def test_zero_message_is_error_with_wait_wording(broker) -> None:
    out = await run_protocol("mqtt", {"connection": "itest", "operation": "subscribe_once",
                                      "topic": "it/silence", "wait": {"timeout_ms": 300}},
                             mqtt_options=_mqtt_options(broker.port))
    assert out.ok is False
    assert "等待 300 ms 未收到" in (out.error or "")


async def test_missing_connection_points_at_env(broker) -> None:
    out = await run_protocol("mqtt", {"connection": "nope", "operation": "publish",
                                      "topic": "t", "payload": "x"},
                             mqtt_options=_mqtt_options(broker.port))
    assert out.ok is False and "环境未配置 MQTT 连接" in (out.error or "")


async def test_variables_render_into_topic_and_payload(broker) -> None:
    opts = _mqtt_options(broker.port)
    await run_protocol("mqtt", {"connection": "itest", "operation": "publish",
                                "topic": "it/${room}", "payload": "温度 ${t}",
                                "retain": True}, variables={"room": "lab", "t": "26"},
                       mqtt_options=opts)
    out = await run_protocol("mqtt", {"connection": "itest", "operation": "subscribe_once",
                                      "topic": "it/lab", "wait": {"timeout_ms": 3000}},
                             mqtt_options=opts)
    assert out.ok, out.error
    assert out.body_text == "温度 26"


# —— 场景步骤 ——————————————————————————————————————————————


def _ctx(session, user, mqtt_options=None) -> ExecutionContext:
    return ExecutionContext(
        session, EventBus(FakeAsyncRedis(decode_responses=True)), "run-d404", "p-d404",
        {}, {}, 10000,
        actor={"user_id": user.id, "user_name": user.name, "is_system_admin": user.is_system_admin,
               "perms": {"api:case:read", "api:def:read"}, "entry": "web"},
        databases=[], tcp={}, ws={}, ssh={}, mqtt=mqtt_options or {})


async def test_scenario_mqtt_step_passes(session, make_user, broker) -> None:
    u, _h = await make_user("d404mqtt")
    ctx = _ctx(session, u, _mqtt_options(broker.port))
    await run_protocol("mqtt", {"connection": "itest", "operation": "publish",
                                "topic": "sc/msg", "payload": "step-ok", "retain": True},
                       mqtt_options=_mqtt_options(broker.port))
    node = {"key": "m1", "kind": "mqtt_request", "name": "收一条",
            "config": {"connection": "itest", "operation": "subscribe_once",
                       "topic": "sc/msg", "wait": {"timeout_ms": 3000},
                       "assertions": [{"type": "body_contains", "expected": "step-ok"}]},
            "children": []}
    out = await dispatch(node, ctx, run_children=make_runner(ctx))
    assert out.status == "pass", out.message
    assert out.detail["response"]["body"] == "step-ok"
    assert out.detail["assertions"][0]["passed"] is True


async def test_scenario_mqtt_step_missing_connection_is_error(session, make_user) -> None:
    u, _h = await make_user("d404mqtt2")
    ctx = _ctx(session, u)
    out = await dispatch({"key": "m1", "kind": "mqtt_request", "name": "没连接",
                          "config": {"operation": "publish", "topic": "t"},
                          "children": []}, ctx, run_children=make_runner(ctx))
    assert out.status == "error" and "缺少连接" in out.message


async def test_scenario_mqtt_step_timeout_is_error_not_pass(session, make_user,
                                                            broker) -> None:
    u, _h = await make_user("d404mqtt3")
    ctx = _ctx(session, u, _mqtt_options(broker.port))
    out = await dispatch({"key": "m1", "kind": "mqtt_request", "name": "收不到",
                          "config": {"connection": "itest", "operation": "subscribe_once",
                                     "topic": "sc/never", "wait": {"timeout_ms": 200}},
                          "children": []}, ctx, run_children=make_runner(ctx))
    assert out.status == "error" and "等待 200 ms 未收到" in out.message


async def test_scenario_mqtt_step_missing_variable_is_error(session, make_user) -> None:
    u, _h = await make_user("d404mqtt4")
    ctx = _ctx(session, u, {"connections": []})
    out = await dispatch({"key": "m1", "kind": "mqtt_request", "name": "变量缺失",
                          "config": {"connection": "itest", "operation": "publish",
                                     "topic": "t/${nope}"},
                          "children": []}, ctx, run_children=make_runner(ctx))
    assert out.status == "error" and "缺少变量" in out.message


# —— 接口链路（写入口 + 投影 + 调试） ——————————————————————————


async def test_create_mqtt_definition_and_identity(client, make_user) -> None:
    _u, h = await make_user("d404api")
    pid = (await client.post(BASE + "/projects", json={"name": "d404_api"}, headers=h)).json()["id"]
    r = await client.post(BASE + "/api-definitions", json={
        "project_id": pid, "name": "订阅温度", "protocol": "mqtt",
        "method": "IGNORED", "path": "/ignored",
        "request": {"connection": "prod-broker", "operation": "subscribe_once",
                    "topic": "sensors/+/temp"}}, headers=h)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["protocol"] == "mqtt"
    assert body["method"] == "MQTT"
    assert body["path"] == "prod-broker sensors/+/temp"
    assert body["status"] == "complete"

    r_bad = await client.post(BASE + "/api-definitions", json={
        "project_id": pid, "name": "带口令", "protocol": "mqtt",
        "request": {"connection": "c1", "operation": "publish", "topic": "a",
                    "password": "p"}}, headers=h)
    assert r_bad.status_code == 422


async def test_mqtt_debug_with_env_connection(client, make_user, broker) -> None:
    """端到端：环境里配 broker（口令加密落库）→ 调试真的收发一条。"""
    _u, h = await make_user("d404dbg")
    pid = (await client.post(BASE + "/projects", json={"name": "d404_dbg"}, headers=h)).json()["id"]
    cfg = {"mqtt": {"connections": [dict(_conn(broker.port), username="tester",
                                        password="secret")]}}
    r_env = await client.post(BASE + "/envs", headers=h,
                              json={"project_id": pid, "name": "MQTT 环境", "config": cfg})
    assert r_env.status_code in (200, 201), r_env.text
    env_id = r_env.json()["id"]
    listed = (await client.get(BASE + "/envs", params={"project_id": pid}, headers=h)).json()
    row = next(e for e in listed["items"] if e["id"] == env_id)
    conn = row["config"]["mqtt"]["connections"][0]
    assert "password_enc" not in conn and "password" not in conn
    assert conn["password_set"] is True

    # 先留一条 retained 消息，再订阅——避免「先发后订」的时序依赖
    pre = await client.post(BASE + "/api-debug", json={
        "project_id": pid, "protocol": "mqtt", "env_id": env_id,
        "request": {"connection": "itest", "operation": "publish",
                    "topic": "dbg/msg", "payload": "debug-ok", "retain": True}},
        headers=h)
    assert pre.status_code == 200, pre.text
    assert pre.json()["ok"] is True

    r = await client.post(BASE + "/api-debug", json={
        "project_id": pid, "protocol": "mqtt", "env_id": env_id,
        "request": {"connection": "itest", "operation": "subscribe_once", "topic": "dbg/msg",
                    "wait": {"timeout_ms": 3000},
                    "assertions": [{"type": "body_contains", "expected": "debug-ok"}]}},
        headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True and body["passed"] is True
    assert body["body_text"] == "debug-ok"
    assert body["run_id"]
