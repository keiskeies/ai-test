"""D329 站内信收件箱服务面（审计 A1）：出站订阅之外的那一半——事件落进收件人的盒子。

五条这里特有的口径：

① **六条端点全是「自己的盒子」**：请求体里没有 receiver_id，服务体一律按 `ctx.user_id` 过滤。
   这不是偷懒：能读别人的收件箱＝把 IAM 里的姓名、对象标题、项目名交给同租户任意登录人。
   MS 也是服务端强制 `receiver = session user`（NotificationService.java:61-67、:79-84）。
   权限点因此走 `auth:self` + `dynamic_perm`（personal_profile_get 同口径），**不新造**
   `notify:inbox:read`：MS 那边有 SYSTEM_NOTIFICATION:READ 这个字典点，但它所有成员角色都有——
   一个谁都有的点在字典里只是噪声，而一旦有人手动取消勾选，后果是「订了通知却永远看不到
   通知」，比没有这个开关更糟。

② **未读数没有时间窗**。MS 的 count 只算最近 3600 秒、列表只列最近 90 天
   （BaseNotificationMapper.xml:13、:43），两条窗口还不一致：积压的未读在铃铛上消失、
   点进列表却在。同一条事实被两个查询各说一遍必然漂移，这里只留一条口径：未读就是未读。

③ **不做保留期清理**。MS 每天 00:03 删三个月前的行（CleanNotificationJob.java:29-68），
   那是给「无上限增长的 longtext 正文」腾地方；我们的 `objects` 是 id+name 的薄快照（几百字节）。
   而**没有可见处的删除机制比没有删除更危险**：清理一旦有 bug 吃掉未读，用户无从发现，
   等发现时数据已不可恢复。真要做保留期，先要有「清了多少条」的落点（审计流水），届时单开一批。

④ **对象被删不级联清行**。MS 在所有删除路径里都没有清通知的代码，前端只是对 operation 含
   DELETE 的行禁用深链（NotificationData.vue:90）。收件箱里的 DELETED 事件是「你的东西被人删了」
   的**唯一**站内记录，级联清掉等于销毁通知本身。

⑤ **没有幂等键**（见 0072 迁移的取证）：core 的钩子契约不给事件身份，重复的责任在发射点。
   所以本模块的写入口只有一个、且只在 `_handle` 里被调一次——不在渠道循环里。

⑥ **操作人自己不进盒子**（比 MS 的现行行为严，且这是有意的）。MS 只在站内信那一个 sender 里
   判了排除自己（`InSiteNoticeSender.java:30-32`，六个 sender 里只有它引用），而它的开关
   `NoticeModel.excludeSelf` 是原始 boolean（默认 false，`:61`）、全仓唯一一次赋值是
   `setExcludeSelf(false)`（`NoticeSendService.java:94`）——**那段排除自己的代码在 v2.10 里永远不执行**。
   所以「MS 排除了自己」是错的，「MS 想排除但漏了设值」才是对的读法。我们按意图做实：
   自己改的东西不该在铃铛上算一条未读（我订了状态变化、自己改 5 条就吃 5 个红点）。
   **只对站内信生效**：邮件/webhook 仍照 D320 的行为发给操作人，与 MS 一致，也保住「订阅了就该有凭据」。
"""
from __future__ import annotations

import json
from typing import Any

from sqlalchemy import String, cast, func, or_, select, update

from app.core.errors import ApiError
from app.core.service import service
from app.modules.notify import inbox_schemas as schemas
from app.modules.notify.models import INBOX_EVENTS, INBOX_STATUS, NotifyInbox
from app.modules.notify.schemas import iso
from app.shared.filters import _like


def _objects(row: NotifyInbox) -> list[dict[str, Any]]:
    raw = row.objects
    if isinstance(raw, str):  # JSON 列的驱动回读形状不保证（subscription_hooks._as_list 同款归一）
        raw = json.loads(raw)
    return [o for o in (raw or []) if isinstance(o, dict)]


