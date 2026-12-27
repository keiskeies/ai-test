// 工作空间 Tab（settings/WorkspaceTab.tsx，计划 6.1 / G1 方案 B）组件测试。此前整板零测试。
// 钉的全是文件头注释与代码分支写明的口径：
//   ① 按钮门按逐行投影的 my_role 显隐（空间授权是 dynamic_perm，前端不看项目权限位）：
//      新建/删除空间仅系统管理员；改名/管成员/管项目归属/管配额仅该空间 WORKSPACE_ADMIN
//      （系统管理员天然全量）。没权限的入口**不渲染**，不是置灰。
//   ② 成员抽屉：读（members/query body 逐字）+ 加（members/set body 逐字，含角色词表值）+ 移。
//   ③ 项目抽屉：读 + 归档（assign body 逐字 target_project_id）+ 移出（Popconfirm 二次确认）。
//   ④ 改名：Modal 提交 body {workspace_id, name} 逐字；新建：POST /system/workspaces。
//   ⑤ 搜索把 q 带进 list body（谓词是后端做的，前端只透传）。
//   ⑥ 取列表失败显示 ws-error 错误条；取到但为空 = 首次空态说明句（三态不混用）。
//   ⑦ 批量：勾选后进竖排 ⋮ 菜单——系统管理员见「批量删除」（danger + Modal 二次确认），
//      非系统管理员见「导出所选」（摆一枚点了必然 403 的删除钮是假门）。
// 文件名必须带 .test.tsx：vitest.config.ts 只把 *.test.tsx 交给 jsdom。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Modal, message } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import WorkspaceTab from "./WorkspaceTab";

const calls: { url: string; method: string; body: unknown }[] = [];

/** 一行工作空间。my_role 逐行投影：系统管理员 / 空间管理员 / 空间成员 / null（非成员不出现）。 */
function ws(over: Record<string, unknown> = {}) {
  return {
    id: "w1", org_id: "o1", org_name: "研发中心", name: "核心交易空间",
    member_count: 2, project_count: 1, my_role: "SYSTEM_ADMIN", created_at: null, ...over,
  };
}
const ORGS = [{ id: "o1", name: "研发中心", code: "rd", description: null, status: "normal",
  member_count: 2, project_count: 1, my_role: "SYSTEM_ADMIN", my_perms: [], created_at: null }];
const MEMBER_ROW = { id: "wm1", workspace_id: "w1", user_id: "u1", role_code: "WORKSPACE_MEMBER",
  account: "zhangsan", name: "张三", quota_warning: null };
const PROJ_ROW = { id: "p1", name: "订单中心", description: null, status: "normal" };

let wsRows: ReturnType<typeof ws>[] = [ws()];
let listErr = false;
let memberRows: Record<string, unknown>[] = [MEMBER_ROW];
let memberGroupOptions: Record<string, unknown>[] = [];
let batchFailures: { account?: string; reason: string }[] = [];
let batchRemoveNotMember: string[] = [];
let workspaceProjectRows: Record<string, unknown>[] = [PROJ_ROW];
let addProjectResult: Record<string, unknown> | null = null;

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

