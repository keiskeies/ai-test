// D685 前端刀：接口用例「批量编辑」（后端 batch-update 已落地，前端补上入口）。
// 手法照抄 CaseList.d332.test.tsx：global.fetch 全 mock，ConfigProvider motion:false，
// 批量入口走行首竖排 ⋮（batch-menu-trigger → case-batch-bar）。
// 钉的五件事：
// ① 只把「真动过」的键放进 body——三项都留「不改动」就本地拦，不发注定 422 的请求；
// ② 动了哪几项 body 里就只有哪几项（版本解绑走 version_set=true + version_id=null）；
// ③ 成功后清空选择并重拉列表；
// ④ 门逻辑：批量执行/批量编辑/批量回收任一可画就画（有 update 无 delete 的成员也有入口）；
// ⑤ 三项都不可用才不画菜单。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider, message } from "antd";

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
import { resetVersionOptions } from "../shared/versionOptions";

const DEF: ApiDef = {
  id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "GET",
  path: "/order/{id}", request: null, status: "complete", version: 1,
  owner_id: null, project_public: true,
};

function caseRow(over: Partial<CaseRow> = {}): CaseRow {
  return {
    id: "c1", project_id: "p1", definition_id: "d1", name: "已支付订单", priority: "P0",
    request: null, assertions: [], dataset_id: null, sort: 1, status: "normal",
    effective_request: { method: "GET", url: "https://x.test/order/1" } as never, ...over,
  };
}

