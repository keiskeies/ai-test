// UI 测试资产面（§11.4.11/§11.4.12）：元素 / UI 用例 CRUD + 模块树。
// 手写镜像后端 @service 路由（生成物 schema.d.ts 的 GET 响应是 unknown——后端返回标注
// BaseModel 不进 OpenAPI，与 api.ts / scene.ts 同法手写）；入参类型直接引 schema.d.ts，
// 后端字段一变 gen:api 后这里先编译报错，不会静默漂移。
// 读面随 T13 骨架页；写面（create/update/delete/restore/purge）随 T14 元素库页落地——
// 不做没人调的接口。批量引用查询 ui_case_refs 是内部 @service（http=None，删除保护在
// 服务端内部调用并随 409 details 下发引用清单）；单条查询 ui_case_references 有 HTTP 端点
// （GET /ui-case-references），供用例详情「场景引用」块渲染，见下方 references。
import { get, patch, post } from "./client";
import type { components, operations } from "./schema";
import type { Page } from "./api";
import type { UiDebugResult } from "../ui/debugRows";
import type { CaseSceneState } from "./uiSuite";

type UiElementOut = components["schemas"]["UiElementOut"];
type UiCaseOut = components["schemas"]["UiCaseOut"];
type UiModuleNode = components["schemas"]["UiModuleNode"];
type UiElementCreateIn = components["schemas"]["UiElementCreateIn"];
type UiCaseCreateIn = components["schemas"]["UiCaseCreateIn"];
// 带路径参数的 POST/PATCH 的 body 在 OpenAPI 里是匿名 *_body 模型（路径参数从入参
// 模型里剥离）；名字与 schema.d.ts 一致，改名会在编译期报错而不是静默漂移（照 scene.ts）。
type UiElementUpdateBody = components["schemas"]["ui_element_update_body"];
type UiElementPurgeBody = components["schemas"]["ui_element_purge_body"];
type UiCaseUpdateBody = components["schemas"]["ui_case_update_body"];
type UiCaseRunBody = components["schemas"]["ui_case_run_body"];
type OkOut = components["schemas"]["OkOut"];
/** P0-5 执行入队的回执（后端 UiRunEnqueueOut：run_id + status，正常即 queued）。 */
type UiRunEnqueueOut = components["schemas"]["UiRunEnqueueOut"];
/** UI 用例详情「场景引用」块的数据源（后端 ui_case_references，GET /ui-case-references）。 */
export type UiCaseReferencesOut = components["schemas"]["UiCaseReferencesOut"];

type ElementListQuery = operations["get_ui_element_list_api_v1_ui_elements_get"]["parameters"]["query"];
type CaseListQuery = operations["get_ui_case_list_api_v1_ui_cases_get"]["parameters"]["query"];

// §11.4.18 回收站「删除人」列：列表分页后用 APP_USER 小查询回填的展示名（域内
// element_services._user_names，两个列表共用同一 helper）。schema.d.ts 是 gen:api 生成物、
// 本任务不重跑 gen——手写镜像先补上（本文件开头就是这个约定：生成物缺的展示字段在
// 手写层加，字段名与后端 schemas.UiElementOut/UiCaseOut 逐字一致，下次 gen 合流不漂移）。
// 单行出口（get/create/…）不带这个名字，所以是可选。
export type UiElementListRow = UiElementOut & { updated_by_name?: string | null };
// env_name：后端列表已回填（case_services._name_backfill），生成物 schema.d.ts 尚未合流，
// 按本文件头约定在手写层补形状（字段名与 schemas.UiCaseOut.env_name 逐字一致）。
export type UiCaseListRow = UiCaseOut & UiCaseSceneFields & {
  updated_by_name?: string | null;
  env_name?: string | null;
  /** 0134：标签（NULL = 没打过，与 [] 两态可分辨）。生成物缺此字段，手写补形状。 */
  tags?: string[] | null;
};

