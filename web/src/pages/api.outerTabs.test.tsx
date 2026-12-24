// D731：接口定义页恢复 MeterSphere 的外层多标签页——「接口列表」常驻 + 每条接口一枚
// 「编辑接口-<名>」tab + ＋ 下拉（新建接口 / 快捷调试 / 关闭全部标签页）。
// 列表 tab 里保留 API / CASE / 文档 三格分段，文档从抽屉改成页内 pane；
// 编辑 tab 里仍是 D730 的整页编辑器（左基本信息 + 右 API/TEST/CASE/MOCK 四页签）。
// 钉六件事：
// ① 初始只有不可关的「接口列表」；＋ 菜单三项齐全，点新建开一枚编辑 tab；
// ② 两枚编辑 tab 切换不丢草稿，同 defId 再开复用不叠 tab；
// ③ 干净关闭不弹确认，脏关闭先问（继续编辑 / 放弃修改）；
// ④ 关闭全部（干净直关 / 脏先确认）；
// ⑤ 保存后 tab 标题更新、新建 tab 回填 defId，再开不叠 tab；
// ⑥ API / CASE / 文档 分段切换与权限门；编辑态三连隐藏但外层 tab 条仍在。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { Modal } from "antd";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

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

/** 记录请求；写端点按请求里的 name/path 回一条完整的定义（PATCH 换 version=2）。 */
function mockBackend(rows: ApiDef[]) {
  const calls: string[] = [];
  const json = (o: unknown) => ({ ok: true, status: 200, json: async () => o }) as unknown as Response;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push(method + " " + url);
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    if (method === "POST" && /\/api-debug\b/.test(url)) {
      return json({ run_id: "r1", ok: true, passed: true, status: 200, headers: {},
        body_text: "{}", truncated: false, body_size: 2, elapsed_ms: 5, error: null,
        assertions: [], env_name: "默认" });
    }
    if (url.includes("/api-definitions/doc-page")) {
      return json({ items: rows, total: rows.length, current: 1, size: 20 });
    }
    if (method === "POST" && /\/api-definitions(\?|$)/.test(url)) {
      return json(def({ id: "d9", name: String(body.name ?? "新接口"),
        path: String(body.path ?? "/new"), version: 1 }));
    }
    if (method === "PATCH" && /\/api-definitions\/[^/?]/.test(url)) {
      const id = url.split("/api-definitions/")[1].split(/[/?]/)[0];
      const prev = rows.find((r) => r.id === id);
      return json(def({ ...prev, id, name: String(body.name ?? prev?.name ?? ""),
        path: String(body.path ?? prev?.path ?? ""), version: (prev?.version ?? 1) + 1 }));
    }
    if (url.includes("/api-cases")) return json({ items: [], next_cursor: null });
    if (url.includes("/api-case-view")) return json({ items: [], next_cursor: null, total: 0 });
    if (url.includes("/api-modules")) return json({ tree: [], recycled: [] });
    if (url.includes("/api-protocols")) {
      return json({ items: [{ value: "http", label: "HTTP/HTTPS", enabled: true, batch: "D399" }], batch: "D399" });
    }
    if (url.includes("/mock-rules-by-definition")) return json({ items: [], next_cursor: null });
    if (url.includes("/mock-services")) return json({ items: [], next_cursor: null });
    if (url.includes("/api-definitions")) return json({ items: rows, next_cursor: null, total: rows.length });
    return json({ items: [], next_cursor: null, tree: [], recycled: [], scopes: {} });
  }) as unknown as typeof fetch;
  return { calls };
}

