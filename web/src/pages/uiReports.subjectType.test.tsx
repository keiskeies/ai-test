// 0138：UI 报告列表「类型筛选」（ui_case / ui_scenario）——
// 下拉选中后请求带 subject_type（服务端按对象类型切片）；清除筛选把类型一起撤掉。
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App as AntApp } from "antd";
import UiReportsPage from "./uiReports";
import { useAuth } from "../auth/store";

if (!window.matchMedia) {
  window.matchMedia = ((query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}
if (!(globalThis as { ResizeObserver?: unknown }).ResizeObserver) {
  (globalThis as Record<string, unknown>).ResizeObserver = class {
    observe() {} unobserve() {} disconnect() {}
  };
}

type Call = { q: URLSearchParams };
let calls: Call[] = [];

const deepResp = (json: unknown, status = 200) =>
  ({ ok: status < 400, status,
     json: async () => JSON.parse(JSON.stringify(json)) as unknown }) as unknown as Response;

const ROW = {
  id: "r-1", subject_id: "c-1", subject_name: "登录后下单成功", trigger: "manual",
  env_name: "本地", created_by_name: "张三", status: "failed", subject_type: "ui_case",
  stats: { total: 3, pass: 1, fail: 2, skip: 0 }, pass_rate: 1 / 3, elapsed_ms: 4200,
  started_at: "2026-12-13T02:00:00",
};

function mockBackend(): void {
  calls = [];
  vi.stubGlobal("fetch", vi.fn(async (input: RequestInfo | URL) => {
    const u = new URL(String(input), "http://test");
    if (u.pathname === "/api/v1/ui-reports") {
      const q = new URLSearchParams(u.search);
      calls.push({ q });
      const st = q.get("subject_type");
      const items = !st || st === ROW.subject_type ? [ROW] : [];
      return deepResp({ items, next_cursor: null, total: items.length });
    }
    throw new Error("unmocked request: " + u.pathname);
  }));
}

function renderPage() {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: { id: "p1", name: "演示项目", status: "normal", my_role: "PROJECT_ADMIN", my_perms: ["*"] },
    ready: true,
  } as never);
  return render(
    <AntApp>
      <MemoryRouter initialEntries={["/ui/reports"]}>
        <UiReportsPage />
      </MemoryRouter>
    </AntApp>,
  );
}

async function pickSubjectType(label: string): Promise<void> {
  const sel = screen.getByTestId("ui-reports-filter-subject-type");
  fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
  const opt = await waitFor(() => {
    const found = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option"))
      .find((n) => (n.textContent ?? "") === label);
    if (!found) throw new Error("类型下拉里没这个选项: " + label);
    return found;
  });
  fireEvent.click(opt);
}

beforeEach(() => {
  cleanup();
  mockBackend();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("0138 UI 报告类型筛选", () => {
  it("默认不传 subject_type；选「场景」后请求带 subject_type=ui_scenario；清除筛选撤掉它", async () => {
    renderPage();
    await screen.findByText("登录后下单成功");
    expect(calls[0].q.get("subject_type")).toBeNull();

    await pickSubjectType("场景");
    await waitFor(() => expect(calls.some((c) => c.q.get("subject_type") === "ui_scenario")).toBe(true));

    fireEvent.click(screen.getByTestId("ui-reports-empty-clear"));
    await waitFor(() => {
      const last = calls[calls.length - 1].q;
      expect(last.get("subject_type")).toBeNull();
    });
  });
});
