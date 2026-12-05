// 悬浮窗的位置与尺寸（2026-12-04）。
//
// 为什么自己写而不套 antd Modal/Drawer：那两个都是**模态或半模态**——带遮罩、点外面会关、
// Esc 会关、body 锁滚动。而 Pilot 要的恰恰是反面：无遮罩、点外面不关、底下页面照常能操作、
// 只有标题栏那个关闭键能关。所以这里只借一个「可拖动、可缩放、可持久化的浮层」外壳。
//
// 三条落位规则：
//  · 没拖过（存档里 x/y 还是 -1）→ 按当前视口落右下角，并给悬浮球让出一格。
//  · 每次渲染都把窗口夹回视口：不能被拖到只剩一条边（拖不回来的窗 = 用户以为它消失了）。
//    **只夹显示值，不回写 store**——否则视口一变小就把人精心摆好的位置悄悄改掉。
//  · 拖动只认标题栏；缩放只认右下角把手。
import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { MIN_H, MIN_W, usePilot } from "../store";
import type { WindowGeo } from "../store";

/** 至少留这么多像素在屏内，保证还能抓住标题栏把它拖回来。 */
const KEEP_VISIBLE = 80;
/** 距边安全距：窗口不许贴死视口边缘。 */
const EDGE = 8;

function defaultGeo(w: number, h: number, vw: number, vh: number): PlacedGeo {
  const width = Math.min(Math.max(w, MIN_W), Math.max(MIN_W, vw - EDGE * 2));
  const height = Math.min(Math.max(h, MIN_H), Math.max(MIN_H, vh - EDGE * 2));
  // 右下角，但给悬浮球让出 88px
  return { x: vw - width - EDGE, y: vh - height - 88, w: width, h: height };
}

/** 落好位的几何：resolveGeo 的输出一定是实数坐标（"还没摆过"这个信息在它手里就被消化掉了），
 *  所以返回类型与 store 里那个可空的 WindowGeo 分开，消费方不必到处 `?? 0`。 */
export type PlacedGeo = { x: number; y: number; w: number; h: number };

/** 把任意 geo 夹回视口内（x/y 为 null = 还没落位，先按默认位落一次）。
 *  视口是参数而不是内部读 `window`：这样它是个能单独测的纯函数，
 *  也逼调用方想清楚「按哪个屏夹」（宿主自己量 innerWidth 传进来）。 */
export function resolveGeo(
  g: WindowGeo,
  vw: number = window.innerWidth,
  vh: number = window.innerHeight,
): PlacedGeo {
  const base = g.x === null || g.y === null
    ? defaultGeo(g.w, g.h, vw, vh)
    : { x: g.x, y: g.y, w: g.w, h: g.h };
  const w = Math.min(Math.max(base.w, MIN_W), Math.max(MIN_W, vw - EDGE * 2));
  const h = Math.min(Math.max(base.h, MIN_H), Math.max(MIN_H, vh - EDGE * 2));
  const x = Math.min(Math.max(base.x, EDGE - w + KEEP_VISIBLE), vw - KEEP_VISIBLE);
  const y = Math.min(Math.max(base.y, 0), Math.max(0, vh - 44));
  return { x, y, w, h };
}

/** 八个把手的方向：四条边 + 四个角。字母就是动哪一侧（n 上 / s 下 / w 左 / e 右）。 */
export type ResizeDir = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

/** 按方向改几何。
 *  两条不显然但必须钉住的规矩：
 *   · 动**上边或左边**时先算新尺寸、再反推新坐标，让对侧那条边钉住不动——
 *     否则拖左边缘会变成「整块窗往右跑」，没人想要。
 *   · 下限（MIN_W/MIN_H）在这里就吃掉。留给 resolveGeo 去夹的话，拖到极限后窗口会
 *     被下一帧弹回去一点，手感像坏了。 */
export function resizeGeo(start: PlacedGeo, dir: ResizeDir, dx: number, dy: number): PlacedGeo {
  let { x, y, w, h } = start;
  if (dir.includes("e")) w = Math.max(MIN_W, start.w + dx);
  if (dir.includes("s")) h = Math.max(MIN_H, start.h + dy);
  if (dir.includes("w")) {
    w = Math.max(MIN_W, start.w - dx);
    x = start.x + (start.w - w);
  }
  if (dir.includes("n")) {
    h = Math.max(MIN_H, start.h - dy);
    y = start.y + (start.h - h);
  }
  return { x, y, w, h };
}

/** 一次指针跟踪：按下记起点，之后每次 move 都回「相对起点的总位移」，抬起即解绑。
 *  用总位移而不是逐帧增量累加——掉一帧就会越拖越飘。放在组件外是因为它不读任何状态，
 *  留在 hook 里反而会让 useCallback 的依赖表说谎。 */
function track(onMove: (dx: number, dy: number) => void) {
  return (e: ReactPointerEvent): void => {
    if (e.button !== 0) return;
    e.preventDefault();
    const px = e.clientX;
    const py = e.clientY;
    const move = (ev: PointerEvent): void => onMove(ev.clientX - px, ev.clientY - py);
    const up = (): void => {
      document.removeEventListener("pointermove", move);
      document.removeEventListener("pointerup", up);
    };
    document.addEventListener("pointermove", move);
    document.addEventListener("pointerup", up);
  };
}

export function useDragWindow(): {
  geo: PlacedGeo;
  onDragStart: (e: ReactPointerEvent) => void;
  onResizeStart: (dir: ResizeDir) => (e: ReactPointerEvent) => void;
} {
  const geo = usePilot((s) => s.geo);
  const setGeo = usePilot((s) => s.setGeo);
  // 视口变化（用户缩放浏览器、切外接屏）时重新量一次 innerWidth/innerHeight：
  // 这个计数不承载任何业务事实，只是「再解析一遍位置」的旗。
  const [, force] = useState(0);
  useEffect(() => {
    const onResize = (): void => force((v) => v + 1);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const resolved = resolveGeo(geo);
  // 拖动起点钉在**按下那一刻**的解析值：直接用闭包里的 resolved，拖到边缘时会被下一帧
  // 的夹取反咬一口，手感变成「粘住」。
  const liveRef = useRef(resolved);
  liveRef.current = resolved;

  const onDragStart = useCallback((e: ReactPointerEvent): void => {
    const start = { ...liveRef.current };
    track((dx, dy) => setGeo({ x: start.x + dx, y: start.y + dy }))(e);
  }, [setGeo]);

  const onResizeStart = useCallback((dir: ResizeDir) => (e: ReactPointerEvent): void => {
    const start = { ...liveRef.current };
    track((dx, dy) => setGeo(resizeGeo(start, dir, dx, dy)))(e);
  }, [setGeo]);

  return { geo: resolved, onDragStart, onResizeStart };
}
