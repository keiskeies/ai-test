// 模块页签条（G12 / D7）：一条栏解决两件常被混为一谈的事。
//
//   [API 测试] [接口首页][接口管理][接口用例][同步源][场景编排][数据集][API Mock] │ [场景详情 ×][报告 ×]   ⌄ ⓘ
//    └ 左端模块名      └ 固定段：这个模块的二级页面（点它=切页面，关不掉）        └ 历史段：打开过的详情（可关）
//
// 业主裁定（2026-12-10，附 MeterSphere 截图）：「左侧是一级菜单，右侧的 tab 是各个二级页面」。
// 所以侧栏只画一级模块（navMenu.moduleRoutes 平铺），**二级页面由这条栏的固定段承载**——
// 数据从 navMenu 现算（moduleLeavesFor），与侧栏的模块表共用同一份筛子
// （hidden / 平台页 / 项目应用开关）。这条栏因此不是"第二套菜单"：菜单改名、加项、
// 被开关关掉，条上同帧跟着变，因为它读的就是菜单本身；叶子上的 `nav-*` 锚点也搬到了这里。
//
// 口径（诚实边界，D10 不许撒谎 UI）：
//  - URL 仍是真相：活动项永远等于当前地址；点项 = nav 到它的地址。历史段项带查询串，
//    「点回去找回当时那个带筛选的打开」能兑现；页内没写进地址的临时状态（输了没查的
//    关键词、滚到的位置）不跨页签保留——这句话写在条尾的 ⓘ 上，不装作全都能恢复。
//  - 固定段没有关闭按钮：二级页面不是"打开的东西"，关掉一个二级页面是不可理解的。
//  - 详情页不新增固定项，只进历史段。高亮一律"地址精确等于这一项"，所以在 /scene/7 上
//    亮的是历史段那条 /scene/7，固定段的「场景编排」不跟着亮（它指的是列表页，不是这一页；
//    跟着亮就是两个选中项 + 一个死点击）。「当前在哪个模块下」由侧栏高亮与左端模块名说。
//  - 溢出策略 = 横向滚动 + 尾端「更多」下拉兜底。不猜"最多几个页签"这种没依据的数字。
import { useEffect } from "react";
import { Dropdown, Modal, Tooltip } from "antd";
import { useLocation, useNavigate } from "react-router-dom";
import { CloseOutlined, DownOutlined, InfoCircleOutlined } from "../ui/icons";
import { useAuth } from "../auth/store";
import { useAppEnabledFn } from "../shared/projectApps";
import { usePilot } from "../agent/store";
import { moduleLabelFor, moduleLeavesFor } from "./navMenu";
import { usePageMeta } from "./pageMeta";
import {
  requestClose, setTabTitle, syncLocation, tabHasUnsaved, useShellTabs, useShellTabsStore,
} from "./shellTabsStore";

// closeTab 在组件外（confirm 回调里要用），nav 由组件每次渲染注入最新的一个。
let navRef: (to: string) => void = () => { /* 未挂载前不会被调到 */ };

/** 点关闭：注册过守卫的页面先确认（口径同各列表的 Modal.confirm），其余直接关。
 *  SceneEditor 这类自带 useBlocker 的页面**不注册**守卫——它会被页签关闭触发的 nav
 *  自然拦下，再注册就是同一件事问两遍（见 shellTabsStore.ts 文件头）。 */
function closeTab(key: string, path: string, title: string): void {
  const doClose = (): void => {
    const target = requestClose(key);
    if (target) navRef(target);
  };
  if (tabHasUnsaved(path)) {
    Modal.confirm({
      title: "该页面可能有未保存内容",
      content: "关闭页签「" + title + "」会离开这个页面，未保存的修改可能丢失。确定关闭？",
      okText: "仍要关闭",
      cancelText: "留在页面",
      okButtonProps: { danger: true },
      onOk: doClose,
    });
    return;
  }
  doClose();
}

