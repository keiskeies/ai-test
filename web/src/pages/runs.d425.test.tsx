// D422.8.1 失败类型列 + D425「解释这次失败」的**接线腿**（runs.tsx 侧）。
//
// 【为什么单独成文件】runs.test.tsx 与 runs.d424.test.tsx 各是一套 fetch 桩脚手架，
// 前一路 agent 明确立了「runs.test.tsx 只读未动」的规矩（避免并发编辑同一文件互相
// 覆盖，AGENTS.md §2 的小步并行口径）。本文件照抄同一套脚手架，不碰它们。
//
// 【本文件只钉接线，不重钉纯函数】failureKindCellText/Tip 的判定面在
// shared/failureKindCell.test.tsx，buildRunPilotDraft 的拼装在
// agent/runPilotContext.test.ts——那里全绿而**页面没接线**也是绿（孤儿能力病灶）。
// 这里钉的是消费链四件事：
// ① 列默认可见性 + 列设置面板真能把手柄换出表头；
// ② 单元格按行取真值（词表中文 / 词表外生码 / NULL 说未分类）；
// ③ 行 ⋯ 把手把草稿交进 Pilot 悬浮窗，且一条 POST 都不发（预填不偷发）、
//    不额外发请求拉 flaky（列表行不拉 flaky ⇒ 草稿整段省略）；
// ④ 高级搜索的候选值把中文给人的同时把**键**发给后端，且不掺 unknown 假值。
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

// useNavigate 换 spy：ProjectGate 等共用它，其余导出必须走真实现（同 runs.test.tsx:23）。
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

import RunsPage from "./runs";
import type { RunRow } from "../api/api";
import { useAuth } from "../auth/store";
import { resetPilot, usePilot } from "../agent/store";

function run(id: string, over: Partial<RunRow> = {}): RunRow {
  return {
    id, subject_type: "api_case", subject_id: "c1", subject_name: "下单用例",
    env_name: "测试环境", trigger: "debug", status: "passed", status_code: 200,
    elapsed_ms: 123, error: null, created_at: "2026-11-15T03:24:05+00:00",
    created_by_name: "张三", ...over,
  };
}

// 归因形态四行：词表内键 / 词表外键 / failed+NULL（判不出来）/ passed+NULL（本无失败）。
// 这四格是「列 + 把手」两条链的全部输入分支，缺一格就有一格口径没人钉。
const ROWS: RunRow[] = [
  run("k1", { status: "failed", failure_kind: "assertion_failed",
    error: "断言未通过：期望 200，实际 502" }),
  run("k2", { status: "error", failure_kind: "brand_new_kind", error: "后端新加的失败信号" }),
  run("k3", { status: "error", failure_kind: null, error: "定论句里没有可用信号" }),
  run("k4", { status: "passed", failure_kind: null }),
];

const DETAIL = {
  ...run("k1"),
  request_snapshot: null,
  request_snapshot_grade: null,
  response_snapshot: { headers: {}, body_text: "{}", truncated: false, body_size: 2 },
  assertions: [],
};

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

// 字段目录是后端下发的（前端不自列字段名），桩必须照真响应给：后端
// RUN_LIST_FILTER 里 failure_kind 是 FieldDecl(enum, nullable)——nullable 默认
// ⇒ 服务端连 EMPTY/NOT_EMPTY 一起给，「筛未分类」靠的是这两个操作符而不是编造的值。
const FILTER_META = {
  view_type: "run", view_label: "运行记录",
  supported_view_types: ["run"],
  fields: [
    { field: "subject_name", label: "对象名称", kind: "text",
      ops: ["CONTAINS", "NOT_CONTAINS", "EQUALS", "NOT_EQUALS"] },
    { field: "status", label: "状态", kind: "enum",
      ops: ["EQUALS", "NOT_EQUALS", "IN", "NOT_IN"] },
    { field: "failure_kind", label: "失败类型", kind: "enum",
      ops: ["EQUALS", "NOT_EQUALS", "IN", "NOT_IN", "EMPTY", "NOT_EMPTY"] },
    { field: "created_at", label: "创建时间", kind: "time", ops: ["BETWEEN", "GT", "LT"] },
  ],
  unavailable: {},
};

