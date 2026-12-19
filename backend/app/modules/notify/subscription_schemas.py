"""D320 项目级通知订阅 schema（消息设置）。

三条口径写在这里而不是散在界面里：
① enabled 在 API 边是 **bool**，不是 schedule_task 那样的 int(0/1)：本页的唯一写入口是
   一枚 Switch（两态），int 边缘会欢迎 `enabled: 7` 这种值进来；pydantic 对 bool 直接拒 7。
   列仍是 SmallInteger 0/1（与 MS 的 BIT、schedule_task.enabled 同型），只是不外露成数字。
② 请求体**没有任何地址字段**。接收人只有两种形状：占位符（models.RECEIVER_PLACEHOLDERS）
   或项目内用户 id。EMAIL 的收件地址来自 IAM 与渠道自己的 config["to_addr"]——payload 能塞
   地址就是把平台变成开放中继（D319 的凭据外送是同一类错误）。所以这里连字段名都不给。
③ object_type/event 是 str 不是 Literal：合法集在 models 一处定义，枚外 422 归服务体
   （notify_channel 的 type 同款口径，防「两处枚举漂移」）。
"""
from __future__ import annotations

from pydantic import BaseModel, Field


class SubscriptionCreateIn(BaseModel):
    project_id: str
    object_type: str = "DEFECT"
    event: str
    channel_ids: list[str] = Field(default_factory=list)
    receivers: list[str] = Field(default_factory=list)


class SubscriptionListIn(BaseModel):
    project_id: str


class SubscriptionGetIn(BaseModel):
    project_id: str
    subscription_id: str


class SubscriptionUpdateIn(BaseModel):
    """PATCH 语义：None = 不改（defect_update 同口径）。"""

    project_id: str
    subscription_id: str
    channel_ids: list[str] | None = None
    receivers: list[str] | None = None
    enabled: bool | None = None


class SubscriptionOut(BaseModel):
    id: str
    project_id: str
    object_type: str
    event: str
    channel_ids: list[str] = Field(default_factory=list)
    receivers: list[str] = Field(default_factory=list)
    enabled: bool
    created_at: str | None = None
    updated_at: str | None = None


class SubscriptionListOut(BaseModel):
    # 订阅数量天然是「事件数 × 对象类数」这个小数目（当前五条事件），没有分页面：
    # 订阅列表页要一次看全才知道「哪个事件还没订」，翻页反而把已订阅的事件藏起来。
    items: list[SubscriptionOut] = Field(default_factory=list)


class SubscriptionPreviewIn(BaseModel):
    """模板预览的入参：只描「要预览哪一格」，正文由 template 的既有词表现拼。

    样例对象行是**服务端造的**（见 subscription_services._sample_items）：请求体递不进
    任何正文内容，也就递不进钓鱼文案——预览接口能渲染任意调用方给的文本的话，它就成
    了往渠道截图里塞任意话的口子，而截图会被人当真。

    project_id 是必需的：订阅位从项目成员位解出（ctx.perms），不带就永远过不了体内的
    ctx.require；同时它触发 R157 口径——带 project_id 的 payload 必须过 ensure_project_access。
    """

    project_id: str
    object_type: str = "DEFECT"
    event: str


class SubscriptionPreviewOut(BaseModel):
    markdown: str
    # 明说这是示例：预览正文里的编号/标题/人名全是编的演示数据，不是库里的真对象。
    sample: bool = True
    # 0132：本次渲染是否用了项目自定义模板（true = 来自 notify_subscription_template）。
    custom: bool = False


class SubscriptionTemplateListIn(BaseModel):
    project_id: str


class SubscriptionTemplateOut(BaseModel):
    id: str
    project_id: str
    object_type: str
    event: str
    title: str | None = None
    content: str
    updated_at: str | None = None


class SubscriptionTemplateListOut(BaseModel):
    items: list[SubscriptionTemplateOut] = Field(default_factory=list)
    variables: list[dict[str, str]] = Field(default_factory=list)


class SubscriptionTemplateUpsertIn(BaseModel):
    project_id: str
    object_type: str = "DEFECT"
    event: str
    title: str | None = Field(default=None, max_length=200)
    content: str = Field(min_length=1, max_length=5000)


class SubscriptionTemplateDeleteIn(BaseModel):
    project_id: str
    template_id: str


class SubscriptionTestSendIn(BaseModel):
    project_id: str
    subscription_id: str


class ChannelSendResult(BaseModel):
    """逐渠道回执（与 ChannelTestOut 同族但多一列渠道身份：一次测多个渠道要认得谁是谁）。"""

    channel_id: str
    name: str | None = None
    type: str | None = None
    sent: bool  # False = 没打出去（渠道不存在 / EMAIL 无地址），此时 ok/error 不表发送结果
    ok: bool = False
    latency_ms: int = 0
    error: str | None = None
    raw: str | None = None


class SubscriptionTestSendOut(BaseModel):
    results: list[ChannelSendResult] = Field(default_factory=list)
    # 与正文同源的「通知给」解集 + 跳过点名（不是成员/查不到），口径同 hooks._resolve。
    receivers: list[str] = Field(default_factory=list)
    skipped_not_member: list[str] = Field(default_factory=list)
    skipped_no_email: list[str] = Field(default_factory=list)
