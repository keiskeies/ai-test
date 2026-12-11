// 响应契约编辑器（D400 的「响应内容」）：响应头 + 按状态码分条的响应示例。
//
// 这是**文档面**：执行层不读它，响应由被测服务决定。它回答的是「这个接口该返回什么」，
// 与 Mock 期望（mock_expectation，会被 mock 服务真读的那份可执行配置）不是一回事。
// 之所以值得单独做一个编辑器而不是「等 Mock 顺手覆盖」：写断言的人要看的是契约，
// 而不是去 Mock 配置里反推。
//
// 只在接口定义编辑器里出现——用例覆盖层没有 response 键（后端 CaseOverlay 没这字段），
// 在用例里画出来就是「填了、被丢掉、结果照报成功」。
import { Button, Input, InputNumber, Select, Space, Typography } from "antd";
import { DeleteOutlined, PlusOutlined } from "../ui/icons";
import { PairTable } from "./PairTable";
import { HTTP_STATUS_PRESETS } from "./req";
import type { Pair, ResponseDraft, ResponseExampleRow } from "./req";

const EXAMPLE_LIMIT = 20;

function newExample(): ResponseExampleRow {
  return { status: 200, headers: [], body: "", description: "" };
}

/**
 * 把状态码输入夹回合法区间：非法值不进 draft，免得存的时候才知道错了。
 * 清空 = 回到 200，而不是夹到下限 100——100 是「继续」这个几乎没人契约的状态，
 * 用户抹掉数字想要的是「重来一条正常的」，不是「变成 1xx」。
 */
export const clampStatus = (v: number | string | null): number => {
  if (v === null || v === "") return 200;
  const n = Number(v);
  if (!Number.isFinite(n)) return 200;
  return Math.min(599, Math.max(100, Math.trunc(n)));
};

export default function ResponseEditor({ value, onChange, readOnly, prefix = "resp" }: {
  value: ResponseDraft;
  onChange?: (v: ResponseDraft) => void;
  readOnly?: boolean;
  prefix?: string;
}) {
  const patch = (p: Partial<ResponseDraft>) => onChange?.({ ...value, ...p });
  const setExample = (i: number, p: Partial<ResponseExampleRow>) =>
    patch({ examples: value.examples.map((e, j) => (j === i ? { ...e, ...p } : e)) });

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Typography.Text type="secondary" className="tp-text-sm">
        响应契约是文档：调试与执行不读它，断言校验的是服务端的真实返回。写在这里是为了让人
        知道「这个状态码意味着什么」，以及照着它写断言。
      </Typography.Text>

      <div>
        <div className="tp-field-label">响应头</div>
        <PairTable idPrefix={prefix + "-header"} kPh="头名" vPh="示例值"
          kHint="如 Content-Type" vHint="如 application/json"
          emptyText={<span className="tp-text-secondary">没有声明响应头</span>}
          rows={value.headers} ro={readOnly}
          onChange={(v: Pair[]) => patch({ headers: v })} />
      </div>

      <div>
        <div className="tp-field-label">响应示例</div>
        {value.examples.length === 0 && (
          <Typography.Text type="secondary" className="tp-text-sm">
            还没有示例。按状态码各写一条，正文放一份真实返回的裁剪版。
          </Typography.Text>
        )}
        <Space direction="vertical" style={{ width: "100%" }} size={8}>
          {value.examples.map((ex, i) => (
            <div key={i} className="tp-resp-example" data-testid={prefix + "-example-" + i}>
              <div className="tp-resp-example__bar">
                <InputNumber data-testid={prefix + "-status-" + i} size="small" style={{ width: 110 }}
                  min={100} max={599} value={ex.status} disabled={readOnly} addonBefore="状态码"
                  onChange={(v) => setExample(i, { status: clampStatus(v) })} />
                <Select size="small" style={{ width: 96 }} value={undefined} disabled={readOnly}
                  placeholder="常用"
                  options={HTTP_STATUS_PRESETS.map((s) => ({ value: s, label: String(s) }))}
                  onChange={(s) => setExample(i, { status: s })} />
                <Input data-testid={prefix + "-example-desc-" + i} size="small" style={{ flex: "1 1 160px", minWidth: 120 }}
                  maxLength={500} value={ex.description} disabled={readOnly}
                  placeholder="这个状态码说明什么，如：订单不存在"
                  onChange={(e) => setExample(i, { description: e.target.value })} />
                {!readOnly && (
                  <Button size="small" type="text" danger icon={<DeleteOutlined />}
                    aria-label={"删示例" + i}
                    onClick={() => patch({ examples: value.examples.filter((_, j) => j !== i) })} />
                )}
              </div>
              <PairTable idPrefix={prefix + "-exheader-" + i} kPh="头名" vPh="示例值"
                emptyText={<span className="tp-text-secondary">该状态码没有额外的头</span>}
                rows={ex.headers} ro={readOnly}
                onChange={(v: Pair[]) => setExample(i, { headers: v })} />
              <Input.TextArea data-testid={prefix + "-example-body-" + i} rows={4} value={ex.body}
                disabled={readOnly} placeholder="响应正文示例（JSON / XML / 纯文本原样粘贴）"
                onChange={(e) => setExample(i, { body: e.target.value })} />
            </div>
          ))}
        </Space>
        {!readOnly && (
          <Button size="small" type="text" icon={<PlusOutlined />} style={{ paddingInline: 4, marginTop: 8 }}
            disabled={value.examples.length >= EXAMPLE_LIMIT}
            data-testid={prefix + "-add"}
            onClick={() => patch({ examples: [...value.examples, newExample()] })}>
            添加响应示例
          </Button>
        )}
      </div>
    </div>
  );
}
