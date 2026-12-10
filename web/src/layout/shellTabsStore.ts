// 页签条（G12 / D7）状态层。这条栏现在有两段，两段的真相来源不同：
//
//  - 固定段 = 当前模块（菜单分组）的二级菜单项。它不是"历史"，是导航：数据直接从
//    navMenu 现算（moduleLeavesFor），**不落任何存储**。菜单是唯一真相，这里再存一份
//    就是第二套导航名册——菜单改名/加项后条上会留着上一个版本的项目。
//  - 历史段 = 本浏览器标签页里打开过的详情页（可关）。这一段才是"导航历史的可视化"，
//    存在 sessionStorage，URL 仍是真相：活动项永远由当前 pathname 派生。
//
// 为什么用 sessionStorage 而不是 localStorage（D7 第 2 条硬项）：
//   历史段属于「这一个浏览器标签页」。localStorage 跨标签页、跨会话共享——两个标签页
//   写同一份会互相覆写（A 开了详情、B 关了页签，A 的莫名变化），且重开窗口会复活
//   上次会话的页签。sessionStorage 恰好是「每个标签页一份、刷新存活、关标签页即焚」。
//
// URL 仍是真相（D7 第 1 条）：不存在「先切页签再改地址」的反向同步。刷新后恢复的只是
// 历史段的**集合**，活动项由地址栏说了算。
//
// 未保存内容确认（D7 第 3 条）：本仓没有全局 dirty 标记，唯一实现是 SceneEditor 自己的
// useBlocker。因此这里只提供**显式注册** API——没注册的页面关闭时不拦（宁可不做成
// 一个永远不拦的假确认）。SceneEditor 已有 useBlocker 拦截（页签关闭触发的 nav 同样被拦），
// 无需注册；重复注册会让它被问两次。
import { create } from "zustand";
import { PATH_TO_KEY, fallbackLeafPath, trailFor } from "./navMenu";

/** 历史段的一项：一个打开过的页面（键是 pathname，地址含查询串）。 */
export type ShellTab = { key: string; path: string; title: string };

const STORE_KEY = "tp_shell_tabs";

/** 不入栈的路径：登录页与分享页在壳外（D7 第 4 条）。 */
export function isTabExcluded(pathname: string): boolean {
  return pathname === "/login" || pathname === "/share" || pathname.startsWith("/share/");
}

/** 兜底标题：详情页回落到所属菜单项的叶子名（菜单是唯一真相，不另立名字表）；
 *  菜单外的页（/me、/messages）取 URL 尾段——宁可朴素，不编第二套路由名。 */
export function fallbackTitleFor(pathname: string): string {
  const trail = trailFor(pathname);
  if (trail.length > 0) return trail[trail.length - 1].label;
  const seg = pathname.split("/").filter(Boolean).pop();
  return seg ?? pathname;
}

/** 一个常驻页面的地址快照（渐隐渐显的 pane 用）：key = pathname，其余字段照抄地址。
 *  与 tabs 不是一回事：tabs 只装**可关的**历史段页签，panes 还包含固定段落点页
 *  （/api、/defects 这些菜单页），因为它们同样需要「切走不销毁」。 */
export type ShellPane = { key: string; pathname: string; search: string; hash: string; state: unknown };

type ShellTabsState = {
  /** 历史段（全是可关页签）。固定段不在这——它每次渲染从菜单现算。 */
  tabs: ShellTab[];
  activeKey: string;
  /** 打开过的页面（含固定段落点页）：切页签只淡出、不卸载。关掉页签才移除。 */
  panes: ShellPane[];
  /** 已请求关闭、等路由真的到达目标才落账的页签（useBlocker 可能拦下跳转，拦下就不能删）。 */
  pendingClose: { key: string; target: string } | null;
};

function isTabShape(t: unknown): t is ShellTab {
  if (typeof t !== "object" || t === null) return false;
  const o = t as Record<string, unknown>;
  // 旧版本存过 closable 字段（当时固定页签也在栈里）。不再读它，但也不能因为
  // 多一个字段就把整份历史判成坏数据——刷新一次就丢历史是白丢用户的导航记录。
  return typeof o.key === "string" && typeof o.path === "string" && typeof o.title === "string";
}

