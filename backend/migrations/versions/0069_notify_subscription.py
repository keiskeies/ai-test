"""0069：项目级消息设置 notify_subscription（D320）。

一条订阅 = 「某项目的某类对象发生某个事件 → 走这几个渠道发给这批人」。表形状对表 MS 的
message_task，但两处刻意的差别（详见模型 docstring 的账）：

- 渠道与接收人各存一个 JSON 列表（schedule_task.notify_channel_ids 同型），不建关联表：
  本仓没有「按渠道/按用户反查订阅」的读者，两张表在出现读者之前是纯负担（一列不多）。
- enabled 默认 1：MS 的 `enable BIT DEFAULT 0` 服务的是「项目创建时系统自动建一堆关着的
  行让用户去开」；本仓的行是用户手动逐条建的，默认关＝建一条不生效的订阅（假门）。

时刻列走 DateTime（模型侧 UtcDateTime 存 UTC naive），与 0021 同型。
无外键：级联显式编码（渠道删除只清 last_send，不碰订阅；项目删除走应用层清理）。

这条 down 与 0021 同法在临时库真跑 upgrade → downgrade -1 → upgrade
（`scripts/check_migration_down.py 0069`，真去真回），demo 库禁跑（禁令）。

Revision ID: 0069
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0069"
down_revision: str | None = "0068"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "notify_subscription",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("object_type", sa.String(24), nullable=False),
        sa.Column("event", sa.String(32), nullable=False),
        # JSON 不给 server_default：MySQL 的 JSON 列不允许字面量默认值（与 0021 的
        # notify_channel.config / schedule_task.notify_channel_ids 同处理），空值由 ORM default 兜。
        sa.Column("channel_ids", sa.JSON(), nullable=False),
        sa.Column("receivers", sa.JSON(), nullable=False),
        sa.Column("enabled", sa.SmallInteger(), nullable=False, server_default="1"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        sa.UniqueConstraint("project_id", "object_type", "event", name="uq_notify_subscription_event"),
    )


def downgrade() -> None:
    op.drop_table("notify_subscription")
