// 功能用例族前端镜像（D193）：用例本体 + 模块树 + 回收站。
// 后端 app/modules/functional/services.py 为准；模板/字段沿用 projectMeta.ts。
import { del, get, getBlob, patch, post, postForm } from "./client";

export type FunctionalModuleNode = {
  id: string;
  parent_id: string | null;
  name: string;
  sort: number;
  status: string;
  case_count: number;
  children: FunctionalModuleNode[];
};

export type ModuleTree = { tree: FunctionalModuleNode[]; recycled: FunctionalModuleNode[] };

/** D289：MS v2 用例表单的一行步骤（两列都可空）。 */
export type CaseStep = { desc: string; expected: string };

/** D289：用例状态三态（与后端 models.CASE_STATUSES 逐字一致）。
 *  存码、展示中文；词表外的值渲染原文（R112 口径）。 */
export const CASE_STATUSES = ["prepare", "underway", "completed"] as const;
export const CASE_STATUS_LABELS: Record<string, string> = {
  prepare: "准备中",
  underway: "进行中",
  completed: "已完成",
};
export const CASE_STATUS_OPTIONS = CASE_STATUSES.map((v) => ({
  value: v, label: CASE_STATUS_LABELS[v],
}));
export function caseStatusLabel(v: string): string {
  return CASE_STATUS_LABELS[v] ?? v;
}

export type CaseRow = {
  id: string;
  num: number;
  project_id: string;
  module_id: string | null;
  template_id: string;
  name: string;
  priority: string;
  description: string | null;
  /** D289：前置条件 / 步骤 / 备注 / 用例状态（表单四项） */
  precondition: string | null;
  steps: CaseStep[];
  remark: string | null;
  case_status: string;
  recycled: boolean;
  custom_fields: Record<string, unknown>;
  /** D281：责任人（空 = 还没定人）；owner_name 由后端批量解析，不画裸 UUID。 */
  owner_id: string | null;
  owner_name: string | null;
  /** D283：标签（后端把逗号串 split 成数组；空数组 = 无标签）。 */
  tags: string[];
  /** D295：所属项目版本（空 = 未绑版本；version_name 由后端批量解析）。 */
  version_id?: string | null;
  version_name?: string | null;
  /** D330（审计 A9）：需求单号。只有一列，它同时是标识与显示文本（无第三方平台可解析），
   *  所以后端直接给字符串、不给 `*_name` 第二字段。null/缺省 = 未绑定。 */
  demand_id?: string | null;
  /** 0125：MS 用例详情字段（可空 = 未填写/旧数据） */
  case_type?: string | null;
  method?: string | null;
  test_id?: string | null;
  other_test_name?: string | null;
  step_model?: string | null;
  step_description?: string | null;
  expected_result?: string | null;
  demand_platform?: string | null;
  demand_name?: string | null;
  created_by: string | null;
  created_by_name: string | null;
  updated_by: string | null;
  updated_by_name: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** D234：列表行「我关注了没」（只在读路径出现，创建/更新回执没有）。 */
  followed?: boolean;
};

/** D234：详情现查关注态与人数（后端不存冗余列）。 */
export type CaseDetail = CaseRow & { followed?: boolean; follower_count?: number };

export type CaseFollowOut = { following: boolean; follower_count: number };

export type CasePage = { items: CaseRow[]; total: number | null };

export type CaseListQuery = {
  project_id: string;
  module_id?: string;
  unfiled_only?: boolean;
  priority?: string;
  keyword?: string;
  /** D283：标签精确筛选（FIND_IN_SET；空 = 不过滤） */
  tag?: string;
  /** D295：版本筛选（None/空 = 全部版本） */
  version_id?: string;
  recycled?: boolean;
  /** D234：「我关注的」视图轴（后端与模块/未分组/关键词/高级搜索并行 AND）。 */
  followed_by_me?: boolean;
  /** 0125：用例类型 / 执行方式筛选（可空 = 不过滤） */
  case_type?: string;
  method?: string;
  /** D219：高级搜索条件组（JSON 串，字段白名单由后端 FUNCTIONAL_CASE_LIST_FILTER 给）。 */
  filter?: string;
  current: number;
  size: number;
};

