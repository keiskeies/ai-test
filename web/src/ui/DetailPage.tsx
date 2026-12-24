// 详情页外壳：`tp-fill-stack` 根 + PageHead + 动作行（返回到此页的按钮/关注/编号小字）。
//
// 2026-12-08 收拢：这一段在 caseReviewDetail / defectDetail / functionalCaseDetail 等页
// 各抄一份，动作行的下边距、Space 的 wrap 规则开始分叉。页面只传 title/desc 与
// 自己独有的动作节点，外壳的间距由这里一处决定。
// 2026-12-24 与主块统一到 16px 档（.mb-16，--tp-gap-md），此前 12px 是唯一还留在 12 档的一处。
//
// 不做的事：不替页面决定正文布局（两栏/卡片墙/满高滚动各页不同），不收编 PageHead 的
// 面包屑（路由前缀推父级，页面只报自己的名字）。
import { Space } from "antd";
import type { CSSProperties, ReactNode } from "react";
import { PageHead } from "../layout/ProjectGate";

export interface DetailPageProps {
  testId: string;
  title: string;
  desc?: ReactNode;
  /** 动作行（返回列表 / 刷新 / 关注 / 编号小字）；传空则整行不渲染。 */
  actions?: ReactNode;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}

export default function DetailPage(props: DetailPageProps) {
  const { testId, title, desc, actions, className, style, children } = props;
  return (
    <div data-testid={testId} className={className ?? "tp-fill-stack"} style={style}>
      <PageHead title={title} desc={desc} />
      {actions ? <Space className="mb-16" wrap>{actions}</Space> : null}
      {children}
    </div>
  );
}
