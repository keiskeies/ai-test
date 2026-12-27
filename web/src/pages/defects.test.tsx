// 缺陷管理页（D191）组件测试。fetch 全 mock（plans.test.tsx 同法）。
// 钉的几条：
// ① 权限位缺位时写钮**不在 DOM**（不是禁用）——READONLY 看不到新建/删除；
// ② 列表请求的字段名与后端 defect_list 对齐（recycled 切换真下推）；
// ③ 新建 POST body 逐字段（title/priority/handle_user_id/tags）；
// ④ 删除是 POST + body（后端口径：写操作不用 GET）；
// ⑤ 回收站视图画删除人/删除时间两列，正常视图不画（画了就是说谎）；
// ⑥ 详情页保存 PATCH 带上 description_set/handle_user_set 两个声明位；
// ⑦ 评论提交走 POST comments，回复带 parent_id。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
// antd 的 Modal.confirm 用 getComputedStyle；jsdom 已有，但 ScrollTo 没有
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;
// D327：模板/xlsx 下载走 downloadBlob → URL.createObjectURL，jsdom 没实现（functionalCases 同法补）
URL.createObjectURL = vi.fn(() => "blob:fake") as unknown as typeof URL.createObjectURL;

import DefectsPage from "./defects";
import DefectDetailPage from "./defectDetail";
import { useAuth } from "../auth/store";
import type { DefectComment, DefectLink, DefectRow } from "../api/defect";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const READONLY = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

function row(id: string, over: Partial<DefectRow> = {}): DefectRow {
  return {
    id, num: id === "d1" ? 100001 : 100002, project_id: "p1", template_id: "tpl1",
    title: "缺陷" + id, description: null, status: "new", priority: "P2",
    source: null, severity: null,
    handle_user_id: null, handle_user_name: null, tags: [], custom_fields: {}, recycled: false,
    created_by: "u1", created_by_name: "张三", updated_by: "u1", updated_by_name: "张三",
    created_at: "2026-11-22T10:30:00+08:00", updated_at: "2026-11-22T10:30:00+08:00",
    delete_user: null, delete_user_name: null, delete_time: null,
    link_count: 0, comment_count: 0, follower_count: 0, followed: false,
    // D682：没有执行现场的缺陷（手工建的那种）—— 三列都是 null，不是空串/0
    source_run_id: null, source_step_key: null, source_row_no: null, ...over,
  };
}

const ROWS = [row("d1", { title: "登录失败", status: "in_process", priority: "P0", tags: ["回归"] }),
              row("d2", { title: "支付超时", comment_count: 2, link_count: 1 })];

// D216：缺陷页工具栏要的 /filter-meta（形状与后端 filter_registry 一致）。这里只留
// 本文件断言用到的两个字段：条件是「页面照 meta 渲染」，不是「前端自列字段」，
// 因此 mock 少给字段不影响被测契约；supported_view_types 必须含 defect。
const DEFECT_META = {
  view_type: "defect",
  fields: [
    { field: "title", label: "标题", kind: "text",
      ops: ["CONTAINS", "EMPTY", "EQUALS", "NOT_CONTAINS", "NOT_EQUALS", "NOT_EMPTY"] },
    { field: "status", label: "状态", kind: "enum",
      ops: ["EMPTY", "EQUALS", "IN", "NOT_EQUALS", "NOT_EMPTY", "NOT_IN"] },
  ],
  supported_view_types: ["defect"],
  view_label: "缺陷管理",
  operators: [], labels: {}, kinds: {}, unavailable: {},
};

const calls: { url: string; method: string; body: unknown; form?: FormData }[] = [];

// D327：导入用例要 422 分支，用开关切而不是再抄一份 mockBackend（两份 mock 迟早分叉）。
// F-9 复制的三组桩也走这条路：只有「桩的行为」变的场景（无关联 / 分组 / 后端报错）才需要
// 开开关；「用户权限」变的那类不开——直接换 my_perms（见 COPY_NO_LINK_PERMS），
// 因为「按钮消失」「文案换成没权限」正是权限表本身的后果，用开关会把它测成死代码。
let importFails = false;
// 缺口⑧：平台已配置开关（mockBackend 每次重置为 false；保存配置后置 true）。
let platformConfigured = false;
/** 源缺陷「没有关联用例」这一支：置 true 后 case-links 回空表。 */
let linkListEmpty = false;
/** 覆盖 case-links 的返回（分组用例要给 2×api_case + 1×scenario 这种形状）。 */
let linkListItems: DefectLink[] | null = null;
/** 覆盖 POST /defect-links 的返回（部分跳过 / 后端报错两支）。 */
let linkAddResult: { created: number; skipped: number } | "throw" | null = null;

function resp(status: number, json: unknown): Response {
  return {
    ok: status < 400, status,
    json: async () => JSON.parse(JSON.stringify(json)) as unknown,
  } as unknown as Response;
}

// D267：缺陷页会拉项目状态图；默认给内置五态（与常量同字），个别用例可覆盖成自定义图。
const DEFAULT_FLOW = {
  project_id: "p1", customized: false, start_key: "new",
  statuses: [
    { key: "new", name: "新建", is_start: true, is_end: false },
    { key: "in_process", name: "处理中", is_start: false, is_end: false },
    { key: "resolved", name: "已解决", is_start: false, is_end: true },
    { key: "rejected", name: "已拒绝", is_start: false, is_end: true },
    { key: "closed", name: "已关闭", is_start: false, is_end: true },
  ],
  transitions: [
    { from_key: "new", to_key: "in_process" },
    { from_key: "in_process", to_key: "resolved" },
    { from_key: "in_process", to_key: "rejected" },
    { from_key: "resolved", to_key: "closed" },
  ],
};