export type CaseComment = {
  id: string;
  case_id: string;
  parent_id: string | null;
  content: string;
  reply_user_id: string | null;
  reply_user_name: string | null;
  created_by: string;
  created_by_name: string | null;
  created_at: string | null;
  updated_at: string | null;
  children: CaseComment[];
};

export type CaseRelationItem = {
  relation_id: string;
  case: { id: string; num: number; name: string };
  relation_type: "predecessor" | "successor";
};

export type CaseRelations = { predecessors: CaseRelationItem[]; successors: CaseRelationItem[] };

/** 1.4 关联缺陷（详情读面，双向读面的用例侧）。写面走缺陷域
 *  `defectApi.addLinks/removeLink`（perm defect:link:update），这里只读。
 *  `recycled` 为真的缺陷仍在列表里——回收不抹掉关联事实，前端如实标注。 */
export type CaseDefectLink = {
  link_id: string;
  defect_id: string;
  num: number;
  title: string;
  status: string;
  priority: string;
  // 后端 defect.severity 可空（nullable 列），这里写 string 会让「没填严重程度」的
  // 关联缺陷在类型上假装非空、渲染侧却已按可空分支处理——两侧口径必须一致。
  severity: string | null;
  recycled: boolean;
  handle_user_id: string | null;
};

/** 1.4 变更历史一行（object_change 流水，口径与缺陷/环境时间线 D344 同源）。 */
export type CaseChangeRow = {
  id: string;
  seq: number;
  action: string;
  entry: string;
  actor_id: string | null;
  actor_name: string | null;
  ts: string | null;
  changes: { field: string; from: unknown; to: unknown }[] | null;
};

/** D684（缺口⑥ 设计 §4.5，对齐 MS test_case 版本语义）：版本链里的一行（一个版本 = 一行
 *  functional_case）。后端镜像 `backend/app/modules/functional/schemas.py:657-669`：
 *  num 人读编号跨版本复用（同一条用例的多个版本共享），is_latest 标记当前版本
 *  （全链恰一行 true）。 */
export type CaseVersionRow = {
  id: string;
  num: number;
  name: string;
  version_id: string | null;
  version_name: string | null;
  is_latest: boolean;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string | null;
  updated_at: string | null;
};

/** D684：版本链回包。ref_id 是血缘键（旧行可能为空，后端回 rows[0].ref_id or rows[0].id，
 *  空链回空串）；items 按 created_at 升序（最老在前）。镜像 `schemas.py:677-681`。 */
export type CaseVersionsOut = {
  ref_id: string;
  items: CaseVersionRow[];
};

/** D684：字段级对比的一行。steps 由后端归一化（JSON 解析后按键排序重序列化）再比，
 *  解析失败退回原串；changed=(左 or 空串)!=(右 or 空串)。镜像 `schemas.py:684-691`。 */
export type CaseDiffField = {
  field: string;
  label: string;
  left: string | null;
  right: string | null;
  changed: boolean;
};

/** D684：字段级并排对比回包。六个内容字段固定顺序 name/priority/case_status/steps/
 *  precondition/remark（label 见后端 `services.py:2228-2231`）；ref_id 取左版本的
 *  ref_id or id。镜像 `schemas.py:701-707`。 */
export type CaseDiffOut = {
  ref_id: string;
  left: CaseVersionRow;
  right: CaseVersionRow;
  fields: CaseDiffField[];
};

export type CaseGraphNode = {
  id: string; num: number; name: string; priority: string; module_id?: string | null;
};
export type CaseGraphEdge = { source: string; target: string; relation_type: string };
export type CaseGraphOut = { nodes: CaseGraphNode[]; edges: CaseGraphEdge[] };

