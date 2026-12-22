// §7.1 请求对象的前端镜像 + 断言常量（与后端 schemas.py 逐字段对齐）。
// 历史数据/导入/环境变量是两元 ["名","值"]；接口参数可带第三、四位
// ["名","值","1|0","描述"]（D288）与第五位 ["…","1|0"] 启用开关（D491）。
// 宽度口径的权威在后端 app/shared/pairs.py，这里只是它的 TS 镜像。
export type Pair = [string, string, string?, string?, string?];

/** 键值表的编辑行：把可选的两/四/五元统一摊成五个字段。 */
export interface PairRow {
  k: string;
  v: string;
  required: boolean;
  description: string;
  enabled: boolean;
  /** 这一行**本来**有没有第三、四位（表上没画元信息列时也要原样带回去，见 `writePair`）。 */
  hadMeta: boolean;
}

/**
 * 请求体档位。与后端 schemas.RequestBody 的 Literal 逐项同值（多一个少一个都是假门）：
 * - `xml` 与 `text` 的差别只有一条 Content-Type，后端执行核分开处理；
 * - `form-data`（multipart）自 D489 收进：执行核 `_multipart_fields` 真发得出**文本字段**。
 *   文件段仍未开（要上传控件 + 存储，另一张卡），所以这一档只有字段表、没有选文件。
 */
export type BodyType = "none" | "json" | "text" | "xml" | "form" | "form-data";
export const BODY_TYPES: { value: BodyType; label: string }[] = [
  { value: "none", label: "无 body" },
  { value: "json", label: "JSON" },
  { value: "form-data", label: "表单 multipart" },
  { value: "form", label: "表单 urlencoded" },
  { value: "text", label: "纯文本" },
  { value: "xml", label: "XML" },
];

export interface ReqBody { type: BodyType; content?: string | null }

/** D400：连接/响应双超时，字段名与后端 schemas.Timeouts 逐项一致。 */
export interface ReqTimeouts { connect_ms: number; response_ms: number }

/** D503：请求级 SQL 操作，字段与后端 schemas.SqlOp 逐项一致。 */
export interface ReqSqlOp {
  data_source: string;
  sql: string;
  params?: Record<string, unknown>;
  commit?: boolean;
  max_rows?: number;
  timeout_ms?: number;
  result_variable?: string | null;
  variable_names?: string[];
}

// §7.1 auth 子集：一期只有 none/basic/bearer（apikey 执行层点名拒绝，UI 不给入口）
export type AuthType = "none" | "basic" | "bearer";
export interface ReqAuth {
  type: AuthType;
  config?: { username?: string; password?: string; token?: string };
}

export interface Assertion {
  type: string;
  path?: string | null;
  expected?: unknown;
  timeout_ms?: number | null;
  code?: string | null; // script 用：沙箱脚本正文（§8.5）
  // D539：json_path_equals 的比较符（7 档，见 ASSERT_COMPARATORS）；None/缺键 = equals。
  comparator?: string | null;
  // D78 启用开关：缺省（键不存在）= 启用，与后端 evaluate() 的 `enabled is False` 跳过对齐。
  // 关掉的断言后端**不执行、不产结果行**——编辑器里的开关是真闸，不是装饰。
  enabled?: boolean;
}

/**
 * 场景侧（步骤断言 / 场景公共断言）的行形状：草稿态，`type` 在用户填之前可以还没有。
 * 与 Assertion 同一份字段定义，不是第二份表——后端 evaluate() 吃的是同一套字典，
 * 各自抄一份就是 D77/D78 里「类型表漂了」的同一个病根。
 */
export type SceneAssertion = Partial<Assertion>;

/**
 * 接口用例的声明式提取器（D356）：`{var, expr, from}`，与场景 extract 步骤逐字同形。
 * 口径只有一份：取值在 backend/app/shared/extract.py（extract_value），字段校验在
 * backend/app/modules/api_test/schemas.py 的 Extractor（变量名与来源在存的一边就 422）。
 * `from` 是 SQL 保留字但用户看得见的键名就是它——所以这里也跟着它，不为 ORM 方便改名。
 */
export interface Extractor {
  var: string;
  /** last_response 时是 JSONPath、header 时是头名、status 时忽略 */
  expr?: unknown;
  /** 缺省 = last_response（与后端 extract_value 的 None/"" 同路口径一致） */
  from?: string | null;
  /** D540：last_response 时的表达式类型（jsonpath / regex / xpath）；缺省/不写 = jsonpath */
  expr_type?: string | null;
}

