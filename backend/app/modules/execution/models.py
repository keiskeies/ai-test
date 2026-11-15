"""运行记录 run_record（§4.6）。1A 承载单接口调试；1B 起作为报告主体：

started_at/finished_at 是执行真实窗口，stats 是统计口径，summary_graph 是「步骤树 +
每步结果」快照——报告页因此不依赖场景/用例是否仍存在（§14 自包含条款）。
"""
from __future__ import annotations

from datetime import datetime

from sqlalchemy import JSON, DateTime, Integer, SmallInteger, String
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
    # ---- 1B（迁移 0014）：报告主体与执行编排字段；全部可空，1A 老记录读出来是 None ----
    started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    finished_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    stats: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # {total,pass,fail,skip,rows_total}
    summary_graph: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # step_graph + 每 key 结果
    lease_owner: Mapped[str | None] = mapped_column(String(64), nullable=True)  # 领取该 run 的 worker
    cancel_requested: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=0, server_default="0")
    max_runtime_ms: Mapped[int | None] = mapped_column(Integer, nullable=True)  # §8.2；空=用全局默认
