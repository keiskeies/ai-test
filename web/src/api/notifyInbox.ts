// 站内信收件箱（D329，审计 A1）：顶栏铃铛 + 消息中心页读的那份盒子。
//
// 与 notifySubscription.ts 的分工：那边管「出门的」（事件 → 渠道 → 群/邮箱），
// 这边管「落地的」（事件 → 某个人的一条未读）。五个可订阅事件共用同一个事件/对象词表——
// **EVENT_LABEL 只在 notifySubscription.ts 存一份**，这里 import eventLabel/objectLabel，
// 不手抄第五份（第 11 道差集：同一枚举两端手写；已有几份对表由
// backend/tests/test_d322_object_axis.py 钉着，再加一份副本就多一处会漂移的地方）。
// D331 起这里**多了一小份** INBOX_ONLY_EVENT_LABEL（只进盒子的事件：D331 的 REPLY、
// S-7 的 RUN_FINISHED）：
// 那份不能并进 notifySubscription.ts 的 EVENTS，因为 EVENTS 是订阅页的选项列表；
// 手抄既然多了这一处，就得有一道门看着它——由 backend/tests/test_d331_reply_inbox.py 比对。
//
// 文案为什么在读的时候拼而不是后端下发：后端存的是 `objects:[{id,name}]` 的薄快照，
// 改一次措辞历史消息跟着变（MS 同取向：content 存 JSON paramMap，前端 util.js:3-45 现拼）。
// 反面是「历史消息念旧句子」——那是把文案冻在写入时刻，本仓选了另一头。
import { del, get, post } from "./client";
import type { NotifyEvent, NotifyObjectType } from "./notifySubscription";
import { eventLabel, objectLabel } from "./notifySubscription";

export type InboxStatus = "UNREAD" | "READ";

/** 盒子里会出现的事件 = 可订阅的五个 + 只进盒子的那些（D331 的 REPLY、S-7 的 RUN_FINISHED）。
 *  为什么不并进 notifySubscription.ts 的 NotifyEvent：那份是「订阅页能建什么」的类型真值，
 *  backend/tests/test_d320_defect_events.py 第 8 组按成员数与集合相等钉它（少一个红、
 *  多一个也红）。把 REPLY 塞进去要么让那道门跟着改松，要么让订阅页多出一个建不出来的选项
 *  ——两边都不是我要的。所以这里另起一份**超集**，订阅面的类型照旧只读那五个。 */
export type InboxEvent = NotifyEvent | "REPLY" | "RUN_FINISHED";

/** 只进盒子的事件的展示词，与 backend/app/modules/notify/template.py 的
 *  INBOX_ONLY_EVENT_LABEL 逐字一致（backend/tests/test_d331_reply_inbox.py 做相等断言）。
 *  单开一份而不并进 EVENTS：EVENTS 同时是订阅页的**选项列表**，往里加一项就多一个订不出来的
 *  选项；展示词与可选项在这里必须分开，否则下一次「补个好看的词」会顺手放开一条永不触发的订阅。
 *  RUN_FINISHED 的词刻意叫「执行完成」而不是「执行失败/成功」：同一条站内信要盖住计划的
 *  `on_failure` 与 `always` 两种配置（notify/hooks.py 的非定时那支），写死任一结论都在另一半
 *  场合说谎——「完成」两边都真，结果本身由深链进详情页看。 */
const INBOX_ONLY_EVENT_LABEL: Record<string, string> = {
  REPLY: "回复了你的评论",
  RUN_FINISHED: "执行完成",
};

/** 盒子侧的事件展示词：先查订阅面那份（同一个函数、同一个词），查不到再查盒子专有的。
 *  词表外的值回落成枚举字面（与 eventLabel 的 ?? ev 同纪律：陌生值宁可生码，不编友好话）。 */
export function inboxEventLabel(objectType: NotifyObjectType, ev: InboxEvent): string {
  return INBOX_ONLY_EVENT_LABEL[ev] ?? eventLabel(objectType, ev as NotifyEvent);
}

/** 一条通知涉及的对象快照：id 给深链，name 给人看。多个 = 批量事件折叠成一条。 */
export type InboxObject = { id: string; name: string };

