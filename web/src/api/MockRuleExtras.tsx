// Mock 规则扩展编辑区（0127 / P0-1）：请求条件链 + 响应多格式/JSON Schema/fromApi/编码
// + 响应变量 + 后置脚本。mock.tsx 与 ApiMockTab.tsx 共用同一份控件，避免两处表单口径漂移。
//
// 后端真源：app/modules/mock/schemas.py（RuleCreateIn/RuleUpdateIn）与 render.py（渲染语义）。
// 前端只做「明显错先说一遍」的本地预检（JSON 合法性、必填 key/name），请求仍以后端 422 为准。
import { useEffect, useState } from "react";
import { Button, Input, Select, Space, Switch, Typography, message } from "antd";
import { DeleteOutlined, PlusOutlined } from "../ui/icons";
import { get } from "./client";
import type {
  MockBodyType, MockCondition, MockMatchLocation, MockMatchRange, MockRule, MockVariable,
} from "./mock";
import type { ApiDef } from "./api";

export const MATCH_LOCATIONS: { value: MockMatchLocation; label: string }[] = [
  { value: "header", label: "请求头" },
  { value: "query", label: "Query 参数" },
  { value: "rest", label: "REST 参数" },
  { value: "body", label: "请求体" },
];
export const MATCH_RANGES: { value: MockMatchRange; label: string }[] = [
  { value: "eq", label: "等于" },
  { value: "not_eq", label: "不等于" },
  { value: "contain", label: "包含" },
  { value: "regular", label: "正则" },
  { value: "length_eq", label: "长度等于" },
  { value: "length_not_eq", label: "长度不等于" },
  { value: "length_gt", label: "长度大于" },
  { value: "length_lt", label: "长度小于" },
];
export const MOCK_BODY_TYPES: { value: MockBodyType; label: string }[] = [
  { value: "raw", label: "原始文本" },
  { value: "json", label: "JSON" },
  { value: "xml", label: "XML" },
  { value: "from_api", label: "跟随接口（fromApi）" },
  { value: "json_schema", label: "JSON Schema 生成" },
];
export const MOCK_ENCODES: { value: "utf-8" | "base64"; label: string }[] = [
  { value: "utf-8", label: "UTF-8" },
  { value: "base64", label: "Base64" },
];
const VAR_TYPES: { value: "text" | "json" | "file"; label: string }[] = [
  { value: "text", label: "文本" },
  { value: "json", label: "JSON" },
  { value: "file", label: "文件" },
];

export type MockExtrasDraft = {
  matchRules: MockCondition[];
  matchAll: boolean;
  requestBodySchemaText: string;
  bodyType: MockBodyType;
  bodySchemaText: string;
  fromApiId: string | null;
  rspEncode: "utf-8" | "base64";
  variables: MockVariable[];
  script: string;
};

export const EMPTY_MOCK_EXTRAS: MockExtrasDraft = {
  matchRules: [], matchAll: true, requestBodySchemaText: "", bodyType: "raw",
  bodySchemaText: "", fromApiId: null, rspEncode: "utf-8", variables: [], script: "",
};

const pretty = (v: unknown): string => (v == null ? "" : JSON.stringify(v, null, 2));

/** 规则回显 → 表单草稿（老规则新字段缺省时给后端默认值同形，不造空对象）。 */
export function extrasFromRule(rule: Partial<MockRule> | null | undefined): MockExtrasDraft {
  if (!rule) return { ...EMPTY_MOCK_EXTRAS, matchRules: [], variables: [] };
  return {
    matchRules: (rule.match_rules ?? []).map((c) => ({
      location: c.location ?? "query", key: c.key ?? "",
      match_range: c.match_range ?? "eq", value: c.value ?? "",
      type: c.type ?? "text", description: c.description ?? "",
    })),
    matchAll: rule.match_all !== false,
    requestBodySchemaText: pretty(rule.request_body_schema),
    bodyType: (rule.body_type ?? "raw") as MockBodyType,
    bodySchemaText: pretty(rule.body_schema),
    fromApiId: rule.from_api_id ?? null,
    rspEncode: (rule.rsp_encode ?? "utf-8") as "utf-8" | "base64",
    variables: (rule.variables ?? []).map((v) => ({
      name: v.name ?? "", value: v.value ?? "", range_type: v.range_type ?? "",
      type: v.type ?? "text", description: v.description ?? "",
    })),
    script: rule.script ?? "",
  };
}

