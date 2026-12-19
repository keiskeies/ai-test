// D320 项目级通知订阅（消息设置）前端镜像；D322 打开对象轴（缺陷 + 功能用例）。
//
// 三条与后端同源的口径，写在文件头防「界面先松口」：
// ① 事件轴**按对象给**（D323 起不再是「每类五个」）：缺陷与用例五个（新建 / 状态真变 /
//    进回收站 / 新增评论 / 换承办人），测试计划三个（没有状态变化、没有评论）。改标题、
//    改优先级不发——一次 PATCH 能同时动五个字段，照抄「任何更新都发」会让人把订阅关掉。
// ② 接收人只有两种形状：占位符（按事件上下文解）或项目内用户 id。界面不提供填邮箱的
//    地方，请求体里也不许出现地址——EMAIL 渠道自带 to_addr，payload 能塞地址就是把
//    平台变成开放中继（D319 那条凭据外送是同一类错误）。
// ③ 展示词按对象分叉（D322）：「新建缺陷」描述不了一次用例，而「新建」+ 对象名拼串会造出
//    「新建功能用例」这种没人写的句子。所以 EVENTS / PLACEHOLDERS 都是**每类对象一份**，
//    不是加一个前缀参数。这份手抄有三份对表（后端 template.EVENT_LABEL / 这里的 EVENTS /
//    后端 SUBSCRIPTION_EVENTS 集合），由 backend/tests/test_d322_object_axis.py 做相等断言——
//    漏一个对象或漏一个事件就红（第 11 道差集：同一枚举两端手写）。
//
// 词表与 MS 的对表（取证 NoticeConstants.java:197-206 RelatedUser）：MS 是
// CREATE_USER / OPERATOR / HANDLE_USER / FOLLOW_PEOPLE，本仓前三个同义、第四个照抄、
// **第二个改名 HANDLE_USER → PROCESSOR**（D329 / 审计 §4-① B7，理由与「为什么不补
// v2.10 的 EXECUTOR/MAINTAINER」记在台账 §119.1；库里旧值由迁移 0073 逐行改写）。
// ⚠ 这一格是有意分歧：将来与 MS 对表迁移时别当成漏抄。
// MS 自己也按对象分叉展示（messageList.vue:347-350「非缺陷任务不显示处理人」），我们同样：
// 同一个 PROCESSOR 在缺陷上叫处理人、在用例与计划上叫责任人（后端解的是 handle_user_id /
// owner_id 两列）。
// 事件轴是**故意不同**：MS 的 BUG_TASK 只有 CREATE / UPDATE / DELETE（NoticeConstants.java:
// 234-238），UPDATE 涵盖任何字段改动；这里只保留「状态真变」并且照实命名成 STATUS_CHANGED——
// 若把窄语义挂到 UPDATE 这个名字上，存下来的订阅行就在说谎（用户以为改标题也发）。
// D321 与 MS 的**可订阅面**对表后补齐了 COMMENT（取证 message_task.json 的 BUG_TASK 段逐字
// 只有 CREATE / UPDATE / DELETE / COMMENT）；ASSIGN 是我们主动比 MS 宽一档——MS 只把它当
// 站内信发给新处理人（BugSyncNoticeService.sendHandleUserNotice:68-88），不挂订阅。
// REPLY 不在订阅面（D331）：它是「回复了某个人」的点对点事实，不是「项目里谁订了这条」。
// MS v3 也照样绕开订阅只发被回复者（台账 §129.1 的取证 + 我先前那条 v2.10 取证被推翻的经过）；
// AT 仍然两边都不做——本仓没有 @某人 的输入解析，一条建不出来的选项比没有更糟。
import { get, patch, post } from "./client";

export type NotifyObjectType = "DEFECT" | "FUNCTIONAL_CASE" | "TEST_PLAN";

export type NotifyEvent = "CREATE" | "STATUS_CHANGED" | "DELETED" | "COMMENT" | "ASSIGN";

/** 接收人占位符：后端按事件上下文解成真用户，认不出的 token 才当字面用户 id。 */
export type RecipientPlaceholder = "CREATE_USER" | "OPERATOR" | "PROCESSOR" | "FOLLOW_PEOPLE";

export type NotifySubscription = {
  id: string;
  project_id: string;
  object_type: NotifyObjectType;
  event: NotifyEvent;
  channel_ids: string[];
  receivers: string[];
  enabled: boolean;
  /** 后端行的原样镜像；**没有 created_by**——操作人追溯归审计流水（notify_channel 同口径）。 */
  created_at: string | null;
  updated_at: string | null;
};