beforeEach(() => {
  calls.length = 0;
  wsRows = [ws()];
  listErr = false;
  memberRows = [MEMBER_ROW];
  memberGroupOptions = [];
  batchFailures = [];
  batchRemoveNotMember = [];
  workspaceProjectRows = [PROJ_ROW];
  addProjectResult = null;
  // Modal.confirm 静态弹窗挂 body 独立 root，cleanup 管不到；上一用例残留的确认框
  // 会让 .ant-modal-confirm 抓到旧的那个（按钮文案对不上）。每个用例前同步摘净。
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.endsWith("/system/workspaces/query")) {
      if (listErr) return resp(500, { code: "db_error", message: "工作空间查询炸了", details: {} });
      const q = (body as { q?: string } | undefined)?.q ?? "";
      if (q === "无此空间") return resp(200, { items: [] });
      return resp(200, { items: wsRows });
    }
    if (url.endsWith("/system/workspaces/members/query")) return resp(200, { items: memberRows });
    if (url.includes("/system/user-groups?")) return resp(200, { items: memberGroupOptions });
    if (url.endsWith("/system/workspaces/members/batch-set")) {
      return resp(200, { items: [], created: 2, updated: 0, failures: batchFailures, quota_warning: null });
    }
    if (url.endsWith("/system/workspaces/members/batch-remove")) {
      return resp(200, { ok: true, removed: ["u1"], not_member: batchRemoveNotMember });
    }
    if (url.endsWith("/system/workspaces/members/set")) {
      return resp(200, { ...MEMBER_ROW, id: "wm9", account: body.account, role_code: body.role_code });
    }
    if (url.endsWith("/system/workspaces/members/remove")) return resp(200, { ok: true });
    if (url.endsWith("/system/workspaces/members/add-to-project")) {
      return resp(200, addProjectResult ?? {
        target_project_id: (body as { target_project_id?: string }).target_project_id,
        added: 1, skipped: 0, failed: 0,
        items: [{ user_id: "u1", account: "zhangsan", status: "added", reason: null }],
      });
    }
    if (url.endsWith("/system/workspaces/projects/query")) return resp(200, { items: workspaceProjectRows });
    // 项目选择器拉全量项目（与 OrgTab.test 同形）：GET /projects?…
    if (url.includes("/projects?") && method === "GET") return resp(200, { items: [PROJ_ROW] });
    if (url.endsWith("/system/workspaces/projects/assign")) {
      return resp(200, { ...PROJ_ROW, id: (body as { target_project_id?: string }).target_project_id });
    }
    if (url.endsWith("/system/workspaces/projects/remove")) return resp(200, { ok: true });
    if (url.endsWith("/system/workspaces/update")) return resp(200, ws({ name: (body as { name?: string }).name }));
    if (url.endsWith("/system/workspaces/delete")) return resp(200, { ok: true });
    if (url.endsWith("/system/workspaces") && method === "POST") {
      return resp(201, ws({ id: "w9", name: (body as { name?: string }).name, org_id: (body as { org_id?: string }).org_id }));
    }
    if (url.endsWith("/system/orgs/query")) return resp(200, { items: ORGS });
    if (url.endsWith("/system/quota/defaults/get")) {
      return resp(200, { limits: { member: null, project: null, api: null, performance: null, resource_pool: null },
        enabled_modules: { api: true, performance: true, ui: true, functional: true, defect: true } });
    }
    if (url.endsWith("/system/workspaces/quota/get")) {
      return resp(200, { workspace_id: "w1", limits: { member: 10 }, defaults: {},
        usage: { member: 2 }, enabled_modules: {}, hard_enforce: false, exceeded: [], updated_by: null });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
});

afterEach(() => {
  cleanup();
  message.destroy();
});

/** antd Dropdown 菜单项是懒渲染的：先点开 ⋯，再等一个**同菜单内已知存在**的项落地——
 *  「没渲染」与「没打开」必须分得清（要断言某项不存在之前，先 waitFor 一个已知项）。 */
async function openRowMenu(): Promise<void> {
  await screen.findByTestId("workspace-row-w1"); // 行锚点：主操作没了的行只有 ⋯
  fireEvent.click(screen.getByTestId("ws-row-actions-more"));
  await screen.findByTestId("ws-projects-w1"); // 菜单第一项「项目」：懒渲染，等它落地
}

/** antd Select 靠 mousedown 在 selector 上展开（MembersTab.test.tsx:185 同款）。 */
function openDropdown(node: HTMLElement): void {
  fireEvent.mouseDown(node.querySelector(".ant-select-selector")!);
}

