// G09 轴配置面板（计划 5.1 / D10「说谎 UI」禁令）：
// 每一条控件都对应 report_def_schemas.py / datasets.py 里真实存在的能力——
// · 维度：后端 resolve_dims 一期只收 0 或 1 个 → 前端就是单选（可清空 = 0 轴），
//   绝不做多选拖拽那种"选了后端报错"的假能力；granularity 只有 time 维有（day/month，
//   选项直接读目录 catalog 的 granularities，不在前端抄死）；
// · 指标：目录 measures[] 全量下拉，≤8（ReportDefinitionIn.measures max_length=8），
//   超出即截断并明说，不悄悄丢；
// · 筛选：字段与 op 都只从目录 filters[].ops 来（现状只有 eq/in），值用文本/tags 输入
//   （目录没给候选值枚举——前端不编枚举）；条数 ≤20（schema max_length=20）；
// · 时间窗：InputNumber 1..366（ReportPreviewIn.days ge=1 le=366；定义里落成
//   {"field":"time","op":"days"} 伪条目，见 api/analysis.ts withDays）；
// · 图型：line|bar|pie|table 四档（schema chart_type pattern），多一个都不给。
// 后端没有的选项（数据标签、堆叠、配色…）这里一律没有——不是没做完，是后端不存在。
import { Button, Input, InputNumber, Radio, Select, Space, Typography } from "antd";
import { DeleteOutlined, PlusOutlined } from "../../ui/icons";
import { withDays, type CatalogDataset, type ReportChartType, type ReportDim, type ReportFilter } from "../../api/analysis";

/** 构建器轴配置草稿。filters 只装**用户筛选**（不含时间伪条目）；时间窗单独拿
 *  days，落库/预览时按各自端点的形状拼（preview 要拆开的 filters+days，
 *  create/update/data/export 要 withDays 的整包——两条形状在后端各有校验路径）。 */
export interface AxisDraft {
  dataset: string;
  /** null = 不分组（后端允许 0 维）。 */
  dim: ReportDim | null;
  measures: string[];
  filters: ReportFilter[];
  days: number;
  chartType: ReportChartType;
}

export const EMPTY_DRAFT: AxisDraft = {
  dataset: "", dim: null, measures: [], filters: [], days: 30, chartType: "line",
};

/** 后端 report_def_schemas 的真实上限（不是产品口径，抄自校验，改动要两头对）。 */
const MEASURE_MAX = 8;   // ReportDefinitionIn.measures max_length=8
const FILTER_MAX = 20;   // ReportDefinitionIn.filters max_length=20
const DAYS_MAX = 366;    // ReportPreviewIn.days le=366

const CHART_OPTIONS: Array<{ value: ReportChartType; label: string }> = [
  { value: "line", label: "折线" }, { value: "bar", label: "柱状" },
  { value: "pie", label: "饼" }, { value: "table", label: "表格" },
];

