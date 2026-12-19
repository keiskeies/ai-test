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
  residual_rate: number | null;           // 遗留率＝unclosed/total（0-1）；分母 0 ⇒ null（画「—」，非 0%）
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
  // ── G13 扩展（1.3 完整面板）：八条新只读 slice，同样 silent（缺位回「空 + 点名」不 403）──
  priority: (projectId: string) =>
    get<TrackPriorityOut>("/track/priority" + qs({ project_id: projectId }), { silent: true }),
  coverage: (projectId: string) =>
    get<TrackCoverageOut>("/track/coverage" + qs({ project_id: projectId }), { silent: true }),
  owner: (projectId: string) =>
    get<TrackOwnerOut>("/track/owner" + qs({ project_id: projectId }), { silent: true }),
  reviewRate: (projectId: string) =>
    get<TrackReviewRateOut>("/track/review-rate" + qs({ project_id: projectId }), { silent: true }),
  myReview: (projectId: string) =>
    get<TrackMyReviewOut>("/track/my-review" + qs({ project_id: projectId }), { silent: true }),
  passRate: (projectId: string) =>
    get<TrackPassRateOut>("/track/pass-rate" + qs({ project_id: projectId }), { silent: true }),
  failedTop: (projectId: string) =>
    get<TrackFailedTopOut>("/track/failed-top" + qs({ project_id: projectId }), { silent: true }),
  schedules: (projectId: string) =>
    get<TrackSchedulesOut>("/track/schedules" + qs({ project_id: projectId }), { silent: true }),
  caseMaintenance: (projectId: string) =>
    get<TrackCaseMaintenanceOut>("/track/case-maintenance" + qs({ project_id: projectId }),
      { silent: true }),
  reviewList: (projectId: string, scope: "reviewer" | "creator", current = 1, size = 10) =>
    get<TrackReviewListOut>("/track/review-list" + qs({
      project_id: projectId, scope, current, size,
    }), { silent: true }),
};

// ═══ G13 扩展 slice ④–⑪（后端 app/modules/track/services.py 为准）═══
// 率类字段（rate）后端在**分母 0** 时回 null——前端画「—」，不画 0%（D10 口径：
// 「没有分母」和「率是 0」是两件事）。分母口径同时写进 note，页面上直接可见。

// ④ 功能用例按等级（本仓词表 P0–P3 四档，非 MS 三档；词表外存量值进 out_of_vocab）
export interface TrackPriorityBucket { level: string; count: number }
export interface TrackPriorityOut {
  state: TrackSectionState;
  buckets: TrackPriorityBucket[];
  out_of_vocab: string[];
  total: number;
  note: string;
}

// ⑤ 自动化覆盖率（分母＝未回收功能用例数）
export interface TrackCoverageOut {
  state: TrackSectionState;
  case_total: number;
  covered: number;
  rate: number | null;   // 分母 0 → null → 画「—」
  note: string;
}

// ⑥ 责任人分布（TOP 段 + 长尾 other_count；user_id null＝未定责）
export interface TrackOwnerItem { user_id: string | null; name: string; count: number }
export interface TrackOwnerOut {
  state: TrackSectionState;
  items: TrackOwnerItem[];
  total: number;
  other_count: number;
  note: string;
}

// ⑦ 评审率（分母＝进入评审的用例行，**不是**用例全集；口径在页面上写死）
export interface TrackReviewRateOut {
  state: TrackSectionState;
  total: number;
  reviewed: number;
  pending: number;
  rate: number | null;
  note: string;
}

// ⑧ 待我评审（per-user）
export interface TrackMyReviewOut {
  state: TrackSectionState;
  review_count: number;
  case_count: number;
  note: string;
}

// ⑨ 计划通过率（每计划最近一次报告快照求和；无报告的计划不进分母）
export interface TrackPassRateOut {
  state: TrackSectionState;
  plan_total: number;
  plan_with_report: number;
  total: number;
  passed: number;
  failed: number;
  rate: number | null;
  note: string;
}

// ⑩ 失败执行次数 TOP（历史累计聚合，区别于 ③ 的「当前失败态」）
export interface TrackFailedTopItem {
  subject_type: string; subject_id: string; subject_name: string; fail_count: number;
}
export interface TrackFailedTopOut {
  state: TrackSectionState;
  items: TrackFailedTopItem[];
  exec_total: number;
  subject_total: number;
  note: string;
}

// ⑪ 启用中定时任务（本仓无「运行中」瞬时态：启用中 + 最近回执；last_ok null＝从没触发过）
export interface TrackScheduleItem {
  id: string; name: string; subject_type: string;
  subject_id?: string;
  cron: string;
  last_fired_at: string | null;
  last_ok: boolean | null;
  consecutive_failures: number;
}
export interface TrackSchedulesOut {
  state: TrackSectionState;
  items: TrackScheduleItem[];
  enabled_total: number;
  note: string;
}

// ⑫ 用例维护趋势（未回收功能用例近 7 天按上海日历日分桶；created/updated 两列不互斥）
export interface TrackCaseTrendBucket {
  date: string; created: number; updated: number;
}
export interface TrackCaseMaintenanceOut {
  state: TrackSectionState;
  days: number;
  items: TrackCaseTrendBucket[];
  total_created: number;
  total_updated: number;
  note: string;
}

// ⑬ 评审列表（我评审的 / 我创建的；结论分布 pass/fail/pending + other）
export interface TrackReviewItem {
  id: string; num: number; name: string;
  status: string; stage: string;
  creator_name: string;
  reviewer_names: string[];
  case_count: number; pass_count: number; fail_count: number;
  pending_count: number; other_count: number;
  created_at: string | null; end_at: string | null;
}
export interface TrackReviewListOut {
  state: TrackSectionState;
  scope: string;
  items: TrackReviewItem[];
  total: number;
  note: string;
}
