// D590：报告页「逐秒曲线」卡（请求数 / 错误率 / 平均响应 + P90 整场参考线）。
//
// echarts 画进 canvas，jsdom 里量不到像素 ⇒ 本文件钉的是**可判定的代理面**，
// 不是「线画得对不对」：
// ① 三条曲线各自的容器 testid 在场（图挂上了，不是 Suspense 卡在半路）；
// ② 图注文案必须把「P90 是整场值不是逐秒值」说在**图上**——台账 :421 明令，
//    只写在代码注释里等于没说，用户只看得见图；
// ③ 空采样 → 画「暂无每秒采样」哨兵，不画一条假平线（D10 同一口径）；
// ④ 分母 0 的桶画断点不画 0%（错误率的诚实口径，扫源码钉）；
// ⑤ RpsChart 柱图仍在场 —— 补曲线不是替换柱图（量级图更好读，两张同源不打架）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { MemoryRouter, Route, Routes } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

// echarts 在模块顶层 use、init 时要 canvas —— jsdom 没有，直接跑会刷 100 条
// 「Not implemented: HTMLCanvasElement.prototype.getContext」。把四个入口 mock 在
// 模块边界（analysis.test.tsx / workbenchTrend.test 同法），钉 setOption 不钉像素。
//
// 好处不止是不炸：mock 之后 setOption 的入参变成可读对象，于是「P90 参考线到底
// 有没有进 markLine」「错误率序列的值是数字还是 null」这类口径能被**直接断言**，
// 不必靠源码正则猜。
const h = vi.hoisted(() => {
  const setOption = vi.fn();
  const resize = vi.fn(); const dispose = vi.fn();
  return { setOption, resize, dispose, chart: { setOption, resize, dispose },
    init: vi.fn(() => ({ setOption, resize, dispose })), use: vi.fn() };
});
vi.mock("echarts/core", () => ({ use: h.use, init: h.init }));
vi.mock("echarts/charts", () => ({ LineChart: { __stub: "LineChart" } }));
vi.mock("echarts/components", () => ({
  GridComponent: { __stub: "Grid" }, TooltipComponent: { __stub: "Tooltip" },
}));
vi.mock("echarts/renderers", () => ({ CanvasRenderer: { __stub: "CanvasRenderer" } }));

import PerformanceReportPage from "./performanceReport";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function report(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "r1", project_id: "p1", case_id: "c1", case_name: "下单压测", status: "passed",
    total_requests: 200, success: 190, failed: 6, error: 4,
    avg_ms: 42.5, min_ms: 12.0, max_ms: 310.0, p50_ms: 38.0, p90_ms: 76.0,
    p95_ms: 99.0, p99_ms: 180.0, rps: 100.0, error_rate: 0.05,
    duration_seconds: 60, actual_seconds: 2.0, concurrency: 10, env_id: "e1",
    error_message: null, created_by: "u1", created_at: "2026-11-25T10:00:00Z",
    samples_enough: true,
    error_distribution: [],
    time_series: [
      { second: 1, requests: 100, success: 99, failed: 1, error: 0, rps: 100.0, avg_ms: 40 },
      { second: 2, requests: 100, success: 98, failed: 1, error: 1, rps: 90.0, avg_ms: 45 },
    ],
    environment: { state: "bound", env_id: "e1", name: "性能预发", detail: "绑定环境" },
    resource_pool: { state: "not_collected", note: "未采集" },
    summary_note: "汇总不重算",
    samples: [], request_stats: [], error_log: { groups: [], top: [], details: [] },
    config_snapshot: {}, sample_logs: [],
    ...over,
  };
}

let current: Record<string, unknown> = report();

beforeEach(() => {
  cleanup();
  localStorage.clear();
  current = report();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/detail")) {
      return { ok: true, status: 200,
        json: async () => JSON.parse(JSON.stringify(current)) } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
});

