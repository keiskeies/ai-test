// 全局框架：改用 antd 官方 **ProLayout**（@ant-design/pro-components）——不再自建壳层。
//
// 为什么换：此前是自建 Layout/Sider/Menu 薄封装，偏离了 antd 内部契约
// （Sider 的 children 容器没拿到 flex/min-height，菜单滚不动、底部按钮被裁出视口），
// 且头部/菜单/折叠/响应式/滚动这些本就是 admin 框架的内建能力。按业主裁定：
// 能用框架组件的不许自己写。
//
// 本文件只保留**业务态**：菜单数据（含 testid 与诚实标注）、项目切换、全局搜索、
// 主题开关、用户菜单、侧栏折叠状态。布局、滚动、菜单展开、折叠与响应式交给 ProLayout。
//
// 未开放模块仍保留诚实提示（不做假页面骗点击）：MCP/Skills = 二期仍未开放。
import { useCallback, useEffect, useState } from "react";
import { ProLayout } from "@ant-design/pro-components";
import { Dropdown, Select, Tooltip, Typography } from "antd";
// D296：全局版本上下文（顶栏切换器与各列表页共用一份真相）
import { useCurrentVersion, useGlobalVersion } from "../shared/globalVersion";
import { versionApi, type VersionOption } from "../api/version";
import { QuestionCircleOutlined, RobotOutlined, SearchOutlined, UserOutlined } from "../ui/icons";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/store";
import CommandPalette from "../components/CommandPalette";
import ChangePasswordModal from "./ChangePasswordModal";
// 项目切换与主题开关从本文件搬出（2026-12-04）：Pilot 全幅工作台自带顶栏，要用**同一个**
// 开关而不是第二份实现。这里改成引用，行为与 testid 一字未动。
import ProjectSwitcher from "./ProjectSwitcher";
import ThemeToggle from "./ThemeToggle";
// 侧栏「Pilot 试验台」叶子不再是路由，而是唤起全局悬浮窗的动作（2026-12-04）。
// 这里只调它的开窗动作；会话状态与 SSE 都住在 agent/store.ts，与壳层无关。
import { usePilot } from "../agent/store";
import { useTheme } from "../ui/themeMode";
import { metrics, tokensFor } from "../theme";
// 菜单树与它的派生（路由表/当前项/面包屑前缀）在 navMenu：面包屑层级必须与侧栏同源。
import { ROUTES, currentKey, leafOf, menuRoutes, trailFor } from "./navMenu";
import HeaderCrumbs from "./HeaderCrumbs";
// D329 / 审计 A1：顶栏未读入口。数字与消息中心页共用 shared/inboxStore 一份真相。
import InboxBell from "./InboxBell";
import { initInboxPolling } from "../shared/inboxStore";
// 系统参数（site_url / help_url）：登录壳挂载时拉一次，供分享/Mock 地址与顶栏帮助入口消费。
import { bootstrapSiteUrl, useSiteUrl } from "../api/systemParams";
// D318：项目应用开关（关掉即从侧栏/分享/脑图入口消失）——口径与消费点见 shared/projectApps.ts。
import { bootstrapProjectApps, useAppEnabledFn } from "../shared/projectApps";

const SIDER_KEY = "tp_sider_collapsed";
const MENU_OPEN_KEY = "tp_menu_open";

/** 全局版本切换（D296）：整棵列表的「当前版本」。
 *
 *  - 默认「全部版本」（不参与筛选）——一进项目就筛成某个版本，会让人以为项目没数据；
 *  - 只在有候选时出现（版本管理关掉/无权限 → 不画一个空壳）；
 *  - 与页面内的版本控件读写同一个 store（shared/globalVersion），不并存两套真相。
 */
function VersionSwitcher() {
  const { project } = useAuth();
  const pid = project?.id ?? null;
  const versionId = useCurrentVersion(pid);
  const setVersion = useGlobalVersion((s) => s.setVersion);
  const bind = useGlobalVersion((s) => s.bind);
  const [opts, setOpts] = useState<VersionOption[]>([]);

  // 进项目时重置（项目换了，上一个项目的版本 id 只会筛出空列表）
  useEffect(() => { if (pid) bind(pid); }, [pid, bind]);
  useEffect(() => {
    if (!pid) { setOpts([]); return; }
    void (async () => {
      try { setOpts(await versionApi.options(pid)); } catch { setOpts([]); }
    })();
  }, [pid]);

  if (!pid || opts.length === 0) return null;
  return (
    <Select data-testid="global-version" style={{ minWidth: 150 }} variant="filled" allowClear
      placeholder="全部版本" value={versionId ?? undefined}
      options={opts.map((v) => ({ value: v.id, label: v.name + (v.latest ? "（最新）" : "") }))}
      onChange={(v) => setVersion(v ?? null)} />
  );
}

