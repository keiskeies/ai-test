"""0078：run_record 加 `request_snapshot_grade` 一列（D368）。

`request_snapshot` 这一格存的从来不只一种东西（台账 §184）：接口调试存的是**半成品请求**
（域名/环境层已应用、`${var}` 未渲染），场景调试存的是**执行蓝本** `{graph, variables,
fail_fast}`，定时投递存的是**路由元数据** `{'schedule_task_id': …}`。运行详情却把它一律标成
「请求」——后两种是拿「请求」这个名字展示一段根本不是请求的东西。

为什么等级必须**在出生时盖**、不能读侧推（§186.3）：`(subject_type, trigger)` 这一对按等级
**不是单射**——`('scenario','schedule')` 既落在 METADATA（`schedule/service.py` 的定时投递），
也可能落在「蓝本缺失」（`orchestration.py` 的 `trigger` 是形参，`trigger_from_entry` 的白名单
含 schedule）。有一对输入落两种等级，整条读侧映射就作废：要判对，只有出生点知道自己传没传快照。

为什么**不回填**、也**不引入 `absent`**（§186.4）：老行不知道自己是哪一等，猜一个标题就是编。
这一列的口径是「有值 ⇔ `request_snapshot` 有内容」，再写一个 `absent` 等于把同一个事实写两遍，
两处早晚分叉。所以「无快照」仍按形状判（列值为空），不写 `IS NULL` 的新语义。

⚠ 纯加列在整库快照差集里看不见（没有新表），真断言在
`tests/test_d368_snapshot_grade.py`：五等出生点各落一行、grade 读得回来、老形状读出 None。

down 在临时库真跑 upgrade → downgrade -1 → upgrade（`scripts/check_migration_down.py 0078`，
`EXPECT["0078"] = []`），demo 库禁跑（禁令）。

Revision ID: 0078
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0078"
down_revision: str | None = "0077"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("run_record",
                  sa.Column("request_snapshot_grade", sa.String(16), nullable=True))


def downgrade() -> None:
    op.drop_column("run_record", "request_snapshot_grade")
