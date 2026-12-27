// 接口用例的客户端两处（写侧那处见文件末尾）。
//
// 读侧 = 跨定义平铺 CASE 视图（Phase 2.2 / 差距 G14）。
// 后端 app/modules/api_test/case_view_services.py 为准（GET /api-case-view，perm api:case:read）。
//
// 行集口径（后端文件头写死，页面文案要能对上）：
//   用例行 = project + status==normal + 可见性 ∩ 所属接口存活（非回收）；
//   last_run_* / env_name = 该用例最近一条 run_record（含 debug 与在途——「最近一次」是
//   事实陈述不是统计），从没跑过 = null，前端画「—」。
// size 上限 le=200（页脚预设 5/10/20/50 的依据，D1790）；priority 只收 P0–P3，否则 422。
import { get, post } from "./client";
import type { CaseRow, Page } from "./api";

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

// ── D671 写侧：单条复制 ───────────────────────────────────────────────────────
// 后端 app/modules/api_test/case_services.py::api_case_copy（POST /api-cases/{case_id}/copy，
// perm api:case:create，201 回 CaseOut）。
//
// 刻意**没有** module_id / module_set（不是漏了第三态，别照着 D670 的接口复制补回来）：
// `api_case` 表根本没有 module_id 列，用例的模块归属是它所属**定义**的属性，列表页的模块
// 筛选也是 join 定义算的。这里摆一个模块选择器就是给用户一个发不出去、也无意义的控件。
// 副本能换的落点只有 definition_id（同一条用例搬到形状相同的另一个接口下），不给就留在源定义下。
export interface CaseCopyBody {
  project_id: string;
  case_id: string;
  /** 留空 = 后端定「源名 - 副本」。调用方**不许**拼后缀，也不许发空串：`name` 是
   *  min_length=1，空串是 422；裁量权在后端一处，前端拼一份就是两个名字。 */
  name?: string;
  /** 目标定义（省略 = 留在源定义下）。跨协议目标 409。 */
  definition_id?: string;
}

export const apiCaseApi = {
  /** 复制单条接口用例。名字留空由调用方**删键**而不是传空——见 CaseCopyBody.name 的注释。
   *  失败形状（都是 4xx 信封，client 统一弹红字）：默认名在同接口下撞车 409、
   *  目标协议不符 409、归档项目 403、源用例已回收 404。 */
  copy: (caseId: string, body: CaseCopyBody) =>
    post<CaseRow>("/api-cases/" + encodeURIComponent(caseId) + "/copy", body),
};