// G04 场景字段（browser / performance_mode / variables / suite_id + 回填的 suite_name）：
// 后端 schemas.UiCaseOut 早已带这些字段（case 详情与列表回填都给），但 schema.d.ts 是
// gen:api 生成物、本刀禁跑（会自起后端抢 8321 业主 demo），按本文件头「手写镜像补生成物
// 缺项」的既有约定在这里补形状。字段语义与 api/uiSuite.ts 的 CaseSceneState 逐字同源
// （type-only import，两文件无运行期依赖，不产生环）；Optional 是因为生成物半边同样不知
// 道它们的存在——消费端要把「后端没给」与「后端给了 null」分开谈时，得先看字段在不在。
export type UiCaseSceneFields = Partial<CaseSceneState> & { suite_name?: string | null };
export type UiCaseDetailRow = UiCaseOut & UiCaseSceneFields & {
  updated_by_name?: string | null;
  tags?: string[] | null;
};

const enc = encodeURIComponent;

function qs(o: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  return q.toString();
}

// GET 列表响应是 Page[XxxOut]（后端 paginate 投影；schema.d.ts 里是 unknown，
// 分页外壳手写，行类型引用生成物——与 scene.ts 同口径）。
// D47-b 步5d：后端 222f843 已收 current（页码，与 cursor 互斥，同传 400）/ keyword
// （只打 name，大小写不敏感，全空白=不过滤）/ module_ids（重复 query 键）三个入参；
// schema.d.ts 里**还没有**它们——gen:api 会自起后端抢 8321（业主 demo 在那），本刀禁跑，
// 这笔漂移记在 D47-b 计划 §六，收尾整份重画 OpenAPI 时统一还（已知漂移的显式补键，
// 字段名与后端 UiElementListIn 逐字一致，照本文件头手写镜像约定与 CaseListInput 先例）。
export type ElementListInput = Pick<ElementListQuery, "project_id"> & Partial<Omit<ElementListQuery, "project_id">>
  & { current?: number; keyword?: string; module_ids?: string[];
      /** D220：高级搜索条件（JSON 串；生成物尚未收录，同 current 手补） */ filter?: string };
// D47-b 步5a：`current?: number` 是**已知漂移的显式补键**——后端 /ui-cases 已收 current
// （页码分页那半边已提交），但 schema.d.ts 尚未重画（gen:api 会自起后端抢 8321 的业主
// demo 服务，本刀不许跑），operations 的 query 里还没有这个参数。收尾时整份重画生成物
// 统一还这笔债；不许挑单个字段手补 schema.d.ts（那是生成物）。
export type CaseListInput = Pick<CaseListQuery, "project_id"> & Partial<Omit<CaseListQuery, "project_id">>
  & { current?: number; /** D213：高级搜索条件（JSON 串；生成物尚未收录，同 current 手补） */ filter?: string;
      /** G04 编排：套件维度筛选（后端 UiCaseListIn.suite_id，等值过滤；生成物尚未收录，
       *  同 current 手补）。等值档之外，G04 ①-c 补了「未编组」档 suite_unfiled_only
       *  （后端按契约新增，同族先例 unfiled_only → module_id.is_(None)）——哨兵值
       *  "__unfiled__" 绝不允许出现在 suite_id 里冒充未编组，翻译发生在 uiCases.tsx
       *  的 buildListQuery，见该处注释。 */
        suite_id?: string; suite_unfiled_only?: boolean;
        /** D903：双视图（决策 D4）——同一批 ui_case 行的两种投影。
         *  `command` = 按 steps 摊平的只读指令列表；生成物尚未收录（同 current 手补），
         *  后端 UiCaseListIn.view 的取值就是 scene | command。 */
        view?: "scene" | "command" };

/** D903：指令视图的一行 = （用例，步骤）对。字段逐字照后端 schemas.UiCaseCommandRow。
 *  step=null 是**真实存在的畸形旧步骤**（非 dict），不是缺席值——界面要把它亮出来。 */
export interface UiCaseCommandRow {
  case_id: string;
  case_name: string;
  case_priority?: string | null;
  case_enabled?: boolean | null;
  module_id?: string | null;
  suite_id?: string | null;
  env_id?: string | null;
  env_name?: string | null;
  suite_name?: string | null;
  step_index: number;
  key: string;
  step_id?: string | null;
  step_type?: string | null;
  step: Record<string, unknown> | null;
}

