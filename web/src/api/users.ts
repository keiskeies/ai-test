// 平台用户附属治理（0130）：删除用户 / 用户组归属 / 批量加入用户组。
// 端点来源 backend/app/modules/iam/user_services.py（user_delete / user_groups_get /
// user_groups_set / user_groups_batch_add）。路径与入参逐字对齐后端 schema，不抄规则副本。
import { get, post } from "./client";

const enc = encodeURIComponent;

/** GroupRefOut（schemas.py）：用户所属用户组的只读引用。 */
export interface UserGroupRef {
  id: string;
  name: string;
  type: string;
  scope_id: string | null;
  is_global: boolean;
}

export interface UserGroupsOut {
  user_id: string;
  group_ids: string[];
  items: UserGroupRef[];
}

export interface UserGroupsBatchFailure {
  user_id: string;
  group_id: string;
  reason: string;
}

/** user_groups_batch_add 回执：非法/不存在逐条记失败，其余照加（不整批回滚）。 */
export interface UserGroupsBatchOut {
  added: number;
  skipped: number;
  failures: UserGroupsBatchFailure[];
}

export const usersApi = {
  /** 删除平台用户（system:user:delete）：后端拒删自己与最后一个可用管理员，并清理成员/组/密钥关系。 */
  remove: (userId: string) =>
    post<{ ok: boolean }>("/system/users/" + enc(userId) + "/delete", { user_id: userId }),
  /** 查看用户所属用户组（system:user:read；silent：失败由调用方就地呈现）。 */
  groups: (userId: string) =>
    get<UserGroupsOut>("/system/users/" + enc(userId) + "/groups", { silent: true }),
  /** 整体替换用户的多组归属（system:user:update；空间/项目组要求用户已是成员，否则后端 409）。 */
  setGroups: (userId: string, groupIds: string[]) =>
    post<UserGroupsOut>("/system/users/" + enc(userId) + "/groups",
      { user_id: userId, group_ids: groupIds }),
  /** 批量把用户加入用户组（system:user:update）：逐条记账返回 added/skipped/failures。 */
  batchAddGroups: (userIds: string[], groupIds: string[]) =>
    post<UserGroupsBatchOut>("/system/users/groups/batch-add",
      { user_ids: userIds, group_ids: groupIds }),
};