export type CaseCreateBody = {
  project_id: string;
  module_id?: string | null;
  name: string;
  priority?: string;
  description?: string | null;
  /** D289：前置条件 / 步骤 / 备注 / 用例状态 */
  precondition?: string | null;
  steps?: CaseStep[];
  remark?: string | null;
  case_status?: string;
  /** D281：责任人（必须是本项目成员；不填 = 还没定人） */
  owner_id?: string | null;
  /** D283：标签 */
  tags?: string[];
  /** D295：不传则落到项目最新版本 */
  version_id?: string | null;
  /** D330：需求单号（自由文本；后端会 strip，空白会被 422 拒掉而不是静默存空串） */
  demand_id?: string | null;
  template_id?: string | null;
  custom_fields?: Record<string, unknown>;
  /** 0125：MS 用例详情字段 */
  case_type?: string | null;
  method?: string | null;
  test_id?: string | null;
  other_test_name?: string | null;
  step_model?: string | null;
  step_description?: string | null;
  expected_result?: string | null;
  demand_platform?: string | null;
  demand_name?: string | null;
};

export type CaseUpdateBody = {
  project_id: string;
  name?: string;
  priority?: string;
  description?: string | null;
  description_set?: boolean;
  /** D289：三态哨兵——不带 = 不改、带 null/[] = 清空、带值 = 改 */
  precondition?: string | null;
  precondition_set?: boolean;
  steps?: CaseStep[];
  steps_set?: boolean;
  remark?: string | null;
  remark_set?: boolean;
  case_status?: string;
  /** D281：`owner_set` 三态——不带 = 不改，带 null = 清空 */
  owner_id?: string | null;
  owner_set?: boolean;
  /** D283：标签 None = 不改、[] = 清空 */
  tags?: string[];
  /** D295：版本三态——version_set=true 才认（含 null 清空） */
  version_id?: string | null;
  version_set?: boolean;
  /** D330：需求单号三态——不带 = 不改、带 null = 解绑、带值 = 改（与 owner_set 同尺） */
  demand_id?: string | null;
  demand_id_set?: boolean;
  /** 0125：用例类型/执行方式/关联测试/步骤模型/需求平台级联 */
  case_type?: string | null;
  method?: string | null;
  test_id?: string | null;
  test_id_set?: boolean;
  other_test_name?: string | null;
  other_test_name_set?: boolean;
  step_model?: string | null;
  step_description?: string | null;
  step_description_set?: boolean;
  expected_result?: string | null;
  expected_result_set?: boolean;
  demand_platform?: string | null;
  demand_platform_set?: boolean;
  demand_name?: string | null;
  demand_name_set?: boolean;
  module_id?: string | null;
  module_set?: boolean;
  template_id?: string | null;
  custom_fields?: Record<string, unknown>;
};

/** D232：批量编辑（三个真实列：优先级 / 模块 / 需求单号）。
 *  模块用 module_set 哨兵区分「不改」与「移到未分组（module_id=null）」——JSON 里 null
 *  与缺省在 Pydantic 里都是 None，没有哨兵分不清（后端 CaseBatchUpdateIn 同款）。
 *  D330 需求单号同法（demand_id_set）。三个字段都不给时后端 422 `empty_update`，
 *  前端也应先拦住（不发空请求）。 */
export type CaseBatchUpdateBody = {
  project_id: string;
  case_ids: string[];
  priority?: string;
  module_id?: string | null;
  module_set?: boolean;
  demand_id?: string | null;
  demand_id_set?: boolean;
  /** 0125：批量关联需求的平台与名称（与 demand_id 同批写入） */
  demand_platform?: string | null;
  demand_name?: string | null;
  /** D551：标签。tags_set 哨兵区分「不改」与「清空」；replace 给定时是替换，
   *  否则在每条用例自己的标签上做 add/remove（与单条 PATCH 同口径）。 */
  tags_set?: boolean;
  tags_add?: string[];
  tags_remove?: string[];
  tags_replace?: string[] | null;
};

/** D233：批量复制。module_set 同 D232 的哨兵——缺省 = 副本留在源用例自己的模块，
 *  true 时全落到 module_id（null = 未分类）；name_suffix 默认「（副本）」，
 *  空串 = 副本与源同名。评论与前后置关系不复制（后端口径）。 */
