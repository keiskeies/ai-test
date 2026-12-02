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
