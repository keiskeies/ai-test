// 模块页签条（G12 / D7）：一条栏解决两件常被混为一谈的事。
//
//   [项目: X ▾] [接口首页][接口管理][接口用例][同步源][场景编排][数据集][API Mock] │ [场景详情 ×][报告 ×]
//    └ 顶栏最左    └ 固定段：当前模块的二级页面（点它=切页面，关不掉）        └ 历史段：打开过的详情（可关）
//
// 业主裁定（2026-12-10，附 MeterSphere 截图）：
//  ① 「左侧是一级菜单，右侧的 tab 是各个二级页面」——侧栏只画一级模块（navMenu.moduleRoutes），
//     **二级页面由这条栏的固定段承载**；
//  ② 「顶部不要面包屑，换成 tab」——这条栏住在顶栏里（shell.tsx 的 headerContentRender），
//     顶栏内容槽 = 项目选择器 + 这条栏；面包屑（HeaderCrumbs）随之删除。
// 数据从 navMenu 现算（moduleLeavesFor），与侧栏的模块表共用同一份筛子
// （hidden / 平台页 / 项目应用开关）。菜单改名、加项、被开关关掉，条上同帧跟着变，
// 因为它读的就是菜单本身；叶子上的 `nav-*` 锚点也住在这里。
//
// 口径（诚实边界，D10 不许撒谎 UI）：
//  - URL 仍是真相：活动项永远等于当前地址；点项 = nav 到它的地址。历史段项带查询串，
//    「点回去找回当时那个带筛选的打开」能兑现；页内没写进地址的临时状态（输了没查的
//    关键词、滚到的位置）不跨页签保留——页内状态不跨页签恢复，不装作全都能恢复。
//  - 固定段没有关闭按钮：二级页面不是"打开的东西"，关掉一个二级页面是不可理解的。
//  - 详情页不新增固定项，只进历史段。高亮一律"地址精确等于这一项"，所以在 /scene/7 上
//    亮的是历史段那条 /scene/7，固定段的「场景编排」不跟着亮（它指的是列表页，不是这一页；
//    跟着亮就是两个选中项 + 一个死点击）。「当前在哪个模块下」由侧栏高亮说，这条栏不重复说。
//  - 溢出策略 = 横向滚动（条尾的「更多」下拉与 ⓘ 说明已按业主 2026-12-10 要求删除——
//    顶栏里每一格都要有用，两个只解释自己的钮不值这个位置）。不猜"最多几个页签"这种没依据的数字。
import { useEffect, useRef, useState } from "react";
import { Modal } from "antd";
import { useLocation, useNavigate } from "react-router-dom";
import { CloseOutlined } from "../ui/icons";
import { useAuth } from "../auth/store";
import { useAppEnabledFn } from "../shared/projectApps";
import { usePilot } from "../agent/store";
import { currentKey, leafOf, moduleLeavesFor } from "./navMenu";
import { usePageMeta } from "./pageMeta";
import {
  fallbackTitleFor, isTabExcluded, requestClose, setTabTitle, syncLocation, tabHasUnsaved,
  useShellTabs, useShellTabsStore,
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
  // 顶栏页签的 hover 字色：MS 的横向菜单 hover 只把字色提到 #303133（与选中同色）、
  // 底色仍是 #fff，没有色块。TestPilot 没有这一层规则时，指针压在页签上毫无反馈，
  // 「可点 / 当前页」只能靠下划线猜。这里只换字色（text-1 = 选中字色），不填底。
  const [hoverKey, setHoverKey] = useState<string | null>(null);
  const { tabs } = useShellTabs(); // 活动项按 loc.pathname 现算，不读 store 里的 activeKey
  const meta = usePageMeta((s) => s.meta);
  const pid = useAuth((s) => s.project?.id ?? null);
  const isSysAdmin = useAuth((s) => Boolean(s.user?.is_system_admin));
  // 「取不到 = 全开」的规则只在 useAppEnabledFn 里写一处，这里只是第二个消费者。
  const appEnabled = useAppEnabledFn(pid);
  navRef = nav;

  // URL → 历史段（唯一方向的同步；声明在标题 effect 之前，保证同一帧先入栈再改名）。
  // 菜单页一律不进历史（含平台治理里的资源池/版本视图这些 hidden 叶子）——
  // 它们是模块里的页，不是"打开的东西"；只有详情页（PATH_TO_KEY 未命中）才累积页签。
  useEffect(() => { syncLocation(loc.pathname, loc.search); }, [loc.pathname, loc.search]);

  // 详情页标题升级：PageHead 声明的实体名与当前路径对得上（防串味口径同 HeaderCrumbs）
  // 且它确实在历史段里时，才把菜单叶子名换成实体名。
  useEffect(() => {
    if (!meta || meta.path !== loc.pathname) return;
    const tab = useShellTabsStore.getState().tabs.find((t) => t.key === loc.pathname);
    if (!tab || tab.title === meta.title) return;
    setTabTitle(tab.key, meta.title);
  }, [meta, loc.pathname]);

  const leaves = moduleLeavesFor(loc.pathname, isSysAdmin, appEnabled);
  const fixed: BarItem[] = leaves
    // 动作叶子（Pilot 试验台）没有落点路由，画成一个不开路由的项；其余要求有 to，
    // 否则就是一个点了什么都不发生的假项（条上没有 disabled 位）。
    .filter((l) => Boolean(l.to) || l.action === "pilot")
    .map((l) => ({ key: l.to ?? "action:" + l.key, path: l.to ?? "", title: l.label,
      closable: false, testid: l.testid }));
  // 历史段只画**当前模块**的详情页（业主 2026-12-10：「为何 tab 上会多出一个不属于
  // 当前模块的 tab」）。跨模块的旧页签不再列出来——它在别的模块里出现，既点不着
  // 缘由、又是个「关掉还会自己回来」的废钮（它的回落目标就是它自己所在模块）。
  // 归属判定与面包屑/侧栏高亮同一把尺子：currentKey 的前缀回落（/scene/7 → API 测试）。
  const here = currentKey(loc.pathname);
  const hereGroup = here ? leafOf(here)?.group.key ?? "" : "";
  const ownModule = (p: string): boolean => {
    const k = currentKey(p);
    if (!k) return false;
    return (leafOf(k)?.group.key ?? "") === hereGroup;
  };
  const history: BarItem[] = tabs.filter((t) => ownModule(t.key))
    .map((t) => ({ ...t, closable: true }));
  const items: BarItem[] = [...fixed, ...history];

  // 固定段一条都没有时（菜单外地址 /me、或当前模块的可见叶子全被开关关掉），
  // 补一条**不可关**的当前页项，否则条上一条都不亮，「我在哪」就断了。
  // 不可关是因为它没有可回的列表页——关掉它没有去处，那个叉就是废的。
  //
  // 只在**固定段为空**时补，不在"当前页不在固定段里"时补：平台治理里的资源池/版本视图
  // 这类 hidden 叶子确实不在固定段上，但它们属于当前模块，固定段已经指出"你在系统设置"；
  // 再追加一条"资源池"就是业主 2026-12-10 说的「点击之后又他妈加到头部的 tab 中去」——
  // 点三张卡片，条上就多出三条。当前页的身份由侧栏高亮 + 页面自身标题说。
  const activeShown = items.some((t) => t.key === loc.pathname || t.path === loc.pathname);
  if (!activeShown && fixed.length === 0 && !isTabExcluded(loc.pathname)) {
    // D800：/workbench/todo|focus|creation、/me 这类菜单外页走不到上面那段「历史段标题升级」
    // （它们不属于任何模块，不会出现在 history 里），只拿 URL 尾段当标题就会显示 todo/focus/me。
    // 这里先认页面自己用 PageHead 声明、且 path 对得上的真标题；没声明时仍退回 URL 尾段
    // （shellTabs.test.tsx 的 /me 用例未渲染 PageHead，期望值 "me" 不变）。
    const title = meta && meta.path === loc.pathname ? meta.title : fallbackTitleFor(loc.pathname);
    items.push({ key: "current:" + loc.pathname, path: loc.pathname, title, closable: false });
  }

  // 当前项不在可视区时滚进来（页签多、切回旧页签时尤其需要，否则选中项藏在右边看不见）。
  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const activeIndex = items.findIndex((t) => t.path === loc.pathname);
  useEffect(() => {
    const box = scrollerRef.current;
    const el = box?.querySelector<HTMLElement>(`[data-testid="shell-tab-${activeIndex}"]`);
    if (!box || !el || activeIndex < 0) return;
    const b = box.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.left < b.left || r.right > b.right) {
      box.scrollLeft += r.left - b.left - (box.clientWidth - r.width) / 2;
    }
  }, [activeIndex, items.length]);

  if (items.length === 0) return null;

  return (
    // 这条栏住在顶栏里（业主 2026-12-10「顶部不要面包屑，换成 tab」）：底色与下边线
    // 归顶栏，栏自己只管「占满剩余宽度 + 内部横向滚动」。选中态用底边 2px 下划线
    // （MeterSphere 3.2.9 实测：y=37–38 的 2px #783887，宽 48px = 页签整项宽，
    //  即 padding 0 10px 的外沿；font-size 14、无加粗），不是整块填色。
    // 高度继承顶栏、不外溢：顶栏内层是 56px 的 flex 行，栏里任何一处比它高都会把
    // 整条栏顶到 y=-1（实测关闭按钮因此跑到顶栏上方、点空）。所以这里不写 height:100%，
    // 让 flex 的行高决定；内部用 align-items: stretch 但页签按钮自己不留额外高度。
    <div className="tp-shell-tabs" data-testid="shell-tabs" role="tablist" aria-label="模块导航与已打开的页面"
      style={{ display: "flex", alignItems: "stretch", flex: "1 1 auto", minWidth: 0,
        maxHeight: "var(--tp-metric-topbar-h)", boxSizing: "border-box", overflow: "hidden" }}>
      {/* 页签区横向滚动。项不设固定最大宽度：
          没有设计依据的数字（"最多几个""最宽几 px"）不写死——宽度随标题自适应，
          挤爆时靠滚动。 */}
      {/* 滚动区可聚焦：页签放不下时（1440 宽 7 个 14px 标签差 35px）键盘/滚轮也能滑；
          「更多」下拉已删，滚动本身就是兜底。 */}
      <div ref={scrollerRef} tabIndex={items.length > 0 ? 0 : -1}
        aria-label="页签（内容多时可横向滚动）"
        style={{ display: "flex", alignItems: "stretch", gap: 4, minWidth: 0, flex: "1 1 auto",
          overflowX: "auto", overflowY: "hidden", outlineOffset: -2 }}>
        {items.map((t, i) => {
          // 高亮 = 地址精确等于这一项。详情页上亮的是历史段那一项（它才是当前页）：
          // 固定段的「场景编排」指的是列表页而不是这一页，跟着亮就成了一片栏里两个
          // 选中项（tablist 只有一个选中），点它还会因"已经是当前项"变成死点击。
          // 「我在哪个模块下」由侧栏高亮说，这条栏不重复说。
          const active = t.path === loc.pathname;
          return (
            <span key={t.key}
              style={{ display: "inline-flex", alignItems: "stretch", flex: "0 0 auto" }}>
              {/* 固定段与历史段之间一道竖线：两段点下去的意义不同（切页面 vs 回到一次打开），
                  不加界线就会被读成一排同类标签，"哪些能关哪些不能"只能靠有没有 × 猜。 */}
              {i > 0 && !items[i - 1].closable && t.closable && (
                <span aria-hidden style={{ width: 1, alignSelf: "center", height: 16, margin: "0 2px",
                  background: "var(--tp-border)" }} />
              )}
              <button type="button" role="tab" aria-selected={active} data-testid={"shell-tab-" + i}
                title={t.path || t.title}
                onMouseEnter={() => setHoverKey(t.key)}
                onMouseLeave={() => setHoverKey((k) => (k === t.key ? null : k))}
                onClick={() => {
                  if (!t.path) { usePilot.getState().openWindow(); return; }
                  if (!active) nav(t.path);
                }}
                style={{
                  display: "inline-flex", alignItems: "center", minWidth: 0, background: "transparent",
                  border: "none", borderBottom: active ? "2px solid var(--tp-primary-600)" : "2px solid transparent",
                  cursor: active ? "default" : "pointer", padding: "0 10px", boxSizing: "border-box",
                  color: active || hoverKey === t.key ? "var(--tp-text-1)" : "var(--tp-text-3)",
                  fontSize: "var(--tp-fs-base)",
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
    </div>
  );
}
