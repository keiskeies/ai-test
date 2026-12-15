// D677 元素复制的请求体与权限门。这一刀把后端早已落地而界面零把手的
// POST /ui-elements/{id}/copy 接进行菜单，所以测试要钉的是「界面真的按后端契约说话」：
//   · 三态落点在 JSON 里只有两枚可发的值（有 id / null），第三态靠 module_set 声明位。
//     「未分类」那条腿必须**同时**钉 module_set === true 与 module_id === null ——
//     只钉后者会放过「漏发 module_set」这个静默错：后端把 None 读成「跟随源」，
//     副本留在原模块，界面选的是未分类，两边都不报错。
//   · 名字留空恒等式：body 恰好等于 {project_id, element_id}。多任何一个键都红 ——
//     这条比「没有 name 键」更严，它同时钉住「别顺手多发别的」（哨兵值、副本后缀）。
//   · 复制挂 ui:element:create 而不是 update（后端 element_services.ui_element_copy
//     的 ctx.require 就是创建位），所以「只有 create」这一档必须看得见按钮、
//     「只有 update」那一档必须看不见。两个方向都钉，挂错位才会同时红。
//   · 无权限是**不渲染**，不是置灰（本页文件头 :7 的既有口径）。
//   · 失败（重名 409）时弹窗留在原地、不发成功回执：用户要能改名重试。
// 手法照抄 uiCases.d678.test.tsx（fetch 层全 mock + useAuth.setState + message spy）。
import { beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider, Modal, message } from "antd";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import UiElementsPage from "./uiElements";
import { useAuth } from "../auth/store";
import type { UiElementListRow } from "../api/ui";

type Row = UiElementListRow;

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
// 只有创建位：这一档证明复制挂的是 create（看得见），同时顺带证明
// 「无 update 位 → 没有编辑钮」不影响复制那一格。
const CREATE_ONLY = { ...PROJECT, my_role: "CUSTOM", my_perms: ["ui:element:create", "ui:element:read", "ui:module:read"] };
// 只有更新位：这一档证明复制**不**挂 update（看不见）。
const UPDATE_ONLY = { ...PROJECT, my_role: "CUSTOM", my_perms: ["ui:element:update", "ui:element:read", "ui:module:read"] };
const READONLY_PROJECT = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

function element(id: string, over: Partial<Row> = {}): Row {
  return { id, project_id: "p1", module_id: null, name: "登录按钮" + id, locator_type: "css",
    locator: "#submit", comment: null, owner_id: null, project_public: true, status: "normal",
    updated_by: null, created_at: null, updated_at: null, used_by: 0, ...over };
}

const TREE = [{ id: "m1", parent_id: null, name: "登录模块", sort: 0,
  status: "normal", count: 1, children: [] }];

// 元素库页工具栏要 /filter-meta，且 supported_view_types 必须含 ui_element，
// 否则工具栏按「本页不支持」画（形状抄 uiElements.test.tsx:54 那份，别另起一把）。
const UI_ELEMENT_META = {
  view_type: "ui_element",
  fields: [{ field: "name", label: "元素名", kind: "text", ops: ["CONTAINS", "EQUALS"] }],
  supported_view_types: ["ui_element"],
  view_label: "元素库",
  operators: [], labels: {}, kinds: {}, unavailable: {},
};

type Stub = {
  rows?: Row[];
  /** 复制端点改回此状态码（409 = 同模块重名）。 */
  copyStatus?: number;
};

let calls: { url: string; body: Record<string, unknown> }[] = [];

