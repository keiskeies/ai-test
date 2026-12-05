"""SQL 执行器（环境「数据库配置」+ 场景 sql_request 步骤）。

纯执行层：只依赖 stdlib + SQLAlchemy，不认识任何领域模块；由 env_resolve 提供解密后的
连接配置、由场景 handler 调用。参数化一律走 `text(sql)` 的命名绑定（`:name`），
**不做字符串拼接**；结果统一映射成 JSON 友好的行集，供断言/提取复用。

SQL Server 走 mssql+aioodbc，需要目标机器安装 ODBC Driver 18 + pyodbc；驱动缺失时
抛 SqlExecError 并点名依赖，绝不静默降级成「假成功」。
"""
from __future__ import annotations

import asyncio
import base64
import datetime as dt
import decimal
import json
import time
import uuid
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any
from urllib.parse import quote_plus

from sqlalchemy import text
from sqlalchemy.exc import SQLAlchemyError
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool


class SqlExecError(ValueError):
    """数据库配置非法 / 驱动缺失 / 连接或执行失败。"""


@dataclass(frozen=True)
class SqlOutcome:
    columns: list[str]
    rows: list[dict[str, Any]]
    rowcount: int
    truncated: bool
    elapsed_ms: int

    def body_text(self) -> str:
        return json.dumps(
            {"columns": self.columns, "rows": self.rows,
             "rowcount": self.rowcount, "truncated": self.truncated},
            ensure_ascii=False,
        )


DB_ENGINES: dict[str, dict[str, Any]] = {
    "mysql": {"dialect": "mysql+asyncmy", "default_port": 3306, "driver": "asyncmy"},
    "postgresql": {"dialect": "postgresql+asyncpg", "default_port": 5432, "driver": "asyncpg"},
    "sqlserver": {"dialect": "mssql+aioodbc", "default_port": 1433, "driver": "pyodbc"},
    "oracle": {"dialect": "oracle+oracledb", "default_port": 1521, "driver": "oracledb"},
}


def _jsonable(value: Any) -> Any:
    if value is None or isinstance(value, (bool, int, float, str)):
        return value
    if isinstance(value, decimal.Decimal):
        return str(value)
    if isinstance(value, (dt.datetime, dt.date, dt.time)):
        return value.isoformat()
    if isinstance(value, (bytes, bytearray)):
        return base64.b64encode(bytes(value)).decode("ascii")
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, (list, tuple)):
        return [_jsonable(v) for v in value]
    if isinstance(value, dict):
        return {str(k): _jsonable(v) for k, v in value.items()}
    return str(value)


def _option(cfg: Mapping[str, Any], key: str, default: Any = None) -> Any:
    opts = cfg.get("options")
    return opts.get(key, default) if isinstance(opts, dict) else default


def _connect_args(cfg: Mapping[str, Any], connect_timeout_ms: int) -> dict[str, Any]:
    seconds = max(1, int(round(connect_timeout_ms / 1000)))
    db_type = cfg.get("type")
    if db_type == "mysql":
        return {"connect_timeout": seconds}
    if db_type == "postgresql":
        args: dict[str, Any] = {"timeout": seconds}
        sslmode = str(_option(cfg, "sslmode", "") or "").lower()
        if sslmode == "disable":
            args["ssl"] = False
        elif sslmode in ("require", "verify-ca", "verify-full"):
            args["ssl"] = True
        return args
    if db_type == "sqlserver":
        return {"timeout": seconds}
    if db_type == "oracle":
        return {"tcp_connect_timeout": seconds}
    return {}


def build_sqlalchemy_url(cfg: Mapping[str, Any]) -> str:
    """按环境数据库配置拼 SQLAlchemy URL；密码做 URL 编码，不参与日志/错误文案。"""
    db_type = cfg.get("type")
    spec = DB_ENGINES.get(str(db_type))
    if spec is None:
        raise SqlExecError("不支持的数据库类型：" + repr(db_type))
    host = cfg.get("host")
    database = cfg.get("database")
    username = cfg.get("username")
    if not isinstance(host, str) or not host.strip():
        raise SqlExecError("数据库 host 不能为空")
    if not isinstance(database, str) or not database.strip():
        raise SqlExecError("数据库名不能为空")
    if not isinstance(username, str) or not username.strip():
        raise SqlExecError("数据库用户名不能为空")
    try:
        port = int(cfg.get("port") or spec["default_port"])
    except (TypeError, ValueError) as exc:
        raise SqlExecError("数据库端口必须是整数") from exc
    password = cfg.get("password") or ""
    userinfo = quote_plus(username) + ":" + quote_plus(str(password))
    base = spec["dialect"] + "://" + userinfo + "@" + host.strip() + ":" + str(port) + "/"

    if db_type == "mysql":
        charset = str(_option(cfg, "charset", "utf8mb4") or "utf8mb4")
        return base + quote_plus(database.strip()) + "?charset=" + quote_plus(charset)
    if db_type == "postgresql":
        return base + quote_plus(database.strip())
    if db_type == "sqlserver":
        driver = str(_option(cfg, "driver", "ODBC Driver 18 for SQL Server"))
        trust = _option(cfg, "TrustServerCertificate", False)
        trust_s = "yes" if trust in (True, "yes", "true", "1", 1) else "no"
        return (base + quote_plus(database.strip())
                + "?driver=" + quote_plus(driver)
                + "&TrustServerCertificate=" + trust_s)
    service_name = str(_option(cfg, "service_name", database.strip()))
    return base + "?service_name=" + quote_plus(service_name)


