// 功能用例详情（D301）：这一页此前**没有任何测试**，而它有 3 条写路径（保存 / 关注 / 附件）
// 与 7 个取数块。本文件钉的是本刀真正动过的东西：
//   - 用例内容四项（前置条件 / 步骤 / 备注 / 用例状态）在详情页可见且可改；
//   - 步骤的增删改与「两列全空的行不提交」；
//   - 只读项目里所有输入退成 disabled、没有保存与加步骤；
//   - 关注回执直接覆盖本页（不信本地翻转）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { RouterProvider, createMemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

// D553：依赖图谱抽屉渲染真 @xyflow/react，需要 xyflow 的两件 jsdom 垫片（与
// scene/Canvas.test 同款口径）：ResizeObserver 量容器/节点尺寸、DOMMatrixReadOnly 解析
// viewport transform。本文件不断言任何几何，只需要挂载不炸。
class FakeResizeObserver { observe(): void {} unobserve(): void {} disconnect(): void {} }
(globalThis as Record<string, unknown>).ResizeObserver = FakeResizeObserver;
class FakeDOMMatrixReadOnly { m22 = 1; constructor(_css?: string) {} }
(window as unknown as Record<string, unknown>).DOMMatrixReadOnly = FakeDOMMatrixReadOnly;

// D556：react-router 导航时 `new Request(url, {signal})` 会落 undici 的 AbortSignal
// instanceof 校验（跨 realm 的 signal 不是原生实例），炸导航、只漏 unhandled rejection。
// 与 SceneEditor.test 同款垫片：把全局 Request 换成不校验 signal 的桩（路由表零 loader，
// 无消费者，换掉无副作用）。
class ShimRequest { url: string; constructor(url: string) { this.url = url; } }
vi.stubGlobal("Request", ShimRequest);

import FunctionalCaseDetailPage from "./functionalCaseDetail";
import { useAuth } from "../auth/store";
import type { AutomationLink, CaseChangeRow, CaseComment, CaseDefectLink, CaseDetail, CaseRelations,
  CaseDiffOut, CaseVersionsOut } from "../api/functional";
import type { DefectRow } from "../api/defect";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const READONLY = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };
// D684：真缺 functional:case:read 的项目（显式禁掉这一枚）——版本历史卡该整块不渲染。
const NO_CASE_READ = { ...PROJECT, my_role: "PROJECT_MEMBER", my_perms: ["*:read", "-functional:case:read"] };

const CASE: CaseDetail = {
  id: "c1", num: 100001, project_id: "p1", module_id: "m1", template_id: "tpl1",
  name: "登录成功", priority: "P0", description: "验证正确凭据能进首页",
  precondition: "已登录管理员账号", steps: [
    { desc: "打开登录页", expected: "看到账号密码框" },
    { desc: "填入正确凭据并提交", expected: "跳转到首页" },
  ],
  remark: "冒烟必跑", case_status: "underway", recycled: false, custom_fields: {},
  owner_id: "u2", owner_name: "李四", tags: ["回归"],
  version_id: null, version_name: null,
  created_by: "u1", created_by_name: "张三",
  updated_by: "u1", updated_by_name: "张三",
  created_at: "2026-11-23T10:00:00+08:00", updated_at: "2026-11-24T10:00:00+08:00",
  followed: false, follower_count: 1,
};

const DEFECT: DefectRow = {
  id: "d1", num: 900001, project_id: "p1", template_id: "td1", title: "登录页白屏",
  description: null, status: "in_process", priority: "P1", source: null, severity: "major",
  handle_user_id: null, handle_user_name: null, tags: [], custom_fields: {}, recycled: false,
  created_by: "u1", created_by_name: "张三", updated_by: null, updated_by_name: null,
  created_at: null, updated_at: null, delete_user: null, delete_user_name: null, delete_time: null,
  link_count: 1, comment_count: 0, follower_count: 0, followed: false,
  // D682：这页只显示候选缺陷的标题/状态，现场指针在本页零使用 —— 给 null 就够
  // （但**必须给**：DefectRow 上那三列是必填可空，缺键在类型上是红的）。
  source_run_id: null, source_step_key: null, source_row_no: null,
};
const LINK: CaseDefectLink = {
  link_id: "l1", defect_id: "d1", num: 900001, title: "登录页白屏",
  status: "in_process", priority: "P1", severity: "major", recycled: false, handle_user_id: null,
};
const CHANGE: CaseChangeRow = {
  id: "g1", seq: 2, action: "functional_case_update", entry: "web", actor_id: "u1",
  actor_name: "张三", ts: "2026-12-08T10:00:00+08:00",
  changes: [{ field: "priority", from: "P2", to: "P0" }],
};