const visibleOptions = () => Array.from(document.querySelectorAll(
  ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")) as HTMLElement[];

/** 在展开的下拉里按 label 点子项：先等浮层里出现该文案再点，不等=红（不静默跳过）。 */
async function clickOption(label: string): Promise<void> {
  await waitFor(() => {
    expect(visibleOptions().some((o) => (o.textContent ?? "").includes(label))).toBe(true);
  });
  fireEvent.click(visibleOptions().find((o) => (o.textContent ?? "").includes(label))!);
}

/** Modal.confirm 静态弹窗挂 body 独立 root：标题锁 .ant-modal-confirm-title（两处同文会 Found multiple）。 */
async function confirmTitle(text: string): Promise<HTMLElement> {
  return screen.findByText(text, { selector: ".ant-modal-confirm-title" }, { timeout: 2000 });
}
function confirmButtons(): HTMLElement[] {
  return Array.from(document.querySelectorAll<HTMLElement>(".ant-modal-confirm-btns button"));
}
async function clickConfirmButton(nameRe: RegExp): Promise<void> {
  const btn = await waitFor(() => {
    const el = confirmButtons().find((b) => nameRe.test((b.textContent ?? "").trim()));
    if (!el) throw new Error("确认框按钮未出现: " + nameRe);
    return el;
  });
  fireEvent.click(btn);
}

describe("工作空间 Tab：列表与按钮门（按逐行 my_role 显隐）", () => {
  it("系统管理员：渲染列表（名称/所属组织/我的角色标签）与新建空间钮", async () => {
    render(<WorkspaceTab isSysAdmin />);
    expect(await screen.findByTestId("workspace-row-w1")).toBeTruthy();
    expect(screen.getByTestId("tab-workspaces").textContent).toContain("核心交易空间");
    // 所属组织/我的角色默认收进列设置（MS 表头只有 名称/描述/成员/操作）。
    // 列设置里仍能勾出，且勾出后两列照常渲染。
    fireEvent.click(screen.getByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    fireEvent.click(within(panel).getByLabelText("所属组织") as HTMLElement);
    fireEvent.click(within(panel).getByLabelText("我的角色") as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("tab-workspaces").textContent).toContain("研发中心"));
    expect(screen.getByTestId("tab-workspaces").textContent).toContain("平台管理员");
    expect(screen.getByTestId("ws-create")).toBeTruthy();
  });

  it("新建空间仅系统管理员：非系统管理员不渲染 ws-create（不是置灰，是不画）", async () => {
    render(<WorkspaceTab isSysAdmin={false} />);
    await screen.findByTestId("workspace-row-w1");
    expect(screen.queryByTestId("ws-create")).toBeNull();
  });

  it("搜索把 q 带进 list body（谓词在后端，前端只透传）", async () => {
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    const box = screen.getByTestId("ws-search");
    fireEvent.change(box, { target: { value: "核心" } });
    fireEvent.keyDown(box, { key: "Enter", code: "Enter", keyCode: 13 });
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces/query")
        && (c.body as { q?: string }).q === "核心",
    )).toBe(true));
  });

  it("取列表失败：画 ws-error 错误条并带上后端原话；不画空态说明句（三态不混用）", async () => {
    listErr = true;
    render(<WorkspaceTab isSysAdmin />);
    const err = await screen.findByTestId("ws-error");
    expect(err.textContent).toContain("工作空间查询炸了");
    expect(screen.queryByText("还没有工作空间")).toBeNull();
  });

  it("取到但是空集：画首次空态说明句，不画错误条", async () => {
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    const box = screen.getByTestId("ws-search");
    fireEvent.change(box, { target: { value: "无此空间" } });
    fireEvent.keyDown(box, { key: "Enter", code: "Enter", keyCode: 13 });
    // q 非空 → filtered 变体（「当前搜索条件下没有匹配」），不是 first 的「还没有工作空间」
    expect(await screen.findByText("当前搜索条件下没有匹配的工作空间")).toBeTruthy();
    expect(screen.getByTestId("ws-empty-clear")).toBeTruthy();
    expect(screen.queryByTestId("ws-error")).toBeNull();
  });
});

