// 项目列表页（G10）：跨项目页，不套 ProjectGate（形状照 workspaces.tsx——本页本身就是
// 「换项目/管项目」的地方，套一个要求先有当前项目的壳是循环依赖）。
//
// 取数口径（诚实三件事，全部写死在源码里）：
// ① GET /projects 是 keyset 分页，**没有 total**（routes.py:107 只 dump items+next_cursor）——
//    所以页脚永远不写「共 N 条」，写「已取到 N 条」。前端本地筛完后的数字是「已取到的 M 条里
//    的 N 条」，不是全库计数。
// ② keyword/archived 后端不收参数 → 前端取全量后本地筛（业主钦定的首选方案：项目是小体量
//    实体，工作台本来就按 size=200 单页取完；改后端要动路由+服务+测试三处，收益只是省一次
//    内存 filter）。翻到安全网（5 页 × 200）还没到底时，按 scenes.tsx 的截断句显形。
// ③ D845 起 ProjectOut 带 created_at；D1421 后端补 updated_at，列表按 MS 画「创建时间 / 更新时间」。
//    老后端缺字段时展示层画「—」（fmtTime 空兜底），不编假时间。
//
// 生命周期两轴（0098，L5 不开新动词）：归档 = project:update 位上的只读开关；
// 移入回收站 / 彻底删除 = project:delete 位（MEMBER 被 -*:delete 拒掉），逐字确认名称，
// 与后端 confirm_name 全等校验同形——门禁在后端，前端的禁用只是把 409 提前。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button, Checkbox, Input, Modal, Select, Tag, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { useNavigate, useSearchParams } from "react-router-dom";
import { PageHead } from "../layout/ProjectGate";
import ListPanel from "../ui/ListPanel";
import AdminTable from "../ui/AdminTable";
import { FilterBar } from "../ui/Toolbar";
import RowActions from "../ui/RowActions";
import { rowSelBatch } from "../ui/batchMenu";
import { useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import EmptyState from "../ui/EmptyState";
import ModalShell from "../ui/ModalShell";
import DrawerShell from "../ui/DrawerShell";
import ListFooter from "../ui/ListFooter";
import { PlusOutlined, RestOutlined } from "../ui/icons";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { fmtTime } from "../shared/timefmt";
import { fmtCount, NO_DATA } from "../shared/numfmt";
import {
  PROJECT_FETCH_MAX_PAGES, PROJECT_PAGE_SIZE, projectsApi,
  type ProjectMemberRow, type ProjectProfileInput, type ProjectRow, type RecycleProjectRow,
} from "../api/projects";
import {
  ISSUE_PLATFORMS, projectMetaApi,
  type IssueTemplateItem, type TemplateItem,
} from "../api/projectMeta";
import { orgApi, type OrgItem } from "../api/org";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import { ColumnSettingsPopover, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, type ColumnChoice } from "../shared/listFilters";

// 0137：项目扩展配置表单（平台/模板/第三方单号）。新建与编辑共用一张表单模型；
// 模板下拉只在编辑时可用（新建那一刻项目还没有自己的模板）。
type ProfileForm = {
  platform: string;
  thirdParty: boolean;
  tapdId: string;
  azureDevopsId: string;
  azureFilterId: string;
  caseTemplateId: string | null;
  issueTemplateId: string | null;
  apiTemplateId: string | null;
};
const EMPTY_PROFILE_FORM: ProfileForm = {
  platform: "Local", thirdParty: false, tapdId: "", azureDevopsId: "", azureFilterId: "",
  caseTemplateId: null, issueTemplateId: null, apiTemplateId: null,
};
function toProfileInput(projectId: string, f: ProfileForm): ProjectProfileInput {
  return {
    project_id: projectId,
    platform: f.platform || null,
    case_template_id: f.caseTemplateId,
    issue_template_id: f.issueTemplateId,
    api_template_id: f.apiTemplateId,
    third_party_template: f.thirdParty,
    tapd_id: f.tapdId.trim() || null,
    azure_devops_id: f.azureDevopsId.trim() || null,
    azure_filter_id: f.azureFilterId.trim() || null,
  };
}
function profileDirty(f: ProfileForm): boolean {
  return f.platform !== EMPTY_PROFILE_FORM.platform || f.thirdParty
    || f.tapdId.trim() !== "" || f.azureDevopsId.trim() !== "" || f.azureFilterId.trim() !== "";
}

// 呈现用的角色人话名：镜像 backend/app/modules/iam/roles.py 的 ROLE_NAMES（内置角色表可被
// 编辑，这里只是 my_role 列的展示兜底——权限判定永远走 my_perms，不从这里推）。
const ROLE_NAMES: Record<string, string> = {
  SYSTEM_ADMIN: "系统管理员", PROJECT_ADMIN: "项目管理员", MEMBER: "测试工程师", READONLY: "只读",
};

// D1421：MS 项目管理列表表头 7 列（名称/描述/成员/创建人/创建时间/更新时间/操作，
// 见实测截图 web/.tmp/r8-wp-ms-setting-projects.png）。「我的角色」「状态」是 TP 的治理
// 辅助列（MS 放在成员/详情里），默认收起进列设置；首屏 = 勾选 + 6 数据列 + 操作 = 8 格。
const PROJECT_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "description", label: "描述" },
  { key: "member_count", label: "成员" },
  { key: "created_by_name", label: "创建人" },
  { key: "created_at", label: "创建时间" },
  { key: "updated_at", label: "更新时间" },
  { key: "my_role", label: "我的角色", defaultHidden: true },
  { key: "status", label: "状态", defaultHidden: true },
];

