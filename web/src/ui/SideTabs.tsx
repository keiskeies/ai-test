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
import { useEffect, useState, type ReactNode } from "react";
import { Select } from "antd";
import type { LucideIcon } from "lucide-react";
import { useSearchParams } from "react-router-dom";

export type SideTabEntry = {
  /** 页内标识：只用于选中态与 testid，不是 URL。 */
  key: string;
  title: string;
  desc?: string;
  icon?: LucideIcon;
  node: ReactNode;
  /**
   * 左侧页签的分段标题（2026-12-13 I-3：平台治理 11 项平铺没有落点）。
   * 只在同一份 entries 里成组出现才有意义，且**顺序由数组决定、这里不重排**
   * （口径同 pages/settings.tsx:9-10：权限只决定显不显示，不重排，否则肌肉记忆失效）。
   * 不传或整表都不传时，渲染结果与加分段之前逐字节相同 —— 另一个使用方
   * pages/settings.tsx:134（项目设置 6 项）就不传。
   */
  group?: string;
};

/** 左侧页签的条目 + 分段标题。
 *
 *  写成普通函数而不是子组件，是为了「无 group 时 DOM 逐字节不变」：这里返回的是**扁平数组**，
 *  分段标题只是插在按钮之间的兄弟节点，不给按钮套任何 wrapper —— 一套件层，
 *  `.tp-side-nav` 的 `gap`/`flex-direction`（styles.css:2382-2387）就跟着变，
 *  项目设置那 6 项没带 group 也会跟着改版式。
 *
 *  分段标题用 `<div role="presentation">` 而不是 button/heading：它在 `role="tablist"` 内，
 *  但**不是** tab，也绝不能进任何 tab 的无障碍名（本文件头注钉的那条）。它是 tab 按钮的兄弟节点，
 *  而 tab 的名字来自自己的 aria-label（见下面那行 aria-label={e.title}），所以结构上就进不去。
 *  presentation 只摘掉这个 div **自身**的语义（它不是 tablist 认的那种成员，别让它冒充），
 *  不摘子节点 —— 标题那几个字仍在朗读流里，读屏用户照样知道分了几组；用 aria-hidden 才是错的
 *  （那等于只有看得见的人才知道这里分了组）。 */
function renderNavItems(entries: SideTabEntry[], tabTestId: string | undefined,
                        onSelect: (key: string) => void, activeKey: string) {
  const items: ReactNode[] = [];
  // null 而不是 undefined 当「无分组」的哨兵：`group` 缺省是 undefined，
  // 与「上一段是 undefined」比较时两者要判成同一个东西，否则首项会画一根空标题。
  let lastGroup: string | null = null;
  for (const e of entries) {
    const group = e.group ?? null;
    if (group !== lastGroup) {
      if (group) {
        items.push(<div key={"group:" + group} role="presentation" className="tp-side-tab-group"
          data-testid="tp-side-tab-group">{group}</div>);
      }
      lastGroup = group;
    }
    const Icon = e.icon;
    items.push(
      <button key={e.key} type="button" role="tab" className="tp-side-tab"
        aria-label={e.title}
        data-testid={tabTestId ? tabTestId + "-" + e.key : undefined}
        aria-selected={e.key === activeKey}
        onClick={() => onSelect(e.key)}>
        {Icon && <Icon size={16} strokeWidth={1.9} aria-hidden className="tp-side-tab-icon" />}
        <span className="tp-side-tab-text">
          <span className="tp-side-tab-title">{e.title}</span>
          {e.desc && <span className="tp-side-tab-desc">{e.desc}</span>}
        </span>
      </button>,
    );
  }
  return items;
}

type SideTabsProps = {
  entries: SideTabEntry[];
  /** 根（整张卡）的 testid：同时罩住左侧页签与右侧内容。 */
  testId?: string;
  /** 每枚页签的 testid 前缀，实际为 `<前缀>-<key>`。 */
  tabTestId?: string;
  bodyTestId?: string;
  ariaLabel: string;
  /** D846 可选深链：传了就把「当前分区」写进地址栏的 `?<urlKey>=<key>`，并从它初始化。
   *  不传的调用方（平台治理）行为与以前逐字节相同：纯页内状态、地址栏不动。
   *  默认不启用，是因为历史上业主明确说过「内部 tab 切换为何会影响路由地址」——
   *  只有明确需要可分享链接的调用方（项目设置）才开。 */
  urlKey?: string;
};


function SideTabsView({ entries, testId, tabTestId, bodyTestId, ariaLabel, activeKey, onSelect }:
  SideTabsProps & { activeKey: string; onSelect: (key: string) => void }) {
  const active = entries.find((e) => e.key === activeKey) ?? entries[0];
  if (!active) return null;

  return (
    <div className="tp-card tp-side-card" data-testid={testId}>
      {/* 窄屏（<=900）下拉兜底：十几项竖排会吃掉内容宽度 */}
      <Select className="tp-side-select" value={active.key}
        options={entries.map((e) => ({ value: e.key, label: e.title }))}
        onChange={onSelect} />
      <div className="tp-side-split">
        <nav className="tp-side-nav" role="tablist" aria-label={ariaLabel}>
          {renderNavItems(entries, tabTestId, onSelect, active.key)}
        </nav>
        <div className="tp-side-body" role="tabpanel" data-testid={bodyTestId}>
          {active.node}
        </div>
      </div>
    </div>
  );
}

export default function SideTabs(props: SideTabsProps) {
  // 两个分支各自持有自己的 hooks：不传 urlKey 时绝不碰 react-router（不少单测是裸渲染
  // SideTabs，没有 Router 上下文；无条件 useSearchParams 会直接抛）。
  return props.urlKey ? <UrlLinkedSideTabs {...props} urlKey={props.urlKey} /> : <LocalSideTabs {...props} />;
}

function LocalSideTabs(props: SideTabsProps) {
  const [activeKey, setActiveKey] = useState(props.entries[0]?.key ?? "");
  return <SideTabsView {...props} activeKey={activeKey} onSelect={setActiveKey} />;
}

function UrlLinkedSideTabs(props: SideTabsProps & { urlKey: string }) {
  const { entries, urlKey } = props;
  const [sp, setSp] = useSearchParams();
  const fromUrl = sp.get(urlKey);
  // 非法值 / 无权限的分区（entries 里没有）→ 回落第一项，与本地状态版同一口径。
  const [activeKey, setActiveKey] = useState(() =>
    (fromUrl && entries.some((e) => e.key === fromUrl)) ? fromUrl : entries[0]?.key ?? "");
  useEffect(() => {
    if (fromUrl && fromUrl !== activeKey && entries.some((e) => e.key === fromUrl)) setActiveKey(fromUrl);
  }, [fromUrl, activeKey, entries]);
  const select = (key: string) => {
    setActiveKey(key);
    const next = new URLSearchParams(sp);
    next.set(urlKey, key);
    setSp(next, { replace: true });
  };
  return <SideTabsView {...props} activeKey={activeKey} onSelect={select} />;
}
