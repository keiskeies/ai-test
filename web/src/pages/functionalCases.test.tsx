// 功能用例页（D193）组件测试：列表/模块树/新建 body/删除/只读门。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;
// 导出会走 downloadBlob：jsdom 没有 createObjectURL/revokeObjectURL，桩掉（同 api.test.tsx）。
URL.createObjectURL = vi.fn(() => "blob:fake") as unknown as typeof URL.createObjectURL;
URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;
// D1143：分栏手柄 pointerdown 会调 setPointerCapture，jsdom 没有这个方法（同 ResizableSplit.test）。
HTMLElement.prototype.setPointerCapture = vi.fn();

import FunctionalCasesPage from "./functionalCases";
import { persistedUiKey } from "../ui/usePersistedUiState";
import { resetGlobalVersion, useGlobalVersion } from "../shared/globalVersion";
import { primeProjectApp, resetProjectApps, useProjectApps } from "../shared/projectApps";

/** 先 bind 再 prime：绑定本来是壳的 bootstrapProjectApps 做的，组件测试里没有壳就自己补。 */
function appFlag(key: Parameters<typeof primeProjectApp>[0], enabled: boolean): void {
  useProjectApps.getState().bind(PROJECT.id);
  primeProjectApp(key, enabled);
}
import { Modal, message } from "antd";
import { useAuth } from "../auth/store";
import type { CaseRow } from "../api/functional";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const READONLY = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

function row(id: string, over: Partial<CaseRow> = {}): CaseRow {
  return {
    id, num: id === "c1" ? 100001 : 100002, project_id: "p1", module_id: "m1",
    template_id: "tpl1", name: "用例" + id, priority: "P2", description: null,
    precondition: null, steps: [], remark: null, case_status: "prepare",
    recycled: false, custom_fields: {},
    owner_id: null, owner_name: null, tags: [],
    created_by: "u1", created_by_name: "张三",
    updated_by: "u1", updated_by_name: "张三",
    created_at: "2026-11-23T10:00:00+08:00", updated_at: "2026-11-23T10:00:00+08:00", ...over,
  };
}
const ROWS = [
  row("c1", { name: "登录成功", priority: "P0", owner_id: "u2", owner_name: "李四",
    tags: ["回归", "核心", "冒烟"],
    precondition: "已登录", steps: [{ desc: "点登录", expected: "进入首页" }],
    remark: "冒烟必跑", case_status: "underway" }),
  row("c2", { name: "登录失败", module_id: null }),
];

const calls: { url: string; method: string; body: unknown; form?: FormData }[] = [];

/** 列表这一路的盘面：有数据 / 数据集真为空 / 请求挂了。逐条空态腿自己拧，default 在
 *  `mockBackend()` 里复位（那是唯一装配点，漏复位就会污染下一条腿，同 appFlag 的注释）。 */
let listMode: "rows" | "empty" | "fail" = "rows";
/** D-2：统计这一路的盘面：正常 / 请求挂了 / 真零。与 listMode 同理——「没取到」与
 *  「真的 0」必须能在桩里分开拧，否则两条互斥断言腿会互相假装通过。 */
let statsMode: "ok" | "fail" | "zero" = "ok";
/** G16：工作视图读面的调用序列（懒挂与回收站那两腿全靠它数）。 */
let wbReqs: string[] = [];
/** F-2：候选公共库这一路的盘面。与 listMode / statsMode 同理——「没取到」「取到但都是别人的」
 *  「一个都没有」是三个不同的结论，桩里拧不到一起，对应断言腿就会互相假装通过。 */
let libMode: "mixed" | "blockedOnly" | "none" | "fail" = "mixed";
/** F-2：加入这一路的盘面（ok / 后端重复项护栏 409 / 库被移交 403）。 */
let libAddMode: "ok" | "conflict" | "forbidden" = "ok";

function libRow(id: string, over: Record<string, unknown> = {}) {
  return { id, project_id: "p1", name: "库" + id, description: null, visibility: "public",
    item_count: 3, created_by: "u1", created_by_name: "张三", created_at: null, updated_at: null,
    can_write: true, can_grant: true, ...over };
}

// D219：功能用例页工具栏要的 /filter-meta（形状与后端 filter_registry 一致）。
// supported_view_types 必须含 functional_case，否则工具栏按「本页不支持」画——
// 那会把「桩没 mock 到」演成「功能不存在」。
const FC_META = {
  view_type: "functional_case",
  fields: [
    { field: "name", label: "用例名称", kind: "text",
      ops: ["CONTAINS", "EQUALS", "IN", "NOT_CONTAINS", "NOT_EQUALS", "NOT_IN"] },
    { field: "priority", label: "优先级", kind: "enum",
      ops: ["EMPTY", "EQUALS", "IN", "NOT_EQUALS", "NOT_EMPTY"] },
  ],
  supported_view_types: ["functional_case"],
  view_label: "功能用例",
  operators: [], labels: {}, kinds: {}, unavailable: {},
};

/** 从列表 URL 取 query（同 adbCases.test.tsx 的取法）。 */
function qsOf(url: string): URLSearchParams {
  return new URLSearchParams(url.slice(url.indexOf("?") + 1));
}