describe("工作空间 Tab：行菜单按钮门", () => {
  it("系统管理员：⋯ 菜单里项目/配额/编辑/删除全在，删除带 danger 且置底分隔", async () => {
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    expect(screen.getByTestId("ws-members-w1")).toBeTruthy(); // 主操作「成员」
    await openRowMenu();
    expect(screen.getByTestId("ws-quota-w1")).toBeTruthy();
    expect(screen.getByTestId("ws-edit-w1")).toBeTruthy();
    expect(screen.getByTestId("ws-delete-w1")).toBeTruthy();
    const del = screen.getByTestId("ws-delete-w1").closest(".ant-dropdown-menu-item");
    expect(del!.className).toContain("ant-dropdown-menu-item-danger");
  });

  it("空间管理员（非系统管理员）：成员/配额/编辑在，删除不渲染（新建/删除是系统管理员独占）", async () => {
    wsRows = [ws({ my_role: "WORKSPACE_ADMIN" })];
    render(<WorkspaceTab isSysAdmin={false} />);
    await screen.findByTestId("workspace-row-w1");
    expect(screen.queryByTestId("ws-create")).toBeNull();
    await openRowMenu();
    expect(screen.getByTestId("ws-members-w1")).toBeTruthy();
    expect(screen.getByTestId("ws-quota-w1")).toBeTruthy();
    expect(screen.getByTestId("ws-edit-w1")).toBeTruthy();
    expect(screen.queryByTestId("ws-delete-w1")).toBeNull();
  });

  it("空间成员：只有项目（查看）——成员/配额/编辑/删除全不渲染（挂假门 = 点了必然 403）", async () => {
    wsRows = [ws({ my_role: "WORKSPACE_MEMBER" })];
    render(<WorkspaceTab isSysAdmin={false} />);
    await screen.findByTestId("workspace-row-w1");
    expect(screen.queryByTestId("ws-members-w1")).toBeNull(); // 主操作没了，只剩 ⋯
    await openRowMenu();
    expect(screen.getByTestId("ws-projects-w1")).toBeTruthy();
    expect(screen.queryByTestId("ws-quota-w1")).toBeNull();
    expect(screen.queryByTestId("ws-edit-w1")).toBeNull();
    expect(screen.queryByTestId("ws-delete-w1")).toBeNull();
  });
});

describe("工作空间 Tab：成员抽屉", () => {
  it("成员：读（body 逐字 workspace_id）+ 加（account/role_code 逐字进 body）+ 移", async () => {
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    fireEvent.click(screen.getByTestId("ws-members-w1"));
    expect(await screen.findByTestId("ws-member-drawer")).toBeTruthy();
    await screen.findByText("张三");
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces/members/query")
        && (c.body as { workspace_id?: string }).workspace_id === "w1",
    )).toBe(true));
    fireEvent.change(screen.getByTestId("ws-member-account"), { target: { value: "lisi" } });
    fireEvent.click(screen.getByTestId("ws-member-add"));
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces/members/set")
        && (c.body as Record<string, unknown>).account === "lisi"
        && (c.body as Record<string, unknown>).role_code === "WORKSPACE_MEMBER",
    )).toBe(true));
    expect(spy.mock.calls.some((c) => String(c[0]).includes("成员已保存"))).toBe(true);
    // 移出：Popconfirm 二次确认（移出按钮 danger，确认文案逐字）
    fireEvent.click(await screen.findByTestId("ws-member-remove-u1"));
    const ok = await waitFor(() => {
      const el = document.querySelector(".ant-popover:not(.ant-popover-hidden) .ant-btn-primary");
      if (!el) throw new Error("Popconfirm 未展开");
      return el as HTMLElement;
    });
    fireEvent.click(ok);
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces/members/remove")
        && (c.body as { user_id?: string }).user_id === "u1",
    )).toBe(true));
    spy.mockRestore();
  });
});

describe("工作空间 Tab：项目抽屉", () => {
  it("项目：读 + 归档（assign body 逐字 target_project_id）+ 移出（Popconfirm 确认）", async () => {
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    await openRowMenu();
    fireEvent.click(screen.getByTestId("ws-projects-w1"));
    expect(await screen.findByTestId("ws-project-drawer")).toBeTruthy();
    await screen.findByText("订单中心");
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces/projects/query")
        && (c.body as { workspace_id?: string }).workspace_id === "w1",
    )).toBe(true));
    // 不先选项目就归档会被「先选一个项目」拦下：归档前必须从下拉里选一个
    openDropdown(screen.getByTestId("ws-project-select"));
    await clickOption("订单中心");
    fireEvent.click(screen.getByTestId("ws-project-assign"));
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces/projects/assign")
        && (c.body as { target_project_id?: string }).target_project_id === "p1",
    )).toBe(true));
    fireEvent.click(await screen.findByTestId("ws-project-remove-p1"));
    const ok = await waitFor(() => {
      const el = document.querySelector(".ant-popover:not(.ant-popover-hidden) .ant-btn-primary");
      if (!el) throw new Error("Popconfirm 未展开");
      return el as HTMLElement;
    });
    fireEvent.click(ok);
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces/projects/remove")
        && (c.body as { target_project_id?: string }).target_project_id === "p1",
    )).toBe(true));
  });

  it("空间成员：项目抽屉只读——没有归档选择器，也没有移出站", async () => {
    wsRows = [ws({ my_role: "WORKSPACE_MEMBER" })];
    render(<WorkspaceTab isSysAdmin={false} />);
    await screen.findByTestId("workspace-row-w1");
    await openRowMenu();
    fireEvent.click(screen.getByTestId("ws-projects-w1"));
    expect(await screen.findByTestId("ws-project-drawer")).toBeTruthy();
    await screen.findByText("订单中心");
    expect(screen.queryByTestId("ws-project-assign")).toBeNull();
    expect(screen.queryByTestId("ws-project-remove-p1")).toBeNull();
  });
});

