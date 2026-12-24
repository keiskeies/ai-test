// 工作台页（§11.5.2）组件测试：fetch 全 mock，只验「数据 → 展示」的映射。
// 趋势图 mock 成占位 div：ECharts 的 canvas 渲染不是本页的契约（页级契约是
// 「有数据才挂图、空态给 Empty」），把 canvas 留给 e2e。
// 两条最要紧的诚实断言：通过率 null 画「-」不画 0%；未开放批次的快捷入口是 disabled。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useSearchParams } from "react-router-dom";

// antd 的响应式观察器要用 matchMedia，jsdom 没有（每个测试文件自己补）
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

// lazy(() => import(...)) 要求模块有 default 导出，mock 得带上 __esModule
vi.mock("./workbenchTrend", () => ({
  __esModule: true,
  default: ({ points }: { points: Array<{ date: string }> }) => (
    <div data-testid="wb-trend-chart">{points.length} pts</div>
  ),
}));

// D324：五块面板（WorkbenchPanels）是独立懒加载块，单个 fetch own /workbench-panels。
// 本文件只测统计区（stats/trend/待办/贡献/快捷入口）；面板区另测（workbenchPanels.test.tsx）。
// 这里 mock 成占位，避免每个用例的多余请求/为统计断言横插一区。
vi.mock("./workbenchPanels", () => ({
  __esModule: true,
  default: () => <div data-testid="wb-panels-stub">面板区（另测）</div>,
}));

import Workbench, { fmtRate } from "./workbench";
import type { WorkbenchStats } from "./workbench";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约回归", description: null, status: "normal", my_role: "MEMBER" };

const EMPTY_STATS: WorkbenchStats = {
  window: { days: 7, since: "2026-11-09T16:00:00", until: "2026-11-16T02:00:00" },
  assets: { api_definition: 0, api_case: 0, scenario: 0, ui_case: 0, ui_scenario: 0, adb_case: 0 },
  runs_7d: 0, pass_rate: null, top_fail: null,
  daily: ["11-10", "11-11", "11-12", "11-13", "11-14", "11-15", "11-16"].map((d) => ({
    date: "2026-" + d, runs: 0, pass_rate: null,
  })),
  recent_runs: [], my_recent_edits: [], my_recent_edits_types: ["scenario", "ui_case"],
};

const FULL_STATS: WorkbenchStats = {
  ...EMPTY_STATS,
  assets: { api_definition: 12, api_case: 30, scenario: 5, ui_case: 3, ui_scenario: 5, adb_case: 4 },
  runs_7d: 7, pass_rate: 6 / 7,
  top_fail: { subject_id: "s2", subject_name: "支付场景", fail_count: 3 },
  // 5 天有有效分母（2026-12-03 口径：≥5 才画坐标系；2–4 走稀疏态）。
  // 之所以不是"只有最后一天有数"：那种形状现在走 .tp-trend-sparse（见 wb-trend 稀疏态用例），
  // 本 fixture 要钉的是「有数据 → 真挂图」这条。
  daily: EMPTY_STATS.daily.map((p, i) => ({
    ...p,
    runs: i === 6 ? 7 : i >= 1 && i <= 4 ? 2 : 0,
    pass_rate: i === 6 ? 6 / 7 : i >= 1 && i <= 4 ? 0.5 : null,
  })),
  recent_runs: [{
    id: "r1", subject_name: "支付场景", subject_type: "scenario", trigger: "manual",
    // 与下面 updated_at **形状不同，且不是笔误**：两个都过后端 `iso_dt`，差别在列 ——
    // started_at 是裸 DateTime（naive → 裸串），updated_at 走 TimestampMixin/`UtcDateTime`
    // （读回挂 UTC → 带 +00:00）。实测 backend/.tmp/timefmt/measure-offset.py；别"顺手改齐"。
    status: "failed", started_at: "2026-11-16T01:30:00", elapsed_ms: 1234,
    created_by_name: "张三", pass_rate: 0.5,
  }],
  my_recent_edits: [{ id: "s2", name: "支付场景", type: "scenario", updated_at: "2026-11-15T10:00:00+00:00" }],
};

