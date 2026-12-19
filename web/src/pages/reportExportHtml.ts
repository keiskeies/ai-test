// P1⑧ 报告模板导出：把一份报告数据渲染成**自包含 HTML**（内联样式，不依赖外部 CSS/JS），
// 由前端 downloadBlob 落地为 .html 文件（裁定 C：不引 print-js，比 JSON 更像报告）。
//
// 诚实口径（业主裁定，勿改）：
// · 导出的 HTML 就是当前报告数据的渲染，**不谎称「PDF」**（按钮文案「导出报告」）。
// · 报告数据缺的字段（指标图无数据 / pass_rate 为 null）如实画「—」或「无数据」，不编。
// · 「共 N 条」只在 N 来自服务端 stats 时出现；分母为 0 画「—」不画「0%」。
//
// 版式对齐 MS ms-report-export-template 三段（概览 / 指标 / 逐步骤明细），但用本平台
// 报告数据的真实字段渲染。纯函数、无 React 依赖，可单测。
import type { ReportDetail, ReportStepSummary } from "../api/report";
import { fmtTime } from "../shared/timefmt";
import { ratePct } from "../shared/passRate";
import { failureKindLabel } from "../shared/failureVocab";
import { formatBytes } from "../api/bodyView";

/** HTML 文本里出现的动态值一律转义（报告名/步骤名/错误文本可能含 < > & "）。 */
function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 步骤状态 → 中文 + 颜色（与 runVocab 口径一致；查不到原样输出原码，不编中文）。 */
const STEP_STATUS_LABEL: Record<string, { label: string; color: string }> = {
  success: { label: "通过", color: "#389e0d" },
  failed: { label: "失败", color: "#cf1322" },
  error: { label: "错误", color: "#cf1322" },
  skipped: { label: "跳过", color: "#8c8c8c" },
  running: { label: "执行中", color: "#1677ff" },
  queued: { label: "排队中", color: "#8c8c8c" },
};

function stepStatusCell(status: string): string {
  const m = STEP_STATUS_LABEL[status];
  if (m) return '<span style="color:' + m.color + ';font-weight:600">' + esc(m.label) + "</span>";
  return '<span style="color:#8c8c8c">' + esc(status) + "</span>";
}

/** 概览段：通过率 / 耗时 / 执行人 / 起止 / 步骤计数。缺字段画「—」。 */
function renderOverview(r: ReportDetail): string {
  const stats = (r.stats ?? {}) as Record<string, unknown>;
  const num = (k: string): string => (stats[k] == null ? "—" : String(stats[k]));
  const passRate = r.pass_rate == null ? "—" : ratePct(r.pass_rate) + "（跳步不计入分母）";
  const elapsed = r.elapsed_ms == null ? "—" : r.elapsed_ms + " ms";
  const rows: Array<[string, string]> = [
    ["报告名", r.title ?? r.subject_name],
    ["类型", r.report_type],
    ["触发", r.trigger],
    ["环境", r.env_name ?? "—"],
    ["执行人", r.created_by_name ?? "—"],
    // P1⑨：本次运行用的资源池（③ 落 request_snapshot，report_services 从快照读）。
    // 没选池 / 存量报告没落池键 → 画「—」，不编（诚实口径）。
    ["资源池", r.resource_pool_name ?? "—"],
    // P1-12：MS 导出模板的「失败归因」字段（词表唯一真源 shared/failureVocab；
    // null = 未判定，词表已给诚实展示名，不编其他说法）。
    ["失败类型", failureKindLabel(r.failure_kind)],
    ["开始", fmtTime(r.started_at) ?? "—"],
    ["结束", fmtTime(r.finished_at) ?? "—"],
    ["耗时", elapsed],
    ["通过率", passRate],
    ["步骤", num("total") + " 命令 · 过 " + num("pass") + " · 败 " + num("fail") + " · 跳 " + num("skip") + " · 错 " + num("error")],
  ];
  const body = rows.map(([k, v]) =>
    "<tr><td style=\"padding:6px 12px;border:1px solid #e8e8e8;background:#fafafa;font-weight:600;white-space:nowrap\">"
    + esc(k) + "</td><td style=\"padding:6px 12px;border:1px solid #e8e8e8\">" + esc(v) + "</td></tr>").join("");
  let html = '<h2 style="margin:0 0 12px;font-size:16px">概览</h2>'
    + '<table style="border-collapse:collapse;width:100%;font-size:13px">' + body + "</table>";
  if (r.error) {
    html += '<div style="margin-top:12px;padding:8px 12px;border:1px solid #ffa39e;background:#fff2f0;border-radius:4px;font-size:13px">'
      + "<strong>运行结论：</strong>" + esc(r.error) + "</div>";
  }
  return html;
}

