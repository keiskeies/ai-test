// API Mock 前端镜像（D201）。
import { get, patch, post } from "./client";

export type MockService = {
  id: string;
  project_id: string;
  name: string;
  description: string | null;
  enabled: boolean;
  rule_count: number;
  mock_base: string;
  created_at: string | null;
  updated_at: string | null;
};

export type MockMatchLocation = "header" | "query" | "rest" | "body";
export type MockMatchRange =
  | "eq" | "not_eq" | "contain" | "regular"
  | "length_eq" | "length_not_eq" | "length_gt" | "length_lt";

/** 0127 P0-1：请求条件链的一行（多位置 + 匹配范围 + body 的 text/json 类型）。 */
export type MockCondition = {
  location: MockMatchLocation;
  key: string;
  match_range: MockMatchRange;
  value: string;
  type: "text" | "json" | "file";
  description?: string;
};

/** 0127 P0-1：响应变量（渲染时解析为 ${name}）。 */
export type MockVariable = {
  name: string;
  value: string;
  range_type: MockMatchRange | "";
  type: "text" | "json" | "file";
  description?: string;
};

export type MockBodyType = "raw" | "json" | "xml" | "from_api" | "json_schema";

/** 试匹配回执里渲染后的响应（后端 schemas.MockResponseOut 镜像）。 */
export type MockRenderedResponse = {
  status_code: number;
  headers: Record<string, string>;
  body: string;
  body_type: MockBodyType;
  encode: string;
  media_type: string;
  notes: string[];
  console: string[];
  variables: Record<string, string>;
};

export type MockRule = {
  id: string;
  project_id: string;
  service_id: string;
  name: string;
  method: string;
  path: string;
  match_type: "exact" | "prefix" | "regex";
  status_code: number;
  headers: Record<string, string> | null;
  body: string | null;
  // D357：入站请求维度匹配条件（「按请求头/参数分流」）；与响应侧 headers/body 分开。
  match_req: {
    headers?: Record<string, string>;
    params?: Record<string, string>;
    rest?: Record<string, string>;
    body?: unknown;
  } | null;
  delay_ms: number;
  priority: number;
  enabled: boolean;
  // 0127 P0-1 新字段（老接口没回也会被后端以默认值补齐，这里全部可选以兼容手写夹具）
  match_rules?: MockCondition[] | null;
  match_all?: boolean;
  request_body_schema?: Record<string, unknown> | null;
  body_type?: MockBodyType;
  body_schema?: Record<string, unknown> | null;
  from_api_id?: string | null;
  rsp_encode?: "utf-8" | "base64";
  variables?: MockVariable[] | null;
  script?: string | null;
  created_at: string | null;
  updated_at: string | null;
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

const enc = encodeURIComponent;

export type RuleBody = {
  project_id: string;
  service_id: string;
  name: string;
  method: string;
  path: string;
  match_type: string;
  status_code: number;
  headers?: Record<string, string> | null;
  body?: string | null;
  match_req?: {
    headers?: Record<string, string>;
    params?: Record<string, string>;
    rest?: Record<string, string>;
    body?: unknown;
  } | null;
  delay_ms?: number;
  priority?: number;
  enabled?: boolean;
  // 0127 P0-1
  match_rules?: MockCondition[] | null;
  match_all?: boolean;
  request_body_schema?: Record<string, unknown> | null;
  body_type?: MockBodyType;
  body_schema?: Record<string, unknown> | null;
  from_api_id?: string | null;
  rsp_encode?: "utf-8" | "base64";
  variables?: MockVariable[] | null;
  script?: string | null;
  match_rules_clear?: boolean;
  variables_clear?: boolean;
  script_clear?: boolean;
  body_schema_clear?: boolean;
  request_body_schema_clear?: boolean;
  from_api_id_clear?: boolean;
};

export const mockApi = {
  services: (projectId: string) =>
    get<{ items: MockService[] }>("/mock-services" + qs({ project_id: projectId })),
  createService: (body: { project_id: string; name: string; description?: string | null;
                          enabled?: boolean }) =>
    post<MockService>("/mock-services", body),
  updateService: (id: string, body: { project_id: string; name?: string;
                                      description?: string | null; enabled?: boolean }) =>
    patch<MockService>("/mock-services/" + enc(id), { ...body, service_id: id }),
  deleteService: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/mock-services/" + enc(id) + "/delete",
      { project_id: projectId, service_id: id }),

  rules: (projectId: string, serviceId: string, filter?: string) =>
    get<{ items: MockRule[] }>("/mock-services/" + enc(serviceId) + "/rules"
      + qs({ project_id: projectId, filter })),
  createRule: (body: RuleBody) => post<MockRule>("/mock-rules", body),
  updateRule: (id: string, projectId: string, body: Partial<RuleBody>) =>
    patch<MockRule>("/mock-rules/" + enc(id), { ...body, project_id: projectId, rule_id: id }),
  deleteRule: (projectId: string, id: string) =>
    post<{ ok: boolean }>("/mock-rules/" + enc(id) + "/delete",
      { project_id: projectId, rule_id: id }),
  testRule: (projectId: string, serviceId: string, method: string, path: string,
             req?: { req_headers?: Record<string, string>; req_params?: Record<string, string>;
                     req_rest?: Record<string, string>; req_body?: string }) =>
    post<{ matched: boolean; rule: MockRule | null; response: MockRenderedResponse | null }>(
      "/mock-rules/test",
      { project_id: projectId, service_id: serviceId, method, path, ...req }),
};

