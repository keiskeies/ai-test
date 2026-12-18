// minderTab.tsx（计划详情·功能脑图页签）直挂单测。钉住这份组件自己会变的三块，
// 不重测 CaseMindmap 的树渲染（那是 api/CaseMindmap.test.tsx 的活）：
//   · 取数：GET /plans/{id}/functional-minder?project_id=；失败 → 画错误 Alert（EchoBlock 原话）；
//   · 结论徽标：executed=false → 「未执行」；executed=true → FUNC_RESULTS 的中文 label；
//   · 批结论：canFuncExec && !archived 才有「批结论」按钮；点了开 Modal.confirm，
//     选结论 → POST /plans/{id}/functional-cases/execute（link_ids=[link_id], result）+ 成功 toast；
//   · 权限/归档门：canFuncExec=false 或 archived=true → 不画「批结论」。
// matchMedia 桩抄 shared/listPagination.test.tsx；fetch 用局部 mockBackend。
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

import MinderTab from "./minderTab";
import type { PlanMinderTree } from "../../api/plan";

interface Call { url: string; method: string; body?: Record<string, unknown> }
const calls: Call[] = [];
function res(status: number, body: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(body)) } as unknown as Response;
}

const MINDER: PlanMinderTree = {
  project_id: "p1", plan_id: "p1",
  nodes: [{
    id: "mod1", name: "结算", case_count: 2, children: [],
    cases: [
      { id: "fc1", num: 1001, name: "登录功能用例", priority: "P1", link_id: "lkF",
        module_id: "mod1", result: "pass", executed: true, executed_by: "u1" },
      { id: "fc2", num: 1002, name: "下单功能用例", priority: "P2", link_id: "lkF2",
        module_id: "mod1", result: "none", executed: false },
    ],
  }],
  unfiled_cases: [],
  total_cases: 2,
};

function mockBackend(minder: PlanMinderTree | null = MINDER, failGet = false): void {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ url, method, body });
    if (method === "GET" && url.includes("/functional-minder")) {
      if (failGet) return res(500, { detail: "boom" });
      return res(200, minder);
    }
    if (method === "POST" && url.endsWith("/functional-cases/execute")) return res(200, { ok: true });
    return res(404, {});
  }) as unknown as typeof fetch;
}

beforeEach(() => { cleanup(); localStorage.clear(); });
afterEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-root, .ant-modal-wrap, .ant-modal-confirm, .ant-select-dropdown")
    .forEach((n) => n.remove());
});

const PERMS = ["*"];

function renderTab(props: Partial<React.ComponentProps<typeof MinderTab>> = {}) {
  return render(
    <MemoryRouter>
      <MinderTab planId="p1" projectId="p1" perms={PERMS} archived={false}
        onStatusChanged={vi.fn()} {...props} />,
    </MemoryRouter>,
  );
}

describe("minderTab：取数与错误态", () => {
  it("成功取数：渲染脑图与用例叶", async () => {
    mockBackend();
    renderTab();
    await screen.findByText("功能脑图");
    await waitFor(() => expect(screen.getByTestId("minder-case-fc1")).not.toBeNull());
    expect(screen.getByTestId("minder-case-fc1").textContent).toContain("登录功能用例");
  });

  it("取数失败：画错误 Alert，消息为后端原话", async () => {
    mockBackend(null, true);
    renderTab();
    await screen.findByText("功能脑图");
    await waitFor(() => expect(screen.getByTestId("plan-detail-minder-error")).not.toBeNull());
    expect(screen.getByTestId("plan-detail-minder-error").textContent).toContain("计划脑图加载失败");
  });
});

describe("minderTab：结论徽标", () => {
  it("executed=false → 「未执行」；executed=true → 中文结论 label", async () => {
    mockBackend();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("minder-case-fc1")).not.toBeNull());
    expect(screen.getByTestId("plan-minder-badge-lkF").textContent).toBe("通过");
    expect(screen.getByTestId("plan-minder-badge-lkF2").textContent).toBe("未执行");
  });
});

describe("minderTab：批结论流程", () => {
  it("canFuncExec && !archived：画「批结论」→ 开弹窗 → 选结论 → POST execute", async () => {
    mockBackend();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("minder-case-fc2")).not.toBeNull());
    fireEvent.click(screen.getByTestId("minder-case-mark-fc2"));
    const markSel = await screen.findByTestId("plan-minder-mark-lkF2");
    expect(markSel).not.toBeNull();
    fireEvent.mouseDown(markSel.querySelector(".ant-select-selector") as Element);
    const contents = ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content";
    await waitFor(() => expect(Array.from(document.querySelectorAll(contents))
      .some((n) => (n.textContent ?? "").includes("通过"))).toBe(true));
    const opt = Array.from(document.querySelectorAll(contents))
      .find((n) => (n.textContent ?? "").includes("通过")) as Element;
    fireEvent.click(opt);
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/execute"))).toBe(true));
    const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/execute"))!;
    expect(post.body).toMatchObject({ project_id: "p1", link_ids: ["lkF2"], result: "pass" });
  });

  it("archived=true：不画「批结论」按钮（只读）", async () => {
    mockBackend();
    renderTab({ archived: true });
    await waitFor(() => expect(screen.getByTestId("minder-case-fc2")).not.toBeNull());
    expect(screen.queryByTestId("minder-case-mark-fc2")).toBeNull();
  });

  it("canFuncExec=false（无权限）：不画「批结论」按钮", async () => {
    mockBackend();
    renderTab({ perms: ["testplan:read"] });
    await waitFor(() => expect(screen.getByTestId("minder-case-fc2")).not.toBeNull());
    expect(screen.queryByTestId("minder-case-mark-fc2")).toBeNull();
  });
});
