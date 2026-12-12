// 页签下的页面做成「渐隐渐显的 swiper」（业主 2026-12-10）：
// 所有打开过的页面同时挂载、叠在同一块区域，非当前的只把 opacity 降到 0、
// visibility 收掉——**不卸载**。所以切走再切回来，筛选、滚动位置、填了一半的表单
// 都还在原处，只是淡入淡出一下。
//
// 为什么不能用 <Outlet />：它是按地址匹配渲染的，地址一变 React 就把旧匹配整棵卸载。
// 这里给每个页面各开一个 pane，pane 把 `useRoutes` 的 location 钉在**自己打开那一刻**
// 的地址上，再用 LocationContext 覆盖给子树——否则隐藏着的 pane 里所有 useLocation()
// 都会读到地址栏的当前值（/api 的列表页会拿 /defects 的筛选参数去发请求）。
//
// 与路由本身的关系：路由表仍是 app.tsx 里那一份（shellRoutes），pane 只借它做匹配；
// 导航、useBlocker、页签高亮全照旧走地址栏，这一层只影响**渲染**。
import { useMemo } from "react";
import { UNSAFE_LocationContext, useLocation, useRoutes } from "react-router-dom";
import type { Location, NavigationType, RouteObject } from "react-router-dom";

/** 叠在下面的非当前页：仍挂载，只是看不见、也点不到。 */
const HIDDEN: React.CSSProperties = {
  opacity: 0,
  visibility: "hidden",
  pointerEvents: "none",
  transition: "opacity .18s ease",
};

function Pane({ pane, active, routes }: { pane: Location; active: boolean; routes: RouteObject[] }) {
  // 注意：pane 是「当前分组里最新一次地址」。切到同组的另一条子路由时，调用方给的是
  // 新对象、key 不变，所以这里会重渲染——布局里的 aria-current 才能跟上。
  const element = useRoutes(routes, pane);
  // navigationType 只用于「这一次是 push/replace/pop」这类读数；pane 里的页面不依赖它。
  // 给 POP 表示「这是已经打开着的一页」。
  const ctx = useMemo(
    () => ({ location: pane, navigationType: "POP" as NavigationType }),
    [pane],
  );
  return (
    <UNSAFE_LocationContext.Provider value={ctx}>
      <div className="tp-pane" data-pane={pane.pathname} data-active={active ? "1" : "0"}
        aria-hidden={active ? undefined : true}
        style={{ position: "absolute", inset: 0, overflow: "hidden auto", scrollbarGutter: "stable",
          ...(active ? { opacity: 1, transition: "opacity .18s ease" } : HIDDEN) }}>
        {element}
      </div>
    </UNSAFE_LocationContext.Provider>
  );
}

/**
 * 页面栈：`panes` 是打开过的页面（各一份冻结地址），`active` 是当前地址。
 *
 * panes 的顺序稳定（先打开的在下、后打开的快照在上），所以切页签不会重排 DOM——
 * 重排会让正在淡出的那层瞬间跳位。关掉页签时由调用方把它从 panes 里移除，那一页才真卸载。
 */
export default function TabPanes({ panes, active, routes }:
  { panes: Location[]; active: string; routes: RouteObject[] }) {
  return (
    <div className="tp-tab-panes" style={{ position: "relative", flex: "1 1 auto", minHeight: 0 }}>
      {panes.map((p) => (
        <Pane key={p.key} pane={p} active={p.pathname === active} routes={routes} />
      ))}
    </div>
  );
}

/** 取当前地址的「打开快照」：pane 的 key 用 pathname，同一页不同查询串视为同一页。 */
export function usePaneLocation(): Location {
  const loc = useLocation();
  return useMemo(
    () => ({ pathname: loc.pathname, search: loc.search, hash: loc.hash, state: loc.state, key: loc.pathname }),
    [loc.pathname, loc.search, loc.hash, loc.state],
  );
}