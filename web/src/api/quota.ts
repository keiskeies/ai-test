// 项目配额前端镜像（0130，对齐 iam/quota_services.py 的 project_quota_* 服务）。
// 定位键叫 target_project_id（不是 R157 的项目作用域口）：授权 = 系统管理员或该项目所属
// 工作空间管理员，端点静态位 system:workspace:quota:manage + dynamic_perm。
import { get, post } from "./client";

export interface QuotaDefaultConfig {
  limits: Record<string, number | null>;
  enabled_modules: Record<string, boolean>;
  max_threads: number | null;
  duration: number | null;
  vum_total: number | null;
  resource_pool: string[];
}

export interface ProjectQuotaDetail {
  project_id: string;
  project_name: string | null;
  workspace_id: string | null;
  /** False = 从未配置过（只受空间配额约束）；True = 有项目配额行（默认或自定义）。 */
  configured: boolean;
  use_default: boolean;
  limits: Record<string, number | null>;
  enabled_modules: Record<string, boolean>;
  max_threads: number | null;
  duration: number | null;
  vum_total: number | null;
  vum_used: number | null;
  resource_pool: string[];
  hard_enforce: boolean;
  defaults: Partial<QuotaDefaultConfig>;
  usage: Record<string, number>;
  exceeded: string[];
  updated_by: string | null;
  updated_at: string | null;
}

export interface ProjectQuotaRow {
  project_id: string;
  project_name: string;
  workspace_id: string | null;
  workspace_name: string | null;
  configured: boolean;
  use_default: boolean;
  limits: Record<string, number | null>;
  enabled_modules: Record<string, boolean>;
  max_threads: number | null;
  duration: number | null;
  vum_total: number | null;
  vum_used: number | null;
  resource_pool: string[];
  hard_enforce: boolean;
  usage: Record<string, number>;
  exceeded: string[];
  updated_by: string | null;
}

export interface ProjectQuotaDefaultOut extends QuotaDefaultConfig {
  workspace_id: string;
  updated_by: string | null;
  updated_at: string | null;
}

export interface ProjectQuotaUpdateBody {
  limits?: Record<string, number | null>;
  enabled_modules?: Record<string, boolean>;
  max_threads?: number | null;
  duration?: number | null;
  vum_total?: number | null;
  vum_used?: number | null;
  use_default?: boolean;
  resource_pool?: string[];
}

const enc = encodeURIComponent;

function qs(params: Record<string, string | boolean | undefined>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === "") continue;
    sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? "?" + s : "";
}

export const projectQuotaApi = {
  list: (params: { workspace_id?: string; q?: string; only_configured?: boolean }) =>
    get<{ items: ProjectQuotaRow[] }>("/system/projects/quota/list" + qs(params)),
  get: (targetProjectId: string) =>
    get<ProjectQuotaDetail>("/system/projects/quota?target_project_id=" + enc(targetProjectId)),
  update: (targetProjectId: string, body: ProjectQuotaUpdateBody) =>
    post<ProjectQuotaDetail>("/system/projects/quota/update",
      { target_project_id: targetProjectId, ...body }),
  reset: (targetProjectId: string) =>
    post<ProjectQuotaDetail>("/system/projects/quota/reset", { target_project_id: targetProjectId }),
  remove: (targetProjectId: string) =>
    post<{ ok: boolean }>("/system/projects/quota/delete", { target_project_id: targetProjectId }),
  defaultGet: (workspaceId: string) =>
    get<ProjectQuotaDefaultOut>("/system/projects/quota/default?workspace_id=" + enc(workspaceId)),
  defaultUpdate: (workspaceId: string, body: {
    limits?: Record<string, number | null>;
    enabled_modules?: Record<string, boolean>;
    max_threads?: number | null;
    duration?: number | null;
    vum_total?: number | null;
    resource_pool?: string[];
  }) => post<ProjectQuotaDefaultOut>("/system/projects/quota/default/update",
    { workspace_id: workspaceId, ...body }),
};
