"""0121：perf_run 加 started_at / ended_at 两列（D604，起止时刻）。

## 为什么 created_at 顶不上这一格

台账 E §B（D604，P1）：报告列表缺「开始时间 / 结束时间」，只有 created_at + actual_seconds
可推。但两条推路都不诚实：

- created_at 是**排队时刻**不是开跑时刻——run 行在 `_enqueue_perf_case`（services.py:211-247）
  预建（先落 queued 行再投递 worker），worker 忙时排队能差几分钟到几小时；
- actual_seconds 是发请求的**净时长**，不含排队。拿 created_at + actual_seconds 当结束时刻，
  等于把排队时间从报告里抹掉。

MS 的报告列表有「开始时间 / 结束时间 / 执行时长」三列且可排序。本迁移补前两格，
第三格已有 actual_seconds（前端 fmtDuration 渲染 h/m/s 三段），不重复做。

## 列

- started_at（DATETIME，可空）：worker 认领 run、置 status=running 的那一刻（真开始跑）。
- ended_at（DATETIME，可空）：终态落库的那一刻（含 error 行——失败也要有结束时刻）。

## 零回填

存量 run 是加列前跑的，这两格当时不存在——拿 created_at 反填 started_at 就是编造历史
（0111/0120/0109 同款纪律）。NULL 是有读法的一档：「加列前跑的，推不出来」，
与「算出来是空跑（0 秒）」分开说。

## 与 0111 三列的关系

同一套口径：可空、零回填、NULL 有读法。区别是那三列是「这次执行没产出该维度明细」，
这两列是「加列前跑的」。两句话都写给用户看，所以不合并成一档。

## downgrade

直接 drop 两列：起止时刻随列消失（结构没了，不是数据丢了——run 本体与采样不归本迁移管）。
同 0120 的纯加列 down 口径。

## 本迁移当前**未落 dev 库**

dev 库停在 0119（实测 alembic_version），本迁移与 0120 一并等业主统一点头后再 upgrade。
测试库不受影响：conftest 会话开始跑 alembic upgrade head，测试读的是含这两列的结构。

Revision ID: 0121
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0121"
down_revision: str | None = "0120"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("perf_run", sa.Column("started_at", sa.DateTime(), nullable=True))
    op.add_column("perf_run", sa.Column("ended_at", sa.DateTime(), nullable=True))


def downgrade() -> None:
    op.drop_column("perf_run", "ended_at")
    op.drop_column("perf_run", "started_at")

