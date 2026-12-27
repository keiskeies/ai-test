// D702：报表统计 → 项目报表（两张卡 + 抽屉复用 /analysis 的测试用例统计/测试用例趋势工作台）。
// 钉的是前端派发到后端的那一段：进入页面只取 init、卡点开才发统计请求、权限缺位一个请求都不发、
// 保存/更新走 /analysis/statistics-history、init 失败不挡已有报表查看。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const h = vi.hoisted(() => {
  const setOption = vi.fn();
  const resize = vi.fn();
  const dispose = vi.fn();
  const getDataURL = vi.fn(() => "data:image/png;base64,AAAA");
  const chart = { setOption, resize, dispose, getDataURL };
  return { setOption, resize, dispose, getDataURL, chart, init: vi.fn(() => chart), use: vi.fn() };
});
vi.mock("echarts/core", () => ({ use: h.use, init: h.init }));
vi.mock("echarts/charts", () => ({
  LineChart: { __stub: "LineChart" }, BarChart: { __stub: "BarChart" }, PieChart: { __stub: "PieChart" },
}));
vi.mock("echarts/components", () => ({
  GridComponent: { __stub: "Grid" }, TooltipComponent: { __stub: "Tooltip" }, LegendComponent: { __stub: "Legend" },
}));
vi.mock("echarts/renderers", () => ({ CanvasRenderer: { __stub: "CanvasRenderer" } }));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import ReportProjectPage from "./reportProject";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

const INIT = {
  casetype: [
    { id: "testCase", label: "功能用例" }, { id: "apiCase", label: "接口用例" },
    { id: "scenarioCase", label: "场景用例" }, { id: "loadCase", label: "性能用例" },
  ],
  caselevel: [{ id: "P0", label: "P0" }, { id: "P1", label: "P1" }],
  casestatus: [{ id: "prepare", label: "prepare" }, { id: "completed", label: "completed" }],
  creator: [{ id: "u-alice", label: "Alice" }, { id: "u-bob", label: "Bob" }],
  maintainer: [{ id: "u-alice", label: "Alice" }, { id: "u-bob", label: "Bob" }],
  notes: [],
};

const CASE_COUNT_OUT = {
  project_id: "p1", xaxis: "creator", yaxis: ["testCase", "apiCase", "loadCase"],
  categories: ["Alice", "未指派"],
  groups: [
    { key: "Alice", label: "Alice", counts: { testCase: 2, apiCase: 1, loadCase: 0 }, total: 3 },
    { key: "未指派", label: "未指派", counts: { testCase: 0, apiCase: null, loadCase: 0 }, total: 0 },
  ],
  series: [
    { type: "testCase", label: "功能用例", values: [2, 0] },
    { type: "apiCase", label: "接口用例", values: [1, null] },
    { type: "loadCase", label: "性能用例", values: [0, 0] },
  ],
  excluded: [], unavailable: [], computed_types: ["testCase", "apiCase", "loadCase"],
  total_partial: false, scanned: 3, window: {}, note: "",
  caliber: ["四类用例与 MS TestCaseCountService 同口径"],
};

const CASE_ANALYSIS_OUT = {
  project_id: "p1", projects: ["p1"],
  dates: ["2026-12-10", "2026-12-11"],
  rows: [
    { date: "2026-12-10", create_count: 2, update_count: 1, children: [
      { user_id: "u-alice", name: "Alice", create_count: 1, update_count: 1 },
      { user_id: "u-bob", name: "Bob", create_count: 1, update_count: 0 },
    ] },
  ],
  series: [
    { key: "u-alice:create", name: "Alice-新增用例", kind: "create", user_id: "u-alice", values: [1, 0] },
    { key: "u-bob:create", name: "Bob-新增用例", kind: "create", user_id: "u-bob", values: [1, 0] },
    { key: "u-alice:update", name: "Alice-修改用例", kind: "update", user_id: "u-alice", values: [1, 0] },
  ],
  total_create: 2, total_update: 1, window: {}, note: "",
  caliber: ["数据源为功能用例"],
};

