// 平台治理页（2026-12-10 业主：「这些东西还是好好分配一下吧，入口乱七八糟的」）。
//
// 之前这些入口混在两处：项目设置的 Tab 里挂着一个「平台管理」索引，模型配置又被同时
// 放进系统设置——同一批"平台级"的东西被分在"项目"和"系统"两边，读起来很乱。
//
// 现在按归属重新分：平台级配置与治理**全部**在这一页，挂在「系统设置」模块下；
// 项目级的（成员/角色/执行配置/模板/缺陷状态/消息设置）留在「项目管理 → 项目设置」。
// 模型配置只在这里出现一次。
//
// 为什么不是把 11 项平铺成侧栏：900px 视口要滚两屏（2026-12-03 的实测，也是本页的由来）。
import { PageHead } from "../layout/ProjectGate";
import PlatformHub from "../settings/PlatformHub";

export default function PlatformGovernancePage() {
  return (
    <div data-testid="page-platform-governance" className="tp-fill-stack">
      <PageHead title="平台治理"
        desc="平台级配置与治理：模型、集成、资源池、插件、MCP/Skills、通知、系统参数、审计与仪表盘。" />
      <div className="tp-fill tp-fill-body">
        <PlatformHub />
      </div>
    </div>
  );
}
