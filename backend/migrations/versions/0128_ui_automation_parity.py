"""0128：UI 自动化对齐（场景/指令/报告闭环）——新建 `ui_report_meta`（报告总结）。

本迁移只加一张表：UI 测试报告的人工补充信息（目前只有「报告总结」）。设计依据：

- `run_record` 属于 execution 域、是不可变执行快照（P1-5 裁定 D：连物理删都不做），
  报告总结是 UI 报告页的人工作注记（**可改**），写腿/读腿都在 `ui_test` 域；分表既
  不碰执行域表结构，也不把可改字段混进不可变快照（§14 自包含口径）。
- 主键 = `run_id`：一条 run 至多一条总结（PATCH upsert，行是懒建的——没有总结的旧
  报告不占行，读面按「查不到 → summary=None」如实回）。
- 总结长度上限 60000 字符对齐 MeterSphere `report_summary_length_tips`
  （"报告总结不能超过60000个字符"），落库列用 Text（MySQL TEXT 上限 65535 字节；
  60000 字符在校验层拦在入口，不靠列宽兜底）。

不动 `ui_scenario` / `ui_case` / `ui_element` 任何列：存量行零迁移风险。
本迁移未落 dev 库（dev 库停在更早版本，等业主统一点头后再 upgrade）；测试库由
conftest 会话开始跑 alembic upgrade head。

## downgrade

只建了这一张表、零索引零外键（project_id 的 index=True 会建一条普通索引，drop_table
会连同索引一起删），按表名直接还原即可。

Revision ID: 0128
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0128"
down_revision: str | None = "0127"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "ui_report_meta",
        sa.Column("run_id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("summary", sa.Text(), nullable=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("ui_report_meta")
