// 后端出参的前端镜像（api_test / env / execution 三模块的读模型）。
import type { Extractor, RequestObject } from "./req";

export interface ApiDef {
  id: string;
  project_id: string;
  module_id: string | null;
  name: string;
  /** D399：协议行级真相（http/tcp/sql/…；未上线协议不会出现在写入口）。 */
  protocol?: string;
  method: string;
  path: string;
  request: RequestObject | null;
  status: string;           // draft | complete | recycled
  version: number;
  owner_id: string | null;
  /** 蓝图 :1376 列表列「负责人」：后端 join app_user 回填的人名（前端拉成员表换名字
   *  在权限上就是错的——GET /members 要 ensure_member）。owner_id 有人但这里为 null
   *  = 账号已删/查不到，前端照实说，不许画空名字。 */
  owner_name?: string | null;
  project_public: boolean;
  /** D282：接口说明（自由文本，空 = 没写）。 */
  description?: string | null;
  /** D282：标签列表（后端把逗号串 split 成数组；空数组 = 无标签）。 */
  tags?: string[];
  /** D295：所属项目版本（空 = 未绑版本；version_name 由后端一页一次解析）。 */
  version_id?: string | null;
  version_name?: string | null;
  /** 蓝图 :1376 列表列「更新时间」：后端 ApiDefOut.updated_at（带 +00:00 偏移的 ISO）。 */
  updated_at?: string | null;
  /** D276 列表列「创建时间」：后端 ApiDefOut.created_at（同上 ISO 口径）。 */
  created_at?: string | null;
  /** D333：列表行/详情「我关注了没」。后端只在读路径填（创建/更新回执没有这一键），
   *  所以是可选——写回执画不出关注态，硬给个 false 是在谎报「没人在看」。 */
  followed?: boolean;
  /** D333：详情现查的关注人数（列表没有这列，一页一次 COUNT 是纯浪费）。 */
  follower_count?: number;
}

/** D333：关注/取关回执。follower_count 是操作后现查的行数，不是「本次影响了几条」。 */
export interface FollowOut {
  following: boolean;
  follower_count: number;
}

/**
 * 接口定义的变更记录（`GET /api-definitions/{id}/changes`，对齐 MS 的「变更记录」页签）。
 * 与功能用例的 CaseChangeRow 同表同源（`object_change`，append-only，seq 最新在前）。
 *
 * `changes` 里的 from/to 是**任意标量或 JSON**（request 记整个请求对象），所以是 unknown
 * 而不是 string。负责人/模块/版本三项后端已把 id 换成人读名（查不到的名字回落成
 * 「已删除 xxxxxxxx」），前端不再二次解析——这里画空就是把「名字查不到」演成「没设过」。
 */
export interface ApiDefChangeRow {
  id: string;
  seq: number;
  action: string;
  entry: string;
  actor_id: string | null;
  actor_name: string | null;
  ts: string | null;
  changes: { field: string; from: unknown; to: unknown }[] | null;
}

/** D276：接口列表的用例规模批量投影（后端 ApiDefCaseSummaryOut 手写镜像）。
 *  result 是聚合态：none/running/failed/partial/passed/fake_error（D325）/
 *  cancelled（D370：活动全是取消、无任何终态结论；与「从没跑过」none 可分），判据见后端服务注释。
 *  误报条数后端不另立字段 = executed - passed - failed，这里也不补第二个算式。
 *  cancelled 不进 _TERMINAL ⇒ 不计入 executed，是单独一格（与 fake_error 并列不复用）。 */
export interface ApiDefCaseSummary {
  definition_id: string;
  case_count: number;
  executed: number;
  passed: number;
  failed: number;
  running: number;
  cancelled: number;
  case_pass_rate: number;
  result: string;
}

