// 属性面板（§11.4.9 右栏 360）：Tabs 配置/断言/高级（label 上置）。
// 一切编辑经 store（graphOps 不可变更新）；本文件只做表单转换。
// 没选中步骤时显示**场景级面板**（T20，§11.5.6）：基本信息 | 场景变量 | 失败策略 |
// 执行超时 | 定时绑定（1E 开放，诚实 disabled）。变量/策略/超时都是草稿态——
// 改了置 dirty、保存才落库，与画布编辑同一口径。
import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import {
  Alert, Button, Empty, Input, InputNumber, Segmented, Select, Space, Spin, Switch, Tabs,
  Typography,
} from "antd";
import { DeleteOutlined, PlusOutlined } from "@ant-design/icons";
import { findByKey, walk } from "./graphOps";
import { ELSE_COND, kindMeta, labelOf, LOOP_MODES, type StepNode } from "./stepTypes";
import { useSceneStore } from "./store";

// CodeEditor 静态引着 monaco（4.5MB chunk）：懒加载，选到脚本/JSON 字段才拉。
const CodeEditor = lazy(() => import("../components/CodeEditor"));
const editorFallback = <Spin style={{ display: "block", padding: 24 }} />;

interface Branch { cond?: string; children?: StepNode[] }

function branchesOf(n: StepNode): Branch[] {
  const b = n.config?.branches;
  return Array.isArray(b) ? (b as Branch[]) : [];
}

/** 执行超时默认口径 30min（计划 T20；后端 max_runtime_default_ms 同量级）。 */
const DEFAULT_MAX_RUNTIME_MS = 1_800_000;

