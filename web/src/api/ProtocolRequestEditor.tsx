// D399：TCP / SQL 请求编辑器（HTTP 仍用 RequestEditor.tsx，一行不改）。
// 字段名与后端 protocol_schemas.TcpRequest / SqlRequest 逐字一致——执行器共用同一份语义，
// 避免「界面叫 A、执行叫 B」。断言行编辑器复用 AssertionEditor（唯一实现点）。
//
// 多协议落地（2026-12-05 计划 §5）：协议从 2 个往 7 个走，if 链会在第 3 个协议开始失控，
// 因此改成「字段表 + 一个渲染器」。加协议 = 往 PROTO_FIELDS 加一张表，不动渲染逻辑。
// **行为不变是硬要求**：每个字段的 data-testid 由 testId 逐字给出（不复用 key 推导，
// 因为既有锚点里有 `connect_timeout_ms` → `-tcp-connect-timeout` 这种不成规律的映射）。
import { useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Alert, Input, InputNumber, Select, Space, Switch, Typography } from "antd";
import EditorField from "../ui/EditorField";
import AssertionEditor from "./AssertionEditor";
import { PairTable } from "./RequestEditor";
import type { Assertion, Pair } from "./req";

type Raw = Record<string, unknown>;

/** 字段渲染形态。刻意不做成「万能控件」：多一种 kind 就多一处行为差异要测。 */
type FieldKind = "text" | "number" | "select" | "switch" | "textarea" | "json" | "pairs" | "csv";

interface ProtoField {
  /**
   * 落库键（与后端请求模型字段逐字一致）。支持点号路径写嵌套对象：
   * `receive.mode` → `{receive: {mode: …}}`，其余键保持不动（不做整对象替换，
   * 因为界面是逐字段编辑，替换会把用户刚改的同层字段冲掉）。
   */
  key: string;
  label: string;
  kind: FieldKind;
  /** 界面锚点后缀：完整 id = testIdPrefix + "-" + testId。 */
  testId: string;
  required?: boolean;
  hint?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  /** 缺省值。number/select 既用于显示也用于清空时回填。 */
  def?: unknown;
  /** switch 在键缺席时的勾选态（sql 的 commit 默认勾选，故不能一律 false）。 */
  switchDefault?: boolean;
  options?: { value: string; label?: string }[];
  /** 条件显示（如 tcp 的 read_mode=bytes 才要 read_bytes）。 */
  showIf?: (v: Raw) => boolean;
  /** textarea / json 的行高。 */
  rows?: number;
  mono?: boolean;
  /** json 字段的合法形态：默认对象；`args` 这类是数组（写成 "array" 才允许 []）。 */
  jsonShape?: "object" | "array";
  /** grid = 进两列栅格；full = 栅格之后整宽（顺序即渲染顺序）。 */
  layout: "grid" | "full";
}

const TCP_FIELDS: ProtoField[] = [
  { key: "host", label: "主机", kind: "text", testId: "tcp-host", required: true,
    placeholder: "127.0.0.1 或 ${host}", layout: "grid" },
  { key: "port", label: "端口", kind: "text", testId: "tcp-port", required: true,
    hint: "支持 ${var}", placeholder: "9000", layout: "grid" },
  { key: "encoding", label: "编码", kind: "select", testId: "tcp-encoding", def: "utf-8",
    options: [{ value: "utf-8" }, { value: "hex" }, { value: "base64" }], layout: "grid" },
  { key: "read_mode", label: "读取方式", kind: "select", testId: "tcp-read-mode", def: "one",
    options: [
      { value: "one", label: "读一次（one）" },
      { value: "until_close", label: "读到对端关闭（until_close）" },
      { value: "bytes", label: "按字节数（bytes）" },
    ], layout: "grid" },
  { key: "read_bytes", label: "读取字节数", kind: "number", testId: "tcp-read-bytes",
    required: true, min: 1, layout: "grid",
    showIf: (v) => String(v.read_mode ?? "one") === "bytes" },
  { key: "max_bytes", label: "最大字节数", kind: "number", testId: "tcp-max-bytes",
    min: 1, def: 65536, layout: "grid" },
  { key: "connect_timeout_ms", label: "连接超时（ms）", kind: "number",
    testId: "tcp-connect-timeout", min: 1, def: 5000, layout: "grid" },
  { key: "read_timeout_ms", label: "读取超时（ms）", kind: "number",
    testId: "tcp-read-timeout", min: 1, def: 5000, layout: "grid" },
  { key: "payload", label: "发送内容", kind: "textarea", testId: "tcp-payload", required: true,
    hint: "支持 ${var}；hex/base64 编码时按对应格式填写", placeholder: "PING\n",
    rows: 4, mono: true, layout: "full" },
];

