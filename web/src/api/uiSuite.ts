// G04「UI 自动化场景层」客户端：执行套件（ui-suites）CRUD + 回收站 + 用例场景字段。
// 后端全部住 backend/app/modules/ui_test/suite_services.py / case_services.py（0094）。
//
// 手写镜像约定（与本仓 api/ui.ts、adb.ts、scene.ts 同一口径）：生成物 schema.d.ts 是
// gen:api 产物、本刀禁跑（gen 会自起后端抢 8321 的业主 demo），Suite 系类型生成物里
// **根本还没有**（UiSuite* 零命中），所以整组手写；字段名与后端 schemas.py 逐字一致，
// 下次整份重画 OpenAPI 时合流不漂移。用例的场景四字段（browser/performance_mode/
// variables/suite_id）同样不在生成物的 UiCaseOut / ui_case_update_body 里——这里以
// 交叉类型叠加（adb.ts 的 overlay 先例）。
import { get, patch, post } from "./client";

// ── 浏览器词表（执行器真相，不是前端自选清单）──────────────────────────
// 后端 schemas.BROWSER_VALUES（schemas.py:29）逐字对齐：chromium = 内置引擎（channel 空串），
// chrome/msedge = 系统已装浏览器的 channel。执行器只会启动 Chromium 内核——**永远不许**
// 在这里长出 firefox/safari 选项（产品裁定 2）。None/null = 跟随系统默认
// （settings.ui_browser_channel），不是「没有浏览器」。
export const BROWSER_VALUES = ["chromium", "chrome", "msedge"] as const;
export type BrowserChoice = (typeof BROWSER_VALUES)[number];

/** 下拉的展示名（值是词表原值；「跟随系统默认」在组件里以 null 落库，不在这里）。 */
export const BROWSER_LABELS: Record<BrowserChoice, string> = {
  chromium: "Chromium（内置）",
  chrome: "Chrome",
  msedge: "Microsoft Edge",
};

/** 场景变量名门（与后端 shared/vars.py 的 ${变量} 词法逐字一致：非数字开头、
 *  字母/数字/下划线）。写错的名字执行期解析不出值，保存时先在前端拦住。 */
export const VAR_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

// ── 套件（UiSuiteOut / UiSuiteListOut / UiSuitePurgeOut，schemas.py:149-176）──
export interface UiSuiteRow {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  sort: number;
  status: string; // normal | recycled
  /** 组内**未回收**用例数，与 GET /ui-cases?suite_id= 同一口径（后端注释原话）。 */
  case_count: number;
  created_by: string | null;
  updated_by: string | null;
  /**
   * `updated_by` 的人名形态，仅回收站「删除人」列消费（与 UiElementRow / UiCaseRow 同口径）。
   * 查不到 = null，前端画「—」；**永远不许**退化成渲染 `updated_by`（那是 UUID）。
   * 语义随视图变：回收站里是删除人，正常行是最后编辑人——所以列只在回收站出现。
   */
  updated_by_name: string | null;
  created_at: string | null;
  updated_at: string | null;
}

export interface UiSuiteListOut {
  items: UiSuiteRow[];
  /** 仅 include_recycled=true 时非空：回收站是**附加数组**，不是视图切换（后端注释）。 */
  recycled: UiSuiteRow[];
}

/** purge 回执：detached_cases = 被摘掉 suite_id 的用例数——提示「N 条用例回到未编组」用它。 */
export interface UiSuitePurgeOut {
  ok: boolean;
  purged_suites: number;
  detached_cases: number;
}

export interface UiSuiteCreateBody {
  project_id: string;
  name: string;
  description?: string | null;
  sort?: number;
}

/** PATCH 语义：None/缺省 = 不改；description_set=true 才允许把描述清空（同 steps_set 手法）。 */
export interface UiSuiteUpdateBody {
  project_id: string;
  name?: string | null;
  description?: string | null;
  description_set?: boolean;
  sort?: number;
}