export type CaseBatchCopyBody = {
  project_id: string;
  case_ids: string[];
  module_id?: string | null;
  module_set?: boolean;
  name_suffix?: string;
};

export type CaseBatchCopyOut = { ok: boolean; affected: number; case_ids: string[] };

/** D236：统计分组轴（后端 Literal 五选一；MS 的 casetype 等本仓无等价列，不硬造）。
 *  D281 补 owner（MS maintainer）；D291 补 case_status（D289 真列已落地）。 */
export type CaseStatsGroupBy = "priority" | "module" | "creator" | "owner" | "case_status";

export type CaseStatGroup = { key: string; label: string; count: number };

export type CaseStats = {
  total: number;
  recycled_total: number;
  group_by: string;
  groups: CaseStatGroup[];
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

export type AutomationLink = {
  id: string;
  case_id: string;
  subject_type: string;
  subject_id: string;
  subject_name?: string | null;
  created_by?: string | null;
  created_at?: string | null;
};

export const functionalApi = {
  /** F-4：功能用例详情「关联测试用例」卡的「打开」用得到的**只读**一发。
   *
   *  为什么要有这一发（不是「顺手多打一个请求」）：关联表的出参只有七个字段
   *  （`backend/app/modules/functional/schemas.py:520-527` 的 `AutomationLinkOut`），
   *  给得出 `subject_id` 却给不出 `definition_id`，而接口页的用例页签必须靠
   *  `?def=<definition_id>` 才落得下去（L-4 的深链认行在 `api/CaseList.tsx` 的
   *  `locateCaseId`）。另一条路是跳 `/api-cases` 列表页，但 `src/pages/apiCases.tsx`
   *  只是 `ApiCaseView` 的壳、一个 query 参数都不读（实测该文件里搜不到 searchParams），
   *  跳过去等于把人丢进一整页用例里让他自己找 —— 那是把我们取数的缺口转嫁给用户。
   *  一发只为拿一个 id 的成本，比跳错地方低。
   *
   *  后端契约：`GET /api-cases/{case_id}`，perm `api:case:read`
   *  （`api_test/case_services.py:390-394`），回执是整份 `CaseDetailOut`
   *  （`api_test/schemas.py:1159` 继承 `CaseOut`，`definition_id` 是它的第三个字段）——
   *  这里只声明用得到的那一格，不假装我们读完了整份详情。
   *  `silent: true`：403/404 由调用方说成「这条用例已经删了，或者你没读它的权限」，
   *  不让 client 的通用 toast 抢先把一次权限事实演成「请求失败」。 */
  apiCaseDefinition: (projectId: string, caseId: string) =>
    get<{ definition_id: string }>("/api-cases/" + enc(caseId) + qs({ project_id: projectId }),
      { silent: true }),
  automationLinks: (projectId: string, caseId: string) =>
    get<{ items: AutomationLink[]; total: number }>(
      "/functional-cases/" + enc(caseId) + "/automation-links" + qs({ project_id: projectId })),
  addAutomationLink: (projectId: string, caseId: string, subjectType: string, subjectId: string) =>
    post<AutomationLink>("/functional-cases/" + enc(caseId) + "/automation-links", {
      project_id: projectId, case_id: caseId, subject_type: subjectType, subject_id: subjectId,
    }),
  deleteAutomationLink: (projectId: string, caseId: string, linkId: string) =>
    del<{ ok: boolean }>("/functional-cases/" + enc(caseId) + "/automation-links/" + enc(linkId),
      { project_id: projectId, case_id: caseId, link_id: linkId }),
  tree: (projectId: string, includeRecycled = false) =>
    get<ModuleTree>("/functional-modules/tree" + qs({ project_id: projectId, include_recycled: includeRecycled || undefined })),
  createModule: (body: { project_id: string; parent_id?: string | null; name: string; sort?: number }) =>
    post<FunctionalModuleNode>("/functional-modules", body),
  updateModule: (id: string, body: { project_id: string; name?: string; sort?: number;
                                      parent_id?: string | null; parent_set?: boolean }) =>
    patch<FunctionalModuleNode>("/functional-modules/" + enc(id), body),
  deleteModule: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/functional-modules/" + enc(id) + "/delete",
      { project_id: projectId, module_id: id }),
  restoreModule: (projectId: string, id: string) =>
    post<FunctionalModuleNode>("/functional-modules/" + enc(id) + "/restore",
      { project_id: projectId, module_id: id }),
  purgeModule: (projectId: string, id: string, confirmName: string) =>
    post<{ ok: boolean; purged_modules: number }>("/functional-modules/" + enc(id) + "/purge",
      { project_id: projectId, module_id: id, confirm_name: confirmName }),

  listCases: (q: CaseListQuery) => get<CasePage>("/functional-cases" + qs(q)),
  createCase: (body: CaseCreateBody) => post<CaseRow>("/functional-cases", body),
  getCase: (projectId: string, id: string) =>
    get<CaseDetail>("/functional-cases/" + enc(id) + qs({ project_id: projectId })),
  /** D234：关注/取关（幂等；回执 follower_count 是操作后现查）。 */
  followCase: (projectId: string, id: string) =>
    post<CaseFollowOut>("/functional-cases/" + enc(id) + "/follow",
      { project_id: projectId, case_id: id }),
  unfollowCase: (projectId: string, id: string) =>
    post<CaseFollowOut>("/functional-cases/" + enc(id) + "/unfollow",
      { project_id: projectId, case_id: id }),
  updateCase: (id: string, body: CaseUpdateBody) =>
    patch<CaseRow>("/functional-cases/" + enc(id), body),
  /** 列表拖拽排序（2026-12-11）：ids 的先后即这些行的新顺序（只传本次可见的行）。 */
  sortCases: (body: { project_id: string; ids: string[] }) =>
    post<{ updated: number }>("/functional-cases/sort", body),
  deleteCase: (projectId: string, id: string) =>
    post<{ ok: boolean; affected: number }>("/functional-cases/" + enc(id) + "/delete",
      { project_id: projectId, case_id: id }),
  restoreCase: (projectId: string, id: string) =>
    post<CaseRow>("/functional-cases/" + enc(id) + "/restore",
      { project_id: projectId, case_id: id }),
  purgeCase: (projectId: string, id: string, confirmName: string) =>
    post<{ ok: boolean; affected: number }>("/functional-cases/" + enc(id) + "/purge",
      { project_id: projectId, case_id: id, confirm_name: confirmName }),
  batchDelete: (projectId: string, ids: string[]) =>
    post<{ ok: boolean; affected: number }>("/functional-cases/batch-delete",
      { project_id: projectId, case_ids: ids }),
  batchRestore: (projectId: string, ids: string[]) =>
    post<{ ok: boolean; affected: number }>("/functional-cases/batch-restore",
      { project_id: projectId, case_ids: ids }),
  /** D232：批量编辑优先级/模块；affect = 真正改到的「本项目正常用例」行数。 */
  batchUpdate: (body: CaseBatchUpdateBody) =>
    post<{ ok: boolean; affected: number }>("/functional-cases/batch-update", body),
  /** D233：批量复制（副本进本项目；回执带新用例 id，供列表定位/刷新）。 */
  batchCopy: (body: CaseBatchCopyBody) =>
    post<CaseBatchCopyOut>("/functional-cases/batch-copy", body),
  /** D236：统计（只读；total 吃当前视图，recycled_total 永远是回收站行数）。 */
  stats: (body: { project_id: string; group_by?: CaseStatsGroupBy; recycled?: boolean }) =>
    post<CaseStats>("/functional-cases/stats", body),
  batchPurge: (projectId: string, ids: string[]) =>
    post<{ ok: boolean; affected: number }>("/functional-cases/batch-purge",
      { project_id: projectId, case_ids: ids }),

  comments: (projectId: string, caseId: string) =>
    get<{ items: CaseComment[]; total: number }>("/functional-cases/" + enc(caseId) + "/comments"
      + qs({ project_id: projectId })),
  addComment: (projectId: string, caseId: string, content: string, parentId?: string | null) =>
    post<CaseComment>("/functional-cases/" + enc(caseId) + "/comments",
      { project_id: projectId, case_id: caseId, content, parent_id: parentId ?? null }),
  updateComment: (projectId: string, commentId: string, content: string) =>
    patch<CaseComment>("/functional-case-comments/" + enc(commentId),
      { project_id: projectId, comment_id: commentId, content }),
  deleteComment: (projectId: string, commentId: string) =>
    post<{ ok: boolean }>("/functional-case-comments/" + enc(commentId) + "/delete",
      { project_id: projectId, comment_id: commentId }),

  relations: (projectId: string, caseId: string) =>
    get<CaseRelations>("/functional-cases/" + enc(caseId) + "/relations"
      + qs({ project_id: projectId })),
  addRelation: (projectId: string, caseId: string, targetCaseId: string,
                relationType: "predecessor" | "successor") =>
    post<CaseRelationItem>("/functional-cases/" + enc(caseId) + "/relations",
      { project_id: projectId, case_id: caseId, target_case_id: targetCaseId,
        relation_type: relationType }),
  deleteRelation: (projectId: string, relationId: string) =>
    post<{ ok: boolean }>("/functional-case-relations/" + enc(relationId) + "/delete",
      { project_id: projectId, relation_id: relationId }),

  // ── 1.4 详情补齐（2026-12-08 对齐波 B1）─────────────────────────────────
  /** 关联缺陷（只读反查）。加/删关联用 defectApi.addLinks / removeLink。 */
  defectLinks: (projectId: string, caseId: string) =>
    get<{ items: CaseDefectLink[]; total: number }>("/functional-cases/" + enc(caseId)
      + "/defect-links" + qs({ project_id: projectId })),
  /** 变更历史（seq 最新在前；流水自写面接入日起才有，空列表如实渲染空态）。 */
  changes: (projectId: string, caseId: string, current = 1, size = 20) =>
    get<{ items: CaseChangeRow[]; total: number }>("/functional-cases/" + enc(caseId)
      + "/changes" + qs({ project_id: projectId, current, size })),

  // ── D684：版本链与字段级对比（缺口⑥ 设计 §4.5，后端已落地，本刀补前端）────────
  /** 版本链（created_at 升序，最老在前；当前版本行 is_latest=true）。回包顶层 ref_id
   *  是血缘键——发对比时必须原样带回：后端校验两个版本同属一条用例（不同 ref_id 422）。 */
  caseVersions: (projectId: string, caseId: string) =>
    get<CaseVersionsOut>("/functional-cases/" + enc(caseId) + "/versions"
      + qs({ project_id: projectId })),
  /** 0125：版本写操作——创建版本（以项目版本新建一行快照）、检出（以旧版本行快照插新行）、置为最新、删除历史版本。 */
  checkoutVersion: (projectId: string, caseId: string, versionRowId: string) =>
    post<CaseRow>("/functional-cases/checkout",
      { project_id: projectId, case_id: caseId, version_id: versionRowId }),
  createVersion: (projectId: string, caseId: string, versionId: string) =>
    post<CaseRow>("/functional-cases/" + enc(caseId) + "/versions",
      { project_id: projectId, case_id: caseId, version_id: versionId }),
  setLatestVersion: (projectId: string, caseId: string, versionId: string) =>
    post<CaseVersionsOut>("/functional-cases/versions/set-latest",
      { project_id: projectId, case_id: caseId, version_id: versionId }),
  deleteVersion: (projectId: string, caseId: string, versionId: string) =>
    post<{ ok: boolean; affected: number }>("/functional-cases/versions/delete",
      { project_id: projectId, case_id: caseId, version_id: versionId }),
  /** 0125：按勾选 id 集合生成依赖关系图。 */
  caseGraph: (projectId: string, caseIds: string[]) =>
    post<CaseGraphOut>("/functional-cases/graph", { project_id: projectId, case_ids: caseIds }),

  /** 字段级并排对比（六个内容字段）。refId 由页面从 caseVersions 回包顶层取来传入，
   *  封装不自己再发一次 GET 只为拿血缘键——版本链已在屏上，多发一次是浪费。 */
  caseDiff: (projectId: string, refId: string, leftId: string, rightId: string) =>
    post<CaseDiffOut>("/functional-cases/diff",
      { project_id: projectId, ref_id: refId, left_id: leftId, right_id: rightId }),

  // ── D205：Excel 模板 / 导入 / 导出 ───────────────────────────────────────
  /** 模板下载（当前/默认模板的自定义字段列 + 填写说明页）。 */
  importTemplate: (projectId: string, templateId?: string) =>
    getBlob("/functional-cases/import-template" + qs({ project_id: projectId, template_id: templateId })),
  /** 导出（只读）。D235 起筛选轴与列表对齐：filter / followed_by_me / ids。 */
  exportCases: (q: { project_id: string; module_id?: string; keyword?: string;
    priority?: string; template_id?: string; include_recycled?: boolean;
    filter?: string; followed_by_me?: boolean; ids?: string }) =>
    getBlob("/functional-cases/export" + qs(q)),
  /** 导入（multipart，全有或全无；失败 details.errors 带 Excel 行号）。 */
  importCases: (form: FormData) =>
    postForm<{ created: number; rows: number }>("/functional-cases/import", form),

  // ── D339（审计 A5）：`.xmind` 模板 / 导出 / 导入 ──────────────────────────
  /** 空白脑图模板（词表写在全的示例：`tc:` / `id:` / `pc:` / `rc:` / `tag:` + 步骤）。 */
  xmindTemplate: (projectId: string) =>
    getBlob("/functional-cases/xmind-template" + qs({ project_id: projectId })),
  /** 导出脑图：不给 module_id = 整项目，给了只导那棵子树；给 ids = 只导所选（≤500）。 */
  exportXmind: (q: { project_id: string; module_id?: string; ids?: string }) =>
    getBlob("/functional-cases/xmind-export" + qs(q)),
  /**
   * 导入脑图（multipart，全有或全无）。`id:` 命中已有用例 = 更新，没命中 = 该行报错
   * （不是新建，见后端口径），没写 `id:` = 新建；失败 details.errors 带脑图路径。
   */
  importXmind: (form: FormData) =>
    postForm<{ created: number; updated: number; rows: number; modules: number }>(
      "/functional-cases/xmind-import", form),
};

