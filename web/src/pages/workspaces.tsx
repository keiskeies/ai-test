// 工作空间独立页（G1 / 计划 6.1 + 6.2）：空间与其配额，同一页两张表。
//
// 为什么空间与配额合成一页而不是两个入口：配额是"这个空间能建多少"的属性，编辑抽屉
// QuotaEditDrawer 本来就是两边共用（WorkspaceTab 行菜单与配额页进的是同一个抽屉，
// 见 QuotaTab.tsx 头注）——拆成两个顶级入口等于给同一个动作开两扇门，正是
// settings.tsx 那条"一个功能只有一个入口"要避免的形状。
//
// 不套 ProjectGate：空间与组织同为平台级分组层，不依赖当前项目（orgs.tsx 同形）。
// 可见性也不设"仅系统管理员"的门：后端 workspace_list / quota 概览对非管理员按空间角色
// 逐行投影 my_role（见 api/workspaces.ts 头注），空间管理员看得懂自己那几行、
// 按不动的按钮由组件自己收掉。这里画一扇"仅管理员"的门就会把空间管理员挡成死路——
// D270 组织页当年就是死在这一点上。
import { useState } from "react";
import { Tabs } from "antd";
import { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import WorkspaceTab from "../settings/WorkspaceTab";
import QuotaTab from "../settings/QuotaTab";

export default function WorkspacesPage() {
  const { user } = useAuth();
  const isSysAdmin = Boolean(user?.is_system_admin);
  // 只记"看过哪一签"：两签各自拉各自的列表，切走即卸（destroyOnHidden），
  // 不留一份切回时已经过期的表。
  const [tab, setTab] = useState("spaces");
  return (
    <div data-testid="page-system-workspaces" className="tp-fill-stack">
      <PageHead title="工作空间"
        desc="空间是项目的管理与配额层：管成员与项目归属、定五类资产的限额与硬拦截；项目数据的可见性仍由项目成员决定。" />
      <div className="tp-fill tp-fill-body">
        <Tabs type="line" className="tp-card"
          style={{ padding: "var(--tp-gap-xs) var(--tp-gap-md) var(--tp-gap-md)" }}
          activeKey={tab} onChange={setTab} data-testid="system-workspaces-tabs" destroyOnHidden
          items={[
            { key: "spaces", label: "空间管理", children: <WorkspaceTab isSysAdmin={isSysAdmin} /> },
            { key: "quota", label: "配额", children: <QuotaTab isSysAdmin={isSysAdmin} /> },
          ]} />
      </div>
    </div>
  );
}