// D684：版本链夹具——两行（created_at 升序，最老在前），第二行是当前版本。ref_id 血缘键
// 取首版 id（c1）；两行共享 num（人读编号跨版本复用）。
const VERSIONS: CaseVersionsOut = {
  ref_id: "c1",
  items: [
    { id: "c1", num: 100001, name: "登录成功", version_id: null, version_name: null,
      is_latest: false, created_by: "u1", created_by_name: "张三",
      created_at: "2026-11-23T10:00:00+08:00", updated_at: null },
    { id: "c2", num: 100001, name: "登录成功", version_id: null, version_name: null,
      is_latest: true, created_by: "u2", created_by_name: "李四",
      created_at: "2026-11-24T10:00:00+08:00", updated_at: null },
  ],
};
// D684：字段级对比夹具——priority 变了，其余没变。steps 是后端归一化过的 JSON 串。
const DIFF: CaseDiffOut = {
  ref_id: "c1",
  left: VERSIONS.items[0],
  right: VERSIONS.items[1],
  fields: [
    { field: "name", label: "名称", left: "登录成功", right: "登录成功", changed: false },
    { field: "priority", label: "优先级", left: "P2", right: "P0", changed: true },
    { field: "case_status", label: "用例状态", left: "prepare", right: "prepare", changed: false },
    { field: "steps", label: "步骤",
      left: JSON.stringify([{ desc: "打开登录页", expected: "看到账号密码框" }]),
      right: JSON.stringify([{ desc: "打开登录页", expected: "看到账号密码框" }]), changed: false },
    { field: "precondition", label: "前置条件", left: null, right: "已登录", changed: true },
    { field: "remark", label: "备注", left: null, right: null, changed: false },
  ],
};

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function mockBackend(over: {
  caseFail?: string; demandId?: string | null;
  defectLinks?: CaseDefectLink[]; changes?: CaseChangeRow[]; relations?: CaseRelations;
  versions?: CaseVersionsOut; versionsFail?: boolean; diff?: CaseDiffOut;
  // D1063：页签角标的四个数据源（comments total 可单独给，验角标吃服务端 total 而不是本地条数）。
  automationLinks?: AutomationLink[]; comments?: { items: CaseComment[]; total: number };
  // D1063：让某几张卡的读面失败——失败时那枚页签上不能出现数字（不能把没取到演成 0）。
  fail?: Array<"automation" | "defects" | "relations" | "comments">;
} = {}): void {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });

    if (url.includes("/projects/p1/members")) {
      return resp(200, { items: [{ user_id: "u2", account: "li", name: "李四" }] });
    }
    if (url.includes("/functional-modules/tree")) {
      return resp(200, { tree: [{ id: "m1", parent_id: null, name: "登录模块", sort: 0,
        status: "normal", case_count: 1, children: [] }], recycled: [] });
    }
    if (/\/functional-cases\/c1\/reviews/.test(url)) {
      return resp(200, { items: [{ review_id: "r1", review_name: "初评", status: "underway",
        result: "pending", re_review: false, pass_rate: 0, case_count: 12 }] });
    }
    if (/\/functional-cases\/c1\/comments/.test(url)) {
      if (over.fail?.includes("comments")) return resp(500, { code: "server_error", message: "评论取不到" });
      return resp(200, over.comments ?? { items: [], total: 0 });
    }
    if (/\/functional-cases\/c1\/relations/.test(url)) {
      if (over.fail?.includes("relations")) return resp(500, { code: "server_error", message: "boom" });
      return resp(200, over.relations ?? { predecessors: [], successors: [] });
    }
    // D1063：关联测试用例读面。此前没分支、统一 404，角标要看它回的数，这里给真形状。
    if (/\/functional-cases\/c1\/automation-links/.test(url) && method === "GET") {
      if (over.fail?.includes("automation")) return resp(500, { code: "server_error", message: "boom" });
      const links = over.automationLinks ?? [];
      return resp(200, { items: links, total: links.length });
    }
    // 1.4：关联缺陷读面 / 变更历史读面（未覆写时给空集——空态本身就是被测形状）
    if (/\/functional-cases\/c1\/defect-links/.test(url)) {
      if (over.fail?.includes("defects")) return resp(500, { code: "server_error", message: "boom" });
      return resp(200, { items: over.defectLinks ?? [], total: (over.defectLinks ?? []).length });
    }
    if (/\/functional-cases\/c1\/changes/.test(url)) {
      return resp(200, { items: over.changes ?? [], total: (over.changes ?? []).length });
    }
    // D684：版本链与字段级对比（缺口⑥）。未覆写时给空链——空态本身就是被测形状之一。
    if (/\/functional-cases\/c1\/versions/.test(url)) {
      if (over.versionsFail) return resp(500, { code: "server_error", message: "boom" });
      return resp(200, over.versions ?? { ref_id: "", items: [] });
    }
    if (/\/functional-cases\/diff$/.test(url) && method === "POST") {
      return resp(200, over.diff ?? { ref_id: "c1", left: VERSIONS.items[0], right: VERSIONS.items[1], fields: [] });
    }
    // 缺陷候选（只在「关联缺陷」弹窗打开时拉）与写面回执
    if (url.includes("/defects?") && method === "GET") {
      return resp(200, { items: [DEFECT], total: 1 });
    }
    // D561：新建缺陷（POST /defects，无 query）——回执按请求覆盖，id 给 d2 便于区分
    if (/\/defects$/.test(url) && method === "POST") {
      return resp(200, { ...DEFECT, id: "d2", num: 900002, title: body?.title ?? "新缺陷" });
    }
    if (/\/defect-links$/.test(url) && method === "POST") {
      return resp(200, { created: 1, skipped: 0 });
    }
    if (/\/defect-links\/l1\/delete$/.test(url) && method === "POST") {
      return resp(200, { ok: true, affected: 1 });
    }
    // D556：页内复制（batch-copy 单条）与页内删除（回收）。复制回执给新 id c2 便于断言跳转。
    if (/\/functional-cases\/batch-copy$/.test(url) && method === "POST") {
      return resp(200, { ok: true, affected: (body.case_ids as string[]).length, case_ids: ["c2"] });
    }
    if (/\/functional-cases\/c1\/delete$/.test(url) && method === "POST") {
      return resp(200, { ok: true, affected: 1 });
    }
    if (/\/templates\/tpl1(\?|$)/.test(url)) {
      return resp(200, { id: "tpl1", project_id: "p1", scene: "functional",
        name: "系统默认（功能用例）", description: null, internal: true, is_default: true,
        sort: 0, field_count: 0, created_at: null, updated_at: null, fields: [] });
    }
    // 详情本体：带 project_id 的精确匹配，别把 /reviews、/comments 也吞进来
    // D556：复制成功会跳到新用例（c2），所以详情分支匹配任意 id 而不只是 c1。
    if (/\/functional-cases\/[^/?]+\?project_id=p1$/.test(url) && method === "GET") {
      if (over.caseFail) return resp(404, { code: "not_found", message: over.caseFail });
      // D330：demandId 用「键在不在」区分两种态——`undefined` 表示「本用例不关心这一列」，
      // `null` 表示后端明确回了「没绑需求」。两者混用的话，「未关联需求」那句文案就测不到
      // 它真正要防的东西：把 null 当成字段缺失渲染成空白。
      if ("demandId" in over) return resp(200, { ...CASE, demand_id: over.demandId });
      return resp(200, CASE);
    }
    if (/\/functional-cases\/c1\/follow$/.test(url) && method === "POST") {
      return resp(200, { following: true, follower_count: 3 });
    }
    if (/\/functional-cases\/c1\/unfollow$/.test(url) && method === "POST") {
      return resp(200, { following: false, follower_count: 1 });
    }
    if (/\/functional-cases\/c1$/.test(url) && method === "PATCH") {
      return resp(200, { ...CASE, ...(body as object) });
    }
    // F-2：候选公共库（只在选库框打开时拉）。mixed 里故意混一条 can_write:false，
    // 用来证明页面确实按 can_write 过滤过，而不是「拿到几条画几条」。
    if (url.includes("/public-libraries?") && method === "GET") {
      const lib = (id: string, over: Record<string, unknown>) => ({
        id, project_id: "p1", name: "库" + id, description: null, visibility: "public",
        item_count: 3, created_by: "u1", created_by_name: "张三", created_at: null,
        updated_at: null, can_write: true, can_grant: true, ...over,
      });
      return resp(200, { items: [lib("l1", { name: "回归公共库" }),
        lib("l2", { name: "别人的库", can_write: false })], total: 2 });
    }
    if (/\/public-libraries\/l1\/items$/.test(url) && method === "POST") {
      return resp(201, { id: "i1", library_id: "l1", case_name: CASE.name, priority: CASE.priority,
        description: null, precondition: null, steps: [], remark: null, case_status: "prepare",
        tags: [], source_project_id: "p1", source_case_id: "c1", added_by: "u1",
        added_by_name: "张三", created_at: null });
    }
    // 其余从属块（附件 / 自动化关联）各自兜住错误态，这里统一 404 让它们走自己的降级分支
    return resp(404, { code: "not_found", message: "not mocked" });
  });
}

