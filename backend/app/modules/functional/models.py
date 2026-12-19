"""功能用例域（D193）：`functional_case` + 第 5 份模块树 + 自定义值。

D185 计划的最小闭环在 D192 之后才成立：模板/取号已是全项目共用的地基。
本域**只做用例本体**（评审在 D194）；附件仍是后续域（需求关联在 D330 补上）。
脑图（D268）只加一张便签表 `functional_minder_note`，用例/模块树不动。

主动口径（与 D185 §五 的三条 MS 教训一致）：
- 状态只有 normal/recycled 一个轴（回收站），没有 MS 的 ARCHIVED/多版本族。
- 每张表每列都答得出谁写谁读；`ref_id`/`version_id`/`public_case` 一律不建。
- 编号 `num` 项目内唯一（DB 唯一键），id 是机器标识、num 是人读编号，不混用。
"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import Index, Integer, SmallInteger, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, UtcDateTime, new_id

PRIORITIES: tuple[str, ...] = ("P0", "P1", "P2", "P3")
STATUS_NORMAL = "normal"
STATUS_RECYCLED = "recycled"

# D289：MS v2 功能用例表单内置的「用例状态」三态（Prepare/Underway/Completed）。
# 存码、展示中文由前端词表负责；必填，新建默认 prepare（与实机表单默认值一致）。
CASE_STATUSES: tuple[str, ...] = ("prepare", "underway", "completed")
CASE_STATUS_DEFAULT: str = CASE_STATUSES[0]

# 0125：对齐 MS 功能用例详情字段（TestCaseDetail.vue / CaseDetailComponent.vue）。
# - case_type：用例类型 functional / performance / api
# - method：执行方式 manual / auto（auto 时关联自动化测试 test_id / other_test_name）
# - step_model：步骤模型 STEP（分步表格，落在既有 steps 列）/ TEXT（文本描述 + 预期结果）
# 全部可空：存量数据不回填假值，null = 未填写（前端画「—」/按 STEP 兜底展示既有 steps）。
CASE_TYPES: tuple[str, ...] = ("functional", "performance", "api")
CASE_METHODS: tuple[str, ...] = ("manual", "auto")
STEP_MODELS: tuple[str, ...] = ("STEP", "TEXT")
STEP_MODEL_DEFAULT = "STEP"


class FunctionalModule(ProjectScopedMixin, TimestampMixin, Base):
    """功能用例专用模块树（第 5 份，与 api/scenario/ui/adb 四棵同形但不合并）。"""

    __tablename__ = "functional_module"
    __table_args__ = (
        UniqueConstraint("project_id", "parent_id", "name", name="uq_functional_module_parent_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    parent_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=STATUS_NORMAL)


class FunctionalCase(ProjectScopedMixin, TimestampMixin, Base):
    """用例本体。`template_id` NOT NULL（与 MS 同形；D192 模板地基）。

    `owner_id`（D281）= 责任人：可空（新建时还没定人是真实状态，不伪造默认指派），
    必须是本项目成员（服务层校验），只在列表/详情展示与高级搜索筛选，不参与可见性。
    D289 **撤销** D267「用例状态是模板自定义字段、不建列」的口径：实机 MS v2 的功能
    用例表单把「用例状态」做成内置必填下拉（而不是模板字段），本仓要复刻表单就必须
    有真列可写。它与 `status`（normal/recycled 视图位）是两个轴，互不覆盖。
    同时补前置条件 / 步骤 / 备注三列——都是表单里有写入口的内容字段（D289）。
    """

    __tablename__ = "functional_case"
    __table_args__ = (
        # 缺口⑥（设计 §4.5）：版本链——同一条用例的所有版本行共享 num 与 ref_id
        # （MS TestCaseService.java:572-573 原样继承），只有 id 不同。任何含
        # (project_id, num, ref_id) 的唯一约束都会让「编辑插新行」必撞，所以这里
        # **没有任何 num 相关唯一约束**（对齐 MS test_case 本体，V2 DDL 只有
        # PRIMARY KEY(id)）。防重靠应用层：跨版本插行只在 version_id 变化时发生 +
        # ref_id 血缘 + is_latest 唯一标记；num 的并发防线是 project_num_next 取号
        # 服务（services.py:197 MAX(num)+1），不是 DB 约束。旧约束
        # uq_functional_case_project_num 已由迁移 0115 drop。
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    num: Mapped[int] = mapped_column(Integer, nullable=False)
    module_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    template_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    priority: Mapped[str] = mapped_column(String(4), nullable=False, default="P2")
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    # D289：MS v2 用例表单的前置条件 / 分步步骤 / 备注 / 用例状态。
    # `steps` 存 JSON 文本（[{"desc": "...", "expected": "..."}]），只由 functional 服务读写；
    # 空 = 没有分步，不画假空行。`case_status` 的词表见上方 CASE_STATUSES。
    precondition: Mapped[str | None] = mapped_column(Text, nullable=True)
    steps: Mapped[str | None] = mapped_column(Text, nullable=True)
    remark: Mapped[str | None] = mapped_column(Text, nullable=True)
    case_status: Mapped[str] = mapped_column(String(24), nullable=False, default=CASE_STATUS_DEFAULT)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=STATUS_NORMAL, index=True)
    # D281：责任人（项目成员）。空 = 还没定人；写入方 = create/update/批量复制随抄，
    # 读方 = 列表/详情/统计 owner 轴。
    owner_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # D283：标签（逗号串，`shared/tags.py` 读写；空 = 无标签）。精确筛选走顶层 tag 参数。
    tags: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    # D295：所属项目版本（可空 = 旧数据/项目没启用版本）；新建时取默认版本。
    version_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # 缺口⑥（设计 §4.5）：版本链血缘键。同一条用例的多个版本共享 ref_id；首版
    # ref_id=id（同 MS createNewVersionOrNot 首版语义）。可空 = 旧数据未回填（迁移 0115
    # 已回填 ref_id=id，新代码不再写 NULL）。
    ref_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    # 缺口⑥：当前版本标记。同 ref_id 血缘内唯一 latest（1=是，0=否）。编辑插新行时
    # 旧行置 0、新行置 1；检出=以旧版本快照插新行（不改历史链）。
    is_latest: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=1, server_default="1")
    # 2026-12-11：列表拖拽排序位（0 = 从未排过，列表 ORDER BY 把它排到最后）。
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0, server_default="0")
    # D330（审计 A9）：需求单号。**只一列**，它同时是标识与显示文本——MS 的 `demand_name`
    # 只在手打单号那一路有值（`TestCaseService.batchRelateDemand:3530-3531` 非 other 时清空它），
    # 而我们没有需求平台选择器，第二列会是「画得出来、解不出人」的死选项（台账 §121.2）。
    # 120 与 MS 同宽（`V78__v1.8_release.sql:78`）：这列装的是别家系统的单号，长度不归我们定。
    # 写：create/update（三态）/批量编辑（三态）/批量复制（随抄）；读：详情+列表出参+高级搜索。
    demand_id: Mapped[str | None] = mapped_column(String(120), nullable=True, index=True)
    # 0125：MS 用例详情字段（全可空，存量数据为 NULL 不崩）。
    # case_type / method / test_id / other_test_name / step_model / step_description /
    # expected_result / demand_platform / demand_name 与 MS TestCaseDetail.vue、
    # CaseDetailComponent.vue、CaseBaseInfo.vue（关联需求平台级联）逐项对位。
    case_type: Mapped[str | None] = mapped_column(String(16), nullable=True)
    method: Mapped[str | None] = mapped_column(String(16), nullable=True)
    test_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    other_test_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    step_model: Mapped[str | None] = mapped_column(String(8), nullable=True)
    step_description: Mapped[str | None] = mapped_column(Text, nullable=True)
    expected_result: Mapped[str | None] = mapped_column(Text, nullable=True)
    demand_platform: Mapped[str | None] = mapped_column(String(64), nullable=True)
    demand_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class FunctionalCaseCustomField(Base):
    """用例自定义字段值（EAV，JSON 文本；同缺陷值表）。"""

    __tablename__ = "functional_case_custom_field"

    case_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    field_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    value: Mapped[str] = mapped_column(Text, nullable=False)


class FunctionalCaseComment(TimestampMixin, Base):
    """功能用例评论（两层嵌套；父删连子删）。"""

    __tablename__ = "functional_case_comment"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    case_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    parent_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    reply_user_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_by: Mapped[str] = mapped_column(String(36), nullable=False)


class FunctionalCaseFollower(Base):
    """用例关注人（D234）：真相是「这一行在不在」，不建 followed 冗余列。

    复合主键 (case_id, user_id)：同一人对同一条用例只有一行；`project_id` 冗余是为了
    「我关注的」列表能直接按项目过滤，与 D231 的 plan_follower 同形。用例删除时同事务删净。
    """

    __tablename__ = "functional_case_follower"

    case_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime(), nullable=False, default=lambda: datetime.now(UTC))


class FunctionalMinderNote(ProjectScopedMixin, Base):
    """脑图便签节点（D268，对齐 MS 的「空白节点」/`minder_extra_node`）。

    只挂在模块（`functional_module`）或其他便签之下，用来在脑图里写字组织思路；
    **用例仍只属于模块**（`functional_case.module_id` 指模块），便签不承载用例——
    这与 MS 的边界一致（MS 的用例也只挂模块，空白节点是并列的笔记层）。
    便签没有回收站：删便签连子便签一起删；它下面若还有模块/用例，服务层 409 拒绝。
    """

    __tablename__ = "functional_minder_note"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    parent_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class FunctionalCaseRelation(Base):
    """用例前后置关系边（有向；relation_type ∈ predecessor/successor）。

    `from_case_id` 的前置/后置是 `to_case_id`。同一个有向边只存一条；反向边由查询时按
    relation_type 解释，不双写（MS 用 graph_id 做图合并，我们没有图合并需求，不建那层）。
    """

    __tablename__ = "functional_case_relation"
    __table_args__ = (
        UniqueConstraint("project_id", "from_case_id", "to_case_id", name="uq_functional_case_relation"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    from_case_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    to_case_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    relation_type: Mapped[str] = mapped_column(String(16), nullable=False)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), nullable=False)


class FunctionalCaseAutomationLink(ProjectScopedMixin, TimestampMixin, Base):
    """功能用例 ↔ 自动化用例关联（D292，MS `test_case_test` 的等价面）。

    一条功能用例可以关联多条自动化用例（接口用例/场景/UI 用例/ADB 用例），一条自动化
    用例也可以被多条功能用例引用；唯一键防止同一次关联重复插入。它是「自动更新状态」
    开关找到回填对象的唯一依据——没有这张表，开关就是假门。

    删除功能用例时由 functional_case_delete 同事务删净；删除自动化用例本体不级联
    （关联是「当时挂过什么」的证据，对象没了，证据链仍在；与功能用例快照同口径）。
    """

    __tablename__ = "functional_case_automation_link"
    __table_args__ = (
        UniqueConstraint("project_id", "case_id", "subject_type", "subject_id",
                         name="uq_fc_auto_link"),
        Index("ix_fc_auto_link_subject", "project_id", "subject_type", "subject_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    case_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    subject_type: Mapped[str] = mapped_column(String(24), nullable=False)
    subject_id: Mapped[str] = mapped_column(String(36), nullable=False)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
