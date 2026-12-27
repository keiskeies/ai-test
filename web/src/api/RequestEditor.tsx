// 请求编辑器（§11.4.4 子集）：请求头/QUERY参数/REST参数/请求体/认证配置/其他设置/断言/响应内容。
// 页签措辞对齐 MS 线上「请求参数」区：请求头 / QUERY参数 / REST参数 / 请求体 / 认证配置（D860、D1301）。
// 键值表本体在 api/PairTable（环境、协议、场景面板共用），这里只组织页签与草稿口径。
// 与 req.ts 同层复用；readOnly 供详情只读渲染。
import { lazy, Suspense, useEffect, useRef, useState } from "react";
import { Alert, Button, Input, InputNumber, Select, Space, Spin, Switch, Tabs, Tag, Tooltip, Typography } from "antd";
import ModalShell from "../ui/ModalShell";
import { post } from "./client";
import { BODY_TYPES, METHODS, cleanCount, cleanNonNeg, formDataContent, formDataRows, pairEnabled } from "./req";
import type {
  Assertion, AuthType, BodyType, ExtractorRow, Pair, ReqSqlOp, RequestObject, ResponseDraft,
} from "./req";
import { PairEmpty, PairTable, copyPair } from "./PairTable";
import ResponseEditor from "./ResponseEditor";
import AssertionEditor from "./AssertionEditor";
import ExtractorListEditor from "./ExtractorListEditor";

// R49/D174：Body 与脚本断言两个多行输入升级 CodeEditor。与 scene/PropsPanel、adb/StepParams
// 同一口径懒加载（monaco 4.5MB chunk 只在字段出现时才拉）。CodeEditor 不转发 data-testid，
// 字段原 testid 落在外层包裹 div 上——现有测试经 wrapper 定位，e2e 定位符不变。
const CodeEditor = lazy(() => import("../components/CodeEditor"));
const editorFallback = <Spin style={{ display: "block", padding: 24 }} />;

export interface DraftAuth {
  type: AuthType;
  username: string;
  password: string;
  token: string;
}

/**
 * D496 请求级前后置脚本的编辑态。只有 `enabled` 与 `code` 两个字段是前端可写的：
 * `language` 是后端缺省（沙箱就是 CPython），`script_id` 被写入口点名拒绝
 * （`run_api` 不碰 DB，引用解析不了就是「勾了却不跑」），都不进草稿。
 */
export interface DraftScriptOne {
  enabled: boolean;
  code: string;
}

export interface DraftScripts {
  setup: DraftScriptOne;
  teardown: DraftScriptOne;
}

/** 其他设置（D400）：双超时 + 跟随重定向。都是「不填 = 交给环境」的三态档。 */
export interface DraftOther {
  connect_ms: number | null;
  response_ms: number | null;
  follow_redirects: boolean;
  /**
   * D506：自动重定向（对齐 MS「其他设置」里与「跟随重定向」并列的第二档）。
   * 与上一档的差别不在跟不跟——两档都跟到最终页；这一档额外把每一跳留成执行痕迹。
   */
  auto_redirects: boolean;
  /** D499：连接失败补发次数，null = 一次不补。 */
  connect_retries: number | null;
  /** D499：重定向跳数上限，null = 跟随后端默认。 */
  max_redirects: number | null;
  /** D502：前置/后置等待毫秒（对齐 MS「等待控制器」），null = 不等。 */
  pre_delay_ms: number | null;
  post_delay_ms: number | null;
  /** D503：请求级前置/后置 SQL（对齐 MS 的 JDBC 处理器），null = 不配。 */
  pre_sql: ReqSqlOp | null;
  post_sql: ReqSqlOp | null;
}

export interface Draft extends DraftOther {
  method: string;
  url: string;
  params: Pair[];
  headers: Pair[];
  /** D400：REST 路径参数。执行层在 `${var}` 之后把 URL 里的 `{名称}` 换成这里填的值。 */
  path_params: Pair[];
  // 摊平成三个字符串字段：输入框直接绑定，切类型不丢已填值（存盘时按类型挑着装）
  auth: DraftAuth;
  body: { type: BodyType; content?: string };
  timeout_ms: number;
  assertions: Assertion[];
  /** D496 请求级前置/后置脚本。只在接口定义编辑器里画（见 `showScripts`）。 */
  scripts: DraftScripts;
  /** D400 响应契约（文档面）。只在接口定义编辑器里画，用例覆盖层没这个键。 */
  response: ResponseDraft;
}

/** D503：读一条请求级 SQL。老数据/脏形状一律回落成「有数据源+SQL 的合法对象」或 null。 */
function readSqlOp(op?: Partial<ReqSqlOp> | null): ReqSqlOp | null {
  if (!op || typeof op !== "object") return null;
  const dataSource = String(op.data_source ?? "");
  const sql = String(op.sql ?? "");
  if (!dataSource.trim() && !sql.trim()) return null;
  return {
    data_source: dataSource,
    sql,
    params: (op.params && typeof op.params === "object" && !Array.isArray(op.params)
      ? op.params : {}) as Record<string, unknown>,
    commit: op.commit !== false,
    max_rows: Number(op.max_rows) > 0 ? Number(op.max_rows) : 1000,
    timeout_ms: Number(op.timeout_ms) > 0 ? Number(op.timeout_ms) : 10000,
    result_variable: op.result_variable ?? "",
    variable_names: Array.isArray(op.variable_names) ? op.variable_names.map(String) : [],
  };
}

