// 场景编辑器状态（zustand，计划 T19）：graph 单一真相 + undo 栈 + dirty + 选中。
// 组件层只做渲染与输入转换；一切树编辑都走 graphOps（不可变），保存成功后同步 version。
// 乐观锁冲突在这里成形（409 → conflict 快照对），差异弹窗只消费状态、不做决策。
import { create } from "zustand";
import { ApiErr, get } from "../api/client";
import { sceneApi } from "../api/scene";
import { uiApi } from "../api/ui";
import type { components } from "../api/schema";
import type { CaseRow, EnvRow, Page } from "../api/api";
import {
  allKeys,
  cloneNode,
  createUndoStack,
  duplicate,
  findByKey,
  fromGraphV1,
  insertAfter,
  insertInto,
  moveNode,
  nextKey,
  pushUndo,
  redo,
  remove,
  rename,
  toGraphV1,
  toggleDisable,
  undo as undoOp,
  validateLocal,
  walk,
} from "./graphOps";
import type { Issue, UndoStack } from "./graphOps";
import { CONTAINER_KINDS, kindMeta, labelOf, type Kind, type LayoutMap, type StepNode } from "./stepTypes";

type ScenarioOut = components["schemas"]["ScenarioOut"];
type ScenarioUpdateBody = components["schemas"]["scenario_update_body"];
type UiCaseOut = components["schemas"]["UiCaseOut"];

export interface Snapshot {
  nodes: StepNode[];
  layout: LayoutMap;
}

export interface ConflictState {
  /** 我方与服务器各自的 pretty JSON（差异弹窗并排渲染用）。 */
  mine: string;
  server: string;
  serverVersion: number;
  serverNodes: StepNode[];
  serverLayout: LayoutMap;
  serverEnvId: string | null;
  /** 服务器口径的场景级字段（「用服务器」要整套回退，不只图）。 */
  serverVariables: Record<string, string>;
  serverFailFast: boolean;
  serverMaxRuntimeMs: number | null;
  serverCommonAssertions: CommonAssertion[];
}

/**
 * 场景级公共断言（R85/T20b，R88 语义修正）：**对每一个发出请求的步骤逐条求值**，
 * 语义与该步自己的断言一致（optional/fail_fast 一视同仁）；任一步不过 → 该步 fail
 * → run 判 failed（不是 error：断言没过不是跑不动）。空列表 = 不启用。
 * 行形状与步骤断言同源（app/shared/assertions.py 的 evaluate 吃同一套字典），
 * 求值行落在该步 detail.assertions 里带 scope="common" 标记。
 */
export interface CommonAssertion {
  type?: string;
  path?: string;
  expected?: unknown;
}

/** 步骤现状（SSE step/* 事件投影；key → 最新状态 + 数据集行进度）。 */
export interface RunStepState {
  status: "running" | "pass" | "fail" | "skip" | "error" | "cancelled";
  rowProgress?: string; // "3/10"
  rowNo?: number;
  message?: string | null;
}

export interface RunSession {
  open: boolean;
  trigger: "debug" | "manual" | null;
  runId: string | null;
  phase: "idle" | "starting" | "running" | "done" | "error";
  errorText: string | null;
  finalStatus: string | null;
  stats: Record<string, unknown> | null;
  stepStatus: Record<string, RunStepState>;
  /** 原始事件帧（seq 去重后按到达序）；抽屉日志的数据源。 */
  events: Array<{ seq: number; type: string; payload: Record<string, unknown> }>;
  /** 取消旗：按钮进「取消中…」态，等步骤边界生效。 */
  cancelRequested: boolean;
}

const freshRun = (trigger: "debug" | "manual"): RunSession => ({
  open: true, trigger, runId: null, phase: "starting", errorText: null,
  finalStatus: null, stats: null, stepStatus: {}, events: [], cancelRequested: false,
});