/** 场景级面板（未选中步骤时的右栏）。 */
function ScenarioPanel() {
  const scenario = useSceneStore((s) => s.scenario);
  const nodes = useSceneStore((s) => s.nodes);
  const variables = useSceneStore((s) => s.variables);
  const setVariables = useSceneStore((s) => s.setVariables);
  const failFast = useSceneStore((s) => s.failFast);
  const setFailFast = useSceneStore((s) => s.setFailFast);
  const maxRuntimeMs = useSceneStore((s) => s.maxRuntimeMs);
  const setMaxRuntimeMs = useSceneStore((s) => s.setMaxRuntimeMs);
  const commonAssertions = useSceneStore((s) => s.commonAssertions);
  const setCommonAssertions = useSceneStore((s) => s.setCommonAssertions);
  const cases = useSceneStore((s) => s.cases);

  const varRows = Object.entries(variables);
  const writeVar = (i: number, nextKey: string, nextVal: string) => {
    const entries = Object.entries(useSceneStore.getState().variables);
    entries[i] = [nextKey, nextVal];
    // 编辑途中的空 key 保留在草稿里（清掉会让正在敲的那一行原地消失、焦点丢失）；
    // 保存时 saveBody 把空 key 行滤掉，空名变量不进库。同名 key 由 fromEntries 后者覆盖。
    setVariables(Object.fromEntries(entries));
  };
  const removeVar = (i: number) => {
    const entries = Object.entries(useSceneStore.getState().variables);
    entries.splice(i, 1);
    setVariables(Object.fromEntries(entries));
  };

  // 引用提示：场景引用了哪些接口用例（api_case 步骤的 ref；场景间无引用是 R52 的 1B 事实）
  const refCaseIds = useMemo(() => {
    const ids = new Set<string>();
    for (const [n] of walk(nodes)) if (n.kind === "api_case" && n.ref) ids.add(n.ref);
    return ids;
  }, [nodes]);

  return (
    <div data-testid="scene-props-scenario" style={{ height: "100%", overflow: "auto", padding: 12 }}>
      <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没选中步骤：这里是场景级设置"
        style={{ margin: "0 0 8px" }} />
      <Typography.Text strong style={{ fontSize: 13 }}>基本信息</Typography.Text>
      <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: "4px 0 12px" }}>
        {scenario?.name}（v{scenario?.version}，{scenario?.priority}）
      </Typography.Paragraph>

      <Typography.Text strong style={{ fontSize: 13 }}>场景变量</Typography.Text>
      <div data-testid="scene-var-table" style={{ margin: "6px 0 12px", display: "flex", flexDirection: "column", gap: 6 }}>
        {varRows.map(([k, v], i) => (
          <Space key={i} data-testid={"var-row-" + i} style={{ display: "flex" }}>
            <Input data-testid={"var-key-" + i} size="small" style={{ width: 120 }} placeholder="变量名"
              value={k} onChange={(e) => writeVar(i, e.target.value, v)} />
            <Input data-testid={"var-val-" + i} size="small" style={{ width: 150 }} placeholder="值"
              value={v} onChange={(e) => writeVar(i, k, e.target.value)} />
            <Button size="small" type="text" danger icon={<DeleteOutlined />}
              data-testid={"var-del-" + i} onClick={() => removeVar(i)} />
          </Space>
        ))}
        <Button size="small" icon={<PlusOutlined />} data-testid="var-add"
          onClick={() => setVariables({ ...useSceneStore.getState().variables, ["var" + (varRows.length + 1)]: "" })}>
          加变量
        </Button>
      </div>

      <Typography.Text strong style={{ fontSize: 13 }}>失败策略</Typography.Text>
      <div style={{ margin: "6px 0 12px", display: "flex", alignItems: "center", gap: 8 }}>
        <Switch data-testid="scene-fail-continue" checked={!failFast}
          onChange={(v) => setFailFast(!v)} />
        <Typography.Text style={{ fontSize: 12 }}>
          {failFast ? "遇错停止（后续步骤 skip）" : "忽略继续（失败行不阻断后续）"}
        </Typography.Text>
      </div>

      <Typography.Text strong style={{ fontSize: 13 }}>执行超时（ms）</Typography.Text>
      <div style={{ margin: "6px 0 12px" }}>
        <Input data-testid="scene-max-runtime" size="small" style={{ width: 160 }}
          placeholder={String(DEFAULT_MAX_RUNTIME_MS)}
          value={maxRuntimeMs === null ? "" : String(maxRuntimeMs)}
          onChange={(e) => {
            const t = e.target.value.trim();
            setMaxRuntimeMs(t === "" ? null : Math.max(1000, Number(t) || 0));
          }} />
        <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>
          默认 {DEFAULT_MAX_RUNTIME_MS / 60000} 分钟
        </Typography.Text>
      </div>

      <Typography.Text strong style={{ fontSize: 13 }}>公共断言</Typography.Text>
      <Typography.Paragraph type="secondary" style={{ fontSize: 12, margin: "4px 0 6px" }}>
        对每一个发出请求的步骤逐条求值；任一步不过，整次运行判「断言失败」。
      </Typography.Paragraph>
      <div data-testid="scene-common-assertions" style={{ margin: "0 0 12px" }}>
        <AssertionListEditor
          items={commonAssertions}
          prefix="scene-cassert"
          addLabel="加公共断言"
          emptyHint="未启用公共断言——各步骤只按自己的断言判定。"
          onChange={(xs) => setCommonAssertions(xs)}
        />
      </div>

      <Typography.Text strong style={{ fontSize: 13 }}>定时绑定</Typography.Text>
      <div data-testid="scene-cron-bind" style={{ margin: "6px 0 12px" }}>
        {/* 诚实原则（蓝图 §14 批次表 + ledger R69）：定时任务是 1E，不给假入口、不标错批次 */}
        <Button size="small" disabled title="定时任务随 1E 交付">定时绑定</Button>
        <Typography.Text type="secondary" style={{ fontSize: 12, marginLeft: 8 }}>1E 开放</Typography.Text>
      </div>

      <Typography.Text strong style={{ fontSize: 13 }}>引用提示</Typography.Text>
      <div data-testid="scene-refs-hint" style={{ margin: "6px 0 12px" }}>
        {refCaseIds.size === 0 ? (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            这个场景没有引用任何接口用例。
          </Typography.Text>
        ) : (
          <Typography.Text style={{ fontSize: 12 }}>
            引用 {refCaseIds.size} 个接口用例：
            {[...refCaseIds].map((id) => cases.find((c) => c.id === id)?.name ?? id.slice(0, 8)).join("、")}
          </Typography.Text>
        )}
      </div>
    </div>
  );
}

