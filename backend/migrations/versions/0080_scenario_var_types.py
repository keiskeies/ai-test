"""0080：scenario 加 `var_types` 一列（D352 参数化变量·LIST 腿，台账 §210.34）。

参数化变量（MS 5 类型 CONSTANT/LIST/CSV/COUNTER/RANDOM，我们此前只有常量层 `variables`）的
「存哪」裁定（§210.34.2）：不改变量层形状（6 处 `dict[str,str]` schema 与两处 `str(k):str(v)`
强转点原样不动，零 422 陷阱），另开一列 `var_types`（key→类型，NULL＝全常量＝今天行为、零回填）。

本迁移只加列；值仍存 `variables`，展开在 run 装配期（`shared/vars.expand_list_vars`）。
本刀只实现无状态的 LIST 腿（装配期 `split(",")` 展开成 `k_1…k_n`）；counter/random/csv 是
有状态腿（游标／计数轴），各自另开刀，不在本列的形状里假装已支持。

⚠ 纯加列在整库快照差集里看不见（没有新表），真判据在 `tests/test_d352_list_vars.py`：
列在、装配期展开落库、未标类型的场景行为逐字不变。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0080`，
`EXPECT["0080"] = []`），demo 库禁跑（禁令）。

Revision ID: 0080
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0080"
down_revision: str | None = "0079"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("scenario",
                  sa.Column("var_types", sa.JSON(), nullable=True))


def downgrade() -> None:
    op.drop_column("scenario", "var_types")