/** 回收站入口：有模块管理权时左树那行是唯一入口，否则右工具栏那枚兜底。 */
function recycledToggle(): HTMLElement {
  return screen.queryByTestId("module-recycled-toggle")
    ?? screen.getByTestId("fc-recycled");
}
function clickRecycled(): void {
  fireEvent.click(recycledToggle());
}

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function mockBackend(): void {
  calls.length = 0;
  listMode = "rows";
  statsMode = "ok";
  wbReqs = [];
  libMode = "mixed";
  libAddMode = "ok";
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    // D339：multipart 的 body 是 FormData，JSON.parse 必抛。不分支的话「导入」两条腿
    // 的红会是「未 mock 的请求」而不是断言本身，看不出是没接上还是接错了。
    const form = init?.body instanceof FormData ? (init.body as FormData) : undefined;
    const body = form || !init?.body ? undefined : JSON.parse(String(init.body));
    calls.push({ url, method, body, ...(form ? { form } : {}) });
    if (url.includes("/projects/p1/members")) {
      return resp(200, { items: [{ user_id: "u2", account: "li", name: "李四" }] });
    }
    if (url.includes("/filter-meta")) return resp(200, FC_META);
    if (url.includes("/saved-views")) return resp(200, []);
    if (url.includes("/functional-modules/tree") && method === "GET") {
      return resp(200, { tree: [{ id: "m1", parent_id: null, name: "登录模块", sort: 0,
        status: "normal", case_count: 1, children: [] }], recycled: [] });
    }
    // D268：脑图抽屉一开就拉整棵树（模块 + 便签 + 用例叶）。
    if (url.includes("/functional-minder") && method === "GET") {
      return resp(200, {
        project_id: "p1",
        nodes: [{ id: "m1", kind: "module", name: "登录模块", parent_id: null, sort: 0,
          case_count: 1, cases: [{ id: "c1", num: 100001, name: "登录成功", priority: "P0" }],
          children: [] }],
        unfiled_cases: [], total_cases: 1,
      });
    }
    // G16：工作视图那份读面（模块 + 带步骤的用例叶，无便签）。与上一条**故意不同形**：
    // 少了便签、用例叶多 steps——两档取的不是同一份数据，桩共用就会把"接错端点"演成绿的。
    if (url.includes("/functional-mind/tree") && method === "GET") {
      wbReqs.push(url);
      return resp(200, {
        project_id: "p1", module_id: null,
        nodes: [{ id: "m1", kind: "module", name: "登录模块", parent_id: null, sort: 0,
          case_count: 1,
          cases: [{ id: "c1", num: 100001, name: "登录成功", priority: "P0",
            steps: [{ desc: "点登录", expected: "进入首页" }], step_count: 1 }],
          children: [] }],
        unfiled_cases: [], module_count: 1, total_cases: 1, total_nodes: 2,
      });
    }
    if (url.includes("/templates?") && method === "GET") {
      return resp(200, { items: [{ id: "tpl1", project_id: "p1", scene: "functional",
        name: "系统默认（功能用例）", description: null, internal: true, is_default: true,
        sort: 0, field_count: 0, created_at: null, updated_at: null }] });
    }
    if (/\/templates\/tpl1(\?|$)/.test(url) && method === "GET") {
      return resp(200, { id: "tpl1", project_id: "p1", scene: "functional",
        name: "系统默认（功能用例）", description: null, internal: true, is_default: true,
        sort: 0, field_count: 0, created_at: null, updated_at: null, fields: [] });
    }
    if (url.includes("/functional-cases/export") && method === "GET") {
      return { ok: true, status: 200, blob: async () => new Blob(["x"]),
        json: async () => ({}) } as unknown as Response;
    }
    // D339：脑图模板/导出是二进制流；导出把 module_id 原样回显在 URL 上，断言直接读 calls。
    if (/\/functional-cases\/xmind-(template|export)$/.test(url.split("?")[0]) && method === "GET") {
      return { ok: true, status: 200, blob: async () => new Blob(["x"]),
        json: async () => ({}) } as unknown as Response;
    }
    // D339：导入按文件名分岔——坏名字回 422 带脑图路径。一份 mock 同时喂成功与失败两腿，
    // 免得「成功的那条绿」被误当成「失败弹层也接上了」。
    if (url.includes("/functional-cases/xmind-import") && method === "POST") {
      const up = form?.get("file");
      const name = up instanceof File ? up.name : "";
      if (name.startsWith("bad")) {
        return resp(422, { code: "import_invalid", message: "脑图有 2 处问题，一处都没落库",
          details: { errors: [
            { path: "登录模块/登录成功", message: "编号 7 在本项目不存在：`id:` 只用来更新已有用例，新建请把这一行删掉" },
            { path: "未分组用例", message: "用例名为空：`tc:` 后面要写名称" }] } });
      }
      return resp(200, { created: 2, updated: 1, rows: 3, modules: 1 });
    }
    // D277：当前页评审/执行结论批量投影（c1 有评审+执行，c2 两件都没发生过）
    if (url.includes("/functional-case-summary-batch") && method === "POST") {
      const ids = (body as { case_ids: string[] }).case_ids;
      return resp(200, { items: ids.map((id) => id === "c1"
        ? { case_id: id, review_result: "pass", review_name: "初评",
            exec_result: "blocked", exec_at: "2026-01-01T00:00:00Z" }
        : { case_id: id, review_result: null, review_name: null,
            exec_result: null, exec_at: null }), total: ids.length });
    }
    if (/\/functional-cases\?/.test(url) && method === "GET") {
      // D417 空态腿要分得开「数据集真为空」与「请求挂了」：前者 items=[] + total=0，
      // 后者 500。both 都会画空态，但话术与主行动必须不同（error 变体 vs first/filtered）。
      if (listMode === "fail") {
        return resp(500, { code: "db_error", message: "用例库挂了", details: null });
      }
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const recycled = q.get("recycled") === "true";
      if (listMode === "empty") return resp(200, { items: [], next_cursor: null, total: 0 });
      const items = recycled ? ROWS.map((r) => ({ ...r, recycled: true })) : ROWS;
      return resp(200, { items, next_cursor: null, total: items.length });
    }
    if (/\/functional-cases\/stats$/.test(url) && method === "POST") {
      // D-2：挂腿回 500（前端把 stats 置 null），零腿回全 0——两腿的画法必须不同，
      // 若桩把两者混成一坨，「null 不许画 0」这条断言就永远没有机会红。
      if (statsMode === "fail") {
        return resp(500, { code: "db_error", message: "统计挂了", details: null });
      }
      if (statsMode === "zero") {
        const gb = (body as { group_by?: string }).group_by ?? "priority";
        return resp(200, { total: 0, recycled_total: 0, group_by: gb, groups: [] });
      }
      // D236：分组轴由请求 body 决定，mock 跟着变——这样测试能证明「切换轴会重取」。
      const groupBy = (body as { group_by?: string }).group_by ?? "priority";
      const groups = groupBy === "module"
        ? [
          { key: "m1", label: "登录模块", count: 1 },
          { key: "", label: "未分类", count: 1 },
        ]
        : groupBy === "creator"
          ? [{ key: "u1", label: "张三", count: 2 }]
          : groupBy === "owner"
            ? [{ key: "u2", label: "李四", count: 1 }, { key: "", label: "—", count: 1 }]
            : groupBy === "case_status"
              ? [
                { key: "prepare", label: "准备中", count: 1 },
                { key: "underway", label: "进行中", count: 1 },
                { key: "completed", label: "已完成", count: 0 },
              ]
              : [
            { key: "P0", label: "P0", count: 1 },
            { key: "P1", label: "P1", count: 0 },
            { key: "P2", label: "P2", count: 1 },
            { key: "P3", label: "P3", count: 0 },
          ];
      return resp(200, {
        total: 2, recycled_total: 0, group_by: groupBy, groups,
      });
    }
    if (url.endsWith("/functional-cases") && method === "POST") {
      // F-2：只按**这个专属名字**回失败，别把整条 POST 拧挂——createMode 全局置 fail 会把
      // 「保存并继续添加」那两条腿的 toast 一起干掉，失败形状就变成「别的用例也坏了」。
      if ((body as { name?: string })?.name === "建不成的用例") {
        return resp(422, { code: "name_duplicated", message: "同名用例已存在", details: null });
      }
      return resp(201, { ...row("c9"), ...body });
    }
    // D289：编辑用例（PATCH 带 *_set 哨兵）；回执按请求覆盖，前端只看成功/失败
    if (/\/functional-cases\/c1$/.test(url) && method === "PATCH") {
      return resp(200, { ...row("c1"), ...body });
    }
    if (/\/functional-cases\/batch-update$/.test(url) && method === "POST") {
      return resp(200, { ok: true, affected: (body.case_ids as string[]).length });
    }
    // D552：批量移动到模块（端点 functional_case_batch_move，D676）——回执 moved=勾选数
    if (/\/functional-cases\/batch-move$/.test(url) && method === "POST") {
      return resp(200, { ok: true, moved: (body.case_ids as string[]).length });
    }
    if (/\/functional-cases\/batch-restore$/.test(url) && method === "POST") {
      // D253：后端是「能恢复的都恢复」，affected 可能小于勾选数——mock 按请求原样回
      return resp(200, { ok: true, affected: (body.case_ids as string[]).length });
    }
    if (/\/functional-cases\/batch-purge$/.test(url) && method === "POST") {
      return resp(200, { ok: true, affected: (body.case_ids as string[]).length });
    }
    if (/\/functional-cases\/batch-copy$/.test(url) && method === "POST") {
      return resp(200, { ok: true, affected: (body.case_ids as string[]).length, case_ids: [] });
    }
    if (/\/functional-cases\/c1\/(un)?follow$/.test(url) && method === "POST") {
      const unfollow = /unfollow$/.test(url);
      return resp(200, { following: !unfollow, follower_count: unfollow ? 0 : 1 });
    }
    if (/\/functional-cases\/c1\/delete$/.test(url) && method === "POST") {
      return resp(200, { ok: true, affected: 1 });
    }
    if (/\/functional-cases\/c1\/restore$/.test(url) && method === "POST") {
      return resp(200, { ...row("c1"), recycled: false });
    }
    // ── F-2：候选公共库 / 加入库 ─────────────────────────────────────────────
    // mixed 那一条**故意混一条 can_write:false**：页面必须既不画它的名字、又要报出「另有 K 个」。
    // 三种盘面各回各的形状（同 listMode 的理由）——「没取到」与「取到但一个都不能写」
    // 在界上是两句话，桩里回同一个东西，那两条腿就分不出来谁红。
    if (url.includes("/public-libraries?") && method === "GET") {
      if (libMode === "fail") return resp(500, { code: "db_error", message: "公共库列表挂了" });
      if (libMode === "none") return resp(200, { items: [], total: 0 });
      if (libMode === "blockedOnly") {
        return resp(200, { items: [libRow("l1", { can_write: false }), libRow("l2", { can_write: false })], total: 2 });
      }
      return resp(200, { items: [libRow("l1", { name: "回归公共库" }),
        libRow("l2", { name: "别人的库", can_write: false })], total: 2 });
    }
    if (/\/public-libraries\/l1\/items$/.test(url) && method === "POST") {
      if (libAddMode === "conflict") {
        return resp(409, { code: "conflict", message: "该用例已在此库中", details: null });
      }
      if (libAddMode === "forbidden") {
        return resp(403, { code: "forbidden", message: "只有库所属项目成员可写/授权", details: null });
      }
      return resp(201, { id: "i1", library_id: "l1", case_name: "新用例", priority: "P2",
        description: null, precondition: null, steps: [], remark: null, case_status: "prepare",
        tags: [], source_project_id: "p1", source_case_id: "c9", added_by: "u1",
        added_by_name: "张三", created_at: null });
    }
    // D554：批量加入公共库（全有或全无）。回执 added=条数。
    if (/\/public-libraries\/l1\/items\/batch$/.test(url) && method === "POST") {
      return resp(200, { ok: true, added: (body.case_ids as string[]).length });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

// D253：批量恢复用 Modal.confirm（静态挂在 body，cleanup 收不走），每个用例后清一次，
// 否则下一个用例的 findByRole("dialog") 会摸到上一张残留弹窗。
// D330 同款泄漏还有 antd 的 message 单例（页面用静态 message.warning，不随组件卸载）：
// 实测两条「不发请求」的用例断言同一句话时，第二条摸到第一条的**尸体**得到 2 个元素。
// 为什么 destroy() 不够：它给节点挂 leave 动画类，删除动作挂在 animationend 上，而 jsdom
// 不跑动画 ⇒ 节点永远留在树里（失败 DOM 里的 `ant-message-move-up-leave-active` 就是它）。
// 为什么不能整只 `.ant-message` 容器摘掉：也实测过——antd 静态实例缓存了自己的 holder 节点，
// 容器没了就不再重建，于是后面所有 toast 断言集体红（4 条）。所以只摘 notice 外壳、留容器。
// 判据不退化成 getAllByText：那等于放弃「恰好出现一次」，而这条的正主是「本用例这次点击
// 产生的那一条」，容器的续存会让存在性断言变成恒真（同 memory「上一条 cleanup 后的续存吃掉下一条」）。
afterEach(() => {
  Modal.destroyAll();
  message.destroy();
  document.querySelectorAll(".ant-message-notice-wrapper").forEach((n) => n.remove());
  cleanup();
});
beforeEach(() => {
  cleanup();
  localStorage.clear();
  // 2026-12-03 产品化改版：P2 列默认收进「更多列」。本文件要验的正是这些列的渲染，
  // 显式写一份「全不隐藏」的列偏好（等价于用户点开了全部列）。
  localStorage.setItem("tp.listCols.functional_case", JSON.stringify({ hidden: [] }));
  resetGlobalVersion();
  // D318：minder.enable 决定「脑图」这一档视图存不存在。缓存跨用例不清，
  // 下面那条「关掉就一个字不画」的用例会污染 D297 那条（视图档直接找不到，红得莫名其妙）。
  resetProjectApps();
  mockBackend();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

function renderPage(): void {
  render(<MemoryRouter><FunctionalCasesPage /></MemoryRouter>);
}

/** 工具栏「更多」：统计/模板/导入导出收进菜单（2026-12-03 可见控件 ≤8）。 */
async function openMore(): Promise<void> {
  fireEvent.click(screen.getByTestId("fc-more"));
  await waitFor(() => expect(screen.getByTestId("fc-stats")).toBeTruthy());
}

/** 行内次要动作（查看引用/编辑）仍在 ⋯ 菜单里：先展开再点。 */
async function openRowMenu(index = 0): Promise<void> {
  fireEvent.click(screen.getAllByTestId("fc-row-actions-more")[index]);
  await waitFor(() => expect(screen.getByTestId("fc-edit")).toBeTruthy());
}

describe("功能用例列表", () => {
  it("?detail=c1 深链：行到货后自动打开同一条抽屉", async () => {
    render(<MemoryRouter initialEntries={["/?detail=c1"]}><FunctionalCasesPage /></MemoryRouter>);
    const drawer = await screen.findByTestId("fc-row-detail");
    expect(drawer.textContent).toContain("优先级");
  });

  it("行详情抽屉：点「详情」不离开列表，字段与完整详情入口都在", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.click(screen.getAllByTestId("fc-row-open")[0]);
    const drawer = await screen.findByTestId("fc-row-detail");
    expect(drawer.textContent).toContain("优先级");
    expect(drawer.textContent).toContain("责任人");
    expect(screen.getByText("打开完整详情")).toBeTruthy();
  });

  it("渲染模块树、用例行与总条数", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.getAllByText("登录模块").length).toBeGreaterThan(0);
    expect(screen.getByTestId("list-pager").textContent).toContain("共 2 条");
    expect(screen.getByTestId("fc-new")).toBeTruthy();
  });

  // D824：对齐 MS 线上功能用例列表——右栏顶部有「全部用例 (N)」计数标题（线上 .count-div
  // 18px/500，选中模块后词仍是「全部用例」、数字随 total 变）；右上是「创建用例 / 导入」。
  it("D824：计数标题「全部用例 (N)」跟着服务端 total 走，主 CTA 是「创建用例」", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const count = screen.getByTestId("fc-list-count");
    expect(count.textContent!.replace(/\s+/g, " ").trim()).toBe("全部用例 (2)");
    expect(count.getAttribute("data-count")).toBe("2");
    expect(screen.getByTestId("fc-new").textContent).toContain("创建用例");
    expect(screen.getByTestId("fc-new").textContent).not.toContain("新建用例");
  });

  it("D824：明面「导入」按钮走同一个 Excel 选择器（fc-import-input），只读角色不画", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const top = screen.getByTestId("fc-import-top");
    expect(top.textContent).toContain("导入");
    const input = screen.getByTestId("fc-import-input") as HTMLInputElement;
    let clicked = 0;
    const orig = input.click;
    input.click = () => { clicked += 1; };
    fireEvent.click(top);
    expect(clicked).toBe(1);
    input.click = orig;
    // 「更多」里的「按模板导入」原样保留（同一路由，只是多一个明面入口）
    await openMore();
    expect(screen.getByTestId("fc-import")).toBeTruthy();
  });

  it("D824：只读角色不画「创建用例」也不画「导入」", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.queryByTestId("fc-new")).toBeNull();
    expect(screen.queryByTestId("fc-import-top")).toBeNull();
  });

  it("D277 评审/执行两列：一次批量；从未发生画「未评审/未执行」而不是「未通过」", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("fc-review-c1").textContent).toBe("通过"));
    expect(screen.getByTestId("fc-exec-c1").textContent).toBe("阻塞");
    // c2 从未评审/执行：画「未评审/未执行」，不把没发生过的画成未通过
    expect(screen.getByTestId("fc-review-c2").textContent).toBe("未评审");
    expect(screen.getByTestId("fc-exec-c2").textContent).toBe("未执行");
    const batches = calls.filter((c) => c.url.includes("/functional-case-summary-batch"));
    expect(batches).toHaveLength(1);
  });

  it("新建：POST body 带模板与自定义值", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.click(screen.getByTestId("fc-new"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/templates?"))).toBe(true));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/templates/tpl1"))).toBe(true));
    fireEvent.change(screen.getByTestId("fc-field-name"), { target: { value: "新用例" } });
    fireEvent.click(screen.getByTestId("fc-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/functional-cases"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({
        project_id: "p1", name: "新用例", priority: "P2",
        template_id: "tpl1", custom_fields: {}, module_id: null, owner_id: null, tags: [],
      });
    });
  });

  it("删除：POST + body", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.click(screen.getAllByTestId("fc-del")[0]);
    const ok = await screen.findByRole("button", { name: "放入回收站" });
    fireEvent.click(ok);
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/c1\/delete$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", case_id: "c1" });
    });
  });

  it("D297：脑图是页内视图（占满右栏），不是抽屉；全屏只收起左树", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(calls.some((c) => c.url.includes("/functional-minder"))).toBe(false);  // 不开脑图不发请求
    fireEvent.click(screen.getByTestId("fc-view-mind"));
    await waitFor(() => expect(screen.getByTestId("minder-module-m1")).toBeTruthy());
    const req = calls.find((c) => c.method === "GET" && c.url.includes("/functional-minder"));
    expect(req).toBeTruthy();
    expect(req!.url).toContain("project_id=p1");
    expect(screen.getByTestId("minder-case-c1").textContent).toContain("登录成功");
    // 页内视图：画布在页面里（不是抽屉/弹层），列表让位
    expect(screen.queryByTestId("fc-mind-drawer")).toBeNull();
    expect(screen.getByTestId("fc-mind-pane").closest(".ant-drawer")).toBeNull();
    expect(screen.getByTestId("fc-mind-pane").style.display).toBe("flex");
    // 全屏：只收左树，切回来左树还在
    expect(screen.getByTestId("fc-tree-aside")).toBeTruthy();
    fireEvent.click(screen.getByTestId("fc-mind-full"));
    await waitFor(() => expect(screen.queryByTestId("fc-tree-aside")).toBeNull());
    fireEvent.click(screen.getByTestId("fc-mind-full"));
    await waitFor(() => expect(screen.getByTestId("fc-tree-aside")).toBeTruthy());
  });

  // D318：minder.enable 的文案是「用例库脑图入口」——关掉之后「脑图」这一档视图必须整条不在。
  // 未挂载也不画（functionalCases.tsx 的 mindMounted 与开关是同一个条件），所以关着时
  // /functional-minder 一个字都不该请求。
  it("D318：项目关闭 minder.enable → 「脑图」视图档不画，也不预取脑图数据", async () => {
    appFlag("minder.enable", false);
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.queryByTestId("fc-view-mind")).toBeNull();
    expect(screen.queryByTestId("fc-mind-pane")).toBeNull();
    expect(calls.some((c) => c.url.includes("/functional-minder"))).toBe(false);
    // 关掉脑图后整条切换器也不画：只剩「列表」一段的 Segmented 点了没动静，业主明确指过
    // 它「看着像多出来的标签」。列表内容本身仍在（正对照：用例行照常渲染），只是不再
    // 用一段假页签去标它。
    expect(screen.queryByTestId("fc-view")).toBeNull();
    expect(screen.getByTestId("list-pager").textContent).toContain("共 2 条");
  });

  // D318 第二道 gate（functionalCases.tsx:1121 的 minderOn && mindMounted）。
  // 为什么两道都要钉：页签那道 gate 只在「还没打开过脑图」时起作用；人在这里点开脑图之后
  // 去设置页把开关关掉（上一用例已钉过「翻开关当场生效，不用刷新」），mindMounted 仍是 true。
  // 少了面板这道 gate，脑图会带着自己的画布与请求继续留在页面上——页签消失、内容却还在，
  // 这是「开关只藏了一半」。变异验证：只拆面板 gate 时这条红、上面那条绿（两者各测一段）。
  it("D318：脑图已打开后中途关开关 → 已挂载的面板也让位，不留在页面上", async () => {
    appFlag("minder.enable", true);
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.click(screen.getByTestId("fc-view-mind"));
    await waitFor(() => expect(screen.getByTestId("fc-mind-pane")).toBeTruthy());
    expect(calls.some((c) => c.url.includes("/functional-minder"))).toBe(true);

    appFlag("minder.enable", false);
    await waitFor(() => expect(screen.queryByTestId("fc-mind-pane")).toBeNull(), { timeout: 2000 });
    expect(screen.queryByTestId("fc-view-mind")).toBeNull();
    // 正对照：让位的只有脑图，列表还在原位（不是整页被开关收走）
    expect(screen.getByText("登录成功")).toBeTruthy();
  });

  // ── G16：脑图里的第二档「工作视图」（挂 MindWorkbench）────────────────────────
  // 结构画布管"用例挂在哪儿"，工作视图管"用例怎么验"（带步骤、无便签、只读）。
  // 这里只钉挂载那一件事（组件本体在 MindWorkbench.test.tsx 有九条）：
  // ① 默认仍是结构档，且一个 /functional-mind/tree 请求都不发；
  // ② 切到工作视图才挂、才取数，切回列表再切回脑图仍在；
  // ③ 回收站里那一档整条不画（端点只查 status==normal，画出来就是把"当前视图"指到别处）。
  it("G16：脑图默认结构档，工作视图不预取；切过去才挂 MindWorkbench 并取数", async () => {
    appFlag("minder.enable", true);
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.click(screen.getByTestId("fc-view-mind"));
    await waitFor(() => expect(screen.getByTestId("minder-module-m1")).toBeTruthy());
    // 结构档在画，工作视图零请求（懒挂：看不见的取数不该已经在打后端）
    expect(wbReqs).toHaveLength(0);
    expect(screen.getByTestId("fc-mind-structure").style.display).toBe("flex");
    // 切档
    fireEvent.click(screen.getByTestId("fc-mind-mode-workbench"));
    const wb = await screen.findByTestId("mind-workbench");
    expect(wb.textContent).toContain("登录成功");
    expect(wbReqs).toHaveLength(1);
    expect(wbReqs[0]).toContain("project_id=p1");
    // 结构画布让位但没卸载（它的展开层级是用户点出来的，值一次保活）
    expect(screen.getByTestId("fc-mind-structure").style.display).toBe("none");
    // 切回结构档：不重新取数（工作视图那份也没白扔）
    fireEvent.click(screen.getByTestId("fc-mind-mode-structure"));
    await waitFor(() => expect(screen.getByTestId("minder-module-m1")).toBeTruthy());
    expect(wbReqs).toHaveLength(1);
  });

  it("G16：工作视图跟着左树选的模块取子树；保存步骤后列表与左树计数都重取", async () => {
    appFlag("minder.enable", true);
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.click(screen.getByTestId("fc-view-mind"));
    fireEvent.click(screen.getByTestId("fc-mind-mode-workbench"));
    await screen.findByTestId("mind-workbench");
    // 左树点「登录模块」→ 工作视图按 module_id 重取（它没有"保活"，换范围就该换数据）
    fireEvent.click(within(screen.getByTestId("fc-tree-aside")).getByText("登录模块"));
    await waitFor(() => expect(wbReqs.some((u) => u.includes("module_id=m1"))).toBe(true));
    // 就地编步骤：PATCH 走既有用例端点，成功后列表页自己的行与左树计数都重取一遍
    fireEvent.click(screen.getByTestId("mind-edit-c1"));
    const save = await screen.findByTestId("step-save");
    const listCallsBefore = calls.filter((c) => /\/functional-cases\?/.test(c.url)).length;
    const treeCallsBefore = calls.filter((c) => c.url.includes("/functional-modules/tree")).length;
    fireEvent.click(save);
    await waitFor(() => {
      const p = calls.find((c) => c.method === "PATCH" && /\/functional-cases\/c1$/.test(c.url));
      expect(p).toBeTruthy();
    });
    await waitFor(() => {
      expect(calls.filter((c) => /\/functional-cases\?/.test(c.url)).length).toBeGreaterThan(listCallsBefore);
      expect(calls.filter((c) => c.url.includes("/functional-modules/tree")).length).toBeGreaterThan(treeCallsBefore);
    });
  });

  it("G16：回收站里脑图只剩结构档（工作视图那一档整条不画，也不发它的请求）", async () => {
    // /functional-mind/tree 只查 status==normal 的模块与用例（mind_services.py:83/94）。
    // 在回收站语境下画那棵树 = 把「当前视图里的东西」指到正常库上去，是一句假话；
    // 而留一档点了没动静的切换器是假控件（D318 收掉单档 Segmented 同口径）。所以整档收掉。
    appFlag("minder.enable", true);
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    clickRecycled();
    fireEvent.click(screen.getByTestId("fc-view-mind"));
    await waitFor(() => expect(screen.getByTestId("minder-module-m1")).toBeTruthy());
    expect(screen.queryByTestId("fc-mind-mode")).toBeNull();
    expect(screen.queryByTestId("mind-workbench")).toBeNull();
    expect(wbReqs).toHaveLength(0);
    // 正对照：结构档在回收站照旧可用（收掉的只有借正常数据说话的那一档）
    expect(screen.getByTestId("fc-mind-structure").style.display).toBe("flex");
  });

  it("READONLY：新建/删除/编辑不在 DOM", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.queryByTestId("fc-new")).toBeNull();
    expect(screen.queryByTestId("fc-del")).toBeNull();
    // 编辑在 ⋯ 菜单里：展开后（查看引用仍可见）确认编辑项也没有
    fireEvent.click(screen.getAllByTestId("fc-row-actions-more")[0]);
    await waitFor(() => expect(screen.getByTestId("fc-row-refs")).toBeTruthy());
    expect(screen.queryByTestId("fc-edit")).toBeNull();
  });

  it("D219 空条件不拼 filter；应用「用例名称包含 登录」后下一次列表请求带条件 JSON", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const listUrls = (): string[] => calls.filter((c) =>
      c.method === "GET" && /\/functional-cases\?/.test(c.url)).map((c) => c.url);
    expect(qsOf(listUrls()[0]).has("filter")).toBe(false); // 空条件整个参数不上线（不是 filter=）
    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const cond = await within(panel).findByTestId("lt-cond-row");
    fireEvent.change(within(cond).getByTestId("lt-val-text"), { target: { value: "登录" } });
    fireEvent.click(within(panel).getByTestId("lt-apply"));
    await waitFor(() => expect(listUrls().length).toBe(2));
    // 字段名来自后端 meta 的第一项（name），前端不自列字段
    expect(JSON.parse(qsOf(listUrls()[1]).get("filter")!)).toEqual({
      search_mode: "AND",
      conditions: [{ field: "name", operator: "CONTAINS", value: "登录" }],
    });
  });

  it("D219 列设置勾掉「自定义字段」只藏那一列（其余表头原样）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const thead = (): string => document.querySelector(".ant-table-thead")?.textContent ?? "";
    expect(thead()).toContain("自定义字段");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    // D1141：MS 实测表头第一列叫「ID」；全量列序里「版本」排在「执行结果」后、责任人前，
    // 本地扩展的四列压到 MS 十四列之后（列设置里仍可勾回）。
    expect(labels).toEqual(["ID", "用例名称", "评审结果", "标签", "所属模块", "更新时间", "创建人", "创建时间",
      "用例描述", "执行结果", "版本", "责任人", "用例等级", "用例状态", "用例类型", "执行方式",
      "自定义字段", "更新人"]);
    fireEvent.click(boxes[labels.indexOf("自定义字段")]);
    await waitFor(() => expect(thead()).not.toContain("自定义字段"));
    expect(thead()).toContain("用例等级");
  });
});

