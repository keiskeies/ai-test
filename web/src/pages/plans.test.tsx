// 测试计划列表页（D183 步 6a）组件测试。fetch 全 mock，同 schedules.test.tsx 手法。
// 这份文件防的谎，逐条编号：
// ① 无 testplan:plan:read → 表格压根不渲染、列表请求压根不发（不演假空表）；
// ② 写动作缺位一律不渲染（不是禁用）：无 :create 没有[新建]；无 :update/:delete/:manage 时
//    行内 ⋯ 连展开把手都不出现（RowActions 空 items 不画 ⋯）——所以「菜单项不在 DOM」必须
//    配一条「把手不在 DOM」的断言，否则菜单没展开也会让前者恒真；
//    归档走 **:manage**——若实现拿 :update 当归档门，READONLY+update 的用例形状会露馅，
//    所以归档项的在场/缺席只按 :manage 断言（*:read 下必须不在，["*"] 下必须在）；
// ③ 归档是终态：已归档行的 ⋯ 里**没有**归档项（后端 409 拒重复归档，摆把手=假门）；
// ④ D275 起列表四列（状态/进度/通过率/用例数）来自**一次批量摘要** /plan-status-batch
//    （与详情页 /status 同源）；逐行拉 /status 仍是禁止的 N+1；摘要失败画「—」+ 提示条，
//    绝不把「没取到」画成 0；
// ⑤ 展示态词表外值渲染原文（planDisplayMeta 纯函数，R112：不回落友好标签）；
// ⑥ POST/PATCH body 字段名与后端逐字段一致（断 JSON 本体）；PATCH 回填断了会把描述
//    静默洗成空串——编辑用例断**预填原样回传**；
// ⑦ DELETE 带 JSON body（后端从 body 读 project_id）——只断「发过 DELETE」不算数；
// ⑧ total 只从响应来（行数 2 ≠ 总数 137 的 fixture 让 total=items.length 变异在「共 N 条」露馅）；
//    缺 total 键 → 分页器整块不渲染；total=0 → 大方说「共 0 条」；
// ⑨ 页码请求永远带 current 不带 cursor；翻页恰好一条请求（D127 绊线 renderSettled）；
//    改档位回第 1 页；刷新不回第 1 页；
// ⑩ 取数失败：非 closable 错误条（关掉=只剩空表冒充「没有计划」）、行清零、total 清空、
//    空态文案不许指向不在 DOM 的按钮；
// ⑪ 后端 409/422 的 message 逐字节回显（toBe，前端翻译必红）；
// ⑫ 时间只走 fmtTime（+08:00 ISO → 上海墙钟逐字对，slice/toLocaleString 变异会红）；
// ⑬ 行名**是链接**（6b 落地 /plans/:id 路由后与名称列同批翻）：6a 当初钉「不可点」防的是
//    catch-all 静默弹回工作台；路由真落地后这条钉「点了真去 /plans/p1」——两头不许只改一边。
// ⑭ 2026-12-03 交互规范：行操作合并成「打开 + ⋯」（§3），首屏列收到 8 格（§7）。列渲染类
//    用例靠 beforeEach 那份「全不隐藏」的偏好跑（演用户把列都勾回来了），列设置那条单独
//    清键演「从没设过」——两边都要钉，否则只改一边就把「面板与表头不一致」放过去。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import PlansPage, { planDisplayMeta } from "./plans";
import { usePageMeta } from "../layout/pageMeta";
import { useAuth } from "../auth/store";
import type { components } from "../api/schema";

/**
 * 批量入口 2026-12-11：行首勾选列右侧的竖排 ⋮（行尾横向 ⋯ 只管本行）。
 * 勾选后必须先展开某一行的菜单，批量项才在 DOM 里（这也是「不再插一层 DOM」的判据）。
 */
async function openBatchMenu(): Promise<HTMLElement> {
  const more = document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]');
  if (!more) throw new Error("这一行没有 ⋯ 菜单");
  fireEvent.click(more);
  return screen.findByTestId("plans-batch-bar");
}

type PlanOut = components["schemas"]["PlanOut"];
/** D231：列表行多一位 followed（后端 PlanListRowOut；现查 plan_follower，不存列表第二份）。
 *  D279：再加阶段/计划与实际起止/责任人六列与 owner_name。 */
type PlanRow = PlanOut & {
  followed?: boolean;
  /** D709：所属模块列要读的 module_id（后端 PlanOut 有这一键；生成物本刀没重跑，手写补）。 */
  module_id?: string | null;
  stage?: string | null;
  planned_start?: string | null;
  planned_end?: string | null;
  actual_start?: string | null;
  actual_end?: string | null;
  owner_id?: string | null;
  owner_name?: string | null;
  /** D285：标签（后端 split 成数组；空 = 无标签） */
  tags?: string[];
  /** S-7：执行完通知三值档（后端 plan_record.notify_event；生成物里没有这一键——gen:api 禁跑）。
   *  桩里缺省 = 后端默认档 none，所以既有那几条 body 全等断言照旧写 "none"。 */
  notify_event?: string | null;
};

function plan(id: string, over: Partial<PlanRow> = {}): PlanRow {
  return { id, project_id: "p1", name: "计划" + id, description: null, archived: false,
    created_by: null, updated_by: null, created_at: null, updated_at: null, ...over };
}

const ROWS: PlanOut[] = [
  plan("p1", { name: "结算回归", description: "覆盖结算主链路", created_at: "2026-11-20T10:30:00+08:00" }),
  plan("p2", { name: "老计划", archived: true, created_at: null }),
];

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const READONLY_PROJECT = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

const calls: { url: string; method: string; body: unknown }[] = [];

/** 独特到不可能被硬编码的后端原话（409 重名）——前端翻译/硬编码必被 toBe 抓。 */
const BACKEND_RAW = "同名计划已存在：「结算回归」（含回收墓碑判重，码 0xd183a6）";

interface BackendOpts {
  /** 页码路由：按 current 参数回对应页，响应带 total。不带 = 响应没有 total 键。 */
  paged?: { items: PlanOut[]; total: number }[];
  /** 第一次列表 GET 失败、之后成功（首载失败腿）。 */
  listFailOnce?: boolean;
  /** 第一次成功、第二次起一直失败（刷新失败清零腿）。 */
  listFailAfterFirst?: boolean;
  /** POST /plans 直接失败且 message=BACKEND_RAW。 */
  createFail?: boolean;
  /** 列表返回固定集合（空态两分支用）。 */
  fixedItems?: PlanRow[];
  /** fixedItems 响应里是否带 total 键。 */
  fixedTotal?: number | null;
  /** D211：模块树响应（缺省 = 空树 + 未分组 0）。 */
  tree?: unknown;
  /** D275：批量状态失败（列表仍在，只缺状态/进度/通过率/用例数四列）。 */
  summaryFail?: boolean;
  /** D709：摘要里省掉 ui_scenario 键（前端类型里它是可选；后端必给 int=0）。 */
  omitUiScenario?: boolean;
  /** D279：责任人候选（弹窗里的成员下拉）。缺省 = 空列表。 */
  members?: { id: string; project_id: string; user_id: string; role_code: string;
    account: string | null; name: string | null }[];
}

/** D275：批量摘要桩——p1 进行中、p2 归档；数字确定到便于断「画的是摘要不是 0」。 */
function summaryOf(planId: string): unknown {
  const archived = !!ROWS.find((r) => r.id === planId)?.archived;
  return {
    plan_id: planId, archived, status: archived ? "archived" : "in_progress",
    // D363：批量摘要真会带 cancelled（PlanStatusSummary 是手写镜像，字段与后端同尺）。
    // 本页刻意**不**画这一格（列表行只排总数/两率/关联构成，取消属于详情与报告面）——
    // 所以这条钉的是镜像形状，不是渲染；渲染腿在 planDetail / planReportDetail 两份测试里。
    total: 3, passed: 2, failed: 0, fake_error: 0, cancelled: 4, executed: 2, executing: 0,
    not_executed: 1,
    pass_rate: 2 / 3, execute_rate: 2 / 3,
    counts: { functional_case: 1, api_case: 2, scenario: 0, ui_case: 0, ui_scenario: 0, adb_case: 0, perf_case: 0 },
  };
}

