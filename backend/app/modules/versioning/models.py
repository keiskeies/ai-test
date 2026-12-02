"""项目版本模型（D295，对齐 MS project_version / version_enable）。"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import Boolean, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, UtcDateTime, new_id

VERSION_STATUSES: tuple[str, ...] = ("open", "closed")


class ProjectVersion(ProjectScopedMixin, TimestampMixin, Base):
    __tablename__ = "project_version"
    __table_args__ = (UniqueConstraint("project_id", "name", name="uq_project_version_name"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    description: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # open = 出现在版本下拉；closed = 只保留历史（MS 同语义）
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="open")
    # 每个项目同时只有一个 latest；set_latest 服务先全量置 false 再置 true。
    latest: Mapped[bool] = mapped_column(Boolean, nullable=False, default=False)
    publish_time: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    start_time: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    end_time: Mapped[datetime | None] = mapped_column(UtcDateTime(), nullable=True)
    create_user: Mapped[str | None] = mapped_column(String(36), nullable=True)


class ProjectVersionSetting(TimestampMixin, Base):
    __tablename__ = "project_version_setting"

    project_id: Mapped[str] = mapped_column(String(36), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
