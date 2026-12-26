// 功能用例评论卡（ui/CaseComments.tsx）的三态门——本卡此前零测试。
//
// 钉的是修掉的那条缺陷：列表请求失败曾被 `catch { setItems([]); setTotal(0); }` 吞掉，
// 于是「没取到」画成了「还没有评论」+ 标题「评论（0）」，一句话谎报了两个事实
// （CLAUDE.md 口径纪律：没取到 = error + 重试；取到但为空 = 说明怎么创建；
//  拿不到总数不画数字）。三态各钉一条，不铺量。
//
// 文件名必须带 .test.tsx：vitest.config.ts 只把 *.test.tsx 交给 jsdom，
// *.test.ts 骑在 node 环境上，render() 会当场炸。
//
// 本仓没装 @testing-library/jest-dom，只能用 expect(el.textContent).toContain(...) /
// toBeNull()；点重试后等的是**请求计数器**，不是「在 waitFor 里反复点同一个钮」
// （antd 门户会把进程冻死，见 src/test.setup.ts 文件头）。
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

import CaseComments from "./CaseComments";
import type { CaseComment } from "../api/functional";

/** 深拷响应体：每次调用现拷一份全新对象图（真 fetch 每次解析出新对象，同引用交两次
 *  会把 React 的 bail-out 吃成假绿）。桩法照 ui/PlanPickerModal.test.tsx。 */
function deepResp(body: unknown): Response {
  return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(body)) } as unknown as Response;
}
/** 状态码用 500 而不是 401：api() 对 401 会顺带把人登出并改 location.hash，
 *  那是另一条契约（api/client.test.ts 管），会盖住本卡要量的形状。 */
function errResp(status: number, code: string, msg: string): Response {
  return { ok: false, status, json: async () => ({ code, message: msg, details: {} }) } as unknown as Response;
}

function comment(over: Partial<CaseComment> = {}): CaseComment {
  return { id: "cm1", case_id: "c1", parent_id: null, content: "这一步的期望值写得太宽",
    reply_user_id: null, reply_user_name: null,
    created_by: "u2", created_by_name: "李四",
    created_at: "2026-12-10T10:00:00+08:00", updated_at: null, children: [], ...over };
}

type Stub = { /** 前 N 次列表请求失败（其余成功）——用来验「点重试后请求真的再发一次且能救回来」 */
  failFirst?: number; items?: CaseComment[]; total?: number };

/** 评论列表读面的 fetch 桩：GET /functional-cases/c1/comments。
 *  返回 gets 供断请求条数——重试入口的唯一可信证据是「又发了一条」，不是 DOM 闪了一下。 */
function stubFetch(opts: Stub = {}): { gets: string[] } {
  const gets: string[] = [];
  let n = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "GET" && /\/functional-cases\/c1\/comments/.test(url)) {
      gets.push(url);
      n += 1;
      if (n <= (opts.failFirst ?? 0)) return errResp(500, "db_error", "评论服务现在不可用");
      const items = opts.items ?? [];
      return deepResp({ items, total: opts.total ?? items.length });
    }
    return errResp(404, "not_mocked", "not mocked");
  }) as unknown as typeof fetch;
  return { gets };
}

/** canWrite 一律 false：写区（TextArea + 发表钮）与三态无关，关掉它让 DOM 只剩被测形状。 */
function renderCard(): void {
  render(<CaseComments projectId="p1" caseId="c1" meId="u1" canWrite={false} />);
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

describe("功能用例评论卡的三态", () => {
  it("列表没取到：画 error + 后端原话与重试，不画「还没有评论」，标题不报没取到的数", async () => {
    const { gets } = stubFetch({ failFirst: 1, items: [comment()], total: 1 });
    renderCard();
    const box = await screen.findByTestId("case-comments-error");
    // 后端原话直接进 title，不被「加载失败，请重试」这种套话覆盖
    expect(box.textContent).toContain("评论服务现在不可用");
    // 失败不等于没有：那句「还没有评论」连带「去写第一条」的暗示都不许出现
    expect(screen.queryByText("还没有评论")).toBeNull();
    // 总数没取到 → 画 — ，画「评论（0）」就是报出一个没取到的数字
    expect(screen.getByText("评论（—）").textContent).toBe("评论（—）");
    expect(screen.queryByText("评论（0）")).toBeNull();
    expect(gets).toHaveLength(1);

    // 重试要真的再 load() 一次并把状态救回来（点一次 → 等计数器，不在 waitFor 里重复点）
    fireEvent.click(screen.getByTestId("case-comments-retry"));
    await waitFor(() => expect(gets).toHaveLength(2));
    await screen.findByText("这一步的期望值写得太宽");
    expect(screen.queryByTestId("case-comments-error")).toBeNull();
    // 取到之后标题换回数字：— 只是「没取到」那一格的画法，不是这一卡的常驻文案
    expect(screen.getByText("评论（1）").textContent).toBe("评论（1）");
    expect(screen.queryByText("评论（—）")).toBeNull();
  });

  it("取到但是空集：这才轮到「还没有评论」，且不画 error", async () => {
    stubFetch({ items: [], total: 0 });
    renderCard();
    expect((await screen.findByText("还没有评论")).textContent).toBe("还没有评论");
    expect(screen.queryByTestId("case-comments-error")).toBeNull();
    // 空集是取到的事实，总数就该照实报 0（与失败态的 — 是两句话）
    expect(screen.getByText("评论（0）").textContent).toBe("评论（0）");
  });

  it("取到有数据：渲染内容，标题读服务端 total 而不是本地数出来的条数", async () => {
    // total 与 items.length 故意不等（分页下这就是常态）：标题若改成本地 items.length，
    // 这条当场红——「共 N 条」类口径的既有约定是 N 来自服务端 total。
    stubFetch({ items: [comment()], total: 42 });
    renderCard();
    await screen.findByText("这一步的期望值写得太宽");
    expect(screen.getByText("评论（42）").textContent).toBe("评论（42）");
    expect(screen.queryByText("评论（1）")).toBeNull();
    expect(screen.queryByTestId("case-comments-error")).toBeNull();
    expect(screen.queryByText("还没有评论")).toBeNull();
  });

  it("D1063 角标计数回填：失败报 null，重试成功报服务端 total（含回复）", async () => {
    const onCount = vi.fn();
    const { gets } = stubFetch({ failFirst: 1, items: [comment()], total: 3 });
    render(<CaseComments projectId="p1" caseId="c1" meId="u1" canWrite={false} onCount={onCount} />);
    await screen.findByTestId("case-comments-error");
    expect(onCount).toHaveBeenLastCalledWith(null);
    fireEvent.click(screen.getByTestId("case-comments-retry"));
    await waitFor(() => expect(gets).toHaveLength(2));
    await screen.findByText("这一步的期望值写得太宽");
    await waitFor(() => expect(onCount).toHaveBeenLastCalledWith(3));
  });
});