async function renderPage(): Promise<void> {
  // 路由与 app.tsx 的哈希路由表同名（/performance/reports/:runId）——写错一个字母
  // 表现是「页面整块不渲染」，不是报错，所以这条必须与既有测试逐字一致。
  render(<MemoryRouter initialEntries={["/performance/reports/r1"]}>
    <Routes><Route path="/performance/reports/:runId" element={<PerformanceReportPage />} /></Routes>
  </MemoryRouter>);
  // lazy 组件要等一帧；曲线卡是异步进的，等它自己出现。
  await screen.findByTestId("perf-report-line-card");
}

describe("D590 报告页逐秒曲线", () => {
  it("①三条曲线的容器都在场（图挂上了，不是 Suspense 卡在半路）", async () => {
    await renderPage();
    // 容器出现即证明 lazy 边界内的组件挂载完成（挂载前这些 testid 不存在）。
    expect(await screen.findByTestId("perf-run-chart-requests")).toBeTruthy();
    expect(screen.getByTestId("perf-run-chart-error")).toBeTruthy();
    expect(screen.getByTestId("perf-run-chart-avg")).toBeTruthy();
  });

  it("②图注把「P90 是整场值不是逐秒值」说在图上", async () => {
    await renderPage();
    const note = await screen.findByTestId("perf-run-chart-note");
    const txt = note.textContent ?? "";
    // 三个要素缺一不可：说出是 P90、说清不是逐秒值、给出具体数。
    expect(txt).toContain("整场");
    expect(txt).toContain("不是逐秒值");
    expect(txt).toContain("76.0");   // report().p90_ms = 76.0
  });

  it("③空采样画「暂无每秒采样」哨兵，不画假平线", async () => {
    current = report({ time_series: [] });
    await renderPage();
    const empty = await screen.findByTestId("perf-run-charts-empty");
    expect(empty.textContent).toContain("暂无每秒采样");
  });

  it("④RpsChart 柱图仍在场（补曲线不是替换柱图）", async () => {
    await renderPage();
    expect(await screen.findByTestId("perf-rps-chart")).toBeTruthy();
    expect(screen.getByTestId("perf-report-chart-card")).toBeTruthy();
  });

  it("⑤错误率分母 0 的桶画断点（null）不画 0%：扫源码钉", async () => {
    // 这条量不到渲染（要真浏览器），但它是最容易被「顺手改成 0」的一条 ——
    // 「这一秒一个请求都没发」被画成「这一秒零错误」是撒谎，所以扫源码钉住。
    const src = readFileSync(
      join(dirname(fileURLToPath(import.meta.url)), "performance", "RunCharts.tsx"), "utf8");
    // 正向钉住那一行本身：它不在，分母 0 的桶就会算出 0/0 或 NaN 或 0%。
    expect(src).toContain("if (p.requests <= 0) return null;");
    // 反向只钉一件事：错误率的换算式不许被改成对分母 0 兜底。
    expect(src).not.toContain("(p.failed + p.error) / p.requests * 100 || 0");
  });

  it("⑥P90 参考线真进了 markLine，且不是第二条 series（防「每秒都有 P90」的误读）", async () => {
    await renderPage();
    // mock 之后 setOption 的入参是可读对象 —— 这条是**真断言**而不是源码正则：
    // 参考线必须挂在序列的 markLine 上。做成第二条 series 就会让人以为逐秒有 P90，
    // 那正是台账 :421 要防的误读。
    const calls = h.setOption.mock.calls.map((c) => c[0] as Record<string, unknown>);
    expect(calls.length).toBeGreaterThanOrEqual(3);   // 三张图各 setOption 一次
    const avg = calls[calls.length - 1] as {
      series: Array<Record<string, unknown>>; };
    const series = avg.series;
    expect(series).toHaveLength(1);                   // 只有响应耗时一条序列
    const mark = series[0].markLine as { data: Array<{ yAxis: number }> } | undefined;
    expect(mark, "响应耗时图上没有 P90 参考线").toBeTruthy();
    expect(mark!.data[0].yAxis).toBe(76.0);           // report().p90_ms
  });
});

