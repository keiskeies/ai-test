// 性能首页（4.5）消费链 DOM 腿：钉「后端分段被前端派发 + 三种『没取到』都画说明不画 0」。
// 形状照 track.test.tsx（fetch 桩 + useAuth.setState + testid 断言），不钉 antd 像素。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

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
    // D618 两段：夹具给「有数据」的形状，让新腿默认走正常分支；空/降级由用例各自覆盖。
    recent_cases: { state: okState,
      items: [{ id: "c-1", name: "登录接口压测", updated_at: "2026-12-18T10:00:00+00:00" },
              { id: "c-2", name: "下单链路", updated_at: null }],
      note: "按更新时间倒序取最近 5 条" },
    recent_runs: { state: okState,
      items: [{ id: "r-1", case_name: "登录接口压测", status: "passed",
                created_at: "2026-12-18T09:30:00+00:00" }],
      note: "按生成时刻倒序取最近 5 条" },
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

/**
 * 带路由落点的渲染（adbCaseDetail.test.tsx:136-145 同款）：MemoryRouter 不写
 * window.location，所以「点了真能到 X」这类断言必须有一个落点组件把 useLocation()
 * 回显到 testid 上。第一版我断言 window.location.pathname —— 它恒为 '/'，那条
 * 断言是**恒假**的（差点被我当成「跳转坏了」去改实现）。
 */
function renderWithRoutes(initial = "/") {
  render(
    <MemoryRouter initialEntries={[initial]}>
      <Routes>
        <Route path="/performance-cases" element={<Landed testId="landed-cases" />} />
        <Route path="/performance-reports/:runId" element={<Landed testId="landed-run" />} />
        <Route path="*" element={<PerformanceHomePage />} />
      </Routes>
    </MemoryRouter>,
  );
}

