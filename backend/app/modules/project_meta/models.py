"""项目级元数据（D192）：模板 / 自定义字段 / 跨域取号。

**为什么单独开一个域**：模板与自定义字段同时服务缺陷、功能用例、接口、UI、测试计划
（MS 的 TemplateScene 五值），放进任何一个业务模块都会让其余模块跨域 import；取号器
同样被缺陷/用例/计划共用（MS 的 NumGenerator 在 system-setting）。所以定义表与取号表
归 `project_meta`，值表留在各自领域（`defect_custom_field` 等）——定义是共享的，值是
域内事实。

**与 MS 的主动差异**（D192 计划逐条登记）：
- DDL 层加唯一键：`(project_id, scene, name)`、`(project_id, field_key)`、
  `(template_id, field_id)`。MS 全靠 Java 查重，并发下能插重复（取证 §4c）。
- 删除有引用检查：默认模板 / 被缺陷引用的模板 / 被模板引用或被值引用的字段一律 409。
  MS 删模板留悬空 `template_id`、删字段留孤儿值行（取证 §4a/§4b）。
- 取号走 DB 单行原子 upsert，不是 Redis-only；Redis flush 会导致重号（取证 §5）。
"""
from __future__ import annotations

from sqlalchemy import JSON, Boolean, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, new_id


