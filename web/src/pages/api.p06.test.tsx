// P0-6：接口编辑抽屉的「未保存离开」拦截接线。钉的是**这一处把 dirty 算对了**，
// 公共件那套闸门（确认框文案/×/Esc/连点不叠加/beforeunload）归 ui/DrawerShell.test.tsx，
// 这里一条都不重测，也不动它的既有断言。
//
// 为什么单开文件：api.test.tsx 已 3586 行、133 条用例共用一把 serverMock；本文件要的夹具
// 是「带完整 request 对象的一行 + 从详情走 [编辑] 进编辑器」这一条路，与那把桩的形状不合。
//
// 六件事：
// ① 编辑既有接口、一个字没动 → 点 × 不弹确认，直接关（**这条最要紧**：误拦一次就把整个
//    确认框弄贬值，用户下次真丢东西也照点放弃）；
// ② 改了接口名 → 点 × 被拦；选「继续编辑」→ 抽屉还开着且改的内容不丢；
// ③ 改完再选「放弃修改」→ 真关；
// ④ 新建态：刚打开不脏，填了名字才脏（两条路径各自算得出 dirty —— 简报点名要求）；
// ⑤ **按「调试」不算脏**：debugDraft（api.tsx:937）只 POST /api-debug，一个字节都不写库。
//    这条钉的是那条裁定本身：把它改成「动过任何 state 都算脏」，红的是这一条；
// ⑥ 请求编辑器里改 URL 算脏（证明基线那条 to/from/clean 往返没有把真改动洗平）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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

// 带**完整请求对象**的行：dirty 的 request 段要绕 cleanRequest(fromDraft(toDraft(...)))，
// 给 null 就等于没测那一段（null 走 blankDraft 分支，任何草稿都被洗成 null）。
const REQ = {
  method: "POST", url: "/order/{id}",
  params: [["page", "1"]], headers: [["X-Tenant", "a"]],
  body: { type: "json", content: '{"a":1}' }, auth: { type: "none" },
  timeout_ms: 10000, assertions: [{ type: "status_code", expected: 200 }],
};

function def(over: Partial<ApiDef> = {}): ApiDef {
  return {
    id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "POST",
    path: "/order/{id}", request: REQ as never, status: "complete", version: 3,
    owner_id: null, project_public: true, description: null, tags: [], ...over,
  };
}

/** 写请求收集。注意：背景里本来就有非 GET 的读聚合（/api-def-case-summary-batch 是 POST，
 *  徽标用的），所以「除 /api-debug 外零写请求」这种写法会把背景流量当成改动。这里只收
 *  **真正会改接口定义的那两条**：POST /api-definitions（建）与 PATCH /api-definitions/<id>（改）。 */
function mockRows(rows: ApiDef[]) {
  const definitionWrites: { url: string; body: Record<string, unknown> }[] = [];
  const debugCalls: Record<string, unknown>[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && /\/api-debug\b/.test(url)) {
      debugCalls.push(JSON.parse(String(init?.body ?? "{}")));
    } else if ((method === "PATCH" && /\/api-definitions\/[^/?]/.test(url))
      || (method === "POST" && /\/api-definitions\?|\/api-definitions$/.test(url))) {
      definitionWrites.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
    }
    return { ok: true, status: 200, json: async () => (url.includes("/api-definitions")
      ? { items: rows, next_cursor: null, total: rows.length }
      : { items: [], next_cursor: null, tree: [], recycled: [], scopes: {} }) } as unknown as Response;
  }) as unknown as typeof fetch;
  return { definitionWrites, debugCalls };
}

function renderPage() {
  render(<MemoryRouter><ApiPage /></MemoryRouter>);
}

/** 行 → 详情抽屉 → [编辑] → 全屏编辑器（与 api.test.tsx:594 同一条真实路径）。 */
async function openEditorFromRow(): Promise<void> {
  fireEvent.click(await screen.findByTestId("api-row"));
  fireEvent.click(await screen.findByTestId("detail-edit"));
  await screen.findByTestId("def-name");
}

/** D730 起编辑器是整页态（api-editor-page），不再是抽屉；× 也不再是 antd 自带的那枚，
 *  而是操作条里的 api-editor-close。详情抽屉里那份只读 RequestEditor 的同名节点因此不再同屏，
 *  editorHost 仍是「从 def-name 往上找宿主」最稳：整页宿主里只放一份编辑器。 */
function editorHost(): HTMLElement {
  const host = (screen.getByTestId("def-name") as HTMLElement)
    .closest('[data-testid="api-editor-page"]') as HTMLElement | null;
  if (!host) throw new Error("找不到整页编辑器的根节点");
  return host;
}
function editorClose(): HTMLElement {
  return screen.getByTestId("api-editor-close");
}

const confirmBox = () => document.querySelector(".ant-modal-confirm");
async function clickConfirm(testId: string): Promise<void> {
  // 确认框在 document 门户里（不在抽屉容器里）→ 一律全局 findByTestId
  fireEvent.click(await screen.findByTestId(testId));
}

