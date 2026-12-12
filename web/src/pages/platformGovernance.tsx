// 平台治理（2026-12-10 业主：「这个页面可以做成内部 tabbar」→「可以做成左侧 tab」）。
//
// 左侧竖排 tab + 右侧内容，壳就是共用的 ui/SideTabs（项目管理 → 项目设置用同一个）。
// **切 tab 不动路由**（业主：「内部 tab 切换为何会影响路由地址」）：这是页面内的状态，
// 地址栏与浏览器前进后退都不该变。各页原有的独立路由（/models、/audit-logs …）仍然保留，
// 用于从外部深链直接进入某一页。
//
// 为什么不是抽屉：模型配置有表单、资源池有表格、审计日志是长列表；抽屉宽度封顶，
// 表格一挤就要横向滚，弹窗还会在抽屉里再套一层。左侧 tab 让每页保持整页宽度。
//
// 为什么左侧而不是顶部：11 个中文标题横排要 700px 以上，会把内容挤窄；竖排还能写
// 一行说明，和侧栏「一级模块」的读法一致。
//
// 权限（2026-12-13 D-5）：这一页**按条目自身的读门逐项过滤**，不按「是不是系统管理员」整页过滤。
// 原因是实测出来的：11 项里服务集成 / 资源池 / 插件管理 / 版本视图这四项的读门不带 system: 前缀，
// 普通成员在后端真读得到（后端只恒补 `-system:*` 这一条拒绝，iam/project_services.py:57），
// 而这四项的侧栏叶子全是 hidden —— 也就是说 /platform 里这几枚 tab 是它们**唯一的菜单入口**。
// 整页按 is_system_admin 挡掉，等于把这四项对普通成员物理隐藏，那是把能力藏没（假门的反方向）。
// 谓词逐条照抄各页自己那一行（见 settings/platformEntries.tsx 的行内出处），
// 于是「tab 画不画」与「点进去那页画不画 locked」天然同真同假。
// 一项都读不到时才整页一句话（下面 visible.length === 0 那一支），口径同 pages/settings.tsx:153
// 的同类写法：画 locked（锁 + 不暗示重试），不画 EmptyState 的「为空」。
import { PageHead } from "../layout/ProjectGate";
import SideTabs from "../ui/SideTabs";
import { PLATFORM_ENTRIES } from "../settings/platformEntries";
import { useAuth } from "../auth/store";
import { patternsForProject } from "../auth/perms";
import StateView from "../ui/StateView";

export default function PlatformGovernancePage() {
  const { project, user } = useAuth();
  const isSysAdmin = Boolean(user?.is_system_admin);
  // 与各独立页面同一句调用（如 pages/resourcePools.tsx:10）：输入相同 ⇒ 判定相同。
  const perms = patternsForProject(project, isSysAdmin);
  const visible = PLATFORM_ENTRIES.filter((e) => e.read({ perms, isSysAdmin }));

  // 零可读：整页一句人话。此时不画 SideTabs，也不画原来那句「列全部类目」的 desc ——
  // 一句「你看不到任何一项」配一句「这里有模型、集成、资源池……」是自相矛盾。
  // 路由本身不藏（navMenu.tsx 里 PLATFORM_ONLY 那段注释的既有口径：直访仍进得去，页面给诚实说明）。
  if (visible.length === 0) {
    return (
      <div data-testid="page-platform-governance" className="tp-fill-stack">
        <PageHead title="平台治理" />
        <StateView kind="locked" testId="platform-governance-locked"
          title="平台治理只对平台管理员开放"
          desc="这一页收的是全站级的配置与留痕，需要开通请联系平台管理员。" />
      </div>
    );
  }

  return (
    <div data-testid="page-platform-governance" className="tp-fill-stack">
      <PageHead title="平台治理"
        desc="平台级配置与治理：模型、集成、资源池、插件、MCP / Skills、通知、系统参数、审计与仪表盘。" />
      <SideTabs entries={visible} tabTestId="platform-tab"
        bodyTestId="platform-panel" ariaLabel="平台治理分区" />
    </div>
  );
}
