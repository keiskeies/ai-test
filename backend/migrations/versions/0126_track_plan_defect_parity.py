"""0126：测试跟踪（计划/缺陷/首页）对齐 MeterSphere —— 计划执行配置扩展与功能用例步骤级执行。

对齐依据（MeterSphere 3.2.9 测试跟踪源码）：
1. 计划执行配置（PlanRunModeWithEnv.vue / TestPlanRunModeWithEnv.vue）：环境类型 JSON/GROUP、
   环境组选择、执行模式 serial/parallel。本仓不往 plan_record 加列（该表列集由
   test_d183_plan_crud / test_d183_plan_status 逐列钉死），新建 `plan_exec_config`：
   - plan_id VARCHAR(36) PK
   - execution_mode VARCHAR(16) NOT NULL DEFAULT 'serial'
   - environment_type VARCHAR(16) NOT NULL DEFAULT 'JSON'
   - environment_group_id VARCHAR(36) NULL
   - manual_status VARCHAR(16) NULL（prepare/underway/finished/completed；NULL = 未设置）
   - created_by / updated_by / created_at / updated_at
   缺行 = 全默认值（serial / JSON / 无手动状态），存量计划零回填、行为不变。
2. 功能用例步骤级执行（FunctionalTestCaseEdit.vue / TestPlanCaseStepResultsItem.vue）：
   步骤四态结果 + 每步实际结果 + 整体实际结果。plan_functional_exec 列集被
   test_d204_plan_functional_case 钉死，新建 `plan_functional_detail_exec`（link_id 唯一）：
   - id VARCHAR(36) PK, project_id VARCHAR(36) NOT NULL (index), plan_id VARCHAR(36) NOT NULL (index),
     link_id VARCHAR(36) NOT NULL, actual_result TEXT NULL, step_results JSON NULL,
     created_by / updated_by / created_at / updated_at
   - 唯一约束 uq_plan_func_detail_exec_link(link_id)
   级联删除由应用层在删计划/摘挂时同事务做（全仓零 ForeignKey 纪律）。

缺陷域本轮只加筛选/导入更新模式/导出字段选择/平台同步增量参数，均不需要新增列或表。

downgrade 按逆序 drop 两张新表（新表无存量语义可回填）。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0126"
down_revision: str | None = "0125"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "plan_exec_config",
        sa.Column("plan_id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("execution_mode", sa.String(16), nullable=False, server_default="serial"),
        sa.Column("environment_type", sa.String(16), nullable=False, server_default="JSON"),
        sa.Column("environment_group_id", sa.String(36), nullable=True),
        sa.Column("manual_status", sa.String(16), nullable=True),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
    )
    op.create_index("ix_plan_exec_config_project_id", "plan_exec_config", ["project_id"])

    op.create_table(
        "plan_functional_detail_exec",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False),
        sa.Column("plan_id", sa.String(36), nullable=False),
        sa.Column("link_id", sa.String(36), nullable=False),
        sa.Column("actual_result", sa.Text(), nullable=True),
        sa.Column("step_results", sa.JSON(), nullable=True),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("link_id", name="uq_plan_func_detail_exec_link"),
    )
    op.create_index("ix_plan_functional_detail_exec_project_id",
                    "plan_functional_detail_exec", ["project_id"])
    op.create_index("ix_plan_functional_detail_exec_plan_id",
                    "plan_functional_detail_exec", ["plan_id"])


def downgrade() -> None:
    op.drop_index("ix_plan_functional_detail_exec_plan_id",
                  table_name="plan_functional_detail_exec")
    op.drop_index("ix_plan_functional_detail_exec_project_id",
                  table_name="plan_functional_detail_exec")
    op.drop_table("plan_functional_detail_exec")
    op.drop_index("ix_plan_exec_config_project_id", table_name="plan_exec_config")
    op.drop_table("plan_exec_config")
