// 场景资产面（§11.4.8/§11.4.9）：模块树 + CRUD + 回收站三件套 + duplicate/batchMove/references。
// 手写镜像后端 @service 路由（生成物 schema.d.ts 的 GET 响应是 unknown——后端返回标注
// BaseModel 不进 OpenAPI，与 1A 的 api.ts 同法手写）；入参类型直接引 schema.d.ts，
// 后端字段一变 gen:api 后这里先编译报错，不会静默漂移。
import { get, patch, post } from "./client";
import type { components, operations } from "./schema";
import type { Page } from "./api";

type ScenarioCreateIn = components["schemas"]["ScenarioCreateIn"];
// 带路径参数的 POST/PATCH 的 body 在 OpenAPI 里是匿名 *_body 模型（路径参数从入参
// 模型里剥离）；名字与 schema.d.ts 一致，改名会在编译期报错而不是静默漂移。
type ScenarioUpdateBody = components["schemas"]["scenario_update_body"] & {
  /** D296：版本三态（version_set=true 才认，null = 解绑） */
  version_id?: string | null;
  version_set?: boolean;
  /** D352：参数化类型层（key 同 variables、value＝"list"/"constant"；生成物未重跑前手写补） */
  var_types?: Record<string, string>;
  /** D392：场景级数据驱动（CSV N 行循环，生成物未重跑前手写补）。
   *  形状 `{columns, rows}`；`null`＝无数据集（＝既有场景零变化）。
   *  `tree_dataset_set` 哨兵同 `common_assertions_set`（None=不改、set+null=清空），
   *  字段名与后端 ScenarioUpdateIn.tree_dataset / tree_dataset_set 逐字对齐。 */
  tree_dataset?: ScenarioTreeDataset | null;
  tree_dataset_set?: boolean;
  /** 0133：基础信息与执行配置（字段名与后端 ScenarioUpdateIn 对齐）：
   *  description 三态同 tree_dataset（description_set=true 才认，null/"" = 清空）；
   *  headers 整体覆盖（null = 不改、{} = 清空）；share_cookie 用 bool|null（null = 不改）；
   *  env_group_id 三态同 version_id（env_group_set=true 才认，null = 解绑）。 */
  description?: string | null;
  description_set?: boolean;
  headers?: Record<string, string> | null;
  share_cookie?: boolean | null;
  env_group_id?: string | null;
  env_group_set?: boolean;
  priority?: string | null;
};
/** D392：场景级 CSV 数据驱动数据集（inline JSON，非文件；列头 + 行）。null＝未启用。 */
export type ScenarioTreeDataset = {
  columns: string[];
  rows: string[][];
};
type ScenarioOutBase = components["schemas"]["ScenarioOut"];
/** D295/D296：项目版本字段。schema.d.ts 还没重跑，这里按后端的字段名手写交集
 *  （同本文件 37-40 行的既有约定：生成物缺的字段在手写层补，不猜名）。 */
