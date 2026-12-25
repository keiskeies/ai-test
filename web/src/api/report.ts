// 报告中心查询面（§11.4.15/§11.4.16）：列表 + 详情 + 单步明细。
// 出参手写的原因与 api.ts 相同：后端 report_* 返回类型标注为 BaseModel，
// OpenAPI 里 200 响应是 unknown（schema.d.ts 提不出行类型），入参 query 仍引生成物。
import { del, get, patch, post } from "./client";
import type { operations } from "./schema";
import type { Page } from "./api";

type ReportListQuery = operations["get_report_list_api_v1_reports_get"]["parameters"]["query"];
type StepDetailQuery = operations["get_report_step_detail_api_v1_reports__run_id__steps_get"]["parameters"]["query"];

const enc = encodeURIComponent;

function qs(o: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  return q.toString();
}

/** 列表行（ReportListItemOut）：pass_rate = pass/(total-skip)，分母 ≤0 时为 null（画「-」）。 */
export interface ReportRow {
  id: string;
  subject_name: string;
  // P1-5 裁定 A：重命名后的报告名（run_record.title）。null/缺省 = 从未重命名，显示回落
  // subject_name 快照（§14 自包含）。存储位由 lead 落（迁移 0113），落好前后端才出这个键。
  title?: string | null;
  subject_type: string;
  report_type: string;
  trigger: string;
  env_name: string | null;
  created_by_name: string | null;
  status: string;
  stats: Record<string, unknown> | null;
  pass_rate: number | null;
  elapsed_ms: number | null;
  started_at: string | null;
  // D813：MS 接口报告列头有「创建时间 / 结束时间」；后端 report_list 直接透传 run_record 的
  // created_at / finished_at（未结束的运行 finished_at 为 null，页面画「—」不编时刻）。
  created_at?: string | null;
  finished_at?: string | null;
}

/** 步骤摘要（ReportStepSummary）：数据集步折成 1 节点，pass_rows/total_rows 供「3/10」展示。 */
export interface ReportStepSummary {
  step_key: string;
  kind: string;
  status: string;
  parent_step_key: string | null;
  subject_name: string | null;
  elapsed_ms: number | null;
  attempts: number;
  row_no: number;
  pass_rows: number | null;
  total_rows: number | null;
  /** 0140：导出模板的逐步骤明细字段（后端从 run_step_result.detail 现算，兼容可选）。
   *  存量报告/归档报告缺 detail 时为空；导出画「—」不编。 */
  request_method?: string | null;
  request_url?: string | null;
  request_summary?: string | null;
  request_size?: number | null;
  response_status?: number | null;
  response_size?: number | null;
  assertions_total?: number | null;
  assertions_passed?: number | null;
}

/** D682 ⑤「标记为已知问题」（S-1）：这一步这一次的失败，人已经认过了。
 *  平铺在报告载荷里、不折进 `steps`：`steps` 是**按节点折叠**的形状（数据集步的
 *  row_no 恒 0、只贡献 pass_rows/total_rows），而标记是**逐行**事实 —— 逐行的事实
 *  装进逐节点的形状里就只有两种错法（丢掉 row_no>0 的标记，或给每个节点配一个数组）。
 *  `marked_by` 是 id、`marked_by_name` 是后端 join 出的姓名：人是可能被删的，那时姓名
 *  是 null 而不是把一串 uuid 顶到界面上（后端 compare_services._mark_out 同一口径）。 */
export interface StepKnownIssue {
  step_key: string;
  row_no: number;
  note: string | null;
  marked_by: string;
  marked_by_name: string | null;
  /** 裸串（无偏移），与同载荷的 started_at / finished_at 同形状 —— 渲染一律走 shared/timefmt。 */
  marked_at: string | null;
}

/** 详情（ReportGetOut）：summary_graph/steps/artifacts 全部来自执行时快照（§14 自包含）。 */
/** P1-5 写面回执（ReportUpdateOut）：id + 改后的 title/hidden。调用方据此刷新列表。 */
export interface ReportUpdateResult {
  id: string;
  title: string | null;
  hidden: number;
}

