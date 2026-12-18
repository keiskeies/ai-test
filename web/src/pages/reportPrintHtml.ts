// D610 报表打印版式：把一份报表定义的取数结果渲染成**自包含 HTML**，用浏览器「打印 →
// 存为 PDF」得到 PDF；同一份 HTML 直接打开也能看，所以「导出图片」= 打印对话框里选图片,
// 不引第三方库（print-js / html2canvas 都要么进包要么截图失真）。
//
// 与 pages/reportExportHtml.ts（D591，运行报告的导出）的关系：**不是**同一份代码。
// 那边渲染的是「一次执行的报告」（步骤明细、错误文本、pass_rate），这边渲染的是
// 「一个报表定义的取数结果」（X 轴 × 多指标的行表）。数据形状不同、版式不同，共用的是
// 下面三条纪律，它们两边一字不差：
//   ① 动态值一律转义（数据集的维度值可能含 < > & "，报表名也可能）；
//   ② 缺值画「—」不画 0——MeasureSpec 的 null_semantics 已经说过 0 与 null 不是一回事，
//      打印件里把它们画成一样就是撒谎；
//   ③ 不谎称格式：按钮文案是「导出 PDF / 图片」，落地文件是 .html，页脚写明这一点。
//      MS 那边导出的是真 PDF 二进制，本仓不引 PDF 库，所以文案必须让用户知道要自己点打印。
//
// 纯函数、无 React 依赖、不查库——可单测（reportPrintHtml.test.ts 钉它）。
import type { ReportDataOut, ReportDefinitionItem } from "../api/analysis";
import { fmtTime } from "../shared/timefmt";

/** 转义：与 pages/reportExportHtml.ts:16 同一把尺（那边是 D591，这边是 D610）。 */
function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/**
 * 单元格文本。null → 「—」；数字按后端原样（**不补零**：0 是真测出来的 0，
 * 补成「0.00」是我在改口径）。率类的百分比换算在后端已做完（measures 的
 * denominator_label 就是为此存在），这里只做「有没有值」的判断，不做算术。
 */
function cellText(v: number | null | undefined): string {
  return v == null ? "—" : String(v);
}

/** 指标表头：label 是后端词表原文，denominator_label 必须上屏（不藏 tooltip）。 */
function measureHead(m: ReportDataOut["measures"][number]): string {
  const base = esc(m.label);
  return m.denominator_label ? base + "<br/><small>" + esc(m.denominator_label) + "</small>" : base;
}

const CSS = [
  "*{box-sizing:border-box}",
  // 打印页边距：0.6in 是浏览器默认与「一页能放下更多行」的折中；不写 0 边距是因为
  // 多数打印机会在纸边裁掉内容。
  "@page{margin:0.6in}",
  "body{font-family:system-ui,-apple-system,'Segoe UI','Microsoft YaHei',sans-serif;",
  "  color:#1f1f1f;margin:0;padding:16px;font-size:13px;line-height:1.5}",
  // 屏幕上看是「一张纸」，打印时去掉阴影与外边距。
  "@media print{body{padding:0}}",
  "h1{font-size:20px;margin:0 0 4px}",
  "h2{font-size:14px;margin:16px 0 6px;color:#555;font-weight:600}",
  ".meta{color:#666;font-size:12px;margin-bottom:12px}",
  "table{width:100%;border-collapse:collapse;margin-top:4px}",
  "th,td{border:1px solid #d9d9d9;padding:5px 8px;text-align:left;vertical-align:top}",
  "th{background:#fafafa;font-weight:600}",
  // 数字列右对齐：一列里既有「—」又有数字时，右对齐才看得出量级差。
  "td.num{text-align:right;font-variant-numeric:tabular-nums}",
  // 行首列（维度值）不换行会把长模块名撑爆表格，允许换行但保持不换行的单元格不缩。
  "td{word-break:break-word}",
  // 表头跨页重复：一张长表打印到第 2 页时没有表头就读不懂了。
  "thead{display:table-header-group}",
  "tr{page-break-inside:avoid}",
  ".note{margin-top:14px;padding:8px 10px;background:#fffbe6;border:1px solid #ffe58f",
  "  font-size:12px;color:#614700}",
  ".foot{margin-top:18px;color:#888;font-size:11px;border-top:1px solid #eee;padding-top:8px}",
].join("\n");

