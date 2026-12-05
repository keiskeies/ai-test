"""各协议请求对象的写侧校验（D399；本批 HTTP/TCP/SQL）。

HTTP 仍用 `schemas.RequestObject`（一行不改）；这里只新增 TCP/SQL 的 Pydantic 模型，
字段名与场景 `sql_request`/`tcp_request` 步骤逐字一致——执行器共用同一份配置语义，
避免「接口里叫 A、场景里叫 B」。
"""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from app.modules.api_test.schemas import (
    Assertion,
    CaseOverlay,
    RequestObject,
    check_placeholders_deep,
)

TCP_ENCODINGS = ("utf-8", "hex", "base64")
TCP_READ_MODES = ("one", "until_close", "bytes")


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
    raise ValueError("协议 " + protocol + " 的用例覆盖层校验尚未实现")
