// 性能独立对比页（MS compare 对齐）：/performance-reports/compare?left=&right=
// 复用 CompareReportsBody（与列表对比弹窗同一份内容）；缺参/同报告/不同用例各有明确状态。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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

// D1011 新测试真的等 CompareCharts（lazy）出来断言两张卡的标题，echarts 在 jsdom 里没有
// canvas，和 CompareCharts.test 一样在模块边界 mock 掉，只留下组件树。
vi.mock("echarts/core", () => ({
  use: vi.fn(),
  init: vi.fn(() => ({ setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn() })),
}));
vi.mock("echarts/charts", () => ({ LineChart: {} }));
vi.mock("echarts/components", () => ({ GridComponent: {}, TooltipComponent: {}, LegendComponent: {} }));
vi.mock("echarts/renderers", () => ({ CanvasRenderer: {} }));

import PerformanceComparePage from "./CompareReports";
import { useAuth } from "../../auth/store";
import type { PerfRun } from "../../api/performance";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function run(id: string, over: Partial<PerfRun> = {}): PerfRun {
  return { id, project_id: "p1", case_id: "c1", case_name: "下单压测" + id, status: "passed",
    total_requests: 1200, success: 1180, failed: 12, error: 8, passed: 1180,
    avg_ms: 42.5, min_ms: 12, max_ms: 310, p50_ms: 38, p90_ms: 76, p95_ms: 99, p99_ms: 180,
    rps: 100, error_rate: 0.0166, duration_seconds: 60, actual_seconds: 12.3, concurrency: 10,
    created_at: "2026-12-20T10:00:00Z", samples: [], ...over };
}

const CALLS: string[] = [];
let REPORT: Record<string, PerfRun> = {};

function mockBackend(): void {
  CALLS.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    CALLS.push(url);
    const m = /\/performance-reports\/(r\d+)\?/.exec(url);
    if (m) {
      return { ok: true, status: 200,
        json: async () => JSON.parse(JSON.stringify(REPORT[m[1]])) } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

function renderPage(entry: string) {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <PerformanceComparePage />
    </MemoryRouter>);
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  REPORT = { r1: run("r1"), r2: run("r2") };
  mockBackend();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});
afterEach(cleanup);

describe("性能独立对比页", () => {
  it("left/right 两份同用例报告：加载两个报告端点并渲染并排指标表", async () => {
    renderPage("/performance-reports/compare?left=r1&right=r2");
    await screen.findByTestId("perf-compare-table");
    expect(CALLS.filter((u) => u.includes("/performance-reports/r1?")).length).toBe(1);
    expect(CALLS.filter((u) => u.includes("/performance-reports/r2?")).length).toBe(1);
    expect(screen.getByTestId("perf-compare-same-case-note").textContent).toContain("同一用例");
    expect(document.body.textContent).toContain("下单压测r1");
    expect(document.body.textContent).toContain("下单压测r2");
  });

  it("不同用例：明说指标差异可能来自请求内容/配置本身", async () => {
    REPORT = { r1: run("r1"), r2: run("r2", { case_id: "c2", case_name: "搜索压测r2" }) };
    renderPage("/performance-reports/compare?left=r1&right=r2");
    await screen.findByTestId("perf-compare-table");
    expect(screen.getByTestId("perf-compare-diff-case").textContent).toContain("不同用例");
    expect(screen.queryByTestId("perf-compare-same-case-note")).toBeNull();
  });

  it("缺 left/right：不发报告请求，画错误空态并说明正确 URL 形状", async () => {
    renderPage("/performance-reports/compare?left=r1");
    const empty = await screen.findByTestId("perf-compare-missing-params");
    expect(empty.textContent).toContain("left");
    expect(empty.textContent).toContain("right");
    expect(CALLS.length).toBe(0);
  });

  it("left === right：拒绝对比同一份报告，不发请求", async () => {
    renderPage("/performance-reports/compare?left=r1&right=r1");
    const empty = await screen.findByTestId("perf-compare-same-id");
    expect(empty.textContent).toContain("同一份");
    expect(CALLS.length).toBe(0);
  });

  it("报告加载失败：画错误条而不是空表或假数据", async () => {
    global.fetch = vi.fn(async () => ({
      ok: false, status: 404,
      json: async () => ({ code: "not_found", message: "报告不存在" }),
    })) as unknown as typeof fetch;
    renderPage("/performance-reports/compare?left=r1&right=r2");
    await waitFor(() => expect(screen.getByTestId("perf-compare-error")).toBeTruthy());
    expect(screen.getByTestId("perf-compare-error").textContent).toContain("报告不存在");
    expect(screen.queryByTestId("perf-compare-table")).toBeNull();
  });

  it("D1011 对齐 MS 三卡：指标表在 Overview 卡，两张曲线各自 Load / Response Time 卡", async () => {
    REPORT = {
      r1: run("r1", { samples: [{ id: "s0", run_id: "r1", second: 0, requests: 10, success: 10,
        failed: 0, error: 0, rps: 10, avg_ms: 50 }] }),
      r2: run("r2", { samples: [{ id: "s1", run_id: "r2", second: 0, requests: 12, success: 12,
        failed: 0, error: 0, rps: 12, avg_ms: 60 }] }),
    };
    renderPage("/performance-reports/compare?left=r1&right=r2");
    await screen.findByTestId("perf-compare-table");
    const overview = screen.getByTestId("perf-compare-overview-card");
    expect(overview.textContent).toContain("Overview");
    expect(overview.contains(screen.getByTestId("perf-compare-table"))).toBe(true);
    // MS Overview 的 createTime 也有对应行（只多这一行，其余指标不变）。
    expect(overview.textContent).toContain("创建时间");
    const load = await screen.findByTestId("perf-compare-load-card");
    expect(load.textContent).toContain("Load");
    expect(load.contains(screen.getByTestId("perf-compare-chart-rps"))).toBe(true);
    const response = screen.getByTestId("perf-compare-response-card");
    expect(response.textContent).toContain("Response Time");
    expect(response.contains(screen.getByTestId("perf-compare-chart-ms"))).toBe(true);
  });
});
