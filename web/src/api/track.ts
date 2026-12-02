// 测试管理首页统计（D388 / MS TrackController 只读投影面）。后端 app/modules/track/services.py 为准。
//
// 三条只读 slice（缺陷计数 / 四类用例关联计数 / 计划失败用例清单）都是 GET，
// 缺内容权限位时后端回「空 + 点名」不 403（一块卡降级不拖垮整页，workbench 面板同形），
// 所以这里用 silent 请求；页面把「没取到」画成说明条，不拿 0 冒充实测值。
//
// 诚实条款（§210.58 假缺口）：本仓 defect_case_link 无 plan_id ⇒ 不画「每计划 bug 数」；
// 无失败累计列 ⇒ 不画 failureTimes；内部 6 类 subject_type，MS 只显 4 类 ⇒ 只显 4 类如实回显。
import { get } from "./client";

export interface TrackSectionState {
  ok: boolean;
  reason?: string | null;   // no_perm / not_found
  detail?: string | null;
}

// slice ① 缺陷计数（BugStatistics 的诚实投影：只画本仓算得出的）
export interface TrackBugOut {
  state: TrackSectionState;
  total: number;                          // 未回收缺陷总数（recycled=False）
  unclosed: number;                      // 未结（status 不在缺陷终态词表）
  by_status: Record<string, number>;
  statuses: string[];                    // 词表：DEFECT_STATUSES + 词表外实见值（存量行不改）
  this_week: number;                     // 本周新建（项目全域，**不带** created_by 过滤）
  note: string;
}

// slice ② 用例关联计数（relevance-count 形）。type 走本仓权威 subject_type 词表
// （testplan/schemas.PLAN_LINK_SUBJECT_TYPES = api_case/scenario/ui_case/adb_case/
//  functional_case/perf_case，共 6 类）；后端 SELECT subject_type 直接回这 6 值，
// 前端只把 MS 显的 4 类（api_case/scenario/perf_case/ui_case）画成卡，其余 2 类
// （adb_case/functional_case）进 undisplayed 如实回显，不假装能画。
export interface TrackRelevanceBucket {
  type: string;      // 本仓 subject_type 值：api_case / scenario / perf_case / ui_case
  label: string;
  count: number;
}
export interface TrackRelevanceOut {
  state: TrackSectionState;
  buckets: TrackRelevanceBucket[];   // 只显示类（≤4 桶，MS 那 4 类）
  // 本仓 6 类里有、但 MS 四类视图不显的类型（adb_case/functional_case 的实见值）。
  // 命名刻意不用 out_of_vocab——它们在本仓词表**之内**，只是没进那 4 卡；
  // analysis 域的 out_of_vocab 指「词表外实见值」，语义不同，别混。
  undisplayed: string[];
  note: string;
}

// slice ③ 计划里处于失败态的用例（ExecutedCaseInfoDTO 形；失败判定走 FAILING_STATUSES 尺）
export interface TrackFailedCase {
  id: string;           // 关联行 id（MS caseID 同位）：Table rowKey 的稳定键，不靠 list 序
  subject_type: string;
  subject_name: string;
  plan_name: string;
}
export interface TrackFailedOut {
  state: TrackSectionState;
  total: number;
  items: TrackFailedCase[];
  note: string;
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

export const trackApi = {
  bug: (projectId: string) =>
    get<TrackBugOut>("/track/bug" + qs({ project_id: projectId }), { silent: true }),
  relevance: (projectId: string) =>
    get<TrackRelevanceOut>("/track/relevance" + qs({ project_id: projectId }), { silent: true }),
  failedCases: (projectId: string) =>
    get<TrackFailedOut>("/track/failed-cases" + qs({ project_id: projectId }), { silent: true }),
};