export type ScenarioOut = ScenarioOutBase & {
  version_id?: string | null;
  version_name?: string | null;
  /** D352：参数化类型层（本刀只认 "list"，展开在 vars.expand_list_vars） */
  var_types?: Record<string, string>;
  /** D392：场景级数据驱动（null＝无数据集，回显时缺键/None 都归 null） */
  tree_dataset?: ScenarioTreeDataset | null;
  /** 0133：基础信息与执行配置（生成物未重跑前手写补；字段名与后端 ScenarioOut 逐字一致） */
  description?: string | null;
  headers?: Record<string, string>;
  share_cookie?: boolean;
  env_group_id?: string | null;
  env_group_name?: string | null;
  /** 0133：列表/详情定时真相（cron = 启用中第一条；count 含停用任务） */
  schedule_cron?: string | null;
  schedule_enabled?: boolean;
  schedule_task_count?: number;
};
type ScenarioDuplicateBody = components["schemas"]["scenario_duplicate_body"];
type ScenarioBatchMoveIn = components["schemas"]["ScenarioBatchMoveIn"];
// D255：批量回收/恢复的入参（schema.d.ts 未重生成前先手写镜像，字段与后端 ScenarioBatchIn 一致）
type ScenarioBatchIn = { project_id: string; scenario_ids: string[] };
type ScenarioReferencesOut = components["schemas"]["ScenarioReferencesOut"];
type ScenarioModuleCreateIn = components["schemas"]["ScenarioModuleCreateIn"];
type ScenarioModuleNode = components["schemas"]["ScenarioModuleNode"];
type OkOut = components["schemas"]["OkOut"];
type RunEnqueueOut = components["schemas"]["RunEnqueueOut"];
type RunCancelOut = components["schemas"]["RunCancelOut"];
type RerunStepOut = components["schemas"]["RerunStepOut"];
type ScenarioRunBody = components["schemas"]["scenario_run_body"] & { env_group_id?: string | null };
type ScenarioDebugBody = components["schemas"]["scenario_debug_body"] & { env_group_id?: string | null };
type RunCancelBody = components["schemas"]["run_cancel_body"];
type RerunStepBody = components["schemas"]["run_rerun_step_body"];
// D336（审计 A7′）「只重跑失败」的两端类型。生成物里没有这两枚（schema.d.ts 停在 142d8a5，
// 见 D255 那条注释的手写镜像约定）。为什么现在不重跑 gen:api：本轮实测过，重生成的
// schema.d.ts 有 27k 行增量且让 tsc 报出 11 条与本次无关的红——两处病因都在生成链上，
// 不在业务代码里（① 七个模块各写一份同名 OkOut/TaskOut，FastAPI 只能把 id 限定成
// `app__core__errors__OkOut`，手写层的 `["OkOut"]` 全部失效；② pydantic 的 `= False`
// 哨兵位经本仓 create_model 重建后不再出现在 JSON Schema 里，生成物把带默认值的
// `*_set` 当必填，plans.tsx / scenes.tsx 立刻"缺字段"）。这两条记在台账 §130 待治，
// 治好后这里合流。字段与后端 schemas.RerunFailed* 逐字一致。
type RerunFailedBody = { project_id: string };
export type RerunFailedChild = {
  step_key: string;
  /** 为空 = 这一步没出生（后端在建 run 之前挡住：缺快照 / 参数越界），不是静默丢条。 */
  run_id?: string | null;
  /** 子 run 终态；没出生时是错误码（snapshot_missing / validation_error…）。 */
  status: string;
  message?: string | null;
};
export type RerunFailedOut = {
  rerun_of: string;
  /** 子 run 归并：任一未出生或没过即 failed。 */
  status: string;
  runs: RerunFailedChild[];
  /** 被 fail_fast 挡下（未执行）的顶层步骤数：不随失败步重跑，只报数。 */
  not_rerun_skipped: number;
};

// P1④ 场景变量导入导出（生成物未重跑前手写补，与 RerunFailed* 同款约定；字段与后端
// schemas.ScenarioVariable* 逐字一致）。本仓变量是 variables/var_types 两列 dict，类型特有
// 配置打包进 value（COUNTER/RANDOM 的 start:end:increment:format），不是 MS 独立字段——
// 所以导出每项只有 type/name/value/description 四个键。
export type ScenarioVariableItem = {
  type: string;   // CONSTANT / LIST / COUNTER / RANDOM（CSV 不导）
  name: string;
  value: string;  // 原样（打包串不拆）；敏感键导出为 "***"
  description: string;  // 本仓无存储位，如实空串
};
export type ScenarioVariableExportOut = {
  variables: ScenarioVariableItem[];
  exported: number;
  notes: string[];
};
export type ScenarioVariableImportOut = {
  updated: { id: string; version: number; variables: Record<string, string>; var_types: Record<string, string> };
  merged: number;
  notes: string[];
};

