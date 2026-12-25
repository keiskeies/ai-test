// D863：接口编辑页右列在「请求定义」下方新增「其他信息」章节，把详情抽屉里已有的
// ApiRelationsTab（D505）搬进编辑页——对齐 MS 编辑页「其他信息 → 依赖关系」。
// 钉四件事：
// ① 已保存接口进编辑页 → 章节标题「其他信息」在、挂的是同一个 detail-relations 组件；
// ② 它的两次清单请求真的发到了（direction=PRE / POST + project_id），且带可编辑把手；
// ③ 新建未保存 → 「保存接口后…」空态，不冲没有 id 的接口发 relations 请求；
// ④ 保存成功后当场从空态切到依赖清单（editingDef 从 null 变出来），不是必须重进页面。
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

/** 记录每个请求；relations 单独分流回 {items:[]}，别落进 /api-definitions 的列表分支。 */
function mockBackend(rows: ApiDef[]) {
  const calls: string[] = [];
  const json = (o: unknown) => ({ ok: true, status: 200, json: async () => o }) as unknown as Response;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(method + " " + url);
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

const relationCalls = (calls: string[]) => calls.filter((c) => c.includes("/relations"));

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

describe("D863 编辑页「其他信息」章节", () => {
  it("已保存接口：章节在，挂的是依赖关系组件，PRE/POST 两次清单请求都带 project_id", async () => {
    const m = mockBackend([def()]);
    renderPage();
    await openEditorFromRow();
    const other = await screen.findByTestId("api-editor-other");
    expect(screen.getByText("其他信息")).not.toBeNull();
    expect(within(other).getByTestId("detail-relations")).not.toBeNull();
    expect(within(other).getByTestId("api-relation-hint")).not.toBeNull();
    await waitFor(() => expect(relationCalls(m.calls).length).toBeGreaterThanOrEqual(2));
    const rels = relationCalls(m.calls);
    expect(rels.some((c) => c.includes("/api-definitions/d1/relations") && c.includes("project_id=p1")
      && c.includes("direction=PRE"))).toBe(true);
    expect(rels.some((c) => c.includes("/api-definitions/d1/relations") && c.includes("project_id=p1")
      && c.includes("direction=POST"))).toBe(true);
    // 有 api:def:update 时依赖清单给可编辑的添加钮（未保存态不给，见下一条）
    expect(within(other).getByTestId("api-relation-add")).not.toBeNull();
  });

  it("新建未保存：章节显示「保存接口后…」空态，不挂依赖组件、不发 relations 请求", async () => {
    const m = mockBackend([def()]);
    renderPage();
    fireEvent.click(await screen.findByTestId("api-new"));
    await screen.findByTestId("api-editor-req");
    const other = screen.getByTestId("api-editor-other");
    expect(within(other).getByTestId("api-editor-other-empty")).not.toBeNull();
    expect(within(other).getByText("保存接口后，就能在这里维护依赖关系")).not.toBeNull();
    expect(within(other).queryByTestId("detail-relations")).toBeNull();
    expect(relationCalls(m.calls)).toHaveLength(0);
    // 空态给的是真的保存动作，不是指路文案
    expect(within(other).getByRole("button", { name: "保存当前接口" })).not.toBeNull();
  });

  it("保存新建接口后当场切到依赖清单：空态退场、开始按新 id 拉关系", async () => {
    const m = mockBackend([def()]);
    renderPage();
    fireEvent.click(await screen.findByTestId("api-new"));
    await screen.findByTestId("api-editor-req");
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "新接口" } });
    fireEvent.change(screen.getByTestId("def-path"), { target: { value: "/new" } });
    const other = screen.getByTestId("api-editor-other");
    fireEvent.click(within(other).getByRole("button", { name: "保存当前接口" }));
    await waitFor(() => expect(screen.queryByTestId("api-editor-other-empty")).toBeNull());
    expect(within(other).getByTestId("detail-relations")).not.toBeNull();
    await waitFor(() => expect(relationCalls(m.calls).some(
      (c) => c.includes("/api-definitions/d9/relations") && c.includes("direction=PRE"))).toBe(true));
  });
});
