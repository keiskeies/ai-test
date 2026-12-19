// 性能模块前端镜像（D293；后端 app/modules/performance/ 为准）。
// gen:api 禁跑（会自起后端抢业主 :8321），且这些端点返回标注多为具体 Pydantic 模型，
// 这里手写与后端 schemas.py 逐字段一致的交集；后端字段一改，页面消费点先编译报错。
import { get, patch, post } from "./client";
import type { Page } from "./api";

/** 取样器错误后的动作（JMeter 的 ThreadGroup.on_sample_error）——后端
 *  jmx_schemas.OnSampleError 的 Literal 镜像。词表唯一真值在后端
 *  `jmx_schemas.ON_SAMPLE_ERRORS`，由 pages/performance/onSampleError.contract.test.ts
 *  当场对源文本；中文标签与一句话说明在 pages/performance/onSampleError.ts。 */
export type OnSampleError = "continue" | "startnextloop" | "stopthread" | "stoptest" | "stoptestnow";

export type PerfAssertion = {
  type: string;
  path?: string | null;
  expected?: unknown;
  enabled?: boolean;
};

// headers 的键值对宽度只有 2 元（与后端同窄）：口径与宽度声明的唯一权威是
// backend/app/shared/pairs.py 的 pair_problems(allow_meta=False)；这里写第三/四位会被 422。
export type PerfCase = {
  id: string;
  project_id: string;
  name: string;
  method: string;
  url: string;
  headers: string[][];
  body: { type: string; content: string | null };
  assertions: PerfAssertion[];
  concurrency: number;
  duration_seconds: number;
  ramp_up_seconds: number;
  think_time_seconds: number;
  timeout_ms: number;
  /** G08 失败样本策略（后端列，schemas.py:162）。**只有 source === "request" 读它执行**
   *  （services.py:316-323 的读点纪律）：jmx/scenario 的组级策略在 thread_groups 快照里。
   *  所以这条不是"每条用例都生效的一个设置"，编辑弹窗按 source 决定它可不可见。 */
  on_sample_error: OnSampleError;
  /** 负载形状由谁定义（request | jmx | scenario，schemas.py:176-178）。
   *  != request 时上面的 method/url/headers/body 是**占位快照**，不许当"请求内容"展示。 */
  source: string;
  /** 0129：source=scenario 时的来源场景 id（同步场景用）。 */
  source_scenario_id?: string | null;
  /** source != request 时的负载真相（组级 threads/loops/on_sample_error 都在这里面）。 */
  thread_groups: Record<string, unknown>[];
  env_id: string | null;
  /** 绑定环境名（后端列表 IN 回填，查不到/未绑定为 null）。列表用它显示"这条会跑在哪个环境"。 */
  env_name?: string | null;
  tags: string[];
  description: string | null;
  status: string;                    // normal | recycled
  project_public: boolean;
  created_by?: string | null;
  created_by_name?: string | null;
  updated_at?: string | null;
  last_run_id?: string | null;
  last_run_status?: string | null;   // passed | failed | error
  last_run_at?: string | null;
  /** F-16 列表「报告数」（后端 `PerfCaseOut.run_count`，schemas.py 同名字段的镜像）。
   *  **三态，不是 number**：
   *  · `> 0` 有报告，数字是 perf_run 真行数；
   *  · `0`   查过，确实一份都没有（合法的零，画 `0`）；
   *  · `null`/`undefined` 这一份读面没算它 —— ①缺 `performance:report:read`（列表门是
   *    `performance:case:read`，两枚位可以一个有一个无）；②不是列表端点（详情/新建/编辑/
   *    复制/转换都复用同一个出参模型，它们不填这一项）。
   *  画 `NO_DATA` 的只有第三种；把 0 也画成 `NO_DATA` 就是「把确实没有说成没查」，
   *  把 null 画成 `0` 是「把看不见说成没有」——两个方向都撒谎，共用 numfmt 的 NO_DATA 口径。 */
  run_count?: number | null;
  version_id?: string | null;
  version_name?: string | null;
  /** D601：关注态。**现查** perf_case_follower 的结果，不存前端第二份真相。
   *  列表行只带 followed（不带总数：列表不做每页 GROUP BY，总数只在详情回答）；
   *  详情两问都有（follower_count 不存冗余列）。 */
  followed?: boolean;
  follower_count?: number | null;
  /** 0129：负载配置 / 高级配置原样 JSON（null = 存量没配过，编辑弹窗按旧字段推导回填）。 */
  load_config?: LoadConfig | null;
  advanced_config?: AdvancedConfig | null;
  /** 0129：列表拖拽排序位（0 = 未排过）。 */
  sort?: number;
};

