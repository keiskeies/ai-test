// D332 前端刀：接口用例「批量执行」（审计 §A22）。
// 手法照抄 CaseList.test.tsx：global.fetch 全 mock，ConfigProvider motion:false。
// 钉的四件事：
// ① 勾中的 ids 原样进 body，且带当前 env_id（环境是批次级的，接口用例没有 per-case 环境）；
// ② 混合结果必须逐条摆出来——runs 与 failed 各自有行，摘要把「未执行几条」说出口
//    （一句 toast「已执行 N 条」会把没跑的用例说成跑过了）；
// ③ 成功后清空选择并重拉列表（状态回填要看得见）；
// ④ 没有 api:case:run 就不给这个钮（后端 403，UI 不摆打不通的门）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

const RUN_RESULT = {
  runs: [
    { case_id: "c1", run_id: "r1", ok: true, passed: true, status: 200, run_status: "passed" },
    { case_id: "c2", run_id: "r2", ok: true, passed: false, status: 500, run_status: "failed" },
  ],
  failed: [{ case_id: "c3", code: "validation_error", message: "缺少变量：token" }],
};

function mockRun(rows: CaseRow[], result: unknown, status = 200) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "POST" && url.includes("/api-cases/batch-run")) {
      return { ok: status < 400, status,
        json: async () => (status < 400 ? result
          : { code: "not_found", message: "用例不存在（在回收站中的不可执行）",
              details: { case_ids: ["c3"] } }) } as unknown as Response;
    }
    return { ok: true, status: 200, json: async () => (url.includes("/api-cases?")
      ? { items: rows, next_cursor: null }
      : { items: [], next_cursor: null }) } as unknown as Response;
  }) as unknown as typeof fetch;
}

function renderList(rows: CaseRow[], perms: string[]) {
  render(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <CaseList def={DEF} envId={"env-1"} perms={perms} />
    </ConfigProvider>,
  );
}

function boxes(): HTMLElement[] {
  return Array.from(document.querySelectorAll(
    '.ant-table-tbody tr.ant-table-row input[type="checkbox"]')) as HTMLElement[];
}

function runBodies(): Record<string, unknown>[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes("/api-cases/batch-run"))
    .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
}

beforeEach(() => { cleanup(); localStorage.clear(); message.destroy(); });
afterEach(() => {
  cleanup();
  Modal.destroyAll();
  // 只删渲染内容的层，不删 antd 缓存的 holder（删壳会让后续 toast 一条都不再渲染）
  document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  vi.restoreAllMocks();
});

