"""0122：perf_run 加 trigger_source 一列（D593 前置，报告列表的「触发方式」）。

## 台账里这一格为什么一直缺

MS 报告列表六项筛选里有一项「触发方式」。本仓台账（gap-E :129）把它记成 D602 的前置：
**要先有 trigger_mode 字段才能筛**。本次补的就是这个字段本身（号仍归 D593，
它本来就是「报告自有属性」那一族：D593 的 name 列同款）。

## 列

- trigger_source（VARCHAR(16)，可空，无默认值）：这一行是谁触发的。
  - 'manual'   = 用户在界面上点的（`_enqueue_perf_case`，services.py:233）。
  - 'schedule' = 定时任务到点投的（schedule/service.py:_precreate_perf_run）。

## 为什么不给列默认值 'manual'

给默认值最省事，但那是**编造历史**：存量 run 全是加列前跑的，它们当时的触发来源
无从查起——而 schedule 侧走的是 raw SQL INSERT（契约 1 不许 import performance），
历史行里也没有任何地方记过来源。给 'manual' 默认值等于把「不知道」写成「手动跑的」，
而这两句话在报告上是有差别的：一条定时跑的夜跑报告和一条人手点的报告，
看到异常时的第一反应不一样。

所以 NULL 单独成一档，读法是「触发方式未知（加列前跑的）」。同 0111/0120/0121 的纪律。

## 新行由谁写

两个投递点各写自己那一档（都在建 queued 行时写，与 status 同一次 INSERT）：

- performance/services.py `_enqueue_perf_case` → 'manual'
- schedule/service.py `_precreate_perf_run` → 'schedule'

两处都是「投递方建认领锚点」，来源在**那一刻**是确定的，不需要 worker 反查——
worker 拿到的是 run_id，反查 schedule 表就得跨模块 join（契约 1 禁），
把已知的东西在已知的时候写下，比事后猜要诚实。

## downgrade

drop 一列：触发方式随列消失（结构没了，不是数据丢了）。同 0120/0121 的纯加列 down 口径。

## 本迁移当前**未落 dev 库**

dev 库停在 0119，本迁移与 0120/0121 一并等业主统一点头后再 upgrade。
测试库不受影响：conftest 会话开始跑 alembic upgrade head。

Revision ID: 0122
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0122"
down_revision: str | None = "0121"
branch_labels = None
depends_on = None


def upgrade() -> None:
    # 列名刻意不叫 trigger：它是 MySQL 的**保留字**（CREATE/DROP TRIGGER 一族）。
    # 叫 trigger 时 schedule 侧那条 raw SQL INSERT 必须记得加反引号，而 ORM 侧
    # SQLAlchemy 会自动引 —— 两边就会漂；哪天有人手写一句不带引号的 SELECT 直接 1064。
    # 多一个词换掉一整类隐患，比在两个文件里各留一句「别忘了加引号」可靠。
    op.add_column("perf_run", sa.Column("trigger_source", sa.String(length=16),
                                    nullable=True))


def downgrade() -> None:
    op.drop_column("perf_run", "trigger_source")

