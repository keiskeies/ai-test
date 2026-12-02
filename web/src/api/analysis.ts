// 分析域前端镜像（D343 / 审计 A2）。后端 app/modules/analysis/{services,schemas}.py 为准。
//
// 四条只读端点（case-trend / case-count / plan-trend / saved-reports）都是 GET，
// 缺内容权限位时后端返回「空 + 说明」不 403（一块卡降级不拖垮整页），所以这里
// 用 silent 请求，页面自己把「没取到」画成说明条，不拿 0 冒充实测值。
import { get, post } from "./client";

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
};
