// 全局框架（§11.7.1）：TopBar 56 + 侧栏 208（§11.1 模块树）+ 内容区 24。
// 未开放模块一律 disabled + Tooltip 标开放批次（诚实原则，不做假页面骗点击）：
// UI 测试 = 1C，ADB 测试 = 1D，MCP/Skills/通知 = 二期，计划/定时 = 三期。
// 顶部搜索框已随 T22 解锁：点击或 Ctrl/⌘+K 唤起全局快捷查找（CommandPalette）。
import { useEffect, useState, type ReactNode } from "react";
import { Avatar, Dropdown, Input, Layout, Menu, Select, Space, Tooltip, Typography } from "antd";
import {
  AndroidOutlined,
  ApartmentOutlined,
  ApiOutlined,
  CloudServerOutlined,
  DesktopOutlined,
  ProfileOutlined,
  RobotOutlined,
  SearchOutlined,
  SettingOutlined,
  TeamOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/store";
import type { ProjectOut } from "../auth/store";
import { get } from "../api/client";
import CommandPalette from "../components/CommandPalette";

const { Header, Sider, Content } = Layout;

type Leaf = { key: string; label: string; testid: string; to?: string; note?: string };
type Group = { key: string; label: string; icon: ReactNode; children: Leaf[] };

// §11.1 模块树：1A 只开 API 测试(接口/数据集) + 运行记录 + 系统设置；其余诚实标注开放批次。
const MENU: Group[] = [
  {
    key: "g-work",
    label: "工作台",
    icon: <TeamOutlined />,
    children: [
      { key: "home", label: "项目与工作台", testid: "nav-home", to: "/" },
      { key: "bench", label: "Pilot 试验台", testid: "nav-bench", to: "/bench" },
    ],
  },
  {
    key: "g-api",
    label: "API 测试",
    icon: <ApiOutlined />,
    children: [
      { key: "api", label: "接口管理", testid: "nav-api", to: "/api" },
      { key: "scene", label: "场景编排", testid: "nav-scene", to: "/scene" },
      { key: "datasets", label: "数据集", testid: "nav-datasets", to: "/datasets" },
    ],
  },
  {
    key: "g-ui",
    label: "UI 测试",
    icon: <DesktopOutlined />,
    children: [
      { key: "ui-elements", label: "元素库", testid: "nav-ui-elements", to: "/ui/elements" },
      { key: "ui-cases", label: "UI 用例", testid: "nav-ui-cases", to: "/ui/cases" },
    ],
  },
  // 设计文档 §14 批次表：1C = UI 测试，1D = ADB 测试（诚实标注要写对批次）
  {
    key: "g-adb",
    label: "ADB 测试",
    icon: <AndroidOutlined />,
    children: [
      { key: "adb-devices", label: "设备管理", testid: "nav-adb-devices", note: "1D 开放" },
      { key: "adb-cases", label: "ADB 用例", testid: "nav-adb-cases", note: "1D 开放" },
    ],
  },
  {
    key: "g-task",
    label: "任务中心",
    icon: <ProfileOutlined />,
    children: [
      { key: "runs", label: "运行记录", testid: "nav-runs", to: "/runs" },
      { key: "plans", label: "测试计划", testid: "nav-plans", note: "三期开放" },
      { key: "reports", label: "报告中心", testid: "nav-reports", to: "/reports" },
      { key: "cron", label: "定时任务", testid: "nav-cron", note: "1E 开放" },
    ],
  },
  {
    key: "g-sys",
    label: "系统设置",
    icon: <SettingOutlined />,
    children: [
      { key: "settings", label: "项目与成员", testid: "nav-settings", to: "/settings" },
      { key: "mcp", label: "MCP 服务", testid: "nav-mcp", note: "二期开放" },
      { key: "skills", label: "Skills", testid: "nav-skills", note: "二期开放" },
      { key: "notify", label: "通知渠道", testid: "nav-notify", note: "1E 开放" },
    ],
  },
];

// 仅这些 key 可跳转；其余 disabled（无 to ⇒ 不可点，也不注册路由）
const ROUTES: Record<string, string> = {};
const GROUP_OF: Record<string, string> = {};
for (const g of MENU) for (const l of g.children) {
  GROUP_OF[l.key] = g.key;
  if (l.to) ROUTES[l.key] = l.to;
}
const PATH_TO_KEY: Record<string, string> = Object.fromEntries(
  Object.entries(ROUTES).map(([k, p]) => [p, k]),
);

function ProjectSwitcher() {
  const { project, setProject } = useAuth();
  const [opts, setOpts] = useState<ProjectOut[]>([]);
  useEffect(() => {
    get<{ items: ProjectOut[] }>("/projects?size=200").then((r) => setOpts(r.items)).catch(() => undefined);
  }, [project]);
  return (
    <div data-testid="project-switcher" style={{ minWidth: 240 }}>
      <Select
        style={{ width: "100%" }}
        placeholder="选择项目"
        value={project?.id}
        options={opts.map((o) => ({ value: o.id, label: o.name }))}
        onChange={(id) => {
          const hit = opts.find((o) => o.id === id);
          setProject(hit ?? null);
        }}
        suffixIcon={<ApartmentOutlined />}
      />
    </div>
  );
}

export default function Shell() {
  const nav = useNavigate();
  const loc = useLocation();
  const { user, logout } = useAuth();
  const selectedKey = PATH_TO_KEY[loc.pathname] ?? "home";
  // 默认全展开：208px 侧栏二级项一眼可见（含禁用项的诚实标注），不做藏起来的一级折叠
  const [openKeys, setOpenKeys] = useState<string[]>(MENU.map((g) => g.key));
  const [paletteOpen, setPaletteOpen] = useState(false);
  // Ctrl+K / ⌘K 全局唤起（§11.4.19）；输入框里的组合键不劫持——输入框自己处理打字。
  // 注意不检查 isTypingTarget：Ctrl+K 在输入框里也不打字冲突，浏览器默认本来也是「聚焦地址栏/搜索」，
  // 这里抢过来做站内搜索更符合产品意图（Cmd+K 在聊天类应用里是同一惯例）。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const items = MENU.map((g) => ({
    key: g.key,
    icon: g.icon,
    label: g.label,
    children: g.children.map((l) => ({
      key: l.key,
      disabled: !l.to,
      label: (
        <span data-testid={l.testid}>
          {l.note ? <Tooltip title={l.note}><span>{l.label}</span></Tooltip> : l.label}
        </span>
      ),
    })),
  }));
  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Header className="tp-topbar" style={{ padding: "0 16px", lineHeight: "normal" }}>
        <div className="tp-logo">
          <RobotOutlined style={{ color: "#13A8A8", fontSize: 20 }} />
          TestPilot
        </div>
        <ProjectSwitcher />
        <div style={{ flex: 1 }} />
        <Tooltip title="全局快捷查找（⌘/Ctrl+K）">
          <Input data-testid="shell-search" prefix={<SearchOutlined />}
            placeholder="搜索接口/场景/用例" readOnly
            suffix={<span style={{ color: "#B4BBC2", fontSize: 11 }}>Ctrl K</span>}
            style={{ width: 240, cursor: "pointer" }}
            onClick={() => setPaletteOpen(true)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); setPaletteOpen(true); } }} />
        </Tooltip>
        <div style={{ width: 16 }} />
        <Dropdown
          data-testid="user-menu"
          menu={{
            items: [
              { key: "who", label: (user?.name ?? "") + "（" + (user?.account ?? "") + "）", disabled: true },
              { key: "logout", label: <span data-testid="logout">退出登录</span> },
            ],
            onClick: ({ key }) => {
              if (key === "logout") logout();
            },
          }}
        >
          <Space data-testid="user-menu" style={{ cursor: "pointer" }}>
            <Avatar size={28} icon={<UserOutlined />} style={{ background: "#2BA47D" }} />
            <Typography.Text>{user?.name}</Typography.Text>
          </Space>
        </Dropdown>
      </Header>
      <Layout>
        <Sider className="tp-sidebar" width={208} theme="light">
          <Menu
            mode="inline"
            style={{ borderInlineEnd: "none", paddingTop: 8 }}
            selectedKeys={[selectedKey]}
            openKeys={openKeys}
            onOpenChange={(ks) => setOpenKeys(ks as string[])}
            onClick={({ key }) => {
              const to = ROUTES[key];
              if (to !== undefined) nav(to);
            }}
            items={items}
          />
        </Sider>
        <Content className="tp-content" style={{ background: "#F6F8F7" }}>
          <Outlet />
        </Content>
      </Layout>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </Layout>
  );
}