/** 指标段：步骤级 pass_rows/total_rows 汇总（数据集步的行级通过）。无数据如实画「无数据」。 */
function renderMetrics(r: ReportDetail): string {
  const withRows = r.steps.filter((s) => s.total_rows != null && s.total_rows != null && s.total_rows > 0);
  if (withRows.length === 0) {
    return '<h2 style="margin:24px 0 12px;font-size:16px">指标</h2>'
      + '<div style="color:#8c8c8c;font-size:13px">无数据（本报告无行级通过统计）</div>';
  }
  const totalPass = withRows.reduce((a, s) => a + (s.pass_rows ?? 0), 0);
  const totalRows = withRows.reduce((a, s) => a + (s.total_rows ?? 0), 0);
  const rate = totalRows > 0 ? Math.round((totalPass / totalRows) * 100) + "%" : "—";
  const body = withRows.map((s) => {
    const sr = s.total_rows != null && s.total_rows > 0 ? Math.round(((s.pass_rows ?? 0) / s.total_rows) * 100) + "%" : "—";
    return "<tr><td style=\"padding:6px 12px;border:1px solid #e8e8e8\">" + esc(s.subject_name ?? s.step_key) + "</td>"
      + '<td style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right">' + (s.pass_rows ?? 0) + " / " + (s.total_rows ?? 0) + "</td>"
      + '<td style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right">' + sr + "</td></tr>";
  }).join("");
  return '<h2 style="margin:24px 0 12px;font-size:16px">指标</h2>'
    + '<div style="font-size:13px;margin-bottom:8px">行级通过合计：' + totalPass + " / " + totalRows + "（" + rate + "）</div>"
    + '<table style="border-collapse:collapse;width:100%;font-size:13px">'
    + '<tr style="background:#fafafa;font-weight:600"><th style="padding:6px 12px;border:1px solid #e8e8e8;text-align:left">步骤</th>'
    + '<th style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right">通过 / 总行</th>'
    + '<th style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right">通过率</th></tr>'
    + body + "</table>";
}

/** 0133：指标图段（MS ApiReportExport 的指标图）：从 stats 的四段计数画横向占比条 +
 *  图例计数（纯内联样式）。stats 缺失 / total≤0 如实画「无数据」；占比分母为 total，
 *  分母 0 不画 0%（画 —）。 */
function renderChart(r: ReportDetail): string {
  const stats = (r.stats ?? {}) as Record<string, unknown>;
  const num = (k: string): number => (typeof stats[k] === "number" ? (stats[k] as number) : 0);
  const pass = num("pass"); const fail = num("fail"); const skip = num("skip"); const error = num("error");
  const total = typeof stats.total === "number" ? Math.max(stats.total as number, pass + fail + skip + error) : pass + fail + skip + error;
  const title = '<h2 style="margin:24px 0 12px;font-size:16px">指标图</h2>';
  if (!r.stats || total <= 0) {
    return title + '<div style="color:#8c8c8c;font-size:13px">无数据（本报告无通过/失败计数）</div>';
  }
  const segs: Array<[string, number, string]> = [
    ["通过", pass, "#389e0d"], ["失败", fail, "#cf1322"],
    ["跳过", skip, "#8c8c8c"], ["错误", error, "#a8071a"],
  ];
  const width = 680;
  let x = 0;
  const rects = segs.filter(([, v]) => v > 0).map(([label, v, color]) => {
    const w = (v / total) * width;
    const rect = '<rect x="' + x + '" y="0" width="' + w.toFixed(2) + '" height="18" fill="' + color + '"></rect>';
    x += w;
    return rect;
  }).join("");
  const legend = segs.map(([label, v, color]) =>
    '<span style="display:inline-flex;align-items:center;margin-right:16px;font-size:13px">'
    + '<span style="display:inline-block;width:10px;height:10px;background:' + color + ';margin-right:4px"></span>'
    + esc(label) + " " + v + "</span>").join("");
  return title
    + '<div style="margin-bottom:8px"><svg width="' + width + '" height="18" viewBox="0 0 ' + width + ' 18" role="img">'
    + rects + "</svg></div>"
    + '<div style="font-size:13px">' + legend + "</div>";
}

