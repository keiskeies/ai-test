"""Mock schemas（D201 + 0127 P0-1 扩展）。

0127 扩展（全部可空/带默认，老请求原样可用）：
- 请求条件：`match_rules`（多位置条件链）+ `match_all`（AND/OR），旧 `match_req` 保留；
  `request_body_schema` 存请求体 JSON Schema。
- 响应：`body_type`（raw/json/xml/from_api/json_schema）、`body_schema`、`from_api_id`、
  `rsp_encode`（utf-8/base64）、`variables`（响应变量）、`script`（后置脚本正文）。
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

from app.modules.mock.render import (
    LOCATIONS,
    MATCH_RANGES,
    MAX_SCRIPT_CHARS,
    RESPONSE_BODY_TYPES,
    RSP_ENCODES,
    VAR_TYPES,
)

_METHOD_PATTERN = "^(GET|POST|PUT|PATCH|DELETE|ANY)$"
_MATCH_PATTERN = "^(exact|prefix|regex)$"

# D357：入站请求维度匹配条件。形状 {"headers": {k: v}, "params": {k: v},"rest": {..},"body":..}；
# 键都可省，空对象/None 等价于「不要求请求维度」，退化成纯方法+路径匹配。
_MATCH_REQ_KEYS = {"headers", "params", "rest", "body"}


def _check_match_req(req: dict | None) -> dict | None:
    """边界校验（用户输入）：非空时必须是指向标量的 dict，且只认 headers/params/rest/body。

    body 允许标量或对象（JSON 匹配用），其余键要求标量（同 D357 口径）。
    """
    if req is None:
        return None
    if not isinstance(req, dict) or not req:
        return None
    unknown = set(req) - _MATCH_REQ_KEYS
    if unknown:
        raise ValueError("match_req 只认 headers / params / rest / body")
    for k in ("headers", "params", "rest"):
        sub = req.get(k)
        if sub is not None:
            if not isinstance(sub, dict):
                raise ValueError("match_req." + k + " 必须是对象（键→值）")
            for vv in sub.values():
                if isinstance(vv, (dict, list)):
                    raise ValueError("match_req." + k + " 的值必须是标量")
    body = req.get("body")
    if body is not None and not isinstance(body, (dict, list, str, int, float, bool)):
        raise ValueError("match_req.body 必须是标量或 JSON 对象/数组")
    return req


def _check_conditions(raw: list | None) -> list | None:
    """请求条件链校验（P0-1）。允许传 dict 形状（前端/旧数据）或 pydantic 模型。"""
    if raw is None:
        return None
    if not isinstance(raw, list):
        raise ValueError("match_rules 必须是数组")
    out: list[dict[str, Any]] = []
    for i, item in enumerate(raw):
        if hasattr(item, "model_dump"):
            item = item.model_dump(exclude_none=True)
        if not isinstance(item, dict):
            raise ValueError(f"match_rules[{i}] 必须是对象")
        loc = str(item.get("location") or "query")
        rng = str(item.get("match_range") or "eq")
        if loc not in LOCATIONS:
            raise ValueError(f"match_rules[{i}].location 只能是 " + "/".join(LOCATIONS))
        if rng not in MATCH_RANGES:
            raise ValueError(f"match_rules[{i}].match_range 只能是 " + "/".join(MATCH_RANGES))
        key = str(item.get("key") or item.get("name") or "").strip()
        if not key:
            raise ValueError(f"match_rules[{i}] 缺少 key（头名/参数名/路径参数名/JSON 路径）")
        typ = str(item.get("type") or "text")
        if typ not in VAR_TYPES:
            raise ValueError(f"match_rules[{i}].type 只能是 " + "/".join(VAR_TYPES))
        out.append({
            "location": loc, "key": key, "match_range": rng,
            "value": "" if item.get("value") is None else str(item.get("value")),
            "type": typ,
            "description": str(item.get("description") or ""),
        })
    return out or None


def _check_variables(raw: list | None) -> list | None:
    """响应变量表校验（P0-1）。"""
    if raw is None:
        return None
    if not isinstance(raw, list):
        raise ValueError("variables 必须是数组")
    out: list[dict[str, Any]] = []
    for i, item in enumerate(raw):
        if hasattr(item, "model_dump"):
            item = item.model_dump(exclude_none=True)
        if not isinstance(item, dict):
            raise ValueError(f"variables[{i}] 必须是对象")
        name = str(item.get("name") or "").strip()
        if not name:
            raise ValueError(f"variables[{i}] 缺少 name")
        if len(name) > 100:
            raise ValueError(f"variables[{i}].name 最长 100 字")
        rng = str(item.get("range_type") or "")
        if rng and rng not in MATCH_RANGES:
            raise ValueError(f"variables[{i}].range_type 只能是 " + "/".join(MATCH_RANGES))
        typ = str(item.get("type") or "text")
        if typ not in VAR_TYPES:
            raise ValueError(f"variables[{i}].type 只能是 " + "/".join(VAR_TYPES))
        out.append({
            "name": name,
            "value": "" if item.get("value") is None else str(item.get("value")),
            "range_type": rng,
            "type": typ,
            "description": str(item.get("description") or ""),
        })
    return out or None


def _check_schema(raw: dict | None, what: str) -> dict | None:
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise ValueError(what + " 必须是 JSON Schema 对象")
    if "type" not in raw and "properties" not in raw and "anyOf" not in raw and \
            "oneOf" not in raw and "$ref" not in raw:
        raise ValueError(what + " 至少要有 type/properties/anyOf/oneOf 之一")
    return raw


class MockCondition(BaseModel):
    location: str = Field(default="query", pattern="^(header|query|rest|body)$")
    key: str = Field(min_length=1, max_length=200)
    match_range: str = Field(default="eq", pattern="^(" + "|".join(MATCH_RANGES) + ")$")
    value: str = Field(default="", max_length=4000)
    type: str = Field(default="text", pattern="^(text|json|file)$")
    description: str = Field(default="", max_length=200)


class MockVariable(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    value: str = Field(default="", max_length=4000)
    range_type: str = Field(default="", pattern="^$|^(" + "|".join(MATCH_RANGES) + ")$")
    type: str = Field(default="text", pattern="^(text|json|file)$")
    description: str = Field(default="", max_length=200)


class MockResponseOut(BaseModel):
    """试匹配/单规则测试回执里渲染后的响应（P0-1：Mock 测试不只是命中了哪条，而是回了什么）。"""

    status_code: int = 200
    headers: dict[str, str] = {}
    body: str = ""
    body_type: str = "raw"
    encode: str = "utf-8"
    media_type: str = "text/plain"
    notes: list[str] = []
    console: list[str] = []
    variables: dict[str, str] = {}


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
    # ── 0127 P0-1 ──
    match_rules: list[MockCondition] | None = None
    match_all: bool = True
    request_body_schema: dict[str, Any] | None = None
    body_type: Literal["raw", "json", "xml", "from_api", "json_schema"] = "raw"
    body_schema: dict[str, Any] | None = None
    from_api_id: str | None = Field(default=None, max_length=36)
    rsp_encode: Literal["utf-8", "base64"] = "utf-8"
    variables: list[MockVariable] | None = None
    script: str | None = Field(default=None, max_length=MAX_SCRIPT_CHARS)

    @field_validator("body_type")
    @classmethod
    def _bt(cls, v: str) -> str:
        if v not in RESPONSE_BODY_TYPES:
            raise ValueError("body_type 只能是 " + "/".join(RESPONSE_BODY_TYPES))
        return v

    @field_validator("rsp_encode")
    @classmethod
    def _enc(cls, v: str) -> str:
        if v not in RSP_ENCODES:
            raise ValueError("rsp_encode 只能是 " + "/".join(RSP_ENCODES))
        return v

    @model_validator(mode="after")
    def _path(self) -> RuleCreateIn:
        if self.match_type != "regex" and not self.path.startswith("/"):
            raise ValueError("路径必须以 / 开头")
        self.match_req = _check_match_req(self.match_req)
        raw_rules = _check_conditions([c.model_dump() for c in self.match_rules]
                                      if self.match_rules is not None else None)
        self.match_rules = [MockCondition(**c) for c in raw_rules] if raw_rules else None
        raw_vars = _check_variables([v.model_dump() for v in self.variables]
                                    if self.variables is not None else None)
        self.variables = [MockVariable(**v) for v in raw_vars] if raw_vars else None
        self.request_body_schema = _check_schema(self.request_body_schema, "request_body_schema")
        self.body_schema = _check_schema(self.body_schema, "body_schema")
        if self.body_type == "from_api" and not (self.from_api_id or "").strip():
            raise ValueError("body_type=from_api 时必须指定 from_api_id（跟随哪个接口定义的响应示例）")
        if self.body_type == "json_schema" and self.body_schema is None:
            raise ValueError("body_type=json_schema 时必须填 body_schema")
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
    # ── 0127 P0-1（None = 不改；用 *_set 才能清空）──
    match_rules: list[MockCondition] | None = None
    match_all: bool | None = None
    request_body_schema: dict[str, Any] | None = None
    body_type: Literal["raw", "json", "xml", "from_api", "json_schema"] | None = None
    body_schema: dict[str, Any] | None = None
    from_api_id: str | None = Field(default=None, max_length=36)
    rsp_encode: Literal["utf-8", "base64"] | None = None
    variables: list[MockVariable] | None = None
    script: str | None = Field(default=None, max_length=MAX_SCRIPT_CHARS)
    # 显式清空位（None 是「不改」，要清空 JSON 列得给 true）
    match_rules_clear: bool = False
    variables_clear: bool = False
    script_clear: bool = False
    body_schema_clear: bool = False
    request_body_schema_clear: bool = False
    from_api_id_clear: bool = False

    @model_validator(mode="after")
    def _path(self) -> RuleUpdateIn:
        if self.path is not None and self.match_type != "regex" and not self.path.startswith("/"):
            raise ValueError("路径必须以 / 开头")
        self.match_req = _check_match_req(self.match_req)
        if self.match_rules is not None:
            raw_rules = _check_conditions([c.model_dump() for c in self.match_rules])
            self.match_rules = [MockCondition(**c) for c in raw_rules] if raw_rules else None
        if self.variables is not None:
            raw_vars = _check_variables([v.model_dump() for v in self.variables])
            self.variables = [MockVariable(**v) for v in raw_vars] if raw_vars else None
        self.request_body_schema = _check_schema(self.request_body_schema, "request_body_schema")
        self.body_schema = _check_schema(self.body_schema, "body_schema")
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
    # ── 0127 P0-1 ──
    match_rules: list[dict] | None = None
    match_all: bool = True
    request_body_schema: dict[str, Any] | None = None
    body_type: str = "raw"
    body_schema: dict[str, Any] | None = None
    from_api_id: str | None = None
    rsp_encode: str = "utf-8"
    variables: list[dict] | None = None
    script: str | None = None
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
    # 0127 P0-1：REST 路径参数 / 请求体（body 条件与响应变量用）
    req_rest: dict[str, str] | None = None
    req_body: str | None = None


class RuleTestOut(BaseModel):
    matched: bool
    rule: RuleOut | None = None
    # 0127 P0-1：命中时一并返回渲染后的响应（Mock 测试面板直接看"回了什么"）
    response: MockResponseOut | None = None