// ── 用例场景字段（UiCaseUpdateIn 的场景半边 + UiCaseOut 的 0094 字段）────────
/** 场景四字段在 ui_case_update_body（生成物，无这些键）之上的手写叠加。 */
export interface UiCaseScenePatch {
  project_id: string;
  case_id: string;
  browser?: string | null;
  browser_set?: boolean;
  performance_mode?: boolean;
  /** null + variables_set=true = 显式清回「从未配置」；{} = 配置过又清空。 */
  variables?: Record<string, string> | null;
  variables_set?: boolean;
  suite_id?: string | null;
  suite_set?: boolean;
}

/** 用例上场景字段的「当前状态」快照：编辑器的基线与草稿共用同一形状。 */
export interface CaseSceneState {
  /** null = 跟随系统默认（执行器读 settings.ui_browser_channel）。 */
  browser: BrowserChoice | null;
  performance_mode: boolean;
  /** null = 从未配置；{} = 配置过且清空——两态必须一路保持可分辨（产品裁定 3）。 */
  variables: Record<string, string> | null;
  /** null = 未编组。 */
  suite_id: string | null;
}

export const DEFAULT_SCENE_STATE: CaseSceneState = {
  browser: null, performance_mode: false, variables: null, suite_id: null,
};

const sameVars = (a: Record<string, string> | null, b: Record<string, string> | null): boolean => {
  if (a === null || b === null) return a === b; // null vs {} 不相等：两态的差就在这
  const ka = Object.keys(a); const kb = Object.keys(b);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && a[k] === b[k]);
};

/**
 * 草稿 vs 基线 → 最小 PATCH body；没有任何变化返回 null（不发请求）。
 * 「没动的字段不出现」是硬约束：steps 半边住在另一个编辑器里，误带声明位会写出半谎话。
 * browser 词表合法性由调用方保证（组件里只可能从 BROWSER_LABELS 选出来）。
 */
export function diffScenePatch(base: CaseSceneState, next: CaseSceneState): Omit<UiCaseScenePatch, "project_id" | "case_id"> | null {
  const out: Omit<UiCaseScenePatch, "project_id" | "case_id"> = {};
  let touched = false;
  if (base.browser !== next.browser) {
    // 后端 case_services.py:553 是 `if payload.browser_set:` ——声明位门住**一切** browser
    // 写入（赋值与清空都要带 true），不带就是「请求收了、字段没动」的静默丢弃。
    // null = 跟随系统默认（执行器读 settings.ui_browser_channel），不是「无浏览器」。
    out.browser = next.browser;
    out.browser_set = true;
    touched = true;
  }
  if (base.performance_mode !== next.performance_mode) {
    out.performance_mode = next.performance_mode;
    touched = true;
  }
  if (!sameVars(base.variables, next.variables)) {
    out.variables = next.variables;
    out.variables_set = true; // {} / null / 有值 map 都要显式声明：PATCH 里缺省是不改
    touched = true;
  }
  if (base.suite_id !== next.suite_id) {
    out.suite_id = next.suite_id; // null = 移出套件（端点语义就是移动）
    out.suite_set = true;
    touched = true;
  }
  return touched ? out : null;
}

/** 批量编组回执。 */
export interface UiCaseBatchSuiteOut {
  moved: number;
}

// ── 套件执行（UiSuiteRunIn / UiSuiteRunOut / UiSuiteRunFailed，G04 ③）─────────
/** 回执里一条没投递成功的用例：code/message 是后端 ApiError 的原话，界面逐条列出不汇总。 */
export interface UiSuiteRunFailed {
  case_id: string;
  code: string;
  message: string;
}

/**
 * 「执行这组」的回执。产品模型（裁定见 ledger §L28/§L31）：**投 N 条独立 run**，
 * 每条一份执行记录——run_record 没有 batch/group 列，这里也就没有任何"聚合数"可报。
 * enqueued 恒等于 run_ids.length（后端同一条 stmt 现查名单，两处不是一个数就是谎话），
 * 所以界面只报一个数，**不许**再造 "runnable/共 N" 这类第二数字。
 * env_id 缺省 = 每条用例各用自己保存的环境（组是编组单位，不是配置单位）。
 */
