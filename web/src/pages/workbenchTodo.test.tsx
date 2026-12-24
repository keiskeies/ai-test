// 我的待办整页（/workbench/todo）组件测试：fetch 全 mock，验八桶渲染 + 计数同源。
// D614 补六桶（用例/计划/缺陷/接口定义/接口用例/场景）；旧两桶（待我执行/待我评审）回归照钉。
// D710：顶层 8 桶改 MS 名（功能用例/测试计划/用例评审/缺陷管理/接口定义/接口用例/接口自动化/性能测试），
// 「待我执行」收进「功能用例」的子视图；另加 列表/仪表盘 与 「全部项目」下拉。
import { beforeEach, describe, expect, it, vi } from "vitest";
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

import WorkbenchTodoPage from "./workbenchTodo";
import { useAuth } from "../auth/store";
import { resetVersionOptions } from "../shared/versionOptions";

const PROJECT = { id: "p1", name: "履约回归", description: null, status: "normal", my_role: "MEMBER" };

/** 八桶各一行（评审无状态列；计划无状态列；其余带状态）。 */
const TODO_PAGE = {
  my_execution_total: 1,
  my_executions: [{ plan_id: "pl9", plan_name: "夜间回归", link_id: "lk1", case_id: "fc9", case_name: "支付流程", num: 1, priority: "P1" }],
  my_review_total: 1,
  my_reviews: [{ review_id: "rv1", review_name: "退款评审", num: 7 }],
  todo_case_total: 1, todo_cases: [{ case_id: "fc1", case_name: "下单用例", num: 3, case_status: "prepare" }],
  todo_plan_total: 1, todo_plans: [{ plan_id: "pl1", plan_name: "结算回归" }],
  todo_defect_total: 1, todo_defects: [{ defect_id: "df1", title: "登录超时", num: 9, status: "new" }],
  todo_api_def_total: 1, todo_api_defs: [{ definition_id: "ad1", definition_name: "下单接口", status: "draft" }],
  todo_api_case_total: 1, todo_api_cases: [{ case_id: "ac1", case_name: "下单用例", status: "normal" }],
  todo_scenario_total: 1, todo_scenarios: [{ scenario_id: "sc1", scenario_name: "下单场景", status: "normal" }],
  page: 1, size: 20,
};

