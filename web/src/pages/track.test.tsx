// 测试管理首页统计（D388 三条 + G13 八条只读 slice / MS TrackController 只读投影面）：消费链 DOM 腿。
// 钉的是「后端 slice 被前端派发」那一段——断言 URL 带 project_id 与各端点、
// 缺权限位时画说明条（不拿 0 冒充实测值）、请求失败时画「未加载」且不拖垮整页、
// 率类卡分母口径写进正文、分母 0 画「—」不画 0%、空态文案。不钉 antd 像素。
// 形状照 analysis.test.tsx（fetch 桩 + useAuth.setState + testid 断言）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import TrackPage from "./track";
import { useAuth } from "../auth/store";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

const calls: { url: string; method: string }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function okBug() {
  return { state: { ok: true }, total: 12, unclosed: 5,
    residual_rate: 5 / 12,
    by_status: { open: 3, "in-progress": 2 },
    statuses: ["open", "in-progress"], this_week: 2, note: "项目全域" };
}
function okRel() {
  return { state: { ok: true },
    buckets: [{ type: "api_case", label: "接口用例", count: 40 },
              { type: "scenario", label: "场景用例", count: 8 },
              { type: "perf_case", label: "性能用例", count: 3 },
              { type: "ui_case", label: "UI 场景", count: 1 }],
    undisplayed: [], note: "内部 6 类 · 显 4 类" };
}
function okFail() {
  return { state: { ok: true }, total: 1,
    items: [{ id: "lc1", subject_type: "api_case", subject_name: "下单失败", plan_name: "回归一期" }],
    note: "失败判定走 FAILING_STATUSES 尺" };
}

// ── G13 八条新 slice 的默认桩（字段形状以后端 schemas.py 为准）──
function okPrio() {
  return { state: { ok: true },
    buckets: [{ level: "P0", count: 3 }, { level: "P1", count: 7 },
              { level: "P2", count: 20 }, { level: "P3", count: 1 }],
    out_of_vocab: [], total: 31, note: "本仓四档 P0–P3" };
}
function okCov() {
  return { state: { ok: true }, case_total: 20, covered: 5, rate: 0.25, note: "分母口径" };
}
function okOwn() {
  return { state: { ok: true }, total: 12, other_count: 2,
    items: [{ user_id: "u1", name: "张三", count: 7 }, { user_id: null, name: "", count: 3 }],
    note: "TOP 段 + 长尾" };
}
function okRrate() {
  return { state: { ok: true }, total: 8, reviewed: 6, pending: 2, rate: 0.75, note: "分母＝进入评审的行" };
}
function okMrev() {
  return { state: { ok: true }, review_count: 2, case_count: 5, note: "per-user" };
}
function okPas() {
  return { state: { ok: true }, plan_total: 4, plan_with_report: 3, total: 40,
    passed: 30, failed: 6, rate: 0.75, note: "最近一次快照" };
}
function okFtop() {
  return { state: { ok: true }, exec_total: 9, subject_total: 3,
    items: [{ subject_type: "api_case", subject_id: "a1", subject_name: "下单接口", fail_count: 5 },
            { subject_type: "perf_case", subject_id: "p1", subject_name: "压测甲", fail_count: 4 }],
    note: "历史累计不含 debug" };
}
function okSch() {
  return { state: { ok: true }, enabled_total: 3,
    items: [{ id: "t1", name: "夜间回归", subject_type: "plan", cron: "0 2 * * *",
              last_fired_at: "2026-12-07T18:00:00+00:00", last_ok: true, consecutive_failures: 0 },
            { id: "t2", name: "从没跑的", subject_type: "scenario", cron: "0 3 * * *",
              last_fired_at: null, last_ok: null, consecutive_failures: 0 }],
    note: "无运行中瞬时态" };
}

