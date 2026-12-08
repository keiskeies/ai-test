// G07 JMX 场景导入（导入三步曲的第二/三步）：上传 JMX → 预览三判定 → 提交。
//
// 与后端契约（app/modules/performance/jmx_schemas.py / services.py，手写镜像见 api/performance.ts）：
//  · 预览与落库**同一份解析结果**——importPreview 返回的 JmxPreview 原样回传给 importCommit，
//    唯一合法变形是 load_overrides（按线程组名匹配，commit 内合并后再校验上限）；
//  · rejected 节点必须逐条列出并阻断提交（诚实口径，与 convert 的 discarded 同法）——
//    前端在预览界面就挡下来，不把拒绝项留到提交才暴雷（后端 commit 也会 409 兜底）；
//  · 数字全部引 JMX_LIMITS（出处注在 api/performance.ts），本文件不另造任何上限。
//
// 权限：三个端点都要 performance:case:create（services.py:857/918），由父容器 PerfCreateTabs 把关；
// 上传走 fileApi.upload（既有 /files/upload multipart），CSV 按 basename 与 JMX 数据集匹配。
import { useMemo, useRef, useState } from "react";
import {
  Alert, Button, Form, Input, InputNumber, Select, Space, Switch, Table, Tag,
  Typography, message,
} from "antd";
import { UploadOutlined } from "../../ui/icons";
import EnvSelect from "../../api/EnvPanel";
import { fileApi } from "../../api/filelib";
import { versionApi, type VersionOption } from "../../api/version";
import { ApiErr } from "../../api/client";
import {
  JMX_LIMITS, perfApi,
  type JmxCsvFileIn, type JmxLoadOverride, type JmxNode, type JmxPreview,
  type OnSampleError,
} from "../../api/performance";
// G08：组级失败样本策略的词表与中文标签（唯一前端真值，parity 门对后端 ON_SAMPLE_ERRORS）。
import { ON_SAMPLE_ERROR_OPTIONS, onSampleErrorLabel } from "./onSampleError";
import { tpv } from "../../theme";

const VERDICT_META: Record<string, { color: string; label: string }> = {
  supported: { color: "success", label: "已映射" },
  ignored: { color: "default", label: "已忽略" },
  rejected: { color: "error", label: "不支持" },
};

/** 覆盖表单里的一组压力值（undefined = 不覆盖，保持 JMX 原值）。 */
type OverrideDraft = {
  threads?: number | null;
  ramp_seconds?: number | null;
  duration_seconds?: number | null;
  /** G08 组级失败样本策略。undefined = 不覆盖——词表里没有 null 这个值，所以"清空"
   *  与"改回 continue"是两件事，前端用 allowClear 只表达前者（不覆盖）。 */
  on_sample_error?: OnSampleError | null;
};

