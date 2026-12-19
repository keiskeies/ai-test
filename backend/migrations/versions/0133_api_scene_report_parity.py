"""0133：接口/场景对齐 MeterSphere（场景基础信息与执行配置、报告批量隐藏投影）。

本迁移只给 `scenario` 加可空/带默认值的列，存量数据零回填——新列在旧数据上都是
「当时没记过」这一档，不改写任何既有行的语义：

1. `scenario.description`（String(1000)，可空）：场景描述（编辑器基础信息表单字段）。
2. `scenario.share_cookie`（Boolean，NOT NULL，server_default 0）：场景级共享 Cookie
   开关（对齐 MS 场景编辑器 share cookie；默认 false = 旧场景行为逐字不变）。
3. `scenario.headers`（JSON，可空）：场景级公共请求头 `{name: value}`（编辑「变量管理」
   弹窗的请求头 Tab；NULL = 未配置，旧场景零变化）。
4. `scenario.env_group_id`（String(36)，可空，索引）：场景绑定的环境组（对齐 MS 场景
   环境组选择；NULL = 未绑定，旧行为不变；不做外键，全仓无外键纪律）。

## downgrade

逐项 drop（索引先于列）。不重建被删数据（列都可空或有默认值）。

Revision ID: 0133
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0133"
down_revision: str | None = "0132"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("scenario", sa.Column("description", sa.String(1000), nullable=True))
    op.add_column("scenario", sa.Column("share_cookie", sa.Boolean(), nullable=False,
                                        server_default="0"))
    op.add_column("scenario", sa.Column("headers", sa.JSON(), nullable=True))
    op.add_column("scenario", sa.Column("env_group_id", sa.String(36), nullable=True))
    op.create_index("ix_scenario_env_group_id", "scenario", ["env_group_id"])


def downgrade() -> None:
    op.drop_index("ix_scenario_env_group_id", table_name="scenario")
    op.drop_column("scenario", "env_group_id")
    op.drop_column("scenario", "headers")
    op.drop_column("scenario", "share_cookie")
    op.drop_column("scenario", "description")
