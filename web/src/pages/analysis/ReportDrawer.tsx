// G09 报表构建器抽屉（计划 5.1/5.2）：选数据集 → 轴配置 → 预览 → 存档 / 导出 CSV。
//
// 形状纪律（report_definition_services.py 两条校验路径不是一条）：
// · 预览端点把 payload.filters **直接**喂白名单校验（不拆时间伪条目），所以预览发
//   「纯用户 filters + days 标量」；
// · create/update/data/export 先 _split_days 再校验，所以落库与导出用 withDays 整包。
// 这两种形状都由 api/analysis.ts 的类型钉住，这里只是各自用对。
//
// 权限：编辑位 analysis:update（后端 owner/管理员双保险，前端 is_mine 只是少画按钮）；
// 预览/导出是 analysis:read。缺内容位时预览降级 200+note（note 上屏），导出直接 403
// （client.ts 自动 toast），这里不装成功。
import { lazy, Suspense, useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Button, Input, Select, Space, Spin, Typography, message } from "antd";
import DrawerShell from "../../ui/DrawerShell";
import EmptyState from "../../ui/EmptyState";
import { DownloadOutlined, ReloadOutlined, SaveOutlined } from "../../ui/icons";
import { downloadBlob } from "../../api/ImportWizard";
import {
  analysisApi, pickDays,
  type CatalogDataset, type ReportDataOut, type ReportDefinitionItem,
} from "../../api/analysis";
import AxisConfig, { EMPTY_DRAFT, draftStoredFilters, type AxisDraft } from "./AxisConfig";

// 预览渲染也吃 echarts——抽屉本体已 lazy（analysis.tsx 里 lazy import 本文件），
// 这里再 lazy 一层，保证「只改表单不预览」的会话不付 echarts 的钱。
const ReportChartTable = lazy(() => import("./ReportChartTable"));

function draftFrom(def: ReportDefinitionItem): AxisDraft {
  return {
    dataset: def.dataset,
    dim: def.dimensions.length > 0 ? def.dimensions[0] : null,
    measures: [...def.measures],
    // 时间窗伪条目不进筛选行（住 days 控件）；目录白名单里没有 time 字段，滤它不误伤。
    filters: def.filters.filter((f) => f.field !== "time"),
    days: pickDays(def.filters),
    chartType: def.chart_type,
  };
}

