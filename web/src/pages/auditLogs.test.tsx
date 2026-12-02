// 审计日志页（/system/audit-logs）：从设置页 Tab 拆出后的独立页。
// 钉：① 系统管理员进页拉 /audit 并画动作；② 非系统管理员给诚实空态、不发请求。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import AuditLogsPage from "./auditLogs";
import { useAuth } from "../auth/store";

const ROWS = [{
  id: "a1", ts: "2026-11-16T01:00:00+00:00", user_id: "u1", user_name: "张三",
  entry: "http", action: "env_create", target: "p1", ok: true, diff: null,
}];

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
    const body = url.includes("/audit") ? { items: ROWS, next_cursor: null } : { items: [] };
    return { ok: true, status: 200, json: async () => body } as unknown as Response;
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(() => { cleanup(); setUser(true); mockBackend(); });

describe("审计日志独立页", () => {
  it("系统管理员进页：拉 /audit 并把动作画上屏", async () => {
    const calls = mockBackend();
    render(<MemoryRouter><AuditLogsPage /></MemoryRouter>);
    const cell = await screen.findByTestId("audit-action");
    expect(cell.textContent).toBe("env_create");
    expect(calls.some((u) => u.includes("/audit?"))).toBe(true);
  });

  it("非系统管理员：给诚实空态，且不发 /audit 请求", async () => {
    setUser(false);
    const calls = mockBackend();
    render(<MemoryRouter><AuditLogsPage /></MemoryRouter>);
    expect(await screen.findByText("没有审计日志权限")).not.toBeNull();
    expect(calls.some((u) => u.includes("/audit"))).toBe(false);
  });
});
