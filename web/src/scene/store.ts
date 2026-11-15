// 场景编辑器状态（zustand，计划 T19）：graph 单一真相 + undo 栈 + dirty + 选中。
// 组件层只做渲染与输入转换；一切树编辑都走 graphOps（不可变），保存成功后同步 version。
// 乐观锁冲突在这里成形（409 → conflict 快照对），差异弹窗只消费状态、不做决策。
import { create } from "zustand";
import { ApiErr, get } from "../api/client";
import { sceneApi } from "../api/scene";
import type { components } from "../api/schema";
import type { CaseRow, EnvRow, Page } from "../api/api";
import {
  allKeys,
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
}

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
  envs: EnvRow[];
  /** 结构变化的代数：Canvas 用它决定何时把 store 布局灌回 xyflow。 */
  revision: number;

  load: (projectId: string, scenarioId: string) => Promise<void>;
  /** 应用一次树编辑：压 undo、置 dirty 事实（baseline 不变）、bump revision。 */
  apply: (mutate: (nodes: StepNode[]) => StepNode[]) => boolean;
  doUndo: () => void;
  doRedo: () => void;
  select: (key: string | null) => void;
  setMulti: (keys: string[]) => void;
  setMode: (m: "canvas" | "list") => void;
  toggleCollapsed: (key: string) => void;
  setEnvId: (id: string | null) => void;
  addStep: (kind: Kind, targetKey: string | null, patch?: Partial<StepNode>) => void;
  dropOn: (payloadKeyOrKind: { node?: string; kind?: Kind; ref?: string; name?: string },
    targetKey: string | null) => void;
  removeKey: (key: string) => void;
  renameKey: (key: string, name: string) => void;
  duplicateKey: (key: string) => void;
  toggleDisableKey: (key: string) => void;
  moveInto: (targetKey: string, containerKey: string | null) => boolean;
  updateConfig: (key: string, patch: Record<string, unknown>) => void;
  patchNode: (key: string, fn: (n: StepNode) => StepNode) => void;
  groupSelected: () => void;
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
  envs: [],
  revision: 0,

  load: async (projectId, scenarioId) => {
    set({ loading: true, projectId, scenarioId });
    const [sc, cs, ev] = await Promise.all([
      sceneApi.get(projectId, scenarioId),
      get<Page<CaseRow>>("/api-cases?project_id=" + encodeURIComponent(projectId) + "&size=200",
        { silent: true }).catch(() => ({ items: [] as CaseRow[], next_cursor: null })),
      get<Page<EnvRow>>("/envs?project_id=" + encodeURIComponent(projectId) + "&size=200",
        { silent: true }).catch(() => ({ items: [] as EnvRow[], next_cursor: null })),
    ]);
    const { nodes, layout } = fromGraphV1(sc.step_graph);
    set({
      scenario: sc,
      nodes,
      layout,
      baselineNodes: j(nodes),
      envId: sc.env_id ?? null,
      baselineEnvId: sc.env_id ?? null,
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
      envs: ev.items,
    });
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
      const out = await sceneApi.update(s.scenario.id, {
        project_id: s.projectId,
        version: s.scenario.version,
        module_set: false, max_runtime_set: false,
        step_graph: toGraphV1(s.nodes, s.layout) as unknown as Record<string, unknown>,
        env_id: s.envId, env_set: true, // 总是回带：env_set=false 时后端保持原值不动
      });
      set({
        scenario: out,
        baselineNodes: j(getState().nodes), // 保存不回改本地结构；version 才是同步事实
        baselineEnvId: getState().envId,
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
      const out = await sceneApi.update(s.scenario.id, {
        project_id: s.projectId,
        version,
        module_set: false, max_runtime_set: false,
        step_graph: toGraphV1(s.nodes, s.layout) as unknown as Record<string, unknown>,
        env_id: s.envId, env_set: true, // 总是回带：env_set=false 时后端保持原值不动
      });
      set({
        scenario: out,
        baselineNodes: j(getState().nodes),
        baselineEnvId: getState().envId,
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
      baselineNodes: j(nodes),
      baselineEnvId: c.serverEnvId,
      scenario: { ...s.scenario, version: c.serverVersion, env_id: c.serverEnvId },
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

function dedupeIssues(primary: Issue[], secondary: Issue[]): Issue[] {
  const seen = new Set<string>();
  const out: Issue[] = [];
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

/** dirty：节点树或环境指针偏离上次保存点（layout 漂移不算——自动布局每次都会重排）。 */
export function selectDirty(s: SceneState): boolean {
  return j(s.nodes) !== s.baselineNodes || s.envId !== s.baselineEnvId;
}

/** 本地 + 服务端 issue 的并集（node_key|code|message 维度）。画布与问题面板共用。 */
export function mergeIssues(nodes: StepNode[], serverIssues: Issue[]): Issue[] {
  return dedupeIssues(validateLocal(nodes), serverIssues);
}
