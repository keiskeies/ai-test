"""非 HTTP 协议执行核（D399：TCP/SQL；D400：WebSocket；D402：SSH；D404：MQTT/AMQP；D406：Dubbo）。

纯引擎无 DB：环境的 `databases[]` / `tcp` / `ws` / `ssh` / `mqtt` / `amqp` / `dubbo` 段由调用方
（api_test 或场景引擎）解析后传入，
与 `core.run_api` 同族——网络/驱动异常一律吸收成 `ok=False`，不向上抛。

口径（计划批次 1）：
- 传输成功 = `status=200`（非 HTTP 没有 HTTP 状态码；业务结果在 body/headers）；
- 断言只走 `evaluate` 这一份实现，变量表与 HTTP 同源；
- 环境前后置脚本、域名、hosts、Cookie、HTTP2、客户端证书、误报免罪都不在这里——
  那些是 HTTP 请求的钩子，由调用方按协议决定是否执行（本函数只做一次真实往返）。
"""
from __future__ import annotations

import base64
import time
from collections.abc import Mapping
from typing import Any

from app.modules.execution.core import RunResult
from app.shared.amqp_exec import AmqpOutcome, amqp_run
from app.shared.assertions import ResponseView, evaluate
from app.shared.broker_common import BrokerExecError
from app.shared.dubbo_exec import DubboExecError, DubboOutcome, dubbo_invoke, one_line, parse_address
from app.shared.mqtt_exec import MqttOutcome, mqtt_run
from app.shared.pairs import pair_enabled
from app.shared.sql_exec import SqlExecError, execute_sql
from app.shared.ssh_exec import SshExecError, ssh_run
from app.shared.tcp_exec import TcpExecError, decode_payload, encode_payload, tcp_roundtrip
from app.shared.vars import render_deep
from app.shared.ws_exec import WsExecError, ws_roundtrip


def _int_or(req: Mapping[str, Any], name: str, default: int) -> int:
    value = req.get(name, default)
    if isinstance(value, bool) or not isinstance(value, int):
        return default
    return value


async def run_protocol(protocol: str, request: dict, *, variables: dict[str, str] | None = None,
                       databases: list[dict] | None = None,
                       tcp_options: Mapping[str, Any] | None = None,
                       ws_options: Mapping[str, Any] | None = None,
                       ssh_options: Mapping[str, Any] | None = None,
                       mqtt_options: Mapping[str, Any] | None = None,
                       amqp_options: Mapping[str, Any] | None = None,
                       dubbo_options: Mapping[str, Any] | None = None) -> RunResult:
    """渲染 → 执行一次协议往返 → 评估断言。失败返回 ok=False（不抛）。"""
    variables = variables or {}
    req = render_deep(request, variables)
    if protocol == "sql":
        return await _run_sql(req, variables=variables, databases=databases)
    if protocol == "tcp":
        return await _run_tcp(req, variables=variables, tcp_options=tcp_options or {})
    if protocol == "websocket":
        return await _run_ws(req, variables=variables, ws_options=ws_options or {})
    if protocol == "ssh":
        return await _run_ssh(req, variables=variables, ssh_options=ssh_options or {})
    if protocol == "mqtt":
        return await _run_mqtt(req, variables=variables, mqtt_options=mqtt_options or {})
    if protocol == "amqp":
        return await _run_amqp(req, variables=variables, amqp_options=amqp_options or {})
    if protocol == "dubbo":
        return await _run_dubbo(req, variables=variables, dubbo_options=dubbo_options or {})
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


