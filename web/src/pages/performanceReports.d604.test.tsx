// D604：/performance-reports 的排序轴与起止时刻两列。
// jsdom 不排版、也不跑真后端，所以钉的是**可判定的代理面**：
// ① 点表头排序 ⇒ 请求带上 sort_field/sort_order（服务端排序，不是客户端排）；
// ② 再点一次换方向 ⇒ 参数跟着换（ascend ⇄ descend）；
// ③ 取消排序 ⇒ 参数消失，回到后端默认序（不传 sort_field）；
// ④ 起止时刻两列默认收起，勾回来后表头出现且 null 画哨兵不画 created_at；
// ⑤ 首屏 th 仍 ≤8（新增两列不许顶破 product.contract 的硬尺）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// useNarrowColumns 在 useState 初始化器里同步读 matchMedia ⇒ 必须在 render 前定义。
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
    created_at: "2026-12-20T10:00:00Z",
    // 起止时刻：r1 有、r2 没有（加列前跑的），两态一起摆出来。
    started_at: id === "r1" ? "2026-12-20T10:00:05Z" : null,
    ended_at: id === "r1" ? "2026-12-20T10:00:17Z" : null,
    samples: [], ...over };
}

const ROWS: PerfRun[] = [run("r1"), run("r2")];

/** 记下每次请求的 URL，供断言排序参数。 */
const seen: string[] = [];

