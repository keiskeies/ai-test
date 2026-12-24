// D553：用例依赖图谱抽屉（对齐 MS RelationshipGraphDrawer 的「图谱视图」）。
//
// 数据就是详情页前后置卡那份 relations（前置 → 当前 → 后置 三层），不另起端点：
// 图谱是同一份关系的另一种画法，不是第二套真相。布局用 elkjs layered RIGHT，
// 失败回落「左中右三列纵排」——图谱是体验件，elk 挂了不能把抽屉拖白屏。
// 「导出图片」把当前 SVG 序列化落盘（downloadBlob 与导入错误报告共用一份手法）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Background, BackgroundVariant, Handle, MarkerType, Position, ReactFlow,
  type Edge, type Node, type NodeProps,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Button, Space, Typography, message } from "antd";
import ELK from "elkjs/lib/elk.bundled.js";
import ModalShell from "../../ui/ModalShell";
import EmptyState from "../../ui/EmptyState";
import { NodeIndexOutlined } from "../../ui/icons";
import { functionalApi, type CaseGraphOut, type CaseRelations } from "../../api/functional";
import { downloadBlob } from "../../api/ImportWizard";

const NODE_W = 200;
const NODE_H = 56;
const GAP_SIBLING = 40; // 同层横向距（喂 nodeNode）
const GAP_LAYER = 56;   // 层间纵向距（喂 nodeNodeBetweenLayers）

type GNode = { id: string; num: number; name: string; role: "pre" | "cur" | "post" | "batch" };

function buildGraph(rel: CaseRelations, caseId: string, caseName: string) {
  const nodes: GNode[] = [{ id: "cur", num: 0, name: caseName, role: "cur" }];
  const edges: { id: string; source: string; target: string }[] = [];
  rel.predecessors.forEach((x, i) => {
    nodes.push({ id: "pre-" + i, num: x.case.num, name: x.case.name, role: "pre" });
    edges.push({ id: "e-pre-" + i, source: "pre-" + i, target: "cur" });
  });
  rel.successors.forEach((x, i) => {
    nodes.push({ id: "post-" + i, num: x.case.num, name: x.case.name, role: "post" });
    edges.push({ id: "e-post-" + i, source: "cur", target: "post-" + i });
  });
  return { nodes, edges };
}

const elk = new ELK();

async function layoutGraph(nodes: GNode[], edges: { id: string; source: string; target: string }[]) {
  try {
    const g = await elk.layout({
      id: "root",
      algorithm: "layered",
      layoutOptions: {
        "elk.direction": "RIGHT",
        "elk.spacing.nodeNode": String(GAP_SIBLING),
        "elk.layered.spacing.nodeNodeBetweenLayers": String(GAP_LAYER),
      },
      children: nodes.map((n) => ({ id: n.id, width: NODE_W, height: NODE_H })),
      edges: edges.map((e) => ({ id: e.id, sources: [e.source], targets: [e.target] })),
    });
    const map: Record<string, { x: number; y: number }> = {};
    for (const c of g.children ?? []) map[c.id] = { x: Math.round(c.x ?? 0), y: Math.round(c.y ?? 0) };
    return map;
  } catch {
    // 保底：左中右三列纵排——不美观但绝不重叠。
    const map: Record<string, { x: number; y: number }> = {};
    const col = (role: GNode["role"]) =>
      (role === "batch" ? 1 : role === "pre" ? 0 : role === "cur" ? 1 : 2);
    const seq: Record<number, number> = { 0: 0, 1: 0, 2: 0 };
    for (const n of nodes) {
      const c = col(n.role);
      map[n.id] = { x: c * (NODE_W + GAP_LAYER), y: seq[c] * (NODE_H + GAP_SIBLING) };
      seq[c]++;
    }
    return map;
  }
}

const ROLE_META: Record<GNode["role"], { label: string; color: string }> = {
  pre: { label: "前置", color: "var(--tp-func-warning, #d48806)" },
  cur: { label: "当前", color: "var(--tp-primary-600, #1677ff)" },
  post: { label: "后置", color: "var(--tp-func-success, #389e0d)" },
  batch: { label: "所选", color: "var(--tp-primary-600, #1677ff)" },
};

