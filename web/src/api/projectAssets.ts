// 环境组 + 公共脚本前端镜像（D200 / C1+C2）。
import { get, patch, post } from "./client";

export type EnvBrief = { id: string; name: string };
export type EnvGroup = {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  envs: EnvBrief[];
  created_at: string | null;
  updated_at: string | null;
};
export type ScriptRow = {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  language: "python" | "javascript" | "groovy" | "shell";
  content: string;
  enabled: boolean;
  version: number;
  /** D639 P1：标签（无标签 = []）。 */
  tags: string[];
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
};

/** 0132：脚本内置模板（MS EditFunction 的 ScriptNavMenu 模版插入）。 */
export type ScriptTemplate = {
  key: string;
  name: string;
  category: string;
  language: string;
  description: string;
  content: string;
};

/** D639 P1：公共脚本调试运行结果（受限沙箱 exec 的回包）。 */
export type ScriptDebugResult = {
  ok: boolean;
  vars: Record<string, unknown>;
  logs: string[];
  error: string | null;
  truncated: boolean;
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

export const projectAssetsApi = {
  // D249：filter 是环境组高级搜索条件 JSON 串（空 = 不传）。
  envGroups: (projectId: string, filter?: string) =>
    get<{ items: EnvGroup[] }>("/env-groups" + qs({ project_id: projectId, filter })),
  createEnvGroup: (body: { project_id: string; name: string; description?: string | null;
                           env_ids?: string[] }) =>
    post<EnvGroup>("/env-groups", body),
  updateEnvGroup: (id: string, body: { project_id: string; name?: string;
                                       description?: string | null; env_ids?: string[] }) =>
    patch<EnvGroup>("/env-groups/" + enc(id), body),
  deleteEnvGroup: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/env-groups/" + enc(id) + "/delete",
      { project_id: projectId, group_id: id }),

  // D250：filter 是高级搜索条件 JSON 串（空 = 不传），与 keyword 快轴并行。
  scripts: (projectId: string, opts: { keyword?: string; filter?: string } = {}) =>
    get<{ items: ScriptRow[] }>("/public-scripts" + qs({ project_id: projectId, ...opts })),
  createScript: (body: { project_id: string; name: string; description?: string | null;
                         language?: string; content: string; enabled?: boolean;
                         tags?: string[] }) =>
    post<ScriptRow>("/public-scripts", body),
  updateScript: (id: string, body: { project_id: string; name?: string;
                                     description?: string | null; language?: string;
                                     content?: string; enabled?: boolean;
                                     tags?: string[] }) =>
    patch<ScriptRow>("/public-scripts/" + enc(id), { ...body, script_id: id }),
  /** 0132：脚本内置模板列表。 */
  scriptTemplates: (projectId: string) =>
    get<{ items: ScriptTemplate[] }>("/public-script-templates" + qs({ project_id: projectId })),
  /** 0132：调试运行编辑器草稿（未保存内容；仅 Python 沙箱）。 */
  debugDraft: (body: { project_id: string; language: string; content: string;
                       ctx_vars?: Record<string, unknown> }) =>
    post<ScriptDebugResult>("/public-scripts/debug-draft", body),
  /** D639 P1：调试运行（喂输入变量 → 看变量增量/日志/错误；不落库）。 */
  debugScript: (id: string, body: { project_id: string; ctx_vars?: Record<string, unknown> }) =>
    post<ScriptDebugResult>("/public-scripts/" + enc(id) + "/debug",
      { ...body, script_id: id }),
  deleteScript: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/public-scripts/" + enc(id) + "/delete",
      { project_id: projectId, script_id: id }),
  // D673 复制：`name` 留空由后端定「源名 - 副本」。前端**不**自己拼这个后缀 ——
  // 两处各拼一份，改天一侧改了就是两个名字，而重名判定（409）只在后端一处。
  // 语言不在入参里：正文按语言被沙箱 exec，换语言得新建（详见 ScriptCopyIn 的注释）。
  copyScript: (id: string, body: { project_id: string; name?: string | null }) =>
    post<ScriptRow>("/public-scripts/" + enc(id) + "/copy",
      { ...body, script_id: id }),
};