function mockBackend(projects = [{ id: "p1", name: "履约回归", archived: false, current: true }]) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/workbench-todos")) {
      return { ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(TODO_PAGE)) } as unknown as Response;
    }
    if (url.includes("/workbench-projects")) {
      return { ok: true, status: 200, json: async () => ({ items: projects }) } as unknown as Response;
    }
    if (url.includes("/project-version-options")) {
      return { ok: true, status: 200, json: async () => [] } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

function renderPage() {
  return render(<MemoryRouter><WorkbenchTodoPage /></MemoryRouter>);
}

function clickTab(name: string) {
  // 精确匹配（不用正则子串）：「接口用例」会同时命中「接口定义」的同前缀子串。
  fireEvent.click(screen.getByRole("tab", { name }));
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  resetVersionOptions();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

describe("我的待办整页（D614 八桶 → D710 八桶）", () => {
  it("八桶计数卡都渲染", async () => {
    mockBackend();
    renderPage();
    for (const id of ["todos-total-exec", "todos-total-review", "todos-total-case",
      "todos-total-plan", "todos-total-defect", "todos-total-api-def",
      "todos-total-api-case", "todos-total-scenario"]) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
  });

  it("D710 八页签都在（MS 名），不再有旧顶层「待我执行」", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("todos-total-exec");
    const tabs = screen.getByTestId("todos-tabs");
    for (const label of ["功能用例", "测试计划", "用例评审", "缺陷管理", "接口定义", "接口用例", "接口自动化", "性能测试"]) {
      expect(tabs.textContent).toContain(label);
    }
    expect(screen.queryByRole("tab", { name: /^待我执行/ })).toBeNull();
  });

  it("D805 八桶统计卡用 MS 词表名（与页签同一套叫法）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("todos-total-exec");
    expect(screen.getByTestId("todos-total-case").textContent).toContain("待处理功能用例");
    expect(screen.getByTestId("todos-total-plan").textContent).toContain("待处理测试计划");
    expect(screen.getByTestId("todos-total-defect").textContent).toContain("待处理缺陷管理");
    expect(screen.getByTestId("todos-total-api-def").textContent).toContain("待处理接口定义");
    expect(screen.getByTestId("todos-total-scenario").textContent).toContain("待处理接口自动化");
    expect(screen.getByTestId("todos-total-perf-case").textContent).toContain("待处理性能测试");
  });
  it("D710 功能用例默认子视图是「待我执行」；点「待我处理」画用例行", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("todos-total-exec");
    expect(screen.getByTestId("todos-open-exec-lk1")).toBeTruthy();
    fireEvent.click(screen.getByTestId("todos-sub-case"));
    await waitFor(() => expect(screen.getByTestId("todos-open-case-fc1")).toBeTruthy());
    expect(screen.getByTestId("todos-open-case-fc1").textContent).toContain("下单用例");
    expect(screen.getByTestId("todos-table").textContent).toContain("准备中");
  });

  it("切到测试计划：画计划行（名称可点）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("todos-total-exec");
    clickTab("测试计划 1");
    await waitFor(() => expect(screen.getByTestId("todos-open-plan-pl1")).toBeTruthy());
    expect(screen.getByTestId("todos-open-plan-pl1").textContent).toContain("结算回归");
  });

  it("切到缺陷管理：画缺陷行（名称、编号、状态）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("todos-total-exec");
    clickTab("缺陷管理 1");
    await waitFor(() => expect(screen.getByTestId("todos-open-defect-df1")).toBeTruthy());
    expect(screen.getByTestId("todos-open-defect-df1").textContent).toContain("登录超时");
  });

  it("切到接口定义：画接口行（名称可点、状态草稿）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("todos-total-exec");
    clickTab("接口定义 1");
    await waitFor(() => expect(screen.getByTestId("todos-open-api-def-ad1")).toBeTruthy());
    expect(screen.getByTestId("todos-open-api-def-ad1").textContent).toContain("下单接口");
    expect(screen.getByTestId("todos-table").textContent).toContain("草稿");
  });

  it("切到接口用例：画用例行（名称可点、状态正常）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("todos-total-exec");
    clickTab("接口用例 1");
    await waitFor(() => expect(screen.getByTestId("todos-open-api-case-ac1")).toBeTruthy());
    expect(screen.getByTestId("todos-open-api-case-ac1").textContent).toContain("下单用例");
  });

  it("切到接口自动化：画场景行（名称可点、状态正常）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("todos-total-exec");
    clickTab("接口自动化 1");
    await waitFor(() => expect(screen.getByTestId("todos-open-scenario-sc1")).toBeTruthy());
    expect(screen.getByTestId("todos-open-scenario-sc1").textContent).toContain("下单场景");
  });

  // D617：?bucket= 读端（写法 B）。工作台待办卡推 /workbench/todo?bucket=<桶>，本页首帧
  // 就落在对应桶——不是先渲染 exec 再跳，而是一上来就是那一桶。
  it("D617 带 ?bucket=defect 进场：首帧直接画缺陷行", async () => {
    mockBackend();
    render(<MemoryRouter initialEntries={["/workbench/todo?bucket=defect"]}><WorkbenchTodoPage /></MemoryRouter>);
    await screen.findByTestId("todos-total-exec");
    await waitFor(() => expect(screen.getByTestId("todos-open-defect-df1")).toBeTruthy());
    expect(screen.getByTestId("todos-open-defect-df1").textContent).toContain("登录超时");
  });

  it("D617 非法 ?bucket= 回落 exec：画待我执行行，不白屏", async () => {
    mockBackend();
    render(<MemoryRouter initialEntries={["/workbench/todo?bucket=nope"]}><WorkbenchTodoPage /></MemoryRouter>);
    await screen.findByTestId("todos-total-exec");
    await waitFor(() => expect(screen.getByTestId("todos-open-exec-lk1")).toBeTruthy());
  });

  // D710：列表 / 仪表盘 同一份数据两种画法；仪表盘不画表格。
  it("D710 切到仪表盘：画八桶读数，不画待办表与页签", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("todos-total-exec");
    fireEvent.click(screen.getByTestId("todos-view-dashboard"));
    await waitFor(() => expect(screen.getByTestId("todos-dashboard")).toBeTruthy());
    for (const t of ["case", "plan", "review", "defect", "api_def", "api_case", "scenario", "perf_case"]) {
      expect(screen.getByTestId("todos-dash-" + t)).toBeTruthy();
    }
    expect(screen.queryByTestId("todos-table")).toBeNull();
    expect(screen.queryByTestId("todos-tabs")).toBeNull();
    fireEvent.click(screen.getByTestId("todos-view-list"));
    await waitFor(() => expect(screen.getByTestId("todos-tabs")).toBeTruthy());
  });

  // D710：「全部项目」是下拉里真实的一格；无跨项目聚合端点 → 只画诚实空态，不编数。
  it("D710 选「全部项目」：画诚实空态，不拿单项目数字充数", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("todos-total-exec");
    const sel = screen.getByTestId("todos-project-select");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as HTMLElement);
    await waitFor(() => expect(document.querySelector(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content")).toBeTruthy());
    const opts = Array.from(document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"));
    const allOpt = opts.find((n) => n.textContent === "全部项目");
    expect(allOpt).toBeTruthy();
    fireEvent.click(allOpt as Element);
    await waitFor(() => expect(screen.getByTestId("todos-all-projects-empty")).toBeTruthy());
    expect(screen.queryByTestId("todos-table")).toBeNull();
    expect(screen.queryByTestId("todos-total-exec")).toBeNull();
  });
});
