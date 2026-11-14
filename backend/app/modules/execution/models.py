"""运行记录 run_record（§4.3；1A 承载单接口调试/手动运行，1B 场景运行复用）。"""
from __future__ import annotations

from sqlalchemy import JSON, Integer, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, new_id


class RunRecord(ProjectScopedMixin, TimestampMixin, Base):
    __tablename__ = "run_record"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    subject_type: Mapped[str] = mapped_column(String(24), nullable=False)  # api_definition/api_case/scenario(1B)
    subject_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    subject_name: Mapped[str] = mapped_column(String(200), nullable=False)  # 快照名：对象删除后仍可读
    env_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    env_name: Mapped[str | None] = mapped_column(String(100), nullable=True)
    trigger: Mapped[str] = mapped_column(String(16), nullable=False)  # debug/manual/schedule/agent/webhook
    status: Mapped[str] = mapped_column(String(16), nullable=False)  # passed/failed/error
    status_code: Mapped[int | None] = mapped_column(Integer, nullable=True)
    elapsed_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)
    request_snapshot: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    response_snapshot: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    assertions: Mapped[list | None] = mapped_column(JSON, nullable=True)
    error: Mapped[str | None] = mapped_column(String(300), nullable=True)
    created_by: Mapped[str | None] = mapped_column(String(36), nullable=True)