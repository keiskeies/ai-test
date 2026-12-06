"""D397 数据步骤（sql_request/tcp_request）：图协议、注册表、环境级门、导出导入往返。

三组口径：
① 保存期校验与 handler 同尺（必填 + 形状），畸形图必须是 issue 不是 500；
② HANDLERS 注册齐全（PENDING_KINDS 为空时任何白名单 kind 都真的有人执行）；
③ 环境级全局断言/提取作用在**每一次请求**上（http_direct 作为对照），
   且数据步骤随 graph JSON 原样导出/导入。
"""
from __future__ import annotations

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from httpx import ASGITransport

from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import HANDLERS, h_http_direct
from app.modules.scenario.graph import KINDS, validate

SQL_NODE = {"key": "q1", "kind": "sql_request", "name": "查订单",
            "config": {"data_source": "db_orders", "sql": "select 1"}}
TCP_NODE = {"key": "t1", "kind": "tcp_request", "name": "发指令",
            "config": {"host": "127.0.0.1", "port": 9000, "payload": "PING"}}


def wrap(*nodes):
    return {"version": 1, "nodes": list(nodes)}


def codes(issues):
    return [i["code"] for i in issues]


# —— 保存期校验（纯函数，无 DB） ——————————————————————————


def test_minimal_sql_and_tcp_graphs_are_valid() -> None:
    assert validate(wrap(dict(SQL_NODE), dict(TCP_NODE))) == []


def test_missing_required_config() -> None:
    sql = validate(wrap({"key": "q", "kind": "sql_request", "config": {}}))
    assert codes(sql).count("missing_config") == 2, sql
    tcp = validate(wrap({"key": "t", "kind": "tcp_request", "config": {}}))
    assert codes(tcp).count("missing_config") == 3, tcp


def test_sql_shape_problems() -> None:
    issues = validate(wrap({"key": "q", "kind": "sql_request", "config": {
        "data_source": "db", "sql": "select 1",
        "params": [["uid", "1"]],
        "max_rows": 0,
        "timeout_ms": "soon",
        "commit": "yes",
        "assertions": {"type": "status_code"},
    }}))
    assert codes(issues) == ["bad_node"] * 5, issues


def test_tcp_shape_problems() -> None:
    issues = validate(wrap({"key": "t", "kind": "tcp_request", "config": {
        "host": "h", "port": 70000, "payload": "x",
        "encoding": "bogus",
        "read_mode": "all",
        "max_bytes": 0,
        "assertions": "nope",
    }}))
    assert codes(issues).count("bad_node") == 4, issues
    assert "missing_config" in codes(issues), "port 越界按必填口径报一次"


def test_tcp_bytes_mode_requires_read_bytes() -> None:
    issues = validate(wrap({"key": "t", "kind": "tcp_request", "config": {
        "host": "h", "port": 1, "payload": "x", "read_mode": "bytes"}}))
    assert codes(issues) == ["bad_node"], issues
    ok = wrap({"key": "t", "kind": "tcp_request", "config": {
        "host": "h", "port": 1, "payload": "x", "read_mode": "bytes", "read_bytes": 4}})
    assert validate(ok) == []


def test_data_kinds_are_leaves() -> None:
    for kind, cfg in (("sql_request", {"data_source": "d", "sql": "select 1"}),
                      ("tcp_request", {"host": "h", "port": 1, "payload": "x"}),
                      ("ws_request", {"url": "ws://h/p"}),
                      ("ssh_request", {"connection": "c1", "command": "ls"}),
                      ("mqtt_request", {"connection": "m1", "operation": "publish",
                                        "topic": "t"}),
                      ("amqp_request", {"connection": "a1", "operation": "publish",
                                        "routing_key": "q"})):
        node = {"key": "x", "kind": kind, "config": cfg,
                "children": [{"key": "y", "kind": "sleep", "config": {"ms": 1}}]}
        assert "children_not_allowed" in codes(validate(wrap(node))), kind


