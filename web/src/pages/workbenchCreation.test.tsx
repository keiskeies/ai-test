// D612 「我创建的」四桶 + D611 的 ?tab= 下钻落点。
//
// 钉的是四条**容易悄悄退化**的口径：
//   ① ?tab=scenario / ?tab=perf_case 真能把页签切过去（下钻点了不能白点）；
//   ② 值不在四桶里 → 回落第一桶，不报错也不空页（别人给的链接可能过时）；
//   ③ 场景行可点（走真路由 /scene/:id），压测用例行**不可点**（没有那条路由，
//      给了就是点了白点）——这两条是一对，别只钉一半；
//   ④ 页头 desc 必须说清四类之外还有什么没进来（pageCopyVocab 门盯着这句）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import WorkbenchCreationPage from "./workbenchCreation";
import type { WorkbenchCreatedPage } from "../api/workbench";
import { useAuth } from "../auth/store";
import { usePageMeta, resetPageMeta } from "../layout/pageMeta";

// antd 的响应式观察器要 matchMedia，jsdom 没有（桩逐字照 adb/DeviceSelect.test.tsx:13-20）。
// 不补它五条用例全挂在「window.matchMedia is not a function」上——看着像页面坏了，
// 其实与页面无关，别去改页面。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function okData(): WorkbenchCreatedPage {
  return {
    case_total: 3,
    cases: [{ case_id: "c1", case_name: "登录用例", num: 12, priority: "P0",
              created_at: "2026-12-01T02:00:00" }],
    defect_total: 2, defect_total_7d: 1,
    defects: [{ defect_id: "d1", title: "下单超时", num: 7, status: "open",
               created_at: "2026-12-02T02:00:00" }],
    scenario_total: 1,
    scenarios: [{ scenario_id: "s1", scenario_name: "主流程下单",
                  scenario_status: "normal", created_at: "2026-12-03T02:00:00" }],
    perf_case_total: 1,
    perf_cases: [{ case_id: "pc1", case_name: "下单压测",
                   case_status: "normal", created_at: "2026-12-04T02:00:00" }],
    page: 1, size: 20,
  };
}

function stubFetch(): void {
  // 不记录 URL：本页只按桶取一次数，没有「下钻带了什么参数」要断言。留着 lastUrl
  // 而不读它会吃一条 eslint warning，那种噪音会让人习惯性去关规则。
  vi.stubGlobal("fetch", vi.fn(async (): Promise<Response> => {
    return { ok: true, status: 200,
      json: async () => JSON.parse(JSON.stringify(okData())) } as unknown as Response;
  }));
}

function renderAt(initial: string): void {
  render(<MemoryRouter initialEntries={[initial]}><WorkbenchCreationPage /></MemoryRouter>);
}