const SQL_FIELDS: ProtoField[] = [
  { key: "data_source", label: "数据源", kind: "text", testId: "sql-data-source",
    required: true, hint: "环境「数据库配置」里的 id", placeholder: "main", layout: "grid" },
  { key: "max_rows", label: "最大行数", kind: "number", testId: "sql-max-rows",
    min: 1, def: 1000, layout: "grid" },
  { key: "timeout_ms", label: "超时（ms）", kind: "number", testId: "sql-timeout",
    min: 1, def: 10000, layout: "grid" },
  { key: "commit", label: "允许写入（commit）", kind: "switch", testId: "sql-commit",
    switchDefault: true, layout: "grid" },
  { key: "sql", label: "SQL", kind: "textarea", testId: "sql-text", required: true,
    hint: "只执行第一条语句；参数用 :name 绑定",
    placeholder: "SELECT * FROM orders WHERE id = :id", rows: 6, mono: true, layout: "full" },
  { key: "params", label: "参数（JSON 对象）", kind: "json", testId: "sql-params",
    hint: "命名参数，如 {\"id\": 1}", rows: 4, layout: "full" },
];

// D400：WebSocket。键名逐字对齐后端 WsRequest（url / headers / subprotocols / send /
// receive / close_after）；receive 是嵌套对象，界面按「逐字段编辑」写点号路径，
// 不做整对象替换——否则改 mode 会把刚填的 count 冲掉。
const WS_FIELDS: ProtoField[] = [
  { key: "url", label: "地址", kind: "text", testId: "ws-url", required: true,
    hint: "ws:// 或 wss://，支持 ${var}", placeholder: "ws://127.0.0.1:9000/ws",
    layout: "full" },
  { key: "receive.mode", label: "收帧方式", kind: "select", testId: "ws-receive-mode",
    def: "first", layout: "grid",
    options: [
      { value: "first", label: "收一帧（first）" },
      { value: "count", label: "收够 N 帧（count）" },
      { value: "until_close", label: "收到对端关闭（until_close）" },
    ] },
  { key: "receive.count", label: "收帧数", kind: "number", testId: "ws-receive-count",
    required: true, min: 1, layout: "grid",
    showIf: (v) => String(getPath(v, "receive.mode") ?? "first") === "count" },
  { key: "receive.timeout_ms", label: "收帧超时（ms）", kind: "number",
    testId: "ws-receive-timeout", min: 1, def: 5000, layout: "grid" },
  { key: "close_after", label: "收完关闭连接", kind: "switch", testId: "ws-close-after",
    switchDefault: true, layout: "grid" },
  { key: "headers", label: "握手请求头", kind: "pairs", testId: "ws-headers", layout: "full" },
  { key: "subprotocols", label: "子协议", kind: "csv", testId: "ws-subprotocols",
    hint: "逗号分隔，如 chat, log", placeholder: "chat", layout: "full" },
  { key: "send", label: "发送内容（文本帧）", kind: "textarea", testId: "ws-send",
    hint: "支持 ${var}；留空则只收不发", rows: 4, mono: true, layout: "full" },
];

