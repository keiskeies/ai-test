"""站内信专用事件的钩子实现（D331，core.set_inbox_event_hook 的唯一实现）。

装配（main.create_app）：`set_inbox_event_hook(inbox_hooks.on_inbox_event)`——core 只调钩子
不认识 notify（object_event 同款形状，契约 1 由 lint-imports 守着）。

这条路与 `subscription_hooks.on_object_event` 的分工是**投递面**，不是事件种类：
- 那边读 `notify_subscription`，事件能不能发由项目订阅决定，一条订阅 × 一个渠道发一次外呼，
  站内信只是顺带落的一份盒子（emit_inbox 在渠道循环之前）。
- 这边**一行订阅都不读**：接收人是调用方在事件现场解出来的具体人，投递方式只有盒子一种。
  「有人回复了我的评论」天生不该是项目级开关——做成订阅项的后果是没勾那条的人被回复时
  一声不响，而回复的人以为对方知道了。MS 的 ASSIGN 站内信是同一个判断的另一例
  （`BugSyncNoticeService.sendHandleUserNotice():68-88` 绕开 message_task 直接发处理人）。

四条口径：

① **接收人必须仍是本项目成员**（与 subscription_hooks 口径 ② 同一个理由）。
   不判的话同一个人会被两套规则对待：移出项目后仍收得到回复提醒，却收不到同一条评论的
   订阅通知。而盒子行里带着对象标题（`objects` 快照），把非成员项目的标题持续推给非成员
   不是「历史消息」，是漏。

② **操作人自己不进盒子**：继承 emit_inbox 的口径 ⑥（D329 实做，比 MS 严）。
   所以「我回复了我自己的评论」天然零行，这里不为它写一条分支。

③ **异常不在这里吞**（吞在 core.inbox_event 那唯一一处，保证「摘掉那层 try/except 变异必红」）。

④ **只写盒子，一条渠道都不碰**：本模块不 import senders、不读 notify_channel。
   要把回复提醒也发到群里，那是「把 REPLY 提升成可订阅事件」的口径变更（要动
   models.INBOX_ONLY_EVENTS 与订阅页词表），不是在这里顺手加一次发送。
"""
from __future__ import annotations

from typing import Any

from sqlalchemy import bindparam, text

from app.core.errors import ApiError
from app.modules.notify import inbox_services
from app.modules.notify.models import INBOX_ONLY_EVENTS

# 成员位：与 subscription_hooks._SQL_MEMBERS 同一条查询形状（expanding IN）。两份 SQL 各写
# 一遍是有意的——那两个模块互不 import（契约 1 的 notify 内部虽然可以自由 import，但把
# 「谁能收到」的判定寄在另一个钩子的私有常量上，等于让改 _resolve 的人顺手改了另一条路）。
_SQL_MEMBERS = text(
    "SELECT user_id FROM project_member "
    "WHERE project_id = :pid AND user_id IN :uids").bindparams(
    bindparam("uids", expanding=True))
_SQL_USER_NAME = text("SELECT name FROM app_user WHERE id = :uid")


async def _member_ids(db, project_id: str, uids: list[str]) -> set[str]:
    if not uids:
        return set()
    rows = (await db.execute(_SQL_MEMBERS, {"pid": project_id, "uids": uids})).all()
    return {str(r[0]) for r in rows}


async def on_inbox_event(db, *, project_id: str, object_type: str, event: str,
                         objects: list[dict[str, Any]], receiver_ids: list[str],
                         operator_id: str | None = None) -> int:
    """盒子事件 → 逐人落一行快照，返回写入条数。接收人不是成员时一条都不写（①）。"""
    if event not in INBOX_ONLY_EVENTS:
        # 拼错事件名的代价必须可见：可订阅事件走这条路会**静默**落盒子（emit_inbox 不校验词表），
        # 而那条事件本该由订阅决定发不发——绕过订阅发通知正是这套流水线要防的事。
        raise ApiError("invalid_event", f"事件 {event} 不属于站内信专用事件", 422,
                       {"event": event, "allowed": list(INBOX_ONLY_EVENTS)})
    if not objects or not receiver_ids:
        return 0
    uniq = list(dict.fromkeys(str(r) for r in receiver_ids if r))
    kept = [u for u in uniq if u in await _member_ids(db, project_id, uniq)]
    if not kept:
        return 0
    operator_name = None
    if operator_id:
        # 查不到的操作人 → None：盒子行不显名字，不拿裸 id 塞进去（与 _handle 同口径）。
        operator_name = (await db.execute(_SQL_USER_NAME, {"uid": operator_id})).scalar() or None
    return await inbox_services.emit_inbox(
        db, project_id=project_id, object_type=object_type, event=event, items=objects,
        receiver_ids=kept, operator_id=operator_id, operator_name=operator_name)
