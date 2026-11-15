// 报告详情（T22，§11.4.16/§11.7.4）：概览卡 → 左步骤树 300 → 中只读结果画布 → 右步骤详情 420。
// 只读画布复用编辑器的 Canvas：store.loadReport 把 summary_graph（graph ⊕ result 快照）
// 灌进同一状态机，结果着色走 run.stepStatus 这条现成通路——编辑器的呼吸高亮和报告的
// 终态着色是同一支笔，不存在「报告画的颜色和执行时不一样」的第二套口径。
// 数据全部来自报告快照：场景 purge 后这里照样整树上色（Review Focus 10 自包含承诺）。
// 诚实条款：running 的报告轮询到终态；stats.rerun_of 存在就明说是单步重跑的报告。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Alert, Button, Card, Descriptions, Space, Spin, Table, Tag, Tooltip, Typography, message } from "antd";
import { RedoOutlined } from "@ant-design/icons";
import ProjectGate from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { reportApi, type ReportDetail as ReportDetailData, type ReportStepSummary } from "../api/report";
import { sceneApi } from "../api/scene";
import CodeEditor from "../components/CodeEditor";
import { fmtTime } from "../shared/timefmt";
import { STEP_STATUSES, STATUSES, TRIGGERS } from "../shared/runVocab";
import { fetchArtifactBlob } from "../shared/artifactSrc";
import { PassRing } from "./reports";
import Canvas from "../scene/Canvas";
import { useSceneStore } from "../scene/store";

interface AssertRow {
  type?: string; passed?: boolean; expected?: unknown; actual?: unknown; error?: string | null;
  // R88：公共断言的求值行合进步骤明细，scope="common" 标记「这条来自场景级门」——
  // 处置动作不同（改场景 vs 改这一步），所以必须看得见来源，但不能另起一张卡。
  scope?: string;
}

/** 步骤详情请求的四态：没选 / 在取 / 取到了 / 取失败。
 *  失败与「没取到所以是 null」必须可分辨——catch 里 setStep(null) 会把
 *  「取不到」演成「正在取」（永久转圈），比演成「没有」更难被发现。 */
type StepLoad =
  | { kind: "none" }
  | { kind: "loading" }
  | { kind: "ok"; data: Awaited<ReturnType<typeof reportApi.stepDetail>> }
  | { kind: "error" };

function childKeys(steps: ReportStepSummary[]): Map<string, ReportStepSummary[]> {
  const m = new Map<string, ReportStepSummary[]>();
  for (const s of steps) {
    if (!s.parent_step_key) continue;
    const list = m.get(s.parent_step_key) ?? [];
    list.push(s);
    m.set(s.parent_step_key, list);
  }
  return m;
}

function StepTree(props: { steps: ReportStepSummary[]; active: string | null; onPick: (k: string) => void }) {
  const byParent = useMemo(() => childKeys(props.steps), [props.steps]);
  const rows: Array<{ s: ReportStepSummary; depth: number }> = [];
  const rec = (parent: string | null, depth: number) => {
    const list = parent === null
      ? props.steps.filter((s) => !s.parent_step_key)
      : byParent.get(parent) ?? [];
    for (const s of list) {
      rows.push({ s, depth });
      rec(s.step_key, depth + 1);
    }
  };
  rec(null, 0);
  return (
    <div style={{ overflow: "auto" }}>
      {rows.map(({ s, depth }) => {
        const m = STEP_STATUSES[s.status] ?? { label: s.status, color: "default" as const };
        return (
          <div key={s.step_key + ":" + s.row_no} data-testid="report-step-row"
            data-key={s.step_key} data-status={s.status}
            onClick={() => props.onPick(s.step_key)}
            style={{
              display: "flex", gap: 6, alignItems: "center", cursor: "pointer",
              padding: "4px 8px 4px " + (8 + depth * 14) + "px",
              background: props.active === s.step_key ? "#EAF6F1" : undefined,
            }}>
            <Typography.Text style={{ fontSize: 12, flex: 1, minWidth: 0 }}
              ellipsis={{ tooltip: s.step_key }}>
              {s.subject_name || s.step_key}
            </Typography.Text>
            {/* 数据集步：行进度 3/10（§11.7.4 折叠语义：一行看完整个展开） */}
            {s.total_rows != null && s.total_rows > 0 && (
              <Typography.Text type="secondary" style={{ fontSize: 11 }} className="tp-mono">
                {(s.pass_rows ?? 0) + "/" + s.total_rows}
              </Typography.Text>
            )}
            <Tag color={m.color} style={{ marginInlineEnd: 0 }}>{m.label}</Tag>
          </div>
        );
      })}
    </div>
  );
}

