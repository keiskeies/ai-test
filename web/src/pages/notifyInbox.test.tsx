// 消息中心页（D329，审计 A1）：列表 + 三个写操作 + 与顶栏铃铛共用一份未读数。
//
// 为什么值得单独一份文件：这一页是「出站订阅」变成「入站收件」之后第一个用户能看见的东西。
// 后端把行写对了但页面把未读数自己另存一份，用户看到的就是「列表说读完了、铃铛还亮着」——
// 这类洞在渲染测试里通常表现为一堆恒绿断言，所以下面每条都断言**请求真的发出**或
// **store 里的数真的变了**，而不是只断言屏幕上有个字。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import NotifyInboxPage from "./notifyInbox";
import { useInbox } from "../shared/inboxStore";
import { message } from "antd";

const MSG = {
  id: "n1", project_id: "p1", object_type: "DEFECT", event: "STATUS_CHANGED",
  objects: [{ id: "d1", name: "登录接口 500" }],
  operator_id: "u2", operator_name: "张三", status: "UNREAD",
  created_at: "2026-11-28T10:00:00+08:00",
};

const calls: { url: string; method: string }[] = [];
let listFails = false;
// 列表 mock 返回的行：默认一条 DEFECT；个别用例换成 API_CASE 行（今天没有发射方会发它，
// 但页面必须诚实接住——D615 裁定 2 的「取到但没有页面」那句话就是为这种行准备的）。
let listItems: unknown[] = [MSG];
// D-6 三腿之一：403（会话级拒绝）与 500（服务没就绪）各走各的句子，不许互演。
let listDenied = false;

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

/** 列表请求（带 query）与未读数请求（/unread-count）都以 /notify-inbox 开头，分开认。 */
function listCalls(): string[] {
  return calls.filter((c) => /\/notify-inbox\?/.test(c.url)).map((c) => c.url);
}

beforeEach(() => {
  calls.length = 0;
  listFails = false;
  listDenied = false;
  listItems = [MSG];
  localStorage.clear();
  // 钉「点消息落空时说了哪句话」要用：antd message 是模块级单例，逐用例清掉 spies 与在途 toast。
  message.destroy?.();
  vi.spyOn(message, "info");
  // store 是模块级 zustand 单例：不清就跨用例串味（未读数会带着上一条的数进来）。
  useInbox.setState({ unread: 0 });
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    if (/\/notify-inbox\/unread-count/.test(url)) return resp(200, { unread: 3 });
    if (/\/notify-inbox\?/.test(url) && method === "GET") {
      if (listDenied) return resp(403, { code: "forbidden", message: "无权访问" });
      if (listFails) return resp(500, { code: "boom", message: "服务未就绪" });
      return resp(200, { items: listItems, total: listItems.length, page: 1, size: 20 });
    }
    // count 故意回 1：read-all 是「先更新再重算」，并发到达的新消息会留在未读里。
    // 若实现写死 setUnread(0)（不信后端），下面那条断言就红——这是它存在的全部理由。
    if (/\/notify-inbox\/read-all$/.test(url) && method === "POST") return resp(200, { count: 1 });
    if (/\/notify-inbox\/n1\/read$/.test(url) && method === "POST") return resp(200, { count: 2 });
    if (/\/notify-inbox\/n1$/.test(url) && method === "DELETE") return resp(200, { count: 2 });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
});
afterEach(cleanup);

