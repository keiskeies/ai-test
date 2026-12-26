// 评审详情 1.6 流程化（D-B1）：这一页此前没有任何测试。本文件钉的是本刀真正动过的东西：
//   - 详情走 review_distribution 一枪：合计 + 关注态 + 评审人结果分布同源同帧，页面零聚合；
//   - 「开始评审」只在「未开始」且有写位时出现，点击后按回执刷新（不乐观翻转）；
//   - 关注星回执覆盖 followed/follower_count；
//   - 批量通过一键直提；批量不通过必须先有意见（无意见时提交钮禁用）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation, useParams } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import CaseReviewDetailPage from "./caseReviewDetail";
import { useAuth } from "../auth/store";
import type { ReviewCaseRow, ReviewDistribution } from "../api/review";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };
// READONLY = ["*:read","-system:*"]：读位命中、update/create 都不命中
const READONLY = { ...PROJECT, my_role: "READONLY", my_perms: ["*:read", "-system:*"] };
// 只有结论写位、没有评审管理位：能批结论，但看不到开始评审/关注/改评审人
const SUBMITTER = { ...PROJECT, my_role: "MEMBER",
  my_perms: ["review:review:read", "review:result:create"] };

function dist(over: Partial<ReviewDistribution> = {}): ReviewDistribution {
  return {
    id: "r1", num: 550001, project_id: "p1", module_id: null, name: "初评",
    description: null, pass_rule: "single", tags: [], start_at: null, end_at: null,
    started: false, status: "not_started",
    case_count: 12, pass_count: 3, resolved_count: 5, pass_rate: 25, reviewer_count: 2,
    created_by: "u1", created_by_name: "张三",
    created_at: null, updated_at: "2026-12-08T10:00:00+08:00",
    followed: false, follower_count: 0,
    reviewer_results: [
      { user_id: "u2", name: "李四", assigned: 8, pass_count: 3, fail_count: 1, pending_count: 4 },
      { user_id: "u3", name: null, assigned: 4, pass_count: 0, fail_count: 1, pending_count: 3 },
    ],
    ...over,
  };
}

const CASES: ReviewCaseRow[] = [
  { id: "rl1", review_id: "r1", case_id: "c1", case_name: "登录成功", case_exists: true,
    result: "pending", re_review: false, reviewers: [{ user_id: "u2", name: "李四" }],
    updated_at: null },
  { id: "rl2", review_id: "r1", case_id: "c2", case_name: "登录失败锁定", case_exists: true,
    result: "pass", re_review: false, reviewers: [{ user_id: "u2", name: "李四" }],
    updated_at: null },
];

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function mockBackend(over: { distribution?: ReviewDistribution; cases?: ReviewCaseRow[];
  /** D1140：GET /case-reviews? 的候选清单覆盖（缺省 = 当前 r1 + 另一条 r2）。 */
  reviewList?: Record<string, unknown>[];
  /** D1140：GET /case-reviews? 503（清单没取到 → 当前评审仍显示、提示只说当前）。 */
  reviewListFail?: boolean } = {}): void {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ url, method, body });

    if (url.includes("/projects/p1/members")) {
      return resp(200, { items: [{ user_id: "u2", account: "li", name: "李四" }] });
    }
    // D1140：评审切换下拉的清单（GET /case-reviews?project_id=…&current=1&size=200）。
    // 路径必须与 /case-reviews/r1/… 区分开：这条 URL 的问号紧跟在 /case-reviews 后面。
    if (/\/case-reviews\?/.test(url) && method === "GET") {
      if (over.reviewListFail) {
        return resp(503, { code: "review_list_unavailable", message: "评审清单暂不可用", details: {} });
      }
      const items = over.reviewList ?? [dist(), { ...dist(), id: "r2", name: "另一条评审" }];
      return resp(200, { items, total: items.length });
    }
    if (/\/case-reviews\/r1\/distribution/.test(url) && method === "GET") {
      return resp(200, over.distribution ?? dist());
    }
    // mind 端点：minder 开关未 bootstrap 时按全开渲染页签，初始视图是 list 但 effect 仍会拉；
    // 给空树让它安静落地。
    if (/\/case-reviews\/r1\/minder/.test(url) && method === "GET") {
      return resp(200, { project_id: "p1", review_id: "r1", nodes: [], unfiled_cases: [], total_cases: 0 });
    }
    if (/\/case-reviews\/r1\/cases\?/.test(url) && method === "GET") {
      const items = over.cases ?? CASES;
      return resp(200, { items, total: items.length });
    }
    if (/\/case-reviews\/r1\/start$/.test(url) && method === "POST") {
      // 回执是详情形状（没有分布字段）：状态翻成评审中，前端拿它合并不重算
      return resp(200, { ...dist(over.distribution), started: true, status: "in_review" });
    }
    if (/\/case-reviews\/r1\/follow$/.test(url) && method === "POST") {
      return resp(200, { following: true, follower_count: 2 });
    }
    if (/\/case-reviews\/r1\/unfollow$/.test(url) && method === "POST") {
      return resp(200, { following: false, follower_count: 1 });
    }
    if (/\/case-reviews\/r1\/batch-review$/.test(url) && method === "POST") {
      return resp(200, { affected: 2, skipped: [] });
    }
    return resp(404, { code: "not_found", message: "mock 未覆盖：" + url });
  });
}

