// UI 测试报告读面（G06 / 计划 §6.3）——后端 app/modules/ui_test/report_services.py 的镜像。
// 出参手写的原因与 api/report.ts 相同：后端 report_* 返回类型标注为 BaseModel，
// OpenAPI 里 200 响应是 unknown（schema.d.ts 提不出行类型），照 perfReport.ts 的手写镜像约定，
// 字段与后端 report_schemas.py 逐字段一致（UiReportListIn / UiReportItemOut / UiReportGetIn /
// UiReportGetOut / UiReportStepOut / UiReportArtifactOut）。
import { get, patch, post } from "./client";
import type { Page } from "./api";

/** 列表行（UiReportItemOut）。subject_name 是执行时快照——用例删了报告名还在（§14 自包含）。 */
export interface UiReportItem {
  id: string;
  subject_id: string;
  subject_name: string;
  /** P1-5 裁定 A：报告重命名后的标题（run_record.title）。null/缺省 = 从未重命名，
   *  显示回落 subject_name 快照（§14 自包含：用例删了历史名还在）。存储位由 lead 落（迁移 0113），
   *  落好前后端才出这个键；缺省时前端按 null 处理，不编造。 */
  title?: string | null;
  trigger: string;
  /** 2026-12：报告页同时收 ui_case 与 ui_scenario；缺省按 ui_case 兼容旧响应形状。 */
  subject_type?: string;
  env_name: string | null;
  created_by_name: string | null;
  status: string;
  stats: Record<string, unknown> | null;
  /** pass/(total−skip)，分母 ≤0 或缺 stats 时为 null（画「-」，不画假 0%）。 */
  pass_rate: number | null;
  /** 老数据缺耗时就是 null，不伪造 0（D10）。 */
  elapsed_ms: number | null;
  started_at: string | null;
  /** D834：行落库时刻（排队/入队）与结束时刻；与 started_at（真正开跑）不是同一格。
   *  queued/running 行 finished_at 为 null（前端画「—」，不拿 elapsed 现算）。 */
  created_at?: string | null;
  finished_at?: string | null;
}

/** 命令步（UiReportStepOut，R102 一命令一行）：step_key=命令 id、kind=命令类型。 */
export interface UiReportStep {
  step_key: string;
  kind: string;
  status: string;
  elapsed_ms: number | null;
  /** null = detail 没记（老行/半截行）；与「记了但为空」区分开。 */
  message: string | null;
  /** null = 没存；[] = 真·零断言。两态不许混写。 */
  assertions: unknown;
  /** 2026-12：步骤级动作参数快照（命令原始 JSON）；老行缺键 = null。 */
  command?: Record<string, unknown> | null;
  /** 2026-12：步骤日志行（message 原文数组）；老行缺键 = null。 */
  logs?: string[] | null;
}

/** 制品引用（UiReportArtifactOut）：ref 是 artifacts 根下相对路径。
 *  取字节走统一端点 GET /api/v1/artifacts/{run_id}/{name}?project_id=
 *  （shared/artifactSrc.ts::fetchArtifactBlob，R107：裸 href 不带 token 会 401）。 */
export interface UiReportArtifact {
  step_key: string | null;
  kind: string;
  ref: string;
  bytes: number | null;
  created_at: string | null;
}

/** 详情（UiReportGetOut）：steps 已按 "case" 快照的原生命令序回放，"case" 汇总节点不在其中。 */
export interface UiReportDetail {
  id: string;
  subject_id: string;
  subject_name: string;
  title?: string | null;
  trigger: string;
  /** 2026-12：ui_case | ui_scenario（对象链接按它去对应页面）。 */
  subject_type?: string;
  env_id: string | null;
  env_name: string | null;
  created_by_name: string | null;
  status: string;
  error: string | null;
  /** D422 归因列。null = 未判定（含存量行），前端如实显示「未分类」。 */
  failure_kind: string | null;
  started_at: string | null;
  finished_at: string | null;
  elapsed_ms: number | null;
  stats: Record<string, unknown> | null;
  pass_rate: number | null;
  summary_graph: Record<string, unknown> | null;
  /** 2026-12：报告总结（ui_report_meta，迁移 0128）；null = 没写过。 */
  summary?: string | null;
  steps: UiReportStep[];
  artifacts: UiReportArtifact[];
}

/** 列表入参（UiReportListIn）：cursor 与 current 是两套「我在哪」的真相，同传后端 400（D47-b）。
 *  页码模式请求永不带 cursor（useServerList 口径）。
 *  必须写成 type 别名而不是 interface：qs() 收 Record<string, unknown>，
 *  只有类型别名享受隐式索引签名（api/report.ts 的 ReportListFilter 同因同形）。 */
export type UiReportListQuery = {
  project_id: string;
  /** 0138：按对象类型筛（用例 / 场景）；缺省 = 两类都看（存量口径）。 */
  subject_type?: "ui_case" | "ui_scenario";
  status?: string;
  trigger?: string;
  /** ISO 8601；naive 按 UTC 解读（R62），与报告中心 daysAgoIso 同尺。 */
  since?: string;
  until?: string;
  /** 打 subject_name 快照列（后端 autoescape，%/_ 按字面量处理）。 */
  keyword?: string;
  /** 默认 false = 过滤 trigger=debug（Review Focus 11）；只 true 才上线，不传第二套默认。 */
  include_debug?: boolean;
  current?: number;
  size?: number;
}

const enc = encodeURIComponent;

function qs(o: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  return q.toString();
}

export const uiReportApi = {
  /** 列表：默认不含 trigger=debug；页码模式（current/size）带 total 给页脚，键集路径无 total 键。 */
  list: (f: UiReportListQuery) =>
    get<Page<UiReportItem>>("/ui-reports?" + qs(f), { silent: true }),

  /** 详情：概要 + 命令步明细 + 制品引用；跨项目/非 UI 资产的 run_id 一律 404（不泄露存在性）。 */
  get: (projectId: string, runId: string) =>
    get<UiReportDetail>("/ui-reports/" + enc(runId) + "?project_id=" + enc(projectId)),

  /** 2026-12：保存/清空报告总结（PATCH /ui-reports/{run_id}/summary，权限 api:run:update；
   *  上限 60000 字符，后端 422 超限）。summary=null 清空。 */
  updateSummary: (projectId: string, runId: string, summary: string | null) =>
    patch<{ ok: boolean; run_id: string; summary: string | null }>(
      "/ui-reports/" + enc(runId) + "/summary", { project_id: projectId, summary }),

  /** 2026-12：批量从列表移除（hidden 投影，不物理删——P1-5 裁定 D）。返回实际被隐藏的条数。 */
  batchHide: (projectId: string, runIds: string[]) =>
    post<{ ok: boolean; hidden: number }>("/ui-reports/batch-hide",
      { project_id: projectId, run_ids: runIds }),
};
