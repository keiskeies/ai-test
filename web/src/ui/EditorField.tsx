import type { ReactNode } from "react";
import { Tooltip } from "antd";

/** 全屏记录编辑器（接口 / 功能用例 / 缺陷）的字段壳：标签 12/500、必填点红、提示退一档。
 *  三处编辑器共用同一份 DOM，免得「同一个标签在三个页面三套字号」。
 *  D1200：hintTip 让长提示收成标签旁的一枚「?」——鼠标悬停/键盘聚焦才展开，字段行不再被
 *  两三行说明撑高（MS 基本信息一屏六行，本地左栏原来被提示撑到要滚动）。默认仍平铺。 */
export default function EditorField({ label, required, hint, hintTip, children }: {
  label: string; required?: boolean; hint?: ReactNode; hintTip?: boolean; children: ReactNode;
}) {
  return (
    <div className="tp-field">
      <div className="tp-field-label">
        <span>{label}</span>
        {required && <span className="tp-field-req" aria-hidden>*</span>}
        {hintTip && hint && (
          <Tooltip title={hint}>
            <span className="tp-field-tip" tabIndex={0} role="img"
              aria-label={typeof hint === "string" ? "提示：" + hint : "字段提示"}>?</span>
          </Tooltip>
        )}
      </div>
      {children}
      {hint && !hintTip && <div className="tp-field-hint">{hint}</div>}
    </div>
  );
}