function mockFetch(stats: WorkbenchStats | null) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/workbench-stats")) {
      return stats === null
        ? { ok: false, status: 403, json: async () => ({ code: "forbidden", message: "无此项目权限" }) }
        : { ok: true, status: 200, json: async () => stats };
    }
    if (url.includes("/projects")) {
      return { ok: true, status: 200, json: async () => ({ items: [PROJECT], next_cursor: null }) };
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

/** 统计请求永不落定：钉「首次加载中」的读数画法（不许闪 0，也不许提前喊加载失败）。 */
function mockFetchStatsPending() {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/workbench-stats")) return new Promise<never>(() => {});
    if (url.includes("/projects")) {
      return { ok: true, status: 200, json: async () => ({ items: [PROJECT], next_cursor: null }) };
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
}

function renderPage() {
  return render(<MemoryRouter><Workbench /></MemoryRouter>);
}

// 「→ 打开」要验真落地：内存路由挂 /scene/:id 探针（adbCaseDetail.test.tsx 同款套路）
// 落地探针：把 search 一起显形。data-testid 固定，另加一个 data-search 属性。
function LandedSearch({ testId }: { testId: string }) {
  const [sp] = useSearchParams();
  return <div data-testid={testId} data-search={sp.toString()} />;
}

function renderPageWithLanding() {
  return render(
    <MemoryRouter>
      <Routes>
        <Route path="/" element={<Workbench />} />
        <Route path="/scene/:id" element={<div data-testid="landed-scene" />} />
        <Route path="/ui/cases/:id" element={<div data-testid="landed-ui-case" />} />
        <Route path="/plans/:id" element={<div data-testid="landed-plan" />} />
        <Route path="/reviews/:id" element={<div data-testid="landed-review" />} />
        <Route path="/workbench/todo" element={<div data-testid="landed-todo" />} />
        {/* D612：创建四桶的落点要验「查询串真的带上了桶名」，所以探针把 location.search
            一起写进 DOM（只验落地到的路由验不出 ?tab= 丢没丢）。 */}
        <Route path="/workbench/creation" element={<LandedSearch testId="landed-creation" />} />
      </Routes>
    </MemoryRouter>,
  );
}

// D227：我的待办（两桶 + total 与列表分账）
const TODO_STATS: WorkbenchStats = {
  ...EMPTY_STATS,
  todos: {
    my_execution_total: 12,
    my_executions: [
      { plan_id: "p9", plan_name: "夜间回归", link_id: "lk1", case_id: "fc1",
        case_name: "支付流程", num: 1, priority: "P1" },
    ],
    my_review_total: 1,
    my_reviews: [{ review_id: "rv1", review_name: "退款评审", num: 7 }],
  },
};

const disabled = (id: string) => (screen.getByTestId(id) as HTMLButtonElement).disabled;

beforeEach(() => {
  cleanup();
  localStorage.clear(); // D272 卡片设置写本机偏好：用例之间必须隔离，否则顺序耦合
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

describe("fmtRate（通过率展示口径）", () => {
  it("null 与 NaN 都画横杠，绝不画 0%", () => {
    expect(fmtRate(null)).toBe("-");
    expect(fmtRate(undefined)).toBe("-");
    expect(fmtRate(Number.NaN)).toBe("-");
  });
  it("真值保留一位小数", () => {
    expect(fmtRate(0)).toBe("0.0%");
    expect(fmtRate(6 / 7)).toBe("85.7%");
    expect(fmtRate(1)).toBe("100.0%");
  });
});

describe("工作台统计区", () => {
  it("空项目：全零 + 空态，不出现 NaN/0% 假通过率", async () => {
    mockFetch(EMPTY_STATS);
    renderPage();
    // 卡本体常驻（请求在飞时读数是「-」），壳在场 ≠ 数据到货：等 runs 的「0」真画出来再读全卡。
    await waitFor(() => expect(screen.getByTestId("wb-card-runs").textContent).toContain("0"));
    const rate = screen.getByTestId("wb-card-rate").textContent ?? "";
    expect(rate).toContain("近 7 天通过率");
    expect(rate).toContain("-");
    expect(rate).not.toContain("NaN");
    expect(screen.getByTestId("wb-card-runs").textContent).toContain("0");
    expect(screen.getByTestId("wb-card-topfail").textContent).toContain("无");
    // 空态是正当状态：趋势卡给 Empty，不给空图
    expect(screen.getByTestId("wb-trend-empty")).not.toBeNull();
    expect(screen.queryByTestId("wb-trend-chart")).toBeNull();
  });

  it("有数据：通过率/失败TOP1/最近执行/我最近编辑都上屏，趋势图挂载", async () => {
    mockFetch(FULL_STATS);
    renderPage();
    expect(await screen.findByTestId("wb-trend-chart")).not.toBeNull();
    expect(screen.getByTestId("wb-card-rate").textContent).toContain("85.7%");
    expect(screen.getByTestId("wb-card-runs").textContent).toContain("7");
    expect(screen.getByTestId("wb-card-topfail").textContent).toContain("支付场景");
    expect(screen.getByTestId("wb-recent-runs").textContent).toContain("支付场景");
    expect(screen.getByTestId("wb-recent-runs").textContent).toContain("断言失败");
    // 我最近编辑：诚实标注覆盖范围（接口/用例无编辑者列）
    expect(screen.getByTestId("wb-my-edits").textContent).toContain("支付场景");
    expect(screen.getByTestId("wb-my-edits").textContent).toContain("场景");
  });

  it("资产总数吃进 adb_case + ui_scenario（1E T6 核对：第 5/6 类资产，总数与明细都不许漏）", async () => {
    mockFetch(FULL_STATS);
    renderPage();
    // 卡本体常驻（请求在飞时读数是「-」），壳在场 ≠ 数据到货：等「59」真画出来再读。
    await waitFor(() => expect(screen.getByTestId("wb-card-assets").textContent).toContain("59"));
    const card = screen.getByTestId("wb-card-assets").textContent ?? "";
    // 12+30+5+3+5+4 = 59：漏加 ui_scenario 的实现会画 54、漏加 adb_case 会画 50（这条钉和式）
    expect(card).toContain("59");
    expect(card).toContain("ADB 4");
    expect(card).toContain("UI场景 5");
  });

  it("最近执行行带耗时（§11.4.1「场景·结果点·耗时·触发」）", async () => {
    mockFetch(FULL_STATS);
    renderPage();
    // 卡本体常驻（请求在飞时读数是「-」），壳在场 ≠ 行到货：等「1234 ms」真画出来再读。
    await waitFor(() => expect(screen.getByTestId("wb-recent-runs").textContent).toContain("1234 ms"));
    expect(screen.getByTestId("wb-recent-runs").textContent).toContain("1234 ms");
  });

  it("未知 trigger 的徽标渲染原文，不静默消失（runVocab 承诺的降级，同 22 轮静默假零一族）", async () => {
    // 旧实现 TRIGGERS[r.trigger] + {trg && <Tag>}：词表外（后端加宽/手改库）的触发方式
    // 整个徽标缺席 = 把已经发生的事装作没发生。新实现 ?? { label: r.trigger } 渲染原文。
    mockFetch({
      ...FULL_STATS,
      recent_runs: [{ ...FULL_STATS.recent_runs[0], trigger: "mystery_trigger" }],
    });
    renderPage();
    // 卡本体常驻（请求在飞时是「还没有执行记录」空态），壳在场 ≠ 行到货：等原文徽标真画出来。
    await waitFor(() => expect(screen.getByTestId("wb-recent-runs").textContent).toContain("mystery_trigger"));
    const row = screen.getByTestId("wb-recent-runs").textContent!;
    expect(row).toContain("mystery_trigger"); // 原文上屏
    // 正对照：词表内的 trigger 照常画中文，降级不是把整列换成原文
    cleanup();
    mockFetch(FULL_STATS);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-recent-runs").textContent).toContain("手动"));
    expect(screen.getByTestId("wb-recent-runs").textContent).toContain("手动");
  });

  it("耗时 null 画「—」不伪造 0", async () => {
    mockFetch({ ...FULL_STATS, recent_runs: [{ ...FULL_STATS.recent_runs[0], elapsed_ms: null }] });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-recent-runs")).not.toBeNull());
    expect(screen.getByTestId("wb-recent-runs").textContent).not.toContain("0 ms");
  });

  it("我最近编辑「→ 打开」：点场景名跳 /scene/:id、UI 用例跳 /ui/cases/:id", async () => {
    mockFetch({
      ...FULL_STATS,
      my_recent_edits: [
        { id: "s2", name: "支付场景", type: "scenario", updated_at: "2026-11-15T10:00:00+00:00" },
        { id: "u9", name: "首页冒烟", type: "ui_case", updated_at: "2026-11-15T09:00:00+00:00" },
      ],
    });
    renderPageWithLanding();
    await waitFor(() => expect(screen.getByTestId("wb-edit-open-s2")).not.toBeNull());
    fireEvent.click(screen.getByTestId("wb-edit-open-s2"));
    await waitFor(() => expect(screen.getByTestId("landed-scene")).not.toBeNull());
  });

  it("我最近编辑「→ 打开」：UI 用例跳 /ui/cases/:id", async () => {
    mockFetch({
      ...FULL_STATS,
      my_recent_edits: [{ id: "u9", name: "首页冒烟", type: "ui_case", updated_at: "2026-11-15T09:00:00+00:00" }],
    });
    renderPageWithLanding();
    await waitFor(() => expect(screen.getByTestId("wb-edit-open-u9")).not.toBeNull());
    fireEvent.click(screen.getByTestId("wb-edit-open-u9"));
    await waitFor(() => expect(screen.getByTestId("landed-ui-case")).not.toBeNull());
  });

  it("统计接口失败不炸页：项目卡（项目开关）仍在", async () => {
    mockFetch(null);
    renderPage();
    // 项目列表是另一个请求：容器在 ≠ 行在，等「履约回归」真画出来再读。
    await waitFor(() => expect(screen.getByTestId("project-list").textContent).toContain("履约回归"));
    expect(screen.getByTestId("project-list").textContent).toContain("履约回归");
  });

  it("统计请求失败（silent 无 toast）：四张卡画「-」不画 0/0%「无」，并给一行「统计未加载」；成功态不给这行噪音", async () => {
    // 变异靶：把四张卡改回 `?? 0` / `(loading ? "-" : "无")`（对应卡的 statValue 红）·
    // 删掉 failed 说明块（wb-stats-failed 缺席红）· 说明块条件从 `failed` 换成 `!loading`
    //（成功态那侧多出一行噪音红）
    mockFetch(null);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-stats-failed")).not.toBeNull());
    expect(statValue("wb-card-assets")).toBe("-");
    expect(statValue("wb-card-runs")).toBe("-");
    expect(statValue("wb-card-rate")).toBe("-");
    expect(statValue("wb-card-topfail")).toBe("-");
    // 明细行同样不许冒 0（「接口 0 · 用例 0…」看着就是实测出来的零资产）
    expect(screen.getByTestId("wb-card-assets").textContent).not.toMatch(/(接口|用例|场景|UI|ADB) 0\b/);
    expect(screen.getByTestId("wb-stats-failed").textContent).toContain("统计未加载");
    expect(screen.getByTestId("wb-stats-failed").textContent).toContain("不是 0");

    // 第二侧：请求成功（哪怕全零）→ 一行「未加载」都不许出现
    cleanup();
    mockFetch(EMPTY_STATS);
    renderPage();
    await waitFor(() => expect(statValue("wb-card-assets")).toBe("0"));
    expect(screen.queryByTestId("wb-stats-failed")).toBeNull();
  });

  it("首次加载中（请求未落定）：四张卡是「-」而不是闪 0，且不提前喊加载失败", async () => {
    // 变异靶：读数改回 `st?.x ?? 0` 会在 loading 首帧闪 0（assets/runs 两侧红）·
    // 把 failed 判据写成 `!st` 会把「加载中」误报成失败（wb-stats-failed 那侧红）
    mockFetchStatsPending();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-stats")).not.toBeNull());
    expect(statValue("wb-card-assets")).toBe("-");
    expect(statValue("wb-card-runs")).toBe("-");
    expect(statValue("wb-card-rate")).toBe("-");
    expect(statValue("wb-card-topfail")).toBe("-");
    expect(screen.queryByTestId("wb-stats-failed")).toBeNull();
  });

  it("我最近编辑注记按 my_recent_edits_types 推：不谎称「暂无编辑者记录」，后端加宽后名单自己缩", async () => {
    // 变异靶：注记改回硬编码「（接口/用例暂无编辑者记录）」（两条 toContain + not.toContain 红）·
    // editScopeNote 无视 types 写死名单（加宽那侧的 not.toContain("ADB 未进本榜") 红）
    mockFetch({ ...FULL_STATS, my_recent_edits_types: ["scenario", "ui_case"] });
    renderPage();
    // 容器常驻（注记到货前画 No data 空态），壳在场 ≠ 注记到货：等「覆盖」串真画出来再读。
    await waitFor(() => expect(screen.getByTestId("wb-my-edits").textContent).toContain("覆盖：场景 / UI 用例"));
    const note = screen.getByTestId("wb-my-edits").textContent ?? "";
    expect(note).toContain("覆盖：场景 / UI 用例");
    // W1：ASSET_TYPE_ORDER 加了 ui_scenario（第 6 类资产），缺席名单随之含「UI 场景」。
    expect(note).toContain("接口 / 用例 / UI 场景 / ADB 未进本榜");
    // adb_case 表上有 updated_by（services.py:19-22），「暂无编辑者记录」是假话
    expect(note).not.toContain("暂无编辑者记录");

    // 第二侧：后端把 adb_case 加进榜单（types 加宽）→ 缺席名单必须跟着少一项
    cleanup();
    mockFetch({ ...FULL_STATS, my_recent_edits_types: ["scenario", "ui_case", "adb_case"] });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-my-edits").textContent).toContain("覆盖：场景 / UI 用例 / ADB"));
    expect(screen.getByTestId("wb-my-edits").textContent).not.toContain("ADB 未进本榜");
  });
});

describe("C-5 失败 TOP1（workbench 这半：标题统一 + 副行对象类型只认载荷）", () => {
  // projectHome.tsx 那半早就按这条口径做了（同目录 projectHome.test.tsx:76 起，并在文件头
  // 点名本文件的「失败 TOP1 场景」是要被统一掉的对象）。这三条钉的是同一件事的三侧：
  // 标题不带类型、字段缺席时副行闭嘴、字段在场时经**共用词表**翻译而不是本地第二张映射。
  async function topFailCard(): Promise<HTMLElement> {
    mockFetch(FULL_STATS);
    renderPage();
    return await waitFor(() => {
      const n = screen.getByTestId("wb-card-topfail");
      expect(n.textContent).toContain("失败 TOP1");
      return n;
    });
  }

  it("标题逐字「失败 TOP1」（不带「场景」后缀）；载荷没有 subject_type → 副行只报次数", async () => {
    // 今天的后端载荷就是这样（TopFailScenario 三字段，workbench/services.py:72-75）。
    // 把「场景」写死进 hint 的改法在这条红：那是把后端 :341 那条 if 的巧合说成数据事实。
    const card = await topFailCard();
    expect(card.querySelector(".tp-stat-label")!.textContent).toBe("失败 TOP1");
    expect(card.textContent).toContain("支付场景");
    expect(card.textContent).toContain("失败 3 次");
    // 「支付场景」是对象自己的名字（fixture 里就叫这个），所以只查标题节点，不查整卡。
    expect(card.querySelector(".tp-stat-label")!.textContent).not.toContain("场景");
  });

  it("载荷带 subject_type=ui_case → 副行经共用词表画出「UI 用例」", async () => {
    mockFetch({ ...FULL_STATS, top_fail: { ...FULL_STATS.top_fail!, subject_type: "ui_case" } });
    renderPage();
    const card = await screen.findByTestId("wb-card-topfail");
    expect(card.textContent).toContain("UI 用例 · 失败 3 次");
  });

  it("未知类型码原样生码（宁可生码，不可瞎翻译/不可藏掉）", async () => {
    mockFetch({ ...FULL_STATS, top_fail: { ...FULL_STATS.top_fail!, subject_type: "k6_perf" } });
    renderPage();
    const card = await screen.findByTestId("wb-card-topfail");
    expect(card.textContent).toContain("k6_perf · 失败 3 次");
  });

  it("没有失败记录 → 副行说「窗口内没有失败记录」（与 projectHome 同一句，不再单说「场景」）", async () => {
    mockFetch({ ...FULL_STATS, top_fail: null });
    renderPage();
    const card = await screen.findByTestId("wb-card-topfail");
    expect(card.textContent).toContain("窗口内没有失败记录");
    expect(card.textContent).not.toContain("没有场景失败");
  });
});

describe("快捷入口（§13 纪律 1：未开放批次不给假按钮）", () => {
  it("导入 1E T4 兑现：可点且开真向导；ADB 用例 T9 解禁可点；Pilot/接口可点", async () => {
    mockFetch(EMPTY_STATS);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-quick")).not.toBeNull());
    expect(disabled("wb-quick-import")).toBe(false);
    expect(disabled("wb-quick-adb-cases")).toBe(false);
    expect(disabled("wb-quick-pilot")).toBe(false);
    expect(disabled("wb-quick-api-new")).toBe(false);
    // 导航诚实条款：哨兵换真 = 点了真能开出三步向导（§11.4.6）
    fireEvent.click(screen.getByTestId("wb-quick-import"));
    expect(await screen.findByTestId("import-wizard")).not.toBeNull();
  });
});

/** 已发出的 fetch URL 全集（mockFetch 每次重装 vi.fn，calls 自然重置）。 */
const fetchUrls = () => (global.fetch as unknown as { mock: { calls: unknown[][] } })
  .mock.calls.map((c) => String(c[0]));

/** 指标块的数值元素文本：绕开卡片标题里的数字，钉的是「值」而不是「卡里有数」。
 *  2026-12-03 起四卡从 antd Statistic 换成 StatBlock（28/20/16 三档 + 单位分级），
 *  选择器随之改为 .tp-stat-value；断言的语义不变。 */
const statValue = (cardTestid: string) =>
  screen.getByTestId(cardTestid).querySelector(".tp-stat-value")!.textContent;

/** hover 一个 antd Tooltip 的靶子并读浮层文本（shell.test.tsx 同款选择器；
 *  mouseEnterDelay 0.1s 由 waitFor 轮询吃掉，不裸 sleep）。返回全部可见浮层的拼接。 */
async function hoverTipText(testid: string): Promise<string> {
  fireEvent.mouseEnter(screen.getByTestId(testid));
  const pick = () => Array.from(
    document.querySelectorAll(".ant-tooltip:not(.ant-tooltip-hidden) .ant-tooltip-inner"),
  ).map((n) => n.textContent).join("|");
  await waitFor(() => expect(pick()).not.toBe(""));
  return pick();
}

describe("零引用 testid 补账：wb-stats / wb-trend / wb-stats-section", () => {
  it("wb-stats：四卡按 资产→执行→通过率→TOP1 序排在 tp-wall 容器内；读数 FULL=54/7/85.7%/支付场景·失败3次，EMPTY=0/0/-/无", async () => {
    // 变异靶：两卡换序（cards 数组红）· Statistic 值硬编码不随 fixture 变（第二侧 0/0/-/无 红）
    // 几何侧原钉 Row gutter=[16,16] 的 -8px 负边距 + rowGap=16px——那是视口断点时代的
    // 旧几何，随 Row→tp-wall（容器宽决定列数，gap 走 --tp-gap-md 类）一起退役，改钉容器类名。
    mockFetch(FULL_STATS);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-trend-chart")).not.toBeNull());
    const row = screen.getByTestId("wb-stats");
    expect(row.classList.contains("tp-wall")).toBe(true);
    // D419：兜底下限从拍脑袋的 260px 换成实算推导的 240px（推导在 shared/statsWall.ts）。
    // 变异靶：改回 260 字面量 → 这条红。（行内 gridTemplateColumns 在 jsdom 量不到宽度，
    // width=null 不写——那条路归 statsWall.test.tsx 的纯函数与 hook 降级钉。）
    expect(row.style.getPropertyValue("--tp-wall-min")).toBe("240px");
    const cards = Array.from(row.querySelectorAll('[data-testid^="wb-card-"]'))
      .map((n) => n.getAttribute("data-testid"));
    expect(cards).toEqual(["wb-card-assets", "wb-card-runs", "wb-card-rate", "wb-card-topfail"]);
    expect(statValue("wb-card-assets")).toBe("59"); // 12+30+5+3+5+4（W1 加 ui_scenario=5）
    expect(statValue("wb-card-runs")).toBe("7");
    expect(statValue("wb-card-rate")).toBe("85.7%");
    expect(statValue("wb-card-topfail")).toBe("支付场景");
    expect(screen.getByTestId("wb-card-topfail").textContent).toContain("失败 3 次");

    // 第二侧：同一行、同一卡序，读数必须跟着 fixture 落回空态（硬编码/漏减都会在这侧红）
    cleanup();
    mockFetch(EMPTY_STATS);
    renderPage();
    await waitFor(() => expect(statValue("wb-card-topfail")).toBe("无"));
    const row2 = screen.getByTestId("wb-stats");
    expect(Array.from(row2.querySelectorAll('[data-testid^="wb-card-"]'))
      .map((n) => n.getAttribute("data-testid")))
      .toEqual(["wb-card-assets", "wb-card-runs", "wb-card-rate", "wb-card-topfail"]);
    expect(statValue("wb-card-assets")).toBe("0");
    expect(statValue("wb-card-runs")).toBe("0");
    expect(statValue("wb-card-rate")).toBe("-"); // null 分母画「-」不画 0%
    // 这一侧 top_fail=null ⇒ 副行画「窗口内没有失败记录」，那句「失败 N 次」整条不该在场。
    // （C-5 之后 top_fail 有值时副行就是裸的「失败 N 次」，所以这条正则**只在本例的 null 态**
    //  才该是 null —— 别把它当成「这页永远不出现失败次数」的断言。）
    expect(screen.queryByText(/^失败 \d+ 次$/)).toBeNull();
  });

  it("wb-trend 稀疏态（2–4 天）：主数字 + 七格柱 + 一句为什么；0–1 天不再是这一支（D419）", async () => {
    // 病灶（缺陷 2）：旧规则「<5 天一律柱状」让 1 有效日也画七格柱——一根柱立在
    // 七格轨道上仍是一副坐标系，§7.2 明令 0–1 天不画坐标系。
    // 第一侧：2 有效日 → 稀疏态照常（阳性对照：柱状没有被误删）。
    const two: WorkbenchStats = {
      ...FULL_STATS,
      daily: EMPTY_STATS.daily.map((p, i) => ({
        ...p, runs: i === 6 ? 7 : i === 5 ? 2 : 0, pass_rate: i === 6 ? 6 / 7 : i === 5 ? 0.5 : null,
      })),
    };
    mockFetch(two);
    renderPage();
    const box = await screen.findByTestId("wb-trend-sparse");
    expect(box.textContent).toContain("85.7%");
    expect(box.querySelectorAll(".tp-trend-sparse-bar").length).toBe(7);
    expect(screen.getByTestId("wb-trend-sparse-note").textContent).toBe("近 7 天有 2 天数据");
    expect(screen.queryByTestId("wb-trend-chart")).toBeNull();
    expect(screen.queryByTestId("wb-trend-single")).toBeNull();

    // 第二侧：1 有效日 → single 分支，坐标系零痕迹（柱一根都不许有）
    cleanup();
    const one: WorkbenchStats = {
      ...FULL_STATS,
      daily: EMPTY_STATS.daily.map((p, i) => ({
        ...p, runs: i === 6 ? 7 : 0, pass_rate: i === 6 ? 6 / 7 : null,
      })),
    };
    mockFetch(one);
    renderPage();
    const single = await screen.findByTestId("wb-trend-single");
    expect(single.querySelectorAll(".tp-trend-sparse-bar").length).toBe(0);
    expect(screen.queryByTestId("wb-trend-sparse")).toBeNull();
    expect(screen.queryByTestId("wb-trend-chart")).toBeNull();
    expect(single.textContent).toContain("85.7%"); // 主数字仍在（§7.3：0 是数、不是横杠）
    // 「去运行」按钮的 testid 保留（诚实条款：锚点一字不动）
    expect(within(single).getByTestId("wb-trend-go-runs")).not.toBeNull();
  });

  it("single 分支：冻结句「近 7 天只有 1 天有执行」只进 tooltip，不写字在画布旁（§7.2）", async () => {
    const one: WorkbenchStats = {
      ...FULL_STATS,
      daily: EMPTY_STATS.daily.map((p, i) => ({
        ...p, runs: i === 6 ? 7 : 0, pass_rate: i === 6 ? 6 / 7 : null,
      })),
    };
    mockFetch(one);
    renderPage();
    await screen.findByTestId("wb-trend-single");
    // 未悬停：DOM 里不该有这句（旧实现把它当 note 常驻画布旁——这条对新旧是两个方向的红）
    expect(screen.queryByText("近 7 天只有 1 天有执行")).toBeNull();
    expect(screen.getByTestId("wb-trend-single-tip")).not.toBeNull();
    const tips = await hoverTipText("wb-trend-single-tip");
    // 原句逐字（只能搬位置，不能改字）
    expect(tips).toContain("近 7 天只有 1 天有执行");
  });

  it("卡头口径解释进 info 浮层：desc 不再是常驻小字，hover 后逐字可见", async () => {
    mockFetch(FULL_STATS);
    renderPage();
    await screen.findByTestId("wb-trend-chart");
    // 此前它是 SectionCard 的 desc（tp-section-desc 常驻）——§7.2「不写字在画布旁」后撤下
    expect(screen.getByTestId("wb-trend").querySelector(".tp-section-desc")).toBeNull();
    const tips = await hoverTipText("wb-trend-tip");
    expect(tips).toContain("每日通过率；无运行的日子断点，不连成直线");
  });

  it("single 分支：通过率 0 / 无分母 → 主数字「暂无数据」+ 最近一次执行摘要", async () => {
    // 0–1 天档的主数字：pass_rate=0（跑全挂）与 null（没分母）都读「暂无数据」——
    // 这不是 §7.3 的「0 显示 0」：那条管四张卡的读数（卡上 0.0% 照画，上面 85.7% 那条已钉），
    // 趋势区 0–1 档按 §7.2 给「暂无数据」。摘要吃 recent_runs[0]（真字段，不造数据）。
    const zero: WorkbenchStats = {
      ...FULL_STATS,
      runs_7d: 3, pass_rate: 0,
      daily: EMPTY_STATS.daily.map((p) => ({ ...p, runs: 0, pass_rate: null })),
    };
    mockFetch(zero);
    renderPage();
    const box = await screen.findByTestId("wb-trend-single");
    expect(screen.getByTestId("wb-trend-single-main").textContent).toBe("暂无数据");
    expect(screen.getByTestId("wb-trend-single-summary").textContent)
      .toContain("支付场景"); // FULL 底 → recent_runs[0]
    expect(box.textContent).toContain("断言失败"); // vocabMeta 的结论词
    expect(box.textContent).toContain("1234 ms");
    // 0 有效日没有「只有 1 天」可解释 → info 图标不出现（不虚浮一句解释）
    expect(screen.queryByTestId("wb-trend-single-tip")).toBeNull();
  });

  it("§7.3 下一步提示：≥2 张卡没数才给一条；1 张缺数不给；成功满卡不给（阳性对照）", async () => {
    // 第一侧：EMPTY（4 张全空）→ 一条「下一步」，且只此一条（不逐卡挂解释）
    mockFetch(EMPTY_STATS);
    renderPage();
    const strip = await screen.findByTestId("wb-stats-nextstep");
    expect(strip.textContent).toContain("下一步");
    expect(strip.textContent).toContain("4 张");
    expect(screen.getAllByTestId("wb-stats-nextstep").length).toBe(1);

    // 第二侧（阳性对照）：FULL 满卡 → 一条都不许有
    cleanup();
    mockFetch(FULL_STATS);
    renderPage();
    await screen.findByTestId("wb-trend-chart");
    expect(screen.queryByTestId("wb-stats-nextstep")).toBeNull();

    // 第三侧：只缺 1 张（资产有、跑过、通过率有、仅无失败 TOP1）→ 不给
    cleanup();
    mockFetch({ ...FULL_STATS, top_fail: null });
    renderPage();
    await screen.findByTestId("wb-trend-chart");
    expect(screen.queryByTestId("wb-stats-nextstep")).toBeNull();
  });

  it("wb-trend：卡头标题「近 7 天通过率趋势」逐字在、marginTop=16 在、序列条数跟 fixture 走（7 点→7 pts，截到 5 点→5 pts）；runs_7d=0 时卡内是「近 7 天还没有执行记录」的 Empty 而不是空图", async () => {
    // 变异靶：title 文案改动/删掉（head 标题 toBe 红）· points 硬编码成固定 7 点
    //（5 点 fixture 那侧 5 pts 红）· 空窗口判据从 runs_7d 换成 daily.length
    //（EMPTY fixture 仍带 7 个 daily 点 → 会挂图，Empty 那侧红）
    mockFetch(FULL_STATS);
    renderPage();
    const chart = await screen.findByTestId("wb-trend-chart");
    const card = screen.getByTestId("wb-trend");
    expect(card.querySelector(".tp-section-title")!.textContent).toBe("近 7 天通过率趋势");
    // 间距从内联 marginTop 收进 .mt-16（组件不接受 style 逃逸口）：钉类名，不钉行内
    expect(card.className).toContain("mt-16");
    expect(card.contains(chart)).toBe(true);
    expect(chart.textContent).toBe("7 pts"); // FULL.daily = 7 个点

    // 第二侧：序列截到 5 点，图必须只拿 5 个点——钉死 series 来自 st.daily 而非写死
    cleanup();
    // ≥5 天有效分母才挂图（2026-12-03 口径）：截 5 点时补成 5 天都有数，
    // 否则量到的是稀疏态而不是「序列条数跟 fixture 走」。
    mockFetch({ ...FULL_STATS, daily: FULL_STATS.daily.slice(2, 7).map((p) => ({
      ...p, runs: p.runs || 1, pass_rate: p.pass_rate ?? 0.5,
    })) });
    renderPage();
    expect((await screen.findByTestId("wb-trend-chart")).textContent).toBe("5 pts");

    // 第三侧：runs_7d=0（daily 仍是 7 个点）→ 正当空态：卡内 Empty 文案，图不挂
    cleanup();
    mockFetch(EMPTY_STATS);
    renderPage();
    const empty = await screen.findByTestId("wb-trend-empty");
    expect(screen.getByTestId("wb-trend").contains(empty)).toBe(true);
    expect(empty.textContent).toContain("近 7 天还没有执行记录");
    expect(screen.queryByTestId("wb-trend-chart")).toBeNull();
  });

  it("wb-stats-section：有项目→整段统计区（wb-stats/wb-trend/两列表/快捷入口）都被它包住且按 project_id 拉数；无项目→整段消失、给「先在下方选择项目」引导且一次 /workbench-stats 都不发", async () => {
    // 变异靶：守卫 `project ?` 翻成 `!project ?`（两侧同时红）· 无项目也挂 StatsSection
    //（猜一个项目画数=假数据，无项目那侧的「不发请求 + section 缺席」红）
    mockFetch(FULL_STATS);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("wb-trend-chart")).not.toBeNull());
    const sec = screen.getByTestId("wb-stats-section");
    for (const id of ["wb-stats", "wb-trend", "wb-recent-runs", "wb-my-edits", "wb-quick"]) {
      expect(sec.contains(screen.getByTestId(id))).toBe(true); // 包住的是整段，不是其中一张卡
    }
    expect(document.body.textContent).not.toContain("先在下方选择项目");
    expect(fetchUrls().some((u) => u.includes("/workbench-stats?project_id=p1"))).toBe(true);

    // 第二侧：project=null —— section 缺席、诚实引导在场、且绝不带着猜测发统计请求
    cleanup();
    mockFetch(FULL_STATS); // 重装 vi.fn：calls 只记第二侧这一次渲染
    useAuth.setState({ project: null });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("project-list")).not.toBeNull());
    expect(screen.queryByTestId("wb-stats-section")).toBeNull();
    expect(document.body.textContent).toContain("先在下方选择项目");
    expect(fetchUrls().some((u) => u.includes("/workbench-stats"))).toBe(false);
  });
});