/** D903：指令视图分页回执。total = 展开后的**步骤行数**，case_total = 本次筛选下的
 *  **用例数**（= 场景视图同筛选条件的 total）——「同一数据两种视图计数一致」靠它对账。 */
export interface UiCaseCommandPageOut {
  items: UiCaseCommandRow[];
  next_cursor: string | null;
  total: number;
  case_total: number;
}

/** 409 referenced_by_case 的 details（element_services._guard_delete）：
 * 无 ui:case:read 时数量照报、明细隐瞒（details_hidden=true 且 cases=[]）。 */
export interface ElementRefDetails {
  cases: { id: string; name: string; step_indexes: number[] }[];
  referenced_by: number;
  details_hidden: boolean;
}

// ── D679 导出/导入的出入参形状 ──────────────────────────────────────────────────
// 这四个模型在后端有（schemas.UiCaseExportOut / UiCaseImportEntry /
// UiCaseImportPreviewOut / UiCaseImportCommitOut），但 @service 的返回标注是 BaseModel
// → **不进 OpenAPI**，gen:api 的生成物里没有它们（本文件头那条约定：生成物不知道的
// 在 api 层手写补上，字段名与后端 schemas 逐字一致）。只声明**界面真读得到**的字段：
// issues / warnings 里那些逐码形状后端自己也是 dict[str, Any]，抄一份没人读的完整
// 模型只会变成第二处要人肉同步的清单。
/** 导出回执（UiCaseExportOut）：cases 是逐条只读快照（steps 逐字 + 保存期同口径判定）。 */
export interface UiCaseExportOut {
  cases: Record<string, unknown>[];
  exported: number;
  notes: string[];
}
/** 一条待导入用例（UiCaseImportEntry）= 导出快照里**可写的子集**，逐字对齐。
 *  除 name 外全可选：整份形状与后端「缺省走模型默认」一致，页面不替后端补默认值
 *  （补一份就是两处默认值，改天一侧变了就是导进来的东西和预览说的不是一回事）。 */
export interface UiCaseImportEntry {
  name: string;
  priority?: string;
  enabled?: boolean;
  steps?: Record<string, unknown>[] | null;
  module_id?: string | null;
  suite_id?: string | null;
  env_id?: string | null;
  project_public?: boolean;
  browser?: string | null;
  performance_mode?: boolean;
  variables?: Record<string, string> | null;
}
/** 导入入参（UiCaseImportIn）：预览与提交**同一份形状发两次**，所以两段不可能分叉。
 *
 *  整批落点是**三态**的，而 `module_id` 单独表达不了三态：`null` 在后端**已经**是默认档
 *  「不发这个键 = 按文件里写的落」，所以「落到未分类 / 未编组」必须靠配套的声明位
 *  （`module_set` / `suite_set`，后端 schemas.py:822-831）。少了声明位，界面上那一档就是个
 *  发不出去的假门 —— 后端今天仍认「裸 id」那一档给直连 API 的老调用方，但界面一律带声明位，
 *  让「这是用户明确选的」成为请求里读得到的事实。 */
export interface UiCaseImportBody {
  project_id: string;
  cases: UiCaseImportEntry[];
  module_id?: string | null;
  module_set?: boolean;
  suite_id?: string | null;
  suite_set?: boolean;
}
/** 预览的逐条判定（UiCaseImportPreviewItem）。「文件不合法」(invalid) 与「本项目缺元素」
 *  (unknown_element_ids) 是后端刻意分开的两个字段，界面也不许并成一句话：前者整批拒，
 *  后者照样入库（元素是项目本地资产，不是文件的错）。 */
