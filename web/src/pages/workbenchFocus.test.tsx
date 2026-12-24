// 我的关注整页（/workbench/focus）组件测试：fetch 全 mock，验七桶渲染 + 行内取消关注。
// D613 补四桶（场景/评审/接口定义/接口用例）与取消关注把手；旧三桶回归照钉。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useSearchParams } from "react-router-dom";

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

// D611：带初始 URL 渲染。initialEntries 让首帧就带着 ?bucket=，这样「首帧读 URL」
// 与「useEffect 后补读」两种实现在测试里区分得开（只测后者会漏掉首帧闪一下默认桶）。
// 页面自己读 URL，但测试要看见「写回去的那一份」。探针挂在 MemoryRouter 之内、
// 页面之外，把当前 searchParams 记进 ref：setSp 之后它会随重渲染更新，
// 于是「回写了什么」可断言，而不必去猜 antd 页签点完之后组件内部的状态。
const searchAtMount = { current: null as URLSearchParams | null };

function UrlSpy() {
  const [sp] = useSearchParams();
  searchAtMount.current = sp;
  return null;
}

function renderPageAt(initialEntry: string) {
  searchAtMount.current = null;
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <UrlSpy />
      <WorkbenchFocusPage />
    </MemoryRouter>,
  );
}

/**
 * 当前选中桶 = 页签容器上带 ant-tabs-tab-active 的那个的 data-node-key。
 * 为什么不用 aria-selected / 表格行：两条判据都实测过不可靠（见下面首帧那条测试的注释）。
 */
function activeTabKey(): string | null {
  const el = screen.getByTestId("focus-tabs")
    .querySelector(".ant-tabs-tab-active[data-node-key]");
  return el ? el.getAttribute("data-node-key") : null;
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
    // D801：页签顺序与文案对齐 MS 关注页；老「计划/缺陷/场景/评审/压测用例」名不再出现。
    for (const label of ["功能用例", "测试计划", "用例评审", "缺陷管理", "接口定义", "接口用例", "接口自动化", "性能测试"]) {
      expect(tabs.textContent).toContain(label);
    }
  });

  it("D804 关注统计卡与空态标题用 MS 八桶名（页签同一套词表）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("focus-total-all");
    expect(screen.getByTestId("focus-total-plan").textContent).toContain("关注测试计划");
    expect(screen.getByTestId("focus-total-case").textContent).toContain("关注功能用例");
    expect(screen.getByTestId("focus-total-defect").textContent).toContain("关注缺陷管理");
    expect(screen.getByTestId("focus-total-scenario").textContent).toContain("关注接口自动化");
    expect(screen.getByTestId("focus-total-review").textContent).toContain("关注用例评审");
    expect(screen.getByTestId("focus-total-perf-case").textContent).toContain("关注性能测试");
  });
  it("切到接口自动化桶：画场景行（名称可点、状态、取消关注钮）", async () => {
    mockBackend();
    renderPage();
    await screen.findByTestId("focus-total-all");
    clickTab("接口自动化");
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
    clickTab("接口自动化");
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
    // D801：默认桶改为功能用例：行在、打开钮在、取消关注钮不在。
    await waitFor(() => expect(screen.getByTestId("focus-open-case-fc1")).toBeTruthy());
    expect(screen.queryByTestId("focus-unfollow-case-fc1")).toBeNull();
  });
});

// D611：/workbench/focus?bucket=<桶> 的读端。工作台七格的落点靠它兑现——
// 「点工作台某格进来看到的就是那一桶」是这个参数存在的唯一理由，所以要钉三件事：
// 首帧就对、非法值回落、手点页签回写 URL。
describe("D611 关注页 ?bucket= 深链", () => {
  // 【这条验「URL 点名了哪一桶」，**不**验「有没有先闪一下默认桶」——后者本仓测不出来】
  // 变异实测（2026-12-18，两次）：把产品代码的 useState 初值改成常量 "plan"、只留
  // useEffect 补读，本文件 11 条**全绿**。原因是 RTL 的 render() 被 act() 包裹，挂载
  // effect 在 render 返回前就冲完了，jsdom 里不存在「effect 之前的那一帧」可供断言。
  // 所以「首帧不闪」是**读代码得出的事实，不是测试守住的事实**——别把它写进测试名，
  // 否则下一个人会以为改坏会被这条拦住（实际不会）。产品代码里「两件事都要做」仍然成立
  // （真浏览器里少一件就是先闪默认桶），只是这份测试拦不住它。
  //
  // 【判据 = 页签容器的 active 类】三条都实测过，只有一条可信：
  //  · 表格行 —— 行由 fetch 派生，同步查必然假红；
  //  · getByRole("tab").aria-selected —— 命中的是内层 btn，变异实现下也可能是 "true"；
  //  · 外层 .ant-tabs-tab-active[data-node-key] —— rc-tabs 里唯一稳定反映 activeKey 的信号。
  it("URL 的 bucket 决定选中哪一桶（场景）", async () => {
    mockBackend();
    renderPageAt("/workbench/focus?bucket=scenario");
    expect(activeTabKey()).toBe("scenario");
    await screen.findByTestId("focus-total-all");
    await waitFor(() => expect(screen.getByTestId("focus-open-scenario-sc1")).toBeTruthy());
    // 场景桶的行在 ⇒ URL 生效了。反证：计划桶的行不该同时在（一页只画一桶）。
    expect(screen.queryByTestId("focus-open-plan-pl1")).toBeNull();
  });

  it("七桶逐个都能被 URL 点名（枚举与页签一一对上）", async () => {
    const pairs: Array<[string, string]> = [
      ["plan", "focus-open-plan-pl1"],
      ["case", "focus-open-case-fc1"],
      ["defect", "focus-open-defect-df1"],
      ["scenario", "focus-open-scenario-sc1"],
      ["review", "focus-open-review-rv1"],
      ["api_def", "focus-open-api-def-ad1"],
      ["api_case", "focus-open-api-case-ac1"],
    ];
    for (const [bucket, rowId] of pairs) {
      cleanup();
      mockBackend();
      renderPageAt("/workbench/focus?bucket=" + bucket);
      await screen.findByTestId("focus-total-all");
      await waitFor(() => expect(screen.getByTestId(rowId)).toBeTruthy());
      expect(screen.queryByTestId("focus-open-plan-pl1"))
        .toBe(bucket === "plan" ? screen.getByTestId("focus-open-plan-pl1") : null);
    }
  });

  it("非法桶名回落默认的功能用例桶，不白屏", async () => {
    mockBackend();
    renderPageAt("/workbench/focus?bucket=%E4%B8%8D%E5%AD%98%E5%9C%A8");
    await screen.findByTestId("focus-total-all");
    await waitFor(() => expect(screen.getByTestId("focus-open-case-fc1")).toBeTruthy());
    const active = screen.getByRole("tab", { name: /功能用例/ });
    expect(active.getAttribute("aria-selected")).toBe("true");
  });

  it("手点页签把桶名回写 URL（深链可复制粘贴）", async () => {
    mockBackend();
    renderPageAt("/workbench/focus?bucket=plan");
    await screen.findByTestId("focus-total-all");
    clickTab("接口用例");
    await waitFor(() => expect(screen.getByTestId("focus-open-api-case-ac1")).toBeTruthy());
    expect(searchAtMount.current?.get("bucket")).toBe("api_case");
  });
});
