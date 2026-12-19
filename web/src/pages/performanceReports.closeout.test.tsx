// 0138：性能报告列表收尾三条腿——
// ① 版本筛选（下拉选中 → 请求带 version_id，服务端过滤；URL ?version_id= 进场同样生效）；
// ② 版本列（默认收起，列设置勾回后表头出现、值显版本名，null 行画哨兵不冒充版本）；
// ③ 同用例报告对比选择弹窗（行菜单 → 同用例已完成报告列表 → 选一份进入两份对比）。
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

import PerformanceReportsPage from "./performanceReports";
import { useAuth } from "../auth/store";
import { resetVersionOptions } from "../shared/versionOptions";
import type { PerfRun } from "../api/performance";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function run(id: string, over: Partial<PerfRun> = {}): PerfRun {
  return { id, project_id: "p1", case_id: "c1", case_name: "下单压测" + id, status: "passed",
    total_requests: 1200, success: 1180, failed: 12, error: 8, passed: 1180,
    avg_ms: 42.5, min_ms: 12, max_ms: 310, p50_ms: 38, p90_ms: 76, p95_ms: 99, p99_ms: 180,
    rps: 100, error_rate: 0.0166, duration_seconds: 60, actual_seconds: 12.3, concurrency: 10,
    created_at: "2026-12-20T10:00:00Z", samples: [], ...over };
}

const ROWS: PerfRun[] = [
  run("r1", { version_id: "v1", version_name: "v1.0 上线版" }),
  run("r2", { version_id: null, version_name: null, status: "failed",
    created_at: "2026-12-21T10:00:00Z" }),
];

const VERSION_OPTIONS = [
  { id: "v1", name: "v1.0 上线版", latest: true },
  { id: "v2", name: "v2.0 迭代版", latest: false },
];

const CALLS: string[] = [];

function applyQuery(items: PerfRun[], url: string): PerfRun[] {
  const q = new URL(url, "http://x").searchParams;
  const v = q.get("version_id");
  if (v) return items.filter((r) => r.version_id === v);
  return items;
}

function mockBackend(): void {
  CALLS.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    CALLS.push(url);
    if (url.includes("/project-version-options")) {
      return { ok: true, status: 200,
        json: async () => JSON.parse(JSON.stringify(VERSION_OPTIONS)),
      } as unknown as Response;
    }
    if (url.includes("/performance-runs?")) {
      const items = applyQuery(ROWS, url);
      return { ok: true, status: 200,
        json: async () => JSON.parse(JSON.stringify({ items, next_cursor: null, total: items.length })),
      } as unknown as Response;
    }
    if (/\/performance-reports\/r[12]\?/.test(url)) {
      const id = /\/performance-reports\/(r[12])\?/.exec(url)![1];
      const row = ROWS.find((r) => r.id === id)!;
      return { ok: true, status: 200,
        json: async () => JSON.parse(JSON.stringify(row)),
      } as unknown as Response;
    }
    if (url.includes("/members")) {
      return { ok: true, status: 200,
        json: async () => JSON.parse(JSON.stringify({ items: [], next_cursor: null })),
      } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

afterEach(cleanup);
beforeEach(() => {
  cleanup();
  localStorage.clear();
  resetVersionOptions();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  mockBackend();
});

async function renderPage(entry = "/performance-reports"): Promise<void> {
  render(<MemoryRouter initialEntries={[entry]}><PerformanceReportsPage /></MemoryRouter>);
  await screen.findAllByTestId("perf-report-open");
}

function thTexts(): string[] {
  return Array.from(document.querySelectorAll(".ant-table-thead th"))
    .map((n) => (n.textContent ?? "").trim())
    .filter(Boolean);
}

async function pickVersion(name: string): Promise<void> {
  const sel = await screen.findByTestId("perf-reports-version");
  fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
  const opt = await waitFor(() => {
    const found = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option"))
      .find((n) => (n.textContent ?? "").startsWith(name));
    if (!found) throw new Error("版本下拉里没这个选项: " + name);
    return found;
  });
  fireEvent.click(opt);
}

describe("0138 性能报告列表收尾", () => {
  it("版本列默认收起，勾回后表头出现；有版本画版本名，存量 null 画哨兵", async () => {
    await renderPage();
    expect(thTexts()).not.toContain("版本");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    fireEvent.click(within(within(panel).getByTestId("lt-colrow-version_name")).getByRole("checkbox"));
    await waitFor(() => expect(thTexts()).toContain("版本"));
    const table = document.querySelector(".ant-table-tbody") as HTMLElement;
    const heads = Array.from(document.querySelectorAll(".ant-table-thead th"))
      .map((n) => (n.textContent ?? "").trim());
    const verIdx = heads.indexOf("版本");
    expect(verIdx).toBeGreaterThan(0);
    const cells = Array.from(table.querySelectorAll("tr.ant-table-row"))
      .map((tr) => Array.from(tr.querySelectorAll("td"))[verIdx]?.textContent?.trim() ?? "");
    // 列表按创建时间倒序：r2（无版本）在前、r1（v1.0）在后；null 画哨兵不冒充版本。
    expect(cells[0]).toBe("-");
    expect(cells[1]).toBe("v1.0 上线版");
  });

  it("版本筛选：选中版本后请求带 version_id 且只显示该版本报告；清除后恢复", async () => {
    await renderPage();
    expect(CALLS.some((u) => u.includes("version_id="))).toBe(false);
    await pickVersion("v2.0 迭代版");
    await waitFor(() => expect(CALLS.some((u) => u.includes("version_id=v2"))).toBe(true));
    await waitFor(() => expect(screen.queryAllByTestId("perf-report-open")).toHaveLength(0));
    expect(screen.getByText("所选版本下没有报告")).toBeTruthy();
    // 清除筛选把版本也撤掉（不是留着版本把别的行永久藏起来）。
    fireEvent.click(screen.getByTestId("perf-reports-clear-filters"));
    await waitFor(() => expect(screen.queryAllByTestId("perf-report-open")).toHaveLength(2));
  });

  it("URL ?version_id= 进场即按版本过滤", async () => {
    await renderPage("/performance-reports?version_id=v1");
    await waitFor(() => expect(CALLS.some((u) => u.includes("version_id=v1"))).toBe(true));
    await waitFor(() => expect(screen.queryAllByTestId("perf-report-open")).toHaveLength(1));
  });

  it("同用例对比选择弹窗：列出同用例其它报告，选一份后进入两份对比", async () => {
    await renderPage();
    fireEvent.click(screen.getAllByTestId("perf-report-row-actions-more")[0]);
    fireEvent.click(await screen.findByTestId("perf-report-compare-same-row"));
    const picker = await screen.findByTestId("perf-same-report-table");
    // 列表倒序首行是 r2；当前行 r2 不在可选清单里，同用例的 r1 在。
    expect(within(picker).queryByTestId("perf-same-report-pick-r2")).toBeNull();
    fireEvent.click(within(picker).getByTestId("perf-same-report-pick-r1"));
    await screen.findByTestId("perf-compare-table");
    expect(screen.getByTestId("perf-compare-same-case-note").textContent).toContain("同一用例");
  });
});