/**
 * 提取行的草稿态：`var` 在用户填之前可以还没有（与上面 SceneAssertion 同一个口径）。
 * 编辑器吃的是这份，存盘前按 `var` 非空过滤掉空行。
 */
export type ExtractorRow = Partial<Extractor>;

/**
 * D496 请求级前置/后置脚本。**只收内联正文**：后端 `schemas.RequestScriptOne` 直接
 * 422 掉 `script_id`（执行核 `run_api` 不碰 DB，引用解析不了就是「勾了却不跑」，D378 那一族），
 * 前端因此连引用位都不声明——声明了就是画一个存不进去的下拉。`language` 同理是后端缺省
 * （沙箱就是 CPython），前端不替它写键。
 *
 * 与环境级 `config.scripts`（EnvPanel 的 ScriptsTab）同词表 `{setup, teardown}`，同一沙箱、
 * 同一把护栏；差别只在作用域：这一档只对**本请求**生效，不必整环境地配、不牵连别的接口。
 */
export interface RequestScript {
  enabled: boolean;
  code: string;
}

export interface RequestScripts {
  setup?: RequestScript;
  teardown?: RequestScript;
}

/**
 * 保存口径：**有正文才留这一段**，两枝都空 ⇒ 整个 `scripts` 不落键（每版请求快照凭白多一个
 * 空对象是 diff 噪声，与 D400 的 `path_params`/`timeouts` 同一条）。
 * 只勾启用却没正文是后端写入口的 422（「启用时需正文」），前端按没填处理——把
 * `{enabled:true, code:""}` 发出去只是让用户点保存吃一句红字。勾掉开关但留着正文**照存**：
 * 用户点的是「先别跑」，不是「删掉我写的几十行」。
 */
