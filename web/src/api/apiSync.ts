// G15 · OpenAPI 在线同步源客户端（D345）。后端唯一真相：
// backend/app/modules/api_test/sync_services.py 的五条 HTTP 端点 + 一条引擎：
//   GET  /api-sync-sources            api_sync_source_list   （dispatch 验 api:def:create，
//                                                             体内再验 api:def:read ⇒ 两位都要）
//   POST /api-sync-sources            api_sync_source_create （落库前过 SSRF 闸：内网 422）
//   PATCH /api-sync-sources/{id}      api_sync_source_update （改 url 同样过闸）
//   POST /api-sync-sources/{id}/delete api_sync_source_delete（只删配置行，不碰已同步接口）
//   POST /api-sync-sources/{id}/run   api_sync_source_run    （手动「立即同步」，与定时腿同引擎）
// 权限口径：六条 @service 的装饰器 perm 全是 api:def:create（core/service.py 的 HTTP 派发
// 只 ctx.require(spec.perm)），GET 的 list 额外在体内 require("api:def:read")——所以前端
// 画「能不能看列表」的门必须两位同查，只查 :read 会放行一个 dispatch 层就 403 的角色。
//
// 类型全部手写镜像 schemas.py:1103-1168（SyncSourceIn/Out/UpdateIn/SyncRunIn/Out/ListOut）。
// 为什么不引 schema.d.ts：生成物是过期快照（26 个重复 Pydantic 模型 → 59 个 tsc 错，gen:api
// 禁止重跑），且里面根本没有 SyncSource* 模型（grep 为空）——引生成物等于引一份「看着有类型
// 实则没有」的假账。与 plan.ts 的 PlanReportSummaryOut 同法：字段逐条对 schemas.py，
// 后端改字段时这里以注释指路（文件头给行号段），由改动方同步。
import { get, patch, post } from "./client";

const enc = encodeURIComponent;

/**
 * source.last_result 的两种落库形状（sync_services.py:187-197 写死）：
 * 成功回执 {ok:true, created, updated, failed, errors, fired_at}，
 * 失败回执 {ok:false, reason, fired_at}。DB 列是 JSON（dict[str, Any]），历史脏数据
 * 可能两个都不是——所以这里刻意写成全可选的松散形状，消费端必须 typeof 守卫后再画
 * （同 schedules.tsx LastRunCell 的纪律），绝不假装它一定符合某个分支。
 */
export interface SyncReceipt {
  ok?: boolean;
  created?: number;
  updated?: number;
  failed?: number;
  errors?: string[];
  reason?: string | null;
  fired_at?: string | null;
}

/** = UrlAuth（0127 P0-5）：URL 拉取认证配置。出参不回显凭据，只回形状（见 SyncSourceRow.auth）。 */
export interface UrlAuthBody {
  headers?: Record<string, string> | null;
  query?: Record<string, string> | null;
  auth_type?: "none" | "basic" | "bearer";
  username?: string | null;
  password?: string | null;
  token?: string | null;
}

/** 认证配置回显形状（SyncSourceOut.auth；无认证为 null）。 */
export interface SyncSourceAuthEcho {
  has_auth?: boolean;
  auth_type?: string;
  header_names?: string[];
  query_names?: string[];
}

/** 导入模式（SyncSourceIn.import_mode 字面量）。 */
export type SyncImportMode = "incrementalMerge" | "fullCoverage";

/** = SyncSourceOut。注意：**没有 name 列**（models.py:56-76），url 就是这条源唯一的身份标签。 */
export interface SyncSourceRow {
  id: string;
  project_id: string;
  url: string;
  /** "openapi3" | "swagger2"（SyncSourceIn validator 只认这两个；脏数据可能不是，画面上原样直出）。 */
  source: string;
  module_id: string | null;
  last_result: SyncReceipt | null;
  /** 后端 _iso() 产出 ISO 串；无值时是空串（_iso(None)=""），不是 null。 */
  created_at: string;
  updated_at: string;
  /** 0127：认证形状回显 / 导入模式 / 覆盖模块 / 覆盖更新版本（旧后端缺键按默认兜底）。 */
  auth?: SyncSourceAuthEcho | null;
  import_mode?: string;
  cover_module?: boolean;
  update_version_id?: string | null;
}

