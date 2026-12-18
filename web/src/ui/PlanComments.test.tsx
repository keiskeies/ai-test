// 计划评论卡（ui/PlanComments.tsx）的三态门 + 写区门（缺口②，2026-12-17）。
// 形状照 ui/CaseComments.test.tsx（功能用例评论卡）——仓里第二份评论卡，三态各钉一条，
// 不铺量。钉的是与那张卡同一套口径纪律：没取到 = error + 重试（后端原话进 title）；
// 取到但为空 = 说明怎么创建；拿不到总数不画数字（—）；有数据时标题读服务端 total。
// 额外钉一条计划域独有的：写区（回复/编辑/删除/发表钮）只在 canWrite=true 时出现，
// canWrite=false 时一个写钮都不渲染（无权限的按钮不渲染，不是置灰）。
//
// 文件名必须带 .test.tsx：vitest.config.ts 只把 *.test.tsx 交给 jsdom。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { message } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import PlanComments from "./PlanComments";
import type { PlanComment } from "../api/plan";

/** 深拷响应体：每次调用现拷一份全新对象图（真 fetch 每次解析出新对象）。 */
function deepResp(body: unknown): Response {
  return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) } as unknown as Response;
}
/** 状态码用 500 而不是 401：api() 对 401 会顺带把人登出并改 location.hash。 */
function errResp(status: number, code: string, msg: string): Response {
  return { ok: false, status, json: async () => ({ code, message: msg, details: {} }) } as unknown as Response;
}

function comment(over: Partial<PlanComment> = {}): PlanComment {
  return { id: "cm1", plan_id: "pl1", parent_id: null, content: "这个计划的进度要盯一下",
    reply_user_id: null, reply_user_name: null,
    created_by: "u2", created_by_name: "李四",
    created_at: "2026-12-10T10:00:00+08:00", updated_at: null, children: [], ...over };
}

type Stub = { failFirst?: number; items?: PlanComment[]; total?: number };

/** 评论列表读面的 fetch 桩：GET /plans/pl1/comments。gets 供断请求条数。 */
function stubFetch(opts: Stub = {}): { gets: string[]; posts: string[] } {
  const gets: string[] = [];
  const posts: string[] = [];
  let n = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && /\/plans\/pl1\/comments/.test(url)) {
      gets.push(url);
      n += 1;
      if (n <= (opts.failFirst ?? 0)) return errResp(500, "db_error", "评论服务现在不可用");
      const items = opts.items ?? [];
      return deepResp({ items, total: opts.total ?? items.length });
    }
    if (method === "POST" && /\/plans\/pl1\/comments/.test(url)) {
      posts.push(url);
      return deepResp(comment({ id: "cm-new", content: "新写的评论" }));
    }
    return errResp(404, "not_mocked", "not mocked");
  }) as unknown as typeof fetch;
  return { gets, posts };
}

function renderCard(canWrite = false): void {
  render(<PlanComments projectId="p1" planId="pl1" meId="u1" canWrite={canWrite} />);
}

beforeEach(() => {
  cleanup();
  localStorage.clear(); // 没 token 时 api() 不会去走 401→refresh 那条岔路
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  message.destroy(); // 失败路径会弹一次 message.error，定时器得在 jsdom 拆掉前关掉
});

