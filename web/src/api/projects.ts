// 项目列表 / 详情 / 归档 / 软删 / 回收站 / 恢复 / 彻底删除（G10 / 0098 生命周期两轴）。
//
// 口径对表（逐端点核过源码，改后端先看这里）：
// · GET /projects（routes.py:107）：keyset 分页，响应 {items, next_cursor}——**没有 total**，
//   排序 created_at DESC（routes 层直接 dump dict，不是 @service 的 Page）。size 硬上限 200
//   （core/errors.paginate）。D845 起 ProjectOut 带 created_at（list_projects 早已 select 该列，
//   只是没进 ProjectOut）；列表页是否画「创建时间」列以 MS 实测列集为准，不凭有字段就加。
// · 生命周期五端点（project_lifecycle_services.py，L5 裁定不开新动词）：
//   POST /projects/{id}/delete   perm project:delete  body {project_id, confirm_name} → OkOut
//   POST /projects/{id}/purge    perm project:delete  body {project_id, confirm_name} → OkOut
//   POST /projects/{id}/restore  perm project:update  body {project_id}               → OkOut
//   GET  /project-recycle?current=&size=  perm auth:self + dynamic，页码分页**带 total**，
//   返回 RecycleProjectOut（只有 my_role，没有 my_perms）。
// · PATCH /projects/{id} 的 archived 轴：None = 不动（PATCH 语义）；翻归档本身不受
//   archived 拦（update_project 注释：不然归档进去就再也出不来）。
// 软删逐字确认（confirm_name 必须全等，后端 409 name_mismatch）：前端把「输入全等才可提交」
// 做在按钮禁用上，但**不许**据此省掉输入框——后端的逐字校验是门禁，前端只是把失败提前。
import { get, patch, post, put } from "./client";

/** ProjectOut 的前端镜像（iam/schemas.py:197-228，逐字段核对）。 */
export interface ProjectRow {
  id: string;
  name: string;
  description: string | null;
  status: string;
  my_role: string | null;
  my_perms: string[];
  archived: boolean;
  /** 列表与详情都填；类型仍留 null 通道：出参声明是 Optional，前端不许替后端打包票。 */
  member_count: number | null;
  created_by: string | null;
  created_by_name: string | null;
  /** D845：后端 ProjectOut 新带的创建时间（ISO，UTC 偏移按 UtcDateTime 列带 +00:00）。
   *  老后端没有这个键时是 undefined，展示层用「—」兜底，不画假时间。 */
  created_at?: string | null;
  /** D1421：MS 项目列表有「创建时间 / 更新时间」两列；后端 ProjectOut 补带 updated_at。
   *  可选：老后端无此键时展示层用「—」兜底，不画假时间。 */
  updated_at?: string | null;
  /** 列表谓词已滤 deleted_at IS NULL，活列表里恒 null；详情按出参形状保留。 */
  deleted_at: string | null;
}

/** RecycleProjectOut 镜像（project_lifecycle_services.py:63-70）。 */
export interface RecycleProjectRow {
  id: string;
  name: string;
  description: string | null;
  deleted_at: string | null;
  deleted_by: string | null;
  deleted_by_name: string | null;
  my_role: string | null;
}

/** 0137：项目扩展配置（project_meta/project_profile）。新建/编辑表单的平台/模板/第三方单号等字段。
 *  与 ProjectOut 分表存放：ProjectOut 是既有 IAM 出参，不往里塞未声明字段。 */
export interface ProjectProfile {
  project_id: string;
  platform: string | null;
  case_template_id: string | null;
  issue_template_id: string | null;
  api_template_id: string | null;
  third_party_template: boolean;
  tapd_id: string | null;
  azure_devops_id: string | null;
  azure_filter_id: string | null;
  issue_config: Record<string, unknown> | null;
  updated_by: string | null;
  updated_at: string | null;
}

export interface ProjectProfileInput {
  project_id: string;
  platform?: string | null;
  case_template_id?: string | null;
  issue_template_id?: string | null;
  api_template_id?: string | null;
  third_party_template?: boolean;
  tapd_id?: string | null;
  azure_devops_id?: string | null;
  azure_filter_id?: string | null;
  issue_config?: Record<string, unknown> | null;
}