const calls: { url: string; method: string; body: unknown }[] = [];

type ListPage = { items: RunRow[]; next_cursor: string | null; total?: number | null };

function mockBackend(over: { pages?: ListPage[]; detail?: unknown } = {}): void {
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    // 每次现拷一份响应体（真 fetch 每次解析出新对象图），口径同 runs.test.tsx:112 注释。
    const resp = (status: number, json: unknown) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) as unknown }) as unknown as Response;
    if (url.includes("/filter-meta?")) return resp(200, FILTER_META);
    if (url.includes("/saved-views?")) return resp(200, []);
    if (/\/runs\/[^/?]+\?/.test(url) && method === "GET") return resp(200, over.detail ?? DETAIL);
    if (url.includes("/runs?")) {
      const pages = over.pages ?? [{ items: ROWS, next_cursor: null, total: 4 }];
      const cur = new URLSearchParams(url.slice(url.indexOf("?") + 1)).get("current");
      return resp(200, !cur || cur === "1" ? pages[0] : (pages[1] ?? pages[0]));
    }
    // 其余一律抛：本卡的把手**不该发任何请求**（不拉 flaky、不建会话），
    // 静默兜住未知请求就等于放过「接线顺手多发一次采样」这种回归。
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  cleanup();
  localStorage.clear();
  navSpy.mockClear();
  // Pilot 是全局悬浮窗宿主：不清回初值，上一条的 draft/open 会串进下一条的缺席断言。
  resetPilot();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});
afterEach(cleanup);

/** 展开第 index 行的 ⋯（handles 按 DOM 序＝行序）。等目标项挂出来——「项不在 DOM」的
 *  缺席断言才有意义。 */
async function openRowMenu(index: number): Promise<void> {
  const handles = await screen.findAllByTestId("runs-row-actions-more");
  fireEvent.click(handles[index]);
  await waitFor(() => expect(visibleMenu(ASK_PILOT)).toBeTruthy());
}
const ASK_PILOT = "runs-ask-pilot";
/** 只认当前浮层里的「请解释这次失败」项。
 *  ⚠ 分母是「页面上存在的该项」，不是「第 index 行」：本文件每条腿只点开一行的 ⋯，
 *  实测非隐藏浮层里恰好 1 个。曾经按 `all[行号]` 取——两套分母（行序 vs 浮层文档序）
 *  混用，四条腿里有三条取到 null，报错长得像「菜单项没渲染」，实际是下标越界。
 *  「点对行」不由这里钉，由每条腿草稿正文里的运行 ID（k1…k4）钉。 */
function visibleMenu(testid: string): HTMLElement | null {
  return (document.querySelector(
    `.ant-dropdown:not(.ant-dropdown-hidden) [data-testid='${testid}']`,
  ) as HTMLElement | null);
}
function theadText(): string {
  return document.querySelector(".ant-table-thead")?.textContent ?? "";
}

/** 点列设置面板里某一格的勾选框（面板行有稳定 testid，不靠标签文案下标）。 */
async function toggleColumn(key: string): Promise<void> {
  fireEvent.click(await screen.findByTestId("lt-cols"));
  const panel = await screen.findByTestId("lt-col-panel");
  const row = within(panel).getByTestId("lt-colrow-" + key);
  fireEvent.click(within(row).getByRole("checkbox") as HTMLInputElement);
}

/** 点完把手后的草稿（观测点同 runs.test.tsx:591 的 seededDraft）。 */
async function seededDraft(): Promise<string> {
  await waitFor(() => expect(usePilot.getState().draft).not.toBe(""));
  return usePilot.getState().draft;
}

const listCalls = () => calls.filter((c) => c.url.includes("/runs?"));
async function lastQuery(before: number): Promise<URLSearchParams> {
  await waitFor(() => expect(listCalls().length).toBeGreaterThan(before));
  const u = listCalls()[listCalls().length - 1].url;
  return new URLSearchParams(u.slice(u.indexOf("?") + 1));
}