// ── D601：压测用例关注 + 变更历史 ─────────────────────────────────────────
// gen:api 禁跑，生成物里还没有这三个模型；手写交集与后端 schemas.PerfCaseFollowOut /
// PerfCaseChangeOut / PerfCaseChangeListOut 逐字段一致（同 plan.ts D231 的做法）。

/** 关注/取关的回执（幂等：重复关注 following 仍 true；未关注也回 false 不报错）。 */
export type PerfCaseFollowOut = { following: boolean; follower_count: number };

/** 一行变更流水（object_change 表 append-only 的镜像；D344 时间线同款字段级前后值）。 */
export type PerfCaseChange = {
  id: string;
  seq: number;
  action: string;
  entry: string;
  actor_id?: string | null;
  /** 现查（流水表只存 actor_id，名字不是不可变事实）。 */
  actor_name?: string | null;
  ts?: string | null;
  changes?: { field: string; from?: unknown; to?: unknown }[] | null;
};

export type PerfCaseChangeListOut = { items: PerfCaseChange[]; total: number };

export type PerfSample = {
  id: string;
  run_id: string;
  second: number;
  requests: number;
  success: number;
  failed: number;
  error: number;
  rps: number;
  avg_ms: number;
  /** 0129：逐桶新增列（NULL = 存量 run 当时没采该维度，不画 0 冒充测量值）。 */
  p90_ms?: number | null;
  response_bytes?: number | null;
  active_threads?: number | null;
};

/** 执行记录 = 报告（后端 PerfRunOut 同一形状；列表不带 samples，详情带）。 */
export type PerfRun = {
  id: string;
  project_id: string;
  case_id: string;
  case_name: string;
  /** D593 报告自有名称。null = 没改过名（显示 case_name）。 */
  name?: string | null;
  status: string;                    // passed | failed | error
  total_requests: number;
  success: number;
  failed: number;
  error: number;
  passed: number;                    // == success
  avg_ms: number;
  min_ms: number;
  max_ms: number;
  p50_ms: number;
  p90_ms: number;
  p95_ms: number;
  p99_ms: number;
  rps: number;
  error_rate: number;                // 0..1，展示时乘 100
  duration_seconds: number;
  actual_seconds: number;
  concurrency: number;
  env_id?: string | null;
  error_message?: string | null;
  created_by?: string | null;
  created_at?: string | null;
  // D604：起止时刻（后端 0121 迁移）。null = 加列前跑的，推不出来 —— 画哨兵，
  // 不拿 created_at 兜底（那是排队时刻）。queued 的行两格都是 null（还没开跑）。
  started_at?: string | null;
  ended_at?: string | null;
  // D593 前置：触发方式（后端 0122 迁移）。'manual'=界面上点的，'schedule'=定时任务
  // 到点投的，null = 未知（加列前跑的存量行没记过）。三档里 null 是「没记」不是
  // 「第三种触发方式」，所以它既不进筛选下拉，也不在渲染时折进前两档任何一档。
  trigger_source?: "manual" | "schedule" | null;
  /** 0134：执行时的用例版本快照；NULL = 存量 run 当时没记过（不冒充某个版本）。 */
  version_id?: string | null;
  version_name?: string | null;
  samples: PerfSample[];
};

/** D604：报告列表排序参数。order 只用 antd sorter 的 ascend/descend 两值 —— 后端白名单
 *  校验（services.PERF_RUN_SORTS / _sort_axes），第三值一律 422，不静默回落到默认序。 */
export type PerfRunSort = { field: string; order: "ascend" | "descend" };

/** D591：单份性能报告导出的 JSON 载体（content 是自包含 HTML 文本，前端 downloadBlob 落地为 .html）。 */
export type PerfReportExport = { filename: string; media_type: string; content: string; sample_count: number };

