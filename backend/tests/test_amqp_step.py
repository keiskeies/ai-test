"""AMQP 协议全链（D405）：写侧校验 → 环境连接（加密/解密）→ 执行核 → 场景步骤 → 接口链路。

需要真实 RabbitMQ（见 test_amqp_exec.py / broker_targets.py 的起法：Docker 端口映射要建
自定义账号并设 `TESTPILOT_AMQP_URL`）；没有 broker 时整组显式 skip。
"""
from __future__ import annotations

import uuid

import pytest
import pytest_asyncio
from fakeredis import FakeAsyncRedis
from pydantic import ValidationError

from app.core.eventbus import EventBus
from app.modules.api_test.protocol_schemas import (
    AmqpRequest,
    normalize_overlay,
    normalize_request,
)
from app.modules.env import advanced_config as adv
from app.modules.execution.protocols import run_protocol
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import dispatch, make_runner
from app.shared.protocol_specs import derive_identity, require_enabled
from tests.broker_targets import amqp_conn, amqp_url_or_skip

BASE = "/api/v1"


def _name(prefix: str) -> str:
    return prefix + "." + uuid.uuid4().hex[:10]


def _declare(queue: str, **over) -> dict:
    row = {"enabled": True, "exchange_type": "direct", "exchange_durable": False,
           "queue_durable": False, "bind": True}
    row.update(over)
    return row


def _amqp_options(url: str) -> dict:
    return {"connections": [amqp_conn(url)]}


@pytest_asyncio.fixture
async def amqp_env():
    """一个可用的 broker 连接（执行侧形状）+ 一个唯一队列名。"""
    url = amqp_url_or_skip()
    return {"url": url, "conn": amqp_conn(url), "queue": _name("it.chain")}


# —— 写侧模型 ——————————————————————————————————————————————


def test_amqp_request_requires_connection_and_operation() -> None:
    with pytest.raises(ValidationError) as exc:
        AmqpRequest.model_validate({"operation": "publish", "routing_key": "q"})
    assert "connection" in str(exc.value)
    with pytest.raises(ValidationError) as exc:
        AmqpRequest.model_validate({"connection": "c1", "operation": "publish"})
    assert "routing_key" in str(exc.value)


def test_amqp_get_requires_queue_and_publish_rules() -> None:
    with pytest.raises(ValidationError) as exc:
        AmqpRequest.model_validate({"connection": "c1", "operation": "get"})
    assert "queue" in str(exc.value)
    # fanout 交换机下 routing_key 无意义，允许留空
    ok = AmqpRequest.model_validate({
        "connection": "c1", "operation": "publish", "exchange": "ex",
        "declare": {"enabled": True, "exchange_type": "fanout"}})
    assert ok.routing_key == ""
    # 没声明 fanout 就必须给 routing_key
    with pytest.raises(ValidationError):
        AmqpRequest.model_validate({"connection": "c1", "operation": "publish",
                                    "exchange": "ex"})


def test_amqp_request_rejects_credentials_and_unknown_keys() -> None:
    with pytest.raises(ValidationError):
        AmqpRequest.model_validate({"connection": "c1", "operation": "get", "queue": "q",
                                    "password": "p"})
    with pytest.raises(ValidationError):
        AmqpRequest.model_validate({"connection": "c1", "operation": "get", "queue": "q",
                                    "declare": {"enabled": True, "type": "topic"}})
    with pytest.raises(ValidationError):
        AmqpRequest.model_validate({"connection": "c1", "operation": "get", "queue": "q",
                                    "properties": {"headers": {"n": 1}}})


def test_normalize_request_and_overlay() -> None:
    req = normalize_request("amqp", {"connection": "c1", "operation": "get", "queue": "q"})
    assert req is not None and req["declare"]["enabled"] is False
    assert req["properties"]["content_type"] == "text/plain"
    assert normalize_overlay("amqp", {}) is None
    assert normalize_overlay("amqp", {"queue": "q2"}) == {"queue": "q2"}
    with pytest.raises(ValidationError):
        normalize_overlay("amqp", {"topic": "x"})


def test_identity_and_enabled() -> None:
    assert derive_identity("amqp", {"connection": "a1", "queue": "orders"}) == (
        "AMQP", "a1 orders")
    assert derive_identity("amqp", {"connection": "a1", "exchange": "ex",
                                    "routing_key": "k"}) == ("AMQP", "a1 ex/k")
    require_enabled("amqp")


# —— 环境段 ——————————————————————————————————————————————


