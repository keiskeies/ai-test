// /api-quick-debug 快捷调试台（D514）的门面腿：
// ① 缺 api:debug:run → 整页 locked、一条调试请求都不打（§13.0：没权限与加载失败是两句话）；
// ② 有位 → 调试台形状（环境 / 协议 / 调试 / 请求编辑器）画出来，且没调试就没有结果；
// ③ 另存为接口是另一枚位：缺 api:def:create 时那枚钮不渲染（无权限不渲染，不是置灰）；
// ④ 有写位时才谈得上创建：名字没填不发 POST。
// fetch 全 mock 到 client 层；形状照 pages/apiCases.test.tsx。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import ApiQuickDebugPage from "./apiQuickDebug";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
// 有调试位、没有建档位：真实存在「能试通但没资格入库」的角色形状，
// 用它钉「另存为接口」按 api:def:create 决定渲不渲染。
const DEBUG_ONLY = { ...PROJECT, my_perms: ["api:debug:run", "api:def:read"] };
// 两枚位都没有：整页 locked。
const NO_DEBUG = { ...PROJECT, my_perms: ["api:def:read"] };

const RESULT = { run_id: "r1", ok: true, passed: false, status: 200,
  headers: { "content-type": "application/json" }, body_text: "{\"a\":1}",
  truncated: false, body_size: 7, elapsed_ms: 12, error: null, assertions: [],
  extracted: null, env_name: null };

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function stubFetch(): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.endsWith("/api-protocols")) return resp(200, { items: [], batch: "D399" });
    if (url.includes("/api-modules")) {
      return resp(200, { tree: [{ id: "m1", name: "订单", children: [] }], recycled: [] });
    }
    if (url.endsWith("/api-debug")) return resp(200, RESULT);
    if (url.endsWith("/api-definitions")) return resp(200, { id: "d1", version: 1 });
    return resp(200, {});
  }) as unknown as typeof fetch;
}

function callsWith(needle: string): string[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .map((c) => String(c[0])).filter((u) => u.includes(needle));
}

function seed(perms: string[]): void {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: { ...PROJECT, my_perms: perms }, ready: true,
  });
}

beforeEach(() => { cleanup(); localStorage.clear(); stubFetch(); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** 弹窗页脚的确认钮：antd 给两字按钮插字距（渲染成「创 建」），只能去空白后逐字比。 */
function clickOk(): void {
  const btn = Array.from(document.querySelectorAll(".ant-modal-footer button"))
    .find((b) => (b.textContent ?? "").replace(/\s/g, "") === "创建") as HTMLElement;
  fireEvent.click(btn);
}

function renderPage(): void {
  render(<MemoryRouter><ApiQuickDebugPage /></MemoryRouter>);
}

describe("快捷调试台 · 权限门与形状", () => {
  it("缺 api:debug:run：整页 locked，一条调试请求都不打", async () => {
    seed(NO_DEBUG.my_perms);
    renderPage();
    const gate = await screen.findByTestId("quickdebug-no-gate");
    expect(gate.textContent).toContain("缺少 api:debug:run 权限");
    // §13.0 冻结句尾：locked 必须说「刷新不会改变结论」。
    expect(screen.getByTestId("quickdebug-no-gate-body").textContent)
      .toContain("刷新不会改变结论");
    // 不演「加载失败」，也不把调试台的控件画出来。
    expect(gate.textContent).not.toContain("加载失败");
    expect(screen.queryByTestId("qd-debug")).toBeNull();
    expect(callsWith("/api-debug")).toHaveLength(0);
  });

  it("有 api:debug:run：调试台形状画出来，且此时还没有任何结果", async () => {
    seed(DEBUG_ONLY.my_perms);
    renderPage();
    expect(await screen.findByTestId("qd-debug")).toBeTruthy();
    expect(screen.getByTestId("qd-protocol")).toBeTruthy();
    expect(screen.getByTestId("qd-env-select")).toBeTruthy();
    // 方法/URL 是请求编辑器的第一行，钉它说明编辑面真的挂上了（前缀 qd-）。
    expect(screen.getByTestId("qd-url")).toBeTruthy();
    // 未点调试前只有一行提示，没有结果卡里的断言徽标。
    expect(await screen.findByTestId("debug-panel")).toBeTruthy();
    expect(screen.queryByTestId("debug-status")).toBeNull();
    // 这一组位里没有 api:def:create：那枚写档案的钮不该出现。
    expect(screen.queryByTestId("qd-save-as")).toBeNull();
  });

  // D1041：三节纵排对齐 MS 快捷调试。章节标题顺序是版式契约的一部分——
  // 「请求参数」必须落在 URL 行之后、页签之前（不是页面上方重复一枚）。
  it("D1041 三节标题按 基础信息 / 请求参数 / 响应内容 纵排，请求参数在 URL 行之后", async () => {
    seed(DEBUG_ONLY.my_perms);
    renderPage();
    expect(await screen.findByTestId("qd-debug")).toBeTruthy();
    const titles = Array.from(document.querySelectorAll(
      "[data-testid='page-api-quick-debug-body'] .tp-record-editor__pane-title"))
      .map((n) => (n.textContent ?? "").trim());
    expect(titles).toEqual(["基础信息", "请求参数", "响应内容"]);
    expect(screen.getByTestId("qd-tabs-heading").textContent).toBe("请求参数");
    const url = screen.getByTestId("qd-url");
    const head = screen.getByTestId("qd-tabs-heading");
    expect(url.compareDocumentPosition(head) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    // 本章节必须是响应区独立章节（不是请求参数里的最后一个「响应体」页签）。
    expect(screen.getByTestId("qd-resp-body").contains(screen.getByTestId("debug-panel"))).toBe(true);
  });

  it("有 api:def:create：另存为接口出现；名字没填时不发创建请求，填了才发", async () => {
    seed(PROJECT.my_perms);
    renderPage();
    fireEvent.click(await screen.findByTestId("qd-save-as"));
    const name = await screen.findByTestId("qd-save-name");
    // 名字为空 → 拦在本地：一次创建请求都不发（后端的 name min_length 不该由用户去撞）。
    clickOk();
    await waitFor(() => expect(screen.getByTestId("qd-save-name")).toBeTruthy());
    expect(callsWith("/api-definitions")).toHaveLength(0);
    // 填名 + 一个能发出去的 URL → 创建请求发出，且带的是这一页的 protocol。
    fireEvent.change(name, { target: { value: "下单试通" } });
    fireEvent.change(screen.getByTestId("qd-url"), { target: { value: "http://api.local/order/create" } });
    clickOk();
    await waitFor(() => expect(callsWith("/api-definitions")).toHaveLength(1));
    // client.post 把载荷 JSON.stringify 进 fetch 的 init.body，取证要从那里取。
    const init = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .find((c) => String(c[0]).endsWith("/api-definitions"))?.[1] as { body: string };
    const body = JSON.parse(init.body);
    expect(body.name).toBe("下单试通");
    expect(body.protocol).toBe("http");
    // path 只留路径段：主机属于环境，把域名写进 path 会把同一接口按域名存成一堆档案。
    expect(body.path).toBe("/order/create");
    expect(body.method).toBe("GET");
  });
});

