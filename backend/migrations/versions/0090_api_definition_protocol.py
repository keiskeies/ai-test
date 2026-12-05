"""0090：api_definition 加 `protocol` 一列（D399 多协议：HTTP/TCP/SQL…）。

协议是行级真相：列表筛选、模块树计数、版本视图都要 SQL 可判定，不能塞进 request JSON
（那只会让所有旧读取方先解判别式）。旧数据全部是 HTTP，回填 'http' 后行为零变化。

`method/path` 刻意保持 NOT NULL：非 HTTP 行由后端派生展示投影（TCP → `TCP`/`host:port`，
SQL → `SQL`/数据源 id），这样列表、搜索、工作台、导入冲突键都不用改可空性。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0090`，
`EXPECT["0090"] = []`）。

Revision ID: 0090
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0090"
down_revision: str | None = "0089"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "api_definition",
        sa.Column("protocol", sa.String(length=16), nullable=False,
                  server_default="http"),
    )
    # 显式回填：MySQL 加带默认值的 NOT NULL 列通常不重写表，但让「旧行=HTTP」在迁移里可见，
    # 不依赖 server_default 的隐式行为。
    op.execute("UPDATE api_definition SET protocol = 'http' WHERE protocol IS NULL OR protocol = ''")
    op.create_index("ix_api_definition_project_protocol", "api_definition",
                    ["project_id", "protocol"])


def downgrade() -> None:
    op.drop_index("ix_api_definition_project_protocol", table_name="api_definition")
    op.drop_column("api_definition", "protocol")