function renderPage(p = PROJECT): void {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: p, ready: true,
  });
  render(
    <MemoryRouter initialEntries={["/reviews/r1"]}>
      <Routes>
        <Route path="/reviews/:id" element={<CaseReviewDetailPage />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function settle(): Promise<void> {
  await waitFor(() => expect(screen.getByTestId("review-detail-title").textContent).toContain("初评"));
}

// D880：主表改 tableLayout=fixed + scroll.x 后 rc-table 会在 tbody 里多画一行隐藏的
// measure-row 复刻选择列（同样带 checkbox，排在数据行之前）。只取真正的数据行，
// 同 functionalCases.test.tsx:678 / api.test.tsx 的既有口径。
const rowBoxes = (): HTMLInputElement[] => Array.from(
  document.querySelectorAll(".ant-table-tbody tr.ant-table-row input[type=checkbox]")) as HTMLInputElement[];

/** 勾选第一条用例行（rowSelection 的复选框在表头之后的第一个数据行复选框）。 */
async function selectFirstRow(): Promise<void> {
  await waitFor(() => {
    expect(rowBoxes().length).toBeGreaterThan(0);
  });
  fireEvent.click(rowBoxes()[0]);
}

/** 批量入口 2026-12-11 从表上方横条改成行首竖排 ⋮ 菜单：勾选后先展开菜单，批量项才在 DOM 里。 */
async function openBatchMenu(): Promise<void> {
  fireEvent.click(document.querySelector<HTMLElement>('[data-testid="batch-menu-trigger"]')!);
  await screen.findByTestId("review-detail-batch-bar");
}

beforeEach(() => {
  // D1140：antd Select 的候选浮层挂在 body 上，展开过的会带着旧选项混进下一用例。
  document.querySelectorAll(".ant-select-dropdown").forEach((n) => n.remove());
  mockBackend();
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("1.6 评审人结果分布", () => {
  it("分布卡：人数标题 + 每人一行通过/不通过/待评审，数字原样来自 distribution 端点", async () => {
    renderPage();
    await settle();
    const card = screen.getByText("评审人结果分布（2 人）");
    expect(card).toBeTruthy();
    // 数字断言限定在分布表内——页面上方合计卡也渲染同名数字，全局 getByText 会撞车
    const table = (card.closest(".tp-card") ?? document).querySelector(".ant-table") as HTMLElement;
    // 李四行：8 / 3 / 1 / 4；u3 没有名字 → 回落 user_id
    expect(table.textContent).toContain("李四");
    expect(table.textContent).toContain("u3");
    expect(table.textContent).toContain("8");
    expect(table.querySelectorAll(".ant-tag").length).toBeGreaterThanOrEqual(2 * 3); // 每人 通过/不通过/待评审 三枚 Tag
  });

  it("无分派评审人：画「当前没有分派评审人」空态，不是 0 也不是空白", async () => {
    mockBackend({ distribution: dist({ reviewer_results: [] }) });
    renderPage();
    await settle();
    expect(screen.getByText("评审人结果分布（0 人）")).toBeTruthy();
    expect(document.body.textContent).toContain("当前没有分派评审人");
  });

  it("合计与分布同源一枪：初始加载只打 distribution + cases 两个端点，页面不再拉别的数据源", async () => {
    renderPage();
    await settle();
    const initGet = calls.filter((c) => c.method === "GET"
      && (c.url.includes("/distribution") || c.url.includes("/cases?")));
    expect(initGet.length).toBe(2);
    // 合计文字用的就是 distribution 回执里的同一组数
    expect(document.body.textContent).toContain("通过 3 / 共 12 条");
    expect(document.body.textContent).toContain("已出结论 5 条");
  });
});

describe("1.6 开始评审", () => {
  it("未开始 + 有管理位 → 按钮出现；点击走 POST /start，回执把状态徽章翻成评审中后按钮消失", async () => {
    renderPage();
    await settle();
    const btn = screen.getByTestId("review-detail-start");
    fireEvent.click(btn);
    await waitFor(() => expect(
      calls.some((c) => c.method === "POST" && /\/case-reviews\/r1\/start$/.test(c.url)),
    ).toBe(true));
    await waitFor(() => expect(screen.queryByTestId("review-detail-start")).toBeNull());
    expect(document.body.textContent).toContain("评审中");
  });

  it("已在评审中 → 不出现开始按钮（不摆假门）", async () => {
    mockBackend({ distribution: dist({ started: true, status: "in_review" }) });
    renderPage();
    await settle();
    expect(screen.queryByTestId("review-detail-start")).toBeNull();
  });

  it("只批结论的角色看不到开始评审与关注", async () => {
    renderPage(SUBMITTER);
    await settle();
    expect(screen.queryByTestId("review-detail-start")).toBeNull();
    expect(screen.queryByTestId("review-detail-follow")).toBeNull();
  });
});

describe("1.6 关注", () => {
  it("关注回执覆盖 followed 与 follower_count（不信本地翻转）", async () => {
    renderPage();
    await settle();
    expect(screen.getByTestId("review-detail-follower-count").textContent).toContain("0 人关注");
    fireEvent.click(screen.getByTestId("review-detail-follow"));
    await waitFor(() => expect(
      calls.some((c) => c.method === "POST" && /\/case-reviews\/r1\/follow$/.test(c.url)),
    ).toBe(true));
    await waitFor(() => expect(
      screen.getByTestId("review-detail-follower-count").textContent).toContain("2 人关注"));
  });
});

describe("1.6 批量通过 / 批量不通过", () => {
  it("批量通过：勾选 → 行首竖排 ⋮ 菜单出现批量段 → 一键直提 batch-review(pass)，无意见弹窗", async () => {
    renderPage();
    await settle();
    await selectFirstRow();
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("review-batch-pass"));
    await waitFor(() => {
      const hit = calls.find((c) => c.method === "POST" && /\/batch-review$/.test(c.url));
      expect(hit).toBeTruthy();
      expect((hit!.body as Record<string, unknown>).action).toBe("pass");
      expect((hit!.body as Record<string, unknown>).case_ids).toEqual(["c1"]);
    });
  });

  it("批量不通过：先弹意见框；空意见提交钮禁用，填了才提交 fail + comment", async () => {
    renderPage();
    await settle();
    await selectFirstRow();
    await openBatchMenu();
    fireEvent.click(screen.getByTestId("review-batch-fail"));
    const ok = await screen.findByTestId("review-batch-fail-ok");
    expect((ok as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByTestId("review-batch-fail-comment"), { target: { value: "步骤缺预期" } });
    await waitFor(() => expect((screen.getByTestId("review-batch-fail-ok") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("review-batch-fail-ok"));
    await waitFor(() => {
      const hit = calls.find((c) => c.method === "POST" && /\/batch-review$/.test(c.url));
      expect(hit).toBeTruthy();
      expect((hit!.body as Record<string, unknown>).action).toBe("fail");
      expect((hit!.body as Record<string, unknown>).comment).toBe("步骤缺预期");
    });
  });

  it("只读用户：勾选后没有批量条（结论写位缺位，入口不摆假门）", async () => {
    renderPage(READONLY);
    await settle();
    await selectFirstRow();
    await waitFor(() => expect(screen.queryByTestId("review-detail-batch-bar")).toBeNull());
  });
});

// ── D880：评审详情主表列（对齐 MS 线上 #/track/review/view/<id>）─────────────────
const COLS: ReviewCaseRow[] = [
  { id: "rl1", review_id: "r1", case_id: "c1", case_name: "登录成功", case_exists: true,
    result: "pending", re_review: false, reviewers: [{ user_id: "u2", name: "李四" }],
    updated_at: "2026-12-04T00:47:35+00:00",
    num: 100012, priority: "P1", tags: ["kbook", "前端", "缺陷"],
    owner_id: "u2", owner_name: "李四", module_id: "m1", module_path: "父/子",
    project_name: "履约", created_at: "2026-12-02T12:10:47+00:00" },
];

/** 主表（评审用例表，不是上方评审人分布表）：唯一带「用例名称」表头的 table。 */
function mainTable(): HTMLTableElement {
  const t = Array.from(document.querySelectorAll<HTMLTableElement>(".ant-table table"))
    .find((x) => Array.from(x.querySelectorAll(".ant-table-thead th"))
      .some((th) => (th.textContent ?? "").trim() === "用例名称"));
  if (!t) throw new Error("找不到评审用例主表");
  return t;
}

/** 表头文案（跳过 rc-table 在 fixed 布局下复刻的 aria-hidden 量尺行）。 */
function headerLabels(): string[] {
  return Array.from(mainTable().querySelectorAll(".ant-table-thead th"))
    .filter((th) => !th.closest("tr")?.getAttribute("aria-hidden"))
    .map((th) => (th.textContent ?? "").trim());
}

describe("D880 评审详情主表列", () => {
  it("首屏 ≤8 列（含勾选与操作）：默认只显 ID/用例名称/用例等级/评审人/评审结果/更新时间/操作", async () => {
    localStorage.clear();
    mockBackend({ cases: COLS });
    renderPage();
    await settle();
    const labels = headerLabels();
    expect(labels).toEqual(["", "ID", "用例名称", "用例等级", "评审人", "评审结果", "更新时间", "操作"]);
    expect(mainTable().querySelectorAll(".ant-table-thead th").length).toBeLessThanOrEqual(8);
  });

  it("新字段：等级色字、模块全路径拼法、标签/责任人/创建时间只在勾列后可见", async () => {
    localStorage.clear();
    mockBackend({ cases: COLS });
    renderPage();
    await settle();
    expect(screen.getByText("100012")).toBeTruthy();
    expect(screen.getByText("P1").className).toContain("tp-prio--p1");
    // 默认收起的五列还没挂上来
    expect(screen.queryByText("/履约/父/子")).toBeNull();
    expect(screen.queryByText("李四、") ).toBeNull();
    fireEvent.click(screen.getByTestId("lt-cols"));
    for (const k of ["tags", "module", "project", "owner", "created"]) {
      fireEvent.click(screen.getByTestId("lt-colrow-" + k).querySelector("input")!);
    }
    await waitFor(() => expect(screen.getByText("/履约/父/子")).toBeTruthy());
    expect(document.body.textContent).toContain("kbook");
    expect(document.body.textContent).toContain("履约");
    expect(document.body.textContent).toContain("2026-12-04 08:47:35");
    expect(document.body.textContent).toContain("2026-12-02 20:10:47");
  });

  it("老字段缺省（回执没有 num/priority/tags 等）一律画「—」不画 undefined", async () => {
    localStorage.clear();
    renderPage();
    await settle();
    expect(document.body.textContent).not.toContain("undefined");
    fireEvent.click(screen.getByTestId("lt-cols"));
    for (const k of ["tags", "module", "project", "owner", "created"]) {
      fireEvent.click(screen.getByTestId("lt-colrow-" + k).querySelector("input")!);
    }
    await waitFor(() => expect(headerLabels()).toContain("创建时间"));
    expect(document.body.textContent).not.toContain("undefined");
  });
});

// ── D1140 评审详情顶栏评审切换下拉（对齐 MS SelectMenu）───────────────────────
/** 切到 r2 之后把详情页卸掉：只验「选中项 → 路由」这一跳，不替 r2 补全套桩。 */
function SwitchGate() {
  const { id } = useParams();
  const loc = useLocation();
  return (
    <>
      <span data-testid="location-probe">{loc.pathname}{loc.search}</span>
      {id === "r1" ? <CaseReviewDetailPage /> : null}
    </>
  );
}
function renderSwitch(): void {
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  render(
    <MemoryRouter initialEntries={["/reviews/r1"]}>
      <Routes><Route path="/reviews/:id" element={<SwitchGate />} /></Routes>
    </MemoryRouter>,
  );
}
function openSwitchSelect(): void {
  const trigger = screen.getByTestId("review-detail-switch").querySelector(".ant-select-selector") as HTMLElement;
  fireEvent.mouseDown(trigger);
}
const visibleOptions = (): string[] => Array.from(
  document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"),
).map((n) => n.textContent ?? "");
async function clickOption(text: string): Promise<void> {
  const opt = await screen.findByText(text, {
    selector: ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
  });
  fireEvent.click(opt);
}

describe("D1140 评审详情顶栏评审切换下拉", () => {
  it("清单只拉一次 size=200；当前值画评审名；选另一条 → /reviews/r2 且不重拉 r1", async () => {
    mockBackend();
    renderSwitch();
    await waitFor(() => expect(screen.getByTestId("review-detail-title").textContent).toContain("初评"));
    const listUrl = calls.filter((c) => c.method === "GET" && /\/case-reviews\?/.test(c.url))[0].url;
    const q = new URLSearchParams(listUrl.slice(listUrl.indexOf("?") + 1));
    expect(q.get("project_id")).toBe("p1");
    expect(q.get("current")).toBe("1");
    expect(q.get("size")).toBe("200");
    expect(screen.getByTestId("review-detail-switch-label").textContent).toBe("[评审]");
    await waitFor(() => expect(screen.getByTestId("review-detail-switch").textContent).toContain("初评"));
    openSwitchSelect();
    await waitFor(() => expect(visibleOptions()).toEqual(["初评", "另一条评审"]));
    await clickOption("另一条评审");
    await waitFor(() => expect(screen.getByTestId("location-probe").textContent).toBe("/reviews/r2"));
    expect(calls.filter((c) => c.method === "GET" && /\/case-reviews\?/.test(c.url)).length).toBe(1);
    expect(calls.some((c) => c.url.includes("/case-reviews/r2/"))).toBe(false);
  });

  it("清单 503：当前评审名照旧显示，不造假选项；下拉尾部自报没取到，不额外 toast 重试", async () => {
    mockBackend({ reviewListFail: true });
    renderSwitch();
    await waitFor(() => expect(screen.getByTestId("review-detail-title").textContent).toContain("初评"));
    await waitFor(() => expect(screen.getByTestId("review-detail-switch").textContent).toContain("初评"));
    openSwitchSelect();
    await waitFor(() => expect(screen.getByTestId("review-detail-switch-hint").textContent)
      .toBe("评审清单没取到，只能看到当前评审"));
    expect(visibleOptions()).toEqual(["初评"]);
    expect(calls.filter((c) => c.method === "GET" && /\/case-reviews\?/.test(c.url)).length).toBe(1);
  });

  it("清单为空：当前评审仍合入（有名字可选），提示「没有别的评审」", async () => {
    mockBackend({ reviewList: [] });
    renderSwitch();
    await waitFor(() => expect(screen.getByTestId("review-detail-switch").textContent).toContain("初评"));
    openSwitchSelect();
    await waitFor(() => expect(screen.getByTestId("review-detail-switch-hint").textContent)
      .toBe("没有别的评审"));
    expect(visibleOptions()).toEqual(["初评"]);
  });

  it("当前评审不在清单里：合入当前一条（label = review.name，不拿 id 顶上），其余照列", async () => {
    mockBackend({ reviewList: [{ ...dist(), id: "r9", name: "远处评审" }] });
    renderSwitch();
    await waitFor(() => expect(screen.getByTestId("review-detail-switch").textContent).toContain("初评"));
    expect(screen.getByTestId("review-detail-switch").textContent).not.toContain("r1");
    openSwitchSelect();
    await waitFor(() => expect(visibleOptions()).toEqual(["初评", "远处评审"]));
  });

  it("showSearch：输入关键字只筛候选，不丢当前值、不发请求", async () => {
    mockBackend();
    renderSwitch();
    await waitFor(() => expect(screen.getByTestId("review-detail-switch").textContent).toContain("初评"));
    openSwitchSelect();
    const input = screen.getByTestId("review-detail-switch").querySelector(".ant-select-selection-search-input") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "另一条" } });
    await waitFor(() => expect(visibleOptions()).toEqual(["另一条评审"]));
    expect(screen.getByTestId("review-detail-switch").textContent).toContain("初评");
    expect(calls.filter((c) => c.method === "GET" && /\/case-reviews\?/.test(c.url)).length).toBe(1);
  });
});
