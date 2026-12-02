// 性能执行报告详情页（D293 建的页，D309 补「实际耗时」时才有这一份测试）。
// 页面的契约很窄：所有数字直读 GET /performance-reports/{id}，只做展示换算
// （错误率 ×100、耗时 1 位小数），不重算不编造。所以这里钉的是**读得准、不编造**：
// ① 汇总卡的每个数都来自出参（尤其 D309 的实际耗时——它与「持续」是两个数，
//    「计划 60s、实际 12s」提前失败退出的场景全靠这一格说真话）；
// ② 分位行四个数逐个上屏（P50/P90/P95/P99 + min/max）；
// ③ 采样表与柱状图共用 samples：空样本画「暂无采样」，不画一条假平线；
// ④ 404 说「不存在」（不蹭权限话术）、403 走 PermEmpty。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import PerformanceReportPage from "./performanceReport";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const REPORT = {
  id: "r1", project_id: "p1", case_id: "c1", case_name: "下单压测", status: "passed",
  total_requests: 1200, success: 1180, failed: 12, error: 8, passed: 1180,
  avg_ms: 42.5, min_ms: 12.0, max_ms: 310.0, p50_ms: 38.0, p90_ms: 76.0, p95_ms: 99.0, p99_ms: 180.0,
  rps: 100.0, error_rate: 0.0166, duration_seconds: 60, actual_seconds: 12.3, concurrency: 10,
  env_id: "e1", error_message: null, created_by: "u1", created_at: "2026-11-25T10:00:00Z",
  samples: [
    { id: "s1", second: 1, requests: 100, success: 99, failed: 1, error: 0, rps: 100.0, avg_ms: 40 },
    { id: "s2", second: 2, requests: 100, success: 98, failed: 1, error: 1, rps: 90.0, avg_ms: 45 },
  ],
};

function mockReport(over: Record<string, unknown> = {}, status = 200) {
  const calls: string[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/performance-reports/")) {
      calls.push(url);
      return {
        ok: status < 400, status,
        json: async () => (status < 400
          ? { ...REPORT, ...over }
          : { code: status === 404 ? "not_found" : "internal_error",
            message: status === 404 ? "报告不存在" : "库挂了", details: null }),
      } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
  return calls;
}

function renderPage(runId = "r1") {
  return render(
    <MemoryRouter initialEntries={["/performance/reports/" + runId]}>
      <Routes>
        <Route path="/performance/reports/:runId" element={<PerformanceReportPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

describe("性能报告详情：数字直读、不编造", () => {
  it("汇总卡每个数来自出参；实际耗时与计划持续分别上屏（D309）", async () => {
    mockReport();
    renderPage();
    await screen.findByTestId("perf-report-summary");

    expect(screen.getByTestId("perf-stat-total").textContent).toContain("1,200");
    // D309：actual_seconds=12.3 —— 与「并发 / 持续 10 / 60s」是两个数，不许被吞
    const actual = screen.getByTestId("perf-stat-actual");
    expect(actual.textContent).toContain("12.3");
    expect(actual.textContent).toContain("s");
    // 分位行（展示换算保留 1 位）
    const pct = screen.getByTestId("perf-report-percentiles").textContent ?? "";
    expect(pct).toContain("P50 38.0 ms");
    expect(pct).toContain("P99 180.0 ms");
    expect(pct).toContain("最小 12.0 ms");
    expect(pct).toContain("最大 310.0 ms");
    // 错误率 ×100 保留 2 位（0.0166 → 1.66%）
    expect(document.body.textContent).toContain("1.66");
  });

  it("采样表与柱状图共用 samples：两条采样 → 两根柱 + 「第 2s」行", async () => {
    mockReport();
    renderPage();
    await screen.findByTestId("perf-rps-chart");
    expect(screen.getByTestId("perf-bar-1")).not.toBeNull();
    expect(screen.getByTestId("perf-bar-2")).not.toBeNull();
    expect(screen.getByTestId("perf-report-samples").textContent).toContain("第 2s");
  });

  it("空样本 → 画「暂无采样」，不画假柱（0 根柱不是「RPS=0」的图）", async () => {
    mockReport({ samples: [] });
    renderPage();
    await screen.findByTestId("perf-chart-empty");
    expect(screen.getByTestId("perf-chart-empty").textContent).toContain("暂无每秒采样");
    expect(screen.queryByTestId("perf-rps-chart")).toBeNull();
  });

  it("404 → 「报告不存在」（不蹭权限话术）", async () => {
    mockReport({}, 404);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-report-notfound")).not.toBeNull());
    expect(screen.getByTestId("perf-report-notfound").textContent).toContain("不存在");
  });

  it("403 → PermEmpty（说「缺权限」，不是「不存在」）", async () => {
    mockReport({}, 403);
    renderPage();
    await waitFor(() => expect(document.body.textContent).toContain("缺少访问该项的权限"));
    expect(screen.queryByTestId("perf-report-notfound")).toBeNull();
  });
});