/** 请求摘要：优先用后端算好的 request_summary；老数据只有 method/url 时现拼；
 *  都没有（非 HTTP 步/归档缺 detail）画「—」，不编。 */
function requestSummaryCell(s: ReportStepSummary): string {
  const sum = s.request_summary
    ?? (s.request_method && s.request_url ? s.request_method + " " + s.request_url
      : s.request_url ?? s.request_method ?? null);
  return sum ? esc(sum) : "—";
}

/** 响应摘要与大小：状态码/body_size 任一缺失都各自画「—」。 */
function responseStatusCell(s: ReportStepSummary): string {
  return s.response_status == null ? "—" : "HTTP " + s.response_status;
}

function sizeCell(n: number | null | undefined): string {
  return typeof n === "number" && n >= 0 ? esc(formatBytes(n)) : "—";
}

function assertionCell(s: ReportStepSummary): string {
  if (s.assertions_total == null) return "—";
  if (s.assertions_total <= 0) return "0 条";
  return (s.assertions_passed ?? 0) + " / " + s.assertions_total;
}

/** 逐步骤明细段：每步一行（名称/类型/状态/请求摘要/请求大小/响应摘要/响应大小/断言/耗时/尝试）。
 *  0140 补齐 MS 导出模板可获得字段；后端没采集（老报告/归档）如实画「—」。 */
function renderSteps(r: ReportDetail): string {
  if (r.steps.length === 0) {
    return '<h2 style="margin:24px 0 12px;font-size:16px">步骤明细</h2>'
      + '<div style="color:#8c8c8c;font-size:13px">无步骤</div>';
  }
  const body = r.steps.map((s: ReportStepSummary) => {
    const elapsed = s.elapsed_ms == null ? "—" : s.elapsed_ms + " ms";
    return "<tr><td style=\"padding:6px 12px;border:1px solid #e8e8e8\">" + esc(s.subject_name ?? s.step_key) + "</td>"
      + '<td style="padding:6px 12px;border:1px solid #e8e8e8">' + esc(s.kind) + "</td>"
      + '<td style="padding:6px 12px;border:1px solid #e8e8e8">' + stepStatusCell(s.status) + "</td>"
      + '<td style="padding:6px 12px;border:1px solid #e8e8e8;word-break:break-all">' + requestSummaryCell(s) + "</td>"
      + '<td style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right;white-space:nowrap">' + sizeCell(s.request_size) + "</td>"
      + '<td style="padding:6px 12px;border:1px solid #e8e8e8;white-space:nowrap">' + responseStatusCell(s) + "</td>"
      + '<td style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right;white-space:nowrap">' + sizeCell(s.response_size) + "</td>"
      + '<td style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right;white-space:nowrap">' + assertionCell(s) + "</td>"
      + '<td style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right">' + elapsed + "</td>"
      + '<td style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right">' + s.attempts + "</td></tr>";
  }).join("");
  return '<h2 style="margin:24px 0 12px;font-size:16px">步骤明细</h2>'
    + '<div style="overflow-x:auto">'
    + '<table style="border-collapse:collapse;width:100%;font-size:13px">'
    + '<tr style="background:#fafafa;font-weight:600"><th style="padding:6px 12px;border:1px solid #e8e8e8;text-align:left">步骤</th>'
    + '<th style="padding:6px 12px;border:1px solid #e8e8e8;text-align:left">类型</th>'
    + '<th style="padding:6px 12px;border:1px solid #e8e8e8;text-align:left">状态</th>'
    + '<th style="padding:6px 12px;border:1px solid #e8e8e8;text-align:left">请求摘要</th>'
    + '<th style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right">请求大小</th>'
    + '<th style="padding:6px 12px;border:1px solid #e8e8e8;text-align:left">响应摘要</th>'
    + '<th style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right">响应大小</th>'
    + '<th style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right">断言</th>'
    + '<th style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right">耗时</th>'
    + '<th style="padding:6px 12px;border:1px solid #e8e8e8;text-align:right">尝试</th></tr>'
    + body + "</table></div>";
}

