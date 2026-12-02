"""D291：用例评审补「标签」（对齐 MS 评审列表/表单的标签）。

`case_review.tags` 用逗号串（`shared/tags.py` 统一读写）：去重保序、空 = 无标签。
读写口 = 评审创建/编辑；读方 = 列表/详情/顶层 `tag` 精确筛选（FIND_IN_SET）。

Revision ID: 0061
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0061"
down_revision: str | None = "0060"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("case_review", sa.Column("tags", sa.String(1000), nullable=True))


def downgrade() -> None:
    op.drop_column("case_review", "tags")
