// 定时任务的主体类型 → 中文展示名。**唯一真源在这一个文件**。
//
// 为什么单独一份：ScheduleTaskDrawer.tsx:91 的 SUBJECT_LABEL 是它的私有常量，而首页（D616）
// 与消息深链（D615）都要显示同一个名字。复制三份就是三份真相——本仓已有 fakeErrorVocab
// 与 subjectRoute 两份同源约定（前者钉「后端 SUBJECT_LABELS 键集 = 前端 pattern」），
// 这份是同一纪律的第三次应用。
//
// 与后端的关系：schedule/service.py 的 SUBJECT_TYPES + SUBJECT_LABELS 是**注册与回执**的
// 真源（那里有 assert 钉两者同步）。本文件是**展示**用的只读副本，键集必须与它一致——
// 一致性由 subjectVocab.contract.test.ts 从后端源码抠键集来钉，不靠人记。
//
// 查不到就原样输出原码（不编中文）：新增主体类型而后端还没给中文名时，看到 perf_xxx
// 比看到「其他」更容易报出 bug。
const SCHEDULE_SUBJECT_LABEL: Record<string, string> = {
  scenario: "场景", plan: "测试计划", plan_report: "计划报告", perf_case: "性能",
  ui_case: "UI 用例", ui_scenario: "UI 场景", openapi_sync: "OpenAPI同步",
  retention_cleanup: "保留期清理", report_email: "企业邮件报告",
};

/** 主体类型的展示名。查不到 → 原样返回原码（见文件头最后一条）。 */
export function scheduleSubjectLabel(subjectType: string): string {
  return SCHEDULE_SUBJECT_LABEL[subjectType] ?? subjectType;
}

/** 接口测试首页（D616）算「接口侧定时任务」的四类主体。
 *  依据：这四类的主体都在接口/测试域内（场景、计划、计划报告、压测用例），首页谈得上；
 *  ui_case / openapi_sync / retention_cleanup / report_email 各有自己的归属页，不进这一格。
 *  与后端 api_test/home_services.py 的 _SCENARIO_SUBJECTS 同尺——改这里要改那边。 */
export const API_HOME_SUBJECTS: readonly string[] =
  ["scenario", "plan", "plan_report", "perf_case"];