export function cleanScripts(s?: RequestScripts | null): RequestScripts | undefined {
  if (!s) return undefined;
  const out: RequestScripts = {};
  for (const phase of ["setup", "teardown"] as const) {
    const code = s[phase]?.code ?? "";
    if (code.trim() !== "") out[phase] = { enabled: !!s[phase]?.enabled, code };
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export interface RequestObject {
  method: string;
  url: string;
  params?: Pair[];
  headers?: Pair[];
  /** D400：REST 路径参数。执行层会把 URL 里的 `{名称}` 换成这里填的值。 */
  path_params?: Pair[];
  auth?: ReqAuth | null;
  body?: ReqBody;
  timeout_ms?: number;
  timeouts?: ReqTimeouts | null;
  /** 三态：不写 = 跟随环境；true = 本请求跟随重定向。false 存了也不生效（见后端注释）。 */
  follow_redirects?: boolean | null;
  /**
   * D506：自动重定向（对齐 MS「其他设置」的第二档）。同样跟到最终页，区别是执行时
   * 每一跳留一条痕迹（后端 assertions 里 type=redirect 的行）。三态同 `follow_redirects`：
   * 只有 true 有语义，false 与不写都不落键。
   */
  auto_redirects?: boolean | null;
  /** D499：连接失败补发次数。只重试「没到对面」的失败，后端封顶 5；不填 = 一次不补。 */
  connect_retries?: number | null;
  /** D499：重定向跳数上限，超了报失败而非停在半路。不填 = 后端默认（httpx 20 跳）。 */
  max_redirects?: number | null;
  /** D502：请求级等待毫秒（对齐 MS「等待控制器」）。0 有语义（等于不等），不填 = 不等。 */
  pre_delay_ms?: number | null;
  post_delay_ms?: number | null;
  /** D503：请求级前置/后置 SQL（对齐 MS 的 JDBC 处理器）。data_source 指向环境 databases 的 id。 */
  pre_sql?: ReqSqlOp | null;
  post_sql?: ReqSqlOp | null;
  assertions?: Assertion[];
  /** D496：请求级前置/后置脚本（Python 正文，执行核在渲染前/响应后各跑一次）。 */
  scripts?: RequestScripts;
  /** D400 响应契约（文档面，执行层不读）。后端 RequestObject.response 同名字段。 */
  response?: ResponseContract | null;
}

/**
 * D400 响应契约：MS「响应内容」那一块。字段名与后端 schemas.ResponseContract /
 * ResponseExample 逐项同值——后端**必须**声明它，因为 pydantic 丢未声明键，
 * 只在前端加编辑器 = 用户填完点保存、内容静默消失。
 *
 * 与 Mock 期望（mock_expectation）不是一回事：那份是「按条件返回什么」的可执行配置，
 * 会被 mock 服务真读；这一份是契约文档，供文档视图与写断言时参考。
 */
export interface ResponseContract {
  headers?: Pair[];
  examples?: ApiResponseExample[];
}

export interface ApiResponseExample {
  status: number;
  headers?: Pair[];
  body?: string;
  description?: string;
}

export const HTTP_STATUS_PRESETS = [200, 201, 204, 400, 401, 403, 404, 422, 500];

export const METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];

// 七类 = 后端 shared/assertions.py 真求值的七种（D77 记的三类缺口是「蓝图有、两边都没」，
// 不是这里少列）。这里没有 hint/置灰机制：D75 摘掉的「脚本断言 1B 开放」就是把后端
// 已实现的能力在 UI 上锁成灰项（反向假门），机制留着，下一个人就会再往里塞一条。
// 蓝图 :887 全集里的「结构」仍**故意不收**：它要 JSON Schema（jsonschema 不在后端依赖）。
// XPath 于 D355 收进：lxml 已从传递依赖升成直接依赖（见 backend/pyproject.toml），
// 只支持 XML 正文——HTML 响应后端会明确报「请改用正则或响应包含」，不会静默判过。
// 本表与后端 schemas.py 的 ASSERTION_TYPES 由 assertionTypes.contract.test.ts 钉死同源。
export const ASSERT_TYPES: { value: string; label: string }[] = [
  { value: "status_code", label: "状态码" },
  { value: "json_path_equals", label: "JSON 路径相等" },
  { value: "body_contains", label: "响应包含" },
  { value: "regex", label: "正则" },
  { value: "xpath", label: "XPath" },
  { value: "header_exists", label: "响应头存在" },
  { value: "response_time_lt", label: "响应时间<" },
  { value: "script", label: "脚本断言" },
];

/**
 * 断言类型 → 中文的**查表视图**：由上面的 ASSERT_TYPES 派生，不是手抄的第二份中文
 * （同一张表派生第二个视图的写法照 `ui/commands.ts:121` 的 INSERTABLE_UI；下拉要数组、
 * 展示位要按 key 查，两种视图共用一份词表）。表外值原样返回原码：兜底形状与
 * `shared/runVocab.ts:166-171` 的 vocabMeta 同一条纪律「宁可生码，不可撒谎」——
 * 后端执行器（shared/assertions.py `_eval_one`）给的结果行里出现这张表没列的类型时，
 * 画一个猜出来的中文名就是主动说错。
 */
export const ASSERT_TYPE_LABELS: Record<string, string> = Object.fromEntries(
  ASSERT_TYPES.map((t) => [t.value, t.label]),
);

export function assertTypeLabel(type: string): string {
  return ASSERT_TYPE_LABELS[type] ?? type;
}

// D539：json_path_equals 的比较符词表（7 档，对齐 MS JSONPathAssertion 的 option 下拉）。
// 缺省 / 不写 = equals（老数据没这个键，读侧必须照旧按相等判定）。
// 本表与后端 shared/assertions.py 的 ASSERT_COMPARATORS 由 assertionComparators.contract.test.ts 钉同源。
export const ASSERT_COMPARATORS: { value: string; label: string }[] = [
  { value: "equals", label: "等于" },
  { value: "contains", label: "包含" },
  { value: "not_contains", label: "不包含" },
  { value: "not_equals", label: "不等于" },
  { value: "gt", label: "大于" },
  { value: "lt", label: "小于" },
  { value: "regex", label: "正则匹配" },
];


// 提取来源三选一 = 后端 scenario/engine/handlers.py 的 EXTRACT_SOURCES（D348/B11）。
// `cookie`/`url` 有意缺席：响应对象上没有它们，硬接要先定「请求 cookie 还是 Set-Cookie」，
// 那是语义分叉不是补分支（台账 §143.3）。UI 只列后端真支持的，别造点了就跑错的选项。
export const EXTRACT_SOURCES: { value: string; label: string }[] = [
  { value: "last_response", label: "响应体（JSONPath）" },
  { value: "header", label: "响应头" },
  { value: "status", label: "状态码" },
];

// D540：提取表达式类型（对齐 MS 的 Regex / JSONPath / XPath 三类）。
// 本表与后端 shared/extract.py 的 EXTRACT_EXPR_TYPES 由 extractExprTypes.contract.test.ts 钉同源。
// 缺省/不写 = jsonpath（老数据没有这个键）；只在 from=last_response 时生效。
export const EXTRACT_EXPR_TYPES: { value: string; label: string }[] = [
  { value: "jsonpath", label: "JSONPath" },
  { value: "regex", label: "正则" },
  { value: "xpath", label: "XPath" },
];

export function pairsToRows(pairs?: Pair[] | null): PairRow[] {
  return (pairs ?? []).map((p) => pairCells(p));
}

/** 存储态 → 编辑态的一个单元格（第五位缺省即启用，与后端 `pairs.pair_enabled` 同一条读法）。 */
export function pairCells(p: Pair): PairRow {
  return {
    k: p[0] ?? "", v: p[1] ?? "",
    required: p[2] === "1", description: p[3] ?? "",
    enabled: (p.length ?? 0) < 5 || p[4] !== "0",
    hadMeta: (p.length ?? 0) >= 4,
  };
}

/**
 * 编辑态 → 存储态的唯一写口径（D491）。宽度只在真的需要时才长，为的是后端的裁定
 * （app/shared/pairs.py）：**同一语义只存一种形状**，变更记录的 diff 才不会改版式就噪声一片。
 * - 元信息（3/4 位）：`withMeta` 的表画着这两列，用户清空了就是清空 ⇒ 收回两元；
 *   `withMeta=false` 的表看不见也改不了这两列，那就**照带**——直连接口与导入都写得进第四位，
 *   在这儿抹掉就是「改了个名，描述没了」，正是 D378 登记的「填了、被丢掉」。
 * - 启用开关（第 5 位）：只在**关掉**时写；词表只认 2/4/5 元，所以先补齐 3/4 位再挂第五位。
 */
export function writePair(c: PairRow, withMeta: boolean): Pair {
  const desc = c.description.trim();
  const out: string[] = [c.k, c.v];
  if (c.required || desc !== "" || (c.hadMeta && !withMeta)) {
    out.push(c.required ? "1" : "0", c.description);
  }
  if (!c.enabled) {
    while (out.length < 4) out.push("0", "");
    out.push("0");
  }
  return out as Pair;
}

/** 这一行启不启用（只有第五位是 "0" 才算关，权威在后端 pairs.py）。 */
export const pairEnabled = (p?: Pair | null): boolean => (p?.length ?? 0) < 5 || (p?.[4] ?? "") !== "0";

/**
 * withMeta=true 用于接口参数：只有真的填了「必填/描述」才升级成四元，
 * 没填过的行仍写两元（旧数据、用例覆盖层、OpenAPI 导出的形状不变）。
 * 关掉的行不论 withMeta 都长到五元（D491）——不升级就是"关掉没生效"，那和 D378 是同族。
 */
export function rowsToPairs(rows: PairRow[], withMeta = false): Pair[] {
  return rows.filter((r) => r.k.trim() !== "").map((r) => writePair(r, withMeta));
}

/**
 * 响应契约的编辑行（D400）：把可选字段摊平成输入框直接绑定的形状。
 * 与 `PairRow` 同一个套路——草稿态允许「还没填」，存盘前按有效性过滤。
 */
export interface ResponseExampleRow {
  status: number;
  headers: Pair[];
  body: string;
  description: string;
}

/** 响应契约的草稿态：两段都是表，空表 = 没写契约。 */
export interface ResponseDraft {
  headers: Pair[];
  examples: ResponseExampleRow[];
}

export const EMPTY_RESPONSE_DRAFT: ResponseDraft = { headers: [], examples: [] };

/** 只有真填了内容才落键：没填过的接口不该因为改版式而凭空多出 `response: {}`。 */
export function cleanResponse(r?: Partial<ResponseContract> | null): ResponseContract | null {
  const headers = (r?.headers ?? []).filter((p) => p[0].trim() !== "");
  const examples = (r?.examples ?? [])
    .filter((e) => Number(e.status) >= 100)
    .map((e) => ({
      status: Number(e.status),
      headers: (e.headers ?? []).filter((p) => p[0].trim() !== ""),
      ...(String(e.body ?? "").trim() !== "" ? { body: e.body } : {}),
      ...(String(e.description ?? "").trim() !== "" ? { description: e.description } : {}),
    }));
  if (headers.length === 0 && examples.length === 0) return null;
  return { headers, examples };
}

/**
 * form-data 字段表 ↔ `body.content` 的那串紧凑 JSON（`[["k","v"],…]`）。
 *
 * 口径权威在后端 `importers.form_data_table_json`：导出↔导入的往返自证吃的就是这一串，
 * 前端写回的必须逐字节相同，所以这里也只产紧凑形（`JSON.stringify` 的默认输出正是它）。
 * 用 pairs 而不是对象：表单本来就要允许同名多值，对象一合并就有损。
 */
export function formDataRows(content?: string | null): Pair[] {
  const raw = String(content ?? "").trim();
  if (!raw) return [];
  try {
    const obj = JSON.parse(raw) as unknown;
    if (Array.isArray(obj)) {
      return obj
        .filter((it): it is unknown[] => Array.isArray(it) && it.length > 0)
        .map((it) => it.map((x) => String(x ?? "")) as Pair);
    }
    if (obj && typeof obj === "object") {
      return Object.entries(obj as Record<string, unknown>)
        .map(([k, v]) => [k, v == null ? "" : String(v)] as Pair);
    }
  } catch {
    // 解析不了就按空表画：正文还在 content 里没动，切走再切回来仍然读得到（不静默清用户内容）
  }
  return [];
}

/**
 * 空表写空串而不是 `"[]"`：没填过的接口不该在快照里凭空多一串。
 * 行的形状走 `writePair` 那一份口径（D491）：普通行两元，关掉的行五元 —— 后端
 * `_multipart_fields` 真按第五位决定这一段发不发，这里不升级就是"关掉没生效"。
 */
export function formDataContent(rows: Pair[]): string {
  const filled = rows.filter((r) => (r[0] ?? "").trim() !== "");
  return filled.length === 0 ? "" : JSON.stringify(filled.map((r) => writePair(pairCells(r), false)));
}

/**
 * D397 双超时的请求侧口径：**两个都填才算数**。执行层的判定是
 * `timeouts.connect_ms and timeouts.response_ms`（execution/core.py:147），只填一半
 * 会静默回退到单超时——那正好是「填了、被丢掉、结果照报成功」的形状，所以写侧直接不落键。
 */
export function cleanTimeouts(t?: Partial<ReqTimeouts> | null): ReqTimeouts | null {
  const connect = Number(t?.connect_ms ?? 0);
  const response = Number(t?.response_ms ?? 0);
  if (!(connect > 0) || !(response > 0)) return null;
  return { connect_ms: connect, response_ms: response };
}

/**
 * D503：请求级 SQL 操作的清洗。数据源与 SQL 都非空才落键——半条操作存进去，
 * 执行时只会得到一句「缺少数据源」，不如保存时就不收（界面另有「两个都填才生效」提示）。
 * 数值档给后端同款边界（max_rows 1..100000、timeout 1..600000）。
 */
export function cleanSqlOp(op?: Partial<ReqSqlOp> | null): ReqSqlOp | null {
  const dataSource = String(op?.data_source ?? "").trim();
  const sql = String(op?.sql ?? "").trim();
  if (!dataSource || !sql) return null;
  const maxRows = Number(op?.max_rows ?? 1000);
  const timeout = Number(op?.timeout_ms ?? 10000);
  const rv = String(op?.result_variable ?? "").trim();
  const names = (op?.variable_names ?? []).map((n) => String(n).trim()).filter(Boolean);
  const params = op?.params && typeof op.params === "object" && !Array.isArray(op.params)
    ? op.params : {};
  return {
    data_source: dataSource,
    sql,
    params: params as Record<string, unknown>,
    commit: op?.commit !== false,
    max_rows: Number.isFinite(maxRows) ? Math.min(100000, Math.max(1, Math.trunc(maxRows))) : 1000,
    timeout_ms: Number.isFinite(timeout) ? Math.min(600000, Math.max(1, Math.trunc(timeout))) : 10000,
    ...(rv ? { result_variable: rv } : {}),
    variable_names: names,
  };
}

/**
 * D499 两档计数（重试次数 / 跳数上限）的清洗：只认正整数。字符串、布尔、小数、负数
 * 这些从客户端 JSON 直接进来的脏值一律当作没填——猜成 0 是把「跟随后端默认」说成
 * 「我配过」，猜成别的数是替用户编配置。
 */
export function cleanCount(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
}

/** D502：等待毫秒允许 0（= 不等），所以与 cleanCount 分开：非负整数才收。 */
export function cleanNonNeg(v: unknown): number | null {
  return typeof v === "number" && Number.isInteger(v) && v >= 0 ? v : null;
}

export function cleanRequest(r: Partial<RequestObject>): RequestObject {
  const body = r.body ?? { type: "none" as const };
  const out: RequestObject = {
    method: r.method ?? "GET",
    url: r.url ?? "",
    params: rowsToPairs(pairsToRows(r.params), true),
    headers: rowsToPairs(pairsToRows(r.headers), true),
    auth: r.auth ?? { type: "none" },
    body: body.type === "none" ? { type: "none" } : { type: body.type, content: body.content ?? "" },
    timeout_ms: r.timeout_ms ?? 10000,
    assertions: (r.assertions ?? []).filter((a) => a.type),
    // 刻意不清洗 extractors：它不是请求对象的字段（请求对象描述「发什么」，提取器描述
    // 「回来之后取什么」）。写进这里会进两条不该进的路：接口定义的 request（后端
    // RequestIn/CaseOverlay 没这字段，pydantic 直接把整条 422）与调试请求体。
    // 提取器只从用例的顶层字段走（CaseList.save 的 payload），一份口径一个落点。
  };
  // 下面四档都是「没填就不落键」：后端对它们有缺省，凭空写 `{}`/`[]` 会把每一版
  // 请求快照都撑大一点，也让「这版改了哪些键」的 diff 出现噪声。
  const pathParams = rowsToPairs(pairsToRows(r.path_params), true);
  if (pathParams.length > 0) out.path_params = pathParams;
  const timeouts = cleanTimeouts(r.timeouts);
  if (timeouts) out.timeouts = timeouts;
  // 三态里只有 true 有语义（后端 `_follow_redirects` 只认 `is True`），false 不落键。
  if (r.follow_redirects === true) out.follow_redirects = true;
  // D506：自动重定向同一口径——非 true 一律不落键（调试请求体不经编辑器，脏值也得挡住）。
  if (r.auto_redirects === true) out.auto_redirects = true;
  // D499：两档计数同样「没填就不落键」，后端的缺省是 0 次补发 / 20 跳。
  const connectRetries = cleanCount(r.connect_retries);
  if (connectRetries !== null) out.connect_retries = connectRetries;
  const maxRedirects = cleanCount(r.max_redirects);
  if (maxRedirects !== null) out.max_redirects = maxRedirects;
  // D502：等待同样「没填就不落键」。注意 0 是「等于不等」，落键与不落键在执行上等价，
  // 所以把 0 也当没填洗掉——快照上少一个 diff 噪声，行为不变。
  const preWait = cleanNonNeg(r.pre_delay_ms);
  if (preWait) out.pre_delay_ms = preWait;
  const postWait = cleanNonNeg(r.post_delay_ms);
  if (postWait) out.post_delay_ms = postWait;
  // D503：前置/后置 SQL。两个必填档都填了才落键（半条操作 = 保存时就拒，不留到执行时）。
  const preSql = cleanSqlOp(r.pre_sql);
  if (preSql) out.pre_sql = preSql;
  const postSql = cleanSqlOp(r.post_sql);
  if (postSql) out.post_sql = postSql;
  const scripts = cleanScripts(r.scripts);
  if (scripts) out.scripts = scripts;
  const response = cleanResponse(r.response);
  if (response) out.response = response;
  return out;
}

export function statusColor(status: number | null | undefined): string {
  if (status == null) return "default";
  if (status < 300) return "green";
  if (status < 400) return "blue";
  if (status < 500) return "orange";
  return "red";
}

// ${var} 占位符计数（编辑器提示用）
export function varRefs(r: Partial<RequestObject>): string[] {
  const text = JSON.stringify(r);
  const out = new Set<string>();
  for (const m of text.matchAll(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g)) out.add(m[1]);
  return [...out].sort();
}
