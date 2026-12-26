// 缺陷族前端镜像（D191；后端 app/modules/defect/services.py 为准）。
//
// 手写镜像而不是 `pnpm gen:api`：生成器会自起后端抢 :8321（plan.ts 文件头同一条禁令）。
// 行/入参类型**逐字对齐**后端 schemas.py；后端改字段时这里没有编译期护栏，
// 所以每条注释都点名后端出处，改动时照 services/schemas 现核。
//
// 状态词表与转移边是后端 models.py 的两份常量（`DEFECT_STATUSES` / `DEFECT_TRANSITIONS`）。
// 前端只拿它渲染下拉框；**真正的门禁在后端**（非法转移 409），这里漏一条只是少一个选项，
// 多一条会被后端当场拒绝——绝不反过来。
import { get, getBlob, patch, post, postForm } from "./client";

export type DefectRow = {
  id: string;
  num: number;
  project_id: string;
  template_id: string;
  title: string;
  description: string | null;
  status: string;
  priority: string;
  // D280：缺陷来源（自由文本）与严重程度（critical/major/minor/trivial，null = 未评估）
  source: string | null;
  severity: string | null;
  handle_user_id: string | null;
  handle_user_name: string | null;
  tags: string[];
  custom_fields: Record<string, unknown>;
  recycled: boolean;
  created_by: string | null;
  created_by_name: string | null;
  updated_by: string | null;
  updated_by_name: string | null;
  created_at: string | null;
  updated_at: string | null;
  delete_user: string | null;
  delete_user_name: string | null;
  delete_time: string | null;
  link_count: number;
  comment_count: number;
  follower_count: number;
  followed: boolean;
  // S-1 / D682「执行现场」三列指针（后端 schemas.py `DefectOut`，迁移 0106）。
  // 可空 = 「这个缺陷没有执行现场」，手工建的缺陷就是这个形状，不是缺数据。
  // 三列是一套：后端写入侧保证「有 run 才可能有 step_key，有 step_key 必带 row_no」，
  // 所以这里不做「只读到一半就当下划线」的兜底 —— 那种兜底会把后端的形状校验顶掉。
  source_run_id: string | null;
  source_step_key: string | null;
  source_row_no: number | null;
  /** 0126：第三方平台身份（后端 Defect.platform/external_key/platform_status；空 = 本地缺陷） */
  platform?: string | null;
  external_key?: string | null;
  platform_status?: string | null;
};

export type DefectPage = { items: DefectRow[]; total: number | null };

export type DefectComment = {
  id: string;
  defect_id: string;
  parent_id: string | null;
  content: string;
  reply_user_id: string | null;
  reply_user_name: string | null;
  created_by: string;
  created_by_name: string | null;
  created_at: string | null;
  updated_at: string | null;
  children: DefectComment[];
};

export type DefectLink = {
  id: string;
  defect_id: string;
  case_type: string;
  case_id: string;
  case_name: string | null;
  case_exists: boolean;
  // D1077：只读 join 回执（不进关联行、不落库）。对象缺失时后端一律回 null。
  priority?: string | null;
  module_id?: string | null;
  module_path?: string | null;
  project_name?: string | null;
  created_by: string | null;
  created_at: string | null;
};

export type DefectCaseOption = { id: string; name: string; status: string | null };
export type DefectCasePage = { items: DefectCaseOption[]; total: number };

export type DefectExport = { filename: string; content: string; exported: number; notes: string[] };

export const DEFECT_STATUSES = ["new", "in_process", "resolved", "rejected", "closed"] as const;

/** 与后端 models.DEFECT_TRANSITIONS 逐条同构（同态放行由 allowedStatuses 自己补）。 */
export const DEFECT_TRANSITIONS: Record<string, string[]> = {
  new: ["in_process", "rejected"],
  in_process: ["rejected", "resolved", "closed"],
  resolved: ["in_process", "closed"],
  rejected: ["in_process"],
  closed: ["in_process"],
};

