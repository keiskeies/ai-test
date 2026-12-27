// 0135 计划报告剩余对齐：中心列（触发方式/耗时）、行内改名、批量删除；
// 报告详情分区（功能/接口/UI/压测）、目录导航、报告配置保存、新快照入口。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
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
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import PlanReportsPage from "./planReports";
import PlanReportDetailPage from "./planReportDetail";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const CROSS = {
  id: "rpt1", project_id: "p1", plan_id: "plan1", plan_name: "回归计划",
  name: "甲报告", status: "completed", total: 4, passed: 3, failed: 1, cancelled: 0,
  fake_error: 0, executed: 4, executing: 0, not_executed: 0, pass_rate: 0.75,
  execute_rate: 1, summary: null, trigger_mode: "manual", elapsed_ms: 1234,
  created_by: "u1", created_by_name: "张三",
  created_at: "2026-12-01T10:00:00", updated_at: "2026-12-01T10:00:00",
};

const DETAIL = {
  id: "r1", project_id: "p1", plan_id: "plan1", name: "结算回归 报告", status: "completed",
  total: 3, passed: 2, failed: 1, fake_error: 0, cancelled: 0, executed: 3, executing: 0,
  not_executed: 0, pass_rate: 2 / 3, execute_rate: 1, summary: null,
  trigger_mode: "manual", elapsed_ms: null, resource_pool_name: null,
  created_by: "u1", created_at: "2026-12-01T10:00:00", updated_at: null, items: [],
};

const DETAIL_ITEMS = [
  { id: "it1", report_id: "r1", link_id: "lk1", subject_type: "functional_case",
    subject_id: "fc1", subject_name: "登录功能", env_id: null, executed: true,
    executing: false, result: "passed", dispatch_run_id: null, created_at: null, updated_at: null },
  { id: "it2", report_id: "r1", link_id: "lk2", subject_type: "api_case",
    subject_id: "ac1", subject_name: "下单接口", env_id: null, executed: true,
    executing: false, result: "failed", dispatch_run_id: null, created_at: null, updated_at: null },
];