/** 其他设置的读取：老数据只有 timeout_ms，双超时留空即回退它。 */
function readOther(r?: Partial<RequestObject> | null): DraftOther {
  return {
    connect_ms: r?.timeouts?.connect_ms ?? null,
    response_ms: r?.timeouts?.response_ms ?? null,
    follow_redirects: r?.follow_redirects === true,
    auto_redirects: r?.auto_redirects === true,
    connect_retries: cleanCount(r?.connect_retries),
    max_redirects: cleanCount(r?.max_redirects),
    // D502：等待允许 0（= 不等），所以用「非负整数」清洗，不是 cleanCount（>0）。
    pre_delay_ms: cleanNonNeg(r?.pre_delay_ms),
    post_delay_ms: cleanNonNeg(r?.post_delay_ms),
    // D503：SQL 两档在草稿里保持原始对象（编辑时逐字段改），落键前的清洗交给 cleanRequest。
    pre_sql: readSqlOp(r?.pre_sql),
    post_sql: readSqlOp(r?.post_sql),
  };
}

/**
 * 双超时的合成（D400）：与后端 `Timeouts` 一样要求成对——只填一半就整个不落键，
 * 界面上另有半填告警。半填静默存成 `{connect_ms: 3000}` 是「填了不生效」。
 */
export function draftTimeouts(d: DraftOther): RequestObject["timeouts"] {
  return d.connect_ms && d.response_ms
    ? { connect_ms: d.connect_ms, response_ms: d.response_ms }
    : null;
}

/**
 * 脚本一段的读取：两枝必须都在草稿里（输入框直接绑定，不许判空）。
 * 历史数据里的 `language`/`script_id` 读进来即丢——它们不是前端可写形状（见 `DraftScriptOne`）。
 */
function readScript(one?: { enabled?: boolean; code?: string } | null): DraftScriptOne {
  return { enabled: one?.enabled === true, code: one?.code ?? "" };
}

export function toDraft(r?: Partial<RequestObject> | null): Draft {
  return {
    method: r?.method ?? "GET",
    url: r?.url ?? "",
    params: r?.params ? r.params.map(copyPair) : [],
    headers: r?.headers ? r.headers.map(copyPair) : [],
    path_params: r?.path_params ? r.path_params.map(copyPair) : [],
    auth: {
      type: r?.auth?.type ?? "none",
      username: r?.auth?.config?.username ?? "",
      password: r?.auth?.config?.password ?? "",
      token: r?.auth?.config?.token ?? "",
    },
    body: { type: r?.body?.type ?? "none", content: r?.body?.content ?? "" },
    timeout_ms: r?.timeout_ms ?? 10000,
    ...readOther(r),
    assertions: (r?.assertions ?? []).map((a) => ({ ...a })),
    scripts: { setup: readScript(r?.scripts?.setup), teardown: readScript(r?.scripts?.teardown) },
    response: {
      headers: (r?.response?.headers ?? []).map(copyPair),
      examples: (r?.response?.examples ?? []).map((e) => ({
        status: Number(e.status) || 200,
        headers: (e.headers ?? []).map(copyPair),
        body: e.body ?? "",
        description: e.description ?? "",
      })),
    },
  };
}

// 计数口径与断言页签同一条（D78 立的规矩）：括号里只算真会发出去的，停用行单列。
// D491 之后参数/请求头/REST/字段表都有了启用开关，后端按第五位决定发不发
// （app/shared/pairs.py 的 pair_rows）——只算填了名的行就是虚报。
const usedLabel = (ps: Pair[]): string => {
  const filled = ps.filter((p) => p[0].trim() !== "");
  const disabled = filled.filter((p) => !pairEnabled(p)).length;
  const on = filled.length - disabled;
  return on + (disabled > 0 ? " · 停用 " + disabled : "");
};

/** REST 参数页签只在 URL 里真的有 `{名称}` 时才有意义——但表本身一直画：URL 是同一屏可编辑的。 */
function urlPlaceholders(url: string): string[] {
  const out: string[] = [];
  for (const m of url.matchAll(/\{([^{}]+)\}/g)) {
    const name = m[1].trim();
    if (name && !name.startsWith("$") && !out.includes(name)) out.push(name);
  }
  return out;
}

export function fromDraft(d: Draft): RequestObject {
  const auth = d.auth.type === "none"
    ? null
    : d.auth.type === "basic"
      ? { type: d.auth.type, config: { username: d.auth.username, password: d.auth.password } }
      : { type: d.auth.type, config: { token: d.auth.token } };
  return {
    method: d.method,
    url: d.url,
    params: d.params.filter((p) => p[0].trim() !== ""),
    headers: d.headers.filter((p) => p[0].trim() !== ""),
    path_params: d.path_params.filter((p) => p[0].trim() !== ""),
    // 后端 RequestAuth.type 必填：none 也显式落键，Round-trip 才逐字一致
    auth: auth ?? { type: "none" },
    body: d.body.type === "none" ? { type: "none" } : { type: d.body.type, content: d.body.content ?? "" },
    timeout_ms: d.timeout_ms,
    timeouts: draftTimeouts(d),
    follow_redirects: d.follow_redirects,
    auto_redirects: d.auto_redirects,
    connect_retries: d.connect_retries,
    max_redirects: d.max_redirects,
    pre_delay_ms: d.pre_delay_ms,
    post_delay_ms: d.post_delay_ms,
    pre_sql: d.pre_sql,
    post_sql: d.post_sql,
    assertions: d.assertions.filter((a) => a.type),
    // 草稿里两枝恒在，是否落键交给 `cleanScripts`（没正文的一段不落，见 req.ts）。
    scripts: d.scripts,
    response: d.response,
  };
}

