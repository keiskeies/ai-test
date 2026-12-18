// linkPicker.tsx（「加关联」选择器）直挂单测。LinkPickerModal 是具名导出、不依赖路由，
// 直接以 open=true 挂载即可。补整页 planDetail.test.tsx 没在组件层钉的分支：
//   · 客户端过滤不打后端（api_case 关键词变化 → /api-cases 仍只一条）；
//   · scenario 服务端搜索：keyword 真随请求上线；
//   · 缺 api:case:read → perm-note + 零请求 + ID 通路可用 + 提交 body 恰三键；
//   · 停用用例先标「已停用」、选中后出「挂入会被拒绝」说明；
//   · 提交 body：没选环境省略 env_id，选了才加；后端拒绝原话回显。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import { LinkPickerModal } from "./linkPicker";
import type { EnvRow } from "../../api/api";

const calls: { url: string; method: string; body: unknown }[] = [];

const API_CASES = [{ id: "c1", name: "登录用例", enabled: true }];
const SCENARIOS = [{ id: "s1", name: "结算主链路" }];
const UI_CASES = [
  { id: "u-on", name: "启用的UI用例", enabled: true },
  { id: "u-off", name: "停用的UI用例", enabled: false },
];
const ENVS: EnvRow[] = [{ id: "e1", project_id: "p1", name: "测试环境", position: 0, config: null }];

function mockBackend(over: {
  uiCases?: unknown[];
  apiCasesStatus?: number;
  createStatus?: number;
  createMessage?: string;
} = {}) {
  calls.length = 0;
  const handler = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const resp = (status: number, json: unknown) => ({
      ok: status < 400, status,
      json: async () => JSON.parse(JSON.stringify(json)) as unknown,
    }) as unknown as Response;
    if (url.startsWith("/api/v1/api-cases?") && method === "GET") {
      if (over.apiCasesStatus) return resp(over.apiCasesStatus, { code: "forbidden", message: "缺 api:case:read", details: {} });
      return resp(200, { items: API_CASES, next_cursor: null });
    }
    if (url.startsWith("/api/v1/scenarios?") && method === "GET") {
      return resp(200, { items: SCENARIOS, next_cursor: null });
    }
    if (url.startsWith("/api/v1/ui-cases?") && method === "GET") {
      return resp(200, { items: over.uiCases ?? [], next_cursor: null });
    }
    if (url.startsWith("/api/v1/plans/p1/case-links") && method === "POST") {
      if (over.createStatus) return resp(over.createStatus, { code: "conflict", message: over.createMessage ?? "后端拒绝", details: {} });
      const b = (body ?? {}) as Record<string, unknown>;
      return resp(201, { id: "lkNew", project_id: "p1", plan_id: "p1",
        subject_type: b.subject_type ?? "api_case", subject_id: b.subject_id ?? "c1",
        subject_name: "新对象", env_id: (b.env_id as string | undefined) ?? null,
        created_by: null, created_at: null, updated_at: null });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  };
  global.fetch = vi.fn(handler) as unknown as typeof fetch;
}

const gets = (frag: string) => calls.filter((c) => c.method === "GET" && c.url.includes(frag));

function openSelect(testid: string): void {
  const trigger = screen.getByTestId(testid).querySelector(".ant-select-selector") as HTMLElement;
  fireEvent.mouseDown(trigger);
}
async function clickOption(text: string): Promise<void> {
  const opt = await screen.findByText(text, {
    selector: ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
  });
  fireEvent.click(opt);
}

function renderPicker(over: {
  perms?: string[]; canEnvRead?: boolean; envs?: EnvRow[]; envsError?: boolean;
  onCreated?: (t: string) => void; onClose?: () => void;
} = {}) {
  const onCreated = over.onCreated ?? vi.fn();
  const onClose = over.onClose ?? vi.fn();
  render(
    <LinkPickerModal open planId="p1" projectId="p1"
      perms={over.perms ?? ["*"]}
      canEnvRead={over.canEnvRead ?? true}
      envs={over.envs ?? ENVS}
      envsError={over.envsError ?? false}
      onClose={onClose} onCreated={onCreated} />,
  );
  return { onCreated, onClose };
}

beforeEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-root, .ant-modal-wrap, .ant-modal-confirm")
    .forEach((n) => n.remove());
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-root, .ant-modal-wrap, .ant-modal-confirm")
    .forEach((n) => n.remove());
});

describe("linkPicker：默认类型与客户端过滤", () => {
  it("默认 api_case：行渲染、诚实标签在场、客户端过滤不再打后端", async () => {
    mockBackend();
    renderPicker();
    await waitFor(() => expect(screen.getByTestId("plan-picker-row-c1")).not.toBeNull());
    expect(screen.getByTestId("plan-picker-filter-note").textContent).toContain("在本页已加载的 1 条里筛");
    expect(screen.getByTestId("plan-picker-filter-note").textContent).toContain("后端不支持按名搜索");
    // 命中关键词留下；不命中明说「筛不到 ≠ 不存在」；全程 /api-cases 只一条。
    fireEvent.change(screen.getByTestId("plan-picker-search"), { target: { value: "登录" } });
    expect(screen.getByTestId("plan-picker-row-c1")).not.toBeNull();
    fireEvent.change(screen.getByTestId("plan-picker-search"), { target: { value: "zzz不存在" } });
    expect(screen.queryByTestId("plan-picker-row-c1")).toBeNull();
    expect(screen.getByTestId("plan-picker-list").textContent).toContain("没有匹配项");
    expect(gets("/api-cases")).toHaveLength(1);
  });

  it("切到 scenario：服务端搜索，keyword 真随请求上线", async () => {
    mockBackend();
    renderPicker();
    await waitFor(() => expect(screen.getByTestId("plan-picker-type")).not.toBeNull());
    openSelect("plan-picker-type");
    await clickOption("场景（scenario）");
    await waitFor(() => expect(screen.getByTestId("plan-picker-row-s1")).not.toBeNull());
    fireEvent.change(screen.getByTestId("plan-picker-search"), { target: { value: "结算" } });
    await waitFor(() => expect(gets("/scenarios").at(-1)!.url).toContain("keyword="));
    expect(screen.getByTestId("plan-picker-filter-note").textContent).toContain("场景支持后端搜索");
  });
});

