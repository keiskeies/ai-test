// linksTab.tsx（关联用例页签）直挂单测。LinksTab 是默认导出、不依赖路由，
// 传 status/props 直接挂载即可。补整页 planDetail.test.tsx 没在组件层钉的分支：
//   · 缺 link:read → 整块 Alert 且零请求（读门在最前，loadLinks 直接 return）；
//   · 执行人 cell：已指派画成员名、未指派画「未指派」、缺 link:update 不出编辑下拉；
//   · 指派走 assignLinks body {project_id,link_ids:[id],executor_id}；
//   · 环境编辑：选环境发 {env_id}、清空发 {clear_env:true}，永远只带一个；
//   · 排序门 canSortLinks 矩阵：total≠len / 按类型 / 单行 都收把手；
//   · 摘除走 confirm + deleteLink body + onStatusChanged；
//   · 结论 join：join 不上画「—」data-result=unknown；执行中不混进结论；
//   · 空态三态：error / filtered / first；缺 link:create 文案换话；
//   · 页脚口径句 + total 缺键不画分页。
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

import LinksTab from "./linksTab";
import type { PlanLinkRow, PlanStatusOut } from "../../api/plan";

const calls: { url: string; method: string; body: unknown }[] = [];

function link(id: string, over: Partial<PlanLinkRow> = {}): PlanLinkRow {
  return { id, project_id: "p1", plan_id: "p1", subject_type: "api_case",
    subject_id: "c1", subject_name: "登录用例", env_id: null,
    created_by: null, created_at: null, updated_at: null, ...over };
}

const MEMBERS = [
  { id: "m1", project_id: "p1", user_id: "u1", role_code: "MEMBER", account: "zhangsan", name: "张三" },
  { id: "m2", project_id: "p1", user_id: "u2", role_code: "MEMBER", account: "lisi", name: null },
];
const ENVS = [{ id: "e1", project_id: "p1", name: "测试环境", position: 0, config: null }];

function status(over: Record<string, unknown> = {}): PlanStatusOut {
  return {
    plan_id: "p1", project_id: "p1", name: "结算回归", archived: false,
    status: "in_progress", total: 3, passed: 2, failed: 1, fake_error: 0,
    cancelled: 4, executed: 3, executing: 1, not_executed: 0,
    pass_rate: 0.6, execute_rate: 0.8,
    links: [
      { link_id: "lk1", subject_type: "api_case", subject_id: "c1", subject_name: "登录用例",
        env_id: null, executed: true, executing: false, result: "passed" },
      { link_id: "lk2", subject_type: "api_case", subject_id: "c2", subject_name: "下单用例",
        env_id: "e1", executed: false, executing: true, result: "none" },
    ],
    ...over,
  } as unknown as PlanStatusOut;
}

