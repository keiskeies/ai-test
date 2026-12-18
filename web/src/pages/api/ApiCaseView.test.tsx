// 跨定义平铺 CASE 视图（Phase 2.2 / G14：GET /api-case-view 的消费链 DOM 腿）。
// 钉的是列表契约那一段——URL 带 project_id/current/size 与 keyword/priority（打字零请求、
// 提交才发、切筛选回第 1 页）、「共 N 条」来自服务端 total、默认视图藏 env/upd（首屏 ≤8 列）、
// 从没跑过 ≠「—」、取失败画错误态不画空表、批量执行走既有 POST /api-cases/batch-run 且
// 回包逐条摆（跑了的与没跑的各说各话）、缺 api:case:read 一条请求不打。
// 形状照 track.test.tsx；Select/Enter 把手照 api.test.tsx（rc-* 组件的交互坑两处都踩过）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useEffect } from "react";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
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

import ApiCaseView from "./ApiCaseView";
import { useAuth } from "../../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function row(over: Record<string, unknown> = {}): Record<string, unknown> {
  return { id: "c1", name: "下单成功", priority: "P1", definition_id: "d1",
    definition_name: "创建订单", definition_method: "POST", definition_path: "/order/create",
    owner_id: "u1", owner_name: "张三", last_run_status: "passed",
    last_run_at: "2026-12-07T18:00:00+00:00", env_name: "测试环境",
    updated_at: "2026-12-06T10:00:00+00:00", ...over };
}

// 默认桩：total=37（≠ 屏上 2 行——「共 N 条」必须来自服务端而不是行数现攒）、只回 2 行。
function okList() {
  return { items: [row(), row({ id: "c2", name: "下单余额不足", last_run_status: null,
    last_run_at: null, env_name: null })], next_cursor: null, total: 37 };
}

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function stubFetch(overrides: Record<string, unknown> = {}) {
  const body = { ...okList(), ...overrides };
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (url.includes("/api-case-view")) return resp(200, body);
    if (method === "POST" && url.includes("/api-cases/batch-run")) {
      return resp(200, { runs: [], failed: [] });
    }
    return resp(200, {});
  }) as unknown as typeof fetch;
}

function listGets(): string[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .map((c) => String(c[0])).filter((u) => u.includes("/api-case-view?"));
}
function lastListQ(): URLSearchParams {
  const urls = listGets();
  return new URL(urls[urls.length - 1], "http://x").searchParams;
}
function batchBodies(): Record<string, unknown>[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes("/api-cases/batch-run"))
    .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
}

