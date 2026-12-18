// 评审用例评论卡（ui/ReviewCaseComments.tsx）的三态门 + D675 权限口径。本卡此前零测试。
//
// 钉的是这张卡自己的形状（与 ui/CaseComments.test.tsx 同法，但多一条 locked 腿）：
//   - 列表 403 = 无权限：画 locked，不摆重试（重试救不回「服务端拒了你」），也不摆写区；
//   - 其余失败 = 没取到：画 error + 后端原话 + 重试，救回后状态翻回来；
//   - 取到但为空：画「还没有评论」（D417 无把手空态，空态本身不摆写钮——假门），标题照实报 0；
//   - 有数据：标题读服务端 total（不是本地 items.length）；
//   - 写区只跟 canWrite 走；仅创建人看得见编辑/删除（后端同口径，改别人的 403）。
//
// 文件名必须带 .test.tsx：vitest.config.ts 只把 *.test.tsx 交给 jsdom。
// 本仓没装 @testing-library/jest-dom，只能用 expect(el.textContent).toContain(...) / toBeNull()；
// 点重试后等的是**请求计数器**，不在 waitFor 里重复点（antd 门户会把进程冻死）。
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

import ReviewCaseComments from "./ReviewCaseComments";
import type { ReviewCaseComment } from "../api/review";

/** 深拷响应体：每次调用现拷一份全新对象图（真 fetch 每次解析出新对象，同引用交两次
 *  会把 React 的 bail-out 吃成假绿）。桩法照 ui/CaseComments.test.tsx。 */
function deepResp(body: unknown): Response {
  return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) } as unknown as Response;
}
/** 状态码用 500 而不是 401：api() 对 401 会顺带把人登出并改 location.hash。 */
function errResp(status: number, code: string, msg: string): Response {
  return { ok: false, status, json: async () => ({ code, message: msg, details: {} }) } as unknown as Response;
}

function comment(over: Partial<ReviewCaseComment> = {}): ReviewCaseComment {
  return { id: "cm1", review_id: "r1", case_id: "c1", parent_id: null,
    content: "这一步的期望值写得太宽",
    reply_user_id: null, reply_user_name: null,
    created_by: "u2", created_by_name: "李四",
    created_at: "2026-12-10T10:00:00+08:00", updated_at: null, children: [], ...over };
}

type Stub = { /** 前 N 次列表请求失败（其余成功）——验「点重试后请求真的再发一次且能救回来」 */
  failFirst?: number; status?: number; items?: ReviewCaseComment[]; total?: number };

/** 评论列表读面的 fetch 桩：GET /case-reviews/r1/cases/c1/comments。
 *  返回 gets 供断请求条数——重试入口的唯一可信证据是「又发了一条」，不是 DOM 闪了一下。 */
function stubFetch(opts: Stub = {}): { gets: string[] } {
  const gets: string[] = [];
  let n = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && /\/case-reviews\/r1\/cases\/c1\/comments/.test(url)) {
      gets.push(url);
      n += 1;
      if (n <= (opts.failFirst ?? 0)) return errResp(opts.status ?? 500, "db_error", "评论服务现在不可用");
      const items = opts.items ?? [];
      return deepResp({ items, total: opts.total ?? items.length });
    }
    return errResp(404, "not_mocked", "not mocked");
  }) as unknown as typeof fetch;
  return { gets };
}