export default function RequestEditor({ value, onChange, readOnly, assertLabel, assertHint, testIdPrefix = "req", fill = false, extractors, onExtractorsChange, extractHint, showResponse = false, showScripts = false, projectId, canGenerateSample = false, tabsHeading }: {
  value: Draft;
  onChange?: (d: Draft) => void;
  readOnly?: boolean;
  assertLabel?: string;   // 用例场景：断言是「追加在定义之后」，与定义内断言语义不同
  assertHint?: string;
  /**
   * D356：用例的提取器。**传了才画「提取器」页签**——提取器是用例的顶层字段，
   * 不是请求对象的字段（后端 RequestIn / CaseOverlay 都没这一列，塞进 request 会被
   * pydantic 整条 422）。所以接口定义编辑器不传，也就画不出一个「点了存不进」的假页签。
   */
  extractors?: ExtractorRow[];
  /** 与 extractors 成对：只在真的编辑用例时给；只读态不需要写回。 */
  onExtractorsChange?: (xs: ExtractorRow[]) => void;
  extractHint?: string;
  /** 同一屏可能并存两个编辑器（接口定义 / 用例覆盖层），前缀区分避免定位歧义 */
  testIdPrefix?: string;
  /**
   * 全屏接口编辑器：URL 行吃掉多余宽度、页签正文（尤其 Body）吃满剩余高度。
   * 默认 false，保持弹窗/详情里「按内容高」的原样。
   */
  fill?: boolean;
  /**
   * D400：画不画「响应内容」。**只有接口定义编辑器传 true**——响应契约挂在
   * request.response 上，用例覆盖层（后端 CaseOverlay）没这个键，在用例里画出来
   * 就是一个填了存不进去的假页签。与 extractors 的「传了才画」是同一条纪律。
   */
  showResponse?: boolean;
  /**
   * D496：画不画「前后置脚本」。**只有接口定义编辑器传 true**——脚本挂在 request.scripts 上，
   * 用例覆盖层（后端 `CaseOverlay` 七个键）没这一位，在用例里画就是填了存不进去的假页签。
   * 与 `showResponse`、`extractors` 是同一条「存得下才画」的纪律。
   */
  showScripts?: boolean;
  /** P1⑦：接口定义编辑器传当前项目 id + 读权限位 → Body 区画「生成示例数据」按钮。
   *  用例覆盖层/只读详情不传 → 不画（与 extractors/showResponse 同一条「存得下才画」纪律）。 */
  projectId?: string;
  canGenerateSample?: boolean;
  /** D1041：在 URL 行与参数页签之间再画一枚章节标题（对齐 MS 快捷调试的「请求参数」节）。
   *  只有快捷调试页传：那一页三节纵排（基础信息 / 请求参数 / 响应内容），章节标题必须落在
   *  URL 行之后、Tabs 之前；接口编辑页/详情/用例各自已有标题，传了会重复。 */
  tabsHeading?: string;
}) {
  const patch = (p: Partial<Draft>) => onChange?.({ ...value, ...p });
  // P1⑦：JSON Schema → 示例数据生成（纯工具，填进 body.content；schema 一次性不持久化）。
  const [sampleOpen, setSampleOpen] = useState(false);
  const [schemaText, setSchemaText] = useState("");
  const [sampleResult, setSampleResult] = useState<string | null>(null);
  const [sampleNotes, setSampleNotes] = useState<string[]>([]);
  const [sampleLoading, setSampleLoading] = useState(false);
  const [sampleError, setSampleError] = useState<string | null>(null);
  const runGenerate = async () => {
    if (!projectId) return;
    setSampleLoading(true); setSampleError(null);
    try {
      const out = await post<{ data: Record<string, unknown>; notes: string[] }>(
        "/api-test-data-generate", { project_id: projectId, json_schema: schemaText });
      setSampleResult(JSON.stringify(out.data, null, 2));
      setSampleNotes(out.notes);
    } catch (e) {
      setSampleError(e instanceof Error ? e.message : String(e));
      setSampleResult(null); setSampleNotes([]);
    } finally { setSampleLoading(false); }
  };
  // 页签计数只算将执行的行：enabled===false 的行后端不执行也不产结果行
  // （shared/assertions.py evaluate），写总数会把「断言(3)」报给一份只有 1 行结果的报告。
  const enabledCount = value.assertions.filter((a) => a.enabled !== false).length;
  const disabledCount = value.assertions.length - enabledCount;
  const restNames = urlPlaceholders(value.url);
  const missingRest = restNames.filter((n) => !value.path_params.some((p) => p[0].trim() === n));
  // 双超时半填：执行层要求两项都有才生效，所以这里当场说出来，不让用户以为填了
  const halfTimeout = ((value.connect_ms === null) !== (value.response_ms === null));
  const patchOther = (p: Partial<DraftOther>) => patch(p);
  /** D503：一条请求级 SQL 的编辑块。字段与后端 SqlOp 同名；params 用 JSON 文本编辑。 */
  const sqlBlock = (key: "pre_sql" | "post_sql", label: string, hint: string) => {
    const op = value[key];
    const setOp = (p: Partial<ReqSqlOp>) =>
      patchOther({ [key]: { ...(op ?? { data_source: "", sql: "" }), ...p } } as Partial<DraftOther>);
    return (
      <div key={key}>
        <div className="tp-field-label">{label}</div>
        <div className="tp-field-hint">{hint}；数据源填环境「数据库配置」里的数据源 ID。两项都填才生效。</div>
        <Space direction="vertical" style={{ width: "100%", marginTop: 6 }} size={6}>
          <Input data-testid={testIdPrefix + "-" + key + "-ds"} style={{ width: 320 }}
            placeholder="数据源 ID（环境 → 数据库配置）" disabled={readOnly}
            value={op?.data_source ?? ""} onChange={(e) => setOp({ data_source: e.target.value })} />
          <Input.TextArea data-testid={testIdPrefix + "-" + key + "-sql"} rows={3} disabled={readOnly}
            placeholder="select id, name from orders where id = :id（命名参数，支持 ${变量}）"
            value={op?.sql ?? ""} onChange={(e) => setOp({ sql: e.target.value })} />
          <Space wrap size={12}>
            <Input style={{ width: 220 }} addonBefore="结果变量" placeholder="可选：行集落到该变量"
              disabled={readOnly} value={op?.result_variable ?? ""}
              onChange={(e) => setOp({ result_variable: e.target.value })} />
            <Input style={{ width: 220 }} addonBefore="取首行列" placeholder="可选，逗号分隔"
              disabled={readOnly} value={(op?.variable_names ?? []).join(",")}
              onChange={(e) => setOp({ variable_names: e.target.value.split(",").map((s) => s.trim()).filter(Boolean) })} />
            <Switch checked={op?.commit !== false} disabled={readOnly}
              checkedChildren="提交事务" unCheckedChildren="只读" onChange={(v) => setOp({ commit: v })} />
          </Space>
        </Space>
      </div>
    );
  };
  // 计数只算真会跑的那几段：勾了启用却没正文，执行核当没填（env_scripts.phase_runs），
  // 把「勾了没写」报成 1 就是在给一份没跑过脚本的报告虚报。
  const scriptCount = (["setup", "teardown"] as const)
    .filter((p) => value.scripts[p].code.trim() !== "").length;
  const patchScript = (phase: "setup" | "teardown", p: Partial<DraftScriptOne>) =>
    patch({ scripts: { ...value.scripts, [phase]: { ...value.scripts[phase], ...p } } });
  const scriptPane = (phase: "setup" | "teardown", label: string, tip: string) => {
    const s = value.scripts[phase];
    return (
      <div data-testid={testIdPrefix + "-script-" + phase}>
        <Space style={{ marginBottom: 6 }} wrap>
          <Switch data-testid={testIdPrefix + "-script-enabled-" + phase} checked={s.enabled}
            disabled={readOnly} onChange={(v) => patchScript(phase, { enabled: v })} />
          <Typography.Text strong>{label}</Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">{tip}</Typography.Text>
        </Space>
        {/* 裸 TextArea 而不是 CodeEditor：monaco 不转发 data-testid，只读态也要让测试与
            e2e 直接量到正文本身（与环境面板同一形态）。 */}
        <Input.TextArea data-testid={testIdPrefix + "-script-code-" + phase} value={s.code} rows={5}
          spellCheck={false} disabled={readOnly || !s.enabled}
          style={{ fontFamily: "var(--tp-font-mono, monospace)", fontSize: 12 }}
          placeholder={"ctx.vars['token'] = '...'\n# 后置脚本可读 ctx.last_response"}
          onChange={(e) => patchScript(phase, { code: e.target.value })} />
      </div>
    );
  };
  return (
    <div className={"tp-request-editor" + (fill ? " tp-request-editor--fill" : "")}>
      {/* 不用 Space：Space 的 .ant-space-item 包层让 Input 的 flex 失效，改为手写弹性行。
          URL 格 260 起、随容器长、560 封顶（960 档浮层内容宽 912 − 方法 110 − 超时 120 − 2×gap8 = 666，
          封顶仍留 100 余量）；minWidth 0 保证窄容器收缩而非溢出。 */}
      <div className="tp-req-line" style={{ display: "flex", flexWrap: "wrap", gap: 8, marginBottom: 12 }}>
        <Select data-testid={testIdPrefix + "-method"} style={{ width: 110, flex: "none" }} value={value.method} disabled={readOnly}
          options={METHODS.map((m) => ({ value: m, label: m }))} onChange={(m) => patch({ method: m })} />
        {/* flex 基准 200（fill）/260（弹窗）：URL 是唯一可长的那一格，基准给小一点，
            1024 宽下超时框才不会被挤到第二行（2026-11-24 截图实测 120+ms 附加宽 ≈150）。 */}
        <Input data-testid={testIdPrefix + "-url"}
          style={{ flex: fill ? "1 1 200px" : "1 1 260px", maxWidth: fill ? undefined : 560, minWidth: 0 }}
          value={value.url} disabled={readOnly}
          placeholder="URL，支持 ${var} 与 REST 占位，如 ${base_url}/order/{id}"
          onChange={(e) => patch({ url: e.target.value })} />
        <Tooltip title="毫秒。填了它就完全听这一条，环境的超时不再生效">
          <InputNumber data-testid={testIdPrefix + "-timeout"} min={1} max={120000} style={{ width: 120 }}
            value={value.timeout_ms} disabled={readOnly}
            addonAfter="ms" onChange={(v) => patch({ timeout_ms: Number(v ?? 10000) })} />
        </Tooltip>
      </div>
      {/* D1041：传入才画「请求参数」章节标题；复用 pane-title 的字阶，紫竖条由
          .tp-request-editor__tabs-heading::before 补（它不在 pane-head 里）。 */}
      {tabsHeading && (
        <div className="tp-record-editor__pane-title tp-request-editor__tabs-heading"
          data-testid={testIdPrefix + "-tabs-heading"}>{tabsHeading}</div>
      )}
      {/* D1301：页签顺序对齐 MS 线上「请求参数」区——请求头在 QUERY参数 之前。 */}
      <Tabs size={fill ? "middle" : "small"} defaultActiveKey="params" items={[
        { key: "headers", label: `请求头(${usedLabel(value.headers)})`, children: (
          <PairTable idPrefix={testIdPrefix + "-header"} kPh="头名" vPh="头值"
            kHint="如 Authorization" vHint="如 Bearer ${token}" descHint="如：租户标识，灰度环境必带"
            withMeta withEnable allowBatch
            emptyText={<PairEmpty title="还没有自定义请求头" hint="这里的头会原样随请求发出；认证配置页签的凭据不写进这张表" />}
            rows={value.headers} ro={readOnly} onChange={(v) => patch({ headers: v })} />
        ) },
        { key: "params", label: `QUERY参数(${usedLabel(value.params)})`, children: (
          <PairTable idPrefix={testIdPrefix + "-param"} kPh="参数名" vPh="参数值"
            kHint="如 page" vHint="如 1" withMeta withEnable allowBatch
            emptyText={<PairEmpty title="还没有参数" hint="点下方「添加一行」添加查询参数；可标必填、写描述，值支持 ${var}" />}
            rows={value.params} ro={readOnly} onChange={(v) => patch({ params: v })} />
        ) },
        // REST 参数排在请求头与 QUERY 参数之后、Body 之前：它参与的是 URL，越靠近 URL 越先看到。
        { key: "rest", label: `REST参数(${usedLabel(value.path_params)})`, children: (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            <Typography.Text type="secondary" className="tp-text-sm">
              URL 里的 <code>{"{名称}"}</code> 会换成这里填的值；表里没列的名字原样发出去。
              替换发生在 <code>{"${var}"}</code> 渲染之后，所以值里也能写变量。
            </Typography.Text>
            {missingRest.length > 0 && (
              <Alert type="warning" showIcon data-testid={testIdPrefix + "-rest-missing"}
                message={"URL 里有没赋值的占位：" + missingRest.map((n) => "{" + n + "}").join("、")}
                description="不填就按字面量发出去——多半不是想要的。" />
            )}
            <PairTable idPrefix={testIdPrefix + "-rest"} kPh="参数名" vPh="参数值"
              kHint="如 id" vHint="如 1001" withMeta withEnable allowBatch
              emptyText={<PairEmpty title="还没有 REST 参数" hint="URL 写成 /order/{id} 之后，在这里给 id 填值" />}
              rows={value.path_params} ro={readOnly} onChange={(v) => patch({ path_params: v })} />
          </div>
        ) },
        { key: "body", label: "请求体", children: (
          <div className={"tp-body-editor" + (fill ? " tp-body-editor--fill" : "")}>
            <div className="tp-body-editor__bar">
              <Select data-testid={testIdPrefix + "-body-type"} style={{ width: 140 }} value={value.body.type} disabled={readOnly}
                options={BODY_TYPES.map((t) => ({ value: t.value, label: t.label }))}
                onChange={(t) => patch({ body: { ...value.body, type: t } })} />
              <span className="tp-body-editor__hint">{bodyHint(value.body.type)}</span>
              {canGenerateSample && projectId && value.body.type === "json" && (
                <Button size="small" data-testid={testIdPrefix + "-generate-sample"}
                  onClick={() => setSampleOpen(true)}>生成示例数据</Button>
              )}
            </div>
            {value.body.type === "none" ? (
              <div className="tp-body-editor__empty" data-testid={testIdPrefix + "-body-empty"}>
                <div className="tp-body-editor__empty-title">当前不发送请求体</div>
                <div>把类型切到 json / 表单 multipart / 表单 urlencoded / 纯文本 / XML 后，在这里编辑正文</div>
              </div>
            ) : value.body.type === "form-data" ? (
              <FormDataBody prefix={testIdPrefix} value={value.body.content ?? ""} ro={!!readOnly}
                onChange={(content) => patch({ body: { type: "form-data", content } })} />
            ) : (
              <div data-testid={testIdPrefix + "-body-content"} style={fill ? { flex: "1 1 auto", minHeight: 160 } : undefined}>
                <Suspense fallback={editorFallback}>
                  <CodeEditor height={fill ? "100%" : 152} language={bodyLang(value.body.type)}
                    readOnly={!!readOnly} value={value.body.content ?? ""}
                    onChange={(v) => patch({ body: { ...value.body, content: v } })} />
                </Suspense>
              </div>
            )}
          </div>
        ) },
        { key: "auth", label: value.auth.type === "none" ? "认证配置" : `认证配置(${value.auth.type})`, children: (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Select data-testid={testIdPrefix + "-auth-type"} style={{ width: 140 }} value={value.auth.type} disabled={readOnly}
              options={["none", "basic", "bearer"].map((t) => ({ value: t, label: t }))}
              onChange={(t) => patch({ auth: { ...value.auth, type: t as AuthType } })} />
            {value.auth.type === "basic" && (
              <Space direction="vertical" style={{ width: "100%" }}>
                <Input data-testid={testIdPrefix + "-auth-username"} style={{ width: 260 }} value={value.auth.username}
                  disabled={readOnly} placeholder="用户名" onChange={(e) => patch({ auth: { ...value.auth, username: e.target.value } })} />
                {/* 口令一律密文渲染：明文回显会进肩窥与截屏 */}
                <Input.Password data-testid={testIdPrefix + "-auth-password"} style={{ width: 260 }} value={value.auth.password}
                  disabled={readOnly} placeholder="密码" visibilityToggle={!readOnly}
                  onChange={(e) => patch({ auth: { ...value.auth, password: e.target.value } })} />
              </Space>
            )}
            {value.auth.type === "bearer" && (
              <Input.Password data-testid={testIdPrefix + "-auth-token"} style={{ width: 320 }} value={value.auth.token}
                disabled={readOnly} placeholder="Token，随 Authorization: Bearer <token> 发出" visibilityToggle={!readOnly}
                onChange={(e) => patch({ auth: { ...value.auth, token: e.target.value } })} />
            )}
            {value.auth.type !== "none" && (
              <Typography.Text type="secondary" className="tp-text-sm">
                认证配置发出的 Authorization 头会覆盖「请求头」页签里手写的同名头。
              </Typography.Text>
            )}
          </Space>
        ) },
        { key: "other", label: "其他设置", children: (
          <div style={{ display: "flex", flexDirection: "column", gap: 12, maxWidth: 560 }}>
            <div>
              <div className="tp-field-label">分档超时</div>
              <div className="tp-field-hint">连接与响应分开计时；两项都填才生效，否则只吃上方那个总超时。</div>
              <Space size={8} wrap style={{ marginTop: 6 }}>
                <Tooltip title="建立 TCP/TLS 连接的等待上限">
                  <InputNumber data-testid={testIdPrefix + "-connect-timeout"} style={{ width: 200 }}
                    min={1} max={120000} addonBefore="连接超时" addonAfter="ms"
                    placeholder="用总超时" disabled={readOnly} value={value.connect_ms}
                    onChange={(v) => patchOther({ connect_ms: v == null ? null : Number(v) })} />
                </Tooltip>
                <Tooltip title="等响应正文的等待上限">
                  <InputNumber data-testid={testIdPrefix + "-response-timeout"} style={{ width: 200 }}
                    min={1} max={120000} addonBefore="响应超时" addonAfter="ms"
                    placeholder="用总超时" disabled={readOnly} value={value.response_ms}
                    onChange={(v) => patchOther({ response_ms: v == null ? null : Number(v) })} />
                </Tooltip>
              </Space>
              {halfTimeout && (
                <Alert type="warning" showIcon style={{ marginTop: 8 }}
                  data-testid={testIdPrefix + "-timeout-half"}
                  message="只填了一半"
                  description="分档超时要求连接与响应两项都给；现在这条请求仍按上方总超时计时。" />
              )}
            </div>
            <div className="tp-record-editor__switch" style={{ maxWidth: "none" }}>
              <div>
                <div className="tp-field-label">跟随重定向</div>
                <div className="tp-field-hint">
                  关闭（默认）时跟随环境的「跟随重定向」配置；开启则本请求强制跟随。
                  环境默认不跟随，3xx 会原样返回，需要在断言里自己判 302/307。
                  {value.auto_redirects && " 下方「自动重定向」已开启：本请求按那一档执行（同样跟随，且留每一跳痕迹）。"}
                </div>
              </div>
              <Switch data-testid={testIdPrefix + "-follow-redirects"} checked={value.follow_redirects}
                disabled={readOnly} onChange={(v) => patchOther({ follow_redirects: v })} />
            </div>
            <div className="tp-record-editor__switch" style={{ maxWidth: "none" }}>
              <div>
                <div className="tp-field-label">自动重定向</div>
                <div className="tp-field-hint">
                  与「跟随重定向」一样跟到最终页，区别是把每一跳（状态码与 Location）
                  逐条记进执行结果——排障时能回答「它是怎么跳到登录页的」，而不是只看到一个最终
                  200。开启即自带跟随，不必再开上面那档。
                </div>
              </div>
              <Switch data-testid={testIdPrefix + "-auto-redirects"} checked={value.auto_redirects}
                disabled={readOnly} onChange={(v) => patchOther({ auto_redirects: v })} />
            </div>
            <div>
              <div className="tp-field-label">连接失败重试</div>
              <div className="tp-field-hint">
                只重试连接阶段的失败（连不上、连接超时）；读超时与协议错误不重发——请求可能已被对面
                处理，重发就是复制副作用。留空 = 不重试，最多 5 次。
              </div>
              <Tooltip title="目标系统宕着时，无上限重试等于把调试钮变成打靶脚本，所以封顶 5 次">
                <InputNumber data-testid={testIdPrefix + "-connect-retries"} style={{ width: 220, marginTop: 6 }}
                  min={1} max={5} precision={0} addonBefore="重试次数" addonAfter="次"
                  placeholder="不重试" disabled={readOnly} value={value.connect_retries}
                  onChange={(v) => patchOther({ connect_retries: v == null ? null : cleanCount(Number(v)) })} />
              </Tooltip>
            </div>
            <div>
              <div className="tp-field-label">重定向次数上限</div>
              <div className="tp-field-hint">
                开启上方「跟随重定向」后最多跟几跳；留空 = 后端默认（20 跳）。超过上限按失败报告，
                不会停在中间那一跳把 3xx 当成成功。
              </div>
              <InputNumber data-testid={testIdPrefix + "-max-redirects"} style={{ width: 220, marginTop: 6 }}
                min={1} max={50} precision={0} addonBefore="最多跟随" addonAfter="跳"
                placeholder="默认 20" disabled={readOnly} value={value.max_redirects}
                onChange={(v) => patchOther({ max_redirects: v == null ? null : cleanCount(Number(v)) })} />
            </div>
            <div>
              <div className="tp-field-label">前置等待</div>
              <div className="tp-field-hint">
                发请求前先等一会儿（毫秒），用于「等外部异步任务落库再取变量」。留空 = 不等；最多 30 秒。
              </div>
              <InputNumber data-testid={testIdPrefix + "-pre-wait"} style={{ width: 220, marginTop: 6 }}
                min={0} max={30000} precision={0} addonBefore="等待" addonAfter="ms"
                placeholder="不等" disabled={readOnly} value={value.pre_delay_ms}
                onChange={(v) => patchOther({ pre_delay_ms: v == null ? null : cleanNonNeg(Number(v)) })} />
            </div>
            <div>
              <div className="tp-field-label">后置等待</div>
              <div className="tp-field-hint">
                收到响应后先等一会儿（毫秒），用于「等对面把这次请求的影响沉淀下来」再跑后置脚本。留空 = 不等；最多 30 秒。
              </div>
              <InputNumber data-testid={testIdPrefix + "-post-wait"} style={{ width: 220, marginTop: 6 }}
                min={0} max={30000} precision={0} addonBefore="等待" addonAfter="ms"
                placeholder="不等" disabled={readOnly} value={value.post_delay_ms}
                onChange={(v) => patchOther({ post_delay_ms: v == null ? null : cleanNonNeg(Number(v)) })} />
            </div>
            {/* D503：请求级 SQL（对齐 MS 前置/后置操作里的 SQL，数据源指向环境「数据库配置」的 id）。
                手工填 id 而不是下拉：请求编辑器不持有环境详情（那是 api.tsx 的 EnvSelect 状态），
                为了一个下拉再造一条环境配置加载链路，会把「切换环境后候选不同步」引进来。 */}
            {sqlBlock("pre_sql", "前置 SQL", "请求发出前执行；写回的变量参与本次请求渲染，失败则不发请求")}
            {sqlBlock("post_sql", "后置 SQL", "收到响应后执行；结果变量写到 script_vars 供后续步骤使用")}
          </div>
        ) },
        // 前后置脚本只在接口定义里画（见 showScripts 注释：用例覆盖层存不下它）。
        // 放在断言之前、按 MS 的子签顺序：前置 → 请求 → 后置 → 断言，读屏顺序即执行顺序。
        ...(!showScripts ? [] : [{
          key: "scripts",
          label: `前后置脚本(${scriptCount})`,
          children: (
            <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
              {scriptPane("setup", "前置脚本", "本请求发出前执行；改的变量参与本次请求渲染，失败则不发请求")}
              {scriptPane("teardown", "后置脚本", "收到本请求响应后执行；可读 ctx.last_response，写的变量供后续步骤使用")}
              <Typography.Text type="secondary" className="tp-text-sm">
                只对本请求生效，不影响同环境的其它接口。与场景脚本同一个沙箱：`ctx.vars` 读写变量，
                可用 json/re/math 等白名单模块，单段超时 5 秒；出网默认关闭。语言仅 Python。
                要引用公共脚本请放到环境级或场景里——请求级执行核不查库，选了也不会跑。
              </Typography.Text>
            </div>
          ) },
        ]),
        { key: "assert", label: `${assertLabel ?? "断言"}(${enabledCount}${disabledCount > 0 ? " · 停用 " + disabledCount : ""})`, children: (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {assertHint && <Typography.Text type="secondary">{assertHint}</Typography.Text>}
            <AssertionEditor rows={value.assertions} prefix={testIdPrefix} ro={!!readOnly}
              onChange={(next) => patch({ assertions: next })} />
          </div>
        ) },
        // 提取器页签只在「这是用例」时出现（见 props 上的 extractors 注释）。
        // 放在断言之后：执行顺序就是「先发请求 → 再取变量 → 再判断言」，页签顺序跟着语义走。
        ...(extractors === undefined ? [] : [{
          key: "extract",
          label: `提取器(${extractors.filter((e) => String(e.var ?? "").trim() !== "").length})`,
          children: (
            <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
              {extractHint && <Typography.Text type="secondary">{extractHint}</Typography.Text>}
              <ExtractorListEditor rows={extractors} ro={!!readOnly} prefix={testIdPrefix + "-extract"}
                addLabel="添加提取器" onChange={(xs) => onExtractorsChange?.(xs)} />
            </div>
          ) },
        ]),
        // 响应内容只在接口定义里画（见 showResponse 注释：用例覆盖层存不下它）。
        ...(!showResponse ? [] : [{
          key: "response",
          label: `响应内容(${value.response.examples.length})`,
          children: (
            <ResponseEditor prefix={testIdPrefix + "-resp"} value={value.response}
              readOnly={!!readOnly} onChange={(v) => patch({ response: v })} />
          ) },
        ]),
      ]} />
      {readOnly && value.assertions.length === 0 && (
        <Typography.Text type="secondary"><Tag>无断言</Tag>调试只发请求不校验，建议至少加一条状态码断言</Typography.Text>
      )}
      <ModalShell title="按 JSON Schema 生成示例数据" open={sampleOpen} size="md"
        onCancel={() => { setSampleOpen(false); setSampleResult(null); setSampleNotes([]); setSampleError(null); }}
        data-testid={testIdPrefix + "-generate-sample-modal"}
        footer={[
          <Button key="gen" type="primary" loading={sampleLoading} disabled={!schemaText.trim()}
            data-testid={testIdPrefix + "-generate-sample-run"} onClick={() => void runGenerate()}>生成</Button>,
          <Button key="fill" disabled={!sampleResult || value.body.type !== "json"}
            data-testid={testIdPrefix + "-generate-sample-fill"}
            onClick={() => { if (sampleResult) { patch({ body: { ...value.body, content: sampleResult } }); setSampleOpen(false); } }}>填入请求体</Button>,
          <Button key="close" onClick={() => setSampleOpen(false)}>关闭</Button>,
        ]}>
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          <div>
            <div className="tp-field-label">JSON Schema</div>
            <div className="tp-field-hint">粘贴一段 JSON Schema（根节点须是对象），生成格式合法的示例数据填入请求体。schema 一次性使用，不随接口保存。</div>
            <Input.TextArea data-testid={testIdPrefix + "-generate-sample-schema"} rows={6}
              placeholder='{"type":"object","properties":{"name":{"type":"string"}}}'
              value={schemaText} onChange={(e) => setSchemaText(e.target.value)} />
          </div>
          {sampleError && (
            <Alert type="error" showIcon data-testid={testIdPrefix + "-generate-sample-error"}
              message="生成失败" description={sampleError} />
          )}
          {sampleResult && (
            <div>
              <div className="tp-field-label">生成结果</div>
              <pre data-testid={testIdPrefix + "-generate-sample-result"}
                style={{ background: "rgba(0,0,0,0.04)", padding: 8, borderRadius: 4, maxHeight: 200, overflow: "auto", fontSize: 12 }}>{sampleResult}</pre>
              {sampleNotes.length > 0 && (
                <Alert type="warning" showIcon data-testid={testIdPrefix + "-generate-sample-notes"}
                  message={"有 " + sampleNotes.length + " 条降级说明"}
                  description={<ul style={{ margin: 0, paddingLeft: 16 }}>{sampleNotes.map((n, i) => <li key={i}>{n}</li>)}</ul>} />
              )}
            </div>
          )}
        </Space>
      </ModalShell>
    </div>
  );
}