interface SceneState {
  loading: boolean;
  scenario: ScenarioOut | null;
  projectId: string;
  scenarioId: string;
  nodes: StepNode[];
  layout: LayoutMap;
  /** 上次加载/保存时的 nodes 序列化——dirty 的判据（layout 不参与 dirty）。 */
  baselineNodes: string;
  baselineEnvId: string | null;
  envId: string | null;
  // —— 场景级草稿（T20 场景级面板）：与 nodes 一样「改了就 dirty，保存才落库」——
  variables: Record<string, string>;
  baselineVariables: string;
  failFast: boolean;
  baselineFailFast: boolean;
  maxRuntimeMs: number | null;
  baselineMaxRuntimeMs: number | null;
  /** 场景级公共断言草稿（R85）：同款「改了就 dirty，保存才落库」。 */
  commonAssertions: CommonAssertion[];
  baselineCommonAssertions: string;
  undo: UndoStack<Snapshot>;
  selectedKey: string | null;
  selectedKeys: string[];
  mode: "canvas" | "list";
  collapsed: string[];
  serverIssues: Issue[];
  conflict: ConflictState | null;
  /** 本地预检拒绝保存后展示在问题面板顶部的警示（每次保存尝试重置）。 */
  refused: boolean;
  saving: boolean;
  cases: CaseRow[];
  /** UI 用例清单（R111 解禁：资产树可拖入 + 右面板下拉；无权限时与 cases 同款降级为空）。 */
  uiCases: UiCaseOut[];
  envs: EnvRow[];
  /** 结构变化的代数：Canvas 用它决定何时把 store 布局灌回 xyflow。 */
  revision: number;
  /** 列表模式剪贴板（复制→粘贴(N)）；存的是快照，粘贴时机由 UI 决定。 */
  clipboard: StepNode | null;
  /** 只读模式（T22 报告详情画布）：树来自报告快照，一切编辑入口关死。 */
  readOnly: boolean;
  /**
   * 运行会话（T20 调试 / T21 执行共用抽屉与状态机）：
   * debug 跑未保存草稿（trigger=debug），manual 跑库里已保存的场景（trigger=manual）。
   * stepStatus/rowProgress 是 SSE 事件驱动的步骤现状（画布呼吸高亮的单一真相）；
   * events 保留原始帧（seq 去重后），抽屉日志与「断线不重不漏」的可观察证据。
   */
  run: RunSession;

  load: (projectId: string, scenarioId: string) => Promise<void>;
  /** 报告只读画布装载（T22）：summary_graph（graph ⊕ result 快照）→ 节点 + 结果着色。 */
  loadReport: (projectId: string, summaryGraph: unknown) => void;
  /** 应用一次树编辑：压 undo、置 dirty 事实（baseline 不变）、bump revision。 */
  apply: (mutate: (nodes: StepNode[]) => StepNode[]) => boolean;
  doUndo: () => void;
  doRedo: () => void;
  select: (key: string | null) => void;
  setMulti: (keys: string[]) => void;
  setMode: (m: "canvas" | "list") => void;
  toggleCollapsed: (key: string) => void;
  setEnvId: (id: string | null) => void;
  setVariables: (v: Record<string, string>) => void;
  setFailFast: (v: boolean) => void;
  setMaxRuntimeMs: (v: number | null) => void;
  setCommonAssertions: (v: CommonAssertion[]) => void;
  addStep: (kind: Kind, targetKey: string | null, patch?: Partial<StepNode>) => void;
  dropOn: (payloadKeyOrKind: { node?: string; kind?: Kind; ref?: string; name?: string },
    targetKey: string | null) => void;
  removeKey: (key: string) => void;
  renameKey: (key: string, name: string) => void;
  duplicateKey: (key: string) => void;
  toggleDisableKey: (key: string) => void;
  moveInto: (targetKey: string, containerKey: string | null) => boolean;
  /** 列表模式拖把手排序：搬到 toParent 的 index 位（toParent=null → 顶层）。 */
  moveNodeTo: (targetKey: string, toParent: string | null, index?: number) => boolean;
  updateConfig: (key: string, patch: Record<string, unknown>) => void;
  patchNode: (key: string, fn: (n: StepNode) => StepNode) => void;
  groupSelected: () => void;
  copyNode: (key: string) => void;
  /** 粘贴剪贴板快照到容器/顶层；key 与全树冲突时重新分配（粘贴不是撤销的对偶）。 */
  pasteInto: (containerKey: string | null, branchIndex?: number) => void;
  beginRun: (trigger: "debug" | "manual") => void;
  attachRun: (runId: string) => void;
  /** 终态收敛点：SSE run_end 与轮询兜底都走这里（幂等，先到先得）。 */
  finishRun: (status: string, stats?: Record<string, unknown> | null) => void;
  failRun: (message: string) => void;
  closeRun: () => void;
  markCancelRequested: () => void;
  /** SSE 单帧归约（seq 已在 shared/sse 去重；这里只做状态投影，不再判重）。 */
  applyRunEvent: (ev: { seq: number; type: string; payload: Record<string, unknown> }) => void;
  save: () => Promise<void>;
  forceSaveWithVersion: (version: number) => Promise<boolean>;
  takeServer: () => void;
  clearConflict: () => void;
  copyMine: () => Promise<void>;
}

