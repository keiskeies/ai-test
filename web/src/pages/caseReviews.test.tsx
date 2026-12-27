// 用例评审页（D194）组件测试：列表/权限门 + 详情结论提交/历史。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

import CaseReviewsPage from "./caseReviews";
import CaseReviewDetailPage from "./caseReviewDetail";
import { useAuth } from "../auth/store";
import type { ReviewCaseRow, ReviewRow } from "../api/review";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
const READONLY = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };

const REVIEW: ReviewRow = {
  id: "r1", num: 100001, project_id: "p1", module_id: "m1", name: "登录评审",
  description: null, pass_rule: "single", tags: ["回归", "冒烟"],
  start_at: null, end_at: null, started: true,
  status: "in_review", case_count: 1, pass_count: 0, resolved_count: 0, pass_rate: 0,
  reviewer_count: 1, reviewer_names: ["李四"], created_by: "u1", created_by_name: "张三",
  created_at: "2026-11-23T10:00:00+08:00", updated_at: "2026-11-23T10:00:00+08:00",
};
const RCASE: ReviewCaseRow = {
  id: "rc1", review_id: "r1", case_id: "c1", case_name: "登录成功",
  case_exists: true, result: "pending", re_review: false,
  reviewers: [{ user_id: "u2", name: "李四" }], updated_at: "2026-11-23T10:00:00+08:00",
};

const calls: { url: string; method: string; body: unknown }[] = [];

// ── F-6 评审工作台的三条从属读面 ──────────────────────────────────────────────
// 行首「评审」现在开的是 ReviewWorkbench，它进场就并发问用例体 / 关联缺陷 / 依赖 / 附件
// （见 `pages/caseReview/ReviewWorkbench.tsx` 表头的「前端编排，不新建聚合端点」）。
// 本文件的桩对未 mock 的 URL 是**直接抛**的，漏一条 = 那一块画成错误态。这里给的是
// 最小形状：下面那条用例只断 POST 的 url 与 body，但**用例体必须带 steps** ——
// 内容没到手时结论钮是 disabled（看不见不许下结论），少这一条就点不动，
// 红起来像「行首提交坏了」，其实坏的是桩（同本文件 distribution 那条桩的教训）。
const WB_CASE = { id: "c1", num: 100001, project_id: "p1", module_id: null, template_id: "tpl1",
  name: "登录成功", priority: "P2", description: null, precondition: null,
  steps: [{ desc: "输入正确账号密码", expected: "跳到工作台" }], remark: null,
  case_status: "prepare", recycled: false, custom_fields: {}, owner_id: null, owner_name: null,
  tags: [], created_by: null, created_by_name: null, updated_by: null, updated_by_name: null,
  created_at: null, updated_at: null };
/** 词表内的缺陷状态码（`api/defect.ts` STATUS_META 的 new = 新建）。 */
const WB_DEFECTS = { items: [{ link_id: "l1", defect_id: "d1", num: 9001, title: "下单金额算错",
  status: "new", priority: "P1", severity: null, recycled: false, handle_user_id: null }], total: 1 };

