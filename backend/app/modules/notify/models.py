"""通知渠道模型（§4.6 notify_channel + §11.4.26，1E 计划 T0）。

字段只来自 §4:211 清单（type / config JSON）+ 计划点名的补充：
- last_send JSON：D28 的落点——每次发送结果如实回写（ok/error/latency_ms/checked_at，
  model_cfg probe_result 同形）；自动发送失败不进审计流水（R144「审计记人，流水记机器」）。
- name：§11.4.26 列表页第一列就是「名称」（mock 里「钉钉群A」），§11.4.17 抽屉的
  「通知: ☑钉钉群A」也按名字认渠道——服务面无 name 就没法把行认出来，属
  「服务面必需要的最小补充」（计划 T0 口径），不是顺手抄列。
- config 是 D24 形状的载体：**模型只存 JSON**，敏感键（token/secret/password/api_key/
  webhook url 的 query 段）的「值」由服务层 Fernet 加密后放进去（与 model_cfg.api_key
  同一把 TP_FERNET_KEY，§10-3）；回显解密后逐键打码。模型不做加密——加密是服务面
  语义（打码/解密失败回 `****(无法解密)`），混进模型会把 T2 的自证测试架空。
- type 存大写五元枚举字面（§4:211 原文 WEBHOOK/DINGTALK/WECOM/FEISHU/EMAIL），
  枚外值由服务层 422 拒（取证 ③ 同款「显式拒绝不静默改值」）。
- **没有 project_id / owner_id / project_public**：§4 没列就不加——渠道是平台级配置
  不是项目资产（计划 T0 原话），project_id 例外只点名的 schedule_task 一张表；
  `notify:channel:*` 与 `system:audit:read` 同族走平台权限面。操作人追溯归审计流水，
  所以也不建 created_by/updated_by（蓝图与计划都没点到，谁要加先改计划）。
"""
from __future__ import annotations

from sqlalchemy import JSON, Index, SmallInteger, String, Text, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from app.core.db import Base, ProjectScopedMixin, TimestampMixin, new_id

# §4:211 原文的五类渠道，大写入库（model_cfg.model_type 同族口径）；枚外 422 归服务层。
CHANNEL_TYPES = ("WEBHOOK", "DINGTALK", "WECOM", "FEISHU", "EMAIL")


class NotifyChannel(TimestampMixin, Base):
    """通知渠道（§4.6 + §11.4.26）：config 按 D24 逐键密文，last_send 记最近一次发送。"""

    __tablename__ = "notify_channel"

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    name: Mapped[str] = mapped_column(String(200), nullable=False)  # §11.4.26 列表「名称」列
    type: Mapped[str] = mapped_column(String(16), nullable=False)  # CHANNEL_TYPES 之一
    config: Mapped[dict] = mapped_column(JSON, nullable=False, default=dict)  # D24：敏感键值 Fernet，其余明文
    last_send: Mapped[dict | None] = mapped_column(JSON, nullable=True)  # ok/error/latency_ms/checked_at（D28）


# D320 事件轴。与 MS 对表后**故意不同**（取证 NoticeConstants.java:234-248）：MS 的 BUG_TASK
# 只有 CREATE / UPDATE / DELETE，UPDATE 涵盖任何字段改动；这里只认「状态真的变了」，所以叫
# STATUS_CHANGED 而不是 UPDATE——窄语义挂宽名字，存下来的订阅行就在说谎（用户以为改标题也发）。
# 枚外值只可能来自直接写库或未来的漏网写入方 ⇒ 读侧原样透出、不做静默改值。
#
# D321 加的两个值，取证过程推翻了我自己先前的一条记录（原话「ASSIGN/COMMENT/REPLY 三条能做
# 没做」——只对了一半）：MS 的**可订阅面**只有 CREATE / UPDATE / DELETE / COMMENT 四个
# （`message_task.json` BUG_TASK 段逐字只有这四个 event）。ASSIGN 与 REPLY 在 MS 里
# **不是订阅事件**：`BugSyncNoticeService.sendHandleUserNotice():68-88` 直接
# `inSiteNoticeSender.sendAnnouncement(receivers = 处理人一人)`，绕开 message_task；REPLY 走
# `AbstractNoticeSender.getRealUserIds():191-197` 的 relatedUsers 支路，只发给被回复者本人。
# 所以本轮照 MS 落的是 COMMENT；ASSIGN 是我们**主动比 MS 宽**一档（理由见下面 ASSIGN 那行）；
# REPLY 见 `defect_comment_add` 的发射点注释，不是漏做。
SUBSCRIPTION_EVENTS = ("CREATE", "STATUS_CHANGED", "DELETED", "COMMENT", "ASSIGN")

