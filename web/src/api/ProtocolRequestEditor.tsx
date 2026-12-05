// D399：TCP / SQL 请求编辑器（HTTP 仍用 RequestEditor.tsx，一行不改）。
// 字段名与后端 protocol_schemas.TcpRequest / SqlRequest 逐字一致——执行器共用同一份语义，
// 避免「界面叫 A、执行叫 B」。断言行编辑器复用 AssertionEditor（唯一实现点）。
import { useEffect, useState } from "react";
import { Alert, Input, InputNumber, Select, Space, Switch, Typography } from "antd";
import EditorField from "../ui/EditorField";
import AssertionEditor from "./AssertionEditor";
import type { Assertion } from "./req";

type Raw = Record<string, unknown>;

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
  const write = (k: string, v: unknown) => onChange({ ...value, [k]: v });
  const setRows = (rs: Assertion[]) =>
    (onAssertionsChange ? onAssertionsChange(rs) : write("assertions", rs));

  return (
    <div className="tp-proto-editor" data-testid={testIdPrefix + "-editor"}>
      {protocol === "tcp" && (
        <TcpFields value={value} write={write} ro={ro} prefix={testIdPrefix} />
      )}
      {protocol === "sql" && (
        <SqlFields value={value} write={write} ro={ro} prefix={testIdPrefix} />
      )}
      {protocol !== "tcp" && protocol !== "sql" && (
        <Alert type="info" showIcon message="该协议尚未开放编辑器" />
      )}
      <div className="tp-field" style={{ marginTop: 12 }}>
        <div className="tp-field-label">断言</div>
        <AssertionEditor rows={rows} onChange={setRows} prefix={testIdPrefix} ro={ro} />
      </div>
    </div>
  );
}

function TcpFields({ value, write, ro, prefix }: {
  value: Raw; write: (k: string, v: unknown) => void; ro: boolean; prefix: string;
}) {
  const readMode = String(value.read_mode ?? "one");
  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <EditorField label="主机" required>
          <Input data-testid={prefix + "-tcp-host"} disabled={ro} value={String(value.host ?? "")}
            placeholder="127.0.0.1 或 ${host}"
            onChange={(e) => write("host", e.target.value)} />
        </EditorField>
        <EditorField label="端口" required hint="支持 ${var}">
          <Input data-testid={prefix + "-tcp-port"} disabled={ro} value={String(value.port ?? "")}
            placeholder="9000" onChange={(e) => write("port", e.target.value)} />
        </EditorField>
        <EditorField label="编码">
          <Select data-testid={prefix + "-tcp-encoding"} disabled={ro} style={{ width: "100%" }}
            value={String(value.encoding ?? "utf-8")} onChange={(v) => write("encoding", v)}
            options={[{ value: "utf-8" }, { value: "hex" }, { value: "base64" }]} />
        </EditorField>
        <EditorField label="读取方式">
          <Select data-testid={prefix + "-tcp-read-mode"} disabled={ro} style={{ width: "100%" }}
            value={readMode} onChange={(v) => write("read_mode", v)}
            options={[
              { value: "one", label: "读一次（one）" },
              { value: "until_close", label: "读到对端关闭（until_close）" },
              { value: "bytes", label: "按字节数（bytes）" },
            ]} />
        </EditorField>
        {readMode === "bytes" && (
          <EditorField label="读取字节数" required>
            <InputNumber data-testid={prefix + "-tcp-read-bytes"} disabled={ro} min={1}
              style={{ width: "100%" }} value={(value.read_bytes as number | null) ?? null}
              onChange={(v) => write("read_bytes", v ?? undefined)} />
          </EditorField>
        )}
        <EditorField label="最大字节数">
          <InputNumber data-testid={prefix + "-tcp-max-bytes"} disabled={ro} min={1}
            style={{ width: "100%" }} value={(value.max_bytes as number | null) ?? 65536}
            onChange={(v) => write("max_bytes", v ?? 65536)} />
        </EditorField>
        <EditorField label="连接超时（ms）">
          <InputNumber data-testid={prefix + "-tcp-connect-timeout"} disabled={ro} min={1}
            style={{ width: "100%" }} value={(value.connect_timeout_ms as number | null) ?? 5000}
            onChange={(v) => write("connect_timeout_ms", v ?? 5000)} />
        </EditorField>
        <EditorField label="读取超时（ms）">
          <InputNumber data-testid={prefix + "-tcp-read-timeout"} disabled={ro} min={1}
            style={{ width: "100%" }} value={(value.read_timeout_ms as number | null) ?? 5000}
            onChange={(v) => write("read_timeout_ms", v ?? 5000)} />
        </EditorField>
      </div>
      <EditorField label="发送内容" required hint="支持 ${var}；hex/base64 编码时按对应格式填写">
        <Input.TextArea data-testid={prefix + "-tcp-payload"} disabled={ro} rows={4}
          className="tp-mono" value={String(value.payload ?? "")}
          placeholder="PING&#10;"
          onChange={(e) => write("payload", e.target.value)} />
      </EditorField>
    </Space>
  );
}