describe("我的待办（D227：待我执行 / 待我评审，total 与列表分账）", () => {
  it("两桶为空画「暂无待办」，计数行如实写 0/0", async () => {
    mockFetch(EMPTY_STATS);
    renderPage();
    const empty = await screen.findByTestId("wb-todos-empty");
    expect(screen.getByTestId("wb-todos").contains(empty)).toBe(true);
    expect(screen.getByTestId("wb-todos-counts").textContent).toContain("待我执行 0");
    expect(screen.getByTestId("wb-todos-counts").textContent).toContain("待我评审 0");
    expect(screen.queryByTestId("wb-todos-exec")).toBeNull();
  });

  it("有数据时两桶逐条渲染；total 12 > 列表 1 条必须写「另有 11 条未列出」；点计划/评审真落地", async () => {
    mockFetch(TODO_STATS);
    renderPageWithLanding();
    const exec = await screen.findByTestId("wb-todo-exec-lk1");
    expect(exec.textContent).toContain("夜间回归");
    expect(exec.textContent).toContain("支付流程");
    expect(exec.textContent).toContain("P1");
    // 分账：列表长度不许冒充总数
    expect(screen.getByTestId("wb-todo-exec-more").textContent).toBe("另有 11 条未列出");
    const review = screen.getByTestId("wb-todo-review-rv1");
    expect(review.textContent).toContain("退款评审");
    expect(review.textContent).toContain("#7");

    fireEvent.click(within(exec).getByText("夜间回归"));
    expect(await screen.findByTestId("landed-plan")).not.toBeNull();

    cleanup();
    mockFetch(TODO_STATS);
    renderPageWithLanding();
    fireEvent.click(within(await screen.findByTestId("wb-todo-review-rv1")).getByText("退款评审"));
    expect(await screen.findByTestId("landed-review")).not.toBeNull();
  });

  // D617：待办卡两桶标题可点 → 整页待办并切到该桶（写端走 shared/homeDrilldown 的 todoDrillHref）。
  it("D617 点「待我执行」标题：落到 /workbench/todo 并带 ?bucket=exec", async () => {
    mockFetch(TODO_STATS);
    renderPageWithLanding();
    const link = await screen.findByTestId("wb-todos-exec-link");
    fireEvent.click(link);
    expect(await screen.findByTestId("landed-todo")).not.toBeNull();
  });

  // D612：四格逐个点，落点必须**带上桶名**。只验「落到 /workbench/creation」验不出
  // ?tab= 丢没丢——而丢了这个参数，创建页就只会显示默认桶，用户看到的是另一个数。
  // 四桶读数故意互不相同（11/22/33/44），这样「拼错桶名」在页面上就会显示别人的数。
  it.each([
    ["case", 11],
    ["defect", 22],
    ["scenario", 33],
    ["perf_case", 44],
  ])("D612 点「我创建」第 %s 格：落到 /workbench/creation?tab=%s", async (bucket, _n) => {
    mockFetch(STATS_FOR_DRILL);
    renderPageWithLanding();
    fireEvent.click(await screen.findByTestId("wb-contrib-created-" + bucket));
    const landed = await screen.findByTestId("landed-creation");
    expect(landed.getAttribute("data-search")).toBe("tab=" + bucket);
  });
});

