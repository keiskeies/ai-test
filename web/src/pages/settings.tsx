// 系统设置（§11.4.27）。
//
// 2026-11-26 重组：Tab 不再按提交顺序追加，改成**静态表驱动**，两张表对应两个作用域：
//   ① 项目级（当前项目自己的配置）：项目成员 / 角色 / 执行配置 / 模板与字段 / 缺陷状态 / 消息设置；
//   ② 平台级（跨项目、仅平台管理员）：平台用户 / 审计日志。
//      模型配置已独立成 /models 一页（2026-11-26），不在本页出现第二次。
//      服务集成 / 资源池 / 插件登记已各自独立成页（2026-12-02），本页也不再出现。
// 三条硬规则（这次改动的全部意义）：
//   - 顺序来自常量数组，权限只决定「显不显示」，**不重排**——否则同一个功能在不同角色
//     的界面上位置不同，昨天的肌肉记忆今天就是错的；
//   - 一个功能只有一个入口：MCP / Skills 原来是「侧栏叶子 + 本页 Tab」双入口，现在收成
//     独立页（/settings/mcp、/settings/skills），本页不再重复；
//   - 名字跟内容对齐：原「项目设置」实际是应用开关 + 误报库 + 环境分组 + 脚本 → 执行配置。
// 门禁永远在后端，前端只负责「看不见的入口不给」。
import type { ReactNode } from "react";
import { useCallback, useState } from "react";
import { Tabs } from "antd";
import { useLocation } from "react-router-dom";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import MembersTab from "../settings/MembersTab";
import McpTab from "../settings/McpTab";
import SkillTab from "../settings/SkillTab";
import RolesTab from "../settings/RolesTab";
import ProjectMetaTab from "../settings/ProjectMetaTab";
import DefectFlowTab from "../settings/DefectFlowTab";
import NotifySubscriptionTab from "../settings/NotifySubscriptionTab";
import ProjectSettingsTab from "../settings/ProjectSettingsTab";
import PlatformHub from "../settings/PlatformHub";
import ConfigNav from "../settings/ConfigNav";
import StateView from "../ui/StateView";

/** 一枚 Tab：key 是深链锚点，scope 决定它归哪一段（也是排序的唯一依据）。 */
type TabDef = { key: string; label: string; node: ReactNode; show: boolean; scope: "project" | "platform" };