export default function PropsPanel() {
  const nodes = useSceneStore((s) => s.nodes);
  const selectedKey = useSceneStore((s) => s.selectedKey);
  const renameKey = useSceneStore((s) => s.renameKey);
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const removeKey = useSceneStore((s) => s.removeKey);
  const toggleDisableKey = useSceneStore((s) => s.toggleDisableKey);
  const cases = useSceneStore((s) => s.cases);
  const uiCases = useSceneStore((s) => s.uiCases);

  const found = selectedKey ? findByKey(nodes, selectedKey) : null;
  const node = found ? found[0] : null;

  // 名称受控但要「提交式」写 undo：本地草稿 + Enter/blur 落库，逐键不进 undo 栈。
  const [nameDraft, setNameDraft] = useState("");
  useEffect(() => { setNameDraft(node?.name ?? ""); }, [selectedKey, node?.name]);

  if (!node) {
    return <ScenarioPanel />;
  }

  const meta = kindMeta(node.kind);
  const commitName = () => {
    if (nameDraft.trim() && nameDraft.trim() !== (node.name ?? "")) renameKey(node.key, nameDraft);
  };

  const configTab = (() => {
    switch (node.kind) {
      case "api_case":
      case "adb_case":
        return (
          <Labeled label="引用用例">
            <Select data-testid="prop-ref" style={{ width: "100%" }} showSearch optionFilterProp="label"
              value={node.ref || undefined} placeholder={cases.length ? "选择 API 用例" : "还没有用例"}
              options={cases.map((c) => ({ value: c.id, label: c.name }))}
              onChange={(v) => useSceneStore.getState().patchNode(node.key, (n) => ({ ...n, ref: v }))}
            />
          </Labeled>
        );
      case "ui_case":
        // R111：UI 步骤的 config 口径 = 只要 ref（后端 graph.py _required_config 无
        // ui_case 分支）；面板复用 api_case 的「用例下拉」形态，候选来自 /ui-cases。
        return (
          <Labeled label="引用用例">
            <Select data-testid="prop-ref" style={{ width: "100%" }} showSearch optionFilterProp="label"
              value={node.ref || undefined} placeholder={uiCases.length ? "选择 UI 用例" : "还没有用例"}
              options={uiCases.map((c) => ({ value: c.id, label: c.name }))}
              onChange={(v) => useSceneStore.getState().patchNode(node.key, (n) => ({ ...n, ref: v }))}
            />
          </Labeled>
        );
      case "sleep":
        return (
          <Labeled label="等待毫秒（ms）">
            <InputNumber data-testid="prop-ms" min={1} style={{ width: "100%" }}
              value={typeof node.config?.ms === "number" ? (node.config.ms as number) : null}
              onChange={(v) => typeof v === "number" && updateConfig(node.key, { ms: v })} />
          </Labeled>
        );
      case "loop":
        return (
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Labeled label="循环模式">
              <Segmented data-testid="prop-loop-mode" options={LOOP_MODES.map((m) => ({
                value: m, label: m === "count" ? "固定次数" : "while 条件",
              }))}
                value={String(node.config?.mode ?? "count") === "while" ? "while" : "count"}
                onChange={(v) => updateConfig(node.key, { mode: String(v) })} />
            </Labeled>
            <Labeled label="最大轮数 max_iter（硬上限，防死循环）">
              <InputNumber data-testid="prop-max-iter" min={1} style={{ width: "100%" }}
                value={typeof node.config?.max_iter === "number" ? (node.config.max_iter as number) : null}
                onChange={(v) => typeof v === "number" && updateConfig(node.key, { max_iter: v })} />
            </Labeled>
            {(String(node.config?.mode ?? "count") === "while") && (
              <Labeled label="条件表达式（沙箱求值，真值继续循环）">
                <Input data-testid="prop-cond" value={String(node.config?.cond ?? "")}
                  placeholder="ctx.vars.get('state') == 'Pending'"
                  onChange={(e) => updateConfig(node.key, { cond: e.target.value })} />
              </Labeled>
            )}
          </Space>
        );
      case "foreach":
        return (
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <Labeled label="列表变量 list_var">
              <Input data-testid="prop-list-var" value={String(node.config?.list_var ?? "")}
                onChange={(e) => updateConfig(node.key, { list_var: e.target.value })} />
            </Labeled>
            <Labeled label="行变量 item_var">
              <Input data-testid="prop-item-var" value={String(node.config?.item_var ?? "")}
                onChange={(e) => updateConfig(node.key, { item_var: e.target.value })} />
            </Labeled>
          </Space>
        );
      case "if":
        return <BranchEditor node={node} />;
      case "script":
        return (
          <Labeled label="脚本（受限沙箱，§8.5）">
            <Suspense fallback={editorFallback}>
              <CodeEditor language="javascript" height={220}
                value={String(node.config?.code ?? "")}
                onChange={(v) => updateConfig(node.key, { code: v })} />
            </Suspense>
          </Labeled>
        );
      case "http_direct":
        return (
          <Labeled label="URL">
            <Input data-testid="prop-url" value={String(node.config?.url ?? "")}
              placeholder="https://…"
              onChange={(e) => updateConfig(node.key, { url: e.target.value })} />
          </Labeled>
        );
      case "break":
      case "continue":
        return (
          <Alert type="info" showIcon
            message={labelOf(node.kind) + " 只能待在 loop / foreach 内部"}
            description="拖到循环外会立刻出红角标，保存会被拒绝——这是执行语义，不是渲染问题。" />
        );
      case "extract":
        return <ExtractEditor node={node} />;
      case "assert":
        return <AssertEditor node={node} />;
      case "set_var":
        return (
          <Labeled label="变量（JSON 对象）">
            <JsonBox text={JSON.stringify(node.config?.vars ?? {}, null, 2)}
              onCommit={(obj) => updateConfig(node.key, { vars: obj })} />
          </Labeled>
        );
      case "group":
        return (
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            分组是串行容器：子节点按顺序执行。并发分组（parallel）是二期。
          </Typography.Text>
        );
      default:
        return null;
    }
  })();

  const tabs = [
    { key: "config", label: "配置", children: (
      <Space direction="vertical" style={{ width: "100%" }} size={10}>
        <Labeled label="名称">
          <Input data-testid="prop-name" value={nameDraft} maxLength={200}
            onChange={(e) => setNameDraft(e.target.value)}
            onPressEnter={commitName} onBlur={commitName} />
        </Labeled>
        {configTab}
      </Space>
    ) },
  ];
  if (node.kind === "api_case") {
    tabs.push({ key: "assert", label: "断言", children: (
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        API 用例步骤的断言跟着用例走（接口管理里编辑）；要对整条场景收尾断言，
        加一个独立的「断言」步骤。
      </Typography.Text>
    ) });
  }
  if (node.kind === "ui_case") {
    // 诚实说明（计划 T18）：UI 用例的断言长在用例自己的命令里（assert_text 等，
    // 在 UI 用例详情页编辑），不在场景这一步上——所以这里不放假断言编辑器。
    tabs.push({ key: "assert", label: "断言", children: (
      <Typography.Text type="secondary" style={{ fontSize: 12 }} data-testid="prop-ui-assert-note">
        UI 用例步骤的断言跟着用例走（在 UI 用例的命令里编辑，如「断言文本」）；
        要对整条场景收尾断言，加一个独立的「断言」步骤。
      </Typography.Text>
    ) });
  }
  // http_direct 的断言引擎侧一直都判（handlers._build_request 把 config.assertions
  // 原样交给 run_api，test_engine_handlers 两条专测钉着），缺的只是这个页签——
  // 没页签就等于「这一步永远不许有断言」，而 500 也算通过，那是假绿（1A §5.3 同源口径）。
  if (node.kind === "http_direct") {
    tabs.push({ key: "assert", label: "断言", children: (
      <Space direction="vertical" style={{ width: "100%" }} size={6}>
        <AssertionListEditor
          items={(Array.isArray(node.config?.assertions) ? node.config.assertions : []) as Asrt[]}
          prefix="prop-direct-assert" addLabel="加断言"
          emptyHint="无断言：这一步只要请求发得出去就算通过——目标系统回 500 也是绿的。至少加一条状态码断言。"
          onChange={(xs) => updateConfig(node.key, { assertions: xs })} />
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>
          与场景公共断言同一套控件、同一份求值（shared/assertions.py）；报告里这一步的
          断言行会同时含「自己的」与带「场景级」标的。
        </Typography.Text>
      </Space>
    ) });
  }
  tabs.push({ key: "adv", label: "高级", children: (
    <Space direction="vertical" style={{ width: "100%" }} size={10}>
      <Labeled label="步骤 key（报告的步骤主键，改名会影响历史对照）">
        <KeyEditor node={node} />
      </Labeled>
      <Labeled label="禁用（跳过执行，不删除）">
        <Switch data-testid="prop-disable" checked={!!node.disable}
          onChange={() => toggleDisableKey(node.key)} />
      </Labeled>
      <Button danger icon={<DeleteOutlined />} onClick={() => removeKey(node.key)}>
        删除这个步骤
      </Button>
    </Space>
  ) });

  return (
    <div data-testid="scene-props" style={{ height: "100%", overflow: "auto" }}>
      <div style={{ padding: "10px 12px 0", display: "flex", alignItems: "center", gap: 8 }}>
        <span data-testid="prop-kind" style={{
          background: meta.color, color: "#fff", borderRadius: 4, padding: "1px 8px", fontSize: 12,
        }}>{meta.label}</span>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>{node.key}</Typography.Text>
      </div>
      <Tabs items={tabs} size="small" tabBarStyle={{ paddingLeft: 12, marginBottom: 0 }} />
    </div>
  );
}

