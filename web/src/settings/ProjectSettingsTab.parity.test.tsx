// 0132 项目设置：应用配置键读写、误报库 SENDED 锁定/error_code/分页/批量删除。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({ matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
});
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

import ProjectSettingsTab from "./ProjectSettingsTab";
import { resetProjectApps } from "../shared/projectApps";
import { antdThemeFor } from "../ui/antdTheme";
import type { AppConfigItem, FakeErrorRule } from "../api/projectSettings";

const KEYS = ["mock.enable"];
const calls: { url: string; method: string; body: unknown }[] = [];
const RULE: FakeErrorRule = {
  id: "r1", project_id: "p1", name: "超时即误报", pattern: "timeout", error_code: "TIMEOUT",
  status: "EDIT", subject: "any", match_type: "contains", description: null, enabled: true,
  created_by: null, created_by_name: "张三", created_at: "2026-11-24T10:00:00+08:00",
  updated_at: null,
};
const RULE2: FakeErrorRule = { ...RULE, id: "r2", name: "平台下发", error_code: "SENDED_ERR",
  status: "SENDED", created_by_name: "李四" };
const CONFIG: AppConfigItem = {
  key: "api.url_repeatable", ms_key: "api.url.repeatable", group: "接口测试",
  label: "URL 可重复", kind: "bool", value: false, default: false,
  description: "允许同一接口下 URL 重复", options: [], min: null, max: null,
};
const WRITE_ALL = ["project:application:update", "project:fake_error:create",
  "project:fake_error:update", "project:fake_error:delete",
  "env:group:create", "env:group:update", "env:group:delete",
  "project:script:create", "project:script:update", "project:script:delete"];

function resp(status: number, body: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(body)) } as unknown as Response;
}

beforeEach(() => {
  cleanup(); calls.length = 0; resetProjectApps(); localStorage.clear();
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, method, body });
    if (url.includes("/project-applications?")) {
      return resp(200, { items: KEYS.map((k) => ({ key: k, group: "接口测试", label: k,
        description: "d", default: false, enabled: false })) });
    }
    if (url.includes("/project-app-configs?") && method === "GET") {
      return resp(200, { items: [CONFIG] });
    }
    if (url.includes("/project-app-configs/") && method === "PATCH") {
      return resp(200, { ...CONFIG, value: body?.value });
    }
    if (url.includes("/fake-errors/batch-delete") && method === "POST") {
      return resp(200, { ok: true, affected: 1 });
    }
    if (/\/fake-errors\/r\d$/.test(url) && method === "PATCH") {
      return resp(200, { ...RULE, ...(body as object) });
    }
    if (url.includes("/fake-errors") && method === "GET") {
      return resp(200, { items: [RULE, RULE2], total: 2 });
    }
    throw new Error("未 mock: " + method + " " + url);
  }) as unknown as typeof fetch;
});
afterEach(cleanup);

function renderTab(): void {
  render(<ConfigProvider theme={antdThemeFor("light")}>
    <ProjectSettingsTab projectId="p1" perms={WRITE_ALL} canSaveView={false} canDeleteView={false} />
  </ConfigProvider>);
}

describe("ProjectSettingsTab 0132", () => {
  it("应用配置区块渲染并可拨 bool 开关（PATCH value），权威值只在服务端返回后更新", async () => {
    renderTab();
    const sw = await screen.findByTestId("appcfg-api.url_repeatable");
    fireEvent.click(sw);
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH"
      && c.url.includes("/project-app-configs/api.url_repeatable"))).toBe(true));
    expect((calls.find((c) => c.method === "PATCH")!.body as { value?: boolean }).value).toBe(true);
  });

  it("误报库：SENDED 行禁用编辑/删除/启停；error_code 与创建人渲染", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fe-table")).toBeTruthy());
    expect(screen.getByText("TIMEOUT")).toBeTruthy();
    expect(screen.getByText("SENDED_ERR")).toBeTruthy();
    expect(screen.getByText("李四")).toBeTruthy();
    const edits = screen.getAllByTestId("fe-edit");
    expect(edits[1].hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("fe-enabled-r2").hasAttribute("disabled")).toBe(true);
    fireEvent.click(screen.getByTestId("fe-enabled-r1"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH"
      && c.url.endsWith("/fake-errors/r1"))).toBe(true));
    expect((calls.find((c) => c.method === "PATCH")!.body as { enabled?: boolean }).enabled)
      .toBe(false);
    fireEvent.click(screen.getAllByTestId("fe-row-actions-more")[1]);
    const del = await screen.findByTestId("fe-del");
    expect(del.closest("li")?.getAttribute("aria-disabled")).toBe("true");
  });

  it("批量删除：勾选后从行首批量菜单确认并发 POST /fake-errors/batch-delete", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fe-table")).toBeTruthy());
    await waitFor(() => expect(document.querySelectorAll(
      ".ant-table-tbody input[type=checkbox]").length).toBeGreaterThanOrEqual(2));
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(
      ".ant-table-tbody input[type=checkbox]"));
    fireEvent.click(boxes[0]); fireEvent.click(boxes[1]);
    const trigger = await waitFor(() => {
      const t = document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]');
      expect(t).not.toBeNull();
      return t!;
    });
    fireEvent.click(trigger);
    fireEvent.click(await screen.findByTestId("fe-batch-delete"));
    await screen.findByText("删除选中的 2 条误报规则？", { selector: ".ant-modal-confirm-title" });
    const ok = Array.from(document.querySelectorAll<HTMLElement>(".ant-modal-confirm-btns button"))
      .find((b) => /^删\s*除$/.test((b.textContent ?? "").trim()))!;
    fireEvent.click(ok);
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.includes("/fake-errors/batch-delete"))).toBe(true));
    expect((calls.find((c) => c.url.includes("/fake-errors/batch-delete"))!.body as {
      rule_ids?: string[] }).rule_ids).toEqual(["r1", "r2"]);
  });
});