export default function AxisConfig({
  ds, draft, onChange, testId,
}: {
  ds: CatalogDataset | null;
  draft: AxisDraft;
  onChange: (next: AxisDraft) => void;
  testId: string;
}) {
  const dimOptions = (ds?.dimensions ?? []).map((d) => ({ value: d.key, label: d.label }));
  const timeDim = ds?.dimensions.find((d) => d.key === draft.dim?.field);
  const filterSpec = (key: string) => ds?.filters.find((f) => f.key === key);

  const patch = (p: Partial<AxisDraft>) => onChange({ ...draft, ...p });

  /** 时间窗伪条目不进 UI 行（住 days 控件），行编辑只碰用户筛选。 */
  const userFilters = draft.filters;

  return (
    <div data-testid={testId}>
      {/* size 用 antd 预设档（small=8，正对 --tp-gap-xs），CSS 变量传给不了数字型 prop。 */}
      <Space direction="vertical" size="small" style={{ width: "100%" }}>
        <div data-testid={testId + "-dim"}>
          <Typography.Text strong className="tp-text-md">分组维度（一期后端只支持 0 或 1 个）</Typography.Text>
          <div style={{ marginTop: "var(--tp-gap-xs)" }}>
            <Select
              allowClear placeholder="不分组" style={{ width: 200 }} data-testid={testId + "-dim-select"}
              value={draft.dim?.field} options={dimOptions} disabled={!ds}
              onChange={(v?: string) => patch({ dim: v ? { field: v } : null })} />
            {timeDim && draft.dim?.field === "time" ? (
              // 粒度只属于时间维；选项来自目录 granularities（datasets.py 给 day/month），
              // 前端不自己造第三种粒度。
              <Select
                style={{ width: 120, marginInlineStart: "var(--tp-gap-xs)" }}
                data-testid={testId + "-granularity"}
                value={draft.dim.granularity ?? "day"}
                options={(timeDim.granularities ?? ["day"]).map((g) => ({ value: g, label: g }))}
                onChange={(g: string) => patch({ dim: { field: "time", granularity: g } })} />
            ) : null}
          </div>
        </div>

        <div data-testid={testId + "-measures"}>
          <Typography.Text strong className="tp-text-md">指标（最多 {MEASURE_MAX} 个，后端上限）</Typography.Text>
          <div style={{ marginTop: "var(--tp-gap-xs)" }}>
            <Select
              mode="multiple" style={{ width: "100%" }} data-testid={testId + "-measures-select"}
              placeholder="选指标（率值会带分子/分母口径上屏）" disabled={!ds}
              value={draft.measures} options={(ds?.measures ?? []).map((m) => ({ value: m.key, label: m.label }))}
              onChange={(keys: string[]) => patch({ measures: keys.slice(0, MEASURE_MAX) })} />
            {draft.measures.length >= MEASURE_MAX ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid={testId + "-measures-capped"}>
                已到后端上限 {MEASURE_MAX} 个，再选会替换不了——先去掉一个
              </Typography.Text>
            ) : null}
          </div>
        </div>

        <div data-testid={testId + "-filters"}>
          <Typography.Text strong className="tp-text-md">
            筛选（最多 {FILTER_MAX} 条；字段与算子只来自目录）
          </Typography.Text>
          {userFilters.map((f, idx) => {
            const spec = filterSpec(f.field);
            const ops = spec?.ops ?? ["eq"];
            return (
              <Space key={idx} data-testid={`${testId}-filter-${idx}`} style={{ marginTop: "var(--tp-gap-xs)" }} wrap>
                <Select
                  style={{ width: 160 }} data-testid={`${testId}-filter-${idx}-field`}
                  value={f.field} disabled={!ds}
                  options={(ds?.filters ?? []).map((x) => ({ value: x.key, label: x.label }))}
                  onChange={(key: string) => {
                    const next = [...userFilters];
                    const s = filterSpec(key);
                    next[idx] = { field: key, op: s?.ops?.[0] ?? "eq" };
                    patch({ filters: next });
                  }} />
                <Select
                  style={{ width: 100 }} data-testid={`${testId}-filter-${idx}-op`}
                  value={f.op} options={ops.map((o) => ({ value: o, label: o }))}
                  onChange={(op: string) => {
                    const next = [...userFilters];
                    const { value: _v, values: _vs, ...rest } = next[idx];
                    next[idx] = { ...rest, op };
                    patch({ filters: next });
                  }} />
                {f.op === "in" ? (
                  // 目录没下发候选枚举 → tags 自由输入，前端不编造值域。
                  <Select
                    mode="tags" style={{ minWidth: 220 }} data-testid={`${testId}-filter-${idx}-values`}
                    placeholder="输入值后回车（可多个）"
                    value={(f.values ?? []).map(String)}
                    onChange={(vals: string[]) => {
                      const next = [...userFilters];
                      next[idx] = { field: f.field, op: "in", values: vals };
                      patch({ filters: next });
                    }} />
                ) : (
                  <Input
                    style={{ width: 220 }} data-testid={`${testId}-filter-${idx}-value`}
                    placeholder="值" value={f.value == null ? "" : String(f.value)}
                    onChange={(e) => {
                      const next = [...userFilters];
                      next[idx] = { field: f.field, op: "eq", value: e.target.value };
                      patch({ filters: next });
                    }} />
                )}
                <Button size="small" type="text" icon={<DeleteOutlined />}
                  data-testid={`${testId}-filter-${idx}-del`}
                  onClick={() => patch({ filters: userFilters.filter((_, i) => i !== idx) })} />
              </Space>
            );
          })}
          <div style={{ marginTop: "var(--tp-gap-xs)" }}>
            <Button size="small" icon={<PlusOutlined />} disabled={!ds || userFilters.length >= FILTER_MAX}
              data-testid={testId + "-filter-add"}
              onClick={() => {
                const first = ds?.filters[0];
                if (!first) return;
                patch({ filters: [...userFilters, { field: first.key, op: first.ops[0] ?? "eq" }] });
              }}>
              加一条筛选
            </Button>
          </div>
        </div>

        <Space data-testid={testId + "-days"} wrap>
          <Typography.Text strong className="tp-text-md">时间窗</Typography.Text>
          <InputNumber min={1} max={DAYS_MAX} value={draft.days} data-testid={testId + "-days-input"}
            onChange={(v) => patch({ days: Math.min(DAYS_MAX, Math.max(1, v ?? 30)) })} />
          <Typography.Text type="secondary" className="tp-text-sm">天（1–{DAYS_MAX}，后端界值）</Typography.Text>
        </Space>

        <div data-testid={testId + "-chart-type"}>
          <Typography.Text strong className="tp-text-md">图型</Typography.Text>
          <div style={{ marginTop: "var(--tp-gap-xs)" }}>
            <Radio.Group
              data-testid={testId + "-chart-type-group"}
              value={draft.chartType} optionType="button" options={CHART_OPTIONS}
              onChange={(e) => patch({ chartType: e.target.value as ReportChartType })} />
          </div>
        </div>
      </Space>
    </div>
  );
}

/** 落库 / 数据端点的 filters 形状（带时间伪条目）——导出与 create/update/data 用。 */
export const draftStoredFilters = (draft: AxisDraft): ReportFilter[] => withDays(draft.filters, draft.days);
