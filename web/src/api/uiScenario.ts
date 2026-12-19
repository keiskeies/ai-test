// P0-6「UI 场景」（0110 / §4.7）客户端：ui-scenarios 的 CRUD + 回收站 + 执行。
// 后端住 backend/app/modules/ui_test/scenario_services.py（本刀新增）与
// suite_services.py（执行入口 ui_scenario_run，G08 批就在那儿，两处不重复登记）。
//
// 手写镜像约定（与本仓 api/uiSuite.ts、ui.ts、adb.ts 同一口径）：生成物 schema.d.ts 是
// gen:api 产物、本刀禁跑（gen 会自起后端抢 8321 的业主 demo），UiScenario* 类型生成物里
// **根本还没有**（零命中），所以整组手写；字段名与后端 schemas.py 逐字一致，
// 下次整份重画 OpenAPI 时合流不漂移。
import { get, patch, post } from "./client";
import type { UiDebugResult } from "../ui/debugRows";

// ── 场景（UiScenarioOut / UiScenarioListOut，schemas.py:254-365）──────────────
export interface UiScenarioRow {
  id: string;
  project_id: string;
  module_id: string | null;
  name: string;
  priority: string; // P0-P3（后端 _PRIORITY_PATTERN）
  enabled: boolean;
  /** §7.2 扁平命令数组（与 ui_case.steps 同款）。列表侧 issues 缺省 live 算，
   *  但列表为了省逐行校验传 []（后端 _scenario_out 同法）——要看问题用 get。 */
  steps: Array<Record<string, unknown>>;
  /** null = 从未配过；{} = 配过且清空。两态必须一路保持可分辨（后端注释原话）。 */
  variables: Record<string, string> | null;
  /** 一期只落列不消费（执行核今天读 run 级 env_id）。落列的列要如实回出来。 */
  environment_json: Record<string, unknown> | null;
  env_id: string | null;
  owner_id: string | null;
  project_public: boolean;
  status: string; // normal | recycled
  step_count: number;
  /** 场景内容版本号：每次保存 +1。**不是**乐观锁令牌（R104 只管 ui_case）。 */
  version: number;
  last_run_at: string | null;
  last_run_status: string | null;
  updated_by: string | null;
  /** `updated_by` 的人名形态，仅回收站「删除人」列消费（与 UiSuiteRow/UiCaseRow 同口径）。
   *  查不到 = null，前端画「—」；**永远不许**退化成渲染 `updated_by`（那是 UUID）。
   *  语义随视图变：回收站里是删除人，正常行是最后编辑人——所以列只在回收站出现。 */
  updated_by_name: string | null;
  created_at: string | null;
  updated_at: string | null;
  /** 打开老场景就看见问题，不必等保存 422（列表侧为省逐行校验恒 []，get 才有真值）。 */
  issues: Array<Record<string, unknown>>;
  /** 0134：标签（NULL = 没打过，与 [] 两态可分辨）。 */
  tags?: string[] | null;
}

export interface UiScenarioListOut {
  items: UiScenarioRow[];
  /** 仅 include_recycled=true 时非空：回收站是**附加数组**，不是视图切换（后端注释）。 */
  recycled: UiScenarioRow[];
  /** 0134：current 分页模式下回的正常场景总数；旧全量模式 = null（不拿 items.length 冒充）。 */
  total?: number | null;
}

export interface UiScenarioCreateBody {
  project_id: string;
  name: string;
  module_id?: string | null;
  priority?: string;
  enabled?: boolean;
  /** steps 缺省 = None 会被协议门判 empty_steps（422）——不给默认 []，
   *  那会把「前端忘了传」和「用户真存了空序列」混成同一句话（后端注释原话）。 */
  steps?: Array<Record<string, unknown>> | null;
  variables?: Record<string, string> | null;
  environment_json?: Record<string, unknown> | null;
  env_id?: string | null;
  owner_id?: string | null;
  project_public?: boolean;
  tags?: string[] | null;
}

/** PATCH 语义：None/缺省 = 不改；可清空字段各配一个声明位（steps_set 等）。 */
export interface UiScenarioUpdateBody {
  project_id: string;
  name?: string | null;
  module_id?: string | null;
  module_set?: boolean;
  priority?: string | null;
  enabled?: boolean | null;
  steps?: Array<Record<string, unknown>> | null;
  steps_set?: boolean;
  variables?: Record<string, string> | null;
  variables_set?: boolean;
  environment_json?: Record<string, unknown> | null;
  environment_json_set?: boolean;
  env_id?: string | null;
  env_set?: boolean;
  owner_id?: string | null;
  owner_set?: boolean;
  project_public?: boolean | null;
  tags?: string[] | null;
  tags_set?: boolean;
}

/** 执行回执：单实体执行没有「名单」，所以没有 failed[]——投不出去就是整个请求 503。 */
export interface UiScenarioRunOut {
  run_id: string;
  status: string; // queued
}

const enc = encodeURIComponent;

function qs(o: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  return q.toString();
}

export interface UiScenarioVersion {
  id: string;
  version_no: number;
  action: string;
  snapshot: Record<string, unknown>;
  created_by: string | null;
  created_by_name: string | null;
  created_at: string | null;
}

export interface UiScenarioListQuery {
  includeRecycled?: boolean;
  current?: number;
  size?: number;
  keyword?: string;
  priority?: string;
  enabled?: boolean;
  owner_id?: string;
  tag?: string;
}

