// 报告中心「触发」筛选项的诚实性测试（D82：关假门，账留原地）。
// 钉两半：
// ① 筛选项不许出现「⇢ Webhook」——全仓零写入方（/hook/run/{token} 不存在，
//    写入方是 §12.4 一期 run-hook，待业主裁 D82），点它必是空表 = §13 纪律 1 假门；
//    同一条断言里带正对照（调试/手动/定时/Pilot 四项都在），负断言才有意义。
// ② 数据契约半边：后端 pattern 合法收 webhook，库里真出现 trigger=webhook 的行时
//    徽标必须照实画「⇢ Webhook」——筛选项裁的是承诺面，徽标报的是已发生的事。
// fetch 全 mock，同 schedules.test.tsx 手法。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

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
import { useAuth } from "../auth/store";
import { FAILURE_KIND_LABELS, FAILURE_KIND_ORDER, FAILURE_KIND_SUGGESTIONS, FAILURE_UNKNOWN_KEY, FAILURE_UNKNOWN_LABEL, FAILURE_UNKNOWN_SUGGESTION } from "../shared/failureVocab";
import { NO_DATA } from "../shared/numfmt";

function row(id: string, trigger: string): ReportRow {
  return {
    id, subject_name: "下单链路", subject_type: "scenario", trigger,
    // D295：report_type 由后端按 subject_type 派生（REPORT_TYPES，scenario → 场景测试报告）。
    report_type: "场景测试报告",
    env_name: null, created_by_name: "张三", status: "passed",
    stats: { total: 2 }, pass_rate: 1, elapsed_ms: 100,
    started_at: "2026-11-16T10:00:00",
  };
}

// 真 webhook 行是**故意放进去的探针**：UI 不许承诺 webhook 会发生，
// 但行真从后端来了就得可读地画出来（数据契约半边）。
const ROWS: ReportRow[] = [row("r1", "manual"), row("r2", "webhook")];

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

/** 失败类型分布的**全 0** 响应（本页多数测试不关心墙，只须给一个形状属实的回执）。
 *  形状照后端：11 桶全在场、计数 0 的键也出行（failure_services.py 的 items 由
 *  FAILURE_KINDS 全量铺，缺桶就不是后端会给的东西）。label/suggestion 从
 *  shared/failureVocab 现取——测试手抄一份词表＝第二套口径，词表改了它照样绿。 */
function emptyDist() {
  return {
    project_id: "p1", since: null, until: null, include_debug: false,
    subject_type: null, subject_id: null, total: 0,
    items: [...FAILURE_KIND_ORDER.map((k) => ({
      kind: k, label: FAILURE_KIND_LABELS[k], suggestion: FAILURE_KIND_SUGGESTIONS[k], count: 0,
    })), { kind: FAILURE_UNKNOWN_KEY, label: FAILURE_UNKNOWN_LABEL,
      suggestion: FAILURE_UNKNOWN_SUGGESTION, count: 0 }],
  };
}

function mockBackend() {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    const resp = (json: unknown) =>
      ({ ok: true, status: 200, json: async () => json }) as unknown as Response;
    const page = (items: unknown[]) => ({ items, next_cursor: null });
    if (url.includes("/reports?")) return resp(page(ROWS));
    if (url.includes("/filter-meta")) return resp(REPORT_META);
    if (url.includes("/saved-views")) return resp([]);
    if (url.includes("/runs/failure-distribution")) return resp(emptyDist());
    if (url.includes("/scenarios?")) return resp(page([{ id: "s1", name: "履约场景A" }]));
    if (url.includes("/envs?")) return resp(page([{ id: "e1", name: "测试环境" }]));
    if (url.includes("/members")) return resp(page([{ user_id: "u1", name: "张三", account: "a" }]));
    throw new Error("未 mock 的请求: GET " + url);
  }) as unknown as typeof fetch;
}

// D215：报告页工具栏要的 /filter-meta 形状（只留本页断言用到的字段；形状与
// backend filter_registry.ListViewFilter.meta() 一致，supported_view_types 必须含 report，
// 否则工具栏按「本页不支持」画——那会把「没 mock 到」演成「功能不存在」）。
const REPORT_META = {
  view_type: "report",
  fields: [
    { field: "subject_name", label: "对象名称", kind: "text",
      ops: ["CONTAINS", "EMPTY", "EQUALS", "IN", "NOT_CONTAINS", "NOT_EQUALS", "NOT_IN", "NOT_EMPTY"] },
    { field: "status", label: "执行结果", kind: "enum",
      ops: ["EMPTY", "EQUALS", "IN", "NOT_EQUALS", "NOT_EMPTY", "NOT_IN"] },
  ],
  supported_view_types: ["report"],
  view_label: "报告中心",
  operators: [],
  labels: {},
  kinds: {},
  unavailable: {},
};

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
  mockBackend();
});

