// 配额 Tab 0130 扩展（settings/QuotaTab.tsx）：钉住新增字段与恢复默认/删除三段动作。
//   ① 编辑抽屉加载 max_threads/duration/vum_total/vum_used/use_default/resource_pool，
//      非默认保存 body 带 use_default:false 与全部扩展字段（含 limits/enabled_modules/hard_enforce）；
//   ② 行菜单「恢复默认」「删除配额」必须确认后分别 POST /quota/reset、/quota/delete，body {workspace_id}；
//   ③ 平台默认值 Modal 保存 body 带扩展字段（max_threads/duration/vum_total/resource_pool）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import QuotaTab from "./QuotaTab";

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

const ROW = {
  workspace_id: "w1", workspace_name: "核心空间", org_name: "研发中心",
  member_count: 2, project_count: 1, hard_enforce: false, my_role: "SYSTEM_ADMIN",
  limits: { member: 3, project: null, api: null, performance: null, resource_pool: null },
  max_threads: 8, duration: 120, vum_total: 900, vum_used: 50,
  use_default: false, resource_pool: ["pool-x"],
};

const EMPTY_LIMITS = { member: null, project: null, api: null, performance: null, resource_pool: null };
const ALL_MODULES = { workstation: true, track: true, api: true, ui: true, performance: true, report: true };

const DETAIL = {
  workspace_id: "w1",
  limits: { ...EMPTY_LIMITS, member: 3 },
  defaults: { ...EMPTY_LIMITS },
  usage: { member: 1, project: 0, api: 0, performance: 0, resource_pool: 0 },
  enabled_modules: ALL_MODULES,
  hard_enforce: false,
  exceeded: [],
  updated_by: "admin",
  max_threads: 8, duration: 120, vum_total: 900, vum_used: 50,
  use_default: false, resource_pool: ["pool-x"],
  defaults_extra: { max_threads: 4, duration: 60, vum_total: 500, resource_pool: [] },
};

const DEFAULTS = {
  limits: { ...EMPTY_LIMITS, member: 10 },
  enabled_modules: ALL_MODULES,
  max_threads: 4, duration: 60, vum_total: 500, resource_pool: ["pool-a"],
};

beforeEach(() => {
  cleanup();
  document.querySelectorAll(".ant-modal-root, .ant-modal-confirm, .ant-drawer-root, .ant-dropdown").forEach((n) => n.remove());
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = null;
    if (typeof init?.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    calls.push({ url, method, body });
    if (url.includes("/system/workspaces/quota/query")) return resp(200, { items: [ROW] });
    if (url.includes("/system/workspaces/quota/get")) return resp(200, DETAIL);
    if (url.includes("/system/workspaces/quota/update")) return resp(200, DETAIL);
    if (url.includes("/system/workspaces/quota/reset")) return resp(200, DETAIL);
    if (url.includes("/system/workspaces/quota/delete")) return resp(200, { ok: true });
    if (url.includes("/system/quota/defaults/get")) return resp(200, DEFAULTS);
    if (url.includes("/system/quota/defaults/update")) return resp(200, DEFAULTS);
    return resp(200, {});
  }) as unknown as typeof fetch;
});

