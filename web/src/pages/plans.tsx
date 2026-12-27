// 测试计划列表（D183 步 6a，§11.1 任务中心「测试计划」；后端 app/modules/testplan/ 为准）。
//
// 本页四条命门口径（写错就是假门/谎数，逐条对后端）：
// ① 列表行 = PlanOut 九字段；「这个计划跑到哪了」由 **D275 批量摘要**回答
//    （POST /plan-status-batch 一次算齐当前页：状态/通过率/执行率/各类型用例数，
//    判据与详情页 /plans/{id}/status 同源）。**不逐行拉 /status**（50 行 = 50 份明细，
//    N+1 且给列表编一个端点没给过的数）；摘要取不到时画「—」+ 提示条，不画 0。
// ② 归档是**终态**：后端对已归档再归档 409 already_archived，无反归档路径。归档钮只对
//    未归档行渲染（对已归档行摆把手=点了必 409 的假门）；改名的 PATCH 也改不动归档
//    （后端把 archived 声明成拒收哨兵位，传值 422）。
// ③ 权限位 testplan:plan:{read,create,update,delete} + 归档走 **:manage**（不是 :update）。
//    无 :read：表格压根不渲染、列表请求压根不发（schedules.tsx:777-784 同款）；
//    写钮缺位一律**不渲染**（不是禁用）。
// ④ 分页 = 页码制（current/size，PlanListIn 逐字），后端 paginate_page 钳 size 1..200，
//    本端点压根没有 cursor——请求永远不许带 cursor 键。
// 契约（nav.spec 钉）：根节点 data-testid="page-plans" + PageHead 标题「测试计划」。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Card, Drawer, Input, Progress, Radio, Select, Space, Switch, Tag, Tooltip, Tree, Typography, message, Modal } from "antd";
import type { ColumnsType } from "antd/es/table";
import type { DataNode } from "antd/es/tree";
import type { TagProps } from "antd";
import { ChartOutlined, CopyOutlined, DeleteOutlined, EditOutlined, PlayCircleOutlined, PlusOutlined, QuestionCircleOutlined, ReloadOutlined, SearchOutlined, StarOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import RowActions from "../ui/RowActions";
import type { RowOperatorItem } from "../ui/RowActions";
import type { BatchMenuSpec } from "../ui/batchMenu";
import EmptyState from "../ui/EmptyState";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH_SCOPE } from "../ui/useRowSelect";
import ScrollArea from "../ui/ScrollArea";
import StatusDot, { toneOfTagColor } from "../ui/StatusDot";
import { MAX_SELECT_ALL, fetchAllIds } from "../shared/selectAll";
import { runEach, announceBatch } from "../shared/batchRun";
import type { PlanUpdateBody } from "../api/plan";
import ListPanel from "../ui/ListPanel";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get, post } from "../api/client";
import { rebindTask } from "../api/schedule";
import { planApi } from "../api/plan";
import type { PlanModuleNode, PlanModuleTree, PlanNotifyEvent, PlanRow, PlanStatusSummary } from "../api/plan";
import type { MemberRow } from "../api/api";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import type { Option } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, emptyFilter, isFilterEmpty, timeFromLocalInput, timeToLocalInput } from "../shared/listFilters";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import { useServerList } from "../shared/useServerList";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import { useResizableSide } from "../ui/useResizableSide";
import "../ui/sideDrag.css";
import { metrics as themeMetrics } from "../theme";
// D563：行内「定时任务」入口——与定时任务管理页、压测用例页共用 ui/ScheduleTaskDrawer.tsx
// （lockedSubject 形态：主体类型 plan 与对象定死，候选由抽屉自拉单份）。
import ScheduleTaskDrawer from "../ui/ScheduleTaskDrawer";

// D212：列设置面板要露的列（key 与下方 columns 的 key 逐字对上，对不上就是
// 「面板能勾、表头不动」的假把手——plans.test.tsx 的勾掉列用例钉这一环）。
// 操作列不列：它带着打开/编辑/复制/归档/删除入口，被关掉等于把写动作藏起来。
// 2026-12-03 规范 §7：首屏 ≤8 格（勾选列 + 6 列数据 + 操作列），P2 字段默认收进「更多列」。
// 留下的六列都是「要不要点进这条计划」的判据：名称 + 批量摘要给的三态（状态/进度/通过率）
// + 规模（用例数）+ 唯一一条 deadline（计划结束——过没过期看这一格）。
// 归属类（阶段/责任人）、审计类时间（计划开始/实际起止/创建/更新）、描述与标签默认收起。
// defaultHidden 必须**列定义与这份清单两边都写**：没设过偏好时读列定义，设过偏好时
// 读清单算勾选态——只写一边就是「面板显示勾着、表里没有」的假开关。
const PLAN_COL_CHOICES: ColumnChoice[] = [
  // R2 D829：列设置顺序与默认可见列对齐线上 MeterSphere 测试计划列表
  // （#/track/plan/index，1440 实测）。MS 默认可见 5 列数据：
  // 名称 / 状态 / 测试阶段 / 测试进度 / 所属项目（加勾选列与操作列 = 7 格）。
  // 其余仍是可选列，默认收进列设置；顺序按 MS 的列设置列表排。
  { key: "name", label: "名称" },
  { key: "status", label: "状态" },
  { key: "stage", label: "测试阶段" },
  { key: "progress", label: "测试进度" },
  { key: "project", label: "所属项目" },
  { key: "module", label: "所属模块", defaultHidden: true },
  { key: "planned_start", label: "计划开始", defaultHidden: true },
  { key: "planned_end", label: "计划结束", defaultHidden: true },
  { key: "actual_start", label: "实际开始", defaultHidden: true },
  { key: "actual_end", label: "实际结束", defaultHidden: true },
  { key: "tags", label: "标签", defaultHidden: true },
  // MS 词表：test_track.plan.schedule（「定时任务」）
  { key: "schedule", label: "定时任务", defaultHidden: true },
  { key: "pass_rate", label: "通过率", defaultHidden: true },
  // 0126：MS 计划列表对齐列
  { key: "creator", label: "创建人", defaultHidden: true },
  // D709：MS 计划列表的五类用例计数列（TestPlanList.vue:226-265）——
  // 口径与「用例数」同一份批量摘要 counts（同一次 /plan-status-batch）。
  { key: "case_functional", label: "功能用例数", defaultHidden: true },
  { key: "case_api", label: "接口用例数", defaultHidden: true },
  { key: "case_scenario", label: "场景用例数", defaultHidden: true },
  { key: "case_ui_scenario", label: "UI 场景用例数", defaultHidden: true },
  { key: "case_perf", label: "性能用例数", defaultHidden: true },
  { key: "owner", label: "责任人", defaultHidden: true },
  // 以下为 TP 扩展列（MS 列设置里没有），排在 MS 词表之后。
  { key: "description", label: "描述", defaultHidden: true },
  // 总数在「测试进度」的 tooltip 里已给（已执行 12 / 20），分类型明细是次级信息。
  { key: "cases", label: "用例数", defaultHidden: true },
  { key: "archived", label: "归档", defaultHidden: true },
  { key: "created_at", label: "创建时间", defaultHidden: true },
  { key: "updated_at", label: "更新时间", defaultHidden: true },
  { key: "manual_status", label: "手动状态", defaultHidden: true },
];

const MANUAL_STATUS_LABELS: Record<string, string> = {
  prepare: "准备",
  underway: "进行中",
  finished: "已结束",
  completed: "已完成",
};
const MANUAL_STATUS_OPTIONS = Object.entries(MANUAL_STATUS_LABELS).map(([value, label]) => ({
  value, label,
}));

const EXEC_MODE_OPTIONS = [
  { value: "serial", label: "串行" },
  { value: "parallel", label: "并行" },
];
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { PLAN_DISPLAY, vocabMeta } from "../shared/runVocab";
import { tpv } from "../theme";
import ModalShell from "../ui/ModalShell";

/** D279：列表/弹窗的行类型 = 后端 PlanListRowOut（含新增六列与 owner_name）。 */
type PlanOut = PlanRow;

/** D709：所属模块列要读的 module_id——后端 schemas.PlanOut:256 有这一键，但生成物
 *  schema.d.ts 本刀没重跑（gen:api 禁跑），api/plan.ts 的 PlanRow 交叉类型里没带上。
 *  只在本页这一列补形状，不改共享 api 层。 */
type PlanRowWithModule = PlanRow & { module_id?: string | null };

/** D831：MS 表单的字段标签是「左列标签 + 必填红星」。红星只作视觉提示，
 *  必填判据仍在 submit（名称必填 warning 一字不动），不在这里另造一份校验。 */
function FieldLabel({ text, required }: { text: string; required?: boolean }) {
  return (
    <div style={{ marginBottom: 4 }}>
      {required ? <span aria-hidden="true" style={{ color: tpv.func.error, marginRight: 4 }}>*</span> : null}
      <Typography.Text>{text}</Typography.Text>
    </div>
  );
}

/**
 * 展示态徽标的查表（R112 口径）：词表外的值**渲染原文**，绝不回落成友好标签——
 * 把未知值映射成「进行中」这类认识的话，是把没见过的东西演成见过的（runVocab.ts:79-85
 * 记过这笔实际发生过的谎）。
 * 6a 的列表页**不画**展示态（PlanOut 没这个字段，见文件头①）；这是 6b 详情页/报告侧
 * 共用的读取出口，先把「未知值不许撒谎」钉在这里，而不是等 6b 再各自发明一份。
 */
export function planDisplayMeta(v: string): { label: string; color: TagProps["color"] } {
  return vocabMeta(PLAN_DISPLAY, v);
}

/** 后端/网络原话直出块（同 schedules.tsx EchoBlock：原话是证据，不许翻译）。
 *  底色引 theme Token（tpv.bg.layout）——手抄 hex 会被 theme.tokens.test.ts 棘轮当场拦下。 */
function EchoBlock({ text, testid }: { text: string; testid?: string }) {
  return (
    <pre data-testid={testid} style={{ whiteSpace: "pre-wrap", wordBreak: "break-all",
      background: tpv.bg.layout, padding: 12, borderRadius: "var(--tp-radius-lg)", margin: 0 }}>{text}</pre>
  );
}

// ── 新建/编辑弹窗 ─────────────────────────────────────────────────────────────
// 字段 = 后端 PlanCreateIn / plan_update_body 的全部可写位（name/description +
// D279 的 stage/planned_*/actual_*/owner_id）；归档不在这里也不许在这里：PATCH 改不了
// 归档（文件头②），弹窗里放个归档开关就是假门。

/** 原生 datetime-local ↔ ISO。本仓没有 dayjs 直接依赖（ListToolbar 同一条裁定），
 *  所以四个时刻用原生控件：value 是可控字符串，往返如实，不靠控件内部状态。 */
function isoFromLocal(local: string): string | null {
  return timeFromLocalInput(local) ?? null;
}

