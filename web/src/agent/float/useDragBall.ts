// 悬浮球的拖动与吸附（2026-12-04）。
//
// 「自动贴边」只贴**左右两条竖边**，不做四边吸附：球停在上/下边会压住顶栏或输入区，
// 而且一条竖边上可以自由停放高低，这恰好是这类悬浮助手最顺手的用法（停在右中是默认位）。
//
// 三条规矩：
//  · 拖动过程中只改内存（setBall 的 save=false），松手吸附那一下才落盘——逐帧写
//    localStorage 既费又没必要；
//  · 位移小于 5px 算点击：球的第一职责是开窗，轻微手抖不能变成「点了没反应」；
//  · 真拖动之后紧跟的那一次 click 要吞掉，否则「拖完松手」会被当成「点了球」而弹窗。
import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { usePilot } from "../store";
import type { BallGeo } from "../store";

/** 与 styles.css 的 .tpf-ball 尺寸同源：吸附数学必须按真实直径算，否则会算到半颗球出屏。 */
export const BALL_SIZE = 46;
/** 离边的安全距（默认位同样是右下各 22px）。 */
export const BALL_GAP = 22;
const CLICK_SLOP = 5;

export type PlacedBall = { x: number; y: number };
export type SnappedBall = PlacedBall & { side: "left" | "right" };

function gapOf(vw: number): number {
  // 视口比球还窄时视作无空隙，别算出负坐标
  return Math.max(0, Math.min(BALL_GAP, (vw - BALL_SIZE) / 2));
}

/** 夹回视口：整颗球必须可见——露出半颗的球点不准，也让人怀疑它坏了。 */
export function clampBall(x: number, y: number, vw: number, vh: number): PlacedBall {
  return {
    x: Math.min(Math.max(x, 0), Math.max(0, vw - BALL_SIZE)),
    y: Math.min(Math.max(y, 0), Math.max(0, vh - BALL_SIZE)),
  };
}

/** 松手吸附：按球心离哪边近贴哪边，只改横坐标；纵向保留人放的位置（夹进视口）。 */
export function snapBall(x: number, y: number, vw: number, vh: number): SnappedBall {
  const c = clampBall(x, y, vw, vh);
  const gap = gapOf(vw);
  const side: SnappedBall["side"] = c.x + BALL_SIZE / 2 < vw / 2 ? "left" : "right";
  return { x: side === "left" ? gap : Math.max(gap, vw - BALL_SIZE - gap), y: c.y, side };
}

/** 渲染用落点。side 优先于像素：视口换了宽度，贴边的球仍然贴着那条边。 */
export function resolveBall(g: BallGeo, vw: number, vh: number): PlacedBall {
  const fallbackY = vh - BALL_SIZE - BALL_GAP;
  if (g.side === "left" || g.side === "right") {
    const gap = gapOf(vw);
    return {
      x: g.side === "left" ? gap : Math.max(gap, vw - BALL_SIZE - gap),
      y: clampBall(0, g.y ?? fallbackY, vw, vh).y,
    };
  }
  if (g.x === null || g.y === null) {
    return clampBall(vw - BALL_SIZE - BALL_GAP, fallbackY, vw, vh);
  }
  return clampBall(g.x, g.y, vw, vh);
}

export function useDragBall(): {
  pos: PlacedBall;
  dragging: boolean;
  onPointerDown: (e: ReactPointerEvent) => void;
  /** click 处理器开头调用：true = 这次是拖动的尾巴，别当点击。 */
  consumeClick: () => boolean;
} {
  const geo = usePilot((s) => s.ball);
  const setBall = usePilot((s) => s.setBall);
  const [dragging, setDragging] = useState(false);
  // 视口变了重算一次落点（同窗口拖拽：这个计数不承载业务事实）
  const [, force] = useState(0);
  useEffect(() => {
    const onResize = (): void => force((v) => v + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const pos = resolveBall(geo, window.innerWidth, window.innerHeight);
  const liveRef = useRef(pos);
  liveRef.current = pos;
  // 刚拖完的那次 click 该吞：pointerup 后 click 同步到达，定时器排在它之后清旗。
  const swallowRef = useRef(false);

  const onPointerDown = useCallback((e: ReactPointerEvent): void => {
    if (e.button !== 0) return;
    // 这里刻意不 preventDefault：取消 pointerdown 在触摸设备上会连带吞掉 click，
    // 而「点球开窗」是它的第一职责。拖动靠 touch-action:none + user-select:none 兜。
    const px = e.clientX;
    const py = e.clientY;
    const start = { ...liveRef.current };
    let last: PlacedBall = start;
    let moved = false;
    swallowRef.current = false;

    const move = (ev: PointerEvent): void => {
      const dx = ev.clientX - px;
      const dy = ev.clientY - py;
      if (!moved && Math.hypot(dx, dy) < CLICK_SLOP) return;
      if (!moved) { moved = true; setDragging(true); }
      last = clampBall(start.x + dx, start.y + dy, window.innerWidth, window.innerHeight);
      setBall({ x: last.x, y: last.y, side: null }, false);
    };
    const up = (): void => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      setDragging(false);
      if (!moved) return;
      const snapped = snapBall(last.x, last.y, window.innerWidth, window.innerHeight);
      setBall(snapped, true);
      swallowRef.current = true;
      window.setTimeout(() => { swallowRef.current = false; }, 0);
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
  }, [setBall]);

  const consumeClick = useCallback((): boolean => {
    const was = swallowRef.current;
    swallowRef.current = false;
    return was;
  }, []);

  return { pos, dragging, onPointerDown, consumeClick };
}
