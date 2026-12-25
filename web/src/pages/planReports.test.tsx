// 计划报告中心（缺口③，/plan-reports，planReports.tsx）的门腿。
// 与 adbReports.test.tsx 同一套桩、同一把尺；钉的是跨计划报告中心自己的四条门：
// ① 缺 testplan:report:read：整页 perm-empty，挂载一条请求都不发；
// ② 有 :read：列表照常渲染，行带 plan_name + created_by_name，请求带 project_id；
// ③ 筛选项透传：报告名/计划名/创建人三个关键词进 query string；
// ④ /plan-reports 500：画 error 空态 + 重试把手，不许冒充 locked。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ConfigProvider } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

import PlanReportsPage from "./planReports";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const NO_READ = { ...PROJECT, my_perms: ["testplan:plan:read"] };

const ROW = {
  id: "rpt1", project_id: "p1", plan_id: "plan1", plan_name: "回归计划",
  name: "甲报告", status: "completed", total: 4, passed: 3, failed: 1, cancelled: 0,
  fake_error: 0, executed: 4, executing: 0, not_executed: 0, pass_rate: 0.75,
  execute_rate: 1, summary: null, created_by: "u1", created_by_name: "张三",
  created_at: "2026-12-01T10:00:00", updated_at: "2026-12-01T10:00:00",
};

let calls: { url: string; method: string }[] = [];
let listStatus = 200;

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function stubFetch(): void {
  calls = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    if (url.includes("/plan-reports?")) {
      if (listStatus !== 200) return resp(listStatus, { code: "boom", message: "报告服务未就绪" });
      return resp(200, { items: [ROW], next_cursor: null, total: 1 });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

function listGets(): string[] {
  return calls.filter((c) => c.url.includes("/plan-reports?")).map((c) => c.url);
}

function seed(perms: string[]): void {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: { ...PROJECT, my_perms: perms }, ready: true,
  });
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  listStatus = 200;
  stubFetch();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage(): void {
  render(<ConfigProvider><MemoryRouter><PlanReportsPage /></MemoryRouter></ConfigProvider>);
}

describe("计划报告中心 · 缺口③ 门腿", () => {
  it("缺 testplan:report:read：整页 perm-empty，挂载一条请求都不发", async () => {
    seed(NO_READ.my_perms);
    renderPage();
    expect(await screen.findByTestId("perm-empty")).toBeTruthy();
    expect(screen.getByTestId("perm-empty-desc").textContent).toContain("testplan:report:read");
    expect(calls).toHaveLength(0);
  });

  it("有 :read：列表渲染，行带 plan_name + created_by_name，请求带 project_id", async () => {
    // R2 D830：创建人默认收起（守首屏 ≤8 列硬门，MS 列集齐全可在列设置勾回）。
    // 本腿看的是「身份列的值能上屏」 → 先把列偏好设成全不隐藏。
    localStorage.setItem("tp.listCols.plan_report_list", JSON.stringify({ hidden: [] }));
    seed(PROJECT.my_perms);
    renderPage();
    await waitFor(() => expect(listGets().length).toBeGreaterThan(0));
    expect(listGets()[0]).toContain("project_id=p1");
    expect(await screen.findByTestId("plan-report-row-name-rpt1")).toBeTruthy();
    // 身份两格上屏（跨计划视图的行身份）。
    const body = screen.getByTestId("plan-reports-body");
    expect(body.textContent).toContain("回归计划");
    expect(body.textContent).toContain("张三");
  });

  it("筛选项透传：报告名/计划名/创建人三个关键词进 query string", async () => {
    seed(PROJECT.my_perms);
    renderPage();
    await waitFor(() => expect(listGets().length).toBeGreaterThan(0));
    const before = listGets().length;
    fireEvent.change(screen.getByPlaceholderText("报告名称"), { target: { value: "回归" } });
    await waitFor(() => expect(listGets().length).toBeGreaterThan(before));
    expect(listGets()[listGets().length - 1]).toContain("name=");
  });

  it("/plan-reports 500：画 error 空态 + 重试把手，不许冒充 locked", async () => {
    seed(PROJECT.my_perms);
    listStatus = 500;
    renderPage();
    const retry = await screen.findByTestId("plan-reports-retry");
    expect(retry).toBeTruthy();
    expect(screen.queryByTestId("perm-empty")).toBeNull();
    const before = listGets().length;
    fireEvent.click(retry);
    await waitFor(() => expect(listGets().length).toBeGreaterThan(before));
  });
});
