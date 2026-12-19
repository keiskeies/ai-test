"""审计日志模型（§4.9 S0 子集 + 0130 作用域/对象/字段变更列）。

0130 新增列全部可空、零回填：存量行是「当时没记过」——读时按 action 前缀派生对象类型/模块、
按 target=project_id 的旧口径回填项目/工作空间归属（不写库）。
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import JSON, Boolean, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, UtcDateTime, new_id


class AuditLog(Base):
    __tablename__ = "audit_log"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    ts: Mapped[datetime] = mapped_column(UtcDateTime(), index=True, nullable=False)
    user_id: Mapped[str | None] = mapped_column(String(36), index=True, nullable=True)
    entry: Mapped[str] = mapped_column(String(16), nullable=False)  # http / agent / schedule
    action: Mapped[str] = mapped_column(String(128), nullable=False)  # service 名或 REST 动作
    target: Mapped[str | None] = mapped_column(String(255), nullable=True)
    ok: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    diff: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    # 0130：作用域（workspace_id/project_id）+ 对象跳转信息 + 模块/标题 + 字段级 diff/请求详情
    workspace_id: Mapped[str | None] = mapped_column(String(36), index=True, nullable=True)
    project_id: Mapped[str | None] = mapped_column(String(36), index=True, nullable=True)
    object_type: Mapped[str | None] = mapped_column(String(64), nullable=True)
    object_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    object_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    module: Mapped[str | None] = mapped_column(String(64), nullable=True)
    title: Mapped[str | None] = mapped_column(String(255), nullable=True)
    changes: Mapped[dict | list | None] = mapped_column(JSON, nullable=True)
    request: Mapped[dict | None] = mapped_column(JSON, nullable=True)