let calls: { url: string; method: string; body: unknown }[] = [];
let componentsState: Record<string, boolean> = {
  overview: true, summary: true, functional: true, api: true, ui: true, perf: false,
};

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function stubFetch(): void {
  calls = [];
  componentsState = { overview: true, summary: true, functional: true, api: true, ui: true, perf: false };
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.includes("/plan-reports/r1/sections") && method === "GET") {
      return resp(200, { report_id: "r1", components: { ...componentsState }, note: "x",
        breakdown: [
          { subject_type: "functional_case", result: "passed", executing: false, count: 2 },
          { subject_type: "api_case", result: "failed", executing: false, count: 1 },
        ] });
    }
    if (url.includes("/plan-reports/r1/components") && method === "GET") {
      return resp(200, { report_id: "r1", components: { ...componentsState }, note: "x" });
    }
    if (url.includes("/plan-reports/r1/components") && method === "PATCH") {
      componentsState = { ...componentsState, ...(body?.components ?? {}) };
      return resp(200, { report_id: "r1", components: { ...componentsState }, note: "x" });
    }
    if (url.includes("/plan-reports/r1/items")) {
      return resp(200, { items: DETAIL_ITEMS, next_cursor: null, total: 2 });
    }
    if (url.includes("/plan-reports/r1?") && method === "GET") return resp(200, DETAIL);
    if (url.includes("/plan-reports/r1") && method === "PATCH") {
      return resp(200, { ...CROSS, name: body?.name });
    }
    if (url.includes("/plan-reports/batch-delete") && method === "POST") {
      return resp(200, { ok: true, deleted: (body?.report_ids ?? []).length, skipped: 0 });
    }
    if (url.includes("/plan-reports?") && method === "GET") {
      return resp(200, { items: [CROSS], next_cursor: null, total: 1 });
    }
    if (url.includes("/plans/plan1/reports") && method === "POST") {
      return resp(201, { ...DETAIL, id: "r2", name: "新快照" });
    }
    if (url.includes("/plan-reports/r2") && method === "GET") {
      return resp(404, { code: "not_found", message: "不存在" });
    }
    return resp(404, { code: "not_found", message: "not mocked: " + url });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  stubFetch();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("计划报告中心（0135）", () => {
  function renderList() {
    render(<ConfigProvider><MemoryRouter><PlanReportsPage /></MemoryRouter></ConfigProvider>);
  }

  it("触发方式/耗时列：有值渲染，空值画「—」", async () => {
    renderList();
    await waitFor(() => expect(screen.getByTestId("plan-report-row-name-rpt1")).toBeTruthy());
    const body = screen.getByTestId("plan-reports-body").textContent ?? "";
    // MS 该列逐字「手动触发」（不带 icon），不是运行记录徽标的「▶ 手动」。
    expect(screen.getByTestId("plan-report-trigger-manual").textContent).toBe("手动触发");
    expect(body).toContain("1.2 s");
    expect(screen.getByTestId("plan-report-row-name-rpt1")).toBeTruthy();
  });

  it("行内改名：PATCH /plan-reports/rpt1 带 {project_id,name} 成功后重取列表", async () => {
    renderList();
    await waitFor(() => expect(screen.getByTestId("plan-report-row-actions-rpt1-more")).toBeTruthy());
    fireEvent.click(screen.getByTestId("plan-report-row-actions-rpt1-more"));
    await waitFor(() => expect(screen.getByTestId("plan-report-rename-rpt1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("plan-report-rename-rpt1"));
    await waitFor(() => expect(screen.getByTestId("plan-report-rename-input-rpt1")).toBeTruthy());
    fireEvent.change(screen.getByTestId("plan-report-rename-input-rpt1"), { target: { value: "乙报告" } });
    fireEvent.click(screen.getByTestId("plan-report-rename-save-rpt1"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH" && c.url.includes("/plan-reports/rpt1"))).toBe(true));
    const patch = calls.find((c) => c.method === "PATCH" && c.url.includes("/plan-reports/rpt1"));
    expect(patch?.body).toEqual({ project_id: "p1", name: "乙报告" });
  });

  it("批量删除：勾选后出现删除按钮，确认后 POST batch-delete 带 report_ids", async () => {
    renderList();
    await waitFor(() => expect(screen.getByTestId("plan-report-row-name-rpt1")).toBeTruthy());
    const cb = document.querySelector("tbody .ant-checkbox-input") as HTMLInputElement;
    expect(cb).toBeTruthy();
    fireEvent.click(cb);
    await waitFor(() => expect(screen.getByTestId("plan-reports-batch-delete")).toBeTruthy());
    fireEvent.click(screen.getByTestId("plan-reports-batch-delete"));
    await waitFor(() => expect(document.querySelector(".ant-modal-confirm-btns .ant-btn-dangerous")).toBeTruthy());
    fireEvent.click(document.querySelector(".ant-modal-confirm-btns .ant-btn-dangerous") as Element);
    await waitFor(() => expect(calls.some((c) => c.url.includes("/plan-reports/batch-delete"))).toBe(true));
    const call = calls.find((c) => c.url.includes("/plan-reports/batch-delete"));
    expect(call?.body).toEqual({ project_id: "p1", report_ids: ["rpt1"] });
  });
});

describe("计划报告详情分区（0135）", () => {
  function renderDetail() {
    render(
      <MemoryRouter initialEntries={["/plan-reports/r1"]}>
        <Routes>
          <Route path="/plan-reports/:id" element={<PlanReportDetailPage />} />
        </Routes>
      </MemoryRouter>,
    );
  }

  async function settled(): Promise<void> {
    await waitFor(() => expect(screen.getByTestId("plan-report-detail-overview")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("plan-report-section-functional")).toBeTruthy());
  }

  it("分区按开关渲染：functional/api 可见、perf 关闭不渲染；目录与分组计数上屏", async () => {
    renderDetail();
    await settled();
    expect(screen.getByTestId("plan-report-section-functional").textContent).toContain("通过 2");
    expect(screen.getByTestId("plan-report-section-api").textContent).toContain("未通过 1");
    expect(screen.queryByTestId("plan-report-section-perf")).toBeNull();
    expect(screen.getByTestId("plan-report-nav-functional")).toBeTruthy();
    expect(screen.queryByTestId("plan-report-nav-perf")).toBeNull();
    expect(screen.getByTestId("plan-report-nav-items")).toBeTruthy();
    expect(screen.getByTestId("plan-report-detail-summary")).toBeTruthy();
  });

  it("报告配置：关掉 api 保存 → PATCH 带 components，保存后 api 分区消失", async () => {
    renderDetail();
    await settled();
    fireEvent.click(screen.getByTestId("plan-report-config-open"));
    await waitFor(() => expect(screen.getByTestId("plan-report-config-api")).toBeTruthy());
    fireEvent.click(screen.getByTestId("plan-report-config-api"));
    fireEvent.click(screen.getByTestId("plan-report-config-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH"
      && c.url.includes("/plan-reports/r1/components"))).toBe(true));
    const patch = calls.find((c) => c.method === "PATCH" && c.url.includes("/plan-reports/r1/components"));
    expect((patch?.body as { components: Record<string, boolean> }).components.api).toBe(false);
    await waitFor(() => expect(screen.queryByTestId("plan-report-section-api")).toBeNull());
  });

  it("D1072 目录锚点不把 hash 路由带跑：点击分区链接 preventDefault 并滚到该分区节点", async () => {
    // 真浏览器实测过：裸 <a href="#pr-sec-api"> 在 createHashRouter 下会被当路径，
    // 点一下落到 catch-all → 弹回首页。jsdom 没有 scrollIntoView，补可计数桩。
    const spy = vi.fn();
    const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
    proto.scrollIntoView = spy;
    try {
      renderDetail();
      await settled();
      const link = screen.getByTestId("plan-report-nav-api");
      const ev = new MouseEvent("click", { bubbles: true, cancelable: true });
      fireEvent(link, ev);
      expect(ev.defaultPrevented).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
      expect((spy.mock.instances as unknown[])[0]).toBe(screen.getByTestId("plan-report-section-api"));
      // 「全部明细」走同一个处理：锚到明细 Card，而不是 #pr-sec-items 的地址
      const ev2 = new MouseEvent("click", { bubbles: true, cancelable: true });
      fireEvent(screen.getByTestId("plan-report-nav-items"), ev2);
      expect(ev2.defaultPrevented).toBe(true);
      expect((spy.mock.instances as unknown[])[1]).toBe(document.getElementById("pr-sec-items"));
    } finally {
      delete proto.scrollIntoView;
    }
  });

  it("生成新快照：POST /plans/plan1/reports 带 {project_id}", async () => {
    renderDetail();
    await settled();
    fireEvent.click(screen.getByTestId("plan-report-detail-save-snapshot"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.endsWith("/plans/plan1/reports"))).toBe(true));
    const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/plans/plan1/reports"));
    expect(post?.body).toEqual({ project_id: "p1" });
  });
});
