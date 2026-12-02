"""D293：性能测试用例 / 执行 / 每秒采样三张表。

`perf_case` 存请求形态与负载参数；`perf_run` 存真发请求后现算的汇总指标；
`perf_run_sample` 存按秒桶的 rps/avg_ms/error_count（报告图表唯一数据源）。
全仓零外键，级联在应用层显式编码（删 run 时按 run_id 删净 sample）。

Revision ID: 0063
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0063"
down_revision: str | None = "0062"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "perf_case",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("method", sa.String(10), nullable=False),
        sa.Column("url", sa.String(2000), nullable=False),
        sa.Column("headers", sa.JSON(), nullable=True),
        sa.Column("body", sa.JSON(), nullable=True),
        sa.Column("assertions", sa.JSON(), nullable=True),
        sa.Column("concurrency", sa.Integer(), nullable=False),
        sa.Column("duration_seconds", sa.Integer(), nullable=False),
        sa.Column("ramp_up_seconds", sa.Float(), nullable=False),
        sa.Column("think_time_seconds", sa.Float(), nullable=False),
        sa.Column("timeout_ms", sa.Integer(), nullable=False),
        sa.Column("env_id", sa.String(36), nullable=True),
        sa.Column("tags", sa.String(1000), nullable=True),
        sa.Column("description", sa.Text(), nullable=True),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("project_public", sa.Boolean(), nullable=False),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("created_by_name", sa.String(200), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_perf_case_project_id", "perf_case", ["project_id"])
    op.create_index("ix_perf_case_env_id", "perf_case", ["env_id"])
    op.create_index("ix_perf_case_created_by", "perf_case", ["created_by"])

    op.create_table(
        "perf_run",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("case_id", sa.String(36), nullable=False),
        sa.Column("case_name", sa.String(200), nullable=False),
        sa.Column("status", sa.String(16), nullable=False),
        sa.Column("total_requests", sa.Integer(), nullable=False),
        sa.Column("success", sa.Integer(), nullable=False),
        sa.Column("failed", sa.Integer(), nullable=False),
        sa.Column("error", sa.Integer(), nullable=False),
        sa.Column("avg_ms", sa.Float(), nullable=False),
        sa.Column("min_ms", sa.Float(), nullable=False),
        sa.Column("max_ms", sa.Float(), nullable=False),
        sa.Column("p50_ms", sa.Float(), nullable=False),
        sa.Column("p90_ms", sa.Float(), nullable=False),
        sa.Column("p95_ms", sa.Float(), nullable=False),
        sa.Column("p99_ms", sa.Float(), nullable=False),
        sa.Column("rps", sa.Float(), nullable=False),
        sa.Column("error_rate", sa.Float(), nullable=False),
        sa.Column("duration_seconds", sa.Integer(), nullable=False),
        sa.Column("actual_seconds", sa.Float(), nullable=False),
        sa.Column("concurrency", sa.Integer(), nullable=False),
        sa.Column("env_id", sa.String(36), nullable=True),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_perf_run_project_id", "perf_run", ["project_id"])
    op.create_index("ix_perf_run_case_id", "perf_run", ["case_id"])

    op.create_table(
        "perf_run_sample",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Column("run_id", sa.String(36), nullable=False),
        sa.Column("second", sa.Integer(), nullable=False),
        sa.Column("requests", sa.Integer(), nullable=False),
        sa.Column("success", sa.Integer(), nullable=False),
        sa.Column("failed", sa.Integer(), nullable=False),
        sa.Column("error", sa.Integer(), nullable=False),
        sa.Column("rps", sa.Float(), nullable=False),
        sa.Column("avg_ms", sa.Float(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("run_id", "second", name="uq_perf_sample_run_second"),
    )
    op.create_index("ix_perf_run_sample_project_id", "perf_run_sample", ["project_id"])
    op.create_index("ix_perf_run_sample_run_id", "perf_run_sample", ["run_id"])


def downgrade() -> None:
    op.drop_index("ix_perf_run_sample_run_id", table_name="perf_run_sample")
    op.drop_index("ix_perf_run_sample_project_id", table_name="perf_run_sample")
    op.drop_table("perf_run_sample")
    op.drop_index("ix_perf_run_case_id", table_name="perf_run")
    op.drop_index("ix_perf_run_project_id", table_name="perf_run")
    op.drop_table("perf_run")
    op.drop_index("ix_perf_case_created_by", table_name="perf_case")
    op.drop_index("ix_perf_case_env_id", table_name="perf_case")
    op.drop_index("ix_perf_case_project_id", table_name="perf_case")
    op.drop_table("perf_case")
