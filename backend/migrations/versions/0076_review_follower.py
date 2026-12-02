"""0076：评审关注人（D334，审计 A7）。

`case_review_follower` 一条表，形状逐字照 0075 的三张与 0043 的 `plan_follower`：

- **复合主键 (review_id, user_id)**：同一人对同一评审只有一行，唯一性由主键给。
- **不建 `followed` 冗余列**：真相是「这一行在不在」。
- **`project_id` 冗余且带索引**：`followed_by_me` 那条列表 SQL 直接按项目过滤，不回表。
- **无外键**：全仓纪律。级联写在 `review_delete` 里显式 delete——评审是**硬删**
  （`review/services.py` 的 `review_delete` 连删结论/评审人/关联），没有回收站，
  所以这里不存在 0075 那种「软删不清、恢复后关注还在」的分叉：删评审必清关注行。

MS 对应取证（只记 file:line，不抄代码）：`TestCaseReviewController.java:73 /follow` 是
**读**关注人列表、`:163 /edit/follows` 是**整表替换**关注人集合。本仓不跟这两个形状：
星是「我自己」的开/关，与 defect/functional_case/api 三类同口径（幂等 follow/unfollow），
「编辑一批关注人」是管理动作、需要另一套权限位，超出本刀。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0076`，
`EXPECT["0076"]` 点名这张表），demo 库禁跑（禁令）。

Revision ID: 0076
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0076"
down_revision: str | None = "0075"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

TABLE = "case_review_follower"


def upgrade() -> None:
    op.create_table(
        TABLE,
        sa.Column("review_id", sa.String(36), primary_key=True),
        sa.Column("user_id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table(TABLE)