function mockBackend(over: BackendOpts = {}) {
  calls.length = 0;
  let listFailed = false;
  let listGets = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    const resp = (status: number, json: unknown) => ({
      ok: status < 400, status,
      // 深拷同 schedules.test.tsx:129-133：桩不许比真 fetch 更好说话——同引用两次
      // setRows 会被 React 按同一性跳过，无限重取回路就永远测不出。
      json: async () => JSON.parse(JSON.stringify(json)) as unknown,
    }) as unknown as Response;
    if (url.includes("/plans?") && method === "GET") {
      if (over.listFailOnce && !listFailed) { listFailed = true; return resp(503, LOAD503); }
      if (over.listFailAfterFirst) { listGets += 1; if (listGets > 1) return resp(503, LOAD503); }
      if (over.paged) {
        const cur = Number(new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("current") ?? "1");
        const p = over.paged[Math.min(Math.max(cur, 1), over.paged.length) - 1];
        return resp(200, { items: p.items, next_cursor: null, total: p.total });
      }
      if (over.fixedItems) {
        return resp(200, over.fixedTotal === undefined
          ? { items: over.fixedItems, next_cursor: null }
          : { items: over.fixedItems, next_cursor: null, total: over.fixedTotal });
      }
      return resp(200, { items: ROWS, next_cursor: null });
    }
    if (url.endsWith("/plans") && method === "POST") {
      if (over.createFail) return resp(409, { code: "name_exists", message: BACKEND_RAW, details: {} });
      return resp(201, { id: "p9", ...body, archived: false, created_at: null, updated_at: null });
    }
    const m = url.match(/\/plans\/([^/?]+)$/);
    if (m && method === "PATCH") {
      const row = ROWS.find((r) => r.id === m[1]) ?? ROWS[0];
      return resp(200, { ...row, ...body });
    }
    if (m && method === "DELETE") return resp(200, { ok: true });
    const a = url.match(/\/plans\/([^/?]+)\/archive$/);
    if (a && method === "POST") {
      const row = ROWS.find((r) => r.id === a[1]) ?? ROWS[0];
      return resp(200, { ...row, archived: true });
    }
    // D689：批量执行是前端循环单行 POST /plans/{id}/execute（后端无批量入口）。桩回逐条结果，
    // 断的是前端「投出/跳过汇总」与「逐条调用」，不是守后端。
    const ex = url.match(/\/plans\/([^/?]+)\/execute$/);
    if (ex && method === "POST") {
      return resp(200, {
        plan_id: ex[1], submitted: 1, skipped: 0,
        items: [{ link_id: "l1", subject_type: "scenario", subject_id: "s1",
          subject_name: "结算主链路", run_id: "run_" + ex[1] }],
      });
    }
    // D231：关注/取关。回执两位都是后端现查结果；这里按路径前缀给确定值，
    // 断的是前端「按当前 followed 选路」与「照抄回执」，不是守桩。
    const f = url.match(/\/plans\/([^/?]+)\/(un)?follow$/);
    if (f && method === "POST") return resp(200, { following: !f[2], follower_count: f[2] ? 2 : 3 });
    // D208：复制。复制件名由后端生成（前端只回显），这里给固定串方便断「用了响应的名」。
    const c = url.match(/\/plans\/([^/?]+)\/copy$/);
    if (c && method === "POST") {
      const row = ROWS.find((r) => r.id === c[1]) ?? ROWS[0];
      return resp(201, { ...row, id: "p9", name: row.name + "_abcde_COPY", archived: false });
    }
    // D209：批量删。后端回 {ok:true}；断 body 时前端不许传「选中行的其他字段」。
    if (url.endsWith("/plans/batch-delete") && method === "POST") {
      return resp(200, { ok: true });
    }
    // D211：模块树（左树首载；缺省给空树）。CRUD 回固定形状，断点靠 calls 里的 body。
    if (url.includes("/plan-modules/tree") && method === "GET") {
      return resp(200, over.tree ?? { nodes: [], unassigned_count: 0 });
    }
    if (url.endsWith("/plan-modules") && method === "POST") {
      return resp(201, { id: "m9", parent_id: null, name: (body as { name: string }).name,
        sort: 0, plan_count: 0, children: [] });
    }
    const mu = url.match(/\/plan-modules\/([^/?]+)$/);
    if (mu && method === "PATCH") {
      return resp(200, { id: mu[1], parent_id: null, name: (body as { name: string }).name,
        sort: 0, plan_count: 0, children: [] });
    }
    const md = url.match(/\/plan-modules\/([^/?]+)\/delete$/);
    if (md && method === "POST") return resp(200, { ok: true });
    if (url.endsWith("/plan-status-batch") && method === "POST") {
      if (over.summaryFail) return resp(503, LOAD503);
      const ids = (body as { plan_ids: string[] }).plan_ids;
      const items = ids.map((id) => {
        const s = summaryOf(id) as { counts: Record<string, number | undefined> };
        if (over.omitUiScenario) delete s.counts.ui_scenario;
        return s;
      });
      return resp(200, { items, total: ids.length });
    }
    // D212：高级搜索元数据 + 个人视图（工具条首载两请求）。
    if (url.includes("/filter-meta") && method === "GET") {
      return resp(200, {
        view_type: "plan",
        fields: [
          { field: "name", label: "计划名称", kind: "text",
            ops: ["CONTAINS", "NOT_CONTAINS", "EQUALS", "NOT_EQUALS", "EMPTY", "NOT_EMPTY"] },
          { field: "archived", label: "是否归档", kind: "bool", ops: ["EQUALS", "NOT_EQUALS"] },
          { field: "module_id", label: "所属模块", kind: "id",
            ops: ["IN", "NOT_IN", "EQUALS", "NOT_EQUALS", "EMPTY", "NOT_EMPTY"] },
          { field: "created_at", label: "创建时间", kind: "time", ops: ["GT", "LT", "BETWEEN"] },
        ],
        supported_view_types: ["plan"],
        unavailable: {},
      });
    }
    if (url.includes("/saved-views") && method === "GET") return resp(200, []);
    // D279：责任人候选（弹窗打开时取本项目成员）。空列表 = 项目里暂时没有可指派的人，
    // 前端画「未指派」，不编人名。
    if (url.includes("/members") && method === "GET") {
      return resp(200, { items: over.members ?? [] });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

const LOAD503 = { code: "plan_unavailable", message: "计划服务暂不可用：DB 连接超时", details: {} };

// vitest 无 globals ⇒ RTL 自动 cleanup 不注册：两头各清一次（schedules.test.tsx:187-189 同款）。
afterEach(cleanup);
beforeEach(() => {
  cleanup();
  localStorage.clear();
  // 2026-12-03 交互规范 §7：计划列表 P2 列默认收进「更多列」（首屏 8 格）。本文件大量用例
  // 验的正是这些列的渲染，显式写一份「全不隐藏」的偏好（等价于用户把所有列勾了回来）。
  localStorage.setItem("tp.listCols.plan", JSON.stringify({ hidden: [] }));
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

function renderPage(entry = "/plans"): void {
  render(<MemoryRouter initialEntries={[entry]}><PlansPage /></MemoryRouter>);
}

/** 表内行 id（按行名链接 testid 认行，比数 tr 稳）。必须限定 `a`：操作列容器
 *  的 testid 是 plans-row-actions，光按前缀匹配会把那一格行把手自己认成一条计划。 */
function shownPlanRows(): string[] {
  return Array.from(document.querySelectorAll("a[data-testid^='plans-row-']"))
    .map((n) => (n.getAttribute("data-testid") ?? "").replace("plans-row-", ""));
}
function listReqs(): typeof calls {
  return calls.filter((c) => c.method === "GET" && c.url.includes("/plans?"));
}
/** 渲染 + 等首屏行落地 + D127 绊线：300ms 观察窗后列表 GET 必须恰好一条。 */
async function renderSettled(): Promise<void> {
  renderPage();
  await waitFor(() => expect(shownPlanRows().length).toBeGreaterThan(0));
  await new Promise((r) => setTimeout(r, 300));
  expect(listReqs()).toHaveLength(1);
}

/** 行操作：2026-12-20 对位 MeterSphere 计划列表后，常驻圆钮（执行/编辑/复制/删除）直接点，
 *  ⋯ 里只剩定时任务/归档；下面打开的菜单只用于断言菜单项。菜单项 testid 嵌了行 id，靶子写全
 *  = 顺带钉住「展开的是这一行的菜单」而不是别条残留的浮层。 */
async function openRowMenu(index: number, testId: string): Promise<void> {
  const handles = await screen.findAllByTestId("plans-row-actions-more");
  fireEvent.click(handles[index]);
  await waitFor(() => expect(screen.getByTestId(testId)).toBeTruthy());
}

/** 页码一律走类选择器：AntD 在两汉字按钮里插空格，文本断言不可用。 */
function pager(): HTMLElement {
  return screen.getByTestId("list-pager");
}
function clickPage(n: number): void {
  fireEvent.click(pager().querySelector(`.ant-pagination-item-${n} a`) as Element);
}
/** 展开档位下拉并按数字前缀点其中一项（同 schedules.test.tsx pickPagerSize）。 */
async function pickPagerSize(prefix: string): Promise<void> {
  const sel = pager().querySelector(".ant-pagination-options-size-changer .ant-select-selector") as HTMLElement;
  fireEvent.mouseDown(sel);
  const contents = ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content";
  await waitFor(() => expect(
    Array.from(document.querySelectorAll(contents))
      .some((n) => (n.textContent ?? "").startsWith(prefix))).toBe(true));
  const opt = Array.from(document.querySelectorAll(contents))
    .find((n) => (n.textContent ?? "").startsWith(prefix)) as Element;
  fireEvent.click(opt);
}

/** 页码 fixture：3 页各两行、total=137（行数 ≠ 总数，total 冒充在「共 N 条」露馅）。 */
const PAGED = [
  { items: [ROWS[0], ROWS[1]], total: 137 },
  { items: [plan("p3"), plan("p4")], total: 137 },
  { items: [plan("p5"), plan("p6")], total: 137 },
];

describe("权限门", () => {
  it("无 testplan:plan:read：表格不渲染，列表请求压根不发", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER", my_perms: ["notify:channel:read"] } });
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plans-no-read")).not.toBeNull());
    expect(screen.queryByTestId("plans-table")).toBeNull();
    expect(calls.some((c) => c.url.includes("/plans?"))).toBe(false);
  });

  it("READONLY（*:read）：读得到表；新建/编辑/删除/查看报告/星标都不在 DOM；挂稳后列表 GET 恰好一条（D127 绊线）", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    renderPage();
    await waitFor(() => expect(shownPlanRows()).toEqual(["p1", "p2"]));
    await new Promise((r) => setTimeout(r, 300));
    expect(listReqs()).toHaveLength(1); // 回路在：load 依赖里塞回它写的 state → 这里红
    expect(screen.queryByTestId("plans-create")).toBeNull();
    // 四个写动作现在住在 ⋯ 里：RowActions 在 items 为空时连展开把手都不渲染，所以这里
    // 钉把手缺席——否则「菜单压根没展开」会让下面四条 null 变成恒真（测不到权限门）。
    expect(screen.queryByTestId("plans-row-actions-more")).toBeNull();
    expect(screen.queryByTestId("plans-run-p1")).toBeNull();
    expect(screen.queryByTestId("plans-edit-p1")).toBeNull();
    expect(screen.queryByTestId("plans-copy-p1")).toBeNull(); // D208：复制与新建同门（:create）
    expect(screen.queryByTestId("plans-remove-p1")).toBeNull();
    expect(screen.queryByTestId("plans-report-p1")).toBeNull(); // D1070：查看报告是 READ+EDIT 门
    expect(screen.queryByTestId("plans-follow-p1")).toBeNull(); // D231：关注是 :update 写门
    // 正对照：不是整块操作列/入口没了——只读的「打开」锚点仍在，写钮的缺席由权限而非渲染缺失造成。
    expect(screen.getByTestId("plans-open-p1")).not.toBeNull();
    expect(screen.getByTestId("plans-table")).not.toBeNull();
  });

  it("持 * 的人：新建/执行/编辑/复制/查看报告圆形都在；星标在圆钮后、⋯ 前；⋯ 里只有定时任务与删除；已归档行执行/编辑置灰", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(shownPlanRows()).toEqual(["p1", "p2"]));
    expect(screen.getByTestId("plans-create")).not.toBeNull();
    // 2026-12-20 对位 MS：执行/编辑/复制/删除为常驻圆形图标；打开锚点在计划名链接上。
    expect(screen.getByTestId("plans-open-p1")).not.toBeNull();
    expect(screen.getByTestId("plans-run-p1")).not.toBeNull();
    expect(screen.getByTestId("plans-edit-p1")).not.toBeNull();
    expect(screen.getByTestId("plans-copy-p1")).not.toBeNull(); // D208
    expect(screen.getByTestId("plans-report-p1")).not.toBeNull(); // D1070
    expect(screen.getByTestId("plans-follow-p1")).not.toBeNull(); // D1070：从名称列挪来
    // D1070：删除离开常驻位——未展开菜单时不在 DOM，展开后与定时任务一起出现。
    expect(screen.queryByTestId("plans-remove-p1")).toBeNull();
    await openRowMenu(0, "plans-remove-p1");
    expect(screen.getByTestId("plans-schedule-p1")).not.toBeNull();
    expect(screen.getByTestId("plans-remove-p1")).not.toBeNull();
    // D1070：MS 列表的 ⋯ 只有删除与定时任务——归档已移出列表（批量归档与详情页把手仍在）。
    expect(screen.queryByTestId("plans-archive-p1")).toBeNull();
    // p2 已归档：执行/编辑置灰（MS 规则），复制/查看报告照在（归档 ≠ 只读）。
    expect(screen.getByTestId("plans-run-p2").hasAttribute("disabled")).toBe(true);
    expect(screen.getByTestId("plans-edit-p2").hasAttribute("disabled")).toBe(true);
    await openRowMenu(1, "plans-schedule-p2");
    expect(screen.queryByTestId("plans-archive-p2")).toBeNull();
    expect(screen.getByTestId("plans-remove-p2")).not.toBeNull();
    expect(screen.getByTestId("plans-report-p2")).not.toBeNull();
  });
});

