"""Agent 域模型（§4.10）：session / run / message(append-only) / approval。"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import JSON, BigInteger, DateTime, Integer, String, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, new_id


def _now() -> datetime:
    return datetime.now(UTC)


class AgentSession(Base):
    __tablename__ = "agent_session"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    user_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    title: Mapped[str] = mapped_column(String(200), nullable=False, default="新会话")
    mode: Mapped[str] = mapped_column(String(8), nullable=False, default="ASK")  # PLAN/ASK/FULL
    model_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    thinking: Mapped[str] = mapped_column(String(8), nullable=False, default="medium")  # off/low/medium/high
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="active")  # active/archived
    created_at: Mapped[str] = mapped_column(DateTime, nullable=False, default=_now, server_default=func.now())


class AgentRun(Base):
    __tablename__ = "agent_run"
    __table_args__ = (UniqueConstraint("session_id", "seq", name="uq_agent_run_seq"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    session_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    seq: Mapped[int] = mapped_column(Integer, nullable=False)  # 会话内第几轮
    status: Mapped[str] = mapped_column(String(16), nullable=False, default="RUNNING")
    # RUNNING/WAIT_APPROVAL/DONE/CANCELLED/ERROR
    lease_owner: Mapped[str | None] = mapped_column(String(64), nullable=True)
    error: Mapped[str | None] = mapped_column(String(500), nullable=True)
    created_at: Mapped[str] = mapped_column(DateTime, nullable=False, default=_now, server_default=func.now())


class AgentMessage(Base):
    """append-only 事件流：永不 UPDATE/DELETE（§9.9b）。seq 会话内单调，是续传真相。"""

    __tablename__ = "agent_message"
    __table_args__ = (UniqueConstraint("session_id", "seq", name="uq_agent_message_seq"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    session_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    run_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    seq: Mapped[int] = mapped_column(BigInteger, nullable=False)
    type: Mapped[str] = mapped_column(String(24), nullable=False)
    payload: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    created_at: Mapped[str] = mapped_column(DateTime, nullable=False, default=_now, server_default=func.now())


class AgentApproval(Base):
    __tablename__ = "agent_approval"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    run_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    tool_call_id: Mapped[str] = mapped_column(String(64), nullable=False)
    tool_name: Mapped[str] = mapped_column(String(100), nullable=False)
    args: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)
    decision: Mapped[str | None] = mapped_column(String(16), nullable=True)  # approve/deny/NULL=pending
    comment: Mapped[str | None] = mapped_column(String(500), nullable=True)
    decided_at: Mapped[str | None] = mapped_column(DateTime, nullable=True)