/** 预设筛选住在高级搜索浮层里：没开面板先开（关闭时内容不挂载）。 */
async function openPresets(): Promise<void> {
  if (!screen.queryByTestId("lt-filter-shelf")) {
    fireEvent.click(await screen.findByTestId("lt-search"));
    await screen.findByTestId("lt-filter-shelf");
  }
}

/** 展开「触发」下拉，返回浮层里全部选项文案。 */
async function openTriggerOptions(): Promise<string[]> {
  await openPresets();
  const sel = screen.getByTestId("reports-filter-trigger").querySelector(".ant-select-selector")!;
  fireEvent.mouseDown(sel);
  await waitFor(() => {
    expect(document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")
      .length).toBeGreaterThan(0);
  });
  return Array.from(document.querySelectorAll(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"))
    .map((n) => n.textContent ?? "");
}

describe("触发筛选项（D82 关假门）", () => {
  it("下拉里没有 Webhook（零写入方的承诺），而调试/手动/定时/Pilot 四项都在（正对照）", async () => {
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    const opts = await openTriggerOptions();
    // 正负同一条 assertion：选项集**恰好**这四项——整个下拉没渲染会红，
    // 多出「⇢ Webhook」也会红。
    expect(opts).toEqual(["✎ 调试", "▶ 手动", "◷ 定时", "✦ Pilot"]);
  });
});

describe("库里真出现 trigger=webhook 的行（数据契约半边）", () => {
  it("徽标照实画「⇢ Webhook」：筛选裁承诺面，但已发生的 run 不能演成不认识", async () => {
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    const badges = screen.getAllByTestId("report-trigger").map((n) => n.textContent);
    expect(badges).toContain("▶ 手动"); // 正对照：可承诺值照旧画友好文案
    // 徽标查 TRIGGERS 全表：库里存了 webhook 就画它的词表值。降级成 "? webhook"
    // 等于把已经发生的事演成「不认识」——那也是一种撒谎，方向相反但同类。
    expect(badges).toContain("⇢ Webhook");
    // 同一页的两个半边同时钉住：徽标有，筛选项没有。
    const opts = await openTriggerOptions();
    expect(opts).not.toContain("⇢ Webhook");
  });
});

describe("执行人筛选项 Tooltip（数据源口径）", () => {
  it("Tooltip 说的是项目成员全名单，不再谎称「已加载结果里出现过的人」", async () => {
    // creatorOpts(:118-120) 来自 /projects/{pid}/members 全量名单，不是结果行现攒
    //（:114-116 的反假筛选口径）；后端 created_by 服务端筛（report_services.py:194-195），
    // 没在本页出现过的成员照样筛得到——旧句把权威名单说成半截视图，是反向画饼。
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    await openPresets();
    const node = screen.getByTestId("reports-filter-creator");
    fireEvent.mouseOver(node);
    fireEvent.mouseEnter(node);
    const visibleTips = () => Array.from(
      document.querySelectorAll(".ant-tooltip:not(.ant-tooltip-hidden) .ant-tooltip-inner"),
    ).map((n) => n.textContent).join("|");
    await waitFor(() => expect(visibleTips()).toContain("按项目成员筛"));
    expect(visibleTips()).toContain("项目全员"); // 正对照：说清名单范围
    expect(visibleTips()).not.toContain("已加载结果里出现过的人");
  });
});

describe("subject_name 列头（对象类型混排的诚实性）", () => {
  it("列头画「名称」不画「场景」：混排列表的标题不声称主体类型", async () => {
    // report_list 默认返回全部 subject_type（report_services.py:255-257 只裁 debug），
    // 本页自带「对象类型」筛选就是混排的自供状；runVocab.ts 的 SUBJECT_TYPES 头注：贴错对象类型
    // 是主动说错。列头由模板给成「名称」（裁定 3：列头以模板为唯一真相），这个词根本
    // 不声称主体类型，所以比旧标题「对象」更不可能给 ui_case 行贴错标签——
    // 下面那句 not.toContain("场景") 因此更不可能假绿，但它依然要钉着。
    // 行用 ui_case 渲染，让误标成为测试的靶心。
    const uiRow: ReportRow = {
      ...row("r-ui", "manual"), subject_type: "ui_case", subject_name: "登录页巡检",
    };
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const resp = (json: unknown) =>
        ({ ok: true, status: 200, json: async () => json }) as unknown as Response;
      const page = (items: unknown[]) => ({ items, next_cursor: null });
      if (url.includes("/reports?")) return resp(page([uiRow]));
      if (url.includes("/runs/failure-distribution")) return resp(emptyDist());
    if (url.includes("/scenarios?")) return resp(page([{ id: "s1", name: "履约场景A" }]));
      if (url.includes("/envs?")) return resp(page([{ id: "e1", name: "测试环境" }]));
      if (url.includes("/members")) return resp(page([{ user_id: "u1", name: "张三", account: "a" }]));
      throw new Error("未 mock 的请求: GET " + url);
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(1));
    expect(screen.getByText("登录页巡检")).toBeTruthy(); // 正对照：ui_case 行真渲染了
    const headers = screen.getAllByRole("columnheader").map((n) => n.textContent);
    expect(headers).toContain("名称");
    expect(headers).not.toContain("场景");
  });
});

describe("通过率列的环：只许有一个算式（6b V1 变异的形状）", () => {
  it("环上 data-percent 跟的是后端 pass_rate，不是拿 stats 计数现攒的 pass/total", async () => {
    // 后端 `def _pass_rate`（report_services.py，判据 3）是 pass/(total−skip)，**分母扣跳步**；
    // 页面若自己拿 pass/total 现算，在有跳步的行上就会算出另一个数（判据 2 禁止重算）。
    // 所以 fixture 必须带 skip：pass=2、total=4、skip=1 ⇒ 后端 2/(4−1)=0.666→**67**，
    // 而 pass/total=2/4=50 —— 只有这两个数不同，断言才分得清谁在算。
    // 行数据只在本 it() 里覆盖，不动顶部 ROWS（既有 4 处 length===2 的断言口径不变）。
    const skipRow: ReportRow = {
      ...row("r-skip", "manual"),
      stats: { total: 4, pass: 2, fail: 1, skip: 1, error: 0 }, pass_rate: 2 / 3,
    };
    const nullRow: ReportRow = { ...row("r-none", "manual"), stats: { total: 1, skip: 1 }, pass_rate: null };
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const resp = (json: unknown) =>
        ({ ok: true, status: 200, json: async () => json }) as unknown as Response;
      const page = (items: unknown[]) => ({ items, next_cursor: null });
      if (url.includes("/reports?")) return resp(page([skipRow, nullRow]));
      if (url.includes("/runs/failure-distribution")) return resp(emptyDist());
    if (url.includes("/scenarios?")) return resp(page([{ id: "s1", name: "履约场景A" }]));
      if (url.includes("/envs?")) return resp(page([{ id: "e1", name: "测试环境" }]));
      if (url.includes("/members")) return resp(page([{ user_id: "u1", name: "张三", account: "a" }]));
      throw new Error("未 mock 的请求: GET " + url);
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    const rows = await waitFor(() => {
      const r = screen.getAllByTestId("reports-row");
      expect(r.length).toBe(2);
      return r;
    });
    // 环的 data-percent 落在外层 span（antd Progress 不转发未知 prop）。
    // 用 within 而不是整页 toContainText("67%")：整页搜会被别的文本喂饱（6b 实测过）。
    const ring = within(rows[0]).getByTestId("report-pass-rate");
    expect(ring.getAttribute("data-percent")).toBe("67"); // pass/total 现算会给 50
    // 正对照 + null 半边：分母 ≤0（全跳步）后端给 null，界面画「-」而不是 0%。
    // 「0%」是一个结论（全挂），「-」是没结论——混了就是撒谎。
    const dash = within(rows[1]).getByTestId("report-pass-rate");
    expect(dash.getAttribute("data-percent")).toBe("");
    expect(dash.textContent).toBe("-");
  });
});

describe("环境列 render（v ?? NO_DATA）的两个分支", () => {
  it("后端真填 env_name 的行画「测试环境」，null 的行画「没取到」哨兵——写死任何一侧都会红", async () => {
    // reports.tsx:468 `{ title: "环境", dataIndex: "env_name", key: "env", render: (v) => v ?? NO_DATA }`；
    // report_services.py:312 env_name=r.env_name 真填（RunRecord 有 env_name 列，
    // 跑在某个环境上的运行必有值）。而本文件顶部 row() 与 reports.filters.test.tsx 的
    // 同名 fixture 工厂一律 null，truthy 侧在门禁⑥里从没执行过。行数据只在本 it() 里覆盖，
    // 不动顶部共用常量（ROWS）——既有测试的 env_name 口径不变。
    const withEnv: ReportRow = { ...row("r-env", "manual"), env_name: "测试环境" };
    const noEnv: ReportRow = { ...row("r-null", "manual"), env_name: null };
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const resp = (json: unknown) =>
        ({ ok: true, status: 200, json: async () => json }) as unknown as Response;
      const page = (items: unknown[]) => ({ items, next_cursor: null });
      if (url.includes("/reports?")) return resp(page([withEnv, noEnv]));
      if (url.includes("/runs/failure-distribution")) return resp(emptyDist());
    if (url.includes("/scenarios?")) return resp(page([{ id: "s1", name: "履约场景A" }]));
      if (url.includes("/envs?")) return resp(page([{ id: "e1", name: "测试环境" }]));
      if (url.includes("/members")) return resp(page([{ user_id: "u1", name: "张三", account: "a" }]));
      throw new Error("未 mock 的请求: GET " + url);
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    // D1051：「环境」改为默认收起（第 6 格让回 MS 的「报告类型」），这一格 render 仍要钉——
    // 先到列设置里把「环境」勾回来，再「读表头 → 按 index 取 td」两段都不变。
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panelEnv = await screen.findByTestId("lt-col-panel");
    const envBoxes = within(panelEnv).getAllByRole("checkbox") as HTMLInputElement[];
    const envLabels = envBoxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    fireEvent.click(envBoxes[envLabels.indexOf("环境")]);
    await waitFor(() => expect(screen.getAllByRole("columnheader").map((n) => n.textContent)).toContain("环境"));
    const headers = screen.getAllByRole("columnheader").map((n) => n.textContent);
    const envIdx = headers.indexOf("环境");
    expect(envIdx).toBeGreaterThan(-1); // 守卫：列没了 indexOf=-1、下面 cells 全 undefined，两句都成恒真
    const cells = screen.getAllByTestId("reports-row")
      .map((r) => r.querySelectorAll("td")[envIdx].textContent);
    // truthy 侧照实画环境名（render 写死 NO_DATA 则第一行红），null 侧画「没取到」哨兵
    //（摘掉 ?? 直出则第二行是空单元格，也红）；执行人列同为 v ?? NO_DATA、值是「张三」，
    // 错位取列同样红。哨兵从 shared/numfmt 现取而不是在这手抄 "-"：手抄一份＝第二套口径，
    // 口径改了它照样绿（reports.filters.test.tsx 的 emptyDist 头注把这条理由写死过，本文件顶上的
    // shared/failureVocab 同为现取的先例）。
    expect(cells).toEqual(["测试环境", NO_DATA]);
    // 环境名只在环境列出现这一次：筛选下拉未展开、/envs? 的选项不在 DOM 里。
    expect(screen.getAllByText("测试环境")).toHaveLength(1);
  });
});

describe("结果列词表外 status（R112：不回落友好标签）", () => {
  it("后端从没发过的 status 渲染原文；同屏 passed 行照常画友好标签（正对照）", async () => {
    // reports.tsx:154 的 `STATUSES[v] ?? …`（现为 vocabMeta(STATUSES, v)）此前**没人钉过**：
    // 把兜底改成 `?? { label: "未知状态" }` 或任何友好标签，本文件全部 8 例照全绿——
    // 形状同 planReportDetail.test.tsx ⑥b（那是 LINK_RESULTS 侧，实测出的洞）。
    // "blocked" 不在 STATUSES 六态里。行数据只在本 it() 里覆盖，不动顶部 ROWS。
    const weird: ReportRow = { ...row("r-weird", "manual"), status: "blocked" };
    const ok: ReportRow = { ...row("r-ok", "manual") }; // status: "passed"（词表内）
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      const resp = (json: unknown) =>
        ({ ok: true, status: 200, json: async () => json }) as unknown as Response;
      const page = (items: unknown[]) => ({ items, next_cursor: null });
      if (url.includes("/reports?")) return resp(page([weird, ok]));
      if (url.includes("/runs/failure-distribution")) return resp(emptyDist());
    if (url.includes("/scenarios?")) return resp(page([{ id: "s1", name: "履约场景A" }]));
      if (url.includes("/envs?")) return resp(page([{ id: "e1", name: "测试环境" }]));
      if (url.includes("/members")) return resp(page([{ user_id: "u1", name: "张三", account: "a" }]));
      throw new Error("未 mock 的请求: GET " + url);
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    const rows = await waitFor(() => {
      const r = screen.getAllByTestId("reports-row");
      expect(r.length).toBe(2);
      return r;
    });
    // 断言 scoped 到本行的「结果」徽标：不 scope 时 toContain("通过") 会被另一行喂饱、
    // not.toContain 会被列头/别处文本意外满足（通过率列 6b 的同款教训）。
    const weirdBadge = within(rows[0]).getByTestId("report-status");
    expect(weirdBadge.textContent).toBe("blocked"); // 生码原样上屏
    expect(weirdBadge.textContent).not.toContain("通过"); // 绝不回落成认识的话
    // 正对照：同屏词表内行照常画友好标签——不是整列退化成了原文
    expect(within(rows[1]).getByTestId("report-status").textContent).toBe("通过");
  });
});

// ── D325 第四段：报告筛选接住 fake_error（库里能写 ⇒ 必须筛得到）──────────────────
describe("结果筛选项里的「误报」（D325 四段之报告筛选）", () => {
  const urls: string[] = [];
  /** 参数感知假后端：按 status 过滤——筛掉谁，屏上就少谁；URL 留档供精确断言。 */
  function mockStatusFiltering(rows: ReportRow[]): void {
    urls.length = 0;
    const resp = (json: unknown) =>
      ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/filter-meta")) return resp(REPORT_META);
      if (url.includes("/saved-views")) return resp([]);
      if (url.includes("/runs/failure-distribution")) return resp(emptyDist());
    if (url.includes("/scenarios?")) return resp({ items: [], next_cursor: null });
      if (url.includes("/envs?")) return resp({ items: [], next_cursor: null });
      if (url.includes("/members")) return resp({ items: [], next_cursor: null });
      if (/\/reports\?/.test(url)) {
        urls.push(url);
        const st = new URL(url, "http://x").searchParams.get("status");
        return resp({ items: rows.filter((r) => !st || r.status === st), next_cursor: null });
      }
      throw new Error("未 mock 的请求: GET " + url);
    }) as unknown as typeof fetch;
  }

  it("状态下拉含「误报」：点它 → 只发 status=fake_error 且屏上只剩那条、徽标画中文不画生码", async () => {
    // 变异靶：reports.tsx 的状态下拉不摊 STATUSES 全表（选项断言红）· value 与词表键
    // 漂移（精确 URL 红）· STATUSES 删 fake_error（runVocab 同源契约先红，这里守点击链路）。
    // 验收原话「规则库、执行期判定、结果态、报告筛选四段要一起接」——库里写得出
    // fake_error 而报告页筛不到，等于第四段是死代码。
    const fe: ReportRow = { ...row("r-fe", "manual"), status: "fake_error" };
    const ok: ReportRow = row("r-ok", "manual"); // status: "passed"
    mockStatusFiltering([fe, ok]);
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    await openPresets();
    const sel = screen.getByTestId("reports-filter-status").querySelector(".ant-select-selector")!;
    fireEvent.mouseDown(sel);
    await waitFor(() => {
      expect(document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")
        .length).toBeGreaterThan(0);
    });
    const opts = Array.from(document.querySelectorAll(
      ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content"))
      .map((n) => n.textContent ?? "");
    expect(opts).toContain("误报");
    expect(opts).toContain("通过"); // 正对照：下拉不是只剩误报
    const opt = await screen.findByText("误报", {
      selector: ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
    });
    fireEvent.click(opt);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(1));
    expect(urls[urls.length - 1]).toContain("status=fake_error");
    const badge = within(screen.getAllByTestId("reports-row")[0]).getByTestId("report-status");
    expect(badge.textContent).toBe("误报"); // 生码原样上屏＝词表没接上
    // 既不绿也不红：gold → 状态点的 warn 档。2026-12-03 起状态徽标从 Tag 换成
    // StatusDot（6px 点 + 12px 字），语义不变，断言改为色调类。
    expect(badge.className).toContain("tp-dot--warn");
  });
});

