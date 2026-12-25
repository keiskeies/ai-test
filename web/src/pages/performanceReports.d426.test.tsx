// D426：/performance-reports 首屏列集与列设置（硬尺：可见列含勾选/操作 ≤8、横向溢出 0）。
// jsdom 无排版引擎——「溢出归零」量不出像素，本文件钉的是可判定的代理面：
// ① 默认可见列**全等**比对（6 数据列 + 勾选列 + 操作列 = 8 根 th，藏哪列多藏哪列都红）；
// ② 列设置（ColumnSettingsPopover，testid 与 ListToolbar 同源）勾回一根默认收起的列：
//    表头出现 + 表宽差值恰是该列声明宽（scroll.x 现算的回归面，同 runs.d425 藏列腿）；
// ③ 窄档（max-width:1439 命中）只裁决让位响应(s) 与执行时长两列，宽档是阳性对照；
// ④ CSV 导出口径不随可见列漂：列全收起时导出仍含全部 15 个表头（P99/并发/实际秒在列）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// 窄档注入（plans.d424.test.tsx 同法）：只有 1439 这条 query 听 narrowMatches 的话。
// useNarrowColumns 在 useState 初始化器里同步读 matchMedia ⇒ 翻开关必须在 render 前。
let narrowMatches = false;
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: q === "(max-width: 1439px)" ? narrowMatches : false,
    media: q, onchange: null,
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

const ROWS: PerfRun[] = [run("r1"), run("r2", { status: "failed" })];

function mockBackend(): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/performance-runs?")) {
      return {
        ok: true, status: 200,
        json: async () => JSON.parse(JSON.stringify({ items: ROWS, next_cursor: null })),
      } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