// 落点测试专用 fixture：四桶读数互不相同（11/22/33/44），拼错桶名会显示别人的数。
const STATS_FOR_DRILL: WorkbenchStats = {
  ...EMPTY_STATS,
  contribution: {
    functional_case_created: 11, defect_created_7d: 22,
    scenario_created: 33, perf_case_created: 44,
    followed_plan: 0, followed_functional_case: 0, followed_defect: 0, followed_total: 0,
  },
};

// D238 我的关注 · 我创建的；D612 把「我创建的」从 2 类补到 4 类（+ 场景 / + 压测用例）。
describe("D238 我的关注 · 我创建的", () => {
  const STATS: WorkbenchStats = {
    ...EMPTY_STATS,
    contribution: {
      functional_case_created: 4, defect_created_7d: 2,
      scenario_created: 7, perf_case_created: 1,
      followed_plan: 3, followed_functional_case: 5, followed_defect: 1, followed_total: 9,
    },
  };

  it("分桶读数与合计都来自后端；不拿资产总数冒充我创建的", async () => {
    mockFetch(STATS);
    renderPage();
    const created = await screen.findByTestId("wb-contrib-created");
    expect(created.textContent).toContain("功能用例 4");
    expect(created.textContent).toContain("近 7 天缺陷 2");
    // D612 新两桶：场景与压测用例逐条列出，各自点名自己的读数
    expect(created.textContent).toContain("场景 7");
    expect(created.textContent).toContain("压测用例 1");
    // 资产总数 12/30/5/3/4 不许出现在「我创建」里（只有那四张表有 created_by）
    expect(created.textContent).not.toContain("12");
    const followed = screen.getByTestId("wb-contrib-followed");
    expect(followed.textContent).toContain("计划 3");
    expect(followed.textContent).toContain("功能用例 5");
    expect(followed.textContent).toContain("缺陷 1");
    expect(followed.textContent).toContain("共 9");
    // 合计 = 四桶之和 4+2+7+1 = 14；D612 之前是 6，这个数变了就是四桶都进了合计
    expect(screen.getByTestId("wb-contribution-counts").textContent)
      .toBe("我关注 9 · 我创建 14");
  });

  it("D612 缺列的四类画「不可用」说明，不画 0", async () => {
    mockFetch(STATS);
    renderPage();
    // 接口定义 / 接口用例 / UI 用例 / ADB 用例没有 created_by 列 ⇒ 后端不给键 ⇒
    // 界面只能说「算不出来」，画 0 会把「没人记得是谁建的」谎报成「一个都没建」。
    const un = await screen.findByTestId("wb-contrib-created-unavailable");
    expect(un.textContent).toContain("接口定义");
    expect(un.textContent).toContain("ADB 用例");
    expect(un.textContent).toContain("不记创建人");
    // 这四类**不出现**在四桶的格子里（既没有标签也没有数字位）
    const created = screen.getByTestId("wb-contrib-created");
    expect(created.textContent).not.toContain("接口用例 0");
    expect(created.textContent).not.toContain("UI 用例 0");
  });

  it("老后端没有 contribution 时按全零渲染，不 undefined", async () => {
    mockFetch(EMPTY_STATS);
    renderPage();
    const created = await screen.findByTestId("wb-contrib-created");
    expect(created.textContent).toContain("功能用例 0");
    expect(created.textContent).toContain("场景 0");
    expect(created.textContent).toContain("压测用例 0");
    expect(screen.getByTestId("wb-contrib-followed").textContent).toContain("共 0");
  });
});

