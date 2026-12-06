"""Dubbo 协议全链（D406）：写侧校验 → 环境连接（加密/脱敏/解密）→ 场景步骤 → 接口链路。

分两层（与计划 §4.3 的测试策略一致）：

- 写侧 / 环境段 / 图校验 / 错误分支：**不联网也不需要 Java**，任何机器都跑；
- 真往返（场景步骤、调试接口）：需要 `spike/dubbo-spike` 的 provider，缺 Java 显式 skip
  （`tests/dubbo_targets.py` 里写清了怎么补）。
"""
from __future__ import annotations

import pytest
from fakeredis import FakeAsyncRedis

from app.core.eventbus import EventBus
from app.modules.env import advanced_config as adv
from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import dispatch, make_runner
from app.modules.scenario.graph import KINDS, validate
from tests.dubbo_targets import (
    GROUP,
    INTERFACE,
    VERSION,
    dubbo_conn,
    dubbo_options,
    start_provider_or_skip,
)

BASE = "/api/v1"


def codes(issues) -> list[str]:
    return sorted(i["code"] for i in issues)


def wrap(*nodes) -> dict:
    return {"version": 1, "nodes": list(nodes)}


def node(**cfg) -> dict:
    base = {"key": "d1", "kind": "dubbo_request", "name": "调 Dubbo",
            "config": {"registry": "dubbo://127.0.0.1:20880", "interface": INTERFACE,
                       "method": "sayHello", "parameter_types": ["java.lang.String"],
                       "args": ["world"]},
            "children": []}
    base["config"].update(cfg)
    return base


@pytest.fixture(scope="module")
def provider():
    p = start_provider_or_skip()
    try:
        yield p
    finally:
        p.stop()


# —— 环境段 ——————————————————————————————————————————————


def test_env_dubbo_token_is_sealed_masked_and_resolved() -> None:
    cfg = {"dubbo": {"connections": [{"id": "d1", "host": "10.0.0.9", "port": 20880,
                                      "group": "spike", "version": "1.0.0",
                                      "token": "s3cr3t"}]}}
    sealed = adv.seal_config(cfg, None)
    row = sealed["dubbo"]["connections"][0]
    assert "token" not in row and row["token_enc"]
    masked = adv.sanitize_config(sealed)["dubbo"]["connections"][0]
    assert masked["token_set"] is True and "token_enc" not in masked
    resolved = adv.resolve_dubbo(sealed["dubbo"])["connections"][0]
    assert resolved["token"] == "s3cr3t"
    assert resolved["group"] == "spike" and resolved["port"] == 20880


def test_env_dubbo_keeps_old_token_when_omitted_and_clears_on_empty() -> None:
    """留空 = 保留旧密文；显式空串 = 清除（与 databases.password 同一套三态）。"""
    first = adv.seal_config({"dubbo": {"connections": [
        {"id": "d1", "host": "h", "token": "t0k"}]}}, None)
    kept = adv.seal_config({"dubbo": {"connections": [
        {"id": "d1", "host": "h"}]}}, first)
    assert kept["dubbo"]["connections"][0]["token_enc"] == first["dubbo"]["connections"][0]["token_enc"]
    cleared = adv.seal_config({"dubbo": {"connections": [
        {"id": "d1", "host": "h", "token": ""}]}}, first)
    assert "token_enc" not in cleared["dubbo"]["connections"][0]
    assert adv.resolve_dubbo(cleared["dubbo"])["connections"][0].get("token") is None


def test_env_dubbo_validation_rejects_bad_shapes() -> None:
    def bad(cfg: dict) -> str:
        with pytest.raises(Exception) as exc:      # ApiError(422)
            adv.validate_config({"dubbo": cfg})
        return str(exc.value)

    assert "id 不能为空" in bad({"connections": [{"host": "h"}]})
    assert "host 不能为空" in bad({"connections": [{"id": "d1"}]})
    assert "不支持的字段" in bad({"connections": [{"id": "d1", "host": "h", "vhost": "/"}]})
    assert "token 必须是字符串" in bad({"connections": [{"id": "d1", "host": "h", "token": 1}]})
    assert "group 必须是字符串" in bad({"connections": [{"id": "d1", "host": "h", "group": 1}]})
    assert "port 必须在" in bad({"connections": [{"id": "d1", "host": "h", "port": 70000}]})
    assert ".id 重复" in bad({"connections": [{"id": "d1", "host": "h"},
                                              {"id": "d1", "host": "h2"}]})