export interface CaseRow {
  id: string;
  project_id: string;
  definition_id: string;
  name: string;
  priority: string;
  request: Record<string, unknown> | null;   // 覆盖层
  assertions: Record<string, unknown>[];
  /**
   * D356：用例自己声明的提取器。标可选是因为**写回执**以外的构造点（各处测试夹具、
   * 场景侧的用例反查行）本来就没有这一键；后端 CaseOut 恒有（缺省 []），所以读路径
   * 拿到的不是 undefined。编辑器取值一律 `?? []`，不许在这里补一个 `[]` 假装后端给了。
   */
  extractors?: Extractor[];
  dataset_id: string | null;
  sort: number;
  status: string;
  effective_request: RequestObject | null;
  /** D333：同 ApiDef.followed —— 只在读路径出现，写回执没有这一键。 */
  followed?: boolean;
  follower_count?: number;
  /** D504：MS 用例列表三列。owner_name 由后端 join app_user 回填（账号已删 = null）。 */
  owner_id?: string | null;
  owner_name?: string | null;
  created_at?: string | null;
  updated_at?: string | null;
  /**
   * D507：用例列表「版本」列。后端 D295 起就在 CaseOut 里一页一次解析 version_name，
   * 此前只是前端没接（同 D504 的「库里有 ≠ 接口给了 ≠ 界面画得出」，断在最后一环）。
   * 空 = 未绑版本；有 id 但 name 为 null = 版本已删，两种都画「—」，不拿 UUID 冒充。
   */
  version_id?: string | null;
  version_name?: string | null;
  /**
   * D509：用例列表「执行结果 / 通过率」两列（对齐 MS execResult / passRate）。
   * 口径两句话说清：last_run_* 是**最近一次**，pass_rate 是**历史全量**。
   * 没跑过 = last_run_status/last_run_at 为 null 且 pass_total 为 0 ⇒ 画「—」；
   * 跑过但一次没过 = pass_rate 0 而非 null，这是两句不同的话，不许合并成「0%」。
   * last_run_id 是结果徽标的落点（点开最近一份报告 #/reports/{id}，MS 同行为）；
   * 后端与 last_run_status 同写同缺，缺了就不画链接——指向空报告的链接是假门。
   */
  last_run_status?: string | null;
  last_run_id?: string | null;
  last_run_at?: string | null;
  pass_total?: number;
  /** 分子（历史 passed 次数）：后端 SQL 数出来的，前端不许用 rate×total 反推。 */
  pass_passed?: number;
  pass_rate?: number | null;
  /** 0127 P0-2：MS 用例状态 Prepare/Underway/Completed、逗号标签、用例级默认环境。 */
  case_status?: string;
  tags?: string | null;
  env_id?: string | null;
}

export interface DatasetRow {
  id: string;
  project_id: string;
  name: string;
  columns: string[];
  rows: string[][];
  row_count: number;
  used_by?: number;      // 被几条未回收用例引用（删除前就得看见）
  // 绑定它的用例（含回收站里的）是否还被未回收场景扣着 → 删除必 409。
  // 不能并进 used_by：徽标说 0 而删除 409，是 1B 删除保护加到回收站用例之后
  // 必然出现的缺口，后端与这里共用同一判据（RF9）。
  scenario_held?: boolean;
}


export interface EnvRow {
  id: string;
  project_id: string;
  name: string;
  position: number;
  config: Record<string, unknown> | null;
}

export interface RunRow {
  id: string;
  subject_type: string;
  subject_id: string;
  // D141：后端 RunOut.subject_name 收紧成 str（列 NOT NULL 快照，execution/models.py:22），
  // 旧声明 string | null 逼出的两句「…已删除」假兜底不可达且语义为假，已删（D141）。
  subject_name: string;
  env_name: string | null;
  trigger: string;
  status: string;
  status_code: number | null;
  elapsed_ms: number | null;
  error: string | null;
  created_at: string | null;
  created_by_name: string | null;
  /** D422 失败归因列：后端 `RunOut.failure_kind`，词表真源在 `app/shared/failure_kind.py`。
   *  标可选是因为写回执与其它构造点（测试夹具）本来就没这一键，读路径恒有。
   *  **NULL ≠ 无失败**——NULL 是「未判定」（词表落地前的存量，或定论句信号不足）；
   *  渲染一律走 shared/failureVocab.failureKindLabel，画空/画「—」等于把「判不出来」
   *  演成「没失败」。 */
  failure_kind?: string | null;
}

/** D47-b：页码分页端点（入参带 current）的响应多一个 total；游标端点的响应里**压根没有这个键**
 *  （不是显式 null）。消费方一律判 `== null`：null / undefined / 缺键都是「这接口不报总数」。 */
export interface Page<T> { items: T[]; next_cursor: string | null; total?: number | null }

// —— iam / audit 读模型（设置页）——
export interface MemberRow {
  id: string;
  project_id: string;
  user_id: string;
  role_code: string;
  account: string | null;
  name: string | null;
}

export interface RoleRow { code: string; name: string; perms?: string[] }

export interface CandidateRow { id: string; account: string; name: string; is_member: boolean }

export interface UserRow {
  id: string;
  account: string;
  name: string;
  email: string | null;
  is_system_admin: boolean;
  status: string;
  // D691（缺口 S5）：用户来源，词表见 shared/userSourceVocab.ts（local/ldap/cas/oidc/oauth2）。
  source?: string;
}

export interface AuditRow {
  id: string;
  ts: string | null;
  user_id: string | null;
  user_name: string | null;
  entry: string;
  action: string;
  target: string;
  ok: boolean;
  diff: Record<string, unknown> | null;
}