function mockBackend(): void {
  seen.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/performance-runs?")) {
      seen.push(url);
      return {
        ok: true, status: 200,
        json: async () => JSON.parse(JSON.stringify({ items: ROWS, next_cursor: null })),
      } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

function lastRunUrl(): URL {
  const u = seen.filter((s) => s.includes("/performance-runs?")).pop();
  if (!u) throw new Error("没抓到 /performance-runs 请求：装载路径变了，本例断言面失效");
  return new URL(u, "http://localhost");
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

function thTexts(): string[] {
  return Array.from(document.querySelectorAll(".ant-table-thead th"))
    .map((n) => (n.textContent ?? "").trim());
}

/** 点某一列的表头排序区（antd 把点击热区包在 th 里的 .ant-table-column-sorters 上）。 */
async function clickSorter(title: string): Promise<void> {
  const th = Array.from(document.querySelectorAll(".ant-table-thead th"))
    .find((n) => (n.textContent ?? "").includes(title));
  if (!th) throw new Error("表头找不到「" + title + "」：当前表头 = " + thTexts().join(" | "));
  const hot = th.querySelector(".ant-table-column-sorters") ?? th;
  fireEvent.click(hot);
}

async function toggleColumn(key: string): Promise<void> {
  fireEvent.click(await screen.findByTestId("lt-cols"));
  const panel = await screen.findByTestId("lt-col-panel");
  const row = within(panel).getByTestId("lt-colrow-" + key);
  fireEvent.click(within(row).getByRole("checkbox") as HTMLInputElement);
}

describe("D604 报告列表：排序轴与起止时刻", () => {
  it("①不排序时不带 sort_field，沿用后端默认序", async () => {
    await renderPage();
    const q = lastRunUrl();
    expect(q.searchParams.get("sort_field")).toBeNull();
    expect(q.searchParams.get("sort_order")).toBeNull();
  });

  it("②点表头 ⇒ 带 ascend 重拉；再点 ⇒ 换 descend", async () => {
    await renderPage();
    await clickSorter("TPS");
    await waitFor(() => expect(lastRunUrl().searchParams.get("sort_field")).toBe("rps"));
    expect(lastRunUrl().searchParams.get("sort_order")).toBe("ascend");
    await clickSorter("TPS");
    await waitFor(() => expect(lastRunUrl().searchParams.get("sort_order")).toBe("descend"));
    expect(lastRunUrl().searchParams.get("sort_field")).toBe("rps");
  });

  it("③换轴时必须丢旧游标（旧游标配新轴会被后端挡 400）", async () => {
    await renderPage();
    await clickSorter("TPS");
    await waitFor(() => expect(lastRunUrl().searchParams.get("sort_field")).toBe("rps"));
    // 首屏 size=200 且两行没分页，所以游标本就是空；这里钉的是「参数里不带 cursor 值」。
    expect(lastRunUrl().searchParams.get("cursor")).toBeNull();
    // 换轴换一根**首屏就在**的列：D911 对齐 MS 后响应(s) avg_ms 首屏可见；P95 已默认收起。
    await clickSorter("响应(s)");
    await waitFor(() => expect(lastRunUrl().searchParams.get("sort_field")).toBe("avg_ms"));
    expect(lastRunUrl().searchParams.get("cursor")).toBeNull();
  });

  it("④第三次点击取消排序 ⇒ 参数消失，回到默认序", async () => {
    await renderPage();
    await clickSorter("TPS");
    await waitFor(() => expect(lastRunUrl().searchParams.get("sort_field")).toBe("rps"));
    // antd 的三态循环：无 → ascend → descend → 无。所以取消是**第三次**点击，
    // 少点一次就是「以为取消了其实换了方向」——那种 bug 在表头上看不出来。
    await clickSorter("TPS");
    await waitFor(() => expect(lastRunUrl().searchParams.get("sort_order")).toBe("descend"));
    await clickSorter("TPS");
    await waitFor(() => expect(lastRunUrl().searchParams.get("sort_field")).toBeNull());
  });

  it("⑤起止时刻两列默认收起，勾回来表头出现且 null 画哨兵", async () => {
    await renderPage();
    // 默认收起：首屏不该有这两根（否则顶破 ≤8 的门）。
    expect(thTexts()).not.toContain("开始时间");
    expect(thTexts()).not.toContain("结束时间");
    await toggleColumn("started_at");
    await waitFor(() => expect(thTexts()).toContain("开始时间"));
    await toggleColumn("ended_at");
    await waitFor(() => expect(thTexts()).toContain("结束时间"));
    // 两态都要在场且各画各的：r1 有值（画真时刻），r2 是 null（画哨兵 NO_DATA）。
    //
    // 取格按**表头下标对齐**而不是硬算偏移：td 比 th 多一根（勾选列没有表头文案，
    // 但它是第一根 td），硬算 1 迟早会被下一次改列顺序悄悄改掉。
    const body = document.querySelector(".ant-table-tbody") as HTMLElement;
    const rows = Array.from(body.querySelectorAll("tr.ant-table-row"));
    expect(rows.length).toBe(ROWS.length);
    // 取格用**th 下标直接索引 td**：antd 的 th 与 td 一一对应，勾选列在两侧都占一格
    // （th 侧是 SelectScopeTitle 节点、td 侧是复选框，两者都没有文案）。
    // 这里踩过两次：先写 tds[i+1]（多偏一根，取到下一列），再写「过滤空 td 后取第 i 个」
    // （操作列有文案、过滤不掉，少一根照样偏）。同下标才是对齐的那把尺。
    const cellByHead = (row: Element, title: string): string => {
      const heads = Array.from(document.querySelectorAll(".ant-table-thead th"));
      const i = heads.findIndex((n) => (n.textContent ?? "").trim() === title);
      if (i < 0) throw new Error("表头里没有「" + title + "」");
      const tds = Array.from(row.querySelectorAll("td"));
      return (tds[i]?.textContent ?? "").trim();
    };
    // 时刻按**显示时区**算而不是原样的 UTC 串：fmtTime 走 DISPLAY_TZ（东八区），
    // 10:00:05Z 画出来是 18:00:05。拿 UTC 串去比会永远不等——那是断言写错，不是代码错。
    expect(cellByHead(rows[0], "开始时间")).toContain("18:00:05");
    expect(cellByHead(rows[0], "结束时间")).toContain("18:00:17");
    expect(cellByHead(rows[1], "开始时间")).toBe("-");   // null 画哨兵，不拿 created_at 顶替
  });

  it("⑥首屏 th 数仍 ≤8（新增两列不顶破硬尺）", async () => {
    await renderPage();
    expect(document.querySelectorAll(".ant-table-thead th").length).toBeLessThanOrEqual(8);
  });
});

