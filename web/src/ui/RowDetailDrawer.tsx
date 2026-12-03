// 行详情抽屉（2026-12-03 UX 规范 §4.3）：列表行不离开上下文就能看完一条记录。
//
// 只做「看」：字段由页面以 {label, value} 提供；需要编辑/完整操作时走 footer 的
// 「打开完整详情」（整页）。这样列表页不必复制详情页的表单与权限逻辑。
import type { ReactNode } from "react";
import { Button } from "antd";
import DrawerShell from "./DrawerShell";

export interface RowDetailField {
  label: string;
  value: ReactNode;
  /** 占整行（描述这类长文本）。 */
  wide?: boolean;
}

export interface RowDetailDrawerProps {
  open: boolean;
  onClose: () => void;
  title: ReactNode;
  /** 标题下的一行状态/元信息（可选）。 */
  meta?: ReactNode;
  fields: RowDetailField[];
  /** 长文本区块（描述/步骤等），可选。 */
  body?: ReactNode;
  /** 「打开完整详情」；不传则只显示关闭。 */
  onOpenFull?: () => void;
  testId?: string;
}

export default function RowDetailDrawer({
  open, onClose, title, meta, fields, body, onOpenFull, testId = "row-detail",
}: RowDetailDrawerProps) {
  return (
    <DrawerShell
      open={open}
      onClose={onClose}
      size="md"
      title={title}
      desc={meta}
      footer={(
        <>
          <Button onClick={onClose}>关闭</Button>
          {onOpenFull && <Button type="primary" onClick={onOpenFull}>打开完整详情</Button>}
        </>
      )}
    >
      <div data-testid={testId}>
      <dl className="tp-detail-fields">
        {fields.map((f) => (
          <div className={"tp-detail-field" + (f.wide ? " tp-detail-field--wide" : "")} key={f.label}>
            <dt>{f.label}</dt>
            <dd>{f.value ?? "—"}</dd>
          </div>
        ))}
      </dl>
      {body ? <div className="tp-detail-body">{body}</div> : null}
      </div>
    </DrawerShell>
  );
}