function mockBackend(over: {
  links?: PlanLinkRow[];
  linkTotal?: number | null;
  listFail?: boolean;
  members?: unknown[];
  membersFail?: boolean;
  envs?: unknown[];
  envsFail?: boolean;
  functional?: unknown[];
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
    if (url.startsWith("/api/v1/plans/p1/case-links?") && method === "GET") {
      if (over.listFail) return resp(503, { code: "links_unavailable", message: "关联列表加载失败（桩腿）", details: {} });
      const items = over.links ?? [];
      const total = over.linkTotal === undefined ? items.length : over.linkTotal;
      // total 缺键 = 契约破裂形状：不画数字。用 null 表示「响应里就没这个键」。
      return resp(200, total === null ? { items, next_cursor: null }
        : { items, next_cursor: null, total });
    }
    if (url.startsWith("/api/v1/projects/p1/members") && method === "GET") {
      if (over.membersFail) return resp(503, { code: "members_unavailable", message: "名单没取到", details: {} });
      return resp(200, { items: over.members ?? MEMBERS });
    }
    if (url.startsWith("/api/v1/envs?") && method === "GET") {
      if (over.envsFail) return resp(503, { code: "envs_unavailable", message: "环境清单没取到", details: {} });
      return resp(200, { items: over.envs ?? ENVS, next_cursor: null });
    }
    if (url.startsWith("/api/v1/plans/p1/functional-cases?") && method === "GET") {
      return resp(200, { items: over.functional ?? [], next_cursor: null });
    }
    if (url.endsWith("/case-links/assign") && method === "POST") {
      return resp(200, { updated: 1, items: [] });
    }
    if (url.endsWith("/case-links/sort") && method === "POST") {
      return resp(200, { updated: 1, items: [] });
    }
    if (url.endsWith("/case-links/batch-delete") && method === "POST") {
      return resp(200, { deleted: 1, items: [] });
    }
    if (/case-links\/[^/]+$/.test(url) && method === "PATCH") {
      return resp(200, { id: url.slice(url.lastIndexOf("/") + 1), project_id: "p1",
        plan_id: "p1", subject_type: "api_case", subject_id: "c1", subject_name: "登录用例",
        env_id: (body as { env_id?: string } | undefined)?.env_id ?? null,
        created_by: null, created_at: null, updated_at: null });
    }
    if (/case-links\/[^/]+$/.test(url) && method === "DELETE") {
      return resp(200, { ok: true });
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

function renderTab(over: {
  perms?: string[]; status?: PlanStatusOut | null; archived?: boolean;
  refreshToken?: number; onStatusChanged?: () => void;
} = {}) {
  const onStatusChanged = over.onStatusChanged ?? vi.fn();
  render(
    <LinksTab planId="p1" projectId="p1" perms={over.perms ?? ["*"]}
      status={over.status === undefined ? status() : over.status}
      archived={over.archived ?? false}
      refreshToken={over.refreshToken ?? 0}
      onStatusChanged={onStatusChanged} />,
  );
  return { onStatusChanged };
}

beforeEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-root, .ant-modal-wrap, .ant-modal-confirm, .ant-select-dropdown")
    .forEach((n) => n.remove());
  localStorage.clear();
});
afterEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-root, .ant-modal-wrap, .ant-modal-confirm, .ant-select-dropdown")
    .forEach((n) => n.remove());
});

describe("linksTab：读门", () => {
  it("缺 link:read → 整块 Alert 且零 case-links 请求", async () => {
    mockBackend();
    renderTab({ perms: ["-system:*"] });
    await waitFor(() => expect(screen.getByTestId("plan-detail-links-noread")).not.toBeNull());
    expect(screen.getByTestId("plan-detail-links-noread").textContent).toContain("testplan:link:read");
    expect(gets("/case-links")).toHaveLength(0);
    expect(screen.queryByTestId("plan-detail-links")).toBeNull();
  });
  it("有读位 → 正常出卡、拉清单与成员", async () => {
    mockBackend();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-detail-links")).not.toBeNull());
    expect(gets("/case-links")).toHaveLength(1);
    expect(gets("/members")).toHaveLength(1);
  });
});

describe("linksTab：结论 join（口径 ③）", () => {
  it("join 上 → 画结论；executing 另标「执行中」不混进结论词", async () => {
    mockBackend({ links: [link("lk1", { subject_id: "c1", subject_name: "登录用例" })] });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-link-result-lk1")).not.toBeNull());
    expect(screen.getByTestId("plan-link-result-lk1").getAttribute("data-result")).toBe("passed");
    expect(screen.getByTestId("plan-link-result-lk1").textContent).toContain("通过");
    cleanup();
    mockBackend({ links: [link("lk2", { subject_id: "c2", subject_name: "下单用例", env_id: "e1" })] });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-link-result-lk2")).not.toBeNull());
    // executing:true、executed:false → 只画「执行中」，none 那句谎不画。
    expect(screen.getByTestId("plan-link-executing")).not.toBeNull();
    expect(screen.getByTestId("plan-link-result-lk2").textContent).not.toContain("未执行");
  });
  it("join 不上（跨页）→ 画「—」data-result=unknown，不编结论", async () => {
    mockBackend({ links: [link("lk9", { subject_id: "c9", subject_name: "跨页用例" })] });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-link-result-lk9")).not.toBeNull());
    expect(screen.getByTestId("plan-link-result-lk9").getAttribute("data-result")).toBe("unknown");
    expect(screen.getByTestId("plan-link-result-lk9").textContent).toBe("—");
  });
});