async def _run_ws(req: dict, *, variables: dict[str, str],
                  ws_options: Mapping[str, Any]) -> RunResult:
    """一次 WebSocket 往返：建连 → 发一帧 → 收帧 → 关。零帧由执行器判 error。

    信任策略（verify_tls）与建连超时只从环境 `ws` 段取：请求里再放一份就是两个开关，
    用户在接口里关掉校验、在环境里开着，最后谁生效说不清。
    """
    url_raw = req.get("url")
    url = str(url_raw or "").strip()
    if not url:
        return RunResult(False, None, {}, None, False, 0, 0, "WebSocket 请求缺少 url",
                         sent_request=_snapshot(req))
    if not url.startswith(("ws://", "wss://")):
        return RunResult(False, None, {}, None, False, 0, 0,
                         "url 必须以 ws:// 或 wss:// 开头，收到 " + repr(url),
                         sent_request=_snapshot(req))
    headers_raw = req.get("headers") or []
    if not isinstance(headers_raw, list):
        return RunResult(False, None, {}, None, False, 0, 0,
                         "headers 必须是 [[name, value], …] 数组", sent_request=_snapshot(req))
    headers: list[list[str]] = []
    for item in headers_raw:
        if not pair_enabled(item):
            continue   # 关掉的行不发（D491），与 HTTP 侧 pair_rows 同一开关口径
        if not isinstance(item, (list, tuple)) or len(item) < 2:
            return RunResult(False, None, {}, None, False, 0, 0,
                             "headers 里有一项不是 [name, value]：" + repr(item)[:80],
                             sent_request=_snapshot(req))
        headers.append([str(item[0]), str(item[1])])
    subprotocols_raw = req.get("subprotocols") or []
    if not isinstance(subprotocols_raw, list):
        return RunResult(False, None, {}, None, False, 0, 0,
                         "subprotocols 必须是字符串数组", sent_request=_snapshot(req))
    send_raw = req.get("send", "")
    send = send_raw if isinstance(send_raw, str) else ""
    receive_raw = req.get("receive") or {}
    receive: Mapping[str, Any] = receive_raw if isinstance(receive_raw, Mapping) else {}
    mode = receive.get("mode") or "first"
    if mode not in ("first", "count", "until_close"):
        return RunResult(False, None, {}, None, False, 0, 0,
                         "不支持的收帧方式：" + repr(mode), sent_request=_snapshot(req))
    count = receive.get("count")
    if mode == "count" and (isinstance(count, bool) or not isinstance(count, int) or count <= 0):
        return RunResult(False, None, {}, None, False, 0, 0,
                         "receive.mode=count 时 count 必须是正整数", sent_request=_snapshot(req))
    close_after = req.get("close_after", True)
    if not isinstance(close_after, bool):
        close_after = True
    verify_tls = ws_options.get("verify_tls", True)
    if not isinstance(verify_tls, bool):
        verify_tls = True
    started = time.monotonic()
    try:
        out = await ws_roundtrip(
            url, headers=headers, subprotocols=[str(s) for s in subprotocols_raw],
            send=send, receive_mode=mode, receive_count=count,
            receive_timeout_ms=_int_or(receive, "timeout_ms", 5000),
            open_timeout_ms=_int_or(ws_options, "open_timeout_ms", 5000),
            close_after=close_after, verify_tls=verify_tls)
    except WsExecError as exc:
        return RunResult(False, None, {}, None, False, 0, 0, str(exc), sent_request=_snapshot(req))
    text = out.body_text
    headers_out = {
        "content-type": "text/plain",
        "x-ws-frames": str(len(out.frames)),
        "x-ws-remote": out.remote,
        "x-ws-closed": "true" if close_after else "false",
        "x-ws-verified": "true" if verify_tls else "false",
        "x-ws-close-code": "" if out.close_code is None else str(out.close_code),
    }
    if out.subprotocol:
        headers_out["x-ws-subprotocol"] = out.subprotocol
    elapsed = int((time.monotonic() - started) * 1000)
    view = ResponseView(status=200, headers=headers_out, body_text=text, elapsed_ms=elapsed)
    rows = evaluate(req.get("assertions") or [], view, variables=variables)
    return RunResult(True, 200, headers_out, text, out.truncated,
                     len(text.encode("utf-8")), elapsed, None, rows,
                     sent_request=_snapshot(req))


