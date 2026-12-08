// 跨定义平铺 CASE 视图（Phase 2.2 / 差距 G14）。
// 后端 app/modules/api_test/case_view_services.py 为准（GET /api-case-view，perm api:case:read）。
//
// 行集口径（后端文件头写死，页面文案要能对上）：
//   用例行 = project + status==normal + 可见性 ∩ 所属接口存活（非回收）；
//   last_run_* / env_name = 该用例最近一条 run_record（含 debug 与在途——「最近一次」是
//   事实陈述不是统计），从没跑过 = null，前端画「—」。
// size 上限 le=200（页脚预设 20/50/100 的依据）；priority 只收 P0–P3，否则 422。
import { get } from "./client";
import type { Page } from "./api";

export interface CaseViewRow {
  id: string;
  name: string;
  priority: string;
  definition_id: string;
  definition_name: string;
  definition_method: string;
  definition_path: string;
  owner_id: string | null;
  owner_name: string | null;        // 账号已删 → null → 画「—」
  last_run_status: string | null;   // run_record.status 原值；null = 从没跑过
  last_run_at: string | null;
  env_name: string | null;          // 最近一次运行的环境快照（非用例行上的列）
  updated_at: string | null;
}

function qs(q: Record<string, unknown>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined || v === null || v === "") continue;
    sp.append(k, String(v));
  }
  const s = sp.toString();
  return s ? "?" + s : "";
}

export const apiCaseViewApi = {
  list: (q: {
    project_id: string; current?: number; size?: number;
    keyword?: string; priority?: string; definition_id?: string;
  }) => get<Page<CaseViewRow>>("/api-case-view" + qs(q), { silent: true }),
};
