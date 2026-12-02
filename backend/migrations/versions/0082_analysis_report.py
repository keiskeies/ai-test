"""0082：分析域存档表 `analysis_report`（D343 / 审计 A2，台账 §139.4）。

「报表存档」存的是**查询配置 + 展示配置**（两份 JSON），不是数据本身——对齐 MS
`report-stat` 存配置不存数据的语义：列表页点开一份存档按存下的配置**实时重查**，
因此这张表**没有结果快照列**（存一张算出来的数＝造一份随用例/计划演化的腐数据）。
本刀只建表；四条只读端点（case-trend / case-count / plan-trend 复用现有表，无新表）
与存档 CRUD 住 `app/modules/analysis`（composition 层，跨模块取数走表名反射，
零横向 import 领域模块）。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0082`），
demo 库禁跑（禁令）。

Revision ID: 0082
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0082"
down_revision: str | None = "0081"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "analysis_report",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("name", sa.String(200), nullable=False),
        # JSON 不给 server_default：MySQL 的 JSON 列不允许字面量默认值（0072 同处理），
        # 空值由 ORM default（dict）兜。
        sa.Column("select_option", sa.JSON(), nullable=False),
        sa.Column("display_option", sa.JSON(), nullable=False),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("analysis_report")