type ListQuery = operations["get_scenario_list_api_v1_scenarios_get"]["parameters"]["query"];
type ReferencesQuery = operations["get_scenario_references_api_v1_scenario_references_get"]["parameters"]["query"];

const enc = encodeURIComponent;

// §11.4.18 回收站「删除人」列：scenario_list 分页后用 APP_USER 小查询回填的展示名。
// schema.d.ts 是 gen:api 生成物、本任务不重跑 gen——手写镜像先补上（本文件开头就是
// 这个约定：生成物缺的展示字段在手写层加，字段名与后端 schemas.ScenarioOut 逐字一致，
// 下次 gen 合流不漂移）。单行出口（get/create/…）不带这个名字，所以是可选。
/** D292：列表补列的展示字段（后端 ScenarioOut 真列/批量回填；生成物未重跑时手写交集）。 */
export type ScenarioListRow = ScenarioOut & {
  updated_by_name?: string | null;
  created_by?: string | null;
  created_by_name?: string | null;
  env_name?: string | null;
  pass_rate?: number | null;
  /** D333：列表行只带「我关注了没」，人数在详情才现查（与 functional D234 同法）。 */
  followed?: boolean;
};

/** D333：详情比单行出口多两枚现查字段（后端 ScenarioDetailOut）。followed 是「我」的，
 *  follower_count 不因人而异——两问都从 scenario_follower 现查，不是存列。 */
export type ScenarioDetailOut = ScenarioOut & {
  followed: boolean;
  follower_count: number;
};

/** D333：关注回执。following 是操作后的状态，follower_count 是操作后现查的行数
 *  （不是「本次影响了几行」）。 */
export type ScenarioFollowOut = { following: boolean; follower_count: number };

// D74 导出备份（§11.4.8 批量条 [导出]）：ScenarioExportIn/Out 是 scenario 域新模型，
// schema.d.ts 尚未含它们（本任务禁跑 gen:api）——同款手写镜像，字段名与后端
// app/modules/scenario/schemas.py 的 ScenarioExportIn/Out 逐字一致，下次 gen 合流不漂移。
// entry 字段与后端 export_services._entry 的键一一对应（只读快照，不可回灌）。
export type ScenarioExportIn = { project_id: string; scenario_ids?: string[] | null };
export type ScenarioExportEntry = {
  scenario_id: string;
  name: string;
  priority: string;
  /** D284：标签（导出快照带出，导入原样回灌） */
  tags: string[];
  /** 0133：基础信息与执行配置随备份往返（旧文件缺键 = 默认） */
  description?: string | null;
  headers?: Record<string, string>;
  share_cookie?: boolean;
  env_group_id?: string | null;
  module_id: string | null;
  step_graph: Record<string, unknown>;
  variables: Record<string, string>;
  fail_fast: boolean;
  max_runtime_ms: number | null;
  common_assertions: Record<string, unknown>[];
  env_id: string | null;
  project_public: boolean;
  /** D392：场景级数据驱动（导出快照带出，null＝无数据集） */
  tree_dataset?: ScenarioTreeDataset | null;
  validation: Record<string, unknown>[]; // 保存期同口径 validate：空 = 合法图
  refs: { step_key: string; kind: string; ref: string }[]; // 跨域引用 = 原样 id 指针
};
export type ScenarioExportOut = {
  scenarios: ScenarioExportEntry[];
  exported: number;
  notes: string[];
};

// P1⑥ 场景 JMX 导出（手写镜像，字段名与后端 schemas.ScenarioJmxExportIn/Out 逐字一致）。
// jmx = JMeter .jmx 文本（XML 字符串）；只导 HTTP 主干，其余 kind 逐条点名降级在 notes。
export type ScenarioJmxExportIn = { project_id: string; scenario_ids?: string[] | null };
export type ScenarioJmxExportOut = { jmx: string; exported: number; notes: string[] };