describe("工作空间 Tab：改名与新建（body 逐字）", () => {
  it("编辑：Modal 里改名字提交，body {workspace_id, name} 逐字", async () => {
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    await openRowMenu();
    fireEvent.click(screen.getByTestId("ws-edit-w1"));
    const nameInput = await screen.findByTestId("ws-name");
    fireEvent.change(nameInput, { target: { value: "改名后的空间" } });
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces/update")
        && (c.body as { workspace_id?: string }).workspace_id === "w1"
        && (c.body as { name?: string }).name === "改名后的空间",
    )).toBe(true));
  });

  it("新建：选组织 + 填名字，POST /system/workspaces body {org_id, name} 逐字", async () => {
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    fireEvent.click(screen.getByTestId("ws-create"));
    const nameInput = await screen.findByTestId("ws-name");
    // antd Select 要展开下拉才点得到选项（选项文案是中文组织名）
    openDropdown(screen.getByTestId("ws-org"));
    await clickOption("研发中心");
    fireEvent.change(nameInput, { target: { value: "新空间" } });
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces") && c.method === "POST"
        && (c.body as { org_id?: string }).org_id === "o1"
        && (c.body as { name?: string }).name === "新空间",
    )).toBe(true));
  });
});

describe("工作空间 Tab：删除与批量", () => {
  it("单行删除：Modal 二次确认（标题逐字、danger 钮）→ body {workspace_id} 逐字 + 重拉", async () => {
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    await openRowMenu();
    fireEvent.click(screen.getByTestId("ws-delete-w1"));
    expect(await confirmTitle("删除工作空间？空间下的项目需先移出。")).toBeTruthy();
    await clickConfirmButton(/^删\s*除$/);
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces/delete")
        && (c.body as { workspace_id?: string }).workspace_id === "w1",
    )).toBe(true));
    expect(spy.mock.calls.some((c) => String(c[0]).includes("工作空间已删除"))).toBe(true);
    spy.mockRestore();
  });

  it("批量删除：系统管理员勾选后进 ⋮ 菜单见「批量删除」（danger），确认后逐条串行发 delete", async () => {
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(
      '.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
    fireEvent.click(boxes[0]);
    fireEvent.click(screen.getByTestId("batch-menu-trigger"));
    expect((await screen.findByTestId("workspace-batch-bar")).textContent)
      .toContain("批量处理（选中 1 项）");
    expect(screen.getByTestId("workspace-batch-remove")).toBeTruthy();
    fireEvent.click(screen.getByTestId("workspace-batch-remove"));
    expect(await confirmTitle("删除选中的 1 个工作空间？空间下的项目需先移出。")).toBeTruthy();
    await clickConfirmButton(/^删\s*除$/);
    await waitFor(() => expect(calls.filter(
      (c) => c.url.endsWith("/system/workspaces/delete"))).toHaveLength(1));
    expect(spy.mock.calls.some((c) => String(c[0]).includes("已删除 1 条"))).toBe(true);
    // 选择清空后批量入口消失（没有勾选就没有批量 ⋮）
    await waitFor(() => expect(screen.queryByTestId("batch-menu-trigger")).toBeNull());
    spy.mockRestore();
  });

  it("非系统管理员：批量菜单里是「导出所选」，不是批量删除（摆 403 删除钮是假门）", async () => {
    render(<WorkspaceTab isSysAdmin={false} />);
    await screen.findByTestId("workspace-row-w1");
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(
      '.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
    fireEvent.click(boxes[0]);
    fireEvent.click(screen.getByTestId("batch-menu-trigger"));
    expect((await screen.findByTestId("workspace-batch-bar")).textContent)
      .toContain("批量处理（选中 1 项）");
    expect(screen.getByTestId("workspace-batch-export")).toBeTruthy();
    expect(screen.queryByTestId("workspace-batch-remove")).toBeNull();
  });
});

