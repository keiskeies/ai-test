// 底部调试抽屉（T20，§11.5.6/§11.7.3）：跑**当前未保存草稿**（scenario_debug，trigger=debug），
// 步骤执行树 + 响应日志；默认高 300，把手可拖 120~60vh。
// 进度来源：T20 用轮询 report_get（拿到的是执行核实时落库的步骤行，running 也在其中）；
// T21 换成 SSE openRunStream 后这里只换数据源，树与详情不动。
// 诚实条款：debug 不回写「最近结果」（Review Focus 11），抽屉展示的就是过程本身。
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Spin, Tag, Tooltip, Typography } from "antd";
import { CloseOutlined } from "@ant-design/icons";
import { reportApi, type ReportDetail, type ReportStepSummary } from "../api/report";
import { sceneApi } from "../api/scene";
import { toGraphV1 } from "./graphOps";
import { kindMeta } from "./stepTypes";
import { STATUSES } from "../shared/runVocab";
import { fmtTime } from "../shared/timefmt";
import { useSceneStore } from "./store";

const MIN_H = 120;

function defaultHeight(): number {
  return Math.min(300, Math.max(MIN_H, Math.round(window.innerHeight * 0.35)));
}

interface StepDetailData {
  step_key: string;
  kind: string;
  status: string;
  detail: Record<string, unknown> | null;
}