const HIST_DETAIL = {
  id: "h1", project_id: "p1", name: "月度用例统计", report_type: "TEST_CASE_COUNT",
  created_by: "u1", created_at: "2026-12-01T10:00:00+08:00",
  updated_at: "2026-12-02T10:00:00+08:00", is_mine: true,
  select_option: {},
  data_option: { kind: "case-count", result: CASE_COUNT_OUT },
  recomputed: false, note: "",
};

function findCall(method: string, fragment: string) {
  return [...calls].reverse().find((c) => c.method === method && c.url.includes(fragment));
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  vi.clearAllMocks();
  h.init.mockReturnValue(h.chart);
  h.getDataURL.mockReturnValue("data:image/png;base64,AAAA");
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url, method, body });
    if (url.includes("/projects?") && method === "GET") {
      return resp(200, { items: [{ id: "p1", name: "履约" }] });
    }
    if (url.includes("/functional-modules/tree")) return resp(200, { tree: [], recycled: [] });
    if (url.includes("/analysis/project-statistics/init")) return resp(200, INIT);
    if (url.includes("/analysis/project-statistics/case-count")) return resp(200, CASE_COUNT_OUT);
    if (url.includes("/analysis/project-statistics/case-analysis")) return resp(200, CASE_ANALYSIS_OUT);
    if (url.includes("/analysis/statistics-history")) {
      if (method === "POST") {
        const b = body as Record<string, unknown>;
        return resp(201, {
          ...HIST_DETAIL, id: "h-new", name: (b.name as string) || "用例统计报表",
          report_type: b.report_type, select_option: b.select_option, data_option: b.data_option,
          recomputed: false, note: "",
        });
      }
      return resp(200, { items: [] });
    }
    return resp(200, {});
  });
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function renderPage(): void {
  render(<MemoryRouter><ReportProjectPage /></MemoryRouter>);
}