function SqlFields({ value, write, ro, prefix }: {
  value: Raw; write: (k: string, v: unknown) => void; ro: boolean; prefix: string;
}) {
  const [paramsText, setParamsText] = useState(() => JSON.stringify(value.params ?? {}, null, 2));
  const [paramsErr, setParamsErr] = useState<string | null>(null);
  // 只在协议/数据源外部变化时回填；用户键入的内容不被自己的 onChange 打断
  useEffect(() => {
    setParamsText(JSON.stringify(value.params ?? {}, null, 2));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prefix]);
  return (
    <Space direction="vertical" size={12} style={{ width: "100%" }}>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <EditorField label="数据源" required hint="环境「数据库配置」里的 id">
          <Input data-testid={prefix + "-sql-data-source"} disabled={ro}
            value={String(value.data_source ?? "")} placeholder="main"
            onChange={(e) => write("data_source", e.target.value)} />
        </EditorField>
        <EditorField label="最大行数">
          <InputNumber data-testid={prefix + "-sql-max-rows"} disabled={ro} min={1}
            style={{ width: "100%" }} value={(value.max_rows as number | null) ?? 1000}
            onChange={(v) => write("max_rows", v ?? 1000)} />
        </EditorField>
        <EditorField label="超时（ms）">
          <InputNumber data-testid={prefix + "-sql-timeout"} disabled={ro} min={1}
            style={{ width: "100%" }} value={(value.timeout_ms as number | null) ?? 10000}
            onChange={(v) => write("timeout_ms", v ?? 10000)} />
        </EditorField>
        <EditorField label="允许写入（commit）">
          <Switch data-testid={prefix + "-sql-commit"} disabled={ro}
            checked={value.commit !== false}
            onChange={(v) => write("commit", v)} />
        </EditorField>
      </div>
      <EditorField label="SQL" required hint="只执行第一条语句；参数用 :name 绑定">
        <Input.TextArea data-testid={prefix + "-sql-text"} disabled={ro} rows={6}
          className="tp-mono" value={String(value.sql ?? "")}
          placeholder="SELECT * FROM orders WHERE id = :id"
          onChange={(e) => write("sql", e.target.value)} />
      </EditorField>
      <EditorField label="参数（JSON 对象）" hint="命名参数，如 {&quot;id&quot;: 1}">
        <Input.TextArea data-testid={prefix + "-sql-params"} disabled={ro} rows={4}
          className="tp-mono" value={paramsText}
          onChange={(e) => {
            const text = e.target.value;
            setParamsText(text);
            try {
              const parsed = JSON.parse(text || "{}");
              if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
                setParamsErr("参数必须是 JSON 对象");
                return;
              }
              setParamsErr(null);
              write("params", parsed);
            } catch {
              setParamsErr("不是合法 JSON");
            }
          }} />
        {paramsErr && <Typography.Text type="danger" className="tp-text-sm">{paramsErr}（保存时会用最后一次合法值）</Typography.Text>}
      </EditorField>
    </Space>
  );
}
