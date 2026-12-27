// 功能用例列表（D193）：第 5 份模块树 + 用例本体 + 回收站 + 动态字段。
// 模块树复用 ModuleTree（apiBase=/functional-modules），但本域模块回收是**非空拒绝**
// （deleteHint 写明），不承诺「资产转未分类」。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { registerCommandActions } from "../shared/commandActions";
// D1065：步骤行的插入/复制/删除内核（与详情页共用一份，语义对齐 MS）。
import { insertStepAfter, isFirstAndOnlyStep, removeStepAt } from "../shared/caseStepOps";
import { Alert, Button, Card, Checkbox, Drawer, Dropdown, Input, Progress, Segmented, Select, Space, Table, Tag, Tooltip, Typography, message, Modal } from "antd";
import type { InputRef } from "antd";
import {
  CopyOutlined, DeleteOutlined, ExportOutlined, ImportOutlined, MoreOutlined, PlusOutlined, ReloadOutlined, StarOutlined,
} from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import DrawerShell from "../ui/DrawerShell";
import StatusDot, { toneOfTagColor } from "../ui/StatusDot";
import AdminTable from "../ui/AdminTable";
import type { AdminTableProps } from "../ui/AdminTable";
import CellMain from "../ui/CellMain";
import RowActions from "../ui/RowActions";
import type { RowActionItem, RowOperatorItem } from "../ui/RowActions";
import RowDetailDrawer from "../ui/RowDetailDrawer";
// F-10 接线：行菜单「查看引用」。本页传 functional_case ⇒ 只有计划轴一发
// （POST /plan-case-refs）——场景轴的反查表 SCENARIO_AXIS_ENDPOINT 里没有 functional_case
// （web/src/api/references.ts:190-195：功能用例物理上没法被场景步骤引用），不画恒空页签。
import ReferencesDrawer from "../ui/ReferencesDrawer";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH_SCOPE } from "../ui/useRowSelect";
import { MAX_SELECT_ALL, fetchAllIds } from "../shared/selectAll";
import ListPanel from "../ui/ListPanel";
import EditorField from "../ui/EditorField";
import StateView from "../ui/StateView";
import EmptyState from "../ui/EmptyState";
import type { BatchMenuSpec } from "../ui/batchMenu";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import { MasterDetailRow } from "../ui/MasterDetail";
import ResizableSplit from "../ui/ResizableSplit";
import ModuleTree, { type ModNode } from "../api/ModuleTree";
import CaseMindmap from "../api/CaseMindmap";
// G16：脑图的第二种看法（只读骨架 + 就地编步骤），组件自持取数与权限判定。
import MindWorkbench from "./functional/MindWorkbench";
// F-2：「添加到公共用例库」的选库框。与详情页共用同一份（两处动作完全相同）。
import PublicLibraryPicker from "./functionalCases/PublicLibraryPicker";
import RelationGraphDrawer from "./functionalCases/RelationGraphDrawer";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get, post } from "../api/client";
import {
  CASE_STATUS_OPTIONS, caseStatusLabel, functionalApi, type CaseBatchCopyBody, type CaseBatchUpdateBody, type CaseRow,
  type CaseStats, type CaseStatsGroupBy, type CaseStep, type FunctionalModuleNode,
} from "../api/functional";
// D295：项目版本（用例的版本列/表单下拉/列表筛选共用一处口径：只列 open 版本）。
import { useVersionOptions, useVersionOptionsFetch } from "../shared/versionOptions";
import { useCurrentVersion, useGlobalVersion } from "../shared/globalVersion";
// D318：脑图入口受项目应用开关 minder.enable 管。
import { useAppEnabled } from "../shared/projectApps";
import { projectMetaApi, type TemplateDetail, type TemplateField, type TemplateItem } from "../api/projectMeta";
import CustomFieldForm from "../ui/CustomFields";
import { downloadBlob } from "../api/ImportWizard";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { useServerList } from "../shared/useServerList";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import type { Option } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, emptyFilter, isFilterEmpty } from "../shared/listFilters";
import type { ColumnChoice, FilterDoc } from "../shared/listFilters";
import ModalShell from "../ui/ModalShell";

const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };
// 0125：MS 用例详情字段词表（TestCaseDetail.vue / CaseDetailComponent.vue / CaseBaseInfo.vue）。
const CASE_TYPE_OPTIONS = [
  { value: "functional", label: "功能用例" },
  { value: "performance", label: "性能用例" },
  { value: "api", label: "接口用例" },
];
const METHOD_OPTIONS = [
  { value: "manual", label: "手工" },
  { value: "auto", label: "自动化" },
];
const STEP_MODEL_OPTIONS = [
  { value: "STEP", label: "步骤" },
  { value: "TEXT", label: "文本" },
];
// 需求平台：与缺陷平台集成同一组已注册平台（jira/tapd/zentao/azure_devops）+ other 自由填写。
const DEMAND_PLATFORM_OPTIONS = [
  { value: "jira", label: "Jira" },
  { value: "tapd", label: "TAPD" },
  { value: "zentao", label: "禅道" },
  { value: "azure_devops", label: "Azure DevOps" },
  { value: "other", label: "其他" },
];
const RELATE_TEST_OPTIONS = [
  { value: "api_case", label: "接口用例" },
  { value: "scenario", label: "场景" },
  { value: "ui_case", label: "UI 用例" },
  { value: "adb_case", label: "设备用例" },
  { value: "perf_case", label: "性能用例" },
  { value: "other", label: "其他" },
];
// D291：MS v2 列表的「用例状态」列。流程轴（与 status=回收站位分开），三态全画。
const CASE_STATUS_COLOR: Record<string, string> = {
  prepare: "default", underway: "processing", completed: "success",
};
type MemberRow = { user_id: string; account: string | null; name: string | null };

// D219：列设置面板要露的列（key 与 columns 的 key 逐字一致）。回收站独有的
// 「恢复/彻底删除」操作列不进清单——它跟着视图走，不跟着偏好走。
// D1141：列清单/顺序/文案对齐 MeterSphere 功能用例（线上 #/track/case/all 实测表头）：
// ID / 用例名称 / 评审结果 / 标签 / 所属模块 / 更新时间 / 创建人 / 创建时间 / 用例描述 /
// 执行结果 / 版本 / 责任人 / 用例等级 / 用例状态；本地扩展的用例类型/执行方式/自定义字段/
// 更新人统一压在这十四列之后（列设置里仍可勾回，不影响首屏）。
// D711：列清单/顺序/文案对齐 MeterSphere 功能用例 15 列（AUDIT-DOM.md:60）。
// 缺的四列「创建人/创建时间/用例描述/用例等级」补进来（前三列默认收起，
// 「用例等级」是原「优先级」的 MS 叫法）；多出的用案类型/执行方式/版本/
// 自定义字段/更新人仍留在列设置里、默认收起。首屏可见 = 编号/用例名称/
// 用例等级/用例状态/责任人/更新时间 6 个数据列 + 勾选 + 操作 = 8 格。
const FUNCTIONAL_COL_CHOICES: ColumnChoice[] = [
  { key: "num", label: "ID" }, // D1141：MS 表头就叫「ID」
  { key: "name", label: "用例名称" },
  { key: "review", label: "评审结果", defaultHidden: true },
  { key: "tags", label: "标签", defaultHidden: true },
  { key: "module", label: "所属模块", defaultHidden: true },
  { key: "updat", label: "更新时间" },
  { key: "creator", label: "创建人", defaultHidden: true },
  { key: "ctime", label: "创建时间", defaultHidden: true },
  { key: "desc", label: "用例描述", defaultHidden: true },
  { key: "exec", label: "执行结果", defaultHidden: true },
  // D1141：MS 全量列序里「版本」在「执行结果」之后、「责任人」之前。
  { key: "version", label: "版本", defaultHidden: true },
  { key: "owner", label: "责任人" },
  { key: "prio", label: "用例等级" },
  { key: "case_status", label: "用例状态" },
  { key: "case_type", label: "用例类型", defaultHidden: true },
  { key: "method", label: "执行方式", defaultHidden: true },
  { key: "custom", label: "自定义字段", defaultHidden: true },
  { key: "updby", label: "更新人", defaultHidden: true },
];
// 名称列的下限（px）：表宽 = 可见固定列之和 + 选择列 + 这一格下限（columnsScrollX）。
// 名称列不写 width，table-layout: fixed 下它吃掉其余列之外的全部；下限只是保底。
const FC_NAME_FLOOR = 180;

/** D277：评审/执行两列的词表。未发生（null）在渲染里单独画「未评审/未执行」，
 *  不并进这两个表——「没发生过」与「结果是 pending/blocked」是两句话。 */
const REVIEW_META: Record<string, { color: string; label: string }> = {
  pending: { color: "default", label: "待评审" },
  pass: { color: "success", label: "通过" },
  fail: { color: "error", label: "未通过" },
};
const EXEC_META: Record<string, { color: string; label: string }> = {
  pass: { color: "success", label: "通过" },
  fail: { color: "error", label: "失败" },
  blocked: { color: "warning", label: "阻塞" },
  skip: { color: "default", label: "跳过" },
};

/** 一条用例的跨计划摘要（后端 functional-case-summary-batch 手写镜像）。 */
type CaseSummary = {
  case_id: string;
  review_result: string | null;
  review_name: string | null;
  exec_result: string | null;
  exec_at: string | null;
};

function toModNodes(nodes: FunctionalModuleNode[]): ModNode[] {
  return nodes.map((n) => ({
    id: n.id, parent_id: n.parent_id, name: n.name, sort: n.sort, status: n.status,
    count: n.case_count, children: toModNodes(n.children),
  }));
}

function flattenModules(nodes: FunctionalModuleNode[], depth = 0): { value: string; label: string }[] {
  const out: { value: string; label: string }[] = [];
  for (const n of nodes) {
    out.push({ value: n.id, label: "　".repeat(depth) + n.name });
    out.push(...flattenModules(n.children, depth + 1));
  }
  return out;
}

function moduleNameMap(nodes: FunctionalModuleNode[], acc: Record<string, string> = {}): Record<string, string> {
  for (const n of nodes) {
    acc[n.id] = n.name;
    moduleNameMap(n.children, acc);
  }
  return acc;
}

/** D289：步骤行的内部 key（用户删改行后仍稳定；不用数组下标当 React key）。 */
type StepRow = CaseStep & { key: number };
let stepKeySeq = 0;
const nextStepKey = (): number => { stepKeySeq += 1; return stepKeySeq; };

