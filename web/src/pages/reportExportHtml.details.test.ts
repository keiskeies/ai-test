// 0140 报告导出 HTML：逐步骤明细补齐可获得字段（请求摘要/请求大小/响应摘要/响应大小/
// 断言/耗时）；缺字段与老报告一律画「—」，动态值转义，不编数据。
import { describe, expect, it } from "vitest";
import { renderReportHtml } from "./reportExportHtml";
import type { ReportDetail, ReportStepSummary } from "../api/report";

function step(over: Partial<ReportStepSummary> = {}): ReportStepSummary {
  return {
    step_key: "post", kind: "http_direct", status: "failed", parent_step_key: null,
    subject_name: null, elapsed_ms: 880, attempts: 1, row_no: 0,
    pass_rows: null, total_rows: null,
    ...over,
  };
}

function mkReport(steps: ReportStepSummary[]): ReportDetail {
  return {
    id: "r1", subject_name: "下单链路", subject_id: "s1",
    subject_type: "scenario", report_type: "scenario",
    trigger: "manual", env_id: null, env_name: "测试环境", created_by_name: "张三",
    resource_pool_id: null, resource_pool_name: null,
    status: "failed", error: null, failure_kind: null,
    started_at: null, finished_at: null, elapsed_ms: 1200,
    stats: { total: steps.length, pass: 0, fail: steps.length, skip: 0, error: 0 }, pass_rate: 0,
    summary_graph: null, steps,
    known_issues: [], artifacts: [],
  };
}

function rowOf(html: string, name: string): string {
  const rows = html.split("<tr>");
  return rows.find((r) => r.includes(">" + name + "<")) ?? "";
}

describe("0140 报告导出逐步骤明细", () => {
  it("新字段齐全：请求摘要/大小、响应状态/大小、断言、耗时都按行渲染", () => {
    const html = renderReportHtml(mkReport([
      step({
        subject_name: "login", status: "success", elapsed_ms: 300,
        request_method: "GET", request_url: "/order/1?x=<1>",
        request_summary: "GET /order/1?x=<1>",
        request_size: 1234, response_status: 200, response_size: 2048,
        assertions_total: 3, assertions_passed: 2,
      }),
    ]));
    for (const h of ["请求摘要", "请求大小", "响应摘要", "响应大小", "断言", "耗时"]) {
      expect(html).toContain(">" + h + "<");
    }
    const row = rowOf(html, "login");
    // 摘要转义后上屏
    expect(row).toContain("GET /order/1?x=&lt;1&gt;");
    // formatBytes 既有口径：1234 B → 1.2 KB，2048 B → 2.0 KB
    expect(row).toContain("1.2 KB");
    expect(row).toContain("2.0 KB");
    expect(row).toContain("HTTP 200");
    expect(row).toContain("2 / 3");
    expect(row).toContain("300 ms");
  });

  it("缺 request_summary 时回退 method + url；只有 url / 只有 method 也如实拼", () => {
    const html = renderReportHtml(mkReport([
      step({ subject_name: "by_method_url", request_method: "POST", request_url: "/pay" }),
      step({ subject_name: "by_url", request_url: "/only-url" }),
      step({ subject_name: "by_method", request_method: "DELETE" }),
    ]));
    expect(rowOf(html, "by_method_url")).toContain("POST /pay");
    expect(rowOf(html, "by_url")).toContain("/only-url");
    expect(rowOf(html, "by_method")).toContain("DELETE");
  });

  it("老报告（无任何新字段）：每格诚实画「—」，不编 0 / 不编 HTTP", () => {
    const html = renderReportHtml(mkReport([step({ subject_name: "legacy" })]));
    const row = rowOf(html, "legacy");
    expect(row).not.toContain("HTTP ");
    expect(row).not.toContain("0.0");
    // 请求摘要/请求大小/响应摘要/响应大小/断言 五格都是「—」；耗时/尝试有值照画
    expect((row.match(/—/g) ?? []).length).toBeGreaterThanOrEqual(5);
    expect(row).toContain("880 ms");
  });

  it("断言口径：total=0 画「0 条」，passed 缺失按 0 / total，total 缺失画「—」", () => {
    const html = renderReportHtml(mkReport([
      step({ subject_name: "no_assert", assertions_total: 0, assertions_passed: 0 }),
      step({ subject_name: "partial", assertions_total: 4, assertions_passed: null }),
      step({ subject_name: "unknown", assertions_total: null, assertions_passed: null }),
    ]));
    expect(rowOf(html, "no_assert")).toContain(">0 条<");
    expect(rowOf(html, "partial")).toContain("0 / 4");
    expect(rowOf(html, "unknown")).not.toContain("0 / ");
  });

  it("大小负数/缺失画「—」；响应状态缺失画「—」而非 HTTP undefined", () => {
    const html = renderReportHtml(mkReport([
      step({ subject_name: "negative", request_size: -1, response_size: null,
        response_status: null }),
    ]));
    const row = rowOf(html, "negative");
    expect(row).not.toContain("HTTP");
    expect(row).not.toContain("-1");
  });

  it("动态值转义：摘要里的 < > & 不破坏表格结构", () => {
    const html = renderReportHtml(mkReport([
      step({ subject_name: "xss", request_summary: "<img src=x onerror=1> & \"q\"" }),
    ]));
    const row = rowOf(html, "xss");
    expect(row).not.toContain("<img");
    expect(row).toContain("&lt;img src=x onerror=1&gt;");
    expect(row).toContain("&amp;");
    expect(row).toContain("&quot;q&quot;");
  });
});
