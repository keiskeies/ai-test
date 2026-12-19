// 操作日志（三级作用域）前端镜像（0130，对齐 audit/services.py）。
// AuditOut 老字段语义不变，只增作用域/对象/详情字段；三级端点：
//   GET /audit/system（仅系统管理员）、GET /audit/workspace（空间成员/管理员）、
//   GET /audit/project（项目成员），旧 GET /audit 语义保持不变（系统管理员 + 可选 project_id）。
import { get } from "./client";

export interface AuditLogRow {
  id: string;
  ts: string | null;
  user_id: string | null;
  user_name: string | null;
  entry: string;
  action: string;
  target: string | null;
  ok: boolean;
  diff: Record<string, unknown> | null;
  ip?: string | null;
  workspace_id?: string | null;
  workspace_name?: string | null;
  project_id?: string | null;
  project_name?: string | null;
  object_type?: string | null;
  object_id?: string | null;
  object_name?: string | null;
  module?: string | null;
  title?: string | null;
  changes?: Record<string, unknown> | unknown[] | null;
  request?: Record<string, unknown> | null;
  object_link?: string | null;
}

export interface AuditMetaOption { value: string; label: string }

export interface AuditMeta {
  entries: AuditMetaOption[];
  object_types: AuditMetaOption[];
  modules: AuditMetaOption[];
}

export const auditApi = {
  meta: () => get<AuditMeta>("/audit/meta", { silent: true }),
};
