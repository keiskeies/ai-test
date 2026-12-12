// 「查看引用」读面（F-10）：**前端并发编排既有端点**，不是一个端点。
//
// 原先这里打的是 `GET /references?object_type=&object_id=` —— 那个聚合端点**不存在，
// 且已裁定不建**（`docs/2026-12-12-ux-polish-dispatch.md` §附 A 裁定 1；实测清单
// `.superpowers/sdd/2026-12-12-ux-polish-plan/refs-endpoint-inventory.md`）。三条反证：
//   ① 各资产的反查面早就有了，而且各自 docstring 写明「HTTP 面为什么是单条而不是批量」
//      ——路由是注册表的投影（`core/service.py:262-270` 把 GET 的字段摊成 query），
//      再包一层聚合只会把「必填 list 的 GET」重踩一遍（`ui_test/case_services.py:1058-1070`）；
//   ② 计划轴的权限口径已定死（count 永远照报、明细按 `testplan:plan:read` 给不给），
//      聚合端点自带一套 `readable` 判定 = 两份真相；
//   ③ 计划 §4.6.1 那五个页签里「自动化用例」这一类对接口/场景用例是恒空的——
//      UI/ADB 用例的「自动化侧引用者」就是场景，由 `*-case-references` 回答。
//
// 代价与理由（裁定要求写在这里，别留给下一个人重新猜）：抽屉打开是 **N 条请求而不是 1 条**。
// N 的上界就是 2 —— 计划轴 + 场景轴各一发，编排表里每个 objectType 恰好两条
// （`AXIS_CALLS` 的注释解释为什么每个 objectType 恰好两条）。全部并发，不串行。
//
// 四轴之外的东西**这里没有**，也不许拿别的凑（裁定 2 节）：
//   · 缺陷轴：只有「缺陷 → 它关联的用例」`GET /defects/{id}/case-links`，
//     反方向（谁被缺陷挂着）全仓零 HTTP 端点 ⇒ 这一轮不画「缺陷」页签。
//   · 评审轴：`review/services.py` 没有任何 `*_references` 服务 ⇒ 同样不画。
//   · 接口**定义**：`PLAN_LINK_SUBJECT_TYPES` 里没有 `api_def`，计划轴答不出。
// ⇒ 计划 F-10 写的五类页签，今天只有「计划」与「场景」两类能用真实数据回答。
//   拿不到就不画页签；但**这一轴请求失败了必须说得出来**（见 `ReferenceGroup.failed`），
//   不许静默成「没有被任何对象引用」。
//
// 手写类型、不引 `schema.d.ts`：本刀 `gen:api` 禁跑（它会自起后端抢 :8321），而生成物
// 里的 GET 响应是裸 `{}`（返回标注不进 OpenAPI，`api/ui.ts` 头部同一 rationale）。
// 字段逐字核过后端源码，核不到的字段一个都不写（见下方每个类型的出处注释）。
import { get, post } from "./client";

/** 抽屉页签的轴。**只有这两条有 HTTP 反查面**（文件头裁定 2 节）：
 *  后端将来真开出缺陷/评审反查时，在这里加一条并在 `AXIS_CALLS` 挂上调用。
 *  抽屉侧的页签中文名与排序住在 `ui/ReferencesDrawer.tsx` 的 `KIND_TABS`。 */
export type ReferenceKind = "plan" | "scenario";

/** 编排支持的 `objectType` 词表 = 后端 `PLAN_LINK_SUBJECT_TYPES` 六值逐字
 *  （`backend/app/modules/testplan/schemas.py:275`；与 `shared/subjectVocab.contract.test.ts`
 *  的 A 簇同一权威，那个门读的是 `pages/planDetail/cells.tsx` 的 `LINK_TYPE_ORDER` 抄本，
 *  管不到本文件，所以这里的相等由 `references.test.ts` 读后端源码钉）。
 *  词表外的值**不发请求**：`plan_case_refs` 对词表外的 subject_type 走服务端 422
 *  （`testplan/services.py:1733-1741`，它刻意不回空桶），发出去只会拿回一句参数报错。 */
export const REFERENCE_OBJECT_TYPES = [
  "functional_case", "api_case", "scenario", "ui_case", "adb_case", "perf_case",
] as const;

export type ReferenceObjectType = (typeof REFERENCE_OBJECT_TYPES)[number];

export function isReferenceObjectType(v: string): v is ReferenceObjectType {
  return (REFERENCE_OBJECT_TYPES as readonly string[]).includes(v);
}

