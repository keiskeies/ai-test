// 请求编辑器（§11.4.4 子集）：参数/请求头/Body/断言/超时 五 Tab；pairs 表格可增删。
// 与 req.ts 同层复用；readOnly 供详情只读渲染。
import { Button, Input, InputNumber, Select, Space, Table, Tabs, Tag, Tooltip, Typography } from "antd";
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { ASSERT_TYPES, METHODS } from "./req";
import type { Assertion, Pair, RequestObject } from "./req";

export interface Draft {
  method: string;
  url: string;
  params: Pair[];
  headers: Pair[];
  body: { type: "none" | "json" | "text" | "form"; content?: string };
  timeout_ms: number;
  assertions: Assertion[];
}

export function toDraft(r?: Partial<RequestObject> | null): Draft {
  return {
    method: r?.method ?? "GET",
    url: r?.url ?? "",
    params: r?.params ? r.params.map((p) => [p[0] ?? "", p[1] ?? ""] as Pair) : [],
    headers: r?.headers ? r.headers.map((p) => [p[0] ?? "", p[1] ?? ""] as Pair) : [],
    body: { type: r?.body?.type ?? "none", content: r?.body?.content ?? "" },
    timeout_ms: r?.timeout_ms ?? 10000,
    assertions: (r?.assertions ?? []).map((a) => ({ ...a })),
  };
}

const used = (ps: Pair[]): number => ps.filter((p) => p[0].trim() !== "").length;

export function fromDraft(d: Draft): RequestObject {
  return {
    method: d.method,
    url: d.url,
    params: d.params.filter((p) => p[0].trim() !== ""),
    headers: d.headers.filter((p) => p[0].trim() !== ""),
    body: d.body.type === "none" ? { type: "none" } : { type: d.body.type, content: d.body.content ?? "" },
    timeout_ms: d.timeout_ms,
    assertions: d.assertions.filter((a) => a.type),
  };
}

export function PairTable({ rows, onChange, ro, kPh, vPh, idPrefix = "pair" }: {
  rows: Pair[]; onChange: (v: Pair[]) => void; ro?: boolean; kPh: string; vPh: string;
  /** 同一页面可能并存多个 pair 表（参数/请求头/环境变量…），用前缀区分避免定位歧义 */
  idPrefix?: string;
}) {
  const data = rows.map((p, i) => ({ i, k: p[0], v: p[1] }));
  const set = (i: number, side: "k" | "v", val: string) => {
    const next = rows.map((p) => [...p] as Pair);
    next[i][side === "k" ? 0 : 1] = val;
    onChange(next);
  };
  return (
    <div>
      <Table size="small" pagination={false} rowKey="i" dataSource={data}
        locale={{ emptyText: "暂无" }}
        columns={[
          { title: kPh, render: (_, r) => (
            <Input data-testid={idPrefix + "-key-" + r.i} size="small" value={r.k} disabled={ro}
              placeholder={kPh} onChange={(e) => set(r.i, "k", e.target.value)} />
          ) },
          { title: vPh, render: (_, r) => (
            <Input data-testid={idPrefix + "-val-" + r.i} size="small" value={r.v} disabled={ro} placeholder={vPh}
              onChange={(e) => set(r.i, "v", e.target.value)} />
          ) },
          ...(ro ? [] : [{ title: "", width: 44, render: (_: unknown, r: { i: number }) => (
            <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label={"删行" + r.i}
              onClick={() => onChange(rows.filter((_, j) => j !== r.i))} />
          ) }]),
        ]}
      />
      {!ro && (
        <Button size="small" type="dashed" block icon={<PlusOutlined />} style={{ marginTop: 8 }}
          data-testid={idPrefix + "-add"} onClick={() => onChange([...rows, ["", ""]])}>
          添加一行
        </Button>
      )}
    </div>
  );
}

