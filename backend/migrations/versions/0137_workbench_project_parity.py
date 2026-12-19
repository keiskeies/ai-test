"""0137：工作台 / 项目信息与项目管理补齐（对齐 MeterSphere 3.2.9）。

本迁移只加可空列与新表，存量数据零回填——新列/新表在旧数据上都是「当时没记过」这一档，
不改写任何既有行的语义。代码零拷贝（MS 为 GPLv3）。

1. `api_definition.created_by` / `api_case.created_by` / `ui_case.created_by`（可空 + 索引）：
   工作台「我创建的」要汇总这三类（对齐 MS MyCaseCard 的接口用例/场景/功能用例统计口径）。
   存量行 NULL = **当时没记过创建人**（不是「没人创建」）——服务端把它单列成 unrecorded，
   不归到任何人头上，也不拿 owner_id 冒充创建人。
2. `workbench_ignored_item`（新表）：工作台待办「忽略」的落点。唯一键
   (project_id, user_id, bucket, subject_id) 保证重复忽略幂等；被忽略的行从该用户的待办
   计数与列表一起消失（两端吃同一份 todo_queries 谓词）。
3. `project_profile`（新表）：项目信息/项目管理字段（对齐 MS EditProject.vue）：第三方缺陷
   平台、用例/接口/问题模板关联、TAPD/Azure DevOps 项目 ID 与过滤条件、平台扩展配置。
   project_id 唯一；模板 id 可空（存量项目没选过 = 不绑定，不编默认模板）。

## downgrade

逐项 drop：索引/列/表，按逆序。不重建被删数据（列都可空、表是新增）。

Revision ID: 0137
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0137"
down_revision: str | None = "0135"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 1) 三类资产补 created_by（可空 + 索引；存量行 NULL = 没记过创建人）
    op.add_column("api_definition", sa.Column("created_by", sa.String(36), nullable=True))
    op.create_index("ix_api_definition_created_by", "api_definition", ["created_by"])
    op.add_column("api_case", sa.Column("created_by", sa.String(36), nullable=True))
    op.create_index("ix_api_case_created_by", "api_case", ["created_by"])
    op.add_column("ui_case", sa.Column("created_by", sa.String(36), nullable=True))
    op.create_index("ix_ui_case_created_by", "ui_case", ["created_by"])

    # 2) 工作台待办忽略表
    op.create_table(
        "workbench_ignored_item",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("user_id", sa.String(36), nullable=False, index=True),
        sa.Column("bucket", sa.String(32), nullable=False),
        sa.Column("subject_id", sa.String(36), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("project_id", "user_id", "bucket", "subject_id",
                            name="uq_workbench_ignored_item"),
    )

    # 3) 项目信息/项目管理字段（可空，零回填）
    op.create_table(
        "project_profile",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, unique=True),
        sa.Column("platform", sa.String(24), nullable=True),
        sa.Column("case_template_id", sa.String(36), nullable=True),
        sa.Column("issue_template_id", sa.String(36), nullable=True),
        sa.Column("api_template_id", sa.String(36), nullable=True),
        sa.Column("third_party_template", sa.Boolean(), nullable=False, server_default="0"),
        sa.Column("tapd_id", sa.String(200), nullable=True),
        sa.Column("azure_devops_id", sa.String(200), nullable=True),
        sa.Column("azure_filter_id", sa.String(200), nullable=True),
        sa.Column("issue_config", sa.JSON(), nullable=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("project_profile")
    op.drop_table("workbench_ignored_item")
    op.drop_index("ix_ui_case_created_by", table_name="ui_case")
    op.drop_column("ui_case", "created_by")
    op.drop_index("ix_api_case_created_by", table_name="api_case")
    op.drop_column("api_case", "created_by")
    op.drop_index("ix_api_definition_created_by", table_name="api_definition")
    op.drop_column("api_definition", "created_by")
