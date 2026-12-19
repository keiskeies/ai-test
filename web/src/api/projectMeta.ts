// 项目元数据前端镜像（D192）：模板 / 自定义字段。
// 后端 app/modules/project_meta/services.py 为准；gen:api 本刀禁跑（会抢 8321），
// 类型手写并逐字对齐 schemas.py。词表与 backend/app/shared/custom_fields.py 同源。
import { get, patch, post } from "./client";

export type Scene = "functional" | "bug" | "api" | "ui" | "test_plan";
export const SCENES: { value: Scene; label: string }[] = [
  { value: "functional", label: "功能用例" },
  { value: "bug", label: "缺陷" },
  { value: "api", label: "接口" },
  { value: "ui", label: "UI" },
  { value: "test_plan", label: "测试计划" },
];

export type FieldType =
  | "input" | "textarea" | "select" | "multiple_select" | "radio" | "checkbox"
  | "member" | "multiple_member" | "date" | "datetime" | "int" | "float" | "multiple_input";

export const FIELD_TYPES: { value: FieldType; label: string }[] = [
  { value: "input", label: "单行文本" },
  { value: "textarea", label: "多行文本" },
  { value: "select", label: "下拉单选" },
  { value: "multiple_select", label: "下拉多选" },
  { value: "radio", label: "单选" },
  { value: "checkbox", label: "多选" },
  { value: "member", label: "成员单选" },
  { value: "multiple_member", label: "成员多选" },
  { value: "date", label: "日期" },
  { value: "datetime", label: "日期时间" },
  { value: "int", label: "整数" },
  { value: "float", label: "小数" },
  { value: "multiple_input", label: "多值文本" },
];

export const OPTION_TYPES: ReadonlySet<string> = new Set([
  "select", "multiple_select", "radio", "checkbox",
]);
export const MULTI_TYPES: ReadonlySet<string> = new Set([
  "multiple_select", "checkbox", "multiple_member", "multiple_input",
]);

export type FieldOption = { value: string; label: string; sort?: number };

export type TemplateField = {
  field_id: string;
  name: string;
  field_key: string;
  type: FieldType;
  required: boolean;
  sort: number;
  default_value: unknown;
  options: FieldOption[];
};

/** 0132：模板基础字段（与 backend project_meta/schemas.py BASE_FIELD_DEFS 同源）。 */
export type BaseField = {
  key: string;
  label: string;
  required: boolean;
  enabled: boolean;
};

export const BASE_FIELD_DEFS: { key: string; label: string }[] = [
  { key: "name", label: "名称" },
  { key: "precondition", label: "前置条件" },
  { key: "steps", label: "步骤" },
  { key: "step_description", label: "步骤描述" },
  { key: "expected_result", label: "预期结果" },
  { key: "actual_result", label: "实际结果" },
  { key: "description", label: "描述" },
];

export const STEP_MODELS: { value: "STEP" | "TEXT"; label: string }[] = [
  { value: "STEP", label: "步骤表格" },
  { value: "TEXT", label: "文本描述" },
];

export type StepModel = "STEP" | "TEXT";

export type TemplateItem = {
  id: string;
  project_id: string;
  scene: Scene;
  name: string;
  description: string | null;
  internal: boolean;
  is_default: boolean;
  sort: number;
  field_count: number;
  step_model?: StepModel;
  base_fields?: BaseField[];
  created_at: string | null;
  updated_at: string | null;
};

export type TemplateDetail = TemplateItem & { fields: TemplateField[] };

export type TemplateCopyOut = {
  template_id: string;
  target_project_id: string;
  scene: Scene;
  name: string;
  reused_fields: number;
  cloned_fields: number;
};

export type TemplateFieldInput = {
  field_id: string;
  required?: boolean;
  sort?: number;
  default_value?: unknown;
};

export type BaseFieldInput = { key: string; required?: boolean; enabled?: boolean };

export const ISSUE_PLATFORMS: { value: string; label: string }[] = [
  { value: "Local", label: "TestPilot" },
  { value: "Jira", label: "Jira" },
  { value: "Zentao", label: "禅道" },
  { value: "Tapd", label: "TAPD" },
  { value: "AzureDevops", label: "Azure DevOps" },
];

export type IssueTemplateField = {
  key: string;
  label: string;
  type: string;
  required?: boolean;
  default_value?: unknown;
  options?: string[];
};

export type IssueTemplateItem = {
  id: string;
  project_id: string;
  platform: string;
  name: string;
  description: string | null;
  title: string | null;
  content: string | null;
  fields: IssueTemplateField[];
  internal: boolean;
  created_at: string | null;
  updated_at: string | null;
};

export type IssueTemplateCopyItem = {
  project_id: string;
  template_id: string;
  name: string;
  mode: string;
};

export type CustomFieldItem = {
  id: string;
  project_id: string;
  scene: Scene;
  name: string;
  field_key: string;
  type: FieldType;
  description: string | null;
  sort: number;
  internal: boolean;
  options: FieldOption[];
  template_count: number;
  created_at: string | null;
  updated_at: string | null;
};

export type CustomFieldInput = {
  project_id: string;
  scene: Scene;
  name: string;
  field_key: string;
  type: FieldType;
  description?: string | null;
  sort?: number;
  options?: FieldOption[];
};