// ── D232：功能用例批量编辑（优先级 / 模块） ────────────────────────────────
const visibleOptions = (): HTMLElement[] => Array.from(document.querySelectorAll(
  ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")) as HTMLElement[];

/** 打开某个 Select 并点选文案与 label 完全一致的选项（模糊匹配会撞上「不修改模块」）。 */
async function pick(testid: string, label: string): Promise<void> {
  fireEvent.mouseDown(screen.getByTestId(testid).querySelector(".ant-select-selector")!);
  await waitFor(() => expect(visibleOptions().some((o) => (o.textContent ?? "") === label)).toBe(true));
  fireEvent.click(visibleOptions().find((o) => (o.textContent ?? "") === label)!);
}

/** D551：mode="tags" 的标签输入——combobox 角色取 input、change + Enter（带 keyCode/which）
 *  成签（与 pages/api.test.tsx:2978 的 def-tags 同法；jsdom 里 rc-select 的 tags 模式认这对）。 */
async function pickTag(testid: string, tag: string): Promise<void> {
  const sel = screen.getByTestId(testid);
  const input = within(sel).getByRole("combobox") as HTMLElement;
  fireEvent.change(input, { target: { value: tag } });
  fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
  await waitFor(() => expect((sel.textContent ?? "").includes(tag)).toBe(true));
}

// tableLayout=fixed + scroll.x（D711）后 rc-table 会在 tbody 里多画一行隐藏的 measure-row
// 复刻选择列（title 含 fc-sel-scope）。只取真正的数据行，同 api.test.tsx 的既有口径。
const rowBoxes = (): HTMLInputElement[] =>
  Array.from(document.querySelectorAll(".ant-table-tbody tr.ant-table-row input[type='checkbox']")) as HTMLInputElement[];

/** 批量入口 2026-12-11 从表上方横条改成行首竖排 ⋮ 菜单：勾选后先展开菜单，批量项才在 DOM 里。
 *  只点**表格行里**那一枚（左树的「更多操作」也叫这个名字，按 aria-label 取会先撞上它）。 */
async function openFcBatchMenu(testId = "fc-batch-bar"): Promise<HTMLElement> {
  const more = document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]');
  if (!more) throw new Error("这一行没有 ⋯ 菜单");
  fireEvent.click(more);
  return screen.findByTestId(testId);
}

async function selectFirstTwoRows(): Promise<void> {
  await waitFor(() => expect(rowBoxes().length).toBe(2));
  fireEvent.click(rowBoxes()[0]);
  fireEvent.click(rowBoxes()[1]);
  // 计数在菜单分组标题里（接口页口径），不在按钮文案里——按钮文案带计数会让菜单随勾选抖动。
  await openFcBatchMenu();
}

// ── D395：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）────────────────
// 205 条 = 两页拉取（200 + 5），钉住「所有数据」真的按当前筛选翻完，而不是只勾当前页。
function mockManyCases(total: number): void {
  const all = Array.from({ length: total }, (_, i) =>
    row("c" + (i + 1), i === 0 ? { name: "登录成功" } : { name: "用例" + (i + 1) }));
  const base = global.fetch;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (/\/functional-cases\?/.test(url) && method === "GET") {
      const q = qsOf(url);
      const size = Number(q.get("size") ?? 20);
      const cur = Number(q.get("current") ?? 1);
      const items = all.slice((cur - 1) * size, cur * size);
      calls.push({ url, method, body: undefined });
      return resp(200, { items, next_cursor: null, total: all.length });
    }
    return base(input as RequestInfo | URL, init);
  }) as unknown as typeof fetch;
}

const size200Calls = (): number => calls.filter((c) =>
  c.method === "GET" && /\/functional-cases\?/.test(c.url) && qsOf(c.url).get("size") === "200").length;

describe("D395 表头全选范围", () => {
  it("选择所有数据：按 200/页翻页拉全量，批量复制带全部 205 个 id", async () => {
    mockManyCases(205);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 205 条"));

    // measure-row 会复刻一份选择列 title，取表头那一份（第一份），同 api.test.tsx:407。
    fireEvent.click(screen.getAllByTestId("fc-sel-scope")[0]);
    await waitFor(() => expect(screen.getByTestId("fc-sel-menu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("fc-sel-menu")).getByText("选择所有数据（共 205 条）"));
    // 全选要先按 200/页把 205 条拉回来（异步）：等行复选框落成勾上再展开菜单。
    await waitFor(() => expect(rowBoxes().length > 0 && rowBoxes().every((b) => b.checked)).toBe(true));
    expect((await openFcBatchMenu()).textContent).toContain("批量处理（选中 205 项）");
    expect(size200Calls()).toBe(2); // 200 + 5 两页

    fireEvent.click(screen.getByTestId("fc-copy"));
    await waitFor(() => expect(screen.getByText("批量复制 205 条用例")).toBeTruthy());
    const modal = screen.getByText("批量复制 205 条用例").closest(".ant-modal") as HTMLElement;
    fireEvent.click(within(modal).getByRole("button", { name: /复\s*制/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-copy$/.test(x.url));
      expect(c).toBeTruthy();
      expect((c!.body as { case_ids: string[] }).case_ids.length).toBe(205);
    });
  });

  it("选择可见数据：只勾当前页 10 条，不发 size=200 的翻页请求", async () => {
    mockManyCases(205);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 205 条"));
    const before = size200Calls();

    // measure-row 会复刻一份选择列 title，取表头那一份（第一份），同 api.test.tsx:407。
    fireEvent.click(screen.getAllByTestId("fc-sel-scope")[0]);
    await waitFor(() => expect(screen.getByTestId("fc-sel-menu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("fc-sel-menu")).getByText("选择可见数据（共 10 条）"));
    await waitFor(() => expect(rowBoxes().length > 0 && rowBoxes().every((b) => b.checked)).toBe(true));
    expect((await openFcBatchMenu()).textContent).toContain("批量处理（选中 10 项）");
    expect(size200Calls()).toBe(before);
  });
});

describe("D232 批量编辑", () => {
  it("勾选两条改优先级+未分类：body 带 module_set 与 module_id=null，成功后话术与刷新", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const listUrls = (): string[] => calls.filter((c) =>
      c.method === "GET" && /\/functional-cases\?/.test(c.url)).map((c) => c.url);
    const before = listUrls().length;

    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-edit"));
    await waitFor(() => expect(screen.getByText("批量编辑 2 条用例")).toBeTruthy());
    await pick("fc-batch-priority", "P1");
    await pick("fc-batch-module", "未分类");
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));

    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-update$/.test(x.url));
      expect(c).toBeTruthy();
      // 精确相等：未选的字段不能混进 body（后端 module_id 缺省 vs null 靠 module_set 区分）
      expect(c!.body).toEqual({
        project_id: "p1", case_ids: ["c1", "c2"],
        priority: "P1", module_set: true, module_id: null,
      });
    });
    expect(await screen.findByText("已更新 2 条")).toBeTruthy();
    await waitFor(() => expect(listUrls().length).toBeGreaterThan(before));
  });

  it("只改优先级：body 不含 module_set / module_id", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-edit"));
    await waitFor(() => expect(screen.getByText("批量编辑 2 条用例")).toBeTruthy());
    await pick("fc-batch-priority", "P0");
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-update$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", case_ids: ["c1", "c2"], priority: "P0" });
    });
  });

  it("三个字段都不选：前端拦住，不发请求（后端会 422 empty_update）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-edit"));
    await waitFor(() => expect(screen.getByText("批量编辑 2 条用例")).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    // D551 起文案是四个字段（多了标签）：断言必须跟着改，否则这条红在文案上而不是红在「有没有发请求」上。
    // 后半句才是这条的正主——前端拦住 = 一次请求都不许发。
    expect(await screen.findByText("至少选择优先级、模块、需求单号或标签")).toBeTruthy();
    expect(calls.some((x) => x.url.includes("/batch-update"))).toBe(false);
  });

  // ── D330：批量编辑的第三个字段（需求单号）────────────────────────────────
  it("只填需求单号：body 带 demand_id + demand_id_set，不含 priority/module", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-edit"));
    await waitFor(() => expect(screen.getByText("批量编辑 2 条用例")).toBeTruthy());
    fireEvent.change(screen.getByTestId("fc-batch-demand"), { target: { value: "  REQ-9  " } });
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-update$/.test(x.url));
      expect(c).toBeTruthy();
      // 精确相等：trim 必须在这里发生（后端对纯空白是 422，带空格进库是脏数据），
      // 且没选的两个字段不许混进 body——后端靠哨兵区分「不改」，多传字段就是改错了东西。
      expect(c!.body).toEqual({
        project_id: "p1", case_ids: ["c1", "c2"],
        demand_id: "REQ-9", demand_id_set: true,
      });
    });
  });

  it("勾「清空」：body 是 demand_id=null + set=true，且输入框禁用", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-edit"));
    await waitFor(() => expect(screen.getByText("批量编辑 2 条用例")).toBeTruthy());
    const clear = screen.getByTestId("fc-batch-demand-clear");
    fireEvent.click(clear);
    // 清空与填值是互斥的两个动作：勾了清空就把输入框禁用，否则用户会以为两者可叠加
    // （叠加时 submitBatch 里 clear 赢，用户打的字静默丢失——禁用比「静默优先」诚实）。
    expect((screen.getByTestId("fc-batch-demand") as HTMLInputElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-update$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({
        project_id: "p1", case_ids: ["c1", "c2"],
        demand_id: null, demand_id_set: true,
      });
    });
  });

  it("需求单号只打空格：不发请求（前端不制造后端的 422）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-edit"));
    await waitFor(() => expect(screen.getByText("批量编辑 2 条用例")).toBeTruthy());
    fireEvent.change(screen.getByTestId("fc-batch-demand"), { target: { value: "   " } });
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    expect(await screen.findByText("至少选择优先级、模块、需求单号或标签")).toBeTruthy();
    expect(calls.some((x) => x.url.includes("/batch-update"))).toBe(false);
  });

  it("READONLY 无勾选列；回收站有勾选（批量恢复）但没有批量编辑按钮", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(rowBoxes().length).toBe(0);
    expect(screen.queryByTestId("fc-batch-edit")).toBeNull();

    // 换回写位：回收站视图现在可勾选（D253 批量恢复），但批量编辑/复制仍只属于正常视图
    cleanup();
    useAuth.setState({ project: PROJECT });
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    clickRecycled();
    await waitFor(() => expect(calls.some((c) => c.method === "GET" && /recycled=true/.test(c.url))).toBe(true));
    await waitFor(() =>
  expect((recycledToggle().getAttribute("aria-label") ?? recycledToggle().textContent ?? ""))
    .toContain("退出回收站"));
    expect(rowBoxes().length).toBe(2);
    expect(screen.queryByTestId("fc-batch-edit")).toBeNull();
    expect(screen.queryByTestId("fc-copy")).toBeNull();
  });
});

