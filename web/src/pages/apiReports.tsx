// 接口测试报告（模块内 tab 页面）：subject_type=api_case 的执行结论读面。
// 复用报告中心的 ReportsWorkbench，只锁死 subject_type=api_case 并给模块专属标题/说明。
// 与报告中心的分工：那一页混排所有对象类型，这一页是 API 模块自己的报告入口。
//
// D-6 整页权限门（计划 2026-12-12）：缺 api:run:read 时早返回 locked 说明，不挂工作台——
// 工作台一挂载就打 /reports、/runs/failure-distribution，后端 report_list /
// failure_services 都 ctx.require("api:run:read")（execution/report_services.py:228），
// 缺位时那些请求必然 403；把「没权限」演成「请求失败」正是 §13.0 禁的句式。
// 判定用 auth/perms 的生效模式（服务端 my_perms 优先、系统管理员 "*" 直过），不读 my_role。
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import EmptyState from "../ui/EmptyState";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ReportsWorkbench } from "./reports";

function GatedApiReports() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  if (!can(perms, "api:run:read")) {
    return (
      <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }} data-testid="api-reports-no-gate">
        <EmptyState variant="locked" testId="api-reports-no-gate-body"
          title="缺少 api:run:read 权限，接口测试报告不可见"
          desc="后端逐请求复核同一枚位（report_list 的 ctx.require），没有旁路；刷新不会改变结论。" />
      </div>
    );
  }
  return <ReportsWorkbench presetSubject="api_case" />;
}

export default function ApiReportsPage() {
  return (
    <div data-testid="page-api-reports" className="tp-fill-stack">
      <PageHead title="接口测试报告"
        desc="接口定义与接口用例执行的报告归档；调试运行默认不入榜，在「高级搜索」里可打开「含调试」。" />
      <ProjectGate>
        <GatedApiReports />
      </ProjectGate>
    </div>
  );
}