export type DefectStatusMeta = { label: string; color: string };
const STATUS_META: Record<string, DefectStatusMeta> = {
  new: { label: "新建", color: "default" },
  in_process: { label: "处理中", color: "processing" },
  resolved: { label: "已解决", color: "success" },
  rejected: { label: "已拒绝", color: "warning" },
  closed: { label: "已关闭", color: "default" },
};
/** 词表外的值渲染原文（R112 口径：没见过的不许演成见过的）。 */
export function statusMeta(v: string): DefectStatusMeta {
  return STATUS_META[v] ?? { label: v, color: "default" };
}

/** 当前状态允许的去向（含自身：同态不构成转移，后端放行）。 */
export function allowedStatuses(current: string): string[] {
  return [current, ...(DEFECT_TRANSITIONS[current] ?? [])];
}

/** D280：严重程度四值（与后端 models.DEFECT_SEVERITIES 逐字一致）。
 *  null/缺省 = 未评估——不画默认等级，也不把未评估算成「一般」。 */
export const DEFECT_SEVERITIES = ["critical", "major", "minor", "trivial"] as const;
export type DefectSeverityMeta = { label: string; color: string };
const SEVERITY_META: Record<string, DefectSeverityMeta> = {
  critical: { label: "致命", color: "red" },
  major: { label: "严重", color: "volcano" },
  minor: { label: "一般", color: "blue" },
  trivial: { label: "提示", color: "default" },
};
/** 词表外的值渲染原文（R112 口径）。 */
export function severityMeta(v: string): DefectSeverityMeta {
  return SEVERITY_META[v] ?? { label: v, color: "default" };
}
/** 表单/筛选下拉的候选（中文标签）。 */
export const SEVERITY_OPTIONS = DEFECT_SEVERITIES.map((v) => ({ value: v, label: severityMeta(v).label }));

// F-9：「复制」建单时的标题后缀规则。
// 口径：先剥掉**一层**「（副本）」再追加——对已经是「X（副本）」的标题再复制，
// 得到「X（副本）」而不是「X（副本）（副本）」（连点两次复制不叠后缀）。
// 只剥一层是有意为之：有人手打的真标题「演练（副本）」复制后仍叫「演练（副本）」，
// 后缀数量不增不减；已带双后缀的历史脏数据复制一次也维持原样，只保证"不再更糟"，
// 不做递归清洗（递归会把人自己起的名字吞掉）。
// 长度上限 255 与后端 Field(max_length=255) 和输入框 maxLength 同口径：
// 超限时先截正文再补后缀，保证结果恰好 ≤255 且一定带后缀（可分辨"这是副本"）。
export const DEFECT_COPY_SUFFIX = "（副本）";
export function nextCopyTitle(title: string): string {
  const base = title.endsWith(DEFECT_COPY_SUFFIX)
    ? title.slice(0, -DEFECT_COPY_SUFFIX.length)
    : title;
  const room = 255 - DEFECT_COPY_SUFFIX.length;
  return (base.length > room ? base.slice(0, room) : base) + DEFECT_COPY_SUFFIX;
}

// ══════════ 状态流转配置（D267，后端 /defect-statuses）══════════
// 每个项目可整份覆盖默认图；后端空表 = 默认图，所以这里拿到的一定是生效图。
export type DefectFlowStatus = { key: string; name: string; is_start: boolean; is_end: boolean };
export type DefectFlowEdge = { from_key: string; to_key: string };
/** 图从哪来（D271）：项目自定义 > 所属组织模板 > 内置默认。 */
export type DefectFlowSource = "project" | "org" | "default";
/** 项目/组织两份读口共有的形状（assert 守卫只看这几列）。 */
export type DefectFlowView = {
  customized: boolean;
  source?: DefectFlowSource;
  start_key: string;
  statuses: DefectFlowStatus[];
  transitions: DefectFlowEdge[];
};
export type DefectFlow = DefectFlowView & { project_id: string };
export type OrgDefectFlow = DefectFlowView & { org_id: string };

export const defectFlowApi = {
  get: (projectId: string) => get<DefectFlow>("/defect-statuses" + qs({ project_id: projectId })),
  save: (projectId: string, statuses: DefectFlowStatus[], transitions: DefectFlowEdge[]) =>
    post<DefectFlow>("/defect-statuses", { project_id: projectId, statuses, transitions }),
  reset: (projectId: string) => post<DefectFlow>("/defect-statuses/reset", { project_id: projectId }),
};

