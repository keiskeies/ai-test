/**
 * D506 用例覆盖层的「自动重定向」档（前端侧）。
 *
 * D501 踩过的那格：用例编辑弹窗里画得出、填得进、保存时白名单没这个键 ⇒ 静默丢弃。
 * 后端三条腿（存 / 合 / 跑）已在 test_d506_auto_redirects.py 钉死，这一份只钉前端两件事：
 * 1. 打开开关 → PATCH 的 request 覆盖层带 auto_redirects: true；不开则连 null 都不多写。
 * 2. 已覆盖的用例点「恢复继承」→ request_unset 带着这个键（填了退不回也是洞）。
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
  path: "/order", status: "complete", version: 1,
  owner_id: null, project_public: true,
  request: { method: "GET", url: "https://x.test/order", params: [], headers: [],
    auth: { type: "none" }, body: { type: "none" }, timeout_ms: 10000,
    assertions: [] } as never,
};

function caseRow(over: Partial<CaseRow> = {}): CaseRow {
  return {
    id: "c1", project_id: "p1", definition_id: "d1", name: "登录后查询", priority: "P1",
    request: null, assertions: [], dataset_id: null, sort: 1, status: "normal",
    effective_request: { method: "GET", url: "https://x.test/order" } as never, ...over,
  };
}

function mockBackend(rows: CaseRow[]) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "PATCH" && url.includes("/api-cases/c1")) {
      return { ok: true, status: 200, json: async () => caseRow() } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => ({ items: rows, next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

function patchBodies(): Record<string, unknown>[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes("/api-cases/c1")
      && (c[1]?.method ?? "GET").toUpperCase() === "PATCH")
    .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
}

async function openEdit(rows: CaseRow[]): Promise<void> {
  mockBackend(rows);
  render(<ConfigProvider theme={{ token: { motion: false } }}>
    <CaseList def={DEF} envId={null} perms={["*"]} />
  </ConfigProvider>);
  fireEvent.click((await screen.findAllByTestId("case-row-actions-more"))[0]);
  fireEvent.click(await screen.findByTestId("case-edit"));
  await screen.findByTestId("case-modal");
  fireEvent.click(await screen.findByRole("tab", { name: "其他设置" }));
}

async function save(): Promise<void> {
  fireEvent.click(await screen.findByRole("button", { name: /^保\s*存$/ }));
  await waitFor(() => expect(patchBodies().length).toBe(1));
}

beforeEach(() => { cleanup(); localStorage.clear(); message.destroy(); });
afterEach(() => {
  cleanup();
  Modal.destroyAll();
  document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe("D506 用例覆盖层：自动重定向存得下、退得回", () => {
  it("打开开关 → request 覆盖层带 auto_redirects: true", async () => {
    await openEdit([caseRow()]);
    fireEvent.click(screen.getByTestId("case-auto-redirects"));
    await save();
    expect((patchBodies()[0].request as Record<string, unknown>).auto_redirects).toBe(true);
  });

  it("不动它 → 覆盖层为空（request 整体 null = 全继承，不多写 null/false）", async () => {
    await openEdit([caseRow()]);
    fireEvent.change(await screen.findByTestId("case-name"), { target: { value: "只改名" } });
    await save();
    expect(patchBodies()[0].request).toBe(null);
  });

  it("已覆盖的用例点「恢复继承」→ request_unset 带这个键", async () => {
    await openEdit([caseRow({ request: { auto_redirects: true } as never })]);
    fireEvent.click(await screen.findByTestId("case-unset-auto_redirects"));
    await save();
    expect(patchBodies()[0].request_unset).toContain("auto_redirects");
  });
});