/** P1-12：报告 console Tab 的一条步骤日志块（后端 ReportConsoleLine 镜像）。
 *  按步骤聚合（不是逐行）；offloaded=true 表示日志正文已外置成制品，lines 只有 head 开头。 */
export interface ReportConsoleEntry {
  step_key: string;
  row_no: number;
  subject_name: string | null;
  lines: string[];
  offloaded?: boolean;
  ref?: string | null;
  bytes?: number | null;
}

export interface ReportDetail {
  id: string;
  subject_name: string;
  // P1-5 裁定 A：重命名后的报告名（run_record.title）。null/缺省 = 从未重命名，回落 subject_name。
  title?: string | null;
  subject_type: string;
  /** L-1：执行对象的 id，报告页据此把对象名链回用例/场景详情（shared/subjectRoute.ts）。
   *  列表行（ReportRow）**没有**这一格，也刻意不加——理由写在后端 `ReportGetOut` 的注释里：
   *  报告中心行首链接的去处是报告本身，那一格已经名花有主。 */
  subject_id: string;
  report_type: string;
  trigger: string;
  env_id: string | null;
  env_name: string | null;
  created_by_name: string | null;
  /** P1⑨：本次运行用的资源池（③ 落进 request_snapshot 的 id+名，report_services 从快照读）。
   *  后端恒发这两键；没选池 = null，画「—」不编（诚实口径）。 */
  resource_pool_id: string | null;
  resource_pool_name: string | null;
  status: string;
  error: string | null;
  /** D422 归因列（shared/failure_kind.py 词表）。null = 未判定（含存量行）。 */
  failure_kind: string | null;
  started_at: string | null;
  finished_at: string | null;
  elapsed_ms: number | null;
  stats: Record<string, unknown> | null;
  pass_rate: number | null;
  summary_graph: Record<string, unknown> | null;
  steps: ReportStepSummary[];
  /** D682 ⑤：这一步被谁认成已知问题（空数组 = 没人标过，不是「取不到」）。
   *  后端恒发这个键（report_services.ReportGetOut.known_issues 有 default_factory），
   *  所以这里不是可选字段 —— 写成 `?` 会让每个读它的地方多一个 `?? []`，
   *  而那个 `?? []` 从此没人能验证它挡的是哪种真实情况。 */
  known_issues: StepKnownIssue[];
  artifacts: Array<{
    step_key: string | null;
    kind: string;
    ref: string;
    bytes: number | null;
    created_at: string | null;
  }>;
  /** P1-12：console 日志聚合（可选：老响应/旧夹具没有这一键 → 页面按空处理）。 */
  console?: ReportConsoleEntry[];
  /** 热表查空回落冷表时为 true：console 日志已随保留期 shed，不是「没有日志」。 */
  console_archived?: boolean;
}

/** 单步明细（ReportStepDetailOut）：detail = {request, response, assertions, logs, script?}。 */
export interface ReportStepDetail {
  step_key: string;
  kind: string;
  status: string;
  row_no: number;
  parent_step_key: string | null;
  subject_name: string | null;
  elapsed_ms: number | null;
  attempts: number;
  vars_snapshot: Record<string, unknown> | null;
  detail: Record<string, unknown> | null;
}

// D682 ⑤：失败步的「上次成功对照」（GET /runs/{run_id}/step-compare，后端
// execution/compare_services.py）。手写形状的理由与上面 ReportStepDetail 相同：
// 出参标注是 RunStepCompareOut（不是 BaseModel），但本仓 gen:api 平时不跑，
// 按既有约定在手写 api 层补形状；字段名与后端逐字一致，下次 gen 合流不漂移。

/** 对照的一侧。`offloaded` 是**逐样**记的（"response" / "response.body" / "logs"），
 *  不是整侧一个 bool —— 后端按样判可比性，前端若按整侧判会把还在的请求体也说成不可比。 */
