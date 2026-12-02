"""0083：对象变更时间线表 `object_change`（D344 / 审计 A12 + B14，台账 §141）。

append-only 的「谁在什么时候把什么从 A 改成 B」流水，住 `app/shared/object_change`
（基座层，defect/env 等领域模块各调 `record_change` 一次，不造横向 import）。
排序用 `seq`（对象内 1,2,3…）不用 ts——MySQL DATETIME 秒级精度，同秒两次改分不出
先后（照抄 plan_functional_exec_history 的纪律）。行不可变（无 update/delete 服务）。

审计表 audit_log 一行不动（它是 D23 身份硬门，是业主核查 Pilot 的镜子，不是给
项目成员看的对象历史）。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0083`）。

Revision ID: 0083
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0083"
down_revision: str | None = "0082"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "object_change",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("object_type", sa.String(32), nullable=False),
        sa.Column("object_id", sa.String(36), nullable=False),
        sa.Column("seq", sa.Integer(), nullable=False),
        sa.Column("actor_id", sa.String(36), nullable=True),
        sa.Column("action", sa.String(128), nullable=False),
        sa.Column("entry", sa.String(16), nullable=False),
        # JSON 不给 server_default（0072/0082 同处理）；空 changes 由写入口过滤（不记空行）。
        sa.Column("changes", sa.JSON(), nullable=True),
        sa.Column("ts", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.Index("ix_object_change_project_id", "project_id"),
        sa.Index("ix_object_change_actor_id", "actor_id"),
        sa.Index("ix_object_change_object_seq", "object_type", "object_id", "seq"),
    )


def downgrade() -> None:
    op.drop_table("object_change")
