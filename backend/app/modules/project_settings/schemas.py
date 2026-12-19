"""项目设置 schemas（D199）。"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, Field

from app.shared.fake_error import MATCH_TYPE_PATTERN, SUBJECT_PATTERN


def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


class ApplicationListIn(BaseModel):
    project_id: str


class ApplicationItem(BaseModel):
    key: str
    group: str
    label: str
    description: str
    default: bool
    enabled: bool


class ApplicationListOut(BaseModel):
    items: list[ApplicationItem] = []


class ApplicationUpdateIn(BaseModel):
    project_id: str
    key: str = Field(min_length=1, max_length=64)
    enabled: bool


class ApplicationEnabledIn(BaseModel):
    project_id: str
    key: str = Field(min_length=1, max_length=64)


class ApplicationEnabledOut(BaseModel):
    key: str
    enabled: bool


class FakeErrorListIn(BaseModel):
    project_id: str
    keyword: str | None = Field(default=None, max_length=200)
    enabled_only: bool = False
    # 0132：分页（MS ErrorReportLibraryList 有分页）。不传 current/size = 沿用旧的全量返回
    # （存量调用方与测试不需要改），传了就按页取并在 total 里给服务端口径的总数。
    current: int | None = Field(default=None, ge=1)
    size: int | None = Field(default=None, ge=1, le=200)


class FakeErrorGetIn(BaseModel):
    project_id: str
    rule_id: str


class FakeErrorCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    pattern: str = Field(min_length=1, max_length=500)
    error_code: str | None = Field(default=None, max_length=64)
    subject: str = Field(default="any", pattern=SUBJECT_PATTERN)
    match_type: str = Field(default="contains", pattern=MATCH_TYPE_PATTERN)
    description: str | None = None
    enabled: bool = True
    status: str = Field(default="EDIT", pattern="^(EDIT|SENDED)$")


class FakeErrorUpdateIn(BaseModel):
    project_id: str
    rule_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    pattern: str | None = Field(default=None, min_length=1, max_length=500)
    error_code: str | None = Field(default=None, max_length=64)
    subject: str | None = Field(default=None, pattern=SUBJECT_PATTERN)
    match_type: str | None = Field(default=None, pattern=MATCH_TYPE_PATTERN)
    description: str | None = None
    enabled: bool | None = None
    status: str | None = Field(default=None, pattern="^(EDIT|SENDED)$")


class FakeErrorDeleteIn(BaseModel):
    project_id: str
    rule_id: str


class FakeErrorBatchDeleteIn(BaseModel):
    project_id: str
    rule_ids: list[str] = Field(min_length=1, max_length=200)


class FakeErrorBatchDeleteOut(BaseModel):
    ok: bool = True
    affected: int = 0


class FakeErrorRulesIn(BaseModel):
    project_id: str


class FakeErrorRuleItem(BaseModel):
    """执行期用的规则视图：只有匹配要读的五项，说明/审计字段一概不带。"""

    rule_id: str
    name: str
    subject: str
    match_type: str
    pattern: str


class FakeErrorRulesOut(BaseModel):
    """启用中的规则（内部服务，D325）。

    刻意返回规则而不是「匹配结论」：场景引擎要在一次 run 开跑时取一次、随后每步在
    内存里比（每个 http 步骤查一次库是净退化），接口执行同理只查一次。
    """

    items: list[FakeErrorRuleItem] = []


class FakeErrorOut(BaseModel):
    id: str
    project_id: str
    name: str
    pattern: str
    error_code: str | None = None
    subject: str = "any"
    match_type: str
    description: str | None = None
    enabled: bool = True
    status: str = "EDIT"
    created_by: str | None = None
    created_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class FakeErrorListOut(BaseModel):
    items: list[FakeErrorOut] = []
    # total 只在服务端能给出时出现（分页/全量都有；未拿到总数时不画数字）。
    total: int | None = None
    current: int | None = None
    size: int | None = None


# ══════════ 项目应用配置（0132）══════════
class AppConfigListIn(BaseModel):
    project_id: str


class AppConfigOptionOut(BaseModel):
    value: str
    label: str


class AppConfigItemOut(BaseModel):
    key: str
    ms_key: str
    group: str
    label: str
    kind: str
    description: str
    default: Any = None
    value: Any = None
    options: list[AppConfigOptionOut] = []
    min: int | None = None
    max: int | None = None


class AppConfigListOut(BaseModel):
    items: list[AppConfigItemOut] = []


class AppConfigUpdateIn(BaseModel):
    project_id: str
    key: str = Field(min_length=1, max_length=64)
    value: Any


class AppConfigGetIn(BaseModel):
    project_id: str
    key: str = Field(min_length=1, max_length=64)


class AppConfigValueOut(BaseModel):
    key: str
    value: Any = None


# ══════════ 公共脚本 ══════════
class ScriptListIn(BaseModel):
    project_id: str
    keyword: str | None = Field(default=None, max_length=200)
    enabled_only: bool = False
    # D250：高级搜索条件（JSON 串）；与关键词/只看启用两条快捷轴并行 AND。
    filter: str | None = None


class ScriptGetIn(BaseModel):
    project_id: str
    script_id: str


class ScriptCreateIn(BaseModel):
    project_id: str
    name: str = Field(min_length=1, max_length=200)
    description: str | None = None
    language: str = Field(default="python", pattern="^(python|javascript|groovy|shell)$")
    content: str = Field(min_length=1, max_length=200_000)
    enabled: bool = True
    # D639 P1：标签（去重保序，空列表 = 无标签；口径见 app/shared/tags.py）
    tags: list[str] = Field(default_factory=list)


class ScriptUpdateIn(BaseModel):
    project_id: str
    script_id: str
    name: str | None = Field(default=None, min_length=1, max_length=200)
    description: str | None = None
    language: str | None = Field(default=None, pattern="^(python|javascript|groovy|shell)$")
    content: str | None = Field(default=None, min_length=1, max_length=200_000)
    enabled: bool | None = None
    # D639 P1：标签（None = 不改；空列表 = 清空）
    tags: list[str] | None = None


class ScriptResolveIn(BaseModel):
    """D351：把 script_id 解析成可执行正文（供场景 script 步骤 / 环境前后置脚本执行链内部调用）。

    跨模块走 REGISTRY（import-linter 契约 1：scenario / env 域不直接 import 本模型）。
    """
    project_id: str
    script_id: str


class ScriptResolveOut(BaseModel):
    """执行链要用的公共脚本正文。

    - content：沙箱要 exec 的源码（`run_script` 的入参），language 一并带回让调用方
      按 `env_scripts.run_phase` 同款口径拦「只支持 python」。
    - enabled=False / language!=python 不在这抛——调用方按各自语义处理（步骤判该步 error，
      环境脚本报「不支持」），本解析器只负责把行取回来并保证它在**本项目**内。
    - 脚本不存在或跨项目 → 404（与 public_script_get 同码，不泄露存在性）。
    """
    script_id: str
    name: str
    language: str
    content: str
    enabled: bool = True


class ScriptDeleteIn(BaseModel):
    project_id: str
    script_id: str


class ScriptCopyIn(BaseModel):
    """D673 公共脚本复制。`name` 留空 =「源名 - 副本」（与 api_definition_copy 同口径）。

    **只有 name 一个可调字段**：语言与正文逐字随行，启用位跟随源（理由写在
    services.public_script_copy，那三条都是有依据的判断，不是省事）。

    - 复制的用途是「拿这份现成的改一改」，而改的就是正文：副本内容缺了或变了，
      用户面对的是一个空壳，改无可改。
    - `language` 不开放：它决定正文按哪种语法被沙箱 exec，而沙箱只有 CPython
      （`app/shared/env_scripts.py:14` 那句「脚本语言只有 Python」+ `:104` 的
      「环境脚本语言只支持 python」）。一份 python 正文挂上 javascript 的结果是
      「存进去了、跑的时候报语言不支持」，而那句拒绝用户解不开——他得回来改语言字段。
      要换语言是新建的活。

    `name` 刻意不用 `min_length=1` 卡：那样纯空白串（`"   "`）能过 Pydantic、只在
    strip 之后才被判空，同一件「名字是空的」的事会有两种错误形状。这里一律 strip
    后由服务层报 422，`""` 与 `"   "` 同一个码同一句话。
    """

    project_id: str
    script_id: str
    name: str | None = Field(default=None, max_length=200)


class ScriptStatusIn(BaseModel):
    project_id: str
    script_id: str
    enabled: bool


class ScriptOut(BaseModel):
    id: str
    project_id: str
    name: str
    description: str | None = None
    language: str
    content: str
    enabled: bool = True
    version: int = 1
    # D639 P1：标签（split 后的列表；无标签 = []）
    tags: list[str] = Field(default_factory=list)
    created_by: str | None = None
    created_at: str | None = None
    updated_at: str | None = None


class ScriptListOut(BaseModel):
    items: list[ScriptOut] = []


class ScriptDebugIn(BaseModel):
    """D639 P1：公共脚本调试运行。喂一组输入变量，跑脚本正文，看变量增量/日志/错误。"""
    project_id: str
    script_id: str
    # 输入变量（脚本里可引用的 ctx 变量）。空字典 = 不带输入跑。
    ctx_vars: dict[str, Any] = Field(default_factory=dict)


class ScriptDebugOut(BaseModel):
    ok: bool
    # 跑完后的变量表（含脚本写回的增量）。
    vars: dict[str, Any] = Field(default_factory=dict)
    logs: list[str] = Field(default_factory=list)
    error: str | None = None
    truncated: bool = False


class ScriptTemplateOut(BaseModel):
    key: str
    name: str
    category: str
    language: str
    description: str
    content: str


class ScriptTemplateListOut(BaseModel):
    items: list[ScriptTemplateOut] = []


class ScriptDraftDebugIn(BaseModel):
    """编辑器里未保存草稿的测试运行（MS EditFunction 的「测试」按钮先跑再存）。"""
    project_id: str
    language: str = Field(default="python", max_length=24)
    content: str = Field(min_length=1, max_length=200_000)
    ctx_vars: dict[str, Any] = Field(default_factory=dict)
