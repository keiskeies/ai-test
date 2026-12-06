"""各协议请求对象的写侧校验（D399 TCP/SQL；D400 WS；D402 SSH；D404/D405 MQTT/AMQP；D406 Dubbo）。

HTTP 仍用 `schemas.RequestObject`（一行不改）；这里只新增非 HTTP 协议的 Pydantic 模型，
字段名与场景 `*_request` 步骤逐字一致——执行器共用同一份配置语义，
避免「接口里叫 A、场景里叫 B」。
"""
from __future__ import annotations

import base64
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.modules.api_test.schemas import (
    Assertion,
    CaseOverlay,
    Pair,
    RequestObject,
    check_pairs,
    check_placeholders_deep,
)

TCP_ENCODINGS = ("utf-8", "hex", "base64")
TCP_READ_MODES = ("one", "until_close", "bytes")
WS_RECEIVE_MODES = ("first", "count", "until_close")
SSH_KNOWN_HOSTS = ("strict", "ignore")


def _check_port(v: int | str) -> int | str:
    """port 弱校验：整数 1..65535，或含 `${` 的占位符串（执行期渲染后再转 int）。"""
    if isinstance(v, str):
        text = v.strip()
        if not text:
            raise ValueError("port 不能为空")
        if "${" not in text:
            try:
                value = int(text)
            except ValueError as exc:
                raise ValueError("port 必须是 1..65535 的整数或 ${变量}，收到 " + repr(v)) from exc
            if not 1 <= value <= 65535:
                raise ValueError("port 必须在 1..65535 之间，收到 " + text)
        return v
    if not 1 <= v <= 65535:
        raise ValueError("port 必须在 1..65535 之间，收到 " + str(v))
    return v


class TcpRequest(BaseModel):
    """TCP 请求配置（明文；TLS 与环境选项沿用环境 tcp 段）。"""

    host: str = Field(min_length=1, max_length=255)
    # 允许 ${var} 形式，执行期渲染后再转 int；写侧只做「整数或占位符」的弱校验
    port: int | str
    payload: str = ""
    encoding: Literal["utf-8", "hex", "base64"] = "utf-8"
    read_mode: Literal["one", "until_close", "bytes"] = "one"
    read_bytes: int | None = Field(default=None, ge=1, le=10 * 1024 * 1024)
    max_bytes: int = Field(default=65536, ge=1, le=10 * 1024 * 1024)
    connect_timeout_ms: int = Field(default=5000, ge=1, le=600000)
    read_timeout_ms: int = Field(default=5000, ge=1, le=600000)
    assertions: list[Assertion] = []

    @model_validator(mode="after")
    def _port_shape(self) -> TcpRequest:
        _check_port(self.port)
        if self.read_mode == "bytes" and self.read_bytes is None:
            raise ValueError("read_mode=bytes 时必须填写 read_bytes（要读多少字节）")
        return self

    @model_validator(mode="after")
    def _placeholders_renderable(self) -> TcpRequest:
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="request")
        return self


class SqlRequest(BaseModel):
    """SQL 请求配置：数据源引用环境 `databases[].id`，参数走命名绑定。"""

    data_source: str = Field(min_length=1, max_length=64)
    sql: str = Field(min_length=1, max_length=100000)
    params: dict[str, Any] = {}
    max_rows: int = Field(default=1000, ge=1, le=100000)
    timeout_ms: int = Field(default=10000, ge=1, le=600000)
    commit: bool = True
    assertions: list[Assertion] = []

    @model_validator(mode="after")
    def _placeholders_renderable(self) -> SqlRequest:
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="request")
        return self


class WsReceive(BaseModel):
    """收帧策略：first=收一帧就返回；count=收够 N 帧；until_close=收到对端关闭或读超时。"""

    model_config = ConfigDict(extra="forbid")

    mode: Literal["first", "count", "until_close"] = "first"
    count: int | None = Field(default=None, ge=1, le=1000)
    timeout_ms: int = Field(default=5000, ge=1, le=600000)

    @model_validator(mode="after")
    def _count_required(self) -> WsReceive:
        if self.mode == "count" and self.count is None:
            raise ValueError("receive.mode=count 时必须填写 count（要收几帧）")
        return self


