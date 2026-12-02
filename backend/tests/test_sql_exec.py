"""SQL 执行器单测：URL 构造、参数化约定、结果值转换、驱动缺失错误（D395）。"""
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
    url = build_sqlalchemy_url(_cfg("mysql"))
    assert url.startswith("mysql+asyncmy://reader:p%40ss%2Fword@127.0.0.1:3306/orders")
    assert "charset=utf8mb4" in url


def test_postgresql_url():
    url = build_sqlalchemy_url(_cfg("postgresql", port=5433))
    assert url == "postgresql+asyncpg://reader:p%40ss%2Fword@127.0.0.1:5433/orders"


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