def _out(row: NotifyInbox) -> schemas.InboxOut:
    return schemas.InboxOut(
        id=row.id, project_id=row.project_id, object_type=row.object_type, event=row.event,
        objects=[schemas.InboxObjectOut(id=str(o.get("id") or ""), name=str(o.get("name") or ""))
                 for o in _objects(row)],
        operator_id=row.operator_id, operator_name=row.operator_name, status=row.status,
        created_at=iso(row.created_at))


def _check_status(status: str | None) -> None:
    """枚外 status 422（notify_channel.type 同款「显式拒绝不静默改值」）。

    不拦的话 `status=unred` 会静默返回空列表——用户以为自己没有未读，而真正的原因是拼错。
    """
    if status is not None and status not in INBOX_STATUS:
        raise ApiError("invalid_status", "status 只能是 UNREAD / READ 或不传（全部）", 422,
                       {"status": status, "allowed": list(INBOX_STATUS)})


def _check_event(event: str | None) -> None:
    """枚外 event 422（与 _check_status 同口径）。

    词表用 INBOX_EVENTS 而不是 SUBSCRIPTION_EVENTS：REPLY 只进盒子、不进订阅配置面
    （D331），但盒子里有它的行——筛选用词表漏了它，回复通知就永远筛不出来。
    """
    if event is not None and event not in INBOX_EVENTS:
        raise ApiError("invalid_event", "event 不在事件词表内", 422,
                       {"event": event, "allowed": list(INBOX_EVENTS)})


def _base_conds(user_id: str, status: str | None = None,
                project_id: str | None = None) -> list[Any]:
    """收件箱可见性 + 状态 + 项目三个谓词的**唯一**出处。

    未读数（count / read / read_all / delete 回包）与列表 total 必须从这里起手：
    「未读数与列表一致」不是靠两处各写一遍再祈祷对齐，是同一份谓词对象。
    列表再往上叠 keyword/event；count 端点不叠（口径 ②：未读就是未读，不跟筛选走）。
    """
    conds: list[Any] = [NotifyInbox.receiver_id == user_id]
    if status is not None:
        conds.append(NotifyInbox.status == status)
    if project_id:
        conds.append(NotifyInbox.project_id == project_id)
    return conds


async def _unread(db, user_id: str, project_id: str | None = None) -> int:
    conds = _base_conds(user_id, "UNREAD", project_id)
    return int((await db.execute(
        select(func.count()).select_from(NotifyInbox).where(*conds))).scalar_one())


@service(
    perm="auth:self", effect="read", name="notify_inbox_list",
    description="我的站内信（按时间倒序翻页，可按 UNREAD/READ 与项目过滤；只含当前登录人自己的行）",
    http={"method": "GET", "path": "/notify-inbox", "tags": ["notify"]},
    dynamic_perm=True, tool=False,
)
async def notify_inbox_list(payload: schemas.InboxListIn, ctx) -> schemas.InboxListOut:
    assert ctx.db is not None
    _check_status(payload.status)
    _check_event(payload.event)
    # 与 _unread 同源（_base_conds）：status=UNREAD 的列表 total 与铃铛未读数从此是同一份谓词。
    conds: list[Any] = _base_conds(ctx.user_id, payload.status, payload.project_id)
    if payload.event is not None:
        conds.append(NotifyInbox.event == payload.event)
    if payload.keyword and payload.keyword.strip():
        kw = payload.keyword.strip()
        # 对象快照是 JSON 数组：按整段文本做包含（MySQL 把 JSON 转串时中文原样保留），
        # 再并上操作人姓名。self_group 把 OR 关进括号——裸 or_ 会把可见性谓词一起吃进去。
        # 转义走 _like：用户敲的 % / _ 是字面量。
        conds.append(or_(
            cast(NotifyInbox.objects, String).like(f"%{_like(kw)}%", escape="\\"),
            NotifyInbox.operator_name.like(f"%{_like(kw)}%", escape="\\"),
        ).self_group())
    total = int((await ctx.db.execute(
        select(func.count()).select_from(NotifyInbox).where(*conds))).scalar_one())
    rows = (await ctx.db.execute(
        select(NotifyInbox).where(*conds)
        # created_at 同秒的行翻页会跳条（MySQL 对等值行不保证顺序），id 作二级排序把顺序钉死。
        .order_by(NotifyInbox.created_at.desc(), NotifyInbox.id.desc())
        .offset((payload.page - 1) * payload.size).limit(payload.size))).scalars().all()
    return schemas.InboxListOut(items=[_out(r) for r in rows], total=total,
                                page=payload.page, size=payload.size)


