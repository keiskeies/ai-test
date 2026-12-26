// 用例评审前端镜像（D194）。后端 app/modules/review/services.py 为准。
import { get, patch, post } from "./client";

export type ReviewModuleNode = {
  id: string;
  parent_id: string | null;
  name: string;
  sort: number;
  status: string;
  review_count: number;
  children: ReviewModuleNode[];
};

export type ReviewModuleTree = { tree: ReviewModuleNode[]; recycled: ReviewModuleNode[] };

export type Reviewer = { user_id: string; name: string | null };

export type ReviewRow = {
  id: string;
  num: number;
  project_id: string;
  module_id: string | null;
  name: string;
  description: string | null;
  pass_rule: "single" | "multiple";
  /** D291：标签（逗号串拆出的数组，空 = 无标签）。 */
  tags: string[];
  start_at: string | null;
  end_at: string | null;
  started: boolean;
  status: "not_started" | "in_review" | "completed";
  /** 0125：生命周期阶段 prepare/underway/completed/finished/archived（旧数据按 status 回退） */
  stage?: string;
  case_count: number;
  pass_count: number;
  resolved_count: number;
  pass_rate: number;
  reviewer_count: number;
  /** 0125：评审人姓名列表（去重；列表「评审人」列展示用） */
  reviewer_names?: string[];
  created_by: string | null;
  created_by_name: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** D334：当前登录人关注了没。后端只在**列表/详情**两条读路径给（写路径回执刻意没有
   *  这个键——那一路没查关注表，给了就是假话），所以这里必须可选。 */
  followed?: boolean;
  /** D334：详情才给（列表不算 COUNT，一页一次 COUNT 是白付的代价）。 */
  follower_count?: number;
};

/** D334：关注回执。`follower_count` 是操作后现查的行数，不是本次增量。 */
export type ReviewFollowResult = { following: boolean; follower_count: number };

export type ReviewPage = { items: ReviewRow[]; total: number | null };

export type ReviewCaseRow = {
  id: string;
  review_id: string;
  case_id: string;
  case_name: string | null;
  case_exists: boolean;
  result: "pending" | "pass" | "fail";
  re_review: boolean;
  reviewers: Reviewer[];
  updated_at: string | null;
  // D880：评审详情主表按 MS 线上补齐的只读列。全部可选——旧回执与测试夹具没有这些字段。
  num?: number | null;
  priority?: string | null;
  tags?: string[];
  owner_id?: string | null;
  owner_name?: string | null;
  module_id?: string | null;
  module_path?: string | null;
  project_name?: string | null;
  created_at?: string | null;
};

export type ReviewCasePage = { items: ReviewCaseRow[]; total: number | null };

/** 评审用例评论（D675）：两层嵌套；仅创建人可编辑/删除。手写镜像后端
 *  schemas.ReviewCaseCommentOut（review/schemas.py），理由同 functional.ts CaseComment：
 *  返回标注是 BaseModel 不进 OpenAPI，手写才不会静默漂移。形状与 CaseComment/PlanComment
 *  同族（仓里第三份评论类型），差别只有父指针：评审评论挂 (review_id, case_id)。 */
export type ReviewCaseComment = {
  id: string;
  review_id: string;
  case_id: string;
  parent_id: string | null;
  content: string;
  reply_user_id: string | null;
  reply_user_name: string | null;
  created_by: string;
  created_by_name: string | null;
  created_at: string | null;
  updated_at: string | null;
  children: ReviewCaseComment[];
};

/** 评论列表读面回执：{items, total}（schemas.ReviewCaseCommentListOut）。 */
export type ReviewCaseCommentList = { items: ReviewCaseComment[]; total: number };