describe("工作空间 Tab：配额抽屉（QuotaEditDrawer 复用）", () => {
  it("行菜单「配额」打开配额抽屉，标题带空间名，读 quota/get", async () => {
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    await openRowMenu();
    fireEvent.click(screen.getByTestId("ws-quota-w1"));
    expect(await screen.findByTestId("quota-drawer")).toBeTruthy();
    expect(document.body.textContent).toContain("配额 · 核心交易空间");
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces/quota/get")
        && (c.body as { workspace_id?: string }).workspace_id === "w1",
    )).toBe(true));
  });
});

// ── 0130：成员字段 / 用户组 / 搜索分页 / 批量（workspace_services 0130 端点）──────

describe("工作空间 Tab：0130 成员字段与搜索", () => {
  const ROW_A = {
    ...MEMBER_ROW, id: "wm1", user_id: "u1", account: "zhangsan", name: "张三",
    email: "zs@example.com", phone: "13800000001",
    group_ids: ["g1"], groups: [{ id: "g1", name: "测试一组", type: "WORKSPACE", scope_id: "w1" }],
  };
  const ROW_B = {
    ...MEMBER_ROW, id: "wm2", user_id: "u2", account: "lisi", name: "李四",
    email: "ls@example.com", phone: "13900000002", group_ids: [], groups: [],
  };

  it("成员列展示邮箱/手机号/用户组标签；按手机号筛选只留匹配行并显示匹配数", async () => {
    memberRows = [ROW_A, ROW_B];
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    fireEvent.click(screen.getByTestId("ws-members-w1"));
    await screen.findByTestId("ws-member-drawer");
    await screen.findByText("zs@example.com");
    expect(screen.getByText("13800000001")).toBeTruthy();
    expect(screen.getByTestId("ws-member-group-u1-g1").textContent).toBe("测试一组");
    expect(screen.getByTestId("ws-member-count").textContent).toContain("已取回 2 名成员");

    fireEvent.change(screen.getByTestId("ws-member-search"), { target: { value: "139000" } });
    await waitFor(() => expect(screen.queryByText("张三")).toBeNull());
    expect(screen.getByText("李四")).toBeTruthy();
    expect(await screen.findByText(/匹配 1 名成员/)).toBeTruthy();

    fireEvent.change(screen.getByTestId("ws-member-search"), { target: { value: "查无此人" } });
    // 被筛选筛空是 filtered 态（不混成「还没有成员」），且有清除筛选把手
    await waitFor(() => expect(screen.getByText("当前筛选下没有匹配的成员")).toBeTruthy());
    expect(screen.queryByText("还没有成员")).toBeNull();
    fireEvent.click(screen.getByTestId("ws-member-search-clear"));
    await waitFor(() => expect(screen.getByText("张三")).toBeTruthy());
  });

  it("成员分页：前端按每页 10 行分页（服务端一次返回全量，不发分页参数）", async () => {
    memberRows = Array.from({ length: 11 }, (_, i) => ({
      ...MEMBER_ROW, id: "wm" + i, user_id: "u" + i,
      account: "user" + String(i).padStart(2, "0"), name: "成员" + i,
    }));
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    fireEvent.click(screen.getByTestId("ws-members-w1"));
    await screen.findByTestId("ws-member-drawer");
    await screen.findByText("成员0");
    expect(screen.queryByText("成员10")).toBeNull(); // 第 11 行在第 2 页
    fireEvent.click(document.querySelector(".ant-pagination-item-2")!);
    expect(await screen.findByText("成员10")).toBeTruthy();
    // memo：分页/搜索没有发任何额外 members/query（仍是打开时的 1 次）
    expect(calls.filter((c) => c.url.endsWith("/system/workspaces/members/query"))).toHaveLength(1);
  });
});