export interface UiCaseImportPreviewItem {
  index: number;
  name: string;
  /** 撞名将自动改名时的最终名；不撞名 = 与 name 相同。 */
  target_name: string;
  exists: boolean;
  /** 占名的那一条在回收站里（≠ 正常列表里）——处理动作完全不同，后端分开给。 */
  exists_recycled: boolean;
  invalid: boolean;
  issues: Record<string, unknown>[];
  warnings: Record<string, unknown>[];
  module_cleared: boolean;
  suite_cleared: boolean;
  env_cleared: boolean;
  unknown_element_ids: string[];
}
export interface UiCaseImportPreviewOut {
  new_count: number;
  conflict_count: number;
  invalid_count: number;
  items: UiCaseImportPreviewItem[];
  notes: string[];
}
/** 提交回执（UiCaseImportCommitOut）。**没有 ok 这个键**：整批落库就是落库，任一条
 *  不合法时后端直接 422 且一条不写（schemas 注释原话）——摆个恒真的 ok 只会换来一条
 *  永远走不到的 `if (!out.ok)` 分支。 */
export interface UiCaseImportCommitOut {
  imported: number;
  case_ids: string[];
  names: string[];
  renamed: Record<string, string>[];
  cleared_modules: string[];
  cleared_suites: string[];
  cleared_envs: string[];
  notes: string[];
}

// ── P0-1 元素库导入导出（镜像上面 D679 那组，同「手写补形状」约定）────────────────
/** 导出回执（UiElementExportOut）：elements 是逐条只读快照（定位器逐字）。 */
export interface UiElementExportOut {
  elements: Record<string, unknown>[];
  exported: number;
  notes: string[];
}
/** 一条待导入元素（UiElementImportEntry）= 导出快照里**可写的子集**，逐字对齐。 */
export interface UiElementImportEntry {
  name: string;
  locator_type: string;
  locator: string;
  module_id?: string | null;
  comment?: string | null;
  project_public?: boolean;
}
/** 导入入参（UiElementImportIn）：预览与提交**同一份形状发两次**，两段不可能分叉。 */
export interface UiElementImportBody {
  project_id: string;
  elements: UiElementImportEntry[];
  module_id?: string | null;
  module_set?: boolean;
}
/** 预览的逐条判定（UiElementImportPreviewItem）。元素没有 invalid/issues（定位器词表
 *  在入口就挡了），所以比用例那组少 invalid/issues/warnings/unknown_element_ids。 */
export interface UiElementImportPreviewItem {
  index: number;
  name: string;
  target_name: string;
  exists: boolean;
  exists_recycled: boolean;
  module_cleared: boolean;
}
export interface UiElementImportPreviewOut {
  new_count: number;
  conflict_count: number;
  items: UiElementImportPreviewItem[];
  notes: string[];
}
/** 提交回执（UiElementImportCommitOut）。**没有 ok 这个键**：元素导入没有「文件不合法」
 *  整批拒绝分支（唯一入口是定位器词表，那是 422 不是逐条判定）。 */
export interface UiElementImportCommitOut {
  imported: number;
  element_ids: string[];
  names: string[];
  renamed: Record<string, string>[];
  cleared_modules: string[];
  notes: string[];
}

// ── 0134：元素操作日志 / 版本回滚 / 批量编辑复制 / Excel（手写镜像后端 schemas）──
export interface UiElementLogItem {
  id: string;
  element_id: string;
  version_no: number;
  action: string;
  snapshot: Record<string, unknown> | null;
  actor_id: string | null;
  actor_name: string | null;
  created_at: string | null;
}
export interface UiElementLogsOut { items: UiElementLogItem[]; total: number }
export interface UiExcelFileOut {
  filename: string;
  media_type: string;
  content: string;
  notes: string[];
}
export interface UiElementExcelPreviewItem {
  index: number;
  element_id: string | null;
  action: "update" | "create";
  name: string;
  target_name: string;
  changes: string[];
  issues: string[];
}
export interface UiElementExcelPreviewOut {
  total: number;
  update_count: number;
  create_count: number;
  invalid_count: number;
  items: UiElementExcelPreviewItem[];
  notes: string[];
}
export interface UiElementExcelCommitOut {
  updated: number;
  created: number;
  element_ids: string[];
  names: string[];
  notes: string[];
}

