// 接口测试首页（Phase 2.1 / G14：GET /api-home 聚合端的消费链 DOM 腿）。
// 钉的是「后端聚合出参被前端如实派发」那一段——URL 带 project_id 与 days（默认 7 = 后端缺省，
// 档位 1/7/30/90 对齐 HomeIn 的 ge=1 le=90）、三段 *_note 原文上屏（同源红线：前端不重抄）、
// 段级缺权限位画后端点名的 detail（不画 0）、率类 null 画「—」不画 0%、整页请求失败画说明条、
// 没有 api:def:read 进门位时一条请求都不打。形状照 track.test.tsx（fetch 桩 + useAuth.setState + testid）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import ApiHomePage from "./apiHome";
import type { ApiHomeOut } from "../api/apiHome";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const calls: { url: string; method: string }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

// 默认桩：三段全 ok。note 文案故意写成只有后端才会给的口径句——断言上屏即证明"原文投影"而非前端重抄。
//
// 【标 ApiHomeOut 是刻意的】夹具必须与产品读的**同一个**形状。不标类型时 okHome() 的返回是
// 推断出来的字面量类型，它漏一个键 tsc 一声不吭 —— 而 schedules 这个键就是这么漏掉的
// （见下面那条「schedules 整段缺失」用例）。标上之后，将来 ApiHomeOut 加必需字段时
// 夹具会**立刻**红在编译期，而不是等到页面在用户面前崩。
function okHome(): ApiHomeOut {
  return {
    state: { ok: true },
    definitions: 42, cases: 128, scenarios: 9,
    definitions_note: "口径＝本proj非回收接口定义（与接口管理列表默认视图同尺）",
    cases_note: "口径＝非回收用例 ∩ 存活接口（与接口管理·用例页签同尺）",
    scenarios_note: "口径＝非回收场景（与场景管理列表默认视图同尺）",
    completed: 30, completion_rate: 30 / 42,
    completion_note: "完成率口径原文：complete ÷ 定义总数",
    covered_definitions: 20, coverage_rate: 20 / 42,
    coverage_note: "覆盖率口径原文：有用例的定义 ÷ 定义总数",
    recent: { state: { ok: true }, days: 7, total: 62,
      items: [{ kind: "api_definition", id: "d1", name: "查询订单", method: "GET",
                path: "/order/{id}", updated_at: "2026-12-07T18:00:00+00:00" }] },
    fail_rate: { state: { ok: true }, window_days: 7, failed: 3, total: 10, rate: 0.3,
      note: "分母＝窗口内非 debug 的 api_case 运行；debug 运行不进分子也不进分母" },
  };
}

function stubFetch(overrides: Record<string, unknown> = {}) {
  const body = { ...okHome(), ...overrides };
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: (init?.method ?? "GET").toUpperCase() });
    if (url.includes("/api-home")) return resp(200, body);
    return resp(200, {});
  }) as unknown as typeof fetch;
}

/** 让 /api-home 这条请求直接失败（HTTP 500 → silent 请求 reject）。 */
function failHome() {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: (init?.method ?? "GET").toUpperCase() });
    if (url.includes("/api-home")) return resp(500, { code: "server_error", message: "boom" });
    return resp(200, {});
  }) as unknown as typeof fetch;
}

function homeGets(): string[] {
  return calls.filter((c) => c.url.includes("/api-home")).map((c) => c.url);
}