describe("失败类型列（D422.8.1）", () => {
  it("默认收起：表头无「失败类型」、单元格不在 DOM；同表「状态」列在位＝尺子的阳性对照", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(4));
    expect(theadText()).not.toContain("失败类型");
    expect(screen.queryByTestId("run-failure-kind")).toBeNull();
    // 没有这行，上面的零可能只是「读 thead 的选择器写错了」
    expect(theadText()).toContain("状态");
    expect(screen.getAllByTestId("run-status").length).toBe(4);
  });

  it("列设置勾上 → 按行取真值：中文标签 / 生码 / 未分类话术；再勾掉收回收起", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(4));
    await toggleColumn("failure_kind");
    await waitFor(() => expect(screen.getAllByTestId("run-failure-kind").length).toBe(4));
    // 逐行逐字。这里用字面量而不是词表常量做锚点：拿常量代审等于和被测件同谋，
    // 词表漂了测试跟着漂；口径话术本身由 failureVocab.contract.test.ts 对后端逐字钉。
    expect(screen.getAllByTestId("run-failure-kind").map((n) => n.textContent)).toEqual([
      "断言未通过", "brand_new_kind", "未分类（存量未判定或信号不足）", "未分类（存量未判定或信号不足）",
    ]);
    // 面板与表头必须同步收回去：只改一边就是「面板能勾、表头不动」的假把手
    await toggleColumn("failure_kind");
    await waitFor(() => expect(screen.queryByTestId("run-failure-kind")).toBeNull());
    expect(theadText()).not.toContain("失败类型");
    expect(theadText()).toContain("状态"); // 收一列不许顺手带走邻居
  });

  it("列设置面板里这一格的语言标签＝列名，且默认是未勾选态", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(4));
    fireEvent.click(await screen.findByTestId("lt-cols"));
    const panel = await screen.findByTestId("lt-col-panel");
    const row = within(panel).getByTestId("lt-colrow-failure_kind");
    expect(row.textContent).toContain("失败类型");
    expect((within(row).getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
    // 阳性对照：同一把尺子在默认可见的「时间」那格读出 true
    expect((within(within(panel).getByTestId("lt-colrow-time"))
      .getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
  });

  it("藏列后横向滚动跟着缩：表宽差值恰是这一列的声明宽，不是写死的数", async () => {
    // D424① 的回归面：本卡新增一个默认收起的列，若 scroll.x 退回写死值，
    // 勾上/收起都不会改变滚动宽度 = 幻影横向滚动复活。
    // jsdom 不排版，但 rc-table 把 scroll.x 原样写成 `<table>` 的 inline width，
    // 于是「表宽随可见列变」这条在 jsdom 里量得到（真浏览器口径见台账 §13 走查）。
    // 差值不写字面量：从 runs.tsx 抠出这一列的 width，改宽时不必同步改测试。
    const declared = (() => {
      // 口径同 CaseList.d356.test.tsx:240：jsdom 下 import.meta.url 不是 file: scheme，
      // `new URL(…, import.meta.url)` 直接抛「The URL must be of scheme file」，必须先过 fileURLToPath。
      const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "runs.tsx"), "utf8");
      const m = /key: "failure_kind"[^}]*?width: (\d+)/.exec(src);
      if (!m) throw new Error("runs.tsx 里找不到失败类型列的 width——本例的抠法得同步改");
      return Number(m[1]);
    })();
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(4));
    const tableWidth = (): number => {
      const el = document.querySelector(".ant-table-content table") as HTMLElement | null;
      if (!el) throw new Error("找不到 .ant-table-content table：滚动条锚点变了，本例的断言面失效");
      return Number(el.style.width.replace("px", ""));
    };
    const before = tableWidth();
    await toggleColumn("failure_kind");
    await waitFor(() => expect(screen.getAllByTestId("run-failure-kind").length).toBe(4));
    expect(tableWidth() - before).toBe(declared);
    await toggleColumn("failure_kind");
    await waitFor(() => expect(tableWidth()).toBe(before));
  });
});