async def _run_ssh(req: dict, *, variables: dict[str, str],
                   ssh_options: Mapping[str, Any]) -> RunResult:
    """一次 SSH 往返：建连 → 跑命令 → 收 stdout/stderr/退出码 → 断开。

    连接凭据只在环境 `ssh.connections[]`（执行侧已解密）。请求里的 `connection` 是 id——
    找不到就是配置错，报「环境未配置 SSH 连接」，不让它掉进「认证失败」那种误导性文案。
    """
    conn_id = str(req.get("connection") or "").strip()
    if not conn_id:
        return RunResult(False, None, {}, None, False, 0, 0, "SSH 请求缺少 connection（环境连接 id）",
                         sent_request=_snapshot(req))
    command = req.get("command")
    if not isinstance(command, str) or not command.strip():
        return RunResult(False, None, {}, None, False, 0, 0, "SSH 请求缺少 command",
                         sent_request=_snapshot(req))
    connections = ssh_options.get("connections")
    conn = None
    if isinstance(connections, list):
        conn = next((c for c in connections if isinstance(c, Mapping)
                     and str(c.get("id")) == conn_id), None)
    if conn is None:
        return RunResult(False, None, {}, None, False, 0, 0,
                         "环境未配置 SSH 连接「" + conn_id + "」：请先在环境面板「SSH 连接」中添加",
                         sent_request=_snapshot(req))
    pty_raw = req.get("pty")
    pty: Mapping[str, Any] = pty_raw if isinstance(pty_raw, Mapping) else {}
    read_until = req.get("read_until")
    timeout_ms = _int_or(req, "timeout_ms", 30000)
    try:
        out = await ssh_run(conn, command=command, pty=pty, timeout_ms=timeout_ms,
                            read_until=str(read_until) if isinstance(read_until, str) and read_until else None)
    except SshExecError as exc:
        return RunResult(False, None, {}, None, False, 0, 0, str(exc), sent_request=_snapshot(req))
    headers_out = {
        "content-type": "text/plain",
        "x-ssh-remote": out.remote,
        "x-ssh-exit-code": "" if out.exit_status is None else str(out.exit_status),
        "x-ssh-host-key-verified": "true" if out.host_key_verified else "false",
        "x-ssh-stderr-b64": base64.b64encode(out.stderr.encode("utf-8")).decode("ascii") if out.stderr else "",
        "x-ssh-truncated": "true" if out.truncated else "false",
    }
    view = ResponseView(status=200, headers=headers_out, body_text=out.stdout, elapsed_ms=out.elapsed_ms)
    rows = evaluate(req.get("assertions") or [], view, variables=variables)
    return RunResult(True, 200, headers_out, out.stdout, out.truncated,
                     len(out.stdout.encode("utf-8")), out.elapsed_ms, None, rows,
                     sent_request=_snapshot(req))


def _pick_conn(options: Mapping[str, Any], conn_id: str) -> Mapping[str, Any] | None:
    """按 id 在环境连接表里找一条（执行侧已解密）。找不到返回 None，由调用方出人话。"""
    rows = options.get("connections")
    if not isinstance(rows, list):
        return None
    for row in rows:
        if isinstance(row, Mapping) and str(row.get("id")) == conn_id:
            return row
    return None


def _bool_str(value: bool) -> str:
    return "true" if value else "false"


async def _run_mqtt(req: dict, *, variables: dict[str, str],
                    mqtt_options: Mapping[str, Any]) -> RunResult:
    """一次 MQTT 操作：publish 或 subscribe_once。零消息由执行器判 error。"""
    conn_id = str(req.get("connection") or "").strip()
    if not conn_id:
        return RunResult(False, None, {}, None, False, 0, 0, "MQTT 请求缺少 connection（环境连接 id）",
                         sent_request=_snapshot(req))
    conn = _pick_conn(mqtt_options, conn_id)
    if conn is None:
        return RunResult(False, None, {}, None, False, 0, 0,
                         "环境未配置 MQTT 连接「" + conn_id + "」：请先在环境面板「MQTT 连接」中添加",
                         sent_request=_snapshot(req))
    operation = str(req.get("operation") or "")
    wait = req.get("wait")
    wait = wait if isinstance(wait, Mapping) else {}
    qos = req.get("qos")
    try:
        out = await mqtt_run(
            conn, operation=operation, topic=str(req.get("topic") or ""),
            qos=qos if isinstance(qos, int) and not isinstance(qos, bool) else 0,
            retain=req.get("retain") is True,
            payload=str(req.get("payload") or ""),
            payload_encoding=str(req.get("payload_encoding") or "utf-8"),
            timeout_ms=_int_or(wait, "timeout_ms", 5000))
    except BrokerExecError as exc:
        return RunResult(False, None, {}, None, False, 0, 0, str(exc), sent_request=_snapshot(req))
    headers_out = _mqtt_headers(out, operation)
    view = ResponseView(status=200, headers=headers_out, body_text=out.body_text,
                        elapsed_ms=out.elapsed_ms)
    rows = evaluate(req.get("assertions") or [], view, variables=variables)
    return RunResult(True, 200, headers_out, out.body_text, False, out.payload_bytes,
                     out.elapsed_ms, None, rows, sent_request=_snapshot(req))


