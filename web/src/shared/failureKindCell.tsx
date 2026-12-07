// D422.8.1「失败类型」列的单元格（纯函数判定 + 极简渲染），供 runs.tsx 接线用。
//
// 【为什么单独成模块】判定逻辑与渲染壳独立出来，接线就缩成两行（import + 一条列定义）。
// 「值 → 文本 / 值 → 悬停句」是导出的纯函数，node 环境即可单测，不必把整页渲染起来才钉。
//
// 【不指定色】D422.8 裁定原文「本列不指定色（标签即结论）」：词表文件头也写明
// 色值归调用方按 theme token 走。这里不引 StatusDot、不引 Tag、不写内联色——
// 给「断言未通过」染红、给「已取消」染灰都是前端自己发明「哪种失败看起来更严重」，
// 词表没有这个轴。
//
// 【NULL 不画空、不画「—」】同条裁定：NULL = 未判定（存量未归因或信号不足），
// 不是「没有失败」。展示统一走 failureKindLabel(null) 的未分类话术；
// 「—」(NO_DATA) 在本仓的既有语义是「取不到数」，用它会在两个方向上撒谎。

import { Tooltip } from "antd";
import { failureKindLabel, failureKindSuggestion } from "./failureVocab";

/** 单元格文本：唯一出口是 failureKindLabel（null → 未分类话术；词表外键 → 原文；
 *  空串 → 空串）。在这里再包一层是为了给「值 → 文本」一个可单测的锚点，
 *  不是再加一层判断——加判断就意味着本模块开始私藏口径。 */
export function failureKindCellText(kind: string | null | undefined): string {
  return failureKindLabel(kind);
}

/** 悬停提示：这句话是**列里已经写出来的那个结论**的下一拍，所以只取 suggestion，
 *  不重复 label、不塞原始英文键——Tooltip 的容量应当花在列上放不下的信息上。
 *  词表外键没有建议（failureKindSuggestion 返回 null）⇒ 不编一句，返回 null。 */
export function failureKindCellTip(kind: string | null | undefined): string | null {
  return failureKindSuggestion(kind);
}

/** 列单元格：纯文本 + 悬停建议，无颜色、无图标（见文件头「不指定色」）。
 *  不套 CellMain/不换行盒：列宽按**最长标签**算（见 runs.tsx 该列 width 的推导），
 *  所以截断不会发生；一旦将来词表加长把标签挤折，antd Table 的单元格自己会撑高，
 *  比在这里预先 ellipsis 把话藏起来更早被发现。
 *  testid 前缀 `run-failure-kind` 经 grep 全仓（src + e2e）确认此前零占用；
 *  testid 落在这个 span 上，`textContent` 就是单元格真值（Tooltip 悬停才挂载，
 *  不进初始 DOM），断言不必剥壳。 */
export function FailureKindCell(props: { value: string | null | undefined }) {
  const text = failureKindCellText(props.value);
  const tip = failureKindCellTip(props.value);
  const cell = <span data-testid="run-failure-kind">{text}</span>;
  return tip ? <Tooltip title={"下一步：" + tip}>{cell}</Tooltip> : cell;
}
