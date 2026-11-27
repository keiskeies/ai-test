// 工作台面板（D324）组件测试：/workbench-panels 与 /plans mock，只验「数据 → 展示」映射。
// 另一边的 /workbench-stats 五张统计卡在 workbench.test.tsx 测；本文件专测下方五块面板：
// 人员概览 / 接口覆盖率 / 缺陷处理人统计 / 计划概览 / 接口变更。
//
// 诚实条款（与统计区同一把尺，逐条对后端 panels.py）：
//  - 段 ok=false 画「该模块暂不可用：缺哪一位」，不画 0。
//  - 覆盖率 def_total=0 → cover_rate=null → 画「—」不画 0%；def_total>0 画百分比 + 明细。
//  - 缺陷处理人未指派组画「未指派」，不是空串。
//  - 接口变更只画时间不画作者（has_editor_column=false）。
//  - 接口变更/处理人 total 与列表长度分账：截断时写「另有 N 条未列出」，不拿列表长度冒充总数。
//  - 计划概览单计划面板：不选 → no_plan 说明条；选了 → 带 plan_id 重新请求。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

// antd 的响应式观察器要用 matchMedia，jsdom 没有（每个测试文件自己补）
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import WorkbenchPanels, { type Panels } from "./workbenchPanels";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约回归", description: null, status: "normal", my_role: "MEMBER" };

const OK_STATE = { ok: true, reason: null, detail: null };
// 完全空的响应：五段全 ok、空值、覆盖率 null —— 钉「诚实空态」
function makePanels(over: Partial<Panels> = {}): Panels {
  return {
    project_id: "p1",
    window: { days: 7, since: "2026-11-09T16:00:00", until: "2026-11-16T02:00:00" },
    staff_overview: {
      state: OK_STATE, rows: [], member_total: 1,
      created_types: [], owned_types: [], created_unavailable_types: [],
    },
    api_coverage: {
      state: OK_STATE, definition_total: 0, with_cases: 0, in_scenario: 0,
      covered: 0, coverage_rate: null, scenario_ref_hidden: false,
    },
    defect_handlers: {
      state: OK_STATE, rows: [], statuses: ["new", "in_process", "resolved", "rejected", "closed"],
      total_defects: 0, truncated: false,
    },
    plan_overview: {
      state: { ok: false, reason: "no_plan", detail: "单计划面板需要 plan_id" },
      plan_id: null, plan_name: null, status: null, archived: null,
      total: 0, passed: 0, failed: 0, executed: 0, executing: 0,
      pass_rate: null, execute_rate: null, counts: {}, by_executor: [],
    },
    api_changes: {
      state: OK_STATE, items: [], total: 0, limit: 10, has_editor_column: false,
    },
    ...over,
  };
}

const PLANS = { items: [{ id: "pl1", name: "夜间回归", project_id: "p1" }], total: 1, next_cursor: null };

function installMock(body: Panels, planResponse: unknown = PLANS) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/workbench-panels")) {
      return { ok: true, status: 200, json: async () => body };
    }
    if (url.includes("/plans")) {
      return { ok: true, status: 200, json: async () => planResponse };
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

/** 整体 403：client.get 抛 ApiErr（silent 不弹 toast），组件进入 failed 分支。 */
function installMockPanelsFailed() {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/workbench-panels")) {
      return { ok: false, status: 403, json: async () => ({ code: "forbidden", message: "无此项目权限" }) };
    }
    if (url.includes("/plans")) {
      return { ok: true, status: 200, json: async () => PLANS };
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

function renderPage() {
  return render(<MemoryRouter><WorkbenchPanels project={PROJECT} /></MemoryRouter>);
}
/** 验「→ 打开」要真落地：内存路由挂 /plans/:id 探针（workbench.test.tsx 同款套路）。 */
function renderPageWithLanding() {
  return render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<WorkbenchPanels project={PROJECT} />} />
        <Route path="/plans/:id" element={<div data-testid="landed-plan" />} />
      </Routes>
    </MemoryRouter>,
  );
}