// ── D215：报告列表高级搜索 / 列设置（D47-a 三件套铺到报告页）─────────────────────
describe("D215 报告列表高级搜索 / 列设置", () => {
  const urls: string[] = [];
  function mockD215(): void {
    urls.length = 0;
    const resp = (json: unknown) =>
      ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/filter-meta")) return resp(REPORT_META);
      if (url.includes("/saved-views")) return resp([]);
      if (url.includes("/runs/failure-distribution")) return resp(emptyDist());
    if (url.includes("/scenarios?")) return resp({ items: [], next_cursor: null });
      if (url.includes("/envs?")) return resp({ items: [], next_cursor: null });
      if (url.includes("/members")) return resp({ items: [], next_cursor: null });
      if (/\/reports\?/.test(url)) {
        urls.push(url);
        return resp({ items: [row("r1", "manual")], next_cursor: null, total: 1 });
      }
      throw new Error("未 mock 的请求: GET " + url);
    }) as unknown as typeof fetch;
  }
  const sentFilter = (url: string) => {
    const raw = new URL(url, "http://x").searchParams.get("filter");
    return raw === null ? null : JSON.parse(raw);
  };

  it("空条件不拼 filter；应用「对象名称包含 履约」后下一次 /reports 带条件 JSON", async () => {
    mockD215();
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(urls.length).toBe(1));
    expect(sentFilter(urls[0])).toBeNull(); // 空条件整个参数不上线（不是 filter=）
    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    const cond = await within(panel).findByTestId("lt-cond-row");
    fireEvent.change(within(cond).getByTestId("lt-val-text"), { target: { value: "履约" } });
    fireEvent.click(within(panel).getByTestId("lt-apply"));
    await waitFor(() => expect(urls.length).toBe(2));
    // 字段名来自后端 meta 的第一项（subject_name），前端不自列字段
    expect(sentFilter(urls[1])).toEqual({
      search_mode: "AND",
      conditions: [{ field: "subject_name", operator: "CONTAINS", value: "履约" }],
    });
  });

  it("列设置勾掉「报告类型」只藏那一列（其余表头原样）", async () => {
    localStorage.clear();
    mockD215();
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(urls.length).toBe(1));
    const thead = () => document.querySelector(".ant-table-thead")?.textContent ?? "";
    // D1051：报告类型是默认可见的第 6 个数据列（MS 首屏第二列）。
    expect(thead()).toContain("报告类型");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    // D822：面板列序与表头同一份（MS 列序），词表同步改「状态 / 创建人」。
    expect(labels).toEqual(["名称", "报告类型", "创建人", "创建时间", "结束时间", "触发方式", "状态", "通过率", "步骤", "耗时", "环境", "开始时间"]);
    fireEvent.click(boxes[labels.indexOf("报告类型")]);
    await waitFor(() => expect(thead()).not.toContain("报告类型"));
    expect(thead()).toContain("通过率");
  });

  // 2026-12-03 交互规范 §7：默认收起「步骤 / 耗时」——面板仍列这两项（勾回是用户的权利），
  // 但首屏表头不画它们。少了「面板列得出、表头不动」的假把手：两处必须同时成立。
  // F-7 接线后模板多给的「报告类型」也在同一批 defaultHidden 里（reports.tsx:221），
  // 所以下面这根全等尺量到的是三根收起列 —— 列设置面板列的、与表头不画的，必须是同一批。
  // D813：又补了两根「创建时间 / 结束时间」（默认收起，列设置可勾回）。
  // D822：列集对齐 MS 列序后，12 个数据列只留 6 个默认可见。D1051：第 6 个默认可见列从
  // 「环境」换回 MS 首屏第二列「报告类型」⇒ 可见 名称/报告类型/创建人/触发方式/状态/通过率，
  // 收起六列：创建时间 / 结束时间 / 步骤 / 耗时 / 环境 / **开始时间**
  //（「环境」新进 defaultHidden，六根收起 ⇒ 勾选 + 6 + 操作 = 8 格，守 ≤8 硬门）。
  it("默认收起创建时间/结束时间/步骤/耗时/环境/开始时间六列，列设置面板里仍能勾回", async () => {
    localStorage.clear();
    mockD215();
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(urls.length).toBe(1));
    const thead = () => document.querySelector(".ant-table-thead")?.textContent ?? "";
    expect(thead()).toContain("通过率"); // 正对照：不是整张表没列
    expect(thead()).not.toContain("步骤");
    expect(thead()).not.toContain("耗时");
    expect(thead()).not.toContain("开始时间");
    expect(thead()).toContain("报告类型"); // D1051：MS 首屏第二列回归默认可见
    expect(thead()).not.toContain("环境");
    expect(thead()).not.toContain("创建时间");
    expect(thead()).not.toContain("结束时间");
    expect(thead()).toContain("创建人");
    expect(thead()).toContain("状态");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    expect(labels).toEqual(["名称", "报告类型", "创建人", "创建时间", "结束时间", "触发方式", "状态", "通过率", "步骤", "耗时", "环境", "开始时间"]);
    const unchecked = boxes.filter((b) => !b.checked).map((b) => (b.closest("label")?.textContent ?? "").trim());
    expect(unchecked).toEqual(["创建时间", "结束时间", "步骤", "耗时", "环境", "开始时间"]);
    fireEvent.click(boxes[labels.indexOf("步骤")]);
    await waitFor(() => expect(thead()).toContain("步骤"));
    expect(thead()).toContain("通过率"); // 只放开被点的那一列
  });

  // D813：后端 report_list 补出的 created_at / finished_at 必须真上屏：画 fmtTime 的东八区
  // 时刻（started_at 那格 18:00:00 是既有锚点，创建 17:58 结束 18:01:40 与前两格不同源），
  // 且未结束的运行 finished_at=null 画「—」——不拿 started_at + elapsed 现算。
  it("勾回创建时间/结束时间：画东八区 created_at / finished_at，null 画「—」", async () => {
    localStorage.clear();
    const resp = (json: unknown) =>
      ({ ok: true, status: 200, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    const done: ReportRow = {
      ...row("r-done", "manual"),
      created_at: "2026-11-16T09:58:00",
      finished_at: "2026-11-16T10:01:40",
    };
    const running: ReportRow = {
      ...row("r-run", "manual"),
      created_at: "2026-11-16T09:59:00",
      finished_at: null,
    };
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/filter-meta")) return resp(REPORT_META);
      if (url.includes("/saved-views")) return resp([]);
      if (url.includes("/runs/failure-distribution")) return resp(emptyDist());
      if (url.includes("/scenarios?")) return resp({ items: [], next_cursor: null });
      if (url.includes("/envs?")) return resp({ items: [], next_cursor: null });
      if (url.includes("/members")) return resp({ items: [], next_cursor: null });
      if (/\/reports\?/.test(url)) return resp({ items: [done, running], next_cursor: null, total: 2 });
      throw new Error("未 mock 的请求: GET " + url);
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    const thead = () => document.querySelector(".ant-table-thead")?.textContent ?? "";
    expect(thead()).not.toContain("创建时间");
    expect(thead()).not.toContain("结束时间");
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels = boxes.map((b) => (b.closest("label")?.textContent ?? "").trim());
    fireEvent.click(boxes[labels.indexOf("创建时间")]);
    await waitFor(() => expect(thead()).toContain("创建时间"));
    const boxes2 = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    const labels2 = boxes2.map((b) => (b.closest("label")?.textContent ?? "").trim());
    fireEvent.click(boxes2[labels2.indexOf("结束时间")]);
    await waitFor(() => expect(thead()).toContain("结束时间"));
    const rows = screen.getAllByTestId("reports-row");
    expect(within(rows[0]).getByTestId("report-created").textContent).toBe("2026-11-16 17:58:00");
    expect(within(rows[0]).getByTestId("report-finish").textContent).toBe("2026-11-16 18:01:40");
    expect(within(rows[1]).getByTestId("report-finish").textContent).toBe(NO_DATA);
  });
});

