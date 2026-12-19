"""0134：UI 测试 / 性能测试剩余对齐（元素操作日志+版本、场景版本快照、标签、报告版本）。

本迁移只加可空列与新表，存量数据零回填——新列/新表在旧数据上都是「当时没记过」这一档，
不改写任何既有行的语义。

1. `ui_element_log`（新表）：元素操作日志 + 版本快照。每条写操作（create/update/copy/
   delete/restore/purge/import/batch_edit/excel_import/restore_version）落一行，`version_no`
   按元素递增，`snapshot` 是操作后的可编辑字段副本（name/locator_type/locator/comment/
   module_id/project_public）。回滚到某版 = 复用 update 的全部门（重名/引用硬拦）后记一条
   `restore_version`。无外键（全仓纪律），彻底删除元素时日志保留为历史事实。
2. `ui_scenario_version`（新表）：UI 场景版本快照。场景创建/保存/复制/回滚时落一份，
   `version_no` 与 `ui_scenario.version` 同号，`snapshot` 是当时的可编辑字段副本
   （name/priority/enabled/steps/variables/environment_json/env_id/module_id/tags）。
3. `ui_case.tags`（JSON，可空）：UI 用例标签（字符串数组）。NULL = 没打过标签。
4. `ui_scenario.tags`（JSON，可空）：UI 场景标签（字符串数组）。NULL = 没打过标签。
5. `perf_run.version_id`（String(36)，可空，带索引）：报告执行时的用例所属项目版本快照。
   写入方 = 压测投递/落终态时抄 `perf_case.version_id`；存量 run 为 NULL = 「当时没记过」
   这一档（报告列表版本筛选用 IS NULL 单独说明，不冒充某个版本）。

## downgrade

逐项 drop：索引/列/表，按逆序。不重建被删数据（列都可空、表是新增）。

Revision ID: 0134
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0134"
down_revision: str | None = "0133"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "ui_element_log",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("element_id", sa.String(36), nullable=False, index=True),
        sa.Column("version_no", sa.Integer(), nullable=False),
        sa.Column("action", sa.String(32), nullable=False),
        sa.Column("snapshot", sa.JSON(), nullable=True),
        sa.Column("actor_id", sa.String(36), nullable=True),
        sa.Column("actor_name", sa.String(200), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )
    op.create_table(
        "ui_scenario_version",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("scenario_id", sa.String(36), nullable=False, index=True),
        sa.Column("version_no", sa.Integer(), nullable=False),
        sa.Column("action", sa.String(32), nullable=False, server_default="save"),
        sa.Column("snapshot", sa.JSON(), nullable=False),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("created_by_name", sa.String(200), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )
    op.add_column("ui_case", sa.Column("tags", sa.JSON(), nullable=True))
    op.add_column("ui_scenario", sa.Column("tags", sa.JSON(), nullable=True))
    op.add_column("perf_run", sa.Column("version_id", sa.String(36), nullable=True))
    op.create_index("ix_perf_run_version_id", "perf_run", ["version_id"])


def downgrade() -> None:
    op.drop_index("ix_perf_run_version_id", table_name="perf_run")
    op.drop_column("perf_run", "version_id")
    op.drop_column("ui_scenario", "tags")
    op.drop_column("ui_case", "tags")
    op.drop_table("ui_scenario_version")
    op.drop_table("ui_element_log")