// ── 0129：负载配置 / 高级配置（后端 schemas.py LoadConfigIn / AdvancedConfigIn 镜像）──
export type LoadMode = "DURATION" | "ITERATION";
export type ResourceStrategy = "auto" | "specify" | "custom";
export type CsvShareMode = "all" | "group" | "thread";

export type LoadGroup = {
  name: string;
  threads: number;
  mode: LoadMode;
  duration_seconds: number;
  ramp_seconds: number;
  step_seconds: number;
  iterations?: number | null;
  iterate_ramp_up_seconds: number;
  rps_limit_enable: boolean;
  rps_limit?: number | null;
  on_sample_error: OnSampleError;
};

export type LoadNode = { ip: string; max_concurrency?: number | null; ratio?: number | null };

export type LoadConfig = {
  serialize_threadgroups: boolean;
  autostop_threadgroups: boolean;
  reaches_duration: number;
  resource_pool_id?: string | null;
  resource_strategy: ResourceStrategy;
  nodes: LoadNode[];
  groups: LoadGroup[];
};

export type DomainBind = { domain: string; ip: string; enable: boolean };
export type CsvConfig = {
  csv_split: boolean; csv_has_header: boolean; recycle: boolean;
  stop_thread: boolean; share_mode: CsvShareMode;
};
export type KeyValue = { name: string; value: string; enable: boolean };
export type MonitorMetric = { label: string; promql: string };
export type Monitor = {
  name: string; ip: string; port: number; description: string; metrics: MonitorMetric[];
};
export type AdvancedConfig = {
  connect_timeout_ms?: number | null;
  response_timeout_ms?: number | null;
  granularity?: number | null;
  custom_http_codes: number[];
  cache_script: boolean;
  domain_bind: DomainBind[];
  csv_configs: Record<string, CsvConfig>;
  params: KeyValue[];
  properties: KeyValue[];
  system_properties: KeyValue[];
  monitors: Monitor[];
};

/** 统计粒度 9 档（后端 schemas.GRANULARITIES 镜像；唯一权威在后端，前端只做下拉候选）。 */
export const PERF_GRANULARITIES = [1, 5, 10, 30, 60, 300, 600, 1800, 3600] as const;

/** 0129 前端输入夹取（逐项注明后端出处，不编数）。 */
export const PERF_CONFIG_LIMITS = {
  iterationsMax: 9_999_999,   // schemas.ITERATIONS_MAX
  rpsLimitMax: 99_999,        // schemas.RPS_LIMIT_MAX
  autostopDelayMax: 9_999,    // schemas.AUTOSTOP_DELAY_MAX
  groupsMax: 50,              // schemas.LOAD_GROUPS_MAX
  timeoutMsMax: 120_000,      // AdvancedConfigIn.connect/response_timeout_ms le=120000
  codeMin: 100, codeMax: 599, // AdvancedConfigIn._codes
  monitorPortMax: 65535,
} as const;

/** 用例版本快照（后端 PerfCaseVersionOut 镜像）。 */
export type PerfCaseVersion = {
  id: string;
  case_id: string;
  version_no: number;
  created_at?: string | null;
  created_by?: string | null;
  created_by_name?: string | null;
  snapshot: Record<string, unknown>;
};
export type PerfCaseVersionListOut = { items: PerfCaseVersion[]; total: number };

/** 文本/二进制文件导出载体（后端 PerfFileOut 镜像；zip 走 content_b64）。 */
export type PerfFileOut = {
  filename: string;
  media_type: string;
  content: string;
  content_b64?: string | null;
};

export type PerfReportBatchDeleteOut = { deleted: number; missing: string[] };

export type PerfCaseCreateBody = {
  project_id: string;
  name: string;
  method: string;
  url: string;
  // 同上：只认 2 元键值对，见 PerfCase 上方注释（D379）。
  headers?: string[][];
  body?: { type: string; content: string | null };
  assertions?: PerfAssertion[];
  concurrency?: number;
  duration_seconds?: number;
  ramp_up_seconds?: number;
  think_time_seconds?: number;
  timeout_ms?: number;
  /** 缺省 = 后端默认 continue。只有建出来的 source=request 会读它执行（见 PerfCase 同名字段）。 */
  on_sample_error?: OnSampleError;
  env_id?: string | null;
  tags?: string[];
  description?: string | null;
  project_public?: boolean;
  version_id?: string | null;
  /** 0129：负载/高级配置（缺省不传 = 按旧单线程组默认执行）。 */
  load_config?: LoadConfig | null;
  advanced_config?: AdvancedConfig | null;
};