/** 危险确认弹窗里「逐字输入项目名」的可点条件；后端的同名校验才是门禁。 */
function ConfirmNameModal(props: {
  open: boolean; title: string; danger?: boolean; target: ProjectRow | RecycleProjectRow | null;
  okLabel: string; consequence: string; okDisabled?: boolean; testId: string;
  onCancel: () => void; onConfirm: (name: string) => void;
}) {
  const { open, title, danger, target, okLabel, consequence, okDisabled, testId, onCancel, onConfirm } = props;
  const [typed, setTyped] = useState("");
  useEffect(() => { if (open) setTyped(""); }, [open, target?.id]);
  const matched = target != null && typed === target.name;
  return (
    <ModalShell size="sm" open={open} title={title} data-testid={testId}
      onCancel={onCancel}
      footer={(
        <div style={{ display: "flex", gap: "var(--tp-gap-sm)", justifyContent: "flex-end" }}>
          <Button data-testid={`${testId}-cancel`} onClick={onCancel}>取消</Button>
          <Button type="primary" {...(danger ? { danger: true } : {})} data-testid={`${testId}-ok`}
            disabled={!matched || okDisabled} onClick={() => onConfirm(typed)}>{okLabel}</Button>
        </div>
      )}>
      <Typography.Paragraph>{consequence}</Typography.Paragraph>
      <Typography.Paragraph type="secondary" className="tp-text-sm">
        请逐字输入项目名「{target?.name ?? ""}」以确认：
      </Typography.Paragraph>
      <Input data-testid={`${testId}-input`} value={typed} onChange={(e) => setTyped(e.target.value)}
        placeholder={target?.name ?? ""} />
    </ModalShell>
  );
}

