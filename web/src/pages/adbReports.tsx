// ADB 测试报告（模块内 tab 页面）：subject_type=adb_case 的执行结论读面。
// 复用报告中心的 ReportsWorkbench，只锁死 subject_type=adb_case 并给模块专属标题/说明。
// 与报告中心的分工：那一页混排所有对象类型，这一页是 ADB 模块自己的报告入口。
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { ReportsWorkbench } from "./reports";

export default function AdbReportsPage() {
  return (
    <div data-testid="page-adb-reports" className="tp-fill-stack">
      <PageHead title="ADB 测试报告"
        desc="ADB 用例执行的报告归档；调试运行默认不入榜，在「高级搜索」里可打开「含调试」。" />
      <ProjectGate>
        <ReportsWorkbench presetSubject="adb_case" />
      </ProjectGate>
    </div>
  );
}