export type PerfCaseUpdateBody = Omit<Partial<PerfCaseCreateBody>, "project_id"> & {
  project_id: string;
  case_id: string;
  env_id_set?: boolean;
  description_set?: boolean;
  version_id?: string | null;
  version_set?: boolean;
  /** 0129：三态整键替换（与 env_id_set 同法；只传 *_set=true 不传值 = 清空）。 */
  load_config?: LoadConfig | null;
  load_config_set?: boolean;
  advanced_config?: AdvancedConfig | null;
  advanced_config_set?: boolean;
  // on_sample_error 故意**没有** *_set 声明位：词表里没有 null 这个值，"改回默认"就显式
  // 传 "continue"，与"不改"（不传）天然可分——schemas.py:121-125 同口径。
};

/** POST /performance-cases/{id}/run 的**受理回执**（镜像后端 PerfCaseRunOut）。
 *  异步化后这只表示「已入队」，status 是受理态（queued=已入队 / inline=就地跑完），
 *  **不是**最终结论；最终指标走轮询 GET /performance-reports/{run_id}（见 pollPerfRun）。 */
export type PerfCaseRunReceipt = {
  run_id: string;
  status: string;                  // queued | inline（受理态，非终态）
};

export type PerfRunOut = {
  run_id: string;
  status: string;
  passed: boolean;
  total_requests: number;
  success: number;
  failed: number;
  error: number;
  rps: number;
  error_rate: number;
};

/** D590 运行中停止的模式。语义与 jmx_schemas.OnSampleError 的两个全局停词同源但**不同用途**：
 *  那组词描述"采样器出错后怎么办"，这组词描述"用户点停止时怎么收场"。
 *  - stoptest（优雅，缺省）：不再发新请求，已在途的请求跑完并计入报表；
 *  - stoptestnow（立即）：不再发新请求，已在途的请求跑完但**不进报表**。
 *  后端镜像：schemas.PerfRunStopIn.mode（Literal["stoptest","stoptestnow"]，缺省 stoptest）。 */
export type PerfStopMode = "stoptest" | "stoptestnow";

/** POST /performance-runs/{run_id}/stop 的出参（schemas.PerfRunStopOut 镜像）。
 *  ok 恒 true（能走到这步就是受理了）；run_id/mode 原样回显便于调用方对账。 */
export type PerfRunStopOut = {
  ok: boolean;
  run_id: string;
  mode: PerfStopMode;
};

const enc = encodeURIComponent;

function qs(o: Record<string, unknown>): string {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(o)) {
    if (v !== undefined && v !== null && v !== "") q.set(k, String(v));
  }
  return q.toString();
}

export type ConvertDiscard = {
  field: string;
  reason: string;
};

export type PerfCaseConvertOut = {
  perf_case: PerfCase;
  source: { kind: string; id: string; name: string };
  discarded: ConvertDiscard[];
};

// ── G07 JMX 导入（后端 app/modules/performance/jmx_schemas.py 为准，手写逐字段镜像）──
// 口径：预览与落库同一份解析结果——importPreview 返回 JmxPreview，importCommit 把它
// **原样回传**，唯一合法变形是 load_overrides（按线程组名匹配，未覆盖字段保持 JMX 原值）。
// 数字全部来自后端源码，注释标出处；后端改了这里会编译报错而不是静默漂移。

/** 节点三判定（jmx_schemas.Verdict）：supported 映射进内部模型 / ignored 显式忽略并说明
 *  为何无害 / rejected 映射不了且影响流量结论——预览仍完整列出，但 commit 被阻断。 */
export type JmxNodeVerdict = "supported" | "ignored" | "rejected";

export type JmxNode = {
  tag: string;            // XML 标签（JMeter 元素类名）
  testclass?: string | null;
  name: string;           // testname 属性
  verdict: JmxNodeVerdict;
  reason: string;         // 后端逐条给用户的中文说明
  maps_to?: string | null; // supported 时的映射去向
};