/** D640 P1：编号配置（前缀/起始/步长）。无配置行时后端回默认值。 */
export type NumConfig = {
  project_id: string;
  scene: Scene;
  prefix: string | null;
  start_num: number;
  step: number;
};

function qs(q: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === "") continue;
    sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? "?" + s : "";
}

export const projectMetaApi = {
  // D247：filter 是高级搜索条件 JSON 串（空 = 不传，URL 里不出现 filter=）。
  templates: (projectId: string, scene: Scene, filter?: string) =>
    get<{ items: TemplateItem[] }>("/templates" + qs({ project_id: projectId, scene, filter })),
  template: (projectId: string, id: string) =>
    get<TemplateDetail>("/templates/" + encodeURIComponent(id) + qs({ project_id: projectId })),
  createTemplate: (body: { project_id: string; scene: Scene; name: string; description?: string | null;
                           sort?: number; fields?: TemplateFieldInput[];
                           step_model?: StepModel; base_fields?: BaseFieldInput[] }) =>
    post<TemplateDetail>("/templates", body),
  updateTemplate: (projectId: string, id: string, body: {
    project_id: string; name?: string; description?: string | null; sort?: number;
    fields?: TemplateFieldInput[]; step_model?: StepModel; base_fields?: BaseFieldInput[];
  }) => patch<TemplateDetail>("/templates/" + encodeURIComponent(id), { ...body, project_id: projectId }),
  deleteTemplate: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/templates/" + encodeURIComponent(id) + "/delete",
      { project_id: projectId, template_id: id }),
  setDefaultTemplate: (projectId: string, id: string) =>
    post<TemplateDetail>("/templates/" + encodeURIComponent(id) + "/set-default",
      { project_id: projectId, template_id: id }),
  /** D346：跨项目复制模板（§146/A11）。双权限＝源项目 template:read ＋ 目标项目 template:create；
   *  字段按 field_key 复用/克隆，模板名撞加后缀，克隆体 internal/is_default 一律 False。 */
  copyTemplate: (body: { source_project_id: string; source_template_id: string;
                          target_project_id: string }) =>
    post<TemplateCopyOut>("/templates/copy", body),
  /** 0132：项目内复制模板（副本名自动加 _copy）。 */
  duplicateTemplate: (projectId: string, id: string) =>
    post<TemplateDetail>("/templates/" + encodeURIComponent(id) + "/duplicate",
      { project_id: projectId, template_id: id }),

  /** D310：模板作用域（当前只有项目级；组织级随三级组织模型）。只读说明面，
   *  不参与任何写路径——界面上是一枚「项目级」标签，不是一个开关。 */
  enableConfig: (projectId: string) =>
    get<{ scenes: Record<string, string> }>("/template-enable-config" + qs({ project_id: projectId })),

  fields: (projectId: string, scene: Scene, filter?: string) =>
    get<{ items: CustomFieldItem[] }>("/custom-fields" + qs({ project_id: projectId, scene, filter })),
  createField: (body: CustomFieldInput) => post<CustomFieldItem>("/custom-fields", body),
  updateField: (projectId: string, id: string, body: {
    project_id: string; name?: string; description?: string | null; sort?: number;
    options?: FieldOption[];
  }) => patch<CustomFieldItem>("/custom-fields/" + encodeURIComponent(id), { ...body, project_id: projectId }),
  deleteField: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/custom-fields/" + encodeURIComponent(id) + "/delete",
      { project_id: projectId, field_id: id }),
  /** 0132：复制自定义字段（名/键自动加 _copy）。 */
  copyField: (projectId: string, id: string) =>
    post<CustomFieldItem>("/custom-fields/" + encodeURIComponent(id) + "/copy",
      { project_id: projectId, field_id: id }),

  // 0132：问题（缺陷）平台模板
  issueTemplates: (projectId: string, opts: { keyword?: string; platform?: string } = {}) =>
    get<{ items: IssueTemplateItem[] }>("/issue-templates"
      + qs({ project_id: projectId, ...opts })),
  createIssueTemplate: (body: { project_id: string; platform: string; name: string;
    description?: string | null; title?: string | null; content?: string | null;
    fields?: IssueTemplateField[] }) => post<IssueTemplateItem>("/issue-templates", body),
  updateIssueTemplate: (projectId: string, id: string, body: {
    project_id: string; platform?: string; name?: string; description?: string | null;
    title?: string | null; content?: string | null; fields?: IssueTemplateField[];
  }) => patch<IssueTemplateItem>("/issue-templates/" + encodeURIComponent(id),
    { ...body, project_id: projectId }),
  deleteIssueTemplate: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/issue-templates/" + encodeURIComponent(id) + "/delete",
      { project_id: projectId, template_id: id }),
  copyIssueTemplate: (projectId: string, id: string, body: {
    copy_model: "append" | "cover"; target_project_ids: string[];
  }) => post<{ results: IssueTemplateCopyItem[] }>(
    "/issue-templates/" + encodeURIComponent(id) + "/copy",
    { project_id: projectId, template_id: id, ...body }),

  /** D640 P1：编号配置（前缀/起始/步长）。get 无配置行回默认；set 是 upsert。 */
  numConfig: (projectId: string, scene: Scene) =>
    get<NumConfig>("/num-config" + qs({ project_id: projectId, scene })),
  setNumConfig: (body: { project_id: string; scene: Scene; prefix?: string | null;
                         start_num?: number; step?: number }) =>
    post<NumConfig>("/num-config/set", body),
};
