// 列表页骨架（2026-12-03 UX 规范 §4.1）：范围条 → 工具栏 → 条件 chips → 批量条 → 表格 → 页脚。
//
// 为什么要有：此前每页自己拼这些行，顺序/间距/高度各不同（有的筛选条在卡内、有的在卡外）。
// 这里只负责"行"的职责与固定顺序；每行内部仍由页面/共享组件决定。
//
// 滚动归属：外层不滚（flex 列），只有 body 内交给表格；body 必须 min-height:0，
// 否则内容会把整页顶高、出现第二个滚动条。
import type { ReactNode } from "react";

export interface ListPageFrameProps {
  /** 范围条：当前范围标题 + 计数 + 右侧动作。高 48。 */
  scope?: ReactNode;
  /** 工具栏：左筛选右动作。高 40。 */
  toolbar?: ReactNode;
  /** 条件 chips：无内容时高度为 0。 */
  chips?: ReactNode;
  /** 批量条：仅有选中时传入。 */
  bulk?: ReactNode;
  /** 表格或其它主体：吃满剩余高度，内部唯一滚动。 */
  children: ReactNode;
  /** 页脚：共 N 条 + 分页 + 口径。高 48。 */
  footer?: ReactNode;
  className?: string;
  testId?: string;
}

export default function ListPageFrame({
  scope, toolbar, chips, bulk, children, footer, className, testId,
}: ListPageFrameProps) {
  return (
    <div className={"tp-listpage" + (className ? " " + className : "")} data-testid={testId}>
      {scope ? <div className="tp-listpage-row tp-listpage-scope">{scope}</div> : null}
      {toolbar ? <div className="tp-listpage-row tp-listpage-toolbar">{toolbar}</div> : null}
      {chips ? <div className="tp-listpage-row tp-listpage-chips">{chips}</div> : null}
      {bulk}
      <div className="tp-listpage-body">{children}</div>
      {footer ? <div className="tp-listpage-row tp-listpage-foot">{footer}</div> : null}
    </div>
  );
}
