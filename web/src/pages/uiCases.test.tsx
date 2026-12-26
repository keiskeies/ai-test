// UI 用例列表页（D73 回收站补洞）的组件测试。形状照抄 uiElements.test.tsx（角色门控 +
// 回收站两列守卫）与 adbCases.test.tsx（回收站视图 + 彻底删除输名），手法同款：
// fetch 全 mock 到 client 的 fetch 层、useAuth.setState 注项目/权限。
// 钉四件最容易坏的事：
// ① 角色门控三档（一期 DoD 第 3 条 / §11.11「按钮级权限点隐藏（非禁用）」）：
//    PA 全在；MEMBER（-*:delete）有 [恢复] 无 [删除]/[彻底删除]；READONLY 三钮全无（行照渲染）；
// ② 回收站两列的 inRecycled 守卫：正常行上 updated_by 是最后编辑人，标成「删除人」就是说谎；
// ③ 彻底删除必须逐字输名才放行（disabled 直到输入完全匹配，后端 :338 同硬校验）；
// ④ 切回收站时列表请求真的带 recycled=true（不带就是点了没反应的假 toggle）。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ConfigProvider, Modal } from "antd";
import { HashRouter, MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import UiCasesPage from "./uiCases";
import { useAuth } from "../auth/store";
import type { UiCaseListRow } from "../api/ui";

type Row = UiCaseListRow;

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
// MEMBER 的 -*:delete（auth/perms.ts 内置表同值）：恢复走 ui:case:update 该在，
// 删除/彻底删除走 ui:case:delete 该没——这一档钉的是「恢复不是删除」的位分工。
const MEMBER_PROJECT = { ...PROJECT, my_role: "MEMBER",
  my_perms: ["*", "-*:delete", "-*:manage", "-system:*"] };
const READONLY_PROJECT = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

function uiCase(id: string, over: Partial<Row> = {}): Row {
  return { id, project_id: "p1", module_id: null, name: "登录冒烟" + id, priority: "P1",
    enabled: true, owner_id: null, project_public: true, status: "normal", step_count: 0,
    last_run_at: null, last_run_status: null, updated_by: null,
    created_at: null, updated_at: null, issues: [], ...over };
}

// 记录所有 POST（url + body），钉「彻底删除真的带 confirm_name」这类请求侧事实
let posts: { url: string; body: Record<string, unknown> }[] = [];
// D47-b 步5a：记录本轮桩见过的所有列表 GET URL——D127 绊线「挂载稳定后恰好一条请求」
// 与「点一次页码恰好一条」都数它。
let listUrls: string[] = [];

/** 从列表 URL 取 query（同 runs.test.tsx :138 的取法）。 */
function qsOf(url: string): URLSearchParams {
  return new URLSearchParams(url.slice(url.indexOf("?") + 1));
}

/** 每次调用现拷一份响应体（D127 桩纪律，runs.test.tsx :80-86 同款理由）：真 fetch 每次
 *  解析出一棵全新对象图，桩把同一对象反复交出，「响应→新 rows→load 换身份→effect 重跑」
 *  的无限回路就会藏进桩里（步3b 实测：线上必现、测试全绿）。桩不许比真接口更好说话。 */
const deepResp = (json: unknown, status = 200) =>
  ({ ok: status < 400, status,
    json: async () => JSON.parse(JSON.stringify(json)) as unknown }) as unknown as Response;

function mockBackend(pages: {
  normal: Row[]; recycled: Row[]; total?: number | null;
  /** D303：左树。默认空树（老用例一个字不改），树相关用例才传。 */
  modules?: unknown[]; recycledModules?: unknown[];
  /** G04：套件候选（默认空——列表列只靠行内回填也能活，这是降级路径的默认形态）。 */
  suites?: { id: string; name: string }[];
  /** G04：batch-suite 回 404（全有或全无一腿：任一 id 不存在/已回收整批不动）。 */
  suiteFail?: boolean;
}) {
  posts = [];
  listUrls = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const resp = (json: unknown) => deepResp(json);
    if (url.includes("/ui-modules?") && method === "GET") {
      return resp({ tree: pages.modules ?? [], recycled: pages.recycledModules ?? [] });
    }
    // G04：套件列表（筛选下拉/批量落点/名字兜底三合一的那次 silent 拉取）。
    if (url.includes("/ui-suites?") && method === "GET") {
      const items = (pages.suites ?? []).map((s) => ({
        id: s.id, project_id: "p1", name: s.name, description: null, sort: 0,
        status: "normal", case_count: 0, created_by: null, updated_by: null,
        updated_by_name: null, created_at: null, updated_at: null,
      }));
      return resp({ items, recycled: [] });
    }
    // G04：批量编组（回执 {moved}——放在通用 POST 分支**之前**，否则被 {ok:true} 吞掉，
    // moved 变 undefined，提示句就会把「共 undefined 条」演成结论）。
    if (method === "POST" && url.includes("/ui-cases/batch-suite")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { case_ids?: unknown[] };
      posts.push({ url, body });
      if (pages.suiteFail) {
        return deepResp({ code: "not_found", message: "演示：用例不存在", details: null }, 404);
      }
      return resp({ moved: Array.isArray(body.case_ids) ? body.case_ids.length : 0 });
    }
    // 缺口 P2「UI 批量编辑」：batch-update 回执 {updated}——放在通用 POST 分支之前，
    // 否则 {ok:true} 吞掉 updated，提示句把「已更新 undefined 条」演成结论。
    if (method === "POST" && url.includes("/ui-cases/batch-update")) {
      const body = JSON.parse(String(init?.body ?? "{}")) as { case_ids?: unknown[] };
      posts.push({ url, body });
      return resp({ updated: Array.isArray(body.case_ids) ? body.case_ids.length : 0 });
    }
    if (method === "POST" && url.includes("/ui-cases/")) {
      posts.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return resp({ ok: true });
    }
    // D308：启停直切走 PATCH /ui-cases/{id}（返回 UiCaseOut，本页不读——但必须 2xx）
    if (method === "PATCH" && url.includes("/ui-cases/")) {
      posts.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      const id = url.split("/ui-cases/")[1] ?? "";
      return resp(uiCase(id, { enabled: false }));
    }
    if (url.includes("/projects/") && url.includes("/members")) {
      return resp({ items: [{ user_id: "u9", account: "lisi", name: "李四" }], next_cursor: null });
    }
    if (url.includes("/ui-cases?") && method === "GET") {
      listUrls.push(url);
      // 桩按真实 query 参数切片（current/size/recycled）：永远交出同一批行，
      // 「点第 2 页行没换」「翻页不生效」这类 bug 就测不出（桩纪律，runs.test.tsx 同款）。
      // G04：suite_id 按后端同款**等值**谓词过滤（case_services.py:300-302 只有 == 一个分支）——
      // 桩要是无视这个参数，「筛了个寂寞」的回归就永远绿着。
      const q = qsOf(url);
      let pool = q.get("recycled") === "true" ? pages.recycled : pages.normal;
      const sid = q.get("suite_id");
      if (sid) pool = pool.filter((r) => r.suite_id === sid);
      // G04 ①-c：未编组按后端契约谓词切片（suite_id IS NULL，同族先例 unfiled_only）。
      // 桩要是无视这个参数，「发了参数但筛子没跟上」的回归就永远绿着。
      if (q.get("suite_unfiled_only") === "true") pool = pool.filter((r) => !r.suite_id);
      const cur = Number(q.get("current") ?? "1");
      const size = Number(q.get("size") ?? "20");
      const items = pool.slice((cur - 1) * size, (cur - 1) * size + size);
      return resp(pages.total === undefined
        ? { items, next_cursor: null }
        : { items, next_cursor: null, total: pages.total });
    }
    // D213：高级搜索元数据 + 个人视图（工具条首载两请求）。
    if (url.includes("/filter-meta") && method === "GET") {
      return resp({
        view_type: "ui_case", fields: [
          { field: "name", label: "用例名称", kind: "text",
            ops: ["CONTAINS", "NOT_CONTAINS", "IN", "NOT_IN", "EQUALS", "NOT_EQUALS", "EMPTY", "NOT_EMPTY"] },
          { field: "priority", label: "优先级", kind: "enum",
            ops: ["IN", "NOT_IN", "EQUALS", "NOT_EQUALS", "EMPTY", "NOT_EMPTY"] },
          { field: "last_run_status", label: "最近执行结果", kind: "enum",
            ops: ["IN", "NOT_IN", "EQUALS", "NOT_EQUALS", "EMPTY", "NOT_EMPTY"] },
        ],
        supported_view_types: ["ui_case"], unavailable: {},
      });
    }
    if (url.includes("/saved-views") && method === "GET") return resp([]);
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  cleanup();
  // Modal.confirm 的静态弹窗挂在 document.body 的独立 root 上，cleanup 管不到它：
  // 上一用例没关掉的确认框会带着 ui-case-del-ok 混进下一用例（实测 Found multiple）。
  // destroyAll 只启动离场动画，jsdom 里 rc-motion 永远不完成 → 节点必须同步摘掉。
  Modal.destroyAll();
  document.querySelectorAll(".ant-modal-root").forEach((n) => n.remove());
  // 菜单弹层同样挂在 body 上（RowActions 的 ⋯），且 antd 默认不销毁已展开过的浮层：
  // 上一用例开过的菜单会带着 ui-case-del 串进下一用例的「不在 DOM」断言。
  document.querySelectorAll(".ant-dropdown").forEach((n) => n.remove());
  localStorage.clear();
  // 2026-12-03 交互规范 §7：负责人/更新时间默认收进「更多列」。本文件要验这两列的渲染，
  // 显式写一份「全不隐藏」的列偏好（等价于用户在列设置里全勾上）。
  localStorage.setItem("tp.listCols.ui_case", JSON.stringify({ hidden: [] }));
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

/**
 * 行操作合并为「打开 + ⋯」（2026-12-03 交互规范 §3）：次要动作要先展开菜单。
 * expectId 传这一行菜单里必现的项——拿它当「菜单真的展开了」的同步点，
 * 而不是 setTimeout 猜动画。
 */
async function openRowMenu(index = 0, expectId = "ui-case-del"): Promise<void> {
  // waitFor 而不是「点一次再等」：切回收站那一格里屏上还是换视图前的旧行，
  // 直接点 index 0 会点开旧行的菜单（里面没有 restore）→ 假红。重试到行到货为止。
  await waitFor(() => {
    if (screen.queryByTestId(expectId)) return; // 上一轮已点开（重试进来）
    const more = screen.getAllByTestId("ui-case-row-actions-more");
    expect(more.length).toBeGreaterThan(index);
    fireEvent.click(more[index] as HTMLElement);
    expect(screen.getByTestId(expectId)).toBeTruthy();
  });
}

/** 批量入口 2026-12-11：行首勾选列右侧的竖排 ⋮（行尾横向 ⋯ 只管本行）。 */
async function openUiCaseBatchMenu(): Promise<HTMLElement> {
  await waitFor(() => expect(screen.getAllByTestId("batch-menu-trigger").length).toBeGreaterThan(0));
  fireEvent.click(screen.getAllByTestId("batch-menu-trigger")[0]);
  return screen.findByTestId("ui-case-batch-bar");
}

/**
 * 回收站视图入口（2026-12-05 去重后）：有模块管理权时左树那行是唯一入口，
 * 无管理权时左树不画它、右工具栏那枚兜底。测试跟着真实入口走，不写死某一处。
 */
function recycledToggle(): HTMLElement {
  return screen.queryByTestId("module-recycled-toggle")
    ?? screen.getByTestId("ui-case-recycled");
}
function clickRecycled(): void {
  fireEvent.click(recycledToggle());
}

describe("uiCases 角色门控（隐藏不是禁用；位名照 case_services.py）", () => {
  it("PROJECT_ADMIN：新建、行删除都在；回收站视图里 [恢复]（update 位）[彻底删除]（delete 位）都在", async () => {
    mockBackend({ normal: [uiCase("c1")], recycled: [uiCase("c9", { status: "recycled" })] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    // 「新建」按钮只认同步的权限态（uiCases.tsx:43），首帧就在；[删除] 是逐行画的
    // （:248），得等列表回包。所以门钉在行上而不是钉在壳上（下面两条兄弟用例就这么写），
    // 但「新建在场」这条正向断言不能因为换了门就丢——负向腿只有 READONLY 那条。
    expect(screen.getByTestId("ui-case-new")).not.toBeNull();
    await screen.findByTestId("ui-case-row-name");
    // D47-b 步5a：D127 绊线放在**全文件最早挂载列表**的这条用例上（runs/reports 同法，
    // 实测理由见计划 §六）：「取数落地把自己写的 rows 塞回 load 依赖」这种无限回路，
    // 若绊线只在后面的页码块里，前面每条用例都带着不停发请求的后台回路跑完——整文件
    // 从秒级拖到分钟级、最后仍由页码块报红，红得又慢又难归因。放最前 = 回路第一条就红，
    // 且只红一条。顺带钉①：挂载首发恰好 current=1&size=20、任何一条不带 cursor。
    await new Promise((r) => setTimeout(r, 300));
    expect(listUrls).toHaveLength(1);
    const q0 = qsOf(listUrls[0]);
    expect(q0.get("current")).toBe("1");
    expect(q0.get("size")).toBe("20");
    expect(q0.has("cursor")).toBe(false);
    expect(listUrls.some((u) => qsOf(u).has("cursor"))).toBe(false);
    await openRowMenu(0);
    expect(screen.getByTestId("ui-case-del")).not.toBeNull();
    clickRecycled();
    await openRowMenu(0, "ui-case-restore");
    expect(screen.getByTestId("ui-case-purge")).not.toBeNull();
  });

  it("MEMBER（-*:delete）：[删除]/[彻底删除] 都不在 DOM，[恢复] 在——恢复走 update 位不是 delete 位", async () => {
    useAuth.setState({ project: MEMBER_PROJECT });
    mockBackend({ normal: [uiCase("c1")], recycled: [uiCase("c9", { status: "recycled" })] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    // F-10 之后正常行的 ⋯ 恒有内容（「查看引用」不带权限位），所以「⋯ 不在 DOM」
    // 不再是「[删除] 没藏在菜单里」的证据 —— 改成**把菜单真点开**再负向断言。
    await openRowMenu(0, "ui-case-row-refs");
    expect(screen.queryByTestId("ui-case-del")).toBeNull();
    clickRecycled();
    // 菜单展开后再负向断言：这一行的 ⋯ 里真的只有恢复，没有彻底删除
    await openRowMenu(0, "ui-case-restore");
    expect(screen.queryByTestId("ui-case-purge")).toBeNull();
  });

  it("READONLY：删除/恢复/彻底删除全部不在 DOM；行照渲染（读面不动），新建也不在", async () => {
    useAuth.setState({ project: READONLY_PROJECT });
    mockBackend({ normal: [uiCase("c1")], recycled: [uiCase("c9", { status: "recycled" })] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    expect(screen.queryByTestId("ui-case-new")).toBeNull();
    // 正常行的 ⋯ 里现在只有「查看引用」（F-10，不带权限位）⇒ ⋯ 存在但菜单里没有删除项，
    // 所以负向断言要真展开菜单；回收站那一分支不挂「查看引用」（简报 §2），READONLY
    // 在那个视图里一个次要动作都没有 ⇒ 下面那句「连 ⋯ 都不该摆」在回收腿依然成立。
    await openRowMenu(0, "ui-case-row-refs");
    expect(screen.queryByTestId("ui-case-del")).toBeNull();
    clickRecycled();
    await waitFor(() => expect(screen.getByTestId("ui-case-row-name").textContent).toContain("c9"));
    expect(screen.queryByTestId("ui-case-restore")).toBeNull();
    expect(screen.queryByTestId("ui-case-purge")).toBeNull();
    expect(screen.queryByTestId("ui-case-row-actions-more")).toBeNull();
  });
});

// §11.4.18 回收站两列：同一份 updated_by/updated_at 在正常行上是「最后编辑人/时间」
// （ui_case_update 也写它们），只有回收站里最后那次写才恰好是回收本身——两列**必须**
// 被 inRecycled 守卫圈住，正常视图里出现这两列就是说谎（拆守卫后第二条用例变红）。
describe("环境列（执行真正读取的那一份）", () => {
  it("列表显示绑定环境名；未绑定说「未配环境」", async () => {
    mockBackend({ normal: [uiCase("1", { env_name: "本地" }), uiCase("2")], recycled: [] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("ui-case-env-1").textContent).toContain("本地"));
    expect(screen.getByTestId("ui-case-env-2").textContent).toContain("未配环境");
  });
});

describe("回收站两列（§11.4.18）", () => {
  const recycledRow = uiCase("c9", {
    status: "recycled", updated_by: "u9", updated_by_name: "王小明",
    updated_at: "2026-11-01T02:34:56+00:00",
  });

  it("回收站视图：删除人显示人名，删除时间走 Asia/Shanghai 换算；列表请求带 recycled=true", async () => {
    mockBackend({ normal: [uiCase("c1")], recycled: [recycledRow] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    clickRecycled();
    // waitFor 不是摆设：切换瞬间的首帧还是**切换前**那批行（没有名字）——断言必须等
    // 回收站那次请求把行换掉（uiElements.test.tsx 实测过 '—' 抢跑的教训）。
    await waitFor(() =>
      expect(screen.getByTestId("ui-case-recycled-by").textContent).toContain("王小明"));
    // 02:34:56 UTC + 8h = 10:34 上海——若谁退回 slice 会露出 UTC 钟点 02:34（R68 的坑）
    await waitFor(() =>
      expect(screen.getByTestId("ui-case-recycled-at").textContent).toContain("2026-11-01 10:34"));
    // 假 toggle 钉这条：切过去必须真带 recycled=true（后端 UiCaseListIn.recycled 收这个参数）
    const listCalls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .map((c) => String(c[0]));
    expect(listCalls.some((u) => u.includes("/ui-cases?") && u.includes("recycled=true"))).toBe(true);
  });

  it("正常列表不许出现这两列（同字段在正常行上是最后编辑人，标成删除人即说谎）", async () => {
    // 正常视图的行照带 updated_by_name/updated_at——钉的是列渲染守卫，不是数据缺席
    mockBackend({ normal: [uiCase("c1", {
      updated_by: "u9", updated_by_name: "王小明", updated_at: "2026-11-01T02:34:56+00:00",
    })], recycled: [] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    expect(screen.queryByTestId("ui-case-recycled-by")).toBeNull();
    expect(screen.queryByTestId("ui-case-recycled-at")).toBeNull();
    expect(screen.queryByText("删除人")).toBeNull();
    expect(screen.queryByText("删除时间")).toBeNull();
  });
});

describe("回收站行操作（软删确认 / 输名彻底删除）", () => {
  it("行内操作对位 MS：操作列常驻圆形图标（打开/复制/删除）+ ⋯（定时/查看引用）", async () => {
    mockBackend({ normal: [uiCase("c1")], recycled: [] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    const tr = document.querySelector('tr[data-row-key="c1"]') as HTMLElement;
    const actions = within(tr).getByTestId("ui-case-row-actions");
    // 打开/复制/删除三枚圆形图标 + ⋯ 菜单入口
    expect(actions.querySelectorAll("button")).toHaveLength(4);
    expect(within(actions).getByTestId("ui-case-row-open").getAttribute("aria-label")).toBe("打开");
    expect(within(actions).getByTestId("ui-case-copy").getAttribute("aria-label")).toBe("复制");
    expect(within(actions).getByTestId("ui-case-del").getAttribute("aria-label")).toBe("删除");
  });

  it("正常视图删除入口：确认弹窗 → POST /ui-cases/{id}/delete 带 project_id", async () => {
    mockBackend({ normal: [uiCase("c1", { name: "旧登录" })], recycled: [] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await openRowMenu(0);
    fireEvent.click(screen.getByTestId("ui-case-del"));
    const ok = await screen.findByTestId("ui-case-del-ok");
    fireEvent.click(ok);
    await waitFor(() => expect(posts.some((p) =>
      p.url.includes("/ui-cases/c1/delete") && p.body.project_id === "p1")).toBe(true));
  });

  it("恢复：POST /ui-cases/{id}/restore 带 project_id", async () => {
    mockBackend({ normal: [], recycled: [uiCase("c9", { status: "recycled" })] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    expect(recycledToggle()).not.toBeNull();
    clickRecycled();
    await openRowMenu(0, "ui-case-restore");
    fireEvent.click(screen.getByTestId("ui-case-restore"));
    await waitFor(() => expect(posts.some((p) =>
      p.url.includes("/ui-cases/c9/restore") && p.body.project_id === "p1")).toBe(true));
  });

  it("彻底删除：名字没输对之前「我已确认」必须 disabled；逐字输对才放行且带 confirm_name", async () => {
    mockBackend({ normal: [], recycled: [uiCase("c9", { name: "旧用例", status: "recycled" })] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    expect(recycledToggle()).not.toBeNull();
    clickRecycled();
    await openRowMenu(0, "ui-case-purge");
    fireEvent.click(screen.getByTestId("ui-case-purge"));
    await screen.findByTestId("ui-case-purge-confirm");
    const ok = screen.getByTestId("ui-case-purge-ok") as HTMLButtonElement;
    expect(ok.disabled).toBe(true);
    // 前缀不算数：部分匹配照样 disabled（后端 confirm_name != c.name 是逐字相等）
    fireEvent.change(screen.getByTestId("ui-case-purge-confirm"), { target: { value: "旧用" } });
    expect((screen.getByTestId("ui-case-purge-ok") as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("ui-case-purge-confirm"), { target: { value: "旧用例" } });
    await waitFor(() =>
      expect((screen.getByTestId("ui-case-purge-ok") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("ui-case-purge-ok"));
    await waitFor(() => expect(posts.some((p) =>
      p.url.includes("/ui-cases/c9/purge")
      && p.body.project_id === "p1" && p.body.confirm_name === "旧用例")).toBe(true));
  });
});

// —— 回收 409「被场景引用」（后端 ui_case_delete 接上引用保护的前端半环）——
// 拦截 DOM 复用 CaseList.tsx 的 ScenarioRefsBlockModal（D86 同一份 DOM/文案），
// 这里钉的是 uiCases.tsx 接线：409 → 弹窗点名场景名；[仍要回收] → 第二个请求 force:true。
// 断言里的中文全部抄自 CaseList.tsx:62/69/73/83/89 与 uiCases.tsx 的 blurb，非发明文案。
const SCENARIOS = [
  { scenario_id: "s1", scenario_name: "下单主链路", step_keys: ["k1", "k2"] },
  { scenario_id: "s2", scenario_name: "回归集", step_keys: ["k9"] },
];

type DelBehavior = "blocked" | "blocked_then_ok";

function mockDeleteBehavior(rows: Row[], behavior: DelBehavior, fullCount = 2) {
  posts = [];
  listUrls = [];
  let deleteTried = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const resp = (json: unknown, status = 200) => deepResp(json, status);
    if (method === "POST" && url.includes("/ui-cases/c1/delete")) {
      deleteTried += 1;
      if (behavior === "blocked_then_ok" && deleteTried > 1) return resp({ ok: true });
      return resp({
        code: "referenced_by_scenario", message: "该用例被引用，不能回收",
        // 用例侧 details 顶层键是 case_id（ui_test/case_services.py _blocked）
        details: { case_id: "c1", count: fullCount, scenarios: SCENARIOS },
      }, 409);
    }
    if (method === "POST" && url.includes("/ui-cases/")) {
      posts.push({ url, body: JSON.parse(String(init?.body ?? "{}")) });
      return resp({ ok: true });
    }
    if (url.includes("/ui-modules?")) return resp({ tree: [], recycled: [] });
    if (url.includes("/projects/") && url.includes("/members")) {
      return resp({ items: [{ user_id: "u9", account: "lisi", name: "李四" }], next_cursor: null });
    }
    if (url.includes("/ui-cases?") && method === "GET") {
      listUrls.push(url);
      return resp({ items: url.includes("recycled=true") ? [] : rows, next_cursor: null });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

function deleteBodies(): Record<string, unknown>[] {
  return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
    .filter((c) => String(c[0]).includes("/ui-cases/c1/delete"))
    .map((c) => JSON.parse(String(c[1]?.body)) as Record<string, unknown>);
}

async function openBlockModal() {
  await openRowMenu(0);
  fireEvent.click(screen.getByTestId("ui-case-del"));
  fireEvent.click(await screen.findByTestId("ui-case-del-ok"));
}

describe("uiCases 回收 409「被场景引用」拦截弹窗", () => {
  // motion:false 同 CaseList.test.tsx:77-84：rc-motion 的 leave 动画在 jsdom 里不完成，
  // destroyOnHidden 关掉后的节点会永远留在 DOM，「弹窗关掉」这条断言就测不了。
  function renderPage(rows: Row[], behavior: DelBehavior, fullCount = 2) {
    mockDeleteBehavior(rows, behavior, fullCount);
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MemoryRouter><UiCasesPage /></MemoryRouter>
      </ConfigProvider>,
    );
  }

  it("409 明细可见：弹窗点名每个引用场景与命中步骤（场景名必须出现）", async () => {
    renderPage([uiCase("c1", { name: "被引用的用例" })], "blocked");
    await openBlockModal();
    const box = await screen.findByTestId("ui-case-scenario-block");
    // 抄 CaseList.tsx:81 的渲染形状「{场景名}」与 uiCases 传入的 subject
    expect(box.textContent).toContain("下单主链路");
    expect(box.textContent).toContain("k1、k2"); // CaseList.tsx:83 步骤 join("、")
    expect(box.textContent).toContain("回归集");
    // 抄 CaseList.tsx:69「被 N 个未回收场景引用」
    expect(box.textContent).toContain("未回收场景引用");
    // blurb 抄 uiCases.tsx 的 ScenarioRefsBlockModal blurb 参数
    expect(box.textContent).toContain("回收不会删除用例");
    expect(box.querySelector("a")?.getAttribute("href")).toBe("#/scene/s1"); // CaseList.tsx:81
  });

  it("count 大于列出条数 → 说明「等 N 个场景」（抄 CaseList.tsx:89）", async () => {
    renderPage([uiCase("c1")], "blocked", 7);
    await openBlockModal();
    expect((await screen.findByTestId("ui-case-scenario-block")).textContent).toContain("等 7 个场景");
  });

  it("点「仍要回收」→ 第二个请求 body force===true；成功后弹窗关闭", async () => {
    renderPage([uiCase("c1")], "blocked_then_ok");
    await openBlockModal();
    await screen.findByTestId("ui-case-scenario-block");
    // okText 抄 CaseList.tsx:63「仍要回收（会断掉这些步骤）」（antd 两字按钮自动空格，正则容忍）
    fireEvent.click(await screen.findByTestId("ui-case-scenario-block-force"));
    await waitFor(() => expect(deleteBodies().length).toBe(2));
    expect("force" in deleteBodies()[0]).toBe(false); // 第一段不带 force
    expect(deleteBodies()[1].force).toBe(true); // force 语义：重投带 force:true
    expect(deleteBodies()[1].project_id).toBe("p1");
    await waitFor(() => expect(screen.queryByTestId("ui-case-scenario-block")).toBeNull());
  });
});

// 第二十六轮：回收确认的后半句原先写「会拒绝并点名是哪些场景」——可后端对没有
// scenario:read 的调用方（D37 自定义角色可带 ui:case:delete 不带 scenario:read）刻意只报
// 数量不报名（ui_test/case_services.py:263 的 hidden 分支，details_hidden）。
// 两个分支都兑现的只有「拒绝 + 给出引用情况」，所以文案必须带上明细的权限前提。
describe("回收确认文案不许承诺两个后端分支都给不出的「点名」", () => {
  it("软删确认 content：逐字含限定句「（引用明细要 scenario:read 才看得到）」，逐字不含「点名是哪些场景」", async () => {
    mockBackend({ normal: [uiCase("c1", { name: "旧登录" })], recycled: [] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await openRowMenu(0);
    fireEvent.click(screen.getByTestId("ui-case-del"));
    // 确认框走 Modal.confirm 的独立 body root——从 ok 钮回溯到确认壳，只圈这段文案，
    // 不把别的弹窗（拦截弹窗正文也写「未回收场景引用」）卷进断言。
    const ok = await screen.findByTestId("ui-case-del-ok");
    const box = ok.closest(".ant-modal-confirm") as HTMLElement;
    // 杀什么：把 content 改回「…会拒绝并点名是哪些场景。」→ 前两红各钉一边
    // （旧句回来 not.toContain 红；限定句消失 toContain 红）。
    expect(box.textContent).not.toContain("点名是哪些场景");
    expect(box.textContent).toContain(
      "其若被未回收场景引用会拒绝回收，并给出引用情况（引用明细要 scenario:read 才看得到）。");
    // 前两句逐字不动（软删可恢复 + 彻底删除输名是 adbCases 同族手感）——逐字钉防连带改写
    expect(box.textContent).toContain("软删，可随时恢复；彻底删除需逐字确认名称。");
  });
});

// 第八道差集第二十三轮：本页原来取数失败只留一句「还没有 UI 用例」——而 listCases 是
// silent:true（api/ui.ts:95），连 toast 都没有，故障被演成实测零条。原 catch 的注释写着
// 「toast 已在 client 里弹」，那句注释本身就是假话。这条纪律（失败≠实测零）原样保留。
// D47-b 步5a 改的是脚注的计数腿：本页已接页码分页，「刷新失败保留旧行 + 上次取到 N 条」
// 与「游标非空 → 后面还有没取的」两条腿**有意退役**——页码模式下失败清行（陈旧行 + 新
// current 同屏是「我在第几页」的两把尺子，与后端禁 cursor+current 同罪，api.tsx 步4b 同款
// 理由），「共 N 条」改由服务端 total 经 ListPager 说出，rows.length/next_cursor 不再参与计数。
describe("取数失败摊开说 + 「共 N 条」只有服务端 total 这一张嘴", () => {
  /** 可翻故障的列表桩（runs.test.tsx 的 BackendOpts 句柄同款）：挂载后翻 fail 模拟
   *  「上一秒还好、这一秒取不到」。total===undefined 时响应不带 total 键（游标式真实形状）。 */
  interface ListBackend { fail?: boolean; total?: number | null; cursor?: string | null }
  function mockList(b: ListBackend = { total: 2 }): ListBackend {
    listUrls = [];
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/ui-modules?")) return deepResp({ tree: [], recycled: [] });
      if (url.includes("/members")) return deepResp({ items: [], next_cursor: null });
      if (b.fail) {
        return deepResp({ code: "db_error", message: "用例库挂了", details: null }, 500);
      }
      listUrls.push(url);
      const q = qsOf(url);
      const cur = Number(q.get("current") ?? "1");
      const size = Number(q.get("size") ?? "20");
      const pool = [uiCase("c1"), uiCase("c2")];
      const items = pool.slice((cur - 1) * size, (cur - 1) * size + size);
      const body: Record<string, unknown> = { items, next_cursor: b.cursor ?? null };
      if (b.total !== undefined) body.total = b.total;
      return deepResp(body);
    }) as unknown as typeof fetch;
    return b;
  }

  it("首屏 500：Alert 带后端原文，空态改口，脚注不报数，页脚不挂假分页器", async () => {
    mockList({ fail: true });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    const alert = await screen.findByTestId("ui-case-load-error");
    expect(document.body.textContent).toContain("用例库挂了");
    expect(document.body.textContent).toContain("用例列表没取到");
    expect(document.body.textContent).not.toContain("还没有 UI 用例");
    expect(document.body.textContent).toContain("本次列表加载失败，本行计数不作数");
    // 失败清 total（初值即 null）→ ListPager 整块不渲染，「共 0 条」的假象没有出口
    expect(screen.queryByTestId("list-pager")).toBeNull();
    expect(document.body.textContent).not.toContain("共 0 条");
    // 不给 ×：脚注（:288）与空态读同一个 loadError，加个 × 就是「把故障擦成还没有用例」的按钮
    expect(alert.querySelector(".ant-alert-close-icon")).toBeNull();
  });

  it("刷新失败清行清 total（旧「上次取到 N 条」腿随游标世界退役）：无行、页脚消失、脚注只说不作数", async () => {
    // 旧用例钉的是「刷新失败但行还在 → 脚注改口上次取到」——页码模式把这换成清行清 total：
    // 行留着 + current 指着新页，就是拿上一批行冒充当前页（api.tsx 步4b catch 的同款理由）。
    // 改断言不删用例：留行旧口径退役了，「失败不留谎脚注」这条纪律换了形状继续钉。
    const b = mockList(); // total=2、2 行落地
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(2));
    expect(document.body.textContent).toContain("共 2 条"); // ListPager 报的是服务端 total=2
    b.fail = true;
    clickRecycled(); // 无刷新钮，切视图同样重跑 load()
    await screen.findByTestId("ui-case-load-error");
    expect(screen.queryAllByTestId("ui-case-row-name")).toHaveLength(0);
    expect(screen.queryByTestId("list-pager")).toBeNull(); // 陈旧的「共 2 条」不许挂在空表上
    expect(document.body.textContent).not.toContain("共 2 条");
    expect(document.body.textContent).not.toContain("上次取到");
    expect(document.body.textContent).toContain("本次列表加载失败，本行计数不作数");
  });

  it("total=45 而行数 2：「共 45 条」只跟服务端 total；游标非空不再改口（旧 hasMore 腿退役）", async () => {
    // 旧用例「游标非空 → 后面还有没取的」退役：页码模式下下一页永远点得到，
    // 「还有没取的」不再是脚注能说的事，next_cursor 对界面零影响（这条拿 cursor:"c2" 钉死）。
    // 「共」的口径换了来源也照样钉：数字与屏上行数对不上正是「total 不许由行数现攒」的证明。
    mockList({ total: 45, cursor: "c2" });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(2));
    expect(screen.getByTestId("list-pager").textContent).toContain("共 45 条");
    expect(document.body.textContent).not.toContain("共 2 条"); // 行数不是总数
    expect(document.body.textContent).not.toContain("后面还有没取的"); // 游标不再驱动文案
  });

  it("响应没有 total 键（后端游标式形状）→ 页脚整块不渲染，不报「共 0 条」（⑥）", async () => {
    // 旧「游标为空才写共 2 条」的改写：脚注不再拿 rows.length 现攒「共」，
    // 总数只有服务端 total 这一张嘴——它缺席时 ListPager 宁可不渲染也不说「共 0 条」。
    mockList({ total: undefined });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(2));
    expect(screen.queryByTestId("list-pager")).toBeNull();
    expect(document.body.textContent).not.toContain("共 0 条");
    expect(document.body.textContent).not.toContain("共 2 条");
  });
});

// ── D47-b 步5a：点页码 / 切回收站的请求形状 ────────────────────────────────
describe("页码分页：点页码与切回收站的请求形状（D47-b 步5a）", () => {
  /** 页码一律走 .ant-pagination-item-N 类选择器：AntD 在两汉字按钮里插空格，文本断言不可用。 */
  function pager(): HTMLElement {
    return screen.getByTestId("list-pager");
  }
  function clickPage(n: number): void {
    fireEvent.click(pager().querySelector(`.ant-pagination-item-${n} a`) as Element);
  }
  const many = (n: number) => Array.from({ length: n }, (_, i) => uiCase("c" + (i + 1)));
  /** 表内行 id = 当前表格真实渲染的行（替换/追加语义只能从 DOM 看出来）。 */
  const rowKeys = () => Array.from(document.querySelectorAll("tbody tr[data-row-key]"))
    .map((tr) => tr.getAttribute("data-row-key"));
  /** 等第 before+1 条列表请求落地，返回它的 query（runs.test.tsx lastQuery 同款）。 */
  async function lastQuery(before: number): Promise<URLSearchParams> {
    await waitFor(() => expect(listUrls.length).toBe(before + 1));
    return qsOf(listUrls[listUrls.length - 1]);
  }

  it("② 点第 2 页 → 恰好一条 current=2（D127 换皮：多一条都红），行是替换不是追加", async () => {
    // 取数落地若把 load 的依赖改脏（items 进依赖），setRows → load 换身份 → effect 重跑 →
    // 多一条重置请求把第 2 页掀回第 1 页。数请求条数：点一次页码 = before+1，多一条都红。
    mockBackend({ normal: many(45), recycled: [], total: 45 });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(20));
    await new Promise((r) => setTimeout(r, 300));
    expect(listUrls).toHaveLength(1); // 挂载恰好一条（绊线的页码版复读，兜 ② 自身的前提）
    clickPage(2);
    const q = await lastQuery(1);
    expect(q.get("current")).toBe("2");
    expect(q.has("cursor")).toBe(false); // 后端 current+cursor 同传必 400
    // 替换语义：第 1 页 20 行必须下桌，屏上只剩第 21~40 行（append 变异会在这里数出 40 行）
    await waitFor(() => expect(rowKeys()).toEqual(
      Array.from({ length: 20 }, (_, i) => "c" + (i + 21))));
    expect(pager().querySelector(".ant-pagination-item-2.ant-pagination-item-active")).toBeTruthy();
    // 迟到的重置请求也要抓到：替换落地后请求总数仍恰好 2
    expect(listUrls).toHaveLength(2);
  });

  it("③ 停在第 3 页点回收站 → recycled=true 与 current=1 一起上线（唯一写入口的回页）", async () => {
    // 变异靶：toggleRecycled 里摘掉 setCurrent(1) → current 停在 3，回收集只有 1 行，
    // 第 3 页切片是空的——「切回收站把数据切没了」。正向对照（回收行真落地）同条钉住。
    mockBackend({ normal: many(65), recycled: [uiCase("c9", { status: "recycled" })], total: 65 });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(20));
    clickPage(3);
    const landed = await lastQuery(1);
    expect(landed.get("current")).toBe("3"); // 正对照：确实停在第 3 页，回页才有东西可回
    const before = listUrls.length;
    clickRecycled();
    const q = await lastQuery(before);
    expect(q.get("recycled")).toBe("true");
    expect(q.get("current")).toBe("1");
    await openRowMenu(0, "ui-case-restore");
    expect(rowKeys()).toEqual(["c9"]); // 回收集按 current=1 切出来就是这一行
  });
});

// ── 第五道差集（前端 fixture ↔ 后端 UiCaseOut）：负责人列的「有值」分支 ──────────────
// 背景：本文件 fixture（:40）owner_id 恒 null，uiCases.tsx:225-226 那列只画过「—」；
// 而 ui_test/schemas.py:292 `class UiCaseOut` 的 owner_id（:301）后端真填。shared/ownerName.test.ts 钉的是
// 纯函数，不构成页级证据（页面从没把真数据喂进 ownerLabel）。文案逐字抄 ownerName.ts:32/34，
// 口径对齐 adbCases.test.tsx:74/87。行锁定走 tr[data-row-key]（rowKey="id"，uiCases.tsx:179），
// 防「名字恰好出现在别处」的假绿。各自的 fetch 桩在 it 内自带，不动共用 fixture。
describe("负责人列有值分支（uiCases 页首次把真 owner_id 喂进 ownerLabel）", () => {
  const OUTSIDER = "3f2a9c81-77bd-4e6a-9d10-000000000000"; // slice(0,8)="3f2a9c81"

  /** 成员表给 u1「张三」，两行用例：u1（查得到）与局外人 uuid（查不到）。 */
  function mockOwnerView(): void {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/ui-modules?")) return deepResp({ tree: [], recycled: [] });
      if (url.includes("/projects/") && url.includes("/members")) {
        return deepResp({ items: [{ user_id: "u1", account: "zhangsan", name: "张三" }], next_cursor: null });
      }
      if (url.includes("/ui-cases?")) {
        return deepResp({ items: [
          uiCase("c1", { owner_id: "u1" }),
          uiCase("c2", { owner_id: OUTSIDER }),
        ], next_cursor: null });
      }
      throw new Error("未 mock 的请求: " + url);
    }) as unknown as typeof fetch;
  }

  function rowTr(id: string): HTMLElement {
    const tr = document.querySelector<HTMLElement>('tr[data-row-key="' + id + '"]');
    expect(tr).not.toBeNull();
    return tr as HTMLElement;
  }

  it("负责人列：成员表命中 owner_id=u1 → 那一列画「张三」，不是 id", async () => {
    mockOwnerView();
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    // 两行挂同名 testid：findByTestId 会 multiple 抛，按行数等（本文件 :366 同款）
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(2));
    // members 异步就绪（loading 帧画「…」），等 ready 帧
    await waitFor(() => expect(within(rowTr("c1")).queryByText("张三")).not.toBeNull());
    expect(rowTr("c1").textContent).not.toContain("…"); // 就绪后不许停在加载点
  });

  it("负责人列：owner_id 是成员表查不到的 uuid → 画「非项目成员 3f2a9c81」（短 id），不摊整串 uuid", async () => {
    mockOwnerView();
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(2));
    await waitFor(() =>
      expect(within(rowTr("c2")).queryByText("非项目成员 3f2a9c81")).not.toBeNull());
    expect(rowTr("c2").textContent).not.toContain(OUTSIDER); // uuid 摊出去就是 ownerName.ts 头注释量出的原缺陷
  });
});

// ── D180：切回收站的竞态窗口 ────────────────────────────────────────────────
// 点击同步翻 inRecycled，行却要等下一次 listCases 回包才换；那一格里**正常行会挂上
// 回收站模板**：「删除人」列把最后编辑人说成删除人，活行还长出恢复/彻底删除。回 500 时
// 行会被清掉（页码模式新口径，见 ② 的注释），但 shownRecycled 仍不翻——模板既不提前翻、
// 也不跟着失败翻。普通跑法量不到（请求立刻回包），所以把回收站那次请求挂成
// 手工 deferred：在途时断言、回包/回 500 后逐条观察。修法两半：
// 半 1 shownRecycled（模板跟数据走，失败不翻）由 ①②③ 钉；
// 半 2 行级 r.status 由 ④ 混合正对照钉——两半任一退回 inRecycled，本组都有用例红。
describe("D180 切回收站的竞态窗口（模板滞后于数据，不是滞后于点击）", () => {
  function okResp(json: unknown, status = 200): Response {
    return { ok: status < 400, status, json: async () => json } as unknown as Response;
  }
  function deferredResp() {
    let resolve!: (r: Response) => void;
    const promise = new Promise<Response>((r) => { resolve = r; });
    return { promise, resolve };
  }
  /** 正常列表立即回包（行照带 updated_by_name——钉的是渲染不是数据缺席），
   *  回收站那次 GET 挂在手工 deferred 上，由用例自己放行。
   *  liveRows 可换：⑤ 要的是「初始列表本来就空」那一格——表里有行时 antd 不渲染
   *  Empty，空态那条腿（uiCases.tsx:189）在本文件里一次都没进过分支（leg1 变异杀不死）。 */
  function mockRacyList(liveRows: Row[] | null = null) {
    listUrls = [];
    const dfd = deferredResp();
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/ui-modules?")) return deepResp({ tree: [], recycled: [] });
      if (url.includes("/members")) return deepResp({ items: [], next_cursor: null });
      if (url.includes("/ui-cases?")) {
        if (url.includes("recycled=true")) return dfd.promise;
        return deepResp({ items: liveRows ?? [uiCase("c1", {
          updated_by: "u9", updated_by_name: "最后编辑的老李",
          updated_at: "2026-11-01T02:34:56+00:00",
        })], next_cursor: null });
      }
      throw new Error("未 mock 的请求: " + url);
    }) as unknown as typeof fetch;
    return dfd;
  }
  function recycledCalls(): number {
    return (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => String(c[0]).includes("/ui-cases?") && String(c[0]).includes("recycled=true")).length;
  }
  function raceRowTr(id: string): HTMLElement {
    const tr = document.querySelector<HTMLElement>('tr[data-row-key="' + id + '"]');
    expect(tr).not.toBeNull();
    return tr as HTMLElement;
  }

  it("① 点回收站 + 列表在途：正常行不提前挂回收站模板——无删除人列、无恢复/彻底删除、不出现 updated_by_name", async () => {
    const dfd = mockRacyList();
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    clickRecycled();
    // 竞态窗口 = 回收站请求已发出、还没回包；waitFor 只是把「已在途」变成显式前提
    await waitFor(() => expect(recycledCalls()).toBe(1));
    expect(screen.queryByTestId("ui-case-recycled-by")).toBeNull();
    expect(screen.queryByTestId("ui-case-recycled-at")).toBeNull();
    // 活行的 ⋯ 展开后再负向断言：菜单收起时的「查不到」不算「这一行没有恢复/彻底删除」
    await openRowMenu(0);
    expect(screen.queryByTestId("ui-case-restore")).toBeNull();
    expect(screen.queryByTestId("ui-case-purge")).toBeNull();
    expect(screen.queryByText("删除人")).toBeNull();
    // 「最后编辑的老李」在正常视图的任何一列都不该出现；它一露面就是删除人列抢跑
    expect(document.body.textContent).not.toContain("最后编辑的老李");
    expect(document.body.textContent).not.toContain("回收站视图");
    // inRecycled 的本职不变：钮照实说「请求要什么」，不跟着模板滞后
    const toggle = recycledToggle();
    expect(toggle.getAttribute("aria-label") ?? toggle.textContent ?? "").toContain("退出回收站");
    // 放行收尾（空回收站）：行换掉、模板这时才许翻
    dfd.resolve(okResp({ items: [], next_cursor: null }));
    await waitFor(() => expect(screen.queryByTestId("ui-case-row-name")).toBeNull());
    expect(document.body.textContent).toContain("回收站是空的");
    expect(document.body.textContent).toContain("回收站视图");
  });

  it("② 点回收站 + 列表回 500（页码模式：清行）：模板不提前翻，加载失败提示照常", async () => {
    // D180 的不变量原样保住：shownRecycled 失败不翻——旧口径里它靠「留行 + 行还是正常模板」
    // 体现；页码模式失败清行后，它变成「屏上既没有行、也没有回收站列、也没有回收站视图字样」。
    // 「正常行保持正常模板」这条断言随留行口径一起退役（有意分歧，理由在 uiCases.tsx catch），
    // 换成「无行 + 模板不提前翻 + 加载失败提示照常」——改断言，不删用例。
    const dfd = mockRacyList();
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    clickRecycled();
    await waitFor(() => expect(recycledCalls()).toBe(1));
    dfd.resolve(okResp({ code: "db_error", message: "用例库挂了", details: null }, 500));
    await screen.findByTestId("ui-case-load-error");
    expect(document.body.textContent).toContain("用例列表加载失败");
    expect(document.body.textContent).toContain("用例库挂了");
    // 清行（页码模式新口径）：行不许留在屏上冒充回收站当前页
    expect(screen.queryAllByTestId("ui-case-row-name")).toHaveLength(0);
    expect(screen.queryByTestId("ui-case-recycled-by")).toBeNull();
    expect(screen.queryByTestId("ui-case-recycled-at")).toBeNull();
    expect(screen.queryByTestId("ui-case-restore")).toBeNull();
    expect(screen.queryByTestId("ui-case-purge")).toBeNull();
    // 清行后连菜单入口都没有：这一屏没有任何一行，回收动作无处可挂
    expect(screen.queryAllByTestId("ui-case-row-actions-more")).toHaveLength(0);
    expect(document.body.textContent).not.toContain("最后编辑的老李");
    expect(document.body.textContent).not.toContain("回收站视图");
    expect(document.body.textContent).not.toContain("回收站是空的"); // 失败不演空回收站
  });

  it("③ 请求成功落回回收站视图：两列与两钮照常出现（正向对照，防「永远不显示删除人」也全绿）", async () => {
    const dfd = mockRacyList();
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    clickRecycled();
    await waitFor(() => expect(recycledCalls()).toBe(1));
    dfd.resolve(okResp({ items: [uiCase("c9", {
      status: "recycled", updated_by: "u9", updated_by_name: "王小回收",
      updated_at: "2026-11-01T02:34:56+00:00",
    })], next_cursor: null }));
    await waitFor(() =>
      expect(screen.getByTestId("ui-case-recycled-by").textContent).toContain("王小回收"));
    // 02:34 UTC +8h = 10:34 上海（timefmt 换算顺带再过一遍）
    expect(screen.getByTestId("ui-case-recycled-at").textContent).toContain("2026-11-01 10:34");
    await openRowMenu(0, "ui-case-restore");
    expect(screen.getByTestId("ui-case-purge")).not.toBeNull();
    expect(document.body.textContent).toContain("回收站视图");
  });

  it("④ 混合数据正对照：回收站批次里混进 status:normal 的行 → 该行无删除人单元格、无恢复/彻底删除，只有正常视图的删除", async () => {
    // 后端正常不给混合数据（case_services.py:159 按 status 过滤），这条是给半 2 的
    // 「逐行身份」买的双保险：陈旧/混合数据也永远不会有彻底删除钮落到活行上。
    mockBackend({ normal: [uiCase("c1")], recycled: [
      uiCase("c9", { status: "recycled", updated_by: "u9", updated_by_name: "王小回收" }),
      uiCase("c8", { updated_by: "u9", updated_by_name: "最后编辑的老李" }),
    ] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    clickRecycled();
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(2));
    // 圆形图标常驻行面，逐行身份改按行 scope 取证：混进来的活行只有正常视图动作，
    // 没有恢复/彻底删除；真回收行恢复 + 彻底删除都在。
    expect(within(raceRowTr("c9")).getByTestId("ui-case-recycled-by").textContent).toContain("王小回收");
    expect(within(raceRowTr("c8")).queryByTestId("ui-case-restore")).toBeNull();
    expect(within(raceRowTr("c8")).queryByTestId("ui-case-purge")).toBeNull();
    expect(within(raceRowTr("c8")).getByTestId("ui-case-del")).not.toBeNull();
    // 删除人单元格不给画（落「—」）——这一条仍在行里，照旧按行 scope
    expect(within(raceRowTr("c8")).queryByTestId("ui-case-recycled-by")).toBeNull();
    // 真回收行：恢复 + 彻底删除都在
    expect(within(raceRowTr("c9")).getByTestId("ui-case-restore")).not.toBeNull();
    expect(within(raceRowTr("c9")).getByTestId("ui-case-purge")).not.toBeNull();
    expect(document.body.textContent).not.toContain("最后编辑的老李");
  });

  it("⑤ 空态那条腿：项目里本来就没用例 + 回收站请求在途 → 空态说「还没有 UI 用例」，不说「回收站是空的」", async () => {
    // 补的腿：leg1 变异（空态描述从 shownRecycled 退回 inRecycled，uiCases.tsx:189）在本
    // 文件里曾经杀不死——①②③④ 的初始列表恒带一行活用例，antd 有行就不渲染 Empty，
    // 那条腿一次都没进过分支。要量到它必须让**初始**列表就是空的。
    // 这一格是真的：空项目点回收站、回包未到，屏上没有任何回收行，
    // 「回收站是空的」是把「还没取到」说成「取到了、是空」（同族规则③）。
    // 只查表格自己那份空态（.ant-table-placeholder 圈住）：整页文本会被别的 Empty 满足，
    // 断言就门不住任何东西（scenes/api 同轮探针实测过的假把手）。
    const dfd = mockRacyList([]);
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(document.querySelector(".ant-table-placeholder")).not.toBeNull());
    const emptyDesc = () => document
      // 2026-11-22 空态改由 StateView 画（统一线稿插画 + 文案层级），不再是 antd Empty——
      // 占位单元格里没有 .ant-empty-description。契约不变：钉的仍是「占位区说了哪句话」，
      // 所以改读整个 .ant-table-placeholder 的文本，文案断言一个字不动。
      .querySelector(".ant-table-placeholder")?.textContent ?? "";
    expect(emptyDesc()).toContain("还没有 UI 用例");
    clickRecycled();
    await waitFor(() => expect(recycledCalls()).toBe(1)); // 已在途
    expect(emptyDesc()).not.toContain("回收站是空的");
    dfd.resolve(okResp({ items: [], next_cursor: null }));
    // 正对照：真取回空回收站后同一句必须改口，否则这条腿只是「永远不说」
    await waitFor(() => expect(emptyDesc()).toContain("回收站是空的"));
  });
});

describe("D213 UI 用例列表高级搜索 / 列设置", () => {
  const sentFilter = () => {
    const raw = qsOf(listUrls.at(-1)!).get("filter");
    return raw === null ? null : JSON.parse(raw);
  };

  it("应用「名称包含 冒烟」后下一次列表请求带条件 JSON，空条件时首次请求不带 filter", async () => {
    mockBackend({ normal: [uiCase("c1")], recycled: [], total: 1 });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    expect(qsOf(listUrls[0]).get("filter")).toBeNull();

    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const row = await within(panel).findByTestId("lt-cond-row");
    fireEvent.change(within(row).getByTestId("lt-val-text"), { target: { value: "冒烟" } });
    fireEvent.click(within(panel).getByTestId("lt-apply"));
    await waitFor(() => expect(listUrls).toHaveLength(2));
    expect(sentFilter()).toEqual({
      search_mode: "AND",
      conditions: [{ field: "name", operator: "CONTAINS", value: "冒烟" }],
    });
    // 高级搜索与回收站开关并行：条件在场不影响 recycled 轴
    clickRecycled();
    await waitFor(() => expect(qsOf(listUrls.at(-1)!).get("recycled")).toBe("true"));
    expect(sentFilter()).not.toBeNull();
  });

  it("列设置勾掉「优先级」只藏那一列（其余表头与行操作原样）", async () => {
    mockBackend({ normal: [uiCase("c1")], recycled: [], total: 1 });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    const thead = () => document.querySelector(".ant-table-thead")?.textContent ?? "";
    expect(thead()).toContain("优先级");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    // G04 起了「所属套件」列，面板清单跟着变（这是列集变更，不是冻结文案变更——
    // 句子与 testid 逐字未动）。顺序 = UI_CASE_COL_CHOICES 声明序。
    // F-14 补「环境」：它一直画在表上（本站 `:725` 的环境列）却不在清单里 ⇒ 用户既勾不掉
    // 也看不到，是台账站 3.2 记的 bug，不是这次新加的能力。补进来排在「启用」之后，
    // 与表上列序一致；负责人/更新时间仍 defaultHidden（清单里出现＝可勾，不代表默认可见）。
    expect(labels).toEqual(["名称", "优先级", "启用", "环境", "最近结果", "所属套件", "负责人", "更新时间", "步骤数", "标签", "定时"]);
    fireEvent.click(boxes[labels.indexOf("优先级")]);
    await waitFor(() => expect(thead()).not.toContain("优先级"));
    expect(thead()).toContain("最近结果");
    // 行操作列不吃列设置（它不在列清单里）：展开 ⋯ 仍能拿到删除入口 = 列没被一起裁掉
    await openRowMenu(0);
    expect(screen.getByTestId("ui-case-del")).not.toBeNull();
  });
});

// ── D273：UI 用例批量回收/恢复（正常视图批量回收，回收站批量恢复）────────────
// 与 api.tsx D251/D252 同口径。mockBackend 已按 recycled 切片并把 /ui-cases/ POST 全记录，
// 这里直接复用：勾选 → 确认 → posts 里出现 batch-delete/batch-restore + case_ids。
describe("uiCases 批量回收/恢复（D273）", () => {
  function boxes(): HTMLElement[] {
    return Array.from(document.querySelectorAll('.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
  }
  /** 批量入口 2026-12-11 从表上方横条改成行首竖排 ⋮ 菜单：勾选后先展开菜单，批量项才在 DOM 里。 */
  async function openBatch(): Promise<HTMLElement> {
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    return screen.findByTestId("ui-case-batch-bar");
  }

  it("勾 2 行 → 批量回收：POST batch-delete 带 case_ids；MEMBER 无删除位不渲染批量条", async () => {
    mockBackend({ normal: [uiCase("c1"), uiCase("c2"), uiCase("c3")], recycled: [] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findAllByTestId("ui-case-row-name");
    expect(screen.queryByTestId("ui-case-batch-bar")).toBeNull();
    fireEvent.click(boxes()[0]);
    fireEvent.click(boxes()[1]);
    expect((await openBatch()).textContent).toContain("批量处理（选中 2 项）");
    fireEvent.click(screen.getByTestId("ui-case-batch-delete"));
    fireEvent.click(await screen.findByRole("button", { name: "放入回收站" }));
    await waitFor(() => expect(posts.some((p) => p.url.includes("/ui-cases/batch-delete"))).toBe(true));
    const call = posts.find((p) => p.url.includes("/ui-cases/batch-delete"))!;
    expect(call.body.project_id).toBe("p1");
    expect([...(call.body.case_ids as string[])].sort()).toEqual(["c1", "c2"]);
    // 选择清空后：行首竖排 ⋮ 与批量菜单一起消失（没有勾选就没有批量入口）
    await waitFor(() => expect(screen.queryByTestId("batch-menu-trigger")).toBeNull());
    expect(screen.queryByTestId("ui-case-batch-bar")).toBeNull();
  });

  // F-11 之后这位成员的批量能力不再是「零」：-*:delete 摘掉删除位，但 * 仍命中
  // testplan:link:create（uiCases.tsx:132），勾选列因此跟着画（:804 的 canDelete || canLinkAdd）。
  // 不画勾选列，「添加到测试计划」对他永远点不到——行首竖排 ⋮ 要 selected 非空才出现。
  // 这条钉的还是「隐藏不是禁用」，只是被隐藏的那一项只剩批量回收。
  it("MEMBER（-*:delete）：无批量回收项；勾选列因 testplan:link:create 仍在，批量项给「添加到测试计划」", async () => {
    useAuth.setState({ project: MEMBER_PROJECT });
    mockBackend({ normal: [uiCase("c1")], recycled: [] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findAllByTestId("ui-case-row-name");
    expect(screen.queryByTestId("ui-case-batch-delete")).toBeNull();
    // 勾选列存在：一位成员一行一个勾。断言「画了」而不是「画了但置灰」——
    // 无权限的入口不渲染，有权限的入口必须点得动，两句话都在这条里。
    expect(boxes()).toHaveLength(1);
    fireEvent.click(boxes()[0]);
    await openBatch();
    // 菜单展开之后再断一次：未勾选时整个批量菜单不在 DOM，上面那句恒真、门不住任何东西，
    // 只有「菜单开着而没有回收项」才真的钉住「不渲染，不是 disabled」。
    expect(screen.queryByTestId("ui-case-batch-delete")).toBeNull();
    // 且这一位看到的批量项是「添加到测试计划」而不是回收（testid 与文案同源，两侧都对上）
    expect((await screen.findByTestId("ui-case-batch-plan")).textContent).toBe("添加到测试计划");
  });

  it("回收站视图勾行 → 批量恢复：POST batch-restore 带 case_ids", async () => {
    mockBackend({ normal: [], recycled: [uiCase("c9", { status: "recycled" }), uiCase("c8", { status: "recycled" })] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(document.body.textContent).toContain("还没有 UI 用例"));
    clickRecycled();
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(2));
    fireEvent.click(boxes()[0]);
    await openBatch();
    expect(screen.getByTestId("ui-case-batch-restore")).not.toBeNull();
    fireEvent.click(screen.getByTestId("ui-case-batch-restore"));
    const m = await waitFor(() => {
      const el = document.querySelector(".ant-modal-confirm") as HTMLElement | null;
      if (!el) throw new Error("确认框未出现");
      return el;
    });
    fireEvent.click(within(m).getByRole("button", { name: /^恢\s*复$/ }));
    await waitFor(() => expect(posts.some((p) => p.url.includes("/ui-cases/batch-restore"))).toBe(true));
    const call = posts.find((p) => p.url.includes("/ui-cases/batch-restore"))!;
    expect((call.body.case_ids as string[]).length).toBeGreaterThan(0);
  });
});

// ── D303：左侧模块树 ────────────────────────────────────────────────────────
// 后端 /ui-modules 五端点与 unfiled_only 早就在（module_services.py / UiCaseListIn），
// 前端此前零使用——「端点存在而界面没入口」对 UI 用例页是同一笔账。这组钉四件事：
// ① 树真的画出来（模块名 + 直属计数徽标 + 两个视图入口）；
// ② 点模块 → 列表请求带 module_id 且 current 回 1（筛选唯一写入口的另一条腿）；
// ③ 点「未分类」→ unfiled_only=true 且**不带** module_id（两个筛子不许同时上线）；
// ④ 徽标口径提示在场（UI 树 count 是元素+用例合计，本页只列用例）。
describe("D303 左树：选中模块 / 未分类 / 徽标口径", () => {
  // D423：桩节点补上后端真发的分项字段（UiModuleNode.element_count/case_count，
  // count = 两者之和）。登录模块 2 元素 + 3 用例 = 5，子模块 0 + 1 = 1。
  const TREE = [{
    id: "m1", parent_id: null, name: "登录模块", sort: 0, status: "normal", count: 5,
    element_count: 2, case_count: 3,
    children: [{
      id: "m2", parent_id: "m1", name: "子模块A", sort: 0, status: "normal", count: 1,
      element_count: 0, case_count: 1, children: [],
    }],
  }];

  it("树画出模块名与直属计数徽标；点父模块 → module_id=m1、current 回 1", async () => {
    mockBackend({ normal: [uiCase("c1", { module_id: "m1" })], recycled: [], modules: TREE });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    // 两个视图入口 + 模块节点都在（叶子节点 defaultExpandAll 后可见）
    expect(screen.getByTestId("module-all").textContent).toContain("全部用例");
    expect(screen.getByTestId("module-unfiled").textContent).toContain("未分类");
    // 树是第二条请求（/ui-modules），列表先回不代表树已回：全量并行跑时这里曾偶发红。
    // 用 findBy 等它落地，不靠"渲染顺序恰好"。
    // D423：徽标改读 case_count（纯用例数，直属）——合成数 5（2 元素 + 3 用例）换成 3。
    expect((await screen.findByTestId("module-count-登录模块")).textContent).toBe("3");
    expect(await screen.findByText("子模块A")).not.toBeNull();

    const before = listUrls.length;
    fireEvent.click(screen.getByText("登录模块"));
    await waitFor(() => expect(listUrls.length).toBe(before + 1));
    const q = qsOf(listUrls[listUrls.length - 1]);
    expect(q.get("module_id")).toBe("m1");
    expect(q.get("current")).toBe("1");
    expect(q.has("unfiled_only")).toBe(false);
  });

  it("点子模块只发 deltas 一个 id（直属口径，不发 module_ids 数组、不展开子孙）", async () => {
    mockBackend({ normal: [], recycled: [], modules: TREE });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    // 两条独立请求要各等各的：列表落地（空态出现）只说明 /ui-cases 回了，树是 /ui-modules
    // 那条，全量并行跑时它可能还在途 —— 同 describe 里「树是第二条请求」那条腿就是为这个洞
    // 改成 findBy 的，本条当时漏改，点 `子模块A` 会 getByText 拿不到节点（2026-12-06 全量跑实测红）。
    await waitFor(() => expect(document.body.textContent).toContain("还没有 UI 用例"));
    const before = listUrls.length;
    await screen.findByText("子模块A");
    fireEvent.click(screen.getByText("子模块A"));
    await waitFor(() => expect(listUrls.length).toBe(before + 1));
    const q = qsOf(listUrls[listUrls.length - 1]);
    expect(q.get("module_id")).toBe("m2");
    expect(q.has("module_ids")).toBe(false);
  });

  it("点「未分类」→ unfiled_only=true，且 module_id 不上线（两个筛子不同时在场）", async () => {
    mockBackend({ normal: [uiCase("c2", { module_id: null })], recycled: [], modules: TREE });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    // 先选一个模块，再切未分类：旧 module_id 必须被清掉（互斥）
    // 树节点等 /ui-modules，不等 /ui-cases（上面等的正是后者）；`module-unfiled` 是常驻壳
    // 不用等，数据节点要等 —— 同上一条腿的红就是这个形状。
    await screen.findByText("登录模块");
    fireEvent.click(screen.getByText("登录模块"));
    await waitFor(() => expect(qsOf(listUrls[listUrls.length - 1]).get("module_id")).toBe("m1"));
    fireEvent.click(screen.getByTestId("module-unfiled"));
    await waitFor(() => {
      const q = qsOf(listUrls[listUrls.length - 1]);
      expect(q.get("unfiled_only")).toBe("true");
    });
    const q = qsOf(listUrls[listUrls.length - 1]);
    expect(q.has("module_id")).toBe(false);
  });

  // D423：徽标口径从「元素 + 用例合计」统一成「纯用例数」（case_count）后，
  // 口径提示必须改口——旧句子在新口径下就是说谎。
  it("徽标口径提示：徽标 = 直属未回收 UI 用例数——工具提示必须说这句话", async () => {
    mockBackend({ normal: [], recycled: [], modules: TREE });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("module-count-登录模块");
    fireEvent.mouseEnter(screen.getByTestId("module-count-登录模块"));
    // antd Tooltip 挂 body：等它出现再说，不靠「有 tooltip 类名」猜
    await waitFor(() => {
      expect(document.body.textContent).toContain("未回收 UI 用例数（直属，不含子模块）");
    });
    // 旧口径句一个字不许残留（合成口径时代的话）
    expect(document.body.textContent).not.toContain("元素 + UI 用例合计");
  });

  // D423 · A11（一棵树只许一把尺）跨行不变量门。
  // 阳性对照（先立门再验它抓得住坏版本的规程，同「0 发现」教训）：
  // 旧实现在这里必红——旧根行 = totalCount（列表 total，桩给 9），旧子行徽标 = count
  // （5 与 1），9 ≠ 5+1；新实现根行自算 Σcase_count（3+1=4）。下面的期望数字
  // 是**新口径**的算术（3+1），桩里 count 之和（6）与列表 total（9）是三个互不相等的
  // 数——门若被改回旧实现（读任意外部数或读合成键），两处断言同时红。
  it("A11：「全部用例」行 = 树内子行同键之和（3+1=4），既不读合成数 6 也不读列表 total 9", async () => {
    mockBackend({ normal: [], recycled: [], total: 9, modules: TREE });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    // 三个数互异：徽标 3/1（case_count）、Σcount=6（合成）、列表 total=9。
    expect((await screen.findByTestId("module-count-登录模块")).textContent).toBe("3");
    expect((await screen.findByTestId("module-count-子模块A")).textContent).toBe("1");
    const root = screen.getByTestId("module-total");
    expect(root.textContent).toBe("4"); // 3 + 1 = Σcase_count，同键同口径
    expect(root.textContent).not.toBe("6"); // 不许滑回元素+用例合成口径
    expect(root.textContent).not.toBe("9"); // 不许再读列表 total（两把尺子的根源）
  });
});

// ── D307：批量移动到模块 ────────────────────────────────────────────────────
// 模块维度的「移动」这一半（D303 落了树与筛选）。端点全有或全无，前端只负责把用户
// 勾的这一批 + 落点如实发出去；「未分类」= 不带 module_id（不是 module_id: null 的键）。
describe("D307 批量移动到模块", () => {
  const TREE = [{ id: "m1", parent_id: null, name: "登录模块", sort: 0, status: "normal",
    count: 0, children: [] }];

  function boxes(): HTMLElement[] {
    return Array.from(document.querySelectorAll(
      '.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
  }
  /** 批量入口 2026-12-11 收进行首竖排 ⋮ 菜单：勾选后先展开菜单，批量项才在 DOM 里。 */
  async function openBatch(): Promise<HTMLElement> {
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    return screen.findByTestId("ui-case-batch-bar");
  }

  it("勾 2 行 → 选模块 → POST batch-move 带 case_ids + module_id", async () => {
    mockBackend({ normal: [uiCase("c1"), uiCase("c2")], recycled: [], modules: TREE });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(2));
    fireEvent.click(boxes()[0]);
    fireEvent.click(boxes()[1]);
    await openBatch();
    fireEvent.click(screen.getByTestId("ui-case-batch-move"));

    // 按 testid 找唯一落点（document.querySelector(".ant-modal-content") 会撞上前一用例
    // 残留的静态确认框——它们挂在 body 的独立 root 上）
    const target = await screen.findByTestId("ui-case-move-target");
    fireEvent.mouseDown(target.querySelector(".ant-select-selector") as Element);
    const opt = await waitFor(() => {
      const o = Array.from(document.querySelectorAll(".ant-select-item-option"))
        .find((e) => (e.textContent ?? "").includes("登录模块"));
      if (!o) throw new Error("下拉里没有登录模块");
      return o as HTMLElement;
    });
    fireEvent.click(opt);
    fireEvent.click(screen.getByTestId("ui-case-move-ok"));

    await waitFor(() => expect(posts.some((p) => p.url.includes("/ui-cases/batch-move"))).toBe(true));
    const call = posts.find((p) => p.url.includes("/ui-cases/batch-move"))!;
    expect((call.body.case_ids as string[]).sort()).toEqual(["c1", "c2"]);
    expect(call.body.module_id).toBe("m1");
  });

  it("落点留「未分类」→ 请求里**没有** module_id 这个键（不是 null 值）", async () => {
    mockBackend({ normal: [uiCase("c1")], recycled: [], modules: TREE });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    fireEvent.click(boxes()[0]);
    await openBatch();
    fireEvent.click(screen.getByTestId("ui-case-batch-move"));
    await screen.findByTestId("ui-case-move-target");
    fireEvent.click(screen.getByTestId("ui-case-move-ok"));
    await waitFor(() => expect(posts.some((p) => p.url.includes("/ui-cases/batch-move"))).toBe(true));
    const call = posts.find((p) => p.url.includes("/ui-cases/batch-move"))!;
    expect("module_id" in call.body).toBe(false);
  });
});

// ── D308：启用/停用（列表直切） ───────────────────────────────────────────────
// D306 的裁定（停用拒绝入列）需要「停用」真的可操作：此前 enabled 只有新建时的默认
// true，列表只显示标签、详情页连字都不提——拦截永远不触发的功能等于没有。
// 这组钉两半：① 有 update 位 → 开关（点一下 PATCH enabled=false 且那一格跟着变）；
// ② 没 update 位 → 只读标签（隐藏不是禁用，§11.11）。
describe("D308 列表启用开关", () => {
  it("有 update 位：启用列是开关，点一下 PATCH enabled=false", async () => {
    mockBackend({ normal: [uiCase("c1")], recycled: [] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    const sw = await screen.findByTestId("ui-case-enabled-c1");
    expect(sw.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(sw);
    await waitFor(() => expect(posts.some((p) => p.url.includes("/ui-cases/c1")
      && p.body.enabled === false)).toBe(true));
    // 乐观更新：这一格立刻翻转（不等重拉）
    await waitFor(() => expect(screen.getByTestId("ui-case-enabled-c1")
      .getAttribute("aria-checked")).toBe("false"));
  });

  it("READONLY：没有开关，只剩「启用」标签（隐藏不是禁用）", async () => {
    useAuth.setState({
      user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
      project: READONLY_PROJECT, ready: true,
    });
    mockBackend({ normal: [uiCase("c1")], recycled: [] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    expect(screen.queryByTestId("ui-case-enabled-c1")).toBeNull();
    expect(document.body.textContent).toContain("启用");
  });
});

// ── D396：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）────────────────
// 205 条 = 两页拉取（200 + 5）。mockBackend 已按 size/current 真切片并报 total。
describe("D396 表头全选范围", () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => uiCase("c" + (i + 1)));
  const size200Calls = (): number => listUrls.filter((u) =>
    u.includes("/ui-cases?") && qsOf(u).get("size") === "200").length;
  function renderPage(): void {
    render(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MemoryRouter><UiCasesPage /></MemoryRouter>
      </ConfigProvider>,
    );
  }
  /** 批量入口 2026-12-11 收进行首竖排 ⋮ 菜单：勾选后先展开菜单，批量项才在 DOM 里。 */
  async function openBatch(): Promise<HTMLElement> {
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    return screen.findByTestId("ui-case-batch-bar");
  }

  it("选择所有数据：按 200/页翻页拉全量，批量回收带全部 205 个 id", async () => {
    mockBackend({ normal: many(205), recycled: [], total: 205 });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 205 条"));

    fireEvent.click(screen.getByTestId("ui-case-sel-scope"));
    await waitFor(() => expect(screen.getByTestId("ui-case-sel-menu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("ui-case-sel-menu")).getByText("选择所有数据（共 205 条）"));
    // 全选要先按 200/页把 205 条拉回来（异步）：等行复选框落成勾上再展开菜单。
    await waitFor(() => {
      const bx = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=checkbox]"));
      expect(bx.length > 0 && bx.every((b) => b.checked)).toBe(true);
    });
    expect((await openBatch()).textContent).toContain("批量处理（选中 205 项）");
    expect(size200Calls()).toBe(2); // 200 + 5 两页

    fireEvent.click(screen.getByTestId("ui-case-batch-delete"));
    const titles = await screen.findAllByText("把选中的 205 条用例放入回收站？");
    fireEvent.click(within(titles.at(-1)!.closest(".ant-modal") as HTMLElement)
      .getByRole("button", { name: "放入回收站" }));
    await waitFor(() => {
      const call = posts.find((p) => p.url.includes("/ui-cases/batch-delete"));
      expect(call).toBeTruthy();
      expect((call!.body as { case_ids: string[] }).case_ids.length).toBe(205);
    });
  });

  it("选择可见数据：只勾当前页 20 条，不发 size=200 的翻页请求", async () => {
    mockBackend({ normal: many(205), recycled: [], total: 205 });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 205 条"));
    const before = size200Calls();

    fireEvent.click(screen.getByTestId("ui-case-sel-scope"));
    await waitFor(() => expect(screen.getByTestId("ui-case-sel-menu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("ui-case-sel-menu")).getByText("选择可见数据（共 20 条）"));
    await waitFor(() => {
      const bx = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=checkbox]"));
      expect(bx.length > 0 && bx.every((b) => b.checked)).toBe(true);
    });
    expect((await openBatch()).textContent).toContain("批量处理（选中 20 项）");
    expect(size200Calls()).toBe(before);
  });
});
// ── G04：套件维度（所属套件列 / 套件筛选 / 批量编组）────────────────────────────
// 钉五件容易说谎的事：
// ① 列的名字三档全是真话：行内回填名 → 套件列表兜底名 → 截断 id，永不现编；
//    suite_id=null 画「未编组」（数据口径句）；
// ② 筛选下拉里有「未编组」且发送时翻成 suite_unfiled_only（G04 ①-c 换向：后端谓词按
//    契约补位后，哨兵本体仍绝不上线——等值时代它会被当字面 id 查出空表，亮着的筛子配
//    空结果就是说谎；翻译发生在 buildListQuery，这一腿钉的就是「翻译没发生」的谎）；
// ③ 选中套件后列表请求真的带 suite_id（不带就是点了没反应的假筛子），空结果走
//    「当前筛选下没有 UI 用例」+ 清除筛选（D427 口径，清除连套件轴一起清），
//    清除后请求回到不带 suite_id；回收站视图里整条筛选不渲染；
// ④ batch-suite 恰好一次 POST、body 逐字 {project_id, case_ids, suite_id}；移出必须带
//    suite_id:null 这个键（缺键的「不改」式误读在这个端点不存在，但键在不在仍是合同）；
// ⑤ 全有或全无：404 失败路径绝不演成「移了一半」（成功句子只在 await 之后出现）。
describe("G04 套件列/筛选/批量编组", () => {
  const SUITES = [{ id: "s1", name: "回归集" }, { id: "s2", name: "冒烟集" }];
  const boxes = (): HTMLElement[] => Array.from(
    document.querySelectorAll(".ant-table-tbody tr.ant-table-row input[type=\"checkbox\"]"),
  ) as HTMLElement[];

  /** 展开套件筛选/落点下拉并按文案点选项（runs/D307 同款把手，多处复用故提成局部件）。 */
  async function pickOption(testId: string, text: string): Promise<void> {
    const sel = await screen.findByTestId(testId);
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    const opt = await waitFor(() => {
      const o = Array.from(document.querySelectorAll(".ant-select-item-option"))
        .find((e) => (e.textContent ?? "").includes(text));
      if (!o) throw new Error("下拉里没有" + text);
      return o as HTMLElement;
    });
    fireEvent.click(opt);
  }

  it("列三档：回填名照画 / 行内缺名落套件列表兜底 / 两摞都没有截断 id；null 画「未编组」", async () => {
    mockBackend({ normal: [
      uiCase("c1", { suite_id: "s1", suite_name: "回归集" }),
      uiCase("c2", { suite_id: "s2" }), // 行内没带名字 → 兜底「冒烟集」
      uiCase("c3", { suite_id: "s-gone-0123456789" }), // 查无此套件 → 截断 id
      uiCase("c4"), // suite_id null → 未编组
    ], recycled: [], suites: SUITES });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(4));
    expect(screen.getByTestId("ui-case-suite-c1").textContent).toBe("回归集");
    expect(screen.getByTestId("ui-case-suite-c2").textContent).toBe("冒烟集");
    expect(screen.getByTestId("ui-case-suite-c3").textContent).toBe("s-gone-0…");
    expect(screen.getByTestId("ui-case-suite-c4").textContent).toBe("未编组");
  });

  it("筛选带 suite_id 且行跟着变；下拉里有「未编组」（谓词到位后必须有）；× 清除后请求回到不带", async () => {
    mockBackend({ normal: [
      uiCase("c1", { suite_id: "s1", suite_name: "回归集" }),
      uiCase("c2", { suite_id: "s2", suite_name: "冒烟集" }),
    ], recycled: [], suites: SUITES });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findAllByTestId("ui-case-row-name");

    const sel = await screen.findByTestId("ui-case-filter-suite");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    await waitFor(() => {
      const found = Array.from(document.querySelectorAll(".ant-select-item-option-content"))
        .some((n) => (n.textContent ?? "").includes("回归集"));
      expect(found).toBe(true);
    });
    // G04 ①-c 换向腿：后端补上 suite_unfiled_only 谓词（并行后端任务，契约同族先例
    // unfiled_only → module_id.is_(None)）后，「未编组」从**假选项**变成**必须存在**的
    // 一档——这条当年钉「没有未编组」（等值谓词时代假选项=假筛子），现在钉的是谓词到位
    // 而选项没跟上（用户到不了这一档，只能眼看全量）。换向的正当性逐字记在交付报告：
    // 它是那条必须跟着谓词一起换向的断言，留着旧负向腿才是纵容界面落后于谓词。
    const allOpts = Array.from(document.querySelectorAll(".ant-select-item-option-content"))
      .map((n) => n.textContent ?? "");
    expect(allOpts.some((t) => t.includes("未编组"))).toBe(true);
    const opt = Array.from(document.querySelectorAll(".ant-select-item-option"))
      .find((e) => (e.textContent ?? "").includes("回归集")) as HTMLElement;
    fireEvent.click(opt);

    await waitFor(() => expect(qsOf(listUrls[listUrls.length - 1]).get("suite_id")).toBe("s1"));
    // 桩按等值真切片：屏上只剩 c1（点了要真生效）。findAll 而不是 getBy——同一时刻
    // 表格里若还没收敛会「Found multiple」，长度断言才是同步点。
    await waitFor(() => {
      const names = screen.getAllByTestId("ui-case-row-name").map((n) => n.textContent);
      expect(names).toEqual(["登录冒烟c1"]);
    });

    // allowClear 的 × 清除：请求回到「根本没有 suite_id 这个键」，行回来两条。
    listUrls.length = 0;
    const clearBtn = sel.querySelector(".ant-select-clear") as HTMLElement;
    expect(clearBtn).toBeTruthy();
    fireEvent.mouseDown(clearBtn);
    await waitFor(() => expect(listUrls.length).toBeGreaterThan(0));
    expect(qsOf(listUrls[listUrls.length - 1]).has("suite_id")).toBe(false);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(2));
  });

  it("筛选到空表：说「当前筛选下没有 UI 用例」而不是「还没有」；空态清除筛选连套件轴一起清", async () => {
    // 桩里没有任何用例属于 s2 —— 选「冒烟集」必空。
    mockBackend({ normal: [uiCase("c1", { suite_id: "s1", suite_name: "回归集" })],
      recycled: [], suites: SUITES });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    await pickOption("ui-case-filter-suite", "冒烟集");
    await waitFor(() => expect(document.body.textContent).toContain("当前筛选下没有 UI 用例"));
    expect(document.body.textContent).not.toContain("还没有 UI 用例");
    listUrls.length = 0;
    fireEvent.click(screen.getByTestId("ui-case-empty-clear"));
    await waitFor(() => expect(listUrls.length).toBeGreaterThan(0));
    expect(qsOf(listUrls[listUrls.length - 1]).has("suite_id")).toBe(false);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(1));
  });

  it("回收站视图不渲染套件筛选（列表根本不读这条轴，留着就是亮着不生效的假筛子）", async () => {
    mockBackend({ normal: [uiCase("c1", { suite_id: "s1" })],
      recycled: [uiCase("c9", { status: "recycled", suite_id: "s1" })], suites: SUITES });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    expect(screen.getByTestId("ui-case-filter-suite")).toBeTruthy();
    clickRecycled();
    await waitFor(() => expect(screen.getByTestId("ui-case-recycled-by")).toBeTruthy());
    expect(screen.queryByTestId("ui-case-filter-suite")).toBeNull();
  });

  it("移入套件：恰好一次 POST batch-suite，body 逐字 {project_id, case_ids, suite_id}；回执读 moved", async () => {
    mockBackend({ normal: [uiCase("c1"), uiCase("c2")], recycled: [], suites: SUITES });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(2));
    fireEvent.click(boxes()[0]);
    fireEvent.click(boxes()[1]);
    await openUiCaseBatchMenu();
    fireEvent.click(screen.getByTestId("ui-case-batch-suite"));
    await pickOption("ui-case-suite-target", "冒烟集");
    fireEvent.click(screen.getByTestId("ui-case-suite-ok"));
    await waitFor(() => expect(posts.some((p) => p.url.includes("/ui-cases/batch-suite"))).toBe(true));
    // 恰好一次（双击/重放把「移了两次」演给后端看是不允许的）。
    expect(posts.filter((p) => p.url.includes("/ui-cases/batch-suite"))).toHaveLength(1);
    const call = posts.find((p) => p.url.includes("/ui-cases/batch-suite"))!;
    expect(Object.keys(call.body).sort()).toEqual(["case_ids", "project_id", "suite_id"]);
    expect(call.body.project_id).toBe("p1");
    expect((call.body.case_ids as string[]).sort()).toEqual(["c1", "c2"]);
    expect(call.body.suite_id).toBe("s2");
    // 提示句子读 moved 回执（桩按 case_ids 长度给 moved=2），并点名目标套件。
    await waitFor(() => expect(document.body.textContent).toContain("已移入「冒烟集」，共 2 条用例"));
  });

  it("移出套件：确认框 → POST 带 suite_id:null（键必须在，不是省略）+「回到未编组」句", async () => {
    mockBackend({ normal: [uiCase("c1", { suite_id: "s1" })], recycled: [], suites: SUITES });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    fireEvent.click(boxes()[0]);
    await openUiCaseBatchMenu();
    fireEvent.click(screen.getByTestId("ui-case-batch-unassign"));
    const titles = await screen.findAllByText("把选中的 1 条用例移出套件？");
    const modal = titles.at(-1)!.closest(".ant-modal") as HTMLElement;
    fireEvent.click(within(modal).getByRole("button", { name: "移出套件" }));
    await waitFor(() => expect(posts.some((p) => p.url.includes("/ui-cases/batch-suite"))).toBe(true));
    const call = posts.find((p) => p.url.includes("/ui-cases/batch-suite"))!;
    expect("suite_id" in call.body).toBe(true);
    expect(call.body.suite_id).toBe(null);
    expect(call.body.case_ids).toEqual(["c1"]);
    await waitFor(() => expect(document.body.textContent)
      .toContain("已移出套件，1 条用例回到未编组（用例本身没删）"));
  });

  it("全有或全无：batch-suite 404 整批不动 → 绝不说「已移入」", async () => {
    mockBackend({ normal: [uiCase("c1"), uiCase("c2")], recycled: [], suites: SUITES, suiteFail: true });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(2));
    // 兄弟用例的 toast 残根先摘干净：antd message 挂在 body 独立 root，cleanup 管不到，
    // 「已移入/回到未编组」会串进本用例的负向断言（实测红过）。只摘 notice 节点、
    // 不动 holder —— message.destroy() 会把后续 toast 一并打死（也实测红过）。
    document.querySelectorAll(".ant-message-notice").forEach((n) => n.remove());
    fireEvent.click(boxes()[0]);
    fireEvent.click(boxes()[1]);
    await openUiCaseBatchMenu();
    fireEvent.click(screen.getByTestId("ui-case-batch-suite"));
    await pickOption("ui-case-suite-target", "回归集");
    fireEvent.click(screen.getByTestId("ui-case-suite-ok"));
    await waitFor(() => expect(posts.some((p) => p.url.includes("/ui-cases/batch-suite"))).toBe(true));
    // 给失败 toast 一拍落地，再钉成功句子必须不在——「部分成功」的谎就是这么被演出来的。
    await new Promise((r) => setTimeout(r, 150));
    expect(document.body.textContent).not.toContain("已移入");
    expect(document.body.textContent).not.toContain("回到未编组");
  });
});

// ── G04 ①-b / ①-c：?suite= 接手 与「未编组」翻译 ────────────────────────────────
// 钉四件容易说谎的事：
// ① ?suite=<id> 首屏真的接成筛选轴（不接手 = 链接是死链，套件页那个跳转入口在说谎）；
// ② 「未编组」下发的是 suite_unfiled_only=true，哨兵 "__unfiled__" 绝不出现在任何请求里
//    （等值时代它会被当字面 id 查出空表 = 亮着的假筛子），且与 suite_id 互斥、
//    并进跨页全选的指纹（shift 后还按旧轴答数就是答非所问）；
// ③ 地址里指着一个查无此物的套件 id 时坦白（Alert + 一键清除），既不现编名字也不偷偷清；
// ④ 筛选条与 URL 说的是同一句话（state→URL 的 replace 镜像）：清掉筛选地址必须跟着瘦，
//    刷新复现的是屏上那套筛选而不是首屏快照。
describe("G04 ①-b/①-c ?suite= 接手与未编组翻译", () => {
  const SUITES = [{ id: "s1", name: "回归集" }, { id: "s2", name: "冒烟集" }];
  // 25 字符 = 200/页 + 1 条尾page，fetchAllIds 恰好两轮（同 D396 的 205 条手法）。
  const many = (n: number, over: Partial<Row> = {}) =>
    Array.from({ length: n }, (_, i) => uiCase("c" + (i + 1), over));

  /** 带初始地址渲染（?suite= 的接手只有走真实 router 入口才测得出来）。 */
  function renderAt(entry: string): void {
    render(<MemoryRouter initialEntries={[entry]}><UiCasesPage /></MemoryRouter>);
  }

  /** 展开套件筛选并按文案点选项（上一 describe 同款把手，跨 describe 不可见故重声明）。 */
  async function pickOption(testId: string, text: string): Promise<void> {
    const sel = await screen.findByTestId(testId);
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    const opt = await waitFor(() => {
      const o = Array.from(document.querySelectorAll(".ant-select-item-option"))
        .find((e) => (e.textContent ?? "").includes(text));
      if (!o) throw new Error("下拉里没有" + text);
      return o as HTMLElement;
    });
    fireEvent.click(opt);
  }

  /** 当前所有 fetch 调用里是否有人把哨兵当字面 id 发了出去。 */
  function sentinelShipped(): boolean {
    return (global.fetch as unknown as { mock: { calls: unknown[][] } }).mock.calls
      .some((c) => String(c[0]).includes("__unfiled__"));
  }

  // 它在拦什么谎：套件页精心放了跳转入口、地址也带过来了，落地页却装看不见——
  // 用户看到「全量」会以为套件里就这些，跳转入口的存在本身就成了谎言的一部分。
  it("首屏 ?suite=s1 接成筛选轴：第一批请求就带 suite_id=s1 且行跟着切片", async () => {
    mockBackend({ normal: [
      uiCase("c1", { suite_id: "s1", suite_name: "回归集" }),
      uiCase("c2", { suite_id: "s2", suite_name: "冒烟集" }),
    ], recycled: [], suites: SUITES });
    renderAt("/ui/cases?suite=s1");
    // 不是「渲染后补一枪」：挂载首发的列表请求就必须带轴，接手发生在取数之前。
    await waitFor(() => expect(listUrls.length).toBeGreaterThan(0));
    expect(qsOf(listUrls[0]).get("suite_id")).toBe("s1");
    await waitFor(() => {
      const names = screen.getAllByTestId("ui-case-row-name").map((n) => n.textContent);
      expect(names).toEqual(["登录冒烟c1"]);
    });
  });

  // 它在拦什么谎：界面上选中的是「未编组」、发出去的却是另一回事——
  // 要么哨兵当字面 id 上线（等值谓词查空，空态对着一张被筛过的脸说谎），
  // 要么翻译根本没发生（请求里没有谓词，屏上却是切过片的行，桩不切片就永远测不出）。
  it("Select 点「未编组」：下发 suite_unfiled_only=true、哨兵绝不上线、与 suite_id 互斥", async () => {
    mockBackend({ normal: [
      ...many(3), // 未编组
      uiCase("s1a", { suite_id: "s1", suite_name: "回归集" }),
      uiCase("s2a", { suite_id: "s2", suite_name: "冒烟集" }),
    ], recycled: [], suites: SUITES });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(5));
    await pickOption("ui-case-filter-suite", "未编组");
    await waitFor(() => {
      const q = qsOf(listUrls[listUrls.length - 1]);
      expect(q.get("suite_unfiled_only")).toBe("true");
    });
    const q = qsOf(listUrls[listUrls.length - 1]);
    expect(q.has("suite_id")).toBe(false); // 互斥：两把套件筛子不许同时在场
    expect(sentinelShipped()).toBe(false); // 保留字只活在界面态
    // 桩按契约谓词真切片：屏上只剩 3 条未编组（发了参数、筛子没跟上就红在这）。
    await waitFor(() => {
      const names = screen.getAllByTestId("ui-case-row-name").map((n) => n.textContent);
      expect(names).toEqual(["登录冒烟c1", "登录冒烟c2", "登录冒烟c3"]);
    });
    // 同一枚 Select 直接换到具名套件（没有先 clear 的中间步）：翻译必须整体掉头。
    listUrls.length = 0;
    await pickOption("ui-case-filter-suite", "回归集");
    await waitFor(() => expect(qsOf(listUrls[listUrls.length - 1]).get("suite_id")).toBe("s1"));
    const q2 = qsOf(listUrls[listUrls.length - 1]);
    expect(q2.has("suite_unfiled_only")).toBe(false);
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(1));
    expect(sentinelShipped()).toBe(false);
  });

  // 它在拦什么谎：按「未编组」按下跨页全选、换了筛选后批量条还亮着——
  // 用户以为手里还握着 25 条未编组，实际那批 id 答的是旧轴的题。
  // 清除那一腿是这条的刀锋：suiteId 前后都是 null，指纹里唯一动的分量就是
  // suiteUnfiled——把 ①-c 新加的这半根轴从 filterSig 里删掉，这一腿才会红
  // （切具名那腿 suiteId 自己就动了，杀不掉那个变异，两条都要）。
  it("按「未编组」全选 25 条后清除、再切具名套件：全选必须退出（filterSig 含未编组轴）", async () => {
    mockBackend({ normal: many(25), recycled: [], total: 25, suites: SUITES });
    renderAt("/ui/cases?suite=__unfiled__");
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 25 条"));
    expect(qsOf(listUrls[0]).get("suite_unfiled_only")).toBe("true"); // boot 接成语义态
    expect(sentinelShipped()).toBe(false);

    fireEvent.click(screen.getByTestId("ui-case-sel-scope"));
    await waitFor(() => expect(screen.getByTestId("ui-case-sel-menu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("ui-case-sel-menu")).getByText("选择所有数据（共 25 条）"));
    // 全选要先按 200/页把 25 条拉回来（异步）：等行复选框落成勾上再展开菜单。
    await waitFor(() => {
      const bx = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=checkbox]"));
      expect(bx.length > 0 && bx.every((b) => b.checked)).toBe(true);
    });
    expect((await openUiCaseBatchMenu()).textContent).toContain("批量处理（选中 25 项）");
    // 全选翻页（size=200）也走 buildListQuery——翻译点只有一处，翻页拉 id 也不能漏轴。
    const size200 = listUrls.filter((u) => qsOf(u).get("size") === "200");
    expect(size200.length).toBeGreaterThan(0);
    for (const u of size200) expect(qsOf(u).get("suite_unfiled_only")).toBe("true");
    expect(sentinelShipped()).toBe(false);

    // × 清除：suiteUnfiled true→false、suiteId 保持 null——指纹必须认下这次换轴。
    const sel = screen.getByTestId("ui-case-filter-suite");
    const clearBtn = sel.querySelector(".ant-select-clear") as HTMLElement;
    expect(clearBtn).toBeTruthy();
    fireEvent.mouseDown(clearBtn);
    await waitFor(() => expect(screen.queryByTestId("ui-case-batch-bar")).toBeNull());

    // 再切到具名套件：套件轴整体掉头（谓词下掉、等值上线，哨兵始终没露面）。
    await pickOption("ui-case-filter-suite", "回归集");
    await waitFor(() => expect(qsOf(listUrls[listUrls.length - 1]).get("suite_id")).toBe("s1"));
    expect(qsOf(listUrls[listUrls.length - 1]).has("suite_unfiled_only")).toBe(false);
    expect(sentinelShipped()).toBe(false);
  });

  // 它在拦什么谎：地址里的 id 早已不存在（套件被删/换项目），界面却若无其事——
  // 要么现编一个名字冒充，要么静默清掉筛选（用户以为筛选还在生效）。
  // 诚实形态 = 坦白不可见 + 列表照 id 等值过滤（地址的字面语义）+ 一键清除。
  it("?suite=<查无此物>：Alert 坦白截断 id、列表仍按 id 等值过滤、一键清除后地址与请求一起瘦", async () => {
    mockBackend({ normal: [
      uiCase("c1", { suite_id: "s1", suite_name: "回归集" }),
      uiCase("cg", { suite_id: "7f0c1a9e-2b3d-4e5f-8a1b-2c3d4e5f6a7b" }),
    ], recycled: [], suites: SUITES });
    renderAt("/ui/cases?suite=7f0c1a9e-2b3d-4e5f-8a1b-2c3d4e5f6a7b");
    const alert = await screen.findByTestId("ui-case-suite-missing");
    expect(alert.textContent).toContain("筛选指向的套件在当前项目不可见（7f0c1a9e…）");
    // 绝不现编名字：整串 UUID 与「回归集」都不许出现在坦白里。
    expect(alert.textContent).not.toContain("7f0c1a9e-2b3d");
    expect(alert.textContent).not.toContain("回归集");
    // 等值筛选仍在生效（桩真切片）：屏上只有那条指向幽灵套件的行。
    await waitFor(() => {
      const names = screen.getAllByTestId("ui-case-row-name").map((n) => n.textContent);
      expect(names).toEqual(["登录冒烟cg"]);
    });
    // 一键清除：请求回到「根本没有 suite_id 这个键」，Alert 消失，行回来。
    fireEvent.click(screen.getByTestId("ui-case-suite-missing-clear"));
    await waitFor(() => expect(screen.getAllByTestId("ui-case-row-name")).toHaveLength(2));
    expect(qsOf(listUrls[listUrls.length - 1]).has("suite_id")).toBe(false);
    expect(screen.queryByTestId("ui-case-suite-missing")).toBeNull();
  });

  // 它在拦什么谎：镜像 effect 一断，清掉筛选后地址还挂着 suite=s1——刷新的人被
  // 首屏快照劫持回一个屏上根本没亮的筛子（URL 与界面各说各话，正是任务禁的那件事）。
  // 另一半：镜像若用 push，每拨一次筛选都在历史里堆一帧——退出不了一次就退出不了。
  it("state→URL 镜像：boot 筛选出现在地址里，清除后 suite 键跟着消失（replace，不 push）", async () => {
    // 这一腿必须让地址真的可变：MemoryRouter 从不碰 window.location，镜像断没断都读不出。
    // HashRouter 与真应用的 createHashRouter 同为 hash 语义（query 在 # 之后），
    // replace/push 分别落到 window.history.replaceState/pushState—— spyOn 直接钉种类。
    window.history.replaceState(null, "", "#/ui/cases?suite=s1");
    const pushSpy = vi.spyOn(window.history, "pushState");
    const replaceSpy = vi.spyOn(window.history, "replaceState");
    mockBackend({ normal: [uiCase("c1", { suite_id: "s1", suite_name: "回归集" }), uiCase("c2")],
      recycled: [], suites: SUITES });
    render(<HashRouter><UiCasesPage /></HashRouter>);
    await screen.findByTestId("ui-case-row-name");
    await waitFor(() => expect(window.location.href).toContain("#/ui/cases?suite=s1"));
    const sel = await screen.findByTestId("ui-case-filter-suite");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    const clearBtn = await waitFor(() => {
      const b = sel.querySelector(".ant-select-clear") as HTMLElement | null;
      if (!b) throw new Error("× 清除把手没出现");
      return b;
    });
    fireEvent.mouseDown(clearBtn);
    await waitFor(() => expect(window.location.href).not.toContain("suite="));
    expect(window.location.href).toContain("#/ui/cases"); // 还在这页，不是跳走
    // replace 而非 push 的直证：整个生命周期里 pushState 零调用，镜像那次写走的是
    // replaceState（第三条参数是带 hash 的新地址）。push 一进来这条就红。
    expect(pushSpy).not.toHaveBeenCalled();
    expect(replaceSpy.mock.calls.some((c) => String(c[2] ?? "").includes("/ui/cases"))).toBe(true);
    pushSpy.mockRestore();
    replaceSpy.mockRestore();
  });
});

// ── 缺口 P2「UI 批量编辑」：勾行 → 批量编辑 → 选优先级/启用 → POST batch-update ──
describe("uiCases 批量编辑（缺口 P2）", () => {
  function boxes(): HTMLElement[] {
    return Array.from(document.querySelectorAll('.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
  }
  async function openBatch(): Promise<HTMLElement> {
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    return screen.findByTestId("ui-case-batch-bar");
  }
  /** antd Select 认 mouseDown（click 打外层不展开浮层）；浮层取最后一个未隐藏的。 */
  async function pickOption(testId: string, label: string): Promise<void> {
    const sel = screen.getByTestId(testId).querySelector(".ant-select-selector") as HTMLElement;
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

  it("勾 2 行 → 批量编辑选优先级 P0 → POST batch-update 带 case_ids+priority", async () => {
    mockBackend({ normal: [uiCase("c1"), uiCase("c2")], recycled: [] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findAllByTestId("ui-case-row-name");
    fireEvent.click(boxes()[0]);
    fireEvent.click(boxes()[1]);
    await openBatch();
    fireEvent.click(screen.getByTestId("ui-case-batch-edit"));
    // 默认「不改」，提交钮禁用（一个都没改）
    expect((screen.getByTestId("ui-case-batch-edit-ok") as HTMLButtonElement).disabled).toBe(true);
    await pickOption("ui-case-batch-edit-prio", "P0");
    // 选了字段后提交钮解禁
    await waitFor(() => expect((screen.getByTestId("ui-case-batch-edit-ok") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("ui-case-batch-edit-ok"));
    await waitFor(() => expect(posts.some((p) => p.url.includes("/ui-cases/batch-update"))).toBe(true));
    const call = posts.find((p) => p.url.includes("/ui-cases/batch-update"))!;
    expect(call.body.project_id).toBe("p1");
    expect([...(call.body.case_ids as string[])].sort()).toEqual(["c1", "c2"]);
    expect(call.body.priority).toBe("P0");
    expect(call.body.enabled).toBeUndefined();
  });

  it("批量编辑选启用=停用 → POST batch-update 带 enabled:false", async () => {
    mockBackend({ normal: [uiCase("c1")], recycled: [] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findAllByTestId("ui-case-row-name");
    fireEvent.click(boxes()[0]);
    await openBatch();
    fireEvent.click(screen.getByTestId("ui-case-batch-edit"));
    await pickOption("ui-case-batch-edit-enabled", "停用");
    fireEvent.click(screen.getByTestId("ui-case-batch-edit-ok"));
    await waitFor(() => expect(posts.some((p) => p.url.includes("/ui-cases/batch-update"))).toBe(true));
    const call = posts.find((p) => p.url.includes("/ui-cases/batch-update"))!;
    expect(call.body.enabled).toBe(false);
    expect(call.body.priority).toBeUndefined();
  });
});

// D1080：D716 只给场景页挂了「场景 / 用例 / 套件」导航条，用例、套件两张整页从侧栏点进去
// 看不到同一组页签——从页签切过去之后就回不了头（入口只在侧栏）。三张整页共用一个
// 导航条，当前项由页面自己的 active 决定。
describe("D1080 UI 自动化三页签在用例页也挂在页头", () => {
  it("渲染同一组页签，当前项是用例，另两项可切回场景/套件", async () => {
    mockBackend({ normal: [uiCase("c1")], recycled: [] });
    render(<MemoryRouter><UiCasesPage /></MemoryRouter>);
    await screen.findByTestId("ui-case-row-name");
    expect(screen.getByTestId("ui-automation-tab-scenario").getAttribute("href")).toBe("/ui/scenarios");
    expect(screen.getByTestId("ui-automation-tab-case").getAttribute("href")).toBe("/ui/cases");
    expect(screen.getByTestId("ui-automation-tab-suite").getAttribute("href")).toBe("/ui/suites");
    expect(screen.getByTestId("ui-automation-tab-case").getAttribute("aria-current")).toBe("page");
    expect(screen.getByTestId("ui-automation-tab-scenario").getAttribute("aria-current")).toBeNull();
    expect(screen.getByTestId("ui-automation-tab-suite").getAttribute("aria-current")).toBeNull();
  });
});
