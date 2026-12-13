// UI 详情调试面板（T17，§11.4.12）：壳、截图、时间线、变量、断言卡与 ADB 面板共用
// ui/CaseDebugPanel.tsx；本文件只保留 UI 侧的文案/testid/环境徽标等差异配置。
// 诚实条款：蓝图说的「控制台输出」后端执行核没有采集（ui_core 不接 page.on("console")），
// 界面上不摆一个永远空的 Console 块——这里展示 vars 快照并写明白，差异记录上报。
import CaseDebugPanel, { type CaseDebugResult, type CaseDebugPanelConfig } from "./CaseDebugPanel";
import type { UiDebugResult } from "./debugRows";
import { Tag } from "antd";

const CONFIG: CaseDebugPanelConfig = {
  panelTestId: "ui-debug-panel",
  resizeTestId: "ui-debug-resize",
  badgeTestId: "ui-debug-badge",
  noteTestId: "ui-debug-note",
  closeTestId: "ui-debug-close",
  reportTestId: "ui-debug-report-link",
  varsTestId: "debug-vars",
  rowTestId: "debug-cmd-row",
  messageTestIdPrefix: "debug-cmd-message-",
  shotTestIdPrefix: "debug-shot-",
  label: "调试",
  timelineLabel: "命令时间线",
  runningText: "真浏览器正在跑（无头 Playwright 打靶场，一轮几秒到十几秒）……跑完这里会出逐命令明细。",
  emptyText: "点「调试」用真浏览器跑一遍",
  varsEmptyNote: "（没有存过变量；执行核不采集浏览器 console，命令回执与断言卡就是现场）",
  sticky: true,
  assertEnvName: undefined,
  cmdKind: "ui_case",
  storageKey: "debug-panel.ui",
};

export default function UiDebugPanel({ result, running, error, note, projectId, onClose }: {
  result: UiDebugResult | null;
  running: boolean;
  error: string | null;
  note: string | null;
  projectId: string;
  onClose: () => void;
}) {
  return (
    <CaseDebugPanel
      result={result as CaseDebugResult | null}
      running={running} error={error} note={note} projectId={projectId} onClose={onClose}
      config={{
        ...CONFIG,
        assertEnvName: result?.env_name ?? null,
        headerExtras: result?.env_name ? <Tag>{result.env_name}</Tag> : null,
      }}
    />
  );
}