export const OBJECT_TYPES: { value: NotifyObjectType; label: string }[] = [
  { value: "DEFECT", label: "缺陷" },
  { value: "FUNCTIONAL_CASE", label: "功能用例" },
  { value: "TEST_PLAN", label: "测试计划" },
];

type EventOption = { value: NotifyEvent; label: string; hint: string };

// 展示词与 backend/app/modules/notify/template.py 的 EVENT_LABEL 逐字一致（订阅页看到的词
// 与通知正文里的词必须是同一个词，这是 D320 立的口径，D322 起按对象各自成立）。
export const EVENTS: Record<NotifyObjectType, EventOption[]> = {
  DEFECT: [
    { value: "CREATE", label: "新建缺陷", hint: "有人新建缺陷时发" },
    { value: "STATUS_CHANGED", label: "状态变化", hint: "只有状态真的变了才发；改标题/标签不发" },
    { value: "DELETED", label: "移入回收站", hint: "单删进回收站时发；彻底删除不发" },
    { value: "COMMENT", label: "新增评论", hint: "只有顶层评论发；回复别人的评论不发" },
    { value: "ASSIGN", label: "分配处理人", hint: "只有处理人真的换了人才发；清空处理人也算一次" },
  ],
  FUNCTIONAL_CASE: [
    { value: "CREATE", label: "新建用例", hint: "有人新建用例时发；脑图与批量复制不在此列" },
    { value: "STATUS_CHANGED", label: "状态变化", hint: "用例状态（准备/进行中/已完成）真的变了才发；含自动化执行回写" },
    { value: "DELETED", label: "移入回收站", hint: "单删与批量删都发（批量折叠成一条摘要）；彻底删除不发" },
    { value: "COMMENT", label: "新增评论", hint: "只有顶层评论发；回复别人的评论不发" },
    { value: "ASSIGN", label: "指派责任人", hint: "只有责任人真的换了人才发；清空责任人也算一次" },
  ],
  // D323 第三类：只有三条，**不是漏做两条**。计划状态是每次请求现算的（归档位 + 各关联项
  // 执行结果当场算出，plan_record 表上没有 status 列），没有落库的状态改变就没有「状态变化」；
  // 计划评论这张表本仓不存在，一条永不触发的订阅比没有更糟。少给选项 = 订不到，
  // 而给一个发不出事件的选项 = 用户以为订上了却永远安静——后者才是这里的坏形状。
  TEST_PLAN: [
    { value: "CREATE", label: "新建计划", hint: "有人新建计划时发；复制计划不在此列" },
    { value: "DELETED", label: "已删除", hint: "计划是物理删（无回收站，不可逆）；单删与批量删都发" },
    { value: "ASSIGN", label: "指派责任人", hint: "只有责任人真的换了人才发；清空责任人也算一次" },
  ],
};

type PlaceholderOption = { value: RecipientPlaceholder; label: string };

// PROCESSOR 在两类对象上解的不是同一个人（缺陷 handle_user_id / 用例 owner_id），
// 所以占位符的称呼也只能按对象给——正文喊「责任人：张三」而订阅页叫它「处理人」，
// 用户会以为自己订的是另一件事。
const PLACEHOLDERS_BY_OBJECT: Record<NotifyObjectType, PlaceholderOption[]> = {
  DEFECT: [
    { value: "CREATE_USER", label: "缺陷创建人" },
    { value: "OPERATOR", label: "本次操作人" },
    { value: "PROCESSOR", label: "处理人" },
    { value: "FOLLOW_PEOPLE", label: "关注人" },
  ],
  FUNCTIONAL_CASE: [
    { value: "CREATE_USER", label: "用例创建人" },
    { value: "OPERATOR", label: "本次操作人" },
    { value: "PROCESSOR", label: "责任人" },
    { value: "FOLLOW_PEOPLE", label: "关注人" },
  ],
  // 计划的责任人列与用例同名（plan_record.owner_id），称呼也同词，所以 PROCESSOR 这里
  // 仍叫责任人。FOLLOW_PEOPLE 在「已删除」上解的是**删除那一刻**的关注人：计划与它的关注
  // 关系同事务物理删，通知发在其后，只能由删除方把快照带进载荷（见后端 _event_row）。
  TEST_PLAN: [
    { value: "CREATE_USER", label: "计划创建人" },
    { value: "OPERATOR", label: "本次操作人" },
    { value: "PROCESSOR", label: "责任人" },
    { value: "FOLLOW_PEOPLE", label: "关注人" },
  ],
};

