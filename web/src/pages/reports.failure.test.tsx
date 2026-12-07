// D422 §8.2「失败类型分布」墙的报告中心消费面单测（只钉这张卡；全量门禁不在本卡范围）。
//
// 手法抄 reports.filters.test.tsx：matchMedia 补丁 + useAuth.setState + 未 mock 的
// URL 直接 throw（静默返回 undefined 会把「漏 mock」演成「页面正常」）。本页比列表
// 多一路 /runs/failure-distribution 请求，所以桩里单独开一条路由并用 distQueries
// 抓原始 query——④ 钉的是「线上到底有没有这个键」，不是「state 变没变」。
//
// 每条断言都要能在实现被破坏时变红（警惕恒真）：
// · 桶序 fixture 刻意让「后端枚举序」与两种常见前端排序（count 降序、key 升序）都
//   不重合——timeout(7) 在 assertion_failed(5) 之前，任何「顺手排个序」都当场红；
// · 占比 / NO_DATA / 裁桶句全部 toBe 整句；
// · 参数轴每条都配正对照（project_id 恒在 / 键的消失伴随另一个键还在），
//   防「请求根本没发出去」把「键不见了」演成假绿。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const navSpy = vi.fn();
vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navSpy,
}));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ReportsPage from "./reports";
import type { ReportRow } from "../api/report";
import type { FailureDistributionOut } from "../api/failure";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

function row(id: string, over: Partial<ReportRow> = {}): ReportRow {
  return {
    id, subject_name: "下单链路", subject_type: "scenario", trigger: "manual",
    report_type: "场景测试报告",
    env_name: null, created_by_name: "张三", status: "passed",
    stats: { total: 2 }, pass_rate: 1, elapsed_ms: 100,
    started_at: "2026-11-16T10:00:00", ...over,
  };
}

const PAGE1 = { items: [row("r1"), row("r2")], next_cursor: null as string | null, total: 2 };

function bucket(kind: string, label: string, suggestion: string, count: number) {
  return { kind, label, suggestion, count };
}

/** 主夹具：total=12，timeout(7) + assertion_failed(5)，8 个 0 计数桶在场。
 *  ① 键集刻意**少一个 network_error**：前端不许按本地词表假设桶集，只能照 items 画；
 *  ② timeout 在 assertion_failed 前 = 词表枚举序，但 count 降序与 key 升序都会把它
 *    倒过来——排序变异在这一 fixture 上必红；
 *  ③ unknown 垫底 count=0（裁桶裁掉，②b 换成 count=3 单独钉）。
 *  label/suggestion 用可辨识的短句：渲染文案必须**逐字来自响应**，换成前端词表
 *  或自有话术就断在此处。 */
const DIST: FailureDistributionOut = {
  project_id: "p1", since: "2026-12-01T00:00", until: null,
  include_debug: false, subject_type: null, subject_id: null,
  total: 12,
  items: [
    bucket("timeout", "超时", "检查等待与网络耗时", 7),
    bucket("assertion_failed", "断言失败", "核对断言与预期", 5),
    bucket("http_status", "HTTP 状态码不符", "对期望与实际状态码", 0),
    bucket("selector_not_found", "页面元素定位失败", "重新核对定位器", 0),
    bucket("script_error", "脚本执行失败", "看报错行", 0),
    bucket("env_unavailable", "执行环境不可用", "检查执行机", 0),
    bucket("config_missing", "配置或依赖缺失", "补齐缺失项", 0),
    bucket("interrupted", "执行中断/引擎异常", "看是否被回收", 0),
    bucket("cancelled", "已取消", "如需结论请重跑", 0),
    bucket("unknown", "未分类（存量未判定或信号不足）", "到详情页补判或等待归类规则", 0),
  ],
};

const ZERO_NOTE = (n: number) =>
  `另有 ${n} 类在当前口径下计数为 0——全量桶序与 0 计数桶在「运行记录」页的失败类型筛选里逐个可查。`;

