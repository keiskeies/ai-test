"""用例评审域（D194）：评审、评审模块树、评审↔用例、评审人、结论历史。

**与 MS 的主动差异**（D194 计划，逐条对应取证 §C）：
- 不建 `ARCHIVED` 状态、不建零写入的快照归档表、不复制 `PREPARE/PREPARED` 拼写。
- 不在四处存状态：`case_review` 不存 status/pass_rate/case_count；评审状态与通过率
  **读时聚合**。每条用例的当前结论存 `case_review_case.result`（pending/pass/fail），
  由提交结论的同一事务重算——不是 MS 的 @Async 吞异常增量。
- 评审人只有一张表（per-case），没有 MS 的 review-level 复制表；编辑评审人 = 显式
  对受影响用例 replace/append。
- 结论历史 append-only；重新提审把旧结论置 `active=False` 并打 `re_review` 标，
  不建 `deleted/abandoned` 两个 BIT 墓碑。
"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import Boolean, Integer, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, UtcDateTime, new_id

PASS_RULES: tuple[str, ...] = ("single", "multiple")
CASE_RESULTS: tuple[str, ...] = ("pending", "pass", "fail")
RESULT_ACTIONS: tuple[str, ...] = ("suggestion", "pass", "fail")
REVIEW_STATUSES: tuple[str, ...] = ("not_started", "in_review", "completed")
# 0125：评审生命周期阶段（对齐 MS TestCaseReviewList.vue:212-216 / TestPlanStatusButton.vue
# 的 Prepare/Underway/Completed/Finished/Archived）。与读时聚合的 `status`
# （not_started/in_review/completed）是两回事：status 答「用例评完没有」，stage 答
# 「这个评审流程走到哪一步」，两个轴互不覆盖。列可空，存量行按 status 派生回退。
REVIEW_STAGES: tuple[str, ...] = ("prepare", "underway", "completed", "finished", "archived")
REVIEW_STAGE_DEFAULT = "prepare"
STATUS_NORMAL = "normal"
STATUS_RECYCLED = "recycled"


class CaseReviewModule(ProjectScopedMixin, TimestampMixin, Base):
    """评审专用模块树（与功能用例树是两棵；删除非空拒绝，不级联删评审）。"""

    __tablename__ = "case_review_module"
    __table_args__ = (
        UniqueConstraint("project_id", "parent_id", "name", name="uq_case_review_module_parent_name"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    parent_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=STATUS_NORMAL)


class CaseReview(ProjectScopedMixin, TimestampMixin, Base):
    __tablename__ = "case_review"
    __table_args__ = (
        UniqueConstraint("project_id", "num", name="uq_case_review_project_num"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    num: Mapped[int] = mapped_column(Integer, nullable=False)
    module_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    pass_rule: Mapped[str] = mapped_column(String(8), nullable=False, default="single")
    # D291：标签逗号串（shared/tags.py 统一读写，精确筛选用 FIND_IN_SET）；空 = 无标签。
    tags: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    start_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    end_at: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    # 是否已有人提交过结论（只为状态筛选/展示；结论本身的真相在关联行与历史里）
    started: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    # 0125：评审生命周期阶段（REVIEW_STAGES；NULL = 旧数据/未显式推进，读侧按派生 status 回退）
    stage: Mapped[str | None] = mapped_column(String(16), nullable=True, index=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class CaseReviewCase(ProjectScopedMixin, TimestampMixin, Base):
    """评审↔用例。`result` 是该用例在当前评审里的**当前结论**（唯一写入口 = 提交/重审）。"""

    __tablename__ = "case_review_case"
    __table_args__ = (
        UniqueConstraint("review_id", "case_id", name="uq_case_review_case_pair"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    review_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    case_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    sort: Mapped[int] = mapped_column(Integer, nullable=False, default=0)
    result: Mapped[str] = mapped_column(String(8), nullable=False, default="pending")
    re_review: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class CaseReviewReviewer(Base):
    """(评审, 用例, 评审人) —— 唯一一张评审人表，不复制 review-level 版本。"""

    __tablename__ = "case_review_reviewer"

    review_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    case_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)


class CaseReviewResult(Base):
    """结论历史（append-only）。同一用户的新结论会把旧结论 active=False（不删行）。"""

    __tablename__ = "case_review_result"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    review_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    case_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False)
    action: Mapped[str] = mapped_column(String(16), nullable=False)
    comment: Mapped[str | None] = mapped_column(Text, nullable=True)
    active: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    created_at: Mapped[datetime] = mapped_column(UtcDateTime(), nullable=False)


class CaseReviewFollower(Base):
    """评审关注人（D334，审计 A7）：真相是「这一行在不在」，不建 followed 冗余列。

    形状与 `ApiDefinitionFollower`（D333）/ `plan_follower`（0043）逐字同构：复合主键
    (review_id, user_id) 一人一条，`project_id` 冗余带索引给列表页 `followed_by_me`
    直接按项目过滤。**无外键**（全仓纪律），级联写在 `review_delete` 里显式删。

    与接口/用例那三类唯一的差别：**评审没有回收站**，`review_delete` 是硬删，所以这里
    不存在「软删不清、恢复后关注还在」那一条分叉——删了评审就必须清掉关注行。
    """

    __tablename__ = "case_review_follower"

    review_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    user_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime(), nullable=False, default=lambda: datetime.now(UTC))


class CaseReviewComment(TimestampMixin, Base):
    """评审内某条用例的评论 `case_review_comment`（D675）：两层嵌套（parent_id 为空 = 顶层）。

    **逐字段同形于 `DefectComment`（defect/models.py:244）与 `FunctionalCaseComment`
    （functional/models.py:107）**：只有「被评论对象怎么定位」这一处必然不同——缺陷是一根
    `defect_id`、功能用例是一根 `case_id`，评审里的一条评论说的是「**这个评审里的这条用例**」，
    所以是 `review_id + case_id` 两根。MS 侧同一张表把这件事做成了 `case_id + belong_id +
    type='REVIEW'` 三列（`TestCaseComment.java:9-25`）：`type` 是把三类评论塞进一张表的判别式，
    `belong_id` 就是我们的 `review_id`，而我们的评论本来就按域分表，`type` 恒为 REVIEW ⇒ 不建
    （建了就是给全表加一个只有一个取值的列，读的人还得记住「别处不会出现第二个值」）。

    - `reply_user_id`：回复时冗余记录被回复者（MS 无此列——v2.10 的评论压根没有父子关系，
      `TestCaseComment` 里没有 parent，做这件事的是 v3）。口径与 defect/functional 逐字同源，
      服务端从父评论算，不由客户端报。
    - MS 的 `status`（Pass/UnPass/Again/…）**不建**：那族值是「提交结论时顺带记一笔留痕」的
      产物（`TestCaseCommentService.java:74-82`），而本仓的结论真相在
      `case_review_result`（append-only 历史，比评论列得清），留痕没有第二个写入方。
      没有写入方的列就是债（与 defect 不建 `notifier` 同裁定）。
    - 删除父评论同事务删子评论；**移除用例 / 删除评审时评论跟着走**（MS 同语义：
      `TestReviewTestCaseService.java:156` 的 `deleteByBelongIdAndCaseId`）。全库无外键，
      级联必须写在 services 里。
    - 项目域：按 `project_id` 显式过滤，与评审本体同一道门。
    """

    __tablename__ = "case_review_comment"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    review_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    case_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    parent_id: Mapped[str | None] = mapped_column(String(36), nullable=True, index=True)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    reply_user_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_by: Mapped[str] = mapped_column(String(36), nullable=False)

