"""0086：退役 plan_run_link 表（D376 / 审计 A9 后段，台账 §210.54）。

D374 把「这次 run 属于哪个计划」盖进 run 行出生那一刻（run_record.plan_id），
回填 handler 改读 run_record.plan_id 后，这张表在 app/ 里 **0 读点**：
- 写点 2 处（testplan/services.py:1025 删、:3192 计划执行加）全删；
- 唯一读点 functional/services.py:1794-1798 已被 D374 换成读 run 行；
- web/src 对 plan_run_link 零引用（§210.52 对盘 grep 0 命中）。

每一列要么没读、要么被 run_record 复制（run_id 是主键、project_id/plan_id 一一对应、
link_id 全仓 0 反查、created_at 无消费）⇒ 这张表不携带任何读点会消费的事实。
死索引 ix_plan_run_link_plan 随表一起消失。

⚠ 这是一条 **表删除** 迁移，落地后成为链尾。scripts/check_migration_down.py 的判定模型
是「up 加了什么表/列」(up-additive-only)：
- _effects 只从 up 的渲染 DDL 取 create_table / add_column；纯 drop_table 的 up 渲染不出
  CREATE TABLE ⇒ want_t = ∅；
- 判定第 2 步要求「down 脱掉的表 == up 建的表」(gone_t == want_t)，但本条 down 脱掉的
  plan_run_link 恰恰不是 up 建的（up 是删，不是建）⇒ 结构性 FAIL；
- 第 3 步「down 之后重放 up 要升回原样」也断：重放 0086 的 up＝再删一次 plan_run_link，
  而 0085 的 up 不含 plan_run_link ⇒ 升不回。
⇒ **这条 drop 成为链尾后 ⑧ 结构上不可跑**（不是登记错、是工具模型覆盖不了表删除）。
  退役的门改由三件担：
  ① 零引用普查：grep -rn "plan_run_link|PlanRunLink|PLAN_RUN_LINK" app/ tests/ == 0
     （物理表、ORM、反射、写点、种子全清；只留 0062 那条历史迁移里的字面量＝迁移史不动）；
  ② tests/test_d376_* 一条腿断言「head 快照里 plan_run_link 不存在」＋一条腿真跑
     upgrade head → downgrade -1（临时库）验证 downgrade 能把它重建回来（把 ⑧ 对 drop 的
     那两脚换成能跑的等价物）；
  ③ 全量测试套件的「升 head」仍绿（它从不跑 downgrade，删表不影响正向）。

downgrade 写成**可重放**（按 0062 的 create_table 原样重建表＋索引），语义上仍是「退役」：
正向删表，downgrade 只为 ⑧ 式的临时库回放与误操作兜底，不是「留着这张表」。

Revision ID: 0086
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0086"
down_revision: str | None = "0085"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # 先删索引再删表（与 0062 downgrade 的形状一致）：
    op.drop_index("ix_plan_run_link_plan", table_name="plan_run_link")
    op.drop_table("plan_run_link")


def downgrade() -> None:
    # 按 0062 upgrade 的原样 DDL 重建（5 列 + 复合主键 + 索引），保证 ⑧ 式临时库回放能升回。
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