const j = (v: unknown) => JSON.stringify(v ?? null);

/** 不可变地替换 key 节点（fn 返回值整体替换该节点）；覆盖 if 分支。找不到返回原引用。 */
export function updateNode(
  nodes: StepNode[],
  key: string,
  fn: (n: StepNode) => StepNode,
): StepNode[] {
  const rec = (list: StepNode[]): { list: StepNode[]; hit: boolean } => {
    let hit = false;
    const out = list.map((n) => {
      if (hit) return n;
      if (n.key === key) { hit = true; return fn(n); }
      if (n.kind === "if") {
        const branches = (n.config?.branches as { cond?: unknown; children?: StepNode[] }[]) ?? [];
        let bhit = false;
        const nb = branches.map((b) => {
          if (bhit) return b;
          const r = rec(b.children ?? []);
          if (r.hit) { bhit = true; return { ...b, children: r.list }; }
          return b;
        });
        if (bhit) { hit = true; return { ...n, config: { ...n.config, branches: nb } }; }
        return n;
      }
      if (Array.isArray(n.children)) {
        const r = rec(n.children);
        if (r.hit) { hit = true; return { ...n, children: r.list }; }
      }
      return n;
    });
    return { list: out, hit };
  };
  const r = rec(nodes);
  return r.hit ? r.list : nodes;
}

