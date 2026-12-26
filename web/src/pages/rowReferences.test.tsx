// F-10 接线（第一车）：四站行菜单里的「查看引用」点开之后，抽屉真的**按本站那一轴**发问。
//
// 这个文件测的不是抽屉本身（`ui/ReferencesDrawer.test.tsx` 已经把它那侧钉完了），
// 而是**调用方**最容易接错、且接错了没人知道的四件事：
//  ① 菜单项在（读面动作、不带权限位），点开送的是**本站的 objectType**。objectType 写错不崩、
//     不报错，只会把「谁引用了 UI 用例」拿去问另一类对象的桶 —— 界面照样出数，那是**错的数**。
//  ② 送出去的 project_id 与对象 id 是当前行与当前项目，不是空串、不是 undefined 字面量。
//     编排层把 projectId 设成必填正是因为这六条端点全按项目查（`api/references.ts:276`）：
//     传空 = 问了一个不存在的项目，后端回空桶，界面就会对着有引用的对象说「没有被任何对象引用」。
//  ③ 回收分支的菜单里**没有**这一项（简报 §2 回收站裁定：回收行已被引用它的计划挡在恢复之外）。
//  ④ 点 A → 关 → 点 B，第二次每一发都带 B 的 id。抽屉内部的 seq 作废只防「A 的回包晚到」，
//     防不了**调用方把行对象换错了** —— 那是另一个 bug，只能在调用方这一侧钉。
//
// 桩纪律：每站的 fetch 桩照抄本站那个测试文件的写法（列表/元数据/成员都照常回包），
// 认不出的请求一律 `throw` —— 冒出新请求会红，不会被静默喂一个空回包。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { Modal } from "antd";

