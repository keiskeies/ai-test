// D593 报告改名前端：操作列改名项的门、弹窗提交、自有名优先显示。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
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
import type { PerfRun } from "../api/performance";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function run(id: string, over: Partial<PerfRun> = {}): PerfRun {
  return { id, project_id: "p1", case_id: "c1", case_name: "下单压测" + id, status: "passed",
    total_requests: 100, success: 100, failed: 0, error: 0, passed: 100,
    avg_ms: 10, min_ms: 1, max_ms: 50, p50_ms: 8, p90_ms: 20, p95_ms: 30, p99_ms: 40,
    rps: 10, error_rate: 0, duration_seconds: 10, actual_seconds: 5, concurrency: 1,
    created_at: "2026-12-20T10:00:00Z", samples: [], ...over };
}

const ROWS: PerfRun[] = [run("r1"), run("r2", { name: "自有名B" })];

const renamed: string[] = [];

function mockBackend(): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes("/performance-runs?")) {
      return { ok: true, status: 200,
        json: async () => JSON.parse(JSON.stringify({ items: ROWS, next_cursor: null })) } as unknown as Response;
    }
    if (url.includes("/rename")) {
      const body = JSON.parse(String(init?.body ?? "{}"));
      renamed.push(body.name);
      return { ok: true, status: 200,
        json: async () => JSON.parse(JSON.stringify({ ...run(body.run_id), name: body.name || null })) } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

async function renderPage(): Promise<void> {
  render(<MemoryRouter><PerformanceReportsPage /></MemoryRouter>);
  await screen.findAllByTestId("perf-report-open");
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  renamed.length = 0;
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  mockBackend();
});
afterEach(cleanup);

describe("D593 性能报告改名", () => {
  it("有 update 位：详情/对比/删除圆钮在场、⋯ 菜单出「改名」项；自有名优先于用例名显示", async () => {
    await renderPage();
    // 自有名 B 上屏（不是 case_name 快照）
    expect(screen.getByText("自有名B")).toBeTruthy();
    // 2026-12-20 对位 MS：详情/对比/删除为常驻圆钮，改名仍住在 ⋯ 菜单。
    expect(screen.getAllByTestId("perf-report-open").length).toBe(2);
    expect(screen.getAllByTestId("perf-report-compare-same-row").length).toBe(2);
    expect(screen.getAllByTestId("perf-report-del").length).toBe(2);
    // 打开第一行的 ⋯ 菜单（触发器 testid 是 <testId>-more）
    fireEvent.click(screen.getAllByTestId("perf-report-row-actions-more")[0]);
    expect(await screen.findByTestId("perf-report-rename")).toBeTruthy();
  });

  it("无 update 位：⋯ 菜单不出「改名」项", async () => {
    useAuth.setState({ project: { ...PROJECT, my_perms: ["performance:report:read"] } });
    await renderPage();
    // read-only 无 update 也无 delete ⇒ ⋯ 不渲染，只有详情/对比两枚只读圆钮。
    expect(screen.queryByTestId("perf-report-row-actions-more")).toBeNull();
    expect(screen.getAllByTestId("perf-report-open").length).toBe(2);
    expect(screen.getAllByTestId("perf-report-compare-same-row").length).toBe(2);
    expect(screen.queryByTestId("perf-report-del")).toBeNull();
  });

  it("点改名 → 弹窗输入 → 提交调后端", async () => {
    await renderPage();
    fireEvent.click(screen.getAllByTestId("perf-report-row-actions-more")[0]);
    fireEvent.click(await screen.findByTestId("perf-report-rename"));
    const input = await screen.findByTestId("perf-report-rename-input");
    fireEvent.change(input, { target: { value: "新名字" } });
    fireEvent.click(screen.getByTestId("perf-report-rename-ok"));
    await waitFor(() => expect(renamed).toContain("新名字"));
  });
});
