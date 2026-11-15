// 场景编辑器（T19，§11.4.9/§11.7.3 三栏工作台）：
// 顶栏（返回/名称/模式/环境/撤销/保存⌘S/调试/执行）+ 左资产树 240 + 画布 flex +
// 右属性面板 360 + 底部问题面板。zustand store 是 graph 的单一真相。
// 诚实条款：调试/执行指向 T11 的 scenario_run/scenario_debug 端点（尚未合并）→
// 置灰 + title 点名，不造假执行；列表模式这里只给只读预览（拖拽排序/嵌套编辑归 T20）。
import { useEffect, useState } from "react";
import { useBlocker, useNavigate, useParams } from "react-router-dom";
import {
  Alert, Button, Modal, Select, Space, Spin, Tooltip, Typography, message,
} from "antd";
import {
  ArrowLeftOutlined, RedoOutlined, SaveOutlined, UndoOutlined,
} from "@ant-design/icons";
import ProjectGate from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import AssetTree from "./AssetTree";
import Canvas from "./Canvas";
import ConflictModal from "./ConflictModal";
import IssuePanel from "./IssuePanel";
import PropsPanel from "./PropsPanel";
import { canRedo, canUndo, childrenOf } from "./graphOps";
import { kindMeta, type StepNode } from "./stepTypes";
import { selectDirty, useSceneStore } from "./store";

function isTypingTarget(t: EventTarget | null): boolean {
  const el = t as HTMLElement | null;
  if (!el || !el.closest) return false;
  return !!el.closest("input, textarea, select, .monaco-editor, [contenteditable='true']");
}

function Editor() {
  const { id } = useParams();
  const nav = useNavigate();
  const { project } = useAuth();
  const pid = project!.id;
  const loading = useSceneStore((s) => s.loading);
  const scenario = useSceneStore((s) => s.scenario);
  const load = useSceneStore((s) => s.load);
  const dirty = useSceneStore(selectDirty);
  const undo = useSceneStore((s) => s.undo);
  const mode = useSceneStore((s) => s.mode);
  const setMode = useSceneStore((s) => s.setMode);
  const envs = useSceneStore((s) => s.envs);
  const envId = useSceneStore((s) => s.envId);
  const setEnvId = useSceneStore((s) => s.setEnvId);
  const doUndo = useSceneStore((s) => s.doUndo);
  const doRedo = useSceneStore((s) => s.doRedo);
  const [leaveOpen, setLeaveOpen] = useState(false);

  useEffect(() => {
    if (id) void load(pid, id).catch(() => message.error("场景加载失败：可能已被回收或删除"));
  }, [pid, id, load]);

  // 未保存离开拦截：data router 的 useBlocker（app.tsx 用 createHashRouter 挂路由）。
  // 早先用「hashchange 拨回去」的做法输给 react-router 自己的 hash 监听（它先注册、
  // 先把页面卸载了），useBlocker 是唯一既拦 <Link>/nav() 也拦浏览器后退的正解。
  const blocker = useBlocker(({ currentLocation, nextLocation }) =>
    dirty && currentLocation.pathname !== nextLocation.pathname);
  useEffect(() => { setLeaveOpen(blocker.state === "blocked"); }, [blocker.state]);

  // 关标签页/刷新：浏览器级确认（内容浏览器自绘，非应用弹窗）
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (selectDirty(useSceneStore.getState())) { e.preventDefault(); e.returnValue = ""; }
    };
    window.addEventListener("beforeunload", onUnload);
    return () => window.removeEventListener("beforeunload", onUnload);
  }, []);

  // 快捷键：⌘S 保存 / ⌘Z 撤销 / ⌘⇧Z、⌘Y 重做。输入控件与 Monaco 里的按键不劫持。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || isTypingTarget(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "s") { e.preventDefault(); void useSceneStore.getState().save(); }
      else if (k === "z" && !e.shiftKey) { e.preventDefault(); doUndo(); }
      else if ((k === "z" && e.shiftKey) || k === "y") { e.preventDefault(); doRedo(); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [doUndo, doRedo]);

  if (loading || !scenario) {
    return <Spin style={{ display: "block", margin: "20vh auto" }} data-testid="scene-editor-loading" />;
  }

  return (
    <div data-testid="page-scene-editor" style={{ display: "flex", flexDirection: "column", height: "calc(100vh - 104px)", minHeight: 560 }}>
      <Space style={{ marginBottom: 8 }} wrap>
        <Button data-testid="scene-back" icon={<ArrowLeftOutlined />}
          onClick={() => nav("/scene")}>返回</Button>
        <Typography.Text strong style={{ fontSize: 15 }}>{scenario.name}</Typography.Text>
        <Typography.Text type="secondary" style={{ fontSize: 12 }}>v{scenario.version}</Typography.Text>
        {dirty && <span data-testid="scene-dirty-dot" title="有未保存修改" style={{
          display: "inline-block", width: 8, height: 8, borderRadius: "50%", background: "#D48806",
        }} />}
        <Space size={0} style={{ border: "1px solid #E2E6E9", borderRadius: 6, overflow: "hidden" }}>
          <Button data-testid="scene-mode-canvas" size="small"
            type={mode === "canvas" ? "primary" : "text"}
            onClick={() => setMode("canvas")}>画布</Button>
          <Button data-testid="scene-mode-list" size="small"
            type={mode === "list" ? "primary" : "text"}
            onClick={() => setMode("list")}>列表</Button>
        </Space>
        <Select data-testid="scene-env" allowClear style={{ minWidth: 140 }}
          placeholder={envs.length ? "环境" : "还没有环境"}
          value={envId ?? undefined}
          options={envs.map((e) => ({ value: e.id, label: e.name }))}
          onChange={(v) => setEnvId(v ?? null)} />
        <Tooltip title="撤销（Ctrl+Z）">
          <Button data-testid="scene-undo" icon={<UndoOutlined />} disabled={!canUndo(undo)}
            onClick={doUndo} />
        </Tooltip>
        <Tooltip title="重做（Ctrl+Shift+Z）">
          <Button data-testid="scene-redo" icon={<RedoOutlined />} disabled={!canRedo(undo)}
            onClick={doRedo} />
        </Tooltip>
        <Button type="primary" data-testid="scene-save" icon={<SaveOutlined />}
          onClick={() => void useSceneStore.getState().save()}>
          保存 (Ctrl+S)
        </Button>
        {/* T11 的 scenario_debug / scenario_run 尚未合并：置灰点名，不做假执行 */}
        <Button data-testid="scene-debug"
          title="调试（草稿运行）随 T11 执行/调试端点开放"
          disabled>调试</Button>
        <Button data-testid="scene-run"
          title="执行随 T11 执行/调试端点开放"
          disabled>执行</Button>
      </Space>
      <div style={{ display: "flex", gap: 8, flex: 1, minHeight: 0 }}>
        <div style={{ width: 240, flex: "0 0 240px", background: "#fff", border: "1px solid #EBEEF0", borderRadius: 8, overflow: "hidden" }}>
          <AssetTree />
        </div>
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", border: "1px solid #EBEEF0", borderRadius: 8, overflow: "hidden" }}>
          <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
            {mode === "canvas"
              ? <Canvas />
              : <ListPreview />}
          </div>
          <IssuePanel />
        </div>
        <div style={{ width: 360, flex: "0 0 360px", background: "#fff", border: "1px solid #EBEEF0", borderRadius: 8, overflow: "hidden" }}>
          <PropsPanel />
        </div>
      </div>
      <ConflictModal />
      <Modal open={leaveOpen} data-testid="leave-guard-modal" title="有未保存的修改"
        okText="放弃修改并离开" okButtonProps={{ danger: true, "data-testid": "leave-go" }}
        cancelText="留下继续编辑" cancelButtonProps={{ "data-testid": "leave-stay" }}
        onOk={() => blocker.state === "blocked" && blocker.proceed()}
        onCancel={() => blocker.state === "blocked" && blocker.reset()}>
        <Alert type="warning" showIcon message="现在离开会丢掉未保存的画布改动（Ctrl+S 可保存）。" />
      </Modal>
    </div>
  );
}