function SettingsWorkbench() {
  const { project, user, refreshProject } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canManageMembers = can(perms, "project:member:manage");
  // 2026-12-02：平台用户 / 审计日志已各自独立成页（/system/users、/system/audit-logs），
  // 服务集成 / 资源池 / 插件也各自成页。本页只剩项目级配置，不再有平台段。
  // D270：组织从本页移出，独立成 /orgs 页（组织管理员非系统管理员也要能进）。
  const canReadMeta = can(perms, "project:template:read");
  const canReadProjectSettings = can(perms, "project:application:read");
  const canUpdateProjectSettings = can(perms, "project:application:update")
    && can(perms, "project:fake_error:create");
  const canCreateMeta = can(perms, "project:template:create");
  const canUpdateMeta = can(perms, "project:template:update");
  const canDeleteMeta = can(perms, "project:template:delete");
  // D320：消息设置=项目级通知订阅。读位决定这签画不画，写位分三枚各自决定各自的入口。
  // 三枚分开不是讲究：内置 MEMBER 带 `-*:delete`，若删口也挂 `:update`，MEMBER 就会看见
  // 一颗按下去必 403 的删除钮（假门）；自定义角色只挂其中一枚时同理。
  const canReadSubscriptions = can(perms, "notify:subscription:read");
  const canCreateSubscriptions = can(perms, "notify:subscription:create");
  const canUpdateSubscriptions = can(perms, "notify:subscription:update");
  const canDeleteSubscriptions = can(perms, "notify:subscription:delete");
  // 2026-12-02：服务集成 / 资源池 / 插件登记已各自独立成页（/integrations、/resource-pools、
  // /plugins），本页不再有「集成与资源」Tab——一个功能只留一个入口。
  const [reload, setReload] = useState(0);

  // 改角色后必须重新拉项目：否则本页仍按旧 my_perms 渲染按钮，点了才被后端 403。
  const bump = useCallback(() => {
    setReload((n) => n + 1);
    void refreshProject();
  }, [refreshProject]);

  // ── 静态表：顺序就是界面上从左到右的顺序，改这里才改顺序 ────────────────────
  const projectTabs: TabDef[] = [
    { scope: "project", key: "members", label: "项目成员", show: true, node: (
      <MembersTab key={"m" + reload} projectId={pid} canManage={canManageMembers}
        canSaveView={can(perms, "search:view:create")}
        canDeleteView={can(perms, "search:view:delete")}
        selfId={user?.id ?? ""} onChanged={bump} />
    ) },
    // D37 §11.4.21：角色是项目级的（自定义角色挂在项目下、成员表里指派），紧挨成员排；
    // 原表把它放在最后 = 排在 5 个平台 Tab 之后，读起来像平台配置。
    { scope: "project", key: "roles", label: "角色", show: true, node: (
      <RolesTab key={"r" + reload} projectId={pid}
        canCreate={can(perms, "iam:role:create")} canUpdate={can(perms, "iam:role:update")}
        canDelete={can(perms, "iam:role:delete")} />
    ) },
    { scope: "project", key: "project-settings", label: "执行配置", show: canReadProjectSettings, node: (
      <ProjectSettingsTab key={"ps" + reload} projectId={pid}
        canUpdate={canUpdateProjectSettings}
        canSaveView={can(perms, "search:view:create")}
        canDeleteView={can(perms, "search:view:delete")} />
    ) },
    { scope: "project", key: "meta", label: "模板与字段", show: canReadMeta, node: (
      <ProjectMetaTab key={"pm" + reload} projectId={pid}
        canCreate={canCreateMeta} canUpdate={canUpdateMeta} canDelete={canDeleteMeta}
        canSaveView={can(perms, "search:view:create")}
        canDeleteView={can(perms, "search:view:delete")} />
    ) },
    // D267：缺陷状态流转是项目级配置（写位 defect:flow:manage；内置角色里只有项目管理员
    // 的 `*` 盖得住，MEMBER 的 `*:manage` 被排除——与 MS 的「状态流转设置」同一条线）。
    { scope: "project", key: "defect-flow", label: "缺陷状态", show: can(perms, "defect:flow:manage"), node: (
      <DefectFlowTab key={"df" + reload} projectId={pid} />
    ) },
    // D320：消息设置（项目级通知订阅）。放在缺陷状态之后是有意顺序——两条都是「缺陷这件事
    // 配在哪」，且都不改缺陷行本身；新增订阅要先有渠道，渠道是平台级资产（见页内如实提示）。
    { scope: "project", key: "notify-subscription", label: "消息设置", show: canReadSubscriptions, node: (
      <NotifySubscriptionTab key={"ns" + reload} projectId={pid}
        canCreate={canCreateSubscriptions} canUpdate={canUpdateSubscriptions}
        canDelete={canDeleteSubscriptions} />
    ) },
    // 配置分区导航（2026-12-10 业主）：环境/版本/文件/项目列表/组织/空间/用户组/用户
    // 不再是侧栏模块、也不占顶栏页签，统一从这里进。排在"项目成员"之后：成员是这座
    // 配置台最常用的入口（默认激活它），导航是"其余分区的索引"。
    { scope: "project", key: "config-nav", label: "配置导航", show: true, node: <ConfigNav /> },
    // 2026-12-03：平台治理页（模型/集成/资源池/插件/MCP/Skills/通知/参数/审计/版本视图）
    // 从侧栏收进这张二级导航；仅系统管理员可见。
    { scope: "platform", key: "platform-hub", label: "平台管理", show: Boolean(user?.is_system_admin), node: (
      <PlatformHub />
    ) },
  ];

  const visible = projectTabs.filter((t) => t.show);
  const items = visible.map((t) => ({
    key: t.key,
    label: t.label,
    children: t.node,
  }));

  return (
    // 必须同时挂 .tp-fill：.tp-fill-stack > * 只把 flex 给 .tp-fill（styles.css:341-342），
    // 只写 .tp-fill-body 会被同特异性的后代选择器覆盖回 flex:0 0 auto，整块卡在内容高。
    <div data-testid="settings-body" className="tp-fill tp-fill-body">
      {/* 抬头那行「当前项目「X」·我的角色 Y」已删（2026-12-01 业主指认多余）：项目名顶栏
          切换器就是它，角色工作台也有，同屏画两遍不增信息。Tabs 因此是 body 第一个子节点。 */}
      {/* 视觉层次：line 型 Tabs + 整块内容区落进一张 tp-card——否则 tab 栏与内容悬在同一片
          底色上，分不出「壳」与「页」。className 直接挂在 Tabs 根上（而不是再包一层 div）：
          Tabs 根自带 testid 与 ant-tabs 类，settings.test.tsx 钉着「body.children[0] 就是 tab 根」。 */}
      <Tabs type="line" className="tp-card" style={{ padding: "var(--tp-gap-xs) var(--tp-gap-md) var(--tp-gap-md)" }}
        defaultActiveKey={items[0]?.key} items={items} data-testid="settings-tabs" destroyOnHidden />
    </div>
  );
}

