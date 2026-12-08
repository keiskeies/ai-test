// 全局多页签栏（G12 / D7 / §6.7）：本浏览器标签页内导航历史的可视化条。
// 状态与规则全部在 shellTabsStore.ts，这里只画与接线（挂载补丁见给 leader 的清单）。
// （状态文件原名 shellTabs.ts，与 ShellTabs.tsx 在 Windows 不区分大小写的文件系统上
//   解析成同一个模块——实测 vite import "./ShellTabs" 拿到的是状态层模块，故改名。）
//
// 口径（诚实边界，D10 不许撒谎 UI）：
//  - URL 仍是真相：活动页签永远等于当前地址；点页签 = nav 到它记录的地址（含查询串）。
//  - 「打开 5 个页签不丢状态」能兑现的是**地址级**状态：筛选写进了 URL query 的页面
//    （本仓深链口径 ?detail= / ?run=）切回来就在；页内没写进地址的临时状态（输了没查
//    的关键词、滚到的位置）不会跨页签保留——这句话就写在条尾的 ⓘ 上，不装作全都能恢复。
//  - 标题不建第二套路由名表：列表/详情回落 navMenu 的叶子名（trailFor），详情页激活时
//    再吃 PageHead → usePageMeta 的现报标题（实体名升级路径，不改任何详情页）。
//  - 溢出策略 = 横向滚动（原生滚动条，样式走全局 token）+ 尾端「更多页签」下拉兜底；
//    不猜「最多几个页签」这种没依据的数字，条自适应内容宽度。
import { useEffect } from "react";
import { Dropdown, Modal, Tooltip } from "antd";
import { useLocation, useNavigate } from "react-router-dom";
import { CloseOutlined, DownOutlined, InfoCircleOutlined } from "../ui/icons";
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

export default function ShellTabs() {
  const nav = useNavigate();
  const loc = useLocation();
  const { tabs, activeKey } = useShellTabs();
  const meta = usePageMeta((s) => s.meta);
  navRef = nav;

  // URL → 页签（唯一方向的同步；声明在标题 effect 之前，保证同一帧先入栈再改名）。
  useEffect(() => { syncLocation(loc.pathname, loc.search); }, [loc.pathname, loc.search]);

  // 详情页标题升级：PageHead 声明的实体名与当前路径对得上（防串味口径同 HeaderCrumbs）
  // 且页签可关（= 详情/菜单外页）时，才把菜单叶子名换成实体名；列表固定页签恒用菜单名。
  useEffect(() => {
    if (!meta || meta.path !== loc.pathname) return;
    const tab = useShellTabsStore.getState().tabs.find((t) => t.key === loc.pathname);
    if (!tab || !tab.closable || tab.title === meta.title) return;
    setTabTitle(tab.key, meta.title);
  }, [meta, loc.pathname]);

  if (tabs.length === 0) return null;

  const moreItems = {
    items: tabs.map((t, i) => ({
      key: String(i),
      label: <span style={{ display: "block", maxWidth: "16em", overflow: "hidden",
        textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.title}</span>,
    })),
    onClick: ({ key }: { key: string }) => {
      const t = tabs[Number(key)];
      if (t && t.key !== activeKey) nav(t.path);
    },
  };

  return (
    <div className="tp-shell-tabs" data-testid="shell-tabs" role="tablist" aria-label="已打开的页面"
      style={{
        display: "flex", alignItems: "center", flex: "0 0 auto", minWidth: 0,
        background: "var(--tp-bg-container)", borderBottom: "1px solid var(--tp-border)",
      }}>
      {/* 页签区横向滚动；「更多 / ⓘ」钉在右端不跟着滚。页签不设固定最大宽度：
          没有设计依据的数字（"最多几个""最宽几 px"）不写死——宽度随标题自适应，
          挤爆时靠滚动 + 下拉兜底（真浏览器量测在 Wave 3 收口，见交付报告「未实测」）。 */}
      <div style={{ display: "flex", alignItems: "stretch", gap: 4, minWidth: 0,
        padding: "4px 4px 0", overflowX: "auto", overflowY: "hidden" }}>
        {tabs.map((t, i) => {
          const active = t.key === activeKey;
          return (
            <span key={t.key}
              style={{
                display: "inline-flex", alignItems: "center", flex: "0 0 auto",
                background: active ? "var(--tp-bg-selected)" : "transparent",
                borderRadius: "var(--tp-radius-sm) var(--tp-radius-sm) 0 0",
              }}>
              <button type="button" role="tab" aria-selected={active} data-testid={"shell-tab-" + i}
                title={t.path}
                onClick={() => { if (!active) nav(t.path); }}
                style={{
                  display: "inline-flex", alignItems: "center", minWidth: 0, border: "none", background: "transparent",
                  cursor: active ? "default" : "pointer", padding: "3px 6px 4px",
                  color: active ? "var(--tp-text-1)" : "var(--tp-text-3)", fontSize: "var(--tp-fs-sm)",
                }}>
                <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{t.title}</span>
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
        "页签记录本窗口的打开历史，地址栏仍是唯一真相：点页签恢复它的地址（含筛选参数）；"
        + "页内没写进地址的临时状态（未提交的输入、滚动位置）不跨页签保留。"
      }>
        <button type="button" className="tp-iconbtn" data-testid="shell-tabs-note" aria-label="页签恢复范围说明"
          style={{ border: "none", background: "transparent", cursor: "help", color: "var(--tp-text-4)",
            display: "inline-flex", alignItems: "center", flex: "0 0 auto", marginRight: 6 }}>
          <InfoCircleOutlined size={13} />
        </button>
      </Tooltip>
    </div>
  );
}
