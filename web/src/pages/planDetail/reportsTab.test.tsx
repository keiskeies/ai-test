// 计划详情·计划报告页签（pages/planDetail/reportsTab.tsx）——此前零测试（债单 ①）。
//
// 这一节自带取数（loadReports）与三个写动作（生成/改名/删除），每门各按自己的权限位渲染，
// 三个动作的回执都重取本表。测试钉的是它的诚实口径：
//  · 缺 testplan:report:read → 整块 Alert「没有读权限」且**零请求**（门在 effect 上）；
//  · 有数据 → 行画 row/status/pass 三锚点 + data-rate 原值 + 执行率/过败两根专属列；
//  · 生成 → POST body 恰好 {project_id}、成功后重取（不本地插行）+ success 文案；
//  · 改名/删除走 Modal.confirm：输入框预填、trim、空名本地拦截、成功后重取；
//  · 缺 create 位 → 空态提权限且无生成钮；缺 update/delete 位 → 整列不渲染。
//
// fetch 全 mock（同 planDetail.test.tsx 手法）；perms 直接当 prop 传，不绕 useAuth。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ReportsTab from "./reportsTab";
import { Modal } from "antd";

const READ = ["testplan:report:read"];
const READ_CREATE = ["testplan:report:read", "testplan:report:create"];
const READ_WRITE = ["testplan:report:read", "testplan:report:create",
  "testplan:report:update", "testplan:report:delete"];

/** 后端原话：独特到不可能被硬编码——前端翻译必被 toBe 抓。 */
const LIST_FAIL_RAW = "报告清单服务暂不可用：聚合超时（码 0xrptab）";

const calls: { url: string; method: string; body: unknown }[] = [];

/** 报告行夹具（PlanReportListRow 形状）。两率故意不整除：passed:2/total:3 与
 *  pass_rate:0.6 对不上（naive 除法 66.7% 必被钉死率的断言抓红）。 */
function report(over: Record<string, unknown> = {}) {
  return { id: "r1", project_id: "p1", plan_id: "p1", name: "结算回归 报告",
    status: "completed", total: 3, passed: 2, failed: 1, fake_error: 0, cancelled: 4,
    executed: 3, executing: 1, not_executed: 0, pass_rate: 0.6, execute_rate: 0.8,
    created_by: null, created_at: "2026-11-20T12:00:00+08:00", updated_at: null,
    ...over };
}

interface Opts {
  /** 报告列表失败（message=LIST_FAIL_RAW）。 */
  listFail?: boolean;
  /** 列表回空。 */
  empty?: boolean;
  /** 改名/删除失败（PATCH/DELETE 回 503，message 原话）。 */
  writeFail?: boolean;
}

function mockBackend(over: Opts = {}) {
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
    if (url.startsWith("/api/v1/plan-reports/r1") && method === "PATCH") {
      if (over.writeFail) return resp(503, { code: "x", message: "改名失败原话", details: {} });
      const b = (body ?? {}) as { name?: string };
      return resp(200, report({ name: b.name ?? "结算回归 报告" }));
    }
    if (url.startsWith("/api/v1/plan-reports/r1") && method === "DELETE") {
      if (over.writeFail) return resp(503, { code: "x", message: "删除失败原话", details: {} });
      return resp(200, { ok: true });
    }
    if (url.startsWith("/api/v1/plans/p1/reports")) {
      if (method === "POST") return resp(201, { ...report(), id: "rNew", items: [] });
      if (over.listFail) return resp(503, { code: "report_list_unavailable", message: LIST_FAIL_RAW, details: {} });
      // 报告侧**故意不带 total 键**：缺 total → 该分页器整块不渲染（同 planDetail.test ⑩）。
      return resp(200, { items: over.empty ? [] : [report()], next_cursor: null });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  };
  global.fetch = vi.fn(handler) as unknown as typeof fetch;
  return handler;
}

const gets = (frag: string) => calls.filter((c) => c.method === "GET" && c.url.includes(frag));

/** 空名拦截与改名/删除失败都走 `Promise.reject` 让 Modal.confirm 留在原地（生产设计）。
 *  这条 rejection 会漏到 process 上被 vitest 记成 Unhandled Error——这里收集起来断言它在场，
 *  既不让默认报错路径判红，也钉住「空名真的走了 reject 分支」（同 UsersTab.test.tsx:253 手法）。 */
async function collectRejections(fn: () => Promise<void> | void): Promise<unknown[]> {
  const seen: unknown[] = [];
  const collect = (e: unknown) => seen.push(e);
  process.on("unhandledRejection", collect);
  try {
    await fn();
    await new Promise((r) => setTimeout(r, 0));
  } finally {
    process.off("unhandledRejection", collect);
  }
  return seen;
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  document.querySelectorAll(".ant-dropdown").forEach((n) => n.remove());
});