function mockBackend(rows: DefectRow[] = ROWS, flow: Record<string, unknown> = DEFAULT_FLOW) {
  calls.length = 0;
  importFails = false;
  platformConfigured = false;
  linkListEmpty = false;
  linkListItems = null;
  linkAddResult = null;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    // D327：导入是 multipart，body 是 FormData——JSON.parse 会当场炸，所以先分流再记 calls。
    const form = init?.body instanceof FormData ? init.body : undefined;
    const body = form ? undefined : (init?.body ? JSON.parse(String(init.body)) : undefined);
    calls.push({ url, method, body, ...(form ? { form } : {}) });
    if (url.includes("/defect-statuses")) return resp(200, flow);
    // 缺口⑧：平台三端点（目录 / 配置 / 同步）。platformConfigured 开关切 configured 状态。
    if (url.includes("/defects/platforms") && method === "GET") {
      return resp(200, { items: [
        { name: "jira", label: "Jira", configured: platformConfigured },
        { name: "tapd", label: "Tapd", configured: false },
        { name: "zentao", label: "ZenTao", configured: false },
        { name: "azure_devops", label: "Azure DevOps", configured: false },
      ] });
    }
    if (url.includes("/defects/platforms/config") && method === "POST") {
      platformConfigured = true;
      return resp(200, { project_id: body.project_id, platform: body.platform,
        platform_url: body.platform_url, project_key: body.project_key, configured: true });
    }
    if (url.includes("/defects/platforms/sync") && method === "POST") {
      return resp(200, { platform: body.platform, synced: 0, stub: true });
    }
    // D327（审计 A8）：模板与 xlsx 导出走 getBlob，成功要 blob()、失败要 json 信封。
    if (url.includes("/defects/import-template") && method === "GET") {
      return { ok: true, status: 200, blob: async () => new Blob(["tpl"]),
        json: async () => ({}) } as unknown as Response;
    }
    if (url.includes("/defects/export-xlsx") && method === "GET") {
      return { ok: true, status: 200, blob: async () => new Blob(["xlsx"]),
        json: async () => ({}) } as unknown as Response;
    }
    if (url.includes("/defects/import") && method === "POST") {
      if (importFails) {
        return resp(422, { code: "import_invalid", message: "导入校验未通过，共 2 行有问题",
          details: { errors: [{ row: 2, message: "标题不能为空" }, { row: 4, message: "严重程度不认识：超纲" }],
                     rows: 3 } });
      }
      return resp(200, { created: 3, rows: 3 });
    }
    if (url.includes("/filter-meta")) return resp(200, DEFECT_META);
    if (url.includes("/saved-views")) return resp(200, []);
    if (url.includes("/projects/p1/members")) {
      return resp(200, { items: [{ user_id: "u2", account: "li", name: "李四" }] });
    }
    if (url.includes("/templates?") && method === "GET") {
      return resp(200, { items: [{ id: "tpl1", project_id: "p1", scene: "bug",
        name: "系统默认（缺陷）", description: null, internal: true, is_default: true,
        sort: 0, field_count: 0, created_at: null, updated_at: null }] });
    }
    if (/\/templates\/tpl1(\?|$)/.test(url) && method === "GET") {
      return resp(200, { id: "tpl1", project_id: "p1", scene: "bug", name: "系统默认（缺陷）",
        description: null, internal: true, is_default: true, sort: 0, field_count: 0,
        created_at: null, updated_at: null, fields: [] });
    }
    if (url.includes("/defect-link-candidates")) {
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const type = q.get("case_type");
      const items = type === "functional_case"
        ? [{ id: "fc1", name: "登录成功", status: "normal" }]
        : [{ id: "s1", name: "结算场景", status: "normal" }];
      return resp(200, { items, total: items.length });
    }
    if (url.includes("/defect-links") && method === "POST") {
      const ids = ((body ?? {}) as { case_ids?: string[] }).case_ids ?? [];
      if (linkAddResult === "throw") {
        return resp(500, { code: "link_failed", message: "关联服务没响应", details: {} });
      }
      if (linkAddResult) return resp(201, linkAddResult);
      return resp(201, { created: ids.length, skipped: 0 });
    }
    // 详情/评论/关联要先于列表判断
    if (/\/defects\/d1\/comments(\?|$)/.test(url) && method === "GET") {
      const c: DefectComment = { id: "c1", defect_id: "d1", parent_id: null, content: "复现了",
        reply_user_id: null, reply_user_name: null, created_by: "u2", created_by_name: "李四",
        created_at: "2026-11-22T11:00:00+08:00", updated_at: null, children: [] };
      return resp(200, { items: [c], total: 1 });
    }
    if (/\/defects\/d1\/case-links(\?|$)/.test(url) && method === "GET") {
      // 默认那一条「结算场景」不能动：缺陷详情那组用例正在断言它被画出来。
      if (linkListEmpty) return resp(200, { items: [], total: 0 });
      if (linkListItems) return resp(200, { items: linkListItems, total: linkListItems.length });
      return resp(200, { items: [{ id: "l1", defect_id: "d1", case_type: "scenario", case_id: "s1",
        case_name: "结算场景", case_exists: true, created_by: "u1", created_at: null }], total: 1 });
    }
    if (/\/defects\/d1\/comments(\?|$)/.test(url) && method === "POST") {
      return resp(201, { id: "c9", defect_id: "d1", parent_id: body.parent_id, content: body.content,
        reply_user_id: null, reply_user_name: null, created_by: "u1", created_by_name: "张三",
        created_at: null, updated_at: null, children: [] });
    }
    if (/\/defects\/d1\/follow(\?|$)/.test(url) && method === "POST") {
      return resp(200, { following: true, follower_count: 1 });
    }
    if (/\/defects\/d1(\?|$)/.test(url) && method === "GET") {
      return resp(200, rows[0]);
    }
    if (/\/defects\/d1(\?|$)/.test(url) && method === "PATCH") {
      return resp(200, { ...rows[0], ...body });
    }
    if (/\/defects\/d1\/delete(\?|$)/.test(url) && method === "POST") return resp(200, { ok: true, affected: 1 });
    if (/\/defects\/d1\/restore(\?|$)/.test(url) && method === "POST") return resp(200, { ...rows[0], recycled: false });
    if (/\/defects\/batch-delete$/.test(url) && method === "POST") {
      return resp(200, { ok: true, affected: ((body ?? {}) as { defect_ids: string[] }).defect_ids.length });
    }
    if (/\/defects\/batch-update$/.test(url) && method === "POST") {
      return resp(200, { ok: true, affected: ((body ?? {}) as { defect_ids: string[] }).defect_ids.length });
    }
    if (/\/defects\?/.test(url) && method === "GET") {
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const recycled = q.get("recycled") === "true";
      const items = recycled
        ? rows.map((r) => ({ ...r, recycled: true, delete_user: "u1", delete_user_name: "张三",
            delete_time: "2026-11-22T12:00:00+08:00" }))
        : rows;
      return resp(200, { items, next_cursor: null, total: items.length });
    }
    if (url.endsWith("/defects") && method === "POST") {
      return resp(201, { ...row("d9"), ...body });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

afterEach(cleanup);
beforeEach(() => {
  cleanup();
  localStorage.clear();
  // D682 ③：草稿走 sessionStorage（键 tp-defect-draft:<run_id>），不清的话上一条用例
  // 存的草稿会被下一条用例读到 —— 「不该预填」的用例读到前一条的现场，假绿。
  sessionStorage.clear();
  // 2026-12-03：P2 列默认收起。本文件验的就是这些列/选择器，显式打开全部列。
  localStorage.setItem("tp.listCols.defect", JSON.stringify({ hidden: [] }));
  mockBackend();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

function listReqs(): typeof calls {
  return calls.filter((c) => c.method === "GET" && /\/defects\?/.test(c.url));
}

/** F-9：关联写入的次数与分组全靠这个（POST /defect-links）。 */
function linkAddPosts(): typeof calls {
  return calls.filter((c) => c.method === "POST" && c.url.includes("/defect-links"));
}

function renderList(): void {
  render(<MemoryRouter><DefectsPage /></MemoryRouter>);
}

/** 工具栏「更多」：导出/模板/导入收进菜单（工具栏可见控件 ≤8）。 */
async function openDefectMore(): Promise<void> {
  fireEvent.click(screen.getByTestId("defect-more"));
  await screen.findByTestId("defect-template");
}

/** 批量入口 2026-12-11：行首勾选列右侧的竖排 ⋮（行尾横向 ⋯ 只管本行）。 */
async function openDefectBatchMenu(): Promise<HTMLElement> {
  fireEvent.click(screen.getAllByTestId("batch-menu-trigger")[0]);
  return screen.findByTestId("defect-batchbar");
}

// 缺口⑧：平台同步入口在「更多」菜单里（工具栏可见控件 ≤8）。
async function openPlatformMenu(): Promise<void> {
  fireEvent.click(screen.getByTestId("defect-more"));
  await screen.findByTestId("defect-platform-sync");
  fireEvent.click(screen.getByTestId("defect-platform-sync"));
  await screen.findByTestId("defect-platform-modal");
}

describe("缺陷列表", () => {
  it("渲染行、状态中文与总条数；写钮按权限出现", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    expect(screen.getByText("支付超时")).toBeTruthy();
    expect(screen.getByText("处理中")).toBeTruthy();
    expect(screen.getByTestId("list-pager").textContent).toContain("共 2 条");
    expect(screen.getByTestId("defect-new")).toBeTruthy();
    expect(screen.getAllByTestId("defect-row-actions").length).toBe(2);
    expect(screen.getAllByTestId("defect-edit").length).toBe(2);
    expect(screen.getAllByTestId("defect-copy").length).toBe(2);
    expect(screen.getAllByTestId("defect-del").length).toBe(2);
    expect(listReqs()).toHaveLength(1);
    expect(listReqs()[0].url).not.toContain("recycled=true");
  });

  it("D267：状态列按项目状态图渲染自定义名（不是内置词表），且请求带 project_id", async () => {
    mockBackend(ROWS, {
      ...DEFAULT_FLOW,
      customized: true,
      statuses: DEFAULT_FLOW.statuses.map((s) => (s.key === "in_process" ? { ...s, name: "正在处理" } : s)),
    });
    renderList();
    await waitFor(() => expect(screen.getByText("正在处理")).toBeTruthy());
    expect(screen.queryByText("处理中")).toBeNull();
    const flowReq = calls.find((c) => c.method === "GET" && c.url.includes("/defect-statuses"));
    expect(flowReq?.url).toContain("project_id=p1");
  });

  it("READONLY：新建/删除/编辑都不在 DOM", async () => {
    useAuth.setState({ project: READONLY });
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    expect(screen.queryByTestId("defect-new")).toBeNull();
    expect(screen.queryByTestId("defect-edit")).toBeNull();
    expect(screen.queryByTestId("defect-copy")).toBeNull();
    expect(screen.queryByTestId("defect-del")).toBeNull();
  });

  it("切回收站：请求下推 recycled=true，并画删除人/删除时间", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    fireEvent.click(screen.getByTestId("defect-recycled"));
    await waitFor(() => expect(listReqs().some((c) => c.url.includes("recycled=true"))).toBe(true));
    await waitFor(() => expect(screen.getByText("删除人")).toBeTruthy());
    expect(screen.getByText("删除时间")).toBeTruthy();
    expect(screen.getAllByTestId("defect-row-actions").length).toBe(2);
    expect(screen.getAllByTestId("defect-restore").length).toBe(2);
    expect(screen.getAllByTestId("defect-purge").length).toBe(2);
    expect(screen.queryByTestId("defect-edit")).toBeNull();
    expect(screen.queryByTestId("defect-copy")).toBeNull();
  });

  it("新建：POST body 逐字段", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    fireEvent.click(screen.getByTestId("defect-new"));
    // 模板/字段是弹窗打开后异步拉的；等列表 + 详情两次请求都回来再保存
    await waitFor(() => expect(calls.some((c) => c.url.includes("/templates?"))).toBe(true));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/templates/tpl1"))).toBe(true));
    fireEvent.change(screen.getByTestId("defect-field-title"), { target: { value: "新缺陷" } });
    fireEvent.click(screen.getByTestId("defect-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/defects"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ project_id: "p1", title: "新缺陷", priority: "P2", tags: [],
        // D280：来源/严重程度未填就是 null（未评估不冒充「一般」）
        source: null, severity: null });
    });
  });

  it("D289：新建页两栏满高，状态默认状态图起始态并随 POST 提交", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    fireEvent.click(screen.getByTestId("defect-new"));
    await waitFor(() => expect(screen.getByTestId("defect-form-side")).toBeTruthy());
    expect(document.querySelector(".tp-record-editor--side-right")).toBeTruthy();
    expect(within(screen.getByTestId("defect-form-side")).getByText("新建")).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.url.includes("/templates/tpl1"))).toBe(true));
    fireEvent.change(screen.getByTestId("defect-field-title"), { target: { value: "带状态缺陷" } });
    fireEvent.click(screen.getByTestId("defect-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/defects"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ title: "带状态缺陷", status: "new" });
    });
  });

  it("D289：编辑页回显当前状态，PATCH 带上 status", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    fireEvent.click(screen.getAllByTestId("defect-edit")[0]);
    await waitFor(() => expect(screen.getByTestId("defect-form-side")).toBeTruthy());
    expect(within(screen.getByTestId("defect-form-side")).getByText("处理中")).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.url.includes("/templates/tpl1"))).toBe(true));
    fireEvent.change(screen.getByTestId("defect-field-title"), { target: { value: "改名缺陷" } });
    fireEvent.click(screen.getByTestId("defect-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "PATCH" && /\/defects\/d1$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ title: "改名缺陷", status: "in_process" });
    });
  });

  it("删除：POST + body（不是 GET）", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    fireEvent.click(screen.getAllByTestId("defect-del")[0]);
    const ok = await screen.findByRole("button", { name: "放入回收站" });
    fireEvent.click(ok);
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/defects\/d1\/delete$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", defect_id: "d1" });
    });
  });

  it("D216 空条件不拼 filter；应用「标题包含 登录」后下一次列表请求带条件 JSON", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    expect(listReqs()[0].url).not.toContain("filter="); // 空条件整个参数不上线（不是 filter=）
    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const cond = await within(panel).findByTestId("lt-cond-row");
    fireEvent.change(within(cond).getByTestId("lt-val-text"), { target: { value: "登录" } });
    fireEvent.click(within(panel).getByTestId("lt-apply"));
    await waitFor(() => expect(listReqs().length).toBe(2));
    // 字段名来自后端 meta 的第一项（title），前端不自列字段
    const raw = new URL(listReqs()[1].url, "http://x").searchParams.get("filter");
    expect(JSON.parse(raw!)).toEqual({
      search_mode: "AND",
      conditions: [{ field: "title", operator: "CONTAINS", value: "登录" }],
    });
  });

  it("D280 严重程度画中文标签、未评估画「—」；来源原样显示", async () => {
    mockBackend([
      row("d1", { title: "登录失败", severity: "critical", source: "客户反馈" }),
      row("d2", { title: "支付超时" }),
    ]);
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    expect(screen.getAllByTestId("defect-row-severity").map((n) => n.textContent))
      .toEqual(["致命", "—"]);
    expect(screen.getAllByTestId("defect-row-source").map((n) => n.textContent))
      .toEqual(["客户反馈", "—"]);
  });

  it("D216 列设置勾掉「标签」只藏那一列（其余表头原样）", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    const thead = () => document.querySelector(".ant-table-thead")?.textContent ?? "";
    expect(thead()).toContain("标签");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    expect(labels).toEqual(["缺陷ID", "缺陷标题", "缺陷平台", "创建人", "缺陷来源", "缺陷描述", "用例数",
      "创建时间", "更新时间", "严重程度", "处理人", "状态", "优先级", "平台状态", "标签",
      "自定义字段", "评论", "关注", "更新人"]);
    fireEvent.click(boxes[labels.indexOf("标签")]);
    await waitFor(() => expect(thead()).not.toContain("标签"));
    expect(thead()).toContain("优先级");
  });
});

