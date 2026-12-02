// 对象变更时间线前端镜像（D344；后端 app/modules/objectchange/services.py 为准）。
// 手写镜像（同 defect.ts 文件头的禁令）：生成器会自起后端抢 :8321。
// 行类型逐字对齐后端 schemas.ObjectChangeOut；后端改字段时这里没有编译期护栏，照 schemas 现核。
import { post } from "./client";

export type ObjectChangeRow = {
  id: string;
  seq: number;
  action: string;
  entry: string;
  actor_id: string | null;
  ts: string | null;
  // [{field, from, to}]：字段级前后值（config 等 JSON 记整份）。
  changes: Array<{ field: string; from?: unknown; to?: unknown }> | null;
};

export type ObjectChangePage = { items: ObjectChangeRow[]; total: number | null };

export const objectChangeApi = {
  // POST dynamic_perm：权限位随 object_type（defect/env）在服务端定。
  list: (projectId: string, objectType: string, objectId: string, current = 1, size = 20) =>
    post<ObjectChangePage>("/object-changes", {
      project_id: projectId, object_type: objectType, object_id: objectId, current, size,
    }),
};
