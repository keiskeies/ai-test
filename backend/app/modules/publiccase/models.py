"""跨项目公共用例库（D294）：库 / 快照条目 / 授权项目。

口径：
- 库归属一个项目（写与授权只认这个项目），但可见范围由 visibility 决定，
  跨项目复用是它的存在理由；`project_id` 不是可见性边界。
- 条目是**快照**：从源项目的 functional_case 复制内容字段落库，不持活引用。
  源用例删除/改名都不影响条目；复制回项目时另建一条新的 functional_case。
- 授权表只管 restricted 库的读；public 库所有项目可读，但写/授权仍只归归属项目。
"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import Index, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, UtcDateTime, new_id

VISIBILITY_PUBLIC = "public"
VISIBILITY_RESTRICTED = "restricted"
VISIBILITIES: tuple[str, ...] = (VISIBILITY_PUBLIC, VISIBILITY_RESTRICTED)

CASE_STATUS_DEFAULT = "prepare"

# 优先级 / 用例状态词表与 functional.models 同值（P0/P1/P2/P3；prepare/underway/completed）。
# 本模块不横向 import functional（模块边界），就地留一份同值常量供 schema 校验；
# 改动必须两侧同步（functional.models.PRIORITIES / CASE_STATUSES 是那边真相）。
PRIORITIES: tuple[str, ...] = ("P0", "P1", "P2", "P3")
CASE_STATUSES: tuple[str, ...] = ("prepare", "underway", "completed")


class PublicCaseLibrary(ProjectScopedMixin, Base):
    """库本体。`project_id` = 归属项目；created_at/updated_at 来自 ProjectScopedMixin。"""

    __tablename__ = "public_case_library"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)
    description: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    visibility: Mapped[str] = mapped_column(
        String(16), nullable=False, default=VISIBILITY_PUBLIC, index=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class PublicCaseItem(TimestampMixin, Base):
    """条目快照。字段与 functional_case 的内容列对齐，但不带它的 id/num/template。"""

    __tablename__ = "public_case_item"
    __table_args__ = (
        Index("ix_public_case_item_library", "library_id"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    library_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    case_name: Mapped[str] = mapped_column(String(255), nullable=False)
    priority: Mapped[str] = mapped_column(String(4), nullable=False, default="P2")
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    precondition: Mapped[str | None] = mapped_column(Text, nullable=True)
    # steps 存 JSON 文本（[{"desc": "...", "expected": "..."}]），只由本模块读写。
    steps: Mapped[str | None] = mapped_column(Text, nullable=True)
    remark: Mapped[str | None] = mapped_column(Text, nullable=True)
    case_status: Mapped[str] = mapped_column(String(24), nullable=False, default=CASE_STATUS_DEFAULT)
    tags: Mapped[str | None] = mapped_column(String(1000), nullable=True)
    source_project_id: Mapped[str] = mapped_column(String(36), nullable=False)
    source_case_id: Mapped[str] = mapped_column(String(36), nullable=False)
    added_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


class PublicCaseGrant(Base):
    """restricted 库可读项目白名单。public 库不靠这张表，也不写它。"""

    __tablename__ = "public_case_grant"
    __table_args__ = (
        UniqueConstraint("library_id", "project_id", name="uq_public_case_grant"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    library_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(
        UtcDateTime(), nullable=False, default=lambda: datetime.now(UTC))
