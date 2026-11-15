"""api_definition schemas（§7.1 请求对象 S0 子集）。"""
from __future__ import annotations

import json
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

Pair = list[str]  # ["k","v"]

ASSERTION_TYPES = {"status_code", "json_path_equals", "body_contains", "header_exists", "response_time_lt", "script"}
BODY_TYPES = {"none", "json", "text", "form"}


class Assertion(BaseModel):
    type: str
    path: str | None = None          # json_path_equals 用
    expected: Any = None
    timeout_ms: int | None = None    # response_time_lt 用

    @field_validator("type")
    @classmethod
    def _t(cls, v: str) -> str:
        if v not in ASSERTION_TYPES:
            raise ValueError("断言类型必须是 " + "/".join(sorted(ASSERTION_TYPES)))
        return v


class RequestBody(BaseModel):
    type: Literal["none", "json", "text", "form"] = "none"
    content: str | None = None

    @field_validator("content")
    @classmethod
    def _json_must_parse(cls, v: str | None, info):
        if info.data.get("type") == "json" and v:
            try:
                json.loads(v)
            except json.JSONDecodeError as e:
                raise ValueError("body.type=json 时 content 必须是合法 JSON：" + e.msg) from e
        return v


class RequestObject(BaseModel):
    """§7.1 请求对象（S0：执行在 1A，存储与校验在 S0）。"""

    method: Literal["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"]
    url: str = Field(min_length=1, max_length=2000)
    params: list[Pair] = []
    headers: list[Pair] = []
    body: RequestBody = RequestBody()
    timeout_ms: int = Field(default=10000, ge=1, le=120000)
    assertions: list[Assertion] = []

    @field_validator("params", "headers", mode="after")
    @classmethod
    def _pairs(cls, v: list[Pair]) -> list[Pair]:
        for it in v:
            if len(it) != 2 or not all(isinstance(x, str) for x in it):
                raise ValueError('键值对必须是 ["key","value"] 形式')
        return v


class OkOut(BaseModel):
    ok: bool = True


class ProducedRef(BaseModel):
    kind: str
    id: str
    name: str
    link: str


class ApiDefCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    method: str = Field(min_length=2, max_length=10)
    path: str = Field(min_length=1, max_length=500)
    request: RequestObject | None = None
    module_id: str | None = None
    project_public: bool = True


class ApiDefListIn(BaseModel):
    project_id: str
    cursor: str | None = None
    size: int = Field(default=50, ge=1, le=200)


class ApiDefGetIn(BaseModel):
    project_id: str
    definition_id: str


class ApiDefUpdateIn(BaseModel):
    project_id: str
    definition_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    path: str | None = Field(default=None, min_length=1, max_length=500)
    request: RequestObject | None = None
    module_id: str | None = None
    project_public: bool | None = None
    version: int = Field(ge=1)  # 乐观锁


class ApiDefOut(BaseModel):
    id: str
    project_id: str
    module_id: str | None = None
    name: str
    method: str
    path: str
    request: dict[str, Any] | None = None
    status: str = "draft"
    version: int = 1
    owner_id: str | None = None
    project_public: bool = True
    produced: list[ProducedRef] = []


class ApiDebugIn(BaseModel):
    """调试入参：definition_id / request 二选一；variables 为调试临时最高优先级层。"""

    project_id: str
    definition_id: str | None = None
    request: RequestObject | None = None
    env_id: str | None = None
    variables: dict[str, str] = {}


class DebugOut(BaseModel):
    run_id: str
    ok: bool
    passed: bool
    status: int | None = None
    headers: dict[str, str] = {}
    body_text: str | None = None
    truncated: bool = False
    body_size: int = 0
    elapsed_ms: int = 0
    error: str | None = None
    assertions: list[dict] = []
    env_name: str | None = None


# —— 模块树（T9） ——
class ModuleNode(BaseModel):
    id: str
    parent_id: str | None = None
    name: str
    sort: int = 0
    status: str = "normal"
    count: int = 0  # 直属未回收接口数（含私有可见性过滤）
    children: list[ModuleNode] = []


class ModuleTreeIn(BaseModel):
    project_id: str
    include_recycled: bool = False


class ModuleTreeOut(BaseModel):
    tree: list[ModuleNode] = []
    recycled: list[ModuleNode] = []


class ModuleCreateIn(BaseModel):
    project_id: str
    parent_id: str | None = None
    name: str = Field(min_length=1, max_length=200)
    sort: int = 0


class ModuleUpdateIn(BaseModel):
    project_id: str
    module_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    sort: int | None = None
    parent_id: str | None = None  # 显式传入（含 null）即移动；缺省=不动父级（model_fields_set 判定）


class ModuleDeleteIn(BaseModel):
    project_id: str
    module_id: str