// ═══ 单接口 MOCK Tab 的绑定面（Phase 2.3 / G14，api_binding_services.py 为准）═══
// 归属轴 = mock_rule.api_definition_id（绑身份不绑 method+path，见后端文件头）。
// 上面的 mockApi 签名一律未动；下面全部是**新增导出**。
//
// mock_url 是相对 URL（"/mock/{service_id}" + 规则 path）：完整地址由前端拼 siteOrigin()
// （后端不知道外部域名）。regex/prefix 规则下它是「示例入口」，页面文案必须说明匹配语义。

export type BoundRule = MockRule & {
  api_definition_id: string | null;
  service_name: string;         // 服务已删 → 后端回「（服务已删除）」
  service_enabled: boolean;     // 服务已删 → false
  mock_base: string;
  mock_url: string;
};

/** 新建入参：既有 RuleBody 形状 + 必填绑定身份（api_definition_id），service_id 显式给、后端不猜。 */
export type BoundRuleCreateBody = RuleBody & { api_definition_id: string };

export const mockBindingApi = {
  /** 按接口列规则。接口不可见/不存在 → 空集 + note 点名，不 403。 */
  listByDefinition: (projectId: string, apiDefinitionId: string) =>
    get<{ items: BoundRule[]; note: string | null }>(
      "/mock-rules-by-definition" + qs({ project_id: projectId, api_definition_id: apiDefinitionId })),
  createForDefinition: (body: BoundRuleCreateBody) =>
    post<BoundRule>("/mock-rules-for-definition", body),
  /** 启停位（perm mock:mock:disable；角色模板是否授予由 owner 裁定，后端恒拦）。 */
  setEnabled: (projectId: string, ruleId: string, enabled: boolean) =>
    patch<BoundRule>("/mock-rules-enabled/" + enc(ruleId),
      { project_id: projectId, rule_id: ruleId, enabled }),
  /** 编辑弹窗回显源（未绑定规则 404——本面只服务绑定轴）。 */
  getForDefinition: (projectId: string, ruleId: string) =>
    get<BoundRule>("/mock-rules-for-definition/" + enc(ruleId) + qs({ project_id: projectId })),
  updateForDefinition: (projectId: string, ruleId: string,
                        body: Partial<Omit<BoundRuleCreateBody, "api_definition_id">>) =>
    patch<BoundRule>("/mock-rules-for-definition/" + enc(ruleId),
      { ...body, project_id: projectId, rule_id: ruleId }),
  deleteForDefinition: (projectId: string, ruleId: string) =>
    post<{ ok: boolean }>("/mock-rules-for-definition/" + enc(ruleId) + "/delete",
      { project_id: projectId, rule_id: ruleId }),
};
