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
import { get, post } from "./client";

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
// 0137：性能测试待办桶 + 报告链接字段（report_count / latest_report_id，无报告 = 0 / null）。
export type TodoPerfCaseItem = {
  case_id: string; case_name: string; status: string | null;
  report_count?: number; latest_report_id?: string | null;
};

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
  // 0137：性能测试待办桶（可选：老夹具没有这一段时按 0 渲染）。
  todo_perf_case_total?: number; todo_perf_cases?: TodoPerfCaseItem[];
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
  report_count?: number; latest_report_id?: string | null;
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
  report_count?: number; latest_report_id?: string | null;
};

// 0137：创建人覆盖汇总（七类；与 /workbench-stats 的 creation.types 同源）。
export type CreatedTypeCount = {
  key: string; label: string; total: number; mine: number;
  mine_week: number; unrecorded: number;
};

// D844：后端 dashboard.cards[].label / creation.types[].label 是 0137 的老叫法（计划/缺陷/
// 场景/压测用例）；待办/关注/创建页签早已按 MS 八桶词表叫（测试计划/缺陷管理/接口自动化/
// 性能测试 等）。01「我创建的」页 creator_summary 之前直接画 t.label，与同页签、工作台
// 分布卡三套名字并存。这张表只换展示名、不动 key 与读数；词表外的 key 回落后端原 label，
// 后端新加的类别不会被吞。住 api 层是为了 creation 页与 workbench 分布卡共用同一份，不再各抄。
export const WORKBENCH_CREATION_LABEL: Record<string, string> = {
  functional_case: "功能用例", defect: "缺陷管理", scenario: "接口自动化",
  perf_case: "性能测试", api_definition: "接口定义", api_case: "接口用例", ui_case: "UI 用例",
};

export type WorkbenchCreatedPage = {
  case_total: number; cases: CreatedCaseItem[];
  defect_total: number; defect_total_7d: number; defects: CreatedDefectItem[];
  // D612：四桶共用同一对 page/size（这一页是「按桶翻页」，不是「四桶各翻一遍」）。
  scenario_total: number; scenarios: CreatedScenarioItem[];
  perf_case_total: number; perf_cases: CreatedPerfCaseItem[];
  creator_summary?: CreatedTypeCount[];
  page: number; size: number;
};

export type WorkbenchListQuery = {
  project_id: string; page: number; size: number;
  // 0137：版本筛选（只作用于有版本列的资产类型；计划/缺陷/评审无版本列不受影响）。
  version_id?: string | null;
};

function qs(q: WorkbenchListQuery): string {
  const sp = new URLSearchParams({
    project_id: q.project_id, page: String(q.page), size: String(q.size),
  });
  if (q.version_id) sp.set("version_id", q.version_id);
  return sp.toString();
}

// 0137：项目侧栏（当前用户可见项目）与待办忽略。
export type WorkbenchProjectItem = {
  id: string; name: string; archived: boolean; current: boolean;
};

export const workbenchMetaApi = {
  projects: (projectId: string) =>
    get<{ items: WorkbenchProjectItem[] }>(
      "/workbench-projects?project_id=" + encodeURIComponent(projectId), { silent: true }),
  ignore: (projectId: string, bucket: string, subjectIds: string[]) =>
    post<{ bucket: string; ignored: number; already_ignored: number }>(
      "/workbench-ignore", { project_id: projectId, bucket, subject_ids: subjectIds }),
};

// 版本下拉选项（只列 open；项目关闭版本管理时后端回空数组 = 不画版本控件）。
export type VersionOption = { id: string; name: string; latest: boolean };
export const workbenchVersionApi = {
  options: (projectId: string) =>
    get<VersionOption[]>("/project-version-options?project_id=" + encodeURIComponent(projectId),
      { silent: true }),
};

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