describe("D208 复制计划", () => {
  it("点击复制发 POST /plans/{id}/copy（body 只有 project_id）、回显后端生成的名并重取列表", async () => {
    mockBackend();
    await renderSettled();
    fireEvent.click(screen.getByTestId("plans-copy-p1"));
    await waitFor(() => expect(
      calls.filter((c) => c.method === "POST" && c.url.includes("/plans/p1/copy"))).toHaveLength(1));
    const req = calls.find((c) => c.method === "POST" && c.url.includes("/copy"))!;
    // 只发 project_id：name 省略 = 后端生成 `<源名>_<5位>_COPY`（前端不自己拼名）
    expect(req.body).toEqual({ project_id: "p1" });
    // 复制后重新取列表（新计划可能不在当前页，前端不往 rows 里塞凭空位置）
    await waitFor(() => expect(listReqs()).toHaveLength(2));
  });

  it("READONLY 已归档行也无复制钮——复制与新建同门（:create）", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    await renderSettled();
    // 两行都没有写位 → 连 ⋯ 都不渲染（RowActions 空 items 不摆空把手），复制项自然不在。
    expect(screen.queryAllByTestId("plans-row-actions-more")).toHaveLength(0);
    expect(screen.queryByTestId("plans-copy-p1")).toBeNull();
    expect(screen.queryByTestId("plans-copy-p2")).toBeNull();
  });
});

describe("D209 批量删除计划", () => {
  it("勾选行后出现批量菜单项；确认发 POST /plans/batch-delete（body 只带 project_id + plan_ids），成功后清勾选并重取列表", async () => {
    mockBackend();
    await renderSettled();
    // 没勾选 = 菜单里没有批量段（表上方也不再插一条横条，工具栏宽度不随勾选抖动）
    expect(screen.queryByTestId("plans-batch-bar")).toBeNull();
    fireEvent.click(document.querySelector(".ant-table-thead input[type='checkbox']") as Element);
    // 计数住在菜单分组标题里，不在按钮文案里
    expect((await openBatchMenu()).textContent).toContain("批量处理（选中 2 项）");
    fireEvent.click(screen.getByTestId("plans-batch-delete"));
    fireEvent.click(await screen.findByTestId("plans-batch-delete-ok"));
    await waitFor(() => expect(
      calls.filter((c) => c.method === "POST" && c.url.endsWith("/plans/batch-delete"))).toHaveLength(1));
    const req = calls.find((c) => c.method === "POST" && c.url.endsWith("/plans/batch-delete"))!;
    // 只带 id 列表：行对象里的 name/archived 等不许混进请求（后端 schema 也会拒未知字段之外的噪音）
    expect(req.body).toEqual({ project_id: "p1", plan_ids: ["p1", "p2"] });
    // 本地不先删行：等后端成功后再取列表；且勾选集清空 → 行首竖排 ⋮ 与批量菜单一起消失
    await waitFor(() => expect(listReqs()).toHaveLength(2));
    await waitFor(() => expect(screen.queryByTestId("batch-menu-trigger")).toBeNull());
    expect(screen.queryByTestId("plans-batch-bar")).toBeNull();
  });

  it("READONLY：没有勾选列、也没有批量删除钮（不摆用不了的把手）", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend();
    await renderSettled();
    expect(document.querySelector(".ant-table-thead input[type='checkbox']")).toBeNull();
    expect(screen.queryByTestId("plans-batch-delete")).toBeNull();
  });
});

// D689：批量执行 / 批量归档 / 批量移动。后端只有单行入口，批量=前端按勾选串行调用、
// 逐条记账（shared/batchRun）。钉：① 执行逐条 POST /plans/{id}/execute 且汇总投出/跳过；
// ② 归档逐条 POST /plans/{id}/archive（已归档行被前端挡下不发起）；③ 移动逐条 PATCH
// /plans/{id} 带 module_set+module_id；④ 权限缺位的项不渲染（执行=:execute、归档=:manage、
// 移动=:update、删除=:delete，四位各管各的）。
describe("D689 批量执行 / 归档 / 移动计划", () => {
  it("批量执行：勾选 2 行 → 逐条 POST /plans/{id}/execute，汇总投出数", async () => {
    mockBackend();
    await renderSettled();
    fireEvent.click(document.querySelector(".ant-table-thead input[type='checkbox']") as Element);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("plans-batch-execute"));
    fireEvent.click(await screen.findByTestId("plans-batch-execute-ok"));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST" && c.url.match(/\/plans\/p[12]\/execute$/))).toHaveLength(2));
    const ex = calls.filter((c) => c.method === "POST" && c.url.match(/\/plans\/p[12]\/execute$/));
    // 每条 body 只带 project_id + plan_id（后端 PlanExecuteBody 逐字）
    for (const c of ex) expect(c.body).toEqual({ project_id: "p1", plan_id: c.url.match(/\/plans\/([^/]+)\/execute$/)?.[1] });
    // 投出汇总上屏（2 个计划各投出 1 = 2 个对象）
    expect(await screen.findByText(/已投出 2 个对象/)).not.toBeNull();
  });

  it("单行执行：点常驻「执行」发 POST /plans/{id}/execute（body project_id+plan_id）；已归档行置灰不发", async () => {
    mockBackend();
    await renderSettled();
    fireEvent.click(screen.getByTestId("plans-run-p1"));
    await waitFor(() => expect(calls.filter((c) => c.method === "POST"
      && c.url.match(/\/plans\/p1\/execute$/))).toHaveLength(1));
    const ex = calls.find((c) => c.method === "POST" && c.url.match(/\/plans\/p1\/execute$/))!;
    expect(ex.body).toEqual({ project_id: "p1", plan_id: "p1" });
    // 已归档行：按钮置灰，点了不投
    fireEvent.click(screen.getByTestId("plans-run-p2"));
    await new Promise((r) => setTimeout(r, 50));
    expect(calls.some((c) => c.url.match(/\/plans\/p2\/execute$/))).toBe(false);
  });

  it("批量归档：只对未归档行发起 POST /plans/{id}/archive（已归档行前端挡下）", async () => {
    mockBackend();
    await renderSettled();
    // 勾两行（p1 未归档、p2 已归档）
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type='checkbox']"));
    fireEvent.click(boxes[0]); fireEvent.click(boxes[1]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("plans-batch-archive"));
    fireEvent.click(await screen.findByTestId("plans-batch-archive-ok"));
    // 只有 p1 发起归档；p2 已归档被前端挡下（不发必 409 的请求）
    await waitFor(() => expect(calls.filter((c) => c.method === "POST" && c.url.endsWith("/archive"))).toHaveLength(1));
    const ar = calls.find((c) => c.method === "POST" && c.url.endsWith("/archive"))!;
    expect(ar.url).toContain("/plans/p1/archive");
    expect(await screen.findByText(/已归档 1 条/)).not.toBeNull();
  });

  it("批量移动：选目标模块 → 逐条 PATCH /plans/{id} 带 module_set+module_id", async () => {
    mockBackend({ tree: { nodes: [{ id: "m1", parent_id: null, name: "结算模块", sort: 0, plan_count: 0, children: [] }], unassigned_count: 1 } });
    await renderSettled();
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type='checkbox']"));
    fireEvent.click(boxes[0]); fireEvent.click(boxes[1]);
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("plans-batch-move"));
    // antd Select 不是原生 input：展开靠 .ant-select-selector 的 mousedown，选项靠 click
    // （照 scenes.test.tsx 的 scene-move-target 手法）。testid 挂在 .ant-select 根上。
    const selRoot = await screen.findByTestId("plans-move-target");
    fireEvent.mouseDown(selRoot.querySelector(".ant-select-selector")!);
    fireEvent.click(await screen.findByText("结算模块", { selector: ".ant-select-item-option-content" }));
    fireEvent.click(await screen.findByTestId("plans-move-ok"));
    await waitFor(() => expect(calls.filter((c) => c.method === "PATCH" && c.url.match(/\/plans\/p[12]$/))).toHaveLength(2));
    const pt = calls.filter((c) => c.method === "PATCH" && c.url.match(/\/plans\/p[12]$/));
    for (const c of pt) expect(c.body).toMatchObject({ project_id: "p1", module_set: true, module_id: "m1" });
  });

  it("权限缺位的批量项不渲染：只有 :read 时菜单里没有任何批量动作（隐藏非禁用）", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "READONLY", my_perms: ["testplan:plan:read"] } });
    mockBackend();
    await renderSettled();
    // READONLY 只有 read：无 delete/manage/execute/update → hasAnyBatch=false → 勾选了也不挂批量段
    const boxes = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type='checkbox']"));
    if (boxes.length > 0) fireEvent.click(boxes[0]);
    expect(screen.queryByTestId("plans-batch-execute")).toBeNull();
    expect(screen.queryByTestId("plans-batch-archive")).toBeNull();
    expect(screen.queryByTestId("plans-batch-move")).toBeNull();
  });
});


