// 场景编辑器（T19，§11.4.9/§11.7.3 三栏工作台）：
// 顶栏（返回/名称/模式/环境/撤销/保存⌘S/调试/执行/取消）+ 左资产树 240 + 画布 flex +
// 右属性面板 360 + 底部问题面板 + 底部运行抽屉。zustand store 是 graph 的单一真相。
// 诚实条款：调试跑未保存草稿（scenario_debug）；执行跑库里已保存的图——有未保存
// 修改先保存，保存不成就停下（不拿草稿演执行，T21）。列表模式（T20）与画布共用同一 store。
import { useEffect, useState } from "react";
import { useBlocker, useNavigate, useParams } from "react-router-dom";
import {
  Alert, Button, Modal, Select, Space, Spin, Tooltip, Typography, message,
} from "antd";
import {
  ArrowLeftOutlined, BugOutlined, RedoOutlined, SaveOutlined, StopOutlined, UndoOutlined,
} from "@ant-design/icons";
import ProjectGate from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import AssetTree from "./AssetTree";
import Canvas from "./Canvas";
import ConflictModal from "./ConflictModal";
import DebugDrawer, { startRun } from "./DebugDrawer";
import { sceneApi } from "../api/scene";
import IssuePanel from "./IssuePanel";
import ListMode from "./ListMode";
import PropsPanel from "./PropsPanel";
import { canRedo, canUndo } from "./graphOps";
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
  const runPhase = useSceneStore((s) => s.run.phase);
  const cancelRequested = useSceneStore((s) => s.run.cancelRequested);
  const [leaveOpen, setLeaveOpen] = useState(false);

  // 取消（T21）：run_cancel 在步骤边界生效；409 already_finished（已终态）如实展示。
  const cancelRun = async () => {
    const s = useSceneStore.getState();
    if (!s.run.runId) return;
    s.markCancelRequested();
    try {
      await sceneApi.cancelRun(s.run.runId, { project_id: s.projectId });
    } catch (e) {
      message.error(e instanceof Error ? e.message : "取消请求没有送达");
    }
  };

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
        {/* 调试：跑当前未保存草稿（T20，scenario_debug） */}
        <Button data-testid="scene-debug" icon={<BugOutlined />}
          title="调试当前未保存草稿（不保存也能跑）"
          onClick={() => void startRun("debug")}>调试</Button>
        {/* 执行：跑库里已保存的场景（T21）；有未保存修改先保存，保存不成不跑草稿 */}
        <Button data-testid="scene-run"
          title={dirty ? "执行跑已保存的场景：先保存（Ctrl+S）" : "执行已保存的场景（实时进度见运行抽屉）"}
          disabled={runPhase === "running" || runPhase === "starting"}
          onClick={() => void startRun("manual")}>执行</Button>
        {runPhase === "running" && (
          <Button data-testid="scene-cancel-run" icon={<StopOutlined />} danger
            title="取消执行（在步骤边界生效，不强杀进行中的请求）"
            disabled={cancelRequested}
            onClick={() => void cancelRun()}>
            {cancelRequested ? "取消中…" : "取消"}
          </Button>
        )}
      </Space>
      <div style={{ display: "flex", gap: 8, flex: 1, minHeight: 0 }}>
        <div style={{ width: 240, flex: "0 0 240px", background: "#fff", border: "1px solid #EBEEF0", borderRadius: 8, overflow: "hidden" }}>
          <AssetTree />
        </div>
        <div style={{ flex: 1, minWidth: 0, display: "flex", flexDirection: "column", border: "1px solid #EBEEF0", borderRadius: 8, overflow: "hidden" }}>
          <div style={{ flex: 1, minHeight: 0, position: "relative" }}>
            {mode === "canvas"
              ? <Canvas />
              : <ListMode />}
          </div>
          <IssuePanel />
        </div>
        <div style={{ width: 360, flex: "0 0 360px", background: "#fff", border: "1px solid #EBEEF0", borderRadius: 8, overflow: "hidden" }}>
          <PropsPanel />
        </div>
      </div>
      <DebugDrawer />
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

/** 列表模式只读预览已由 T20 的 ListMode（可拖拽/勾选/剪贴板）替换，见 ListMode.tsx。 */
export default function SceneEditorPage() {
  const { project } = useAuth();
  return (
    <div>
      <ProjectGate>{project ? <Editor /> : null}</ProjectGate>
    </div>
  );
}
