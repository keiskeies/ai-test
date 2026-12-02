"""0072：站内信收件箱（D329，审计 A1）。

`notify_subscription` 只有**出站**语义：事件发生时往渠道推一把，推完就忘。
审计 A1 记的是另一半缺口——「评论/回复/指派类订阅只能靠 webhook 出去、站内看不到」，
而 D321（REPLY 不做）、D322（只开功能用例）两条裁定的前提都写着「现在没有收件箱」。
这张表就是那块地基：一次事件按接收人**逐人一行**落成快照，铃铛与消息中心页读它。

- **每接收人一行，不是一条事件一行**：已读状态是 per-receiver 的。若一条事件存一行 +
  一张 (notification, user, read) 关联表，未读数与列表要跨两表 JOIN，且「谁读过了」
  与「这条是谁的」两条时间线分开——MS 也是逐人一行（`notification` 表 receiver 列 +
  `(receiver, status)` 索引，V93__v1.12_release.sql:60-79）。
- **`objects` 是载荷快照不是外键**：通知要能活过对象本身。DELETED 事件发出去时对象行
  已经在同一条事务里删净，引用式（外键 + 现查）等于「删除时通知关注人」永不触发
  （`subscription_hooks._follower_ids` 为同一个理由允许载荷带快照）。所以也**不建外键、
  对象删除时不级联清**：清掉就等于把「这条东西被人删了」的唯一记录抹了。
- **不加 type/分组列**：MS 有 `type ∈ {MENTIONED_ME, SYSTEM_NOTICE}` 两个桶，但它
  区分的是「订阅里手点的具名用户」与「占位符解出来的人」（`AbstractNoticeSender
  .getRealUserIds:219-221` 给具名 id 打 MENTIONED_ME）。我们没有「@某人」语义，
  这个维度在本仓恒等于 SYSTEM_NOTICE——一列没人读的常量。
- **不加 read_at**：MS 的 status 只有 READ/UNREAD 两个字面值、没有已读时刻
  （Notification.java:8-33），我们也先只记状态。将来要「上次读到哪」再说。
- **没有幂等键**。`core.object_event` 的钩子契约只给 (project, object_type, event,
  objects, operator)，一次调用没有可复用的身份（`app/core/service.py:254-255`），所以
  `(event_id, receiver_id)` 这种键根本造不出来——硬造一个每次新 uuid 的唯一键只会变成
  一道永不触发的装饰。(receiver, object, event) 也不行：同一件事真能发生两次（我在同一条
  缺陷下评论两次），那种键会吃掉第二条合法通知。重复的责任在发射点（ASSIGN 比对新旧值
  才发就是这个意思），不在收件箱兜底。MS 同口径：逐人一行、无键（InSiteNoticeSender.java:27-63）。

这条 down 与 0069/0070/0071 同法在临时库真跑 upgrade → downgrade -1 → upgrade
（`scripts/check_migration_down.py 0072`），demo 库禁跑（禁令）。

Revision ID: 0072
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0072"
down_revision: str | None = "0071"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "notify_inbox",
        sa.Column("id", sa.String(36), primary_key=True),
        sa.Column("receiver_id", sa.String(36), nullable=False),
        sa.Column("project_id", sa.String(36), nullable=False, index=True),
        sa.Column("object_type", sa.String(24), nullable=False),
        sa.Column("event", sa.String(32), nullable=False),
        sa.Column("operator_id", sa.String(36), nullable=True),
        sa.Column("operator_name", sa.String(200), nullable=True),
        # JSON 不给 server_default：MySQL 的 JSON 列不允许字面量默认值（0069 同处理），空值由 ORM default 兜。
        sa.Column("objects", sa.JSON(), nullable=False),
        sa.Column("status", sa.String(8), nullable=False, server_default="UNREAD"),
        sa.Column("created_at", sa.DateTime(), nullable=False),
        sa.Column("updated_at", sa.DateTime(), nullable=False),
        # 收件箱只有两种读法：「我的按时间翻页」「我的未读几条」——两条都从 receiver 起手。
        sa.Index("ix_notify_inbox_receiver_created", "receiver_id", "created_at"),
        sa.Index("ix_notify_inbox_receiver_status", "receiver_id", "status"),
    )


def downgrade() -> None:
    op.drop_table("notify_inbox")
