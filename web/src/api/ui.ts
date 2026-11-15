// UI 测试资产面（§11.4.11/§11.4.12）：元素 / UI 用例 CRUD + 模块树。
// 手写镜像后端 @service 路由（生成物 schema.d.ts 的 GET 响应是 unknown——后端返回标注
// BaseModel 不进 OpenAPI，与 api.ts / scene.ts 同法手写）；入参类型直接引 schema.d.ts，
// 后端字段一变 gen:api 后这里先编译报错，不会静默漂移。
// T13 只给骨架页要用的读面（列表/详情/模块树）；写面（create/update/delete/restore/
// purge/references）随 T14/T17 的界面一起补，不做没人调的接口。
import { get } from "./client";
import type { components, operations } from "./schema";
import type { Page } from "./api";

type UiElementOut = components["schemas"]["UiElementOut"];
type UiCaseOut = components["schemas"]["UiCaseOut"];
type UiModuleNode = components["schemas"]["UiModuleNode"];

type ElementListQuery = operations["get_ui_element_list_api_v1_ui_elements_get"]["parameters"]["query"];
type CaseListQuery = operations["get_ui_case_list_api_v1_ui_cases_get"]["parameters"]["query"];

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
export type ElementListInput = Pick<ElementListQuery, "project_id"> & Partial<Omit<ElementListQuery, "project_id">>;
export type CaseListInput = Pick<CaseListQuery, "project_id"> & Partial<Omit<CaseListQuery, "project_id">>;

export const uiApi = {
  /** 元素列表（recycled=true 只看回收站；used_by=未回收 UI 用例引用数，与删除拦截同源）。 */
  listElements: (q: ElementListInput) =>
    get<Page<UiElementOut>>("/ui-elements?" + qs(q), { silent: true }),

  /** 元素详情（回收站中的元素 404）。 */
  getElement: (projectId: string, elementId: string) =>
    get<UiElementOut>("/ui-elements/" + enc(elementId) + "?project_id=" + enc(projectId)),

  /** UI 用例列表（最近结果读冗余列，不 N+1 查 run_record）。 */
  listCases: (q: CaseListInput) =>
    get<Page<UiCaseOut>>("/ui-cases?" + qs(q), { silent: true }),

  /** UI 用例详情（含 live issues：打开老用例就看得见校验问题，不必等保存 422）。 */
  getCase: (projectId: string, caseId: string) =>
    get<UiCaseOut>("/ui-cases/" + enc(caseId) + "?project_id=" + enc(projectId)),

  /** UI 模块树（R45 同族：独立模块树；count 元素+用例合计，element_count/case_count 分开给）。 */
  moduleTree: (projectId: string, includeRecycled = false) =>
    get<{ tree: UiModuleNode[]; recycled: UiModuleNode[] }>(
      "/ui-modules?" + qs({ project_id: projectId, include_recycled: includeRecycled })),
};
