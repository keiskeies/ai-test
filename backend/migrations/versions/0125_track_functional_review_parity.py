"""0125：功能用例详情字段 + 用例评审生命周期阶段（测试跟踪功能用例与评审域对齐）。

对应 MeterSphere 3.2.9 测试跟踪模块取证缺口（测试跟踪-功能用例与评审域 P0/P1）：

1. `functional_case` 补 MS 用例详情字段（全可空，存量数据不回填假值）：
   - `case_type`：用例类型 functional/performance/api（TestCaseDetail.vue）
   - `method`：执行方式 manual/auto（TestCaseDetail.vue）
   - `test_id` / `other_test_name`：关联测试（auto 时选自动化测试或其他名称）
   - `step_model`：步骤模型 STEP/TEXT（CaseDetailComponent.vue）
   - `step_description` / `expected_result`：TEXT 步骤模型的文本描述与预期结果
   - `demand_platform` / `demand_name`：关联需求平台级联（平台 → 需求名称/编号，含 other）
2. `case_review` 补 `stage`：评审生命周期阶段 prepare/underway/completed/finished/archived
   （TestCaseReviewList.vue:212-216 / TestPlanStatusButton.vue）。与读时聚合的 `status`
   （not_started/in_review/completed）是两个轴；本列可空，存量行读侧按 status 回退。

注意：本迁移不建任何唯一约束/索引外的新表，也不回填内容列（NULL = 未填写，前端画「—」）。
`stage` 建普通索引（供评审生命周期展示与后续按阶段筛选）。downgrade 逐列 drop，顺序与 upgrade 相反。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0125"
down_revision: str | None = "0124"
branch_labels = None
depends_on = None

_FUNCTIONAL_COLUMNS: tuple[tuple[str, sa.types.TypeEngine], ...] = (
    ("case_type", sa.String(16)),
    ("method", sa.String(16)),
    ("test_id", sa.String(64)),
    ("other_test_name", sa.String(255)),
    ("step_model", sa.String(8)),
    ("step_description", sa.Text()),
    ("expected_result", sa.Text()),
    ("demand_platform", sa.String(64)),
    ("demand_name", sa.String(255)),
)


def upgrade() -> None:
    for name, col_type in _FUNCTIONAL_COLUMNS:
        op.add_column("functional_case", sa.Column(name, col_type, nullable=True))
    op.add_column("case_review", sa.Column("stage", sa.String(16), nullable=True))
    op.create_index("ix_case_review_stage", "case_review", ["stage"])


def downgrade() -> None:
    op.drop_index("ix_case_review_stage", table_name="case_review")
    op.drop_column("case_review", "stage")
    for name, _ in reversed(_FUNCTIONAL_COLUMNS):
        op.drop_column("functional_case", name)