// D402：SSH。`connection` 只填环境连接 id——主机/口令/私钥都在环境「SSH 连接」里，
// 请求 JSON 会被复制到用例/导出/报告，凭据不能进来（后端 extra=forbid 会直接 422）。
const SSH_FIELDS: ProtoField[] = [
  { key: "connection", label: "连接", kind: "text", testId: "ssh-connection", required: true,
    hint: "环境「SSH 连接」里的 id", placeholder: "prod-web", layout: "grid" },
  { key: "timeout_ms", label: "命令超时（ms）", kind: "number", testId: "ssh-timeout",
    min: 1, def: 30000, layout: "grid" },
  { key: "pty.enabled", label: "分配 PTY", kind: "switch", testId: "ssh-pty-enabled",
    switchDefault: false, layout: "grid" },
  { key: "pty.term", label: "终端类型", kind: "text", testId: "ssh-pty-term",
    def: "xterm", placeholder: "xterm", layout: "grid",
    showIf: (v) => Boolean(getPath(v, "pty.enabled")) },
  { key: "pty.cols", label: "终端列数", kind: "number", testId: "ssh-pty-cols",
    min: 1, def: 80, layout: "grid",
    showIf: (v) => Boolean(getPath(v, "pty.enabled")) },
  { key: "pty.rows", label: "终端行数", kind: "number", testId: "ssh-pty-rows",
    min: 1, def: 24, layout: "grid",
    showIf: (v) => Boolean(getPath(v, "pty.enabled")) },
  { key: "command", label: "命令", kind: "textarea", testId: "ssh-command", required: true,
    hint: "支持 ${var}；stdout 即响应体", placeholder: "uptime", rows: 6, mono: true,
    layout: "full" },
  { key: "read_until", label: "读到该串即停（可选）", kind: "text", testId: "ssh-read-until",
    hint: "交互式命令用；命中后剩余输出丢弃并在报告标 truncated", placeholder: "Password:",
    layout: "full" },
];

// D404：MQTT。`connection` 只填环境连接 id（broker 地址与口令都在环境「MQTT 连接」里）；
// qos 用 number 而不是 select：后端是 Literal[0,1,2]，下拉会写回字符串 "1"，落库前就 422。
const MQTT_FIELDS: ProtoField[] = [
  { key: "connection", label: "连接", kind: "text", testId: "mqtt-connection", required: true,
    hint: "环境「MQTT 连接」里的 id", placeholder: "prod-broker", layout: "grid" },
  { key: "operation", label: "操作", kind: "select", testId: "mqtt-operation",
    def: "publish", layout: "grid",
    options: [
      { value: "publish", label: "发布（publish）" },
      { value: "subscribe_once", label: "订阅收一条（subscribe_once）" },
    ] },
  { key: "topic", label: "主题", kind: "text", testId: "mqtt-topic", required: true,
    hint: "订阅可用 + / # 通配；发布不能带通配符", placeholder: "sensors/+/temp",
    layout: "grid" },
  { key: "qos", label: "QoS", kind: "number", testId: "mqtt-qos", min: 0, max: 2, def: 0,
    hint: "0 / 1 / 2", layout: "grid" },
  { key: "retain", label: "保留消息（retain）", kind: "switch", testId: "mqtt-retain",
    switchDefault: false, layout: "grid" },
  { key: "wait.timeout_ms", label: "等消息超时（ms）", kind: "number",
    testId: "mqtt-wait-timeout", min: 1, def: 5000, layout: "grid" },
  { key: "payload_encoding", label: "载荷编码", kind: "select", testId: "mqtt-payload-encoding",
    def: "utf-8", layout: "grid",
    options: [{ value: "utf-8" }, { value: "hex" }, { value: "base64" }] },
  { key: "payload", label: "载荷", kind: "textarea", testId: "mqtt-payload",
    hint: "支持 ${var}；发布时发送，订阅时忽略", rows: 4, mono: true, layout: "full" },
];

