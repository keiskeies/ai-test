// 站内接口文档卡片（P1-8）：把接口定义的 request 从「一坨 JSON.stringify」拆成
// 请求 / 断言 / 响应契约 / 备注 四段给人读。
//
// 数据来源仍然只有 doc-page 出参那一个真相源（ApiDefListRowOut：method/path/description/
// request），本组件**不取数、不造字段**：request 里的每个键都按 req.ts 的 RequestObject
// 逐条认领；认不出的键（脚本、SQL、超时等）统一落在「原始定义（JSON）」里照实展示，
// 不静默丢。非 HTTP 协议（protocol != "http"）的 request 形状不同，同样退回原始 JSON。
import { Space, Tag, Typography } from "antd";
import type { ApiDef } from "../../api/api";
import {
  assertTypeLabel,
  pairsToRows,
  type Assertion,
  type Pair,
  type RequestObject,
  type ResponseContract,
} from "../../api/req";

function Section({ title, testId, children }: {
  title: string; testId: string; children: React.ReactNode;
}) {
  return (
    <div data-testid={testId} style={{ marginTop: 10 }}>
      <Typography.Text strong className="tp-text-sm">{title}</Typography.Text>
      <div style={{ marginTop: 4 }}>{children}</div>
    </div>
  );
}

function Muted({ children }: { children: React.ReactNode }) {
  return <Typography.Text type="secondary" className="tp-text-sm">{children}</Typography.Text>;
}

/** 键值表（参数/请求头/响应头共用）：空表说「无」，不画空壳。 */
function PairList({ pairs, empty, testId }: {
  pairs?: Pair[] | null; empty: string; testId: string;
}) {
  const rows = pairsToRows(pairs);
  if (rows.length === 0) return <Muted>{empty}</Muted>;
  return (
    <div data-testid={testId} style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {rows.map((r, i) => (
        <div key={i} style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "baseline" }}>
          <Typography.Text className="tp-text-sm tp-mono">{r.k || "—"}</Typography.Text>
          <Typography.Text className="tp-text-sm tp-mono" style={{ wordBreak: "break-all" }}>
            {r.v || "—"}
          </Typography.Text>
          {r.required && <Tag color="red" style={{ marginInlineEnd: 0 }}>必填</Tag>}
          {!r.enabled && <Tag style={{ marginInlineEnd: 0 }}>未启用</Tag>}
          {r.description && <Muted>{r.description}</Muted>}
        </div>
      ))}
    </div>
  );
}

function JsonBlock({ value, testId }: { value: unknown; testId?: string }) {
  return (
    <pre data-testid={testId} className="tp-text-sm tp-mono" style={{
      margin: 0, background: "var(--tp-bg-layout)", padding: 10,
      borderRadius: "var(--tp-radius-lg)", whiteSpace: "pre-wrap", wordBreak: "break-all",
    }}>
      {typeof value === "string" ? value : JSON.stringify(value ?? null, null, 2)}
    </pre>
  );
}

function authText(req: RequestObject): string {
  const a = req.auth;
  if (!a || !a.type || a.type === "none") return "无";
  if (a.type === "basic") return "Basic（用户名 " + (a.config?.username || "未填") + "）";
  if (a.type === "bearer") return "Bearer Token";
  return a.type;
}

function AssertionList({ items }: { items?: Assertion[] | null }) {
  const list = items ?? [];
  if (list.length === 0) return <Muted>没有声明断言</Muted>;
  return (
    <div data-testid="api-doc-assertion-list" style={{ display: "flex", flexDirection: "column", gap: 2 }}>
      {list.map((a, i) => (
        <div key={i} style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "baseline" }}>
          <Tag style={{ marginInlineEnd: 0 }}>{assertTypeLabel(a.type)}</Tag>
          {a.enabled === false && <Tag style={{ marginInlineEnd: 0 }}>未启用</Tag>}
          {a.path ? <Typography.Text className="tp-text-sm tp-mono">{a.path}</Typography.Text> : null}
          {a.expected !== undefined && a.expected !== null && (
            <Typography.Text className="tp-text-sm tp-mono" style={{ wordBreak: "break-all" }}>
              {typeof a.expected === "string" ? a.expected : JSON.stringify(a.expected)}
            </Typography.Text>
          )}
          {a.code ? <Muted>（脚本断言，{a.code.length} 字符）</Muted> : null}
        </div>
      ))}
    </div>
  );
}