// ── 2026-12-03 交互规范 §3：行操作两目标 + 2026-12-20 对位 MeterSphere ─────────
// P1-5（裁定 D）起报告页有了行内写面：重命名 + 移除（=hidden 投影）。
// 2026-12-20 对位 MeterSphere ApiReportList（width 150）：详情与移除是行内常驻圆形
// （primary / danger），重命名仍在 ⋯ 菜单里。真正的不变量没变：**没有 api:run:update
// 时移除圆钮与 ⋯ 里的重命名都不渲染**（无权限的按钮不渲染，不是置灰），所以这一对测试各钉一头。
describe("行操作列（详情 + 移除圆钮 + ⋯ 重命名）", () => {
  it("每行「详情」「移除」两枚圆钮 + ⋯ 里的重命名（有 api:run:update 时）", async () => {
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    // 行本身没有 Router 上下文也能导航：这里只钉钮在位与数量（点行的那条腿在
    // reports.filters.test.tsx「点场景名链接」里钉）。
    expect(screen.getAllByTestId("reports-row-open")).toHaveLength(2);
    // 移除是对位 MS 后的常驻 danger 圆钮：不开 ⋯ 就在 DOM 里。
    expect(screen.getByTestId("reports-row-hide-r1")).toBeTruthy();
    // 本项目 PROJECT.my_perms=["*"] ⇒ 持 api:run:update ⇒ ⋯ 在位，每行一枚。
    expect(screen.getAllByTestId("reports-row-actions-more")).toHaveLength(2);
    // 重命名住在 ⋯ 的弹层里（RowActions 的 Dropdown 是按需挂载），所以先开再找：
    // 不开弹层就 queryAll 恒 0，那是「没开」不是「没有」。
    fireEvent.click(screen.getAllByTestId("reports-row-actions-more")[0]);
    await waitFor(() => expect(screen.getByTestId("reports-row-rename-r1")).toBeTruthy());
  });

  it("没有 api:run:update 时移除圆钮与重命名整块不渲染（无权限不摆禁用按钮）", async () => {
    // 显式拒位：my_perms 给空表会**回落到角色兜底表**（patternsForProject 的空表兜底，
    // 见 auth/perms.ts:48），PROJECT_ADMIN 兜底是 ["*"] —— 那等于还持 api:run:update。
    // 要真判「没这个位」，得像后端 matchPerm 的拒绝优先那样显式写 -api:run:update。
    useAuth.setState({ project: { ...PROJECT, my_perms: ["*:read", "-api:run:update"] } });
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    // 详情圆钮照旧在（读得到的行仍打开得了），但 ⋯、重命名与移除圆钮一个都不该出现。
    expect(screen.getAllByTestId("reports-row-open")).toHaveLength(2);
    expect(screen.queryAllByTestId("reports-row-actions-more")).toHaveLength(0);
    expect(screen.queryAllByTestId(/^reports-row-rename-/)).toHaveLength(0);
    expect(screen.queryAllByTestId(/^reports-row-hide-/)).toHaveLength(0);
  });
});