export interface CompareSide {
  run_id: string;
  started_at: string | null;
  trigger: string | null;
  subject_name: string | null;
  step_kind: string;
  run_status: string;
  step_status: string;
  elapsed_ms: number | null;
  /** 这一步"做了什么"的一句话（UI/ADB 步只有这一样 + 断言，没有 HTTP 报文）。 */
  message: string | null;
  request: Record<string, unknown> | null;
  response: Record<string, unknown> | null;
  assertions: Record<string, unknown>[];
  offloaded: string[];
  truncated: boolean;
}

/** 差异列的一行。`comparable === false` 是「**没法比**」，与 `comparable === true` 且
 *  `changed === false` 的「比过了、一样」是两句话 —— 界面必须分开画（口径纪律）。
 *  `changed` 独立成格而不是让界面去数 `diff_keys.length`：耗时这类项没有键可比。 */
export interface CompareField {
  key: string;
  label: string;
  comparable: boolean;
  changed: boolean;
  diff_keys: string[];
  note: string | null;
}

/** 取不到基线时的四种状态，各有各的话（后端一律 200，不画假空）：
 *  ok / no_baseline（往前找完没有「同一步且通过」的）/ no_step（这类执行不产步骤明细，
 *  或指针指到了不落明细的节点）/ archived（明细已过报告保留期）。 */
export type CompareStatus = "ok" | "no_baseline" | "no_step" | "archived";

export interface RunStepCompare {
  compare_status: CompareStatus;
  reason: string | null;
  current: CompareSide | null;
  baseline: CompareSide | null;
  fields: CompareField[];
  /** 往前扫了几次执行（后端窗口上限见 COMPARE_SCAN_RUNS）。界面**不**自己拼这句：
   *  「往前找了 N 次、各卡在哪道门上」由后端的 `reason` 原样发过来（那些数只有后端知道），
   *  这里留着是给单测与以后可能的「扫得太浅」排查用，画面上不出现第二个数字出处。 */
  candidates_scanned: number;
  /** 基线命中在第几次（1 起）；没命中 = null。 */
  baseline_at: number | null;
  /** 这次比上次慢了多少毫秒（正 = 更慢）。单位/精度走 `shared/numfmt.fmtDuration`。
   *  null = 没法算（任一侧没有耗时），与 0（一样快）是两句话 —— 0 要画「持平」不是「—」。 */
  elapsed_delta_ms: number | null;
}

// D215：filter（高级搜索条件组 JSON 串）后端已加进 ReportListIn，而 schema.d.ts 要等
// gen:api 重画（会自起后端抢 8321，与 D47-b 同笔账）。照 scene.ts 的手写镜像约定在派生
// 类型上显式补键，字段名与后端 `ReportListIn.filter` 逐字一致，下次 gen 合流不漂移。
export type ReportListFilter = Pick<ReportListQuery, "project_id"> & Partial<Omit<ReportListQuery, "project_id">>
  & { filter?: string; report_group?: "all" | "scene" | "case" };