export default function ReportDrawer({
  projectId, canUpdate, open, initial, onClose, onSaved,
}: {
  projectId: string;
  canUpdate: boolean;
  open: boolean;
  /** null = 新建；给了 = 编辑（后端再按 owner 把关）。 */
  initial: ReportDefinitionItem | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const editing = initial != null;
  const [datasets, setDatasets] = useState<CatalogDataset[]>([]);
  const [caliber, setCaliber] = useState("");
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [draft, setDraft] = useState<AxisDraft>(EMPTY_DRAFT);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [preview, setPreview] = useState<ReportDataOut | null>(null);
  const [previewFailed, setPreviewFailed] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [exporting, setExporting] = useState(false);

  const loadCatalog = useCallback(async () => {
    setCatalogFailed(false); setCatalogLoading(true);
    try {
      const out = await analysisApi.reportCatalog(projectId);
      setDatasets(out.datasets ?? []); setCaliber(out.caliber_version ?? "");
    } catch {
      setCatalogFailed(true); setDatasets([]);
    } finally {
      setCatalogLoading(false);
    }
  }, [projectId]);

  useEffect(() => {
    if (!open) return;
    setDraft(initial ? draftFrom(initial) : EMPTY_DRAFT);
    setName(initial?.name ?? "");
    setDescription(initial?.description ?? "");
    setPreview(null); setPreviewFailed(false);
    void loadCatalog();
  }, [open, initial, loadCatalog]);

  const ds = datasets.find((d) => d.key === draft.dataset) ?? null;

  const canPreview = draft.dataset !== "" && draft.measures.length > 0 && !previewing;

  async function doPreview() {
    if (!canPreview) return;
    setPreviewing(true); setPreviewFailed(false);
    try {
      // 预览走「拆开形状」：filters 不带时间伪条目（后端 preview 不 _split_days，
      // 混进去会被白名单校验打回 422），窗口走 days 标量。
      const out = await analysisApi.reportPreview({
        project_id: projectId, dataset: draft.dataset,
        dimensions: draft.dim ? [draft.dim] : [],
        measures: draft.measures, filters: draft.filters, days: draft.days,
      });
      setPreview(out);
    } catch {
      setPreview(null); setPreviewFailed(true); // client.ts 已 toast，这里只画降级条
    } finally {
      setPreviewing(false);
    }
  }

  async function doSave() {
    if (!name.trim() || saving || !canUpdate) return;
    setSaving(true);
    try {
      // 落库走「整包形状」：时间窗以 {"field":"time","op":"days"} 伪条目进 filters
      // （0096 无 days 列，这是后端定的存储形状；读回时 pickDays 还原）。
      const stored = draftStoredFilters(draft);
      if (editing && initial) {
        await analysisApi.reportDefinitionUpdate(initial.id, {
          project_id: projectId, name: name.trim(), description: description.trim() || null,
          dataset: draft.dataset, dimensions: draft.dim ? [draft.dim] : [],
          measures: draft.measures, chart_type: draft.chartType, filters: stored,
        });
        message.success("报表已更新");
      } else {
        await analysisApi.reportDefinitionCreate({
          project_id: projectId, name: name.trim(), description: description.trim() || null,
          dataset: draft.dataset, dimensions: draft.dim ? [draft.dim] : [],
          measures: draft.measures, chart_type: draft.chartType, filters: stored,
        });
        message.success("报表已存档");
      }
      onSaved();
      onClose();
    } finally {
      setSaving(false);
    }
  }

  async function doExport() {
    if (!canPreview || exporting) return;
    setExporting(true);
    try {
      const out = await analysisApi.reportExport({
        project_id: projectId, dataset: draft.dataset,
        dimensions: draft.dim ? [draft.dim] : [],
        measures: draft.measures, filters: draftStoredFilters(draft), days: draft.days,
      });
      downloadBlob(new Blob([out.content], { type: "text/csv;charset=utf-8" }), out.filename);
      message.success("已导出 " + out.exported + " 行（未超上限则全量，见文件内 notes 段）");
      if (out.notes.length > 0) message.warning(out.notes.join("；"));
    } finally {
      setExporting(false);
    }
  }

  let body: ReactNode;
  if (catalogLoading) {
    body = <Spin style={{ display: "block", margin: "40px auto" }} />;
  } else if (catalogFailed) {
    body = (
      <EmptyState testId="rb-catalog-failed" variant="error"
        title="数据目录没取到（本次请求失败）——不是没有数据集"
        primary={<Button icon={<ReloadOutlined />} onClick={() => void loadCatalog()}>重试</Button>} />
    );
  } else {
    body = (
      <div data-testid="rb-form">
        <Space direction="vertical" size="small" style={{ width: "100%" }}>
          <div>
            <Typography.Text strong className="tp-text-md">报表名</Typography.Text>
            <div style={{ marginTop: "var(--tp-gap-xs)" }}>
              <Input placeholder="必填，≤200 字（后端上限）" maxLength={200}
                value={name} onChange={(e) => setName(e.target.value)} data-testid="rb-name" />
            </div>
          </div>
          <div>
            <Typography.Text strong className="tp-text-md">说明</Typography.Text>
            <div style={{ marginTop: "var(--tp-gap-xs)" }}>
              <Input.TextArea placeholder="可选，≤1000 字（后端上限）" maxLength={1000} rows={2}
                value={description} onChange={(e) => setDescription(e.target.value)} data-testid="rb-desc" />
            </div>
          </div>
          <div data-testid="rb-dataset">
            <Typography.Text strong className="tp-text-md">数据集</Typography.Text>
            <div style={{ marginTop: "var(--tp-gap-xs)" }}>
              <Select style={{ width: 260 }} data-testid="rb-dataset-select" placeholder="选数据集"
                value={draft.dataset || undefined}
                options={datasets.map((d) => ({ value: d.key, label: d.label }))}
                onChange={(key: string) => {
                  // 换数据集 = 换整套口径宇宙：旧轴/指标/筛选必然失效，整包重置并明说。
                  setDraft({ ...EMPTY_DRAFT, dataset: key, days: draft.days, chartType: draft.chartType });
                  setPreview(null);
                }} />
              {caliber ? (
                <Typography.Text type="secondary" className="tp-text-sm" style={{ marginInlineStart: "var(--tp-gap-xs)" }}>
                  口径版本 {caliber}
                </Typography.Text>
              ) : null}
            </div>
            {ds ? (
              <div>
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="rb-time-note">{ds.time_note}</Typography.Text>
              </div>
            ) : null}
          </div>
          <AxisConfig ds={ds} draft={draft} testId="rb-axis"
            onChange={(next) => { setDraft(next); setPreview(null); }} />
          <Space wrap>
            <Button icon={<ReloadOutlined />} onClick={() => void doPreview()} disabled={!canPreview}
              data-testid="rb-preview">
              {previewing ? "预览中…" : "预览"}
            </Button>
            <Button icon={<DownloadOutlined />} onClick={() => void doExport()} disabled={!canPreview || exporting}
              data-testid="rb-export">
              导出 CSV
            </Button>
            {!canPreview ? (
              // 非空态、只是就近说明禁用原因（D417 的把手义务在下方空态里给）。
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="rb-need-hint">
                先选数据集并至少勾一个指标
              </Typography.Text>
            ) : null}
          </Space>
          {previewFailed ? (
            <div className="tp-cardfoot-strip" data-testid="rb-preview-failed">
              <Typography.Text type="secondary" className="tp-text-sm">
                预览未加载（本次请求失败，原因见提示条）——下方无图不是取数结果为 0
              </Typography.Text>
            </div>
          ) : previewing ? (
            <Spin style={{ display: "block", margin: "16px auto" }} />
          ) : preview ? (
            <Suspense fallback={<Spin style={{ display: "block", margin: "16px auto" }} />}>
              <ReportChartTable data={preview} chartType={draft.chartType} testId="rb-preview-view"
                emptyPrimary={
                  <Button icon={<ReloadOutlined />} onClick={() => void doPreview()}>改完条件再预览一次</Button>
                } />
            </Suspense>
          ) : (
            // 「还没跑过预览」——这是构建器的初始态，不是查询结果为空；文案不说谎。
            // D417：空态自带把手（同一个 doPreview，和卡头那枚是同一动作的两处入口）。
            <EmptyState testId="rb-no-preview" variant="filtered" title="还没预览，窗口里还没有数"
              primary={
                <Button type="primary" icon={<ReloadOutlined />} onClick={() => void doPreview()}
                  disabled={!canPreview} data-testid="rb-empty-preview">
                  预览
                </Button>
              } />
          )}
        </Space>
      </div>
    );
  }

  return (
    <DrawerShell open={open} onClose={onClose} size="full"
      title={editing ? "编辑报表" : "新建报表"}
      desc="数据集与指标口径全部来自后端目录；目录没有的选项这里就没有（不做说谎 UI）。"
      footer={(
        <Space>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" icon={<SaveOutlined />} onClick={() => void doSave()}
            disabled={!canUpdate || !name.trim() || draft.dataset === "" || draft.measures.length === 0 || saving}
            loading={saving} data-testid="rb-save">
            {editing ? "保存修改" : "存档报表"}
          </Button>
        </Space>
      )}>
      {body}
    </DrawerShell>
  );
}
