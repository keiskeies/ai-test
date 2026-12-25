// D902 右侧常驻「指令面板」：对齐 MeterSphere 场景编辑页右侧的 7 类指令库。
// 分组与命令名只消费 ui/commands.ts 的三张真值表（categories / labels / descriptions），
// 本件不自带第二张映射（commandsParity 的门守的是同一口径）。点一条 = 把该类型的新命令
// 追加到步骤末尾——插入位置语义与工具条「+ 添加命令」完全一致，id 由调用方按 max+1 分配。
// 空分类（UI 列表导入）照实显示「暂无命令」，不假装有内容、也不静默蒸发。
import { Typography } from "antd";
import type { CommandCategory } from "./CommandInsertMenu";

export interface CommandPaletteProps {
  categories: readonly CommandCategory[];
  labels: Record<string, string>;
  descriptions?: Record<string, string>;
  insertable: readonly string[];
  /** 点中某条命令：宿主把它追加到步骤末尾（本件不碰步骤草稿）。 */
  onPick: (type: string) => void;
  testId?: string;
}

export default function CommandPalette({
  categories, labels, descriptions, insertable, onPick, testId = "cmd-panel",
}: CommandPaletteProps) {
  const allow = new Set(insertable);
  return (
    <aside data-testid={testId} aria-label="指令面板"
      style={{ flex: "0 0 252px", width: 252, maxWidth: "100%", border: "1px solid var(--tp-split)",
        borderRadius: 6, background: "var(--tp-bg-container)", padding: 8 }}>
      <Typography.Text strong className="tp-text-sm">指令面板</Typography.Text>
      <Typography.Text type="secondary" className="tp-text-xs" style={{ display: "block", marginBottom: 4 }}>
        点击一条命令，追加到步骤末尾
      </Typography.Text>
      <div data-testid={testId + "-list"}
        style={{ maxHeight: 480, overflowY: "auto" }}>
        {categories.map((g) => {
          const types = g.types.filter((t) => allow.has(t));
          return (
            <div key={g.key} data-testid={testId + "-cat-" + g.key}>
              <Typography.Text className="tp-text-xs" strong style={{ display: "block", marginTop: 6, color: "var(--tp-text-3)" }}>
                {g.label}（{types.length}）
              </Typography.Text>
              {types.length === 0 && (
                <Typography.Text type="secondary" className="tp-text-xs" style={{ display: "block", padding: "2px 0 2px 6px" }}>
                  暂无命令
                </Typography.Text>
              )}
              {types.map((t) => (
                <button key={t} type="button" data-testid={testId + "-cmd-" + t}
                  title={descriptions?.[t] ?? labels[t] ?? t}
                  onClick={() => onPick(t)}
                  style={{ display: "block", width: "100%", padding: "2px 6px", background: "none",
                    border: "none", cursor: "pointer", textAlign: "left" }}>
                  <Typography.Text className="tp-text-sm">{labels[t] ?? t}</Typography.Text>
                </button>
              ))}
            </div>
          );
        })}
      </div>
    </aside>
  );
}