/** 映射后的断言，形状与 performance/schemas.Assertion 对齐（执行器直接消费）。 */
export type JmxAssertion = {
  type: string;
  path?: string | null;
  expected?: unknown;
};

export type JmxSampler = {
  name: string;
  method: string;                 // 默认 "GET"
  url: string;
  headers: string[][];            // 2 元键值对，口径同 PerfCase.headers（shared/pairs.py）
  body: { type: string; content?: string | null };
  think_ms: number;               // ConstantTimer 映射的固定思考时间
  assertions: JmxAssertion[];
  variables: string[];            // ${col} 引用的数据集列名
};

/** 线程组。注意：预览**不设**上限夹取——JMX 里 threads=500 原样显示，
 *  commit 在合并 load_overrides 后按 threadsMax/durationMaxSeconds 校验并给可操作报错。 */
export type JmxThreadGroup = {
  name: string;
  threads: number;                // ge=1
  ramp_seconds: number;           // ge=0
  loops: number;                  // -1 = 无限循环（JMeter continue_forever）
  duration_seconds: number;       // ge=1
  /** 组级失败样本策略（jmx_schemas.JmxThreadGroup:104）。jmx/scenario 形态执行读快照里
   *  的这一项、**不读** perf_case.on_sample_error 列（services.py:316-318）——两个线程组
   *  一个 stopthread 一个 continue 在 JMX 里是合法的，压成用例级一列会丢信息。 */
  on_sample_error: OnSampleError;
  samplers: JmxSampler[];
};

export type JmxCsvDataset = {
  name: string;
  filename: string;               // JMX 里的原始路径（可能带目录）
  basename: string;               // 与上传件按 basename 匹配
  has_header: boolean;            // ignoreFirstLine
  recycle: boolean;
  columns: string[];              // 预览时按 basename 匹配上传 CSV 读首行回填
};

export type JmxPreview = {
  source_file: string;
  thread_groups: JmxThreadGroup[];
  csv_datasets: JmxCsvDataset[];
  nodes: JmxNode[];
  counts: Record<string, number>; // supported/ignored/rejected 三计数
  has_rejects: boolean;           // true = 前端必须阻断提交（后端 commit 也会 409）
};

export type JmxCsvFileIn = {
  name: string;                   // 1..255，同名（不分大小写）会被后端 422
  file_id: string;                // 1..36，filelib 文件 id
};

export type JmxImportPreviewIn = {
  project_id: string;
  file_id: string;                // JMX 本体的 filelib id（fileApi.upload 拿到）
  csv_files?: JmxCsvFileIn[];
};

/** 压力覆盖（LoadOverrideIn）：按线程组名匹配；未知组名后端 422 并回报可选组列表。 */
export type JmxLoadOverride = {
  name: string;                   // 1..255
  threads?: number;               // 1..threadsMax
  ramp_seconds?: number;          // ge=0
  duration_seconds?: number;      // 1..durationMaxSeconds
  /** 缺省 = 不覆盖，保持 JMX 原值（不是"改回 continue"——词表里没有 null 这个值）。 */
  on_sample_error?: OnSampleError;
  /** 0129：模式 / 迭代 / 步进爬坡 / RPS 限额覆盖（缺省不覆盖）。 */
  mode?: LoadMode;
  iterations?: number | null;
  step_seconds?: number;
  iterate_ramp_up_seconds?: number;
  rps_limit_enable?: boolean;
  rps_limit?: number | null;
};

export type JmxImportCommitIn = {
  project_id: string;
  name: string;                   // 1..200（ImportCommitIn.name max_length=200）
  jmx_file_id: string;
  preview: JmxPreview;            // 预览响应整体回传
  csv_files?: JmxCsvFileIn[];
  load_overrides?: JmxLoadOverride[];
  timeout_ms?: number;            // 默认 10000，1..timeoutMsMax
  env_id?: string | null;
  tags?: string[];
  description?: string | null;
  project_public?: boolean;
  version_id?: string | null;
};

/** 引用接口场景建压测用例（FromScenarioIn）；返回与 convert 同一 PerfCaseConvertOut，
 *  discarded 恒含 steps/提取器两条如实回显（后端 from_scenario 固定追加）。 */
