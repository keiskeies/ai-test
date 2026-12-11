"""D503 请求级前置/后置 SQL —— 对齐 MS 前置/后置操作的「前置SQL / 后置SQL」（JDBC 处理器）。

MS 的 JDBC 处理器字段（`JDBCProcessorContent.vue` 实测）：数据源 = **环境的**数据源
（`dataSourceId` 指向 env.databases）、queryTimeout、resultVariable、variableNames、
variables、sql。我方场景步骤 `h_sql_request` 已经是同一套语义（`execute_sql` 执行器 +
环境 `databases`），请求级这里是同一能力的平移，不是新引擎。

钉五条：
1. **顺序**：前置 SQL 在发请求前跑（它的变量参与渲染）；后置 SQL 在收到响应后跑。
2. **结果写回**：resultVariable 给出时，行集整体以 JSON 文本落到该变量；variableNames
   给出时，取首行按列名逐个写回变量（MS 的形状）。
3. **失败即失败**：前置 SQL 失败一个请求都不发（拿半个环境去请求，坏了算谁的）；
   后置 SQL 失败则本次 ok=False 但响应证据保留（与后置脚本同一处置）。
4. **不传 = 现状**：没配 SQL 的请求行为逐字不变，也不去连库。
5. **存得下**：两键进 RequestObject / CaseOverlay，没填不落键。
"""
from __future__ import annotations

import httpx
import pytest
from pydantic import ValidationError

from app.modules.api_test.protocol_schemas import normalize_overlay, normalize_request
from app.modules.api_test.schemas import CaseOverlay, RequestObject
from app.modules.execution.core import run_api
from app.shared.sql_exec import SqlExecError, SqlOutcome


class Echo(httpx.AsyncBaseTransport):
    def __init__(self):
        self.seen_urls: list[str] = []
        self.seen_headers: list[dict] = []

    async def handle_async_request(self, request):
        self.seen_urls.append(str(request.url))
        self.seen_headers.append(dict(request.headers))
        return httpx.Response(200, json={"ok": True})


class FakeSql:
    """按调用顺序返回预置结果；记录每次收到的 (data_source, sql, params)。"""

    def __init__(self, results: list[SqlOutcome | Exception]):
        self.calls: list[tuple] = []
        self.results = list(results)

    async def __call__(self, db, sql, params, **kw):
        self.calls.append((db.get("id"), sql, dict(params or {})))
        nxt = self.results.pop(0)
        if isinstance(nxt, Exception):
            raise nxt
        return nxt


def outcome(rows: list[dict] | None = None, rowcount: int = 0) -> SqlOutcome:
    rows = rows or []
    return SqlOutcome(columns=list(rows[0]) if rows else [], rows=rows,
                      rowcount=rowcount if not rows else len(rows), truncated=False, elapsed_ms=1)


DBS = [{"id": "db1", "name": "主库", "type": "mysql", "host": "h", "port": 3306,
        "username": "u", "password": "p", "database": "d"}]

SQL_OP = {"data_source": "db1", "sql": "SELECT 1", "commit": True, "max_rows": 10, "timeout_ms": 1000}


async def test_pre_sql_runs_before_request_and_feeds_vars():
    tr = Echo()
    fake = FakeSql([outcome(rows=[{"tk": "abc"}])])
    r = await run_api(
        {"method": "GET", "url": "http://t/x?t=${tk}",
         "pre_sql": {**SQL_OP, "variable_names": ["tk"]}},
        transport=tr, variables={}, databases=DBS, sql_executor=fake)
    assert r.ok is True
    # 前置 SQL 的结果变量参与了 URL 渲染
    assert tr.seen_urls == ["http://t/x?t=abc"]
    assert fake.calls == [("db1", "SELECT 1", {})]


async def test_post_sql_runs_after_response_and_writes_result_variable():
    tr = Echo()
    fake = FakeSql([outcome(rows=[{"n": 1}])])
    r = await run_api(
        {"method": "GET", "url": "http://t/x",
         "post_sql": {**SQL_OP, "result_variable": "qrows"}},
        transport=tr, variables={}, databases=DBS, sql_executor=fake)
    assert r.ok is True
    # 后置 SQL 在拿到响应之后才跑：请求已经发出
    assert len(tr.seen_urls) == 1
    assert r.script_vars is not None and "qrows" in r.script_vars
    assert "1" in r.script_vars["qrows"]


async def test_pre_sql_failure_sends_nothing():
    tr = Echo()
    fake = FakeSql([SqlExecError("连接失败")])
    r = await run_api(
        {"method": "GET", "url": "http://t/x", "pre_sql": {**SQL_OP}},
        transport=tr, variables={}, databases=DBS, sql_executor=fake)
    assert r.ok is False
    assert tr.seen_urls == []            # 一个请求都没发
    assert "前置 SQL" in (r.error or "")


async def test_post_sql_failure_keeps_response_evidence():
    tr = Echo()
    fake = FakeSql([SqlExecError("语法错误")])
    r = await run_api(
        {"method": "GET", "url": "http://t/x", "post_sql": {**SQL_OP}},
        transport=tr, variables={}, databases=DBS, sql_executor=fake)
    assert r.ok is False                 # 后置失败 → 本次不成立
    assert r.status == 200               # 但响应证据还在
    assert "后置 SQL" in (r.error or "")


async def test_no_sql_config_does_not_touch_db():
    tr = Echo()
    fake = FakeSql([])
    r = await run_api({"method": "GET", "url": "http://t/x"}, transport=tr,
                      variables={}, databases=DBS, sql_executor=fake)
    assert r.ok is True
    assert fake.calls == []              # 不传 = 现状，不连库


async def test_unknown_data_source_is_an_error_not_a_skip():
    tr = Echo()
    fake = FakeSql([])
    r = await run_api(
        {"method": "GET", "url": "http://t/x", "pre_sql": {**SQL_OP, "data_source": "nope"}},
        transport=tr, variables={}, databases=DBS, sql_executor=fake)
    assert r.ok is False
    assert "数据源" in (r.error or "")
    assert tr.seen_urls == []


# ── 存侧 ────────────────────────────────────────────────────────────────

def test_definition_stores_both_sql_ops():
    out = normalize_request("http", {"method": "GET", "url": "http://x",
                                     "pre_sql": SQL_OP, "post_sql": SQL_OP})
    assert out["pre_sql"]["sql"] == "SELECT 1"
    assert out["post_sql"]["data_source"] == "db1"


def test_absent_sql_stays_absent():
    out = normalize_request("http", {"method": "GET", "url": "http://x"})
    assert "pre_sql" not in out
    assert "post_sql" not in out


def test_overlay_stores_pre_sql():
    out = normalize_overlay("http", {"pre_sql": SQL_OP})
    assert out["pre_sql"]["max_rows"] == 10


def test_sql_op_requires_data_source_and_sql():
    with pytest.raises(ValidationError):
        RequestObject.model_validate({"method": "GET", "url": "http://x",
                                      "pre_sql": {"sql": "SELECT 1"}})
    with pytest.raises(ValidationError):
        CaseOverlay.model_validate({"post_sql": {"data_source": "db1"}})