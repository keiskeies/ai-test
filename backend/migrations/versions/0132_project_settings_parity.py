"""0132：项目设置域对齐 MeterSphere（模版/应用配置/误报库/消息模板/文件 Git 与 JAR）。

本迁移只加可空列、带默认值的非空列与新表；存量行语义零改写：
- `project_template.step_model` 默认 'STEP'、`base_fields` 可空（NULL = 未配置过，读侧回默认全启用）。
- `project_issue_template`（新表）：问题平台模板。
- `fake_error.error_code` 可空（存量行没有错误码）、`status` 默认 'EDIT'（平台下发行为 'SENDED'）。
- `project_app_config`（新表）：项目应用配置非开关项（无行 = 代码默认）。
- `notify_subscription_template`（新表）：自定义消息模板。
- `file_folder` 的 module_type/repository_*（Git 仓库模块，默认 'folder'）、`file_entry` 的
  load_jar（默认 0）与 git_* 元数据（可空）、`file_commit`（新表，Git 拉取提交历史）。

## downgrade

逐项 drop（按逆序）。不重建被删数据（新列可空/有默认，新表为新增）。

Revision ID: 0132
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0132"
down_revision: str | None = "0131"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # ── 模版管理 ──
    op.add_column("project_template", sa.Column("step_model", sa.String(16), nullable=False,
                                                server_default="STEP"))
    op.add_column("project_template", sa.Column("base_fields", sa.JSON(), nullable=True))
    op.create_table(
        "project_issue_template",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("platform", sa.String(24), nullable=False, server_default="Local"),
        sa.Column("name", sa.String(120), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("title", sa.String(200), nullable=True),
        sa.Column("content", sa.Text(), nullable=True),
        sa.Column("fields", sa.JSON(), nullable=True),
        sa.Column("internal", sa.Boolean(), nullable=False, server_default="0"),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("project_id", "platform", "name",
                            name="uq_project_issue_template_platform_name"),
    )

    # ── 误报库 ──
    op.add_column("fake_error", sa.Column("error_code", sa.String(64), nullable=True))
    op.add_column("fake_error", sa.Column("status", sa.String(16), nullable=False,
                                          server_default="EDIT"))

    # ── 应用管理（项目级配置）──
    op.create_table(
        "project_app_config",
        sa.Column("project_id", sa.String(36), primary_key=True),
        sa.Column("key", sa.String(64), primary_key=True),
        sa.Column("value", sa.JSON(), nullable=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )

    # ── 消息设置（自定义模板）──
    op.create_table(
        "notify_subscription_template",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("object_type", sa.String(24), nullable=False),
        sa.Column("event", sa.String(32), nullable=False),
        sa.Column("title", sa.String(200), nullable=True),
        sa.Column("content", sa.Text(), nullable=False),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("project_id", "object_type", "event", name="uq_notify_sub_tpl_event"),
    )

    # ── 文件管理（Git 仓库模块 / JAR 开关 / 提交历史）──
    op.add_column("file_folder", sa.Column("module_type", sa.String(16), nullable=False,
                                           server_default="folder"))
    op.add_column("file_folder", sa.Column("repository_path", sa.String(500), nullable=True))
    op.add_column("file_folder", sa.Column("repository_username", sa.String(200), nullable=True))
    op.add_column("file_folder", sa.Column("repository_token", sa.String(500), nullable=True))
    op.add_column("file_folder", sa.Column("repository_desc", sa.Text(), nullable=True))
    op.add_column("file_entry", sa.Column("load_jar", sa.Boolean(), nullable=False,
                                          server_default="0"))
    op.add_column("file_entry", sa.Column("git_branch", sa.String(200), nullable=True))
    op.add_column("file_entry", sa.Column("git_path", sa.String(500), nullable=True))
    op.add_column("file_entry", sa.Column("git_commit_id", sa.String(64), nullable=True))
    op.add_column("file_entry", sa.Column("git_commit_message", sa.String(500), nullable=True))
    op.create_table(
        "file_commit",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("folder_id", sa.String(36), nullable=False, index=True),
        sa.Column("commit_id", sa.String(64), nullable=False),
        sa.Column("message", sa.String(500), nullable=True),
        sa.Column("author", sa.String(200), nullable=True),
        sa.Column("committed_at", sa.DateTime(), nullable=True),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("project_id", "folder_id", "commit_id",
                            name="uq_file_commit_folder_commit"),
    )


def downgrade() -> None:
    op.drop_table("file_commit")
    for col in ("git_commit_message", "git_commit_id", "git_path", "git_branch", "load_jar"):
        op.drop_column("file_entry", col)
    for col in ("repository_desc", "repository_token", "repository_username",
                "repository_path", "module_type"):
        op.drop_column("file_folder", col)
    op.drop_table("notify_subscription_template")
    op.drop_table("project_app_config")
    op.drop_column("fake_error", "status")
    op.drop_column("fake_error", "error_code")
    op.drop_table("project_issue_template")
    op.drop_column("project_template", "base_fields")
    op.drop_column("project_template", "step_model")