def _scrub(message: str, cfg: Mapping[str, Any]) -> str:
    password = cfg.get("password")
    if isinstance(password, str) and password:
        message = message.replace(password, "***")
    return message[:600]


async def execute_sql(
    cfg: Mapping[str, Any],
    sql: str,
    params: Mapping[str, Any] | None = None,
    *,
    max_rows: int = 1000,
    timeout_ms: int = 10000,
    connect_timeout_ms: int = 10000,
    commit: bool = True,
) -> SqlOutcome:
    """执行一条 SQL；SELECT 返回行集，DML 返回受影响行数。"""
    if not isinstance(sql, str) or not sql.strip():
        raise SqlExecError("SQL 语句不能为空")
    started = time.monotonic()
    url = build_sqlalchemy_url(cfg)
    try:
        engine = create_async_engine(
            url,
            poolclass=NullPool,
            connect_args=_connect_args(cfg, connect_timeout_ms),
        )
    except ModuleNotFoundError as exc:
        raise SqlExecError(
            "缺少数据库驱动：" + str(exc.name)
            + "；SQL Server 需安装 ODBC Driver 18 for SQL Server 与 pyodbc"
        ) from exc
    except ImportError as exc:
        raise SqlExecError("数据库驱动导入失败：" + str(exc)[:200]) from exc
    except (SQLAlchemyError, ValueError) as exc:
        raise SqlExecError(_scrub("数据库连接配置无效：" + str(exc), cfg)) from exc

    query_timeout_s = max(0.05, timeout_ms / 1000)

    async def _run() -> tuple[list[str], list[dict[str, Any]], int, bool]:
        async with engine.connect() as conn:
            try:
                result = await asyncio.wait_for(
                    conn.execute(text(sql), dict(params or {})), timeout=query_timeout_s
                )
                if result.returns_rows:
                    columns = [str(k) for k in result.keys()]
                    fetched = result.fetchmany(max_rows + 1)
                    truncated = len(fetched) > max_rows
                    rows = [
                        {col: _jsonable(val) for col, val in zip(columns, row, strict=False)}
                        for row in fetched[:max_rows]
                    ]
                    rowcount = len(rows)
                else:
                    columns = []
                    rows = []
                    truncated = False
                    rc = result.rowcount
                    rowcount = int(rc) if isinstance(rc, int) and rc > 0 else 0
                if commit:
                    await conn.commit()
                else:
                    await conn.rollback()
                return columns, rows, rowcount, truncated
            except TimeoutError as exc:
                raise SqlExecError(
                    "SQL 执行超时（" + str(int(query_timeout_s * 1000)) + "ms）"
                ) from exc
            except SQLAlchemyError as exc:
                raise SqlExecError(_scrub("SQL 执行失败：" + str(exc), cfg)) from exc

    try:
        columns, rows, rowcount, truncated = await asyncio.wait_for(
            _run(), timeout=query_timeout_s + max(5.0, connect_timeout_ms / 1000) + 5.0
        )
    except TimeoutError as exc:
        raise SqlExecError("数据库连接/执行超时") from exc
    except SqlExecError:
        raise
    except Exception as exc:
        # 连接阶段失败发生在 `engine.connect()`，不在 `_run` 内层的 SQLAlchemyError 捕获范围里；
        # 而不同驱动的异常类型并不统一（asyncpg 直接抛 ConnectionError、pymysql 抛
        # OperationalError 再被 SQLAlchemy 包一层）。对手方是数据库，不是本进程的编程错误，
        # 统一折算成 SqlExecError，handler 才能判「这一步没跑成」而不是炸穿整个场景。
        raise SqlExecError(_scrub("数据库连接/执行失败：" + str(exc), cfg)) from exc
    finally:
        await engine.dispose()
    return SqlOutcome(
        columns=columns,
        rows=rows,
        rowcount=rowcount,
        truncated=truncated,
        elapsed_ms=int((time.monotonic() - started) * 1000),
    )