// ── D551：批量编辑补标签（替换 / 追加 / 删除）────────────────────────────────
// 标签是批量编辑的第四个字段。钉的是 body 形状：replace 给 tags_replace（空数组=清空），
// add/remove 给 tags_add / tags_remove；三模式都带 tags_set 哨兵，未选的字段不混进 body。
describe("D551 批量编辑补标签", () => {
  it("替换模式：body 带 tags_replace + tags_set，不含 priority/module/demand", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-edit"));
    await waitFor(() => expect(screen.getByText("批量编辑 2 条用例")).toBeTruthy());
    await pick("fc-batch-tag-mode", "替换为");
    await pickTag("fc-batch-tags", "冒烟");
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-update$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({
        project_id: "p1", case_ids: ["c1", "c2"],
        tags_set: true, tags_replace: ["冒烟"],
      });
    });
    expect(await screen.findByText("已更新 2 条")).toBeTruthy();
  });

  it("替换为空：tags_replace=[] + tags_set=true（清空语义）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-edit"));
    await waitFor(() => expect(screen.getByText("批量编辑 2 条用例")).toBeTruthy());
    await pick("fc-batch-tag-mode", "替换为");
    // 不输入任何标签 = 替换为空 = 清空
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-update$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({
        project_id: "p1", case_ids: ["c1", "c2"],
        tags_set: true, tags_replace: [],
      });
    });
  });

  it("追加模式：body 带 tags_add + tags_set", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-edit"));
    await waitFor(() => expect(screen.getByText("批量编辑 2 条用例")).toBeTruthy());
    await pick("fc-batch-tag-mode", "追加");
    await pickTag("fc-batch-tags", "回归");
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-update$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({
        project_id: "p1", case_ids: ["c1", "c2"],
        tags_set: true, tags_add: ["回归"],
      });
    });
  });

  it("删除模式：body 带 tags_remove + tags_set", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-edit"));
    await waitFor(() => expect(screen.getByText("批量编辑 2 条用例")).toBeTruthy());
    await pick("fc-batch-tag-mode", "删除");
    await pickTag("fc-batch-tags", "性能");
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-update$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({
        project_id: "p1", case_ids: ["c1", "c2"],
        tags_set: true, tags_remove: ["性能"],
      });
    });
  });

  it("标签模式选「不修改」且不选其他：前端拦住，不发请求", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-edit"));
    await waitFor(() => expect(screen.getByText("批量编辑 2 条用例")).toBeTruthy());
    // 默认就是「不修改标签」，什么都不选直接保存
    fireEvent.click(screen.getByRole("button", { name: /保\s*存/ }));
    expect(await screen.findByText("至少选择优先级、模块、需求单号或标签")).toBeTruthy();
    expect(calls.some((x) => x.url.includes("/batch-update"))).toBe(false);
  });
});

// ── D552：功能用例批量移动到模块 ────────────────────────────────────────────
// 独立把手（与批量编辑里的「模块」下拉不同：模块树层级可见、语义是移动）。
// 端点 functional_case_batch_move（D676）：全有或全无，不传 module_id = 移到未分类。
describe("D552 批量移动到模块", () => {
  it("勾选两条移到指定模块：body 带 module_id，成功后话术与刷新", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const listUrls = (): string[] => calls.filter((c) =>
      c.method === "GET" && /\/functional-cases\?/.test(c.url)).map((c) => c.url);
    const before = listUrls().length;

    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-move"));
    await waitFor(() => expect(screen.getByText("移动 2 条用例到哪个模块？")).toBeTruthy());
    await pick("fc-move-target", "登录模块");
    fireEvent.click(screen.getByTestId("fc-move-ok"));

    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-move$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", case_ids: ["c1", "c2"], module_id: "m1" });
    });
    expect(await screen.findByText("已移动 2 条用例")).toBeTruthy();
    await waitFor(() => expect(listUrls().length).toBeGreaterThan(before));
  });

  it("移到未分类：body 不带 module_id（后端缺省 = null = 未分类）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-move"));
    await waitFor(() => expect(screen.getByText("移动 2 条用例到哪个模块？")).toBeTruthy());
    // 默认就是「未分类」，直接点移动
    fireEvent.click(screen.getByTestId("fc-move-ok"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-move$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", case_ids: ["c1", "c2"] });
    });
  });
});

// ── D554：批量加入公共库 ────────────────────────────────────────────────────
describe("D554 批量加入公共库", () => {
  it("勾选两条批量加入：开选库框 → 选库 → POST items/batch 带两条 case_ids", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());

    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-batch-add-lib"));
    // 选库框打开并取回候选（size=200 口径）。
    await waitFor(() => expect(screen.getByTestId("plp-modal")).toBeTruthy());
    await waitFor(() => expect(calls.some((c) => c.url.includes("/public-libraries?"))).toBe(true));
    await waitFor(() => expect(screen.getByTestId("plp-lib-l1")).toBeTruthy());
    // 选「回归公共库」（l1，can_write），确认加入。
    fireEvent.click(screen.getByTestId("plp-lib-l1").querySelector("input") as HTMLElement);
    await waitFor(() => expect((screen.getByTestId("plp-ok") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("plp-ok"));

    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST"
        && /\/public-libraries\/l1\/items\/batch$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", library_id: "l1", case_ids: ["c1", "c2"] });
    });
  });
});

// ── D233：功能用例批量复制 ──────────────────────────────────────────────────
describe("D233 批量复制", () => {
  it("勾选两条复制到未分类：body 带 module_set 与 module_id=null，成功后话术与刷新", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const listUrls = (): string[] => calls.filter((c) =>
      c.method === "GET" && /\/functional-cases\?/.test(c.url)).map((c) => c.url);
    const before = listUrls().length;

    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-copy"));
    await waitFor(() => expect(screen.getByText("批量复制 2 条用例")).toBeTruthy());
    await pick("fc-copy-module", "未分类");
    const modal = screen.getByText("批量复制 2 条用例").closest(".ant-modal") as HTMLElement;
    fireEvent.click(within(modal).getByRole("button", { name: /复\s*制/ }));

    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-copy$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({
        project_id: "p1", case_ids: ["c1", "c2"],
        name_suffix: "（副本）", module_set: true, module_id: null,
      });
    });
    expect(await screen.findByText("已复制 2 条")).toBeTruthy();
    await waitFor(() => expect(listUrls().length).toBeGreaterThan(before));
  });

  it("默认保持原模块 + 后缀留空：body 不含 module_set，name_suffix 为空串", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await selectFirstTwoRows();
    fireEvent.click(screen.getByTestId("fc-copy"));
    await waitFor(() => expect(screen.getByText("批量复制 2 条用例")).toBeTruthy());
    fireEvent.change(screen.getByTestId("fc-copy-suffix"), { target: { value: "" } });
    const modal = screen.getByText("批量复制 2 条用例").closest(".ant-modal") as HTMLElement;
    fireEvent.click(within(modal).getByRole("button", { name: /复\s*制/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-copy$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", case_ids: ["c1", "c2"], name_suffix: "" });
    });
  });

  it("READONLY 与回收站视图：没有批量复制按钮", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.queryByTestId("fc-copy")).toBeNull();
    expect(rowBoxes().length).toBe(0);

    cleanup();
    useAuth.setState({ project: PROJECT });
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    clickRecycled();
    await waitFor(() => expect(calls.some((c) => c.method === "GET" && /recycled=true/.test(c.url))).toBe(true));
    expect(screen.queryByTestId("fc-copy")).toBeNull();
  });
});

// ── D550：功能用例行内「复制」──────────────────────────────────────────────
describe("D550 行内复制", () => {
  it("行内文字操作有「复制」：点它弹出单条复制框，提交 body 只带这一条 id", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.click(screen.getAllByTestId("fc-row-copy")[0]);
    await waitFor(() => expect(screen.getByText("复制「登录成功」")).toBeTruthy());
    const modal = screen.getByText("复制「登录成功」").closest(".ant-modal") as HTMLElement;
    fireEvent.click(within(modal).getByRole("button", { name: /复\s*制/ }));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-copy$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", case_ids: ["c1"], name_suffix: "（副本）" });
    });
    expect(await screen.findByText("已复制 1 条")).toBeTruthy();
  });

  it("READONLY：行内与 ⋮ 菜单都没有「复制」", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.queryByTestId("fc-row-copy")).toBeNull();
    // READONLY 下没有编辑项，不能用 openRowMenu（它等 fc-edit）；直接点 ⋯ 再查菜单。
    fireEvent.click(screen.getAllByTestId("fc-row-actions-more")[0]);
    await waitFor(() => expect(screen.getByTestId("fc-row-refs")).toBeTruthy());
    expect(screen.queryByTestId("fc-row-copy")).toBeNull();
  });
});

// ── D234：功能用例关注 ──────────────────────────────────────────────────────
describe("D234 关注", () => {
  it("点星标关注只改本行（不整页重取），body 是 project_id+case_id", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const listUrls = (): string[] => calls.filter((c) =>
      c.method === "GET" && /\/functional-cases\?/.test(c.url)).map((c) => c.url);
    const before = listUrls().length;
    const star = (): HTMLElement => screen.getByTestId("fc-follow-c1");
    expect(star().getAttribute("data-followed")).toBe("0");

    fireEvent.click(star());
    await waitFor(() => expect(star().getAttribute("data-followed")).toBe("1"));
    const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/c1\/follow$/.test(x.url));
    expect(c).toBeTruthy();
    expect(c!.body).toEqual({ project_id: "p1", case_id: "c1" });
    expect(listUrls().length).toBe(before); // 只改本行：不触发整页请求
  });

  it("「我关注的」是后端视图轴：开关前后列表 URL 的 followed_by_me 参数如实", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const listUrls = (): string[] => calls.filter((c) =>
      c.method === "GET" && /\/functional-cases\?/.test(c.url)).map((c) => c.url);
    expect(qsOf(listUrls()[0]).has("followed_by_me")).toBe(false);

    fireEvent.click(await screen.findByTestId("lt-search"));
    fireEvent.click(await screen.findByTestId("fc-followed-only"));
    await waitFor(() => expect(listUrls().length).toBeGreaterThan(1));
    expect(qsOf(listUrls()[listUrls().length - 1]).get("followed_by_me")).toBe("true");

    fireEvent.click(screen.getByTestId("fc-followed-only"));
    await waitFor(() => expect(qsOf(listUrls()[listUrls().length - 1]).has("followed_by_me")).toBe(false));
  });

  it("READONLY：没有星标（写位），但「我关注的」读视图仍在", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.queryByTestId("fc-follow-c1")).toBeNull();
    fireEvent.click(await screen.findByTestId("lt-search"));
    expect(await screen.findByTestId("fc-followed-only")).toBeTruthy();
  });
});

