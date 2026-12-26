// 性能首页只读投影（4.5）——后端 app/modules/performance/home_services.py 的镜像。
// 与 api/performance.ts（E1 的文件）刻意分家：一条 GET 回全部分段，每段自带 state
// （缺内容位时段内「空 + 点名」，200 不 403）——track 首页的 SectionState 同形。
import { get } from "./client";

export type PerfHomeSectionState = {
  ok: boolean;
  reason: string | null;           // 稳定码：no_perm
  detail: string | null;           // 人话说明（点名缺哪一位）
};

export type PerfHomeCalendarDay = { day: string; count: number };

export type PerfHomeCases = {
  state: PerfHomeSectionState;
  total: number;
  recycled: number;
  jmx: number;
  /** 0134：测试创建热力图（近 28 天按 created_at UTC 日计数，只含有创建的日）。 */
  created_calendar?: PerfHomeCalendarDay[];
  note: string;
};

export type PerfHomeReports = {
  state: PerfHomeSectionState;
  total: number;
  by_status: Record<string, number>;
  this_week: number;
  calendar: PerfHomeCalendarDay[];
  note: string;
};

export type PerfHomeRunning = {
  state: PerfHomeSectionState;
  running: number | null;          // 恒 null：无在途态数据源（note 说原因），不画 0
  note: string;
};

export type PerfHomeScheduleItem = {
  id: string;
  name: string;
  subject_id: string;
  cron: string;
  enabled: boolean;
  updated_at: string | null;
  next_run_at: string | null;
  /** D1092：被测性能用例名（后端表名 join perf_case；用例已不存在 → null）。 */
  subject_name?: string | null;
  /** D1092：创建人姓名（后端把 schedule_task.created_by 的 user.id join app_user.name；查不到 → null）。 */
  created_by_name?: string | null;
};

export type PerfHomeSchedules = {
  state: PerfHomeSectionState;
  total: number;
  enabled: number;
  /** 0134：定时任务明细（最多 20 条，按更新时间倒序）。 */
  items?: PerfHomeScheduleItem[];
  note: string;
};

/** D618：最近一条压测用例。 */
export type PerfHomeRecentCase = {
  id: string;
  name: string;
  updated_at: string | null;
  status?: string;
  source?: string;
  /** D1092：创建时刻（perf_case.created_at 透出；既有列，不含迁移）。 */
  created_at?: string | null;
  /** D1092：创建时刻的人名快照（perf_case.created_by_name 透出；存量 NULL 如实 null）。 */
  created_by_name?: string | null;
};

/** D618：最近一条压测报告。case_name 是生成时的快照名，改名后不回溯（与报告列表同尺）。 */
export type PerfHomeRecentRun = {
  id: string;
  case_name: string;
  status: string;
  created_at: string | null;
  trigger_source?: string | null;
  created_by_name?: string | null;
};

export type PerfHomeRecentCasesBlock = {
  state: PerfHomeSectionState;
  items: PerfHomeRecentCase[];
  note: string;
};

export type PerfHomeRecentRunsBlock = {
  state: PerfHomeSectionState;
  items: PerfHomeRecentRun[];
  note: string;
};

export type PerfHome = {
  cases: PerfHomeCases;
  reports: PerfHomeReports;
  running: PerfHomeRunning;
  schedules: PerfHomeSchedules;
  /** D618：最近用例（与用例段同权限位）。 */
  recent_cases: PerfHomeRecentCasesBlock;
  /** D618：最近报告（进门位已保证 report:read）。 */
  recent_runs: PerfHomeRecentRunsBlock;
};

const enc = encodeURIComponent;

export const perfHomeApi = {
  summary: (projectId: string) =>
    get<PerfHome>("/performance-home?project_id=" + enc(projectId), { silent: true }),
};
