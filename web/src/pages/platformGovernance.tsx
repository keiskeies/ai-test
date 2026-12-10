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
import { PageHead } from "../layout/ProjectGate";
import SideTabs from "../ui/SideTabs";
import { PLATFORM_ENTRIES } from "../settings/platformEntries";

export default function PlatformGovernancePage() {
  return (
    <div data-testid="page-platform-governance" className="tp-fill-stack">
      <PageHead title="平台治理"
        desc="平台级配置与治理：模型、集成、资源池、插件、MCP / Skills、通知、系统参数、审计与仪表盘。" />
      <SideTabs entries={PLATFORM_ENTRIES} tabTestId="platform-tab"
        bodyTestId="platform-panel" ariaLabel="平台治理分区" />
    </div>
  );
}
