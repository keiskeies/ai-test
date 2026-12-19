// G07「新建性能用例」多来源入口（导入 JMX 那刀的伴生件）：一个弹窗、四个页签——
// 手动新建 / 从接口用例转换 / 从场景创建 / 导入 JMX。
//
// 为什么做成"容器 + 页签"而不是四颗按钮：四个来源产出同一个东西（一条 perf_case），
// MS 也把新建收成一个下拉；入口拆四处后每加一种来源就多一颗按钮。
//
// 关键兼容约束（performanceCases.test.tsx 是 leader 冻结的）：点 perf-new 后**默认页签
// 必须就是手动新建**，且 perf-form-* 全套 testid 与 perf-save 的 POST body 逐项不变——
// 手动页签是 performanceCases.tsx 创建路径的等价复制（该文件归 leader，我这边不许改，
// 所以是复制表单而非抽公共件）。差异只有两点：外壳从裸 Modal 换成带页签的 ModalShell、
// 保存成功后同时回调 onCreated 让父页刷新列表。
//
// 权限：四个入口都要 performance:case:create（父页按钮已经挡过一层，进来后不再重复要）；
// 但「从接口用例转换」要额外能读 api:case:read、「从场景创建」要能读 scenario:read——
// 读不到候选就没有可选项，这两处用 StateView kind="locked" 明说缺什么，不画空态。
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert, Button, Form, Input, InputNumber, Select, Space, Switch, Tabs, Tag,
  Typography, message,
} from "antd";
import ModalShell from "../../ui/ModalShell";
import StateView from "../../ui/StateView";
import EnvSelect from "../../api/EnvPanel";
import { apiCaseViewApi, type CaseViewRow } from "../../api/apiCase";
import { sceneApi, type ScenarioListRow } from "../../api/scene";
import { useVersionOptions } from "../../shared/versionOptions";
import { perfApi, JMX_LIMITS } from "../../api/performance";
import type { AdvancedConfig, LoadConfig, PerfAssertion, PerfCaseCreateBody } from "../../api/performance";
import PressureConfigEditor, {
  defaultLoadConfig, loadConfigFromCase, newLoadGroup,
} from "./PressureConfig";
import AdvancedConfigEditor, { advancedConfigFromCase } from "./AdvancedConfig";
import JmxImport from "./JmxImport";
// G08：失败样本策略词表（与 performanceCases.tsx 同一份前端标签源，不各抄一遍）。
import { ON_SAMPLE_ERROR_OPTIONS, ON_SAMPLE_ERROR_DEFAULT, onSampleErrorHint } from "./onSampleError";
import InlineSchedule, { type InlineScheduleHandle } from "./InlineSchedule";
import type { OnSampleError } from "../../api/performance";

// 与 performanceCases.tsx 同一组词表/默认值（那边冻结，这里同步一份；改一边忘了另一边
// 会以「新建弹窗字段对不上」的红测试暴露，不是静默漂移）。
const METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];

type Draft = {
  name: string; method: string; url: string; headersText: string;
  bodyType: string; bodyContent: string; assertionsText: string;
  concurrency: number; duration_seconds: number; ramp_up_seconds: number;
  think_time_seconds: number; timeout_ms: number;
  /** G08：手动新建产出 source=request，这一栏执行侧真读（services.py:323）。 */
  on_sample_error: OnSampleError;
  env_id: string;
  tagsText: string; description: string; version_id: string; project_public: boolean;
};

const EMPTY_DRAFT: Draft = {
  name: "", method: "GET", url: "", headersText: "", bodyType: "none", bodyContent: "",
  assertionsText: "[]", concurrency: 10, duration_seconds: 5, ramp_up_seconds: 0,
  think_time_seconds: 0, timeout_ms: 10000, on_sample_error: ON_SAMPLE_ERROR_DEFAULT,
  env_id: "", tagsText: "", description: "",
  version_id: "", project_public: true,
};

function parseHeaders(text: string): string[][] {
  return text.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const i = line.indexOf(":");
    if (i < 0) throw new Error(`请求头「${line}」缺少冒号（格式：Key: Value）`);
    return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
  });
}

