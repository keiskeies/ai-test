"""0135：测试跟踪首页/计划报告/缺陷详情剩余对齐（可空列，存量数据不改写）。

1. `plan_report.trigger_mode`（String(24)，可空）：报告触发方式。
   写入方 = `plan_report_create` / `plan_execute` 建报告行时按当前请求入口
   （`core.service.trigger_from_entry(ctx.entry)`：manual/schedule/agent）写一次；
   存量行与历史行保持 NULL = 「当时没记过」，前端画「—」，不编默认值。
2. `plan_report.elapsed_ms`（Integer，可空）：执行容器报告的实际执行耗时（毫秒）。
   写入方 = `_finalize_report` 收尾时按该报告名下 run_record 的
   `min(started_at) → max(finished_at)` 现算覆盖（幂等、只写实有值）；
   无 run 的报告（事后快照 / 仅人工功能用例）保持 NULL，前端画「—」。
   存量行不回填：历史数据没有可追溯的起止时刻，补 0 是伪造读数。

## downgrade

逐项 drop 两列，不重建被删数据（两列都可空）。

Revision ID: 0135
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0135"
down_revision: str | None = "0134"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("plan_report", sa.Column("trigger_mode", sa.String(24), nullable=True))
    op.add_column("plan_report", sa.Column("elapsed_ms", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("plan_report", "elapsed_ms")
    op.drop_column("plan_report", "trigger_mode")
