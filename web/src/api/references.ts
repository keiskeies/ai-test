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
// 代价与理由（裁定要求写在这里，别留给下一个人重新猜）：抽屉打开是 **N 条请求而不是 1 条**，
// 而且 N 按 objectType 变（不是恒定值 —— 挂不上一根轴就不发那一发，恒空页签就是假话）。
// **实测请求数表**（`references.test.ts` 的「每类对象开一次抽屉发几发」逐字钉这张表，
// 每格的依据是 `AXES` 里那条轴的 `appliesTo`）：
//   api_case / scenario / ui_case / adb_case → 3 发（计划 + 场景 + 缺陷）
//   functional_case → 3 发（计划 + 缺陷 + 评审）
//   perf_case → 1 发（只有计划：场景步骤引用不到它，缺陷也挂不上它）
// ⇒ N 的上界从 2 抬到 3。全部并发，不串行。
//
// 轴表之外的东西**这里没有**，也不许拿别的凑（裁定 2 节，2026-12-13 复核过一遍）：
//   · 接口**定义**：`PLAN_LINK_SUBJECT_TYPES` 里没有 `api_def`，计划轴答不出；缺陷关联表的
//     case_type 词表里也没有它（`defect/models.py:70 DEFECT_CASE_TYPES`）⇒ 这类对象四条轴
//     一条都挂不上，`fetchReferences` 一条请求都不发，抽屉说「暂不支持」。
//   · 压测用例为什么没有缺陷轴、为什么只有功能用例有评审轴：逐条依据写在 `AXES` 的注释里。
// ⇒ 计划 F-10 写的五类页签，今天有**四类**能用真实数据回答（计划 / 场景 / 缺陷 / 评审）：
//   缺陷轴与评审轴的后端反查端点已落地（`GET /defect-case-references`、
//   `GET /review-case-references`），本文件从「只挂两轴」变成挂四根轴、按对象发 1–3 发。
//   拿不到就不画页签；但**这一轴请求失败了必须说得出来**（见 `ReferenceGroup.failed`），
//   不许静默成「没有被任何对象引用」。
//
// 手写类型、不引 `schema.d.ts`：本刀 `gen:api` 禁跑（它会自起后端抢 :8321），而生成物
// 里的 GET 响应是裸 `{}`（返回标注不进 OpenAPI，`api/ui.ts` 头部同一 rationale）。
// 字段逐字核过后端源码，核不到的字段一个都不写（见下方每个类型的出处注释）。
import { get, post } from "./client";

/** 抽屉页签的轴。**四条都有 HTTP 反查面**（各自端点在 `AXES` 与下方各自的 fetch 上）：
 *  挂不挂某一轴由 `AXES[i].appliesTo` 按 objectType 决定，不是由这里决定。
 *  抽屉侧的页签中文名与排序住在 `ui/ReferencesDrawer.tsx` 的 `KIND_TABS`。 */
export type ReferenceKind = "plan" | "scenario" | "defect" | "review";

/** 编排支持的 `objectType` 词表 = 后端 `PLAN_LINK_SUBJECT_TYPES` 六值逐字
 *  （`backend/app/modules/testplan/schemas.py:275`；与 `shared/subjectVocab.contract.test.ts`
 *  的 A 簇同一权威，那个门读的是 `pages/planDetail/cells.tsx` 的 `LINK_TYPE_ORDER` 抄本，
 *  管不到本文件，所以这里的相等由 `references.test.ts` 读后端源码钉）。
 *  词表外的值**不发请求**：`plan_case_refs` 对词表外的 subject_type 走服务端 422
 *  （`testplan/services.py:1733-1741`，它刻意不回空桶），发出去只会拿回一句参数报错。 */
export const REFERENCE_OBJECT_TYPES = [
  "functional_case", "api_case", "scenario", "ui_case", "ui_scenario", "adb_case", "perf_case",
] as const;