class ProjectTemplate(ProjectScopedMixin, TimestampMixin, Base):
    __tablename__ = "project_template"
    __table_args__ = (
        UniqueConstraint("project_id", "scene", "name", name="uq_project_template_scene_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    scene: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # internal = 系统默认模板：名字不可改、不可删；is_default = 当前场景的默认选择（可切换）。
    # 两者分开：默认模板可以换成用户自建的，但系统模板仍留作「恢复默认」的锚点。
    internal: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    is_default: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False, index=True)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    # 用例/缺陷模板的基础字段与步骤模型（0132 补齐，对齐 MS TestCaseTemplateEdit）：
    # step_model 只有 STEP（步骤表格）与 TEXT（步骤描述/预期/实际三段文本）两档；
    # base_fields 是该模板启用了哪些标准字段（键表见 schemas.BASE_FIELD_DEFS），JSON 存
    # [{key,label,required,enabled}]。可空 = 存量模板没配过，按场景默认全启用返回。
    step_model: Mapped[str] = mapped_column(String(16), nullable=False, default="STEP",
                                            server_default="STEP")
    base_fields: Mapped[list | None] = mapped_column(JSON, nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ProjectIssueTemplate(ProjectScopedMixin, TimestampMixin, Base):
    """问题（缺陷）平台模板（0132，对齐 MS IssuesTemplateList / IssueTemplateEdit）。

    与 ProjectTemplate(scene=bug) 的分工：ProjectTemplate 是项目内「缺陷表单」的字段组合；
    本表是第三方缺陷平台（Local/Jira/Zentao/Tapd/AzureDevops）的**问题模板**：标题、
    富文本正文、平台扩展字段。两表并存不是重复：MS 也正是两套（field_template 与
    issue_template）。平台取词表 schemas.ISSUE_PLATFORMS，枚外 422 归服务层。
    """

    __tablename__ = "project_issue_template"
    __table_args__ = (
        UniqueConstraint("project_id", "platform", "name",
                         name="uq_project_issue_template_platform_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    platform: Mapped[str] = mapped_column(String(24), nullable=False, default="Local")
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # 平台问题模板的三个内容面：标题模板（纯文本）、正文（富文本/纯文本原样存）、
    # 扩展字段（JSON 列表 [{key,label,type,required,options,default_value}]，形状不固定
    # 是因为各平台字段不同——MS 也是整块 options/customFields JSON 落库）。
    title: Mapped[str | None] = mapped_column(String(200), nullable=True)
    content: Mapped[str | None] = mapped_column(Text, nullable=True)
    fields: Mapped[list | None] = mapped_column(JSON, nullable=True)
    internal: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ProjectCustomField(ProjectScopedMixin, TimestampMixin, Base):
    __tablename__ = "project_custom_field"
    __table_args__ = (
        UniqueConstraint("project_id", "scene", "field_key", name="uq_project_custom_field_key"),
        UniqueConstraint("project_id", "scene", "name", name="uq_project_custom_field_scene_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    scene: Mapped[str] = mapped_column(String(24), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    # 稳定键：给 API/导入导出用；创建后不可改（值表里存的是 field id，键只影响人读与外部对接）。
    field_key: Mapped[str] = mapped_column(String(64), nullable=False)
    # 词表 = shared.custom_fields.FIELD_TYPES；**创建后不可改类型**（MS 允许改，旧值会静默失效）。
    type: Mapped[str] = mapped_column(String(24), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    internal: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ProjectCustomFieldOption(Base):
    """选项（下拉/单选/多选）。复合主键与 MS 同形；没有自己的 id/时间戳。"""

    __tablename__ = "project_custom_field_option"

    field_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    value: Mapped[str] = mapped_column(String(64), primary_key=True)
    label: Mapped[str] = mapped_column(String(255), nullable=False)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)


class ProjectTemplateField(ProjectScopedMixin, TimestampMixin, Base):
    """模板 ↔ 字段。`required` 与 `default_value` 是**模板级**属性（MS 同形）：同一字段在
    一个模板必填、在另一个模板可选。"""

    __tablename__ = "project_template_field"
    __table_args__ = (
        UniqueConstraint("template_id", "field_id", name="uq_project_template_field_pair"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    template_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    field_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    required: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    default_value: Mapped[str | None] = mapped_column(String(1500), nullable=True)


class NumSequence(TimestampMixin, Base):
    """项目内人读编号 `num` 的取号行（`(project_id, scene)` 一行）。

    分配走 `INSERT ... ON DUPLICATE KEY UPDATE next_num = LAST_INSERT_ID(next_num + 1)`
    （见 services.project_num_next）：单语句原子、与调用方同事务，失败回滚不会留下重号。
    `next_num` = **下一个将分配的值**；初始 100001（与 MS 的 INIT 一致）。
    """

    __tablename__ = "num_sequence"

    project_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    scene: Mapped[str] = mapped_column(String(24), primary_key=True)
    next_num: Mapped[int] = mapped_column(Integer, nullable=False)


class ProjectNumConfig(TimestampMixin, Base):
    """D640 P1：项目内编号配置（每项目每场景一行）。

    与 `num_sequence`（取号计数器）分表：配置是用户设定的规则（低频读写），计数器是热路径。
    无行 = 用默认（start_num=100001, step=1, 无前缀），与加表前事实一致。
    """

    __tablename__ = "project_num_config"

    project_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    scene: Mapped[str] = mapped_column(String(24), primary_key=True)
    prefix: Mapped[str | None] = mapped_column(String(32), nullable=True)
    start_num: Mapped[int] = mapped_column(Integer, nullable=False, default=100001)
    step: Mapped[int] = mapped_column(Integer, nullable=False, default=1)


class ProjectProfile(ProjectScopedMixin, TimestampMixin, Base):
    """项目信息/项目管理字段（0137，对齐 MS EditProject.vue）。

    与 Project 表分开的理由：这些字段是项目元数据/模板关联（缺陷平台、三类模板、TAPD/Azure
    项目 ID、平台扩展配置），归属 project_meta 域；Project 本体仍归 iam。project_id 唯一，
    无行 = 存量项目没配过（各字段按空读，不编默认模板/默认值）。

    - platform：第三方缺陷平台词表（schemas.ISSUE_PLATFORMS；NULL/空 = 未选）。
    - case_template_id → ProjectTemplate(scene=functional)；api_template_id →
      ProjectTemplate(scene=api)；issue_template_id → ProjectIssueTemplate（平台须与 platform 一致）。
    - third_party_template：MS「使用第三方模板」勾选，True 时本地 issue_template_id 可不填。
    - tapd_id / azure_devops_id / azure_filter_id：外部平台项目标识（校验连通性的能力在
      缺陷平台集成侧，这里只存标识；不编「已校验」状态）。
    - issue_config：平台扩展配置（MS ProjectPlatformConfig 的 JSON 落点，可空）。
    """

    __tablename__ = "project_profile"
    __table_args__ = (UniqueConstraint("project_id", name="uq_project_profile_project"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, unique=True)
    platform: Mapped[str | None] = mapped_column(String(24), nullable=True)
    case_template_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    issue_template_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    api_template_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    third_party_template: Mapped[bool] = mapped_column(
        Boolean, nullable=False, default=False, server_default="0")
    tapd_id: Mapped[str | None] = mapped_column(String(200), nullable=True)
    azure_devops_id: Mapped[str | None] = mapped_column(String(200), nullable=True)
    azure_filter_id: Mapped[str | None] = mapped_column(String(200), nullable=True)
    issue_config: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