function CaseFormDrawer({ open, editing, projectId, modules, members, canAddToPublicLibrary,
  batchSaved, onContinueSaved, onCreatedForLibrary, onClose, onSaved }: {
  open: boolean;
  editing: CaseRow | null;
  projectId: string;
  modules: FunctionalModuleNode[];
  members: MemberRow[];
  /** F-2：`publiccase:item:add` 在本项目成不成立。缺位时按钮**不渲染**（本仓口径：
   *  无权限的入口点不进 DOM，不是画一枚按不动的钮）。 */
  canAddToPublicLibrary: boolean;
  /** F-1：本次「新建会话」里已经连录成功几条。真相在父组件——见 batchSaved 那条注释。 */
  batchSaved: number;
  onContinueSaved: () => void;
  /** F-2：新建成功且用户选的是「保存并添加到公共用例库」→ 把新用例交给父级去开选库框。 */
  onCreatedForLibrary: (created: CaseRow) => void;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [priority, setPriority] = useState("P2");
  const [description, setDescription] = useState("");
  // D289：MS v2 用例表单的四项内容（步骤用行表格编辑）
  const [precondition, setPrecondition] = useState("");
  const [steps, setSteps] = useState<StepRow[]>([]);
  const [remark, setRemark] = useState("");
  const [caseStatus, setCaseStatus] = useState("prepare");
  // 0125：MS 用例详情字段
  const [caseType, setCaseType] = useState<string | undefined>();
  const [method, setMethod] = useState<string | undefined>();
  const [testId, setTestId] = useState<string | undefined>();
  const [otherTestName, setOtherTestName] = useState("");
  const [stepModel, setStepModel] = useState("STEP");
  const [stepDescription, setStepDescription] = useState("");
  const [expectedResult, setExpectedResult] = useState("");
  const [demandPlatform, setDemandPlatform] = useState<string | undefined>();
  const [demandId, setDemandId] = useState("");
  const [demandName, setDemandName] = useState("");
  const [moduleId, setModuleId] = useState<string | null>(null);
  // D281：责任人（null = 还没定人，不默认指派）
  const [ownerId, setOwnerId] = useState<string | null>(null);
  // D283：标签
  const [tags, setTags] = useState<string[]>([]);
  // D295：版本（null = 不绑版本；下拉只列 open 版本）
  const [versionId, setVersionId] = useState<string | null>(null);
  // 版本候选：读 CasesList 拉的那一份共用候选（见 shared/versionOptions）。
  // 抽屉自己不再各拉一次——它在页面挂载时就在树里，自己拉等于每进一次页面多打一次。
  const versions = useVersionOptions(projectId);
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [templateId, setTemplateId] = useState("");
  const [tpl, setTpl] = useState<TemplateDetail | null>(null);
  const [custom, setCustom] = useState<Record<string, unknown>>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  // F-1：「保存并继续添加」之后焦点要回名称框——那是连录时手唯一该在的地方。
  // 用 ref 而不是重新挂 autoFocus：autoFocus 只在挂载那一次生效，而抽屉**不重挂**
  // （继续添加的含义就是这一份表单还在原地）。
  const nameRef = useRef<InputRef>(null);

  const loadTemplate = useCallback(async (id: string, base: Record<string, unknown>): Promise<void> => {
    if (!id) { setTpl(null); return; }
    setLoading(true);
    try {
      const d = await projectMetaApi.template(projectId, id);
      setTpl(d);
      const next = { ...base };
      for (const f of d.fields) {
        if (next[f.field_id] === undefined && f.default_value !== null && f.default_value !== undefined) {
          next[f.field_id] = f.default_value;
        }
      }
      setCustom(next);
    } catch { setTpl(null); } finally { setLoading(false); }
  }, [projectId]);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setPriority(editing?.priority ?? "P2");
    setDescription(editing?.description ?? "");
    setModuleId(editing?.module_id ?? null);
    setOwnerId(editing?.owner_id ?? null);
    setTags(editing?.tags ?? []);
    setVersionId(editing?.version_id ?? null);
    setPrecondition(editing?.precondition ?? "");
    setSteps((editing?.steps ?? []).map((s) => ({ ...s, key: nextStepKey() })));
    setRemark(editing?.remark ?? "");
    setCaseStatus(editing?.case_status ?? "prepare");
    setCaseType(editing?.case_type ?? undefined);
    setMethod(editing?.method ?? undefined);
    setTestId(editing?.test_id ?? undefined);
    setOtherTestName(editing?.other_test_name ?? "");
    setStepModel(editing?.step_model || "STEP");
    setStepDescription(editing?.step_description ?? "");
    setExpectedResult(editing?.expected_result ?? "");
    setDemandPlatform(editing?.demand_platform ?? undefined);
    setDemandId(editing?.demand_id ?? "");
    setDemandName(editing?.demand_name ?? "");
    setErr(null);
    setTemplates([]);
    setTpl(null);
    setCustom({});
    void (async () => {
      try {
        const r = await projectMetaApi.templates(projectId, "functional");
        setTemplates(r.items);
        const chosen = editing?.template_id ?? r.items.find((t) => t.is_default)?.id ?? r.items[0]?.id ?? "";
        setTemplateId(chosen);
        await loadTemplate(chosen, editing?.custom_fields ?? {});
      } catch (e) {
        setErr(e instanceof ApiErr ? e.message : "模板加载失败");
      }
    })();
  }, [open, editing, projectId, loadTemplate]);

  /**
   * 三条脚部按钮共用的那一条提交路径（F-1 / F-2）。
   *
   * mode 而不是 `again: boolean`：脚部有**三个**出口（保存 / 继续录 / 存完去加公共库），
   * 布尔只装得下两态，第三个出口要么塞进第二个布尔（`again && toLibrary` 这种没人读得懂的
   * 组合），要么为它复制一份 submit —— 后者正是本仓反复踩的「两份提交逻辑各自漂移」。
   * 三种 mode 走的请求完全相同，差别只在成功后怎么处理这份表单。
   */
  async function submit(mode: "once" | "again" | "library"): Promise<void> {
    if (!name.trim()) { message.warning("用例名称必填"); return; }
    if (!templateId) { message.warning("还没有可用模板"); return; }
    if (!caseStatus) { message.warning("用例状态必填"); return; }
    if (method === "auto" && testId === "other" && !otherTestName.trim()) {
      message.warning("关联测试选「其他」时请填写测试名称"); return;
    }
    if (demandPlatform === "other" && demandId.trim() && !demandName.trim()) {
      message.warning("需求平台选「其他」时请填写需求名称"); return;
    }
    // 两列全空的行不提交（后端也会丢，但请求体里就不该出现空行）
    const cleanSteps: CaseStep[] = steps
      .map(({ desc, expected }) => ({ desc: desc.trim(), expected: expected.trim() }))
      .filter((s) => s.desc || s.expected);
    const preconditionText = precondition.trim() || null;
    const remarkText = remark.trim() || null;
    setBusy(true);
    setErr(null);
    try {
      let created: CaseRow | null = null;
      if (editing) {
        await functionalApi.updateCase(editing.id, {
          project_id: projectId, name: name.trim(), priority, description, description_set: true,
          precondition: preconditionText, precondition_set: true,
          steps: cleanSteps, steps_set: true,
          remark: remarkText, remark_set: true,
          case_status: caseStatus,
          owner_id: ownerId, owner_set: true,
          tags,
          version_id: versionId, version_set: true,
          case_type: caseType ?? null, method: method ?? null,
          test_id: testId ?? null, test_id_set: true,
          other_test_name: otherTestName.trim() || null, other_test_name_set: true,
          step_model: stepModel, step_description: stepDescription.trim() || null,
          step_description_set: true, expected_result: expectedResult.trim() || null,
          expected_result_set: true,
          demand_id: demandId.trim() || null, demand_id_set: true,
          demand_platform: demandPlatform ?? null, demand_platform_set: true,
          demand_name: demandName.trim() || null, demand_name_set: true,
          module_id: moduleId, module_set: true, template_id: templateId, custom_fields: custom,
        });
      } else {
        created = await functionalApi.createCase({
          project_id: projectId, name: name.trim(), priority, description,
          precondition: preconditionText, steps: cleanSteps, remark: remarkText,
          case_status: caseStatus,
          case_type: caseType ?? null, method: method ?? null,
          test_id: testId ?? null, other_test_name: otherTestName.trim() || null,
          step_model: stepModel, step_description: stepDescription.trim() || null,
          expected_result: expectedResult.trim() || null,
          demand_id: demandId.trim() || null,
          demand_platform: demandPlatform ?? null, demand_name: demandName.trim() || null,
          owner_id: ownerId,
          tags,
          version_id: versionId,
          module_id: moduleId, template_id: templateId, custom_fields: custom,
        });
      }
      // 列表照旧刷新：继续录那一路也得刷，否则人对着没动的列表以为刚才没存上。
      onSaved();
      if (!editing && mode === "again") {
        // 「这批共用」的留着：模块 / 责任人 / 等级 / 状态 / 标签，连 versionId·templateId·custom
        // 一起留——它们是同一类「这批用例共用」的字段，清了等于让人每录一条重设一遍模板。
        // 清掉的只有「这一条是什么」：名称 / 前置条件 / 步骤 / 备注 / 描述。
        setName(""); setPrecondition(""); setSteps([]); setRemark(""); setDescription("");
        onContinueSaved();
        // N = 本会话**已落库**条数 + 这一条。计数器在父组件：抽屉带 destroyOnHidden
        // （见下面 DrawerShell），计数器挂这里一关抽屉就归零，第二次录入会接着报「第 1 条」。
        message.success(`已保存，继续录第 ${batchSaved + 1} 条`);
        nameRef.current?.focus();
        return;
      }
      message.success(editing ? "已保存" : "用例已创建");
      if (!editing && mode === "library" && created) onCreatedForLibrary(created);
      onClose();
    } catch (e) {
      if (e instanceof ApiErr) setErr(e.message);
    } finally { setBusy(false); }
  }

  function patchStep(key: number, patch: Partial<CaseStep>): void {
    setSteps((xs) => xs.map((x) => (x.key === key ? { ...x, ...patch } : x)));
  }

  const stepColumns = [
    {
      title: "#", width: 44, align: "center" as const,
      render: (_: unknown, __: StepRow, index: number) => index + 1,
    },
    {
      title: "步骤描述",
      render: (_: unknown, row: StepRow, index: number) => (
        <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} value={row.desc}
          data-testid={`fc-step-desc-${index}`} placeholder="这一步做了什么"
          onChange={(e) => patchStep(row.key, { desc: e.target.value })} />
      ),
    },
    {
      title: "预期结果",
      render: (_: unknown, row: StepRow, index: number) => (
        <Input.TextArea autoSize={{ minRows: 1, maxRows: 4 }} value={row.expected}
          data-testid={`fc-step-expected-${index}`} placeholder="应该看到什么"
          onChange={(e) => patchStep(row.key, { expected: e.target.value })} />
      ),
    },
    // D1065：与 MS 编辑表 TestCaseStepItem 同形——圆形图标钮 插入(plus) / 复制(copy) / 删除(trash)。
    // 用图标而非三枚文字：窄屏抽屉的步骤表只有 ~295px 宽，文字会再吃掉两列输入的地方。
    {
      title: "", width: 104,
      render: (_: unknown, row: StepRow, index: number) => (
        <div style={{ display: "flex", gap: 4, whiteSpace: "nowrap" }}>
          <Button type="primary" shape="circle" size="small" title="插入" aria-label="插入"
            icon={<PlusOutlined />} data-testid={`fc-step-insert-${index}`}
            onClick={() => setSteps((xs) => insertStepAfter(xs, index, { key: nextStepKey(), desc: "", expected: "" }))} />
          <Button shape="circle" size="small" title="复制" aria-label="复制"
            icon={<CopyOutlined />} data-testid={`fc-step-copy-${index}`}
            onClick={() => setSteps((xs) => insertStepAfter(xs, index, { key: nextStepKey(), desc: row.desc, expected: row.expected }))} />
          <Button danger shape="circle" size="small" title="删除" aria-label="删除"
            icon={<DeleteOutlined />} data-testid={`fc-step-del-${index}`}
            disabled={isFirstAndOnlyStep(index, steps.length)}
            onClick={() => setSteps((xs) => removeStepAt(xs, index))} />
        </div>
      ),
    },
  ];

  return (
    <DrawerShell open={open} onClose={onClose} destroyOnHidden
      className="tp-record-drawer"
      title={editing ? "编辑用例：" + editing.name : "新建功能用例"}
      styles={{ body: { padding: 0, overflow: "hidden" } }}
      footer={
        <div className="tp-record-editor__footer">
          <Button data-testid="fc-cancel" onClick={onClose}>取消</Button>
          {/* F-2：仅新建态出现——编辑一条已有用例时「再加一条」不是这里能表达的动作。
              缺 publiccase:item:add 时整枚不进 DOM（本仓口径：无权限的入口不渲染，不置灰）。 */}
          {!editing && canAddToPublicLibrary && (
            <Button data-testid="fc-save-to-library" loading={busy}
              onClick={() => void submit("library")}>
              保存并添加到公共用例库
            </Button>
          )}
          {/* F-1：仅新建态。「继续添加」对编辑没有意义——编辑完停在原处才是那一步的动作，
              画出来是一扇按不动的门。 */}
          {!editing && (
            <Button data-testid="fc-save-and-continue" loading={busy}
              onClick={() => void submit("again")}>
              保存并继续添加
            </Button>
          )}
          <Button type="primary" loading={busy} data-testid="fc-save" onClick={() => void submit("once")}>
            保存
          </Button>
        </div>
      }>
      <div className="tp-record-editor tp-record-editor--side-right">
        <main className="tp-record-editor__main">
          <section className="tp-record-editor__pane tp-record-editor__pane--fill">
            <header className="tp-record-editor__pane-head">
              <div className="tp-record-editor__pane-title">用例内容</div>
              <span className="tp-record-editor__pane-sub">前置条件、步骤与备注</span>
            </header>
            <div className="tp-case-form">
              <EditorField label="用例名称" required>
                <Input ref={nameRef} data-testid="fc-field-name" maxLength={255} value={name} autoFocus
                  placeholder="一句话说清要验证什么"
                  onChange={(e) => setName(e.target.value)} />
              </EditorField>
              <EditorField label="前置条件" hint="执行这条用例之前，环境 / 数据 / 账号需要处于什么状态">
                <Input.TextArea data-testid="fc-field-precondition" rows={3} maxLength={20000}
                  value={precondition} placeholder="例如：已登录管理员账号；项目内已有默认模板"
                  onChange={(e) => setPrecondition(e.target.value)} />
              </EditorField>
              <EditorField label="步骤模型" hint="步骤：逐行「步骤描述 + 预期结果」；文本：整段文本描述与预期结果">
                <Segmented data-testid="fc-field-step-model" value={stepModel}
                  onChange={(v) => setStepModel(String(v))}
                  options={STEP_MODEL_OPTIONS} />
              </EditorField>
              {stepModel === "TEXT" ? (
                <>
                  <EditorField label="步骤描述">
                    <Input.TextArea data-testid="fc-field-step-description" rows={4} maxLength={20000}
                      value={stepDescription} onChange={(e) => setStepDescription(e.target.value)}
                      placeholder="用文字描述执行步骤" />
                  </EditorField>
                  <EditorField label="预期结果">
                    <Input.TextArea data-testid="fc-field-expected-result" rows={3} maxLength={20000}
                      value={expectedResult} onChange={(e) => setExpectedResult(e.target.value)}
                      placeholder="执行后应该看到什么" />
                  </EditorField>
                </>
              ) : (
                <EditorField label="步骤描述" hint="每行一步；两列都空的行不会保存">
                  <Table<StepRow> size="small" pagination={false} rowKey="key"
                    className="tp-step-table" dataSource={steps} columns={stepColumns}
                    locale={{ emptyText: "还没有步骤；点下方「添加步骤」逐行补" }} />
                  <Button type="dashed" block data-testid="fc-step-add" style={{ marginTop: 8 }}
                    onClick={() => setSteps((xs) => [...xs, { key: nextStepKey(), desc: "", expected: "" }])}>
                    添加步骤
                  </Button>
                </EditorField>
              )}
              <EditorField label="备注" hint="只给组内看，不影响执行判定">
                <Input.TextArea data-testid="fc-field-remark" rows={3} maxLength={20000}
                  value={remark} placeholder="可选：执行注意事项、数据来源等"
                  onChange={(e) => setRemark(e.target.value)} />
              </EditorField>
              {err && <Alert type="error" showIcon data-testid="fc-save-error" message={err} />}
            </div>
          </section>
        </main>
        <aside className="tp-record-editor__side" data-testid="fc-form-side">
          <div className="tp-record-editor__side-head">
            <div className="tp-record-editor__pane-title">用例属性</div>
            <div className="tp-record-editor__pane-sub">模块、责任人与状态</div>
          </div>
          <div className="tp-record-editor__side-body">
            <EditorField label="所属模块">
              <Select data-testid="fc-field-module" allowClear style={{ width: "100%" }}
                value={moduleId ?? undefined} placeholder="未分类"
                onChange={(v) => setModuleId(v ?? null)}
                options={flattenModules(modules)} />
            </EditorField>
            <EditorField label="责任人" hint="可留空：还没定人时不伪造默认指派">
              <Select data-testid="fc-field-owner" allowClear style={{ width: "100%" }}
                value={ownerId ?? undefined} placeholder="未指派"
                onChange={(v) => setOwnerId(v ?? null)}
                options={members.map((m) => ({
                  value: m.user_id, label: m.name ?? m.account ?? m.user_id,
                }))} />
            </EditorField>
            <EditorField label="用例等级" required>
              <Select data-testid="fc-field-priority" style={{ width: "100%" }} value={priority}
                onChange={setPriority}
                options={["P0", "P1", "P2", "P3"].map((v) => ({ value: v, label: v }))} />
            </EditorField>
            <EditorField label="用例状态" required>
              <Select data-testid="fc-field-status" style={{ width: "100%" }} value={caseStatus}
                onChange={setCaseStatus} options={CASE_STATUS_OPTIONS} />
            </EditorField>
            <EditorField label="用例类型">
              <Select data-testid="fc-field-case-type" allowClear style={{ width: "100%" }}
                value={caseType} placeholder="未填写"
                onChange={(v) => setCaseType(v ?? undefined)} options={CASE_TYPE_OPTIONS} />
            </EditorField>
            <EditorField label="执行方式">
              <Select data-testid="fc-field-method" allowClear style={{ width: "100%" }}
                value={method} placeholder="未填写"
                onChange={(v) => setMethod(v ?? undefined)} options={METHOD_OPTIONS} />
            </EditorField>
            {method === "auto" && (
              <>
                <EditorField label="关联测试">
                  <Select data-testid="fc-field-test-id" allowClear style={{ width: "100%" }}
                    value={testId} placeholder="选择自动化对象类型"
                    onChange={(v) => setTestId(v ?? undefined)} options={RELATE_TEST_OPTIONS} />
                </EditorField>
                {testId === "other" && (
                  <EditorField label="测试名称" required>
                    <Input data-testid="fc-field-other-test-name" maxLength={255}
                      value={otherTestName} onChange={(e) => setOtherTestName(e.target.value)}
                      placeholder="关联测试的名称" />
                  </EditorField>
                )}
              </>
            )}
            <EditorField label="需求平台">
              <Select data-testid="fc-field-demand-platform" allowClear style={{ width: "100%" }}
                value={demandPlatform} placeholder="未关联需求平台"
                onChange={(v) => setDemandPlatform(v ?? undefined)}
                options={DEMAND_PLATFORM_OPTIONS} />
            </EditorField>
            <EditorField label="需求编号" hint="关联需求单号；平台选「其他」时请填写需求名称">
              <Input data-testid="fc-field-demand-id" maxLength={120} value={demandId}
                onChange={(e) => setDemandId(e.target.value)} placeholder="如 REQ-1234" />
            </EditorField>
            {demandPlatform === "other" && (
              <EditorField label="需求名称" required>
                <Input data-testid="fc-field-demand-name" maxLength={255} value={demandName}
                  onChange={(e) => setDemandName(e.target.value)} placeholder="需求名称" />
              </EditorField>
            )}
            <EditorField label="版本" hint="留空 = 不绑版本；默认取项目最新版本">
              <Select data-testid="fc-field-version" allowClear style={{ width: "100%" }}
                value={versionId ?? undefined} placeholder="不绑版本"
                onChange={(v) => setVersionId(v ?? null)}
                options={versions.map((v) => ({
                  value: v.id, label: v.name + (v.latest ? "（最新）" : ""),
                }))} />
            </EditorField>
            <EditorField label="模板" hint="编辑时不可换模板（字段定义会变）">
              <Select data-testid="fc-field-template" style={{ width: "100%" }} value={templateId || undefined}
                loading={loading} disabled={Boolean(editing)}
                onChange={(v) => { setTemplateId(String(v)); void loadTemplate(String(v), {}); }}
                options={templates.map((t) => ({ value: t.id, label: t.name + (t.is_default ? "（默认）" : "") }))} />
            </EditorField>
            <EditorField label="标签">
              <Select mode="tags" data-testid="fc-field-tags" style={{ width: "100%" }}
                value={tags} placeholder="回车或逗号分隔"
                tokenSeparators={[",", "，"]}
                onChange={(v: string[]) => setTags(v)} />
            </EditorField>
            <EditorField label="描述">
              <Input.TextArea rows={3} value={description}
                onChange={(e) => setDescription(e.target.value)} />
            </EditorField>
            <EditorField label="自定义字段">
              {tpl ? (
                <CustomFieldForm fields={tpl.fields} values={custom} onChange={setCustom}
                  members={members} disabled={loading} />
              ) : (
                <Typography.Text type="secondary" className="tp-text-sm">
                  {loading ? "模板字段加载中…" : "请选择模板"}
                </Typography.Text>
              )}
            </EditorField>
          </div>
          <div className="tp-record-editor__side-foot">
            前置条件 / 步骤 / 备注属于用例内容，改动会按项目开关触发自动重评审。
          </div>
        </aside>
      </div>
    </DrawerShell>
  );
}