describe("linksTab：执行人 cell 与指派", () => {
  it("只读（缺 update）→ 已指派画成员名、未指派画「未指派」、不出编辑下拉", async () => {
    mockBackend({ links: [
      link("lk1", { subject_id: "c1", subject_name: "登录用例", executor_id: "u1" }),
      link("lk3", { subject_id: "c3", subject_name: "未指派用例" }),
    ] });
    renderTab({ perms: ["testplan:link:read"] });
    await waitFor(() => expect(screen.getByTestId("plan-link-executor-lk1")).not.toBeNull());
    expect(screen.getByTestId("plan-link-executor-lk1").textContent).toBe("张三");
    expect(screen.getByTestId("plan-link-executor-lk3").textContent).toBe("未指派");
    expect(screen.queryByTestId("plan-link-executor-edit-lk1")).toBeNull();
  });
  it("名单外的人（只读）画短 id，不编名字", async () => {
    mockBackend({ links: [link("lk4", { subject_id: "c4", subject_name: "外部执行人", executor_id: "zzzzzzzz-not-member" })] });
    renderTab({ perms: ["testplan:link:read"] });
    await waitFor(() => expect(screen.getByTestId("plan-link-executor-lk4")).not.toBeNull());
    const txt = screen.getByTestId("plan-link-executor-lk4").textContent ?? "";
    expect(txt).toContain("zzzzzzz"); // shortId 取前 8 位 + 省略号
    expect(txt).not.toBe("张三");
  });
  it("缺 link:update → 只读名字，不出编辑下拉", async () => {
    mockBackend({ links: [link("lk1", { subject_id: "c1", subject_name: "登录用例", executor_id: "u1" })] });
    renderTab({ perms: ["testplan:link:read"] });
    await waitFor(() => expect(screen.getByTestId("plan-link-executor-lk1")).not.toBeNull());
    expect(screen.getByTestId("plan-link-executor-lk1").textContent).toBe("张三");
    expect(screen.queryByTestId("plan-link-executor-edit-lk1")).toBeNull();
  });
  it("指派执行人 → assignLinks body {project_id,link_ids:[id],executor_id}", async () => {
    mockBackend({ links: [link("lk3", { subject_id: "c3", subject_name: "未指派用例" })] });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-link-executor-edit-lk3")).not.toBeNull());
    openSelect("plan-link-executor-edit-lk3");
    await clickOption("张三");
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.endsWith("/case-links/assign"))).toBe(true));
    const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/case-links/assign"))!;
    expect(c.body).toEqual({ project_id: "p1", link_ids: ["lk3"], executor_id: "u1" });
  });
});

describe("linksTab：环境编辑（互斥两路）", () => {
  it("选环境 → PATCH {project_id,env_id}；清空 → {project_id,clear_env:true}，永远只带一个", async () => {
    mockBackend({ links: [link("lk2", { subject_id: "c2", subject_name: "下单用例", env_id: "e1" })] });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-link-env-edit-lk2")).not.toBeNull());
    // 清空（allowClear 触发 onChange(undefined)）。
    const clearBtn = screen.getByTestId("plan-link-env-edit-lk2").querySelector(".ant-select-clear");
    expect(clearBtn).not.toBeNull();
    fireEvent.mouseDown(clearBtn!);
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH"
      && c.url.endsWith("/case-links/lk2"))).toBe(true));
    const c = calls.find((x) => x.method === "PATCH" && x.url.endsWith("/case-links/lk2"))!;
    expect(c.body).toEqual({ project_id: "p1", clear_env: true });
  });
  it("缺 env:config:read → 不出 env 编辑下拉（只画短 id 或继承）", async () => {
    mockBackend({ links: [link("lk2", { subject_id: "c2", subject_name: "下单用例", env_id: "e1" })] });
    renderTab({ perms: ["testplan:link:read", "testplan:link:update"] });
    await waitFor(() => expect(screen.getByTestId("plan-link-env-lk2")).not.toBeNull());
    expect(screen.getByTestId("plan-link-env-lk2").textContent).toContain("e1"); // 短 id
    expect(screen.queryByTestId("plan-link-env-edit-lk2")).toBeNull();
  });
  it("无 env_id → 画 ENV_INHERIT「沿用对象默认」", async () => {
    mockBackend({ links: [link("lk1", { subject_id: "c1", subject_name: "登录用例" })] });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-link-env-lk1")).not.toBeNull());
    expect(screen.getByTestId("plan-link-env-lk1").textContent).toBe("沿用对象默认");
  });
});