// D221：评审页工具栏要的 /filter-meta（形状与后端 filter_registry 一致）。
// supported_view_types 必须含 case_review，否则工具栏按「本页不支持」画——
// 那会把「桩没 mock 到」演成「功能不存在」。
const REVIEW_META = {
  view_type: "case_review",
  fields: [
    { field: "name", label: "评审名称", kind: "text",
      ops: ["CONTAINS", "EQUALS", "IN", "NOT_CONTAINS", "NOT_EQUALS", "NOT_IN"] },
    { field: "pass_rule", label: "通过规则", kind: "enum",
      ops: ["EMPTY", "EQUALS", "IN", "NOT_EQUALS", "NOT_EMPTY"] },
  ],
  supported_view_types: ["case_review"],
  view_label: "用例评审",
  operators: [], labels: {}, kinds: {}, unavailable: {},
};

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function mockBackend(): void {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });
    if (url.includes("/filter-meta")) return resp(200, REVIEW_META);
    if (url.includes("/saved-views")) return resp(200, []);
    if (url.includes("/case-review-modules/tree")) {
      return resp(200, { tree: [{ id: "m1", parent_id: null, name: "登录评审模块", sort: 0,
        status: "normal", review_count: 1, children: [] }], recycled: [] });
    }
    if (url.includes("/projects/p1/members")) {
      return resp(200, { items: [{ user_id: "u2", account: "li", name: "李四" }] });
    }
    if (url.includes("/functional-cases?") && method === "GET") {
      return resp(200, { items: [{ id: "c1", num: 100001, project_id: "p1", module_id: null,
        template_id: "tpl1", name: "登录成功", priority: "P2", description: null, recycled: false,
        custom_fields: {}, created_by: null, created_by_name: null, updated_by: null,
        updated_by_name: null, created_at: null, updated_at: null }], total: 1 });
    }
    // ── F-6 评审工作台的四发读面（见上面 WB_CASE 的注释）。三条都排在
    // `/functional-cases/c1/reviews` 那条**之前**，但认得比它更紧：详情那条路径后面紧跟 `?`，
    // 反查那条是 `/reviews` 结尾，互不吃掉。
    if (/\/functional-modules\/tree\?/.test(url) && method === "GET") {
      return resp(200, { tree: [], recycled: [] });
    }
    if (/\/functional-cases\/[^/?]+\?/.test(url) && method === "GET") return resp(200, WB_CASE);
    if (url.includes("/defect-links") && method === "GET") return resp(200, WB_DEFECTS);
    if (url.includes("/relations") && method === "GET") {
      return resp(200, { predecessors: [], successors: [] });
    }
    if (url.includes("/attachments?") && method === "GET") return resp(200, { items: [] });
    if (url.endsWith("/case-reviews/batch-move") && method === "POST") {
      return resp(200, { moved: (body as { review_ids: string[] }).review_ids.length });
    }
    if (/\/case-reviews\?/.test(url) && method === "GET") {
      return resp(200, { items: [REVIEW], next_cursor: null, total: 1 });
    }
    if (/\/case-reviews\/r1\/cases\?/.test(url) && method === "GET") {
      return resp(200, { items: [RCASE], next_cursor: null, total: 1 });
    }
    // 1.6 起详情页的数据腿是 distribution（合计 + 关注态 + 评审人结果分布一枪取回），
    // 不再是裸的 GET /case-reviews/{id}。桩必须接住它：这个桩对未 mock 的 URL 是直接抛的，
    // 漏一条 = 详情页画成加载失败 = 下面那一组"找不到 review-detail-title"的红，
    // 红得像详情页坏了，其实坏的是桩。
    if (/\/case-reviews\/r1\/distribution/.test(url) && method === "GET") {
      return resp(200, { ...REVIEW, followed: false, follower_count: 0,
        reviewer_results: [{ user_id: "u2", name: "李四", assigned: 1,
          pass_count: 0, fail_count: 0, pending_count: 1 }] });
    }
    if (/\/case-reviews\/r1\?/.test(url) && method === "GET") return resp(200, REVIEW);
    // D342：评审脑图（作用域树，只读投影 + 结论字段）
    if (/\/case-reviews\/r1\/minder/.test(url) && method === "GET") {
      return resp(200, {
        project_id: "p1", review_id: "r1",
        nodes: [{ id: "m1", name: "登录模块", case_count: 1, children: [],
          cases: [{ id: "c1", num: 100001, name: "登录成功", priority: "P2",
            module_id: "m1", result: "pass", re_review: false }] }],
        unfiled_cases: [{ id: "c9", num: 100009, name: "无模块用例", priority: "P3",
          module_id: null, result: "pending", re_review: false }],
        total_cases: 2,
      });
    }
    if (/\/case-reviews\/r1\/cases\/[^/?]+\/results$/.test(url) && method === "POST") {
      const cid = decodeURIComponent(url.split("/cases/")[1].split("/")[0]);
      return resp(201, { ...RCASE, case_id: cid,
        result: body.action === "fail" ? "fail" : "pass" });
    }
    if (/\/case-reviews\/r1\/cases\/c1\/results\?/.test(url) && method === "GET") {
      return resp(200, { items: [
        { id: "h1", user_id: "u2", user_name: "李四", action: "suggestion",
          comment: "先看看", active: false, created_at: "2026-11-23T10:01:00+08:00" },
        { id: "h2", user_id: "u2", user_name: "李四", action: "pass",
          comment: null, active: true, created_at: "2026-11-23T10:02:00+08:00" },
      ] });
    }
    if (/\/functional-cases\/c1\/reviews/.test(url)) return resp(200, { items: [] });
    if (url.endsWith("/case-reviews") && method === "POST") {
      return resp(201, { ...REVIEW, id: "r9" });
    }
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

