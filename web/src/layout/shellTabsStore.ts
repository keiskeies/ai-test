// 全局多页签（G12 / D7）状态层：页签列表只是「本浏览器标签页内导航历史」的可视化，
// 不是第二套导航真相；URL 才是真相。UI 在 ShellTabs.tsx，本文件只管数据。
// 文件名不叫 shellTabs.ts：与 ShellTabs.tsx 只差大小写，Windows 不区分大小写的文件系统
// 上 vite 会把 "./ShellTabs" 解析到本模块（实测 import 拿到的是这里的导出），故分开拼写。
//
// 为什么用 sessionStorage 而不是 localStorage（D7 第 2 条硬项）：
//   页签栈属于「这一个浏览器标签页」。localStorage 跨标签页、跨会话共享——两个标签页
//   写同一份栈会互相覆写（A 开了详情、B 关了页签，A 的栈莫名变化），且重开窗口会复活
//   上次会话的页签列表。sessionStorage 的语义恰好是「每个标签页一份、刷新存活、关标签页
//   即焚」，与「页签 = 这个窗口的导航历史」对齐。
//
// URL 仍是真相（D7 第 1 条）：活动页签永远由当前 pathname 派生（syncLocation 每次路由
// 变化时定夺），不存在「先切页签再改地址」的反向同步。刷新后 sessionStorage 恢复的只是
// 页签**集合**，活动页由地址栏说了算。
//
// 未保存内容确认（D7 第 3 条）：本仓没有全局 dirty 标记，唯一实现是 SceneEditor 自己的
// useBlocker。因此这里只提供**显式注册** API——没注册的页面关闭时不拦（宁可不做成
// 一个永远不拦的假确认）。SceneEditor 已有 useBlocker 拦截（页签关闭触发的 nav 同样被拦），
// 无需注册；重复注册会让它被问两次。
import { create } from "zustand";
import { PATH_TO_KEY, trailFor } from "./navMenu";

export type ShellTab = { key: string; path: string; title: string; closable: boolean };

const STORE_KEY = "tp_shell_tabs";

/** 不入栈的路径：登录页与分享页在壳外（D7 第 4 条）。 */
export function isTabExcluded(pathname: string): boolean {
  return pathname === "/login" || pathname === "/share" || pathname.startsWith("/share/");
}

/** 兜底标题：列表/详情页回落到菜单叶子名（菜单是唯一真相，不另立名字表）；
 *  菜单外的页（/me、/messages）取 URL 尾段——宁可朴素，不编第二套路由名。 */
export function fallbackTitleFor(pathname: string): string {
  const trail = trailFor(pathname);
  if (trail.length > 0) return trail[trail.length - 1].label;
  const seg = pathname.split("/").filter(Boolean).pop();
  return seg ?? pathname;
}

type ShellTabsState = {
  tabs: ShellTab[];
  activeKey: string;
  /** 已请求关闭、等路由真的到达目标才落账的页签（useBlocker 可能拦下跳转，拦下就不能删）。 */
  pendingClose: { key: string; target: string } | null;
};