class WsRequest(BaseModel):
    """WebSocket 请求配置。

    只描述「这一次往返」：url / 头 / 子协议 / 发一帧 / 怎么收 / 收完关不关。
    `verify_tls` 与建连超时**不在请求里**，在环境 `ws` 段——同一份信任策略挂在两个地方
    就是两套真相（同 domains 之于 HTTP）。
    """

    # extra="forbid"：把 method/body 这类 HTTP 键写进 WS 请求必须当场 422。
    # TCP/SQL 两个既有模型是 ignore（历史口径，本次不动它们），新协议不再沿用。
    model_config = ConfigDict(extra="forbid")

    url: str = Field(min_length=1, max_length=2000)
    headers: list[Pair] = []
    subprotocols: list[str] = []
    send: str = ""
    receive: WsReceive = WsReceive()
    close_after: bool = True
    assertions: list[Assertion] = []

    @field_validator("headers", mode="after")
    @classmethod
    def _pairs(cls, v: list[Pair]) -> list[Pair]:
        return check_pairs(v)

    @model_validator(mode="after")
    def _url_scheme(self) -> WsRequest:
        if not self.url.startswith(("ws://", "wss://")):
            raise ValueError("url 必须以 ws:// 或 wss:// 开头，收到 " + repr(self.url))
        return self

    @model_validator(mode="after")
    def _placeholders_renderable(self) -> WsRequest:
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="request")
        return self


class SshPty(BaseModel):
    """PTY 分配：命令要读终端行为（分页、颜色、交互提示）时才开。"""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    term: str = Field(default="xterm", min_length=1, max_length=64)
    cols: int = Field(default=80, ge=1, le=1000)
    rows: int = Field(default=24, ge=1, le=1000)

    @model_validator(mode="after")
    def _ptyless_ok(self) -> SshPty:
        # term 只在 enabled 时有意义；不启用却填了 term 不算错（保留用户草稿）
        return self


class SshRequest(BaseModel):
    """SSH 请求配置。

    `connection` 只写**环境连接 id**（`env.ssh.connections[].id`）——主机/用户名/口令/私钥
    全部留在环境段由服务端加密，请求 JSON 里不出现任何凭据（它会被复制到用例、导出、报告）。
    """

    model_config = ConfigDict(extra="forbid")

    connection: str = Field(min_length=1, max_length=64)
    command: str = Field(min_length=1, max_length=100000)
    pty: SshPty = SshPty()
    timeout_ms: int = Field(default=30000, ge=1, le=600000)
    read_until: str | None = Field(default=None, max_length=500)
    assertions: list[Assertion] = []

    @model_validator(mode="after")
    def _placeholders_renderable(self) -> SshRequest:
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="request")
        return self


class MqttWait(BaseModel):
    """等消息的预算。零消息 = error（不是「通过」），文案要能区分「等到超时」与「连不上」。"""

    model_config = ConfigDict(extra="forbid")

    timeout_ms: int = Field(default=5000, ge=1, le=600000)


class MqttRequest(BaseModel):
    """MQTT 请求配置。`connection` 只写**环境连接 id**（主机/口令在环境段加密，同 SSH）。

    请求 JSON 会被复制到用例、导出与报告，凭据写进来即 422。
    """

    model_config = ConfigDict(extra="forbid")

    connection: str = Field(min_length=1, max_length=64)
    operation: Literal["publish", "subscribe_once"]
    topic: str = Field(min_length=1, max_length=500)
    qos: Literal[0, 1, 2] = 0
    retain: bool = False
    payload: str = Field(default="", max_length=10 * 1024 * 1024)
    payload_encoding: Literal["utf-8", "hex", "base64"] = "utf-8"
    wait: MqttWait = MqttWait()
    assertions: list[Assertion] = []

    @model_validator(mode="after")
    def _topic_and_payload(self) -> MqttRequest:
        if self.operation == "publish" and ("+" in self.topic or "#" in self.topic):
            raise ValueError("publish 的 topic 不能含通配符 + / #（只有订阅允许）")
        # 编码合法性只在「没有 ${变量}」时判：模板要等渲染后才知道内容，
        # 这里判死会让「payload=${hex_body}」这种正常用法 422。
        if self.payload and "${" not in self.payload and self.payload_encoding != "utf-8":
            try:
                if self.payload_encoding == "hex":
                    bytes.fromhex(self.payload.strip())
                else:
                    base64.b64decode(self.payload, validate=True)
            except (ValueError, TypeError) as exc:
                raise ValueError("payload 不是合法的 " + self.payload_encoding
                                 + "：" + str(exc)[:120]) from exc
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="request")
        return self


