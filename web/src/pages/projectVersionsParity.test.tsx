// 0132 版本管理对齐测试：行内状态/最新开关、保存并新建、删除前预检。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ConfigProvider } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

import ProjectVersionsPage from "./projectVersions";
import { useAuth } from "../auth/store";
import type { ProjectVersion } from "../api/version";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const LATEST: ProjectVersion = {
  id: "v1", project_id: "p1", name: "v1.0.0", description: "系统默认版本",
  status: "open", latest: true, publish_time: null, start_time: null, end_time: null,
  create_user: "u1", create_user_name: "张三", usage_count: 3,
  created_at: "2026-11-24T10:00:00+00:00", updated_at: "2026-11-24T10:00:00+00:00",
};
const OLD: ProjectVersion = { ...LATEST, id: "v2", name: "v0.9.0", description: null,
  latest: false, usage_count: 0 };

type Call = { url: string; method: string; body?: Record<string, unknown> };
let calls: Call[] = [];
let deleteCheck: Record<string, unknown> | null = null;
let patches = 0;

function mockBackend() {
  calls = []; deleteCheck = null; patches = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
    calls.push({ url, method, body });
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.includes("/project-versions?") && method === "GET") {
      return resp({ items: [LATEST, OLD], next_cursor: null, total: 2 });
    }
    if (/\/project-versions\/[^?]+\/delete-check/.test(url)) {
      return resp(deleteCheck ?? { version_id: "v2", can_delete: true, latest: false,
        in_use: false, blockers: [], usage: null });
    }
    if (url.endsWith("/project-versions") && method === "POST") {
      return resp({ ...LATEST, ...(body ?? {}), id: "v3", latest: false }, 201);
    }
    if (url.includes("/project-version-enable") && method === "GET") {
      return resp({ project_id: "p1", enabled: true });
    }
    if (url.includes("/project-version-enable") && method === "POST") {
      return resp({ project_id: "p1", enabled: Boolean(body?.enabled) });
    }
    if (url.includes("/project-versions/") && method === "POST" && url.endsWith("/delete")) {
      return resp({ ok: true });
    }
    if (url.includes("/project-versions/") && method === "POST" && url.endsWith("/set-latest")) {
      return resp({ ...OLD, latest: true, status: "open" });
    }
    if (/\/project-versions\//.test(url) && method === "PATCH") {
      patches += 1;
      return resp({ ...LATEST, ...(body ?? {}) });
    }
    return resp({ items: [], next_cursor: null });
  }) as unknown as typeof fetch;
}

function renderPage() {
  return render(<ConfigProvider><MemoryRouter><ProjectVersionsPage /></MemoryRouter></ConfigProvider>);
}

beforeEach(() => {
  cleanup(); localStorage.clear(); mockBackend();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

describe("版本管理 0132 对齐", () => {
  it("行内状态开关发 PATCH status；最新版开关禁用、非最新版点了走 set-latest", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("version-status-v1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("version-status-v1"));
    await waitFor(() => expect(patches).toBe(1));
    const patch = calls.find((c) => c.method === "PATCH")!;
    expect(patch.url).toContain("/project-versions/v1");
    expect(patch.body).toMatchObject({ status: "closed" });
    // D854：「最新版」列默认收起（首屏 ≤8 列），本用例要测它就在列设置里勾回来。
    fireEvent.click(screen.getByTestId("lt-cols"));
    const colPanel = await screen.findByTestId("lt-col-panel");
    fireEvent.click(within(within(colPanel).getByTestId("lt-colrow-latest")).getByRole("checkbox"));
    await waitFor(() => expect(screen.getByTestId("version-latest-v1")).not.toBeNull());
    expect(screen.getByTestId("version-latest-v1").hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByTestId("version-latest-v2"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.endsWith("/project-versions/v2/set-latest"))).toBe(true));
  });

  it("保存并新建：第一次 POST 后弹窗不关、名称清空，可继续录第二条", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("version-new")).not.toBeNull());
    fireEvent.click(screen.getByTestId("version-new"));
    fireEvent.change(await screen.findByTestId("version-field-name"), { target: { value: "v2.0.0" } });
    fireEvent.click(screen.getByTestId("version-save-new"));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST"
      && c.url.endsWith("/project-versions")).length).toBe(1));
    await waitFor(() => expect((screen.getByTestId("version-field-name") as HTMLInputElement).value)
      .toBe(""));
    fireEvent.change(screen.getByTestId("version-field-name"), { target: { value: "v2.1.0" } });
    fireEvent.click(screen.getByTestId("version-save-new"));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST"
      && c.url.endsWith("/project-versions")).length).toBe(2));
  });

  it("删除前预检：can_delete=false 时展示阻断原因，不弹删除确认也不发 delete", async () => {
    deleteCheck = { version_id: "v2", can_delete: false, latest: false, in_use: true,
      blockers: ["仍被功能用例引用：2 项"], usage: { version_id: "v2", functional_case: 2,
        scenario: 0, api_definition: 0, api_case: 0, perf_case: 0, total: 2 } };
    renderPage();
    await waitFor(() => expect(screen.getByTestId("version-edit-v0.9.0")).not.toBeNull());
    fireEvent.click(screen.getAllByTestId("projectVersions-row-actions-more")[1]);
    fireEvent.click(await screen.findByTestId("version-delete-v0.9.0"));
    await screen.findByText("版本「v0.9.0」现在不能删除", { selector: ".ant-modal-confirm-title" });
    expect(screen.getByText(/仍被功能用例引用/)).not.toBeNull();
    expect(screen.queryByText("删除版本「v0.9.0」？", { selector: ".ant-modal-confirm-title" }))
      .toBeNull();
    expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/delete"))).toBe(false);
  });

  it("筛选/排序控件把参数送进列表请求", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("version-filter-status")).not.toBeNull());
    fireEvent.mouseDown(screen.getByTestId("version-filter-status").querySelector(".ant-select-selector")!);
    const dd = Array.from(document.querySelectorAll<HTMLElement>(".ant-select-dropdown"))
      .filter((d) => !d.className.includes("ant-select-dropdown-hidden")).at(-1)!;
    const opt = Array.from(dd.querySelectorAll<HTMLElement>(".ant-select-item-option-content"))
      .find((n) => n.textContent === "已关闭")!;
    fireEvent.click(opt);
    await waitFor(() => {
      const last = [...calls].reverse().find((c) => c.url.includes("/project-versions?"))!;
      expect(last.url).toContain("status=closed");
      expect(last.url).toContain("order_by=created_at");
      expect(last.url).toContain("order_dir=desc");
    });
  });
});
