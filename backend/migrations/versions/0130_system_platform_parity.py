"""0130：系统设置平台对齐（授权 / 配额 / 日志作用域 / 用户组 / 个人与系统参数补齐）。

本迁移只加可空列与新表，存量数据零回填——新列/新表在旧数据上都是「当时没记过」这一档，
不改写任何既有行的语义。对齐 MeterSphere 3.2.9 系统设置面（system-setting/backend、
project-management/backend），代码零拷贝（MS 为 GPLv3）。

1. `system_license`（新表）：授权码存储（一行，id 固定为 "current"）。本地只校验许可证结构与
   有效期，不做商业签名校验、不启用功能门（诚实口径写进服务 note）。
2. `workspace_quota` 新增可空列：`max_threads` / `duration` / `vum_total` / `vum_used` /
   `use_default` / `resource_pool`（资源池 id 逗号分隔串，对齐 MS Quota.java 字段语义）。
   存量行这些列是 NULL = 「当时没配过」，按「未设/不限」读，不编默认数字。
3. `project_quota`（新表）：项目级配额（project_id 唯一）。`use_default=true` 表示沿用该
   工作空间的项目默认配额；`vum_used` 是已消耗量（删除配额行时按 MS 语义保留）。
4. `project_quota_default`（新表）：每个工作空间一份项目默认配额（workspace_id 唯一）。
5. `audit_log` 新增可空列：`workspace_id` / `project_id`（作用域）、`object_type` /
   `object_id` / `object_name`（对象跳转所需信息）、`module` / `title` / `changes` / `request`
   （对象类型、模块、标题、字段级变更与请求详情）。存量行为 NULL，读时按 action 前缀派生
   对象类型/模块，按 target=project_id 的旧口径回填项目/工作空间归属，不写库。
6. `user_group` / `user_group_member`（新表）：系统/工作空间/项目三类用户组与组成员
   （对齐 MS Group.java / UserGroup.java / GroupPermission）。与既有 `org_user_group`
   并存，不迁移、不合并——组织级用户组语义是「组织管理能力集」，新表是平台/空间/项目
   三类作用域的权限组。
7. `user_api_key` 新增可空列 `disabled_at`：API Key 启停状态（NULL = 启用；非 NULL =
   临时禁用；revoked_at 仍表示永久吊销）。存量行 NULL = 当时都是启用态。

## downgrade

逐项 drop：列/索引/表，按逆序。不重建被删数据（列都可空、表是新增）。

Revision ID: 0130
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0130"
down_revision: str | None = "0129"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 1) 授权存储
    op.create_table(
        "system_license",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("license_code", sa.Text(), nullable=True),
        sa.Column("edition", sa.String(32), nullable=True),
        sa.Column("corporation", sa.String(200), nullable=True),
        sa.Column("product", sa.String(128), nullable=True),
        sa.Column("license_version", sa.String(32), nullable=True),
        sa.Column("serial_no", sa.String(128), nullable=True),
        sa.Column("expires_at", sa.String(40), nullable=True),
        sa.Column("count", sa.Integer(), nullable=True),
        sa.Column("remark", sa.Text(), nullable=True),
        sa.Column("features", sa.JSON(), nullable=True),
        sa.Column("status", sa.String(16), nullable=True),
        sa.Column("valid", sa.Boolean(), nullable=True),
        sa.Column("errors", sa.JSON(), nullable=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )

    # 2) 工作空间配额字段补齐（可空，零回填）
    op.add_column("workspace_quota", sa.Column("max_threads", sa.Integer(), nullable=True))
    op.add_column("workspace_quota", sa.Column("duration", sa.Integer(), nullable=True))
    op.add_column("workspace_quota", sa.Column("vum_total", sa.Float(), nullable=True))
    op.add_column("workspace_quota", sa.Column("vum_used", sa.Float(), nullable=True))
    op.add_column("workspace_quota", sa.Column("use_default", sa.Boolean(), nullable=True))
    op.add_column("workspace_quota", sa.Column("resource_pool", sa.String(1000), nullable=True))

    # 3) 项目配额
    op.create_table(
        "project_quota",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, unique=True),
        sa.Column("limits", sa.JSON(), nullable=False),
        sa.Column("enabled_modules", sa.JSON(), nullable=False),
        sa.Column("max_threads", sa.Integer(), nullable=True),
        sa.Column("duration", sa.Integer(), nullable=True),
        sa.Column("vum_total", sa.Float(), nullable=True),
        sa.Column("vum_used", sa.Float(), nullable=True),
        sa.Column("use_default", sa.Boolean(), nullable=True),
        sa.Column("resource_pool", sa.String(1000), nullable=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )

    # 4) 项目默认配额（每个工作空间一份）
    op.create_table(
        "project_quota_default",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("workspace_id", sa.String(36), nullable=False, unique=True),
        sa.Column("limits", sa.JSON(), nullable=False),
        sa.Column("enabled_modules", sa.JSON(), nullable=False),
        sa.Column("max_threads", sa.Integer(), nullable=True),
        sa.Column("duration", sa.Integer(), nullable=True),
        sa.Column("vum_total", sa.Float(), nullable=True),
        sa.Column("resource_pool", sa.String(1000), nullable=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )

    # 5) 审计日志作用域/对象/详情列（可空，零回填）
    op.add_column("audit_log", sa.Column("workspace_id", sa.String(36), nullable=True))
    op.add_column("audit_log", sa.Column("project_id", sa.String(36), nullable=True))
    op.add_column("audit_log", sa.Column("object_type", sa.String(64), nullable=True))
    op.add_column("audit_log", sa.Column("object_id", sa.String(64), nullable=True))
    op.add_column("audit_log", sa.Column("object_name", sa.String(255), nullable=True))
    op.add_column("audit_log", sa.Column("module", sa.String(64), nullable=True))
    op.add_column("audit_log", sa.Column("title", sa.String(255), nullable=True))
    op.add_column("audit_log", sa.Column("changes", sa.JSON(), nullable=True))
    op.add_column("audit_log", sa.Column("request", sa.JSON(), nullable=True))
    op.create_index("ix_audit_log_workspace_id", "audit_log", ["workspace_id"])
    op.create_index("ix_audit_log_project_id", "audit_log", ["project_id"])

    # 6) 用户组（SYSTEM/WORKSPACE/PROJECT）与组成员
    op.create_table(
        "user_group",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("name", sa.String(128), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("type", sa.String(16), nullable=False),
        sa.Column("scope_id", sa.String(36), nullable=True),
        sa.Column("is_global", sa.Boolean(), nullable=False, server_default="0"),
        sa.Column("perms", sa.JSON(), nullable=False),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_user_group_scope_id", "user_group", ["scope_id"])
    op.create_index("ix_user_group_type", "user_group", ["type"])

    op.create_table(
        "user_group_member",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("group_id", sa.String(36), nullable=False),
        sa.Column("user_id", sa.String(36), nullable=False),
        sa.Column("source_id", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("group_id", "user_id", name="uq_user_group_member"),
    )
    op.create_index("ix_user_group_member_group_id", "user_group_member", ["group_id"])
    op.create_index("ix_user_group_member_user_id", "user_group_member", ["user_id"])

    # 7) API Key 启停位
    op.add_column("user_api_key", sa.Column("disabled_at", sa.DateTime(), nullable=True))


def downgrade() -> None:
    op.drop_column("user_api_key", "disabled_at")

    op.drop_index("ix_user_group_member_user_id", table_name="user_group_member")
    op.drop_index("ix_user_group_member_group_id", table_name="user_group_member")
    op.drop_table("user_group_member")
    op.drop_index("ix_user_group_type", table_name="user_group")
    op.drop_index("ix_user_group_scope_id", table_name="user_group")
    op.drop_table("user_group")

    op.drop_index("ix_audit_log_project_id", table_name="audit_log")
    op.drop_index("ix_audit_log_workspace_id", table_name="audit_log")
    for col in ("request", "changes", "title", "module", "object_name", "object_id",
                "object_type", "project_id", "workspace_id"):
        op.drop_column("audit_log", col)

    op.drop_table("project_quota_default")
    op.drop_table("project_quota")

    for col in ("resource_pool", "use_default", "vum_used", "vum_total", "duration",
                "max_threads"):
        op.drop_column("workspace_quota", col)

    op.drop_table("system_license")