describe("D702 报表统计 · 项目报表", () => {
  it("渲染两张卡与报表类型下拉（测试跟踪）；进入只取 init，不预先发统计请求", async () => {
    renderPage();
    expect(screen.getByTestId("page-report-project")).toBeTruthy();
    expect(screen.getByTestId("report-project-card-count").textContent).toContain("测试用例统计");
    expect(screen.getByTestId("report-project-card-trend").textContent).toContain("测试用例趋势");
    expect(screen.getByTestId("report-project-card-count").textContent).toContain("测试用例统计情况");
    expect(screen.getByTestId("report-project-card-trend").textContent).toContain("测试用例活动情况");
    expect(screen.getByTestId("report-project-type").textContent).toContain("测试跟踪");
    await waitFor(() => expect(findCall("GET", "/analysis/project-statistics/init")).toBeTruthy());
    expect(findCall("GET", "/analysis/project-statistics/init")!.url).toContain("project_id=p1");
    // 未点卡：还不发统计查询
    expect(findCall("POST", "/analysis/project-statistics/case-count")).toBeFalsy();
    expect(findCall("POST", "/analysis/project-statistics/case-analysis")).toBeFalsy();
  });

  it("点「测试用例统计」卡：抽屉里挂用例统计工作台并自动查询", async () => {
    renderPage();
    await waitFor(() => expect(findCall("GET", "/analysis/project-statistics/init")).toBeTruthy());
    fireEvent.click(screen.getByTestId("report-project-card-count"));
    await screen.findByTestId("an-pc-result");
    const q = findCall("POST", "/analysis/project-statistics/case-count");
    expect(q).toBeTruthy();
    expect((q!.body as Record<string, unknown>).project_id).toBe("p1");
    expect(document.body.textContent).toContain("测试用例统计");
  });

  it("点「测试用例趋势」卡：抽屉里挂用例分析工作台并自动查询", async () => {
    renderPage();
    await waitFor(() => expect(findCall("GET", "/analysis/project-statistics/init")).toBeTruthy());
    fireEvent.click(screen.getByTestId("report-project-card-trend"));
    await screen.findByTestId("an-pa", {}, { timeout: 5000 });
    await waitFor(() => expect(findCall("POST", "/analysis/project-statistics/case-analysis")).toBeTruthy());
    const q = findCall("POST", "/analysis/project-statistics/case-analysis");
    expect((q!.body as Record<string, unknown>).project_id).toBe("p1");
  });

  it("缺 analysis:read：显示 locked 空态，一个请求都不发", async () => {
    useAuth.setState({ project: { ...PROJECT, my_perms: ["api:def:read"] } });
    renderPage();
    expect(screen.getByTestId("report-project-no-gate")).toBeTruthy();
    expect(screen.getByTestId("report-project-no-gate").textContent).toContain("缺少查看报表的权限");
    expect(calls.length).toBe(0);
  });

  it("init 失败：提示候选项未加载，两张卡仍可点开查看", async () => {
    const base = global.fetch as unknown as (i: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).includes("/analysis/project-statistics/init")) {
        calls.push({ url: String(input), method: "GET", body: undefined });
        return resp(500, { detail: "boom" });
      }
      return base(input, init);
    });
    renderPage();
    expect(await screen.findByTestId("report-project-init-failed")).toBeTruthy();
    fireEvent.click(screen.getByTestId("report-project-card-count"));
    await screen.findByTestId("an-pc-result");
    expect(findCall("POST", "/analysis/project-statistics/case-count")).toBeTruthy();
  });

  it("保存推广到 /analysis/statistics-history（带 report_type 与整包配置）；更新走 h-new/update", async () => {
    renderPage();
    await waitFor(() => expect(findCall("GET", "/analysis/project-statistics/init")).toBeTruthy());
    fireEvent.click(screen.getByTestId("report-project-card-count"));
    await screen.findByTestId("an-pc-result");
    fireEvent.click(screen.getByTestId("an-pc-save"));
    await waitFor(() => {
      const cr = calls.filter((c) => c.method === "POST" && /\/analysis\/statistics-history(\?|$)/.test(c.url)).at(-1);
      expect(cr).toBeTruthy();
      const cb = cr!.body as Record<string, unknown>;
      expect(cb.project_id).toBe("p1");
      expect(cb.report_type).toBe("TEST_CASE_COUNT");
      expect((cb.select_option as Record<string, unknown>).xaxis).toBe("creator");
      expect((cb.data_option as Record<string, unknown>).kind).toBe("case-count");
    });
    await waitFor(() => expect((screen.getByTestId("an-pc-update") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("an-pc-update"));
    await waitFor(() => {
      const up = findCall("POST", "/analysis/statistics-history/h-new/update");
      expect(up).toBeTruthy();
      expect((up!.body as Record<string, unknown>).project_id).toBe("p1");
    });
  });

  it("未选项目：ProjectGate 给选项目引导，不发请求", async () => {
    useAuth.setState({ project: null });
    renderPage();
    expect(screen.getByTestId("no-project")).toBeTruthy();
    expect(calls.length).toBe(0);
  });
});

