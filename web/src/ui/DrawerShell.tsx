// 抽屉外壳（C2）：全站右侧抽屉一律 70% 页宽，footer 一律走同一条停靠带。
//
// 病灶演进：早先 14 处 <Drawer> 用了 7 种数字宽度（380/480/520/560/640/720/880）+ 3 处 100%，
// 于是收成 sm/md/lg/xl/full 五档。2026-12-11 业主裁定「右侧抽屉都做成页面 70% 宽度，现在太窄了」
// ——分档解决的是「不一致」，但四档全都偏窄，读表格和表单还是要在窄栏里滚。既然只留一个宽度，
// 档位本身就没有承载物了，size 参数一并删除，不再给调用方留"选错档"的机会。
//
// 规矩（《组件化与局部滚动规范》§3.4）：
//   · 宽度一律 DRAWER_WIDTH；窄屏由 styles.css 的 .ant-drawer-content-wrapper max-width 兜底；
//   · header 由 antd 负责（标题 + desc），body 是唯一滚动区（antd 默认行为，这里只统一 padding）；
//   · footer 固定 64 高、右对齐、上方 1px 分隔——不滚、不随内容走。
import type { ReactNode } from "react";
import { Drawer } from "antd";
import type { DrawerProps } from "antd";

/** 右侧抽屉占页宽的七成：左边留三成做上下文，容器随视口伸缩不再定死像素。 */
const DRAWER_WIDTH = "70%";

export interface DrawerShellProps extends Omit<DrawerProps, "width" | "size" | "footer" | "title"> {
  title?: ReactNode;
  /** 一句话口径：放在标题下方 12px，不影响 header 高度分配。 */
  desc?: ReactNode;
  /** 底部动作条：右对齐，主按钮放最后。 */
  footer?: ReactNode;
  /** flush = body 零 padding（内嵌表格/编辑器时用）。 */
  bodyPadding?: "default" | "flush";
}

export default function DrawerShell({
  title, desc, footer, bodyPadding = "default", children, styles, ...rest
}: DrawerShellProps) {
  // 只合并 body.padding，不整体替换 styles：调用方给的 header/footer 样式要保留
  const mergedStyles = {
    ...(styles ?? {}),
    body: { padding: bodyPadding === "flush" ? 0 : 20, ...(styles?.body ?? {}) },
  };
  return (
    <Drawer
      {...rest}
      width={DRAWER_WIDTH}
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
