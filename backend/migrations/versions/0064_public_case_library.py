"""D294：跨项目公共用例库三张表。

`public_case_library` 是跨项目资产：归属项目决定写/授权，visibility 决定读面。
`public_case_item` 是从源项目 functional_case 复制的快照，不持活引用（源删不影响）。
`public_case_grant` 只控制 restricted 库可被哪些项目读；全仓零外键，级联在应用层。

Revision ID: 0064
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0064"
down_revision: str | None = "0063"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "public_case_library",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("description", sa.String(1000), nullable=True),
        sa.Column("visibility", sa.String(16), nullable=False, server_default="public"),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_public_case_library_project_id", "public_case_library", ["project_id"])
    op.create_index("ix_public_case_library_visibility", "public_case_library", ["visibility"])

    op.create_table(
        "public_case_item",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("library_id", sa.String(36), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("case_name", sa.String(255), nullable=False),
        sa.Column("priority", sa.String(4), nullable=False, server_default="P2"),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("precondition", sa.Text(), nullable=True),
        sa.Column("steps", sa.Text(), nullable=True),
        sa.Column("remark", sa.Text(), nullable=True),
        sa.Column("case_status", sa.String(24), nullable=False, server_default="prepare"),
        sa.Column("tags", sa.String(1000), nullable=True),
        sa.Column("source_project_id", sa.String(36), nullable=False),
        sa.Column("source_case_id", sa.String(36), nullable=False),
        sa.Column("added_by", sa.String(36), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_public_case_item_library_id", "public_case_item", ["library_id"])

    op.create_table(
        "public_case_grant",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("library_id", sa.String(36), nullable=False),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("library_id", "project_id", name="uq_public_case_grant"),
    )
    op.create_index("ix_public_case_grant_library_id", "public_case_grant", ["library_id"])
    op.create_index("ix_public_case_grant_project_id", "public_case_grant", ["project_id"])


def downgrade() -> None:
    op.drop_index("ix_public_case_grant_project_id", table_name="public_case_grant")
    op.drop_index("ix_public_case_grant_library_id", table_name="public_case_grant")
    op.drop_table("public_case_grant")
    op.drop_index("ix_public_case_item_library_id", table_name="public_case_item")
    op.drop_table("public_case_item")
    op.drop_index("ix_public_case_library_visibility", table_name="public_case_library")
    op.drop_index("ix_public_case_library_project_id", table_name="public_case_library")
    op.drop_table("public_case_library")