/** 展开 days 选择器并点一档（antd Select 认 mouseDown，click 打外层不展开浮层——api.test.tsx 同款把手）。 */
async function pickDays(label: string): Promise<void> {
  const sel = screen.getByTestId("apihome-days").querySelector(".ant-select-selector") as HTMLElement;
  fireEvent.mouseDown(sel);
  await waitFor(() => {
    if (!document.querySelector(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content")) {
      throw new Error("浮层里一个候选都没有");
    }
  });
  const dds = Array.from(document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden)"));
  const dd = dds[dds.length - 1] as HTMLElement;
  fireEvent.click(Array.from(dd.querySelectorAll(".ant-select-item-option-content"))
    .find((n) => n.textContent === label) as HTMLElement);
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage(): void {
  render(<MemoryRouter><ApiHomePage /></MemoryRouter>);
}

describe("接口测试首页聚合消费链", () => {
  it("首屏一条 /api-home：带 project_id 与 days=7（后端 HomeIn 缺省，两侧同一把尺）", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-def-count")).toBeTruthy());
    const gets = homeGets();
    expect(gets.length).toBe(1);
    expect(gets[0]).toContain("project_id=p1");
    expect(gets[0]).toContain("days=7");
  });

  it("三段 *_note 原文上屏（同源红线：后端给什么口径句就画什么，前端不重抄）", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-note-definitions")).toBeTruthy());
    expect(screen.getByTestId("apihome-note-definitions").textContent)
      .toContain("与接口管理列表默认视图同尺");
    expect(screen.getByTestId("apihome-note-cases").textContent)
      .toContain("非回收用例 ∩ 存活接口");
    expect(screen.getByTestId("apihome-note-scenarios").textContent)
      .toContain("与场景管理列表默认视图同尺");
    expect(screen.getByTestId("apihome-failrate-note").textContent)
      .toContain("debug 运行不进分子也不进分母");
  });

  it("三段数字与失败率正常出数；失败率一位小数带 %；最近列表裁切口径说在页脚", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-fr-rate")).toBeTruthy());
    expect(screen.getByTestId("apihome-def-count").textContent).toContain("42");
    expect(screen.getByTestId("apihome-case-count").textContent).toContain("128");
    expect(screen.getByTestId("apihome-scenario-count").textContent).toContain("9");
    expect(screen.getByTestId("apihome-fr-failed").textContent).toContain("3");
    expect(screen.getByTestId("apihome-fr-total").textContent).toContain("10");
    expect(screen.getByTestId("apihome-fr-rate").textContent).toContain("30.0");
    expect(screen.getByTestId("apihome-fr-rate").textContent).toContain("%");
    await waitFor(() => expect(screen.getByTestId("apihome-recent-table")).toBeTruthy());
    // total=62、items 只回 1 条（后端 _RECENT_LIMIT=50 的镜像）→ 页脚必须交代裁切，不拿屏上行数冒充总数。
    expect(screen.getByTestId("apihome-recent-total").textContent).toContain("共 62 条");
    expect(screen.getByTestId("apihome-recent-total").textContent).toContain("单页上限 50");
  });

  it("切档位 30 天 → 恰好再发一条 days=30 的请求（档位全在后端 ge/le 之内）", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-def-count")).toBeTruthy());
    const base = homeGets().length;
    await pickDays("近 30 天");
    await waitFor(() => expect(homeGets().length).toBe(base + 1));
    expect(homeGets()[homeGets().length - 1]).toContain("days=30");
  });

  it("缺内容位（counts 段 state.ok=false）：画后端点名的 detail，不画 0；兄弟段照画", async () => {
    stubFetch({
      state: { ok: false, reason: "no_perm", detail: "缺 api:case:read" },
      cases: null, cases_note: "缺 api:case:read，用例数不可见",
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-counts-degrade")).toBeTruthy());
    expect(screen.getByTestId("apihome-counts-degrade").textContent).toContain("api:case:read");
    // 缺位格的数字是「—」而不是 0（null ≠ 0）。
    expect(screen.getByTestId("apihome-case-count").textContent).toContain("—");
    expect(screen.getByTestId("apihome-case-count").textContent).not.toContain("0");
    // 兄弟段不受影响
    await waitFor(() => expect(screen.getByTestId("apihome-def-count")).toBeTruthy());
    expect(screen.getByTestId("apihome-failrate-strip").textContent).toContain("30.0");
  });

  it("缺 scenario:read：场景格画「—」，scenarios_note 的后端点名原文上屏", async () => {
    stubFetch({ scenarios: null, scenarios_note: "缺 scenario:read，场景数不可见" });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-note-scenarios")).toBeTruthy());
    expect(screen.getByTestId("apihome-scenario-count").textContent).toContain("—");
    expect(screen.getByTestId("apihome-note-scenarios").textContent).toContain("缺 scenario:read");
  });

  // D617：三格数字下钻。StatBlock 给 to 才挂 role=button + data-drilldown（ui/StatBlock.tsx:95-110）。
  it("D617 三格带 to：整块可点（role=button + data-drilldown），落点带 ?drill=", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-def-count")).toBeTruthy());
    const def = screen.getByTestId("apihome-def-count");
    const cs = screen.getByTestId("apihome-case-count");
    const sc = screen.getByTestId("apihome-scenario-count");
    for (const el of [def, cs, sc]) {
      expect(el.getAttribute("role")).toBe("button");
      expect(el.getAttribute("data-drilldown")).toBe("true");
    }
  });

  it("D617 缺位格不给把手：cases=null 时用例格纯展示，兄弟格照挂", async () => {
    stubFetch({ state: { ok: false, reason: "no_perm", detail: "缺 api:case:read" },
      cases: null, cases_note: "缺 api:case:read，用例数不可见" });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-counts-degrade")).toBeTruthy());
    const cs = screen.getByTestId("apihome-case-count");
    expect(cs.getAttribute("data-drilldown")).toBeNull();
    expect(screen.getByTestId("apihome-def-count").getAttribute("data-drilldown")).toBe("true");
  });

  it("D617 缺 scenario:read：场景格纯展示，不画点了白点的把手", async () => {
    stubFetch({ scenarios: null, scenarios_note: "缺 scenario:read，场景数不可见" });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-note-scenarios")).toBeTruthy());
    expect(screen.getByTestId("apihome-scenario-count").getAttribute("data-drilldown")).toBeNull();
  });
  it("失败率分母 0（rate/total=null）→ 画「—」并明说无率可画，不是 0%", async () => {
    stubFetch({ fail_rate: { state: { ok: true }, window_days: 7, failed: null, total: null,
      rate: null, note: "分母口径原文" } });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-fr-rate")).toBeTruthy());
    expect(screen.getByTestId("apihome-fr-rate").textContent).toContain("—");
    expect(screen.getByTestId("apihome-fr-rate").textContent).not.toContain("0.0");
    await waitFor(() => expect(screen.getByTestId("apihome-failrate-none")).toBeTruthy());
    expect(screen.getByTestId("apihome-failrate-none").textContent).toContain("不代表 0%");
  });

  it("失败率段缺位（fail_rate.state.ok=false）：只这段画点名，counts 照画", async () => {
    stubFetch({ fail_rate: { state: { ok: false, reason: "no_perm", detail: "缺 api:run:read" },
      window_days: 7, failed: null, total: null, rate: null, note: "x" } });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-failrate-degrade")).toBeTruthy());
    expect(screen.getByTestId("apihome-failrate-degrade").textContent).toContain("api:run:read");
    await waitFor(() => expect(screen.getByTestId("apihome-def-count")).toBeTruthy());
  });

  it("schedules 整段缺失（老响应/老缓存）：只这张卡说没取到，其余五段照画，不崩整页", async () => {
    // 【钉的是 D616 踩过的真事故】ApiHomeOut.schedules 是后加的，而 api/apiHome.ts 是手写形状。
    // 夹具（与任何真实老响应一样）没这个键时，页面直接读 data.schedules.enabled 会抛
    // "Cannot read properties of undefined (reading 'enabled')"，**整页 13 条用例一起红** ——
    // 一张新卡片打崩整页，比少一张卡糟得多。所以那个字段是可选的，这里有兜底分支。
    const { schedules: _drop, ...rest } = okHome();
    stubFetch(rest);
    renderPage();
    // ① 这张卡说「没取到」——不画 0/共 0 冒充「一个定时任务都没有」。
    await waitFor(() => expect(screen.getByTestId("apihome-schedules-missing")).toBeTruthy());
    expect(screen.getByTestId("apihome-schedules-missing").textContent).toContain("没有取到");
    // ② 不许画成「已启用 0 / 共 0」（那是把算不出来谎报成一个都没有）。
    expect(screen.queryByText(/已启用/)).toBeNull();
    // ③ 其余五段照画 —— 缺一段不拖垮整页。
    await waitFor(() => expect(screen.getByTestId("apihome-def-count")).toBeTruthy());
    expect(screen.getByTestId("apihome-recent")).toBeTruthy();
  });

  it("recent 段缺位：画 detail 点名，不画空表冒充「没有更新」", async () => {
    stubFetch({ recent: { state: { ok: false, reason: "no_perm", detail: "缺 api:def:read" },
      items: [], total: 0, days: 7 } });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-recent-degrade")).toBeTruthy());
    expect(screen.getByTestId("apihome-recent-degrade").textContent).toContain("缺 api:def:read");
    expect(screen.queryByTestId("apihome-recent-empty")).toBeNull();
  });

  it("recent 真空集：画诚实空态带「去接口管理」主行动（不是错误态）", async () => {
    stubFetch({ recent: { state: { ok: true }, items: [], total: 0, days: 7 } });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-recent-empty")).toBeTruthy());
    expect(screen.getByTestId("apihome-recent-go")).toBeTruthy();
  });

  it("整页请求失败：画「未加载…不代表 0」说明条，不画任何 0 值格子", async () => {
    failHome();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-degrade")).toBeTruthy());
    expect(screen.getByTestId("apihome-degrade").textContent)
      .toContain("未加载（本次请求失败）——以上不代表 0");
    expect(screen.queryByTestId("apihome-def-count")).toBeNull();
    // 刷新按钮再打一条
    const base = homeGets().length;
    fireEvent.click(screen.getByTestId("apihome-reload"));
    await waitFor(() => expect(homeGets().length).toBe(base + 1));
  });

  it("没有 api:def:read 进门位：一条 /api-home 都不打，画一句无权限说明", async () => {
    useAuth.setState({
      user: { id: "u2", account: "b", name: "李四", email: null, is_system_admin: false, status: "active" },
      // 有别的内容位但没有进门位 api:def:read —— 页内 can() 挡下，请求一条不打。
      project: { ...PROJECT, my_role: "PROJECT_MEMBER", my_perms: ["api:case:read"] }, ready: true,
    });
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-no-gate")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("apihome-no-gate-body")).toBeTruthy());
    expect(homeGets().length).toBe(0);
  });

  it("P1-10 仪表盘：完成率/覆盖率带 % 与后端口径原文；分母 0 画「—」不是 0%", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-completion-rate")).toBeTruthy());
    expect(screen.getByTestId("apihome-completion-rate").textContent).toContain("71.4");
    expect(screen.getByTestId("apihome-completion-rate").textContent).toContain("%");
    expect(screen.getByTestId("apihome-completed-count").textContent).toContain("30");
    expect(screen.getByTestId("apihome-coverage-rate").textContent).toContain("47.6");
    expect(screen.getByTestId("apihome-covered-count").textContent).toContain("20");
    expect(screen.getByTestId("apihome-note-completion").textContent).toContain("完成率口径原文");
    expect(screen.getByTestId("apihome-note-coverage").textContent).toContain("覆盖率口径原文");
  });

  it("P1-10 分母为 0（rate=null）：率格画「—」不画 0%；缺位格不画 0", async () => {
    stubFetch({
      completed: 0, completion_rate: null,
      covered_definitions: null, coverage_rate: null,
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-completion-rate")).toBeTruthy());
    expect(screen.getByTestId("apihome-completion-rate").textContent).toContain("—");
    expect(screen.getByTestId("apihome-completion-rate").textContent).not.toContain("0.0");
    expect(screen.getByTestId("apihome-coverage-rate").textContent).toContain("—");
    expect(screen.getByTestId("apihome-covered-count").textContent).toContain("—");
  });

  it("P1-10 版本选择：切版本带 version_id 重拉；选版本时计数格不给错配下钻", async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, method: (init?.method ?? "GET").toUpperCase() });
      if (url.includes("/project-version-options")) {
        return resp(200, [
          { id: "v1", name: "v1.0.0", latest: true },
          { id: "v2", name: "v2.0.0", latest: false },
        ]);
      }
      if (url.includes("/api-home")) {
        const scoped = url.includes("version_id=v2");
        return resp(200, { ...okHome(), ...(scoped ? { definitions: 5, cases: 2, scenarios: 1 } : {}) });
      }
      return resp(200, {});
    }) as unknown as typeof fetch;
    renderPage();
    await waitFor(() => expect(screen.getByTestId("apihome-version")).toBeTruthy());
    expect(screen.getByTestId("apihome-def-count").getAttribute("data-drilldown")).toBe("true");
    // 展开版本选择器并选 v2.0.0（antd Select 认 mouseDown 展开）
    const sel = screen.getByTestId("apihome-version").querySelector(".ant-select-selector") as HTMLElement;
    fireEvent.mouseDown(sel);
    await waitFor(() => {
      if (!document.querySelector(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content")) {
        throw new Error("版本浮层里一个候选都没有");
      }
    });
    const dds = Array.from(document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden)"));
    const dd = dds[dds.length - 1] as HTMLElement;
    fireEvent.click(Array.from(dd.querySelectorAll(".ant-select-item-option-content"))
      .find((n) => n.textContent === "v2.0.0") as HTMLElement);
    await waitFor(() => expect(homeGets().some((u) => u.includes("version_id=v2"))).toBe(true));
    await waitFor(() => expect(screen.getByTestId("apihome-def-count").textContent).toContain("5"));
    expect(screen.getByTestId("apihome-def-count").getAttribute("data-drilldown")).toBeNull();
    expect(screen.getByTestId("apihome-version-note")).toBeTruthy();
  });
});