/** canWrite 缺省 false：写区（TextArea + 发表钮）与三态无关，关掉它让 DOM 只剩被测形状。 */
function renderCard(canWrite = false): void {
  render(<ReviewCaseComments projectId="p1" reviewId="r1" caseId="c1" meId="u1" canWrite={canWrite} />);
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

describe("评审用例评论卡的三态", () => {
  it("列表 403（无权限）：画 locked，不摆重试、不摆写区——重试救不回「服务端拒了你」", async () => {
    stubFetch({ status: 403, failFirst: 1 });
    renderCard(true); // 写位给足：403 腿连写区都不该出现在页面上（入口本就不该被点开，兜底）
    const box = await screen.findByTestId("review-case-comments-locked");
    expect(box.textContent).toContain("评论服务现在不可用");
    // locked 腿没有重试钮：403 是权限事实，重试多少次都还是 403
    expect(screen.queryByTestId("review-case-comments-retry")).toBeNull();
    expect(screen.queryByText("重试本卡片")).toBeNull();
    // 也不画「还没有评论」：无权限不是「取到但为空」，两句不同的话
    expect(screen.queryByText("还没有评论")).toBeNull();
    // 标题不报没取到的数
    expect(screen.getByText("评论（—）").textContent).toBe("评论（—）");
    // 写区也不画。这条是变异测试补上的：原来只钉了重试钮与「还没有评论」，
    // 把组件里 `canWrite && !locked` 的 `!locked` 摘掉，上面四条一条都不会红 ——
    // 标题写着「不摆写区」而断言没查写区，就是一句没有守卫的话。
    expect(screen.queryByPlaceholderText("写评论")).toBeNull();
    expect(screen.queryByText("发表评论")).toBeNull();
  });

  it("列表没取到（500）：画 error + 后端原话与重试，不画「还没有评论」；重试真的再发一次并救回来", async () => {
    const { gets } = stubFetch({ failFirst: 1, items: [comment()], total: 1 });
    renderCard();
    const box = await screen.findByTestId("review-case-comments-error");
    expect(box.textContent).toContain("评论服务现在不可用");
    expect(screen.queryByText("还没有评论")).toBeNull();
    expect(screen.getByText("评论（—）").textContent).toBe("评论（—）");
    expect(gets).toHaveLength(1);
    fireEvent.click(screen.getByTestId("review-case-comments-retry"));
    await waitFor(() => expect(gets).toHaveLength(2));
    await screen.findByText("这一步的期望值写得太宽");
    expect(screen.queryByTestId("review-case-comments-error")).toBeNull();
    expect(screen.getByText("评论（1）").textContent).toBe("评论（1）");
  });

  it("取到但是空集：画「还没有评论」（无把手空态，空态里不摆写钮），标题照实报 0", async () => {
    stubFetch({ items: [], total: 0 });
    renderCard(); // canWrite=false：写区缺席，「还没有评论」这一格就是全部——它不许自带写钮
    expect((await screen.findByText("还没有评论")).textContent).toBe("还没有评论");
    expect(screen.queryByTestId("review-case-comments-error")).toBeNull();
    expect(screen.getByText("评论（0）").textContent).toBe("评论（0）");
    // 无把手裁定：评论只能由底部常驻写区产生，空态再摆一个「写第一条评论」就是假门
    expect(screen.queryByRole("button", { name: "发表评论" })).toBeNull();
  });

  it("取到有数据：渲染内容，标题读服务端 total 而不是本地数出来的条数", async () => {
    // total 与 items.length 故意不等：标题若改成本地 items.length，这条当场红。
    stubFetch({ items: [comment()], total: 42 });
    renderCard();
    await screen.findByText("这一步的期望值写得太宽");
    expect(screen.getByText("评论（42）").textContent).toBe("评论（42）");
    expect(screen.queryByText("评论（1）")).toBeNull();
    expect(screen.queryByText("还没有评论")).toBeNull();
  });
});

describe("评审用例评论卡的权限口径", () => {
  it("canWrite=false：不渲染写区，别人的评论不渲染编辑/删除（仅创建人可改）", async () => {
    stubFetch({ items: [comment()], total: 1 }); // created_by=u2，meId=u1：这不是我的评论
    renderCard(false);
    await screen.findByText("这一步的期望值写得太宽");
    expect(screen.queryByRole("button", { name: "发表评论" })).toBeNull();
    expect(screen.queryByRole("button", { name: "编辑" })).toBeNull();
    expect(screen.queryByRole("button", { name: "删除" })).toBeNull();
    expect(screen.queryByRole("button", { name: "回复" })).toBeNull();
  });

  it("canWrite=true 且是我的评论：渲染编辑/删除；别人的评论只给回复", async () => {
    // 两条内容故意不同：findByText 要求唯一，同文两条会当场红（上一轮实测教训）
    const mine = comment({ id: "cm0", created_by: "u1", created_by_name: "张三", content: "这条是我写的评审意见" });
    stubFetch({ items: [mine, comment()], total: 2 });
    renderCard(true);
    await screen.findByText("这条是我写的评审意见");
    // 删除按钮有两枚（两条评论都渲染）：第一条是我的，第二条不是
    const delBtns = screen.getAllByRole("button", { name: "删除" });
    expect(delBtns).toHaveLength(1); // 仅创建人可删：只有 cm0 那枚
    expect(screen.getAllByRole("button", { name: "编辑" })).toHaveLength(1);
    // 回复钮：顶层评论都允许回复（后端只拒 parent.parent_id），两条顶层各一枚
    expect(screen.getAllByRole("button", { name: "回复" })).toHaveLength(2);
    expect(screen.getByRole("button", { name: "发表评论" })).toBeTruthy();
  });
});