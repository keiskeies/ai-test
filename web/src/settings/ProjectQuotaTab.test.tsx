// 项目配额（settings/ProjectQuotaTab.tsx，0130）：钉住权限门 + 默认配额/项目列表/抽屉三段闭环。
//   ① 非系统管理员 → 画 locked 态（project-quota-locked），一条请求都不发；
//   ② 系统管理员 → /system/workspaces/query 取空间，随后默认配额 GET/POST 与项目列表 GET；
//      保存默认配额 body 带全量扩展字段（limits/enabled_modules/max_threads/duration/vum_total/resource_pool）；
//   ③ 列表行 Tag 三态（未配置/使用默认/自定义）+ 行操作（查看/设置、重置、删除）；
//   ④ 抽屉：未配置提示、超限文案区分硬拦截、保存/重置/删除 body 逐字（target_project_id 顶层）。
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

import ProjectQuotaTab from "./ProjectQuotaTab";
import { useAuth } from "../auth/store";

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

const WS = { id: "w1", org_id: "o1", org_name: "研发", name: "核心空间", member_count: 1, project_count: 1, my_role: "SYSTEM_ADMIN", created_at: null };

const DEF = {
  workspace_id: "w1",
  limits: { member: 20, project: null, api: null, performance: null, resource_pool: null },
  enabled_modules: { workstation: true, track: true, api: true, ui: true, performance: true, report: true },
  max_threads: 4, duration: 60, vum_total: 1000, resource_pool: ["pool-a"],
  updated_by: "admin", updated_at: "2026-12-01T00:00:00+00:00",
};

const ROW_CUSTOM = {
  project_id: "p1", project_name: "订单项目", workspace_id: "w1", workspace_name: "核心空间",
  configured: true, use_default: false, limits: { member: 5 },
  enabled_modules: { workstation: true, track: false, api: true, ui: true, performance: true, report: true },
  max_threads: 2, duration: 30, vum_total: 500, vum_used: 120, resource_pool: ["pool-a"],
  hard_enforce: true, usage: { member: 1 }, exceeded: ["vum"], updated_by: "admin",
};
const ROW_UNSET = {
  ...ROW_CUSTOM, project_id: "p2", project_name: "未配置项目", configured: false, use_default: false,
  limits: {}, max_threads: null, duration: null, vum_total: null, vum_used: null,
  resource_pool: [], exceeded: [],
};

const DETAIL_CUSTOM = {
  project_id: "p1", project_name: "订单项目", workspace_id: "w1", configured: true, use_default: false,
  limits: { member: 5, project: null, api: null, performance: null, resource_pool: null },
  enabled_modules: { workstation: true, track: false, api: true, ui: true, performance: true, report: true },
  max_threads: 2, duration: 30, vum_total: 500, vum_used: 120, resource_pool: ["pool-a"],
  hard_enforce: true, defaults: {}, usage: { member: 1, project: 0, api: 0, performance: 0, resource_pool: 0 },
  exceeded: ["vum"], updated_by: "admin", updated_at: "2026-12-01T00:00:00+00:00",
};

let detailOver: Record<string, unknown> = {};

beforeEach(() => {
  cleanup();
  document.querySelectorAll(".ant-modal-root, .ant-modal-confirm, .ant-drawer-root").forEach((n) => n.remove());
  calls.length = 0;
  detailOver = {};
  useAuth.setState({
    user: { id: "u1", account: "admin", name: "管理员", email: null, is_system_admin: true, status: "active" },
    project: null,
    ready: true,
  });
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = null;
    if (typeof init?.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    calls.push({ url, method, body });
    if (url.includes("/system/workspaces/query")) return resp(200, { items: [WS] });
    if (url.includes("/system/workspaces/projects/query")) return resp(200, { items: [] });
    if (url.includes("/system/projects/quota/list")) return resp(200, { items: [ROW_CUSTOM, ROW_UNSET] });
    if (url.includes("/system/projects/quota/default/update")) return resp(200, DEF);
    if (url.includes("/system/projects/quota/default")) return resp(200, DEF);
    if (url.includes("/system/projects/quota/update")) return resp(200, { ...DETAIL_CUSTOM, ...detailOver });
    if (url.includes("/system/projects/quota/reset")) return resp(200, { ...DETAIL_CUSTOM, use_default: true, limits: {}, max_threads: null, duration: null, vum_total: null, resource_pool: [], exceeded: [] });
    if (url.includes("/system/projects/quota/delete")) return resp(200, { ok: true });
    if (url.includes("/system/projects/quota?")) return resp(200, { ...DETAIL_CUSTOM, ...detailOver });
    return resp(200, {});
  }) as unknown as typeof fetch;
});

