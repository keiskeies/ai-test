// 企业报表（0129/0131，对位 MS report-stat enterprisereport：ProjectReportList / EditDialog /
// SendReportSchedule / EmailPreview / ReportAttachInfo）。
//
// 能力面：定义列表（名称 + 调度状态筛选 + 分页）、新建/编辑（收件人/抄送、文本段与已保存统计
// 报表段、选用户组邮箱）、预览（服务端按当前数据渲染 Markdown）、测试发送（stub 如实回执）、
// 保存并发送（stub 不真发、状态不变；真发成功 SENDED / 失败 SEND_FAILED 后端落账）、复制
// （COPY_ 前缀，状态回 NEW）、发送记录、报表级定时配置（写既有 schedule 的 report_email 任务）。
//
// 诚实条款：
// · 状态/回执原样上屏：stub 下绝不出现「发送成功」；错误原因来自后端 errors/err，不前端编；
// · 预览引用的历史报表被删/缺数据时，后端 notes 原样显示，不拿空表冒充「统计为 0」；
// · SENDED 行不提供「编辑」入口（后端 409 同口径，MS 列表对已发送禁用编辑）；
// · 无权限不渲染写入口：写按钮按 analysis:update 位显隐/禁用（后端仍把关）。
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Button, Card, Col, Input, Modal, Row, Select, Space, Spin, Switch, Table, Tag,
  Tooltip, Typography, message,
} from "antd";
import ReactMarkdown from "react-markdown";
import {
  DeleteOutlined, PlusOutlined, ReloadOutlined, SendOutlined,
} from "../../ui/icons";
import EmptyState from "../../ui/EmptyState";
import ModalShell from "../../ui/ModalShell";
import RowActions from "../../ui/RowActions";
import { SkeletonTable } from "../../ui/Skeleton";
import { useAuth } from "../../auth/store";
import { can, patternsForProject } from "../../auth/perms";
import { fmtTime } from "../../shared/timefmt";
import { channelTypeLabel } from "../../shared/reportEmailVocab";
import { get } from "../../api/client";
import {
  analysisApi, type EnterpriseReportActionOut, type EnterpriseReportItem,
  type EnterpriseReportPreviewOut, type EnterpriseReportScheduleOut,
  type EnterpriseReportSendRecordItem, type EnterpriseReportStep,
  type EnterpriseReportTestSendOut, type EnterpriseReportUserGroup,
  type StatisticsHistoryItem,
} from "../../api/analysis";

const STATUS_META: Record<string, { label: string; color: string }> = {
  NEW: { label: "草稿", color: "default" },
  SENDED: { label: "已发送", color: "green" },
  SEND_FAILED: { label: "发送失败", color: "red" },
};
function statusLabel(s: string): string {
  return STATUS_META[s]?.label ?? s; // 词表外的值原文渲染（不静默改值）
}
function scheduleStatusLabel(s: string): string {
  if (s === "OPEN") return "启用";
  if (s === "SHUT") return "停用";
  if (s === "NOTSET") return "未设置";
  return s;
}
function newStep(type: "txt" | "report", idx: number): EnterpriseReportStep {
  return type === "txt"
    ? { name: "文本段 " + idx, type: "txt", preview_context: "" }
    : { name: "统计报表 " + idx, type: "report", report_record_id: null };
}
const ENTERPRISE_PAGE_SIZE = 20;