/** 抽屉真的关了：destroyOnHidden ⇒ 编辑器内容离开 DOM。 */
const editorGone = () => expect(screen.queryByTestId("def-name")).toBeNull();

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
  // 静态 Modal.confirm 挂 body 独立 root，cleanup 拆不掉（api.test.tsx:132 同款账）
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe("P0-6 接口编辑抽屉的离开拦截", () => {
  it("编辑既有接口一个字没动：点 × 不弹确认，直接关", async () => {
    mockRows([def()]);
    renderPage();
    await openEditorFromRow();
    fireEvent.click(editorClose());
    await waitFor(editorGone);
    expect(confirmBox()).toBeNull();
  });

  it("改了接口名：点 × 被拦；选「继续编辑」→ 抽屉还开着且内容不丢", async () => {
    mockRows([def()]);
    renderPage();
    await openEditorFromRow();
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "改了名的接口" } });
    fireEvent.click(editorClose());
    const keep = await screen.findByTestId("shell-leave-confirm-keep");
    expect((confirmBox() as HTMLElement).textContent).toContain("放弃未保存的修改？");
    fireEvent.click(keep);
    await new Promise((r) => setTimeout(r, 50));
    // 抽屉没关、改的字还在（destroyOnHidden 一关就没得验，所以这里必须是「没关」）
    expect(screen.getByTestId("def-name")).not.toBeNull();
    expect((screen.getByTestId("def-name") as HTMLInputElement).value).toBe("改了名的接口");
  });

  it("改了接口名：点 × → 选「放弃修改」→ 真关了", async () => {
    mockRows([def()]);
    renderPage();
    await openEditorFromRow();
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "改了名的接口" } });
    fireEvent.click(editorClose());
    await clickConfirm("shell-leave-confirm-discard");
    await waitFor(editorGone);
  });

  it("请求编辑器里改 URL 也算脏（基线那条 to/from/clean 往返没把真改动洗平）", async () => {
    mockRows([def()]);
    renderPage();
    await openEditorFromRow();
    // 只动请求定义、一个字不碰左侧档案：证明 dirty 不只盯着 form。
    // 必须在编辑器那只抽屉里取 —— 详情抽屉里也有一份只读 RequestEditor 的同名节点。
    const url = editorHost().querySelector('[data-testid="req-url"]:not([disabled])') as HTMLInputElement;
    if (!url) throw new Error("编辑器里找不到可写的 req-url");
    fireEvent.change(url, { target: { value: "/order/changed" } });
    fireEvent.click(editorClose());
    await clickConfirm("shell-leave-confirm-keep");
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId("def-name")).not.toBeNull();
    expect((editorHost().querySelector('[data-testid="req-url"]:not([disabled])') as HTMLInputElement)
      .value).toBe("/order/changed");
  });

  it("按「调试」不算脏：它只发 /api-debug，库里一个字节都没变（裁定见 api.tsx:764-769）", async () => {
    const m = mockRows([def()]);
    renderPage();
    await openEditorFromRow();
    fireEvent.click(await screen.findByTestId("api-debug"));
    await waitFor(() => expect(m.debugCalls.length).toBeGreaterThan(0));
    // 调试确实发了，也确实没写：一条打接口的 POST/PATCH 都没有
    expect(m.definitionWrites).toEqual([]);
    fireEvent.click(editorClose());
    await waitFor(editorGone);
    expect(confirmBox()).toBeNull();
  });

  it("新建态两条路都算得出：刚打开不脏（点 × 直接关），填了名字才脏", async () => {
    mockRows([def()]);
    renderPage();
    fireEvent.click(await screen.findByTestId("api-new"));
    await screen.findByTestId("def-name");
    fireEvent.click(editorClose());
    await waitFor(editorGone);
    expect(confirmBox()).toBeNull();

    cleanup();
    Modal.destroyAll();
    document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
    renderPage();
    fireEvent.click(await screen.findByTestId("api-new"));
    await screen.findByTestId("def-name");
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "才起了个名" } });
    fireEvent.click(editorClose());
    await clickConfirm("shell-leave-confirm-keep");
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByTestId("def-name")).not.toBeNull();
    expect((screen.getByTestId("def-name") as HTMLInputElement).value).toBe("才起了个名");
  });

  it("整页态也挂 beforeunload：脏了才挂，放弃修改关掉就摘除", async () => {
    mockRows([def()]);
    renderPage();
    await openEditorFromRow();
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    // 刚打开不脏：不挂拦截（没改也拦人是找打）
    expect(add.mock.calls.some((k) => k[0] === "beforeunload")).toBe(false);
    fireEvent.change(screen.getByTestId("def-name"), { target: { value: "脏了" } });
    await waitFor(() => expect(add.mock.calls.some((k) => k[0] === "beforeunload")).toBe(true));
    fireEvent.click(editorClose());
    await clickConfirm("shell-leave-confirm-discard");
    await waitFor(editorGone);
    await waitFor(() => expect(remove.mock.calls.some((k) => k[0] === "beforeunload")).toBe(true));
    add.mockRestore();
    remove.mockRestore();
  });
});