export type InboxMessage = {
  id: string;
  project_id: string;
  object_type: NotifyObjectType;
  event: InboxEvent;
  objects: InboxObject[];
  operator_id: string | null;
  operator_name: string | null;
  status: InboxStatus;
  created_at: string | null;
};

export type InboxList = { items: InboxMessage[]; total: number; page: number; size: number };

export type InboxListQuery = {
  status?: InboxStatus;
  project_id?: string;
  /** 对象名 / 操作人的包含匹配（服务端做；正文是读时现拼的，库里只有对象快照）。 */
  keyword?: string;
  page?: number;
  size?: number;
};

/** 深链：三键都是 Record 而不是 switch/默认值——将来打开第四类对象时 tsc 会拦住这里。
 *  MS 用 window.open 开新标签（NotificationData.vue:182-207），我们走 SPA 内导航：
 *  多开一个标签会把登录后的壳重复挂载一遍，而站内信的场景是「我就在这个页面里」。 */
const LINK_BY_OBJECT: Record<NotifyObjectType, (id: string) => string> = {
  DEFECT: (id) => `/defects/${id}`,
  FUNCTIONAL_CASE: (id) => `/functional/cases/${id}`,
  TEST_PLAN: (id) => `/plans/${id}`,
};

/** 深链目标；对象被删了也照样给（后端不级联清行，见 inbox_services 口径 ④）——
 *  落地页自己会显示「不存在或无权访问」，那比在铃铛里点不动更诚实，也更少一层状态。 */
export function deepLinkFor(m: InboxMessage): string | null {
  const build = LINK_BY_OBJECT[m.object_type];
  const first = m.objects[0];
  if (!build || !first?.id) return null;
  return build(first.id);
}

/** 一行列表文案：「张三 · 状态变化 · 登录接口 500」。
 *  event 走 inboxEventLabel()：五个可订阅事件的词与订阅页共用 eventLabel（同一个函数同一个词），
 *  REPLY 这类只进盒子的事件由盒子词表接住——否则消息中心会念出「张三 · REPLY · 登录接口 500」。 */
export function messageText(m: InboxMessage): string {
  const ev = inboxEventLabel(m.object_type, m.event) || m.event;
  const who = m.operator_name || "系统";
  const names = m.objects.map((o) => o.name || o.id).filter(Boolean);
  const what = names.length === 0
    ? objectLabel(m.object_type)
    : names.length === 1
      ? names[0]
      : `${names[0]} 等 ${names.length} 条`;
  return `${who} · ${ev} · ${what}`;
}

export const notifyInboxApi = {
  // silent：列表失败由消息中心自己渲染成 Alert（带重试），toast 会重复说一遍同一句话。
  list: (q: InboxListQuery = {}) => {
    const sp = new URLSearchParams();
    if (q.status) sp.set("status", q.status);
    if (q.project_id) sp.set("project_id", q.project_id);
    if (q.keyword) sp.set("keyword", q.keyword);
    sp.set("page", String(q.page ?? 1));
    sp.set("size", String(q.size ?? 20));
    return get<InboxList>(`/notify-inbox?${sp.toString()}`, { silent: true });
  },
  // silent：未读数每 30s 轮一次，失败就 toast 等于每 30s 打搅用户一次（失败时保留上一次的数）。
  unreadCount: (projectId?: string) =>
    get<{ unread: number }>(`/notify-inbox/unread-count${projectId ? `?project_id=${projectId}` : ""}`, { silent: true }),
  // 三个写操作都回「还剩几条未读」：铃铛不再多发一次请求去问（MS 靠 WS 推，本仓没有 WS）。
  read: (id: string) => post<{ count: number }>(`/notify-inbox/${id}/read`),
  readAll: (projectId?: string) =>
    post<{ count: number }>("/notify-inbox/read-all", projectId ? { project_id: projectId } : {}),
  remove: (id: string) => del<{ count: number }>(`/notify-inbox/${id}`),
};

/** 顶栏铃铛的轮询间隔。30s 是「不新鲜但够用」：站内信不是即时通讯，
 *  而每开一个标签就一条常连（WebSocket）在这个体量下不划算。
 *  单独导出常量：测试要拿它断言「定时器真的在跑」，而不是把同一个数抄第二遍。 */
export const INBOX_POLL_MS = 30_000;
