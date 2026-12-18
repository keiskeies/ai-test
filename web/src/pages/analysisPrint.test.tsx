// D610「导出 PDF / 图片」消费链：把 analysis.tsx 的行操作接进 lead 的 reportPrintHtml 纯渲染。
//
// 与 reportPrintHtml.test.ts 的分工：那边钉纯函数的版式口径（转义/「—」不画 0/页脚不谎称 PDF）；
// 本文件钉**接线**——按钮在、点击真的取数、落地的 blob 是带数据的 HTML 文本、message 不谎称 PDF、
// 复用已打开的 dataView 不二次取数、出件人取登录账号。冻结件 analysis.test.tsx 一字不动。
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { message } from "antd";

const h = vi.hoisted(() => {
  const setOption = vi.fn(); const resize = vi.fn(); const dispose = vi.fn();
  const chart = { setOption, resize, dispose };
  return { setOption, resize, dispose, chart, init: vi.fn(() => chart), use: vi.fn() };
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
  value: () => ({
    matches: false, media: "", onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import AnalysisPage from "./analysis";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

const M_COUNT = { key: "case_total", label: "用例数", kind: "count",
  numerator_label: "命中行", denominator_label: "", null_semantics: "计数没有空值", cancelled_note: "" };

const DEFS1 = [{ id: "d1", project_id: "p1", name: "通过率周报", description: null, dataset: "cases",
  dimensions: [{ field: "module" }], measures: ["case_total"], chart_type: "table",
  filters: [{ field: "time", op: "days", value: 30 }],
  owner_id: "u1", created_by: "u1",
  created_at: "2026-12-01T00:00:00+08:00", updated_at: "2026-12-02T00:00:00+08:00", is_mine: true }];

const DATA1 = { project_id: "p1", definition_id: "d1", dataset: "cases", x_field: "module",
  x_granularity: null, measures: [M_COUNT],
  rows: [{ key: "m1", label: "登录模块", values: { case_total: 3 } }],
  scanned: 12, days: 30, caliber_version: "f2", note: "" };

// downloadBlob 走 URL.createObjectURL + <a download>。jsdom 都没实现，测试补桩：
// createObjectURL 同步记下 blob 引用，anchor.click 把 a.download 的文件名补记到最近一条。
let caps: { blob: Blob; filename: string; type: string }[] = [];
// message.info 是 antd 重载函数（TypeOpen），spy 类型必须跟着它，不能用裸 MockInstance。
let infoSpy: MockInstance<typeof message.info>;

beforeEach(() => {
  calls.length = 0;
  caps = [];
  localStorage.clear();
  URL.createObjectURL = vi.fn((b: Blob) => {
    caps.push({ blob: b, filename: "", type: b.type });
    return "blob:fake";
  }) as unknown as typeof URL.createObjectURL;
  URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    const last = caps[caps.length - 1];
    if (last) last.filename = this.download;
  });
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = init?.body;
    if (typeof body === "string") body = JSON.parse(body);
    calls.push({ url, method, body });
    if (url.includes("/analysis/case-trend")) return resp(200, { project_id: "p1", days: 30, since: null,
      until: null, points: [], total_created: 0, total_changed: 0, note: "" });
    if (url.includes("/analysis/plan-trend")) return resp(200, { project_id: "p1", limit: 20, points: [],
      is_extension: true, note: "" });
    if (url.includes("/analysis/case-count")) return resp(200, { project_id: "p1", dim: "module",
      total: 0, buckets: [], out_of_vocab: [] });
    if (url.includes("/analysis/saved-reports")) return resp(200, { items: [] });
    if (/\/analysis\/report-definitions\/[^/]+\/data(\?|$)/.test(url)) return resp(200, DATA1);
    if (url.includes("/analysis/report-definitions")) return resp(200, { items: DEFS1 });
    if (url.includes("/analysis/report-catalog")) return resp(200, { caliber_version: "f2", datasets: [] });
    if (url.includes("/analysis/report-history")) return resp(200, { items: [] });
    return resp(200, {});
  });
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  infoSpy = vi.spyOn(message, "info").mockImplementation(() => undefined as never);
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function renderPage(): void {
  render(<MemoryRouter><AnalysisPage /></MemoryRouter>);
}

async function openDefsRowMore(): Promise<void> {
  renderPage();
  await waitFor(() => expect(screen.getByTestId("an-defs-table")).toBeTruthy());
  fireEvent.click(screen.getByTestId("an-defs-ops-d1-more"));
}

describe("D610 打印件接线（analysis.tsx × reportPrintHtml）", () => {
  it("行操作里有「导出 PDF / 图片」入口", async () => {
    await openDefsRowMore();
    expect(await screen.findByTestId("an-defs-print-d1")).toBeTruthy();
    expect(screen.getByTestId("an-defs-print-d1").textContent).toContain("导出 PDF / 图片");
  });

  it("点击打印：落地带数据的 HTML，文件名含报表名，message 不谎称已导出 PDF", async () => {
    await openDefsRowMore();
    fireEvent.click(await screen.findByTestId("an-defs-print-d1"));
    await waitFor(() => expect(caps.length).toBe(1));
    const cap = caps[0];
    expect(cap.type).toContain("text/html");
    expect(cap.filename).toContain("通过率周报");
    expect(cap.filename).toContain(".html");
    const text = await cap.blob.text();
    expect(text).toContain("登录模块");
    expect(text).toContain("通过率周报");
    expect(text).toContain("f2");
    expect(infoSpy).toHaveBeenCalled();
    const infoText = String(infoSpy.mock.calls[0][0]);
    expect(infoText).not.toContain("已导出 PDF");
    expect(infoText).toContain("HTML");
  });

  it("已打开「查看数据」弹窗时打印：复用同一份 dataView，不二次取数", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("an-defs-table")).toBeTruthy());
    fireEvent.click(screen.getByTestId("an-defs-view-d1"));
    await waitFor(() => expect(screen.getByTestId("an-defs-dataview")).toBeTruthy());
    const dataCallsBefore = calls.filter((c) => c.url.includes("/data")).length;
    fireEvent.click(screen.getByTestId("an-defs-print-modal"));
    await waitFor(() => expect(caps.length).toBe(1));
    const dataCallsAfter = calls.filter((c) => c.url.includes("/data")).length;
    expect(dataCallsAfter).toBe(dataCallsBefore);
    expect(await caps[0].blob.text()).toContain("登录模块");
  });

  it("出件人取登录账号上屏（account 而非 name，审计口径）", async () => {
    await openDefsRowMore();
    fireEvent.click(await screen.findByTestId("an-defs-print-d1"));
    await waitFor(() => expect(caps.length).toBe(1));
    expect(await caps[0].blob.text()).toContain("出件人 a");
  });
});
