// 抽屉外壳（C2）：全站抽屉的宽度只允许四档 + 全屏，footer 一律走同一条停靠带。
//
// 病灶：14 处 <Drawer> 用了 7 种数字宽度（380/480/520/560/640/720/880）+ 3 处 100% + 3 处变量，
// 同一个"编辑表单"在缺陷页是全屏、在通知渠道页 520、在定时任务页 560——用户每开一个抽屉
// 都要重新适应宽度与内边距。footer 也各写各的（有的自带 marginTop、有的裸放按钮）。
//
// 规矩（《组件化与局部滚动规范》§3.4）：
//   · 宽度四档：sm 480 / md 640 / lg 800 / xl 1000 / full 100%，不再接受字面量；
//   · header 由 antd 负责（标题 + desc），body 是唯一滚动区（antd 默认行为，这里只统一 padding）；
//   · footer 固定 64 高、右对齐、上方 1px 分隔——不滚、不随内容走。
import type { ReactNode } from "react";
import { Drawer } from "antd";
import type { DrawerProps } from "antd";

export type DrawerSize = "sm" | "md" | "lg" | "xl" | "full";

const WIDTH: Record<DrawerSize, number | string> = {
  sm: 480,
  md: 640,
  lg: 800,
  xl: 1000,
  full: "100%",
};

export interface DrawerShellProps extends Omit<DrawerProps, "width" | "size" | "footer" | "title"> {
  size?: DrawerSize;
  title?: ReactNode;
  /** 一句话口径：放在标题下方 12px，不影响 header 高度分配。 */
  desc?: ReactNode;
  /** 底部动作条：右对齐，主按钮放最后。 */
  footer?: ReactNode;
  /** flush = body 零 padding（内嵌表格/编辑器时用）。 */
  bodyPadding?: "default" | "flush";
}

export default function DrawerShell({
  size = "md", title, desc, footer, bodyPadding = "default", children, styles, ...rest
}: DrawerShellProps) {
  // 只合并 body.padding，不整体替换 styles：调用方给的 header/footer 样式要保留
  const mergedStyles = {
    ...(styles ?? {}),
    body: { padding: bodyPadding === "flush" ? 0 : 20, ...(styles?.body ?? {}) },
  };
  return (
    <Drawer
      {...rest}
      width={WIDTH[size]}
      title={(
        <div className="tp-shell-titlewrap">
          <span className="tp-shell-title">{title}</span>
          {desc ? <span className="tp-shell-desc">{desc}</span> : null}
        </div>
      )}
      footer={footer ? <div className="tp-shell-footer">{footer}</div> : null}
      styles={mergedStyles}
    >
      {children}
    </Drawer>
  );
}
