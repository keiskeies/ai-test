"""api_definition schemas（§7.1 请求对象 S0 子集）。"""
from __future__ import annotations

import json
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator, model_validator

Pair = list[str]  # ["k","v"]

ASSERTION_TYPES = {"status_code", "json_path_equals", "body_contains", "header_exists", "response_time_lt", "script"}
BODY_TYPES = {"none", "json", "text", "form"}


class Assertion(BaseModel):
    type: str
    path: str | None = None          # json_path_equals 用
    expected: Any = None
    timeout_ms: int | None = None    # response_time_lt 用 / script 单条超时
    code: str | None = None          # script 用：脚本正文（1B §8.5）

    @model_validator(mode="after")
    def _script_needs_code(self) -> Assertion:
        # 字段级 after 校验器对「缺省值」不运行（pydantic v2），script 漏填 code 会静默过关，
        # 所以必须在 model 级判：缺正文要在 422 拦住，而不是跑起来才说「没有脚本」。
        if self.type == "script" and not (self.code and self.code.strip()):
            raise ValueError("script 断言必须填 code 脚本正文")
        return self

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
    recycled: bool = False  # True=回收站视图
    cursor: str | None = None
    size: int = Field(default=50, ge=1, le=200)


class ApiDefGetIn(BaseModel):
    project_id: str
    definition_id: str


class ApiDefPurgeIn(BaseModel):
    """彻底删除（§11.4.18）：confirm_name 必须与接口名逐字相等。

    不可逆操作只给一次反悔机会——界面上要求手输名称，服务端同样硬校验，
    不指望前端已经拦过。
    """

    project_id: str
    definition_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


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
    case_id: str | None = None
    env_id: str | None = None
    variables: dict[str, str] = {}
    # 草稿调试归属：编辑器里改着没保存的请求，运行记录仍挂在该接口名下（列表徽标靠它）
    subject_definition_id: str | None = None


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


class ModulePurgeIn(BaseModel):
    """彻底删除模块（§11.4.18）：confirm_name 与模块名逐字相等才动手。"""

    project_id: str
    module_id: str
    confirm_name: str = Field(min_length=1, max_length=200)


class ModulePurgeOut(BaseModel):
    """回执要说清动了什么：删了几层模块、有多少接口因此变成未分类。"""

    ok: bool = True
    purged_modules: int = 0
    detached_definitions: int = 0


class ModuleDeleteIn(BaseModel):
    project_id: str
    module_id: str


# —— 接口用例 + 数据集（T10） ——
PRIORITIES = {"P0", "P1", "P2", "P3"}


# 用例可对定义做的覆盖键（合并、校验、取消覆盖三处共用同一份口径）
OVERLAY_KEYS = ("method", "url", "params", "headers", "body", "timeout_ms")

class CaseOverlay(BaseModel):

    """用例对定义的按键覆盖层：缺省键 = 继承定义。"""

    method: Literal["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"] | None = None
    url: str | None = Field(default=None, min_length=1, max_length=2000)
    params: list[Pair] | None = None
    headers: list[Pair] | None = None
    body: RequestBody | None = None
    timeout_ms: int | None = Field(default=None, ge=1, le=120000)

    @field_validator("params", "headers", mode="after")
    @classmethod
    def _pairs(cls, v):
        if v is None:
            return v
        for it in v:
            if len(it) != 2 or not all(isinstance(x, str) for x in it):
                raise ValueError('键值对必须是 ["key","value"] 形式')
        return v


class CaseOut(BaseModel):
    id: str
    project_id: str
    definition_id: str
    name: str
    priority: str
    request: dict | None = None
    assertions: list[dict] = []
    dataset_id: str | None = None
    sort: int = 0
    owner_id: str | None = None
    project_public: bool = True
    status: str = "normal"
    effective_request: dict | None = None  # 定义←覆盖 合并结果（可执行形态）
    produced: list[ProducedRef] = []


class CaseCreateIn(BaseModel):
    project_id: str
    definition_id: str
    name: str = Field(min_length=1, max_length=200)
    priority: str = "P2"
    request: CaseOverlay | None = None
    assertions: list[Assertion] = []
    dataset_id: str | None = None
    sort: int = 0
    project_public: bool = True

    @field_validator("priority")
    @classmethod
    def _p(cls, v: str) -> str:
        if v not in PRIORITIES:
            raise ValueError("优先级必须是 P0-P3")
        return v