function isTabShape(t: unknown): t is ShellTab {
  if (typeof t !== "object" || t === null) return false;
  const o = t as Record<string, unknown>;
  return typeof o.key === "string" && typeof o.path === "string"
    && typeof o.title === "string" && typeof o.closable === "boolean";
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

export const useShellTabsStore = create<ShellTabsState>(() => ({ ...loadInitial(), pendingClose: null }));

function persist(): void {
  try {
    const { tabs, activeKey } = useShellTabsStore.getState();
    sessionStorage.setItem(STORE_KEY, JSON.stringify({ tabs, activeKey }));
  } catch { /* 隐私模式/配额受限：只影响本次会话的页签栈恢复，不影响功能 */ }
}

/**
 * 路由同步：入栈的唯一入口，挂载时与每次 pathname 变化时调用（ShellTabs.tsx 的 effect）。
 * 列表页（命中菜单精确路径）固定占一个不可关页签，且**全站只有这一个固定页签**：
 * 列表 → 列表是原位替换（§2.3「列表页固定一个页签」），否则逛十个列表就攒十个关不掉的页签。
 * 详情/菜单外页面按 pathname 各开一个可关页签（同一路径复用既有页签，不重复堆叠）。
 *
 * 页签的 key 是 pathname（§6.7「按 pathname 入栈」），path 是**含查询串**的完整 href：
 * 把查询串一并存下并用于跳转，「点页签找回带筛选的列表」这类 URL 态才真能回来。
 */
export function syncLocation(pathname: string, search = ""): void {
  const href = pathname + search;
  const st = useShellTabsStore.getState();
  // 先落「待关闭」的账：只有路由真的到达了关闭时指定的目标，删除才算数。
  // 被 useBlocker 拦下（URL 没动）或被用户改道去别处，都撤销这次关闭、页签留在原处——
  // 「你点了关闭、场景没保存、你留下了，页签却没了」是比不删更糟的谎。
  let tabs = st.tabs;
  if (st.pendingClose) {
    const pc = st.pendingClose;
    if (href === pc.target) tabs = tabs.filter((t) => t.key !== pc.key);
    useShellTabsStore.setState({ pendingClose: null });
  }
  if (isTabExcluded(pathname)) { persist(); return; }
  if (PATH_TO_KEY[pathname] !== undefined) {
    const rest = tabs.filter((t) => t.closable);
    const oldIdx = tabs.findIndex((t) => !t.closable);
    const insertAt = oldIdx < 0 ? 0 : tabs.slice(0, oldIdx).filter((t) => t.closable).length;
    const next = [...rest];
    next.splice(insertAt, 0, { key: pathname, path: href, title: fallbackTitleFor(pathname), closable: false });
    useShellTabsStore.setState({ tabs: next, activeKey: pathname });
    persist();
    return;
  }
  const exists = tabs.some((t) => t.key === pathname);
  // 已有同路径页签：只刷新 path（查询串可能变了）。title 保持现状——它可能存着上次访问时
  // PageHead 报上来的实体名（UI 层在该页激活时再用 usePageMeta 现值同步），重访不该退回菜单名。
  const next = exists
    ? tabs.map((t) => (t.key === pathname ? { ...t, path: href } : t))
    : [...tabs, { key: pathname, path: href, title: fallbackTitleFor(pathname), closable: true }];
  useShellTabsStore.setState({ tabs: next, activeKey: pathname });
  persist();
}

/**
 * 请求关闭页签。返回「该跳去的路径」（关的是当前页签时，关闭后跳相邻 §6.7：先右后左，
 * 一个都不剩回落根路径），其余情况返回 null 表示无需跳转。
 * 这里**不立即删页签**：跳转可能被页面的 useBlocker 拦下（如场景编辑器有未保存内容），
 * URL 没挪页签就不能删——删账由下一次 syncLocation 落定。
 */
export function requestClose(key: string): string | null {
  const st = useShellTabsStore.getState();
  const idx = st.tabs.findIndex((t) => t.key === key);
  if (idx < 0) return null;
  if (!st.tabs[idx].closable) return null; // 列表页固定页签不可关（§2.3）
  if (st.activeKey !== key) {
    useShellTabsStore.setState({ tabs: st.tabs.filter((t) => t.key !== key) });
    persist();
    return null;
  }
  const rest = st.tabs.filter((t) => t.key !== key);
  const neighbor = rest[idx] ?? rest[idx - 1] ?? rest[0];
  const target = neighbor ? neighbor.path : "/";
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

/** 页面侧入口：订阅页签栈与当前页签。 */
export function useShellTabs(): { tabs: ShellTab[]; activeKey: string } {
  const tabs = useShellTabsStore((s) => s.tabs);
  const activeKey = useShellTabsStore((s) => s.activeKey);
  return { tabs, activeKey };
}

/** 测试用：复位栈、守卫与持久化（zustand 单例跨用例不自动复位）。 */
export function resetShellTabs(): void {
  useShellTabsStore.setState({ tabs: [], activeKey: "", pendingClose: null });
  guards.clear();
  try { sessionStorage.removeItem(STORE_KEY); } catch { /* 同上 */ }
}