function GraphNode(props: NodeProps) {
  const d = props.data as { node: GNode };
  const meta = ROLE_META[d.node.role];
  return (
    <div data-testid={"rg-node-" + d.node.id}
      style={{
        width: NODE_W, height: NODE_H, background: "var(--tp-bg-container)",
        // 6px 就是 --tp-radius-lg（styles.css:125）。写裸数字会撞 styleTokens 契约门，
        // 而那条门是对的：Token 改名或调值时，写死的地方不会跟着变。
        borderRadius: "var(--tp-radius-lg)",
        border: "1px solid " + (d.node.role === "cur" ? meta.color : "var(--tp-border)"),
        boxShadow: "var(--tp-shadow-s1)", display: "flex", alignItems: "stretch", position: "relative",
      }}>
      <span style={{ width: 4, background: meta.color, borderRadius: "var(--tp-radius-lg) 0 0 var(--tp-radius-lg)", flex: "0 0 4px" }} />
      <div style={{ padding: "6px 10px", minWidth: 0, flex: 1 }}>
        <div className="tp-text-xs" style={{ color: meta.color }}>
          {d.node.role === "batch" ? "用例"
            : d.node.role === "cur" ? "当前用例" : meta.label + "用例"}
        </div>
        <div className="tp-text-sm" style={{ fontWeight: 600, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
          {d.node.num ? d.node.num + " " : ""}{d.node.name}
        </div>
      </div>
      <Handle type="target" position={Position.Left} style={{ opacity: 0, pointerEvents: "none" }} />
      <Handle type="source" position={Position.Right} style={{ opacity: 0, pointerEvents: "none" }} />
    </div>
  );
}

const FlowNode = GraphNode;
const nodeTypes = { gnode: FlowNode };

export interface RelationGraphDrawerProps {
  open: boolean;
  projectId: string;
  caseId: string;
  caseName: string;
  /** 0125：批量依赖图——给多于 1 个 id 时走后端 /functional-cases/graph（含直连节点）。 */
  caseIds?: string[];
  onClose: () => void;
}

export default function RelationGraphDrawer({ open, projectId, caseId, caseName, caseIds, onClose }: RelationGraphDrawerProps) {
  const batchMode = (caseIds?.length ?? 0) > 1;
  const [rel, setRel] = useState<CaseRelations | null>(null);
  const [batch, setBatch] = useState<CaseGraphOut | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pos, setPos] = useState<Record<string, { x: number; y: number }>>({});
  const wrapRef = useRef<HTMLDivElement>(null);
  const batchKey = batchMode ? (caseIds ?? []).join(",") : "";

  const load = useCallback(async () => {
    setErr(null);
    try {
      if (batchMode) {
        setBatch(await functionalApi.caseGraph(projectId, caseIds ?? []));
      } else {
        setRel(await functionalApi.relations(projectId, caseId));
      }
    } catch { setErr("前后置关系没取到——不代表没有关系，重试本抽屉"); }
  }, [projectId, caseId, batchMode, batchKey]);

  useEffect(() => {
    if (!open) return;
    setRel(null); setBatch(null); setPos({});
    void load();
  }, [open, load]);

  const graph = useMemo(() => {
    if (batchMode) {
      if (!batch) return null;
      return {
        nodes: batch.nodes.map((n): GNode => ({
          id: n.id, num: n.num, name: n.name, role: "batch",
        })),
        edges: batch.edges.map((e, i) => ({
          id: `e-batch-${i}`, source: e.source, target: e.target,
        })),
      };
    }
    return rel ? buildGraph(rel, caseId, caseName) : null;
  }, [batchMode, batch, rel, caseId, caseName]);

  useEffect(() => {
    if (!graph) return;
    void layoutGraph(graph.nodes, graph.edges).then(setPos);
  }, [graph]);

  const rfNodes: Node[] = useMemo(() => (graph?.nodes ?? []).map((n) => ({
    id: n.id, type: "gnode", position: pos[n.id] ?? { x: 0, y: 0 },
    width: NODE_W, height: NODE_H, data: { node: n },
  })), [graph, pos]);

  const rfEdges: Edge[] = useMemo(() => (graph?.edges ?? []).map((e) => ({
    id: e.id, source: e.source, target: e.target,
    markerEnd: { type: MarkerType.ArrowClosed, width: 12, height: 12, color: "#8c8c8c" },
    style: { stroke: "#8c8c8c" },
  })), [graph]);

  async function exportImage(): Promise<void> {
    const svg = wrapRef.current?.querySelector("svg") as SVGSVGElement | null;
    if (!svg) { message.warning("图谱还没画出来，稍后再试"); return; }
    const clone = svg.cloneNode(true) as SVGSVGElement;
    clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
    const xml = new XMLSerializer().serializeToString(clone);
    downloadBlob(new Blob([xml], { type: "image/svg+xml;charset=utf-8" }), `依赖图谱-${caseName || caseId}.svg`);
  }

  const empty = graph !== null && graph.edges.length === 0
    && (batchMode ? graph.nodes.length === 0 : (rel?.predecessors.length === 0 && rel?.successors.length === 0));
  const loading = batchMode ? batch === null : rel === null;

  return (
    <ModalShell open={open} size="xl" title="依赖图谱" data-testid="rg-drawer"
      desc="前置 → 当前 → 后置 的依赖关系图；数据与「前后置用例」卡同源。"
      onCancel={onClose}
      footer={<>
        <Button data-testid="rg-cancel" onClick={onClose}>关闭</Button>
        <Button type="primary" data-testid="rg-export" icon={<NodeIndexOutlined />} onClick={() => void exportImage()}>
          导出图片
        </Button>
      </>}>
      <div ref={wrapRef} data-testid="rg-canvas" style={{ width: "100%", height: 460,
        background: "var(--tp-bg-layout)", borderRadius: "var(--tp-radius-lg)" }}>
        {err ? (
          // D417：错误态空态自带「重试」把手，本就不在「无把手」之列；写明理由免误读。
          <EmptyState variant="error" testId="rg-error" title={err}
            primary={<Button size="small" onClick={() => void load()}>重试</Button>} />
        ) : loading ? (
          <div data-testid="rg-loading" style={{ padding: 24, color: "var(--tp-text-3)" }}>图谱加载中…</div>
        ) : empty ? (
          // D417：图谱是「前后置关系」的另一种画法；空态不另摆「去加关系」的假门——
          // 加关系的真入口在同一详情页的「前后置用例」卡里，这里只如实说明数据从哪来。
          <EmptyState testId="rg-empty" title={batchMode ? "所选用例之间没有依赖关系" : "当前没有前后置关系"}
            desc="图谱画的是前置 → 当前 → 后置 的依赖关系；没有关系时这张图就是空的。" />
        ) : (
          <ReactFlow
            nodes={rfNodes} edges={rfEdges} nodeTypes={nodeTypes}
            onNodesChange={() => undefined} onEdgesChange={() => undefined}
            nodesConnectable={false} deleteKeyCode={null} elementsSelectable={false}
            minZoom={0.4} maxZoom={2} fitView proOptions={{ hideAttribution: true }}>
            <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="var(--tp-border)" />
          </ReactFlow>
        )}
      </div>
      {graph && !empty && (
        <Space size={16} style={{ marginTop: 8 }}>
          <Typography.Text type="secondary" className="tp-text-sm">图例：</Typography.Text>
          {batchMode ? (
            <>
              <Typography.Text className="tp-text-sm">用例 {graph.nodes.length}</Typography.Text>
              <Typography.Text className="tp-text-sm">依赖 {graph.edges.length}</Typography.Text>
            </>
          ) : (
            <>
              <Typography.Text className="tp-text-sm">前置 {rel?.predecessors.length ?? 0}</Typography.Text>
              <Typography.Text className="tp-text-sm">后置 {rel?.successors.length ?? 0}</Typography.Text>
            </>
          )}
        </Space>
      )}
    </ModalShell>
  );
}