// 收件箱纯函数（D329）：文案拼装与深链。
// 这两件事是「读的时候现拼」那半边（写侧只存 objects:[{id,name}]），
// 所以它们的正确性只能在这里钉：后端返回值再对，拼错了用户看到的还是一句怪话。
import { describe, expect, it } from "vitest";
import {
  deepLinkFor,
  deepLinkMissReason,
  inboxEventLabel,
  INBOX_POLL_MS,
  messageText,
  type InboxEvent,
  type InboxMessage,
} from "./notifyInbox";

function msg(over: Partial<InboxMessage> = {}): InboxMessage {
  return {
    id: "n1", project_id: "p1", object_type: "DEFECT", event: "STATUS_CHANGED",
    objects: [{ id: "d1", name: "登录接口 500" }],
    operator_id: "u2", operator_name: "张三", status: "UNREAD",
    created_at: "2026-11-28T10:00:00+08:00", ...over,
  };
}

describe("messageText", () => {
  it("单对象：操作人 · 事件 · 对象名", () => {
    expect(messageText(msg())).toBe("张三 · 状态变化 · 登录接口 500");
  });

  it("事件词与订阅页同一个词（不出现 STATUS_CHANGED 字面）", () => {
    // 订阅页叫「状态变化」而消息中心叫枚举字面，就是同一个枚举手抄两份的经典下场。
    expect(messageText(msg())).not.toContain("STATUS_CHANGED");
  });

  it("批量折叠：说清还有几条，不许只报第一条假装找齐了", () => {
    const t = messageText(msg({
      objects: [{ id: "a", name: "A" }, { id: "b", name: "B" }, { id: "c", name: "C" }],
    }));
    expect(t).toContain("A 等 3 条");
  });

  it("无对象/无名/无操作人三种塌法都有话说", () => {
    expect(messageText(msg({ objects: [] }))).toBe("张三 · 状态变化 · 缺陷");
    expect(messageText(msg({ objects: [{ id: "x", name: "" }] }))).toContain("x");
    expect(messageText(msg({ operator_name: null }))).toContain("系统");
  });

  it("未知事件回落成枚举字面而不是抛/空串", () => {
    const t = messageText(msg({ event: "REVIEWED" as InboxMessage["event"] }));
    expect(t).toContain("REVIEWED");
  });

  // ———— D331：只进盒子的事件（REPLY）的词不能从订阅选项表里找 ————
  it("REPLY 用自己的展示词，不回落成枚举字面", () => {
    // 这条是「盒子词表那一小份手抄」在前端的落点。少了它，REPLY 会走 eventLabel() 的
    // `?? ev` 支路 → 用户在消息中心看到「张三 · REPLY · 登录接口 500」，而这不算报错。
    const t = messageText(msg({ event: "REPLY" }));
    expect(t).toBe("张三 · 回复了你的评论 · 登录接口 500");
    expect(t).not.toContain("REPLY");
  });

  it("REPLY 在三类对象上同一个词（它不属于任何一类的订阅选项）", () => {
    expect(inboxEventLabel("DEFECT", "REPLY")).toBe("回复了你的评论");
    expect(inboxEventLabel("FUNCTIONAL_CASE", "REPLY")).toBe("回复了你的评论");
    expect(inboxEventLabel("TEST_PLAN", "REPLY")).toBe("回复了你的评论");
  });

  it("五个可订阅事件仍走订阅页那份词（盒子词表不许把它们抢过来）", () => {
    // 反向对照：证明上面那条 REPLY 不是因为「盒子词表接管了一切」而通过的。
    expect(inboxEventLabel("DEFECT", "COMMENT")).toBe("新增评论");
    expect(inboxEventLabel("TEST_PLAN", "DELETED")).toBe("已删除");
    expect(inboxEventLabel("DEFECT", "STATUS_CHANGED")).toBe("状态变化");
  });

  it("盒子类型是订阅事件 + REPLY 的超集", () => {
    // 编译期判据，运行时只留一条能跑的：REPLY 必须能塞进 InboxMessage.event，
    // 而订阅页的 NotifyEvent 里不许有它（后者由 backend/tests/test_d331_reply_inbox.py 钉）。
    const ev: InboxEvent = "REPLY";
    expect(messageText(msg({ event: ev }))).toContain("回复了你的评论");
  });

  // ———— S-7：计划执行落终态的站内信（第二个只进盒子的事件） ————
  it("RUN_FINISHED 用自己的展示词，不回落成枚举字面", () => {
    // 与 REPLY 同一条腿：漏了这一处，用户在消息中心看到「张三 · RUN_FINISHED · 结算回归」，
    // 而这不算报错（eventLabel 的 `?? ev` 支路把它兜成生码）。
    const t = messageText(msg({
      object_type: "TEST_PLAN", event: "RUN_FINISHED",
      objects: [{ id: "pl1", name: "结算回归" }],
    }));
    expect(t).toBe("张三 · 执行完成 · 结算回归");
    expect(t).not.toContain("RUN_FINISHED");
  });

  it("RUN_FINISHED 在三类对象上同一个词（它不属于任何一类的订阅选项）", () => {
    // 词表按对象分叉是给订阅面用的（「新建缺陷」描述不了一次用例）；盒子专有事件没有这个
    // 包袱，也不该有——它由 hooks 直接发射，object_type 目前只有 TEST_PLAN 一个发射方。
    expect(inboxEventLabel("TEST_PLAN", "RUN_FINISHED")).toBe("执行完成");
    expect(inboxEventLabel("DEFECT", "RUN_FINISHED")).toBe("执行完成");
    expect(inboxEventLabel("FUNCTIONAL_CASE", "RUN_FINISHED")).toBe("执行完成");
  });

  it("RUN_FINISHED 的词不下结论：既不叫「成功」也不叫「失败」", () => {
    // 同一条事件要盖住计划的两档配置（on_failure 只在失败时发、always 每次都发），
    // 所以文案必须两档都说得出口。钉的是**词义**而不是拼写：哪天有人改成「执行成功」，
    // 失败那次的站内信就在说谎，而消息中心不会报错。
    const w = inboxEventLabel("TEST_PLAN", "RUN_FINISHED");
    expect(w).not.toMatch(/成功|失败|通过|未通过/);
    expect(w).toContain("完成");
  });

  it("深链落计划详情页（RUN_FINISHED 的对象是计划）", () => {
    expect(deepLinkFor(msg({
      object_type: "TEST_PLAN", event: "RUN_FINISHED",
      objects: [{ id: "pl1", name: "结算回归" }],
    }))).toBe("/plans/pl1");
  });

  it("盒子类型收得下 RUN_FINISHED", () => {
    // 与上面 REPLY 那条同尺：自有部分的成员数由 backend/tests/test_d331_reply_inbox.py 钉，
    // 这里只保证「前端类型写得下、正文拼得出中文」。
    const ev: InboxEvent = "RUN_FINISHED";
    expect(messageText(msg({ object_type: "TEST_PLAN", event: ev,
      objects: [{ id: "pl1", name: "P" }] }))).toContain("执行完成");
  });
});

