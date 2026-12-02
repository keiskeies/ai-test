// 请求编辑器（§11.4.4 子集）：参数/请求头/Body/断言/超时 五 Tab；pairs 表格可增删。
// 与 req.ts 同层复用；readOnly 供详情只读渲染。
import { lazy, Suspense, type ReactNode } from "react";
import { Button, Checkbox, Input, InputNumber, Select, Space, Spin, Table, Tabs, Tag, Tooltip, Typography } from "antd";
import { DeleteOutlined, PlusOutlined } from "../ui/icons";
import { METHODS } from "./req";
import type { Assertion, AuthType, ExtractorRow, Pair, RequestObject } from "./req";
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

export interface Draft {
  method: string;
  url: string;
  params: Pair[];
  headers: Pair[];
  // 摊平成三个字符串字段：输入框直接绑定，切类型不丢已填值（存盘时按类型挑着装）
  auth: DraftAuth;
  body: { type: "none" | "json" | "text" | "form"; content?: string };
  timeout_ms: number;
  assertions: Assertion[];
}

/** 载入时保留四元参数的必填/描述（D288）；两元/四元都归一成四元给编辑器。 */
const copyPair = (p: Pair): Pair => (p.length >= 4
  ? [p[0] ?? "", p[1] ?? "", p[2] ?? "0", p[3] ?? ""]
  : [p[0] ?? "", p[1] ?? ""]);

export function toDraft(r?: Partial<RequestObject> | null): Draft {
  return {
    method: r?.method ?? "GET",
    url: r?.url ?? "",
    params: r?.params ? r.params.map(copyPair) : [],
    headers: r?.headers ? r.headers.map(copyPair) : [],
    auth: {
      type: r?.auth?.type ?? "none",
      username: r?.auth?.config?.username ?? "",
      password: r?.auth?.config?.password ?? "",
      token: r?.auth?.config?.token ?? "",
    },
    body: { type: r?.body?.type ?? "none", content: r?.body?.content ?? "" },
    timeout_ms: r?.timeout_ms ?? 10000,
    assertions: (r?.assertions ?? []).map((a) => ({ ...a })),
  };
}

const used = (ps: Pair[]): number => ps.filter((p) => p[0].trim() !== "").length;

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
    // 后端 RequestAuth.type 必填：none 也显式落键，Round-trip 才逐字一致
    auth: auth ?? { type: "none" },
    body: d.body.type === "none" ? { type: "none" } : { type: d.body.type, content: d.body.content ?? "" },
    timeout_ms: d.timeout_ms,
    assertions: d.assertions.filter((a) => a.type),
  };
}

/** 键值表空态：只说这一张表是什么、下一步点哪里（默认的「暂无」在满宽表格里像加载失败）。 */
function PairEmpty({ title, hint }: { title: string; hint: string }) {
  return (
    <div className="tp-pair-empty">
      <div className="tp-pair-empty__title">{title}</div>
      <div className="tp-pair-empty__hint">{hint}</div>
    </div>
  );
}

export function PairTable({ rows, onChange, ro, kPh, vPh, kHint, vHint, emptyText, withMeta = false, idPrefix = "pair" }: {
  rows: Pair[]; onChange: (v: Pair[]) => void; ro?: boolean; kPh: string; vPh: string;
  /** 输入框内的示例（列头仍用 kPh/vPh；不给示例就沿用列头） */
  kHint?: string; vHint?: string;
  /** 空表提示：参数/请求头/环境变量的「空」含义不同，由调用点给一句话 */
  emptyText?: ReactNode;
  /** 接口参数专有：多出「必填 / 描述」两列，写回四元 ["k","v","1|0","描述"]（D288） */
  withMeta?: boolean;
  /** 同一页面可能并存多个 pair 表（参数/请求头/环境变量…），用前缀区分避免定位歧义 */
  idPrefix?: string;
}) {
  const data = rows.map((p, i) => ({
    i, k: p[0] ?? "", v: p[1] ?? "",
    required: p[2] === "1", description: p[3] ?? "",
  }));
  const set = (i: number, side: "k" | "v", val: string) => {
    onChange(rows.map((p, j) => {
      if (j !== i) return p;
      if (withMeta) {
        const row: Pair = [p[0] ?? "", p[1] ?? "", p[2] ?? "0", p[3] ?? ""];
        row[side === "k" ? 0 : 1] = val;
        return row;
      }
      return (side === "k" ? [val, p[1] ?? ""] : [p[0] ?? "", val]) as Pair;
    }));
  };
  const setMeta = (i: number, patch: { required?: boolean; description?: string }) => {
    onChange(rows.map((p, j) => (j === i
      ? [p[0] ?? "", p[1] ?? "",
        (patch.required ?? p[2] === "1") ? "1" : "0",
        patch.description ?? p[3] ?? ""] as Pair
      : p)));
  };
  return (
    <Table className="tp-pair-table" size="small" pagination={false} rowKey="i" dataSource={data}
      locale={{ emptyText: emptyText ?? "暂无" }}
      footer={ro ? undefined : () => (
        // 表脚而不是整条虚线块：1500 宽的编辑器里一条横贯全宽的「添加一行」像占位条
        <Button size="small" type="text" icon={<PlusOutlined />} style={{ paddingInline: 4 }}
          data-testid={idPrefix + "-add"}
          onClick={() => onChange([...rows, withMeta ? ["", "", "0", ""] : ["", ""]])}>
          添加一行
        </Button>
      )}
      columns={[
        { title: kPh, width: withMeta ? "24%" : "42%", render: (_, r) => (
          <Input data-testid={idPrefix + "-key-" + r.i} size="small" value={r.k} disabled={ro}
            placeholder={kHint ?? kPh} onChange={(e) => set(r.i, "k", e.target.value)} />
        ) },
        { title: vPh, width: withMeta ? "28%" : undefined, render: (_, r) => (
          <Input data-testid={idPrefix + "-val-" + r.i} size="small" value={r.v} disabled={ro}
            placeholder={vHint ?? vPh}
            onChange={(e) => set(r.i, "v", e.target.value)} />
        ) },
        ...(withMeta ? [
          { title: "必填", width: 64, render: (_: unknown, r: { i: number; required: boolean }) => (
            <Checkbox data-testid={idPrefix + "-required-" + r.i} checked={r.required} disabled={ro}
              aria-label={"参数必填" + r.i}
              onChange={(e) => setMeta(r.i, { required: e.target.checked })} />
          ) },
          { title: "描述", render: (_: unknown, r: { i: number; description: string }) => (
            <Input data-testid={idPrefix + "-desc-" + r.i} size="small" value={r.description} disabled={ro}
              maxLength={500} placeholder="如：页码，从 1 开始"
              onChange={(e) => setMeta(r.i, { description: e.target.value })} />
          ) },
        ] : []),
        ...(ro ? [] : [{ title: "", width: 44, render: (_: unknown, r: { i: number }) => (
          <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label={"删行" + r.i}
            onClick={() => onChange(rows.filter((_, j) => j !== r.i))} />
        ) }]),
      ]}
    />
  );
}