def test_env_amqp_secrets_are_sealed_and_masked() -> None:
    cfg = {"amqp": {"connections": [{"id": "a1", "host": "rabbit", "port": 5672,
                                     "vhost": "/", "username": "guest", "password": "p@ss"}]}}
    sealed = adv.seal_config(cfg, None)
    row = sealed["amqp"]["connections"][0]
    assert "password" not in row and row["password_enc"]
    masked = adv.sanitize_config(sealed)["amqp"]["connections"][0]
    assert masked["password_set"] is True and "password_enc" not in masked
    resolved = adv.resolve_amqp(sealed["amqp"])["connections"][0]
    assert resolved["password"] == "p@ss" and resolved["vhost"] == "/"


def test_env_amqp_validation_rejects_bad_shapes() -> None:
    def bad(cfg: dict) -> str:
        with pytest.raises(Exception) as exc:      # ApiError(422)
            adv.validate_config({"amqp": cfg})
        return str(exc.value)

    assert "id 不能为空" in bad({"connections": [{"host": "h"}]})
    assert "host 不能为空" in bad({"connections": [{"id": "a"}]})
    assert "vhost 必须是字符串" in bad({"connections": [{"id": "a", "host": "h", "vhost": 1}]})
    assert "不支持的字段" in bad({"connections": [{"id": "a", "host": "h", "client_id": "x"}]})


# —— 执行核 ——————————————————————————————————————————————


async def test_run_protocol_publish_then_get(amqp_env) -> None:
    opts = _amqp_options(amqp_env["url"])
    queue = amqp_env["queue"]
    declare = _declare(queue)
    pub = await run_protocol("amqp", {"connection": "itest", "operation": "publish",
                                      "queue": queue, "routing_key": queue,
                                      "declare": declare, "payload": "hello"},
                             amqp_options=opts)
    assert pub.ok, pub.error
    assert pub.status == 200 and pub.body_text == ""
    assert pub.headers["x-amqp-operation"] == "publish"

    got = await run_protocol("amqp", {
        "connection": "itest", "operation": "get", "queue": queue, "declare": declare,
        "assertions": [{"type": "status_code", "expected": 200},
                       {"type": "body_contains", "expected": "hello"}]}, amqp_options=opts)
    assert got.ok, got.error
    assert got.passed(), got.assertions
    assert got.body_text == "hello"
    assert got.headers["x-amqp-message-count"] == "1"
    assert "password" not in (got.sent_request or {})


async def test_zero_message_is_error_with_wait_wording(amqp_env) -> None:
    queue = amqp_env["queue"]
    out = await run_protocol("amqp", {"connection": "itest", "operation": "get",
                                      "queue": queue, "declare": _declare(queue),
                                      "wait": {"timeout_ms": 300}},
                             amqp_options=_amqp_options(amqp_env["url"]))
    assert out.ok is False
    assert "等待 300 ms 未从队列" in (out.error or "")


async def test_missing_connection_points_at_env(amqp_env) -> None:
    out = await run_protocol("amqp", {"connection": "nope", "operation": "publish",
                                      "routing_key": "q", "payload": "x"},
                             amqp_options=_amqp_options(amqp_env["url"]))
    assert out.ok is False and "环境未配置 AMQP 连接" in (out.error or "")


async def test_variables_render_into_payload_and_routing_key(amqp_env) -> None:
    opts = _amqp_options(amqp_env["url"])
    queue = amqp_env["queue"]
    declare = _declare(queue)
    await run_protocol("amqp", {"connection": "itest", "operation": "publish",
                                "queue": queue, "routing_key": "${q}",
                                "declare": declare, "payload": "温度 ${t}"},
                       variables={"q": queue, "t": "26"}, amqp_options=opts)
    got = await run_protocol("amqp", {"connection": "itest", "operation": "get",
                                      "queue": queue, "declare": declare},
                             amqp_options=opts)
    assert got.ok, got.error
    assert got.body_text == "温度 26"


# —— 场景步骤 ——————————————————————————————————————————————


def _ctx(session, user, amqp_options=None) -> ExecutionContext:
    return ExecutionContext(
        session, EventBus(FakeAsyncRedis(decode_responses=True)), "run-d405", "p-d405",
        {}, {}, 10000,
        actor={"user_id": user.id, "user_name": user.name, "is_system_admin": user.is_system_admin,
               "perms": {"api:case:read", "api:def:read"}, "entry": "web"},
        databases=[], tcp={}, ws={}, ssh={}, amqp=amqp_options or {})