// ── 编辑弹窗（新建 / 编辑草稿；含预览、选已保存统计报表、用户组选收件人）──────────────
function ReportEditorModal({
  projectId, editing, canSave, groups, historyItems, onClose, onSaved,
}: {
  projectId: string;
  editing: EnterpriseReportItem | null;
  canSave: boolean;
  groups: EnterpriseReportUserGroup[];
  historyItems: StatisticsHistoryItem[];
  onClose: () => void;
  onSaved: (out: EnterpriseReportActionOut) => void;
}) {
  const [name, setName] = useState(editing?.name ?? "");
  const [addressee, setAddressee] = useState<string[]>(editing?.addressee ?? []);
  const [duplicated, setDuplicated] = useState<string[]>(editing?.duplicated ?? []);
  const [steps, setSteps] = useState<EnterpriseReportStep[]>(
    editing?.report_content?.length ? editing.report_content : [newStep("txt", 1)]);
  const [busy, setBusy] = useState<"" | "draft" | "send" | "preview">("");
  const [result, setResult] = useState<EnterpriseReportActionOut | null>(null);
  const [preview, setPreview] = useState<EnterpriseReportPreviewOut | null>(null);
  const [previewErr, setPreviewErr] = useState("");
  const [localErr, setLocalErr] = useState("");

  // 编辑对象切换时（同一个弹窗实例复用）重置表单。
  useEffect(() => {
    setName(editing?.name ?? "");
    setAddressee(editing?.addressee ?? []);
    setDuplicated(editing?.duplicated ?? []);
    setSteps(editing?.report_content?.length ? editing.report_content : [newStep("txt", 1)]);
    setResult(null); setPreview(null); setPreviewErr(""); setLocalErr("");
  }, [editing]);

  const updateStep = (i: number, patch: Partial<EnterpriseReportStep>) => {
    setSteps((xs) => xs.map((s, idx) => (idx === i ? { ...s, ...patch } : s)));
  };

  function stepValidationError(): string {
    if (!name.trim()) return "报表名称不能为空";
    if (name.trim().length > 30) return "报表名称最多 30 个字符（MS 表单同限）";
    for (let i = 0; i < steps.length; i++) {
      const s = steps[i];
      if (s.type === "report" && !s.report_record_id) {
        return "第 " + (i + 1) + " 段是统计报表段，请选择一份已保存的统计报表";
      }
    }
    return "";
  }

  async function submit(status: "NEW" | "send") {
    if (busy) return;
    if (!canSave) { message.warning("缺少权限：analysis:update"); return; }
    const bad = stepValidationError();
    if (bad) { setLocalErr(bad); return; }
    if (status === "send" && addressee.length === 0) {
      setLocalErr("收件人不能为空，无法发送（可先存草稿）");
      return;
    }
    setLocalErr(""); setResult(null);
    setBusy(status === "send" ? "send" : "draft");
    try {
      const body = {
        project_id: projectId, name: name.trim(), addressee, duplicated,
        report_content: steps, status,
      };
      const out = editing
        ? await analysisApi.enterpriseReportUpdate(editing.id, body)
        : await analysisApi.enterpriseReportCreate(body);
      onSaved(out);
      if (status === "send" && (out.stub || !out.sent)) {
        // stub 未真发 / 真发失败：回执留在弹窗里让用户看清，不关闭也不谎称成功。
        setResult(out);
      } else {
        message.success(status === "NEW" ? "草稿已保存" : "已发送并保存");
        onClose();
      }
    } catch {
      // client.ts 已 toast（422/409/403 原话）；保留表单内容
    } finally {
      setBusy("");
    }
  }

  async function doPreview() {
    if (busy) return;
    setPreviewErr(""); setPreview(null); setBusy("preview");
    try {
      const out = await analysisApi.enterpriseReportPreview({
        project_id: projectId, name: name.trim(), report_content: steps,
      });
      setPreview(out);
    } catch (e) {
      setPreviewErr(e instanceof Error ? e.message : "预览失败");
    } finally {
      setBusy("");
    }
  }

  function addGroupEmails(groupName: string) {
    const g = groups.find((x) => x.group_name === groupName);
    if (!g) return;
    setAddressee((xs) => [...new Set([...xs, ...g.emails])]);
    message.success("已从用户组「" + g.group_name + "」加入 " + g.emails.length + " 个邮箱");
  }

  return (
    <ModalShell open size="lg" title={editing ? "编辑企业报表 · " + editing.name : "新建企业报表"}
      onCancel={onClose} footer={(
        <Space wrap>
          <Button onClick={onClose}>取消</Button>
          <Button data-testid="an-er-preview-btn" loading={busy === "preview"}
            onClick={() => void doPreview()}>预览</Button>
          <Button data-testid="an-er-save-draft" loading={busy === "draft"} disabled={!canSave}
            onClick={() => void submit("NEW")}>存草稿</Button>
          <Button type="primary" data-testid="an-er-save-send" loading={busy === "send"}
            disabled={!canSave} onClick={() => void submit("send")}>保存并发送</Button>
        </Space>
      )}>
        <div data-testid="an-er-editor">
          {localErr ? (
            <Alert type="error" showIcon data-testid="an-er-editor-err"
              message={localErr} style={{ marginBottom: 10 }} />
          ) : null}
          {result ? (
            <Alert type={result.sent ? "success" : "warning"} showIcon style={{ marginBottom: 10 }}
              data-testid="an-er-send-receipt"
              message={result.sent
                ? "已真实发送并保存（状态：已发送）"
                : result.stub
                  ? "stub 模式未真实发送：草稿/报表已保存，发送回执 sent=false。"
                  : "发送失败：" + (result.error ?? "（原因见下）")}
              description={(
                <Space direction="vertical" size={2}>
                  {result.errors.map((e, i) => <span key={i}>{e}</span>)}
                  <span>当前状态：{statusLabel(result.report.status)}</span>
                </Space>
              )} />
          ) : null}
          <Space direction="vertical" size={10} style={{ width: "100%" }}>
            <div>
              <Typography.Text strong>报表名称</Typography.Text>
              <Input style={{ marginTop: 4 }} data-testid="an-er-name" maxLength={30}
                value={name} placeholder="最多 30 个字符" onChange={(e) => setName(e.target.value)} />
            </div>
            {/* D1172：与项目统计同型：gutter 12 的 -6px 负边距把 Row 撑到 764，超出父 Space（752）6px。
                横向 gutter 改 0、列距交给 gap token（12）；两列改用 calc(50% - 6px) 抵掉半列距，
                可见列宽与改前一致（370），顺带消掉这 6px 内部横向溢出。 */}
            <Row gutter={0} style={{ gap: "var(--tp-gap-sm)" }}>
              <Col span={12} style={{ flex: "0 0 calc(50% - 6px)" }}>
                <Typography.Text strong>收件人</Typography.Text>
                <Select mode="tags" style={{ width: "100%", marginTop: 4 }}
                  data-testid="an-er-addressee" value={addressee}
                  placeholder="输入邮箱后回车，可多个" onChange={(vs) => setAddressee(vs.map(String))} />
                {groups.length > 0 ? (
                  <Select style={{ width: "100%", marginTop: 6 }} data-testid="an-er-group-pick"
                    placeholder="从用户组加入收件人邮箱" value={undefined}
                    options={groups.map((g) => ({
                      value: g.group_name,
                      label: g.group_name + "（" + g.emails.length + " 个邮箱）",
                    }))}
                    onChange={(v) => addGroupEmails(String(v))} />
                ) : null}
              </Col>
              <Col span={12} style={{ flex: "0 0 calc(50% - 6px)" }}>
                <Typography.Text strong>抄送</Typography.Text>
                <Select mode="tags" style={{ width: "100%", marginTop: 4 }}
                  data-testid="an-er-duplicated" value={duplicated}
                  placeholder="输入邮箱后回车，可多个" onChange={(vs) => setDuplicated(vs.map(String))} />
              </Col>
            </Row>
            <div>
              <Space style={{ marginBottom: 6 }}>
                <Typography.Text strong>报表内容</Typography.Text>
                <Button size="small" icon={<PlusOutlined />} data-testid="an-er-add-txt"
                  onClick={() => setSteps((xs) => [...xs, newStep("txt", xs.length + 1)])}>添加文本段</Button>
                <Button size="small" icon={<PlusOutlined />} data-testid="an-er-add-report"
                  disabled={historyItems.length === 0}
                  onClick={() => setSteps((xs) => [...xs, newStep("report", xs.length + 1)])}>
                  添加统计报表段
                </Button>
                {historyItems.length === 0 ? (
                  <Typography.Text type="secondary" className="tp-text-sm">
                    还没有已保存的统计报表（先到「项目统计」保存一份）
                  </Typography.Text>
                ) : null}
              </Space>
              <Space direction="vertical" size={8} style={{ width: "100%" }}>
                {steps.map((s, i) => (
                  <Card size="small" key={i} data-testid={"an-er-step-" + i}>
                    <Space wrap style={{ width: "100%" }}>
                      <Input style={{ width: 200 }} value={s.name} maxLength={200}
                        placeholder="段落标题" data-testid={"an-er-step-name-" + i}
                        onChange={(e) => updateStep(i, { name: e.target.value })} />
                      <Select style={{ width: 130 }} value={s.type}
                        data-testid={"an-er-step-type-" + i}
                        options={[{ value: "txt", label: "文本段" }, { value: "report", label: "统计报表" }]}
                        onChange={(v) => updateStep(i, {
                          type: v as "txt" | "report",
                          preview_context: v === "txt" ? (s.preview_context ?? "") : "",
                          report_record_id: v === "report" ? (s.report_record_id ?? null) : null,
                        })} />
                      <Button danger icon={<DeleteOutlined />} aria-label="删除段落"
                        data-testid={"an-er-step-remove-" + i}
                        onClick={() => setSteps((xs) => xs.filter((_, idx) => idx !== i))} />
                    </Space>
                    {s.type === "txt" ? (
                      <Input.TextArea style={{ marginTop: 6 }} rows={2}
                        data-testid={"an-er-step-text-" + i} value={s.preview_context ?? ""}
                        placeholder="这一段会原样进入报表正文（Markdown/文本）"
                        onChange={(e) => updateStep(i, { preview_context: e.target.value })} />
                    ) : (
                      <Select style={{ width: "100%", marginTop: 6 }}
                        data-testid={"an-er-step-report-" + i}
                        value={s.report_record_id ?? undefined}
                        placeholder="选择一份已保存的项目统计报表（用例统计/用例分析）"
                        options={historyItems.map((h) => ({
                          value: h.id, label: h.name + "（"
                            + (h.report_type === "TEST_CASE_COUNT" ? "用例统计" : "用例分析") + "）",
                        }))}
                        onChange={(v) => updateStep(i, { report_record_id: String(v) })} />
                    )}
                  </Card>
                ))}
              </Space>
            </div>
            {previewErr ? (
              <Alert type="error" showIcon data-testid="an-er-preview-err" message={previewErr} />
            ) : null}
            {preview ? (
              <Card size="small" title={"预览 · " + (preview.subject || name) } data-testid="an-er-preview">
                {preview.notes.length > 0 ? (
                  <Alert type="warning" showIcon data-testid="an-er-preview-notes"
                    style={{ marginBottom: 8 }}
                    message={preview.notes.join("；")} />
                ) : null}
                <div data-testid="an-er-preview-md" className="tp-text-sm"
                  style={{ maxHeight: 260, overflowY: "auto" }}>
                  <ReactMarkdown>{preview.markdown || "（正文为空——见上方说明，不画 0）"}</ReactMarkdown>
                </div>
              </Card>
            ) : null}
          </Space>
        </div>
      </ModalShell>
  );
}