describe("ProjectQuotaTab（0130 项目配额）", () => {
  it("① 非系统管理员：locked 态，零请求", () => {
    useAuth.setState({
      user: { id: "u2", account: "proj", name: "项目管理员", email: null, is_system_admin: false, status: "active" },
      project: { id: "p1", name: "订单项目", description: null, status: "active", my_role: "PROJECT_ADMIN", my_perms: ["*"] },
    });
    render(<ProjectQuotaTab />);
    expect(screen.getByTestId("project-quota-locked").textContent).toContain("没有项目配额管理权限");
    expect(calls.length).toBe(0);
  });

  it("② 系统管理员：拉空间 → 默认配额 GET + 项目列表 GET；保存默认带扩展字段", async () => {
    render(<ProjectQuotaTab />);
    await waitFor(() => expect(screen.getByTestId("project-quota-default-card")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("project-quota-row-p1")).toBeTruthy());
    const defaultGet = calls.find((c) => c.url.includes("/system/projects/quota/default?workspace_id=w1"));
    expect(defaultGet).toBeTruthy();
    const listCall = calls.find((c) => c.url.includes("/system/projects/quota/list"));
    const listUrl = new URL(listCall!.url, "http://x");
    expect(listUrl.searchParams.get("workspace_id")).toBe("w1");

    // 列表三态 Tag
    expect(screen.getByTestId("project-quota-custom-p1").textContent).toBe("自定义");
    expect(screen.getByTestId("project-quota-unset-p2").textContent).toBe("未配置");

    // 默认配额保存：body 逐字段
    fireEvent.click(screen.getByTestId("project-quota-default-save"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/system/projects/quota/default/update"))).toBe(true));
    const save = calls.find((c) => c.url.includes("/system/projects/quota/default/update"))!;
    expect(save.body).toEqual({
      workspace_id: "w1",
      limits: { member: 20, project: null, api: null, performance: null, resource_pool: null },
      enabled_modules: { workstation: true, track: true, api: true, ui: true, performance: true, report: true },
      max_threads: 4, duration: 60, vum_total: 1000, resource_pool: ["pool-a"],
    });
  });

  it("③ 抽屉：未配置提示 + 硬拦截超限文案；保存/重置/删除 body 逐字", async () => {
    detailOver = { configured: false };
    render(<ProjectQuotaTab />);
    await waitFor(() => expect(screen.getByTestId("project-quota-edit-p1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("project-quota-edit-p1"));
    await waitFor(() => expect(screen.getByTestId("project-quota-drawer")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("project-quota-exceeded")).toBeTruthy());
    expect(screen.getByTestId("project-quota-unconfigured")).toBeTruthy();
    expect(screen.getByTestId("project-quota-exceeded").textContent).toContain("硬拦截开启，超限的新增会被拒绝");

    const drawer = screen.getByTestId("project-quota-drawer");
    fireEvent.click(within(drawer).getByTestId("project-quota-save"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/system/projects/quota/update"))).toBe(true));
    const upd = calls.find((c) => c.url.includes("/system/projects/quota/update"))!;
    expect(upd.body).toEqual({
      target_project_id: "p1",
      use_default: false,
      limits: { member: 5, project: null, api: null, performance: null, resource_pool: null },
      enabled_modules: { workstation: true, track: false, api: true, ui: true, performance: true, report: true },
      max_threads: 2, duration: 30, vum_total: 500, vum_used: 120,
      resource_pool: ["pool-a"],
    });

    // 重置：确认弹窗点「重置」才 POST
    fireEvent.click(within(drawer).getByTestId("project-quota-reset"));
    await waitFor(() => expect(document.querySelector(".ant-modal-confirm")).toBeTruthy());
    const box = document.querySelector(".ant-modal-confirm") as HTMLElement;
    fireEvent.click(within(box).getByRole("button", { name: /重\s*置/ }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/system/projects/quota/reset"))).toBe(true));
    expect(calls.find((c) => c.url.includes("/system/projects/quota/reset"))!.body).toEqual({ target_project_id: "p1" });

    // 删除
    fireEvent.click(within(drawer).getByTestId("project-quota-delete"));
    await waitFor(() => expect(document.querySelectorAll(".ant-modal-confirm").length).toBeGreaterThan(0));
    const boxes = Array.from(document.querySelectorAll(".ant-modal-confirm")) as HTMLElement[];
    const delBox = boxes[boxes.length - 1];
    fireEvent.click(within(delBox).getByRole("button", { name: /删\s*除/ }));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/system/projects/quota/delete"))).toBe(true));
    expect(calls.find((c) => c.url.includes("/system/projects/quota/delete"))!.body).toEqual({ target_project_id: "p1" });
  });

  it("④ 未开硬拦截时超限文案是「只告警不阻断」", async () => {
    detailOver = { hard_enforce: false };
    render(<ProjectQuotaTab />);
    await waitFor(() => expect(screen.getByTestId("project-quota-edit-p1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("project-quota-edit-p1"));
    await waitFor(() => expect(screen.getByTestId("project-quota-exceeded")).toBeTruthy());
    expect(screen.getByTestId("project-quota-exceeded").textContent).toContain("只告警不阻断");
  });
});
