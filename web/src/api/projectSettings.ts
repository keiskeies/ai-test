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
  /** D325：主体轴 + 条件轴。这里刻意留 `string` 而不是收成一族字面量：库里存的是服务端
   *  给的值，词表外的新值要**照实渲染**而不是类型上假装画不出来（兜底见 fakeErrorLabel）。
   *  键集与后端 pattern 同源的契约由 web/src/shared/fakeErrorVocab.test.ts 从源码钉。 */
  subject: string;
  match_type: string;
  description: string | null;
  enabled: boolean;
  created_by: string | null;
  created_at: string | null;
  updated_at: string | null;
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

  fakeErrors: (projectId: string, keyword?: string, enabledOnly?: boolean) =>
    get<{ items: FakeErrorRule[] }>("/fake-errors" + qs({
      project_id: projectId, keyword, enabled_only: enabledOnly || undefined })),
  createFakeError: (body: { project_id: string; name: string; pattern: string;
                            subject?: string; match_type: string;
                            description?: string | null; enabled?: boolean }) =>
    post<FakeErrorRule>("/fake-errors", body),
  updateFakeError: (projectId: string, id: string, body: {
    name?: string; pattern?: string; subject?: string; match_type?: string;
    description?: string | null; enabled?: boolean;
  }) => patch<FakeErrorRule>("/fake-errors/" + enc(id), { project_id: projectId, rule_id: id, ...body }),
  deleteFakeError: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/fake-errors/" + enc(id) + "/delete",
      { project_id: projectId, rule_id: id }),
};