export type PerfFromScenarioIn = {
  project_id: string;
  scenario_id: string;
  name?: string | null;           // 1..200，缺省用场景名
  threads?: number;               // 默认 10，1..threadsMax
  duration_seconds?: number;      // 默认 5，1..durationMaxSeconds
  ramp_seconds?: number;          // 默认 0，ge=0 且 ≤ duration_seconds（后端 model_validator）
  think_time_seconds?: number;    // 默认 0，0..60
  timeout_ms?: number;            // 默认 10000，1..timeoutMsMax
  /** 默认 continue；落进那一个合成线程组的快照（不是用例列——source=scenario 不读列）。 */
  on_sample_error?: OnSampleError;
  env_id?: string | null;
  tags?: string[];
  description?: string | null;
  project_public?: boolean;
  version_id?: string | null;
};

/** 前端输入框的夹取值——每个数字都注后端出处（业主纪律：不许编数）。 */
export const JMX_LIMITS = {
  jmxMaxBytes: 2 * 1024 * 1024,   // jmx_schemas.JMX_MAX_BYTES（外部导入内容 2MB，同 import_services._FETCH_MAX_BYTES 口径）
  csvMaxBytes: 1024 * 1024,       // jmx_schemas.CSV_MAX_BYTES（执行期整集驻内存，推导口径）
  threadsMax: 200,                // jmx_schemas.THREADS_MAX（沿用 performance/schemas.py concurrency 1..200）
  durationMaxSeconds: 60,         // jmx_schemas.DURATION_MAX_SECONDS（同上 duration 1..60）
  csvFilesMax: 50,                // jmx_schemas.CSV_FILES_MAX（查证自 MS v2.10 PerformanceBasicConfig.vue:169 fileNumLimit:50）
  timeoutMsMax: 120000,           // ImportCommitIn/FromScenarioIn.timeout_ms le=120000
  nameMaxLen: 200,                // ImportCommitIn.name / FromScenarioIn.name max_length=200
  samplersMaxPerGroup: 200,       // JmxThreadGroup.samplers max_length=200
  groupsMax: 50,                  // JmxPreview.thread_groups max_length=50
  thinkTimeMaxSeconds: 60,        // FromScenarioIn.think_time_seconds le=60
} as const;