/** 打开一个 antd Select（testid 挂在外层，展开靠 .ant-select-selector 的 mousedown，同仓库套路）。 */
function openSelect(testid: string): void {
  fireEvent.mouseDown(screen.getByTestId(testid).querySelector(".ant-select-selector")!);
}
const visibleOptions = () => Array.from(document.querySelectorAll(
  ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")) as HTMLElement[];

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

// ── 空态诚实 ─────────────────────────────────────────────────────────────────

describe("空项目", () => {
  it("五张卡全在、覆盖率画「—」、计划概览给 no_plan 说明（不猜最新一条）", async () => {
    installMock(makePanels());
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-panel-staff")).not.toBeNull());
    expect(screen.getByTestId("wb-panel-coverage").textContent).toContain("-");
    expect(screen.getByTestId("wb-panel-coverage").textContent).not.toContain("0%");
    expect(screen.getByTestId("wb-panel-handlers").textContent).toContain("还没有缺陷");
    expect(screen.getByTestId("wb-panel-plan").textContent).toContain("需要 plan_id");
    expect(screen.getByTestId("wb-panel-changes").textContent).toContain("窗口内没有接口变更");
  });

  it("覆盖率无接口画「—」不画 0%（null→横杠）", async () => {
    installMock(makePanels({
      api_coverage: { state: OK_STATE, definition_total: 0, with_cases: 0, in_scenario: 0,
        covered: 0, coverage_rate: null, scenario_ref_hidden: false },
    }));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-panel-coverage").textContent).toContain("-"));
    expect(screen.getByTestId("wb-panel-coverage").textContent).not.toContain("0%");
  });
});

// ── 数据上屏 ─────────────────────────────────────────────────────────────────

describe("数据面板", () => {
  it("人员概览：成员计数、创建/负责两轴有数、无创建者列的类型点名", async () => {
    installMock(makePanels({
      staff_overview: {
        state: OK_STATE,
        member_total: 2,
        created_types: ["functional_case", "defect", "scenario"],
        owned_types: ["api_definition"],
        created_unavailable_types: ["api_case", "ui_case", "adb_case"],
        rows: [
          { user_id: "u1", user_name: "张三", created: { functional_case: 5, defect: 2 }, owned: { api_definition: 3 }, created_total: 7, owned_total: 3 },
          { user_id: "u2", user_name: "李四", created: {}, owned: {}, created_total: 0, owned_total: 0 },
        ],
      },
    }));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-panel-staff-row-u1")).not.toBeNull());
    const row = screen.getByTestId("wb-panel-staff-row-u1").textContent!;
    expect(row).toContain("张三");
    expect(row).toContain("创建 7");
    expect(row).toContain("负责 3");
    // 分桶明细用词表名词（ASSET_NAME），不是裸键
    expect(row).toContain("功能用例 5");
    expect(row).toContain("缺陷 2");
    expect(screen.getByTestId("wb-panel-staff").textContent).toContain("2 名成员");
    // 与 stats 同款诚实：无创建者列的类型点出来，不许假装有
    expect(screen.getByTestId("wb-panel-staff").textContent).toContain("用例 / UI 用例 / ADB 无创建者列");
    expect(screen.getByTestId("wb-panel-staff").textContent).toContain("负责」轴（接口）");
  });

  it("覆盖率：覆盖 2/2 → 100.0%；场景引用半步计入（被引用也在明细里）", async () => {
    installMock(makePanels({
      api_coverage: { state: OK_STATE, definition_total: 2, with_cases: 1, in_scenario: 1,
        covered: 2, coverage_rate: 1.0, scenario_ref_hidden: false },
    }));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-panel-coverage").textContent).toContain("100.0%"));
    expect(screen.getByTestId("wb-panel-coverage").textContent).toContain("覆盖 2 / 2");
    expect(screen.getByTestId("wb-panel-coverage").textContent).toContain("有用例 1");
    expect(screen.getByTestId("wb-panel-coverage").textContent).toContain("被场景引用 1");
  });

  it("缺陷处理人：未指派组画「未指派」；主状态标签取条数最多状态；total 与列表长度分账", async () => {
    installMock(makePanels({
      defect_handlers: {
        state: OK_STATE,
        rows: [
          { user_id: "", user_name: "未指派", total: 3, open: 2, by_status: { new: 2, closed: 1 } },
          { user_id: "u5", user_name: "王五", total: 2, open: 1, by_status: { in_process: 1, resolved: 1 } },
        ],
        statuses: ["new", "in_process", "resolved", "rejected", "closed", "extra"],
        total_defects: 12, truncated: true,
      },
    }));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-panel-handler-unassigned")).not.toBeNull());
    const un = screen.getByTestId("wb-panel-handler-unassigned").textContent!;
    expect(un).toContain("未指派");
    expect(un).not.toContain(": ''"); // 空串冒充
    // 主状态标签走词表（statusMeta）：条数最多的是 new → 「新建 2」
    expect(un).toContain("新建 2");
    expect(un).toContain("共 3 · 活跃 2");
    // 截断提示（total 与列表长度分账）
    expect(screen.getByTestId("wb-panel-handlers-more").textContent).toContain("另有处理人未列出");
    expect(screen.getByTestId("wb-panel-handlers").textContent).toContain("共 12 条");
  });

  it("接口变更：画时间不画作者（has_editor_column=false）；total 与列表分账写另有", async () => {
    installMock(makePanels({
      api_changes: {
        state: OK_STATE,
        items: [{ id: "d1", name: "支付接口", method: "POST", path: "/pay",
          updated_at: "2026-11-15T10:00:00+00:00", case_count: 2, scenario_count: 1 }],
        total: 47, limit: 10, has_editor_column: false,
      },
    }));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-panel-change-d1")).not.toBeNull());
    const cell = screen.getByTestId("wb-panel-change-d1").textContent!;
    expect(cell).toContain("支付接口");
    expect(cell).toContain("POST");
    expect(cell).toContain("/pay");
    expect(cell).not.toMatch(/作者|unknown|未知/i); // 没有列——不冒充有
    expect(cell).toContain("2 用例 · 1 场景引用");
    // 分账（47 - 1 = 46）
    expect(screen.getByTestId("wb-panel-changes-more").textContent).toContain("另有 46 条未列出");
  });

  it("计划概览：选一个计划 → 带 plan_id 重发请求，显示进度 + 按执行人分组", async () => {
    installMock(
      makePanels({
        plan_overview: {
          state: { ok: true, reason: null, detail: null },
          plan_id: "pl1", plan_name: "夜间回归", status: "in_progress", archived: false,
          total: 8, passed: 5, failed: 1, executed: 6, executing: 0,
          pass_rate: 5 / 8, execute_rate: 6 / 8,
          counts: { api_case: 8 },
          by_executor: [
            { user_id: "u1", user_name: "张三", total: 6 },
            { user_id: "", user_name: "未指派", total: 2 },
          ],
        },
      }),
      PLANS,
    );
    renderPageWithLanding();
    await waitFor(() => expect(screen.getByTestId("wb-panel-plan-select")).not.toBeNull());
    openSelect("wb-panel-plan-select");
    await waitFor(() => expect(visibleOptions().some((o) => (o.textContent ?? "").includes("夜间回归"))).toBe(true));
    fireEvent.click(visibleOptions().find((o) => (o.textContent ?? "").includes("夜间回归"))!);
    // 选中后应带 plan_id 重发（fetch 里 /workbench-panels 二次出现带 plan_id）
    await waitFor(() => expect(screen.getByTestId("wb-panel-plan-name").textContent).toContain("夜间回归"));
    const calls = (global.fetch as unknown as { mock: { calls: unknown[][] } })
      .mock.calls.map((c) => String(c[0]));
    expect(calls.some((u) => u.includes("/workbench-panels") && u.includes("plan_id=pl1"))).toBe(true);
    // 状态走词表（显示态 in_progress → 进行中）
    expect(screen.getByTestId("wb-panel-plan").textContent).toContain("进行中");
    // 执行人分组（未指派组画「未指派」）
    expect(screen.getByTestId("wb-panel-plan-ex-u1").textContent).toContain("张三 6");
    expect(screen.getByTestId("wb-panel-plan-ex-unassigned").textContent).toContain("未指派 2");
    // 点计划名跳详情
    fireEvent.click(screen.getByTestId("wb-panel-plan-name"));
    await waitFor(() => expect(screen.getByTestId("landed-plan")).not.toBeNull());
  });
});

// ── 逐段降级 ─────────────────────────────────────────────────────────────────

describe("逐段降级（缺内容位只让它自己 ok=false）", () => {
  it("缺陷段 no_perm：面板还在、其余段出数、缺陷段画说明条不画 0", async () => {
    installMock(makePanels({
      defect_handlers: {
        state: { ok: false, reason: "no_perm", detail: "缺少权限位 defect:defect:read" },
        rows: [], statuses: [], total_defects: 0, truncated: false,
      },
    }));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-panel-handlers").textContent).toContain("缺少权限位 defect:defect:read"));
    expect(screen.getByTestId("wb-panel-handlers").textContent).not.toContain("还没有缺陷"); // 不是空态冒充
    // 其余段照常
    expect(screen.getByTestId("wb-panel-staff")).not.toBeNull();
    expect(screen.getByTestId("wb-panel-changes")).not.toBeNull();
  });

  it("接口段 no_perm：覆盖率段画说明条不画 0/—（区分「没权限」与「没数据」）", async () => {
    installMock(makePanels({
      api_coverage: {
        state: { ok: false, reason: "no_perm", detail: "缺少权限位 api:def:read" },
        definition_total: 0, with_cases: 0, in_scenario: 0, covered: 0,
        coverage_rate: null, scenario_ref_hidden: false,
      },
      api_changes: {
        state: { ok: false, reason: "no_perm", detail: "缺少权限位 api:def:read" },
        items: [], total: 0, limit: 10, has_editor_column: false,
      },
    }));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-panel-coverage").textContent).toContain("缺少权限位 api:def:read"));
    expect(screen.getByTestId("wb-panel-changes").textContent).toContain("缺少权限位 api:def:read");
    expect(screen.getByTestId("wb-panel-coverage").textContent).not.toContain("-");
  });

  it("计划段 not_found：画「该计划不存在」而非 0 进度", async () => {
    installMock(makePanels({
      plan_overview: {
        state: { ok: false, reason: "not_found", detail: "该计划在本项目内不存在" },
        plan_id: "missing", plan_name: null, status: null, archived: null,
        total: 0, passed: 0, failed: 0, executed: 0, executing: 0,
        pass_rate: null, execute_rate: null, counts: {}, by_executor: [],
      },
    }), { items: [], total: 0, next_cursor: null });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-panel-plan").textContent).toContain("该计划在本项目内不存在"));
    expect(screen.getByTestId("wb-panel-plan").textContent).not.toContain("空计划");
  });
});

// ── 请求失败 ─────────────────────────────────────────────────────────────────

describe("请求失败", () => {
  it("整体 403：面板区给「未加载」说明条，不画假零", async () => {
    installMockPanelsFailed();
    renderPage();
    const fail = await screen.findByTestId("wb-panels-failed");
    expect(fail.textContent).toContain("面板未加载");
    expect(fail.textContent).toContain("不是 0");
  });
});