function stubFetch(extra: Record<string, unknown> = {}) {
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    calls.push({ url, method });
    if (url.includes("/track/bug")) return resp(200, extra.bug ?? okBug());
    if (url.includes("/track/relevance")) return resp(200, extra.rel ?? okRel());
    if (url.includes("/track/failed-cases")) return resp(200, extra.fail ?? okFail());
    if (url.includes("/track/priority")) return resp(200, extra.prio ?? okPrio());
    if (url.includes("/track/coverage")) return resp(200, extra.cov ?? okCov());
    if (url.includes("/track/owner")) return resp(200, extra.own ?? okOwn());
    if (url.includes("/track/review-rate")) return resp(200, extra.rrate ?? okRrate());
    if (url.includes("/track/my-review")) return resp(200, extra.mrev ?? okMrev());
    if (url.includes("/track/pass-rate")) return resp(200, extra.pas ?? okPas());
    if (url.includes("/track/failed-top")) return resp(200, extra.ftop ?? okFtop());
    if (url.includes("/track/schedules")) return resp(200, extra.sch ?? okSch());
    return resp(200, {});
  }) as unknown as typeof fetch;
}

/** 让某一条 slice 的请求直接失败（HTTP 500 → silent 请求 reject）。 */
function failUrl(fragment: string) {
  const base = global.fetch;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, method: (init?.method ?? "GET").toUpperCase() });
    if (url.includes(fragment)) return resp(500, { code: "server_error", message: "boom" });
    return (base as typeof fetch)(input, init);
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function renderPage(): void {
  render(<MemoryRouter><TrackPage /></MemoryRouter>);
}