export const reportApi = {
  /** 报告列表：默认不含 trigger=debug（Review Focus 11：报告是结论，调试看运行记录页）。 */
  list: (f: ReportListFilter) =>
    get<Page<ReportRow>>("/reports?" + qs(f), { silent: true }),

  /** 报告详情：概要 + summary_graph 快照 + 步骤摘要 + 制品（资产删了也完整可读）。 */
  get: (projectId: string, runId: string) =>
    get<ReportDetail>("/reports/" + enc(runId) + "?project_id=" + enc(projectId)),

  /** P1-5 裁定 D 写面（后端 execution/report_services.py::report_update，迁移 0113）：
   *  重命名 = 只加 title（run_record 本体不可变，快照名仍在）；删除 = hidden=1 的隐藏投影，
   *  **run_record 永不物理删，没有 DELETE 端点**。两个动作合一在一条 PATCH，给哪个改哪个；
   *  都不给后端 422（不让人「点了个寂寞」还被当成功）。权限位 api:run:update。 */
  update: (q: { project_id: string; run_id: string; title?: string | null; hidden?: 0 | 1 }) => {
    const { run_id, ...body } = q;
    return patch<ReportUpdateResult>("/reports/" + enc(run_id), body);
  },

  /** 0133：批量从报告列表移除（hidden=1 的隐藏投影，run_record 永不物理删；全有或全无）。
   *  与 report_update 同一权限位 api:run:update。 */
  batchHide: (q: { project_id: string; run_ids: string[] }) =>
    post<{ ok: boolean; updated: number }>("/reports/batch-hide", q),

  /** 单步明细：row_no=0 为节点整体行；数据集步按行取明细传具体 row_no。 */
  stepDetail: (q: Pick<StepDetailQuery, "project_id" | "step_key"> & { run_id: string; row_no?: number }) => {
    const { run_id, ...rest } = q;
    return get<ReportStepDetail>("/reports/" + enc(run_id) + "/steps?" + qs(rest));
  },

  /** D682 ⑤：失败步的「上次成功对照」。路径上的 run_id 是**这次**（当前侧），
   *  基线由后端在同对象的历史执行里往前找（判据见后端 execution/compare_services.py）。
   *  silent：这是失败详情面板上的一块补充信息，取不到时由面板自己说"没取到"（三态不混用），
   *  不该再叠一条全局 toast（同 list 的 silent 口径）。 */
  stepCompare: (q: { project_id: string; run_id: string; step_key: string; row_no?: number }) => {
    const { run_id, ...rest } = q;
    return get<RunStepCompare>("/runs/" + enc(run_id) + "/step-compare?" + qs(rest), { silent: true });
  },

  /** D682 ⑤：把这一步的失败认成「已知问题」。**只记操作人与备注**——通过率、运行状态、
   *  `fake_error` 一律不动（业主 2026-12-15 裁定「新列不改口径」，后端由
   *  tests/test_d682_step_known_issue.py ① 钉成断言，前端这边因此也不许跟着刷任何统计）。
   *  再标一次 = 改备注（后端幂等，操作人保持最早那个人），不是叠一条、也不是 409。
   *  权限位 `api:run:update`：缺位时那颗钮**不渲染**（写入口隐藏不是禁用），所以这里
   *  不为 403 特判 —— 真拿到 403 就该让人看到后端那句原话（权限刚被收走这种情况）。 */
  markKnownIssue: (q: { project_id: string; run_id: string; step_key: string; row_no?: number; note?: string | null }) => {
    const { run_id, ...body } = q;
    return post<StepKnownIssueResult>("/runs/" + enc(run_id) + "/steps/" + enc(q.step_key) + "/known-issue", body);
  },

  /** 撤销标记。后端幂等（本来没标也回 200 + marked=false），所以调用方不必先确认标过没标过。
   *  带体 DELETE 是本仓的入参约定（project_id 从 body 读，见 client.ts:125），不是后端特例。 */
  clearKnownIssue: (q: { project_id: string; run_id: string; step_key: string; row_no?: number }) => {
    const { run_id, ...body } = q;
    return del<StepKnownIssueResult>("/runs/" + enc(run_id) + "/steps/" + enc(q.step_key) + "/known-issue", body);
  },
};

/** 标/销两个端点的出参（后端 KnownIssueOut，两个端点同一个模型）。
 *  `marked` 是**这次调用之后**的状态：标 ⇒ true、销 ⇒ false。留着而不是让调用方自己推断，
 *  是因为撤销幂等 —— 「我发了撤销」推不出「本来标着吗」，而界面要区分的是现在的状态。 */
export interface StepKnownIssueResult {
  ok: boolean;
  step_key: string;
  row_no: number;
  marked: boolean;
  note: string | null;
  marked_by: string | null;
  marked_by_name: string | null;
  marked_at: string | null;
}
