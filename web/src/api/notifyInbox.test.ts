// 收件箱纯函数（D329）：文案拼装与深链。
// 这两件事是「读的时候现拼」那半边（写侧只存 objects:[{id,name}]），
// 所以它们的正确性只能在这里钉：后端返回值再对，拼错了用户看到的还是一句怪话。
import { describe, expect, it } from "vitest";
import {
  deepLinkFor,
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
});

describe("deepLinkFor", () => {
  it("三类对象各自的详情页", () => {
    expect(deepLinkFor(msg())).toBe("/defects/d1");
    expect(deepLinkFor(msg({ object_type: "FUNCTIONAL_CASE", objects: [{ id: "c1", name: "C" }] })))
      .toBe("/functional/cases/c1");
    expect(deepLinkFor(msg({ object_type: "TEST_PLAN", objects: [{ id: "p9", name: "P" }] })))
      .toBe("/plans/p9");
  });

  it("没有对象就没有链接（不拼出 /defects/undefined）", () => {
    expect(deepLinkFor(msg({ objects: [] }))).toBeNull();
    expect(deepLinkFor(msg({ objects: [{ id: "", name: "x" }] }))).toBeNull();
  });

  it("对象被删也照样给链接：后端不级联清行，点进去由详情页说「不存在」", () => {
    expect(deepLinkFor(msg({ event: "DELETED" }))).toBe("/defects/d1");
  });
});

it("轮询间隔是 30s 量级：比 MS 的 10s 松（没有 WS 常连），比「手动刷新」紧", () => {
  expect(INBOX_POLL_MS).toBe(30_000);
});