// ── D235：导出与列表同一把尺 + 导出所选 ─────────────────────────────────────
describe("D235 导出范围", () => {
  const exportUrls = (): string[] => calls.filter((c) =>
    c.method === "GET" && c.url.includes("/functional-cases/export")).map((c) => c.url);

  it("高级搜索生效后「导出」带上同一份条件，不带 ids", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const cond = await within(panel).findByTestId("lt-cond-row");
    fireEvent.change(within(cond).getByTestId("lt-val-text"), { target: { value: "登录" } });
    fireEvent.click(within(panel).getByTestId("lt-apply"));
    await waitFor(() => expect(calls.filter((c) =>
      c.method === "GET" && /\/functional-cases\?/.test(c.url)).length).toBeGreaterThan(1));

    await openMore();
    fireEvent.click(screen.getByTestId("fc-export"));
    await waitFor(() => expect(exportUrls().length).toBe(1));
    const q = qsOf(exportUrls()[0]);
    expect(JSON.parse(q.get("filter")!)).toEqual({
      search_mode: "AND",
      conditions: [{ field: "name", operator: "CONTAINS", value: "登录" }],
    });
    expect(q.has("ids")).toBe(false);
  });

  it("勾选后批量条出现「导出所选」，URL 带 ids=c1,c2 且不带高级条件", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.queryByTestId("fc-export-selected")).toBeNull();

    await selectFirstTwoRows();
    expect(screen.getByTestId("fc-export-selected")).toBeTruthy();
    fireEvent.click(screen.getByTestId("fc-export-selected"));
    await waitFor(() => expect(exportUrls().length).toBe(1));
    const q = qsOf(exportUrls()[0]);
    expect(q.get("ids")).toBe("c1,c2");
    expect(q.has("filter")).toBe(false);
  });

  it("「我关注的」开着导出时，URL 带 followed_by_me=true（所见即所得）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.click(await screen.findByTestId("lt-search"));
    fireEvent.click(await screen.findByTestId("fc-followed-only"));
    await waitFor(() => expect(calls.some((c) =>
      c.method === "GET" && /\/functional-cases\?/.test(c.url)
      && qsOf(c.url).get("followed_by_me") === "true")).toBe(true));
    await openMore();
    fireEvent.click(screen.getByTestId("fc-export"));
    await waitFor(() => expect(exportUrls().length).toBe(1));
    expect(qsOf(exportUrls()[0]).get("followed_by_me")).toBe("true");
  });
});

// ── D339：`.xmind` 模板 / 导出 / 导入 ────────────────────────────────────────
describe("D339 脑图文件往返", () => {
  const xmindGetUrls = (kind: string): string[] => calls.filter((c) =>
    c.method === "GET" && c.url.includes("/functional-cases/xmind-" + kind)).map((c) => c.url);
  const xmindPost = () => calls.find((c) =>
    c.method === "POST" && c.url.includes("/functional-cases/xmind-import"));

  /** 选左树的「登录模块」：脑图导出的范围轴跟着它走（与 Excel 导出同一把尺）。 */
  async function pickModule(): Promise<void> {
    const title = await waitFor(() => {
      const t = Array.from(document.querySelectorAll(".ant-tree-title"))
        .find((e) => (e.textContent ?? "").includes("登录模块"));
      expect(t).toBeTruthy();
      return t as Element;
    });
    fireEvent.click(title.closest(".ant-tree-node-content-wrapper") as HTMLElement);
  }

  it("「导出脑图」跟随左树选中的模块：URL 带 module_id", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await pickModule();
    await openMore();
    fireEvent.click(screen.getByTestId("fc-xmind-export"));
    await waitFor(() => expect(xmindGetUrls("export").length).toBe(1));
    expect(qsOf(xmindGetUrls("export")[0]).get("module_id")).toBe("m1");
  });

  it("没选模块时「导出脑图」不带 module_id（整项目）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openMore();
    fireEvent.click(screen.getByTestId("fc-xmind-export"));
    await waitFor(() => expect(xmindGetUrls("export").length).toBe(1));
    expect(qsOf(xmindGetUrls("export")[0]).has("module_id")).toBe(false);
  });

  it("「脑图模板」下载 /xmind-template", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openMore();
    fireEvent.click(screen.getByTestId("fc-xmind-template"));
    await waitFor(() => expect(xmindGetUrls("template").length).toBe(1));
    expect(qsOf(xmindGetUrls("template")[0]).get("project_id")).toBe("p1");
  });

  it("导入成功：FormData 带 project_id 与文件，话术报「新建/更新」两个数", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const before = calls.filter((c) => c.method === "GET" && /\/functional-cases\?/.test(c.url)).length;
    await openMore();
    fireEvent.click(screen.getByTestId("fc-xmind-import"));
    fireEvent.change(screen.getByTestId("fc-xmind-input"), {
      target: { files: [new File(["zip"], "用例.xmind", { type: "application/x-xmind" })] },
    });
    await waitFor(() => expect(xmindPost()).toBeTruthy());
    const form = xmindPost()!.form!;
    expect(form.get("project_id")).toBe("p1");
    expect((form.get("file") as File).name).toBe("用例.xmind");
    // 三个数里必须同时出现「新建」与「更新」：脑图导入的语义就是两件事，只报一个数
    // 会让人以为带 id: 的行也被当新用例插了一遍。
    await waitFor(() => expect(screen.getByText("导入成功：新建 2 条、更新 1 条")).toBeTruthy());
    await waitFor(() => expect(
      calls.filter((c) => c.method === "GET" && /\/functional-cases\?/.test(c.url)).length)
      .toBeGreaterThan(before));
  });

  it("导入失败：弹层按脑图路径列出每一处，且没有 toast 成功", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openMore();
    fireEvent.click(screen.getByTestId("fc-xmind-import"));
    fireEvent.change(screen.getByTestId("fc-xmind-input"), {
      target: { files: [new File(["zip"], "bad.xmind", { type: "application/x-xmind" })] },
    });
    const box = await screen.findByTestId("fc-xmind-errors");
    expect(box.textContent).toContain("脑图有 2 处问题，一处都没落库");
    // 定位轴是「模块/用例名」而不是 Excel 的行号——用 path 拼出来才认得是哪根节点。
    expect(within(box).getByText(/登录模块\/登录成功/).textContent)
      .toContain("编号 7 在本项目不存在");
    expect(within(box).getByText(/未分组用例：用例名为空/)).toBeTruthy();
    expect(screen.queryByText(/导入成功/)).toBeNull();
  });


  it("文件选择器只收 .xmind，Excel 那条仍是 .xlsx（两条路不串）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.getByTestId("fc-xmind-input").getAttribute("accept")).toBe(".xmind");
    expect(screen.getByTestId("fc-import-input").getAttribute("accept")).toBe(".xlsx");
  });

  it("只读角色不画「导入脑图」，但「导出脑图」仍在", async () => {
    useAuth.setState({
      user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
      project: READONLY, ready: true,
    });
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.queryByTestId("fc-xmind-import")).toBeNull();
    await openMore();
    expect(screen.getByTestId("fc-xmind-export")).toBeTruthy();
  });
});

// ── D236：功能用例统计 ──────────────────────────────────────────────────────
describe("D236 统计", () => {
  const statCalls = (): { url: string; method: string; body: unknown }[] => calls.filter((c) =>
    c.method === "POST" && /\/functional-cases\/stats$/.test(c.url));

  it("点「统计」按优先级取数：body 带当前视图，弹层里四档全在", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openMore();
    fireEvent.click(screen.getByTestId("fc-stats"));
    await waitFor(() => expect(statCalls().length).toBe(1));
    expect(statCalls()[0].body).toEqual({
      project_id: "p1", group_by: "priority", recycled: false,
    });
    await waitFor(() => expect(screen.queryByTestId("fc-stats-total")).toBeTruthy());
    await waitFor(() => expect(
      screen.getByTestId("fc-stats-total").textContent).toContain("共 2 条"));
    const rows = (await screen.findAllByTestId("fc-stats-row")).map((r) => r.textContent ?? "");
    expect(rows).toHaveLength(4); // 没有用例的 P1/P3 也列出（横轴不变形）
    expect(rows[0]).toContain("P0");
    expect(rows[1]).toContain("0");
  });

  it("切换分组轴会带新 group_by 重取，模块轴含「未分类」", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openMore();
    fireEvent.click(screen.getByTestId("fc-stats"));
    await waitFor(() => expect(statCalls().length).toBe(1));

    await pick("fc-stats-groupby", "模块");
    await waitFor(() => expect(statCalls().length).toBe(2));
    expect(statCalls()[1].body).toMatchObject({ project_id: "p1", group_by: "module" });
    await waitFor(() => {
      const text = screen.getAllByTestId("fc-stats-row").map((r) => r.textContent ?? "").join("|");
      expect(text).toContain("登录模块");
      expect(text).toContain("未分类");
    });
  });

  it("回收站视图里统计范围跟随视图（recycled=true）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    clickRecycled();
    await waitFor(() =>
  expect((recycledToggle().getAttribute("aria-label") ?? recycledToggle().textContent ?? ""))
    .toContain("退出回收站"));
    await openMore();
    fireEvent.click(screen.getByTestId("fc-stats"));
    await waitFor(() => expect(statCalls().length).toBe(1));
    expect(statCalls()[0].body).toMatchObject({ recycled: true });
    expect(screen.getByText(/统计范围：回收站/)).toBeTruthy();
  });

  // D-2：「没取到」与「真的 0」是两件事。这两条腿互斥——把前端分支删掉任何一边，
  // 必红一条：null 时画 0 → ①红；真零时画 — → ②红。
  it("D-2：统计请求挂了 → 总数行画 —（不是 0），错误空态带「重试」，点重试取回后恢复真数", async () => {
    statsMode = "fail";
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openMore();
    fireEvent.click(screen.getByTestId("fc-stats"));
    await waitFor(() => expect(statCalls().length).toBe(1));
    // 错误空态 + 重试到手（statsBusy 落回 false 才画）
    await waitFor(() => expect(screen.queryByTestId("fc-stats-retry")).toBeTruthy());
    expect(screen.getByTestId("fc-stats-total").textContent).toBe("共 — 条 · 回收站 — 条");
    // 「共 0 条」一个字都不许出现——那是在把「没取到」谎报成「真的没有」。
    expect(screen.getByTestId("fc-stats-total").textContent).not.toContain("0");
    // 分组体也不画（画了就是拿上一份或空数组冒充这次的结果）。
    expect(screen.queryByTestId("fc-stats-body")).toBeNull();
    // 重试真的重发请求并恢复：桩修好后走正常腿。
    statsMode = "ok";
    fireEvent.click(screen.getByTestId("fc-stats-retry"));
    await waitFor(() => expect(statCalls().length).toBe(2));
    await waitFor(() => expect(
      screen.getByTestId("fc-stats-total").textContent).toContain("共 2 条"));
    expect(screen.queryByTestId("fc-stats-retry")).toBeNull();
  });

  it("D-2：统计真为 0 → 照旧画「共 0 条」，不画错误空态也不画重试", async () => {
    statsMode = "zero";
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openMore();
    fireEvent.click(screen.getByTestId("fc-stats"));
    await waitFor(() => expect(statCalls().length).toBe(1));
    await waitFor(() => expect(
      screen.getByTestId("fc-stats-total").textContent).toContain("共 0 条"));
    expect(screen.getByTestId("fc-stats-total").textContent).not.toContain("—");
    expect(screen.queryByTestId("fc-stats-retry")).toBeNull();
    // 真零的分组区仍是「这个视图下还没有用例」的说法，而不是错误话术。
    expect(screen.getByTestId("fc-stats-body")).toBeTruthy();
    expect(screen.getByText("这个视图下还没有用例")).toBeTruthy();
  });
});

// D253：回收站批量恢复——后端 /functional-cases/batch-restore 早就在，
// 缺的是「回收站里也能勾行 + 一根按钮线」。钉住 body 与「跳过数如实报」。
describe("D253 回收站批量恢复", () => {
  const restoreCalls = () => calls.filter(
    (c) => c.method === "POST" && /functional-cases\/batch-restore/.test(c.url));

  it("回收站勾 2 条 → 确认 → POST 带 ids，成功后清选择并重拉", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    clickRecycled();
    await waitFor(() =>
  expect((recycledToggle().getAttribute("aria-label") ?? recycledToggle().textContent ?? ""))
    .toContain("退出回收站"));
    const recycledGets = () => calls.filter(
      (c) => c.method === "GET" && /recycled=true/.test(c.url)).length;
    const before = recycledGets();

    await waitFor(() => expect(rowBoxes().length).toBe(2));
    fireEvent.click(rowBoxes()[0]);
    fireEvent.click(rowBoxes()[1]);
    await openFcBatchMenu();
    fireEvent.click(screen.getByTestId("fc-batch-restore"));
    await screen.findAllByText(/恢复所选 2 条用例/);
    // 静态 confirm 的按钮取「最后一组 confirm 的主按钮」——同套件里若残留别的弹窗，
    // 按 role=dialog 摸到的可能是它，按文案找按钮又会撞 antd 的两字插空格。
    const okBtns = Array.from(document.querySelectorAll(
      ".ant-modal-confirm-btns .ant-btn-primary")) as HTMLElement[];
    fireEvent.click(okBtns[okBtns.length - 1]);

    await waitFor(() => expect(restoreCalls().length).toBe(1));
    expect(restoreCalls()[0].body).toMatchObject({ project_id: "p1", case_ids: ["c1", "c2"] });
    // 成功后选择清空（按钮随选择出现/消失），列表与模块树都重拉
    await waitFor(() => expect(screen.queryByTestId("fc-batch-restore")).toBeNull());
    await waitFor(() => expect(recycledGets()).toBeGreaterThan(before));
  });
});

