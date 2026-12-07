// D422 失败归因读模型的前端镜像（execution/failure_services.py 两个只读端点）。
//
// 【为什么手写】与 api.ts / report.ts 同一口径：这两个端点的返回类型标注是
// `BaseModel`（@service 投影层的通用签名），OpenAPI 里 200 响应是 unknown，
// schema.d.ts 提不出行类型。入参也没有 operation 可派生（同为 projection 层注册），
// 所以字段逐个手写，字段名与后端 Pydantic 模型逐字一致，下次 gen:api 合流不漂移。
//
// 【不重算】label / suggestion / suspect 全部来自响应：后端 `failure_kind.py` 是词表
// 真源，前端那份中文投影在 shared/failureVocab（契约门钉着两端一致）。本模块只做
// 「把 JSON 变成有类型的对象」，一个判断都不下——下了就是第二套口径。
import { get } from "./client";

const enc = encodeURIComponent;

function qs(o: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  return q.toString();
}

/** 分布入参（FailureDistributionIn）。project_id 是作用域参数，不是筛选项。
 *  写成 type 而不是 interface：qs() 收 `Record<string, unknown>`，interface 没有隐式
 *  索引签名会卡在类型层（report.ts 的 ReportListFilter 同理是 type 别名）。 */
export type FailureDistributionQuery = {
  project_id: string;
  /** 时间窗闭区间，按 COALESCE(started_at, created_at) 命中（D177 与报告中心同尺）。
   *  不传 = 不限；调用方（报告中心）用页面已有的 daysAgoIso 生成，不另造一套时间口径。 */
  since?: string;
  until?: string;
  subject_type?: string;
  subject_id?: string;
  /** 默认 false：调试过程不污染质量结论（Review Focus 11，与报告列表同默认）。 */
  include_debug?: boolean;
};

/** 一个桶（FailureDistributionItem）。kind 是词表键，或 unknown = 未分类桶。 */
export interface FailureDistributionItem {
  kind: string;
  /** 后端自带的中文标签（= 词表 label），前端不翻译、不替换。 */
  label: string;
  suggestion: string;
  count: number;
}

/** 分布响应（FailureDistributionOut）。 */
export interface FailureDistributionOut {
  project_id: string;
  since: string | null;
  until: string | null;
  include_debug: boolean;
  subject_type: string | null;
  subject_id: string | null;
  /** 被统计的终态行合计（failed + error + cancelled，含未判定）。 */
  total: number;
  /** 后端已排好序：词表枚举序 + 未分类垫底，计数为 0 的桶也在场。前端不再排序。 */
  items: FailureDistributionItem[];
}

/** 单 run 的 flaky 推断（FlakyOut）——agent/runPilotContext 的 FlakySignal 超集。 */
export interface FlakyOut {
  run_id: string;
  subject_type: string;
  subject_id: string;
  /** 推断位：true 只说「近窗内既过又败且样本够」，不说「这次运行的错是假的」。 */
  suspect: boolean;
  /** suspect=true 时为「疑似不稳定」，否则 null——前端不猜话术。 */
  label: string | null;
  /** 窗口内已完成样本数（误报/取消占样本位）。 */
  samples: number;
  passes: number;
  /** failed + error。 */
  fails: number;
  /** 两桶都不进的样本（fake_error / cancelled）。 */
  inconclusive: number;
  /** 生效的 N（kv_setting flaky_window_samples 或回落值）。 */
  window: number;
  /** 判定地板：samples < 此值时 suspect 恒 false。 */
  min_samples: number;
}

export const failureApi = {
  /** 失败类型分布：项目内终态运行按 failure_kind 计数（NULL 单列未分类桶）。 */
  distribution: (q: FailureDistributionQuery) =>
    get<FailureDistributionOut>("/runs/failure-distribution?" + qs(q), { silent: true }),

  /** 单 run 所属对象的 flaky 推断（project_id 是必需的 query 作用域参数）。 */
  flaky: (projectId: string, runId: string) =>
    get<FlakyOut>("/runs/" + enc(runId) + "/flaky?project_id=" + enc(projectId), { silent: true }),
};