/** 列表模式只读预览：与画布同一 graph 同一时刻（T20 会替换成可拖拽的完整 ListMode）。 */
function ListPreview() {
  const nodes = useSceneStore((s) => s.nodes);
  const select = useSceneStore((s) => s.select);
  const selectedKey = useSceneStore((s) => s.selectedKey);
  const rows: { node: StepNode; no: string }[] = [];
  const rec = (list: StepNode[], prefix: string) => {
    list.forEach((n, i) => {
      const no = prefix ? prefix + "." + (i + 1) : String(i + 1);
      rows.push({ node: n, no });
      rec(childrenOf(n), no);
    });
  };
  rec(nodes, "");
  if (rows.length === 0) {
    return <Typography.Text type="secondary" style={{ padding: 16 }}>
      还没有步骤。切回画布，从左侧把用例或逻辑控件拖进来。
    </Typography.Text>;
  }
  return (
    <div data-testid="scene-list-mode" style={{ height: "100%", overflow: "auto", background: "#fff", padding: "4px 0" }}>
      {rows.map(({ node, no }) => {
        const meta = kindMeta(node.kind);
        return (
          <div key={node.key} data-testid="scene-list-row"
            onClick={() => select(node.key)}
            style={{
              display: "flex", gap: 8, alignItems: "center", padding: "4px 12px", cursor: "pointer",
              background: node.key === selectedKey ? "#EAF6F1" : undefined,
            }}>
            <span style={{ width: 40, color: "#8A949E", fontSize: 12 }}>{no}</span>
            <span style={{ width: 4, alignSelf: "stretch", background: meta.color, borderRadius: 2 }} />
            <span style={{ fontSize: 12, color: "#5F6B76", width: 72 }}>{meta.label}</span>
            <span style={{ fontSize: 13, fontWeight: 600 }}>{node.name || node.key}</span>
            <span style={{ fontSize: 11, color: "#8A949E" }}>{node.key}</span>
            {node.disable && <span style={{ fontSize: 11, color: "#8B8E94" }}>已禁用</span>}
          </div>
        );
      })}
      <Typography.Paragraph type="secondary" style={{ fontSize: 12, padding: "8px 12px" }}>
        只读预览；拖拽排序、嵌套与行操作随 T20 列表模式交付。
      </Typography.Paragraph>
    </div>
  );
}

export default function SceneEditorPage() {
  const { project } = useAuth();
  return (
    <div>
      <ProjectGate>{project ? <Editor /> : null}</ProjectGate>
    </div>
  );
}
