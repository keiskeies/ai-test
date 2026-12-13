/**
 * L-4 落地即定位：`CaseList` 这一侧的接线。
 *
 * 判断本身（认哪一行、什么时候可以说「没找到」、翻页只做一次）在
 * `shared/deepLink.test.tsx` 里用 renderHook 钉死了。这里只钉**接线**——
 * 那些只有真渲染一张表才看得见的事：
 * ① 高亮落在 `<tr>` 上（`rowClassName` 接没接对，接错就是一片白）；
 * ② 带来的用例在第 2 页时，表真的翻到第 2 页（onHit → setTablePage → antd 分页
 *    这条链断在任何一环，用户看到的都是「我点了打开，列表停在第 1 页」）；
 * ③ 没找到时那条横幅的话是准的，并且给了一个真把手；
 * ④ 不带定位意图时什么都没多出来（这条是回归护栏：面板此前没有定位概念，
 *    新代码不许给它加一个「常在的横幅」）。
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import CaseList from "./CaseList";
import type { ApiDef, CaseRow } from "./api";

const DEF: ApiDef = {
  id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "GET",
  path: "/order", status: "complete", version: 1,
  owner_id: null, project_public: true,
  request: { method: "GET", url: "https://x.test/order" } as never,
};

/** 一页 10 行（TABLE_PAGE_SIZE），所以 12 行 = 两页，第 11 行天然在第 2 页。 */
function row(i: number): CaseRow {
  return {
    id: "c" + i, project_id: "p1", definition_id: "d1", name: "用例 " + i, priority: "P1",
    request: null, assertions: [], dataset_id: null, sort: i, status: "normal",
    effective_request: { method: "GET", url: "https://x.test/order" } as never,
    extractors: [], version_id: null, version_name: null,
    owner_id: null, owner_name: null,
    created_at: "2026-12-01T03:24:00+00:00", updated_at: "2026-12-02T03:24:00+00:00",
    last_run_status: null, last_run_id: null, last_run_at: null,
    pass_total: 0, pass_passed: 0, pass_rate: null,
  };
}

