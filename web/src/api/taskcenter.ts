// 任务中心前端镜像（D196）。后端 app/modules/taskcenter/services.py 为准。
import { get, post, put } from "./client";

export type TaskSummary = {
  total: number;
  queued: number;
  running: number;
  passed: number;
  failed: number;
  error: number;
  cancelled: number;
  active: number;
  // D420：通过率分母＝后端权威 executed 变量本体（passed+failed+error+fake_error，
  // 不含 cancelled；见 services.task_summary）。前端只读不拼：分子分母都来自回执，
  // 0 是合法读数（无分母），缺字段才是「没取到」。
  executed: number;
  pass_rate: number;
  avg_elapsed_ms: number | null;
};

export type TaskRow = {
  id: string;
  project_id: string;
  subject_type: string;
  subject_id: string;
  subject_name: string;
  env_name: string | null;
  trigger: string;
  status: string;
  elapsed_ms: number | null;
  error: string | null;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string | null;
  started_at: string | null;
  finished_at: string | null;
  cancel_requested: boolean;
  queue_position: number | null;
  can_stop: boolean;
  can_rerun: boolean;
};

export type TaskDetail = TaskRow & {
  stats: Record<string, unknown> | null;
  step_counts: Record<string, number>;
};

export type TaskQueue = { available: boolean; queue_length: number; items: TaskRow[] };
export type TaskPage = { items: TaskRow[]; total: number | null };

/** D237：批量停止的逐条分账（stopped + skipped + failed = 去重后的请求条数）。 */
export type TaskBatchStopOut = {
  ok: boolean;
  stopped: number;
  skipped: number;
  stopped_ids: string[];
  skipped_ids: string[];
  failed: Array<{ run_id: string; code: string; message: string }>;
};

/** D381 首刀：报告保留期 dry-run 回执（只报「将清理多少」，不删除任何东西）。 */
export type RetentionPreview = {
  retention_days: number;
  cutoff: string | null;
  terminal_total: number;
  would_archive: number;
  would_archive_steps: number;
  would_archive_artifacts: number;
  note: string;
};

/** D389 第二刀：真清理回执。DB 三张热表影响行数各报各的（archived_runs/steps/artifacts），
 *  盘上真 unlink 掉的文件数（archived_artifact_files，可能与 DB 制品行数不等＝如实报盘）＋
 *  越界守卫跳过的坏 ref 数（skipped_bad_ref，这些字节没删也不该删）。 */
export type RetentionCleanupOut = {
  retention_days: number;
  cutoff: string | null;
  archived_runs: number;
  archived_steps: number;
  archived_artifacts: number;
  archived_artifact_files: number;
  skipped_bad_ref: number;
  note: string;
};

/** D389 第二刀：写全局保留期（kv_setting 单值，无项目作用域）回执。 */
export type RetentionSetOut = {
  retention_days: number;
  source: string;
  note: string;
};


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

export const taskCenterApi = {
  summary: (projectId: string) =>
    get<TaskSummary>("/task-center/summary" + qs({ project_id: projectId })),
  list: (q: { project_id: string; state?: "active" | "finished"; subject_type?: string;
              trigger?: string; keyword?: string; filter?: string;
              current: number; size: number }) =>
    get<TaskPage>("/task-center/tasks" + qs(q)),
  queue: (projectId: string) =>
    get<TaskQueue>("/task-center/queue" + qs({ project_id: projectId })),
  detail: (projectId: string, runId: string) =>
    get<TaskDetail>("/task-center/tasks/" + enc(runId) + qs({ project_id: projectId })),
  stop: (projectId: string, runId: string) =>
    post<{ ok: boolean; status: string }>("/task-center/tasks/" + enc(runId) + "/stop",
      { project_id: projectId, run_id: runId }),
  /** D237：批量停止（缺 id 整批 404；已结束/取消中的进 skipped，不逐条报错）。 */
  batchStop: (projectId: string, runIds: string[]) =>
    post<TaskBatchStopOut>("/task-center/tasks/batch-stop",
      { project_id: projectId, run_ids: runIds }),
  rerun: (projectId: string, runId: string) =>
    post<{ run_id: string; status: string }>("/task-center/tasks/" + enc(runId) + "/rerun",
      { project_id: projectId, run_id: runId }),
  /** D381 首刀：报告保留期 dry-run 预览（保留天数缺省走 90；只报将清理多少，不删除）。 */
  retentionPreview: (projectId: string, retentionDays?: number) =>
    get<RetentionPreview>("/task-center/retention-preview" + qs({
      project_id: projectId, retention_days: retentionDays,
    })),
  /** D389 第二刀：真清理（删某项目过期终态 run 的明细/制品/磁盘字节）。
   *  二次确认门：`confirmDays` 必须等于本次解析出的保留期，否则后端 409。 */
  retentionCleanup: (projectId: string, confirmDays: number, retentionDays?: number) =>
    post<RetentionCleanupOut>("/task-center/retention-cleanup", {
      project_id: projectId, confirm_retention_days: confirmDays,
      retention_days: retentionDays,
    }),
  /** D389 第二刀：写**全局**保留期（kv_setting 单值，无 projectId）。 */
  retentionSet: (days: number) =>
    put<RetentionSetOut>("/task-center/retention", { retention_days: days }),
};

export const TASK_STATUS_META: Record<string, { label: string; color: string }> = {
  queued: { label: "排队中", color: "default" },
  running: { label: "运行中", color: "processing" },
  passed: { label: "通过", color: "success" },
  failed: { label: "失败", color: "error" },
  error: { label: "错误", color: "warning" },
  cancelled: { label: "已取消", color: "default" },
};

export const SUBJECT_LABELS: Record<string, string> = {
  scenario: "场景",
  api_case: "接口用例",
  api_definition: "接口",
  ui_case: "UI 用例",
  adb_case: "ADB 用例",
};

export const TRIGGER_LABELS: Record<string, string> = {
  manual: "手动",
  debug: "调试",
  schedule: "定时",
  agent: "Pilot",
  webhook: "Webhook",
};
