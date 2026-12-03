// 骨架屏（W5）：把「加载中」画成即将出现的那块版式，而不是屏幕正中一个转圈。
//
// 为什么值得单独做一套：转圈只说「在等」，骨架还说「会有什么」。详情页从点开链接到
// 首屏出现通常 200~800ms，这段时间用户看到的是一张纯白页 + 一个小圈——那是整站最像
// 「半成品」的一帧。骨架把这一帧变成「版式已经在了，内容正在填」。
//
// 三条规矩（与 §4.7 的动效规范一致）：
//   ① 只在**首次进入**用；翻页/重取仍用表格自带的 loading（骨架换内容会闪一下）；
//   ② 动画只走 background-position（合成层，不触发布局），1200ms 一个循环；
//   ③ 尊重 prefers-reduced-motion：减少动效时静止，不闪。
//
// 尺寸与真版式对齐：详情页 = 一行动作条 + 状态卡（含四个指标块）+ 一张表卡；
// 列表页 = 表头 + N 行。错位的骨架比没有更糟——用户会看到内容"跳"一下。
import type { CSSProperties } from "react";

function Line({ w, h = 12 }: { w: string | number; h?: number }): React.ReactElement {
  return <span className="tp-skel-line" style={{ width: w, height: h }} />;
}

/** 详情页骨架：动作条 + 状态卡 + 表卡。用于首屏（report / plan-report / 计划详情）。 */
export function SkeletonDetail({ testId, rows = 5 }: { testId?: string; rows?: number }) {
  return (
    <div className="tp-skel" data-testid={testId} role="status" aria-live="polite" aria-label="加载中">
      <div className="tp-skel-actions">
        <Line w={96} h={28} />
        <span style={{ flex: 1 }} />
        <Line w={72} h={28} />
        <Line w={88} h={28} />
      </div>
      <div className="tp-skel-card">
        <Line w={180} h={16} />
        <div className="tp-skel-stats">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="tp-skel-stat">
              <Line w={64} />
              <Line w={48} h={24} />
            </div>
          ))}
        </div>
      </div>
      <div className="tp-skel-card">
        <Line w={120} h={16} />
        <div className="tp-skel-table">
          <div className="tp-skel-tr tp-skel-tr--head">
            {[28, 40, 18, 14].map((w, i) => <Line key={i} w={w + "%"} />)}
          </div>
          {Array.from({ length: rows }).map((_, i) => (
            <div key={i} className="tp-skel-tr">
              {[28, 40, 18, 14].map((w, j) => <Line key={j} w={w + "%"} />)}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** 表格骨架：只要表体（表头已由真实表格画出的场合用不到，这里给整块表用）。 */
export function SkeletonTable({ testId, rows = 8, style }: {
  testId?: string; rows?: number; style?: CSSProperties;
}) {
  return (
    <div className="tp-skel tp-skel--bare" data-testid={testId} role="status"
      aria-live="polite" aria-label="加载中" style={style}>
      <div className="tp-skel-table">
        <div className="tp-skel-tr tp-skel-tr--head">
          {[26, 38, 20, 16].map((w, i) => <Line key={i} w={w + "%"} />)}
        </div>
        {Array.from({ length: rows }).map((_, i) => (
          <div key={i} className="tp-skel-tr">
            {[26, 38, 20, 16].map((w, j) => <Line key={j} w={w + "%"} />)}
          </div>
        ))}
      </div>
    </div>
  );
}
