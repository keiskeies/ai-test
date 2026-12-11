"""0101：接口依赖边 `api_definition_relation`（D505，对齐 MS「依赖关系」）。

## 为什么是新表而不是接口上的 JSON 列

一条边是 (source, target) 二元关系，且要被**两边**查（A 的前置 = 以 A 为 source；
谁把我当前置 = 以 A 为 target）。塞进 api_definition 的 JSON 里，反查一侧就得全表扫
JSON——这正是 MS 拆 `relationship_edge` 表的理由。

## 为什么只有 source/target 两列，没有 PRE/POST 列

MS 的 PRE/POST 是**查询时**的方向（`getBySourceId` / `getByTargetId`），不是边自身的
属性；存成列会让同一条边在两边各存一行，删一边另一边的就成了幽灵。

## 为什么唯一键不带 project_id

边两端都必须属于同一项目（写入口校验），project 前缀在这里是冗余；带上反而允许
「同 source/target、不同 project」的脏边。接口删除/回收侧会主动清边（不留悬空）。

## downgrade

drop 表。降级后依赖关系全部丢失——这是降级的真实代价，不往别处偷存。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0101"
down_revision: str | None = "0100"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.create_table(
        "api_definition_relation",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("source_id", sa.String(36), nullable=False, index=True),
        sa.Column("target_id", sa.String(36), nullable=False, index=True),
        sa.Column("created_at", sa.DateTime(), nullable=True),
        sa.Column("updated_at", sa.DateTime(), nullable=True),
        sa.UniqueConstraint("source_id", "target_id", name="uq_api_relation_pair"),
    )


def downgrade() -> None:
    op.drop_table("api_definition_relation")