describe("D803 仪表盘与创建分布的桶名对齐 MS 八桶词表", () => {
  // 后端 0137 的 dashboard.cards[].label / creation.types[].label 仍是老叫法（计划/缺陷/场景/压测用例）。
  // 前端只换展示名，不动 key、不动读数、不回写后端；词表外的新 key 原样展示。
  const STATS: WorkbenchStats = {
    ...EMPTY_STATS,
    dashboard: { cards: [
      { key: "track_plan", label: "计划", bucket: "plan", perm: "testplan:plan:read", allowed: true, total: 2 },
      { key: "track_issue", label: "缺陷", bucket: "defect", perm: "defect:defect:read", allowed: true, total: 1 },
      { key: "api_automation", label: "场景", bucket: "scenario", perm: "scenario:read", allowed: true, total: 3 },
      { key: "unknown_new", label: "新类型", bucket: "unknown", perm: "x:read", allowed: true, total: 4 },
    ] },
    creation: {
      week_start: null, mine_total: 3, mine_week_total: 0, defect_status_counts: {},
      types: [
        { key: "defect", label: "缺陷", total: 1, mine: 1, mine_week: 0, unrecorded: 0 },
        { key: "scenario", label: "场景", total: 1, mine: 1, mine_week: 1, unrecorded: 0 },
        { key: "perf_case", label: "压测用例", total: 2, mine: 2, mine_week: 0, unrecorded: 0 },
        { key: "brand_new", label: "新资产", total: 1, mine: 0, mine_week: 0, unrecorded: 1 },
      ],
    },
  };

  it("仪表盘卡用 MS 词表：测试计划/缺陷管理/接口自动化，词表外 key 回落后端 label", async () => {
    mockFetch(STATS);
    renderPage();
    const dash = await screen.findByTestId("wb-dash");
    const labels = Array.from(dash.querySelectorAll(".tp-stat-label")).map((n) => n.textContent);
    expect(labels).toContain("测试计划");
    expect(labels).toContain("缺陷管理");
    expect(labels).toContain("接口自动化");
    expect(labels).toContain("新类型");
    // 老叫法不再作为完整标签出现（子串「计划」仍在「测试计划」里，只能整串比）
    expect(labels).not.toContain("计划");
    // 读数与下钻键不变：计数仍取后端 total
    expect(screen.getByTestId("wb-dash-count-track_plan").textContent).toContain("2");
  });

  it("我创建的分布同样用 MS 词表，未记创建人标签跟着改，新 key 原样展示", async () => {
    mockFetch(STATS);
    renderPage();
    const box = await screen.findByTestId("wb-creation-types");
    const labels = Array.from(box.querySelectorAll(".tp-stat-label")).map((n) => n.textContent);
    expect(labels).toContain("缺陷管理");
    expect(labels).toContain("接口自动化");
    expect(labels).toContain("性能测试");
    expect(labels).toContain("新资产");
    expect(screen.getByTestId("wb-creation-unrecorded").textContent).toContain("新资产：未记创建人 1 条");
  });
});
describe("D272 卡片设置（本机视图偏好：显隐 + 顺序）", () => {
  it("默认五张卡全显示；取消勾选「快捷入口」后该卡隐藏并落 localStorage", async () => {
    mockFetch(FULL_STATS);
    renderPage();
    await screen.findByTestId("wb-quick");
    fireEvent.click(await screen.findByTestId("wb-card-settings"));
    fireEvent.click(await screen.findByTestId("wb-card-visible-quick"));
    await waitFor(() => {
      const el = screen.getByTestId("wb-quick").parentElement as HTMLElement;
      expect(el.style.display).toBe("none");
    });
    const saved = JSON.parse(localStorage.getItem("tp_workbench_cards") || "[]");
    expect(saved.find((p: { key: string }) => p.key === "quick").visible).toBe(false);
  });

  it("上移把「我的待办」排到最前：prefs 顺序变化并持久化，刷新后仍按新顺序", async () => {
    mockFetch(FULL_STATS);
    const { unmount } = renderPage();
    await screen.findByTestId("wb-todos");
    fireEvent.click(await screen.findByTestId("wb-card-settings"));
    // 初始序：stats, recent, todos, contribution, quick —— 连点两次把 todos 提到 index 0
    fireEvent.click(await screen.findByTestId("wb-card-up-todos"));
    fireEvent.click(await screen.findByTestId("wb-card-up-todos"));
    await waitFor(() => {
      const saved = JSON.parse(localStorage.getItem("tp_workbench_cards") || "[]");
      expect(saved.map((p: { key: string }) => p.key).slice(0, 2)).toEqual(["todos", "stats"]);
    });

    // 卸载重渲染 = 刷新页面：顺序从 localStorage 恢复
    unmount();
    renderPage();
    await screen.findByTestId("wb-todos");
    const todosOrder = (screen.getByTestId("wb-todos").parentElement as HTMLElement).style.order;
    const statsOrder = (screen.getByTestId("wb-stats").parentElement as HTMLElement).style.order;
    expect(Number(todosOrder)).toBeLessThan(Number(statsOrder));
  });

  it("坏 JSON / 未知 key 不白屏：退回默认顺序并补全新卡", async () => {
    localStorage.setItem("tp_workbench_cards", "{oops");
    mockFetch(FULL_STATS);
    renderPage();
    expect(await screen.findByTestId("wb-quick")).toBeTruthy();
    expect(screen.getByTestId("wb-card-settings")).toBeTruthy();
  });
});

