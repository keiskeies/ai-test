"""D295：项目版本管理（对齐 MS 的 project_version + 资产 version_id）。

- `project_version`：项目内版本（open/closed + latest），一个项目同时只有一个 latest。
- `project_version_setting`：项目级「启用版本管理」开关（单独一张表，不动 project 表）。
- 五类资产加 `version_id`（可空；本迁移不回填存量，前端画「—」）。
  新建资产由服务层取项目默认版本（core/versioning.default_version_id），没有版本则留空。

「旧数据不回填假版本」这句口径已被 `0103` 推翻（业主 2026-12-13 裁定「保留回填，改
0065 的口径」）：新口径只挂到本项目**已存在**的 open+latest 那一行、挂不上就跳过，
不造 id，所以当年担心的「假版本」不成立了。本文件的动作（纯加列、零回填）照旧没错，
读它的人要知道的是：**存量 NULL 现在不再是终态**，判「这行为什么是 NULL」先看 0103。

Revision ID: 0065
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0065"
down_revision: str | None = "0064"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "project_version",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("description", sa.String(200), nullable=True),
        sa.Column("status", sa.String(16), nullable=False, server_default="open"),
        sa.Column("latest", sa.Boolean(), nullable=False, server_default="0"),
        sa.Column("publish_time", sa.DateTime(), nullable=True),
        sa.Column("start_time", sa.DateTime(), nullable=True),
        sa.Column("end_time", sa.DateTime(), nullable=True),
        sa.Column("create_user", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("project_id", "name", name="uq_project_version_name"),
    )
    op.create_index("ix_project_version_project", "project_version", ["project_id"])
    op.create_table(
        "project_version_setting",
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default="1"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("project_id"),
    )
    for table in ("functional_case", "scenario", "api_definition", "api_case", "perf_case"):
        op.add_column(table, sa.Column("version_id", sa.String(36), nullable=True))
        op.create_index(f"ix_{table}_version_id", table, ["version_id"])


def downgrade() -> None:
    for table in ("functional_case", "scenario", "api_definition", "api_case", "perf_case"):
        op.drop_index(f"ix_{table}_version_id", table_name=table)
        op.drop_column(table, "version_id")
    op.drop_table("project_version_setting")
    op.drop_index("ix_project_version_project", table_name="project_version")
    op.drop_table("project_version")
