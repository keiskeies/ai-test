"""0131：报表统计对齐（项目统计历史报表 + 企业报表与发送记录）。

本迁移只建三张新表，不改任何既有表/列，存量数据零回填：

1. `statistics_report`（新表）：项目统计历史报表（对位 MS `report_statistics`）——
   `select_option`（统计查询配置 JSON）+ `data_option`（保存时刻展示数据 JSON）。
   动态时间配置在读取时按当前时间重算（MS reportHasUpdated 同义），固定时间原样回放。
   与既有 `analysis_report`（分析看板存档）、`report_definition`（报表构建器定义）语义不同，
   独立建表而不是复用（见 models.py 各表 docstring）。
2. `enterprise_report`（新表）：企业报表定义（对位 MS `EnterpriseTestReport`）——
   状态 NEW/SENDED/SEND_FAILED、收件人/抄送邮箱数组、内容 steps、最后成功发送时刻。
3. `enterprise_report_send_record`（新表）：企业报表发送记录（对位 MS
   `EnterpriseTestReportSendRecord`），只在真实发送成功时写入；随报表删除级联清理
   （应用层显式删，全仓无外键）。

## downgrade

逆序 drop 三张新表（不重建被删数据——三张都是新增表，无既有数据语义）。

Revision ID: 0131
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0131"
down_revision: str | None = "0130"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "statistics_report",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("report_type", sa.String(32), nullable=False),
        sa.Column("select_option", sa.JSON(), nullable=False),
        sa.Column("data_option", sa.JSON(), nullable=False),
        sa.Column("created_by", sa.String(36), nullable=True, index=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_statistics_report_project_type", "statistics_report",
                    ["project_id", "report_type"])

    op.create_table(
        "enterprise_report",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("status", sa.String(16), nullable=False, server_default="NEW"),
        sa.Column("addressee", sa.JSON(), nullable=False),
        sa.Column("duplicated", sa.JSON(), nullable=False),
        sa.Column("report_content", sa.JSON(), nullable=False),
        sa.Column("last_send_time", sa.DateTime(), nullable=True),
        sa.Column("created_by", sa.String(36), nullable=True, index=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_enterprise_report_project_created", "enterprise_report",
                    ["project_id", "created_at"])

    op.create_table(
        "enterprise_report_send_record",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("report_id", sa.String(36), nullable=False, index=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("addressee", sa.JSON(), nullable=False),
        sa.Column("duplicated", sa.JSON(), nullable=False),
        sa.Column("report_content", sa.JSON(), nullable=False),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_enterprise_report_send_record_report",
                    "enterprise_report_send_record", ["report_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_enterprise_report_send_record_report",
                  table_name="enterprise_report_send_record")
    op.drop_table("enterprise_report_send_record")
    op.drop_index("ix_enterprise_report_project_created", table_name="enterprise_report")
    op.drop_table("enterprise_report")
    op.drop_index("ix_statistics_report_project_type", table_name="statistics_report")
    op.drop_table("statistics_report")
