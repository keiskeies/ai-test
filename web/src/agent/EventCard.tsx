// 事件卡（§11.3 最小子集 / §11.4.30 视觉）：USER/THINKING/TEXT/TOOL_*/USAGE/ERROR/APPROVAL_REQ。
import { useState } from "react";
import { Alert, Collapse, Tag, Typography } from "antd";
import { ApiOutlined, CheckCircleOutlined, ClockCircleOutlined, UserOutlined } from "@ant-design/icons";
import ReactMarkdown from "react-markdown";
import type { AgentEvent } from "./sse";

export type EffectMap = Record<string, "read" | "write" | "destructive">;

function pretty(x: unknown): string {
  try {
    return JSON.stringify(x, null, 2);
  } catch {
    return String(x);
  }
}

function JsonBlock({ value }: { value: unknown }) {
  return (
    <pre data-testid="tool-json" className="tp-mono" style={{ background: "#F6F8F7", padding: 8, borderRadius: 6, fontSize: 12, margin: 0, overflow: "auto", maxHeight: 260 }}>
      {pretty(value)}
    </pre>
  );
}

export default function EventCard({ ev, effects }: { ev: AgentEvent; effects: EffectMap }) {
  const p = ev.payload ?? {};
  const kind = ev.type;

  if (kind === "USER") {
    return (
      <div data-testid="event-card" style={{ display: "flex", gap: 8, justifyContent: "flex-end", margin: "8px 0" }}>
        <div style={{ background: "#EAF6F1", border: "1px solid #CFE9DD", borderRadius: 10, padding: "8px 12px", maxWidth: "78%" }}>
          <Typography.Text style={{ whiteSpace: "pre-wrap" }}>{String(p.text ?? "")}</Typography.Text>
        </div>
        <UserOutlined style={{ color: "#5F6B76", marginTop: 6 }} />
      </div>
    );
  }

  if (kind === "THINKING") {
    return (
      <div data-testid="event-card" style={{ margin: "6px 0" }}>
        <span data-testid="event-kind" className="tp-evkind">THINKING</span>
        <Collapse ghost size="small" items={[{
          key: "t",
          label: (
            <Typography.Paragraph type="secondary" italic style={{ fontSize: 13, marginBottom: 0 }} ellipsis={{ rows: 2 }}>
              💭 {String(p.text ?? "")}
            </Typography.Paragraph>
          ),
          children: (
            <Typography.Text type="secondary" italic style={{ fontSize: 13, whiteSpace: "pre-wrap" }}>
              {String(p.text ?? "")}
            </Typography.Text>
          ),
        }]} />
      </div>
    );
  }

  if (kind === "TEXT") {
    return (
      <div data-testid="event-card" style={{ margin: "8px 0" }}>
        <span data-testid="event-kind" className="tp-evkind">TEXT</span>
        <div className="tp-md" style={{ fontSize: 14 }}>
          <ReactMarkdown>{String(p.text ?? "")}</ReactMarkdown>
        </div>
      </div>
    );
  }

  if (kind === "TOOL_CALL" || kind === "TOOL_RESULT") {
    const name = String(p.tool_name ?? "");
    const eff = effects[name] ?? "read";
    const color = eff === "read" ? "#1677ff" : "#D46B08";
    const ok = p.ok === undefined ? null : Boolean(p.ok);
    return (
      <div data-testid="event-card" style={{
        margin: "8px 0", border: "1px solid " + (eff === "read" ? "#D6E4FF" : "#FFE7BA"),
        borderLeft: "3px solid " + color, borderRadius: 8, padding: "8px 12px", background: "#fff",
      }}>
        <Typography.Text data-testid="event-kind" className="tp-evkind">{kind}</Typography.Text>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <ApiOutlined style={{ color }} />
          <Typography.Text strong style={{ fontSize: 13 }}>
            {kind === "TOOL_CALL" ? "调用" : "结果"} 
          </Typography.Text>
          <Typography.Text className="tp-mono" style={{ fontSize: 13, color }}>{name}</Typography.Text>
          <Tag color={eff === "read" ? "blue" : "orange"} style={{ marginInlineStart: 4 }}>
            {eff === "read" ? "只读" : eff === "write" ? "写入" : "破坏性"}
          </Tag>
          {ok !== null && (
            <Tag color={ok ? "green" : "red"} style={{ marginInlineEnd: 0 }} icon={<CheckCircleOutlined />}>
              {ok ? "成功" : "失败"}
            </Tag>
          )}
        </div>
        <div style={{ marginTop: 6 }}>
          <Collapse
            ghost
            size="small"
            items={[
              ...(kind === "TOOL_CALL"
                ? [{ key: "args", label: <span data-testid="tool-expand">参数 JSON</span>, children: <JsonBlock value={p.args ?? {}} /> }]
                : []),
              ...(kind === "TOOL_RESULT"
                ? [{
                    key: "res",
                    label: <span data-testid="tool-expand">返回 JSON</span>,
                    children: p.ok === false ? <JsonBlock value={{ error: p.error }} /> : <JsonBlock value={p.content ?? {}} />,
                  }]
                : []),
            ]}
          />
        </div>
      </div>
    );
  }

  if (kind === "APPROVAL_REQ") {
    return (
      <div data-testid="event-card" style={{ margin: "8px 0" }}>
        <span data-testid="event-kind" className="tp-evkind">APPROVAL_REQ</span>
        <div data-testid="approval-card" style={{ border: "1px dashed #D46B08", background: "#FFF8EF", borderRadius: 8, padding: "10px 12px" }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <ClockCircleOutlined style={{ color: "#D46B08" }} />
            <Typography.Text strong>等待审批：写工具 </Typography.Text>
            <Typography.Text className="tp-mono" style={{ color: "#D46B08" }}>{String(p.tool_name ?? "")}</Typography.Text>
          </div>
          <div style={{ marginTop: 6 }}>
            <JsonBlock value={p.args ?? {}} />
          </div>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            暂不支持在页面上批准（审批门按蓝图 §14 属二期）。可点「中断」结束本轮，或切 FULL 模式重试。
          </Typography.Text>
        </div>
      </div>
    );
  }

  if (kind === "USAGE") {
    return (
      <div data-testid="event-card" style={{ margin: "8px 0" }}>
        <span data-testid="event-kind" className="tp-evkind">USAGE</span>
        <div data-testid="usage-bar" style={{ background: "#F6F8F7", borderRadius: 6, padding: "4px 10px", display: "inline-flex", gap: 12, fontSize: 12, color: "#5F6B76" }}>
          <span>输入 {String(p.input_tokens ?? 0)} tokens</span>
          <span>输出 {String(p.output_tokens ?? 0)} tokens</span>
        </div>
      </div>
    );
  }

  if (kind === "ERROR") {
    return (
      <div data-testid="event-card" style={{ margin: "8px 0" }}>
        <span data-testid="event-kind" className="tp-evkind">ERROR</span>
        <Alert type="error" showIcon message={String(p.message ?? p.reason ?? "运行出错")} style={{ borderRadius: 8 }} />
      </div>
    );
  }

  // RUN_END / APPROVAL_DECISION / COMPACT_NOTE 等：不渲染卡片（RUN_END 仅作状态信号）
  return null;
}
