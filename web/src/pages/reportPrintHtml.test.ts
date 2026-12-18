// D610 报表打印版式（导出 PDF / 图片）。钉的是**诚实口径**而不是快照：
// null → 「—」而 0 保留为「0」（两者不是一回事，MeasureSpec.null_semantics 已说过）；
// 维度值/报表名含 < > & 时转义不破坏 HTML；空态一句话而不是一句话都没有；
// 页脚写明「这是 HTML，要 PDF 请自己打印」——不谎称已生成 PDF。
// 与 reportExportHtml.test.ts（D591，运行报告导出）是两条不同的腿：数据形状与版式都不同，
// 共用的是上面这三条纪律。
import { describe, expect, it } from "vitest";
import { renderReportPrintHtml, reportPrintFilename } from "./reportPrintHtml";
import type { ReportDataOut, ReportDefinitionItem } from "../api/analysis";

function mkDef(over: Partial<ReportDefinitionItem> = {}): ReportDefinitionItem {
  return {
    id: "rd1", project_id: "p1", name: "各模块用例统计", description: null,
    dataset: "cases", dimensions: [{ field: "module" }], measures: ["total", "pass_rate"],
    chart_type: "table", filters: [], owner_id: "u1", created_by: "u1",
    created_at: "2026-12-01T00:00:00", updated_at: "2026-12-10T00:00:00", is_mine: true,
    ...over,
  };
}

const MEASURES = [
  { key: "total", label: "用例数", kind: "count", numerator_label: "用例数",
    denominator_label: "", null_semantics: "无数据 = 该模块没有用例", cancelled_note: "" },
  { key: "pass_rate", label: "通过率", kind: "rate", numerator_label: "通过数",
    denominator_label: "参与统计的用例数", null_semantics: "无分母 = 未采集，不是 0",
    cancelled_note: "" },
];

function mkData(over: Partial<ReportDataOut> = {}): ReportDataOut {
  return {
    project_id: "p1", definition_id: "rd1", dataset: "cases", x_field: "module",
    x_granularity: null, measures: MEASURES,
    rows: [
      { key: "m1", label: "登录模块", values: { total: 12, pass_rate: 0.92 } },
      // null 与 0 同时出现：这一行是本测试最重要的输入。
      { key: "m2", label: "下单模块", values: { total: 0, pass_rate: null } },
    ],
    scanned: 12, days: null, caliber_version: "v1", note: "",
    ...over,
  };
}

describe("D610 renderReportPrintHtml 纯函数", () => {
  it("表头与行都渲染，分母口径上屏（不藏 tooltip）", () => {
    const html = renderReportPrintHtml({
      def: mkDef(), data: mkData(), generatedAt: "2026-12-18T10:00:00", operator: "张三",
    });
    expect(html).toContain("各模块用例统计");
    expect(html).toContain("用例数");
    expect(html).toContain("参与统计的用例数");
    expect(html).toContain("登录模块");
    expect(html).toContain("下单模块");
    expect(html).toContain("口径版本 v1");
    expect(html).toContain("张三");
  });

  it("null 画「—」而 0 保留「0」——两者不混（这是本件的口径核心）", () => {
    const html = renderReportPrintHtml({
      def: mkDef(), data: mkData(), generatedAt: "2026-12-18T10:00:00",
    });
    expect(html).toContain("—");
    // 0 必须在：pass_rate 的 null 变成了「—」，但 total 的 0 不能被顺手也变成「—」。
    expect(html).toContain(">0<");
  });

  it("维度值含 < & 时转义（一个模块名叫 <script> 不该把打印件变成可执行页）", () => {
    const html = renderReportPrintHtml({
      def: mkDef({ name: "<b>报表</b>" }),
      data: mkData({ rows: [{ key: "x", label: "a<b>&c", values: { total: 1 } }] }),
      generatedAt: "2026-12-18T10:00:00",
    });
    expect(html).not.toContain("<b>报表</b>");
    expect(html).toContain("&lt;b&gt;报表");
    expect(html).toContain("a&lt;b&gt;&amp;c");
  });

  it("零行：画一句「没有命中任何行」并说明不是导出失败", () => {
    const html = renderReportPrintHtml({
      def: mkDef(), data: mkData({ rows: [] }), generatedAt: "2026-12-18T10:00:00",
    });
    expect(html).toContain("没有命中任何行");
    expect(html).toContain("不是导出失败");
  });

  it("降级说明上屏：后端 note 非空时必须出现在件里（页面原样上屏的同一条纪律）", () => {
    const html = renderReportPrintHtml({
      def: mkDef(), data: mkData({ note: "缺 performance:case:read，本段为空" }),
      generatedAt: "2026-12-18T10:00:00",
    });
    expect(html).toContain("缺 performance:case:read");
  });

  it("不谎称 PDF：页脚写明落地是 HTML、要 PDF 请自己打印", () => {
    const html = renderReportPrintHtml({
      def: mkDef(), data: mkData(), generatedAt: "2026-12-18T10:00:00",
    });
    expect(html).toContain("本文件是 HTML");
    expect(html).toContain("另存为 PDF");
  });

  it("出件人缺省画「—」，不编一个名字", () => {
    const html = renderReportPrintHtml({
      def: mkDef(), data: mkData(), generatedAt: "2026-12-18T10:00:00",
    });
    expect(html).toContain("出件人 —");
  });

  it("自包含：不引外部 CSS / JS / 字体", () => {
    const html = renderReportPrintHtml({
      def: mkDef(), data: mkData(), generatedAt: "2026-12-18T10:00:00",
    });
    expect(html).toContain("<style>");
    expect(html).not.toContain("<link");
    expect(html).not.toContain("<script");
  });

  it("文件名：报表名里的路径字符不落文件名", () => {
    const n = reportPrintFilename("月度:报表/" + "v1", "2026-12-18T10:00:00");
    expect(n).toContain(".html");
    expect(n).not.toContain("/");
    expect(n).not.toContain(":");
  });

  it("报表名为空/纯空格：文件名回落到「报表」而不是空前缀", () => {
    expect(reportPrintFilename("   ", "2026-12-18T10:00:00")).toContain("报表_");
  });
});
