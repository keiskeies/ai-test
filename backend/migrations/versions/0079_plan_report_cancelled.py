"""0079：plan_report 加 `cancelled` 一列（D363）。

计划域此前只有四个结论计数（passed/failed/fake_error/not_executed），「这次取消过」在
任何读数里都不存在：`_link_results` 的四个条件计数里没有它，报告头也就没地方存。
业主点名的那件事（台账 §177.4）——「取消过的不能当成没跑过」——按现有形状只能二选一：
把 cancelled 折进 executed（谎报「这条跑过了」，execute_rate 虚高）或什么都不做
（等于承认「取消＝从没跑过」）。D363 的裁定是第三个形状：**多开一格，恒等式不动**。

口径（§177.5 权威版，逐条有测试）：
- `cancelled` 按 **run 计**（一条关联取消两次进 2），不是按关联条数；
- 恒等式仍是四项 `total = passed + failed + fake_error + not_executed`，cancelled 不在里面；
- `executed` 不含 cancelled ⇒ 取消过的关联仍算未执行 ⇒ 两个率逐字不动；
- 因此 cancelled **不是 not_executed 的子集**（先取消后重跑成功的关联既进 executed 又进
  cancelled），这一格可以大于 total —— schema 注释里写明了分母不同。

为什么必须存列、不能读时现算：报告是快照。D183 步 4 把「逐字节相等」写成硬判据，
读取路径只要 join 一次 run_record，删掉一条 run 旧报告就会漂（tests/test_d363_plan_cancelled.py
的快照腿与反面对照腿各拦一个方向：删 run 不变小、事后加 run 不变大）。

⚠ 纯加列在整库快照差集里看不见（没有新表），真判据在
`tests/test_d363_plan_cancelled.py`：列在、生成路径落库、旧报告不被追认。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0079`，
`EXPECT["0079"] = []`），demo 库禁跑（禁令）。

Revision ID: 0079
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0079"
down_revision: str | None = "0078"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("plan_report",
                  sa.Column("cancelled", sa.Integer(), nullable=False, server_default="0"))


def downgrade() -> None:
    op.drop_column("plan_report", "cancelled")
