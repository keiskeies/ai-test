// 性能首页（4.5）消费链 DOM 腿：钉「后端分段被前端派发 + 三种『没取到』都画说明不画 0」。
// 形状照 track.test.tsx（fetch 桩 + useAuth.setState + testid 断言），不钉 antd 像素。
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
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import PerformanceHomePage from "./performanceHome";
import type { PerfHome } from "../api/perfHome";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const calls: { url: string; method: string }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

/** 与页面同尺的 UTC 日标签（YYYY-MM-DD）。 */
function utcDay(daysAgo: number): string {
  return new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
}

function okHome(): PerfHome {
  const okState = { ok: true, reason: null, detail: null };
  return {
    cases: { state: okState, total: 7, recycled: 2, jmx: 1,
      note: "总数谓词同用例列表：项目内 normal + 可见性；不含回收站" },
    reports: { state: okState, total: 25, by_status: { passed: 20, failed: 4, error: 1 },
      this_week: 6,
      calendar: [{ day: utcDay(0), count: 3 }, { day: utcDay(2), count: 1 },
                 { day: "2000-01-01", count: 99 }],
      note: "计数谓词同报告列表；日历按 UTC 日切，近 28 天" },
    running: { state: okState, running: null,
      note: "无运行中数据源：perf_run 落库即终态，这里不画 0（0 也是编的）" },
    schedules: { state: okState, total: 3, enabled: 2,
      note: "表名 SQL 读 schedule_task（契约 1）" },
  };
}

function stubFetch(opts: { status?: number; home?: unknown } = {}) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: (init?.method ?? "GET").toUpperCase() });
    if (url.includes("/performance-home")) return resp(opts.status ?? 200, opts.home ?? okHome());
    return resp(200, {});
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage(): void {
  render(<MemoryRouter><PerformanceHomePage /></MemoryRouter>);
}

describe("性能首页消费链", () => {
  it("按当前项目取数（URL 带 /performance-home + project_id=p1）", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-home-cases-total")).toBeTruthy());
    expect(calls.some((c) => c.url.includes("/performance-home") && c.url.includes("project_id=p1"))).toBe(true);
  });

  it("正常数据：四段计数与 by_status 标签如实回显", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-home-cases-total")).toBeTruthy());
    expect(screen.getByTestId("perf-home-cases-total").textContent).toContain("7");
    expect(screen.getByTestId("perf-home-cases-recycled").textContent).toContain("2");
    expect(screen.getByTestId("perf-home-cases-jmx").textContent).toContain("1");
    expect(screen.getByTestId("perf-home-reports-total").textContent).toContain("25");
    expect(screen.getByTestId("perf-home-reports-week").textContent).toContain("6");
    expect(screen.getByTestId("perf-home-status-passed").textContent).toContain("20");
    expect(screen.getByTestId("perf-home-sched-total").textContent).toContain("3");
    expect(screen.getByTestId("perf-home-sched-enabled").textContent).toContain("2");
    expect(screen.getByTestId("perf-home-cases-note").textContent).toContain("谓词同用例列表");
  });

  it("运行中：running=null 画 note 说明，不画『运行中：0』", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-home-running-note")).toBeTruthy());
    expect(screen.getByTestId("perf-home-running-note").textContent).toContain("不画 0");
    expect(screen.queryByTestId("perf-home-running-count")).toBeNull();
  });

  it("缺内容权限位：段内画后端点名（缺 schedule:task:read），别段照常", async () => {
    const home = okHome();
    home.schedules.state = { ok: false, reason: "no_perm", detail: "缺 schedule:task:read" };
    home.schedules.total = 0; home.schedules.enabled = 0;
    stubFetch({ home });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-home-schedules-degrade")).toBeTruthy());
    expect(screen.getByTestId("perf-home-schedules-degrade").textContent).toContain("schedule:task:read");
    // 降级段不露计数条（0 不冒充真数），别段正常仍画
    expect(screen.queryByTestId("perf-home-sched-total")).toBeNull();
    expect(screen.getByTestId("perf-home-cases-total").textContent).toContain("7");
  });

  it("请求失败（500）：四段全画「未加载」，一个数都不画", async () => {
    stubFetch({ status: 500, home: { code: "server_error", message: "boom" } });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-home-cases-degrade")).toBeTruthy());
    for (const id of ["perf-home-cases-degrade", "perf-home-reports-degrade",
                      "perf-home-running-degrade", "perf-home-schedules-degrade"]) {
      expect(screen.getByTestId(id).textContent).toContain("未加载（本次请求失败）——以上不代表 0");
    }
    expect(screen.queryByTestId("perf-home-cases-total")).toBeNull();
    expect(screen.queryByTestId("perf-home-reports-total")).toBeNull();
  });

  it("没有 performance:report:read 进门位：不打请求，画无权限说明卡", async () => {
    useAuth.setState({
      user: { id: "u2", account: "b", name: "李四", email: null, is_system_admin: false, status: "active" },
      project: { ...PROJECT, my_role: "PROJECT_MEMBER", my_perms: ["defect:defect:read"] }, ready: true,
    });
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-home-no-gate")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("perf-home-no-gate-body")).toBeTruthy());
    expect(calls.filter((c) => c.url.includes("/performance-home")).length).toBe(0);
  });

  it("日历：窗口内日子有数画数、窗口内空日不画假 0、窗口外旧日不入格", async () => {
    stubFetch();
    renderPage();
    const today = utcDay(0);
    await waitFor(() => expect(screen.getByTestId("perf-home-cday-count-" + today)).toBeTruthy());
    expect(screen.getByTestId("perf-home-cday-count-" + today).textContent).toContain("3");
    // 窗口内的空日（20 天前，fixture 里没有）：格子在、计数不画（空格 = 无执行的日）
    const emptyDay = utcDay(20);
    expect(screen.getByTestId("perf-home-cday-" + emptyDay)).toBeTruthy();
    expect(screen.queryByTestId("perf-home-cday-count-" + emptyDay)).toBeNull();
    // 窗口外的旧日即使后端误带也不入格
    expect(screen.queryByTestId("perf-home-cday-2000-01-01")).toBeNull();
  });

  it("日历空窗：近 28 天无执行 → 如实一句『这是测量结果，不是缺数据』", async () => {
    const home = okHome();
    home.reports.calendar = [];
    stubFetch({ home });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-home-calendar-empty")).toBeTruthy());
    expect(screen.getByTestId("perf-home-calendar-empty").textContent).toContain("不是缺数据");
  });

  it("by_status 为 0 份报告：不渲染状态标签，但总数 0 照画（0 是真测出来的）", async () => {
    const home = okHome();
    home.reports.total = 0; home.reports.by_status = {}; home.reports.this_week = 0;
    stubFetch({ home });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-home-reports-total")).toBeTruthy());
    expect(screen.getByTestId("perf-home-reports-total").textContent).toContain("0");
    expect(screen.queryByTestId("perf-home-status-passed")).toBeNull();
  });
});
