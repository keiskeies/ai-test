// 0130 统一用户组面板（SYSTEM / WORKSPACE / PROJECT）单测。
// 口径来源 backend modules/iam/group_services.py：
// - 列表 GET /system/user-groups?group_type=&scope_id=&q=（非系统管理员必须给有权作用域）；
// - 新建 POST /system/user-groups、更新 POST /system/user-groups/update、删除 delete；
// - 权限位目录 GET /system/user-groups/permission-catalog?group_type=（catalog 前端按前缀分族）；
// - 成员 GET /members、加 POST /members/set（按 account）、移出 POST /members/remove；
// - 删除保护：is_global 组不渲染删除把手（后端 409 group_global_protected 复核）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Modal, ConfigProvider, message } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import UserGroupsTab from "./UserGroupsTab";
import { useAuth, type ProjectOut, type UserOut } from "../auth/store";

interface Call { url: string; method: string; body?: string }

const SYS_GROUP = {
  id: "g1", name: "平台运维组", description: "平台级", type: "SYSTEM", scope_id: null,
  is_global: true, perms: ["system:user:read"], member_count: 1,
  created_by: "u1", created_at: null, updated_at: null,
};
const WS_GROUP = {
  id: "g2", name: "空间成员管理员", description: null, type: "WORKSPACE", scope_id: "w1",
  is_global: false, perms: ["system:workspace:member:manage"], member_count: 0,
  created_by: "u1", created_at: null, updated_at: null,
};
const MEMBER = {
  id: "gm1", group_id: "g1", user_id: "u9", account: "alice", name: "爱丽丝",
  email: "a@x.com", phone: "13800000001", source_id: "manual", created_at: null,
};

interface State {
  groups?: unknown[];
  groupsStatus?: number;
  members?: unknown[];
  membersCalls?: string[];
  catalogs?: Record<string, unknown>;
  workspaces?: unknown[];
  projects?: unknown[];
  calls: Call[];
}

function res(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

function mockBackend(over: Partial<State> = {}): State {
  const st: State = {
    groups: [SYS_GROUP, WS_GROUP], groupsStatus: 200, members: [MEMBER], membersCalls: [],
    catalogs: {
      SYSTEM: { group_type: "SYSTEM", perms: [
        { key: "system:user:read", label: "查看用户" },
        { key: "system:user:create", label: "创建用户" },
      ] },
      WORKSPACE: { group_type: "WORKSPACE", perms: [
        { key: "system:workspace:member:manage", label: "管理工作空间成员与用户组" },
      ] },
      PROJECT: { group_type: "PROJECT", perms: [
        { key: "project:user_group:manage", label: "管理项目用户组与权限" },
      ] },
    },
    workspaces: [{ id: "w1", name: "研发空间", my_role: "WORKSPACE_ADMIN" }],
    projects: [{ id: "p1", name: "履约项目", my_role: "PROJECT_ADMIN", my_perms: ["*"] }],
    calls: [], ...over,
  };
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? String(init.body) : undefined;
    st.calls.push({ url, method, body });
    if (url.includes("/system/orgs/query")) return res(200, { items: [] });
    if (url.includes("/system/user-groups/permission-catalog")) {
      const t = new URL(url, "http://t.test").searchParams.get("group_type") ?? "SYSTEM";
      return res(200, st.catalogs![t] ?? { group_type: t, perms: [] });
    }
    if (method === "GET" && url.includes("/system/user-groups/members")) {
      st.membersCalls!.push(url);
      return res(200, { items: st.members });
    }
    if (method === "POST" && url.includes("/system/user-groups/members/set")) {
      return res(200, { ...MEMBER, id: "gm9", account: "bob" });
    }
    if (method === "POST" && url.includes("/system/user-groups/members/remove")) {
      return res(200, { ok: true });
    }
    if (method === "GET" && url.includes("/system/user-groups?")) return res(st.groupsStatus!, { items: st.groups });
    if (method === "GET" && url.endsWith("/system/user-groups")) return res(st.groupsStatus!, { items: st.groups });
    if (method === "POST" && url.endsWith("/system/user-groups")) {
      return res(201, { ...SYS_GROUP, id: "gNew", name: JSON.parse(body!).name });
    }
    if (method === "POST" && url.endsWith("/system/user-groups/update")) {
      return res(200, { ...SYS_GROUP, id: "g1" });
    }
    if (method === "POST" && url.endsWith("/system/user-groups/delete")) return res(200, { ok: true });
    if (url.includes("/system/workspaces/query")) return res(200, { items: st.workspaces });
    if (method === "GET" && url.startsWith("/api/v1/projects")) return res(200, { items: st.projects });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  return st;
}

function seed(isSysAdmin: boolean): void {
  useAuth.setState({
    user: {
      id: "u1", account: "root", name: "管理员", email: null,
      is_system_admin: isSysAdmin, status: "active",
    } as UserOut,
    project: null as unknown as ProjectOut,
    ready: true,
  });
}

function renderTab(): void {
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <MemoryRouter><UserGroupsTab /></MemoryRouter>
    </ConfigProvider>,
  );
}

