// D729：接口新增/编辑页的一级页签 API / TEST / CASE / MOCK（对齐 MS 的四格连体页签）。
// D730：编辑态改整页——列表的模块树与页面级 API/CASE 页签让位，关掉回到列表。
// 钉六件事：
// ① 四格同屏、默认 API 激活，API 页里仍是请求定义（不再直接摊着调试面板）；
// ② TEST 页挂调试面板 + 调试后的落库动作；
// ③ CASE 页对已保存接口挂 CaseList；
// ④ MOCK 页对已保存接口挂 ApiMockTab；
// ⑤ 未保存（新建）时 CASE / MOCK 给「保存后再来」的空态，而不是冲一个没有 id 的 fetch；
// ⑥ 未激活的页签不挂载、不发它的请求（切到 CASE 前没有 /api-cases）。
// 切页签只是本页 state：不进 URL、不进脏指纹。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Modal } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ApiPage from "./api";
import { useAuth } from "../auth/store";
import type { ApiDef } from "../api/api";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const REQ = {
  method: "GET", url: "/order/list", params: [], headers: [],
  body: { type: "none" }, auth: { type: "none" }, timeout_ms: 10000, assertions: [],
};

function def(over: Partial<ApiDef> = {}): ApiDef {
  return {
    id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "GET",
    path: "/order/list", request: REQ as never, status: "complete", version: 1,
    owner_id: null, project_public: true, description: null, tags: [], ...over,
  };
}

const DEBUG_OK = {
  run_id: "r1", ok: true, passed: true, status: 200, headers: {}, body_text: "{}",
  truncated: false, body_size: 2, elapsed_ms: 5, error: null, assertions: [], env_name: "默认",
};

/** 记录每个 GET 的路径；返回成功形状（写端点回定义对象，免得 persistDefinition 读不到 version）。 */
function mockBackend(rows: ApiDef[]) {
  const calls: string[] = [];
  const json = (o: unknown) => ({ ok: true, status: 200, json: async () => o }) as unknown as Response;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(method + " " + url);
    if (method === "POST" && /\/api-debug\b/.test(url)) return json(DEBUG_OK);
    if (method === "POST" && /\/api-definitions\?|\/api-definitions$/.test(url)) return json(def({ id: "d9" }));
    // D741：编辑页顶栏「变更记录」打开的流水读这个端点，给合法空形状，别落进列表分支。
    if (url.includes("/changes")) return json({ items: [], total: 0 });
    if (method === "PATCH" && /\/api-definitions\/[^/?]/.test(url)) return json(def({ version: 2 }));
    if (url.includes("/api-cases")) return json({ items: [], next_cursor: null });
    if (url.includes("/api-modules")) return json({ tree: [], recycled: [] });
    if (url.includes("/api-protocols")) {
      return json({ items: [{ value: "http", label: "HTTP/HTTPS", enabled: true, batch: "已支持" }], batch: "D399" });
    }
    if (url.includes("/mock-rules-by-definition")) return json({ items: [], next_cursor: null });
    if (url.includes("/mock-services")) return json({ items: [], next_cursor: null });
    if (url.includes("/api-definitions")) return json({ items: rows, next_cursor: null, total: rows.length });
    return json({ items: [], next_cursor: null, tree: [], recycled: [], scopes: {} });
  }) as unknown as typeof fetch;
  return { calls };
}

function renderPage() {
  render(<MemoryRouter><ApiPage /></MemoryRouter>);
}

async function openEditorFromRow(): Promise<void> {
  fireEvent.click(await screen.findByTestId("api-row"));
  fireEvent.click(await screen.findByTestId("detail-edit"));
  await screen.findByTestId("def-name");
}

