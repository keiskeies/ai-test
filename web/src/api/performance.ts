// 性能模块前端镜像（D293；后端 app/modules/performance/ 为准）。
// gen:api 禁跑（会自起后端抢业主 :8321），且这些端点返回标注多为具体 Pydantic 模型，
// 这里手写与后端 schemas.py 逐字段一致的交集；后端字段一改，页面消费点先编译报错。
import { get, patch, post } from "./client";
import type { Page } from "./api";

export type PerfAssertion = {
  type: string;
  path?: string | null;
  expected?: unknown;
  enabled?: boolean;
};

// headers 的键值对宽度只有 2 元（与后端同窄）：口径与宽度声明的唯一权威是
// backend/app/shared/pairs.py 的 pair_problems(allow_meta=False)；这里写第三/四位会被 422。
export type PerfCase = {
  id: string;
  project_id: string;
  name: string;
  method: string;
  url: string;
  headers: string[][];
  body: { type: string; content: string | null };
  assertions: PerfAssertion[];
  concurrency: number;
  duration_seconds: number;
  ramp_up_seconds: number;
  think_time_seconds: number;
  timeout_ms: number;
  env_id: string | null;
  tags: string[];
  description: string | null;
  status: string;                    // normal | recycled
  project_public: boolean;
  created_by?: string | null;
  created_by_name?: string | null;
  updated_at?: string | null;
  last_run_id?: string | null;
  last_run_status?: string | null;   // passed | failed | error
  last_run_at?: string | null;
  version_id?: string | null;
  version_name?: string | null;
};

export type PerfSample = {
  id: string;
  run_id: string;
  second: number;
  requests: number;
  success: number;
  failed: number;
  error: number;
  rps: number;
  avg_ms: number;
};

/** 执行记录 = 报告（后端 PerfRunOut 同一形状；列表不带 samples，详情带）。 */
export type PerfRun = {
  id: string;
  project_id: string;
  case_id: string;
  case_name: string;
  status: string;                    // passed | failed | error
  total_requests: number;
  success: number;
  failed: number;
  error: number;
  passed: number;                    // == success
  avg_ms: number;
  min_ms: number;
  max_ms: number;
  p50_ms: number;
  p90_ms: number;
  p95_ms: number;
  p99_ms: number;
  rps: number;
  error_rate: number;                // 0..1，展示时乘 100
  duration_seconds: number;
  actual_seconds: number;
  concurrency: number;
  env_id?: string | null;
  error_message?: string | null;
  created_by?: string | null;
  created_at?: string | null;
  samples: PerfSample[];
};

export type PerfCaseCreateBody = {
  project_id: string;
  name: string;
  method: string;
  url: string;
  // 同上：只认 2 元键值对，见 PerfCase 上方注释（D379）。
  headers?: string[][];
  body?: { type: string; content: string | null };
  assertions?: PerfAssertion[];
  concurrency?: number;
  duration_seconds?: number;
  ramp_up_seconds?: number;
  think_time_seconds?: number;
  timeout_ms?: number;
  env_id?: string | null;
  tags?: string[];
  description?: string | null;
  project_public?: boolean;
  version_id?: string | null;
};

export type PerfCaseUpdateBody = Omit<Partial<PerfCaseCreateBody>, "project_id"> & {
  project_id: string;
  case_id: string;
  env_id_set?: boolean;
  description_set?: boolean;
  version_id?: string | null;
  version_set?: boolean;
};

export type PerfRunOut = {
  run_id: string;
  status: string;
  passed: boolean;
  total_requests: number;
  success: number;
  failed: number;
  error: number;
  rps: number;
  error_rate: number;
};

const enc = encodeURIComponent;

function qs(o: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  return q.toString();
}

export type ConvertDiscard = {
  field: string;
  reason: string;
};

export type PerfCaseConvertOut = {
  perf_case: PerfCase;
  source: { kind: string; id: string; name: string };
  discarded: ConvertDiscard[];
};

export const perfApi = {
  list: (projectId: string,
         opts: { recycled?: boolean; cursor?: string; size?: number; version_id?: string;
                 keyword?: string } = {}) =>
    get<Page<PerfCase>>("/performance-cases?" + qs({ project_id: projectId, ...opts }), { silent: true }),

  get: (caseId: string, projectId: string) =>
    get<PerfCase>("/performance-cases/" + enc(caseId) + "?project_id=" + enc(projectId)),

  create: (body: PerfCaseCreateBody) =>
    post<PerfCase>("/performance-cases", body),

  update: (caseId: string, body: PerfCaseUpdateBody) =>
    patch<PerfCase>("/performance-cases/" + enc(caseId), body),

  remove: (caseId: string, body: { project_id: string; case_id: string }) =>
    post<{ ok: boolean }>("/performance-cases/" + enc(caseId) + "/delete", body),

  restore: (caseId: string, body: { project_id: string; case_id: string }) =>
    post<PerfCase>("/performance-cases/" + enc(caseId) + "/restore", body),

  copy: (caseId: string, body: { project_id: string; case_id: string; name?: string }) =>
    post<PerfCase>("/performance-cases/" + enc(caseId) + "/copy", body),

  deleteReport: (runId: string, body: { project_id: string; run_id: string }) =>
    post<{ ok: boolean }>("/performance-reports/" + enc(runId) + "/delete", body),

  run: (caseId: string, body: { project_id: string; case_id: string }) =>
    post<PerfRunOut>("/performance-cases/" + enc(caseId) + "/run", body),

  runs: (projectId: string, caseId?: string, cursor?: string) =>
    get<Page<PerfRun>>("/performance-runs?" + qs({ project_id: projectId, case_id: caseId, cursor, size: 200 }), { silent: true }),

  report: (runId: string, projectId: string) =>
    get<PerfRun>("/performance-reports/" + enc(runId) + "?project_id=" + enc(projectId)),

  // D365：接口用例/场景一键转压测。搬请求面（method/url/headers/body/timeout），
  // 搬不走的进 discarded 如实回显（性能域无 params/auth/assertions/提取器/数据集槽位）。
  convert: (body: {
    project_id: string;
    source_type: "api_case" | "scenario";
    source_id: string;
    name?: string;
  }) => post<PerfCaseConvertOut>("/performance-cases/convert", body),
};
