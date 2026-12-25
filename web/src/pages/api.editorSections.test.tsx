// D960：接口编辑页右列分「请求参数 / 响应内容 / 其他信息」三节纵向排（对齐 MS 编辑页）。
// 钉四件事：
// ① 三个章节标题按 MS 顺序出现在右列；旧名「请求定义」不再出现；
// ② 「响应内容」不再是请求参数里的最后一个 Tab（从 RequestEditor Tabs 提出独立成节），
//    但 req-resp-* 的编辑仍然写进 draft.response，保存 PATCH 带 response；
// ③ 新建未保存也有响应内容节（它跟着 draft 走，不依赖接口 id）；
// ④ 用例/调试里复用 RequestEditor 不传 showResponse，仍不画响应内容（存不下）。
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

function mockBackend(rows: ApiDef[]) {
  const calls: { method: string; url: string; body?: string }[] = [];
  const json = (o: unknown) => ({ ok: true, status: 200, json: async () => o }) as unknown as Response;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ method, url, body: init?.body ? String(init.body) : undefined });
    if (url.includes("/relations")) return json({ items: [] });
    if (method === "POST" && /\/api-definitions\?|\/api-definitions$/.test(url)) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      return json(def({ id: "d9", name: String(body.name ?? "新接口"), version: 1 }));
    }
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

describe("D960 编辑页右列三节：请求参数 / 响应内容 / 其他信息", () => {
  it("三个章节标题按 MS 顺序在右列，旧名「请求定义」不再出现", async () => {
    mockBackend([def()]);
    renderPage();
    await openEditorFromRow();
    const pane = screen.getByTestId("api-editor-req");
    const section = pane.closest("section") as HTMLElement;
    const titles = Array.from(section.querySelectorAll(".tp-record-editor__pane-title"))
      .map((n) => n.textContent);
    expect(titles).toEqual(["请求参数", "响应内容", "其他信息"]);
    expect(screen.queryByText("请求定义")).toBeNull();
  });

  it("响应内容从 Tabs 提出成独立章节：请求参数里没有响应内容页签，也没有响应体输入", async () => {
    mockBackend([def()]);
    renderPage();
    await openEditorFromRow();
    const req = screen.getByTestId("api-editor-req");
    expect(within(req).queryByRole("tab", { name: /^响应内容/ })).toBeNull();
    expect(within(req).queryByTestId("req-resp-add")).toBeNull();
    const resp = screen.getByTestId("api-editor-response");
    expect(within(resp).getByRole("tab", { name: "响应头" })).toBeTruthy();
    expect(within(resp).getByRole("tab", { name: "响应体" })).toBeTruthy();
    expect(within(resp).getByRole("tab", { name: "状态码" })).toBeTruthy();
    fireEvent.click(within(resp).getByRole("tab", { name: "状态码" }));
    expect(within(resp).getByTestId("req-resp-add")).toBeTruthy();
  });

  it("新建未保存也画响应内容节，写一条状态码示例 → 保存 POST 的 request.response 带它", async () => {
    const m = mockBackend([def()]);
    renderPage();
    fireEvent.click(await screen.findByTestId("api-new"));
    await screen.findByTestId("api-editor-req");
    const resp = screen.getByTestId("api-editor-response");
    fireEvent.click(within(resp).getByRole("tab", { name: "状态码" }));
    fireEvent.click(screen.getByTestId("req-resp-add"));
    fireEvent.change(screen.getByTestId("req-resp-example-desc-0"), { target: { value: "订单不存在" } });
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "新接口" } });
    fireEvent.change(screen.getByTestId("def-path"), { target: { value: "/new" } });
    // 空白草案（没有 URL）整个 request 不发；先给一条 URL。
    const url = document.querySelector('[data-testid="req-url"]') as HTMLInputElement;
    fireEvent.change(url, { target: { value: "/new" } });
    fireEvent.click(screen.getByTestId("api-save"));
    await waitFor(() => {
      const post = m.calls.find((c) => c.method === "POST" && /\/api-definitions/.test(c.url));
      expect(post).toBeTruthy();
      const body = JSON.parse(post!.body ?? "{}");
      expect(body.request.response.examples[0].status).toBe(200);
      expect(body.request.response.examples[0].description).toBe("订单不存在");
    });
  });
});

describe("D962 详情抽屉不再重复挂「依赖关系」页签", () => {
  it("抽屉页签里没有 detail-tab-relations，也没有依赖关系页签按钮", async () => {
    mockBackend([def()]);
    renderPage();
    fireEvent.click(await screen.findByTestId("api-row"));
    await screen.findByTestId("detail-tab-def");
    expect(screen.queryByTestId("detail-tab-relations")).toBeNull();
    expect(screen.queryByTestId("detail-relations")).toBeNull();
    // 其余页签一个没少，抽屉本身还在。
    for (const id of ["detail-tab-def", "detail-tab-case", "detail-tab-refs", "detail-tab-mock", "detail-tab-changes", "detail-tab-versions"]) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
  });
});