function ResponseSection({ contract }: { contract?: ResponseContract | null }) {
  const headers = contract?.headers ?? [];
  const examples = contract?.examples ?? [];
  if (!contract || (headers.length === 0 && examples.length === 0)) {
    return <Muted>未声明响应契约</Muted>;
  }
  return (
    <>
      <div style={{ marginTop: 6 }}>
        <Muted>响应头</Muted>
        <div style={{ marginTop: 4 }}>
          <PairList pairs={headers} empty="未声明响应头" testId="api-doc-response-headers" />
        </div>
      </div>
      <div style={{ marginTop: 8 }}>
        <Muted>响应示例（{examples.length} 条）</Muted>
        {examples.length === 0 ? <div style={{ marginTop: 4 }}><Muted>未声明响应示例</Muted></div>
          : examples.map((ex, i) => (
            <div key={i} data-testid="api-doc-response-example" style={{ marginTop: 6 }}>
              <Space size={6} wrap>
                <Tag color="blue" style={{ marginInlineEnd: 0 }}>{String(ex.status)}</Tag>
                {ex.description ? <Typography.Text className="tp-text-sm">{ex.description}</Typography.Text> : null}
              </Space>
              {(ex.headers?.length ?? 0) > 0 && (
                <div style={{ marginTop: 4 }}>
                  <PairList pairs={ex.headers} empty="" testId="api-doc-example-headers" />
                </div>
              )}
              {ex.body ? (
                <div style={{ marginTop: 4 }}><JsonBlock value={ex.body} testId="api-doc-example-body" /></div>
              ) : null}
            </div>
          ))}
      </div>
    </>
  );
}

export default function ApiDocCard({ def }: { def: ApiDef }) {
  const req = (def.request ?? null) as RequestObject | null;
  const isHttp = !def.protocol || def.protocol === "http";
  return (
    <div data-testid="api-doc-card">
      {def.description ? (
        <Section title="备注" testId="api-doc-remark">
          <Typography.Paragraph className="tp-text-sm" type="secondary" style={{ marginBottom: 0 }}>
            {def.description}
          </Typography.Paragraph>
        </Section>
      ) : null}
      {(def.tags?.length ?? 0) > 0 ? (
        <Section title="标签" testId="api-doc-tags">
          <Space size={4} wrap>
            {(def.tags ?? []).map((t) => <Tag key={t} style={{ marginInlineEnd: 0 }}>{t}</Tag>)}
          </Space>
        </Section>
      ) : null}

      <Section title="请求" testId="api-doc-request">
        {!req || !isHttp ? (
          <Muted>{req ? "非 HTTP 协议，请求定义见原始 JSON" : "未配置请求定义"}</Muted>
        ) : (
          <>
            <Space size={6} wrap data-testid="api-doc-request-line">
              <Tag color="blue" style={{ marginInlineEnd: 0 }}>{def.method}</Tag>
              <Typography.Text className="tp-text-sm tp-mono" data-testid="api-doc-request-url">
                {req.url || "—"}
              </Typography.Text>
            </Space>
            <div style={{ marginTop: 6 }} data-testid="api-doc-params">
              <Muted>查询参数</Muted>
              <div style={{ marginTop: 4 }}>
                <PairList pairs={req.params} empty="无查询参数" testId="api-doc-param-list" />
              </div>
            </div>
            <div style={{ marginTop: 6 }} data-testid="api-doc-path-params">
              <Muted>路径参数</Muted>
              <div style={{ marginTop: 4 }}>
                <PairList pairs={req.path_params} empty="无路径参数" testId="api-doc-path-param-list" />
              </div>
            </div>
            <div style={{ marginTop: 6 }} data-testid="api-doc-headers">
              <Muted>请求头</Muted>
              <div style={{ marginTop: 4 }}>
                <PairList pairs={req.headers} empty="无请求头" testId="api-doc-header-list" />
              </div>
            </div>
            <div style={{ marginTop: 6 }} data-testid="api-doc-auth">
              <Muted>认证：</Muted>
              <Typography.Text className="tp-text-sm">{authText(req)}</Typography.Text>
            </div>
            <div style={{ marginTop: 6 }} data-testid="api-doc-body">
              <Muted>请求体：{req.body?.type ?? "none"}</Muted>
              {req.body && req.body.type !== "none" && req.body.content ? (
                <div style={{ marginTop: 4 }}>
                  <JsonBlock value={req.body.content} testId="api-doc-body-content" />
                </div>
              ) : (
                <div style={{ marginTop: 4 }}><Muted>无请求体</Muted></div>
              )}
            </div>
          </>
        )}
      </Section>

      {req && isHttp ? (
        <Section title="断言" testId="api-doc-assertions">
          <AssertionList items={req.assertions} />
        </Section>
      ) : null}

      <Section title="响应" testId="api-doc-response">
        {req && isHttp ? <ResponseSection contract={req.response} />
          : <Muted>未声明响应契约</Muted>}
      </Section>

      {req ? (
        <details data-testid="api-doc-raw-details" style={{ marginTop: 10 }}>
          <summary className="tp-text-sm" style={{ cursor: "pointer" }}>原始定义（JSON）</summary>
          <div style={{ marginTop: 6 }}>
            <JsonBlock value={def.request ?? {}} testId="api-doc-raw" />
          </div>
        </details>
      ) : null}
    </div>
  );
}
