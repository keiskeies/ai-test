// 区块卡（C0）：详情页/设置页里「一组内容」的唯一外壳。
//
// 为什么要有它：全站 26 处手写
//   <div className="tp-card" style={{ padding: 16, marginBottom: 12 }}>
// 卡标题再用 <Typography.Title level={5}> —— 标题字号/间距/描边/内边距每页各写一遍，
// 于是同一类内容在不同页面呈现出 3 种头高与 2 种内边距。观感第一条根因（没有字号层级）
// 在这一层最明显：卡标题顶多 16px，且与正文间距随手给。
//
// 规矩（与《组件化与局部滚动规范》§3.1 一致）：
//   · 壳管布局：header 48 / 分隔线 / body 内边距 20（compact 12）；
//   · 页面只管 slot：title / desc / actions / children，不写 padding、不写 margin；
//   · 不暴露 style 逃逸口（C5）：要间距用 className 上的布局类，要密度用 density。
//   · title 为空时不画 header，也不留 48px —— 纯容器场景（如包一层附件区）不凭空多一条头。
import type { ReactNode } from "react";

export interface SectionCardProps {
  /** 卡标题：单行，超出省略（完整文案进 title 属性）。 */
  title?: ReactNode;
  /** 一句口径说明：最多一行，超出省略。 */
  desc?: ReactNode;
  /** 右上角动作：最多 2 个，主按钮仍受「一屏一个 primary」约束。 */
  actions?: ReactNode;
  /** default = body 20px 内边距；compact = 12px（用于嵌套在抽屉/侧栏里的卡）。 */
  density?: "default" | "compact";
  /** body 零内边距：内嵌表格 / 树 / 列表这类自带内边距的内容用。 */
  flush?: boolean;
  /** 仅用于外部布局（如 marginTop），不允许改内部结构。 */
  className?: string;
  testId?: string;
  children?: ReactNode;
}

export default function SectionCard({
  title, desc, actions, density = "default", flush, className, testId, children,
}: SectionCardProps) {
  const hasHead = title !== undefined && title !== null && title !== "";
  const cls = [
    "tp-section",
    density === "compact" ? "tp-section--compact" : "",
    flush ? "tp-section--flush" : "",
    className ?? "",
  ].filter(Boolean).join(" ");

  return (
    <section className={cls} data-testid={testId}>
      {hasHead && (
        <header className="tp-section-head">
          <div className="tp-section-titlewrap">
            {/* h2 而不是 div：详情页的 h1 是页面名，区块是它的下级。字号由样式给，
                语义由标签给——两者不混在一起，读屏与「按标题跳转」才有层级。 */}
            <h2 className="tp-section-title" title={typeof title === "string" ? title : undefined}>
              {title}
            </h2>
            {desc ? <p className="tp-section-desc" title={typeof desc === "string" ? desc : undefined}>{desc}</p> : null}
          </div>
          {actions ? <div className="tp-section-actions">{actions}</div> : null}
        </header>
      )}
      <div className="tp-section-body">{children}</div>
    </section>
  );
}