describe("测试管理首页统计消费链", () => {
  it("三条 slice 都按当前项目取数（URL 带 project_id=p1 + 三端点）", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-bug-total")).toBeTruthy());
    await waitFor(() => {
      const urls = calls.map((c) => c.url);
      expect(urls.some((u) => u.includes("/track/bug") && u.includes("project_id=p1"))).toBe(true);
      expect(urls.some((u) => u.includes("/track/relevance") && u.includes("project_id=p1"))).toBe(true);
      expect(urls.some((u) => u.includes("/track/failed-cases") && u.includes("project_id=p1"))).toBe(true);
    });
  });

  it("三条 slice 正常渲染：缺陷概览 / 四类关联 / 失败态清单", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-bug-total")).toBeTruthy());
    expect(screen.getByTestId("tk-bug-total").textContent).toContain("12");
    // 遗留率＝5/12≈41.7%（rateText 一位小数百分比；testid tk-bug-residual）
    expect(screen.getByTestId("tk-bug-residual").textContent).toContain("41.7");
    await waitFor(() => expect(screen.getByTestId("tk-relevance-api_case")).toBeTruthy());
    expect(screen.getByTestId("tk-relevance-api_case").textContent).toContain("40");
    await waitFor(() => expect(screen.getByTestId("tk-failed-table")).toBeTruthy());
    expect(screen.getByTestId("tk-failed-type-api_case").textContent).toContain("api_case");
  });

  it("缺内容权限位：后端 state.ok=false 回点名文案，不画 0", async () => {
    stubFetch({
      bug: { state: { ok: false, reason: "no_perm", detail: "缺 defect:defect:read" } },
      rel: okRel(), fail: okFail(),
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-bug-degrade")).toBeTruthy());
    expect(screen.getByTestId("tk-bug-degrade").textContent).toContain("defect:defect:read");
    // 另一段正常仍画
    await waitFor(() => expect(screen.getByTestId("tk-relevance-api_case")).toBeTruthy());
  });

  it("没有 track:read 进门位：不请求三条，画一句无权限说明", async () => {
    useAuth.setState({
      user: { id: "u2", account: "b", name: "李四", email: null, is_system_admin: false, status: "active" },
      project: { ...PROJECT, my_role: "PROJECT_MEMBER", my_perms: ["defect:defect:read"] }, ready: true,
    });
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("track-no-gate")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("track-no-gate-body")).toBeTruthy());
    expect(calls.filter((c) => c.url.includes("/track/")).length).toBe(0);
  });

  it("四类关联：内部 6 类里显 4 类，undisplayed 如实回显不假装", async () => {
    stubFetch({
      rel: { state: { ok: true },
        buckets: [{ type: "api_case", label: "接口用例", count: 5 },
                  { type: "scenario", label: "场景用例", count: 2 },
                  { type: "perf_case", label: "性能用例", count: 1 },
                  { type: "ui_case", label: "UI 场景", count: 0 }],
        undisplayed: ["functional_case", "adb_case"], note: "x" },
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-relevance-api_case")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("tk-relevance-undisp")).toBeTruthy());
    expect(screen.getByTestId("tk-relevance-undisp").textContent)
      .toContain("functional_case / adb_case");
  });

  it("空态：无关联用例 / 无失败用例都画诚实空态（不画 0）", async () => {
    // rel 的桩用**真后端形状**：4 张卡恒出、count 全 0（TRACK_DISPLAY_TYPES）。
    // 早前这里写成 buckets: [] ——那是契约想当然，页面照它写的 `buckets.length === 0`
    // 判空在真库里永不成立，e2e 实测抓到空态是死代码。桩必须照 schemas 写。
    stubFetch({
      rel: { state: { ok: true },
        buckets: [{ type: "api_case", label: "接口用例", count: 0 },
                  { type: "scenario", label: "场景用例", count: 0 },
                  { type: "perf_case", label: "性能用例", count: 0 },
                  { type: "ui_case", label: "UI 场景", count: 0 }],
        undisplayed: [], note: "x" },
      fail: { state: { ok: true }, total: 0, items: [], note: "x" },
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-relevance-empty")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("tk-failed-empty")).toBeTruthy());
  });

  it("空态反向腿：4 张卡全 0 但隐藏类有数 ⇒ 不画空态（undisplayed 也是数）", async () => {
    stubFetch({
      rel: { state: { ok: true },
        buckets: [{ type: "api_case", label: "接口用例", count: 0 },
                  { type: "scenario", label: "场景用例", count: 0 },
                  { type: "perf_case", label: "性能用例", count: 0 },
                  { type: "ui_case", label: "UI 场景", count: 0 }],
        undisplayed: ["functional_case"], note: "x" },
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-relevance-undisp")).toBeTruthy());
    expect(screen.queryByTestId("tk-relevance-empty")).toBeNull();
  });

  // ══ G13 八条新 slice ══

  it("G13：八条新端点都按当前项目取数", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-prio-P0")).toBeTruthy());
    const urls = calls.map((c) => c.url);
    for (const p of ["priority", "coverage", "owner", "review-rate",
                     "my-review", "pass-rate", "failed-top", "schedules"]) {
      expect(urls.some((u) => u.includes("/track/" + p) && u.includes("project_id=p1"))).toBe(true);
    }
  });

  it("G13：等级四档如实 + 词表外如实回显；覆盖/评审/通过率正常出数", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-prio-P3")).toBeTruthy());
    expect(screen.getByTestId("tk-prio-P0").textContent).toContain("3");
    expect(screen.getByTestId("tk-prio-total").textContent).toContain("31");
    await waitFor(() => expect(screen.getByTestId("tk-coverage-rate").textContent).toContain("25.0"));
    expect(screen.getByTestId("tk-coverage-denom").textContent).toContain("未回收功能用例 20 条");
    await waitFor(() => expect(screen.getByTestId("tk-review-rate").textContent).toContain("75.0"));
    // 分母口径必须进正文（D10：不藏 tooltip）
    expect(screen.getByTestId("tk-review-denom").textContent).toContain("进入评审的用例行 8 条");
    expect(screen.getByTestId("tk-review-denom").textContent).toContain("不是用例全集");
    await waitFor(() => expect(screen.getByTestId("tk-pass-rate").textContent).toContain("75.0"));
    expect(screen.getByTestId("tk-pass-denom").textContent).toContain("3/4");
    await waitFor(() => expect(screen.getByTestId("tk-myreview-count").textContent).toContain("2"));
    await waitFor(() => expect(screen.getByTestId("tk-ftop-table")).toBeTruthy());
    expect(screen.getByTestId("tk-ftop-total").textContent).toContain("9 次");
    await waitFor(() => expect(screen.getByTestId("tk-schedule-table")).toBeTruthy());
    expect(screen.getByTestId("tk-schedule-ok-t1").textContent).toContain("成");
    expect(screen.getByTestId("tk-schedule-ok-t2").textContent).toContain("从没触发");
  });

  it("G13：率类分母 0 → 画「—」并说明没有分母（不是 0%）", async () => {
    stubFetch({
      cov: { state: { ok: true }, case_total: 0, covered: 0, rate: null, note: "x" },
      rrate: { state: { ok: true }, total: 0, reviewed: 0, pending: 0, rate: null, note: "x" },
      pas: { state: { ok: true }, plan_total: 2, plan_with_report: 0, total: 0,
             passed: 0, failed: 0, rate: null, note: "x" },
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-coverage-rate")).toBeTruthy());
    expect(screen.getByTestId("tk-coverage-rate").textContent).toContain("—");
    expect(screen.getByTestId("tk-coverage-rate").textContent).not.toContain("0.0");
    expect(screen.getByTestId("tk-coverage-denom").textContent).toContain("不代表 0%");
    expect(screen.getByTestId("tk-review-rate").textContent).toContain("—");
    expect(screen.getByTestId("tk-pass-rate").textContent).toContain("—");
    expect(screen.getByTestId("tk-pass-denom").textContent).toContain("没生成过报告的计划不进分母");
  });

  it("G13：一块卡的 slice 请求失败 → 只那块画「未加载…不代表 0」，其余卡照画", async () => {
    stubFetch();
    failUrl("/track/owner");
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-owner-degrade")).toBeTruthy());
    expect(screen.getByTestId("tk-owner-degrade").textContent)
      .toContain("未加载（本次请求失败）——以上不代表 0");
    // 兄弟卡不受影响
    await waitFor(() => expect(screen.getByTestId("tk-coverage-rate")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("tk-prio-P0")).toBeTruthy());
  });

  it("G13：后端逐段点名 → 对应卡画 detail，别的卡不降级", async () => {
    stubFetch({
      sch: { state: { ok: false, reason: "no_perm", detail: "缺 schedule:task:read" },
             items: [], enabled_total: 0, note: "x" },
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-schedule-degrade")).toBeTruthy());
    expect(screen.getByTestId("tk-schedule-degrade").textContent).toContain("schedule:task:read");
    await waitFor(() => expect(screen.getByTestId("tk-ftop-table")).toBeTruthy());
  });

  it("G13：没进门位时八条新端点也一条不打", async () => {
    useAuth.setState({
      user: { id: "u2", account: "b", name: "李四", email: null, is_system_admin: false, status: "active" },
      project: { ...PROJECT, my_role: "PROJECT_MEMBER", my_perms: ["defect:defect:read"] }, ready: true,
    });
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("track-no-gate-body")).toBeTruthy());
    expect(calls.filter((c) => c.url.includes("/track/")).length).toBe(0);
  });

  it("G13：空态卡（无失败执行记录 / 没有启用中任务）画诚实空态", async () => {
    stubFetch({
      ftop: { state: { ok: true }, items: [], exec_total: 0, subject_total: 0, note: "x" },
      sch: { state: { ok: true }, items: [], enabled_total: 0, note: "x" },
    });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-ftop-empty")).toBeTruthy());
    await waitFor(() => expect(screen.getByTestId("tk-schedule-empty")).toBeTruthy());
  });

  it("D1142 首页卡片顺序对齐 MS：四卡 → 失败 TOP10 → 用例评审 → 定时任务 → 本地扩展卡", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-ftop-table")).toBeTruthy());
    // MS 线上 #/track/home 从上到下的顺序（四卡 2×2、全宽三卡）；本地 G13 的六张摘要卡
    // 一条不删，统一排在 MS 七卡之后（顺序与改动前一致）。
    const msOrder = ["tk-prio", "tk-relevance", "tk-bug", "tk-owner",
      "tk-ftop", "tk-reviewlist", "tk-schedule"];
    const localExtra = ["tk-failed", "tk-coverage", "tk-review", "tk-myreview", "tk-maint", "tk-pass"];
    for (const id of [...msOrder, ...localExtra]) expect(screen.getByTestId(id)).toBeTruthy();
    const order = [...msOrder, ...localExtra].map((id) => screen.getByTestId(id));
    for (let i = 1; i < order.length; i++) {
      // 前一个节点必须在后一个之前（DOM 文档序），JSX 重排不能靠 CSS order 冒充
      expect(order[i - 1].compareDocumentPosition(order[i]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    }
    // 顶部四卡两两同一行：antd Col 的 lg=12 在 jsdom 里仍是原样声明
    for (const id of ["tk-prio", "tk-relevance", "tk-bug", "tk-owner"]) {
      const col = screen.getByTestId(id).closest(".ant-col");
      expect(col?.className).toContain("ant-col-lg-12");
    }
    // 全宽三卡是 span=24
    for (const id of ["tk-ftop", "tk-reviewlist", "tk-schedule"]) {
      const col = screen.getByTestId(id).closest(".ant-col");
      expect(col?.className).toContain("ant-col-24");
    }
  });
});

describe("D1134 缺陷指标条容器查询换行", () => {
  it("指标条外面套 tp-bugstrip 容器；条本身仍是原 tp-statstrip，四个值/单位不丢", async () => {
    stubFetch();
    renderPage();
    await waitFor(() => expect(screen.getByTestId("tk-bug-residual")).toBeTruthy());
    const strip = screen.getByTestId("tk-bug-strip");
    expect(strip.className).toBe("tp-statstrip");
    expect(strip.parentElement?.className).toBe("tp-bugstrip");
    expect(strip.querySelectorAll(".tp-stat-valuerow").length).toBe(4);
    const residual = screen.getByTestId("tk-bug-residual");
    expect(residual.textContent).toContain("41.7");
    expect(residual.textContent).toContain("%");
    // 4 个值都在同一张条里，不因换行丢数
    for (const id of ["tk-bug-total", "tk-bug-unclosed", "tk-bug-residual", "tk-bug-week"]) {
      expect(screen.getByTestId(id)).toBeTruthy();
    }
  });

  it("styles.css：tp-bugstrip 是 inline-size 容器；≤419 才退 2 列并去掉内 padding / 竖线（D1134 实测推导）", () => {
    const css = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "styles.css"), "utf8");
    expect(css).toContain(".tp-bugstrip { container-type: inline-size; }");
    expect(css).toMatch(/@container \(max-width: 419px\) \{[\s\S]*?\.tp-bugstrip \.tp-statstrip \{\s*grid-auto-flow: row;\s*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);\s*row-gap: var\(--tp-gap-md\);/);
    // 换行档去内 padding、去竖线，与 tp-statstrip--wrap 同一口径
    expect(css).toMatch(/\.tp-bugstrip \.tp-statstrip > \* \{ padding-inline: 0; \}/);
    expect(css).toMatch(/\.tp-bugstrip \.tp-statstrip > \* \+ \* \{ border-inline-start: 0; \}/);
    // 宽档原样：通用 .tp-statstrip 仍是一行竖线版式（不能被 D1134 改掉）
    expect(css).toContain(".tp-statstrip { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); }");
  });
});
