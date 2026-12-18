// 我的关注整页（/workbench/focus）组件测试：fetch 全 mock，验七桶渲染 + 行内取消关注。
// D613 补四桶（场景/评审/接口定义/接口用例）与取消关注把手；旧三桶回归照钉。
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

import WorkbenchFocusPage from "./workbenchFocus";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约回归", description: null, status: "normal", my_role: "MEMBER" };

/** 七桶各一行（评审无状态列，其余带状态）。 */
const FOCUS_PAGE = {
  plan_total: 1, plans: [{ plan_id: "pl1", plan_name: "结算回归", archived: false, followed_at: "2026-12-01T10:00:00" }],
  case_total: 1, cases: [{ case_id: "fc1", case_name: "支付流程", num: 3, case_status: "normal", followed_at: "2026-12-01T10:00:00" }],
  defect_total: 1, defects: [{ defect_id: "df1", title: "登录超时", num: 9, recycled: false, followed_at: "2026-12-01T10:00:00" }],
  scenario_total: 1, scenarios: [{ scenario_id: "sc1", scenario_name: "下单场景", scenario_status: "normal", followed_at: "2026-12-01T10:00:00" }],
  review_total: 1, reviews: [{ review_id: "rv1", review_name: "退款评审", num: 7, followed_at: "2026-12-01T10:00:00" }],
  api_def_total: 1, api_defs: [{ definition_id: "ad1", definition_name: "下单接口", definition_status: "complete", followed_at: "2026-12-01T10:00:00" }],
  api_case_total: 1, api_cases: [{ case_id: "ac1", case_name: "下单用例", case_status: "normal", followed_at: "2026-12-01T10:00:00" }],
  followed_total: 7, page: 1, size: 20,
};

const calls: { url: string; method: string; body: unknown }[] = [];

function mockBackend() {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ url, method, body });
    const resp = (status: number, json: unknown) => ({
      ok: status < 400, status,
      json: async () => JSON.parse(JSON.stringify(json)) as unknown,
    }) as unknown as Response;
    if (url.includes("/workbench-focus") && method === "GET") return resp(200, FOCUS_PAGE);
    if (url.endsWith("/unfollow") && method === "POST") return resp(200, { following: false, follower_count: 0 });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

function renderPage() {
  return render(<MemoryRouter><WorkbenchFocusPage /></MemoryRouter>);
}

/** antd Tabs 的页签是 role=tab；按名字里的关键词切桶。 */
function clickTab(name: string) {
  fireEvent.click(screen.getByRole("tab", { name: new RegExp(name) }));
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

describe("我的关注整页（D613 七桶）", () => {
  it("七桶页签与计数卡都渲染，共关注 = 七桶之和", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("focus-total-all");
    for (const id of ["focus-total-plan", "focus-total-case", "focus-total-defect",
      "focus-total-scenario", "focus-total-review", "focus-total-api-def", "focus-total-api-case"]) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
    expect(screen.getByTestId("focus-total-all").textContent).toContain("7");
    const tabs = screen.getByTestId("focus-tabs");
    for (const label of ["计划", "功能用例", "缺陷", "场景", "评审", "接口定义", "接口用例"]) {
      expect(tabs.textContent).toContain(label);
    }
  });

  it("切到场景桶：画场景行（名称可点、状态、取消关注钮）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("focus-total-all");
    clickTab("场景");
    await waitFor(() => expect(screen.getByTestId("focus-open-scenario-sc1")).toBeTruthy());
    expect(screen.getByTestId("focus-open-scenario-sc1").textContent).toContain("下单场景");
    expect(screen.getByTestId("focus-unfollow-scenario-sc1")).toBeTruthy();
  });

  it("切到评审桶：画评审行（名称 + 编号 + 取消关注钮）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("focus-total-all");
    clickTab("评审");
    await waitFor(() => expect(screen.getByTestId("focus-open-review-rv1")).toBeTruthy());
    expect(screen.getByTestId("focus-open-review-rv1").textContent).toContain("退款评审");
    expect(screen.getByTestId("focus-unfollow-review-rv1")).toBeTruthy();
  });

  it("切到接口定义桶：画定义行（名称可点、状态、取消关注钮）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("focus-total-all");
    clickTab("接口定义");
    await waitFor(() => expect(screen.getByTestId("focus-open-api-def-ad1")).toBeTruthy());
    expect(screen.getByTestId("focus-open-api-def-ad1").textContent).toContain("下单接口");
    expect(screen.getByTestId("focus-unfollow-api_def-ad1")).toBeTruthy();
  });

  it("切到接口用例桶：画用例行（名称、状态、取消关注钮）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("focus-total-all");
    clickTab("接口用例");
    await waitFor(() => expect(screen.getByTestId("focus-open-api-case-ac1")).toBeTruthy());
    expect(screen.getByTestId("focus-open-api-case-ac1").textContent).toContain("下单用例");
    expect(screen.getByTestId("focus-unfollow-api_case-ac1")).toBeTruthy();
  });

  it("点取消关注：发对应域的 unfollow，body 带 project_id 与对象 id", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("focus-total-all");
    clickTab("场景");
    await waitFor(() => expect(screen.getByTestId("focus-unfollow-scenario-sc1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("focus-unfollow-scenario-sc1"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/scenarios/sc1/unfollow"))).toBe(true));
    const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/scenarios/sc1/unfollow"))!;
    expect(post.body).toMatchObject({ project_id: "p1", scenario_id: "sc1" });
  });

  it("READONLY：取消关注钮不渲染（无权限的按钮不渲染，不是置灰）", async () => {
    mockBackend();
    useAuth.setState({ project: { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] } });
    renderPage();
    await screen.findByTestId("focus-total-all");
    // 默认就是计划桶：行在、打开钮在、取消关注钮不在。
    await waitFor(() => expect(screen.getByTestId("focus-open-plan-pl1")).toBeTruthy());
    expect(screen.queryByTestId("focus-unfollow-plan-pl1")).toBeNull();
  });
});
