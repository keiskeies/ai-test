// 工作空间（计划 6.1 / G1，方案 B）+ 配额（6.2 / D9）。
// 工作空间是「可见 / 可切换 / 可配额」的治理分组层，不是行级租户边界：
// 项目数据可见性仍按 project_member，本文件里的口不授予任何项目数据权限。
// 与 org.ts 同口径：治理读接口也用 POST（后端 dynamic_perm，授权在体内按空间角色判）。
import { get, post } from "./client";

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
  /** 0138：描述（可空；存量/旧响应缺席时按空值降级）。 */
  description?: string | null;
  member_count: number;
  project_count: number;
  /** 系统管理员 = SYSTEM_ADMIN；非成员在列表里不出现。 */
  my_role: string | null;
  created_at: string | null;
}

/** 成员行内嵌的用户组标签（0130，对齐后端 GroupRefOut：只读引用，不含权限位）。 */
export interface WorkspaceMemberGroup {
  id: string;
  name: string;
  type: string;
  scope_id?: string | null;
  is_global?: boolean;
}

export interface WorkspaceMemberRow {
  id: string;
  workspace_id: string;
  user_id: string;
  role_code: string;
  account: string | null;
  name: string | null;
  /** 0130：成员列补齐（邮箱/手机号/本空间用户组标签）。旧响应缺席时按空值降级。 */
  email?: string | null;
  phone?: string | null;
  group_ids?: string[];
  groups?: WorkspaceMemberGroup[];
  /** 6.2 软告警通道：仅添加成员的回显有意义；None = 无告警。 */
  quota_warning?: string | null;
}

/** 批量添加/调整成员的回执（0130：未知账号逐条失败，不静默吞）。 */
export interface WorkspaceMemberBatchResult {
  items: WorkspaceMemberRow[];
  created: number;
  updated: number;
  failures: { account?: string | null; user_id?: string | null; reason: string }[];
  quota_warning?: string | null;
}

export interface WorkspaceMemberBatchRemoveResult {
  ok: boolean;
  removed: string[];
  not_member: string[];
}

/** 工作空间用户组（GROUP type=WORKSPACE，scope_id=本空间；用于成员归属多选）。 */
export interface WorkspaceGroupItem {
  id: string;
  name: string;
  description?: string | null;
  type: string;
  scope_id?: string | null;
}

export interface WorkspaceProjectRow {
  id: string;
  name: string;
  description: string | null;
  status: string;
  quota_warning?: string | null;
  /** 0138：当前调用者能否在该项目上管理成员（成员抽屉「加入项目」候选按它过滤）。 */
  can_manage_members?: boolean;
}

