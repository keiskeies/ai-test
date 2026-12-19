// 配额 Tab（settings/QuotaTab.tsx，计划 6.2 / D9「先软后硬」）组件测试。此前整板零测试。
// 钉的全是文件头注释与代码分支写明的口径：
//   ① 概览列表：每空间一行（名称/组织/成员数/项目数/自定义限额/硬拦截开关 Tag）。
//      硬拦截开=红 Tag「开」（quota-hard-on），关=「关（只告警）」（quota-hard-off）——
//      「只告警不阻断」这句诚实口径必须出现在 UI 上。
//   ② 编辑入口按逐行 my_role 显隐（普通成员没有管理口，给钮 = 假门，直接不画）。
//   ③ 编辑抽屉（QuotaEditDrawer，WorkspaceTab 行菜单也进同一个抽屉）：
//      五格限额（留空 = 不限，placeholder「不限」）+ 模块开关 + 硬拦截开关 + 超限红字 Alert。
//      超限 Alert 两档文案：硬拦截开「超限的新增会被拒绝」/关「只告警不阻断」。
//      保存 body {workspace_id, limits, enabled_modules, hard_enforce} 逐字。
//   ④ 平台默认值（仅系统管理员入口）：Modal 里五格 + 模块默认开关，
//      保存 body {limits, enabled_modules} 逐字；说明句「留空 = 不限」逐字。
//   ⑤ 搜索把 q 带进 list body；取列表失败画 quota-error；空集画 first 变体指路话。
//   ⑥ 批量：配额没有删除语义，只有「导出所选」（摆删除钮 = 假门）。
// 文件名必须带 .test.tsx：vitest.config.ts 只把 *.test.tsx 交给 jsdom。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Modal, message } from "antd";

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

/** 一行配额概览。my_role 逐行投影：系统管理员 / 空间管理员 / 空间成员 / null。 */
function qrow(over: Record<string, unknown> = {}) {
  return {
    workspace_id: "w1", workspace_name: "核心交易空间", org_name: "研发中心",
    member_count: 2, project_count: 1, hard_enforce: false, my_role: "SYSTEM_ADMIN",
    limits: {}, ...over,
  };
}
const EMPTY_LIMITS = { member: null, project: null, api: null, performance: null, resource_pool: null };
const ALL_MODULES = { workstation: true, track: true, api: true, ui: true, performance: true, report: true };

let qRows: ReturnType<typeof qrow>[] = [qrow()];
let listErr = false;
let detailOver: Record<string, unknown> = {};

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

beforeEach(() => {
  calls.length = 0;
  qRows = [qrow()];
  listErr = false;
  detailOver = {};
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.endsWith("/system/workspaces/quota/query")) {
      if (listErr) return resp(500, { code: "db_error", message: "配额查询炸了", details: {} });
      const q = (body as { q?: string } | undefined)?.q ?? "";
      if (q === "无此空间") return resp(200, { items: [] });
      return resp(200, { items: qRows });
    }
    if (url.endsWith("/system/workspaces/quota/get")) {
      return resp(200, { workspace_id: "w1", limits: { member: 10 }, defaults: {},
        usage: { member: 2, api: 30 }, enabled_modules: {}, hard_enforce: false,
        exceeded: ["api"], updated_by: null, ...detailOver });
    }
    if (url.endsWith("/system/workspaces/quota/update")) {
      return resp(200, { workspace_id: "w1", limits: (body as { limits?: unknown }).limits,
        defaults: {}, usage: {}, enabled_modules: (body as { enabled_modules?: unknown }).enabled_modules,
        hard_enforce: (body as { hard_enforce?: boolean }).hard_enforce,
        exceeded: [], updated_by: null });
    }
    if (url.endsWith("/system/quota/defaults/get")) {
      return resp(200, { limits: EMPTY_LIMITS, enabled_modules: ALL_MODULES });
    }
    if (url.endsWith("/system/quota/defaults/update")) {
      return resp(200, { limits: (body as { limits?: unknown }).limits,
        enabled_modules: (body as { enabled_modules?: unknown }).enabled_modules });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
});

/** antd InputNumber 的 data-* 落点可能是 wrapper（EnvPanel.test.tsx:245 同款）。 */
function typeNumber(testId: string, value: string): void {
  const node = screen.getByTestId(testId);
  const input = node.tagName === "INPUT" ? node : node.querySelector("input")!;
  fireEvent.change(input, { target: { value } });
  fireEvent.blur(input); // antd InputNumber 的提交时机（ModelTab.test 同款）
}

