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
from app.modules.notify import subscription_hooks as hooks
from app.modules.notify import subscription_schemas as schemas
from app.modules.notify import template
from app.modules.notify.models import (
    RECEIVER_PLACEHOLDERS,
    SUBSCRIPTION_EVENTS_BY_OBJECT,
    SUBSCRIPTION_OBJECT_TYPES,
    NotifyChannel,
    NotifySubscription,
    NotifySubscriptionTemplate,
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


# ══════════ 6.5 补齐：模板预览 + 测试发送（G3）══════════
#
# 模板**没有可复用的持久化载体**（notify 三张表 channel/subscription/inbox 均无模板位，
# 见 models 顶部对齐注释）：正文词表的唯一真源是 template.py 的代码级词表，预览渲染的
# 就是发送时用的同一个 render_object_event——预览与真发分叉比没有预览更坏。若将来要
# 用户自定义模板，那是新表的事（已按分工报 leader），不往别的表塞 JSON。

# 示例载荷的对象值：演示数据，形状（键名）与 hooks._build_payload 的白名单逐字相同，
# 值只在预览/测试发送里出现、由出参 sample=True / 「测试发送」横幅明说。事件与对象值
# 本身仍来自 models 的真枚举（_check_enum 把关），这里编的只有演示标题/人名。
_SAMPLE = {
    "operator_name": "张三",
    "receiver_names": ["李四", "王五"],
    "title": "示例对象：登录页点击登录没有反应",
    "num": 1001,
    "status_names": ("待处理", "处理中"),  # 仅 STATUS_CHANGED 用（真值是状态流显示名）
    "assignee_name": "王五",
    "comment": "示例评论：复现步骤是打开登录页、输入任意账号密码、点击登录。",
}


def _sample_items(object_type: str, event: str) -> list[dict]:
    """按事件拼示例对象行：与真实载荷同键（assignee_name 是 hooks 为 ASSIGN 补读的那两键）。"""
    item: dict = {"id": "sample", "num": _SAMPLE["num"], "title": _SAMPLE["title"]}
    if event == "STATUS_CHANGED":
        item["from_status_name"], item["status_name"] = _SAMPLE["status_names"]
    if event == "COMMENT":
        item["comment"] = _SAMPLE["comment"]
    if event == "ASSIGN":
        item["assignee_id"], item["assignee_name"] = "sample-user", _SAMPLE["assignee_name"]
    return [item]


# ══════════ 自定义消息模板（0132）══════════
def _tpl_out(row: NotifySubscriptionTemplate) -> schemas.SubscriptionTemplateOut:
    return schemas.SubscriptionTemplateOut(
        id=row.id, project_id=row.project_id, object_type=row.object_type, event=row.event,
        title=row.title, content=row.content, updated_at=iso(row.updated_at))


async def custom_template(db, project_id: str, object_type: str, event: str) -> NotifySubscriptionTemplate | None:
    """取该事件的项目自定义模板；无行 = 用内置渲染（发送/预览/钩子共用这一个判据）。"""
    return (await db.execute(select(NotifySubscriptionTemplate).where(
        NotifySubscriptionTemplate.project_id == project_id,
        NotifySubscriptionTemplate.object_type == object_type,
        NotifySubscriptionTemplate.event == event))).scalar_one_or_none()


def render_for_project(tpl: NotifySubscriptionTemplate | None, payload: dict) -> str:
    if tpl is not None:
        return template.render_custom(tpl.title, tpl.content, payload)
    return template.render_object_event(payload)


@service(
    perm="notify:subscription:read", effect="read", name="notify_subscription_template_list",
    description="列出项目自定义消息模板与可用变量词表",
    http={"method": "GET", "path": "/notify-subscription-templates", "tags": ["notify"]},
    resident=False,
)
async def notify_subscription_template_list(
        payload: schemas.SubscriptionTemplateListIn,
        ctx) -> schemas.SubscriptionTemplateListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("notify:subscription:read")
    assert ctx.db is not None
    rows = (await ctx.db.execute(select(NotifySubscriptionTemplate).where(
        NotifySubscriptionTemplate.project_id == payload.project_id)
        .order_by(NotifySubscriptionTemplate.object_type,
                  NotifySubscriptionTemplate.event))).scalars().all()
    return schemas.SubscriptionTemplateListOut(
        items=[_tpl_out(r) for r in rows],
        variables=[dict(v) for v in template.CUSTOM_VARIABLES])


@service(
    perm="notify:subscription:update", effect="write", name="notify_subscription_template_upsert",
    description="保存项目自定义消息模板（按项目+对象+事件 upsert；事件须在可订面内）",
    http={"method": "POST", "path": "/notify-subscription-templates", "tags": ["notify"],
          "status": 201},
    tool=False, resident=False,
)
async def notify_subscription_template_upsert(
        payload: schemas.SubscriptionTemplateUpsertIn,
        ctx) -> schemas.SubscriptionTemplateOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("notify:subscription:update")
    _check_enum(payload.object_type, payload.event)
    bad = template.custom_template_name_ok(payload.title, payload.content)
    if bad:
        raise ApiError("validation_failed", bad, 422, {"field": "content"})
    assert ctx.db is not None
    row = await custom_template(ctx.db, payload.project_id, payload.object_type, payload.event)
    if row is None:
        row = NotifySubscriptionTemplate(
            project_id=payload.project_id, object_type=payload.object_type,
            event=payload.event, title=payload.title, content=payload.content,
            updated_by=ctx.user_id)
        ctx.db.add(row)
    else:
        row.title = payload.title
        row.content = payload.content
        row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _tpl_out(row)


@service(
    perm="notify:subscription:update", effect="write", name="notify_subscription_template_delete",
    description="删除项目自定义消息模板（回退内置文案）",
    http={"method": "POST", "path": "/notify-subscription-templates/{template_id}/delete",
          "tags": ["notify"]},
    tool=False, resident=False,
)
async def notify_subscription_template_delete(
        payload: schemas.SubscriptionTemplateDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("notify:subscription:update")
    assert ctx.db is not None
    row = (await ctx.db.execute(select(NotifySubscriptionTemplate).where(
        NotifySubscriptionTemplate.id == payload.template_id,
        NotifySubscriptionTemplate.project_id == payload.project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "自定义模板不存在", 404,
                       {"template_id": payload.template_id})
    await ctx.db.delete(row)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="notify:subscription:read", effect="read", name="notify_subscription_preview",
    description="预览某类对象某个事件的通知正文（渲染真模板 + 服务端示例载荷，不发任何东西）",
    http={"method": "GET", "path": "/notify-subscriptions/template-preview", "tags": ["notify"]},
    tool=False, resident=False,
)
async def notify_subscription_preview(payload: schemas.SubscriptionPreviewIn,
                                      ctx) -> schemas.SubscriptionPreviewOut:
    """预览 = 发送的镜像：同一个 render_object_event、同一张词表，只是载荷换成示例。

    载荷只能由服务端拼（_sample_items），调用方递不进正文——否则这个接口就成了
    「往渠道截图里塞任意话」的口子。样例是单对象；批量事件的「（共 N 条）」尾巴
    要真实事件才会出现，这里不模拟。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("notify:subscription:read")
    _check_enum(payload.object_type, payload.event)
    assert ctx.db is not None
    payload_dict = hooks._build_payload(
        payload.object_type, payload.event, _sample_items(payload.object_type, payload.event),
        _SAMPLE["operator_name"], list(_SAMPLE["receiver_names"]))
    tpl = await custom_template(ctx.db, payload.project_id, payload.object_type, payload.event)
    md = render_for_project(tpl, payload_dict)
    return schemas.SubscriptionPreviewOut(markdown=md, custom=tpl is not None)


# 测试发送的正体横幅：真发到群里/邮箱的内容必须自带「这是测试」，否则示例标题
# 「示例对象：……」会以真实事件的相貌出现在别人的群里。预览（不发出）不加这条，
# 预览看的是将来真实通知的原样。
TEST_BANNER = "> 测试发送：以下是示例内容，不是真实事件。\n\n"


@service(
    perm="notify:subscription:update", effect="write", name="notify_subscription_test_send",
    description="测试发送：按这条订阅的渠道与接收人真发一次示例通知（不写站内信、不要求订阅启用）",
    http={"method": "POST", "path": "/notify-subscriptions/{subscription_id}/test-send",
          "tags": ["notify"]},
    tool=False, resident=False,
)
async def notify_subscription_test_send(payload: schemas.SubscriptionTestSendIn,
                                        ctx) -> schemas.SubscriptionTestSendOut:
    """真发一次，回执逐渠道如实返回——「发送成功」四个字必须有真凭据（D319 同族判断：

    - 权限取 :update 而不是新增动词：外发是副作用，参照 notify_channel_test 用
      `notify:channel:update` 的裁定；能改订阅的人本来就能让真事件走这些渠道发出去。
    - **不 emit_inbox**：站内信是真事件的留痕，测试内容进盒子就是污染别人的未读数。
    - 接收人解集走 hooks._resolve 全量口径（占位符按示例上下文解、非成员跳过并点名），
      地址只从 app_user.email 来（D319：请求体递不进地址）。
    - 停用中的订阅也允许测：enabled 管的是真事件打扰不打扰，测试是配置者的权利。
    - 发送后逐渠道写 last_send（D28）并 commit——渠道行的健康状态是这份回执的落账处。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("notify:subscription:update")
    assert ctx.db is not None
    row = await _one(ctx.db, payload.project_id, payload.subscription_id)
    items = _sample_items(row.object_type, row.event)
    tokens = hooks._as_list(row.receivers)
    # operator 用当前用户占位（示例正文里的「操作人」是操作这台电脑的人，不是编的第三人）；
    # CREATE_USER/PROCESSOR 两个占位符在示例上下文里没有真值，_resolve 自然解空并跳过。
    user_ids, skipped = await hooks._resolve(
        ctx.db, payload.project_id, row.object_type, tokens, items, ctx.user_id)
    info = await hooks._names(ctx.db, user_ids)
    addrs: list[str] = [mail for u in user_ids if (mail := (info.get(u) or ("", None))[1])]
    names = [info[u][0] or u for u in user_ids if u in info]
    no_email = [u for u in user_ids if u in info and not info[u][1]]
    out = schemas.SubscriptionTestSendOut(
        receivers=names, skipped_not_member=list(skipped[hooks.SKIPPED_NOT_MEMBER]),
        skipped_no_email=no_email)
    if not user_ids or not names:
        # 与真发同口径的「解不出人就不发」：每个配置渠道给一条 sent=False 的如实回执，
        # 而不是发一条没有「通知给」的空消息。
        reason = ("接收人均已不是本项目成员，未发送"
                  if out.skipped_not_member else "没有可通知的接收人，未发送")
        out.results = [schemas.ChannelSendResult(channel_id=cid, sent=False, error=reason)
                       for cid in hooks._as_list(row.channel_ids)]
        return out
    tpl = await custom_template(ctx.db, payload.project_id, row.object_type, row.event)
    md = TEST_BANNER + render_for_project(tpl, hooks._build_payload(
        row.object_type, row.event, items, ctx.user_name or None, names))
    failures: list[Exception] = []
    for cid in hooks._as_list(row.channel_ids):
        chan = (await ctx.db.execute(
            select(NotifyChannel).where(NotifyChannel.id == cid))).scalar_one_or_none()
        if chan is None:
            out.results.append(schemas.ChannelSendResult(
                channel_id=cid, sent=False, error="渠道不存在"))
            continue
        if chan.type == "EMAIL" and not addrs:
            out.results.append(schemas.ChannelSendResult(
                channel_id=cid, name=chan.name, type=chan.type, sent=False,
                error="接收人均无邮箱地址，未发送"))
            continue
        res = await hooks._send_one(ctx.db, chan, md,
                                    addrs if chan.type == "EMAIL" else None, failures)
        out.results.append(schemas.ChannelSendResult(
            channel_id=cid, name=chan.name, type=chan.type, sent=True,
            ok=res.ok, latency_ms=res.latency_ms, error=res.error, raw=res.raw))
    # last_send 落账要 commit（与 channel 测试发送同法）；failures 不回抛——回执已逐渠道
    # 如实（SendResult.ok=False + error），把「实现炸了」再变成一次 500 只会让操作者
    # 看不到哪条渠道坏了。
    await ctx.db.commit()
    return out
