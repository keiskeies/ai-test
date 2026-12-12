// ADB 测试报告（模块内 tab 页面）：subject_type=adb_case 的执行结论读面。
// 复用报告中心的 ReportsWorkbench，只锁死 subject_type=adb_case 并给模块专属标题/说明。
// 与报告中心的分工：那一页混排所有对象类型，这一页是 ADB 模块自己的报告入口。
//
// D-6 整页权限门（计划 2026-12-12）：与 apiReports.tsx 同一枚位、同一手法——
// 读位取 api:run:read（后端 report_list ctx.require，execution/report_services.py:228），
// 缺位时早返回 locked 说明，工作台一请求都不发（§13.0：没权限 ≠ 加载失败）。
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import EmptyState from "../ui/EmptyState";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ReportsWorkbench } from "./reports";

function GatedAdbReports() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  if (!can(perms, "api:run:read")) {
    return (
      <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }} data-testid="adb-reports-no-gate">
        <EmptyState variant="locked" testId="adb-reports-no-gate-body"
          title="缺少 api:run:read 权限，ADB 测试报告不可见"
          desc="后端逐请求复核同一枚位（report_list 的 ctx.require），没有旁路；刷新不会改变结论。" />
      </div>
    );
  }
  return <ReportsWorkbench presetSubject="adb_case" />;
}

export default function AdbReportsPage() {
  return (
    <div data-testid="page-adb-reports" className="tp-fill-stack">
      <PageHead title="ADB 测试报告"
        desc="ADB 用例执行的报告归档；调试运行默认不入榜，在「高级搜索」里可打开「含调试」。" />
      <ProjectGate>
        <GatedAdbReports />
      </ProjectGate>
    </div>
  );
}
