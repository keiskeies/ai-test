// /api-cases 独立页的 D-6 三腿（缺位 / 有位 / 服务端失败）。
// 与 pages/api/ApiCaseView.test.tsx 的分工：那份钉组件本体（列表契约、筛选、批量），
// 其中也有一条内部门腿；这一份钉**页面入口**——壳层 GatedApiCases 缺位时整页 locked、
// 一条 /api-case-view 都不打，而失败腿画 error + 重试而不是 locked（§13.0 两句不许互演）。
// fetch 全 mock 到 client 层；形状照 ApiCaseView.test.tsx。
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

import ApiCasesPage from "./apiCases";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
// 只给接口定义的读位：api:def:read 与 api:case:read 是两枚位（api:* 通配才算得到），
// 用它当「有接口管理入口、但没跨接口用例视图位」的真实角色形状。
const NO_CASE_READ = { ...PROJECT, my_perms: ["api:def:read"] };

const ROW = { id: "c1", name: "下单成功", priority: "P1", definition_id: "d1",
  definition_name: "创建订单", definition_method: "POST", definition_path: "/order/create",
  owner_id: "u1", owner_name: "张三", last_run_status: "passed",
  last_run_at: "2026-12-07T18:00:00+00:00", env_name: "测试环境",
  updated_at: "2026-12-06T10:00:00+00:00" };

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

let listStatus = 200;

function stubFetch(): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/api-case-view")) {
      if (listStatus !== 200) return resp(listStatus, { code: "boom", message: "用例视图服务未就绪" });
      return resp(200, { items: [ROW], next_cursor: null, total: 1 });
    }
    return resp(200, {});
  }) as unknown as typeof fetch;
}

function listGets(): string[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .map((c) => String(c[0])).filter((u) => u.includes("/api-case-view?"));
}

function seed(perms: string[]): void {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: { ...PROJECT, my_perms: perms }, ready: true,
  });
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  listStatus = 200;
  stubFetch();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage(): void {
  render(<MemoryRouter><ApiCasesPage /></MemoryRouter>);
}

describe("接口用例页 · D-6 权限门三腿", () => {
  it("缺 api:case:read：整页 locked，一条列表请求都不打", async () => {
    seed(NO_CASE_READ.my_perms);
    renderPage();
    const gate = await screen.findByTestId("apicases-no-gate");
    expect(gate.textContent).toContain("缺少 api:case:read 权限");
    // §13.0 冻结句尾：locked 必须说「刷新不会改变结论」。
    expect(screen.getByTestId("apicases-no-gate-body").textContent).toContain("刷新不会改变结论");
    // 不演「加载失败」：错误句与组件内部那具表格都不许出现。
    expect(gate.textContent).not.toContain("加载失败");
    expect(screen.queryByText("用例视图没取到")).toBeNull();
    expect(screen.queryByTestId("apicaseview-body")).toBeNull();
    // 硬账：门径判定在前，列表请求零次。
    expect(listGets()).toHaveLength(0);
  });

  it("有 api:case:read：路径逐字不变——表格照常渲染且请求发出", async () => {
    seed(PROJECT.my_perms);
    renderPage();
    await waitFor(() => expect(listGets()).toHaveLength(1));
    expect(await screen.findByText("下单成功")).toBeTruthy();
    expect(screen.queryByTestId("apicases-no-gate")).toBeNull();
  });

  it("列表 500：画 error + 重试，不许冒充 locked", async () => {
    seed(PROJECT.my_perms);
    listStatus = 500;
    renderPage();
    await waitFor(() => expect(listGets()).toHaveLength(1));
    const empty = await screen.findByTestId("apicase-empty");
    expect(empty.textContent).toContain("用例视图没取到");
    // 两条句子互斥：error 屏上没有 locked 门。
    expect(screen.queryByTestId("apicases-no-gate")).toBeNull();
    // 重试把手不是装饰：点下去真再发一次。
    fireEvent.click(screen.getByTestId("apicase-empty-retry"));
    await waitFor(() => expect(listGets().length).toBeGreaterThan(1));
  });
});