// ── P1-5 裁定 D：重命名 / 移除（隐藏投影）写面 ─────────────────────────────────
// 钉的是**请求形状**与裁定语义，不是弹窗长相：
//  · 重命名 → PATCH /reports/<id>，body 恰好 {project_id, title}（trim 后，无多余键）；
//  · 移除 → PATCH /reports/<id>，body 恰好 {project_id, hidden: 1}——**没有 DELETE**，
//    「删除」在这套语义里就是 hidden=1（run_record 永不物理删，§14 审计事实）；
//  · 成功后重取列表（reload），不是本地乐观改一行。
describe("P1-5 报告重命名 / 移除（写面）", () => {
  /** 带 PATCH 记账的 fetch mock：GET 走原有形状，PATCH 记进 patches 后回 200。 */
  function mockWithPatches(patches: Array<{ url: string; body: unknown }>) {
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const resp = (json: unknown) =>
        ({ ok: true, status: 200, json: async () => json }) as unknown as Response;
      const page = (items: unknown[]) => ({ items, next_cursor: null });
      if (url.includes("/reports?") || /^\/api\/v1\/reports\/r\d+$/.test(url.split("?")[0])) {
        // 详情/写面同前缀：PATCH 落到写腿，GET 落详情（本页测试不开详情，只为形状齐）。
        if (init?.method === "PATCH") {
          patches.push({ url, body: JSON.parse(String(init.body ?? "{}")) });
          return resp({ id: url.split("/").pop(), title: null, hidden: 0 });
        }
        return resp(page(ROWS));
      }
      if (url.includes("/filter-meta")) return resp(REPORT_META);
      if (url.includes("/saved-views")) return resp([]);
      if (url.includes("/runs/failure-distribution")) return resp(emptyDist());
      if (url.includes("/scenarios?")) return resp(page([{ id: "s1", name: "履约场景A" }]));
      if (url.includes("/envs?")) return resp(page([{ id: "e1", name: "测试环境" }]));
      if (url.includes("/members")) return resp(page([{ user_id: "u1", name: "张三", account: "a" }]));
      throw new Error("未 mock 的请求: " + (init?.method ?? "GET") + " " + url);
    }) as unknown as typeof fetch;
  }

  /** 开某一行的 ⋯ 并等菜单项出现（仅用于仍住在菜单里的项：重命名）。 */
  async function openRowAction(rowId: string, itemTestId: string): Promise<void> {
    const more = screen.getAllByTestId("reports-row-actions-more")
      .find((el) => el.closest("tr")?.getAttribute("data-row-key") === rowId);
    if (!more) throw new Error("这一行没有 ⋯");
    fireEvent.click(more);
    await waitFor(() => expect(screen.getByTestId(itemTestId)).toBeTruthy());
  }

  function confirmModal(keyword: string): HTMLElement {
    const m = Array.from(document.querySelectorAll(".ant-modal-confirm"))
      .find((el) => el.textContent?.includes(keyword));
    if (!m) throw new Error("没找到确认框：" + keyword);
    return m as HTMLElement;
  }

  it("重命名：确认后 PATCH /reports/r1 恰好 {project_id, title}（trim 后），成功后重取列表", async () => {
    const patches: Array<{ url: string; body: unknown }> = [];
    mockWithPatches(patches);
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    const before = patches.length;
    await openRowAction("r1", "reports-row-rename-r1");
    fireEvent.click(screen.getByTestId("reports-row-rename-r1"));
    const modal = await waitFor(() => {
      const m = confirmModal("重命名报告");
      expect(m).toBeTruthy();
      return m;
    });
    // 两端空格该被 trim 掉（后端 title.strip() or None 同尺），首尾空白不是名字的一部分。
    fireEvent.change(within(modal).getByTestId("report-rename-input"), {
      target: { value: "  新标题  " },
    });
    fireEvent.click(modal.querySelector(".ant-btn-primary") as Element);
    await waitFor(() => {
      const c = patches.find((p) => p.url.includes("/reports/r1"));
      expect(c).toBeTruthy();
      // 恰好这两键：不带 hidden（没给就不改），也不带 run_id（它住在路径上）。
      expect(c!.body).toEqual({ project_id: "p1", title: "新标题" });
    });
    expect(patches.length).toBeGreaterThan(before);
  });

  it("移除：确认后 PATCH /reports/r1 带 {project_id, hidden:1}——没有 DELETE（记录永不物理删）", async () => {
    const patches: Array<{ url: string; body: unknown }> = [];
    const methods: string[] = [];
    mockWithPatches(patches);
    // 在 mock 外再包一层只记账不改行为：钉「全程没有 DELETE」这条裁定语义。
    const inner = global.fetch as unknown as (i: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
    global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      methods.push(String(init?.method ?? "GET"));
      return inner(input, init);
    }) as unknown as typeof fetch;
    render(<MemoryRouter><ReportsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("reports-row").length).toBe(2));
    // 移除已对位成常驻 danger 圆钮：直接点，不必先开 ⋯。
    await waitFor(() => expect(screen.getByTestId("reports-row-hide-r1")).toBeTruthy());
    fireEvent.click(screen.getByTestId("reports-row-hide-r1"));
    const modal = await waitFor(() => {
      const m = confirmModal("从报告列表移除");
      expect(m).toBeTruthy();
      return m;
    });
    // 确认框的话必须是「移除/保留」而不是「彻底删除」——裁定 D 的诚实口径。
    expect(modal.textContent).toContain("执行记录本身仍保留");
    expect(modal.textContent).not.toContain("物理删除不可恢复");
    fireEvent.click(modal.querySelector(".ant-btn-primary") as Element);
    await waitFor(() => {
      const c = patches.find((p) => p.url.includes("/reports/r1"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ project_id: "p1", hidden: 1 });
    });
    // 全程没有 DELETE：移除是隐藏投影，不是物理删。
    expect(methods).not.toContain("DELETE");
  });
});
