"""企业邮件报告 schemas（G30，2026-12-17 设计 §2.1：以 stub 形态落地，真实 SMTP 可一键关闭）。

配套 `report_email_services.py`。GET 端点（preview）的 payload 只放标量字段——
core/service.py 的 GET 投影只把标量查询参数映射进 query，list/dict 不进（同
report_def_schemas 的口径）；test-send / 定时发送都带 channel_ids（list），一律走 POST。
"""
from __future__ import annotations

from pydantic import BaseModel, Field


class ReportEmailPreviewIn(BaseModel):
    """预览邮件正文：按已存定义取数并渲染成 Markdown，**不发任何东西**。

    definition_id 从路径取（POST 由 core 注入、GET 由查询参数注入），body 里不必重复。
    """

    project_id: str
    definition_id: str


class ReportEmailPreviewOut(BaseModel):
    project_id: str
    definition_id: str
    # 渲染好的 Markdown 正文（调用方不能注入正文，只能看服务端按定义算出来的那份）。
    markdown: str = ""
    days: int | None = None
    scanned: int = 0
    caliber_version: str = ""
    # 降级说明（缺内容位/未出数）：ok 恒真的诚实口径靠这句，同 ReportDataOut.note。
    note: str = ""


class ReportEmailTestSendIn(BaseModel):
    """测试发送：按指定渠道真发一次带「测试」横幅的正文（stub 开启时不真发，如实回执）。

    只发**显式点名**的渠道：定时任务才有 notify_channel_ids，测试发送没有「绑定」概念，
    点名才发，避免把正文误发到与本报表无关的渠道。为空时给一条如实回执（未点名渠道）。
    """

    project_id: str
    definition_id: str
    channel_ids: list[str] = Field(default_factory=list, max_length=20)


class ChannelSendResult(BaseModel):
    """单渠道回执（与 notify.subscription_schemas.ChannelSendResult 同形，不跨模块复用：
    契约 1 领域模块零横向 import，analysis 不 import notify 的 schema，各写各的）。"""

    channel_id: str
    name: str = ""
    type: str = ""
    # sent = 「这次真的走了发送动作」；stub 模式下 sent 恒为 False（没发，不许谎称发了）。
    sent: bool = False
    ok: bool = False
    latency_ms: int = 0
    error: str | None = None
    raw: str | None = None


class ReportEmailTestSendOut(BaseModel):
    project_id: str
    definition_id: str
    stub: bool = True
    results: list[ChannelSendResult] = []


class ReportEmailSendIn(BaseModel):
    """定时到点发送的入参（http=None，只给 schedule 经 REGISTRY 派发）。

    channel_ids 由 schedule 从 ScheduleTask.notify_channel_ids 传进来；报表定义自带
    project_id 与轴配置，发送时按定义现算现发。
    """

    project_id: str
    definition_id: str
    channel_ids: list[str] = Field(default_factory=list, max_length=20)


class ReportEmailSendOut(BaseModel):
    """定时发送回执：definition 算出来了就说算出来了，渠道发没发如实逐条报。

    stub=True 时 results 里每条 sent=False + error=「stub 模式未真实发送」——
    「发送成功」四个字必须有真凭据，stub 下不许出现。
    """

    ok: bool = True
    project_id: str
    definition_id: str
    definition_name: str = ""
    days: int | None = None
    scanned: int = 0
    caliber_version: str = ""
    stub: bool = True
    # 逐渠道回执；未绑定渠道时为空列表，回执用 reason 说明「未绑定通知渠道」。
    results: list[ChannelSendResult] = []
    # 未绑定渠道 / 定义不可算等整体性说明；逐渠道失败归 results，不进这里。
    reason: str = ""
    error: str | None = None
    fired_at: str = ""


# ── D693（缺口 A7）：按报告配置收件人/抄送 ──────────────────────────────────
# 存储：kv_setting（key=report_email_recipients:<definition_id>），与 defect 平台配置
# 同款口径——不建表、不迁移。发送时 to_addrs 覆盖渠道 config 的 to_addr（D320 已支持）。

_EMAIL_MAX = 50  # 单份报表收件人/抄送上限：防误粘整份通讯录把 SMTP 打爆（设计依据见 services）


class ReportEmailRecipientsGetIn(BaseModel):
    """GET 收件人配置：只 project_id+definition_id（core 的 GET 投影只把标量查询参数
    映射进 query，recipients/cc 是 list 不进——与 report_def_schemas 的口径同）。"""

    project_id: str
    definition_id: str


class ReportEmailRecipientsIn(BaseModel):
    """配置某报表定义的收件人/抄送。空列表 = 清除（回落渠道 config 的 to_addr）。"""

    project_id: str
    definition_id: str
    recipients: list[str] = Field(default_factory=list, max_length=_EMAIL_MAX)
    cc: list[str] = Field(default_factory=list, max_length=_EMAIL_MAX)


class ReportEmailRecipientsOut(BaseModel):
    """某报表定义当前配置的收件人/抄送（未配置 = 空列表，发送回落渠道 to_addr）。"""

    project_id: str
    definition_id: str
    recipients: list[str] = []
    cc: list[str] = []