describe("工作空间 Tab：0130 用户组与批量成员", () => {
  it("用户组：读取本空间 WORKSPACE 用户组；选中后添加成员把 group_ids 带进 body", async () => {
    memberGroupOptions = [{ id: "g1", name: "测试一组", type: "WORKSPACE", scope_id: "w1" }];
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    fireEvent.click(screen.getByTestId("ws-members-w1"));
    await screen.findByTestId("ws-member-drawer");
    const groupSel = await screen.findByTestId("ws-member-groups");
    expect(calls.some((c) => c.url.includes("/system/user-groups?")
      && c.url.includes("group_type=WORKSPACE") && c.url.includes("scope_id=w1"))).toBe(true);
    openDropdown(groupSel);
    await clickOption("测试一组");
    fireEvent.change(screen.getByTestId("ws-member-account"), { target: { value: "newuser" } });
    fireEvent.click(screen.getByTestId("ws-member-add"));
    await waitFor(() => {
      const c = calls.find((x) => x.url.endsWith("/system/workspaces/members/set")
        && (x.body as Record<string, unknown>).account === "newuser");
      expect(c).toBeTruthy();
      expect((c!.body as Record<string, unknown>).group_ids).toEqual(["g1"]);
    });
  });

  it("用户组：未触碰组下拉时不带 group_ids 键（后端按 None = 不改组归属）", async () => {
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    fireEvent.click(screen.getByTestId("ws-members-w1"));
    await screen.findByTestId("ws-member-drawer");
    await screen.findByText("张三");
    fireEvent.change(screen.getByTestId("ws-member-account"), { target: { value: "lisi" } });
    fireEvent.click(screen.getByTestId("ws-member-add"));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/system/workspaces/members/set"))).toBe(true));
    const c = calls.find((x) => x.url.endsWith("/system/workspaces/members/set"))!;
    expect(Object.prototype.hasOwnProperty.call(c.body, "group_ids")).toBe(false);
  });

  it("批量添加：账号按换行/逗号拆分去重进 body；未知账号失败逐条如实上屏", async () => {
    batchFailures = [{ account: "ghost", reason: "用户不存在，已跳过" }];
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    fireEvent.click(screen.getByTestId("ws-members-w1"));
    await screen.findByTestId("ws-member-drawer");
    await screen.findByText("张三");
    fireEvent.click(screen.getByTestId("ws-member-batch-add-open"));
    fireEvent.change(await screen.findByTestId("ws-member-batch-accounts"), {
      target: { value: "zhangsan, lisi\nzhangsan" },
    });
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.url.endsWith("/system/workspaces/members/batch-set"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({
        workspace_id: "w1", accounts: ["zhangsan", "lisi"], role_code: "WORKSPACE_MEMBER",
      });
      expect((c!.body as Record<string, unknown>).group_ids).toBeUndefined();
    });
    expect((await screen.findByTestId("ws-member-notice")).textContent).toContain("用户不存在，已跳过");
    expect(screen.getByTestId("ws-member-failure").textContent).toContain("ghost");
  });

  it("批量移出：勾选成员 → Modal 确认 → batch-remove 带 user_ids；not_member 如实提示", async () => {
    batchRemoveNotMember = ["u9"];
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    fireEvent.click(screen.getByTestId("ws-members-w1"));
    await screen.findByTestId("ws-member-drawer");
    await screen.findByText("张三");
    const box = document.querySelector(
      '[data-testid="ws-member-drawer"] .ant-table-tbody tr.ant-table-row input[type="checkbox"]') as HTMLInputElement;
    expect(box).toBeTruthy();
    fireEvent.click(box);
    fireEvent.click(await screen.findByTestId("ws-member-batch-remove"));
    expect(await confirmTitle("移出选中的 1 名成员？")).toBeTruthy();
    await clickConfirmButton(/^移\s*出$/);
    await waitFor(() => {
      const c = calls.find((x) => x.url.endsWith("/system/workspaces/members/batch-remove"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ workspace_id: "w1", user_ids: ["u1"] });
    });
    expect((await screen.findByTestId("ws-member-notice")).textContent).toContain("未找到成员：u9");
  });
});