function Labeled(props: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div style={{ fontSize: 12, color: "#5F6B76", marginBottom: 4 }}>{props.label}</div>
      {props.children}
    </div>
  );
}

function KeyEditor({ node }: { node: StepNode }) {
  const [draft, setDraft] = useState(node.key);
  useEffect(() => { setDraft(node.key); }, [node.key]);
  return (
    <Input data-testid="prop-key" value={draft} onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        const v = draft.trim();
        if (v && v !== node.key) {
          // key 改动牵动 layout/issue 索引；重复 key 交给预检报 dup_key（红角标即时可见）
          useSceneStore.getState().patchNode(node.key, (n) => ({ ...n, key: v }));
        }
      }} />
  );
}

function BranchEditor({ node }: { node: StepNode }) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const branches = branchesOf(node);
  const write = (nb: Branch[]) => updateConfig(node.key, { branches: nb });
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      {branches.map((b, i) => (
        <div key={i} data-testid={"prop-branch-" + i} style={{
          border: "1px solid #E2E6E9", borderRadius: 6, padding: 8, display: "flex", gap: 6, alignItems: "center",
        }}>
          <Segmented data-testid={"prop-branch-type-" + i}
            options={[{ value: "cond", label: "条件" }, { value: "else", label: "否则" }]}
            value={b.cond === ELSE_COND ? "else" : "cond"}
            onChange={(v) => {
              const nb = branches.slice();
              nb[i] = { ...nb[i], cond: v === "else" ? ELSE_COND : (nb[i].cond === ELSE_COND ? "" : nb[i].cond) };
              write(nb);
            }} />
          {b.cond !== ELSE_COND && (
            <Input data-testid={"prop-branch-cond-" + i} placeholder="ctx.vars['code'] == '0'"
              value={b.cond ?? ""}
              onChange={(e) => { const nb = branches.slice(); nb[i] = { ...nb[i], cond: e.target.value }; write(nb); }} />
          )}
          <Typography.Text type="secondary" style={{ fontSize: 12 }}>
            {b.children?.length ?? 0} 步
          </Typography.Text>
          {branches.length > 1 && (
            <Button size="small" danger type="text" icon={<DeleteOutlined />}
              data-testid={"prop-branch-del-" + i}
              onClick={() => write(branches.filter((_, x) => x !== i))} />
          )}
        </div>
      ))}
      <Button size="small" icon={<PlusOutlined />} data-testid="prop-branch-add"
        onClick={() => write([...branches, { cond: "", children: [] }])}>
        加条件分支
      </Button>
      {!branches.some((b) => b.cond === ELSE_COND) && (
        <Button size="small" data-testid="prop-branch-else"
          onClick={() => write([...branches, { cond: ELSE_COND, children: [] }])}>
          加否则(else)
        </Button>
      )}
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        分支按顺序求值，「否则」兜底；未命中分支的子步骤在执行期标 skip。
      </Typography.Text>
    </Space>
  );
}