def _mqtt_headers(out: MqttOutcome, operation: str) -> dict[str, str]:
    return {
        "content-type": "text/plain",
        "x-mqtt-broker": out.broker,
        "x-mqtt-operation": operation,
        "x-mqtt-topic": out.topic,
        "x-mqtt-qos": str(out.qos),
        "x-mqtt-retain": _bool_str(out.retain),
        "x-mqtt-payload-encoding": out.payload_encoding,
        "x-mqtt-payload-bytes": str(out.payload_bytes),
    }


async def _run_amqp(req: dict, *, variables: dict[str, str],
                    amqp_options: Mapping[str, Any]) -> RunResult:
    """一次 AMQP 操作：publish 或 get。取不到消息由执行器判 error。"""
    conn_id = str(req.get("connection") or "").strip()
    if not conn_id:
        return RunResult(False, None, {}, None, False, 0, 0, "AMQP 请求缺少 connection（环境连接 id）",
                         sent_request=_snapshot(req))
    conn = _pick_conn(amqp_options, conn_id)
    if conn is None:
        return RunResult(False, None, {}, None, False, 0, 0,
                         "环境未配置 AMQP 连接「" + conn_id + "」：请先在环境面板「AMQP 连接」中添加",
                         sent_request=_snapshot(req))
    operation = str(req.get("operation") or "")
    wait = req.get("wait")
    wait = wait if isinstance(wait, Mapping) else {}
    declare = req.get("declare")
    properties = req.get("properties")
    try:
        out = await amqp_run(
            conn, operation=operation,
            exchange=str(req.get("exchange") or ""),
            routing_key=str(req.get("routing_key") or ""),
            queue=str(req.get("queue") or ""),
            declare=declare if isinstance(declare, Mapping) else {},
            payload=str(req.get("payload") or ""),
            properties=properties if isinstance(properties, Mapping) else {},
            timeout_ms=_int_or(wait, "timeout_ms", 5000))
    except BrokerExecError as exc:
        return RunResult(False, None, {}, None, False, 0, 0, str(exc), sent_request=_snapshot(req))
    headers_out = _amqp_headers(out, operation)
    view = ResponseView(status=200, headers=headers_out, body_text=out.body_text,
                        elapsed_ms=out.elapsed_ms)
    rows = evaluate(req.get("assertions") or [], view, variables=variables)
    return RunResult(True, 200, headers_out, out.body_text, False, out.payload_bytes,
                     out.elapsed_ms, None, rows, sent_request=_snapshot(req))


def _amqp_headers(out: AmqpOutcome, operation: str) -> dict[str, str]:
    return {
        "content-type": "text/plain",
        "x-amqp-broker": out.broker,
        "x-amqp-operation": operation,
        "x-amqp-exchange": out.exchange,
        "x-amqp-routing-key": out.routing_key,
        "x-amqp-queue": out.queue,
        "x-amqp-message-count": str(out.message_count),
        "x-amqp-payload-encoding": out.payload_encoding,
        "x-amqp-payload-bytes": str(out.payload_bytes),
    }


def _dubbo_target(registry: str, options: Mapping[str, Any]) -> tuple[dict[str, Any] | None, str | None]:
    """`registry` → 连接字典（host/port/token/group/version）或一句人话错误。

    两种形态：`dubbo://host:port` 直连，或环境 `dubbo.connections[].id`。后者找不到时报
    「环境未配置」，而不是掉进「连不上」——配置缺失与网络故障是两回事。
    """
    text = registry.strip()
    if "://" in text:
        try:
            host, port = parse_address(text)
        except DubboExecError as exc:
            return None, str(exc)
        return {"host": host, "port": port}, None
    conn = _pick_conn(options, text)
    if conn is None:
        return None, ("环境未配置 Dubbo 连接「" + text + "」：请先在环境面板「Dubbo 连接」中添加，"
                      "或把 registry 写成 dubbo://host:port")
    return dict(conn), None