function loadInitial(): { tabs: ShellTab[]; activeKey: string } {
  try {
    const raw = sessionStorage.getItem(STORE_KEY);
    if (!raw) return { tabs: [], activeKey: "" };
    const data = JSON.parse(raw) as { tabs?: unknown; activeKey?: unknown };
    const tabs = Array.isArray(data.tabs) ? data.tabs.filter(isTabShape) : [];
    return { tabs, activeKey: typeof data.activeKey === "string" ? data.activeKey : "" };
  } catch { return { tabs: [], activeKey: "" }; }
}

export const useShellTabsStore = create<ShellTabsState>(() => ({
  ...loadInitial(),
  // panes 不落存储：它只是「这一轮里哪些页面还挂载着」，刷新后组件树本来就是新的，
  // 由当前地址重新长出一份即可（见 ShellTabs 的 effect）。
  panes: [],
  pendingClose: null,
}));

function persist(): void {
  try {
    const { tabs, activeKey } = useShellTabsStore.getState();
    sessionStorage.setItem(STORE_KEY, JSON.stringify({ tabs, activeKey }));
  } catch { /* 隐私模式/配额受限：只影响本次会话的历史恢复，不影响功能 */ }
}

/**
 * 路由同步：历史段入栈的唯一入口，挂载时与每次 pathname 变化时调用（ShellTabs.tsx 的 effect）。
 *
 * 菜单落点**不进历史**——固定段已经画着它，再进历史就是同一个页面两个入口，
 * 而且那个多出来的还带关闭按钮（关掉一个菜单项是不可理解的）。
 * 但「是菜单落点」不等于「固定段真画了它」：隐藏叶子（/notify/channels、/settings/mcp
 * 这些收进「平台管理」索引的页）在 PATH_TO_KEY 里，却会被可见性筛子挡在固定段外。
 * 2026-12-10 之前这种页既不进历史也没有固定项，页签条整条是空的（e2e 抓到的真缺陷）。
 * 所以判定很简单：**PATH_TO_KEY 命中就是菜单页，一律不进历史**（含 hidden 叶子）。
 * 隐藏叶子在页签条上没有固定项，由页签条补一条不可关的当前页项兜底。
 *
 * 键是 pathname，path 是**含查询串**的完整 href：把查询串一并存下并用于跳转，
 * 「点页签找回带筛选的那次打开」这类 URL 态才真能回来。
 */
/** 登记一个页面快照（同一 pathname 复用同一 pane，只更新查询串）：切走再切回时状态还在。 */
function rememberPane(panes: ShellPane[], pathname: string, search: string,
                      hash: string, state: unknown): ShellPane[] {
  const i = panes.findIndex((p) => p.key === pathname);
  const next = i >= 0
    ? panes.map((p, j) => (j === i ? { ...p, search, hash, state } : p))
    : [...panes, { key: pathname, pathname, search, hash, state }];
  return next;
}

export function syncLocation(pathname: string, search: string): void {
  const href = pathname + search;
  const st = useShellTabsStore.getState();
  // 先落「待关闭」的账：只有路由真的到达了关闭时指定的目标，删除才算数。
  // 被 useBlocker 拦下（URL 没动）或被用户改道去别处，都撤销这次关闭、页签留在原处——
  // 「你点了关闭、场景没保存、你留下了，页签却没了」是比不删更糟的谎。
  let tabs = st.tabs;
  let panesBase = st.panes;
  if (st.pendingClose) {
    const pc = st.pendingClose;
    if (href === pc.target) {
      tabs = tabs.filter((t) => t.key !== pc.key);
      panesBase = panesBase.filter((p) => p.key !== pc.key);
    }
    useShellTabsStore.setState({ pendingClose: null });
  }
  if (isTabExcluded(pathname)) { persist(); return; }
  const panes = rememberPane(panesBase, pathname, search, "", null);
  // 菜单页不进历史。判据是「精确命中的落点」——菜单页是"模块里的页"，不是"打开的东西"。
  // 不能用 currentKey：它对 /scene/7 也前缀回落到 scene，会把详情页也当成菜单页。
  if (PATH_TO_KEY[pathname] !== undefined) {
    // **任何**菜单页都不进历史——包括固定段画不出来的（平台治理里的资源池/版本视图/模型
    // 配置这些 hidden 叶子）。它们是"模块里的页"，不是"打开的东西"：每点一张卡片就往
    // 顶栏长一个可关 tab，是业主 2026-12-10 点名的那条死路（"点击之后又他妈加到头部的
    // tab 中去"）。固定段画着它时，那一项就是当前项；画不出来（hidden）时由页签条补一条
    // 不可关的当前页项（见 ShellTabs.tsx 的 activeShown 兜底）。
    useShellTabsStore.setState({ tabs, activeKey: pathname, panes });
    persist();
    return;
  }
  // 已有同路径页签：只刷新 path（查询串可能变了）。title 保持现状——它可能存着上次访问时
  // PageHead 报上来的实体名（UI 层在该页激活时再用 usePageMeta 现值同步），重访不该退回菜单名。
  const exists = tabs.some((t) => t.key === pathname);
  const next = exists
    ? tabs.map((t) => (t.key === pathname ? { ...t, path: href } : t))
    : [...tabs, { key: pathname, path: href, title: fallbackTitleFor(pathname) }];
  useShellTabsStore.setState({ tabs: next, activeKey: pathname, panes });
  persist();
}

