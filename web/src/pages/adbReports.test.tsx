// ADB 测试报告页（/adb/reports，adbReports.tsx 薄壳）的 D-6 三腿。
// 与 apiReports.test.tsx 同一套桩、同一把尺（同一枚位 api:run:read、同一具工作台），
// 两份分开是故意的：薄壳各钉各的门 testid 与预设 subject_type，合并成一个参数化文件
// 会让「只改了其中一个壳」的变异只红一半。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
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

import AdbReportsPage from "./adbReports";
import { useAuth } from "../auth/store";
import { FAILURE_KIND_LABELS, FAILURE_KIND_ORDER, FAILURE_KIND_SUGGESTIONS, FAILURE_UNKNOWN_KEY, FAILURE_UNKNOWN_LABEL, FAILURE_UNKNOWN_SUGGESTION } from "../shared/failureVocab";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const NO_RUN_READ = { ...PROJECT, my_perms: ["api:def:read", "api:def:update"] };

const ROW = {
  id: "r9", subject_name: "刷机用例", subject_type: "adb_case", trigger: "manual",
  report_type: "ADB 测试报告", env_name: null, created_by_name: "张三", status: "passed",
  stats: { total: 1 }, pass_rate: 1, elapsed_ms: 80, started_at: "2026-12-01T10:00:00",
};

function emptyDist() {
  return {
    project_id: "p1", since: null, until: null, include_debug: false,
    subject_type: null, subject_id: null, total: 0,
    items: [...FAILURE_KIND_ORDER.map((k) => ({
      kind: k, label: FAILURE_KIND_LABELS[k], suggestion: FAILURE_KIND_SUGGESTIONS[k], count: 0,
    })), { kind: FAILURE_UNKNOWN_KEY, label: FAILURE_UNKNOWN_LABEL,
      suggestion: FAILURE_UNKNOWN_SUGGESTION, count: 0 }],
  };
}

let calls: { url: string; method: string }[] = [];
let reportsStatus = 200;
// D1380：首次为空的空态口径。空响应（items: []）走工作台的 first 空态分支。
let reportsEmpty = false;

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function stubFetch(): void {
  calls = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    const page = (items: unknown[]) => ({ items, next_cursor: null });
    if (url.includes("/reports?")) {
      if (reportsStatus !== 200) return resp(reportsStatus, { code: "boom", message: "报告服务未就绪" });
      return resp(200, reportsEmpty ? { ...page([]), total: 0 } : { ...page([ROW]), total: 1 });
    }
    if (url.includes("/filter-meta")) {
      return resp(200, { view_type: "report",
        fields: [{ field: "subject_name", label: "对象名称", kind: "text",
          ops: ["CONTAINS", "EMPTY", "EQUALS", "IN", "NOT_CONTAINS", "NOT_EQUALS", "NOT_IN", "NOT_EMPTY"] }],
        supported_view_types: ["report"], view_label: "报告中心",
        operators: [], labels: {}, kinds: {}, unavailable: {} });
    }
    if (url.includes("/saved-views")) return resp(200, []);
    if (url.includes("/runs/failure-distribution")) return resp(200, emptyDist());
    if (url.includes("/scenarios?")) return resp(200, page([{ id: "s1", name: "履约场景A" }]));
    if (url.includes("/envs?")) return resp(200, page([{ id: "e1", name: "测试环境" }]));
    if (url.includes("/members")) return resp(200, page([{ user_id: "u1", name: "张三", account: "a" }]));
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

function reportGets(): string[] {
  return calls.filter((c) => c.url.includes("/reports?")).map((c) => c.url);
}

function seed(perms: string[]): void {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: { ...PROJECT, my_perms: perms }, ready: true,
  });
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  reportsStatus = 200;
  reportsEmpty = false;
  stubFetch();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage(): void {
  render(<ConfigProvider><MemoryRouter><AdbReportsPage /></MemoryRouter></ConfigProvider>);
}