function parseSchema(text: string, label: string, errors: string[]): Record<string, unknown> | null {
  const raw = text.trim();
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) {
      errors.push(label + " 必须是 JSON 对象");
      return null;
    }
    return v as Record<string, unknown>;
  } catch {
    errors.push(label + " 必须是合法 JSON 对象");
    return null;
  }
}

/** 表单草稿 → 后端 PATCH/POST 字段。errors 非空时调用方不得提交（本地先拦）。 */
export function extrasToPayload(d: MockExtrasDraft): {
  fields: Record<string, unknown>; errors: string[];
} {
  const errors: string[] = [];
  const matchRules: MockCondition[] = [];
  d.matchRules.forEach((c, i) => {
    if (!c.key.trim() && !c.value.trim()) return; // 两格都空 = 没填的行，丢弃
    if (!c.key.trim()) { errors.push("第 " + (i + 1) + " 条条件的 key 必填"); return; }
    matchRules.push({
      location: c.location, key: c.key.trim(), match_range: c.match_range,
      value: c.value, type: c.type, description: c.description ?? "",
    });
  });
  const variables: MockVariable[] = [];
  d.variables.forEach((v, i) => {
    if (!v.name.trim()) {
      if (v.value.trim()) errors.push("第 " + (i + 1) + " 个响应变量缺少 name");
      return;
    }
    variables.push({
      name: v.name.trim(), value: v.value, range_type: v.range_type,
      type: v.type, description: v.description ?? "",
    });
  });
  const bodySchema = parseSchema(d.bodySchemaText, "响应 JSON Schema", errors);
  const requestBodySchema = parseSchema(d.requestBodySchemaText, "请求体 JSON Schema", errors);
  if (d.bodyType === "from_api" && !d.fromApiId) errors.push("跟随接口模式必须选择来源接口");
  if (d.bodyType === "json_schema" && !bodySchema) errors.push("JSON Schema 模式必须填写响应 Schema 对象");
  if (d.script.length > 20000) errors.push("后置脚本最长 20000 字符");
  const fields: Record<string, unknown> = {
    match_rules: matchRules.length ? matchRules : null,
    match_all: d.matchAll,
    request_body_schema: requestBodySchema,
    body_type: d.bodyType,
    body_schema: bodySchema,
    from_api_id: d.fromApiId || null,
    rsp_encode: d.rspEncode,
    variables: variables.length ? variables : null,
    script: d.script.trim() ? d.script : null,
    // 清空位：显式告诉后端把 JSON/文本列置空（RuleUpdateIn 的 None = 不改）
    match_rules_clear: matchRules.length === 0,
    variables_clear: variables.length === 0,
    script_clear: d.script.trim() === "",
    body_schema_clear: bodySchema === null,
    request_body_schema_clear: requestBodySchema === null,
    from_api_id_clear: !d.fromApiId,
  };
  return { fields, errors };
}

/** 拉取当前项目的接口定义候选（fromApi / 跟随接口模式的下拉）。失败静默给空表。 */
export function useDefinitionOptions(projectId: string, enabled: boolean): ApiDef[] {
  const [defs, setDefs] = useState<ApiDef[]>([]);
  useEffect(() => {
    if (!enabled || !projectId) return;
    let alive = true;
    get<{ items: ApiDef[] }>(
      "/api-definitions?project_id=" + encodeURIComponent(projectId) + "&size=100&current=1",
      { silent: true },
    ).then((r) => { if (alive) setDefs(r.items ?? []); })
      .catch(() => { if (alive) setDefs([]); });
    return () => { alive = false; };
  }, [projectId, enabled]);
  return defs;
}