describe("D211 计划模块树", () => {
  // 根 m1 计数 2（直属），子 m2 计数 1：父不并入子树，钉「直属」口径。
  const TREE = { unassigned_count: 3, nodes: [{
    id: "m1", parent_id: null, name: "回归", sort: 0, plan_count: 2,
    children: [{ id: "m2", parent_id: "m1", name: "结算", sort: 0, plan_count: 1, children: [] }],
  }] };

  it("左树渲染模块名与直属计数；点模块发 module_id（整棵子树口径）、点未分组发 unassigned=true 且不带 module_id", async () => {
    mockBackend({ tree: TREE });
    await renderSettled();
    expect(screen.getByTestId("plan-module-node-m1").textContent).toContain("回归");
    expect(screen.getByTestId("plan-module-node-m1").textContent).toContain("2");
    expect(screen.getByTestId("plan-module-unassigned").textContent).toContain("3");
    // 未分组计数是树外入口的事，不混进模块节点（「未分组」不是模块）
    expect(screen.getByTestId("plan-module-node-m1").textContent).not.toContain("未分组");

    fireEvent.click(screen.getByTestId("plan-module-node-m1"));
    await waitFor(() => expect(listReqs().at(-1)!.url).toContain("module_id=m1"));
    expect(new URLSearchParams(listReqs().at(-1)!.url.split("?")[1]).get("current")).toBe("1");

    fireEvent.click(screen.getByTestId("plan-module-unassigned"));
    await waitFor(() => expect(listReqs().at(-1)!.url).toContain("unassigned=true"));
    expect(listReqs().at(-1)!.url).not.toContain("module_id=");
    // 回「全部计划」= 两个过滤键都不带
    fireEvent.click(screen.getByTestId("plan-module-all"));
    await waitFor(() => {
      const q = new URLSearchParams(listReqs().at(-1)!.url.split("?")[1]);
      expect(q.has("module_id")).toBe(false);
      expect(q.has("unassigned")).toBe(false);
    });
  });

  it("选中模块后新建计划：POST /plans body 带 module_id（默认未分组路径由既有用例逐字钉住不许多发键）", async () => {
    mockBackend({ tree: TREE });
    await renderSettled();
    fireEvent.click(screen.getByTestId("plan-module-node-m1"));
    await waitFor(() => expect(listReqs().at(-1)!.url).toContain("module_id=m1"));
    fireEvent.click(screen.getByTestId("plans-create"));
    await screen.findByTestId("plan-field-name");
    fireEvent.change(screen.getByTestId("plan-field-name"), { target: { value: "模块内新计划" } });
    fireEvent.click(screen.getByTestId("plan-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/plans"))).toBe(true));
    const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/plans"))!;
    expect(c.body).toEqual({ project_id: "p1", name: "模块内新计划", description: "",
      stage: null, planned_start: null, planned_end: null,
      actual_start: null, actual_end: null, owner_id: null, tags: [],
      automatic_status_update: false, repeat_case: false, notify_event: "none",
      module_id: "m1" });
  });

  it("新建模块：POST /plan-modules body 恰 {project_id,parent_id,name}，成功重取树；未选中模块时不摆改名/删除把手", async () => {
    mockBackend({ tree: TREE });
    await renderSettled();
    expect(screen.queryByTestId("plan-module-rename")).toBeNull();
    expect(screen.queryByTestId("plan-module-delete")).toBeNull();
    fireEvent.click(screen.getByTestId("plan-module-new"));
    const input = await screen.findByTestId("plan-module-name-input");
    fireEvent.change(input, { target: { value: "新模块" } });
    fireEvent.click(screen.getByTestId("plan-module-name-ok"));
    await waitFor(() => expect(
      calls.some((c) => c.method === "POST" && c.url.endsWith("/plan-modules"))).toBe(true));
    const req = calls.find((c) => c.method === "POST" && c.url.endsWith("/plan-modules"))!;
    expect(req.body).toEqual({ project_id: "p1", parent_id: null, name: "新模块" });
    // 首载 1 次 + 写后 1 次
    await waitFor(() => expect(
      calls.filter((c) => c.url.includes("/plan-modules/tree")).length).toBe(2));
  });

  it("READONLY：树照读（计数可见），新建/改名/删除模块都不在 DOM", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend({ tree: TREE });
    await renderSettled();
    expect(screen.getByTestId("plan-module-node-m1")).not.toBeNull();
    expect(screen.queryByTestId("plan-module-new")).toBeNull();
    fireEvent.click(screen.getByTestId("plan-module-node-m1"));
    await waitFor(() => expect(listReqs().at(-1)!.url).toContain("module_id=m1"));
    expect(screen.queryByTestId("plan-module-rename")).toBeNull();
    expect(screen.queryByTestId("plan-module-delete")).toBeNull();
  });

  // D1073：左树搜索——对位 MS TestPlanNodeTree.vue 的 search-bar（filterText）。
  // 钉三件事：① 命中子模块时连祖先一起留；② 纯本地过滤，不发列表请求；③ 无命中给清除把手。
  it("D1073 模块搜索：按名匹配保留祖先、不发请求；无命中给清除搜索，清空后原树回归", async () => {
    mockBackend({ tree: TREE });
    await renderSettled();
    const before = listReqs().length;
    const box = screen.getByTestId("plan-module-search");
    fireEvent.change(box, { target: { value: "结算" } });
    expect(screen.getByTestId("plan-module-node-m2")).not.toBeNull();
    // 祖先 m1 的名字不含关键词，但仍是匹配行的挂载点，必须留下
    expect(screen.getByTestId("plan-module-node-m1")).not.toBeNull();
    expect(listReqs().length).toBe(before); // 本地过滤：一条新请求都没有
    expect(screen.getByTestId("plan-module-node-m1").textContent).toContain("2"); // 计数仍是树的原值
    // 无命中：清掉树、挂 filtered 空态与清除把手（不是「还没有模块」的空项目话术）
    fireEvent.change(box, { target: { value: "不存在" } });
    expect(screen.queryByTestId("plan-module-node-m1")).toBeNull();
    expect(screen.getByText("没有匹配的模块")).not.toBeNull();
    fireEvent.click(screen.getByTestId("plan-module-search-clear"));
    expect(screen.getByTestId("plan-module-node-m1")).not.toBeNull();
    expect(screen.queryByText("没有匹配的模块")).toBeNull();
    expect((box as HTMLInputElement).value).toBe("");
  });
});

describe("D212 计划列表高级搜索 / 列设置", () => {
  const sentFilter = (c: { url: string }) => {
    const raw = new URL(c.url, "http://x").searchParams.get("filter");
    return raw === null ? null : JSON.parse(raw);
  };

  it("空条件不拼 filter；应用「名称包含 结算」后下一次列表请求带条件 JSON", async () => {
    mockBackend();
    await renderSettled();
    expect(sentFilter(listReqs()[0])).toBeNull();
    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const row = await within(panel).findByTestId("lt-cond-row");
    fireEvent.change(within(row).getByTestId("lt-val-text"), { target: { value: "结算" } });
    fireEvent.click(within(panel).getByTestId("lt-apply"));
    await waitFor(() => expect(listReqs()).toHaveLength(2));
    expect(sentFilter(listReqs()[1])).toEqual({
      search_mode: "AND",
      conditions: [{ field: "name", operator: "CONTAINS", value: "结算" }],
    });
  });

  it("列设置勾掉「描述」只藏那一列（其余表头原样）", async () => {
    localStorage.clear(); // 演「从没设过偏好」：首屏按列定义上的 defaultHidden 收（§7 的 8 格）
    mockBackend();
    await renderSettled();
    const thead = () => document.querySelector(".ant-table-thead")?.textContent ?? "";
    // R2 D829：默认列集对齐线上 MS 计划列表（名称/状态/测试阶段/测试进度/所属项目）。
    expect(thead()).not.toContain("描述");
    expect(thead()).toContain("测试阶段");
    expect(thead()).toContain("测试进度");
    expect(thead()).toContain("所属项目");
    expect(thead()).not.toContain("通过率");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    expect(labels).toEqual(["名称", "状态", "测试阶段", "测试进度", "所属项目", "所属模块", "计划开始", "计划结束",
      "实际开始", "实际结束", "标签", "定时任务", "通过率", "创建人", "功能用例数", "接口用例数", "场景用例数",
      "UI 场景用例数", "性能用例数", "责任人", "描述", "用例数", "归档", "创建时间", "更新时间", "手动状态"]);
    // 面板与表头必须同步动两次（勾上→出现、再勾掉→消失）：只改一边就是「面板能勾、
    // 表头不动」的假把手，而 defaultHidden 的清单与列定义正是最容易漂移的一对。
    fireEvent.click(boxes[labels.indexOf("描述")]);
    await waitFor(() => expect(thead()).toContain("描述"));
    expect(thead()).toContain("测试阶段");
    fireEvent.click(boxes[labels.indexOf("描述")]);
    await waitFor(() => expect(thead()).not.toContain("描述"));
    expect(thead()).toContain("测试阶段");
  });
});

describe("行渲染（只画后端答过的问题）", () => {
  it("name/描述/归档/时间从 payload 来；时间走 fmtTime（+08:00 → 上海墙钟，缺 →「—」）", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(shownPlanRows()).toEqual(["p1", "p2"]));
    expect(screen.getByTestId("plans-row-p1").textContent).toBe("结算回归");
    expect(screen.getByTestId("plans-row-p2").textContent).toBe("老计划");
    const tags = screen.getAllByTestId("plans-archived-tag").map((n) => n.textContent);
    expect(tags).toEqual(["未归档", "已归档"]);
    // 时间列按行重复出现（p1 行在前）：正对照 + 缺值分支各钉一次
    const created = screen.getAllByTestId("plans-created").map((n) => n.textContent);
    expect(created).toEqual(["2026-11-20 10:30:00", "—"]); // +08:00 ISO → 上海墙钟（slice 变异会红）
    expect(screen.getAllByTestId("plans-updated").map((n) => n.textContent)).toEqual(["—", "—"]);
    // 页面契约（nav.spec 同源）：page-plans + 面包屑尾节点（标题不再画在本页）
    expect(screen.getByTestId("page-plans")).not.toBeNull();
    expect(usePageMeta.getState().meta?.title).toBe("测试计划");
  });

  it("行名**是链接且点了真导航**：/plans/:id 已由 6b 落地，⑬ 随路由同批翻（6a 防的弹回工作台已不存在）", async () => {
    // 依据：app.tsx 的 `{path:"plans/:id"}` 真路由已落地——catch-all 弹回工作台的前提消失，
    // 名称列（plans.tsx 名称列注释）与这条断言在同一个改动里翻面，两头不许只改一边。
    // 这里用 Routes 装一个探针页：断「点了之后屏幕上真换成 /plans/p1 对应的页面」。
    mockBackend();
    render(
      <MemoryRouter initialEntries={["/plans"]}>
        <Routes>
          <Route path="/plans" element={<PlansPage />} />
          <Route path="/plans/:id" element={<div data-testid="detail-probe">详情探针</div>} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(shownPlanRows()).toEqual(["p1", "p2"]));
    const cell = screen.getByTestId("plans-row-p1");
    expect(cell.tagName).toBe("A"); // 是链接（6a 钉的是 not.toBe("A")，翻转要断得同样死）
    fireEvent.click(cell);
    await waitFor(() => expect(screen.getByTestId("detail-probe")).not.toBeNull());
  });

  it("D1070 查看报告：圆形在、点了真导航到 /plans/:id?tab=reports（计划详情的报告页签）", async () => {
    function LocProbe() {
      const loc = useLocation();
      return <div data-testid="detail-probe">{loc.pathname + loc.search}</div>;
    }
    mockBackend();
    render(
      <MemoryRouter initialEntries={["/plans"]}>
        <Routes>
          <Route path="/plans" element={<PlansPage />} />
          <Route path="/plans/:id" element={<LocProbe />} />
        </Routes>
      </MemoryRouter>,
    );
    await waitFor(() => expect(shownPlanRows()).toEqual(["p1", "p2"]));
    expect(screen.getByTestId("plans-report-p1").getAttribute("aria-label")).toBe("查看报告");
    fireEvent.click(screen.getByTestId("plans-report-p1"));
    await waitFor(() => expect(screen.getByTestId("detail-probe").textContent)
      .toBe("/plans/p1?tab=reports"));
  });

  it("展示态来自**一次批量摘要**：一页一次 /plan-status-batch，不逐行拉 /status（D275）", async () => {
    mockBackend();
    await renderSettled();
    const table = screen.getByTestId("plans-table").textContent ?? "";
    expect(table).toContain("进行中");
    expect(table).toContain("已归档");
    // 行内展示态与用例规模都必须来自摘要（数字 3/2 是桩里的确定值，画 0 会露馅）
    expect(screen.getByTestId("plans-cases-p1").textContent).toContain("3");
    expect(screen.getByTestId("plans-cases-p1").textContent).toContain("接口 2");
    expect(screen.getByTestId("plans-passrate-p1").textContent).toContain("67%");
    // 逐行 /plans/{id}/status 一次都不许发；批量端点恰好一次且 plan_ids 就是当前页
    expect(calls.some((c) => /\/plans\/[^/?]+\/status/.test(c.url))).toBe(false);
    const batch = calls.filter((c) => c.url.endsWith("/plan-status-batch"));
    expect(batch).toHaveLength(1);
    expect(batch[0].body).toEqual({ project_id: "p1", plan_ids: ["p1", "p2"] });
  });

  it("批量摘要失败：现算列画「—」+ 提示条，绝不把「没取到」画成 0", async () => {
    mockBackend({ summaryFail: true });
    await renderSettled();
    // 列表行仍在（失败只影响摘要那一批）
    expect(shownPlanRows()).toEqual(["p1", "p2"]);
    expect(screen.getByTestId("plans-summary-error").textContent).toContain("取数失败");
    expect(screen.getByTestId("plans-cases-p1").textContent).toBe("—");
    expect(screen.getByTestId("plans-passrate-p1").textContent).toBe("—");
    expect(screen.getByTestId("plans-status-p1").textContent).toBe("—");
  });
});