/** 0138：工作空间成员批量加入项目的逐条回执。 */
export interface WorkspaceProjectMemberAddResult {
  target_project_id: string;
  added: number;
  skipped: number;
  failed: number;
  items: { user_id: string; account?: string | null; status: string; reason?: string | null }[];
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
  create: (body: { org_id: string; name: string; description?: string | null }) =>
    post<WorkspaceItem>("/system/workspaces", body),
  update: (workspaceId: string, name: string, description?: string | null) =>
    post<WorkspaceItem>("/system/workspaces/update", {
      workspace_id: workspaceId, name,
      // undefined = 不带该键（后端不改描述）；"" = 清除；非空 = 写入。
      ...(description !== undefined ? { description } : {}),
    }),
  remove: (workspaceId: string) =>
    post<{ ok: boolean }>("/system/workspaces/delete", { workspace_id: workspaceId }),
  members: (workspaceId: string) =>
    post<{ items: WorkspaceMemberRow[] }>("/system/workspaces/members/query",
      { workspace_id: workspaceId }),
  setMember: (workspaceId: string, account: string, roleCode: WorkspaceRole,
    groupIds?: string[]) =>
    post<WorkspaceMemberRow>("/system/workspaces/members/set", {
      workspace_id: workspaceId, account, role_code: roleCode,
      // undefined = 不带该键（后端 None = 不改组归属）；[] = 显式清空本空间组归属。
      ...(groupIds !== undefined ? { group_ids: groupIds } : {}),
    }),
  removeMember: (workspaceId: string, userId: string) =>
    post<{ ok: boolean }>("/system/workspaces/members/remove",
      { workspace_id: workspaceId, user_id: userId }),
  /** 0130：批量添加/调整（一次事务，未知账号逐条报失败，配额整批核验）。 */
  batchSetMembers: (workspaceId: string, accounts: string[], roleCode: WorkspaceRole,
    groupIds?: string[]) =>
    post<WorkspaceMemberBatchResult>("/system/workspaces/members/batch-set", {
      workspace_id: workspaceId, accounts, role_code: roleCode,
      ...(groupIds !== undefined ? { group_ids: groupIds } : {}),
    }),
  /** 0130：批量移出（一次事务；不存在的记为 not_member）。 */
  batchRemoveMembers: (workspaceId: string, userIds: string[]) =>
    post<WorkspaceMemberBatchRemoveResult>("/system/workspaces/members/batch-remove",
      { workspace_id: workspaceId, user_ids: userIds }),
  /** 0138：把本空间成员批量加入空间内某项目（逐条结果；目标项目必须在空间内）。 */
  addMembersToProject: (workspaceId: string, targetProjectId: string, userIds: string[],
    roleCode = "MEMBER") =>
    post<WorkspaceProjectMemberAddResult>("/system/workspaces/members/add-to-project", {
      workspace_id: workspaceId, target_project_id: targetProjectId,
      user_ids: userIds, role_code: roleCode,
    }),
  /** 0130：本工作空间的 WORKSPACE 用户组候选（成员可多组归属）。 */
  workspaceGroups: (workspaceId: string) =>
    get<{ items: WorkspaceGroupItem[] }>(
      "/system/user-groups?group_type=WORKSPACE&scope_id=" + encodeURIComponent(workspaceId)),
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

// ── 配额（6.2 / D9 先软后硬；0130 对齐 MS Quota.java）────────────────────────
// 词表逐字对齐后端 quota_services.QUOTA_KEYS / QUOTA_LABELS / QUOTA_MODULES。
// 0130 起模块开关词表对齐 MS 六个模块（workstation/track/api/ui/performance/report，
// 旧 functional/defect 由后端按别名归入 track）；并发/时长/VUM/资源池为配置上限字段。
// VUM 总量上限 99999999 来自 MS QuotaManagementService 校验原文（后端 VUM_TOTAL_MAX 同值）。

export const QUOTA_KEYS = ["member", "project", "api", "performance", "resource_pool"] as const;
export type QuotaKey = (typeof QUOTA_KEYS)[number];
export const QUOTA_LABELS: Record<string, string> = {
  member: "成员数", project: "项目数", api: "接口数",
  performance: "性能用例数", resource_pool: "资源池数",
};
export const QUOTA_MODULES = [
  "workstation", "track", "api", "ui", "performance", "report",
] as const;
export type QuotaModule = (typeof QUOTA_MODULES)[number];
export const MODULE_LABELS: Record<string, string> = {
  workstation: "工作台", track: "测试跟踪", api: "接口测试",
  ui: "UI 测试", performance: "性能测试", report: "报表统计",
};
/** MS QuotaManagementService「总vum数量不能超过99999999」——后端 VUM_TOTAL_MAX 逐字同值。 */
export const VUM_TOTAL_MAX = 99999999;

export interface QuotaDefaults {
  limits: Record<string, number | null>;
  enabled_modules: Record<string, boolean>;
  max_threads?: number | null;
  duration?: number | null;
  vum_total?: number | null;
  resource_pool?: string[];
}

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
  // 0130 扩展字段（对齐 MS：并发/时长/VUM/资源池/是否使用默认）。
  max_threads?: number | null;
  duration?: number | null;
  vum_total?: number | null;
  vum_used?: number | null;
  use_default?: boolean;
  resource_pool?: string[];
  defaults_extra?: {
    max_threads?: number | null;
    duration?: number | null;
    vum_total?: number | null;
    resource_pool?: string[];
  };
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
  max_threads?: number | null;
  duration?: number | null;
  vum_total?: number | null;
  vum_used?: number | null;
  use_default?: boolean;
  resource_pool?: string[];
}

export const quotaApi = {
  get: (workspaceId: string) =>
    post<QuotaDetail>("/system/workspaces/quota/get", { workspace_id: workspaceId }),
  update: (workspaceId: string, body: {
    limits?: Record<string, number | null>;
    enabled_modules?: Record<string, boolean>;
    hard_enforce?: boolean;
    max_threads?: number | null;
    duration?: number | null;
    vum_total?: number | null;
    vum_used?: number | null;
    use_default?: boolean;
    resource_pool?: string[];
  }) => post<QuotaDetail>("/system/workspaces/quota/update", { workspace_id: workspaceId, ...body }),
  reset: (workspaceId: string) =>
    post<QuotaDetail>("/system/workspaces/quota/reset", { workspace_id: workspaceId }),
  remove: (workspaceId: string) =>
    post<{ ok: boolean }>("/system/workspaces/quota/delete", { workspace_id: workspaceId }),
  list: (q = "") => post<{ items: QuotaRow[] }>("/system/workspaces/quota/query", { q }),
  defaultsGet: () => post<QuotaDefaults>("/system/quota/defaults/get", {}),
  defaultsUpdate: (body: {
    limits?: Record<string, number | null>;
    enabled_modules?: Record<string, boolean>;
    max_threads?: number | null;
    duration?: number | null;
    vum_total?: number | null;
    resource_pool?: string[];
  }) => post<QuotaDefaults>("/system/quota/defaults/update", body),
};
