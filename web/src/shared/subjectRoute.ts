// 主体类型 → 详情页路由（L-1）：「引用它的人」要跳去被引对象，工作台的主体列也要，
// 但各页此前各拼各的 href，拼错过前缀（/case/ vs /cases/）就静默 404。
// 这里收口：**只回答"这类对象的详情页在哪"**，回答不了就返回 null，调用方画纯文本。
//
// 边界（写死，别越）：
//  · 只做 type→route 映射，**不含任何权限判断**——能不能看是后端 403 / 前端权限层的事，
//    这里若掺权限，每接一个调用方就要多传一份用户上下文，映射表就废了。
//  · 路径一律来自 app.tsx 真实由路由表（navTargets.contract.test.ts 会全仓扫模板串对表，
//    写猜的路径直接红），**没有详情路由的对象宁可 null**。
//
// 枚举真源（不是计划文，是代码）：
//  · backend/app/modules/execution/services.py:33  SUBJECT_TYPE_PATTERN
//      = ^(api_definition|api_case|scenario|ui_case|adb_case)$
//  · backend/app/modules/testplan/schemas.py:275  PLAN_LINK_SUBJECT_TYPES
//      在其上再放宽两类：functional_case / perf_case。

/** 全仓认得的主体类型字面量（上面两条真源的并集）。 */
export type SubjectType =
  | "api_definition"
  | "api_case"
  | "scenario"
  | "ui_case"
  | "adb_case"
  | "functional_case"
  | "perf_case";

/**
 * 有真详情路由的 → 函数；没有的 → null（画纯文本，不是画一个点了白点的链接）。
 *
 * 逐条依据（app.tsx 路由表现状，2026-12-13 对表）：
 *  · api_definition → `/api?def=<id>`：pages/api.tsx 的深链 effect 读 sp.get("def")
 *    并 GET /api-definitions/<id>，**吃的就是定义 id**，这是它唯一认的深链参数。
 *  · scenario → /scene/:id；ui_case → /ui/cases/:id；adb_case → /adb/cases/:id；
 *    functional_case → /functional/cases/:id —— 四条都是 app.tsx 在册路由。
 *  · api_case → **null**：pages/apiCases.tsx 没有任何 searchParams 深链支持
 *    （grep 实测为空），而 /api?def= 吃定义 id 不是用例 id——用例级深链不存在，
 *    编一个就是撒谎。已按 NEEDS SHARED 请 apiCases 页补 ?case= 参数，补上后这里改一行。
 *  · perf_case → **null**：app.tsx 只有 performance-cases 列表与 performance-reports，
 *    没有 performance-cases/:id 详情路由。
 */
const ROUTE_BY_SUBJECT: Record<SubjectType, ((id: string) => string) | null> = {
  api_definition: (id) => `/api?def=${id}`,
  api_case: null,
  scenario: (id) => `/scene/${id}`,
  ui_case: (id) => `/ui/cases/${id}`,
  adb_case: (id) => `/adb/cases/${id}`,
  functional_case: (id) => `/functional/cases/${id}`,
  perf_case: null,
};

/** 查表口径内的类型（未知字符串进不来 Record 但运行时可能从 JSON 里冒出来）。 */
function known(type: string): type is SubjectType {
  return Object.prototype.hasOwnProperty.call(ROUTE_BY_SUBJECT, type);
}

/**
 * 主体详情深链。返回 null 的三种情况：类型不认识 / 类型认识但没有详情路由 / id 空。
 * null 的语义是「不知道往哪去」——调用方渲染纯文本，**不要**拿 null 拼 href。
 */
export function subjectHref(subjectType: string, subjectId: string): string | null {
  if (!subjectId || !subjectId.trim()) return null;
  if (!known(subjectType)) return null;
  const build = ROUTE_BY_SUBJECT[subjectType];
  return build ? build(subjectId.trim()) : null;
}