/** rc-input 的 Enter 有 keyLockRef：一次 keyDown 后锁住，到 keyUp 才放行——按成对来（api.test.tsx 同款）。 */
function pressEnter(el: HTMLElement): void {
  fireEvent.keyDown(el, { key: "Enter", code: "Enter" });
  fireEvent.keyUp(el, { key: "Enter", code: "Enter" });
}
/** 展开指定 testid 的 Select 并点候选（antd 认 mouseDown——api.test.tsx 2265 同款把手）。 */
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
function rowBoxes(): HTMLElement[] {
  return Array.from(document.querySelectorAll('.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
}
const thead = () => document.querySelector(".ant-table-thead")?.textContent ?? "";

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

function renderView(): void {
  render(<MemoryRouter><ApiCaseView /></MemoryRouter>);
}

/**
 * 落地探针：把「到了哪个路径 + 地址上带了什么原文」报给测试。
 *
 * 用 `useLocation()` 而不是只记 pathname —— L-4 要钉的正是 query 那半句，
 * 而只记路径的探针会对「丢了 case=」完全无感（那正是这条腿此前的盲区）。
 * 记原文、不解析：编码形态（`encodeURIComponent` 有没有真被用上）也一并钉住。
 */
function LandedApi({ landed }: { landed: string[] }) {
  const loc = useLocation();
  useEffect(() => {
    landed.push(loc.pathname + loc.search);
  }, [loc, landed]);
  return <div data-testid="landed-api" />;
}

describe("跨定义 CASE 视图消费链", () => {
  it("首屏一条 /api-case-view：project_id + current=1 + size=20；「共 37 条」来自服务端 total", async () => {
    stubFetch();
    renderView();
    await waitFor(() => expect(listGets().length).toBe(1));
    expect(listGets()[0]).toContain("project_id=p1");
    expect(lastListQ().get("current")).toBe("1");
    expect(lastListQ().get("size")).toBe("20");
    // 屏上 2 行、total=37 → 页脚说 37（不是行数现攒）。
    await waitFor(() => expect(document.querySelector("[data-testid='list-footer']")?.textContent)
      .toContain("37"));
    expect(document.querySelector("[data-testid='list-footer']")?.textContent).toContain("共 37 条");
  });

  it("默认视图藏「环境」「更新时间」（首屏 ≤8 列），表头不出现这两列", async () => {
    stubFetch();
    renderView();
    await waitFor(() => expect(screen.getByTestId("apicase-table")).toBeTruthy());
    await waitFor(() => expect(thead()).toContain("用例名"));
    expect(thead()).toContain("最近结果");
    expect(thead()).not.toContain("环境");
    expect(thead()).not.toContain("更新时间");
  });

  it("打字零请求；Enter 提交恰好一条，keyword 原样（trim 后）上线且 current 回 1", async () => {
    stubFetch();
    renderView();
    await waitFor(() => expect(listGets().length).toBe(1));
    const search = screen.getByTestId("apicase-search");
    fireEvent.change(search, { target: { value: " 下单 " } });
    await new Promise((r) => setTimeout(r, 120));
    expect(listGets().length).toBe(1); // 打字不动请求
    pressEnter(search);
    await waitFor(() => expect(listGets().length).toBe(2));
    expect(lastListQ().get("keyword")).toBe("下单");
    expect(lastListQ().get("current")).toBe("1");
  });

  it("选优先级 P2 → 带 priority=P2 且回到第 1 页（词表只有 P0–P3，越界会 422）", async () => {
    stubFetch();
    renderView();
    await waitFor(() => expect(listGets().length).toBe(1));
    await pickOption("apicase-priority", "P2");
    await waitFor(() => expect(listGets().length).toBe(2));
    expect(lastListQ().get("priority")).toBe("P2");
    expect(lastListQ().get("current")).toBe("1");
  });

  it("last_run_status=null 画「从没跑过」，不是「—」（真事实和口径缺口两回事）", async () => {
    stubFetch();
    renderView();
    await waitFor(() => expect(document.querySelector(".ant-table-tbody")?.textContent).toContain("下单成功"));
    const body = document.querySelector(".ant-table-tbody")?.textContent ?? "";
    expect(body).toContain("从没跑过"); // c2 从没跑过
    expect(body).toContain("通过");     // c1 passed → 词表标签
  });

  it("取列表失败：错误态 + 重试，绝不画「还没有接口用例」的空态", async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api-case-view")) return resp(500, { code: "server_error", message: "boom" });
      return resp(200, {});
    }) as unknown as typeof fetch;
    renderView();
    await waitFor(() => expect(screen.getByTestId("apicase-empty")).toBeTruthy());
    expect(screen.getByTestId("apicase-empty").textContent).toContain("用例视图没取到");
    expect(screen.getByTestId("apicase-empty-retry")).toBeTruthy();
    expect(screen.queryByText("还没有接口用例")).toBeNull();
  });

  it("真空集：首屏空态带「去接口管理」主行动；筛空态带「清除筛选」", async () => {
    stubFetch({ items: [], total: 0 });
    renderView();
    await waitFor(() => expect(screen.getByTestId("apicase-empty")).toBeTruthy());
    expect(screen.getByTestId("apicase-empty").textContent).toContain("还没有接口用例");
    expect(screen.getByTestId("apicase-empty-go")).toBeTruthy();
    // 提交关键词后同样的空集 → 归因换成「当前筛选下没有用例」+ 清除筛选
    const search = screen.getByTestId("apicase-search");
    fireEvent.change(search, { target: { value: "不存在" } });
    pressEnter(search);
    await waitFor(() => expect(screen.getByTestId("apicase-empty").textContent)
      .toContain("当前筛选下没有用例"));
    expect(screen.getByTestId("apicase-empty-clear")).toBeTruthy();
  });

  it("行主操作「打开用例」把两个 id 都带上：/api?def=<id>&tab=case&case=<id>（L-4）", async () => {
    stubFetch();
    const landed: string[] = [];
    render(
      <MemoryRouter initialEntries={["/"]}>
        <Routes>
          <Route path="/" element={<ApiCaseView />} />
          {/* 落地探针：只报「到了 /api，地址上带了什么」。真接口页不属于这条腿。 */}
          <Route path="/api" element={<LandedApi landed={landed} />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(document.querySelector(".ant-table-tbody")?.textContent).toContain("下单成功"));
    // RowActions 的主操作挂在每行；点第一行。
    const opens = screen.getAllByTestId("apicase-row-open");
    expect(opens.length).toBe(2);
    fireEvent.click(opens[0]);
    // L-4 之前这里只钉「点了不炸」，所以「丢掉用例 id」这件事没人能发现 ——
    // 抽屉确实开了（tab=case 那半句一直是通的），丢的是「我要看哪一条」。
    // 取末条：探针挂载时先记过一条 `/api?def=<id>&tab=case&case=<id>` 之外的初址。
    await waitFor(() => expect(landed[landed.length - 1])
      .toBe("/api?def=d1&tab=case&case=c1"));
  });

  it("勾 2 行 → 批量执行 → 确认 → POST /api-cases/batch-run 恰好带这 2 个 id（env_id 不给）", async () => {
    let batchResult: Record<string, unknown> = {
      runs: [{ case_id: "c1", run_id: "r1", ok: true, passed: true, status: 200, run_status: "passed" },
             { case_id: "c2", run_id: "r2", ok: true, passed: false, status: 500, run_status: "failed" }],
      failed: [{ case_id: "c3", code: "recycled", message: "用例已回收，未执行" }],
    };
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "POST" && url.includes("/api-cases/batch-run")) return resp(200, batchResult);
      if (url.includes("/api-case-view")) return resp(200, okList());
      return resp(200, {});
    }) as unknown as typeof fetch;
    renderView();
    await waitFor(() => expect(rowBoxes().length).toBe(2));
    fireEvent.click(rowBoxes()[0]);
    fireEvent.click(rowBoxes()[1]);
    // 批量入口 2026-12-11 收进行首竖排 ⋮ 菜单：展开后才在 DOM 里（标题带计数）
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    await waitFor(() => expect(screen.getByTestId("apicase-batch-bar").textContent)
      .toContain("批量处理（选中 2 项）"));
    fireEvent.click(screen.getByTestId("apicase-batch-run"));
    // Modal.confirm 的 okText 是「开始执行」——按钮名即确认锚点（api.test.tsx D251 同款）。
    fireEvent.click(await screen.findByRole("button", { name: "开始执行" }));
    await waitFor(() => expect(batchBodies().length).toBe(1));
    expect(batchBodies()[0].project_id).toBe("p1");
    expect([...(batchBodies()[0].case_ids as string[])].sort()).toEqual(["c1", "c2"]);
    // env_id 不给 = 每条走各自模块链解析的默认环境（后端 schema 原文口径）。
    expect(batchBodies()[0].env_id).toBeUndefined();
    // 回包逐条摆：跑了的 2 条 + 没跑的 1 条各说各话（一句 toast 会把没跑的说过）。
    await waitFor(() => expect(screen.getByTestId("apicase-batch-summary").textContent)
      .toContain("共 3 条"));
    expect(screen.getByTestId("apicase-batch-summary").textContent).toContain("未执行 1 条");
    expect(screen.getAllByTestId("apicase-batch-row").length).toBe(2);
    expect(screen.getByTestId("apicase-batch-failed").textContent).toContain("未执行");
    fireEvent.click(screen.getByTestId("apicase-batch-close"));
  });

  it("选中超 100 条：先拦住说清楚，不发请求（后端 case_ids le=100，让用户点到 422 是前端失职）", async () => {
    const many = Array.from({ length: 101 }, (_, i) => row({ id: "c" + i }));
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api-case-view")) {
        return resp(200, { items: many, next_cursor: null, total: 101 });
      }
      return resp(200, {});
    }) as unknown as typeof fetch;
    renderView();
    await waitFor(() => expect(rowBoxes().length).toBe(101));
    // 全选框一次勾上 101 行
    fireEvent.click(document.querySelector('.ant-table-thead input[type="checkbox"]') as HTMLElement);
    await waitFor(() => {
      const bx = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=checkbox]"));
      expect(bx.length > 0 && bx.every((b) => b.checked)).toBe(true);
    });
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    expect(screen.getByTestId("apicase-batch-bar").textContent).toContain("批量处理（选中 101 项）");
    fireEvent.click(screen.getByTestId("apicase-batch-run"));
    await waitFor(() => expect(document.body.textContent).toContain("单次最多批量执行 100 条"));
    expect(batchBodies().length).toBe(0);
  });

  it("缺 api:case:read：一条请求不打，画一句无权限说明", async () => {
    useAuth.setState({
      user: { id: "u2", account: "b", name: "李四", email: null, is_system_admin: false, status: "active" },
      project: { ...PROJECT, my_role: "PROJECT_MEMBER", my_perms: ["api:def:read"] }, ready: true,
    });
    stubFetch();
    renderView();
    await waitFor(() => expect(screen.getByTestId("apicaseview-no-gate")).toBeTruthy());
    expect(screen.getByTestId("apicaseview-no-gate").textContent).toContain("api:case:read");
    expect(listGets().length).toBe(0);
  });

  // ── W2：批量编辑（镜像 api.tsx 的 KEEP/CLEAR 哨兵；ApiCase 无 tags 列，只钉优先级/可见性/版本）

  it("勾行 → 批量编辑 → 改优先级 → POST /api-cases/batch-update 恰好带这 2 个 id + priority，其余字段不发", async () => {
    const bodies: Record<string, unknown>[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api-case-view")) return resp(200, okList());
      if (method === "POST" && url.includes("/api-cases/batch-update")) {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return resp(200, { ok: true, affected: 2 });
      }
      return resp(200, {});
    }) as unknown as typeof fetch;
    renderView();
    await waitFor(() => expect(rowBoxes().length).toBe(2));
    fireEvent.click(rowBoxes()[0]);
    fireEvent.click(rowBoxes()[1]);
    const trig = document.querySelector<HTMLElement>("[data-testid='batch-menu-trigger']");
    fireEvent.click(trig!);
    await waitFor(() => expect(screen.getByTestId("apicase-batch-bar").textContent)
      .toContain("批量处理（选中 2 项）"));
    fireEvent.click(screen.getByTestId("apicase-batch-edit"));
    await waitFor(() => expect(screen.getByTestId("apicase-edit-priority")).toBeTruthy());
    await pickOption("apicase-edit-priority", "P1");
    fireEvent.click(screen.getByTestId("apicase-edit-ok"));
    await waitFor(() => expect(bodies.length).toBe(1));
    expect(bodies[0].project_id).toBe("p1");
    expect([...(bodies[0].case_ids as string[])].sort()).toEqual(["c1", "c2"]);
    expect(bodies[0].priority).toBe("P1");
    // 没动的字段一个都不发：KEEP 哨兵绝不能变成 undefined 溜进 body
    expect(bodies[0].project_public).toBeUndefined();
    expect(bodies[0].version_set).toBeUndefined();
    expect(bodies[0].version_id).toBeUndefined();
  });

  it("批量编辑：版本选「解除版本绑定」→ version_set=true + version_id=null（CLEAR 哨兵）", async () => {
    const bodies: Record<string, unknown>[] = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api-case-view")) return resp(200, okList());
      if (method === "POST" && url.includes("/api-cases/batch-update")) {
        bodies.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        return resp(200, { ok: true, affected: 1 });
      }
      return resp(200, {});
    }) as unknown as typeof fetch;
    renderView();
    await waitFor(() => expect(rowBoxes().length).toBe(2));
    fireEvent.click(rowBoxes()[0]);
    const trig = document.querySelector<HTMLElement>("[data-testid='batch-menu-trigger']");
    fireEvent.click(trig!);
    fireEvent.click(screen.getByTestId("apicase-batch-edit"));
    await waitFor(() => expect(screen.getByTestId("apicase-edit-version")).toBeTruthy());
    await pickOption("apicase-edit-version", "解除版本绑定");
    fireEvent.click(screen.getByTestId("apicase-edit-ok"));
    await waitFor(() => expect(bodies.length).toBe(1));
    expect(bodies[0].version_set).toBe(true);
    expect(bodies[0].version_id).toBeNull();
    // 只动了版本：优先级/可见性不发
    expect(bodies[0].priority).toBeUndefined();
    expect(bodies[0].project_public).toBeUndefined();
  });

  it("批量编辑：一项都没改 → 本地先拦，不发请求（empty_update 不该走到后端）", async () => {
    let updateCalls = 0;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.includes("/api-case-view")) return resp(200, okList());
      if (method === "POST" && url.includes("/api-cases/batch-update")) updateCalls += 1;
      return resp(200, {});
    }) as unknown as typeof fetch;
    renderView();
    await waitFor(() => expect(rowBoxes().length).toBe(2));
    fireEvent.click(rowBoxes()[0]);
    const trig = document.querySelector<HTMLElement>("[data-testid='batch-menu-trigger']");
    fireEvent.click(trig!);
    fireEvent.click(screen.getByTestId("apicase-batch-edit"));
    await waitFor(() => expect(screen.getByTestId("apicase-edit-priority")).toBeTruthy());
    fireEvent.click(screen.getByTestId("apicase-edit-ok"));
    await new Promise((res) => setTimeout(res, 200));
    expect(updateCalls).toBe(0);
  });

  it("缺 api:case:update：批量编辑入口不渲染（无权限的按钮不画，不是置灰）", async () => {
    useAuth.setState({
      user: { id: "u3", account: "c", name: "王五", email: null, is_system_admin: false, status: "active" },
      project: { ...PROJECT, my_role: "PROJECT_MEMBER",
        my_perms: ["api:case:read", "api:case:run"] }, ready: true,
    });
    stubFetch();
    renderView();
    await waitFor(() => expect(rowBoxes().length).toBe(2));
    fireEvent.click(rowBoxes()[0]);
    const trig = document.querySelector<HTMLElement>("[data-testid='batch-menu-trigger']");
    fireEvent.click(trig!);
    await waitFor(() => expect(screen.getByTestId("apicase-batch-bar")).toBeTruthy());
    // 批量执行在（有 run 位），批量编辑不在（无 update 位）
    expect(screen.getByTestId("apicase-batch-run")).toBeTruthy();
    expect(screen.queryByTestId("apicase-batch-edit")).toBeNull();
  });
});