/** 制品取字节的三态：没取到 ≠ 取到了（装成绿图正是本任务要防的失败模式）。 */
type BlobLoad = { kind: "loading" } | { kind: "ok"; url: string } | { kind: "error"; message: string };

/**
 * SCREENSHOT 制品：带鉴权 fetch → objectURL → <img> 内联（R107 + T8 魔数嗅探）。
 * 裸 href 点开是 401（Step 0 实测），objectURL 是唯一既带 token 又能内联渲染的路。
 * 取字节失败就如实报错 + 重试，**不许**留一张碎图标或装绿。
 */
function ArtifactImage({ runId, pid, name }: { runId: string; pid: string; name: string }) {
  const [st, setSt] = useState<BlobLoad>({ kind: "loading" });
  const urlRef = useRef<string | null>(null);
  const load = useCallback(() => {
    let dead = false;
    setSt({ kind: "loading" });
    fetchArtifactBlob(runId, name, { projectId: pid })
      .then((url) => {
        if (dead) { URL.revokeObjectURL(url); return; }
        urlRef.current = url;
        setSt({ kind: "ok", url });
      })
      .catch((e: unknown) => {
        if (!dead) setSt({ kind: "error", message: (e as Error)?.message ?? "截图取不到" });
      });
    return () => { dead = true; };
  }, [runId, pid, name]);
  useEffect(() => load(), [load]);
  // 卸载收尾：objectURL 的生命周期跟着这张图，不 leak 到整个报告页
  useEffect(() => () => {
    if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    urlRef.current = null;
  }, []);
  if (st.kind === "loading") {
    return <Typography.Text type="secondary" data-testid="report-artifact-img-loading"
      style={{ fontSize: 12 }}>截图加载中…</Typography.Text>;
  }
  if (st.kind === "error") {
    return <Alert type="warning" showIcon data-testid="report-artifact-img-error"
      message="截图取不到" description={st.message}
      action={<Button size="small" onClick={() => load()}>重试</Button>} />;
  }
  return (
    <a onClick={() => window.open(st.url, "_blank")}
      title="点击看原图" data-testid="report-artifact-img-open">
      {/* naturalWidth>0 由 e2e 钉：src 拼错的碎图标不许演绿（纪律 1） */}
      <img data-testid="report-artifact-img" src={st.url} alt={"失败截图 " + name}
        style={{ maxWidth: "100%", borderRadius: 6, display: "block" }} />
    </a>
  );
}

/**
 * 非截图制品：仍是链接，但点击走同一个带鉴权 fetch（裸 href 点开就是 401）。
 * objectURL 给新标签页留出加载时间后再回收——立刻 revoke 会把刚打开的标签页
 * 变成 about:blank，那等于没修。
 */
function ArtifactLink({ runId, pid, name, label }:
  { runId: string; pid: string; name: string; label: string }) {
  const [busy, setBusy] = useState(false);
  const open = async () => {
    setBusy(true);
    try {
      const url = await fetchArtifactBlob(runId, name, { projectId: pid });
      window.open(url, "_blank");
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
    } catch (e: unknown) {
      // 与 client.ts 同口径：取不到要 toast 说清楚；401 已在 fetchArtifactBlob 里登出
      const m = (e as Error)?.message;
      if (m) message.error(m);
    } finally {
      setBusy(false);
    }
  };
  return (
    <a data-testid="report-artifact-link" onClick={() => void open()}
      style={busy ? { opacity: 0.5, pointerEvents: "none" } : undefined}>
      {label}
    </a>
  );
}