// D686 场景打包导出 ZIP（手写镜像，字段名与后端 schemas.ScenarioExportZipIn/Out 逐字一致）。
// content = base64(zip 字节)：前端 atob 解回 Uint8Array 落 .zip；media_type 后端给死（application/zip）。
// zip 内只装场景快照 JSON + refs.json + README，不打包被引用的接口/UI/ADB 资产（诚实降级）。
export type ScenarioExportZipIn = { project_id: string; scenario_ids?: string[] | null };
export type ScenarioExportZipOut = {
  filename: string;
  media_type: string;
  content: string;
  exported: number;
  notes: string[];
};

// D274 场景导入（手写镜像，字段名与后端 schemas.ScenarioImportIn/Out 逐字一致）。
// 导入只吃本平台导出的 JSON 快照（export 的回灌对手方）；导出文件里的 scenario_id /
// validation / refs 是溯源字段，后端不声明、一律忽略并重新生成 id / 现算校验。
export type ScenarioImportEntry = {
  name: string;
  priority?: string;
  /** D284：标签（可选，缺省 = 无标签） */
  tags?: string[];
  /** 0133：基础信息与执行配置（可选，旧导出文件缺键 = 默认） */
  description?: string | null;
  headers?: Record<string, string>;
  share_cookie?: boolean;
  env_group_id?: string | null;
  module_id?: string | null;
  step_graph?: Record<string, unknown>;
  variables?: Record<string, string>;
  fail_fast?: boolean;
  max_runtime_ms?: number | null;
  common_assertions?: Record<string, unknown>[];
  env_id?: string | null;
  project_public?: boolean;
  /** D392：场景级数据驱动（缺省 None＝老导出文件还原不炸、无数据集零变化） */
  tree_dataset?: ScenarioTreeDataset | null;
};
export type ScenarioImportOut = {
  ok: boolean;
  imported: number;
  names: string[];
  renamed: { from: string; to: string }[];
  cleared_modules: string[];
  cleared_envs: string[];
  notes: string[];
};

// D262 变更历史（手写镜像，字段名与后端 schemas.ScenarioRevisionOut 逐字一致）。
// changed 里 variables 只有键名、step_graph 只有步骤数——后端就没存敏感值，前端也别补。
export type ScenarioRevisionRow = {
  id: string;
  scenario_id: string;
  version: number;
  actor_id: string | null;
  actor_name: string | null;
  changed: { field: string; before: unknown; after: unknown }[];
  created_at: string | null;
  /** 0140：该版本是否有完整内容快照（可「恢复为当前」）；缺省按 false 处理。 */
  has_snapshot?: boolean;
};

/** 0140：批量引用导入（POST /scenario-ref-import）的手写镜像，字段与后端
 *  ScenarioRefImport* 逐字一致（schema.d.ts 未重跑前按本文件既有约定手写补形状）。 */
export type ScenarioRefImportSource = { kind: "scenario" | "api_case"; id: string };
export type ScenarioRefImportTargetResult = {
  target_id: string;
  target_name: string | null;
  ok: boolean;
  version: number | null;
  added: number;
  skipped: number;
  conflicts: string[];
  message: string | null;
};
export type ScenarioRefImportOut = {
  ok: boolean;
  results: ScenarioRefImportTargetResult[];
  added_total: number;
  skipped_total: number;
  source_errors: string[];
};

// D694（缺口 B3）：场景版本对比出参（字段名与后端 schemas.ScenarioRevisionDiffOut 逐字一致）。
export type ScenarioRevisionDiffOut = {
  scenario_id: string;
  left_version: number;
  right_version: number;
  fields: { field: string; before: unknown; after: unknown; changed: boolean }[];
};

function qs(o: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  return q.toString();
}