/** D271：组织级状态流模板（授权在服务端按 org_cap_check 判定）。 */
export const defectOrgFlowApi = {
  get: (orgId: string) => post<OrgDefectFlow>("/system/orgs/defect-flow/get", { org_id: orgId }),
  save: (orgId: string, statuses: DefectFlowStatus[], transitions: DefectFlowEdge[]) =>
    post<OrgDefectFlow>("/system/orgs/defect-flow/save", { org_id: orgId, statuses, transitions }),
  reset: (orgId: string) => post<OrgDefectFlow>("/system/orgs/defect-flow/reset", { org_id: orgId }),
};

/** 形状守卫：拿到的不是图（老假接口/网关错误页）就不能塞进 state，否则渲染期炸。 */
export function isDefectFlow(x: unknown): x is DefectFlow {
  const f = x as DefectFlow | null;
  return Boolean(f) && Array.isArray(f!.statuses) && Array.isArray(f!.transitions)
    && typeof f!.start_key === "string";
}

export function isOrgDefectFlow(x: unknown): x is OrgDefectFlow {
  const f = x as OrgDefectFlow | null;
  return Boolean(f) && typeof f!.org_id === "string"
    && Array.isArray(f!.statuses) && Array.isArray(f!.transitions)
    && typeof f!.start_key === "string";
}

/** 状态名：优先用项目配置的 name；拉不到图时退回内置词表（陌生 key 渲染原文）。 */
export function flowLabel(flow: DefectFlow | null, key: string): string {
  return flow?.statuses.find((s) => s.key === key)?.name ?? statusMeta(key).label;
}

/** 当前状态允许的去向（含自身）：有图按图，没图按内置常量。 */
export function flowAllowed(flow: DefectFlow | null, current: string): string[] {
  if (!flow) return allowedStatuses(current);
  return [current, ...flow.transitions.filter((e) => e.from_key === current).map((e) => e.to_key)];
}

export const CASE_TYPE_LABELS: Record<string, string> = {
  api_case: "接口用例",
  scenario: "场景",
  ui_case: "UI 用例",
  adb_case: "ADB 用例",
  functional_case: "功能用例",
};

// ══════════════ S-1 / D682 执行现场卡（GET /defects/{id}/scene）══════════════
// 后端 `defect_scene`（services.py）**恒 200**，五种情况全靠 scene_status 分话 ——
// 所以这里没有「catch 404 当没有现场」那种写法：404 在这一页只可能是缺陷本身不存在，
// 拿它当「没有现场」就是把三态混成一句（口径纪律：没取到 / 取到为空 / 没权限 是三句话）。
// 词表与后端 schemas.py 的 `SceneStatus` 逐字一致；后端多一个值而这里没接，
// 表现是那张卡走到兜底分支 —— 所以兜底分支必须是「原样报出这个码」，不许翻成中文。
export type DefectSceneStatus = "none" | "ok" | "archived" | "missing" | "no_perm";

export type DefectSceneRun = {
  id: string;
  subject_type: string;
  // 非空：`run_record.subject_name` 是 `nullable=False` 的快照列（execution/models.py:22，
  // 「对象删除后仍可读」就是它存在的理由），后端 `DefectSceneRun.subject_name: str` 同口径。
  // 这里若写成可空，渲染处就得给一个永远不会出现的兜底分支 —— 那是假防御。
  subject_name: string;
  status: string;
  trigger: string;
  started_at: string | null;
  finished_at: string | null;
  elapsed_ms: number | null;
};

export type DefectSceneStep = {
  step_key: string;
  row_no: number;
  kind: string;
  status: string;
  subject_name: string | null;
  elapsed_ms: number | null;
  /** 该步的请求/响应/断言。archived 时后端给 null（body 随保留期清了，引用面还在）。 */
  detail: Record<string, unknown> | null;
};