/**
 * D557：详情页用 useBlocker 做未保存离开拦截，而 useBlocker 只在 data router 下可用
 * （app.tsx 真机就是 createHashRouter）。测试因此也走 data router——否则整页在
 * useBlocker 那行直接抛错，20 条用例全红。initialEntries 给详情页地址。
 */
/** D556：删除成功会跳列表页，复制成功会跳新用例详情。列表页在这套测试路由里不存在，
 *  跳转就会撞「No route matches」——挂一个占位接住它（本页只断言「跳了」，不渲染列表）。 */
function ListStub(): JSX.Element {
  return <div data-testid="fc-list-stub">列表占位</div>;
}

function renderPage(): void {
  const router = createMemoryRouter(
    [
      { path: "/functional/cases", element: <ListStub /> },
      { path: "/functional/cases/:id", element: <FunctionalCaseDetailPage /> },
    ],
    { initialEntries: ["/functional/cases/c1"] },
  );
  render(<RouterProvider router={router} />);
}

/** 等首屏七块取完（标题出来只代表详情本体到了，步骤表还要再等一次渲染）。 */
async function settle(): Promise<void> {
  await waitFor(() => expect(screen.getByTestId("fc-detail-title")).toBeTruthy());
  await waitFor(() => expect(screen.getByTestId("fcd-steps")).toBeTruthy());
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  mockBackend();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => { cleanup(); });