class AmqpWait(BaseModel):
    model_config = ConfigDict(extra="forbid")

    timeout_ms: int = Field(default=5000, ge=1, le=600000)


class AmqpProperties(BaseModel):
    """消息属性（只收常用四件；headers 是 str→str 的 AMQP table 子集）。"""

    model_config = ConfigDict(extra="forbid")

    content_type: str = Field(default="text/plain", max_length=255)
    headers: dict[str, str] = {}
    correlation_id: str | None = Field(default=None, max_length=255)
    reply_to: str | None = Field(default=None, max_length=255)


class AmqpDeclare(BaseModel):
    """拓扑声明：默认关。开着才会在 broker 上建交换机/队列并绑定。"""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    exchange_type: Literal["direct", "fanout", "topic", "headers"] = "direct"
    exchange_durable: bool = True
    queue_durable: bool = True
    bind: bool = True


class AmqpRequest(BaseModel):
    """AMQP 0-9-1 请求配置。`connection` 只写环境连接 id（凭据在环境段）。"""

    model_config = ConfigDict(extra="forbid")

    connection: str = Field(min_length=1, max_length=64)
    operation: Literal["publish", "get"]
    exchange: str = Field(default="", max_length=255)
    routing_key: str = Field(default="", max_length=255)
    queue: str = Field(default="", max_length=255)
    declare: AmqpDeclare = AmqpDeclare()
    payload: str = Field(default="", max_length=10 * 1024 * 1024)
    properties: AmqpProperties = AmqpProperties()
    wait: AmqpWait = AmqpWait()
    assertions: list[Assertion] = []

    @model_validator(mode="after")
    def _routing_rules(self) -> AmqpRequest:
        # 默认交换机（exchange=""）按 routing_key == 队列名路由，所以 publish 必须有
        # routing_key；只有显式声明 fanout 交换机时，routing_key 才是无意义的。
        fanout = self.declare.enabled and self.exchange and self.declare.exchange_type == "fanout"
        if self.operation == "publish" and not self.routing_key and not fanout:
            raise ValueError("publish 需要 routing_key（默认交换机按队列名路由；"
                             "声明 fanout 交换机时可留空）")
        if self.operation == "get" and not self.queue:
            raise ValueError("get 需要 queue（要消费的队列名）")
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="request")
        return self


def _dubbo_registry_problem(value: str) -> str | None:
    """`registry` 只收两种形态：`dubbo://host:port` 或环境连接 id（本批不做注册中心）。"""
    text = value.strip()
    if not text:
        return "registry 不能为空"
    if "${" in text:  # 模板要等渲染后才知道，写侧不判死
        return None
    if "://" not in text:
        return None  # 环境连接 id
    scheme, rest = text.split("://", 1)
    if scheme.lower() != "dubbo":
        return ("registry 只支持直连 dubbo://host:port 或环境「Dubbo 连接」的 id，收到 "
                + scheme + "://（本批不支持 zookeeper / nacos 注册中心）")
    host_port = rest.split("/", 1)[0]
    if not host_port:
        return "registry 的 dubbo:// 后面缺少 host:port"
    if host_port.startswith("["):  # IPv6 字面量 [::1]:20880
        _, _, tail = host_port[1:].partition("]")
        port_text = tail[1:] if tail.startswith(":") else ""
    else:
        port_text = host_port.rsplit(":", 1)[1] if ":" in host_port else ""
    if port_text:
        if not port_text.isdigit():
            return "registry 里的端口不是整数：" + repr(port_text)
        if not 1 <= int(port_text) <= 65535:
            return "registry 里的端口必须在 1..65535 之间，收到 " + port_text
    return None