// ── D342：评审脑图（作用域树，只读投影 + 结论字段） ──────────────────────
// 镜像后端 schemas.ReviewMinderCaseOut / ReviewMinderNodeOut / ReviewMinderTreeOut。
// 用例叶 `id` = 功能用例本体 id；`result` 三值＝ 该用例在本评审里的当前结论，
// 写侧批结论走 submit / reReview（按 review_id + case_id 定位，不新开结构写）。
export type ReviewMinderCase = {
  id: string;
  num: number;
  name: string;
  priority: string;
  module_id?: string | null;
  result: "pending" | "pass" | "fail";
  re_review: boolean;
};
export type ReviewMinderNode = {
  id: string;
  name: string;
  parent_id?: string | null;
  sort?: number;
  case_count: number;
  cases: ReviewMinderCase[];
  children: ReviewMinderNode[];
};
export type ReviewMinderTree = {
  project_id: string;
  review_id: string;
  nodes: ReviewMinderNode[];
  unfiled_cases: ReviewMinderCase[];
  total_cases: number;
};

export type ReviewResultRow = {
  id: string;
  user_id: string;
  user_name: string | null;
  action: "suggestion" | "pass" | "fail";
  comment: string | null;
  active: boolean;
  created_at: string | null;
};

export type CaseReviewLink = {
  review_id: string;
  review_num: number;
  review_name: string;
  status: string;
  result: string;
  re_review: boolean;
  case_count: number;
  pass_rate: number;
};

/** 1.6 评审人结果分布一行（后端 review_distribution 现算，前端零聚合）。
 *  各行 assigned **不能相加当评审总数**——multiple 规则下一条用例分派给多人会在
 *  每人行各计一次；用例级合计永远看 ReviewDistribution 继承自 ReviewRow 的那组数。 */
export type ReviewerResultRow = {
  user_id: string;
  name: string | null;
  assigned: number;
  pass_count: number;
  fail_count: number;
  pending_count: number;
};

