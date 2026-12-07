// 统计墙编排（D419）：按**容器实测宽**决定列数，绝不出现「最后一行只剩 1 张、右边大片空白」。
//
// 为什么不是纯 CSS auto-fill：`repeat(auto-fill, minmax(var(--tp-wall-min), 1fr))` 只看
// 「min 能不能塞下」，不知道卡数。1285 视口下容器 = 1285 − 侧栏 208 − 页边距 2×24 = 1029，
// 旧内联 --tp-wall-min=260 时 floor((1029+16)/(260+16)) = 3 列 → 4 张卡 3+1 孤行。
// 本模块把「宽度 → 列数」变成显式函数：先算装得下的最大列数，再排除会留下孤卡的列数。
//
// 机制与 useNarrowColumns/useNarrowLayout 同族（测量 + jsdom 安全降级），不新开第三种：
// 宽度用 ResizeObserver 量容器（ScrollArea/AdminTable 同款 `typeof ResizeObserver ===
// "undefined" ? null : …` 守卫）。jsdom 里量不到（clientWidth=0、无 ResizeObserver）→
// 返回 null → 调用方不写行内覆盖、回退 .tp-wall 的 CSS auto-fill——单测钉的是纯函数。
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

/** 列内内容下限（minmax 的那个值），逐件实算，不是拍的：
 *
 *  最宽不可省略行 = 主指标卡（size="xl"）的数值行「100.0% + 迷你柱」：
 *  · 锚点数字「100.0%」：.tp-stat-value 36px（--tp-fs-display）且 tabular-nums——用
 *    fontTools 从随包字体 public/fonts/inter-latin.woff2 的 GSUB tnum 变体读 em 宽：
 *    数字 0.6484 em/位 ×4 + 「.」0.2686 + 「%」0.9819 = 3.8441 em × 36 = **138.4px**
 *    （比例数字 0.4067~0.6309 em 不等宽，tabular 一律按最宽位 0.6484 计；
 *     letter-spacing -.01em×6 字形 ≈ −2.2px 是余量不是下限，不计入）。
 *  · + .tp-stat-valuerow 行内 gap 2px（styles.css .tp-stat-valuerow）
 *  · + .tp-stat-spark margin-left 8 + 柱组宽 64（styles.css，xl 卡在 ≥2 有效分母日必带）
 *  · + antd small Card 左右内边距 bodyPaddingSM=12 ×2 = 24（antdTheme 未覆写 bodyPaddingSM）
 *  = 138.4 + 2 + 8 + 64 + 24 = 236.4 → 取 4 的步长 → **240**。
 *
 *  12px 标签行不构成下限（同一字体量出，均 < 240−24=216 的内容宽）：
 *  「近 7 天通过率」≈73.5、「近 7 天执行」≈66、「失败 TOP1 场景」≈84.2；
 *  副行（hint）是 nowrap+ellipsis 的设计性省略，同样不参与下限。 */
export const WALL_MIN_CONTENT = 240;
/** 列间距：.tp-wall 的 gap 用 --tp-gap-md（theme.ts gap.md）。 */
export const WALL_GAP = 16;
/** 统计墙封顶 4 列（沿用退役注释里量过的口径：1552 封顶容器出 4 列各 376，第 5 列无增益）。 */
export const WALL_MAX_COLS = 4;

/**
 * 容器宽 + 可见卡数 → 列数。规则（自上而下取第一条命中的）：
 *  1. c 从 min(WALL_MAX_COLS, cards) 往下找；
 *  2. 宽度装得下：c×240 + (c−1)×16 ≤ containerWidth；
 *  3. 无孤行：cards mod c ≠ 1（最后一行只剩 1 张即孤行）；
 *  4. 都不中 → 1 列（1 列永远没有孤行）。
 * containerWidth 变宽 ⇒ 列数单调不减（可行列集合只增不减）。
 */
export function wallColumns(containerWidth: number, cards: number): number {
  for (let c = Math.min(WALL_MAX_COLS, cards); c >= 2; c--) {
    if (cards % c === 1) continue; // 3+1 一族：整除性先闸住孤行
    if (c * WALL_MIN_CONTENT + (c - 1) * WALL_GAP <= containerWidth) return c;
  }
  return 1;
}

/** 判定「W 下 c 列既装得下又无孤行」——测试与调用方共用的一体判据。 */
export function wallColsFit(containerWidth: number, cards: number, c: number): boolean {
  return cards % c !== 1 && c * WALL_MIN_CONTENT + (c - 1) * WALL_GAP <= containerWidth;
}

// ── 容器实测宽 hook ────────────────────────────────────────────────────────

/**
 * 量容器内宽（clientWidth），尺寸变化（侧栏折叠/窗口缩放）重量。
 * jsdom 安全（ScrollArea/AdminTable 同款守卫）：没有 ResizeObserver 就只量一次；
 * clientWidth 量不到（jsdom 恒 0）时返回 null——调用方据此**不写行内覆盖**，
 * 让 .tp-wall 的 CSS auto-fill 兜底。真实浏览器里 null 只可能出现一次（挂载前），
 * RO 首次回调即刻纠正。
 */
export function useWallWidth(): { ref: RefObject<HTMLDivElement>; width: number | null } {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState<number | null>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => {
      const w = el.clientWidth > 0 ? el.clientWidth : null;
      setWidth((p) => (p === w ? p : w)); // 同值不重渲染（RO 每次尺寸回调都来）
    };
    measure();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    ro?.observe(el);
    return () => { ro?.disconnect(); };
  }, []);
  return { ref, width };
}