def _dubbo_interface_problem(value: str) -> str | None:
    """接口全名：拒绝「把 URL 贴进来」这类最常见的手误。"""
    text = value.strip()
    if not text:
        return "interface 不能为空"
    if "${" in text:
        return None
    if any(ch.isspace() for ch in text):
        return "interface 不能含空白：" + repr(value)
    if "://" in text or "/" in text:
        return ("interface 要填 Java 接口全名（如 com.example.DemoService），"
                "不是地址：" + repr(value))
    if "." not in text:
        return ("interface 要填带包名的全名（如 com.example.DemoService），收到 "
                + repr(value))
    return None


def _dubbo_types_problem(types: list[str]) -> str | None:
    """`parameter_types` 是 **java 类型名**；JVM 描述符是另一种东西，混进来就 422。"""
    for item in types:
        text = item.strip()
        if not text:
            return "parameter_types 里不能有空项"
        if "${" in text:
            continue
        if text.startswith("[") or (text.startswith("L") and text.endswith(";")):
            return ("parameter_types 要填 Java 类型名（java.lang.String / int / java.util.Map），"
                    "不是 JVM 描述符（" + text + "）")
    return None


class DubboRequest(BaseModel):
    """Dubbo 直连请求（泛化调用）。

    - `registry`：`dubbo://host:port` 或环境 `dubbo.connections[].id`。注册中心不在本批范围，
      写 `zookeeper://` / `nacos://` 当场 422。
    - `parameter_types`：java 类型名（不是 JVM 描述符），由执行器拼成 `$invoke` 调用。
    - `serialization`：只允许 `hessian2`（唯一被验证过的线格式）。
    - 凭据（token）只在环境连接段，请求 JSON 里不出现——它会被复制到用例/导出/报告。
    """

    model_config = ConfigDict(extra="forbid")

    registry: str = Field(min_length=1, max_length=500)
    interface: str = Field(min_length=1, max_length=500)
    service_version: str = Field(default="", max_length=64)
    group: str = Field(default="", max_length=128)
    method: str = Field(min_length=1, max_length=200)
    parameter_types: list[str] = []
    args: list[Any] = []
    attachments: dict[str, str] = {}
    timeout_ms: int = Field(default=5000, ge=1, le=600000)
    serialization: Literal["hessian2"] = "hessian2"
    assertions: list[Assertion] = []

    @model_validator(mode="after")
    def _shape(self) -> DubboRequest:
        problem = (_dubbo_registry_problem(self.registry)
                   or _dubbo_interface_problem(self.interface)
                   or _dubbo_types_problem(self.parameter_types))
        if problem:
            raise ValueError(problem)
        if len(self.args) != len(self.parameter_types):
            raise ValueError(
                "args 有 " + str(len(self.args)) + " 个，parameter_types 有 "
                + str(len(self.parameter_types)) + " 个，两者必须一一对应")
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="request")
        return self


def normalize_request(protocol: str, raw: dict[str, Any] | None) -> dict[str, Any] | None:
    """按协议校验并标准化 request JSON；None = 无请求（仅 HTTP 草稿允许）。

    失败抛 ValueError（含 Pydantic 的 ValidationError，它是 ValueError 子类），
    由 service 折成 422 人话；HTTP 的落库形状仍是 `exclude_none=True`，逐字不变。
    """
    if raw is None:
        return None
    if protocol == "http":
        return RequestObject.model_validate(raw).model_dump(mode="json", exclude_none=True)
    if protocol == "tcp":
        return TcpRequest.model_validate(raw).model_dump(mode="json", exclude_none=True)
    if protocol == "sql":
        return SqlRequest.model_validate(raw).model_dump(mode="json", exclude_none=True)
    if protocol == "websocket":
        return WsRequest.model_validate(raw).model_dump(mode="json", exclude_none=True)
    if protocol == "ssh":
        return SshRequest.model_validate(raw).model_dump(mode="json", exclude_none=True)
    if protocol == "mqtt":
        return MqttRequest.model_validate(raw).model_dump(mode="json", exclude_none=True)
    if protocol == "amqp":
        return AmqpRequest.model_validate(raw).model_dump(mode="json", exclude_none=True)
    if protocol == "dubbo":
        return DubboRequest.model_validate(raw).model_dump(mode="json", exclude_none=True)
    raise ValueError("协议 " + protocol + " 的请求校验尚未实现")


