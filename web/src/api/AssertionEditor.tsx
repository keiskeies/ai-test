// 断言行编辑器的唯一实现点（D397 从 RequestEditor 抽出）：请求编辑器、环境「全局断言」
// 共用同一套行形状与 testid 口径。为什么必须只留一处：断言行有 type/path/expected/
// timeout_ms/code/enabled/comparator 七个键，切类型要清载荷、排序即语义——两处各写一遍，
// 下次加一种断言类型必然只改到一处（PropsPanel 曾自抄一份，见 assertionTypes.contract）。
import { lazy, Suspense } from "react";
import { Button, Input, InputNumber, Select, Space, Spin, Switch, Tooltip } from "antd";
import { ArrowDownOutlined, ArrowUpOutlined, DeleteOutlined, PlusOutlined } from "../ui/icons";
import { ASSERT_COMPARATORS, ASSERT_TYPES } from "./req";
import type { Assertion } from "./req";

const CodeEditor = lazy(() => import("../components/CodeEditor"));
const editorFallback = <Spin style={{ display: "block", padding: 24 }} />;

function swap<T>(xs: T[], i: number, j: number): T[] {
  const next = [...xs];
  [next[i], next[j]] = [next[j], next[i]];
  return next;
}

/** 受控行列表：行数据在外层（请求 draft.assertions / 环境 draft.assertions），这里只做表单转换。 */
export default function AssertionEditor({ rows, onChange, prefix, ro = false }: {
  rows: Assertion[];
  onChange: (rows: Assertion[]) => void;
  /** testid 前缀：请求编辑器 = testIdPrefix，环境面板 = "env-global-assert" */
  prefix: string;
  ro?: boolean;
}) {
  const write = (i: number, patch: Partial<Assertion>) =>
    onChange(rows.map((a, j) => (j === i ? { ...a, ...patch } : a)));
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
      {rows.map((a, i) => (
        <Space key={i} data-testid={prefix + "-assert-row"} wrap>
          <Select data-testid={prefix + "-assert-type-" + i} style={{ width: 150 }} value={a.type}
            disabled={ro}
            options={ASSERT_TYPES.map((t) => ({ value: t.value, label: t.label }))}
            // 切类型 = 换语义：上一类型的载荷键（path/expected/timeout_ms/code）一律归零，
            // 否则旧 code 会跟着 status_code 存进请求，执行人看见却永不执行。
            onChange={(t) => write(i, { type: t, path: null, expected: null, timeout_ms: null, code: null, comparator: null })} />
          {a.type === "json_path_equals" && (
            <Select data-testid={prefix + "-assert-comparator-" + i} style={{ width: 120 }}
              value={a.comparator ?? "equals"} disabled={ro}
              options={ASSERT_COMPARATORS}
              // equals 是缺省：选回等于时写 null（pruneNull / exclude_none 后与老数据同形）
              onChange={(c) => write(i, { comparator: c === "equals" ? null : c })} />
          )}
          {(a.type === "json_path_equals" || a.type === "regex" || a.type === "xpath") && (
            <Input data-testid={prefix + "-assert-path-" + i} style={{ width: 180 }}
              placeholder={a.type === "xpath" ? "XPath，如 //order/@id"
                : a.type === "regex" ? "JSONPath（可选，先取字段再匹配）" : "JSONPath，如 $.status"}
              value={a.path ?? ""} disabled={ro}
              onChange={(e) => write(i, { path: e.target.value })} />
          )}
          {a.type === "script" && (
            <div data-testid={prefix + "-assert-code-" + i} style={{ width: 520 }}>
              <Suspense fallback={editorFallback}>
                <CodeEditor height={152} language="python"
                  readOnly={ro} value={a.code ?? ""}
                  onChange={(v) => write(i, { code: v })} />
              </Suspense>
            </div>
          )}
          {(a.type === "response_time_lt" || a.type === "script") ? (
            // timeout_ms 一键两用：response_time_lt 是延迟阈值，script 是单条沙箱时限（§8.5）。
            // 留空落真 null（禁 0：0 对 response_time_lt 是恒假阈值，对 script 是假的默认回落）。
            <InputNumber data-testid={prefix + "-assert-timeout-" + i} style={{ width: 140 }} min={1}
              placeholder="毫秒" value={a.timeout_ms ?? null} disabled={ro}
              addonAfter="ms" onChange={(v) => write(i, { timeout_ms: v == null ? null : Number(v) })} />
          ) : (
            <Input data-testid={prefix + "-assert-expected-" + i} style={{ width: 200 }}
              placeholder={a.type === "regex" ? "正则，如 ^tk$" : "期望值"}
              value={String(a.expected ?? "")} disabled={ro}
              onChange={(e) => {
                const raw = e.target.value;
                const num = a.type === "status_code" && raw !== "" && /^\d+$/.test(raw);
                write(i, { expected: num ? Number(raw) : raw });
              }} />
          )}
          {/* D78 启用开关：关掉的行后端不执行、不产结果行（缺省 = 启用，老数据照旧）。 */}
          <Tooltip title="停用后这条断言不参与执行，报告里也不出现">
            <Switch size="small" data-testid={prefix + "-assert-enabled-" + i}
              checked={a.enabled !== false} disabled={ro}
              checkedChildren="启用" unCheckedChildren="停用"
              onChange={(v) => write(i, { enabled: v })} />
          </Tooltip>
          {/* D78 排序：上移/下移改数组顺序；后端按数组顺序求值，顺序即语义。 */}
          {!ro && (
            <>
              <Button size="small" type="text" icon={<ArrowUpOutlined />}
                data-testid={prefix + "-assert-up-" + i} aria-label={"上移断言" + i}
                disabled={i === 0} onClick={() => onChange(swap(rows, i, i - 1))} />
              <Button size="small" type="text" icon={<ArrowDownOutlined />}
                data-testid={prefix + "-assert-down-" + i} aria-label={"下移断言" + i}
                disabled={i === rows.length - 1} onClick={() => onChange(swap(rows, i, i + 1))} />
            </>
          )}
          {!ro && (
            <Button size="small" type="text" danger icon={<DeleteOutlined />}
              aria-label={"删断言" + i} onClick={() => onChange(rows.filter((_, j) => j !== i))} />
          )}
        </Space>
      ))}
      {!ro && (
        <Button size="small" type="dashed" block icon={<PlusOutlined />}
          data-testid={prefix + "-assert-add"}
          onClick={() => onChange([...rows, { type: "status_code", expected: 200 }])}>
          添加断言
        </Button>
      )}
    </div>
  );
}
