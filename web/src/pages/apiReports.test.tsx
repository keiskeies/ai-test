// 接口测试报告页（/api/reports，apiReports.tsx 薄壳）的 D-6 三腿。
// 与 reports.test.tsx / reports.filters.test.tsx 的分工：那两份钉工作bench 本体，
// 这一份钉壳层 GatedApiReports——缺 api:run:read 时 locked 且**一条请求都不发**
// （工作台挂载会打 /reports、/filter-meta、/saved-views、failure-distribution、
// /scenarios、/envs、/members 七路，锁门后八路全无），有位时逐字照常渲染，
// /reports 500 时画 reports-failed + 刷新把手而不是 locked（§13.0 两句不许互演）。
// 桩形状照 reports.filters.test.tsx。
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

import ApiReportsPage from "./apiReports";
import { useAuth } from "../auth/store";
import { FAILURE_KIND_LABELS, FAILURE_KIND_ORDER, FAILURE_KIND_SUGGESTIONS, FAILURE_UNKNOWN_KEY, FAILURE_UNKNOWN_LABEL, FAILURE_UNKNOWN_SUGGESTION } from "../shared/failureVocab";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
// api:def:read 只给接口定义面：报告榜读的是 api:run:read（report_services.py:228），
// 这是「能看接口、看不到报告」的真实角色形状。
const NO_RUN_READ = { ...PROJECT, my_perms: ["api:def:read", "api:def:update"] };

const ROW = {
  id: "r1", subject_name: "下单接口", subject_type: "api_case", trigger: "manual",
  report_type: "接口测试报告", env_name: null, created_by_name: "张三", status: "passed",
  stats: { total: 2 }, pass_rate: 1, elapsed_ms: 100, started_at: "2026-12-01T10:00:00",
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
      return resp(200, { ...page([ROW]), total: 1 });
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
  stubFetch();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage(): void {
  render(<ConfigProvider><MemoryRouter><ApiReportsPage /></MemoryRouter></ConfigProvider>);
}

describe("接口测试报告页 · D-6 权限门三腿", () => {
  it("缺 api:run:read：整页 locked，七路挂载请求一条都不发", async () => {
    seed(NO_RUN_READ.my_perms);
    renderPage();
    const gate = await screen.findByTestId("api-reports-no-gate");
    expect(gate.textContent).toContain("缺少 api:run:read 权限");
    expect(screen.getByTestId("api-reports-no-gate-body").textContent).toContain("刷新不会改变结论");
    // 不演「加载失败」：错误句与工作台骨架都不许出现。
    expect(gate.textContent).not.toContain("加载失败");
    expect(screen.queryByTestId("reports-failed")).toBeNull();
    // 硬账：门在前，fetch 总数为 0（不是只数 /reports 一路）。
    expect(calls).toHaveLength(0);
  });

  it("有 api:run:read：默认页签是「场景」，首请求带 subject_type=scenario，表头默认 8 格", async () => {
    seed(PROJECT.my_perms);
    renderPage();
    await waitFor(() => expect(reportGets().length).toBeGreaterThan(0));
    // D822：MS 线上接口测试→测试报告 1440 首屏量到默认选中「场景」（见 apiReports.tsx 注释）。
    expect(reportGets()[0]).toContain("subject_type=scenario");
    expect(await screen.findByTestId("reports-row")).toBeTruthy();
    expect(screen.queryByTestId("api-reports-no-gate")).toBeNull();
    // D822：首屏可见列对齐 MS 列序且 ≤8 格（勾选 + 6 数据列 + 操作）。
    const ths = Array.from(document.querySelectorAll(".ant-table-thead th"))
      .map((n) => (n.textContent ?? "").trim());
    // 勾选列 th 没有文字（只有 checkbox），所以全量数组是 8 个槽：空 + 6 数据列 + 操作。
    expect(ths).toHaveLength(8);
    // D1051：第 6 个默认可见数据列从「环境」换回 MS 首屏第二列「报告类型」（环境改默认收起）。
    expect(ths.filter(Boolean)).toEqual(["名称", "报告类型", "创建人", "触发方式", "状态", "通过率", "操作"]);
  });

  it("D758/D822：「场景 / 用例」切换在列表工具栏左上角（lead），默认选「场景」，点「用例」把请求换成 api_case", async () => {
    seed(PROJECT.my_perms);
    renderPage();
    await waitFor(() => expect(reportGets().length).toBeGreaterThan(0));
    const toggle = await screen.findByTestId("api-reports-subject-toggle");
    // 位置：不是页首独立一条，而是 ListToolbar 的 lead（.tp-filterbar-main 最前）。
    expect(toggle.closest(".tp-filterbar-main")).toBeTruthy();
    expect(toggle.closest("[data-testid=list-toolbar]")).toBeTruthy();
    // 形状：站内 .tp-view-seg 连体分段（两枚 role=tab 的 button），不是 antd Segmented。
    expect(toggle.getAttribute("role")).toBe("tablist");
    expect(toggle.classList.contains("tp-view-seg")).toBe(true);
    const tabs = toggle.querySelectorAll('button[role="tab"]');
    expect(tabs.length).toBe(2);
    expect(tabs[0].getAttribute("aria-selected")).toBe("true");
    expect(tabs[1].getAttribute("aria-selected")).toBe("false");
    // D822：默认是场景（首请求 scenario），点「用例」才切到 api_case。
    expect(reportGets()[0]).toContain("subject_type=scenario");
    const before = reportGets().length;
    fireEvent.click(screen.getByText("用例"));
    await waitFor(() => expect(reportGets().length).toBeGreaterThan(before));
    expect(reportGets()[reportGets().length - 1]).toContain("subject_type=api_case");
  });

  it("/reports 500：画 reports-failed + 刷新把手，不许冒充 locked", async () => {
    seed(PROJECT.my_perms);
    reportsStatus = 500;
    renderPage();
    await waitFor(() => expect(screen.getByTestId("reports-failed")).toBeTruthy());
    // 两条句子互斥：5xx 屏上没有 locked 门。
    expect(screen.queryByTestId("api-reports-no-gate")).toBeNull();
    // 等 loading 落定再点：useServerList 的 setError（catch 拍）与 setLoading(false)（finally 拍）
    // 分两次渲染，reports-failed 出现那一刻，刷新钮可能还处在 antd 的 loading 吞点击态
    // （antd Button 在 innerLoading 里直接 return，连 onClick 都不给——实测 8 次里红 1 次）。
    // 认 ant-btn-loading 类而不是 disabled 属性：loading 态的钮根本没有 disabled 属性。
    await waitFor(() => expect(screen.getByTestId("reports-refresh")
      .classList.contains("ant-btn-loading")).toBe(false));
    // 刷新把手不是装饰：点下去真再发一次 /reports。
    const before = reportGets().length;
    fireEvent.click(screen.getByTestId("reports-refresh"));
    await waitFor(() => expect(reportGets().length).toBeGreaterThan(before));
  });
});