/**
 * 请求关闭一个历史页签。返回「该跳去的路径」（关的是当前页签时，关闭后跳相邻 §6.7：
 * 先右后左；历史段空了就回所属模块的列表页，菜单外页回落根路径）；
 * 其余情况返回 null 表示无需跳转。固定段的菜单项不在 tabs 里，天然关不掉。
 *
 * 这里**不立即删页签**：跳转可能被页面的 useBlocker 拦下（如场景编辑器有未保存内容），
 * URL 没挪页签就不能删——删账由下一次 syncLocation 落定。
 */
export function requestClose(key: string): string | null {
  const st = useShellTabsStore.getState();
  const idx = st.tabs.findIndex((t) => t.key === key);
  if (idx < 0) return null;
  if (st.activeKey !== key) {
    useShellTabsStore.setState({
      tabs: st.tabs.filter((t) => t.key !== key),
      // 关掉非当前页签：它对应的 pane 一并卸载（这是用户要的「清掉它」）。
      panes: st.panes.filter((p) => p.key !== key),
    });
    persist();
    return null;
  }
  const rest = st.tabs.filter((t) => t.key !== key);
  const neighbor = rest[idx] ?? rest[idx - 1] ?? rest[0];
  // 历史段清空后不是"没有地方可去"：详情页回落到它所属的列表页（/scene/7 → /scene），
  // 这比甩到 "/" 更贴合人关掉一个详情的意图——他要看的是那个模块，不是工作台。
  const target = neighbor ? neighbor.path : (fallbackLeafPath(st.activeKey) ?? "/");
  useShellTabsStore.setState({ pendingClose: { key, target } });
  return target;
}

// ── 未保存内容守卫：只认显式注册（见文件头） ──────────────────────────────
const guards = new Map<string, () => boolean>();

/** 注册「这个路径有未保存内容」的判断，返回注销函数。同路径后注册覆盖先注册。 */
export function registerTabGuard(path: string, isDirty: () => boolean): () => void {
  guards.set(path, isDirty);
  return () => { if (guards.get(path) === isDirty) guards.delete(path); };
}

/** 这个页签有没有未保存内容。没注册恒 false；guard 自己抛错按 false（确认不许挡关闭）。 */
export function tabHasUnsaved(path: string): boolean {
  try { return guards.get(path)?.() === true; } catch { return false; }
}

/** 把某页签的标题换成页面现报的实体名（PageHead → usePageMeta 的既有机制，见 ShellTabs.tsx）。 */
export function setTabTitle(key: string, title: string): void {
  const st = useShellTabsStore.getState();
  const t = st.tabs.find((x) => x.key === key);
  if (!t || t.title === title) return;
  useShellTabsStore.setState({ tabs: st.tabs.map((x) => (x.key === key ? { ...x, title } : x)) });
  persist();
}

/** 页面侧入口：订阅历史段页签与当前页签（activeKey 是状态层自己的口径，
 *  页签条的高亮不按它算——它按 loc.pathname 现算，见 ShellTabs.tsx）。 */
export function useShellTabs(): { tabs: ShellTab[]; activeKey: string; panes: ShellPane[] } {
  const tabs = useShellTabsStore((s) => s.tabs);
  const activeKey = useShellTabsStore((s) => s.activeKey);
  const panes = useShellTabsStore((s) => s.panes);
  return { tabs, activeKey, panes };
}

/** 测试用：复位栈、守卫与持久化（zustand 单例跨用例不自动复位）。 */
export function resetShellTabs(): void {
  useShellTabsStore.setState({ tabs: [], activeKey: "", panes: [], pendingClose: null });
  guards.clear();
  try { sessionStorage.removeItem(STORE_KEY); } catch { /* 同上 */ }
}
