// 计划状态卡（pages/planDetail/statusCard.tsx）——本组件此前零测试（债单 ① 第 3 名，17 个 testid）。
//
// 这张卡是「后端唯一算式」口径最集中的地方：两个率、八个计数、误报/取消各占一格，
// 外加一条「页面零除法」的说明。测试钉的是它吃 status 的诚实口径：
//  · data-rate 挂的是后端原值（0.6667），百分数只由 ratePct/PassRing 算一次；
//    naive passed/total 复算出来的百分数必须对不上（夹具故意不整除）；
//  · 误报/取消单独两格，不进通过/未通过（D325/D363 的口径）；
//  · 没取到 status：有错画错（原话进 EchoBlock），没错误转圈，绝不编一个态；
//  · 静态列没填画「—」，不编默认值（D279）。
//
// 手法照 CaseComments.test.tsx：纯组件无 fetch，直接 render 断言 DOM。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import PlanStatusCard from "./statusCard";
import type { PlanStatusCardProps } from "./statusCard";
import type { PlanDetail, PlanStatusOut } from "../../api/plan";
import { useTheme } from "../../ui/themeMode";

beforeEach(() => {
  localStorage.clear();
  // 主题 store 是模块级单例：显式落到 light，断言不受系统偏好影响
  useTheme.setState({ pref: "light", mode: "light" });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/** 计划本体：静态列全填（测试阶段/责任人/四个起止/两个时刻都有值）。 */
function plan(over: Partial<PlanDetail> = {}): PlanDetail {
  return {
    id: "pl1", project_id: "p1", name: "下单链路回归", description: "核心链路",
    archived: false,
    stage: "SIT", owner_name: "张三",
    planned_start: "2026-12-01T00:00:00+08:00", planned_end: "2026-12-05T00:00:00+08:00",
    actual_start: "2026-12-02T01:00:00+08:00", actual_end: null,
    created_at: "2026-11-20T03:04:05+08:00", updated_at: "2026-12-01T06:07:08+08:00",
    ...over,
  };
}

/** 实时状态：数字**故意不整除**（10 个关联里 7 过 2 败 1 误报）。
 *  pass_rate=0.6667 → 67%（四舍五入）；naive 7/10=0.7 → 70% 必须对不上——
 *  夹具不整除，「复算一份」的 bug 在断言层就现形。 */
function status(over: Partial<PlanStatusOut> = {}): PlanStatusOut {
  return {
    plan_id: "pl1", project_id: "p1", name: "下单链路回归", archived: false,
    status: "RUNNING",
    total: 10, passed: 7, failed: 2, executed: 10, executing: 0, not_executed: 0,
    pass_rate: 0.6667, execute_rate: 1,
    fake_error: 1, cancelled: 0,
    links: [],
    ...over,
  };
}

function renderCard(over: Partial<PlanStatusCardProps> = {}) {
  return render(
    <PlanStatusCard plan={plan()} status={status()} statusError={null} displayMeta={null} {...over} />,
  );
}

describe("计划状态卡 · 实时状态区（/status 直读）", () => {
  it("两个率与 data-rate 原值同屏：0.6667 → 67%，naive 7/10=70% 对不上", () => {
    renderCard();
    // 通过率：data-rate 挂后端原值，文字是 ratePct 的唯一一次换算（67%，不是 70%）
    const pr = screen.getByTestId("plan-detail-pass-rate");
    expect(pr.getAttribute("data-rate")).toBe("0.6667");
    expect(pr.textContent).toBe("67%");
    // 执行率同理
    const er = screen.getByTestId("plan-detail-execute-rate");
    expect(er.getAttribute("data-rate")).toBe("1");
    expect(er.textContent).toBe("100%");
    // 环外壳挂同一个原值（环是唯一算式，外壳不许自己再算一份）
    expect(screen.getByTestId("plan-detail-pass-ring").getAttribute("data-rate")).toBe("0.6667");
    // 通过率环：PassRing 的百分数与描述项同源（67），两处不许各算一份
    const ring = screen.getByTestId("report-pass-rate");
    expect(ring.getAttribute("data-percent")).toBe("67");
    expect(ring.textContent).toContain("67%");
  });

  it("八个计数直读不重算：误报/取消单独两格，不混进通过/未通过（D325/D363）", () => {
    renderCard();
    // 计数全部直读 status 的字段（10 关联 / 7 过 / 2 败 / 10 执行 / 0 执行中 / 0 未执行）
    expect(screen.getByText("关联总数").parentElement?.textContent).toContain("10");
    // 误报一格、取消一格（D325：既不计通过也不计失败；D363：占 total 不占 executed）
    expect(screen.getByTestId("plan-detail-fake-error").textContent).toBe("1");
    expect(screen.getByTestId("plan-detail-cancelled").textContent).toBe("0");
    // 「页面零除法」的口径说明在屏（改口径的人必须看得见这条纪律）
    expect(screen.getByText(/两个率出自后端唯一算式/)).toBeTruthy();
    expect(screen.getByText(/本页一条除法都不做/)).toBeTruthy();
  });

  it("空计划：两个率 0%（不是 100%），环画 0%——空集不是全部已执行", () => {
    renderCard({ status: status({ total: 0, passed: 0, failed: 0, executed: 0,
      executing: 0, not_executed: 0, pass_rate: 0, execute_rate: 0, fake_error: 0, cancelled: 0 }) });
    expect(screen.getByTestId("plan-detail-pass-rate").textContent).toBe("0%");
    expect(screen.getByTestId("plan-detail-execute-rate").textContent).toBe("0%");
    expect(screen.getByTestId("report-pass-rate").textContent).toContain("0%");
  });
});

describe("计划状态卡 · 没取到 status 的三态", () => {
  it("status 为 null 且无错：转圈（plan-detail-status-loading），不画任何结论", () => {
    renderCard({ status: null });
    expect(screen.getByTestId("plan-detail-status-loading")).toBeTruthy();
    // 没有结论可画：两个率/误报/取消都不出现
    expect(screen.queryByTestId("plan-detail-pass-rate")).toBeNull();
    expect(screen.queryByTestId("plan-detail-fake-error")).toBeNull();
    expect(screen.queryByTestId("plan-detail-cancelled")).toBeNull();
    expect(screen.queryByTestId("plan-detail-status-error")).toBeNull();
  });

  it("status 为 null 且有错：Alert 原话直出（EchoBlock），不画转圈也不编态", () => {
    renderCard({ status: null, statusError: "连接超时：GET /plans/pl1/status 502" });
    const err = screen.getByTestId("plan-detail-status-error");
    expect(err.textContent).toContain("实时状态没取到");
    // 后端原话逐字进块（不翻译、不缩写）
    expect(err.textContent).toContain("连接超时：GET /plans/pl1/status 502");
    expect(screen.queryByTestId("plan-detail-status-loading")).toBeNull();
  });
});

describe("计划状态卡 · 头部态与静态列", () => {
  it("displayMeta 有值才画态 Tag；没取到不拿 plan 编一个「未开始」", () => {
    const { unmount } = renderCard({ displayMeta: { label: "进行中", color: "processing" } });
    expect(screen.getByTestId("plan-detail-display-status").textContent).toBe("进行中");
    unmount();
    renderCard({ displayMeta: null });
    expect(screen.queryByTestId("plan-detail-display-status")).toBeNull();
  });

  it("归档是另一列真实布尔：已归档画 Tag，未归档画「未归档」文本", () => {
    const { unmount } = renderCard({ plan: plan({ archived: true }) });
    expect(screen.getByTestId("plan-detail-archived-tag").textContent).toBe("已归档");
    unmount();
    renderCard();
    expect(screen.queryByTestId("plan-detail-archived-tag")).toBeNull();
    expect(screen.getByText("未归档")).toBeTruthy();
  });

  it("静态列没填画「—」不编默认值；填了按 Asia/Shanghai 日历出时刻", () => {
    const { unmount } = renderCard({
      plan: plan({ stage: null, owner_name: null, planned_start: null, actual_end: "2026-12-06T00:00:00+08:00" }),
    });
    expect(screen.getByTestId("plan-detail-stage").textContent).toBe("—");
    expect(screen.getByTestId("plan-detail-owner").textContent).toBe("—");
    expect(screen.getByTestId("plan-detail-planned-start").textContent).toBe("—");
    expect(screen.getByTestId("plan-detail-actual-end").textContent).toBe("2026-12-06 00:00:00");
    unmount();
    renderCard();
    // 填了值的：SIT / 张三 / 2026-12-02 01:00:00（actual_start，+08:00 日历）
    expect(screen.getByTestId("plan-detail-stage").textContent).toBe("SIT");
    expect(screen.getByTestId("plan-detail-owner").textContent).toBe("张三");
    expect(screen.getByTestId("plan-detail-actual-start").textContent).toBe("2026-12-02 01:00:00");
    expect(screen.getByTestId("plan-detail-created").textContent).toBe("2026-11-20 03:04:05");
  });
});