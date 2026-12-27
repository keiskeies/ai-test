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
// ⑦ L-4：返回按来源 —— 入口声明的 ?from= 决定回哪页，且全站每个入口都必须声明
//    （名单在 performanceReport.tsx，入口散在别的文件，靠一条源码扫描对账）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useEffect } from "react";
import { readFileSync, readdirSync } from "node:fs";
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

// D590：本页新增的「逐秒曲线」卡 lazy 挂了 echarts，而 jsdom 没有 canvas ⇒
// 每次渲染刷一片 Not implemented: getContext()，并把整页断言带红。
//
// 这里把 echarts 四个入口 mock 在模块边界（analysis.test / workbenchTrend.test 同法）。
// 本文件的被测面是「数字直读不编造」，曲线绘制不是它的靶子——曲线自己的口径
// 钉在 performanceReport.d590.test.tsx（那里连 setOption 入参一起断言）。
//
// 为什么不在 test.setup.ts 里全局 mock：setupFiles 的 mock 会被各文件自己的 vi.mock
// 遮蔽/干扰，而 d590 那份要拿 setOption 当断言对象，全局桩会把它变哑。谁用 echarts
// 谁自己声明，成本是多三行，换来的是各文件的 mock 意图互不串味。
const echartsStub = vi.hoisted(() => {
  const setOption = vi.fn();
  const resize = vi.fn(); const dispose = vi.fn();
  return { setOption, resize, dispose,
    init: vi.fn(() => ({ setOption, resize, dispose })), use: vi.fn() };
});
vi.mock("echarts/core", () => ({ use: echartsStub.use, init: echartsStub.init }));
vi.mock("echarts/charts", () => ({ LineChart: { __stub: "LineChart" } }));
vi.mock("echarts/components", () => ({
  GridComponent: { __stub: "Grid" }, TooltipComponent: { __stub: "Tooltip" },
}));
vi.mock("echarts/renderers", () => ({ CanvasRenderer: { __stub: "CanvasRenderer" } }));

// D591「导出」走 downloadBlob → createObjectURL（jsdom 没实现，桩掉并记录 Blob，
// analysis.test / api.test 同法）。下载触达的证明点就是这条桩被调到。
URL.createObjectURL = vi.fn(() => "blob:fake") as unknown as typeof URL.createObjectURL;
URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;

import PerformanceReportPage, { PERF_REPORT_ORIGINS } from "./performanceReport";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const REPORT = {
  id: "r1", project_id: "p1", case_id: "c1", case_name: "下单压测", status: "passed",
  // D1591：详情页「对比」复用 CompareReportsBody → perfApi.report 返回 PerfRun（带 samples）。
  samples: [],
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
  // W1 四页签数据（与后端 PerfReportDetailOut 同名同值；存量 run 为 NULL → 各自空结构）。
  request_stats: [
    { label: "下单", method: "POST", url: "http://x/orders", total: 1200, success: 1180,
      failed: 12, error: 8, error_rate: 20 / 1200, avg_ms: 42.5, min_ms: 12.0, max_ms: 310.0,
      p50_ms: 38.0, p90_ms: 76.0, p95_ms: 99.0, p99_ms: 180.0, throughput: 100.0,
      req_bytes: 0, resp_bytes: 123456 },
  ],
  error_log: {
    groups: [
      { group: "断言失败：金额不等", kind: "断言失败", count: 12, status: 200, label: "下单", method: "POST", url: "http://x/orders" },
      { group: "请求异常：连接超时", kind: "请求异常", count: 8, status: null, label: "下单", method: "POST", url: "http://x/orders" },
    ],
    top: [],
    details: [
      { no: 1, kind: "failed", reason: "金额不等", label: "下单", method: "POST", url: "http://x/orders", status: 200, sample: "" },
    ],
  },
  sample_logs: [
    { second: 1, requests: 100, success: 99, failed: 1, error: 0, rps: 100.0, avg_ms: 40 },
    { second: 2, requests: 100, success: 98, failed: 1, error: 1, rps: 90.0, avg_ms: 45 },
  ],
  config_snapshot: { source: "request", concurrency: 10, duration_seconds: 60, think_time_seconds: 0 },
};

