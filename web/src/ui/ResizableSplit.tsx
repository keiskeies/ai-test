// 可拖拽左右分栏（D720）：功能用例详情等「内容 + 属性」两栏共用一个滚动轴时的唯一拆栏壳。
// 语义与 useResizableDrawer 同款：拖动当下只改 draft，pointerup / 键盘操作才写偏好；
// 偏好走 usePersistedUiState（tp.ui.<project>.<key>，v1），拖动中不落盘。
// 结构上只在左右槽之间插一个 10px 热区（可视条 6px，与底部面板同尺寸口径），
// 不碰外面 ScrollArea 的滚动轴：两栏仍然共用同一条纵向滚动，分栏壳自己不自带滚动。
import { useCallback, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { tpv } from "../theme";
import { usePersistedUiState } from "./usePersistedUiState";

/** 左栏占分栏壳宽度的百分比上下限：任一侧都不许被拖没（20% 仍可读，80% 不会挤爆侧栏）。 */
export const SPLIT_MIN_PERCENT = 20;
export const SPLIT_MAX_PERCENT = 80;
/** 默认 50/50：两栏信息量对等时的中性起点。 */
export const SPLIT_DEFAULT_PERCENT = 50;
/** 键盘单步 5%，与系统 ResizeHandle 的十步到边走一档（20→80 需 12 步，可精细调）。 */
export const SPLIT_KEYBOARD_STEP = 5;
/** 手柄热区 10px（可视条 6px，同底部面板；可点区 ≥8px）。 */
export const SPLIT_HANDLE_SIZE = 10;
const SPLIT_HANDLE_BAR_SIZE = 6;

export function clampSplitPercent(value: number): number {
  if (!Number.isFinite(value)) return SPLIT_DEFAULT_PERCENT;
  return Math.min(SPLIT_MAX_PERCENT, Math.max(SPLIT_MIN_PERCENT, Math.round(value * 10) / 10));
}

export interface ResizableSplitOptions {
  /** 偏好键（自动带 tp.ui.<project>. 前缀 + 版本）。 */
  storageKey: string;
  projectId?: string | null;
  /** 无障碍标签，默认「调整左右栏宽度」。 */
  label?: string;
  /** 默认左栏百分比，默认 50。 */
  defaultPercent?: number;
}

export interface ResizableSplitHandleProps extends HTMLAttributes<HTMLDivElement> {
  role: "separator";
  tabIndex: 0;
}

export function useResizableSplit(options: ResizableSplitOptions) {
  const {
    storageKey, projectId, label = "调整左右栏宽度",
    defaultPercent = SPLIT_DEFAULT_PERCENT,
  } = options;
  const fallback = clampSplitPercent(defaultPercent);
  const [persisted, setPersisted] = usePersistedUiState<number>(
    storageKey, fallback, { projectId },
  );
  const [draft, setDraft] = useState<number | null>(null);
  const percent = draft ?? clampSplitPercent(persisted);
  const containerRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ startX: number; startPercent: number; width: number; lastX: number } | null>(null);

  const commit = useCallback((next: number) => {
    setDraft(null);
    setPersisted(clampSplitPercent(next));
  }, [setPersisted]);

  const handleProps = useMemo<ResizableSplitHandleProps>(() => ({
    role: "separator",
    tabIndex: 0,
    "aria-label": label,
    "aria-orientation": "vertical",
    "aria-valuemin": SPLIT_MIN_PERCENT,
    "aria-valuemax": SPLIT_MAX_PERCENT,
    "aria-valuenow": Math.round(percent),
    "aria-valuetext": `${Math.round(percent)}%`,
    onPointerDown: (e) => {
      const width = containerRef.current?.getBoundingClientRect().width ?? 0;
      if (!(width > 0)) return; // jsdom / 尚未布局：拿不到宽度就宁可不启动拖拽，免得算出 NaN
      dragRef.current = { startX: e.clientX, startPercent: percent, width, lastX: e.clientX };
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e) => {
      const d = dragRef.current;
      if (!d) return;
      d.lastX = e.clientX;
      setDraft(clampSplitPercent(d.startPercent + ((e.clientX - d.startX) / d.width) * 100));
    },
    onPointerUp: (e) => {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      const x = typeof e.clientX === "number" ? e.clientX : d.lastX;
      commit(d.startPercent + ((x - d.startX) / d.width) * 100);
    },
    onPointerCancel: () => { dragRef.current = null; setDraft(null); },
    onDoubleClick: () => { commit(fallback); },
    onKeyDown: (e) => {
      let next: number | null = null;
      if (e.key === "ArrowLeft") next = percent - SPLIT_KEYBOARD_STEP;
      else if (e.key === "ArrowRight") next = percent + SPLIT_KEYBOARD_STEP;
      else if (e.key === "Home") next = SPLIT_MIN_PERCENT;
      else if (e.key === "End") next = SPLIT_MAX_PERCENT;
      if (next === null) return;
      e.preventDefault();
      commit(next);
    },
  }), [percent, label, commit, fallback]);

  return { percent, containerRef, handleProps };
}

export interface ResizableSplitProps {
  left: ReactNode;
  right: ReactNode;
  /** 偏好键（自动带 tp.ui.<project>. 前缀 + 版本）。 */
  storageKey: string;
  projectId?: string | null;
  defaultPercent?: number;
  label?: string;
  testId?: string;
  handleTestId?: string;
  className?: string;
  style?: CSSProperties;
}

export default function ResizableSplit({
  left, right, storageKey, projectId, defaultPercent, label,
  testId = "resizable-split", handleTestId = "resizable-split-handle", className, style,
}: ResizableSplitProps) {
  const { percent, containerRef, handleProps } = useResizableSplit({
    storageKey, projectId, defaultPercent, label,
  });
  const handleStyle: CSSProperties = {
    flex: `0 0 ${SPLIT_HANDLE_SIZE}px`, alignSelf: "stretch", cursor: "col-resize",
    display: "flex", alignItems: "center", justifyContent: "center",
    background: "transparent", outline: "none", touchAction: "none",
    borderRadius: "var(--tp-radius-sm)",
  };
  const barStyle: CSSProperties = {
    width: SPLIT_HANDLE_BAR_SIZE, height: "100%", background: tpv.borderStrong,
    borderRadius: "var(--tp-radius-sm)",
  };
  return (
    <div ref={containerRef} data-testid={testId} className={className}
      style={{ display: "flex", gap: 0, alignItems: "stretch", minWidth: 0, position: "relative", ...style }}>
      <div style={{ flex: `0 0 ${percent}%`, minWidth: 0, boxSizing: "border-box" }}>{left}</div>
      <div data-testid={handleTestId} {...handleProps} style={handleStyle}>
        <div aria-hidden="true" style={barStyle} />
      </div>
      <div style={{ flex: "1 1 0", minWidth: 0 }}>{right}</div>
    </div>
  );
}