/** 一条引用者。字段 = 三条场景轴响应（`ScenarioRefItem` / `UiCaseReferencesOut.items` /
 *  `AdbScenarioRefItem`）与计划轴 `PlanRefItem` 的**交集再逐轴取真**：
 *  · `name` ← 场景轴的 `scenario_name` / 计划轴的 `plan_name`；
 *  · `step_keys` 只有场景轴有（命中步骤 key，计划轴给不了）⇒ 计划组里是空数组。
 *  计划 F-10 写的 `status` / `project_name` / `last_run` **三个端点都不返回**
 *  （`scenario/schemas.py:343-347`、`ui_test/schemas.py:644-648`、`testplan/schemas.py:390-392`
 *  逐字核对）⇒ 一个都不编，抽屉的列因此也跟着改（见 ReferencesDrawer 的 COLUMNS 注释）。 */
export interface ReferenceItem {
  id: string;
  name: string;
  step_keys: string[];
}

/** 一条轴的结果。四条句子互斥（没取到 / 取到但明细隐瞒 / 取到且可读），
 *  `fetched=false` 是本层新增的**第四态**（裁定 3）：它绝不能被画成「没有被任何对象引用」。 */
export interface ReferenceGroup {
  kind: ReferenceKind | string;
  /** 这一轴**取到了**（响应回来了，2xx）。false = 这一轴没取到：`total` / `items` 一律不可信。 */
  fetched: boolean;
  /** 明细可读性 = **该轴响应的 `details_hidden` 取反**（裁定 2：不在前端另判权限位，
   *  两份真相 = 事故）。轴上根本没有 `details_hidden` 字段时（`/scenario-references`）恒 true，
   *  理由见 `fetchScenarioAxis` 的注释。`fetched=false` 时恒 false（没拿到就谈不上读没读到）。 */
  readable: boolean;
  /** `total` 是不是后端真数。false 时抽屉**一个数字都不许画**（§13.0「拿不到总数不画数字」）——
   *  例如 UI/ADB 轴只有 `details_hidden` 而没有计数字段（`ui_test/schemas.py:651-653`）。 */
  total_known: boolean;
  /** 后端答的引用数。三种来源，**不许互相冒充**：后端给了计数（计划轴 `count`）；
   *  后端整份返回、由本层数出来（场景轴 `items.length`，依据见 fetchScenarioAxis 注释）；
   *  或者根本没有数可给 → `null`（此时 `total_known=false`，抽屉一个数字都不画）。
   *  刻意不塌成 0：把「不知道」画成 0，就是替用户下一个「没人引用它」的结论。 */
  total: number | null;
  /** `fetched=false` 的两种成因：`perm` = 这一轴的入口权限就没有（403）；
   *  `request` = 网络/服务异常。两句话不同：前者说缺哪个位，后者说去重试。 */
  failure?: "perm" | "request";
  /** 后端答的缺位名（`core/service.py:54-60` 塞进 `details.perm`，契约字段）。
   *  只有后端给了才有；取不到时文案不部位名（不编一个位名出来）。 */
  perm?: string;
  /** `readable=false` 或 `fetched=false` 时**没有** items：「没给」与「给了但为空」是两件事，
   *  不许用空数组冒充后者（抽屉也不许因为 `items` 缺失就报空态）。 */
  items?: ReferenceItem[];
}

export interface ReferencesOut {
  /** 只装**这次真的发起过**的轴（失败的轴也在里面，带 `fetched=false`）。
   *  「没有缺陷页签」由**编排表里根本不挂缺陷轴**保证，不靠抽屉过滤恒空组。 */
  groups: ReferenceGroup[];
  /** `objectType` 根本不在支持词表里（= 一条请求都没发，`groups` 必为空）。
   *  抽屉据此说「暂不支持查询这类对象的引用」，而**不能**说「没有被任何对象引用」——
   *  前者是我们的能力边界，后者是对这批数据的断言，我们没资格下。 */
  unsupported?: boolean;
}

/** 403 家族：`ctx.require` 缺位抛 `insufficient_permission`（`core/service.py:54-60`，
 *  位名在 `details.perm`），`ensure_project_access` 非成员抛 `forbidden`（`:394-401`，无位名）。
 *  两者都是「这一轴你进不来」，不是「服务炸了」——文案必须分开（§13.0：
 *  「加载失败」和「没权限」是两句不同的话）。用 `status` 而不是只认 code：code 是信封字段，
 *  网关改写信封时状态码还在。 */
function isForbidden(e: unknown): boolean {
  const st = (e as { status?: number }).status;
  return st === 403;
}