afterEach(cleanup);
beforeEach(() => {
  cleanup();
  localStorage.clear();
  mockBackend();
  useAuth.setState({
    user: { id: "u2", account: "a", name: "李四", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

function renderList(): void {
  render(
    <MemoryRouter initialEntries={["/reviews"]}>
      <Routes>
        <Route path="/reviews" element={<CaseReviewsPage />} />
        <Route path="/reviews/:id" element={<div data-testid="route-detail">详情</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

function renderDetail(): void {
  render(
    <MemoryRouter initialEntries={["/reviews/r1"]}>
      <Routes><Route path="/reviews/:id" element={<CaseReviewDetailPage />} /></Routes>
    </MemoryRouter>,
  );
}

describe("评审列表", () => {
  it("渲染评审行与状态/通过率", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录评审")).toBeTruthy());
    expect(screen.getByText("评审中")).toBeTruthy();
    expect(screen.getByTestId("review-new")).toBeTruthy();
  });

  it("READONLY：新建/删除不在 DOM", async () => {
    useAuth.setState({ project: READONLY });
    renderList();
    await waitFor(() => expect(screen.getByText("登录评审")).toBeTruthy());
    expect(screen.queryByTestId("review-new")).toBeNull();
    expect(screen.queryByTestId("review-del")).toBeNull();
  });
});

describe("评审详情", () => {
  /** 行操作合并为「评审 + ⋯」（2026-12-03 交互规范 §3）：次要动作要先展开菜单再点。
   *  「评审」是主操作（行内直点，见上面那条用例），历史/重审/移除在 ⋯ 里。 */
  async function openRowMenu(index = 0, expectId = "review-case-history"): Promise<void> {
    const more = (await screen.findAllByTestId("review-row-actions-more"))[index];
    fireEvent.click(more);
    await waitFor(() => expect(screen.getByTestId(expectId)).toBeTruthy());
  }

  it("渲染用例行；提交通过走 POST 结论", async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByTestId("review-detail-title").textContent).toBe("登录评审"));
    expect(screen.getByText("登录成功")).toBeTruthy();
    // F-6 之后行首「评审」开的是评审工作台，不再是那枚小 Modal（同文件 D342 那条走脑图
    // 路径的仍用 review-submit-ok，那条照常绿就是它还在服务的证据）。这条测试的意图一个字
    // 没变 —— 从行首提交 → 断 POST 的 url 与 body —— 只是提交动作换了地方：抽屉里点 rw-submit。
    fireEvent.click(screen.getByTestId("review-case-submit"));
    await screen.findByTestId("review-workbench");
    // 工作台要先把这一条用例的内容读到手才允许下结论（rw-submit 在 blocked 时是 disabled），
    // 所以这里必须接住那四发读面，否则「点了按钮却没发请求」会红在无关处。
    const ok = await screen.findByTestId("rw-submit");
    await waitFor(() => expect((ok as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(ok);
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && /\/case-reviews\/r1\/cases\/c1\/results$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ project_id: "p1", review_id: "r1", case_id: "c1", action: "pass" });
    });
  });

  it("历史：展示有效/作废两条", async () => {
    renderDetail();
    await waitFor(() => expect(screen.getByText("登录成功")).toBeTruthy());
    await openRowMenu();
    fireEvent.click(screen.getByTestId("review-case-history"));
    await waitFor(() => expect(screen.getByText("先看看")).toBeTruthy());
    expect(screen.getAllByText("有效").length).toBeGreaterThan(0);
    expect(screen.getAllByText("作废").length).toBeGreaterThan(0);
  });
});

// ── D221：评审页的 D47-a 三件套 ────────────────────────────────────────────────
describe("评审列表 D221 高级搜索与列设置", () => {
  const lastListUrl = (): string => [...calls].reverse()
    .find((c) => c.method === "GET" && /\/case-reviews\?/.test(c.url))!.url;

  it("空条件不拼 filter；应用「评审名称包含 登录」后下一次列表请求带条件 JSON", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录评审")).toBeTruthy());
    // 空条件整个参数不上线（不是 filter=）
    expect(new URL(lastListUrl(), "http://x").searchParams.has("filter")).toBe(false);
    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const cond = await within(panel).findByTestId("lt-cond-row");
    fireEvent.change(within(cond).getByTestId("lt-val-text"), { target: { value: "登录" } });
    fireEvent.click(within(panel).getByTestId("lt-apply"));
    await waitFor(() =>
      expect(new URL(lastListUrl(), "http://x").searchParams.get("filter")).toBeTruthy());
    // 字段名来自后端 meta 的第一项（name），前端不自列字段
    expect(JSON.parse(new URL(lastListUrl(), "http://x").searchParams.get("filter")!)).toEqual({
      search_mode: "AND",
      conditions: [{ field: "name", operator: "CONTAINS", value: "登录" }],
    });
  });

  it("D826 默认首屏列按 MS 顺序：评审名称/评审人/所属项目/所属模块/创建人/状态（+操作）", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录评审")).toBeTruthy());
    const ths = (): string[] => Array.from(document.querySelectorAll(".ant-table-thead th"))
      .map((e) => (e.textContent ?? "").trim()).filter(Boolean);
    // 勾选列表头是 SelectScopeTitle（有文字），略去后按 MS 顺序比对数据列 + 操作列。
    const data = ths().filter((t) => !/选择|全选/.test(t));
    expect(data).toEqual(["评审名称", "评审人", "所属项目", "所属模块", "创建人", "状态", "操作"]);
    // 默认收起的 9 列一个都不在表头（可进列设置勾回，见下一条）。
    for (const hidden of ["创建时间", "截止时间", "标签", "用例数", "通过率", "阶段", "规则", "更新时间", "ID"]) {
      expect(ths()).not.toContain(hidden);
    }
  });

  it("列设置：默认勾选 6 列；勾「通过率」「标签」即出现，再勾掉即消失", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录评审")).toBeTruthy());
    const thead = (): string => document.querySelector(".ant-table-thead")?.textContent ?? "";
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    // D826：列设置清单顺序改成 MS 表头顺序（TP 扩展列排后）。
    expect(labels).toEqual(["评审名称", "评审人", "所属项目", "所属模块", "创建人", "状态",
      "创建时间", "截止时间", "标签", "用例数", "通过率", "阶段", "规则", "更新时间", "ID"]);
    // D826 默认勾选 = 前 6 个数据列（+ 勾选列/操作列不在列设置里，表头共 8 格）。
    expect(boxes.filter((b) => b.checked).map((b) => (b.closest("label")?.textContent ?? "").trim()))
      .toEqual(["评审名称", "评审人", "所属项目", "所属模块", "创建人", "状态"]);
    expect(boxes[labels.indexOf("通过率")].checked).toBe(false);
    expect(thead()).not.toContain("通过率");
    fireEvent.click(boxes[labels.indexOf("通过率")]);
    await waitFor(() => expect(thead()).toContain("通过率"));
    fireEvent.click(boxes[labels.indexOf("通过率")]);
    await waitFor(() => expect(thead()).not.toContain("通过率"));
    expect(thead()).toContain("状态");
  });
  // D291：MS 评审表单/列表的标签。
  it("列表画标签（两枚 + 溢出计数）；新建带标签 → POST body 带 tags", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录评审")).toBeTruthy());
    // D826：标签列默认收进列设置，勾上才在表头出现。
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const colPanel = await screen.findByTestId("lt-col-panel");
    const tagBox = within(colPanel).getAllByRole("checkbox")
      .find((b) => (b.closest("label")?.textContent ?? "").trim() === "标签") as HTMLInputElement | undefined;
    if (!tagBox) throw new Error("列设置面板里没有「标签」——清单改了要同步本例");
    fireEvent.click(tagBox);
    await waitFor(() => expect(screen.queryByTestId("review-tags-r1")).toBeTruthy());
    const tagCell = screen.getByTestId("review-tags-r1");
    expect(tagCell.textContent).toContain("回归");
    expect(tagCell.textContent).toContain("冒烟");

    fireEvent.click(screen.getByText("创建用例评审"));
    const input = await screen.findByTestId("review-field-tags")
      .then((el) => el.querySelector("input") as HTMLInputElement);
    fireEvent.change(input, { target: { value: "回归" } });
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 });
    fireEvent.change(screen.getByTestId("review-field-name"), { target: { value: "带标签评审" } });
    // D296：用例/评审人已改为可留空（详情页再规划）；这里仍补上，覆盖「带用例创建」的路径。
    const caseSel = screen.getByTestId("review-field-cases").querySelector("input") as HTMLInputElement;
    fireEvent.change(caseSel, { target: { value: "登录成功" } });
    fireEvent.keyDown(caseSel, { key: "Enter", keyCode: 13 });
    const revSel = screen.getByTestId("review-field-reviewers").querySelector("input") as HTMLInputElement;
    fireEvent.change(revSel, { target: { value: "李四" } });
    fireEvent.keyDown(revSel, { key: "Enter", keyCode: 13 });
    fireEvent.click(screen.getByTestId("review-save"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/case-reviews"));
      expect(c).toBeTruthy();
      expect((c!.body as { tags: string[] }).tags).toContain("回归");
    });
  });

  // D296：MS 的评审是「创建 → 规划&执行」两步入场。以前弹窗硬拦「至少一条用例 / 一位评审人」，
  // 等于把第二步的门槛搬到第一步；这里钉住「只填名称也能建，建完直接进详情」。
  it("D296 只填名称即可创建（用例/评审人留空）→ POST 带空数组且跳详情", async () => {
    renderList();
    await waitFor(() => expect(screen.getByText("登录评审")).toBeTruthy());
    fireEvent.click(screen.getByText("创建用例评审"));
    fireEvent.change(await screen.findByTestId("review-field-name"),
      { target: { value: "先建后规划" } });
    fireEvent.click(screen.getByTestId("review-save"));

    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/case-reviews"));
      expect(c).toBeTruthy();
      const body = c!.body as { case_ids: string[]; reviewer_ids: string[] };
      expect(body.case_ids).toEqual([]);
      expect(body.reviewer_ids).toEqual([]);
    });
    // 建完直接落在详情页 —— 「规划&执行」发生的地方
    await waitFor(() => expect(screen.getByTestId("route-detail")).toBeTruthy());
  });
});

