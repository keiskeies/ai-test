// 性能执行报告详情页（D293 建的页，D309 补「实际耗时」，4.4/G29 切 detail 腿 + 错误分布/环境）。
// 页面的契约很窄：所有数字直读 GET /performance-reports/{id}/detail，只做展示换算
// （错误率 ×100、耗时 1 位小数），不重算不编造。所以这里钉的是**读得准、不编造**：
// ① 汇总卡的每个数都来自出参（尤其 D309 的实际耗时——它与「持续」是两个数，
//    「计划 60s、实际 12s」提前失败退出的场景全靠这一格说真话）；
// ② 分位行四个数逐个上屏（P50/P90/P95/P99 + min/max）；samples_enough=false 时
//    整行换成确定性答案「样本不足」——分位列的 0.0 是引擎占位，不画 0（D10）；
// ③ 采样表与柱状图共用 time_series：空采样画「暂无采样」，不画一条假平线；
// ④ 错误分布：有分母有错误 → 逐桶画；有分母零错误 → 说「这是测量结果」；
//    零请求 → 说「没有分母的 0% 是假测量」——三种真话不共用一句含糊话；
// ⑤ 环境三态（bound/none/missing）与资源池「未采集」如实上屏；
// ⑥ 404 说「不存在」（不蹭权限话术）、403 走 PermEmpty。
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
  total_requests: 1200, success: 1180, failed: 12, error: 8,
  avg_ms: 42.5, min_ms: 12.0, max_ms: 310.0, p50_ms: 38.0, p90_ms: 76.0, p95_ms: 99.0, p99_ms: 180.0,
  rps: 100.0, error_rate: 0.0166, duration_seconds: 60, actual_seconds: 12.3, concurrency: 10,
  env_id: "e1", error_message: null, created_by: "u1", created_at: "2026-11-25T10:00:00Z",
  samples_enough: true,
  error_distribution: [
    { kind: "failed", label: "断言失败", count: 12, share: 0.01 },
    { kind: "error", label: "请求异常", count: 8, share: 8 / 1200 },
  ],
  time_series: [
    { second: 1, requests: 100, success: 99, failed: 1, error: 0, rps: 100.0, avg_ms: 40 },
    { second: 2, requests: 100, success: 98, failed: 1, error: 1, rps: 90.0, avg_ms: 45 },
  ],
  environment: { state: "bound", env_id: "e1", name: "性能预发", detail: "执行时绑定的环境" },
  resource_pool: { state: "not_collected", note: "未采集：本仓压测在后端进程内以协程执行，无资源池/执行器数据源" },
  summary_note: "汇总与 GET /performance-runs 列表行读同一行 perf_run，不重算",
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
  it("走 detail 腿；汇总卡每个数来自出参；实际耗时与计划持续分别上屏（D309）", async () => {
    const calls = mockReport();
    renderPage();
    await screen.findByTestId("perf-report-summary");
    expect(calls[0]).toContain("/performance-reports/r1/detail");
    // 口径自述直接上屏（同源红线不靠人背）
    expect(screen.getByTestId("perf-report-summary-note").textContent).toContain("同一行 perf_run");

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

  it("采样表与柱状图共用 time_series：两条采样 → 两根柱 + 「第 2s」行", async () => {
    mockReport();
    renderPage();
    await screen.findByTestId("perf-rps-chart");
    expect(screen.getByTestId("perf-bar-1")).not.toBeNull();
    expect(screen.getByTestId("perf-bar-2")).not.toBeNull();
    expect(screen.getByTestId("perf-report-samples").textContent).toContain("第 2s");
  });

  it("空样本 → 画「暂无采样」，不画假柱（0 根柱不是「RPS=0」的图）", async () => {
    mockReport({ time_series: [], samples_enough: false, error_distribution: [],
      total_requests: 0, error_rate: 0 });
    renderPage();
    await screen.findByTestId("perf-chart-empty");
    expect(screen.getByTestId("perf-chart-empty").textContent).toContain("暂无每秒采样");
    expect(screen.queryByTestId("perf-rps-chart")).toBeNull();
  });

  it("samples_enough=false → 分位行画确定性答案「样本不足」，不画 0.0 ms（D10）", async () => {
    mockReport({ samples_enough: false, total_requests: 0,
      p50_ms: 0, p90_ms: 0, p95_ms: 0, p99_ms: 0, min_ms: 0, max_ms: 0 });
    renderPage();
    const pct = await screen.findByTestId("perf-report-percentiles");
    expect(pct.textContent).toContain("样本不足");
    expect(pct.textContent).not.toContain("P95 0.0 ms");
  });

  it("错误分布（有错误）→ 逐桶画计数与占比（对总请求，不是对错误数）", async () => {
    mockReport();
    renderPage();
    const card = await screen.findByTestId("perf-report-errdist-card");
    expect(card.textContent).toContain("断言失败");
    expect(card.textContent).toContain("12 条");
    expect(card.textContent).toContain("1.00%");   // 12/1200
    expect(card.textContent).toContain("0.67%");   // 8/1200
    expect(card.textContent).toContain("占 1200 条总请求");
    expect(screen.getByTestId("perf-errdist-bar-failed")).not.toBeNull();
    expect(screen.getByTestId("perf-errdist-bar-error")).not.toBeNull();
  });

  it("错误分布：零错误场次说「这是测量结果」；零请求场次说「没有分母不画」——两种真话分开", async () => {
    mockReport({ error_distribution: [] });
    const { unmount } = renderPage();
    await screen.findByTestId("perf-errdist-clean");
    expect(screen.getByTestId("perf-errdist-clean").textContent).toContain("这是测量结果");
    unmount();

    cleanup();
    mockReport({ error_distribution: [], total_requests: 0, samples_enough: false });
    renderPage();
    await screen.findByTestId("perf-errdist-empty");
    expect(screen.getByTestId("perf-errdist-empty").textContent).toContain("假测量");
  });

  it("环境 bound 显名字；资源池恒「未采集」一句话", async () => {
    mockReport();
    renderPage();
    await screen.findByTestId("perf-env-bound");
    expect(screen.getByTestId("perf-env-bound").textContent).toContain("性能预发");
    expect(screen.getByTestId("perf-pool-note").textContent).toContain("未采集");
  });

  it("环境 none / missing 各画各的话术（missing 不猜名字）", async () => {
    mockReport({ environment: { state: "none", env_id: null, name: null,
      detail: "未绑定环境：压测直打用例里配置的 URL" } });
    const { unmount } = renderPage();
    await screen.findByTestId("perf-env-none");
    expect(screen.getByTestId("perf-env-none").textContent).toContain("未绑定环境");
    unmount();

    cleanup();
    mockReport({ environment: { state: "missing", env_id: "e9", name: null,
      detail: "执行时绑定的环境已删除，名字无从考证（不猜）" } });
    renderPage();
    await screen.findByTestId("perf-env-missing");
    expect(screen.getByTestId("perf-env-missing").textContent).toContain("已删除");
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