/** P1-12：控制台日志段（与报告详情 Console Tab 同一份 report.console 数据）。
 *  没有日志且未归档 → 整段省略（不在导出里造一个空标题）；外置日志只导出 head 并明说截断；
 *  归档报告如实说日志已随保留期不可读。 */
function renderConsole(r: ReportDetail): string {
  const entries = r.console ?? [];
  if (entries.length === 0 && r.console_archived !== true) return "";
  const title = '<h2 style="margin:24px 0 12px;font-size:16px">控制台日志</h2>';
  if (entries.length === 0) {
    return title + '<div style="color:#8c8c8c;font-size:13px">步骤正文已随保留期归档，控制台日志不可读</div>';
  }
  const blocks = entries.map((c) => {
    const name = esc(c.subject_name ?? c.step_key) + (c.row_no > 0 ? "（行 " + c.row_no + "）" : "");
    const meta = c.offloaded
      ? '<div style="color:#8c8c8c;font-size:12px;margin-top:4px">日志正文已外置'
        + (c.bytes != null ? "（共 " + c.bytes + " 字节）" : "") + "，以上仅为开头部分"
        + (c.ref ? "，原始文件：" + esc(c.ref) : "") + "</div>"
      : "";
    return '<div style="margin-bottom:12px">'
      + '<div style="font-weight:600;font-size:13px;margin-bottom:4px">' + name + "</div>"
      + '<pre style="margin:0;background:#fafafa;padding:8px;border-radius:4px;font-size:12px;white-space:pre-wrap;word-break:break-all">'
      + esc(c.lines.join("\n")) + "</pre>" + meta + "</div>";
  }).join("");
  return title + blocks;
}

/** 把一份报告渲染成自包含 HTML 文本（内联样式，可离线打开）。 */
export function renderReportHtml(r: ReportDetail): string {
  const name = esc(r.title ?? r.subject_name);
  return "<!DOCTYPE html>\n<html lang=\"zh-CN\"><head><meta charset=\"utf-8\">"
    + "<title>" + name + " · 测试报告</title></head>"
    + "<body style=\"font-family:-apple-system,Segoe UI,Roboto,Helvetica Neue,Arial,sans-serif;margin:0;padding:24px;background:#fff;color:rgba(0,0,0,0.88)\">"
    + '<div style="max-width:960px;margin:0 auto">'
    + '<h1 style="margin:0 0 4px;font-size:20px">' + name + "</h1>"
    + '<div style="color:#8c8c8c;font-size:12px;margin-bottom:20px">由 TestPilot 报告详情导出 · ' + esc(fmtTime(r.finished_at ?? r.started_at) ?? "时间未知") + "</div>"
    + renderOverview(r) + renderChart(r) + renderMetrics(r) + renderConsole(r) + renderSteps(r)
    + "</div></body></html>";
}

/** 导出文件名：report-{name}-{date}.html（name 取报告名，date 取今天）。 */
export function reportExportFilename(r: ReportDetail): string {
  const raw = (r.title ?? r.subject_name ?? "report").replace(/[\\/:*?"<>|\s]+/g, "-").slice(0, 60) || "report";
  const d = new Date();
  const date = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
  return "report-" + raw + "-" + date + ".html";
}