describe("缺陷详情", () => {
  beforeEach(() => {
    mockBackend([row("d1", { title: "登录失败", status: "in_process", tags: ["回归"] })]);
  });

  function renderDetail(): void {
    render(
      <MemoryRouter initialEntries={["/defects/d1"]}>
        <Routes><Route path="/defects/:id" element={<DefectDetailPage />} /></Routes>
      </MemoryRouter>,
    );
  }

  it("渲染评论与关联用例；保存 PATCH 带声明位；关注走 POST", async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByTestId("defect-detail-title").textContent).toBe("登录失败"));
    expect(screen.getByText("复现了")).toBeTruthy();
    expect(screen.getByText("结算场景")).toBeTruthy();

    fireEvent.click(screen.getByTestId("defect-detail-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "PATCH" && /\/defects\/d1(\?|$)/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({
        project_id: "p1", title: "登录失败", description_set: true,
        handle_user_set: true, status: "in_process", tags: ["回归"],
      });
    });

    fireEvent.click(screen.getByTestId("defect-detail-follow"));
    await waitFor(() => {
      expect(calls.some((x) => x.method === "POST" && /\/defects\/d1\/follow(\?|$)/.test(x.url))).toBe(true);
    });
  });

  it("D1075 关联用例改 MS 风格表格：列头与行锚点 / 行内删除钮走 POST", async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByText("结算场景")).toBeTruthy());
    const table = document.querySelector('[data-testid="defect-other-links"] .ant-table') as HTMLElement;
    expect(table).toBeTruthy();
    const heads = Array.from(table.querySelectorAll(".ant-table-thead th"))
      .map((th) => (th.textContent ?? "").trim()).filter(Boolean);
    // D1077：按 MS TestCaseIssueList.vue 列序补 用例等级 / 所属模块 / 所属项目（挂入时间为本地原有）
    expect(heads).toEqual(["ID", "名称", "用例等级", "类型", "所属模块", "所属项目", "挂入时间"]);
    expect(screen.getAllByTestId("defect-link-row").length).toBe(1);
    fireEvent.click(screen.getByTestId("defect-link-remove"));
    await waitFor(() => expect(calls.some((x) => x.method === "POST"
      && x.url.includes("/defect-links/l1/delete"))).toBe(true));
  });

  it("D1077 关联用例表补只读列：等级色块 / 所属模块只拼 /路径 / 所属项目独立列 / 缺失行全画 —", async () => {
    linkListItems = [
      { id: "l1", defect_id: "d1", case_type: "scenario", case_id: "s1", case_name: "结算场景",
        case_exists: true, priority: "P1", module_id: "m2", module_path: "父/子",
        project_name: "演示项目", created_by: "u1", created_at: null },
      { id: "l2", defect_id: "d1", case_type: "functional_case", case_id: "fc-1234567890",
        case_name: null, case_exists: false, priority: null, module_id: null,
        module_path: null, project_name: null, created_by: "u1", created_at: null },
    ];
    renderDetail();
    await waitFor(() => expect(screen.getAllByTestId("defect-link-row").length).toBe(2));
    const table = document.querySelector('[data-testid="defect-other-links"] .ant-table') as HTMLElement;
    const heads = Array.from(table.querySelectorAll(".ant-table-thead th"))
      .map((th) => (th.textContent ?? "").trim()).filter(Boolean);
    expect(heads).toEqual(["ID", "名称", "用例等级", "类型", "所属模块", "所属项目", "挂入时间"]);
    // 等级是 tp-prio 色块；所属模块是 "/父/子" 不带项目名（MS nodePath 口径）；项目名另列
    const prio = screen.getByText("P1");
    expect(prio.className).toContain("tp-prio tp-prio--p1");
    expect(screen.getByText("/父/子")).toBeTruthy();
    expect(screen.getByText("演示项目")).toBeTruthy();
    // 缺失行：名称仍是「对象已不存在」，三个只读列不拿当前项目回填，一律「—」
    const rows = screen.getAllByTestId("defect-link-row");
    expect(rows[1].textContent).toContain("对象已不存在（fc-12345）");
    const missingCells = Array.from(rows[1].querySelectorAll("td")).map((td) => (td.textContent ?? "").trim());
    // 列序 0 ID / 1 名称 / 2 用例等级 / 3 类型 / 4 所属模块 / 5 所属项目 / 6 挂入时间 / 7 删除钮
    expect([missingCells[2], missingCells[4], missingCells[5]]).toEqual(["—", "—", "—"]);
  });

  it("关联弹层支持「功能用例」（D207）：选中后候选请求带 case_type=functional_case", async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByTestId("defect-link-add")).toBeTruthy());
    fireEvent.click(screen.getByTestId("defect-link-add"));
    const trigger = screen.getByTestId("defect-link-type")
      .querySelector(".ant-select-selector") as HTMLElement;
    fireEvent.mouseDown(trigger);
    const opt = await screen.findByText("功能用例", {
      selector: ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
    });
    fireEvent.click(opt);
    await waitFor(() => {
      expect(calls.some((x) => x.method === "GET"
        && x.url.includes("/defect-link-candidates")
        && x.url.includes("case_type=functional_case"))).toBe(true);
    });
  });

  it("评论提交：POST comments；回复带 parent_id", async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByTestId("defect-comment-input")).toBeTruthy());
    fireEvent.change(screen.getByTestId("defect-comment-input"), { target: { value: "我也遇到了" } });
    fireEvent.click(screen.getByTestId("defect-comment-submit"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/defects\/d1\/comments(\?|$)/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ project_id: "p1", content: "我也遇到了", parent_id: null });
    });
  });
});