// ── D268 用例脑图（C11）─────────────────────────────────────────────────
export type MinderCase = { id: string; num: number; name: string; priority: string };

export type MinderNode = {
  id: string;
  /** 作用域树（计划/评审脑图）只有 module 层，没有便签；缺省按 module 画。 */
  kind?: "module" | "note";
  name: string;
  parent_id?: string | null;
  sort?: number;
  case_count: number;
  cases: MinderCase[];
  children: MinderNode[];
};

export type MinderTree = {
  project_id?: string;
  nodes: MinderNode[];
  unfiled_cases: MinderCase[];
  total_cases: number;
};

/** 后端契约见 `functional/services.py::functional_minder_*`：
 *  树 = 模块 + 便签 + 用例叶；用例只挂模块；便签可挂模块/便签。 */
export const functionalMinderApi = {
  tree: (projectId: string) => get<MinderTree>("/functional-minder" + qs({ project_id: projectId })),
  createNote: (projectId: string, name: string, parentId: string | null = null) =>
    post<MinderNode>("/functional-minder/notes", { project_id: projectId, parent_id: parentId, name }),
  updateNote: (noteId: string, body: { project_id: string; name?: string;
                                        parent_id?: string | null; parent_set?: boolean }) =>
    patch<MinderNode>("/functional-minder/notes/" + enc(noteId), body),
  deleteNote: (projectId: string, noteId: string) =>
    post<{ ok: boolean }>("/functional-minder/notes/" + enc(noteId) + "/delete",
      { project_id: projectId, note_id: noteId }),
};
