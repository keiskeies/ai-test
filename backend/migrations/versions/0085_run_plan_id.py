"""0085：run_record 加 `plan_id` 一列（D374 / 审计 A9，台账 §204.4）。

`plan_execute` 今天先投 worker、**再**在末尾才 commit `plan_run_link`——worker 终态时读
link 回填功能用例，但「run 已提交、link 还没提交」是结构性中间态，四类执行（scenario/ui/adb/api）
全都躲不掉：celery 异步、inline create_task、定时单任务，回填读 link 的时机与 run 终态时机是竞态。
本条把「属于哪个计划」盖进 **run 行出生那一刻**：`plan_execute` 投递期间给 `ctx.plan_id` 赋值，
四家执行服务把 `plan_id=ctx.plan_id` 写进各自 run 行；回填 handler 改读 `run_record.plan_id`，
不再读 link ⇒ 竞态消失（读的是已提交的一个列值，与 link 何时提交再无关系）。

为什么**不回填**、也**不建索引**（同 0078/0084 的纯加列纪律）：
- 不回填：老 run 行不知道属于哪个计划，从 `plan_run_link` 反查着填 = 制造「有的行靠新列、有的行靠
  link 判存在性」的第二套真相（§204.4 否决第三条同型错误）。非计划入口（调试/单跑/定时单任务）
  本来就是 NULL，是有意义的事实。
- 不建索引：全仓按 plan 维过滤 `run_record` 的读查询是 0 条——回填按 `run_record.id` 主键读
  （functional handler）、工作台按 `project_id+started_at` 读、计划报表经 `plan_run_link` 枚举
  （那张表已有 `ix_plan_run_link_plan`）。今天没有读点，索引只有写代价没有读收益；将来真要做
  「按计划列 run 且不走 link 表」再单开一条迁移加索引。**索引必须与它的读点同批落地**（§F 删
  PLAN_RUN_LINK 反射表同源：没人读的东西不留）。

⚠ 纯加列在整库快照差集里看不见（没有新表），真断言在
`tests/test_d374_plan_id_at_birth.py`：四类出生点各落一行、`plan_id` 读得回来、非计划入口读出 None。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0085`，
`EXPECT["0085"] = []`），demo 库禁跑（禁令）。

Revision ID: 0085
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0085"
down_revision: str | None = "0084"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("run_record", sa.Column("plan_id", sa.String(36), nullable=True))


def downgrade() -> None:
    op.drop_column("run_record", "plan_id")
