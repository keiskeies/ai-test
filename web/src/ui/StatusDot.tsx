// 状态点（W3/C5）：列表状态列不再用 1px 描边 Tag。
//
// 为什么换：Tag 是「分类」的表达（HTTP 方法、域名、版本），状态是「程度」。
// 一列全是描边小方块时，读者要先认出颜色再看字，扫读效率反而低于一个 6px 圆点 + 文字。
// 色只表达三档：ok（成功/完整）、warn（草稿/进行中）、muted（回收站/未开始）、error（失败）。
import type { ReactNode } from "react";

export type DotTone = "ok" | "warn" | "error" | "info" | "muted";

/** antd Tag 预设色 → 点的色调。列表页的状态词表都存的是 Tag 色名（success/red/processing…），
 *  迁到点的时候不能各页写一份 switch：色名到语义只在这里翻译一次。 */
export function toneOfTagColor(color: string | undefined): DotTone {
  switch (color) {
    case "success": case "green": case "cyan": case "lime":
      return "ok";
    case "error": case "red": case "volcano": case "magenta":
      return "error";
    case "warning": case "orange": case "gold": case "yellow":
      return "warn";
    case "processing": case "blue": case "geekblue": case "purple":
      return "info";
    default:
      return "muted";
  }
}

export default function StatusDot({ tone = "muted", children, testId }: {
  tone?: DotTone;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <span className={`tp-dot tp-dot--${tone}`} data-testid={testId}>
      {children}
    </span>
  );
}
