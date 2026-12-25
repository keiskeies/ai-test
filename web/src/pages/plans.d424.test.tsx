// D424①② plans.tsx 判据补账（生产代码已落盘、测试块断在上一路 agent 手里，这里补齐）。
// 腿清单（计划 D424 原文 ① 表 + ② 第 2 条）：
// ⑤ 窄档（matchMedia "(max-width: 1439px)" 命中，useNarrowColumns 的读点）只收起裁决过的
//    两列——进度 132 + 计划结束 150，thead 列集做「宽档列集 − 恰好这两列」的**全等**比对，
//    多藏一列少藏一列都红；行锚点（plans-row-* 名称链接 / plans-open-* 打开锚点）两档都在位。
//    宽档是同一条腿的阳性对照：桩一律 matches=false 时这两列必须在场，否则窄档的缺席断言
//    只是「选择器压根没读到」的恒真。全仓现有测试的 matchMedia 桩全是宽档（grep
//    `matches: true` 零命中），窄档注入法本文件自带：按 query 字符串翻开关、render 前翻。
//    （jsdom 无排版引擎——「横向溢出归零」本腿量不出来，计划自己写明要批尾真浏览器量，
//    这里钉的是「收哪两列、只收这两列」的列集裁决，不是布局像素。）
// ⑥ 口径句挪进 ⓘ Tooltip 的三向钉法：**逐字**（字符串从 plans.tsx 源码原样抄，一个标点
//    不重写——历史上守卫字面量从草稿抄翻过车）、**真挪进去**（未 hover 时整页 DOM 里
//    没有这句话，不是原地常驻 + tooltip 里复读一遍）、**hover 才出现**（mouseEnter 后落地）。
// 脚手架照抄 plans.test.tsx（fetch 桩含 /plan-status-batch 批量摘要、tp.listCols.plan 偏好、
// 空树左树）；plans.test.tsx 只读未动。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// 窄档注入：只有 1439 这一条 query 听 narrowMatches 的话（其余 query 恒 false，
// 与全仓既有桩的宽档语义一致）。useNarrowColumns 在 useState 初始化器里**同步**读
// matchMedia，所以翻开关必须发生在 render 之前——这正是「注入法」的全部。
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

import PlansPage from "./plans";
import { useAuth } from "../auth/store";
import type { components } from "../api/schema";

type PlanOut = components["schemas"]["PlanOut"];
type PlanRow = PlanOut & { planned_end?: string | null };

function plan(id: string, over: Partial<PlanRow> = {}): PlanRow {
  return { id, project_id: "p1", name: "计划" + id, description: null, archived: false,
    created_by: null, updated_by: null, created_at: null, updated_at: null, ...over };
}

// p1 带 planned_end（宽档里 plans-planned-end 单元格要有真内容，不是「—」冒充在场）；p2 归档。
const ROWS: PlanRow[] = [
  plan("p1", { name: "结算回归", planned_end: "2026-12-20T18:00:00+08:00" }),
  plan("p2", { name: "老计划", archived: true, planned_end: null }),
];

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const calls: { url: string; method: string }[] = [];

/** 批量摘要桩（同 plans.test.tsx summaryOf 的口径）：total>0 ⇒ 进度列画 Progress 本体，
 *  「plans-progress-p1 在场」才不是在数一个「—」占位。 */
function summaryOf(planId: string): unknown {
  const archived = !!ROWS.find((r) => r.id === planId)?.archived;
  return {
    plan_id: planId, archived, status: archived ? "archived" : "in_progress",
    total: 3, passed: 2, failed: 0, fake_error: 0, cancelled: 0, executed: 2, executing: 0,
    not_executed: 1, pass_rate: 2 / 3, execute_rate: 2 / 3,
    counts: { functional_case: 1, api_case: 2, scenario: 0, ui_case: 0, adb_case: 0, perf_case: 0 },
  };
}