/** 每种 body 类型说清「发出去长什么样」：只写类型名等于让人猜 Content-Type。 */
function bodyHint(t: BodyType): string {
  if (t === "none") return "不发送请求体";
  if (t === "json") return "JSON 正文，随 Content-Type: application/json 发出，支持 ${var}";
  if (t === "xml") return "XML 正文，随 Content-Type: application/xml 发出，支持 ${var}";
  if (t === "form") return "表单项按 application/x-www-form-urlencoded 发出，支持 ${var}";
  if (t === "form-data") return "表单项按 multipart/form-data 逐段发出，支持 ${var}；暂不支持文件段";
  return "正文原样发出，不带 Content-Type，支持 ${var}";
}

function bodyLang(t: BodyType): string {
  if (t === "json") return "json";
  if (t === "xml") return "xml";
  return "plaintext";
}

/**
 * form-data 的字段表面板（D489，对齐 MS 的请求体表单档）。
 *
 * **为什么编辑态是自己持有的 rows，而不是每次从 content 反解析**：`formDataContent` 按口径
 * 丢掉「名还没填」的行（后端 `_multipart_fields` 同样丢），如果表格直接画这个结果，用户点
 * 「添加一行」→ 那行还没起名就立刻消失 = 根本没法填。所以这里是受控于外部 content、
 * 但内部自由编辑的那一类：外部 content 变了才重解析，自己写出去的那一份不再回读。
 * 同名多值也靠这一点才留得住（对象形状一合并就没了两行）。
 *
 * 代价说清楚：粘贴/撤销等外部整体替换 content 时，只有在它与本面板上次写出的结果不同时
 * 才会刷进表里——这正是想要的方向（自己写的别覆盖自己，别人改的要跟上）。
 */