def test_env_dubbo_default_port_filled_on_resolve() -> None:
    out = adv.resolve_dubbo({"connections": [{"id": "d1", "host": "h"}]})
    assert out["connections"][0]["port"] == 20880


# —— 图校验 ——————————————————————————————————————————————


def test_kind_is_registered() -> None:
    assert "dubbo_request" in KINDS


def test_graph_requires_registry_interface_and_method() -> None:
    n = {"key": "d1", "kind": "dubbo_request", "config": {}}
    assert codes(validate(wrap(n))) == ["missing_config"] * 3


def test_graph_rejects_registry_center_descriptor_and_mismatched_args() -> None:
    zk = validate(wrap(node(registry="zookeeper://h:2181")))
    assert codes(zk) == ["bad_node"] and "只支持直连" in zk[0]["message"]

    desc = validate(wrap(node(parameter_types=["Ljava/lang/String;"])))
    assert codes(desc) == ["bad_node"] and "JVM 描述符" in desc[0]["message"]

    count = validate(wrap(node(parameter_types=["int", "int"], args=[1])))
    assert codes(count) == ["bad_node"] and "一一对应" in count[0]["message"]

    bad_types = validate(wrap(node(parameter_types="java.lang.String")))
    assert codes(bad_types) == ["bad_node"]

    bad_att = validate(wrap(node(attachments={"n": 1})))
    assert codes(bad_att) == ["bad_node"]

    bad_ser = validate(wrap(node(serialization="fastjson")))
    assert codes(bad_ser) == ["bad_node"] and "serialization" in bad_ser[0]["message"]


def test_graph_accepts_a_complete_dubbo_node() -> None:
    full = node(service_version="1.0.0", group="spike", timeout_ms=8000,
                attachments={"tenant": "t1"},
                assertions=[{"type": "body_contains", "expected": "hello"}])
    assert validate(wrap(full)) == []


def test_graph_does_not_require_children_of_leaf() -> None:
    n = node()
    n["children"] = [{"key": "d1.1", "kind": "sleep", "config": {"ms": 1}}]
    assert codes(validate(wrap(n))) == ["children_not_allowed"]


# —— 场景步骤（不联网的错误分支） ——————————————————————————


def _ctx(session, user, dubbo_opts=None) -> ExecutionContext:
    return ExecutionContext(
        session, EventBus(FakeAsyncRedis(decode_responses=True)), "run-d406", "p-d406",
        {}, {}, 10000,
        actor={"user_id": user.id, "user_name": user.name,
               "is_system_admin": user.is_system_admin,
               "perms": {"api:case:read", "api:def:read"}, "entry": "web"},
        databases=[], tcp={}, ws={}, ssh={}, mqtt={}, amqp={}, dubbo=dubbo_opts or {})


async def test_scenario_step_without_registry_is_error(session, make_user) -> None:
    u, _h = await make_user("d406step1")
    ctx = _ctx(session, u)
    out = await dispatch({"key": "d1", "kind": "dubbo_request", "name": "没地址",
                          "config": {"interface": INTERFACE, "method": "sayHello"},
                          "children": []},
                         ctx, run_children=make_runner(ctx))
    assert out.status == "error" and "缺少 registry" in out.message


async def test_scenario_step_with_unknown_connection_is_error(session, make_user) -> None:
    u, _h = await make_user("d406step2")
    ctx = _ctx(session, u, {"connections": []})
    out = await dispatch({"key": "d1", "kind": "dubbo_request", "name": "连接不存在",
                          "config": {"registry": "nope", "interface": INTERFACE,
                                     "method": "sayHello"}, "children": []},
                         ctx, run_children=make_runner(ctx))
    assert out.status == "error" and "环境未配置 Dubbo 连接" in out.message


# —— 场景步骤（真 provider） ——————————————————————————————