// ── D327（审计 A8）：Excel 模板 / 导入 / xlsx 导出 ────────────────────────────
// 钉的四条：① 模板与 xlsx 导出是 GET blob（不是 JSON）；② 导入把文件与 project_id
// 一起塞进 multipart；③ 后端 422 的 details.errors 按 Excel 行号原样列出，
// 且「一行都没写入」这句话由标题来说而不是前端猜测；④ 导入钮按写位隐藏、
// 模板与导出按读位保留（与「新建缺陷」同一把权限尺）。
describe("缺陷 Excel 导入导出（D327）", () => {
  it("下载模板 / 导出 Excel：GET blob 真发出", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    await openDefectMore();
    fireEvent.click(screen.getByTestId("defect-template"));
    await waitFor(() => expect(calls.some((c) => c.method === "GET"
      && c.url.includes("/defects/import-template") && c.url.includes("project_id=p1"))).toBe(true));
    await openDefectMore();
    fireEvent.click(screen.getByTestId("defect-export-xlsx"));
    await waitFor(() => expect(calls.some((c) => c.method === "GET"
      && c.url.includes("/defects/export-xlsx"))).toBe(true));
  });

  it("选文件即导入：multipart 带 project_id 与文件；成功后刷新列表", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    const before = listReqs().length;
    fireEvent.change(screen.getByTestId("defect-import-input"),
      { target: { files: [new File(["x"], "QUE_XIN.xlsx")] } });
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.includes("/defects/import"));
      expect(c).toBeTruthy();
      expect(c!.form?.get("project_id")).toBe("p1");
      expect((c!.form?.get("file") as File).name).toBe("QUE_XIN.xlsx");
    });
    await waitFor(() => expect(listReqs().length).toBeGreaterThan(before));
  });

  it("422：整批零写入，错误按 Excel 行号列出", async () => {
    importFails = true;
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    fireEvent.change(screen.getByTestId("defect-import-input"),
      { target: { files: [new File(["x"], "bad.xlsx")] } });
    await waitFor(() => expect(screen.getByText("导入未通过（一行都没写入）")).toBeTruthy());
    expect(screen.getByText("第 2 行：标题不能为空")).toBeTruthy();
    expect(screen.getByText("第 4 行：严重程度不认识：超纲")).toBeTruthy();
    // 列表没被刷新 = 前端没假装成功（只有成功分支才 load）
    expect(listReqs()).toHaveLength(1);
  });

  it("READONLY：模板/导出不缺席，导入钮不在 DOM", async () => {
    useAuth.setState({ project: READONLY });
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    await openDefectMore();
    expect(screen.getByTestId("defect-template")).toBeTruthy();
    expect(screen.getByTestId("defect-export-xlsx")).toBeTruthy();
    expect(screen.queryByTestId("defect-import")).toBeNull();
  });
});

// ── D395：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）────────────────
// 205 条 = 两页拉取（200 + 5），钉住「所有数据」按当前筛选翻完，而不是只勾当前页。
function mockManyDefects(total: number): void {
  const all = Array.from({ length: total }, (_, i) =>
    row("d" + (i + 1), i === 0 ? { title: "登录失败" } : { title: "缺陷" + (i + 1) }));
  const base = global.fetch;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (/\/defects\?/.test(url) && method === "GET") {
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const size = Number(q.get("size") ?? 20);
      const cur = Number(q.get("current") ?? 1);
      const recycled = q.get("recycled") === "true";
      const items = all.slice((cur - 1) * size, cur * size)
        .map((r) => (recycled ? { ...r, recycled: true } : r));
      calls.push({ url, method, body: undefined });
      return resp(200, { items, next_cursor: null, total: all.length });
    }
    return base(input as RequestInfo | URL, init);
  }) as unknown as typeof fetch;
}

const size200DefectCalls = (): number => calls.filter((c) =>
  c.method === "GET" && /\/defects\?/.test(c.url) && new URLSearchParams(
    c.url.slice(c.url.indexOf("?") + 1)).get("size") === "200").length;