// GET /scenarios 的响应是 Page[ScenarioOut]（后端 paginate 投影；schema.d.ts 里是 unknown，
// 与 api.ts 对 Page<ApiDef> 的处理一致：分页外壳手写，行类型引用生成物）。
// D47-b 步5b：后端已加 current（页码，与 cursor 互斥，同传 400）/ keyword（只打 name，
// 大小写不敏感）/ module_ids（重复 query 键）三个入参；schema.d.ts 里**还没有**它们
// ——gen:api 会自起后端抢 8321（业主 demo 在那），本刀禁跑，这笔漂移记在 D47-b 计划 §六，
// 收尾整份重画 OpenAPI 时统一还。照本文件头的手写镜像约定，在派生类型上交显式类型，
// 字段名与后端 list 签名逐字一致，下次 gen 合流不漂移。
// D214：filter（高级搜索条件组 JSON）与 current/keyword/module_ids 同一层，键名与后端
// ScenarioListIn.filter 逐字一致。
export type ScenarioListQuery = Pick<ListQuery, "project_id"> & Partial<Omit<ListQuery, "project_id">>
  & { current?: number; keyword?: string; module_ids?: string[]; filter?: string;
      /** D284：标签精确筛选（后端 FIND_IN_SET；空/全空白 = 不过滤） */
      tag?: string;
      /** D296：按项目版本筛（不传 = 全部版本，参数不上线） */
      version_id?: string;
      /** D333：视图轴「只看我关注的」。刻意不进高级搜索 filter：它问的是「我和这一行的
       *  关系」，不是这一行的属性，混进 filter 会让保存的筛选条件在别人机器上变味。 */
      followed_by_me?: boolean;
      /** 0133：定时状态筛选（enabled/disabled/none；对齐 MS schedule 筛选三态） */
      schedule_state?: "enabled" | "disabled" | "none" };

