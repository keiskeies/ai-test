// 性能报告详情增强读面（4.4 / G29）——后端 app/modules/performance/report_services.py 的镜像。
// 与 api/performance.ts（E1 的文件）刻意分家：这里只镜像我这条新读腿
// GET /performance-reports/{run_id}/detail，字段与后端 PerfReportDetailOut 逐字段一致。
import { get } from "./client";

export type PerfReportErrorBucket = {
  kind: "failed" | "error";
  label: string;
  count: number;
  share: number;                   // 占总请求 0..1；total=0 时整个列表为空（没有假 0% 柱）
};

export type PerfReportPoint = {
  second: number;
  requests: number;
  success: number;
  rps: number;
  avg_ms: number;
  failed: number;
  error: number;
};

export type PerfReportEnv = {
  state: "bound" | "none" | "missing";
  env_id: string | null;
  name: string | null;
  detail: string;
};

export type PerfReportPool = {
  state: "not_collected";
  note: string;
};

/** 汇总字段与 /performance-runs 列表行（PerfRun）同名同值——同一行 perf_run，不重算。
 *  比 PerfRun 少 `passed`/`samples`、多 4.4 的新增段（samples_enough 起）。 */
export type PerfReportDetail = {
  id: string;
  project_id: string;
  case_id: string;
  case_name: string;
  status: string;                  // passed | failed | error
  total_requests: number;
  success: number;
  failed: number;
  error: number;
  avg_ms: number;
  min_ms: number;
  max_ms: number;
  p50_ms: number;
  p90_ms: number;
  p95_ms: number;
  p99_ms: number;
  rps: number;
  error_rate: number;              // 0..1，展示时乘 100
  duration_seconds: number;
  actual_seconds: number;
  concurrency: number;
  env_id: string | null;
  error_message: string | null;
  created_by: string | null;
  created_at: string | null;
  // ── 4.4 新增 ──
  /** false = 本场零请求，分位列的 0.0 是占位：画「样本不足」，不画 0（D10）。 */
  samples_enough: boolean;
  error_distribution: PerfReportErrorBucket[];
  time_series: PerfReportPoint[];
  environment: PerfReportEnv;
  resource_pool: PerfReportPool;
  summary_note: string;
};

const enc = encodeURIComponent;

export const perfReportApi = {
  detail: (runId: string, projectId: string) =>
    get<PerfReportDetail>("/performance-reports/" + enc(runId) + "/detail?project_id=" + enc(projectId)),
};