@service(
    perm="auth:self", effect="read", name="notify_inbox_count",
    description="我的未读条数（顶栏铃铛轮询；无时间窗，见模块口径 ②）",
    http={"method": "GET", "path": "/notify-inbox/unread-count", "tags": ["notify"]},
    dynamic_perm=True, tool=False,
)
async def notify_inbox_count(payload: schemas.InboxCountIn, ctx) -> schemas.InboxCountOut:
    assert ctx.db is not None
    return schemas.InboxCountOut(unread=await _unread(ctx.db, ctx.user_id, payload.project_id))


@service(
    perm="auth:self", effect="write", name="notify_inbox_read",
    description="把一条站内信标成已读（只能标自己的），返回标完之后还剩几条未读",
    http={"method": "POST", "path": "/notify-inbox/{notification_id}/read", "tags": ["notify"]},
    dynamic_perm=True, tool=False,
)
async def notify_inbox_read(payload: schemas.InboxReadIn, ctx) -> schemas.InboxCountChangedOut:
    assert ctx.db is not None
    # 先按 (id, receiver) 认领，再谈改不改：**与 notify_inbox_delete 同形**。
    # 只写 `UPDATE ... WHERE id AND receiver AND status='UNREAD'` 的写法是错的：别人的行、
    # 已读的行、不存在的行统统影响 0 行，于是三条路都回 200 + 「我还剩几条未读」。测试抓到的是
    # 别人递我的行 id 也拿 200——那不是「幂等」，是一个**探测别人 id 的 oracle**（200 与 404
    # 一分为二，就能拿请求试出某个 id 属于谁），而 delete 那条我明确写了不给这个 oracle。
    # 认领之后再判 status：**已读的行重复点一次不是错**（返回剩余未读，不回 409），
    # 但也不发 UPDATE——否则每次重复点都把 updated_at 抖一下。
    row = (await ctx.db.execute(
        select(NotifyInbox.id).where(NotifyInbox.id == payload.notification_id,
                                     NotifyInbox.receiver_id == ctx.user_id)
    )).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "站内信不存在", 404, {"notification_id": payload.notification_id})
    await ctx.db.execute(
        update(NotifyInbox)
        .where(NotifyInbox.id == payload.notification_id,
               NotifyInbox.receiver_id == ctx.user_id,
               NotifyInbox.status == "UNREAD")
        .values(status="READ"))
    await ctx.db.commit()
    # 返回剩余未读：铃铛点一条就该掉一个数，省一次轮询往返（MS 靠 WS 推，我们没有 WS）。
    return schemas.InboxCountChangedOut(count=await _unread(ctx.db, ctx.user_id))


@service(
    perm="auth:self", effect="write", name="notify_inbox_read_all",
    description="全部标成已读（可限定项目；不传＝跨项目全清），返回清完之后还剩几条未读",
    http={"method": "POST", "path": "/notify-inbox/read-all", "tags": ["notify"]},
    dynamic_perm=True, tool=False,
)
async def notify_inbox_read_all(payload: schemas.InboxReadAllIn,
                                ctx) -> schemas.InboxCountChangedOut:
    assert ctx.db is not None
    conds: list[Any] = _base_conds(ctx.user_id, "UNREAD", payload.project_id)
    await ctx.db.execute(update(NotifyInbox).where(*conds).values(status="READ"))
    await ctx.db.commit()
    return schemas.InboxCountChangedOut(count=await _unread(ctx.db, ctx.user_id))