export default function JmxImport(props: {
  projectId: string;
  permsCan: (pattern: string) => boolean;
  versionOpts: VersionOption[];
  /** 提交成功（POST /performance-cases/import-jmx 返回 201）后回调，父容器据此关弹窗/刷列表。 */
  onCreated: () => void;
}) {
  const { projectId, permsCan, versionOpts, onCreated } = props;
  const pid = projectId;

  // —— 第一步：JMX 上传 + 预览 ——
  const [jmxFile, setJmxFile] = useState<File | null>(null);
  const [jmxFileId, setJmxFileId] = useState("");
  const [previewing, setPreviewing] = useState(false);
  const [preview, setPreview] = useState<JmxPreview | null>(null);
  const [previewError, setPreviewError] = useState("");

  // —— CSV 资源文件（按 basename 匹配 JMX 里的 CSVDataSet；上限 50 件，出处见 JMX_LIMITS）——
  const [csvEntries, setCsvEntries] = useState<JmxCsvFileIn[]>([]);
  const [csvUploading, setCsvUploading] = useState(false);

  // —— 第二步：压力覆盖（按线程组名；留空 = 保持 JMX 原值）——
  const [overrides, setOverrides] = useState<Record<string, OverrideDraft>>({});

  // —— 第三步：提交元信息 ——
  const [name, setName] = useState("");
  const [timeoutMs, setTimeoutMs] = useState(10000);
  const [envId, setEnvId] = useState<string | null>(null);
  const [tagsText, setTagsText] = useState("");
  const [description, setDescription] = useState("");
  const [projectPublic, setProjectPublic] = useState(true);
  const [versionId, setVersionId] = useState<string | undefined>(undefined);
  const [committing, setCommitting] = useState(false);

  const jmxInputRef = useRef<HTMLInputElement | null>(null);
  const csvInputRef = useRef<HTMLInputElement | null>(null);

  const rejected = useMemo(() =>
    (preview?.nodes ?? []).filter((n) => n.verdict === "rejected"), [preview]);

  function resetPreview(): void {
    setPreview(null); setPreviewError(""); setOverrides({});
  }

  async function pickJmx(file: File): Promise<void> {
    // 上限口径先在前端挡一道（后端解析处再校验一次）：2MB，出处 jmx_schemas.JMX_MAX_BYTES。
    if (file.size > JMX_LIMITS.jmxMaxBytes) {
      message.error(`JMX 文件超过 ${Math.floor(JMX_LIMITS.jmxMaxBytes / 1024 / 1024)}MB 上限（jmx_schemas.JMX_MAX_BYTES）`);
      return;
    }
    setJmxFile(file);
    setJmxFileId("");
    resetPreview();
    setPreviewing(true);
    try {
      const entry = await fileApi.upload(pid, file);
      setJmxFileId(entry.id);
      const pv = await perfApi.importPreview({ project_id: pid, file_id: entry.id });
      setPreview(pv);
      if (!name) setName(file.name.replace(/\.jmx$/i, ""));
    } catch (e) {
      // fileApi.upload 抛的是 Error（filelib.ts 内部 rawFetch），preview 抛 ApiErr：都取 message。
      setPreviewError(e instanceof Error ? e.message : "预览失败");
    } finally { setPreviewing(false); }
  }

  async function uploadCsvs(files: File[]): Promise<void> {
    setCsvUploading(true);
    try {
      const entries: JmxCsvFileIn[] = [];
      for (const f of files) {
        if (f.size > JMX_LIMITS.csvMaxBytes) {
          message.error(`「${f.name}」超过单件 ${Math.floor(JMX_LIMITS.csvMaxBytes / 1024 / 1024)}MB 上限（jmx_schemas.CSV_MAX_BYTES）`);
          continue;
        }
        if (csvEntries.some((e) => e.name.toLowerCase() === f.name.toLowerCase())) {
          message.warning(`「${f.name}」已上传过（同名文件后端会 422）`);
          continue;
        }
        const entry = await fileApi.upload(pid, f);
        entries.push({ name: entry.name, file_id: entry.id });
      }
      if (entries.length) setCsvEntries((prev) => [...prev, ...entries]);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "CSV 上传失败");
    } finally { setCsvUploading(false); }
  }

  async function rePreviewWithCsvs(): Promise<void> {
    if (!jmxFileId) return;
    setPreviewing(true);
    try {
      setPreview(await perfApi.importPreview({ project_id: pid, file_id: jmxFileId, csv_files: csvEntries }));
      setPreviewError("");
    } catch (e) {
      setPreviewError(e instanceof Error ? e.message : "重新预览失败");
    } finally { setPreviewing(false); }
  }

  function setOverride(group: string, patch: OverrideDraft): void {
    setOverrides((prev) => ({ ...prev, [group]: { ...prev[group], ...patch } }));
  }

  /** 把草稿折成后端认的 load_overrides：全空组不进数组（未覆盖字段保持 JMX 原值）。 */
  function buildOverrides(): JmxLoadOverride[] {
    const out: JmxLoadOverride[] = [];
    for (const [name2, d] of Object.entries(overrides)) {
      const item: JmxLoadOverride = { name: name2 };
      if (d.threads != null) item.threads = d.threads;
      if (d.ramp_seconds != null) item.ramp_seconds = d.ramp_seconds;
      if (d.duration_seconds != null) item.duration_seconds = d.duration_seconds;
      if (d.on_sample_error != null) item.on_sample_error = d.on_sample_error;
      if (Object.keys(item).length > 1) out.push(item);
    }
    return out;
  }

  async function commit(): Promise<void> {
    if (!preview || !jmxFileId) return;
    if (!name.trim()) { message.warning("用例名称必填"); return; }
    if (rejected.length) { message.error("存在不支持的节点，先按清单改 JMX 再提交"); return; }
    // 前端先挡爬坡>覆盖后时长的组合（后端 FromScenarioIn 有同款校验；JMX 路径在
    // _validate_loaded_preview 里合并按上限后的值再报错——这里提前给一次可操作提示）。
    const ov = buildOverrides();
    for (const g of preview.thread_groups) {
      const o = ov.find((x) => x.name === g.name);
      const dur = o?.duration_seconds ?? g.duration_seconds;
      const ramp = o?.ramp_seconds ?? g.ramp_seconds;
      if (ramp > dur) { message.error(`线程组「${g.name}」爬坡秒数不能大于持续时间`); return; }
    }
    setCommitting(true);
    try {
      await perfApi.importCommit({
        project_id: pid,
        name: name.trim(),
        jmx_file_id: jmxFileId,
        preview,
        csv_files: csvEntries,
        load_overrides: ov,
        timeout_ms: timeoutMs,
        env_id: envId,
        tags: tagsText.split(",").map((t) => t.trim()).filter(Boolean),
        description: description || null,
        project_public: projectPublic,
        version_id: versionId || undefined,
      });
      message.success("已从 JMX 创建性能用例");
      onCreated();
    } catch (e) {
      // ApiErr.details 带 rejected / dataset 等结构化原因；client 层已 toast message，
      // 这里只把「缺 CSV」这类可就地修复的错额外点名，让用户知道去哪补。
      if (e instanceof ApiErr && e.status === 409 && preview) {
        const ds = (e.details ?? {}) as { dataset?: string; basename?: string };
        if (ds.dataset) message.error(`数据集「${ds.dataset}」缺少对应 CSV（文件名 ${ds.basename}），在上方补齐后重传预览再提交`);
      }
    } finally { setCommitting(false); }
  }

  const counts = preview?.counts ?? {};
  const canCommit = !!preview && !rejected.length && !!name.trim() && !committing;

  return (
    <div data-testid="jmx-import">
      {/* ── 第一步：上传 JMX ── 裸 input + 按钮（files.tsx / UserImportWizard 同法）：
          antd Upload 的内部 input 没有 testid，契约测试量不到它；裸 input 是全仓上传入口的既有画法。 */}
      <Space style={{ marginBottom: 8 }} wrap>
        <Button icon={<UploadOutlined />} data-testid="jmx-pick" loading={previewing}
          onClick={() => jmxInputRef.current?.click()}>
          选择 .jmx 文件
        </Button>
        <input ref={jmxInputRef} type="file" accept=".jmx" data-testid="jmx-file-input"
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = ""; // 同一文件重选也要再触发 onChange
            if (f) void pickJmx(f);
          }} />
        {jmxFile && <Typography.Text data-testid="jmx-file-name" type="secondary">
          {jmxFile.name}{jmxFileId ? "（已上传文件库）" : "（上传中…）"}
        </Typography.Text>}
      </Space>
      {previewError && (
        <Alert data-testid="jmx-preview-error" type="error" showIcon style={{ marginBottom: 8 }}
          message="预览失败" description={previewError} />
      )}

      {preview && (<>
        {/* ── 三判定清单：supported / ignored / rejected 逐条列，不许静默丢 ── */}
        <Space size={6} style={{ marginBottom: 6 }} wrap data-testid="jmx-counts">
          <Tag color="success">已映射 {counts.supported ?? 0}</Tag>
          <Tag>已忽略 {counts.ignored ?? 0}</Tag>
          <Tag color="error">不支持 {counts.rejected ?? 0}</Tag>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            线程组 {preview.thread_groups.length} 个 · 数据集 {preview.csv_datasets.length} 个
            （清单口径与提交落库是同一份解析结果）
          </Typography.Text>
        </Space>
        {rejected.length > 0 && (
          <Alert data-testid="jmx-rejected" type="error" showIcon style={{ marginBottom: 8 }}
            message={`有 ${rejected.length} 个节点映射不了且影响流量结论，提交已被阻断`}
            description={(
              <ul data-testid="jmx-rejected-list" style={{ margin: 0, paddingLeft: 18 }}>
                {rejected.map((n: JmxNode, i) => (
                  <li key={i} data-testid={`jmx-node-rejected-${i}`}>
                    <Tag color="error">{n.tag}{n.name ? ` · ${n.name}` : ""}</Tag>
                    {n.reason}
                  </li>
                ))}
              </ul>
            )} />
        )}
        <details data-testid="jmx-nodes-details">
          <summary style={{ cursor: "pointer", color: tpv.text[3], marginBottom: 6 }}>
            展开全部 {preview.nodes.length} 条节点判定
          </summary>
          <Table<JmxNode> size="small" pagination={false}
            dataSource={preview.nodes.map((n, i) => ({ ...n, __k: `${i}` }))} rowKey="__k"
            columns={[
              { title: "元素", width: 200, render: (_, n) => n.tag + (n.name ? ` · ${n.name}` : "") },
              { title: "判定", width: 90, render: (_, n) => (
                <Tag color={VERDICT_META[n.verdict]?.color}>{VERDICT_META[n.verdict]?.label ?? n.verdict}</Tag>
              ) },
              { title: "说明", render: (_, n) => n.maps_to ? `${n.reason}（${n.maps_to}）` : n.reason },
            ]} />
        </details>

        {/* ── 第二步：逐线程组压力覆盖 ── */}
        {preview.thread_groups.length > 0 && (
          <div style={{ marginBottom: 10 }} data-testid="jmx-groups">
            <Typography.Text strong>压力覆盖（留空 = 保持 JMX 原值）</Typography.Text>
            {preview.thread_groups.map((g, gi) => {
              const o = overrides[g.name] ?? {};
              return (
                <div key={g.name} data-testid={`jmx-group-${gi}`}
                  style={{ display: "flex", gap: 12, alignItems: "center", marginTop: 6, flexWrap: "wrap" }}>
                  <Typography.Text style={{ minWidth: 140 }} ellipsis={{ tooltip: g.name }}>
                    {g.name}
                  </Typography.Text>
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    原值 {g.threads} 并发 / {g.duration_seconds}s / 爬坡 {g.ramp_seconds}s /
                    {g.loops === -1 ? " 无限循环" : ` ${g.loops} 轮`} / {g.samplers.length} 请求
                    {/* G08：策略也在"原值"里露出来——它是 JMX 里真写的组级值，
                        覆盖栏不填就按它跑（services._apply_overrides 未覆盖保持原值）。 */}
                    {" / "}{onSampleErrorLabel(g.on_sample_error)}
                  </Typography.Text>
                  {/* 上限 = 后端 THREADS_MAX / DURATION_MAX_SECONDS（api/performance.ts JMX_LIMITS 注出处）；
                      预览允许原样显示超限值（如 threads=500），提交前必须先覆盖到限内。 */}
                  <InputNumber size="small" style={{ width: 110 }} min={1} max={JMX_LIMITS.threadsMax}
                    placeholder={`并发≤${JMX_LIMITS.threadsMax}`} value={o.threads ?? null}
                    data-testid={`jmx-ov-threads-${gi}`}
                    onChange={(v) => setOverride(g.name, { threads: v ?? undefined })} />
                  <InputNumber size="small" style={{ width: 110 }} min={1} max={JMX_LIMITS.durationMaxSeconds}
                    placeholder={`秒≤${JMX_LIMITS.durationMaxSeconds}`} value={o.duration_seconds ?? null}
                    data-testid={`jmx-ov-duration-${gi}`}
                    onChange={(v) => setOverride(g.name, { duration_seconds: v ?? undefined })} />
                  <InputNumber size="small" style={{ width: 110 }} min={0}
                    placeholder="爬坡秒" value={o.ramp_seconds ?? null}
                    data-testid={`jmx-ov-ramp-${gi}`}
                    onChange={(v) => setOverride(g.name, { ramp_seconds: v ?? undefined })} />
                  {/* G08：留空 = 不覆盖，按上面那行"原值"里的策略跑。 */}
                  <Select size="small" allowClear style={{ width: 220 }}
                    placeholder="失败动作（不覆盖）" showSearch optionFilterProp="searchText"
                    value={o.on_sample_error ?? undefined}
                    data-testid={`jmx-ov-ose-${gi}`}
                    options={ON_SAMPLE_ERROR_OPTIONS}
                    onChange={(v: OnSampleError | undefined) => setOverride(g.name, { on_sample_error: v ?? undefined })} />
                </div>
              );
            })}
          </div>
        )}

        {/* ── CSV 数据集：JMX 引用了哪些、传没传到，逐条对账（缺件后端 commit 409）── */}
        <div style={{ marginBottom: 10 }} data-testid="jmx-csv-block">
          <Space style={{ marginBottom: 4 }} wrap>
            <Typography.Text strong>CSV 数据集</Typography.Text>
            <Button size="small" icon={<UploadOutlined />} loading={csvUploading}
              data-testid="jmx-csv-pick"
              disabled={csvEntries.length >= JMX_LIMITS.csvFilesMax}
              onClick={() => csvInputRef.current?.click()}>
              上传 CSV（≤{JMX_LIMITS.csvFilesMax} 件）
            </Button>
            <input ref={csvInputRef} type="file" accept=".csv" multiple data-testid="jmx-csv-input"
              style={{ display: "none" }}
              onChange={(e) => {
                const fs = Array.from(e.target.files ?? []);
                e.target.value = "";
                if (fs.length) void uploadCsvs(fs);
              }} />
            {csvEntries.length > 0 && preview.csv_datasets.length > 0 && (
              <Button size="small" onClick={() => void rePreviewWithCsvs()} data-testid="jmx-repreview">
                带 CSV 重新预览（回填列名）
              </Button>
            )}
          </Space>
          {preview.csv_datasets.length === 0 ? (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              这份 JMX 没有 CSVDataSet 节点，无需上传数据集。
            </Typography.Text>
          ) : preview.csv_datasets.map((ds, di) => {
            const matched = csvEntries.some((e) =>
              e.name.toLowerCase() === (ds.basename || ds.name).toLowerCase());
            return (
              <div key={ds.name} data-testid={`jmx-dataset-${di}`} style={{ fontSize: 12, marginTop: 2 }}>
                <Tag color={matched ? "success" : "warning"} data-testid={`jmx-dataset-state-${di}`}>
                  {matched ? "已配套" : "缺 CSV"}
                </Tag>
                {ds.name} ← {ds.basename || ds.filename}
                {ds.columns.length > 0 && `（列：${ds.columns.join(", ")}）`}
              </div>
            );
          })}
          {csvEntries.length > 0 && (
            <Typography.Text type="secondary" style={{ fontSize: 12, display: "block" }}>
              已上传 {csvEntries.length} 件：{csvEntries.map((e) => e.name).join("、")}
            </Typography.Text>
          )}
        </div>
      </>)}

      {/* ── 第三步：落库元信息 + 提交 ── */}
      <Form layout="vertical">
        <Space size={12} wrap>
          <Form.Item label="用例名称" required style={{ marginBottom: 8 }}>
            <Input data-testid="jmx-form-name" style={{ width: 260 }} maxLength={JMX_LIMITS.nameMaxLen}
              value={name} onChange={(e) => setName(e.target.value)} placeholder="如：下单链路压测（导入）" />
          </Form.Item>
          <Form.Item label={`超时毫秒（1-${JMX_LIMITS.timeoutMsMax}）`} style={{ marginBottom: 8 }}>
            {/* 上限 = ImportCommitIn.timeout_ms le=120000（api/performance.ts JMX_LIMITS.timeoutMsMax） */}
            <InputNumber data-testid="jmx-form-timeout" min={1} max={JMX_LIMITS.timeoutMsMax}
              value={timeoutMs} onChange={(v) => setTimeoutMs(v ?? 10000)} />
          </Form.Item>
        </Space>
        <Form.Item label="运行环境" style={{ marginBottom: 8 }}>
          <EnvSelect projectId={pid} value={envId} onChange={setEnvId}
            canManage={permsCan("env:config:update")} canCreate={permsCan("env:config:create")}
            testId="jmx-form-env" width={360} />
        </Form.Item>
        {versionOpts.length > 0 && (
          <Form.Item label="所属版本" style={{ marginBottom: 8 }}>
            <Select allowClear data-testid="jmx-form-version" style={{ width: 240 }}
              placeholder="不选则使用项目最新版本" value={versionId}
              options={versionOpts.map((v) => ({ value: v.id, label: v.name + (v.latest ? "（最新）" : "") }))}
              onChange={(v) => setVersionId(v)} />
          </Form.Item>
        )}
        <Space size={12} wrap>
          <Form.Item label="标签（逗号分隔）" style={{ marginBottom: 8 }}>
            <Input data-testid="jmx-form-tags" style={{ width: 200 }} value={tagsText}
              onChange={(e) => setTagsText(e.target.value)} placeholder="冒烟,核心" />
          </Form.Item>
          <Form.Item label="项目内公开" style={{ marginBottom: 8 }}>
            <Switch data-testid="jmx-form-public" checked={projectPublic} onChange={setProjectPublic} />
          </Form.Item>
        </Space>
        <Form.Item label="描述" style={{ marginBottom: 8 }}>
          <Input.TextArea data-testid="jmx-form-desc" rows={2} value={description}
            onChange={(e) => setDescription(e.target.value)} />
        </Form.Item>
      </Form>

      {preview && rejected.length > 0 && (
        <Typography.Text type="danger" data-testid="jmx-blocked-hint" style={{ display: "block", marginBottom: 6 }}>
          清单里有不支持节点，提交按钮已禁用——按 reason 修改 JMX 后重新上传。
        </Typography.Text>
      )}
      <Button type="primary" data-testid="jmx-commit" disabled={!canCommit}
        loading={committing} onClick={() => void commit()}>
        导入为性能用例
      </Button>
    </div>
  );
}