function Detail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { project } = useAuth();
  const pid = project!.id;
  const [report, setReport] = useState<ReportDetailData | null>(null);
  const [failed, setFailed] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [step, setStep] = useState<StepLoad>({ kind: "none" });
  const [rerunning, setRerunning] = useState(false);
  const loadReport = useSceneStore((s) => s.loadReport);
  const selectedKey = useSceneStore((s) => s.selectedKey);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const fetchOnce = useCallback(async (): Promise<ReportDetailData | null> => {
    if (!id) return null;
    try {
      const r = await reportApi.get(pid, id);
      setFailed(false);
      return r;
    } catch {
      setFailed(true);
      return null;
    }
  }, [pid, id]);

  useEffect(() => {
    let dead = false;
    const tick = async () => {
      const r = await fetchOnce();
      if (dead || !r) return;
      setReport(r);
      // running/queued：轮询到终态（执行还活着，报告页面跟着长）
      if (r.status === "running" || r.status === "queued") {
        timerRef.current = setTimeout(() => void tick(), 1500);
      }
    };
    void tick();
    return () => { dead = true; if (timerRef.current) clearTimeout(timerRef.current); };
  }, [fetchOnce]);

  // 只读画布装载：summary_graph 变化才灌（每次轮询都换引用会白白重算布局）
  const sgRef = useRef<unknown>(undefined);
  useEffect(() => {
    if (!report?.summary_graph || report.summary_graph === sgRef.current) return;
    sgRef.current = report.summary_graph;
    loadReport(pid, report.summary_graph);
    setActive(null);
  }, [report, pid, loadReport]);

  // 首次装载自动选中第一个失败步（重跑按钮第一眼就有对象；没有失败步就不装选）
  useEffect(() => {
    if (!report || active) return;
    const bad = report.steps.find((s) => s.row_no === 0
      && (s.status === "fail" || s.status === "error"));
    if (bad) setActive(bad.step_key);
  }, [report, active]);

  // 画布点击 → store.selectedKey → 右栏联动（一条选中态，两边共用）
  useEffect(() => { if (selectedKey) setActive(selectedKey); }, [selectedKey]);

  const loadStep = useCallback(() => {
    if (!active || !id) { setStep({ kind: "none" }); return; }
    let dead = false;
    setStep({ kind: "loading" });
    reportApi.stepDetail({ project_id: pid, run_id: id, step_key: active })
      .then((d) => { if (!dead) setStep({ kind: "ok", data: d }); })
      // 失败 ≠ 没选中：左栏选中态不动（选的确实是那一行），右栏如实说取不到 + 给重试
      .catch(() => { if (!dead) setStep({ kind: "error" }); });
    return () => { dead = true; };
  }, [active, id, pid]);

  useEffect(() => loadStep(), [loadStep]);

  if (failed && !report) {
    return <Alert type="error" showIcon message="报告没取到"
      description="链接可能过期、报告属于别的项目，或网络不通" style={{ margin: 24 }} />;
  }
  if (!report) return <Spin style={{ display: "block", margin: "20vh auto" }} data-testid="report-loading" />;

  const st = STATUSES[report.status] ?? { label: report.status, color: "default" as const };
  const trig = TRIGGERS[report.trigger] ?? { icon: "?", label: report.trigger, color: "default" as const };
  const activeStep0 = report.steps.find((s) => s.step_key === active && s.row_no === 0);
  const rerunnable = !!activeStep0
    && (activeStep0.status === "fail" || activeStep0.status === "error")
    && (report.status === "failed" || report.status === "error" || report.status === "cancelled");
  const stepArtifacts = (report.artifacts ?? []).filter((a) => !active || a.step_key === active);
  const rerunOf = (report.stats as { rerun_of?: string; rerun_step?: string } | null)?.rerun_of;

  const rerun = async () => {
    if (!active || !id || !rerunnable) return;
    setRerunning(true);
    try {
      const out = await sceneApi.rerunStep(id, { project_id: pid, step_key: active });
      message.success("步骤重跑完成，已跳到新报告");
      nav("/reports/" + out.run_id);
    } catch {
      /* client 已 toast（snapshot_missing 等），留在本页，历史不动 */
    } finally { setRerunning(false); }
  };

  const stepData = step.kind === "ok" ? step.data : null;
  const detail = stepData?.detail as {
    request?: Record<string, unknown>; response?: unknown;
    assertions?: AssertRow[]; logs?: string[]; error?: string | null;
  } | null;
  const asserts = detail?.assertions ?? [];
  const logs = detail?.logs ?? [];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Card size="small" data-testid="report-overview"
        title={
          <Space wrap size={6}>
            <Typography.Text strong>{report.subject_name ?? "（场景已删除）"}</Typography.Text>
            <Tag color={trig.color}>{trig.icon + " " + trig.label}</Tag>
            <Tag color={st.color} data-testid="report-overview-status">{st.label}</Tag>
            {report.env_name && <Tag>{report.env_name}</Tag>}
            {rerunOf && <Tag color="purple">单步重跑 {String((report.stats as { rerun_step?: string } | null)?.rerun_step ?? "")}</Tag>}
          </Space>
        }
        extra={
          <Space>
            <Tooltip title={rerunnable
              ? "只跑选中的这一步：从该步落库快照重建上下文，生成新报告（原报告不动）"
              : "选中失败/错误步骤后可重跑"}>
              <Button type="primary" danger icon={<RedoOutlined />} data-testid="report-rerun"
                loading={rerunning} disabled={!rerunnable} onClick={() => void rerun()}>
                失败步骤重跑
              </Button>
            </Tooltip>
            <Button onClick={() => nav("/reports")}>返回列表</Button>
          </Space>
        }>
        <Space size={28} wrap>
          <span data-testid="report-overview-pass-rate"
            data-percent={report.pass_rate == null ? "" : String(Math.round(report.pass_rate * 100))}>
            <PassRing rate={report.pass_rate} size={56} />
          </span>
          <Descriptions size="small" column={4} colon={false} items={[
            { key: "pr", label: "通过率", children: report.pass_rate == null
                ? "—" : Math.round(report.pass_rate * 100) + "%（跳步不计入分母）" },
            // 场景级公共断言**不在这张卡上单列**：业主裁定改为逐请求步求值后，
            // 没过的那条挂在它命中的步骤行上（那步就是 failed），通过率环与
            // 状态徽标自动一致——上一版「环 100% + 徽标断言失败」的并列说明作废。
            { key: "el", label: "耗时", children: report.elapsed_ms == null ? "—" : report.elapsed_ms + " ms" },
            { key: "who", label: "执行人", children: report.created_by_name ?? "—" },
            { key: "st", label: "开始", children: fmtTime(report.started_at) ?? "—" },
            { key: "fi", label: "结束", children: fmtTime(report.finished_at) ?? "—" },
            { key: "su", label: "步骤", children: (
              <Space size={4} wrap>
                {report.steps.filter((s) => !s.parent_step_key && s.row_no === 0).length + " 顶层"}
                <span style={{ color: "#2BA47D" }}>过 {String(report.stats?.pass ?? 0)}</span>
                <span style={{ color: "#D48806" }}>败 {String(report.stats?.fail ?? 0)}</span>
                <span style={{ color: "#8A949E" }}>跳 {String(report.stats?.skip ?? 0)}</span>
                <span style={{ color: "#D3564F" }}>错 {String(report.stats?.error ?? 0)}</span>
              </Space>) },
          ]} />
        </Space>
        {report.error && (
          <Alert type="error" showIcon style={{ marginTop: 8 }}
            message={report.error === "执行进程中断" ? "执行进程中断" : "运行结论"}
            description={report.error} data-testid="report-overview-error" />
        )}
        {rerunOf && (
          <Typography.Paragraph type="secondary" style={{ marginTop: 8, marginBottom: 0, fontSize: 12 }}>
            这是步骤重跑生成的报告，来源：
            <a data-testid="report-rerun-origin" onClick={() => nav("/reports/" + rerunOf)}> 原报告</a>
          </Typography.Paragraph>
        )}
      </Card>

      <div style={{ display: "flex", gap: 12, alignItems: "stretch" }}>
        <Card size="small" title="步骤" style={{ width: 300, flex: "0 0 300px" }}
          styles={{ body: { padding: 0, maxHeight: 520, overflow: "auto" } }}>
          <StepTree steps={report.steps} active={active}
            onPick={(k) => { setActive(k); useSceneStore.getState().select(k); }} />
        </Card>
        <Card size="small" title="结果画布（只读）" style={{ flex: 1, minWidth: 0 }}
          styles={{ body: { padding: 0, height: 520 } }}>
          <div data-testid="report-canvas" style={{ height: "100%" }}>
            <Canvas />
          </div>
        </Card>
        <Card size="small" title="步骤详情" style={{ width: 420, flex: "0 0 420px" }}
          styles={{ body: { maxHeight: 520, overflow: "auto" } }}>
          <div data-testid="report-step-detail">
            {!active && (
              <Typography.Text type="secondary">点左边的步骤或画布节点，看请求 / 响应 / 断言 / 日志。</Typography.Text>
            )}
            {active && step.kind === "loading" && <Spin size="small" data-testid="report-step-loading" />}
            {active && step.kind === "error" && (
              // 「取不到」不许演成「正在取」：左栏选中态不动，右栏如实报错 + 重试
              <Alert type="error" showIcon data-testid="report-step-error"
                message={"「" + active + "」这一步的详情暂时取不到"}
                description="报告本体还在——可能是单步详情落库失败或网络抖动，点重试再看。"
                action={<Button size="small" data-testid="report-step-retry"
                  onClick={() => loadStep()}>重试</Button>} />
            )}
            {stepData && (
              <Space direction="vertical" size={10} style={{ width: "100%" }}>
                <Space wrap size={6}>
                  <Typography.Text strong className="tp-mono">{stepData.step_key}</Typography.Text>
                  <Tag color={(STEP_STATUSES[stepData.status] ?? { color: "default" }).color}>
                    {(STEP_STATUSES[stepData.status] ?? { label: stepData.status }).label}</Tag>
                  {stepData.elapsed_ms != null && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>{stepData.elapsed_ms}ms</Typography.Text>
                  )}
                  {stepData.attempts > 1 && (
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>尝试 {stepData.attempts} 次</Typography.Text>
                  )}
                </Space>
                {detail?.error && (
                  <Alert type="error" showIcon message="步骤报错" description={detail.error}
                    data-testid="report-detail-error" />
                )}
                {asserts.length > 0 && (
                  <Table<AssertRow> size="small" rowKey={(_, i) => String(i)} pagination={false}
                    dataSource={asserts}
                    columns={[
                      { title: "项", dataIndex: "type", width: 150,
                        render: (v: string | undefined, r: AssertRow) => (
                          <Space size={4}>
                            <span>{v ?? "?"}</span>
                            {r.scope === "common" && (
                              <Tag color="purple" style={{ marginInlineEnd: 0 }}
                                data-testid="report-assert-scope">场景级</Tag>
                            )}
                          </Space>) },
                      { title: "预期", dataIndex: "expected", ellipsis: true,
                        render: (v: unknown) => <span className="tp-mono">{JSON.stringify(v ?? null)}</span> },
                      { title: "实际", dataIndex: "actual", ellipsis: true,
                        render: (v: unknown) => <span className="tp-mono">{JSON.stringify(v ?? null)}</span> },
                      { title: "", dataIndex: "passed", width: 36, render: (v: boolean) => (
                        <span data-testid="report-assert-mark" style={{ color: v ? "#2BA47D" : "#D3564F" }}>
                          {v ? "✓" : "✗"}
                        </span>) },
                    ]}
                    rowClassName={() => "assert-row"}
                    components={{ body: { row: (p: React.HTMLAttributes<HTMLTableRowElement>) => (
                      <tr {...p} data-testid="report-assert-row" />) } }} />
                )}
                <div>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>请求</Typography.Text>
                  <CodeEditor readOnly height={140} language="json"
                    value={JSON.stringify(detail?.request ?? {}, null, 2)} />
                </div>
                <div>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>响应</Typography.Text>
                  <CodeEditor readOnly height={160} language="json"
                    value={JSON.stringify(detail?.response ?? null, null, 2)} />
                </div>
                {logs.length > 0 && (
                  <div>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>日志</Typography.Text>
                    <pre className="tp-mono" data-testid="report-detail-logs"
                      style={{ margin: 0, fontSize: 12, background: "#F6F8F7", padding: 8, borderRadius: 6, whiteSpace: "pre-wrap" }}>
                      {logs.join("\n")}
                    </pre>
                  </div>
                )}
                {stepArtifacts.length > 0 && (
                  <div>
                    <Typography.Text type="secondary" style={{ fontSize: 12 }}>制品（超阈值外置的原始字节）</Typography.Text>
                    {stepArtifacts.map((a) => {
                      const name = String(a.ref).split("/").pop() ?? a.ref;
                      const label = a.kind + " · " + name + "（" + (a.bytes ?? "?") + "B）";
                      return (
                        <div key={a.ref} style={{ fontSize: 12, marginTop: 4 }}>
                          {a.kind === "SCREENSHOT" ? (
                            // R107：截图内联 = 带 token fetch → Blob → objectURL；
                            // 裸 href 点开是 401（T11 Step 0 端到端实测），不能留。
                            <>
                              <Typography.Text type="secondary" style={{ fontSize: 12 }}>{label}</Typography.Text>
                              <ArtifactImage runId={id!} pid={pid} name={name} />
                            </>
                          ) : (
                            <ArtifactLink runId={id!} pid={pid} name={name} label={label} />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
              </Space>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}

export default function ReportDetailPage() {
  return (
    <div data-testid="page-report-detail">
      <ProjectGate>
        <Detail />
      </ProjectGate>
    </div>
  );
}