describe("D301 功能用例详情：用例内容不再缺档", () => {
  it("前置条件 / 步骤 / 备注 / 用例状态都在页面上（此前详情页一个字都不显示）", async () => {
    renderPage();
    await settle();
    expect((screen.getByTestId("fcd-field-precondition") as HTMLTextAreaElement).value)
      .toBe("已登录管理员账号");
    expect((screen.getByTestId("fcd-field-remark") as HTMLTextAreaElement).value).toBe("冒烟必跑");
    // 步骤两行都有序号与两列内容
    expect((screen.getByTestId("fcd-step-desc-0") as HTMLTextAreaElement).value).toBe("打开登录页");
    expect((screen.getByTestId("fcd-step-expected-0") as HTMLTextAreaElement).value).toBe("看到账号密码框");
    expect((screen.getByTestId("fcd-step-desc-1") as HTMLTextAreaElement).value).toBe("填入正确凭据并提交");
    expect(screen.getByTestId("fcd-step-no-1").textContent).toBe("2");
    // 状态：码存 prepare/underway/completed，界面说中文
    expect(screen.getByTestId("fcd-status-tag").textContent).toBe("进行中");
    // 侧栏属性：模板名与「未绑版本」都如实报，不编一个版本出来
    expect(screen.getByTestId("fcd-template").textContent).toBe("系统默认（功能用例）");
    expect(screen.getByTestId("fcd-version").textContent).toBe("未绑版本");
    // 两栏结构：主栏 + 侧栏
    expect(screen.getByTestId("fcd-main")).toBeTruthy();
    expect(screen.getByTestId("fcd-side")).toBeTruthy();
  });

  it("改一步、加一行、删一行 → PATCH 带 steps_set，两列全空的行不进请求体", async () => {
    renderPage();
    await settle();

    fireEvent.change(screen.getByTestId("fcd-step-desc-0"), { target: { value: "打开登录页（新）" } });
    fireEvent.click(screen.getByTestId("fcd-step-add"));
    // 新增的空行：两列都空 → 不提交
    expect(screen.getByTestId("fcd-step-desc-2")).toBeTruthy();
    fireEvent.click(screen.getByTestId("fcd-step-del-1")); // 删掉原来第二行

    fireEvent.click(screen.getByTestId("fc-detail-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = calls.find((c) => c.method === "PATCH")!.body as {
      steps: { desc: string; expected: string }[]; steps_set: boolean; precondition_set: boolean;
    };
    expect(body.steps_set).toBe(true);
    expect(body.precondition_set).toBe(true);
    // 只剩改过的那一行；空行与删掉的行都不在
    expect(body.steps).toEqual([{ desc: "打开登录页（新）", expected: "看到账号密码框" }]);
  });

  it("切用例状态后保存：body.case_status 跟着变（不是只改界面）", async () => {
    renderPage();
    await settle();
    const sel = screen.getByTestId("fcd-field-status");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") ?? sel);
    const opt = await screen.findByText("已完成");
    fireEvent.click(opt);
    await waitFor(() => expect(screen.getByTestId("fcd-status-tag").textContent).toBe("已完成"));

    fireEvent.click(screen.getByTestId("fc-detail-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    expect((calls.find((c) => c.method === "PATCH")!.body as { case_status: string }).case_status)
      .toBe("completed");
  });

  it("只读项目：输入退成 disabled，没有保存按钮与「添加步骤」", async () => {
    useAuth.setState({ project: READONLY, ready: true });
    renderPage();
    await settle();
    expect((screen.getByTestId("fcd-field-precondition") as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByTestId("fcd-step-desc-0") as HTMLTextAreaElement).disabled).toBe(true);
    expect(screen.queryByTestId("fc-detail-save")).toBeNull();
    expect(screen.queryByTestId("fcd-step-add")).toBeNull();
    expect(screen.queryByTestId("fcd-step-del-0")).toBeNull();
    // 读的人仍能看到步骤内容——只读不等于看不见
    expect((screen.getByTestId("fcd-step-desc-0") as HTMLTextAreaElement).value).toBe("打开登录页");
  });

  it("关注：回执里的 following / follower_count 直接覆盖本页", async () => {
    renderPage();
    await settle();
    expect(screen.getByTestId("fc-detail-follow").textContent).toContain("关注");
    expect(screen.getByTestId("fc-detail-follow").getAttribute("data-followed")).toBe("0");
    fireEvent.click(screen.getByTestId("fc-detail-follow"));
    await waitFor(() => expect(screen.getByTestId("fc-detail-follow").getAttribute("data-followed")).toBe("1"));
    expect(screen.getByTestId("fc-detail-follow").textContent).toContain("已关注");
    expect(screen.getByTestId("fc-detail-follower-count").textContent).toContain("3");
  });

  it("详情没取到：画后端原话，不画空表单", async () => {
    mockBackend({ caseFail: "用例不存在或已删除" });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("fc-detail-load-error")).toBeTruthy());
    expect(screen.getByTestId("fc-detail-load-error").textContent).toContain("用例不存在或已删除");
    expect(screen.queryByTestId("fcd-steps")).toBeNull();
  });
});

// ── D330：需求单号在详情页的只读展示 ────────────────────────────────────────
// 钉的是「这一列真的接到了页面上」，不是「后端回了我就能显示」：
// 我先把 demand_id 加进了 CASE 类型与后端出参，然后才发现详情页根本没读它——
// 类型里有、API 里有、页面上没有，这种半落地在 tsc 与后端测试里都是绿的。
describe("D330 详情页需求单号", () => {
  it("后端回了单号：原样显示在侧栏属性里", async () => {
    mockBackend({ demandId: "REQ-1024" });
    renderPage();
    await settle();
    expect(screen.getByTestId("fcd-demand").textContent).toBe("REQ-1024");
  });

  it("后端回 null：画「未关联需求」而不是画空白", async () => {
    // null 这一格是分叉的另一半：只测有值那一路，「把 null 渲染成空白」也能过，
    // 而业主看到的就是一个看不出是没绑还是没渲染的空位（同 fcd-version 的「未绑版本」口径）。
    mockBackend({ demandId: null });
    renderPage();
    await settle();
    expect(screen.getByTestId("fcd-demand").textContent).toBe("未关联需求");
  });
});

// ── 1.4 详情补齐（2026-12-08 对齐波 B1）：关联缺陷 / 依赖计数 / 变更历史 ──────────
describe("1.4 关联缺陷卡", () => {
  it("空集画「当前没有关联缺陷」空态，计数为 0（0 不当没有演，也没有假数据）", async () => {
    renderPage();
    await settle();
    expect(screen.getByTestId("fcd-defects").textContent).toContain("关联缺陷（0）");
    expect(screen.getByTestId("fcd-defects-empty").textContent).toContain("当前没有关联缺陷");
  });

  it("有值：编号+标题、状态/优先级/严重程度中文标签、回收站如实标注、计数一致", async () => {
    mockBackend({ defectLinks: [LINK, { ...LINK, link_id: "l2", defect_id: "d2", num: 900002,
      title: "已回收的缺陷", recycled: true, severity: null }] });
    renderPage();
    await settle();
    expect(screen.getByTestId("fcd-defects").textContent).toContain("关联缺陷（2）");
    expect(screen.getByTestId("fcd-defect-d1").textContent).toContain("900001 登录页白屏");
    // 状态/严重程度标签在行的 Tag 里，不在链接元素内：major→严重，null 不画默认等级
    expect(screen.getAllByTestId("fcd-defect-row")[0].textContent).toContain("处理中");
    expect(screen.getAllByTestId("fcd-defect-row")[0].textContent).toContain("严重");
    expect(screen.getByTestId("fcd-defects").textContent).toContain("回收站");
    expect(screen.queryByTestId("fcd-defects-empty")).toBeNull();
  });

  it("添加：弹窗挑候选 → POST /defect-links 带 case_type=functional_case，成功后重拉", async () => {
    renderPage();
    await settle();
    fireEvent.click(screen.getByTestId("fcd-defect-add"));
    await waitFor(() => expect(calls.some((c) => c.url.includes("/defects?"))).toBe(true));
    const sel = screen.getByTestId("fcd-defect-link-select");
    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") ?? sel);
    fireEvent.click(await screen.findByText("900001 登录页白屏"));
    fireEvent.click(screen.getByTestId("fcd-defect-link-ok"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.endsWith("/defect-links"))).toBe(true));
    const body = calls.find((c) => c.url.endsWith("/defect-links") && c.method === "POST")!
      .body as { defect_id: string; case_type: string; case_ids: string[] };
    expect(body).toMatchObject({ defect_id: "d1", case_type: "functional_case", case_ids: ["c1"] });
    await waitFor(() => expect(calls.filter((c) => c.url.includes("/defect-links")).length)
      .toBeGreaterThanOrEqual(3)); // 读 → 写 → 重拉读
  });

  it("取消关联：POST /defect-links/{link_id}/delete（写面在缺陷域，不在用例域新造）", async () => {
    mockBackend({ defectLinks: [LINK] });
    renderPage();
    await settle();
    fireEvent.click(screen.getByTestId("fcd-defect-remove-l1"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.endsWith("/defect-links/l1/delete"))).toBe(true));
    const body = calls.find((c) => c.url.includes("/defect-links/l1/delete"))!.body as {
      defect_id: string; link_id: string;
    };
    expect(body).toMatchObject({ defect_id: "d1", link_id: "l1" });
  });

  it("没有 defect:link:update：列表仍可读，但添加/取消入口都不画（缺权限隐藏入口）", async () => {
    useAuth.setState({
      project: { ...PROJECT, my_perms: ["functional:*", "file:*", "review:*"] }, ready: true,
    });
    renderPage();
    await settle();
    expect(screen.getByTestId("fcd-defects").textContent).toContain("关联缺陷（0）");
    expect(screen.queryByTestId("fcd-defect-add")).toBeNull();
    expect(screen.queryByTestId("fcd-defects-empty-add")).toBeNull();
  });

  it("D561 新建缺陷并关联：填标题 → POST /defects 建单 → 自动 POST /defect-links 关联本用例", async () => {
    renderPage();
    await settle();
    fireEvent.click(screen.getByTestId("fcd-defect-create"));
    await waitFor(() => expect(screen.getByTestId("fcd-defect-create-title")).toBeTruthy());
    fireEvent.change(screen.getByTestId("fcd-defect-create-title"), { target: { value: "详情页建的缺陷" } });
    fireEvent.click(screen.getByTestId("fcd-defect-create-ok"));
    // 两步都发：先建单（POST /defects），再关联（POST /defect-links 带 functional_case）
    await waitFor(() => expect(calls.some((c) => c.method === "POST" && /\/defects$/.test(c.url))).toBe(true));
    const createBody = calls.find((c) => c.method === "POST" && /\/defects$/.test(c.url))!.body as {
      project_id: string; title: string; priority: string;
    };
    expect(createBody).toMatchObject({ project_id: "p1", title: "详情页建的缺陷", priority: "P2" });
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && c.url.endsWith("/defect-links"))).toBe(true));
    const linkBody = calls.find((c) => c.url.endsWith("/defect-links") && c.method === "POST")!.body as {
      defect_id: string; case_type: string; case_ids: string[];
    };
    expect(linkBody).toMatchObject({ defect_id: "d2", case_type: "functional_case", case_ids: ["c1"] });
  });

  it("D561 标题留空：前端拦住，不发建单请求", async () => {
    renderPage();
    await settle();
    fireEvent.click(screen.getByTestId("fcd-defect-create"));
    await waitFor(() => expect(screen.getByTestId("fcd-defect-create-title")).toBeTruthy());
    fireEvent.click(screen.getByTestId("fcd-defect-create-ok"));
    expect(await screen.findByText("请填写缺陷标题")).toBeTruthy();
    expect(calls.some((c) => c.method === "POST" && /\/defects$/.test(c.url))).toBe(false);
  });
});

