"""非 HTTP 协议执行核（D399：TCP/SQL）。

纯引擎无 DB：环境的 `databases[]` / `tcp` 段由调用方（api_test 或场景引擎）解析后传入，
与 `core.run_api` 同族——网络/驱动异常一律吸收成 `ok=False`，不向上抛。

口径（计划批次 1）：
- 传输成功 = `status=200`（非 HTTP 没有 HTTP 状态码；业务结果在 body/headers）；
- 断言只走 `evaluate` 这一份实现，变量表与 HTTP 同源；
- 环境前后置脚本、域名、hosts、Cookie、HTTP2、客户端证书、误报免罪都不在这里——
  那些是 HTTP 请求的钩子，由调用方按协议决定是否执行（本函数只做一次真实往返）。
"""
from __future__ import annotations

import time
from collections.abc import Mapping
from typing import Any

from app.modules.execution.core import RunResult
from app.shared.assertions import ResponseView, evaluate
from app.shared.sql_exec import SqlExecError, execute_sql
from app.shared.tcp_exec import TcpExecError, decode_payload, encode_payload, tcp_roundtrip
from app.shared.vars import render_deep


def _int_or(req: Mapping[str, Any], name: str, default: int) -> int:
    value = req.get(name, default)
    if isinstance(value, bool) or not isinstance(value, int):
        return default
    return value


async def run_protocol(protocol: str, request: dict, *, variables: dict[str, str] | None = None,
                       databases: list[dict] | None = None,
                       tcp_options: Mapping[str, Any] | None = None) -> RunResult:
    """渲染 → 执行一次 TCP/SQL 往返 → 评估断言。失败返回 ok=False（不抛）。"""
    variables = variables or {}
    req = render_deep(request, variables)
    if protocol == "sql":
        return await _run_sql(req, variables=variables, databases=databases)
    if protocol == "tcp":
        return await _run_tcp(req, variables=variables, tcp_options=tcp_options or {})
    return RunResult(False, None, {}, None, False, 0, 0,
                     "协议 " + repr(protocol) + " 暂不支持执行", sent_request=req)


def _snapshot(req: Mapping[str, Any]) -> dict:
    """请求快照不含敏感字段（SQL 的密码只在环境数据源里，不在这份 request）。"""
    out = dict(req)
    out.pop("assertions", None)
    return out


async def _run_sql(req: dict, *, variables: dict[str, str],
                   databases: list[dict] | None) -> RunResult:
    data_source = str(req.get("data_source") or "").strip()
    db = next((d for d in (databases or []) if str(d.get("id")) == data_source), None)
    if db is None:
        msg = ("环境未配置数据源「" + (data_source or "（空）") + "」："
               "请先在环境面板「数据库配置」中添加，或在接口里选择其他数据源")
        return RunResult(False, None, {}, None, False, 0, 0, msg, sent_request=_snapshot(req))
    sql_raw = req.get("sql")
    if not isinstance(sql_raw, str) or not sql_raw.strip():
        return RunResult(False, None, {}, None, False, 0, 0, "SQL 语句不能为空",
                         sent_request=_snapshot(req))
    params = req.get("params")
    if params is not None and not isinstance(params, Mapping):
        return RunResult(False, None, {}, None, False, 0, 0,
                         "params 必须是对象（命名参数 :name）", sent_request=_snapshot(req))
    max_rows = _int_or(req, "max_rows", 1000)
    timeout_ms = _int_or(req, "timeout_ms", 10000)
    commit = req.get("commit", True)
    if not isinstance(commit, bool):
        return RunResult(False, None, {}, None, False, 0, 0, "commit 必须是布尔值",
                         sent_request=_snapshot(req))
    ct = db.get("connect_timeout_ms")
    connect_timeout_ms = ct if isinstance(ct, int) and not isinstance(ct, bool) and ct > 0 else timeout_ms
    try:
        outcome = await execute_sql(db, sql_raw, dict(params or {}), max_rows=max_rows,
                                    timeout_ms=timeout_ms, connect_timeout_ms=connect_timeout_ms,
                                    commit=commit)
    except SqlExecError as exc:
        return RunResult(False, None, {}, None, False, 0, 0, str(exc), sent_request=_snapshot(req))
    body = outcome.body_text()
    headers = {"content-type": "application/json"}
    view = ResponseView(status=200, headers=headers, body_text=body, elapsed_ms=outcome.elapsed_ms)
    rows = evaluate(req.get("assertions") or [], view, variables=variables)
    return RunResult(True, 200, headers, body, outcome.truncated,
                     len(body.encode("utf-8")), outcome.elapsed_ms, None, rows,
                     sent_request=_snapshot(req))


