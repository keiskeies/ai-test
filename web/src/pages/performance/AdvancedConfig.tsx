// 高级配置编辑器（P0-2）：对标 MS PerformanceAdvancedConfig.vue——
// 连接/响应超时、统计粒度（9 档）、自定义响应码、脚本缓存、DNS 绑定、CSV 数据集选项、
// 参数 / 属性 / 系统属性三张键值表、监控器（名称/IP/端口/描述 + PromQL 指标模板）。
//
// 生效边界（与后端 AdvancedConfigIn 注释同口径，不假装生效）：
//   · 真正进执行的：连接/响应超时、统计粒度、自定义响应码、DNS 绑定、CSV 选项、params（${name} 变量）；
//   · 只保存与导出的：cache_script、properties、system_properties（本引擎不跑 JMeter JVM）；
//   · 只回显配置的：monitors（本仓无 Prometheus 采集源，报告页如实标“未采集”）。
import { useEffect, useState } from "react";
import { Alert, Button, Card, Input, InputNumber, Select, Space, Switch, Table, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { PlusOutlined } from "../../ui/icons";
import type {
  AdvancedConfig, CsvConfig, CsvShareMode, DomainBind, KeyValue, Monitor, PerfCase,
} from "../../api/performance";
import { PERF_CONFIG_LIMITS, PERF_GRANULARITIES } from "../../api/performance";

export function defaultAdvancedConfig(): AdvancedConfig {
  return {
    connect_timeout_ms: null,
    response_timeout_ms: null,
    granularity: 1,
    custom_http_codes: [],
    cache_script: false,
    domain_bind: [],
    csv_configs: {},
    params: [],
    properties: [],
    system_properties: [],
    monitors: [],
  };
}

function normalizeKv(raw: unknown): KeyValue[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((x, i) => {
    const r = (x ?? {}) as Record<string, unknown>;
    return {
      name: typeof r.name === "string" ? r.name : `item${i + 1}`,
      value: typeof r.value === "string" ? r.value : String(r.value ?? ""),
      enable: r.enable !== false,
    };
  });
}

function normalizeCsv(raw: unknown): CsvConfig {
  const r = (raw ?? {}) as Record<string, unknown>;
  const share: CsvShareMode = r.share_mode === "all" || r.share_mode === "group" ? r.share_mode : "thread";
  return {
    csv_split: r.csv_split === true,
    csv_has_header: r.csv_has_header !== false,
    recycle: r.recycle !== false,
    stop_thread: r.stop_thread === true,
    share_mode: share,
  };
}

function normalizeMonitor(raw: unknown, i: number): Monitor {
  const r = (raw ?? {}) as Record<string, unknown>;
  const metrics = Array.isArray(r.metrics) ? r.metrics.map((m) => {
    const mm = (m ?? {}) as Record<string, unknown>;
    return { label: String(mm.label ?? ""), promql: String(mm.promql ?? "") };
  }) : [];
  return {
    name: typeof r.name === "string" ? r.name : `监控器${i + 1}`,
    ip: typeof r.ip === "string" ? r.ip : "",
    port: typeof r.port === "number" ? r.port : 9090,
    description: typeof r.description === "string" ? r.description : "",
    metrics,
  };
}

/** 存量 / 新用例 → 编辑器值（缺省按后端默认：粒度 1 秒、其余空）。 */
export function advancedConfigFromCase(c: PerfCase | null): AdvancedConfig {
  const base = defaultAdvancedConfig();
  const raw = c?.advanced_config;
  if (!raw || typeof raw !== "object") return base;
  const r = raw as Record<string, unknown>;
  const csv: Record<string, CsvConfig> = {};
  if (r.csv_configs && typeof r.csv_configs === "object") {
    for (const [k, v] of Object.entries(r.csv_configs as Record<string, unknown>)) {
      csv[k] = normalizeCsv(v);
    }
  }
  return {
    connect_timeout_ms: typeof r.connect_timeout_ms === "number" ? r.connect_timeout_ms : null,
    response_timeout_ms: typeof r.response_timeout_ms === "number" ? r.response_timeout_ms : null,
    granularity: typeof r.granularity === "number" ? r.granularity : 1,
    custom_http_codes: Array.isArray(r.custom_http_codes)
      ? r.custom_http_codes.filter((x): x is number => typeof x === "number") : [],
    cache_script: r.cache_script === true,
    domain_bind: Array.isArray(r.domain_bind)
      ? (r.domain_bind as Array<Record<string, unknown>>).map((d) => ({
        domain: String(d.domain ?? ""),
        ip: String(d.ip ?? ""),
        enable: d.enable !== false,
      }))
      : [],
    csv_configs: csv,
    params: normalizeKv(r.params),
    properties: normalizeKv(r.properties),
    system_properties: normalizeKv(r.system_properties),
    monitors: Array.isArray(r.monitors)
      ? (r.monitors as unknown[]).map((m, i) => normalizeMonitor(m, i)) : [],
  };
}

/** 自定义响应码：逗号分隔文本 ↔ 100..599 去重整数数组（后端校验同尺；非法 token 不落值）。 */
export function parseCustomCodes(text: string): number[] {
  const out: number[] = [];
  for (const tok of text.split(/[,，\s]+/)) {
    if (!tok.trim()) continue;
    const n = Number(tok);
    if (!Number.isInteger(n) || n < PERF_CONFIG_LIMITS.codeMin || n > PERF_CONFIG_LIMITS.codeMax) continue;
    if (!out.includes(n)) out.push(n);
  }
  return out;
}

function CodesInput({ codes, onChange, testId }: {
  codes: number[]; onChange: (next: number[]) => void; testId: string;
}) {
  const joined = codes.join(",");
  const [text, setText] = useState(joined);
  useEffect(() => {
    // 外部值变了（重新打开弹窗 / 规范化）才回填文本；用户正在输入的中间态不覆盖。
    setText((old) => (parseCustomCodes(old).join(",") === joined ? old : joined));
  }, [joined]);
  return (
    <Input data-testid={testId} style={{ width: 320 }} value={text}
      placeholder="如 200,201,302（逗号分隔，范围 100-599）"
      onChange={(e) => { setText(e.target.value); onChange(parseCustomCodes(e.target.value)); }} />
  );
}

function KvTable({ rows, onChange, testId }: {
  rows: KeyValue[]; onChange: (next: KeyValue[]) => void; testId: string;
}) {
  const patch = (i: number, p: Partial<KeyValue>): void =>
    onChange(rows.map((r, j) => (j === i ? { ...r, ...p } : r)));
  const cols: ColumnsType<KeyValue> = [
    { title: "启用", key: "enable", width: 70, render: (_: unknown, r: KeyValue) => (
      <Switch data-testid={`${testId}-${rows.indexOf(r)}-enable`} checked={r.enable}
        onChange={(v) => patch(rows.indexOf(r), { enable: v })} />
    ) },
    { title: "名称", key: "name", render: (_: unknown, r: KeyValue) => {
      const i = rows.indexOf(r);
      return <Input data-testid={`${testId}-${i}-name`} value={r.name} maxLength={255}
        onChange={(e) => patch(i, { name: e.target.value })} />;
    } },
    { title: "值", key: "value", render: (_: unknown, r: KeyValue) => {
      const i = rows.indexOf(r);
      return <Input data-testid={`${testId}-${i}-value`} value={r.value} maxLength={4000}
        onChange={(e) => patch(i, { value: e.target.value })} />;
    } },
    { title: "操作", key: "ops", width: 80, render: (_: unknown, r: KeyValue) => (
      <Button size="small" danger type="text" data-testid={`${testId}-${rows.indexOf(r)}-del`}
        onClick={() => onChange(rows.filter((_, j) => j !== rows.indexOf(r)))}>移除</Button>
    ) },
  ];
  return (
    <div>
      <Button size="small" icon={<PlusOutlined />} data-testid={`${testId}-add`}
        disabled={rows.length >= 200}
        onClick={() => onChange([...rows, { name: "", value: "", enable: true }])}>添加一项</Button>
      <Table<KeyValue> rowKey={(r) => String(rows.indexOf(r))} size="small" style={{ marginTop: 8 }}
        pagination={false} columns={cols} dataSource={rows} data-testid={`${testId}-table`} />
    </div>
  );
}

export default function AdvancedConfigEditor(props: {
  value: AdvancedConfig;
  onChange: (next: AdvancedConfig) => void;
  testId?: string;
}) {
  const { value, onChange, testId = "perf-adv" } = props;
  const set = (patch: Partial<AdvancedConfig>): void => onChange({ ...value, ...patch });

  const domainCols: ColumnsType<DomainBind> = [
    { title: "域名", key: "domain", render: (_: unknown, d: DomainBind) => {
      const i = value.domain_bind.indexOf(d);
      return <Input data-testid={`${testId}-domain-domain-${i}`} value={d.domain} maxLength={255}
        placeholder="api.example.com"
        onChange={(e) => set({ domain_bind: value.domain_bind.map((x, j) => (j === i ? { ...x, domain: e.target.value } : x)) })} />;
    } },
    { title: "绑定 IP", key: "ip", render: (_: unknown, d: DomainBind) => {
      const i = value.domain_bind.indexOf(d);
      return <Input data-testid={`${testId}-domain-ip-${i}`} value={d.ip} maxLength={64}
        placeholder="10.0.0.1"
        onChange={(e) => set({ domain_bind: value.domain_bind.map((x, j) => (j === i ? { ...x, ip: e.target.value } : x)) })} />;
    } },
    { title: "启用", key: "enable", width: 70, render: (_: unknown, d: DomainBind) => {
      const i = value.domain_bind.indexOf(d);
      return <Switch data-testid={`${testId}-domain-enable-${i}`} checked={d.enable}
        onChange={(v) => set({ domain_bind: value.domain_bind.map((x, j) => (j === i ? { ...x, enable: v } : x)) })} />;
    } },
    { title: "操作", key: "ops", width: 80, render: (_: unknown, d: DomainBind) => {
      const i = value.domain_bind.indexOf(d);
      return <Button size="small" danger type="text" data-testid={`${testId}-domain-del-${i}`}
        onClick={() => set({ domain_bind: value.domain_bind.filter((_, j) => j !== i) })}>移除</Button>;
    } },
  ];

  const csvEntries = Object.entries(value.csv_configs);
  const patchCsv = (key: string, patch: Partial<CsvConfig>): void => {
    set({ csv_configs: { ...value.csv_configs, [key]: { ...value.csv_configs[key], ...patch } } });
  };
  const renameCsv = (oldKey: string, nextKey: string): void => {
    if (!nextKey || nextKey === oldKey || nextKey in value.csv_configs) return;
    const rebuilt: Record<string, CsvConfig> = {};
    for (const [k, v] of Object.entries(value.csv_configs)) rebuilt[k === oldKey ? nextKey : k] = v;
    set({ csv_configs: rebuilt });
  };

  return (
    <div data-testid={testId}>
      <Card size="small" title="超时与统计" style={{ marginBottom: 12 }}>
        <Space wrap size={16}>
          <Space size={4} direction="vertical">
            <Typography.Text type="secondary" className="tp-text-sm">连接超时（毫秒，0 = 不单独限制）</Typography.Text>
            <InputNumber data-testid={`${testId}-connect-timeout`} min={0}
              max={PERF_CONFIG_LIMITS.timeoutMsMax} style={{ width: 200 }}
              value={value.connect_timeout_ms ?? undefined} placeholder="沿用用例超时"
              onChange={(v) => set({ connect_timeout_ms: v == null ? null : Number(v) })} />
          </Space>
          <Space size={4} direction="vertical">
            <Typography.Text type="secondary" className="tp-text-sm">响应超时（毫秒，0 = 不单独限制）</Typography.Text>
            <InputNumber data-testid={`${testId}-response-timeout`} min={0}
              max={PERF_CONFIG_LIMITS.timeoutMsMax} style={{ width: 200 }}
              value={value.response_timeout_ms ?? undefined} placeholder="沿用用例超时"
              onChange={(v) => set({ response_timeout_ms: v == null ? null : Number(v) })} />
          </Space>
          <Space size={4} direction="vertical">
            <Typography.Text type="secondary" className="tp-text-sm">统计粒度</Typography.Text>
            <Select data-testid={`${testId}-granularity`} style={{ width: 140 }}
              value={value.granularity ?? 1}
              options={PERF_GRANULARITIES.map((g) => ({ value: g, label: `${g} 秒` }))}
              onChange={(g: number) => set({ granularity: g })} />
          </Space>
        </Space>
      </Card>

      <Card size="small" title="响应与脚本" style={{ marginBottom: 12 }}>
        <Space size={4} direction="vertical" style={{ display: "flex" }}>
          <Typography.Text type="secondary" className="tp-text-sm">自定义成功响应码（逗号分隔；命中的响应算成功）</Typography.Text>
          <CodesInput testId={`${testId}-codes`} codes={value.custom_http_codes}
            onChange={(codes) => set({ custom_http_codes: codes })} />
        </Space>
        <Space size={6} style={{ marginTop: 12 }}>
          <Switch data-testid={`${testId}-cache-script`} checked={value.cache_script}
            onChange={(v) => set({ cache_script: v })} />
          <Typography.Text>缓存脚本</Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm" data-testid={`${testId}-cache-note`}>
            本引擎不跑 JMeter JVM，此项只保存与导出，不缓存脚本
          </Typography.Text>
        </Space>
      </Card>

      <Card size="small" title="DNS 绑定" style={{ marginBottom: 12 }}
        extra={<Button size="small" icon={<PlusOutlined />} data-testid={`${testId}-domain-add`}
          disabled={value.domain_bind.length >= 200}
          onClick={() => set({ domain_bind: [...value.domain_bind, { domain: "", ip: "", enable: true }] })}>
          添加绑定</Button>}>
        <Table<DomainBind> rowKey={(d) => String(value.domain_bind.indexOf(d))} size="small"
          pagination={false} columns={domainCols} dataSource={value.domain_bind}
          data-testid={`${testId}-domains`} />
        <Typography.Text type="secondary" className="tp-text-sm" data-testid={`${testId}-domain-note`}
          style={{ display: "block", marginTop: 8 }}>
          执行时把命中域名的请求 URL 主机替换为绑定 IP，并保留原域名作 Host 头。
        </Typography.Text>
      </Card>

      <Card size="small" title="CSV 数据集选项" style={{ marginBottom: 12 }}
        extra={<Button size="small" icon={<PlusOutlined />} data-testid={`${testId}-csv-add`}
          onClick={() => {
            let n = csvEntries.length + 1;
            while (`dataset${n}` in value.csv_configs) n += 1;
            set({ csv_configs: { ...value.csv_configs, [`dataset${n}`]: normalizeCsv({}) } });
          }}>添加数据集</Button>}>
        {csvEntries.length === 0 ? (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid={`${testId}-csv-empty`}>
            未配置 CSV 选项：数据集沿用 JMX / 导入时的行读取口径（按行循环）
          </Typography.Text>
        ) : csvEntries.map(([key, cfg], i) => (
          <Card key={key} size="small" style={{ marginBottom: 8 }} data-testid={`${testId}-csv-${i}`}>
            <Space wrap size={12}>
              <Space size={4} direction="vertical">
                <Typography.Text type="secondary" className="tp-text-sm">数据集名（与上传文件名匹配）</Typography.Text>
                <Input data-testid={`${testId}-csv-${i}-name`} style={{ width: 200 }} value={key}
                  onChange={(e) => renameCsv(key, e.target.value.trim())}
                  onBlur={(e) => renameCsv(key, e.target.value.trim())} />
              </Space>
              <Space size={6}>
                <Switch data-testid={`${testId}-csv-${i}-split`} checked={cfg.csv_split}
                  onChange={(v) => patchCsv(key, { csv_split: v })} />
                <Typography.Text>分隔符分割</Typography.Text>
              </Space>
              <Space size={6}>
                <Switch data-testid={`${testId}-csv-${i}-header`} checked={cfg.csv_has_header}
                  onChange={(v) => patchCsv(key, { csv_has_header: v })} />
                <Typography.Text>首行表头</Typography.Text>
              </Space>
              <Space size={6}>
                <Switch data-testid={`${testId}-csv-${i}-recycle`} checked={cfg.recycle}
                  onChange={(v) => patchCsv(key, { recycle: v })} />
                <Typography.Text>循环使用</Typography.Text>
              </Space>
              <Space size={6}>
                <Switch data-testid={`${testId}-csv-${i}-stop-thread`} checked={cfg.stop_thread}
                  onChange={(v) => patchCsv(key, { stop_thread: v })} />
                <Typography.Text>数据耗尽停止线程</Typography.Text>
              </Space>
              <Space size={4} direction="vertical">
                <Typography.Text type="secondary" className="tp-text-sm">共享模式</Typography.Text>
                <Select data-testid={`${testId}-csv-${i}-share`} style={{ width: 140 }} value={cfg.share_mode}
                  options={[
                    { value: "all", label: "所有线程共享（all）" },
                    { value: "group", label: "线程组共享（group）" },
                    { value: "thread", label: "每线程独立（thread）" },
                  ]} onChange={(m: CsvShareMode) => patchCsv(key, { share_mode: m })} />
              </Space>
              <Button size="small" danger type="text" data-testid={`${testId}-csv-${i}-del`}
                onClick={() => {
                  const next = { ...value.csv_configs };
                  delete next[key];
                  set({ csv_configs: next });
                }}>移除</Button>
            </Space>
          </Card>
        ))}
      </Card>

      <Card size="small" title="参数（params，执行时作为变量注入）" style={{ marginBottom: 12 }}>
        <KvTable rows={value.params} onChange={(params) => set({ params })} testId={`${testId}-params`} />
      </Card>
      <Card size="small" title="属性（properties，仅保存与导出）" style={{ marginBottom: 12 }}>
        <KvTable rows={value.properties} onChange={(properties) => set({ properties })}
          testId={`${testId}-props`} />
      </Card>
      <Card size="small" title="系统属性（system_properties，仅保存与导出）" style={{ marginBottom: 12 }}>
        <KvTable rows={value.system_properties}
          onChange={(system_properties) => set({ system_properties })}
          testId={`${testId}-sysprops`} />
      </Card>

      <Card size="small" title="监控器"
        extra={<Button size="small" icon={<PlusOutlined />} data-testid={`${testId}-monitor-add`}
          disabled={value.monitors.length >= 100}
          onClick={() => set({
            monitors: [...value.monitors, normalizeMonitor({}, value.monitors.length)],
          })}>添加监控器</Button>}>
        <Alert type="info" showIcon style={{ marginBottom: 10 }} data-testid={`${testId}-monitor-note`}
          message="监控器只回显配置：本仓压测进程未接入 Prometheus 等监控数据源，报告里如实标注“未采集”，不画假曲线。" />
        {value.monitors.length === 0 ? (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid={`${testId}-monitor-empty`}>
            尚未配置监控器
          </Typography.Text>
        ) : value.monitors.map((m, i) => {
          const patchM = (p: Partial<Monitor>): void =>
            set({ monitors: value.monitors.map((x, j) => (j === i ? { ...x, ...p } : x)) });
          const metricCols: ColumnsType<Monitor["metrics"][number]> = [
            { title: "指标名", key: "label", render: (_: unknown, mt) => {
              const j = m.metrics.indexOf(mt);
              return <Input data-testid={`${testId}-monitor-${i}-metric-${j}-label`} value={mt.label}
                maxLength={255} placeholder="CPU 使用率"
                onChange={(e) => patchM({ metrics: m.metrics.map((x, k) => (k === j ? { ...x, label: e.target.value } : x)) })} />;
            } },
            { title: "PromQL", key: "promql", render: (_: unknown, mt) => {
              const j = m.metrics.indexOf(mt);
              return <Input data-testid={`${testId}-monitor-${i}-metric-${j}-promql`} value={mt.promql}
                maxLength={4000} placeholder='rate(node_cpu_seconds_total[1m])'
                onChange={(e) => patchM({ metrics: m.metrics.map((x, k) => (k === j ? { ...x, promql: e.target.value } : x)) })} />;
            } },
            { title: "操作", key: "ops", width: 80, render: (_: unknown, mt) => (
              <Button size="small" danger type="text"
                data-testid={`${testId}-monitor-${i}-metric-${m.metrics.indexOf(mt)}-del`}
                onClick={() => patchM({ metrics: m.metrics.filter((_, k) => k !== m.metrics.indexOf(mt)) })}>
                移除
              </Button>
            ) },
          ];
          return (
            <Card key={i} size="small" style={{ marginBottom: 8 }} data-testid={`${testId}-monitor-${i}`}
              title={`监控器 #${i + 1}`}
              extra={<Button size="small" danger type="text" data-testid={`${testId}-monitor-${i}-del`}
                onClick={() => set({ monitors: value.monitors.filter((_, j) => j !== i) })}>删除监控器</Button>}>
              <Space wrap size={12}>
                <Space size={4} direction="vertical">
                  <Typography.Text type="secondary" className="tp-text-sm">名称</Typography.Text>
                  <Input data-testid={`${testId}-monitor-${i}-name`} style={{ width: 180 }} maxLength={255}
                    value={m.name} onChange={(e) => patchM({ name: e.target.value })} />
                </Space>
                <Space size={4} direction="vertical">
                  <Typography.Text type="secondary" className="tp-text-sm">IP</Typography.Text>
                  <Input data-testid={`${testId}-monitor-${i}-ip`} style={{ width: 180 }} maxLength={255}
                    value={m.ip} onChange={(e) => patchM({ ip: e.target.value })} />
                </Space>
                <Space size={4} direction="vertical">
                  <Typography.Text type="secondary" className="tp-text-sm">端口</Typography.Text>
                  <InputNumber data-testid={`${testId}-monitor-${i}-port`} min={1} max={65535}
                    value={m.port}
                    onChange={(v) => patchM({ port: Math.max(1, Number(v ?? 1)) })} />
                </Space>
                <Space size={4} direction="vertical">
                  <Typography.Text type="secondary" className="tp-text-sm">描述</Typography.Text>
                  <Input data-testid={`${testId}-monitor-${i}-desc`} style={{ width: 240 }} maxLength={500}
                    value={m.description} onChange={(e) => patchM({ description: e.target.value })} />
                </Space>
              </Space>
              <div style={{ marginTop: 8 }}>
                <Button size="small" icon={<PlusOutlined />}
                  data-testid={`${testId}-monitor-${i}-metric-add`}
                  disabled={m.metrics.length >= 50}
                  onClick={() => patchM({ metrics: [...m.metrics, { label: "", promql: "" }] })}>
                  添加指标
                </Button>
                <Table<Monitor["metrics"][number]> rowKey={(mt) => String(m.metrics.indexOf(mt))}
                  size="small" style={{ marginTop: 6 }} pagination={false} columns={metricCols}
                  dataSource={m.metrics} data-testid={`${testId}-monitor-${i}-metrics`} />
              </div>
            </Card>
          );
        })}
      </Card>
    </div>
  );
}
