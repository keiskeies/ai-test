// 0133 接口测试对齐（场景/环境/报告）新增件的前端单测。
// 只钉本批新增/改动的可证伪行为，后端校验/落库/权限在 pytest 侧。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { CSV_MAX_ROWS, parseCsv } from "./csvUpload";
import { createSceneStore, selectDirty } from "./store";
import { MetricChart, metricCounts } from "../pages/reportDetail";
import { renderReportHtml } from "../pages/reportExportHtml";
import EnvHistoryDrawer from "../api/EnvHistoryDrawer";
import type { ReportDetail } from "../api/report";

describe("0133 场景变量 CSV 解析（parseCsv）", () => {
  it("RFC4180 引号：包裹内的分隔符/换行/双写引号是字面量", () => {
    const r = parseCsv('user,note\n"a,b","line1\nline2"\n"say ""hi""",ok');
    expect(r.error).toBeNull();
    expect(r.columns).toEqual(["user", "note"]);
    expect(r.rows).toEqual([
      ["a,b", "line1\nline2"],
      ["say \"hi\"", "ok"],
    ]);
  });

  it("TSV 分隔符 + 空列头补「列N」", () => {
    const r = parseCsv("id\t\tname\n1\tx\tbob", { delimiter: "\t" });
    expect(r.columns).toEqual(["id", "列2", "name"]);
    expect(r.rows).toEqual([["1", "x", "bob"]]);
  });

  it("重复列名 / 行宽不齐：如实回报 duplicates、padded、overflow", () => {
    const r = parseCsv("a,a\n1,2,3\n4");
    // 重复列名上报（后端不允许重复列名，调用方据此拦截），不静默改名
    expect(r.duplicates).toEqual(["a"]);
    expect(r.columns).toEqual(["a", "a"]);
    expect(r.overflow).toEqual([1]);
    expect(r.padded).toEqual([2]);
    expect(r.rows[0]).toEqual(["1", "2"]);
    expect(r.rows[1]).toEqual(["4", ""]);
  });

  it("空白行丢弃并计数；引号未闭合报错（不落半截数据）", () => {
    const r = parseCsv("a,b\n\n1,2\n   \n3,4");
    expect(r.droppedBlank).toBe(2);
    expect(r.rows).toEqual([["1", "2"], ["3", "4"]]);
    const bad = parseCsv('a,b\n"unclosed,2');
    expect(bad.error).not.toBeNull();
    expect(bad.rows).toEqual([]);
  });

  it("超上限截断必须置 capped（不静默丢行）", () => {
    const lines = ["c"];
    for (let i = 0; i < CSV_MAX_ROWS + 5; i++) lines.push(String(i));
    const r = parseCsv(lines.join("\n"));
    expect(r.capped).toBe(true);
    expect(r.rows.length).toBe(CSV_MAX_ROWS);
  });
});

describe("0133 场景编辑器 store：基础信息/执行配置脏标记", () => {
  it("新建 store 基线对齐不脏；改任一新字段即脏", () => {
    const s = createSceneStore();
    expect(selectDirty(s.getState())).toBe(false);
    s.getState().setDescription("说明");
    expect(selectDirty(s.getState())).toBe(true);
    expect(s.getState().description).toBe("说明");
  });

  it("shareCookie / envGroupId / headers 各自触发脏标记", () => {
    for (const mutate of [
      (st: ReturnType<typeof createSceneStore>) => st.getState().setShareCookie(true),
      (st: ReturnType<typeof createSceneStore>) => st.getState().setEnvGroupId("g1"),
      (st: ReturnType<typeof createSceneStore>) => st.getState().setHeaders({ "X-A": "1" }),
    ]) {
      const st = createSceneStore();
      expect(selectDirty(st.getState())).toBe(false);
      mutate(st);
      expect(selectDirty(st.getState())).toBe(true);
    }
  });

  it("批量选择：setMulti 落 selectedKeys，setCollapsed 落折叠集", () => {
    const st = createSceneStore();
    st.getState().setMulti(["k1", "k2"]);
    expect(st.getState().selectedKeys).toEqual(["k1", "k2"]);
    st.getState().setCollapsed(["k1"]);
    expect(st.getState().collapsed).toEqual(["k1"]);
  });
});

