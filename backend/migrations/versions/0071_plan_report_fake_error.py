"""0071：计划报告头加误报计数（D325）。

`plan_report` 存的是生成时刻的**结论计数副本**，读取路径零现算是 D183 步 4 的硬不变式
（变异「读路径改成现算」由快照用例钉着）。因此 LINK_RESULTS 加第四值 fake_error 之后，
误报条数只能落成列：不存它，一份只出误报的历史报告在读取时无处可报——total 与
passed+failed 之差既不能算成失败（谎报故障）也不能算成未执行（谎报没跑），
只能诚实地说「这些是误报」。

- `DEFAULT 0` 不是「未知」占位：规则库（0035 建表）此前从未被执行期消费过，历史报告
  里 0 就是那段历史的真值。
- 口径：executed = passed + failed + fake_error，于是
  total = passed + failed + fake_error + not_executed 恒成立（用例钉这条恒等式）。
- 明细表 plan_report_item **不加列**：它已有一列 `result` 直接装 LINK_RESULTS 的值，
  第四值天然进得去（加列 = 同一事实存两处）。

这条 down 与 0069/0070 同法在临时库真跑 upgrade → downgrade -1 → upgrade
（`scripts/check_migration_down.py 0071`），demo 库禁跑（禁令）。

Revision ID: 0071
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0071"
down_revision: str | None = "0070"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "plan_report",
        sa.Column("fake_error", sa.Integer(), nullable=False, server_default="0"),
    )


def downgrade() -> None:
    op.drop_column("plan_report", "fake_error")