// D281：责任人——列表画姓名（空画「—」）、新建可选人、统计有 owner 轴。
describe("D281 责任人", () => {
  it("列表责任人列：有值画姓名，未指派画「—」", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.getByTestId("fc-owner-c1").textContent).toBe("李四");
    expect(screen.getByTestId("fc-owner-c2").textContent).toBe("—");
  });

  it("新建弹窗选责任人 → POST body 带 owner_id", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.click(screen.getByTestId("fc-new"));
    await waitFor(() => expect(screen.getByTestId("fc-field-owner")).toBeTruthy());
    await pick("fc-field-owner", "李四");
    fireEvent.change(screen.getByTestId("fc-field-name"), { target: { value: "指派用例" } });
    fireEvent.click(screen.getByTestId("fc-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/functional-cases"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ project_id: "p1", name: "指派用例", owner_id: "u2" });
    });
  });

  it("统计切到「责任人」轴：body 带 group_by=owner，未指派归「—」", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openMore();
    fireEvent.click(screen.getByTestId("fc-stats"));
    await waitFor(() => expect(
      calls.filter((c) => c.method === "POST" && /\/functional-cases\/stats$/.test(c.url)).length).toBe(1));
    await pick("fc-stats-groupby", "责任人");
    await waitFor(() => {
      const stats = calls.filter((c) => c.method === "POST" && /\/functional-cases\/stats$/.test(c.url));
      expect(stats[stats.length - 1].body).toMatchObject({ project_id: "p1", group_by: "owner" });
    });
    await waitFor(() => {
      const text = screen.getAllByTestId("fc-stats-row").map((r) => r.textContent ?? "").join("|");
      expect(text).toContain("李四");
      expect(text).toContain("—");
    });
  });
});

// D254：批量彻底删除——单条要逐字输用例名，批量改成输固定短语「彻底删除」。
// 钉：① 弹窗点名要删的用例；② 没输对短语时确认钮禁用；③ body 带 ids 且不可逆说明在。
describe("D254 回收站批量彻底删除", () => {
  const purgeCalls = () => calls.filter(
    (c) => c.method === "POST" && /functional-cases\/batch-purge/.test(c.url));

  it("勾 2 条 → 短语确认前禁用 → 输入「彻底删除」后提交", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    clickRecycled();
    await waitFor(() =>
  expect((recycledToggle().getAttribute("aria-label") ?? recycledToggle().textContent ?? ""))
    .toContain("退出回收站"));
    await waitFor(() => expect(rowBoxes().length).toBe(2));
    fireEvent.click(rowBoxes()[0]);
    fireEvent.click(rowBoxes()[1]);
    await openFcBatchMenu();
    fireEvent.click(screen.getByTestId("fc-batch-purge"));

    const summary = await screen.findByTestId("fc-batch-purge-summary");
    expect(summary.textContent).toContain("登录成功");
    expect(summary.textContent).toContain("无法恢复");

    const okBtns = () => Array.from(document.querySelectorAll(
      ".ant-modal-footer .ant-btn-primary")) as HTMLButtonElement[];
    const ok = okBtns()[okBtns().length - 1];
    expect(ok.disabled).toBe(true);
    fireEvent.change(screen.getByTestId("fc-batch-purge-confirm"),
      { target: { value: "彻底删除" } });
    await waitFor(() => expect(okBtns()[okBtns().length - 1].disabled).toBe(false));
    fireEvent.click(okBtns()[okBtns().length - 1]);

    await waitFor(() => expect(purgeCalls().length).toBe(1));
    expect(purgeCalls()[0].body).toMatchObject({ project_id: "p1", case_ids: ["c1", "c2"] });
    await waitFor(() => expect(screen.queryByTestId("fc-batch-purge")).toBeNull());
  });
});

// D283：标签——列表最多画两枚 + 「+N」，空画「—」；表单可录入；筛选走顶层 tag
// （后端 FIND_IN_SET 精确匹配，不做 LIKE）。
describe("D283 标签", () => {
  /** rc-select 的 tags 输入：先在搜索框里改值，再按 Enter 收成标签。
   *  keyDown 必须带 keyCode/which 13——只给 key: "Enter" 时 rc-select 不收；
   *  按完要补 keyUp——rc-input 的 keyLockRef 会锁住下一次 keyDown。 */
  async function addTag(testid: string, value: string): Promise<void> {
    const input = screen.getByTestId(testid).querySelector("input")!;
    fireEvent.change(input, { target: { value } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    fireEvent.keyUp(input, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(screen.getByTestId(testid).textContent).toContain(value));
  }

  it("列表标签列：有值画前两枚 + 「+N」，无标签画「—」", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const c1 = screen.getByTestId("fc-tags-c1");
    expect(c1.textContent).toContain("回归");
    expect(c1.textContent).toContain("核心");
    expect(c1.textContent).toContain("+1"); // 第三枚「冒烟」收进 +1
    expect(c1.textContent).not.toContain("冒烟");
    expect(screen.getByTestId("fc-tags-c2").textContent).toBe("—");
  });

  it("新建时录入标签 → POST body 带 tags", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.click(screen.getByTestId("fc-new"));
    await waitFor(() => expect(screen.getByTestId("fc-field-tags")).toBeTruthy());
    fireEvent.change(screen.getByTestId("fc-field-name"), { target: { value: "带标签用例" } });
    await addTag("fc-field-tags", "回归");
    await addTag("fc-field-tags", "冒烟");
    fireEvent.click(screen.getByTestId("fc-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/functional-cases"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ project_id: "p1", name: "带标签用例", tags: ["回归", "冒烟"] });
    });
  });

  it("标签筛选：回车后列表请求带 tag（前端不做本地过滤）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const listUrls = (): string[] => calls.filter((c) =>
      c.method === "GET" && /\/functional-cases\?/.test(c.url)).map((c) => c.url);
    expect(qsOf(listUrls()[0]).has("tag")).toBe(false);

    fireEvent.click(await screen.findByTestId("lt-search"));
    const input = await screen.findByTestId("fc-filter-tag");
    expect(input.tagName).toBe("INPUT");
    fireEvent.change(input, { target: { value: "  回归  " } });
    // rc-input 的 Enter 有 keyLockRef：keyDown 后要 keyUp 才放行下一次
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    fireEvent.keyUp(input, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(listUrls().length).toBeGreaterThan(1));
    // trim 后上线；纯空白清空时参数整个不上线（不是 tag=）
    expect(qsOf(listUrls()[listUrls().length - 1]).get("tag")).toBe("回归");
  });
});

// D289：MS v2 功能用例表单——两栏满高（左内容 / 右属性），补前置条件、步骤、备注、用例状态。
describe("D289 用例表单", () => {
  it("新建页两栏：内容在左、属性在右；步骤行可增删并随 POST 提交", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.click(screen.getByTestId("fc-new"));
    await waitFor(() => expect(screen.getByTestId("fc-form-side")).toBeTruthy());
    expect(document.querySelector(".tp-record-editor--side-right")).toBeTruthy();
    expect(screen.getByTestId("fc-field-status")).toBeTruthy();

    fireEvent.click(screen.getByTestId("fc-step-add"));
    await waitFor(() => expect(screen.getByTestId("fc-step-desc-0")).toBeTruthy());
    fireEvent.change(screen.getByTestId("fc-step-desc-0"), { target: { value: "打开登录页" } });
    fireEvent.change(screen.getByTestId("fc-step-expected-0"), { target: { value: "看到表单" } });
    fireEvent.change(screen.getByTestId("fc-field-precondition"), { target: { value: "已注册账号" } });
    fireEvent.change(screen.getByTestId("fc-field-remark"), { target: { value: "冒烟必跑" } });
    fireEvent.change(screen.getByTestId("fc-field-name"), { target: { value: "带步骤用例" } });
    fireEvent.click(screen.getByTestId("fc-save"));

    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/functional-cases"));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({
        project_id: "p1", name: "带步骤用例",
        precondition: "已注册账号", remark: "冒烟必跑",
        steps: [{ desc: "打开登录页", expected: "看到表单" }],
        case_status: "prepare",
      });
    });
  });

  it("编辑：四项回显；清空前置条件与步骤后 PATCH 带 null/[] 与 *_set", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openRowMenu(0);
    fireEvent.click(screen.getAllByTestId("fc-edit")[0]);
    await waitFor(() => expect(screen.getByTestId("fc-form-side")).toBeTruthy());
    expect((screen.getByTestId("fc-field-precondition") as HTMLTextAreaElement).value).toBe("已登录");
    expect((screen.getByTestId("fc-field-remark") as HTMLTextAreaElement).value).toBe("冒烟必跑");
    expect((screen.getByTestId("fc-step-desc-0") as HTMLTextAreaElement).value).toBe("点登录");

    fireEvent.change(screen.getByTestId("fc-field-precondition"), { target: { value: "" } });
    // D1065：首行且唯一行时删除禁用（同 MS）。先加一行、再删掉原来那一行，
    // 剩下的空行两列都空 → 不进请求体（steps 仍是 []）。
    expect((screen.getByTestId("fc-step-del-0") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByTestId("fc-step-add"));
    fireEvent.click(screen.getByTestId("fc-step-del-0"));
    await waitFor(() => expect((screen.getByTestId("fc-step-desc-0") as HTMLTextAreaElement).value).toBe(""));
    fireEvent.click(screen.getByTestId("fc-save"));

    await waitFor(() => {
      const c = calls.find((x) => x.method === "PATCH" && /\/functional-cases\/c1$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({
        project_id: "p1",
        precondition: null, precondition_set: true,
        steps: [], steps_set: true,
        remark: "冒烟必跑", remark_set: true,
        case_status: "underway",
      });
    });
  });
});

// D291：MS v2 列表的「用例状态」列 + 统计 case_status 轴。
describe("D291 用例状态列与统计轴", () => {
  it("列表画中文状态（c1 进行中 / c2 准备中），列设置里能勾掉", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.getByTestId("fc-case-status-c1").textContent).toBe("进行中");
    expect(screen.getByTestId("fc-case-status-c2").textContent).toBe("准备中");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    fireEvent.click(boxes[labels.indexOf("用例状态")]);
    await waitFor(() => expect(document.querySelector(".ant-table-thead")?.textContent)
      .not.toContain("用例状态"));
  });

  it("统计切到「用例状态」轴：body 带 group_by=case_status，三档全在", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openMore();
    fireEvent.click(screen.getByTestId("fc-stats"));
    await waitFor(() => expect(screen.queryByTestId("fc-stats-total")).toBeTruthy());
    await pick("fc-stats-groupby", "用例状态");
    await waitFor(() => {
      const stats = calls.filter((c) => c.method === "POST" && /\/functional-cases\/stats$/.test(c.url));
      expect(stats[stats.length - 1].body).toMatchObject({ project_id: "p1", group_by: "case_status" });
    });
    await waitFor(() => {
      const text = screen.getAllByTestId("fc-stats-row").map((r) => r.textContent ?? "").join("|");
      expect(text).toContain("准备中");
      expect(text).toContain("进行中");
      expect(text).toContain("已完成");
    });
  });
});

// D296：全局版本切换器与页面（顶栏/控件）是同一份真相——store 一变，列表请求立刻带上
// version_id。这条钉的是「两个控件各记一份」那个最容易被写出来的错误。
describe("D296 全局版本上下文", () => {
  it("全局版本变化 → 列表请求带 version_id；清空 → 参数下线", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(calls.some((c) => c.url.includes("version_id="))).toBe(false);

    act(() => useGlobalVersion.getState().setVersion("v9"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("version_id=v9"))).toBe(true));

    // 清空 = 回到「全部版本」，不是留一个空串参数
    calls.length = 0;
    act(() => useGlobalVersion.getState().setVersion(null));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/functional-cases?"))).toBe(true));
    expect(calls.some((c) => c.url.includes("version_id="))).toBe(false);
  });
});