class TcpOverlay(BaseModel):
    """TCP 用例覆盖层：全部可选，缺省键 = 继承定义。

    合并后的完整请求仍要过 `TcpRequest`（执行前由 run_protocol 再验一次），
    所以这里不判跨字段约束（如 read_mode=bytes 需 read_bytes——那条可能来自定义）。
    extra="forbid"：覆盖层写错键名必须当场 422，不能静默丢掉。
    """

    model_config = ConfigDict(extra="forbid")

    host: str | None = Field(default=None, min_length=1, max_length=255)
    port: int | str | None = None
    payload: str | None = None
    encoding: Literal["utf-8", "hex", "base64"] | None = None
    read_mode: Literal["one", "until_close", "bytes"] | None = None
    read_bytes: int | None = Field(default=None, ge=1, le=10 * 1024 * 1024)
    max_bytes: int | None = Field(default=None, ge=1, le=10 * 1024 * 1024)
    connect_timeout_ms: int | None = Field(default=None, ge=1, le=600000)
    read_timeout_ms: int | None = Field(default=None, ge=1, le=600000)

    @field_validator("port")
    @classmethod
    def _port_shape(cls, v: int | str | None) -> int | str | None:
        return None if v is None else _check_port(v)

    @model_validator(mode="after")
    def _placeholders_renderable(self) -> TcpOverlay:
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="overlay")
        return self


class SqlOverlay(BaseModel):
    """SQL 用例覆盖层：全部可选，缺省键 = 继承定义。"""

    model_config = ConfigDict(extra="forbid")

    data_source: str | None = Field(default=None, min_length=1, max_length=64)
    sql: str | None = Field(default=None, min_length=1, max_length=100000)
    params: dict[str, Any] | None = None
    max_rows: int | None = Field(default=None, ge=1, le=100000)
    timeout_ms: int | None = Field(default=None, ge=1, le=600000)
    commit: bool | None = None

    @model_validator(mode="after")
    def _placeholders_renderable(self) -> SqlOverlay:
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="overlay")
        return self


class WsOverlay(BaseModel):
    """WebSocket 用例覆盖层：全部可选，缺省键 = 继承定义。

    `receive` 整对象替换（不做深合并）——与 protocol_specs 里「嵌套对象整键覆盖」同一口径；
    只改超时却要连带重写 mode 是刻意的：半合并会让「定义收 3 帧、用例只改超时」这种
    组合的含义靠猜。
    """

    model_config = ConfigDict(extra="forbid")

    url: str | None = Field(default=None, min_length=1, max_length=2000)
    headers: list[Pair] | None = None
    subprotocols: list[str] | None = None
    send: str | None = None
    receive: WsReceive | None = None
    close_after: bool | None = None

    @field_validator("headers", mode="after")
    @classmethod
    def _pairs(cls, v: list[Pair] | None) -> list[Pair] | None:
        return None if v is None else check_pairs(v)

    @field_validator("url")
    @classmethod
    def _url_scheme(cls, v: str | None) -> str | None:
        if v is None:
            return None
        if not v.startswith(("ws://", "wss://")):
            raise ValueError("url 必须以 ws:// 或 wss:// 开头，收到 " + repr(v))
        return v

    @model_validator(mode="after")
    def _placeholders_renderable(self) -> WsOverlay:
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="overlay")
        return self


class SshOverlay(BaseModel):
    """SSH 用例覆盖层：`pty` 整对象替换（与 receive 同口径），其余逐键。"""

    model_config = ConfigDict(extra="forbid")

    connection: str | None = Field(default=None, min_length=1, max_length=64)
    command: str | None = Field(default=None, min_length=1, max_length=100000)
    pty: SshPty | None = None
    timeout_ms: int | None = Field(default=None, ge=1, le=600000)
    read_until: str | None = Field(default=None, max_length=500)

    @model_validator(mode="after")
    def _placeholders_renderable(self) -> SshOverlay:
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="overlay")
        return self