async def test_scenario_amqp_step_passes(session, make_user, amqp_env) -> None:
    u, _h = await make_user("d405amqp")
    opts = _amqp_options(amqp_env["url"])
    ctx = _ctx(session, u, opts)
    queue = amqp_env["queue"]
    declare = _declare(queue)
    await run_protocol("amqp", {"connection": "itest", "operation": "publish",
                                "queue": queue, "routing_key": queue, "declare": declare,
                                "payload": "step-ok"}, amqp_options=opts)
    node = {"key": "a1", "kind": "amqp_request", "name": "取一条",
            "config": {"connection": "itest", "operation": "get", "queue": queue,
                       "declare": declare,
                       "assertions": [{"type": "body_contains", "expected": "step-ok"}]},
            "children": []}
    out = await dispatch(node, ctx, run_children=make_runner(ctx))
    assert out.status == "pass", out.message
    assert out.detail["response"]["body"] == "step-ok"


async def test_scenario_amqp_step_missing_connection_is_error(session, make_user) -> None:
    u, _h = await make_user("d405amqp2")
    ctx = _ctx(session, u)
    out = await dispatch({"key": "a1", "kind": "amqp_request", "name": "没连接",
                          "config": {"operation": "get", "queue": "q"}, "children": []},
                         ctx, run_children=make_runner(ctx))
    assert out.status == "error" and "缺少连接" in out.message


async def test_scenario_amqp_step_timeout_is_error(session, make_user, amqp_env) -> None:
    u, _h = await make_user("d405amqp3")
    ctx = _ctx(session, u, _amqp_options(amqp_env["url"]))
    queue = amqp_env["queue"]
    out = await dispatch({"key": "a1", "kind": "amqp_request", "name": "取不到",
                          "config": {"connection": "itest", "operation": "get",
                                     "queue": queue, "declare": _declare(queue),
                                     "wait": {"timeout_ms": 200}}, "children": []},
                         ctx, run_children=make_runner(ctx))
    assert out.status == "error" and "等待 200 ms 未从队列" in out.message


# —— 接口链路 ——————————————————————————————————————————————


async def test_create_amqp_definition_and_identity(client, make_user) -> None:
    _u, h = await make_user("d405api")
    pid = (await client.post(BASE + "/projects", json={"name": "d405_api"}, headers=h)).json()["id"]
    r = await client.post(BASE + "/api-definitions", json={
        "project_id": pid, "name": "取订单", "protocol": "amqp",
        "method": "IGNORED", "path": "/ignored",
        "request": {"connection": "mq-prod", "operation": "get", "queue": "orders"}},
        headers=h)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["protocol"] == "amqp"
    assert body["method"] == "AMQP"
    assert body["path"] == "mq-prod orders"
    assert body["status"] == "complete"

    r_bad = await client.post(BASE + "/api-definitions", json={
        "project_id": pid, "name": "带口令", "protocol": "amqp",
        "request": {"connection": "c1", "operation": "get", "queue": "q",
                    "password": "p"}}, headers=h)
    assert r_bad.status_code == 422


async def test_amqp_debug_with_env_connection(client, make_user, amqp_env) -> None:
    """端到端：环境里配 broker（口令加密落库）→ 调试真的收发一条。"""
    _u, h = await make_user("d405dbg")
    pid = (await client.post(BASE + "/projects", json={"name": "d405_dbg"}, headers=h)).json()["id"]
    queue = amqp_env["queue"]
    declare = _declare(queue)
    cfg = {"amqp": {"connections": [dict(amqp_env["conn"], name="本机 rabbit")]}}
    r_env = await client.post(BASE + "/envs", headers=h,
                              json={"project_id": pid, "name": "AMQP 环境", "config": cfg})
    assert r_env.status_code in (200, 201), r_env.text
    env_id = r_env.json()["id"]
    listed = (await client.get(BASE + "/envs", params={"project_id": pid}, headers=h)).json()
    row = next(e for e in listed["items"] if e["id"] == env_id)
    conn = row["config"]["amqp"]["connections"][0]
    assert "password_enc" not in conn and "password" not in conn
    assert conn["password_set"] is True

    pre = await client.post(BASE + "/api-debug", json={
        "project_id": pid, "protocol": "amqp", "env_id": env_id,
        "request": {"connection": "itest", "operation": "publish", "queue": queue,
                    "routing_key": queue, "declare": declare, "payload": "debug-ok"}},
        headers=h)
    assert pre.status_code == 200, pre.text
    assert pre.json()["ok"] is True

    r = await client.post(BASE + "/api-debug", json={
        "project_id": pid, "protocol": "amqp", "env_id": env_id,
        "request": {"connection": "itest", "operation": "get", "queue": queue,
                    "declare": declare,
                    "assertions": [{"type": "body_contains", "expected": "debug-ok"}]}},
        headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True and body["passed"] is True
    assert body["body_text"] == "debug-ok"
    assert body["run_id"]
