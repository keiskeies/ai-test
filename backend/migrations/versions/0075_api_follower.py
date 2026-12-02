"""0075：接口域关注人三类（D333，审计 A23）。

一条迁移建三张表：`api_definition_follower` / `api_case_follower` / `scenario_follower`。
先例是 0028 一条建 `defect_follower` + `defect_comment`——同一刀开的同类表不必一人一份迁移。

形状逐字照 `plan_follower`（0043）与 `functional_case_follower`（models 侧 D234）：

- **复合主键 (obj_id, user_id)**：同一人对同一对象只有一行，唯一性由主键给，不另建唯一键。
- **不建 `followed` 冗余列**：真相是「这一行在不在」。加一列布尔就得再管它的置位/清位，
  而那正是能写歪的地方（台账 §125.3）。
- **`project_id` 冗余且带索引**：为的是「只看我关注的」那条列表 SQL 能直接按项目过滤
  （`services.py` 里 `followed_by_me` 的 `IN (SELECT ...)`），不用回表连主对象。
- **无外键**：全仓纪律，级联在删除服务里显式写（见 `api_definition_purge` /
  `api_case_purge` / `scenario_purge` 三处 purge 里新加的 delete）。软删（回收站）**不清**
  关注行——与功能用例同款：恢复后关注还在。

三张表分开而不是一张 `api_follower(object_type, obj_id, user_id)`：`object_type` 那种
「一列顶三张表」的写法会把每一张的项目/索引/级联混进同一个 WHERE，且与本仓既有关注表
（plan/defect/functional_case）的形状不一致。跟仓里走，不跟想象走。
（评审域当时**没有**关注表——那是 D334 的活，见 0076。这句先前写成「四类含 review」是错的。）

down 与 0072/0074 同法在临时库真跑 upgrade → downgrade -1 → upgrade
（`scripts/check_migration_down.py 0075`，`EXPECT["0075"]` 点名这三张表），demo 库禁跑（禁令）。

Revision ID: 0075
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0075"
down_revision: str | None = "0074"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# (表名, 主对象列名)：三条同构，建成一样、删回去也一样，差异只有名字。
_TABLES: tuple[tuple[str, str], ...] = (
    ("api_definition_follower", "definition_id"),
    ("api_case_follower", "case_id"),
    ("scenario_follower", "scenario_id"),
)


def upgrade() -> None:
    for table, obj_col in _TABLES:
        op.create_table(
            table,
            sa.Column(obj_col, sa.String(36), primary_key=True),
            sa.Column("user_id", sa.String(36), primary_key=True),
            sa.Column("project_id", sa.String(36), nullable=False, index=True),
            sa.Column("created_at", sa.DateTime(), nullable=False),
        )


def downgrade() -> None:
    for table, _ in _TABLES:
        op.drop_table(table)
