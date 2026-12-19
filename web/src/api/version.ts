// 项目版本前端镜像（D295；后端 app/modules/versioning/schemas.py 为准）。
// gen:api 不出货（会自起后端抢业主的 :8321），这里手写与后端逐字段一致的交集：
// 后端字段一改，下列消费点先编译报错，而不是在运行期悄悄读到 undefined。
import { get, patch, post } from "./client";
import type { Page } from "./api";

export type VersionStatus = "open" | "closed";

/** 后端 VersionOut 同形。usage_count = 五类资产引用数之和（功能用例/场景/接口定义/接口用例/性能用例）。 */
export type ProjectVersion = {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  status: VersionStatus;
  latest: boolean;
  publish_time: string | null;
  start_time: string | null;
  end_time: string | null;
  create_user: string | null;
  create_user_name: string | null;
  usage_count: number;
  created_at: string | null;
  updated_at: string | null;
};

/** VersionUsageOut：删除 409 的 details 与 GET usage 同一套键。 */
export type VersionUsage = {
  version_id: string;
  functional_case: number;
  scenario: number;
  api_definition: number;
  api_case: number;
  perf_case: number;
  total: number;
};

/** VersionAssetOut：版本视图里的一类资产。count 含回收站（与删除拦截同口径），
 *  live_count 只算在库行——回收站里的资产不算「这个版本的内容」。 */
export type VersionAsset = {
  key: "functional_case" | "scenario" | "api_definition" | "api_case" | "perf_case";
  label: string;
  count: number;
  live_count: number;
  /** 该资产的列表页路径；没有独立列表页的（接口用例）= null，前端不画链接 */
  route: string | null;
};

export type VersionOverview = {
  version: ProjectVersion;
  assets: VersionAsset[];
  total: number;
  live_total: number;
};

export type VersionDeleteCheck = {
  version_id: string;
  can_delete: boolean;
  latest: boolean;
  in_use: boolean;
  blockers: string[];
  usage: VersionUsage | null;
};

/** VersionOptionOut：资产表单/列表筛选用的下拉项（只含 open）。 */
export type VersionOption = { id: string; name: string; latest: boolean };

export type VersionCreateBody = {
  project_id: string;
  name: string;
  description?: string | null;
  status?: VersionStatus;
  latest?: boolean;
  publish_time?: string | null;
  start_time?: string | null;
  end_time?: string | null;
};

/** 三态哨兵与后端一致：*_set=true 才动该时间字段（值为 null 即清空）。 */
export type VersionUpdateBody = {
  project_id: string;
  version_id: string;
  name?: string | null;
  description?: string | null;
  description_set?: boolean;
  status?: VersionStatus | null;
  latest?: boolean | null;
  publish_time?: string | null;
  publish_time_set?: boolean;
  start_time?: string | null;
  start_time_set?: boolean;
  end_time?: string | null;
  end_time_set?: boolean;
};

function enc(v: string): string {
  return encodeURIComponent(v);
}

function qs(o: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  return q.toString();
}

export const versionApi = {
  list: (projectId: string,
         opts: { keyword?: string; include_closed?: boolean; status?: VersionStatus;
                 create_user?: string; order_by?: string; order_dir?: "asc" | "desc";
                 current?: number; size?: number } = {}) =>
    get<Page<ProjectVersion>>("/project-versions?" + qs({ project_id: projectId, ...opts }), { silent: true }),

  get: (versionId: string, projectId: string) =>
    get<ProjectVersion>("/project-versions/" + enc(versionId) + "?project_id=" + enc(projectId)),

  create: (body: VersionCreateBody) => post<ProjectVersion>("/project-versions", body),

  update: (versionId: string, body: VersionUpdateBody) =>
    patch<ProjectVersion>("/project-versions/" + enc(versionId), body),

  remove: (versionId: string, body: { project_id: string; version_id: string }) =>
    post<{ ok: boolean }>("/project-versions/" + enc(versionId) + "/delete", body),

  setLatest: (versionId: string, body: { project_id: string; version_id: string }) =>
    post<ProjectVersion>("/project-versions/" + enc(versionId) + "/set-latest", body),

  /** 版本视图：该版本下五类资产的计数（含回收站 + 在库两个口径）。 */
  overview: (versionId: string, projectId: string) =>
    get<VersionOverview>("/project-versions/" + enc(versionId) + "/overview?project_id="
      + enc(projectId)),

  usage: (versionId: string, projectId: string) =>
    get<VersionUsage>("/project-versions/" + enc(versionId) + "/usage?project_id=" + enc(projectId)),

  /** 0132：删除前预检（最新版/被引用会拦，先摊开原因与用量）。 */
  deleteCheck: (versionId: string, projectId: string) =>
    get<VersionDeleteCheck>("/project-versions/" + enc(versionId) + "/delete-check?project_id="
      + enc(projectId)),

  /** 下拉选项：只回 open 版本（closed 是历史，不该出现在新资产的表单里）。
   *
   * 形状兜底：这个口被顶栏、四个列表、各资产表单共用，拿到非数组（后端改信封、
   * 或测试桩只回了 `{items:[]}`）时一律退化成「没有候选 = 不画下拉」，
   * 而不是让 `.map` 在渲染里炸掉整页。 */
  options: async (projectId: string): Promise<VersionOption[]> => {
    const r = await get<VersionOption[]>(
      "/project-version-options?project_id=" + enc(projectId), { silent: true });
    return Array.isArray(r) ? r : [];
  },

  enableGet: (projectId: string) =>
    get<{ project_id: string; enabled: boolean }>(
      "/project-version-enable?project_id=" + enc(projectId), { silent: true }),

  enableSet: (projectId: string, enabled: boolean) =>
    post<{ project_id: string; enabled: boolean }>("/project-version-enable",
      { project_id: projectId, enabled }),
};
