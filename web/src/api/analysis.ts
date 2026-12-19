// 分析域前端镜像（D343 / 审计 A2）。后端 app/modules/analysis/{services,schemas}.py 为准。
//
// 四条只读端点（case-trend / case-count / plan-trend / saved-reports）都是 GET，
// 缺内容权限位时后端返回「空 + 说明」不 403（一块卡降级不拖垮整页），所以这里
// 用 silent 请求，页面自己把「没取到」画成说明条，不拿 0 冒充实测值。
//
// G09 报表构建器（report-definitions / report-history）：目录驱动，口径元数据随
// /data 出参（分子/分母/空值语义/cancelled 注必须上屏，不藏 tooltip）。
import { del, get, patch, post, put } from "./client";

export interface CaseTrendPoint {
  date: string;      // YYYY-MM-DD（Asia/Shanghai 日历日，后端已分桶）
  created: number;   // 当天新建
  changed: number;   // 当天最后改动过（非改动次数）
}

export interface CaseTrendOut {
  project_id: string;
  days: number;
  since: string | null;
  until: string | null;
  points: CaseTrendPoint[];
  total_created: number;
  total_changed: number;
  note: string;
}

export type CaseCountDim = "module" | "priority" | "case_status";

export interface CaseCountBucket {
  key: string;
  label: string;
  count: number;
}

export interface CaseCountOut {
  project_id: string;
  dim: CaseCountDim;
  total: number;
  buckets: CaseCountBucket[];
  out_of_vocab: string[];
}

export interface PlanTrendPoint {
  report_id: string;
  plan_id: string;
  name: string;
  generated_at: string | null;
  pass_rate: number | null;  // null = 无有效分母（画「—」不画 0%）
  total: number;
  passed: number;
  failed: number;
  not_executed: number;
}

export interface PlanTrendOut {
  project_id: string;
  limit: number;
  points: PlanTrendPoint[];
  is_extension: boolean;
  note: string;
}

export interface AnalysisReportItem {
  id: string;
  name: string;
  select_option: Record<string, unknown>;
  display_option: Record<string, unknown>;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface AnalysisReportListOut {
  items: AnalysisReportItem[];
}

export interface SaveReportIn {
  project_id: string;
  name: string;
  select_option: Record<string, unknown>;
  display_option: Record<string, unknown>;
}

function qs(q: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === "") continue;
    sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? "?" + s : "";
}

const enc = encodeURIComponent;

// ── G09 报表构建器（report_definition_services.py 为准）────────────────
//
// 目录（datasets.py 的唯一口径真源）驱动 AxisConfig 的全部选项；/data 与预览的
// measures[] 带分子/分母/空值语义/cancelled 注 —— 这些必须上屏，不藏 tooltip。
// 快照存"算好的值 + 生成时间 + 定义副本 + 口径版本"，读取端永不再算。

export interface CatalogDim {
  key: string;
  label: string;
  null_label: string;
  granularities?: string[];  // 只有 time 维带（day/month）
}

export interface CatalogFilter {
  key: string;
  label: string;
  ops: string[];
}

export interface CatalogMeasure {
  key: string;
  label: string;
  kind: string;              // count | rate
  numerator_label: string;   // 分子口径（上屏）
  denominator_label: string; // 分母口径（上屏；率值必显式）
  null_semantics: string;    // 空值语义（无分母 = 未采集，不是 0）
  cancelled_note: string;    // cancelled 怎么算的（D363 自成一桶）
}

export interface CatalogDataset {
  key: string;
  label: string;
  time_note: string;
  content_perm: string;
  dimensions: CatalogDim[];
  filters: CatalogFilter[];
  measures: CatalogMeasure[];
}

export interface ReportCatalogOut {
  datasets: CatalogDataset[];
  caliber_version: string;
}

export interface ReportDim {
  field: string;
  granularity?: string;
}

export interface ReportFilter {
  field: string;
  op: string;
  value?: unknown;
  values?: unknown[];
}

export type ReportChartType = "line" | "bar" | "pie" | "table";