describe("展示态词表纯函数（R112：词表外渲染原文）", () => {
  it("四态有中文文案；词表外值原样 + default 色，绝不回落友好标签", () => {
    expect(planDisplayMeta("not_started")).toEqual({ label: "未开始", color: "default" });
    expect(planDisplayMeta("completed")).toEqual({ label: "已完成", color: "green" });
    expect(planDisplayMeta("in_progress")).toEqual({ label: "进行中", color: "processing" });
    expect(planDisplayMeta("archived")).toEqual({ label: "已归档", color: "default" });
    // 后端哪天加第五态而词表没跟上：画原文（生码），不画「进行中」（撒谎）。
    expect(planDisplayMeta("awaiting_approval")).toEqual({ label: "awaiting_approval", color: "default" });
  });
});

describe("新建 / 编辑（断 body JSON 本体，不钉「发过请求」）", () => {
  it("新建：POST /plans 的 body 字段名与 PlanCreateIn 完全一致，成功后重拉列表", async () => {
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plans-create")).not.toBeNull());
    const before = listReqs().length;
    fireEvent.click(screen.getByTestId("plans-create"));
    await screen.findByTestId("plan-field-name");
    fireEvent.change(screen.getByTestId("plan-field-name"), { target: { value: "结算回归 v2" } });
    fireEvent.change(screen.getByTestId("plan-field-description"), { target: { value: "跨期" } });
    fireEvent.click(screen.getByTestId("plan-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/plans"))).toBe(true));
    const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/plans"))!;
    expect(c.body).toEqual({ project_id: "p1", name: "结算回归 v2", description: "跨期",
      stage: null, planned_start: null, planned_end: null,
      actual_start: null, actual_end: null, owner_id: null, tags: [],
      automatic_status_update: false, repeat_case: false,
      // S-7：三值档整单提交（缺省 = 后端的 none）。这一键必须在：只在用户动过才发的话，
      // 「从每次执行后调回不通知」就发不出去（后端的 None = 本次不改）。
      notify_event: "none" });
    await waitFor(() => expect(listReqs().length).toBeGreaterThan(before)); // 重拉，不本地插行
  });

  it("编辑：预填原样回传——PATCH body 逐字段 {project_id,name,description}（回填断了会把描述静默洗没）", async () => {
    mockBackend();
    renderPage();
    fireEvent.click(await screen.findByTestId("plans-edit-p1"));
    const nameEl = await screen.findByTestId("plan-field-name");
    // 正对照：回填真的发生（值来自行数据），否则「保存洗掉描述」的变异在这先红
    expect((nameEl as HTMLInputElement).value).toBe("结算回归");
    expect((screen.getByTestId("plan-field-description") as HTMLTextAreaElement).value).toBe("覆盖结算主链路");
    fireEvent.change(nameEl, { target: { value: "结算回归 v2" } });
    fireEvent.click(screen.getByTestId("plan-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const c = calls.find((x) => x.method === "PATCH")!;
    expect(c.url).toContain("/plans/p1");
    expect(c.body).toEqual({ project_id: "p1", name: "结算回归 v2", description: "覆盖结算主链路",
      stage: null, planned_start: null, planned_end: null,
      actual_start: null, actual_end: null, owner_id: null, tags: [],
      automatic_status_update: false, repeat_case: false,
      // S-7：行数据没带 notify_event（桩里的 plan() 没这一键）⇒ 回填按后端默认档 none 显示，
      // PATCH 把它原样发回去 = 「这一档没动」。发的是 "none" 而不是不发这一键，
      // 因为「关掉」这个动作本身就长得像「显式发 none」。
      notify_event: "none",
      stage_set: true, planned_start_set: true, planned_end_set: true,
      actual_start_set: true, actual_end_set: true, owner_set: true });
  });

  it("D279 阶段/起止/责任人：列表按行显示，编辑预填，清空后 PATCH 显式发 null + *_set", async () => {
    mockBackend({
      fixedItems: [plan("p1", {
        stage: "系统测试",
        planned_start: "2026-11-20T10:30:00+08:00",
        planned_end: "2026-11-21T10:30:00+08:00",
        actual_start: null, actual_end: null,
        owner_id: "u9", owner_name: "李四",
      })],
      fixedTotal: 1,
      members: [{ id: "m1", project_id: "p1", user_id: "u9", role_code: "MEMBER",
        account: "lisi", name: "李四" }],
    });
    renderPage();
    // 列表列：阶段/责任人来自行数据，未填的两个时刻画「—」
    expect((await screen.findByTestId("plans-stage")).textContent).toBe("系统测试");
    expect(screen.getByTestId("plans-owner").textContent).toBe("李四");
    expect(screen.getAllByTestId("plans-actual-start").map((n) => n.textContent)).toEqual(["—"]);
    // 编辑：预填回行值；清空阶段再保存
    fireEvent.click(screen.getByTestId("plans-edit-p1"));
    const stageEl = await screen.findByTestId("plan-field-stage");
    expect((stageEl as HTMLInputElement).value).toBe("系统测试");
    fireEvent.change(stageEl, { target: { value: "" } });
    fireEvent.click(screen.getByTestId("plan-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = calls.find((c) => c.method === "PATCH")!.body as Record<string, unknown>;
    expect(body.stage).toBeNull();               // 清空必须发 null，不能被当成「不改」
    expect(body.owner_id).toBe("u9");             // 责任人原样回传
    expect(body.stage_set).toBe(true);            // 六枚哨兵全带 = 表单是全量语义
    expect(body.planned_start_set).toBe(true);
    expect(body.owner_set).toBe(true);
    expect(new Date(body.planned_start as string).getTime())
      .toBe(new Date("2026-11-20T10:30:00+08:00").getTime()); // 计划开始按 ISO 回传
    // M-5：这一页的整单 PATCH **永远不许带上资源池那一格**（前端半截的锁）。
    // 为什么必须有这一条：`resource_pool_id` 走的是显式哨兵语义 —— 后端只认
    // `resource_pool_set`（同 `module_id`/`module_set`），而本表单**没有**这一栏，
    // 于是「不发」= 「这次不改」。这个弹窗一旦顺手把 `resource_pool_id: null` 带上去
    // （或带上表单里根本没有的 `resource_pool_set: true`），后端就会把那个计划的池**清空**，
    // 而且回 200 —— 用户只是改了个名字，他的计划就不跑在原来那个池上了。
    // 后端那半截由 `backend/tests/test_r6_plan_exec_config.py` 的 **F2 腿**钉
    // （「整单 PATCH 不带 resource_pool_set ⇒ 池原样还在」）；这一条是它的镜像：
    // 前端确实没发。两边都钉才闭合 —— 只钉后端 = 前端哪天补一个键就静默失效，
    // 只钉前端 = 后端哨兵退化也没人知道。
    // 为什么用 `Object.keys(...).not.toContain` 而不是靠上面的比对：本文件上面那条编辑腿
    // （「编辑：预填原样回传」）用的是全键 `toEqual`，多塞一个键它**会**红，但失败信息是
    // 「对象不等」而不是「你把池带上了」；这条逐键断言的腿则是**完全挡不住**。
    expect(Object.keys(body)).not.toContain("resource_pool_set");
    expect(Object.keys(body)).not.toContain("resource_pool_id");
  });

  it("S-7 执行完通知：默认选中「不通知」，选到「每次执行后」后 body 带 notify_event=always", async () => {
    // 这条钉三件互相独立的事：① 默认档 = 后端的 none（存量行为，写错就等于替所有老计划开功能）；
    // ② 选档位真的进了 body（漏发的话后端永远按 none 建，界面是个假门）；
    // ③ 三档的 value 与后端词表一致（写成 on_fail 之类会被后端 422 拒，而报错的是保存那一刻）。
    mockBackend();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plans-create")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plans-create"));
    await screen.findByTestId("plan-field-name");
    const group = screen.getByTestId("plan-field-notify-event");
    const radios = Array.from(group.querySelectorAll("input[type=radio]")) as HTMLInputElement[];
    expect(radios).toHaveLength(3); // 三档，不是布尔开关
    expect(radios.find((r) => r.checked)?.value).toBe("none"); // 默认不通知
    fireEvent.change(screen.getByTestId("plan-field-name"), { target: { value: "每晚回归" } });
    const always = radios.find((r) => r.value === "always");
    expect(always).toBeTruthy();
    fireEvent.click(always as HTMLInputElement);
    fireEvent.click(screen.getByTestId("plan-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/plans"))).toBe(true));
    const body = calls.find((x) => x.method === "POST" && x.url.endsWith("/plans"))!
      .body as Record<string, unknown>;
    expect(body.notify_event).toBe("always");
  });

  it("S-7 执行完通知：编辑预填已存的档，调回「不通知」要发得出 none", async () => {
    // 关掉必须发得出去：后端把 notify_event=null 读成「本次不改」，所以「只在用户动过才发」
    // 这种写法会让这个开关只能开不能关（那才是这条用例真正防的东西）。
    mockBackend({
      fixedItems: [plan("p1", { name: "结算回归", notify_event: "always" })],
      fixedTotal: 1,
    });
    renderPage();
    fireEvent.click(await screen.findByTestId("plans-edit-p1"));
    const group = await screen.findByTestId("plan-field-notify-event");
    const radios = Array.from(group.querySelectorAll("input[type=radio]")) as HTMLInputElement[];
    expect(radios.find((r) => r.checked)?.value).toBe("always"); // 回填自行数据
    fireEvent.click(radios.find((r) => r.value === "none") as HTMLInputElement);
    fireEvent.click(screen.getByTestId("plan-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = calls.find((x) => x.method === "PATCH")!.body as Record<string, unknown>;
    expect(body.notify_event).toBe("none");
  });

  it("后端 409 的 message 逐字节进 Alert（原话回显不翻译），弹窗留着可改可重试", async () => {
    mockBackend({ createFail: true });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plans-create")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plans-create"));
    await screen.findByTestId("plan-field-name");
    fireEvent.change(screen.getByTestId("plan-field-name"), { target: { value: "结算回归" } });
    fireEvent.click(screen.getByTestId("plan-save"));
    const alert = await screen.findByTestId("plan-save-error");
    expect(alert.className).toContain("ant-alert-error");
    expect(screen.getByTestId("plan-save-error-text").textContent).toBe(BACKEND_RAW); // toBe：翻译必红
    expect(screen.getByTestId("plan-field-name")).not.toBeNull(); // 失败不关窗，可改完重试
  });
});