/** 后端信封里契约化的缺位名（`details.perm`）；没有就返回 undefined，不猜。 */
function permOf(e: unknown): string | undefined {
  const p = (e as { details?: { perm?: unknown } }).details?.perm;
  return typeof p === "string" && p ? p : undefined;
}

function failedGroup(kind: string, e: unknown): ReferenceGroup {
  return {
    kind, fetched: false, readable: false, total_known: false, total: null,
    failure: isForbidden(e) ? "perm" : "request",
    perm: isForbidden(e) ? permOf(e) : undefined,
  };
}

/** 后端 `PlanCaseRefsOut` 的**只读镜像**（`testplan/schemas.py:390-405`）。
 *  为什么不引 `schema.d.ts`：生成物里没有这个端点（`grep -c "plan-case-refs"
 *  src/api/schema.d.ts` 实测 0 —— 它是 S-9 本轮才从 `http=None` 开出来的，而 gen:api
 *  本刀禁跑：它会自起后端抢 :8321 的业主 demo）。字段与后端逐字一致，但**没有编译期护栏**，
 *  所以这是一份长期镜像而非待合流的临时补键（同 `api/plan.ts` 对 PlanReportListRowOut 的处置）。 */
interface PlanRefItemLike { plan_id: string; plan_name: string }
interface PlanRefGroupLike { subject_id: string; count: number; plans?: PlanRefItemLike[] | null }
interface PlanCaseRefsLike { groups?: PlanRefGroupLike[] | null; details_hidden?: boolean | null }

/** 三条场景轴响应的公共形状：三个模型的 items 元素**字段逐字相同**
 *  （`ScenarioReferenceItem` = `ScenarioRefItem` = `AdbScenarioRefItem`，
 *  见 `scenario/schemas.py:343-347`、`ui_test/schemas.py:644-648`、`adb_test/schemas.py:724-728`：
 *  都是 `{scenario_id, scenario_name, step_keys}`，`sort` 标了 `exclude=True` 不进 JSON）。
 *  `details_hidden` 只有 UI/ADB 两条有（`ui_test/schemas.py:651-653`）；
 *  `/scenario-references` 的 `ScenarioReferencesOut`（`scenario/schemas.py:350-351`）**没有**它——
 *  那条端点缺 `scenario:read` 时整请求 403（`scenario/services.py:1071` 的 `ctx.require`），
 *  不做「数量照报、明细隐瞒」，所以这里读不到该字段就等于 false（见 `fetchScenarioAxis`）。 */
interface ScenarioRefsLike {
  items?: Array<{ scenario_id: string; scenario_name: string; step_keys?: string[] | null }> | null;
  details_hidden?: boolean | null;
}

/** 计划轴：`POST /plan-case-refs`（`testplan/services.py:1704-1746`）。
 *  口径（同文件 docstring 原文）：**count 永远照报，明细按 `testplan:plan:read` 决定给不给**，
 *  且只数**未归档**计划（归档是终态、不再执行，不构成悬空引用）。路由 `dynamic_perm=True`
 *  （`:1722`）⇒ 项目成员就能拿到 count，正常不会 403；真 403 只有「连项目成员都不是」
 *  （`ensure_project_access`，`core/service.py:394-401`）。
 *  入参是批量口径（`subject_ids`），抽屉一次只问一个对象 ⇒ 传单元素数组：
 *  不为「只查一个」另开端点，也不在前端拆成 N 次。 */
async function fetchPlanAxis(objectType: ReferenceObjectType, objectId: string, projectId: string): Promise<ReferenceGroup> {
  const out = await post<PlanCaseRefsLike>("/plan-case-refs",
    { project_id: projectId, subject_type: objectType, subject_ids: [objectId] },
    // silent：错误态归抽屉画。全局 toast 会把「哪一轴失败了」说成两条互相打架的话。
    { silent: true });
  // 后端「有引用才成组」（`services.py:1794` 的 `if plans`），所以**认不到这个对象的组**
  // 与「组在但 count=0」是同一句真话：没被任何未归档计划挂着 ⇒ total=0（后端答的零，不是猜的）。
  const g = (out?.groups ?? []).find((x) => x?.subject_id === objectId);
  const plans = g?.plans ?? [];
  // details_hidden 是**整响应级**的（PlanCaseRefsOut 上），不是每组一个。
  const hidden = out?.details_hidden === true;
  return {
    kind: "plan", fetched: true,
    // 裁定 2 的字面执行：readable 只由 details_hidden 取反，前端不另判权限位。
    readable: !hidden,
    // count 永远照报（`services.py:1789-1791` 的理由：拦不拦由数据决定，不由查看权限决定）
    // ⇒ 这一轴被隐瞒时**只有名字**看不见，数字仍是后端真数。
    total_known: true,
    total: g?.count ?? 0,
    items: hidden ? undefined : plans.map((p) => ({ id: p.plan_id, name: p.plan_name, step_keys: [] })),
  };
}

