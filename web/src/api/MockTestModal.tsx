// Mock 单规则/服务试匹配（0127 / P0-1）：填入站请求 → 看命中哪条规则 + 渲染后的响应
// （状态码/响应头/正文/编码/变量/脚本日志）。ApiMockTab 与 mock.tsx 共用。
import { useEffect, useState } from "react";
import { Alert, Input, Select, Space, Typography, message } from "antd";
import ModalShell from "../ui/ModalShell";
import { ApiErr } from "./client";
import { mockApi, type MockRenderedResponse, type MockRule } from "./mock";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "ANY"];

export default function MockTestModal({ open, projectId, serviceId, title, initialMethod = "GET",
  initialPath = "/", ruleId, onClose }: {
  open: boolean;
  projectId: string;
  serviceId: string;
  title: string;
  initialMethod?: string;
  initialPath?: string;
  /** 传了只用于展示标题归属（后端按服务整体试匹配，天然包含该规则） */
  ruleId?: string;
  onClose: () => void;
}) {
  const [method, setMethod] = useState(initialMethod === "ANY" ? "GET" : initialMethod);
  const [path, setPath] = useState(initialPath);
  const [headers, setHeaders] = useState("{}");
  const [params, setParams] = useState("{}");
  const [rest, setRest] = useState("{}");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [hit, setHit] = useState<MockRule | null>(null);
  const [matched, setMatched] = useState<boolean | null>(null);
  const [resp, setResp] = useState<MockRenderedResponse | null>(null);

  useEffect(() => {
    if (!open) return;
    setMethod(initialMethod === "ANY" ? "GET" : initialMethod);
    setPath(initialPath);
    setHeaders("{}"); setParams("{}"); setRest("{}"); setBody("");
    setBusy(false); setErr(null); setHit(null); setMatched(null); setResp(null);
  }, [open, initialMethod, initialPath, ruleId]);

  function parseObj(text: string, label: string): Record<string, string> | null {
    if (!text.trim()) return {};
    try {
      const v = JSON.parse(text) as unknown;
      if (!v || typeof v !== "object" || Array.isArray(v)) {
        message.warning(label + " 必须是 JSON 对象"); return null;
      }
      const out: Record<string, string> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) out[k] = String(val ?? "");
      return out;
    } catch {
      message.warning(label + " 必须是合法 JSON 对象"); return null;
    }
  }

  async function run(): Promise<void> {
    const h = parseObj(headers, "请求头");
    if (h === null) return;
    const q = parseObj(params, "Query 参数");
    if (q === null) return;
    const r = parseObj(rest, "REST 参数");
    if (r === null) return;
    setBusy(true); setErr(null);
    try {
      const out = await mockApi.testRule(projectId, serviceId, method, path, {
        req_headers: h, req_params: q, req_rest: r,
        ...(body.trim() ? { req_body: body } : {}),
      });
      setMatched(out.matched); setHit(out.rule); setResp(out.response ?? null);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "测试失败");
      setMatched(null); setHit(null); setResp(null);
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} centered size="lg" destroyOnHidden
      title={title} okText="发送测试" cancelText="关闭"
      okButtonProps={{ loading: busy, "data-testid": "mock-test-send" }}
      onOk={() => void run()}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <Space size={8} wrap>
          <Select data-testid="mock-test-method" style={{ width: 100 }} value={method}
            onChange={setMethod} options={METHODS.map((m) => ({ value: m, label: m }))} />
          <Input data-testid="mock-test-path" style={{ width: 320 }} value={path}
            placeholder="入站请求路径（不含 /mock/{serviceId}）"
            onChange={(e) => setPath(e.target.value)} />
        </Space>
        <Space size={8} wrap style={{ width: "100%" }}>
          <div style={{ width: 260 }}>
            <Typography.Text className="tp-text-sm">请求头（JSON）</Typography.Text>
            <Input.TextArea rows={2} data-testid="mock-test-headers" style={{ fontFamily: "monospace" }}
              value={headers} onChange={(e) => setHeaders(e.target.value)} />
          </div>
          <div style={{ width: 260 }}>
            <Typography.Text className="tp-text-sm">Query 参数（JSON）</Typography.Text>
            <Input.TextArea rows={2} data-testid="mock-test-params" style={{ fontFamily: "monospace" }}
              value={params} onChange={(e) => setParams(e.target.value)} />
          </div>
          <div style={{ width: 200 }}>
            <Typography.Text className="tp-text-sm">REST 参数（JSON）</Typography.Text>
            <Input.TextArea rows={2} data-testid="mock-test-rest" style={{ fontFamily: "monospace" }}
              value={rest} onChange={(e) => setRest(e.target.value)} />
          </div>
        </Space>
        <div>
          <Typography.Text className="tp-text-sm">请求体（原样发送，JSON 时用于 body 条件与变量）</Typography.Text>
          <Input.TextArea rows={3} data-testid="mock-test-body" style={{ fontFamily: "monospace" }}
            value={body} onChange={(e) => setBody(e.target.value)} />
        </div>
        {err && <Alert type="error" showIcon message={err} />}
        {matched === false && (
          <Alert type="warning" showIcon data-testid="mock-test-miss"
            message="没有命中任何规则（公开入口会回 404）" />
        )}
        {matched === true && hit && (
          <div data-testid="mock-test-hit">
            <Typography.Text strong>
              命中：{hit.name}（{hit.method} {hit.path} · {hit.status_code}）
            </Typography.Text>
            {resp && (
              <div data-testid="mock-test-response" style={{ marginTop: 8 }}>
                <Space size={6} wrap>
                  <Typography.Text code>HTTP {resp.status_code}</Typography.Text>
                  <Typography.Text type="secondary" className="tp-text-sm">
                    {resp.body_type} · {resp.encode} · {resp.media_type}
                  </Typography.Text>
                </Space>
                <pre className="tp-mono tp-text-sm" style={{ margin: "6px 0", maxHeight: 160,
                  overflow: "auto", background: "var(--tp-bg-layout)", padding: 8 }}>
                  {JSON.stringify(resp.headers, null, 2)}
                </pre>
                <pre data-testid="mock-test-body-out" className="tp-mono tp-text-sm"
                  style={{ margin: "6px 0", maxHeight: 220, overflow: "auto",
                    background: "var(--tp-bg-layout)", padding: 8 }}>
                  {resp.body || "（空响应体）"}
                </pre>
                {Object.keys(resp.variables || {}).length > 0 && (
                  <Typography.Text type="secondary" className="tp-text-sm"
                    data-testid="mock-test-vars">
                    变量：{Object.entries(resp.variables).map(([k, v]) => k + "=" + v).join(" · ")}
                  </Typography.Text>
                )}
                {(resp.console ?? []).length > 0 && (
                  <pre data-testid="mock-test-console" className="tp-mono tp-text-sm"
                    style={{ margin: "6px 0", maxHeight: 120, overflow: "auto",
                      background: "var(--tp-bg-layout)", padding: 8 }}>
                    {resp.console.join("\n")}
                  </pre>
                )}
                {(resp.notes ?? []).length > 0 && (
                  <Alert type="warning" showIcon data-testid="mock-test-notes"
                    message={resp.notes.join("；")} />
                )}
              </div>
            )}
          </div>
        )}
      </Space>
    </ModalShell>
  );
}