/** 现场卡的一条制品。`reason` 只在用例类汇总节点（ui_case / adb_case）上有值：那份摘要来自
 *  步骤 detail（`ui_core` 的制品摘要带 reason），`run_artifact` 表里根本没有这一列。
 *  它是「这张图为什么被拍」唯一的出处，而同一次失败常留几张内容相同的 PNG —— 没有它就只能
 *  让人自己猜（详见 defectSceneCard.tsx 里 SceneShot 的注释）。 */
export type DefectSceneArtifact = {
  step_key: string | null; kind: string; ref: string; bytes: number | null;
  reason?: string | null;
};

export type DefectScene = {
  scene_status: DefectSceneStatus;
  source_run_id: string | null;
  source_step_key: string | null;
  source_row_no: number | null;
  run: DefectSceneRun | null;
  step: DefectSceneStep | null;
  artifacts: DefectSceneArtifact[];
};

// ══════════════ 缺口⑧：第三方缺陷平台（后端 schemas.py 逐字对齐）══════════════
// 后端 `defect_platform_list` / `defect_platform_config` / `defect_platform_sync`。
// token 只进不出：配置响应里只有 configured 布尔，没有 token 字段。
export type DefectPlatformOut = {
  name: string;
  label: string;
  configured: boolean;
};

export type DefectPlatformList = { items: DefectPlatformOut[] };

export type DefectPlatformConfigBody = {
  project_id: string;
  platform: string;
  platform_url: string;
  token: string;
  project_key: string;
};

export type DefectPlatformConfigOut = {
  project_id: string;
  platform: string;
  platform_url: string;
  project_key: string;
  configured: boolean;
};

export type DefectPlatformSyncOut = {
  platform: string;
  synced: number;
  stub: boolean;
  scanned?: number;
  created?: number;
  updated?: number;
  skipped?: number;
};

export type DefectListQuery = {
  project_id: string;
  current: number;
  size: number;
  recycled?: boolean;
  status?: string;
  priority?: string;
  handle_user_id?: string;
  keyword?: string;
  tag?: string;
  followed_by_me?: boolean;
  template_id?: string;
  /** 0126：平台 / 平台状态 / 创建人筛选 */
  platform?: string;
  platform_status?: string;
  created_by?: string;
  /** 0135：首页「未结」卡下钻（status 不在终态词表） */
  unclosed?: boolean;
  // D216：高级搜索条件组（JSON 串）。与上面各快捷筛选并行 AND，空串=没筛选。
  filter?: string;
};

export type DefectCreateBody = {
  project_id: string;
  title: string;
  description?: string | null;
  /** D289：MS v2 新建表单的状态下拉；不传 = 状态图起始态 */
  status?: string;
  priority?: string;
  /** D280：来源自由文本；严重程度四值（不填 = 未评估） */
  source?: string | null;
  severity?: string | null;
  handle_user_id?: string | null;
  tags?: string[];
  template_id?: string | null;
  custom_fields?: Record<string, unknown>;
  /** S-1 / D682：执行现场指针。三列要成套给（后端 422 `invalid_pointer` 管形状、
   *  404 `not_found` 管指不到东西），所以调用方**不许**只发 step_key。 */
  source_run_id?: string | null;
  source_step_key?: string | null;
  source_row_no?: number | null;
};

