// pages/planDetail/historyDrawer.tsx（结论历史抽屉）直挂单测（2026-12-19 测试债 debt-h）。
// 此前只有 planDetail.test.tsx 经整页间接画到它；本文件 props 直传、fetch 全 mock，
// 钉它自己的四件事：
//  · 取数腿恰好发一条 GET /plans/{planId}/functional-cases/{linkId}/history，query 恰为
//    {project_id, current, size}——current/size 来自抽屉自己的页码状态，不是宿主喂的；
//  · 结论列读 FUNC_RESULTS 词表（词表外值照原样画，R112）；备注/执行人/时间 null 画「—」；
//    时间经 fmtTime 换算（UTC 存储、Asia/Shanghai 展示），不手拼字符串；
//  · 失败不留谎：请求失败 → 错误条「结论历史没取到」+ 表格清空 + total=null（分页器整块
//    消失，ListPager 对 null 不画）；
//  · total=null（没取到总数）分页器不渲染，不许画「共 0 条」假象。
// 手法照 execModal.test.tsx：fetch 全 mock、组件不绕 planDetail 页。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// antd 组件在 jsdom 里读 matchMedia（ResponsiveObserve），缺了会崩（全仓同款桩）。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import { FunctionalHistoryDrawer } from "./historyDrawer";
import type { PlanFunctionalHistoryRow, PlanLinkRow } from "../../api/plan";
import { FUNC_RESULTS } from "./cells";
import { fmtTime } from "../../shared/timefmt";

const PLAN_ID = "p1";
const PROJECT_ID = "p1";
const LINK_ID = "lkF";
const HISTORY_URL = "/api/v1/plans/" + PLAN_ID + "/functional-cases/" + LINK_ID + "/history";

/** 裸串（无偏移）：timefmt 按 UTC 解析、Asia/Shanghai 展示——03:24:05Z 显示为 11:24:05。
 *  选裸串是因为它正是后端裸列的真实形状（见 timefmt.ts 文件头），不是编出来的。 */
const CREATED_AT = "2026-12-19T03:24:05";

interface Opts {
  /** 取数失败（500）。 */
  fail?: boolean;
  /** 响应不带 total 键（游标式口径）。 */
  noTotal?: boolean;
  /** 表格行（默认一条 fail 行）。 */
  rows?: PlanFunctionalHistoryRow[];
  /** 总数（默认 1；翻页用例需要 >1 才画得出第 2 页按钮）。 */
  total?: number;
}

const calls: { url: string; method: string }[] = [];

function link(over: Partial<PlanLinkRow> = {}): PlanLinkRow {
  return { id: LINK_ID, project_id: PROJECT_ID, plan_id: PLAN_ID, subject_type: "functional_case",
    subject_id: "fc1", subject_name: "登录功能用例", env_id: null, created_by: null,
    created_at: null, updated_at: null, ...over };
}

function histRow(over: Partial<PlanFunctionalHistoryRow> = {}): PlanFunctionalHistoryRow {
  return { id: "h1", seq: 12, result: "fail", comment: "第 12 次改判",
    executed_by: "u1", created_at: CREATED_AT, ...over };
}

function mockBackend(over: Opts = {}): void {
  calls.length = 0;
  const handler = async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    calls.push({ url, method: "GET" });
    // client.ts 的 api() 会把 path 拼成 "/api/v1" + path，qs() 再追加 query string。
    // 所以实际 URL 是 HISTORY_URL + "?project_id=...&current=...&size=..."，用 startsWith 匹配。
    if (url.startsWith(HISTORY_URL)) {
      if (over.fail) {
        return { ok: false, status: 500,
          json: async () => ({ code: "http_500", message: "服务开小差了", details: {} }),
        } as unknown as Response;
      }
      const body: Record<string, unknown> = { items: over.rows ?? [histRow()], next_cursor: null };
      if (!over.noTotal) body.total = over.total ?? 1;
      return { ok: true, status: 200, json: async () => body } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  };
  global.fetch = vi.fn(handler) as unknown as typeof fetch;
}

const histCalls = () => calls.filter((c) => c.url.startsWith(HISTORY_URL));