// D405：AMQP。headers 是对象（不是键值对数组），所以用 json 而不是 pairs。
const AMQP_FIELDS: ProtoField[] = [
  { key: "connection", label: "连接", kind: "text", testId: "amqp-connection", required: true,
    hint: "环境「AMQP 连接」里的 id", placeholder: "mq-prod", layout: "grid" },
  { key: "operation", label: "操作", kind: "select", testId: "amqp-operation",
    def: "publish", layout: "grid",
    options: [
      { value: "publish", label: "发布（publish）" },
      { value: "get", label: "取一条（get）" },
    ] },
  { key: "exchange", label: "交换机", kind: "text", testId: "amqp-exchange",
    hint: "留空 = 默认交换机（按 routing_key 直接投队列）", placeholder: "orders.ex", layout: "grid" },
  { key: "routing_key", label: "路由键", kind: "text", testId: "amqp-routing-key",
    hint: "默认交换机下填队列名；fanout 可留空", placeholder: "orders.created", layout: "grid" },
  { key: "queue", label: "队列", kind: "text", testId: "amqp-queue",
    hint: "get 必填；publish + declare 时用于建队列", placeholder: "orders", layout: "grid" },
  { key: "wait.timeout_ms", label: "等消息超时（ms）", kind: "number",
    testId: "amqp-wait-timeout", min: 1, def: 5000, layout: "grid" },
  { key: "declare.enabled", label: "声明拓扑", kind: "switch", testId: "amqp-declare-enabled",
    switchDefault: false, hint: "开着才会在 broker 上建交换机/队列并绑定", layout: "grid" },
  { key: "declare.exchange_type", label: "交换机类型", kind: "select",
    testId: "amqp-declare-type", def: "direct", layout: "grid",
    options: [{ value: "direct" }, { value: "fanout" }, { value: "topic" }, { value: "headers" }],
    showIf: (v) => Boolean(getPath(v, "declare.enabled")) },
  { key: "declare.bind", label: "绑定队列到交换机", kind: "switch", testId: "amqp-declare-bind",
    switchDefault: true, layout: "grid",
    showIf: (v) => Boolean(getPath(v, "declare.enabled")) && Boolean(v.exchange) },
  { key: "properties.content_type", label: "内容类型", kind: "text",
    testId: "amqp-content-type", def: "text/plain", placeholder: "text/plain", layout: "grid" },
  { key: "properties.correlation_id", label: "关联 id", kind: "text",
    testId: "amqp-correlation-id", placeholder: "req-1", layout: "grid" },
  { key: "properties.headers", label: "消息头（JSON 对象）", kind: "json",
    testId: "amqp-headers", hint: "字符串键值，如 {\"tenant\": \"t1\"}", rows: 3, layout: "full" },
  { key: "payload", label: "消息体", kind: "textarea", testId: "amqp-payload",
    hint: "支持 ${var}；本批只发 UTF-8 文本", rows: 4, mono: true, layout: "full" },
];

// D406：Dubbo。registry 收两种形态（dubbo://host:port 或环境连接 id）；parameter_types 是
// **java 类型名**（不是 JVM 描述符），用 csv；args 是 JSON **数组**，顺序与类型一一对应。
const DUBBO_FIELDS: ProtoField[] = [
  { key: "registry", label: "直连地址 / 连接", kind: "text", testId: "dubbo-registry",
    required: true, hint: "dubbo://host:port，或环境「Dubbo 连接」里的 id",
    placeholder: "dubbo://127.0.0.1:20880", layout: "full" },
  { key: "interface", label: "接口", kind: "text", testId: "dubbo-interface", required: true,
    hint: "Java 接口全名", placeholder: "com.example.DemoService", layout: "grid" },
  { key: "method", label: "方法", kind: "text", testId: "dubbo-method", required: true,
    placeholder: "sayHello", layout: "grid" },
  { key: "service_version", label: "服务版本", kind: "text", testId: "dubbo-service-version",
    hint: "留空 = 继承环境连接", placeholder: "1.0.0", layout: "grid" },
  { key: "group", label: "分组", kind: "text", testId: "dubbo-group",
    hint: "留空 = 继承环境连接", placeholder: "spike", layout: "grid" },
  { key: "serialization", label: "序列化", kind: "select", testId: "dubbo-serialization",
    def: "hessian2", layout: "grid",
    options: [{ value: "hessian2" }] },
  { key: "timeout_ms", label: "超时（ms）", kind: "number", testId: "dubbo-timeout",
    min: 1, def: 5000, layout: "grid" },
  { key: "parameter_types", label: "参数类型", kind: "csv", testId: "dubbo-parameter-types",
    hint: "Java 类型名，逗号分隔，如 java.lang.String, int（不是 JVM 描述符）",
    placeholder: "java.lang.String", layout: "full" },
  { key: "args", label: "参数（JSON 数组）", kind: "json", testId: "dubbo-args",
    jsonShape: "array", hint: "顺序与参数类型一一对应，如 [\"world\"]", rows: 4, layout: "full" },
  { key: "attachments", label: "附加信息（JSON 对象）", kind: "json", testId: "dubbo-attachments",
    hint: "字符串键值；path / interface / version / group 由客户端填，写了也不生效", rows: 3,
    layout: "full" },
];