@service(
    perm="auth:self", effect="destructive", name="notify_inbox_delete",
    description="删掉自己的一条站内信（硬删，只影响这一条；对象本身与别人的同事件行不受影响）",
    http={"method": "DELETE", "path": "/notify-inbox/{notification_id}", "tags": ["notify"]},
    dynamic_perm=True, tool=False,
)
async def notify_inbox_delete(payload: schemas.InboxDeleteIn,
                              ctx) -> schemas.InboxCountChangedOut:
    assert ctx.db is not None
    row = (await ctx.db.execute(
        select(NotifyInbox).where(NotifyInbox.id == payload.notification_id,
                                  NotifyInbox.receiver_id == ctx.user_id)
    )).scalar_one_or_none()
    if row is None:
        # 404 而不是 204「幂等成功」：别人的行与不存在的行都不该区分（区分＝探测 id 的 oracle）。
        raise ApiError("not_found", "站内信不存在", 404, {"notification_id": payload.notification_id})
    await ctx.db.delete(row)
    await ctx.db.commit()
    return schemas.InboxCountChangedOut(count=await _unread(ctx.db, ctx.user_id))


# ——————— 发射侧（由 subscription_hooks._handle 在解完接收人后调），不是 HTTP 端点 ———————

def snapshot_of(items: list[dict[str, Any]]) -> list[dict[str, str]]:
    """事件载荷 → 薄快照 `[{id, name}]`：只留深链与列表显示要的两项。

    为什么现拷不现查：DELETED 事件发出时对象行已经没了（`_follower_ids` 允许载荷带快照是同
    一个理由）。为什么只留两列：正文文案在**读的时候**由 object_type + event + name 现拼，
    存整段 Markdown 等于把文案冻在写入时刻——改一次措辞，历史消息还在念旧句子（MS 的
    `content` 存 JSON paramMap、前端 util.js:3-45 现拼，也是这个取向）。
    """
    out: list[dict[str, str]] = []
    for it in items:
        oid = str(it.get("id") or "")
        if not oid:
            continue  # 没有 id 的对象连深链都给不了，念个空名字不如不念
        out.append({"id": oid, "name": str(it.get("name") or it.get("title") or "")})
    return out


async def emit_inbox(db, *, project_id: str, object_type: str, event: str,
                     items: list[dict[str, Any]], receiver_ids: list[str],
                     operator_id: str | None, operator_name: str | None) -> int:
    """按接收人逐人落一行快照，返回写入条数。

    与渠道发送的关系：这个方法**在渠道循环之前**调一次（`_handle` 里），理由见调用点注释——
    站内信不该因为一条 webhook 挂了而少发，也不该因为多渠道而多发。
    逐人 insert 而不是 bulk：接收人是个位数（订阅 receivers 的规模），换来的是「同一个人重复
    只写一条」的保序去重可以在这里做掉（dict.fromkeys）。
    """
    snapshot = snapshot_of(items)
    if not snapshot:
        return 0
    # ⑥ 剔操作人：落点在**这里**而不是 `_resolve`，因为 `_resolve` 的返回值同时喂邮件/webhook
    # （那两条要照 D320 继续发给操作人，见 ⑥ 的最后一句）。在 `_resolve` 里剔等于改了渠道口径。
    op = str(operator_id) if operator_id else None
    rows = [r for r in dict.fromkeys(str(r) for r in receiver_ids if r) if r != op]
    for rid in rows:
        db.add(NotifyInbox(
            project_id=project_id, object_type=object_type, event=event,
            receiver_id=rid, operator_id=operator_id, operator_name=operator_name,
            objects=snapshot))
    await db.commit()  # 独立落账：渠道发送失败上抛时不该把已经写进盒子的事一起回滚
    return len(rows)
