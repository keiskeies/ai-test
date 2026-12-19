// 操作日志三级作用域（settings/AuditTab.tsx，0130）：钉住作用域→端点/参数映射与详情字段。
//   ① project 作用域：GET /audit/project?size=…&project_id=…（不拼 legacy 的其它参数）；
//   ② workspace 作用域：必须带 workspace_id → GET /audit/workspace；缺 workspaceId 不发请求；
//   ③ system 作用域：GET /audit/system；并取 /audit/meta 词表与工作空间选项；
//   ④ 非 legacy 行展示 对象跳转（object_link → #/…）与详情里的字段变更/请求详情；
//   ⑤ legacy（不传 scope）仍打 GET /audit?project_id=…（存量语义不动）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import AuditTab from "./AuditTab";

const calls: { url: string; method: string; body: unknown }[] = [];

const ROW = {
  id: "e1",
  ts: "2026-12-10T01:00:00+00:00",
  user_id: "u1",
  user_name: "管理员",
  entry: "http",
  action: "project_update",
  target: "p1",
  ok: true,
  diff: { name: "项目改名" },
  workspace_id: "w1",
  workspace_name: "核心空间",
  project_id: "p1",
  project_name: "订单项目",
  object_type: "project",
  object_id: "p1",
  object_name: "订单项目",
  module: "project",
  title: "修改项目信息",
  object_link: "/projects/p1/settings",
  changes: { before: { name: "旧名" }, after: { name: "新名" } },
  request: { method: "POST", path: "/projects/p1" },
};

const META = {
  entries: [{ value: "http", label: "HTTP" }],
  object_types: [{ value: "project", label: "项目" }],
  modules: [{ value: "project", label: "项目管理" }],
};

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function auditCalls() {
  return calls.filter((c) => /\/audit(\/|$|\?)/.test(c.url) && !c.url.includes("/audit/meta"));
}

beforeEach(() => {
  cleanup();
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = null;
    if (typeof init?.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    calls.push({ url, method, body });
    if (url.includes("/filter-meta")) {
      return resp(200, {
        operators: [], labels: {}, kinds: {}, unavailable: {}, supported_view_types: ["audit"],
        view_label: "操作日志", fields: [],
      });
    }
    if (url.includes("/saved-views")) return resp(200, []);
    if (url.includes("/audit/meta")) return resp(200, META);
    if (url.includes("/system/workspaces/query")) {
      return resp(200, { items: [{ id: "w1", name: "核心空间", org_id: "o1", org_name: "研发", member_count: 1, project_count: 1, my_role: "SYSTEM_ADMIN", created_at: null }] });
    }
    if (url.includes("/system/workspaces/projects/query")) {
      return resp(200, { items: [{ id: "p1", name: "订单项目" }] });
    }
    if (url.includes("/project-member-candidates")) return resp(200, { items: [], next_cursor: null });
    if (/\/audit(\/|\?)/.test(url)) return resp(200, { items: [ROW], next_cursor: null });
    return resp(200, {});
  }) as unknown as typeof fetch;
});

describe("AuditTab 三级作用域（0130）", () => {
  it("① project 作用域：GET /audit/project + project_id；行展示对象跳转/模块；详情带 changes/request", async () => {
    render(<AuditTab projectId="p1" canSaveView={false} canDeleteView={false} scope="project" />);
    await waitFor(() => expect(auditCalls().length).toBeGreaterThan(0));
    const u = new URL(auditCalls()[0].url, "http://x");
    expect(u.pathname.endsWith("/audit/project")).toBe(true);
    expect(u.searchParams.get("project_id")).toBe("p1");
    expect(u.searchParams.has("workspace_id")).toBe(false);
    // 非 legacy 才取词表
    await waitFor(() => expect(calls.some((c) => c.url.includes("/audit/meta"))).toBe(true));
    // 行内对象跳转链接（hash 路由）
    await waitFor(() => expect(screen.getAllByTestId("audit-object-link").length).toBeGreaterThan(0));
    expect(screen.getAllByTestId("audit-object-link")[0].getAttribute("href")).toBe("#/projects/p1/settings");
    expect(screen.getAllByTestId("audit-module")[0].textContent).toBe("project");
    // 打开细节
    fireEvent.click(screen.getAllByTestId("audit-detail")[0]);
    await waitFor(() => expect(screen.getByTestId("audit-detail-card")).toBeTruthy());
    expect(screen.getByTestId("audit-detail-link").getAttribute("href")).toBe("#/projects/p1/settings");
    expect(screen.getByTestId("audit-detail-changes").textContent).toContain("旧名");
    expect(screen.getByTestId("audit-detail-changes").textContent).toContain("新名");
    expect(screen.getByTestId("audit-detail-request").textContent).toContain("/projects/p1");
    expect(screen.getByTestId("audit-detail-card").textContent).toContain("工作空间：核心空间");
    expect(screen.getByTestId("audit-detail-card").textContent).toContain("标题：修改项目信息");
  });

  it("② workspace 作用域：带 workspace_id → GET /audit/workspace；缺 workspaceId 不发日志请求", async () => {
    const { unmount } = render(<AuditTab projectId="" canSaveView={false} canDeleteView={false} scope="workspace" />);
    await waitFor(() => expect(calls.some((c) => c.url.includes("/audit/meta"))).toBe(true));
    expect(auditCalls().length).toBe(0);
    unmount();

    render(<AuditTab projectId="" canSaveView={false} canDeleteView={false} scope="workspace" workspaceId="w1" />);
    await waitFor(() => expect(auditCalls().length).toBeGreaterThan(0));
    const u = new URL(auditCalls()[0].url, "http://x");
    expect(u.pathname.endsWith("/audit/workspace")).toBe(true);
    expect(u.searchParams.get("workspace_id")).toBe("w1");
    expect(u.searchParams.has("project_id")).toBe(false);
  });

  it("③ system 作用域：GET /audit/system；工作空间选项走 /system/workspaces/query", async () => {
    render(<AuditTab projectId="" canSaveView={false} canDeleteView={false} scope="system" />);
    await waitFor(() => expect(auditCalls().length).toBeGreaterThan(0));
    const u = new URL(auditCalls()[0].url, "http://x");
    expect(u.pathname.endsWith("/audit/system")).toBe(true);
    expect(u.searchParams.has("project_id")).toBe(false);
    expect(u.searchParams.has("workspace_id")).toBe(false);
    await waitFor(() => expect(calls.some((c) => c.url.includes("/system/workspaces/query"))).toBe(true));
    // 系统作用域才画工作空间过滤
    expect(screen.getByTestId("audit-filter-workspace")).toBeTruthy();
    expect(screen.getByTestId("audit-filter-object-type")).toBeTruthy();
  });

  it("⑤ legacy（缺省 scope）仍打 GET /audit?project_id=…，且不取 /audit/meta", async () => {
    render(<AuditTab projectId="p1" canSaveView={false} canDeleteView={false} />);
    await waitFor(() => expect(auditCalls().length).toBeGreaterThan(0));
    const u = new URL(auditCalls()[0].url, "http://x");
    expect(u.pathname.endsWith("/audit")).toBe(true);
    expect(u.searchParams.get("project_id")).toBe("p1");
    expect(u.searchParams.has("object_type")).toBe(false);
    await new Promise((r) => setTimeout(r, 20));
    expect(calls.some((c) => c.url.includes("/audit/meta"))).toBe(false);
    expect(screen.queryByTestId("audit-filter-object-type")).toBeNull();
  });
});
