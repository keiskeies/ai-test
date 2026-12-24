// 画布（§11.4.9/§11.7.3）：@xyflow/react 渲染，但**连线只由树生成**——
// 用户拖不出边（§7.4 无 DAG 汇聚边）：nodesConnectable=false、不传 onConnect，
// 结构改动全部走 HTML5 拖拽与右键菜单。节点 224×64、左边条 4px 域色、缩放 0.5–2.0、
// 小地图 120×80、进页自动适配。
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background, BackgroundVariant, Handle, MarkerType, MiniMap, Position, ReactFlow,
  ViewportPortal,
  type Edge, type Node, type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Button, Dropdown, Modal, Popconfirm, Space, message } from "antd";
import { childrenOf, findByKey, isValidKey, remove, setDisable, walk } from "./graphOps";
import { autoLayout, NODE_H, NODE_W } from "./layout";
import { BLOCKED_1B, CONTAINER_KINDS, kindMeta, labelOf, type Kind, type StepNode } from "./stepTypes";
import { mergeIssues, selectDirty, useSceneApi, useSceneStore } from "./store";
import { tokensFor, tpv } from "../theme";
import { useTheme } from "../ui/themeMode";
import { usePersistedUiState } from "../ui/usePersistedUiState";

export const DND_NODE = "application/x-tp-node";
export const DND_KIND = "application/x-tp-kind";
export const DND_REF = "application/x-tp-ref";
export const DND_NAME = "application/x-tp-name";

interface MenuState { key: string; x: number; y: number }

// D547：右键「插入到后…」与边中点「+」菜单共用的常用步骤类型表（不含带 ref 的用例类）。
const INSERT_KINDS = ["sleep", "set_var", "assert", "extract", "script", "group", "if", "loop",
  "break", "transaction", "customize", "jdbc_pre", "jdbc_post", "jsr223_pre", "jsr223_post"] as const;

/** 从 DragEvent 里还原拖拽载荷（资产树新增 / 画布内移动两条路共用）。 */
function readDrop(dt: DataTransfer): { node?: string; kind?: string; ref?: string; name?: string } | null {
  const node = dt.getData(DND_NODE);
  if (node) return { node };
  const kind = dt.getData(DND_KIND);
  if (kind) return { kind, ref: dt.getData(DND_REF) || undefined, name: dt.getData(DND_NAME) || undefined };
  return null;
}

