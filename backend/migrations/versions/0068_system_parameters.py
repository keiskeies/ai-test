"""0068：平台级基础参数表（站点 / 监控 / 浏览器网格 / 帮助文档）。

Revision ID: 0068
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0068"
down_revision: str | None = "0067"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "system_parameter",
        sa.Column("key", sa.String(length=64), primary_key=True),
        # 不给 server_default：MySQL 拒绝 TEXT 列带 DEFAULT（错误 1101），空值由 ORM 侧 default="" 兜底。
        sa.Column("value", sa.Text(), nullable=False),
        sa.Column("updated_by", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("system_parameter")
