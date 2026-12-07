// 悬浮窗的位置与尺寸（2026-12-04；D418 于 2026-12-07 重写夹取规则）。
//
// 为什么自己写而不套 antd Modal/Drawer：那两个都是**模态或半模态**——带遮罩、点外面会关、
// Esc 会关、body 锁滚动。而 Pilot 要的恰恰是反面：无遮罩、点外面不关、底下页面照常能操作、
// 只有标题栏那个关闭键能关。所以这里只借一个「可拖动、可缩放、可持久化的浮层」外壳。
//
// 三条落位规则：
//  · 没拖过（存档里 x/y 还是 null）→ 按当前视口落右下角，并给悬浮球让出一格。
//  · 每次渲染都把窗口夹回视口。**D418 之前的实现只夹锚点、从不夹对边**，于是 1285×805
//    的实测视口里窗口右缘到了 1484（出屏 199px）、下缘到了 826——文件头那句「夹回视口」
//    当时是假话。现在：**只要视口装得下，整窗入屏**；装不下才降级为「标题栏/可抓区仍在屏内」。
//    **只夹显示值，不回写 store**——否则视口一变小就把人精心摆好的位置悄悄改掉。
//  · 拖动只认标题栏；缩放只认八向把手。
import { useCallback, useEffect, useRef, useState } from "react";
import type { PointerEvent as ReactPointerEvent } from "react";
import { MIN_H, MIN_W, usePilot } from "../store";
import type { WindowGeo } from "../store";
// 悬浮球的尺寸与离边距由球那侧声明（它与 .tpf-ball 的 CSS 同源），默认位向它借数——
// 在这里再抄一份字面量就是第二个真源，球一改大小让位就错位。
import { BALL_GAP, BALL_SIZE } from "./useDragBall";

/** 距边安全距：窗口不许贴死视口边缘（贴死时把手与系统窗口边缘手势打架，读起来像坏了）。 */
export const EDGE = 8;
/** 降级态至少留在屏内的宽度。**唯一存在理由**：视口连 MIN_W 都放不下时，整窗入屏做不到，
 *  这时至少保住这么一条可抓区，让人还能把窗拖回大屏。**正常态不许拿它当出屏许可证**
 *  （旧实现就是把这条当成了唯一的夹取规则，才有 199px 出屏）。
 *  80 = 标题栏「名称 + 关闭键」的最小可点宽度：标题栏高 36px、关闭键 24px + 左右内距，
 *  再加名称那一格（见 styles.css 的 .tpf-bar），少于这个宽就连拖回来的抓手都没了。 */
export const KEEP_VISIBLE = 80;
/** 标题栏高度，与 styles.css 的 `.tpf-bar { height: 36px }` 同源（层级/几何两处都要用）。
 *  纵轴降级态「还能不能抓回窗」就是按这条算的，所以它必须是导出的口径而不是内部巧合。 */
export const BAR_H = 36;
/** 默认位给悬浮球让出的竖向净空：球直径 + 球离边距 + 与窗之间留一格 EDGE。
 *  三个数全部来自既有单一真源（`BALL_SIZE` / `BALL_GAP` / `EDGE`），**不是拍的 88**——
 *  旧实现写死 88，球一改尺寸这个让位就悄悄错位。 */
const BALL_CLEARANCE = BALL_SIZE + BALL_GAP + EDGE;

function defaultGeo(w: number, h: number, vw: number, vh: number): PlacedGeo {
  const width = Math.min(Math.max(w, MIN_W), Math.max(MIN_W, vw - EDGE * 2));
  const height = Math.min(Math.max(h, MIN_H), Math.max(MIN_H, vh - EDGE * 2));
  // 右下角，但给悬浮球让出一格；y 的负数交给 resolveAxis 落回顶边（小屏笔电上默认窗可能比屏高）。
  return { x: vw - width - EDGE, y: vh - height - BALL_CLEARANCE, w: width, h: height };
}

/** 落好位的几何：resolveGeo 的输出一定是实数坐标（"还没摆过"这个信息在它手里就被消化掉了），
 *  所以返回类型与 store 里那个可空的 WindowGeo 分开，消费方不必到处 `?? 0`。 */
export type PlacedGeo = { x: number; y: number; w: number; h: number };

const clamp = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

/** 横轴夹取。放得下 ⇒ **整窗入屏**（`EDGE ≤ x ∧ x+w ≤ vw-EDGE`）；
 *  放不下（视口比 MIN_W 还窄，例如把浏览器拉到极窄 or 未来更低的最小宽）才退化为
 *  「左右各至少保住 KEEP_VISIBLE 的可抓条」——降级态保的是**还能拖回来**，不是还能看全。
 *  两条规则的优先级必须写死在这里：旧实现只有降级那半条，于是在任何够大的视口上
 *  都能"合法地"让对边出屏（实测右缘出屏 199px）。 */
export function clampX(x: number, w: number, vw: number): number {
  const fitHi = vw - EDGE - w;
  if (fitHi >= EDGE) return clamp(x, EDGE, fitHi);
  const looseLo = EDGE - w + KEEP_VISIBLE;
  const looseHi = vw - EDGE - KEEP_VISIBLE;
  // 连 KEEP_VISIBLE 都放不下（视口窄到不合理）：贴左安全距，至少近边不越界。
  return looseHi < looseLo ? looseLo : clamp(x, looseLo, looseHi);
}

/** 纵轴夹取。**与横轴不对称，这是刻意的**：抓手只有标题栏，而标题栏在窗顶——
 *  所以「底部还剩 44px 在屏内」根本不算可抓（那是 .tpf-foot 那一小条，拖不动窗）。
 *  规则：**标题栏永远整条可见**（`y ≥ EDGE` 且 `y + BAR_H ≤ vh - EDGE`）；
 *  窗比视口矮时进一步要求整窗入屏，窗比视口高时宁可让窗脚溢出屏幕（内容还能滚，抓手不能没）。 */
export function clampY(y: number, h: number, vh: number): number {
  const fitHi = vh - EDGE - h;
  if (fitHi >= EDGE) return clamp(y, EDGE, fitHi);
  const barHi = vh - EDGE - BAR_H;
  // 连标题栏都塞不进视口：贴顶。比把标题栏推出屏更可取——至少一进来就看得见窗。
  return barHi < EDGE ? EDGE : clamp(y, EDGE, barHi);
}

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
  return { x: clampX(base.x, w, vw), y: clampY(base.y, h, vh), w, h };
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