function mockReport(over: Record<string, unknown> = {}, status = 200) {
  const calls: string[] = [];
  // D594「再次执行」走 POST /performance-cases/{id}/run（与用例列表 runOne 同一端点）。
  const runCalls: string[] = [];
  // D591「导出」走 GET /performance-reports/{id}/export。
  const exportCalls: string[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (/\/performance-cases\/[^/]+\/run$/.test(url)) {
      runCalls.push(url);
      return { ok: true, status: 200,
        json: async () => ({ run_id: "r2", status: "queued" }) } as unknown as Response;
    }
    // D591「导出」走 GET /performance-reports/{id}/export（JSON 载体，不是 Blob 响应）。
    if (/\/performance-reports\/[^/]+\/export/.test(url)) {
      exportCalls.push(url);
      return { ok: true, status: 200,
        json: async () => ({ filename: "下单压测-2026-11-25.html",
          media_type: "text/html; charset=utf-8", content: "<html>导出</html>",
          sample_count: 2 }) } as unknown as Response;
    }
    // D1591：详情页「对比」→ 同用例报告选择器拉 GET /performance-runs?...（列表页同端点）。
    if (url.includes("/performance-runs?")) {
      return { ok: true, status: 200,
        json: async () => ({ items: [
          { id: "r1", project_id: "p1", case_id: "c1", case_name: "下单压测", name: "首轮",
            status: "passed", created_at: "2026-11-25T10:00:00Z", trigger_source: "manual" },
          { id: "r2", project_id: "p1", case_id: "c1", case_name: "下单压测", name: "复轮",
            status: "passed", created_at: "2026-11-26T10:00:00Z", trigger_source: "manual" },
        ], next_cursor: null, total: 2 }) } as unknown as Response;
    }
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
    throw new Error("未 mock 的请求: " + url + (init?.method ? " " + init.method : ""));
  }) as unknown as typeof fetch;
  return { calls, runCalls, exportCalls };
}

/** 异步化轮询 + 停止的腿：detail 先回非终态（queued/running）再回终态，stop 回受理回执。
 *  statuses 按调用顺序逐个消费，耗尽后恒回最后一个——轮询据此在终态停拍。 */
