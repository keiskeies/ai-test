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

/** 空行：新增时来源显式写出来（而不是留 undefined 让下拉显示空白）。 */
export function emptyExtractorRow(): ExtractorRow {
  return { var: "", from: "last_response", expr: "" };
}

/** 提交前清洗：丢掉没填变量名的空行，`expr` 一律落成字符串（后端 stringify 前不想再猜类型）。 */
export function cleanExtractors(rows: ExtractorRow[]): ExtractorRow[] {
  return rows
    .filter((r) => String(r.var ?? "").trim() !== "")
    .map((r) => ({ var: String(r.var), from: r.from ?? "last_response", expr: String(r.expr ?? "") }));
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
    onChange(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={8}>
      {rows.map((r, i) => {
        // 缺省=响应体：界面上要显出真实生效值，留空白会让人以为「没选所以不生效」
        const from = r.from || "last_response";
        return (
          <Space key={i} data-testid={prefix + "-" + i} wrap>
            <Input data-testid={prefix + "-var-" + i} placeholder="变量名" value={r.var ?? ""}
              style={{ width: 110 }} disabled={ro}
              onChange={(e) => write(i, { var: e.target.value })} />
            <Select data-testid={prefix + "-from-" + i} style={{ width: 150 }} disabled={ro}
              value={from} options={EXTRACT_SOURCES}
              onChange={(v) => write(i, { from: v })} />
            <Input data-testid={prefix + "-expr-" + i} placeholder={EXPR_HINT[from] ?? EXPR_HINT.last_response}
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
