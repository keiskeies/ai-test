// 三个新平台页的接线门（G1 / G3）：工作空间、用户组、系统仪表盘。
//
// 钉的是"页"这一层，不重测 Tab 自己（WorkspaceTab / UserGroupsTab / SystemDashboardTab
// 各自的组件测试在 settings/ 下）。这里只回答三个问题：
//   ① 非系统管理员进不进得去？——工作空间与用户组必须进得去（读门是空间角色 / 组织管理位），
//      系统仪表盘必须给 locked 说明且一请求不发。这条正是 D270 组织页当年翻车的地方。
//   ② 进去以后是否真把底下的组件挂上了（不是画了个标题的空壳）。
//   ③ 工作空间页的两签是否切得动、切过去才发那一签的请求（destroyOnHidden：不切就不该打）。
import { beforeEach, describe, expect, it, vi } from "vitest";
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

import WorkspacesPage from "./workspaces";
import UserGroupsPage from "./userGroups";
import SystemDashboardPage from "./systemDashboard";
import { useAuth } from "../auth/store";

const WS = {
  id: "w1", name: "研发一组", org_id: "o1", org_name: "研发中心",
  member_count: 3, project_count: 2, my_role: "WORKSPACE_ADMIN",
};
const QUOTA_ROW = {
  workspace_id: "w1", workspace_name: "研发一组", org_name: "研发中心",
  member_count: 3, project_count: 2, hard_enforce: false,
  my_role: "WORKSPACE_ADMIN", limits: { api_definition: 10 },
};
const ORG = {
  id: "o1", name: "研发中心", code: "rd", description: null, status: "normal",
  member_count: 5, project_count: 2, my_role: "ORG_ADMIN",
  my_perms: ["system:org:group:manage"], created_at: null,
};
const GROUP = { id: "g1", name: "缺陷处理组", description: null, member_count: 2, perms: ["system:org:group:manage"] };
const DASH = {
  users: 7, users_disabled: 1, orgs: 2, workspaces: 3, projects: 9, projects_archived: 1,
  runs_today: 4, runs_today_failed: 1, notify_sent_today: 0, channels: 2,
  channels_last_send_ok: 1, channels_last_send_failed: 0,
  day_timezone: "Asia/Shanghai", generated_at: "2026-12-08T10:00:00+00:00",
};

function setUser(isSysAdmin: boolean): void {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: isSysAdmin, status: "active" },
    project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "PROJECT_ADMIN", my_perms: ["*"] },
    ready: true,
  });
}

/** 按 URL 分派的 fetch 桩；返回被调用过的 URL 列表，供"没切签就不该打"这类断言。 */
function mockBackend(): string[] {
  const calls: string[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    let body: unknown = { items: [] };
    if (url.includes("/system/workspaces/quota/query")) body = { items: [QUOTA_ROW] };
    else if (url.includes("/system/quota/defaults/get")) body = { limits: {}, enabled_modules: {} };
    else if (url.includes("/system/workspaces/query")) body = { items: [WS] };
    else if (url.includes("/system/orgs/groups/query")) body = { items: [GROUP] };
    else if (url.includes("/system/orgs/query")) body = { items: [ORG] };
    else if (url.includes("/system/dashboard")) body = DASH;
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(() => { cleanup(); setUser(true); mockBackend(); });

describe("工作空间页（/workspaces）", () => {
  it("空间管理员（非系统管理员）进得去，且真把空间表画上屏", async () => {
    setUser(false);
    const calls = mockBackend();
    render(<MemoryRouter><WorkspacesPage /></MemoryRouter>);
    expect(await screen.findByTestId("tab-workspaces")).not.toBeNull();
    await waitFor(() => expect(screen.getByTestId("workspace-row-w1")).not.toBeNull());
    expect(calls.some((u) => u.includes("/system/workspaces/query"))).toBe(true);
    // 非系统管理员不给「新建空间」（后端 workspace_create 是静态位独占，给了就是假门）
    expect(screen.queryByTestId("ws-create")).toBeNull();
  });

  it("默认停在空间管理签：配额接口一次都不打；切到配额签才打，两签不并存", async () => {
    const calls = mockBackend();
    render(<MemoryRouter><WorkspacesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("workspace-row-w1")).not.toBeNull());
    expect(calls.filter((u) => u.includes("/system/workspaces/quota/query"))).toHaveLength(0);

    fireEvent.click(screen.getByText("配额"));
    expect(await screen.findByTestId("tab-quota")).not.toBeNull();
    await waitFor(() => expect(screen.getByTestId("quota-row-w1")).not.toBeNull());
    // destroyOnHidden：切走的那签整块卸掉，不留一份切回来时已过期的表
    expect(screen.queryByTestId("tab-workspaces")).toBeNull();
  });

  it("系统管理员进页才有「新建空间」", async () => {
    render(<MemoryRouter><WorkspacesPage /></MemoryRouter>);
    expect(await screen.findByTestId("ws-create")).not.toBeNull();
  });
});

describe("用户组页（/user-groups）", () => {
  it("组织管理员（非系统管理员）进得去，且组列表按所选组织拉出来", async () => {
    setUser(false);
    const calls = mockBackend();
    render(<MemoryRouter><UserGroupsPage /></MemoryRouter>);
    expect(await screen.findByTestId("user-groups-tab")).not.toBeNull();
    await waitFor(() => expect(screen.getByTestId("user-groups-row-g1")).not.toBeNull());
    expect(calls.some((u) => u.includes("/system/orgs/groups/query"))).toBe(true);
  });
});

describe("系统仪表盘页（/system/dashboard）", () => {
  it("系统管理员进页：拉 /system/dashboard 并把计数画上屏", async () => {
    const calls = mockBackend();
    render(<MemoryRouter><SystemDashboardPage /></MemoryRouter>);
    expect(await screen.findByTestId("system-dashboard-tab")).not.toBeNull();
    await waitFor(() => expect(screen.getByTestId("sys-dash-users").textContent).toContain("7"));
    expect(calls.some((u) => u.includes("/system/dashboard"))).toBe(true);
  });

  it("非系统管理员：给 locked 说明，一请求也不发", async () => {
    setUser(false);
    const calls = mockBackend();
    render(<MemoryRouter><SystemDashboardPage /></MemoryRouter>);
    expect(await screen.findByText("没有系统仪表盘权限")).not.toBeNull();
    expect(screen.queryByTestId("system-dashboard-tab")).toBeNull();
    expect(calls.filter((u) => u.includes("/system/dashboard"))).toHaveLength(0);
  });
});
