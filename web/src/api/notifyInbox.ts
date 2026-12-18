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

/** 站内信对象类型 → 详情页路由。**全仓唯一一张**这张表（D615 收口）：deepLinkFor 是它唯一的
 *  读者，页面/铃铛不再各拼一份跳转。
 *
 *  为什么键是 `string` 而不是 `NotifyObjectType`（D615 的核心，别改回去）：后端 `object_type`
 *  是**自由 String(24) 列**（models.py:127），不是闭枚举——今天只发得出 DEFECT /
 *  FUNCTIONAL_CASE / TEST_PLAN 三类（object_event/inbox_event 的发射点只有这三处，实测），
 *  但后端加新类时前端这份镜像未必同步。用闭枚举当键，tsc 会逼着「后端一开新类、前端不改就
 *  编译失败」，可前端此刻**根本不知道**新类有没有详情页——逼出来的就是一个编造的跳转。用
 *  string 当键，查不到就落 null（诚实的「无法定位对象」），等真发射方落地、详情页建好，
 *  再在这里补一行。本表已收台账 §K 点名的 SCENARIO / API_REPORT / PERF_RUN 三类；键留 string
 *  是为了再往后的新类也有诚实出口，而不是「现在就把词表外的路由编出来」。
 *
 *  口径诚实（每条对着 app.tsx 路由表，2026-12-15 对表；navTargets.contract.test.ts 全仓扫
 *  模板串对账，写猜的路径直接红）：
 *   · DEFECT → /defects/:id；FUNCTIONAL_CASE → /functional/cases/:id；TEST_PLAN → /plans/:id
 *     ——三条原有映射**逐字保留、字节不变**（它们有测试钉着，是安全网）。
 *   · SCENARIO → /scene/:id（app.tsx:222 在册，SceneEditor 读 useParams 的 id）。
 *   · API_REPORT → /reports/:id（app.tsx:235，reportDetail 读 useParams 的 id）。
 *   · PERF_RUN → /performance-reports/:runId（app.tsx:290）——**注意参数名是 runId 不是 id**：
 *     压测报告的详情路由吃的是**执行 id**（performanceReport.tsx:289 读 useParams().runId，
 *     后端 GET /performance-reports/{run_id} 同口径）。站内信 objects 快照存的对象 id 恰好就是
 *     run id（压测执行行），所以这里拼的是对的路径；台账 §K 把它写成 /performance-reports/:id
 *     是参数名笔误，以 app.tsx 真路由为准。
 *
 *  【诚实缺口：有类型、但今天没有详情路由 / 没有发射方，刻意不进表】
 *   · api_case：app.tsx 的 /api-cases 只有列表、无 ?case= 深链（subjectRoute.ts 已记 NEEDS
 *     SHARED），编一个跳转就是编一个点了白点的链接。
 *   · perf_case：app.tsx 只有 performance-cases 列表，无 performance-cases/:id 详情路由。
 *   · review：评审详情刻意不发通知（review/services.py:1601-1604，§125.4 的有意差距），
 *     没有这类站内信行，也就没有可跳的对象。
 *  这三类将来若真开了发射方 + 详情页，再在这里各补一行；在那之前它们落 null（诚实出口）。
 *
 *  值类型留 `| null` 一档：某类对象「有类型但还没建详情路由」时写 null，而不是被迫编一个
 *  点了白点的链接。
 *  MS 用 window.open 开新标签（NotificationData.vue:182-207），我们走 SPA 内导航：
 *  多开一个标签会把登录后的壳重复挂载一遍，而站内信的场景是「我就在这个页面里」。 */