function FormDataBody({ prefix, value, ro, onChange }: {
  prefix: string; value: string; ro: boolean; onChange: (content: string) => void;
}) {
  const [rows, setRows] = useState<Pair[]>(() => formDataRows(value));
  const lastEmitted = useRef<string | null>(null);
  useEffect(() => {
    if (value === lastEmitted.current) return;
    lastEmitted.current = null;
    setRows(formDataRows(value));
  }, [value]);
  const emit = (next: Pair[]): void => {
    setRows(next);
    const content = formDataContent(next);
    lastEmitted.current = content;
    onChange(content);
  };
  return (
    <div data-testid={prefix + "-body-formdata"}>
      <PairTable idPrefix={prefix + "-body-fd"} kPh="参数名" vPh="参数值"
        kHint="如 file_id" vHint="如 1001" withEnable allowBatch
        emptyText={<PairEmpty title="还没有表单字段"
          hint={'每个字段发成一段 multipart（Content-Disposition: form-data; name="字段名"）。文件段还不支持。'} />}
        rows={rows} ro={ro} onChange={emit} />
      <Typography.Text type="secondary" className="tp-text-sm">
        字段值里可以写 <code>{"${var}"}</code>；没填名的行不会发出去。
      </Typography.Text>
    </div>
  );
}

export { PairTable, PairEmpty } from "./PairTable";
