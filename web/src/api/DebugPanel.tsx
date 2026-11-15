// 调试结果面板（§11.4.4 子集）：状态徽标 + 耗时 + 断言卡 + 响应体折叠。
import { Alert, Card, Collapse, Empty, Tag, Typography } from "antd";
import { CheckCircleFilled, CloseCircleFilled } from "@ant-design/icons";
import { statusColor } from "./req";


export interface DebugResult {
  run_id: string;
  ok: boolean;
  passed: boolean;
  status: number | null;
  headers: Record<string, string>;
  body_text: string | null;
  truncated: boolean;
  body_size: number;
  elapsed_ms: number;
  error: string | null;
  assertions: Array<Record<string, unknown>>;
  env_name: string | null;
}

const pretty = (t: string | null): string => {
  if (t == null) return "（无响应体）";
  try { return JSON.stringify(JSON.parse(t), null, 2); } catch { return t; }
};

export default function DebugPanel({ result }: { result: DebugResult | null }) {
  if (!result) {
    return (
      <Card data-testid="debug-panel" size="small" style={{ marginTop: 16 }}>
        <Empty description="点「调试」发送真实请求" image={Empty.PRESENTED_IMAGE_SIMPLE} />
      </Card>
    );
  }
  const badge = result.ok
    ? <Tag data-testid="debug-status" color={statusColor(result.status)}>{result.status}</Tag>
    : <Tag data-testid="debug-status" color="default">请求失败</Tag>;
  const rows = (result.assertions ?? []) as ({ type: string; path?: string; expected?: unknown; timeout_ms?: number } & Record<string, unknown>)[];
  return (
    <Card data-testid="debug-panel" size="small" style={{ marginTop: 16 }}
      title={
        <span style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {badge}
          <Typography.Text type="secondary">{result.elapsed_ms} ms</Typography.Text>
          {result.env_name && <Tag>{result.env_name}</Tag>}
          {result.ok && (result.passed
            ? <Tag color="green">断言全过</Tag>
            : <Tag color="orange">有断言失败</Tag>)}
        </span>
      }
    >
      {result.error && <Alert type="error" showIcon message={result.error} style={{ marginBottom: 12 }} />}
      {rows.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 8, marginBottom: 12 }}>
          {rows.map((a, i) => (
            <Card data-testid="assertion-card" key={i} size="small"
              style={{ background: a.passed ? "#F0FBF6" : "#FEF3F1" }}>
              <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
                {a.passed
                  ? <CheckCircleFilled style={{ color: "#2BA47D" }} />
                  : <CloseCircleFilled style={{ color: "#E5484D" }} />}
                <Typography.Text strong>{a.type}</Typography.Text>
                {a.path && <Typography.Text code>{a.path}</Typography.Text>}
                <Typography.Text type="secondary">期望 {JSON.stringify(a.expected ?? null)}</Typography.Text>
                {"actual" in a && (
                  <Typography.Text type={a.passed ? "secondary" : "danger"}>
                    实际 {JSON.stringify(a.actual ?? null)}
                  </Typography.Text>
                )}
                {typeof a.error === "string" && a.error && (
                  <Typography.Text type="danger">{a.error}</Typography.Text>
                )}
              </div>
            </Card>
          ))}
        </div>
      )}
      <Collapse size="small" items={[
        { key: "body", label: "响应体" + (result.truncated ? "（已截断）" : "") , children: (
          <pre data-testid="debug-body" className="tp-mono" style={{ maxHeight: 320, overflow: "auto", margin: 0 }}>
            {pretty(result.body_text)}
          </pre>
        ) },
        { key: "headers", label: "响应头", children: (
          <pre className="tp-mono" style={{ maxHeight: 200, overflow: "auto", margin: 0 }}>
            {Object.entries(result.headers ?? {}).map(([k, v]) => k + ": " + v).join("\n") || "（无）"}
          </pre>
        ) },
      ]} />
    </Card>
  );
}