describe("QuotaTab 0130 扩展字段与恢复默认/删除", () => {
  it("① 编辑抽屉加载扩展字段；保存带 use_default:false + 全部扩展字段", async () => {
    render(<QuotaTab isSysAdmin />);
    await waitFor(() => expect(screen.getByTestId("quota-edit-w1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("quota-edit-w1"));
    await waitFor(() => expect(screen.getByTestId("quota-drawer")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("quota-max-threads")).toBeTruthy());
    expect((screen.getByTestId("quota-max-threads") as HTMLInputElement).value).toBe("8");
    expect((screen.getByTestId("quota-duration") as HTMLInputElement).value).toBe("120");
    expect((screen.getByTestId("quota-vum-total") as HTMLInputElement).value).toBe("900");
    expect((screen.getByTestId("quota-vum-used") as HTMLInputElement).value).toBe("50");
    expect(screen.getByTestId("quota-drawer").textContent).toContain("平台默认 4");

    fireEvent.click(screen.getByTestId("quota-save"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/system/workspaces/quota/update"))).toBe(true));
    const upd = calls.find((c) => c.url.includes("/system/workspaces/quota/update"))!;
    expect(upd.body).toEqual({
      workspace_id: "w1",
      use_default: false,
      hard_enforce: false,
      limits: { member: 3, project: null, api: null, performance: null, resource_pool: null },
      enabled_modules: ALL_MODULES,
      max_threads: 8, duration: 120, vum_total: 900, vum_used: 50,
      resource_pool: ["pool-x"],
    });
  });

  it("② 恢复默认/删除必须确认后 POST，body 只有 workspace_id", async () => {
    render(<QuotaTab isSysAdmin />);
    await waitFor(() => expect(screen.getByTestId("quota-row-actions-w1-more")).toBeTruthy());

    // 恢复默认
    fireEvent.click(screen.getByTestId("quota-row-actions-w1-more"));
    await waitFor(() => expect(document.querySelector('[data-testid="quota-reset-w1"]')).toBeTruthy());
    fireEvent.click(document.querySelector('[data-testid="quota-reset-w1"]') as HTMLElement);
    await waitFor(() => expect(screen.getByText("恢复为平台默认配额？", { selector: ".ant-modal-confirm-title" })).toBeTruthy());
    expect(calls.some((c) => c.url.includes("/quota/reset"))).toBe(false);
    let boxes = Array.from(document.querySelectorAll(".ant-modal-confirm")) as HTMLElement[];
    fireEvent.click(within(boxes[boxes.length - 1]).getByRole("button", { name: /恢复默认/ }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/system/workspaces/quota/reset"))).toBe(true));
    expect(calls.find((c) => c.url.includes("/system/workspaces/quota/reset"))!.body).toEqual({ workspace_id: "w1" });

    // 删除配额
    fireEvent.click(screen.getByTestId("quota-row-actions-w1-more"));
    await waitFor(() => expect(document.querySelector('[data-testid="quota-delete-w1"]')).toBeTruthy());
    fireEvent.click(document.querySelector('[data-testid="quota-delete-w1"]') as HTMLElement);
    await waitFor(() => expect(screen.getByText("删除该空间的配额配置？", { selector: ".ant-modal-confirm-title" })).toBeTruthy());
    expect(calls.some((c) => c.url.includes("/quota/delete"))).toBe(false);
    boxes = Array.from(document.querySelectorAll(".ant-modal-confirm")) as HTMLElement[];
    fireEvent.click(within(boxes[boxes.length - 1]).getByRole("button", { name: /删\s*除/ }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/system/workspaces/quota/delete"))).toBe(true));
    expect(calls.find((c) => c.url.includes("/system/workspaces/quota/delete"))!.body).toEqual({ workspace_id: "w1" });
  });

  it("③ 平台默认值保存 body 带 max_threads/duration/vum_total/resource_pool", async () => {
    render(<QuotaTab isSysAdmin />);
    await waitFor(() => expect(screen.getByTestId("quota-defaults")).toBeTruthy());
    fireEvent.click(screen.getByTestId("quota-defaults"));
    await waitFor(() => expect(screen.getByTestId("quota-defaults-modal")).toBeTruthy());
    await waitFor(() => expect((screen.getByTestId("quota-default-max-threads") as HTMLInputElement).value).toBe("4"));
    const modal = screen.getByTestId("quota-defaults-modal").closest(".ant-modal") as HTMLElement;
    fireEvent.click(within(modal).getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/system/quota/defaults/update"))).toBe(true));
    const upd = calls.find((c) => c.url.includes("/system/quota/defaults/update"))!;
    expect(upd.body).toEqual({
      limits: { member: 10, project: null, api: null, performance: null, resource_pool: null },
      enabled_modules: ALL_MODULES,
      max_threads: 4, duration: 60, vum_total: 500, resource_pool: ["pool-a"],
    });
  });
});