class MqttOverlay(BaseModel):
    """MQTT 用例覆盖层：`wait` 整对象替换（与 receive/pty 同口径），其余逐键。"""

    model_config = ConfigDict(extra="forbid")

    connection: str | None = Field(default=None, min_length=1, max_length=64)
    operation: Literal["publish", "subscribe_once"] | None = None
    topic: str | None = Field(default=None, min_length=1, max_length=500)
    qos: Literal[0, 1, 2] | None = None
    retain: bool | None = None
    payload: str | None = Field(default=None, max_length=10 * 1024 * 1024)
    payload_encoding: Literal["utf-8", "hex", "base64"] | None = None
    wait: MqttWait | None = None

    @model_validator(mode="after")
    def _placeholders_renderable(self) -> MqttOverlay:
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="overlay")
        return self


class AmqpOverlay(BaseModel):
    """AMQP 用例覆盖层：`declare` / `properties` / `wait` 整对象替换，其余逐键。"""

    model_config = ConfigDict(extra="forbid")

    connection: str | None = Field(default=None, min_length=1, max_length=64)
    operation: Literal["publish", "get"] | None = None
    exchange: str | None = Field(default=None, max_length=255)
    routing_key: str | None = Field(default=None, max_length=255)
    queue: str | None = Field(default=None, max_length=255)
    declare: AmqpDeclare | None = None
    payload: str | None = Field(default=None, max_length=10 * 1024 * 1024)
    properties: AmqpProperties | None = None
    wait: AmqpWait | None = None

    @model_validator(mode="after")
    def _placeholders_renderable(self) -> AmqpOverlay:
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="overlay")
        return self


class DubboOverlay(BaseModel):
    """Dubbo 用例覆盖层：全部可选，缺省键 = 继承定义。

    不判 `args` 与 `parameter_types` 的个数对应——那一半可能来自定义（覆盖层只改方法名
    是常见用法）；合并后的完整请求仍要过 `DubboRequest`，那里才判。
    """

    model_config = ConfigDict(extra="forbid")

    registry: str | None = Field(default=None, min_length=1, max_length=500)
    interface: str | None = Field(default=None, min_length=1, max_length=500)
    service_version: str | None = Field(default=None, max_length=64)
    group: str | None = Field(default=None, max_length=128)
    method: str | None = Field(default=None, min_length=1, max_length=200)
    parameter_types: list[str] | None = None
    args: list[Any] | None = None
    attachments: dict[str, str] | None = None
    timeout_ms: int | None = Field(default=None, ge=1, le=600000)
    serialization: Literal["hessian2"] | None = None

    @model_validator(mode="after")
    def _shape(self) -> DubboOverlay:
        problem = None
        if self.registry is not None:
            problem = _dubbo_registry_problem(self.registry)
        if problem is None and self.interface is not None:
            problem = _dubbo_interface_problem(self.interface)
        if problem is None and self.parameter_types is not None:
            problem = _dubbo_types_problem(self.parameter_types)
        if problem:
            raise ValueError(problem)
        check_placeholders_deep(self.model_dump(mode="json", exclude_none=True), where="overlay")
        return self


def normalize_overlay(protocol: str, raw: dict[str, Any] | None) -> dict[str, Any] | None:
    """用例覆盖层的按协议校验（None 透传 = 不动覆盖层，与历史口径一致）。"""
    if raw is None:
        return None
    if protocol == "http":
        # HTTP 覆盖层的落库形状逐字不变（CaseOverlay 的 exclude_none 口径；空对象 = None）
        return CaseOverlay.model_validate(raw).model_dump(mode="json", exclude_none=True) or None
    if protocol == "tcp":
        return TcpOverlay.model_validate(raw).model_dump(mode="json", exclude_none=True) or None
    if protocol == "sql":
        return SqlOverlay.model_validate(raw).model_dump(mode="json", exclude_none=True) or None
    if protocol == "websocket":
        return WsOverlay.model_validate(raw).model_dump(mode="json", exclude_none=True) or None
    if protocol == "ssh":
        return SshOverlay.model_validate(raw).model_dump(mode="json", exclude_none=True) or None
    if protocol == "mqtt":
        return MqttOverlay.model_validate(raw).model_dump(mode="json", exclude_none=True) or None
    if protocol == "amqp":
        return AmqpOverlay.model_validate(raw).model_dump(mode="json", exclude_none=True) or None
    if protocol == "dubbo":
        return DubboOverlay.model_validate(raw).model_dump(mode="json", exclude_none=True) or None
    raise ValueError("协议 " + protocol + " 的用例覆盖层校验尚未实现")
