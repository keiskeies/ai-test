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
import { MoonOutlined, QuestionCircleOutlined, RobotOutlined, SearchOutlined, SunOutlined, UserOutlined } from "../ui/icons";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/store";
import type { ProjectOut } from "../auth/store";
import { get } from "../api/client";
import CommandPalette from "../components/CommandPalette";
import ChangePasswordModal from "./ChangePasswordModal";
import { useTheme } from "../ui/themeMode";
import { metrics, tokensFor } from "../theme";
import type { ThemePref } from "../ui/themeMode";
// 菜单树与它的派生（路由表/当前项/面包屑前缀）在 navMenu：面包屑层级必须与侧栏同源。
import { ROUTES, currentKey, menuRoutes, trailFor } from "./navMenu";
import HeaderCrumbs from "./HeaderCrumbs";
// D329 / 审计 A1：顶栏未读入口。数字与消息中心页共用 shared/inboxStore 一份真相。
import InboxBell from "./InboxBell";
import { initInboxPolling } from "../shared/inboxStore";
// 系统参数（site_url / help_url）：登录壳挂载时拉一次，供分享/Mock 地址与顶栏帮助入口消费。
import { bootstrapSiteUrl, useSiteUrl } from "../api/systemParams";
// D318：项目应用开关（关掉即从侧栏/分享/脑图入口消失）——口径与消费点见 shared/projectApps.ts。
import { bootstrapProjectApps, useAppEnabledFn } from "../shared/projectApps";

const SIDER_KEY = "tp_sider_collapsed";
const THEME_ORDER: ThemePref[] = ["system", "light", "dark"];
const THEME_LABEL: Record<ThemePref, string> = { system: "跟随系统", light: "浅色", dark: "深色" };

function ProjectSwitcher() {
  const { project, setProject } = useAuth();
  const [opts, setOpts] = useState<ProjectOut[]>([]);
  // 失败要留痕：下拉空了会露 antd 的「暂无数据」——对正在项目里的人说「你没有项目」。
  const [failed, setFailed] = useState(false);
  // 列表到货前不能判「当前项目不在这批里」：那一帧会把好的项目也判成失效。
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    get<{ items: ProjectOut[] }>("/projects?size=200")
      .then((r) => { setFailed(false); setOpts(r.items); })
      .catch(() => setFailed(true))
      .finally(() => setLoaded(true));
  }, [project]);
  // 快照里的项目不在服务端列表里 = 它已经被删/你已被移出（2026-11-25：顶栏因此显示过
  // 一串 uuid）。这时不拿 uuid 充当「项目名」，直接说清楚要重选；清快照由 bootstrap 做。
  const gone = loaded && !!project && !opts.some((o) => o.id === project.id);
  return (
    <div data-testid="project-switcher" className="tp-project-switcher">
      <Select
        style={{ width: "100%" }}
        variant="filled"
        placeholder={gone ? "当前项目已失效，请重新选择" : "选择项目"}
        value={gone ? undefined : project?.id}
        options={opts.map((o) => ({ value: o.id, label: o.name }))}
        notFoundContent={failed
          ? "项目列表没取到，可能是网络不通——当前项目照常可用，重新进入本页可重试"
          : undefined}
        onChange={(id) => {
          const hit = opts.find((o) => o.id === id);
          setProject(hit ?? null);
        }}
      />
    </div>
  );
}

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

/** 主题三态循环：图标反映当前生效模式（system 时显示实际深浅）。 */
function ThemeToggle() {
  const { pref, mode, setPref } = useTheme();
  const next = THEME_ORDER[(THEME_ORDER.indexOf(pref) + 1) % THEME_ORDER.length];
  return (
    <Tooltip title={`主题：${THEME_LABEL[pref]}（点击切到${THEME_LABEL[next]}）`}>
      <button type="button" className="tp-iconbtn" data-testid="theme-toggle"
        aria-label={`主题：${THEME_LABEL[pref]}，切换到${THEME_LABEL[next]}`}
        onClick={() => setPref(next)}>
        {mode === "dark" ? <MoonOutlined size={17} /> : <SunOutlined size={17} />}
      </button>
    </Tooltip>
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
        // 菜单形态跟随折叠态（2026-11-26 业主裁定）：
        // - 展开：type=group——一级画成「分组标签 + 分隔线」（非可折叠 submenu）。
        //   ① 叶子图标只在 group 模式渲染（BaseMenu: hasIcon = level===0 || isGroup && level===1），
        //      submenu 下叶子图标槽恒 display:none，17 个叶子文字全贴同一根左轨；
        //   ② 全展开布局里 submenu 的折叠箭头是冗余 affordance（默认永远展开）；
        //   ③ 折叠态组间留 4px 分隔。
        // - 折叠：type=sub——只留 6 枚一级分组图标（一级恒有图标），hover 出 antd 原生
        //   飞层列子项。group 模式做不到这件事：collapsedShowGroupTitle 在 group 下实测
        //   无效，折叠轨 6 个 .ant-menu-item-group-title 全 display:none、宽高 0，
        //   既无分组图标也无飞层，17 个叶子平铺成一条图标轨（2026-11-22 复测）。
        // defaultOpenAll 在 sub 模式折叠态不生效为「飞层常开」：antd inline-collapsed
        // 的 submenu 一律走 popup，点/悬停才出（实测见下方 submenu 飞层验证）。
        menu={{ type: collapsed ? "sub" : "group", defaultOpenAll: true, autoClose: false, locale: false, collapsedShowGroupTitle: true }}
        // 面包屑改由我们自己画（HeaderCrumbs）：ProLayout 自带的只认 route.name，
        // 而详情页的尾节点来自页面声明（PageHead），框架那条链路拿不到。
        // 位置仍是官方钩子 headerContentRender——插在品牌区与全局操作区之间，
        // 不自己写一层 div 去蹭 header 的 flex（那会与 logo/actions 抢行宽）。
        breadcrumbRender={false}
        headerContentRender={() => <HeaderCrumbs trail={trailFor(loc.pathname)} />}
        location={{ pathname: ROUTES[selectedKey] ?? loc.pathname }}
        route={{ path: "/", routes: menuRoutes(Boolean(user?.is_system_admin), appEnabled) }}
        menuItemRender={(item, dom) => {
          const to = item.path && !item.path.startsWith("/_disabled") ? item.path : undefined;
          return (
            <span style={{ display: "block", cursor: to ? "pointer" : "not-allowed" }}
              onClick={() => { if (to) nav(to); }}>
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