function renderPage(): void {
  render(
    <MemoryRouter initialEntries={["/messages"]}>
      <Routes>
        <Route path="/messages" element={<NotifyInboxPage />} />
        <Route path="/defects/:id" element={<div data-testid="route-defect">缺陷详情</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("消息中心", () => {
  it("默认按未读拉列表并渲染拼装文案", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("张三 · 状态变化 · 登录接口 500")).toBeTruthy());
    expect(listCalls()[0]).toContain("status=UNREAD");
  });

  it("切页签会带上新状态重新拉（本地过滤＝切过去看不到已读的行）", async () => {
    renderPage();
    await waitFor(() => expect(listCalls().length).toBe(1));
    // 「已读」既是页签名也是未读行的主操作文字，必须按角色取页签，否则撞两个元素。
    fireEvent.click(screen.getByRole("tab", { name: "已读" }));
    await waitFor(() => {
      const last = listCalls()[listCalls().length - 1];
      expect(last).toContain("status=READ");
    });
    fireEvent.click(screen.getByRole("tab", { name: "全部" }));
    await waitFor(() => {
      const last = listCalls()[listCalls().length - 1];
      expect(last).not.toContain("status=");
    });
  });

  it("标已读：发请求 + 用后端回的数改铃铛 + 重拉列表", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("inbox-read-n1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("inbox-read-n1"));
    await waitFor(() => {
      expect(calls.some((c) => c.method === "POST" && /\/notify-inbox\/n1\/read$/.test(c.url))).toBe(true);
    });
    // 后端 mock 回 count=2：必须是这个数，不是本地 3-1=2 蒙对（换一个回 0 的用例就能分辨）。
    await waitFor(() => expect(useInbox.getState().unread).toBe(2));
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(1));
  });

  it("点消息：标已读并跳到对象详情（不是开新标签、不是只标读不跳）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("inbox-open-n1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("inbox-open-n1"));
    await waitFor(() => expect(screen.getByTestId("route-defect")).toBeTruthy());
    expect(calls.some((c) => c.method === "POST" && /\/notify-inbox\/n1\/read$/.test(c.url))).toBe(true);
  });

  // ———— D615（lead 裁定 2）：深链落空时，页面必须说清「取到但没有页面」而不是甩一句「点不动」。
  it("点 API_CASE 消息：落 no_route，页面说「还没有对应的详情页面」而不是「没有可跳转的对象」", async () => {
    // API_CASE 今天没有发射方（站内信实际不会出现这类行），但页面必须诚实接住：表里 API_CASE:null
    // ⇒ deepLinkMissReason 判 no_route ⇒ 这句实话。若实现把三种 null 都甩同一句「点不动」，这条红。
    listItems = [{ ...MSG, id: "n2", object_type: "API_CASE",
      objects: [{ id: "ac1", name: "接口用例 AC" }] }];
    renderPage();
    await waitFor(() => expect(screen.getByTestId("inbox-open-n2")).toBeTruthy());
    fireEvent.click(screen.getByTestId("inbox-open-n2"));
    await waitFor(() => expect(message.info).toHaveBeenCalledWith("这类消息还没有对应的详情页面"));
    // 不许同时冒「没有可跳转的对象」（那是 no_object 的话，用在这里就是撒谎）。
    expect(message.info).not.toHaveBeenCalledWith("这条消息没有可跳转的对象");
  });

  it("删除：走 DELETE 同一个 id，不是标已读", async () => {
    renderPage();
    // 删除住在 ⋯ 菜单里（行操作 = 已读 + ⋯），先展开再点。
    await waitFor(() => expect(screen.getByTestId("inbox-row-actions-more")).toBeTruthy());
    fireEvent.click(screen.getByTestId("inbox-row-actions-more"));
    await waitFor(() => expect(screen.getByTestId("inbox-del-n1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("inbox-del-n1"));
    await waitFor(() => {
      expect(calls.some((c) => c.method === "DELETE" && /\/notify-inbox\/n1$/.test(c.url))).toBe(true);
    });
    await waitFor(() => expect(useInbox.getState().unread).toBe(2));
  });

  it("全部已读：只发一次 read-all，未读用后端回的数（不是写死 0）", async () => {
    // 预置 5，后端回 1（见上面 mock 的注释）：界面必须是 1。
    // 「0 起步 + 后端回 0」两种实现都绿，所以两个数都得避开 0。
    useInbox.setState({ unread: 5 });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("inbox-read-all")).toBeTruthy());
    fireEvent.click(screen.getByTestId("inbox-read-all"));
    await waitFor(() => expect(useInbox.getState().unread).toBe(1));
    // 数请求要在「未读数已落地」之后再放几个宏任务：两次 read-all 是串行 await，
    // 点击后立刻数只会看到 1 条 —— 重复发请求的变异就溜过去了。
    // 本组件不发 unread-count 请求（未读数来自写接口返回值），所以不能拿列表请求数当哨兵。
    for (let i = 0; i < 4; i += 1) await new Promise((r) => setTimeout(r, 0));
    expect(calls.filter((c) => /\/notify-inbox\/read-all$/.test(c.url)).length).toBe(1);
  });

  it("列表拉失败要说出来，不许静默画一张空表", async () => {
    listFails = true;
    renderPage();
    // 认页面自己的 Alert（data-testid），不认 toast 文案：toast 是 client.ts 对所有
    // 非 silent 请求的兜底，断言它的文案只能证明「请求失败过」，证不出这一页说了话。
    await waitFor(() => expect(screen.getByTestId("inbox-error")).toBeTruthy());
    expect(screen.getByTestId("inbox-error").textContent).toContain("服务未就绪");
    expect(screen.queryByText("张三 · 状态变化 · 登录接口 500")).toBeNull();
    // 重试按钮不是装饰：点下去要真的再发一次列表请求
    const before = listCalls().length;
    fireEvent.click(screen.getByTestId("inbox-retry"));
    await waitFor(() => expect(listCalls().length).toBeGreaterThan(before));
    // §13.0 互斥半边：5xx 是「没取到」，不许画成权限句（locked 那一支不存在）。
    expect(screen.queryByTestId("inbox-denied")).toBeNull();
  });

  it("403 画 locked（会话级拒绝），不画「加载失败 + 重试」的假把手", async () => {
    listDenied = true;
    renderPage();
    await waitFor(() => expect(screen.getByTestId("inbox-denied")).toBeTruthy());
    const body = screen.getByTestId("inbox-denied-body");
    // 诚实口径：收件箱没有项目权限位可缺（auth:self + receiver），句子要说清成因是会话级；
    // 「刷新不会改变结论」是 locked 族的冻结句尾（apiHome/CaseList 同族）。
    expect(body.textContent).toContain("刷新不会改变结论");
    // 两条句子互演不得：error Alert 与重试把手都不许出现在 locked 屏上。
    expect(screen.queryByTestId("inbox-error")).toBeNull();
    expect(screen.queryByTestId("inbox-retry")).toBeNull();
    // 表格整体下架：页签/表格锚点都不在。
    expect(screen.queryByTestId("inbox-table")).toBeNull();
  });
});

// D-快捷搜索：打字零请求，Enter 才带 keyword（服务端搜对象名/操作人）；清空即撤词。
describe("消息中心 · 快捷搜索", () => {
  it("Enter 后列表请求带 keyword；清空后不再带这个参数", async () => {
    renderPage();
    await screen.findByText(/登录接口 500/);
    const box = screen.getByTestId("inbox-search");
    const n0 = listCalls().length;
    fireEvent.change(box, { target: { value: " 登录 " } });
    expect(listCalls().length).toBe(n0);          // 打字零请求
    fireEvent.keyDown(box, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    await waitFor(() => expect(new URL(listCalls().at(-1)!, "http://x").searchParams.get("keyword"))
      .toBe("登录"));
    fireEvent.change(box, { target: { value: "" } });
    await waitFor(() => expect(new URL(listCalls().at(-1)!, "http://x").searchParams.has("keyword"))
      .toBe(false));
  });
});
