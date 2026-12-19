"""工作台自有表（composition 层的簿记，不承载业务资产）。

目前只有一张 `workbench_ignored_item`：用户把某条待办从自己的待办里「忽略」掉。
它只回答「这个人不想再看到这条」，不改被忽略对象本身——所以待办谓词用 NOT EXISTS
叠在 todo_queries 上，对象在列表/详情/报告里照常存在，计数也跟着同一条谓词走。
"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import DateTime, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, new_id


class WorkbenchIgnoredItem(Base):
    __tablename__ = "workbench_ignored_item"
    __table_args__ = (
        UniqueConstraint("project_id", "user_id", "bucket", "subject_id",
                         name="uq_workbench_ignored_item"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    bucket: Mapped[str] = mapped_column(String(32), nullable=False)
    subject_id: Mapped[str] = mapped_column(String(36), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime, nullable=False, default=lambda: datetime.now(UTC).replace(tzinfo=None))