interface Rule { var?: string; from?: string; expr?: string }
function ExtractEditor({ node }: { node: StepNode }) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const rules = (Array.isArray(node.config?.rules) ? node.config.rules : []) as Rule[];
  const write = (rs: Rule[]) => updateConfig(node.key, { rules: rs });
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={6}>
      {rules.map((r, i) => (
        <Space key={i} data-testid={"prop-rule-" + i}>
          <Input placeholder="变量名" value={r.var ?? ""} style={{ width: 110 }}
            onChange={(e) => { const rs = rules.slice(); rs[i] = { ...rs[i], var: e.target.value }; write(rs); }} />
          <Input placeholder="JSONPath，如 $.data.id" value={r.expr ?? ""} style={{ width: 160 }}
            onChange={(e) => { const rs = rules.slice(); rs[i] = { ...rs[i], expr: e.target.value }; write(rs); }} />
          <Button size="small" danger type="text" icon={<DeleteOutlined />}
            onClick={() => write(rules.filter((_, x) => x !== i))} />
        </Space>
      ))}
      <Button size="small" icon={<PlusOutlined />} data-testid="prop-rule-add"
        onClick={() => write([...rules, { var: "", from: "last_response", expr: "" }])}>
        加提取规则
      </Button>
    </Space>
  );
}