# 对象类型轴（D322 开轴）：加一类的真实工作量在钩子查询 / 正文词表 / 跳转路由三处，
# 不在表结构——所以这里加一个值必须同时改 subscription_hooks 的分叉与 template 的词表，
# 漏任一处就是「第二类订阅建得出来但永不送达 / 送达了正文是缺陷文案」。
# FUNCTIONAL_CASE 订阅五个事件的全部五个（MS 的 FUNCTIONAL_CASE_TASK 有八个槽，逐槽对表见
# docs/2026-11-24-metersphere-parity-gap.md 的 D322 一节：REVIEW_* / EXECUTE_* 裁掉的
# 理由是「那两个结论不在用例行上」，不是发射点做不出来）。
#
# D323 开第三类 TEST_PLAN，但它**只订阅三个事件**（CREATE / ASSIGN / DELETED），这是本仓
# 第一次出现「某类对象的事件是全局词表的真子集」——事件轴自此不再是全局元组的同构复制：
# - 没有 STATUS_CHANGED：计划状态是**每请求现算的**（plan_status 由归档位 + 各关联项执行结果
#   当场算出，plan_record 表上没有 status 列，见 testplan/models.py:48-90）。存下来的订阅行
#   若写着「状态变化」，它对应的既不是某个列的改变、也不是某个时刻——一次执行的回写就能让
#   「已完成」退回「进行中」，那已不是「计划推进了」而是噪音。没有落库的状态列就没有状态事件。
# - 没有 COMMENT：本仓没有计划评论这张表，一条永不触发的订阅比没有更糟（D320 REPLY 同尺）。
# - DELETED 的语义是**物理删**（plan_delete 无回收站，见 services._purge_plan），正文因此
#   渲染成「已删除」而不是「移入回收站」——照抄前两类的词会把「不可逆」说成「还能找回」。
# 正因为子集是常态而非例外，校验必须按对象判（subscription_services._check_enum）：拿全局
# 元组判会接受 TEST_PLAN + COMMENT 这种**建得出来却永不触发**的行——订了却收不到，
# 是这套订阅面最坏的一种失效（用户以为自己订上了）。
# object_type 列是 String(24)，"TEST_PLAN" 放得下 ⇒ 开这一类**不需要迁移**。
SUBSCRIPTION_OBJECT_TYPES = ("DEFECT", "FUNCTIONAL_CASE", "TEST_PLAN")

# 每类对象**真正发得出来**的事件（D323）。这是校验侧的真值，与 template.EVENT_LABEL
# （展示侧）、前端 EVENTS（选项侧）三份必须逐对象相等——由 test_d322_object_axis.py 做
# 三方相等断言。为什么要把「子集」单独写一份而让校验去读 EVENT_LABEL 的键：展示词表哪天
# 补一个「好看的词」就会顺带放开一个发不出事件的订阅（词汇表兼职做权限门是错位），
# 所以「能订什么」与「叫什么名」分成两份，各自明确。
# 值必须全部来自 SUBSCRIPTION_EVENTS（漏一个拼错的值 = 键与库里的行永远对不上）。
SUBSCRIPTION_EVENTS_BY_OBJECT: dict[str, tuple[str, ...]] = {
    "DEFECT": SUBSCRIPTION_EVENTS,
    "FUNCTIONAL_CASE": SUBSCRIPTION_EVENTS,
    # 理由见 SUBSCRIPTION_OBJECT_TYPES 上方：计划没有落库的状态列，也没有评论表。
    "TEST_PLAN": ("CREATE", "ASSIGN", "DELETED"),
}

