/**
 * D501 用例覆盖层补「其他设置」四档（前端侧）。
 *
 * 此前用例编辑弹窗里「其他设置」页签全画出来（分档超时/跟随重定向/重试次数/重定向上限），
 * 但覆盖白名单只有 7 键 ⇒ 填了保存时被静默丢弃：本仓反复登记的「填了、被丢掉、结果照报
 * 成功」那类洞。后端存侧/合并/执行三条腿已在 test_d501_case_overlay_other_settings.py 钉死，
 * 这一份钉前端「从输入框到请求体」不断链：
 * 1. 填了四档 → 保存请求体的 request 覆盖层带着这四键（值与输入一致）。
 * 2. 没填 → 四键不落（后端有缺省，凭空写 null/false 会把每版快照撑大、还会把
 *    「跟随环境」说成「我配了不跟随」）。
 * 3. 已有覆盖载入后能「恢复继承」→ request_unset 带着该键（填了退不回也是洞）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider, message, Modal } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import CaseList from "./CaseList";
import type { ApiDef, CaseRow } from "./api";

const DEF: ApiDef = {
  id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "GET",
  path: "/order/{id}", status: "complete", version: 1,
  owner_id: null, project_public: true,
  request: { method: "GET", url: "https://x.test/order/1", params: [], headers: [],
    auth: { type: "none" }, body: { type: "none" }, timeout_ms: 10000,
    assertions: [] } as never,
};

function caseRow(over: Partial<CaseRow> = {}): CaseRow {
  return {
    id: "c1", project_id: "p1", definition_id: "d1", name: "已支付订单", priority: "P0",
    request: null, assertions: [], dataset_id: null, sort: 1, status: "normal",
    effective_request: { method: "GET", url: "https://x.test/order/1" } as never, ...over,
  };
}

function mockBackend(rows: CaseRow[]) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && url.endsWith("/api-cases")) {
      return { ok: true, status: 200, json: async () => caseRow({ id: "c9" }) } as unknown as Response;
    }
    if (method === "PATCH" && url.includes("/api-cases/c1")) {
      return { ok: true, status: 200, json: async () => caseRow() } as unknown as Response;
    }
    return { ok: true, status: 200,
      json: async () => (url.includes("/api-cases?")
        ? { items: rows, next_cursor: null } : { items: [], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

function renderList() {
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={DEF} envId={null} perms={["*"]} />
    </ConfigProvider>,
  );
}

/** 行操作 = 行内圆形按钮（执行/编辑/复制/回收）+ ⋯（调试/转压测/查看引用/执行历史）：
 *  编辑直接点行内按钮；其余次要项先展开 ⋯ 菜单再点。 */
async function clickRowAction(testId: string): Promise<void> {
  await screen.findByTestId("case-row");
  if (screen.queryByTestId(testId)) {
    fireEvent.click(screen.getByTestId(testId));
    return;
  }
  fireEvent.click((await screen.findAllByTestId("case-row-actions-more"))[0]);
  fireEvent.click(await screen.findByTestId(testId));
}

function patchBodies(): Record<string, unknown>[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes("/api-cases/c1")
      && (c[1]?.method ?? "GET").toUpperCase() === "PATCH")
    .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
}
function createBodies(): Record<string, unknown>[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).endsWith("/api-cases")
      && (c[1]?.method ?? "GET").toUpperCase() === "POST")
    .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
}

/** antd InputNumber 的 data-testid 落在内部 input 上；原生 setter 打元素（照 D499 手法）。 */
function setNumber(testId: string, v: string): void {
  const el = screen.getByTestId(testId) as HTMLInputElement;
  const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!;
  desc.set!.call(el, v);
  fireEvent.input(el);
}

async function openOther(): Promise<void> {
  fireEvent.click(await screen.findByRole("tab", { name: "其他设置" }));
}

beforeEach(() => { cleanup(); localStorage.clear(); message.destroy(); });
afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe("D501 用例覆盖层：其他设置四档存得下", () => {
  it("编辑用例时填四档 → PATCH 的 request 覆盖层带着这四键", async () => {
    mockBackend([caseRow()]);
    renderList();
    await clickRowAction("case-edit");
    await screen.findByTestId("case-modal");
    await openOther();
    setNumber("case-connect-timeout", "3000");
    setNumber("case-response-timeout", "8000");
    setNumber("case-connect-retries", "2");
    setNumber("case-max-redirects", "4");
    fireEvent.click(await screen.findByRole("button", { name: /^保\s*存$/ }));
    await waitFor(() => expect(patchBodies().length).toBe(1));
    const req = patchBodies()[0].request as Record<string, unknown>;
    expect(req.timeouts).toEqual({ connect_ms: 3000, response_ms: 8000 });
    expect(req.connect_retries).toBe(2);
    expect(req.max_redirects).toBe(4);
  });

  it("新建用例时填重试 → POST /api-cases 的 request 覆盖层带着它", async () => {
    mockBackend([caseRow()]);
    renderList();
    fireEvent.click(await screen.findByTestId("case-new"));
    await screen.findByTestId("case-modal");
    fireEvent.change(await screen.findByTestId("case-name"), { target: { value: "重试用例" } });
    await openOther();
    setNumber("case-connect-retries", "3");
    fireEvent.click(await screen.findByRole("button", { name: /^创\s*建$/ }));
    await waitFor(() => expect(createBodies().length).toBe(1));
    expect((createBodies()[0].request as Record<string, unknown>).connect_retries).toBe(3);
  });

  it("不填四档 → 覆盖层为空（连 null 都不多写：request 整体为 null = 全继承）", async () => {
    mockBackend([caseRow()]);
    renderList();
    await clickRowAction("case-edit");
    await screen.findByTestId("case-modal");
    // 什么都不动，直接改个名字保存，看 request 覆盖层里有没有那四键
    fireEvent.change(await screen.findByTestId("case-name"), { target: { value: "只改名" } });
    fireEvent.click(await screen.findByRole("button", { name: /^保\s*存$/ }));
    await waitFor(() => expect(patchBodies().length).toBe(1));
    // 没有覆盖时 save() 发 request: null（不是 {}），这是更强的「一个键都不落」
    expect(patchBodies()[0].request).toBe(null);
  });

  it("已覆盖的用例载入后能「恢复继承」→ request_unset 带着该键", async () => {
    mockBackend([caseRow({ request: { connect_retries: 2 } as never })]);
    renderList();
    await clickRowAction("case-edit");
    await screen.findByTestId("case-modal");
    fireEvent.click(await screen.findByTestId("case-unset-connect_retries"));
    fireEvent.click(await screen.findByRole("button", { name: /^保\s*存$/ }));
    await waitFor(() => expect(patchBodies().length).toBe(1));
    expect(patchBodies()[0].request_unset).toContain("connect_retries");
  });
});