describe("0133 报告指标图（MetricChart / metricCounts）", () => {
  it("四段计数来自 stats；分母 0 或 stats 缺失返回 null（不编 0）", () => {
    expect(metricCounts({ total: 4, pass: 2, fail: 1, skip: 1, error: 0 }))
      .toEqual({ pass: 2, fail: 1, skip: 1, error: 0, total: 4 });
    expect(metricCounts({ total: 0, pass: 0, fail: 0, skip: 0, error: 0 })).not.toBeNull();
    expect(metricCounts(null)).toBeNull();
    expect(metricCounts({ pass: "x" } as unknown as Record<string, unknown>)).toBeNull();
    // total 缺省回落四段之和
    expect(metricCounts({ pass: 1, fail: 1 })?.total).toBe(2);
  });

  it("分母 0 画「无指标数据」；有计数画四段与图例", () => {
    const { unmount } = render(<MetricChart stats={{ total: 0, pass: 0, fail: 0, skip: 0, error: 0 }} />);
    expect(screen.getByTestId("report-metric-chart").getAttribute("data-empty")).toBe("1");
    expect(screen.getByText("无指标数据")).not.toBeNull();
    unmount();
    render(<MetricChart stats={{ total: 4, pass: 2, fail: 1, skip: 1, error: 0 }} />);
    expect(screen.getByTestId("metric-seg-pass")).not.toBeNull();
    expect(screen.getByTestId("metric-seg-fail")).not.toBeNull();
    expect(screen.getByTestId("metric-seg-skip")).not.toBeNull();
    // error 计数为 0：不画一段 0 长度的弧，但图例仍如实报 0
    expect(screen.queryByTestId("metric-seg-error")).toBeNull();
    expect(screen.getByTestId("metric-legend-error").textContent).toContain("0");
  });

  it("导出 HTML 含指标图段：有计数画 svg 条，stats 缺失画「无数据」", () => {
    const base = {
      id: "r1", subject_name: "s", subject_type: "scenario", report_type: "scenario",
      trigger: "manual", env_id: null, env_name: null, created_by_name: null,
      status: "failed", error: null, failure_kind: null,
      started_at: null, finished_at: null, elapsed_ms: null,
      stats: { total: 3, pass: 1, fail: 2, skip: 0, error: 0 }, pass_rate: 1 / 3,
      summary_graph: null, steps: [], known_issues: [], artifacts: [],
    } as unknown as ReportDetail;
    const html = renderReportHtml(base);
    expect(html).toContain("指标图");
    expect(html).toContain("<svg");
    const noStats = renderReportHtml({ ...base, stats: null } as unknown as ReportDetail);
    expect(noStats).toContain("指标图");
    expect(noStats).toMatch(/指标图[\s\S]*无数据/);
  });
});

describe("0133 环境变更历史抽屉（EnvHistoryDrawer）", () => {
  const res = (body: unknown, ok = true) => ({
    ok, status: ok ? 200 : 500, json: async () => body,
  }) as Response;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("有记录：按字段级前后值展示（含脱敏提示字段名）", async () => {
    fetchMock.mockResolvedValue(res({
      items: [{
        id: "h1", seq: 2, action: "UPDATE", entry: "environment",
        actor_id: "u1", actor_name: "张三", ts: "2026-12-12T08:00:00Z",
        changes: [{ field: "name", from: "alpha", to: "beta" },
          { field: "secrets", from: "***", to: "***" }],
      }],
      truncated: false,
    }));
    render(<EnvHistoryDrawer open onClose={() => {}} projectId="p1" envId="e1" envName="beta" />);
    await waitFor(() => expect(screen.getByTestId("env-history-list")).not.toBeNull());
    const url = String(fetchMock.mock.calls[0][0]);
    expect(url).toContain("/envs/e1/history?project_id=p1");
    expect(screen.getByTestId("env-history-actor").textContent).toContain("张三");
    const changes = screen.getAllByTestId("env-history-change");
    expect(changes.length).toBe(2);
    expect(changes[0].textContent).toContain("alpha");
    expect(changes[0].textContent).toContain("beta");
    expect(changes[1].textContent).toContain("已脱敏");
  });

  it("空历史画空态，不说「没有」以外的话；请求失败画错误+重试，不冒充为空", async () => {
    fetchMock.mockResolvedValueOnce(res({ items: [], truncated: false }));
    const { unmount } = render(
      <EnvHistoryDrawer open onClose={() => {}} projectId="p1" envId="e1" envName="alpha" />);
    await waitFor(() => expect(screen.getByText("还没有变更记录")).not.toBeNull());
    unmount();

    fetchMock.mockResolvedValueOnce(res({ detail: "boom" }, false));
    render(<EnvHistoryDrawer open onClose={() => {}} projectId="p1" envId="e1" envName="alpha" />);
    await waitFor(() => expect(screen.getByTestId("env-history-error")).not.toBeNull());
    expect(screen.queryByText("还没有变更记录")).toBeNull();
    expect(screen.getByTestId("env-history-retry")).not.toBeNull();
  });
});
