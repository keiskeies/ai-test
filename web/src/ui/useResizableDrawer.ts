// 统一底部面板拖拽壳（W1）：三套调试面板此前逐字复制同一段 defaultHeight + 6px
// pointer-capture 把手，这里收成一份，并补上键盘调节（role=separator + ↑↓）与落盘。
// 语义：拖动当下更新高度（draft），pointerup / 键盘操作才写偏好（避免每帧写 localStorage）。
// 高度口径不变：默认 min(300, max(120, round(35vh)))，上限 round(45vh)。
import { useCallback, useMemo, useRef, useState, type HTMLAttributes } from "react";
import { tpv } from "../theme";
import { usePersistedUiState } from "./usePersistedUiState";

export const PANEL_MIN_H = 120;
export const PANEL_KEYBOARD_STEP = 16;

export function defaultPanelHeight(): number {
  return Math.min(300, Math.max(PANEL_MIN_H, Math.round(window.innerHeight * 0.35)));
}
export function maxPanelHeight(): number {
  return Math.round(window.innerHeight * 0.45);
}
function clampHeight(h: number): number {
  return Math.min(Math.max(maxPanelHeight(), PANEL_MIN_H), Math.max(PANEL_MIN_H, h));
}

export interface ResizableDrawerOptions {
  /** 偏好键（自动带 tp.ui.<project>. 前缀 + 版本）。 */
  storageKey: string;
  projectId?: string | null;
  /** 无障碍标签，默认「调整面板高度」。 */
  label?: string;
}

export interface ResizableDrawerHandleProps extends HTMLAttributes<HTMLDivElement> {
  role: "separator";
  tabIndex: 0;
}

export function useResizableDrawer(options: ResizableDrawerOptions) {
  const { storageKey, projectId, label = "调整面板高度" } = options;
  const [persisted, setPersisted] = usePersistedUiState<number>(
    storageKey, defaultPanelHeight, { projectId },
  );
  const [draft, setDraft] = useState<number | null>(null);
  const height = draft ?? persisted;
  const dragRef = useRef<{ startY: number; startH: number; lastY: number } | null>(null);

  const commit = useCallback((h: number) => {
    const next = clampHeight(h);
    setDraft(null);
    setPersisted(next);
  }, [setPersisted]);

  const handleProps = useMemo<ResizableDrawerHandleProps>(() => ({
    role: "separator",
    tabIndex: 0,
    "aria-label": label,
    "aria-orientation": "horizontal",
    "aria-valuemin": PANEL_MIN_H,
    "aria-valuemax": Math.max(maxPanelHeight(), PANEL_MIN_H),
    "aria-valuenow": height,
    onPointerDown: (e) => {
      dragRef.current = { startY: e.clientY, startH: height, lastY: e.clientY };
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e) => {
      const d = dragRef.current;
      if (!d) return;
      d.lastY = e.clientY;
      setDraft(clampHeight(d.startH + (d.startY - e.clientY)));
    },
    onPointerUp: () => {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      // 指针抬起才落盘；抬起后的 pointermove 不再改高（原三处的行为契约）。
      commit(d.startH + (d.startY - d.lastY));
    },
    onPointerCancel: () => { dragRef.current = null; setDraft(null); },
    onKeyDown: (e) => {
      let next: number | null = null;
      if (e.key === "ArrowUp") next = height + PANEL_KEYBOARD_STEP;
      else if (e.key === "ArrowDown") next = height - PANEL_KEYBOARD_STEP;
      else if (e.key === "Home") next = PANEL_MIN_H;
      else if (e.key === "End") next = maxPanelHeight();
      if (next === null) return;
      e.preventDefault();
      commit(next);
    },
  }), [height, label, commit]);

  return {
    height,
    minHeight: PANEL_MIN_H,
    maxHeight: Math.max(maxPanelHeight(), PANEL_MIN_H),
    handleProps,
    /** 视觉条 6px、热区 10px（手柄可点区 ≥8px）。 */
    handleStyle: {
      height: 10, cursor: "ns-resize", flexShrink: 0 as const,
      display: "flex", alignItems: "center" as const,
      background: "transparent", outline: "none",
    },
    handleBarStyle: { height: 6, width: "100%", background: tpv.bg.hover },
  };
}