const LINK_BY_OBJECT: Record<string, ((id: string) => string) | null> = {
  DEFECT: (id) => `/defects/${id}`,
  FUNCTIONAL_CASE: (id) => `/functional/cases/${id}`,
  TEST_PLAN: (id) => `/plans/${id}`,
  SCENARIO: (id) => `/scene/${id}`,
  API_REPORT: (id) => `/reports/${id}`,
  // 参数名是 runId（见上）：压测报告详情路由吃执行 id。
  PERF_RUN: (runId) => `/performance-reports/${runId}`,
  // —— API_CASE 落 null，不是漏写（lead 裁定 2 要的那句「这类消息还没有对应页面」就靠它）：
  // 接口用例的深链本该是 /api-cases?case=<id>，但目标页**不读 URL**——pages/apiCases.tsx 没有
  // 任何 searchParams 深链支持（web/src/shared/subjectRoute.ts:38-46 已记 api_case → null 并挂了
  // NEEDS SHARED，等 apiCases 页补 ?case= 参数）。现在落一行 API_CASE: (id) =>
  // `/api-cases?case=${id}` 只会拼出一个点了不跳的链接（页不读这个参数）——那是「编一个白点的
  // 跳转」。落 null 则 deepLinkMissReason 判成 no_route，页面如实说「这类消息还没有对应的详情页
  // 面」，是「取到对象、还没建页面」而不是「取不到」。等 subjectRoute 落地、apiCases 页真读
  // ?case= 之后，把这一行改成函数即可，deepLinkFor / deepLinkMissReason 都不用动。
  // （lead 裁定：占位与这句 null 由 batch-e 留，但 apiCases.tsx / subjectRoute.ts 的改动不归 batch-e。）
  API_CASE: null,
};

/** 深链目标；对象被删了也照样给（后端不级联清行，见 inbox_services 口径 ④）——
 *  落地页自己会显示「不存在或无权访问」，那比在铃铛里点不动更诚实，也更少一层状态。
 *
 *  返回 null 的三种情况，调用方**不许**都甩同一句「点不动」——按 deepLinkMissReason 给的因由
 *  分三句实话（D615，lead 裁定 2）：
 *   · 消息没带对象快照或 id 为空 → 「这条消息没有可跳转的对象」（压根取不到对象）；
 *   · 类型认得出但表里是 null（有类型、还没建详情路由，如今是 API_CASE）→ 「这类消息还没有
 *     对应的详情页面」（取到对象、没有页面）；
 *   · 对象类型认不出（后端开了新类而前端词表还没跟上——前向兼容：不崩、不编链接）→
 *     「这类消息暂不支持跳转」。 */
export function deepLinkFor(m: InboxMessage): string | null {
  const first = m.objects[0];
  if (!first?.id) return null;
  // m.object_type 类型上是 NotifyObjectType，但后端是自由 String(24) 列，运行时可能冒出来
  // 词表外的值——LINK_BY_OBJECT 以 string 为键，陌生值查出来是 undefined，落 null 不崩。
  const build = LINK_BY_OBJECT[m.object_type];
  return build ? build(first.id) : null;
}

/** 深链为什么落空——把「取到但没有」与「取不到」分开（D615，lead 裁定 2）。
 *  deepLinkFor 只回 string|null，回 null 时调用方必须对用户说清是哪一种，不能只甩一句
 *  「点不动」让用户猜。三种 null 各给一句实话：
 *   · 消息没带对象快照 / id 为空  → 「no_object」：这条消息本身没挂对象，无从跳转。
 *   · 对象类型在表里但值为 null   → 「no_route」：这类消息已经有对应对象、但还没建详情页
 *     （取到对象、没有页面）——这是「取到但没有」，不是「取不到」。
 *   · 对象类型压根不在表里        → 「unknown_type」：后端开了新类而前端词表还没跟上
 *     （前向兼容：不崩、不编链接，诚实说认不出）。
 *  返回的是稳定码而不是中文句子：句子由调用方按自己的语境拼（页面用 message.info，将来铃铛
 *  悬浮提示可能换说法），码是跨调用方的同一把尺。 */
export type DeepLinkMissReason = "no_object" | "no_route" | "unknown_type";

export function deepLinkMissReason(m: InboxMessage): DeepLinkMissReason | null {
  const first = m.objects[0];
  if (!first?.id) return "no_object";
  if (!Object.prototype.hasOwnProperty.call(LINK_BY_OBJECT, m.object_type)) return "unknown_type";
  return LINK_BY_OBJECT[m.object_type] === null ? "no_route" : null;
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
