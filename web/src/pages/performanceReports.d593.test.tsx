// D593 前置：性能报告列表的「触发方式」（MS 报告列表六项筛选之一）。
//
// 钉的契约：
// ① 筛选下拉只有两档（手动执行 / 定时执行）——**没有「未知」这一项**：null 是
//    「0122 加列前跑的，没记过来源」，不是第三种触发方式。做成选项就是宣称它可枚举。
// ② 选中后只取回自己那一档；null 那一档**两个值都筛不到**（不折进任何一档）。
// ③ 清除后三条全回来（筛选是可撤销的，不是把行删了）。
// ④ 列渲染：manual/schedule 出中文，null 画哨兵不猜成「手动执行」。
// ⑤ 表头可排序（后端白名单加了这根轴，前端只列后端认的轴）。
//
// 夹具沿用 d602：本页列表是客户端过滤，mock 一口 /performance-runs 就够。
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

// 四条：两条手动、一条定时、一条未知（加列前跑的）。
const ROWS: PerfRun[] = [
  run("r1", { trigger_source: "manual" }),
  run("r2", { trigger_source: "manual", case_name: "下单压测B" }),
  run("r3", { trigger_source: "schedule", case_name: "下单压测C" }),
  run("r4", { trigger_source: null, case_name: "下单压测D" }),
];

/**
 * D602b：mock 按 query 参数筛——筛选已下推到服务端，夹具再无条件回全部就等于
 * 「服务端没筛」。谓词照 services.perf_run_list 复现（本文件只用到 trigger_source，
 * 其余几项一并写上，与 d602 那份同形：两份各自独立 mock，共用要新建文件，不值）。
 */
function applyQuery(items: PerfRun[], url: string): PerfRun[] {
  const q = new URL(url, "http://x").searchParams;
  return items.filter((r) => {
    const kw = q.get("keyword");
    if (kw && !r.case_name.toLowerCase().includes(kw.toLowerCase())) return false;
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

function rowCount(): number {
  return document.querySelectorAll(".ant-table-tbody tr.ant-table-row").length;
}

/** 打开触发方式下拉，取回可见选项文案。 */
async function triggerOptions(): Promise<string[]> {
  const sel = screen.getByTestId("perf-reports-trigger");
  fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
  await screen.findByText("手动执行");
  return Array.from(document.querySelectorAll(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option"))
    .map((n) => n.textContent ?? "");
}

/** 在**可见**下拉里点某个选项。不能用 screen.getByText：placeholder「触发方式」本身
 *  就在 DOM 里，与列设置面板的勾选项重名——按文案找会一次命中多个。 */
async function pickTrigger(label: string): Promise<void> {
  fireEvent.mouseDown(screen.getByTestId("perf-reports-trigger")
    .querySelector(".ant-select-selector") as Element);
  const opt = await waitFor(() => {
    const found = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option"))
      .find((n) => (n.textContent ?? "") === label);
    if (!found) throw new Error("下拉里没这个选项: " + label);
    return found;
  });
  fireEvent.click(opt);
}

/** 勾回默认收起的「触发方式」列。列设置面板的行 testid 是 lt-colrow-<key>，
 *  按 key 找不按文案找（文案与 Select 的 placeholder 重名）。要点的是行内那个
 *  checkbox，点行本身不切勾选（d426 的 toggleColumn 同款）。 */
async function showTriggerColumn(): Promise<void> {
  fireEvent.click(await screen.findByTestId("lt-cols"));
  const panel = await screen.findByTestId("lt-col-panel");
  const row = within(panel).getByTestId("lt-colrow-trigger_source");
  fireEvent.click(within(row).getByRole("checkbox") as HTMLInputElement);
  fireEvent.keyDown(document.body, { key: "Escape" });
  await waitFor(() => {
    const ths = Array.from(document.querySelectorAll(".ant-table-thead th"))
      .map((t) => t.textContent ?? "");
    expect(ths.some((t) => t.includes("触发方式")), "勾了列但表头没出现").toBe(true);
  });
}

describe("D593 前置 报告列表触发方式", () => {
  it("①下拉只有两档，没有「未知」这一项", async () => {
    await renderPage();
    const opts = await triggerOptions();
    expect(opts).toEqual(["手动执行", "定时执行"]);
    // null 那一档不是可选值：它是「加列前跑的，没记过」。
    expect(opts.some((t) => t.includes("未知"))).toBe(false);
  });

  it("②选中后只取回自己那一档，null 两档都筛不到", async () => {
    await renderPage();
    expect(rowCount()).toBe(4);
    await pickTrigger("定时执行");
    await waitFor(() => expect(rowCount()).toBe(1));
    expect(screen.getByText("下单压测C")).toBeTruthy();
  });

  it("③清除筛选后四条全回来", async () => {
    await renderPage();
    await pickTrigger("手动执行");
    await waitFor(() => expect(rowCount()).toBe(2));
    const sel = screen.getByTestId("perf-reports-trigger");
    // antd 的 allowClear 清空钮：有值时挂 .ant-select-clear，**mousedown** 才触发
    // onChange(undefined)（api.test.tsx:1974 同款——click 在 rc-select 上不清）。
    const clear = sel.querySelector(".ant-select-clear");
    expect(clear, "allowClear 的清空钮没渲染出来").not.toBeNull();
    fireEvent.mouseDown(clear as Element);
    await waitFor(() => expect(rowCount()).toBe(4));
  });

  it("④列渲染：null 画哨兵不猜成「手动执行」", async () => {
    await renderPage();
    // 触发方式列默认收起，先从列设置勾回来（藏 ≠ 删）。
    await showTriggerColumn();
    const rows = Array.from(document.querySelectorAll(".ant-table-tbody tr.ant-table-row"));
    const text = rows.map((r) => r.textContent ?? "").join("|");
    expect(text).toContain("手动执行");
    expect(text).toContain("定时执行");
    // 哨兵：未知那一格是 NO_DATA 的占位符（全站统一），不是「手动执行」。
    // 这里只钉「不能把未知折成手动」这一件事，不钉哨兵字形本身（那是 numfmt 的门）。
    const manualCount = (text.match(/手动执行/g) ?? []).length;
    expect(manualCount).toBe(2);
  });

  // ⑥ 这条钉的是「下推」本身：筛选值必须**出现在请求 URL 上**。上面五条测的是页面
  // 行为，而页面行为在服务端筛与客户端筛两种实现下**看起来一样**——没有这条，把 load
  // 改回「拉全量再 filter」测试照样全绿，下推就悄悄退回了。
  it("⑥筛选值真的进了请求参数（不是客户端筛）", async () => {
    await renderPage();
    await pickTrigger("定时执行");
    await waitFor(() => expect(rowCount()).toBe(1));
    const calls = (global.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0]))
      .filter((u) => u.includes("/performance-runs?"));
    expect(calls.length, "一次都没发请求？").toBeGreaterThan(0);
    // 最后那次查询必须带 trigger_source=schedule。只看最后一次：前面的调用是
    // 「还没选」时的首屏，本就不该带。
    expect(calls[calls.length - 1]).toContain("trigger_source=schedule");
  });

  it("⑤表头可排序：触发方式这根轴挂了 sorter", async () => {
    await renderPage();
    await showTriggerColumn();
    const ths = Array.from(document.querySelectorAll(".ant-table-thead th"));
    const th = ths.find((t) => (t.textContent ?? "").includes("触发方式"));
    expect(th, "触发方式列没画出来").toBeTruthy();
    // 有 sorter 的 th 带 ant-table-column-has-sorters（antd 加的类）。
    expect(th!.className).toContain("ant-table-column-has-sorters");
  });
});