describe("D395 表头全选范围", () => {
  it("选择所有数据：按 200/页翻页拉全量，批量删除带全部 205 个 id", async () => {
    mockManyDefects(205);
    renderList();
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 205 条"));

    fireEvent.click(screen.getByTestId("defect-sel-scope"));
    await waitFor(() => expect(screen.getByTestId("defect-sel-menu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("defect-sel-menu")).getByText("选择所有数据（共 205 条）"));
    // 全选要先按 200/页把 205 条拉回来（异步）：等行复选框落成勾上再展开菜单。
    await waitFor(() => {
      const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=checkbox]"));
      expect(boxes.length > 0 && boxes.every((b) => b.checked)).toBe(true);
    });
    expect((await openDefectBatchMenu()).textContent).toContain("批量处理（选中 205 项）");
    expect(size200DefectCalls()).toBe(2); // 200 + 5 两页

    fireEvent.click(screen.getByTestId("defect-batch-delete"));
    const ok = await screen.findByRole("button", { name: "放入回收站" });
    fireEvent.click(ok);
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/defects\/batch-delete$/.test(x.url));
      expect(c).toBeTruthy();
      expect((c!.body as { defect_ids: string[] }).defect_ids.length).toBe(205);
    });
  });

  it("选择可见数据：只勾当前页 10 条，不发 size=200 的翻页请求", async () => {
    mockManyDefects(205);
    renderList();
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 205 条"));
    const before = size200DefectCalls();

    fireEvent.click(screen.getByTestId("defect-sel-scope"));
    await waitFor(() => expect(screen.getByTestId("defect-sel-menu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("defect-sel-menu")).getByText("选择可见数据（共 10 条）"));
    await waitFor(() => {
      const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=checkbox]"));
      expect(boxes.length > 0 && boxes.every((b) => b.checked)).toBe(true);
    });
    expect((await openDefectBatchMenu()).textContent).toContain("批量处理（选中 10 项）");
    expect(size200DefectCalls()).toBe(before);
  });
});
// ── F-9：行「复制」── 建新单 + 把源单已关联的用例带过来 ─────────────────────────
// 钉的四类事实（按「说谎成本」从高到低排）：
// ① **原缺陷一个字都不动**：断言 PATCH /defects/{id} 一次都没发（不是断言界面写了什么）。
//    这一条是整个功能唯一不可逆的错法——把源缺陷当 editing 传进抽屉就变成改掉原单。
// ② POST body 逐字段来自源值（描述/优先级/严重程度/来源/标签/模板/自定义字段），
//    而 handle_user_id 为空、status 是状态图起始态（不是源的状态）。
// ③ 关联按 case_type 分组逐组提交：POST /defect-links 一次只吃一类（schemas.py:230 的单值白名单），
//    混着传是 422。所以钉「调了几次、每次带哪几个 id」。
// ④ toast 的每一句话都对得上后端事实：没权限不问后端、有没带过来的就报出条数、
//    已删用例（后端对它是整组 422）摘出来计入没带过来说、addLinks 失败时缺陷
//    **已经建出来了**所以文案里不许出现「失败」。
describe("F-9 行复制", () => {
  const FULL = row("d1", {
    title: "登录失败", description: "## 复现步骤\n1. 打开登录页", status: "in_process",
    priority: "P1", severity: "major", source: "客户反馈", tags: ["回归", "线上"],
    handle_user_id: "u2", handle_user_name: "李四",
    custom_fields: { f_env: "prod" },
  });

  /** antd 的 message 挂在 body 的共享 holder 上，`message.destroy()`（test.setup 的 afterEach）
   *  只是发起关闭，jsdom 里没有 motionend，节点会留下。本文件前面的用例弹过「已保存」
   *  「导入成功」，不清掉的话 toasts() 读到的是别人的 toast——断言会绿得毫无意义。
   *  摘 wrapper 而不摘 holder：holder 是 antd 缓存的，删了后续 toast 一条都不再渲染
   *  （CaseList.d332.test.tsx 的 afterEach 同一条坑）。 */
  beforeEach(() => {
    document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
  });

  /** 等异步链走完再断言 toast：轮询有次数上限，不用 waitFor 重试有副作用的点击。 */
  function toastList(): string[] {
    return Array.from(document.querySelectorAll(".ant-message-notice-content"))
      .map((n) => n.textContent ?? "");
  }

  /** 返回**第一条命中**的 toast 原文。取单条而不是拼全文：写失败时 client 会另弹一条
   *  message.error，那句是后端的词，不归本页口径管——拼一起断言会把别人的话算到我头上。 */
  async function waitForToast(rx: RegExp): Promise<string> {
    for (let i = 0; i < 100; i += 1) {
      const hit = toastList().find((t) => rx.test(t));
      if (hit) return hit;
      await new Promise((r) => setTimeout(r, 20));
    }
    throw new Error("等不到含 " + rx + " 的 toast，实际是：" + JSON.stringify(toastList()));
  }

  /** 关联桩走参数而不是模块开关：openCopyDrawer 里的 mockBackend() 会重置模块开关，
   *  在调用它之前置位的值会被无声抹掉（第一版就是这么测出「假绿」的）。 */
  type CopyStub = {
    /** 源缺陷的关联返回；"empty" = 一条都没有。 */
    links?: DefectLink[] | "empty";
    /** POST /defect-links 的返回；"throw" = 后端报错。 */
    add?: { created: number; skipped: number } | "throw";
    perms?: string[];
  };

  async function openCopyDrawer(src: DefectRow, stub: CopyStub = {}): Promise<void> {
    if (stub.perms) {
      useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER", my_perms: stub.perms } });
    }
    mockBackend([src, row("d2")]);
    if (stub.links === "empty") linkListEmpty = true;
    else if (stub.links) linkListItems = stub.links;
    if (stub.add) linkAddResult = stub.add;
    renderList();
    await waitFor(() => expect(screen.getByText(src.title)).toBeTruthy());
    fireEvent.click(screen.getAllByTestId("defect-copy")[0]);
    await waitFor(() => expect(screen.getByTestId("defect-form-side")).toBeTruthy());
    await waitFor(() => expect(calls.some((c) => c.url.includes("/templates/tpl1"))).toBe(true));
  }

  function posts(): typeof calls {
    return calls.filter((c) => c.method === "POST" && /\/defects$/.test(c.url));
  }

  it("行操作按「编辑 → 复制 → 删除」排序，圆形图标颜色对位 MS", async () => {
    mockBackend();
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    const edit = screen.getAllByTestId("defect-edit")[0];
    const copy = screen.getAllByTestId("defect-copy")[0];
    const del = screen.getAllByTestId("defect-del")[0];
    expect([edit.getAttribute("aria-label"), copy.getAttribute("aria-label"), del.getAttribute("aria-label")])
      .toEqual(["编辑", "复制", "删除"]);
    // 文档顺序（行内由 RowActions operators 渲染）
    const order = Array.from(
      edit.parentElement!.querySelectorAll<HTMLElement>("button[aria-label]"),
    ).map((n) => n.getAttribute("aria-label"));
    expect(order).toEqual(["编辑", "复制", "删除"]);
    expect(edit.className).toContain("tp-rowactions-op--primary");
    expect(copy.className).toContain("tp-rowactions-op--success");
    expect(del.className).toContain("tp-rowactions-op--danger");
  });

  it("抽屉是新建态：标题带（副本）、状态回起始态、处理人为空", async () => {
    await openCopyDrawer(FULL);
    expect((screen.getByTestId("defect-field-title") as HTMLInputElement).value)
      .toBe("登录失败（副本）");
    // 抽屉标题说「复制缺陷：<源标题>」——让人知道在建新的，不是在原单上改
    expect(document.querySelector(".tp-shell-title")?.textContent).toBe("复制缺陷：登录失败");
    // 状态：源是 in_process，复制必须回状态图起始态 new
    expect(within(screen.getByTestId("defect-form-side")).getByText("新建")).toBeTruthy();
    // 处理人留空（placeholder 在 DOM 上；有值时它被选中的 label 替掉）
    const handle = screen.getByTestId("defect-field-handle");
    expect(handle.querySelector(".ant-select-selection-placeholder")?.textContent).toBe("未指派");
    expect(handle.querySelector(".ant-select-selection-item")).toBeNull();
  });

  it("确认走 POST /defects，且一次 PATCH 都没有（原缺陷不变）", async () => {
    await openCopyDrawer(FULL);
    const listBefore = listReqs().length;
    fireEvent.click(screen.getByTestId("defect-save"));
    await waitFor(() => expect(posts().length).toBe(1));
    // 唯一不可逆的错法：把源单当 editing 就会发 PATCH /defects/d1。断言请求没发出。
    expect(calls.filter((c) => c.method === "PATCH")).toEqual([]);
    expect(calls.some((c) => /\/defects\/d1\/delete/.test(c.url))).toBe(false);
    expect((posts()[0].body as { title: string }).title).toBe("登录失败（副本）");
    // 新单要能在列表里看见 = 刷新发过
    expect(listReqs().length).toBeGreaterThan(listBefore);
  });

  it("描述/优先级/严重程度/来源/标签/模板/自定义字段按源值发出；处理人为空、状态是起始态", async () => {
    await openCopyDrawer(FULL);
    fireEvent.click(screen.getByTestId("defect-save"));
    await waitFor(() => expect(posts().length).toBe(1));
    expect(posts()[0].body).toMatchObject({
      project_id: "p1",
      title: "登录失败（副本）",
      description: "## 复现步骤\n1. 打开登录页",
      priority: "P1",
      severity: "major",
      source: "客户反馈",
      tags: ["回归", "线上"],
      template_id: "tpl1",
      custom_fields: { f_env: "prod" },
      // 留空与重置（计划口径：复制出来是要有人接着办的）
      handle_user_id: null,
      status: "new",
    });
  });

  it("源缺陷没有关联 → 一条关联请求都不发，toast 只有「缺陷已复制」", async () => {
    await openCopyDrawer(FULL, { links: "empty" });
    fireEvent.click(screen.getByTestId("defect-save"));
    expect(await waitForToast(/缺陷已复制/)).toBe("缺陷已复制");
    expect(calls.some((c) => c.url.includes("/defect-links"))).toBe(false);
  });

  it("关联按 case_type 分组：2 条 api_case + 1 条 scenario → POST /defect-links 恰好两次", async () => {
    // 一次调用只吃一个 case_type（后端 DefectLinkAddIn.case_type 是单值白名单），
    // 所以混合类型必须拆开投。写成一次混传会被后端 422，这条钉的就是「拆了」。
    await openCopyDrawer(FULL, { links: [
      { id: "l1", defect_id: "d1", case_type: "api_case", case_id: "a1", case_name: "下单成功",
        case_exists: true, created_by: "u1", created_at: null },
      { id: "l2", defect_id: "d1", case_type: "api_case", case_id: "a2", case_name: "下单超时",
        case_exists: true, created_by: "u1", created_at: null },
      { id: "l3", defect_id: "d1", case_type: "scenario", case_id: "s1", case_name: "结算场景",
        case_exists: true, created_by: "u1", created_at: null },
    ] });
    fireEvent.click(screen.getByTestId("defect-save"));
    const createdId = "d9"; // mockBackend 的 POST /defects 固定回 id=d9
    await waitFor(() => expect(linkAddPosts().length).toBe(2));
    const byType = new Map(linkAddPosts().map((c) => [
      (c.body as { case_type: string }).case_type,
      (c.body as { case_ids: string[] }).case_ids,
    ]));
    expect(byType.get("api_case")).toEqual(["a1", "a2"]);
    expect(byType.get("scenario")).toEqual(["s1"]);
    // 挂到新建出来的那条上，不是源单
    for (const c of linkAddPosts()) {
      expect((c.body as { defect_id: string }).defect_id).toBe(createdId);
      expect((c.body as { project_id: string }).project_id).toBe("p1");
    }
    expect(await waitForToast(/缺陷已复制/)).toBe("缺陷已复制，3 条关联用例一并带过来");
  });

  it("已删用例（case_exists=false）摘出去单独计数，不发给后端（否则整组 422）", async () => {
    // 后端对「有 id 不存在」是整组 422（services.py:942），发过去会连活用例一起带崩。
    // 摘掉的这条不是静默丢掉：并进「没能带过来」一起说。这条同时钉两件事——
    // 活用例 a1 单独发出（没被 a9 拖崩），且 a9 计入没带过来的 1 条。
    await openCopyDrawer(FULL, {
      links: [
        { id: "l1", defect_id: "d1", case_type: "api_case", case_id: "a1", case_name: "下单成功",
          case_exists: true, created_by: "u1", created_at: null },
        { id: "l9", defect_id: "d1", case_type: "api_case", case_id: "a9", case_name: null,
          case_exists: false, created_by: "u1", created_at: null },
      ],
    });
    fireEvent.click(screen.getByTestId("defect-save"));
    await waitFor(() => expect(linkAddPosts().length).toBe(1));
    // 只发活的那条，已删的 a9 不在请求里
    expect((linkAddPosts()[0].body as { case_ids: string[] }).case_ids).toEqual(["a1"]);
    expect(await waitForToast(/没能带过来/))
      .toBe("缺陷已复制，1 条关联用例一并带过来，1 条没能带过来");
  });

  it("全部是已删用例：一条 addLinks 都不发，如实报 0 带过来 2 没带过来", async () => {
    // 全摘空 → byType 为空 → 不发任何关联请求，也不能报成功。
    await openCopyDrawer(FULL, {
      links: [
        { id: "l1", defect_id: "d1", case_type: "api_case", case_id: "a1", case_name: null,
          case_exists: false, created_by: "u1", created_at: null },
        { id: "l2", defect_id: "d1", case_type: "scenario", case_id: "s1", case_name: null,
          case_exists: false, created_by: "u1", created_at: null },
      ],
    });
    fireEvent.click(screen.getByTestId("defect-save"));
    expect(linkAddPosts()).toHaveLength(0);
    expect(await waitForToast(/没能带过来/))
      .toBe("缺陷已复制，0 条关联用例一并带过来，2 条没能带过来");
  });

  it("后端 skipped（已关联/请求内重复）计入没带过来，不许报成全部成功", async () => {
    // 三条都活着（case_exists=true），后端 addLinks 回 {created:1, skipped:2}——
    // 这正是后端 skipped 的真实语义（已存在的关联跳过），不是已删用例。
    await openCopyDrawer(FULL, {
      links: [
        { id: "l1", defect_id: "d1", case_type: "api_case", case_id: "a1", case_name: "下单成功",
          case_exists: true, created_by: "u1", created_at: null },
        { id: "l2", defect_id: "d1", case_type: "api_case", case_id: "a2", case_name: "下单失败",
          case_exists: true, created_by: "u1", created_at: null },
        { id: "l3", defect_id: "d1", case_type: "api_case", case_id: "a3", case_name: "下单超时",
          case_exists: true, created_by: "u1", created_at: null },
      ],
      add: { created: 1, skipped: 2 },
    });
    fireEvent.click(screen.getByTestId("defect-save"));
    const t = await waitForToast(/2 条没能带过来/);
    expect(t).toBe("缺陷已复制，1 条关联用例一并带过来，2 条没能带过来");
    expect(t).not.toMatch(/3 条关联用例一并带过来/);
  });

  it("无 defect:link:update：一条关联请求都不发，文案说清是权限问题", async () => {
    // 能建单不等于能关联：defect_link_add 认的是 defect:link:update（services.py:930），
    // create 位不蕴含它。所以这里给一个「能建、不能关联」的权限表。
    await openCopyDrawer(FULL, {
      perms: ["defect:defect:*", "defect:comment:*", "search:view:read"],
    });
    fireEvent.click(screen.getByTestId("defect-save"));
    expect(await waitForToast(/没有关联用例的权限/))
      .toBe("缺陷已复制，但关联用例没带过来（你没有关联用例的权限）");
    expect(linkAddPosts()).toHaveLength(0);
  });

  it("addLinks 报错：缺陷已经建出来了，文案不许出现「失败」", async () => {
    await openCopyDrawer(FULL, {
      links: [{ id: "l1", defect_id: "d1", case_type: "api_case", case_id: "a1", case_name: "下单成功",
        case_exists: true, created_by: "u1", created_at: null }],
      add: "throw",
    });
    fireEvent.click(screen.getByTestId("defect-save"));
    const t = await waitForToast(/关联用例没带过来/);
    expect(t).toBe("缺陷已复制，但关联用例没带过来");
    expect(t).not.toMatch(/失败/);
    // 单确实建了
    expect(posts()).toHaveLength(1);
  });

  it("links() 取失败不阻断复制：缺陷照建，文案指路去手动关联", async () => {
    await openCopyDrawer(FULL);
    // 关联读取这一条改挂在 500 上：在 openCopyDrawer 装好默认桩之后再包一层，
    // 所以只影响「点保存之后」那次读取，抽屉打开时的其它请求照走原桩。
    const base = global.fetch;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = String(input);
      if (/\/defects\/d1\/case-links/.test(u)) {
        calls.push({ url: u, method: (init?.method ?? "GET").toUpperCase(), body: undefined });
        return resp(500, { code: "boom", message: "关联读不到", details: {} });
      }
      return base(input as RequestInfo | URL, init);
    }) as unknown as typeof fetch;
    fireEvent.click(screen.getByTestId("defect-save"));
    expect(await waitForToast(/去新缺陷里手动关联/))
      .toBe("缺陷已复制，但关联用例没读到，去新缺陷里手动关联");
    expect(posts()).toHaveLength(1);
    expect(linkAddPosts()).toHaveLength(0);
  });

  it("无 defect:defect:create：行操作里没有「复制」", async () => {
    // 只给 update：编辑在、复制不在。这才是「复制要 create 位」这条门禁的阳性对照
    // （用 READONLY 会连 ⋯ 都不渲染，测不出是哪一枚位拦下来的）。
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["defect:defect:update", "search:view:read"] } });
    mockBackend();
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    expect(screen.getAllByTestId("defect-edit").length).toBe(2);
    expect(screen.queryByTestId("defect-copy")).toBeNull();
    expect(screen.queryByTestId("defect-del")).toBeNull();
  });

  it("回收站视图没有「复制」（已回收的单不是复制源）", async () => {
    mockBackend();
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    fireEvent.click(screen.getByTestId("defect-recycled"));
    await waitFor(() => expect(listReqs().some((c) => c.url.includes("recycled=true"))).toBe(true));
    await waitFor(() => expect(screen.getAllByTestId("defect-restore").length).toBe(2));
    expect(screen.queryByTestId("defect-copy")).toBeNull();
  });
});

