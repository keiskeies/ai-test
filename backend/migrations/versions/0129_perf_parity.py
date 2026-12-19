"""0129：性能测试对齐 MeterSphere（负载配置 / 高级配置 / 版本快照 / 采样器维度补齐）。

本迁移只加可空列与新表，存量数据零回填——新列/新表在旧数据上都是「当时没记过」这一档，
不改写任何既有行的语义。

1. `perf_case.load_config`（JSON，可空）：负载配置模型（多线程组、DURATION/ITERATION 模式、
   RPS 限额、资源池/节点策略、线程组串行/自动停止）。形状见 services._load_config_out。
2. `perf_case.advanced_config`（JSON，可空）：高级配置与监控器（连接/响应超时、统计粒度、
   自定义响应码、缓存脚本、DNS 绑定、CSV 选项、params/properties/systemProperties、监控器）。
3. `perf_case.sort`（Integer，NOT NULL，server_default 0）：列表行拖拽排序位。0 = 未排过
   （`shared/reorder.sort_key` 把 0 排最后，全 0 时列表按 id 升序，与既有行为逐字一致）。
4. `perf_case_version`（新表）：用例版本快照（version_no 从 1 递增，snapshot 是当时用例
   可编辑字段的副本）。无外键（全仓纪律），删用例不级联删版本（版本是历史事实）。
5. `perf_run_sample` 新增三列（可空，零回填）：`p90_ms`（该桶 P90 耗时）、`response_bytes`
   （该桶响应字节总量）、`active_threads`（该桶内真实发出过请求的 worker 数）。
   存量 run 这三列是 NULL = 「当时没采这个维度」，与「采到 0」分开说。

## downgrade

逐项 drop：索引/列/表，按逆序。不重建被删数据（列都可空、表是新增）。

Revision ID: 0129
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0129"
down_revision: str | None = "0128"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("perf_case", sa.Column("load_config", sa.JSON(), nullable=True))
    op.add_column("perf_case", sa.Column("advanced_config", sa.JSON(), nullable=True))
    op.add_column("perf_case", sa.Column("sort", sa.Integer(), nullable=False, server_default="0"))
    op.create_index("ix_perf_case_sort", "perf_case", ["sort"])

    op.create_table(
        "perf_case_version",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("case_id", sa.String(36), nullable=False, index=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("version_no", sa.Integer(), nullable=False),
        sa.Column("snapshot", sa.JSON(), nullable=False),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("created_by_name", sa.String(200), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
    )

    op.add_column("perf_run_sample", sa.Column("p90_ms", sa.Float(), nullable=True))
    op.add_column("perf_run_sample", sa.Column("response_bytes", sa.Integer(), nullable=True))
    op.add_column("perf_run_sample", sa.Column("active_threads", sa.Integer(), nullable=True))


def downgrade() -> None:
    op.drop_column("perf_run_sample", "active_threads")
    op.drop_column("perf_run_sample", "response_bytes")
    op.drop_column("perf_run_sample", "p90_ms")
    op.drop_table("perf_case_version")
    op.drop_index("ix_perf_case_sort", table_name="perf_case")
    op.drop_column("perf_case", "sort")
    op.drop_column("perf_case", "advanced_config")
    op.drop_column("perf_case", "load_config")