// ── D334：评审关注（星 + 视图轴）与批量移模块 ─────────────────────────────────
// 与 D333 同口径：自带一份桩，不动全文件共用的 mockBackend（它的行形状被上面十来条用例
// 依赖，为一颗星去改等于让十来条用例替我担保）。
describe("D334 评审关注与批量移动", () => {
  const ROWS: ReviewRow[] = [
    { ...REVIEW, id: "r1", name: "登录评审", module_id: "m1" },
    { ...REVIEW, id: "r2", name: "退款评审", module_id: null, num: 100002 },
  ];
  const TREE = [{ id: "m1", parent_id: null, name: "登录模块", sort: 0, status: "normal",
    review_count: 1, children: [] }];

  function boxes(): HTMLElement[] {
    return Array.from(document.querySelectorAll(
      '.ant-table-tbody tr.ant-table-row input[type="checkbox"]'));
  }

  /** 批量入口 2026-12-11 从表上方横条改成行首竖排 ⋮ 菜单：勾选后先展开菜单，批量项才在 DOM 里。 */
  async function openBatch(): Promise<HTMLElement> {
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    return screen.findByTestId("review-batch-bar");
  }

  // followed 由「库里这一行在不在」现算：关注表是唯一真相，桩里也用 Set 存，
  // 免得测试自己先假设了一个 followed 布尔列（那正是后端刻意不建的东西）。
  function followMock(init: string[] = []) {
    const listUrls: string[] = [];
    const followed = new Set(init);
    const rows = () => ROWS.map((r) => ({ ...r, followed: followed.has(r.id) }));
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    global.fetch = vi.fn(async (input: RequestInfo | URL, initReq?: RequestInit) => {
      const url = String(input);
      const method = (initReq?.method ?? "GET").toUpperCase();
      if (url.includes("/filter-meta")) return resp(REVIEW_META);
      if (url.includes("/saved-views")) return resp([]);
      if (url.includes("/case-review-modules/tree")) return resp({ tree: TREE, recycled: [] });
      if (url.includes("/projects/p1/members")) return resp({ items: [] });
      if (/\/case-reviews\/[^/?]+\/(un)?follow$/.test(url)) {
        const id = decodeURIComponent(url.split("/case-reviews/")[1].split("/")[0]);
        if (url.endsWith("/unfollow")) followed.delete(id); else followed.add(id);
        return resp({ following: url.endsWith("/follow"), follower_count: followed.size });
      }
      if (url.includes("/case-reviews/batch-move")) {
        const body = JSON.parse(String(initReq?.body ?? "{}")) as { review_ids: string[] };
        // 桩不真改 module_id：整份用例没断言落点，改了只会让后跑的用例替我担保
        const missing = body.review_ids.filter((id) => !ROWS.some((x) => x.id === id));
        if (missing.length) return resp({ code: "not_found", message: "评审不存在" }, 404);
        return resp({ moved: body.review_ids.length });
      }
      if (/\/case-reviews\?/.test(url) && method === "GET") {
        listUrls.push(url);
        const q = new URL(url, "http://x").searchParams;
        const wantFollowed = q.get("followed_by_me") === "true";
        const wantUnfiled = q.get("unfiled_only") === "true";
        const hit = rows().filter((r) => (!wantFollowed || followed.has(r.id))
          && (!wantUnfiled || r.module_id === null));
        return resp({ items: hit, next_cursor: null, total: hit.length });
      }
      throw new Error("未 mock 的请求: " + method + " " + url);
    }) as unknown as typeof fetch;
    return { listUrls, followed };
  }
  const listQs = (urls: string[]) => urls.map((u) => new URL(u, "http://x").searchParams);

  it("点星：POST /case-reviews/{id}/follow 带 project_id+review_id，回执改本行且不重取整页", async () => {
    followMock();
    renderList();
    const star = async () => screen.findByTestId("review-follow-r1");
    expect((await star()).getAttribute("data-followed")).toBe("0");
    const listGets = () => (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter((c) => /\/case-reviews\?/.test(String(c[0]))).length;
    const before = listGets();

    fireEvent.click(screen.getByTestId("review-follow-r1"));
    await waitFor(() => expect(screen.getByTestId("review-follow-r1")
      .getAttribute("data-followed")).toBe("1"));
    const call = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .find((c) => /\/case-reviews\/r1\/follow$/.test(String(c[0])));
    expect(call).toBeTruthy();
    expect(JSON.parse(String(call![1]?.body))).toEqual({ project_id: "p1", review_id: "r1" });
    expect(listGets()).toBe(before); // 以回执为准 ≠ 点完重取整页
    // 反向：再点一次走 unfollow，星回到 0
    fireEvent.click(screen.getByTestId("review-follow-r1"));
    await waitFor(() => expect(screen.getByTestId("review-follow-r1")
      .getAttribute("data-followed")).toBe("0"));
    expect((global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .some((c) => /\/case-reviews\/r1\/unfollow$/.test(String(c[0])))).toBe(true);
  });

  it("「我关注的」上线的是 followed_by_me，筛的是库里真关注的那几行（含反向对照）", async () => {
    const h = followMock(["r2"]);
    renderList();
    await screen.findByTestId("review-follow-r1");
    expect(listQs(h.listUrls).some((q) => q.has("followed_by_me"))).toBe(false);

    fireEvent.click(await screen.findByTestId("lt-search"));
    fireEvent.click(await screen.findByTestId("review-followed-only"));
    await waitFor(() => expect(screen.getAllByTestId("review-row-name").map((e) => e.textContent))
      .toEqual(["退款评审"]));
    expect(listQs(h.listUrls)[h.listUrls.length - 1].get("followed_by_me")).toBe("true");
    // 反向对照：只有「缩成一行」这条腿的话，把 followed_by_me 恒传 true 的实现同样过
    fireEvent.click(screen.getByTestId("review-followed-only"));
    await waitFor(() => expect(screen.getAllByTestId("review-row-name")).toHaveLength(2));
  });

  it("「我关注的」视图里取关 → 这行重取后消失（不是留在桌上冒充关注）", async () => {
    followMock(["r1", "r2"]);
    renderList();
    await screen.findByTestId("review-follow-r1");
    fireEvent.click(await screen.findByTestId("lt-search"));
    fireEvent.click(await screen.findByTestId("review-followed-only"));
    await waitFor(() => expect(screen.getAllByTestId("review-row-name")).toHaveLength(2));

    fireEvent.click(screen.getByTestId("review-follow-r1"));
    await waitFor(() => expect(screen.getAllByTestId("review-row-name").map((e) => e.textContent))
      .toEqual(["退款评审"]));
  });

  it("勾 2 行 → 选模块 → POST batch-move 带 review_ids + module_id，成功后收回批量条", async () => {
    followMock();
    renderList();
    await screen.findByTestId("review-follow-r1");
    expect(screen.queryByTestId("review-batch-bar")).toBeNull(); // 没选就没有批量菜单段
    fireEvent.click(boxes()[0]);
    fireEvent.click(boxes()[1]);
    await openBatch();
    fireEvent.click(screen.getByTestId("review-batch-move"));
    const target = await screen.findByTestId("review-move-target");
    fireEvent.mouseDown(target.querySelector(".ant-select-selector") as Element);
    const opt = await waitFor(() => {
      const o = Array.from(document.querySelectorAll(".ant-select-item-option"))
        .find((e) => (e.textContent ?? "").includes("登录模块"));
      if (!o) throw new Error("下拉里没有登录模块");
      return o as HTMLElement;
    });
    fireEvent.click(opt);
    fireEvent.click(screen.getByTestId("review-move-ok"));
    await waitFor(() => {
      const c = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
        .find((x) => /\/case-reviews\/batch-move$/.test(String(x[0])));
      expect(c).toBeTruthy();
      expect(JSON.parse(String(c![1]?.body))).toEqual({
        project_id: "p1", review_ids: ["r1", "r2"], module_id: "m1",
      });
    });
    // 移动完清空选择：行首竖排 ⋮ 与批量菜单一起收起（否则「已选 2 项」挂在一条已移走的批次上）
    await waitFor(() => expect(screen.queryByTestId("batch-menu-trigger")).toBeNull());
    expect(screen.queryByTestId("review-batch-bar")).toBeNull();
  });

  it("落点保持默认「未分类」→ body 的 module_id 是 null（不是字符串 __unfiled__）", async () => {
    followMock();
    renderList();
    await screen.findByTestId("review-follow-r1");
    fireEvent.click(boxes()[0]);
    await openBatch();
    fireEvent.click(screen.getByTestId("review-batch-move"));
    await screen.findByTestId("review-move-target"); // 打开即默认选中「未分类」，不碰下拉
    fireEvent.click(screen.getByTestId("review-move-ok"));
    await waitFor(() => {
      const c = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
        .find((x) => /\/case-reviews\/batch-move$/.test(String(x[0])));
      expect(c).toBeTruthy();
      expect(JSON.parse(String(c![1]?.body))).toEqual({
        project_id: "p1", review_ids: ["r1"], module_id: null,
      });
    });
  });

  it("空表文案分两种：关注轴说「还没关注」，常规轴自带「新建评审」把手", async () => {
    // 两套 0 行（关注与否都空），否则「关掉关注轴回到常规文案」那条腿没法演：
    // 若只是「筛后没行」，关掉轴就有行了，断言的是行数而不是文案分支。
    const resp = (json: unknown) =>
      ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/filter-meta")) return resp(REVIEW_META);
      if (url.includes("/saved-views")) return resp([]);
      if (url.includes("/case-review-modules/tree")) return resp({ tree: TREE, recycled: [] });
      if (url.includes("/projects/p1/members")) return resp({ items: [] });
      if (/\/case-reviews\?/.test(url)) return resp({ items: [], next_cursor: null, total: 0 });
      throw new Error("未 mock 的请求: " + url);
    }) as unknown as typeof fetch;

    renderList();
    // D417：常规空轴不再用指路句「点「新建评审」开始」——把手直接画在空态里，判据改成把手在。
    await waitFor(() => expect(screen.getByText("还没有评审")).toBeTruthy());
    expect(document.body.textContent).not.toContain("点「新建评审」开始");
    expect(screen.getByTestId("review-new-empty")).toBeTruthy();
    fireEvent.click(await screen.findByTestId("lt-search"));
    fireEvent.click(await screen.findByTestId("review-followed-only"));
    await waitFor(() => expect(screen.getByText("你还没关注任何评审（点行名左侧的星标关注）"))
      .toBeTruthy());
    expect(screen.queryByText("还没有评审")).toBeNull();
    // 关注轴也是筛选轴：递的是「清除筛选」（把轴关掉），不是又一枚新建。
    expect(screen.queryByTestId("review-new-empty")).toBeNull();
    expect(screen.getByTestId("review-empty-clear")).toBeTruthy();
  });

  it("权限分得开：只有 update → 星与勾选框在、删除不在；只有 delete → 反过来", async () => {
    // 为什么不能只测 READONLY：那条用例里 update 与 delete 同时缺席，把星的门从
    // update 换成 delete 照样全绿（实测 F1 之外的恒绿腿）。两个角色各缺一半才分得出。
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["*:read", "review:review:update"] } });
    followMock();
    renderList();
    await screen.findByTestId("review-follow-r1");
    expect(boxes()).toHaveLength(2);
    expect(screen.queryByTestId("review-del")).toBeNull();
    cleanup();

    followMock();
    useAuth.setState({ project: { ...PROJECT, my_role: "MEMBER",
      my_perms: ["*:read", "review:review:delete"] } });
    renderList();
    await waitFor(() => expect(screen.getByText("登录评审")).toBeTruthy());
    expect(screen.queryByTestId("review-follow-r1")).toBeNull();
    expect(boxes()).toHaveLength(0);
    expect(screen.queryByTestId("review-batch-bar")).toBeNull();
    // 删除是行内常驻圆形图标（对齐 MS operator-width=220px）：两行都在 DOM 里。
    await waitFor(() => expect(screen.getAllByTestId("review-del")).toHaveLength(2)); // 删除在 → 证明不是整页没权限
  });

  it("READONLY：星、勾选框、「我关注的」之外的写入口都不在 DOM", async () => {
    useAuth.setState({ project: READONLY });
    followMock(["r1"]);
    renderList();
    await waitFor(() => expect(screen.getByText("登录评审")).toBeTruthy());
    expect(screen.queryByTestId("review-follow-r1")).toBeNull(); // 关注是写副作用，不借读位
    expect(boxes()).toHaveLength(0);
    fireEvent.click(await screen.findByTestId("lt-search"));
    fireEvent.click(await screen.findByTestId("review-followed-only"));
    await waitFor(() => expect(screen.getAllByTestId("review-row-name").map((e) => e.textContent))
      .toEqual(["登录评审"])); // 只读也能按关注筛（读路径）
  });

  // ── D1531：评审左树「未分类」入口（MS「未规划模块」同族）───────────────────
  // 后端 ReviewListIn.unfiled_only 早已在（case_reviews.module_id IS NULL），只是列表页左树
  // 没接：ModuleTree 不传 unfiledLabel 就不画那一行。轴与模块 selected 互斥，哨兵不上线。
  it("未分类入口：点它 → unfiled_only=true 且 module_id 不上线；再点「全部评审」即退出", async () => {
    const h = followMock();
    renderList();
    await screen.findByTestId("review-follow-r1");
    await screen.findByText("登录模块");
    expect(screen.getByTestId("module-unfiled").textContent).toContain("未分类");

    // 先选一个有模块的行，再切未分类：旧 module_id 必须被清掉
    fireEvent.click(screen.getByText("登录模块"));
    await waitFor(() => expect(listQs(h.listUrls)[h.listUrls.length - 1].get("module_id")).toBe("m1"));
    fireEvent.click(screen.getByTestId("module-unfiled"));
    await waitFor(() => {
      const q = listQs(h.listUrls)[h.listUrls.length - 1];
      expect(q.get("unfiled_only")).toBe("true");
      expect(q.has("module_id")).toBe(false);
    });
    // 反向对照：桩按 unfiled_only 真筛，列表只剩 module_id=null 的那一行
    await waitFor(() => expect(screen.getAllByTestId("review-row-name").map((e) => e.textContent))
      .toEqual(["退款评审"]));

    // 点「全部评审」：未分类轴退出，列表回到两行
    fireEvent.click(screen.getByTestId("module-all"));
    await waitFor(() => expect(screen.getAllByTestId("review-row-name")).toHaveLength(2));
    const q = listQs(h.listUrls)[h.listUrls.length - 1];
    expect(q.has("unfiled_only")).toBe(false);
    expect(q.has("module_id")).toBe(false);
  });
});

