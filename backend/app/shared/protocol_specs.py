"""协议词表与展示投影（D399 多协议：HTTP/TCP/SQL，后续 Dubbo/WS/MQTT/AMQP/SSH）。

只放**纯常量与纯函数**，不 import 任何领域模块——api_test（写入口）、execution（执行分发）、
前端契约测试都读这一份，避免「后端能选、前端不知道」「前端有、后端没上线」的两套真相。

未上线的协议在这里把 `enabled` 置 False，`api-protocols` 服务原样下发；前端画禁用项并写明
批次，不画「点得动但跑不了」的假入口。
"""
from __future__ import annotations

from typing import Any

# value 是落库值（小写）；label 是界面文案；enabled 是「本批是否真的能选/能执行」。
PROTOCOLS: tuple[dict[str, Any], ...] = (
    {"value": "http", "label": "HTTP/HTTPS", "enabled": True, "batch": "已支持"},
    {"value": "tcp", "label": "TCP", "enabled": True, "batch": "D399"},
    {"value": "sql", "label": "SQL", "enabled": True, "batch": "D399"},
    {"value": "dubbo", "label": "Dubbo", "enabled": True, "batch": "D406"},
    {"value": "websocket", "label": "WebSocket", "enabled": True, "batch": "D400"},
    {"value": "mqtt", "label": "MQTT", "enabled": True, "batch": "D404"},
    {"value": "amqp", "label": "AMQP", "enabled": True, "batch": "D405"},
    {"value": "ssh", "label": "SSH", "enabled": True, "batch": "D402"},
)

PROTOCOL_VALUES: tuple[str, ...] = tuple(p["value"] for p in PROTOCOLS)
ENABLED_PROTOCOLS: tuple[str, ...] = tuple(p["value"] for p in PROTOCOLS if p["enabled"])
PROTOCOL_LABELS: dict[str, str] = {p["value"]: p["label"] for p in PROTOCOLS}

# 用例覆盖层允许出现的键：HTTP 是既有口径（与 api_test/schemas.py 的 OVERLAY_KEYS 同字符串），
# 其余协议按请求配置字段整键覆盖；嵌套对象整对象替换，不做深合并。
OVERLAY_KEYS: dict[str, tuple[str, ...]] = {
    # D501：「其他设置」四档入 HTTP 覆盖层——与 api_test/schemas.py 的 OVERLAY_KEYS 同字符串。
    "http": ("method", "url", "params", "headers", "auth", "body", "timeout_ms",
             "timeouts", "follow_redirects", "auto_redirects", "connect_retries",
             "max_redirects", "pre_delay_ms", "post_delay_ms", "pre_sql", "post_sql"),
    "tcp": ("host", "port", "payload", "encoding", "read_mode", "read_bytes",
            "max_bytes", "connect_timeout_ms", "read_timeout_ms"),
    "sql": ("data_source", "sql", "params", "max_rows", "timeout_ms", "commit"),
    # 以下协议的请求 schema 随批次补；覆盖键先登记，避免前端契约测试到时再改两处。
    "dubbo": ("registry", "interface", "service_version", "group", "method",
              "parameter_types", "args", "attachments", "timeout_ms", "serialization"),
    "websocket": ("url", "headers", "subprotocols", "send", "receive", "close_after"),
    "mqtt": ("connection", "operation", "topic", "qos", "retain", "payload",
             "payload_encoding", "wait"),
    "amqp": ("connection", "operation", "exchange", "routing_key", "queue",
             "declare", "payload", "properties", "wait"),
    "ssh": ("connection", "command", "pty", "timeout_ms", "read_until"),
}


class ProtocolSpecError(ValueError):
    """协议值非法 / 缺请求配置 / 无法派生展示投影（写入口转 422）。"""


def normalize_protocol(value: str | None) -> str:
    """空值按 HTTP（兼容旧客户端）；大小写不敏感；非法值点名可选集。"""
    raw = (value or "http").strip().lower()
    if raw not in PROTOCOL_VALUES:
        raise ProtocolSpecError(
            "不支持的协议：" + repr(value) + "（可选：" + " / ".join(PROTOCOL_VALUES) + "）")
    return raw


def require_enabled(protocol: str) -> None:
    """未上线协议拒绝写入——库里有值却跑不了，就是假功能。"""
    if protocol not in ENABLED_PROTOCOLS:
        label = PROTOCOL_LABELS.get(protocol, protocol)
        raise ProtocolSpecError(label + " 协议尚未开放，请等待对应批次上线")


def derive_identity(protocol: str, request: dict[str, Any] | None) -> tuple[str, str]:
    """非 HTTP 的 method/path 展示投影（HTTP 走客户端真值，不在此派生）。

    返回的 method ≤10 字符；path ≤500 字符。缺关键配置时抛 ProtocolSpecError——
    非 HTTP 不允许草稿，没有投影就没有可展示的列表行。
    """
    req = request or {}
    if protocol == "tcp":
        host = str(req.get("host") or "").strip()
        port = req.get("port")
        if not host or not isinstance(port, (int, str)) or str(port).strip() == "":
            raise ProtocolSpecError("TCP 接口缺少 host/port，无法生成展示标识")
        return "TCP", (host + ":" + str(port))[:500]
    if protocol == "sql":
        ds = str(req.get("data_source") or "").strip()
        if not ds:
            raise ProtocolSpecError("SQL 接口缺少数据源，无法生成展示标识")
        return "SQL", ds[:500]
    # 未上线的协议即使被绕过写入，也给出稳定投影；执行侧仍会拒绝。
    if protocol == "dubbo":
        iface = str(req.get("interface") or "").strip()
        method = str(req.get("method") or "").strip()
        if iface and method:
            return "DUBBO", (iface + "#" + method)[:500]
        return "DUBBO", iface[:500]
    if protocol == "websocket":
        return "WS", str(req.get("url") or "")[:500]
    if protocol == "mqtt":
        # 与 SSH 同口径：broker 地址与凭据都在环境段，请求里只有连接 id。
        # 投影用「连接 id + topic」——topic 是这类接口的业务标识，id 是它落在哪个 broker。
        conn_id = str(req.get("connection") or "").strip()
        if not conn_id:
            raise ProtocolSpecError("MQTT 接口缺少连接，无法生成展示标识")
        topic = str(req.get("topic") or "").strip()
        return "MQTT", (conn_id + (" " + topic if topic else ""))[:500]
    if protocol == "amqp":
        conn_id = str(req.get("connection") or "").strip()
        if not conn_id:
            raise ProtocolSpecError("AMQP 接口缺少连接，无法生成展示标识")
        queue = str(req.get("queue") or "").strip()
        exchange = str(req.get("exchange") or "").strip()
        routing_key = str(req.get("routing_key") or "").strip()
        target = queue or ((exchange or "default") + "/" + routing_key).rstrip("/")
        return "AMQP", (conn_id + (" " + target if target else ""))[:500]
    if protocol == "ssh":
        # D402 落地时把凭据挪进了环境段：请求里只有连接 id（同 SQL 的 data_source），
        # 所以列表行投影就是那个 id——用 host/user 拼投影会让「同一台机两种写法」看起来是两个接口。
        return "SSH", str(req.get("connection") or "")[:500]
    raise ProtocolSpecError("上下文协议无法派生展示标识：" + repr(protocol))
