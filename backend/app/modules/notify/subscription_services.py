"""D320 项目级通知订阅服务面（消息设置）：本项目把哪类事件发到哪些渠道、发给谁。

四条这里特有的口径：

① **一个事件一条订阅**（409 duplicate_event）。MS 的 message_task 建表没有这个键，同事件
   能存多行，而发射点是「按行遍历各发一遍」——用户视角是「我订了一次，收到三条」。库侧还有
   uq_notify_subscription_event 兜并发（两个请求互相看不见对方的判重，双双通过时只有键拦得住）。

② **接收人在保存时就校验，不在发送时才发现**（MS 把 checkUserExistProject 放在发送侧
   NoticeMessageTaskService:239-284，本仓放保存侧）。理由不是偏好：发送发生在缺陷保存的
   尾巴上，那时已经无法把「你填的人不在这个项目里」告诉任何人，只能静默跳过；静默跳过的
   通知等于没通知，而用户以为订上了。占位符不校验（值在事件上下文里，保存时无从得知）；
   非占位符 token 必须是本项目的 project_member.user_id，否则 422 并点名是哪几个。

③ **payload 里没有地址字段，也不接受**（见 subscription_schemas ③）。请求体多带一个
   to_addr 不会报错——本仓所有 payload 都不开 extra="forbid"，这是既有契约，不为这一处开
   特例——但它**必然无效**：地址只在发送时由 receivers 解出的用户 id + EMAIL 渠道自己的
   config["to_addr"] 决定。测试钉的是「那字段是死的」，不是「会被拒」。

④ 渠道只校验「存在」，不校验「可读」（notify_channel_delete 不 require schedule:read 的
   同款判断：拦不拦由数据决定）。渠道是平台级资产，能订阅到一条读不到详情的渠道不是漏洞
   ——订阅本身不泄露渠道配置，发送也只在服务端发生。界面已经对「读不到渠道」降级提示，
   服务面这里只挡不存在的 id（拼错的 id 会静默不发，比 422 难查得多）。
"""
from __future__ import annotations

from sqlalchemy import bindparam, select, text

from app.core.errors import ApiError, OkOut
from app.core.service import ensure_project_access, service
from app.modules.notify import subscription_schemas as schemas
from app.modules.notify.models import (
    RECEIVER_PLACEHOLDERS,
    SUBSCRIPTION_EVENTS_BY_OBJECT,
    SUBSCRIPTION_OBJECT_TYPES,
    NotifySubscription,
)
from app.modules.notify.schemas import iso


def _out(row: NotifySubscription) -> schemas.SubscriptionOut:
    return schemas.SubscriptionOut(
        id=row.id, project_id=row.project_id, object_type=row.object_type, event=row.event,
        channel_ids=list(row.channel_ids or []), receivers=list(row.receivers or []),
        enabled=bool(row.enabled),
        created_at=iso(row.created_at), updated_at=iso(row.updated_at),
    )


def _check_enum(object_type: str, event: str) -> None:
    """按**对象**判事件（D323）：D320/D322 时三类对象都是全五个事件，拿全局元组判等价；
    TEST_PLAN 只有三个 ⇒ 全局判会接受 `TEST_PLAN + COMMENT` 这种**存得进去却永不触发**的行。
    订了却收不到是这套订阅面最坏的失效（用户以为订上了，而计划评论这张表根本不存在），
    所以这里必须在保存时就 422，而不是留一行永远静默的配置。
    """
    if object_type not in SUBSCRIPTION_OBJECT_TYPES:
        raise ApiError("validation_failed", "订阅对象类型不在枚举内：" + object_type, 422,
                       {"object_type": object_type, "allowed": list(SUBSCRIPTION_OBJECT_TYPES)})
    allowed = SUBSCRIPTION_EVENTS_BY_OBJECT[object_type]
    if event not in allowed:
        raise ApiError("validation_failed",
                       object_type + " 没有这个事件：" + event + "（该类对象可订 "
                       + "、".join(allowed) + "）", 422,
                       {"event": event, "object_type": object_type, "allowed": list(allowed)})


# 跨模块取数走表名 SQL（契约 1：notify 不 import iam；notify/service.py:87 同法）。
# expanding=True 必需：实测去掉它 asyncmy 直接抛 → 接口 500（不是「查不到所以都算非成员」
# 那种静默形状——变异 8 实测过）。总之这条 SQL 只有点名展开才跑得通。
_SQL_CHANNELS = text("SELECT id FROM notify_channel WHERE id IN :ids").bindparams(
    bindparam("ids", expanding=True))
_SQL_MEMBERS = text("SELECT user_id FROM project_member "
                    "WHERE project_id = :pid AND user_id IN :uids").bindparams(
    bindparam("uids", expanding=True))


async def _check_channels(db, channel_ids: list[str]) -> None:
    """只挡不存在的渠道 id：拼错一个字母的渠道＝这条订阅永远不会响，且没有任何地方会说。"""
    if not channel_ids:
        return
    found = set((await db.execute(_SQL_CHANNELS, {"ids": list(channel_ids)})).scalars().all())
    missing = [c for c in channel_ids if c not in found]
    if missing:
        raise ApiError("validation_failed", "通知渠道不存在：" + "、".join(missing), 422,
                       {"channel_ids": missing})