function mockBackend(): void {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    const resp = (status: number, json: unknown) => ({ ok: status < 400, status,
      json: async () => JSON.parse(JSON.stringify(json)) as unknown }) as unknown as Response;
    if (url.includes("/plans?") && method === "GET")
      return resp(200, { items: ROWS, next_cursor: null, total: 137 });
    if (url.includes("/plan-modules/tree") && method === "GET")
      return resp(200, { nodes: [], unassigned_count: 0 });
    if (url.endsWith("/plan-status-batch") && method === "POST") {
      const ids = (JSON.parse(String(init?.body)) as { plan_ids: string[] }).plan_ids;
      return resp(200, { items: ids.map(summaryOf), total: ids.length });
    }
    if (url.includes("/filter-meta") && method === "GET") {
      return resp(200, { view_type: "plan",
        fields: [{ field: "name", label: "计划名称", kind: "text",
          ops: ["CONTAINS", "EQUALS"] }],
        supported_view_types: ["plan"], unavailable: {} });
    }
    if (url.includes("/saved-views") && method === "GET") return resp(200, []);
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

// vitest 无 globals ⇒ RTL 自动 cleanup 不注册（plans.test.tsx:227 同款说明）。
afterEach(cleanup);
beforeEach(() => {
  cleanup();
  narrowMatches = false; // 每条腿默认宽档，防上一条的窄档翻牌串场
  localStorage.clear();
  // 「全不隐藏」偏好（plans.test.tsx:234 同法）：列集只由 narrowCols 决定，
  // 列设置偏好的变量从等式里消掉，thead 全等比对的差异就只剩窄档门一处。
  localStorage.setItem("tp.listCols.plan", JSON.stringify({ hidden: [] }));
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

async function renderSettled(): Promise<void> {
  render(<MemoryRouter><PlansPage /></MemoryRouter>);
  await waitFor(() => expect(
    document.querySelectorAll("a[data-testid^='plans-row-']").length).toBe(2));
  // 批量摘要落地后才比列集：进度/通过率格从「—」换成真身，缺席断言才在数列门不是数加载态
  await waitFor(() => expect(calls.some((c) =>
    c.url.endsWith("/plan-status-batch"))).toBe(true));
  await screen.findByTestId("plans-passrate-p1");
}

/** 表头列题数组（th 顺序）。空 th（勾选列）保留——它在两档都对称存在，剔掉反而挡全等比对。 */
function theadTitles(): string[] {
  const thead = document.querySelector(".ant-table-thead");
  expect(thead).not.toBeNull(); // 阳性对照：thead 读得到，「列不在」不是读错了容器
  return [...(thead as Element).querySelectorAll("th")].map((n) => (n.textContent ?? "").trim());
}

describe("D424① 窄档收列：只收「进度 + 计划结束」，其余列与行锚点一列不动", () => {
  it("宽档（桩 matches=false）：进度/计划结束都在场——窄档缺席断言的阳性对照", async () => {
    mockBackend();
    await renderSettled();
    const titles = theadTitles();
    expect(titles).toContain("测试进度");
    expect(titles).toContain("计划结束");
    expect(screen.getByTestId("plans-progress-p1")).not.toBeNull(); // Progress 本体（summary total=3）
    // p1 的 planned_end 有真值：单元格内容是时刻不是「—」。
    // getAllBy：planned_end/stage/owner 这几列的渲染器给每行盖**同一个**静态 testid
    // （不同于 plans-progress-{id} 嵌了行 id），两行 = 两个同名节点。既有缺陷口径见回报。
    const ends = screen.getAllByTestId("plans-planned-end");
    expect(ends.some((n) => (n.textContent ?? "").includes("2026-12-20"))).toBe(true);
  });

  it("窄档（matchMedia 命中 1439）：thead 全等 = 宽档列集 − 恰好「进度」「计划结束」两列；行锚点原样", async () => {
    mockBackend();
    // 先取宽档列集（同桩同偏好，唯一变量是 narrowMatches）
    await renderSettled();
    const wide = theadTitles();
    cleanup();

    narrowMatches = true; // render 前翻牌：hook 在 useState 初始化器里同步读
    mockBackend();
    await renderSettled();
    const narrow = theadTitles();
    // 全等比对：不是「这两列不见了」的单向缺席断言——多收一列（比如顺手收了通过率）也红
    expect(narrow).toEqual(wide.filter((t) => t !== "测试进度" && t !== "计划结束"));
    expect(narrow).not.toContain("测试进度");
    expect(narrow).not.toContain("计划结束");
    expect(document.querySelector("[data-testid='plans-progress-p1']")).toBeNull();
    expect(document.querySelector("[data-testid='plans-planned-end']")).toBeNull();
    // 结论轴两列（裁决原文点名不收的）在场：状态/通过率
    expect(narrow).toContain("状态");
    expect(narrow).toContain("通过率");
    // 「其余锚点不动」：名称链接与打开锚点在窄档照常渲染（plans 页没有 run-detail，
    // 它的对应物是这两个；计划Floor原文的 run-detail 属 runs 页，见回报差口）
    expect(screen.getByTestId("plans-row-p1")).not.toBeNull();
    expect(screen.getByTestId("plans-open-p1")).not.toBeNull();
  });
});

describe("D424② 口径句挪进 ⓘ Tooltip：逐字、真挪、hover 才出现", () => {
  // 从 plans.tsx:1052 源码**原样**抄的句子（node 正则抽取，非凭记忆重写）。
  const CALIBER = "「归档」是终态列（无反归档）；状态/进度/通过率/用例数为当前页一次批量现算"
    + "（与详情页同源，空计划的 0/0 画「—」而非 0%）。";

  it("未 hover 时整页 DOM 没有这句话；mouseEnter 后逐字落地；把手常驻可见（testid + 「口径」二字）", async () => {
    mockBackend();
    await renderSettled();
    const tip = screen.getByTestId("plans-caliber-tip");
    // 把手本体：不是隐形锚点——「口径」二字常驻（业主裁定收进 tooltip 的是句子，不是入口）
    expect(tip.textContent).toContain("口径");
    // 真挪进去（不是原地常驻 + tooltip 复读）：hover 前这句话在整页 DOM 里一处都没有
    expect(document.body.textContent).not.toContain(CALIBER);
    // antd Tooltip mouseEnterDelay 0.1s，findByText 的轮询窗覆盖（DebugPanel.test.tsx 同法）
    fireEvent.mouseEnter(tip);
    const bubble = await screen.findByText(CALIBER); // 逐字整句 toBe 级匹配，多一码少一码都红
    // 气泡里就这一个文本节点：不是「句子被拆进两个组件各说一半」
    expect(bubble.textContent).toBe(CALIBER);
  });
});