// ── D556：详情页页内复制 / 页内删除 ─────────────────────────────────────────
describe("D556 详情页复制删除", () => {
  it("复制：batchCopy 单条带「（副本）」后缀，成功跳新用例", async () => {
    renderPage();
    await settle();
    fireEvent.click(screen.getByTestId("fc-detail-copy"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/batch-copy$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ project_id: "p1", case_ids: ["c1"], name_suffix: "（副本）" });
    });
    expect(await screen.findByText("已复制 1 条")).toBeTruthy();
  });

  it("删除：弹确认 → deleteCase 回收，成功跳列表", async () => {
    renderPage();
    await settle();
    fireEvent.click(screen.getByTestId("fc-detail-delete"));
    await waitFor(() => expect(screen.getByTestId("fcd-delete-modal")).toBeTruthy());
    fireEvent.click(screen.getByTestId("fcd-delete-ok"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/functional-cases\/c1\/delete$/.test(x.url));
      expect(c).toBeTruthy();
    });
    expect(await screen.findByText("已放入回收站")).toBeTruthy();
  });
});

describe("1.4 前后置依赖：计数与诚实空态", () => {
  it("标题带「前置 N / 后置 M」计数", async () => {
    mockBackend({ relations: {
      predecessors: [{ relation_id: "r1", case: { id: "c9", num: 9, name: "前置用例" },
        relation_type: "predecessor" }],
      successors: [],
    } });
    renderPage();
    await settle();
    expect(screen.getByTestId("fcd-relations-title").textContent)
      .toContain("前后置用例（前置 1 / 后置 0）");
    expect(screen.getByTestId("fcd-relations").textContent).toContain("9 前置用例");
  });

  it("只读用户看空依赖也得到「当前没有前后置关系」空态（旧共享卡对读者什么都没有）", async () => {
    useAuth.setState({ project: READONLY, ready: true });
    renderPage();
    await settle();
    expect(screen.getByTestId("fcd-relations-empty").textContent).toContain("当前没有前后置关系");
    expect(screen.queryByTestId("fcd-relations-empty-add")).toBeNull();
    expect(screen.queryByTestId("fcd-relation-add")).toBeNull();
  });
});

// ── F-2：页头「添加到公共用例库」────────────────────────────────────────────
// 这一页只需要钉两件事：入口的权限门（缺位不进 DOM）与「点了真的把选库框打开」。
// 选库框自己的三态与两种失败在 functionalCases/PublicLibraryPicker.test.tsx 里钉，
// 这里再钉一遍就是同一份逻辑两处维护。
describe("F-2 详情页加公共库", () => {
  it("有 publiccase:item:add：页头按钮在；点它选库框打开并拉候选", async () => {
    renderPage();
    await settle();
    const btn = screen.getByTestId("fc-detail-add-to-library");
    fireEvent.click(btn);
    await waitFor(() => expect(calls.some((c) => c.url.includes("/public-libraries?"))).toBe(true));
    await waitFor(() => expect(screen.getByTestId("plp-list")).toBeTruthy());
    expect(screen.getByTestId("plp-lib-l1").textContent).toContain("回归公共库");
    // can_write:false 的那条只该以「另有 1 个」出现，名字不进候选（后端对 public 库也拒写）
    expect(screen.queryByTestId("plp-lib-l2")).toBeNull();
    expect(screen.getByTestId("plp-blocked-hint").textContent).toContain("另有 1 个库");

    fireEvent.click(screen.getByTestId("plp-lib-l1").querySelector("input") as HTMLElement);
    fireEvent.click(screen.getByTestId("plp-ok"));
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && /\/public-libraries\/l1\/items$/.test(c.url))).toBe(true));
    const body = calls.find((c) => c.method === "POST" && c.url.endsWith("/items"))!
      .body as { project_id: string; library_id: string; case_id: string };
    expect(body).toEqual({ project_id: "p1", library_id: "l1", case_id: "c1" });
  });

  it("没有 publiccase:item:add：页头按钮不在 DOM（不是置灰）", async () => {
    // 只摘公共用例库那一位、其余照旧可写：整页只读会把「保存」「关注」一起带走，
    // 那条红就分不清是这一枚的门写错还是整页的权限判定坏了。
    useAuth.setState({
      project: { ...PROJECT, my_perms: ["functional:*", "file:*", "review:*"] }, ready: true,
    });
    renderPage();
    await settle();
    expect(screen.queryByTestId("fc-detail-add-to-library")).toBeNull();
    // 正对照：同一次渲染里别的写位照常工作
    expect(screen.getByTestId("fc-detail-save")).toBeTruthy();
  });
});