/** 带一条探针路由，好验 ＋ 菜单的「快捷调试」真跳 /api-quick-debug。 */
function renderPage() {
  render(
    <MemoryRouter initialEntries={["/api"]}>
      <Routes>
        <Route path="/api-quick-debug" element={<div data-testid="quick-debug-probe" />} />
        <Route path="*" element={<ApiPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

function rowByName(name: string): HTMLElement {
  const row = screen.getAllByTestId("api-row").find((r) => (r.textContent ?? "").includes(name));
  if (!row) throw new Error("找不到接口行：" + name);
  return row;
}

/** 行 → 详情抽屉 → [编辑] → 整页编辑器（与 api.editTabs.test.tsx 同一条真实路径）。 */
async function openEditorFor(name: string): Promise<void> {
  await screen.findAllByTestId("api-row");
  fireEvent.click(rowByName(name));
  fireEvent.click(await screen.findByTestId("detail-edit"));
  await screen.findByTestId("def-name");
}

/** 点 ＋ 打开 Dropdown，等浮层真挂出来（antd Dropdown 点开才挂菜单项）。 */
async function openAddMenu(): Promise<HTMLElement> {
  fireEvent.click(screen.getByTestId("api-tab-add"));
  let dd: HTMLElement | null = null;
  await waitFor(() => {
    dd = document.querySelector(".ant-dropdown:not(.ant-dropdown-hidden)") as HTMLElement | null;
    expect(dd).not.toBeNull();
  });
  return dd as unknown as HTMLElement;
}

async function clickAddMenuItem(testId: string): Promise<void> {
  const dd = await openAddMenu();
  const el = within(dd).getByTestId(testId);
  fireEvent.click((el.closest(".ant-dropdown-menu-item") as HTMLElement | null) ?? el);
  await new Promise((r) => setTimeout(r, 30));
}

const outerTabs = () => within(screen.getByTestId("api-outer-tabs")).getAllByRole("tab");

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

describe("D731 外层接口多标签页", () => {
  it("初始只有不可关的「接口列表」；＋ 钮在场；外层 tab 条排在 API/CASE/文档 分段之前", async () => {
    mockBackend([def()]);
    renderPage();
    await screen.findAllByTestId("api-row");
    const bar = screen.getByTestId("api-outer-tabs");
    expect(outerTabs().map((t) => t.textContent)).toEqual(["接口列表"]);
    expect(screen.getByTestId("api-tab-list").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelectorAll('[data-testid^="api-tab-close-"]')).toHaveLength(0);
    expect(screen.getByTestId("api-tab-add")).not.toBeNull();
    const view = screen.getByTestId("api-view-tabs");
    expect(bar.compareDocumentPosition(view) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(view).getAllByRole("tab").map((t) => t.textContent)).toEqual(["API", "CASE", "文档"]);
  });

  it("＋ 下拉三项：新建接口 / 快捷调试 / 关闭全部标签页；点新建接口开一枚「新建接口」tab", async () => {
    mockBackend([def()]);
    renderPage();
    await screen.findAllByTestId("api-row");
    const dd = await openAddMenu();
    expect(within(dd).getByTestId("api-tab-menu-new")).not.toBeNull();
    expect(within(dd).getByTestId("api-tab-menu-quick-debug")).not.toBeNull();
    expect(within(dd).getByTestId("api-tab-menu-close-all")).not.toBeNull();
    fireEvent.click(within(dd).getByTestId("api-tab-menu-new"));
    await screen.findByTestId("def-name");
    expect(screen.getByTestId("api-tab-label-new-1").textContent).toBe("新建接口");
    expect(screen.getByTestId("api-tab-new-1").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("api-tab-list").getAttribute("aria-selected")).toBe("false");
    // 编辑态：外层 tab 条还在，三连与模块树让位
    expect(screen.getByTestId("api-outer-tabs")).not.toBeNull();
    expect(screen.queryByTestId("api-view-tabs")).toBeNull();
    expect(screen.queryByTestId("module-tree")).toBeNull();
  });

  it("＋ 菜单的快捷调试跳 /api-quick-debug", async () => {
    mockBackend([def()]);
    renderPage();
    await screen.findAllByTestId("api-row");
    await clickAddMenuItem("api-tab-menu-quick-debug");
    await screen.findByTestId("quick-debug-probe");
  });

  it("两枚编辑 tab 来回切换草稿各自保留；同 defId 从列表再开复用原 tab 不叠编号", async () => {
    mockBackend([def({ id: "d1", name: "查询订单" }), def({ id: "d2", name: "退款" })]);
    renderPage();
    await screen.findAllByTestId("api-row");
    await openEditorFor("查询订单");
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "查询订单-草稿" } });
    fireEvent.click(screen.getByTestId("api-tab-list"));
    await screen.findByTestId("api-view-tabs");
    expect(screen.queryByTestId("def-name")).toBeNull();
    await openEditorFor("退款");
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "退款-草稿" } });
    expect(screen.getByTestId("api-tab-edit-d1")).not.toBeNull();
    expect(screen.getByTestId("api-tab-edit-d2")).not.toBeNull();
    fireEvent.click(screen.getByTestId("api-tab-edit-d1"));
    await waitFor(() => expect((screen.getByTestId("def-name") as HTMLInputElement).value).toBe("查询订单-草稿"));
    fireEvent.click(screen.getByTestId("api-tab-edit-d2"));
    await waitFor(() => expect((screen.getByTestId("def-name") as HTMLInputElement).value).toBe("退款-草稿"));
    // 回列表再点同一条 d1：复用已开的 tab，不叠第三枚
    fireEvent.click(screen.getByTestId("api-tab-list"));
    await screen.findByTestId("api-view-tabs");
    await openEditorFor("查询订单");
    expect(outerTabs()).toHaveLength(3); // 接口列表 + d1 + d2
    expect(screen.getAllByTestId("api-tab-edit-d1")).toHaveLength(1);
    expect((screen.getByTestId("def-name") as HTMLInputElement).value).toBe("查询订单-草稿");
  });

  it("干净编辑 tab 点 × 直接关、不弹确认，落回「接口列表」", async () => {
    mockBackend([def()]);
    renderPage();
    await openEditorFor("查询订单");
    fireEvent.click(screen.getByTestId("api-tab-close-edit-d1"));
    await screen.findByTestId("api-view-tabs");
    expect(screen.queryByTestId("api-tab-edit-d1")).toBeNull();
    expect(screen.getByTestId("api-tab-list").getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByTestId("api-editor-page")).toBeNull();
    expect(document.querySelector(".ant-modal-confirm")).toBeNull();
  });

  it("脏 tab 点 × 先问；选「继续编辑」→ tab 还在、草稿不丢", async () => {
    mockBackend([def()]);
    renderPage();
    await openEditorFor("查询订单");
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "改了名的接口" } });
    fireEvent.click(screen.getByTestId("api-tab-close-edit-d1"));
    const keep = await screen.findByTestId("shell-leave-confirm-keep");
    expect(document.querySelector(".ant-modal-confirm")?.textContent).toContain("放弃未保存的修改？");
    fireEvent.click(keep);
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId("api-tab-edit-d1")).not.toBeNull();
    expect(screen.getByTestId("api-tab-edit-d1").getAttribute("aria-selected")).toBe("true");
    expect((screen.getByTestId("def-name") as HTMLInputElement).value).toBe("改了名的接口");
  });

  it("脏 tab 点 × → 放弃修改 → tab 真关、回到列表", async () => {
    mockBackend([def()]);
    renderPage();
    await openEditorFor("查询订单");
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "改了名的接口" } });
    fireEvent.click(screen.getByTestId("api-tab-close-edit-d1"));
    fireEvent.click(await screen.findByTestId("shell-leave-confirm-discard"));
    await waitFor(() => expect(screen.queryByTestId("api-tab-edit-d1")).toBeNull());
    await screen.findByTestId("api-view-tabs");
    expect(screen.getByTestId("api-tab-list").getAttribute("aria-selected")).toBe("true");
  });

  it("关闭全部标签页：全是干净 tab 时不再追问，只剩接口列表", async () => {
    mockBackend([def()]);
    renderPage();
    await openEditorFor("查询订单");
    await clickAddMenuItem("api-tab-menu-close-all");
    await screen.findByTestId("api-view-tabs");
    expect(screen.queryByTestId("api-tab-edit-d1")).toBeNull();
    expect(outerTabs()).toHaveLength(1);
    expect(screen.getByTestId("api-tab-list").getAttribute("aria-selected")).toBe("true");
    expect(document.querySelector(".ant-modal-confirm")).toBeNull();
  });

  it("关闭全部标签页：有未保存修改先确认，放弃才全关", async () => {
    mockBackend([def()]);
    renderPage();
    await openEditorFor("查询订单");
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "脏了" } });
    await clickAddMenuItem("api-tab-menu-close-all");
    expect(document.querySelector(".ant-modal-confirm")?.textContent).toContain("关闭全部标签页？");
    fireEvent.click(await screen.findByTestId("api-tabs-close-all-discard"));
    await waitFor(() => expect(screen.queryByTestId("api-tab-edit-d1")).toBeNull());
    await screen.findByTestId("api-view-tabs");
    expect(outerTabs()).toHaveLength(1);
  });

  it("保存既有接口：tab 标题改成新名字、仍停在当前 tab，不新开一枚", async () => {
    mockBackend([def()]);
    renderPage();
    await openEditorFor("查询订单");
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "查询订单-v2" } });
    fireEvent.click(screen.getByTestId("api-save"));
    await waitFor(() => expect(screen.getByTestId("api-tab-label-edit-d1").textContent).toBe("编辑接口-查询订单-v2"));
    expect(screen.getByTestId("api-tab-edit-d1").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("api-editor-page")).not.toBeNull();
    expect(outerTabs()).toHaveLength(2);
  });

  it("新建 tab 保存后标题换成库名、defId 回填；再从列表打开同一接口仍复用这一枚", async () => {
    mockBackend([def({ id: "d9", name: "新来的接口" })]);
    renderPage();
    await screen.findAllByTestId("api-row");
    await clickAddMenuItem("api-tab-menu-new");
    await screen.findByTestId("def-name");
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "新来的接口" } });
    fireEvent.change(screen.getByTestId("def-path"), { target: { value: "/new" } });
    fireEvent.click(screen.getByTestId("api-save"));
    await waitFor(() => expect(screen.getByTestId("api-tab-label-new-1").textContent).toBe("编辑接口-新来的接口"));
    expect(outerTabs()).toHaveLength(2);
    fireEvent.click(screen.getByTestId("api-tab-list"));
    await screen.findByTestId("api-view-tabs");
    await openEditorFor("新来的接口");
    expect(outerTabs()).toHaveLength(2);
    expect(screen.getByTestId("api-tab-new-1").getAttribute("aria-selected")).toBe("true");
  });

  it("列表 tab 的 API/CASE/文档 分段：文档是页内 pane（不是抽屉），切走就卸载；切回 API 列表回来", async () => {
    mockBackend([def()]);
    renderPage();
    await screen.findAllByTestId("api-row");
    fireEvent.click(screen.getByTestId("api-view-doc"));
    const pane = await screen.findByTestId("api-doc-drawer");
    expect(pane.closest(".ant-drawer")).toBeNull();
    expect(screen.getByTestId("api-view-doc").getAttribute("aria-selected")).toBe("true");
    expect(screen.queryByTestId("api-row")).toBeNull();
    expect(screen.getByTestId("api-view-tabs")).not.toBeNull();
    fireEvent.click(screen.getByTestId("api-view-api"));
    await screen.findByTestId("api-row");
    expect(screen.queryByTestId("api-doc-drawer")).toBeNull();
    fireEvent.click(screen.getByTestId("api-view-case"));
    await screen.findByTestId("api-case-view-wrap");
    expect(screen.queryByTestId("api-doc-drawer")).toBeNull();
    expect(screen.queryByTestId("api-row")).toBeNull();
  });

  it("无 api:case:read / 无 api:def:create：CASE 分段与 ＋ 菜单的新建、快捷调试都不渲染（不是置灰）", async () => {
    useAuth.setState({ project: { ...PROJECT, my_perms: ["api:def:read"] } });
    mockBackend([def()]);
    renderPage();
    await screen.findAllByTestId("api-row");
    expect(screen.getByTestId("api-view-api")).not.toBeNull();
    expect(screen.queryByTestId("api-view-case")).toBeNull();
    expect(screen.getByTestId("api-view-doc")).not.toBeNull();
    const dd = await openAddMenu();
    expect(within(dd).queryByTestId("api-tab-menu-new")).toBeNull();
    expect(within(dd).queryByTestId("api-tab-menu-quick-debug")).toBeNull();
    expect(within(dd).getByTestId("api-tab-menu-close-all")).not.toBeNull();
  });

  // D732：＋ 钮不再被 flex:1 的 tab 列表挤到条尾，DOM 上紧邻最后一个 tab；
  // 换掉 type=primary ghost，改浅紫底描边的默认钮（样式在 .tp-api-tabs__add）。
  it("D732：＋ 钮紧跟标签页列表（同在 .tp-api-tabs 下、紧跟其后），是默认钮而非主钮", async () => {
    mockBackend([def()]);
    renderPage();
    await screen.findAllByTestId("api-row");
    const list = screen.getByRole("tablist", { name: "接口标签页" });
    const addBtn = screen.getByTestId("api-tab-add");
    expect(list.nextElementSibling).toBe(addBtn);
    expect(addBtn.className).toContain("tp-api-tabs__add");
    expect(addBtn.className).not.toContain("ant-btn-primary");
    expect(addBtn.getAttribute("aria-label")).toBe("新建标签页");
    expect(addBtn.querySelector("svg")).not.toBeNull();
    // 多一枚编辑 tab 后列表仍只包 tab，＋ 还是紧跟列表（不是被推到条尾）
    await clickAddMenuItem("api-tab-menu-new");
    await screen.findByTestId("def-name");
    expect(outerTabs()).toHaveLength(2);
    expect(list.nextElementSibling).toBe(addBtn);
  });

  // D732 版式病灶：.tp-api-tabs__list 只写 overflow-x:auto 时 overflow-y 也算 auto；
  // 活动下划线 ::after 的 bottom:-1px 让 scrollHeight 变 35 > clientHeight 34，
  // Windows 就在「接口列表」和 ＋ 之间画出一条竖滚动条并裁掉下划线。
  // jsdom 没有排版引擎，量不到 scrollHeight——按 cardSeparators 的路子抠 styles.css 文本钉死两处。
  it("D732：标签条列表 overflow-y 显式 hidden，活动下划线贴底（0）不外溢", () => {
    const cssPath = join(dirname(fileURLToPath(import.meta.url)), "..", "styles.css");
    const css = readFileSync(cssPath, "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
    const bodies = (selector: string): string[] => {
      const out: string[] = [];
      for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
        for (const sel of m[1].split(",")) if (sel.replace(/\s+/g, " ").trim() === selector) out.push(m[2]);
      }
      return out;
    };
    const listBodies = bodies(".tp-api-tabs__list");
    expect(listBodies.length).toBeGreaterThan(0);
    expect(listBodies.some((b) => /overflow-x:\s*auto/.test(b))).toBe(true);
    expect(listBodies.some((b) => /overflow-y:\s*hidden/.test(b))).toBe(true);
    const afterBodies = bodies(".tp-api-tab--active::after");
    expect(afterBodies.length).toBeGreaterThan(0);
    expect(afterBodies.some((b) => /bottom:\s*0(?:px)?\s*;/.test(b))).toBe(true);
    expect(afterBodies.some((b) => /bottom:\s*-/.test(b))).toBe(false);
  });
});