describe("归档 / 删除（终态与级联都是后端口径，按钮只按权限位出现）", () => {
  it("D1070 归档移出列表 ⋯：菜单里只有定时任务与删除（批量归档与详情页把手仍在）", async () => {
    mockBackend();
    renderPage();
    await openRowMenu(0, "plans-remove-p1");
    expect(screen.queryByTestId("plans-archive-p1")).toBeNull();
    expect(screen.getByTestId("plans-schedule-p1")).not.toBeNull();
    const menu = screen.getByTestId("plans-remove-p1").closest("[role=menu]")
      ?? screen.getByTestId("plans-remove-p1").closest(".ant-dropdown-menu");
    expect([...menu!.querySelectorAll(".ant-dropdown-menu-item")].map((n) => (n.textContent ?? "").trim()))
      .toEqual(["定时任务", "删除"]);
  });

  it("删除：DELETE 带 JSON body {project_id}（后端从 body 读）；行下桌", async () => {
    mockBackend();
    renderPage();
    await openRowMenu(0, "plans-remove-p1");
    fireEvent.click(screen.getByTestId("plans-remove-p1"));
    fireEvent.click(await screen.findByTestId("plans-delete-ok"));
    await waitFor(() => expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/plans/p1"))).toBe(true));
    const c = calls.find((x) => x.method === "DELETE")!;
    expect(c.body).toEqual({ project_id: "p1" }); // 只断「发过 DELETE」= 没断 body
    await waitFor(() => expect(shownPlanRows()).toEqual(["p2"]));
  });
});

describe("页码分页：current / total 的线上形状", () => {
  it("total=137 → 「共 137 条」（行数 2 ≠ 总数）；每条请求 current=1&size=50，任何一条不带 cursor", async () => {
    mockBackend({ paged: PAGED });
    renderPage();
    await waitFor(() => expect(shownPlanRows()).toEqual(["p1", "p2"]));
    expect(pager().textContent).toContain("共 137 条");
    expect(listReqs().length).toBeGreaterThan(0); // 正对照
    for (const c of listReqs()) {
      const q = new URLSearchParams(c.url.slice(c.url.indexOf("?") + 1));
      expect(q.get("current")).toBe("1");
      expect(q.get("size")).toBe("50");
    }
    expect(listReqs().some((c) => c.url.includes("cursor="))).toBe(false);
  });

  it("响应没有 total 键 → 分页器整块不渲染，不挂假「共 0 条」；行照渲染", async () => {
    mockBackend();
    await renderSettled(); // 默认响应无 total 键
    expect(screen.queryByTestId("list-pager")).toBeNull();
    expect(shownPlanRows().length).toBeGreaterThan(0);
  });

  it("点第 3 页：恰好一条 current=3 请求（无 cursor），行是替换不是追加，高亮跟到 3", async () => {
    mockBackend({ paged: PAGED });
    renderPage();
    await waitFor(() => expect(shownPlanRows()).toEqual(["p1", "p2"]));
    const before = listReqs().length;
    clickPage(3);
    await waitFor(() => expect(listReqs().length).toBe(before + 1));
    const q = new URLSearchParams(listReqs().at(-1)!.url.slice(listReqs().at(-1)!.url.indexOf("?") + 1));
    expect(q.get("current")).toBe("3");
    expect(q.has("cursor")).toBe(false);
    await waitFor(() => expect(shownPlanRows()).toEqual(["p5", "p6"])); // append 变异这里是 6 行
    expect(pager().querySelector(".ant-pagination-item-3.ant-pagination-item-active")).toBeTruthy();
    expect(listReqs().length).toBe(before + 1); // 迟到的重置请求也要抓到
  });

  it("停在第 3 页换 100/页 → 线上一条 size=100&current=1（换档位必回第 1 页）", async () => {
    mockBackend({ paged: PAGED });
    renderPage();
    await waitFor(() => expect(shownPlanRows()).toEqual(["p1", "p2"]));
    const atPage3 = listReqs().length;
    clickPage(3);
    await waitFor(() => expect(listReqs().length).toBe(atPage3 + 1));
    const landed = new URLSearchParams(listReqs().at(-1)!.url.slice(listReqs().at(-1)!.url.indexOf("?") + 1));
    expect(landed.get("current")).toBe("3"); // 正对照：换档位前确实停在第 3 页
    const before = listReqs().length;
    await pickPagerSize("100");
    await waitFor(() => expect(listReqs().length).toBe(before + 1));
    const q = new URLSearchParams(listReqs().at(-1)!.url.slice(listReqs().at(-1)!.url.indexOf("?") + 1));
    expect(q.get("size")).toBe("100");
    expect(q.get("current")).toBe("1");
  });

  it("停在第 3 页点刷新 → 重发的是 current=3，不回第 1 页", async () => {
    mockBackend({ paged: PAGED });
    renderPage();
    await waitFor(() => expect(shownPlanRows()).toEqual(["p1", "p2"]));
    clickPage(3);
    await waitFor(() => expect(listReqs().at(-1)!.url).toContain("current=3"));
    const before = listReqs().length;
    fireEvent.click(screen.getByTestId("plans-reload"));
    await waitFor(() => expect(listReqs().length).toBe(before + 1));
    const q = new URLSearchParams(listReqs().at(-1)!.url.slice(listReqs().at(-1)!.url.indexOf("?") + 1));
    expect(q.get("current")).toBe("3");
    expect(pager().querySelector(".ant-pagination-item-3.ant-pagination-item-active")).toBeTruthy();
  });

  it("取数失败不留谎脚注：先「共 137 条」，刷新失败后分页器整块消失、行清零", async () => {
    mockBackend({ paged: PAGED, listFailAfterFirst: true });
    renderPage();
    await waitFor(() => expect(pager().textContent).toContain("共 137 条"));
    fireEvent.click(screen.getByTestId("plans-reload"));
    await waitFor(() => expect(screen.getByTestId("plans-load-error")).not.toBeNull());
    await waitFor(() => expect(shownPlanRows()).toEqual([]));
    expect(screen.queryByTestId("list-pager")).toBeNull();
    expect(screen.queryByText("共 137 条")).toBeNull();
  });
});

describe("失败与空态（空态文案不许指向不在 DOM 的按钮）", () => {
  it("首载 503：非 closable 错误条 + 后端原话；行清零；不出现「还没有计划」这种把失败演成空", async () => {
    mockBackend({ listFailOnce: true });
    renderPage();
    const alert = await screen.findByTestId("plans-load-error");
    expect(alert.textContent).toContain("测试计划列表加载失败");
    expect(alert.textContent).toContain("计划服务暂不可用：DB 连接超时"); // 原话进 description
    expect(alert.querySelector(".ant-alert-close-icon")).toBeNull(); // × = 消证按钮，不许有
    expect(shownPlanRows()).toEqual([]);
    await waitFor(() => expect(screen.queryByText(/还没有计划/)).toBeNull());
  });

  it("空表两分支：无 :create 说「你没有新建权限」且新建不在 DOM；有 :create 才给把手；total=0 大方说「共 0 条」", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend({ fixedItems: [], fixedTotal: 0 });
    renderPage();
    await waitFor(() => expect(screen.getByText("共 0 条")).not.toBeNull());
    await waitFor(() => expect(screen.getByText(/还没有计划（你没有新建权限）/)).not.toBeNull());
    expect(screen.queryByTestId("plans-create")).toBeNull();
    // 无建权的人也不该在空态里摸到一枚建不动的钮（不是置灰版假门）
    expect(screen.queryByTestId("plans-create-empty")).toBeNull();
  });

  // D417 改口径：原先「指路右上角」由「那句话 + 那枚钮真在 DOM」两条腿钉。现在把手
  // 直接搬进空态，判据升级成「把手点得开那个弹窗」——指路句改成动作，测试也跟着测动作。
  it("空表（有新建权限）：空态自带「新建计划」，点它真开弹窗（不是指路句）", async () => {
    mockBackend({ fixedItems: [], fixedTotal: 0 });
    renderPage();
    await waitFor(() => expect(screen.getByText("还没有计划")).not.toBeNull());
    expect(document.body.textContent).not.toContain("点右上角新建");
    fireEvent.click(screen.getByTestId("plans-create-empty"));
    await screen.findByTestId("plan-field-name");
  });

  // 被筛空 ≠ 真没有：条件挡出 0 条时空态说「筛选」并递「清除筛选」，
  // 且清除真把条件摘干净（请求里不再带该条件，空态回到「还没有计划」）。
  it("被筛选挡出的空表：空态说筛选、递清除，清除后请求不再带条件", async () => {
    mockBackend({ fixedItems: [], fixedTotal: 0 });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("plans-create")).not.toBeNull());
    fireEvent.click(screen.getByTestId("plans-followed-only"));
    await waitFor(() => expect(listReqs().at(-1)!.url).toContain("followed_by_me=true"));
    await waitFor(() => expect(screen.getByText(/当前筛选下没有计划/)).not.toBeNull());
    expect(screen.queryByText(/还没有计划/)).toBeNull();
    expect(screen.queryByTestId("plans-create-empty")).toBeNull();
    fireEvent.click(screen.getByTestId("plans-empty-clear"));
    await waitFor(() => expect(screen.getByText("还没有计划")).not.toBeNull());
    await waitFor(() => expect(listReqs().at(-1)!.url).not.toContain("followed_by_me"));
  });
});

