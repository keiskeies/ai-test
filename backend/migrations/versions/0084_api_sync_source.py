"""0084：OpenAPI 在线同步源表 `api_sync_source`（D345 / 审计 A17，台账 §145）。

URL 拉取 + 解析管道早已存在（import_services._fetch_url + importers），本仓缺的只是
「谁存这个 URL + 谁来定时打它」。本表存这份配置：url / source(openapi3|swagger2) /
module_id（同步落库的归属，§145.4 唯一写入点）/ last_result（最近一次同步回执 JSON，
与 schedule_task.last_run 同形状——同步腿不新开历史表，§145.3 裁定 5）。
schedule_task(subject_type="openapi_sync", subject_id=本表 id) 指到这一行。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0084`）。

Revision ID: 0084
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0084"
down_revision: str | None = "0083"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "api_sync_source",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("url", sa.String(500), nullable=False),
        sa.Column("source", sa.String(16), nullable=False, server_default="openapi3"),
        sa.Column("module_id", sa.String(36), nullable=True),
        # JSON 不给 server_default（MySQL JSON 列不许字面量默认，0072/0082 同处理）；
        # 空回执由 ORM 兜（None）。
        sa.Column("last_result", sa.JSON(), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Index("ix_api_sync_source_project_id", "project_id"),
    )


def downgrade() -> None:
    op.drop_table("api_sync_source")
