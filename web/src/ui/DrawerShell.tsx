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
import { useEffect, useRef } from "react";
import type { ReactNode } from "react";
import { Drawer, Modal } from "antd";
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
  /**
   * 有未保存修改（P0-6）。为 true 时：一切经 antd 关闭路径（遮罩 / × / Esc / 调用方
   * 自己的取消按钮走 onClose）先过一道 Modal.confirm；同时自动挂 beforeunload，
   * 刷新/关标签页由浏览器拦。为 false/缺省时行为与加这个 prop 之前逐字节相同。
   */
  dirty?: boolean;
}

export default function DrawerShell({
  title, desc, footer, bodyPadding = "default", dirty, children, styles, open, onClose, ...rest
}: DrawerShellProps) {
  // 只合并 body.padding，不整体替换 styles：调用方给的 header/footer 样式要保留
  const mergedStyles = {
    ...(styles ?? {}),
    body: { padding: bodyPadding === "flush" ? 0 : 20, ...(styles?.body ?? {}) },
  };

  // beforeunload 选「dirty 自动挂」而不是另开 blockUnload prop：dirty 本身就是
  // 「页面里有没落盘的修改」这句判断，调用方算它时已经做完了比对；再加一个开关
  // 只会造出两种说谎状态——dirty=true 但没 block（刷新照丢数据）、block=true 但
  // 不 dirty（没改也拦人）。P0-6 计划原文也是「三处各自算 dirty…同时挂 beforeunload」，
  // 挂的动作由 Shell 统一兑现，调用方没有忘记的余地。
  useEffect(() => {
    if (!open || !dirty) return;
    const block = (e: BeforeUnloadEvent) => {
      e.preventDefault(); // Chrome 60+/Firefox 44+ 认 preventDefault
      e.returnValue = ""; // 老 Safari / IE 只认给 returnValue 赋空串
    };
    window.addEventListener("beforeunload", block);
    return () => window.removeEventListener("beforeunload", block);
  }, [open, dirty]);

  // 确认框只许同时存在一个：确认框本身带遮罩，正常操作下点不到身后的抽屉，但
  // 快速连点 ×/遮罩或 Esc 与点击并发时，Modal.confirm 每次调用都新建一个实例，
  // 会叠出两三层一模一样的确认。实例是命令式创建的（不归本组件的渲染树管），
  // 所以用 ref 记「已有一个在飞」，落定（onOk/onCancel 两条路都会走到）即复位。
  const confirmInFlight = useRef(false);
  // 放弃时要执行的关闭回调走 ref：确认框在飞期间父组件重渲染换了 onClose 闭包，
  // 用户点「放弃修改」时必须调**当时最新**的那一个，不是弹出时刻的旧闭包。
  const closeCbRef = useRef(onClose);
  closeCbRef.current = onClose;

  function requestClose(e: Parameters<NonNullable<DrawerProps["onClose"]>>[0]): void {
    if (!dirty) { onClose?.(e); return; } // 不脏：与拦截前的调用逐字相同
    if (confirmInFlight.current) return;
    confirmInFlight.current = true;
    // 文案纪律（§13 文案条）：标题动宾、说清代价；正文给「丢了什么、还能不能找回」，
    // 不写「确定吗」这种不含信息的问句。主按钮=危险动作（放弃）标红，次按钮=留在原地。
    Modal.confirm({
      centered: true,
      title: "放弃未保存的修改？",
      content: "关闭后这次编辑不会保存，重新打开会回到上次保存的内容。",
      okText: "放弃修改",
      cancelText: "继续编辑",
      // testid 是冻结锚点（验收与 e2e 用），两个 Shell 共用同一对：同一时刻全站
      // 只会有一个离开确认在飞，不存在两个 Shell 的确认同框的场景。
      okButtonProps: { danger: true, "data-testid": "shell-leave-confirm-discard" } as never,
      cancelButtonProps: { "data-testid": "shell-leave-confirm-keep" } as never,
      onOk: () => {
        confirmInFlight.current = false;
        closeCbRef.current?.(e);
      },
      onCancel: () => {
        confirmInFlight.current = false; // 继续编辑：抽屉保持打开，一个字都不动
      },
    });
  }

  return (
    <Drawer
      {...rest}
      open={open}
      // dirty 缺省时原样透传 onClose（连函数引用都不换），保证 100+ 调用方零变化。
      onClose={dirty ? requestClose : onClose}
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