export type ReviewDistribution = ReviewRow & {
  followed?: boolean;
  follower_count?: number;
  reviewer_results: ReviewerResultRow[];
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

export const reviewApi = {
  tree: (projectId: string, includeRecycled = false) =>
    get<ReviewModuleTree>("/case-review-modules/tree" + qs({
      project_id: projectId, include_recycled: includeRecycled || undefined })),
  createModule: (body: { project_id: string; parent_id?: string | null; name: string; sort?: number }) =>
    post<ReviewModuleNode>("/case-review-modules", body),
  updateModule: (id: string, body: { project_id: string; name?: string; sort?: number;
                                      parent_id?: string | null; parent_set?: boolean }) =>
    patch<ReviewModuleNode>("/case-review-modules/" + enc(id), body),
  deleteModule: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/case-review-modules/" + enc(id) + "/delete",
      { project_id: projectId, module_id: id }),
  restoreModule: (projectId: string, id: string) =>
    post<ReviewModuleNode>("/case-review-modules/" + enc(id) + "/restore",
      { project_id: projectId, module_id: id }),
  purgeModule: (projectId: string, id: string, confirmName: string) =>
    post<{ ok: boolean; purged_modules: number }>("/case-review-modules/" + enc(id) + "/purge",
      { project_id: projectId, module_id: id, confirm_name: confirmName }),

  /** D342：评审脑图（作用域树，只读投影 + 结论字段）。
   *  perm review:review:read；只画本评审挂进的功能用例与用到的模块子树。 */
  reviewMinder: (projectId: string, reviewId: string) =>
    get<ReviewMinderTree>("/case-reviews/" + enc(reviewId) + "/minder" + qs({ project_id: projectId }),
      { silent: true }),

  list: (q: { project_id: string; module_id?: string; unfiled_only?: boolean; keyword?: string;
              status?: string; created_by_me?: boolean; reviewing_me?: boolean; my_todo?: boolean;
              /** D334：只看我关注的（视图轴）。刻意不进高级搜索 filter：它问的是「我和
               *  这一行的关系」，混进 filter 会让存下来的筛选条件在别人机器上变味。 */
              followed_by_me?: boolean;
              /** D221：高级搜索条件（JSON 串，形状见 backend shared/filter_registry） */
              filter?: string;
              /** D291：标签精确筛选（后端 FIND_IN_SET）。 */
              tag?: string;
              current: number; size: number }, opts?: { silent?: boolean }) =>
    get<ReviewPage>("/case-reviews" + qs(q), opts),
  create: (body: { project_id: string; module_id?: string | null; name: string; description?: string | null;
                   pass_rule?: string; tags?: string[]; start_at?: string | null; end_at?: string | null;
                   case_ids?: string[]; reviewer_ids?: string[] }) =>
    post<ReviewRow>("/case-reviews", body),
  get: (projectId: string, id: string) =>
    get<ReviewRow>("/case-reviews/" + enc(id) + qs({ project_id: projectId })),
  update: (id: string, body: { project_id: string; review_id: string; name?: string; description?: string | null;
                               module_id?: string | null; module_set?: boolean;
                               start_at?: string | null; start_at_set?: boolean;
                               end_at?: string | null; end_at_set?: boolean;
                               tags?: string[]; reviewer_ids?: string[];
                               stage?: string }) =>
    patch<ReviewRow>("/case-reviews/" + enc(id), body),
  /** 0125：评审生命周期流转（prepare/underway/completed/finished/archived）。 */
  setStage: (projectId: string, id: string, stage: string) =>
    post<ReviewRow>("/case-reviews/" + enc(id) + "/stage",
      { project_id: projectId, review_id: id, stage }),
  /** 0125：批量取消关联（后端既有 cases/batch-delete，补前端线）。 */
  batchDisassociate: (projectId: string, reviewId: string, caseIds: string[]) =>
    post<{ ok: boolean }>("/case-reviews/" + enc(reviewId) + "/cases/batch-delete",
      { project_id: projectId, review_id: reviewId, case_ids: caseIds }),
  /** 0125：评审报告（读时聚合）。 */
  report: (projectId: string, reviewId: string) =>
    get<ReviewReport>("/case-reviews/" + enc(reviewId) + "/report"
      + qs({ project_id: projectId })),
  remove: (projectId: string, id: string, confirmName: string) =>
    post<{ ok: boolean }>("/case-reviews/" + enc(id) + "/delete",
      { project_id: projectId, review_id: id, confirm_name: confirmName }),

  // D334（审计 A7）：关注是「我自己」的开关，幂等，回执以服务端为准（不做乐观翻转）。
  // MS 那边是另一套形状（`TestCaseReviewController.java:73` 读关注人列表、`:163` 整表
  // 替换关注人），本仓与 defect/functional/api 三类同口径，故不跟。
  follow: (projectId: string, id: string) =>
    post<ReviewFollowResult>("/case-reviews/" + enc(id) + "/follow",
      { project_id: projectId, review_id: id }),
  unfollow: (projectId: string, id: string) =>
    post<ReviewFollowResult>("/case-reviews/" + enc(id) + "/unfollow",
      { project_id: projectId, review_id: id }),
  /** D334：批量把评审移到模块节点（module_id 省略 = 移到未分类）。全有或全无：
   *  任一 id 不存在或模块不合法 → 404，整批一行不动。 */
  batchMove: (projectId: string, reviewIds: string[], moduleId: string | null) =>
    post<{ moved: number }>("/case-reviews/batch-move", {
      project_id: projectId, review_ids: reviewIds, module_id: moduleId }),

  cases: (q: { project_id: string; review_id: string; result?: string; reviewer_id?: string;
               todo_only?: boolean; keyword?: string;
               module_id?: string; unfiled_only?: boolean;
               sort_by?: "sort" | "num" | "name" | "updated_at" | "result";
               sort_order?: "asc" | "desc";
               current: number; size: number }) =>
    get<ReviewCasePage>("/case-reviews/" + enc(q.review_id) + "/cases" + qs({
      project_id: q.project_id, result: q.result, reviewer_id: q.reviewer_id,
      todo_only: q.todo_only || undefined, keyword: q.keyword,
      module_id: q.module_id, unfiled_only: q.unfiled_only || undefined,
      sort_by: q.sort_by, sort_order: q.sort_order,
      current: q.current, size: q.size })),
  associate: (projectId: string, reviewId: string, caseIds: string[], reviewerIds?: string[]) =>
    post<{ created: number; skipped: number }>("/case-reviews/" + enc(reviewId) + "/cases",
      { project_id: projectId, review_id: reviewId, case_ids: caseIds,
        ...(reviewerIds ? { reviewer_ids: reviewerIds } : {}) }),
  disassociate: (projectId: string, reviewId: string, caseId: string) =>
    post<{ ok: boolean }>("/case-reviews/" + enc(reviewId) + "/cases/" + enc(caseId) + "/delete",
      { project_id: projectId, review_id: reviewId, case_id: caseId }),
  setReviewers: (projectId: string, reviewId: string, caseIds: string[], reviewerIds: string[],
                 mode: "replace" | "append" = "replace") =>
    post<{ affected: number }>("/case-reviews/" + enc(reviewId) + "/cases/reviewers",
      { project_id: projectId, review_id: reviewId, case_ids: caseIds,
        reviewer_ids: reviewerIds, mode }),
  submit: (projectId: string, reviewId: string, caseId: string,
           action: "suggestion" | "pass" | "fail", comment?: string) =>
    post<ReviewCaseRow>("/case-reviews/" + enc(reviewId) + "/cases/" + enc(caseId) + "/results",
      { project_id: projectId, review_id: reviewId, case_id: caseId, action, comment }),
  batchSubmit: (projectId: string, reviewId: string, caseIds: string[],
                action: "suggestion" | "pass" | "fail", comment?: string) =>
    post<{ affected: number; skipped: string[] }>("/case-reviews/" + enc(reviewId) + "/batch-review",
      { project_id: projectId, review_id: reviewId, case_ids: caseIds, action, comment }),
  reReview: (projectId: string, reviewId: string, caseId: string) =>
    post<ReviewCaseRow>("/case-reviews/" + enc(reviewId) + "/cases/" + enc(caseId) + "/re-review",
      { project_id: projectId, review_id: reviewId, case_id: caseId }),
  batchReReview: (projectId: string, reviewId: string, caseIds: string[]) =>
    post<{ affected: number; skipped: string[] }>("/case-reviews/" + enc(reviewId) + "/batch-re-review",
      { project_id: projectId, review_id: reviewId, case_ids: caseIds }),
  history: (projectId: string, reviewId: string, caseId: string) =>
    get<{ items: ReviewResultRow[] }>("/case-reviews/" + enc(reviewId) + "/cases/" + enc(caseId)
      + "/results" + qs({ project_id: projectId })),
  caseReviews: (projectId: string, caseId: string) =>
    get<{ items: CaseReviewLink[] }>("/functional-cases/" + enc(caseId) + "/reviews"
      + qs({ project_id: projectId })),

  // ── 1.6 评审流程化（2026-12-08 对齐波 B1）───────────────────────────────
  /** 开始评审（幂等；已开始的再点也回详情，回执以服务端为准）。
   *  刻意没有「结束评审」：库里没有完成位，completed 是 resolved==total 的读时派生。 */
  start: (projectId: string, reviewId: string) =>
    post<ReviewRow>("/case-reviews/" + enc(reviewId) + "/start",
      { project_id: projectId, review_id: reviewId }),
  /** 详情 + 评审人结果分布一枪取回（合计与列表同源，前端不做二次聚合）。 */
  distribution: (projectId: string, reviewId: string) =>
    get<ReviewDistribution>("/case-reviews/" + enc(reviewId) + "/distribution"
      + qs({ project_id: projectId })),

  // ── D675：评审用例评论（GET 挂 :read，写挂 review:review:comment 新位）──────────
  /** 评论列表（schemas.ReviewCaseCommentListOut）。perm review:review:read；后端两根父门
   *  （_review + _link），拿不到这条用例的评审链接就 404，与评审列表同一道读门。 */
  caseComments: (projectId: string, reviewId: string, caseId: string) =>
    get<ReviewCaseCommentList>("/case-reviews/" + enc(reviewId) + "/cases/" + enc(caseId)
      + "/comments" + qs({ project_id: projectId })),
  /** 发表评论/回复（parent_id 只挂顶层，回复挂回复后端 422）。perm review:review:comment。 */
  addCaseComment: (projectId: string, reviewId: string, caseId: string, content: string,
                   parentId?: string | null) =>
    post<ReviewCaseComment>("/case-reviews/" + enc(reviewId) + "/cases/" + enc(caseId)
      + "/comments",
      { project_id: projectId, review_id: reviewId, case_id: caseId, content,
        parent_id: parentId ?? null }),
  /** 编辑评论（仅创建人，改别人的 403——与 defect/functional 逐字同口径）。 */
  updateCaseComment: (projectId: string, commentId: string, content: string) =>
    patch<ReviewCaseComment>("/case-review-comments/" + enc(commentId),
      { project_id: projectId, comment_id: commentId, content }),
  /** 删除评论（仅创建人；父删连子删）。回执是 BatchOut {ok, affected}——与 functional/plan
   *  的 {ok} 不同，评审域这份形状是 schemas.py ReviewCaseCommentBatchOut 逐字给出的。 */
  deleteCaseComment: (projectId: string, commentId: string) =>
    post<{ ok: boolean; affected: number }>("/case-review-comments/" + enc(commentId) + "/delete",
      { project_id: projectId, comment_id: commentId }),
};

