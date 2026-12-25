// 负载配置编辑器（P0-1）：对标 MS PerformancePressureConfig.vue 的字段口径——
// 多线程组（DURATION / ITERATION、步进爬坡、迭代次数、RPS 限额、组级失败策略）、
// 线程组顺序执行 / 自动停止、资源池与节点策略。
//
// 边界诚实：本仓压测在后端进程内以 asyncio 协程执行，没有资源池/执行器数据源，
// 所以 resource_pool_id / resource_strategy / nodes 只保存并进报告快照，
// 页面用一句说明点出来（不画「池里有 3 台机器」这种假状态）。
//
// 受控组件：父级（编辑弹窗 / 新建手动页签）持值，本文件只负责渲染与不可变更新；
// 存量用例（load_config === null）由 loadConfigFromCase 按旧单线程组字段推导回填。
import { Button, Card, Input, InputNumber, Select, Space, Switch, Table, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { PlusOutlined } from "../../ui/icons";
import type {
  LoadConfig, LoadGroup, LoadMode, LoadNode, OnSampleError, PerfCase,
} from "../../api/performance";
import { PERF_CONFIG_LIMITS } from "../../api/performance";
import { ON_SAMPLE_ERROR_DEFAULT, ON_SAMPLE_ERROR_OPTIONS } from "./onSampleError";

const MODE_OPTIONS: Array<{ value: LoadMode; label: string }> = [
  { value: "DURATION", label: "按持续时间（DURATION）" },
  { value: "ITERATION", label: "按迭代次数（ITERATION）" },
];

const STRATEGY_OPTIONS = [
  { value: "auto", label: "自动分配（auto）" },
  { value: "specify", label: "指定资源池（specify）" },
  { value: "custom", label: "自定义节点（custom）" },
] as const;

/** 新建一个线程组的默认形状（线程/时长沿用 perf_case 既有缺省 10 / 5；步进/迭代/RPS 关闭）。 */
export function newLoadGroup(name: string): LoadGroup {
  return {
    name,
    threads: 10,
    mode: "DURATION",
    duration_seconds: 5,
    ramp_seconds: 0,
    step_seconds: 0,
    iterations: null,
    iterate_ramp_up_seconds: 0,
    rps_limit_enable: false,
    rps_limit: null,
    on_sample_error: ON_SAMPLE_ERROR_DEFAULT,
  };
}

/** 空负载配置（没有任何线程组输入时；执行侧见 groups 为空则回落旧单请求路径）。 */
export function defaultLoadConfig(groups: LoadGroup[]): LoadConfig {
  return {
    serialize_threadgroups: false,
    autostop_threadgroups: false,
    reaches_duration: 1,
    resource_pool_id: null,
    resource_strategy: "auto",
    nodes: [],
    groups,
  };
}

function validOse(v: unknown): OnSampleError {
  const hit = ON_SAMPLE_ERROR_OPTIONS.find((o) => o.value === v);
  return (hit?.value ?? ON_SAMPLE_ERROR_DEFAULT) as OnSampleError;
}

function numberOr<T>(v: unknown, fallback: T): number | T {
  return typeof v === "number" && Number.isFinite(v) ? v : fallback;
}

function normalizeGroup(raw: Record<string, unknown>, fallbackName: string): LoadGroup {
  const base = newLoadGroup(typeof raw.name === "string" && raw.name ? raw.name : fallbackName);
  const mode: LoadMode = raw.mode === "ITERATION" ? "ITERATION" : "DURATION";
  return {
    name: base.name,
    threads: numberOr(raw.threads, base.threads),
    mode,
    duration_seconds: numberOr(raw.duration_seconds, base.duration_seconds),
    ramp_seconds: numberOr(raw.ramp_seconds, base.ramp_seconds),
    step_seconds: numberOr(raw.step_seconds, base.step_seconds),
    iterations: raw.iterations == null ? null : numberOr(raw.iterations, 1),
    iterate_ramp_up_seconds: numberOr(raw.iterate_ramp_up_seconds, 0),
    rps_limit_enable: raw.rps_limit_enable === true,
    rps_limit: raw.rps_limit == null ? null : numberOr(raw.rps_limit, 1),
    on_sample_error: validOse(raw.on_sample_error),
  };
}

function normalizeNode(raw: Record<string, unknown>): LoadNode {
  return {
    ip: typeof raw.ip === "string" ? raw.ip : "",
    max_concurrency: raw.max_concurrency == null ? null : numberOr(raw.max_concurrency, 1),
    ratio: raw.ratio == null ? null : numberOr(raw.ratio, 0),
  };
}

/** 存量 / 新用例 → 编辑器值。
 *
 * - `load_config` 已存在：按字段兜底合并（后端新增缺省字段时不丢）。
 * - `load_config` 为 null（存量用例）：从旧单组字段（并发/时长/爬坡/失败策略）或
 *   `thread_groups` 快照推导出线程组候选，保证打开编辑器看到的是"执行时真会跑的"
 *   那一份，不是凭空的默认值。 */
export function loadConfigFromCase(c: PerfCase | null): LoadConfig {
  if (!c) return defaultLoadConfig([newLoadGroup("线程组1")]);
  const raw = c.load_config;
  if (raw && typeof raw === "object") {
    const groups = Array.isArray(raw.groups) && raw.groups.length > 0
      ? raw.groups.map((g, i) => normalizeGroup(g as Record<string, unknown>, `线程组${i + 1}`))
      : [newLoadGroup("线程组1")];
    return {
      serialize_threadgroups: raw.serialize_threadgroups === true,
      autostop_threadgroups: raw.autostop_threadgroups === true,
      reaches_duration: numberOr(raw.reaches_duration, 1),
      resource_pool_id: typeof raw.resource_pool_id === "string" ? raw.resource_pool_id : null,
      resource_strategy: raw.resource_strategy === "specify" || raw.resource_strategy === "custom"
        ? raw.resource_strategy : "auto",
      nodes: Array.isArray(raw.nodes) ? raw.nodes.map((n) => normalizeNode(n as Record<string, unknown>)) : [],
      groups,
    };
  }
  const snapshot = Array.isArray(c.thread_groups) ? c.thread_groups : [];
  if ((c.source || "request") !== "request" && snapshot.length > 0) {
    const groups = snapshot.map((g, i) => {
      const rec = g as Record<string, unknown>;
      return normalizeGroup({
        ...rec,
        mode: "DURATION",
        // 快照里的 loops/-1 是无限循环，不是迭代次数——按持续时间形态回填，不伪造迭代数。
        iterations: null,
        ramp_seconds: rec.ramp_seconds,
        duration_seconds: rec.duration_seconds ?? c.duration_seconds,
        on_sample_error: rec.on_sample_error,
      }, `线程组${i + 1}`);
    });
    return defaultLoadConfig(groups);
  }
  const g = newLoadGroup("线程组1");
  g.threads = numberOr(c.concurrency, g.threads);
  g.duration_seconds = numberOr(c.duration_seconds, g.duration_seconds);
  g.ramp_seconds = numberOr(c.ramp_up_seconds, 0);
  g.on_sample_error = validOse(c.on_sample_error);
  return defaultLoadConfig([g]);
}

/** 渲染 + 不可变更新。`testId` 前缀便于弹窗测试与新建表单区分。 */
export default function PressureConfigEditor(props: {
  value: LoadConfig;
  onChange: (next: LoadConfig) => void;
  testId?: string;
}) {
  const { value, onChange, testId = "perf-load" } = props;
  const set = (patch: Partial<LoadConfig>): void => onChange({ ...value, ...patch });
  const patchGroup = (idx: number, patch: Partial<LoadGroup>): void => {
    set({ groups: value.groups.map((g, i) => (i === idx ? { ...g, ...patch } : g)) });
  };
  const patchNode = (idx: number, patch: Partial<LoadNode>): void => {
    set({ nodes: value.nodes.map((n, i) => (i === idx ? { ...n, ...patch } : n)) });
  };
  const groupIndex = (g: LoadGroup): number => value.groups.indexOf(g);

  const nodeCols: ColumnsType<LoadNode> = [
    { title: "节点 IP", key: "ip", render: (_: unknown, n: LoadNode) => {
      const i = value.nodes.indexOf(n);
      return (
        <Input data-testid={`${testId}-node-ip-${i}`} value={n.ip} placeholder="10.0.0.1"
          onChange={(e) => patchNode(i, { ip: e.target.value })} />
      );
    } },
    { title: "最大并发", key: "max", width: 140, render: (_: unknown, n: LoadNode) => {
      const i = value.nodes.indexOf(n);
      return (
        <InputNumber data-testid={`${testId}-node-max-${i}`} min={1} max={200}
          value={n.max_concurrency ?? undefined}
          onChange={(v) => patchNode(i, { max_concurrency: v == null ? null : Number(v) })} />
      );
    } },
    { title: "比例（0-1）", key: "ratio", width: 140, render: (_: unknown, n: LoadNode) => {
      const i = value.nodes.indexOf(n);
      return (
        <InputNumber data-testid={`${testId}-node-ratio-${i}`} min={0} max={1} step={0.1}
          value={n.ratio ?? undefined}
          onChange={(v) => patchNode(i, { ratio: v == null ? null : Number(v) })} />
      );
    } },
    { title: "操作", key: "ops", width: 80, render: (_: unknown, n: LoadNode) => {
      const i = value.nodes.indexOf(n);
      return (
        <Button size="small" danger type="text" data-testid={`${testId}-node-del-${i}`}
          onClick={() => set({ nodes: value.nodes.filter((_, j) => j !== i) })}>移除</Button>
      );
    } },
  ];

  return (
    <div data-testid={testId}>
      <Space wrap size={16} style={{ marginBottom: 12 }}>
        <Space size={6}>
          <Switch data-testid={`${testId}-serialize`} checked={value.serialize_threadgroups}
            onChange={(v) => set({ serialize_threadgroups: v })} />
          <Typography.Text>顺序执行场景</Typography.Text>
        </Space>
        <Space size={6}>
          <Switch data-testid={`${testId}-autostop`} checked={value.autostop_threadgroups}
            onChange={(v) => set({ autostop_threadgroups: v })} />
          <Typography.Text>自动停止</Typography.Text>
          <Typography.Text type="secondary">延迟时间</Typography.Text>
          <InputNumber data-testid={`${testId}-autostop-delay`} min={1}
            max={PERF_CONFIG_LIMITS.autostopDelayMax} style={{ width: 100 }}
            disabled={!value.autostop_threadgroups}
            value={value.reaches_duration}
            onChange={(v) => set({ reaches_duration: Math.max(1, Number(v ?? 1)) })} />
          <Typography.Text type="secondary">秒</Typography.Text>
        </Space>
      </Space>
      <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block", marginBottom: 12 }}>
        自动停止：线程组请求耗时超过上面的秒数即停止后续请求（0 请求时不会触发，避免空场误停）。
      </Typography.Text>

      <Card size="small" title="资源池与节点策略" data-testid={`${testId}-pool`} style={{ marginBottom: 12 }}>
        <Space wrap size={12}>
          <Space size={6}>
            <Typography.Text>策略</Typography.Text>
            <Select data-testid={`${testId}-strategy`} style={{ width: 190 }}
              value={value.resource_strategy}
              options={STRATEGY_OPTIONS.map((o) => ({ value: o.value, label: o.label }))}
              onChange={(v) => set({ resource_strategy: v })} />
          </Space>
          <Space size={6}>
            <Typography.Text>资源池 ID</Typography.Text>
            <Input data-testid={`${testId}-pool-id`} style={{ width: 220 }} maxLength={36}
              placeholder="保存进快照（本仓无资源池数据源）"
              value={value.resource_pool_id ?? ""}
              onChange={(e) => set({ resource_pool_id: e.target.value || null })} />
          </Space>
        </Space>
        {value.resource_strategy === "custom" && (
          <div style={{ marginTop: 10 }}>
            <Button size="small" icon={<PlusOutlined />} data-testid={`${testId}-node-add`}
              disabled={value.nodes.length >= 200}
              onClick={() => set({ nodes: [...value.nodes, { ip: "", max_concurrency: null, ratio: 0 }] })}>
              添加节点
            </Button>
            <Table<LoadNode> rowKey={(n) => String(value.nodes.indexOf(n))} size="small"
              style={{ marginTop: 8 }} pagination={false} columns={nodeCols} dataSource={value.nodes}
              data-testid={`${testId}-nodes`} />
          </div>
        )}
        <Typography.Text type="secondary" className="tp-text-sm" data-testid={`${testId}-pool-note`}
          style={{ display: "block", marginTop: 8 }}>
          本仓压测在后端进程内以协程执行，资源池与节点表只保存进配置与报告快照，不改变实际执行节点。
        </Typography.Text>
      </Card>

      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: 8 }}>
        <Typography.Text strong>线程组（{value.groups.length}）</Typography.Text>
        <Button size="small" icon={<PlusOutlined />} data-testid={`${testId}-group-add`}
          disabled={value.groups.length >= PERF_CONFIG_LIMITS.groupsMax}
          onClick={() => set({
            groups: [...value.groups, newLoadGroup(`线程组${value.groups.length + 1}`)],
          })}>添加线程组</Button>
      </div>
      {value.groups.length === 0 && (
        <Typography.Text type="secondary" data-testid={`${testId}-groups-empty`}>
          尚未配置线程组：保存后执行仍按旧单线程组字段（并发/持续时间）运行。
        </Typography.Text>
      )}
      {value.groups.map((g, i) => (
        <Card key={i} size="small" style={{ marginBottom: 10 }}
          data-testid={`${testId}-group-${i}`}
          title={<Space><Tag color="blue">#{i + 1}</Tag><Typography.Text>{g.name || "未命名组"}</Typography.Text></Space>}
          extra={value.groups.length > 1 && (
            <Button size="small" danger type="text" data-testid={`${testId}-group-del-${i}`}
              onClick={() => set({ groups: value.groups.filter((_, j) => j !== i) })}>删除</Button>
          )}>
          <Space wrap size={12}>
            <Space size={4} direction="vertical">
              <Typography.Text type="secondary" className="tp-text-sm">组名</Typography.Text>
              <Input data-testid={`${testId}-group-name-${i}`} style={{ width: 160 }} maxLength={255}
                value={g.name} onChange={(e) => patchGroup(groupIndex(g), { name: e.target.value })} />
            </Space>
            <Space size={4} direction="vertical">
              <Typography.Text type="secondary" className="tp-text-sm">线程数（1-200）</Typography.Text>
              <InputNumber data-testid={`${testId}-group-threads-${i}`} min={1} max={200}
                value={g.threads}
                onChange={(v) => patchGroup(groupIndex(g), { threads: Math.max(1, Number(v ?? 1)) })} />
            </Space>
            <Space size={4} direction="vertical">
              <Typography.Text type="secondary" className="tp-text-sm">执行模式</Typography.Text>
              <Select data-testid={`${testId}-group-mode-${i}`} style={{ width: 210 }}
                value={g.mode} options={MODE_OPTIONS}
                onChange={(m: LoadMode) => patchGroup(groupIndex(g), { mode: m })} />
            </Space>
            <Space size={4} direction="vertical">
              <Typography.Text type="secondary" className="tp-text-sm">持续时间秒（1-60）</Typography.Text>
              <InputNumber data-testid={`${testId}-group-duration-${i}`} min={1} max={60}
                value={g.duration_seconds}
                onChange={(v) => patchGroup(groupIndex(g), { duration_seconds: Math.max(1, Number(v ?? 1)) })} />
            </Space>
            {g.mode === "DURATION" ? (
              <>
                <Space size={4} direction="vertical">
                  <Typography.Text type="secondary" className="tp-text-sm">爬坡秒数</Typography.Text>
                  <InputNumber data-testid={`${testId}-group-ramp-${i}`} min={0} max={60}
                    value={g.ramp_seconds}
                    onChange={(v) => patchGroup(groupIndex(g), { ramp_seconds: Math.max(0, Number(v ?? 0)) })} />
                </Space>
                <Space size={4} direction="vertical">
                  <Typography.Text type="secondary" className="tp-text-sm">步进爬坡秒</Typography.Text>
                  <InputNumber data-testid={`${testId}-group-step-${i}`} min={0} max={60}
                    value={g.step_seconds}
                    onChange={(v) => patchGroup(groupIndex(g), { step_seconds: Math.max(0, Number(v ?? 0)) })} />
                </Space>
              </>
            ) : (
              <>
                <Space size={4} direction="vertical">
                  <Typography.Text type="secondary" className="tp-text-sm">迭代次数</Typography.Text>
                  <InputNumber data-testid={`${testId}-group-iterations-${i}`} min={1}
                    max={PERF_CONFIG_LIMITS.iterationsMax} style={{ width: 140 }}
                    value={g.iterations ?? undefined}
                    onChange={(v) => patchGroup(groupIndex(g), { iterations: v == null ? null : Number(v) })} />
                </Space>
                <Space size={4} direction="vertical">
                  <Typography.Text type="secondary" className="tp-text-sm">迭代爬坡秒</Typography.Text>
                  <InputNumber data-testid={`${testId}-group-iterate-ramp-${i}`} min={0} max={60}
                    value={g.iterate_ramp_up_seconds}
                    onChange={(v) => patchGroup(groupIndex(g), {
                      iterate_ramp_up_seconds: Math.max(0, Number(v ?? 0)),
                    })} />
                </Space>
              </>
            )}
            <Space size={4} direction="vertical">
              <Typography.Text type="secondary" className="tp-text-sm">RPS 限额</Typography.Text>
              <Space size={4}>
                <Switch data-testid={`${testId}-group-rps-on-${i}`} checked={g.rps_limit_enable}
                  onChange={(v) => patchGroup(groupIndex(g), {
                    rps_limit_enable: v, rps_limit: v ? (g.rps_limit ?? 100) : g.rps_limit,
                  })} />
                <InputNumber data-testid={`${testId}-group-rps-${i}`} min={1}
                  max={PERF_CONFIG_LIMITS.rpsLimitMax} disabled={!g.rps_limit_enable}
                  value={g.rps_limit ?? undefined}
                  onChange={(v) => patchGroup(groupIndex(g), { rps_limit: v == null ? null : Number(v) })} />
              </Space>
            </Space>
            <Space size={4} direction="vertical">
              <Typography.Text type="secondary" className="tp-text-sm">失败样本策略</Typography.Text>
              <Select data-testid={`${testId}-group-ose-${i}`} showSearch optionFilterProp="searchText"
                style={{ width: 240 }} value={g.on_sample_error} options={ON_SAMPLE_ERROR_OPTIONS}
                onChange={(v) => patchGroup(groupIndex(g), { on_sample_error: v as OnSampleError })} />
            </Space>
          </Space>
        </Card>
      ))}
    </div>
  );
}