// antd 的响应式观察器与 Drawer/Table 的 ResizeObserver：jsdom 都没有，每个测试文件自己补。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
class NoopResizeObserver { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = NoopResizeObserver;
// functionalCases 页要用到的两份 jsdom 缺口（本站测试文件同款）：滚动与导出用的 Blob URL。
// 桩在这里是文件级的，一次补齐，别在每个 describe 里各补一遍（漏一个就是一句红）。
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;
URL.createObjectURL = vi.fn(() => "blob:fake") as unknown as typeof URL.createObjectURL;
URL.revokeObjectURL = vi.fn() as unknown as typeof URL.revokeObjectURL;

import ScenesPage from "./scenes";
import UiCasesPage from "./uiCases";
import AdbCasesPage from "./adbCases";
import PerformanceCasesPage from "./performanceCases";
import FunctionalCasesPage from "./functionalCases";
import CaseList from "../api/CaseList";
import { useAuth } from "../auth/store";
import type { ScenarioListRow } from "../api/scene";
import type { UiCaseListRow } from "../api/ui";
import type { AdbCaseOut } from "../api/adbCase";
import type { PerfCase } from "../api/performance";
import type { CaseRow as FunctionalCaseRow } from "../api/functional";
import type { ApiDef, CaseRow as ApiCaseRow } from "../api/api";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

type Req = { url: string; method: string; body?: Record<string, unknown> };
let reqs: Req[] = [];

const resp = (json: unknown, status = 200) =>
  ({ ok: status < 400, status,
    json: async () => JSON.parse(JSON.stringify(json)) as unknown }) as unknown as Response;

/** 各轴都答「取到了、可读、**有**一条引用」。刻意不答零：全轴为零时抽屉整块走
 *  `references-empty`（连页签条都不画，理由见 ReferencesDrawer.tsx:209-219 那段注释），
 *  那时「有没有某一页签」这件事在界面上根本没有承载物，③④ 两档就测不到了。
 *  计划轴的组必须带**被查对象的 id** 才认得到（编排层按 subject_id 找组）。 */
function refsFor(objectId: string): Response {
  return resp({ groups: [{ subject_id: objectId, count: 1,
    plans: [{ plan_id: "pl1", plan_name: "回归计划一号" }] }], details_hidden: false });
}
const SCENARIO_REFS = { items: [{ scenario_id: "sc1", scenario_name: "下单主链路", step_keys: ["k1"] }],
  details_hidden: false };
// F-10 两条新轴的桩。字段名逐字照后端 Out（`defect/schemas.py:465-478` /
// `review/schemas.py:467-483`），**不给 step_keys**：那两轴的响应体里就没有这一项，
// 补一个空数组等于冒充「有『命中步骤』这一列」，抽屉正是靠这个键的有无决定画不画那列
// （判据在 ui/ReferencesDrawer.tsx 的 hasStepKeys）。status / result 用词表内的真码，
// 中文由 api/defect.ts 的 STATUS_META 与 api/review.ts 的 RESULT_META 翻，本文件不写第二份。
const DEFECT_REFS = { total: 1, details_hidden: false,
  items: [{ defect_id: "d7", num: 12, title: "下单金额算错", status: "in_process" }] };
const REVIEW_REFS = { total: 1, details_hidden: false,
  items: [{ review_id: "r4", num: 3, name: "v1.2 冒烟评审", result: "pass" }] };

/** 抽屉四条轴的桩。放在每站桩的**最前**：四条轴 URL 和各站的列表 URL 并不重叠，但放末尾
 *  会被前面的兜底分支或那句 throw 吃掉，红成「页面坏了」。命中就记账进 reqs。
 *
 *  **这一支必须认全四条轴**，否则是假绿而不是假红：三站（scenes / uiCases / adbCases）的
 *  桩在没命中时直接 `throw` 且**不记账**（另两站的兜底是先 `reqs.push` 再 throw），
 *  于是「新轴发了但桩不认」在这里的表现是 `refReqs()` 少一发而 `toHaveLength` 恰好等于
 *  旧值 —— 数着绿，实际页面发了一条没人应门、当场抛错的请求。缺陷轴那条走 `silent: true`
 *  连弹示都没有。所以本文件改轴数的正确顺序是**先补这一支，再改数字**。 */
function refsBranch(url: string, method: string, body: Record<string, unknown> | undefined): Response | null {
  if (url.includes("/plan-case-refs") && method === "POST") {
    reqs.push({ url, method, body });
    const ids = Array.isArray(body?.subject_ids) ? body?.subject_ids : [];
    return refsFor(String(ids[0] ?? ""));
  }
  if (/\/(scenario|ui-case|adb-case)-references\?/.test(url) && method === "GET") {
    reqs.push({ url, method });
    return resp(SCENARIO_REFS);
  }
  if (url.includes("/defect-case-references?") && method === "GET") {
    reqs.push({ url, method });
    return resp(DEFECT_REFS);
  }
  if (url.includes("/review-case-references?") && method === "GET") {
    reqs.push({ url, method });
    return resp(REVIEW_REFS);
  }
  return null;
}

/** 引用轴那几发（列表/成员/元数据混进来会稀释断言）。四端点都以 `-references?` 收尾，
 *  计划轴是 plan-case-refs —— 写这个匹配时注意 `scenario-references` 里 case 是可选的，
 *  少写一条横线就静默漏掉场景轴（本文件第一版就这么漏过，症状是「只发了一发」）。 */
function refReqs(): Req[] {
  return reqs.filter((r) => r.url.includes("plan-case-refs") || r.url.includes("-references?"));
}

/** **只有场景轴**那几发。F-10 之后「不该发的那一发」不再等于「任何 `-references?`」——
 *  缺陷轴与评审轴的 URL 也以 `-references?` 收尾，功能用例站现在就正当地发着两条。
 *  所以凡是要钉「这类对象没有场景轴」的负向断言，必须用这一支而不是宽的那个，
 *  否则要么红成假红（功能用例），要么把「三轴齐发」误杀。 */
function scenarioAxisReqs(): Req[] {
  return reqs.filter((r) => /\/(scenario|ui-case|adb-case)-references\?/.test(r.url));
}

/** **当前展开的那层行菜单**。antd Dropdown 的浮层是挂在 body 末尾的 portal，且默认
 *  不销毁（jsdom 里 rc-motion 的离场动画永不结束，`destroyOnHidden` 也留不住节点），
 *  所以「查全站的 testid」在这页必然假阳/假阴：
 *   · 正向：同名的 `查看引用` 会同时挂在上一行开过的旧浮层上，getByTestId 撞 multiple；
 *   · 负向：旧浮层里那个还在，`queryByTestId(...)).toBeNull()` 会红得像「回收行也长出了
 *     这一项」——而回收站切换正是本仓**前后两批行同框**的场景。
 *  portal 按挂载序追加 ⇒ 最后一个就是刚点开的这一行的菜单（rc-trigger 的容器只在首次
 *  展开时创建，之后原地更新）。正负两侧都必须读**同一个节点**，否则一侧读新的一侧读旧的。
 *  不许改成「把浮层 remove 掉」：那些节点归 React portal 管，测试中途摘它会
 *  `NotFoundError: The node to be removed is not a child of this node`（实测过）。 */
function lastMenu(): HTMLElement {
  const menus = document.querySelectorAll<HTMLElement>(".ant-dropdown");
  expect(menus.length, "还没有展开过任何行菜单").toBeGreaterThan(0);
  return menus[menus.length - 1] as HTMLElement;
}

/** 当前那层菜单里的某一项；拿不到就是**这一项不在这层菜单里**（负向断言的正身）。 */
function menuItem(testId: string): HTMLElement | null {
  return lastMenu().querySelector<HTMLElement>(`[data-testid="${testId}"]`);
}

/** 点某一行的 ⋯ 并等到它展开出 expectId（拿 expectId 当同步点，不猜动画时长）。
 *  按钮用**取值函数**而不是取好的数组：切回收站那一格屏上还是换视图前的旧行，
 *  拿着旧数组点会点开旧行的菜单（各站测试 openRowMenu 的同一条实测教训）。 */
async function openMenu(getMore: () => HTMLElement[], expectId: string, index = 0): Promise<void> {
  await waitFor(() => {
    const more = getMore();
    expect(more.length, "这一屏没有第 " + (index + 1) + " 行的 ⋯ 菜单").toBeGreaterThan(index);
    fireEvent.click(more[index] as HTMLElement);
    expect(menuItem(expectId), "当前菜单里没展开出 " + expectId).toBeTruthy();
  });
}

/** 抽屉的关闭 = antd Drawer 的 × （调用方给的 onClose 只有这一个把手）。
 *  要**等到真的关掉**再点下一行：关闭有动画，两行各挂一个在飞的抽屉时，
 *  「第二次点开的请求带谁的 id」这件事就同时成立两次，断言失去意义。 */
async function closeDrawer(): Promise<void> {
  const btn = document.querySelector(".ant-drawer-close") as HTMLElement;
  expect(btn, "抽屉没画出关闭钮，关不掉就没法测「换行」").toBeTruthy();
  fireEvent.click(btn);
  await waitFor(() => expect(document.querySelector(".ant-drawer-open")).toBeNull());
}

/** 抽屉的标题区（desc 那句「对象「X」正被谁引用」住在 header 里）。
 *  断言必须**限定在抽屉内**：对象名同时是列表那一行的名字，拿 document.body 断言
 *  「甲用例」在页面上，行没换也照样成立 —— 那是假绿。 */
function drawerHeader(): HTMLElement {
  const el = document.querySelector(".ant-drawer-header");
  expect(el, "抽屉 header 不在").toBeTruthy();
  return el as HTMLElement;
}

/** 回收站入口：有模块管理权时左树那行是唯一入口，否则右工具栏那枚兜底（各站测试同款）。 */
function recycledToggle(fallbackTestId: string): HTMLElement {
  return screen.queryByTestId("module-recycled-toggle") ?? screen.getByTestId(fallbackTestId);
}

function scene(over: Partial<ScenarioListRow> = {}): ScenarioListRow {
  return {
    id: "s1", project_id: "p1", name: "履约回归", status: "normal", priority: "P2",
    variables: {}, fail_fast: true, project_public: true, version: 1, step_count: 2,
    issues: [], produced: [], ...over,
  };
}
function uiCase(id: string, over: Partial<UiCaseListRow> = {}): UiCaseListRow {
  return { id, project_id: "p1", module_id: null, name: "登录冒烟" + id, priority: "P1",
    enabled: true, owner_id: null, project_public: true, status: "normal", step_count: 0,
    last_run_at: null, last_run_status: null, updated_by: null,
    created_at: null, updated_at: null, issues: [], ...over };
}
function adbCase(id: string, over: Partial<AdbCaseOut> = {}): AdbCaseOut {
  return { id, project_id: "p1", module_id: null, name: "安装巡检" + id, priority: "P1",
    enabled: true, steps: [], default_device: null, owner_id: null, project_public: true,
    status: "normal", step_count: 0, last_run_at: null, last_run_status: null,
    updated_by: null, created_at: null, updated_at: null, issues: [], ...over };
}
function perfCase(id: string, over: Partial<PerfCase> = {}): PerfCase {
  return { id, project_id: "p1", name: "压测首页" + id, method: "GET", url: "http://perf.test/ping",
    headers: [], body: { type: "none", content: null }, assertions: [],
    concurrency: 8, duration_seconds: 3, ramp_up_seconds: 1, think_time_seconds: 0.1,
    timeout_ms: 5000, on_sample_error: "continue", source: "request", thread_groups: [],
    env_id: null, env_name: null, tags: [], description: "", status: "normal",
    project_public: true, created_by_name: "张三", updated_at: null,
    last_run_id: null, last_run_status: null, ...over };
}

beforeEach(() => {
  cleanup();
  reqs = [];
  // antd 的 Modal/Drawer/Dropdown 浮层挂在 body 的独立 root 上，cleanup 管不到，且默认
  // 不销毁展开过的浮层 —— 上一站的菜单会带着同名 testid 串进下一站。此刻组件树已卸载，
  // 摘这些孤儿节点是安全的（**只在卸载之后摘**，理由见 menuItem 的注释）。
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root, .ant-dropdown, .ant-drawer").forEach((n) => {
    if (n.parentNode) n.parentNode.removeChild(n);
  });
  localStorage.clear();
  // 各站 P2 列默认收起。本文件不读那些列，但键值与本站测试同值，防跨文件串味。
  localStorage.setItem("tp.listCols.scenario", JSON.stringify({ hidden: [] }));
  localStorage.setItem("tp.listCols.ui_case", JSON.stringify({ hidden: [] }));
  localStorage.setItem("tp.listCols.adb_case", JSON.stringify({ hidden: [] }));
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

// ── scenes：objectType=scenario ⇒ 计划轴 + /scenario-references?sub_scenario_id= ──
// 场景轴走 sub_scenario_id 而不是 case_id 的实测依据在 api/references.ts:181-189：
// `_ref_hit` 按 kind 分桶，scenario 类型的 ref 只在 hit_sub_ids 桶里比。拿 case_id 去查
// 一个场景必然恒不命中 —— 那是个会让人放心删掉的假空态，所以这条断言钉的就是参数名。
describe("scenes.tsx 行菜单「查看引用」", () => {
  function mockScenes(rows: ScenarioListRow[]) {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      const refs = refsBranch(url, method, body);
      if (refs) return refs;
      if (url.includes("/scenario-modules")) return resp({ tree: [], recycled: [] });
      if (url.includes("/members") || url.includes("/envs?")) return resp({ items: [], next_cursor: null });
      if (/\/scenarios\?/.test(url)) {
        const q = new URLSearchParams(url.split("?")[1]);
        const hit = rows.filter((r) => (r.status === "recycled") === (q.get("recycled") === "true"));
        return resp({ items: hit, next_cursor: null, total: hit.length });
      }
      // 工具条的公共 chrome：ListToolbar 的 useFilterMeta 要求 fields/supported_view_types
      // 两个键都在（形状不对它整块走 failed 分支），个人视图与版本条各给一份空的。
      if (url.includes("/filter-meta")) {
        return resp({ view_type: "scenario", fields: [], supported_view_types: ["scenario"], unavailable: {} });
      }
      if (url.includes("/saved-views")) return resp([]);
      if (url.includes("/project-versions")) return resp({ items: [], next_cursor: null });
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;
  }

  it("非回收行：点开 → 计划轴带 subject_type=scenario，场景轴走 sub_scenario_id，id/project 都是真的", async () => {
    mockScenes([scene({ id: "s1" })]);
    render(<MemoryRouter><ScenesPage /></MemoryRouter>);
    await screen.findByTestId("scene-row-name");
    await openMenu(() => screen.getAllByTestId("scene-row-actions-more"), "scene-row-refs");
    fireEvent.click(menuItem("scene-row-refs") as HTMLElement);
    // F-10 起这一站三轴齐发：计划 + 场景 + **缺陷**（`defect/models.py` 的 DEFECT_CASE_TYPES
    // 五值含 scenario）。少一发就是少问了一遍「谁还引用它」。
    await waitFor(() => expect(refReqs()).toHaveLength(3));
    const plan = refReqs().find((r) => r.url.includes("/plan-case-refs"))!;
    expect(plan.method).toBe("POST");
    // 计划轴的对象 id 住在 **body**（subject_ids 是批量口径，抽屉一次只问一个 ⇒ 单元素数组）
    expect(plan.body).toEqual({ project_id: "p1", subject_type: "scenario", subject_ids: ["s1"] });
    expect(refReqs().find((r) => r.url.includes("/scenario-references"))!.url)
      .toContain("/api/v1/scenario-references?project_id=p1&sub_scenario_id=s1");
    // 抽屉挂上了，标题那句说的是**这一行**（objectName 是用户判断「我看的是谁」的唯一依据），
    // 明细里是计划轴回的名字。两句都限定在抽屉内：对象名同时是列表行名，摊到 body 上断言
    // 就是假绿（行没换也照样在页面上）。
    await screen.findByTestId("references-tabs");
    expect(drawerHeader().textContent).toContain("履约回归");
    expect(document.querySelector(".ant-drawer-body")!.textContent).toContain("回归计划一号");
  });

  it("回收行：行内只有 恢复/彻底删除，没有「查看引用」，一条引用请求都不发", async () => {
    // 正常视图也要有一行：回收站入口要点到才有回收行，而断言要等回收行落成后做
    mockScenes([scene({ id: "s1" }), scene({ id: "s9", name: "旧回归", status: "recycled",
      updated_by: "u9", updated_by_name: "王小明" })]);
    render(<MemoryRouter><ScenesPage /></MemoryRouter>);
    await screen.findByTestId("scene-row-name");
    // 场景页的回收站入口只有左树那一枚（ModuleTree 的 module-recycled-toggle，
    // 由 scenario:module:delete 位决定画不画）—— 本页没有工具栏兜底，所以直接取它。
    fireEvent.click(screen.getByTestId("module-recycled-toggle"));
    // 回收行的行内动作是 恢复/彻底删除 两枚圆形按钮（MS trashOperators），不挂 ⋯ 菜单
    await screen.findByTestId("scene-restore");
    expect(screen.getByTestId("scene-purge")).toBeTruthy();
    expect(screen.queryByTestId("scene-row-actions-more")).toBeNull();
    expect(document.body.textContent, "回收行冒出了查看引用").not.toContain("查看引用");
    // 回收行也没有展开过菜单 —— 负向断言要有请求侧的证据，不只是 DOM 里没那个节点
    expect(refReqs()).toHaveLength(0);
  });
});

// ── uiCases：ui_case ⇒ 计划轴 + /ui-case-references?case_id= ────────────────────
describe("uiCases.tsx 行菜单「查看引用」", () => {
  function mockUiCases(pages: { normal: UiCaseListRow[]; recycled: UiCaseListRow[] }) {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      const refs = refsBranch(url, method, body);
      if (refs) return refs;
      if (url.includes("/ui-modules?")) return resp({ tree: [], recycled: [] });
      if (url.includes("/ui-suites?")) return resp({ items: [], recycled: [] });
      if (url.includes("/projects/") && url.includes("/members")) return resp({ items: [], next_cursor: null });
      if (url.includes("/ui-cases?") && method === "GET") {
        const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
        const pool = q.get("recycled") === "true" ? pages.recycled : pages.normal;
        return resp({ items: pool, next_cursor: null, total: pool.length });
      }
      if (url.includes("/filter-meta")) {
        return resp({ view_type: "ui_case", fields: [], supported_view_types: ["ui_case"], unavailable: {} });
      }
      if (url.includes("/saved-views")) return resp([]);
      if (url.includes("/project-versions")) return resp({ items: [], next_cursor: null });
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;
  }

  it("非回收行三轴齐发；回收行菜单里没有这一项", async () => {
    mockUiCases({ normal: [uiCase("c1")], recycled: [uiCase("c9", { status: "recycled" })] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    await openMenu(() => screen.getAllByTestId("ui-case-row-actions-more"), "ui-case-row-refs");
    fireEvent.click(menuItem("ui-case-row-refs") as HTMLElement);
    // F-10：本站三轴（计划 + ui-case 场景轴 + 缺陷）。轴数由 api/references.ts 的 AXES 决定，
    // 这里是它在**调用方**那一侧的对账点：编排层加了轴而这里没跟上，就是抽屉少一个页签。
    await waitFor(() => expect(refReqs()).toHaveLength(3));
    expect(refReqs().find((r) => r.url.includes("/plan-case-refs"))!.body)
      .toEqual({ project_id: "p1", subject_type: "ui_case", subject_ids: ["c1"] });
    expect(refReqs().find((r) => r.url.includes("/ui-case-references"))!.url)
      .toContain("/api/v1/ui-case-references?project_id=p1&case_id=c1");

    await closeDrawer();
    // 换到回收站视图：回收行只有常驻的恢复/彻底删除圆形图标，没有查看引用入口
    fireEvent.click(recycledToggle("ui-case-recycled"));
    await waitFor(() => expect(screen.getByTestId("ui-case-restore")).toBeTruthy());
    expect(screen.queryByTestId("ui-case-row-refs")).toBeNull();
    expect(screen.queryByTestId("ui-case-row-actions-more")).toBeNull();
  });

  it("点 A → 关 → 点 B：第二次每一发都带 B 的 id（调用方换对象的防串钉）", async () => {
    mockUiCases({ normal: [uiCase("cA", { name: "甲用例" }), uiCase("cB", { name: "乙用例" })], recycled: [] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(2));
    await openMenu(() => screen.getAllByTestId("ui-case-row-actions-more"), "ui-case-row-refs", 0);
    fireEvent.click(menuItem("ui-case-row-refs") as HTMLElement);
    await waitFor(() => expect(refReqs()).toHaveLength(3));
    await screen.findByTestId("references-tabs");
    expect(drawerHeader().textContent).toContain("甲用例");
    await closeDrawer();
    reqs = [];
    await openMenu(() => screen.getAllByTestId("ui-case-row-actions-more"), "ui-case-row-refs", 1);
    fireEvent.click(menuItem("ui-case-row-refs") as HTMLElement);
    await waitFor(() => expect(refReqs()).toHaveLength(3));
    expect(refReqs().find((r) => r.url.includes("/plan-case-refs"))!.body)
      .toEqual({ project_id: "p1", subject_type: "ui_case", subject_ids: ["cB"] });
    const scen = refReqs().find((r) => r.url.includes("/ui-case-references"))!.url;
    expect(scen).toContain("case_id=cB");
    expect(scen).not.toContain("case_id=cA");
    // 标题那句也换成 B —— 数字对了、名字还指着 A，同样是把用户带错地方
    await waitFor(() => expect(drawerHeader().textContent).toContain("乙用例"));
  });
});

// ── adbCases：adb_case ⇒ 计划轴 + /adb-case-references?case_id= ─────────────────
describe("adbCases.tsx 行菜单「查看引用」", () => {
  function mockAdb(pages: { normal: AdbCaseOut[]; recycled: AdbCaseOut[] }) {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      const refs = refsBranch(url, method, body);
      if (refs) return refs;
      if (url.includes("/filter-meta")) {
        return resp({ view_type: "adb_case", fields: [], supported_view_types: ["adb_case"],
          view_label: "ADB 用例", operators: [], labels: {}, kinds: {}, unavailable: {} });
      }
      if (url.includes("/saved-views")) return resp([]);
      if (url.includes("/adb-modules?")) return resp({ tree: [], recycled: [] });
      if (url.includes("/projects/") && url.includes("/members")) return resp({ items: [], next_cursor: null });
      if (url.includes("/adb-cases?")) {
        const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
        const pool = q.get("recycled") === "true" ? pages.recycled : pages.normal;
        return resp({ items: pool, next_cursor: null, total: pool.length });
      }
      if (url.includes("/project-versions")) return resp({ items: [], next_cursor: null });
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;
  }

  it("点开 → subject_type=adb_case 的计划轴 + GET /adb-case-references?case_id=", async () => {
    mockAdb({ normal: [adbCase("c1")], recycled: [] });
    render(<MemoryRouter><AdbCasesPage /></MemoryRouter>);
    await screen.findByTestId("adb-case-row-name");
    await openMenu(() => screen.getAllByTestId("adb-case-row-actions-more"), "adb-case-row-refs");
    fireEvent.click(menuItem("adb-case-row-refs") as HTMLElement);
    await waitFor(() => expect(refReqs()).toHaveLength(3)); // F-10：+ 缺陷轴
    expect(refReqs().find((r) => r.url.includes("/plan-case-refs"))!.body)
      .toEqual({ project_id: "p1", subject_type: "adb_case", subject_ids: ["c1"] });
    expect(refReqs().find((r) => r.url.includes("/adb-case-references"))!.url)
      .toContain("/api/v1/adb-case-references?project_id=p1&case_id=c1");
    // 抽屉每页只挂一次（挂进 render 里就会是每行一份 → 每行都会自己发整套轴）
    await screen.findByTestId("references-tabs");
    expect(document.querySelectorAll(".ant-drawer")).toHaveLength(1);
  });

  it("回收行菜单里没有「查看引用」", async () => {
    mockAdb({ normal: [adbCase("c1")], recycled: [adbCase("c9", { status: "recycled" })] });
    render(<MemoryRouter><AdbCasesPage /></MemoryRouter>);
    await screen.findByTestId("adb-case-row-name");
    fireEvent.click(recycledToggle("adb-case-recycled"));
    // 本站回收行的菜单项 testId 带行 id（adb-case-restore-<id>）；它是**菜单项** ⇒
    // 必须先展开 ⋯，不展开就断言「引用项不在」等于什么都没测。
    await openMenu(() => screen.getAllByTestId("adb-case-row-actions-more"), "adb-case-restore-c9");
    expect(lastMenu().textContent, "这一层菜单里冒出了查看引用").not.toContain("查看引用");
    expect(refReqs()).toHaveLength(0);
  });
});

// ── performanceCases：perf_case ⇒ **只有计划轴**，不发场景轴 ────────────────────
// 只发一发的依据是 api/references.ts:190-195 的 SCENARIO_AXIS_ENDPOINT 只有四个键：
// 压测用例物理上没法被场景步骤引用（graph.py 的 REF_KINDS 不含 perf_case），发出去恒回空
// ⇒ 恒空页签就是假话，所以那一轴根本不挂。这条断言防的是「将来有人顺手给 perf_case
// 也补一发」——那会让抽屉多出一个永远说「没有场景引用它」的页签。
describe("performanceCases.tsx 行菜单「查看引用」", () => {
  function mockPerf(rows: PerfCase[]) {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      const refs = refsBranch(url, method, body);
      if (refs) return refs;
      if (url.includes("/performance-cases?") && method === "GET") {
        const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
        const hit = rows.filter((r) => (r.status === "recycled") === (q.get("recycled") === "true"));
        return resp({ items: hit, next_cursor: null, total: hit.length });
      }
      if (url.includes("/envs?")) return resp({ items: [], next_cursor: null });
      if (url.includes("/project-versions")) return resp({ items: [], next_cursor: null });
      reqs.push({ url, method, body });
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;
  }

  it("点开 → 只发计划轴一发，页签条里只有「计划」", async () => {
    mockPerf([perfCase("c1")]);
    render(<MemoryRouter><PerformanceCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("perf-run-c1")).not.toBeNull());
    // 本页菜单项 testid 带行 id（本站那批 perf-*-<id> 同款式）
    await openMenu(() => screen.getAllByTestId("perf-row-actions-more"), "perf-row-refs-c1");
    fireEvent.click(menuItem("perf-row-refs-c1") as HTMLElement);
    await waitFor(() => expect(refReqs()).toHaveLength(1));
    expect(refReqs()[0].url).toContain("/api/v1/plan-case-refs");
    expect(refReqs()[0].body)
      .toEqual({ project_id: "p1", subject_type: "perf_case", subject_ids: ["c1"] });
    // 场景轴一发都不许有（恒空页签 = 谎称「查过了、没人引用」）。
    // F-10 之后这一句**故意仍用宽的 `-references?`** 而不是 scenarioAxisReqs()：本站两类
    // 附加轴都不该发（场景轴：SCENARIO_AXIS_ENDPOINT 没有 perf_case 这一键；缺陷轴：
    // DEFECT_CASE_TYPES 五值不含 perf_case，发出去是恒 422 而不是恒空 —— 见
    // api/references.ts 的 DEFECT_CASE_OBJECT_TYPES 依据）。宽匹配在这里覆盖面更大、
    // 且不会误杀，与功能用例站**必须**换成窄匹配正好相反（那边缺陷轴是真要发的）。
    expect(reqs.some((r) => r.url.includes("-references?"))).toBe(false);
    const tabs = await screen.findByTestId("references-tabs");
    expect(within(tabs).getByTestId("references-tab-plan")).toBeTruthy();
    expect(within(tabs).queryByTestId("references-tab-scenario")).toBeNull();
    // F-10 新增的一页也不许出现在这一站：perf_case 不在 DEFECT_CASE_TYPES 里，
    // 画一个查不了的页签 = 谎称「查过了、没人引用」（与上面那句请求侧断言配对）。
    expect(within(tabs).queryByTestId("references-tab-defect")).toBeNull();
  });

  it("回收站行只有主操作「恢复」，没有 ⋯、没有「查看引用」", async () => {
    mockPerf([perfCase("c1"), perfCase("c9", { status: "recycled" })]);
    render(<MemoryRouter><PerformanceCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("perf-run-c1")).not.toBeNull());
    fireEvent.click(screen.getByTestId("perf-recycled-switch"));
    await waitFor(() => expect(screen.getByTestId("perf-restore-c9")).not.toBeNull());
    // 回收分支的 RowActions 连 items 都不传（只有一个「恢复」主操作）⇒ 连 ⋯ 都不该摆，
    // 摆了就是枚点了没东西的假钮。本站这一条从头到尾没展开过菜单，所以全站查是安全的
    // （另三站的回收腿先开过正常行的菜单，那边只能查 lastMenu()）。
    expect(screen.queryByTestId("perf-row-actions-more")).toBeNull();
    expect(document.querySelectorAll('[data-testid^="perf-row-refs"]').length).toBe(0);
    expect(refReqs()).toHaveLength(0);
  });
});

// ── CaseList.tsx（接口详情页的用例页签）：api_case ⇒ 三轴都发 ─────────────────
// api_case **在** SCENARIO_AXIS_ENDPOINT 里（api/references.ts:191，idParam=case_id），
// 所以这一站和 perf 相反：**该发的轴都要发**，少一发就是少问了一遍「谁还引用它」。
// （functional 不是「少发」那一类：它没有场景轴，但 F-10 起有缺陷轴与评审轴，见下面那一节。）
//
// 这一站另有一条别的站没有的形状：`acts` 只剩一个把手时它画一颗裸钮（不画 ⋯），
// 一个都没有时整格 return null。加了「查看引用」之后：
//  · 主操作必须由「第一个**非引用**动作」决定，否则一个只有回收位的人的主操作会从
//    「回收」变成「查看引用」——那是改了本站主操作，而不是加了个次要动作（下面第 2 条）；
//  · 一个写位都没有的人以前在这一格**什么都没有**，现在会多出一颗「查看引用」裸钮，
//    这是本车带来的可见变化，得有人钉住它（第 3 条）。
// 本站不收 MemoryRouter：组件只用 shared/deepLink.ts 的 useRowDeepLink（纯 react，
// 该模块第 15 行只 import react），渲染形状照 CaseList.test.tsx 直接挂。
describe("CaseList.tsx 行菜单「查看引用」", () => {
  const DEF: ApiDef = {
    id: "d1", project_id: "p1", module_id: null, name: "查询订单", method: "GET",
    path: "/order/{id}", request: null, status: "complete", version: 1,
    owner_id: null, project_public: true,
  };
  function apiCase(id: string, over: Partial<ApiCaseRow> = {}): ApiCaseRow {
    return { id, project_id: "p1", definition_id: "d1", name: "已支付订单" + id, priority: "P0",
      request: null, assertions: [], dataset_id: null, sort: 1, status: "normal",
      effective_request: { method: "GET", url: "https://x.test/order/1" } as never, ...over };
  }
  /** 回收腿按 URL 上的 `recycled=true` 分池（本站的组装点：CaseList.tsx 的 listPath）。 */
  function mockApiCases(pages: { normal: ApiCaseRow[]; recycled: ApiCaseRow[] }): void {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      const refs = refsBranch(url, method, body);
      if (refs) return refs;
      if (/\/api-cases\?/.test(url) && method === "GET") {
        const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
        const pool = q.get("recycled") === "true" ? pages.recycled : pages.normal;
        return resp({ items: pool, next_cursor: null, total: pool.length });
      }
      if (url.includes("/datasets?")) return resp({ items: [], next_cursor: null });
      reqs.push({ url, method, body });
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;
  }

  it("点开 → 计划轴带 subject_type=api_case，场景轴走 /scenario-references?case_id=", async () => {
    mockApiCases({ normal: [apiCase("c1")], recycled: [] });
    render(<CaseList def={DEF} envId={null} perms={["*"]} />);
    await screen.findByTestId("case-row-actions");
    await openMenu(() => screen.getAllByTestId("case-row-actions-more"), "case-row-refs");
    fireEvent.click(menuItem("case-row-refs") as HTMLElement);
    await waitFor(() => expect(refReqs()).toHaveLength(3)); // F-10：+ 缺陷轴
    const plan = refReqs().find((r) => r.url.includes("/plan-case-refs"))!;
    expect(plan.method).toBe("POST");
    expect(plan.body).toEqual({ project_id: "p1", subject_type: "api_case", subject_ids: ["c1"] });
    expect(refReqs().find((r) => r.url.includes("/scenario-references"))!.url)
      .toContain("/api/v1/scenario-references?project_id=p1&case_id=c1");
    await screen.findByTestId("references-tabs");
    // 本站没有 useAuth —— projectId 只能来自 def.project_id。标题那句说的是这一行，
    // 且限定在 header 内（对象名同时是列表行名，摊到 body 上断言就是假绿）。
    expect(drawerHeader().textContent).toContain("已支付订单c1");
  });

  it("只有 api:case:delete 位：行内圆形按钮仍是「回收」，「查看引用」在 ⋯ 里", async () => {
    mockApiCases({ normal: [apiCase("c1")], recycled: [] });
    render(<CaseList def={DEF} envId={null} perms={["api:case:delete"]} />);
    await screen.findByTestId("case-row-actions");
    // 行内第一枚可点动作必须是「回收」（圆形按钮的 aria-label）：它一旦被「查看引用」顶掉，
    // 一个只有回收位的人打开这一格看到的第一个动作就不再是「我删得掉吗」了。
    expect(screen.getByTestId("case-del").getAttribute("aria-label")).toContain("回收");
    await openMenu(() => screen.getAllByTestId("case-row-actions-more"), "case-row-refs");
    expect(menuItem("case-row-refs"), "⋯ 里少了查看引用").toBeTruthy();
    // 反证：这层菜单里**没有**「回收」——它在行内圆形按钮位。掉进 ⋯ 就说明位置换了人。
    expect(menuItem("case-del"), "回收掉进 ⋯ 里 = 查看引用成了主操作").toBeNull();
    // 它确实只是读面动作：点开之后每一发都是引用查询，一条写请求都没有。
    fireEvent.click(menuItem("case-row-refs") as HTMLElement);
    await waitFor(() => expect(refReqs()).toHaveLength(3)); // F-10：两发 → 三发，仍然全是读面
    expect(reqs.some((r) => r.url.split("?")[0].endsWith("/delete"))).toBe(false);
  });

  it("一个写位都没有：行内没有写面按钮，「查看引用」留在 ⋯ 里，点开仍全是读请求", async () => {
    mockApiCases({ normal: [apiCase("c1")], recycled: [] });
    render(<CaseList def={DEF} envId={null} perms={["api:case:read"]} />);
    await screen.findByTestId("case-row-actions");
    // 没有写位 ⇒ 行内圆形按钮一枚都没有（运行/编辑/复制/回收全不在），只剩 ⋯
    expect(screen.queryByTestId("case-run")).toBeNull();
    expect(screen.queryByTestId("case-edit")).toBeNull();
    expect(screen.queryByTestId("case-copy")).toBeNull();
    expect(screen.queryByTestId("case-del")).toBeNull();
    expect(screen.queryByTestId("case-row-refs")).toBeNull();
    await openMenu(() => screen.getAllByTestId("case-row-actions-more"), "case-row-refs");
    fireEvent.click(menuItem("case-row-refs") as HTMLElement);
    await waitFor(() => expect(refReqs()).toHaveLength(3)); // F-10：+ 缺陷轴
    expect(reqs.some((r) => r.url.split("?")[0].endsWith("/delete"))).toBe(false);
  });

  it("回收行：行内只有 恢复/彻底删除，没有「查看引用」，一条引用请求都不发", async () => {
    mockApiCases({ normal: [apiCase("c1")], recycled: [apiCase("c9", { name: "旧用例" })] });
    render(<CaseList def={DEF} envId={null} perms={["*"]} />);
    await screen.findByTestId("case-row-actions");
    fireEvent.click(screen.getByTestId("case-recycled-toggle"));
    // 回收行的行内动作是 恢复/彻底删除 两枚圆形按钮（MS trashOperators），不挂 ⋯ 菜单
    await screen.findByTestId("case-restore");
    expect(screen.getByTestId("case-purge")).toBeTruthy();
    expect(screen.queryByTestId("case-row-actions-more")).toBeNull();
    expect(document.body.textContent, "回收这一格冒出了查看引用").not.toContain("查看引用");
    expect(refReqs()).toHaveLength(0);
  });
});

// ── functionalCases：functional_case ⇒ 计划 + 缺陷 + 评审，**不发场景轴** ─────────
// F-10 之前这一站是全站唯一「只有一发」的站（只有计划轴）。现在它是全站唯一**有评审轴**的
// 站：`review/models.py:67-83` 的 case_review_case 只把 case_id 指向功能用例。
// 与 perf 同一条依据：api/references.ts:190-195 的 SCENARIO_AXIS_ENDPOINT 只有
// api_case / scenario / ui_case / adb_case 四个键，没有 functional_case —— 功能用例
// 物理上没法被场景步骤引用，发出去恒回空 ⇒ 恒空页签是假话。
// 注意本站回收判定是 `r.recycled`（布尔字段），不是别站的 `status === "recycled"`。
describe("functionalCases.tsx 行菜单「查看引用」", () => {
  function fcRow(id: string, over: Partial<FunctionalCaseRow> = {}): FunctionalCaseRow {
    return { id, num: 100001, project_id: "p1", module_id: "m1", template_id: "tpl1",
      name: "用例" + id, priority: "P2", description: null, precondition: null, steps: [],
      remark: null, case_status: "prepare", recycled: false, custom_fields: {},
      owner_id: null, owner_name: null, tags: [],
      created_by: "u1", created_by_name: "张三", updated_by: "u1", updated_by_name: "张三",
      created_at: null, updated_at: null, ...over };
  }
  // 工具条形状与 functionalCases.test.tsx 同源：supported_view_types 不含 functional_case
  // 时整块按「本页不支持」画，会把「桩没 mock 到」演成「功能不存在」。
  const FC_META = { view_type: "functional_case",
    fields: [{ field: "name", label: "用例名称", kind: "text", ops: ["CONTAINS"] }],
    supported_view_types: ["functional_case"], view_label: "功能用例",
    operators: [], labels: {}, kinds: {}, unavailable: {} };
  const TPL = { id: "tpl1", project_id: "p1", scene: "functional", name: "系统默认（功能用例）",
    description: null, internal: true, is_default: true, sort: 0, field_count: 0,
    created_at: null, updated_at: null };
  function mockFc(pages: { normal: FunctionalCaseRow[]; recycled: FunctionalCaseRow[] }): void {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined;
      const refs = refsBranch(url, method, body);
      if (refs) return refs;
      if (/\/functional-cases\?/.test(url) && method === "GET") {
        const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
        const pool = q.get("recycled") === "true" ? pages.recycled : pages.normal;
        return resp({ items: pool, next_cursor: null, total: pool.length });
      }
      if (url.includes("/functional-cases/stats") && method === "POST") {
        return resp({ total: 0, recycled_total: 0, group_by: "priority", groups: [] });
      }
      if (url.includes("/functional-case-summary-batch") && method === "POST") {
        return resp({ items: [], total: 0 });
      }
      if (url.includes("/functional-modules/tree")) {
        return resp({ tree: [{ id: "m1", parent_id: null, name: "登录模块", sort: 0,
          status: "normal", case_count: 1, children: [] }], recycled: [] });
      }
      if (url.includes("/templates?")) return resp({ items: [TPL] });
      if (/\/templates\/tpl1(\?|$)/.test(url)) return resp({ ...TPL, fields: [] });
      if (url.includes("/filter-meta")) return resp(FC_META);
      if (url.includes("/saved-views")) return resp([]);
      if (url.includes("/members")) return resp({ items: [], next_cursor: null });
      if (url.includes("/project-versions")) return resp({ items: [], next_cursor: null });
      // D1062：功能用例左树顶部「公共用例库 (N)」的计数请求（只取 total）。
      if (url.includes("/public-libraries?") && method === "GET") return resp({ items: [], total: 0 });
      reqs.push({ url, method, body });
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;
    // P2 列默认收起（本站测试同款）：不写这份列偏好，收起列会在 jsdom 里少渲染几列，
    // 与本文件其它站的 beforeEach 保持同一口径。
    localStorage.setItem("tp.listCols.functional_case", JSON.stringify({ hidden: [] }));
  }

  it("点开 → 发计划 / 缺陷 / 评审三发，页签条里没有「场景」", async () => {
    mockFc({ normal: [fcRow("c1")], recycled: [] });
    render(<MemoryRouter><FunctionalCasesPage /></MemoryRouter>);
    await screen.findByTestId("fc-row-open");
    await openMenu(() => screen.getAllByTestId("fc-row-actions-more"), "fc-row-refs");
    fireEvent.click(menuItem("fc-row-refs") as HTMLElement);
    // 这条的**结论**在 F-10 变了，不是数字漂移：改前功能用例只有计划轴一发包，
    // 现在多了缺陷轴与评审轴（`review/models.py` 的 case_review_case 只指向功能用例 ⇒
    // 这一类是全站唯一有评审轴的；缺陷词表五值也含 functional_case）。
    await waitFor(() => expect(refReqs()).toHaveLength(3));
    const plan = refReqs().find((r) => r.url.includes("/plan-case-refs"))!;
    expect(plan.body)
      .toEqual({ project_id: "p1", subject_type: "functional_case", subject_ids: ["c1"] });
    // 缺陷轴带 case_type（后端入参有这一项），评审轴**不带**（那张关联表只有一种对象，
    // 传了是多余参数）—— 两条的 URL 形状不同是有意的，各自钉住。
    const defect = refReqs().find((r) => r.url.includes("/defect-case-references"))!;
    expect(defect.url).toContain("case_type=functional_case");
    expect(defect.url).toContain("case_id=c1");
    const review = refReqs().find((r) => r.url.includes("/review-case-references"))!;
    expect(review.url).toContain("case_id=c1");
    expect(review.url).not.toContain("case_type");
    // 场景轴一发都不许有（恒空页签 = 谎称「查过了、没人引用」）。
    // **必须用窄匹配** scenarioAxisReqs()：本站正当发着两条 `-references?`，
    // 拿宽的那个匹配会红成「发了不该发的」，而真相是发了该发的。
    expect(scenarioAxisReqs()).toHaveLength(0);
    const tabs = await screen.findByTestId("references-tabs");
    expect(within(tabs).getByTestId("references-tab-plan")).toBeTruthy();
    expect(within(tabs).getByTestId("references-tab-defect")).toBeTruthy();
    expect(within(tabs).getByTestId("references-tab-review")).toBeTruthy();
    expect(within(tabs).queryByTestId("references-tab-scenario")).toBeNull();
    expect(drawerHeader().textContent).toContain("用例c1");
  });

  it("回收行（r.recycled）只有恢复/彻底删除文字按钮，没有「查看引用」，一条引用请求都不发", async () => {
    mockFc({ normal: [fcRow("c1")], recycled: [fcRow("c9", { recycled: true })] });
    render(<MemoryRouter><FunctionalCasesPage /></MemoryRouter>);
    await screen.findByTestId("fc-row-open");
    // 回收站入口：有模块管理权时左树那枚是唯一入口，否则工具栏那枚兜底（本站测试同款取法）
    fireEvent.click(recycledToggle("fc-recycled"));
    await screen.findByTestId("fc-purge");
    expect(screen.getByTestId("fc-restore")).toBeTruthy();
    expect(screen.queryByTestId("fc-row-refs")).toBeNull();
    expect(screen.queryByTestId("fc-row-actions-more")).toBeNull();
    expect(refReqs()).toHaveLength(0);
  });
});