const tab = (k: string) => screen.getByTestId("api-editor-tab-" + k);

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});
afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe("D729 接口编辑页四个一级页签", () => {
  it("四格同屏、默认 API；切 TEST 才挂调试面板，切回来请求定义还在", async () => {
    mockBackend([def()]);
    renderPage();
    fireEvent.click(await screen.findByTestId("api-new"));
    await screen.findByTestId("api-editor-req");

    const bar = screen.getByTestId("api-editor-tabs");
    const tabs = within(bar).getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(["API", "TEST", "CASE", "MOCK"]);
    expect(tab("api").getAttribute("aria-selected")).toBe("true");
    expect(tab("test").getAttribute("aria-selected")).toBe("false");
    // 默认 API：请求定义在，调试面板不在（不抢上半屏）
    expect(screen.getByTestId("api-editor-req")).not.toBeNull();
    expect(screen.queryByTestId("debug-panel")).toBeNull();

    fireEvent.click(tab("test"));
    await screen.findByTestId("api-editor-test");
    expect(screen.getByTestId("debug-panel")).not.toBeNull();
    expect(screen.queryByTestId("api-editor-req")).toBeNull();
    expect(tab("test").getAttribute("aria-selected")).toBe("true");

    fireEvent.click(tab("api"));
    await screen.findByTestId("api-editor-req");
    expect(screen.queryByTestId("debug-panel")).toBeNull();
  });

  it("新建未保存：CASE / MOCK 给保存后的空态，不冲没有 id 的请求", async () => {
    const m = mockBackend([def()]);
    renderPage();
    fireEvent.click(await screen.findByTestId("api-new"));
    await screen.findByTestId("api-editor-req");
    const before = m.calls.length;

    fireEvent.click(tab("case"));
    await screen.findByTestId("api-editor-cases-empty");
    expect(screen.getByTestId("api-editor-cases-empty-state")).not.toBeNull();
    expect(screen.queryByTestId("case-panel")).toBeNull();

    fireEvent.click(tab("mock"));
    await screen.findByTestId("api-editor-mock-empty");
    expect(screen.getByTestId("api-editor-mock-empty-state")).not.toBeNull();
    expect(screen.queryByTestId("apimock-tab")).toBeNull();

    // 新建空态只画话、不替用户发 CASE / MOCK 的读请求
    const after = m.calls.slice(before);
    expect(after.filter((c) => c.includes("/api-cases"))).toHaveLength(0);
    expect(after.filter((c) => c.includes("mock-rules-by-definition"))).toHaveLength(0);
  });

  it("已保存接口：CASE 挂 CaseList、MOCK 挂 ApiMockTab，未激活前不拉它们的数据", async () => {
    const m = mockBackend([def()]);
    renderPage();
    await openEditorFromRow();
    expect(screen.queryByTestId("case-panel")).toBeNull();
    expect(screen.queryByTestId("apimock-tab")).toBeNull();
    expect(m.calls.filter((c) => c.includes("/api-cases"))).toHaveLength(0);

    fireEvent.click(tab("case"));
    await screen.findByTestId("api-editor-cases");
    expect((await screen.findByTestId("case-panel")).parentElement).not.toBeNull();
    await waitFor(() => expect(m.calls.some((c) => c.includes("/api-cases"))).toBe(true));

    fireEvent.click(tab("mock"));
    await screen.findByTestId("api-editor-mock");
    expect(await screen.findByTestId("apimock-tab")).not.toBeNull();
    expect(screen.queryByTestId("apimock-no-gate")).toBeNull();
  });

  it("切页签不丢草稿：在 API 改 URL → 看 TEST → 回 API，值还在", async () => {
    mockBackend([def()]);
    renderPage();
    fireEvent.click(await screen.findByTestId("api-new"));
    await screen.findByTestId("api-editor-req");
    const name = await screen.findByTestId("def-name");
    fireEvent.change(name, { target: { value: "还没保存的接口" } });
    const url = document.querySelector('[data-testid="req-url"]') as HTMLInputElement;
    fireEvent.change(url, { target: { value: "/order/new" } });
    fireEvent.click(tab("test"));
    await screen.findByTestId("api-editor-test");
    fireEvent.click(tab("api"));
    await screen.findByTestId("api-editor-req");
    expect((screen.getByTestId("def-name") as HTMLInputElement).value).toBe("还没保存的接口");
    expect((document.querySelector('[data-testid="req-url"]') as HTMLInputElement).value).toBe("/order/new");
  });

  it("调试成功自动翻到 TEST：响应与被调用的落库动作就在眼前", async () => {
    mockBackend([def()]);
    renderPage();
    await openEditorFromRow();
    fireEvent.click(await screen.findByTestId("api-debug"));
    await screen.findByTestId("debug-act-row", {}, { timeout: 3000 });
    expect(tab("test").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("api-editor-test")).not.toBeNull();
  });
});

describe("D730 编辑整页态", () => {
  it("编辑既有接口是整页：模块树与页面级页签都不在，工作区挂在 page-api 里，关掉回列表", async () => {
    mockBackend([def()]);
    renderPage();
    await screen.findByTestId("api-row");
    expect(screen.queryByTestId("module-tree")).not.toBeNull();
    await openEditorFromRow();
    const page = screen.getByTestId("api-editor-page");
    expect(page.closest('[data-testid="page-api"]')).not.toBeNull();
    expect(screen.queryByTestId("api-view-tabs")).toBeNull();
    expect(screen.queryByTestId("module-tree")).toBeNull();
    expect(screen.queryByTestId("api-case-view-wrap")).toBeNull();
    expect(screen.queryByTestId("api-row")).toBeNull();
    expect(screen.getByTestId("api-editor-tabs")).not.toBeNull();
    // 没改过：× 直接关，回到列表（不弹确认）
    fireEvent.click(screen.getByTestId("api-editor-close"));
    await screen.findByTestId("api-view-tabs");
    await screen.findByTestId("module-tree");
    expect(screen.queryByTestId("api-editor-page")).toBeNull();
    expect(document.querySelector(".ant-modal-confirm")).toBeNull();
  });

  it("新建接口也是整页：四页签与左侧基本信息都在，不画模块树", async () => {
    mockBackend([def()]);
    renderPage();
    fireEvent.click(await screen.findByTestId("api-new"));
    await screen.findByTestId("api-editor-req");
    expect(screen.getByTestId("api-editor-page").closest('[data-testid="page-api"]')).not.toBeNull();
    expect(screen.getByTestId("api-editor-side")).not.toBeNull();
    expect(screen.getByTestId("api-editor-tabs")).not.toBeNull();
    expect(screen.queryByTestId("api-view-tabs")).toBeNull();
    expect(screen.queryByTestId("module-tree")).toBeNull();
  });
});

