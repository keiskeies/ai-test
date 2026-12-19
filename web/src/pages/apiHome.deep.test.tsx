// 0140 接口首页深度仪表盘（deep 段）消费链 DOM 腿：
// 用例/场景周执行次数与率（分母 0 画「—」）、场景定时统计、状态/协议分布与
// 「只走已支持参数」的下钻、缺权段级降级、老响应缺 deep 不崩整页。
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

import ApiHomePage from "./apiHome";
import type { ApiHomeOut, HomeDeepOut } from "../api/apiHome";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function deepFixture(over: Partial<HomeDeepOut> = {}): HomeDeepOut {
  return {
    case_stats: {
      state: { ok: true }, total: 10, executed: 8, executed_rate: 0.8,
      passed: 6, pass_rate: 0.6, runs_week: 23, week_days: 7,
      note: "用例口径原文：近 7 天按 status 计执行次数",
    },
    scenario_stats: {
      state: { ok: true }, total: 4, executed: 4, executed_rate: 1,
      passed: 3, pass_rate: 0.75, runs_week: 9, week_days: 7,
      note: "场景口径原文：最新终态",
    },
    scenario_schedule: {
      state: { ok: true }, total: 3, enabled: 2, disabled: 1,
      runs_week: 5, terminal: 4, passed: 3, pass_rate: 0.75, week_days: 7,
      note: "定时统计口径原文：仅 trigger=schedule",
    },
    definition_statuses: [{ status: "complete", count: 7 }, { status: "draft", count: 2 }],
    definition_protocols: [
      { protocol: "HTTP", definitions: 6, completed: 5, covered: 4, coverage_rate: 2 / 3 },
      { protocol: "DUBBO", definitions: 3, completed: 2, covered: null, coverage_rate: null },
    ],
    status_note: "状态口径原文",
    protocol_note: "协议口径原文",
    ...over,
  };
}

function homeFixture(over: Partial<ApiHomeOut> = {}): ApiHomeOut {
  return {
    state: { ok: true },
    definitions: 42, cases: 128, scenarios: 9,
    definitions_note: "definitions_note_x",
    cases_note: "cases_note_x",
    scenarios_note: "scenarios_note_x",
    completed: 30, completion_rate: 30 / 42, completion_note: "completion_note_x",
    covered_definitions: 20, coverage_rate: 20 / 42, coverage_note: "coverage_note_x",
    recent: { state: { ok: true }, days: 7, total: 0, items: [] },
    fail_rate: { state: { ok: true }, window_days: 7, failed: 0, total: 0, rate: null, note: "fr_x" },
    schedules: { state: { ok: true }, total: 0, enabled: 0, items: [], note: "sch_x" },
    deep: deepFixture(),
    ...over,
  };
}

function stubHome(body: ApiHomeOut, opts: { versions?: unknown[] } = {}) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/project-version-options")) return resp(200, opts.versions ?? []);
    if (url.includes("/api-home")) return resp(200, body);
    return resp(200, {});
  }) as unknown as typeof fetch;
}

function Loc({ name }: { name: string }) {
  const loc = useLocation();
  return <div data-testid={"loc-" + name}>{loc.pathname + loc.search}</div>;
}