describe("接口用例批量执行（D332）", () => {
  /** 批量入口 2026-12-11 从表上方横条改成行首竖排 ⋮ 菜单：勾选后先展开菜单，批量项才在 DOM 里。 */
  async function openBatch(): Promise<HTMLElement> {
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    return screen.findByTestId("case-batch-bar");
  }

  it("勾 3 行 → 确认 → POST batch-run 带这 3 个 id 与当前 env_id", async () => {
    const rows = [caseRow(), caseRow({ id: "c2", name: "第二用例" }),
      caseRow({ id: "c3", name: "第三用例" })];
    mockRun(rows, RUN_RESULT);
    renderList(rows, ["*"]);
    await screen.findAllByTestId("case-row");
    for (const b of boxes()) fireEvent.click(b);
    expect((await openBatch()).textContent).toContain("批量处理（选中 3 项）");
    fireEvent.click(screen.getByTestId("case-batch-run"));
    const m = await waitFor(() => {
      const el = document.querySelector(".ant-modal-confirm") as HTMLElement | null;
      if (!el) throw new Error("确认框未出现");
      return el;
    });
    fireEvent.click(within(m).getByRole("button", { name: /^开始执行$/ }));
    await waitFor(() => expect(runBodies().length).toBe(1));
    expect(runBodies()[0].case_ids).toEqual(["c1", "c2", "c3"]);
    expect(runBodies()[0].env_id).toBe("env-1");
  });

  it("混合结果逐条摆出来：2 条执行（1 通过）+ 1 条未执行，摘要说清未执行几条", async () => {
    const rows = [caseRow(), caseRow({ id: "c2", name: "第二用例" }),
      caseRow({ id: "c3", name: "第三用例" })];
    mockRun(rows, RUN_RESULT);
    renderList(rows, ["*"]);
    await screen.findAllByTestId("case-row");
    for (const b of boxes()) fireEvent.click(b);
    await openBatch();
    fireEvent.click(screen.getByTestId("case-batch-run"));
    const m = await waitFor(() => {
      const el = document.querySelector(".ant-modal-confirm") as HTMLElement | null;
      if (!el) throw new Error("确认框未出现");
      return el;
    });
    fireEvent.click(within(m).getByRole("button", { name: /^开始执行$/ }));

    const sum = await screen.findByTestId("case-batch-run-summary");
    expect(sum.textContent).toContain("共 3 条");
    expect(sum.textContent).toContain("执行 2 条");
    expect(sum.textContent).toContain("通过 1 条");
    expect(sum.textContent).toContain("未执行 1 条");
    // 三条各有自己的行：通过的、未通过的、未执行的（未执行那条带后端原话）
    const done = screen.getAllByTestId("case-batch-run-row");
    expect(done).toHaveLength(2);
    expect(done.map((n) => n.textContent).join("|")).toContain("已支付订单");
    const fails = screen.getAllByTestId("case-batch-run-failed");
    expect(fails).toHaveLength(1);
    expect(fails[0].textContent).toContain("第三用例");
    expect(fails[0].textContent).toContain("缺少变量：token");
  });

  it("执行完清空选择并重拉列表（状态回填要看得见）", async () => {
    const rows = [caseRow(), caseRow({ id: "c2", name: "第二用例" })];
    mockRun(rows, { runs: [RUN_RESULT.runs[0]], failed: [] });
    renderList(rows, ["*"]);
    await screen.findAllByTestId("case-row");
    fireEvent.click(boxes()[0]);
    await openBatch();
    fireEvent.click(screen.getByTestId("case-batch-run"));
    const m = await waitFor(() => {
      const el = document.querySelector(".ant-modal-confirm") as HTMLElement | null;
      if (!el) throw new Error("确认框未出现");
      return el;
    });
    fireEvent.click(within(m).getByRole("button", { name: /^开始执行$/ }));
    await screen.findByTestId("case-batch-run-summary");
    // 选择清空后：行首竖排 ⋮ 与批量菜单一起消失（没有勾选就没有批量入口）
    await waitFor(() => expect(screen.queryByTestId("batch-menu-trigger")).toBeNull());
    expect(screen.queryByTestId("case-batch-bar")).toBeNull();
    const listGets = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0])).filter((u) => u.includes("/api-cases?"));
    expect(listGets.length).toBeGreaterThanOrEqual(2);
    // 全通过时不给「未执行」这句话（别把空清单画成 0 条失败的假故障）
    expect(screen.getByTestId("case-batch-run-summary").textContent).not.toContain("未执行");
  });

  it("没有 api:case:run 就不给批量执行钮", async () => {
    const rows = [caseRow()];
    mockRun(rows, RUN_RESULT);
    renderList(rows, ["api:case:read", "api:case:delete"]);
    await screen.findAllByTestId("case-row");
    fireEvent.click(boxes()[0]);
    await openBatch();
    expect(screen.getByTestId("case-batch-delete")).not.toBeNull();
    expect(screen.queryByTestId("case-batch-run")).toBeNull();
  });

  it("预检整批拒（404）时不摆结果弹窗，原话由 client toast 承担", async () => {
    const rows = [caseRow(), caseRow({ id: "c2", name: "第二用例" })];
    mockRun(rows, null, 404);
    renderList(rows, ["*"]);
    await screen.findAllByTestId("case-row");
    for (const b of boxes()) fireEvent.click(b);
    await openBatch();
    fireEvent.click(screen.getByTestId("case-batch-run"));
    const m = await waitFor(() => {
      const el = document.querySelector(".ant-modal-confirm") as HTMLElement | null;
      if (!el) throw new Error("确认框未出现");
      return el;
    });
    fireEvent.click(within(m).getByRole("button", { name: /^开始执行$/ }));
    await waitFor(() => expect(runBodies().length).toBe(1));
    expect(screen.queryByTestId("case-batch-run-summary")).toBeNull();
    // 失败时选择保留（让用户照名单改勾选），再展开菜单批量段还在
    await openBatch();
  });
});