export const useSceneStore = create<SceneState>((set, getState) => ({
  loading: true,
  scenario: null,
  projectId: "",
  scenarioId: "",
  nodes: [],
  layout: {},
  baselineNodes: "[]",
  baselineEnvId: null,
  envId: null,
  variables: {},
  baselineVariables: "{}",
  failFast: true,
  baselineFailFast: true,
  maxRuntimeMs: null,
  baselineMaxRuntimeMs: null,
  commonAssertions: [],
  baselineCommonAssertions: "[]",
  undo: createUndoStack<Snapshot>({ nodes: [], layout: {} }),
  selectedKey: null,
  selectedKeys: [],
  mode: "canvas",
  collapsed: [],
  serverIssues: [],
  conflict: null,
  refused: false,
  saving: false,
  cases: [],
  uiCases: [],
  envs: [],
  revision: 0,
  clipboard: null,
  readOnly: false,
  run: { open: false, trigger: null, runId: null, phase: "idle", errorText: null,
    finalStatus: null, stats: null, stepStatus: {}, events: [], cancelRequested: false },

  load: async (projectId, scenarioId) => {
    set({ loading: true, projectId, scenarioId });
    const [sc, cs, ev, ucs] = await Promise.all([
      sceneApi.get(projectId, scenarioId),
      get<Page<CaseRow>>("/api-cases?project_id=" + encodeURIComponent(projectId) + "&size=200",
        { silent: true }).catch(() => ({ items: [] as CaseRow[], next_cursor: null })),
      get<Page<EnvRow>>("/envs?project_id=" + encodeURIComponent(projectId) + "&size=200",
        { silent: true }).catch(() => ({ items: [] as EnvRow[], next_cursor: null })),
      // UI 用例清单（R111）：只读成员 / 无 ui:case:read 时与 api-cases 同款静默降级为空，
      // 树里不出现、面板下拉为空——不弹错、不假装有数据。
      uiApi.listCases({ project_id: projectId, size: 200 })
        .catch(() => ({ items: [] as UiCaseOut[], next_cursor: null })),
    ]);
    const { nodes, layout } = fromGraphV1(sc.step_graph);
    set({
      scenario: sc,
      nodes,
      layout,
      baselineNodes: j(nodes),
      envId: sc.env_id ?? null,
      baselineEnvId: sc.env_id ?? null,
      variables: { ...(sc.variables ?? {}) },
      baselineVariables: j(sc.variables ?? {}),
      failFast: sc.fail_fast !== false,
      baselineFailFast: sc.fail_fast !== false,
      maxRuntimeMs: sc.max_runtime_ms ?? null,
      baselineMaxRuntimeMs: sc.max_runtime_ms ?? null,
      // R85：ScenarioOut 目前可能还没有 common_assertions（后端半边在路上）——
      // 防御式读取：缺字段按「没配」渲染，不炸面板。字段落地后这里自动吃到。
      commonAssertions: Array.isArray((sc as { common_assertions?: unknown }).common_assertions)
        ? ((sc as unknown as { common_assertions: CommonAssertion[] }).common_assertions) : [],
      baselineCommonAssertions: j(
        Array.isArray((sc as { common_assertions?: unknown }).common_assertions)
          ? (sc as unknown as { common_assertions: unknown[] }).common_assertions : []),
      undo: createUndoStack<Snapshot>({ nodes, layout }),
      selectedKey: null,
      selectedKeys: [],
      collapsed: [],
      serverIssues: (sc.issues as unknown as Issue[]) ?? [],
      conflict: null,
      refused: false,
      loading: false,
      revision: getState().revision + 1,
      cases: cs.items.filter((c) => c.status === "normal"),
      uiCases: ucs.items.filter((c) => c.status === "normal"),
      envs: ev.items,
      clipboard: null,
      // 换场景 = 上一轮运行的步骤现状作废：不然旧场景的绿点会跟着呼吸到新画布上
      run: { open: false, trigger: null, runId: null, phase: "idle", errorText: null,
        finalStatus: null, stats: null, stepStatus: {}, events: [], cancelRequested: false },
    });
  },

  // 报告只读画布（T22，§11.7.4）：summary_graph = graph ⊕ 每 key result（引擎终态落的快照）。
  // 结果着色复用 run.stepStatus 这条现成通路（Canvas 的 data-run-status 就认它）；
  // result.status 词表与 step 事件同源（pass/fail/skip/error/cancelled），不用换算。
  // 编辑动作在只读模式下由 Canvas/reportDetail 侧关死；store 这边只保证：无 baseline
  // 可比（dirty 恒 false）、undo 空栈。
  loadReport: (projectId, summaryGraph) => {
    const { nodes, layout } = fromGraphV1(summaryGraph);
    const stepStatus: Record<string, RunStepState> = {};
    for (const [n] of walk(nodes)) {
      const r = (n as StepNode & { result?: { status?: string } }).result;
      if (r?.status) stepStatus[n.key] = { status: r.status as RunStepState["status"] };
    }
    set((s) => ({
      projectId,
      readOnly: true,
      scenario: null,
      loading: false,
      nodes,
      layout,
      baselineNodes: j(nodes), // 与 nodes 相等 → selectDirty 恒 false（只读没有脏）
      undo: createUndoStack<Snapshot>({ nodes, layout }),
      selectedKey: null,
      selectedKeys: [],
      collapsed: [],
      serverIssues: [],
      conflict: null,
      refused: false,
      revision: s.revision + 1,
      run: { open: false, trigger: null, runId: null, phase: "idle", errorText: null,
        finalStatus: null, stats: null, stepStatus, events: [], cancelRequested: false },
    }));
  },

  apply: (mutate) => {
    const s = getState();
    const next = mutate(s.nodes);
    if (next === s.nodes) return false; // graphOps 的「没找到就原引用返回」语义
    set({
      nodes: next,
      undo: pushUndo(s.undo, { nodes: next, layout: s.layout }),
      selectedKeys: s.selectedKeys,
      refused: false,
      revision: s.revision + 1,
    });
    return true;
  },

  doUndo: () => {
    const s = getState();
    const u = undoOp(s.undo);
    if (!u) return;
    set({ undo: u, nodes: u.present.nodes, layout: u.present.layout,
      revision: s.revision + 1, refused: false });
  },
  doRedo: () => {
    const s = getState();
    const r = redo(s.undo);
    if (!r) return;
    set({ undo: r, nodes: r.present.nodes, layout: r.present.layout,
      revision: s.revision + 1, refused: false });
  },

  select: (key) => set({ selectedKey: key }),
  setMulti: (keys) => set({ selectedKeys: keys }),
  setMode: (m) => set({ mode: m }),
  toggleCollapsed: (key) => set((s) => ({
    collapsed: s.collapsed.includes(key)
      ? s.collapsed.filter((k) => k !== key)
      : [...s.collapsed, key],
  })),
  setEnvId: (id) => set({ envId: id }),
  setVariables: (v) => set({ variables: v }),
  setFailFast: (v) => set({ failFast: v }),
  setMaxRuntimeMs: (v) => set({ maxRuntimeMs: v }),
  setCommonAssertions: (v) => set({ commonAssertions: v }),

  addStep: (kind, targetKey, patch) => {
    getState().dropOn({ kind, ...patch }, targetKey);
  },

  dropOn: (payload, targetKey) => {
    const s = getState();
    // 移动画布上已有节点（HTML5 拖拽的路径之一）
    if (payload.node !== undefined) {
      const target = targetKey ? findByKey(s.nodes, targetKey) : null;
      const isContainer = !!target && (CONTAINER_KINDS as readonly string[]).includes(target[0].kind);
      if (targetKey && isContainer) {
        const out = moveNode(s.nodes, { key: payload.node, toParent: targetKey });
        if (out) set({ nodes: out, undo: pushUndo(s.undo, { nodes: out, layout: s.layout }),
          refused: false, revision: s.revision + 1 });
        return;
      }
      const out = targetKey
        ? moveNode(s.nodes, { key: payload.node, toParent: null,
            index: insertIndexAfterTopLevel(s.nodes, targetKey) })
        : moveNode(s.nodes, { key: payload.node, toParent: null });
      if (out) set({ nodes: out, undo: pushUndo(s.undo, { nodes: out, layout: s.layout }),
        refused: false, revision: s.revision + 1 });
      return;
    }
    if (payload.kind === undefined) return;
    const used = allKeys(s.nodes);
    const key = nextKey(used, null);
    const kind = payload.kind;
    const node: StepNode = { key, kind, name: payload.name ?? labelOf(kind) };
    if (kind === "api_case" || kind === "ui_case" || kind === "adb_case") {
      node.ref = payload.ref ?? "";
    } else {
      // 新步骤带一份「可直接保存」的底稿（loop=count/max_iter、sleep=1000ms…），
      // 缺的字段留给用户补；不给底稿的话每个新节点都顶着 missing_config 红角标。
      const cfg = kindMeta(kind).defaultConfig();
      if (Object.keys(cfg).length > 0) node.config = cfg;
    }
    if (!targetKey) {
      set({ nodes: [...s.nodes, node],
        undo: pushUndo(s.undo, { nodes: [...s.nodes, node], layout: s.layout }),
        selectedKey: key, refused: false, revision: s.revision + 1 });
      return;
    }
    const target = findByKey(s.nodes, targetKey);
    if (!target) return;
    const isContainer = ["loop", "foreach", "if", "group"].includes(target[0].kind);
    const next = isContainer
      ? insertInto(s.nodes, targetKey, node, 0)
      : insertAfter(s.nodes, targetKey, node);
    set({ nodes: next, undo: pushUndo(s.undo, { nodes: next, layout: s.layout }),
      selectedKey: key, refused: false, revision: s.revision + 1 });
  },

  removeKey: (key) => {
    const s = getState();
    const next = remove(s.nodes, key);
    if (next === s.nodes) return;
    set({ nodes: next, undo: pushUndo(s.undo, { nodes: next, layout: s.layout }),
      selectedKey: null, revision: s.revision + 1 });
  },
  renameKey: (key, name) => {
    const s = getState();
    const next = rename(s.nodes, key, name);
    if (next === s.nodes) return;
    set({ nodes: next, undo: pushUndo(s.undo, { nodes: next, layout: s.layout }),
      revision: s.revision + 1 });
  },
  duplicateKey: (key) => {
    const s = getState();
    const next = duplicate(s.nodes, key);
    if (next === s.nodes) return;
    set({ nodes: next, undo: pushUndo(s.undo, { nodes: next, layout: s.layout }),
      revision: s.revision + 1 });
  },
  toggleDisableKey: (key) => {
    const s = getState();
    const next = toggleDisable(s.nodes, key);
    if (next === s.nodes) return;
    set({ nodes: next, undo: pushUndo(s.undo, { nodes: next, layout: s.layout }),
      revision: s.revision + 1 });
  },
  moveInto: (targetKey, containerKey) => {
    const s = getState();
    const out = moveNode(s.nodes, { key: targetKey, toParent: containerKey });
    if (!out) return false;
    set({ nodes: out, undo: pushUndo(s.undo, { nodes: out, layout: s.layout }),
      refused: false, revision: s.revision + 1 });
    return true;
  },
  moveNodeTo: (targetKey, toParent, index) => {
    const s = getState();
    const out = moveNode(s.nodes, { key: targetKey, toParent, index });
    if (!out) return false;
    set({ nodes: out, undo: pushUndo(s.undo, { nodes: out, layout: s.layout }),
      refused: false, revision: s.revision + 1 });
    return true;
  },
  updateConfig: (key, patch) => {
    const s = getState();
    const next = updateNode(s.nodes, key, (n) => ({ ...n, config: { ...n.config, ...patch } }));
    if (next === s.nodes) return;
    set({ nodes: next, undo: pushUndo(s.undo, { nodes: next, layout: s.layout }),
      revision: s.revision + 1 });
  },
  patchNode: (key, fn) => {
    const s = getState();
    const next = updateNode(s.nodes, key, fn);
    if (next === s.nodes) return;
    set({ nodes: next, undo: pushUndo(s.undo, { nodes: next, layout: s.layout }),
      revision: s.revision + 1 });
  },

  groupSelected: () => {
    const s = getState();
    if (s.selectedKeys.length < 2) return;
    // 只支持同层成组：全部选中项必须有同一个父（含都在顶层）
    const parents = new Map<string, string | null>();
    for (const [node, parent] of walk(s.nodes)) parents.set(node.key, parent);
    const ps = new Set(s.selectedKeys.map((k) => parents.get(k) ?? null));
    if (ps.size !== 1) return;
    const parent = [...ps][0];
    const key = nextKey(allKeys(s.nodes), null);
    const group: StepNode = { key, kind: "group", name: "分组" };
    let nodes = s.nodes;
    if (parent === null) {
      nodes = [...nodes, group];
      for (const k of s.selectedKeys) nodes = moveNode(nodes, { key: k, toParent: key }) ?? nodes;
    } else {
      nodes = insertInto(nodes, parent, group, 0);
      for (const k of s.selectedKeys) nodes = moveNode(nodes, { key: k, toParent: key }) ?? nodes;
    }
    set({ nodes, undo: pushUndo(s.undo, { nodes, layout: s.layout }),
      selectedKeys: [], selectedKey: key, revision: s.revision + 1 });
  },

  copyNode: (key) => {
    const s = getState();
    const found = findByKey(s.nodes, key);
    if (!found) return;
    // 剪贴板存的是「复制那一刻的快照」：复制后再改原步骤，粘贴出来的是旧副本——
    // 这是所有剪贴板的通义，别自作聪明存 key（粘贴时原步骤可能已被删/改）。
    set({ clipboard: cloneNode(s.nodes, found[0]) });
  },

  pasteInto: (containerKey, branchIndex = 0) => {
    const s = getState();
    if (!s.clipboard) return;
    // 剪贴板里的 key 可能已被后来粘贴/改名的节点占用（复制→粘贴→再粘贴会撞 dup_key）：
    // 每次粘贴都按「当前树」重新分配，粘贴不是撤销的对偶，不该复用旧 key。
    const fresh = cloneNode(s.nodes, s.clipboard);
    const next = containerKey
      ? insertInto(s.nodes, containerKey, fresh, branchIndex)
      : insertAfter(s.nodes, s.nodes.length ? s.nodes[s.nodes.length - 1].key : "", fresh);
    // 空树时 insertAfter 找不到锚点 → 直接追加
    const nodes = containerKey || next !== s.nodes ? next : [...s.nodes, fresh];
    if (nodes === s.nodes) return;
    set({ nodes, undo: pushUndo(s.undo, { nodes, layout: s.layout }),
      selectedKey: fresh.key, refused: false, revision: s.revision + 1 });
  },

  beginRun: (trigger) => set(() => ({
    // 上一轮运行的快照随新一轮作废：每次点都是新 run，旧步骤混进新树会演「秒回」假象
    run: freshRun(trigger),
  })),
  attachRun: (runId) => set((s) => ({
    run: { ...s.run, runId, phase: "running" },
  })),
  finishRun: (status, stats) => set((s) => ({
    // 幂等收敛：SSE run_end 与轮询兜底（debug 无 SSE 时）先到先得，后到者只补 stats
    run: { ...s.run, phase: "done", finalStatus: status,
      stats: stats ?? s.run.stats ?? null },
  })),
  failRun: (message) => set((s) => ({
    run: { ...s.run, phase: "error", errorText: message },
  })),
  closeRun: () => set((s) => ({ run: { ...s.run, open: false } })),
  markCancelRequested: () => set((s) => ({ run: { ...s.run, cancelRequested: true } })),

  applyRunEvent: (ev) => set((s) => {
    const run = s.run;
    if (run.runId === null) return {}; // 迟到的旧流帧不进新会话
    const events = [...run.events, ev].slice(-500);
    if (ev.type === "run_end") {
      return { run: { ...run, events,
        phase: "done", finalStatus: String(ev.payload.status ?? "error"),
        stats: (ev.payload.stats as Record<string, unknown> | undefined) ?? null } };
    }
    if (ev.type.startsWith("step/")) {
      const key = String(ev.payload.key ?? "");
      if (!key) return { run: { ...run, events } };
      const status = ev.type === "step/running"
        ? "running"
        : (ev.type.slice("step/".length) as RunStepState["status"]);
      const prev = run.stepStatus[key];
      const rowNo = typeof ev.payload.row_no === "number" ? ev.payload.row_no : undefined;
      const rowProgress = ev.payload.row_progress ? String(ev.payload.row_progress) : undefined;
      // 数据集行事件只推进度，不改节点色（节点色 = 节点行 row_no 缺省/0 的事件）
      const stepStatus = { ...run.stepStatus, [key]: {
        status: rowNo && rowNo > 0 ? (prev?.status ?? "running") : status,
        rowNo: rowNo ?? prev?.rowNo,
        rowProgress: rowProgress ?? prev?.rowProgress,
        message: (ev.payload.message as string | undefined) ?? prev?.message ?? null,
      } };
      return { run: { ...run, events, stepStatus } };
    }
    return { run: { ...run, events } };
  }),

  save: async () => {
    const s = getState();
    if (!s.scenario) return;
    const localIssues = validateLocal(s.nodes);
    set({ refused: false });
    if (localIssues.length > 0) {
      // 只亮警示位：本地问题面板本来就实时显示 validateLocal，把本地 issue 复制进
      // serverIssues 会让「修好之后角标还在」——serverIssues 只装服务器口径的问题。
      void localIssues;
      set({ refused: true });
      return;
    }
    set({ saving: true });
    try {
      const out = await sceneApi.update(s.scenario.id, saveBody(s));
      set({
        scenario: out,
        baselineNodes: j(getState().nodes), // 保存不回改本地结构；version 才是同步事实
        baselineEnvId: getState().envId,
        baselineVariables: j(getState().variables),
        baselineFailFast: getState().failFast,
        baselineMaxRuntimeMs: getState().maxRuntimeMs,
        // 基线取**服务器回显**而不是草稿：R85 后端字段未落地时回显缺字段 →
        // 基线=空 → dirty 留在「没存上」这件事上，不演「已保存」。落地后自动对齐。
        baselineCommonAssertions: j(serverCAs(out)),
        serverIssues: (out.issues as unknown as Issue[]) ?? [],
        conflict: null,
        refused: false,
      });
    } catch (e) {
      if (e instanceof ApiErr && e.code === "conflict") {
        const fresh = await sceneApi.get(s.projectId, s.scenario.id);
        const server = fromGraphV1(fresh.step_graph);
        // 故意不把 scenario.version 提前同步成服务器版本：冲突必须由用户在弹窗里
        // 显式裁决（用我的/用服务器/复制）。复制关闭后再点保存，还会再撞 409 再弹窗——
        // 「悄悄改版本号让下一次保存成功」等于替用户回答了「用我的」。
        set({
          conflict: {
            mine: JSON.stringify(toGraphV1(getState().nodes, getState().layout), null, 2),
            server: JSON.stringify(toGraphV1(server.nodes, server.layout), null, 2),
            serverVersion: fresh.version,
            serverNodes: server.nodes,
            serverLayout: server.layout,
            serverEnvId: fresh.env_id ?? null,
            serverVariables: { ...(fresh.variables ?? {}) },
            serverFailFast: fresh.fail_fast !== false,
            serverMaxRuntimeMs: fresh.max_runtime_ms ?? null,
            serverCommonAssertions: serverCAs(fresh),
          },
        });
      } else if (e instanceof ApiErr && e.code === "validation_error") {
        const issues = ((e.details as { issues?: Issue[] })?.issues) ?? [];
        set({ serverIssues: dedupeIssues(issues, []), refused: true });
      }
    } finally {
      set({ saving: false });
    }
  },

  forceSaveWithVersion: async (version) => {
    const s = getState();
    if (!s.scenario) return false;
    set({ saving: true });
    try {
      const out = await sceneApi.update(s.scenario.id, saveBody(s, version));
      set({
        scenario: out,
        baselineNodes: j(getState().nodes),
        baselineEnvId: getState().envId,
        baselineVariables: j(getState().variables),
        baselineFailFast: getState().failFast,
        baselineMaxRuntimeMs: getState().maxRuntimeMs,
        baselineCommonAssertions: j(serverCAs(out)),
        serverIssues: (out.issues as unknown as Issue[]) ?? [],
        conflict: null,
      });
      return true;
    } catch {
      return false;
    } finally {
      set({ saving: false });
    }
  },

  takeServer: () => {
    const s = getState();
    const c = s.conflict;
    if (!c || !s.scenario) return;
    const nodes = c.serverNodes;
    set({
      nodes,
      layout: c.serverLayout,
      envId: c.serverEnvId,
      variables: { ...c.serverVariables },
      failFast: c.serverFailFast,
      maxRuntimeMs: c.serverMaxRuntimeMs,
      commonAssertions: c.serverCommonAssertions,
      baselineNodes: j(nodes),
      baselineEnvId: c.serverEnvId,
      baselineVariables: j(c.serverVariables),
      baselineFailFast: c.serverFailFast,
      baselineMaxRuntimeMs: c.serverMaxRuntimeMs,
      baselineCommonAssertions: j(c.serverCommonAssertions),
      scenario: { ...s.scenario, version: c.serverVersion, env_id: c.serverEnvId,
        variables: c.serverVariables, fail_fast: c.serverFailFast,
        max_runtime_ms: c.serverMaxRuntimeMs },
      undo: pushUndo(s.undo, { nodes, layout: c.serverLayout }),
      conflict: null,
      revision: s.revision + 1,
    });
  },
  clearConflict: () => set({ conflict: null }),
  copyMine: async () => {
    const s = getState();
    if (s.conflict) {
      try { await navigator.clipboard.writeText(s.conflict.mine); } catch { /* 无剪贴板权限：弹窗照常关，内容没丢 */ }
    }
    set({ conflict: null });
  },
}));