describe("deepLinkFor", () => {
  it("三类对象各自的详情页", () => {
    expect(deepLinkFor(msg())).toBe("/defects/d1");
    expect(deepLinkFor(msg({ object_type: "FUNCTIONAL_CASE", objects: [{ id: "c1", name: "C" }] })))
      .toBe("/functional/cases/c1");
    expect(deepLinkFor(msg({ object_type: "TEST_PLAN", objects: [{ id: "p9", name: "P" }] })))
      .toBe("/plans/p9");
  });

  // ———— D615：台账 §K 点名的三类「路由都已存在、纯粹映射表没写全」 ————
  it("SCENARIO / API_REPORT / PERF_RUN 各落各的详情页（D615 补的三跳）", () => {
    // 路由真源 app.tsx:222 / :235 / :290；PERF_RUN 的参数名是 runId 不是 id（压测报告吃执行 id）。
    expect(deepLinkFor(msg({ object_type: "SCENARIO" as InboxMessage["object_type"],
      objects: [{ id: "s1", name: "S" }] }))).toBe("/scene/s1");
    expect(deepLinkFor(msg({ object_type: "API_REPORT" as InboxMessage["object_type"],
      objects: [{ id: "r1", name: "R" }] }))).toBe("/reports/r1");
    expect(deepLinkFor(msg({ object_type: "PERF_RUN" as InboxMessage["object_type"],
      objects: [{ id: "run1", name: "Run" }] }))).toBe("/performance-reports/run1");
  });

  it("没有对象就没有链接（不拼出 /defects/undefined）", () => {
    expect(deepLinkFor(msg({ objects: [] }))).toBeNull();
    expect(deepLinkFor(msg({ objects: [{ id: "", name: "x" }] }))).toBeNull();
  });

  it("对象被删也照样给链接：后端不级联清行，点进去由详情页说「不存在」", () => {
    expect(deepLinkFor(msg({ event: "DELETED" }))).toBe("/defects/d1");
  });

  // ———— D615：前向兼容 + 诚实出口 ————
  it("词表外的对象类型落 null，不崩也不编链接（后端 object_type 是自由 String(24) 列）", () => {
    // 后端将来开新类（或库里冒出脏值）而前端词表还没跟上时，deepLinkFor 必须诚实返回 null，
    // 让页面走「这条消息没有可跳转的对象」，而不是拼一个点了白点的跳转或抛错。
    const future = msg({ object_type: "SOME_FUTURE_TYPE" as InboxMessage["object_type"],
      objects: [{ id: "x1", name: "X" }] });
    expect(deepLinkFor(future)).toBeNull();
  });

});