export type DefectUpdateBody = {
  project_id: string;
  title?: string;
  template_id?: string | null;
  custom_fields?: Record<string, unknown>;
  description?: string | null;
  description_set?: boolean;
  priority?: string;
  /** D280：`*_set` 三态——不带 = 不改，带 null = 清空（后端 plan/defect 同款哨兵） */
  source?: string | null;
  source_set?: boolean;
  severity?: string | null;
  severity_set?: boolean;
  handle_user_id?: string | null;
  handle_user_set?: boolean;
  status?: string;
  tags?: string[];
  // S-1 / D682：现场指针三态。哨兵名**不是** `source_run_id_set`，是后端 schemas.py:148-152
  // 那三个（去掉类型后缀的既有手法）：`source_run_set` / `source_step_set` /
  // `source_row_no_set`。名字写错不会报错、只会静默变成「什么都没改」的 200 —— 那是假门。
  // 清空现场要三列一起清：后端把这三列当一个原子引用（时间线也只记一条 source_scene）。
  source_run_id?: string | null;
  source_run_set?: boolean;
  source_step_key?: string | null;
  source_step_set?: boolean;
  source_row_no?: number | null;
  source_row_no_set?: boolean;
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

export type DefectPlatformTransitions = {
  defect_id: string;
  platform: string | null;
  external_key: string | null;
  platform_status: string | null;
  configured: boolean;
  transitions: Array<{ from_key: string; to_key: string }>;
  note: string;
};

export const defectApi = {
  list: (q: DefectListQuery) => get<DefectPage>("/defects" + qs(q)),

  create: (body: DefectCreateBody) => post<DefectRow>("/defects", body),
  update: (id: string, body: DefectUpdateBody) =>
    patch<DefectRow>("/defects/" + encodeURIComponent(id), body),
  /** 列表拖拽排序（2026-12-11）：ids 的先后即这些行的新顺序（只传本次可见的行）。 */
  sort: (body: { project_id: string; ids: string[] }) =>
    post<{ updated: number }>("/defects/sort", body),
  get: (projectId: string, id: string) =>
    get<DefectRow>("/defects/" + encodeURIComponent(id) + qs({ project_id: projectId })),
  /** S-1 / D682：执行现场卡的数据源。**恒 200**（五种情况在 body 的 scene_status 里），
   *  所以调用方只在「网络/权限外的真错」上报错，不许把 404 当成「没有现场」——
   *  这一页的 404 只可能是缺陷本身不存在（后端 defect_scene 的 docstring 同口径）。 */
  scene: (projectId: string, defectId: string) =>
    get<DefectScene>("/defects/" + encodeURIComponent(defectId) + "/scene"
      + qs({ project_id: projectId })),
  remove: (projectId: string, id: string) =>
    post<{ ok: boolean; affected: number }>("/defects/" + encodeURIComponent(id) + "/delete",
      { project_id: projectId, defect_id: id }),
  batchDelete: (projectId: string, ids: string[]) =>
    post<{ ok: boolean; affected: number }>("/defects/batch-delete", { project_id: projectId, defect_ids: ids }),
  batchUpdateTags: (projectId: string, ids: string[], action: "add_tags" | "clear_tags" | "replace_tags",
                    tags: string[]) =>
    post<{ ok: boolean; affected: number }>("/defects/batch-update",
      { project_id: projectId, defect_ids: ids, action, tags }),
  restore: (projectId: string, id: string) =>
    post<DefectRow>("/defects/" + encodeURIComponent(id) + "/restore", { project_id: projectId, defect_id: id }),
  purge: (projectId: string, id: string, confirmTitle: string) =>
    post<{ ok: boolean; affected: number }>("/defects/" + encodeURIComponent(id) + "/purge",
      { project_id: projectId, defect_id: id, confirm_title: confirmTitle }),
  batchRestore: (projectId: string, ids: string[]) =>
    post<{ ok: boolean; affected: number }>("/defects/batch-restore", { project_id: projectId, defect_ids: ids }),
  batchPurge: (projectId: string, ids: string[]) =>
    post<{ ok: boolean; affected: number }>("/defects/batch-purge", { project_id: projectId, defect_ids: ids }),

  comments: (projectId: string, defectId: string) =>
    get<{ items: DefectComment[]; total: number }>(
      "/defects/" + encodeURIComponent(defectId) + "/comments" + qs({ project_id: projectId })),
  addComment: (projectId: string, defectId: string, content: string, parentId?: string | null) =>
    post<DefectComment>("/defects/" + encodeURIComponent(defectId) + "/comments",
      { project_id: projectId, defect_id: defectId, content, parent_id: parentId ?? null }),
  updateComment: (projectId: string, commentId: string, content: string) =>
    patch<DefectComment>("/defect-comments/" + encodeURIComponent(commentId),
      { project_id: projectId, comment_id: commentId, content }),
  deleteComment: (projectId: string, commentId: string) =>
    post<{ ok: boolean; affected: number }>("/defect-comments/" + encodeURIComponent(commentId) + "/delete",
      { project_id: projectId, comment_id: commentId }),

  links: (projectId: string, defectId: string) =>
    get<{ items: DefectLink[]; total: number }>(
      "/defects/" + encodeURIComponent(defectId) + "/case-links" + qs({ project_id: projectId })),
  addLinks: (projectId: string, defectId: string, caseType: string, caseIds: string[]) =>
    post<{ created: number; skipped: number }>("/defect-links",
      { project_id: projectId, defect_id: defectId, case_type: caseType, case_ids: caseIds }),
  removeLink: (projectId: string, defectId: string, linkId: string) =>
    post<{ ok: boolean; affected: number }>("/defect-links/" + encodeURIComponent(linkId) + "/delete",
      { project_id: projectId, defect_id: defectId, link_id: linkId }),
  candidates: (projectId: string, defectId: string, caseType: string, keyword?: string,
               current = 1, size = 20) =>
    get<DefectCasePage>("/defect-link-candidates" + qs({
      project_id: projectId, defect_id: defectId, case_type: caseType,
      keyword, current, size,
    })),

  follow: (projectId: string, id: string) =>
    post<{ following: boolean; follower_count: number }>("/defects/" + encodeURIComponent(id) + "/follow",
      { project_id: projectId, defect_id: id }),
  unfollow: (projectId: string, id: string) =>
    post<{ following: boolean; follower_count: number }>("/defects/" + encodeURIComponent(id) + "/unfollow",
      { project_id: projectId, defect_id: id }),

  exportCsv: (projectId: string, ids?: string[], columns?: string[]) =>
    post<DefectExport>("/defects/export", {
      project_id: projectId, defect_ids: ids ?? null,
      ...(columns && columns.length ? { columns } : {}),
    }),
  exportColumns: (projectId: string) =>
    get<{ columns: { key: string; label: string }[] }>("/defect-export-columns" + qs({ project_id: projectId })),

  // ── D327（审计 A8）：Excel 模板 / 导入 / xlsx 导出 ─────────────────────────
  // 后端 app/modules/defect/routes.py 的独立 router（multipart 与文件流走不了 REGISTRY）。
  /** 模板下载：固定列 + 当前模板自定义字段列 + 「填写说明」页（状态/严重程度词表来自后端）。 */
  importTemplate: (projectId: string, templateId?: string) =>
    getBlob("/defects/import-template" + qs({ project_id: projectId, template_id: templateId })),
  /** xlsx 导出：列头 = 模板列头，改完能直接导回。与 exportCsv（CSV 那套列）并存不替换。 */
  exportXlsx: (projectId: string, opts?: { template_id?: string; ids?: string }) =>
    getBlob("/defects/export-xlsx" + qs({ project_id: projectId, ...opts })),
  /** 导入（multipart，全有或全无；失败 details.errors 带 Excel 行号）。
   *  FormData 可带 `mode=create|update`（update 按「编号」覆盖既有缺陷）。 */
  importDefects: (form: FormData) =>
    postForm<{ created: number; updated?: number; rows: number }>("/defects/import", form),

  // ── 缺口⑧：第三方缺陷平台集成（后端 app/modules/defect/services.py 三服务）──────
  /** 0135：缺陷平台状态流转只读面（platform/platform_status/transitions；占位适配器为空表）。 */
  platformTransitions: (projectId: string, defectId: string) =>
    get<DefectPlatformTransitions>("/defects/" + encodeURIComponent(defectId)
      + "/platform-transitions" + qs({ project_id: projectId }), { silent: true }),
  /** 平台目录：注册表全量 + 本项目是否已配置（configured）。GET /defects/platforms。 */
  platforms: (projectId: string) =>
    get<DefectPlatformList>("/defects/platforms" + qs({ project_id: projectId })),
  /** 配置平台连接（token 写入后不回显，响应只有 configured 布尔）。POST /defects/platforms/config。 */
  platformConfig: (body: DefectPlatformConfigBody) =>
    post<DefectPlatformConfigOut>("/defects/platforms/config", body),
  /** 触发同步（POST /defects/platforms/sync）。适配器未接入真实平台时返回空清单与 0 计数。 */
  platformSync: (body: { project_id: string; platform: string; since?: string }) =>
    post<DefectPlatformSyncOut>("/defects/platforms/sync", body),
};
