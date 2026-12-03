// 局部滚动容器（C0）：页面里「只有这一块要滚」时的唯一写法。
//
// 病灶：全站 16 处内联 overflow:"auto"（13 个文件）+ 22 处 minHeight 字面量，
// 每处各自决定滚动条、圆角、边缘处理。结果是三种观感同时存在：
//   ① 内容顶到卡边：没有内边距，滚动条压在描边上；
//   ② 滚动到底看不出到底了：最后一行被 8px 圆角切掉半行，也没有渐隐；
//   ③ 滚轮滑到底继续滚页面：外层页面跟着动（没有 overscroll-behavior: contain）。
//
// 这里一次收口三件事（与《组件化与局部滚动规范》§3.3 / §5.3 一致）：
//   · 渐隐（fade）：上下各 16px mask，**只有那个方向还有内容时才生效**——
//     滚到底后底部渐隐必须消失，否则最后一行永远半透明；
//   · 滚动阴影（edgeShadow）：只有真的滚动过才出现，静止时零阴影（默认开，
//     2026-12-03 业主拍板：宁可重拍截图基线，也要"看得出这里能滚"）；
//   · 阻断链式滚动（overscroll-behavior: contain，在 .tp-scroll-view 里）。
//
// 可达性：滚动区必须能被键盘进入（tabIndex=0）且有 aria-label——纯 div 滚动区
// 对键盘用户是不可达的，Tab 会直接跳过里面所有内容。
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

export interface ScrollAreaProps {
  /** 固定高（数字按 px）。与 maxHeight 二选一；都不给则吃父容器剩余高度（flex:1）。 */
  height?: number | string;
  /** 最大高：内容少时按内容高，多了才滚。 */
  maxHeight?: number | string;
  /** 吃满父容器剩余高度（父级必须是 flex 列且 min-height:0）。三分之二的用法是这种：
   *  左树 / 右栏 / 面板体，它们的高度由外层壳定，写死数字必然在某块屏上错。 */
  fill?: boolean;
  /** 滚动轴向：y（默认）/ x / both。 */
  axis?: "y" | "x" | "both";
  /** 上下边缘渐隐，默认开。 */
  fade?: boolean;
  /** 滚动阴影，默认开（业主 2026-12-03 拍板全局默认）。 */
  edgeShadow?: boolean;
  /** 可访问名，必填：如「计划列表」「接口详情」。 */
  label: string;
  className?: string;
  testId?: string;
  children?: ReactNode;
}

type Edges = { overflow: boolean; atTop: boolean; atBottom: boolean; scrolled: boolean };

const INITIAL: Edges = { overflow: false, atTop: true, atBottom: true, scrolled: false };

export default function ScrollArea({
  height, maxHeight, fill = false, axis = "y", fade = true, edgeShadow = true, label, className, testId, children,
}: ScrollAreaProps) {
  const ref = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState<Edges>(INITIAL);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const vertical = axis !== "x";
    const overflow = vertical
      ? el.scrollHeight - el.clientHeight > 1
      : el.scrollWidth - el.clientWidth > 1;
    const atTop = vertical ? el.scrollTop <= 1 : el.scrollLeft <= 1;
    const atBottom = vertical
      ? el.scrollTop + el.clientHeight >= el.scrollHeight - 1
      : el.scrollLeft + el.clientWidth >= el.scrollWidth - 1;
    const scrolled = vertical ? el.scrollTop > 1 : el.scrollLeft > 1;
    setEdges((prev) => (
      prev.overflow === overflow && prev.atTop === atTop && prev.atBottom === atBottom && prev.scrolled === scrolled
        ? prev // 同一状态不重渲染：滚动事件每帧都来，setState 每次都换对象会让整块子树重绘
        : { overflow, atTop, atBottom, scrolled }
    ));
  }, [axis]);

  // 首屏 + 尺寸变化都要重量：卡宽变了（侧栏折叠/窗口缩放）溢出与否会翻转。
  // 内容异步到达（表格数据、列表）不会触发 resize，所以再挂一个 MutationObserver——
  // 把 children 放进依赖数组是错的：每次渲染都是新元素，等于每帧重建观察器。
  useEffect(() => {
    measure();
    const el = ref.current;
    if (!el) return undefined;
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => measure());
    ro?.observe(el);
    const first = el.firstElementChild;
    if (first) ro?.observe(first);
    const mo = typeof MutationObserver === "undefined" ? null : new MutationObserver(() => measure());
    mo?.observe(el, { childList: true, subtree: true, characterData: true });
    return () => { ro?.disconnect(); mo?.disconnect(); };
  }, [measure]);

  const cls = [
    "tp-scroll",
    fill ? "tp-scroll--fill" : "",
    axis === "x" ? "tp-scroll--x" : axis === "both" ? "tp-scroll--both" : "",
    fade ? "tp-scroll--fade" : "",
    edgeShadow ? "tp-scroll--edge" : "",
    className ?? "",
  ].filter(Boolean).join(" ");

  const box: CSSProperties = {};
  if (height !== undefined) box.height = typeof height === "number" ? `${height}px` : height;
  if (maxHeight !== undefined) box.maxHeight = typeof maxHeight === "number" ? `${maxHeight}px` : maxHeight;

  return (
    <div
      className={cls}
      data-testid={testId}
      data-overflow={edges.overflow ? "true" : "false"}
      data-at-top={edges.atTop ? "true" : "false"}
      data-at-bottom={edges.atBottom ? "true" : "false"}
      data-scrolled={edges.scrolled ? "true" : "false"}
    >
      <div
        ref={ref}
        className="tp-scroll-view"
        style={box}
        tabIndex={0}
        role="region"
        aria-label={label}
        onScroll={measure}
      >
        {children}
      </div>
    </div>
  );
}