/** 顶栏帮助入口：管理员在「系统参数」配了 help_url 才出现，新标签打开；没配就不画。 */
function HelpEntry() {
  const helpUrl = useSiteUrl((s) => s.helpUrl);
  if (!helpUrl) return null;
  return (
    <Tooltip title="帮助文档">
      <a className="tp-iconbtn" data-testid="shell-help" href={helpUrl} target="_blank" rel="noopener noreferrer"
        aria-label="帮助文档" style={{ display: "inline-flex", alignItems: "center" }}>
        <QuestionCircleOutlined size={17} />
      </a>
    </Tooltip>
  );
}

export default function Shell() {
  const nav = useNavigate();
  const loc = useLocation();
  const { user, logout, project } = useAuth();
  // 顶栏/侧栏/内容区的底色与高度交给 ProLayout 的 layout token（见下方 token={{}}）：
  // 这些值本来就在 theme.ts 里，按当前模式现取，不另抄一份 hex。
  const mode = useTheme((s) => s.mode);
  const t = tokensFor(mode);
  const selectedKey = currentKey(loc.pathname);
  // 系统参数只拉一次（403 静默）：非管理员读不到就是空，地址回落浏览器 origin。
  useEffect(() => { void bootstrapSiteUrl(); }, []);
  // D329：未读数轮询挂在壳层而不是消息中心页——铃铛在各页顶栏都要有数，
  // 挂在页面里会出现「人在缺陷页、铃铛永远 0」。返回的 cleanup 必须接住：
  // 壳层随登录重建，不接就是每次重新登录多一条 30s 定时器。
  useEffect(() => initInboxPolling(), []);
  // D318：项目应用开关按项目拉一次（侧栏/分享/脑图共读这份）。
  // 与 bootstrapSiteUrl 的区别是它必须跟着项目走——上一项目的开关答不了新项目的问题。
  const pid = project?.id ?? null;
  useEffect(() => { void bootstrapProjectApps(pid); }, [pid]);
  // 开关读取交给 menuRoutes 做筛子；「取不到 = 全开」的规则只在 useAppEnabledFn 里写一处。
  const appEnabled = useAppEnabledFn(pid);
  // 侧栏折叠状态按浏览器记（设备偏好，不存服务端）。
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem(SIDER_KEY) === "1"; } catch { return false; }
  });
  const toggleCollapsed = useCallback((): void => {
    setCollapsed((c) => {
      try { localStorage.setItem(SIDER_KEY, c ? "0" : "1"); } catch { /* 只影响本次 */ }
      return !c;
    });
  }, []);
  // 侧栏手风琴（2026-12-03 UX 规范）：只展开当前组与用户手动展开的组（最多 2 组）。
  // 为什么：38 个叶子平铺时内容高 1708px，900px 视口要滚两屏；收敛平台页后仍有 28 项。
  // 展开集合按浏览器记忆；路由变化时自动把当前组推到展开集合里。
  const [openKeys, setOpenKeys] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(MENU_OPEN_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : [];
    } catch { return []; }
  });
  useEffect(() => {
    if (!selectedKey) return;
    const found = leafOf(selectedKey);
    if (!found) return;
    const path = "/" + found.group.key;
    setOpenKeys((keys) => (keys.includes(path) ? keys : [...keys.slice(-1), path]));
  }, [selectedKey]);
  useEffect(() => {
    try { localStorage.setItem(MENU_OPEN_KEY, JSON.stringify(openKeys)); } catch { /* 只影响本次 */ }
  }, [openKeys]);
  // 浮层开关只有这一个 state：open 是显隐，nonce 是「这一次唤起」的实例键（理由见旧版注释）。
  const [palette, setPalette] = useState({ open: false, nonce: 0 });
  const [pwdOpen, setPwdOpen] = useState(false);
  // 浮层跟着路由走：同文档导航组件不重建，残留会误导「这是当前页的数据」。
  useEffect(() => {
    setPalette((p) => (p.open ? { ...p, open: false } : p));
  }, [loc.pathname, loc.search, loc.hash]);
  // Ctrl+K / ⌘K 全局唤起（§11.4.19）。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      if ((e.ctrlKey || e.metaKey) && k === "k") {
        e.preventDefault();
        setPalette((p) => (p.open ? { ...p, open: false } : { open: true, nonce: p.nonce + 1 }));
      } else if ((e.ctrlKey || e.metaKey) && k === "b") {
        // VS Code 同款：Ctrl/⌘+B 切侧栏（不劫持输入框里的 b）
        const t = e.target as HTMLElement | null;
        if (t?.closest?.("input, textarea, select, [contenteditable='true'], .monaco-editor")) return;
        e.preventDefault();
        toggleCollapsed();
      } else if (k === "/" && !e.ctrlKey && !e.metaKey && !e.altKey) {
        // `/` 聚焦当前页的快捷搜索（输入框内不劫持）。没有搜索框的页面什么都不做。
        const t = e.target as HTMLElement | null;
        if (t?.closest?.("input, textarea, select, [contenteditable='true'], .monaco-editor")) return;
        const input = document.querySelector<HTMLInputElement>(
          'input[data-testid="api-search"], input[data-testid="scene-search"], input[data-testid$="-filter-keyword"]');
        if (!input) return;
        e.preventDefault();
        input.focus();
        input.select();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleCollapsed]);

  const closePalette = useCallback(() => setPalette((p) => ({ ...p, open: false })), []);

  const userMenu = (
    <Dropdown
      trigger={["click"]}
      menu={{
        items: [
          { key: "who", label: (user?.name ?? "") + "（" + (user?.account ?? "") + "）", disabled: true },
          // D198：个人中心（资料/偏好/API Key），门禁 = 已登录。
          ...(user ? [{ key: "me", label: <span data-testid="menu-me">个人中心</span> }] : []),
          // D105 自助改密：门禁 = 已登录（后端判平台级基础位，按项目 perms 门禁会造新假门）。
          ...(user ? [{ key: "password", label: <span data-testid="menu-change-password">修改密码</span> }] : []),
          { key: "logout", label: <span data-testid="logout">退出登录</span> },
        ],
        onClick: ({ key }) => {
          if (key === "logout") logout();
          if (key === "password") setPwdOpen(true);
          if (key === "me") nav("/me");
        },
      }}
    >
      <button type="button" data-testid="user-menu" className="tp-user-menu"
        aria-label={"用户菜单：" + (user?.name ?? "未登录")}>
        <span className="tp-avatar" aria-hidden><UserOutlined size={14} /></span>
        <Typography.Text className="tp-text-md" strong>{user?.name}</Typography.Text>
      </button>
    </Dropdown>
  );

  return (
    <>
      <ProLayout
        title="TestPilot"
        // 侧栏折叠入口收进顶栏左侧 logo 区（业主 2026-11-26 裁定）：
        // 用 ProLayout 的 onMenuHeaderClick 官方钩子，整块 logo/title 都可点；
        // 操作区不再单列一个折叠图标钮。
        logo={
          <span className="tp-logo-mark" data-testid="sider-toggle" role="button" tabIndex={0}
            title={collapsed ? "展开侧栏" : "收起侧栏"}
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            aria-expanded={!collapsed}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                toggleCollapsed();
              }
            }}>
            <RobotOutlined size={15} />
          </span>
        }
        onMenuHeaderClick={toggleCollapsed}
        // mix + splitMenus=false：全宽顶栏（logo/操作区）+ 左侧整棵菜单。
        // `side` 会把 actionsRender 全部塞进侧栏底部（实测：项目切换/搜索/用户名挤在左下角），
        // `mix` 默认把一级菜单拆到顶栏，splitMenus=false 关掉拆分，菜单仍留在侧栏。
        layout="mix"
        splitMenus={false}
        navTheme="light"
        // ProLayout 的顶栏/侧栏底色与高度走它自己的 layout token，而不是事后用 CSS
        // + !important 去压：那份样式是运行时 cssinjs 注入的（在 styles.css 之后），
        // 覆盖它要么 !important、要么拼特异性，两种都会在升级时悄悄失效。
        // token 是官方入口，改版也不必回头改这一层。
        token={{
          bgLayout: t.bg.layout,
          header: {
            colorBgHeader: t.bg.container,
            colorBgScrollHeader: t.bg.container,
            heightLayoutHeader: metrics.topbarH,
          },
          sider: { colorMenuBackground: t.bg.container },
          pageContainer: { colorBgPageContainer: t.bg.layout },
        }}
        // W4：侧栏宽度只从 metrics 拿（CSS 变量与 JS prop 不再各写一份 208）
        siderWidth={metrics.siderW}
        // 折叠态的 sider 占位块宽度覆盖见 styles.css（ProLayout 把 collapsedWidth=64
        // 硬编码在 SiderMenu.js 里，prop 传不进去；且 React 侧不认这个 prop）。
        fixSiderbar
        fixedHeader
        collapsed={collapsed}
        onCollapse={setCollapsed}
        // 官方折叠钮默认在侧栏底部（业主明确否掉）；关掉，折叠统一走 logo 区。
        collapsedButtonRender={false}
        // 顶栏已有 logo/title，侧栏不再重复一份。
        menuHeaderRender={false}
        // 菜单形态（2026-12-03）：展开与折叠都走 sub——展开态是手风琴（当前组 + 手动展开组），
        // 折叠态由 antd 自动转成悬停飞层。group 模式无法折叠分组，是 1708px 两屏导航的根因。
        // openKeys 是 ProLayout 的**顶层 prop**（BaseMenu 读 props.openKeys），不是 menu 里的字段；
        // 受控后必须同时接 onOpenChange，否则点开分组会被下一帧的状态推回去。
        openKeys={collapsed ? undefined : openKeys}
        onOpenChange={(keys) => {
          if (!collapsed && Array.isArray(keys)) setOpenKeys(keys);
        }}
        menu={{ type: "sub", autoClose: false, locale: false }}
        // 面包屑改由我们自己画（HeaderCrumbs）：ProLayout 自带的只认 route.name，
        // 而详情页的尾节点来自页面声明（PageHead），框架那条链路拿不到。
        // 位置仍是官方钩子 headerContentRender——插在品牌区与全局操作区之间，
        // 不自己写一层 div 去蹭 header 的 flex（那会与 logo/actions 抢行宽）。
        breadcrumbRender={false}
        headerContentRender={() => <HeaderCrumbs trail={trailFor(loc.pathname)} />}
        location={{ pathname: ROUTES[selectedKey] ?? loc.pathname }}
        route={{ path: "/", routes: menuRoutes(Boolean(user?.is_system_admin), appEnabled) }}
        menuItemRender={(item, dom) => {
          const disabled = Boolean(item.path?.startsWith("/_disabled"));
          const actionKey = item.path?.startsWith("/_action/") ? item.path.slice("/_action/".length) : "";
          const action = actionKey ? leafOf(actionKey)?.leaf.action : undefined;
          const to = disabled || action ? undefined : item.path;
          return (
            <span style={{ display: "block", cursor: to || action ? "pointer" : "not-allowed" }}
              onClick={() => {
                // 动作叶子（2026-12-04：Pilot 悬浮窗）不换路由——它唤起的是全局宿主，
                // 人留在当前页。这比「跳去一个页面」更符合它是个常驻 agent。
                if (action === "pilot") { usePilot.getState().openWindow(); return; }
                if (to) nav(to);
              }}>
              {dom}
            </span>
          );
        }}
        actionsRender={() => [
          <ProjectSwitcher key="project" />,
          <VersionSwitcher key="version" />,
          <Tooltip key="search" title="全局快捷查找（⌘/Ctrl+K）">
            {/* 原生 button，不是只读 Input：它天生只做一件事——唤起命令面板。
                此前用 readOnly 的 Input 伪装，光标、选区、满键盘可聚焦让它看着能打字，
                点进去却只是弹面板，是"玩具感"来源之一。原生 button 自带 Enter/Space、
                焦点环与 role=button，不需要额外补 tabIndex / onKeyDown。 */}
            <button type="button" data-testid="shell-search" className="tp-shell-search"
              aria-label="全局快捷查找，打开搜索面板"
              onClick={() => setPalette((p) => ({ open: true, nonce: p.nonce + 1 }))}>
              <SearchOutlined className="tp-shell-search-icon" />
              <span className="tp-shell-search-placeholder">搜索接口 / 场景 / 用例</span>
              <kbd className="tp-shell-kbd">Ctrl K</kbd>
            </button>
          </Tooltip>,
          <ThemeToggle key="theme" />,
          <InboxBell key="inbox" />,
          <HelpEntry key="help" />,
          <span key="user">{userMenu}</span>,
        ]}
        contentStyle={{ padding: 0 }}
      >
        <div className="tp-content">
          <Outlet />
        </div>
      </ProLayout>
      {/* nonce 只是「这一次唤起」的实例键（进入 effect 重置）；不拿它当 React key，
          否则每次打开都换实例，焦点还原抓到的是浮层自己而不是触发元素。 */}
      <CommandPalette open={palette.open} onClose={closePalette} />
      <ChangePasswordModal open={pwdOpen} onClose={() => setPwdOpen(false)} />
    </>
  );
}