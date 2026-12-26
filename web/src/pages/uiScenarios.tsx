// P0-6「UI 场景」管理页（0110 / §4.7；MS 的「场景」在 UI 域 = 多步骤合一执行的资产）。
// 形状逐字镜像 uiSuites.tsx：单表页（左树是元素库/用例页的事，场景一期不挂树）、
// 工具栏刷新/回收站/新建 + 关键词搜索、行操作 1 主 + ⋯、批量收进行首竖排 ⋮。
//
// 与套件的三处不同，都有后端依据（scenario_services.py 文件头 + schemas.py:254-265）：
// ① 没有 description / sort / 拖拽排序——0110 没给这些列，不发明列、不拿相邻列冒充；
// ② 步骤用共享的 StepListEditor + CommandParams 结构化编辑（与 uiCaseDetail 同一套
//    descriptor/词表/校验），保存前仍用 ui/commands.validateCommands 本地预检，与后端
//    同一把尺（后端是最终真相）；「导入 JSON / 导出 JSON」走同一份扁平命令序列形状；
// ③ 「彻底删除」没有其它资产陪葬语义：唯一会指回场景的是测试计划关联（PLAN_LINK_SUBJECT_TYPES
//    已含 ui_scenario），被未归档计划引用时回收/彻底删除/批量回收都会被 409 拦截；
//    除此之外物理删除就是删这一行，回执没有 detached 计数可报，文案不许编一个数。
//
// 2026-12 补齐（ui 自动化对齐）：
// - 场景级 模块 / 环境 / 变量（null=从未配过，{}=配过且清空，两态一路可分辨）；
// - 行内「调试」（POST /ui-scenarios/{id}/debug，进程内真跑、不计结论）、「复制」
//   （POST /ui-scenarios/{id}/copy，带步骤/变量/环境整份走）、「导出 JSON」；
// - 「停止」：本页入队过且仍 queued/running 的场景，行内给停止入口
//   （POST /runs/{run_id}/cancel，步骤边界生效）；
// - 批量「移动到模块」（POST /ui-scenarios/batch-move，全有或全无）；
// - 「导入 JSON」：本页客户端解析后走既有 create 接口落库（后端无独立场景导入端点）。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert, Button, Input, Modal, Select, Space, Switch, Table, Tag, Tooltip, Typography, message,
} from "antd";
import {
  CopyOutlined, DeleteOutlined, EditOutlined, PlayCircleOutlined, PlusOutlined,
  ReloadOutlined, StopOutlined, UndoOutlined,
} from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import RowActions, { type RowActionItem, type RowOperatorItem } from "../ui/RowActions";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import { FilterBar } from "../ui/Toolbar";
import ModalShell from "../ui/ModalShell";
import StatusDot, { toneOfTagColor } from "../ui/StatusDot";
import EnvSelect from "../api/EnvPanel";
import CommandParams from "../ui/CommandParams";
import UiDebugPanel from "../ui/UiDebugPanel";
import StepListEditor, { type StepDescriptor } from "../shared/StepListEditor";
import { flatten, toModNode } from "../shared/moduleTree";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import { uiApi } from "../api/ui";
import { uiScenarioApi, type UiScenarioRow } from "../api/uiScenario";
import { sceneApi } from "../api/scene";
import { VAR_NAME_RE } from "../api/uiSuite";
import {
  COMMAND_CATEGORIES, COMMAND_HINTS, INSERTABLE_UI, LABELS, newCommand,
  summary as cmdSummary, validateCommands, type UiCommand, type UiIssue,
} from "../ui/commands";
import type { UiDebugResult } from "../ui/debugRows";
import { downloadBlob } from "../api/ImportWizard";
import { fmtTime } from "../shared/timefmt";
import { STATUSES } from "../shared/runVocab";
import { rowSelBatch } from "../ui/batchMenu";
import { useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import { ownerLabel, MEMBERS_FAILED, MEMBERS_LOADING, membersReady, type MemberLookup } from "../shared/ownerName";
import { PRIO_COLOR } from "../ui/assetColumns";
import { useColumnPrefs, ColumnSettingsPopover } from "../shared/listToolbar/ListToolbar";
import ListFooter from "../ui/ListFooter";
import ScheduleTaskDrawer from "../ui/ScheduleTaskDrawer";
import PlanPickerModal from "../ui/PlanPickerModal";
import ReferencesDrawer from "../ui/ReferencesDrawer";
import Attachments from "../ui/Attachments";
import { fileApi } from "../api/filelib";
import { applyColumnPrefs, type ColumnChoice } from "../shared/listFilters";
import type { ColumnsType } from "antd/es/table";
import type { Page } from "../api/api";
import UiAutomationTabs from "./uiAutomationTabs";

type Row = UiScenarioRow;
type MemberRow = { user_id: string; account: string | null; name: string | null };
type VarRow = { k: string; v: string };

// 列设置候选（D716 对位 MeterSphere UI 自动化 15 个数据列，AUDIT-DOM.md:80）：
// 键与列数组 key 逐字一致（applyColumnPrefs 按 key 匹配）。
// D1084：MS UI 自动化首屏第 2 列就是 ID——ID 不再 defaultHidden，首屏默认 6 个数据列
// （ID/name/priority/enabled/step_count/last）+ 勾选 + 操作 = 8 格（AGENTS §6 ≤8）。
// ≤1439 的窄档再把 ID 收掉（见 allCols 之后的 narrowCols 过滤与宽账）。其余 7 列 defaultHidden: true，
// 仍可在列设置里恢复。
// 回收站两列（delby/delat）hideInSetting 不入候选；行操作列 hideInSetting 不入候选。
const UI_SCENARIO_COL_CHOICES: ColumnChoice[] = [
  { key: "id", label: "ID" },
  { key: "name", label: "场景名称" },
  { key: "priority", label: "用例等级" },
  { key: "enabled", label: "状态" },
  { key: "tags", label: "标签", defaultHidden: true },
  { key: "creator", label: "创建人", defaultHidden: true },
  { key: "owner", label: "责任人", defaultHidden: true },
  { key: "env", label: "运行环境", defaultHidden: true },
  { key: "upd", label: "最后更新时间", defaultHidden: true },
  { key: "step_count", label: "步骤数" },
  { key: "last", label: "执行结果" },
  { key: "pass", label: "通过率", defaultHidden: true },
  { key: "created", label: "创建时间", defaultHidden: true },
  { key: "schedule", label: "定时任务", defaultHidden: true },
];

const COPY_FOLLOW = "__follow__";
const MOVE_UNFILED = "__unfiled__";
const PRIO_VALUES = ["P0", "P1", "P2", "P3"];

/** 新建 / 编辑弹窗的两种打开态共用一个 state：new 无初值，edit 带整行。 */
type FormOpen = { mode: "new" } | { mode: "edit"; row: Row } | null;

/** 编辑基线：打开弹窗那一刻库里的字段快照，PATCH 只带真改过的键。 */
type BaseSnap = {
  name: string;
  priority: string;
  enabled: boolean;
  stepsJson: string;
  moduleId: string | null;
  envId: string | null;
  variablesJson: string;
  tagsJson: string;
};

function rowsFromVars(v: Record<string, string> | null): VarRow[] {
  return v && typeof v === "object" ? Object.entries(v).map(([k, val]) => ({ k, v: String(val) })) : [];
}

/** 变量行 → 对象（全空行忽略；键值只取有效行）。 */
function varsFromRows(rows: VarRow[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const r of rows) {
    const k = r.k.trim();
    if (!k) continue;
    out[k] = r.v;
  }
  return out;
}

/** 变量行本地预检：键名必须匹配 VAR_NAME_RE（与后端同尺），不许重名。 */
function varsProblem(rows: VarRow[]): string | null {
  const seen = new Set<string>();
  for (let i = 0; i < rows.length; i += 1) {
    const k = rows[i].k.trim();
    const v = rows[i].v;
    if (!k && !v) continue;
    if (!k) return "第 " + (i + 1) + " 行变量名不能为空";
    if (!VAR_NAME_RE.test(k)) {
      return "第 " + (i + 1) + " 行变量名「" + k + "」不合法（字母/下划线开头，仅字母数字下划线）";
    }
    if (seen.has(k)) return "变量名「" + k + "」重复";
    seen.add(k);
  }
  return null;
}

function safeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|]/g, "_").slice(0, 80) || "scenario";
}

function asCommands(steps: unknown): UiCommand[] {
  return Array.isArray(steps) ? (steps as UiCommand[]) : [];
}

function ScenariosWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "ui:scenario:create");
  const canUpdate = can(perms, "ui:scenario:update");
  const canDelete = can(perms, "ui:scenario:delete");
  // 执行位与后端 ui_scenario_run 的 ctx.require 同位（suite_services.py:384/404）。
  const canRun = can(perms, "ui:scenario:run");
  const canDebug = can(perms, "ui:scenario:debug");
  const canEnvManage = can(perms, "env:config:update");
  const canEnvCreate = can(perms, "env:config:create");
  const canSchedule = can(perms, "schedule:task:read") || can(perms, "schedule:task:create");
  // 计划关联写位（与 api/plan 的 plan_link_create 同位）；关联弹窗自己判 plan:read。
  const canLinkAdd = can(perms, "testplan:link:create");
  // 附件读写分离：读位决定入口是否渲染；写位管上传/关联；删位管移除（无权限不渲染）。
  const canAttachRead = can(perms, "file:attachment:read");
  const canAttachCreate = can(perms, "file:attachment:create");
  const canAttachDelete = can(perms, "file:attachment:delete");
  const canFileRead = can(perms, "file:file:read");

  const [items, setItems] = useState<Row[]>([]);
  const [recycled, setRecycled] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [inRecycled, setInRecycled] = useState(false);
  // D180：视图模板读 shownRecycled——只在取数成功那一刻跟行一起翻，失败不翻。
  const [shownRecycled, setShownRecycled] = useState(false);
  const inRecycledRef = useRef(false);
  // 0134：多条件筛选 + 服务端页码分页（current/size；total 只认服务端）。
  // 关键词仍保留本地二次过滤（同一把尺），mock/旧后端没下推时结果不变。
  const [kw, setKw] = useState("");
  const [fPrio, setFPrio] = useState<string | null>(null);
  const [fEnabled, setFEnabled] = useState<boolean | null>(null);
  const [fTag, setFTag] = useState("");
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState<number | null>(null);
  // 0134：版本历史弹窗 / 行内定时任务抽屉的目标行
  const [versionsFor, setVersionsFor] = useState<Row | null>(null);
  const [versions, setVersions] = useState<{ version_no: number; action: string; created_at: string | null; created_by_name: string | null }[] | null>(null);
  const [versionsError, setVersionsError] = useState<string | null>(null);
  const [scheduleRow, setScheduleRow] = useState<Row | null>(null);
  const [cmdOpen, setCmdOpen] = useState(false);
  // 计划关联弹窗（复用通用 PlanPickerModal，subjectType=ui_scenario）。
  const [planPickOpen, setPlanPickOpen] = useState(false);
  const [planPickIds, setPlanPickIds] = useState<string[]>([]);
  const [planPickBusy, setPlanPickBusy] = useState(false);
  // 查看引用抽屉（计划轴经 ReferencesDrawer 编排；ui_scenario 只适用计划轴）。
  const [refsRow, setRefsRow] = useState<Row | null>(null);
  // 附件弹窗 + 关联已有文件弹窗（Attachments 负责上传/移除/下载；关联走 fileApi.linkAttachments）。
  const [attRow, setAttRow] = useState<Row | null>(null);
  const [attKey, setAttKey] = useState(0);
  const [relOpen, setRelOpen] = useState(false);
  const [relFiles, setRelFiles] = useState<{ blobId: string; name: string }[] | null>(null);
  const [relLoading, setRelLoading] = useState(false);
  const [relError, setRelError] = useState<string | null>(null);
  const [relPicked, setRelPicked] = useState<string[]>([]);
  const [relBusy, setRelBusy] = useState(false);

  // 负责人列要名字不是 id：成员表拉一次。失败如实标 failed（ownerLabel 会说「名字未取到」），
  // 不静默把 uuid 当名字摊出去——同 uiCases.tsx:437 的口径。
  const [members, setMembers] = useState<MemberLookup>(MEMBERS_LOADING);
  // 列偏好（D690 验收修）：defaultHidden 声明了就要接 applyColumnPrefs 才生效，
  // 否则负责人/更新时间照画、首屏 9 列超 ≤8。与 uiCases/scenes 同一套 useColumnPrefs。
  const [colPref, setColPref] = useColumnPrefs("ui_scenario", UI_SCENARIO_COL_CHOICES.map((c) => c.key));
  const narrowCols = useNarrowColumns();

  // 模块候选（正常树摊平；失败只剩「未分类」，不阻塞编辑/复制/移动）。
  const [moduleOpts, setModuleOpts] = useState<{ value: string; label: string }[]>([]);
  // 元素名表（步骤摘要里显示元素名，而非 uuid）——与 uiCaseDetail 同口径。
  const [names, setNames] = useState<Record<string, string>>({});
  // 本页入队过、尚未停止/未知终态的场景执行号：行内「停止」据此给出。
  const [runningRuns, setRunningRuns] = useState<Record<string, string>>({});

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setLoadError(null);
    try {
      // include_recycled 恒取 true：回收站与正常列表一次拿齐（与套件页同形）。
      // 0134：服务端分页 + 多条件筛选（page 变化才重新请求；筛选一变由 patch 回第 1 页）。
      const r = await uiScenarioApi.list(pid, {
        includeRecycled: true, current, size: pageSize,
        keyword: kw.trim() || undefined,
        priority: fPrio ?? undefined,
        enabled: fEnabled === null ? undefined : fEnabled,
        tag: fTag.trim() || undefined,
      });
      setItems(r.items ?? []);
      setRecycled(r.recycled ?? []);
      setTotal(typeof r.total === "number" ? r.total : null);
      setShownRecycled(inRecycledRef.current);
    } catch (e) {
      setItems([]); setRecycled([]); setTotal(null);
      setLoadError(e instanceof ApiErr ? e.message : "场景列表没取到（网络或后端故障）");
    } finally { setLoading(false); }
  }, [pid, kw, fPrio, fEnabled, fTag, current, pageSize]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    setMembers(MEMBERS_LOADING);
    void (async () => {
      try {
        const m = await get<Page<MemberRow>>("/projects/" + encodeURIComponent(pid) + "/members", { silent: true });
        const map: Record<string, string> = {};
        for (const x of m.items) map[x.user_id] = x.name ?? x.account ?? x.user_id;
        setMembers(membersReady(map));
      } catch { setMembers(MEMBERS_FAILED); }
    })();
  }, [pid]);

  useEffect(() => {
    void (async () => {
      try {
        const t = await uiApi.moduleTree(pid, false);
        setModuleOpts(flatten(t.tree.map(toModNode)));
      } catch { /* 选项为空：下拉仍可清成未分类 */ }
    })();
  }, [pid]);

  useEffect(() => {
    void (async () => {
      try {
        const r = await uiApi.listElements({ project_id: pid, size: 200 });
        const m: Record<string, string> = {};
        for (const e of r.items) m[e.id] = e.name;
        setNames(m);
      } catch { /* 名字回落成「元素 <id>」，summary 已处理 */ }
    })();
  }, [pid]);

  function toggleRecycled(v: boolean): void {
    inRecycledRef.current = v;
    setInRecycled(v);
    void load();
  }

  const isFiltered = kw.trim() !== ""
    || fPrio !== null || fEnabled !== null || fTag.trim() !== "";
  const rows = useMemo(() => {
    const src = shownRecycled ? recycled : items;
    const q = kw.trim().toLowerCase();
    const tag = fTag.trim();
    return src.filter((r) => {
      if (q && !r.name.toLowerCase().includes(q)) return false;
      if (fPrio !== null && r.priority !== fPrio) return false;
      if (fEnabled !== null && r.enabled !== fEnabled) return false;
      if (tag && !(Array.isArray(r.tags) && r.tags.includes(tag))) return false;
      return true;
    });
  }, [shownRecycled, items, recycled, kw, fPrio, fEnabled, fTag]);
  /** 筛选变化统一切回第 1 页（停在第 7 页改筛选会落在新条件下无关切片）。 */
  function patchFilters(p: { kw?: string; prio?: string | null; enabled?: boolean | null; tag?: string }): void {
    if ("kw" in p) setKw(p.kw!);
    if ("prio" in p) setFPrio(p.prio!);
    if ("enabled" in p) setFEnabled(p.enabled!);
    if ("tag" in p) setFTag(p.tag!);
    setCurrent(1);
  }
  function clearScenarioFilters(): void {
    setKw(""); setFPrio(null); setFEnabled(null); setFTag("");
    setCurrent(1);
  }

  // 勾选列全站统一（ui/useRowSelect.tsx）。场景有「执行 / 放入回收站 / 恢复」三个真动作，
  // 回收站视图与正常视图各给自己的那个；无权限位的人退化为导出所选。
  const sel = useRowSelect<Row>({
    rows, getId: (r) => r.id, testIdPrefix: "ui-scenario",
    resetKey: pid + "|" + shownRecycled + "|" + kw,
  });
  const [batchBusy, setBatchBusy] = useState(false);
  // 只读用户导出用的列（与表同源的字段；表格自己的列是内联的，不为此搬动整段 JSX）。
  const exportCols: ColumnsType<Row> = [
    { title: "名称", dataIndex: "name" },
    { title: "优先级", dataIndex: "priority" },
    { title: "步骤数", dataIndex: "step_count" },
    { title: "更新时间", dataIndex: "updated_at" },
  ];
  function batchExportCsv(): void {
    exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), exportCols, "UI 场景");
  }

  // —— 新建 / 编辑（一个弹窗两种用途；PATCH 只带改过的字段）——
  const [form, setForm] = useState<FormOpen>(null);
  const [fName, setFName] = useState("");
  const [fPriority, setFPriority] = useState("P2");
  const [fFormEnabled, setFormEnabled] = useState(true);
  const [fModuleId, setFModuleId] = useState<string | null>(null);
  const [fEnvId, setFEnvId] = useState<string | null>(null);
  const [fTagsText, setFTagsText] = useState("");
  const [steps, setSteps] = useState<UiCommand[]>([]);
  const [varsRows, setVarsRows] = useState<VarRow[]>([]);
  const [varsTouched, setVarsTouched] = useState(false);
  const [base, setBase] = useState<BaseSnap | null>(null);
  const [saveIssues, setSaveIssues] = useState<UiIssue[] | null>(null);
  const [busy, setBusy] = useState(false);
  const openSeq = useRef(0);

  const descriptor = useMemo<StepDescriptor<UiCommand>>(() => ({
    labels: LABELS,
    insertable: INSERTABLE_UI,
    categories: COMMAND_CATEGORIES,
    descriptions: COMMAND_HINTS,
    defaultAppendType: "open",
    makeRow: newCommand,
    idPrefix: "u",
    summary: (s) => cmdSummary(s, names),
    validate: validateCommands,
    toggleable: true,
    renderParams: (s, { testIdPrefix, onChange }) => (
      <CommandParams cmd={s} testIdPrefix={testIdPrefix}
        onChange={onChange}
        onElementNames={(n, id) => setNames((m) => ({ ...m, [id]: n }))} />
    ),
  }), [names]);

  function applyBaseFromRow(r: Row): void {
    setBase({
      name: r.name,
      priority: r.priority,
      enabled: r.enabled,
      stepsJson: JSON.stringify(asCommands(r.steps)),
      moduleId: r.module_id ?? null,
      envId: r.env_id ?? null,
      variablesJson: JSON.stringify(r.variables ?? null),
      tagsJson: JSON.stringify(r.tags ?? null),
    });
  }

  function openNew(pre?: { name?: string; priority?: string; enabled?: boolean; steps?: UiCommand[]; vars?: VarRow[] }): void {
    openSeq.current += 1;
    setFName(pre?.name ?? ""); setFPriority(pre?.priority ?? "P2");
    setFormEnabled(pre?.enabled ?? true);
    setFModuleId(null); setFEnvId(null); setFTagsText("");
    setSteps(pre?.steps ?? []);
    setVarsRows(pre?.vars ?? []);
    setVarsTouched(pre?.vars !== undefined);
    setBase(null);
    setSaveIssues(null);
    setForm({ mode: "new" });
  }
  function openEdit(r: Row): void {
    const seq = openSeq.current + 1;
    openSeq.current = seq;
    setFName(r.name); setFPriority(r.priority); setFormEnabled(r.enabled);
    setFModuleId(r.module_id ?? null); setFEnvId(r.env_id ?? null);
    setFTagsText((r.tags ?? []).join(", "));
    setSteps(asCommands(r.steps));
    setVarsRows(rowsFromVars(r.variables));
    setVarsTouched(false);
    applyBaseFromRow(r);
    setSaveIssues(null);
    setForm({ mode: "edit", row: r });
    // 列表侧 steps 可能为空数组（列表省逐行校验），但编辑要真值——打开时现拉一次详情。
    void (async () => {
      try {
        const full = await uiScenarioApi.get(pid, r.id);
        if (openSeq.current !== seq) return;
        setFName(full.name); setFPriority(full.priority); setFormEnabled(full.enabled);
        setFModuleId(full.module_id ?? null); setFEnvId(full.env_id ?? null);
        setFTagsText((full.tags ?? []).join(", "));
        setSteps(asCommands(full.steps));
        setVarsRows(rowsFromVars(full.variables));
        setVarsTouched(false);
        applyBaseFromRow(full);
      } catch {
        // 详情拉不到就保留行内数据（可能不准，但弹窗不该因一次取数失败打不开）。
      }
    })();
  }

  function closeForm(): void {
    openSeq.current += 1;
    setForm(null);
    setSaveIssues(null);
  }

  const stepsIssues = useMemo(() => validateCommands(steps), [steps]);
  const stepsJson = useMemo(() => JSON.stringify(steps), [steps]);
  const stepsDirty = base !== null && stepsJson !== base.stepsJson;

  function changeVars(next: VarRow[]): void {
    setVarsRows(next);
    setVarsTouched(true);
  }

  async function submitForm(): Promise<void> {
    if (!form) return;
    const v = fName.trim();
    if (!v) { message.warning("场景名必填"); return; }
    const vp = varsProblem(varsRows);
    if (vp) { message.warning(vp); return; }
    // 本地预检：与后端同一把尺。有 issue 就拦下来（后端是最终真相，但本地先说人话）。
    if (stepsIssues.length > 0) {
      message.warning("命令序列有问题：" + (stepsIssues[0]?.message ?? "见预检提示"));
      return;
    }
    const varsObj = varsFromRows(varsRows);
    const varsJson = JSON.stringify(varsRows.some((r) => r.k.trim() || r.v) ? varsObj : null);
    setBusy(true);
    setSaveIssues(null);
    try {
      if (form.mode === "new") {
        const tagsArr = fTagsText.split(",").map((t) => t.trim()).filter(Boolean);
        const body: Parameters<typeof uiScenarioApi.create>[0] = {
          project_id: pid, name: v, priority: fPriority, enabled: fFormEnabled,
          steps: steps as unknown as Array<Record<string, unknown>>,
          module_id: fModuleId, env_id: fEnvId,
          variables: varsTouched ? varsObj : null,
          tags: tagsArr.length ? tagsArr : null,
        };
        await uiScenarioApi.create(body);
        message.success("场景已创建");
      } else {
        const r = form.row;
        // PATCH 缺省 = 不改：只带真改过的键。清空 steps 必须走 steps_set=true（声明位语义）。
        const build = (b: BaseSnap): Parameters<typeof uiScenarioApi.update>[1] => {
          const body: Parameters<typeof uiScenarioApi.update>[1] = { project_id: pid };
          if (v !== b.name) body.name = v;
          if (fPriority !== b.priority) body.priority = fPriority;
          if (fFormEnabled !== b.enabled) body.enabled = fFormEnabled;
          if (fModuleId !== b.moduleId) { body.module_id = fModuleId; body.module_set = true; }
          if (fEnvId !== b.envId) { body.env_id = fEnvId; body.env_set = true; }
          if (stepsJson !== b.stepsJson) {
            body.steps = steps as unknown as Array<Record<string, unknown>>;
            body.steps_set = true;
          }
          if (varsTouched && varsJson !== b.variablesJson) {
            body.variables = varsJson === "null" ? null : varsObj;
            body.variables_set = true;
          }
          const tagsArr = fTagsText.split(",").map((t) => t.trim()).filter(Boolean);
          // 空标签在库里统一落 NULL（不是 []）：比较跟落库口径同一把尺，否则
          // 未出现 tags 的存量行（tags=null）会在「一行没改」时被当成清空并多带 tags_set。
          const tagsNow = tagsArr.length ? JSON.stringify(tagsArr) : "null";
          if (tagsNow !== b.tagsJson) {
            body.tags = tagsArr.length ? tagsArr : null;
            body.tags_set = true;
          }
          return body;
        };
        const snap: BaseSnap = base ?? {
          name: r.name, priority: r.priority, enabled: r.enabled,
          stepsJson: JSON.stringify(asCommands(r.steps)), moduleId: r.module_id ?? null,
          envId: r.env_id ?? null, variablesJson: JSON.stringify(r.variables ?? null),
          tagsJson: JSON.stringify(r.tags ?? null),
        };
        const body = build(snap);
        // 一个字段都没改就不发这个 PATCH：空 body 的请求「收了、什么都没做」。
        if (Object.keys(body).length === 1) { closeForm(); return; }
        await uiScenarioApi.update(r.id, body);
        message.success("场景已保存");
      }
      closeForm();
      await load();
    } catch (e) {
      if (e instanceof ApiErr && Array.isArray((e.details as { issues?: unknown })?.issues)) {
        setSaveIssues((e.details as { issues: UiIssue[] }).issues);
      }
      /* 409 重名（含回收站墓碑）/422 命令序列：client 已 toast，弹窗留着改名重试 */
    } finally { setBusy(false); }
  }

  // 0134：场景版本历史（快照按 version_no 倒序；可回滚/删历史快照）。
  async function loadVersions(r: Row): Promise<void> {
    setVersionsError(null);
    try {
      const out = await uiScenarioApi.versions(pid, r.id);
      setVersions(out.items ?? []);
    } catch (e) {
      setVersionsError(e instanceof Error ? e.message : "版本历史加载失败");
    }
  }
  async function openVersions(r: Row): Promise<void> {
    setVersionsFor(r); setVersions(null);
    await loadVersions(r);
  }
  async function restoreVersion(r: Row, versionNo: number): Promise<void> {
    try {
      await uiScenarioApi.restoreVersion(pid, r.id, versionNo);
      message.success("已回滚到 v" + versionNo);
      await loadVersions(r);
      await load();
    } catch { /* 409/422 原话已由 client 弹 */ }
  }
  async function deleteVersion(r: Row, versionNo: number): Promise<void> {
    try {
      await uiScenarioApi.deleteVersion(pid, r.id, versionNo);
      message.success("历史版本 v" + versionNo + " 已删除");
      await loadVersions(r);
    } catch { /* toast */ }
  }

  // 场景 JSON 导出（单条，浏览器下载；形状就是导入端认的那份 {name,priority,enabled,steps,variables}）。
  async function exportOne(r: Row): Promise<void> {
    try {
      const full = await uiScenarioApi.get(pid, r.id);
      const data = {
        name: full.name, priority: full.priority, enabled: full.enabled,
        steps: full.steps ?? [], variables: full.variables ?? null,
        tags: full.tags ?? null,
      };
      downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
        safeFileName(full.name) + ".json");
      message.success("已导出场景 JSON");
    } catch { /* 取详情失败：client 已 toast */ }
  }

  // 场景 JSON 导入：客户端解析后预填「新建场景」表单（落库仍走既有 create 接口）。
  function importScenario(text: string): void {
    let parsed: unknown;
    try { parsed = JSON.parse(text); } catch (e) {
      message.warning("导入文件不是合法 JSON：" + (e instanceof Error ? e.message : String(e)));
      return;
    }
    const obj = parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed as Record<string, unknown> : null;
    const rawSteps = obj ? obj.steps : parsed;
    if (!Array.isArray(rawSteps)) {
      message.warning("导入文件里没有 steps 命令数组（应为场景 JSON 或命令数组）");
      return;
    }
    const stepsIn = rawSteps as UiCommand[];
    const name = obj && typeof obj.name === "string" ? obj.name.slice(0, 200) : "";
    const priority = obj && typeof obj.priority === "string" && PRIO_VALUES.includes(obj.priority)
      ? obj.priority : "P2";
    const enabled = obj && typeof obj.enabled === "boolean" ? obj.enabled : true;
    const vars = obj && obj.variables && typeof obj.variables === "object" && !Array.isArray(obj.variables)
      ? Object.entries(obj.variables as Record<string, unknown>).map(([k, val]) => ({ k, v: String(val) }))
      : [];
    openNew({ name, priority, enabled, steps: stepsIn, vars });
    message.success("已读入导入文件，核对后点「保存」创建场景");
  }

  // D308：列表直切启用/停用（与 uiCases 同口径）。乐观改那一格 + 失败整页重拉——
  // 失败时留在屏上的「已停用」是假的，宁可重拉一次（与批量回收失败后 load 同口径）。
  async function toggleEnabled(r: Row, next: boolean): Promise<void> {
    setItems((prev) => prev.map((x) => (x.id === r.id ? { ...x, enabled: next } : x)));
    try {
      await uiScenarioApi.update(r.id, { project_id: pid, enabled: next });
      message.success(next ? "已启用" : "已停用：不再允许正式执行");
    } catch {
      await load();
    }
  }

  // —— 回收：软删，可恢复。被未归档计划引用时后端 409 拦截（先解绑/归档计划）。——
  async function removeOne(r: Row): Promise<void> {
    try {
      await uiScenarioApi.remove(pid, r.id);
      message.success("场景已放入回收站");
      await load();
    } catch { /* toast：含 409 referenced_by_plan */ }
  }

  function openPlanPick(ids: string[]): void {
    if (!ids.length) return;
    setPlanPickIds(ids);
    setPlanPickOpen(true);
  }

  function openAttachments(r: Row): void {
    setAttRow(r);
    setAttKey((k) => k + 1);
  }

  async function openRelateFiles(): Promise<void> {
    if (!attRow) return;
    setRelOpen(true); setRelPicked([]); setRelError(null); setRelFiles(null); setRelLoading(true);
    try {
      const r = await fileApi.list({ project_id: pid, current: 1, size: 100 });
      setRelFiles(r.items.map((e) => ({
        blobId: e.blob.id, name: e.name || e.blob.original_name,
      })).filter((x) => x.blobId));
    } catch (e) {
      setRelFiles([]);
      setRelError(e instanceof ApiErr ? e.message : "文件库清单没取到");
    } finally { setRelLoading(false); }
  }

  async function submitRelateFiles(): Promise<void> {
    if (!attRow || relPicked.length === 0) return;
    setRelBusy(true);
    try {
      const out = await fileApi.linkAttachments(pid, "ui_scenario", attRow.id, relPicked);
      message.success(out.skipped
        ? "已关联 " + out.created + " 个文件（" + out.skipped + " 个已关联过，跳过）"
        : "已关联 " + out.created + " 个文件");
      setRelOpen(false);
      setAttKey((k) => k + 1);
    } catch (e) {
      setRelError(e instanceof ApiErr ? e.message : "关联失败");
    } finally { setRelBusy(false); }
  }

  async function restoreOne(r: Row): Promise<void> {
    try {
      await uiScenarioApi.restore(pid, r.id);
      message.success("已恢复");
      await load();
    } catch { /* 同名被占 409：不静默改名，toast 说人话 */ }
  }

  /** 批量回收（POST /ui-scenarios/batch-delete，全有或全无，计划引用整批拦截）/
   *  批量恢复（后端只有单行接口，逐条串行并逐条记账，shared/batchRun.ts）。 */
  function batchRecycle(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id) && r.status !== "recycled");
    if (!targets.length) return;
    Modal.confirm({
      centered: true, title: "把选中的 " + targets.length + " 个场景放入回收站？",
      content: "软删，可恢复；全有或全无——任一场景被未归档计划引用时整批都不会回收，需先在计划里解除关联。",
      okText: "放入回收站",
      cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          await uiScenarioApi.batchDelete(pid, targets.map((r) => r.id));
          announceBatch({ ok: targets.length, failed: [] }, "已放入回收站");
          sel.clear();
          await load();
        } catch { /* 409 整批不动 / 404：client 已 toast 原话 */ }
        finally { setBatchBusy(false); }
      },
    });
  }

  function batchRestore(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true, title: "恢复选中的 " + targets.length + " 个场景？",
      content: "恢复后它们回到正常列表；同名被占的那几个会逐条报错，不会静默改名。",
      okText: "恢复", cancelText: "取消",
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets, (r) => uiScenarioApi.restore(pid, r.id).then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已恢复");
          sel.clear();
          await load();
        } finally { setBatchBusy(false); }
      },
    });
  }

  // —— 批量移动到模块（POST /ui-scenarios/batch-move，全有或全无）——
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState<string>(MOVE_UNFILED);
  const [moving, setMoving] = useState(false);
  const moveOptions = [{ value: MOVE_UNFILED, label: "未分类" }, ...moduleOpts];
  const moveCount = rows.filter((r) => sel.selected.includes(r.id) && r.status === "normal").length;

  async function submitMove(): Promise<void> {
    const ids = rows.filter((r) => sel.selected.includes(r.id) && r.status === "normal").map((r) => r.id);
    if (!ids.length) return;
    setMoving(true);
    try {
      const out = await uiScenarioApi.batchMove(pid, ids, moveTarget === MOVE_UNFILED ? null : moveTarget);
      message.success("已移动 " + out.moved + " 个场景");
      setMoveOpen(false);
      sel.clear();
      await load();
    } catch { /* 404 整批不动等由 client 弹原话 */ }
    finally { setMoving(false); }
  }

  // —— 复制场景（POST /ui-scenarios/{id}/copy）：默认「源名 - 副本」，落点默认跟随源 ——
  const [copySrc, setCopySrc] = useState<Row | null>(null);
  const [copyName, setCopyName] = useState("");
  const [copyModule, setCopyModule] = useState<string>(COPY_FOLLOW);
  const [copying, setCopying] = useState(false);
  const copyModuleOptions = [{ value: COPY_FOLLOW, label: "跟随源所在模块" },
    { value: MOVE_UNFILED, label: "未分类" }, ...moduleOpts];

  function openCopy(r: Row): void {
    setCopySrc(r);
    setCopyName(r.name + " - 副本");
    setCopyModule(COPY_FOLLOW);
  }
  async function submitCopy(): Promise<void> {
    if (!copySrc) return;
    setCopying(true);
    try {
      const body: Parameters<typeof uiScenarioApi.copy>[1] = {
        project_id: pid,
        name: copyName.trim() ? copyName.trim() : null,
      };
      if (copyModule !== COPY_FOLLOW) {
        body.module_id = copyModule === MOVE_UNFILED ? null : copyModule;
        body.module_set = true;
      }
      const out = await uiScenarioApi.copy(copySrc.id, body);
      message.success("已复制为「" + out.name + "」");
      setCopySrc(null);
      await load();
    } catch { /* 409 重名等：client 已 toast，弹窗留着改名重试 */ }
    finally { setCopying(false); }
  }

  // —— 调试（POST /ui-scenarios/{id}/debug）：进程内真跑、不计结论 ——
  const [dbgOpen, setDbgOpen] = useState(false);
  const [dbgRunning, setDbgRunning] = useState(false);
  const [dbgResult, setDbgResult] = useState<UiDebugResult | null>(null);
  const [dbgError, setDbgError] = useState<string | null>(null);
  const [dbgNote, setDbgNote] = useState<string | null>(null);

  async function debugScenario(r: Row): Promise<void> {
    setDbgOpen(true); setDbgRunning(true); setDbgResult(null); setDbgError(null);
    setDbgNote("调试用真浏览器跑库里已保存的序列（不产生正式结论）。");
    try {
      const res = await uiScenarioApi.debug(pid, r.id);
      setDbgResult(res);
    } catch (e) {
      setDbgError(e instanceof ApiErr ? e.message : "调试发起失败");
    } finally {
      setDbgRunning(false);
    }
  }

  // —— 执行：一个场景一条 run（执行入口住在 suite_services，G08 批）。
  // 这里不做环境覆盖：缺省 env_id = 场景自己保存的环境；要覆盖去执行编排页。
  async function runScenario(r: Row): Promise<void> {
    try {
      const out = await uiScenarioApi.run(r.id, { project_id: pid, scenario_id: r.id });
      if (out.status === "queued" || out.status === "running" || out.run_id) {
        setRunningRuns((m) => ({ ...m, [r.id]: out.run_id }));
      }
      message.success(`「${r.name}」已入队执行（执行号 ${out.run_id.slice(0, 8)}…），逐条结果到 UI 报告页按时间看`);
    } catch { /* 整批没跑成（场景被回收 409 / 执行器不可用 503 等），client 已 toast */ }
  }

  function confirmRun(r: Row): void {
    Modal.confirm({
      title: `执行场景「${r.name}」`,
      content: (
        <div data-testid="ui-scenario-run-confirm">
          启 <strong>1</strong> 条执行记录跑完整个场景的 <strong>{r.step_count}</strong> 步；
          用场景自己保存的环境跑。
        </div>
      ),
      okText: "入队执行", cancelText: "取消",
      onOk: async () => { await runScenario(r); },
    });
  }

  /** 停止：对本页入队过的 run 发取消（步骤边界生效；已终态 409 原话回显）。 */
  async function stopScenario(r: Row): Promise<void> {
    const rid = runningRuns[r.id];
    if (!rid) return;
    try {
      await sceneApi.cancelRun(rid, { project_id: pid });
      message.success("已请求停止（步骤边界生效）");
      setRunningRuns((m) => {
        const next = { ...m };
        delete next[r.id];
        return next;
      });
    } catch { /* 已终态 409 等：client 已 toast；下方仍清掉本地跟踪，避免僵尸按钮 */ }
    finally {
      setRunningRuns((m) => {
        if (!m[r.id]) return m;
        const next = { ...m };
        delete next[r.id];
        return next;
      });
    }
  }

  // —— 彻底删除：逐字输名（同套件/元素库口径）；没有陪葬动作，回执也没有 detached 计数。——
  const [purge, setPurge] = useState<Row | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);

  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await uiScenarioApi.purge(pid, purge.id, purgeName);
      message.success("已彻底删除，场景名可以重新使用");
      setPurge(null); setPurgeName("");
      await load();
    } catch { /* name_mismatch 等保持弹窗打开，改名重试或取消 */ }
    finally { setPurging(false); }
  }

  // 导入文件选择（原生 input，仅本页 JSON 预填）。
  const importRef = useRef<HTMLInputElement>(null);
  async function pickImportFile(f: File): Promise<void> {
    if (f.type.startsWith("image/") || f.type === "application/pdf") {
      message.warning("「" + f.name + "」不是文本文件，读不了"); return;
    }
    const text = await f.text();
    if (text.includes("\u0000")) { message.warning("「" + f.name + "」看着是二进制，读不了"); return; }
    if (text.trim() === "") { message.warning("「" + f.name + "」是空文件，没读进来"); return; }
    importScenario(text);
  }

  // 列定义（D716：列序/列名按 MeterSphere UI 自动化列表——AUDIT-DOM.md:80 的 15 个数据列，
  // 加全选/行操作共 17 列；D1084 起首屏按 MS 列序补回 ID：ID/name/priority/enabled/step_count/last
  // 6 个数据列 + 勾选 + 操作 = 8 格，≤1439 窄档收 ID 回到 7 格）。
  // 显式 ColumnsType<Row> 标注让 render 回调参数获得上下文类型（内联进 applyColumnPrefs 会丢推断）。
  const allCols: Array<ColumnsType<Row>[number] & { hideInSetting?: boolean; defaultHidden?: boolean }> = [
            // MS 第 1 列「ID」：机器标识，短显 8 位 + 全文 tooltip（同 scenes.tsx:1604 的画法/宽 100）。
            { title: "ID", key: "id", width: 100, render: (_: unknown, r: Row) => (
              <Tooltip title={r.id}>
                <Typography.Text className="tp-text-sm" type="secondary"
                  data-testid={"ui-scenario-id-" + r.id}>{r.id.slice(0, 8)}</Typography.Text>
              </Tooltip>) },
            { title: "场景名称", key: "name", dataIndex: "name", width: 220, render: (v: string) => (
              <span data-testid="ui-scenario-row-name">{v}</span>) },
            // 标题按 MS 叫「用例等级」，绘制仍用公共配色表 PRIO_COLOR（assetColumns.tsx:89）；
            // 宽 80 是 assetPriorityColumn 的默认宽（assetColumns.tsx:105）。
            { title: "用例等级", key: "priority", dataIndex: "priority", width: 80, render: (v: string, r: Row) => (
              <Tag color={PRIO_COLOR[v] ?? "default"} data-testid={"ui-scenario-prio-" + r.priority}>{v}</Tag>
            ) },
            // MS「状态」= 启用/停用；可写时是行内 Switch，无写位时只读 StatusDot（宽 78 沿用原列）。
            { title: "状态", key: "enabled", dataIndex: "enabled", width: 78, render: (_: unknown, r: Row) => (
              canUpdate ? (
                <Switch size="small" checked={r.enabled} data-testid={"ui-scenario-enabled-" + r.id}
                  onChange={(next) => void toggleEnabled(r, next)} />
              ) : (
                <StatusDot tone={r.enabled ? "ok" : "muted"}>{r.enabled ? "启用" : "停用"}</StatusDot>
              )) },
            { title: "标签", key: "tags", width: 140, defaultHidden: true, render: (_, r: Row) => (
              // 0134：标签（NULL = 没打过）；列默认收起，不挤占首屏 7 列预算。
              (r.tags ?? []).length === 0
                ? <Typography.Text type="secondary">—</Typography.Text>
                : (r.tags ?? []).map((t) => <Tag key={t} data-testid={"ui-scenario-tag-" + t}>{t}</Tag>)
            ) },
            // 创建人：列表模型（api/uiScenario.ts 的 UiScenarioRow）没有 created_by / created_by_name，
            // 后端 UiScenarioOut 也不回填 → 只画「—」并在 tooltip 说明，不拿 updated_by 冒充创建人。
            // 宽 100 沿用 scenes.tsx:1609「创建人」列。
            { title: "创建人", key: "creator", width: 100, defaultHidden: true, render: (_: unknown, r: Row) => (
              <Tooltip title="列表接口未返回创建人字段">
                <span data-testid={"ui-scenario-creator-" + r.id}>—</span>
              </Tooltip>) },
            { title: "责任人", key: "owner", width: 110, defaultHidden: true, render: (_, r) => (
              <span>{ownerLabel(r.owner_id, members)}</span>) },
            // 运行环境：列表只有 env_id（无 env_name），环境名要再打一次 /envs → 不为展示列多发请求，
            // 显示 8 位 id + tooltip 全文（不是假名字）；无 env_id 画「—」。宽 110 同 scenes.tsx:1611。
            { title: "运行环境", key: "env", width: 110, defaultHidden: true, render: (_: unknown, r: Row) => (
              r.env_id
                ? <Tooltip title={r.env_id}><Typography.Text className="tp-text-sm" type="secondary"
                    data-testid={"ui-scenario-env-" + r.id}>{r.env_id.slice(0, 8)}</Typography.Text></Tooltip>
                : <span data-testid={"ui-scenario-env-" + r.id}>—</span>) },
            // 正常视图的「最后更新时间」：回收站视图由上面的「删除时间」承担（同源同格式）。
            // key 仍是 upd（列设置里的旧 localStorage 偏好靠 key 续命）；标题按 MS 叫「最后更新时间」。
            // 宽 132 沿用原 assetUpdatedColumn 调用传入的 132（同 scenes.tsx 更新时间列宽）。
            ...(shownRecycled ? [] : [{
              title: "最后更新时间", key: "upd", dataIndex: "updated_at", width: 132, defaultHidden: true,
              render: (_: unknown, r: Row) => (
                <Typography.Text type="secondary" className="tp-text-sm" data-testid={"ui-scenario-updated-" + r.id}>
                  {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
                </Typography.Text>) }]),
            { title: "步骤数", key: "step_count", dataIndex: "step_count", width: 90, render: (v: number, r: Row) => (
              // 口径：steps 数组长度（后端 step_count 同值）。0 步的场景跑起来是假绿，
              // 保存期就被 §7.2 门拦（validateCommands empty_steps），这里只是如实回显。
              <span data-testid={"ui-scenario-steps-" + r.id}>{v}</span>
            ) },
            { title: "执行结果", key: "last", width: 110, render: (_, r) => {
              if (!r.last_run_status) return <Typography.Text type="secondary">未运行</Typography.Text>;
              const m = STATUSES[r.last_run_status] ?? null;
              return <StatusDot tone={toneOfTagColor(m?.color)}>
                {m?.label ?? r.last_run_status}</StatusDot>;
            } },
            // 通过率：列表模型没有 pass_rate，也没有按场景聚合的通过率接口 → 分母未知画「—」。
            // （0% 是「跑了且全挂」的结论，不能顶没数据；AGENTS §6：分母为 0 画「—」。）
            // 宽 88 沿用 scenes.tsx:1613「通过率」列。
            { title: "通过率", key: "pass", width: 88, defaultHidden: true, render: (_: unknown, r: Row) => (
              <Tooltip title="列表接口未返回通过率"><span data-testid={"ui-scenario-pass-" + r.id}>—</span></Tooltip>) },
            // 创建时间：后端 created_at 有值，换算走 shared/timefmt（UTC 存、上海显示、不画秒）。
            // 宽 150 沿用 scenes.tsx:1691「创建时间」列。
            { title: "创建时间", key: "created", width: 150, defaultHidden: true, render: (_: unknown, r: Row) => (
              <Typography.Text className="tp-text-sm" type="secondary" data-testid={"ui-scenario-created-" + r.id}>
                {fmtTime(r.created_at, { seconds: false }) ?? "—"}
              </Typography.Text>) },
            // 定时任务：列表模型没有定时字段；后端只有项目级 /schedule-tasks 分页（同 scenes.tsx 的口径：
            // 单列逐行反查不完）→ 宁画「—」不编。要看请走行内 ⋯「定时任务」。
            // 宽 110 取「最近结果/责任人」同档中文列宽（表头 4 字 + 单元格「—」）。
            { title: "定时任务", key: "schedule", width: 110, defaultHidden: true, render: (_: unknown, r: Row) => (
              <Tooltip title="列表接口未返回定时任务字段">
                <span data-testid={"ui-scenario-schedule-" + r.id}>—</span>
              </Tooltip>) },
            // §11.4.18 回收站「删除人/删除时间」两列 —— 模板整组读 shownRecycled
            // （D180：跟数据走），单元格再按 r.status 逐行兜底；口径逐字同 uiSuites.tsx:460-474。
            ...(shownRecycled ? [
              { title: "删除人", key: "delby", width: 96, hideInSetting: true, render: (_: unknown, r: Row) => (
                // 非回收行不画（混合/陈旧数据里画了就是说谎）；查不到人落「—」，
                // 绝不退化成渲染 r.updated_by（那是 UUID，冒充人名的假列）。
                r.status === "recycled"
                  ? <span data-testid="ui-scenario-recycled-by">{r.updated_by_name ?? "—"}</span>
                  : <span>—</span>) },
              { title: "删除时间", key: "delat", width: 132, hideInSetting: true, render: (_: unknown, r: Row) => (
                // 宽度推导同套件页 D423；换算走 shared/timefmt（§3.4-6），不画秒。
                r.status === "recycled" ? (
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="ui-scenario-recycled-at">
                    {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
                  </Typography.Text>) : <span>—</span>) },
            ] : []),
            // 行操作（对位 MeterSphere UiScenarioList）：操作列宽 200、固定右；正常行常驻
            // 圆形图标（执行/停止 → 编辑 → 复制 → 回收），其余低频项进 ⋯；回收行只给
            // 恢复 + 彻底删除两枚圆形图标。行身份按 r.status 逐行判（D180），恢复/彻底删除
            // 绝不落到正常行，正常行也不给回收入口；无权限位不渲染（隐藏不是禁用）。
            { title: "操作", key: "rowactions", width: 200, hideInSetting: true, fixed: "right",
              render: (_: unknown, r) => {
                if (r.status === "recycled") {
                  if (!(canUpdate || canDelete)) return null;
                  const ops: RowOperatorItem[] = [
                    ...(canUpdate ? [{ key: "restore", label: "恢复", icon: <UndoOutlined />,
                      tone: "primary" as const, testId: "ui-scenario-restore",
                      onClick: () => void restoreOne(r) }] : []),
                    ...(canDelete ? [{ key: "purge", label: "彻底删除", icon: <DeleteOutlined />,
                      tone: "danger" as const, testId: "ui-scenario-purge",
                      onClick: () => { setPurge(r); setPurgeName(""); } }] : []),
                  ];
                  return <RowActions testId="ui-scenario-row-actions" operators={ops} />;
                }
                if (!(canUpdate || canDelete || canRun || canDebug || canCreate || canLinkAdd
                  || canAttachRead || runningRuns[r.id])) return null;
                // MS 的 opt-before：未停止时给执行，在跑时同一位置换成停止。
                const running = Boolean(runningRuns[r.id]);
                const ops: RowOperatorItem[] = [
                  ...(canRun && running ? [{ key: "stop", label: "停止", icon: <StopOutlined />,
                    tone: "danger" as const, testId: "ui-scenario-row-stop-" + r.id,
                    onClick: () => void stopScenario(r) }] : []),
                  ...(canRun && !running ? [{ key: "run", label: "执行", icon: <PlayCircleOutlined />,
                    tone: "info" as const, testId: "ui-scenario-row-run-" + r.id,
                    onClick: () => confirmRun(r) }] : []),
                  ...(canUpdate ? [{ key: "edit", label: "编辑", icon: <EditOutlined />,
                    tone: "primary" as const, testId: "ui-scenario-edit",
                    onClick: () => openEdit(r) }] : []),
                  ...(canCreate ? [{ key: "copy", label: "复制", icon: <CopyOutlined />,
                    tone: "primary" as const, testId: "ui-scenario-row-copy-" + r.id,
                    onClick: () => openCopy(r) }] : []),
                  ...(canDelete ? [{ key: "del", label: "放入回收站", icon: <DeleteOutlined />,
                    tone: "danger" as const, testId: "ui-scenario-delete",
                    onClick: () => void removeOne(r) }] : []),
                ];
                const items: RowActionItem[] = [
                  ...(canDebug ? [{ key: "debug", label: "调试",
                    testId: "ui-scenario-row-debug-" + r.id,
                    onClick: () => void debugScenario(r) }] : []),
                  ...(canLinkAdd ? [{ key: "plan", label: "加入计划",
                    testId: "ui-scenario-row-plan-" + r.id,
                    onClick: () => openPlanPick([r.id]) }] : []),
                  ...(canAttachRead ? [{ key: "attachments", label: "附件",
                    testId: "ui-scenario-row-attachments-" + r.id,
                    onClick: () => openAttachments(r) }] : []),
                  { key: "refs", label: "查看引用", testId: "ui-scenario-row-refs",
                    onClick: () => setRefsRow(r) },
                  { key: "export", label: "导出 JSON", testId: "ui-scenario-row-export-" + r.id,
                    onClick: () => void exportOne(r) },
                  { key: "versions", label: "版本历史", testId: "ui-scenario-row-versions-" + r.id,
                    onClick: () => void openVersions(r) },
                  ...(canSchedule ? [{ key: "schedule", label: "定时任务",
                    testId: "ui-scenario-row-schedule-" + r.id,
                    onClick: () => setScheduleRow(r) }] : []),
                ];
                return <RowActions testId="ui-scenario-row-actions" operators={ops} items={items} />;
              } },
          ];

  // D1084：≤1439 窄档（含展开侧栏）再收 ID——1440 collapsed 容器 1352 / expanded 1246，
  // 加 ID 后定宽 950 都装得下；但 1024 expanded 容器只有 830、collapsed 936，
  // 950 会横滚（同 uiElements D1083 的窄档处理：filter 在 applyColumnPrefs 之前，
  // 否则用户偏好会把窄档收掉的列请回来）。
  const shownCols = narrowCols ? allCols.filter((c) => c.key !== "id") : allCols;

  return (
    <>
      <ListPanel toolbar={(
        <FilterBar
          actions={(<>
            <Tooltip title="刷新"><Button icon={<ReloadOutlined />} data-testid="ui-scenario-reload"
              aria-label="刷新" onClick={() => void load()} /></Tooltip>
            <ColumnSettingsPopover allColumns={UI_SCENARIO_COL_CHOICES} pref={colPref}
              onChange={setColPref} />
            {/* 回收站是这一页唯一的视图轴（附加数组同一次取数，与套件页同形）。 */}
            <Button data-testid="ui-scenario-recycled" type={inRecycled ? "primary" : "default"}
              onClick={() => toggleRecycled(!inRecycled)}>
              {inRecycled ? "退出回收站" : "♻ 回收站"}
            </Button>
            {canCreate && !inRecycled && (
              <>
                <Button data-testid="ui-scenario-import" onClick={() => importRef.current?.click()}>
                  导入 JSON
                </Button>
                <input ref={importRef} type="file" accept=".json,application/json" style={{ display: "none" }}
                  data-testid="ui-scenario-import-input"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) void pickImportFile(f);
                    e.target.value = "";
                  }} />
                <Button type="primary" icon={<PlusOutlined />} data-testid="ui-scenario-new"
                  onClick={() => openNew()}>创建场景</Button>
                <Button data-testid="ui-scenario-create-command"
                  onClick={() => setCmdOpen(true)}>创建指令</Button>
              </>
            )}
          </>)}>
          <Input.Search data-testid="ui-scenario-search" allowClear style={{ width: 180 }}
            placeholder="搜场景名" value={kw} onChange={(e) => patchFilters({ kw: e.target.value })} />
          <Select data-testid="ui-scenario-filter-priority" allowClear placeholder="优先级"
            style={{ width: 100 }} value={fPrio ?? undefined}
            onChange={(v) => patchFilters({ prio: (v as string | undefined) ?? null })}
            options={PRIO_VALUES.map((p) => ({ value: p, label: p }))} />
          <Select data-testid="ui-scenario-filter-enabled" allowClear placeholder="启用"
            style={{ width: 100 }} value={fEnabled === null ? undefined : String(fEnabled)}
            onChange={(v) => patchFilters({ enabled: v === undefined ? null : v === "true" })}
            options={[{ value: "true", label: "启用" }, { value: "false", label: "停用" }]} />
          <Input data-testid="ui-scenario-filter-tag" allowClear placeholder="标签"
            style={{ width: 120 }} value={fTag}
            onChange={(e) => patchFilters({ tag: e.target.value })} />
        </FilterBar>
      )}>
        {/* 刻意不给 ×：空态与脚注都读 loadError，关掉这条会把「场景没取到」
            擦成「还没有场景」——能消证的错误提示比没有更会骗人（uiCases 同口径）。 */}
        {loadError && (
          <Alert type="error" showIcon style={{ margin: "0 12px 8px" }} data-testid="ui-scenario-load-error"
            message="场景列表加载失败" description={loadError} />
        )}
        {/* 批量入口已收进行首竖排 ⋮ 的菜单（2026-12-11）：见 AdminTable 的 batchMenu。 */}
        <AdminTable<Row> rowKey="id" loading={loading} dataSource={rows}
          batchMenu={rowSelBatch(sel.bulk, shownRecycled
            ? [
              ...(canUpdate
                ? [{ key: "restore", label: "批量恢复", testId: "ui-scenario-batch-restore", onClick: batchRestore }]
                : []),
              {
                key: "export", label: "导出所选", testId: "ui-scenario-batch-export",
                onClick: batchExportCsv,
              },
            ]
            : [
              ...(canUpdate
                ? [{ key: "move", label: "批量移动到模块", testId: "ui-scenario-batch-move",
                  onClick: () => { setMoveTarget(MOVE_UNFILED); setMoveOpen(true); } }]
                : []),
              ...(canLinkAdd
                ? [{ key: "plan", label: "加入计划", testId: "ui-scenario-batch-plan",
                  onClick: () => openPlanPick(sel.selected) }]
                : []),
              {
                key: "export", label: "导出所选", testId: "ui-scenario-batch-export",
                onClick: batchExportCsv,
              },
              ...(canDelete
                ? [{ key: "recycle", label: "批量放入回收站", danger: true, testId: "ui-scenario-batch-recycle", onClick: batchRecycle }]
                : []),
            ], "ui-scenario-batch-bar", batchBusy || planPickBusy)}
          rowSelection={sel.rowSelection}
          locale={{ emptyText: loadError ? (
            <EmptyState variant="error" title="场景列表没取到，以上方的加载失败提示为准"
              primary={<Button size="small" onClick={() => void load()}>重试</Button>} />
          ) : (
            // D417：变体与把手读同一条 isFiltered；回收站不是筛选（uiCases 裁定 B 同口径），
            // 空回收站不塞 CTA；无新建权限那句直说，不指路右上角。
            <EmptyState
              variant={shownRecycled ? "first" : isFiltered ? "filtered" : "first"}
              title={shownRecycled ? "回收站是空的"
                : isFiltered ? "当前筛选下没有场景"
                : canCreate ? "还没有场景" : "还没有场景（你没有新建权限）"}
              desc={shownRecycled
                ? "场景放入回收站后可恢复或彻底删除；这里没有别的动作。" : undefined}
              primary={shownRecycled ? undefined : isFiltered ? (
                <Button size="small" data-testid="ui-scenario-empty-clear" onClick={clearScenarioFilters}>清除筛选</Button>
              ) : canCreate ? (
                <Button type="primary" icon={<PlusOutlined />} data-testid="ui-scenario-new-empty"
                  onClick={() => openNew()}>创建场景</Button>
              ) : undefined} />
          ) }}
          columns={applyColumnPrefs(shownCols, colPref)}
        />
        {total !== null && !shownRecycled ? (
          <ListFooter current={current} pageSize={pageSize} total={total}
            onPage={setCurrent} onPageSize={(s) => { setPageSize(s); setCurrent(1); }}
            note={<Typography.Text type="secondary" className="tp-text-sm">
              {loadError ? "计数不作数（列表没取到）"
                : isFiltered ? `共 ${total} 条（当前筛选）` : `未回收共 ${total} 个`}
              {" · 步骤数是命令序列长度；回收站里的行不再可执行"}
            </Typography.Text>} />
        ) : (
        <div className="tp-panel-foot">
          <Typography.Text type="secondary" className="tp-text-sm">
            {loadError ? "计数不作数（列表没取到）"
              : shownRecycled ? `回收站共 ${recycled.length} 个`
              : isFiltered ? `筛出 ${rows.length} 个（未回收共 ${items.length} 个）`
              : `未回收共 ${items.length} 个`}
            {" · 步骤数是命令序列长度；回收站里的行不再可执行"}
          </Typography.Text>
        </div>
        )}
      </ListPanel>

      {/* 新建 / 编辑场景共用一扇窗：字段一样，只是初值与提交的请求不同。
          同名撞 409（含回收站墓碑）由 client toast 说人话，弹窗留在原地改名重试。
          步骤区改为共享 StepListEditor（与 uiCaseDetail 同款参数面板/校验），不再是 JSON 文本域。 */}
      <ModalShell centered open={form !== null} size="xl"
        title={form?.mode === "edit" ? "编辑场景" : "创建场景"}
        data-testid="ui-scenario-form-modal"
        okText="保存" cancelText="取消" confirmLoading={busy}
        okButtonProps={{ "data-testid": "ui-scenario-form-ok" }}
        onOk={() => void submitForm()} onCancel={closeForm}>
        <Space direction="vertical" style={{ width: "100%" }} size={10}>
          <Space wrap size={8}>
            <Input data-testid="ui-scenario-form-name" maxLength={200} value={fName} autoFocus
              style={{ width: 260 }}
              placeholder="场景名，如「登录冒烟场景」（项目内唯一）" onChange={(e) => setFName(e.target.value)} />
            <Space size={6}>
              <Typography.Text type="secondary" className="tp-text-sm">优先级</Typography.Text>
              <Select data-testid="ui-scenario-form-priority" style={{ width: 84 }} value={fPriority}
                onChange={setFPriority}
                options={PRIO_VALUES.map((p) => ({ value: p }))} />
            </Space>
            <Space size={6}>
              <Typography.Text type="secondary" className="tp-text-sm">启用</Typography.Text>
              <Switch size="small" checked={fFormEnabled} data-testid="ui-scenario-form-enabled"
                onChange={setFormEnabled} />
            </Space>
            {form?.mode === "edit" && (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="ui-scenario-form-version">
                版本 v{form.row.version}
              </Typography.Text>
            )}
          </Space>
          <Space wrap size={8}>
            <Space size={6}>
              <Typography.Text type="secondary" className="tp-text-sm">模块</Typography.Text>
              <Select data-testid="ui-scenario-form-module" style={{ width: 180 }} allowClear
                placeholder="未分类" value={fModuleId ?? undefined} options={moduleOpts}
                onChange={(v) => setFModuleId((v as string | undefined) ?? null)} />
            </Space>
            <Space size={6}>
              <Typography.Text type="secondary" className="tp-text-sm">环境</Typography.Text>
              <EnvSelect projectId={pid} value={fEnvId} onChange={(v) => setFEnvId(v ?? null)}
                canManage={canEnvManage} canCreate={canEnvCreate} headersApply={false}
                testId="ui-scenario-form-env" manageTestId="ui-scenario-form-env-manage" />
            </Space>
            <Space size={6}>
              <Typography.Text type="secondary" className="tp-text-sm">标签</Typography.Text>
              <Input data-testid="ui-scenario-form-tags" style={{ width: 200 }} value={fTagsText}
                placeholder="逗号分隔，如 冒烟, 回归"
                onChange={(e) => setFTagsText(e.target.value)} />
            </Space>
          </Space>
          <div data-testid="ui-scenario-form-vars">
            <Space size={8} align="center" style={{ marginBottom: 4 }}>
              <Typography.Text type="secondary" className="tp-text-sm">场景变量</Typography.Text>
              <Button size="small" data-testid="ui-scenario-var-add"
                onClick={() => changeVars([...varsRows, { k: "", v: "" }])}>添加变量</Button>
              <Typography.Text type="secondary" className="tp-text-sm">
                同名变量执行时覆盖环境变量；键名须为字母/下划线开头
              </Typography.Text>
            </Space>
            {varsRows.length === 0 ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="ui-scenario-var-empty">
                未配置场景变量
              </Typography.Text>
            ) : (
              <Space direction="vertical" size={4} style={{ width: "100%" }}>
                {varsRows.map((row, i) => (
                  <Space key={i} size={6}>
                    <Input size="small" style={{ width: 180 }} data-testid={"ui-scenario-var-key-" + i}
                      placeholder="变量名" value={row.k}
                      onChange={(e) => changeVars(varsRows.map((x, j) => (j === i ? { ...x, k: e.target.value } : x)))} />
                    <Input size="small" style={{ width: 240 }} data-testid={"ui-scenario-var-val-" + i}
                      placeholder="值" value={row.v}
                      onChange={(e) => changeVars(varsRows.map((x, j) => (j === i ? { ...x, v: e.target.value } : x)))} />
                    <Button size="small" data-testid={"ui-scenario-var-del-" + i}
                      onClick={() => changeVars(varsRows.filter((_, j) => j !== i))}>删除</Button>
                  </Space>
                ))}
              </Space>
            )}
          </div>
          <StepListEditor descriptor={descriptor} steps={steps} onChange={setSteps}
            canUpdate saveIssues={saveIssues} dirty={stepsDirty} />
        </Space>
      </ModalShell>

      {/* 复制场景：默认「源名 - 副本」，落点默认跟随源，可选其他模块/未分类。 */}
      <ModalShell centered open={copySrc !== null} size="sm" title="复制场景"
        data-testid="ui-scenario-copy-modal"
        okText="复制" cancelText="取消" confirmLoading={copying}
        okButtonProps={{ "data-testid": "ui-scenario-copy-ok" }}
        onOk={() => void submitCopy()} onCancel={() => setCopySrc(null)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Typography.Text type="secondary" className="tp-text-sm">
            步骤、变量、环境整份带走；副本从 v1 起算，负责人记为当前用户。
          </Typography.Text>
          <Input data-testid="ui-scenario-copy-name" maxLength={200} value={copyName}
            placeholder="副本名称（留空 = 源名 + 「 - 副本」）"
            onChange={(e) => setCopyName(e.target.value)} />
          <Select data-testid="ui-scenario-copy-module" style={{ width: "100%" }}
            value={copyModule} options={copyModuleOptions}
            onChange={(v) => setCopyModule(String(v))} />
        </Space>
      </ModalShell>

      {/* 批量移动到模块（全有或全无；未分类 = module_id 置空）。 */}
      <ModalShell centered open={moveOpen} size="sm" title={"移动 " + moveCount + " 个场景到哪个模块？"}
        data-testid="ui-scenario-move-modal"
        okText="移动" cancelText="取消" confirmLoading={moving}
        okButtonProps={{ "data-testid": "ui-scenario-move-ok", disabled: moveCount === 0 }}
        onOk={() => void submitMove()} onCancel={() => setMoveOpen(false)}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 0 }}>
            全有或全无：只要有一条已被回收或不存在，整批都不会移动。
          </Typography.Paragraph>
          <Select data-testid="ui-scenario-move-target" style={{ width: "100%" }}
            value={moveTarget} options={moveOptions} onChange={(v) => setMoveTarget(String(v))} />
        </Space>
      </ModalShell>

      {/* 彻底删除（回收站出口）：逐字输名二确（同套件/元素库口径）。
          后果文案说的是实测语义：被未归档计划引用会被 409 拦截；除此之外没有其它资产陪葬。 */}
      <ModalShell centered open={purge !== null} size="sm" title="彻底删除场景"
        data-testid="ui-scenario-purge-modal"
        okText="彻底删除" cancelText="取消" confirmLoading={purging}
        okButtonProps={{ danger: true, disabled: purgeName !== (purge?.name ?? "\u0000"),
          "data-testid": "ui-scenario-purge-ok" }}
        onOk={() => void submitPurge()} onCancel={() => { setPurge(null); setPurgeName(""); }}>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Typography.Paragraph>
            彻底删除「{purge?.name}」后不可恢复，场景名会空出来。
            若它仍被未归档测试计划引用，服务端会拒绝删除并点名计划——请先在计划里解除关联（或归档该计划）。
            除此之外没有其它资产随场景删除。
          </Typography.Paragraph>
          <Input data-testid="ui-scenario-purge-name" value={purgeName} autoFocus
            placeholder={"逐字输入场景名：" + (purge?.name ?? "")}
            onChange={(e) => setPurgeName(e.target.value)}
            onPressEnter={() => { if (purgeName === (purge?.name ?? "\u0000")) void submitPurge(); }} />
        </Space>
      </ModalShell>

      {/* 0134：版本历史（快照列表 + 回滚 + 删除历史快照） */}
      <ModalShell centered open={versionsFor !== null} size="lg"
        title={"版本历史 · " + (versionsFor?.name ?? "")} cancelText="关闭"
        data-testid="ui-scenario-versions-modal"
        onCancel={() => { setVersionsFor(null); setVersions(null); }}
        footer={<Button data-testid="ui-scenario-versions-close"
          onClick={() => { setVersionsFor(null); setVersions(null); }}>关闭</Button>}>
        <div data-testid="ui-scenario-versions">
          {versionsError && <Alert type="error" showIcon message={versionsError} />}
          {versions === null && !versionsError && <Typography.Text>正在加载版本历史…</Typography.Text>}
          {versions !== null && versions.length === 0 && (
            <Typography.Text type="secondary" data-testid="ui-scenario-versions-empty">
              还没有版本快照：创建、保存或复制场景后会自动落一份
            </Typography.Text>
          )}
          {versions !== null && versions.length > 0 && (
            <Table size="small" rowKey="version_no" pagination={false}
              dataSource={versions} data-testid="ui-scenario-versions-table"
              columns={[
                { title: "版本", dataIndex: "version_no", width: 80,
                  render: (v: number) => <Tag color="blue">v{v}</Tag> },
                { title: "动作", dataIndex: "action", width: 150 },
                { title: "操作人", dataIndex: "created_by_name", width: 130,
                  render: (v: string | null) => v || "—" },
                { title: "时间", dataIndex: "created_at", width: 170,
                  render: (v: string | null) => fmtTime(v) || "—" },
                { title: "操作", key: "ops", width: 110, render: (_: unknown, v: {
                  version_no: number }) => (
                  canUpdate && versionsFor ? (
                    <RowActions
                      primary={{
                        label: "回滚", testId: "ui-scenario-version-restore-" + v.version_no,
                        onClick: () => {
                          Modal.confirm({
                            title: "回滚到 v" + v.version_no + "？",
                            content: "会用该版本快照覆盖当前场景内容（版本号 +1），并重过协议/元素/重名门。",
                            okText: "回滚", cancelText: "取消",
                            onOk: () => restoreVersion(versionsFor, v.version_no),
                          });
                        },
                      }}
                      items={[{
                        key: "delete", label: "删除", danger: true,
                        testId: "ui-scenario-version-delete-" + v.version_no,
                        onClick: () => void deleteVersion(versionsFor, v.version_no),
                      }]} />
                  ) : null
                ) },
              ]} />
          )}
        </div>
      </ModalShell>

      {/* 0134：行内定时任务（主体类型 ui_scenario 与对象定死；抽屉自拉候选） */}
      <ScheduleTaskDrawer open={scheduleRow !== null} editing={null} projectId={pid}
        lockedSubject={{ type: "ui_scenario", subjectId: scheduleRow?.id ?? null }}
        onClose={() => setScheduleRow(null)}
        onSaved={() => setScheduleRow(null)} />

      {/* 加入计划：复用通用 PlanPickerModal（subjectType=ui_scenario；无写位时入口不渲染）。 */}
      <PlanPickerModal open={planPickOpen} projectId={pid} perms={perms}
        subjectType="ui_scenario" subjectIds={planPickIds} scope="page"
        testId="ui-scenario-plan-pick"
        onSubmittingChange={setPlanPickBusy}
        onClose={() => setPlanPickOpen(false)}
        onDone={() => {
          setPlanPickOpen(false);
          sel.clear();
          void load();
        }} />

      {/* 查看引用：计划轴经 plan_case_refs（无 plan:read 时抽屉只报数量不报计划名）。 */}
      <ReferencesDrawer open={refsRow !== null} onClose={() => setRefsRow(null)}
        objectType="ui_scenario" objectId={refsRow?.id ?? ""} projectId={pid}
        objectName={refsRow?.name} />

      {/* 场景附件：上传/移除/下载走共享 Attachments；「关联已有文件」走 fileApi.linkAttachments。 */}
      <ModalShell centered open={attRow !== null} size="lg"
        title={"场景附件 · " + (attRow?.name ?? "")}
        data-testid="ui-scenario-attachments-modal" cancelText="关闭"
        onCancel={() => setAttRow(null)}
        footer={(
          <Space>
            {canAttachCreate && canFileRead && (
              <Button data-testid="ui-scenario-relate-btn" onClick={() => void openRelateFiles()}>
                关联已有文件
              </Button>
            )}
            <Button data-testid="ui-scenario-attachments-close" onClick={() => setAttRow(null)}>
              关闭
            </Button>
          </Space>
        )}>
        {attRow && (
          <Attachments key={attRow.id + ":" + attKey} projectId={pid}
            targetType="ui_scenario" targetId={attRow.id}
            canWrite={canAttachCreate} canDelete={canAttachDelete} />
        )}
      </ModalShell>

      {/* 关联已有文件：列文件库现有文件 → 取 blob 关联到当前场景；不伪造上传/存储。 */}
      <ModalShell centered open={relOpen} size="md" title="关联已有文件"
        data-testid="ui-scenario-relate-modal" okText="关联" cancelText="取消"
        confirmLoading={relBusy}
        okButtonProps={{ "data-testid": "ui-scenario-relate-ok",
          disabled: relLoading || relPicked.length === 0 }}
        onOk={() => void submitRelateFiles()} onCancel={() => setRelOpen(false)}>
        <Space direction="vertical" size={8} style={{ width: "100%" }}>
          {relError && <Alert type="error" showIcon message={relError} />}
          {relLoading && <Typography.Text type="secondary">正在加载文件库清单…</Typography.Text>}
          {!relLoading && relFiles !== null && relFiles.length === 0 && !relError && (
            <EmptyState compact title="文件库里还没有可关联的文件" />
          )}
          {relFiles !== null && relFiles.length > 0 && (
            <Select mode="multiple" style={{ width: "100%" }}
              data-testid="ui-scenario-relate-select"
              placeholder="选择文件库里的文件"
              value={relPicked}
              onChange={(v) => setRelPicked((v as string[]) ?? [])}
              options={relFiles.map((f) => ({ value: f.blobId, label: f.name }))} />
          )}
          <Typography.Text type="secondary" className="tp-text-sm">
            从文件库现有文件里挑，关联的是文件当前内容；上传新附件请用附件卡里的「上传附件」。
          </Typography.Text>
        </Space>
      </ModalShell>

      {/* D716：MS UI 自动化顶部「创建指令」的落点。本产品没有独立「指令」实体（场景步骤即指令序列），
          这里只说明去哪创建，不发请求、不写死任何指令数据。 */}
      <ModalShell centered open={cmdOpen} size="sm" title="创建指令"
        data-testid="ui-scenario-command-modal" onCancel={() => setCmdOpen(false)}
        footer={<Button data-testid="ui-scenario-command-close" onClick={() => setCmdOpen(false)}>知道了</Button>}>
        <Space direction="vertical" size={8} style={{ width: "100%" }}>
          <Typography.Text>
            本产品没有独立的「指令」库：一个场景的步骤就是一条条指令。
            请用「创建场景」打开步骤区，逐条添加并保存。
          </Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">
            这个入口只做说明，不会创建任何数据。
          </Typography.Text>
        </Space>
      </ModalShell>

      {dbgOpen && (
        <UiDebugPanel projectId={pid} result={dbgResult} running={dbgRunning}
          error={dbgError} note={dbgNote} onClose={() => setDbgOpen(false)} />
      )}
    </>
  );
}

export default function UiScenariosPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-ui-scenarios" className="tp-fill-stack">
      <PageHead title="UI 测试场景"
        desc="把多步 UI 操作编成一个可重复执行的场景：一步跑完出一份报告，可加入测试计划、挂附件，回收/彻底删除只动场景本身。" />
      <UiAutomationTabs active="scenario" />
      <ProjectGate>
        {project ? <ScenariosWorkbench /> : null}
      </ProjectGate>
    </div>
  );
}