function mockBackend(rows: CaseRow[]): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    return { ok: true, status: 200,
      json: async () => (url.includes("/api-cases?")
        ? { items: rows, next_cursor: null } : { items: [], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

function renderList(locateCaseId?: string | null): void {
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={DEF} envId={null} perms={["*"]} locateCaseId={locateCaseId} />
    </ConfigProvider>,
  );
}

/** 落地信号：等表体出现行。不能用 findByTestId("case-row") —— 那是**每行都有**的
 * testid（CaseList.tsx:864），多行时 RTL 直接报「Found multiple elements」。 */
const rowsLoaded = async (): Promise<void> => {
  await waitFor(() => expect(document.querySelectorAll(DATA_ROWS).length).toBeGreaterThan(0));
};

// antd 在 tbody 里还画一根隐藏的 `ant-table-measure-row`（tableLayout=fixed + scroll.x
// 的测量行，`src/ui/visual.contract.test.ts` 量的正是它）。所有「数行」的断言都用这一个
// 选择器：拿 `tbody tr` 会把量尺行算进去，两条腿一起变成假失败。
const DATA_ROWS = "tbody tr[data-row-id]";
const rowEl = (id: string): HTMLElement | null => document.querySelector(`tr[data-row-id="${id}"]`);
const highlighted = (): string[] => [...document.querySelectorAll("tr.tp-row-hit")]
  .map((tr) => tr.getAttribute("data-row-id") ?? "?");

beforeEach(() => { cleanup(); localStorage.clear(); vi.restoreAllMocks(); });

describe("L-4 用例列表的落地定位", () => {
  it("带的用例在第 1 页 → 只标那一行，不翻页、不弹横幅", async () => {
    mockBackend(Array.from({ length: 12 }, (_, i) => row(i + 1)));
    renderList("c2");
    await rowsLoaded();
    await waitFor(() => expect(highlighted()).toEqual(["c2"]));
    expect(rowEl("c2")?.className).toContain("tp-row-hit");
    expect(rowEl("c1")?.className).not.toContain("tp-row-hit");
    expect(screen.queryByTestId("case-deeplink-miss")).toBeNull();
    // 没翻页：第 1 页仍是第 1 页（页码控件的当前页 = 1）
    expect(document.querySelector(".ant-pagination-item-active")?.textContent).toBe("1");
  });

  it("带的用例在第 2 页 → 表自动翻过去并标出它（这条链断一环就是「点了打开但没找到」）", async () => {
    mockBackend(Array.from({ length: 12 }, (_, i) => row(i + 1)));
    renderList("c11");
    await rowsLoaded();
    await waitFor(() => expect(highlighted()).toEqual(["c11"]));
    expect(document.querySelector(".ant-pagination-item-active")?.textContent).toBe("2");
    // 第 2 页只画 c11、c12：第 1 页那 10 行必须真的不在屏上
    // （高亮留在已经不画的行上，等于指着一个看不见的东西说「已标出」）
    expect([...document.querySelectorAll(DATA_ROWS)].map((t) => t.getAttribute("data-row-id")))
      .toEqual(["c11", "c12"]);
  });

  it("带的用例不在这一批里 → 说一句准话，并给一个真把手（不静默、也不假高亮）", async () => {
    mockBackend(Array.from({ length: 3 }, (_, i) => row(i + 1)));
    renderList("c999");
    await rowsLoaded();
    const banner = await screen.findByTestId("case-deeplink-miss");
    expect(highlighted()).toEqual([]);
    // 话要交代「为什么可能没有」和「下一步去哪」：只说「没找到」等于把人赶回原路
    const text = banner.textContent ?? "";
    expect(text).toContain("跳转带来的那条用例不在这一批列表里");
    expect(text).toContain("接口用例");
    // 指针话指着的必须是真存在的页（来源页确实有关键词框，见 ApiCaseView.tsx:223）
    expect(text).toContain("按名字搜");
  });

  it("没带定位意图 → 一块横幅都不画、一行都不高亮（面板此前没有定位概念，别加个常在的）", async () => {
    mockBackend(Array.from({ length: 3 }, (_, i) => row(i + 1)));
    renderList();
    await rowsLoaded();
    expect(screen.queryByTestId("case-deeplink-miss")).toBeNull();
    expect(highlighted()).toEqual([]);
    // 带 null 与不带 prop 必须同形（api.tsx 非深链路径传的就是 null）
    cleanup();
    mockBackend(Array.from({ length: 3 }, (_, i) => row(i + 1)));
    renderList(null);
    await rowsLoaded();
    expect(screen.queryByTestId("case-deeplink-miss")).toBeNull();
    expect(highlighted()).toEqual([]);
  });

  it("列表空着时不判「没找到」：那时只有空态在说话，不许两句同时出现", async () => {
    mockBackend([]);
    renderList("c1");
    await screen.findByTestId("case-panel");
    // 空态在（「还没有用例」），miss 横幅不在 —— 两句同时出现就是两套口径
    const empty = document.querySelector(".tp-empty");
    expect(empty?.textContent).toContain("还没有用例");
    expect(screen.queryByTestId("case-deeplink-miss")).toBeNull();
  });

  it("每一行都带 data-row-id 锚（缺了它，hook 的 scrollIntoView 会在 jsdom 里静默空转）", async () => {
    // 这条是补上面几条测不到的洞：useRowDeepLink 靠 `[data-row-id=…]` 找节点，
    // 找不到时是 `?.` 直接跳过 —— 选择器写错、onRow 被删，都**不会**让任何断言变红，
    // 表现是「测试全绿、真浏览器里不滚动」。所以锚本身必须钉在 DOM 上。
    mockBackend(Array.from({ length: 3 }, (_, i) => row(i + 1)));
    renderList("c2");
    await rowsLoaded();
    await waitFor(() => expect(highlighted()).toEqual(["c2"]));
    const anchors = [...document.querySelectorAll(DATA_ROWS)].map((tr) => tr.getAttribute("data-row-id"));
    expect(anchors).toEqual(["c1", "c2", "c3"]);
    // 高亮的那个节点，必须就是选择器能命中的那个节点（两边写错任何一边都会在这里红）
    expect(document.querySelector('[data-row-id="c2"]')).toBe(rowEl("c2"));
  });
});