function PlanFormModal({ open, editing, projectId, moduleId, modulePathMap, onClose, onSaved }: {
  open: boolean;
  editing: PlanOut | null;
  projectId: string;
  /** D211：新建时落在左树当前选中的模块里；未选模块（全部/未分组）= 建到未分组。 */
  moduleId: string | null;
  /** D831：只读展示所属模块全路径（与列表「所属模块」列同一份 modulePathMap）。 */
  modulePathMap: Map<string, string>;
  onClose: () => void;
  onSaved: () => void;
}) {
  // D831：新建「规划&执行」成功后跳 /plans/:id（路由表 app.tsx 已接住）。
  const nav = useNavigate();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  // D279：阶段/计划与实际起止/责任人（datetime-local 字符串，空串 = 没填）
  const [stage, setStage] = useState("");
  const [plannedStart, setPlannedStart] = useState("");
  const [plannedEnd, setPlannedEnd] = useState("");
  const [actualStart, setActualStart] = useState("");
  const [actualEnd, setActualEnd] = useState("");
  const [ownerId, setOwnerId] = useState<string | null>(null);
  // D285：标签
  const [tags, setTags] = useState<string[]>([]);
  // D292：MS 计划表单两个开关
  const [autoStatus, setAutoStatus] = useState(false);
  const [repeatCase, setRepeatCase] = useState(false);
  // S-7：执行完通知（三值，默认「不通知」= 后端列默认 = 存量行为）。
  // 初值写 "none" 而不是从 editing 兜：editing 为 null（新建）时它就是答案本身。
  const [notifyEvent, setNotifyEvent] = useState<PlanNotifyEvent>("none");
  // 0126：执行模式与手动状态（默认值不落进请求体，保持旧创建/编辑 body 逐字不变）
  const [execMode, setExecMode] = useState<"serial" | "parallel">("serial");
  const [manualStatus, setManualStatus] = useState<"prepare" | "underway" | "finished" | "completed" | null>(null);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [membersError, setMembersError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveErr, setSaveErr] = useState<string | null>(null);

  // 每次打开从当前行重置（新建=全空）。
  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setDescription(editing?.description ?? "");
    setStage(editing?.stage ?? "");
    setPlannedStart(timeToLocalInput(editing?.planned_start));
    setPlannedEnd(timeToLocalInput(editing?.planned_end));
    setActualStart(timeToLocalInput(editing?.actual_start));
    setActualEnd(timeToLocalInput(editing?.actual_end));
    setOwnerId(editing?.owner_id ?? null);
    setTags(editing?.tags ?? []);
    setAutoStatus(editing?.automatic_status_update ?? false);
    setRepeatCase(editing?.repeat_case ?? false);
    // S-7：回填后端已存的档位；缺键（旧响应/旧桩）按后端的默认档 none 显示，
    // 不回落成 on_failure —— 那会把一个没配过的计划显示成「只发失败」，是替用户做决定。
    setNotifyEvent(editing?.notify_event ?? "none");
    setExecMode((editing?.execution_mode as "serial" | "parallel" | undefined) ?? "serial");
    setManualStatus(editing?.manual_status ?? null as "prepare" | "underway" | "finished" | "completed" | null);
    setSaveErr(null);
  }, [open, editing]);

  // D279：责任人候选 = 本项目成员（与详情页指派执行人同一来源）。取不到就给空列表 +
  // 一句提示：不编人名，也不把「没取到」演成「项目里没人」。
  useEffect(() => {
    if (!open) return;
    let alive = true;
    setMembersError(false);
    get<{ items: MemberRow[] }>(
      "/projects/" + encodeURIComponent(projectId) + "/members", { silent: true })
      .then((r) => { if (alive) setMembers(r.items); })
      .catch(() => { if (alive) { setMembers([]); setMembersError(true); } });
    return () => { alive = false; };
  }, [open, projectId]);

  const memberOptions = useMemo(
    () => members.map((m) => ({
      value: m.user_id,
      label: m.name || m.account || m.user_id,
    })),
    [members],
  );

  /** D831：返回创建/保存后的行；「规划&执行」拿它跳详情。校验没过同前，返回 null。 */
  async function submit(andRun = false): Promise<PlanOut | null> {
    if (!name.trim()) { message.warning("计划名称必填"); return null; }
    // 先后校验前端先说一句（后端仍会 422，判据不搬家）：datetime-local 的
    // "YYYY-MM-DDTHH:mm" 字符串可直接字典序比较，省一次白跑。
    if (plannedStart && plannedEnd && plannedEnd < plannedStart) {
      message.warning("计划结束不能早于计划开始"); return null;
    }
    if (actualStart && actualEnd && actualEnd < actualStart) {
      message.warning("实际结束不能早于实际开始"); return null;
    }
    setBusy(true);
    setSaveErr(null);
    const schedule = {
      stage: stage.trim() || null,
      planned_start: isoFromLocal(plannedStart),
      planned_end: isoFromLocal(plannedEnd),
      actual_start: isoFromLocal(actualStart),
      actual_end: isoFromLocal(actualEnd),
      owner_id: ownerId,
    };
    let saved: PlanOut | null = null;
    try {
      if (editing) {
        // 六列全部带 `*_set` 哨兵：表单呈现的是「这套计划安排的全貌」，清空也必须发得出去
        // （不带哨兵的 null 会被后端当成「这次不改」，清空就静默失败）。
        saved = await planApi.update(editing.id, {
          project_id: projectId, name: name.trim(), description,
          ...schedule,
          stage_set: true, planned_start_set: true, planned_end_set: true,
          actual_start_set: true, actual_end_set: true, owner_set: true,
          // D285：整单提交标签（表单呈现的是全貌；[] 在这里 = 清空得出去）
          tags,
          automatic_status_update: autoStatus,
          repeat_case: repeatCase,
          // S-7：整单提交，**不带就不发这一键**。这里刻意每条 PATCH 都发（不像 stage 那批
          // 要 `*_set` 哨兵）：三值档没有「清空」，`notify_event: "none"` 就是「关掉」这个
          // 动作本身；若只在用户动过才发，「从『每次执行后』调回『不通知』」会发不出去
          // （后端的 None = 本次不改），那个开关就成了只能开不能关的假门。
          notify_event: notifyEvent,
          // 0126：只在改动时带键（旧整单 PATCH body 逐字不变）
          ...(execMode !== (editing.execution_mode ?? "serial")
            ? { execution_mode: execMode } : {}),
          ...(manualStatus !== (editing.manual_status ?? null)
            ? (manualStatus === null
              ? { manual_status_set: true, manual_status: null }
              : { manual_status: manualStatus }) : {}),
        });
      } else {
        // D211：module_id 只在新建时带（编辑路径不动模块归属——PlanUpdateIn 要 module_set
        // 哨兵才认，弹窗里没有搬模块这一栏，就不许悄悄发一个改不动的字段）。
        saved = await planApi.create({ project_id: projectId, name: name.trim(), description,
          ...schedule, tags,
          automatic_status_update: autoStatus, repeat_case: repeatCase,
          // S-7：与 PATCH 同一条理由——表单是全量语义，新建也如实带上这一档
          // （不带就走后端默认 none，用户选了「每次执行后」却建出一个不通知的计划）。
          notify_event: notifyEvent,
          ...(execMode !== "serial" ? { execution_mode: execMode } : {}),
          ...(manualStatus !== null ? { manual_status: manualStatus } : {}),
          ...(moduleId ? { module_id: moduleId } : {}) });
      }
      message.success(editing ? "已保存" : "测试计划已创建");
      onSaved(); // 重拉当前页：新行在不在这页由后端说了算，不本地插行冒充
      onClose();
      // D831：MS「规划&执行」= 建完直接进计划详情配用例。只在新建成功那一刻跳。
      if (andRun && saved && !editing) nav("/plans/" + saved.id);
      return saved;
    } catch (e) {
      // 409 重名 / 422 的 message 原样上屏——前端不重发明一套判据
      if (e instanceof ApiErr) setSaveErr(e.message);
      return null;
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} size="lg" centered destroyOnHidden
      title={editing ? `编辑计划：${editing.name}` : "创建测试计划"}
      onOk={() => void submit()}
      footer={(
        <>
          <Button onClick={onClose}>取消</Button>
          <Button type="primary" loading={busy} data-testid="plan-save"
            onClick={() => void submit()}>确定</Button>
          {/* D831：MS 的第三颗「规划&执行」。只新建给：编辑时计划已存在，再显示一枚
              同样行为的按钮只是在换说法。跳转在 submit 成功且未编辑时发生。 */}
          {editing ? null : (
            <Button type="primary" loading={busy} data-testid="plan-save-and-run"
              onClick={() => void submit(true)}>规划&amp;执行</Button>
          )}
        </>
      )}>
      {/* D831：MS 创建测试计划弹窗是两列对齐表单（截图 ms-plan-create-dialog.png），
          本站按同一相对顺序摆：名称/所属模块 → 责任人/测试阶段 → 计划起止 → 标签 →
          两个开关 → 描述 → 执行完通知 → 执行模式/手动状态/实际起止（本站独有字段）。
          只改排版与占位文案：所有 data-testid、值、submit 的请求体一字节没动。
          必填红星只标「计划名称」（后端唯一必填）；责任人与测试阶段在 MS 标星，但本站后端
          允许空，标了就成假门，故只对齐版式不对齐星。 */}
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        <div>
          <FieldLabel text="计划名称" required />
          <Input data-testid="plan-field-name" maxLength={200} showCount value={name} autoFocus
            placeholder="请输入测试计划名称" onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <FieldLabel text="所属模块" />
          {/* 只读展示。新建时进 POST 的 module_id 仍是上面那条三元式（moduleId 才有）；
              编辑路径依旧不动模块归属（D211）。这里不新增任何可写入口。 */}
          <Input data-testid="plan-field-module" readOnly
            value={editing
              ? ((editing as PlanRowWithModule).module_id
                ? (modulePathMap.get((editing as PlanRowWithModule).module_id as string)
                  ?? (editing as PlanRowWithModule).module_id as string)
                : "未规划模块")
              : (moduleId ? (modulePathMap.get(moduleId) ?? moduleId) : "未规划模块")}
            placeholder="未规划模块" />
        </div>
        <div>
          <FieldLabel text="责任人" />
          <Select<string | null> data-testid="plan-field-owner" allowClear showSearch
            optionFilterProp="label" style={{ width: "100%" }} value={ownerId}
            placeholder={membersError ? "成员列表没取到，稍后再试" : "请选择负责人"}
            onChange={(v) => setOwnerId(v ?? null)}
            options={memberOptions} />
        </div>
        <div>
          <FieldLabel text="测试阶段" />
          <Input data-testid="plan-field-stage" maxLength={32} value={stage}
            placeholder="如「系统测试」" onChange={(e) => setStage(e.target.value)} />
        </div>
        <div>
          <FieldLabel text="计划开始" />
          <Input type="datetime-local" data-testid="plan-field-planned-start"
            value={plannedStart} onChange={(e) => setPlannedStart(e.target.value)} />
        </div>
        <div>
          <FieldLabel text="计划结束" />
          <Input type="datetime-local" data-testid="plan-field-planned-end"
            value={plannedEnd} onChange={(e) => setPlannedEnd(e.target.value)} />
        </div>
        <div>
          <FieldLabel text="标签" />
          <Select mode="tags" data-testid="plan-field-tags" style={{ width: "100%" }}
            value={tags} placeholder="输入回车添加标签"
            tokenSeparators={[",", "，"]} onChange={(v: string[]) => setTags(v)} />
        </div>
        <div />
        <div style={{ gridColumn: "1 / -1", display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          <div>
            <Space size={8}>
              <Switch data-testid="plan-field-auto-status" checked={autoStatus}
                onChange={(v) => setAutoStatus(v)} />
              <Typography.Text>自动更新状态</Typography.Text>
              <Tooltip title="自动化用例（接口/场景）在计划内执行后，自动更新关联功能用例的用例状态">
                <Typography.Text type="secondary">?</Typography.Text>
              </Tooltip>
            </Space>
          </div>
          <div>
            <Space size={8}>
              <Switch data-testid="plan-field-repeat-case" checked={repeatCase}
                onChange={(v) => setRepeatCase(v)} />
              <Typography.Text>允许关联重复用例</Typography.Text>
              <Tooltip title="是否允许同一个测试计划中多次关联相同用例">
                <Typography.Text type="secondary">?</Typography.Text>
              </Tooltip>
            </Space>
          </div>
        </div>
        <div style={{ gridColumn: "1 / -1" }}>
          <FieldLabel text="描述" />
          <Input.TextArea data-testid="plan-field-description" rows={2} value={description}
            placeholder="请输入内容" onChange={(e) => setDescription(e.target.value)} />
        </div>
        {/* S-7：执行完通知。三选一而不是开关 —— 后端的列就是三值
            （backend/app/modules/testplan/models.py 的 PLAN_NOTIFY_EVENTS：none/on_failure/always），
            做成布尔只能表达其中两档，而「通过也要知道」与「只想知道失败」是两批不同的人。
            接收人**不在这里配**：口径固定是「计划关注人 + 这次的执行人」（hooks.py
            _notify_plan_watchers 口径 ③），把它做成一个选择器会让人以为能指定别人，
            而那个能力并不存在——假门比少一个开关更坏。 */}
        <div style={{ gridColumn: "1 / -1" }}>
          <Space size={8}>
            <Typography.Text>执行完通知</Typography.Text>
            <Tooltip title="执行结束后给计划关注人和执行人各发一条站内消息。">
              <Typography.Text type="secondary">?</Typography.Text>
            </Tooltip>
          </Space>
          <div>
            <Radio.Group data-testid="plan-field-notify-event" value={notifyEvent}
              onChange={(e) => setNotifyEvent(e.target.value as PlanNotifyEvent)}
              options={[
                { value: "none", label: "不通知" },
                { value: "on_failure", label: "仅执行失败时" },
                { value: "always", label: "每次执行后" },
              ]} />
          </div>
        </div>
        {/* 以下四个是本站已有、MS 弹窗没有的字段：执行模式/手动状态/实际起止。
            按同两列网格接着摆，不删字段（删了就是功能倒退）。 */}
        <div>
          <FieldLabel text="执行模式" />
          <Select data-testid="plan-field-execution-mode" style={{ width: "100%" }}
            value={execMode} options={EXEC_MODE_OPTIONS}
            onChange={(v) => setExecMode(v as "serial" | "parallel")} />
        </div>
        <div>
          <FieldLabel text="手动状态" />
          <Select allowClear data-testid="plan-field-manual-status" style={{ width: "100%" }}
            value={manualStatus ?? undefined} placeholder="未设置"
            options={MANUAL_STATUS_OPTIONS}
            onChange={(v) => setManualStatus((v ?? null) as "prepare" | "underway" | "finished" | "completed" | null)} />
        </div>
        <div>
          <FieldLabel text="实际开始" />
          <Input type="datetime-local" data-testid="plan-field-actual-start"
            value={actualStart} onChange={(e) => setActualStart(e.target.value)} />
        </div>
        <div>
          <FieldLabel text="实际结束" />
          <Input type="datetime-local" data-testid="plan-field-actual-end"
            value={actualEnd} onChange={(e) => setActualEnd(e.target.value)} />
        </div>
      </div>
      {saveErr && (
        <Alert style={{ marginTop: 12 }} type="error" showIcon closable data-testid="plan-save-error" message="后端拒绝（原话回显）"
          description={<EchoBlock text={saveErr} testid="plan-save-error-text" />}
          onClose={() => setSaveErr(null)} />
      )}
    </ModalShell>
  );
}

// ── 页体 ─────────────────────────────────────────────────────────────────────

/** D1073：左树搜索（对位 MS TestPlanNodeTree.vue 的 filterText）：按模块名、不区分大小写
 *  的子串匹配，**只过滤已经拉到的树，不发新请求**（树本来就一次拉全量，MS 的 el-tree
 *  filter 也是本地动作）。命中节点连同它的祖先保留——祖先不留，匹配行无处可挂；
 *  没命中的兄弟按同一规则递归裁掉。空关键词原样返回，不改变无搜索时的树。
 *  与接口等页 ModuleTree.tsx:171 的 filterTree 同一条规则，此处不共用是因为计划树
 *  的节点形状是 PlanModuleNode（plan_count 计数），与那边的 ModNode 不同形。 */
function filterPlanModules(nodes: PlanModuleNode[], kw: string): PlanModuleNode[] {
  if (!kw) return nodes;
  const out: PlanModuleNode[] = [];
  for (const n of nodes) {
    const kids = filterPlanModules(n.children ?? [], kw);
    if (n.name.toLowerCase().includes(kw) || kids.length) out.push({ ...n, children: kids });
  }
  return out;
}

/** 搜索态展开的全部 key：命中行藏在折叠的父模块里等于没搜到（MS 同款强制展开）。 */
function planModuleKeys(nodes: PlanModuleNode[]): string[] {
  return nodes.flatMap((n) => [n.id, ...planModuleKeys(n.children ?? [])]);
}

function PlansPanel() {
  const { project, user } = useAuth();
  const projectId = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const mayRead = can(perms, "testplan:plan:read");
  const canCreate = can(perms, "testplan:plan:create");
  const canUpdate = can(perms, "testplan:plan:update");
  const canDelete = can(perms, "testplan:plan:delete");
  // 归档权限位是 :manage——拿 :update 当归档门是本页最贵的一位错（后端 plan_archive 收 manage）。
  const canManage = can(perms, "testplan:plan:manage");
  // 单行执行权限位（后端 plan_execute 收 testplan:plan:execute，与批量执行同尺）。
  const canExecute = can(perms, "testplan:plan:execute");
  // D1070：MS 计划列表「查看报告」入口（simpleOperators 的 view_report，READ+EDIT）。
  // 本地落到计划详情的报告页签（?tab=reports 深链），报告本体仍按 report:read 分流。
  const canReportRead = can(perms, "testplan:report:read");

  // 行入口：6b 已落地 /plans/:id（app.tsx 真路由），名称恢复为链接——当初不挂链接的
  // 唯一原因是 catch-all 会把人弹回工作台，那条前提已随 6b 路由消失（⑬ 同批翻）。
  const nav = useNavigate();
  // D275：当前页的状态/规模摘要（plan_id → 摘要）。**不逐行拉 /status**（N+1），
  // 一次 /plan-status-batch 拿齐；失败时清空并亮提示条，绝不把「没取到」画成 0。
  const [summaries, setSummaries] = useState<Record<string, PlanStatusSummary>>({});
  const [summaryError, setSummaryError] = useState(false);
  // 页码状态只有这一份 useState（不进 URL、不进 localStorage——一页两把真相的老账）。
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(50); // = 后端 PlanListIn 的 size 默认，起步不钳不漂
  const [modal, setModal] = useState<{ editing: PlanOut | null } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // D563：行内定时任务抽屉的目标行（null = 关）。open 只认它是否为空，不另设布尔。
  const [scheduleRow, setScheduleRow] = useState<PlanRow | null>(null);
  // D209：批量删的勾选集。只存 id（不存行对象——行对象会随刷新变成陈旧副本）。
  const [selected, setSelected] = useState<string[]>([]);
  // D395：表头「选择所有数据 / 选择可见数据」（与场景页 D291 同口径）。
  // 用筛选指纹判定是否换了筛选——变了就退出全选模式，绝不拿旧条件的 id 批量删新结果集。
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);
  const selAllRef = useRef(false);
  const selAllSigRef = useRef("");
  // D211：左树过滤。all = 不过滤；unassigned = 只看未分组；module = 该模块整棵子树。
  // 一个 useState 装三种过滤态（不是三把互相能打架的开关）。
  type ModuleFilter = { kind: "all" } | { kind: "unassigned" } | { kind: "module"; id: string };
  const [filter, setFilter] = useState<ModuleFilter>({ kind: "all" });
  const [tree, setTree] = useState<PlanModuleTree | null>(null);
  // D1073：左树搜索关键词（本地过滤，不进取数轴——不改变列表请求，也不是第四种过滤态）。
  const [moduleKeyword, setModuleKeyword] = useState("");
  // D212：高级搜索条件（§11.5.1 / D47-a 铺到计划页）。字段由后端 filter_meta 给，
  // 前端不列字段名；条件与左树模块过滤是**两个独立入口**（后端同样分开接）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  // D231：只看我关注（视图轴，后端 followed_by_me；不是高级搜索字段）。
  const [followedOnly, setFollowedOnly] = useState(false);
  // D285：标签精确筛选——tagText 是输入框现值，tagKw 是已提交值（回车/清空才进 load
  // 依赖）；空/全空白 = 参数不上线。
  const [tagText, setTagText] = useState("");
  const [tagKw, setTagKw] = useState("");
  const [colPref, setColPref] = useColumnPrefs("plan", PLAN_COL_CHOICES.map((c) => c.key));
  // D424①：窄档（<1440，useNarrowColumns 的断点与 runs/reports 同源）只收两列——
  // 进度 132 + 计划结束 150 = 282px，见下方列数组里的两处 narrowCols 门。
  const narrowCols = useNarrowColumns();
  // D1133：≤1200 窄档同场景/api（D733）口径：左树 288 进 Drawer，只剩 120 的「模块树」入口，
  // 把列表从 526 宽放回 694（1024 展开实测，见 web/.tmp/r6-api-auto-measure-plans-after-d1133.mjs）。
  const narrow = useNarrowLayout();
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);
  // D1671：MS 计划列表左树列是 .drag-bar 可拖的（track/plan/1 实测 ms-aside-node-tree 279 宽）。
  // 本地计划列表左树同口径用 useResizableSide（px 宽，default 288=metrics.asideW，200–480）。
  // 窄档（≤1200）树收进 120 宽的「模块树」抽屉入口，不渲染把手（enabled=false）。
  const treeResize = useResizableSide({
    storageKey: "plans.tree.width",
    defaultWidth: themeMetrics.asideW,
    projectId,
    label: "调整计划模块树宽度",
    enabled: !narrow,
  });

  // D709：MS「所属模块」列画的是模块全路径（TestPlanList.vue:213-222 nodePath 取
  // nodePathMap.get(row.nodeId)；nodePathMap 来自 moduleOptions 的 path）。计划模块树
  // 的 PlanModuleNode 没有 path 字段（api/plan.ts:484-492），前端按 MS NodeTree.js:2-11
  // buildNodePath 的拼法（option.path = option.path + "/" + node.name）递归算一份。
  // 树没取到 / 模块已被删 → 查不到，画「—」不编路径。
  const modulePathMap = useMemo(() => {
    const map = new Map<string, string>();
    const walk = (nodes: PlanModuleNode[], prefix: string): void => {
      for (const n of nodes) {
        const path = prefix + "/" + n.name;
        map.set(n.id, path);
        walk(n.children ?? [], path);
      }
    };
    if (tree) walk(tree.nodes, "");
    return map;
  }, [tree]);

  const loadTree = useCallback(async (): Promise<void> => {
    try {
      setTree(await planApi.moduleTree(projectId));
    } catch {
      // 树取不到不拦列表：左树缺席时列表仍可用（只是不能按模块过滤），不编一棵空树冒充。
      setTree(null);
    }
  }, [projectId]);
  useEffect(() => { if (mayRead) void loadTree(); }, [mayRead, loadTree]);

  /** 当前选中的模块节点（改名/删除/新建子模块的靶子；未选模块 = null）。 */
  function findModule(nodes: PlanModuleNode[], id: string): PlanModuleNode | null {
    for (const n of nodes) {
      if (n.id === id) return n;
      const hit = findModule(n.children ?? [], id);
      if (hit) return hit;
    }
    return null;
  }

  /** D689：把计划模块树摊平成「移动到模块」下拉的选项（缩进表层级，与 shared/moduleTree.ts
   *  的 flatten 同款观感）。计划树是 PlanModuleNode（plan_count 计数），与 ModNode 不同形，
   *  不复用 shared 那份——它要 status/count 两枚计划树没有的键。 */
  function flattenPlanModules(nodes: PlanModuleNode[], depth = 0): { value: string; label: string }[] {
    return nodes.flatMap((n) => [
      { value: n.id, label: "　".repeat(depth) + n.name },
      ...flattenPlanModules(n.children ?? [], depth + 1),
    ]);
  }
  const activeModule = filter.kind === "module" && tree
    ? findModule(tree.nodes, filter.id) : null;

  function pickFilter(next: ModuleFilter): void {
    setFilter(next);
    setCurrent(1); // 换过滤必然换结果集，停在第 3 页看新过滤的空白页是假空表
    if (narrow) setTreeDrawerOpen(false); // D1133：窄屏 Drawer 里选完即收，树不挡住列表
  }

  /** 取数轴：左树过滤 / 高级条件 / 关注 / 标签 / 页码。 */
  type PlansQuery = {
    projectId: string;
    filter: ModuleFilter;
    advFilter: FilterDoc;
    followedOnly: boolean;
    tagKw: string;
    current: number;
    pageSize: number;
  };

  // 取数交给 shared/useServerList（Batch 1，2026-12-08）：请求形状与既有口径逐字一致；
  // mayRead 为假时整块不取数（enabled=false），与旧 `if (mayRead) void reload()` 同义。
  const query = useMemo<PlansQuery>(() => ({
    projectId, filter, advFilter, followedOnly, tagKw, current, pageSize,
  }), [projectId, filter, advFilter, followedOnly, tagKw, current, pageSize]);

  /** D395：列表条件的唯一组装点——列表取数与「选择所有数据」的翻页拉取共用。
   *  axes 由调用方给（列表取数传自己的 query 快照，全选翻页传当前 state 的同构对象）。 */
  const buildListQuery = useCallback((sizeArg: number, currentArg: number, axes: PlansQuery) => ({
    project_id: axes.projectId, size: sizeArg, current: currentArg,
    // D211：左树过滤两键与后端 PlanListIn 逐字（module_id = 整棵子树；unassigned = 未分组）
    ...(axes.filter.kind === "module" ? { module_id: axes.filter.id } : {}),
    ...(axes.filter.kind === "unassigned" ? { unassigned: true } : {}),
    // 空条件不拼参数：留一条 filter= 在 URL 上是骗人的参数（api.tsx 同款口径）。
    ...(isFilterEmpty(axes.advFilter) ? {} : { filter: JSON.stringify(axes.advFilter) }),
    // D231：攒参也只在这个开关打开时出现（关掉 = 后端不筛，不是 followed_by_me=false）。
    ...(axes.followedOnly ? { followed_by_me: true } : {}),
    // D285：标签精确筛选（后端 FIND_IN_SET）；空/全空白 = 不过滤。
    ...(axes.tagKw.trim() ? { tag: axes.tagKw.trim() } : {}),
  }), []);
  /** 筛选指纹：全选模式只对「按下全选时的那套条件」负责；任何筛选变化都退出。 */
  const filterSig = JSON.stringify([projectId, filter, isFilterEmpty(advFilter) ? null : advFilter,
    followedOnly, tagKw]);

  // D417（规范 §8）：空态说「被筛空」还是「真没有」，判据必须与 buildListQuery 同一批轴——
  // 两处各写一遍三元早晚分叉，分叉的样子就是「嘴上说被筛了，手却递给你一枚新建」。
  // 读的全是**已提交**值：tagKw 而非 tagText（输入框现值没回车不进 load，筛不了任何东西）。
  const isFiltered = filter.kind !== "all" || !isFilterEmpty(advFilter) || followedOnly || Boolean(tagKw.trim());

  /** 清掉 isFiltered 读过的一切——按钮说「清除筛选」就得真清干净，留一条是骗人。 */
  function clearAllFilters(): void {
    pickFilter({ kind: "all" }); // pickFilter 自己回第 1 页
    setAdvFilter(emptyFilter());
    setFollowedOnly(false);
    setTagText("");
    setTagKw("");
  }

  // D395：换筛选 = 换集合，退出全选模式并清空。从旧 load 里搬出来单独成 effect：
  // 它只依赖筛选指纹，不该跟取数成败绑定。
  useEffect(() => {
    if (selAllRef.current && selAllSigRef.current !== filterSig) {
      selAllRef.current = false;
      setSelAll(false);
      setSelected([]);
    }
  }, [filterSig]);

  const { rows, total, loading, error: loadError, reload, setRows } = useServerList({
    query,
    enabled: mayRead,
    load: async (q) => {
      const page = await planApi.list(buildListQuery(q.pageSize, q.current, q));
      // total 只从响应来，永不由 items.length 客户端现攒；缺键 → null → ListPager 整块不渲染。
      return { items: page.items, total: page.total ?? null };
    },
    errorText: "测试计划列表加载失败",
  });

  // ── 拖拽排序（2026-12-11）：把 fromId 挪到 toId 的位置，整批提交（只传本次可见的行）──
  async function moveTo(fromId: string, toId: string): Promise<void> {
    const ids = rows.map((r) => r.id);
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    try {
      await planApi.sort({ project_id: projectId, ids });
      await reload(); // 以服务端返回的权威序重画
      message.success("顺序已保存");
    } catch { /* toast 已在 client 弹 */ }
  }

  // D275：状态/进度/通过率/用例数一次批量取（依赖 rows 身份：列表任何刷新都会重算，
  // 归档返回的新行也会让摘要跟着更新）。空页不发请求；失败只清摘要 + 亮提示条。
  useEffect(() => {
    if (!mayRead || rows.length === 0) { setSummaries({}); setSummaryError(false); return; }
    let alive = true;
    setSummaryError(false);
    planApi.statusBatch(projectId, rows.map((r) => r.id)).then((out) => {
      if (!alive) return;
      setSummaries(Object.fromEntries(out.items.map((it) => [it.plan_id, it])));
    }).catch(() => {
      if (!alive) return;
      setSummaries({});
      setSummaryError(true);
    });
    return () => { alive = false; };
  }, [mayRead, projectId, rows]);

  const upsert = (row: PlanOut): void => setRows((prev) => {
    const i = prev.findIndex((r) => r.id === row.id);
    if (i < 0) return prev; // 归档返回的行一定在表里；不在就不演「凭空多一行」
    const next = [...prev];
    // 归档/改名回执是 PlanOut（不回答 D231 的关注态）：保留本行已读到的 followed，
    // 不让一次归档把星标抹成「未关注」——那是后端没答过的。
    next[i] = { ...row, followed: prev[i].followed };
    return next;
  });

  function archiveOne(row: PlanOut): void {
    Modal.confirm({
      centered: true,
      title: `归档计划「${row.name}」？`,
      content: "归档是终态：归档后计划不再参与执行编排，且**没有反归档入口**（重复归档后端会 409）。",
      okText: "归档", okButtonProps: { danger: true, "data-testid": "plans-archive-ok" }, cancelText: "取消",
      onOk: async () => {
        setBusyId(row.id);
        try {
          upsert(await planApi.archive(row.id, { project_id: projectId }));
          message.success("已归档");
        } catch { /* toast 已在 client 弹 */ } finally { setBusyId(null); }
      },
    });
  }

  // D208：复制计划。非破坏性，不弹确认框（MS 列表的 copy 也是点一下就走）；
  // 复制完重新取列表——新计划按 id 序可能不在当前页，前端不许自己往 rows 里塞一行
  // 凭空位置，交给后端列表说话（upsert 只用于原地更新已有行）。
  async function copyOne(row: PlanOut): Promise<void> {
    setBusyId(row.id);
    try {
      const copied = await planApi.copy(row.id, { project_id: projectId });
      message.success(`已复制为「${copied.name}」`);
      await reload();
    } catch { /* toast 已在 client 弹 */ } finally { setBusyId(null); }
  }

  /** 单行执行（对位 MS opt-before 的播放钮）：复用批量执行同一个后端入口
   *  POST /plans/{id}/execute（不新造写路径）。已归档行 UI 禁用（后端对归档也 409 拒绝）。 */
  async function runOne(row: PlanRow): Promise<void> {
    setBusyId(row.id);
    try {
      const out = await planApi.execute(row.id, { project_id: projectId, plan_id: row.id });
      message.success(`已投出 ${out.submitted} 个对象` + (out.skipped > 0 ? `，跳过 ${out.skipped} 个` : ""));
    } catch { /* toast 已在 client 弹 */ } finally { setBusyId(null); }
  }

  function removeOne(row: PlanOut): void {
    Modal.confirm({
      centered: true,
      title: `删除计划「${row.name}」？`,
      content: "删除会级联删掉该计划的用例关联与已生成的计划报告（后端一条事务）。不可恢复。",
      okText: "删除", okButtonProps: { danger: true, "data-testid": "plans-delete-ok" }, cancelText: "取消",
      onOk: async () => {
        setBusyId(row.id);
        try {
          await planApi.remove(row.id, { project_id: projectId });
          message.success("已删除");
          setRows((prev) => prev.filter((r) => r.id !== row.id));
          setSelected((prev) => prev.filter((id) => id !== row.id));
        } catch { /* toast 已在 client 弹 */ } finally { setBusyId(null); }
      },
    });
  }

  // ── D395：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）───────────────
  /** 只选当前页（MS 的「选择可见数据」） */
  function pickVisible(on: boolean): void {
    selAllRef.current = false;
    setSelAll(false);
    setSelected(on ? rows.map((r) => r.id) : []);
  }
  async function selectAllData(): Promise<void> {
    setSelAllBusy(true);
    try {
      const { ids, truncated } = await fetchAllIds(
        async (cur) => {
          const page = await planApi.list(buildListQuery(200, cur, query));
          return { items: page.items, total: page.total ?? null };
        },
        (r) => r.id,
      );
      selAllRef.current = true;
      selAllSigRef.current = filterSig;
      setSelAll(true);
      setSelected(ids);
      if (truncated) message.warning("一次最多全选 " + MAX_SELECT_ALL + " 条，请先用筛选缩小范围");
      else message.success("已选择当前筛选下的 " + ids.length + " 个计划");
    } catch {
      // client 已统一提示；保持原选择不动
    } finally {
      setSelAllBusy(false);
    }
  }
  /** 批量动作成功后清空选择并退出全选模式 */
  function clearSel(): void {
    selAllRef.current = false;
    setSelAll(false);
    setSelected([]);
  }

  // D209：批量删。全有或全无在后端（任一 id 不在本项目 → 404 整批不动）；
  // 前端只负责「确认一次 + 成功后清勾选 + 重取列表」——不许本地先删几行演成功。
  function batchRemove(): void {
    const ids = [...selected];
    Modal.confirm({
      centered: true,
      title: `删除选中的 ${ids.length} 个计划？`,
      content: "删除会级联删掉这些计划的用例关联、执行结论与已生成报告（后端一条事务）。不可恢复。",
      okText: "删除", okButtonProps: { danger: true, "data-testid": "plans-batch-delete-ok" }, cancelText: "取消",
      onOk: async () => {
        try {
          await planApi.batchDelete({ project_id: projectId, plan_ids: ids });
          message.success(`已删除 ${ids.length} 个计划`);
          clearSel();
          await reload();
        } catch { /* toast 已在 client 弹 */ }
      },
    });
  }

  // ── D689：批量执行 / 批量归档 / 批量移动 ──────────────────────────────────
  // 后端只有单行入口（execute/archive/update 都带 plan_id），批量=前端按勾选串行调用、
  // 逐条记账（shared/batchRun 的 runEach/announceBatch，与全站列表同口径）：不吞失败、
  // 不假装整批成功。归档是终态（已归档再归档 409），批量归档只对未归档行发起。

  const [batchBusy, setBatchBusy] = useState(false);
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState<string | null>(null);
  // 0126：批量定时（cron 弹窗）与行内状态/定时开关
  const [batchScheduleOpen, setBatchScheduleOpen] = useState(false);
  const [batchCron, setBatchCron] = useState("");
  const [batchScheduleErr, setBatchScheduleErr] = useState<string | null>(null);

  async function setManualStatusOf(row: PlanRow, next: string | null): Promise<void> {
    setBusyId(row.id);
    try {
      upsert(await planApi.update(row.id, {
        project_id: projectId,
        manual_status_set: true,
        manual_status: next as "prepare" | "underway" | "finished" | "completed" | null,
      }));
    } catch { /* toast 已在 client 弹 */ } finally { setBusyId(null); }
  }

  async function toggleSchedule(row: PlanRow): Promise<void> {
    if (!row.schedule_task_id) return;
    setBusyId(row.id);
    try {
      const next = row.schedule_enabled ? 0 : 1;
      await rebindTask(row.schedule_task_id, {
        project_id: projectId, task_id: row.schedule_task_id, enabled: next,
      } as Parameters<typeof rebindTask>[1]);
      upsert({ ...row, schedule_enabled: next === 1 });
      message.success(next === 1 ? "定时已启用" : "定时已停用");
    } catch { /* toast 已在 client 弹 */ } finally { setBusyId(null); }
  }

  async function batchSchedule(): Promise<void> {
    const cron = batchCron.trim();
    if (!cron) { setBatchScheduleErr("cron 不能为空（5 段式，如 0 2 * * *）"); return; }
    const targets = rows.filter((r) => selected.includes(r.id) && !r.archived);
    if (targets.length === 0) { setBatchScheduleErr("选中的计划均已归档，无法设置定时"); return; }
    setBatchBusy(true); setBatchScheduleErr(null);
    try {
      const res = await runEach(targets, async (r) => {
        await post("/schedule-tasks", {
          project_id: projectId, name: `${r.name} 定时`, subject_type: "plan",
          subject_id: r.id, cron, enabled: 1, notify_channel_ids: [],
        });
      }, (r) => r.id, (r) => r.name);
      if (!res.failed.length) {
        message.success(`已为 ${targets.length} 个计划创建定时任务`);
        setBatchScheduleOpen(false); setBatchCron(""); clearSel(); void reload();
      } else {
        const first = res.failed[0];
        setBatchScheduleErr(`有 ${res.failed.length} 个计划没创建成功（如「${first.label}」：${first.reason}）`);
      }
    } catch { /* toast 已在 client 弹 */ } finally { setBatchBusy(false); }
  }

  /** 批量执行：逐个计划 POST /plans/{id}/execute。后端不答整体成败——投出去几条、几条
   *  没投出去（及原因）都在 items 里，前端把「计划级」的投出/跳过汇总成人话，不谎称全成。 */
  function batchExecute(): void {
    const ids = [...selected];
    let chosenMode: "follow" | "serial" | "parallel" = "follow";
    Modal.confirm({
      centered: true,
      title: `执行选中的 ${ids.length} 个计划？`,
      content: (
        <Space direction="vertical" size={8}>
          <Typography.Text>
            对每个计划内全部可运行对象各投一次执行；已归档计划会被跳过（后端 409）。逐条回报投出/跳过。
          </Typography.Text>
          <div>
            <Typography.Text strong>执行模式：</Typography.Text>
            <Radio.Group defaultValue="follow" data-testid="plans-batch-exec-mode"
              onChange={(e) => { chosenMode = e.target.value as "follow" | "serial" | "parallel"; }}>
              <Radio value="follow">跟随各计划配置</Radio>
              <Radio value="serial">串行</Radio>
              <Radio value="parallel">并行</Radio>
            </Radio.Group>
          </div>
        </Space>
      ),
      okText: "执行", okButtonProps: { "data-testid": "plans-batch-execute-ok" }, cancelText: "取消",
      onOk: async () => {
        setBatchBusy(true);
        try {
          let submitted = 0; let skipped = 0; const skippedNames: string[] = [];
          const res = await runEach(ids, async (id) => {
            // 选了串/并行才先 PATCH 该计划的执行配置（默认跟随 = 零 PATCH，保持旧形状）
            if (chosenMode !== "follow") {
              await planApi.update(id, { project_id: projectId, execution_mode: chosenMode });
            }
            const out = await planApi.execute(id, { project_id: projectId, plan_id: id });
            submitted += out.submitted; skipped += out.skipped;
            if (out.skipped > 0) {
              const name = rows.find((r) => r.id === id)?.name ?? id;
              skippedNames.push(name);
            }
          }, (id) => id, (id) => id);
          if (!res.failed.length) {
            message.success(`已投出 ${submitted} 个对象` + (skipped > 0 ? `，跳过 ${skipped} 个（${skippedNames.join("、")}）` : ""));
          } else {
            const first = res.failed[0];
            message.warning(`投出 ${submitted} 个对象；${res.failed.length} 个计划没投出去（如「${first.label}」：${first.reason}）`);
          }
          clearSel();
        } catch { /* toast 已在 client 弹 */ } finally { setBatchBusy(false); }
      },
    });
  }

  /** 批量归档：逐个计划 POST /plans/{id}/archive。归档是终态、无反归档；已归档的行后端
   *  409 already_archived，runEach 会把它记成失败并如实报（不静默吞）。只对未归档行发起。 */
  function batchArchive(): void {
    const targets = rows.filter((r) => selected.includes(r.id) && !r.archived);
    if (targets.length === 0) { message.info("选中的计划都已归档"); return; }
    Modal.confirm({
      centered: true,
      title: `归档选中的 ${targets.length} 个计划？`,
      content: "归档是终态：归档后不再参与执行编排，且没有反归档入口（已归档的会被后端 409 跳过）。",
      okText: "归档", okButtonProps: { danger: true, "data-testid": "plans-batch-archive-ok" }, cancelText: "取消",
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets, async (r) => { upsert(await planApi.archive(r.id, { project_id: projectId })); },
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已归档");
          clearSel();
        } catch { /* toast 已在 client 弹 */ } finally { setBatchBusy(false); }
      },
    });
  }

  /** 批量移动：逐个计划 PATCH /plans/{id}（module_set=true + module_id）。module_id=null
   *  = 移出到未分组（后端 module_set 哨兵语义）。成功后清勾选并重取列表（模块归属变了，
   *  左树计数也要刷新）。 */
  async function batchMove(): Promise<void> {
    const ids = [...selected];
    setBatchBusy(true);
    try {
      const res = await runEach(ids, async (id) => {
        const body: PlanUpdateBody = { project_id: projectId, module_set: true, module_id: moveTarget };
        upsert(await planApi.update(id, body));
      }, (id) => id, (id) => id);
      announceBatch(res, "已移动");
      setMoveOpen(false);
      setMoveTarget(null);
      clearSel();
      await reload();
    } catch { /* toast 已在 client 弹 */ } finally { setBatchBusy(false); }
  }

  // D211：模块管理（新建 / 改名 / 删除）。都在左树工具栏上，权限位与计划本体同族
  // （create/update/delete），缺位不渲染。
  function addModule(): void {
    let value = "";
    Modal.confirm({
      centered: true,
      title: activeModule ? `在「${activeModule.name}」下新建子模块` : "新建根模块",
      content: <Input data-testid="plan-module-name-input" placeholder="模块名称" maxLength={200}
        onChange={(e) => { value = e.target.value; }} />,
      okText: "创建", okButtonProps: { "data-testid": "plan-module-name-ok" }, cancelText: "取消",
      onOk: async () => {
        if (!value.trim()) { message.warning("模块名称必填"); throw new Error("empty"); }
        await planApi.createModule({ project_id: projectId,
          parent_id: activeModule ? activeModule.id : null, name: value.trim() });
        message.success("模块已创建");
        await loadTree();
      },
    });
  }

  function renameModule(m: PlanModuleNode): void {
    let value = m.name;
    Modal.confirm({
      centered: true,
      title: `重命名模块「${m.name}」`,
      content: <Input data-testid="plan-module-rename-input" defaultValue={m.name} maxLength={200}
        onChange={(e) => { value = e.target.value; }} />,
      okText: "保存", okButtonProps: { "data-testid": "plan-module-rename-ok" }, cancelText: "取消",
      onOk: async () => {
        if (!value.trim()) { message.warning("模块名称必填"); throw new Error("empty"); }
        await planApi.updateModule(m.id, { project_id: projectId, name: value.trim() });
        message.success("模块已改名");
        await loadTree();
      },
    });
  }

  function removeModule(m: PlanModuleNode): void {
    Modal.confirm({
      centered: true,
      title: `删除模块「${m.name}」？`,
      content: "模块下还有子模块或计划时后端会拒绝（409）——本操作不会连计划一起删。",
      okText: "删除", okButtonProps: { danger: true, "data-testid": "plan-module-delete-ok" },
      cancelText: "取消",
      onOk: async () => {
        await planApi.deleteModule(m.id, { project_id: projectId });
        message.success("模块已删除");
        if (filter.kind === "module" && filter.id === m.id) pickFilter({ kind: "all" });
        await loadTree();
      },
    });
  }

  // D231：关注/取关。回执带操作后的真实状态（幂等），本页只把行上的 followed 改成
  // 后端答的那一位；在「我关注的」视图里取关 = 该行不再属于结果集，重取列表（不本地
  // 删行冒充过滤——分页总数得由后端重算）。
  async function toggleFollow(row: PlanRow): Promise<void> {
    setBusyId(row.id);
    try {
      const out = row.followed
        ? await planApi.unfollow(row.id, { project_id: projectId })
        : await planApi.follow(row.id, { project_id: projectId });
      if (followedOnly && !out.following) {
        await reload();
      } else {
        setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, followed: out.following } : r)));
      }
      message.success(out.following ? "已关注" : "已取消关注");
    } catch { /* toast 已在 client 弹 */ } finally { setBusyId(null); }
  }

  const toTreeData = (nodes: PlanModuleNode[]): DataNode[] => nodes.map((n) => ({
    key: n.id,
    title: (
      <span data-testid={"plan-module-node-" + n.id}>
        {n.name} <Typography.Text type="secondary" className="tp-text-sm">({n.plan_count})</Typography.Text>
      </span>
    ),
    children: toTreeData(n.children ?? []),
  }));

  // D1073：搜索只裁左树（命中 + 祖先），列表取数轴（filter）一个字段都不动。
  const moduleKw = moduleKeyword.trim().toLowerCase();
  const shownModules = useMemo(
    () => filterPlanModules(tree?.nodes ?? [], moduleKw), [tree, moduleKw]);

  // 高级搜索的候选值：模块树本来就在手里，直接摊平成 id 选项（不去拉第二遍）；
  // created_by/updated_by 没有等价词表可复用 → 不给候选，按原值精确匹配（面板底部已写明）。
  const filterValueOptions = useMemo<Record<string, Option[]>>(() => {
    const modules: Option[] = [];
    const walk = (nodes: PlanModuleNode[]): void => nodes.forEach((n) => {
      modules.push({ label: n.name, value: n.id });
      walk(n.children ?? []);
    });
    walk(tree?.nodes ?? []);
    return { module_id: modules };
  }, [tree]);

  // defaultHidden 不在 antd 的列类型里（它是 applyColumnPrefs 读的「首屏收起」标记），
  // 所以列数组按 runs.tsx 那套注记写，key 与 PLAN_COL_CHOICES 逐字一致。
  const columns: Array<ColumnsType<PlanRow>[number] & { defaultHidden?: boolean }> = [
    // 名称必须给显式宽：全部列的固定宽之和（2400+）远超 1440 视口的可用宽，
    // 无宽列会被 table-layout:fixed 压成 0（2026-11-24 真机：表头只剩「描述」，名称整列消失）。
    // 表在卡内横向滚动（.tp-fill-body .ant-table-content 的 overflow:auto），仍不写 scroll.x——
    // 它会让 rc-table 多插一条隐藏的 measure-row（Table.js:501），把 tbody 的勾选框数从 2 变成 3；
    // 保底宽度由 AdminTable 现算列宽和走 CSS 给。吸左/吸右只靠 sticky 类，不依赖它。
    // R2 D829：按 1440 展开态实测（容器 942）重新分配列宽：名称 200 → 状态 96 → 测试阶段 100
    // → 测试进度 132 → 所属项目 110 → 操作 220 = 858（D991 对齐 MS operator-width="220px"；
    // 保底刚好 ≤942，不横向滚，真机 1440/1280/1152/1024 两态量 sw==cw）。
    { title: "名称", dataIndex: "name", key: "name", width: 200, fixed: "left",
      render: (v: string, r) => (
        // 6b 已把 /plans/:id 接成真路由（app.tsx），点名字真去详情页——⑬ 当初钉住「暂不
        // 可点」的前提（catch-all 静默弹回工作台）随路由落地消失，入口与测试同批翻。
        <span style={{ display: "inline-flex", alignItems: "center", gap: 2 }}>
          {/* plans-row-<id> 是行身份锚点（测试按它认行）；plans-open-<id> 保留「打开计划」
              的入口锚点——MS 列表点计划名进详情，与旧主操作「打开」同一个目标 /plans/:id。 */}
          <a data-testid={"plans-row-" + r.id} onClick={() => nav("/plans/" + r.id)}>
            <span data-testid={"plans-open-" + r.id}>{v}</span>
          </a>
        </span>
      ) },
    { title: "描述", dataIndex: "description", key: "description", ellipsis: true, width: 220,
      defaultHidden: true, render: (v: string | null) => v ?? "—" },
    // D285：标签列最多画两枚 + 「+N」（Tooltip 给全量）；空画「—」，不画空 Tag。
    { title: "标签", key: "tags", width: 150, defaultHidden: true,
      render: (_: unknown, r) => {
        const ts = r.tags ?? [];
        if (!ts.length) return <Typography.Text type="secondary" data-testid={"plans-tags-" + r.id}>—</Typography.Text>;
        return (
          <Space size={4} data-testid={"plans-tags-" + r.id} wrap={false}>
            {ts.slice(0, 2).map((t) => <Tag key={t}>{t}</Tag>)}
            {ts.length > 2 && (
              <Tooltip title={ts.slice(2).join("、")}><Tag>+{ts.length - 2}</Tag></Tooltip>
            )}
          </Space>
        );
      } },
    // D709：MS 测试计划列表的「所属项目」「所属模块」两列（TestPlanList.vue:205-222）。
    // 所属项目 = 当前项目名（本页的一切行都属于 useAuth().project）；所属模块 = 模块
    // 全路径（modulePathMap，无 path 字段时按 MS NodeTree 的拼法递归算）。两列都是
    // 归属线索：未设 module_id / 模块已被删 → 画「—」，不伪装成一个不存在的路径。
    // R2 D829：MS 计划列表默认可见「所属项目」（1440 实测它在首屏）。
    { title: "所属项目", key: "project", width: 110,
      render: (_: unknown, r) => (project?.name
        ? <span data-testid={"plans-project-" + r.id}>{project.name}</span>
        : <Typography.Text type="secondary" data-testid={"plans-project-" + r.id}>—</Typography.Text>) },
    { title: "所属模块", key: "module", width: 180, defaultHidden: true, ellipsis: true,
      render: (_: unknown, r: PlanRowWithModule) => {
        const path = r.module_id ? modulePathMap.get(r.module_id) : undefined;
        return path
          ? <span data-testid={"plans-module-" + r.id}>{path}</span>
          : <Typography.Text type="secondary" data-testid={"plans-module-" + r.id}>—</Typography.Text>;
      } },

    // D275：以下四列全部来自**一次批量现算**（/plan-status-batch），判据与详情页
    // /plans/{id}/status 同源。取不到时画「—」+ 顶部提示条，不画 0（0 是真实结论，
    // 「没取到」不是）——空计划的两个率同理画「—」而不是 0%（0/0 没有可信的百分比）。
    { title: "状态", key: "status", width: 96,
      render: (_: unknown, r) => {
        const s = summaries[r.id];
        if (!s) return <Tooltip title={summaryError ? "状态取数失败（见上方提示条）" : "状态加载中"}>
          <Typography.Text type="secondary" data-testid={"plans-status-" + r.id}>—</Typography.Text></Tooltip>;
        const m = planDisplayMeta(s.status);
        return <StatusDot tone={toneOfTagColor(m.color)}
          testId={"plans-status-" + r.id}>{m.label}</StatusDot>;
      } },
    // D424①：窄档（<1440）收起「进度」132px。裁定收窄范围只有进度与计划结束两列：
    // 状态/通过率是「结论轴」——两列合计 214px，收掉任何一列都不够买回窄屏的横向溢出，
    // 却把「过没过」这个首要判据从首屏拿掉，不值。进度画的百分比与通过率列的百分比
    // 在扫读上高度同形（执行率 ≠ 通过率是详情页的事），进度条本体又与状态点同屏冗余，
    // 是窄档最先让位的数据列。恒等式：宽档可见列合计 1056，收两列后 1056-132-150=774。
    ...(narrowCols ? [] : [{ title: "测试进度", key: "progress", width: 132,
      render: (_: unknown, r: PlanRow) => {
        const s = summaries[r.id];
        if (!s) return <Typography.Text type="secondary" data-testid={"plans-progress-" + r.id}>—</Typography.Text>;
        if (s.total === 0) return <Tooltip title="空计划：没有可执行的关联用例">
          <Typography.Text type="secondary" data-testid={"plans-progress-" + r.id}>—</Typography.Text></Tooltip>;
        return (
          <Tooltip title={`已执行 ${s.executed} / ${s.total}（执行中 ${s.executing}）`}>
            <Progress percent={Math.round(s.execute_rate * 100)} size="small"
              data-testid={"plans-progress-" + r.id} />
          </Tooltip>
        );
      } }]),
    // 数字列右对齐 + 等宽（.tp-num）：一列百分比左对齐时，位数不同的行首会对不齐，
    // 扫读要靠眼睛重新找起点。这是「表看起来专业」最便宜的一条。
    // R2 D829：MS 计划列表默认不显示「通过率」（在列设置里可勾回）。
    { title: "通过率", key: "pass_rate", width: 118, align: "right", defaultHidden: true,
      render: (_: unknown, r) => {
        const s = summaries[r.id];
        if (!s) return <Typography.Text type="secondary" data-testid={"plans-passrate-" + r.id}>—</Typography.Text>;
        if (s.total === 0) return <Tooltip title="空计划：0/0 没有可信的通过率">
          <Typography.Text type="secondary" data-testid={"plans-passrate-" + r.id}>—</Typography.Text></Tooltip>;
        return (
          <span className="tp-num" data-testid={"plans-passrate-" + r.id}>
            {Math.round(s.pass_rate * 100)}%
            <Typography.Text type="secondary" className="tp-text-sm">
              （{s.passed}/{s.total}）
            </Typography.Text>
          </span>
        );
      } },
    { title: "用例数", key: "cases", width: 220, defaultHidden: true,
      render: (_: unknown, r) => {
        const s = summaries[r.id];
        if (!s) return <Typography.Text type="secondary" data-testid={"plans-cases-" + r.id}>—</Typography.Text>;
        const parts: string[] = [];
        if (s.counts.functional_case) parts.push("功能 " + s.counts.functional_case);
        if (s.counts.api_case) parts.push("接口 " + s.counts.api_case);
        if (s.counts.scenario) parts.push("场景 " + s.counts.scenario);
        if (s.counts.ui_case) parts.push("UI " + s.counts.ui_case);
        if (s.counts.ui_scenario) parts.push("UI 场景 " + s.counts.ui_scenario);
        if (s.counts.adb_case) parts.push("ADB " + s.counts.adb_case);
        if (s.counts.perf_case) parts.push("性能 " + s.counts.perf_case);
        return (
          <div data-testid={"plans-cases-" + r.id}>
            <span>{s.total}</span>
            <div><Typography.Text type="secondary" className="tp-text-sm">
              {parts.length ? parts.join(" · ") : "无关联用例"}
            </Typography.Text></div>
          </div>
        );
      } },
    // D709：MS 计划列表的五类用例计数列（TestPlanList.vue:226-265 五列；label 用
    // MS i18n track/zh-CN.js:289/295/300/305/309 的「功能用例数/接口用例数/场景用例数/
    // UI 场景用例数/性能用例数」）。口径与「用例数」同一份批量摘要 counts——同一次
    // /plan-status-batch、同源；摘要缺了 / 该键缺了都画「—」，绝不 `?? 0` 把没取到
    // 演成 0（0 是真实结论）。注意 ui_scenario 前端类型可选（后端必给 int=0）。
    ...[
      ["case_functional", "功能用例数", "functional_case"],
      ["case_api", "接口用例数", "api_case"],
      ["case_scenario", "场景用例数", "scenario"],
      ["case_ui_scenario", "UI 场景用例数", "ui_scenario"],
      ["case_perf", "性能用例数", "perf_case"],
    ].map(([key, title, field]) => ({
      title, key, width: 110, align: "right" as const, defaultHidden: true,
      render: (_: unknown, r: PlanRow) => {
        const v = summaries[r.id]?.counts?.[field as keyof PlanStatusSummary["counts"]];
        if (v === undefined) return (
          <Typography.Text type="secondary" data-testid={"plans-" + key + "-" + r.id}>—</Typography.Text>
        );
        return <span className="tp-num" data-testid={"plans-" + key + "-" + r.id}>{v}</span>;
      },
    })),
    // D279：阶段/责任人/四个时刻。六列都是 plan_record 的真实列（列表行自带，不需要
    // 额外请求）；没填就画「—」，不拿更新时间冒充实际时间，也不把「未指派」画成某个人。
    // R2 D829：MS 计划列表默认可见「测试阶段」（1440 实测）。
    { title: "测试阶段", dataIndex: "stage", key: "stage", width: 100,
      render: (v: string | null) => (v
        ? <Tag data-testid="plans-stage">{v}</Tag>
        : <Typography.Text type="secondary" data-testid="plans-stage">—</Typography.Text>) },
    { title: "责任人", dataIndex: "owner_name", key: "owner", width: 120, ellipsis: true,
      defaultHidden: true,
      render: (v: string | null) => (v
        ? <span data-testid="plans-owner">{v}</span>
        : <Typography.Text type="secondary" data-testid="plans-owner">—</Typography.Text>) },
    { title: "计划开始", dataIndex: "planned_start", key: "planned_start", width: 150,
      defaultHidden: true,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm" data-testid="plans-planned-start">
          {fmtTime(v) ?? "—"}
        </Typography.Text>) },
    // 计划结束是首屏唯一留下来的时刻列：过期没过期就看这一格（§7 首屏 ≤8 列的取舍）。
    // D424①：但窄档（<1440）它与进度一起收起（150px）——窄屏下「过没过期」退到
    // 详情页看，换回其余各列不被挤出容器；宽档仍然首屏在位。收窄的裁决见「进度」列注释。
    // R2 D829：MS 默认不显示计划结束（列设置可勾回）；窄档照旧整列不拼。
    ...(narrowCols ? [] : [{ title: "计划结束", dataIndex: "planned_end", key: "planned_end", width: 150, defaultHidden: true,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm" data-testid="plans-planned-end">
          {fmtTime(v) ?? "—"}
        </Typography.Text>) }]),
    { title: "实际开始", dataIndex: "actual_start", key: "actual_start", width: 150,
      defaultHidden: true,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm" data-testid="plans-actual-start">
          {fmtTime(v) ?? "—"}
        </Typography.Text>) },
    { title: "实际结束", dataIndex: "actual_end", key: "actual_end", width: 150,
      defaultHidden: true,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm" data-testid="plans-actual-end">
          {fmtTime(v) ?? "—"}
        </Typography.Text>) },
    // 归档是 PlanOut 真实布尔列——这一列只回答后端答过的问题（展示态不在列表里，文件头①）。
    // 默认收起不影响判读：状态列（来自批量摘要）已把「已归档」说出来，操作列也不再给把手。
    { title: "归档", dataIndex: "archived", key: "archived", width: 88, defaultHidden: true,
      render: (v: boolean) => (v
        ? <Tag color="orange" data-testid="plans-archived-tag">已归档</Tag>
        : <Typography.Text type="secondary" data-testid="plans-archived-tag">未归档</Typography.Text>) },
    { title: "创建时间", dataIndex: "created_at", key: "created_at", width: 168, defaultHidden: true,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm" data-testid="plans-created">{fmtTime(v) ?? "—"}</Typography.Text>) },
    { title: "更新时间", dataIndex: "updated_at", key: "updated_at", width: 168, defaultHidden: true,
      render: (v: string | null) => (
        <Typography.Text className="tp-text-sm" data-testid="plans-updated">{fmtTime(v) ?? "—"}</Typography.Text>) },
    // 0126：MS 计划列表对齐列（创建人 / 定时 / 手动状态），默认收起不影响首屏 ≤8 列。
    { title: "创建人", dataIndex: "created_by_name", key: "creator", width: 120, ellipsis: true,
      defaultHidden: true,
      render: (v: string | null) => (v
        ? <span data-testid="plans-creator">{v}</span>
        : <Typography.Text type="secondary" data-testid="plans-creator">—</Typography.Text>) },
    // D709：title 对 MS i18n「定时任务」（track/zh-CN.js:321 一带；AUDIT-DOM.md:62 同列名）。
    { title: "定时任务", key: "schedule", width: 190, defaultHidden: true,
      render: (_: unknown, r) => {
        if (!r.schedule_task_id) {
          return <Typography.Text type="secondary" data-testid={"plans-schedule-cell-" + r.id}>—</Typography.Text>;
        }
        return (
          <Space size={6} data-testid={"plans-schedule-cell-" + r.id}>
            <Tag className="tp-mono">{r.schedule_cron ?? "—"}</Tag>
            {can(perms, "schedule:task:update") && !r.archived && (
              <Switch size="small" checked={!!r.schedule_enabled} loading={busyId === r.id}
                data-testid={"plans-schedule-switch-" + r.id}
                aria-label={r.schedule_enabled ? "停用定时" : "启用定时"}
                onChange={() => void toggleSchedule(r)} />
            )}
          </Space>
        );
      } },
    { title: "手动状态", key: "manual_status", width: 140, defaultHidden: true,
      render: (_: unknown, r) => (
        <Select
          size="small" allowClear style={{ width: 120 }}
          data-testid={"plans-manual-status-" + r.id}
          value={r.manual_status ?? undefined} placeholder="未设置"
          disabled={!canUpdate || r.archived || busyId === r.id}
          options={MANUAL_STATUS_OPTIONS}
          onChange={(v) => void setManualStatusOf(r, (v as string | undefined) ?? null)}
        />
      ) },
    // D1070：再对位 MeterSphere 计划列表操作列（operator-width="220px"）——
    // 常驻圆形：运行（蓝，:execute）/编辑（:update）/复制（:create）/查看报告
    // （READ+EDIT，MS simpleOperators 的 view_report），其后是 D231 的关注星（trail），
    // ⋯ 里只剩 MS 的两项：删除（:delete）与定时任务（:schedule:task:create）。
    // 归档不在列表菜单（MS 列表无归档项）：批量归档与详情页的归档把手仍在。
    // 缺位按权限**不渲染**；已归档行沿用 MS：执行/编辑置灰、定时任务项置灰，复制照在。
    { title: "操作", key: "ops", width: 220, fixed: "right",
      render: (_: unknown, row: PlanRow) => {
        const ops: RowOperatorItem[] = [
          ...(canExecute ? [{
            key: "run", label: "运行", icon: <PlayCircleOutlined />, tone: "info" as const,
            testId: "plans-run-" + row.id, disabled: row.archived || busyId === row.id,
            onClick: () => void runOne(row),
          }] : []),
          ...(canUpdate ? [{
            key: "edit", label: "编辑", icon: <EditOutlined />, tone: "primary" as const,
            testId: "plans-edit-" + row.id, disabled: row.archived || busyId === row.id,
            onClick: () => setModal({ editing: row }),
          }] : []),
          ...(canCreate ? [{
            key: "copy", label: "复制", icon: <CopyOutlined />, tone: "primary" as const,
            testId: "plans-copy-" + row.id, disabled: busyId === row.id,
            onClick: () => void copyOne(row),
          }] : []),
          ...(canUpdate && canReportRead ? [{
            key: "report", label: "查看报告", icon: <ChartOutlined />, tone: "primary" as const,
            testId: "plans-report-" + row.id,
            onClick: () => nav("/plans/" + row.id + "?tab=reports"),
          }] : []),
        ];
        const items = [
          // D563：定时任务入口。权限位跟 schedule:task:create（后端 @service 同尺）；
          // 缺位不渲染（不是置灰）。点击只开抽屉，不落库——保存口径与定时任务页一致。
          ...(can(perms, "schedule:task:create") ? [{
            key: "schedule", label: "定时任务", testId: "plans-schedule-" + row.id,
            disabled: row.archived, onClick: () => setScheduleRow(row),
          }] : []),
          // D1070：删除从常驻红圆钮收进 ⋯（MS opt-behind 的 delete），危险项置底加分隔线。
          ...(canDelete ? [{
            key: "del", label: "删除", danger: true, separatorBefore: true,
            testId: "plans-remove-" + row.id, disabled: busyId === row.id,
            onClick: () => removeOne(row),
          }] : []),
        ];
        // D231 关注星：写副作用（后端 testplan:plan:update），缺位不渲染；followed 来自
        // 列表行现查结果。D1070 起从名称列挪到操作列 trail（MS opt-behind 的位置）。
        const star = canUpdate ? (
          <Button key="follow" type="text" size="small" disabled={busyId === row.id}
            data-testid={"plans-follow-" + row.id} data-followed={String(!!row.followed)}
            aria-label={row.followed ? "取消关注" : "关注"} title={row.followed ? "取消关注" : "关注"}
            onClick={(e) => { e.stopPropagation(); void toggleFollow(row); }}
            icon={<StarOutlined
              fill={row.followed ? "currentColor" : "none"}
              style={{ color: row.followed ? tpv.func.warning : tpv.text[3] }} />} />
        ) : undefined;
        return <RowActions testId="plans-row-actions" operators={ops} trail={star} items={items} />;
      } },
  ];

  // R2 D829：表头列序对齐线上 MS 测试计划列表（名称 → 状态 → 测试阶段 → 测试进度 →
  // 所属项目 → 操作）。列数组按历史顺序堆叠，PLAN_COL_CHOICES 才是 MS 的列设置顺序：
  // 这里按清单顺序稳定重排一次，未登记在清单里的列（操作）自然落到最后。
  // 只在渲染前排一次；applyColumnPrefs 仍按用户偏好里的 order 排（有 order 时以用户为准）。
  const choiceOrder = new Map(PLAN_COL_CHOICES.map((c, i) => [c.key, i]));
  const orderedColumns = columns.slice().sort((a, b) => {
    const ai = choiceOrder.get(String(a.key)) ?? Number.MAX_SAFE_INTEGER;
    const bi = choiceOrder.get(String(b.key)) ?? Number.MAX_SAFE_INTEGER;
    return ai - bi;
  });

  // 无读权限：表格压根不渲染（也不发列表请求）——只给一句人话，不演假空表。
  if (!mayRead) {
    return (
      <Alert type="warning" showIcon data-testid="plans-no-read"
        message="当前项目没有 testplan:plan:read 权限"
        description="测试计划列表需要读权限，权限位在后端把守。" />
    );
  }

  // 批量入口（2026-12-11 业主口径）：不再插一条横条，收进行首竖排 ⋮ 的小弹窗。
  const hasAnyBatch = canDelete || canManage || can(perms, "testplan:plan:execute") || canUpdate;
  const plansBatchMenu: BatchMenuSpec | null = !hasAnyBatch || selected.length === 0 ? null : {
    count: selected.length,
    scope: selAll ? "all" : "page",
    onClear: clearSel,
    testId: "plans-batch-bar",
    busy: batchBusy,
    actions: [
      // 安全 → 中性 → 可恢复 → 不可逆：执行（投出去）→ 移动（可逆）→ 归档（终态）→ 删除（不可逆置底）。
      ...(can(perms, "testplan:plan:execute") ? [{
        key: "exec", label: "批量执行", testId: "plans-batch-execute",
        onClick: batchExecute,
      }] : []),
      ...(canUpdate ? [{
        key: "move", label: "移动到模块", testId: "plans-batch-move",
        onClick: () => setMoveOpen(true),
      }] : []),
      // 0126：批量定时（逐个计划 POST /schedule-tasks，subject_type=plan）
      ...(can(perms, "schedule:task:create") ? [{
        key: "schedule", label: "批量定时", testId: "plans-batch-schedule",
        onClick: () => { setBatchCron(""); setBatchScheduleErr(null); setBatchScheduleOpen(true); },
      }] : []),
      ...(canManage ? [{
        key: "archive", label: "批量归档", testId: "plans-batch-archive",
        onClick: batchArchive,
      }] : []),
      ...(canDelete ? [{
        key: "del", label: "批量删除", danger: true, separatorBefore: true,
        testId: "plans-batch-delete", onClick: batchRemove,
      }] : []),
    ],
  };

  // D1133：左树抽成变量——桌面放 288 列，窄屏（≤1200）放 Drawer，同一份配置（同 D733 场景页）。
  const treeNode = (
        <Card size="small" styles={{ body: {
          display: "flex", flexDirection: "column", gap: 8, height: "100%", minHeight: 0 } }}>
        <Space size={4} wrap>
          {canCreate && (
            <Button size="small" icon={<PlusOutlined />} data-testid="plan-module-new"
              onClick={addModule}>新建模块</Button>
          )}
          {canUpdate && activeModule && (
            <Button size="small" data-testid="plan-module-rename"
              onClick={() => renameModule(activeModule)}>改名</Button>
          )}
          {canDelete && activeModule && (
            <Button size="small" danger data-testid="plan-module-delete"
              onClick={() => removeModule(activeModule)}>删除模块</Button>
          )}
        </Space>
        {/* D1073：模块搜索（对位 MS TestPlanNodeTree.vue 的 search-bar / filterText）。
            纯粹的本地过滤：只在已加载的树上按名字匹配，不改变右侧列表的 module_id 过滤。 */}
        <Input size="small" allowClear data-testid="plan-module-search" placeholder="搜索模块"
          prefix={<SearchOutlined />} value={moduleKeyword}
          onChange={(e) => setModuleKeyword(e.target.value)} />
        {/* 2026-12-05 全站扫描：这两行原先是 block 按钮 + 1px 边框 + 选中换成绿框——
            同一个左栏里，「全部计划/未分组」是带框的按钮，下面的模块树是无框行，
            两套读法叠在一栏里；深色下那圈绿边尤其抢眼（看着像两个输入框）。
            改成和树同款的「导航行」：无框、整行、hover 走 bg-hover、选中走 bg-selected。 */}
        <Button size="small" block data-testid="plan-module-all"
          type="text" className={"tp-rail-item" + (filter.kind === "all" ? " tp-rail-item--on" : "")}
          onClick={() => pickFilter({ kind: "all" })}>全部计划</Button>
        <Button size="small" block data-testid="plan-module-unassigned"
          type="text" className={"tp-rail-item" + (filter.kind === "unassigned" ? " tp-rail-item--on" : "")}
          onClick={() => pickFilter({ kind: "unassigned" })}>
          未规划模块{tree ? "（" + tree.unassigned_count + "）" : ""}
        </Button>
        {/* 局部滚动交给 ScrollArea（C3/C4）：树是这一栏的唯一滚动区，页头按钮与两条入口
            固定不动。此前是裸 div + overflow:auto —— 深色下没有边缘提示，滚到底看不出来。 */}
        <ScrollArea label="计划模块树，可滚动" className="tp-tree">
          {moduleKw && shownModules.length === 0 ? (
            // D1073：搜索无命中 ≠ 项目里没有模块。给一个清关键词的把手（不是新建模块的假门）。
            <EmptyState compact variant="filtered" title="没有匹配的模块"
              primary={<Button size="small" data-testid="plan-module-search-clear"
                onClick={() => setModuleKeyword("")}>清除搜索</Button>} />
          ) : (
            <Tree
              blockNode
              selectedKeys={filter.kind === "module" ? [filter.id] : []}
              // D1073：搜索时强制展开命中的路径——命中行藏在折叠的父模块里等于没搜到。
              {...(moduleKw ? { expandedKeys: planModuleKeys(shownModules) } : {})}
              onSelect={(keys) => {
                const k = keys[0];
                if (typeof k === "string" && k) pickFilter({ kind: "module", id: k });
                else pickFilter({ kind: "all" }); // 再点一次已选节点 = 取消过滤，回全部
              }}
              treeData={toTreeData(shownModules)}
            />
          )}
        </ScrollArea>
        </Card>
  );

  return (
    // flexDirection 必须显式写 row：.tp-fill 自带 flex-direction:column，
    // 只写 display:flex 会被它按列排（2026-11-24 真机截图：左树整块压在工具栏上方，
    // 右栏折到下一行，整页错位）。
    <div className="tp-fill tp-fill-body"
      style={{ display: "flex", flexDirection: "row", gap: "var(--tp-metric-col-gap)", alignItems: "stretch", position: "relative" }}>
      {/* D211 左树：模块导航 + 过滤 + 模块管理。树本身只有模块节点；「全部计划 / 未分组」
          是树外的两条入口（未分组不是模块，见后端 PlanModuleTreeOut docstring）。 */}
      {/* 左树与接口管理页同款：288 宽的面板卡（此前是 232 裸列，与右侧卡不成一套容器）。
          D1133：≤1200 同场景页口径——树进 120 宽的「模块树」Drawer 入口，列表不再被压到
          526 宽（1024 展开侧栏实测：原表 526 时名称列只剩 65，四个字折三行）。 */}
      <div data-testid="plans-module-tree" className="tp-fill-side"
        style={narrow
          ? { flex: "0 0 120px", width: 120 }
          : { flex: `0 0 ${treeResize.width}px`, width: treeResize.width }}>
        {narrow ? (
          <>
            <Button data-testid="plans-tree-drawer-open"
              onClick={() => setTreeDrawerOpen(true)}>模块树</Button>
            <Drawer title="模块树" placement="left" width="min(320px, 90vw)"
              open={treeDrawerOpen} onClose={() => setTreeDrawerOpen(false)} destroyOnHidden>
              {treeNode}
            </Drawer>
          </>
        ) : treeNode}
      </div>
      {!narrow ? (
        // 绝对定位于左树右缘与列间距中点：作为 flex 子项会多占一段 gap，把右表挤窄 22px。
        <div data-testid="plans-module-tree-drag" className="tp-side-drag"
          style={{ left: `calc(${treeResize.width}px + var(--tp-metric-col-gap) / 2)` }}
          {...treeResize.handleProps} />
      ) : null}
      <div style={{ flex: "1 1 auto", minWidth: 0, display: "flex", flexDirection: "column" }}>
      <ListPanel toolbar={(<>
      {/* D212：D47-a 三件套（视图选择器 / 高级搜索 / 列设置）铺到计划列表，与标签筛选
          **同一条线**（2026-11-26 统一）：筛选在左、动作在右。条件与左树模块过滤并行生效。 */}
      <ListToolbar
        projectId={projectId} viewType="plan"
        filter={advFilter} onFilterChange={(f) => { setAdvFilter(f); setCurrent(1); }}
        quickSearch
        valueOptions={filterValueOptions}
        allColumns={PLAN_COL_CHOICES}
        columnPref={colPref} onColumnPrefChange={setColPref}
        canSaveView={mayRead} canDeleteView={mayRead}
        filters={(<>
          {/* D285：标签精确筛选（与高级搜索的条件组是两个入口，彼此并行 AND） */}
          <Input.Search data-testid="plans-tags-filter" allowClear style={{ width: 170 }}
            placeholder="标签（精确）" value={tagText}
            onChange={(e) => setTagText(e.target.value)}
            onSearch={(v) => { setTagKw(v.trim()); setCurrent(1); }} />
          {/* D231：视图轴开关（读权限即可用，不需要写位——看「我关注的」是读行为）。
              与接口页同口径放在左侧筛选槽：它问的是「看哪一批」，不是「对这批做什么」。 */}
          <Button data-testid="plans-followed-only"
            type={followedOnly ? "primary" : "default"}
            icon={<StarOutlined />}
            onClick={() => { setFollowedOnly((v) => !v); setCurrent(1); }}>
            我关注的
          </Button>
        </>)}
        extra={(<>
          {/* 动作在右：次要动作只留图标 + Tooltip + aria-label（接口页口径），
              主按钮「新建计划」恒在最右。勾选驱动的批量删除不住这里——
              与接口页同口径搬进下方批量条，工具栏宽度不随勾选抖动。 */}
          <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
            data-testid="plans-reload" onClick={() => void reload()} /></Tooltip>
          {/* 刷新 = 重发当前页（load 读 current），不回第 1 页：把用户从第 3 页弹回
              第 1 页不是「刷新」这个词的意思。 */}
          {canCreate && (
            <Button type="primary" icon={<PlusOutlined />} data-testid="plans-create"
              onClick={() => setModal({ editing: null })}>创建测试计划</Button>
          )}
        </>)} />
      {/* 批量入口收进行首竖排 ⋮ 菜单（2026-12-11）：勾选后菜单顶部是「批量处理（选中 N 项）」，
          表上方不再多一条横条——工具栏与表格的位置都不随勾选抖动。 */}
      {loadError && (
        // 不 closable：失败后这张表是空的（catch 里 setRows([])），这条 Alert 是「这一屏
        // 没取到」的唯一证据——给 × 等于发消证按钮，关掉后空表读起来和「没有计划」一模一样。
        <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="plans-load-error"
          message="测试计划列表加载失败" description={<EchoBlock text={loadError} />} />
      )}
      {summaryError && !loadError && (
        // 列表本身在，只是这一批现算值没取到：单独说清缺的是哪几列，不把整页判成失败。
        <Alert type="warning" showIcon style={{ marginBottom: 12 }} data-testid="plans-summary-error"
          message="状态/进度/通过率/用例数取数失败"
          description="列表行仍然可用，但这些现算列没取到（已画「—」而不是 0）。点「刷新」重试。" />
      )}
      </>)}>
      <div data-testid="plans-table" className="tp-fill-body">
        <AdminTable<PlanRow> rowKey="id" loading={loading} dataSource={rows}
          dragSort={canUpdate && rows.length > 1
            ? { rowId: (r) => r.id, onReorder: moveTo, testIdPrefix: "plan" } : undefined}
          batchMenu={plansBatchMenu}
          columns={applyColumnPrefs(orderedColumns, colPref)}
          pagination={false}
          // D209：勾选列只在有删权限时出现（READONLY/MEMBER 看不到一个用不了的勾选框）。
          rowSelection={canDelete ? {
            selectedRowKeys: selected,
            // D395：手动勾/取消 = 退出「所有数据」模式
            onChange: (keys) => { selAllRef.current = false; setSelAll(false); setSelected(keys as string[]); },
            columnWidth: SELECT_COL_WIDTH_SCOPE,
            columnTitle: (
              <SelectScopeTitle testIdPrefix="plan"
                allSelected={selAll}
                pageAll={rows.length > 0 && rows.every((r) => selected.includes(r.id))}
                pageSome={rows.some((r) => selected.includes(r.id))}
                visibleCount={rows.length} totalCount={total} busy={selAllBusy}
                onToggle={(on) => pickVisible(on)}
                onPickVisible={(on) => pickVisible(on)}
                onSelectAll={() => void selectAllData()} />
            ),
          } : undefined}
          // D417（规范 §8）：`first` 空态自带主行动。原来只写「点右上角新建」，读完还要
          // 抬头去工具栏找同一个动作——把「指路」当成了「代办」。指路短语去掉、主钮搬进空态，
          // 复用的是工具栏那枚钮的**同一个** handler 与同一个 canCreate 闸（不新造状态）。
          // 三态各自的口径句照旧：失败态不画 CTA（空表 ≠ 没有计划），无权限分支逐字保留。
          locale={{ emptyText: loadError
            ? "没取到计划——原因见上方错误条，点「刷新」重试"
            : isFiltered ? (
              <EmptyState variant="filtered" title="当前筛选下没有计划，换个条件或清掉筛选看看"
                primary={<Button size="small" data-testid="plans-empty-clear"
                  onClick={clearAllFilters}>清除筛选</Button>} />
            ) : canCreate ? (
              <EmptyState title="还没有计划" desc="计划用来圈定一批用例，跟踪它们的执行结论并挂缺陷与报告。"
                primary={<Button type="primary" icon={<PlusOutlined />} data-testid="plans-create-empty"
                  onClick={() => setModal({ editing: null })}>创建测试计划</Button>} />
            ) : "还没有计划（你没有新建权限）" }}
          cardFooter={(
            // 脚注与页码住进卡底（业主点名：卡有边有角，小字却散在卡外的页面底色上）。
            // grid 三列与内边距归 .tp-cardfoot / .ant-table-footer（styles.css）。
            // D424② 口径句收进 ⓘ Tooltip（业主点名：常驻小字在每张列表页重复占一排，
            // 读的人早已跳过）：句子**逐字**进 tooltip 的 title，一字未改——钉在
            // pageLayout.contract.test.ts「诚实口径」清单（对 plans.tsx 源码 toContain）。
            // 红线（裁定原文）：**错误/失败声明永远不许挪进 tooltip**——loadError 的提示条
            // 必须一眼可见，藏进要 hover 才出现的气泡等于出事时没人看见。本页 loadError
            // 走表头上方 Alert（见 emptyText 分支），不在这条红线范围内挪动。
            // M（当前筛选 N 项）不在本页做：左树模块选择不是条件集（与高级搜索条件是
            // 后端分开接的两入口，文件头②），把树选中数进 M 会说谎；runs.tsx 的 M 只数
            // appliedFilterCount 认得的轴。
            <div className="tp-cardfoot">
              <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
                <Tooltip title="「归档」是终态列（无反归档）；状态/进度/通过率/用例数为当前页一次批量现算（与详情页同源，空计划的 0/0 画「—」而非 0%）。">
                  <span data-testid="plans-caliber-tip" style={{ cursor: "help" }}>
                    <QuestionCircleOutlined /> 口径
                  </span>
                </Tooltip>
              </Typography.Text>
              <ListPager
                current={current}
                pageSize={pageSize}
                total={total}
                onPage={setCurrent}
                onPageSize={setPageSize}
              />
            </div>
          )} />
      </div>
      </ListPanel>
      </div>

      <PlanFormModal open={modal !== null} editing={modal?.editing ?? null} projectId={projectId}
        moduleId={filter.kind === "module" ? filter.id : null} modulePathMap={modulePathMap}
        onClose={() => setModal(null)} onSaved={() => void reload()} />

      {/* D563：行内定时任务——lockedSubject 形态：主体类型 plan 与对象定死，
          候选名单由抽屉自拉单份（页体供候选的名单本页没有也不该有）。 */}
      <ScheduleTaskDrawer open={scheduleRow !== null} editing={null} projectId={projectId}
        lockedSubject={{ type: "plan", subjectId: scheduleRow?.id ?? null }}
        onClose={() => setScheduleRow(null)}
        onSaved={() => setScheduleRow(null)} />

      {/* D689：批量移动到模块。allowClear 落「未分组（根）」= module_id=null（移出到未分组，
          后端 module_set 哨兵语义）。树为空时也能移动（= 只可能移出到未分组）。 */}
      <Modal centered open={moveOpen} title={`移动 ${selected.length} 个计划到模块`}
        okText="移动" cancelText="取消" confirmLoading={batchBusy} data-testid="plans-move-modal"
        okButtonProps={{ "data-testid": "plans-move-ok" }}
        onOk={() => void batchMove()} onCancel={() => { setMoveOpen(false); setMoveTarget(null); }}>
        <Select allowClear data-testid="plans-move-target" style={{ width: "100%" }}
          value={moveTarget ?? undefined} placeholder="未规划模块（根）"
          options={flattenPlanModules(tree?.nodes ?? [])}
          onChange={(v) => setMoveTarget(v ?? null)} />
      </Modal>

      {/* 0126：批量定时（cron 由后端校验，失败原话回显） */}
      <Modal centered open={batchScheduleOpen} title={`为选中的 ${selected.length} 个计划设置定时`}
        okText="创建定时" cancelText="取消" confirmLoading={batchBusy}
        data-testid="plans-batch-schedule-modal"
        okButtonProps={{ "data-testid": "plans-batch-schedule-ok" }}
        onOk={() => void batchSchedule()}
        onCancel={() => { setBatchScheduleOpen(false); setBatchScheduleErr(null); }}>
        <Space direction="vertical" size={8} style={{ width: "100%" }}>
          <Input data-testid="plans-batch-schedule-cron" value={batchCron}
            placeholder="5 段式 cron，如 0 2 * * *（每天 02:00）"
            onChange={(e) => setBatchCron(e.target.value)} />
          <Typography.Text type="secondary" className="tp-text-sm">
            将为每个未归档的选中计划各创建一个启用状态的定时任务（subject_type=plan）。
          </Typography.Text>
          {batchScheduleErr && (
            <Alert type="error" showIcon data-testid="plans-batch-schedule-error"
              message={batchScheduleErr} />
          )}
        </Space>
      </Modal>
    </div>
  );
}

export default function PlansPage() {
  return (
    <div data-testid="page-plans" className="tp-fill-stack">
      <PageHead title="测试计划"
        desc="把用例按计划组织、定时执行并汇总成绩；计划状态由执行结果现算。" />
      <ProjectGate><PlansPanel /></ProjectGate>
    </div>
  );
}