function parseAssertions(text: string): PerfAssertion[] {
  if (!text.trim()) return [];
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new Error("断言必须是合法 JSON 数组，如 [{\"type\":\"status_code\",\"expected\":200}]"); }
  if (!Array.isArray(v)) throw new Error("断言必须是 JSON 数组");
  return v as PerfAssertion[];
}

/** discarded 如实回显（convert / from-scenario 共用；CaseList 的 convert-discard 同法）：
 *  每一条 {field, reason} 都列出来，不许静默丢——搬不走的东西用户必须看得见。 */
function DiscardEcho(props: { out: { perf_case: { name: string }; discarded: { field: string; reason: string }[] }; testId: string }) {
  const { out, testId } = props;
  return (
    <Alert type="success" showIcon data-testid={testId} style={{ marginTop: 10 }}
      message={`已创建性能用例「${out.perf_case.name}」`}
      description={(
        <div>
          {out.discarded.length === 0 ? (
            <Typography.Text style={{ fontSize: 12 }}>原对象内容全部映射，没有丢弃项。</Typography.Text>
          ) : (
            <ul data-testid={testId + "-list"} style={{ margin: 0, paddingLeft: 18 }}>
              {out.discarded.map((d, i) => (
                <li key={i} data-testid={`${testId}-discard-${i}`}>
                  <Tag>{d.field}</Tag>{d.reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )} />
  );
}

/** 四个来源的机器名（onCreated 回带给父页决定"关不关弹窗"）。 */
export type CreateSource = "manual" | "convert" | "scenario" | "jmx";

export default function PerfCreateTabs(props: {
  projectId: string;
  permsCan: (pattern: string) => boolean;
  open: boolean;
  onClose: () => void;
  /** 任一来源创建成功都回调，带来源：手动/JMX 建完父页通常直接关窗刷列表，
   *  转换/场景两条要留着弹窗看 discarded 回显，由父页按 source 决定。 */
  onCreated: (source: CreateSource) => void;
}) {
  const { projectId: pid, permsCan, open, onClose, onCreated } = props;
  // 0134：手动新建内联定时配置（默认不勾选；勾选后随用例创建一起创建定时任务）。
  const inlineSchedRef = useRef<InlineScheduleHandle>(null);
  const [tab, setTab] = useState("manual");
  const [busy, setBusy] = useState(false);

  // —— 手动新建（performanceCases 创建路径的等价复制）——
  const [form] = Form.useForm<Draft>();
  // 失败样本策略副标题随选择变（getFieldValue 不触发重渲染）。
  const manualOse = Form.useWatch("on_sample_error", form);
  // 0129：手动新建可选的高级能力——多线程组负载配置 / 高级配置。默认关闭：
  // 不启用时 POST body 逐字仍是旧形状（并发/时长/爬坡走用例列），启用后才带上
  // load_config / advanced_config（后端 source=request 见 groups 走 _execute_plan）。
  const [loadEnabled, setLoadEnabled] = useState(false);
  const [advEnabled, setAdvEnabled] = useState(false);
  const [manualLoad, setManualLoad] = useState<LoadConfig>(() => loadConfigFromCase(null));
  const [manualAdv, setManualAdv] = useState<AdvancedConfig>(() => advancedConfigFromCase(null));

  // —— 从接口用例转换 ——
  const [apiKw, setApiKw] = useState("");
  const [apiRows, setApiRows] = useState<CaseViewRow[]>([]);
  const [apiLoading, setApiLoading] = useState(false);
  const [apiPicked, setApiPicked] = useState<CaseViewRow | null>(null);
  const [apiName, setApiName] = useState("");
  const [convertOut, setConvertOut] = useState<null | Awaited<ReturnType<typeof perfApi.convert>>>(null);

  // —— 从场景创建 ——
  const [scKw, setScKw] = useState("");
  const [scRows, setScRows] = useState<ScenarioListRow[]>([]);
  const [scLoading, setScLoading] = useState(false);
  const [scPicked, setScPicked] = useState<ScenarioListRow | null>(null);
  const [scForm, setScForm] = useState({
    name: "", threads: 10, duration_seconds: 5, ramp_seconds: 0, think_time_seconds: 0,
    timeout_ms: 10000, on_sample_error: ON_SAMPLE_ERROR_DEFAULT,
    env_id: null as string | null, tagsText: "", description: "",
    project_public: true, version_id: undefined as string | undefined,
  });
  const [scOut, setScOut] = useState<null | Awaited<ReturnType<typeof perfApi.fromScenario>>>(null);

  // 版本候选：读父页 performanceCases 拉的那一份共用候选（见 shared/versionOptions）。
  // 本组件常驻挂载（ModalShell 靠 open 控制显隐），自己拉会变成「每进一次列表页就打一次、
  // 弹窗没开也打」；父页进项目时必然拉一次，这里只读那一件。
  const versionOpts = useVersionOptions(pid);

  useEffect(() => {
    if (!open) return;
    form.setFieldsValue(EMPTY_DRAFT);
    setLoadEnabled(false);
    setAdvEnabled(false);
    setManualLoad(loadConfigFromCase(null));
    setManualAdv(advancedConfigFromCase(null));
  }, [open, form]);

  // permsCan 是父层传入的函数（每轮 render 换引用）——不许进 effect 依赖，
  // 否则「effect → setState → 父重渲染 → 新函数 → effect」闭环。先折成稳定布尔值。
  const canReadApiCase = permsCan("api:case:read");
  const canReadScenario = permsCan("scenario:read");

  // 页签切换才拉候选（懒加载：不开转换页签不打 /api-case-view）。
  const loadApi = useCallback(async (): Promise<void> => {
    setApiLoading(true);
    try {
      const r = await apiCaseViewApi.list({ project_id: pid, keyword: apiKw.trim() || undefined, size: 20 });
      setApiRows(r.items);
    } catch { setApiRows([]); } finally { setApiLoading(false); }
  }, [pid, apiKw]);
  useEffect(() => {
    if (open && tab === "convert" && canReadApiCase) void loadApi();
  }, [open, tab, loadApi, canReadApiCase]);

  const loadSc = useCallback(async (): Promise<void> => {
    setScLoading(true);
    try {
      const r = await sceneApi.list({ project_id: pid, keyword: scKw.trim() || undefined, current: 1, size: 20 });
      setScRows(r.items);
    } catch { setScRows([]); } finally { setScLoading(false); }
  }, [pid, scKw]);
  useEffect(() => {
    if (open && tab === "scenario" && canReadScenario) void loadSc();
  }, [open, tab, loadSc, canReadScenario]);

  /** 启用多线程组时用当前草稿的并发/时长/爬坡/失败策略初始化第一组（不启用就不发 load_config）。 */
  function enableManualLoad(on: boolean): void {
    setLoadEnabled(on);
    if (!on) return;
    const d = form.getFieldsValue() as Partial<Draft>;
    const g = newLoadGroup("线程组1");
    if (typeof d.concurrency === "number") g.threads = d.concurrency;
    if (typeof d.duration_seconds === "number") g.duration_seconds = d.duration_seconds;
    if (typeof d.ramp_up_seconds === "number") g.ramp_seconds = d.ramp_up_seconds;
    if (d.on_sample_error) g.on_sample_error = d.on_sample_error;
    setManualLoad(defaultLoadConfig([g]));
  }

  async function saveManual(): Promise<boolean> {
    let d: Draft;
    try { d = await form.validateFields() as Draft; } catch { return false; }
    let headers: string[][]; let assertions: PerfAssertion[];
    try {
      headers = parseHeaders(d.headersText);
      assertions = parseAssertions(d.assertionsText);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "字段格式错误");
      return false;
    }
    const payload: PerfCaseCreateBody = {
      project_id: pid, name: d.name, method: d.method, url: d.url,
      headers, body: { type: d.bodyType, content: d.bodyContent || null }, assertions,
      concurrency: d.concurrency, duration_seconds: d.duration_seconds,
      ramp_up_seconds: d.ramp_up_seconds, think_time_seconds: d.think_time_seconds,
      timeout_ms: d.timeout_ms, on_sample_error: d.on_sample_error,
      env_id: d.env_id || null,
      tags: d.tagsText.split(",").map((t) => t.trim()).filter(Boolean),
      description: d.description || null, project_public: d.project_public,
      version_id: d.version_id || undefined,
      ...(loadEnabled ? { load_config: manualLoad } : {}),
      ...(advEnabled ? { advanced_config: manualAdv } : {}),
    };
    const created = await perfApi.create(payload);
    const sr = await inlineSchedRef.current?.commit(created.id, d.name);
    if (sr && !sr.ok) {
      message.warning("用例已创建，但定时配置未保存：" + (sr.error ?? "未知原因"));
    } else {
      message.success("已创建性能用例");
    }
    return true;
  }

  async function runConvert(): Promise<boolean> {
    if (!apiPicked) { message.warning("先选一条接口用例"); return false; }
    const out = await perfApi.convert({
      project_id: pid, source_type: "api_case", source_id: apiPicked.id,
      name: apiName.trim() || undefined,
    });
    setConvertOut(out);
    message.success("已从接口用例创建性能用例");
    return true;
  }

  async function runScenario(): Promise<boolean> {
    if (!scPicked) { message.warning("先选一条场景"); return false; }
    if (scForm.ramp_seconds > scForm.duration_seconds) {
      message.error("爬坡秒数不能大于持续时间"); return false;
    }
    const out = await perfApi.fromScenario({
      project_id: pid, scenario_id: scPicked.id,
      name: scForm.name.trim() || undefined,
      threads: scForm.threads, duration_seconds: scForm.duration_seconds,
      ramp_seconds: scForm.ramp_seconds, think_time_seconds: scForm.think_time_seconds,
      timeout_ms: scForm.timeout_ms, on_sample_error: scForm.on_sample_error,
      env_id: scForm.env_id,
      tags: scForm.tagsText.split(",").map((t) => t.trim()).filter(Boolean),
      description: scForm.description || null, project_public: scForm.project_public,
      version_id: scForm.version_id || undefined,
    });
    setScOut(out);
    message.success("已从场景创建性能用例");
    return true;
  }

  async function onOk(): Promise<void> {
    setBusy(true);
    try {
      let ok = false;
      if (tab === "manual") ok = await saveManual();
      else if (tab === "convert") ok = await runConvert();
      else if (tab === "scenario") ok = await runScenario();
      if (ok) onCreated(tab as CreateSource);
    } catch { /* client 已 toast（ApiErr 的 details 由各自 catch 补充） */ }
    finally { setBusy(false); }
  }

  const manualTab = (
    <div data-testid="perf-tab-manual">
      <Form form={form} layout="vertical" initialValues={EMPTY_DRAFT}>
        <Form.Item label="名称" name="name" rules={[{ required: true, message: "请输入名称" }]}>
          <Input data-testid="perf-form-name" maxLength={JMX_LIMITS.nameMaxLen} placeholder="如：首页压测" />
        </Form.Item>
        <Space size={12} style={{ display: "flex" }}>
          <Form.Item label="方法" name="method" rules={[{ required: true }]}>
            <Select data-testid="perf-form-method" style={{ width: 120 }}
              options={METHODS.map((m) => ({ label: m, value: m }))} />
          </Form.Item>
          <Form.Item label="URL" name="url" rules={[{ required: true, message: "请输入 URL" }]} style={{ flex: 1 }}>
            <Input data-testid="perf-form-url" placeholder="http://host/path" />
          </Form.Item>
        </Space>
        <Form.Item label="请求头（每行 Key: Value）" name="headersText">
          <Input.TextArea data-testid="perf-form-headers" rows={2} placeholder={"Content-Type: application/json"} />
        </Form.Item>
        <Space size={12} style={{ display: "flex" }}>
          <Form.Item label="请求体类型" name="bodyType">
            <Select data-testid="perf-form-body-type" style={{ width: 140 }}
              options={["none", "json", "text", "form"].map((t) => ({ label: t, value: t }))} />
          </Form.Item>
          <Form.Item label="请求体内容" name="bodyContent" style={{ flex: 1 }}>
            <Input.TextArea data-testid="perf-form-body-content" rows={2} placeholder='{"a":1}' />
          </Form.Item>
        </Space>
        <Form.Item label='断言（JSON 数组，如 [{"type":"status_code","expected":200}]）' name="assertionsText">
          <Input.TextArea data-testid="perf-form-assertions" rows={3} />
        </Form.Item>
        <Space size={12} wrap>
          <Form.Item label="并发数（1-200）" name="concurrency" rules={[{ required: true }]}>
            <InputNumber data-testid="perf-form-concurrency" min={1} max={JMX_LIMITS.threadsMax} />
          </Form.Item>
          <Form.Item label="持续时间秒（1-60）" name="duration_seconds" rules={[{ required: true }]}>
            <InputNumber data-testid="perf-form-duration" min={1} max={JMX_LIMITS.durationMaxSeconds} />
          </Form.Item>
          <Form.Item label="爬坡秒数" name="ramp_up_seconds">
            <InputNumber data-testid="perf-form-ramp" min={0} max={JMX_LIMITS.durationMaxSeconds} />
          </Form.Item>
          <Form.Item label="思考时间秒" name="think_time_seconds">
            <InputNumber data-testid="perf-form-think" min={0} max={JMX_LIMITS.thinkTimeMaxSeconds} />
          </Form.Item>
          <Form.Item label="超时毫秒" name="timeout_ms" rules={[{ required: true }]}>
            <InputNumber data-testid="perf-form-timeout" min={1} max={JMX_LIMITS.timeoutMsMax} />
          </Form.Item>
        </Space>
        {/* G08：手动新建= source request，这一栏执行侧真读（与编辑弹窗同口径）。 */}
        <Form.Item label="取样器错误后的动作" name="on_sample_error"
          extra={<span data-testid="perf-form-ose-hint">{onSampleErrorHint(manualOse)}</span>}>
          <Select data-testid="perf-form-ose" showSearch optionFilterProp="searchText"
            style={{ width: 320 }} options={ON_SAMPLE_ERROR_OPTIONS} />
        </Form.Item>
        <Form.Item label="运行环境" name="env_id">
          <EnvSelect projectId={pid} testId="perf-form-env" width={360}
            canManage={permsCan("env:config:update")} canCreate={permsCan("env:config:create")} />
        </Form.Item>
        {versionOpts.length > 0 && (
          <Form.Item label="所属版本" name="version_id">
            <Select allowClear data-testid="perf-form-version" style={{ width: 240 }}
              placeholder="不选则使用项目最新版本"
              options={versionOpts.map((v) => ({ value: v.id, label: v.name + (v.latest ? "（最新）" : "") }))} />
          </Form.Item>
        )}
        <Form.Item label="项目内公开" name="project_public" valuePropName="checked">
          <Switch data-testid="perf-form-public" />
        </Form.Item>
        <Form.Item label="标签（逗号分隔）" name="tagsText">
          <Input data-testid="perf-form-tags" placeholder="冒烟,核心" />
        </Form.Item>
        <Form.Item label="描述" name="description">
          <Input.TextArea data-testid="perf-form-desc" rows={2} />
        </Form.Item>
      </Form>
      {/* 0129：可选高级能力（默认关闭，不启用时请求体与旧版逐字一致）。 */}
      <div style={{ marginTop: 12 }} data-testid="perf-manual-advanced">
        <Space size={6} style={{ marginBottom: 8 }}>
          <Switch data-testid="perf-form-load-enable" checked={loadEnabled}
            onChange={enableManualLoad} />
          <Typography.Text strong>启用多线程组负载配置</Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">
            启用后执行按下列线程组（模式/迭代/RPS 限额/顺序执行/自动停止）运行，上面的并发/时长/爬坡仅作占位
          </Typography.Text>
        </Space>
        {loadEnabled && (
          <PressureConfigEditor value={manualLoad} onChange={setManualLoad} testId="perf-new-load" />
        )}
        <Space size={6} style={{ marginTop: 12, marginBottom: 8 }}>
          <Switch data-testid="perf-form-adv-enable" checked={advEnabled}
            onChange={setAdvEnabled} />
          <Typography.Text strong>启用高级配置</Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">
            超时/统计粒度/自定义响应码/DNS 绑定/CSV 选项/参数/监控器（监控器仅保存与回显）
          </Typography.Text>
        </Space>
        {advEnabled && (
          <AdvancedConfigEditor value={manualAdv} onChange={setManualAdv} testId="perf-new-adv" />
        )}
        <div style={{ marginTop: 12 }}>
          <InlineSchedule ref={inlineSchedRef} projectId={pid} subjectId={null}
            canRead={permsCan("schedule:task:read")}
            canCreate={permsCan("schedule:task:create")}
            canUpdate={permsCan("schedule:task:update")}
            testIdPrefix="perf-new" />
        </div>
      </div>
    </div>
  );

  const convertTab = !permsCan("api:case:read") ? (
    <StateView kind="locked" compact title="看不到接口用例候选" testId="perf-convert-locked"
      desc="这一页签要读接口用例列表（权限 api:case:read）；没有读权限时可以改用「手动新建」。" />
  ) : (
    <div data-testid="perf-tab-convert">
      <Input.Search allowClear data-testid="perf-convert-search" style={{ width: 260, marginBottom: 8 }}
        placeholder="搜索接口用例名称" value={apiKw}
        onChange={(e) => setApiKw(e.target.value)} onSearch={() => void loadApi()} />
      {apiPicked ? (
        <div data-testid="perf-convert-picked">
          <Space wrap style={{ marginBottom: 8 }}>
            <Tag color="processing">已选：{apiPicked.name}</Tag>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {apiPicked.definition_method} {apiPicked.definition_path}
            </Typography.Text>
            <Button size="small" data-testid="perf-convert-repick"
              onClick={() => { setApiPicked(null); setConvertOut(null); }}>重选</Button>
          </Space>
          <Form layout="vertical">
            <Form.Item label="用例名称（留空沿用来源名）" style={{ marginBottom: 8 }}>
              <Input data-testid="perf-convert-name" style={{ width: 300 }} maxLength={JMX_LIMITS.nameMaxLen}
                value={apiName} onChange={(e) => setApiName(e.target.value)} />
            </Form.Item>
          </Form>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            点右下「创建」发 POST /performance-cases/convert；搬不进性能域的内容会在结果里逐条列明。
          </Typography.Text>
          {convertOut && <DiscardEcho out={convertOut} testId="perf-convert-result" />}
        </div>
      ) : (
        <div data-testid="perf-convert-list" aria-busy={apiLoading}>
          {apiRows.length === 0 && !apiLoading && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {apiKw.trim() ? "当前关键词下没有接口用例" : "接口用例列表为空，先去接口管理建用例，或改用「手动新建」。"}
            </Typography.Text>
          )}
          {apiRows.map((r, i) => (
            <div key={r.id} data-testid={`perf-apicase-row-${i}`}
              style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0" }}>
              <Button type="link" size="small" data-testid={`perf-apicase-pick-${i}`}
                style={{ paddingLeft: 0 }}
                onClick={() => { setApiPicked(r); setConvertOut(null); setApiName(""); }}>选用</Button>
              <Typography.Text ellipsis style={{ flex: 1 }}>{r.name}</Typography.Text>
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {r.definition_method} {r.definition_path}
              </Typography.Text>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const scenarioTab = !permsCan("scenario:read") ? (
    <StateView kind="locked" compact title="看不到场景候选" testId="perf-scenario-locked"
      desc="这一页签要读场景列表（权限 scenario:read）；没有读权限时可以改用「手动新建」。" />
  ) : (
    <div data-testid="perf-tab-scenario">
      <Input.Search allowClear data-testid="perf-scenario-search" style={{ width: 260, marginBottom: 8 }}
        placeholder="搜索场景名称" value={scKw}
        onChange={(e) => setScKw(e.target.value)} onSearch={() => void loadSc()} />
      {scPicked ? (
        <div data-testid="perf-scenario-picked">
          <Space wrap style={{ marginBottom: 8 }}>
            <Tag color="processing">已选：{scPicked.name}</Tag>
            <Button size="small" data-testid="perf-scenario-repick"
              onClick={() => { setScPicked(null); setScOut(null); }}>重选</Button>
          </Space>
          <Form layout="vertical">
            {/* 默认值 = 后端 FromScenarioIn 的字段默认（api/performance.ts 有逐字段出处）。 */}
            <Form.Item label="用例名称（留空沿用场景名）" style={{ marginBottom: 8 }}>
              <Input data-testid="perf-scenario-name" style={{ width: 300 }} maxLength={JMX_LIMITS.nameMaxLen}
                value={scForm.name} onChange={(e) => setScForm({ ...scForm, name: e.target.value })} />
            </Form.Item>
            <Space size={12} wrap>
              <Form.Item label={`并发（1-${JMX_LIMITS.threadsMax}）`} style={{ marginBottom: 8 }}>
                <InputNumber data-testid="perf-scenario-threads" min={1} max={JMX_LIMITS.threadsMax}
                  value={scForm.threads}
                  onChange={(v) => setScForm({ ...scForm, threads: v ?? 10 })} />
              </Form.Item>
              <Form.Item label={`持续秒（1-${JMX_LIMITS.durationMaxSeconds}）`} style={{ marginBottom: 8 }}>
                <InputNumber data-testid="perf-scenario-duration" min={1} max={JMX_LIMITS.durationMaxSeconds}
                  value={scForm.duration_seconds}
                  onChange={(v) => setScForm({ ...scForm, duration_seconds: v ?? 5 })} />
              </Form.Item>
              <Form.Item label="爬坡秒" style={{ marginBottom: 8 }}>
                <InputNumber data-testid="perf-scenario-ramp" min={0} max={JMX_LIMITS.durationMaxSeconds}
                  value={scForm.ramp_seconds}
                  onChange={(v) => setScForm({ ...scForm, ramp_seconds: v ?? 0 })} />
              </Form.Item>
              <Form.Item label={`思考时间秒（0-${JMX_LIMITS.thinkTimeMaxSeconds}）`} style={{ marginBottom: 8 }}>
                <InputNumber data-testid="perf-scenario-think" min={0} max={JMX_LIMITS.thinkTimeMaxSeconds}
                  value={scForm.think_time_seconds}
                  onChange={(v) => setScForm({ ...scForm, think_time_seconds: v ?? 0 })} />
              </Form.Item>
              <Form.Item label={`超时毫秒（1-${JMX_LIMITS.timeoutMsMax}）`} style={{ marginBottom: 8 }}>
                <InputNumber data-testid="perf-scenario-timeout" min={1} max={JMX_LIMITS.timeoutMsMax}
                  value={scForm.timeout_ms}
                  onChange={(v) => setScForm({ ...scForm, timeout_ms: v ?? 10000 })} />
              </Form.Item>
            </Space>
            {/* G08：场景形态只有一个合成线程组，选中的策略落进那份快照（services 建组处
                读 payload.on_sample_error），不是写那条永远不被读的用例列。 */}
            <Form.Item label="取样器错误后的动作" style={{ marginBottom: 8 }}
              extra={<span data-testid="perf-scenario-ose-hint">{onSampleErrorHint(scForm.on_sample_error)}</span>}>
              <Select data-testid="perf-scenario-ose" showSearch optionFilterProp="searchText"
                style={{ width: 320 }} value={scForm.on_sample_error}
                options={ON_SAMPLE_ERROR_OPTIONS}
                onChange={(v: OnSampleError) => setScForm({ ...scForm, on_sample_error: v })} />
            </Form.Item>
            <Form.Item label="运行环境" style={{ marginBottom: 8 }}>
              <EnvSelect projectId={pid} value={scForm.env_id}
                onChange={(v) => setScForm({ ...scForm, env_id: v })}
                canManage={permsCan("env:config:update")} canCreate={permsCan("env:config:create")}
                testId="perf-scenario-env" width={360} />
            </Form.Item>
            {versionOpts.length > 0 && (
              <Form.Item label="所属版本" style={{ marginBottom: 8 }}>
                <Select allowClear data-testid="perf-scenario-version" style={{ width: 240 }}
                  placeholder="不选则使用项目最新版本" value={scForm.version_id}
                  options={versionOpts.map((v) => ({ value: v.id, label: v.name + (v.latest ? "（最新）" : "") }))}
                  onChange={(v) => setScForm({ ...scForm, version_id: v })} />
              </Form.Item>
            )}
            <Space size={12} wrap>
              <Form.Item label="标签（逗号分隔）" style={{ marginBottom: 8 }}>
                <Input data-testid="perf-scenario-tags" style={{ width: 200 }} value={scForm.tagsText}
                  onChange={(e) => setScForm({ ...scForm, tagsText: e.target.value })} />
              </Form.Item>
              <Form.Item label="项目内公开" style={{ marginBottom: 8 }}>
                <Switch data-testid="perf-scenario-public" checked={scForm.project_public}
                  onChange={(v) => setScForm({ ...scForm, project_public: v })} />
              </Form.Item>
            </Space>
            <Form.Item label="描述" style={{ marginBottom: 8 }}>
              <Input.TextArea data-testid="perf-scenario-desc" rows={2} value={scForm.description}
                onChange={(e) => setScForm({ ...scForm, description: e.target.value })} />
            </Form.Item>
          </Form>
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            点右下「创建」发 POST /performance-cases/from-scenario：场景步骤抄一次后各自演化，
            非 HTTP 步骤与提取器的丢弃项会在结果里逐条列明。
          </Typography.Text>
          {scOut && <DiscardEcho out={scOut} testId="perf-scenario-result" />}
        </div>
      ) : (
        <div data-testid="perf-scenario-list" aria-busy={scLoading}>
          {scRows.length === 0 && !scLoading && (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {scKw.trim() ? "当前关键词下没有场景" : "场景列表为空，先去接口管理建场景，或改用「手动新建」。"}
            </Typography.Text>
          )}
          {scRows.map((r, i) => (
            <div key={r.id} data-testid={`perf-scenario-row-${i}`}
              style={{ display: "flex", alignItems: "center", gap: 8, padding: "4px 0" }}>
              <Button type="link" size="small" data-testid={`perf-scenario-pickbtn-${i}`}
                style={{ paddingLeft: 0 }}
                onClick={() => { setScPicked(r); setScOut(null); setScForm({ ...scForm, name: "" }); }}>选用</Button>
              <Typography.Text ellipsis style={{ flex: 1 }}>{r.name}</Typography.Text>
            </div>
          ))}
        </div>
      )}
    </div>
  );

  const jmxTab = (
    <div data-testid="perf-tab-jmx">
      <JmxImport projectId={pid} permsCan={permsCan} versionOpts={versionOpts}
        onCreated={() => onCreated("jmx")} />
    </div>
  );

  return (
    <ModalShell open={open} title="新建性能用例" size="lg" destroyOnHidden
      okText="创建" cancelText="取消" confirmLoading={busy}
      okButtonProps={{ "data-testid": "perf-save", style: tab === "jmx" ? { display: "none" } : undefined }}
      onCancel={onClose} onOk={() => void onOk()}>
      <Tabs activeKey={tab} onChange={setTab} data-testid="perf-create-tabs"
        items={[
          { key: "manual", label: "手动新建", children: manualTab },
          { key: "convert", label: "从接口用例转换", children: convertTab },
          { key: "scenario", label: "从场景创建", children: scenarioTab },
          { key: "jmx", label: "导入 JMX", children: jmxTab },
        ]} />
    </ModalShell>
  );
}