export interface UiSuiteRunOut {
  ok: boolean;
  enqueued: number;
  run_ids: string[];
  failed: UiSuiteRunFailed[];
  suite_id: string;
  suite_name: string;
  /** L-1「去看这批结果」的水位线：这批 run 里最早那条的出生时刻（naive UTC ISO），
   *  直接当 UI 报告列表的 since 用。由后端算不是客户端取当下：客户端取就要赌两端时钟
   *  同步，偏几分钟就会「落到一张不含自己刚跑那批的列表」。enqueued=0 → null。 */
  enqueued_from: string | null;
}

const enc = encodeURIComponent;

function qs(o: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  return q.toString();
}

export const uiSuiteApi = {
  /** 套件列表（include_recycled 恒由调用方给；页面默认 true——回收站是附加数组，
   *  一次请求拿两摞，与模块树 tree/recycled 同形。silent：取数失败由页面摊开说）。 */
  list: (projectId: string, includeRecycled = false) =>
    get<UiSuiteListOut>("/ui-suites?" + qs({ project_id: projectId, include_recycled: includeRecycled }), { silent: true }),

  /** 新建套件（201；同项目重名含回收站墓碑 → 409，不静默改名）。 */
  create: (body: UiSuiteCreateBody) => post<UiSuiteRow>("/ui-suites", body),

  /** 改名/描述/排序（PATCH：缺省不改，description_set=true 才清空描述）。 */
  update: (suiteId: string, body: UiSuiteUpdateBody) =>
    patch<UiSuiteRow>("/ui-suites/" + enc(suiteId), body),

  /** 套件列表拖拽排序（2026-12-11）：ids 的先后即这些行的新顺序（只传本次可见的行）。 */
  sort: (body: { project_id: string; ids: string[] }) =>
    post<{ updated: number }>("/ui-suites/sort", body),

  /** 放入回收站（容器专属：组内用例一条都不动——容器回收 ≠ 用例回收）。 */
  remove: (projectId: string, suiteId: string) =>
    post<{ ok: boolean }>("/ui-suites/" + enc(suiteId) + "/delete", { project_id: projectId }),

  /** 恢复（回收期间名字被占 → 409 conflict，不静默改名）。 */
  restore: (projectId: string, suiteId: string) =>
    post<{ ok: boolean }>("/ui-suites/" + enc(suiteId) + "/restore", { project_id: projectId }),

  /** 彻底删除（仅回收站 + confirm_name 逐字相等，409 双闸门在后端；
   *  组内用例不陪葬，只摘 suite_id，条数在回执 detached_cases 里）。 */
  purge: (projectId: string, suiteId: string, confirmName: string) =>
    post<UiSuitePurgeOut>("/ui-suites/" + enc(suiteId) + "/purge",
      { project_id: projectId, suite_id: suiteId, confirm_name: confirmName }),

  /** 批量移入/移出套件（suite_id=null = 回到未编组；全有或全无，上限 500）。 */
  batchSuite: (projectId: string, caseIds: string[], suiteId: string | null) =>
    post<UiCaseBatchSuiteOut>("/ui-cases/batch-suite",
      { project_id: projectId, case_ids: caseIds, suite_id: suiteId }),

  /**
   * 执行这组（G04 ③）：按下这一刻现查组内可见用例，逐条投独立 run。
   * 权限是 `ui:case:run`（不是 ui:suite:*）——跑的是用例，套件的位只够编组。
   * envId 缺省 = 每条用自己保存的环境；传了就是整批统一覆盖。
   */
  run: (suiteId: string, body: { project_id: string; suite_id: string; env_id?: string | null }) =>
    post<UiSuiteRunOut>("/ui-suites/" + enc(suiteId) + "/run", body),

  /** 用例场景字段 PATCH（组件保存走这条；请求体由 diffScenePatch 生成，
   *  没改动时组件根本不调这里）。 */
  patchCaseScene: (body: UiCaseScenePatch) =>
    patch<unknown>("/ui-cases/" + enc(body.case_id), body),
};
