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
import { useState } from "react";
import { ReportsWorkbench } from "./reports";

// D722：对齐 MeterSphere 2.10 接口测试→测试报告：「场景 / 用例」两段切换。
// D822：默认页签按 MS 线上实测改为「场景」（web/.tmp/r2-api-ms-report-1440-fresh.png：
// 1440×900 首屏紫色选中格在「场景」上，下面表格行是「独立 场景 / 定时任务 / Error」）。
// 旧默认「用例」是既有行为，apiReports.test.tsx 的默认断言同 commit 跟着改。
// D758：切换按线上搬到**表格左上角**（ListToolbar 的 lead 槽，排在搜索框之前），
// 不再是页首独立一条。控件复用站内 .tp-view-seg 连体分段（styles.css:1711-1742）：
// 外框与选中底都是 --tp-primary-600 紫、白字、32px 高 —— 与 MS 的 Element 按钮组同尺。
// 切换只改传给工作台的 presetSubject，不另拉数据、不换路由：工作台的 useEffect 会把
// subjectType 跟进并回第 1 页（reports.tsx:340-344）。
type ApiReportSubject = "api_case" | "scenario";

function GatedApiReports() {
  const { project, user } = useAuth();
  const perms = patternsForProject(project, user?.is_system_admin);
  // hooks 必须无条件调用：useState 放在权限门提前 return 之前；缺位时这一段不渲染。
  // D822：默认「场景」——MS 线上接口测试→测试报告 1440 实测的选中态（同上注释）。
  const [subject, setSubject] = useState<ApiReportSubject>("scenario");
  if (!can(perms, "api:run:read")) {
    return (
      <div className="tp-fill" style={{ padding: "var(--tp-gap-lg)" }} data-testid="api-reports-no-gate">
        <EmptyState variant="locked" testId="api-reports-no-gate-body"
          title="缺少 api:run:read 权限，接口测试报告不可见"
          desc="后端逐请求复核同一枚位（report_list 的 ctx.require），没有旁路；刷新不会改变结论。" />
      </div>
    );
  }
  return (
    /* D758：切换塞进 ListToolbar 的 lead 槽（表格左上角、搜索框之前），页首不再独占一行。
       用站内既有 .tp-view-seg 连体分段（同接口三视图 / 功能用例的 ViewSeg）：选中格底是
       --tp-primary-600 紫、白字，外框同色，32px 高 —— 与 MS 线上 Element 按钮组同外观。
       自带 margin-bottom 是给直挂右列时留的，进了工具栏要把这一项外距收掉（inline）。 */
    <ReportsWorkbench presetSubject={subject} defaultDays={0} hideFailureWall toolbarLead={(
      <div role="tablist" aria-label="报告对象类型" data-testid="api-reports-subject-toggle"
        className="tp-view-seg" style={{ marginBottom: 0 }}>
        {([["scenario", "场景"], ["api_case", "用例"]] as const).map(([value, label]) => (
          <button key={value} type="button" role="tab" aria-selected={subject === value}
            className={"tp-view-seg__btn" + (subject === value ? " tp-view-seg__btn--active" : "")}
            onClick={() => setSubject(value)}>{label}</button>
        ))}
      </div>
    )} />
  );
}

export default function ApiReportsPage() {
  return (
    <div data-testid="page-api-reports" className="tp-fill-stack">
      {/* D758：线上 MS 的接口报告页头只有一行顶栏（面包屑/页签），没有 h1 大标题 + 描述。
          本仓的 PageHead 无 extra 时本就不占高（只登记 pageMeta → document.title / 顶栏页签标题），
          这里去掉 desc 一并停止往 pageMeta 写那句说明；title 保留，页签与文档标题还靠它。 */}
      <PageHead title="接口测试报告" />
      <ProjectGate>
        <GatedApiReports />
      </ProjectGate>
    </div>
  );
}