export const uiScenarioApi = {
  /** 场景列表（include_recycled 恒由调用方给；页面默认 true——回收站是附加数组，
   *   一次请求拿两摞，与套件页同形。silent：取数失败由页面摊开说）。
   *   0134：支持 current/size 服务端分页与 keyword/priority/enabled/owner_id/tag 多条件筛选。 */
  list: (projectId: string, arg: boolean | UiScenarioListQuery = false) => {
    const q: UiScenarioListQuery = typeof arg === "boolean" ? { includeRecycled: arg } : arg;
    return get<UiScenarioListOut>("/ui-scenarios?" + qs({
      project_id: projectId,
      include_recycled: q.includeRecycled ?? false,
      current: q.current, size: q.size, keyword: q.keyword, priority: q.priority,
      enabled: q.enabled === undefined ? undefined : (q.enabled ? "true" : "false"),
      owner_id: q.owner_id, tag: q.tag,
    }), { silent: true });
  },

  /** 0134：场景版本历史（快照按 version_no 倒序）。 */
  versions: (projectId: string, scenarioId: string) =>
    get<{ items: UiScenarioVersion[]; total: number }>(
      "/ui-scenarios/" + enc(scenarioId) + "/versions?" + qs({ project_id: projectId }),
      { silent: true }),

  /** 0134：回滚到指定版本快照（重过协议门/元素门/重名门，version +1）。 */
  restoreVersion: (projectId: string, scenarioId: string, versionNo: number) =>
    post<UiScenarioRow>("/ui-scenarios/" + enc(scenarioId) + "/restore-version",
      { project_id: projectId, version_no: versionNo }),

  /** 0134：删除一条历史版本快照（不动当前内容）。 */
  deleteVersion: (projectId: string, scenarioId: string, versionNo: number) =>
    post<{ ok: boolean }>("/ui-scenarios/" + enc(scenarioId) + "/versions/delete",
      { project_id: projectId, version_no: versionNo }),

  /** 新建场景（201；同项目重名含回收站墓碑 → 409，不静默改名；steps 过两道门 → 422）。 */
  create: (body: UiScenarioCreateBody) => post<UiScenarioRow>("/ui-scenarios", body),

  /** 场景详情（含 live issues：打开老场景就看得见校验问题，不必等保存 422）。 */
  get: (projectId: string, scenarioId: string) =>
    get<UiScenarioRow>("/ui-scenarios/" + enc(scenarioId) + "?" + qs({ project_id: projectId })),

  /** 更新（PATCH：缺省不改；可清空字段走声明位；改 steps 重过两道门 + 重算 step_count；
   *  内容真变了 version +1——是内容版本号，不是乐观锁）。 */
  update: (scenarioId: string, body: UiScenarioUpdateBody) =>
    patch<UiScenarioRow>("/ui-scenarios/" + enc(scenarioId), body),

  /** 放入回收站（软删；已回收再删 404；被未归档计划引用 → 409 referenced_by_plan，
   *  先在计划里解除关联/归档计划；没有其它关联资产陪葬）。 */
  remove: (projectId: string, scenarioId: string) =>
    post<{ ok: boolean }>("/ui-scenarios/" + enc(scenarioId) + "/delete", { project_id: projectId }),

  /** 批量放入回收站（全有或全无：任一不存在/已回收 → 404；任一被未归档计划引用 → 409 整批不动）。 */
  batchDelete: (projectId: string, scenarioIds: string[]) =>
    post<{ ok: boolean }>("/ui-scenarios/batch-delete",
      { project_id: projectId, scenario_ids: scenarioIds }),

  /** 恢复（回收期间名字被占 → 409 conflict，不静默改名）。 */
  restore: (projectId: string, scenarioId: string) =>
    post<{ ok: boolean }>("/ui-scenarios/" + enc(scenarioId) + "/restore", { project_id: projectId }),

  /** 彻底删除（仅回收站 + confirm_name 逐字相等；被未归档计划引用 → 409 referenced_by_plan；
   *  无其它关联资产陪葬，物理删除就是删这一行，没有 detached 计数可报）。 */
  purge: (projectId: string, scenarioId: string, confirmName: string) =>
    post<{ ok: boolean }>("/ui-scenarios/" + enc(scenarioId) + "/purge",
      { project_id: projectId, scenario_id: scenarioId, confirm_name: confirmName }),

  /** 执行这个场景：一个场景一条 run（执行入口住在 suite_services，G08 批）。
   *  权限是 ui:scenario:run。envId 缺省 = 用场景自己保存的 env_id；传了就是统一覆盖。 */
  run: (scenarioId: string, body: { project_id: string; scenario_id: string; env_id?: string | null }) =>
    post<UiScenarioRunOut>("/ui-scenarios/" + enc(scenarioId) + "/run", body),

  /** 2026-12：调试场景（进程内真跑，trigger=debug 不计结论；返回 UiDebugOut 形状）。 */
  debug: (projectId: string, scenarioId: string) =>
    post<UiDebugResult>("/ui-scenarios/" + enc(scenarioId) + "/debug",
      { project_id: projectId, scenario_id: scenarioId }),

  /** 2026-12：复制场景（步骤/变量/环境整份带走；默认名「源名 - 副本」；三态落点走 module_set）。 */
  copy: (scenarioId: string, body: {
    project_id: string; name?: string | null; module_id?: string | null; module_set?: boolean;
  }) => post<UiScenarioRow>("/ui-scenarios/" + enc(scenarioId) + "/copy", body),

  /** 2026-12：批量移动场景到模块（module_id=null 落未分类；全有或全无）。 */
  batchMove: (projectId: string, scenarioIds: string[], moduleId: string | null) =>
    post<{ moved: number }>("/ui-scenarios/batch-move",
      { project_id: projectId, scenario_ids: scenarioIds, module_id: moduleId }),
};