export const sceneApi = {
  /** 场景列表（recycled=true 只看回收站；页码模式带 current+size，与 cursor 互斥）。
   *  module_ids 是 list[str] 契约 = **重复 query 键**（module_ids=a&module_ids=b），不能走 qs()：
   *  qs 的 set(k, String(v)) 会把数组拼成 "a,b"，后端 list[str] 解成**一个**值 ["a,b"]——
   *  一个模块都匹配不上、列表直接空，而且不报错（静默错）。qs 是四个模块共用的，不动它；
   *  数组在这里单独 append（api.tsx 步4b load 的现成写法）。 */
  list: (q: ScenarioListQuery) => {
    const { module_ids, ...scalars } = q;
    const sp = new URLSearchParams(qs(scalars));
    for (const id of module_ids ?? []) sp.append("module_ids", id);
    return get<Page<ScenarioListRow>>("/scenarios?" + sp.toString(), { silent: true });
  },

  /** 场景详情（含 live issues：打开老场景就看见校验问题，不必等保存报错）。 */
  get: (projectId: string, scenarioId: string) =>
    get<ScenarioDetailOut>("/scenarios/" + enc(scenarioId) + "?project_id=" + enc(projectId)),

  /** D333 关注（幂等，重复关注仍 following=true 且库里只有一行）。
   *  回收站里的场景也能关注/取关——回收站列表照样带 followed，沿用详情的 404 会让那枚星摘不掉。 */
  follow: (projectId: string, scenarioId: string) =>
    post<ScenarioFollowOut>("/scenarios/" + enc(scenarioId) + "/follow",
      { project_id: projectId, scenario_id: scenarioId }),

  /** D333 取消关注（未关注不是错误状态：仍 200 + following=false）。 */
  unfollow: (projectId: string, scenarioId: string) =>
    post<ScenarioFollowOut>("/scenarios/" + enc(scenarioId) + "/unfollow",
      { project_id: projectId, scenario_id: scenarioId }),

  /** 创建场景（step_graph 有 issue → 422 validation_error + details.issues；重名 409）。 */
  create: (body: ScenarioCreateIn) => post<ScenarioOut>("/scenarios", body),

  /** 更新场景（乐观锁：version 不匹配 → 409 conflict + details.current_version，调用方要接住）。 */
  update: (scenarioId: string, body: ScenarioUpdateBody) =>
    patch<ScenarioOut>("/scenarios/" + enc(scenarioId), body),

  /** 列表拖拽排序（2026-12-11）：ids 的先后即这些行的新顺序（只传本次可见的行）。 */
  sort: (body: { project_id: string; ids: string[] }) =>
    post<{ updated: number }>("/scenarios/sort", body),

  /** D262：场景变更历史（最新在前；cursor 翻页）。回收站中的场景 404（与详情同尺）。 */
  revisions: (projectId: string, scenarioId: string,
    params?: { cursor?: string; size?: number }) =>
    get<Page<ScenarioRevisionRow>>(
      "/scenarios/" + enc(scenarioId) + "/revisions?"
      + qs({ project_id: projectId, ...params })),

  /** D694（缺口 B3）：场景版本对比——合并 (left,right] 区间流水的字段级 before/after。 */
  revisionDiff: (projectId: string, scenarioId: string,
    leftVersion: number, rightVersion: number) =>
    post<ScenarioRevisionDiffOut>("/scenarios/" + enc(scenarioId) + "/revision-diff",
      { project_id: projectId, scenario_id: scenarioId,
        left_version: leftVersion, right_version: rightVersion }),

  /** 0140：版本检出/回滚——以历史版本完整快照恢复为当前（version+1，历史不改写）。
   *  current_version 是乐观锁（与 scenario_update 同尺：不一致 409 conflict）；
   *  目标版本没有完整快照 → 409 snapshot_missing。 */
  versionCheckout: (scenarioId: string,
    body: { project_id: string; scenario_id: string; version: number; current_version: number }) =>
    post<ScenarioOut>("/scenarios/" + enc(scenarioId) + "/version-checkout", body),

  /** 0140：场景批量引用导入——把场景/接口用例作为引用步骤追加到多个目标场景；
   *  逐目标回报 added/skipped/conflicts（重复引用跳过，成环/深度/不存在不写入）。 */
  refImport: (body: { project_id: string; target_ids: string[]; sources: ScenarioRefImportSource[] }) =>
    post<ScenarioRefImportOut>("/scenario-ref-import", body),


  /** 软删进回收站（已回收再删 404）。 */
  remove: (projectId: string, scenarioId: string) =>
    post<OkOut>("/scenarios/" + enc(scenarioId) + "/delete", { project_id: projectId }),

  /** 从回收站恢复。 */
  restore: (projectId: string, scenarioId: string) =>
    post<ScenarioOut>("/scenarios/" + enc(scenarioId) + "/restore", { project_id: projectId }),

  /** 彻底删除（仅回收站可 purge；confirm_name 逐字相等，name_mismatch/not_recycled 409）。 */
  purge: (projectId: string, scenarioId: string, confirmName: string) =>
    post<OkOut>("/scenarios/" + enc(scenarioId) + "/purge",
      { project_id: projectId, confirm_name: confirmName }),

  /** 复制场景（graph/variables/priority 原样；名字默认加「- 副本」）。 */
  duplicate: (scenarioId: string, body: ScenarioDuplicateBody) =>
    post<ScenarioOut>("/scenarios/" + enc(scenarioId) + "/duplicate", body),

  /** 批量移动到模块（module_id=null → 根/未分类；回收站中的场景 404）。 */
  batchMove: (body: ScenarioBatchMoveIn) => post<OkOut>("/scenario-batch-move", body),

  /** D255：批量放入回收站（全有或全无；替代页面里的 for 循环单删）。 */
  batchDelete: (body: ScenarioBatchIn) => post<OkOut>("/scenario-batch-delete", body),

  /** D255：批量从回收站恢复（全有或全无）。 */
  batchRestore: (body: ScenarioBatchIn) => post<OkOut>("/scenario-batch-restore", body),

  /** D256：批量彻底删除（物理删除；服务端验 confirm_word="彻底删除"，全有或全无）。 */
  batchPurge: (body: ScenarioBatchIn & { confirm_word: string }) =>
    post<OkOut>("/scenario-batch-purge", body),

  /** D257：批量复制（名称自动加「 - 副本」后缀；回包带最终名，created 为条数）。
   *  D261：`target_project_id` 不同 = 跨项目复制，环境清空、模块缺省落目标未分类。 */
  batchCopy: (body: ScenarioBatchIn & { module_id?: string | null; target_project_id?: string | null }) =>
    post<{ ok: boolean; created: number; names: string[] }>("/scenario-batch-copy", body),

  /** D258：批量执行（预检全有或全无；投递逐条，failed[] 逐条回报——不能拿勾选数冒充已启动数）。
   *  P1③：fail_fast（失败停止 run 级覆写）+ resource_pool_id（本次运行选资源池）走 request_snapshot 通道。 */
  batchRun: (body: ScenarioBatchIn & {
    env_id?: string | null; fail_fast?: boolean | null; resource_pool_id?: string | null;
  }) =>
    post<{ ok: boolean; run_ids: string[]; failed: { scenario_id: string; code: string; message: string }[] }>(
      "/scenario-batch-run", body),

  /** W2：批量编辑（可见性 / 版本三态 / 标签增删）。标签是增删不是覆盖；空更新后端 422。 */
  batchUpdate: (body: ScenarioBatchIn & {
    project_public?: boolean;
    version_id?: string | null;
    version_set?: boolean;
    priority?: string;
    tags_add?: string[];
    tags_remove?: string[];
  }) => post<{ ok: boolean; affected: number }>("/scenario-batch-update", body),

  /** 导出备份（D74，§11.4.8 批量条）：ids 传了只导这几条；缺省 = 项目内全部非回收可见场景。
   *  D274 起导出可回灌：用 import 把同一份 JSON 导成本项目的新场景（id 重新生成）。 */
  export: (body: ScenarioExportIn) => post<ScenarioExportOut>("/scenario-export", body),

  /** P1⑥ 场景 JMX 导出：ids 传了只导这几条；缺省 = 全量。产出 JMeter JMX 文本（只导 HTTP 主干，
   *  其余 kind 逐条点名降级在 notes）。与 export 同口径（勾选/全量、重复 422、缺失 404）。 */
  exportJmx: (body: ScenarioJmxExportIn) => post<ScenarioJmxExportOut>("/scenario-jmx-export", body),

  /** D686 场景打包导出 ZIP：ids 传了只打包这几条；缺省 = 全量。产出 base64 的 .zip
   *  （场景快照 JSON + refs.json + README），前端 atob 落地。与 export 同口径（勾选/全量、重复 422、缺失 404）。 */
  exportZip: (body: ScenarioExportZipIn) => post<ScenarioExportZipOut>("/scenario-export-zip", body),

  /** D274：导入本平台导出的场景快照。逐条重新校验（有任何一条不合法整批 422、不写入）；
   *  重名自动加「 (导入)」后缀，模块/环境在目标项目不存在时清空——回包逐项如实报。 */
  import: (body: { project_id: string; scenarios: ScenarioImportEntry[] }) =>
    post<ScenarioImportOut>("/scenario-import", body),

  /** P1④：导出场景变量（场景级 JSON）。每项 {type,name,value,description}；敏感值已降级 ***，
   *  CSV 变量不导（值在数据集不在变量）。notes 如实报降级/跳过数。 */
  variableExport: (body: { project_id: string; scenario_id: string }) =>
    post<ScenarioVariableExportOut>("/scenario-variable-export", body),

  /** P1④：导入场景变量（场景级覆写）。同 name 覆写、新 name 追加；敏感键已存在保留旧值；
   *  带 version 乐观锁（不匹配 409）。坏输入整批 422 零写入。 */
  variableImport: (body: { project_id: string; scenario_id: string; version: number; variables: ScenarioVariableItem[] }) =>
    post<ScenarioVariableImportOut>("/scenario-variable-import", body),

  /** 引用检测：某用例/接口定义被哪些未回收场景引用（含命中步骤 key）。 */
  references: (q: ReferencesQuery) =>
    get<ScenarioReferencesOut>("/scenario-references?" + qs(q)),

  // —— 场景模块树（R45：独立于 api_module，语义一致）——
  moduleTree: (projectId: string, includeRecycled = false) =>
    get<{ tree: ScenarioModuleNode[]; recycled: ScenarioModuleNode[] }>(
      "/scenario-modules?" + qs({ project_id: projectId, include_recycled: includeRecycled })),

  moduleCreate: (body: ScenarioModuleCreateIn) =>
    post<ScenarioModuleNode>("/scenario-modules", body),

  moduleUpdate: (moduleId: string, body: {
    project_id: string;
    name?: string | null;
    sort?: number | null;
    parent_id?: string | null;
  }) => patch<ScenarioModuleNode>("/scenario-modules/" + enc(moduleId), body),

  moduleDelete: (projectId: string, moduleId: string) =>
    post<OkOut>("/scenario-modules/" + enc(moduleId) + "/delete", { project_id: projectId }),

  moduleRestore: (projectId: string, moduleId: string) =>
    post<ScenarioModuleNode>("/scenario-modules/" + enc(moduleId) + "/restore", { project_id: projectId }),

  modulePurge: (projectId: string, moduleId: string, confirmName: string) =>
    post<{ ok: boolean; purged_modules: number; detached_scenarios: number }>(
      "/scenario-modules/" + enc(moduleId) + "/purge",
      { project_id: projectId, confirm_name: confirmName }),

  // —— T11 交付的执行面（T20 接线：调试跑未保存草稿，执行跑库里的场景）——

  /** 正式执行：跑**库里已保存**的场景，trigger=manual；返回 queued 的 run_id（投递语义）。 */
  run: (scenarioId: string, body: ScenarioRunBody) =>
    post<RunEnqueueOut>("/scenarios/" + enc(scenarioId) + "/run", body),

  /** 调试：跑**传入的未保存图**（§11.5.6），trigger=debug，不回写「最近结果」。 */
  debug: (scenarioId: string, body: ScenarioDebugBody) =>
    post<RunEnqueueOut>("/scenarios/" + enc(scenarioId) + "/debug", body),

  /** 调试历史（0133）：本场景最近的调试运行（trigger=debug，含调试；走报告列表端点
   *  include_debug=true + subject_id）。只在编辑器「调试历史」抽屉打开时调用；
   *  权限位是 api:run:read（由该端点自验，失败按三态在抽屉里说清）。 */
  debugRuns: (projectId: string, scenarioId: string, size = 10) =>
    get<Page<{ id: string; subject_name: string; title?: string | null; status: string;
      trigger: string; created_at: string | null; started_at?: string | null;
      finished_at?: string | null; pass_rate?: number | null }>>(
      "/reports?" + qs({ project_id: projectId, subject_type: "scenario",
        subject_id: scenarioId, include_debug: true, current: 1, size })),

  /** 取消执行中的 run（步骤边界生效）；已终态 409 already_finished。 */
  cancelRun: (runId: string, body: RunCancelBody) =>
    post<RunCancelOut>("/runs/" + enc(runId) + "/cancel", body),

  /** 单步重跑：从来源 run 的快照重建上下文只跑该步；同步等待，响应即终态。 */
  rerunStep: (runId: string, body: RerunStepBody) =>
    post<RerunStepOut>("/runs/" + enc(runId) + "/rerun-step", body),

  /** D336（审计 A7′）只重跑失败步骤：后端把 fold 后 fail/error 的顶层步骤逐个单步重跑，
   *  一步一份新报告（原报告不动）。runs 里 run_id 为空 = 该步快照不足没出生（不是静默丢条）；
   *  没有失败步 409 nothing_to_rerun；非场景报告 422 rerun_unsupported（整跑去任务中心）。 */
  rerunFailed: (runId: string, body: RerunFailedBody) =>
    post<RerunFailedOut>("/runs/" + enc(runId) + "/rerun-failed", body),
};
