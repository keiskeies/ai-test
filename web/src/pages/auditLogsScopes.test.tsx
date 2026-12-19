// 系统/工作空间操作日志独立页（pages/auditLogs.tsx 0130）：钉住权限门与三态。
//   ① 系统操作日志：非系统管理员 → locked 态且不发请求；系统管理员 → 打 /audit/system。
//   ② 工作空间操作日志：列表非 403 失败 → error 态（可重试，不冒充无权限）；403 → locked；
//      空列表 → empty 态；有空间 → 打 /audit/workspace?workspace_id=…。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import { SystemOperatingLogsPage, WorkspaceOperatingLogsPage } from "./auditLogs";
import { useAuth } from "../auth/store";

const calls: string[] = [];

type WsResp = { status: number; body: unknown };

function setUser(isSysAdmin: boolean) {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: isSysAdmin, status: "active" },
    project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "PROJECT_ADMIN", my_perms: ["*"] },
    ready: true,
  });
}

function mockBackend(wsResp: WsResp = { status: 200, body: { items: [] } }) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    calls.push(url);
    if (url.includes("/system/workspaces/query")) {
      return { ok: wsResp.status < 400, status: wsResp.status, json: async () => wsResp.body } as unknown as Response;
    }
    if (url.includes("/filter-meta")) {
      return { ok: true, status: 200, json: async () => ({
        operators: [], labels: {}, kinds: {}, unavailable: {}, supported_view_types: ["audit"],
        view_label: "操作日志", fields: [],
      }) } as unknown as Response;
    }
    if (url.includes("/saved-views")) return { ok: true, status: 200, json: async () => [] } as unknown as Response;
    if (url.includes("/project-member-candidates")) {
      return { ok: true, status: 200, json: async () => ({ items: [], next_cursor: null }) } as unknown as Response;
    }
    if (url.includes("/audit/meta")) {
      return { ok: true, status: 200, json: async () => ({ entries: [], object_types: [], modules: [] }) } as unknown as Response;
    }
    if (url.includes("/system/workspaces/projects/query")) {
      return { ok: true, status: 200, json: async () => ({ items: [] }) } as unknown as Response;
    }
    if (/\/audit(\/|\?)/.test(url) && !url.includes("/audit/meta")) {
      return { ok: true, status: 200, json: async () => ({ items: [], next_cursor: null }) } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({}) } as unknown as Response;
  }) as unknown as typeof fetch;
}

function renderPage(node: React.ReactElement) {
  return render(<MemoryRouter>{node}</MemoryRouter>);
}

beforeEach(() => {
  cleanup();
  calls.length = 0;
  setUser(true);
  mockBackend();
});

describe("操作日志独立页（0130 三级作用域）", () => {
  it("① 系统操作日志：非系统管理员画 locked，零请求", async () => {
    setUser(false);
    renderPage(<SystemOperatingLogsPage />);
    await waitFor(() => expect(screen.getByTestId("system-operating-logs-locked")).toBeTruthy());
    expect(screen.getByTestId("system-operating-logs-locked").textContent).toContain("没有系统操作日志权限");
    expect(calls.some((u) => u.includes("/audit/system"))).toBe(false);
    expect(screen.queryByTestId("system-operating-logs-page")).toBeNull();
  });

  it("① 系统操作日志：系统管理员打 GET /audit/system", async () => {
    renderPage(<SystemOperatingLogsPage />);
    await waitFor(() => expect(calls.some((u) => u.includes("/audit/system?"))).toBe(true));
    expect(screen.getByTestId("system-operating-logs-page")).toBeTruthy();
  });

  it("② 工作空间操作日志：非 403 失败画 error 态（可重试），不冒充无权限", async () => {
    mockBackend({ status: 500, body: { code: "err", message: "工作空间服务异常" } });
    renderPage(<WorkspaceOperatingLogsPage />);
    await waitFor(() => expect(screen.getByTestId("workspace-operating-logs-error")).toBeTruthy());
    expect(screen.getByTestId("workspace-operating-logs-error").textContent).toContain("工作空间列表没取到");
    expect(screen.getByTestId("workspace-operating-logs-retry")).toBeTruthy();
    expect(screen.queryByTestId("workspace-operating-logs-locked")).toBeNull();
  });

  it("② 工作空间操作日志：403 画 locked；空列表画 empty", async () => {
    mockBackend({ status: 403, body: { code: "forbidden", message: "无权访问" } });
    const { unmount } = renderPage(<WorkspaceOperatingLogsPage />);
    await waitFor(() => expect(screen.getByTestId("workspace-operating-logs-locked")).toBeTruthy());
    unmount();
    cleanup();
    mockBackend({ status: 200, body: { items: [] } });
    renderPage(<WorkspaceOperatingLogsPage />);
    await waitFor(() => expect(screen.getByTestId("workspace-operating-logs-empty")).toBeTruthy());
  });

  it("② 工作空间操作日志：有空间 → GET /audit/workspace?workspace_id=w1", async () => {
    mockBackend({ status: 200, body: { items: [{ id: "w1", org_id: "o1", org_name: "研发", name: "核心空间", member_count: 1, project_count: 1, my_role: "WORKSPACE_MEMBER", created_at: null }] } });
    renderPage(<WorkspaceOperatingLogsPage />);
    await waitFor(() => expect(screen.getByTestId("workspace-operating-logs-panel")).toBeTruthy());
    await waitFor(() => expect(calls.some((u) => u.includes("/audit/workspace?"))).toBe(true));
    const call = calls.find((u) => u.includes("/audit/workspace?"))!;
    const q = new URL(call, "http://x").searchParams;
    expect(q.get("workspace_id")).toBe("w1");
    expect(q.has("project_id")).toBe(false);
  });
});