export default function MockExtrasFields({ draft, onChange, projectId, testIdPrefix = "mock-rule" }: {
  draft: MockExtrasDraft;
  onChange: (next: MockExtrasDraft) => void;
  projectId: string;
  testIdPrefix?: string;
}) {
  const defs = useDefinitionOptions(projectId, draft.bodyType === "from_api");
  const set = (patch: Partial<MockExtrasDraft>) => onChange({ ...draft, ...patch });
  const setCond = (i: number, patch: Partial<MockCondition>) => {
    const next = draft.matchRules.slice();
    next[i] = { ...next[i], ...patch };
    set({ matchRules: next });
  };
  const setVar = (i: number, patch: Partial<MockVariable>) => {
    const next = draft.variables.slice();
    next[i] = { ...next[i], ...patch };
    set({ variables: next });
  };

  return (
    <Space direction="vertical" size={10} style={{ width: "100%" }}>
      <div>
        <Space size={8} align="center" wrap>
          <Typography.Text strong>请求条件（多位置 / 组合）</Typography.Text>
          <span>
            <Typography.Text type="secondary" className="tp-text-sm">全部满足（AND）</Typography.Text>
            <Switch size="small" data-testid={testIdPrefix + "-match-all"}
              checked={draft.matchAll} onChange={(v) => set({ matchAll: v })} />
          </span>
          <Button size="small" icon={<PlusOutlined />} data-testid={testIdPrefix + "-cond-add"}
            onClick={() => set({ matchRules: [...draft.matchRules, {
              location: "query", key: "", match_range: "eq", value: "", type: "text",
            }] })}>添加条件</Button>
        </Space>
        <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}>
          关闭 AND 后任一条满足即命中；条件的「请求体」位置按 key 当 JSON 路径（type=json）或整段文本比对。
        </Typography.Text>
        {draft.matchRules.map((c, i) => (
          <Space key={i} size={6} wrap style={{ marginTop: 6 }} data-testid={testIdPrefix + "-cond-" + i}>
            <Select data-testid={testIdPrefix + "-cond-location-" + i} style={{ width: 108 }}
              value={c.location} onChange={(v) => setCond(i, { location: v })}
              options={MATCH_LOCATIONS} />
            <Input data-testid={testIdPrefix + "-cond-key-" + i} style={{ width: 140 }}
              placeholder={c.location === "body" && c.type === "json" ? "JSON 路径，如 data.id" : "键名"}
              value={c.key} onChange={(e) => setCond(i, { key: e.target.value })} />
            <Select data-testid={testIdPrefix + "-cond-range-" + i} style={{ width: 118 }}
              value={c.match_range} onChange={(v) => setCond(i, { match_range: v })}
              options={MATCH_RANGES} />
            <Input data-testid={testIdPrefix + "-cond-value-" + i} style={{ width: 150 }}
              placeholder="比较值" value={c.value}
              onChange={(e) => setCond(i, { value: e.target.value })} />
            {c.location === "body" && (
              <Select style={{ width: 82 }} value={c.type} onChange={(v) => setCond(i, { type: v })}
                options={VAR_TYPES} />
            )}
            <Button size="small" type="text" danger aria-label="删除条件"
              data-testid={testIdPrefix + "-cond-del-" + i}
              icon={<DeleteOutlined />}
              onClick={() => set({ matchRules: draft.matchRules.filter((_, j) => j !== i) })} />
          </Space>
        ))}
      </div>

      <Space size={10} wrap align="center">
        <Typography.Text strong>响应体格式</Typography.Text>
        <Select data-testid={testIdPrefix + "-body-type"} style={{ width: 170 }}
          value={draft.bodyType} onChange={(v) => set({ bodyType: v })} options={MOCK_BODY_TYPES} />
        <Typography.Text strong>编码</Typography.Text>
        <Select data-testid={testIdPrefix + "-encode"} style={{ width: 110 }}
          value={draft.rspEncode} onChange={(v) => set({ rspEncode: v })} options={MOCK_ENCODES} />
      </Space>
      {draft.bodyType === "json_schema" && (
        <Input.TextArea rows={4} data-testid={testIdPrefix + "-body-schema"}
          style={{ fontFamily: "monospace" }} placeholder='响应 JSON Schema，如 {"type":"object","properties":{"id":{"type":"integer"}}}'
          value={draft.bodySchemaText}
          onChange={(e) => set({ bodySchemaText: e.target.value })} />
      )}
      {draft.bodyType === "from_api" && (
        <Select data-testid={testIdPrefix + "-from-api"} style={{ width: "100%" }} allowClear
          showSearch optionFilterProp="label" placeholder="选择要跟随响应示例的接口定义"
          value={draft.fromApiId ?? undefined} onChange={(v) => set({ fromApiId: v ?? null })}
          options={defs.map((d) => ({ value: d.id, label: d.name + "（" + d.method + " " + d.path + "）" }))} />
      )}

      <div>
        <Space size={8} align="center" wrap>
          <Typography.Text strong>响应变量</Typography.Text>
          <Button size="small" icon={<PlusOutlined />} data-testid={testIdPrefix + "-var-add"}
            onClick={() => set({ variables: [...draft.variables, {
              name: "", value: "", range_type: "", type: "text",
            }] })}>添加变量</Button>
        </Space>
        <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}>
          渲染时按变量名从入站请求取值（query/rest/header/body 顺位）；给了范围且命中才取入站值，否则用配置值。
          正文与响应头里写 {"${name}"} 即被替换。
        </Typography.Text>
        {draft.variables.map((v, i) => (
          <Space key={i} size={6} wrap style={{ marginTop: 6 }} data-testid={testIdPrefix + "-var-" + i}>
            <Input data-testid={testIdPrefix + "-var-name-" + i} style={{ width: 130 }}
              placeholder="变量名" value={v.name}
              onChange={(e) => setVar(i, { name: e.target.value })} />
            <Select style={{ width: 112 }} value={v.range_type || "__none__"}
              onChange={(x) => setVar(i, { range_type: x === "__none__" ? "" : (x as MockMatchRange) })}
              options={[{ value: "__none__", label: "不限范围" }, ...MATCH_RANGES]} />
            <Input data-testid={testIdPrefix + "-var-value-" + i} style={{ width: 150 }}
              placeholder="默认值 / 范围比较值" value={v.value}
              onChange={(e) => setVar(i, { value: e.target.value })} />
            <Select style={{ width: 82 }} value={v.type}
              onChange={(x) => setVar(i, { type: x })} options={VAR_TYPES} />
            <Button size="small" type="text" danger aria-label="删除变量"
              data-testid={testIdPrefix + "-var-del-" + i}
              icon={<DeleteOutlined />}
              onClick={() => set({ variables: draft.variables.filter((_, j) => j !== i) })} />
          </Space>
        ))}
      </div>

      <div>
        <Typography.Text strong>后置脚本（Python 沙箱，ctx.vars["response"] 可改）</Typography.Text>
        <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}>
          例：ctx.vars["response"]["headers"]["X-Trace"] = "1"；脚本日志进 Mock 测试回执的 console。
        </Typography.Text>
        <Input.TextArea rows={4} data-testid={testIdPrefix + "-script"} style={{ fontFamily: "monospace" }}
          placeholder='ctx.vars["response"]["body"] = json.dumps({"ok": True})'
          value={draft.script} onChange={(e) => set({ script: e.target.value })} />
      </div>

      <div>
        <Typography.Text strong>请求体 JSON Schema（可选，仅记录契约）</Typography.Text>
        <Input.TextArea rows={2} data-testid={testIdPrefix + "-req-body-schema"}
          style={{ fontFamily: "monospace" }} placeholder='{"type":"object","properties":{...}}'
          value={draft.requestBodySchemaText}
          onChange={(e) => set({ requestBodySchemaText: e.target.value })} />
      </div>
    </Space>
  );
}

export function assertExtrasValid(d: MockExtrasDraft): Record<string, unknown> | null {
  const { fields, errors } = extrasToPayload(d);
  if (errors.length) {
    message.warning(errors[0]);
    return null;
  }
  return fields;
}