// ———— D615（lead 裁定 2）：deepLinkFor 回 null 时，调用方要能说清「取到但没有」还是「取不到」。
// 这个纯函数是那句话的唯一真相源，所以三种 null 各钉一条，外加「有链接」时回 null。
describe("deepLinkMissReason", () => {
  it("有深链时没有落空原因（回 null）", () => {
    expect(deepLinkMissReason(msg())).toBeNull();
  });

  it("消息没带对象快照 / id 为空 → no_object（这条消息本身没挂对象）", () => {
    expect(deepLinkMissReason(msg({ objects: [] }))).toBe("no_object");
    expect(deepLinkMissReason(msg({ objects: [{ id: "", name: "x" }] }))).toBe("no_object");
  });

  it("词表外的对象类型 → unknown_type（后端开了新类而前端词表没跟上）", () => {
    expect(deepLinkMissReason(msg({ object_type: "SOME_FUTURE_TYPE" as InboxMessage["object_type"],
      objects: [{ id: "x1", name: "X" }] }))).toBe("unknown_type");
  });

  it("API_CASE → no_route（取到对象、但接口用例页还没建 ?case= 深链）", () => {
    // 这是 no_route 档今天唯一的真实触发者（表里 API_CASE: null）。页面据此说「这类消息还没有
    // 对应的详情页面」，而不是 unknown_type 的「暂不支持跳转」——两者都是 null，话必须不同。
    expect(deepLinkFor(msg({ object_type: "API_CASE" as InboxMessage["object_type"],
      objects: [{ id: "ac1", name: "AC" }] }))).toBeNull();
    expect(deepLinkMissReason(msg({ object_type: "API_CASE" as InboxMessage["object_type"],
      objects: [{ id: "ac1", name: "AC" }] }))).toBe("no_route");
  });
});

it("轮询间隔是 30s 量级：比 MS 的 10s 松（没有 WS 常连），比「手动刷新」紧", () => {
  expect(INBOX_POLL_MS).toBe(30_000);
});