async def test_scenario_dubbo_step_passes(session, make_user, provider) -> None:
    u, _h = await make_user("d406step3")
    ctx = _ctx(session, u, dubbo_options(provider.port))
    out = await dispatch(node(registry="itest",
                              assertions=[{"type": "body_contains", "expected": "hello world"}]),
                         ctx, run_children=make_runner(ctx))
    assert out.status == "pass", out.message
    assert out.detail["response"]["body"] == "hello world"
    assert out.detail["response"]["headers"]["x-dubbo-interface"] == INTERFACE


async def test_scenario_dubbo_step_exception_still_passes_when_asserted(
        session, make_user, provider) -> None:
    """业务异常是响应：断言写在 body 上就应当能 pass，不该被当成步骤 error。"""
    u, _h = await make_user("d406step4")
    ctx = _ctx(session, u, dubbo_options(provider.port))
    out = await dispatch(node(registry="itest", method="boom", args=["x"],
                              assertions=[{"type": "body_contains",
                                           "expected": "IllegalStateException"}]),
                         ctx, run_children=make_runner(ctx))
    assert out.status == "pass", out.message


# —— 接口链路 ——————————————————————————————————————————————


async def test_create_dubbo_definition_and_identity(client, make_user) -> None:
    _u, h = await make_user("d406api")
    pid = (await client.post(BASE + "/projects", json={"name": "d406_api"},
                             headers=h)).json()["id"]
    r = await client.post(BASE + "/api-definitions", json={
        "project_id": pid, "name": "打招呼", "protocol": "dubbo",
        "method": "IGNORED", "path": "/ignored",
        "request": {"registry": "dubbo://127.0.0.1:20880", "interface": INTERFACE,
                    "method": "sayHello", "parameter_types": ["java.lang.String"],
                    "args": ["world"]}},
        headers=h)
    assert r.status_code == 201, r.text
    body = r.json()
    assert body["protocol"] == "dubbo"
    assert body["method"] == "DUBBO"
    assert body["path"] == INTERFACE + "#sayHello"
    assert body["status"] == "complete"

    r_bad = await client.post(BASE + "/api-definitions", json={
        "project_id": pid, "name": "注册中心", "protocol": "dubbo",
        "request": {"registry": "zookeeper://h:2181", "interface": INTERFACE,
                    "method": "sayHello"}}, headers=h)
    assert r_bad.status_code == 422

    r_cred = await client.post(BASE + "/api-definitions", json={
        "project_id": pid, "name": "带凭据", "protocol": "dubbo",
        "request": {"registry": "d1", "interface": INTERFACE, "method": "sayHello",
                    "token": "t"}}, headers=h)
    assert r_cred.status_code == 422


async def test_dubbo_debug_with_env_connection(client, make_user, provider) -> None:
    """端到端：环境里配直连（token 加密落库）→ 调试真的调一次。"""
    _u, h = await make_user("d406dbg")
    pid = (await client.post(BASE + "/projects", json={"name": "d406_dbg"},
                             headers=h)).json()["id"]
    cfg = {"dubbo": {"connections": [dict(dubbo_conn(provider.port), name="本机 provider",
                                          token="")]}}
    r_env = await client.post(BASE + "/envs", headers=h,
                              json={"project_id": pid, "name": "Dubbo 环境", "config": cfg})
    assert r_env.status_code in (200, 201), r_env.text
    env_id = r_env.json()["id"]
    listed = (await client.get(BASE + "/envs", params={"project_id": pid}, headers=h)).json()
    row = next(e for e in listed["items"] if e["id"] == env_id)
    conn = row["config"]["dubbo"]["connections"][0]
    assert "token_enc" not in conn and "token" not in conn
    assert conn["group"] == GROUP and conn["version"] == VERSION

    r = await client.post(BASE + "/api-debug", json={
        "project_id": pid, "protocol": "dubbo", "env_id": env_id,
        "request": {"registry": "itest", "interface": INTERFACE, "method": "sayHello",
                    "parameter_types": ["java.lang.String"], "args": ["debug"],
                    "assertions": [{"type": "body_contains", "expected": "hello debug"}]}},
        headers=h)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["ok"] is True and body["passed"] is True
    assert body["body_text"] == "hello debug"
    assert body["headers"]["x-dubbo-address"] == "127.0.0.1:" + str(provider.port)
    assert body["run_id"]