function NodeInner(props: NodeProps) {
  // D299：事件处理器取「当前画布实例」——标签页里每个实例各有自己的 store。
  const api = useSceneApi();
  const d = props.data as {
    node: StepNode;
    bad: boolean;
    collapsed: boolean;
    hasChildren: boolean;
    caseName: string | null;
    onMenu: (key: string, x: number, y: number) => void;
    readOnly: boolean;
    // D547：拖到节点上沿/下沿时把「before / after」报给画布；null = 离开节点
    onDragPos?: (key: string, pos: "before" | "after" | null) => void;
    // D547：有落点提示时由画布按精确位置落（返回 true 表示已处理，不再走旧 dropOn）
    dropAt?: (payload: { node?: string; kind?: string; ref?: string; name?: string }, key: string) => boolean;
  };
  const n = d.node;
  const meta = kindMeta(n.kind);
  const blocked = !!BLOCKED_1B[n.kind];
  // T21 呼吸高亮：SSE 投影的步骤现状（store.run.stepStatus 单一真相）。
  // 选择器返回原始字符串——zustand v5 的稳定性要求天然满足。
  const runStatus = useSceneStore((s) => s.run.stepStatus[n.key]?.status);
  // 全部引 theme token（§11.6.2/§11.6.3），此处不再手抄 hex：
  // running/skip 此前是手抄的 antd 默认蓝 #1677FF 与禁用灰 #B4BBC2，与 tp 色板无关，
  // 改主题必漂。fail 用 warning 橙、error 用 error 红是 1B 的书面裁定（1B 计划 T21
  // 「配色修正」：断言没过 ≠ 请求没发出去），别「照蓝图」把 fail 改回红。
  // cancelled 蓝图未给色（只给了通过/失败/运行/跳过/未执行五态），沿用原中性灰不发明。
  const runColors: Record<string, string> = {
    running: tpv.func.processing, pass: tpv.primary[500], fail: tpv.func.warning, error: tpv.func.error,
    skip: tpv.func.skip, cancelled: tpv.text[4],
  };
  const runBorder = runStatus ? runColors[runStatus] ?? tpv.border : null;
  const summary = n.kind === "api_case"
    ? (d.caseName ?? n.ref ?? "未选用例")
    : n.kind === "sleep" ? "等待 " + String(n.config?.ms ?? "?") + "ms"
      : n.kind === "loop" ? (String(n.config?.mode ?? "count") + " ≤" + String(n.config?.max_iter ?? "?"))
        : n.kind === "foreach" ? (String(n.config?.list_var ?? "?") + " → " + String(n.config?.item_var ?? "?"))
          : n.kind === "if" ? (String(((n.config?.branches as unknown[]) ?? []).length) + " 分支")
            : meta.label;
  return (
    <div
      data-testid={"scene-node-" + n.key}
      data-selected={props.selected ? "true" : "false"}
      data-run-status={runStatus}
      className={runStatus === "running" ? "tp-node-running" : undefined}
      draggable={!d.readOnly}
      onDragStart={(e) => {
        e.dataTransfer.setData(DND_NODE, n.key);
        e.dataTransfer.effectAllowed = "move";
      }}
      onDragOver={(e) => {
        const types = Array.from(e.dataTransfer.types);
        if (types.includes(DND_NODE) || types.includes(DND_KIND)) {
          e.preventDefault();
          // D547：拖到节点上半 = 插它之前，下半 = 插它之后（对照 MS EditApiScenario.vue:1948-1977
          // 的 before / after 两档）。rect.height=0（jsdom）时不出提示，退回旧 dropOn 口径。
          const r = e.currentTarget.getBoundingClientRect();
          if (r.height > 0) d.onDragPos?.(n.key, e.clientY < r.top + r.height / 2 ? "before" : "after");
        }
      }}
      onDragLeave={(e) => {
        // 在节点内部从子元素移出也会触发 dragleave（冒泡）：relatedTarget 还在节点里就不清提示
        if (e.relatedTarget && e.currentTarget.contains(e.relatedTarget as never)) return;
        d.onDragPos?.(n.key, null);
      }}
      onDrop={(e) => {
        // 落在节点上：容器=移入/插入容器末尾，叶子=插在它后面（语义同 store.dropOn）。
        // stopPropagation：别让同一个 drop 再被画布 pane 处理一遍。
        if (d.readOnly) return;
        const payload = readDrop(e.dataTransfer);
        if (!payload) return;
        e.preventDefault();
        e.stopPropagation();
        if (d.dropAt?.(payload, n.key)) return;
        api.getState().dropOn(payload as never, n.key);
      }}
      onContextMenu={(e) => {
        if (d.readOnly) return; // 只读画布：没有结构编辑，也就没有右键菜单
        e.preventDefault(); d.onMenu(n.key, e.clientX, e.clientY);
      }}
      style={{
        width: NODE_W, height: NODE_H, background: tpv.bg.container, borderRadius: 6,
        border: "1px solid " + (runBorder ?? (props.selected ? tpv.primary[600] : tpv.border)),
        boxShadow: props.selected ? "0 0 0 2px " + tpv.primary[200] : tpv.shadow.s1,
        opacity: n.disable ? 0.55 : 1, position: "relative", overflow: "visible",
        display: "flex", alignItems: "stretch", cursor: "grab",
      }}
    >
      <span style={{ width: 4, background: meta.color, borderRadius: "var(--tp-radius-lg) 0 0 var(--tp-radius-lg)", flex: "0 0 4px" }} />
      <div style={{ padding: "8px 12px", minWidth: 0, flex: 1 }}>
        <div className="tp-text-sm" style={{ color: "var(--tp-text-2)", display: "flex", gap: 6, alignItems: "center" }}>
          <span>{meta.label}</span>
          {n.disable && <span className="tp-text-xs" data-testid="node-disabled-tag" style={{ background: tpv.tag.default.bg, color: tpv.tag.default.fg, borderRadius: 4, padding: "0 4px" }}>已禁用</span>}
          {blocked && <span className="tp-text-xs" style={{ color: tpv.func.warning }}>保存会被拒（{BLOCKED_1B[n.kind]} 开放）</span>}
</div>
        <div className="tp-text-md" style={{ fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {n.name || n.key}
        </div>
        <div className="tp-text-xs" style={{ color: "var(--tp-text-3)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {/* 顶栏只有类型标签、没有 key——底行 key 必须留；名称与标题撞同时不再复读一遍 */}
          {n.kind === "api_case" && d.caseName != null && d.caseName === (n.name || n.key)
            ? n.key
            : summary + " · " + n.key}
        </div>
      </div>
      {d.bad && (
        <span className="tp-text-xs" data-testid="node-badge" title="本地校验问题，见底部问题面板" style={{ position: "absolute", top: -7, right: -7, width: 16, height: 16, borderRadius: "50%", background: "var(--tp-func-error)", color: "#fff", lineHeight: "16px", textAlign: "center" }}>!</span>
      )}
      {d.hasChildren && (
        <span className="tp-text-xs" data-testid={"node-collapse-" + n.key}
          onDoubleClick={(e) => e.stopPropagation()}
          onClick={(e) => { e.stopPropagation(); api.getState().toggleCollapsed(n.key); }}
          style={{
            position: "absolute", bottom: -10, left: "50%", transform: "translateX(-50%)",
            background: "var(--tp-bg-container)", border: "1px solid var(--tp-border)", borderRadius: 8,
            padding: "0 6px", cursor: "pointer", color: "var(--tp-text-2)", zIndex: 2,
          }}>
          {d.collapsed ? "+" : "−"}
        </span>
      )}
      <Handle type="target" position={Position.Top} style={{ opacity: 0, pointerEvents: "none" }} />
      <Handle type="source" position={Position.Bottom} style={{ opacity: 0, pointerEvents: "none" }} />
    </div>
  );
}
const StepFlowNode = memo(NodeInner);
const nodeTypes = { step: StepFlowNode };

/** 折叠容器时整个子树从画布隐藏（列表模式仍看全量；树是真数据，画布只是视图）。 */
function visiblePairs(nodes: StepNode[], collapsed: string[]): [StepNode, string | null][] {
  const out: [StepNode, string | null][] = [];
  const rec = (list: StepNode[], parent: string | null) => {
    for (const n of list) {
      out.push([n, parent]);
      if (collapsed.includes(n.key)) continue;
      rec(childrenOf(n), n.key);
    }
  };
  rec(nodes, null);
  return out;
}

function MoveIntoModal(props: { targetKey: string | null; onClose: () => void }) {
  const nodes = useSceneStore((s) => s.nodes);
  const moveInto = useSceneStore((s) => s.moveInto);
  if (!props.targetKey) return null;
  const containers: StepNode[] = [];
  const rec = (list: StepNode[]) => {
    for (const n of list) {
      if ((CONTAINER_KINDS as readonly string[]).includes(n.kind)) containers.push(n);
      rec(childrenOf(n));
    }
  };
  rec(nodes);
  const tryMove = (containerKey: string | null) => {
    const ok = moveInto(props.targetKey as string, containerKey);
    if (!ok) message.warning("这个移动被拒绝：目标必须是容器，且不能移进自己或自己的后代");
    props.onClose();
  };
  return (
    <Modal centered open data-testid="move-into-modal" title="移入容器" onCancel={props.onClose}
      footer={<Button onClick={props.onClose}>取消</Button>} width={420}>
      <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <Button data-testid="move-into-top" onClick={() => tryMove(null)}>移到顶层</Button>
        {containers.map((c) => (
          <Button key={c.key} data-testid={"move-into-" + c.key}
            onClick={() => tryMove(c.key)}>
            {c.name || labelOf(c.kind)}（{c.key}）
          </Button>
        ))}
      </div>
    </Modal>
  );
}

export default function Canvas() {
  const api = useSceneApi();
  const nodes = useSceneStore((s) => s.nodes);
  const layout = useSceneStore((s) => s.layout);
  const revision = useSceneStore((s) => s.revision);
  const collapsed = useSceneStore((s) => s.collapsed);
  const selectedKey = useSceneStore((s) => s.selectedKey);
  const cases = useSceneStore((s) => s.cases);
  const dropOn = useSceneStore((s) => s.dropOn);
  const select = useSceneStore((s) => s.select);
  const removeKey = useSceneStore((s) => s.removeKey);
  const duplicateKey = useSceneStore((s) => s.duplicateKey);
  const toggleDisableKey = useSceneStore((s) => s.toggleDisableKey);
  const setMulti = useSceneStore((s) => s.setMulti);
  const dirty = useSceneStore(selectDirty);
  const readOnly = useSceneStore((s) => s.readOnly);
  const projectId = useSceneStore((s) => s.projectId);
  // 小地图占右下角 180×120；小画布时是实打实的遮挡，给用户一个可记忆的开关（W2/W3）。
  const [miniMapOpen, setMiniMapOpen] = usePersistedUiState<boolean>(
    "canvas.miniMap", true, { projectId },
  );
  // 小地图/连线/圆点走 @xyflow 的 CSS 变量（它的 style.css 只读 --xy-* 一族，不读主题），
  // 在这里把 tp 的值喂进去；深色下库自带的 #fff 面板与浅灰节点在深画布上刺眼。
  const mode = useTheme((s) => s.mode);
  // zustand v5：选择器必须返回稳定引用，否则 useSyncExternalStore 判定快照不稳定 →
  // 无限重渲（React #185）。issue 合并放 useMemo，不在选择器里现算。
  const serverIssues = useSceneStore((s) => s.serverIssues);
  const issues = useMemo(() => mergeIssues(nodes, serverIssues), [nodes, serverIssues]);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [menu, setMenu] = useState<MenuState | null>(null);
  const [moveIntoTarget, setMoveIntoTarget] = useState<string | null>(null);
  // D547：拖到节点上半/下半时的「插前/插后」提示（画一条 2px 横线）；ref 让 drop 同帧能读。
  const [dropHint, setDropHint] = useState<{ key: string; position: "before" | "after" } | null>(null);
  const dropHintRef = useRef<{ key: string; position: "before" | "after" } | null>(null);
  // D547：哪条边的「+」菜单开着（只允许一个）。
  const [edgeMenu, setEdgeMenu] = useState<{ parentKey: string; childKey: string } | null>(null);

  const onMenu = useCallback((key: string, x: number, y: number) => {
    select(key);
    const host = wrapRef.current?.getBoundingClientRect();
    setMenu({ key, x: x - (host?.left ?? 0), y: y - (host?.top ?? 0) });
  }, [select]);

  const onDragPos = useCallback((key: string, pos: "before" | "after" | null) => {
    const cur = dropHintRef.current;
    if (pos === null) {
      if (!cur || cur.key !== key) return;
      dropHintRef.current = null;
      setDropHint(null);
      return;
    }
    if (cur && cur.key === key && cur.position === pos) return;
    dropHintRef.current = { key, position: pos };
    setDropHint({ key, position: pos });
  }, []);

  // D547：有落点提示时按「同级第 index 位」落（对照 MS before/after 两档）。
  // 返回 true 表示已接住（NodeInner 不再走旧 dropOn）；false 让旧口径兜底。
  const dropAt = useCallback((payload: { node?: string; kind?: string; ref?: string; name?: string }, targetKey: string): boolean => {
    const hint = dropHintRef.current;
    if (!hint || hint.key !== targetKey) return false;
    dropHintRef.current = null;
    setDropHint(null);
    const s = api.getState();
    if (s.readOnly) return false;
    const target = findByKey(s.nodes, targetKey);
    if (!target) return false;
    const parentKey = target[1];
    const parent = parentKey === null ? null : findByKey(s.nodes, parentKey)?.[0] ?? null;
    const siblings = parentKey === null ? s.nodes : childrenOf(parent ?? { key: "", kind: "group" });
    const idx = siblings.findIndex((x) => x.key === targetKey);
    if (idx < 0) return false;
    const at = hint.position === "before" ? idx : idx + 1;
    if (payload.node !== undefined) {
      if (payload.node === targetKey) return true;
      const from = siblings.findIndex((x) => x.key === payload.node);
      // moveNode 是先删后插：被拖节点本来在目标之前时，删掉它会让目标位左移一格。
      const dest = from >= 0 && from < at ? at - 1 : at;
      if (!s.moveNodeTo(payload.node, parentKey, dest)) {
        message.warning("这个移动被拒绝：不能移进自己或自己的后代，目标也得是容器");
      }
      return true;
    }
    if (payload.kind !== undefined) {
      const ok = s.addStepAt(payload.kind as Kind, parentKey, at, { ref: payload.ref, name: payload.name });
      if (!ok) message.warning("这个位置插不进去：目标容器没有可用的子节点位");
      return true;
    }
    return false;
  }, [api]);

  // 结构变化 → 重跑自动布局。节点位置由布局说了算（draggable=false，拖拽=结构操作），
  // 所以画布坐标永远是 autoLayout 的确定性输出，undo/redo 之后位置也自洽。
  useEffect(() => {
    let cancelled = false;
    void autoLayout(nodes).then((pos) => {
      if (cancelled) return;
      api.setState({ layout: pos });
    });
    return () => { cancelled = true; };
  }, [revision, nodes, api]);

  const badKeys = useMemo(() => new Set(issues.map((i) => i.node_key)), [issues]);
  const caseName = useMemo(() => {
    const m = new Map<string, string>();
    for (const c of cases) m.set(c.id, c.name);
    return m;
  }, [cases]);

  const rfNodes: Node[] = useMemo(() => {
    const pairs = visiblePairs(nodes, collapsed);
    return pairs.map(([n, parent]) => ({
      id: n.key,
      type: "step",
      position: layout[n.key] ?? { x: 0, y: 0 },
      // 尺寸必须自己声明：我们是受控 nodes + onNodesChange 空实现（结构改动只走树），
      // xyflow 测完尺寸只会把 dimensions change 交给我们（@xyflow/system:1916 →
      // react:3560），我们不落盘 → userNode 永远没有 measured。
      // 后果实测过：MiniMap 的 nodeHasDimensions（system:756）为假 → 小地图一个节点都不画
      // （修前 6 节点画布上 mmNodes=0，修后 6 个）。
      // 节点是定死的 NODE_W×NODE_H（NodeInner 的 style 同源），写出来与屏幕一致。
      width: NODE_W,
      height: NODE_H,
      selected: n.key === selectedKey,
      draggable: false, // 位置由布局说了算；HTML5 拖拽（移动节点）走 NodeInner
      hidden: !!parent && collapsed.includes(parent),
      data: {
        node: n,
        // 只读画布（报告详情）不跑本地校验：报告图是执行快照，红角标语义属于编辑器
        bad: readOnly ? false : badKeys.has(n.key) || (n.key !== "" && !isValidKey(n.key)),
        collapsed: collapsed.includes(n.key),
        hasChildren: childrenOf(n).length > 0,
        caseName: n.kind === "api_case" ? (caseName.get(n.ref ?? "") ?? null) : null,
        onMenu,
        readOnly,
        onDragPos: readOnly ? undefined : onDragPos,
        dropAt: readOnly ? undefined : dropAt,
      },
    }));
  }, [nodes, layout, collapsed, selectedKey, badKeys, caseName, onMenu, readOnly, onDragPos, dropAt]);

  const rfEdges: Edge[] = useMemo(() => {
    // 箭头必须拿具体色，不能给 var：@xyflow/system 的 getMarkerId（system/index.js:1519）
    // 把 marker 对象拼成**元素 id**（…&color=#5A646C&…），边再用 marker-end="url('#id')" 引它——
    // 那条通路上颜色是名字的一部分，不是可解析的绘制值（实测：var() 只会拼出一个含括号的怪 id）。
    // 线身 style.stroke 走 inline style，var() 其实解析（实测 computed 正常），但线身与箭头
    // 必须同一个色，所以两处一起按 mode 取具体值。浅色 text[4] 就是此前手抄的 #B4BBC2——
    // 浅色一像素不变，深色换成深底读得出的灰。
    const edgeColor = tokensFor(mode).text[4];
    const pairs = visiblePairs(nodes, collapsed);
    return pairs
      .filter(([, p]) => !!p)
      .map(([n, p]) => ({
        id: p + "->" + n.key, source: p as string, target: n.key,
        markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12, color: edgeColor },
        style: { stroke: edgeColor },
      }));
  }, [nodes, collapsed, mode]);

  // D547：每条「父→子」边中点摆一个「+」把手；位置按两端节点框中心的连线中点，
  // 与 xyflow 画出来的边同系（随 ViewportPortal 的缩放平移一起动）。
  const edgeAnchors = useMemo(() => {
    return visiblePairs(nodes, collapsed)
      .filter(([, p]) => !!p)
      .map(([n, p]) => {
        const pl = layout[p as string] ?? { x: 0, y: 0 };
        const cl = layout[n.key] ?? { x: 0, y: 0 };
        return {
          parentKey: p as string, childKey: n.key,
          x: (pl.x + NODE_W / 2 + cl.x + NODE_W / 2) / 2,
          y: (pl.y + NODE_H + cl.y) / 2,
        };
      });
  }, [nodes, collapsed, layout]);

  // D547：点「+」菜单里的类型 = 往父容器里、这个孩子之前插一步（if 走分支拼接序）。
  const edgeInsert = useCallback((kind: Kind, parentKey: string, childKey: string): boolean => {
    const s = api.getState();
    const parent = findByKey(s.nodes, parentKey)?.[0];
    if (!parent) return false;
    const ci = childrenOf(parent).findIndex((x) => x.key === childKey);
    if (ci < 0) return false;
    return s.addStepAt(kind, parentKey, ci);
  }, [api]);

  const menuItems = useMemo(() => {
    if (!menu) return [];
    const k = menu.key;
    return [
      { key: "ctx-rename", label: <span data-testid="ctx-rename">重命名</span>,
        onClick: () => {
          select(k);
          // 选中即打开属性面板；下一步聚焦名称输入（面板同帧渲染，宏任务里再找）
          setTimeout(() => (document.querySelector("[data-testid='prop-name']") as HTMLInputElement | null)?.focus(), 0);
        } },
      { key: "ctx-duplicate", label: <span data-testid="ctx-duplicate">复制</span>, onClick: () => duplicateKey(k) },
      { key: "ctx-disable", label: <span data-testid="ctx-disable">禁用/启用</span>, onClick: () => toggleDisableKey(k) },
      { key: "ctx-insert-after", label: <span data-testid="ctx-insert-after">插入到后…</span>,
        // W1：新 kind 也进「插入到后」菜单（容器 transaction/customize 与前后置 jdbc/jsr223）。
        children: INSERT_KINDS
          .map((kind) => ({
            key: "ins-" + kind, label: <span data-testid={"ctx-insert-" + kind}>{labelOf(kind)}</span>,
            onClick: () => api.getState().addStep(kind, k),
          })) },
      { key: "ctx-move-into", label: <span data-testid="ctx-move-into">移入容器…</span>, onClick: () => setMoveIntoTarget(k) },
      { type: "divider" as const },
      { key: "ctx-delete", danger: true, label: <span data-testid="ctx-delete">删除</span>, onClick: () => removeKey(k) },
    ];
  }, [menu, duplicateKey, toggleDisableKey, removeKey, select, api]);

  return (
    <div ref={wrapRef} data-testid="scene-canvas" style={{ position: "relative", width: "100%", height: "100%", background: "var(--tp-bg-layout)" }}>
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        nodeTypes={nodeTypes}
        onNodesChange={() => undefined}
        onEdgesChange={() => undefined}
        nodesConnectable={false}
        deleteKeyCode={null}
        elementsSelectable
        onNodeClick={(_, n) => select(n.id)}
        onPaneClick={() => { select(null); setMenu(null); }}
        onSelectionChange={({ nodes: sel }) => setMulti(sel.map((n) => n.id))}
        selectionKeyCode="Shift"
        minZoom={0.5}
        maxZoom={2.0}
        fitView
        proOptions={{ hideAttribution: true }}
        onDrop={(e) => {
          e.preventDefault();
          if (readOnly) return; // 只读画布不收拖拽载荷
          const payload = readDrop(e.dataTransfer);
          if (payload) dropOn(payload as never, null); // 落在空白画布 = 追加到顶层末尾
        }}
        onDragOver={(e) => { e.preventDefault(); }}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="var(--tp-border)" />
        {/* 小地图三个色不写就吃 @xyflow 的浅色默认（面板 #fff、节点 #e2e2e2、面纱 rgba(240,240,240,.6)），
            它不跟主题：深色画布右下角会挂一块 18.5:1 的白板。这三个 props 落进 --xy-minimap-*-props
            与节点 rect 的 style.fill，是 CSS 侧解析的，所以这里用 var 形式（会随主题切）。 */}
        {miniMapOpen && (
          <MiniMap pannable zoomable style={{ width: 180, height: 120 }}
            bgColor={tpv.bg.container} maskColor={tpv.mask} nodeColor={tpv.text[4]}
            onNodeClick={(_, n) => select(n.id)} />
        )}
        {/* D547：边中点「+」把手（hover 连线出 +，点它选类型直接插在这一步之前）+ 拖拽落点横线。
            放进 ViewportPortal = 与节点同一套画布坐标（随缩放平移）；只读画布不摆。 */}
        {!readOnly && (
          <ViewportPortal>
            {edgeAnchors.map(({ parentKey, childKey, x, y }) => (
              <Dropdown
                key={parentKey + ">" + childKey}
                open={edgeMenu?.parentKey === parentKey && edgeMenu?.childKey === childKey}
                onOpenChange={(o) => setEdgeMenu(o ? { parentKey, childKey } : null)}
                trigger={["click"]}
                menu={{
                  items: INSERT_KINDS.map((kind) => ({
                    key: kind,
                    label: <span data-testid={"edge-insert-" + kind}>{labelOf(kind)}</span>,
                    onClick: () => {
                      const ok = edgeInsert(kind, parentKey, childKey);
                      setEdgeMenu(null);
                      if (!ok) message.warning("这个位置插不进去：目标容器没有可用的子节点位");
                    },
                  })),
                }}
              >
                <button type="button" data-testid={"scene-edge-insert-" + parentKey + "->" + childKey}
                  aria-label="在这两步之间插入步骤" title="在这两步之间插入步骤"
                  style={{ position: "absolute", left: x, top: y, transform: "translate(-50%, -50%)",
                    width: 18, height: 18, padding: 0, lineHeight: "16px", borderRadius: "50%",
                    border: "1px solid var(--tp-primary)", background: "var(--tp-bg-container)",
                    color: "var(--tp-text-1)", cursor: "pointer", pointerEvents: "all", zIndex: 6 }}>
                  +
                </button>
              </Dropdown>
            ))}
            {dropHint && layout[dropHint.key] && (
              <div data-testid="scene-drop-line" data-position={dropHint.position}
                style={{ position: "absolute", left: layout[dropHint.key].x,
                  top: layout[dropHint.key].y + (dropHint.position === "before" ? -3 : NODE_H + 1),
                  width: NODE_W, height: 2, borderRadius: 2, background: tpv.primary[500],
                  pointerEvents: "none", zIndex: 6 }} />
            )}
          </ViewportPortal>
        )}
      </ReactFlow>
      <Button size="small" data-testid="canvas-minimap-toggle" type="text"
        title={miniMapOpen ? "收起小地图，画布更清爽" : "展开小地图"}
        onClick={() => setMiniMapOpen((v) => !v)}
        style={{ position: "absolute", top: 8, right: 8, zIndex: 4 }}>小地图</Button>
      {dirty && (
        <span className="tp-text-sm" data-testid="canvas-hint-dirty" style={{ position: "absolute", top: 8, left: 8, color: "var(--tp-text-3)", zIndex: 4 }}>
          有未保存修改（Ctrl+S 保存；Shift+框选多选后可成组）
        </span>
      )}
      <Dropdown open={!!menu} onOpenChange={(o) => { if (!o) setMenu(null); }}
        menu={{ items: menuItems, style: { minWidth: 168 } }}
        placement="bottomLeft" autoAdjustOverflow>
        <span style={{ position: "absolute", left: menu?.x ?? -999, top: menu?.y ?? -999, width: 1, height: 1 }} />
      </Dropdown>
      <GroupButton />
      <MoveIntoModal targetKey={moveIntoTarget} onClose={() => setMoveIntoTarget(null)} />
    </div>
  );
}

// D542：框选后的批量动作条。选中 ≥1 步即浮在画布左下角：计数 + 批量启用/停用/删除；
// 成组钮只在「≥2 且同一层」时追加（同层判据与 store.groupSelected 同一套，见下）。
// 批量动作走 store.applyToSelected——对每个选中 key 折叠纯变换、只压一次撤销。
function GroupButton() {
  const nodes = useSceneStore((s) => s.nodes);
  const readOnly = useSceneStore((s) => s.readOnly);
  const selectedKeys = useSceneStore((s) => s.selectedKeys);
  const groupSelected = useSceneStore((s) => s.groupSelected);
  const applyToSelected = useSceneStore((s) => s.applyToSelected);
  // 只读画布不给结构编辑入口（D47 隐藏派）：拖放与右键菜单都闸了，这条以前漏着。
  // 「批量」语义＝至少选中两步；单选走右键菜单即可，不必浮条。
  if (readOnly || selectedKeys.length < 2) return null;
  const canGroup = selectedKeys.length >= 2 && sameLevelSelection(nodes, selectedKeys);
  const barStyle: React.CSSProperties = {
    position: "absolute", bottom: 12, left: 12, zIndex: 5,
    display: "flex", alignItems: "center", gap: 8,
  };
  return (
    <div data-testid="canvas-batch-bar" style={barStyle}>
      <span className="tp-text-sm" style={{ color: tpv.text[3] }}>
        已选 {selectedKeys.length} 步
      </span>
      <Space size={4}>
        <Button size="small" data-testid="canvas-batch-enable"
          onClick={() => applyToSelected((ns, k) => setDisable(ns, k, false))}>
          批量启用
        </Button>
        <Button size="small" data-testid="canvas-batch-disable"
          onClick={() => applyToSelected((ns, k) => setDisable(ns, k, true))}>
          批量停用
        </Button>
        <Popconfirm
          title="删除选中的步骤？"
          description={`将删除 ${selectedKeys.length} 个步骤，可用撤销恢复。`}
          okText="删除" cancelText="取消" okButtonProps={{ danger: true }}
          onConfirm={() => applyToSelected((ns, k) => remove(ns, k))}>
          <Button size="small" danger data-testid="canvas-batch-delete">批量删除</Button>
        </Popconfirm>
        {canGroup && (
          <Button size="small" type="primary" ghost data-testid="canvas-group"
            onClick={() => groupSelected()}>
            把选中的 {selectedKeys.length} 步成组
          </Button>
        )}
        {!canGroup && selectedKeys.length >= 2 && (
          <span className="tp-text-sm" data-testid="canvas-group-note" style={{ color: tpv.text[3] }}>
            选中的步骤不在同一层，成组只收同一层的步骤
          </span>
        )}
      </Space>
    </div>
  );
}

/** 与 store.groupSelected 的「同一个父」判据同一套算法：那里改判据，这里就得跟着改。 */
function sameLevelSelection(nodes: StepNode[], keys: string[]): boolean {
  const parent = new Map<string, string | null>();
  for (const [node, p] of walk(nodes)) parent.set(node.key, p);
  const ps = new Set(keys.map((k) => parent.get(k) ?? null));
  return ps.size === 1;
}