// ── 主页面 ──────────────────────────────────────────────────────────────────
export default function EnterpriseReports({ projectId }: { projectId: string }) {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  const canSave = can(perms, "analysis:update");

  const [nameQ, setNameQ] = useState("");
  const [nameApplied, setNameApplied] = useState("");
  const [scheduleFilter, setScheduleFilter] = useState<string>("");
  const [current, setCurrent] = useState(1);
  const [items, setItems] = useState<EnterpriseReportItem[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  const [editor, setEditor] = useState<{ editing: EnterpriseReportItem | null } | null>(null);
  const [groups, setGroups] = useState<EnterpriseReportUserGroup[]>([]);
  const [historyItems, setHistoryItems] = useState<StatisticsHistoryItem[]>([]);
  const [previewState, setPreviewState] = useState<{
    report: EnterpriseReportItem; out: EnterpriseReportPreviewOut | null;
    loading: boolean; err: string;
  } | null>(null);
  const [recordsState, setRecordsState] = useState<{
    report: EnterpriseReportItem; items: EnterpriseReportSendRecordItem[] | null; failed: boolean;
  } | null>(null);
  const [testSend, setTestSend] = useState<{
    report: EnterpriseReportItem; to: string[]; busy: boolean;
    out: EnterpriseReportTestSendOut | null; err: string;
  } | null>(null);
  const [scheduleState, setScheduleState] = useState<{
    report: EnterpriseReportItem; data: EnterpriseReportScheduleOut | null;
    cron: string; enabled: boolean; channelIds: string[]; busy: boolean; failed: boolean;
    channelOptions: Array<{ value: string; label: string }>;
  } | null>(null);

  const load = useCallback(async () => {
    setFailed(false); setLoading(true);
    try {
      const out = await analysisApi.enterpriseReports(projectId, {
        name: nameApplied || undefined,
        schedule_status: scheduleFilter || undefined,
        current, size: ENTERPRISE_PAGE_SIZE,
      });
      setItems(out.items ?? []); setTotal(out.total ?? 0);
    } catch {
      setItems([]); setTotal(0); setFailed(true);
    } finally {
      setLoading(false);
    }
  }, [projectId, nameApplied, scheduleFilter, current]);

  useEffect(() => { void load(); }, [load]);

  async function openEditor(editing: EnterpriseReportItem | null) {
    setEditor({ editing });
    // 候选：组织用户组（静默，失败不挡编辑）+ 已保存统计报表（供 report 段引用）。
    try {
      const g = await analysisApi.enterpriseReportGroups(projectId);
      setGroups(g.groups ?? []);
    } catch { setGroups([]); }
    try {
      const h = await analysisApi.statisticsHistoryList(projectId);
      setHistoryItems(h.items ?? []);
    } catch { setHistoryItems([]); }
  }

  async function openPreview(r: EnterpriseReportItem) {
    setPreviewState({ report: r, out: null, loading: true, err: "" });
    try {
      const out = await analysisApi.enterpriseReportPreview({
        project_id: projectId, name: r.name, report_content: r.report_content ?? [],
      });
      setPreviewState({ report: r, out, loading: false, err: "" });
    } catch (e) {
      setPreviewState({
        report: r, out: null, loading: false,
        err: e instanceof Error ? e.message : "预览失败",
      });
    }
  }

  async function openRecords(r: EnterpriseReportItem) {
    setRecordsState({ report: r, items: null, failed: false });
    try {
      const out = await analysisApi.enterpriseReportSendRecords(projectId, r.id);
      setRecordsState({ report: r, items: out.items ?? [], failed: false });
    } catch {
      setRecordsState({ report: r, items: [], failed: true });
    }
  }

  async function openSchedule(r: EnterpriseReportItem) {
    setScheduleState({
      report: r, data: null, cron: r.schedule_cron ?? "0 3 * * *",
      enabled: r.schedule_is_open, channelIds: [], busy: false, failed: false,
      channelOptions: [],
    });
    try {
      const data = await analysisApi.enterpriseReportScheduleGet(projectId, r.id);
      setScheduleState((s) => (s ? {
        ...s, data, cron: data.cron ?? "0 3 * * *", enabled: data.enabled,
        channelIds: data.channel_ids ?? [],
      } : s));
    } catch {
      setScheduleState((s) => (s ? { ...s, failed: true } : s));
    }
    try {
      const ch = await get<{ items: Array<{ id: string; name: string; type: string }> }>(
        "/notify-channels?size=200", { silent: true });
      setScheduleState((s) => (s ? {
        ...s, channelOptions: (ch.items ?? []).map((c) => ({
          value: c.id, label: c.name + "（" + channelTypeLabel(c.type) + "）",
        })),
      } : s));
    } catch { /* 渠道列表失败：下拉为空，可仅配 cron */ }
  }

  async function saveSchedule() {
    if (!scheduleState || scheduleState.busy) return;
    const cron = scheduleState.cron.trim();
    if (!cron) { message.warning("cron 表达式不能为空"); return; }
    setScheduleState({ ...scheduleState, busy: true });
    try {
      const out = await analysisApi.enterpriseReportScheduleSet(
        projectId, scheduleState.report.id,
        { cron, enabled: scheduleState.enabled ? 1 : 0, channel_ids: scheduleState.channelIds });
      setScheduleState((s) => (s ? { ...s, data: out, busy: false, cron: out.cron ?? cron } : s));
      message.success(out.status === "OPEN" ? "定时调度已启用" : "定时调度已停用");
      void load();
    } catch {
      setScheduleState((s) => (s ? { ...s, busy: false } : s));
    }
  }

  async function doCopy(r: EnterpriseReportItem) {
    try {
      const copy = await analysisApi.enterpriseReportCopy(projectId, r.id);
      message.success("已复制为「" + copy.name + "」");
      void load();
    } catch { /* client.ts 已 toast */ }
  }

  function confirmDelete(r: EnterpriseReportItem) {
    Modal.confirm({
      centered: true,
      title: "删除企业报表「" + r.name + "」？",
      content: "会一并删除它的发送记录与定时调度任务；已发出的邮件不受影响。",
      okText: "确认删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        await analysisApi.enterpriseReportDelete(projectId, r.id);
        message.success("企业报表已删除");
        void load();
      },
    });
  }

  async function doTestSend() {
    if (!testSend || testSend.busy) return;
    setTestSend({ ...testSend, busy: true, out: null, err: "" });
    try {
      const out = await analysisApi.enterpriseReportTestSend(projectId, testSend.report.id, testSend.to);
      setTestSend((s) => (s ? { ...s, busy: false, out, err: "" } : s));
    } catch (e) {
      setTestSend((s) => (s ? {
        ...s, busy: false, out: null, err: e instanceof Error ? e.message : "测试发送失败",
      } : s));
    }
  }

  const columns = [
    {
      title: "报表名称", key: "name", ellipsis: true,
      render: (_: unknown, r: EnterpriseReportItem) => (
        <Space direction="vertical" size={0}>
          <Typography.Text strong>{r.name}</Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">
            {r.addressee.length > 0 ? r.addressee.join("、") : "未配置收件人"}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: "状态", key: "status", width: 96,
      render: (_: unknown, r: EnterpriseReportItem) => (
        <Tag color={STATUS_META[r.status]?.color ?? "default"} data-testid={"an-er-status-" + r.id}>
          {statusLabel(r.status)}
        </Tag>
      ),
    },
    {
      title: "定时调度", key: "schedule", width: 190,
      render: (_: unknown, r: EnterpriseReportItem) => (
        <Space direction="vertical" size={0}>
          <Space size={4}>
            <Tag color={r.schedule_status === "OPEN" ? "green" : "default"}
              data-testid={"an-er-schedule-status-" + r.id}>
              {scheduleStatusLabel(r.schedule_status)}
            </Tag>
            {r.schedule_cron ? (
              <Typography.Text className="tp-text-sm">{r.schedule_cron}</Typography.Text>) : null}
          </Space>
          <Typography.Text type="secondary" className="tp-text-sm">
            {r.schedule_execute_time
              ? "下次 " + (fmtTime(r.schedule_execute_time, { seconds: false }) ?? r.schedule_execute_time)
              : "无下次触发时刻"}
          </Typography.Text>
        </Space>
      ),
    },
    {
      title: "最后发送", key: "last", width: 150,
      render: (_: unknown, r: EnterpriseReportItem) => (
        <span data-testid={"an-er-last-" + r.id}>
          {r.last_send_time ? (fmtTime(r.last_send_time, { seconds: false }) ?? r.last_send_time) : "—"}
        </span>
      ),
    },
    {
      title: "创建人", key: "creator", width: 110,
      render: (_: unknown, r: EnterpriseReportItem) => r.created_by_name ?? "—",
    },
    {
      title: "操作", key: "ops", width: 120,
      render: (_: unknown, r: EnterpriseReportItem) => (
        <RowActions testId={"an-er-ops-" + r.id}
          primary={{ label: "预览", testId: "an-er-preview-" + r.id, onClick: () => void openPreview(r) }}
          items={[
            ...(r.status !== "SENDED" && canSave
              ? [{ key: "edit", label: "编辑", testId: "an-er-edit-" + r.id,
                onClick: () => void openEditor(r) }] : []),
            ...(canSave ? [{ key: "test", label: "测试发送", testId: "an-er-test-" + r.id,
              onClick: () => setTestSend({ report: r, to: [...r.addressee], busy: false, out: null, err: "" }) }] : []),
            { key: "records", label: "发送记录", testId: "an-er-records-" + r.id,
              onClick: () => void openRecords(r) },
            ...(canSave ? [{ key: "copy", label: "复制", testId: "an-er-copy-" + r.id,
              onClick: () => void doCopy(r) }] : []),
            ...(canSave ? [{ key: "schedule", label: "定时设置", testId: "an-er-schedule-" + r.id,
              onClick: () => void openSchedule(r) }] : []),
            ...(canSave ? [{ key: "del", label: "删除", danger: true, separatorBefore: true,
              testId: "an-er-del-" + r.id, onClick: () => confirmDelete(r) }] : []),
          ]} />
      ),
    },
  ];

  return (
    <div data-testid="an-er">
      <Card size="small" data-testid="an-er-list-card">
        <Space wrap style={{ width: "100%", justifyContent: "space-between", marginBottom: 10 }}>
          <Space wrap>
            <Input.Search allowClear style={{ width: 220 }} placeholder="按报表名称搜索"
              data-testid="an-er-search" value={nameQ}
              onChange={(e) => setNameQ(e.target.value)}
              onSearch={(v) => { setNameApplied(v.trim()); setCurrent(1); }} />
            <Select style={{ width: 150 }} allowClear placeholder="调度状态"
              data-testid="an-er-schedule-filter" value={scheduleFilter || undefined}
              onChange={(v) => { setScheduleFilter(v ?? ""); setCurrent(1); }}
              options={[
                { value: "OPEN", label: "启用" }, { value: "SHUT", label: "停用" },
                { value: "NOTSET", label: "未设置" },
              ]} />
            <Button icon={<ReloadOutlined />} data-testid="an-er-reload"
              onClick={() => void load()}>刷新</Button>
          </Space>
          <Tooltip title={canSave ? undefined : "缺少权限：analysis:update"}>
            <Button type="primary" icon={<PlusOutlined />} disabled={!canSave}
              data-testid="an-er-add" onClick={() => void openEditor(null)}>新建企业报表</Button>
          </Tooltip>
        </Space>
        {failed ? (
          <EmptyState variant="error" testId="an-er-failed"
            title="企业报表未加载（本次请求失败）— 列表为空不是没有"
            primary={<Button icon={<ReloadOutlined />} onClick={() => void load()}>重试</Button>} />
        ) : loading ? (
          <SkeletonTable testId="an-er-skeleton" rows={3} />
        ) : items.length === 0 ? (
          <EmptyState testId="an-er-empty" variant={nameApplied || scheduleFilter ? "filtered" : "first"}
            title={nameApplied || scheduleFilter ? "当前筛选下没有企业报表" : "还没有企业报表"}
            desc="企业报表把文本段与已保存的项目统计报表拼成邮件，按定时调度发送给收件人。"
            primary={canSave ? (
              <Button type="primary" icon={<PlusOutlined />} data-testid="an-er-empty-add"
                onClick={() => void openEditor(null)}>新建企业报表</Button>
            ) : undefined} />
        ) : (
          <>
            <Table<EnterpriseReportItem> size="small" rowKey="id" data-testid="an-er-table"
              dataSource={items} columns={columns} pagination={false} />
            <Space style={{ marginTop: 8, justifyContent: "flex-end", width: "100%" }}>
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="an-er-total">
                共 {total} 条
              </Typography.Text>
              <Button size="small" disabled={current <= 1}
                onClick={() => setCurrent((c) => Math.max(1, c - 1))}>上一页</Button>
              <Button size="small" disabled={current * ENTERPRISE_PAGE_SIZE >= total}
                onClick={() => setCurrent((c) => c + 1)}>下一页</Button>
            </Space>
          </>
        )}
      </Card>

      {editor ? (
        <ReportEditorModal projectId={projectId} editing={editor.editing} canSave={canSave}
          groups={groups} historyItems={historyItems}
          onClose={() => setEditor(null)}
          onSaved={(out) => {
            setItems((xs) => {
              const without = xs.filter((x) => x.id !== out.report.id);
              return [out.report, ...without];
            });
            void load();
          }} />
      ) : null}

      {/* 预览：按已存内容现渲染；notes 原样上屏 */}
      <ModalShell open={previewState != null} size="lg" footer={null}
        title={previewState ? "企业报表预览 · " + previewState.report.name : ""}
        onCancel={() => setPreviewState(null)}>
        {previewState ? (
          previewState.loading ? (
            <Spin style={{ display: "block", margin: "32px auto" }} data-testid="an-er-preview-loading" />
          ) : previewState.err ? (
            <Alert type="error" showIcon data-testid="an-er-preview-error"
              message={"预览失败：" + previewState.err} />
          ) : previewState.out ? (
            <div data-testid="an-er-preview-body">
              {previewState.out.notes.length > 0 ? (
                <Alert type="warning" showIcon data-testid="an-er-preview-notes"
                  message={previewState.out.notes.join("；")} style={{ marginBottom: 8 }} />
              ) : null}
              <div data-testid="an-er-preview-md" className="tp-text-sm"
                style={{ maxHeight: 420, overflowY: "auto" }}>
                <ReactMarkdown>
                  {previewState.out.markdown || "（正文为空——见上方说明，不画 0）"}
                </ReactMarkdown>
              </div>
            </div>
          ) : null
        ) : null}
      </ModalShell>

      {/* 发送记录：只有真实发送成功才落账（stub 不真发不落账） */}
      <ModalShell open={recordsState != null} size="md" footer={null}
        title={recordsState ? "发送记录 · " + recordsState.report.name : ""}
        onCancel={() => setRecordsState(null)}>
        {recordsState ? (
          recordsState.failed ? (
            <Alert type="error" showIcon data-testid="an-er-records-error"
              message="发送记录未加载（本次请求失败）" />
          ) : recordsState.items == null ? (
            <Spin style={{ display: "block", margin: "32px auto" }} />
          ) : recordsState.items.length === 0 ? (
            <EmptyState testId="an-er-records-empty" variant="filtered"
              title="还没有发送记录"
              desc="只有真实发送成功才会写入记录；stub 模式不真发，不落账。" />
          ) : (
            <Space direction="vertical" size={8} style={{ width: "100%" }}
              data-testid="an-er-records-list">
              {recordsState.items.map((it) => (
                <Card size="small" key={it.id} data-testid={"an-er-record-" + it.id}>
                  <Space direction="vertical" size={2}>
                    <Typography.Text strong>
                      {fmtTime(it.created_at, { seconds: true }) ?? "—"}
                      {" · "}{it.created_by_name ?? "—"}
                    </Typography.Text>
                    <Typography.Text type="secondary" className="tp-text-sm">
                      收件人：{it.addressee.join("、") || "—"}
                      {it.duplicated.length > 0 ? "；抄送：" + it.duplicated.join("、") : ""}
                    </Typography.Text>
                  </Space>
                </Card>
              ))}
            </Space>
          )
        ) : null}
      </ModalShell>

      {/* 测试发送：stub 不真发；真实发送由后端 sent 字段决定，绝不谎称成功 */}
      <ModalShell open={testSend != null} size="md"
        title={testSend ? "测试发送 · " + testSend.report.name : ""}
        onCancel={() => setTestSend(null)} footer={(
          <Space>
            <Button onClick={() => setTestSend(null)}>关闭</Button>
            <Button type="primary" icon={<SendOutlined />} loading={testSend?.busy}
              disabled={!canSave || !testSend || testSend.to.length === 0}
              data-testid="an-er-test-go" onClick={() => void doTestSend()}>发送测试</Button>
          </Space>
        )}>
        {testSend ? (
          <Space direction="vertical" size={10} style={{ width: "100%" }}>
            <div>
              <Typography.Text strong>测试收件人</Typography.Text>
              <Select mode="tags" style={{ width: "100%", marginTop: 4 }}
                data-testid="an-er-test-to" value={testSend.to}
                placeholder="输入邮箱后回车（缺省用报表收件人）"
                onChange={(vs) => setTestSend((s) => (s ? { ...s, to: vs.map(String) } : s))} />
            </div>
            <Alert type="info" showIcon message="测试发送会带上「测试发送」横幅；不改变报表状态、不写发送记录。"
              data-testid="an-er-test-hint" />
            {testSend.err ? (
              <Alert type="error" showIcon data-testid="an-er-test-err" message={testSend.err} />
            ) : null}
            {testSend.out ? (
              <div data-testid="an-er-test-out">
                <Alert type={testSend.out.stub ? "warning" : testSend.out.sent ? "success" : "error"}
                  showIcon
                  data-testid={testSend.out.stub ? "an-er-test-stub" : "an-er-test-result"}
                  message={testSend.out.stub
                    ? "stub 模式未真实发送：回执 sent=false。"
                    : testSend.out.sent
                      ? "已真实发送测试邮件。"
                      : "测试发送失败：" + (testSend.out.errors.join("；") || "原因未知")} />
                <div style={{ marginTop: 6 }}>
                  <Typography.Text type="secondary" className="tp-text-sm">
                    收件人：{testSend.out.recipients.join("、") || "—"}
                  </Typography.Text>
                </div>
                {testSend.out.errors.length > 0 ? (
                  <div style={{ marginTop: 4 }}>
                    {testSend.out.errors.map((e, i) => (
                      <div key={i} data-testid={"an-er-test-error-" + i}>
                        <Typography.Text type="secondary" className="tp-text-sm">{e}</Typography.Text>
                      </div>
                    ))}
                  </div>
                ) : null}
              </div>
            ) : null}
          </Space>
        ) : null}
      </ModalShell>

      {/* 报表级定时配置（复用 schedule 的 report_email 主体） */}
      <ModalShell open={scheduleState != null} size="md"
        title={scheduleState ? "定时设置 · " + scheduleState.report.name : ""}
        onCancel={() => setScheduleState(null)} footer={(
          <Space>
            <Button onClick={() => setScheduleState(null)}>关闭</Button>
            <Button type="primary" loading={scheduleState?.busy} disabled={!canSave}
              data-testid="an-er-schedule-save" onClick={() => void saveSchedule()}>保存调度</Button>
          </Space>
        )}>
        {scheduleState ? (
          <Space direction="vertical" size={10} style={{ width: "100%" }}>
            {scheduleState.failed ? (
              <Alert type="error" showIcon data-testid="an-er-schedule-failed"
                message="调度配置未加载（本次请求失败）" />
            ) : null}
            <Space wrap>
              <Tag data-testid="an-er-schedule-current"
                color={scheduleState.data?.status === "OPEN" ? "green" : "default"}>
                {scheduleState.data
                  ? scheduleStatusLabel(scheduleState.data.status) : "未设置"}
              </Tag>
              {scheduleState.data?.execute_time ? (
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="an-er-schedule-next">
                  下次触发：{fmtTime(scheduleState.data.execute_time, { seconds: false })
                    ?? scheduleState.data.execute_time}
                </Typography.Text>
              ) : (
                <Typography.Text type="secondary" className="tp-text-sm">
                  {scheduleState.data?.status === "OPEN" ? "下次触发时刻算不出" : "无下次触发时刻"}
                </Typography.Text>
              )}
              {scheduleState.data?.last_run ? (
                <Typography.Text type="secondary" className="tp-text-sm">
                  上次执行：{fmtTime(String(scheduleState.data.last_run.fired_at ?? ""),
                    { seconds: false }) ?? "—"}
                </Typography.Text>
              ) : null}
            </Space>
            <div>
              <Typography.Text strong>cron 表达式（5 段，如 0 3 * * *）</Typography.Text>
              <Input style={{ marginTop: 4 }} data-testid="an-er-schedule-cron"
                value={scheduleState.cron} maxLength={64}
                onChange={(e) => setScheduleState((s) => (s ? { ...s, cron: e.target.value } : s))} />
            </div>
            <Space>
              <Typography.Text strong>启用调度</Typography.Text>
              <Switch data-testid="an-er-schedule-enabled" checked={scheduleState.enabled}
                onChange={(v) => setScheduleState((s) => (s ? { ...s, enabled: v } : s))} />
            </Space>
            <div>
              <Typography.Text strong>通知渠道（到点发送走这些渠道中的 EMAIL 渠道）</Typography.Text>
              <Select mode="multiple" style={{ width: "100%", marginTop: 4 }}
                data-testid="an-er-schedule-channels" value={scheduleState.channelIds}
                placeholder="选择渠道（可多选）"
                options={scheduleState.channelOptions}
                onChange={(vs) => setScheduleState((s) => (s ? { ...s, channelIds: vs.map(String) } : s))} />
            </div>
            <Typography.Text type="secondary" className="tp-text-sm">
              调度主体为 schedule 的「企业邮件报告」（subject_id = 本报表）；在定时任务页也能看到并启停同一条。
            </Typography.Text>
          </Space>
        ) : null}
      </ModalShell>
    </div>
  );
}