// D417 页面级空态三态（计划第 5 条 + 追加裁定 A/B/C/D/E）。
// 为什么共享组件那套（api/CaseList.test.tsx）不够：它验的是 EmptyState 拿到什么 prop，
// 而本卡的病灶在**页面怎么决定那个 prop**——`isFiltered` 读哪几把尺子、只看已提交值、
// 回收站不参与、「清除筛选」真清干净。这几条只能从 functionalCases.tsx 的 DOM 腿量。
// 静态门 emptyStateActions.contract.test.ts 结构上抓不到它：那只扫指路短语与缺 primary，
// 「无筛选也说被筛了」两句都不违反。
//
// 全部断言走 emptyBox()（表格自己那格占位）而**不查 body**：「回收站是空的」这句
// ModuleTree.tsx:410 的侧栏也在画，body 级断言会拿侧栏那一处替表格作证——实测 M2
// 变异（把回收站当筛选轴）在 body 级口径下 60 条全绿。同族先例见 api.test.tsx:2067
// 「闸门用『回收站视图』而不是『回收站是空的』」。
describe("D417 空态说清「真没有 / 被筛空 / 没取到」", () => {
  const listUrls = (): string[] => calls.filter((c) =>
    c.method === "GET" && /\/functional-cases\?/.test(c.url)).map((c) => c.url);
  const lastListQ = (): URLSearchParams => qsOf(listUrls()[listUrls().length - 1]);

  /** 表格自己的空态格子。侧栏模块树、抽屉里的空态都在它外面，所以量它 = 只量本页表格。 */
  const emptyBox = (): HTMLElement => {
    const cell = document.querySelector(".ant-table-placeholder");
    if (!cell) throw new Error("表格空态格子还没画出来（分母为空，断言会恒绿）");
    return cell as HTMLElement;
  };

  /** rc-input 的 Enter 有 keyLockRef：keyDown 后必须 keyUp 才放行下一次（同 D283 标签腿）。 */
  async function submitKeyword(value: string): Promise<void> {
    const input = await screen.findByTestId("fc-filter-keyword");
    fireEvent.change(input, { target: { value } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    fireEvent.keyUp(input, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(listUrls().length).toBeGreaterThan(1));
  }

  it("没筛过 ⇒「还没有用例」+ 新建把手，且不提筛选", async () => {
    listMode = "empty";
    renderPage();
    await waitFor(() => expect(within(emptyBox()).getByText("还没有用例")).toBeTruthy());
    expect(within(emptyBox()).getByTestId("fc-new-empty")).toBeTruthy();
    expect(within(emptyBox()).queryByTestId("fc-empty-clear")).toBeNull();
    expect(emptyBox().textContent).not.toContain("当前筛选下");
  });

  it("裁定 A：输入框里的草稿不算筛选轴——没敲回车仍是「还没有用例」", async () => {
    listMode = "empty";
    renderPage();
    await waitFor(() => expect(within(emptyBox()).getByText("还没有用例")).toBeTruthy());
    const input = screen.getByTestId("fc-filter-keyword");
    fireEvent.change(input, { target: { value: "登录" } });
    expect(within(emptyBox()).getByText("还没有用例")).toBeTruthy();
    expect(within(emptyBox()).queryByTestId("fc-empty-clear")).toBeNull();
  });

  it("提交筛选 ⇒ 换成「当前筛选下没有用例」+ 清除筛选，新建把手让位", async () => {
    listMode = "empty";
    renderPage();
    await waitFor(() => expect(within(emptyBox()).getByText("还没有用例")).toBeTruthy());
    await submitKeyword("  登录  ");
    expect(lastListQ().get("keyword")).toBe("登录");
    await waitFor(() => expect(
      within(emptyBox()).getByText("当前筛选下没有用例，换个条件或清掉筛选看看")).toBeTruthy());
    expect(within(emptyBox()).getByTestId("fc-empty-clear")).toBeTruthy();
    expect(within(emptyBox()).queryByTestId("fc-new-empty")).toBeNull();
  });

  it("裁定 D：「清除筛选」把拉过的轴全摘掉，口径句跟着改口", async () => {
    listMode = "empty";
    renderPage();
    await waitFor(() => expect(within(emptyBox()).getByText("还没有用例")).toBeTruthy());
    await submitKeyword("登录");
    await waitFor(() => expect(within(emptyBox()).getByTestId("fc-empty-clear")).toBeTruthy());
    // 第二把尺子：视图轴「我关注的」也是 isFiltered 读过的那一条（functionalCases.tsx:609）。
    // 它在可折叠的 filters 槽里，展开态不保证跨渲染保留——每次都重新点开再取（同 D283 腿）。
    fireEvent.click(await screen.findByTestId("lt-search"));
    fireEvent.click(screen.getByTestId("fc-followed-only"));
    await waitFor(() => expect(listUrls().length).toBeGreaterThan(2));
    expect(lastListQ().get("followed_by_me")).toBe("true");
    const at = listUrls().length;
    fireEvent.click(within(emptyBox()).getByTestId("fc-empty-clear"));
    await waitFor(() => expect(listUrls().length).toBe(at + 1));
    // 按钮说「清除筛选」就得真清干净：留下的那一次请求两条轴都不许带。
    expect(lastListQ().has("keyword")).toBe(false);
    expect(lastListQ().has("followed_by_me")).toBe(false);
    await waitFor(() => expect(within(emptyBox()).getByText("还没有用例")).toBeTruthy());
    expect(within(emptyBox()).queryByTestId("fc-empty-clear")).toBeNull();
  });

  it("裁定 B：回收站是另一个数据集，不参与「被筛空」话术", async () => {
    listMode = "empty";
    renderPage();
    await waitFor(() => expect(within(emptyBox()).getByText("还没有用例")).toBeTruthy());
    clickRecycled();
    await waitFor(() => expect(within(emptyBox()).getByText("回收站是空的")).toBeTruthy());
    // 回收站为空是真没有：挂「清除筛选」是假门，挂「新建用例」则新建不进回收站。
    expect(within(emptyBox()).queryByTestId("fc-empty-clear")).toBeNull();
    expect(within(emptyBox()).queryByTestId("fc-new-empty")).toBeNull();
  });

  it("取数失败走 error 变体：两态话术都不许出现", async () => {
    listMode = "fail";
    renderPage();
    await waitFor(() => expect(screen.getByTestId("fc-load-error")).toBeTruthy());
    expect(screen.getByTestId("fc-load-error").textContent).toContain("用例库挂了");
    expect(within(emptyBox()).getByText("用例列表没取到")).toBeTruthy();
    expect(within(emptyBox()).queryByText("还没有用例")).toBeNull();
    expect(within(emptyBox()).queryByText(/当前筛选下没有用例/)).toBeNull();
    expect(within(emptyBox()).queryByTestId("fc-empty-clear")).toBeNull();
  });

  it("裁定 E：无新建权限 ⇒ 空态不画点不动的按钮", async () => {
    useAuth.setState({ project: READONLY });
    listMode = "empty";
    renderPage();
    await waitFor(() => expect(within(emptyBox()).getByText("还没有用例")).toBeTruthy());
    expect(within(emptyBox()).queryByTestId("fc-new-empty")).toBeNull();
    // 清筛选是读动作（裁定 C）：只读角色照样要给他摘条件的把手。
    await submitKeyword("登录");
    await waitFor(() => expect(within(emptyBox()).getByTestId("fc-empty-clear")).toBeTruthy());
    expect(within(emptyBox()).queryByTestId("fc-new-empty")).toBeNull();
  });
});

// F-1 保存并继续添加 + F-2 添加到公共用例库（列表页这一侧的接线）。
//
// 为什么测在页面级而选库框另有单测（PublicLibraryPicker.test.tsx）：选库框的三态与两种失败
// 与本页无关，那个文件测它自己；本文件测的是**这条抽屉脚部到那个弹层的接线**——
// 建失败不许弹、建成功弹的时候带的是刚建的那一条、继续添加后哪些字段活下来。
// 那三件事在选库框单测里结构性地测不到（那里根本没有抽屉）。
describe("F-1 保存并继续添加", () => {
  /** 标签框要打字 + 回车（Select mode="tags"）：pick() 那套点选项的不适用于自由输入。
   *  与 D283 那段的 addTag 同写法，不抽到文件顶层是因为那一段已把它当私有夹具，改它会影响别人。 */
  async function addTag(value: string): Promise<void> {
    const input = screen.getByTestId("fc-field-tags").querySelector("input")!;
    fireEvent.change(input, { target: { value } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    fireEvent.keyUp(input, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(screen.getByTestId("fc-field-tags").textContent).toContain(value));
  }

  /** 等抽屉就绪（模板回显完才谈得上提交，缺这一步点保存会被「还没有可用模板」拦住）。 */
  async function openNew(): Promise<void> {
    fireEvent.click(screen.getByTestId("fc-new"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/templates/tpl1"))).toBe(true));
  }

  const creates = (): typeof calls =>
    calls.filter((c) => c.method === "POST" && c.url.endsWith("/functional-cases"));

  it("继续添加：建一条 → 名称清空并重新拿到焦点，模块/等级/状态/标签原值不动", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openNew();

    fireEvent.change(screen.getByTestId("fc-field-name"), { target: { value: "第一条" } });
    fireEvent.change(screen.getByTestId("fc-field-precondition"), { target: { value: "已登录" } });
    await pick("fc-field-module", "登录模块");
    await pick("fc-field-priority", "P0");
    await pick("fc-field-status", "已完成");
    await addTag("回归");

    fireEvent.click(screen.getByTestId("fc-save-and-continue"));
    await waitFor(() => expect(creates()).toHaveLength(1));
    expect((creates()[0].body as { name: string }).name).toBe("第一条");

    // 名称清空 + 焦点回来：连录时手只该在名称框。
    // 为什么不用 waitFor 重试点击（本仓实测）：antd 门户会把进程冻死，这里只轮询读状态。
    const nameEl = screen.getByTestId("fc-field-name");
    await waitFor(() => expect((nameEl as HTMLInputElement).value).toBe(""));
    await waitFor(() => expect(document.activeElement).toBe(nameEl));
    // 「这批共用」的四项一个字都不回默认值——回默认值等于让人每录一条重设一遍
    expect((screen.getByTestId("fc-field-module") as HTMLElement).textContent).toContain("登录模块");
    expect((screen.getByTestId("fc-field-priority") as HTMLElement).textContent).toContain("P0");
    expect((screen.getByTestId("fc-field-status") as HTMLElement).textContent).toContain("已完成");
    expect(screen.getByTestId("fc-field-tags").textContent).toContain("回归");
    // 「这一条是什么」的必须清掉：残留前置条件会让第二条悄悄带上第一条的前置条件。
    expect((screen.getByTestId("fc-field-precondition") as HTMLTextAreaElement).value).toBe("");
    // 列表照旧刷新（否则人对着没动的列表以为没存上）
    expect(calls.filter((c) => c.method === "GET" && /\/functional-cases\?/.test(c.url)).length)
      .toBeGreaterThan(1);
  });

  it("连点两次：createCase 两次，第二条的话术是「继续录第 2 条」", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openNew();

    fireEvent.change(screen.getByTestId("fc-field-name"), { target: { value: "第一条" } });
    fireEvent.click(screen.getByTestId("fc-save-and-continue"));
    await waitFor(() => expect(creates()).toHaveLength(1));
    await waitFor(() => expect(screen.getByText("已保存，继续录第 1 条")).toBeTruthy());

    fireEvent.change(screen.getByTestId("fc-field-name"), { target: { value: "第二条" } });
    fireEvent.click(screen.getByTestId("fc-save-and-continue"));
    await waitFor(() => expect(creates()).toHaveLength(2));
    await waitFor(() => expect(screen.getByText("已保存，继续录第 2 条")).toBeTruthy());
    expect((creates()[1].body as { name: string }).name).toBe("第二条");
  });

  // 计数器住父组件、且在「新建用例」入口归零（functionalCases.tsx 的 openNewForm）。
  // 少归这一次，第二批第一条会报「继续录第 3 条」——抽屉带 destroyOnHidden，
  // 计数挂抽屉里则是另一头假话（第二批报第 1 条但其实前一批的账没人记得），两条腿都要钉。
  it("关掉再点「新建用例」→ 计数归零，第一条仍报「第 1 条」", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openNew();
    fireEvent.change(screen.getByTestId("fc-field-name"), { target: { value: "第一条" } });
    fireEvent.click(screen.getByTestId("fc-save-and-continue"));
    await waitFor(() => expect(creates()).toHaveLength(1));
    fireEvent.change(screen.getByTestId("fc-field-name"), { target: { value: "第二条" } });
    fireEvent.click(screen.getByTestId("fc-save-and-continue"));
    await waitFor(() => expect(creates()).toHaveLength(2));

    fireEvent.click(screen.getByTestId("fc-cancel"));
    await openNew();
    fireEvent.change(screen.getByTestId("fc-field-name"), { target: { value: "新的一批" } });
    fireEvent.click(screen.getByTestId("fc-save-and-continue"));
    await waitFor(() => expect(creates()).toHaveLength(3));
    // 两条「第 1 条」= 每批各一条。不归零的写法在这里只会有一条「第 1 条」+ 一条「第 3 条」，
    // 两条断言各咬住一个形状。为什么能数得准：jsdom 不跑 notice 的 leave 动画，
    // toast 节点在本用例内一直留在树里（见本文件 :275 那段注释），不会 3 秒后自己消失。
    //
    // 为什么要 waitFor 而不是直接数：`creates()` 数的是**请求落地**，而 message.success
    // 把 notice 挂进门户发生在它之后的又一次 flush。红的那次现场是
    // `expected [ <span> ] to have a length of 2 but got 1` —— 第三句 toast 的 POST 已经
    // 落地（上面那句 waitFor 就是等它），节点却还没进 DOM，于是只数到第一批那一句。
    // 单跑本文件两者凑在同一次 flush，跑整个文件就错开，症状是「全量红、单跑绿」，
    // 与计数逻辑无关（单跑时探针打出的三句是「第 1 条 / 第 2 条 / 第 1 条」—— 归零本身是对的）。
    // 等的只是 DOM：点击早在上面发完了，这里不重试任何副作用，所以不犯 CLAUDE.md 记的
    // 「waitFor 重试有副作用的点击」那条。
    await waitFor(() => expect(screen.getAllByText("已保存，继续录第 1 条")).toHaveLength(2));
    expect(screen.queryByText("已保存，继续录第 3 条")).toBeNull();
  });

  it("点「取消」不发请求；点「保存」则建一条并关掉抽屉", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openNew();
    fireEvent.change(screen.getByTestId("fc-field-name"), { target: { value: "只填不存" } });
    fireEvent.click(screen.getByTestId("fc-cancel"));
    // 「取消不发请求」——不给取消加任何确认以外的副作用
    expect(creates()).toHaveLength(0);

    await openNew();
    fireEvent.change(screen.getByTestId("fc-field-name"), { target: { value: "存这条" } });
    fireEvent.click(screen.getByTestId("fc-save"));
    await waitFor(() => expect(creates()).toHaveLength(1));
    await waitFor(() => expect(screen.getByText("用例已创建")).toBeTruthy());
  });

  it("编辑态：不画「继续添加」，也不画「保存并添加到公共用例库」", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openRowMenu(0);
    fireEvent.click(screen.getAllByTestId("fc-edit")[0]);
    await waitFor(() => expect(screen.getByTestId("fc-form-side")).toBeTruthy());
    expect(screen.queryByTestId("fc-save-and-continue")).toBeNull();
    expect(screen.queryByTestId("fc-save-to-library")).toBeNull();
    expect(screen.getByTestId("fc-save")).toBeTruthy();
  });

  it("无 publiccase:item:add：脚部第三枚不在 DOM 里，「继续添加」不受影响", async () => {
    // 只摘公共用例库那一位，其余全留：写成整页只读会把「继续添加」一起带走，
    // 那条红就说不清是没权限门还是门写错了。
    useAuth.setState({
      project: { ...PROJECT, my_perms: ["functional:*", "file:*", "review:*"] }, ready: true,
    });
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openNew();
    expect(screen.queryByTestId("fc-save-to-library")).toBeNull();
    expect(screen.getByTestId("fc-save-and-continue")).toBeTruthy();
  });
});

describe("F-2 新建后添加到公共用例库", () => {
  const posts = (): typeof calls =>
    calls.filter((c) => c.method === "POST" && /\/public-libraries\/.+\/items$/.test(c.url));
  const creates = (): typeof calls =>
    calls.filter((c) => c.method === "POST" && c.url.endsWith("/functional-cases"));

  /** 选库框由「建用例成功」触发，所以要先等建成功那一次请求落地。 */
  async function clickSaveToLibrary(name: string): Promise<void> {
    fireEvent.click(screen.getByTestId("fc-new"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/templates/tpl1"))).toBe(true));
    fireEvent.change(screen.getByTestId("fc-field-name"), { target: { value: name } });
    fireEvent.click(screen.getByTestId("fc-save-to-library"));
  }

  it("建成功才弹选库框，确认后 POST 带刚建出来的那条 id", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await clickSaveToLibrary("要进库的用例");
    await waitFor(() => expect(creates()).toHaveLength(1));
    await waitFor(() => expect(screen.getByTestId("plp-list")).toBeTruthy());
    expect(posts()).toHaveLength(0);
    // 候选里只画能写的那条（另一条 can_write:false 的名字不许出现）
    expect(screen.getByTestId("plp-lib-l1").textContent).toContain("回归公共库");
    expect(document.body.textContent).not.toContain("别人的库");

    fireEvent.click(screen.getByTestId("plp-lib-l1").querySelector("input") as HTMLElement);
    fireEvent.click(screen.getByTestId("plp-ok"));
    await waitFor(() => expect(posts()).toHaveLength(1));
    // case_id 必须是刚建出来的那条（mock 的 POST 回执 id=c9），不是列表里现成的 c1
    expect(posts()[0].body).toEqual({ project_id: "p1", library_id: "l1", case_id: "c9" });
    // 取 toast 独有的那半句：正文介绍段也写了「当时的内容快照」，用共同的前半截断言
    // 会在「弹层画了说明但 toast 没发」时照样绿。
    await waitFor(() => expect(document.body.textContent ?? "").toContain("之后改用例不会同步过去"));
  });

  it("建失败：不弹选库框，错误原话进抽屉", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    // 「建不成的用例」这个专属名字在 mock 里回 422，其余名字照旧成功
    await clickSaveToLibrary("建不成的用例");
    await waitFor(() => expect(screen.getByTestId("fc-save-error")).toBeTruthy());
    expect(screen.getByTestId("fc-save-error").textContent).toContain("同名用例已存在");
    // 半件事不许发生：用例没落库就弹一个「选哪个库」
    // 选库框整块没渲染过：ModalShell 不带 forceRender，没开过的 Modal 连 footer 都不进 DOM。
    // （不用文字断言判「没弹」——抽屉脚部那枚按钮的文案里就含「添加到公共用例库」。）
    expect(screen.queryByTestId("plp-ok")).toBeNull();
    expect(posts()).toHaveLength(0);
  });

  it("选库框三态接得上：取失败画 error + 重试；无可写库画建库指引", async () => {
    libMode = "fail";
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await clickSaveToLibrary("三态用例");
    await waitFor(() => expect(creates()).toHaveLength(1));
    const err = await screen.findByTestId("plp-load-error");
    expect(err.textContent).toContain("公共用例库列表没取到");
    // error 态的出口是重试，不是「去建库」——两态混用是本仓明令禁止的
    expect(err.contains(screen.getByTestId("plp-retry"))).toBe(true);
    expect(screen.queryByTestId("plp-goto-libraries")).toBeNull();

    // 换盘面重开一遍。calls 不能清空：mockBackend 只在 beforeEach 跑，这里的断言全部
    // 按「本次新增了几条」算（清空会让上半段数出来的 1 变成 0，那条腿就白跑）。
    cleanup();
    const createsBefore = creates().length;
    libMode = "blockedOnly";
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await clickSaveToLibrary("三态用例");
    await waitFor(() => expect(creates()).toHaveLength(createsBefore + 1));
    const empty = await screen.findByTestId("plp-empty");
    expect(empty.textContent).toContain("没有你能加入的公共用例库");
    expect(screen.getByTestId("plp-goto-libraries")).toBeTruthy();
  });
});

// ── D1062：功能用例左树顶部「公共用例库 (N)」入口 ───────────────────────────
// 对齐 MS TestCaseNodeTree 的 module-public-button（搜索条下、树之上）；TP 没有
// x-pack license，门用 publiccase:library:read 读位。N = /public-libraries 的 total。
describe("D1062 公共用例库入口", () => {
  it("左树顶部画「公共用例库 (2)」，在回收站行之前，只取 total（size=1）", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const entry = await screen.findByTestId("module-public-cases");
    expect(entry.textContent).toContain("公共用例库");
    expect(screen.getByTestId("module-public-count").textContent).toBe("(2)");
    const q = calls.find((c) => c.method === "GET" && c.url.includes("/public-libraries?"))!;
    expect(q).toBeTruthy();
    expect(qsOf(q.url).get("project_id")).toBe("p1");
    expect(qsOf(q.url).get("size")).toBe("1");
    const recycled = screen.getByTestId("module-recycled-toggle");
    expect(entry.compareDocumentPosition(recycled) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("点击入口跳 /public-cases", async () => {
    render(
      <MemoryRouter initialEntries={["/functional/cases"]}>
        <Routes>
          <Route path="/functional/cases" element={<FunctionalCasesPage />} />
          <Route path="/public-cases" element={<div data-testid="stub-public-cases" />} />
        </Routes>
      </MemoryRouter>
    );
    fireEvent.click(await screen.findByTestId("module-public-cases"));
    expect(await screen.findByTestId("stub-public-cases")).toBeTruthy();
  });

  it("取到 0 画 (0)——不是不画数字；取失败静默不画数字、不弹选库框的 toast", async () => {
    libMode = "none";
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect((await screen.findByTestId("module-public-count")).textContent).toBe("(0)");
    cleanup();
    libMode = "fail";
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    const entry = await screen.findByTestId("module-public-cases");
    expect(entry).toBeTruthy();
    expect(screen.queryByTestId("module-public-count")).toBeNull();
    expect(document.body.textContent ?? "").not.toContain("公共库列表挂了");
  });

  it("没有 publiccase:library:read：入口不渲染，也不发计数请求", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["functional:*", "file:*", "review:*"] }, ready: true });
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.queryByTestId("module-public-cases")).toBeNull();
    expect(calls.some((c) => c.url.includes("/public-libraries?"))).toBe(false);
  });

  it("READONLY 的通配 *:read 能读到入口（不是写位门槛）", async () => {
    useAuth.setState({ project: READONLY });
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(await screen.findByTestId("module-public-cases")).toBeTruthy();
  });
});