/** = SyncSourceListOut：只有 items。这不是 Page——无 total、无 next_cursor，
 *  后端一次全量返回（同步源是项目级少量配置，不分页）。 */
export interface SyncSourceListShell {
  items: SyncSourceRow[];
}

/** = SyncSourceIn（url min1/max500；source 缺省 openapi3；module_id 可空）。
 *  0127 新增 auth/import_mode/cover_module/update_version_id 均可缺省（省略 = 后端默认，
 *  不把默认值塞进请求体——与既有四键请求体逐字兼容）。 */
export interface SyncSourceCreateBody {
  project_id: string;
  url: string;
  source: string;
  module_id: string | null;
  auth?: UrlAuthBody | null;
  import_mode?: SyncImportMode;
  cover_module?: boolean;
  update_version_id?: string | null;
}

/**
 * = SyncSourceUpdateIn。语义逐字段对齐 sync_services.py:119-134：
 * url/source 传 undefined = 不改（后端 is-not-None 才落值）；
 * module_id **永远被赋值**——传 null 就是显式清空归属，不是「没填」。
 */
export interface SyncSourceUpdateBody {
  project_id: string;
  source_id: string;
  url?: string;
  source?: string;
  module_id: string | null;
  /** auth_set=true 才覆盖认证（auth=null 即清除认证）；不带 = 不动已有认证。 */
  auth?: UrlAuthBody | null;
  auth_set?: boolean;
  import_mode?: SyncImportMode;
  cover_module?: boolean;
  /** update_version_set=true 才覆盖覆盖更新版本（null = 清空）。 */
  update_version_id?: string | null;
  update_version_set?: boolean;
}

/** = SyncRunIn / SyncSourceDeleteIn（同形：两键定位一条源）。 */
export interface SyncSourceRefBody {
  project_id: string;
  source_id: string;
}

/**
 * = SyncRunOut。诚实口径：HTTP 200 + ok=true 只说明「拉取+解析走完了」；
 * failed>0 时导入整批已回滚（api_import_commit 任一失败整批回滚），errors 是人话原文。
 * 拉不到 URL / 解析炸了 = ApiError（HTTP 非 200，reason 在信封 message 里），
 * 同时后端已把 {ok:false, reason} 写进 last_result——所以失败也要 reload 列表。
 */
export interface SyncRunResult {
  ok: boolean;
  created: number;
  updated: number;
  failed: number;
  errors: string[];
  reason: string | null;
}

/** = OkOut。 */
export interface SyncOkOut {
  ok: boolean;
}

export const syncApi = {
  /** GET /api-sync-sources?project_id=：silent 透传——schedules.tsx 的下拉候选腿失败时
   *  只降级标签，不该弹全站 toast（那是它原有 { silent: true } 的行为，一个字不许变）。 */
  list(projectId: string, opts?: { silent?: boolean }): Promise<SyncSourceListShell> {
    return get<SyncSourceListShell>(
      "/api-sync-sources?" + new URLSearchParams({ project_id: projectId }).toString(), opts);
  },
  create(body: SyncSourceCreateBody): Promise<SyncSourceRow> {
    return post<SyncSourceRow>("/api-sync-sources", body);
  },
  /** source_id 走路径也走 body（后端 SyncSourceUpdateIn 要求体内有 source_id，路径参数注入时以路径为准）。 */
  update(sourceId: string, body: SyncSourceUpdateBody): Promise<SyncSourceRow> {
    return patch<SyncSourceRow>("/api-sync-sources/" + enc(sourceId), body);
  },
  remove(sourceId: string, body: SyncSourceRefBody): Promise<SyncOkOut> {
    return post<SyncOkOut>("/api-sync-sources/" + enc(sourceId) + "/delete", body);
  },
  /** run 走 silent：成败都由调用方的结果弹窗原话回显，再叠一条全站 toast 是同一句话喊两遍。 */
  run(sourceId: string, body: SyncSourceRefBody): Promise<SyncRunResult> {
    return post<SyncRunResult>("/api-sync-sources/" + enc(sourceId) + "/run", body, { silent: true });
  },
};