export default function DebugDrawer() {
  const open = useSceneStore((s) => s.debug.open);
  const runId = useSceneStore((s) => s.debug.runId);
  const phase = useSceneStore((s) => s.debug.phase); // idle | running | done | error
  const errorText = useSceneStore((s) => s.debug.errorText);
  const closeDebug = useSceneStore((s) => s.closeDebug);
  const [height, setHeight] = useState(defaultHeight);
  const [detail, setDetail] = useState<StepDetailData | null>(null);
  const [report, setReport] = useState<ReportDetail | null>(null);
  const dragRef = useRef<{ startY: number; startH: number } | null>(null);

  // 轮询：running 期间每 600ms 拉一次 report_get（数据源与终态同一条路，口径不分叉）。
  const lastRunId = useRef<string | null>(null);
  useEffect(() => {
    if (lastRunId.current !== runId) {
      // 新一轮 debug / 关闭：旧树先清掉，旧步骤混进新树会演「秒回」假象
      lastRunId.current = runId;
      setReport(null);
      setDetail(null);
    }
    if (!runId || phase !== "running") return;
    let stop = false;
    let timer: ReturnType<typeof setTimeout>;
    const pid = useSceneStore.getState().projectId;
    const poll = async () => {
      try {
        const r = await reportApi.get(pid, runId);
        if (stop) return;
        setReport(r);
        if (["passed", "failed", "error", "cancelled"].includes(r.status)) {
          useSceneStore.getState().finishDebug(r.status);
          return;
        }
      } catch { /* 瞬时失败下一拍再试；终态判定不靠这条 */ }
      if (!stop) timer = setTimeout(poll, 600);
    };
    void poll();
    return () => { stop = true; clearTimeout(timer); };
  }, [runId, phase]);

  const steps: ReportStepSummary[] = report?.steps ?? [];

  // 步骤名来自 summary_graph 快照（graph ⊕ 结果，报告自包含）；缺失回落 step_key。
  const stepNames = useMemo(() => {
    const m = new Map<string, string>();
    const rec = (list: unknown) => {
      if (!Array.isArray(list)) return;
      for (const raw of list) {
        const n = raw as { key?: string; name?: string; children?: unknown; config?: { branches?: { children?: unknown }[] } };
        if (n?.key && n?.name) m.set(n.key, n.name);
        rec(n?.children);
        for (const b of n?.config?.branches ?? []) rec(b?.children);
      }
    };
    rec((report?.summary_graph as { nodes?: unknown } | null)?.nodes);
    return m;
  }, [report]);

  const pickStep = async (s: ReportStepSummary) => {
    const pid = useSceneStore.getState().projectId;
    if (!runId) return;
    try {
      const d = await reportApi.stepDetail({
        project_id: pid, run_id: runId, step_key: s.step_key,
      });
      setDetail({ step_key: d.step_key, kind: d.kind, status: d.status, detail: d.detail });
    } catch {
      setDetail({ step_key: s.step_key, kind: s.kind, status: s.status, detail: null });
    }
  };

  const logs = useMemo(() => {
    const d = detail?.detail as { logs?: string[]; response?: unknown; request?: Record<string, unknown> } | null;
    if (!d) return [];
    const out: string[] = [];
    if (d.request) out.push("→ " + String(d.request.method ?? "GET") + " " + String(d.request.url ?? ""));
    if (d.response !== undefined) out.push("← " + JSON.stringify(d.response));
    for (const l of d.logs ?? []) out.push(l);
    return out;
  }, [detail]);

  if (!open) return null;
  const maxH = Math.round(window.innerHeight * 0.6);
  const badge = phase === "running"
    ? <Tag color="processing" data-testid="debug-run-badge" data-status="running">运行中</Tag>
    : phase === "error"
      ? <Tag color="red" data-testid="debug-run-badge" data-status="error">发起失败</Tag>
      : report
        ? <Tag color={STATUSES[report.status]?.color ?? "default"} data-testid="debug-run-badge"
            data-status={report.status}>
            {STATUSES[report.status]?.label ?? report.status}
          </Tag>
        : null;

  return (
    <div data-testid="debug-drawer" style={{
      height, minHeight: MIN_H, maxHeight: maxH, background: "#fff",
      borderTop: "1px solid #E2E6E9", display: "flex", flexDirection: "column", flexShrink: 0,
    }}>
      {/* 拖把手：120 ~ 60vh（§11.7.3） */}
      <div data-testid="debug-resize"
        onPointerDown={(e) => {
          dragRef.current = { startY: e.clientY, startH: height };
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          if (!dragRef.current) return;
          const dh = dragRef.current.startH + (dragRef.current.startY - e.clientY);
          setHeight(Math.min(maxH, Math.max(MIN_H, dh)));
        }}
        onPointerUp={() => { dragRef.current = null; }}
        style={{ height: 6, cursor: "ns-resize", background: "#F2F6F4", flexShrink: 0 }} />
      <div style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 12px", borderBottom: "1px solid #EBEEF0" }}>
        <Typography.Text strong style={{ fontSize: 13 }}>调试（未保存草稿）</Typography.Text>
        {badge}
        {report?.started_at && (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {fmtTime(report.started_at)} · {report.elapsed_ms ?? "—"}ms
          </Typography.Text>
        )}
        <span style={{ flex: 1 }} />
        {phase === "running" && (
          <Tooltip title="T21 起可取消执行中的运行">
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>轮询进度（T21 换 SSE）</Typography.Text>
          </Tooltip>
        )}
        <Button size="small" type="text" data-testid="debug-drawer-close"
          icon={<CloseOutlined />} onClick={closeDebug} />
      </div>
      {phase === "error" && (
        <div style={{ padding: "8px 12px" }}>
          <Alert type="error" showIcon message="调试没有跑起来" description={errorText ?? "未知错误"} />
        </div>
      )}
      <div style={{ flex: 1, display: "flex", minHeight: 0 }}>
        <div style={{ width: 300, borderRight: "1px solid #EBEEF0", overflow: "auto", padding: "4px 0" }}>
          {phase === "running" && steps.length === 0 && (
            <Spin size="small" style={{ margin: 16 }} data-testid="debug-loading" />
          )}
          {steps.map((s) => {
            const meta = kindMeta(s.kind);
            return (
              <div key={s.step_key} data-testid="debug-step-row" data-key={s.step_key} data-status={s.status}
                onClick={() => void pickStep(s)}
                style={{
                  display: "flex", gap: 8, alignItems: "center", padding: "3px 12px", cursor: "pointer",
                  background: detail?.step_key === s.step_key ? "#EAF6F1" : undefined,
                }}>
                <span style={{ width: 4, alignSelf: "stretch", background: meta.color, borderRadius: 2 }} />
                <Typography.Text style={{ fontSize: 12, flex: 1, minWidth: 0 }}
                  ellipsis={{ tooltip: s.step_key }}>{stepNames.get(s.step_key) || s.subject_name || s.step_key}</Typography.Text>
                <Tag data-testid={"debug-step-status-" + s.step_key}
                  color={STATUSES[s.status]?.color ?? "default"} style={{ marginInlineEnd: 0 }}>
                  {STATUSES[s.status]?.label ?? s.status}
                </Tag>
              </div>
            );
          })}
        </div>
        <div data-testid="debug-step-detail" style={{ flex: 1, overflow: "auto", padding: 8, fontFamily: "Consolas, monospace", fontSize: 12 }}>
          {!detail && (
            <Typography.Text type="secondary">点左边的步骤看请求 / 响应 / 日志。</Typography.Text>
          )}
          {logs.map((l, i) => (
            <div key={i} data-testid="debug-log-line" style={{ whiteSpace: "pre-wrap", wordBreak: "break-all" }}>{l}</div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 供 SceneEditor 调用：把当前**未保存**草稿发给 scenario_debug（§11.5.6 的调试语义）。 */
export async function startDebug(): Promise<void> {
  const s = useSceneStore.getState();
  if (!s.scenario) return;
  s.beginDebug();
  try {
    const out = await sceneApi.debug(s.scenario.id, {
      project_id: s.projectId,
      graph: toGraphV1(s.nodes, s.layout) as unknown as Record<string, unknown>,
      variables: Object.fromEntries(Object.entries(s.variables).filter(([k]) => k !== "")),
      env_id: s.envId,
    });
    useSceneStore.getState().attachDebugRun(out.run_id);
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    useSceneStore.getState().failDebug(msg);
  }
}