export const uiApi = {
  /** 0134：元素操作日志 + 版本快照（按版本号倒序）。 */
  elementLogs: (projectId: string, elementId: string) =>
    get<UiElementLogsOut>("/ui-elements/" + enc(elementId) + "/logs?" +
      qs({ project_id: projectId }), { silent: true }),

  /** 0134：回滚元素到指定版本快照（复用更新门：重名/引用硬拦）。 */
  restoreElementVersion: (projectId: string, elementId: string, versionNo: number) =>
    post<UiElementOut>("/ui-elements/" + enc(elementId) + "/restore-version",
      { project_id: projectId, version_no: versionNo }),

  /** 0134：批量编辑元素（定位类型/表达式/备注/模块/可见性；至少一个字段）。 */
  batchUpdateElements: (body: Record<string, unknown>) =>
    post<{ updated: number }>("/ui-elements/batch-update", body),

  /** 0134：批量复制元素（副本名服务端自动避让；三态落点 module_set）。 */
  batchCopyElements: (body: Record<string, unknown>) =>
    post<{ copied: number; element_ids: string[]; names: string[] }>(
      "/ui-elements/batch-copy", body),

  /** 0134：下载元素 Excel 模板（base64 xlsx）。 */
  elementExcelTemplate: (projectId: string) =>
    post<UiExcelFileOut>("/ui-elements/excel-template", { project_id: projectId }),

  /** 0134：导出元素 Excel（ids 省略 = 全量可见非回收）。 */
  exportElementsExcel: (projectId: string, elementIds?: string[]) =>
    post<UiExcelFileOut>("/ui-elements/excel-export",
      { project_id: projectId, ...(elementIds ? { element_ids: elementIds } : {}) }),

  /** 0134：Excel 导入预览（只读；逐行判定更新/新增与问题）。 */
  previewElementsExcel: (projectId: string, content: string, filename: string) =>
    post<UiElementExcelPreviewOut>("/ui-elements/excel-import-preview",
      { project_id: projectId, content, filename }),

  /** 0134：Excel 导入提交（有问题行整批 422，一条不写）。 */
  commitElementsExcel: (projectId: string, content: string, filename: string) =>
    post<UiElementExcelCommitOut>("/ui-elements/excel-import-commit",
      { project_id: projectId, content, filename }),

  /** 元素列表（recycled=true 只看回收站；used_by=未回收 UI 用例引用数，与删除拦截同源；
   *  页码模式带 current+size，与 cursor 互斥；
   *  updated_by_name 见上方 UiElementListRow 注释——回收站「删除人」列读它）。
   *  module_ids 是 list[str] 契约 = **重复 query 键**（module_ids=a&module_ids=b），不能走 qs()：
   *  qs 的 set(k, String(v)) 会把数组拼成 "a,b"，后端 list[str] 解成**一个**值 ["a,b"]——
   *  一个模块都匹配不上、列表直接空，而且不报错（静默错）。qs 是四个模块共用的，不动它；
   *  数组在这里单独 append（scene.ts 步5b 同法）。 */
  listElements: (q: ElementListInput) => {
    const { module_ids, ...scalars } = q;
    const sp = new URLSearchParams(qs(scalars));
    for (const id of module_ids ?? []) sp.append("module_ids", id);
    return get<Page<UiElementListRow>>("/ui-elements?" + sp.toString(), { silent: true });
  },

  /** 元素详情（回收站中的元素 404）。opts 透传给 client（silent：元素库落点横幅的
   *  存在性探针用它——探针失败由横幅自己按分支摊开说，不弹全局 toast）。 */
  getElement: (projectId: string, elementId: string, opts?: { silent?: boolean }) =>
    get<UiElementOut>("/ui-elements/" + enc(elementId) + "?project_id=" + enc(projectId), opts),

  /** 新建元素（同项目重名含回收站墓碑 → 409 name_exists；定位器类型限 5 种，R100/D2）。 */
  createElement: (body: UiElementCreateIn) => post<UiElementOut>("/ui-elements", body),

  /**
   * 改元素（改名/定位器/备注/移动模块，module_set=显式传 module_id 的声明位）。
   * 有引用时改 locator_type/locator → 409 referenced_by_case（details 同删除）。
   */
  updateElement: (elementId: string, body: UiElementUpdateBody) =>
    patch<UiElementOut>("/ui-elements/" + enc(elementId), body),

  /** 元素列表拖拽排序（2026-12-11）：ids 的先后即这些行的新顺序（只传本次可见的行）。 */
  sortElements: (body: { project_id: string; ids: string[] }) =>
    post<{ updated: number }>("/ui-elements/sort", body),

  /** 元素放入回收站（被未回收 UI 用例引用 → 409 referenced_by_case + details.cases，R106）。 */
  removeElement: (projectId: string, elementId: string) =>
    post<OkOut>("/ui-elements/" + enc(elementId) + "/delete", { project_id: projectId }),

  /** 从回收站恢复元素（同名被占 → 409 name_exists，不静默改名）。 */
  restoreElement: (projectId: string, elementId: string) =>
    post<UiElementOut>("/ui-elements/" + enc(elementId) + "/restore", { project_id: projectId }),

  /** 彻底删除回收站元素（confirm_name 逐字相等 + 引用同样硬拦，R53/R106）。 */
  purgeElement: (projectId: string, elementId: string, confirmName: string) =>
    post<OkOut>("/ui-elements/" + enc(elementId) + "/purge",
      { project_id: projectId, confirm_name: confirmName } satisfies UiElementPurgeBody),

  /**
   * D677 复制元素（副本带走定位器/备注/可见性，**不带** used_by——引用说的是源那一行）。
   *
   * body 由调用方拼（同 api.tsx 的 D670 复制先例：可选键要么带真值要么整键不发）。
   * 三态落点靠 `module_set` 声明位表达，理由见调用点 submitCopy 的注释：JSON 里 null
   * 只有一枚，「跟随源」已经占了 null，缺这一位时界面上的「未分类」物理上发不出去。
   * 权限位是 `ui:element:create`（后端 element_services.ui_element_copy 的 ctx.require），
   * 不是 update——复制造的是新资产，挂在 update 上会同时造出「看得见按钮点了 403」和
   * 「有创建位的人看不见按钮」两种错位。
   */
  copyElement: (elementId: string, body: Record<string, unknown>) =>
    post<UiElementOut>("/ui-elements/" + enc(elementId) + "/copy", body),

  /**
   * P0-1 导出元素为快照 JSON（读类动作，后端函数体零写库）。
   * `elementIds` 省略 = 项目内全部非回收**且对调用者可见**的元素，所以这一腿**整键不发**
   * 而不是发空数组——空数组会被读成「勾了 0 条」，与「没勾 = 全量」是两件事。
   * 条数只认回执里的 exported（服务端数出来的），界面不许拿本地行数冒充。
   */
  exportElements: (projectId: string, elementIds?: string[]) =>
    post<UiElementExportOut>("/ui-element-export",
      { project_id: projectId, ...(elementIds ? { element_ids: elementIds } : {}) }),

  /**
   * P0-1 元素导入第一步（只读预览）：把文件摊开逐条判定，**不合法也照样 200 摊开**。
   * 权限位是 `ui:element:create` 而不是 `:read`（吃一个导入文件本身就是打算建东西），
   * 所以这一刀与 commit 同位——否则会出现「能预览但不能导入」。
   */
  importElementsPreview: (body: UiElementImportBody) =>
    post<UiElementImportPreviewOut>("/ui-element-import-preview", body),

  /** P0-1 元素导入第二步（唯一写点，整批一事务）：撞名自动加后缀、模块不在本项目则清空，
   *  回包逐项点名。 */
  importElementsCommit: (body: UiElementImportBody) =>
    post<UiElementImportCommitOut>("/ui-element-import-commit", body),


  /** UI 用例列表（最近结果读冗余列，不 N+1 查 run_record；updated_by_name 同元素列表）。 */
  listCases: (q: CaseListInput) =>
    get<Page<UiCaseListRow>>("/ui-cases?" + qs(q), { silent: true }),

  /** D903：指令视图（同一批 ui_case 行按 steps 摊平的只读投影）——GET /ui-cases?view=command
   *  吃与场景视图同一条 WHERE（module/suite/filter/unfiled 逐字同轴），回执多带 case_total
   *  （本次筛选下的用例数，= 场景视图同筛选的 total）。 */
  listCaseCommands: (q: Omit<CaseListInput, "view">) =>
    get<UiCaseCommandPageOut>("/ui-cases?" + qs({ ...q, view: "command" }), { silent: true }),

  /** UI 用例详情（含 live issues：打开老用例就看得见校验问题，不必等保存 422）。
   *  G04：返回形状带场景字段叠加（后端 UiCaseOut 一直下发 browser/performance_mode/
   *  variables/suite_id/suite_name，生成物不知道——见 UiCaseSceneFields 注释）。 */
  getCase: (projectId: string, caseId: string) =>
    get<UiCaseDetailRow>("/ui-cases/" + enc(caseId) + "?project_id=" + enc(projectId)),

  /** 场景引用（用例详情「场景引用」块的只读事实）：GET /ui-case-references 按 case_id 查
   *  引用这条 UI 用例的未回收场景（含命中步骤 key）。无 scenario:read 时数量照报、
   *  明细隐瞒（details_hidden=true 且 items 空）——渲染端要区分「真没人引用」与
   *  「明细被隐藏」，不能并成一句「没有场景引用」，与 adbCaseDetail 的引用区同口径。 */
  references: (projectId: string, caseId: string) =>
    get<UiCaseReferencesOut>("/ui-case-references?" + qs({ project_id: projectId, case_id: caseId })),


  /** 新建用例（steps 过协议门 + 元素引用门，不过 → 422 details.issues，R104 无乐观锁）。 */
  createCase: (body: UiCaseCreateIn) => post<UiCaseOut>("/ui-cases", body),

  /** 改用例（PATCH 语义：steps 不传=不改，清空靠 steps_set=true 声明位，同 scenario）。 */
  updateCase: (caseId: string, body: UiCaseUpdateBody) =>
    patch<UiCaseOut>("/ui-cases/" + enc(caseId), body),

  /** UI 用例列表拖拽排序（2026-12-11）：ids 的先后即这些行的新顺序（只传本次可见的行）。 */
  sortCases: (body: { project_id: string; ids: string[] }) =>
    post<{ updated: number }>("/ui-cases/sort", body),

  /**
   * D678 复制单条 UI 用例（命令序列整条带走——UI 用例的 steps 就是它的全部内容，
   * 不带 steps 的「复制」连存都存不进来：空序列过不了协议门 empty_steps）。
   * body 由调用方拼，可选键的取舍同 copyElement（三态落点必须带 module_set）。
   * 权限位 `ui:case:create`（case_services.ui_case_copy 的 ctx.require）。
   */
  copyCase: (caseId: string, body: Record<string, unknown>) =>
    post<UiCaseOut>("/ui-cases/" + enc(caseId) + "/copy", body),

  /**
   * D678 批量复制 UI 用例（POST /ui-cases/batch-copy，全有或全无：任一条不存在/已回收
   * → 404 整批不动，与 batch-move 逐字同纪律）。
   * `name` **只在对恰好一条发起复制时才有意义**：勾多条还指定名字，副本之间会撞
   * uq_ui_case_project_name → 422，所以调用方在多选时整键不发（界面把输入框禁掉、
   * 这里再兜一道）。落点三态同 copyCase（module_set 声明位）。
   * 回执 `copied` 是真复制条数、`case_ids` 是**副本**的 id（不是源的）。
   * 权限位 `ui:case:create`。
   */
  batchCopyCases: (body: Record<string, unknown>) =>
    post<{ copied: number; case_ids: string[] }>("/ui-cases/batch-copy", body),

  /**
   * 缺口 P2「UI 批量编辑」：批量改列表级字段（优先级/启用/套件/环境）。
   * 全有或全无（任一条不存在/已回收 → 404 整批不动，同 batch-copy 纪律）。
   * 字段按需发：不传的键 = 不改；suite_set/env_set 声明位区分「不改」与「清空」。
   * 至少传一个字段，否则后端 422。回执 updated = 真实更新条数。
   * 权限位 ui:case:update。
   */
  batchUpdateCases: (body: Record<string, unknown>) =>
    post<{ updated: number }>("/ui-cases/batch-update", body),

  /**
   * 0134：当前页 UI 用例的「定时」批量投影（POST /ui-cases/schedule-batch）。
   * 只读投影，一页一次请求；subject_type=ui_case 在 schedule 白名单内，有定时即出数。
   */
  caseScheduleBatch: (projectId: string, caseIds: string[]) =>
    post<{ items: { case_id: string; schedule_total: number; schedule_enabled: number; cron: string | null }[] }>(
      "/ui-cases/schedule-batch", { project_id: projectId, case_ids: caseIds }),

  /**
   * D679 导出 UI 用例为快照 JSON（读类动作，后端函数体零写库）。
   * `caseIds` 省略 = 项目内全部非回收**且对调用者可见**的用例（后端 UiCaseExportIn 的
   * case_ids 缺省语义），所以这一腿**整键不发**而不是发空数组——空数组会被读成
   * 「勾了 0 条」，那句话与「没勾 = 全量」是不同的两件事。
   * 条数只认回执里的 exported（服务端数出来的），界面不许拿本地行数冒充。
   */
  exportCases: (projectId: string, caseIds?: string[]) =>
    post<UiCaseExportOut>("/ui-case-export",
      { project_id: projectId, ...(caseIds ? { case_ids: caseIds } : {}) }),

  /**
   * D679 导入第一步（只读预览）：把文件摊开逐条判定，**不合法也照样 200 摊开**
   * （预览存在的全部理由就是让人在点「导入」之前读到后果；同一份事实在提交那步才变 422）。
   * 权限位是 `ui:case:create` 而不是 `:read`（后端口径：吃一个导入文件本身就是打算建东西），
   * 所以这一刀与 commit 同位 —— 否则会出现「能预览但不能导入」。
   */
  importCasesPreview: (body: UiCaseImportBody) =>
    post<UiCaseImportPreviewOut>("/ui-case-import-preview", body),

  /** D679 导入第二步（唯一写点，整批一事务）：任一条不合法 → 422 且一条不写，
   *  details.items 是逐条明细（后端截前 50 条）。 */
  importCasesCommit: (body: UiCaseImportBody) =>
    post<UiCaseImportCommitOut>("/ui-case-import-commit", body),

  /**
   * 调试（trigger=debug，不落报告中心、不回写「最近结果」）。
   * 后端入参只有 {project_id, case_id}——**没有** ScenarioDebugIn 那样的 graph 字段，
   * 跑的是库里已保存的序列（1B「跑屏幕那份草稿」的语义在这里靠编辑页先代存草稿兑现，
   * 差异在界面上说出口；见 uiCaseDetail.tsx）。进程内真跑 Playwright，一次 5~15s。
   */
  debugCase: (projectId: string, caseId: string) =>
    post<UiDebugResult>("/ui-cases/" + enc(caseId) + "/debug", { project_id: projectId }),

  /**
   * 执行（P0-5，trigger=manual 投 worker 队列）：与 debugCase 是两条真不同的路——
   * 调试是进程内当场跑、不落报告；执行是投 worker 排队，回执只有 {run_id, status}，
   * 结果去运行记录看（/runs?run=<id> 深链）。broker 不可达时后端 503，client 已 toast。
   */
  runCase: (projectId: string, caseId: string) =>
    post<UiRunEnqueueOut>("/ui-cases/" + enc(caseId) + "/run",
      { project_id: projectId } satisfies UiCaseRunBody),

  /** UI 模块树（R45 同族：独立模块树；count 元素+用例合计，element_count/case_count 分开给）。 */
  moduleTree: (projectId: string, includeRecycled = false) =>
    get<{ tree: UiModuleNode[]; recycled: UiModuleNode[] }>(
      "/ui-modules?" + qs({ project_id: projectId, include_recycled: includeRecycled })),

  /** 0134：同级模块排序（ids 的先后即同一父级下兄弟节点的新顺序）。 */
  sortModules: (projectId: string, ids: string[]) =>
    post<{ updated: number }>("/ui-modules/sort", { project_id: projectId, ids }),
};
