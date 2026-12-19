"""project_meta schemas（D192）：模板 / 自定义字段 / 取号。"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, Field, field_validator

from app.shared.custom_fields import FIELD_TYPES, SCENES

_SCENE_PATTERN = "^(" + "|".join(SCENES) + ")$"
_TYPE_PATTERN = "^(" + "|".join(FIELD_TYPES) + ")$"
_KEY_PATTERN = r"^[a-z][a-z0-9_]{0,63}$"

# 模板步骤模型（MS TestCaseTemplateEdit / StepChangeItem 的 STEP|TEXT 两档）。
STEP_MODELS: tuple[str, ...] = ("STEP", "TEXT")
_STEP_MODEL_PATTERN = "^(" + "|".join(STEP_MODELS) + ")$"

# 基础字段词表（MS 用例/缺陷模板的固定字段槽位）。键是稳定的存储键，label 是展示词；
# 默认值按场景由服务层决定（见 services._default_base_fields），存量模板没存过 base_fields
# 时按默认启用返回，不把「没配过」画成「全部禁用」。
BASE_FIELD_DEFS: tuple[tuple[str, str], ...] = (
    ("name", "名称"),
    ("precondition", "前置条件"),
    ("steps", "步骤"),
    ("step_description", "步骤描述"),
    ("expected_result", "预期结果"),
    ("actual_result", "实际结果"),
    ("description", "描述"),
)
BASE_FIELD_KEYS = tuple(k for k, _ in BASE_FIELD_DEFS)
BASE_FIELD_LABELS = dict(BASE_FIELD_DEFS)

# 问题模板平台词表（MS table-constants ISSUE_PLATFORM_OPTION 的五个值）。
ISSUE_PLATFORMS: tuple[str, ...] = ("Local", "Jira", "Zentao", "Tapd", "AzureDevops")
_ISSUE_PLATFORM_PATTERN = "^(" + "|".join(ISSUE_PLATFORMS) + ")$"
ISSUE_COPY_MODELS: tuple[str, ...] = ("append", "cover")
_ISSUE_COPY_MODEL_PATTERN = "^(" + "|".join(ISSUE_COPY_MODELS) + ")$"


def _no_dot_name(v: str | None) -> str | None:
    """MS CustomFieldEdit 的名称规则：不含英文句点，且不能是纯空白。"""
    if v is None:
        return None
    if "." in v:
        raise ValueError("名称不能包含英文句点 .")
    if not v.strip():
        raise ValueError("名称不能为空白")
    return v


def iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


class FieldOptionIn(BaseModel):
    value: str = Field(min_length=1, max_length=64)
    label: str = Field(min_length=1, max_length=255)
    sort: int = 0


class FieldOptionOut(BaseModel):
    value: str
    label: str
    sort: int = 0


class BaseFieldOut(BaseModel):
    key: str
    label: str
    required: bool = False
    enabled: bool = True


class BaseFieldIn(BaseModel):
    key: str
    required: bool = False
    enabled: bool = True


class TemplateFieldIn(BaseModel):
    field_id: str
    required: bool = False
    sort: int = 0
    # 模板级默认值：native JSON（字符串/数组/数字）；服务层按字段类型校验后 JSON 落库。
    default_value: Any | None = None


class TemplateFieldOut(BaseModel):
    field_id: str
    name: str
    field_key: str
    type: str
    required: bool = False
    sort: int = 0
    default_value: Any | None = None
    options: list[FieldOptionOut] = []


class TemplateOut(BaseModel):
    id: str
    project_id: str
    scene: str
    name: str
    description: str | None = None
    internal: bool = False
    is_default: bool = False
    sort: int = 0
    field_count: int = 0
    step_model: str = "STEP"
    base_fields: list[BaseFieldOut] = []
    created_at: str | None = None
    updated_at: str | None = None


class TemplateDetailOut(TemplateOut):
    fields: list[TemplateFieldOut] = []


class TemplateListOut(BaseModel):
    items: list[TemplateOut] = []


class TemplateListIn(BaseModel):
    project_id: str
    scene: str = Field(pattern=_SCENE_PATTERN)
    # D247：高级搜索条件（JSON 串，形状同 shared/filters.py）；空/缺省 = 不额外收窄。
    filter: str | None = None


class TemplateEnableConfigIn(BaseModel):
    """模板作用域开关查询：只需要 project_id（返回所有 scenes 的配置）。"""
    project_id: str


class TemplateGetIn(BaseModel):
    project_id: str
    template_id: str


class TemplateCreateIn(BaseModel):
    project_id: str
    scene: str = Field(pattern=_SCENE_PATTERN)
    name: str = Field(min_length=1, max_length=120)
    description: str | None = None
    sort: int = 0
    fields: list[TemplateFieldIn] = []
    step_model: str = Field(default="STEP", pattern=_STEP_MODEL_PATTERN)
    base_fields: list[BaseFieldIn] | None = None


class TemplateUpdateIn(BaseModel):
    project_id: str
    template_id: str
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = None
    sort: int | None = None
    # None = 不改字段；[] = 清空字段；非空 = 整体替换（顺序即 sort 缺省序）
    fields: list[TemplateFieldIn] | None = None
    step_model: str | None = Field(default=None, pattern=_STEP_MODEL_PATTERN)
    # None = 不改基础字段配置；传列表 = 整体替换
    base_fields: list[BaseFieldIn] | None = None


class TemplateDeleteIn(BaseModel):
    project_id: str
    template_id: str


class TemplateSetDefaultIn(BaseModel):
    project_id: str
    template_id: str


class TemplateCopyIn(BaseModel):
    """D346（审计 A17…实为 A11，§146）：把源项目的某模板连字段带选项复制到目标项目。

    - scene 从源模板行推导（模板的 scene 是它的固有属性，不另收 scene 入参免得两参不一致）。
    - 源项目要 `project:template:read`，目标项目要 `project:template:create`（§146.2 双权限，
      全现成位）。同项目复制时 target == source，两权同落一个项目。
    """

    source_project_id: str
    source_template_id: str
    target_project_id: str


class TemplateCopyOut(BaseModel):
    template_id: str
    target_project_id: str
    scene: str
    name: str
    reused_fields: int = 0
    cloned_fields: int = 0


class TemplateDuplicateIn(BaseModel):
    """项目内复制模板（MS TestCaseTemplateList 的复制按钮）：副本名自动加 _copy。"""
    project_id: str
    template_id: str


# ══════════ 问题（缺陷）平台模板 ══════════
class IssueTemplateListIn(BaseModel):
    project_id: str
    keyword: str | None = Field(default=None, max_length=120)
    platform: str | None = Field(default=None, pattern=_ISSUE_PLATFORM_PATTERN)


class IssueTemplateGetIn(BaseModel):
    project_id: str
    template_id: str


class IssueTemplateFieldIn(BaseModel):
    key: str = Field(min_length=1, max_length=120)
    label: str = Field(min_length=1, max_length=120)
    type: str = Field(default="input", max_length=32)
    required: bool = False
    default_value: Any | None = None
    options: list[str] = []


class IssueTemplateCreateIn(BaseModel):
    project_id: str
    platform: str = Field(default="Local", pattern=_ISSUE_PLATFORM_PATTERN)
    name: str = Field(min_length=1, max_length=120)
    description: str | None = None
    title: str | None = Field(default=None, max_length=200)
    content: str | None = None
    fields: list[IssueTemplateFieldIn] = []
    internal: bool = False

    @field_validator("name")
    @classmethod
    def _name_no_dot(cls, v: str) -> str:
        return _no_dot_name(v)


class IssueTemplateUpdateIn(BaseModel):
    project_id: str
    template_id: str
    platform: str | None = Field(default=None, pattern=_ISSUE_PLATFORM_PATTERN)
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = None
    title: str | None = Field(default=None, max_length=200)
    content: str | None = None
    fields: list[IssueTemplateFieldIn] | None = None

    @field_validator("name")
    @classmethod
    def _name_no_dot(cls, v: str | None) -> str | None:
        return _no_dot_name(v)


class IssueTemplateOut(BaseModel):
    id: str
    project_id: str
    platform: str
    name: str
    description: str | None = None
    title: str | None = None
    content: str | None = None
    fields: list[dict] = []
    internal: bool = False
    created_at: str | None = None
    updated_at: str | None = None


class IssueTemplateListOut(BaseModel):
    items: list[IssueTemplateOut] = []


class IssueTemplateDeleteIn(BaseModel):
    project_id: str
    template_id: str


class IssueTemplateCopyIn(BaseModel):
    """问题模板复制（MS IssueTemplateCopy.vue）：append=追加（同名撞加后缀），
    cover=覆盖目标项目同名同平台模板。目标项目可多个。"""
    project_id: str
    template_id: str
    copy_model: str = Field(default="append", pattern=_ISSUE_COPY_MODEL_PATTERN)
    target_project_ids: list[str] = Field(min_length=1, max_length=200)


class IssueTemplateCopyItemOut(BaseModel):
    project_id: str
    template_id: str
    name: str
    mode: str


class IssueTemplateCopyOut(BaseModel):
    results: list[IssueTemplateCopyItemOut] = []


class TemplateEnableConfigOut(BaseModel):
    # 我们只有项目一级；值恒为 "project"（MS 的 organization 开关属三级组织模型）
    scenes: dict[str, str] = {}


class CustomFieldListIn(BaseModel):
    project_id: str
    scene: str = Field(pattern=_SCENE_PATTERN)
    # D247：高级搜索条件（JSON 串）；与 scene 取数轴并行 AND。
    filter: str | None = None


class CustomFieldGetIn(BaseModel):
    project_id: str
    field_id: str


class CustomFieldCreateIn(BaseModel):
    project_id: str
    scene: str = Field(pattern=_SCENE_PATTERN)
    name: str = Field(min_length=1, max_length=120)
    field_key: str = Field(pattern=_KEY_PATTERN)
    type: str = Field(pattern=_TYPE_PATTERN)
    description: str | None = None
    sort: int = 0
    options: list[FieldOptionIn] = []

    @field_validator("name")
    @classmethod
    def _name_no_dot(cls, v: str) -> str:
        return _no_dot_name(v)

    @field_validator("options")
    @classmethod
    def _opts_unique(cls, v: list[FieldOptionIn]) -> list[FieldOptionIn]:
        values = [o.value for o in v]
        if len(values) != len(set(values)):
            raise ValueError("选项 value 不能重复")
        return v


class CustomFieldUpdateIn(BaseModel):
    project_id: str
    field_id: str
    name: str | None = Field(default=None, min_length=1, max_length=120)
    description: str | None = None
    sort: int | None = None
    # 显式声明 type 只做拒收：传了且与现值不同 → 422；不传 = 不改。不允许静默丢弃。
    type: str | None = Field(default=None, pattern=_TYPE_PATTERN)
    # None = 不改；[] = 清空；非空 = 整体替换
    options: list[FieldOptionIn] | None = None

    @field_validator("name")
    @classmethod
    def _name_no_dot(cls, v: str | None) -> str | None:
        return _no_dot_name(v)

    @field_validator("options")
    @classmethod
    def _opts_unique(cls, v: list[FieldOptionIn] | None) -> list[FieldOptionIn] | None:
        if v is None:
            return None
        values = [o.value for o in v]
        if len(values) != len(set(values)):
            raise ValueError("选项 value 不能重复")
        return v


class CustomFieldDeleteIn(BaseModel):
    project_id: str
    field_id: str


class CustomFieldCopyIn(BaseModel):
    """字段复制（MS CustomFieldList 的复制）：副本名/键自动加 _copy，重名续数字后缀。"""
    project_id: str
    field_id: str
    name: str | None = Field(default=None, max_length=120)

    @field_validator("name")
    @classmethod
    def _name_no_dot(cls, v: str | None) -> str | None:
        return _no_dot_name(v)


class CustomFieldOut(BaseModel):
    id: str
    project_id: str
    scene: str
    name: str
    field_key: str
    type: str
    description: str | None = None
    sort: int = 0
    internal: bool = False
    options: list[FieldOptionOut] = []
    template_count: int = 0
    created_at: str | None = None
    updated_at: str | None = None


class CustomFieldListOut(BaseModel):
    items: list[CustomFieldOut] = []


class TemplateResolveIn(BaseModel):
    project_id: str
    scene: str = Field(pattern=_SCENE_PATTERN)
    template_id: str | None = None


class TemplateResolveOut(BaseModel):
    template_id: str
    scene: str
    name: str
    fields: list[TemplateFieldOut] = []


class NumNextIn(BaseModel):
    project_id: str
    scene: str = Field(pattern=_SCENE_PATTERN)


class NumNextOut(BaseModel):
    num: int


class NumConfigGetIn(BaseModel):
    """D640 P1：读某项目某场景的编号配置（无配置行 = 回默认值）。"""
    project_id: str
    scene: str = Field(pattern=_SCENE_PATTERN)


class NumConfigOut(BaseModel):
    project_id: str
    scene: str
    prefix: str | None = None
    start_num: int = 100001
    step: int = 1


class NumConfigSetIn(BaseModel):
    """D640 P1：写编号配置（upsert）。前缀空串 = 无前缀。"""
    project_id: str
    scene: str = Field(pattern=_SCENE_PATTERN)
    prefix: str | None = Field(default=None, max_length=32)
    start_num: int = Field(default=100001, ge=1)
    step: int = Field(default=1, ge=1)


# ── 项目信息/项目管理字段（0137，对齐 MS EditProject.vue）──

class ProjectProfileIn(BaseModel):
    """项目信息/项目管理字段（全可空；空 = 不绑定，不编默认）。"""

    project_id: str
    platform: str | None = Field(default=None, pattern=_ISSUE_PLATFORM_PATTERN)
    case_template_id: str | None = Field(default=None, max_length=36)
    issue_template_id: str | None = Field(default=None, max_length=36)
    api_template_id: str | None = Field(default=None, max_length=36)
    third_party_template: bool = False
    tapd_id: str | None = Field(default=None, max_length=200)
    azure_devops_id: str | None = Field(default=None, max_length=200)
    azure_filter_id: str | None = Field(default=None, max_length=200)
    issue_config: dict[str, Any] | None = None


class ProjectProfileOut(BaseModel):
    project_id: str
    platform: str | None = None
    case_template_id: str | None = None
    issue_template_id: str | None = None
    api_template_id: str | None = None
    third_party_template: bool = False
    tapd_id: str | None = None
    azure_devops_id: str | None = None
    azure_filter_id: str | None = None
    issue_config: dict[str, Any] | None = None
    updated_by: str | None = None
    updated_at: str | None = None
