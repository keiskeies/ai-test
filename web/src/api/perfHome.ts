// 性能首页只读投影（4.5）——后端 app/modules/performance/home_services.py 的镜像。
// 与 api/performance.ts（E1 的文件）刻意分家：一条 GET 回全部分段，每段自带 state
// （缺内容位时段内「空 + 点名」，200 不 403）——track 首页的 SectionState 同形。
import { get } from "./client";

export type PerfHomeSectionState = {
  ok: boolean;
  reason: string | null;           // 稳定码：no_perm
  detail: string | null;           // 人话说明（点名缺哪一位）
};

export type PerfHomeCases = {
  state: PerfHomeSectionState;
  total: number;
  recycled: number;
  jmx: number;
  note: string;
};

export type PerfHomeCalendarDay = { day: string; count: number };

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

export type PerfHomeSchedules = {
  state: PerfHomeSectionState;
  total: number;
  enabled: number;
  note: string;
};

export type PerfHome = {
  cases: PerfHomeCases;
  reports: PerfHomeReports;
  running: PerfHomeRunning;
  schedules: PerfHomeSchedules;
};

const enc = encodeURIComponent;

export const perfHomeApi = {
  summary: (projectId: string) =>
    get<PerfHome>("/performance-home?project_id=" + enc(projectId), { silent: true }),
};