// ────────────────── D682 ③：报告页「提缺陷」带来的现场草稿 ──────────────────
//
// 这一组钉的是**消费端**的四件事（造草稿与拼文案在 shared/defectDraft.test.ts 逐字钉，
// 报告页怎么点按钮在 reportDetail.test.tsx 钉 —— 那一段 sessionStorage 在这两侧之间
// 就是唯一的耦合面，所以它必须两头各钉一次）：
// ① ?draft=<run_id> 认一次就自动开抽屉并把标题/正文预填进去，指针三列跟着进 POST body；
// ② 地址栏里那个参数不留着（留着 = 刷一次页面又是一份草稿，看着像 bug）；
// ③ 草稿读不出来时说「带坏了」，并且**不带指针**（残缺的指针比没有指针更坏：
//    后端会按它去校验，越权/对不上就是 404/422，人在最前面看到的是保存失败）；
// ④ 「新建缺陷」是一颗普通的新建钮：带着草稿进来过一次，再点它不许还预填上一次的现场。
describe("D682 ③：消费报告页带来的执行现场草稿", () => {
  const DRAFT = {
    title: "【下单 断言失败】expected 200",
    description: "从执行报告里提的缺陷，现场如下。\n\n断言结果（共 2 条，其中 1 条未通过）：\n1. [败] equals a · 期望 200 · 实际 500",
    source_run_id: "r1",
    source_step_key: "post",
    source_row_no: 0,
  };

  /** useLocation().search 出现过的取值（相邻重复只记一次）。
   *  用探针组件而不是 window.location：MemoryRouter 从不写真实地址栏，
   *  拿 window.location.search 断言等于恒真（假绿）。记「出现过哪些值」而不是「最后一次」，
   *  这样「带来了」与「摘掉了」各自钉得住 —— 只看最后一次分不清是没摘还是压根没带。 */
  const locSeen: string[] = [];
  function LocationProbe(): null {
    const { search } = useLocation();
    // 写进 effect 而不是 render 里：render 阶段的副作用在 StrictMode 双跑下会重复记账
    useEffect(() => { if (locSeen[locSeen.length - 1] !== search) locSeen.push(search); }, [search]);
    return null;
  }

  function renderWithDraft(query: string): void {
    locSeen.length = 0;
    render(
      <MemoryRouter initialEntries={["/defects" + query]}>
        <LocationProbe />
        <Routes><Route path="/defects" element={<DefectsPage />} /></Routes>
      </MemoryRouter>,
    );
  }

  /** 等抽屉里的模板/状态图都回来 —— 预填发生在打开抽屉的那个 effect 里，
   *  但「保存」这条路径要等 flow 拉完（同文件「新建：POST body 逐字段」的等法）。 */
  async function drawerReady(): Promise<void> {
    await waitFor(() => expect(screen.getByTestId("defect-form-side")).toBeTruthy());
    await waitFor(() => expect(calls.some((c) => c.url.includes("/templates/tpl1"))).toBe(true));
  }

  it("?draft=r1：不开抽屉的空白列表不出现，直接开抽屉并预填标题与正文", async () => {
    sessionStorage.setItem("tp-defect-draft:r1", JSON.stringify(DRAFT));
    renderWithDraft("?draft=r1");
    await drawerReady();
    expect((screen.getByTestId("defect-field-title") as HTMLInputElement).value).toBe(DRAFT.title);
    expect((screen.getByTestId("defect-field-description") as HTMLTextAreaElement).value)
      .toBe(DRAFT.description);
    // 明说这份内容是哪来的、指向哪一步 —— 预填不标注，人以为是自己昨天写漏的
    const note = screen.getByTestId("defect-draft-note");
    expect(within(note).getByText("打开现场报告").getAttribute("href")).toBe("#/reports/r1");
    expect(note.textContent).toContain("post");
  });

  it("保存时指针三列一起进 POST body；成功后销掉草稿键", async () => {
    sessionStorage.setItem("tp-defect-draft:r1", JSON.stringify(DRAFT));
    renderWithDraft("?draft=r1");
    await drawerReady();
    fireEvent.click(screen.getByTestId("defect-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/defects"));
      expect(c).toBeTruthy();
      // 三列要么一起有、要么一起没有（后端 _check_scene_pointer 缺一半就是 422）
      expect(c!.body).toMatchObject({ title: DRAFT.title, source_run_id: "r1",
        source_step_key: "post", source_row_no: 0 });
    });
    await waitFor(() => expect(sessionStorage.getItem("tp-defect-draft:r1")).toBeNull());
  });

  it("认完一次就把 ?draft 从地址栏摘掉（刷页面不许再弹同一份草稿）", async () => {
    sessionStorage.setItem("tp-defect-draft:r1", JSON.stringify(DRAFT));
    renderWithDraft("?draft=r1");
    await drawerReady();
    await waitFor(() => expect(locSeen).toContain("?draft=r1"));
    await waitFor(() => expect(locSeen[locSeen.length - 1]).toBe(""));
  });

  it("存的内容坏了：说「带坏了」，并且 POST 不带指针", async () => {
    sessionStorage.setItem("tp-defect-draft:r1", "{不是 JSON");
    renderWithDraft("?draft=r1");
    await drawerReady();
    expect(screen.getByTestId("defect-draft-corrupt")).toBeTruthy();
    expect(screen.queryByTestId("defect-draft-note")).toBeNull();
    // 坏了就不预填 —— 表单是空的，不是半张草稿
    expect((screen.getByTestId("defect-field-title") as HTMLInputElement).value).toBe("");
    fireEvent.change(screen.getByTestId("defect-field-title"), { target: { value: "手工补的缺陷" } });
    fireEvent.click(screen.getByTestId("defect-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/defects"));
      expect(c).toBeTruthy();
      const body = c!.body as Record<string, unknown>;
      expect(body.title).toBe("手工补的缺陷");
      expect("source_run_id" in body).toBe(false);
      expect("source_step_key" in body).toBe(false);
      expect("source_row_no" in body).toBe(false);
    });
  });

  it("?draft 指向的键压根不存在：按普通新建走，不报错也不预填", async () => {
    renderWithDraft("?draft=r404");
    await drawerReady();
    expect(screen.queryByTestId("defect-draft-note")).toBeNull();
    expect(screen.queryByTestId("defect-draft-corrupt")).toBeNull();
    expect((screen.getByTestId("defect-field-title") as HTMLInputElement).value).toBe("");
  });

  it("草稿只能被用一次：保存成功后再点「新建缺陷」是空白表单", async () => {
    sessionStorage.setItem("tp-defect-draft:r1", JSON.stringify(DRAFT));
    renderWithDraft("?draft=r1");
    await drawerReady();
    fireEvent.click(screen.getByTestId("defect-save"));
    await waitFor(() => expect(sessionStorage.getItem("tp-defect-draft:r1")).toBeNull());
    await waitFor(() => expect(screen.queryByTestId("defect-form-side")).toBeNull());
    fireEvent.click(screen.getByTestId("defect-new"));
    await drawerReady();
    expect((screen.getByTestId("defect-field-title") as HTMLInputElement).value).toBe("");
    expect(screen.queryByTestId("defect-draft-note")).toBeNull();
    // 空白标题会被「标题必填」挡下（那正是「没预填」的证据），所以这里补一个标题再保存，
    // 验的是 POST body 里不许偷偷带上一次的现场。
    fireEvent.change(screen.getByTestId("defect-field-title"), { target: { value: "手工新建" } });
    fireEvent.click(screen.getByTestId("defect-save"));
    await waitFor(() => {
      const cs = calls.filter((x) => x.method === "POST" && x.url.endsWith("/defects"));
      expect(cs.length).toBe(2);
      // 第二份不许偷偷带上一次的现场（带到别的 run 上就是伪造现场）
      expect("source_run_id" in (cs[1]!.body as Record<string, unknown>)).toBe(false);
    });
  });

  it("没有 defect:defect:create 权限时 ?draft 不开抽屉（按钮不画，深链同样不画）", async () => {
    sessionStorage.setItem("tp-defect-draft:r1", JSON.stringify(DRAFT));
    useAuth.setState({ project: READONLY });
    renderWithDraft("?draft=r1");
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    expect(screen.queryByTestId("defect-form-side")).toBeNull();
    // 也没顺手把别人的草稿吃掉
    expect(sessionStorage.getItem("tp-defect-draft:r1")).not.toBeNull();
  });
});

