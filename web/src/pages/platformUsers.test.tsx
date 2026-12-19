// 平台用户页（/system/users）：从设置页 Tab 拆出后的独立页。
// 钉：① 系统管理员进页拉 /system/users 并画行；② 自己那一行没有启停把手（后端必 400）；
// ③ 非系统管理员给诚实空态、不发请求。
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

import PlatformUsersPage from "./platformUsers";
import { useAuth } from "../auth/store";

const ROWS = [
  { id: "u1", account: "a", name: "张三", email: null, is_system_admin: true, status: "active", created_at: null },
  { id: "u9", account: "other", name: "别人", email: null, is_system_admin: false, status: "active", created_at: null },
];

function setUser(isSysAdmin: boolean) {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: isSysAdmin, status: "active" },
    project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "PROJECT_ADMIN", my_perms: ["*"] },
    ready: true,
  });
}

function mockBackend() {
  const calls: string[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    const body = url.includes("/system/users") ? { items: ROWS, total: ROWS.length } : { items: [] };
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(() => { cleanup(); setUser(true); mockBackend(); });

describe("平台用户独立页", () => {
  it("系统管理员进页：拉 /system/users 并画两行，自己那行没有启停把手", async () => {
    const calls = mockBackend();
    render(<MemoryRouter><PlatformUsersPage /></MemoryRouter>);
    await screen.findAllByTestId("user-account");
    expect(calls.some((u) => u.includes("/system/users?"))).toBe(true);

    // 启停把手住在 ⋯ 菜单里；自己那行连 ⋯ 都不该出现（后端对 self 必 400，不渲染假门）。
    const handles = screen.getAllByTestId("users-row-actions-more");
    expect(handles).toHaveLength(1);
    const row = handles[0].closest("tr") as HTMLElement;
    expect(row.textContent).toContain("别人");
    expect(row.textContent).not.toContain("张三");
    fireEvent.click(handles[0]);
    await waitFor(() => expect(screen.getByTestId("user-toggle")).toBeTruthy());
    // 0130：平台用户页把 system:user:delete 折算成 canDelete 传给 UsersTab（系统管理员 * 命中）
    expect(screen.getByTestId("user-delete")).toBeTruthy();
  });

  it("非系统管理员：给诚实空态，且不发 /system/users 请求", async () => {
    setUser(false);
    const calls = mockBackend();
    render(<MemoryRouter><PlatformUsersPage /></MemoryRouter>);
    expect(await screen.findByText("没有用户管理权限")).not.toBeNull();
    expect(calls.some((u) => u.includes("/system/users"))).toBe(false);
  });
});