/** 每次 /runs/failure-distribution 请求的原始 query string。 */
let distQueries: string[] = [];
let reportQueries: string[] = [];
/** 分布端点的响应（各用例在 render 前替换）；每次请求都 JSON 往返，交出一棵全新对象图。 */
let distResp: FailureDistributionOut = DIST;
let distFail = false;

function installFetch(): void {
  distQueries = [];
  reportQueries = [];
  distResp = DIST;
  distFail = false;
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const resp = (json: unknown) =>
      ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(json)) as unknown }) as unknown as Response;
    const plain = (items: unknown[]) => ({ items, next_cursor: null });
    if (url.includes("/runs/failure-distribution?")) {
      distQueries.push(url.slice(url.indexOf("?") + 1));
      if (distFail) throw new Error("网络不通（测试注入）");
      return resp(distResp);
    }
    if (url.includes("/reports?")) {
      reportQueries.push(url.slice(url.indexOf("?") + 1));
      return resp(PAGE1);
    }
    if (url.includes("/filter-meta")) {
      return resp({
        view_type: "report",
        fields: [{ field: "subject_name", label: "对象名称", kind: "text",
          ops: ["CONTAINS", "EMPTY", "EQUALS", "NOT_CONTAINS", "NOT_EQUALS", "NOT_EMPTY"] }],
        supported_view_types: ["report"], view_label: "报告中心",
        operators: [], labels: {}, kinds: {}, unavailable: {},
      });
    }
    if (url.includes("/saved-views")) return resp([]);
    if (url.includes("/scenarios?")) return resp(plain([{ id: "s1", name: "履约场景A" }]));
    if (url.includes("/envs?")) {
      return resp(plain([
        { id: "env-pre", project_id: "p1", name: "预发环境", position: 1, config: null },
        { id: "env-test", project_id: "p1", name: "测试环境", position: 2, config: null },
      ]));
    }
    if (url.includes("/members")) {
      return resp(plain([
        { user_id: "u-77", name: "李四", account: "lisi" },
        { user_id: "u1", name: "张三", account: "zhangsan" },
      ]));
    }
    throw new Error("未 mock 的请求: GET " + url);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  navSpy.mockClear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  installFetch();
});

/** 渲染 + 等列表行与分布墙都落地 + 无限回路绊线（列表与墙各恰好一条）+ 开筛选浮层。
 *  墙请求的依赖只有筛选原语（days/subject/subjectType/includeDebug），落地的 setDist
 *  若把依赖改脏（D127 病灶换皮），300ms 观察窗里 distQueries 条数会涨。
 *  「墙落地」的通用信号是 rfail-wall-zero-note（成功夹具都含 0 计数桶且有正值桶）；
 *  全 0 夹具（③a）落地信号换成 rfail-wall-clean，走 settleWall(alt)。 */
async function settleWall(cleanTestid = "rfail-wall-zero-note"): Promise<void> {
  await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
  await waitFor(() => expect(screen.getByTestId(cleanTestid)).toBeTruthy());
  await new Promise((r) => setTimeout(r, 300));
  expect(distQueries).toHaveLength(1);
  expect(reportQueries).toHaveLength(1);
  fireEvent.click(await screen.findByTestId("lt-search"));
}

async function renderAndSettle(): Promise<void> {
  render(<MemoryRouter><ReportsPage /></MemoryRouter>);
  await settleWall();
}

