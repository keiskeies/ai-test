// 项目统计 · 用例分析（0129/0131，对位 MS TestAnalysisContainer / Filter / Chart / Table）。
//
// 口径（与后端 statistics_services._compute_case_analysis 对齐）：
// · 只统计功能用例；新增按 created_at 分桶，修改按 updated_at 且 updated_at≠created_at；
// · 时间缺省 = 最近 7 天（MS TestAnalysisService:34-36）；跨项目合并需逐项目过数据权限；
// · 指定维护人 users → 树表（父行 = 子行之和）；表尾「合计」行取 total_create/total_update；
// · 多项目时禁用模块筛选（后端 422 同口径）；优先级词表来自 init.caselevel；
// · 缺内容位降级 note 原样上屏，不画 0 冒充统计结果。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Button, Card, Checkbox, Input, Modal, Segmented, Select, Space, Spin, Table, Tag,
  Tooltip, Typography, message,
} from "antd";
import { ReloadOutlined } from "../../ui/icons";
import EmptyState from "../../ui/EmptyState";
import { get } from "../../api/client";
import { functionalApi, type FunctionalModuleNode } from "../../api/functional";
import {
  analysisApi, type CaseAnalysisOut, type CaseAnalysisQuery,
  type OptionItem, type ProjectStatInitOut, type StatisticsHistoryOut,
} from "../../api/analysis";
import { tokensFor } from "../../theme";
import { useTheme } from "../../ui/themeMode";
import ProjectStatChart, { downloadChartImage, type ChartInstance } from "./ProjectStatChart";
import type { HistorySaveRequest } from "./CaseCountWorkspace";