export interface ReportDefinitionItem {
  id: string;
  project_id: string | null;
  name: string;
  description: string | null;
  dataset: string;
  dimensions: ReportDim[];
  measures: string[];
  chart_type: ReportChartType;
  filters: ReportFilter[];
  owner_id: string | null;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
  is_mine: boolean;
}

export interface ReportDefinitionListOut {
  items: ReportDefinitionItem[];
}

export interface ReportDefinitionIn {
  project_id: string;
  name: string;
  description?: string | null;
  dataset: string;
  dimensions: ReportDim[];
  measures: string[];
  chart_type: ReportChartType;
  filters: ReportFilter[];
}

export interface ReportDefinitionUpdateIn {
  project_id: string;
  name?: string;
  description?: string | null;
  dataset?: string;
  dimensions?: ReportDim[];
  measures?: string[];
  chart_type?: ReportChartType;
  filters?: ReportFilter[];
}

export interface ReportDataRow {
  key: string;
  label: string;
  values: Record<string, number | null>;
}

export interface ReportDataOut {
  project_id: string;
  definition_id: string | null;
  dataset: string;
  x_field: string;
  x_granularity: string | null;
  measures: CatalogMeasure[];
  rows: ReportDataRow[];
  scanned: number;
  days: number | null;
  caliber_version: string;
  note: string;  // 降级说明（缺内容位/未出数）；页面原样上屏
}

export interface ReportPreviewIn {
  project_id: string;
  dataset: string;
  dimensions: ReportDim[];
  measures: string[];
  filters: ReportFilter[];
  days: number;
}

export interface ReportExportIn {
  project_id: string;
  definition_id?: string | null;
  dataset?: string;
  dimensions?: ReportDim[];
  measures?: string[];
  filters?: ReportFilter[];
  days?: number | null;
}

export interface ReportExportOut {
  filename: string;
  content: string;   // 带 BOM 的 CSV 文本（defect_export 同形）
  exported: number;
  notes: string[];
}

export interface SnapshotItem {
  id: string;
  project_id: string | null;
  definition_id: string | null;
  name: string;
  created_by: string | null;
  created_at: string | null;
  caliber_version: string;
  definition_alive: boolean;
}

export interface SnapshotListOut {
  items: SnapshotItem[];
}

export interface SnapshotPayload {
  generated_at?: string | null;
  caliber_version?: string;
  definition?: {
    id?: string | null;
    name?: string;
    dataset?: string;
    dimensions?: ReportDim[];
    measures?: string[];
    chart_type?: ReportChartType;
    filters?: ReportFilter[];
    days?: number | null;
  };
  data?: {
    x_field?: string;
    x_granularity?: string | null;
    measures?: CatalogMeasure[];
    rows?: ReportDataRow[];
    scanned?: number;
  };
}

export interface SnapshotOut {
  id: string;
  project_id: string | null;
  definition_id: string | null;
  name: string;
  payload: SnapshotPayload;
  caliber_version: string;
  definition_alive: boolean;
  created_by: string | null;
  created_at: string | null;
}

export interface SnapshotCompareOut {
  left: SnapshotOut;
  right: SnapshotOut;
  diff: Record<string, Record<string, number | null>>;
  notes: string[];
}

// 时间窗以 filters 里的伪条目存在（0096 无 days 列，加列被禁）——前端同样从这里读写。
export const TIME_FILTER_FIELD = "time";
export function pickDays(filters: ReportFilter[], fallback = 30): number {
  for (const f of filters) {
    if (f.field === TIME_FILTER_FIELD && f.op === "days") {
      const n = Number(f.value);
      if (Number.isFinite(n) && n >= 1 && n <= 366) return n;
    }
  }
  return fallback;
}
export function withDays(filters: ReportFilter[], days: number): ReportFilter[] {
  const rest = filters.filter((f) => f.field !== TIME_FILTER_FIELD);
  return [...rest, { field: TIME_FILTER_FIELD, op: "days", value: days }];
}