/** MCP / Skills 的权限闸（与它们当初作为 Tab 时的口径一致：isSysAdmin + 治理位）。 */
function PlatformToolPanel({ kind }: { kind: "mcp" | "skills" }) {
  const { project, user } = useAuth();
  const perms = patternsForProject(project!, user?.is_system_admin);
  const isSysAdmin = Boolean(user?.is_system_admin);
  const allowed = kind === "mcp"
    ? isSysAdmin && can(perms, "mcp:server:read")
    : isSysAdmin && can(perms, "skill:manage");
  if (!allowed) {
    // 不给一个点了就 403 的界面：直访深链时如实说明，不给假按钮。
    return (
      <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }}>
        {/* D427：同 auditLogs——权限门该画 locked（锁），不是默认 empty（信封）。文案逐字未动。 */}
        <StateView kind="locked" title={kind === "mcp" ? "没有 MCP 治理权限" : "没有 Skills 治理权限"}
          desc="这一页只对平台管理员开放；需要开通请联系平台管理员。" />
      </div>
    );
  }
  return kind === "mcp"
    ? <McpTab canManage={can(perms, "mcp:server:manage")} />
    : <SkillTab canManage={can(perms, "skill:manage")} />;
}

export default function SettingsPage() {
  const { pathname } = useLocation();
  // 三个路由共用本文件的出口，但只有 /settings 是 Tab 页：MCP / Skills 是独立页，
  // 不再以 Tab 的形式在本页出现第二次（一个功能一个入口）。
  if (pathname === "/settings/mcp" || pathname === "/settings/skills") {
    const mcp = pathname === "/settings/mcp";
    return (
      <div data-testid="page-settings" className="tp-fill-stack">
        <PageHead title={mcp ? "MCP 服务" : "Skills"}
          desc={mcp
            ? "平台级配置：外部工具服务器的连接、工具清单与启停。"
            : "平台级配置：技能目录同步、启停与全文查看。"} />
        <ProjectGate>
          <div className="tp-fill tp-fill-body">
            <PlatformToolPanel kind={mcp ? "mcp" : "skills"} />
          </div>
        </ProjectGate>
      </div>
    );
  }
  return (
    <div data-testid="page-settings" className="tp-fill-stack">
      <PageHead title="项目设置"
        desc="当前项目自己的配置：成员、角色、执行配置、模板与字段、缺陷状态、消息订阅；平台级配置已各自独立成页。" />
      <ProjectGate>
        <SettingsWorkbench />
      </ProjectGate>
    </div>
  );
}