export const perfApi = {
  // P0-3：`current` 是页码分页入口（后端 PerfCaseListIn.current，`performance/schemas.py:188-198`）。
  // **cursor 与 current 互斥**：两者同时到场后端 400（`performance/services.py:543-547`，
  // 「我在哪」的两套真相一起到场是调用方的 bug），所以本层的调用方只许带其中一个。
  // 不带 current 时后端走游标老路径、`next_cursor` 有意义；带 current 时读 `total`（页脚「共 N 条」）。
  list: (projectId: string,
         opts: { recycled?: boolean; cursor?: string; current?: number; size?: number;
                 version_id?: string; keyword?: string;
                 // D600：创建人 / 更新时间区间 / 环境三个新筛选轴（后端 PerfCaseListIn 同名字段）。
                 // qs 会跳过 undefined/null/""，所以不传的轴不会变成空串查询条件
                 // （created_by="" 会被后端当成「筛 created_by 为空串」而不是「不筛」——
                 //  空串归一成 undefined 由调用方负责，与报告页 hasFilter 的口径一致）。
                 created_by?: string; since?: string; until?: string; env_id?: string } = {}) =>
    get<Page<PerfCase>>("/performance-cases?" + qs({ project_id: projectId, ...opts }), { silent: true }),

  get: (caseId: string, projectId: string) =>
    get<PerfCase>("/performance-cases/" + enc(caseId) + "?project_id=" + enc(projectId)),

  create: (body: PerfCaseCreateBody) =>
    post<PerfCase>("/performance-cases", body),

  update: (caseId: string, body: PerfCaseUpdateBody) =>
    patch<PerfCase>("/performance-cases/" + enc(caseId), body),

  remove: (caseId: string, body: { project_id: string; case_id: string }) =>
    post<{ ok: boolean }>("/performance-cases/" + enc(caseId) + "/delete", body),

  restore: (caseId: string, body: { project_id: string; case_id: string }) =>
    post<PerfCase>("/performance-cases/" + enc(caseId) + "/restore", body),

  copy: (caseId: string, body: { project_id: string; case_id: string; name?: string }) =>
    post<PerfCase>("/performance-cases/" + enc(caseId) + "/copy", body),

  deleteReport: (runId: string, body: { project_id: string; run_id: string }) =>
    post<{ ok: boolean }>("/performance-reports/" + enc(runId) + "/delete", body),

  // D593 报告改名：空串 = 清除自有名（回落 case_name）。出参是改名后的完整报告。
  renameReport: (runId: string, body: { project_id: string; run_id: string; name: string }) =>
    post<PerfRun>("/performance-reports/" + enc(runId) + "/rename", body),

  // 异步化（W1）：点「运行」只受理（建 queued 行 + 投递），立即回 {run_id, status:"queued"}；
  // 真压测在 worker/inline 兜底里跑，指标由前端轮询报告读取（perfApi.report / pollPerfRun）。
  run: (caseId: string, body: { project_id: string; case_id: string }) =>
    post<PerfCaseRunReceipt>("/performance-cases/" + enc(caseId) + "/run", body),

  // D590 运行中停止：写取消旗标，执行侧下一个轮询点（≤0.5s）优雅收口。
  // 权限位与 run 相同（performance:case:run）——能发起就能停。run 行不存在也照写旗标
  // （同步路径的 run 行在请求返回前不存在；异步阶段会预建）。已完成/不存在的 run
  // 后端 409 already_finished，不假装受理。
  stop: (runId: string, body: { project_id: string; run_id: string; mode?: PerfStopMode }) =>
    post<PerfRunStopOut>("/performance-runs/" + enc(runId) + "/stop", body),

  // D604：排序下推。sort 缺省 = 后端默认序（id 升序），不传就逐字是既有行为。
  // 换轴时调用方必须**丢掉旧游标**重查：游标是按上一轴的键集编码的，拿旧游标翻新轴
  // 会被后端挡成 400 bad_cursor（见 services._decode_run_cursor），不在这里兜。
  //
  // D602b：筛选与 total 也下推。opts 缺省时逐字是既有行为（不发多余的键）。
  // **with_total 只在第一页要**：游标翻页时后端每次都数一遍全量，而 total 在
  // 「当前筛选条件下」是不变量——每页都数就是每页多一条 COUNT(*) 换同一个数字。
  runs: (projectId: string, caseId?: string, cursor?: string, sort?: PerfRunSort,
         opts: { status?: string; created_by?: string; trigger_source?: string;
                 since?: string; until?: string; keyword?: string; with_total?: boolean;
                 version_id?: string } = {}) =>
    // with_total 只在要的时候才发这个键：qs 会把 false 转成字符串 "false"，而
    // Pydantic 的 bool 认 "false" 为**真**（非空字符串 → True），于是「不要 total」
    // 反而变成「要 total」，每页白多一条 COUNT(*)。发不发这个键就是唯一说得清的写法。
    get<Page<PerfRun>>("/performance-runs?" + qs({ project_id: projectId, case_id: caseId,
      cursor, size: 200, sort_field: sort?.field, sort_order: sort?.order,
      ...(opts.with_total ? { with_total: true } : {}),
      status: opts.status, created_by: opts.created_by,
      trigger_source: opts.trigger_source, since: opts.since, until: opts.until,
      keyword: opts.keyword, version_id: opts.version_id }), { silent: true }),

  report: (runId: string, projectId: string) =>
    get<PerfRun>("/performance-reports/" + enc(runId) + "?project_id=" + enc(projectId)),

  /** D591：导出单份性能报告（GET /performance-reports/{id}/export，perm performance:report:read）。
   *  载体是 JSON 文本（content = 自包含 HTML），**不是** Blob 响应：本仓端点全在 @service
   *  注册表里，raw 路由会漏权限/审计/OpenAPI 同一张网；前端 downloadBlob 把 content 落地为
   *  .html（planApi.exportReport / defect_export 的 CSV 载体同款先例）。sample_count = 实际
   *  导出的逐秒采样桶数（含空桶）。 */
  exportReport: (runId: string, projectId: string) =>
    get<PerfReportExport>("/performance-reports/" + enc(runId) + "/export?project_id=" + enc(projectId)),

  // D365：接口用例/场景一键转压测。搬请求面（method/url/headers/body/timeout），
  // 搬不走的进 discarded 如实回显（性能域无 params/auth/assertions/提取器/数据集槽位）。
  convert: (body: {
    project_id: string;
    source_type: "api_case" | "scenario";
    source_id: string;
    name?: string;
  }) => post<PerfCaseConvertOut>("/performance-cases/convert", body),

  // G07：JMX 导入三步——fileApi.upload 拿 file_id → importPreview（三判定清单）→
  // importCommit（预览响应整体回传 + load_overrides）。预览接口 effect=read，但仍要
  // performance:case:create（与 commit 同权限，services.py:857）。422 里的可操作报错
  // 走 ApiErr.details（client.ts 统一抛）。
  importPreview: (body: JmxImportPreviewIn) =>
    post<JmxPreview>("/performance-cases/import-jmx/preview", body),

  // 有拒绝节点（has_rejects / counts.rejected>0）时后端 422/409 阻断（services.py:921），
  // 前端必须先在预览界面挡下来，不把拒绝项留到提交才暴雷。
  importCommit: (body: JmxImportCommitIn) =>
    post<PerfCase>("/performance-cases/import-jmx", body),

  fromScenario: (body: PerfFromScenarioIn) =>
    post<PerfCaseConvertOut>("/performance-cases/from-scenario", body),

  // D601：关注/取关（后端 perf_case_follow / perf_case_unfollow，perm performance:case:update）。
  // 幂等：重复关注仍一行；未关注取关不报错，follower_count 是操作后现查的行数。
  follow: (caseId: string, body: { project_id: string; case_id: string }) =>
    post<PerfCaseFollowOut>("/performance-cases/" + enc(caseId) + "/follow", body),

  unfollow: (caseId: string, body: { project_id: string; case_id: string }) =>
    post<PerfCaseFollowOut>("/performance-cases/" + enc(caseId) + "/unfollow", body),

  // D601：变更历史（后端 perf_case_change_list，perm performance:case:read）。
  // seq 最新在前；total 吃同一份条件；诚实边界：流水自 record_change 接入那天起才有。
  changeList: (caseId: string, projectId: string,
               opts: { current?: number; size?: number } = {}) =>
    get<PerfCaseChangeListOut>("/performance-cases/" + enc(caseId) + "/changes?" +
      qs({ project_id: projectId, ...opts })),

  // ── 0129：拖拽排序 / 版本历史 / 同步场景 / 导出 JMX / 报告批量删除 ──
  /** 列表拖拽排序：ids 的先后即新顺序（后端 reorder_subset 重编号）。 */
  reorderCases: (body: { project_id: string; ids: string[] }) =>
    post<{ updated: number }>("/performance-cases/sort", body),

  listVersions: (caseId: string, projectId: string,
                 opts: { current?: number; size?: number } = {}) =>
    get<PerfCaseVersionListOut>("/performance-cases/" + enc(caseId) + "/versions?" +
      qs({ project_id: projectId, ...opts })),

  getVersion: (caseId: string, versionNo: number, projectId: string) =>
    get<PerfCaseVersion>("/performance-cases/" + enc(caseId) + "/versions/" + versionNo +
      "?project_id=" + enc(projectId)),

  deleteVersion: (caseId: string, versionNo: number, projectId: string) =>
    post<{ ok: boolean }>("/performance-cases/" + enc(caseId) + "/versions/" + versionNo +
      "/delete", { project_id: projectId, case_id: caseId, version_no: versionNo }),

  syncScenario: (caseId: string, body: { project_id: string; case_id: string }) =>
    post<PerfCaseConvertOut>("/performance-cases/" + enc(caseId) + "/sync-scenario", body),

  /** 导出 JMX（自包含 XML 文本；前端落地为 .jmx）。 */
  exportJmx: (caseId: string, projectId: string) =>
    get<PerfFileOut>("/performance-cases/" + enc(caseId) + "/export-jmx?project_id=" +
      enc(projectId)),

  /** 批量删除性能报告（后端一次事务删 run + samples；不存在的 id 如实回 missing）。 */
  batchDeleteReports: (body: { project_id: string; run_ids: string[] }) =>
    post<PerfReportBatchDeleteOut>("/performance-reports/batch-delete", body),
};