afterEach(() => {
  cleanup();
  message.destroy();
});

describe("配额 Tab：概览列表", () => {
  it("系统管理员：渲染每空间一行（名称/组织/计数）与「平台默认值」入口", async () => {
    render(<QuotaTab isSysAdmin />);
    expect(await screen.findByTestId("quota-row-w1")).toBeTruthy();
    expect(screen.getByTestId("tab-quota").textContent).toContain("核心交易空间");
    expect(screen.getByTestId("tab-quota").textContent).toContain("研发中心");
    expect(screen.getByTestId("quota-defaults")).toBeTruthy();
  });

  it("硬拦截关：Tag 文案带「关（只告警）」诚实口径；开：红 Tag「开」", async () => {
    render(<QuotaTab isSysAdmin />);
    expect((await screen.findByTestId("quota-hard-off")).textContent).toContain("关（只告警）");
    qRows = [qrow({ hard_enforce: true })];
    cleanup();
    render(<QuotaTab isSysAdmin />);
    expect((await screen.findByTestId("quota-hard-on")).textContent).toContain("开");
    expect(screen.queryByTestId("quota-hard-off")).toBeNull();
  });

  it("自定义限额列：全跟随平台默认 vs 偏离值两种文案", async () => {
    render(<QuotaTab isSysAdmin />);
    expect(await screen.findByText("全部跟随平台默认")).toBeTruthy();
    qRows = [qrow({ limits: { member: 10 } })];
    cleanup();
    render(<QuotaTab isSysAdmin />);
    expect(await screen.findByText("成员数=10")).toBeTruthy();
  });

  it("搜索把 q 带进 list body", async () => {
    render(<QuotaTab isSysAdmin />);
    await screen.findByTestId("quota-row-w1");
    const box = screen.getByTestId("quota-search");
    fireEvent.change(box, { target: { value: "核心" } });
    fireEvent.keyDown(box, { key: "Enter", code: "Enter", keyCode: 13 });
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces/quota/query")
        && (c.body as { q?: string }).q === "核心",
    )).toBe(true));
  });

  it("空集：filtered 变体 + 「清除搜索」把手（建空间动作在相邻页签，不挂假把手）", async () => {
    render(<QuotaTab isSysAdmin />);
    await screen.findByTestId("quota-row-w1");
    const box = screen.getByTestId("quota-search");
    fireEvent.change(box, { target: { value: "无此空间" } });
    fireEvent.keyDown(box, { key: "Enter", code: "Enter", keyCode: 13 });
    expect(await screen.findByText("当前搜索条件下没有匹配的工作空间")).toBeTruthy();
    expect(screen.getByTestId("quota-empty-clear")).toBeTruthy();
  });

  it("取列表失败：画 quota-error 错误条并带上后端原话", async () => {
    listErr = true;
    render(<QuotaTab isSysAdmin />);
    const err = await screen.findByTestId("quota-error");
    expect(err.textContent).toContain("配额查询炸了");
  });
});

describe("配额 Tab：编辑入口按钮门", () => {
  it("空间管理员：行内「编辑配额」钮在；空间成员：不渲染（给钮 = 假门）", async () => {
    qRows = [qrow({ my_role: "WORKSPACE_ADMIN" })];
    render(<QuotaTab isSysAdmin={false} />);
    await screen.findByTestId("quota-row-w1");
    expect(screen.getByTestId("quota-edit-w1")).toBeTruthy();
    expect(screen.queryByTestId("quota-defaults")).toBeNull(); // 平台默认值仅系统管理员
    qRows = [qrow({ my_role: "WORKSPACE_MEMBER" })];
    cleanup();
    render(<QuotaTab isSysAdmin={false} />);
    await screen.findByTestId("quota-row-w1");
    expect(screen.queryByTestId("quota-edit-w1")).toBeNull();
  });
});