export default function RequestEditor({ value, onChange, readOnly, assertLabel, assertHint, testIdPrefix = "req", fill = false, extractors, onExtractorsChange, extractHint }: {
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
}) {
  const patch = (p: Partial<Draft>) => onChange?.({ ...value, ...p });
  // 页签计数只算将执行的行：enabled===false 的行后端不执行也不产结果行
  // （shared/assertions.py evaluate），写总数会把「断言(3)」报给一份只有 1 行结果的报告。
  const enabledCount = value.assertions.filter((a) => a.enabled !== false).length;
  const disabledCount = value.assertions.length - enabledCount;
  return (
    <div>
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
          placeholder="URL，支持 ${var}，如 ${base_url}/order/1"
          onChange={(e) => patch({ url: e.target.value })} />
        <Tooltip title="毫秒">
          <InputNumber data-testid={testIdPrefix + "-timeout"} min={1} max={120000} style={{ width: 120 }}
            value={value.timeout_ms} disabled={readOnly}
            addonAfter="ms" onChange={(v) => patch({ timeout_ms: Number(v ?? 10000) })} />
        </Tooltip>
      </div>
      <Tabs size={fill ? "middle" : "small"} items={[
        { key: "params", label: `参数(${used(value.params)})`, children: (
          <PairTable idPrefix={testIdPrefix + "-param"} kPh="参数名" vPh="参数值"
            kHint="如 page" vHint="如 1" withMeta
            emptyText={<PairEmpty title="还没有参数" hint="点下方「添加一行」添加查询参数；可标必填、写描述，值支持 ${var}" />}
            rows={value.params} ro={readOnly} onChange={(v) => patch({ params: v })} />
        ) },
        { key: "headers", label: `请求头(${used(value.headers)})`, children: (
          <PairTable idPrefix={testIdPrefix + "-header"} kPh="头名" vPh="头值"
            kHint="如 Authorization" vHint="如 Bearer ${token}"
            emptyText={<PairEmpty title="还没有自定义请求头" hint="这里的头会原样随请求发出；Auth 页签的凭据不写进这张表" />}
            rows={value.headers} ro={readOnly} onChange={(v) => patch({ headers: v })} />
        ) },
        { key: "body", label: "Body", children: (
          <div className={"tp-body-editor" + (fill ? " tp-body-editor--fill" : "")}>
            <div className="tp-body-editor__bar">
              <Select data-testid={testIdPrefix + "-body-type"} style={{ width: 140 }} value={value.body.type} disabled={readOnly}
                options={["none", "json", "text", "form"].map((t) => ({ value: t, label: t }))}
                onChange={(t) => patch({ body: { ...value.body, type: t } })} />
              <span className="tp-body-editor__hint">
                {value.body.type === "none"
                  ? "不发送请求体"
                  : value.body.type === "json" ? "JSON 正文，支持 ${var}" : "正文原样发出，支持 ${var}"}
              </span>
            </div>
            {value.body.type === "none" ? (
              <div className="tp-body-editor__empty" data-testid={testIdPrefix + "-body-empty"}>
                <div className="tp-body-editor__empty-title">当前不发送请求体</div>
                <div>把类型切到 json / text / form 后，在这里编辑正文</div>
              </div>
            ) : (
              <div data-testid={testIdPrefix + "-body-content"} style={fill ? { flex: "1 1 auto", minHeight: 160 } : undefined}>
                <Suspense fallback={editorFallback}>
                  <CodeEditor height={fill ? "100%" : 152} language={value.body.type === "json" ? "json" : "plaintext"}
                    readOnly={!!readOnly} value={value.body.content ?? ""}
                    onChange={(v) => patch({ body: { ...value.body, content: v } })} />
                </Suspense>
              </div>
            )}
          </div>
        ) },
        { key: "auth", label: value.auth.type === "none" ? "Auth" : `Auth(${value.auth.type})`, children: (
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
                Auth 配置发出的 Authorization 头会覆盖「请求头」页签里手写的同名头。
              </Typography.Text>
            )}
          </Space>
        ) },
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
      ]} />
      {readOnly && value.assertions.length === 0 && (
        <Typography.Text type="secondary"><Tag>无断言</Tag>调试只发请求不校验，建议至少加一条状态码断言</Typography.Text>
      )}
    </div>
  );
}
