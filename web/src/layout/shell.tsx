// 全局框架：改用 antd 官方 **ProLayout**（@ant-design/pro-components）——不再自建壳层。
//
// 为什么换：此前是自建 Layout/Sider/Menu 薄封装，偏离了 antd 内部契约
// （Sider 的 children 容器没拿到 flex/min-height，菜单滚不动、底部按钮被裁出视口），
// 且头部/菜单/折叠/响应式/滚动这些本就是 admin 框架的内建能力。按业主裁定：
// 能用框架组件的不许自己写。
//
// 2026-12-10 业主裁定（附 MeterSphere 截图）：
//  ① 「左侧是一级菜单，右侧的 tab 是各个二级页面」——侧栏只画一级模块（moduleRoutes 平铺），
//     二级页面归页签条固定段（ShellTabs）；
//  ② 「logo 和一级菜单都在左侧，可收缩展开」——品牌区搬进侧栏顶部（menuHeaderRender），
//     顶栏不再有 logo 槽；折叠入口就是这块品牌区（点它 / Ctrl+B）；
//  ③ 「顶部不要面包屑，换成 tab」——顶栏内容槽改放「项目选择器 + 页签条」，HeaderCrumbs 删除。
//
// 顶栏为什么还要让开侧栏：mix 形态下 ProLayout 把顶栏写成 `position: fixed; width: 100%`，
// 会横跨全宽盖住侧栏顶部 56px（品牌区就看不见了）。styles.css 里按侧栏宽度把它左移并收窄，
// 折叠态跟着收窄——见那边「顶栏让开侧栏」那段注释。
//
// 本文件只保留**业务态**：模块列表、项目切换、全局搜索、主题开关、用户菜单、侧栏折叠状态。
// 布局、滚动、折叠与响应式交给 ProLayout。
//
// 未开放模块仍保留诚实提示（不做假页面骗点击）：MCP/Skills = 二期仍未开放。
import { useCallback, useEffect, useState } from "react";
import { ProLayout } from "@ant-design/pro-components";
import { Dropdown, Select, Tooltip, Typography } from "antd";
// D296：全局版本上下文（顶栏切换器与各列表页共用一份真相）
import { useCurrentVersion, useGlobalVersion } from "../shared/globalVersion";
// 版本下拉候选与七个列表/表单共用一份（关掉「启用版本管理」时一起消失，见该文件头）
import { useVersionOptionsFetch } from "../shared/versionOptions";
import { RobotOutlined, SearchOutlined, UserOutlined } from "../ui/icons";
import { useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/store";
import CommandPalette from "../components/CommandPalette";
import ChangePasswordModal from "./ChangePasswordModal";
// 项目切换与主题开关从本文件搬出（2026-12-04）：Pilot 全幅工作台自带顶栏，要用**同一个**
// 开关而不是第二份实现。这里改成引用，行为与 testid 一字未动。
import ProjectSwitcher from "./ProjectSwitcher";
import ThemeToggle from "./ThemeToggle";
import { useTheme } from "../ui/themeMode";
import { metrics, tokensFor } from "../theme";
// 一级模块表在 navMenu：侧栏层级与页签条的二级项必须同源。
import { currentKey, leafOf, moduleLandingFor, moduleRoutes } from "./navMenu";
import TabPanes from "./TabPanes";
import { shellRoutes } from "../app";
import { useShellTabs } from "./shellTabsStore";
// D329 / 审计 A1：顶栏未读入口。数字与消息中心页共用 shared/inboxStore 一份真相。
import InboxBell from "./InboxBell";
import ShellTabs from "./ShellTabs";
import HelpMenu from "./HelpMenu";
import { initInboxPolling } from "../shared/inboxStore";
// 系统参数（site_name / site_url / help_url）：登录壳挂载时拉一次，供品牌区/分享/Mock 地址与顶栏帮助入口消费。
import { bootstrapSiteUrl, useSiteUrl } from "../api/systemParams";
// D318：项目应用开关（关掉即从导航/分享/脑图入口消失）——口径与消费点见 shared/projectApps.ts。
import { bootstrapProjectApps, useAppEnabledFn } from "../shared/projectApps";

const SIDER_KEY = "tp_sider_collapsed";

/** 全局版本切换（D296）：整棵列表的「当前版本」。
 *
 *  - 默认落在项目的**最新版**（业主 2026-12-11）；清空 = 「全部版本」仍可选，且清空后
 *    本次会话（同一项目）内不再被默认值顶回来——默认只在候选第一次到货时落一次；
 *  - 只在有候选时出现（版本管理关掉/无权限 → 不画一个空壳）；
 *  - 与页面内的版本控件读写同一个 store（shared/globalVersion），不并存两套真相。
 */
function VersionSwitcher() {
  const { project } = useAuth();
  const pid = project?.id ?? null;
  const versionId = useCurrentVersion(pid);
  const setVersion = useGlobalVersion((s) => s.setVersion);
  const bind = useGlobalVersion((s) => s.bind);
  const applyDefault = useGlobalVersion((s) => s.applyDefault);
  const opts = useVersionOptionsFetch(pid);

  // 进项目时重置（项目换了，上一个项目的版本 id 只会筛出空列表）
  useEffect(() => { if (pid) bind(pid); }, [pid, bind]);
  // 候选到货后落默认值：最新版。applyDefault 自己保证「一个项目只落一次」，
  // 因此这里不做条件判断也不会覆盖用户后来选的版本/清空。
  useEffect(() => {
    const latest = opts.find((v) => v.latest);
    if (pid && latest) applyDefault(pid, latest.id);
  }, [pid, opts, applyDefault]);

  if (!pid || opts.length === 0) return null;
  return (
    <Select data-testid="global-version" style={{ minWidth: 150 }} variant="filled" allowClear
      placeholder="全部版本" value={versionId ?? undefined}
      options={opts.map((v) => ({ value: v.id, label: v.name + (v.latest ? "（最新）" : "") }))}
      onChange={(v) => setVersion(v ?? null)} />
  );
}

/** 顶栏帮助入口已抽成 HelpMenu.tsx（冻结锚点 shell-help 随组件迁移，见该文件头注释）。 */

export default function Shell() {
  const nav = useNavigate();
  const loc = useLocation();
  const { user, logout, project } = useAuth();
  // 打开过的页面（含固定段落点页）。由 ShellTabs 的 syncLocation 在导航时登记、
  // 关页签时移除；这里只负责把它们的 pane 挂在正文里。
  const { panes } = useShellTabs();
  // 顶栏/侧栏/内容区的底色与高度交给 ProLayout 的 layout token（见下方 token={{}}）：
  // 这些值本来就在 theme.ts 里，按当前模式现取，不另抄一份 hex。
  const mode = useTheme((s) => s.mode);
  const t = tokensFor(mode);
  // 系统参数只拉一次（403 静默）：非管理员读不到就是空，地址回落浏览器 origin。
  useEffect(() => { void bootstrapSiteUrl(); }, []);
  // D692（缺口 A3）：系统显示名（品牌区消费），空回落 "TestPilot"。
  const siteName = useSiteUrl((s) => s.siteName || "TestPilot");
  // D329：未读数轮询挂在壳层而不是消息中心页——铃铛在各页顶栏都要有数，
  // 挂在页面里会出现「人在缺陷页、铃铛永远 0」。返回的 cleanup 必须接住：
  // 壳层随登录重建，不接就是每次重新登录多一条 30s 定时器。
  useEffect(() => initInboxPolling(), []);
  // D318：项目应用开关按项目拉一次（导航/分享/脑图共读这份）。
  // 与 bootstrapSiteUrl 的区别是它必须跟着项目走——上一项目的开关答不了新项目的问题。
  const pid = project?.id ?? null;
  useEffect(() => { void bootstrapProjectApps(pid); }, [pid]);
  // 配置类模块（项目管理 / 系统设置）里，顶栏的「项目选择器 + 版本选择器」要收起来
  //（业主 2026-12-10：「为何项目管理和系统设置模块展示的时候，还是没有隐藏掉」）。
  // 它们是**业务列表的筛选器**——选中哪个项目/版本是为了筛接口、场景这些数据；
  // 配置页本身就是在管项目与版本，再摆一个"当前项目"的筛选框只会让人以为它筛的是配置。
  // 项目管理的子页自己带项目选择框（环境管理/版本管理），从哪儿选都清楚。
  const inConfigModule = (() => {
    const k = currentKey(loc.pathname);
    const g = k ? leafOf(k)?.group.key : "";
    return g === "g-project" || g === "g-sys";
  })();
  // 开关读取交给 moduleRoutes 做筛子；「取不到 = 全开」的规则只在 useAppEnabledFn 里写一处。
  const appEnabled = useAppEnabledFn(pid);
  // 侧栏折叠状态按浏览器记（设备偏好，不存服务端）。
  // D810（2026-12-25）：**默认折叠**成 44px 窄轨（MeterSphere 3.2.9 同构），
  // 悬停窄轨时用样式层「覆盖展开」出 150px 菜单（见 styles.css「悬停覆盖展开」段），
  // 主区仍按 44px 占位、不重排；手动点品牌区 / Ctrl+B 才改用户偏好并持久化。
  // 读不到 localStorage 或从未存过 → collapsed=true（存 "0" 才是显式展开）。
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try { return localStorage.getItem(SIDER_KEY) !== "0"; } catch { return true; }
  });
  const toggleCollapsed = useCallback((): void => {
    setCollapsed((c) => {
      try { localStorage.setItem(SIDER_KEY, c ? "0" : "1"); } catch { /* 只影响本次 */ }
      return !c;
    });
  }, []);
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

  // 用户区住在侧栏底部（见下方 menuFooterRender），弹层因此朝上开——向下开会伸出视口。
  const userMenu = (
    <Dropdown
      trigger={["click"]}
      placement="topLeft"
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
      <button type="button" data-testid="user-menu"
        className={"tp-user-menu" + (collapsed ? " tp-user-menu-collapsed" : "")}
        data-hover-label={collapsed ? (user?.name ?? "") : undefined}
        title={collapsed ? (user?.name ?? "未登录") : undefined}
        aria-label={"用户菜单：" + (user?.name ?? "未登录")}>
        <span className="tp-avatar" aria-hidden><UserOutlined size={14} /></span>
        {!collapsed && <Typography.Text className="tp-text-md" strong>{user?.name}</Typography.Text>}
      </button>
    </Dropdown>
  );

  return (
    <>
      <ProLayout
        title={siteName}
        // 折叠态的 class：顶栏要让开侧栏（见文件头），宽度跟着侧栏的展开/折叠换，
        // CSS 侧按这个类切 208 / 56 两个值——用 ProLayout 的 className 而不是 :has()，
        // 老浏览器与 e2e 都解析得动。
        className={collapsed ? "tp-sider-collapsed" : undefined}
        // 品牌区搬进侧栏顶部（业主 2026-12-10 裁定「logo 和一级菜单都在左侧，可收缩展开」）。
        // mix 形态下 ProLayout 不会自动画侧栏品牌区（renderLogoAndTitle 里 `layout === 'mix'`
        // 直接 return false），也不会把 onMenuHeaderClick 接到它上面（showSiderExtraDom 为假），
        // 所以这里自己渲染并自己接点击：整块品牌区 = 折叠/展开开关。
        menuHeaderRender={() => (
          <button type="button" className="tp-sider-brand" data-testid="sider-toggle"
            data-hover-label={collapsed ? siteName : undefined}
            title={collapsed ? "展开侧栏" : "收起侧栏"}
            aria-label={collapsed ? "展开侧栏" : "收起侧栏"}
            aria-expanded={!collapsed}
            onClick={toggleCollapsed}>
            <span className="tp-logo-mark"><RobotOutlined size={15} /></span>
            {!collapsed && <span className="tp-sider-brand-title">{siteName}</span>}
            {/* D852：折叠态 hover 时窄轨临时铺到 150px——菜单名由 ProLayout 自己的
                折叠标题露出来，但品牌名与用户名在 collapsed 分支里被整个卸载了，于是
                展开的是一块「只有图标、没有人名」的空壳。这里把名字挂到 data-* 上，
                由 styles.css 的折叠 hover 段用 ::after 在悬停这一瞬画出来：
                不往 DOM 里加文本节点，既有「折叠态不画标题」的契约保持原样。 */}
          </button>
        )}
        // 顶栏不再有品牌区（logo 在侧栏），所以这个槽整块关掉——留着会是一条占位的空 div。
        headerTitleRender={false}
        // mix + splitMenus=false：顶栏（内容槽 + 操作区）+ 左侧一级模块。
        // `side` 会把 actionsRender 全部塞进侧栏底部（实测：项目切换/搜索/用户名挤在左下角），
        // 而且它在桌面端根本不画顶栏（DefaultHeader 第一行就 return null）。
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
        // D810：不接 onCollapse —— 它不只来自用户的折叠开关：
        // ① ProLayout SiderMenu 默认 breakpoint='lg'，antd Sider 见到 matchMedia 桌面
        //    matches=false 且 collapsed=true 就回调 onCollapse(false)，把已持久化的折叠
        //    偏好当场顶回展开（reload 后 150px 的最真根因）；
        // ② BaseMenu 点任一菜单项也会调 onCollapse(true)，把手动展开的侧栏顶回收起。
        // 折叠只由品牌区 / Ctrl+B 的 toggleCollapsed 写，状态受控在 collapsed 上。
        // breakpoint={false} 一并关掉 antd Sider 的响应式回调（传 false → 不产生 matchMedia）。
        breakpoint={false}
        // 官方折叠钮默认在侧栏底部（业主明确否掉）；关掉，折叠统一走侧栏顶部的品牌区。
        collapsedButtonRender={false}
        // 一级模块平铺（2026-12-10 业主裁定）：没有 children 就没有可展开的子菜单，
        // 所以 openKeys/onOpenChange 这套手风琴受控状态一起删掉（见文件头）。
        menu={{ locale: false }}
        // 用户区在侧栏底部（业主 2026-12-10：「右上角的用户信息挪到左下角去，固定在菜单栏底部」）。
        // 走官方 menuFooterRender：它渲染在菜单滚动区**之外**（SiderMenu.js:214/254），
        // 菜单项再多滚起来也不会把它推走；自己往 .ant-layout-sider-children 里塞节点
        // 就得接管那层的 flex，ProLayout 升级一改就散。
        menuFooterRender={() => userMenu}
        breadcrumbRender={false}
        // 顶栏内容槽（业主 2026-12-10：「顶部不要面包屑，换成 tab」）：
        // 只剩页签条——项目选择器同日移到右侧操作区（见 actionsRender），这一槽整条给 tab。
        // 位置仍是官方钩子 headerContentRender，不自己写一层 div 去蹭 header 的 flex
        // （那会与 actions 抢行宽）。
        headerContentRender={() => <ShellTabs />}
        // 高亮口径：ProLayout 按 location.pathname 匹配 route.path。侧栏只画模块，
        // 所以给它「当前地址所属模块的落点」——在 /scene/7 上亮的是 API 测试那一项
        // （模块归属经 currentKey 的前缀回落），而不是什么都不选中。
        // 菜单外地址（/me）落点为 null：侧栏一项都不选中，不回落工作台。
        location={{ pathname: moduleLandingFor(loc.pathname, Boolean(user?.is_system_admin), appEnabled) ?? loc.pathname }}
        route={{ path: "/", routes: moduleRoutes(Boolean(user?.is_system_admin), appEnabled) }}
        // 模块项一律是真实落点（没有落点的模块整项不画，见 moduleRoutes），所以这里
        // 不再有 disabled / 动作叶子两条分支——二级项的动作叶子（Pilot 试验台）在页签条上。
        menuItemRender={(item, dom) => (
          <span style={{ display: "block", cursor: "pointer" }}
            onClick={() => { if (item.path) nav(item.path); }}>
            {dom}
          </span>
        )}
        actionsRender={() => [
          // 项目选择器与版本选择器是一对「看哪个项目 / 看哪个版本」的筛选器（业主
          // 2026-12-10：「顶部的项目选择框放到 tab 右边去，和版本号选择框挨一起」）。
          // 挨着摆才读得出它们是同一件事；留在页签条左边会让人以为它筛的是页签。
          ...(inConfigModule ? [] : [<ProjectSwitcher key="project" />, <VersionSwitcher key="version" />]),
          // 搜索退成一枚图标钮（业主 2026-12-10：「搜索框改成一个按钮，点击后弹出搜索框」）：
          // 它做的事和 ThemeToggle / 铃铛一样——一个动作，不需要一条 260px 的框占住顶栏。
          // 点开的还是同一个命令面板，Ctrl/⌘+K 与 / 两条快捷键照旧。仍是原生 button：
          // 曾用 readOnly Input 伪装，看着能打字、点开只是弹面板。
          <Tooltip key="search" title="搜索（⌘/Ctrl+K）">
            <button type="button" data-testid="shell-search" className="tp-iconbtn"
              aria-label="全局快捷查找，打开搜索面板"
              onClick={() => setPalette((p) => ({ open: true, nonce: p.nonce + 1 }))}>
              <SearchOutlined size={17} />
            </button>
          </Tooltip>,
          <ThemeToggle key="theme" />,
          <InboxBell key="inbox" />,
          <HelpMenu key="help" />,
        ]}
        contentStyle={{ padding: 0 }}
      >
        <div className="tp-content">
          {/* 页签条已搬进顶栏（业主 2026-12-10「顶部不要面包屑，换成 tab」），
              页框里只剩正文：.tp-content 的高度仍是「视口 − 顶栏高」，不再减条高。

              正文不是 <Outlet />（路由一变就整棵卸载），而是 TabPanes：每个打开过的
              页面各一个常驻 pane、叠在一起，切页签只渐隐渐显——业主 2026-12-10
              「不要切换 tab 就 destroy」，列表筛选/滚动/半截表单都得留着。 */}
          <TabPanes panes={panes} active={loc.pathname} routes={shellRoutes} />
        </div>
      </ProLayout>
      {/* nonce 只是「这一次唤起」的实例键（进入 effect 重置）；不拿它当 React key，
          否则每次打开都换实例，焦点还原抓到的是浮层自己而不是触发元素。 */}
      <CommandPalette open={palette.open} onClose={closePalette} />
      <ChangePasswordModal open={pwdOpen} onClose={() => setPwdOpen(false)} />
    </>
  );
}