def test_handlers_registered() -> None:
    assert KINDS >= {"sql_request", "tcp_request", "ws_request", "ssh_request",
                     "mqtt_request", "amqp_request"}
    assert HANDLERS["sql_request"].__name__ == "h_sql_request"
    assert HANDLERS["tcp_request"].__name__ == "h_tcp_request"
    assert HANDLERS["ws_request"].__name__ == "h_ws_request"
    assert HANDLERS["ssh_request"].__name__ == "h_ssh_request"
    assert HANDLERS["mqtt_request"].__name__ == "h_mqtt_request"
    assert HANDLERS["amqp_request"].__name__ == "h_amqp_request"


# —— 环境级全局断言/提取：每一次请求都生效 ——————————————————————

target = FastAPI()


@target.get("/ping")
async def ping():
    return JSONResponse({"pong": True, "sid": "s-1"})


TR = ASGITransport(app=target)
BASE = "http://tp-data"


def make_ctx(**kw):
    return ExecutionContext(None, None, "run-data", "p1", {"base": BASE},
                            transport=TR, **kw)


def http_node():
    return {"key": "h1", "kind": "http_direct", "name": "ping",
            "config": {"url": "${base}/ping", "method": "GET"}}


async def test_env_assertions_and_extractors_apply_to_each_request() -> None:
    ctx = make_ctx(
        env_assertions=[{"type": "status_code", "expected": 200}],
        env_extractors=[{"var": "sid", "from": "last_response", "expr": "$.sid"}])
    out = await h_http_direct(http_node(), ctx, run_children=None)
    assert out.status == "pass", out.message
    assert out.vars == {"sid": "s-1"}
    assert any(r.get("scope") == "env" for r in out.detail["assertions"])
    assert out.detail["env_assertions"] == ctx.env_assertions


async def test_env_assertion_failure_is_fail() -> None:
    ctx = make_ctx(env_assertions=[{"type": "status_code", "expected": 599}])
    out = await h_http_direct(http_node(), ctx, run_children=None)
    assert out.status == "fail"
    assert "环境全局断言" in out.message


# —— 导出 / 导入：graph JSON 原样往返 ——————————————————————————

DATA_GRAPH = {"version": 1, "nodes": [
    {"key": "q", "kind": "sql_request", "name": "查订单",
     "config": {"data_source": "db_orders", "sql": "select id from orders",
                "max_rows": 10, "commit": False,
                "assertions": [{"type": "status_code", "expected": 200}]}},
    {"key": "t", "kind": "tcp_request", "name": "发指令",
     "config": {"host": "127.0.0.1", "port": 9000, "payload": "PING",
                "read_mode": "one", "encoding": "utf-8"}},
]}


async def test_export_import_roundtrip_keeps_data_steps(client, make_user) -> None:
    _u, h = await make_user("datakinds")
    pid = (await client.post("/api/v1/projects", json={"name": "pdata"},
                             headers=h)).json()["id"]
    r = await client.post("/api/v1/scenarios", headers=h,
                          json={"project_id": pid, "name": "数据步骤场景",
                                "step_graph": DATA_GRAPH})
    assert r.status_code == 201, r.text
    exp = await client.post("/api/v1/scenario-export",
                            json={"project_id": pid}, headers=h)
    assert exp.status_code == 200, exp.text
    entry = exp.json()["scenarios"][0]
    assert entry["step_graph"] == DATA_GRAPH
    assert entry["validation"] == [], "数据步骤必须是合法图"
    imp = await client.post("/api/v1/scenario-import", headers=h,
                            json={"project_id": pid, "scenarios": exp.json()["scenarios"]})
    assert imp.status_code == 201, imp.text
    rows = (await client.get("/api/v1/scenarios?project_id=" + pid + "&size=50",
                             headers=h)).json()["items"]
    copy = next(x for x in rows if x["id"] != entry["scenario_id"])
    assert copy["step_graph"] == DATA_GRAPH