describe("linkPicker：缺读权限的诚实路", () => {
  it("缺 api:case:read → perm-note + 零请求 + ID 通路可用 + 提交 body 恰三键", async () => {
    mockBackend();
    renderPicker({ perms: ["testplan:link:create"] });
    await waitFor(() => expect(screen.getByTestId("plan-picker-perm-note")).not.toBeNull());
    expect(screen.getByTestId("plan-picker-perm-note").textContent).toContain("api:case:read");
    expect(screen.getByTestId("plan-picker-perm-note").textContent).toContain("不代表项目里没有");
    expect(screen.queryByTestId("plan-picker-list")).toBeNull();
    expect(screen.getByTestId("plan-picker-id")).not.toBeNull();
    expect(gets("/api-cases")).toHaveLength(0);
    // ID 通路走通：手填 id 挂入，body 恰三键（没选环境就不带 env_id 键）。
    fireEvent.change(screen.getByTestId("plan-picker-id"), { target: { value: "c42" } });
    fireEvent.click(screen.getByTestId("plan-picker-submit"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.startsWith("/api/v1/plans/p1/case-links"))).toBe(true));
    const c = calls.find((x) => x.method === "POST" && x.url.startsWith("/api/v1/plans/p1/case-links"))!;
    expect(c.body).toEqual({ project_id: "p1", subject_type: "api_case", subject_id: "c42" });
  });
});

describe("linkPicker：提交 body 与环境覆盖", () => {
  it("选行挂入：body 恰三键；选了环境才加 env_id 键", async () => {
    mockBackend();
    const { onCreated } = renderPicker();
    await waitFor(() => expect(screen.getByTestId("plan-picker-row-c1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-picker-row-c1"));
    fireEvent.click(screen.getByTestId("plan-picker-submit"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.startsWith("/api/v1/plans/p1/case-links"))).toBe(true));
    const c = calls.find((x) => x.method === "POST" && x.url.startsWith("/api/v1/plans/p1/case-links"))!;
    expect(c.body).toEqual({ project_id: "p1", subject_type: "api_case", subject_id: "c1" });
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("api_case"));
    cleanup();
    mockBackend();
    renderPicker();
    await waitFor(() => expect(screen.getByTestId("plan-picker-row-c1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-picker-row-c1"));
    openSelect("plan-picker-env");
    await clickOption("测试环境");
    fireEvent.click(screen.getByTestId("plan-picker-submit"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.startsWith("/api/v1/plans/p1/case-links"))).toBe(true));
    const c2 = calls.find((x) => x.method === "POST" && x.url.startsWith("/api/v1/plans/p1/case-links"))!;
    expect(c2.body).toEqual({ project_id: "p1", subject_type: "api_case", subject_id: "c1", env_id: "e1" });
  });

  it("缺 env:config:read → 不出假下拉，出 env-note；有 envsError → 占位换话", async () => {
    mockBackend();
    renderPicker({ canEnvRead: false });
    await waitFor(() => expect(screen.getByTestId("plan-picker-env-note")).not.toBeNull());
    expect(screen.getByTestId("plan-picker-env-note").textContent).toContain("env:config:read");
    expect(screen.queryByTestId("plan-picker-env")).toBeNull();
    cleanup();
    mockBackend();
    renderPicker({ envsError: true });
    await waitFor(() => expect(screen.getByTestId("plan-picker-env")).not.toBeNull());
    const sel = screen.getByTestId("plan-picker-env").querySelector(".ant-select-selection-placeholder");
    expect(sel?.textContent).toContain("环境清单没取到");
  });
});

describe("linkPicker：停用用例与后端拒绝", () => {
  it("停用行带「已停用」；选中后出「挂入会被拒绝」说明", async () => {
    mockBackend({ uiCases: UI_CASES });
    renderPicker();
    await waitFor(() => expect(screen.getByTestId("plan-picker-type")).not.toBeNull());
    openSelect("plan-picker-type");
    await clickOption("UI 用例（ui_case）");
    await waitFor(() => expect(screen.getByTestId("plan-picker-row-u-off")).not.toBeNull());
    expect(screen.getByTestId("plan-picker-disabled-u-off").textContent).toBe("已停用");
    expect(screen.queryByTestId("plan-picker-disabled-note")).toBeNull();
    fireEvent.click(screen.getByTestId("plan-picker-row-u-off"));
    await waitFor(() => expect(screen.getByTestId("plan-picker-disabled-note")).not.toBeNull());
    expect(screen.getByTestId("plan-picker-disabled-note").textContent).toContain("挂入计划会被拒绝");
  });

  it("后端拒绝（409）→ 原话回显在 save-error", async () => {
    mockBackend({ createStatus: 409, createMessage: "该用例已停用，拒绝入列（码 0xd306）" });
    renderPicker();
    await waitFor(() => expect(screen.getByTestId("plan-picker-row-c1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-picker-row-c1"));
    fireEvent.click(screen.getByTestId("plan-picker-submit"));
    await waitFor(() => expect(screen.getByTestId("plan-picker-save-error")).not.toBeNull());
    expect(screen.getByTestId("plan-picker-save-error-text").textContent)
      .toContain("该用例已停用，拒绝入列（码 0xd306）");
  });
});
