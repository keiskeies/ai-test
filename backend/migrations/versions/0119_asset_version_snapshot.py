"""0119：asset_version_snapshot 表（资产版本历史快照，可回放 / 可 Diff 数据源）。

## 为什么建这张旁路快照表（不动 0115 版本链、不动乐观锁）

functional_case 已有 0115 版本链（同表 ref_id/is_latest，对齐 MS test_case）；api_case /
api_scenario 走 version 乐观锁（改即 +1，不留历史）。这张表补「历史可回放 / 可 Diff」这
半，是**旁路**：写路径在跨版本编辑时顺手落一条历史快照，读路径（版本 Diff / 历史列表，
后续端点）从这里取数据。它不改变 0115 版本链，也不改变乐观锁——两条既有机制原样保留。

MS 参照：接口/场景的版本历史走同表多行；本仓 api 域选择旁路快照（载荷进 content_json），
避免给热表（api_case / api_scenario 本行）背上全量历史列。

## 列

- id：String(36) 主键（new_id()）。
- project_id：String(36) NOT NULL。
- asset_type：String(32) NOT NULL。"api_case" / "api_scenario"（后续可扩展）。
- asset_id：String(36) NOT NULL。资产本行 id。
- ref_id：String(36) NULL。血缘键（首版=id，同 0115 语义）；快照按 (asset_type, ref_id) 归线。
- version_no：Integer NOT NULL。快照序（取该资产当前 version 值，1 起）。
- name_snapshot：String(255) NOT NULL。该版本的名字。
- content_json：JSON NOT NULL。该版本载荷快照（api_case=定义 JSON；api_scenario=step_graph 全量），Diff 的数据源。
- edit_note：String(512) NULL。编辑说明（对应 update 入参的备注）。
- created_by：String(36) NULL。该版本操作人。
- created_at/updated_at：TimestampMixin 同款两列。

## 索引

- ix_avs_project (project_id, asset_type, ref_id)：Diff / 历史列表主查询路径。
- uq_avs_ref_version (project_id, asset_type, ref_id, version_no)：同血缘同序不重
  （DB 约束兜底，防重与 0115 同款——不靠应用层自觉）。

## 零回填

新表零行。无快照 = 该资产还没发生过跨版本编辑，与加表前事实一致。

## downgrade

纯新表无存量回填：drop 表。历史快照是新增能力，回退不需要保留（同 0115 downgrade 口径）。

## 边界（本单只落表）

不建 ORM 模型、不动任何 services、不动 api_case/api_scenario 模型。版本 Diff / 历史列表的
读取端点是后续单，这里只把表落下来。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0119"
down_revision: str | None = "0118"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "asset_version_snapshot",
        sa.Column("id", sa.String(length=36), primary_key=True),
        sa.Column("project_id", sa.String(length=36), nullable=False),
        sa.Column("asset_type", sa.String(length=32), nullable=False),
        sa.Column("asset_id", sa.String(length=36), nullable=False),
        sa.Column("ref_id", sa.String(length=36), nullable=True),
        sa.Column("version_no", sa.Integer(), nullable=False),
        sa.Column("name_snapshot", sa.String(length=255), nullable=False),
        sa.Column("content_json", sa.JSON(), nullable=False),
        sa.Column("edit_note", sa.String(length=512), nullable=True),
        sa.Column("created_by", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint(
            "project_id", "asset_type", "ref_id", "version_no",
            name="uq_avs_ref_version",
        ),
    )
    op.create_index(
        "ix_avs_project",
        "asset_version_snapshot",
        ["project_id", "asset_type", "ref_id"],
    )


def downgrade() -> None:
    op.drop_index("ix_avs_project", table_name="asset_version_snapshot")
    op.drop_table("asset_version_snapshot")
