// D855：/api-cases 窄屏两级收列。jsdom 无排版——这里钉可判定的代理面：宽档默认列集、
// ≤1439 收「最近运行时间」、≤1200 再收「最近结果」，收列不动列设置的勾选与偏好。
// 真浏览器四档×侧栏两态 cw==sw 的实测另记（web/.tmp/r2-api-d855-measure.mjs）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// useNarrowColumns 1439 / useNarrowLayout 1200 都在 useState 初始化器里同步读 matchMedia
// ⇒ 翻开关必须在 render 前。
let narrowMatches = false;
let narrowLayoutMatches = false;
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: q === "(max-width: 1439px)" ? narrowMatches
      : q === "(max-width: 1200px)" ? narrowLayoutMatches : false,
    media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ApiCaseView from "./ApiCaseView";
import { useAuth } from "../../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function row(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: "c1", name: "下单成功", priority: "P1", definition_id: "d1",
    definition_name: "创建订单", definition_method: "POST", definition_path: "/order/create",
    owner_id: "u1", owner_name: "张三", last_run_status: "passed",
    last_run_at: "2026-12-07T18:00:00+00:00", env_name: "测试环境",
    updated_at: "2026-12-06T10:00:00+00:00", ...over };
}

function stubFetch(): void {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const resp = (json: unknown) => ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.includes("/api-case-view")) return resp({ items: [row()], next_cursor: null, total: 1 });
    return resp({ items: [], next_cursor: null });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  cleanup();
  narrowMatches = false; narrowLayoutMatches = false;
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  stubFetch();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderView(): void {
  render(<MemoryRouter><ApiCaseView /></MemoryRouter>);
}
function thTexts(): string[] {
  return Array.from(document.querySelectorAll(".ant-table-thead th"))
    .map((n) => (n.textContent ?? "").trim()).filter(Boolean);
}
async function ready(): Promise<void> {
  await screen.findByTestId("apicase-table");
  await waitFor(() => expect(thTexts()).toContain("用例名"));
}
function tableWidth(): number {
  const el = document.querySelector(".ant-table-content table") as HTMLElement | null;
  if (!el) throw new Error("找不到 .ant-table-content table：滚动锚点变了，本例断言面失效");
  return Number(el.style.width.replace("px", ""));
}

describe("D855 跨定义 CASE 视图：窄档两级收列", () => {
  it("宽档默认列集：用例名/所属接口/优先级/最近结果/最近运行时间/操作 + 勾选；环境/更新时间默认藏", async () => {
    renderView();
    await ready();
    expect(thTexts()).toEqual(["用例名", "所属接口", "优先级", "最近结果", "最近运行时间", "操作"]);
    expect(document.querySelectorAll(".ant-table-thead th")).toHaveLength(7);
  });

  it("≤1439 收「最近运行时间」：表头消失、表宽按声明 120 变窄；≤1200 再收「最近结果」", async () => {
    renderView();
    await ready();
    const wideWidth = tableWidth();
    cleanup(); narrowMatches = true; narrowLayoutMatches = false;
    renderView();
    await ready();
    expect(thTexts()).toEqual(["用例名", "所属接口", "优先级", "最近结果", "操作"]);
    expect(tableWidth()).toBe(wideWidth - 120);
    cleanup(); narrowMatches = true; narrowLayoutMatches = true;
    renderView();
    await ready();
    expect(thTexts()).toEqual(["用例名", "所属接口", "优先级", "操作"]);
    expect(tableWidth()).toBe(wideWidth - 120 - 104);
  });

  it("窄档收列不动列设置：两列仍勾着、仍在清单里；宽屏回来列原样回来", async () => {
    narrowMatches = true; narrowLayoutMatches = true;
    renderView();
    await ready();
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    for (const k of ["lastat", "result"]) {
      const r = within(panel).getByTestId("lt-colrow-" + k);
      expect((within(r).getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
    }
    cleanup(); narrowMatches = false; narrowLayoutMatches = false;
    renderView();
    await ready();
    expect(thTexts()).toContain("最近运行时间");
    expect(thTexts()).toContain("最近结果");
  });
});