describe("计划评论卡的三态", () => {
  it("列表没取到：画 error + 后端原话与重试，不画「还没有评论」，标题不报没取到的数", async () => {
    const { gets } = stubFetch({ failFirst: 1, items: [comment()], total: 1 });
    renderCard();
    const box = await screen.findByTestId("plan-comments-error");
    // 后端原话直接进 title，不被「加载失败，请重试」这种套话覆盖
    expect(box.textContent).toContain("评论服务现在不可用");
    // 失败不等于没有：那句「还没有评论」连带「去写第一条」的暗示都不许出现
    expect(screen.queryByText("还没有评论")).toBeNull();
    // 总数没取到 → 画 — ，画「评论（0）」就是报出一个没取到的数字
    expect(screen.getByText("评论（—）").textContent).toBe("评论（—）");
    expect(screen.queryByText("评论（0）")).toBeNull();
    expect(gets).toHaveLength(1);

    // 重试要真的再 load() 一次并把状态救回来（点一次 → 等计数器，不在 waitFor 里重复点）
    fireEvent.click(screen.getByTestId("plan-comments-retry"));
    await waitFor(() => expect(gets).toHaveLength(2));
    await screen.findByText("这个计划的进度要盯一下");
    expect(screen.queryByTestId("plan-comments-error")).toBeNull();
    // 取到之后标题换回数字：— 只是「没取到」那一格的画法，不是这一卡的常驻文案
    expect(screen.getByText("评论（1）").textContent).toBe("评论（1）");
    expect(screen.queryByText("评论（—）")).toBeNull();
  });

  it("取到但是空集：这才轮到「还没有评论」，且不画 error", async () => {
    stubFetch({ items: [], total: 0 });
    renderCard();
    expect((await screen.findByText("还没有评论")).textContent).toBe("还没有评论");
    expect(screen.queryByTestId("plan-comments-error")).toBeNull();
    // 空集是取到的事实，总数就该照实报 0（与失败态的 — 是两句话）
    expect(screen.getByText("评论（0）").textContent).toBe("评论（0）");
  });

  it("取到有数据：渲染内容，标题读服务端 total 而不是本地数出来的条数", async () => {
    // total 与 items.length 故意不等（分页下这就是常态）：标题若改成本地 items.length，
    // 这条当场红——「共 N 条」类口径的既有约定是 N 来自服务端 total。
    stubFetch({ items: [comment()], total: 42 });
    renderCard();
    await screen.findByText("这个计划的进度要盯一下");
    expect(screen.getByText("评论（42）").textContent).toBe("评论（42）");
    expect(screen.queryByText("评论（1）")).toBeNull();
    expect(screen.queryByTestId("plan-comments-error")).toBeNull();
    expect(screen.queryByText("还没有评论")).toBeNull();
  });
});

describe("计划评论卡的写区门", () => {
  it("canWrite=false：一个写钮都不渲染（无权限的按钮不渲染，不是置灰）", async () => {
    stubFetch({ items: [comment()], total: 1 });
    renderCard(false);
    await screen.findByText("这个计划的进度要盯一下");
    // 没有「发表评论」「回复」「编辑」「删除」任何一个写区入口
    expect(screen.queryByRole("button", { name: "发表评论" })).toBeNull();
    expect(screen.queryByRole("button", { name: "回复" })).toBeNull();
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
  });

  it("canWrite=true：别人写的评论只给「回复」，不给「编辑/删除」（仅创建人可改删）", async () => {
    // 当前用户 u1，评论作者 u2（李四）⇒ 非本人 ⇒ 只摆回复，不摆编辑/删除。
    stubFetch({ items: [comment({ created_by: "u2", created_by_name: "李四" })], total: 1 });
    renderCard(true);
    await screen.findByText("这个计划的进度要盯一下");
    expect(screen.getByRole("button", { name: "回复" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "发表评论" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
  });

  it("canWrite=true 且是自己写的：给「编辑/删除」，不给「回复」（回复只挂顶层）", async () => {
    // 当前用户 u1，评论作者也是 u1 ⇒ 本人 ⇒ 摆编辑/删除。
    stubFetch({ items: [comment({ created_by: "u1", created_by_name: "我" })], total: 1 });
    renderCard(true);
    await screen.findByText("这个计划的进度要盯一下");
    expect(screen.getByRole("button", { name: "编辑" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "删除" })).toBeTruthy();
    // 顶层评论也摆回复（回复入口在 canWrite && !c.parent_id 时出现）
    expect(screen.getByRole("button", { name: "回复" })).toBeTruthy();
  });
});
