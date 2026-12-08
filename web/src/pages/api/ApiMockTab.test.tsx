// 单接口 MOCK Tab（Phase 2.3 / G14：mockBindingApi 六端点的消费链 DOM 腿）。
// 钉的是绑定面契约那一段——列表按 api_definition_id 取（GET /mock-rules-by-definition）、
// 新建时 service_id 绝不预选（后端不猜，前端也不许替用户猜）、创建体必带 api_definition_id、
// 编辑走 GET 回显 + PATCH 且不带 service_id（RuleUpdateIn 没有这条，换服务=删除重建）、
// 启停 PATCH /mock-rules-enabled、删除是危险项置底 + 二次确认后 POST delete、
// 接口不可见 → 后端 note 原样上屏（不 403 也不空表撒谎）、取失败画错误态、缺 mock:mock:read 不打请求。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Modal } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import ApiMockTab from "./ApiMockTab";
import { useAuth } from "../../auth/store";
import type { ApiDef } from "../../api/api";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const DEF: ApiDef = { id: "d1", project_id: "p1", module_id: null, name: "查询订单",
  method: "GET", path: "/order/{id}", request: null, status: "complete", version: 3,
  owner_id: "u1", project_public: true };

function boundRule(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: "r1", project_id: "p1", service_id: "s1", name: "订单 Mock", method: "GET",
    path: "/order/{id}", match_type: "exact", status_code: 200, headers: {}, body: "{\"ok\":1}",
    match_req: null, delay_ms: 0, priority: 0, enabled: true,
    created_at: null, updated_at: null,
    api_definition_id: "d1", service_name: "默认服务", service_enabled: true,
    mock_base: "/mock/s1", mock_url: "/mock/s1/order/{id}", ...over };
}

function svc(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: "s1", project_id: "p1", name: "默认服务", description: null, enabled: true,
    rule_count: 1, mock_base: "/mock/s1", created_at: null, updated_at: null, ...over };
}

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

type Stub = { list?: unknown; services?: unknown };
function stubFetch(stub: Stub = {}) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/mock-rules-by-definition")) {
      return resp(200, stub.list ?? { items: [boundRule()], note: null });
    }
    if (url.includes("/mock-services")) return resp(200, stub.services ?? { items: [svc()] });
    if (method === "GET" && url.includes("/mock-rules-for-definition/")) {
      return resp(200, boundRule()); // 编辑回显
    }
    if (method === "POST" && url.includes("/mock-rules-for-definition")) {
      return resp(200, boundRule()); // 新建 / 删除回执
    }
    if (method === "PATCH") return resp(200, boundRule());
    return resp(200, {});
  }) as unknown as typeof fetch;
}

function callsFor(fragment: string, method?: string): [string, Record<string, unknown> | null][] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes(fragment)
      && (method === undefined || String((c[1] as RequestInit | undefined)?.method ?? "GET").toUpperCase() === method))
    .map((c) => [String(c[0]), c[1] ? JSON.parse(String((c[1] as RequestInit).body ?? "null")) : null]);
}