describe("行 ⋯ 的「请解释这次失败」（D425.3/§6 接线腿）", () => {
  it("failed 行：标签是「解释失败」，草稿带归因/建议/报错/运行 ID，且不偷发、不建会话、不拉 flaky", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(4));
    await openRowMenu(0);
    expect(visibleMenu(ASK_PILOT)?.textContent).toBe("请解释这次失败");
    const before = calls.length;
    fireEvent.click(visibleMenu(ASK_PILOT) as HTMLElement);
    const draft = await seededDraft();
    // 运行 ID 是「点对行」的真锚点：菜单项本身分不出行，草稿正文里的 id 才分得出。
    expect(draft).toContain("运行 ID：k1");
    expect(draft).toContain("失败类型：断言未通过");
    expect(draft).toContain("下一步建议：逐条看未通过的断言");
    expect(draft).toContain("运行级报错：断言未通过：期望 200，实际 502");
    expect(draft).toContain("运行对象：下单用例");
    expect(usePilot.getState().open).toBe(true);
    // 预填 ≠ 发送：会话没建、一条 POST 都没有（D84 诚实切片）
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
    expect(usePilot.getState().sessionId).toBeNull();
    // D425.4：列表行不拉 flaky ⇒ 点把手零新请求（fetch 桩对未知 URL 直接抛，
    // 真多发一次 /flaky 会让上面 seededDraft 之前那一行整体红，而不是悄悄绿）
    expect(calls.length).toBe(before);
    expect(draft).not.toContain("稳定性");
  });

  it("词表外键行：草稿把键原样带出去，不编建议（Pilot 看到的与库里存的一致）", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(4));
    await openRowMenu(1);
    fireEvent.click(visibleMenu(ASK_PILOT) as HTMLElement);
    const draft = await seededDraft();
    expect(draft).toContain("运行 ID：k2");
    expect(draft).toContain("失败类型：brand_new_kind");
    expect(draft).not.toContain("下一步建议：");
  });

  it("error + NULL 行：草稿说「未分类」而不是演成没失败", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(4));
    await openRowMenu(2);
    // 状态轴（WRITTEN_STATUSES 含 error）决定问法，不是 failure_kind 决定
    expect(visibleMenu(ASK_PILOT)?.textContent).toBe("请解释这次失败");
    fireEvent.click(visibleMenu(ASK_PILOT) as HTMLElement);
    const draft = await seededDraft();
    expect(draft).toContain("运行 ID：k3");
    expect(draft).toContain("失败类型：未分类（存量未判定或信号不足）");
    // 未分类桶也有下一步（口径同 failureKindCellTip(null)）
    expect(draft).toContain("下一步建议：");
  });

  it("passed 行照样渲染把手，但问法与草稿都中性：不对不存在的失败开口", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(4));
    await openRowMenu(3);
    expect(visibleMenu(ASK_PILOT)?.textContent).toBe("请解读这次运行");
    fireEvent.click(visibleMenu(ASK_PILOT) as HTMLElement);
    const draft = await seededDraft();
    expect(draft.startsWith("请帮我解读这次运行的结果。")).toBe(true);
    expect(draft).toContain("运行 ID：k4");
    // passed + NULL = 本来就没有失败 ⇒ 失败类型段整段省略（写「未分类」是替人编一次失败）
    expect(draft).not.toContain("失败类型：");
    expect(calls.filter((c) => c.method === "POST")).toEqual([]);
  });
});