describe("ADB 测试报告页 · D-6 权限门三腿", () => {
  it("缺 api:run:read：整页 locked，挂载七路一条都不发", async () => {
    seed(NO_RUN_READ.my_perms);
    renderPage();
    const gate = await screen.findByTestId("adb-reports-no-gate");
    expect(gate.textContent).toContain("缺少 api:run:read 权限");
    expect(screen.getByTestId("adb-reports-no-gate-body").textContent).toContain("刷新不会改变结论");
    expect(gate.textContent).not.toContain("加载失败");
    expect(screen.queryByTestId("reports-failed")).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it("有 api:run:read：路径逐字不变——列表照常渲染且请求带 adb_case 预设", async () => {
    seed(PROJECT.my_perms);
    renderPage();
    await waitFor(() => expect(reportGets().length).toBeGreaterThan(0));
    expect(reportGets()[0]).toContain("subject_type=adb_case");
    // D1082：模块内报告入口默认不限时间——首请求不带 since（与 apiReports 的 defaultDays=0 同口径）。
    expect(reportGets()[0]).not.toContain("since=");
    expect(await screen.findByTestId("reports-row")).toBeTruthy();
    expect(screen.queryByTestId("adb-reports-no-gate")).toBeNull();
    // D1082：MS 模块报告页没有失败类型分布墙——不渲染，连请求都不发。
    await waitFor(() => expect(document.querySelector(".ant-table-tbody")).not.toBeNull());
    expect(screen.queryByTestId("rfail-wall")).toBeNull();
    expect(screen.queryByText("当前口径下没有失败、出错或被取消的终态运行。")).toBeNull();
    expect(calls.some((c) => c.url.includes("/runs/failure-distribution"))).toBe(false);
  });

  it("/reports 500：画 reports-failed + 刷新把手，不许冒充 locked", async () => {
    seed(PROJECT.my_perms);
    reportsStatus = 500;
    renderPage();
    await waitFor(() => expect(screen.getByTestId("reports-failed")).toBeTruthy());
    expect(screen.queryByTestId("adb-reports-no-gate")).toBeNull();
    // 同 apiReports.test.tsx：等刷新钮脱离 antd loading 吞点击态再点（认 ant-btn-loading
    // 类，disabled 属性在 loading 下不存在），否则偶发空点击（同一竞态）。
    await waitFor(() => expect(screen.getByTestId("reports-refresh")
      .classList.contains("ant-btn-loading")).toBe(false));
    const before = reportGets().length;
    fireEvent.click(screen.getByTestId("reports-refresh"));
    await waitFor(() => expect(reportGets().length).toBeGreaterThan(before));
  });
});

describe("D1380 ADB 报告首次为空的口径归本页", () => {
  it("空响应：标题/说明/主行动都是 ADB 自己的，不再递「去场景执行一次」", async () => {
    seed(PROJECT.my_perms);
    reportsEmpty = true;
    renderPage();
    expect(await screen.findByText("还没有 ADB 报告")).toBeTruthy();
    expect(screen.queryByText("还没有报告", { exact: true })).toBeNull();
    const btn = await screen.findByTestId("adb-reports-run-case");
    expect(btn.textContent).toContain("去执行一次 ADB 用例");
    expect(screen.queryByText("去场景执行一次")).toBeNull();
    expect(document.body.textContent).not.toContain("跑一次场景就有了");
    expect(document.body.textContent).toContain("跑一次 ADB 用例就有了");
  });

  it("有 api:run:read 但无 adb:case:run：空态不画点不动的主按钮（隐藏不是置灰）", async () => {
    seed(["api:run:read"]);
    reportsEmpty = true;
    renderPage();
    expect(await screen.findByText("还没有 ADB 报告")).toBeTruthy();
    expect(screen.queryByTestId("adb-reports-run-case")).toBeNull();
    // 说明句还在：没权限不等于没东西可看。
    expect(document.body.textContent).toContain("跑一次 ADB 用例就有了");
  });

  it("非空表不渲染首次为空的文案（主按钮只在空表出现）", async () => {
    seed(PROJECT.my_perms);
    renderPage();
    expect(await screen.findByTestId("reports-row")).toBeTruthy();
    expect(screen.queryByText("还没有 ADB 报告")).toBeNull();
    expect(screen.queryByTestId("adb-reports-run-case")).toBeNull();
  });
});
