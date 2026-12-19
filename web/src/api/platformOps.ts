// 平台运维前端镜像（D203）：服务集成 / 资源池 / 插件登记。
import { get, patch, post } from "./client";

export type Integration = {
  id: string; project_id: string; kind: string; name: string; base_url: string;
  has_token: boolean; token_hint: string | null; description: string | null;
  enabled: boolean; created_by: string | null; created_at: string | null; updated_at: string | null;
};
/** 0138：连通性测试回执（不落库；authenticated=false = 本次匿名探测）。 */
export type IntegrationTestResult = {
  ok: boolean; message: string; http_status: number | null; authenticated: boolean;
};
export type Pool = {
  // 0138：系统级资源池 project_id 为 null。
  id: string; project_id: string | null; name: string; kind: string; description: string | null;
  capacity: number; enabled: boolean; created_by: string | null;
  created_at: string | null; updated_at: string | null;
};
export type Plugin = {
  // 0138：系统级插件 project_id 为 null。
  id: string; project_id: string | null; name: string; kind: string; version: string;
  description: string | null; config: string; enabled: boolean; loadable: boolean;
  created_by: string | null; created_at: string | null; updated_at: string | null;
};

function qs(q: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === "") continue;
    sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? "?" + s : "";
}

const enc = encodeURIComponent;

/** D311：许可状态（社区版恒「已授权、不强制、不限制功能」，字段保留给商业发行版）。 */
export type LicenseInfo = {
  edition: string; licensed: boolean; enforced: boolean; expires_at: string | null;
  features: Record<string, boolean>; note: string;
};

export const platformOpsApi = {
  /** GET /system/license（挂 system:info:read；非系统管理员 403，调用方先看权限） */
  license: () => get<LicenseInfo>("/system/license"),
  // 服务集成
  integrationMeta: (projectId: string) =>
    get<{ kinds: string[] }>("/service-integrations/meta" + qs({ project_id: projectId })),
  integrations: (projectId: string, keyword?: string, enabledOnly?: boolean) =>
    get<{ items: Integration[] }>("/service-integrations" + qs({
      project_id: projectId, keyword, enabled_only: enabledOnly || undefined })),
  createIntegration: (body: {
    project_id: string; kind: string; name: string; base_url: string;
    token?: string | null; description?: string | null; enabled?: boolean;
  }) => post<Integration>("/service-integrations", body),
  updateIntegration: (projectId: string, id: string, body: {
    name?: string; base_url?: string; token?: string; description?: string | null; enabled?: boolean;
  }) => patch<Integration>("/service-integrations/" + enc(id), { project_id: projectId, ...body }),
  deleteIntegration: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/service-integrations/" + enc(id) + "/delete",
      { project_id: projectId, integration_id: id }),
  setIntegrationStatus: (projectId: string, id: string, enabled: boolean) =>
    post<Integration>("/service-integrations/" + enc(id) + "/status",
      { project_id: projectId, integration_id: id, enabled }),
  /** 0138：连通性测试（后端 SSRF 闸 + 有限出站；无令牌如实标注匿名探测）。 */
  testIntegration: (projectId: string, id: string) =>
    post<IntegrationTestResult>("/service-integrations/" + enc(id) + "/test",
      { project_id: projectId, integration_id: id }),

  // 资源池
  pools: (projectId: string, keyword?: string, enabledOnly?: boolean) =>
    get<{ items: Pool[] }>("/resource-pools" + qs({
      project_id: projectId, keyword, enabled_only: enabledOnly || undefined })),
  createPool: (body: {
    project_id: string; name: string; kind?: string; description?: string | null;
    capacity?: number; enabled?: boolean;
  }) => post<Pool>("/resource-pools", body),
  updatePool: (projectId: string, id: string, body: {
    name?: string; kind?: string; description?: string | null; capacity?: number; enabled?: boolean;
  }) => patch<Pool>("/resource-pools/" + enc(id), { project_id: projectId, ...body }),
  deletePool: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/resource-pools/" + enc(id) + "/delete",
      { project_id: projectId, pool_id: id }),

  // 系统级资源池（0138；仅系统管理员，payload 不带 project_id）
  systemPools: (keyword?: string, enabledOnly?: boolean) =>
    get<{ items: Pool[] }>("/system/resource-pools" + qs({
      keyword, enabled_only: enabledOnly || undefined })),
  createSystemPool: (body: {
    name: string; kind?: string; description?: string | null;
    capacity?: number; enabled?: boolean;
  }) => post<Pool>("/system/resource-pools", body),
  updateSystemPool: (id: string, body: {
    name?: string; kind?: string; description?: string | null; capacity?: number; enabled?: boolean;
  }) => patch<Pool>("/system/resource-pools/" + enc(id), { pool_id: id, ...body }),
  setSystemPoolStatus: (id: string, enabled: boolean) =>
    post<Pool>("/system/resource-pools/" + enc(id) + "/status", { pool_id: id, enabled }),
  deleteSystemPool: (id: string) =>
    post<{ ok: boolean }>("/system/resource-pools/" + enc(id) + "/delete", { pool_id: id }),

  // 插件
  pluginMeta: (projectId: string) =>
    get<{ kinds: string[]; note: string }>("/plugins/meta" + qs({ project_id: projectId })),
  plugins: (projectId: string, keyword?: string, enabledOnly?: boolean) =>
    get<{ items: Plugin[] }>("/plugins" + qs({
      project_id: projectId, keyword, enabled_only: enabledOnly || undefined })),
  createPlugin: (body: {
    project_id: string; name: string; kind?: string; version?: string;
    description?: string | null; config?: string; enabled?: boolean;
  }) => post<Plugin>("/plugins", body),
  updatePlugin: (projectId: string, id: string, body: {
    name?: string; kind?: string; version?: string; description?: string | null;
    config?: string; enabled?: boolean;
  }) => patch<Plugin>("/plugins/" + enc(id), { project_id: projectId, ...body }),
  deletePlugin: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/plugins/" + enc(id) + "/delete",
      { project_id: projectId, plugin_id: id }),
  setPluginStatus: (projectId: string, id: string, enabled: boolean) =>
    post<Plugin>("/plugins/" + enc(id) + "/status",
      { project_id: projectId, plugin_id: id, enabled }),

  // 系统级插件（0138；仅系统管理员，payload 不带 project_id）
  systemPluginMeta: () =>
    get<{ kinds: string[]; note: string }>("/system/plugins/meta"),
  systemPlugins: (keyword?: string, enabledOnly?: boolean) =>
    get<{ items: Plugin[] }>("/system/plugins" + qs({
      keyword, enabled_only: enabledOnly || undefined })),
  createSystemPlugin: (body: {
    name: string; kind?: string; version?: string;
    description?: string | null; config?: string; enabled?: boolean;
  }) => post<Plugin>("/system/plugins", body),
  updateSystemPlugin: (id: string, body: {
    name?: string; kind?: string; version?: string; description?: string | null;
    config?: string; enabled?: boolean;
  }) => patch<Plugin>("/system/plugins/" + enc(id), { plugin_id: id, ...body }),
  setSystemPluginStatus: (id: string, enabled: boolean) =>
    post<Plugin>("/system/plugins/" + enc(id) + "/status", { plugin_id: id, enabled }),
  deleteSystemPlugin: (id: string) =>
    post<{ ok: boolean }>("/system/plugins/" + enc(id) + "/delete", { plugin_id: id }),
};