// D741：右列顶行对齐 MS 编辑页——四格页签在左，变更记录 + 保存贴右同一行；左栏只留「基本信息」。
describe("D741 编辑页右列顶行：页签 + 变更记录 + 保存同一行", () => {
  it("已保存接口：顶行里同时有页签、变更记录、保存；点变更记录开弹窗并读该接口的流水", async () => {
    const m = mockBackend([def()]);
    renderPage();
    await openEditorFromRow();
    const bar = screen.getByTestId("api-editor-mainbar");
    expect(within(bar).getByTestId("api-editor-tabs")).not.toBeNull();
    expect(within(bar).getByTestId("api-editor-changes")).not.toBeNull();
    expect(within(bar).getByTestId("api-save")).not.toBeNull();
    // 旧的大标题与左栏副标题都不在了；基本信息还在左栏里
    expect(document.querySelector(".tp-editor-page__title")).toBeNull();
    const side = screen.getByTestId("api-editor-side");
    expect(within(side).getByText("基本信息")).not.toBeNull();
    expect(side.textContent).not.toContain("接口在列表与详情里展示的档案");

    fireEvent.click(within(bar).getByTestId("api-editor-changes"));
    await screen.findByTestId("detail-changes-empty", {}, { timeout: 3000 });
    expect(m.calls.some((c) => c.includes("/api-definitions/d1/changes"))).toBe(true);
  });

  it("新建还没入库：没有可读的流水，不渲染变更记录入口；保存仍在顶行", async () => {
    mockBackend([def()]);
    renderPage();
    fireEvent.click(await screen.findByTestId("api-new"));
    await screen.findByTestId("api-editor-req");
    const bar = screen.getByTestId("api-editor-mainbar");
    expect(within(bar).queryByTestId("api-editor-changes")).toBeNull();
    expect(within(bar).getByTestId("api-save")).not.toBeNull();
  });
});

// D1502：MS 编辑页顶部只有一行（左四格页签、右动作）。本地原先多出一条 .tp-editor-page__bar
// （调试 / 保存并同步 / ×，独立占 53px 高），这一组并进 mainbar 右端；按钮与 testid 一个不少。
describe("D1502 编辑页动作并进 mainbar 那一行（不再有独立操作条）", () => {
  it("已保存接口：调试 / 保存并同步 / 关闭 都在 mainbar 里，整页没有独立的 __bar", async () => {
    mockBackend([def()]);
    renderPage();
    await openEditorFromRow();
    const bar = screen.getByTestId("api-editor-mainbar");
    expect(within(bar).getByTestId("api-debug")).not.toBeNull();
    expect(within(bar).getByTestId("api-save-sync")).not.toBeNull();
    expect(within(bar).getByTestId("api-editor-close")).not.toBeNull();
    // 原来那条独立的动作条整块不在了（tp-editor-page__bar 仍归性能用例编辑页用，别动它的 CSS）
    expect(document.querySelector(".tp-editor-page__bar")).toBeNull();
    // 旧位置的那个 Space 也不在了：动作组只有 mainbar 里这一份
    expect(document.querySelector(".tp-editor-page__actions")).toBeNull();
  });

  it("新建接口：没有变更记录，但调试 / 保存并同步 / 关闭 仍在 mainbar 里", async () => {
    mockBackend([def()]);
    renderPage();
    fireEvent.click(await screen.findByTestId("api-new"));
    await screen.findByTestId("api-editor-req");
    const bar = screen.getByTestId("api-editor-mainbar");
    expect(within(bar).queryByTestId("api-editor-changes")).toBeNull();
    expect(within(bar).getByTestId("api-debug")).not.toBeNull();
    expect(within(bar).getByTestId("api-save-sync")).not.toBeNull();
    expect(within(bar).getByTestId("api-editor-close")).not.toBeNull();
  });
});