/** 成员行镜像（iam/schemas.py MemberOut 的最小读面；只读展示，管理在项目设置里）。 */
export interface ProjectMemberRow {
  id: string;
  project_id: string;
  user_id: string;
  role_code: string;
  account: string;
  name: string;
  email: string | null;
  phone?: string | null;
}

export interface ProjectPage {
  items: ProjectRow[];
  next_cursor: string | null;
}

/** 回收站是页码分页：total 有值（Page dump 时 None 会省略键，所以类型上是可选）。 */
export interface RecyclePage {
  items: RecycleProjectRow[];
  next_cursor?: string | null;
  total?: number | null;
}

/** 每页 200 = 后端 paginate 的 size 硬上限，取上限是为了少跑几趟网络。 */
export const PROJECT_PAGE_SIZE = 200;
/**
 * 翻页安全网：最多 5 页（= 1000 条）。这不是产品阈值，是防 cursor 异常时死循环的兜底——
 * 项目是小体量实体（工作台按 size=200 单页取完不翻页），正常永远走不到第 5 页；
 * 真走到了就按「只取到前 1000 条，列表可能不全」的截断句显形，不假装取全了。
 */
export const PROJECT_FETCH_MAX_PAGES = 5;

function qs(params: Record<string, string | number | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === "") continue;
    sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? "?" + s : "";
}

const enc = encodeURIComponent;

export const projectsApi = {
  listPage: (cursor?: string | null, size = PROJECT_PAGE_SIZE) =>
    get<ProjectPage>("/projects" + qs({ cursor: cursor ?? undefined, size })),

  /**
   * 取全量活项目（后端不收 keyword/archived 参数，业主钦定的首选方案是前端本地筛）：
   * 沿 next_cursor 翻到尽头或撞上安全网。truncated = 安全网触发，调用方必须显形。
   */
  listAll: async (): Promise<{ items: ProjectRow[]; truncated: boolean }> => {
    const items: ProjectRow[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < PROJECT_FETCH_MAX_PAGES; page += 1) {
      const r = await projectsApi.listPage(cursor);
      items.push(...r.items);
      cursor = r.next_cursor;
      if (cursor == null) return { items, truncated: false };
    }
    return { items, truncated: true };
  },

  get: (projectId: string) => get<ProjectRow>("/projects/" + enc(projectId)),

  /** 0137：扩展配置读写（project_meta /project-profile；不存在时后端回默认空值）。 */
  getProfile: (projectId: string) =>
    get<ProjectProfile>("/project-profile?project_id=" + enc(projectId), { silent: true }),
  saveProfile: (body: ProjectProfileInput) => put<ProjectProfile>("/project-profile", body),

  /** 0137：成员列表只读（管理入口在项目设置 → 项目成员，由系统线负责）。 */
  members: (projectId: string) =>
    get<{ items: ProjectMemberRow[] }>("/projects/" + enc(projectId) + "/members", { silent: true }),

  /** organization_id 可选（D269）：未选 = 后端落默认组织；显式选了非成员组织后端 403。 */
  create: (body: { name: string; description?: string | null; organization_id?: string | null }) =>
    post<ProjectRow>("/projects", body),

  update: (projectId: string, body: { name?: string; description?: string | null; archived?: boolean }) =>
    patch<ProjectRow>("/projects/" + enc(projectId), body),

  /** 移入回收站（软删）：confirm_name 必须与项目名逐字全等，否则后端 409。 */
  softDelete: (projectId: string, confirmName: string) =>
    post<{ ok: boolean }>("/projects/" + enc(projectId) + "/delete",
      { project_id: projectId, confirm_name: confirmName }),

  restore: (projectId: string) =>
    post<{ ok: boolean }>("/projects/" + enc(projectId) + "/restore", { project_id: projectId }),

  /** 彻底删除：物理删行不可恢复，同样逐字确认。 */
  purge: (projectId: string, confirmName: string) =>
    post<{ ok: boolean }>("/projects/" + enc(projectId) + "/purge",
      { project_id: projectId, confirm_name: confirmName }),

  recycleList: (current = 1, size = 20) =>
    get<RecyclePage>("/project-recycle" + qs({ current, size })),
};
