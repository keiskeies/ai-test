"""0118：project_num_config 表（D640 P1，用例/缺陷编号配置面）。

## 为什么新建这张表而不是给 num_sequence 加列

`num_sequence` 是取号**计数器**（热路径：每次造资产都 ON DUPLICATE KEY UPDATE 它），
语义是「下一个将分配的值」。编号**配置**（前缀/起始/步长）是另一回事：它是用户设定的规则，
低频读（取号时读一次、配置页读写）。混在一张表里会让热表背上配置列，且「改配置」与「取号」
争同一行的写锁。分表后：配置表低频、计数器热路径不变（project_num_next 的 SQL 一字不改）。

MS 参照：customNum 配置（前缀 + 起始 + 步长）独立于取号计数，本仓同形。

## 列

- project_id + scene：联合主键（每项目每场景一行配置；scene 词表见 shared/custom_fields.SCENES）。
- prefix：String(32) 可空。编号前缀（如 "QC-"），空 = 无前缀（纯数字）。
- start_num：Integer NOT NULL DEFAULT 100001。起始号（与 NUM_INIT 同默认）。
- step：Integer NOT NULL DEFAULT 1。步长（每次取号加多少）。
- created_at/updated_at：TimestampMixin 同款两列。

## 零回填

新表零行。无配置 = 用默认（start_num=100001, step=1, 无前缀），与加表前事实一致。

## downgrade

drop 表。num_sequence（计数器）一行不动——配置没了，取号回到默认规则。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0118"
down_revision: str | None = "0117"


def upgrade() -> None:
    op.create_table(
        "project_num_config",
        sa.Column("project_id", sa.String(length=36), primary_key=True),
        sa.Column("scene", sa.String(length=24), primary_key=True),
        sa.Column("prefix", sa.String(length=32), nullable=True),
        sa.Column("start_num", sa.Integer(), nullable=False, server_default=sa.text("100001")),
        sa.Column("step", sa.Integer(), nullable=False, server_default=sa.text("1")),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("project_num_config")
