"""0092：run_record 加 `failure_kind` 一列（D422 失败可解释性）。

失败类型词表的唯一真源在 `app/shared/failure_kind.py`；本列只存词表键（String(32)，
容得下最长键 selector_not_found）。写入点在四条执行链的「状态被定论」处，
classifier 判不了就不写——所以 **NULL 的语义是「未判定」，不是「无失败」**：
passed/fake_error 行是「没有失败可归因」的 NULL，failed/error 行也可能因信号不足
是「判不出来」的 NULL，两者靠 status 区分，列本身不撒谎。

**零回填**（D368/D410 同款纪律）：存量行的 error 句子没有逐行重判的授权——
词表落地前没人保证那些句子出自今天这套规则，回填等于替历史编一个当时没做的判定。
分布端点把 NULL 单列成「未分类」桶，报表因此看得见「这段历史没判过」。

带索引：失败分布聚合按 (project_id, finished_at/created_at 窗, failure_kind) 数行，
没索引就是按项目全表扫（运行记录页每开一次聚合卡扫一次）。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0092`，
`EXPECT["0092"] = []`）。

Revision ID: 0092
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0092"
down_revision: str | None = "0091"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "run_record",
        sa.Column("failure_kind", sa.String(length=32), nullable=True),
    )
    op.create_index("ix_run_record_failure_kind", "run_record", ["failure_kind"])


def downgrade() -> None:
    op.drop_index("ix_run_record_failure_kind", table_name="run_record")
    op.drop_column("run_record", "failure_kind")