function mockBackend(opts: Stub = {}) {
  calls = [];
  const rows = opts.rows ?? [element("e1")];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    const resp = (json: unknown, status = 200) => ({ ok: status < 400, status,
      json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.includes("/filter-meta")) return resp(UI_ELEMENT_META);
    if (url.includes("/saved-views")) return resp([]);
    if (url.includes("/ui-modules?")) return resp({ tree: TREE, recycled: [] });
    if (method === "POST" && /\/ui-elements\/[^/]+\/copy$/.test(url)) {
      calls.push({ url, body });
      if (opts.copyStatus) {
        return resp({ code: "conflict", message: "同模块下已存在同名元素", details: null }, opts.copyStatus);
      }
      return resp({ ...element("e9"), name: "登录按钮e1 - 副本", module_id: null }, 201);
    }
    if (/\/ui-elements\?/.test(url)) {
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const pool = q.get("recycled") === "true" ? [] : rows;
      return resp({ items: pool, next_cursor: null, total: pool.length });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

const bodyOf = (frag: string) => {
  const hit = calls.find((c) => c.url.includes(frag));
  if (!hit) throw new Error("没有发出过 " + frag + "；实发：" + calls.map((c) => c.url).join(" , "));
  return hit.body;
};
const saw = (frag: string) => calls.some((c) => c.url.includes(frag));

function renderPage(): void {
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <MemoryRouter><UiElementsPage /></MemoryRouter>
    </ConfigProvider>,
  );
}

/**
 * 打开行菜单并等菜单里的目标项出现。
 * 菜单项**只在 Dropdown 打开后才挂进 DOM**，所以这里必须 await，不能同步 getByTestId；
 * 而点击**不许用 waitFor 重试**（本仓 vitest 口径：antd 门户 + 重试点击会把进程冻死）。
 * 复制在三个动作都有时位于 ⋯ 里；只有一个动作时它是裸按钮 —— 两种形态都要能点开。
 */
async function openCopy(): Promise<void> {
  // 三个动作都有 → 编辑是主按钮，复制在 ⋯ 里
  const more = document.querySelector('[data-testid="ui-element-row-actions-more"]') as HTMLElement | null;
  if (more) fireEvent.click(more);
  await screen.findByTestId("ui-element-copy");
  fireEvent.click(screen.getByTestId("ui-element-copy"));
  await screen.findByTestId("ui-element-copy-modal");
}
/** 只证明菜单里有/没有这一项，不点它。 */
async function expectCopyInMenu(yes: boolean): Promise<void> {
  const more = document.querySelector('[data-testid="ui-element-row-actions-more"]') as HTMLElement | null;
  if (more) {
    fireEvent.click(more);
    await waitFor(() => expect(document.querySelector(".ant-dropdown:not(.ant-dropdown-hidden)")).toBeTruthy());
  }
  if (yes) await screen.findByTestId("ui-element-copy");
  else {
    // 有 ⋯ 时要给它一次微任务轮转再断负（菜单渲染是异步的，否则「还没画」会被读成「没有」）
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.queryByTestId("ui-element-copy")).toBeNull();
  }
}
async function pickOption(label: string): Promise<void> {
  const sel = await screen.findByTestId("ui-element-copy-module");
  fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
  const contents = ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content";
  // waitFor 里只**读**不点（本仓 vitest 口径：重试有副作用的点击会把进程冻死），
  // 选项出现后只点一次。且只从**未隐藏**的下拉里取：antd 留着的旧下拉里有同名选项，
  // 扫全 document 会点到上一开的那个。
  await waitFor(() => expect(Array.from(document.querySelectorAll(contents))
    .some((n) => (n.textContent ?? "") === label)).toBe(true));
  fireEvent.click(Array.from(document.querySelectorAll(contents))
    .find((n) => (n.textContent ?? "") === label) as Element);
}

// 类型必须是 MockInstance<typeof message.success>：ReturnType<typeof vi.spyOn> 推出来的是
// 宽松形（args: unknown[]），赋给它会 TS2322（ChangePasswordModal.test.tsx:74 同法）。
let okSpy: MockInstance<typeof message.success>;

beforeEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  document.querySelectorAll(".ant-dropdown").forEach((n) => n.remove());
  message.destroy();
  document.querySelectorAll(".ant-message").forEach((n) => n.remove());
  localStorage.clear();
  vi.restoreAllMocks();
  okSpy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

const okTexts = (): string[] => okSpy.mock.calls.map((c) => String(c[0]));

describe("D677 元素复制的权限门（隐藏不是禁用；位名照 element_services.py）", () => {
  it("三位齐全：复制在行 ⋯ 菜单里", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("ui-element-row-name");
    await expectCopyInMenu(true);
  });

  it("只有 create 位：复制仍在 —— 复制挂的是 create，不是 update", async () => {
    useAuth.setState({ project: CREATE_ONLY });
    mockBackend();
    renderPage();
    await screen.findByTestId("ui-element-row-name");
    await expectCopyInMenu(true);
  });

  it("只有 update 位：看不见复制 —— 挂 update 会让人点了 403", async () => {
    useAuth.setState({ project: UPDATE_ONLY });
    mockBackend();
    renderPage();
    await screen.findByTestId("ui-element-row-name");
    await expectCopyInMenu(false);
  });

  it("只读成员：整列动作都不画（连 ⋯ 都没有），复制自然不可见", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    renderPage();
    await screen.findByTestId("ui-element-row-name");
    await new Promise((r) => setTimeout(r, 100));
    expect(document.querySelector('[data-testid="ui-element-row-actions"]')).toBeNull();
    expect(screen.queryByTestId("ui-element-copy")).toBeNull();
  });

  it("回收站里的行不给复制（后端对回收态源直接 404）", async () => {
    mockBackend({ rows: [element("e1", { status: "recycled" })] });
    renderPage();
    // 正常视图里没有行（唯一那条是回收态）→ 直接查把手不存在
    await new Promise((r) => setTimeout(r, 200));
    expect(screen.queryByTestId("ui-element-copy")).toBeNull();
  });
});