function renderTab(perms: string[], over: Opts = {}) {
  mockBackend(over);
  return render(
    <MemoryRouter>
      <ReportsTab planId="p1" projectId="p1" perms={perms} refreshToken={0} />
    </MemoryRouter>,
  );
}

/** 展开某行的 ⋯ 菜单并返回菜单项 testid（RowActions 的 items 在 Dropdown 里）。 */
async function openRowMenu(rowId: string, expectId: string): Promise<void> {
  const row = 'tr[data-row-key="' + rowId + '"]';
  await waitFor(() => expect(document.querySelector(row)).not.toBeNull());
  const more = document.querySelector(row + ' [data-testid="plan-report-row-actions-more"]') as HTMLElement | null;
  if (!more) throw new Error("这一行没有 ⋯ 菜单");
  fireEvent.click(more);
  await waitFor(() => expect(document.querySelector('[data-testid="' + expectId + '"]')).not.toBeNull());
}

describe("ReportsTab · 读门", () => {
  it("缺 testplan:report:read → 整块 Alert「没有读权限」且零请求", async () => {
    renderTab([]);
    expect(screen.getByTestId("plan-detail-reports-noread")).toBeTruthy();
    expect(screen.queryByTestId("plan-detail-reports")).toBeNull();
    await new Promise((r) => setTimeout(r, 50));
    expect(gets("/reports")).toHaveLength(0);
  });
});

describe("ReportsTab · 有数据", () => {
  it("行画 row/status/pass 三锚点 + data-rate 原值 + 执行率/过败两根专属列", async () => {
    renderTab(READ_WRITE);
    await waitFor(() => expect(screen.getByTestId("plan-report-row-r1")).not.toBeNull());
    // 名称是真链接（tagName A），点了去 /plan-reports/r1（路由由外层 MemoryRouter 接住）
    expect(screen.getByTestId("plan-report-row-r1").tagName).toBe("A");
    // 通过率：data-rate 挂后端原值 0.6，文字是 ratePct 唯一一次换算（60%，不是 naive 66.7%）
    const passCell = screen.getByTestId("plan-report-pass-r1");
    expect(passCell.getAttribute("data-rate")).toBe("0.6");
    expect(passCell.getAttribute("data-execute-rate")).toBe("0.8");
    expect(passCell.textContent).toContain("60%");
    // 状态列：completed → PLAN_DISPLAY 的「已完成」
    expect(screen.getByTestId("plan-report-status-r1").textContent).toBe("已完成");
    // 执行率列（80）与过/败列（80）是本页专属：0.8 → 80%，2 / 1
    expect(document.body.textContent).toContain("80%");
    expect(document.body.textContent).toContain("2 / 1");
    // 缺 total 键 → 该分页器整块不渲染
    expect(screen.queryByTestId("list-pager")).toBeNull();
  });
});

describe("ReportsTab · 生成报告", () => {
  it("POST body 恰好 {project_id}，成功后重取列表 + success 文案（不本地插行）", async () => {
    renderTab(READ_WRITE);
    await waitFor(() => expect(screen.getByTestId("plan-report-generate")).not.toBeNull());
    const before = gets("/plans/p1/reports").length;
    fireEvent.click(screen.getByTestId("plan-report-generate"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.startsWith("/api/v1/plans/p1/reports"))).toBe(true));
    const c = calls.find((x) => x.method === "POST" && x.url.includes("/plans/p1/reports"))!;
    expect(c.body).toEqual({ project_id: "p1" });
    await waitFor(() => expect(gets("/plans/p1/reports").length).toBeGreaterThan(before));
    await waitFor(() => expect(document.body.textContent)
      .toContain("报告已生成（当前结论定格为快照）"));
  });
});