async def _check_receivers(db, project_id: str, receivers: list[str]) -> None:
    """非占位符的接收人必须是本项目成员（口径 ②：保存时拦，别在发送时静默跳过）。

    MS 把校验放在发送侧（NoticeMessageTaskService.checkUserExistProject():239-284），这里
    挪到保存侧：发送发生在缺陷保存的尾巴上，那时已经没法告诉任何人「你填的人不在这个项目」，
    只能静默跳过——静默跳过的通知等于没通知，而用户以为订上了。
    """
    ids = [r for r in receivers if r not in RECEIVER_PLACEHOLDERS]
    if not ids:
        return
    members = set((await db.execute(
        _SQL_MEMBERS, {"pid": project_id, "uids": ids})).scalars().all())
    outside = [r for r in ids if r not in members]
    if outside:
        raise ApiError("validation_failed",
                       "接收人不是本项目成员：" + "、".join(outside), 422,
                       {"receivers": outside, "placeholders": list(RECEIVER_PLACEHOLDERS)})


def _check_required(channel_ids: list[str], receivers: list[str]) -> None:
    """空渠道/空接收人的订阅是假门：行存在、开关亮着，但一条也不会发。界面已经把新增按钮
    按住了，这里挡的是直接打接口的调用方（含 Agent 工具路径）。"""
    if not channel_ids or not receivers:
        raise ApiError("validation_failed", "订阅必须同时有渠道与接收人", 422,
                       {"channel_ids": channel_ids, "receivers": receivers})


async def _one(db, project_id: str, subscription_id: str) -> NotifySubscription:
    row = (await db.execute(select(NotifySubscription).where(
        NotifySubscription.id == subscription_id,
        NotifySubscription.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "订阅不存在", 404, {"subscription_id": subscription_id})
    return row


@service(
    perm="notify:subscription:read", effect="read", name="notify_subscription_list",
    description="列出本项目的缺陷消息订阅（事件 × 渠道 × 接收人，不分页：订阅总数就是事件数）",
    http={"method": "GET", "path": "/notify-subscriptions", "tags": ["notify"]},
    resident=False,
)
async def notify_subscription_list(payload: schemas.SubscriptionListIn, ctx) -> schemas.SubscriptionListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("notify:subscription:read")
    assert ctx.db is not None
    rows = (await ctx.db.execute(
        select(NotifySubscription).where(NotifySubscription.project_id == payload.project_id)
        .order_by(NotifySubscription.event, NotifySubscription.id))).scalars().all()
    return schemas.SubscriptionListOut(items=[_out(r) for r in rows])


@service(
    perm="notify:subscription:create", effect="write", name="notify_subscription_create",
    description="新增订阅（一个项目一个事件只一条；渠道须存在，非占位符接收人须是本项目成员）",
    http={"method": "POST", "path": "/notify-subscriptions", "tags": ["notify"], "status": 201},
    tool=False, resident=False,
)
async def notify_subscription_create(payload: schemas.SubscriptionCreateIn, ctx) -> schemas.SubscriptionOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("notify:subscription:create")
    assert ctx.db is not None
    _check_enum(payload.object_type, payload.event)
    _check_required(payload.channel_ids, payload.receivers)
    await _check_channels(ctx.db, payload.channel_ids)
    await _check_receivers(ctx.db, payload.project_id, payload.receivers)
    dup = (await ctx.db.execute(select(NotifySubscription).where(
        NotifySubscription.project_id == payload.project_id,
        NotifySubscription.object_type == payload.object_type,
        NotifySubscription.event == payload.event))).scalar_one_or_none()
    if dup is not None:
        raise ApiError("duplicate_event", "该事件已有订阅，请在列表里改这一条而不是再加一条", 409,
                       {"event": payload.event, "subscription_id": dup.id})
    row = NotifySubscription(
        project_id=payload.project_id, object_type=payload.object_type, event=payload.event,
        channel_ids=list(payload.channel_ids), receivers=list(payload.receivers))
    ctx.db.add(row)
    await ctx.db.commit()
    return _out(row)


@service(
    perm="notify:subscription:update", effect="write", name="notify_subscription_update",
    description="更新订阅（PATCH：渠道/接收人/开关，事件与对象类型不可改——改事件=换一条订阅）",
    http={"method": "PATCH", "path": "/notify-subscriptions/{subscription_id}", "tags": ["notify"]},
    tool=False, resident=False,
)
async def notify_subscription_update(payload: schemas.SubscriptionUpdateIn, ctx) -> schemas.SubscriptionOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("notify:subscription:update")
    assert ctx.db is not None
    row = await _one(ctx.db, payload.project_id, payload.subscription_id)
    if payload.channel_ids is not None:
        _check_required(payload.channel_ids, list(row.receivers or []))
        await _check_channels(ctx.db, payload.channel_ids)
        row.channel_ids = list(payload.channel_ids)
    if payload.receivers is not None:
        _check_required(list(row.channel_ids or []), payload.receivers)
        await _check_receivers(ctx.db, payload.project_id, payload.receivers)
        row.receivers = list(payload.receivers)
    if payload.enabled is not None:
        row.enabled = 1 if payload.enabled else 0
    await ctx.db.commit()
    return _out(row)


@service(
    perm="notify:subscription:delete", effect="destructive", name="notify_subscription_delete",
    description="删除订阅（删掉就是不再打扰：订阅是唯一真相，没有需要一并清理的引用）",
    http={"method": "POST", "path": "/notify-subscriptions/{subscription_id}/delete",
          "tags": ["notify"]},
    tool=False, resident=False,
)
async def notify_subscription_delete(payload: schemas.SubscriptionGetIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("notify:subscription:delete")
    assert ctx.db is not None
    row = await _one(ctx.db, payload.project_id, payload.subscription_id)
    await ctx.db.delete(row)
    await ctx.db.commit()
    return OkOut(ok=True)