/** 0125：评审生命周期阶段（对齐 MS TestCaseReviewList 的五态）。存码、展示中文。 */
export const REVIEW_STAGE_META: Record<string, { label: string; color: string }> = {
  prepare: { label: "未开始", color: "default" },
  underway: { label: "进行中", color: "processing" },
  completed: { label: "已完成", color: "success" },
  finished: { label: "已结束", color: "warning" },
  archived: { label: "已归档", color: "default" },
};
export const REVIEW_STAGE_OPTIONS = Object.entries(REVIEW_STAGE_META).map(([value, m]) => ({
  value, label: m.label,
}));

export type ReviewReportReviewerRow = {
  user_id: string; name: string | null; assigned: number;
  pass_count: number; fail_count: number; pending_count: number;
};
export type ReviewReportCase = {
  case_id: string; num: number; name: string; priority: string;
  result: "pending" | "pass" | "fail"; re_review: boolean;
  reviewers: Reviewer[];
  results: { user_id: string; user_name: string | null; action: string;
    comment: string | null; created_at: string | null }[];
};
export type ReviewReport = {
  review_id: string; review_name: string; num: number; status: string; stage: string;
  pass_rule: string; pass_rate: number; case_count: number; pass_count: number;
  fail_count: number; pending_count: number; resolved_count: number;
  start_at: string | null; end_at: string | null; created_by_name: string | null;
  generated_at: string; reviewer_results: ReviewReportReviewerRow[];
  cases: ReviewReportCase[];
};

export const REVIEW_STATUS_META: Record<string, { label: string; color: string }> = {
  not_started: { label: "未开始", color: "default" },
  in_review: { label: "评审中", color: "processing" },
  completed: { label: "已完成", color: "success" },
};

export const RESULT_META: Record<string, { label: string; color: string }> = {
  pending: { label: "待评审", color: "default" },
  pass: { label: "通过", color: "success" },
  fail: { label: "不通过", color: "error" },
};

export const ACTION_LABEL: Record<string, string> = {
  suggestion: "建议",
  pass: "通过",
  fail: "不通过",
};