function renderPage(): void {
  render(
    <MemoryRouter initialEntries={["/"]}>
      <Routes>
        <Route path="/" element={<ApiHomePage />} />
        <Route path="/api" element={<Loc name="api" />} />
        <Route path="/api-cases" element={<Loc name="api-cases" />} />
        <Route path="/scene" element={<Loc name="scene" />} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("接口测试首页 0140 deep 仪表盘", () => {
  it("用例/场景周执行次数、执行率、通过率与口径原文原样上屏", async () => {
    stubHome(homeFixture());
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-case-strip")).toBeTruthy());
    expect(screen.getByTestId("apihome-case-runs-week").textContent).toContain("23");
    expect(screen.getByTestId("apihome-case-exec-rate").textContent).toContain("80.0");
    expect(screen.getByTestId("apihome-case-pass-rate").textContent).toContain("60.0");
    expect(screen.getByTestId("apihome-case-note").textContent).toContain("近 7 天按 status 计执行次数");
    expect(screen.getByTestId("apihome-scenario-runs-week").textContent).toContain("9");
    expect(screen.getByTestId("apihome-scenario-exec-rate").textContent).toContain("100.0");
    expect(screen.getByTestId("apihome-scenario-pass-rate").textContent).toContain("75.0");
    expect(screen.getByTestId("apihome-scenario-note").textContent).toContain("最新终态");
  });

  it("场景定时任务统计：总数/启用/停用/周执行次数/通过率与口径原文", async () => {
    stubHome(homeFixture());
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-sched-strip")).toBeTruthy());
    expect(screen.getByTestId("apihome-sched-total").textContent).toContain("3");
    expect(screen.getByTestId("apihome-sched-enabled").textContent).toContain("2");
    expect(screen.getByTestId("apihome-sched-disabled").textContent).toContain("1");
    expect(screen.getByTestId("apihome-sched-runs-week").textContent).toContain("5");
    expect(screen.getByTestId("apihome-sched-pass-rate").textContent).toContain("75.0");
    expect(screen.getByTestId("apihome-sched-note").textContent).toContain("仅 trigger=schedule");
  });

  it("分母 0（率 null）画「—」不画 0%；缺权段级降级不拖累兄弟段", async () => {
    const d = deepFixture({
      case_stats: {
        state: { ok: false, reason: "no_perm", detail: "缺 api:case:read" },
        total: null, executed: null, executed_rate: null, passed: null, pass_rate: null,
        runs_week: null, week_days: 7, note: "缺 api:case:read，用例执行统计不可见",
      },
      scenario_schedule: {
        state: { ok: false, reason: "no_perm", detail: "缺 schedule:task:read" },
        total: null, enabled: null, disabled: null, runs_week: null, terminal: null,
        passed: null, pass_rate: null, week_days: 7, note: "缺 schedule:task:read，定时统计不可见",
      },
      scenario_stats: {
        state: { ok: true }, total: 4, executed: 1, executed_rate: 0.25,
        passed: 0, pass_rate: 0, runs_week: 0, week_days: 7, note: "场景口径",
      },
    });
    stubHome(homeFixture({ deep: d }));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-case-degrade")).toBeTruthy());
    expect(screen.getByTestId("apihome-case-degrade").textContent).toContain("api:case:read");
    expect(screen.getByTestId("apihome-sched-degrade").textContent).toContain("schedule:task:read");
    // 兄弟段照画
    expect(screen.getByTestId("apihome-scenario-runs-week").textContent).toContain("0");
    expect(screen.getByTestId("apihome-scenario-pass-rate").textContent).toContain("0.0");

    // 率 null 单独走「—」：另一份夹具，scene 统计分母为 0
    cleanup();
    stubHome(homeFixture({ deep: deepFixture({
      scenario_stats: {
        state: { ok: true }, total: 0, executed: 0, executed_rate: null,
        passed: 0, pass_rate: null, runs_week: 0, week_days: 7, note: "场景口径空集",
      },
      scenario_schedule: {
        state: { ok: true }, total: 0, enabled: 0, disabled: 0, runs_week: 0,
        terminal: 0, passed: 0, pass_rate: null, week_days: 7, note: "无定时运行",
      },
    }) }));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-scenario-exec-rate")).toBeTruthy());
    const exec = screen.getByTestId("apihome-scenario-exec-rate").textContent ?? "";
    expect(exec).toContain("—");
    expect(exec).not.toContain("0.0");
    const pass = screen.getByTestId("apihome-scenario-pass-rate").textContent ?? "";
    expect(pass).toContain("—");
    expect(pass).not.toContain("0.0");
    expect(screen.getByTestId("apihome-sched-pass-rate").textContent).toContain("—");
  });

  it("老响应缺 deep：只这张卡说没取到，不崩整页且其余段照画", async () => {
    const { deep: _drop, ...rest } = homeFixture();
    stubHome(rest as ApiHomeOut);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-deep-missing")).toBeTruthy());
    expect(screen.getByTestId("apihome-deep-missing-text").textContent).toContain("没有取到");
    expect(screen.getByTestId("apihome-def-count")).toBeTruthy();
    expect(screen.getByTestId("apihome-dashboard")).toBeTruthy();
    expect(screen.queryByTestId("apihome-deep-stats")).toBeNull();
  });

  it("状态/协议分布：complete 走 /api?drill=api_def，draft 不给按钮；协议走 /api?protocol=…；率 null 画「—」", async () => {
    stubHome(homeFixture());
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-status-drill-complete")).toBeTruthy());
    expect(screen.getByTestId("apihome-status-complete").textContent).toContain("complete：7");
    // draft 无目标页 URL 参数 → 纯展示，不画点了白点的入口
    expect(screen.queryByTestId("apihome-status-drill-draft")).toBeNull();
    expect(screen.getByTestId("apihome-status-draft").textContent).toContain("draft：2");
    expect(screen.getByTestId("apihome-deep-status-note").textContent).toContain("状态口径原文");
    expect(screen.getByTestId("apihome-deep-protocol-note").textContent).toContain("协议口径原文");

    expect(screen.getByTestId("apihome-proto-HTTP").textContent).toContain("66.7");
    const dubbo = screen.getByTestId("apihome-proto-DUBBO").textContent ?? "";
    expect(dubbo).toContain("有用例 —");
    expect(dubbo).toContain("协议覆盖率 —");
    expect(dubbo).not.toContain("0.0");

    fireEvent.click(screen.getByTestId("apihome-status-drill-complete"));
    await waitFor(() => expect(screen.getByTestId("loc-api").textContent).toBe("/api?drill=api_def"));

    cleanup();
    useAuth.setState({
      user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
      project: PROJECT, ready: true,
    });
    stubHome(homeFixture());
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-proto-drill-HTTP")).toBeTruthy());
    fireEvent.click(screen.getByTestId("apihome-proto-drill-HTTP"));
    await waitFor(() => expect(screen.getByTestId("loc-api").textContent).toBe("/api?protocol=HTTP"));
  });

  it("选版本时：计数格不给下钻，状态/协议下钻只带 api.tsx 已支持的 version_id 参数", async () => {
    const versions = [{ id: "v2", name: "v2.0.0", latest: false }];
    stubHome(homeFixture(), { versions });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-version")).toBeTruthy());
    const sel = screen.getByTestId("apihome-version").querySelector(".ant-select-selector") as HTMLElement;
    fireEvent.mouseDown(sel);
    await waitFor(() => {
      if (!document.querySelector(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content")) {
        throw new Error("版本浮层里一个候选都没有");
      }
    });
    const dds = Array.from(document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden)"));
    const dd = dds[dds.length - 1] as HTMLElement;
    fireEvent.click(Array.from(dd.querySelectorAll(".ant-select-item-option-content"))
      .find((n) => n.textContent?.includes("v2.0.0")) as HTMLElement);
    await waitFor(() => expect(screen.getByTestId("apihome-version-note")).toBeTruthy());
    expect(screen.getByTestId("apihome-case-total").getAttribute("data-drilldown")).toBeNull();
    expect(screen.getByTestId("apihome-scenario-total").getAttribute("data-drilldown")).toBeNull();
    fireEvent.click(screen.getByTestId("apihome-status-drill-complete"));
    await waitFor(() => expect(screen.getByTestId("loc-api").textContent)
      .toBe("/api?drill=api_def&version_id=v2"));
  });
});