function mockPolling(statuses: string[]) {
  const detailCalls: string[] = [];
  const stopCalls: string[] = [];
  let i = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/stop")) {
      stopCalls.push(url);
      return { ok: true, status: 200,
        json: async () => ({ ok: true, run_id: "r1", mode: "stoptest" }) } as unknown as Response;
    }
    if (url.includes("/performance-reports/")) {
      detailCalls.push(url);
      const st = statuses[Math.min(i, statuses.length - 1)];
      i += 1;
      return { ok: true, status: 200,
        json: async () => ({ ...REPORT, status: st }) } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
  return { detailCalls, stopCalls };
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
    const { calls } = mockReport();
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

  it("D1094 头部窄档可折行：两组各自成行、标题不折字", async () => {
    mockReport();
    renderPage();
    await screen.findByTestId("perf-report-summary");
    // 1024 展开侧栏时「左组 592 + 右组 513」塞不进 832px 的行：不折行的 flex 会把
    // 标题挤成 7 行（62px 宽）。这只靠 jsdom 量不出来，钉住的是那段内联样式的意图，
    // 8 档的实测数字记在 performanceReport.tsx D1094 注释里。
    const head = screen.getByTestId("perf-report-detail").firstElementChild as HTMLElement;
    expect(head.style.flexWrap).toBe("wrap");
    expect(head.style.alignItems).toBe("center");
    expect(head.style.rowGap).toBe("8px");
    const title = screen.getByTestId("perf-report-title");
    expect(title.style.whiteSpace).toBe("nowrap");
    expect(title.textContent).toContain("下单压测 · 执行报告");
  });

  it("D1170 汇总九卡改为 token 左色条指标卡：数字在上、标题在下、色走变量", async () => {
    mockReport();
    renderPage();
    await screen.findByTestId("perf-report-summary");
    const summary = screen.getByTestId("perf-report-summary");
    // 不再是 antd Statistic；九格一张不少，顺序与原页一致。
    expect(summary.querySelectorAll(".ant-statistic").length).toBe(0);
    const cards = [...summary.querySelectorAll(".tp-perfstat__card")] as HTMLElement[];
    expect(cards).toHaveLength(9);
    expect(cards.map((c) => c.querySelector(".tp-perfstat__label")!.textContent)).toEqual([
      "总请求", "成功", "失败", "错误", "RPS", "错误率", "平均耗时", "并发 / 持续", "实际耗时",
    ]);
    // MS 顺序：数字行在标题之前；颜色是变量（随深浅主题）不是写死的 hex。
    for (const c of cards) {
      const kids = [...c.children] as HTMLElement[];
      expect(kids[0].className).toBe("tp-perfstat__valuerow");
      expect(c.style.getPropertyValue("--tp-perfstat-accent")).toMatch(/^var\(--tp-/);
    }
    // 千分位是 antd Statistic 的默认行为；换卡后必须保留（1,200）。
    expect(cards[0].textContent).toContain("1,200");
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

/**
 * L-4 第二条腿：返回按来源。
 *
 * 这一页有 5 个入口（性能报告列表 3 个 + 性能用例列表 2 个），此前返回写死
 * `/performance-cases` —— 从报告列表进来的人（3/5 的入口）被送去另一张表。
 * 这里钉四件事：① 声明过来源就回来源；② 没声明就回默认那页；③ **按钮文案跟着
 * 去处变** —— 写「返回列表」而去处其实是「性能用例」，等于让人以为它带回自己来时
 * 那一页，而它不会；④ 全站每个入口都真的声明了来源（源码扫描，见最后一条）。
 */

/** 落地探针：这条腿要看的只有「去了哪」，页签壳与真列表都不属于它。 */
function Landed({ at, seen }: { at: string; seen: string[] }) {
  useEffect(() => { seen.push(at); }, [at, seen]);
  return <div data-testid={"landed-" + at} />;
}

describe("W1 四页签：读 detail 已有列、空维度不编造", () => {
  async function openTab(key: string): Promise<void> {
    // antd Tabs 的页签头是 [role=tab]，按可读文案点（与 notifyInbox 的页签同法）。
    const labels: Record<string, string> = {
      reqstats: "请求统计", errlog: "错误记录", logdetails: "日志详情", config: "测试配置",
      monitor: "监控详情",
    };
    fireEvent.click(screen.getByRole("tab", { name: labels[key] }));
  }

  it("四个页签在场；概览默认展开且原有汇总卡 testid 未动", async () => {
    mockReport();
    renderPage();
    await screen.findByTestId("perf-report-summary");
    const tabs = screen.getByTestId("perf-report-tabs");
    for (const name of ["测试概览", "测试详情", "请求统计", "错误记录", "日志详情", "监控详情", "测试配置"]) {
      expect(tabs.textContent).toContain(name);
    }
  });

  it("请求统计：逐 label 上屏（方法/地址/总数/成功/均值/吞吐），空数组说「没产出明细」", async () => {
    mockReport();
    renderPage();
    await screen.findByTestId("perf-report-summary");
    await openTab("reqstats");
    const grid = await screen.findByTestId("perf-tab-reqstats");
    expect(grid.textContent).toContain("下单");
    expect(grid.textContent).toContain("POST");
    // 请求统计是原始数直读（不过 numfmt 千分位）：总数 1200 原样上屏。
    expect(grid.textContent).toContain("1200");
    // 空维度：存量 run 的 request_stats 为 NULL → 空数组，说「没产出」而不是画 0 行。
    cleanup();
    mockReport({ request_stats: [] });
    renderPage();
    await screen.findByTestId("perf-report-summary");
    await openTab("reqstats");
    expect((await screen.findByTestId("perf-tab-reqstats-empty")).textContent)
      .toContain("没有产出请求级明细");
  });

  it("错误日志：分组计数上屏；无失败说「这是测量结果」", async () => {
    mockReport();
    renderPage();
    await screen.findByTestId("perf-report-summary");
    await openTab("errlog");
    const grid = await screen.findByTestId("perf-tab-errlog");
    expect(grid.textContent).toContain("断言失败：金额不等");
    expect(grid.textContent).toContain("12 条");
    // 无失败：groups 空 → 说测量结果，不编造的 0%。
    cleanup();
    mockReport({ error_log: { groups: [], top: [], details: [] } });
    renderPage();
    await screen.findByTestId("perf-report-summary");
    await openTab("errlog");
    expect((await screen.findByTestId("perf-tab-errlog-empty")).textContent)
      .toContain("没有断言失败");
  });

  it("日志详情：逐秒桶上屏；空采样说「没有逐秒采样日志」", async () => {
    mockReport();
    renderPage();
    await screen.findByTestId("perf-report-summary");
    await openTab("logdetails");
    const grid = await screen.findByTestId("perf-tab-logdetails");
    expect(grid.textContent).toContain("第 2s");
    cleanup();
    mockReport({ sample_logs: [] });
    renderPage();
    await screen.findByTestId("perf-report-summary");
    await openTab("logdetails");
    expect((await screen.findByTestId("perf-tab-logdetails-empty")).textContent)
      .toContain("没有逐秒采样日志");
  });

  it("配置：快照标量逐行画；空快照说「没有配置快照」", async () => {
    mockReport();
    renderPage();
    await screen.findByTestId("perf-report-summary");
    await openTab("config");
    const grid = await screen.findByTestId("perf-tab-config");
    expect(grid.textContent).toContain("concurrency");
    expect(grid.textContent).toContain("10");
    cleanup();
    mockReport({ config_snapshot: {} });
    renderPage();
    await screen.findByTestId("perf-report-summary");
    await openTab("config");
    expect((await screen.findByTestId("perf-tab-config-empty")).textContent)
      .toContain("没有配置快照");
  });

  it("监控详情：无监控器说没有配置；有配置只回显名称/指标/PromQL 并标未采集（不画假曲线）", async () => {
    mockReport();
    renderPage();
    await screen.findByTestId("perf-report-summary");
    await openTab("monitor");
    expect((await screen.findByTestId("perf-report-monitors-empty")).textContent)
      .toContain("没有配置监控器");
    cleanup();

    mockReport({ monitors: [
      { name: "压测节点-1", ip: "10.0.0.7", port: 9100, description: "node exporter",
        state: "not_collected", note: "未采集：本仓压测进程未接入 Prometheus/监控数据源",
        metrics: [{ label: "CPU 使用率", promql: "rate(node_cpu_seconds_total[1m])" }] },
    ] });
    renderPage();
    await screen.findByTestId("perf-report-summary");
    await openTab("monitor");
    const box = await screen.findByTestId("perf-report-monitors");
    expect(box.textContent).toContain("压测节点-1");
    expect(box.textContent).toContain("10.0.0.7:9100");
    expect(box.textContent).toContain("CPU 使用率");
    expect(box.textContent).toContain("rate(node_cpu_seconds_total[1m])");
    expect(screen.getByTestId("perf-monitor-state-0").textContent).toContain("未采集");
    expect(screen.getByTestId("perf-monitor-note").textContent).toContain("未接入 Prometheus");
  });
});

describe("W1 异步化：queued/running 轮询到终态 + 停止", () => {
  it("queued → 轮询拍 detail，收口到终态后停拍", async () => {
    // 先两拍非终态（queued、running），第三拍终态（passed）——轮询应在终态后不再发请求。
    const { detailCalls } = mockPolling(["queued", "running", "passed"]);
    renderPage();
    // 首拍即非终态：先看到「运行中」提示与停止入口。
    await screen.findByTestId("perf-report-running");
    await screen.findByTestId("perf-report-stop");
    // 等到第三拍（终态）落地：running 提示消失、状态 Tag 变「通过」。
    await waitFor(() => expect(screen.getByTestId("perf-report-status").textContent).toBe("通过"),
      { timeout: 10000 });
    expect(screen.queryByTestId("perf-report-running")).toBeNull();
    expect(detailCalls.length).toBeGreaterThanOrEqual(3);
  });

  it("终态不轮询：只发一次 detail，没有运行中提示也没有停止入口", async () => {
    const { detailCalls } = mockPolling(["passed"]);
    renderPage();
    await screen.findByTestId("perf-report-summary");
    // 给轮询可能的溢出留一点时间，确认没有第二拍。
    await new Promise((r) => setTimeout(r, 2 * 1500 + 200));
    expect(detailCalls.length).toBe(1);
    expect(screen.queryByTestId("perf-report-running")).toBeNull();
    expect(screen.queryByTestId("perf-report-stop")).toBeNull();
  });

  it("运行中点停止 → POST stop（mode=stoptest）并立即重拉一次 detail", async () => {
    const { stopCalls, detailCalls } = mockPolling(["running", "running", "passed"]);
    renderPage();
    const stopBtn = await screen.findByTestId("perf-report-stop");
    const before = detailCalls.length;
    fireEvent.click(stopBtn);
    // antd Modal.confirm 的静态弹窗挂 body 独立 root；okText「停止」两字之间 antd 会插空格，
    // 匹配时剥光空白再比对（adbDevices.test.tsx:446 同款 findOk 手法）。
    const findOk = () => Array.from(document.querySelectorAll<HTMLElement>(".ant-modal-confirm-btns button"))
      .find((b) => (b.textContent ?? "").replace(/\s+/g, "") === "停止");
    await waitFor(() => expect(findOk()).toBeTruthy(), { timeout: 5000 });
    fireEvent.click(findOk() as HTMLElement);
    await waitFor(() => expect(stopCalls.length).toBe(1), { timeout: 5000 });
    expect(stopCalls[0]).toContain("/performance-runs/r1/stop");
    // 停止受理后立刻重拉 detail（不等下一拍轮询）。
    expect(detailCalls.length).toBeGreaterThan(before);
  });
});

describe("L-4 返回按来源", () => {
  function renderWithSearch(search: string) {
    const seen: string[] = [];
    render(
      <MemoryRouter initialEntries={["/performance/reports/r1" + search]}>
        <Routes>
          <Route path="/performance/reports/:runId" element={<PerformanceReportPage />} />
          <Route path="/performance-reports" element={<Landed at="/performance-reports" seen={seen} />} />
          <Route path="/performance-cases" element={<Landed at="/performance-cases" seen={seen} />} />
        </Routes>
      </MemoryRouter>,
    );
    return seen;
  }

  it("入口声明「我从性能报告列表来」→ 按钮说「返回性能报告」，点了落回性能报告", async () => {
    mockReport();
    const seen = renderWithSearch("?from=performance-reports");
    const btn = await screen.findByTestId("perf-report-back");
    expect(btn.textContent).toBe("返回性能报告");
    fireEvent.click(btn);
    await waitFor(() => expect(seen).toEqual(["/performance-reports"]));
  });

  it("入口声明「我从性能用例列表来」→ 文案与去处都是性能用例（两者不许打架）", async () => {
    mockReport();
    const seen = renderWithSearch("?from=performance-cases");
    const btn = await screen.findByTestId("perf-report-back");
    expect(btn.textContent).toBe("返回性能用例");
    fireEvent.click(btn);
    await waitFor(() => expect(seen).toEqual(["/performance-cases"]));
  });

  it("没带来源 / 带了个名单外的串 → 都回默认那页并说清是哪儿（不拿地址里的串拼跳转）", async () => {
    mockReport();
    const seen = renderWithSearch("");
    const btn = await screen.findByTestId("perf-report-back");
    expect(btn.textContent).toBe("返回性能用例");
    fireEvent.click(btn);
    await waitFor(() => expect(seen).toEqual(["/performance-cases"]));

    // 地址栏的 query 是用户可改的输入。名单外的串若被当真，跳转会落到一个不存在
    // 的页签（或别人的页面），而文案已经先一步承诺了那里有他的列表。
    cleanup();
    mockReport();
    const seen2 = renderWithSearch("?from=" + encodeURIComponent("/settings"));
    const btn2 = await screen.findByTestId("perf-report-back");
    expect(btn2.textContent, "名单外的来源必须当没带")
      .toBe("返回性能用例");
    fireEvent.click(btn2);
    await waitFor(() => expect(seen2).toEqual(["/performance-cases"]));
  });

  it("页头说明「这条不在报告中心」；来源已是性能报告列表时不再递回程票", async () => {
    // 计划 L-4 点名的后半句。为什么必须在这页说：从性能用例的「最近结果」徽标进来的
    // 人，下一站会去「全部报告」找同类结果，而那里物理上没有压测（报告中心读执行记录，
    // 压测结果不落那张表）。不说，他就白跑一趟；说了，还得给他一条真能走的路。
    mockReport();
    const seen = renderWithSearch("?from=performance-cases");
    const note = await screen.findByTestId("perf-report-where");
    expect(note.textContent).toContain("报告中心不收压测");
    // 人从「性能用例」来，性能报告列表他还没去过 → 给一条真跳过去的入口
    const link = screen.getByTestId("perf-report-goto-list");
    fireEvent.click(link);
    await waitFor(() => expect(seen).toEqual(["/performance-reports"]));

    // 反过来：刚从性能报告列表点进来的人已经站在那一页了，同一屏再放一个「看全部性能报告」
    // 就是第二个指向同处的控件（product 契约对动作列的克制是同一口径）。
    cleanup();
    mockReport();
    renderWithSearch("?from=performance-reports");
    await screen.findByTestId("perf-report-where");
    expect(screen.queryByTestId("perf-report-goto-list")).toBeNull();
  });

  it("入口源码对账：每个跳向报告详情的 nav 都带名单内的 ?from=", () => {
    // 名单住在详情页（PERF_REPORT_ORIGINS），入口字面量散在别的文件，编译器看不见
    // 这层耦合；这条门是它们之间的对账。判据形状照 src/navTargets.contract.test.ts：
    // 在源码文本层比 —— 「哪个页面跳过来」本身就是跨文件的字符串约定，渲染测试只会
    // 钉住当场被渲染的那一个入口，扫不出「第四个人忘了声明」。
    // 扫整个 src/（不是只扫 pages/）：入口以后可能长在 layout/ 或 api/ 里，只扫自己
    // 那本目录 = 新增入口默认逃过对账。尺子照 src/navTargets.contract.test.ts:74-78
    // ——同一条「排除测试文件」的规则，两处不同尺会导致同一句跳转让一道门红、另一道绿。
    const SRC = join(dirname(fileURLToPath(import.meta.url)), "..");
    function tsFiles(dir: string, out: string[] = []): string[] {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) { tsFiles(p, out); continue; }
        if (!/\.(tsx|ts)$/.test(e.name) || e.name.includes(".test.")) continue;
        out.push(p);
      }
      return out;
    }
    // 「这个字面量是跳详情，不是打列表接口」的判据：字符串后面紧跟一次字符串拼接
    // （`nav("/performance-reports/" + …`），所以 api/*.ts 里的
    // `"/performance-reports/" + enc(runId) + "/delete"` 这类同前缀取数不会混进来
    // （它们不在 nav(...) 里）。取整条调用用括号配对走完，不用正则截断——
    // `?from=` 在拼接的尾巴上，只匹配前缀的写法会永远读不到它（假绿）。
    const MARK = 'nav("/performance-reports/" +';
    /** 从 `at`（指向 `nav(`）起走到配对的 `)`，返回整条调用原文（跳过字符串里的括号）。 */
    function callAt(text: string, at: number): string | null {
      let depth = 0;
      let quote: string | null = null;
      for (let j = at + 3; j < text.length; j += 1) {
        const c = text[j];
        if (quote) { if (c === quote) quote = null; continue; }
        if (c === '"' || c === "'" || c === "`") quote = c;
        else if (c === "(") depth += 1;
        else if (c === ")") { depth -= 1; if (depth === 0) return text.slice(at, j + 1); }
      }
      return null;
    }
    const allowed = new Set<string>(PERF_REPORT_ORIGINS.map((r) => r.replace(/^\//, "")));
    const found: string[] = [];
    for (const file of tsFiles(SRC).sort()) {
      const text = readFileSync(file, "utf8");
      for (let at = text.indexOf(MARK); at >= 0; at = text.indexOf(MARK, at + MARK.length)) {
        const rel = file.slice(SRC.length + 1).replace(/\\/g, "/");
        const stmt = (callAt(text, at) ?? "").replace(/\s+/g, " ");
        found.push(rel);
        const from = /\?from=([\w/-]+)/.exec(stmt)?.[1];
        expect(from, `${rel} 有一个入口没声明来源，返回只能猜：${stmt}`).not.toBeNull();
        expect(allowed.has(from!), `${rel} 声明的来源不在详情页名单里：${from}`)
          .toBe(true);
      }
    }
    // 阳性对照（同 navTargets.contract.test.ts:112 的手法）：入口一旦被整片搬走，
    // 上面那个循环会「全绿」而名单其实已无人 honour。
    //
    // 3 = 报告列表 1（`openDetail`，performanceReports.tsx:234）+ 用例列表 2
    // （performanceCases.tsx:404 执行完直接进报告、:572 点「最近结果」标签进报告）。
    //
    // **这个数字在 F-7 之前是 5**，不是有人删了入口：F-7 把报告列表那三处各自手抄的
    // `nav("/performance-reports/" + …)` 收成一个 `openDetail()`（:234 定义，
    // :267 名称列 onNameClick、:276 行菜单主项、:281 无删除权限时的裸「详情」钮三处调用）。
    // 用户能点的门还是三扇，源码里的 nav 字面量从三条变成一条 —— 所以这条门数的从来是
    // **字面量条数**，不是「用户有几条路进详情页」，F-7 之前那个 5 只是恰好和入口数相等。
    // 由此带来的盲区写清楚，别把它当成入口清单：报告列表内部再合并/再拆调用点，这条门
    // 不跟着动；它只管「任何一条跳向详情的 nav 必须自己声明来源」。
    // 少一条仍然是有人改跳法时把 ?from= 一起删了（那种删法也会被上面
    // `expect(from).not.toBeNull()` 当场点名，两条断言各咬一头）。
    expect(found.length, "全站跳向性能报告详情的 nav 字面量条数（每条都必须带 ?from=）").toBeGreaterThanOrEqual(3);
    expect(found.sort(), "入口应当落在性能那两个文件里").toEqual(
      expect.arrayContaining(["pages/performanceReports.tsx", "pages/performanceCases.tsx"]));
  });
});

// ── D594：报告详情「再次执行」（终态报告一键重跑同一用例，跳新报告详情）──────────
describe("D594 报告详情再次执行", () => {
  it("终态报告给「再次执行」：点了走 POST run（同一用例），跳新报告详情", async () => {
    const { runCalls } = mockReport();
    const seen: string[] = [];
    render(
      <MemoryRouter initialEntries={["/performance/reports/r1"]}>
        <Routes>
          <Route path="/performance/reports/:runId" element={<PerformanceReportPage />} />
          <Route path="/performance-reports/:runId" element={<Landed at="/performance-reports" seen={seen} />} />
        </Routes>
      </MemoryRouter>,
    );
    const btn = await screen.findByTestId("perf-report-rerun");
    fireEvent.click(btn);
    await waitFor(() => expect(runCalls.length).toBe(1), { timeout: 5000 });
    // 受理的是**这份报告所属的用例**（c1），不是别的 id。
    expect(runCalls[0]).toContain("/performance-cases/c1/run");
    // 受理后跳新报告详情（r2），且声明来源 ?from=performance-reports（L-4 对账门）。
    await waitFor(() => expect(seen).toContain("/performance-reports"), { timeout: 5000 });
  });

  it("运行中不给「再次执行」（本页正在轮询，同用例再受理没有意义）", async () => {
    mockPolling(["running"]);
    renderPage();
    await screen.findByTestId("perf-report-running");
    expect(screen.queryByTestId("perf-report-rerun")).toBeNull();
    // 运行中给的是「停止」。
    expect(screen.getByTestId("perf-report-stop")).toBeTruthy();
  });

  it("无 run 位（READONLY）：不渲染「再次执行」（口径纪律：不置灰）", async () => {
    useAuth.setState({ project: { ...PROJECT, my_perms: ["*:read", "-system:*"] } });
    mockReport();
    renderPage();
    await screen.findByTestId("perf-report-summary");
    expect(screen.queryByTestId("perf-report-rerun")).toBeNull();
  });
});

// ── D591：报告详情「导出」（单份报告的可交付成品文件，自包含 HTML）──────────────────
describe("D591 报告详情导出", () => {
  it("终态报告给「导出」：点了走 GET export，downloadBlob 落地为 .html", async () => {
    const { exportCalls } = mockReport();
    renderPage();
    const btn = await screen.findByTestId("perf-report-export");
    fireEvent.click(btn);
    // 端点被调到（GET /performance-reports/r1/export）
    await waitFor(() => expect(exportCalls.length).toBe(1), { timeout: 5000 });
    expect(exportCalls[0]).toContain("/performance-reports/r1/export");
    // downloadBlob 触达：createObjectURL 被调到，Blob 类型是后端给的 media_type
    await waitFor(() => expect(URL.createObjectURL).toHaveBeenCalled(), { timeout: 5000 });
    const blobArg = (URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0] as Blob;
    expect(blobArg.type).toBe("text/html; charset=utf-8");
  });

  it("加载失败/不存在：不渲染「导出」（没有报告可导）", async () => {
    mockReport({}, 404);
    renderPage();
    await screen.findByTestId("perf-report-notfound");
    expect(screen.queryByTestId("perf-report-export")).toBeNull();
  });
});

// ── D1591：报告详情「对比」（对位 MS PerformanceReportView 的「对比」钮）──────────
describe("D1591 报告详情对比", () => {
  it("终态报告给「对比」：点开同用例选择器，选另一份后开并排对比", async () => {
    mockReport();
    renderPage();
    const btn = await screen.findByTestId("perf-report-compare");
    fireEvent.click(btn);
    const picker = await screen.findByTestId("perf-same-report-table");
    // 当前报告 r1 不在可选清单里，同用例的 r2 在。
    expect(within(picker).queryByTestId("perf-same-report-pick-r1")).toBeNull();
    fireEvent.click(within(picker).getByTestId("perf-same-report-pick-r2"));
    await screen.findByTestId("perf-compare-table");
    expect(screen.getByTestId("perf-compare-same-case-note").textContent).toContain("同一用例");
  });

  it("运行中的报告不给「对比」（没有可比的终态数据）", async () => {
    mockPolling(["running"]);
    renderPage();
    await screen.findByTestId("perf-report-running");
    expect(screen.queryByTestId("perf-report-compare")).toBeNull();
  });
});
