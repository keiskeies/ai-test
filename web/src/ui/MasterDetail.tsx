// 主从两栏（左树卡 / 右列）的唯一写法。口径与 api.tsx 一致，2026-11-22 起被 11 个页面各抄一份：
//   · .tp-fill 吃满页框；wrap={false}——多行弹性容器的行高按内容算，交叉轴没有确定高度可解；
//   · 左列定宽 288（metrics.asideW），右列 flex 基准必须是 0（`auto` 会拿表格 max-content
//     当基准，288 + 宽表 > 行宽时 antd Row 会把右列折到下一行、横跨全宽）；
//   · 两列都挂 .tp-fill-side：同一套 flex 列语义，卡体吃满列高，底边对齐。
//
// 页面只传两个 slot：side（一般是左侧 Card + ModuleTree）与 children（右侧 ListPanel）。
import { Col, Row } from "antd";
import type { CSSProperties, ReactNode } from "react";
import "./sideDrag.css";
import { useResizableSide } from "./useResizableSide";

export interface MasterDetailRowProps {
  side?: ReactNode;
  /** 左列宽度；默认 288（metrics.asideW，2026-12-04 模块分隔审计的统一值）。 */
  sideWidth?: number | string;
  /** 左列额外样式（窄屏收成 120 的抽屉入口等）。 */
  sideStyle?: CSSProperties;
  children: ReactNode;
  /** 右列额外样式（一般不需要）。 */
  bodyStyle?: CSSProperties;
  /** D1670：左栏可拖拽（opt-in；不传时布局与 D1200 系列完全一致）。拖出来的是 px 绝对值。 */
  resizable?: boolean;
  /** 拖拽宽度偏好键（usePersistedUiState，落盘为 tp.ui.<project>.<key>）。 */
  sideStorageKey?: string;
  /** 偏好按项目隔离的 project id（不传时落 _global 档）。 */
  projectId?: string | null;
  /** 拖拽把手 aria-label，默认「调整左栏宽度」。 */
  dragLabel?: string;
}

/** 只画 Row/Col 这一行：给外层已有自己的 .tp-fill 容器的页面（如带页签条的场景页）用。 */
export function MasterDetailRow({
  side, sideWidth = 288, sideStyle, children, bodyStyle,
  resizable = false, sideStorageKey, projectId, dragLabel,
}: MasterDetailRowProps) {
  // hook 无条件调用（纪律：不许按 resizable 条件调）；enabled 为 false 时不渲染把手、只有
  // 键盘/指针处理器不被调用——默认宽度仍走 sideWidth，存量调用点零变化。
  const resize = useResizableSide({
    storageKey: sideStorageKey ?? "master-detail.side.width",
    defaultWidth: typeof sideWidth === "number" ? sideWidth : 288,
    projectId,
    label: dragLabel,
    enabled: resizable && !!side,
  });
  const effectiveWidth: number | string = resizable && typeof sideWidth === "number" ? resize.width : sideWidth;
  return (
    <Row gutter={0} wrap={false}
      style={{ flex: "1 1 auto", minHeight: 0, gap: "var(--tp-metric-col-gap)", position: "relative" }}>
      {side ? (
        <Col flex={typeof effectiveWidth === "number" ? `${effectiveWidth}px` : effectiveWidth}
          className="tp-fill-side" style={sideStyle}>
          {side}
        </Col>
      ) : null}
      {side && resizable && typeof sideWidth === "number" ? (
        // 绝对定位于左列右缘与列间距的中点：作为 flex 子项会多消耗两段 gap，把右表挤窄 26px。
        <div data-testid="md-side-drag" className="tp-side-drag"
          style={{ left: `calc(${resize.width}px + var(--tp-metric-col-gap) / 2)` }}
          {...resize.handleProps} />
      ) : null}
      <Col flex="1 1 0" className="tp-fill-body tp-fill-side"
        style={{ minWidth: 0, ...bodyStyle }}>
        {children}
      </Col>
    </Row>
  );
}

export type MasterDetailProps = MasterDetailRowProps;

export default function MasterDetail(props: MasterDetailProps) {
  return (
    <div className="tp-fill">
      <MasterDetailRow {...props} />
    </div>
  );
}