export interface ReportPrintHtmlIn {
  def: ReportDefinitionItem;
  data: ReportDataOut;
  /** 生成时刻（ISO）。由调用方传入而不在纯函数里取 now —— 取 now 的纯函数无法单测。 */
  generatedAt: string;
  /** 出这个件的人（账号名）。缺了就画「—」，不编。 */
  operator?: string | null;
}

/**
 * 报表打印版式。返回自包含 HTML 字符串（内联 <style>，不引外部 CSS/字体/JS）。
 */
export function renderReportPrintHtml(input: ReportPrintHtmlIn): string {
  const { def, data, generatedAt, operator } = input;
  const head = [
    '<th style="min-width:120px">' + esc(axisLabel(def)) + "</th>",
    ...data.measures.map((m) => "<th>" + measureHead(m) + "</th>"),
  ].join("");
  // 空态：一句话说清是「没有数据」而不是「导出失败」——两者的处置完全不同。
  const body = data.rows.length === 0
    ? '<tr><td colspan="' + (1 + data.measures.length)
      + '">本次取数没有命中任何行（这是测量结果，不是导出失败）</td></tr>'
    : data.rows.map((r) => {
      const cells = data.measures
        // null → 「—」，0 → 「0」。两者不是一回事（见 cellText 注释）。
        .map((m) => '<td class="num">' + esc(cellText(r.values[m.key])) + "</td>")
        .join("");
      return "<tr><td>" + esc(r.label) + "</td>" + cells + "</tr>";
    }).join("");
  const meta: string[] = [
    "数据集 " + esc(data.dataset),
    "口径版本 " + esc(data.caliber_version),
  ];
  if (data.x_granularity) meta.push("时间粒度 " + esc(data.x_granularity));
  meta.push("扫描 " + data.scanned + " 行");
  // fmtTime 拿不到可解析时刻时回 null（timefmt.ts:47 的口径）——打印件里画「—」，
  // 不画「Invalid Date」也不不画当前时刻冒充生成时刻。
  meta.push("生成于 " + esc(fmtTime(generatedAt) ?? "—"));
  meta.push("出件人 " + esc(operator || "—"));
  const note = data.note
    ? '<div class="note">' + esc(data.note) + "</div>" : "";
  return [
    "<!DOCTYPE html>",
    '<html lang="zh-CN"><head><meta charset="utf-8"/>',
    "<title>" + esc(def.name) + " · 报表</title>",
    "<style>" + CSS + "</style></head><body>",
    "<h1>" + esc(def.name) + "</h1>",
    '<div class="meta">' + meta.map((m) => esc(m)).join(" · ") + "</div>",
    "<h2>数据</h2>",
    "<table><thead><tr>" + head + "</tr></thead><tbody>" + body + "</tbody></table>",
    note,
    // 页脚：格式真相。这是本件唯一一句「对用户不利」的话，但不能省——
    // 用户点了「导出 PDF」拿到 .html，页脚不说的话他会以为坏了。
    '<div class="foot">本文件是 HTML。要 PDF 请用浏览器打印（Ctrl+P）并选择「另存为 PDF」；',
    "要图片请截屏。平台不内置 PDF 生成，不在这里谎称已生成 PDF。</div>",
    "</body></html>",
  ].join("\n");
}

/**
 * 轴标题。一期只有 X 轴（report_def_schemas 的 dimensions ≤1），取那一个维度。
 * ReportDim 只有 field 没有 label（api/analysis.ts:141-144）——所以这里画的是**字段名**，
 * 不是中文标签。不自造一份 field→中文 的映射：报表的维度由用户选，后端词表才是真源，
 * 前端另抄一份就会在它改名时说谎。第二版我写了 `d.label ||` 想拿标签，那个字段不存在。
 */
function axisLabel(def: ReportDefinitionItem): string {
  return def.dimensions[0]?.field ?? "维度";
}

/** 打印件文件名：与 D591 的 reportExportFilename 同族（名字里没有的字符不落文件名）。 */
export function reportPrintFilename(defName: string, generatedAt: string): string {
  const stamp = generatedAt.replace(/[:.]/g, "-").slice(0, 19);
  const safe = defName.replace(/[\\/:*?"<>|]/g, "_").trim() || "报表";
  return safe + "_" + stamp + ".html";
}
