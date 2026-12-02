"""D395 sql_request 步骤：数据源解析、参数渲染、结果映射、环境断言/提取。

执行器本体（四种 URL、参数绑定、max_rows、commit）已在 tests/test_sql_exec.py 覆盖；
这一层钉 handler 契约：数据源来自环境、detail 不泄密码、结果进 last_response、
环境级断言/提取与统一判定口（_finalize_result）真的作用在 SQL 步骤上。
"""
from __future__ import annotations

import pytest

from app.modules.scenario.engine.context import ExecutionContext
from app.modules.scenario.engine.handlers import h_sql_request
from app.shared.sql_exec import SqlExecError, SqlOutcome

DB = {"id": "db_orders", "name": "订单库", "type": "mysql", "host": "127.0.0.1",
      "port": 3306, "database": "orders", "username": "reader", "password": "s3cret"}


def make_ctx(**kw):
    kw.setdefault("databases", [dict(DB)])
    return ExecutionContext(None, None, "run-sql", "p1", {"uid": "7", "base": "x"}, **kw)


def node(config):
    return {"key": "q1", "kind": "sql_request", "name": "查订单", "config": config}


async def test_success_maps_rows_and_applies_assertions(monkeypatch) -> None:
    seen: dict = {}

    async def fake_execute(cfg, sql, params, *, max_rows, timeout_ms,
                           connect_timeout_ms, commit):
        seen.update(cfg=cfg, sql=sql, params=params, max_rows=max_rows,
                    timeout_ms=timeout_ms, connect_timeout_ms=connect_timeout_ms, commit=commit)
        return SqlOutcome(columns=["id", "name"], rows=[{"id": 1, "name": "甲"}],
                          rowcount=1, truncated=False, elapsed_ms=5)

    monkeypatch.setattr("app.modules.scenario.engine.handlers.execute_sql", fake_execute)
    ctx = make_ctx()
    out = await h_sql_request(node({
        "data_source": "db_orders",
        "sql": "select id, name from t where uid = :uid",
        "params": {"uid": "${uid}"},
        "max_rows": 3,
        "commit": False,
        "assertions": [
            {"type": "status_code", "expected": 200},
            {"type": "json_path_equals", "path": "$.rows[0].name", "expected": "甲"},
        ],
    }), ctx, run_children=None)
    assert out.status == "pass", out.message
    # 变量渲染进 params，且数据源用的是环境解密后的那一份（password 明文只在内部）
    assert seen["params"] == {"uid": "7"}
    assert seen["cfg"]["password"] == "s3cret"
    assert seen["sql"] == "select id, name from t where uid = :uid"
    assert (seen["max_rows"], seen["timeout_ms"], seen["connect_timeout_ms"]) == (3, 10000, 10000)
    assert seen["commit"] is False
    # 响应进 last_response，后续 assert/extract 步骤可用；detail.request 不含密码
    assert ctx.last_response is not None
    assert ctx.last_response["status"] == 200
    assert '"rowcount": 1' in (ctx.last_response["body"] or "")
    assert "password" not in out.detail["request"]
    assert "s3cret" not in str(out.detail)


async def test_environment_assertions_and_extractors_apply(monkeypatch) -> None:
    async def fake_execute(cfg, sql, params, **kw):
        return SqlOutcome(columns=["id"], rows=[{"id": 42}], rowcount=1,
                          truncated=False, elapsed_ms=1)

    monkeypatch.setattr("app.modules.scenario.engine.handlers.execute_sql", fake_execute)
    ctx = make_ctx(
        env_assertions=[{"type": "status_code", "expected": 200}],
        env_extractors=[{"var": "sid", "from": "last_response", "expr": "$.rows[0].id"}])
    out = await h_sql_request(node({"data_source": "db_orders", "sql": "select 42"}), ctx,
                              run_children=None)
    assert out.status == "pass", out.message
    assert out.vars == {"sid": "42"}
    assert any(r.get("scope") == "env" for r in out.detail["assertions"])
    assert out.detail["env_assertions"] == ctx.env_assertions


async def test_environment_assertion_failure_makes_step_fail(monkeypatch) -> None:
    async def fake_execute(cfg, sql, params, **kw):
        return SqlOutcome(columns=[], rows=[], rowcount=0, truncated=False, elapsed_ms=1)

    monkeypatch.setattr("app.modules.scenario.engine.handlers.execute_sql", fake_execute)
    ctx = make_ctx(env_assertions=[{"type": "status_code", "expected": 599}])
    out = await h_sql_request(node({"data_source": "db_orders", "sql": "select 1"}), ctx,
                              run_children=None)
    assert out.status == "fail", out.message
    assert "环境全局断言" in out.message
    row = next(r for r in out.detail["assertions"] if r.get("scope") == "env")
    assert row["passed"] is False


async def test_missing_data_source_is_error() -> None:
    ctx = make_ctx(databases=[])
    out = await h_sql_request(node({"data_source": "db_orders", "sql": "select 1"}), ctx,
                              run_children=None)
    assert out.status == "error"
    assert "环境未配置数据源" in out.message


async def test_missing_variable_is_error(monkeypatch) -> None:
    async def fake_execute(cfg, sql, params, **kw):  # pragma: no cover - 不应被调用
        raise AssertionError("缺变量时不该连数据库")

    monkeypatch.setattr("app.modules.scenario.engine.handlers.execute_sql", fake_execute)
    out = await h_sql_request(node({"data_source": "db_orders", "sql": "select :v",
                                    "params": {"v": "${nope}"}}),
                              make_ctx(), run_children=None)
    assert out.status == "error"
    assert "缺少变量：${nope}" in out.message


async def test_exec_error_is_error_and_skips_env_assertions(monkeypatch) -> None:
    async def fake_execute(cfg, sql, params, **kw):
        raise SqlExecError("SQL 执行失败：表不存在")

    monkeypatch.setattr("app.modules.scenario.engine.handlers.execute_sql", fake_execute)
    ctx = make_ctx(env_assertions=[{"type": "status_code", "expected": 200}])
    out = await h_sql_request(node({"data_source": "db_orders", "sql": "select 1"}), ctx,
                              run_children=None)
    assert out.status == "error"
    assert "表不存在" in out.message
    # 没有响应就没有断言：环境断言行一条都不该出现
    assert not any(r.get("scope") == "env" for r in (out.detail["assertions"] or []))


@pytest.mark.parametrize("bad", [
    {"data_source": "db_orders", "sql": "select 1", "params": []},
    {"data_source": "db_orders", "sql": "select 1", "max_rows": 0},
    {"data_source": "db_orders", "sql": "select 1", "commit": "yes"},
])
async def test_bad_config_is_error(bad) -> None:
    out = await h_sql_request(node(bad), make_ctx(), run_children=None)
    assert out.status == "error"
