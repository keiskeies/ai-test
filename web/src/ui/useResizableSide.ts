// D1670：主从两栏左树 / 系统设置左栏共用的「px 可拖拽左栏」原语。
// 与 ResizableSplit（百分比、用于内容 + 属性双栏）分工：这里管的是导航树恒 288 / 设置栏恒 300
// 这种**定宽左栏**——拖出来记的是 px 绝对值（换视口时树列不被百分比放大到 600+）。
// 语义同 useResizableSplit：拖动当下只改 draft，pointerup / 键盘才落盘；偏好走
// usePersistedUiState（tp.ui.<project>.<key>，v1），拖动中不写盘；pointercancel 丢弃草稿。
import { useCallback, useEffect, useMemo, useRef, useState, type HTMLAttributes } from "react";
import { usePersistedUiState } from "./usePersistedUiState";

// 下限 200：树节点「模块名 + 计数 + 展开箭头」一排，200 时文字区约 140px，4 个汉字的模块名仍不省略；
// 比原 288 窄 88px 才刚够读，再窄就该用窄屏抽屉了。
export const SIDE_MIN_WIDTH = 200;
// 上限 480：与 api.tsx D816 的 API_SIDE_W_MAX 同一把尺——1440 展开态主从行 1354，
// 480 + 16 列距后右表还剩 858，宽表仍可读；480 以上右表会被挤到横向滚动。
export const SIDE_MAX_WIDTH = 480;
// 键盘一步 16px：与 api.tsx D816 的 ←/→ 步进一致（约一个汉字字宽的 1.1 倍，可细调）。
export const SIDE_KEYBOARD_STEP = 16;

export function clampSideWidth(value: number, min = SIDE_MIN_WIDTH, max = SIDE_MAX_WIDTH): number {
  // 坏档（NaN/Infinity）回下限：调用方可以继续拖，不会把左栏压成 0 或 NaNpx。
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.round(value)));
}

export interface UseResizableSideOptions {
  /** 偏好键（自动带 tp.ui.<project>. 前缀 + 版本）。 */
  storageKey: string;
  /** 未拖过时的默认宽（MasterDetail 288 = metrics.asideW；SettingsShell 300 = MS 左栏实测宽）。 */
  defaultWidth: number;
  minWidth?: number;
  maxWidth?: number;
  projectId?: string | null;
  /** 无障碍标签，默认「调整左栏宽度」。 */
  label?: string;
  /** 窄屏抽屉态等不启用拖拽时传 false：不画把手、不响应键盘。 */
  enabled?: boolean;
  /** 拖动期间挂到 body 的类（cursor: col-resize; user-select: none），默认 tp-side-dragging。 */
  draggingClass?: string;
  /** D1675：真值表示这是**右栏**（靠右边界的列）——往左拖变宽，键盘 ← 加宽 / → 收窄。
   *  默认 false（左栏：往右拖变宽，键盘 → 加宽），与存量调用点行为逐字一致。 */
  invert?: boolean;
}

export interface ResizableSideHandleProps extends HTMLAttributes<HTMLDivElement> {
  role: "separator";
  tabIndex: 0;
}

export function useResizableSide(options: UseResizableSideOptions) {
  const {
    storageKey, defaultWidth, minWidth = SIDE_MIN_WIDTH, maxWidth = SIDE_MAX_WIDTH,
    projectId, label = "调整左栏宽度", enabled = true, draggingClass = "tp-side-dragging",
    invert = false,
  } = options;
  // 右栏：指针往左（dx<0）才是变宽，等价于把「宽度的正方向」翻个面。
  const dir = invert ? -1 : 1;
  const fallback = clampSideWidth(defaultWidth, minWidth, maxWidth);
  const [persisted, setPersisted] = usePersistedUiState<number>(storageKey, fallback, { projectId });
  const [draft, setDraft] = useState<number | null>(null);
  // 脏档（非数字 / 超出上下限）回退默认值，不让一次坏读写把左栏压成 0。
  const base = Number.isFinite(persisted) ? clampSideWidth(persisted, minWidth, maxWidth) : fallback;
  const width = draft ?? base;
  const dragRef = useRef<{ startX: number; startWidth: number; lastX: number } | null>(null);

  const commit = useCallback((next: number) => {
    setDraft(null);
    setPersisted(clampSideWidth(next, minWidth, maxWidth));
  }, [setPersisted, minWidth, maxWidth]);

  // 卸载时若正拖着，别把 col-resize 光标留在 body 上。
  useEffect(() => () => { document.body.classList.remove(draggingClass); }, [draggingClass]);

  const handleProps = useMemo<ResizableSideHandleProps>(() => ({
    role: "separator",
    tabIndex: 0,
    "aria-label": label,
    "aria-orientation": "vertical",
    "aria-valuemin": minWidth,
    "aria-valuemax": maxWidth,
    "aria-valuenow": Math.round(width),
    "aria-valuetext": `${Math.round(width)}px`,
    onPointerDown: (e) => {
      if (!enabled || e.button !== 0) return;
      e.preventDefault();
      dragRef.current = { startX: e.clientX, startWidth: width, lastX: e.clientX };
      document.body.classList.add(draggingClass);
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    },
    onPointerMove: (e) => {
      const d = dragRef.current;
      if (!d) return;
      d.lastX = e.clientX;
      setDraft(clampSideWidth(d.startWidth + dir * (e.clientX - d.startX), minWidth, maxWidth));
    },
    onPointerUp: (e) => {
      const d = dragRef.current;
      if (!d) return;
      dragRef.current = null;
      document.body.classList.remove(draggingClass);
      const x = typeof e.clientX === "number" ? e.clientX : d.lastX;
      commit(d.startWidth + dir * (x - d.startX));
    },
    onPointerCancel: () => {
      dragRef.current = null;
      document.body.classList.remove(draggingClass);
      setDraft(null);
    },
    onDoubleClick: () => { if (enabled) commit(fallback); },
    onKeyDown: (e) => {
      if (!enabled) return;
      let next: number | null = null;
      if (e.key === "ArrowLeft") next = width - dir * SIDE_KEYBOARD_STEP;
      else if (e.key === "ArrowRight") next = width + dir * SIDE_KEYBOARD_STEP;
      else if (e.key === "Home") next = minWidth;
      else if (e.key === "End") next = maxWidth;
      if (next === null) return;
      e.preventDefault();
      commit(next);
    },
  }), [width, label, enabled, commit, fallback, minWidth, maxWidth, draggingClass, dir]);

  return { width, handleProps };
}
