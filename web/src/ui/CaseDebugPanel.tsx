// UI / ADB 详情调试面板的共享壳（W1）：两处此前近 90% 逐字重复（截图、时间线、
// 变量快照、断言卡、拖把手、空态/失败态）。这里收成一份，差异全部走 props：
// testid 前缀、文案、header 徽标、停靠方式、行距。行为门（!running / !error 等）
// 与原文逐条保留，避免回归测试语义漂移。
import { useMemo, type ReactNode } from "react";
import { Alert, Button, Empty, Space, Tag, Typography } from "antd";
import DebugPanel, { type DebugResult } from "../api/DebugPanel";
import { CloseOutlined } from "./icons";
import EmptyState from "./EmptyState";
import { fetchArtifactBlob } from "../shared/artifactSrc";
import { STATUSES } from "../shared/runVocab";
import { assertionRows, cmdRows, shotsByStep, DEBUG_ROW } from "./debugRows";
import { useResizableDrawer } from "./useResizableDrawer";
import { useEffect, useState } from "react";
import ScrollArea from "./ScrollArea";

/** UI / ADB 运行回执的共同字段（mode/device 是 ADB 专属，由 headerExtras 传入）。 */
export interface CaseDebugResult {
  run_id: string;
  status: string;
  ok: boolean;
  passed: boolean;
  elapsed_ms: number;
  error: string | null;
  vars: Record<string, string>;
  commands: Record<string, unknown>[];
  artifacts: Array<{
    kind: string; step_key: string; ref: string; bytes: number; reason?: string | null;
  }>;
  env_name?: string | null;
}

export interface CaseDebugPanelConfig {
  panelTestId: string;
  resizeTestId: string;
  badgeTestId: string;
  noteTestId: string;
  closeTestId: string;
  reportTestId: string;
  varsTestId: string;
  rowTestId: string;
  messageTestIdPrefix: string;
  shotTestIdPrefix: string;
  label: string;
  timelineLabel: string;
  runningText: string;
  emptyText: string;
  varsEmptyNote: string;
  /** ADB 侧传 mode/device 徽标；UI 侧不传。 */
  headerExtras?: ReactNode;
  headerPadding?: string;
  headerWrap?: boolean;
  rowPadding?: string;
  spaceSize?: number;
  sticky?: boolean;
  /** 断言卡 env_name 字段：UI 有值，ADB 照实缺失传 null。 */
  assertEnvName?: string | null;
  /** 偏好键后缀，按面板区分（projectId 由 usePersistedUiState 前缀隔离）。 */
  storageKey: string;
}

/** 截图缩略：blob → objectURL → <img>，卸载 revoke（谁创建谁释放）。 */
function ShotImg({ runId, name, projectId, testId }: {
  runId: string; name: string; projectId: string; testId: string;
}) {
  const [url, setUrl] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let dead = false;
    let created: string | null = null;
    void fetchArtifactBlob(runId, name, { projectId, silent: true })
      .then((u) => {
        if (dead) { URL.revokeObjectURL(u); return; }
        created = u;
        setUrl(u);
      })
      .catch((e: unknown) => { if (!dead) setErr((e as Error)?.message ?? "截图取不到"); });
    return () => { dead = true; if (created) URL.revokeObjectURL(created); };
  }, [runId, name, projectId]);
  if (err) return <Typography.Text className="tp-text-sm" type="danger">{err}</Typography.Text>;
  if (!url) return <Typography.Text className="tp-text-sm" type="secondary">截图加载中…</Typography.Text>;
  return (
    <img data-testid={testId} src={url} alt={name}
      style={{ maxWidth: 260, maxHeight: 150, border: "1px solid var(--tp-border)", borderRadius: "var(--tp-radius-sm)" }} />
  );
}

