// 全局框架（§11.7.1）：TopBar 56 + 侧栏 208 + 内容区 24。
import { Avatar, Dropdown, Layout, Menu, Select, Space, Typography } from "antd";
import { ApartmentOutlined, CloudServerOutlined, RobotOutlined, TeamOutlined, UserOutlined } from "@ant-design/icons";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth/store";
import type { ProjectOut } from "../auth/store";
import { get } from "../api/client";
import { useEffect, useState } from "react";

const { Header, Sider, Content } = Layout;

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
  const selected = loc.pathname.startsWith("/bench") ? ["bench"] : ["home"];
  return (
    <Layout style={{ minHeight: "100vh" }}>
      <Header className="tp-topbar" style={{ padding: "0 16px", lineHeight: "normal" }}>
        <div className="tp-logo">
          <RobotOutlined style={{ color: "#13A8A8", fontSize: 20 }} />
          TestPilot
        </div>
        <ProjectSwitcher />
        <div style={{ flex: 1 }} />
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
            selectedKeys={selected}
            onClick={({ key }) => nav(key === "bench" ? "/bench" : "/")}
            items={[
              { key: "home", icon: <TeamOutlined />, label: "工作台" },
              { key: "bench", icon: <CloudServerOutlined />, label: "Pilot 试验台" },
            ]}
          />
        </Sider>
        <Content className="tp-content" style={{ background: "#F6F8F7" }}>
          <Outlet />
        </Content>
      </Layout>
    </Layout>
  );
}