interface Asrt { type?: string; path?: string; expected?: unknown }
const ASSERT_TYPES = [
  { value: "status_code", label: "状态码" },
  { value: "json_path_equals", label: "JSON 路径相等" },
  { value: "body_contains", label: "响应包含" },
  { value: "header_exists", label: "响应头存在" },
  { value: "response_time_lt", label: "响应时间<" },
];

/**
 * 断言行编辑（步骤断言与场景公共断言**共用**这一套，R85：两套会长歪）。
 * 受控组件：items 在外层状态里（步骤=config.assertions，场景=store.commonAssertions）。
 * prefix 给行 testid 加前缀（prop-assert / scene-cassert），两套互不撞。
 */
function AssertionListEditor({ items, onChange, prefix, addLabel, emptyHint }: {
  items: Asrt[];
  onChange: (xs: Asrt[]) => void;
  prefix: string;
  addLabel: string;
  emptyHint?: string;
}) {
  const write = (xs: Asrt[]) => onChange(xs);
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={6}>
      {items.length === 0 && emptyHint && (
        <Typography.Text type="secondary" style={{ fontSize: 12 }} data-testid={prefix + "-empty"}>
          {emptyHint}
        </Typography.Text>
      )}
      {items.map((a, i) => (
        <Space key={i} data-testid={prefix + "-" + i} wrap>
          <Select value={a.type} style={{ width: 140 }} options={ASSERT_TYPES}
            onChange={(v) => { const xs = items.slice(); xs[i] = { ...xs[i], type: v }; write(xs); }} />
          {a.type === "json_path_equals" && (
            <Input placeholder="$.status" value={String(a.path ?? "")} style={{ width: 120 }}
              onChange={(e) => { const xs = items.slice(); xs[i] = { ...xs[i], path: e.target.value }; write(xs); }} />
          )}
          <Input placeholder="预期值" value={String(a.expected ?? "")} style={{ width: 120 }}
            onChange={(e) => { const xs = items.slice(); xs[i] = { ...xs[i], expected: e.target.value }; write(xs); }} />
          <Button size="small" danger type="text" icon={<DeleteOutlined />}
            data-testid={prefix + "-del-" + i}
            onClick={() => write(items.filter((_, x) => x !== i))} />
        </Space>
      ))}
      <Button size="small" icon={<PlusOutlined />} data-testid={prefix + "-add"}
        onClick={() => write([...items, { type: "status_code", expected: 200 }])}>
        {addLabel}
      </Button>
    </Space>
  );
}

function AssertEditor({ node }: { node: StepNode }) {
  const updateConfig = useSceneStore((s) => s.updateConfig);
  const items = (Array.isArray(node.config?.assertions) ? node.config.assertions : []) as Asrt[];
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={6}>
      <AssertionListEditor items={items} prefix="prop-assert" addLabel="加断言"
        onChange={(xs) => updateConfig(node.key, { assertions: xs })} />
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        脚本断言走沙箱（T5 已开放）；这里先给四类常用断言。
      </Typography.Text>
    </Space>
  );
}

function JsonBox({ text, onCommit }: { text: string; onCommit: (obj: Record<string, unknown>) => void }) {
  const [draft, setDraft] = useState(text);
  useEffect(() => { setDraft(text); }, [text]);
  const [bad, setBad] = useState(false);
  return (
    <div>
      <Suspense fallback={editorFallback}>
        <CodeEditor language="json" height={160} value={draft} onChange={setDraft} />
      </Suspense>
      <Button size="small" style={{ marginTop: 6 }} onClick={() => {
        try { onCommit(JSON.parse(draft) as Record<string, unknown>); setBad(false); }
        catch { setBad(true); }
      }}>应用 JSON</Button>
      {bad && <Typography.Text type="danger" style={{ fontSize: 12 }}>JSON 解析失败，先改对再应用</Typography.Text>}
    </div>
  );
}
