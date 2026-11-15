// 后端出参的前端镜像（api_test / env / execution 三模块的读模型）。
import type { RequestObject } from "./req";

export interface ApiDef {
  id: string;
  project_id: string;
  module_id: string | null;
  name: string;
  method: string;
  path: string;
  request: RequestObject | null;
  status: string;           // draft | complete | recycled
  version: number;
  owner_id: string | null;
  project_public: boolean;
}

export interface CaseRow {
  id: string;
  project_id: string;
  definition_id: string;
  name: string;
  priority: string;
  request: Record<string, unknown> | null;   // 覆盖层
  assertions: Record<string, unknown>[];
  dataset_id: string | null;
  sort: number;
  status: string;
  effective_request: RequestObject | null;
}

export interface DatasetRow {
  id: string;
  project_id: string;
  name: string;
  columns: string[];
  rows: string[][];
  row_count: number;
  used_by?: number;      // 被几条未回收用例引用（删除前就得看见）
}


export interface EnvRow {
  id: string;
  project_id: string;
  name: string;
  position: number;
  config: Record<string, unknown> | null;
}

export interface RunRow {
  id: string;
  subject_type: string;
  subject_id: string;
  subject_name: string | null;
  env_name: string | null;
  trigger: string;
  status: string;
  status_code: number | null;
  elapsed_ms: number | null;
  error: string | null;
  created_at: string | null;
  created_by_name: string | null;
}

export interface Page<T> { items: T[]; next_cursor: string | null }

// —— iam / audit 读模型（设置页）——
export interface MemberRow {
  id: string;
  project_id: string;
  user_id: string;
  role_code: string;
  account: string | null;
  name: string | null;
}

export interface RoleRow { code: string; name: string; perms?: string[] }

export interface CandidateRow { id: string; account: string; name: string; is_member: boolean }

export interface UserRow {
  id: string;
  account: string;
  name: string;
  email: string | null;
  is_system_admin: boolean;
  status: string;
}

export interface AuditRow {
  id: string;
  ts: string | null;
  user_id: string | null;
  user_name: string | null;
  entry: string;
  action: string;
  target: string;
  ok: boolean;
  diff: Record<string, unknown> | null;
}