// ── D342：评审脑图（作用域树，只批状态不新开结构写）────────────────────────
describe("D342 评审脑图", () => {
  it("切到脑图：作用域树孤例进未分类，徽标直读 case.result，树上批结论开既有评审弹窗", async () => {
    renderDetail();
    await screen.findByTestId("review-detail-title");
    fireEvent.click(within(screen.getByTestId("review-view")).getByText("脑图"));
    await waitFor(() => expect(screen.getByTestId("review-minder")).not.toBeNull());
    // 作用域树来自 /case-reviews/r1/minder（消费链钉住；effect 依赖 loading 会发两次，不断「恰好一条」）
    expect(getsMinder().length).toBeGreaterThan(0);
    expect(screen.getByTestId("minder-module-m1")).not.toBeNull();
    expect(screen.getByTestId("minder-unfiled")).not.toBeNull();
    expect(screen.getByTestId("minder-case-c9")).not.toBeNull();
    // 结论徽标直读 case.result：c1=pass→「通过」（徽标用 review-minder-badge-c1）
    expect(screen.getByTestId("review-minder-badge-c1").textContent).toContain("通过");
    // 可写角色（PROJECT_ADMIN）：树上「批结论」钮在场，点开走既有单条评审弹窗（submit 端点）
    fireEvent.click(screen.getByTestId("minder-case-mark-c9"));
    const ok = await screen.findByTestId("review-submit-ok");
    fireEvent.click(ok);
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST"
        && /\/case-reviews\/r1\/cases\/c9\/results$/.test(x.url));
      expect(c).toBeTruthy();
      expect(c!.body).toMatchObject({ project_id: "p1", review_id: "r1", case_id: "c9", action: "pass" });
    });
  });

  it("READONLY：脑图只读——树上「批结论」钮不渲染（徽标照画）", async () => {
    useAuth.setState({ project: READONLY });
    renderDetail();
    await screen.findByTestId("review-detail-title");
    fireEvent.click(within(screen.getByTestId("review-view")).getByText("脑图"));
    await waitFor(() => expect(screen.getByTestId("review-minder")).not.toBeNull());
    // 只读用户没有写入口：任何一条用例叶都不给「批结论」钮
    expect(screen.queryByTestId("minder-case-mark-c1")).toBeNull();
    expect(screen.queryByTestId("minder-case-mark-c9")).toBeNull();
    // 正对照：徽标（读信息）照常画
    expect(screen.getByTestId("review-minder-badge-c1")).not.toBeNull();
  });
});