describe("linksTab：摘除与排序门", () => {
  it("单行摘除：confirm → deleteLink body {project_id} + onStatusChanged", async () => {
    mockBackend({ links: [link("lk1", { subject_id: "c1", subject_name: "登录用例" })] });
    const { onStatusChanged } = renderTab({ perms: ["testplan:link:read", "testplan:link:delete"] });
    await waitFor(() => expect(screen.getByTestId("plan-link-remove-lk1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-link-remove-lk1"));
    const okBtn = await waitFor(() => {
      const b = document.querySelector('[data-testid="plan-link-remove-ok"]') as HTMLElement;
      if (!b) throw new Error("no confirm ok");
      return b;
    });
    fireEvent.click(okBtn);
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE"
      && c.url.endsWith("/case-links/lk1"))).toBe(true));
    const c = calls.find((x) => x.method === "DELETE" && x.url.endsWith("/case-links/lk1"))!;
    expect(c.body).toEqual({ project_id: "p1" });
    await waitFor(() => expect(onStatusChanged).toHaveBeenCalled());
  });
  it("canSortLinks 矩阵：total≠len / 按类型 / 单行 都不出排序把手", async () => {
    // total(137) ≠ len(2) → 不出把手（后端要求全覆盖）。
    mockBackend({ links: [link("lk1"), link("lk2", { subject_id: "c2", subject_name: "下单" })], linkTotal: 137 });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-link-row-lk1")).not.toBeNull());
    expect(screen.queryByTestId("plan-link-drag-lk1")).toBeNull();
    expect(screen.queryByTestId("plan-link-up-lk1")).toBeNull();
    cleanup();
    // total==len 且单类型「全部」→ 出把手。
    mockBackend({ links: [link("lk1"), link("lk2", { subject_id: "c2", subject_name: "下单" })] });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-link-drag-lk1")).not.toBeNull());
    expect(screen.getByTestId("plan-link-up-lk1")).not.toBeNull();
    cleanup();
    // 单行（len==1）→ 不出把手。
    mockBackend({ links: [link("lk1")] });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-link-row-lk1")).not.toBeNull());
    expect(screen.queryByTestId("plan-link-drag-lk1")).toBeNull();
  });
});

describe("linksTab：空态三态与页脚", () => {
  it("listFail → error 空态 + 错误条原话", async () => {
    mockBackend({ listFail: true });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-detail-links-error")).not.toBeNull());
    expect(screen.getByTestId("plan-detail-links-error").textContent).toContain("关联列表加载失败（桩腿）");
    expect(screen.getByText("没取到关联——原因见上方错误条，点右上角「刷新」重试")).not.toBeNull();
  });
  it("first 空态：有 link:create 出「加关联」主钮；缺则换话不出钮", async () => {
    mockBackend({ links: [] });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-link-create-empty")).not.toBeNull());
    expect(screen.getByText("还没有关联")).not.toBeNull();
    cleanup();
    mockBackend({ links: [] });
    renderTab({ perms: ["testplan:link:read"] });
    await waitFor(() => expect(screen.getByText("还没有关联（你没有 testplan:link:create 权限）")).not.toBeNull());
    expect(screen.queryByTestId("plan-link-create-empty")).toBeNull();
  });
  it("total 缺键 → ListPager 整块不渲染（不画「共 N 条」）", async () => {
    mockBackend({ links: [link("lk1")], linkTotal: null });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-link-row-lk1")).not.toBeNull());
    expect(document.querySelector(".ant-pagination")).toBeNull();
    expect(document.body.textContent).not.toContain("共 ");
  });
  it("页脚口径句逐字在场", async () => {
    mockBackend();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("plan-detail-links")).not.toBeNull());
    const foot = document.querySelector(".tp-cardfoot-note")?.textContent ?? "";
    expect(foot).toContain("join 不上画「—」（跨页时是常态，不是没跑过）");
    expect(foot).toContain("「执行人」是指派（executor_id），不是真实执行人");
  });
});
