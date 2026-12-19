// 分享链接前端镜像（D202）。
import { ApiErr, get, post } from "./client";
import { siteOrigin } from "./systemParams";

export type ShareLink = {
  id: string;
  token: string;
  share_path: string;
  target_type: "report" | "plan_report" | "api_doc" | "perf_report" | "ui_report";
  target_id: string;
  title: string;
  has_password: boolean;
  expires_at: string | null;
  revoked_at: string | null;
  view_count: number;
  last_viewed_at: string | null;
  created_at: string | null;
  // D620：创建人（用户 id），可空——历史行可能没有。分享管理页「我发出的」视角靠它过滤。
  created_by?: string | null;
};

export type SharePayload = {
  type: "report" | "plan_report" | "api_doc" | "perf_report" | "ui_report";
  title: string;
  report?: Record<string, unknown>;
  definition?: Record<string, unknown>;
};

export const shareApi = {
  create: (body: { project_id: string; target_type: string; target_id: string;
                   title?: string; password?: string; expires_at?: string | null }) =>
    post<ShareLink>("/share-links", body),
  list: (projectId: string, targetType: string, targetId: string) =>
    get<{ items: ShareLink[] }>("/share-links?project_id=" + encodeURIComponent(projectId)
      + "&target_type=" + encodeURIComponent(targetType) + "&target_id=" + encodeURIComponent(targetId)),
  // D620：全项目分享链接列表（分享管理页用）。后端 share_link_list 的 target_type/target_id
  // 都可空（schemas.py:28-29），不填就回全项目——ShareButton 的逐对象 list 是它的特例。
  listAll: (projectId: string) =>
    get<{ items: ShareLink[] }>("/share-links?project_id=" + encodeURIComponent(projectId)),
  revoke: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/share-links/" + encodeURIComponent(id) + "/revoke",
      { project_id: projectId, share_id: id }),
  // 公开读走裸 fetch：client.ts 的 401 会触发登出跳转，而「分享要密码」正是 401。
  publicGet: async (token: string, password?: string): Promise<SharePayload> => {
    const res = await fetch("/api/v1/share/" + encodeURIComponent(token)
      + (password ? "?password=" + encodeURIComponent(password) : ""));
    const body = await res.json().catch(() => null) as
      (SharePayload & { code?: string; message?: string; details?: unknown }) | null;
    if (!res.ok) {
      throw new ApiErr(body?.code ?? "http_" + res.status, body?.message ?? "分享读取失败",
        res.status, body?.details);
    }
    return body as SharePayload;
  },
};

/** 分享 URL：前端是 hash 路由，orchestrator 返回的是后端路径，页面地址得带 `#`。
 *  origin 走 siteOrigin()：管理员配了「当前站点 URL」就按它拼（反代/容器部署时浏览器 origin
 *  不一定是外部入口），没配则仍是 window.location.origin。 */
export function shareUrl(token: string): string {
  return siteOrigin() + "/#/share/" + encodeURIComponent(token);
}