/** 展开指定 testid 的 Select 并点候选（antd 认 mouseDown——api.test.tsx 同款把手）。 */
async function pickOption(testid: string, label: string): Promise<void> {
  const sel = screen.getByTestId(testid).querySelector(".ant-select-selector") as HTMLElement;
  fireEvent.mouseDown(sel);
  await waitFor(() => {
    if (!document.querySelector(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content")) {
      throw new Error("浮层里一个候选都没有");
    }
  });
  const dds = Array.from(document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden)"));
  const dd = dds[dds.length - 1] as HTMLElement;
  fireEvent.click(Array.from(dd.querySelectorAll(".ant-select-item-option-content"))
    .find((n) => n.textContent === label) as HTMLElement);
}
/** 打开某行的 ⋯ 菜单（RowActions 的 more 按钮 testId = <testId>-more）。 */
async function openRowMenu(rowId: string): Promise<void> {
  fireEvent.click(await screen.findByTestId("apimock-row-" + rowId + "-more"));
  await waitFor(() => {
    if (!document.querySelector(".ant-dropdown:not(.ant-dropdown-hidden) [data-testid]")) {
      throw new Error("菜单没弹出来");
    }
  });
}

function renderTab(perms: string[] = ["*"], def: ApiDef = DEF): void {
  render(<MemoryRouter><ApiMockTab def={def} perms={perms} /></MemoryRouter>);
}

beforeEach(() => {
  cleanup();
  // Modal.confirm 的静态弹窗挂在 body 独立 root 上，cleanup 拆不掉（api.test.tsx:122 同款）。
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("单接口 MOCK Tab 绑定面消费链", () => {
  it("首屏按接口身份取数：GET /mock-rules-by-definition 带 project_id + api_definition_id", async () => {
    stubFetch();
    renderTab();
    await waitFor(() => expect(callsFor("/mock-rules-by-definition").length).toBe(1));
    const url = callsFor("/mock-rules-by-definition")[0][0];
    expect(url).toContain("project_id=p1");
    expect(url).toContain("api_definition_id=d1");
    await waitFor(() => expect(screen.getByTestId("apimock-table")).toBeTruthy());
    expect(document.querySelector(".ant-table-tbody")?.textContent).toContain("订单 Mock");
    // 完整 Mock 地址 = siteOrigin() + mock_url（后端不知道外部域名）
    expect(document.querySelector(".ant-table-tbody")?.textContent).toContain("/mock/s1/order/{id}");
  });

  it("后端 note（接口不可见 → 空集 + note，不 403）：note 原样上屏，不画空表", async () => {
    stubFetch({ list: { items: [], note: "接口定义 d1 不可见（已回收或缺读权限），以下为空集" } });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("apimock-note")).toBeTruthy());
    expect(screen.getByTestId("apimock-note").textContent).toContain("不可见");
    expect(screen.queryByTestId("apimock-table")).toBeNull();
  });

  it("取列表失败：错误条 + 重试，表格空态画「没取到」而不是「还没有规则」", async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/mock-rules-by-definition")) return resp(500, { code: "server_error", message: "boom" });
      if (url.includes("/mock-services")) return resp(200, { items: [] });
      return resp(200, {});
    }) as unknown as typeof fetch;
    renderTab();
    await waitFor(() => expect(screen.getByTestId("apimock-degrade")).toBeTruthy());
    expect(screen.getByTestId("apimock-degrade").textContent).toContain("不代表这个接口没有规则");
    await waitFor(() => expect(screen.getByTestId("apimock-empty-failed")).toBeTruthy());
    expect(screen.getByTestId("apimock-empty-retry")).toBeTruthy();
    fireEvent.click(screen.getByTestId("apimock-retry"));
    await waitFor(() => expect(callsFor("/mock-rules-by-definition").length).toBeGreaterThan(1));
  });

  it("新建：服务绝不预选；不选服务保存被拦且一条 POST 不发；选中后创建体带 api_definition_id + service_id", async () => {
    stubFetch();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("apimock-create")).toBeTruthy());
    fireEvent.click(screen.getByTestId("apimock-create"));
    // 弹窗打开：服务选择器空值（不猜）、名字与路径从定义预填
    await waitFor(() => expect(screen.getByTestId("apimock-rule-name")).toBeTruthy());
    const svcSel = screen.getByTestId("apimock-svc-select");
    expect(svcSel.querySelector(".ant-select-selection-placeholder")?.textContent)
      .toContain("选择服务");
    expect(screen.getByTestId("apimock-rule-name").getAttribute("value")).toBe("查询订单 Mock");
    expect(screen.getByTestId("apimock-rule-path").getAttribute("value")).toBe("/order/{id}");
    // 不选服务直接保存 → 前端拦住（后端不猜，前端也不猜），零 POST
    fireEvent.click(screen.getByTestId("apimock-rule-save"));
    await waitFor(() => expect(document.body.textContent).toContain("请选择 Mock 服务"));
    expect(callsFor("/mock-rules-for-definition", "POST").length).toBe(0);
    // 选中服务后保存 → POST 恰好一条，绑定身份与服务都显式带上
    await pickOption("apimock-svc-select", "默认服务");
    fireEvent.click(screen.getByTestId("apimock-rule-save"));
    await waitFor(() => expect(callsFor("/mock-rules-for-definition", "POST").length).toBe(1));
    const body = callsFor("/mock-rules-for-definition", "POST")[0][1] as Record<string, unknown>;
    expect(body.project_id).toBe("p1");
    expect(body.api_definition_id).toBe("d1");
    expect(body.service_id).toBe("s1");
    expect(body.name).toBe("查询订单 Mock");
    expect(body.path).toBe("/order/{id}");
    expect(body.method).toBe("GET");
  });

  it("编辑：GET 回显源取数；PATCH 不带 service_id（换服务 = 删除重建，弹窗把这话写出来）", async () => {
    stubFetch();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("apimock-table")).toBeTruthy());
    fireEvent.click(await screen.findByTestId("apimock-row-edit"));
    // 回显走 GET /mock-rules-for-definition/{id}（不是列表陈旧的副本）
    await waitFor(() => expect(callsFor("/mock-rules-for-definition/r1", "GET").length).toBe(1));
    await waitFor(() => expect(document.body.textContent).toContain("编辑不更换服务"));
    fireEvent.click(screen.getByTestId("apimock-rule-save"));
    await waitFor(() => expect(callsFor("/mock-rules-for-definition/r1", "PATCH").length).toBe(1));
    const body = callsFor("/mock-rules-for-definition/r1", "PATCH")[0][1] as Record<string, unknown>;
    expect(body.service_id).toBeUndefined();
    expect(body.rule_id).toBe("r1");
  });

  it("启停：⋯ 菜单「停用」→ PATCH /mock-rules-enabled/{id} 带 enabled=false", async () => {
    stubFetch();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("apimock-table")).toBeTruthy());
    await openRowMenu("r1");
    fireEvent.click(screen.getByTestId("apimock-row-toggle"));
    await waitFor(() => expect(callsFor("/mock-rules-enabled/r1", "PATCH").length).toBe(1));
    const body = callsFor("/mock-rules-enabled/r1", "PATCH")[0][1] as Record<string, unknown>;
    expect(body.enabled).toBe(false);
    expect(body.project_id).toBe("p1");
  });

  it("删除：危险项在 ⋯ 菜单里（置底），确认后 POST /mock-rules-for-definition/{id}/delete", async () => {
    stubFetch();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("apimock-table")).toBeTruthy());
    await openRowMenu("r1");
    fireEvent.click(screen.getByTestId("apimock-row-del"));
    // 二次确认（不可恢复）——确认前零 delete 请求
    await waitFor(() => expect(document.body.textContent).toContain("不可恢复"));
    expect(callsFor("/mock-rules-for-definition/r1/delete", "POST").length).toBe(0);
    // antd 给两个汉字的按钮插空格（渲染成「删 除」），精确串取不到——本仓通行写法是 \s* 正则
    // （同 OrgGroupDrawer.test.tsx:80、CaseMindmap.test.tsx:180）。
    fireEvent.click(await screen.findByRole("button", { name: /^删\s*除$/ }, { timeout: 2000 }));
    await waitFor(() => expect(callsFor("/mock-rules-for-definition/r1/delete", "POST").length).toBe(1));
    const body = callsFor("/mock-rules-for-definition/r1/delete", "POST")[0][1] as Record<string, unknown>;
    expect(body.rule_id).toBe("r1");
  });

  it("服务已删除/停用：规则仍在列表里，但明说「不会命中」（命中真相跟着服务状态走）", async () => {
    stubFetch({ list: { items: [boundRule({ service_name: "（服务已删除）", service_enabled: false })], note: null } });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("apimock-table")).toBeTruthy());
    expect(document.querySelector(".ant-table-tbody")?.textContent).toContain("服务已删除，规则不会命中");
    stubFetch({ list: { items: [boundRule({ service_enabled: false })], note: null } });
    cleanup();
    renderTab();
    await waitFor(() => expect(screen.getByTestId("apimock-table")).toBeTruthy());
    expect(document.querySelector(".ant-table-tbody")?.textContent).toContain("服务已停用，规则不会命中");
  });

  it("regex 规则：地址旁标「示例入口」（前缀/正则下它不是唯一命中地址）", async () => {
    stubFetch({ list: { items: [boundRule({ match_type: "regex", mock_url: "/mock/s1/anything" })], note: null } });
    renderTab();
    await waitFor(() => expect(document.querySelector(".ant-table-tbody")?.textContent).toContain("示例入口"));
  });

  it("缺 mock:mock:read：一条请求不打，画 locked 空态", async () => {
    stubFetch();
    renderTab(["api:def:read"]);
    await waitFor(() => expect(screen.getByTestId("apimock-no-gate")).toBeTruthy());
    expect(screen.getByTestId("apimock-no-gate").textContent).toContain("mock:mock:read");
    expect(callsFor("/mock-rules-by-definition").length).toBe(0);
    expect(callsFor("/mock-services").length).toBe(0);
  });

  it("只缺 mock:mock:create：空集画 locked 空态（不是带新建按钮的 first 态），新建按钮不出现", async () => {
    stubFetch({ list: { items: [], note: null } });
    renderTab(["mock:mock:read"]);
    await waitFor(() => expect(screen.getByTestId("apimock-empty-noperm")).toBeTruthy());
    expect(screen.queryByTestId("apimock-create")).toBeNull();
  });
});
