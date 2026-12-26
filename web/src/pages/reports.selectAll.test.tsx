// 报告中心 P1-12：跨页全选（"选择所有数据"）与跨页批量「从列表移除」。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ReportsPage from "./reports";
import type { ReportRow } from "../api/report";
import { useAuth } from "../auth/store";
import {
  FAILURE_KIND_LABELS, FAILURE_KIND_ORDER, FAILURE_KIND_SUGGESTIONS,
  FAILURE_UNKNOWN_KEY, FAILURE_UNKNOWN_LABEL, FAILURE_UNKNOWN_SUGGESTION,
} from "../shared/failureVocab";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function row(id: string, title: string | null = null): ReportRow {
  return {
    id, title, subject_name: "下单链路-" + id, subject_type: "scenario", trigger: "manual",
    report_type: "场景测试报告", env_name: null, created_by_name: "张三", status: "passed",
    stats: { total: 2 }, pass_rate: 1, elapsed_ms: 100,
    started_at: "2026-11-16T10:00:00",
  };
}
const ALL = [row("r1", "改过名的登录链路"), row("r2"), row("r3")];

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

const REPORT_META = {
  view_type: "report", fields: [
    { field: "subject_name", label: "对象名称", kind: "text",
      ops: ["CONTAINS", "EMPTY", "EQUALS", "IN", "NOT_CONTAINS", "NOT_EQUALS", "NOT_IN", "NOT_EMPTY"] },
    { field: "status", label: "执行结果", kind: "enum",
      ops: ["EMPTY", "EQUALS", "IN", "NOT_EQUALS", "NOT_EMPTY", "NOT_IN"] },
  ],
  supported_view_types: ["report"], view_label: "报告中心",
  operators: [], labels: {}, kinds: {}, unavailable: {},
};

const calls: { url: string; method: string; body: unknown }[] = [];

function mockBackend() {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const resp = (json: unknown) =>
      ({ ok: true, status: 200, json: async () => json }) as unknown as Response;
    if (url.includes("/reports?") && method === "GET") {
      const q = new URL(url, "http://x").searchParams;
      const size = q.get("size");
      // 默认页只给 2 条（total=3）；跨页全选按 200/页翻页时给全 3 条。
      const items = size === "200" ? ALL : ALL.slice(0, 2);
      return resp({ items, next_cursor: null, total: ALL.length });
    }
    if (url.includes("/reports/batch-hide") && method === "POST") {
      return resp({ ok: true, updated: 3 });
    }
    if (url.includes("/filter-meta")) return resp(REPORT_META);
    if (url.includes("/saved-views")) return resp([]);
    if (url.includes("/runs/failure-distribution")) return resp(emptyDist());
    if (url.includes("/scenarios?")) return resp({ items: [], next_cursor: null });
    if (url.includes("/envs?")) return resp({ items: [], next_cursor: null });
    if (url.includes("/members")) return resp({ items: [], next_cursor: null });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  mockBackend();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("报告中心 P1-12 跨页全选与批量移除", () => {
  it("表头范围箭头可「选择所有数据」：按 200/页拉全量 id，批量菜单显示选中 3 项（跨页）", async () => {
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    fireEvent.click(screen.getAllByTestId("report-sel-scope")[0]);
    const menu = await screen.findByTestId("report-sel-menu");
    const allItem = within(menu).getByText(/选择所有数据/);
    expect(allItem.textContent).toContain("共 3 条");
    fireEvent.click(allItem);
    await waitFor(() => expect(calls.some((c) => c.url.includes("/reports?") && c.url.includes("size=200"))).toBe(true));
    await waitFor(() => expect(document.querySelector('[data-testid="batch-menu-trigger"]')).toBeTruthy());
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    const bar = await screen.findByTestId("report-batch-bar");
    expect(bar.textContent).toContain("选中 3 项");
    // 已处于「所有数据」范围：菜单不再给「选择全部 N 条」
    expect(screen.queryByTestId("bulk-select-all")).toBeNull();
  });

  it("跨页全选后批量从列表移除：POST /reports/batch-hide 带全量 3 个 id（不只当前页）", async () => {
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    fireEvent.click(screen.getAllByTestId("report-sel-scope")[0]);
    const menu = await screen.findByTestId("report-sel-menu");
    fireEvent.click(within(menu).getByText(/选择所有数据/));
    await waitFor(() => expect(calls.some((c) => c.url.includes("size=200"))).toBe(true));
    await waitFor(() => expect(document.querySelector('[data-testid="batch-menu-trigger"]')).toBeTruthy());
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    fireEvent.click(await screen.findByTestId("report-batch-hide"));
    const ok = await screen.findByTestId("report-batch-hide-ok");
    fireEvent.click(ok);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.includes("/reports/batch-hide"))).toBe(true));
    const post = calls.find((c) => c.method === "POST" && c.url.includes("/reports/batch-hide"))!;
    const ids = (post.body as { run_ids: string[] }).run_ids;
    expect([...ids].sort()).toEqual(["r1", "r2", "r3"]);
  });
});

// D1055：「导出所选」的 CSV 名称列必须和屏幕上同一把尺（reportSlot.name = title ?? subject_name），
// 不能绕过 render/槽直接按 dataIndex=subject_name 读旧快照——重命名后屏幕是 title、CSV 却还是旧名。
describe("D1055 导出所选 CSV 的名称列跟随重命名", () => {
  let blob: Blob | null = null;
  let filename = "";

  beforeEach(() => {
    blob = null;
    filename = "";
    URL.createObjectURL = vi.fn((b: Blob) => { blob = b; return "blob:fake"; }) as unknown as typeof URL.createObjectURL;
    URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      filename = this.download;
    });
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it("重命名的行导出 title，未重命名的回落 subject_name 快照", async () => {
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    // 表头全选当前页两行（r1 带 title，r2 无 title 走 subject_name 回落）。
    fireEvent.click(screen.getAllByTestId("report-sel-page-all")[0]);
    await waitFor(() => expect(document.querySelector('[data-testid="batch-menu-trigger"]')).toBeTruthy());
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    fireEvent.click(await screen.findByTestId("report-batch-export"));
    await waitFor(() => expect(blob).toBeTruthy());
    const text = await blob!.text();
    expect(filename).toBe("测试报告-2条.csv");
    // 导出的就是屏幕上那格的名字（title），不是旧 subject_name 快照；没改名的回落不快照照旧。
    expect(text).toContain("改过名的登录链路");
    expect(text).not.toContain("下单链路-r1");
    expect(text).toContain("下单链路-r2");
  });
});