export default function ProjectsPage() {
  const nav = useNavigate();
  const { user } = useAuth();
  const isSysAdmin = Boolean(user?.is_system_admin);
  // D953：D931 把 1024–1200 的系统壳左栏固定成 rail 后，本页可用宽度又少一截。
  // D1421：加「创建时间 / 更新时间」两列后重排预算（含勾选 72）：
  //   桌面默认 = 72+150(描述)+76(成员)+100(创建人)+140(创建时间)+140(更新时间)+110(操作) = 788，
  //   1440 展开 .ant-table-content 实测 cw 920 → 名称余 132（与 D953 前一致）。
  //   narrowCols = ≤1439：收「描述」150 +「成员」76 → 定宽 562（1280 展开 cw 760 → 名称 198）；
  //   narrow = ≤1200：再收「创建人」100 +「更新时间」140 → 定宽 322（1152 展开 cw 632 → 名称 310，
  //   1024 展开 cw 504 → 名称 182，不会挤成一字一行）。
  // jsdom 的 matchMedia 桩恒 false → 组件测试仍是桌面全列集。
  const narrowCols = useNarrowColumns();
  const narrow = useNarrowLayout();
  const [colPref, setColPref] = useColumnPrefs("projects", PROJECT_COL_CHOICES.map((c) => c.key));

  const [rows, setRows] = useState<ProjectRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [truncated, setTruncated] = useState(false);
  const [keyword, setKeyword] = useState("");
  const [onlyArchived, setOnlyArchived] = useState(false);

  // ── 弹窗/抽屉状态 ──
  // P0-1（2026-12-12）：ProjectGate「你还没有项目」主按钮跳 /projects?create=1，
  // 进站直接弹新建窗，省一次点击。**消费一次后立刻从 URL 清掉**（replace，不进历史）：
  // 否则刷新/复制链接会把同一个弹窗反复弹出来，且 URL 不再是可分享的稳定状态。
  // 初始 state 从 query 读，保证首帧就是开着的（不等 effect 补一跳，避免闪烁）。
  const [sp, setSp] = useSearchParams();
  const [createOpen, setCreateOpen] = useState(() => sp.get("create") === "1");
  // 0137：项目首页「编辑项目」→ /projects?edit=<id>。首帧记下 id，等列表到货后按
  // project:update 权限打开编辑弹窗，再消费掉 query（同 create=1 的 replace 口径）。
  const [pendingEditId, setPendingEditId] = useState<string | null>(() => sp.get("edit"));
  useEffect(() => {
    if (!pendingEditId) return;
    const row = rows.find((r) => r.id === pendingEditId);
    if (!row) return;
    if (can(patternsForProject(row, isSysAdmin), "project:update")) {
      setRenameTarget(row);
      setRenameName(row.name);
      setRenameDesc(row.description ?? "");
    }
    setPendingEditId(null);
    setSp((prev) => {
      const n = new URLSearchParams(prev);
      n.delete("edit");
      return n;
    }, { replace: true });
  }, [pendingEditId, rows, isSysAdmin, setSp]);
  useEffect(() => {
    if (sp.get("create") !== "1") return;
    // 只在挂载时清一次：sp 故意不进依赖，否则清完再触发本 effect 是空转，
    // 而且用户之后手动开弹窗时不该再被 query 逻辑牵连。
    setSp((prev) => {
      const n = new URLSearchParams(prev);
      n.delete("create");
      return n;
    }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  // D269：新建项目可选归属组织。org_list 是 dynamic_perm（系统管理员看全部、成员看自己
  // 所在的），所以这里不猜「有没有组织」——取到就画下拉，取不到/为空就如实收起。
  const [orgs, setOrgs] = useState<OrgItem[]>([]);
  const [orgsFailed, setOrgsFailed] = useState(false);
  const [newOrg, setNewOrg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [renameTarget, setRenameTarget] = useState<ProjectRow | null>(null);
  const [renameName, setRenameName] = useState("");
  const [renameDesc, setRenameDesc] = useState("");
  // 0137：新建/编辑的扩展配置字段与编辑模板候选。
  const [newForm, setNewForm] = useState<ProfileForm>(EMPTY_PROFILE_FORM);
  const [editForm, setEditForm] = useState<ProfileForm>(EMPTY_PROFILE_FORM);
  const [editTemplatesLoading, setEditTemplatesLoading] = useState(false);
  const [caseTemplates, setCaseTemplates] = useState<TemplateItem[]>([]);
  const [apiTemplates, setApiTemplates] = useState<TemplateItem[]>([]);
  const [issueTemplates, setIssueTemplates] = useState<IssueTemplateItem[]>([]);
  // 0137：成员弹窗（只读列表；管理入口仍在项目设置，由系统线负责）。
  const [membersTarget, setMembersTarget] = useState<ProjectRow | null>(null);
  const [members, setMembers] = useState<ProjectMemberRow[]>([]);
  const [membersLoading, setMembersLoading] = useState(false);
  const [membersFailed, setMembersFailed] = useState(false);
  const patchNewForm = (p: Partial<ProfileForm>) => setNewForm((prev) => ({ ...prev, ...p }));
  const patchEditForm = (p: Partial<ProfileForm>) => setEditForm((prev) => ({ ...prev, ...p }));
  const [deleteTarget, setDeleteTarget] = useState<ProjectRow | null>(null);
  const [recycleOpen, setRecycleOpen] = useState(false);
  const [recycleRows, setRecycleRows] = useState<RecycleProjectRow[]>([]);
  const [recycleTotal, setRecycleTotal] = useState<number | null>(null);
  const [recycleCurrent, setRecycleCurrent] = useState(1);
  const [recycleSize, setRecycleSize] = useState(20);
  const [recycleFailed, setRecycleFailed] = useState(false);
  const [purgeTarget, setPurgeTarget] = useState<RecycleProjectRow | null>(null);
  // 回收站表自己一份勾选（与活项目表互不干扰）：抽屉开关算视图切换，关掉再开就重来；
  // 页码不是筛选轴，切页不清勾选。
  const selRecycle = useRowSelect<RecycleProjectRow>({
    rows: recycleRows, getId: (r) => r.id, testIdPrefix: "project-recycle",
    resetKey: String(recycleOpen),
  });
  const [recycleBatchBusy, setRecycleBatchBusy] = useState(false);
  // 回收站是页码分页：勾选跨页保留，但 recycleRows 只有当前页；把见过的行按 id 记下来，
  // 「导出所选 / 批量恢复」才不会漏掉前几页勾上的行。
  const recycleSeen = useRef(new Map<string, RecycleProjectRow>());
  useEffect(() => { for (const r of recycleRows) recycleSeen.current.set(r.id, r); }, [recycleRows]);

  const load = useCallback(async () => {
    setLoading(true); setFailed(false);
    try {
      const r = await projectsApi.listAll();
      setRows(r.items); setTruncated(r.truncated);
    } catch {
      // client 已弹 toast；这里只把「没取到」显形——空列表与取失败是两回事。
      setRows([]); setFailed(true);
    } finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load]);

  // 组织列表只在弹窗打开时取（新建是低频动作，不为它常挂一次请求）；失败不摆假下拉，
  // 如实收掉选择器——空下拉和「取失败」对用户是同一件事：这里选不了。
  const loadOrgs = useCallback(async () => {
    setOrgsFailed(false);
    try {
      const r = await orgApi.list();
      setOrgs(r.items);
    } catch {
      setOrgs([]); setOrgsFailed(true);
    }
  }, []);
  useEffect(() => {
    if (createOpen) void loadOrgs();
  }, [createOpen, loadOrgs]);

  // 0137：打开新建弹窗时复位扩展字段（上一次填写不残留到下一次）。
  useEffect(() => {
    if (createOpen) setNewForm(EMPTY_PROFILE_FORM);
  }, [createOpen]);

  // 0137：打开编辑弹窗时拉项目扩展配置 + 三类模板候选。失败一律按「没有字段/没有候选」呈现，
  // 不拦项目本身的改名/改描述；模板候选为空时对应下拉不渲染（不给空下拉的假选项）。
  useEffect(() => {
    if (!renameTarget) return;
    const pid = renameTarget.id;
    let alive = true;
    setEditForm(EMPTY_PROFILE_FORM);
    setCaseTemplates([]); setApiTemplates([]); setIssueTemplates([]);
    setEditTemplatesLoading(true);
    projectsApi.getProfile(pid)
      .then((p) => {
        if (!alive) return;
        if (!p || typeof p !== "object" || !("project_id" in p)) return;
        setEditForm({
          platform: p.platform ?? "Local",
          thirdParty: Boolean(p.third_party_template),
          tapdId: p.tapd_id ?? "",
          azureDevopsId: p.azure_devops_id ?? "",
          azureFilterId: p.azure_filter_id ?? "",
          caseTemplateId: p.case_template_id ?? null,
          issueTemplateId: p.issue_template_id ?? null,
          apiTemplateId: p.api_template_id ?? null,
        });
      })
      .catch(() => { /* 读不到配置 = 按默认值展示；保存时后端仍会校验 */ });
    Promise.allSettled([
      projectMetaApi.templates(pid, "functional"),
      projectMetaApi.templates(pid, "api"),
      projectMetaApi.issueTemplates(pid),
    ]).then(([c, a, i]) => {
      if (!alive) return;
      const pickT = (r: PromiseSettledResult<{ items: TemplateItem[] }>) =>
        r.status === "fulfilled" && r.value && Array.isArray(r.value.items) ? r.value.items : [];
      const pickI = (r: PromiseSettledResult<{ items: IssueTemplateItem[] }>) =>
        r.status === "fulfilled" && r.value && Array.isArray(r.value.items) ? r.value.items : [];
      setCaseTemplates(pickT(c));
      setApiTemplates(pickT(a));
      setIssueTemplates(pickI(i));
    }).finally(() => { if (alive) setEditTemplatesLoading(false); });
    return () => { alive = false; };
  }, [renameTarget?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // 0137：成员弹窗打开时拉成员（只读）。失败显形，不画假空态。
  useEffect(() => {
    if (!membersTarget) return;
    const pid = membersTarget.id;
    let alive = true;
    setMembers([]); setMembersFailed(false); setMembersLoading(true);
    projectsApi.members(pid)
      .then((r) => { if (alive) setMembers(Array.isArray(r?.items) ? r.items : []); })
      .catch(() => { if (alive) { setMembers([]); setMembersFailed(true); } })
      .finally(() => { if (alive) setMembersLoading(false); });
    return () => { alive = false; };
  }, [membersTarget?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const shown = useMemo(() => {
    const kw = keyword.trim().toLowerCase();
    return rows.filter((r) => {
      if (onlyArchived && !r.archived) return false;
      if (!kw) return true;
      return r.name.toLowerCase().includes(kw) || (r.description ?? "").toLowerCase().includes(kw);
    });
  }, [rows, keyword, onlyArchived]);
  // 勾选列全站统一（2026-12-11）：关键词与「只看已归档」是筛选轴，变一个就清空勾选。
  // 本表没有页码（全量取完本地筛），所以没有「切页清勾选」这条账。
  const sel = useRowSelect<ProjectRow>({
    rows: shown, getId: (r) => r.id, testIdPrefix: "project",
    resetKey: keyword.trim() + "|" + String(onlyArchived),
  });
  const [batchBusy, setBatchBusy] = useState(false);

  const loadRecycle = useCallback(async (current: number, size: number) => {
    setRecycleFailed(false);
    try {
      const r = await projectsApi.recycleList(current, size);
      setRecycleRows(r.items);
      // total 是页码分页真实值；类型上仍可能缺键（Page dump 省略 null），缺就如实传 null，
      // ListPager 对 null 渲染无页码而不是假按钮。
      setRecycleTotal(r.total ?? null);
    } catch {
      setRecycleRows([]); setRecycleTotal(null); setRecycleFailed(true);
    }
  }, []);
  useEffect(() => { if (recycleOpen) void loadRecycle(recycleCurrent, recycleSize); },
    [recycleOpen, recycleCurrent, recycleSize, loadRecycle]);

  const archive = async (row: ProjectRow, want: boolean) => {
    try {
      await projectsApi.update(row.id, { archived: want });
      message.success(want ? `已归档「${row.name}」：项目进入只读态` : `已取消归档「${row.name}」`);
      void load();
    } catch { /* client 已 toast；行状态不变就是真话 */ }
  };
  const rename = async () => {
    if (!renameTarget || !renameName.trim()) return;
    setBusy(true);
    try {
      await projectsApi.update(renameTarget.id, { name: renameName.trim(), description: renameDesc });
      // 0137：扩展配置随后端 project_profile 一并保存（失败不静默：弹窗留着可重试）。
      await projectsApi.saveProfile(toProfileInput(renameTarget.id, editForm));
      message.success("已保存"); setRenameTarget(null); void load();
    } catch { /* client 已 toast，弹窗留在原地 */ } finally { setBusy(false); }
  };
  const create = async () => {
    if (!newName.trim()) return;
    setBusy(true);
    try {
      const created = await projectsApi.create({ name: newName.trim(), description: newDesc || null,
        organization_id: newOrg });
      // 0137：只在用户真的改了扩展字段时才 PUT（平台默认 Local 且其余为空 = 与后端默认等价，
      // 不制造一次无意义的写请求）。模板字段在新建时不可选，留 null。
      if (profileDirty(newForm) && created && typeof created === "object" && "id" in created && created.id) {
        try {
          await projectsApi.saveProfile(toProfileInput(created.id, newForm));
        } catch {
          // 项目已经建出来了：不能假装整体失败，也不能吞掉配置没存上的事实。
          message.warning("项目已创建，但平台/第三方配置未保存，请进项目的编辑弹窗补存");
        }
      }
      message.success("项目已创建"); setCreateOpen(false); setNewName(""); setNewDesc("");
      setNewOrg(null); setNewForm(EMPTY_PROFILE_FORM); void load();
    } catch { /* 重名 409 的文案由信封 message 弹出，弹窗留着改名字 */ } finally { setBusy(false); }
  };
  const softDelete = async (name: string) => {
    if (!deleteTarget) return;
    setBusy(true);
    try {
      await projectsApi.softDelete(deleteTarget.id, name);
      message.success(`「${deleteTarget.name}」已放入回收站，可恢复`);
      setDeleteTarget(null); void load();
    } catch { /* client 已 toast */ } finally { setBusy(false); }
  };
  const restore = async (row: RecycleProjectRow) => {
    try {
      await projectsApi.restore(row.id);
      message.success(`已恢复「${row.name}」；当前项目请在顶栏切换`);
      void loadRecycle(recycleCurrent, recycleSize); void load();
    } catch { /* 回收期间重名 409：后端文案已说明「先处理它再恢复」，不静默改名 */ }
  };
  const purge = async (name: string) => {
    if (!purgeTarget) return;
    setBusy(true);
    try {
      await projectsApi.purge(purgeTarget.id, name);
      message.success(`已彻底删除「${purgeTarget.name}」`);
      setPurgeTarget(null); void loadRecycle(recycleCurrent, recycleSize);
    } catch { /* client 已 toast */ } finally { setBusy(false); }
  };

  // 归档 / 恢复的权限位是**按行**判的（my_perms / my_role 随项目走）：只要选中行里有一条
  // 没有这位，批量动作就退化成「导出所选」——不做把没权限的行静默跳过的假批量。
  const archivableRows = shown.filter((r) => sel.selected.includes(r.id)
    && can(patternsForProject(r, isSysAdmin), "project:update"));
  const archivableAll = sel.selected.length > 0 && archivableRows.length === sel.selected.length;
  const recycleSelectedRows = selRecycle.selected
    .map((id) => recycleSeen.current.get(id))
    .filter((r): r is RecycleProjectRow => r != null);
  const restorableRows = recycleSelectedRows
    .filter((r) => can(patternsForProject({ my_role: r.my_role }, isSysAdmin), "project:update"));
  const restorableAll = selRecycle.selected.length > 0
    && restorableRows.length === selRecycle.selected.length;

  /** 批量归档：复用行级 PATCH {archived:true}（后端只有单行入口），逐条串行并逐条记账。 */
  async function batchArchive(): Promise<void> {
    if (!archivableRows.length) return;
    setBatchBusy(true);
    try {
      const res = await runEach(archivableRows,
        (r) => projectsApi.update(r.id, { archived: true }).then(() => undefined),
        (r) => r.id, (r) => r.name);
      announceBatch(res, "已归档");
      sel.clear();
      await load();
    } finally { setBatchBusy(false); }
  }

  /** 批量恢复（回收站）：复用行级 POST /restore；恢复不是破坏动作，不再二次确认。 */
  async function batchRestoreRecycle(): Promise<void> {
    if (!restorableRows.length) return;
    setRecycleBatchBusy(true);
    try {
      const res = await runEach(restorableRows,
        (r) => projectsApi.restore(r.id).then(() => undefined),
        (r) => r.id, (r) => r.name);
      announceBatch(res, "已恢复");
      selRecycle.clear();
      await loadRecycle(recycleCurrent, recycleSize);
      await load();
    } finally { setRecycleBatchBusy(false); }
  }

  // D1421：对齐 MS 项目管理表头（名称/描述/成员/创建人/创建时间/更新时间/操作）。
  // 「我的角色」「状态」默认收起进列设置（choices 里 defaultHidden）；归档 Tag 挂在名称旁，
  // 不依赖「状态」列开没开——归档行在任何列集下都看得见（proj-archived-tag 测试锚点保留）。
  const columns: Array<ColumnsType<ProjectRow>[number] & { defaultHidden?: boolean }> = [
    { title: "名称", dataIndex: "name", key: "name", render: (v: string, r) => (
      <>
        <Typography.Link data-testid={`proj-open-${r.id}`} onClick={() => nav(`/projects/${r.id}/home`)}>{v}</Typography.Link>
        {r.archived ? <Tag data-testid="proj-archived-tag" style={{ marginLeft: 8 }}>已归档</Tag> : null}
      </>
    ) },
    { title: "描述", dataIndex: "description", key: "description", width: 150, ellipsis: true,
      render: (v: string | null) => v ?? NO_DATA },
    { title: "成员", dataIndex: "member_count", key: "member_count", width: 76, align: "right",
      render: (v: number | null) => fmtCount(v) },
    { title: "创建人", dataIndex: "created_by_name", key: "created_by_name", width: 100,
      render: (v: string | null) => v ?? NO_DATA },
    { title: "创建时间", dataIndex: "created_at", key: "created_at", width: 140,
      render: (v: string | null | undefined) => (
        <Typography.Text type="secondary" className="tp-text-sm">
          {fmtTime(v, { seconds: false }) ?? NO_DATA}
        </Typography.Text>) },
    { title: "更新时间", dataIndex: "updated_at", key: "updated_at", width: 140,
      render: (v: string | null | undefined) => (
        <Typography.Text type="secondary" className="tp-text-sm">
          {fmtTime(v, { seconds: false }) ?? NO_DATA}
        </Typography.Text>) },
    { title: "我的角色", dataIndex: "my_role", key: "my_role", width: 104, defaultHidden: true,
      render: (v: string | null) => (v ? (ROLE_NAMES[v] ?? v) : NO_DATA) },
    { title: "状态", dataIndex: "archived", key: "status", width: 84, defaultHidden: true,
      render: (v: boolean) => (v ? <Tag>已归档</Tag> : <Typography.Text type="secondary">正常</Typography.Text>) },
    { title: "操作", key: "ops", width: 110, render: (_v, r) => {
      const pats = patternsForProject(r, isSysAdmin);
      const canUpdate = can(pats, "project:update");
      const canDelete = can(pats, "project:delete");
      const items = [
        // 0137：成员弹窗（只读）与环境配置入口；无 env:config:read 不渲染环境入口。
        { key: "members", label: "成员", testId: `proj-members-${r.id}`,
          onClick: () => setMembersTarget(r) },
        ...(can(pats, "env:config:read") ? [{ key: "env", label: "环境配置", testId: `proj-env-${r.id}`,
          onClick: () => nav("/environments") }] : []),
        ...(canUpdate ? [{ key: "rename", label: "编辑 / 重命名", testId: `proj-rename-${r.id}`,
          onClick: () => { setRenameTarget(r); setRenameName(r.name); setRenameDesc(r.description ?? ""); } }] : []),
        ...(canUpdate ? [{ key: "archive", testId: `proj-archive-${r.id}`,
          label: r.archived ? "取消归档" : "归档",
          onClick: () => void archive(r, !r.archived) }] : []),
        ...(canDelete ? [{ key: "recycle", label: "移入回收站", danger: true, separatorBefore: true,
          testId: `proj-delete-${r.id}`, onClick: () => setDeleteTarget(r) }] : []),
      ];
      return (
        <RowActions testId={`proj-ops-${r.id}`}
          primary={{ label: "首页", testId: `proj-home-${r.id}`, onClick: () => nav(`/projects/${r.id}/home`) }}
          items={items} />
      );
    } },
  ];

  // D953 窄档收列只改「显示的列」；导出仍用完整的 columns，CSV 表头不随视口变。
  // D1421：窄档按 key 收（数据列现在都带 key，列设置按 key 对齐），收后仍经过 applyColumnPrefs。
  const narrowedColumns = narrowCols
    ? columns.filter((c) => {
      const k = String((c as { key?: unknown }).key ?? "");
      if (narrow) return k !== "description" && k !== "member_count" && k !== "created_by_name" && k !== "updated_at";
      return k !== "description" && k !== "member_count";
    })
    : columns;
  const shownColumns = applyColumnPrefs(narrowedColumns, colPref);

  const filteredActive = keyword.trim() !== "" || onlyArchived;
  const emptyNode = failed ? (
    <EmptyState variant="error" testId="projects-empty-error" title="项目列表没取到，不是你没有项目"
      desc="刷新或重试本请求；「-」与空列表在这里都不可信。"
      primary={<Button size="small" type="primary" data-testid="projects-retry" onClick={() => void load()}>重试</Button>} />
  ) : shown.length === 0 && filteredActive ? (
    <EmptyState variant="filtered" testId="projects-empty-filtered" title="当前筛选下没有项目"
      desc={`是在已取到的 ${rows.length} 条里筛的，不代表库里没有。`}
      primary={<Button size="small" data-testid="projects-clear-filter"
        onClick={() => { setKeyword(""); setOnlyArchived(false); }}>清除筛选</Button>} />
  ) : shown.length === 0 && truncated ? (
    <EmptyState variant="filtered" testId="projects-empty-truncated" title={`只取到前 ${PROJECT_PAGE_SIZE * PROJECT_FETCH_MAX_PAGES} 条项目，列表可能不全`}
      desc="取数触到了安全网上限，空列表撑不起「没有项目」这个结论。"
      primary={<Button size="small" data-testid="projects-clear-filter"
        onClick={() => { setKeyword(""); setOnlyArchived(false); }}>清除筛选</Button>} />
  ) : (
    <EmptyState variant="first" testId="projects-empty-first" title="还没有项目"
      desc="建一个项目，选它之后各测试模块才有归属。"
      primary={<Button size="small" type="primary" icon={<PlusOutlined />} data-testid="projects-empty-create"
        onClick={() => setCreateOpen(true)}>新建项目</Button>} />
  );

  // 回收站表的列提到变量：批量条「导出所选」要用同一套列（表头文案与导出内容同源）。
  const recycleColumns: ColumnsType<RecycleProjectRow> = [
    { title: "名称", dataIndex: "name", ellipsis: true },
    { title: "删除时间", dataIndex: "deleted_at", width: 150,
      render: (v: string | null) => fmtTime(v, { seconds: false }) ?? NO_DATA },
    { title: "删除人", dataIndex: "deleted_by_name", width: 100, render: (v: string | null) => v ?? NO_DATA },
    { title: "操作", key: "ops", width: 110, render: (_v, r) => {
      const pats = patternsForProject({ my_role: r.my_role }, isSysAdmin);
      return (
        <RowActions testId={`recycle-ops-${r.id}`}
          primary={can(pats, "project:update")
            ? { label: "恢复", testId: `recycle-restore-${r.id}`, onClick: () => void restore(r) } : undefined}
          items={can(pats, "project:delete")
            ? [{ key: "purge", label: "彻底删除", danger: true, testId: `recycle-purge-${r.id}`, onClick: () => setPurgeTarget(r) }] : []} />
      );
    } },
  ];

  // 0137：平台 / 第三方单号字段（新建与编辑同一套控件，testid 前缀区分）。
  const profileFields = (form: ProfileForm, patch: (p: Partial<ProfileForm>) => void, prefix: string) => (
    <>
      <div style={{ marginTop: "var(--tp-gap-sm)" }}>
        <Typography.Text className="tp-text-sm" type="secondary">缺陷平台（问题模板平台）</Typography.Text>
        <Select data-testid={`${prefix}-platform-select`} style={{ width: "100%", marginTop: 4 }}
          value={form.platform} onChange={(v: string) => patch({ platform: v, issueTemplateId: null })}
          options={ISSUE_PLATFORMS.map((p) => ({ value: p.value, label: p.label }))} />
      </div>
      {form.platform === "Tapd" && (
        <Input data-testid={`${prefix}-tapd-input`} style={{ marginTop: "var(--tp-gap-sm)" }}
          value={form.tapdId} maxLength={200}
          onChange={(e) => patch({ tapdId: e.target.value })}
          placeholder="TAPD 项目 ID（可选，最多 200 字）" />
      )}
      {form.platform === "AzureDevops" && (
        <>
          <Input data-testid={`${prefix}-azure-devops-input`} style={{ marginTop: "var(--tp-gap-sm)" }}
            value={form.azureDevopsId} maxLength={200}
            onChange={(e) => patch({ azureDevopsId: e.target.value })}
            placeholder="Azure DevOps 项目 ID（可选，最多 200 字）" />
          <Input data-testid={`${prefix}-azure-filter-input`} style={{ marginTop: "var(--tp-gap-sm)" }}
            value={form.azureFilterId} maxLength={200}
            onChange={(e) => patch({ azureFilterId: e.target.value })}
            placeholder="Azure DevOps 过滤条件（可选，最多 200 字）" />
        </>
      )}
      <div style={{ marginTop: "var(--tp-gap-sm)" }}>
        <Checkbox data-testid={`${prefix}-third-party`} checked={form.thirdParty}
          onChange={(e) => patch({ thirdParty: e.target.checked })}>
          使用第三方模板（关闭时用项目内模板）
        </Checkbox>
      </div>
    </>
  );

  const platformIssueTemplates = issueTemplates.filter((t) => t.platform === editForm.platform);

  return (
    <div data-testid="page-projects" className="tp-fill-stack">
      <PageHead title="项目管理"
        desc="跨项目管理：归档 = 只读开关，回收站 = 软删可恢复；列表按创建时间倒序，一次取一页，所以页脚写「已取到 N 条」而不是「共 N 条」。" />
      <div className="tp-fill tp-fill-body">
        <ListPanel
          toolbar={(
            <>
            <FilterBar
              actions={(
                <div style={{ display: "flex", gap: "var(--tp-gap-sm)" }}>
                  <ColumnSettingsPopover allColumns={PROJECT_COL_CHOICES} pref={colPref} onChange={setColPref} />
                  <Button icon={<RestOutlined />} data-testid="projects-recycle-btn" onClick={() => setRecycleOpen(true)}>回收站</Button>
                  <Button type="primary" icon={<PlusOutlined />} data-testid="projects-create-btn" onClick={() => setCreateOpen(true)}>创建项目</Button>
                </div>
              )}>
              <Input allowClear data-testid="projects-keyword" style={{ width: 220 }}
                placeholder="按名称/描述筛选（在已取到的项目里本地筛）"
                value={keyword} onChange={(e) => setKeyword(e.target.value)} />
              <Checkbox data-testid="projects-only-archived" checked={onlyArchived}
                onChange={(e) => setOnlyArchived(e.target.checked)}>只看已归档</Checkbox>
            </FilterBar>
            {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：归档是行级 PATCH 的真动作，
                做成批量归档；「移入回收站」要逐字输入项目名确认，不能批量，所以不在这里出现。
                选中行里有一条没归档位时整体退化成「导出所选」——不摆一颗会跳过某些行的假按钮。 */}
            </>
          )}>
          <AdminTable<ProjectRow>
            testId="projects-table" rowKey="id" loading={loading} columns={shownColumns}
            dataSource={shown}
            batchMenu={rowSelBatch(sel.bulk, archivableAll
              ? [{ key: "archive", label: "批量归档", testId: "project-batch-archive", onClick: () => void batchArchive() }]
              : [{
                key: "export", label: "导出所选", testId: "project-batch-export",
                onClick: () => exportRowsCsv(shown.filter((r) => sel.selected.includes(r.id)), columns, "项目"),
              }], "project-batch-bar", batchBusy)}
            rowSelection={sel.rowSelection}
            locale={{ emptyText: emptyNode }}
            cardFooter={(
              <div className="tp-list-footer" data-testid="projects-footer">
                <Typography.Text type="secondary" className="tp-text-sm tp-list-footer-note">
                  {failed ? "取数失败，本行不报数"
                    : truncated ? `只取到前 ${PROJECT_PAGE_SIZE * PROJECT_FETCH_MAX_PAGES} 条项目，列表可能不全`
                      : filteredActive ? `当前筛选 ${shown.length} 条（已取到的 ${rows.length} 条里本地筛）`
                        : `已取到 ${rows.length} 条 · 按创建时间倒序`}
                </Typography.Text>
              </div>
            )} />
        </ListPanel>
      </div>

      {/* 新建：POST /projects 无权限位（登录即可建，owner 自动成为项目管理员）。 */}
      <ModalShell size="sm" open={createOpen} title="新建项目" data-testid="create-project-modal"
        onCancel={() => setCreateOpen(false)}
        footer={(
          <div style={{ display: "flex", gap: "var(--tp-gap-sm)", justifyContent: "flex-end" }}>
            <Button data-testid="create-project-cancel" onClick={() => setCreateOpen(false)}>取消</Button>
            <Button type="primary" data-testid="create-project-ok" loading={busy}
              disabled={!newName.trim()} onClick={() => void create()}>创建</Button>
          </div>
        )}>
        <Input data-testid="create-name-input" value={newName} onChange={(e) => setNewName(e.target.value)}
          placeholder="项目名称（全局唯一，1–200 字）" maxLength={200} />
        <Input.TextArea data-testid="create-desc-input" style={{ marginTop: "var(--tp-gap-sm)" }} rows={2}
          value={newDesc} onChange={(e) => setNewDesc(e.target.value)} maxLength={1000}
          placeholder="描述（可选）" />
        {/* D269：组织归属。空列表/取失败都不摆假下拉（与列表页「取不到就不画」同口径）；
            不选 = 后端落默认组织，这条选择器只是把「落哪」显式化。 */}
        {orgsFailed || orgs.length === 0 ? null : (
          <div style={{ marginTop: "var(--tp-gap-sm)" }}>
            <Typography.Text className="tp-text-sm" type="secondary">归属组织（可选，不选则落默认组织）</Typography.Text>
            <Select data-testid="create-org-select" style={{ width: "100%", marginTop: 4 }}
              allowClear value={newOrg} onChange={(v) => setNewOrg(v ?? null)}
              placeholder="选择组织" options={orgs.map((o) => ({ value: o.id, label: o.name }))} />
          </div>
        )}
        {/* 模板是懒创建的（首次在某场景解析模板时才出现「系统默认」），新建项目那一刻没有
            模板可选——所以这里不放模板下拉（会是死选项），只给一句指引：建完后进项目设置
            给场景模板设默认。 */}
        <Typography.Paragraph type="secondary" className="tp-text-sm"
          style={{ marginTop: "var(--tp-gap-sm)", marginBottom: 0 }}>
          用例编号模板在项目内按需生成：创建后进入项目的「设置 → 模板」为各场景设置默认模板即可。
        </Typography.Paragraph>
        {/* 0137：平台/第三方单号可在新建时填，创建成功后写入 project_profile。 */}
        {profileFields(newForm, patchNewForm, "create")}
      </ModalShell>

      <ModalShell size="sm" open={renameTarget != null} title={`编辑项目「${renameTarget?.name ?? ""}」`}
        data-testid="rename-project-modal" onCancel={() => setRenameTarget(null)}
        footer={(
          <div style={{ display: "flex", gap: "var(--tp-gap-sm)", justifyContent: "flex-end" }}>
            <Button data-testid="rename-project-cancel" onClick={() => setRenameTarget(null)}>取消</Button>
            <Button type="primary" data-testid="rename-project-ok" loading={busy}
              disabled={!renameName.trim()} onClick={() => void rename()}>保存</Button>
          </div>
        )}>
        <Input data-testid="rename-name-input" value={renameName} onChange={(e) => setRenameName(e.target.value)}
          placeholder="项目名称（全局唯一，不能与回收站外的项目重名）" />
        <Input.TextArea data-testid="rename-desc-input" style={{ marginTop: "var(--tp-gap-sm)" }} rows={2}
          value={renameDesc} onChange={(e) => setRenameDesc(e.target.value)} placeholder="描述（可选）" />
        {profileFields(editForm, patchEditForm, "edit")}
        {/* 0137：模板关联（功能用例 / 接口 / 缺陷平台模板）。候选取不到或为空就不画下拉，
            不摆一个选不了的空列表；具体模板在项目设置的模板管理里创建。 */}
        <div style={{ marginTop: "var(--tp-gap-sm)" }}>
          {editTemplatesLoading ? (
            <Typography.Text type="secondary" className="tp-text-sm">模板候选取数中…</Typography.Text>
          ) : (
            <>
              <div>
                <Typography.Text className="tp-text-sm" type="secondary">功能用例模板（可选）</Typography.Text>
                {caseTemplates.length > 0 ? (
                  <Select data-testid="edit-case-template-select" style={{ width: "100%", marginTop: 4 }}
                    allowClear placeholder="不指定（用项目默认）" value={editForm.caseTemplateId ?? undefined}
                    onChange={(v?: string) => patchEditForm({ caseTemplateId: v ?? null })}
                    options={caseTemplates.map((t) => ({
                      value: t.id, label: t.name + (t.is_default ? "（默认）" : ""),
                    }))} />
                ) : (
                  <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 0 }}>
                    还没有功能用例模板可选。
                  </Typography.Paragraph>
                )}
              </div>
              <div style={{ marginTop: "var(--tp-gap-sm)" }}>
                <Typography.Text className="tp-text-sm" type="secondary">接口模板（可选）</Typography.Text>
                {apiTemplates.length > 0 ? (
                  <Select data-testid="edit-api-template-select" style={{ width: "100%", marginTop: 4 }}
                    allowClear placeholder="不指定（用项目默认）" value={editForm.apiTemplateId ?? undefined}
                    onChange={(v?: string) => patchEditForm({ apiTemplateId: v ?? null })}
                    options={apiTemplates.map((t) => ({
                      value: t.id, label: t.name + (t.is_default ? "（默认）" : ""),
                    }))} />
                ) : (
                  <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 0 }}>
                    还没有接口模板可选。
                  </Typography.Paragraph>
                )}
              </div>
              <div style={{ marginTop: "var(--tp-gap-sm)" }}>
                <Typography.Text className="tp-text-sm" type="secondary">
                  缺陷模板（{editForm.platform}，可选）
                </Typography.Text>
                {platformIssueTemplates.length > 0 ? (
                  <Select data-testid="edit-issue-template-select" style={{ width: "100%", marginTop: 4 }}
                    allowClear placeholder="不指定" value={editForm.issueTemplateId ?? undefined}
                    onChange={(v?: string) => patchEditForm({ issueTemplateId: v ?? null })}
                    options={platformIssueTemplates.map((t) => ({ value: t.id, label: t.name }))} />
                ) : (
                  <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ marginBottom: 0 }}>
                    该平台下没有缺陷模板可选。
                  </Typography.Paragraph>
                )}
              </div>
            </>
          )}
        </div>
      </ModalShell>

      {/* 0137：成员弹窗（只读列表）。成员增删改仍在项目设置 → 项目成员，由系统线负责。 */}
      <ModalShell size="sm" open={membersTarget != null}
        title={`项目成员「${membersTarget?.name ?? ""}」`} data-testid="project-members-modal"
        onCancel={() => setMembersTarget(null)}
        footer={(
          <div style={{ display: "flex", gap: "var(--tp-gap-sm)", justifyContent: "flex-end" }}>
            <Button data-testid="project-members-go-settings" onClick={() => nav("/settings")}>打开项目设置</Button>
            <Button type="primary" data-testid="project-members-close"
              onClick={() => setMembersTarget(null)}>关闭</Button>
          </div>
        )}>
        {membersLoading ? (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="project-members-loading">
            成员读取中…
          </Typography.Text>
        ) : membersFailed ? (
          <Typography.Text type="danger" className="tp-text-sm" data-testid="project-members-error">
            成员列表没取到，不是项目没有成员。
          </Typography.Text>
        ) : members.length === 0 ? (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="project-members-empty">
            成员列表为空。
          </Typography.Text>
        ) : (
          <div data-testid="project-members-list">
            {members.map((m) => (
              <div key={m.user_id} data-testid={"project-member-" + m.user_id}
                style={{ display: "flex", justifyContent: "space-between", gap: 8, padding: "4px 0" }}>
                <span>
                  {m.name}（{m.account}）
                </span>
                <Tag>{ROLE_NAMES[m.role_code] ?? m.role_code}</Tag>
              </div>
            ))}
          </div>
        )}
      </ModalShell>

      <ConfirmNameModal open={deleteTarget != null} danger target={deleteTarget} testId="proj-delete-modal"
        title={`移入回收站：「${deleteTarget?.name ?? ""}」`} okLabel="移入回收站"
        consequence="项目将从列表消失、全员不可访问，但数据不删，可在回收站恢复。持有 project:delete 的角色才做得到这一步。"
        onCancel={() => setDeleteTarget(null)} onConfirm={(n) => void softDelete(n)} />

      <ConfirmNameModal open={purgeTarget != null} danger okDisabled={busy} target={purgeTarget} testId="recycle-purge-modal"
        title={`彻底删除：「${purgeTarget?.name ?? ""}」`} okLabel="彻底删除"
        consequence="物理删除，不可恢复：项目行与成员关系直接消失，其他域遗留的资产行不级联清理（0098 口径）。执行前确认这个名字没有被回收期间新建的项目占用。"
        onCancel={() => setPurgeTarget(null)} onConfirm={(n) => void purge(n)} />

      <DrawerShell open={recycleOpen} title="项目回收站" data-testid="recycle-drawer"
        desc="软删的项目按删除时间倒序；恢复需要 project:update，彻底删除需要 project:delete 且逐字确认。"
        onClose={() => setRecycleOpen(false)}>
        {/* 回收站表的批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：只做行级真有的「恢复」；
            彻底删除要求逐字输入项目名，不能批量。选中行里有恢复不了的，整体换成「导出所选」。 */}
        <AdminTable<RecycleProjectRow>
          testId="recycle-table" rowKey="id" dataSource={recycleRows} size="small"
          pagination={false}
          batchMenu={rowSelBatch(selRecycle.bulk, restorableAll
            ? [{ key: "restore", label: "批量恢复", testId: "project-recycle-batch-restore", onClick: () => void batchRestoreRecycle() }]
            : [{
              key: "export", label: "导出所选", testId: "project-recycle-batch-export",
              onClick: () => exportRowsCsv(recycleSelectedRows, recycleColumns, "回收站项目"),
            }], "project-recycle-batch-bar", recycleBatchBusy)}
          rowSelection={selRecycle.rowSelection}
          columns={recycleColumns}
          locale={{ emptyText: recycleFailed ? (
            <EmptyState variant="error" testId="recycle-empty-error" title="回收站没取到，不是它是空的"
              desc="刷新或重试本请求。"
              primary={<Button size="small" type="primary" data-testid="recycle-retry"
                onClick={() => void loadRecycle(recycleCurrent, recycleSize)}>重试</Button>} />
          ) : (
            <EmptyState variant="first" testId="recycle-empty-first" title="回收站是空的"
              desc="没有项目被移入回收站；这里列的是你参与过（你是系统管理员时是全部）的软删项目。"
              primary={<Button size="small" data-testid="recycle-empty-close" onClick={() => setRecycleOpen(false)}>关闭</Button>} />
          ) }}
          cardFooter={(
            <ListFooter note="按删除时间倒序 · 页码分页有真实总数"
              current={recycleCurrent} pageSize={recycleSize} total={recycleTotal}
              onPage={setRecycleCurrent}
              onPageSize={(s) => { setRecycleSize(s); setRecycleCurrent(1); }} />
          )} />
      </DrawerShell>
    </div>
  );
}