/** ScenarioOut/Update 回显里的公共断言（R85：后端字段落地前缺字段 → 按空渲染）。 */
function serverCAs(sc: unknown): CommonAssertion[] {
  const v = (sc as { common_assertions?: unknown } | null)?.common_assertions;
  return Array.isArray(v) ? (v as CommonAssertion[]) : [];
}

/**
 * 保存请求体：图 + 场景级草稿一视同仁——「面板里改了就要落库」，
 * 各 *_set 开关按「偏离基线才声明要改」的口径（T20 起 fail_fast/variables/max_runtime
 * 都进 dirty 判据，不再依赖后端的 None=不动语义去兜「忘了传」）。
 */
function saveBody(s: SceneState, version?: number): ScenarioUpdateBody {
  const cur = version ?? s.scenario!.version;
  const body: ScenarioUpdateBody = {
    project_id: s.projectId,
    version: cur,
    module_set: false,
    step_graph: toGraphV1(s.nodes, s.layout) as unknown as Record<string, unknown>,
    // 空 key 行是「正在敲还没敲完」的草稿位，不发给后端（空名变量没有渲染语义）
    variables: Object.fromEntries(Object.entries(s.variables).filter(([k]) => k !== "")),
    fail_fast: s.failFast,
    env_id: s.envId,
    env_set: true, // 总是回带：env_set=false 时后端保持原值不动
    max_runtime_set: false,
    // R85 公共断言（后端 405647b 已落地）：UpdateIn 用 common_assertions_set 显式声明位
    // （与 max_runtime_set 同款，None=不改、set+[]=清空）。这里总是回带全量：
    // 场景级面板编辑的就是全量现状。type 为空的行是草稿位（同空 key 变量），不进库。
    common_assertions: s.commonAssertions.filter((a) => a.type),
    common_assertions_set: true,
  } as ScenarioUpdateBody;
  // max_runtime 允许清空（null）：只在偏离基线时声明 max_runtime_set，
  // 否则「没碰这一栏」与「把它清了」在请求体里不可分辨。
  if (s.maxRuntimeMs !== s.baselineMaxRuntimeMs) {
    body.max_runtime_set = true;
    body.max_runtime_ms = s.maxRuntimeMs;
  }
  return body;
}

