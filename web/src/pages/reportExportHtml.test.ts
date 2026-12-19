// P1⑧ 报告模板导出（裁定 C：自包含 HTML 文件）。钉两层：
// ① renderReportHtml 纯函数：三段（概览/指标/步骤明细）都渲染、缺字段如实画「—/无数据」、
//    动态值转义（报告名含 < > & 不破坏 HTML）、分母 0 画「—」不画「0%」、不谎称 PDF。
// ② reportDetail 按钮：[导出报告] 在报告加载后出现，点击触发 downloadBlob（.html 文件名）。
import { describe, expect, it } from "vitest";
import { renderReportHtml, reportExportFilename } from "./reportExportHtml";
import type { ReportDetail } from "../api/report";

function mkReport(over: Partial<ReportDetail> = {}): ReportDetail {
  return {
    id: "r1", subject_name: "下单链路", subject_type: "scenario", report_type: "scenario",
    trigger: "manual", env_id: null, env_name: "测试环境", created_by_name: "张三",
    status: "failed", error: null, failure_kind: null,
    started_at: null, finished_at: null, elapsed_ms: 1200,
    stats: { total: 2, pass: 1, fail: 1, skip: 0, error: 0 }, pass_rate: 0.5,
    summary_graph: null,
    steps: [
      { step_key: "login", kind: "http_direct", status: "success", parent_step_key: null,
        subject_name: null, elapsed_ms: 300, attempts: 1, row_no: 0, pass_rows: null, total_rows: null },
      { step_key: "post", kind: "http_direct", status: "failed", parent_step_key: null,
        subject_name: null, elapsed_ms: 900, attempts: 2, row_no: 0, pass_rows: null, total_rows: null },
    ],
    known_issues: [], artifacts: [],
    ...over,
  } as ReportDetail;
}

describe("P1⑧ renderReportHtml 纯函数", () => {
  it("三段都渲染：概览 / 指标 / 步骤明细", () => {
    const html = renderReportHtml(mkReport());
    expect(html).toContain("概览");
    expect(html).toContain("指标");
    expect(html).toContain("步骤明细");
    // 概览含真实字段
    expect(html).toContain("下单链路");
    expect(html).toContain("张三");
    expect(html).toContain("50%");
    // 步骤明细含两步
    expect(html).toContain("login");
    expect(html).toContain("post");
    expect(html).toContain("通过");
    expect(html).toContain("失败");
  });

  it("缺字段如实画「—」：pass_rate null / elapsed null / 无行级统计", () => {
    const html = renderReportHtml(mkReport({ pass_rate: null, elapsed_ms: null, stats: null, steps: [] }));
    // pass_rate null → 通过率那一格画「—」，不画「0%」（分母 0 是「没结论」不是 0）
    expect(html).toContain("—");
    expect(html).not.toMatch(/通过率[\s\S]{0,40}0%/);
    // 无行级统计 → 指标段画「无数据」
    expect(html).toContain("无数据");
    // 无步骤 → 步骤明细画「无步骤」
    expect(html).toContain("无步骤");
  });

  it("动态值转义：报告名含 < > & 不破坏 HTML", () => {
    const html = renderReportHtml(mkReport({ subject_name: '<script>alert("x")</script> & test' }));
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("&amp;");
  });

  it("不谎称 PDF：文档标题是「测试报告」不是 PDF", () => {
    const html = renderReportHtml(mkReport());
    expect(html).toContain("测试报告");
    expect(html).not.toContain("PDF");
    expect(html.toLowerCase()).not.toContain("<pdf");
  });

  it("行级通过统计：有 total_rows 的步骤进指标段", () => {
    const html = renderReportHtml(mkReport({
      steps: [
        { step_key: "ds", kind: "dataset", status: "success", parent_step_key: null,
          subject_name: "数据驱动", elapsed_ms: 100, attempts: 1, row_no: 0, pass_rows: 8, total_rows: 10 },
      ],
    }));
    expect(html).toContain("8 / 10");
    expect(html).toContain("80%");
  });

  it("文件名：report-{name}-{date}.html，特殊字符清洗", () => {
    const fn = reportExportFilename(mkReport({ subject_name: "下单/链路:测试" }));
    expect(fn).toMatch(/^report-.*-\d{4}-\d{2}-\d{2}\.html$/);
    expect(fn).not.toContain("/");
    expect(fn).not.toContain(":");
  });
});

describe("P1⑨ 导出 HTML 概览露出资源池", () => {
  it("报告带池名 → 概览显池名", () => {
    const html = renderReportHtml(mkReport({ resource_pool_name: "压测池" }));
    expect(html).toContain("资源池");
    expect(html).toContain("压测池");
  });

  it("没选池（name=null）→ 画「—」，不编池名", () => {
    const html = renderReportHtml(mkReport({ resource_pool_name: null }));
    expect(html).toContain("资源池");
    // 资源池那一行的值是「—」：概览表里「资源池」标签后跟「—」
    expect(html).toMatch(/资源池[\s\S]{0,200}?—/);
    expect(html).not.toContain("默认池");
  });

  it("存量报告缺池键（undefined）→ 同样画「—」", () => {
    const { resource_pool_name: _drop, ...rest } = mkReport() as ReportDetail & {
      resource_pool_name?: string | null };
    const html = renderReportHtml(rest as ReportDetail);
    expect(html).toContain("资源池");
    expect(html).toMatch(/资源池[\s\S]{0,200}?—/);
  });
});

describe("P1-12 导出模板：失败类型与控制台日志段", () => {
  it("failure_kind 有值 → 概览出「失败类型」词表标签；无 console 不凭空造段", () => {
    const html = renderReportHtml(mkReport({ failure_kind: "assertion_failed" }));
    expect(html).toContain("失败类型");
    expect(html).toContain("断言未通过");
    expect(html).not.toContain("控制台日志");
  });

  it("有 console 日志 → 导出控制台日志段（步骤名 + 日志行，值转义）", () => {
    const html = renderReportHtml(mkReport({
      console: [{ step_key: "post", row_no: 0, subject_name: "下单<script>",
        lines: ["a < b", "ok"], offloaded: false }],
    }));
    expect(html).toContain("控制台日志");
    expect(html).toContain("下单&lt;script&gt;");
    expect(html).toContain("a &lt; b");
  });

  it("外置日志 → 导出只含 head 并标注已外置/字节/原文件；归档空日志 → 如实说不可读", () => {
    const html = renderReportHtml(mkReport({
      console: [{ step_key: "post", row_no: 1, subject_name: "下单", lines: ["head only"],
        offloaded: true, ref: "r1/post-logs.txt", bytes: 9999 }],
    }));
    expect(html).toContain("head only");
    expect(html).toContain("已外置");
    expect(html).toContain("9999");
    expect(html).toContain("r1/post-logs.txt");
    const arch = renderReportHtml(mkReport({ console: [], console_archived: true }));
    expect(arch).toContain("控制台日志");
    expect(arch).toContain("归档");
  });
});
