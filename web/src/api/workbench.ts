// 工作台列表页三件套（7.1 / G18）的取数层：/workbench-todos /workbench-focus /workbench-created。
//
// 为什么字段在这里手写而不用 schema.d.ts：与 workbench.tsx 顶部注释同一条理由——
// @service 返回裸 BaseModel，_add_route 不给它挂 response_model（core/service.py），
// OpenAPI 里没有形状。字段逐个对齐 backend/app/modules/workbench/services.py 的
// WorkbenchTodoPageOut / WorkbenchFocusOut / WorkbenchCreatedOut。
//
// 口径的一条主线：这些端点的 total 与 /workbench-stats 里的对应计数（todos.*、
// contribution.followed_*、contribution.functional_case_created、defect_created_7d）
// 在后端吃**同一份 Select**（todo_queries.py / follow_queries.py）。所以页面拿到什么数
// 就画什么数——**前端绝不自己拼过滤条件**，「计数与对应列表一致」由后端谓词同源保证，
// 前端多算一步就是引入第二把尺子。
import { get } from "./client";

export type TodoExecItem = {
  plan_id: string; plan_name: string; link_id: string; case_id: string;
  case_name: string; num: number | null; priority: string | null;
};
export type TodoReviewItem = { review_id: string; review_name: string; num: number };

// D614：待办六桶的 Item 形状（对齐 backend services.py 的 Todo*Item）。
export type TodoCaseItem = {
  case_id: string; case_name: string; num: number | null; case_status: string | null;
};
export type TodoPlanItem = { plan_id: string; plan_name: string };
export type TodoDefectItem = {
  defect_id: string; title: string; num: number | null; status: string | null;
};
export type TodoApiDefItem = {
  definition_id: string; definition_name: string; status: string | null;
};
export type TodoApiCaseItem = { case_id: string; case_name: string; status: string | null };
export type TodoScenarioItem = { scenario_id: string; scenario_name: string; status: string | null };

export type WorkbenchTodoPage = {
  my_execution_total: number; my_executions: TodoExecItem[];
  my_review_total: number; my_reviews: TodoReviewItem[];
  // D614：六桶 total + 当页 items（谓词与 /workbench-stats 的 todos.* 同源）。
  todo_case_total: number; todo_cases: TodoCaseItem[];
  todo_plan_total: number; todo_plans: TodoPlanItem[];
  todo_defect_total: number; todo_defects: TodoDefectItem[];
  todo_api_def_total: number; todo_api_defs: TodoApiDefItem[];
  todo_api_case_total: number; todo_api_cases: TodoApiCaseItem[];
  todo_scenario_total: number; todo_scenarios: TodoScenarioItem[];
  page: number; size: number;
};

export type FocusPlanItem = {
  plan_id: string; plan_name: string; archived: boolean | null; followed_at: string | null;
};
export type FocusCaseItem = {
  case_id: string; case_name: string; num: number | null;
  case_status: string | null; followed_at: string | null;
};
export type FocusDefectItem = {
  defect_id: string; title: string; num: number | null;
  recycled: boolean | null; followed_at: string | null;
};
// D613：补四桶（场景 / 评审 / 接口定义 / 接口用例）——与后端 WorkbenchFocusOut 同尺。
export type FocusScenarioItem = {
  scenario_id: string; scenario_name: string;
  scenario_status: string | null; followed_at: string | null;
};
export type FocusReviewItem = {
  review_id: string; review_name: string; num: number | null;
  followed_at: string | null;
};
export type FocusApiDefItem = {
  definition_id: string; definition_name: string;
  definition_status: string | null; followed_at: string | null;
};
export type FocusApiCaseItem = {
  case_id: string; case_name: string;
  case_status: string | null; followed_at: string | null;
};

// D601：压测用例桶。**可选**（? 与 []）：后端 WorkbenchFocusOut 已带 perf_case_total/perf_cases，
// 但本页既有组件测试的 mock 夹具还是七桶形状——字段做成可选，夹具不补也不炸 tsc。
// 页面侧渲染前用 ?? 0 / ?? [] 兜底（见 workbenchFocus.tsx 的 bucketTotal 与表格 dataSource）。
export type FocusPerfCaseItem = {
  case_id: string; case_name: string;
  case_status: string | null; followed_at: string | null;
};

export type WorkbenchFocusPage = {
  plan_total: number; plans: FocusPlanItem[];
  case_total: number; cases: FocusCaseItem[];
  defect_total: number; defects: FocusDefectItem[];
  scenario_total: number; scenarios: FocusScenarioItem[];
  review_total: number; reviews: FocusReviewItem[];
  api_def_total: number; api_defs: FocusApiDefItem[];
  api_case_total: number; api_cases: FocusApiCaseItem[];
  perf_case_total?: number; perf_cases?: FocusPerfCaseItem[];
  followed_total: number; page: number; size: number;
};

export type CreatedCaseItem = {
  case_id: string; case_name: string; num: number | null;
  priority: string | null; created_at: string | null;
};
export type CreatedDefectItem = {
  defect_id: string; title: string; num: number | null;
  status: string | null; created_at: string | null;
};

// D612 新增两桶（后端 services.py:404-415 的 CreatedScenarioItem / CreatedPerfCaseItem）。
// 两桶**只有名字与时刻**，没有 num/priority：场景与压测用例那张表没有「用例编号」与
// 「优先级」列，编一个字段出来就是撒谎。列少是事实，照实画。
export type CreatedScenarioItem = {
  scenario_id: string; scenario_name: string;
  scenario_status: string | null; created_at: string | null;
};
export type CreatedPerfCaseItem = {
  case_id: string; case_name: string;
  case_status: string | null; created_at: string | null;
};

export type WorkbenchCreatedPage = {
  case_total: number; cases: CreatedCaseItem[];
  defect_total: number; defect_total_7d: number; defects: CreatedDefectItem[];
  // D612：四桶共用同一对 page/size（这一页是「按桶翻页」，不是「四桶各翻一遍」）。
  scenario_total: number; scenarios: CreatedScenarioItem[];
  perf_case_total: number; perf_cases: CreatedPerfCaseItem[];
  page: number; size: number;
};

export type WorkbenchListQuery = { project_id: string; page: number; size: number };

function qs(q: WorkbenchListQuery): string {
  const sp = new URLSearchParams({
    project_id: q.project_id, page: String(q.page), size: String(q.size),
  });
  return sp.toString();
}

// silent：三页各自把失败渲染成页面内的诚实空态/说明行（workbench.tsx 同族口径），
// toast 会把同一句话再说一遍。
export const workbenchListApi = {
  todos: (q: WorkbenchListQuery) =>
    get<WorkbenchTodoPage>("/workbench-todos?" + qs(q), { silent: true }),
  focus: (q: WorkbenchListQuery) =>
    get<WorkbenchFocusPage>("/workbench-focus?" + qs(q), { silent: true }),
  created: (q: WorkbenchListQuery) =>
    get<WorkbenchCreatedPage>("/workbench-created?" + qs(q), { silent: true }),
};
