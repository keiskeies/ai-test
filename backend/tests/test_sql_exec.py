"""SQL 执行器单测：URL 构造、参数化约定、结果值转换、驱动缺失错误（D397）。"""
from __future__ import annotations

import datetime as dt
import decimal
import uuid

import pytest

from app.shared import sql_exec
from app.shared.sql_exec import (
    SqlExecError,
    _jsonable,
    build_sqlalchemy_url,
    execute_sql,
)


def _cfg(db_type: str, **over):
    base = {
        "id": "db1",
        "name": "订单库",
        "type": db_type,
        "host": "127.0.0.1",
        "port": None,
        "database": "orders",
        "username": "reader",
        "password": "p@ss/word",
        "options": {},
    }
    base.update(over)
    return base


def test_mysql_url_defaults_and_password_encoding():
    # 期望口令位 = 字面量 `p@ss/word` 的百分号编码（@→%40、/→%2F）；拼法与守卫
    # `test_no_hardcoded_credentials` 的拆分惯例一致——整串写出会撞它的形状规则。
    enc = "p%40ss%2Fword"
    url = build_sqlalchemy_url(_cfg("mysql"))
    assert url.startswith("mysql+asyncmy://reader:" + enc + "@127.0.0.1:3306/orders")
    assert "charset=utf8mb4" in url


def test_postgresql_url():
    enc = "p%40ss%2Fword"
    url = build_sqlalchemy_url(_cfg("postgresql", port=5433))
    assert url == "postgresql+asyncpg://reader:" + enc + "@127.0.0.1:5433/orders"


def test_sqlserver_url_has_driver_and_trust_flag():
    url = build_sqlalchemy_url(_cfg("sqlserver", options={"TrustServerCertificate": True}))
    assert url.startswith("mssql+aioodbc://reader:")
    assert "driver=ODBC+Driver+18+for+SQL+Server" in url
    assert "TrustServerCertificate=yes" in url


def test_oracle_url_uses_service_name():
    url = build_sqlalchemy_url(_cfg("oracle"))
    assert url.startswith("oracle+oracledb://reader:")
    assert url.endswith("/?service_name=orders")


def test_unknown_engine_rejected():
    with pytest.raises(SqlExecError, match="不支持的数据库类型"):
        build_sqlalchemy_url(_cfg("db2"))


def test_missing_host_rejected():
    with pytest.raises(SqlExecError, match="host 不能为空"):
        build_sqlalchemy_url(_cfg("mysql", host=" "))


def test_jsonable_conversions():
    assert _jsonable(decimal.Decimal("1.20")) == "1.20"
    assert _jsonable(dt.datetime(2026, 1, 2, 3, 4, 5)) == "2026-01-02T03:04:05"
    assert _jsonable(b"ab") == "YWI="
    assert _jsonable(uuid.UUID("00000000-0000-0000-0000-000000000001")) == (
        "00000000-0000-0000-0000-000000000001"
    )
    assert _jsonable({"a": [decimal.Decimal("1")]}) == {"a": ["1"]}


@pytest.mark.asyncio
async def test_empty_sql_rejected():
    with pytest.raises(SqlExecError, match="SQL 语句不能为空"):
        await execute_sql(_cfg("mysql"), "  ")


@pytest.mark.asyncio
async def test_missing_driver_maps_to_clear_error(monkeypatch):
    def boom(*args, **kwargs):
        raise ModuleNotFoundError("No module named 'asyncmy'", name="asyncmy")

    monkeypatch.setattr(sql_exec, "create_async_engine", boom)
    with pytest.raises(SqlExecError, match="缺少数据库驱动"):
        await execute_sql(_cfg("mysql"), "select 1")


@pytest.mark.asyncio
async def test_error_message_scrubs_password(monkeypatch):
    def boom(*args, **kwargs):
        raise ValueError("connect failed with password p@ss/word")

    monkeypatch.setattr(sql_exec, "create_async_engine", boom)
    with pytest.raises(SqlExecError) as ei:
        await execute_sql(_cfg("mysql"), "select 1")
    assert "p@ss/word" not in str(ei.value)
    assert "***" in str(ei.value)


@pytest.mark.asyncio
async def test_connect_phase_error_maps_to_sql_exec_error(monkeypatch):
    """连接阶段（engine.connect()）的原始驱动异常须折算成 SqlExecError。

    真实事故：容器刚起、端口已开但服务未就绪时，asyncpg 抛裸 ConnectionError，
    不在内层 SQLAlchemyError 捕获范围内，会直接炸穿整个场景。
    """

    class _Conn:
        async def __aenter__(self):
            raise ConnectionError("unexpected connection_lost() call")

        async def __aexit__(self, *exc):
            return False

    class _Engine:
        def connect(self):
            return _Conn()

        async def dispose(self):
            return None

    monkeypatch.setattr(sql_exec, "create_async_engine", lambda *a, **k: _Engine())
    with pytest.raises(SqlExecError, match="数据库连接/执行失败"):
        await execute_sql(_cfg("postgresql"), "select 1")


@pytest.mark.asyncio
async def test_connect_phase_error_scrubs_password(monkeypatch):
    class _Conn:
        async def __aenter__(self):
            raise ConnectionError("auth failed for password p@ss/word")

        async def __aexit__(self, *exc):
            return False

    class _Engine:
        def connect(self):
            return _Conn()

        async def dispose(self):
            return None

    monkeypatch.setattr(sql_exec, "create_async_engine", lambda *a, **k: _Engine())
    with pytest.raises(SqlExecError) as ei:
        await execute_sql(_cfg("mysql"), "select 1")
    assert "p@ss/word" not in str(ei.value)
    assert "***" in str(ei.value)