/** 协议 → 字段表。加协议只加一行；未登记协议走「尚未开放编辑器」的既有提示。 */
const PROTO_FIELDS: Record<string, ProtoField[]> = {
  tcp: TCP_FIELDS,
  sql: SQL_FIELDS,
  websocket: WS_FIELDS,
  ssh: SSH_FIELDS,
  mqtt: MQTT_FIELDS,
  amqp: AMQP_FIELDS,
  dubbo: DUBBO_FIELDS,
};

export default function ProtocolRequestEditor({
  protocol, value, onChange, ro = false, testIdPrefix = "proto",
  assertions, onAssertionsChange,
}: {
  protocol: string;
  value: Raw;
  onChange: (next: Raw) => void;
  ro?: boolean;
  testIdPrefix?: string;
  /** 用例覆盖层：断言是用例行自己的，不放进请求对象；传了它就不读 value.assertions。 */
  assertions?: Assertion[];
  onAssertionsChange?: (rows: Assertion[]) => void;
}) {
  const rows = (assertions ?? (value.assertions as Assertion[] | undefined) ?? []) as Assertion[];
  // 点号路径写回：嵌套对象逐字段更新，不整对象替换（见 ProtoField.key 注释）
  const write = (k: string, v: unknown) => onChange(setPath(value, k, v));
  const setRows = (rs: Assertion[]) =>
    (onAssertionsChange ? onAssertionsChange(rs) : write("assertions", rs));

  const fields = PROTO_FIELDS[protocol];
  const visible = (fields ?? []).filter((f) => !f.showIf || f.showIf(value));
  const grid = visible.filter((f) => f.layout === "grid");
  const full = visible.filter((f) => f.layout === "full");

  return (
    <div className="tp-proto-editor" data-testid={testIdPrefix + "-editor"}>
      {!fields && <Alert type="info" showIcon message="该协议尚未开放编辑器" />}
      {fields && (
        <Space direction="vertical" size={12} style={{ width: "100%" }}>
          {grid.length > 0 && (
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
              {grid.map((f) => (
                <Field key={f.key} field={f} value={value} write={write} ro={ro}
                  prefix={testIdPrefix} />
              ))}
            </div>
          )}
          {full.map((f) => (
            <Field key={f.key} field={f} value={value} write={write} ro={ro}
              prefix={testIdPrefix} />
          ))}
        </Space>
      )}
      <div className="tp-field" style={{ marginTop: 12 }}>
        <div className="tp-field-label">断言</div>
        <AssertionEditor rows={rows} onChange={setRows} prefix={testIdPrefix} ro={ro} />
      </div>
    </div>
  );
}

