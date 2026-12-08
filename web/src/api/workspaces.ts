// 工作空间（计划 6.1 / G1，方案 B）+ 配额（6.2 / D9）。
// 工作空间是「可见 / 可切换 / 可配额」的治理分组层，不是行级租户边界：
// 项目数据可见性仍按 project_member，本文件里的口不授予任何项目数据权限。
// 与 org.ts 同口径：治理读接口也用 POST（后端 dynamic_perm，授权在体内按空间角色判）。
import { post } from "./client";

export type WorkspaceRole = "WORKSPACE_ADMIN" | "WORKSPACE_MEMBER";

export const WORKSPACE_ROLE_OPTIONS: { value: WorkspaceRole; label: string }[] = [
  { value: "WORKSPACE_MEMBER", label: "空间成员" },
  { value: "WORKSPACE_ADMIN", label: "空间管理员" },
];

export const WS_ROLE_LABEL: Record<string, string> = {
  SYSTEM_ADMIN: "平台管理员", WORKSPACE_ADMIN: "空间管理员", WORKSPACE_MEMBER: "空间成员",
};

export interface WorkspaceItem {
  id: string;
  org_id: string;
  org_name: string | null;
  name: string;
  member_count: number;
  project_count: number;
  /** 系统管理员 = SYSTEM_ADMIN；非成员在列表里不出现。 */
  my_role: string | null;
  created_at: string | null;
}

export interface WorkspaceMemberRow {
  id: string;
  workspace_id: string;
  user_id: string;
  role_code: string;
  account: string | null;
  name: string | null;
  /** 6.2 软告警通道：仅添加成员的回显有意义；None = 无告警。 */
  quota_warning?: string | null;
}

export interface WorkspaceProjectRow {
  id: string;
  name: string;
  description: string | null;
  status: string;
  quota_warning?: string | null;
}

export interface WorkspaceMineRow {
  workspace_id: string;
  name: string;
  org_id: string;
  org_name: string | null;
  role_code: string;
}

export const workspaceApi = {
  list: (q = "", orgId?: string | null) =>
    post<{ items: WorkspaceItem[] }>("/system/workspaces/query", { q, org_id: orgId ?? null }),
  get: (workspaceId: string) =>
    post<WorkspaceItem>("/system/workspaces/get", { workspace_id: workspaceId }),
  create: (body: { org_id: string; name: string }) =>
    post<WorkspaceItem>("/system/workspaces", body),
  update: (workspaceId: string, name: string) =>
    post<WorkspaceItem>("/system/workspaces/update", { workspace_id: workspaceId, name }),
  remove: (workspaceId: string) =>
    post<{ ok: boolean }>("/system/workspaces/delete", { workspace_id: workspaceId }),
  members: (workspaceId: string) =>
    post<{ items: WorkspaceMemberRow[] }>("/system/workspaces/members/query",
      { workspace_id: workspaceId }),
  setMember: (workspaceId: string, account: string, roleCode: WorkspaceRole) =>
    post<WorkspaceMemberRow>("/system/workspaces/members/set",
      { workspace_id: workspaceId, account, role_code: roleCode }),
  removeMember: (workspaceId: string, userId: string) =>
    post<{ ok: boolean }>("/system/workspaces/members/remove",
      { workspace_id: workspaceId, user_id: userId }),
  projects: (workspaceId: string) =>
    post<{ items: WorkspaceProjectRow[] }>("/system/workspaces/projects/query",
      { workspace_id: workspaceId }),
  assignProject: (workspaceId: string, targetProjectId: string) =>
    post<WorkspaceProjectRow>("/system/workspaces/projects/assign",
      { workspace_id: workspaceId, target_project_id: targetProjectId }),
  unassignProject: (workspaceId: string, targetProjectId: string) =>
    post<{ ok: boolean }>("/system/workspaces/projects/remove",
      { workspace_id: workspaceId, target_project_id: targetProjectId }),
  /** 顶栏「切换工作空间」的数据源：我可见/可切换的空间（系统管理员 = 全部）。 */
  mine: () => post<{ items: WorkspaceMineRow[] }>("/my-workspaces", {}),
};

// ── 配额（6.2 / D9 先软后硬）────────────────────────────────────────────────
// 词表逐字对齐后端 quota_services.QUOTA_KEYS / QUOTA_LABELS / QUOTA_MODULES。
// 并发 / 压测时长 / VUM 在本仓没有存储与计数口径 → 不做格子（不编词表）。

export const QUOTA_KEYS = ["member", "project", "api", "performance", "resource_pool"] as const;
export type QuotaKey = (typeof QUOTA_KEYS)[number];
export const QUOTA_LABELS: Record<string, string> = {
  member: "成员数", project: "项目数", api: "接口数",
  performance: "性能用例数", resource_pool: "资源池数",
};
export const QUOTA_MODULES = ["api", "performance", "ui", "functional", "defect"] as const;
export type QuotaModule = (typeof QUOTA_MODULES)[number];
export const MODULE_LABELS: Record<string, string> = {
  api: "接口测试", performance: "性能测试", ui: "UI 测试",
  functional: "功能用例", defect: "缺陷管理",
};

export interface QuotaDetail {
  workspace_id: string;
  /** 生效值 = 平台默认被本空间偏离值覆盖后；null = 不限。 */
  limits: Record<string, number | null>;
  defaults: Record<string, number | null>;
  usage: Record<string, number>;
  enabled_modules: Record<string, boolean>;
  hard_enforce: boolean;
  exceeded: string[];
  updated_by: string | null;
}

export interface QuotaRow {
  workspace_id: string;
  workspace_name: string;
  org_name: string | null;
  member_count: number;
  project_count: number;
  hard_enforce: boolean;
  /** 前端按它决定编辑入口画不画（普通成员挂编辑钮 = 假门）。 */
  my_role: string | null;
  /** 本空间的偏离值（生效值在编辑抽屉里给）。 */
  limits: Record<string, number | null>;
}

export interface QuotaDefaults {
  limits: Record<string, number | null>;
  enabled_modules: Record<string, boolean>;
}

export const quotaApi = {
  get: (workspaceId: string) =>
    post<QuotaDetail>("/system/workspaces/quota/get", { workspace_id: workspaceId }),
  update: (workspaceId: string, body: {
    limits?: Record<string, number | null>;
    enabled_modules?: Record<string, boolean>;
    hard_enforce?: boolean;
  }) => post<QuotaDetail>("/system/workspaces/quota/update", { workspace_id: workspaceId, ...body }),
  list: (q = "") => post<{ items: QuotaRow[] }>("/system/workspaces/quota/query", { q }),
  defaultsGet: () => post<QuotaDefaults>("/system/quota/defaults/get", {}),
  defaultsUpdate: (body: {
    limits?: Record<string, number | null>;
    enabled_modules?: Record<string, boolean>;
  }) => post<QuotaDefaults>("/system/quota/defaults/update", body),
};
