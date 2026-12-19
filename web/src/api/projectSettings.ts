// 项目设置前端镜像（D199）：应用开关 + 误报库。
import { get, patch, post } from "./client";

export type ApplicationItem = {
  key: string;
  group: string;
  label: string;
  description: string;
  default: boolean;
  enabled: boolean;
};

export type FakeErrorRule = {
  id: string;
  project_id: string;
  name: string;
  pattern: string;
  /** 0132：误报库错误码（可空，存量行没有）与状态（EDIT/SENDED，SENDED 禁编辑/删除）。 */
  error_code?: string | null;
  status?: string;
  /** D325：主体轴 + 条件轴。这里刻意留 `string` 而不是收成一族字面量：库里存的是服务端
   *  给的值，词表外的新值要**照实渲染**而不是类型上假装画不出来（兜底见 fakeErrorLabel）。
   *  键集与后端 pattern 同源的契约由 web/src/shared/fakeErrorVocab.test.ts 从源码钉。 */
  subject: string;
  match_type: string;
  description: string | null;
  enabled: boolean;
  created_by: string | null;
  created_by_name?: string | null;
  created_at: string | null;
  updated_at: string | null;
};

export type AppConfigOption = { value: string; label: string };

/** 0132：项目应用配置（MS AppManage 非开关项）。kind 决定控件：bool/int/text/enum/members。 */
export type AppConfigItem = {
  key: string;
  ms_key: string;
  group: string;
  label: string;
  kind: "bool" | "int" | "text" | "enum" | "members";
  description: string;
  default: unknown;
  value: unknown;
  options: AppConfigOption[];
  min: number | null;
  max: number | null;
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

export const projectSettingsApi = {
  // silent：壳（侧栏）也要读一次开关。设置页里读失败该报错，壳里读失败只是回到「全开」，
  // 不该在每次进项目时甩一枚红 toast（口径见 shared/projectApps.ts 文件头）。
  applications: (projectId: string, opts?: { silent?: boolean }) =>
    get<{ items: ApplicationItem[] }>("/project-applications" + qs({ project_id: projectId }), opts),
  updateApplication: (projectId: string, key: string, enabled: boolean) =>
    patch<ApplicationItem>("/project-applications/" + enc(key),
      { project_id: projectId, key, enabled }),

  // 0132：项目应用级配置（清理表达式/分享有效期/评审人/快捷菜单/TCP 端口/资源池/工作台规则）。
  appConfigs: (projectId: string) =>
    get<{ items: AppConfigItem[] }>("/project-app-configs" + qs({ project_id: projectId })),
  updateAppConfig: (projectId: string, key: string, value: unknown) =>
    patch<AppConfigItem>("/project-app-configs/" + enc(key),
      { project_id: projectId, key, value }),

  fakeErrors: (projectId: string, keyword?: string, enabledOnly?: boolean,
               page?: { current?: number; size?: number }) =>
    get<{ items: FakeErrorRule[]; total?: number | null }>("/fake-errors" + qs({
      project_id: projectId, keyword, enabled_only: enabledOnly || undefined,
      current: page?.current, size: page?.size })),
  createFakeError: (body: { project_id: string; name: string; pattern: string;
                            error_code?: string | null;
                            subject?: string; match_type: string;
                            description?: string | null; enabled?: boolean;
                            status?: string }) =>
    post<FakeErrorRule>("/fake-errors", body),
  updateFakeError: (projectId: string, id: string, body: {
    name?: string; pattern?: string; error_code?: string | null; subject?: string;
    match_type?: string; description?: string | null; enabled?: boolean; status?: string;
  }) => patch<FakeErrorRule>("/fake-errors/" + enc(id), { project_id: projectId, rule_id: id, ...body }),
  deleteFakeError: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/fake-errors/" + enc(id) + "/delete",
      { project_id: projectId, rule_id: id }),
  batchDeleteFakeErrors: (projectId: string, ruleIds: string[]) =>
    post<{ ok: boolean; affected: number }>("/fake-errors/batch-delete",
      { project_id: projectId, rule_ids: ruleIds }),
};