/** objectType → 场景轴走哪条端点、引用它的步骤按哪个 query 参数命中。
 *  **表里没有 = 这一轴对这类对象没有反查面**（不画页签，不画恒空页签）：
 *  · `functional_case` / `perf_case` 不在表里 —— 场景步骤的 kind 白名单是
 *    `graph.py:49 REF_KINDS = {"api_case","ui_case","adb_case"}` + `:50 SCENARIO_KIND`，
 *    `_ref_hit`（`scenario/services.py:1045-1058`）只认这四种，功能用例/压测用例
 *    **物理上没法被场景步骤引用**，发出去恒回空 —— 恒空页签就是假话。
 *  · `scenario` 走 `sub_scenario_id` 而**不是** `case_id`：`_ref_hit` 按 kind 分桶，
 *    `scenario` 类型的 ref 只在 `hit_sub_ids` 桶里比（`:1053-1054`），
 *    拿 case_id 去查一个场景必然恒不命中（那是个会骗人放心删的假空态）。 */
const SCENARIO_AXIS_ENDPOINT: Partial<Record<ReferenceObjectType, { path: string; idParam: "case_id" | "sub_scenario_id" }>> = {
  api_case: { path: "/scenario-references", idParam: "case_id" },
  scenario: { path: "/scenario-references", idParam: "sub_scenario_id" },
  ui_case: { path: "/ui-case-references", idParam: "case_id" },
  adb_case: { path: "/adb-case-references", idParam: "case_id" },
};

/** 场景轴：三条 GET 单条反查（`ui_test/case_services.py:1055-1076`、
 *  `adb_test/case_services.py:536-556`、`scenario/services.py:1062-1111`）。
 *  为什么是三条 GET 而不是一条批量：这三处 docstring 各自写了同一个实测坑 ——
 *  路由是注册表投影，GET 的字段摊成 query，而 FastAPI 把**必填 list** 当 body，
 *  写成 `case_ids=[...]` 会得到一条「存在但永远 422」的路由
 *  （`ui_test/case_services.py:1063-1070`；投影代码在 `core/service.py:556-592`）。
 *  批量版（`ui_case_refs` / `adb_case_refs` / `scenario_case_refs`）都是 `http=None`
 *  的删除保护内部件，**不许从前端调**。
 *  `readable` 的推导统一成一句「响应没有 details_hidden 或它不是 true」：UI/ADB 给不了明细时
 *  会置 true，`/scenario-references` 根本没这个字段（它走 403），读不到 → 恒可读，
 *  这不是放宽 —— 那条端点能返回 items 就说明权限门已经过了（`ctx.require("scenario:read")`）。 */
async function fetchScenarioAxis(objectType: ReferenceObjectType, objectId: string, projectId: string): Promise<ReferenceGroup> {
  const ep = SCENARIO_AXIS_ENDPOINT[objectType];
  // 调用方（AXES.appliesTo）已保证这里取得到；取不到属于编排表写错，抛出去由轴包装成「没取到」，
  // 而不是静默回一个空组——空组会被画成「没有场景引用」。
  if (!ep) throw new Error("references: 编排表与端点表不一致，objectType=" + objectType);
  const q = new URLSearchParams({ project_id: projectId, [ep.idParam]: objectId });
  const out = await get<ScenarioRefsLike>(ep.path + "?" + q.toString(), { silent: true });
  const hidden = out?.details_hidden === true;
  const items = (out?.items ?? []).map((s) => ({
    id: s.scenario_id, name: s.scenario_name, step_keys: s.step_keys ?? [],
  }));
  return {
    kind: "scenario", fetched: true, readable: !hidden,
    // 数字从哪来：三条端点都**没有分页**（入参模型里没有 current/size ——
    // `scenario/schemas.py:333-340`、`ui_test/schemas.py:630-641`、`adb_test/schemas.py:716-721`），
    // `_scan_refs` 一趟扫完全项目未回收场景后整份返回，所以 items 是全量而不是某一页
    // ⇒ items.length 就是这一轴的完整引用数。
    // 但 UI/ADB 轴**明细被隐瞒时 items 是空的**，此时后端一个数字都没给
    // （单条查询的响应体里没有 count 字段，只有内部批量件 `UiCaseRefGroup.count` 才有）
    // ⇒ total=null：拿不到总数不画数字（§4），更不许画 0。
    total_known: !hidden,
    total: hidden ? null : items.length,
    items: hidden ? undefined : items,
  };
}

