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
import { useEffect, useRef } from "react";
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
  /**
   * 有未保存修改（P0-6）。为 true 时：一切经 antd 关闭路径（遮罩 / × / Esc / 调用方
   * 自己的取消按钮走 onCancel）先过一道 Modal.confirm；同时自动挂 beforeunload，
   * 刷新/关标签页由浏览器拦。为 false/缺省时行为与加这个 prop 之前逐字节相同。
   */
  dirty?: boolean;
}

export default function ModalShell({
  size = "md", title, desc, footer, bodyPadding = "default", dirty, children, styles, open, onCancel, ...rest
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

  // beforeunload 选「dirty 自动挂」而非另开 blockUnload prop：理由与 DrawerShell 同条
  // 注释一致——dirty 已是「有未落盘修改」的完整判断，再加开关只会造出说谎组合。
  useEffect(() => {
    if (!open || !dirty) return;
    const block = (e: BeforeUnloadEvent) => {
      e.preventDefault(); // Chrome 60+/Firefox 44+ 认 preventDefault
      e.returnValue = ""; // 老 Safari / IE 只认给 returnValue 赋空串
    };
    window.addEventListener("beforeunload", block);
    return () => window.removeEventListener("beforeunload", block);
  }, [open, dirty]);

  // 确认框同时只许一个 + 放弃时调最新闭包：实现与理由见 DrawerShell 同名注释。
  const confirmInFlight = useRef(false);
  const cancelCbRef = useRef(onCancel);
  cancelCbRef.current = onCancel;

  function requestClose(e: Parameters<NonNullable<ModalProps["onCancel"]>>[0]): void {
    if (!dirty) { onCancel?.(e); return; } // 不脏：与拦截前的调用逐字相同
    if (confirmInFlight.current) return;
    confirmInFlight.current = true;
    // 文案与 DrawerShell 逐字相同：离开确认不该因为宿主是抽屉还是弹窗而换说法。
    Modal.confirm({
      centered: true,
      title: "放弃未保存的修改？",
      content: "关闭后这次编辑不会保存，重新打开会回到上次保存的内容。",
      okText: "放弃修改",
      cancelText: "继续编辑",
      okButtonProps: { danger: true, "data-testid": "shell-leave-confirm-discard" } as never,
      cancelButtonProps: { "data-testid": "shell-leave-confirm-keep" } as never,
      onOk: () => {
        confirmInFlight.current = false;
        cancelCbRef.current?.(e);
      },
      onCancel: () => {
        confirmInFlight.current = false; // 继续编辑：弹窗保持打开，一个字都不动
      },
    });
  }

  return (
    <Modal
      {...rest}
      open={open}
      // dirty 缺省时原样透传 onCancel（连函数引用都不换），保证既有调用方零变化。
      onCancel={dirty ? requestClose : onCancel}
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
