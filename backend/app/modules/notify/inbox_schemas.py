"""D329 站内信收件箱 schema（审计 A1）。

三条口径：
① **收件人不在请求体里**。六条端点全部从 `ctx.user_id` 起手的会话（personal_* 同口径），
   没有任何 `receiver_id` 字段——能读别人的收件箱＝把 IAM 里的姓名与项目名外泄给同租户的
   任意登录人。MS 那边也是服务端强制 `receiver = session user`
   （NotificationService.java:61-67、:79-84），不是可选过滤条件。
② `status` 过滤用 str 不是 bool：库里存的是字面 "UNREAD"/"READ"（models.INBOX_STATUS），
   None = 全部（订阅 enabled 用 bool 是因为界面只有 Switch 两态，这里有三态：未读/已读/全部）。
③ `project_id` 是可选过滤，不是权限边界：收件箱是「我的」，跨项目本来就读得到；
   选项目只是消息中心页的项目筛选。真正的边界在 receiver（见 ①）。
"""
from __future__ import annotations

from pydantic import BaseModel, Field


class InboxListIn(BaseModel):
    status: str | None = None
    project_id: str | None = None
    # 事件过滤（7.3）：词表 = SUBSCRIPTION_EVENTS + INBOX_ONLY_EVENTS（REPLY 只进盒子不进
    # 订阅面，但盒子里确实有它的行，过滤词表不带上它就永远筛不出回复通知）。枚外值 422，
    # 与 status 同口径（显式拒绝不静默改值）。
    event: str | None = None
    # 快捷搜索：**对象名 + 操作人**两处（消息正文是读时现拼的，库里只存对象快照与事件码，
    # 所以搜的是「谁的通知、关于哪个对象」——这正是用户找一条历史消息时记得的两件事）。
    # 全空白 = 不过滤。
    keyword: str | None = Field(default=None, max_length=200)
    page: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)


class InboxObjectOut(BaseModel):
    """一条通知涉及的对象（快照，不是引用）：id 供深链，name 供列表显示。"""

    id: str
    name: str


class InboxOut(BaseModel):
    id: str
    project_id: str
    object_type: str
    event: str
    objects: list[InboxObjectOut] = Field(default_factory=list)
    operator_id: str | None = None
    operator_name: str | None = None
    status: str
    created_at: str | None = None


class InboxListOut(BaseModel):
    items: list[InboxOut] = Field(default_factory=list)
    # total 是「当前过滤条件下的条数」，前端据此算页数；未读总数另有 count 端点，
    # 不在列表里顺带返回——铃铛每 30s 轮询一次，不该拖着一次列表查询走。
    total: int = 0
    page: int = 1
    size: int = 20


class InboxCountIn(BaseModel):
    project_id: str | None = None


class InboxCountOut(BaseModel):
    # 未读总数**不带时间窗**：MS 的 count 只算最近 3600 秒、列表只列最近 90 天
    # （BaseNotificationMapper.xml:13、:43），两处窗口还不一致——一条积压的未读在铃铛上
    # 看不见、点进列表却在。那是同一条事实被两个查询各说一遍的结果，不跟。
    unread: int = 0


class InboxReadIn(BaseModel):
    notification_id: str


class InboxCountChangedOut(BaseModel):
    count: int = 0


class InboxReadAllIn(BaseModel):
    project_id: str | None = None


class InboxDeleteIn(BaseModel):
    notification_id: str
