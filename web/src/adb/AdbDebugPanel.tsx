// ADB 详情调试面板（1D T9）：与 UI 面板共用 ui/CaseDebugPanel.tsx 的壳与内容，
// 本文件只保留 ADB 专属两枚徽标（mode / device）与 testid / 文案配置。
// mode 徽标：u2=控件树会话 / dump=轮询降级（「慢但判定同一份」，降级不可见=纪律 1 违例）；
// device 徽标：真跑在哪台设备（serial）。调试档占用 422 绝不排队，没有「排队中」半截态。
import { Tag } from "antd";
import CaseDebugPanel, { type CaseDebugResult, type CaseDebugPanelConfig } from "../ui/CaseDebugPanel";
import type { AdbDebugResult } from "../api/adbCase";

/** mode 徽标的三态措辞——「降级」要说人话，不写 u2/dump 生码糊弄。 */
export function modeBadge(mode: string | null | undefined): { text: string; color: string } | null {
  if (mode === "u2") return { text: "控件树会话 (u2)", color: "green" };
  if (mode === "dump") return { text: "降级：dump 轮询（慢但判定同一份）", color: "orange" };
  if (mode == null) return null;
  return { text: "模式 " + mode, color: "default" };
}

const CONFIG: CaseDebugPanelConfig = {
  panelTestId: "adb-debug-panel",
  resizeTestId: "adb-debug-resize",
  badgeTestId: "adb-debug-badge",
  noteTestId: "adb-debug-note",
  closeTestId: "adb-debug-close",
  reportTestId: "adb-debug-report-link",
  varsTestId: "adb-debug-vars",
  rowTestId: "adb-debug-step-row",
  messageTestIdPrefix: "adb-debug-step-message-",
  shotTestIdPrefix: "adb-debug-shot-",
  label: "调试",
  timelineLabel: "步骤时间线",
  runningText: "真设备正在跑（每步一条 adb/u2 指令，一轮几秒到几十秒）……跑完这里会出逐步明细。",
  emptyText: "点「调试」用空闲设备真跑一遍（占用会当场拒绝，不排队）",
  varsEmptyNote: "（没有存过变量；screenshot/record 的 save_var 与 extract_ui_text 的结果会落在这里）",
  headerPadding: "4px 12px",
  headerWrap: true,
  rowPadding: "3px 4px",
  spaceSize: 6,
  assertEnvName: null,
  cmdKind: "adb_case",
  storageKey: "debug-panel.adb",
};

export default function AdbDebugPanel({ result, running, error, note, projectId, onClose }: {
  result: AdbDebugResult | null;
  running: boolean;
  error: string | null;
  note: string | null;
  projectId: string;
  onClose: () => void;
}) {
  const mode = result ? modeBadge(result.mode) : null;
  return (
    <CaseDebugPanel
      result={result as CaseDebugResult | null}
      running={running} error={error} note={note} projectId={projectId} onClose={onClose}
      config={{
        ...CONFIG,
        headerExtras: (
          <>
            {result && !running && mode && (
              <Tag color={mode.color} data-testid="adb-debug-mode">{mode.text}</Tag>
            )}
            {result?.device && (
              <Tag data-testid="adb-debug-device">设备 {result.device}</Tag>
            )}
          </>
        ),
      }}
    />
  );
}