// vitest 无 globals ⇒ RTL 自动 cleanup 不注册（plans.d424.test.tsx 同款说明）。
afterEach(cleanup);
beforeEach(() => {
  cleanup();
  narrowMatches = false;
  localStorage.clear(); // 「从没设过列偏好」——defaultHidden 分支才是被测面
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

/** 表头文案（勾选列无文案，操作列自 2026-12-20 对位 MS 起有标题「操作」）。 */
function thTexts(): string[] {
  return Array.from(document.querySelectorAll(".ant-table-thead th"))
    .map((n) => (n.textContent ?? "").trim());
}

/** 点列设置面板里某一格的勾选框（面板 testid 与 ListToolbar 同源，helper 抄 runs.d425）。 */
async function toggleColumn(key: string): Promise<void> {
  fireEvent.click(await screen.findByTestId("lt-cols"));
  const panel = await screen.findByTestId("lt-col-panel");
  const row = within(panel).getByTestId("lt-colrow-" + key);
  fireEvent.click(within(row).getByRole("checkbox") as HTMLInputElement);
}

function tableWidth(): number {
  const el = document.querySelector(".ant-table-content table") as HTMLElement | null;
  if (!el) throw new Error("找不到 .ant-table-content table：滚动锚点变了，本例断言面失效");
  return Number(el.style.width.replace("px", ""));
}

describe("D426 性能报告列表：首屏列集 ≤8 / 列设置 / 窄档 / CSV 口径", () => {
  it("默认可见列全等：勾选 + 名称/并发数/响应(s)/TPS/执行时长/状态 + 操作 = 8 根 th", async () => {
    await renderPage();
    // 全等比对（不是逐个 not.toContain）：「错误」是「错误率」的子串，逐字包含尺
    // 在错误率在场时根本测不出「错误」列有没有漏藏；只比非空表头，一次定死列集。
    // D911：按 MeterSphere 性能报告列表的相对列序取 6 个数据列（MS 11 列 → 本站 ≤8 门）。
    expect(thTexts().filter(Boolean)).toEqual(["名称", "并发数", "响应(s)", "TPS", "执行时长", "状态", "操作"]);
    // 勾选列 + 操作列：合计 8，硬尺上限。
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(8);
    // 收起列在列设置里勾得回来（藏 ≠ 删）：面板行数 = 数据列数。
    // 13 → 15 是 D604 加了开始/结束时刻两根，15 → 16 是 D593 前置加了触发方式一根，
    // 16 → 17 是 0138 加了版本一根（三根都 defaultHidden，所以 th 仍是 8 根）。
    // 17 → 18 是 D717 加「创建人」一根（defaultHidden，th 仍是 8 根）。
    // 这条数不是魔数：它由 performanceReports.tsx 的 PERF_REPORT_COL_CHOICES 条数决定，
    // 加一根可配列就必须同步这里——不同步就是「面板里少了一根」的假把手。
    // 也就是说本条红了的第一件事是去数 PERF_REPORT_COL_CHOICES，而不是改这里的数字。
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    expect(panel.querySelectorAll("[data-testid^='lt-colrow-']")).toHaveLength(18);
  });

  it("勾回「总请求」：表头出现且表宽差值恰是其声明宽（scroll.x 现算，不写死）", async () => {
    // 差值不写字面量：从 performanceReports.tsx 源码抠 width（runs.d425 同法），改宽不必改测试。
    const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "performanceReports.tsx"), "utf8");
    const m = /key: "total_requests"[^}]*?width: (\d+)/.exec(src);
    if (!m) throw new Error("performanceReports.tsx 里找不到总请求列的 width——本例抠法得同步改");
    const declared = Number(m[1]);
    await renderPage();
    const before = tableWidth();
    await toggleColumn("total_requests");
    await waitFor(() => expect(thTexts()).toContain("总请求"));
    expect(tableWidth() - before).toBe(declared);
    // 收回去表宽要还原：只改一边 = 「面板能勾、表宽不动」的假把手。
    await toggleColumn("total_requests");
    await waitFor(() => expect(tableWidth()).toBe(before));
    expect(thTexts().filter(Boolean)).toEqual(["名称", "并发数", "响应(s)", "TPS", "执行时长", "状态", "操作"]);
  });

  it("窄档（1439 命中）只让位响应(s) 与执行时长两根；宽档同腿阳性对照", async () => {
    await renderPage();
    expect(thTexts()).toContain("响应(s)"); // 宽档两列在场，否则窄档的缺席断言是恒真
    expect(thTexts()).toContain("执行时长");
    cleanup();
    narrowMatches = true;
    await renderPage();
    expect(thTexts().filter(Boolean)).toEqual(["名称", "并发数", "TPS", "状态", "操作"]);
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(6);
    // 让位的是列、不是勾：窄档 + 面板里这两根仍在清单且勾着（藏列由裁决做，不偷用户偏好）。
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    for (const k of ["avg_ms", "actual_seconds"]) {
      expect(within(panel).getByTestId("lt-colrow-" + k)).toBeTruthy();
      // D911：这两根在宽档是**默认显示**的（无 defaultHidden），窄档只让位列、
      // 不改用户偏好——面板的勾选框应保持勾着。
      expect((within(panel).getByTestId("lt-colrow-" + k).querySelector("input[type=checkbox]") as HTMLInputElement).checked).toBe(true);
    }
  });

  it("列全收起时导出 CSV 仍是全部 15 列表头：可见列偏好不动导出口径", async () => {
    const blobs: Blob[] = [];
    (URL as { createObjectURL: unknown }).createObjectURL =
      vi.fn((b: Blob) => { blobs.push(b); return "blob:fake"; });
    URL.revokeObjectURL = vi.fn();
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    // 偏好改成「数据列全收起」（挂载时读）：只剩勾选 + 操作两根 th——导出必须不受牵连。
    localStorage.setItem("tp.listCols.perf_report", JSON.stringify({
      // D604：新增的 started_at / ended_at 也在这里收起——「数据列全收起」这句话
      // 得真的全收起，漏一根就是「偏好说收起、表格里还站着」的假把手。
      hidden: ["case_name", "status", "total_requests", "success", "failed", "error",
        "rps", "error_rate", "avg_ms", "p95_ms", "concurrency", "actual_seconds", "created_at",
        "started_at", "ended_at", "trigger_source", "version_name", "created_by"],
    }));
    await renderPage();
    fireEvent.click(document.querySelector('[aria-label="导出 CSV"]') as HTMLElement);
    await waitFor(() => expect(clickSpy).toHaveBeenCalledTimes(1));
    const text = await blobs[0].text();
    const header = text.replace(/^\ufeff/, "").split("\r\n")[0];
    // 15 → 17 是 D604 补的起止时刻两格，17 → 18 是 0138 补的版本一格。
    // 导出口径与可见列无关，所以这条必须跟着源码走。
    expect(header.split(",")).toEqual(["报告ID", "用例", "版本", "结果", "总请求", "成功", "失败", "错误",
      "RPS", "错误率%", "平均ms", "P95ms", "P99ms", "并发", "实际秒", "执行时间",
      "开始时刻", "结束时刻"]);
    clickSpy.mockRestore();
  });
});
