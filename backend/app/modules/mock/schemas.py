"""Mock schemas（D201）。"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, Field, model_validator

_METHOD_PATTERN = "^(GET|POST|PUT|PATCH|DELETE|ANY)$"
_MATCH_PATTERN = "^(exact|prefix|regex)$"

# D357：入站请求维度匹配条件。形状 {"headers": {k: v}, "params": {k: v}}；两个键都可省，
# 空对象/None 等价于「不要求请求维度」，退化成纯方法+路径匹配。
_MATCH_REQ_KEYS = {"headers", "params"}


def _check_match_req(req: dict | None) -> dict | None:
    """边界校验（用户输入）：非空时必须是指向标量的 dict，且只认 headers/params 两个键。

    这里只在系统边界拦「明显不是这个形状」的输入（塞了 list、塞了未知键、子项不是 dict），
    不替调用方猜语义——语义判据在 match_rule，不在这里。
    """
    if req is None:
        return None
    if not isinstance(req, dict) or not req:
        return None
    unknown = set(req) - _MATCH_REQ_KEYS
    if unknown:
        raise ValueError("match_req 只认 headers / params 两个键")
    for k in ("headers", "params"):
        sub = req.get(k)
        if sub is not None:
            if not isinstance(sub, dict):
                raise ValueError("match_req." + k + " 必须是对象（键→值）")
            for vv in sub.values():
                if isinstance(vv, (dict, list)):
                    raise ValueError("match_req." + k + " 的值必须是标量")
    return req


def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


class ServiceListIn(BaseModel):
    project_id: str


class ServiceGetIn(BaseModel):
    project_id: str
    service_id: str


class ServiceCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)
    enabled: bool = True


class ServiceUpdateIn(BaseModel):
    project_id: str
    service_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = Field(default=None, max_length=1000)
    enabled: bool | None = None


class ServiceDeleteIn(BaseModel):
    project_id: str
    service_id: str


class ServiceOut(BaseModel):
    id: str
    project_id: str
    name: str
    description: str | None = None
    enabled: bool = True
    rule_count: int = 0
    mock_base: str = ""
    created_at: str | None = None
    updated_at: str | None = None


class ServiceListOut(BaseModel):
    items: list[ServiceOut] = []


class RuleListIn(BaseModel):
    project_id: str
    service_id: str
    # D241：规则列表高级搜索条件组（JSON 串，形状见 shared/filters.py）；与
    # project+service 作用域并行 AND，条件只在本服务的规则里筛。
    filter: str | None = None


class RuleGetIn(BaseModel):
    project_id: str
    rule_id: str


class RuleCreateIn(BaseModel):
    project_id: str
    service_id: str
    name: str = Field(min_length=1, max_length=200)
    method: str = Field(default="GET", pattern=_METHOD_PATTERN)
    path: str = Field(min_length=1, max_length=500)
    match_type: str = Field(default="exact", pattern=_MATCH_PATTERN)
    status_code: int = Field(default=200, ge=100, le=599)
    headers: dict[str, str] | None = None
    body: str | None = Field(default=None, max_length=200_000)
    match_req: dict[str, Any] | None = None
    delay_ms: int = Field(default=0, ge=0, le=5000)
    priority: int = 0
    enabled: bool = True

    @model_validator(mode="after")
    def _path(self) -> RuleCreateIn:
        if self.match_type != "regex" and not self.path.startswith("/"):
            raise ValueError("路径必须以 / 开头")
        self.match_req = _check_match_req(self.match_req)
        return self


class RuleUpdateIn(BaseModel):
    project_id: str
    rule_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    method: str | None = Field(default=None, pattern=_METHOD_PATTERN)
    path: str | None = Field(default=None, min_length=1, max_length=500)
    match_type: str | None = Field(default=None, pattern=_MATCH_PATTERN)
    status_code: int | None = Field(default=None, ge=100, le=599)
    headers: dict[str, str] | None = None
    body: str | None = Field(default=None, max_length=200_000)
    match_req: dict[str, Any] | None = None
    delay_ms: int | None = Field(default=None, ge=0, le=5000)
    priority: int | None = None
    enabled: bool | None = None

    @model_validator(mode="after")
    def _path(self) -> RuleUpdateIn:
        if self.path is not None and self.match_type != "regex" and not self.path.startswith("/"):
            raise ValueError("路径必须以 / 开头")
        self.match_req = _check_match_req(self.match_req)
        return self


class RuleDeleteIn(BaseModel):
    project_id: str
    rule_id: str


class RuleOut(BaseModel):
    id: str
    project_id: str
    service_id: str
    name: str
    method: str
    path: str
    match_type: str
    status_code: int
    headers: dict[str, Any] | None = None
    body: str | None = None
    match_req: dict[str, Any] | None = None
    delay_ms: int = 0
    priority: int = 0
    enabled: bool = True
    created_at: str | None = None
    updated_at: str | None = None


class RuleListOut(BaseModel):
    items: list[RuleOut] = []


class RuleTestIn(BaseModel):
    project_id: str
    service_id: str
    method: str = Field(pattern=_METHOD_PATTERN)
    path: str = Field(min_length=1, max_length=500)
    # D357：试匹配时可选带上入站请求维度，验「这条请求会命中哪条带条件的规则」。
    req_headers: dict[str, str] | None = None
    req_params: dict[str, str] | None = None


class RuleTestOut(BaseModel):
    matched: bool
    rule: RuleOut | None = None