/** **轴表**：一条 = 抽屉里的一页 = 一次请求。加一条轴 = 往这里加一项，
 *  `fetchReferences` 与抽屉都不用改（抽屉的页签序在 `KIND_TABS`）。
 *  `appliesTo` 为空数组 = 这类对象完全没有这一轴 ⇒ 不发请求、不画页签。
 *
 *  **故意不在表里的两条轴**（不是忘了，是后端没有 HTTP 反查面；缺了端点就在表里加一行）：
 *  · `defect`（缺陷）——「用例 → 哪些缺陷挂着它」全仓零端点，只有反方向的
 *    `GET /defects/{id}/case-links`（`defect/services.py:905`）与缺陷列表行上的
 *    `link_count`（只给数不给明细）。业主已另派后端车道补
 *    `GET /defect-case-references?project_id=&case_type=&case_id=`，落盘后按
 *    `plan_case_refs` 的同一口径（count 照报 + `details_hidden`）在这里挂上。
 *  · `review`（评审）——`case_review_case(review_id, case_id)` 表在（`review/models.py:70`），
 *    但 `review/services.py` 没有任何 `*_references` 服务。同样已在派发的后端端点：
 *    `GET /review-case-references?project_id=&case_id=`。
 *  在那两条端点存在之前**不 stub、不占位、不渲染空页签**：缺席就说不出口，画出来才是撒谎。 */
const AXES: Array<{
  kind: ReferenceKind;
  /** 哪些 objectType 有这一轴（空 = 一个都没有 ⇒ 整个抽屉没有页签）。 */
  appliesTo: readonly ReferenceObjectType[];
  fetch: (objectType: ReferenceObjectType, objectId: string, projectId: string) => Promise<ReferenceGroup>;
}> = [
  {
    // 六类对象都能挂进计划（PLAN_LINK_SUBJECT_TYPES 就是这六个），所以计划轴全适用。
    kind: "plan", appliesTo: REFERENCE_OBJECT_TYPES, fetch: fetchPlanAxis,
  },
  {
    // 只有 SCENARIO_AXIS_ENDPOINT 里那四类有场景轴。
    kind: "scenario", appliesTo: Object.keys(SCENARIO_AXIS_ENDPOINT) as ReferenceObjectType[],
    fetch: fetchScenarioAxis,
  },
];

export interface FetchReferencesOptions {
  /** 静默注入点，只给单测用：把 fetch 边界换成桩。生产调用一律不传。
   *  （不为可测性抽 DI 容器 —— 编排层的可观察面就是它发出去的 URL 与它归一的形状。） */
  request?: never;
}

/**
 * 拉某对象的引用：并发打轴表，**每轴自己落成一个 group**，单轴失败不把整个抽屉拖成 error
 * （裁定 3）。失败的那一轴仍进 `groups`，带 `fetched=false` —— 它必须由抽屉说成
 * 「这一轴没取到」，绝不允许静默变成「没有被任何对象引用」。
 *
 * `projectId` 是必填：这六条端点全部按项目查（每条 In 模型的第一个字段都是 project_id），
 * 没有它就无从拼请求；抽屉的调用方从项目上下文取（本层不猜「当前项目」）。
 *
 * `objectType` 不在 `REFERENCE_OBJECT_TYPES` 里 ⇒ **一条请求都不发**，回
 * `{groups: [], unsupported: true}`：后端对词表外的 subject_type 是 422
 * （`testplan/services.py:1733-1741`），发出去只会把一句参数报错画进界面。
 */
export async function fetchReferences(
  objectType: string, objectId: string, projectId: string,
): Promise<ReferencesOut> {
  if (!isReferenceObjectType(objectType)) return { groups: [], unsupported: true };
  const applicable = AXES.filter((a) => a.appliesTo.includes(objectType));
  const settled = await Promise.allSettled(
    applicable.map((a) => a.fetch(objectType, objectId, projectId)),
  );
  const groups = settled.map((r, i) => (r.status === "fulfilled" ? r.value : failedGroup(applicable[i].kind, r.reason)));
  // 轴表为空（词表内的值但没有任何适用轴）在当前数据下不会发生：计划轴适用于全部六类。
  return { groups };
}