describe("D231 计划关注（视图轴 + 星标）", () => {
  it("① 星标吃列表行的 followed；点星按当前态选 follow/unfollow，回执只改这一行", async () => {
    mockBackend({
      fixedItems: [
        plan("p1", { name: "甲计划", followed: true }),
        plan("p2", { name: "乙计划", followed: false }),
      ],
      fixedTotal: 2,
    });
    await renderSettled();
    expect(screen.getByTestId("plans-follow-p1").getAttribute("data-followed")).toBe("true");
    expect(screen.getByTestId("plans-follow-p2").getAttribute("data-followed")).toBe("false");

    fireEvent.click(screen.getByTestId("plans-follow-p2"));
    await waitFor(() => expect(calls.some(
      (c) => c.url === "/api/v1/plans/p2/follow" && c.method === "POST")).toBe(true));
    expect(calls.find((c) => c.url === "/api/v1/plans/p2/follow")!.body)
      .toEqual({ project_id: "p1" });
    // 回执 following=true → 只改 p2；p1 的星标不受影响（不是整表重取/整表重算）。
    await waitFor(() => expect(screen.getByTestId("plans-follow-p2")
      .getAttribute("data-followed")).toBe("true"));
    expect(screen.getByTestId("plans-follow-p1").getAttribute("data-followed")).toBe("true");

    fireEvent.click(screen.getByTestId("plans-follow-p1"));
    await waitFor(() => expect(screen.getByTestId("plans-follow-p1")
      .getAttribute("data-followed")).toBe("false"));
    expect(calls.some((c) => c.url === "/api/v1/plans/p1/unfollow" && c.method === "POST")).toBe(true);
  });

  it("② 「我关注的」是后端筛：带 followed_by_me=true 且回第 1 页；关掉后不再带这个键", async () => {
    mockBackend();
    await renderSettled();
    expect(listReqs().some((c) => c.url.includes("followed_by_me"))).toBe(false);

    fireEvent.click(screen.getByTestId("plans-followed-only"));
    await waitFor(() => expect(listReqs().some(
      (c) => c.url.includes("followed_by_me=true"))).toBe(true));
    expect(listReqs().at(-1)!.url).toContain("current=1");

    fireEvent.click(screen.getByTestId("plans-followed-only"));
    await waitFor(() => expect(listReqs().at(-1)!.url).not.toContain("followed_by_me"));
  });

  it("③ READONLY：星标不渲染（关注是写位 :update），筛选开关是读行为照常在场", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend({ fixedItems: [plan("p1", { followed: true })], fixedTotal: 1 });
    await renderSettled();
    expect(screen.queryByTestId("plans-follow-p1")).toBeNull();
    expect(screen.getByTestId("plans-followed-only")).not.toBeNull();
  });
});