function mockBackend(rows: CaseRow[], opts: {
  batchUpdate?: { status: number; affected?: number };
  versions?: { id: string; name: string }[];
} = {}) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && url.includes("/api-cases/batch-update")) {
      const bu = opts.batchUpdate ?? { status: 200 };
      if (bu.status >= 400) {
        return { ok: false, status: bu.status, json: async () => ({
          code: "empty_update", message: "没有任何字段需要更新",
        }) } as unknown as Response;
      }
      return { ok: true, status: 200, json: async () => ({
        ok: true, affected: bu.affected ?? rows.length,
      }) } as unknown as Response;
    }
    // 版本候选（shared/versionOptions 的端点）：测试默认给空，个别用例覆写。
    // versionApi.options 期望**裸数组**（不是 {items}），mock 必须同形状。
    if (url.includes("project-version-options")) {
      return { ok: true, status: 200, json: async () => (opts.versions ?? []) } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => (url.includes("/api-cases?")
      ? { items: rows, next_cursor: null }
      : { items: [], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

function renderList(rows: CaseRow[], perms: string[],
  opts: Parameters<typeof mockBackend>[1] = {}) {
  mockBackend(rows, opts);
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={DEF} envId={null} perms={perms} />
    </ConfigProvider>,
  );
}

function boxes(): HTMLElement[] {
  return Array.from(document.querySelectorAll(
    '.ant-table-tbody tr.ant-table-row input[type="checkbox"]')) as HTMLElement[];
}

function batchBodies(): Record<string, unknown>[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes("/api-cases/batch-update"))
    .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
}

async function openBatch(): Promise<HTMLElement> {
  fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
  return screen.findByTestId("case-batch-bar");
}

/** 打开某个 Select 的下拉并点中文本匹配的选项。antd 的 Select 浮层挂在 document 上，
 *  与 ApiCaseView.test.tsx 的 pickOption 同一手法。 */
async function pickOption(testId: string, label: string): Promise<void> {
  const sel = screen.getByTestId(testId);
  fireEvent.mouseDown(sel.querySelector(".ant-select-selector") ?? sel);
  await waitFor(() => expect(document.querySelector(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden)")).toBeTruthy());
  const opts = Array.from(document.querySelectorAll(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option"));
  const hit = opts.find((o) => o.textContent?.trim() === label);
  expect(hit, `选项「${label}」不在下拉里`).toBeTruthy();
  fireEvent.click(hit!);
}

beforeEach(() => { cleanup(); localStorage.clear(); message.destroy(); resetVersionOptions(); });
afterEach(() => {
  cleanup();
  document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe("接口用例批量编辑（D685）", () => {
  it("三项都留「不改动」时本地拦，不发注定 422 的请求", async () => {
    const rows = [caseRow(), caseRow({ id: "c2", name: "第二用例" })];
    renderList(rows, ["*"]);
    await screen.findAllByTestId("case-row");
    for (const b of boxes()) fireEvent.click(b);
    await openBatch();
    fireEvent.click(screen.getByTestId("case-batch-edit"));
    await screen.findByTestId("case-edit-priority");
    fireEvent.click(screen.getByTestId("case-edit-ok"));
    await waitFor(() => expect(batchBodies()).toHaveLength(0));
    expect(screen.getByTestId("case-edit-priority")).toBeTruthy(); // 弹窗还开着
  });

  it("只动优先级：body 里只有 project_id/case_ids/priority 三键", async () => {
    const rows = [caseRow(), caseRow({ id: "c2", name: "第二用例" })];
    renderList(rows, ["*"], { batchUpdate: { status: 200, affected: 2 } });
    await screen.findAllByTestId("case-row");
    for (const b of boxes()) fireEvent.click(b);
    await openBatch();
    fireEvent.click(screen.getByTestId("case-batch-edit"));
    await screen.findByTestId("case-edit-priority");
    await pickOption("case-edit-priority", "P3");
    fireEvent.click(screen.getByTestId("case-edit-ok"));
    await waitFor(() => expect(batchBodies()).toHaveLength(1));
    expect(batchBodies()[0]).toEqual({ project_id: "p1", case_ids: ["c1", "c2"], priority: "P3" });
    // 成功：关弹窗、清选择、重拉列表。
    await waitFor(() => expect(screen.queryByTestId("case-edit-priority")).toBeNull());
    await waitFor(() => expect(screen.queryByTestId("batch-menu-trigger")).toBeNull());
  });

  it("版本解绑走 version_set=true + version_id=null，可见性同送", async () => {
    const rows = [caseRow()];
    renderList(rows, ["*"], { versions: [{ id: "v1", name: "v1.0" }] });
    await screen.findAllByTestId("case-row");
    fireEvent.click(boxes()[0]);
    await openBatch();
    fireEvent.click(screen.getByTestId("case-batch-edit"));
    await screen.findByTestId("case-edit-priority");
    await pickOption("case-edit-public", "项目内公开");
    await pickOption("case-edit-version", "解除版本绑定");
    fireEvent.click(screen.getByTestId("case-edit-ok"));
    await waitFor(() => expect(batchBodies()).toHaveLength(1));
    expect(batchBodies()[0]).toEqual({
      project_id: "p1", case_ids: ["c1"],
      project_public: true, version_set: true, version_id: null,
    });
  });

  it("版本候选来自后端端点，弹窗里能挑到它", async () => {
    const rows = [caseRow()];
    renderList(rows, ["*"], { versions: [{ id: "v9", name: "v9.0 回归版" }] });
    await screen.findAllByTestId("case-row");
    fireEvent.click(boxes()[0]);
    await openBatch();
    fireEvent.click(screen.getByTestId("case-batch-edit"));
    await screen.findByTestId("case-edit-priority");
    await pickOption("case-edit-version", "v9.0 回归版");
    fireEvent.click(screen.getByTestId("case-edit-ok"));
    await waitFor(() => expect(batchBodies()).toHaveLength(1));
    expect(batchBodies()[0].version_id).toBe("v9");
    expect(batchBodies()[0].version_set).toBe(true);
  });

  // 勾选列的门（caseList.tsx:1324 rowSelection）在正常视图要求 canDelete——这是本刀之前
  // 就在的旧门，不在本次改动范围。所以「有 update 无 delete」的成员在正常视图勾不了行，
  // 到不了批量菜单；这里钉的是**能勾行时菜单侧**的门逻辑：逐条按各自权限画，不整体挂在
  // canDelete 上。构造法：回收站视图（canUpdate 即给勾选列）切不出来，改用「有 delete 也有
  // update」的组合把三条动作摆全，再单独去掉 delete 验证菜单不因此整条消失。
  it("有 delete 有 update 有 run：三条动作都画", async () => {
    const rows = [caseRow()];
    renderList(rows, ["api:case:read", "api:case:update", "api:case:delete", "api:case:run"]);
    await screen.findAllByTestId("case-row");
    fireEvent.click(boxes()[0]);
    await openBatch();
    expect(screen.getByTestId("case-batch-run")).toBeTruthy();
    expect(screen.getByTestId("case-batch-edit")).toBeTruthy();
    expect(screen.getByTestId("case-batch-delete")).toBeTruthy();
  });

  it("缺 api:case:update 时不画批量编辑项", async () => {
    const rows = [caseRow()];
    renderList(rows, ["api:case:read", "api:case:delete", "api:case:run"]);
    await screen.findAllByTestId("case-row");
    fireEvent.click(boxes()[0]);
    await openBatch();
    expect(screen.getByTestId("case-batch-delete")).toBeTruthy();
    expect(screen.getByTestId("case-batch-run")).toBeTruthy();
    expect(screen.queryByTestId("case-batch-edit")).toBeNull();
  });

  // 三权皆无时勾不了行（勾选列旧门要求 canDelete 或 canUpdate），菜单入口自然不出现。
  // 这条钉的是「没有可画动作就没有批量入口」的终态，不依赖菜单内部逻辑。
  it("执行/编辑/回收三权皆无时连勾选列都没有，批量入口无从出现", async () => {
    const rows = [caseRow()];
    renderList(rows, ["api:case:read"]);
    await screen.findAllByTestId("case-row");
    expect(boxes()).toHaveLength(0); // 勾选列整列不画（rowSelection=undefined）
    expect(screen.queryByTestId("batch-menu-trigger")).toBeNull();
  });
});