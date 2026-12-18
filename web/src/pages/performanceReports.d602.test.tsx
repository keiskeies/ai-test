// D602：性能报告列表筛选项（台账 2026-12-15-gap-E-perf-report.md:129）。
//
// 钉的契约：
// ① 创建人筛选：选项来自成员表（名字不是 id），按 created_by 精确匹配；
// ② 时间窗半开区间：since 含当天、until 不含当天（与后端 [since, until) 对齐）；
// ③ 空态按真实归因：被筛空说「没有…的报告」+ 清除按钮，从没跑过说「还没有…」。
//
// 成员表 mock：创建人 Select 的选项来自 /projects/{pid}/members，这里给两个成员。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// antd Table 在 jsdom 里要 matchMedia（d426 测试同款注入）。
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
    total_requests: 1200, success: 1180, failed: 12, error: 8, passed: 1180,
    avg_ms: 42.5, min_ms: 12, max_ms: 310, p50_ms: 38, p90_ms: 76, p95_ms: 99, p99_ms: 180,
    rps: 100, error_rate: 0.0166, duration_seconds: 60, actual_seconds: 12.3, concurrency: 10,
    created_at: "2026-12-20T10:00:00Z", samples: [], ...over };
}

// 三条：r1 是 u-alice 建的（12-20）；r2 是 u-bob 建的（12-18）；r3 是 u-alice 建的（12-10）。
const ROWS: PerfRun[] = [
  run("r1", { created_by: "u-alice", created_at: "2026-12-20T10:00:00Z" }),
  run("r2", { created_by: "u-bob", created_at: "2026-12-18T10:00:00Z", status: "failed" }),
  run("r3", { created_by: "u-alice", created_at: "2026-12-10T10:00:00Z" }),
];

/**
 * D602b：mock 现在**按 query 参数筛**，因为筛选已经下推到服务端。
 *
 * 为什么必须改夹具：原来这里无条件回全部 ROWS，靠页面自己客户端 filter。下推之后
 * 页面把筛选交给 SQL，夹具再回全部就等于「服务端没筛」——测试会红，而红了不代表
 * 代码错了，代表夹具还在演旧世界。所以这份 mock 要照 services.perf_run_list 的谓词
 * 复现同一批条件，它才是「后端会怎么回」的可信替身。
 *
 * 刻意不做的：不复现时间窗的本地日历换算（那是 windowUtc 的职责，另有一条钉它）；
 * 这里只按传上来的 UTC ISO 串直接比，验的是「参数到了、谓词生效了」。
 */
function applyQuery(items: PerfRun[], url: string): PerfRun[] {
  const q = new URL(url, "http://x").searchParams;
  const like = (hay: string, needle: string) => hay.toLowerCase().includes(needle.toLowerCase());
  return items.filter((r) => {
    const kw = q.get("keyword");
    if (kw && !like(r.case_name, kw)) return false;
    const st = q.get("status");
    if (st && r.status !== st) return false;
    const cb = q.get("created_by");
    if (cb && r.created_by !== cb) return false;
    const ts = q.get("trigger_source");
    if (ts && r.trigger_source !== ts) return false;
    const since = q.get("since");
    if (since && (r.created_at ?? "") < since) return false;
    const until = q.get("until");
    if (until && (r.created_at ?? "") >= until) return false;
    return true;
  });
}
function mockBackend(): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/performance-runs?")) {
      return { ok: true, status: 200,
        json: async () => JSON.parse(JSON.stringify({
          items: applyQuery(ROWS, url), next_cursor: null, total: applyQuery(ROWS, url).length,
        })),
      } as unknown as Response;
    }
    if (url.includes("/members")) {
      return { ok: true, status: 200,
        json: async () => JSON.parse(JSON.stringify({ items: [
          { user_id: "u-alice", account: "alice", name: "爱丽丝" },
          { user_id: "u-bob", account: "bob", name: "鲍勃" },
        ], next_cursor: null })),
      } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

afterEach(cleanup);
beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  mockBackend();
});

async function renderPage(): Promise<void> {
  render(<MemoryRouter><PerformanceReportsPage /></MemoryRouter>);
  await screen.findAllByTestId("perf-report-open");
}

/** 表格数据行数（不含表头）。 */
function rowCount(): number {
  return document.querySelectorAll(".ant-table-tbody tr.ant-table-row").length;
}

describe("D602 报告列表筛选项：创建人 / 时间窗 / 空态", () => {
  it("创建人选项来自成员表，按名字显示；选中后按 created_by 过滤", async () => {
    await renderPage();
    expect(rowCount()).toBe(3);
    // 创建人 Select 打开后选项是名字（爱丽丝/鲍勃），不是 uuid。antd Select 的 placeholder
    // 不在 DOM 属性上；mouseDown 要打在 .ant-select-selector 上才展开（adbCases.test 同款）。
    const sel = screen.getByTestId("perf-reports-creator");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    await screen.findByText("爱丽丝");
    // 选项里只有名字没有 uuid。不能扫整个 dropdown 的 textContent——antd 会把选中值
    // （value=u-alice）也渲染进 DOM 做回显；只数真正的选项行。
    const opts = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option"))
      .map((n) => n.textContent ?? "");
    expect(opts.some((t) => t.includes("u-alice"))).toBe(false);
    expect(opts).toContain("爱丽丝");
    // 选「爱丽丝」⇒ 只剩 r1/r3（u-alice 建的两条）
    fireEvent.click(screen.getByText("爱丽丝"));
    await waitFor(() => expect(rowCount()).toBe(2));
  });

  it("时间窗半开：since 含当天、until 不含当天", async () => {
    await renderPage();
    // 只填 since=2026-12-18 ⇒ 含 12-18 及之后：r1(12-20)、r2(12-18)；r3(12-10) 被滤掉
    fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-12-18" } });
    await waitFor(() => expect(rowCount()).toBe(2));
    // 再填 until=2026-12-18 ⇒ 不含 12-18 当天：只剩 r1(12-20)
    fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "2026-12-18" } });
    await waitFor(() => expect(rowCount()).toBe(1));
  });

  it("被筛空：空态说「没有…的报告」并给清除按钮；清除后恢复", async () => {
    await renderPage();
    // 选一个没有报告的人：先填 until 到 12-01（早于所有行）⇒ 全滤掉
    fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "2026-12-01" } });
    await waitFor(() => expect(rowCount()).toBe(0));
    expect(screen.getByText("所选时间范围内没有报告")).toBeTruthy();
    const clear = screen.getByTestId("perf-reports-clear-filters");
    fireEvent.click(clear);
    await waitFor(() => expect(rowCount()).toBe(3));
  });
});