/** 某类对象的事件选项；词表外的对象返回空数组（界面画不出选项 = 订不了，比给一套错词好）。 */
export function eventsFor(objectType: NotifyObjectType): EventOption[] {
  return EVENTS[objectType] ?? [];
}

/** 某类对象的接收人称呼选项，按对象给（见 PLACEHOLDERS_BY_OBJECT 上方注释）。 */
export function placeholdersFor(objectType: NotifyObjectType): PlaceholderOption[] {
  return PLACEHOLDERS_BY_OBJECT[objectType] ?? [];
}

export function objectLabel(objectType: NotifyObjectType): string {
  return OBJECT_TYPES.find((o) => o.value === objectType)?.label ?? objectType;
}

export function eventLabel(objectType: NotifyObjectType, ev: NotifyEvent): string {
  return eventsFor(objectType).find((e) => e.value === ev)?.label ?? ev;
}

export function placeholderLabel(objectType: NotifyObjectType, tok: string): string {
  return placeholdersFor(objectType).find((p) => p.value === tok)?.label ?? tok;
}

export const notifySubscriptionApi = {
  list: (projectId: string) =>
    get<{ items: NotifySubscription[] }>(
      "/notify-subscriptions?project_id=" + encodeURIComponent(projectId)),
  create: (body: {
    project_id: string; object_type: NotifyObjectType; event: NotifyEvent;
    channel_ids: string[]; receivers: string[]; enabled?: boolean;
  }) => post<NotifySubscription>("/notify-subscriptions", body),
  update: (projectId: string, id: string, body: {
    channel_ids?: string[]; receivers?: string[]; enabled?: boolean;
  }) => patch<NotifySubscription>("/notify-subscriptions/" + encodeURIComponent(id),
    { project_id: projectId, subscription_id: id, ...body }),
  remove: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/notify-subscriptions/" + encodeURIComponent(id) + "/delete",
      { project_id: projectId, subscription_id: id }),
  /** 模板预览：正文由服务端渲染真模板 + 服务端示例载荷（调用方递不进正文内容）。 */
  preview: (projectId: string, objectType: NotifyObjectType, event: NotifyEvent) =>
    get<{ markdown: string; sample: boolean; custom?: boolean }>(
      "/notify-subscriptions/template-preview?project_id=" + encodeURIComponent(projectId)
      + "&object_type=" + encodeURIComponent(objectType) + "&event=" + encodeURIComponent(event)),
  /** 测试发送：按这条订阅的渠道与接收人**真发一次**示例通知，回执逐渠道如实返回。 */
  testSend: (projectId: string, id: string) =>
    post<SubscriptionTestSendOut>("/notify-subscriptions/" + encodeURIComponent(id) + "/test-send",
      { project_id: projectId, subscription_id: id }),

  /** 0132：自定义消息模板（按项目+对象+事件 upsert）。 */
  templates: (projectId: string) =>
    get<{ items: SubscriptionTemplate[]; variables: TemplateVariable[] }>(
      "/notify-subscription-templates?project_id=" + encodeURIComponent(projectId)),
  upsertTemplate: (body: {
    project_id: string; object_type: NotifyObjectType; event: NotifyEvent;
    title?: string | null; content: string;
  }) => post<SubscriptionTemplate>("/notify-subscription-templates", body),
  deleteTemplate: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/notify-subscription-templates/" + encodeURIComponent(id) + "/delete",
      { project_id: projectId, template_id: id }),
};

export type SubscriptionTemplate = {
  id: string;
  project_id: string;
  object_type: NotifyObjectType;
  event: NotifyEvent;
  title: string | null;
  content: string;
  updated_at: string | null;
};

export type TemplateVariable = { key: string; label: string };

/** 逐渠道回执（镜像后端 ChannelSendResult；sent=false 时 ok/error 不表发送结果）。 */
export type ChannelSendResult = {
  channel_id: string;
  name: string | null;
  type: string | null;
  sent: boolean;
  ok: boolean;
  latency_ms: number;
  error: string | null;
  raw: string | null;
};

export type SubscriptionTestSendOut = {
  results: ChannelSendResult[];
  /** 后端从占位符/成员 id 解出的「通知给」名单（显示名）。 */
  receivers: string[];
  skipped_not_member: string[];
  skipped_no_email: string[];
};