function Landed({ testId }: { testId: string }): React.ReactElement {
  const loc = useLocation();
  return <div data-testid={testId} data-loc={loc.pathname + loc.search} />;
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

  // ── D618：最近用例 / 最近报告两条直达 ────────────────────────────────
  it("最近报告：点了真能到详情页（/performance-reports/:runId，不是跳列表）", async () => {
    stubFetch();
    renderWithRoutes();
    await waitFor(() => expect(screen.getByTestId("perf-home-rr-link-r-1")).toBeTruthy());
    expect(screen.getByTestId("perf-home-rr-link-r-1").textContent).toContain("登录接口压测");
    expect(screen.getByTestId("perf-home-rr-status-r-1").textContent).toContain("passed");
    fireEvent.click(screen.getByTestId("perf-home-rr-link-r-1"));
    // 这条断言钉的是「点了真能到详情」，不是「有个 Link」——后者恒绿。
    // 落点组件把实际 pathname 回显在 data-loc 上（见 renderWithRoutes 注释）。
    await waitFor(() => expect(screen.getByTestId("landed-run").getAttribute("data-loc"))
      .toBe("/performance-reports/r-1?from=performance-home"));
  });

  it("最近用例：updated_at 为 null 画『—』，不画『未知』也不崩", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-home-rc-c-2")).toBeTruthy());
    expect(screen.getByTestId("perf-home-rc-c-2").textContent).toContain("下单链路");
    expect(screen.getByTestId("perf-home-rc-c-2").textContent).toContain("—");
    expect(screen.getByTestId("perf-home-rc-c-2").textContent).not.toContain("未知");
  });

  it("最近报告为空：画一句『还没有压测报告』，不画空列表", async () => {
    const home = okHome();
    home.recent_runs.items = [];
    stubFetch({ home });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-home-recent-runs-empty")).toBeTruthy());
    expect(screen.queryByTestId("perf-home-recent-runs-list")).toBeNull();
  });

  it("最近用例缺权限位：段内点名，最近报告照常（两段权限位不同）", async () => {
    const home = okHome();
    home.recent_cases.state = { ok: false, reason: "no_perm", detail: "缺 performance:case:read" };
    stubFetch({ home });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-home-recent-cases-degrade")).toBeTruthy());
    expect(screen.getByTestId("perf-home-recent-cases-degrade").textContent)
      .toContain("performance:case:read");
    // 别段照常：报告那段吃的是进门位，不该被用例段的缺位拖累。
    expect(screen.getByTestId("perf-home-rr-link-r-1")).toBeTruthy();
  });

  // ── D1091：收成 MS 四卡 2×2，最近用例/最近报告/性能定时并进对应卡内 ──────────
  it("四张卡就位：测试/报告/测试日历/运行中，最近两段与定时段不再各自占一张卡", async () => {
    stubFetch();
    const { container } = render(<MemoryRouter><PerformanceHomePage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("perf-home-cases-total")).toBeTruthy());
    const cards = container.querySelectorAll(".ant-card");
    expect(cards.length).toBe(4);
    for (const id of ["perf-home-cases", "perf-home-reports", "perf-home-test-calendar", "perf-home-running-card"]) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
    // 两个「最近」锚点与定时段现在是卡内明细 div（testid 仍在，e2e 的 visible 断言照旧命中）。
    expect(screen.getByTestId("perf-home-recent-cases").closest(".ant-card"))
      .toBe(screen.getByTestId("perf-home-cases"));
    expect(screen.getByTestId("perf-home-recent-runs").closest(".ant-card"))
      .toBe(screen.getByTestId("perf-home-reports"));
    expect(screen.getByTestId("perf-home-schedules").closest(".ant-card"))
      .toBe(screen.getByTestId("perf-home-running-card"));
  });

  it("最近用例状态列：normal 画『正常』Tag（生命周期，不是执行结果）", async () => {
    const home = okHome();
    home.recent_cases.items = [{ id: "c-3", name: "带状态", updated_at: null, status: "normal", source: "jmx" }];
    stubFetch({ home });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-home-rc-status-c-3")).toBeTruthy());
    expect(screen.getByTestId("perf-home-rc-status-c-3").textContent).toBe("正常");
    expect(screen.getByTestId("perf-home-rc-source-c-3").textContent).toBe("JMX 导入");
    expect(screen.getByTestId("perf-home-rc-c-3").textContent).toContain("—");
  });

  it("最近用例为空：走空态句，外层锚点仍在、不画空列表", async () => {
    const home = okHome();
    home.recent_cases.items = [];
    stubFetch({ home });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("perf-home-recent-cases-empty")).toBeTruthy());
    expect(screen.getByTestId("perf-home-recent-cases")).toBeTruthy();
    expect(screen.queryByTestId("perf-home-recent-cases-list")).toBeNull();
    expect(screen.getByTestId("perf-home-recent-cases-empty").closest(".ant-card"))
      .toBe(screen.getByTestId("perf-home-cases"));
  });

  it("定时明细并入运行卡：宽档渲染任务行（名称/cron/开关/下次/更新），窄档只收列不丢 testid", async () => {
    const home = okHome();
    home.schedules.items = [{ id: "s-1", name: "登录接口压测 定时", subject_id: "c-1", cron: "0 3 * * *",
      enabled: true, updated_at: "2026-12-18T10:00:00+00:00", next_run_at: "2026-12-19T03:00:00+00:00" }];
    stubFetch({ home });
    const { unmount } = render(<MemoryRouter><PerformanceHomePage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("perf-home-sched-row-s-1")).toBeTruthy());
    expect(screen.getByTestId("perf-home-sched-cron-s-1").textContent).toBe("0 3 * * *");
    expect(screen.getByTestId("perf-home-sched-toggle-s-1")).toBeTruthy();
    expect(screen.getByTestId("perf-home-sched-next-s-1").textContent).toContain("2026-12-19");
    expect(screen.getByTestId("perf-home-sched-upd-s-1").textContent).toContain("2026-12-18");
    unmount();

    // 窄档（matchMedia ≤1439 命中）：更新时间挪到名称下的小字行，testid 与行仍在。
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: true, media: q, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    try {
      render(<MemoryRouter><PerformanceHomePage /></MemoryRouter>);
      await waitFor(() => expect(screen.getByTestId("perf-home-sched-row-s-1")).toBeTruthy());
      expect(screen.getByTestId("perf-home-sched-upd-s-1").textContent).toContain("2026-12-18");
      expect(screen.getByTestId("perf-home-sched-toggle-s-1")).toBeTruthy();
      expect(screen.getByTestId("perf-home-rr-trigger-r-1").textContent).toBe("—");
    } finally {
      window.matchMedia = real;
    }
  });

  // ── D1093：最近用例 / 定时表的 D1092 新字段消费链（宽档成列、窄档折到名称下，testid 两档都在）──
  it("最近用例与定时明细：创建时间/创建人、测试名称/创建人取自 D1092 字段，空值画『—』不画『未知』", async () => {
    const home = okHome();
    home.recent_cases.items = [
      { id: "c-1", name: "登录接口压测", updated_at: "2026-12-18T10:00:00+00:00",
        created_at: "2026-12-01T02:00:00+00:00", created_by_name: "李四", status: "normal", source: "jmx" },
      { id: "c-2", name: "下单链路", updated_at: null },
    ];
    home.schedules.items = [
      { id: "s-1", name: "登录接口压测 定时", subject_id: "c-1", subject_name: "登录接口压测",
        cron: "0 3 * * *", enabled: true, updated_at: "2026-12-18T10:00:00+00:00",
        next_run_at: "2026-12-19T03:00:00+00:00", created_by_name: "张三" },
      // 老数据没有 subject_name：回退任务名，不画「—」。
      { id: "s-2", name: "老定时任务", subject_id: "c-2", cron: "0 4 * * *", enabled: false,
        updated_at: null, next_run_at: null },
    ];
    stubFetch({ home });
    const { unmount } = render(<MemoryRouter><PerformanceHomePage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("perf-home-rc-created-c-1")).toBeTruthy());
    // 02:00 UTC → 展示时区 Asia/Shanghai 的 10:00（与 fmtTime 同尺，不是截断原文）。
    expect(screen.getByTestId("perf-home-rc-created-c-1").textContent).toBe("2026-12-01 10:00");
    expect(screen.getByTestId("perf-home-rc-by-c-1").textContent).toBe("李四");
    expect(screen.getByTestId("perf-home-rc-created-c-2").textContent).toBe("—");
    expect(screen.getByTestId("perf-home-rc-by-c-2").textContent).toBe("—");
    expect(screen.getByTestId("perf-home-rc-c-2").textContent).not.toContain("未知");
    expect(screen.getByTestId("perf-home-sched-link-s-1").textContent).toBe("登录接口压测");
    expect(screen.getByTestId("perf-home-sched-row-s-1").textContent).toContain("登录接口压测 定时");
    expect(screen.getByTestId("perf-home-sched-by-s-1").textContent).toBe("张三");
    expect(screen.getByTestId("perf-home-sched-by-s-2").textContent).toBe("—");
    expect(screen.getByTestId("perf-home-sched-link-s-2").textContent).toBe("老定时任务");
    unmount();

    // 窄档：两段都折到名称下的小字行，testid 不消失、值不变。
    const real = window.matchMedia;
    window.matchMedia = ((q: string) => ({ matches: true, media: q, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false })) as unknown as typeof window.matchMedia;
    try {
      render(<MemoryRouter><PerformanceHomePage /></MemoryRouter>);
      await waitFor(() => expect(screen.getByTestId("perf-home-rc-created-c-1")).toBeTruthy());
      expect(screen.getByTestId("perf-home-rc-created-c-1").textContent).toBe("2026-12-01 10:00");
      expect(screen.getByTestId("perf-home-rc-by-c-1").textContent).toBe("李四");
      expect(screen.getByTestId("perf-home-rc-created-c-2").textContent).toBe("—");
      expect(screen.getByTestId("perf-home-rc-by-c-2").textContent).toBe("—");
      expect(screen.getByTestId("perf-home-rc-status-c-1").textContent).toBe("正常");
      expect(screen.getByTestId("perf-home-sched-by-s-1").textContent).toBe("张三");
      expect(screen.getByTestId("perf-home-sched-by-s-2").textContent).toBe("—");
      expect(screen.getByTestId("perf-home-sched-upd-s-1").textContent).toContain("2026-12-18");
      expect(screen.getByTestId("perf-home-sched-link-s-1").textContent).toBe("登录接口压测");
      expect(screen.getByTestId("perf-home-sched-next-s-1").textContent).toContain("2026-12-19");
    } finally {
      window.matchMedia = real;
    }
  });
});