function getsMinder(): string[] {
  return calls.filter((c) => c.method === "GET" && /\/case-reviews\/r1\/minder/.test(c.url)).map((c) => c.url);
}

// ── D395：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）────────────────
// 205 条 = 两页拉取（200 + 5）。桩按 size/current 真切片，两种模式才分得开。
function mockManyReviews(total: number): void {
  const all = Array.from({ length: total }, (_, i) => ({
    ...REVIEW, id: "r" + (i + 1), num: 100000 + i,
    name: i === 0 ? REVIEW.name : "评审" + (i + 1),
  }));
  const base = global.fetch;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    if (/\/case-reviews\?/.test(url) && method === "GET") {
      const q = new URLSearchParams(url.slice(url.indexOf("?") + 1));
      const size = Number(q.get("size") ?? 20);
      const cur = Number(q.get("current") ?? 1);
      const items = all.slice((cur - 1) * size, cur * size);
      calls.push({ url, method, body: undefined });
      return resp(200, { items, next_cursor: null, total: all.length });
    }
    return base(input as RequestInfo | URL, init);
  }) as unknown as typeof fetch;
}

const size200ReviewCalls = (): number => calls.filter((c) =>
  c.method === "GET" && /\/case-reviews\?/.test(c.url) && new URLSearchParams(
    c.url.slice(c.url.indexOf("?") + 1)).get("size") === "200").length;