# 接收人占位符。MS 的 RelatedUser 是 CREATE_USER / OPERATOR / HANDLE_USER / FOLLOW_PEOPLE
# （取证 NoticeConstants.java:197-206），本仓**前三个同义、第四个照抄、第二个改名**：
# `HANDLE_USER` → `PROCESSOR`（D329 / 审计 §4-① B7）。改名理由与「为什么 v2.10 的
# EXECUTOR/MAINTAINER 不补进来」记在台账 §119.1；⚠ 改的是**我们自己的词**，MS 那边仍是
# HANDLE_USER，将来对表迁移时要记得这一格是有意分歧而不是漏抄。除此之外的 token 按
# 「项目内用户 id」解（保存时校验成员位，非成员 422）。
# 数据侧由迁移 0073 逐行改写旧值——`_resolve` 对认不出的 token 走「当用户 id」那条支路，
# 只改代码不改数据会让每行旧订阅多出一个不存在的人，然后被成员过滤静默丢掉。
RECEIVER_PLACEHOLDERS = ("CREATE_USER", "OPERATOR", "PROCESSOR", "FOLLOW_PEOPLE")


class NotifySubscription(ProjectScopedMixin, TimestampMixin, Base):
    """项目级消息设置（D320，对表 MS message_task）：某事件发生时，发给谁、走哪些渠道。

    - **没有 created_by / 收件地址列**：操作人追溯归审计流水（notify_channel 同口径，
      「一列不多」：界面与响应都不读创建人就不建）；地址是**解出来的不是存下来的**——
      receivers 只放占位符与项目内用户 id，EMAIL 的收件人由接收人身份 + 渠道自带
      config["to_addr"] 决定。payload 或行里能塞地址＝把平台变成开放中继（D319 同类）。
    - channel_ids / receivers 走 JSON 列表（schedule_task.notify_channel_ids 同型）：
      MS 那边是 (message_task, robot, event) 三表连接 + 标量 project_robot_id，一条订阅
      只能挂一个机器人；本仓没有「按渠道反查订阅」的读者（渠道删除只清 last_send），
      两张关联表在出现读者之前是纯负担，故照 schedule_task 的口径存 JSON。
    - enabled 默认 **1**：MS 是 `enable BIT DEFAULT 0`，但 MS 的行是**项目创建时系统自动建**
      的（默认关，用户去开）；本仓的行是用户逐条手动建的——建一条不生效的订阅是假门，
      界面 Switch 默认亮、存下来却是关，两头骗。此处偏离 MS 是有意的。
    """

    __tablename__ = "notify_subscription"
    # 一个项目里一类对象的一个事件只有一条订阅（MS 的 message_task 没这个键，同事件能插多行，
    # 后果是同一次状态变化按行各发一遍）。发射点按行遍历，所以重复行＝重复外呼：拦在写入侧，
    # 不在发射时按 (event, user) 去重兜底——那会让第二条订阅静默失效，比报错更难查。
    __table_args__ = (UniqueConstraint("project_id", "object_type", "event", name="uq_notify_subscription_event"),)

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    object_type: Mapped[str] = mapped_column(String(24), nullable=False)  # SUBSCRIPTION_OBJECT_TYPES 之一
    event: Mapped[str] = mapped_column(String(32), nullable=False)  # SUBSCRIPTION_EVENTS 之一
    channel_ids: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    # 占位符（RECEIVER_PLACEHOLDERS 四个词）与项目内用户 id 混存，顺序即保存顺序。
    receivers: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    enabled: Mapped[int] = mapped_column(SmallInteger, nullable=False, default=1)


