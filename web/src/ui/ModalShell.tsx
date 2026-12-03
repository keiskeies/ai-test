// 弹窗外壳（C2）：与抽屉同一套尺寸语言，body 独立滚动、footer 固定。
//
// 病灶：73 处 <Modal> 里 9 种宽度（480/520/560/620/640/680/720/780/860），
// 520 用了 18 次、560 用了 12 次 —— 两个"差不多但不一样"的宽度占了四成。
// 窄屏下 antd 默认 body 不滚、整页滚，footer 跟着内容跑，确认键常常被推到视口外。
//
// 规矩（§3.4）：
//   · 四档：sm 480 / md 640 / lg 840 / xl 960（xl 只给左右分栏的宽弹窗）；
//   · body 上限 = 视口高 − 240（header 56 + footer 64 + 上下留白 120），超出只滚 body；
//   · footer 右对齐、主按钮最右；空 footer 不占位。
import type { ReactNode } from "react";
import { Modal } from "antd";
import type { ModalProps } from "antd";

export type ModalSize = "sm" | "md" | "lg" | "xl";

// xl 只给「导入向导 / 配置中心 / 变更对照」这类左右分栏的宽弹窗：它们 960 宽是有原因的
// （左栏目录 + 右栏表单），压到 840 会把两栏挤成一条。
const WIDTH: Record<ModalSize, number> = { sm: 480, md: 640, lg: 840, xl: 960 };

export interface ModalShellProps extends Omit<ModalProps, "width" | "footer" | "title"> {
  size?: ModalSize;
  title?: ReactNode;
  desc?: ReactNode;
  footer?: ReactNode;
  bodyPadding?: "default" | "flush";
}

export default function ModalShell({
  size = "md", title, desc, footer, bodyPadding = "default", children, styles, ...rest
}: ModalShellProps) {
  const mergedStyles = {
    ...(styles ?? {}),
    body: {
      maxHeight: "calc(100dvh - 240px)",
      overflowY: "auto" as const,
      padding: bodyPadding === "flush" ? 0 : 20,
      ...(styles?.body ?? {}),
    },
  };
  return (
    <Modal
      {...rest}
      width={WIDTH[size]}
      title={(
        <div className="tp-shell-titlewrap">
          <span className="tp-shell-title">{title}</span>
          {desc ? <span className="tp-shell-desc">{desc}</span> : null}
        </div>
      )}
      footer={footer === undefined ? undefined : <div className="tp-shell-footer">{footer}</div>}
      styles={mergedStyles}
    >
      {children}
    </Modal>
  );
}