describe("高级搜索按失败类型筛（D422.8.1 候选值层）", () => {
  /** 打开高级搜索浮层并加一条条件（浮层关闭时内容不挂载，先开）。 */
  async function addCondition(): Promise<HTMLElement> {
    fireEvent.click(await screen.findByTestId("lt-search"));
    const panel = await screen.findByTestId("lt-panel");
    fireEvent.click(within(panel).getByTestId("lt-add-cond"));
    return within(panel).findByTestId("lt-cond-row");
  }
  async function pickFrom(testid: string, label: string): Promise<void> {
    const cond = await screen.findByTestId("lt-cond-row");
    fireEvent.mouseDown(within(cond).getByTestId(testid)
      .querySelector(".ant-select-selector") as Element);
    const opt = await screen.findByText(label, {
      selector: ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option-content",
    });
    fireEvent.click(opt);
  }
  /** 值下拉的选项文案。
   *  ⚠ 不用「非隐藏浮层」定位：实测 jsdom 里 antd 的离开动画不走完，选完字段后那个
   *  浮层**拿不到 antd-hidden**——打开值浮层后盘上是 `[V]字段项 + [V]值项` 两份，
   *  非隐藏谓词分不开，直接用它会读出「对象名称、失败类型、超时…」（字段项混进值项）。
   *  antd 的 Select 浮层是**首次打开才挂载**，所以挂载序＝打开序：最后一个就是刚开的
   *  值浮层。这条识别本身由下面「不含字段标签」那行钉住，不是信仰。 */
  async function valueOptions(): Promise<string[]> {
    const cond = await screen.findByTestId("lt-cond-row");
    fireEvent.mouseDown(within(cond).getByTestId("lt-val-one")
      .querySelector(".ant-select-selector") as Element);
    await waitFor(() => {
      const dds = document.querySelectorAll(".ant-select-dropdown");
      expect(dds.length).toBeGreaterThan(0);
      expect(dds[dds.length - 1].querySelector(".ant-select-item-option")).toBeTruthy();
    });
    const dds = document.querySelectorAll(".ant-select-dropdown");
    return Array.from(dds[dds.length - 1].querySelectorAll(".ant-select-item-option-content"))
      .map((n) => n.textContent ?? "");
  }

  it("字段选「失败类型」⇒ 值控件是下拉，选项＝词表十个中文标签，且没有「未分类/unknown」假值", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(4));
    await addCondition();
    await pickFrom("lt-cond-field", "失败类型");
    const cond = await screen.findByTestId("lt-cond-row");
    // 有候选 ⇒ 走 lt-val-one（下拉）。退化成 lt-val-text 就是逼用户背 assertion_failed
    expect(within(cond).queryByTestId("lt-val-text")).toBeNull();
    const opts = await valueOptions();
    expect(opts).toEqual([
      "超时", "网络/连接失败", "HTTP 状态码不符", "断言未通过",
      "页面元素定位失败", "脚本执行失败", "执行环境不可用", "配置或依赖缺失",
      "执行中断/引擎异常", "已取消",
    ]);
    // 上面这份逐字表同时钉住两件事：没有「未分类」这种**编出来的筛值**（NULL 桶走
    // EMPTY 操作符，见下面那条腿），也没把英文键漏给人看。
    // 「读到的确实是值浮层」的反向证据：字段标签一个都不该在里面。
    expect(opts).not.toContain("对象名称");
    expect(opts).not.toContain("状态");
  });

  it("选中「断言未通过」发出的是键 assertion_failed（中文给人、键给后端）", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(4));
    await addCondition();
    await pickFrom("lt-cond-field", "失败类型");
    await valueOptions();
    await pickFrom("lt-val-one", "断言未通过");
    const before = listCalls().length;
    fireEvent.click(screen.getByTestId("lt-apply"));
    const q = await lastQuery(before);
    expect(JSON.parse(q.get("filter")!)).toEqual({
      search_mode: "AND",
      conditions: [{ field: "failure_kind", operator: "EQUALS", value: "assertion_failed" }],
    });
  });

  it("筛「为空」不填值也发得出（NULL 桶靠 nullable 操作符，不靠编造的值）", async () => {
    mockBackend();
    render(<MemoryRouter><RunsPage /></MemoryRouter>);
    await waitFor(() => expect(screen.getAllByTestId("run-row").length).toBe(4));
    await addCondition();
    await pickFrom("lt-cond-field", "失败类型");
    await pickFrom("lt-cond-op", "为空");
    const before = listCalls().length;
    fireEvent.click(screen.getByTestId("lt-apply"));
    const q = await lastQuery(before);
    expect(JSON.parse(q.get("filter")!)).toEqual({
      search_mode: "AND",
      conditions: [{ field: "failure_kind", operator: "EMPTY" }],
    });
  });
});
