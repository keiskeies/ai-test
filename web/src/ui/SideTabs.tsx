// 页内左侧竖向页签（2026-12-10 业主：「可以做成左侧 tab」→「项目管理-项目设置 也做成这样」）。
//
// 为什么是页内状态而不是路由：这类分区是「一页之内的几块内容」，切块不该动地址栏，
// 也不该往顶栏页签条加条目（业主：「内部 tab 切换为何会影响路由地址」「往 tab 上加 item 太影响整体」）。
// 需要深链进某一块时，另开独立路由，与本组件无关。
//
// 只渲染当前分区的内容：切走的块从 DOM 摘掉。配置页没有「填了一半的表单」要保，
// 换来的是 11 块内容不会同时挂轮询、同时占内存。
//
// tab 的无障碍名只取标题（desc 不进名字）：`getByRole("tab", { name: "角色" })` 这类
// 断言与读屏念出来的都是干净的两个字，而不是标题加一句说明。
import { useState, type ReactNode } from "react";
import { Select } from "antd";
import type { LucideIcon } from "lucide-react";

export type SideTabEntry = {
  /** 页内标识：只用于选中态与 testid，不是 URL。 */
  key: string;
  title: string;
  desc?: string;
  icon?: LucideIcon;
  node: ReactNode;
};

export default function SideTabs({ entries, testId, tabTestId, bodyTestId, ariaLabel }: {
  entries: SideTabEntry[];
  /** 根（整张卡）的 testid：同时罩住左侧页签与右侧内容。 */
  testId?: string;
  /** 每枚页签的 testid 前缀，实际为 `<前缀>-<key>`。 */
  tabTestId?: string;
  bodyTestId?: string;
  ariaLabel: string;
}) {
  const [activeKey, setActiveKey] = useState(entries[0]?.key ?? "");
  const active = entries.find((e) => e.key === activeKey) ?? entries[0];
  if (!active) return null;

  return (
    <div className="tp-card tp-side-card" data-testid={testId}>
      {/* 窄屏（<=900）下拉兜底：十几项竖排会吃掉内容宽度 */}
      <Select className="tp-side-select" value={active.key}
        options={entries.map((e) => ({ value: e.key, label: e.title }))}
        onChange={setActiveKey} />
      <div className="tp-side-split">
        <nav className="tp-side-nav" role="tablist" aria-label={ariaLabel}>
          {entries.map((e) => {
            const Icon = e.icon;
            return (
              <button key={e.key} type="button" role="tab" className="tp-side-tab"
                aria-label={e.title}
                data-testid={tabTestId ? tabTestId + "-" + e.key : undefined}
                aria-selected={e.key === active.key}
                onClick={() => setActiveKey(e.key)}>
                {Icon && <Icon size={16} strokeWidth={1.9} aria-hidden className="tp-side-tab-icon" />}
                <span className="tp-side-tab-text">
                  <span className="tp-side-tab-title">{e.title}</span>
                  {e.desc && <span className="tp-side-tab-desc">{e.desc}</span>}
                </span>
              </button>
            );
          })}
        </nav>
        <div className="tp-side-body" role="tabpanel" data-testid={bodyTestId}>
          {active.node}
        </div>
      </div>
    </div>
  );
}
