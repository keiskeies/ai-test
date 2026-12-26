// 响应契约编辑器（D400 的「响应内容」）：响应头 + 按状态码分条的响应示例。
//
// 这是**文档面**：执行层不读它，响应由被测服务决定。它回答的是「这个接口该返回什么」，
// 与 Mock 期望（mock_expectation，会被 mock 服务真读的那份可执行配置）不是一回事。
// 之所以值得单独做一个编辑器而不是「等 Mock 顺手覆盖」：写断言的人要看的是契约，
// 而不是去 Mock 配置里反推。
//
// 只在接口定义编辑器里出现——用例覆盖层没有 response 键（后端 CaseOverlay 没这字段），
// 在用例里画出来就是「填了、被丢掉、结果照报成功」。
//
// D862：对齐 MS 的「响应内容」三页签——响应头 / 响应体 / 状态码。字段一个没加：
//   · 响应头：全局响应头表 + 各状态码的额外响应头（原 ex.headers）；
//   · 响应体：按状态码编辑正文（原 ex.body，仍是一个字符串）；
//   · 状态码：状态码 / 说明 / 增删示例。
// MS 的「响应体」还带 form-data/json/xml… 类型单选与 JSON-SCHEMA 结构树，我方后端
// ResponseExample 只有 body 字符串、没有 schema / content_type 键，画了也存不下，故不画。
//
// D1040：MS 在响应体里给的是「模版 | 预览」两档——编辑正文，或只看渲染后的样子。
// 我们只能存正文，所以把这两档做成「编辑 / 预览」：预览只读，格式由正文内容**临时识别**
// （detectBodyFormat），不写进草稿、不新增字段、不改保存形状；识别结果只是一个只读提示，
// 用户不能改它，也就没有「改了却存不下」的假控件。
import { useState } from "react";
import { Button, Input, InputNumber, Select, Space, Tabs, Typography } from "antd";
import { DeleteOutlined, PlusOutlined } from "../ui/icons";
import { PairTable } from "./PairTable";
import { HTTP_STATUS_PRESETS } from "./req";
import type { Pair, ResponseDraft, ResponseExampleRow } from "./req";
import { detectBodyFormat, formatBodyText } from "./bodyView";

const EXAMPLE_LIMIT = 20;

/** 正文识别结果的只读称呼：detectBodyFormat 只会给出这四档（图片/表格是调试面板的呈现档）。 */
const BODY_KIND_LABEL: Record<string, string> = { json: "JSON", xml: "XML", html: "HTML", text: "纯文本" };
/** 预览块的限高：正文可能很长，超过就内部滚动，不把整个弹窗撑高（同 DebugPanel 的限高约定）。 */
const PREVIEW_MAX_HEIGHT = 220;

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
  // MS 响应内容默认落在「响应头」（截图为证）；三格切换只影响看哪段，不改数据。
  const [tab, setTab] = useState<string>("headers");
  /** 响应体各例当前是「编辑」还是「预览」；缺省编辑。只是本地视图状态，不进草稿。 */
  const [previewOnly, setPreviewOnly] = useState<number[]>([]);
  const patch = (p: Partial<ResponseDraft>) => onChange?.({ ...value, ...p });
  const setExample = (i: number, p: Partial<ResponseExampleRow>) =>
    patch({ examples: value.examples.map((e, j) => (j === i ? { ...e, ...p } : e)) });

  const headerTab = (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <PairTable idPrefix={prefix + "-header"} kPh="头名" vPh="示例值"
        kHint="如 Content-Type" vHint="如 application/json"
        emptyText={<span className="tp-text-secondary">没有声明响应头</span>}
        rows={value.headers} ro={readOnly}
        onChange={(v: Pair[]) => patch({ headers: v })} />
      {value.examples.length > 0 && (
        <div>
          <div className="tp-field-label">按状态码的额外响应头</div>
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            {value.examples.map((ex, i) => (
              <div key={i}>
                <div className="tp-text-sm tp-text-secondary">状态码 {ex.status}</div>
                <PairTable idPrefix={prefix + "-exheader-" + i} kPh="头名" vPh="示例值"
                  emptyText={<span className="tp-text-secondary">该状态码没有额外的头</span>}
                  rows={ex.headers} ro={readOnly}
                  onChange={(v: Pair[]) => setExample(i, { headers: v })} />
              </div>
            ))}
          </Space>
        </div>
      )}
    </div>
  );

  const bodyTab = value.examples.length === 0 ? (
    <Typography.Text type="secondary" className="tp-text-sm">
      还没有示例。先去「状态码」页签加一条，再回来写这个状态码的响应正文。
    </Typography.Text>
  ) : (
    <Space direction="vertical" style={{ width: "100%" }} size={12}>
      {value.examples.map((ex, i) => {
        const hasBody = ex.body.trim() !== "";
        const kind = detectBodyFormat(ex.body);
        const preview = previewOnly.includes(i);
        const togglePreview = () => setPreviewOnly((cur) =>
          cur.includes(i) ? cur.filter((n) => n !== i) : [...cur, i]);
        return (
          <div key={i} data-testid={prefix + "-body-block-" + i}>
            <div className="tp-resp-example__bar">
              <div className="tp-field-label" style={{ margin: 0 }}>状态码 {ex.status} 的响应正文</div>
              {hasBody && (
                <span className="tp-text-sm tp-text-secondary" data-testid={prefix + "-example-body-kind-" + i}>
                  {"按正文识别为 " + (BODY_KIND_LABEL[kind] ?? "纯文本")}
                </span>
              )}
              {hasBody && (
                <Button size="small" type="link" data-testid={prefix + "-example-body-preview-toggle-" + i}
                  onClick={togglePreview}>{preview ? "回到编辑" : "预览"}</Button>
              )}
            </div>
            {preview ? (
              <pre data-testid={prefix + "-example-body-preview-" + i} className="tp-resp-preview"
                style={{ maxHeight: PREVIEW_MAX_HEIGHT }}>{formatBodyText(ex.body, "auto")}</pre>
            ) : (
              <Input.TextArea data-testid={prefix + "-example-body-" + i} rows={4} value={ex.body}
                disabled={readOnly} placeholder="响应正文示例（JSON / XML / 纯文本原样粘贴）"
                onChange={(e) => setExample(i, { body: e.target.value })} />
            )}
            {preview && !hasBody && (
              <Typography.Text type="secondary" className="tp-text-sm">还没有正文可预览。</Typography.Text>
            )}
          </div>
        );
      })}
    </Space>
  );

  const statusTab = (
    <div>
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
  );

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <Typography.Text type="secondary" className="tp-text-sm">
        响应契约是文档：调试与执行不读它，断言校验的是服务端的真实返回。写在这里是为了让人
        知道「这个状态码意味着什么」，以及照着它写断言。
      </Typography.Text>
      <Tabs size="small" className="tp-resp-tabs" activeKey={tab} onChange={setTab}
        items={[
          { key: "headers", label: "响应头", children: headerTab },
          { key: "body", label: "响应体", children: bodyTab },
          { key: "status", label: "状态码", children: statusTab },
        ]} />
    </div>
  );
}