function CasesList() {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "functional:case:create");
  const canRead = can(perms, "functional:case:read");
  const canUpdate = can(perms, "functional:case:update");
  const canDelete = can(perms, "functional:case:delete");
  const canModuleCreate = can(perms, "functional:module:create");
  const canModuleDelete = can(perms, "functional:module:delete");
  // F-2：加入公共库写的是**公共用例库**那个域，位名不是 functional:*。
  const canAddPublicCase = can(perms, "publiccase:item:add");
  // D1062：左树顶部「公共用例库 (N)」入口。MS 靠 x-pack license 才画 ModulePublicButton；
  // TP 没有 license，按自有口径用读位（没有 publiccase:library:read 的人进 /public-cases
  // 也只有 403，入口不渲染；MOUNT 时也不发那发注定 403 的取数请求）。
  const canReadPublicCase = can(perms, "publiccase:library:read");
  // D318：项目应用开关 minder.enable 管脑图入口（默认关）。取不到按开，见 shared/projectApps.ts。
  const minderOn = useAppEnabled(pid, "minder.enable");

  const [tree, setTree] = useState<FunctionalModuleNode[]>([]);
  const [members, setMembers] = useState<MemberRow[]>([]);
  const [recycledModules, setRecycledModules] = useState<FunctionalModuleNode[]>([]);
  const [treeError, setTreeError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [inRecycled, setInRecycled] = useState(false);
  const [shownRecycled, setShownRecycled] = useState(false);
  // D277：当前页用例的评审/执行结论（一次批量）。null 值代表「从未发生」，摘要缺席
  // （取数失败）才画「—」——两者不许混。
  const [summaries, setSummaries] = useState<Record<string, CaseSummary>>({});
  const [summaryError, setSummaryError] = useState(false);
  const [fieldMeta, setFieldMeta] = useState<Record<string, TemplateField>>({});
  const [current, setCurrent] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [kwDraft, setKwDraft] = useState("");
  const [keyword, setKeyword] = useState("");
  // D283：标签精确筛选（与关键字/优先级并行）
  const [tagFilter, setTagFilter] = useState("");
  // 标签框的草稿。原来用 defaultValue（非受控），「重置筛选」清得掉状态却清不掉框里的字——
  // 一个能设不能复原的把手比没有更糟。改受控后两者同一真相。
  const [tagDraft, setTagDraft] = useState("");
  const [priority, setPriority] = useState<string | undefined>();
  // 0125：用例类型 / 执行方式筛选（列筛选；与 MS TestCaseList 列 filters 对位）
  const [caseTypeFilter, setCaseTypeFilter] = useState<string | undefined>();
  const [methodFilter, setMethodFilter] = useState<string | undefined>();
  // D295：版本筛选（undefined = 全部版本）+ 下拉候选（只列 open 版本）
  // D296：版本筛选的真相在全局（顶栏切换器与这里读写同一个 store）。
  // URL 只做「进场口径」：版本视图页的「查看」带 ?version_id= 跳过来时写进全局一次。
  const [sp, setSp] = useSearchParams();
  const gvVersion = useCurrentVersion(pid);
  const setGvVersion = useGlobalVersion((s) => s.setVersion);
  // 认领：本页挂载即声明「我现在在 pid 这个项目」——项目变了要清掉上一个项目的版本，
  // 否则会拿旧项目的版本 id 去筛，界面上看就是「这个项目的用例全没了」。
  const bindGv = useGlobalVersion((s) => s.bind);
  useEffect(() => { bindGv(pid); }, [bindGv, pid]);
  const versionFilter = gvVersion ?? undefined;
  // D1340：顶栏 bind 后自动落的「最新版」不是用户拉的筛选，不能算进「高级搜索 · N」
  // （与 scenes.tsx 同一口径，store 的 autoApplied 只在 applyDefault 时为 true）。
  const autoVersion = useGlobalVersion((s) => s.autoApplied);
  const userVersion = !!versionFilter && !autoVersion;
  useEffect(() => {
    const v = sp.get("version_id");
    if (v) setGvVersion(v);
  }, [sp, setGvVersion]);
  // D234：「我关注的」是后端视图轴（与模块/关键词/高级搜索并行 AND），不做本地过滤。
  const [followedOnly, setFollowedOnly] = useState(false);
  // 快捷筛选收进「筛选」弹层（5 个件平铺约 620px，加上三件套必然折行）。
  // 版本是全局 store 里的「当前工作版本」，重置时一并回到「全部版本」——
  // 它在面板里就是一个可见条件，留着不清会让「重置」看起来只做了一半。
  const quickActive = [!!keyword, !!priority, userVersion, !!tagFilter, followedOnly,
    !!caseTypeFilter, !!methodFilter]
    .filter(Boolean).length;
  const resetQuick = (): void => {
    setKwDraft(""); setKeyword("");
    setPriority(undefined); setGvVersion(null);
    setTagDraft(""); setTagFilter(""); setFollowedOnly(false);
    setCaseTypeFilter(undefined); setMethodFilter(undefined);
    setCurrent(1);
  };
  // D268：脑图是模块树 + 便签 + 用例叶的另一个视图，不改列表面板。
  // D297：对齐 MS 的「列表 / 脑图」双视图——脑图占满右栏（原来是 760 的抽屉，
  // 层级一深就得横向拖着看），左树照旧在侧边；全屏只收起左树，不动站内顶栏。
  const [view, setView] = useState<"list" | "mind">("list");
  const [mindFull, setMindFull] = useState(false);
  // G16：脑图里的两种看法。structure = 既有结构编辑面（模块/便签/用例叶，能拖能改名）；
  // workbench = 只读骨架 + 就地编步骤（把用例内容带进脑图，不掺便签）。两者不是同一件事：
  // 前者答「用例挂在哪儿」，后者答「用例怎么验」。默认 structure，保留旧页的既有习惯。
  const [mindMode, setMindMode] = useState<"structure" | "workbench">("structure");
  // 脑图首开才拉数据（列表视图不该为一个没打开的视图付一次请求）；开过就保活，
  // 切回列表再切回来时不丢展开状态、也不把用户刚拖过的节点重排一次。
  const [mindMounted, setMindMounted] = useState(false);
  // view 是用户的意图，minderOn 是项目让不让：**两者都成立才真在看脑图**。
  // 只写 view === "mind" 会漏掉「脑图开着时管理员把开关关了」这一格：那一帧列表面板按
  // view === "list" 不画、脑图面板按 minderOn 也不画，右栏整片空白（连回不去的空白）。
  // 派生而不是写回 state：开关是别人手里的，不该拿它去改用户的视图选择——万一又打开，
  // 人还回到自己那格脑图。
  const showMind = minderOn && view === "mind";
  // G16：工作视图那一档在回收站里不出现。理由不是"顺手藏一下"，而是它的读面
  // /functional-mind/tree 只查 status==normal（mind_services.py:83/94）——回收站语境下画它，
  // 画的是一棵正常用例的树，把"当前视图里的东西"说成树里那些，是假话。
  // 派生而不写回 mindMode：人在回收站里翻一次视图不改变他选过的那档，出来还在。
  const mindWbAvailable = minderOn && !inRecycled;
  const showMindWb = showMind && mindWbAvailable && mindMode === "workbench";
  // D219：高级搜索条件组 + 列设置偏好（键 functional_case，与后端 view_type 同字）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("functional_case",
    FUNCTIONAL_COL_CHOICES.map((c) => c.key));
  useEffect(() => registerCommandActions([
    ...(canCreate && !inRecycled ? [{ id: "fc-new", label: "创建用例", run: openNewForm }] : []),
    { id: "fc-refresh", label: "刷新用例列表", run: () => { void reload(); void loadTree(); void loadPublicTotal(); } },
    ...(!inRecycled ? [{ id: "fc-export", label: "导出当前结果", run: () => void exportCases() }] : []),
    // openNewForm 不进依赖：它只调 setState（三个 setter 都恒定），所以每次渲染的那一份
    // 行为完全相同——把它加进去等于让命令面板每次渲染重注册一遍（原有写法就是这个形状）。
  ]), [canCreate, inRecycled]);
  const patchAdv = (next: FilterDoc): void => { setAdvFilter(next); setCurrent(1); };
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<CaseRow | null>(null);
  // F-1：本次「新建会话」已经落库几条，用来把 toast 说成「继续录第 N 条」。
  // 计数器的真相必须在**父组件**：CaseFormDrawer 的 DrawerShell 带 destroyOnHidden
  // （functionalCases.tsx:330），计数器挂抽屉内部就是一关抽屉归零，
  // 第二批的第一条仍报「第 1 条」——那是假话。归零由 openNewForm 负责。
  const [batchSaved, setBatchSaved] = useState(0);
  /** 「新建用例」的唯一开法。两个入口（命令面板与页头按钮，本文件各一处）都走这里：
   *  把「计数归零」和「开抽屉」绑成一个动作，就不存在「一个入口归零了另一个忘了」。
   *  行首「编辑」不走它（setEditing(r) 那条），也不该归零——编辑不产出新用例。 */
  const openNewForm = (): void => { setEditing(null); setBatchSaved(0); setFormOpen(true); };
  // F-2：抽屉脚部那条「保存并添加到公共用例库」——用例建好后抽屉就关了（destroyOnHidden），
  // 所以要把新用例的 id 接到抽屉之外，否则选库框不知道该往库里放什么。
  const [libraryPickFor, setLibraryPickFor] = useState<CaseRow | null>(null);
  // D554：批量加入公共库。勾选多条后从批量菜单开同一个选库框（caseIds 传勾选集）。
  const [batchLibOpen, setBatchLibOpen] = useState(false);
  /** 行详情抽屉（2026-12-03）：列表里先看，完整编辑再跳页。 */
  const [preview, setPreview] = useState<CaseRow | null>(null);
  const narrowCols = useNarrowColumns();
  // D1530：视口断点量不到「表卡此刻有多宽」——1440 视口侧栏展开时表卡 clientWidth 只有
  // 887，8 列（勾选 88 + ID 80 + 名称地板 180 + 更新时间 150 + 责任人 80 + 等级 76 +
  // 状态 88 + 操作 180 = 922）溢 35；同一个 1440 视口收起侧栏时 963 又能装下。
  // 按表卡容器实测宽从低优先级列逐列收（先例 caseReviewDetail.tsx:193-208 / D1061，
  // uiElements.tsx:200-214 / D1160）。jsdom 量不到（clientWidth=0、无 ResizeObserver）
  // → null，回退上面的视口列集，既有宽档断言不变。
  const [tableBoxEl, setTableBoxEl] = useState<HTMLDivElement | null>(null);
  const [tableBoxW, setTableBoxW] = useState<number | null>(null);
  useEffect(() => {
    if (!tableBoxEl) { setTableBoxW(null); return undefined; }
    const measure = () => setTableBoxW(tableBoxEl.clientWidth > 0 ? tableBoxEl.clientWidth : null);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(tableBoxEl);
    return () => ro.disconnect();
  }, [tableBoxEl]);
  // W4（D711）：≤1200 时左树收成抽屉（同 scenes.tsx），否则列表被 288 常驻树挤到 <700。
  const narrow = useNarrowLayout();
  const [treeDrawerOpen, setTreeDrawerOpen] = useState(false);
  // 深链 ?detail=<id>：分享/刷新后仍打开同一条（行到货后再认，避免拿空列表判否）。
  const openPreview = (r: CaseRow) => {
    setPreview(r);
    setSp((prev) => { const n = new URLSearchParams(prev); n.set("detail", r.id); return n; }, { replace: true });
  };
  const closePreview = () => {
    setPreview(null);
    setSp((prev) => { const n = new URLSearchParams(prev); n.delete("detail"); return n; }, { replace: true });
  };
  const [purge, setPurge] = useState<CaseRow | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);
  // F-10「查看引用」的当前行。存**行对象**而不是 id：抽屉标题那句「对象「X」正被谁引用」
  // 要显示看的是谁，拿 id 回当前页的列表里查名字是第二次真相（翻过页后就查不到了）。
  const [refsRow, setRefsRow] = useState<CaseRow | null>(null);
  // D232：批量编辑（优先级/模块）。勾选只在「有写位 + 非回收站」时出现；
  // 每次列表重取都清空勾选——不在看不见的行上暗改（D395 起「选择所有数据」是显式例外：
  // 用户主动选了跨页全量，切页保留；换筛选则退出并清空）。
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // D395：表头「选择所有数据 / 选择可见数据」（与场景页 D291 同口径）。
  // 用筛选指纹判定「是否换了筛选」：筛选项的任何一处变化都必须退出全选模式，
  // 否则批量接口会拿旧条件的 id 去改新筛选结果（比「只选前一页」更糟的静默错）。
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);
  const selAllRef = useRef(false);
  const selAllSigRef = useRef("");
  const [batchOpen, setBatchOpen] = useState(false);
  const [batchPrio, setBatchPrio] = useState<string | undefined>();
  const [batchModule, setBatchModule] = useState("__keep__");
  // D330：需求单号两个态——文本框「留空 = 不改」，清空必须是显式勾选。
  // 为什么不能只靠文本框：弹窗打开时它是空的，「用户没填」与「用户要解绑」画出来一模一样。
  const [batchDemand, setBatchDemand] = useState("");
  const [batchDemandClear, setBatchDemandClear] = useState(false);
  // D551：标签三模式——不改 / 替换（整份覆盖）/ 追加或删除（在每条自己的标签上动）。
  // 「不改」必须是显式默认：弹窗打开时标签是空的，「用户没填」与「用户要清空」画出来一样。
  const [batchTagMode, setBatchTagMode] = useState<"keep" | "replace" | "add" | "remove">("keep");
  const [batchTags, setBatchTags] = useState<string[]>([]);
  const [batchBusy, setBatchBusy] = useState(false);
  // D233：批量复制。模块默认「保持原模块」；后缀留空 = 副本与源同名（后端上限 255）。
  const [copyOpen, setCopyOpen] = useState(false);
  const [copyModule, setCopyModule] = useState("__same__");
  const [copySuffix, setCopySuffix] = useState("（副本）");
  const [copyBusy, setCopyBusy] = useState(false);
  // 0125：批量关联需求（平台级联）/ 批量删除 / 批量依赖图。
  const [demandOpen, setDemandOpen] = useState(false);
  const [demandPlatformB, setDemandPlatformB] = useState<string | undefined>();
  const [demandIdB, setDemandIdB] = useState("");
  const [demandNameB, setDemandNameB] = useState("");
  const [batchDeleting, setBatchDeleting] = useState(false);
  const [batchGraphOpen, setBatchGraphOpen] = useState(false);
  // D550：行内「复制」复用批量复制的弹窗与提交，只把目标行换成单条 id；null = 批量态。
  const [copyOne, setCopyOne] = useState<CaseRow | null>(null);
  // D552：批量移动到模块（端点 functional_case_batch_move，D676 已落地；全有或全无，
  // 不传 module_id = 移到未分类）。与批量编辑里的「模块」下拉不同：那是一个可改属性、
  // 与优先级/需求单号同弹窗；这是一个独立把手，模块树层级可见、语义是「移动」。
  const [moveOpen, setMoveOpen] = useState(false);
  const [moveTarget, setMoveTarget] = useState<string>("__unfiled__");
  const [moving, setMoving] = useState(false);
  // D205：Excel 导入/导出/模板。导入错误按后端 details.errors 原样列行号。
  const [importing, setImporting] = useState(false);
  const [importErrs, setImportErrs] = useState<{ message: string; rows: { row: number; message: string }[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  // D339：`.xmind` 往返。脑图的错误定位是「模块/用例名」路径而不是行号，所以单独一份 state。
  const [xmindImporting, setXmindImporting] = useState(false);
  const [xmindErrs, setXmindErrs] = useState<{ message: string; rows: { path: string; message: string }[] } | null>(null);
  const xmindRef = useRef<HTMLInputElement>(null);
  // D236：统计弹层。分组轴三选一；范围跟随当前视图（正常/回收站）。
  const [statsOpen, setStatsOpen] = useState(false);
  const [statsGroup, setStatsGroup] = useState<CaseStatsGroupBy>("priority");
  const [stats, setStats] = useState<CaseStats | null>(null);
  const [statsBusy, setStatsBusy] = useState(false);

  const loadTree = useCallback(async () => {
    setTreeError(null);
    try {
      const t = await functionalApi.tree(pid, inRecycled);
      setTree(t.tree);
      setRecycledModules(t.recycled);
    } catch (e) {
      setTree([]);
      setRecycledModules([]);
      setTreeError(e instanceof ApiErr ? e.message : "模块树加载失败");
    }
  }, [pid, inRecycled]);
  useEffect(() => { void loadTree(); }, [loadTree]);
  // D1062：「公共用例库 (N)」的 N。TP 的公共库按「库」组织（不是 MS 的模块树），
  // 所以 N = 当前项目可见的库总数（列表 total）；只取 size=1 拿 total，不拉行。
  // 拿不到（权限/网络）静默置 null → 入口照在、不画数字：这不是功能用例页的故障，
  // 不该弹 toast、更不能把「不知道」画成 0。无读位连请求都不发。
  const [publicTotal, setPublicTotal] = useState<number | null>(null);
  const loadPublicTotal = useCallback(async () => {
    if (!canReadPublicCase) { setPublicTotal(null); return; }
    try {
      const r = await get<{ total: number | null }>("/public-libraries?project_id=" +
        encodeURIComponent(pid) + "&current=1&size=1", { silent: true });
      setPublicTotal(r.total ?? null);
    } catch { setPublicTotal(null); }
  }, [pid, canReadPublicCase]);
  useEffect(() => { void loadPublicTotal(); }, [loadPublicTotal]);
  // D295：版本筛选的候选（一份共用，见 shared/versionOptions；关掉/无权限 → 空 → 筛选不出现）
  const versionOpts = useVersionOptionsFetch(pid);
  useEffect(() => {
    void (async () => {
      try {
        const r = await get<{ items: MemberRow[] }>("/projects/" + encodeURIComponent(pid) + "/members",
          { silent: true });
        setMembers(r.items);
      } catch { setMembers([]); }
    })();
  }, [pid]);

  /** D395：列表条件的唯一组装点——load 与「选择所有数据」的翻页拉取共用，
   *  避免两条路径各拼一套参数、筛出两份不同的集合。 */
  type FcQuery = {
    pid: string; moduleId: string | null; priority: string | undefined;
    keyword: string; tag: string; versionId: string | undefined;
    caseType: string | undefined; method: string | undefined;
    inRecycled: boolean; followedOnly: boolean; filter: FilterDoc;
    current: number; pageSize: number;
  };
  const query = useMemo<FcQuery>(() => ({
    pid, moduleId: selected, priority, keyword, tag: tagFilter,
    versionId: versionFilter, caseType: caseTypeFilter, method: methodFilter,
    inRecycled, followedOnly, filter: advFilter,
    current, pageSize,
  }), [pid, selected, priority, keyword, tagFilter, versionFilter,
    caseTypeFilter, methodFilter, inRecycled,
    followedOnly, advFilter, current, pageSize]);

  const buildListQuery = useCallback((sizeArg: number, currentArg: number, axes: FcQuery) => ({
    project_id: axes.pid, module_id: axes.moduleId ?? undefined, priority: axes.priority,
    keyword: axes.keyword || undefined, tag: axes.tag || undefined,
    version_id: axes.versionId, case_type: axes.caseType, method: axes.method,
    recycled: axes.inRecycled, current: currentArg, size: sizeArg,
    ...(axes.followedOnly ? { followed_by_me: true } : {}),
    ...(isFilterEmpty(axes.filter) ? {} : { filter: JSON.stringify(axes.filter) }),
  }), []);

  /** 筛选指纹：全选模式只对「按下全选时的那套条件」负责；任何筛选变化都退出。 */
  const filterSig = JSON.stringify([pid, selected, priority, keyword, tagFilter, versionFilter,
    caseTypeFilter, methodFilter, inRecycled, followedOnly,
    isFilterEmpty(advFilter) ? null : advFilter]);
  /** D417：空态要说「是被筛空的还是真没有」，判据只能有一套——读**已提交**的筛选轴，
   *  与 `buildListQuery` 打的轴逐条对齐（草稿态的 kwDraft/tagDraft 不参与：输入框里没敲
   *  回车的那半截关键词不许替用户背锅，同 api 页 D47-b 口径）。 */
  const isFiltered = Boolean(selected) || Boolean(keyword) || Boolean(tagFilter)
    || Boolean(priority) || userVersion || followedOnly
    || Boolean(caseTypeFilter) || Boolean(methodFilter) || !isFilterEmpty(advFilter);
  /** 「清除筛选」摘的是 `isFiltered` 看过的那全部轴：摘一半会让按钮按下去表格还是空，
   *  那比没有按钮更糟。页码由 resetQuick 归 1；模块树选择一并回「全部」。 */
  const clearAllFilters = (): void => {
    resetQuick();
    setSelected(null);
    setAdvFilter(emptyFilter());
  };

  const fetchPage = useCallback(async (q: FcQuery) => {
    const r = await functionalApi.listCases(buildListQuery(q.pageSize, q.current, q));
    return { items: r.items, total: r.total };
  }, [buildListQuery]);

  const { rows, total, loading, error: loadError, reload, setRows } = useServerList({
    query,
    load: fetchPage,
    errorText: (e) => (e instanceof ApiErr ? e.message : "用例列表加载失败"),
    onLoaded: (q) => {
      // D180：视图模板随成功路径追平（失败路径不碰，防「回收站视图」标签说谎）。
      setShownRecycled(q.inRecycled);
      // D232：结果集变了，勾选作废（只对眼前这批行负责）；全选模式是显式例外。
      if (!selAllRef.current) setSelectedIds([]);
    },
  });

  // ── 拖拽排序（2026-12-11）：把 fromId 挪到 toId 的位置，整批提交（只传本次可见的行）──
  async function moveTo(fromId: string, toId: string): Promise<void> {
    const ids = rows.map((r) => r.id);
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    if (from < 0 || to < 0 || from === to) return;
    ids.splice(to, 0, ids.splice(from, 1)[0]);
    try {
      await functionalApi.sortCases({ project_id: pid, ids });
      await reload(); // 以服务端返回的权威序重画
      message.success("顺序已保存");
    } catch { /* toast 已在 client 弹 */ }
  }

  // D395：换筛选 = 换集合，退出全选模式并清空；同筛选下翻页保留跨页全量。
  useEffect(() => {
    if (selAllRef.current && selAllSigRef.current !== filterSig) {
      selAllRef.current = false;
      setSelAll(false);
    }
  }, [filterSig]);

  // 深链 ?detail=<id>：行到货后再认（避免拿空列表判否）。
  useEffect(() => {
    const id = sp.get("detail");
    if (!id) return;
    const hit = rows.find((r) => r.id === id);
    if (hit) setPreview(hit);
  }, [rows, sp]);

  // D277：当前页评审/执行结论一次批量取（rows 身份变化 = 任何刷新/翻页/筛选）。
  useEffect(() => {
    if (rows.length === 0) { setSummaries({}); setSummaryError(false); return; }
    let alive = true;
    setSummaryError(false);
    void (async () => {
      try {
        const out = await post<{ items: CaseSummary[]; total: number }>(
          "/functional-case-summary-batch",
          { project_id: pid, case_ids: rows.map((r) => r.id) },
          { silent: true },
        );
        if (!alive) return;
        setSummaries(Object.fromEntries(out.items.map((x) => [x.case_id, x])));
      } catch {
        if (!alive) return;
        setSummaries({});
        setSummaryError(true);
      }
    })();
    return () => { alive = false; };
  }, [pid, rows]);

  useEffect(() => {
    void (async () => {
      try {
        const r = await projectMetaApi.templates(pid, "functional");
        const details = await Promise.all(r.items.map((t) =>
          projectMetaApi.template(pid, t.id).catch(() => null)));
        const map: Record<string, TemplateField> = {};
        for (const d of details) {
          if (!d) continue;
          for (const f of d.fields) map[f.field_id] = f;
        }
        setFieldMeta(map);
      } catch { setFieldMeta({}); }
    })();
  }, [pid]);

  const modNames = moduleNameMap(tree);
  const customText = (r: CaseRow): string => {
    const entries = Object.entries(r.custom_fields ?? {});
    if (!entries.length) return "—";
    return entries.map(([fid, val]) => {
      const f = fieldMeta[fid];
      const label = f?.name ?? fid.slice(0, 8);
      let shown: string;
      if (Array.isArray(val)) shown = val.join("、");
      else if (f?.options?.length && typeof val === "string") {
        shown = f.options.find((o) => o.value === val)?.label ?? val;
      } else shown = String(val ?? "");
      return label + "：" + shown;
    }).join("；");
  };

  function toggleRecycled(): void {
    setInRecycled((v) => !v);
    setSelected(null);
    setCurrent(1);
  }

  /** D234：关注/取关只改本行；在「我关注的」视图里取关后该行不该再出现，整页重取。 */
  async function toggleFollow(r: CaseRow): Promise<void> {
    try {
      const out = r.followed
        ? await functionalApi.unfollowCase(pid, r.id)
        : await functionalApi.followCase(pid, r.id);
      if (followedOnly && !out.following) {
        await reload();
      } else {
        setRows((prev) => prev.map((x) =>
          x.id === r.id ? { ...x, followed: out.following } : x));
      }
    } catch { /* toast */ }
  }
  async function removeOne(r: CaseRow): Promise<void> {
    try {
      await functionalApi.deleteCase(pid, r.id);
      message.success("已放入回收站");
      await reload();
    } catch { /* toast */ }
  }
  async function restoreOne(r: CaseRow): Promise<void> {
    try {
      await functionalApi.restoreCase(pid, r.id);
      message.success("已恢复");
      await reload();
    } catch { /* toast */ }
  }
  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await functionalApi.purgeCase(pid, purge.id, purgeName);
      message.success("已彻底删除");
      setPurge(null); setPurgeName("");
      await reload();
    } catch { /* toast */ } finally { setPurging(false); }
  }

  // ── D395：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）───────────────
  // 「所有数据」由前端按当前筛选翻页拉全量 id；上限与后端批量 schema 同尺
  // （shared/selectAll: MAX_SELECT_ALL），超限时菜单项禁用并写明原因。
  /** 只选当前页（MS 的「选择可见数据」） */
  function pickVisible(on: boolean): void {
    selAllRef.current = false;
    setSelAll(false);
    setSelectedIds(on ? rows.map((r) => r.id) : []);
  }
  async function selectAllData(): Promise<void> {
    setSelAllBusy(true);
    try {
      const { ids, truncated } = await fetchAllIds(
        async (cur) => {
          const page = await functionalApi.listCases(buildListQuery(200, cur, query));
          return { items: page.items, total: page.total ?? null };
        },
        (r) => r.id,
      );
      selAllRef.current = true;
      selAllSigRef.current = filterSig;
      setSelAll(true);
      setSelectedIds(ids);
      if (truncated) message.warning("一次最多全选 " + MAX_SELECT_ALL + " 条，请先用筛选缩小范围");
      else message.success("已选择当前筛选下的 " + ids.length + " 条用例");
    } catch {
      // client 已统一提示；保持原选择不动（半截集合比原样更糟）
    } finally {
      setSelAllBusy(false);
    }
  }
  /** 批量动作成功后清空选择并退出全选模式（否则表头还勾着、批量条却没了） */
  function clearSel(): void {
    selAllRef.current = false;
    setSelAll(false);
    setSelectedIds([]);
  }

  // ── D253：回收站批量恢复（后端 batch-restore 早就在，界面只差这一根线）──────
  // 后端口径是「能恢复的都恢复，不在回收站的跳过」，不是全有或全无——文案必须如实说，
  // 恢复数与勾选数不一致时把跳过数报出来，别让用户以为整批成功。
  const [restoring, setRestoring] = useState(false);
  function batchRestore(): void {
    Modal.confirm({
      centered: true,
      title: "恢复所选 " + selectedIds.length + " 条用例？",
      content: "只恢复仍在回收站的用例；已被恢复或已彻底删除的会跳过。恢复后回到原模块。",
      okText: "恢复",
      onOk: async () => {
        setRestoring(true);
        try {
          const r = await functionalApi.batchRestore(pid, selectedIds);
          const skipped = selectedIds.length - r.affected;
          if (skipped > 0) {
            message.success("已恢复 " + r.affected + " 条，跳过 " + skipped + " 条（已不在回收站）");
          } else {
            message.success("已恢复 " + r.affected + " 条");
          }
          clearSel();
          await reload();
          await loadTree(); // 模块计数与回收站计数都会变
        } catch { /* client 已 toast；选择保留让用户改名单 */ }
        finally { setRestoring(false); }
      },
    });
  }

  // ── D254：回收站批量彻底删除 ────────────────────────────────────────────
  // 单条的护栏是「逐字输入用例名」，批量里 N 个名字没法逐个输——改成输固定短语
  // 「彻底删除」，并在弹窗里点名要删的前几条。后端 batch-purge 同样是「能删的都删、
  // 不在回收站的跳过」，跳过数必须如实报出来。
  const [batchPurgeOpen, setBatchPurgeOpen] = useState(false);
  const [batchPurgeWord, setBatchPurgeWord] = useState("");
  const [batchPurging, setBatchPurging] = useState(false);
  const selectedRows = rows.filter((r) => selectedIds.includes(r.id));
  async function doBatchPurge(): Promise<void> {
    setBatchPurging(true);
    try {
      const r = await functionalApi.batchPurge(pid, selectedIds);
      const skipped = selectedIds.length - r.affected;
      if (skipped > 0) {
        message.success("已彻底删除 " + r.affected + " 条，跳过 " + skipped + " 条（已不在回收站）");
      } else {
        message.success("已彻底删除 " + r.affected + " 条");
      }
      setBatchPurgeOpen(false);
      setBatchPurgeWord("");
      clearSel();
      await reload();
      await loadTree();
    } catch { /* client 已 toast；弹窗留着让用户重试 */ }
    finally { setBatchPurging(false); }
  }

  // ── D232：批量编辑 ───────────────────────────────────────────────────────
  function openBatch(): void {
    setBatchPrio(undefined);
    setBatchModule("__keep__");
    setBatchDemand("");
    setBatchDemandClear(false);
    setBatchTagMode("keep"); // D551：标签模式与值一并复位，避免上次弹窗的残留
    setBatchTags([]);
    setBatchOpen(true);
  }

  async function submitBatch(): Promise<void> {
    const body: CaseBatchUpdateBody = { project_id: pid, case_ids: selectedIds };
    if (batchPrio) body.priority = batchPrio;
    if (batchModule !== "__keep__") {
      body.module_set = true;
      body.module_id = batchModule === "__unfiled__" ? null : batchModule;
    }
    // D330：勾了「清空」才发 null；否则只有填了非空白文本才发值。
    // trim 后判空 = 用户只打了空格时按「不改」处理（后端对纯空白是 422，这里不制造那种报错）。
    if (batchDemandClear) {
      body.demand_id_set = true;
      body.demand_id = null;
    } else if (batchDemand.trim()) {
      body.demand_id_set = true;
      body.demand_id = batchDemand.trim();
    }
    // D551：标签。replace = 整份覆盖（空数组 = 清空）；add/remove 在每条自己的标签上动。
    // 三模式都只在非「不改」时发 tags_set，与后端哨兵同口径。
    if (batchTagMode === "replace") {
      body.tags_set = true;
      body.tags_replace = batchTags;
    } else if (batchTagMode === "add") {
      body.tags_set = true;
      body.tags_add = batchTags;
    } else if (batchTagMode === "remove") {
      body.tags_set = true;
      body.tags_remove = batchTags;
    }
    if (!body.priority && !body.module_set && !body.demand_id_set && !body.tags_set) {
      // 不发空请求：后端会 422 `empty_update`，前端先拦住（同样的口径，少一次往返）。
      message.warning("至少选择优先级、模块、需求单号或标签");
      return;
    }
    setBatchBusy(true);
    try {
      const r = await functionalApi.batchUpdate(body);
      message.success(`已更新 ${r.affected} 条`);
      setBatchOpen(false);
      clearSel();
      await reload();
      await loadTree(); // 模块计数会变（直属用例数）
    } catch { /* toast 已由 client 出 */ } finally { setBatchBusy(false); }
  }

  // ── D552：批量移动到模块 ─────────────────────────────────────────────────
  // 端点 functional_case_batch_move（D676）：全有或全无，任一不存在/已回收 → 404 整批不动。
  // 不传 module_id = 移到未分类（与单条 PATCH 的 module_set=null 同口径）。
  async function submitMove(): Promise<void> {
    setMoving(true);
    try {
      const body: Record<string, unknown> = { project_id: pid, case_ids: selectedIds };
      if (moveTarget !== "__unfiled__") body.module_id = moveTarget;
      const r = await post<{ moved: number }>("/functional-cases/batch-move", body);
      message.success("已移动 " + r.moved + " 条用例");
      setMoveOpen(false);
      clearSel();
      await reload();
      await loadTree(); // 模块计数会变（用例移进移出）
    } catch { /* toast 已由 client 出 */ } finally { setMoving(false); }
  }

  // ── D233：批量复制 ───────────────────────────────────────────────────────
  function openCopy(): void {
    setCopyOne(null);
    setCopyModule("__same__");
    setCopySuffix("（副本）");
    setCopyOpen(true);
  }

  // D550：行内「复制」——与批量复制共用弹窗/提交，只把目标行设为当前这条。
  function openCopyOne(r: CaseRow): void {
    setCopyOne(r);
    setCopyModule("__same__");
    setCopySuffix("（副本）");
    setCopyOpen(true);
  }

  async function submitCopy(): Promise<void> {
    // D550：行内复制把目标行设为 copyOne（单条），批量态则用勾选的 selectedIds。
    const ids = copyOne ? [copyOne.id] : selectedIds;
    const body: CaseBatchCopyBody = {
      project_id: pid, case_ids: ids, name_suffix: copySuffix,
    };
    if (copyModule !== "__same__") {
      body.module_set = true;
      body.module_id = copyModule === "__unfiled__" ? null : copyModule;
    }
    setCopyBusy(true);
    try {
      const r = await functionalApi.batchCopy(body);
      message.success(`已复制 ${r.affected} 条`);
      setCopyOpen(false);
      setCopyOne(null);
      clearSel();
      await reload();
      await loadTree(); // 模块计数会变（副本落在哪个模块由这里重算）
    } catch { /* toast 已由 client 出 */ } finally { setCopyBusy(false); }
  }

  async function submitDemand(): Promise<void> {
    if (!demandIdB.trim()) { message.warning("请填写需求编号"); return; }
    if (demandPlatformB === "other" && !demandNameB.trim()) {
      message.warning("需求平台选「其他」时请填写需求名称"); return;
    }
    setBatchBusy(true);
    try {
      const r = await functionalApi.batchUpdate({
        project_id: pid, case_ids: selectedIds, demand_id_set: true,
        demand_id: demandIdB.trim(), demand_platform: demandPlatformB ?? null,
        demand_name: demandNameB.trim() || null,
      });
      message.success(`已为 ${r.affected} 条用例关联需求`);
      setDemandOpen(false);
      clearSel();
      await reload();
    } catch { /* toast 已由 client 出 */ } finally { setBatchBusy(false); }
  }

  async function submitBatchDelete(): Promise<void> {
    setBatchDeleting(true);
    try {
      const r = await functionalApi.batchDelete(pid, selectedIds);
      message.success(`已放入回收站 ${r.affected} 条`);
      clearSel();
      await reload();
      await loadTree();
    } catch { /* toast 已由 client 出 */ } finally { setBatchDeleting(false); }
  }

  async function exportSelectedXmind(): Promise<void> {
    try {
      downloadBlob(await functionalApi.exportXmind({
        project_id: pid, ids: selectedIds.join(","),
      }), "功能用例-所选.xmind");
    } catch { /* toast 已由 client 出 */ }
  }

  async function downloadTemplate(): Promise<void> {
    try {
      downloadBlob(await functionalApi.importTemplate(pid), "功能用例导入模板.xlsx");
    } catch { /* toast 已由 client 出 */ }
  }
  /** D235：导出与列表同一把尺（模块/关键词/优先级/高级搜索/我关注的），不再「所见非所得」。 */
  async function exportCases(): Promise<void> {
    try {
      downloadBlob(await functionalApi.exportCases({
        project_id: pid, module_id: selected ?? undefined,
        keyword: keyword || undefined, priority: priority || undefined,
        ...(followedOnly ? { followed_by_me: true } : {}),
        ...(isFilterEmpty(advFilter) ? {} : { filter: JSON.stringify(advFilter) }),
      }), "功能用例.xlsx");
    } catch { /* toast 已由 client 出 */ }
  }
  /** D235：导出所选——只认勾选的 id（后端再与项目边界 AND）。 */
  async function exportSelected(): Promise<void> {
    try {
      downloadBlob(await functionalApi.exportCases({
        project_id: pid, ids: selectedIds.join(","),
      }), "功能用例-所选.xlsx");
    } catch { /* toast 已由 client 出 */ }
  }
  async function pickImport(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const f = e.target.files?.[0];
    e.target.value = ""; // 同一文件连选两次也要触发 change
    if (!f) return;
    setImporting(true);
    setImportErrs(null);
    try {
      const fd = new FormData();
      fd.append("project_id", pid);
      if (selected) fd.append("module_id", selected);
      fd.append("file", f);
      const r = await functionalApi.importCases(fd);
      message.success(`导入成功：${r.created} 条`);
      await reload();
      await loadTree();
    } catch (err: unknown) {
      if (err instanceof ApiErr) {
        const det = err.details as { errors?: { row: number; message: string }[] } | undefined;
        setImportErrs({ message: err.message, rows: det?.errors ?? [] });
      } else {
        setImportErrs({ message: "导入没成功", rows: [] });
      }
    } finally {
      setImporting(false);
    }
  }

  // ── D339：`.xmind` 模板 / 导出 / 导入 ─────────────────────────────────────
  async function downloadXmindTemplate(): Promise<void> {
    try {
      downloadBlob(await functionalApi.xmindTemplate(pid), "功能用例导入模板.xmind");
    } catch { /* toast 已由 client 出 */ }
  }
  /** 导出脑图跟随左侧选中的模块（没选 = 整项目），与「导出所选」的所见即所得口径一致。 */
  async function exportXmind(): Promise<void> {
    try {
      downloadBlob(await functionalApi.exportXmind({
        project_id: pid, module_id: selected ?? undefined,
      }), "功能用例.xmind");
    } catch { /* toast 已由 client 出 */ }
  }
  async function pickXmind(e: ChangeEvent<HTMLInputElement>): Promise<void> {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (!f) return;
    setXmindImporting(true);
    setXmindErrs(null);
    try {
      const fd = new FormData();
      fd.append("project_id", pid);
      fd.append("file", f);
      const r = await functionalApi.importXmind(fd);
      message.success(`导入成功：新建 ${r.created} 条、更新 ${r.updated} 条`);
      await reload();
      await loadTree();
    } catch (err: unknown) {
      if (err instanceof ApiErr) {
        const det = err.details as { errors?: { path: string; message: string }[] } | undefined;
        setXmindErrs({ message: err.message, rows: det?.errors ?? [] });
      } else {
        setXmindErrs({ message: "导入没成功", rows: [] });
      }
    } finally {
      setXmindImporting(false);
    }
  }

  // ── D236：统计 ───────────────────────────────────────────────────────────
  async function loadStats(groupBy: CaseStatsGroupBy): Promise<void> {
    setStatsGroup(groupBy);
    setStatsBusy(true);
    try {
      setStats(await functionalApi.stats({
        project_id: pid, group_by: groupBy, recycled: inRecycled,
      }));
    } catch {
      setStats(null); // 错误提示由 client 统一出；弹层里如实显示「没有数据」
    } finally { setStatsBusy(false); }
  }

  function openStats(): void {
    setStatsOpen(true);
    void loadStats(statsGroup);
  }

  // 批量入口（2026-12-11 业主口径）：不再插一条横条，收进行首竖排 ⋮ 的小弹窗。
  // 选择「全部」仍走表头范围箭头（SelectScopeTitle），菜单里不重复。
  const fcBatchMenu: BatchMenuSpec | null = selectedIds.length === 0 ? null : inRecycled ? {
    count: selectedIds.length,
    scope: selAll ? "all" : "page",
    onClear: clearSel,
    testId: "fc-batch-bar",
    busy: restoring,
    actions: [
      ...(canUpdate ? [{
        key: "restore", label: "批量恢复", testId: "fc-batch-restore",
        onClick: () => batchRestore(),
      }] : []),
      ...(canDelete ? [{
        key: "purge", label: "批量彻底删除", danger: true as const, testId: "fc-batch-purge",
        onClick: () => { setBatchPurgeWord(""); setBatchPurgeOpen(true); },
      }] : []),
    ],
  } : {
    count: selectedIds.length,
    scope: selAll ? "all" : "page",
    onClear: clearSel,
    testId: "fc-batch-bar",
    actions: [
      ...(canCreate ? [{
        key: "export", label: "导出所选", testId: "fc-export-selected",
        onClick: () => void exportSelected(),
      }] : []),
      ...(canRead ? [{
        key: "export-xmind", label: "导出所选脑图", testId: "fc-export-selected-xmind",
        onClick: () => void exportSelectedXmind(),
      }] : []),
      ...(canUpdate ? [{
        key: "relate-demand", label: "关联需求", testId: "fc-batch-relate-demand",
        onClick: () => { setDemandPlatformB(undefined); setDemandIdB(""); setDemandNameB(""); setDemandOpen(true); },
      }] : []),
      ...(canUpdate ? [{ key: "edit", label: "批量编辑", testId: "fc-batch-edit", onClick: openBatch }] : []),
      // D552：独立「移动到模块」把手（与批量编辑里的模块下拉不同：模块树层级可见、语义是移动）。
      ...(canUpdate ? [{
        key: "move", label: "移动到模块", testId: "fc-batch-move",
        onClick: () => { setMoveTarget("__unfiled__"); setMoveOpen(true); },
      }] : []),
      ...(canCreate ? [{ key: "copy", label: "批量复制", testId: "fc-copy", onClick: openCopy }] : []),
      // D554：批量加入公共库（门控 publiccase:item:add，与单条加入同一位）。
      ...(canAddPublicCase ? [{
        key: "add-lib", label: "批量加入公共库", testId: "fc-batch-add-lib",
        onClick: () => setBatchLibOpen(true),
      }] : []),
      ...(canRead ? [{
        key: "graph", label: "生成依赖图", testId: "fc-batch-graph",
        onClick: () => setBatchGraphOpen(true),
      }] : []),
      ...(canDelete ? [{
        key: "delete", label: "批量删除", danger: true as const, separatorBefore: true,
        testId: "fc-batch-delete",
        onClick: () => {
          Modal.confirm({
            centered: true,
            title: `把所选 ${selectedIds.length} 条用例放入回收站？`,
            content: "软删，可恢复；彻底删除需在回收站逐字确认名称。已被计划挂着的用例会被拒绝。",
            okText: "放入回收站", cancelText: "取消", okButtonProps: { danger: true },
            onOk: async () => { await submitBatchDelete(); },
          });
        },
      }] : []),
    ],
  };

  // D711：左树与右栏改走 ui/MasterDetail 的主从两栏（同 api.tsx / scenes.tsx 先例）。
  // ≤1200（narrow）时左树收成抽屉入口：常驻 288 会把右栏表格挤到 700 以下（实测 1024
  // 时 clientWidth 只有 526，表格横向溢出 104px）。桌面与窄屏共用同一棵树，窄屏选中即关抽屉。
  const treeNode = (
    <Card size="small" data-testid="fc-tree-aside">
      {/* 与接口/场景两页同构：树住进吃满列高的白卡（此前裸 div + overflow:auto，
          空树时左栏只剩 40px 高的一条，与右侧表格的底边完全对不上）。 */}
      <ModuleTree projectId={pid} tree={toModNodes(tree)} recycled={toModNodes(recycledModules)}
        inRecycled={inRecycled} onToggleRecycled={toggleRecycled}
        selected={selected} onSelect={(id) => { setSelected(id); setCurrent(1); if (narrow) setTreeDrawerOpen(false); }}
        onChanged={() => { void loadTree(); void reload(); }}
        canManage={canModuleDelete} canCreate={canModuleCreate}
        apiBase="/functional-modules" allLabel="全部用例" noun="用例"
          totalCount={total}
        // D1062：顶部「公共用例库 (N)」——点击去 workspace 级库列表。
        publicCount={publicTotal}
        onPublic={canReadPublicCase ? () => nav("/public-cases") : undefined}
        loadError={treeError}
        countTip="徽标是该模块直属的用例数（不含子模块）"
        deleteHint="模块下还有子模块或用例时会被拒绝（409）；请先移走或回收它们。" />
    </Card>
  );


  // D711：列定义上移成局部常量，表宽由 columnsScrollX 现算。列顺序按 MeterSphere 3.2.9
  // 在线实采（docs/ms-3.2.9-live-evidence/AUDIT-DOM.md:60）与 FUNCTIONAL_COL_CHOICES 一致。
  const fcColumnsAll: NonNullable<AdminTableProps<CaseRow>["columns"]>[number][] = [
    { title: "ID", key: "num", width: 80, render: (_, r) => (
      <Typography.Text type="secondary" className="tp-text-sm">{r.num}</Typography.Text>) },
    { title: "用例名称", dataIndex: "name", key: "name",
      render: (v: string, r: CaseRow) => (
      <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
        <div style={{ minWidth: 0, flex: 1 }}>
          <CellMain title={v} sub={r.description ?? undefined}
            main={r.recycled ? v : (
              <Typography.Link data-testid="fc-row-name" onClick={() => openPreview(r)}>
                {v}
              </Typography.Link>
            )} />
        </div>
        {canUpdate && (
          <Button type="text" size="small" data-testid={"fc-follow-" + r.id}
            data-followed={r.followed ? "1" : "0"}
            aria-label={r.followed ? "取消关注" : "关注"}
            onClick={() => void toggleFollow(r)}
            icon={<StarOutlined
              style={r.followed ? { color: "#faad14" } : { color: "#bfbfbf" }} />} />
        )}
      </div>
    ) },
    // D277：评审结果/执行结果来自一次批量投影。四态分开画：
    // 摘要缺席 →「—」+ 没取到；摘要在场但值为 null →「未评审/未执行」（真事实）。
    { title: "评审结果", key: "review", width: 96, defaultHidden: true, render: (_, r) => {
        const s = summaries[r.id];
        if (!s) return <Tooltip title={summaryError ? "评审摘要取数失败" : "评审摘要加载中"}>
          <Typography.Text type="secondary" data-testid={"fc-review-" + r.id}>—</Typography.Text></Tooltip>;
        if (!s.review_result) return <Typography.Text type="secondary" data-testid={"fc-review-" + r.id}>未评审</Typography.Text>;
        const m = REVIEW_META[s.review_result] ?? { color: "default", label: s.review_result };
        return <Tooltip title={s.review_name ? "评审：" + s.review_name : undefined}>
          <Tag color={m.color} data-testid={"fc-review-" + r.id}>{m.label}</Tag></Tooltip>;
      } },
    // D283：标签（最多画两枚，其余进 Tooltip；空画「—」）
    { title: "标签", key: "tags", width: 140, defaultHidden: true, render: (_, r) => {
        if (!r.tags.length) return <Typography.Text type="secondary"
          data-testid={"fc-tags-" + r.id}>—</Typography.Text>;
        return <Tooltip title={r.tags.join("、")}>
          <Space size={4} data-testid={"fc-tags-" + r.id}>
            {r.tags.slice(0, 2).map((t) => <Tag key={t}>{t}</Tag>)}
            {r.tags.length > 2 ? <Tag>+{r.tags.length - 2}</Tag> : null}
          </Space>
        </Tooltip>;
      } },
    { title: "所属模块", key: "module", width: 130, defaultHidden: true, render: (_, r) => (
      r.module_id ? (modNames[r.module_id] ?? "—") : "未分类") },
    // D711：更新时间 150（13px 文本实测「2026-11-24 13:08」约 107px + 左右 24px 内边距；
    // 120 会把日期与时刻折成两行，原值 150 保留）。
    ...(narrowCols ? [] : [{ title: "更新时间", key: "updat", width: 150, render: (_: unknown, r: CaseRow) => (
      <Typography.Text type="secondary" className="tp-text-sm">
        {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
      </Typography.Text>) }]),
    // D711：MS 第 7 列「创建人」，默认收起（列设置可勾回）。
    { title: "创建人", key: "creator", width: 100, defaultHidden: true, render: (_: unknown, r: CaseRow) => r.created_by_name ?? "—" },
    // D711：MS 第 8 列「创建时间」，同更新时间口径（到分钟）。
    { title: "创建时间", key: "ctime", width: 150, defaultHidden: true, render: (_: unknown, r: CaseRow) => (
      <Typography.Text type="secondary" className="tp-text-sm">
        {fmtTime(r.created_at, { seconds: false }) ?? "—"}
      </Typography.Text>) },
    // D711：MS 第 9 列「用例描述」；单行省略。
    { title: "用例描述", dataIndex: "description", key: "desc", width: 200, defaultHidden: true, ellipsis: true,
      render: (v: string | null) => v ?? "—" },
    { title: "执行结果", key: "exec", width: 96, defaultHidden: true, render: (_, r) => {
        const s = summaries[r.id];
        if (!s) return <Tooltip title={summaryError ? "执行摘要取数失败" : "执行摘要加载中"}>
          <Typography.Text type="secondary" data-testid={"fc-exec-" + r.id}>—</Typography.Text></Tooltip>;
        if (!s.exec_result) return <Typography.Text type="secondary" data-testid={"fc-exec-" + r.id}>未执行</Typography.Text>;
        const m = EXEC_META[s.exec_result] ?? { color: "default", label: s.exec_result };
        return <Tooltip title={s.exec_at ? "执行于 " + fmtTime(s.exec_at) : undefined}>
          <StatusDot tone={toneOfTagColor(m.color)}
            testId={"fc-exec-" + r.id}>{m.label}</StatusDot></Tooltip>;
      } },
    // D295：版本列。空 = 未绑版本（旧数据不回填假版本，画「—」不编名字）
    { title: "版本", key: "version", width: 120, defaultHidden: true, render: (_, r) => (
      r.version_name
        ? <Tag data-testid={"fc-version-" + r.id}>{r.version_name}</Tag>
        : <Typography.Text type="secondary" data-testid={"fc-version-" + r.id}>—</Typography.Text>) },
    // D281：责任人（空 = 还没定人，画「—」；不拿创建人冒充）
    ...(narrowCols ? [] : [{ title: "责任人", key: "owner", width: 80, render: (_: unknown, r: CaseRow) => (
      <span data-testid={"fc-owner-" + r.id}>{r.owner_name ?? "—"}</span>) }]),
    // D711：「用例等级」四字表头在 12px 字号 + 12px 左右内边距下要 72px 才不折行，
    // 70px 实测折成两行（表头 57px 高），取 76 留一点余量。
    { title: "用例等级", dataIndex: "priority", key: "prio", width: 76, render: (v: string) => (
      <span className={"tp-prio tp-prio--" + String(v).toLowerCase()}>{v}</span>) },
    // D291：MS v2 内置必填下拉的列表回显。词表外的值渲染原文（R112），不吞。
    { title: "用例状态", dataIndex: "case_status", key: "case_status", width: 88,              render: (v: string, r) => (
        // 状态用「点 + 字」：这一列是「这条用例走到哪一步」，不是分类。
        // 描边 Tag 一列排开时读者要先认色块，再读字，扫读反而慢。
        <StatusDot tone={toneOfTagColor(CASE_STATUS_COLOR[v])}
          testId={"fc-case-status-" + r.id}>{caseStatusLabel(v)}</StatusDot>) },
    // 0125：用例类型 / 执行方式（旧数据空 → 画「—」，不编默认值）
    { title: "用例类型", key: "case_type", width: 100, defaultHidden: true, render: (_, r) => (
      r.case_type
        ? <Tag data-testid={"fc-case-type-" + r.id}>
            {(CASE_TYPE_OPTIONS.find((o) => o.value === r.case_type)?.label ?? r.case_type)}</Tag>
        : <Typography.Text type="secondary" data-testid={"fc-case-type-" + r.id}>—</Typography.Text>) },
    { title: "执行方式", key: "method", width: 100, defaultHidden: true, render: (_, r) => (
      r.method
        ? <Tag data-testid={"fc-method-" + r.id}>
            {(METHOD_OPTIONS.find((o) => o.value === r.method)?.label ?? r.method)}</Tag>
        : <Typography.Text type="secondary" data-testid={"fc-method-" + r.id}>—</Typography.Text>) },
    { title: "自定义字段", key: "custom", width: 220, defaultHidden: true, render: (_, r) => (
      <Typography.Text className="tp-text-sm">{customText(r)}</Typography.Text>) },
    { title: "更新人", key: "updby", width: 100, defaultHidden: true, render: (_, r) => r.updated_by_name ?? "—" },
    // 对位 MeterSphere TestCaseList：operator-width=180px，主操作是文字按钮
    // （查看 = 读权限/始终、复制 = create、删除 = delete，我方回收映射为删除；
    // 回收站为恢复 update / 彻底删除 delete）。编辑与查看引用仍留在 ⋯ 菜单。
    { title: "操作", key: "ops", width: 180, fixed: "right", render: (_, r) => {
      if (r.recycled) {
        const ops: RowOperatorItem[] = [
          ...(canUpdate ? [{
            key: "restore", label: "恢复", icon: null, variant: "text" as const,
            testId: "fc-restore", onClick: () => void restoreOne(r),
          }] : []),
          ...(canDelete ? [{
            key: "purge", label: "彻底删除", icon: null, variant: "text" as const, tone: "danger" as const,
            testId: "fc-purge", onClick: () => { setPurge(r); setPurgeName(""); },
          }] : []),
        ];
        return <RowActions testId="fc-row-actions" operators={ops} />;
      }
      const ops: RowOperatorItem[] = [
        {
          key: "view", label: "查看", icon: null, variant: "text" as const,
          testId: "fc-row-open", onClick: () => openPreview(r),
        },
        ...(canCreate ? [{
          key: "copy", label: "复制", icon: null, variant: "text" as const,
          testId: "fc-row-copy", onClick: () => openCopyOne(r),
        }] : []),
        ...(canDelete ? [{
          key: "del", label: "删除", icon: null, variant: "text" as const, tone: "danger" as const,
          testId: "fc-del",
          onClick: () => {
            Modal.confirm({
              centered: true, title: "把「" + r.name + "」放入回收站？",
              content: "软删，可恢复；彻底删除需逐字确认名称。",
              okText: "放入回收站", cancelText: "取消", okButtonProps: { danger: true },
              onOk: async () => { await removeOne(r); },
            });
          },
        }] : []),
      ];
      // 次要项留在 ⋯ 菜单：查看引用 → 编辑（危险项已提升为行内文字按钮）。
      // **refs 不包 can(...)**：plan_case_refs 是 dynamic_perm=True
      // （backend/app/modules/testplan/services.py:1734-1755），任何项目成员 count 照报，
      // 缺 testplan:plan:read 只是看不到明细 —— 抽屉自己会画那句「有 N 个对象引用它，
      // 你没有读权限」。页面侧再加一道门会把「我删得掉吗」对普通成员整项藏掉。
      const items: RowActionItem[] = [
        { key: "refs", label: "查看引用", testId: "fc-row-refs", onClick: () => setRefsRow(r) },
        ...(canUpdate ? [{
          key: "edit", label: "编辑", testId: "fc-edit",
          onClick: () => { setEditing(r); setFormOpen(true); },
        }] : []),
      ];
      return <RowActions testId="fc-row-actions" operators={ops} items={items} />;
    } }
  ];
  // 表宽 = 可见列声明宽之和 + 选择列 SELECT_COL_WIDTH_SCOPE(88) + 名称列下限 FC_NAME_FLOOR(180)
  //（scrollX.contract 的现算口径，同 api.tsx 的 apiScrollX）。名称列不写 width：
  // table-layout: fixed 下它吃掉其余列之外的全部盈余，下限只是保底。
  // D1530：按表卡容器实测宽再收一轮（先例 caseReviewDetail.tsx:665-675 / D1061）。
  // 1440 视口侧栏展开的表卡 cw=887，默认 8 格（勾选 88 + ID 80 + 名称地板 180 + 更新时间 150
  // + 责任人 80 + 等级 76 + 状态 88 + 操作 180 = 922）溢 35；同一 1440 视口侧栏收起 cw=963
  // 能装下。先收「责任人」80 → 842 过（更新时间是 MS 首屏先露的那一列，留）；仍不够再收
  // 「更新时间」150 → 692、再收「用例状态」88 → 604。量的是用户当前勾选后的真实列集。
  let fcColsForWidth = fcColumnsAll;
  if (tableBoxW != null) {
    for (const k of ["owner", "updat", "case_status"] as const) {
      const shown = applyColumnPrefs(fcColsForWidth, colPref);
      if (columnsScrollX(shown, SELECT_COL_WIDTH_SCOPE, FC_NAME_FLOOR) <= tableBoxW) break;
      fcColsForWidth = fcColsForWidth.filter((c) => c.key !== k);
    }
  }
  const fcColumns = applyColumnPrefs(fcColsForWidth, colPref);
  const fcScrollX = columnsScrollX(fcColumns, SELECT_COL_WIDTH_SCOPE, FC_NAME_FLOOR);
  // D1143：右栏 JSX 提成常量，桌面分支坐进 ResizableSplit 的 right 槽（窄屏仍走 MasterDetailRow）。
  // D733：右列（口径同 api.tsx）——视图分段在右列顶、左树右侧，下面才是列表/脑图。
  const rightNode = (
        <div className="tp-tree-right">
        {/* 视图切换条：与 MS 的页签同位（右栏顶端、左树右侧），不跟筛选条混在一起——
            切到脑图时筛选条会收起（脑图不吃列表条件），切回来还在。
            D318：minder.enable（默认关）关掉后没有「脑图」这一档。此时整条切换器都不画——
            只剩「列表」一段的 Segmented 是点了没动静的假控件，看着像多出来的标签。
            脑图开着才需要这个把手。D733：换成 .tp-view-seg 连体分段（同接口页三视图的尺）。 */}
        {minderOn && (
        <div className="tp-tree-viewbar">
          <div role="tablist" className="tp-view-seg" data-testid="fc-view" aria-label="用例视图">
            <button type="button" role="tab" aria-selected={!showMind} data-testid="fc-view-list"
              className={"tp-view-seg__btn" + (!showMind ? " tp-view-seg__btn--active" : "")}
              onClick={() => setView("list")}>列表</button>
            <button type="button" role="tab" aria-selected={showMind} data-testid="fc-view-mind"
              className={"tp-view-seg__btn" + (showMind ? " tp-view-seg__btn--active" : "")}
              onClick={() => { setView("mind"); setMindMounted(true); }}>脑图</button>
          </div>
          {showMind && (
            <>
              {/* G16：脑图内部的两种看法。放在同一行、紧邻视图切换器，是因为它们回答的是
                  同一个问题的两半（这块区域画什么），而不是两个层级。窄屏靠 flexWrap 换行，
                  不换行的话这一段会在 1280 以下把「全屏」钮挤出可视区。
                  回收站里不画这一段（mindWbAvailable）：工作视图那档在回收站不可用，
                  留一档点了没动静 = 假控件（与 D318 收掉单档 Segmented 同口径）。 */}
              {mindWbAvailable && (
                <div role="tablist" className="tp-view-seg" data-testid="fc-mind-mode" aria-label="脑图看法">
                  <button type="button" role="tab" aria-selected={mindMode === "structure"}
                    data-testid="fc-mind-mode-structure"
                    className={"tp-view-seg__btn" + (mindMode === "structure" ? " tp-view-seg__btn--active" : "")}
                    onClick={() => setMindMode("structure")}>结构</button>
                  <button type="button" role="tab" aria-selected={mindMode === "workbench"}
                    data-testid="fc-mind-mode-workbench"
                    className={"tp-view-seg__btn" + (mindMode === "workbench" ? " tp-view-seg__btn--active" : "")}
                    onClick={() => setMindMode("workbench")}>工作视图</button>
                </div>
              )}
              {mindMode === "structure" && (
                <Typography.Text type="secondary" className="tp-text-sm">
                  脑图 = 模块树 + 便签 + 用例；用例只挂模块，便签用来写字
                </Typography.Text>
              )}
              <span style={{ flex: 1 }} />
              <Button size="small" data-testid="fc-mind-full" onClick={() => setMindFull((v) => !v)}>
                {mindFull ? "退出全屏" : "全屏"}
              </Button>
            </>
          )}
        </div>
        )}
        {/* D824：MS 线上功能用例列表右栏顶部有一枚计数标题「全部用例 (N)」（线上 .count-div
            实测 18px/500，选模块后仍是「全部用例 (6)」——计数随 total 变、词不随模块名变）。
            本仓此前缺这枚标题，选择器只看得到左树的「全部用例 2」。只在有行或取到 total
            时画；total 为 null（没取到）时画「—」不编数字，口径同列表底部「共 N 条」。 */}
        {!showMind && (
          <div data-testid="fc-list-count" data-count={total ?? ""}
            style={{
              margin: "0 12px 8px", flex: "0 0 auto",
              fontSize: 18, fontWeight: 500, lineHeight: "24px",
              color: "var(--tp-text-1)",
            }}>
            全部用例 ({total ?? "—"})
          </div>
        )}
        {!showMind && (
        <>
        <ListPanel toolbar={(<>
          {/* D219：D47-a 三件套铺到功能用例页，与本页快捷筛选**同一条线**（2026-11-26
              统一）：筛选在左、动作在右。此前筛选与 11 个动作挤在两行里互相串位。 */}
          <ListToolbar
            projectId={pid} viewType="functional_case"
            filter={advFilter} onFilterChange={patchAdv}
            valueOptions={{
              priority: ["P0", "P1", "P2", "P3"].map((v) => ({ value: v, label: v })),
              created_by: members.map((m) => ({ value: m.user_id,
                label: m.name ?? m.account ?? m.user_id })),
              updated_by: members.map((m) => ({ value: m.user_id,
                label: m.name ?? m.account ?? m.user_id })),
              owner_id: members.map((m) => ({ value: m.user_id,
                label: m.name ?? m.account ?? m.user_id })),
            } satisfies Record<string, Option[]>}
            allColumns={FUNCTIONAL_COL_CHOICES} columnPref={colPref}
            onColumnPrefChange={setColPref}
            canSaveView={can(perms, "search:view:create")}
            canDeleteView={can(perms, "search:view:delete")}
            filtersCollapsible activeFilterCount={quickActive} onResetFilters={resetQuick}
            quickKeyword={keyword}
            onQuickClear={() => { setKeyword(""); setKwDraft(""); setCurrent(1); }}
            /* 关键词常驻可见（不放 filters 槽）：藏进「筛选」弹层等于没有。 */
            lead={(
              <Input.Search data-testid="fc-filter-keyword" allowClear placeholder="名称/描述关键词"
                style={{ width: 200 }} value={kwDraft} onChange={(e) => setKwDraft(e.target.value)}
                onSearch={() => { setKeyword(kwDraft.trim()); setCurrent(1); }} />
            )}
            filters={(<>
              {/* 左段 = 影响「看到什么」：优先级/版本/标签 + 视图轴「我关注的」。
                  不包 <Space>：.tp-filterbar-main 自己带 gap:8 + wrap，再包一层是第二套间距。 */}
              <Select allowClear placeholder="优先级" style={{ width: 100 }} value={priority}
                options={["P0", "P1", "P2", "P3"].map((v) => ({ value: v, label: v }))}
                onChange={(v) => { setPriority(v); setCurrent(1); }} />
              {versionOpts.length > 0 && (
                <Select allowClear data-testid="fc-filter-version" placeholder="版本" style={{ width: 140 }}
                  value={versionFilter}
                  options={versionOpts.map((v) => ({
                    value: v.id, label: v.name + (v.latest ? "（最新）" : ""),
                  }))}
                  onChange={(v) => { setGvVersion(v ?? null); setCurrent(1); }} />
              )}
              {/* 160 与接口页的标签框同档：150 装不下「标签（精确）」五个字，占位符被切成品字。 */}
              <Input.Search data-testid="fc-filter-tag" allowClear placeholder="标签（精确）"
                style={{ width: 160 }} value={tagDraft} onChange={(e) => setTagDraft(e.target.value)}
                onSearch={(v) => { setTagFilter(v.trim()); setCurrent(1); }} />
              {/* 我关注的 = 视图轴（与接口/场景页同侧），不是动作：以前它在右段按钮堆里，
                  看起来像「第四个可以点的按钮」而不是筛选条件。 */}
              {!inRecycled && (
                <Button data-testid="fc-followed-only" type={followedOnly ? "primary" : "default"}
                  onClick={() => { setFollowedOnly((v) => !v); setCurrent(1); }}>
                  我关注的
                </Button>
              )}
              <Select allowClear data-testid="fc-filter-case-type" placeholder="用例类型"
                style={{ width: 120 }} value={caseTypeFilter}
                onChange={(v) => { setCaseTypeFilter(v); setCurrent(1); }}
                options={CASE_TYPE_OPTIONS} />
              <Select allowClear data-testid="fc-filter-method" placeholder="执行方式"
                style={{ width: 110 }} value={methodFilter}
                onChange={(v) => { setMethodFilter(v); setCurrent(1); }}
                options={METHOD_OPTIONS} />
            </>)}
            extra={(<>
              {/* 右段 = 影响数据的动作。2026-12-03：可见控件收到 7 个——统计/模板/导入导出
                  全部进「更多」菜单（工具栏可见控件 ≤8，一屏一个 primary）。 */}
              <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
                data-testid="fc-reload" onClick={() => { void reload(); void loadTree(); void loadPublicTotal(); }} /></Tooltip>
              <Dropdown trigger={["click"]} menu={{
                items: [
                  { key: "stats", label: <span data-testid="fc-stats">统计</span> },
                  ...(!inRecycled ? [
                    { key: "template", label: <span data-testid="fc-template">下载 Excel 模板</span> },
                    { key: "xmind-template", label: <span data-testid="fc-xmind-template">下载脑图模板</span> },
                    { key: "export", label: <span data-testid="fc-export">全量导出</span> },
                    { key: "xmind-export", label: <span data-testid="fc-xmind-export">导出脑图</span> },
                  ] : []),
                  ...(canCreate && !inRecycled ? [
                    { key: "import", label: <span data-testid="fc-import">按模板导入</span> },
                    { key: "xmind-import", label: <span data-testid="fc-xmind-import">导入脑图</span> },
                  ] : []),
                ],
                onClick: ({ key }) => {
                  if (key === "stats") openStats();
                  if (key === "template") void downloadTemplate();
                  if (key === "xmind-template") void downloadXmindTemplate();
                  if (key === "export") void exportCases();
                  if (key === "xmind-export") void exportXmind();
                  if (key === "import") fileRef.current?.click();
                  if (key === "xmind-import") xmindRef.current?.click();
                },
              }}>
                <Tooltip title="更多"><Button icon={<MoreOutlined />} aria-label="更多"
                  data-testid="fc-more" /></Tooltip>
              </Dropdown>
              <input ref={fileRef} type="file" accept=".xlsx" style={{ display: "none" }}
                data-testid="fc-import-input" onChange={(e) => void pickImport(e)} />
              <input ref={xmindRef} type="file" accept=".xmind" style={{ display: "none" }}
                data-testid="fc-xmind-input" onChange={(e) => void pickXmind(e)} />
              {/* 有模块管理权时左树已有「回收站」行，这里不再重复；无管理权时保留唯一入口。
                  保留的这枚文案要带状态（回收站 ⇄ 退出回收站），图标化读不出状态。 */}
              {!canModuleDelete && (
                <Button data-testid="fc-recycled" type={inRecycled ? "primary" : "default"}
                  onClick={toggleRecycled}>
                  {inRecycled ? "退出回收站" : "♻ 回收站"}
                </Button>
              )}
              {/* D824：MS 线上功能用例列表右上角「创建用例 / 导入」两枚常显（截图 ms-func-cases）。
                  本仓此前只有「新建用例」，导入藏在「更多」菜单里（菜单项保留，测试锚 fc-import）。
                  明面「导入」只复用同一个 Excel 文件选择器（fc-import-input accept .xlsx）。 */}
              {canCreate && !inRecycled && (
                <Button icon={<ImportOutlined />} data-testid="fc-import-top"
                  onClick={() => fileRef.current?.click()}>
                  导入
                </Button>
              )}
              {canCreate && !inRecycled && (
                <Button type="primary" icon={<PlusOutlined />} data-testid="fc-new"
                  onClick={openNewForm}>
                  创建用例
                </Button>
              )}
            </>)} />
          {loadError && (
            <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="fc-load-error"
              message="用例列表加载失败" description={loadError} />
          )}
        </>)}>
        {/* D1530：表卡容器实测宽（ResizeObserver）——包一层与 uiElements.tsx:1205-1206
            同形：flex 链补一环，量到的 clientWidth 就是表体可用宽（887/963/771/848/694/800）。 */}
        <div ref={setTableBoxEl}
          style={{ flex: "1 1 auto", minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column" }}>
        <AdminTable<CaseRow> rowKey="id" loading={loading} dataSource={rows} pagination={false}
        dragSort={canUpdate && !inRecycled && rows.length > 1
          ? { rowId: (r) => r.id, onReorder: moveTo, testIdPrefix: "functional-case" } : undefined}
          batchMenu={fcBatchMenu}
          rowSelection={canUpdate ? {
            selectedRowKeys: selectedIds,
            // D395：手动勾/取消 = 退出「所有数据」模式（从这一刻起选择是可见集合的子集）
            onChange: (keys) => {
              selAllRef.current = false;
              setSelAll(false);
              setSelectedIds(keys.map(String));
            },
            columnWidth: SELECT_COL_WIDTH_SCOPE,
            fixed: true,
            columnTitle: (
              <SelectScopeTitle testIdPrefix="fc"
                allSelected={selAll}
                pageAll={rows.length > 0 && rows.every((r) => selectedIds.includes(r.id))}
                pageSome={rows.some((r) => selectedIds.includes(r.id))}
                visibleCount={rows.length} totalCount={total} busy={selAllBusy}
                onToggle={(on) => pickVisible(on)}
                onPickVisible={(on) => pickVisible(on)}
                onSelectAll={() => void selectAllData()} />
            ),
          } : undefined}
          locale={{ emptyText: loadError ? (
            <EmptyState variant="error" title="用例列表没取到" desc="以上方的失败提示为准。"
              primary={<Button size="small" onClick={() => void reload()}>重试</Button>} />
          ) : (
            // D417（规范 §8）：空态自带主行动，且「被筛空」与「真没有」是两句话。
            // 从前两支都念「当前筛选下还没有用例」——一个新项目进来没设任何条件，也被
            // 说成"你筛过了"，属把无筛选说成有筛选（计划裁定 5）。回收站不参与：
            // 空回收站是真没有，挂「清除筛选」是假门。
            <EmptyState
              variant={!shownRecycled && isFiltered ? "filtered" : "first"}
              title={shownRecycled ? "回收站是空的"
                : isFiltered ? "当前筛选下没有用例，换个条件或清掉筛选看看"
                  : "还没有用例"}
              primary={shownRecycled ? undefined
                // 「清除筛选」不看新建权限：被自己筛空的人未必有建权，摘条件是读动作；
                // 「新建用例」才要 canCreate（无权限的人那里工具栏那枚本就不在 DOM）。
                : isFiltered ? (
                  <Button size="small" data-testid="fc-empty-clear" onClick={clearAllFilters}>
                    清除筛选
                  </Button>
                ) : canCreate ? (
                  <Button type="primary" icon={<PlusOutlined />} data-testid="fc-new-empty"
                    onClick={openNewForm}>新建用例</Button>
                ) : undefined} />
          ) }}
          // D711：table-layout: fixed + 现算 scroll.x（columnsScrollX）。此前 16 列显式宽合计 1582、
          // 写死最小宽 962：1440 视口实测容器 942，溢出 20px；且列设置藏列后表宽不会缩。
          // 现在表宽 = 可见列声明宽 + 选择列 88 + 名称列下限 180，盈余全给无宽的名称列；
          // tableMinWidth={0} 关掉 AdminTable 按数字宽合计自动写的 --tp-table-min（它会顶住表宽）。
          tableLayout="fixed"
          tableMinWidth={0}
          scroll={{ x: fcScrollX }}
          columns={fcColumns}
          cardFooter={(
            <div className="tp-cardfoot">
              <Typography.Text type="secondary" className="tp-cardfoot-note tp-text-sm">
                {loadError ? "本次列表加载失败，本行计数不作数" : ""}
                {shownRecycled ? " · 回收站视图" : ""}
                用例编号按项目独立递增
              </Typography.Text>
              <ListPager current={current} pageSize={pageSize} total={total}
                onPage={setCurrent} onPageSize={(s) => { setPageSize(s); setCurrent(1); }} />
            </div>
          )}
        />
        </div>
        </ListPanel>
        </>
        )}
        {/* 脑图视图：占满右栏（切到列表时只是 display:none，不卸载——回来时展开状态还在）。
            G16 在里面又分两种看法，两块的保活策略**故意不同**，理由各自成立：
            · 结构画布照旧保活（外面那层 display 收放）——它值得保的是用户手动展开/拖拽过的
              层级，卸载一次就得重新点开，代价真实。
            · 工作视图只在轮到它时挂载：它没有值得保的状态（唯一的视图状态是降级"展开全部"，
              而每次取数都会把它重置），常驻反而要为"看不见的面板跟着左树每次点模块重取一遍"
              解释。两份取数本来就不同：结构 = /functional-minder（模块 + 便签 + 用例叶，可拖
              可改名）；工作视图 = /functional-mind/tree（模块 + 带步骤的用例叶、无便签，只读
              + 就地编步骤），不共用一份数据。
            回收站里不给工作视图：那个端点只查 status==normal 的模块与用例
            （mind_services.py:83/94），在回收站语境下画一棵正常用例的树，是把"当前视图"
            指到别处去——一句假话。回收站中时那一档切换器整条不画（mindWbAvailable）。 */}
        {minderOn && mindMounted && (
          <div data-testid="fc-mind-pane"
            style={{ display: showMind ? "flex" : "none", flex: 1, minHeight: 0,
              overflow: "auto", flexDirection: "column" }}>
            <div data-testid="fc-mind-structure"
              style={{ display: showMindWb ? "none" : "flex", flex: 1, minHeight: 0,
                flexDirection: "column" }}>
              <CaseMindmap projectId={pid} canEdit={canUpdate}
                onOpenCase={(id) => nav("/functional/cases/" + id)} />
            </div>
            {showMindWb && (
              <MindWorkbench projectId={pid} moduleId={selected}
                onCaseSaved={() => { void reload(); void loadTree(); }} />
            )}
          </div>
        )}

        <RowDetailDrawer
          open={preview !== null}
          onClose={closePreview}
          testId="fc-row-detail"
          title={preview?.name ?? ""}
          meta={preview ? `#${preview.num} · ${caseStatusLabel(preview.case_status)}` : undefined}
          fields={preview ? [
            { label: "优先级", value: preview.priority },
            { label: "用例状态", value: caseStatusLabel(preview.case_status) },
            { label: "责任人", value: preview.owner_name ?? "—" },
            { label: "版本", value: preview.version_name ?? "—" },
            { label: "模块", value: preview.module_id ? (modNames[preview.module_id] ?? "—") : "未分类" },
            { label: "标签", value: preview.tags.length ? preview.tags.join("、") : "—" },
            { label: "更新时间", value: fmtTime(preview.updated_at, { seconds: false }) ?? "—" },
            { label: "描述", value: preview.description ?? "—", wide: true },
          ] : []}
          body={preview?.precondition ? (
            <div>
              <div className="tp-text-sm tp-tertiary" style={{ marginBottom: 4 }}>前置条件</div>
              <div className="tp-text-md" style={{ whiteSpace: "pre-wrap" }}>{preview.precondition}</div>
            </div>
          ) : undefined}
          onOpenFull={preview ? () => nav("/functional/cases/" + preview.id) : undefined}
        />

        <CaseFormDrawer open={formOpen} editing={editing} projectId={pid} modules={tree}
          members={members} canAddToPublicLibrary={canAddPublicCase}
          batchSaved={batchSaved} onContinueSaved={() => setBatchSaved((n) => n + 1)}
          onCreatedForLibrary={(c) => setLibraryPickFor(c)}
          onClose={() => setFormOpen(false)} onSaved={() => { void reload(); void loadTree(); }} />

        {/* F-2 抽屉那条腿：建用例与选库是**两个**动作，中间必须等 POST 回 id 才谈得上「加哪条」。
            建失败时 submit 走 catch，这里根本不会挂上（caseId 为 null），也就不会出现
            「用例没建成却弹了个库」这种半件事。 */}
        <PublicLibraryPicker open={libraryPickFor !== null} projectId={pid}
          caseId={libraryPickFor?.id ?? ""} caseName={libraryPickFor?.name}
          onClose={() => setLibraryPickFor(null)} />

        {/* D554：批量加入公共库——对勾选的多条开同一个选库框。caseIds 传勾选集，
            多条走 batchAddItems（全有或全无）。关闭时清掉勾选态没有意义：加库是
            快照复制，不动源用例，勾选保留反而方便接着做别的批量动作。 */}
        <PublicLibraryPicker open={batchLibOpen} projectId={pid}
          caseId="" caseIds={selectedIds}
          onClose={() => setBatchLibOpen(false)} />

        <ModalShell centered open={purge !== null} onCancel={() => { setPurge(null); setPurgeName(""); }}
          size="sm" title="彻底删除用例？" okText="我已确认，彻底删除" cancelText="取消"
          okButtonProps={{ danger: true, disabled: purgeName !== (purge?.name ?? ""), loading: purging }}
          onOk={() => void submitPurge()}>
          <Typography.Paragraph>
            「{purge?.name}」将被物理删除，<Typography.Text strong>无法恢复</Typography.Text>；
            自定义字段值会一并清掉。
          </Typography.Paragraph>
          <Input data-testid="fc-purge-confirm" value={purgeName} autoFocus
            placeholder={purge?.name} onChange={(e) => setPurgeName(e.target.value)} />
        </ModalShell>

        {/* D254：批量彻底删除——短语确认替代逐字名称（批量里没法输 N 个名字）。 */}
        <ModalShell centered open={batchPurgeOpen} size="sm" title="彻底删除所选用例？"
          okText="我已确认，彻底删除" cancelText="取消"
          okButtonProps={{ danger: true, disabled: batchPurgeWord !== "彻底删除", loading: batchPurging }}
          onCancel={() => { setBatchPurgeOpen(false); setBatchPurgeWord(""); }}
          onOk={() => void doBatchPurge()}>
          <Space direction="vertical" size={10} style={{ width: "100%" }}>
            <div data-testid="fc-batch-purge-summary">
              「{selectedRows.slice(0, 3).map((r) => r.name).join("」「")}」
              {selectedRows.length > 3 ? ` 等 ${selectedRows.length} 条` : ""}将被物理删除，
              <Typography.Text strong>无法恢复</Typography.Text>；步骤与执行记录一并清理。
            </div>
            <div>
              <Typography.Text type="secondary" className="tp-text-sm">
                输入「彻底删除」四个字确认（不在回收站的用例会被跳过）
              </Typography.Text>
              <Input data-testid="fc-batch-purge-confirm" value={batchPurgeWord} autoFocus
                placeholder="彻底删除" onChange={(e) => setBatchPurgeWord(e.target.value)} />
            </div>
          </Space>
        </ModalShell>

        {/* D232：批量编辑——只露两个真实列；「不修改模块」与「未分类」是两件事。 */}
        <ModalShell centered open={batchOpen} size="sm" title={`批量编辑 ${selectedIds.length} 条用例`}
          okText="保存" cancelText="取消" confirmLoading={batchBusy}
          onCancel={() => setBatchOpen(false)} onOk={() => void submitBatch()}>
          <Space direction="vertical" size={12} style={{ width: "100%" }}>
            <div>
              <Typography.Text type="secondary" className="tp-text-sm">优先级（留空 = 不改）</Typography.Text>
              <Select allowClear placeholder="不改" style={{ width: "100%" }} value={batchPrio}
                data-testid="fc-batch-priority"
                options={["P0", "P1", "P2", "P3"].map((v) => ({ value: v, label: v }))}
                onChange={(v) => setBatchPrio(v)} />
            </div>
            <div>
              <Typography.Text type="secondary" className="tp-text-sm">模块</Typography.Text>
              <Select style={{ width: "100%" }} value={batchModule} data-testid="fc-batch-module"
                onChange={setBatchModule}
                options={[
                  { value: "__keep__", label: "不修改模块" },
                  { value: "__unfiled__", label: "未分类" },
                  ...flattenModules(tree).map((m) => ({ value: m.value, label: m.label })),
                ]} />
            </div>
            <div>
              <Typography.Text type="secondary" className="tp-text-sm">需求单号（留空 = 不改）</Typography.Text>
              <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
                <Input style={{ flex: 1 }} value={batchDemand} disabled={batchDemandClear}
                  placeholder="如 REQ-1234" data-testid="fc-batch-demand"
                  onChange={(e) => setBatchDemand(e.target.value)} />
                <Checkbox checked={batchDemandClear} data-testid="fc-batch-demand-clear"
                  onChange={(e) => setBatchDemandClear(e.target.checked)}>清空</Checkbox>
              </div>
            </div>
            {/* D551：标签。三模式——不改 / 替换 / 追加 / 删除；「不改」是显式默认。 */}
            <div>
              <Typography.Text type="secondary" className="tp-text-sm">标签</Typography.Text>
              <Select style={{ width: "100%", marginBottom: 8 }} value={batchTagMode}
                data-testid="fc-batch-tag-mode"
                options={[
                  { value: "keep", label: "不修改标签" },
                  { value: "replace", label: "替换为" },
                  { value: "add", label: "追加" },
                  { value: "remove", label: "删除" },
                ]}
                onChange={(v) => { setBatchTagMode(v); if (v === "keep") setBatchTags([]); }} />
              {batchTagMode !== "keep" && (
                <Select mode="tags" style={{ width: "100%" }} value={batchTags}
                  data-testid="fc-batch-tags" placeholder="回车或逗号分隔"
                  tokenSeparators={[",", "，"]} onChange={(v: string[]) => setBatchTags(v)} />
              )}
            </div>
            <Typography.Text type="secondary" className="tp-text-sm">
              只改优先级、模块、需求单号与标签；名称、描述、模板与自定义字段不动。回收站里的用例不参与。
            </Typography.Text>
          </Space>
        </ModalShell>

        {/* D552：批量移动到模块——独立把手，模块树层级可见（与批量编辑里的模块下拉不同）。 */}
        <ModalShell centered open={moveOpen} size="sm"
          title={`移动 ${selectedIds.length} 条用例到哪个模块？`}
          okText="移动" cancelText="取消" confirmLoading={moving}
          okButtonProps={{ "data-testid": "fc-move-ok" }}
          onCancel={() => setMoveOpen(false)} onOk={() => void submitMove()}>
          <Typography.Paragraph type="secondary" className="tp-text-sm">
            全有或全无：只要有一条已被回收或不存在，整批都不会移动。
          </Typography.Paragraph>
          <Select data-testid="fc-move-target" style={{ width: "100%" }} value={moveTarget}
            onChange={setMoveTarget}
            options={[
              { value: "__unfiled__", label: "未分类" },
              ...flattenModules(tree).map((m) => ({ value: m.value, label: m.label })),
            ]} />
        </ModalShell>

        {/* D233：批量复制——副本是新建，评论与前后置关系不跟着走。 */}
        <ModalShell centered open={copyOpen} size="sm"
          title={copyOne ? `复制「${copyOne.name}」` : `批量复制 ${selectedIds.length} 条用例`}
          okText="复制" cancelText="取消" confirmLoading={copyBusy}
          onCancel={() => { setCopyOpen(false); setCopyOne(null); }} onOk={() => void submitCopy()}>
          <Space direction="vertical" size={12} style={{ width: "100%" }}>
            <div>
              <Typography.Text type="secondary" className="tp-text-sm">目标模块</Typography.Text>
              <Select style={{ width: "100%" }} value={copyModule} data-testid="fc-copy-module"
                onChange={setCopyModule}
                options={[
                  { value: "__same__", label: "保持原模块" },
                  { value: "__unfiled__", label: "未分类" },
                  ...flattenModules(tree).map((m) => ({ value: m.value, label: m.label })),
                ]} />
            </div>
            <div>
              <Typography.Text type="secondary" className="tp-text-sm">名称后缀（留空 = 与源同名）</Typography.Text>
              <Input data-testid="fc-copy-suffix" maxLength={32} value={copySuffix}
                onChange={(e) => setCopySuffix(e.target.value)} />
            </div>
            <Typography.Text type="secondary" className="tp-text-sm">
              复制模板、名称、优先级、描述、责任人与自定义值；评论与前后置关系不复制。回收站里的用例不参与。
            </Typography.Text>
          </Space>
        </ModalShell>

        {/* 0125：批量关联需求（平台 + 需求编号/名称） */}
        <ModalShell centered open={demandOpen} size="sm"
          title={`关联需求（已选 ${selectedIds.length} 条用例）`}
          okText="关联" cancelText="取消" okButtonProps={{ loading: batchBusy, "data-testid": "fc-demand-ok" }}
          onCancel={() => setDemandOpen(false)} onOk={() => void submitDemand()}>
          <Space direction="vertical" size={12} style={{ width: "100%" }}>
            <div>
              <Typography.Text type="secondary" className="tp-text-sm">需求平台</Typography.Text>
              <Select data-testid="fc-demand-platform" allowClear style={{ width: "100%" }}
                value={demandPlatformB} placeholder="选择需求平台（可留空）"
                onChange={(v) => setDemandPlatformB(v ?? undefined)}
                options={DEMAND_PLATFORM_OPTIONS} />
            </div>
            <div>
              <Typography.Text type="secondary" className="tp-text-sm">需求编号（必填）</Typography.Text>
              <Input data-testid="fc-demand-id" maxLength={120} value={demandIdB}
                onChange={(e) => setDemandIdB(e.target.value)} placeholder="如 REQ-1234" />
            </div>
            {demandPlatformB === "other" && (
              <div>
                <Typography.Text type="secondary" className="tp-text-sm">需求名称（平台选「其他」时必填）</Typography.Text>
                <Input data-testid="fc-demand-name" maxLength={255} value={demandNameB}
                  onChange={(e) => setDemandNameB(e.target.value)} placeholder="需求名称" />
              </div>
            )}
            <Typography.Text type="secondary" className="tp-text-sm">
              只改所选正常用例的需求字段；回收站里的用例不参与。
            </Typography.Text>
          </Space>
        </ModalShell>

        {/* 0125：批量依赖图（后端按勾选 id 返回节点与边） */}
        <RelationGraphDrawer open={batchGraphOpen} projectId={pid}
          caseId={selectedIds[0] ?? ""} caseName={`所选用例（${selectedIds.length}）`}
          caseIds={selectedIds} onClose={() => setBatchGraphOpen(false)} />

        {/* D236：统计——分组之和等于总数；范围跟随当前视图。 */}
        <ModalShell centered open={statsOpen} size="md" title="用例统计"
          onCancel={() => setStatsOpen(false)}
          footer={<Button onClick={() => setStatsOpen(false)}>关闭</Button>}>
          <Space direction="vertical" size={12} style={{ width: "100%" }}>
            <Space wrap>
              <Typography.Text strong>分组</Typography.Text>
              <Select data-testid="fc-stats-groupby" style={{ width: 140 }} value={statsGroup}
                options={[
                  { value: "priority", label: "优先级" },
                  { value: "module", label: "模块" },
                  { value: "creator", label: "创建人" },
                  { value: "owner", label: "责任人" },
                  { value: "case_status", label: "用例状态" },
                ]}
                onChange={(v) => void loadStats(v as CaseStatsGroupBy)} />
              <Typography.Text type="secondary" className="tp-text-sm">
                {inRecycled ? "统计范围：回收站" : "统计范围：正常用例"}
              </Typography.Text>
            </Space>
            {/* D-2（口径纪律）：fetch 失败时 stats 被置回 null——那是「没取到」，
                不是「真的 0 条」。未取到的数字一律画 —（不是 0、不是 0%、不是空串），
                并且不再画分组体，改为错误空态 + 「重试」；真为 0 时照旧画「共 0 条」。 */}
            <Typography.Text data-testid="fc-stats-total">
              {stats === null
                ? "共 — 条 · 回收站 — 条"
                : `共 ${stats.total} 条 · 回收站 ${stats.recycled_total} 条`}
            </Typography.Text>
            {stats === null && !statsBusy ? (
              <EmptyState
                compact
                variant="error"
                title="统计没取到"
                testId="fc-stats-error"
                primary={(
                  <Button type="primary" data-testid="fc-stats-retry"
                    onClick={() => void loadStats(statsGroup)}>重试</Button>
                )}
              />
            ) : (
              <div data-testid="fc-stats-body" style={{ opacity: statsBusy ? 0.5 : 1 }}>
                {(stats?.groups ?? []).map((g) => {
                  const total = stats?.total ?? 0;
                  const pct = total ? Math.round((g.count * 100) / total) : 0;
                  return (
                    <div key={g.key || "__none__"} data-testid="fc-stats-row" style={{ marginBottom: 8 }}>
                      <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                        <Typography.Text>{g.label}</Typography.Text>
                        <Typography.Text type="secondary">{g.count} · {pct}%</Typography.Text>
                      </div>
                      <Progress percent={pct} showInfo={false} size="small" />
                    </div>
                  );
                })}
                {stats && stats.groups.length === 0 && (
                  <Typography.Text type="secondary">这个视图下还没有用例</Typography.Text>
                )}
              </div>
            )}
          </Space>
        </ModalShell>

        <ModalShell centered open={importErrs !== null} onCancel={() => setImportErrs(null)}
          footer={<Button type="primary" onClick={() => setImportErrs(null)}>知道了</Button>}
          size="md" title="导入未通过（一行都没写入）">
          <Alert type="error" showIcon message={importErrs?.message ?? "导入失败"} />
          {importErrs && importErrs.rows.length > 0 && (
            <ul style={{ margin: "12px 0 0", paddingLeft: 18 }}>
              {importErrs.rows.slice(0, 12).map((e, i) => (
                <li key={i}><Typography.Text>第 {e.row} 行：{e.message}</Typography.Text></li>
              ))}
              {importErrs.rows.length > 12 && (
                <li><Typography.Text type="secondary">
                  还有 {importErrs.rows.length - 12} 行错误未列出
                </Typography.Text></li>
              )}
            </ul>
          )}
        </ModalShell>

        <ModalShell centered open={xmindErrs !== null} onCancel={() => setXmindErrs(null)}
          footer={<Button type="primary" onClick={() => setXmindErrs(null)}>知道了</Button>}
          size="md" title="脑图导入未通过（一处都没写入）" data-testid="fc-xmind-errors">
          <Alert type="error" showIcon message={xmindErrs?.message ?? "导入失败"} />
          {xmindErrs && xmindErrs.rows.length > 0 && (
            <ul style={{ margin: "12px 0 0", paddingLeft: 18 }}>
              {xmindErrs.rows.slice(0, 12).map((e, i) => (
                <li key={i}><Typography.Text>
                  {e.path ? `${e.path}：` : ""}{e.message}
                </Typography.Text></li>
              ))}
              {xmindErrs.rows.length > 12 && (
                <li><Typography.Text type="secondary">
                  还有 {xmindErrs.rows.length - 12} 处错误未列出
                </Typography.Text></li>
              )}
            </ul>
          )}
        </ModalShell>

        {/* F-10 查看引用：每页挂一次（不是每行一次）——请求由抽屉按当前行发，挂在行渲染里就是
            N 份并发请求与 N 个抽屉实例。open 只认 refsRow 是否为空，所以关掉抽屉只需
            setRefsRow(null)，不需要额外的布尔状态（两个状态会不同步）。挂的位置和上面那批
            ModalShell 同级：列表/脑图两个分支之外（那两个分支各自被条件包住，切视图时抽屉会
            跟着卸载，正打开的引用抽屉就没了）。 */}
        <ReferencesDrawer open={refsRow !== null} onClose={() => setRefsRow(null)}
          objectType="functional_case" objectId={refsRow?.id ?? ""} projectId={pid}
          objectName={refsRow?.name} />

        </div>
  );

  return (
    <div className="tp-fill tp-tree-page">
      {narrow ? (
        <MasterDetailRow
          sideWidth={120}
          sideStyle={{ marginBottom: 8 }}
          side={showMind && mindFull ? undefined : (
            <>
              <Button data-testid="fc-tree-drawer-open" onClick={() => setTreeDrawerOpen(true)}>模块树</Button>
              <Drawer title="模块树" placement="left" width="min(320px, 90vw)"
                open={treeDrawerOpen} onClose={() => setTreeDrawerOpen(false)} destroyOnHidden>
                {treeNode}
              </Drawer>
            </>
          )}
        >
          {rightNode}
        </MasterDetailRow>
      ) : showMind && mindFull ? (
        rightNode
      ) : (
        // D1143：桌面左树改成可拖拽分栏（与详情页同一枚 ui/ResizableSplit）。
        // 默认 23%：原定宽 288 在 1440 展开态的分栏宽 1248 里占 23.1%（288/1248），
        // 拖宽后右表跟着变宽；拖窄到 20% 下限仍留 200px+ 给模块树。
        <ResizableSplit
          testId="fc-columns"
          handleTestId="fc-columns-handle"
          storageKey="functional-cases.split"
          projectId={pid}
          defaultPercent={23}
          label="调整模块树与用例列表宽度"
          style={{ flex: "1 1 auto", minHeight: 0 }}
          left={<div className="tp-fill-side" style={{ height: "100%" }}>{treeNode}</div>}
          right={<div className="tp-fill-body tp-fill-side" style={{ height: "100%" }}>{rightNode}</div>}
        />
      )}
    </div>
  );
}

export default function FunctionalCasesPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-functional-cases" className="tp-fill-stack">
      <PageHead title="功能用例"
        desc="用例本体：模块树、模板动态字段、项目内编号与回收站；列表/脑图双视图，评审与标签都在这一页里做。" />
      <ProjectGate>{project ? <CasesList /> : null}</ProjectGate>
    </div>
  );
}

// 供详情页复用的模块名映射（避免两处各写一份）
export { moduleNameMap, flattenModules };