async function switchToUnified(): Promise<void> {
  // D1781：系统管理员默认就进统一面板；此时只需等它挂上，别把 radio 再点回组织视图。
  if (screen.queryByTestId("user-groups-unified")) return;
  const seg = await screen.findByTestId("user-groups-mode");
  const inputs = seg.querySelectorAll<HTMLInputElement>("input[type=radio]");
  fireEvent.click(inputs[1]);
  await screen.findByTestId("user-groups-unified");
}

function openSelect(testid: string): void {
  fireEvent.mouseDown(screen.getByTestId(testid).querySelector(".ant-select-selector")!);
}
const visibleOptions = () => Array.from(document.querySelectorAll(
  ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")) as HTMLElement[];
async function clickOption(label: string): Promise<void> {
  await waitFor(() => {
    const opts = visibleOptions().map((o) => o.textContent ?? "");
    if (!opts.some((t) => t.includes(label))) {
      throw new Error("未找到下拉选项「" + label + "」，当前可见: " + JSON.stringify(opts));
    }
  });
  fireEvent.click(visibleOptions().find((o) => (o.textContent ?? "").includes(label))!);
}
async function openRowMenu(id: string): Promise<void> {
  fireEvent.click(await screen.findByTestId("ug-row-actions-" + id + "-more"));
  await waitFor(() => expect(
    screen.queryByTestId("ug-edit-" + id) ?? screen.queryByTestId("ug-delete-" + id),
  ).not.toBeNull());
}

beforeEach(() => {
  cleanup();
  message.destroy();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  seed(true);
});
afterEach(() => cleanup());

describe("0130 统一用户组面板：列表与三态", () => {
  it("系统管理员切到统一面板：拉 GET /system/user-groups，行显示类型/全局/作用域", async () => {
    const st = mockBackend();
    renderTab();
    expect(await screen.findByTestId("user-groups-tab")).toBeTruthy();
    await switchToUnified();
    expect(await screen.findByTestId("ug-row-g1")).toBeTruthy();
    const text = screen.getByTestId("user-groups-unified").textContent ?? "";
    expect(text).toContain("平台运维组");
    expect(text).toContain("空间成员管理员");
    expect(screen.getByTestId("ug-global-g1").textContent).toContain("全局受保护");
    expect(screen.getByTestId("ug-scope-g1").textContent).toBe("全局");
    // 未选 WORKSPACE 筛选时不额外拉工作空间清单：作用域列如实显示原始 scope_id，不编名字
    expect(screen.getByTestId("ug-scope-g2").textContent).toBe("w1");
    expect(st.calls.some((c) => c.url.includes("/system/workspaces/query"))).toBe(false);
    expect(st.calls.some((c) => c.method === "GET" && c.url.endsWith("/system/user-groups"))).toBe(true);
  });

  it("选 WORKSPACE 筛选：拉工作空间清单、作用域列换成空间名称，请求带 group_type/scope_id", async () => {
    const st = mockBackend();
    renderTab();
    await switchToUnified();
    await screen.findByTestId("ug-row-g1");
    openSelect("ug-type");
    await clickOption("工作空间");
    await waitFor(() => expect(st.calls.some((c) => c.url.includes("/system/workspaces/query"))).toBe(true));
    await waitFor(() => expect(screen.getByTestId("ug-scope-g2").textContent).toBe("研发空间"));
    // 选定作用域后列表请求带 group_type=WORKSPACE&scope_id=w1
    openSelect("ug-scope");
    await clickOption("研发空间");
    await waitFor(() => expect(st.calls.some((c) =>
      c.method === "GET" && c.url.includes("/system/user-groups?")
      && c.url.includes("group_type=WORKSPACE") && c.url.includes("scope_id=w1"))).toBe(true));
  });

  it("非系统管理员未选作用域：不发列表请求，显示「请选择工作空间或项目作用域」而不是 403 错误", async () => {
    seed(false);
    const st = mockBackend();
    renderTab();
    await switchToUnified();
    expect(await screen.findByTestId("ug-need-scope")).toBeTruthy();
    expect(screen.getByTestId("ug-need-scope").textContent).toContain("请选择工作空间或项目作用域");
    expect(st.calls.some((c) => c.method === "GET" && c.url.includes("/system/user-groups"))).toBe(false);
  });

  it("列表 403：画 locked 态（不演成空列表/系统错误）", async () => {
    seed(false);
    const st = mockBackend({ groupsStatus: 403 });
    renderTab();
    await switchToUnified();
    openSelect("ug-scope");
    await clickOption("研发空间");
    expect(await screen.findByTestId("ug-locked", {}, { timeout: 2000 })).toBeTruthy();
    expect(screen.getByTestId("ug-locked").textContent).toContain("没有该范围的用户组读取权限");
    expect(screen.queryByText("该范围还没有用户组")).toBeNull();
    expect(st.calls.some((c) => c.method === "GET" && c.url.includes("/system/user-groups?"))).toBe(true);
  });

  it("列表 500：error 态 + 重试按钮真重查；不画 locked", async () => {
    const st = mockBackend({ groupsStatus: 500 });
    renderTab();
    await switchToUnified();
    expect(await screen.findByTestId("ug-error", {}, { timeout: 2000 })).toBeTruthy();
    expect(screen.queryByTestId("ug-locked")).toBeNull();
    const before = st.calls.filter((c) => c.method === "GET" && c.url.includes("/system/user-groups")).length;
    st.groupsStatus = 200;
    fireEvent.click(screen.getByTestId("ug-retry"));
    await waitFor(() => expect(st.calls.filter((c) =>
      c.method === "GET" && c.url.includes("/system/user-groups")).length).toBeGreaterThan(before));
    expect(await screen.findByTestId("ug-row-g1")).toBeTruthy();
  });
});

describe("0130 统一用户组：新建/编辑与删除保护", () => {
  it("新建 SYSTEM 组：catalog 分族可整族全选，保存 body 逐字对齐 GroupCreateIn", async () => {
    const st = mockBackend();
    renderTab();
    await switchToUnified();
    await screen.findByTestId("ug-row-g1");
    fireEvent.click(screen.getByTestId("ug-create"));
    await screen.findByTestId("ug-modal");
    fireEvent.change(screen.getByTestId("ug-name"), { target: { value: "新平台组" } });
    // catalog 拉取并分族：system 族两项
    expect(await screen.findByTestId("ug-perm-system:user:read")).toBeTruthy();
    fireEvent.click(screen.getByTestId("ug-family-system"));
    await waitFor(() => expect(
      (screen.getByTestId("ug-perm-system:user:create") as HTMLInputElement).checked).toBe(true));
    fireEvent.click(screen.getByTestId("ug-save"));
    await waitFor(() => expect(st.calls.some(
      (c) => c.method === "POST" && c.url.endsWith("/system/user-groups"))).toBe(true));
    const body = JSON.parse(st.calls.find(
      (c) => c.method === "POST" && c.url.endsWith("/system/user-groups"))!.body!);
    expect(body).toEqual({
      name: "新平台组", type: "SYSTEM", scope_id: null, description: null,
      perms: ["system:user:read", "system:user:create"], is_global: false,
    });
  });

  it("新建 WORKSPACE 组：必须选作用域，body 带 scope_id 与空间白名单权限位", async () => {
    const st = mockBackend();
    renderTab();
    await switchToUnified();
    await screen.findByTestId("ug-row-g1");
    fireEvent.click(screen.getByTestId("ug-create"));
    await screen.findByTestId("ug-modal");
    openSelect("ug-type-select");
    await clickOption("工作空间");
    await waitFor(() => expect(st.calls.some((c) => c.url.includes("/system/workspaces/query"))).toBe(true));
    openSelect("ug-scope-select");
    await clickOption("研发空间");
    await screen.findByTestId("ug-perm-system:workspace:member:manage");
    fireEvent.click(screen.getByTestId("ug-perm-system:workspace:member:manage"));
    fireEvent.change(screen.getByTestId("ug-name"), { target: { value: "空间治理组" } });
    fireEvent.click(screen.getByTestId("ug-save"));
    await waitFor(() => expect(st.calls.some(
      (c) => c.method === "POST" && c.url.endsWith("/system/user-groups"))).toBe(true));
    const body = JSON.parse(st.calls.find(
      (c) => c.method === "POST" && c.url.endsWith("/system/user-groups"))!.body!);
    expect(body).toEqual({
      name: "空间治理组", type: "WORKSPACE", scope_id: "w1", description: null,
      perms: ["system:workspace:member:manage"], is_global: false,
    });
  });

  it("编辑组：类型/作用域不可改；保存 POST update 带 group_id/name/description/perms/is_global", async () => {
    const st = mockBackend();
    renderTab();
    await switchToUnified();
    await openRowMenu("g1");
    fireEvent.click(screen.getByTestId("ug-edit-g1"));
    await screen.findByTestId("ug-modal");
    expect((screen.getByTestId("ug-name") as HTMLInputElement).value).toBe("平台运维组");
    // antd Select disabled：容器带 ant-select-disabled（类型/作用域创建后不可改）
    expect(screen.getByTestId("ug-type-select").className).toContain("ant-select-disabled");
    await screen.findByTestId("ug-perm-system:user:read");
    fireEvent.change(screen.getByTestId("ug-desc"), { target: { value: "改说明" } });
    fireEvent.click(screen.getByTestId("ug-save"));
    await waitFor(() => expect(st.calls.some(
      (c) => c.method === "POST" && c.url.endsWith("/system/user-groups/update"))).toBe(true));
    const body = JSON.parse(st.calls.find(
      (c) => c.method === "POST" && c.url.endsWith("/system/user-groups/update"))!.body!);
    expect(body).toEqual({
      group_id: "g1", name: "平台运维组", description: "改说明",
      perms: ["system:user:read"], is_global: true,
    });
  });

  it("删除保护：全局组不渲染删除项；普通组确认后 POST delete body {group_id}", async () => {
    const st = mockBackend();
    renderTab();
    await switchToUnified();
    await openRowMenu("g1");
    expect(screen.queryByTestId("ug-delete-g1")).toBeNull();
    expect(screen.getByTestId("ug-edit-g1")).toBeTruthy();
    // 关掉 g1 菜单后开 g2（非全局）菜单
    fireEvent.click(screen.getByTestId("ug-row-actions-g2-more"));
    await waitFor(() => expect(screen.getByTestId("ug-delete-g2")).toBeTruthy());
    fireEvent.click(screen.getByTestId("ug-delete-g2"));
    expect(await screen.findByText("删除用户组「空间成员管理员」？",
      { selector: ".ant-modal-confirm-title" }, { timeout: 2000 })).toBeTruthy();
    expect(document.body.textContent).toContain("组成员关系随组清理");
    fireEvent.click(await screen.findByRole("button", { name: /删\s*除/ }, { timeout: 2000 }));
    await waitFor(() => expect(st.calls.some(
      (c) => c.method === "POST" && c.url.endsWith("/system/user-groups/delete"))).toBe(true));
    expect(JSON.parse(st.calls.find(
      (c) => c.method === "POST" && c.url.endsWith("/system/user-groups/delete"))!.body!))
      .toEqual({ group_id: "g2" });
  });

  it("按作用域授权：非系统管理员在空间作用域且是 WORKSPACE_ADMIN 才看到新建/编辑/删除", async () => {
    seed(false);
    mockBackend();
    renderTab();
    await switchToUnified();
    openSelect("ug-scope");
    await clickOption("研发空间");
    expect(await screen.findByTestId("ug-row-g1")).toBeTruthy();
    expect(screen.getByTestId("ug-create")).toBeTruthy();
    fireEvent.click(screen.getByTestId("ug-row-actions-g2-more"));
    expect(await screen.findByTestId("ug-edit-g2")).toBeTruthy();
  });
});

describe("0130 统一用户组：成员管理", () => {
  it("成员抽屉：读取列（账号/姓名/邮箱/手机号/来源）、搜索带 q、加入按账号、移出走确认", async () => {
    const st = mockBackend();
    renderTab();
    await switchToUnified();
    fireEvent.click(await screen.findByTestId("ug-members-g1"));
    expect(await screen.findByTestId("ug-members-drawer")).toBeTruthy();
    expect(await screen.findByText("爱丽丝")).toBeTruthy();
    const drawer = screen.getByTestId("ug-members-drawer");
    expect(drawer.textContent).toContain("a@x.com");
    expect(drawer.textContent).toContain("13800000001");
    expect(drawer.textContent).toContain("manual");
    expect(screen.getByTestId("ug-member-hint").textContent).toContain("系统用户组");

    const search = screen.getByTestId("ug-member-search");
    fireEvent.change(search, { target: { value: "alice" } });
    fireEvent.keyDown(search, { key: "Enter", code: "Enter", keyCode: 13 });
    await waitFor(() => expect(st.membersCalls!.some((u) => u.includes("q=alice"))).toBe(true));

    fireEvent.change(screen.getByTestId("ug-member-account"), { target: { value: "bob" } });
    fireEvent.click(screen.getByTestId("ug-member-add"));
    await waitFor(() => expect(st.calls.some(
      (c) => c.method === "POST" && c.url.endsWith("/system/user-groups/members/set"))).toBe(true));
    expect(JSON.parse(st.calls.find(
      (c) => c.method === "POST" && c.url.endsWith("/system/user-groups/members/set"))!.body!))
      .toEqual({ group_id: "g1", account: "bob" });

    fireEvent.click(await screen.findByTestId("ug-member-remove-u9"));
    expect(await screen.findByText("把「alice」移出该用户组？",
      { selector: ".ant-modal-confirm-title" }, { timeout: 2000 })).toBeTruthy();
    // 行内的「移出」钮也在 DOM 里：按 Modal.confirm 容器取它自己的主按钮
    fireEvent.click(document.querySelector<HTMLElement>(
      ".ant-modal-confirm-btns .ant-btn-primary")!);
    await waitFor(() => expect(st.calls.some(
      (c) => c.method === "POST" && c.url.endsWith("/system/user-groups/members/remove"))).toBe(true));
    expect(JSON.parse(st.calls.find(
      (c) => c.method === "POST" && c.url.endsWith("/system/user-groups/members/remove"))!.body!))
      .toEqual({ group_id: "g1", user_id: "u9" });
  });

  it("成员类型提示：WORKSPACE 组提示须先是空间成员", async () => {
    mockBackend();
    renderTab();
    await switchToUnified();
    fireEvent.click(await screen.findByTestId("ug-members-g2"));
    const hint = await screen.findByTestId("ug-member-hint");
    expect(hint.textContent).toContain("该工作空间的成员");
    // 抽屉内 table 只有表头空态（mock 返回仍有旧成员无妨，只钉提示文案）
    expect(within(screen.getByTestId("ug-members-drawer")).getByTestId("ug-member-account")).toBeTruthy();
  });
});