class NotifySubscriptionTemplate(TimestampMixin, Base):
    """项目级自定义消息模板（0132，对齐 MS MxNoticeTemplate.vue）。

    (project_id, object_type, event) 唯一：一条订阅对应的事件至多一份自定义正文。
    无行 = 用 template.render_object_event 的内置文案（发送/预览/hooks 三处同一判断）。
    正文只允许 template.CUSTOM_VARIABLES 里的占位符；渲染走纯字符串替换，未知占位符
    原样保留（不抛、不编值）——与内置模板「缺什么不显什么」同一口径。
    """

    __tablename__ = "notify_subscription_template"
    __table_args__ = (
        UniqueConstraint("project_id", "object_type", "event",
                         name="uq_notify_sub_tpl_event"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    object_type: Mapped[str] = mapped_column(String(24), nullable=False)
    event: Mapped[str] = mapped_column(String(32), nullable=False)
    title: Mapped[str | None] = mapped_column(String(200), nullable=True)
    content: Mapped[str] = mapped_column(Text, nullable=False)
    updated_by: Mapped[str | None] = mapped_column(String(36), nullable=True)


INBOX_STATUS = ("UNREAD", "READ")

# 只进盒子、不进订阅面的事件（D331）。放这里而不是塞进 SUBSCRIPTION_EVENTS：那个元组同时是
# 「订阅页能建什么」的校验真值（subscription_services._check_enum 拿它 422），把 REPLY 加进去
# 等于在订阅页开一个**建了也永不触发**的选项——D323 判「订了却收不到」是这套订阅面最坏的失效。
#
# 与 MS 对表**推翻了我自己先前记在代码里的两处取证**（原话：MS 的 REPLY 走
# `AbstractNoticeSender.getRealUserIds():191-197` 的 relatedUsers 支路只发被回复者本人）。
# v2.10 实测（台账 §129.1）：那条支路挂在 `case RelatedUser.MAINTAINER` 下、只在
# event == COMMENT 时进入，读的是 `paramMap.get("userIds")`；而那个键全仓**没有任何写入方**
# （`grep -rn 'put("userIds"'` 零命中），`MessageDetail.userIds` 唯一写入方是
# `NoticeService.getMessageDetail():144-164`（灌的是 message_task 里**订阅**的接收人）⇒ 支路恒空。
# 更根本的是 v2.10 的评论根本没有父子关系（`IssueComment.java:9-23` 无 parent_id，
# `IssueCommentService.saveComment():36-46` 一层存）⇒ **v2.10 里没有「被回复者」这个人**，
# `NoticeConstants.Event` 也没有 REPLY（`:42-64`）。真正做了 REPLY 的是 v3：`replyUser` 由
# **前端请求参数**给出（`BugCommentService.java:166-177`、`:253-267`），接收人只有被回复者
# 一人（`BugCommentNoticeService.setNotifier():116-136`），v3 也照样在发送前过一遍项目成员
# （`AbstractNoticeSender.java:200-204`）——这坐实了 inbox_hooks 的口径 ① 不是我自己加的规矩。
#
# 所以 REPLY 不是「照 MS 复刻」，是本仓有 reply_user_id 这张父子表 + D329 有盒子之后的自有功能；
# 「不进订阅词表」这一半结论仍然成立，但理由换成了上面那段（订不出来的选项），不再是 MS 权威。
#
# S-7 加第二个值 RUN_FINISHED（计划执行落终态 → 给关注人与执行人一条站内信）。它同 REPLY 的
# 道理：**不该是项目级订阅项**。计划的「执行完通知」是**逐计划**配的
# （`plan_record.notify_event`，testplan/models.py），而 `notify_subscription` 的唯一键是
# `(project_id, object_type, event)`（上面 :124）——项目级一条行装不下「A 计划发、B 计划不发」。
# 把它做成订阅项的后果：订了的人在**每个**计划执行完都被打扰，没订的人在**自己刚点的那次**
# 执行失败后一声不响。所以发射点自己解收件人（关注人 + 触发人），走 `inbox_hooks` 那条
# 「一行订阅都不读」的路；`SUBSCRIPTION_EVENTS_BY_OBJECT["TEST_PLAN"]` 因此**不加**这个值。
#
# 加值时必须同时改的四处（漏任一处 = 消息中心念出 RUN_FINISHED 生码而没人报错）：
# template.INBOX_ONLY_EVENT_LABEL / web/src/api/notifyInbox.ts 的同名手抄 + `InboxEvent` 别名 /
# 两份展示词测试。前三处由 backend/tests/test_d331_reply_inbox.py 第 8 组比对，第四处各自自钉。
INBOX_ONLY_EVENTS = ("REPLY", "RUN_FINISHED")

# 盒子侧读得到的全部事件（展示词表与前端类型别名的对表真值；订阅校验**不读**这一条）。
INBOX_EVENTS = SUBSCRIPTION_EVENTS + INBOX_ONLY_EVENTS



class NotifyInbox(TimestampMixin, Base):
    """站内信收件箱（D329，审计 A1）：一次事件 × 一个接收人 = 一行快照。

    - **不用 ProjectScopedMixin**：`project_id` 在这张表上是「消息属于哪个项目」的**显示与过滤**
      字段，不是权限边界——收件箱的归属人是 receiver_id，一个人能看到自己所有项目的消息，
      这正是它存在的意义（我不打开那个项目也该知道别人评论了我订过的缺陷）。用 mixin 会让人
      以为 `ensure_project_access` 是它的门（那样非项目成员的历史消息会突然读不到）。
      所以 project_id 手写 + index，语义与 mixin 同列名但**不参与鉴权**。
    - **没有 event_id / 幂等键**：`core.object_event` 的钩子契约只给
      (project_id, object_type, event, objects, operator_id)（`core/service.py:254`），一次调用
      没有可复用的身份。硬造一个每次新 uuid 的唯一键＝一道永不触发的装饰；
      (receiver, object, event) 这类替代键更糟——同一件事真能发生两次（我在同一条缺陷下评论
      两次），键会吃掉第二条合法通知。重复的责任在发射点（ASSIGN 比对新旧值才发就是干这个的）。
    - **没有 type 分组列**：MS 有 `type ∈ {MENTIONED_ME, SYSTEM_NOTICE}`，但它区分的是
      「订阅里手点的具名用户」与「占位符解出的人」（AbstractNoticeSender.java:219-221 给具名 id
      打 MENTIONED_ME）。本仓没有 @某人 语义，这一列恒等于 SYSTEM_NOTICE——没人读的常量。
    - **没有 read_at**：MS 的 status 只有 READ/UNREAD 两个字面值、没有已读时刻
      （Notification.java:8-33）。将来要「上次读到哪」再加，别现在就存一个没人写的列。
    - **objects 是快照不是引用**：见 0072 迁移。DELETED 事件发出时对象行已经没了，
      引用式（外键 + 现查）等于「删除时通知关注人」这条永远不触发。所以也**不建外键、
      对象删除不级联清行**（MS 的删除路径同样不清，前端只对 operation 含 DELETE 的行禁用深链）。
    """

    __tablename__ = "notify_inbox"
    __table_args__ = (
        # 收件箱只有两种读法，都从 receiver 起手：「我的按时间翻页」「我的未读几条」。
        Index("ix_notify_inbox_receiver_created", "receiver_id", "created_at"),
        Index("ix_notify_inbox_receiver_status", "receiver_id", "status"),
    )

    id: Mapped[str] = mapped_column(String(36), primary_key=True, default=new_id)
    receiver_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    project_id: Mapped[str] = mapped_column(String(36), nullable=False, index=True)
    object_type: Mapped[str] = mapped_column(String(24), nullable=False)  # SUBSCRIPTION_OBJECT_TYPES 之一
    event: Mapped[str] = mapped_column(String(32), nullable=False)  # SUBSCRIPTION_EVENTS 之一
    # 操作人姓名一起存：IAM 的显示名可以改，而「谁当时做了这件事」是那条通知的一部分。
    # id 也留着，供深链到用户主页与后续按人聚合（只存名字会让聚合做不到）。
    operator_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    operator_name: Mapped[str | None] = mapped_column(String(200), nullable=True)
    # [{id, name}]：只够渲染与深链。整段正文在**读的时候**由 object_type+event+name 现拼，
    # 存 Markdown 等于把文案冻在写入时刻（改一次措辞，历史消息还在念旧句子）。
    objects: Mapped[list] = mapped_column(JSON, nullable=False, default=list)
    status: Mapped[str] = mapped_column(String(8), nullable=False, default="UNREAD")  # INBOX_STATUS
