"""企业报表 schemas（0129/0131，对位 MS report-stat enterprisereport）。

三条形状纪律（与 MS `ProjectReportEditDialog.vue` / `ProjectReportList.vue` 对照）：
- 主题名称上限 30 字符：MS 表单规则 `{max: 30}`（ProjectReportEditDialog.vue:647），服务端
  同尺校验——校验只在前端等于没有校验。
- 收件人/抄送是**邮箱数组**（本地既有 `_clean_emails` 校验形状，坏值 422）；允许空（存草稿），
  发送时缺收件人 422（MS saveEmail 对空收件人直接 return，这里显式拒绝并说清原因）。
- 报表内容 steps 只有两种类型（`txt` 文本段 / `report` 引用一份已保存的项目统计数据报表），
  与 MS `EnterpriseReportContentStep` 的 type 词表一致；`report` 段必须带 `report_record_id`
  （引用 0129 新增的 `statistics_report` 行），服务端发送/预览时按引用现读现渲染，
  不在 steps 里另存一份会腐化的数据副本（MS 存 reportRecordData 快照，但我们的历史报表
  自身已存展示数据，真实源是那张表）。
"""
from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, Field

# MS EnterpriseReportStatus 三个状态（dto/request/emun/EnterpriseReportStatus.java）。
REPORT_STATUSES: tuple[str, ...] = ("NEW", "SENDED", "SEND_FAILED")
# MS ScheduleStatus 在列表里的三种展示：启用 / 停用 / 未设置（ProjectReportList.vue scheduleFilters）。
SCHEDULE_STATUSES: tuple[str, ...] = ("OPEN", "SHUT", "NOTSET")
# 收件人/抄送上限：与本地 report_email 的 _EMAIL_MAX=50 同值（防整份通讯录把 SMTP 打爆）。
EMAIL_MAX = 50


class EnterpriseReportStep(BaseModel):
    name: str = Field(default="", max_length=200)
    type: Literal["txt", "report"] = "txt"
    # type=txt：文本内容（Markdown/纯文本按原样渲染）。
    preview_context: str = Field(default="", max_length=20000)
    # type=report：引用 project 统计历史报表（statistics_report.id）。
    report_record_id: str | None = Field(default=None, max_length=36)


class EnterpriseReportIn(BaseModel):
    project_id: str
    # MS ProjectReportEditDialog.vue:647 rules.name max 30。
    name: str = Field(min_length=1, max_length=30)
    addressee: list[str] = Field(default_factory=list, max_length=EMAIL_MAX)
    duplicated: list[str] = Field(default_factory=list, max_length=EMAIL_MAX)
    report_content: list[EnterpriseReportStep] = Field(default_factory=list, max_length=50)
    # "NEW" = 存草稿；"send" = 保存并发送（MS saveTemplate('NEW'|'send') 同词）。
    status: Literal["NEW", "send"] = "NEW"


class EnterpriseReportCreateIn(EnterpriseReportIn):
    pass


class EnterpriseReportUpdateIn(EnterpriseReportIn):
    report_id: str


class EnterpriseReportListIn(BaseModel):
    project_id: str
    name: str | None = None
    schedule_status: Literal["OPEN", "SHUT", "NOTSET"] | None = None
    current: int = Field(default=1, ge=1)
    size: int = Field(default=20, ge=1, le=200)


class EnterpriseReportItem(BaseModel):
    id: str
    project_id: str
    name: str
    status: str
    addressee: list[str] = []
    duplicated: list[str] = []
    report_content: list[dict] = []
    last_send_time: str | None = None
    created_by: str | None = None
    created_by_name: str | None = None
    created_at: str | None = None
    updated_at: str | None = None
    is_mine: bool = False
    schedule_status: str = "NOTSET"
    schedule_id: str | None = None
    schedule_is_open: bool = False
    schedule_cron: str | None = None
    schedule_execute_time: str | None = None
    schedule_last_run: dict | None = None


class EnterpriseReportListOut(BaseModel):
    items: list[EnterpriseReportItem] = []
    total: int = 0
    current: int = 1
    size: int = 20


class EnterpriseReportGetIn(BaseModel):
    project_id: str
    report_id: str


class EnterpriseReportDeleteIn(BaseModel):
    project_id: str
    report_id: str | None = None
    ids: list[str] = Field(default_factory=list, max_length=200)


class EnterpriseReportActionOut(BaseModel):
    """保存/发送的统一回执：report 是落库后的行；发送腿如实报 sent/stub/errors。"""

    report: EnterpriseReportItem
    sent: bool = False
    stub: bool = False
    error: str | None = None
    errors: list[str] = []


class EnterpriseReportSendRecordItem(BaseModel):
    id: str
    report_id: str
    addressee: list[str] = []
    duplicated: list[str] = []
    report_content: list[dict] = []
    created_by: str | None = None
    created_by_name: str | None = None
    created_at: str | None = None


class EnterpriseReportSendRecordsOut(BaseModel):
    report_id: str
    items: list[EnterpriseReportSendRecordItem] = []


class EnterpriseReportPreviewIn(BaseModel):
    """预览不落库：可直接预览尚未保存的草稿内容（对应 MS 编辑弹窗的「预览」）。"""

    project_id: str
    name: str = ""
    report_content: list[EnterpriseReportStep] = Field(default_factory=list)


class EnterpriseReportPreviewOut(BaseModel):
    project_id: str
    subject: str = ""
    markdown: str = ""
    # 渲染过程中的诚实说明（引用的历史报表已删除 / 无数据段等）。
    notes: list[str] = []


class EnterpriseReportTestSendIn(BaseModel):
    """测试发送：空 to = 用报表收件人；只发 EMAIL 渠道（MS 企业报表是外部邮件）。"""

    project_id: str
    report_id: str
    to: list[str] = Field(default_factory=list, max_length=EMAIL_MAX)


class EnterpriseReportTestSendOut(BaseModel):
    project_id: str
    report_id: str
    stub: bool = True
    subject: str = ""
    recipients: list[str] = []
    sent: bool = False
    ok: bool = False
    errors: list[str] = []


class EnterpriseReportUserGroup(BaseModel):
    group_name: str
    emails: list[str] = []
    members: list[dict] = []


class EnterpriseReportGroupsOut(BaseModel):
    project_id: str
    # 本地「用户组」= 组织级 org_user_group（按项目所属组织取）——本仓没有项目级用户组模型
    # （审计 §4），不编一个项目组假数据，用真实存在的组织组并如实命名。
    groups: list[EnterpriseReportUserGroup] = []
    note: str = ""


class EnterpriseReportScheduleIn(BaseModel):
    project_id: str
    report_id: str
    cron: str = Field(min_length=1, max_length=64)
    enabled: int = Field(default=1, ge=0, le=1)
    channel_ids: list[str] = Field(default_factory=list, max_length=20)


class EnterpriseReportScheduleGetIn(BaseModel):
    project_id: str
    report_id: str


class EnterpriseReportScheduleOut(BaseModel):
    project_id: str
    report_id: str
    status: str = "NOTSET"
    schedule_id: str | None = None
    cron: str | None = None
    enabled: bool = False
    channel_ids: list[str] = []
    # 下一次触发时刻（ISO；算不出/无调度 = None——不编一个未来时间）。
    execute_time: str | None = None
    last_run: dict | None = None