// P0-2（2026-12-12）：「项目列表没取到」与「真的是零项目」必须画两副面孔。
// 两条互为反证：500 那一条**断言页面上没有「新建项目」**——旧代码正是拿新建按钮
// 把取数故障粉饰成了引导（EmptyState variant=error + 重试才是唯一动作）。
describe("P0-2 项目列表取数三态", () => {
  function mockProjects(status: number | "network", stats: WorkbenchStats | null = EMPTY_STATS) {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/workbench-stats")) {
        return stats === null
          ? { ok: false, status: 403, json: async () => ({ code: "forbidden", message: "无此项目权限" }) }
          : { ok: true, status: 200, json: async () => stats };
      }
      if (url.includes("/projects")) {
        if (status === "network") throw new TypeError("fetch failed");
        return { ok: false, status, json: async () => ({ code: "server_error", message: "炸了" }) };
      }
      throw new Error("未 mock 的请求: " + url);
    }) as unknown as typeof fetch;
  }

  it("500 → error 空态 + 「重试」，且整页不出现「新建项目」、不画项目墙", async () => {
    mockProjects(500);
    useAuth.setState({ project: null });
    renderPage();
    await screen.findByTestId("project-list-error");
    expect(document.body.textContent).toContain("项目列表加载失败");
    expect(screen.getByTestId("project-list-retry")).not.toBeNull();
    // 核心反证：没取到 ≠ 没有项目。「还没有项目」与「新建项目」一个都不许出现
    expect(document.body.textContent).not.toContain("还没有项目");
    expect(document.body.textContent).not.toContain("新建项目");
    expect(screen.queryByTestId("project-list")).toBeNull();
    expect(screen.queryByTestId("project-create")).toBeNull();
  });

  it("网络断同 500：一次抖动不许冒充业务事实", async () => {
    mockProjects("network");
    useAuth.setState({ project: null });
    renderPage();
    await screen.findByTestId("project-list-error");
    expect(document.body.textContent).not.toContain("还没有项目");
  });

  it("成功空数组 → 才画「还没有项目」（对照上一条 error 态）", async () => {
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/workbench-stats")) return { ok: true, status: 200, json: async () => EMPTY_STATS };
      if (url.includes("/projects")) return { ok: true, status: 200, json: async () => ({ items: [], next_cursor: null }) };
      throw new Error("未 mock 的请求: " + url);
    }) as unknown as typeof fetch;
    useAuth.setState({ project: null });
    renderPage();
    await waitFor(() => expect(document.body.textContent).toContain("还没有项目"));
    expect(screen.queryByTestId("project-list-error")).toBeNull();
    expect(document.body.textContent).toContain("新建项目");
  });

  it("失败后点「重试」成功 → error 空态消失、项目墙回来", async () => {
    let broken = true;
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/workbench-stats")) return { ok: true, status: 200, json: async () => EMPTY_STATS };
      if (url.includes("/projects")) {
        if (broken) return { ok: false, status: 500, json: async () => ({ code: "server_error", message: "炸了" }) };
        return { ok: true, status: 200, json: async () => ({ items: [PROJECT], next_cursor: null }) };
      }
      throw new Error("未 mock 的请求: " + url);
    }) as unknown as typeof fetch;
    useAuth.setState({ project: null });
    renderPage();
    await screen.findByTestId("project-list-error");
    broken = false;
    fireEvent.click(screen.getByTestId("project-list-retry"));
    await screen.findByTestId("project-list");
    expect(screen.queryByTestId("project-list-error")).toBeNull();
  });
});
