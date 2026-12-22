// 提取器行编辑器的**唯一实现点**（D356）。
// 为什么单独成文件：这条行形状有两只手要画它——场景的 extract 步骤（scene/PropsPanel）
// 与接口用例的提取器页签（api/RequestEditor）。本仓在断言行上栽过两次同一跤
// （PropsPanel 曾自抄一份行形状 + 一份类型表，见 PropsPanel.tsx:770 的注释），
// 提取器这条也一样：两处各写一遍，下次加一类来源（cookie/url）必然只改到一处。
//
// 词表不在这里定义：下拉直接吃 req.ts 的 EXTRACT_SOURCES，那份表与后端
// app/shared/extract.py 由 extractSources.contract.test.ts 钉死同源。这里再抄一份
// 选项就是给那份契约留一个「前端有两处、只钉了一处」的洞。
import { Button, Input, Select, Space } from "antd";
import { DeleteOutlined, PlusOutlined } from "../ui/icons";
import { EXTRACT_SOURCES } from "./req";
import { EXTRACT_EXPR_TYPES } from "./req";
import type { ExtractorRow } from "./req";

/**
 * `expr` 的含义随来源变，所以占位符也跟着变：写成 JSONPath 的样例却在选「响应头」时
 * 让人填 `$.x-id`，是提取失败报在第三步的那种坑（后端 from="header" 时 expr 就是头名）。
 */
const EXPR_HINT: Record<string, string> = {
  last_response: "JSONPath，如 $.data.id",
  header: "响应头名，如 X-Trace-Id",
  status: "状态码来源不需要表达式",
};

// D540：响应体来源下还要按表达式类型换提示——正则却给 JSONPath 样例，和上面同一个病。
const EXPR_TYPE_HINT: Record<string, string> = {
  jsonpath: EXPR_HINT.last_response,
  regex: "正则，如 token=(\\w+)",
  xpath: "XPath，如 //order/@id",
};

/** 空行：新增时来源显式写出来（而不是留 undefined 让下拉显示空白）。 */
export function emptyExtractorRow(): ExtractorRow {
  return { var: "", from: "last_response", expr: "" };
}

/** 提交前清洗：丢掉没填变量名的空行，`expr` 一律落成字符串（后端 stringify 前不想再猜类型）。 */
export function cleanExtractors(rows: ExtractorRow[]): ExtractorRow[] {
  return rows
    .filter((r) => String(r.var ?? "").trim() !== "")
    .map((r) => {
      const row: ExtractorRow = { var: String(r.var), from: r.from ?? "last_response",
        expr: String(r.expr ?? "") };
      // 缺省 jsonpath 不落这个键：老数据的行形状逐字不变。
      if ((r.from ?? "last_response") === "last_response" && r.expr_type && r.expr_type !== "jsonpath") {
        row.expr_type = r.expr_type;
      }
      return row;
    });
}

/**
 * 受控的行列表编辑器：行数据在外层状态里（场景 = node.config.rules，用例 = 抽屉 draft 的
 * extractors 段），本文件只做表单转换，不写 store、不发请求。
 *
 * `onChange` 拿到的行数组**不会多出别的键**（{...原行, ...改动}）：场景侧的既有测试按
 * 逐字对象相等断言 `config.rules`，多塞一个 `enabled` 或 `id` 就是让画布脏一遍。
 */
export default function ExtractorListEditor({ rows, onChange, prefix, addLabel, ro = false }: {
  rows: ExtractorRow[];
  onChange: (rows: ExtractorRow[]) => void;
  /** 行 testid 前缀：同屏可能并存两张提取表，`prop-rule` / `case-extract` 各占一档 */
  prefix: string;
  addLabel?: string;
  /** 只读门一并管三样：变量名/来源/表达式输入框 + 删行 + 加行钮（一处判定，别在调用点各拦一遍） */
  ro?: boolean;
}) {
  const write = (i: number, patch: Partial<ExtractorRow>) =>
    onChange(rows.map((r, j) => {
      if (j !== i) return r;
      const next = { ...r, ...patch };
      // 选回缺省的 JSONPath 就把键删掉（undefined 的键仍计入 Object.keys，测试按三键逐字比）。
      if (next.expr_type == null || next.expr_type === "jsonpath") delete next.expr_type;
      return next;
    }));
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      {rows.map((r, i) => {
        // 缺省=响应体：界面上要显出真实生效值，留空白会让人以为「没选所以不生效」
        const from = r.from || "last_response";
        const exprType = r.expr_type || "jsonpath";
        return (
          <Space key={i} data-testid={prefix + "-" + i} wrap>
            <Input data-testid={prefix + "-var-" + i} placeholder="变量名" value={r.var ?? ""}
              style={{ width: 110 }} disabled={ro}
              onChange={(e) => write(i, { var: e.target.value })} />
            <Select data-testid={prefix + "-from-" + i} style={{ width: 150 }} disabled={ro}
              value={from} options={EXTRACT_SOURCES}
              onChange={(v) => write(i, { from: v })} />
            {from === "last_response" && (
              <Select data-testid={prefix + "-expr-type-" + i} style={{ width: 110 }} disabled={ro}
                aria-label="表达式类型" value={exprType} options={EXTRACT_EXPR_TYPES}
                onChange={(v) => write(i, { expr_type: v })} />
            )}
            <Input data-testid={prefix + "-expr-" + i}
              placeholder={from === "last_response"
                ? EXPR_TYPE_HINT[exprType] ?? EXPR_HINT.last_response
                : EXPR_HINT[from] ?? EXPR_HINT.last_response}
              value={typeof r.expr === "string" ? r.expr : r.expr == null ? "" : String(r.expr)}
              style={{ width: 160 }} disabled={ro || from === "status"}
              onChange={(e) => write(i, { expr: e.target.value })} />
            {!ro && (
              <Button size="small" danger type="text" icon={<DeleteOutlined />}
                aria-label={"删提取规则" + i}
                onClick={() => onChange(rows.filter((_, j) => j !== i))} />
            )}
          </Space>
        );
      })}
      {!ro && (
        <Button size="small" icon={<PlusOutlined />} data-testid={prefix + "-add"}
          onClick={() => onChange([...rows, emptyExtractorRow()])}>
          {addLabel ?? "加提取规则"}
        </Button>
      )}
    </Space>
  );
}
