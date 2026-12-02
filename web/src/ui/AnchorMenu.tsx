// 锚点菜单（D291）：按触发元素的实时 rect 定位的 fixed 浮层。
// 不用 antd Dropdown：rc-trigger 在部分渲染时序下（DPR 1.25 的内置浏览器实测）
// 打开首帧量到 0 尺寸就放弃对齐，弹层停在 -1000vw/-1000vh，菜单永远出不来（D290）。
// 这里坐标直接来自点击瞬间的 getBoundingClientRect，不做二次测量。
// 关闭路径只有三条：点遮罩、按 Esc、页面滚动/窗口缩放——fixed 菜单不跟按钮走，
// 宁可不显示也不悬在错位置。
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

export default function AnchorMenu({ open, anchor, onClose, children, testId, minWidth = 134 }: {
  open: boolean;
  /** 触发元素：菜单从它的下方 4px 处、左缘对齐展开 */
  anchor: HTMLElement | null;
  onClose: () => void;
  children: ReactNode;
  testId?: string;
  minWidth?: number;
}) {
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const panelRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor) return;
    const r = anchor.getBoundingClientRect();
    // 右沿夹回视口内：按钮靠右时菜单向左收，不越界
    const width = panelRef.current?.offsetWidth ?? minWidth;
    setPos({
      top: r.bottom + 4,
      left: Math.max(8, Math.min(r.left, window.innerWidth - width - 8)),
    });
  }, [open, anchor, minWidth]);

  useEffect(() => {
    if (!open) return;
    const close = (): void => onClose();
    const onKey = (e: KeyboardEvent): void => { if (e.key === "Escape") close(); };
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", close);
    window.addEventListener("scroll", close, true);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", close);
      window.removeEventListener("scroll", close, true);
    };
  }, [open, onClose]);

  if (!open) return null;
  return createPortal(
    <>
      <div className="tp-anchor-menu-mask" onClick={onClose} />
      <div ref={panelRef} className="tp-anchor-menu" data-testid={testId}
        style={{ top: pos.top, left: pos.left, minWidth }}>
        {children}
      </div>
    </>,
    document.body,
  );
}
