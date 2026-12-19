// 个人中心 / API Key 前端镜像（D198）。
import { get, patch, post } from "./client";

export type Profile = {
  id: string;
  account: string;
  name: string;
  email: string | null;
  /** 0130：手机号（可空；旧响应缺席时按 null 降级）。 */
  phone?: string | null;
  is_system_admin: boolean;
  prefs: Record<string, unknown>;
  created_at: string | null;
};

export type RecentProject = { id: string; name: string; role_code: string; updated_at: string | null };
/** 0130：密钥状态四档（active/disabled/revoked/expired）；后端只存 sha256，key_display 恒为前缀。 */
export type ApiKeyStatus = "active" | "disabled" | "revoked" | "expired";
export type ApiKey = {
  id: string;
  name: string;
  prefix: string;
  created_at: string | null;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  /** 0130 起后端返回；旧响应缺席时调用方按 revoked_at 推导（同 deriveKeyStatus）。 */
  status?: ApiKeyStatus | string;
  active?: boolean;
  disabled_at?: string | null;
  key_display?: string;
};
export type ApiKeyCreated = ApiKey & { key: string };

export const API_KEY_STATUS_LABEL: Record<string, string> = {
  active: "有效", disabled: "已停用", revoked: "已吊销", expired: "已过期",
};

/** 状态推导：优先用后端 status（0130）；老响应没有时按 revoked_at / expires_at 回落（存量兼容）。 */
export function deriveKeyStatus(k: ApiKey, now: number = Date.now()): string {
  if (typeof k.status === "string" && k.status) return k.status;
  if (k.revoked_at) return "revoked";
  if (k.expires_at && Date.parse(k.expires_at) <= now) return "expired";
  return "active";
}

export const personalApi = {
  profile: () => get<Profile>("/personal/profile"),
  updateProfile: (body: {
    name?: string; email?: string | null; phone?: string | null; prefs?: Record<string, unknown>;
  }) => patch<Profile>("/personal/profile", body),
  recentProjects: () => get<{ items: RecentProject[] }>("/personal/recent-projects"),
  myAssets: () => get<{ counts: Record<string, number> }>("/personal/my-assets"),
  keys: () => get<{ items: ApiKey[] }>("/personal/api-keys"),
  createKey: (body: { name: string; expires_at?: string | null }) =>
    post<ApiKeyCreated>("/personal/api-keys", body),
  revokeKey: (id: string) =>
    post<{ ok: boolean }>("/personal/api-keys/" + encodeURIComponent(id) + "/revoke", { key_id: id }),
  /** 0130：启用/停用自己的 API Key（已吊销的不可再启停，后端 409）。 */
  setKeyStatus: (id: string, enabled: boolean) =>
    post<ApiKey>("/personal/api-keys/" + encodeURIComponent(id) + "/status",
      { key_id: id, enabled }),
};

export const ASSET_LABELS: Record<string, string> = {
  api_definitions: "接口",
  api_cases: "接口用例",
  scenarios: "场景",
  ui_cases: "UI 用例",
  adb_cases: "ADB 用例",
  functional_cases: "功能用例",
  defects: "缺陷",
};

export const ROLE_LABELS: Record<string, string> = {
  SYSTEM_ADMIN: "系统管理员",
  PROJECT_ADMIN: "项目管理员",
  MEMBER: "测试工程师",
  READONLY: "只读",
};