// ── G30 企业邮件报告（report_email_services.py 为准，W2 dev-report）────────────────
//
// 三入口：预览（GET，只读，缺内容位降级 200+note 不 403）/ 测试发送（POST，真发，
// stub 恒 sent=False）/ 定时发送（http=None，只给 schedule 派发，前端不直连）。
// 诚实口径：stub 模式每条回执 sent=False + error=「stub 模式未真实发送」，绝不谎称
// 「发送成功」；率值分母 0 是 None，后端 _fmt_rate 画「算不出」，前端不碰这个字符串。
// 渠道类型中文名进 shared/reportEmailVocab.ts（词表纪律），这里不各写一份。

/** 预览出参：服务端按已存定义现算现渲染的 Markdown 正文（调用方递不进正文）。 */
export interface ReportEmailPreviewOut {
  project_id: string;
  definition_id: string;
  markdown: string;          // 渲染好的邮件正文；缺内容位降级时为空串
  days: number | null;       // 时间窗天数；拿不到 = null（不画 0）
  scanned: number;           // 服务端扫到的行数；「共 N 行」只认这个
  caliber_version: string;   // 口径版本（空串 = 没取到，不装知道）
  note: string;              // 降级说明（缺内容位/未出数）；ok 恒真的诚实口径靠它
}

/** 单渠道回执（与后端 ChannelSendResult 同形）。sent=真的走了发送动作；stub 下恒 False。 */
export interface ChannelSendResult {
  channel_id: string;
  name: string;
  type: string;              // WEBHOOK/DINGTALK/WECOM/FEISHU/EMAIL；翻名走 shared 词表
  sent: boolean;             // stub 恒 false——没发就不许谎称发了
  ok: boolean;
  latency_ms: number;
  error: string | null;      // 失败原因原话；stub 下是「stub 模式未真实发送」
  raw: string | null;
}

/** 测试发送出参：逐渠道如实回执；stub=True 时 results 里每条 sent 恒 False。 */
export interface ReportEmailTestSendOut {
  project_id: string;
  definition_id: string;
  stub: boolean;             // 是否 stub 模式（缺省 true，TP_REPORT_EMAIL_STUB=0 才关）
  results: ChannelSendResult[];
}

/** D693（缺口 A7）：某报表定义配置的收件人/抄送（未配置 = 空列表，发送回落渠道 to_addr）。 */
export interface ReportEmailRecipientsOut {
  project_id: string;
  definition_id: string;
  recipients: string[];
  cc: string[];
}