// ── D285 计划标签：列渲染 / 精确筛选下推 / 新建与编辑带标签 ─────────────────────
describe("D285 计划标签", () => {
  /** rc-select 的 tags 输入：改搜索框现值后按 Enter 收标签（keyDown+keyUp 一对）。 */
  async function addTag(testid: string, value: string): Promise<void> {
    const input = screen.getByTestId(testid).querySelector("input")!;
    fireEvent.change(input, { target: { value } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    fireEvent.keyUp(input, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(screen.getByTestId(testid).textContent).toContain(value));
  }

  it("标签列最多两枚 +「+N」，无标签画「—」", async () => {
    mockBackend({
      fixedItems: [
        plan("p1", { tags: ["回归", "核心", "冒烟"] }),
        plan("p2", { name: "老计划", archived: true, tags: [] }),
      ],
      fixedTotal: 2,
    });
    await renderSettled();
    const c1 = screen.getByTestId("plans-tags-p1");
    expect(c1.textContent).toContain("回归");
    expect(c1.textContent).toContain("核心");
    expect(c1.textContent).toContain("+1");
    expect(c1.textContent).not.toContain("冒烟");
    expect(screen.getByTestId("plans-tags-p2").textContent).toBe("—");
  });

  it("标签筛选回车 → 列表请求带 tag（trim 后上线）并回第 1 页", async () => {
    mockBackend();
    await renderSettled();
    expect(listReqs().at(-1)!.url).not.toContain("tag=");
    const input = screen.getByTestId("plans-tags-filter");
    fireEvent.change(input, { target: { value: "  回归  " } });
    fireEvent.keyDown(input, { key: "Enter", code: "Enter", keyCode: 13, which: 13 });
    fireEvent.keyUp(input, { key: "Enter", code: "Enter" });
    await waitFor(() => expect(listReqs().some((c) => c.url.includes("tag="))).toBe(true));
    const last = listReqs().at(-1)!.url;
    expect(new URLSearchParams(last.slice(last.indexOf("?") + 1)).get("tag")).toBe("回归");
    expect(last).toContain("current=1");
  });

  it("新建时录入标签 → POST body 带 tags", async () => {
    mockBackend();
    await renderSettled();
    fireEvent.click(screen.getByTestId("plans-create"));
    await screen.findByTestId("plan-field-name");
    fireEvent.change(screen.getByTestId("plan-field-name"), { target: { value: "带标签计划" } });
    await addTag("plan-field-tags", "回归");
    fireEvent.click(screen.getByTestId("plan-save"));
    await waitFor(() => expect(calls.some(
      (c) => c.method === "POST" && c.url.endsWith("/plans"))).toBe(true));
    const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/plans"))!;
    expect((c.body as Record<string, unknown>).tags).toEqual(["回归"]);
  });

  it("编辑预填标签并整单回传 → PATCH body.tags 是完整数组", async () => {
    mockBackend({ fixedItems: [plan("p1", { tags: ["旧标签"] })], fixedTotal: 1 });
    await renderSettled();
    fireEvent.click(screen.getByTestId("plans-edit-p1"));
    await screen.findByTestId("plan-field-tags");
    expect(screen.getByTestId("plan-field-tags").textContent).toContain("旧标签");
    await addTag("plan-field-tags", "新标签");
    fireEvent.click(screen.getByTestId("plan-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = calls.find((x) => x.method === "PATCH")!.body as Record<string, unknown>;
    expect(body.tags).toEqual(["旧标签", "新标签"]);
  });
});

// ── D395：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）────────────────
// 205 条 = 两页拉取（200 + 5）。桩要按 size/current 真切片——否则「全选」与
// 「只选当前页」拿到同一批行，测试就分不出两种模式。
function mockManyPlans(total: number): void {
  const all = Array.from({ length: total }, (_, i) =>
    plan("p" + (i + 1), i === 0 ? { name: "结算回归" } : { name: "计划" + (i + 1) }));
  const base = global.fetch;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (/\/plans\?/.test(url) && method === "GET") {
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const size = Number(q.get("size") ?? 50);
      const cur = Number(q.get("current") ?? 1);
      const items = all.slice((cur - 1) * size, cur * size);
      calls.push({ url, method, body: undefined });
      return {
        ok: true, status: 200,
        json: async () => JSON.parse(JSON.stringify({ items, next_cursor: null, total: all.length })),
      } as unknown as Response;
    }
    return base(input as RequestInfo | URL, init);
  }) as unknown as typeof fetch;
}

const size200PlanCalls = (): number => calls.filter((c) =>
  c.method === "GET" && /\/plans\?/.test(c.url) && new URLSearchParams(
    c.url.slice(c.url.indexOf("?") + 1)).get("size") === "200").length;

describe("D395 表头全选范围", () => {
  it("选择所有数据：按 200/页翻页拉全量，批量删除带全部 205 个 id", async () => {
    mockBackend();
    mockManyPlans(205);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 205 条"));

    fireEvent.click(screen.getByTestId("plan-sel-scope"));
    await waitFor(() => expect(screen.getByTestId("plan-sel-menu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("plan-sel-menu")).getByText("选择所有数据（共 205 条）"));
    // 全选要先按 200/页把 205 条拉回来（异步）：等行复选框落成勾上再展开菜单，
    // 否则会点早一步、菜单里还没有批量段。
    await waitFor(() => {
      const boxes = Array.from(document.querySelectorAll(".ant-table-tbody input[type=checkbox]")) as HTMLInputElement[];
      expect(boxes.length > 0 && boxes.every((b) => b.checked)).toBe(true);
    });
    expect((await openBatchMenu()).textContent).toContain("批量处理（选中 205 项）");
    expect(size200PlanCalls()).toBe(2); // 200 + 5 两页

    fireEvent.click(screen.getByTestId("plans-batch-delete"));
    // 静态 Modal.confirm 挂在 body，上一条用例的确认框可能残留：按标题圈住本次这张，
    // 否则点到的是旧闭包里那 2 个 id（实测断言因此读到 2 而不是 205）。
    const titles = await screen.findAllByText("删除选中的 205 个计划？");
    fireEvent.click(within(titles.at(-1)!.closest(".ant-modal") as HTMLElement)
      .getByTestId("plans-batch-delete-ok"));
    await waitFor(() => {
      const cs = calls.filter((x) => x.method === "POST" && x.url.endsWith("/plans/batch-delete"));
      expect(cs.map((c) => (c.body as { plan_ids: string[] }).plan_ids.length)).toEqual([205]);
    });
  });

  it("选择可见数据：只勾当前页 50 条，不发 size=200 的翻页请求", async () => {
    mockBackend();
    mockManyPlans(205);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 205 条"));
    const before = size200PlanCalls();

    fireEvent.click(screen.getByTestId("plan-sel-scope"));
    await waitFor(() => expect(screen.getByTestId("plan-sel-menu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("plan-sel-menu")).getByText("选择可见数据（共 50 条）"));
    await waitFor(() => {
      const boxes = Array.from(document.querySelectorAll(".ant-table-tbody input[type=checkbox]")) as HTMLInputElement[];
      expect(boxes.length > 0 && boxes.every((b) => b.checked)).toBe(true);
    });
    expect((await openBatchMenu()).textContent).toContain("批量处理（选中 50 项）");
    expect(size200PlanCalls()).toBe(before);
  });
});

// D563：计划行内「定时任务」入口——与定时任务管理页、压测用例页共用 ui/ScheduleTaskDrawer.tsx
// （lockedSubject 形态：主体类型 plan 与对象定死，候选由抽屉自拉单份）。
describe("plans 行内定时任务入口（D563）", () => {
  function mockWithSchedule() {
    const base = global.fetch;
    mockBackend();
    // 覆盖 fetch：在兜底前插 /envs、/notify-channels、POST /schedule-tasks 三条。
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      calls.push({ url, method, body });
      const resp = (status: number, json: unknown) => ({
        ok: status < 400, status,
        json: async () => JSON.parse(JSON.stringify(json)) as unknown,
      }) as unknown as Response;
      if (url.includes("/envs?") && method === "GET") {
        return resp(200, { items: [{ id: "env-1", name: "本地", project_id: "p1" }], next_cursor: null, total: 1 });
      }
      if (url.includes("/notify-channels?") && method === "GET") {
        return resp(200, { items: [{ id: "ch1", name: "邮件组" }], next_cursor: null, total: 1 });
      }
      if (url.endsWith("/schedule-tasks") && method === "POST") {
        return resp(200, { ...body, id: "st1" });
      }
      return (base as unknown as ReturnType<typeof vi.fn>)(input, init);
    }) as unknown as typeof fetch;
  }

  it("行菜单出现「定时任务」项，点开是 lockedSubject 抽屉（类型/对象只读定死）", async () => {
    mockWithSchedule();
    renderPage();
    await screen.findByText("结算回归");
    await openRowMenu(0, "plans-schedule-p1");
    fireEvent.click(screen.getByTestId("plans-schedule-p1"));
    // 抽屉开：类型锁定为「测试计划」、对象锁定为 p1 的名字（候选自拉 /plans?）。
    await waitFor(() => expect(screen.getByTestId("schedule-field-subject_type-locked")).not.toBeNull());
    expect(screen.getByTestId("schedule-field-subject_type-locked").textContent).toContain("测试计划");
    await waitFor(() => expect(screen.getByTestId("schedule-field-subject_id-locked").textContent).toContain("结算回归"));
    // 锁定形态下主体类型/对象都不是可改的 Select。
    expect(screen.queryByTestId("schedule-field-subject_type")).toBeNull();
    expect(screen.queryByTestId("schedule-field-subject_id")).toBeNull();
    // 候选自拉：lockedSubject 形态抽屉自己打 /plans?（页体供候选的名单本页没有）。
    await waitFor(() => expect(calls.some((c) => c.method === "GET" && c.url.includes("/plans?"))).toBe(true));
  });

  it("保存发 POST /schedule-tasks：subject_type=plan、subject_id=p1、cron 是默认 02:00", async () => {
    mockWithSchedule();
    renderPage();
    await screen.findByText("结算回归");
    await openRowMenu(0, "plans-schedule-p1");
    fireEvent.click(screen.getByTestId("plans-schedule-p1"));
    await waitFor(() => expect(screen.getByTestId("schedule-save")).not.toBeNull());
    fireEvent.change(screen.getByTestId("schedule-field-name"), { target: { value: "每日回归" } });
    fireEvent.click(screen.getByTestId("schedule-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && c.url.endsWith("/schedule-tasks"))).toBe(true));
    const post = calls.find((c) => c.method === "POST" && c.url.endsWith("/schedule-tasks"))!;
    expect(post.body).toMatchObject({
      project_id: "p1",
      name: "每日回归",
      subject_type: "plan",
      subject_id: "p1",
      cron: "0 2 * * *",
    });
  });
});

// D709：MS 测试计划列表补列——所属项目 / 所属模块 / 五类用例计数。
// 全部 defaultHidden：首屏宽度与列数（7 格）一列不多；列设置里勾回来后，
// 值只许来自后端答过的东西（项目名来自 useAuth().project，模块路径来自模块树，
// 五类计数来自同一次 /plan-status-batch 摘要的 counts），取不到画「—」不画 0。
describe("D709 MS 计划列表补列（默认收起，值来自后端）", () => {
  it("默认（从没设过偏好）：R2 D829 后只有所属项目进首屏，其余新增列收在「更多列」里", async () => {
    localStorage.clear();
    mockBackend();
    await renderSettled();
    const thead = document.querySelector(".ant-table-thead")?.textContent ?? "";
    expect(thead).toContain("所属项目");
    expect(thead).not.toContain("所属模块");
    expect(thead).not.toContain("功能用例数");
    expect(thead).not.toContain("接口用例数");
    expect(thead).not.toContain("场景用例数");
    expect(thead).not.toContain("UI 场景用例数");
    expect(thead).not.toContain("性能用例数");
  });

  it("全列显示：所属项目=当前项目名，所属模块=模块全路径（递归拼），五类数来自摘要", async () => {
    mockBackend({
      fixedItems: [
        plan("p1", { name: "结算回归", module_id: "m2" }),
        plan("p2", { name: "老计划", archived: true }),
      ],
      fixedTotal: 2,
      tree: { unassigned_count: 1, nodes: [{
        id: "m1", parent_id: null, name: "回归", sort: 0, plan_count: 1,
        children: [{ id: "m2", parent_id: "m1", name: "结算", sort: 0, plan_count: 1, children: [] }],
      }] },
    });
    await renderSettled();
    expect(screen.getByTestId("plans-project-p1").textContent).toBe("履约");
    // 模块全路径：MS NodeTree buildNodePath 拼法 → "/回归/结算"；p2 无模块画「—」
    await waitFor(() => expect(screen.getByTestId("plans-module-p1").textContent).toBe("/回归/结算"));
    expect(screen.getByTestId("plans-module-p2").textContent).toBe("—");
    // 五类计数 = 摘要 counts 原值（summaryOf：functional 1 / api 2 / 其余 0），不是 0 兜底
    expect(screen.getByTestId("plans-case_functional-p1").textContent).toBe("1");
    expect(screen.getByTestId("plans-case_api-p1").textContent).toBe("2");
    expect(screen.getByTestId("plans-case_scenario-p1").textContent).toBe("0");
    expect(screen.getByTestId("plans-case_ui_scenario-p1").textContent).toBe("0");
    expect(screen.getByTestId("plans-case_perf-p1").textContent).toBe("0");
    // 「定时任务」表头（MS i18n 词表）在场
    expect(document.querySelector(".ant-table-thead")?.textContent ?? "").toContain("定时任务");
  });

  it("摘要失败：五类计数列全部画「—」，不画 0", async () => {
    mockBackend({ summaryFail: true });
    await renderSettled();
    for (const k of ["case_functional", "case_api", "case_scenario", "case_ui_scenario", "case_perf"]) {
      expect(screen.getByTestId("plans-" + k + "-p1").textContent).toBe("—");
    }
  });

  it("摘要缺 ui_scenario 键（前端类型可选）：该格画「—」，其余四格照画数字", async () => {
    mockBackend({ omitUiScenario: true });
    await renderSettled();
    expect(screen.getByTestId("plans-case_ui_scenario-p1").textContent).toBe("—");
    expect(screen.getByTestId("plans-case_functional-p1").textContent).toBe("1");
    expect(screen.getByTestId("plans-case_api-p1").textContent).toBe("2");
  });
});

// ── D1133：≤1200 窄档左树收进 Drawer ───────────────────────────────────────────
// 1024 展开侧栏实测：左树 288 固定列时表容器只剩 526，名称列 65px（4 字标题三行）。
// 同场景/api 的 D733 口径：窄档左树只留 120 的「模块树」入口，列表回到 694（名称列 141）。
// 宽档（>1200）两份完全不动。
describe("D1133 计划列表 ≤1200 窄档左树收进抽屉", () => {
  const wideMatchMedia = window.matchMedia;
  function matchNarrow(): void {
    window.matchMedia = ((q: string) => ({
      matches: q === "(max-width: 1200px)",
      media: q, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
  afterEach(() => { window.matchMedia = wideMatchMedia; });
  const TREE = { unassigned_count: 3, nodes: [{
    id: "m1", parent_id: null, name: "回归", sort: 0, plan_count: 2,
    children: [{ id: "m2", parent_id: "m1", name: "结算", sort: 0, plan_count: 1, children: [] }],
  }] };

  it("宽档（默认 matchMedia=false）：288 左树在场，没有「模块树」按钮", async () => {
    mockBackend({ tree: TREE });
    await renderSettled();
    expect(screen.getByTestId("plans-module-tree")).not.toBeNull();
    expect(screen.getByTestId("plan-module-node-m1")).not.toBeNull();
    expect(screen.queryByTestId("plans-tree-drawer-open")).toBeNull();
  });

  it("≤1200：树节点不在 DOM 中，只见「模块树」入口；点开抽屉后树回来了（同一份树）", async () => {
    matchNarrow();
    mockBackend({ tree: TREE });
    await renderSettled();
    expect(screen.queryByTestId("plan-module-node-m1")).toBeNull();
    expect(screen.queryByTestId("plan-module-all")).toBeNull();
    const open = screen.getByTestId("plans-tree-drawer-open");
    expect(open.textContent).toContain("模块树");
    fireEvent.click(open);
    expect(await screen.findByTestId("plan-module-node-m1")).not.toBeNull();
    expect(screen.getByTestId("plan-module-all")).not.toBeNull();
    expect(screen.getByTestId("plan-module-unassigned").textContent).toContain("3");
  });

  it("≤1200 抽屉里选模块：仍发 module_id 过滤，选完抽屉即收（树不再挡住列表）", async () => {
    matchNarrow();
    mockBackend({ tree: TREE });
    await renderSettled();
    fireEvent.click(screen.getByTestId("plans-tree-drawer-open"));
    const node = await screen.findByTestId("plan-module-node-m1");
    fireEvent.click(node);
    await waitFor(() => expect(listReqs().at(-1)!.url).toContain("module_id=m1"));
    expect(new URLSearchParams(listReqs().at(-1)!.url.split("?")[1]).get("current")).toBe("1");
    await waitFor(() => expect(screen.queryByTestId("plan-module-node-m1")).toBeNull());
    // 抽屉收后入口还在，列表照常可筛
    expect(screen.getByTestId("plans-tree-drawer-open")).not.toBeNull();
    expect(screen.getByTestId("plans-table")).not.toBeNull();
  });

  it("≤1200 抽屉里点「未分组」同样发 unassigned=true 并收起", async () => {
    matchNarrow();
    mockBackend({ tree: TREE });
    await renderSettled();
    fireEvent.click(screen.getByTestId("plans-tree-drawer-open"));
    fireEvent.click(await screen.findByTestId("plan-module-unassigned"));
    await waitFor(() => expect(listReqs().at(-1)!.url).toContain("unassigned=true"));
    expect(listReqs().at(-1)!.url).not.toContain("module_id=");
    await waitFor(() => expect(screen.queryByTestId("plan-module-node-m1")).toBeNull());
  });
});

// D1671：MS 计划列表左树 .drag-bar 可拖（track/plan/1 实测树 279 宽）。本地调用 useResizableSide：
// 宽档（>1200）288 默认宽 + 200–480 夹紧 + 双击复位 + 落盘 tp.ui.<project>.plans.tree.width；
// ≤1200 窄档树进抽屉，把手不渲染（不占 DOM、不可键盘聚焦）。
describe("D1671 计划列表左树可拖拽（px 宽，持久化）", () => {
  const wideMatchMedia2 = window.matchMedia;
  function matchNarrow2(): void {
    window.matchMedia = ((q: string) => ({
      matches: q === "(max-width: 1200px)",
      media: q, onchange: null,
      addListener: () => {}, removeListener: () => {},
      addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia;
  }
  afterEach(() => { window.matchMedia = wideMatchMedia2; });
  const TREE = { unassigned_count: 3, nodes: [{
    id: "m1", parent_id: null, name: "回归", sort: 0, plan_count: 2,
    children: [{ id: "m2", parent_id: "m1", name: "结算", sort: 0, plan_count: 1, children: [] }],
  }] };
  it("宽档：把手在场，aria 288，拖 +60 落盘 348，双击复位 288", async () => {
    mockBackend({ tree: TREE });
    await renderSettled();
    const handle = screen.getByTestId("plans-module-tree-drag");
    expect(handle.getAttribute("role")).toBe("separator");
    expect(handle.getAttribute("aria-valuenow")).toBe("288");
    expect(handle.getAttribute("aria-valuemin")).toBe("200");
    expect(handle.getAttribute("aria-valuemax")).toBe("480");
    fireEvent.pointerDown(handle, { button: 0, clientX: 300, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 360 });
    fireEvent.pointerUp(handle, { clientX: 360 });
    expect(screen.getByTestId("plans-module-tree").style.width).toBe("348px");
    expect(localStorage.getItem("tp.ui.p1.plans.tree.width")).toContain("348");
    fireEvent.doubleClick(handle);
    expect(screen.getByTestId("plans-module-tree").style.width).toBe("288px");
  });

  it("窄档 ≤1200：树收抽屉入口，把手不渲染", async () => {
    matchNarrow2();
    mockBackend({ tree: TREE });
    await renderSettled();
    expect(screen.queryByTestId("plans-module-tree-drag")).toBeNull();
    expect(screen.getByTestId("plans-tree-drawer-open")).not.toBeNull();
  });
});