async def _run_dubbo(req: dict, *, variables: dict[str, str],
                     dubbo_options: Mapping[str, Any]) -> RunResult:
    """一次 Dubbo 泛化调用。

    provider 抛业务异常**不是**传输失败：与 HTTP 500 同理，那是「响应」——仍 `status=200`，
    异常文本进 body 与 `x-dubbo-exception` 头，让断言自己去判（计划 §4.3）。
    """
    registry = str(req.get("registry") or "").strip()
    if not registry:
        return RunResult(False, None, {}, None, False, 0, 0,
                         "Dubbo 请求缺少 registry（dubbo://host:port 或环境连接 id）",
                         sent_request=_snapshot(req))
    interface = str(req.get("interface") or "").strip()
    if not interface:
        return RunResult(False, None, {}, None, False, 0, 0, "Dubbo 请求缺少 interface（接口全名）",
                         sent_request=_snapshot(req))
    method = str(req.get("method") or "").strip()
    if not method:
        return RunResult(False, None, {}, None, False, 0, 0, "Dubbo 请求缺少 method",
                         sent_request=_snapshot(req))
    conn, bad = _dubbo_target(registry, dubbo_options)
    if conn is None:
        return RunResult(False, None, {}, None, False, 0, 0, bad or "Dubbo 地址不可用",
                         sent_request=_snapshot(req))
    param_types = req.get("parameter_types") or []
    if not isinstance(param_types, list):
        return RunResult(False, None, {}, None, False, 0, 0,
                         "parameter_types 必须是数组（Java 类型名）", sent_request=_snapshot(req))
    args = req.get("args") or []
    if not isinstance(args, list):
        return RunResult(False, None, {}, None, False, 0, 0,
                         "args 必须是数组（按 parameter_types 顺序）", sent_request=_snapshot(req))
    attachments_raw = req.get("attachments") or {}
    if not isinstance(attachments_raw, Mapping):
        return RunResult(False, None, {}, None, False, 0, 0,
                         "attachments 必须是字符串键值对象", sent_request=_snapshot(req))
    # group/version：请求非空就覆盖，空 = 继承环境连接（连接段配的那份就是默认值）
    group = str(req.get("group") or conn.get("group") or "")
    version = str(req.get("service_version") or conn.get("version") or "")
    try:
        out = await dubbo_invoke(
            conn, interface=interface, method=method,
            parameter_types=[str(t) for t in param_types], args=args,
            group=group, version=version,
            timeout_ms=_int_or(req, "timeout_ms", 5000),
            attachments={str(k): str(v) for k, v in attachments_raw.items()})
    except DubboExecError as exc:
        return RunResult(False, None, {}, None, False, 0, 0, str(exc), sent_request=_snapshot(req))
    headers_out = _dubbo_headers(out, interface=interface, method=method,
                                 group=group, version=version)
    view = ResponseView(status=200, headers=headers_out, body_text=out.body_text,
                        elapsed_ms=out.elapsed_ms)
    rows = evaluate(req.get("assertions") or [], view, variables=variables)
    return RunResult(True, 200, headers_out, out.body_text, False, out.payload_bytes,
                     out.elapsed_ms, None, rows, sent_request=_snapshot(req))


def _dubbo_headers(out: DubboOutcome, *, interface: str, method: str,
                   group: str, version: str) -> dict[str, str]:
    """响应头带「这次到底调了谁」+ 异常标记：报告里不用回看请求就能定位。"""
    return {
        # 异常时 body 是异常文本，标 text/plain 才是诚实的
        "content-type": "text/plain" if out.response_kind == "exception" else "application/json",
        "x-dubbo-address": out.address,
        "x-dubbo-interface": interface,
        "x-dubbo-method": method,
        "x-dubbo-group": group,
        "x-dubbo-version": version,
        "x-dubbo-exception": one_line(out.exception) if out.exception else "",
    }