describe("ReportsTab · 改名", () => {
  it("确认后 PATCH /plan-reports/r1 恰好 {project_id, name}（trim），成功后重取列表", async () => {
    renderTab(READ_WRITE);
    await waitFor(() => expect(screen.getByTestId("plan-report-row-r1")).not.toBeNull());
    const before = gets("/plans/p1/reports").length;
    await openRowMenu("r1", "plan-report-rename-r1");
    fireEvent.click(screen.getByTestId("plan-report-rename-r1"));
    const modal = await waitFor(() => {
      const m = Array.from(document.querySelectorAll(".ant-modal-confirm"))
        .find((el) => el.textContent?.includes("重命名报告"));
      expect(m).not.toBeUndefined();
      return m as HTMLElement;
    });
    // 输入框预填原名
    const input = within(modal).getByTestId("plan-report-rename-input") as HTMLInputElement;
    expect(input.value).toBe("结算回归 报告");
    fireEvent.change(input, { target: { value: " 新标题 " } });
    fireEvent.click(within(modal).getByTestId("plan-report-rename-ok") as Element);
    await waitFor(() => {
      const c = calls.find((c) => c.method === "PATCH" && c.url.includes("/plan-reports/r1"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", name: "新标题" });
    });
    await waitFor(() => expect(gets("/plans/p1/reports").length).toBeGreaterThan(before));
  });

  it("空名本地拦截：不发 PATCH，弹窗留在原地", async () => {
    renderTab(READ_WRITE);
    await waitFor(() => expect(screen.getByTestId("plan-report-row-r1")).not.toBeNull());
    await openRowMenu("r1", "plan-report-rename-r1");
    fireEvent.click(screen.getByTestId("plan-report-rename-r1"));
    const modal = await waitFor(() => {
      const m = Array.from(document.querySelectorAll(".ant-modal-confirm"))
        .find((el) => el.textContent?.includes("重命名报告"));
      expect(m).not.toBeUndefined();
      return m as HTMLElement;
    });
    fireEvent.change(within(modal).getByTestId("plan-report-rename-input"), { target: { value: "   " } });
    const seen = await collectRejections(() => {
      fireEvent.click(within(modal).getByTestId("plan-report-rename-ok") as Element);
    });
    await waitFor(() => expect(document.body.textContent).toContain("报告名不能为空"));
    expect(calls.some((c) => c.method === "PATCH")).toBe(false);
    // 空名真的走了 reject 分支（Modal.confirm 因此留在原地），不是被静默吞掉
    expect(seen.length).toBeGreaterThan(0);
  });
});

describe("ReportsTab · 删除", () => {
  it("确认后 DELETE /plan-reports/r1 带 {project_id}，成功后重取列表", async () => {
    renderTab(READ_WRITE);
    await waitFor(() => expect(screen.getByTestId("plan-report-row-r1")).not.toBeNull());
    const before = gets("/plans/p1/reports").length;
    // 2026-12-20 对位 MS TestPlanReportList：删除是行内常驻 danger 圆钮，不必先开 ⋯。
    await waitFor(() => expect(screen.getByTestId("plan-report-remove-r1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plan-report-remove-r1"));
    const modal = await waitFor(() => {
      const m = Array.from(document.querySelectorAll(".ant-modal-confirm"))
        .find((el) => el.textContent?.includes("删除报告"));
      expect(m).not.toBeUndefined();
      return m as HTMLElement;
    });
    fireEvent.click(within(modal).getByTestId("plan-report-delete-ok") as Element);
    await waitFor(() => {
      const c = calls.find((c) => c.method === "DELETE" && c.url.includes("/plan-reports/r1"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1" });
    });
    await waitFor(() => expect(gets("/plans/p1/reports").length).toBeGreaterThan(before));
  });
});

describe("ReportsTab · 权限分岔", () => {
  it("缺 create 位 → 空态提权限且无生成钮", async () => {
    renderTab(READ, { empty: true });
    await waitFor(() => expect(document.querySelector(".tp-empty")).not.toBeNull());
    expect(screen.queryByTestId("plan-report-generate")).toBeNull();
    expect(document.body.textContent).toContain("testplan:report:create");
  });

  it("缺 update/delete 位 → 整列不渲染（详情/删除圆钮与重命名都不出现），不演禁用假门", async () => {
    renderTab(READ_CREATE);
    await waitFor(() => expect(screen.getByTestId("plan-report-row-r1")).not.toBeNull());
    expect(screen.queryByTestId("plan-report-open-r1")).toBeNull();
    expect(screen.queryByTestId("plan-report-rename-r1")).toBeNull();
    expect(screen.queryByTestId("plan-report-remove-r1")).toBeNull();
    // 整列不渲染：行内没有 ops 壳
    expect(screen.queryByTestId("plan-report-row-actions")).toBeNull();
  });
});

describe("ReportsTab · 列表失败", () => {
  it("错误条原话回显 + error 空态（不画成空表）", async () => {
    renderTab(READ, { listFail: true });
    await waitFor(() => expect(screen.getByTestId("plan-detail-reports-error")).not.toBeNull());
    // 后端原话逐字进 EchoBlock
    expect(document.body.textContent).toContain(LIST_FAIL_RAW);
    // 空态是 error 变体，不是 first
    const empty = document.querySelector(".tp-empty");
    expect(empty).not.toBeNull();
    expect(document.body.textContent).toContain("没取到报告");
  });
});
