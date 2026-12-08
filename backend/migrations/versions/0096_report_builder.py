"""0096：报表构建器的存储层（对齐计划 D6/6.5，G09）。

两张表，职责一刀切开、互不混用（D6 的原话：「保存的是查询+展示配置，不是快照；
历史报表单独存快照，二者不混」）：

report_definition ——「活定义」：
- `dataset`：数据集键（cases/plan_exec/defects/runs/perf_runs…），词表唯一真源在
  analysis/datasets.py，列只存键——B4 纪律，迁移不抄词表。
- `dimensions`/`measures`：JSON 数组，元素是数据集声明过的字段键；合法性由服务层
  按数据集元数据校验（同一处真源），DB 不做 CHECK。
- `chart_type`：line/bar/pie/table…，同样是服务层词表。
- `filters`：JSON 对象（时间窗/项目内筛选条件），与高级搜索同族存法。
- `scope`：project / platform 两值——项目报表（project_id 必填）与企业级报表
  （project_id 为 NULL，系统管理员维护）共用一张表，用 scope+project_id 的可空性
  表达归属；这是 project 表 organization_id 用过的「可空即跨域」同族口径。
- `owner_id`：创建人（「我的报表/全部报表」的分轴）；「我的」按 owner_id，
  「全部」按 scope+project_id 可见性，两套口径在 services 里各只出现一次。

report_snapshot ——「历史快照」：
- 存**生成时刻的完整渲染数据**（payload JSON：标题、数字、序列），不是定义指针的
  可重查引用——MS 的历史报表语义就是「当时的数」，源数据变了它不许变
  （验收「快照不随源数据变化」钉这一点）。
- `definition_id` 可为 NULL：定义删了，快照仍要可读（快照是证据，定义是模板；
  模板烧了证词还在，与 plan_report_item 对 plan_case_link 的证据链同一哲学）。
- `name` 是快照自己的名字（默认抄定义名，可改）——列表要能独立成行，
  不拿 definition_id 冒充可读标题。

两表都不是 ProjectScopedMixin（project_id 可空 = 平台级定义/快照的存在理由），
索引按读路径建：项目内列表 (project_id, scope)、我的列表 (owner_id)。

downgrade 删两表——定义与快照都是本迁移生的，删干净是唯一诚实的逆操作。

Revision ID: 0096
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0096"
down_revision: str | None = "0095"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "report_definition",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=True),
        # project=项目报表（project_id 必填，服务层把关）；platform=企业级（project_id 置 NULL）。
        sa.Column("scope", sa.String(16), nullable=False, server_default="project"),
        sa.Column("name", sa.String(200), nullable=False),
        sa.Column("description", sa.String(1000), nullable=True),
        sa.Column("dataset", sa.String(32), nullable=False),
        sa.Column("dimensions", sa.JSON(), nullable=False),
        sa.Column("measures", sa.JSON(), nullable=False),
        sa.Column("chart_type", sa.String(16), nullable=False, server_default="line"),
        sa.Column("filters", sa.JSON(), nullable=False),
        sa.Column("owner_id", sa.String(36), nullable=True, index=True),
        sa.Column("created_by", sa.String(36), nullable=True),
        sa.Column("updated_by", sa.String(36), nullable=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Index("ix_report_definition_project_scope", "project_id", "scope"),
    )

    op.create_table(
        "report_snapshot",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=True),
        # 证据链可断：定义删了快照仍可读（NULL = 定义已不在或未跟踪）。
        sa.Column("definition_id", sa.String(36), nullable=True, index=True),
        sa.Column("name", sa.String(200), nullable=False),
        # 生成时刻的完整渲染数据；之后任何源数据变化都不许回写这坨。
        sa.Column("payload", sa.JSON(), nullable=False),
        sa.Column("created_by", sa.String(36), nullable=True, index=True),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.Index("ix_report_snapshot_project_created", "project_id", "created_at"),
    )


def downgrade() -> None:
    op.drop_table("report_snapshot")
    op.drop_table("report_definition")