beforeEach(() => {
  cleanup();
  // zustand 跨用例不复位：上一条用例的页头声明会留在 store 里，让这一条的断言
  // 读到**别人的** desc（pageMeta.ts:35 那个钩子就是为此存在）。
  resetPageMeta();
  stubFetch();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false,
            status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("D612 我创建的四桶", () => {
  it("默认落在功能用例，四个页签都在", async () => {
    renderAt("/workbench/creation");
    await screen.findByTestId("creation-table");
    // 按 role=tab 取而不是 getByText：「功能用例」这个词在页上出现三次（统计块标签、
    // 页签、卡片脚注那句「功能用例只算正常状态…」），getByText 会当场报
    // Found multiple elements。页签是唯一带 role 的那一组，用它才问对了问题。
    const tabs = screen.getAllByRole("tab");
    expect(tabs.map((t) => t.textContent)).toEqual(
      ["功能用例", "缺陷管理", "接口自动化", "性能测试"]);
    // 第一桶的内容在屏上（默认桶 = case）
    expect(screen.getByText("登录用例")).toBeTruthy();
  });

  it("?tab=scenario 真把页签切过去，场景名可点", async () => {
    renderAt("/workbench/creation?tab=scenario");
    const link = await screen.findByTestId("creation-open-scenario-s1");
    await waitFor(() => expect(link.textContent).toBe("主流程下单"));
  });

  it("?tab=perf_case 真把页签切过去；压测用例行**不是**链接", async () => {
    renderAt("/workbench/creation?tab=perf_case");
    const cell = await screen.findByTestId("creation-perf-case-pc1");
    await waitFor(() => expect(cell.textContent).toBe("下单压测"));
    // 这一半和上一条是一对：没有 performance-cases/:id 路由，所以不能给链接。
    expect(screen.queryByTestId(/^creation-open-perf/)).toBeNull();
    expect(cell.tagName).not.toBe("A");
  });

  it("?tab= 值非法时回落第一桶，不报错也不空页", async () => {
    renderAt("/workbench/creation?tab=不存在的桶");
    await screen.findByTestId("creation-table");
    expect(screen.getByText("登录用例")).toBeTruthy();
    expect(screen.queryByTestId("creation-error")).toBeNull();
  });

  it("页头说清四类之外还有什么没进来（不拿资产总数冒充）", async () => {
    renderAt("/workbench/creation");
    await screen.findByTestId("creation-table");
    // 【别用 document.body.textContent 查这句】PageHead 自 2026-11-26 起不再画标题与
    // 说明行（ui/PageHead.tsx:3-7），desc 被登记进 usePageMeta 的 store 交给顶栏面包屑
    // 悬停 —— 它根本不在 DOM 里。查 body 会得到「找不到」，然后有人会以为是页面漏了文案
    // 而往页面上再加一个可见的说明块，那正是那次业主裁定要删掉的东西。
    // meta 是**单个**当前页声明（不是按 path 索引的字典），所以直接取 .desc。
    const desc = usePageMeta.getState().meta?.desc;
    expect(String(desc)).toContain("接口定义");
    expect(String(desc)).toContain("没有创建人列");
    // 旧那句在 D612 之后是假话（确实有四类记创建人），必须已经不在。
    expect(String(desc)).not.toContain("只有这两类真的记创建人");
  });
});

// D844：本页 creator_summary 的标签此前直接画后端 0137 的老叫法（缺陷/场景/压测用例），
// 与同一页页签、工作台分布卡的 MS 八桶名对不上。只换展示名，key 与 mine 读数不变。
describe("D844 创建分布词表对齐 MS 八桶", () => {
  it("creator_summary 七类用 MS 词表；未记创建人的类别仍如实标注", async () => {
    const withSummary = { ...okData(), creator_summary: [
      { key: "functional_case", label: "功能用例", total: 3, mine: 3, mine_week: 1, unrecorded: 0 },
      { key: "defect", label: "缺陷", total: 2, mine: 1, mine_week: 0, unrecorded: 0 },
      { key: "scenario", label: "场景", total: 1, mine: 1, mine_week: 1, unrecorded: 0 },
      { key: "perf_case", label: "压测用例", total: 1, mine: 1, mine_week: 0, unrecorded: 0 },
      { key: "api_definition", label: "接口定义", total: 9, mine: 0, mine_week: 0, unrecorded: 9 },
    ] };
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200,
      json: async () => JSON.parse(JSON.stringify(withSummary)) }) as unknown as Response));
    renderAt("/workbench/creation");
    const box = await screen.findByTestId("creation-creator-summary");
    const labels = Array.from(box.querySelectorAll(".tp-stat-label")).map((n) => n.textContent);
    expect(labels).toContain("缺陷管理");
    expect(labels).toContain("接口自动化");
    expect(labels).toContain("性能测试");
    expect(labels).not.toContain("缺陷");
    expect(labels).not.toContain("场景");
    expect(labels).not.toContain("压测用例");
    // 读数不被词表碰：缺陷 mine=1，接口定义 unrecorded=9 仍写出来
    expect(screen.getByTestId("creation-summary-defect").textContent).toContain("1");
    expect(screen.getByTestId("creation-summary-api_definition").textContent).toContain("未记创建人 9");
  });
});
