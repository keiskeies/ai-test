// 项目用户组前端镜像（0130，对齐 group_services.py 的 project_group_* / project_member_groups_*）。
// 全部走项目作用域：project_id 顶层字段 + ensure_project_access + project:user_group:read|manage。
import { get, post } from "./client";

export interface ProjectGroup {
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

export interface ProjectGroupMember {
  id: string;
  group_id: string;
  user_id: string;
  account: string | null;
  name: string | null;
  email?: string | null;
  phone?: string | null;
  source_id?: string | null;
  created_at?: string | null;
}

export interface ProjectMemberGroups {
  project_id: string;
  user_id: string;
  group_ids: string[];
  groups: Array<{ id: string; name: string; type: string; scope_id: string | null; is_global: boolean }>;
}

const enc = encodeURIComponent;

export const projectGroupsApi = {
  list: (projectId: string, q = "") =>
    get<{ items: ProjectGroup[] }>("/project-user-groups?project_id=" + enc(projectId)
      + (q ? "&q=" + enc(q) : ""), { silent: true }),
  create: (projectId: string, body: { name: string; description?: string | null; perms?: string[] }) =>
    post<ProjectGroup>("/project-user-groups", { project_id: projectId, ...body }),
  update: (projectId: string, groupId: string, body: {
    name?: string; description?: string | null; perms?: string[];
  }) => post<ProjectGroup>("/project-user-groups/update",
    { project_id: projectId, group_id: groupId, ...body }),
  remove: (projectId: string, groupId: string) =>
    post<{ ok: boolean }>("/project-user-groups/delete", { project_id: projectId, group_id: groupId }),
  members: (projectId: string, groupId: string, q = "") =>
    get<{ items: ProjectGroupMember[] }>("/project-user-groups/members?project_id=" + enc(projectId)
      + "&group_id=" + enc(groupId) + (q ? "&q=" + enc(q) : ""), { silent: true }),
  addMember: (projectId: string, groupId: string, userId: string) =>
    post<ProjectGroupMember>("/project-user-groups/members/set",
      { project_id: projectId, group_id: groupId, user_id: userId }),
  removeMember: (projectId: string, groupId: string, userId: string) =>
    post<{ ok: boolean }>("/project-user-groups/members/remove",
      { project_id: projectId, group_id: groupId, user_id: userId }),
  memberGroups: (projectId: string, userId: string) =>
    get<ProjectMemberGroups>("/project-user-groups/member-groups?project_id=" + enc(projectId)
      + "&user_id=" + enc(userId), { silent: true }),
  setMemberGroups: (projectId: string, userId: string, groupIds: string[]) =>
    post<ProjectMemberGroups>("/project-user-groups/member-groups",
      { project_id: projectId, user_id: userId, group_ids: groupIds }),
};