// ── D1065：抽屉步骤表的「插入 / 复制 / 删除」──────────────────────────────
// 对齐 MS TestCaseStepItem：三枚图标钮，插/复都落在当前行之后，复制带两列内容，
// 删除只在「第 1 行且全表只剩这一行」时禁用。
describe("D1065 抽屉步骤行插入 / 复制 / 删除", () => {
  async function openEdit(): Promise<void> {
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openRowMenu(0);
    fireEvent.click(screen.getAllByTestId("fc-edit")[0]);
    await waitFor(() => expect(screen.getByTestId("fc-form-side")).toBeTruthy());
  }

  it("编辑回显：唯一一行时删除禁用，插入/复制可用", async () => {
    renderPage();
    await openEdit();
    expect((screen.getByTestId("fc-step-del-0") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("fc-step-insert-0") as HTMLButtonElement).disabled).toBe(false);
    expect((screen.getByTestId("fc-step-copy-0") as HTMLButtonElement).disabled).toBe(false);
  });

  it("插入：在当前行之后插一条空行并重排序号；空行不进 PATCH", async () => {
    renderPage();
    await openEdit();
    fireEvent.click(screen.getByTestId("fc-step-insert-0"));
    expect((screen.getByTestId("fc-step-desc-1") as HTMLTextAreaElement).value).toBe("");
    expect((screen.getByTestId("fc-step-expected-1") as HTMLTextAreaElement).value).toBe("");
    expect((screen.getByTestId("fc-step-desc-0") as HTMLTextAreaElement).value).toBe("点登录");
    // 插入后两枚删除钮都可点（首行已有「不是唯一」的同行）
    expect((screen.getByTestId("fc-step-del-0") as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(screen.getByTestId("fc-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = calls.find((c) => c.method === "PATCH")!.body as { steps: { desc: string; expected: string }[]; steps_set: boolean };
    expect(body.steps_set).toBe(true);
    expect(body.steps).toEqual([{ desc: "点登录", expected: "进入首页" }]);
  });

  it("复制：新行带原行两列内容，改副本不动原件，PATCH 顺序正确", async () => {
    renderPage();
    await openEdit();
    fireEvent.click(screen.getByTestId("fc-step-copy-0"));
    expect((screen.getByTestId("fc-step-desc-1") as HTMLTextAreaElement).value).toBe("点登录");
    expect((screen.getByTestId("fc-step-expected-1") as HTMLTextAreaElement).value).toBe("进入首页");
    expect((screen.getByTestId("fc-step-desc-0") as HTMLTextAreaElement).value).toBe("点登录");

    fireEvent.change(screen.getByTestId("fc-step-desc-1"), { target: { value: "点登录（副本）" } });
    fireEvent.click(screen.getByTestId("fc-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = calls.find((c) => c.method === "PATCH")!.body as { steps: { desc: string; expected: string }[] };
    expect(body.steps).toEqual([
      { desc: "点登录", expected: "进入首页" },
      { desc: "点登录（副本）", expected: "进入首页" },
    ]);
  });

  it("删除：删掉第二行后只剩首行，删除钮回到禁用", async () => {
    renderPage();
    await openEdit();
    fireEvent.click(screen.getByTestId("fc-step-copy-0"));
    fireEvent.click(screen.getByTestId("fc-step-del-1"));
    await waitFor(() => expect(screen.queryByTestId("fc-step-desc-1")).toBeNull());
    expect((screen.getByTestId("fc-step-del-0") as HTMLButtonElement).disabled).toBe(true);
  });
});

// ── D1143：功能用例列表左树可拖拽分栏（ui/ResizableSplit，默认 23%）────────────────
describe("D1143 功能用例列表左树可拖拽分栏", () => {
  const SPLIT_KEY = "functional-cases.split";
  /** 给分栏壳一个可测量的宽度（jsdom 没有排版引擎，getBoundingClientRect 恒为 0）。 */
  function withWidth(width = 1000): HTMLElement {
    const root = screen.getByTestId("fc-columns");
    Object.defineProperty(root, "getBoundingClientRect", {
      configurable: true,
      value: () => ({ width, height: 400, top: 0, left: 0, right: width, bottom: 400, x: 0, y: 0, toJSON: () => ({}) }),
    });
    return root;
  }
  const handle = (): HTMLElement => screen.getByTestId("fc-columns-handle");
  const leftWrap = (): HTMLElement => screen.getByTestId("fc-columns").firstElementChild as HTMLElement;
  const stored = (): string | null => localStorage.getItem(persistedUiKey(SPLIT_KEY, PROJECT.id));

  it("桌面默认 23%：左树与右栏同在两槽里，手柄 role=separator 且 aria 五件齐", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(screen.getByTestId("fc-columns")).toBeTruthy();
    expect(screen.getByTestId("fc-tree-aside")).toBeTruthy();
    expect(screen.getByTestId("fc-tree-aside").closest(".ant-col")).toBeNull();
    expect(leftWrap().style.flex).toBe("0 0 23%");
    const h = handle();
    expect(h.getAttribute("role")).toBe("separator");
    expect(h.getAttribute("tabindex")).toBe("0");
    expect(h.getAttribute("aria-orientation")).toBe("vertical");
    expect(h.getAttribute("aria-valuemin")).toBe("20");
    expect(h.getAttribute("aria-valuemax")).toBe("80");
    expect(h.getAttribute("aria-valuenow")).toBe("23");
    expect(h.getAttribute("aria-valuetext")).toBe("23%");
  });

  it("拖到 33%：拖动中只改 draft 不落盘，pointerup 才写偏好；抬后移动不再改宽", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    withWidth(1000);
    fireEvent.pointerDown(handle(), { clientX: 300, pointerId: 1 });
    fireEvent.pointerMove(handle(), { clientX: 400, pointerId: 1 });
    expect(leftWrap().style.flex).toBe("0 0 33%");
    expect(handle().getAttribute("aria-valuenow")).toBe("33");
    expect(stored()).toBeNull();
    fireEvent.pointerUp(handle(), { clientX: 400, pointerId: 1 });
    expect(JSON.parse(stored()!).value).toBe(33);
    fireEvent.pointerMove(handle(), { clientX: 900, pointerId: 1 });
    expect(leftWrap().style.flex).toBe("0 0 33%");
    // 左树与右表仍在：改的是宽度，不是把哪一列卸载掉
    expect(screen.getByTestId("fc-tree-aside")).toBeTruthy();
    expect(screen.getByText("登录成功")).toBeTruthy();
  });

  it("键盘 ArrowRight 23→28 并落盘，双击复位回 23", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.keyDown(handle(), { key: "ArrowRight" });
    expect(leftWrap().style.flex).toBe("0 0 28%");
    expect(JSON.parse(stored()!).value).toBe(28);
    fireEvent.doubleClick(handle());
    expect(leftWrap().style.flex).toBe("0 0 23%");
  });

  it("存过的 40% 会读回来；项目隔离（同 key 另一项目不串）", async () => {
    localStorage.setItem(persistedUiKey(SPLIT_KEY, PROJECT.id), JSON.stringify({ v: 1, value: 40 }));
    localStorage.setItem(persistedUiKey(SPLIT_KEY, "other-project"), JSON.stringify({ v: 1, value: 70 }));
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    expect(leftWrap().style.flex).toBe("0 0 40%");
  });

  it("脑图全屏时不分栏（没有 fc-columns 与左树），退出全屏回来还有分栏", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    fireEvent.click(screen.getByTestId("fc-view-mind"));
    await waitFor(() => expect(screen.getByTestId("minder-case-c1")).toBeTruthy());
    expect(screen.getByTestId("fc-columns")).toBeTruthy();
    fireEvent.click(screen.getByTestId("fc-mind-full"));
    await waitFor(() => expect(screen.queryByTestId("fc-columns")).toBeNull());
    expect(screen.queryByTestId("fc-tree-aside")).toBeNull();
    fireEvent.click(screen.getByTestId("fc-mind-full"));
    await waitFor(() => expect(screen.getByTestId("fc-columns")).toBeTruthy());
    expect(screen.getByTestId("fc-tree-aside")).toBeTruthy();
  });
});
