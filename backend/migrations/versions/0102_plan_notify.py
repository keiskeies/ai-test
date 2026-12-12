"""0102：计划「执行完通知」列 `plan_record.notify_event`（S-7）。

## 为什么要这一列

`notify/hooks.py` 的 `on_run_finalized` 第一行就是 `if trigger != "schedule": return`——
手工执行与「计划里点执行」投出去的 run 落终态时**零通知**。计划正文（S-7）要的是
「执行完告诉我」，而这件事今天没有任何一列能回答：`notify_subscription` 管的是项目级的
「对象事件 → 渠道」，不是「这个计划的执行结果要不要给关注人一份站内信」。

## 为什么是列而不是 notify_subscription 上的一条行

订阅表的主键语义是 `(project_id, object_type, event)`（models.py:124 的唯一键）——
**一个项目里一类对象的一个事件只有一条**。这一列要的是「按计划各配一份」，落在订阅表上
就得把 plan_id 塞进那个唯一键，等于改掉那张表的身份；而 `SUBSCRIPTION_EVENTS_BY_OBJECT`
是「发得出来的事件」的校验真值，塞一条只属于某个计划的事件进去会开出一个项目级选项，
它在别的计划上根本不触发。计划自己的开关就长在计划行上。

## 为什么 nullable=False + server_default="none"

存量计划不是「配置过、选了不通知」，是**从未有过这个开关**。server_default 让存量行落
`none`，于是这次上线对存量行为的影响**恰好为零**（手动 run 仍然零通知 = 验收第 3 条的
另一半）。反过来若给个 `on_failure`，一次加列就给全仓每个计划打开了一个功能，
那属口径变更，不属加列。

## 为什么列宽 16

最长值 `always` 只有 6 字符。16 不是拍的：同族短枚举在用同一档宽度
（`run_record.trigger` 与 `run_record.status` 都是 String(16)，execution/models.py:30、:34），
而 `notify_inbox.event` / `notify_subscription.event` 是 String(32)——那两张表要装
`STATUS_CHANGED` 这种长码。这里没有超过 16 的值，跟着 trigger/status 那一档，不新造一档。

## downgrade

drop 这一列。降级后每个计划的「执行完通知」选择丢失、全部回到不通知——这是降级的真实
代价，不往别处偷存（不写 JSON 影子列、不塞 request_snapshot）。
"""
from __future__ import annotations

import sqlalchemy as sa
from alembic import op

revision: str = "0102"
down_revision: str | None = "0101"
branch_labels: str | None = None
depends_on: str | None = None


def upgrade() -> None:
    op.add_column(
        "plan_record",
        sa.Column("notify_event", sa.String(16), nullable=False, server_default="none"),
    )


def downgrade() -> None:
    op.drop_column("plan_record", "notify_event")