export default function CaseDebugPanel({
  result, running, error, note, projectId, onClose, config,
}: {
  result: CaseDebugResult | null;
  running: boolean;
  error: string | null;
  note: string | null;
  projectId: string;
  onClose: () => void;
  config: CaseDebugPanelConfig;
}) {
  const c = config;
  const drawer = useResizableDrawer({ storageKey: c.storageKey, projectId, label: `调整${c.label}高度` });
  const rows = useMemo(() => cmdRows(result?.commands ?? []), [result]);
  const shots = useMemo(() => shotsByStep(result?.artifacts ?? []), [result]);
  const assertResult: DebugResult | null = result ? {
    run_id: result.run_id,
    ok: result.ok,
    passed: result.passed,
    status: null,
    headers: {},
    body_text: null,
    truncated: false,
    body_size: 0,
    elapsed_ms: result.elapsed_ms,
    error: result.error,
    assertions: assertionRows(result.commands),
    env_name: c.assertEnvName ?? null,
  } : null;
  const meta = result ? STATUSES[result.status] : null;
  const varsCount = result ? Object.keys(result.vars ?? {}).length : 0;

  return (
    <div data-testid={c.panelTestId} style={{
      ...(c.sticky ? { position: "sticky" as const, bottom: 0, zIndex: 5 } : {}),
      height: drawer.height, minHeight: drawer.minHeight, maxHeight: drawer.maxHeight,
      background: "var(--tp-bg-container)", borderTop: "1px solid var(--tp-border)",
      display: "flex", flexDirection: "column", flexShrink: 0,
    }}>
      <div data-testid={c.resizeTestId} {...drawer.handleProps} style={drawer.handleStyle}>
        <div style={drawer.handleBarStyle} />
      </div>
      <div style={{ display: "flex", alignItems: "center", gap: 8,
        padding: c.headerPadding ?? "8px 12px", borderBottom: "1px solid var(--tp-split)",
        flexShrink: 0, flexWrap: c.headerWrap ? "wrap" : "nowrap" }}>
        <Typography.Text className="tp-text-md" strong>{c.label}</Typography.Text>
        {running && <Tag color="processing" data-testid={c.badgeTestId}>运行中</Tag>}
        {!running && error && (
          <Tag color="red" data-testid={c.badgeTestId} data-status="error">发起失败</Tag>
        )}
        {!running && !error && result && (
          <Tag color={meta?.color ?? "default"} data-testid={c.badgeTestId} data-status={result.status}>
            {meta?.label ?? result.status}
          </Tag>
        )}
        {result && !running && (
          <Typography.Text className="tp-text-sm" type="secondary">{result.elapsed_ms}ms</Typography.Text>
        )}
        {c.headerExtras}
        {result && (
          <Typography.Link data-testid={c.reportTestId} href={"#/reports/" + result.run_id}>
            查看报告
          </Typography.Link>
        )}
        <span style={{ flex: 1 }} />
        <Button size="small" type="text" data-testid={c.closeTestId}
          icon={<CloseOutlined />} onClick={onClose} />
      </div>
      {note && !running && (
        <div className="tp-text-sm" data-testid={c.noteTestId}
          style={{ padding: "8px 12px", color: "var(--tp-text-2)", borderBottom: "1px solid var(--tp-split)", flexShrink: 0 }}>
          {note}
        </div>
      )}
      {error && !running && (
        <div style={{ padding: "8px 12px" }}>
          <Alert type="error" showIcon message="调试没有发起" description={error} />
        </div>
      )}
      <ScrollArea fill label="调试输出">
        {running && (
          <Typography.Text type="secondary" style={{ display: "block", padding: 12 }}>
            {c.runningText}
          </Typography.Text>
        )}
        {!running && !result && !error && (
          <EmptyState compact title={c.emptyText} />
        )}
        {result && !running && (
          <div style={{ padding: 8 }}>
            <Typography.Text className="tp-text-sm" strong>{c.timelineLabel}</Typography.Text>
            {rows.map((r) => (
              <div key={r.id} data-testid={c.rowTestId} data-id={r.id} data-status={r.status}
                style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap",
                  padding: c.rowPadding ?? "8px 8px", borderBottom: "1px dashed var(--tp-split)" }}>
                <Typography.Text className="tp-text-sm" style={{ width: DEBUG_ROW.idW }}>{r.id}</Typography.Text>
                <Typography.Text className="tp-text-sm" style={{ width: DEBUG_ROW.typeW }}>{r.type}</Typography.Text>
                <Tag style={{ marginInlineEnd: 0 }}
                  color={r.status === "pass" ? "green" : r.status === "fail" ? "orange"
                    : r.status === "error" ? "red" : "default"}>{r.status}</Tag>
                <Typography.Text className="tp-text-sm" type="secondary"
                  style={{ width: DEBUG_ROW.elapsedW }}>{r.elapsed_ms}ms</Typography.Text>
                <span className="tp-text-sm" data-testid={c.messageTestIdPrefix + r.id}
                  style={{ color: "var(--tp-text-2)", flex: 1, minWidth: 120 }}>{r.message}</span>
                {(shots[r.id]?.length ?? 0) > 0 && (
                  <Space size={c.spaceSize ?? 8} wrap style={{ width: "100%", paddingLeft: DEBUG_ROW.indent }}>
                    {shots[r.id].map((s, i) => (
                      <span key={i} style={{ display: "inline-flex", flexDirection: "column", gap: 2 }}>
                        <ShotImg runId={result.run_id} name={s.name} projectId={projectId}
                          testId={c.shotTestIdPrefix + r.id} />
                        <Typography.Text className="tp-text-xs" type="secondary">{s.reason}</Typography.Text>
                      </span>
                    ))}
                  </Space>
                )}
              </div>
            ))}
            <div className="tp-text-sm" data-testid={c.varsTestId} style={{ marginTop: 8 }}>
              <Typography.Text className="tp-text-sm" strong>变量快照（{varsCount}）</Typography.Text>
              {varsCount === 0 ? (
                <Typography.Text type="secondary"> {c.varsEmptyNote}</Typography.Text>
              ) : (
                Object.entries(result.vars).map(([k, v]) => (
                  <div key={k}><Typography.Text code>{"${" + k + "}"}</Typography.Text> = {v}</div>
                ))
              )}
            </div>
            {assertResult && <DebugPanel result={assertResult} />}
          </div>
        )}
      </ScrollArea>
    </div>
  );
}