describe("D395 表头全选范围", () => {
  it("选择所有数据：按 200/页翻页拉全量，批量移动带全部 205 个 id", async () => {
    mockManyReviews(205);
    renderList();
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 205 条"));

    fireEvent.click(screen.getByTestId("review-sel-scope"));
    await waitFor(() => expect(screen.getByTestId("review-sel-menu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("review-sel-menu")).getByText("选择所有数据（共 205 条）"));
    // 全选要先按 200/页把 205 条拉回来（异步）：等行复选框落成勾上再展开菜单。
    await waitFor(() => {
      const bx = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=checkbox]"));
      expect(bx.length > 0 && bx.every((b) => b.checked)).toBe(true);
    });
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    expect(screen.getByTestId("review-batch-bar").textContent).toContain("批量处理（选中 205 项）");
    expect(size200ReviewCalls()).toBe(2); // 200 + 5 两页

    fireEvent.click(screen.getByTestId("review-batch-move"));
    fireEvent.click(await screen.findByTestId("review-move-ok"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/case-reviews/batch-move"));
      expect(c).toBeTruthy();
      expect((c!.body as { review_ids: string[] }).review_ids.length).toBe(205);
    });
  });

  it("选择可见数据：只勾当前页 10 条，不发 size=200 的翻页请求", async () => {
    mockManyReviews(205);
    renderList();
    await waitFor(() => expect(screen.getByTestId("list-pager").textContent).toContain("共 205 条"));
    const before = size200ReviewCalls();

    fireEvent.click(screen.getByTestId("review-sel-scope"));
    await waitFor(() => expect(screen.getByTestId("review-sel-menu")).toBeTruthy());
    fireEvent.click(within(screen.getByTestId("review-sel-menu")).getByText("选择可见数据（共 10 条）"));
    await waitFor(() => {
      const bx = Array.from(document.querySelectorAll<HTMLInputElement>(".ant-table-tbody input[type=checkbox]"));
      expect(bx.length > 0 && bx.every((b) => b.checked)).toBe(true);
    });
    fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
    expect(screen.getByTestId("review-batch-bar").textContent).toContain("批量处理（选中 10 项）");
    expect(size200ReviewCalls()).toBe(before);
  });
});