export type ReferenceObjectType = (typeof REFERENCE_OBJECT_TYPES)[number];

export function isReferenceObjectType(v: string): v is ReferenceObjectType {
  return (REFERENCE_OBJECT_TYPES as readonly string[]).includes(v);
}

/** 一条引用者。前三个字段 = 四条轴响应的**交集再逐轴取真**：
 *  · `name` ← 场景轴的 `scenario_name` / 计划轴的 `plan_name` / 缺陷轴的 `title` / 评审轴的 `name`；
 *  · `step_keys` **只有场景轴的响应体里有**（命中步骤 key）—— 见下面字段自己的注释。
 *  计划 F-10 写的 `status` / `project_name` / `last_run` 里 **`project_name` 与 `last_run` 四条端点
 *  都不返回**（`scenario/schemas.py:343-347`、`ui_test/schemas.py:644-648`、`testplan/schemas.py:390-392`
 *  逐字核对）⇒ 一个都不编；`status` 今天有了，但**只有缺陷轴给**，所以它住在下面的 `extra` 里，
 *  不在这里当公共字段（当公共字段就是让另外三轴冒充它有值）。抽屉的列因此也跟着改。 */
export interface ReferenceItem {
  id: string;
  name: string;
  /** 「命中步骤」这一列**有没有**，取决于这一轴的响应体里有没有 `step_keys` 这一项：
   *  · 场景轴有（`ScenarioRefItem.step_keys`，`scenario/schemas.py:343-347`）⇒ 有值，空数组是
   *    「命中了但没记到节点」，仍属于「有这一列」；
   *  · 缺陷/评审轴**没有**（`DefectCaseRefItem` / `ReviewCaseRefItem` 逐字核对，见 `extra` 的出处）
   *    ⇒ 这里**也不写这个键**。补一个 `[]` 会把「没有这一列」冒充成「有这一列、每行零步」，
   *    抽屉于是每行画一个 `NO_DATA`（`-`）—— 那正是本刀要治的假信息，所以抽屉按「这一轴有没有项带这个键」
   *    决定画不画（判据在 `ui/ReferencesDrawer.tsx` 的 `columnsFor`），而不是按 kind 硬编码；
   *  · 计划轴同样没有这一项，但它**今天就画着 `NO_DATA`**，那句已被既有测试与 `planReportRow`
   *    一类的口径钉住 ⇒ 归一时照旧补 `[]` 让列留在原处（改它属另一刀，本刀不动）。 */
  step_keys?: string[];
  /** **这一轴响应里比公共三字段多出来的那些字段**，按后端原名摊进来（不二次加工、不改名、
   *  不填假值）。有值且抽屉知道怎么画的只有两处：缺陷轴的 `status`（`DefectCaseRefItem`，
   *  `defect/schemas.py:465-478`）与评审轴的 `result`（`ReviewCaseRefItem`，
   *  `review/schemas.py:467-483`）—— 两轴的 `num` 也在这里，但**不画**：「打开」指向的详情页
   *  头部已经印着同一个数，抽屉再占一列是重复而不是信息。
   *  写成 `unknown` 而不是 `string`：这一层不解释它的含义（缺陷轴那个是工作流码值、
   *  评审轴那个是结论码值，两张不同的词表），翻译住在抽屉、各查各的现成词表。 */
  extra?: Record<string, unknown>;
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

/** 缺陷轴适用的 objectType = 后端 `DEFECT_CASE_TYPES` 五值逐字
 *  （`backend/app/modules/defect/models.py:70`；同一行也是入参 pattern 的唯一来源，
 *  `defect/schemas.py:31` 由它拼 `_CASE_TYPE_PATTERN`）。
 *  **不含 `perf_case`** —— 压测用例挂不进缺陷，而词表外的 `case_type` 是当场 422
 *  （`defect/schemas.py:461`），发出去只会拿回一句参数报错。
 *  为什么读源码而不是抄一份常量：抄的那份在后端加第六类可关联对象时会悄悄落后，
 *  落后的表现是「这类对象开抽屉没有缺陷页签」——静默少功能，最难发现的那类
 *  （同上面 `REFERENCE_OBJECT_TYPES` 对 `PLAN_LINK_SUBJECT_TYPES` 的做法，
 *  由 `references.test.ts` 读后端源码钉相等）。 */
const DEFECT_CASE_OBJECT_TYPES: readonly ReferenceObjectType[] = REFERENCE_OBJECT_TYPES.filter(
  // 由 REFERENCE_OBJECT_TYPES 过滤而不是新写一份列表：新写的那份是第三份真相，
  // 而这里要的恰恰是「后端那五值 ∩ 本层支持的六值」。相等性由测试逐字钉，不靠这行注释。
  // ui_scenario 也不在后端 DEFECT_CASE_TYPES 五值内（发出去会 422），一并排除。
  (t) => t !== "perf_case" && t !== "ui_scenario",
);

/** 评审轴适用的 objectType：**只有 `functional_case`**。依据是关联表本身 ——
 *  `case_review_case(review_id, case_id)`（`review/models.py:67-83`）的 `case_id` 只指向
 *  功能用例：入注族全部按 `functional_case` 表校验（`review/services.py:119-135` 的
 *  `_case_names` / `_validate_cases` 走 `FUNCTIONAL_CASE`，那张表在 `services.py:37`）。
 *  别类对象物理上进不了这张表 ⇒ 发出去恒回空 = 一条会骗人的恒空页签。 */
const REVIEW_CASE_OBJECT_TYPES: readonly ReferenceObjectType[] = ["functional_case"];

/** 后端两条新反查轴的响应公共形状（`DefectCaseReferencesOut` `defect/schemas.py:481-488`
 *  与 `ReviewCaseReferencesOut` `review/schemas.py:486-493`）：外层三个字段逐字相同，
 *  只有 items 的元素不同 ⇒ 外层共用、items 逐轴按自己的字段取。 */
interface RefsWithTotalLike {
  total?: number | null;
  details_hidden?: boolean | null;
}

/** 缺陷轴的 items 元素（`DefectCaseRefItem`，`defect/schemas.py:465-478`）。
 *  `num` 按后端实际类型标成 **number**：后端 schemas 那里写着裁定「保持 int，不许改成 str」
 *  （改成 str 会让「按 num 升序 = 越早提的越靠前」变成字典序而当场翻掉）。
 *  这一份是**手写镜像、没有编译期护栏**，所以真正钉住它的是 `references.test.ts` 的桩回包
 *  与后端 `tests/test_f10_defect_review_refs.py`，不是这里的类型标注 —— 别把这两处当同一重保护。 */
interface DefectCaseRefItemLike { defect_id: string; num: number; title: string; status: string }
interface DefectCaseRefsLike extends RefsWithTotalLike { items?: DefectCaseRefItemLike[] | null }

/** 评审轴的 items 元素（`ReviewCaseRefItem`，`review/schemas.py:467-483`）。 */
interface ReviewCaseRefItemLike { review_id: string; num: number; name: string; result: string }
interface ReviewCaseRefsLike extends RefsWithTotalLike { items?: ReviewCaseRefItemLike[] | null }

/** 缺陷轴 / 评审轴共用的归一（**两条轴的三态口径逐字照抄计划轴 `plan_case_refs`**，
 *  后端 docstring 自己写的「不新发明」，前端也不另发明一份）：
 *  · `total` **永远照报** —— 被隐瞒时也是真数（两条 Out 的 `total` 都不受 `details_hidden`
 *    影响，`defect/services.py:1343-1345` / `review/services.py:1452-1454`）⇒ `total_known: true`；
 *    缺字段时取 0 的依据是后端 schema 的默认值（`total: int = 0`，`defect/schemas.py:485`、
 *    `review/schemas.py:490`），不是「没查到就当零」。
 *  · `details_hidden === true` ⇒ `readable: false` **且归一后的 `items` 是 `undefined`**：
 *    后端隐瞒时 items 是**空数组**（`defect/services.py:1339-1340` 明写「必须是空列表而不是
 *    None」，前端会把它读成「请求坏了」），所以「看不见」与「没有」的区别只能由这一层做 ——
 *    照抄成 `[]` 就是替用户下一个「没人引用它」的结论（抽屉靠 `items` 缺席走 locked 分支）。
 *  · 非项目成员 = 403，`get` 抛出 ⇒ 由 `fetchReferences` 的既有包装成 `fetched=false`，这里不管。 */
function refsGroup<T extends RefsWithTotalLike>(
  kind: ReferenceKind, out: T, readableItems: ReferenceItem[],
): ReferenceGroup {
  const hidden = out?.details_hidden === true;
  return {
    kind, fetched: true, readable: !hidden, total_known: true, total: out?.total ?? 0,
    items: hidden ? undefined : readableItems,
  };
}

/** 缺陷轴：`GET /defect-case-references?project_id=&case_type=&case_id=`
 *  （`defect/services.py:1280-1346`）。单条 GET，批量口径没有（`defect/schemas.py:447-455`
 *  写明「本轮没有批量消费方」，且 GET 摊 list 的坑同 `ui_test/schemas.py`）。
 *  `case_type` **原样传 objectType 字符串**：两边词表在这五个值上逐字相同
 *  （上面 DEFECT_CASE_OBJECT_TYPES 的依据），写一张转换表就是第二份真相。
 *  后端侧的三条口径与本层无关但值得知道（别拿去「修正」这里的形状）：回收站里的缺陷不进桶、
 *  关联行指向的缺陷已被硬删则不进桶、按 `num` 升序 —— 都是「删它牵连谁」的判据
 *  （`defect/services.py:1298-1333` docstring 逐条写了理由）。 */
async function fetchDefectAxis(objectType: ReferenceObjectType, objectId: string, projectId: string): Promise<ReferenceGroup> {
  const q = new URLSearchParams({ project_id: projectId, case_type: objectType, case_id: objectId });
  const out = await get<DefectCaseRefsLike>("/defect-case-references?" + q.toString(), { silent: true });
  const items = (out?.items ?? []).map((d) => ({
    id: d.defect_id, name: d.title,
    // 刻意**不写** `step_keys: []`：缺陷响应体里没有这一项（`DefectCaseRefItem`），补一个空数组
    // 等于冒充「有『命中步骤』这一列、只是每行零步」。列的有无由抽屉按
    // 「这一轴的项里有没有这个键」判，判据与理由在 `ui/ReferencesDrawer.tsx` 的 columnsFor。
    extra: { num: d.num, status: d.status },
  }));
  return refsGroup("defect", out, items);
}

/** 评审轴：`GET /review-case-references?project_id=&case_id=`（`review/services.py:1356-1455`）。
 *  入参没有 `case_type`（`review/schemas.py:455-464`）—— 这张关联表只有一种对象，
 *  传了也是多余参数，所以这一轴**不**带类型。
 *  与站内另一条同轴反查面 `GET /functional-cases/{case_id}/reviews` 的分工写在后端
 *  docstring 第 3 条：那条是详情卡形状（无 total、无 details_hidden，缺位整请求 403），
 *  当不了「数得清但说不出」这条腿，两条并存是有意的。 */
async function fetchReviewAxis(objectType: ReferenceObjectType, objectId: string, projectId: string): Promise<ReferenceGroup> {
  const q = new URLSearchParams({ project_id: projectId, case_id: objectId });
  const out = await get<ReviewCaseRefsLike>("/review-case-references?" + q.toString(), { silent: true });
  const items = (out?.items ?? []).map((r) => ({
    id: r.review_id, name: r.name,
    // 同缺陷轴：刻意不写 `step_keys: []`，理由写在 fetchDefectAxis 同处注释里（不重复第二遍）。
    extra: { num: r.num, result: r.result },
  }));
  return refsGroup("review", out, items);
}

/** **轴表**：一条 = 抽屉里的一页 = 一次请求。加一条轴 = 往这里加一项，
 *  `fetchReferences` 与抽屉都不用改（抽屉的页签序在 `KIND_TABS`）。
 *  `appliesTo` 为空数组 = 这类对象完全没有这一轴 ⇒ 不发请求、不画页签。
 *
 *  **今天四条轴都在表里**（2026-12-13：缺陷轴与评审轴的后端反查端点已落地并挂上，
 *  这两行不再是「故意不在表里的待办」）：
 *  · `defect`（缺陷）——`GET /defect-case-references?project_id=&case_type=&case_id=`
 *    （`defect/services.py:1280-1346` 的 `defect_case_references`）。适用于
 *    `DEFECT_CASE_TYPES` 那五类（`defect/models.py:70`）：**不含 `perf_case`** ——
 *    压测用例根本挂不进缺陷，而这条端点对词表外的 `case_type` 是 pydantic pattern
 *    当场 422（`defect/schemas.py:31` 由那五值生成的 `_CASE_TYPE_PATTERN`，
 *    `:461` 挂在入参上），发出去恒 422 ⇒ 挂上就是一条恒失败的页签。
 *    后端刻意不回空桶（空桶会被读成「没缺陷挂着它，放心删」），所以这一格只能由前端不发。
 *  · `review`（评审）——`GET /review-case-references?project_id=&case_id=`
 *    （`review/services.py:1356-1455` 的 `review_case_references`）。**只有 `functional_case`**：
 *    关联表 `case_review_case` 的 `case_id` 只指向功能用例（`review/models.py:67-83`，
 *    入注族里 `_validate_cases` / `_case_names` 一律按 `functional_case` 表校验，
 *    `review/services.py:119-135`），别类对象物理上进不了这张表 ⇒ 发出去恒回空 = 假页签。
 *    入参也没有 `case_type`（`review/schemas.py:455-464`），所以这一轴不需要传类型。
 *  真出现「某类对象四轴都挂不上」时不发请求，走抽屉的 unsupported 分支说「暂不支持」，
 *  **不 stub、不占位、不渲染空页签**：缺席就说不出口，画出来才是撒谎。 */
const AXES: Array<{
  kind: ReferenceKind;
  /** 哪些 objectType 有这一轴（空 = 一个都没有 ⇒ 不发请求、不画这一页）。 */
  appliesTo: readonly ReferenceObjectType[];
  fetch: (objectType: ReferenceObjectType, objectId: string, projectId: string) => Promise<ReferenceGroup>;
}> = [
  {
    // 七类对象都能挂进计划（PLAN_LINK_SUBJECT_TYPES 就是这七个），所以计划轴全适用。
    kind: "plan", appliesTo: REFERENCE_OBJECT_TYPES, fetch: fetchPlanAxis,
  },
  {
    // 只有 SCENARIO_AXIS_ENDPOINT 里那四类有场景轴。
    kind: "scenario", appliesTo: Object.keys(SCENARIO_AXIS_ENDPOINT) as ReferenceObjectType[],
    fetch: fetchScenarioAxis,
  },
  {
    // 词表由后端 models 那一行给（不是前端挑的）：读源码而不是抄一份常量，抄的那份会在
    // 后端加第六类可关联对象时悄悄落后 —— 落后的表现是「这类对象开抽屉没有缺陷页签」，
    // 静默少功能。`references.test.ts` 读 `defect/models.py` 的 DEFECT_CASE_TYPES 钉相等。
    kind: "defect", appliesTo: DEFECT_CASE_OBJECT_TYPES, fetch: fetchDefectAxis,
  },
  {
    kind: "review", appliesTo: REVIEW_CASE_OBJECT_TYPES, fetch: fetchReviewAxis,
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