export default function RequestEditor({ value, onChange, readOnly, assertLabel, assertHint, testIdPrefix = "req" }: {
  value: Draft;
  onChange?: (d: Draft) => void;
  readOnly?: boolean;
  assertLabel?: string;   // 用例场景：断言是「追加在定义之后」，与定义内断言语义不同
  assertHint?: string;
  /** 同一屏可能并存两个编辑器（接口定义 / 用例覆盖层），前缀区分避免定位歧义 */
  testIdPrefix?: string;
}) {
  const patch = (p: Partial<Draft>) => onChange?.({ ...value, ...p });
  const setAssertion = (i: number, p: Partial<Assertion>) => {
    const next = value.assertions.map((a, j) => (j === i ? { ...a, ...p } : a));
    patch({ assertions: next });
  };
  return (
    <div>
      <Space style={{ marginBottom: 8 }} wrap>
        <Select data-testid={testIdPrefix + "-method"} style={{ width: 110 }} value={value.method} disabled={readOnly}
          options={METHODS.map((m) => ({ value: m, label: m }))} onChange={(m) => patch({ method: m })} />
        <Input data-testid={testIdPrefix + "-url"} style={{ width: 460 }} value={value.url} disabled={readOnly}
          placeholder="URL，支持 ${var}，如 ${base_url}/order/1"
          onChange={(e) => patch({ url: e.target.value })} />
        <Tooltip title="毫秒">
          <InputNumber data-testid={testIdPrefix + "-timeout"} min={1} max={120000} style={{ width: 120 }}
            value={value.timeout_ms} disabled={readOnly}
            addonAfter="ms" onChange={(v) => patch({ timeout_ms: Number(v ?? 10000) })} />
        </Tooltip>
      </Space>
      <Tabs size="small" items={[
        { key: "params", label: `参数(${used(value.params)})`, children: (
          <PairTable idPrefix={testIdPrefix + "-param"} kPh="参数名" vPh="参数值" rows={value.params} ro={readOnly}
            onChange={(v) => patch({ params: v })} />
        ) },
        { key: "headers", label: `请求头(${used(value.headers)})`, children: (
          <PairTable idPrefix={testIdPrefix + "-header"} kPh="头名" vPh="头值" rows={value.headers} ro={readOnly}
            onChange={(v) => patch({ headers: v })} />
        ) },
        { key: "body", label: "Body", children: (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Select data-testid={testIdPrefix + "-body-type"} style={{ width: 140 }} value={value.body.type} disabled={readOnly}
              options={["none", "json", "text", "form"].map((t) => ({ value: t, label: t }))}
              onChange={(t) => patch({ body: { ...value.body, type: t } })} />
            {value.body.type !== "none" && (
              <Input.TextArea data-testid={testIdPrefix + "-body-content"} rows={5} className="tp-mono" value={value.body.content}
                disabled={readOnly} placeholder={value.body.type === "json" ? "{\"合法\": \"JSON\"}" : "文本/表单 k=v&…"}
                onChange={(e) => patch({ body: { ...value.body, content: e.target.value } })} />
            )}
          </Space>
        ) },
        { key: "assert", label: `${assertLabel ?? "断言"}(${value.assertions.length})`, children: (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {assertHint && <Typography.Text type="secondary">{assertHint}</Typography.Text>}
            {value.assertions.map((a, i) => (
              <Space key={i} data-testid={testIdPrefix + "-assert-row"} wrap>
                <Select data-testid={testIdPrefix + "-assert-type-" + i} style={{ width: 150 }} value={a.type} disabled={readOnly}
                  options={ASSERT_TYPES.map((t) => ({
                    value: t.value,
                    label: t.hint ? <Tooltip title={t.hint}><span>{t.label}</span></Tooltip> : t.label,
                    disabled: Boolean(t.hint), // script 断言 1B 才真实执行
                  }))}
                  onChange={(t) => setAssertion(i, { type: t, path: null, expected: null, timeout_ms: null })} />
                {a.type === "json_path_equals" && (
                  <Input data-testid={testIdPrefix + "-assert-path-" + i} style={{ width: 180 }} placeholder="JSONPath，如 $.status" value={a.path ?? ""} disabled={readOnly}
                    onChange={(e) => setAssertion(i, { path: e.target.value })} />
                )}
                {(a.type === "response_time_lt") ? (
                  <InputNumber style={{ width: 140 }} min={1} placeholder="毫秒" value={a.timeout_ms ?? null} disabled={readOnly}
                    addonAfter="ms" onChange={(v) => setAssertion(i, { timeout_ms: Number(v ?? 0) })} />
                ) : (
                  <Input data-testid={testIdPrefix + "-assert-expected-" + i} style={{ width: 200 }} placeholder="期望值" value={String(a.expected ?? "")} disabled={readOnly}
                    onChange={(e) => {
                      const raw = e.target.value;
                      const num = a.type === "status_code" && raw !== "" && /^\d+$/.test(raw);
                      setAssertion(i, { expected: num ? Number(raw) : raw });
                    }} />
                )}
                {!readOnly && (
                  <Button size="small" type="text" danger icon={<DeleteOutlined />}
                    aria-label={"删断言" + i} onClick={() => patch({ assertions: value.assertions.filter((_, j) => j !== i) })} />
                )}
              </Space>
            ))}
            {!readOnly && (
              <Button size="small" type="dashed" block icon={<PlusOutlined />} data-testid={testIdPrefix + "-assert-add"}
                onClick={() => patch({ assertions: [...value.assertions, { type: "status_code", expected: 200 }] })}>
                添加断言
              </Button>
            )}
          </div>
        ) },
      ]} />
      {readOnly && value.assertions.length === 0 && (
        <Typography.Text type="secondary"><Tag>无断言</Tag>调试只发请求不校验，建议至少加一条状态码断言</Typography.Text>
      )}
    </div>
  );
}