function Field({ field: f, value, write, ro, prefix }: {
  field: ProtoField; value: Raw; write: (k: string, v: unknown) => void; ro: boolean; prefix: string;
}) {
  const id = prefix + "-" + f.testId;
  const v = getPath(value, f.key);
  const shell = (child: ReactNode) => (
    <EditorField label={f.label} required={f.required} hint={f.hint}>{child}</EditorField>
  );

  if (f.kind === "pairs") {
    const rows = Array.isArray(v) ? (v as Pair[]) : [];
    return shell(
      <PairTable rows={rows} ro={ro} idPrefix={id} kPh="头名" vPh="头值"
        kHint="如 Authorization" vHint="如 Bearer ${token}"
        onChange={(next) => write(f.key, next)} />,
    );
  }
  if (f.kind === "csv") {
    const list = Array.isArray(v) ? (v as unknown[]).map((x) => String(x)) : [];
    return shell(
      <Input data-testid={id} disabled={ro} value={list.join(", ")}
        placeholder={f.placeholder}
        onChange={(e) => write(f.key, splitCsv(e.target.value))} />,
    );
  }
  if (f.kind === "number") {
    // 缺省值参与显示与回填（既有口径：清空 number 写回默认值）
    const shown = typeof v === "number" ? v : (f.def as number | undefined) ?? null;
    return shell(
      <InputNumber data-testid={id} disabled={ro} min={f.min} max={f.max} style={{ width: "100%" }}
        value={shown}
        onChange={(next) => write(f.key, next ?? f.def)} />,
    );
  }
  if (f.kind === "select") {
    return shell(
      <Select data-testid={id} disabled={ro} style={{ width: "100%" }}
        value={String(v ?? f.def ?? "")} onChange={(next) => write(f.key, next)}
        options={f.options} />,
    );
  }
  if (f.kind === "switch") {
    const absent = f.switchDefault ?? false;
    const checked = v === undefined ? absent : Boolean(v);
    return shell(
      <Switch data-testid={id} disabled={ro} checked={checked}
        onChange={(next) => write(f.key, next)} />,
    );
  }
  if (f.kind === "textarea") {
    return shell(
      <Input.TextArea data-testid={id} disabled={ro} rows={f.rows ?? 4}
        className={f.mono ? "tp-mono" : undefined} value={String(v ?? "")}
        placeholder={f.placeholder}
        onChange={(e) => write(f.key, e.target.value)} />,
    );
  }
  if (f.kind === "json") {
    return shell(
      <JsonField id={id} rows={f.rows ?? 4} ro={ro} value={v} resetKey={prefix}
        allowArray={f.jsonShape === "array"}
        onChange={(parsed) => write(f.key, parsed)} />,
    );
  }
  return shell(
    <Input data-testid={id} disabled={ro} value={String(v ?? "")}
      placeholder={f.placeholder}
      onChange={(e) => write(f.key, e.target.value)} />,
  );
}

/** JSON 字段：键入期间只动本地文本，解析成功才回写；失败保留最后一次合法值。
 *  `allowArray` 为真时接受数组（dubbo 的 args），否则只收对象（SQL 参数 / 消息头）。 */
function JsonField({ id, rows, ro, value, resetKey, onChange, allowArray = false }: {
  id: string; rows: number; ro: boolean; value: unknown; resetKey: string;
  allowArray?: boolean;
  onChange: (parsed: never) => void;
}) {
  const empty = allowArray ? "[]" : "{}";
  const [text, setText] = useState(() => JSON.stringify(value ?? (allowArray ? [] : {}), null, 2));
  const [err, setErr] = useState<string | null>(null);
  // 只在协议/数据源外部变化时回填；用户键入的内容不被自己的 onChange 打断
  useEffect(() => {
    setText(JSON.stringify(value ?? (allowArray ? [] : {}), null, 2));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resetKey]);
  return (
    <>
      <Input.TextArea data-testid={id} disabled={ro} rows={rows} className="tp-mono"
        value={text}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          try {
            const parsed = JSON.parse(next || empty);
            if (allowArray) {
              if (!Array.isArray(parsed)) {
                setErr("参数必须是 JSON 数组，如 [\"a\", 1]");
                return;
              }
            } else if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
              setErr("参数必须是 JSON 对象");
              return;
            }
            setErr(null);
            onChange(parsed as never);
          } catch {
            setErr("不是合法 JSON");
          }
        }} />
      {err && <Typography.Text type="danger" className="tp-text-sm">{err}（保存时会用最后一次合法值）</Typography.Text>}
    </>
  );
}

/** 读点号路径；路径不存在返回 undefined（不抛）。 */
export function getPath(obj: Raw, path: string): unknown {
  const parts = path.split(".");
  let cur: unknown = obj;
  for (const p of parts) {
    if (cur === null || typeof cur !== "object") return undefined;
    cur = (cur as Raw)[p];
  }
  return cur;
}

/** 写点号路径：逐层浅拷贝，未涉及的键与同层兄弟键原样保留。 */
export function setPath(obj: Raw, path: string, value: unknown): Raw {
  const [head, ...rest] = path.split(".");
  if (rest.length === 0) return { ...obj, [head]: value };
  const child = obj[head];
  const base: Raw = child !== null && typeof child === "object" && !Array.isArray(child)
    ? (child as Raw) : {};
  return { ...obj, [head]: setPath(base, rest.join("."), value) };
}

/** 逗号分隔的字符串列表：去空白、丢空项（空输入 = 空数组，不是 [""]）。 */
function splitCsv(text: string): string[] {
  return text.split(",").map((x) => x.trim()).filter((x) => x !== "");
}