export const analysisApi = {
  caseTrend: (projectId: string, days = 30) =>
    get<CaseTrendOut>("/analysis/case-trend" + qs({ project_id: projectId, days }), { silent: true }),
  caseCount: (projectId: string, dim: CaseCountDim) =>
    get<CaseCountOut>("/analysis/case-count" + qs({ project_id: projectId, dim }), { silent: true }),
  planTrend: (projectId: string, limit = 20) =>
    get<PlanTrendOut>("/analysis/plan-trend" + qs({ project_id: projectId, limit }), { silent: true }),
  savedReports: (projectId: string) =>
    get<AnalysisReportListOut>("/analysis/saved-reports" + qs({ project_id: projectId }), { silent: true }),
  saveReport: (body: SaveReportIn) =>
    post<AnalysisReportItem>("/analysis/saved-reports", body),
  deleteReport: (projectId: string, reportId: string) =>
    post<{ items: never[] }>("/analysis/saved-reports/" + enc(reportId) + "/delete",
      { project_id: projectId, report_id: reportId }),

  // ── G09 报表构建器 ──
  reportCatalog: (projectId: string) =>
    get<ReportCatalogOut>("/analysis/report-catalog" + qs({ project_id: projectId }), { silent: true }),
  reportDefinitions: (projectId: string, tab: "mine" | "all") =>
    get<ReportDefinitionListOut>("/analysis/report-definitions" + qs({ project_id: projectId, tab })),
  reportDefinitionCreate: (body: ReportDefinitionIn) =>
    post<ReportDefinitionItem>("/analysis/report-definitions", body),
  reportDefinitionUpdate: (definitionId: string, body: ReportDefinitionUpdateIn) =>
    patch<ReportDefinitionItem>("/analysis/report-definitions/" + enc(definitionId), body),
  reportDefinitionDelete: (projectId: string, definitionId: string) =>
    post<ReportDefinitionListOut>("/analysis/report-definitions/" + enc(definitionId) + "/delete",
      { project_id: projectId, definition_id: definitionId }),
  // 复制定义（缺口 P2「报表复制」）：name 缺省后端自动「原名称 副本」，传了就用传的。
  reportDefinitionDuplicate: (projectId: string, definitionId: string, name?: string) =>
    post<ReportDefinitionItem>("/analysis/report-definitions/" + enc(definitionId) + "/duplicate",
      { project_id: projectId, definition_id: definitionId, ...(name ? { name } : {}) }),
  reportData: (projectId: string, definitionId: string, days?: number) =>
    get<ReportDataOut>("/analysis/report-definitions/" + enc(definitionId) + "/data"
      + qs({ project_id: projectId, definition_id: definitionId, days })),
  reportPreview: (body: ReportPreviewIn) =>
    post<ReportDataOut>("/analysis/report-definitions/preview", body),
  reportExport: (body: ReportExportIn) =>
    post<ReportExportOut>("/analysis/report-definitions/export", body),

  // ── G09 历史快照 ──
  snapshotCreate: (projectId: string, definitionId: string, days?: number) =>
    post<SnapshotOut>("/analysis/report-history",
      { project_id: projectId, definition_id: definitionId, days }),
  snapshotList: (projectId: string, definitionId?: string) =>
    get<SnapshotListOut>("/analysis/report-history"
      + qs({ project_id: projectId, definition_id: definitionId })),
  snapshotGet: (projectId: string, snapshotId: string) =>
    get<SnapshotOut>("/analysis/report-history/" + enc(snapshotId)
      + qs({ project_id: projectId, snapshot_id: snapshotId })),
  snapshotDelete: (projectId: string, snapshotId: string) =>
    post<SnapshotListOut>("/analysis/report-history/" + enc(snapshotId) + "/delete",
      { project_id: projectId, snapshot_id: snapshotId }),
  snapshotCompare: (projectId: string, leftId: string, rightId: string) =>
    post<SnapshotCompareOut>("/analysis/report-history/compare",
      { project_id: projectId, left_id: leftId, right_id: rightId }),
  // G30 企业邮件报告两枚 HTTP 腿（定时发送 http=None 只给 schedule，前端不直连）。
  /** 预览邮件正文：GET，只读；缺内容位后端降级 200+note（不 403），前端画说明条。 */
  reportEmailPreview: (projectId: string, definitionId: string) =>
    get<ReportEmailPreviewOut>("/analysis/report-definitions/" + enc(definitionId)
      + "/email-preview" + qs({ project_id: projectId }), { silent: true }),
  /** 测试发送：POST，按点名的渠道真发一次带「测试」横幅的正文；stub 下不真发如实回执。 */
  reportEmailTestSend: (projectId: string, definitionId: string, channelIds: string[]) =>
    post<ReportEmailTestSendOut>("/analysis/report-definitions/" + enc(definitionId)
      + "/email-test-send", { project_id: projectId, definition_id: definitionId,
        channel_ids: channelIds }),
  /** D693（缺口 A7）：读某报表定义的收件人/抄送配置。 */
  reportEmailRecipients: (projectId: string, definitionId: string) =>
    get<ReportEmailRecipientsOut>("/analysis/report-definitions/" + enc(definitionId)
      + "/email-recipients" + qs({ project_id: projectId }), { silent: true }),
  /** D693（缺口 A7）：配置某报表定义的收件人/抄送（空列表 = 清除）。 */
  reportEmailRecipientsSet: (projectId: string, definitionId: string,
    recipients: string[], cc: string[]) =>
    put<ReportEmailRecipientsOut>("/analysis/report-definitions/" + enc(definitionId)
      + "/email-recipients", { project_id: projectId, definition_id: definitionId,
        recipients, cc }),
};
