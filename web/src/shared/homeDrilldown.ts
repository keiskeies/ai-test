// 首页/工作台数字下钻的目标枚举（D617）。
//
// 【为什么要有这份文件】MS 的下钻是一套**枚举协议**：发射侧 $emit('redirectPage', …)，
// 接收侧列表页在 getData() 里 switch(dataSelectRange) 硬编码回灌筛选条件——两端都是
// 硬编码枚举。台账 §2.2 要求「逐值抄映射、不猜字段名」，且枚举词表进 shared/、
// 写端统一成一个 helper，禁止各页手拼 '?foo=' + …（否则枚举散成两份，就是 MS 自己
// 「改一处漏一处」的老病，台账 §2.2 事实一）。
//
// 【首批范围】台账 §2.2.5：只做「点了真能筛出对的东西」的格——接口数 / 用例数 /
// 场景数 3 格 + 工作台待办 8 桶。工作台 8 桶的落点是 /workbench/todo?bucket=…（读端
// 写法 B），不在本表——那份枚举住 workbenchTodo.tsx 的 Tab 联合，两处的键集合必须
// 一致，改一处要改两处。
//
// 【不做的】MS 的「按协议拆覆盖率」8 条链接：TP 报告面没有协议维度的覆盖率数据，
// 且台账 B 已把协议维度占为 D511（P2）——此处不重复计号、不提前做（台账 §2.2.5）。

/** 首页计数格下钻的目标枚举（值 = 目标列表页认的查询参数键）。 */
export type HomeDrilldownTarget = "api_def" | "api_case" | "scenario";

/**
 * 目标 → 落点路由与查询参数键。
 *
 * 口径诚实（台账 §2.2 映射表「现在能不能跳过去就带条件」列）：
 *  · api_def  → /api：目标页默认视图 = 非回收站、全部状态，与首页 definitions 计数
 *    同口径 ⇒ **零条件即可对上**，to 给真路由。
 *  · api_case → /api-cases：目标页默认视图（status==normal + 可见）与首页 cases 计数
 *    同口径 ⇒ 零条件即可对上；但 subjectRoute 的用例级深链是 NEEDS SHARED（待补 ?case=），
 *    本表只给「零条件」这一格，不给带 id 的深链。
 *  · scenario → /scene：同上，默认视图 = 非回收站 + normal，与首页 scenarios 同口径。
 *
 * 三条都**只给 to 不给条件**：首页计数与目标页默认视图同源（后端 home_services.py
 * 文件头同源红线），所以「跳过去」就是「筛出同一批」；不编 ?status= 之类目标页不认的
 * 参数（编一个点了白点的参数 = 撒谎）。
 */
export const HOME_DRILLDOWN: Record<HomeDrilldownTarget, { route: string; paramKey: string }> = {
  api_def: { route: "/api", paramKey: "drill" },
  api_case: { route: "/api-cases", paramKey: "drill" },
  scenario: { route: "/scene", paramKey: "drill" },
};

/**
 * 写端 helper：拼「数字 → 带条件下钻」的落点串。
 *
 * 统一出口（台账 §2.2.2）：各页不许再手拼 nav('/x?foo=' + …)。值非法（不在枚举里）
 * 返回 null——调用方画纯展示，不给一个点了白点的链接。
 *
 * 【读端约定】目标页用 useSearchParams 读 paramKey（写法 B：URL 为唯一真相），
 * 不读 window.location.search（多页签壳的冻结 LocationContext 会漏，见 deepLink.ts 头注）。
 */
export function homeDrillHref(target: HomeDrilldownTarget): string {
  const d = HOME_DRILLDOWN[target];
  return d.route + "?" + d.paramKey + "=" + target;
}

/** 工作台待办 8 桶（D617 首批的另一半，落点 D611）：/workbench/todo?bucket=<桶>。
 *  枚举与 workbenchTodo.tsx 的 Tab 联合、todo_queries 的 8 条 Select 同源——改一处改三处。 */
export type TodoBucket =
  "exec" | "review" | "case" | "plan" | "defect" | "api_def" | "api_case" | "scenario";

/** 写端 helper：待办桶 → /workbench/todo?bucket=…。与 homeDrillHref 同形，统一出口。 */
export function todoDrillHref(bucket: TodoBucket): string {
  return "/workbench/todo?bucket=" + bucket;
}