describe("工作空间 Tab：0138 描述与成员加入项目", () => {
  it("描述：列表显示描述（缺省画 —）；编辑/新建提交都带 description", async () => {
    wsRows = [ws({ description: "交易治理空间" })];
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    expect(screen.getByText("交易治理空间")).toBeTruthy();
    await openRowMenu();
    fireEvent.click(screen.getByTestId("ws-edit-w1"));
    const desc = await screen.findByTestId("ws-description");
    expect((desc as HTMLTextAreaElement).value).toBe("交易治理空间");
    fireEvent.change(desc, { target: { value: "改后的描述" } });
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.url.endsWith("/system/workspaces/update"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({
        workspace_id: "w1", name: "核心交易空间", description: "改后的描述",
      });
    });
  });

  it("描述：新建空间把 description 带进 POST body；列表缺省不画假值", async () => {
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    // 缺省描述画 —（不是空串/假文案）
    expect(screen.getByTestId("tab-workspaces").textContent).toContain("—");
    fireEvent.click(screen.getByTestId("ws-create"));
    const nameInput = await screen.findByTestId("ws-name");
    openDropdown(screen.getByTestId("ws-org"));
    await clickOption("研发中心");
    fireEvent.change(nameInput, { target: { value: "带描述新空间" } });
    fireEvent.change(screen.getByTestId("ws-description"), { target: { value: "这是描述" } });
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.url.endsWith("/system/workspaces") && x.method === "POST");
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({
        org_id: "o1", name: "带描述新空间", description: "这是描述",
      });
    });
  });

  it("成员批量加入项目：只列 can_manage_members 的项目；提交 body 逐字、逐条结果上屏", async () => {
    workspaceProjectRows = [
      { ...PROJ_ROW, can_manage_members: true },
      { id: "p2", name: "无权项目", description: null, status: "normal", can_manage_members: false },
    ];
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    fireEvent.click(screen.getByTestId("ws-members-w1"));
    await screen.findByTestId("ws-member-drawer");
    await screen.findByText("张三");
    const box = document.querySelector(
      '[data-testid="ws-member-drawer"] .ant-table-tbody tr.ant-table-row input[type="checkbox"]') as HTMLInputElement;
    fireEvent.click(box);
    const sel = await screen.findByTestId("ws-member-add-project-select");
    openDropdown(sel);
    await waitFor(() => expect(visibleOptions().some((o) => (o.textContent ?? "").includes("订单中心"))).toBe(true));
    expect(visibleOptions().some((o) => (o.textContent ?? "").includes("无权项目"))).toBe(false);
    await clickOption("订单中心");
    fireEvent.click(screen.getByTestId("ws-member-add-project"));
    await waitFor(() => {
      const c = calls.find((x) => x.url.endsWith("/system/workspaces/members/add-to-project"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({
        workspace_id: "w1", target_project_id: "p1", user_ids: ["u1"], role_code: "MEMBER",
      });
    });
    const result = await screen.findByTestId("ws-member-add-project-result");
    expect(result.textContent).toContain("成功 1 条");
    expect(screen.getByTestId("ws-member-add-project-item-u1").textContent).toContain("已加入项目");
  });

  it("成员批量加入项目：无可管理项目时不渲染入口（不摆必然 403 的假门）", async () => {
    workspaceProjectRows = [{ ...PROJ_ROW, can_manage_members: false }];
    render(<WorkspaceTab isSysAdmin />);
    await screen.findByTestId("workspace-row-w1");
    fireEvent.click(screen.getByTestId("ws-members-w1"));
    await screen.findByTestId("ws-member-drawer");
    await screen.findByText("张三");
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/system/workspaces/projects/query"))).toBe(true));
    const box = document.querySelector(
      '[data-testid="ws-member-drawer"] .ant-table-tbody tr.ant-table-row input[type="checkbox"]') as HTMLInputElement;
    fireEvent.click(box);
    await waitFor(() => expect(screen.getByTestId("ws-member-batch-remove")).toBeTruthy());
    expect(screen.queryByTestId("ws-member-add-project-select")).toBeNull();
    expect(screen.queryByTestId("ws-member-add-project")).toBeNull();
  });
});

describe("D1641 空态与工具栏的主按钮不重复", () => {
  it("还没有工作空间：唯一 primary 是工具栏「创建工作空间」，空态把手退为默认按钮且仍能开弹窗", async () => {
    wsRows = [];
    render(<WorkspaceTab isSysAdmin />);
    const emptyBtn = await screen.findByTestId("ws-create-empty");
    const topBtn = screen.getByTestId("ws-create");
    expect(topBtn.className).toContain("ant-btn-primary");
    expect(emptyBtn.className).not.toContain("ant-btn-primary");
    expect(document.querySelectorAll("button.ant-btn-primary")).toHaveLength(1);
    fireEvent.click(emptyBtn);
    expect(await screen.findByTestId("ws-name")).not.toBeNull();
  });
});