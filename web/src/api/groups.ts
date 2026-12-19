// 用户组统一管理口（0130，对齐 backend/app/modules/iam/group_services.py）。
// 三类用户组：SYSTEM（scope_id 空，平台级）/ WORKSPACE（scope_id=workspace_id）/
// PROJECT（scope_id=project_id）。读口为 GET（动态权限按组的 type/scope 现场授权），
// 写口为 POST。权限位是否合法由后端按组类型白名单校验（422），前端只回显目录。
import { get, post } from "./client";

const enc = encodeURIComponent;

/** 逐字对齐 backend iam/models.py GROUP_TYPES。 */
export const GROUP_TYPES = ["SYSTEM", "WORKSPACE", "PROJECT"] as const;
export type GroupType = (typeof GROUP_TYPES)[number];

/** 组类型展示词表：查不到原样出码（词表纪律：不编中文）。 */
export const GROUP_TYPE_LABELS: Record<string, string> = {
  SYSTEM: "系统",
  WORKSPACE: "工作空间",
  PROJECT: "项目",
};

export function groupTypeLabel(t: string | null | undefined): string {
  return GROUP_TYPE_LABELS[t ?? ""] ?? (t ?? "—");
}

/** GroupOut（group_schemas.py）。 */
export interface GroupRow {
  id: string;
  name: string;
  description: string | null;
  type: string;
  scope_id: string | null;
  is_global: boolean;
  perms: string[];
  member_count: number;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
}

/** GroupMemberOut（group_schemas.py）：含账号/姓名/邮箱/手机号/来源。 */
export interface GroupMemberRow {
  id: string;
  group_id: string;
  user_id: string;
  account: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  source_id: string | null;
  created_at: string | null;
}

export interface GroupPermItem {
  key: string;
  label: string;
}

export interface GroupListQuery {
  groupType?: string | null;
  scopeId?: string | null;
  q?: string;
}

export const groupsApi = {
  list: (p: GroupListQuery = {}) => {
    const qs = new URLSearchParams();
    if (p.groupType) qs.set("group_type", p.groupType);
    if (p.scopeId) qs.set("scope_id", p.scopeId);
    if (p.q?.trim()) qs.set("q", p.q.trim());
    const s = qs.toString();
    return get<{ items: GroupRow[] }>("/system/user-groups" + (s ? "?" + s : ""), { silent: true });
  },
  create: (body: {
    name: string;
    type: GroupType;
    scope_id?: string | null;
    description?: string | null;
    perms?: string[];
    is_global?: boolean;
  }) => post<GroupRow>("/system/user-groups", body),
  update: (body: {
    group_id: string;
    name?: string;
    description?: string | null;
    perms?: string[];
    is_global?: boolean;
  }) => post<GroupRow>("/system/user-groups/update", body),
  remove: (groupId: string) =>
    post<{ ok: boolean }>("/system/user-groups/delete", { group_id: groupId }),
  members: (groupId: string, q = "") =>
    get<{ items: GroupMemberRow[] }>(
      "/system/user-groups/members?group_id=" + enc(groupId)
      + (q.trim() ? "&q=" + enc(q.trim()) : ""), { silent: true }),
  addMember: (body: { group_id: string; account?: string; user_id?: string; source_id?: string | null }) =>
    post<GroupMemberRow>("/system/user-groups/members/set", body),
  removeMember: (groupId: string, userId: string) =>
    post<{ ok: boolean }>("/system/user-groups/members/remove",
      { group_id: groupId, user_id: userId }),
  permCatalog: (groupType: GroupType) =>
    get<{ group_type: string; perms: GroupPermItem[] }>(
      "/system/user-groups/permission-catalog?group_type=" + enc(groupType), { silent: true }),
};