// 缺口⑧：第三方平台同步入口。钉四条：
// ① 菜单里有「平台同步」（写位 canUpdate 门控）；
// ② 弹窗打开即拉平台目录（四平台 + configured 状态）；
// ③ 一期 stub 的实话：「不会真的拉取外部缺陷」文案必须在；
// ④ 未配置时「立即同步」禁用（disabled 不是隐藏——配置是同步的前置）。
describe("缺口⑧：第三方平台同步", () => {
  it("「更多」菜单有平台同步；弹窗拉目录并说实话；未配置时同步钮禁用", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    await openPlatformMenu();
    // ② 目录：四平台都在（弹窗打开即拉）
    const platformCalls = calls.filter((c) => c.url.includes("/defects/platforms")
      && c.method === "GET");
    expect(platformCalls.length).toBeGreaterThan(0);
    // ③ 一期 stub 的实话
    expect(screen.getByText(/一期为占位实现/)).toBeTruthy();
    // ④ 未配置：同步钮在 DOM 但禁用（配置是前置，不是藏起来）
    const runBtn = screen.getByTestId("defect-platform-run") as HTMLButtonElement;
    expect(runBtn.disabled).toBe(true);
    // 保存配置后可同步
    fireEvent.change(screen.getByTestId("defect-platform-url"),
      { target: { value: "https://jira.example.com" } });
    fireEvent.change(screen.getByTestId("defect-platform-token"),
      { target: { value: "tok" } });
    fireEvent.change(screen.getByTestId("defect-platform-key"),
      { target: { value: "PROJ" } });
    fireEvent.click(screen.getByTestId("defect-platform-save"));
    await waitFor(() => expect(screen.getByText("平台配置已保存")).toBeTruthy());
    await waitFor(() => expect((screen.getByTestId("defect-platform-run") as HTMLButtonElement).disabled).toBe(false));
  });

  it("READONLY：平台同步入口不在 DOM（写位隐藏不是禁用）", async () => {
    useAuth.setState({ project: READONLY });
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    fireEvent.click(screen.getByTestId("defect-more"));
    await screen.findByTestId("defect-template");
    expect(screen.queryByTestId("defect-platform-sync")).toBeNull();
  });
});