# —— 执行引擎出口（1B T3）：内部服务，不出 HTTP、不进工具箱 ——
class CaseResolveIn(BaseModel):
    project_id: str
    case_id: str


class CaseResolveOut(BaseModel):
    """用例的**有效**执行形态：定义←覆盖层合并 + 断言 + 全量数据集行。

    与 api_debug 的有意分歧：不可执行时返回 executable=False + reason，而不是 422
    —— 引擎需要可判定的标记把步骤标 error 并写进报告，而不是中断整场执行。
    """

    case_id: str
    case_name: str
    definition_id: str
    definition_name: str
    priority: str = "P2"
    request: dict | None = None
    assertions: list[dict] = []
    dataset: dict | None = None  # {id, columns, rows}；引擎按行展开（§8.6）
    timeout_explicit: bool = True  # False = 用例没写 timeout_ms，可被环境超时覆盖（与 api_debug 同口径）
    executable: bool = True
    reason: str | None = None

class CaseListIn(BaseModel):
    project_id: str
    definition_id: str | None = None
    recycled: bool = False
    cursor: str | None = None
    size: int = Field(default=50, ge=1, le=200)


class CaseGetIn(BaseModel):
    project_id: str
    case_id: str


class CaseDeleteIn(BaseModel):
    """回收用例。force 是给「已经看见引用清单、确认要连带断掉场景步骤」的人用的第二段：
    第一段不带 force 只会 409 并把引用者列出来，所以 force 永远不可能被误触。"""

    project_id: str
    case_id: str
    force: bool = False


class CasePurgeIn(BaseModel):
    """彻底删除用例（§11.4.18）：confirm_name 与用例名逐字相等。用例名无唯一约束，
    这里要的是「你真的看清了要删哪条」，不是防重名。"""

    project_id: str
    case_id: str
    confirm_name: str = Field(min_length=1, max_length=200)

class CaseUpdateIn(BaseModel):
    project_id: str
    case_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    priority: str | None = None
    request: CaseOverlay | None = None
    assertions: list[Assertion] | None = None
    request_unset: list[str] = []  # 显式取消覆盖的键（恢复继承）；空 = 只加不减
    dataset_id: str | None = None
    dataset_set: bool = False  # 显式声明改绑/解绑数据集（dataset_id 可为 null）
    sort: int | None = None
    project_public: bool | None = None

    @field_validator("priority")
    @classmethod
    def _p(cls, v: str | None) -> str | None:
        if v is not None and v not in PRIORITIES:
            raise ValueError("优先级必须是 P0-P3")
        return v

    @field_validator("request_unset")
    @classmethod
    def _unset(cls, v: list[str]) -> list[str]:
        # 打错的键名必须当场拒：静默忽略会让用户以为已恢复继承，实际还在覆盖
        bad = [k for k in v if k not in OVERLAY_KEYS]
        if bad:
            raise ValueError("request_unset 只能是覆盖层键，收到：" + ", ".join(bad))
        return v


class DatasetIn(BaseModel):
    project_id: str
    dataset_id: str


class DatasetListIn(BaseModel):
    project_id: str
    cursor: str | None = None
    size: int = Field(default=50, ge=1, le=200)


class DatasetCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    columns: list[str]
    rows: list[list[str]]


class DatasetUpdateIn(BaseModel):
    project_id: str
    dataset_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    columns: list[str] | None = None
    rows: list[list[str]] | None = None


class DatasetOut(BaseModel):
    id: str
    project_id: str
    name: str
    columns: list[str]
    rows: list[list[str]]
    row_count: int = 0
    # 被多少条未回收用例引用：删除是 destructive，用户得在点之前就知道后果
    used_by: int = 0
    # 绑定它的用例（含回收站里的）是否还被未回收场景扣着 → 删除必 409。
    # 与 used_by 是两个数，不能合并：徽标说 0 条用例引用而删除却 409，
    # 是 1B 加了「回收站用例仍被场景引用」这道拦截后必然出现的缺口（RF9）。
    scenario_held: bool = False
    produced: list[ProducedRef] = []
