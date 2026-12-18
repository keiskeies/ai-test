"""0120：perf_run 加 name 列（D593，报告改名）。

## 为什么加这一列

台账 E §C（D593，P1）：PerfRun 没有自己的 name 列（models.py:96-121），一次用例两次跑
在报告列表里同名（都显示 case_name 快照），改名与对比都无处安放。MS 的报告有独立
report.rename_report（MsRenameReportDialog，≤255）。本列补「报告自有名称」这一格：
NULL = 还没改过名，列表显示 case_name（用例名快照）——与「改过名」分开说，不回填。

## 列

- name（String(255)，可空）：报告自有名称。NULL = 未改名（显示 case_name）。

## 零回填

存量 run 是加列前建的，当时没有「报告名」这一格——拿 case_name 反填一个值 = 编造
历史（0111/0104/0109 同款纪律）。NULL 是有读法的一档：「没改过名」与「改成了
某个名字」两件事分开说。

## downgrade

直接 drop：报告名随列消失（结构没了，不是数据丢了——run 本体与采样在 perf_run_sample，
不归本迁移管，也不许它顺手删）。同 0111 的纯加列 down 口径。

Revision ID: 0120
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0120"
down_revision: str | None = "0119"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("perf_run", sa.Column("name", sa.String(length=255), nullable=True))


def downgrade() -> None:
    op.drop_column("perf_run", "name")