// D1074：MS 缺陷列表的「缺陷描述」列 = 行内「预览」链接 + hover 出 500 宽的只读 Markdown 浮层
// （IssueDescriptionTableItem.vue 的 el-popover + ms-mark-down-text）。
describe("D1074 缺陷描述列悬浮预览", () => {
  it("非空行显示「预览」，hover 出 Markdown 浮层（强调渲染成 strong，不露源码）；空行画 —", async () => {
    mockBackend([
      row("d1", { title: "登录失败", description: "**回调 30s 未到**\n\n复现步骤" }),
      row("d2", { title: "支付超时", description: null }),
    ]);
    renderList();
    await waitFor(() => expect(screen.getByText("登录失败")).toBeTruthy());
    const cells = screen.getAllByTestId("defect-row-desc");
    // 旧口径的原文仍在 textContent 里（defectLeftoverParity 那条断言不改）
    expect(cells.some((c) => c.textContent?.includes("回调"))).toBe(true);
    expect(cells.some((c) => c.textContent === "—")).toBe(true);
    expect(screen.getAllByTestId("defect-row-desc-preview")).toHaveLength(1);
    expect(screen.queryByTestId("defect-row-desc-popover")).toBeNull();
    const before = calls.length;
    fireEvent.mouseEnter(screen.getByTestId("defect-row-desc-preview"));
    await waitFor(() => expect(screen.getByTestId("defect-row-desc-popover")).toBeTruthy());
    const pop = screen.getByTestId("defect-row-desc-popover");
    expect(pop.textContent).toContain("回调 30s 未到");
    expect(pop.textContent).toContain("复现步骤");
    expect(pop.querySelector("strong")?.textContent).toBe("回调 30s 未到");
    expect(pop.textContent).not.toContain("**");
    // 浮层纯前端渲染，不额外发请求
    expect(calls.length).toBe(before);
  });
});