async def _run_tcp(req: dict, *, variables: dict[str, str],
                   tcp_options: Mapping[str, Any]) -> RunResult:
    host_raw = req.get("host")
    host = str(host_raw or "").strip()
    if not host:
        return RunResult(False, None, {}, None, False, 0, 0, "TCP 请求缺少 host",
                         sent_request=_snapshot(req))
    port_raw = req.get("port")
    try:
        port = int(str(port_raw).strip())
    except (TypeError, ValueError):
        return RunResult(False, None, {}, None, False, 0, 0,
                         "port 渲染后不是整数：" + repr(port_raw), sent_request=_snapshot(req))
    if not 1 <= port <= 65535:
        return RunResult(False, None, {}, None, False, 0, 0,
                         "port 必须在 1..65535 之间，收到 " + str(port), sent_request=_snapshot(req))
    encoding = req.get("encoding") or "utf-8"
    if encoding not in ("utf-8", "hex", "base64"):
        return RunResult(False, None, {}, None, False, 0, 0,
                         "不支持的编码：" + repr(encoding), sent_request=_snapshot(req))
    read_mode = req.get("read_mode") or "one"
    if read_mode not in ("one", "until_close", "bytes"):
        return RunResult(False, None, {}, None, False, 0, 0,
                         "不支持的 read_mode：" + repr(read_mode), sent_request=_snapshot(req))
    read_bytes = req.get("read_bytes")
    if read_mode == "bytes" and (isinstance(read_bytes, bool) or not isinstance(read_bytes, int)
                                 or read_bytes <= 0):
        return RunResult(False, None, {}, None, False, 0, 0,
                         "read_mode=bytes 时 read_bytes 必须是正整数", sent_request=_snapshot(req))
    payload_raw = req.get("payload", "")
    payload_text = payload_raw if isinstance(payload_raw, str) else ""
    try:
        payload = encode_payload(payload_text, encoding)
    except TcpExecError as exc:
        return RunResult(False, None, {}, None, False, 0, 0, str(exc), sent_request=_snapshot(req))
    started = time.monotonic()
    try:
        out = await tcp_roundtrip(
            host, port, payload, read_mode=read_mode, read_bytes=read_bytes,
            max_bytes=_int_or(req, "max_bytes", 65536),
            connect_timeout_ms=_int_or(req, "connect_timeout_ms", 5000),
            read_timeout_ms=_int_or(req, "read_timeout_ms", 5000),
            nodelay=bool(tcp_options.get("nodelay", False)),
            close_connection=bool(tcp_options.get("close_connection", False)),
            # 单接口调试/用例执行没有跨步骤连接池：一律即用即关，避免租约挂在进程里
            re_use_connection=False, cache=None)
    except TcpExecError as exc:
        return RunResult(False, None, {}, None, False, 0, 0, str(exc), sent_request=_snapshot(req))
    text, actual_encoding = decode_payload(out.body, encoding)
    headers = {"content-type": "application/octet-stream", "x-tcp-remote": out.remote,
               "x-tcp-encoding": actual_encoding}
    elapsed = int((time.monotonic() - started) * 1000)
    view = ResponseView(status=200, headers=headers, body_text=text, elapsed_ms=elapsed)
    rows = evaluate(req.get("assertions") or [], view, variables=variables)
    return RunResult(True, 200, headers, text, False, len(out.body), elapsed, None, rows,
                     sent_request=_snapshot(req))