function dedupeIssues(primary: Issue[], secondary: Issue[]): Issue[] {  const seen = new Set<string>();  const out: Issue[] = [];
  for (const i of [...primary, ...secondary]) {
    const id = i.node_key + "|" + i.code + "|" + i.message;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(i);
  }
  return out;
}

/** 顶层移动时「插到 target 之后」的索引；target 不在顶层则返回末尾。 */
function insertIndexAfterTopLevel(nodes: StepNode[], targetKey: string): number {
  const idx = nodes.findIndex((n) => n.key === targetKey);
  return idx < 0 ? nodes.length : idx + 1;
}

/** dirty：节点树、环境指针、场景级草稿（变量/失败策略/超时/公共断言）偏离上次保存点。
 *  layout 漂移不算——自动布局每次都会重排。 */
export function selectDirty(s: SceneState): boolean {
  return j(s.nodes) !== s.baselineNodes
    || s.envId !== s.baselineEnvId
    || j(s.variables) !== s.baselineVariables
    || s.failFast !== s.baselineFailFast
    || s.maxRuntimeMs !== s.baselineMaxRuntimeMs
    || j(s.commonAssertions) !== s.baselineCommonAssertions;
}

/** 本地 + 服务端 issue 的并集（node_key|code|message 维度）。画布与问题面板共用。 */
export function mergeIssues(nodes: StepNode[], serverIssues: Issue[]): Issue[] {
  return dedupeIssues(validateLocal(nodes), serverIssues);
}