/** 展开指定 testid 的 Select，按文案点其中一项（口径同 reports.filters.test.tsx）。 */
async function pickOption(testid: string, label: string): Promise<void> {
  const sel = screen.getByTestId(testid).querySelector(".ant-select-selector") as HTMLElement;
  fireEvent.mouseDown(sel);
  await waitFor(() => {
    const hit = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"))
      .some((n) => (n.textContent ?? "") === label);
    expect(hit).toBe(true);
  });
  const opt = Array.from(document.querySelectorAll(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"))
    .find((n) => (n.textContent ?? "") === label) as Element;
  fireEvent.click(opt);
}

/** 等「比 before 更多的分布请求」落地，返回最后一条的 query。 */
async function lastDistQuery(before: number): Promise<URLSearchParams> {
  await waitFor(() => expect(distQueries.length).toBeGreaterThan(before));
  return new URLSearchParams(distQueries[distQueries.length - 1]);
}

/** daysAgoIso 的独立实现：分钟级 naive UTC（口径同 reports.filters.test.tsx）。 */
function sinceDaysAgo(days: number, toleranceMs: number): [number, number] {
  const t = Date.now() - days * 86400_000;
  return [t - toleranceMs, t + toleranceMs];
}

function statOf(kind: string): HTMLElement {
  return screen.getByTestId(`rfail-bucket-${kind}`);
}
function fieldOf(kind: string, cls: string): string {
  const node = statOf(kind).querySelector(`.${cls}`) as HTMLElement;
  return node.textContent ?? "";
}

describe("D422 §8.2 失败类型分布墙（报告中心消费面）", () => {
  it("① 桶直排 = 响应原序：timeout(7) 在 assertion_failed(5) 前，label/数值逐字来自响应", async () => {
    await renderAndSettle();
    const wallNode = screen.getByTestId("rfail-wall");
    // 钉 DOM 顺序本身：count 降序（7>5 恰好同序不算）之外，key 升序与 label 字序
    // （断 U+65AD < 超 U+8D85）两种常见「顺手排个序」都会把这两个桶倒过来。
    expect(Array.from(wallNode.querySelectorAll("[data-testid^='rfail-bucket-']"))
      .map((n) => n.getAttribute("data-testid")))
      .toEqual(["rfail-bucket-timeout", "rfail-bucket-assertion_failed"]);
    expect(fieldOf("timeout", "tp-stat-label")).toBe("超时");
    expect(fieldOf("timeout", "tp-stat-value")).toBe("7");
    expect(fieldOf("assertion_failed", "tp-stat-label")).toBe("断言失败");
    expect(fieldOf("assertion_failed", "tp-stat-value")).toBe("5");
    // 0 计数桶不上墙（裁桶裁定），未分类桶 count=0 同理缺席
    expect(screen.queryByTestId("rfail-bucket-http_status")).toBeNull();
    expect(screen.queryByTestId("rfail-bucket-unknown")).toBeNull();
  });

  it("② 占比与裁桶交代：7/12→58%、5/12→42%（四舍五入），8 个 0 计数桶换成一句诚实口径", async () => {
    await renderAndSettle();
    expect(fieldOf("timeout", "tp-stat-hint")).toBe("占比 58%");
    // round(41.67)=42：改截断（floor→41）或改分母（sum(shown) 之外现攒一个）都红
    expect(fieldOf("assertion_failed", "tp-stat-hint")).toBe("占比 42%");
    const note = screen.getByTestId("rfail-wall-zero-note");
    expect(note.textContent).toBe(ZERO_NOTE(8));
    // 裁掉的桶里有 unknown——「另有 8 类」把 0 计数桶也算进去了（含未分类），不是只数具名桶
  });

  it("②b unknown 桶上墙：原位垫底，副行同为占比，标签旁 info 浮层给处置建议", async () => {
    distResp = {
      ...structuredClone(DIST),
      total: 15,
      items: DIST.items.map((i) => (i.kind === "unknown" ? { ...i, count: 3 } : i)),
    };
    await renderAndSettle();
    expect(Array.from(screen.getByTestId("rfail-wall").querySelectorAll("[data-testid^='rfail-bucket-']"))
      .map((n) => n.getAttribute("data-testid")))
      .toEqual(["rfail-bucket-timeout", "rfail-bucket-assertion_failed", "rfail-bucket-unknown"]);
    // 标签是响应原句逐字上墙：NULL ≠ 无失败，不许简化成「未分类」也不许画「—」
    expect(fieldOf("unknown", "tp-stat-label")).toBe("未分类（存量未判定或信号不足）");
    expect(fieldOf("unknown", "tp-stat-value")).toBe("3");
    // 副行同形（设计裁定，2026-12-08）：未分类桶也在墙上，就吃同一把尺。它自己那句
    // 78 字的建议挪进标签旁的 info 浮层——StatBlock 的 hint 是 nowrap+ellipsis，
    // 长句在那一行会被静默裁成半句，浮层才是它该待的地方（§7.2 同族）。
    expect(fieldOf("unknown", "tp-stat-hint")).toBe("占比 20%");
    expect(statOf("unknown").querySelector(".tp-stat-hint")!
      .classList.contains("tp-stat-hint--danger")).toBe(false);
    fireEvent.mouseEnter(screen.getByTestId("rfail-unknown-tip"));
    await waitFor(() => {
      const tips = Array.from(document.querySelectorAll(
        ".ant-tooltip:not(.ant-tooltip-hidden) .ant-tooltip-inner")).map((n) => n.textContent ?? "");
      expect(tips).toContain("到详情页补判或等待归类规则");
    });
    // 具名桶没有这个按钮：只有未分类桶需要解释口径
    expect(screen.queryAllByTestId("rfail-unknown-tip")).toHaveLength(1);
    // total=15（含 unknown 的 3）：7/15→47%。分母若现攒成 sum(具名桶)=12 会画 58%。
    expect(fieldOf("timeout", "tp-stat-hint")).toBe("占比 47%");
    expect(screen.getByTestId("rfail-wall-zero-note").textContent).toBe(ZERO_NOTE(7));
  });

  it("③a 全 0 响应：墙上一个桶都没有，只说一句『没有失败…的终态运行』——不画一排 0，也不编 0%", async () => {
    distResp = {
      ...structuredClone(DIST), total: 0,
      items: DIST.items.map((i) => ({ ...i, count: 0 })),
    };
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    // 全 0 的落地信号是 rfail-wall-clean（「另有 N 类」那句只在有正值桶时出现——
    // 全 0 时那句把结论推给读者，健康项目的常态该有好话可说）
    await settleWall("rfail-wall-clean");
    expect(screen.getByTestId("rfail-wall-clean").textContent)
      .toBe("当前口径下没有失败、出错或被取消的终态运行。");
    expect(screen.queryByTestId("rfail-wall-zero-note")).toBeNull();
    expect(screen.getByTestId("rfail-wall").querySelectorAll("[data-testid^='rfail-bucket-']"))
      .toHaveLength(0);
    expect(screen.getByTestId("rfail-wall").textContent).toBe("");
  });

  it("③b total=0 而桶带计数（畸形回执）：占比走 NO_DATA「-」，绝不出现 0%", async () => {
    // 后端事实 total=Σcounts，这形状现实中不该出现——钉的是守卫本身：
    // 「除以 0 → Infinity%」或「兜底成 0%」两个变异都断在这一句上。
    distResp = {
      ...structuredClone(DIST), total: 0,
      items: DIST.items.map((i) => (i.kind === "timeout" ? { ...i, count: 2 } : i)),
    };
    await renderAndSettle();
    expect(fieldOf("timeout", "tp-stat-value")).toBe("2");
    expect(fieldOf("timeout", "tp-stat-hint")).toBe("占比 -");
  });

  it("④ 口径透传：默认带 since；开含调试只发 =true；不限时间后 since 整键消失", async () => {
    await renderAndSettle();
    const q1 = new URLSearchParams(distQueries[0]);
    expect(q1.get("project_id")).toBe("p1");
    const since = q1.get("since");
    expect(since).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    const [lo, hi] = sinceDaysAgo(7, 120_000);
    const t = Date.parse((since as string) + "Z"); // naive 串按 UTC 解释（R62 口径）
    expect(t).toBeGreaterThanOrEqual(lo);
    expect(t).toBeLessThanOrEqual(hi);
    // 未设置的轴一个键都不许上线（qs() 会把 false 也编码——发了就是第二套默认）
    expect(q1.has("include_debug")).toBe(false);
    expect(q1.has("subject_id")).toBe(false);
    expect(q1.has("subject_type")).toBe(false);
    expect(q1.has("until")).toBe(false);
    // 墙是全量聚合，不分页：带上 current/size 就把它悄悄变成「只统计当前页」，
    // 与页脚「共 N 条」读成两把尺子——这正是本仓反复在清的「同屏两个分母」病灶。
    for (const k of ["current", "size", "cursor", "page"]) expect(q1.has(k)).toBe(false);

    const base = distQueries.length;
    fireEvent.click(screen.getByTestId("reports-include-debug"));
    const q2 = await lastDistQuery(base);
    expect(q2.get("include_debug")).toBe("true");
    expect(distQueries[distQueries.length - 1]).not.toContain("include_debug=false");
    expect(q2.get("since")).toBeTruthy(); // 正对照：不是把上一条请求整个换了别的口径

    const base2 = distQueries.length;
    await pickOption("reports-filter-days", "不限时间");
    const q3 = await lastDistQuery(base2);
    expect(q3.has("since")).toBe(false);
    expect(q3.get("project_id")).toBe("p1"); // 正对照：请求还在发，只是 since 整键消失
    expect(q3.get("include_debug")).toBe("true"); // 另一轴不受影响（每改筛选只重取不重置）
  });

  it("④b 主体轴：对象类型点「接口」→ subject_type=api_definition；场景点选 → subject_id=s1", async () => {
    await renderAndSettle();
    const base = distQueries.length;
    await pickOption("reports-filter-subject-type", "接口");
    const qt = await lastDistQuery(base);
    expect(qt.get("subject_type")).toBe("api_definition");
    expect(distQueries[distQueries.length - 1]).not.toContain("接口");

    const base2 = distQueries.length;
    await pickOption("reports-filter-scene", "履约场景A");
    const qs = await lastDistQuery(base2);
    expect(qs.get("subject_id")).toBe("s1");
    expect(qs.get("subject_type")).toBe("api_definition"); // 两轴同时在线（和列表 load 同口径）
    expect(qs.get("project_id")).toBe("p1");
  });

  it("⑤ 无 api:run:read：整块不渲染——不发请求、不画空墙、也不演『没取到』", async () => {
    // report:list 既不匹配 api:run:read 也不是通配（matchPerm 的 x:* / *:read 都不沾）
    useAuth.setState({ project: { ...PROJECT, my_perms: ["report:list"] } });
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    await new Promise((r) => setTimeout(r, 300));
    // 空墙会把「无权看」演成「没有失败」；failed 条会把「无权看」演成「后端坏了」。两样都不许。
    expect(screen.queryByTestId("rfail-wall")).toBeNull();
    expect(screen.queryByTestId("rfail-wall-failed")).toBeNull();
    expect(screen.queryByTestId("rfail-wall-zero-note")).toBeNull();
    expect(distQueries).toHaveLength(0);
    // 正对照：页面本体照常（不是整页没渲染造成的假「不渲染」）
    expect(reportQueries.length).toBeGreaterThan(0);
  });

  it("⑥ 分布取数失败：一句『没取到』独立显形，列表不受影响，也不挂『另有 N 类』", async () => {
    distFail = true;
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getByTestId("rfail-wall-failed")).toBeTruthy());
    expect(screen.getByTestId("rfail-wall-failed").textContent)
      .toBe("失败类型分布没取到，改筛选或刷新后可重试");
    expect(screen.queryByTestId("rfail-wall-zero-note")).toBeNull();
    expect(screen.getAllByTestId("reports-row").length).toBe(2);
  });
});