describe("D843 报表内页「全部报表 / 我的报表」历史报表栏", () => {
  it("点开测试用例统计卡：显示历史报表栏，默认查全部报表（report_type=TEST_CASE_COUNT&tab=all），空态说明不是没有", async () => {
    renderPage();
    await waitFor(() => expect(findCall("GET", "/analysis/project-statistics/init")).toBeTruthy());
    fireEvent.click(screen.getByTestId("report-project-card-count"));
    await screen.findByTestId("an-pc-result");
    const h = findCall("GET", "/analysis/statistics-history");
    expect(h).toBeTruthy();
    expect(h!.url).toContain("report_type=TEST_CASE_COUNT");
    expect(h!.url).toContain("tab=all");
    expect(screen.getByTestId("report-project-history-tab").textContent).toContain("全部报表");
    expect(screen.getByTestId("report-project-history-tab").textContent).toContain("我的报表");
    await waitFor(() => expect(screen.getByTestId("report-project-history-empty").textContent).toContain("还没有保存过"));
  });

  it("切「我的报表」：重新按 tab=mine 查历史报表", async () => {
    renderPage();
    await waitFor(() => expect(findCall("GET", "/analysis/project-statistics/init")).toBeTruthy());
    fireEvent.click(screen.getByTestId("report-project-card-count"));
    await screen.findByTestId("an-pc-result");
    await waitFor(() => expect(findCall("GET", "/analysis/statistics-history")).toBeTruthy());
    const mine = screen.getByText("我的报表");
    fireEvent.click(mine);
    await waitFor(() => {
      const q = findCall("GET", "/analysis/statistics-history");
      expect(q!.url).toContain("tab=mine");
    });
  });

  it("历史报表有项：点开走 statistics-history/:id 取详情并回填工作台", async () => {
    const base = global.fetch as unknown as (i: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.includes("/analysis/statistics-history") && url.includes("h1")) {
        calls.push({ url, method: "GET", body: undefined });
        return resp(200, HIST_DETAIL);
      }
      if (url.includes("/analysis/statistics-history")) {
        calls.push({ url, method: "GET", body: undefined });
        return resp(200, { items: [{ id: "h1", project_id: "p1", name: "月度用例统计", report_type: "TEST_CASE_COUNT", created_by: "u1", created_at: null, updated_at: null, is_mine: true }] });
      }
      return base(input, init);
    });
    renderPage();
    await waitFor(() => expect(findCall("GET", "/analysis/project-statistics/init")).toBeTruthy());
    fireEvent.click(screen.getByTestId("report-project-card-count"));
    await screen.findByTestId("an-pc-result");
    const item = await screen.findByTestId("report-project-history-item-h1");
    fireEvent.click(item);
    await waitFor(() => expect(findCall("GET", "/analysis/statistics-history/h1")).toBeTruthy());
  });
});



// D1674：报表内页左侧「全部报表 / 我的报表」历史栏从 230px 定宽改为 px 可拖拽
// （useResizableSide：默认 230，180–360，落盘 tp.ui.<project>.report-project.history.width）。
describe("D1674 报表内页历史报表栏可拖拽（px 宽，持久化）", () => {
  it("默认 230 / aria 180–360；拖 +70 → 300 并落盘；双击回 230", async () => {
    renderPage();
    await waitFor(() => expect(findCall("GET", "/analysis/project-statistics/init")).toBeTruthy());
    fireEvent.click(screen.getByTestId("report-project-card-count"));
    await screen.findByTestId("an-pc-result");
    const handle = screen.getByTestId("report-project-history-drag");
    expect(handle.getAttribute("role")).toBe("separator");
    expect(handle.getAttribute("aria-valuenow")).toBe("230");
    expect(handle.getAttribute("aria-valuemin")).toBe("180");
    expect(handle.getAttribute("aria-valuemax")).toBe("360");
    fireEvent.pointerDown(handle, { button: 0, clientX: 400, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 470 });
    fireEvent.pointerUp(handle, { clientX: 470 });
    const hist = screen.getByTestId("report-project-history");
    expect(hist.style.width).toBe("300px");
    expect(localStorage.getItem("tp.ui.p1.report-project.history.width")).toContain("300");
    fireEvent.doubleClick(handle);
    expect(screen.getByTestId("report-project-history").style.width).toBe("230px");
  });

  it("键盘 ←/→ 步进 16 并立即落盘", async () => {
    renderPage();
    await waitFor(() => expect(findCall("GET", "/analysis/project-statistics/init")).toBeTruthy());
    fireEvent.click(screen.getByTestId("report-project-card-count"));
    await screen.findByTestId("an-pc-result");
    const handle = screen.getByTestId("report-project-history-drag");
    fireEvent.keyDown(handle, { key: "ArrowRight" });
    expect(screen.getByTestId("report-project-history").style.width).toBe("246px");
    fireEvent.keyDown(handle, { key: "Home" });
    expect(screen.getByTestId("report-project-history").style.width).toBe("180px");
  });
});

