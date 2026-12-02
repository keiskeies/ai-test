"""0066：模型供应商（provider）层 + 模型档案字段。

- `model_provider`：一家厂商 / 一个网关一条记录（地址、密钥、协议、重试策略），
  模型挂在它下面；密钥仍走 Fernet，回显恒打码。
- `model_config` 加 4 列：provider_id / display_name / input_modalities / reasoning_levels。
  provider_id 为空的旧行照旧可用（老路径读 base_url + api_key_enc，不改行为）。
- model_type 允许 RERANK（String(16) 装得下，仅语义扩展，无 DDL）。

Revision ID: 0066
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0066"
down_revision: str | None = "0065"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "model_provider",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("name", sa.String(100), nullable=False),
        sa.Column("provider_type", sa.String(40), nullable=False, server_default="custom"),
        sa.Column("api_base", sa.String(500), nullable=False, server_default=""),
        sa.Column("api_key_enc", sa.String(1000), nullable=True),
        sa.Column("protocol", sa.String(32), nullable=False, server_default="openai_chat"),
        sa.Column("retry_policy", sa.String(24), nullable=False, server_default="default"),
        sa.Column("enabled", sa.Boolean(), nullable=False, server_default="1"),
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("name", name="uq_model_provider_name"),
    )
    op.add_column("model_config", sa.Column("provider_id", sa.String(36), nullable=True))
    op.add_column("model_config", sa.Column("display_name", sa.String(100), nullable=True))
    op.add_column("model_config", sa.Column("input_modalities", sa.JSON(), nullable=True))
    op.add_column("model_config", sa.Column("reasoning_levels", sa.JSON(), nullable=True))
    op.create_index("ix_model_config_provider_id", "model_config", ["provider_id"])


def downgrade() -> None:
    op.drop_index("ix_model_config_provider_id", table_name="model_config")
    op.drop_column("model_config", "reasoning_levels")
    op.drop_column("model_config", "input_modalities")
    op.drop_column("model_config", "display_name")
    op.drop_column("model_config", "provider_id")
    op.drop_table("model_provider")