/** 固定段与历史段共用的项形状（固定段不可关，所以 closable 为假）。
 *  testid 只固定段有：它是叶子 `nav-*` 锚点的新家（侧栏 2026-12-10 起只画一级模块，
 *  二级项的锚点跟着叶子搬到这条栏上——锚点 id 一字未动，只是换了呈现层）。 */
type BarItem = { key: string; path: string; title: string; closable: boolean; testid?: string };

export default function ShellTabs() {
  const nav = useNavigate();
  const loc = useLocation();
  const { tabs } = useShellTabs(); // 活动项按 loc.pathname 现算，不读 store 里的 activeKey
  const meta = usePageMeta((s) => s.meta);
  const pid = useAuth((s) => s.project?.id ?? null);
  const isSysAdmin = useAuth((s) => Boolean(s.user?.is_system_admin));
  // 「取不到 = 全开」的规则只在 useAppEnabledFn 里写一处，这里只是第二个消费者。
  const appEnabled = useAppEnabledFn(pid);
  navRef = nav;

  // URL → 历史段（唯一方向的同步；声明在标题 effect 之前，保证同一帧先入栈再改名）。
  useEffect(() => { syncLocation(loc.pathname, loc.search); }, [loc.pathname, loc.search]);

  // 详情页标题升级：PageHead 声明的实体名与当前路径对得上（防串味口径同 HeaderCrumbs）
  // 且它确实在历史段里时，才把菜单叶子名换成实体名。
  useEffect(() => {
    if (!meta || meta.path !== loc.pathname) return;
    const tab = useShellTabsStore.getState().tabs.find((t) => t.key === loc.pathname);
    if (!tab || tab.title === meta.title) return;
    setTabTitle(tab.key, meta.title);
  }, [meta, loc.pathname]);

  const moduleLabel = moduleLabelFor(loc.pathname);
  const leaves = moduleLeavesFor(loc.pathname, isSysAdmin, appEnabled);
  const fixed: BarItem[] = leaves
    // 动作叶子（Pilot 试验台）没有落点路由，画成一个不开路由的项；其余要求有 to，
    // 否则就是一个点了什么都不发生的假项（条上没有 disabled 位）。
    .filter((l) => Boolean(l.to) || l.action === "pilot")
    .map((l) => ({ key: l.to ?? "action:" + l.key, path: l.to ?? "", title: l.label,
      closable: false, testid: l.testid }));
  const history: BarItem[] = tabs.map((t) => ({ ...t, closable: true }));
  const items: BarItem[] = [...fixed, ...history];

  if (items.length === 0) return null;

  const moreItems = {
    items: items.map((t, i) => ({
      key: String(i),
      label: <span style={{ display: "block", maxWidth: "16em", overflow: "hidden",
        textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.title}</span>,
    })),
    onClick: ({ key }: { key: string }) => {
      const t = items[Number(key)];
      if (!t) return;
      if (!t.path) { usePilot.getState().openWindow(); return; }
      if (t.path !== loc.pathname) nav(t.path);
    },
  };

  return (
    <div className="tp-shell-tabs" data-testid="shell-tabs" role="tablist" aria-label="模块导航与已打开的页面"
      style={{
        display: "flex", alignItems: "center", flex: "0 0 auto", minWidth: 0,
        background: "var(--tp-bg-container)", borderBottom: "1px solid var(--tp-border)",
      }}>
      {/* 左端模块名：固定段那一排是"哪个模块的二级菜单"，不写模块名时七个裸标签
          读起来像一堆并列的页，看不出它们同属一处（菜单组标签是 navMenu 唯一的模块名）。 */}
      {moduleLabel && (
        <span data-testid="shell-tabs-module" style={{
          flex: "0 0 auto", padding: "0 8px", color: "var(--tp-text-3)", fontSize: "var(--tp-fs-sm)",
          whiteSpace: "nowrap", borderRight: "1px solid var(--tp-border)", alignSelf: "stretch",
          display: "inline-flex", alignItems: "center",
        }}>{moduleLabel}</span>
      )}
      {/* 页签区横向滚动；「更多 / ⓘ」钉在右端不跟着滚。项不设固定最大宽度：
          没有设计依据的数字（"最多几个""最宽几 px"）不写死——宽度随标题自适应，
          挤爆时靠滚动 + 下拉兜底（真浏览器量测见交付说明「未实测」）。 */}
      <div style={{ display: "flex", alignItems: "stretch", gap: 4, minWidth: 0,
        padding: "4px 4px 0", overflowX: "auto", overflowY: "hidden" }}>
        {items.map((t, i) => {
          // 高亮 = 地址精确等于这一项。详情页上亮的是历史段那一项（它才是当前页）：
          // 固定段的「场景编排」指的是列表页而不是这一页，跟着亮就成了一片栏里两个
          // 选中项（tablist 只有一个选中），点它还会因"已经是当前项"变成死点击。
          // 「我在哪个菜单项下」由侧栏的高亮与左端模块名说，这条栏不重复说。
          const active = t.path === loc.pathname;
          return (
            <span key={t.key}
              style={{
                display: "inline-flex", alignItems: "center", flex: "0 0 auto",
                background: active ? "var(--tp-bg-selected)" : "transparent",
                borderRadius: "var(--tp-radius-sm) var(--tp-radius-sm) 0 0",
              }}>
              {/* 固定段与历史段之间一道竖线：两段点下去的意义不同（切页面 vs 回到一次打开），
                  不加界线就会被读成一排同类标签，"哪些能关哪些不能"只能靠有没有 × 猜。 */}
              {i > 0 && !items[i - 1].closable && t.closable && (
                <span aria-hidden style={{ width: 1, alignSelf: "stretch", margin: "4px 2px",
                  background: "var(--tp-border)" }} />
              )}
              <button type="button" role="tab" aria-selected={active} data-testid={"shell-tab-" + i}
                title={t.path || t.title}
                onClick={() => {
                  if (!t.path) { usePilot.getState().openWindow(); return; }
                  if (!active) nav(t.path);
                }}
                style={{
                  display: "inline-flex", alignItems: "center", minWidth: 0, border: "none", background: "transparent",
                  cursor: active ? "default" : "pointer", padding: "3px 6px 4px",
                  color: active ? "var(--tp-text-1)" : "var(--tp-text-3)", fontSize: "var(--tp-fs-sm)",
                }}>
                <span data-testid={t.testid} style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.title}</span>
              </button>
              {t.closable && (
                <button type="button" aria-label={"关闭页签 " + t.title} data-testid={"shell-tab-close-" + i}
                  className="tp-iconbtn"
                  onClick={() => closeTab(t.key, t.path, t.title)}
                  style={{ border: "none", background: "transparent", cursor: "pointer", padding: "0 4px",
                    color: "var(--tp-text-4)", display: "inline-flex", alignItems: "center" }}>
                  <CloseOutlined size={11} />
                </button>
              )}
            </span>
          );
        })}
      </div>
      <Dropdown menu={moreItems} trigger={["click"]}>
        <button type="button" className="tp-iconbtn" data-testid="shell-tabs-more" aria-label="查看全部页签"
          title="查看全部页签（页签太多时从这里跳）"
          style={{ border: "none", background: "transparent", cursor: "pointer", color: "var(--tp-text-3)",
            display: "inline-flex", alignItems: "center", gap: 2, flex: "0 0 auto", margin: "0 2px" }}>
          <DownOutlined size={12} />
        </button>
      </Dropdown>
      <Tooltip title={
        "左边一排是当前模块的二级菜单（项目开关关掉就不出现）；"
        + "竖线右边是本窗口打开过的页面，地址栏仍是唯一真相：点页签恢复它的地址（含筛选参数）；"
        + "页内没写进地址的临时状态（未提交的输入、滚动位置）不跨页签保留。"
      }>
        <button type="button" className="tp-iconbtn" data-testid="shell-tabs-note" aria-label="页签条说明"
          style={{ border: "none", background: "transparent", cursor: "help", color: "var(--tp-text-4)",
            display: "inline-flex", alignItems: "center", flex: "0 0 auto", marginRight: 6 }}>
          <InfoCircleOutlined size={13} />
        </button>
      </Tooltip>
    </div>
  );
}