function msToLocalInput(ms: number): string {
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    + `T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function localInputToMs(s: string): number | null {
  if (!s) return null;
  const t = new Date(s).getTime();
  return Number.isFinite(t) ? t : null;
}
function strArr(v: unknown): string[] {
  return Array.isArray(v) ? v.map(String) : [];
}
function flattenModules(nodes: FunctionalModuleNode[], depth = 0): OptionItem[] {
  const out: OptionItem[] = [];
  for (const n of nodes) {
    out.push({ id: n.id, label: (depth > 0 ? "　".repeat(depth) : "") + n.name });
    if (n.children?.length) out.push(...flattenModules(n.children, depth + 1));
  }
  return out;
}

export default function CaseAnalysisWorkspace({
  projectId, projectName, init, canSave, canRead, loaded, canUpdateLoaded, onSaveHistory,
}: {
  projectId: string;
  projectName: string;
  init: ProjectStatInitOut | null;
  canSave: boolean;
  canRead: boolean;
  loaded: StatisticsHistoryOut | null;
  canUpdateLoaded: boolean;
  onSaveHistory: (req: HistorySaveRequest) => Promise<void>;
}) {
  const mode = useTheme((s) => s.mode);
  const tp = tokensFor(mode);
  const [startLocal, setStartLocal] = useState("");
  const [endLocal, setEndLocal] = useState("");
  const [projects, setProjects] = useState<string[]>([]);
  const [modules, setModules] = useState<string[]>([]);
  const [prioritys, setPrioritys] = useState<string[]>([]);
  const [users, setUsers] = useState<string[]>([]);
  const [createCase, setCreateCase] = useState(true);
  const [updateCase, setUpdateCase] = useState(true);
  const [chartKind, setChartKind] = useState<"line" | "bar">("line");
  const [result, setResult] = useState<CaseAnalysisOut | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ok" | "error">("idle");
  const [busySave, setBusySave] = useState(false);
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saveAsName, setSaveAsName] = useState("");
  const [loadedNote, setLoadedNote] = useState("");
  const [projectOptions, setProjectOptions] = useState<OptionItem[]>(
    [{ id: projectId, label: projectName }]);
  const [moduleOptions, setModuleOptions] = useState<OptionItem[]>([]);
  const [moduleHint, setModuleHint] = useState("");
  const chartRef = useRef<ChartInstance | null>(null);

  // 多项目候选 + 模块树（功能模块，与用例分析只统计功能用例同源）；失败就只剩当前项目/空列表。
  useEffect(() => {
    let dead = false;
    get<{ items: Array<{ id: string; name: string }> }>("/projects?size=200", { silent: true })
      .then((r) => {
        if (dead) return;
        const opts = (r.items ?? []).map((p) => ({ id: p.id, label: p.name }));
        if (!opts.some((o) => o.id === projectId)) opts.unshift({ id: projectId, label: projectName });
        setProjectOptions(opts);
      }).catch(() => undefined);
    setModuleHint("模块树加载中…");
    functionalApi.tree(projectId).then((tree) => {
      if (dead) return;
      setModuleOptions(flattenModules(tree.tree ?? []));
      setModuleHint("");
    }).catch(() => {
      if (!dead) setModuleHint("模块树未加载（本次请求失败），暂不能按模块筛选");
    });
    return () => { dead = true; };
  }, [projectId, projectName]);

  const buildQuery = useCallback((): CaseAnalysisQuery | null => {
    let times: number[] | null = null;
    if (startLocal || endLocal) {
      const s = localInputToMs(startLocal);
      const e = localInputToMs(endLocal);
      if (s == null || e == null) {
        message.warning("时间范围需要同时填写开始与结束时间（或都留空 = 最近 7 天）");
        return null;
      }
      if (s > e) { message.warning("开始时间不能晚于结束时间"); return null; }
      times = [s, e];
    }
    const proj = projects.length > 0 ? projects : [projectId];
    if (proj.length > 1 && modules.length > 0) {
      message.warning("多项目时不支持按模块筛选（请先清空模块）");
      return null;
    }
    return {
      project_id: projectId, create_case: createCase, update_case: updateCase, times,
      projects: proj, modules, prioritys, users,
    };
  }, [projectId, createCase, updateCase, startLocal, endLocal, projects, modules, prioritys, users]);

  const query = useCallback(async () => {
    const body = buildQuery();
    if (!body) return;
    setStatus("loading");
    try {
      const out = await analysisApi.caseAnalysisReport(body);
      setResult(out); setStatus("ok");
    } catch {
      setResult(null); setStatus("error");
    }
  }, [buildQuery]);

  useEffect(() => { void query(); /* 首次进入按缺省（最近 7 天）取一次 */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projectId]);

  useEffect(() => {
    if (!loaded) return;
    const data = loaded.data_option ?? {};
    if (loaded.report_type !== "TEST_CASE_ANALYSIS" && data.kind !== "case-analysis") return;
    const opt = loaded.select_option ?? {};
    const times = Array.isArray(opt.times) && opt.times.length === 2
      ? opt.times.map(Number) : null;
    setStartLocal(times ? msToLocalInput(times[0]) : "");
    setEndLocal(times ? msToLocalInput(times[1]) : "");
    setProjects(strArr(opt.projects));
    setModules(strArr(opt.modules));
    setPrioritys(strArr(opt.prioritys));
    setUsers(strArr(opt.users));
    setCreateCase(opt.create_case !== false);
    setUpdateCase(opt.update_case !== false);
    const res = data.result as CaseAnalysisOut | undefined;
    if (res && Array.isArray(res.rows)) { setResult(res); setStatus("ok"); }
    setLoadedNote(loaded.note || "");
  }, [loaded]);

  const chartOption = useMemo(() => {
    if (!result) return null;
    const series = result.series.filter((s) =>
      (s.kind === "create" && createCase) || (s.kind === "update" && updateCase));
    if (series.length === 0) return null;
    const axisText = { color: tp.text[3] };
    return {
      color: tp.chart,
      textStyle: { fontFamily: tp.font },
      tooltip: { trigger: "axis" },
      legend: { type: "scroll", textStyle: axisText },
      grid: { left: 44, right: 16, top: 40, bottom: 32 },
      xAxis: {
        type: "category", data: result.dates.map((d) => d.slice(5)),
        axisLine: { lineStyle: { color: tp.split } },
        axisTick: { show: false }, axisLabel: axisText,
      },
      yAxis: {
        type: "value", minInterval: 1, axisLabel: axisText,
        splitLine: { lineStyle: { color: tp.split } },
      },
      series: series.map((s) => ({
        name: s.name, type: chartKind, smooth: false, connectNulls: false, data: s.values,
      })),
    };
  }, [result, createCase, updateCase, chartKind, tp]);

  const hasChildren = useMemo(
    () => (result?.rows ?? []).some((r) => (r.children?.length ?? 0) > 0), [result]);

  // 树表行：父行 = 当日合计（date），子行 = 各维护人（name）；同一形状便于 antd Table 嵌套。
  type RowNode = {
    key: string; date: string; name?: string;
    create_count: number; update_count: number; children?: RowNode[];
  };
  const tableRows = useMemo<RowNode[]>(() => (result?.rows ?? []).map((r) => ({
    key: r.date, date: r.date, create_count: r.create_count, update_count: r.update_count,
    children: (r.children ?? []).map((c) => ({
      key: r.date + "-" + c.user_id, date: c.name, name: c.name,
      create_count: c.create_count, update_count: c.update_count,
    })),
  })), [result]);

  function doExport(kind: "png" | "jpeg") {
    const chart = chartRef.current;
    if (!chart || !result || !chartOption) {
      message.warning("先查询出数据再导出图片");
      return;
    }
    const ext = kind === "png" ? "png" : "jpg";
    const ok = downloadChartImage(chart, kind, "用例分析趋势." + ext);
    if (ok) message.success("已导出 " + (kind === "png" ? "PNG" : "JPG") + " 图表图片");
    else message.warning("图表尚未渲染，无法导出");
  }

  async function save(mode2: "create" | "update", name?: string) {
    if (!result) { message.warning("先查询出结果再保存报表"); return; }
    if (busySave) return;
    setBusySave(true);
    try {
      const body = buildQuery();
      if (!body) return;
      const select: Record<string, unknown> = { ...body };
      delete select.project_id;
      await onSaveHistory({
        mode: mode2, report_type: "TEST_CASE_ANALYSIS", name,
        select_option: select, data_option: { kind: "case-analysis", result },
      });
    } finally {
      setBusySave(false);
    }
  }

  const multiProject = projects.length > 1;
  const priorityOptions = init?.caselevel ?? [];

  return (
    <div data-testid="an-pa">
      <Card size="small" title="筛选条件" style={{ marginBottom: 12 }}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Space wrap size={12}>
            <span>时间范围</span>
            <input type="datetime-local" aria-label="开始时间" data-testid="an-pa-start"
              value={startLocal} onChange={(e) => setStartLocal(e.target.value)} />
            <span>至</span>
            <input type="datetime-local" aria-label="结束时间" data-testid="an-pa-end"
              value={endLocal} onChange={(e) => setEndLocal(e.target.value)} />
            <Typography.Text type="secondary" className="tp-text-sm">留空 = 最近 7 天</Typography.Text>
          </Space>
          <Space wrap size={12}>
            <span>项目</span>
            <Select mode="multiple" style={{ minWidth: 240 }} data-testid="an-pa-projects"
              placeholder="缺省 = 当前项目（可多选合并统计）" allowClear value={projects}
              onChange={(vs) => {
                const next = vs.map(String);
                setProjects(next);
                if (next.length > 1 && modules.length > 0) setModules([]);
              }}
              options={projectOptions.map((o) => ({ value: o.id, label: o.label }))} />
            <span>模块</span>
            <Tooltip title={multiProject ? "多项目时禁用模块筛选（MS 同口径）" : moduleHint}>
              <Select mode="multiple" style={{ minWidth: 220 }} data-testid="an-pa-modules"
                placeholder={multiProject ? "多项目时不可按模块筛选" : "选择模块（可多选）"}
                allowClear disabled={multiProject || moduleOptions.length === 0}
                value={modules} onChange={(vs) => setModules(vs.map(String))}
                options={moduleOptions.map((o) => ({ value: o.id, label: o.label }))} />
            </Tooltip>
          </Space>
          {moduleHint && !multiProject ? (
            <Typography.Text type="warning" className="tp-text-sm" data-testid="an-pa-module-hint">
              {moduleHint}
            </Typography.Text>
          ) : null}
          <Space wrap size={12}>
            <span>优先级</span>
            <Checkbox.Group data-testid="an-pa-prioritys" value={prioritys}
              onChange={(vs) => setPrioritys(vs.map(String))}
              options={priorityOptions.map((o) => ({ value: o.id, label: o.label }))} />
            <span>维护人</span>
            <Select mode="multiple" style={{ minWidth: 220 }} data-testid="an-pa-users"
              placeholder="选择维护人（按人拆分子行）" allowClear value={users}
              onChange={(vs) => setUsers(vs.map(String))}
              options={(init?.maintainer ?? []).map((o) => ({ value: o.id, label: o.label }))} />
          </Space>
          <Space wrap size={12}>
            <span>展示</span>
            <Checkbox data-testid="an-pa-show-create" checked={createCase}
              onChange={(e) => setCreateCase(e.target.checked)}>新增用例</Checkbox>
            <Checkbox data-testid="an-pa-show-update" checked={updateCase}
              onChange={(e) => setUpdateCase(e.target.checked)}>修改用例</Checkbox>
            <Segmented data-testid="an-pa-chartkind" value={chartKind}
              onChange={(v) => setChartKind(v as "line" | "bar")}
              options={[{ value: "line", label: "折线图" }, { value: "bar", label: "柱状图" }]} />
          </Space>
          <Space wrap>
            <Button type="primary" data-testid="an-pa-query" loading={status === "loading"}
              onClick={() => void query()}>查询</Button>
            <Button icon={<ReloadOutlined />} data-testid="an-pa-reset" onClick={() => {
              setStartLocal(""); setEndLocal(""); setProjects([]); setModules([]);
              setPrioritys([]); setUsers([]); setCreateCase(true); setUpdateCase(true);
              setLoadedNote("");
            }}>重置</Button>
            <Button data-testid="an-pa-save" disabled={!canSave || !result} loading={busySave}
              onClick={() => void save("create")}>保存</Button>
            <Button data-testid="an-pa-saveas" disabled={!canSave || !result}
              onClick={() => { setSaveAsName(""); setSaveAsOpen(true); }}>另存为</Button>
            <Button data-testid="an-pa-update" disabled={!canSave || !result || !canUpdateLoaded}
              loading={busySave} onClick={() => void save("update")}>更新</Button>
            <Button data-testid="an-pa-export-png" disabled={!result || !chartOption}
              onClick={() => doExport("png")}>导出 PNG</Button>
            <Button data-testid="an-pa-export-jpg" disabled={!result || !chartOption}
              onClick={() => doExport("jpeg")}>导出 JPG</Button>
          </Space>
        </Space>
      </Card>

      {loadedNote ? (
        <Alert type="info" showIcon style={{ marginBottom: 12 }} data-testid="an-pa-loaded-note"
          message={loadedNote} />
      ) : null}

      <Card size="small" title="分析结果" data-testid="an-pa-result">
        {status === "loading" ? (
          <Spin style={{ display: "block", margin: "32px auto" }} data-testid="an-pa-loading" />
        ) : status === "error" ? (
          <EmptyState variant="error" testId="an-pa-error" title="用例分析未加载（本次请求失败）"
            primary={<Button icon={<ReloadOutlined />} onClick={() => void query()}>重试</Button>} />
        ) : result ? (
          <div>
            {(!canRead || result.note) ? (
              <Alert type="warning" showIcon data-testid="an-pa-note" style={{ marginBottom: 8 }}
                message={result.note || "缺少 functional:case:read，用例分析未出数（非 0）"} />
            ) : null}
            {result.rows.length === 0 ? (
              <EmptyState testId="an-pa-empty" variant="filtered" title="当前筛选下没有可分析的日期行" />
            ) : (
              <>
                <Space size={12} wrap style={{ marginBottom: 8 }}>
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="an-pa-totals">
                    新增合计 {result.total_create} · 修改合计 {result.total_update}
                  </Typography.Text>
                  <Tag data-testid="an-pa-span">{result.dates.length} 天</Tag>
                  {result.projects.length > 1 ? <Tag color="blue">多项目合并</Tag> : null}
                </Space>
                {chartOption ? (
                  <ProjectStatChart testId="an-pa-chart" option={chartOption}
                    onReady={(c) => { chartRef.current = c; }} />
                ) : (
                  <EmptyState testId="an-pa-no-series" title="没有勾选要展示的序列（新增/修改）" />
                )}
                <Table<RowNode> size="small" rowKey="key" pagination={false}
                  style={{ marginTop: 12 }} data-testid="an-pa-table"
                  dataSource={tableRows}
                  expandable={hasChildren ? { defaultExpandAllRows: false } : undefined}
                  columns={[
                    {
                      title: hasChildren ? "日期 / 维护人" : "日期", key: "date", width: 180,
                      render: (_: unknown, r: RowNode) => <span>{r.name ?? r.date}</span>,
                    },
                    {
                      title: "新增用例", key: "create", width: 120,
                      render: (_: unknown, r: RowNode) => (
                        <span data-testid={"an-pa-row-create-" + r.key}>{r.create_count}</span>),
                    },
                    {
                      title: "修改用例", key: "update", width: 120,
                      render: (_: unknown, r: RowNode) => (
                        <span data-testid={"an-pa-row-update-" + r.key}>{r.update_count}</span>),
                    },
                  ]}
                  summary={() => (
                    <Table.Summary.Row>
                      <Table.Summary.Cell index={0}><strong>合计</strong></Table.Summary.Cell>
                      <Table.Summary.Cell index={1}>
                        <strong data-testid="an-pa-total-create">{result.total_create}</strong>
                      </Table.Summary.Cell>
                      <Table.Summary.Cell index={2}>
                        <strong data-testid="an-pa-total-update">{result.total_update}</strong>
                      </Table.Summary.Cell>
                    </Table.Summary.Row>
                  )} />
                <div data-testid="an-pa-caliber" style={{ marginTop: 8 }}>
                  {result.caliber.map((c, i) => (
                    <div key={i}><Typography.Text type="secondary" className="tp-text-sm">{c}</Typography.Text></div>
                  ))}
                </div>
              </>
            )}
          </div>
        ) : (
          <EmptyState testId="an-pa-idle" title="按当前筛选条件取数"
            desc="尚未加载分析结果。"
            primary={<Button type="primary" icon={<ReloadOutlined />} onClick={() => void query()}>查询</Button>} />
        )}
      </Card>

      <Modal open={saveAsOpen} title="另存为历史报表" okText="保存" cancelText="取消"
        okButtonProps={{ disabled: !saveAsName.trim(), loading: busySave }}
        onCancel={() => setSaveAsOpen(false)}
        onOk={async () => {
          const name = saveAsName.trim();
          if (!name) return;
          await save("create", name);
          setSaveAsOpen(false);
        }}>
        <Input data-testid="an-pa-saveas-name" maxLength={200} value={saveAsName}
          placeholder="报表名称（必填，最多 200 字）" onChange={(e) => setSaveAsName(e.target.value)} />
      </Modal>
    </div>
  );
}
