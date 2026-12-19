"""0138：系统治理补齐（工作空间描述 + 系统级资源池/插件作用域）。

本迁移只加可空列 / 放宽可空性，存量数据零回填：

1. `workspace.description`（VARCHAR(1000)，可空）：对齐 MS SystemWorkspace 的「名称 + 描述」。
   存量行 NULL = 当时没记过描述，读取回 null（UI 画 —），不退化成空串冒充「已清空」。
2. `resource_pool.project_id` / `plugin.project_id` 改为可空：**NULL = 系统级登记项**
   （仅系统管理员在 /system/* 下发管理），非 NULL = 既有项目级行，语义与存量完全不变。
   既有唯一约束 `uq_resource_pool_project_name` / `uq_plugin_project_name` 保留：MySQL 的
   UNIQUE 不约束 NULL，因此系统级重名由服务层守卫；项目级仍由 DB 唯一约束兜底。
   不新增 `system_scope` 列：project_id IS NULL 本身就是唯一真相，避免双重状态漂移。

## downgrade

删掉系统级行（project_id IS NULL）后才能把 project_id 收回 NOT NULL——这是该降级门的
诚实代价，写在 docstring 里而不是静默失败；然后恢复 NOT NULL 并 drop workspace.description。

Revision ID: 0138
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0138"
down_revision: str | None = "0137"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("workspace", sa.Column("description", sa.String(1000), nullable=True))
    op.alter_column("resource_pool", "project_id",
                    existing_type=sa.String(36), nullable=True)
    op.alter_column("plugin", "project_id",
                    existing_type=sa.String(36), nullable=True)


def downgrade() -> None:
    # 系统级行（project_id IS NULL）在项目级 schema 下无处安放：先清掉再收回 NOT NULL。
    op.execute("DELETE FROM plugin WHERE project_id IS NULL")
    op.execute("DELETE FROM resource_pool WHERE project_id IS NULL")
    op.alter_column("plugin", "project_id",
                    existing_type=sa.String(36), nullable=False)
    op.alter_column("resource_pool", "project_id",
                    existing_type=sa.String(36), nullable=False)
    op.drop_column("workspace", "description")