beforeEach(() => {
  cleanup();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 抽屉打开（target 非 null）时的默认渲染；executorName 故意用独特映射验证接线。 */
function renderDrawer(over: { target?: PlanLinkRow | null; opts?: Opts } = {}) {
  mockBackend(over.opts ?? {});
  const onClose = vi.fn();
  const executorName = vi.fn((uid: string) => "执行人·" + uid);
  render(<FunctionalHistoryDrawer target={over.target === undefined ? link() : over.target}
    planId={PLAN_ID} projectId={PROJECT_ID} executorName={executorName} onClose={onClose} />);
  return { onClose, executorName };
}

describe("FunctionalHistoryDrawer · 取数腿", () => {
  it("恰好发一条 history GET，query 恰为 {project_id, current, size}；current/size 是抽屉自己的状态", async () => {
    renderDrawer();
    await waitFor(() => expect(histCalls()).toHaveLength(1));
    const q = new URLSearchParams(histCalls()[0].url.split("?")[1] ?? "");
    expect(Object.fromEntries(q.entries())).toEqual({ project_id: PROJECT_ID, current: "1", size: "10" });
  });

  it("target=null：抽屉不打开（零 fetch），抽屉级 testid 不在场", () => {
    const { onClose } = renderDrawer({ target: null });
    expect(screen.queryByTestId("plan-func-history")).toBeNull();
    expect(onClose).toHaveBeenCalledTimes(0);
  });
});

describe("FunctionalHistoryDrawer · 行渲染", () => {
  it("已知结论走 FUNC_RESULTS 词表画 Tag（fail → 失败），不画原码", async () => {
    renderDrawer();
    const table = await screen.findByTestId("plan-func-history-table");
    await waitFor(() => expect(table.textContent).toContain(FUNC_RESULTS.fail.label));
    expect(table.textContent).not.toContain("fail"); // 词表内值不许漏原码
  });

  it("词表外值照原样画（R112）：不编中文标签、不吞行", async () => {
    renderDrawer({ opts: { rows: [histRow({ result: "weird_verdict" })] } });
    const table = await screen.findByTestId("plan-func-history-table");
    await waitFor(() => expect(table.textContent).toContain("weird_verdict"));
    expect(table.textContent).not.toContain("未知结论");
  });

  it("null 三格画「—」；时间经 fmtTime 换算（UTC→Asia/Shanghai）；执行人走 executorName", async () => {
    const { executorName } = renderDrawer({
      opts: { rows: [histRow({ comment: null, executed_by: null, created_at: null })] },
    });
    const table = await screen.findByTestId("plan-func-history-table");
    await waitFor(() => expect(executorName).not.toHaveBeenCalled());
    expect(table.textContent).toContain("—"); // null 三格各画一个「—」
    // 时间列的换算口径：fmtTime 是生产同一函数，期望值由它现算（不手拼字符串）
    const want = fmtTime(CREATED_AT);
    expect(want).toBeTruthy();
    cleanup();
    const r2 = renderDrawer();
    const t2 = await screen.findByTestId("plan-func-history-table");
    await waitFor(() => expect(t2.textContent).toContain(want!));
    expect(r2.executorName).toHaveBeenCalledWith("u1");
  });
});

describe("FunctionalHistoryDrawer · 失败与总数", () => {
  it("取数失败：错误条「结论历史没取到」在场，表格清空，分页器不出现（total=null 不画「共 N 条」）", async () => {
    renderDrawer({ opts: { fail: true } });
    await waitFor(() => expect(screen.getByTestId("plan-func-history").textContent)
      .toContain("结论历史没取到"));
    expect(document.body.textContent)
      .toContain("请求失败，表格已清空；这不代表这条用例没有改判记录。");
    const table = screen.getByTestId("plan-func-history-table");
    expect(table.textContent).not.toContain(FUNC_RESULTS.fail.label);
    expect(screen.queryByTestId("list-pager")).toBeNull();
    expect(document.body.textContent).not.toContain("共 ");
  });

  it("响应不带 total 键：分页器整块不渲染（ListPager 对 null 不画，防「共 0 条」假象）", async () => {
    renderDrawer({ opts: { noTotal: true } });
    await waitFor(() => expect(histCalls()).toHaveLength(1));
    const table = await screen.findByTestId("plan-func-history-table");
    await waitFor(() => expect(table.textContent).toContain(FUNC_RESULTS.fail.label));
    expect(screen.queryByTestId("list-pager")).toBeNull();
    expect(document.body.textContent).not.toContain("共 ");
  });

  it("翻页：点第 2 页再发一条 current=2 的 GET（页码状态真的换了）", async () => {
    // total=2 才画得出第 2 页按钮（ListPager 的页码数 = ceil(total/pageSize)）。
    renderDrawer({ opts: {
      rows: [histRow(), histRow({ id: "h2", seq: 11, comment: "第 11 次改判" })],
      total: 11, // pageSize=10，total>10 才画得出第 2 页按钮（ceil(11/10)=2）
    } });
    const table = await screen.findByTestId("plan-func-history-table");
    await waitFor(() => expect(table.textContent).toContain("第 12 次改判"));
    await waitFor(() => expect(screen.getByTestId("list-pager")).toBeTruthy());
    fireEvent.click(screen.getByTestId("list-pager").querySelector(".ant-pagination-item-2 a") as Element);
    await waitFor(() => expect(histCalls()).toHaveLength(2));
    const q = new URLSearchParams(histCalls()[1].url.split("?")[1] ?? "");
    expect(q.get("current")).toBe("2");
  });
});