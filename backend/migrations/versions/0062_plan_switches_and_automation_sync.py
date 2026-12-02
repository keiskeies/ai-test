"""D292：复刻 MS 计划表单的两个开关，并补自动回填所需的关系表。

- `plan_record.automatic_status_update`（MS 表单「自动更新状态」）：自动化用例在计划内跑完后，
  把关联的功能用例 `case_status` 同步到执行结论。默认 false = 老计划行为不变。
- `plan_record.repeat_case`（MS 表单「允许关联重复用例」）：true 时同一对象可在同计划挂多次；
  false 时沿用原来的「同计划一个对象只能一条」。为了满足两种模式且保留 DB 层约束，
  `plan_case_link` 增加 `seq`，唯一键从 (plan_id, subject_type, subject_id) 变为
  (plan_id, subject_type, subject_id, seq)；不允许重复时 seq 恒 0，允许时取当前最大值 +1。
- `functional_case_automation_link`：功能用例 ↔ 自动化用例的关联（MS `test_case_test` 的现实等价），
  是「自动更新状态」找到要回填哪条功能用例的唯一依据。
- `plan_run_link`：计划执行投递的 run → 关联行。run_record 没有 plan_id，靠这张表回答
  「这次 run 属于哪个计划」，worker 终态回填时据此读计划开关。

Revision ID: 0062
"""

from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0062"
down_revision: str | None = "0061"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("plan_record", sa.Column(
        "automatic_status_update", sa.Boolean(), nullable=False, server_default="0"))
    op.add_column("plan_record", sa.Column(
        "repeat_case", sa.Boolean(), nullable=False, server_default="0"))
    op.add_column("plan_case_link", sa.Column(
        "seq", sa.Integer(), nullable=False, server_default="0"))
    op.drop_constraint("uq_plan_case_link_plan_subject", "plan_case_link", type_="unique")
    op.create_unique_constraint(
        "uq_plan_case_link_plan_subject_seq", "plan_case_link",
        ["plan_id", "subject_type", "subject_id", "seq"])
    op.add_column("scenario", sa.Column("created_by", sa.String(36), nullable=True))
    op.create_table(
        "functional_case_automation_link",
        sa.Column("id", sa.String(36), nullable=False),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("case_id", sa.String(36), nullable=False),
        sa.Column("subject_type", sa.String(24), nullable=False),
        sa.Column("subject_id", sa.String(36), nullable=False),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("project_id", "case_id", "subject_type", "subject_id",
                            name="uq_fc_auto_link"),
    )
    op.create_index("ix_fc_auto_link_subject", "functional_case_automation_link",
                    ["project_id", "subject_type", "subject_id"])
    op.create_table(
        "plan_run_link",
        sa.Column("run_id", sa.String(36), nullable=False),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("plan_id", sa.String(36), nullable=False),
        sa.Column("link_id", sa.String(36), nullable=False),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.PrimaryKeyConstraint("run_id"),
    )
    op.create_index("ix_plan_run_link_plan", "plan_run_link", ["project_id", "plan_id"])


def downgrade() -> None:
    op.drop_index("ix_plan_run_link_plan", table_name="plan_run_link")
    op.drop_table("plan_run_link")
    op.drop_index("ix_fc_auto_link_subject", table_name="functional_case_automation_link")
    op.drop_table("functional_case_automation_link")
    op.drop_column("scenario", "created_by")
    op.drop_constraint("uq_plan_case_link_plan_subject_seq", "plan_case_link", type_="unique")
    op.create_unique_constraint(
        "uq_plan_case_link_plan_subject", "plan_case_link",
        ["plan_id", "subject_type", "subject_id"])
    op.drop_column("plan_case_link", "seq")
    op.drop_column("plan_record", "repeat_case")
    op.drop_column("plan_record", "automatic_status_update")