describe("1.4 变更历史卡", () => {
  it("空流水画「暂无变更记录」并写明口径（流水自改造上线起积累）", async () => {
    renderPage();
    await settle();
    expect(screen.getByTestId("fcd-history-title").textContent).toContain("变更历史（0）");
    expect(screen.getByTestId("fcd-history-empty").textContent).toContain("暂无变更记录");
    expect(screen.getByTestId("fcd-history-empty").textContent).toContain("本次改造上线后开始积累");
  });

  it("有流水：seq 行渲染动作 / actor_name / 时间 / 字段级 from→to", async () => {
    mockBackend({ changes: [CHANGE] });
    renderPage();
    await settle();
    expect(screen.getByTestId("fcd-history-title").textContent).toContain("变更历史（1）");
    const row = screen.getByTestId("fcd-history-row");
    expect(row.textContent).toContain("functional_case_update");
    expect(row.textContent).toContain("张三");
    expect(screen.getByTestId("fcd-history-change").textContent)
      .toContain('priority："P2" → "P0"');
  });

  it("保存成功后重拉流水（historyKey 联动，不在前端拼假行）", async () => {
    renderPage();
    await settle();
    const before = calls.filter((c) => c.url.includes("/changes")).length;
    fireEvent.click(screen.getByTestId("fc-detail-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    await waitFor(() => expect(calls.filter((c) => c.url.includes("/changes")).length)
      .toBeGreaterThan(before));
  });
});

// D557：详情页保存流（保存并新建 + Ctrl+S + 未保存离开拦截）。这一刀补的是
// 「主流程上会丢数据」级别的缺口：此前改完点「返回列表」不拦、浏览器后退不拦，
// 静默丢改动。这里钉三件：脏态提示、Ctrl+S 保存、未保存离开拦截（data router 可测）。
describe("D557 详情页保存流（脏态 + Ctrl+S + 离开拦截）", () => {
  it("进场无脏态提示；改名称后亮「有未保存修改」；保存后熄灭", async () => {
    renderPage();
    await settle();
    // 进场即基线，不该亮
    expect(screen.queryByTestId("fcd-hint-dirty")).toBeNull();
    // 改名称 → dirty
    fireEvent.change(screen.getByTestId("fcd-field-name"), { target: { value: "登录成功（改名）" } });
    await waitFor(() => expect(screen.getByTestId("fcd-hint-dirty").textContent).toContain("未保存"));
    // 保存 → 基线推到服务端回读值 → dirty 熄灭
    fireEvent.click(screen.getByTestId("fc-detail-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    await waitFor(() => expect(screen.queryByTestId("fcd-hint-dirty")).toBeNull());
  });

  it("Ctrl+S 触发保存（PATCH 上线），且不改页面别处", async () => {
    renderPage();
    await settle();
    fireEvent.change(screen.getByTestId("fcd-field-name"), { target: { value: "CtrlS 改名" } });
    fireEvent.keyDown(window, { key: "s", ctrlKey: true });
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = calls.find((c) => c.method === "PATCH")!.body as { name: string };
    expect(body.name).toBe("CtrlS 改名");
  });

  it("未保存点「返回列表」被拦：弹确认框；放弃=离开，留下=回原页", async () => {
    renderPage();
    await settle();
    fireEvent.change(screen.getByTestId("fcd-field-name"), { target: { value: "要丢的改动" } });
    await waitFor(() => expect(screen.getByTestId("fcd-hint-dirty")).toBeTruthy());
    // 点「返回列表」→ useBlocker 拦下 → 弹确认框（路由没走）
    fireEvent.click(screen.getByText("返回列表"));
    await screen.findByTestId("fcd-leave-guard-modal");
    // 还在原页：标题仍是旧名（路由没跳走）
    expect(screen.getByTestId("fc-detail-title").textContent).toBe("登录成功");
    // 留下 → reset → 路由没走、脏态还在。modal 的关闭是 antd 渲染细节（jsdom 里
    // wrap 的可见性由 class 控制、getComputedStyle 读不准），这里钉语义而非 DOM：
    // 点「留下」后仍在原页、改动未丢；再点「返回列表」blocker 仍工作（再弹框）。
    fireEvent.click(screen.getByTestId("fcd-leave-stay"));
    await waitFor(() => expect(screen.getByTestId("fcd-hint-dirty")).toBeTruthy());
    expect(screen.getByTestId("fc-detail-title").textContent).toBe("登录成功");
    // 再点一次 → 放弃 → proceed → 路由跳走（离开本页，详情页卸载）
    fireEvent.click(screen.getByText("返回列表"));
    await screen.findByTestId("fcd-leave-guard-modal");
    fireEvent.click(screen.getByTestId("fcd-leave-go"));
    await waitFor(() => expect(screen.queryByTestId("fc-detail-title")).toBeNull());
  });
});
// ── D553：依赖图谱抽屉（前置 → 当前 → 后置 的图，数据与前后置卡同源）──────────
describe("D553 依赖图谱抽屉", () => {
  it("前后置卡有「依赖图谱」按钮；点它开抽屉，画布出图（前置/当前/后置三节点）", async () => {
    mockBackend({ relations: {
      predecessors: [{ relation_id: "r1", case: { id: "c9", num: 9, name: "前置用例" },
        relation_type: "predecessor" }],
      successors: [{ relation_id: "r2", case: { id: "c8", num: 8, name: "后置用例" },
        relation_type: "successor" }],
    } });
    renderPage();
    await settle();
    // 入口在「前后置用例」卡上，与「添加关系」并列；只读用户也看得到（图是读面）。
    expect(screen.getByTestId("fcd-relation-graph")).toBeTruthy();
    fireEvent.click(screen.getByTestId("fcd-relation-graph"));
    await screen.findByTestId("rg-drawer");
    await screen.findByTestId("rg-canvas");
    // 图谱节点：前置 + 当前 + 后置 三枚都画出来（数据来自 relations，不另起端点）。
    await waitFor(() => expect(screen.getByTestId("rg-node-pre-0")).toBeTruthy());
    expect(screen.getByTestId("rg-node-cur")).toBeTruthy();
    expect(screen.getByTestId("rg-node-post-0")).toBeTruthy();
  });

  it("没有关系时抽屉给诚实空态，不摆「去加关系」的假门", async () => {
    renderPage();
    await settle();
    fireEvent.click(screen.getByTestId("fcd-relation-graph"));
    await screen.findByTestId("rg-drawer");
    await screen.findByTestId("rg-empty");
    expect(screen.getByTestId("rg-empty").textContent).toContain("当前没有前后置关系");
    expect(screen.queryByTestId("rg-node-cur")).toBeNull();
  });
});

// ── D684（缺口⑥ 设计 §4.5）：版本历史卡 + 字段级对比 ─────────────────────────
// 钉的是本刀真正动过的东西：版本链渲染（含当前版本标记）、对比请求带上血缘键 ref_id、
// 改动字段高亮 / 未改字段淡化、空链与错误态各自的诚实形状。
describe("D684 功能用例版本历史与对比", () => {
  it("版本链按后端顺序渲染，当前版本行标「当前版本」", async () => {
    mockBackend({ versions: VERSIONS });
    renderPage();
    await settle();
    const rows = await screen.findAllByTestId("fcd-version-row");
    expect(rows).toHaveLength(2);
    // 第二行（较新）是当前版本；第一行（较旧）没有该标记。
    expect(screen.getByTestId("fcd-version-latest-c2").textContent).toBe("当前版本");
    expect(screen.queryByTestId("fcd-version-latest-c1")).toBeNull();
    expect(screen.getByTestId("fcd-version-num-c1").textContent).toBe("#100001");
  });

  it("勾选两个版本点对比：请求带 project_id/ref_id/left_id/right_id，改动字段高亮", async () => {
    mockBackend({ versions: VERSIONS, diff: DIFF });
    renderPage();
    await settle();
    await screen.findAllByTestId("fcd-version-row");
    const diffBtn = screen.getByTestId("fcd-versions-diff") as HTMLButtonElement;
    // 只勾一个时对比钮不可用（不足两个版本无从对比）。
    expect(diffBtn.disabled).toBe(true);
    fireEvent.click(screen.getByTestId("fcd-version-sel-c1"));
    fireEvent.click(screen.getByTestId("fcd-version-sel-c2"));
    await waitFor(() => expect((screen.getByTestId("fcd-versions-diff") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("fcd-versions-diff"));
    // 请求形状：ref_id 来自版本链回包顶层（血缘键），left=较早（c1）、right=较新（c2）。
    await waitFor(() => expect(calls.some((c) => c.method === "POST"
      && /\/functional-cases\/diff$/.test(c.url))).toBe(true));
    const body = calls.find((c) => c.method === "POST"
      && /\/functional-cases\/diff$/.test(c.url))!.body as Record<string, unknown>;
    expect(body).toEqual({ project_id: "p1", ref_id: "c1", left_id: "c1", right_id: "c2" });
    // 弹窗出来：改动字段（priority）高亮底色，未改字段（name）无底色。
    await screen.findByTestId("fcd-diff-priority");
    expect((screen.getByTestId("fcd-diff-priority") as HTMLElement).style.background).not.toBe("");
    expect((screen.getByTestId("fcd-diff-name") as HTMLElement).style.background).toBe("");
    // 左=较早（P2），右=较新（P0）。
    expect(screen.getByTestId("fcd-diff-priority-left").textContent).toContain("P2");
    expect(screen.getByTestId("fcd-diff-priority-right").textContent).toContain("P0");
  });

  it("steps 字段按「第 n 步 desc → expected」逐行摆，不甩 JSON 原文", async () => {
    mockBackend({ versions: VERSIONS, diff: DIFF });
    renderPage();
    await settle();
    await screen.findAllByTestId("fcd-version-row");
    fireEvent.click(screen.getByTestId("fcd-version-sel-c1"));
    fireEvent.click(screen.getByTestId("fcd-version-sel-c2"));
    await waitFor(() => expect((screen.getByTestId("fcd-versions-diff") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("fcd-versions-diff"));
    await screen.findByTestId("fcd-diff-steps");
    const steps = screen.getByTestId("fcd-diff-steps").textContent ?? "";
    expect(steps).toContain("1. 打开登录页 → 看到账号密码框");
    expect(steps).not.toContain("[{&quot;");
  });

  it("空版本链给诚实空态，不摆「补一个版本」的假门", async () => {
    mockBackend({ versions: { ref_id: "", items: [] } });
    renderPage();
    await settle();
    await screen.findByTestId("fcd-versions-empty");
    expect(screen.getByTestId("fcd-versions-empty").textContent).toContain("暂无版本记录");
  });

  it("版本链取失败画错误态 + 重试把手，不拿空链冒充实测为空", async () => {
    mockBackend({ versionsFail: true });
    renderPage();
    await settle();
    await screen.findByTestId("fcd-versions-error");
    expect(screen.getByTestId("fcd-versions-error").textContent).toContain("版本历史没取到");
    expect(screen.getByText("重试本卡片")).toBeTruthy();
  });

  it("D825 主栏按 MS 拆成六枚页签：顺序 / 默认页 / 切页不丢内容", async () => {
    mockBackend();
    renderPage();
    await settle();
    // 页签顺序＝MS 编辑页：用例详情 / 关联测试用例 / 关联缺陷 / 依赖关系 / 评论 / 变更记录。
    const labels = screen.getAllByRole("tab").map((t) => t.textContent?.trim());
    expect(labels).toEqual(["用例详情", "关联测试用例", "关联缺陷", "依赖关系", "评论", "变更记录"]);
    // 默认落在「用例详情」：用例表单的六项输入仍在该页签里。
    expect(screen.getByTestId("fcd-tab-detail").closest('[role="tab"]')?.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("fcd-main").textContent).toContain("用例内容");
    // 切到「关联缺陷」：页签变激活，且缺陷卡仍完整在 DOM（forceRender，不因换容器丢旧内容）。
    fireEvent.click(screen.getByTestId("fcd-tab-defects"));
    await waitFor(() => expect(screen.getByTestId("fcd-tab-defects").closest('[role="tab"]')?.getAttribute("aria-selected")).toBe("true"));
    expect(screen.getByTestId("fcd-defects").textContent).toContain("关联缺陷（0）");
    expect(screen.getByTestId("fcd-defects-empty").textContent).toContain("当前没有关联缺陷");
    // 六枚页签各自的锚点都在：没有任何一页是编出来的假数据。
    for (const k of ["detail", "automation", "defects", "relations", "comments", "history"]) {
      expect(screen.getByTestId("fcd-tab-" + k)).toBeTruthy();
    }
    expect(screen.getByTestId("case-comments")).toBeTruthy();
    expect(screen.getByTestId("automation-links")).toBeTruthy();
    expect(screen.getByTestId("fcd-history-title").textContent).toContain("变更历史（0）");
  });

  it("缺 functional:case:read 时版本历史卡整块不进 DOM", async () => {
    mockBackend({ versions: VERSIONS });
    useAuth.setState({
      user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
      project: NO_CASE_READ, ready: true,
    });
    renderPage();
    await settle();
    expect(screen.queryByTestId("fcd-versions")).toBeNull();
    // 读面缺位时一条版本请求都不该打（缺位整块不渲染，也不发注定 403 的请求）。
    expect(calls.some((c) => c.url.includes("/versions"))).toBe(false);
  });
});

// D1063：六页签角标。MS CaseEditInfoComponent 只在「关联测试用例 / 关联缺陷 / 依赖关系 /
// 评论」四枚页签上画纯数字的圆形小标（.ms-header，24px 实心主色底 + 白字），
// 「用例详情」「变更记录」没有角标；0 条与没取到都不画数字。
describe("D1063 六页签计数角标", () => {
  const LINK2: CaseDefectLink = { ...LINK, link_id: "l2", defect_id: "d2", num: 900002, title: "提交按钮无反应" };
  const AUTO = (id: string, subjectId: string): AutomationLink => ({
    id, case_id: "c1", subject_type: "api_case", subject_id: subjectId, subject_name: "接口用例" + subjectId,
    created_by: "u1", created_at: "2026-12-26T10:00:00+08:00",
  });
  const COMMENT: CaseComment = {
    id: "cm1", case_id: "c1", parent_id: null, content: "第一条评论", reply_user_id: null,
    reply_user_name: null, created_by: "u1", created_by_name: "张三",
    created_at: "2026-12-26T10:00:00+08:00", updated_at: null, children: [],
  };
  const REL_ITEM = (id: string, kind: "predecessor" | "successor") => ({
    relation_id: id, case: { id: "c9", num: 9, name: "关联用例" + id }, relation_type: kind,
  });

  it("四个有计数的页签按服务端回执画角标（评论吃服务端 total，不是本地条数）", async () => {
    mockBackend({
      automationLinks: [AUTO("al1", "a1"), AUTO("al2", "a2")],
      defectLinks: [LINK, LINK2],
      relations: { predecessors: [REL_ITEM("r1", "predecessor")], successors: [REL_ITEM("r2", "successor")] },
      comments: { items: [COMMENT], total: 3 },
    });
    renderPage();
    await settle();
    expect((await screen.findByTestId("fcd-tab-count-automation")).textContent).toBe("2");
    expect((await screen.findByTestId("fcd-tab-count-defects")).textContent).toBe("2");
    expect((await screen.findByTestId("fcd-tab-count-relations")).textContent).toBe("2");
    expect((await screen.findByTestId("fcd-tab-count-comments")).textContent).toBe("3");
    // 角标挂在对应页签的文字后面，六枚页签的锚点仍在。
    expect(screen.getByTestId("fcd-tab-automation").textContent).toBe("关联测试用例2");
    expect(screen.getByTestId("fcd-tab-defects").textContent).toBe("关联缺陷2");
    expect(screen.getByTestId("fcd-tab-relations").textContent).toBe("依赖关系2");
    expect(screen.getByTestId("fcd-tab-comments").textContent).toBe("评论3");
    // 「用例详情」「变更记录」这两枚没有计数——永远只有原名。
    expect(screen.getByTestId("fcd-tab-detail").textContent).toBe("用例详情");
    expect(screen.getByTestId("fcd-tab-history").textContent).toBe("变更记录");
  });

  it("全为 0 件时不画角标：六个页签文本仍是原名", async () => {
    mockBackend();
    renderPage();
    await settle();
    await screen.findByTestId("auto-link-empty");
    expect(screen.queryByTestId("fcd-tab-count-automation")).toBeNull();
    expect(screen.queryByTestId("fcd-tab-count-defects")).toBeNull();
    expect(screen.queryByTestId("fcd-tab-count-relations")).toBeNull();
    expect(screen.queryByTestId("fcd-tab-count-comments")).toBeNull();
    expect(screen.getAllByRole("tab").map((t) => t.textContent?.trim()))
      .toEqual(["用例详情", "关联测试用例", "关联缺陷", "依赖关系", "评论", "变更记录"]);
  });

  it("取失败时不画数字（不能把没取到演成 0 条），四张卡各自仍画错误态", async () => {
    mockBackend({ fail: ["automation", "defects", "relations", "comments"] });
    renderPage();
    await settle();
    await screen.findByTestId("auto-link-failed");
    await screen.findByTestId("fcd-defects-error");
    await screen.findByTestId("fcd-relations-error");
    await screen.findByTestId("case-comments-error");
    expect(screen.queryByTestId("fcd-tab-count-automation")).toBeNull();
    expect(screen.queryByTestId("fcd-tab-count-defects")).toBeNull();
    expect(screen.queryByTestId("fcd-tab-count-relations")).toBeNull();
    expect(screen.queryByTestId("fcd-tab-count-comments")).toBeNull();
    expect(screen.getAllByRole("tab").map((t) => t.textContent?.trim()))
      .toEqual(["用例详情", "关联测试用例", "关联缺陷", "依赖关系", "评论", "变更记录"]);
  });

  it("点「刷新」后按新回执重画角标：数据变空数字就消失，不留旧数", async () => {
    mockBackend({ defectLinks: [LINK, LINK2] });
    renderPage();
    await settle();
    expect((await screen.findByTestId("fcd-tab-count-defects")).textContent).toBe("2");
    mockBackend();
    fireEvent.click(screen.getByRole("button", { name: /刷新/ }));
    await waitFor(() => expect(screen.queryByTestId("fcd-tab-count-defects")).toBeNull());
    expect((await screen.findByTestId("fcd-defects")).textContent).toContain("关联缺陷（0）");
  });
});

// ── D1065：步骤行的「插入 / 复制 / 删除」────────────────────────────────────
// 对齐 MS CaseStepItem：插/复都是**当前行之后**；复制带两列内容；删除只在
// 「第 1 行且全表只剩这一行」时禁用。序号由数组位置渲染，插删后自动重排。
describe("D1065 步骤行插入 / 复制 / 删除", () => {
  it("插入：在当前行之后插一条空行，序号重排，空行不提交", async () => {
    renderPage();
    await settle();
    fireEvent.click(screen.getByTestId("fcd-step-insert-0"));
    expect((screen.getByTestId("fcd-step-desc-1") as HTMLTextAreaElement).value).toBe("");
    expect((screen.getByTestId("fcd-step-expected-1") as HTMLTextAreaElement).value).toBe("");
    // 原第二行顺延成第 3 行
    expect((screen.getByTestId("fcd-step-desc-2") as HTMLTextAreaElement).value).toBe("填入正确凭据并提交");
    expect(screen.getByTestId("fcd-step-no-0").textContent).toBe("1");
    expect(screen.getByTestId("fcd-step-no-1").textContent).toBe("2");
    expect(screen.getByTestId("fcd-step-no-2").textContent).toBe("3");

    fireEvent.click(screen.getByTestId("fc-detail-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = calls.find((c) => c.method === "PATCH")!.body as { steps: { desc: string; expected: string }[] };
    expect(body.steps).toEqual([
      { desc: "打开登录页", expected: "看到账号密码框" },
      { desc: "填入正确凭据并提交", expected: "跳转到首页" },
    ]);
  });

  it("复制：把当前行的两列内容带到新行，改副本不动原件，保存按行序提交", async () => {
    renderPage();
    await settle();
    fireEvent.click(screen.getByTestId("fcd-step-copy-0"));
    expect((screen.getByTestId("fcd-step-desc-1") as HTMLTextAreaElement).value).toBe("打开登录页");
    expect((screen.getByTestId("fcd-step-expected-1") as HTMLTextAreaElement).value).toBe("看到账号密码框");
    // 原件没被改
    expect((screen.getByTestId("fcd-step-desc-0") as HTMLTextAreaElement).value).toBe("打开登录页");
    // 原来的第二行顺延
    expect((screen.getByTestId("fcd-step-desc-2") as HTMLTextAreaElement).value).toBe("填入正确凭据并提交");

    fireEvent.change(screen.getByTestId("fcd-step-desc-1"), { target: { value: "复制的第一步" } });
    fireEvent.click(screen.getByTestId("fc-detail-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PATCH")).toBe(true));
    const body = calls.find((c) => c.method === "PATCH")!.body as { steps: { desc: string; expected: string }[] };
    expect(body.steps).toEqual([
      { desc: "打开登录页", expected: "看到账号密码框" },
      { desc: "复制的第一步", expected: "看到账号密码框" },
      { desc: "填入正确凭据并提交", expected: "跳转到首页" },
    ]);
  });

  it("删除：首行且唯一行时禁用；有第二行时首行可删；只剩一行后重新禁用", async () => {
    renderPage();
    await settle();
    // 两行时首行可以删（不是「首行不许删」）
    expect((screen.getByTestId("fcd-step-del-0") as HTMLButtonElement).disabled).toBe(false);
    fireEvent.click(screen.getByTestId("fcd-step-del-1"));
    await waitFor(() => expect(screen.queryByTestId("fcd-step-desc-1")).toBeNull());
    expect((screen.getByTestId("fcd-step-del-0") as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByTestId("fcd-step-desc-0") as HTMLTextAreaElement).value).toBe("打开登录页");

    // 再加一行 → 首行又能删了
    fireEvent.click(screen.getByTestId("fcd-step-add"));
    expect((screen.getByTestId("fcd-step-del-0") as HTMLButtonElement).disabled).toBe(false);
  });

  it("只读项目：三枚操作都不渲染", async () => {
    useAuth.setState({ project: READONLY, ready: true });
    renderPage();
    await settle();
    expect(screen.queryByTestId("fcd-step-insert-0")).toBeNull();
    expect(screen.queryByTestId("fcd-step-copy-0")).toBeNull();
    expect(screen.queryByTestId("fcd-step-del-0")).toBeNull();
  });
});