describe("D677 元素复制的请求体（三态落点 + 留空不发 name）", () => {
  it("默认（跟随源 + 留空名）：body 恰好只有 project_id 与 element_id", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("ui-element-row-name");
    await openCopy();
    fireEvent.click(await screen.findByTestId("ui-element-copy-ok"));
    await waitFor(() => expect(saw("/copy")).toBe(true));
    // 恒等式而不是「没有 name 键」：多一个键就红（副本后缀由后端一处决定，前端拼一份
    // 就是两个名字；哨兵值上线则是一条 404）
    expect(bodyOf("/copy")).toEqual({ project_id: "p1", element_id: "e1" });
    expect(JSON.stringify(bodyOf("/copy"))).not.toContain("__follow__");
  });

  it("落点选「未分类」：module_set 为真且 module_id 为 null，两者缺一即红", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("ui-element-row-name");
    await openCopy();
    await pickOption("未分类");
    fireEvent.click(await screen.findByTestId("ui-element-copy-ok"));
    await waitFor(() => expect(saw("/copy")).toBe(true));
    const b = bodyOf("/copy");
    // 少了 module_set 这一条，界面上的「未分类」物理上发不出去：后端把 None 读成「跟随源」
    expect(b.module_set).toBe(true);
    expect(b.module_id).toBeNull();
    expect(JSON.stringify(b)).not.toContain("__unfiled__");
  });

  it("落点选具体模块：module_set 为真且 module_id 是那个 id", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("ui-element-row-name");
    await openCopy();
    await pickOption("登录模块");
    fireEvent.click(await screen.findByTestId("ui-element-copy-ok"));
    await waitFor(() => expect(saw("/copy")).toBe(true));
    const b = bodyOf("/copy");
    expect(b.module_set).toBe(true);
    expect(b.module_id).toBe("m1");
  });

  it("填了名字：发的是 trim 过的名字", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("ui-element-row-name");
    await openCopy();
    const input = await screen.findByTestId("ui-element-copy-name");
    fireEvent.change(input, { target: { value: "  提交按钮  " } });
    fireEvent.click(screen.getByTestId("ui-element-copy-ok"));
    await waitFor(() => expect(saw("/copy")).toBe(true));
    expect(bodyOf("/copy").name).toBe("提交按钮");
  });

  it("只填空格 = 没填：整个 name 键都不发（后端 min_length=1，空串当场 422）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("ui-element-row-name");
    await openCopy();
    fireEvent.change(await screen.findByTestId("ui-element-copy-name"), { target: { value: "   " } });
    fireEvent.click(await screen.findByTestId("ui-element-copy-ok"));
    await waitFor(() => expect(saw("/copy")).toBe(true));
    expect(bodyOf("/copy")).not.toHaveProperty("name");
  });

  it("成功回执读服务端算好的名字，不拼「源名 - 副本」", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("ui-element-row-name");
    await openCopy();
    fireEvent.click(await screen.findByTestId("ui-element-copy-ok"));
    await waitFor(() => expect(okTexts().some((t) => t.includes("登录按钮e1 - 副本"))).toBe(true));
  });

  it("重名 409：弹窗留在原地让用户改名重试，且不报成功", async () => {
    mockBackend({ copyStatus: 409 });
    renderPage();
    await screen.findByTestId("ui-element-row-name");
    await openCopy();
    fireEvent.click(await screen.findByTestId("ui-element-copy-ok"));
    await waitFor(() => expect(saw("/copy")).toBe(true));
    // 红字由 client 弹（页面不再补第二次），这里钉的是「弹窗没关 + 没有成功回执」
    await new Promise((r) => setTimeout(r, 100));
    expect(screen.getByTestId("ui-element-copy-modal")).toBeTruthy();
    expect(okTexts().join(" ")).not.toContain("已复制");
  });
});