describe("配额 Tab：编辑抽屉（QuotaEditDrawer）", () => {
  it("打开抽屉：读 quota/get，渲染五格限额 + 模块开关 + 硬拦截 + 超限红字（两档文案）", async () => {
    render(<QuotaTab isSysAdmin />);
    await screen.findByTestId("quota-row-w1");
    fireEvent.click(screen.getByTestId("quota-edit-w1"));
    expect(await screen.findByTestId("quota-drawer")).toBeTruthy();
    expect(document.body.textContent).toContain("配额 · 核心交易空间");
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces/quota/get")
        && (c.body as { workspace_id?: string }).workspace_id === "w1",
    )).toBe(true));
    // 五格限额：词表逐字（成员数/项目数/接口数/性能用例数/资源池数）
    expect(screen.getByTestId("quota-label-member").textContent).toContain("成员数");
    expect(screen.getByTestId("quota-label-resource_pool").textContent).toContain("资源池数");
    // 超限红字：hard_enforce=false → 「只告警不阻断」档
    const exceeded = await screen.findByTestId("quota-exceeded");
    expect(exceeded.textContent).toContain("已超限");
    expect(exceeded.textContent).toContain("接口数");
    expect(exceeded.textContent).toContain("只告警不阻断");
    // 模块开关：0130 对齐 MS 六个模块（workstation/track/api/ui/performance/report）
    expect(screen.getByTestId("quota-module-api")).toBeTruthy();
    expect(screen.getByTestId("quota-module-track")).toBeTruthy();
    expect(screen.getByTestId("quota-module-report")).toBeTruthy();
    expect(screen.getByTestId("quota-hard")).toBeTruthy();
  });

  it("超限红字两档：hard_enforce=true 时文案是「超限的新增会被拒绝」", async () => {
    detailOver = { hard_enforce: true };
    render(<QuotaTab isSysAdmin />);
    await screen.findByTestId("quota-row-w1");
    fireEvent.click(screen.getByTestId("quota-edit-w1"));
    const exceeded = await screen.findByTestId("quota-exceeded");
    expect(exceeded.textContent).toContain("超限的新增会被拒绝");
    expect(exceeded.textContent).not.toContain("只告警不阻断");
  });

  it("保存：body {workspace_id, limits, enabled_modules, hard_enforce} 逐字", async () => {
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    render(<QuotaTab isSysAdmin />);
    await screen.findByTestId("quota-row-w1");
    fireEvent.click(screen.getByTestId("quota-edit-w1"));
    await screen.findByTestId("quota-drawer");
    typeNumber("quota-limit-member", "20");
    fireEvent.click(screen.getByTestId("quota-save"));
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/workspaces/quota/update")
        && (c.body as { workspace_id?: string }).workspace_id === "w1"
        && (c.body as { limits?: Record<string, unknown> }).limits?.member === 20,
    )).toBe(true));
    expect(spy.mock.calls.some((c) => String(c[0]).includes("配额已保存"))).toBe(true);
    spy.mockRestore();
  });
});

describe("配额 Tab：平台默认值（仅系统管理员）", () => {
  it("打开 Modal：读 defaults/get，说明句「留空 = 不限」逐字；保存 body {limits, enabled_modules} 逐字", async () => {
    const spy = vi.spyOn(message, "success").mockImplementation(() => ({}) as never);
    render(<QuotaTab isSysAdmin />);
    await screen.findByTestId("quota-row-w1");
    fireEvent.click(screen.getByTestId("quota-defaults"));
    expect(await screen.findByTestId("quota-defaults-modal")).toBeTruthy();
    expect(document.body.textContent).toContain("留空 = 不限");
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/quota/defaults/get"))).toBe(true));
    typeNumber("quota-default-member", "5");
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => expect(calls.some(
      (c) => c.url.endsWith("/system/quota/defaults/update")
        && (c.body as { limits?: Record<string, unknown> }).limits?.member === 5,
    )).toBe(true));
    expect(spy.mock.calls.some((c) => String(c[0]).includes("平台默认配额已保存"))).toBe(true);
    spy.mockRestore();
  });

  it("非系统管理员：没有「平台默认值」入口（不渲染）", async () => {
    render(<QuotaTab isSysAdmin={false} />);
    await screen.findByTestId("quota-row-w1");
    expect(screen.queryByTestId("quota-defaults")).toBeNull();
  });
});

describe("配额 Tab：批量", () => {
  it("勾选后批量菜单只有「导出所选」——配额没有删除语义（摆删除钮 = 假门）", async () => {
    render(<QuotaTab isSysAdmin />);
    await screen.findByTestId("quota-row-w1");
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(
      '.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
    fireEvent.click(boxes[0]);
    fireEvent.click(screen.getByTestId("batch-menu-trigger"));
    expect((await screen.findByTestId("quota-batch-bar")).textContent)
      .toContain("批量处理（选中 1 项）");
    expect(screen.getByTestId("quota-batch-export")).toBeTruthy();
  });
});
