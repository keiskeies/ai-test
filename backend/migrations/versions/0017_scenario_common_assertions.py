"""T20b：scenario.common_assertions —— 场景级公共断言（执行期对最后一步响应求值）。

R85 落地修正：公共断言是 T20 交付里唯一的静默缺口（表无列、schema 无字段、引擎不求值、
UI 无入口）。「计划里有、代码里没有、台账里也没记」是 §13 纪律 1 禁的那类，补交付为 T20b。
列可空：NULL 与 [] 等价 = 不启用（老场景零行为变化）。

Revision ID: 0017
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0017"
down_revision: str | None = "0016"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("scenario", sa.Column("common_assertions", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("scenario", "common_assertions")
