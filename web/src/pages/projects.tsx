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
// ③ ProjectOut 没有 created_at 字段（出参里就没有），列表画不出「创建时间」列——不编。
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
  type ProjectRow, type RecycleProjectRow,
} from "../api/projects";
import { orgApi, type OrgItem } from "../api/org";

// 呈现用的角色人话名：镜像 backend/app/modules/iam/roles.py 的 ROLE_NAMES（内置角色表可被
// 编辑，这里只是 my_role 列的展示兜底——权限判定永远走 my_perms，不从这里推）。
const ROLE_NAMES: Record<string, string> = {
  SYSTEM_ADMIN: "系统管理员", PROJECT_ADMIN: "项目管理员", MEMBER: "测试工程师", READONLY: "只读",
};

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
      message.success("已保存"); setRenameTarget(null); void load();
    } catch { /* client 已 toast，弹窗留在原地 */ } finally { setBusy(false); }
  };
  const create = async () => {
    if (!newName.trim()) return;
    setBusy(true);
    try {
      await projectsApi.create({ name: newName.trim(), description: newDesc || null,
        organization_id: newOrg });
      message.success("项目已创建"); setCreateOpen(false); setNewName(""); setNewDesc("");
      setNewOrg(null); void load();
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

  const columns: ColumnsType<ProjectRow> = [
    { title: "名称", dataIndex: "name", render: (v: string, r) => (
      <Typography.Link data-testid={`proj-open-${r.id}`} onClick={() => nav(`/projects/${r.id}/home`)}>{v}</Typography.Link>
    ) },
    { title: "描述", dataIndex: "description", width: 220, ellipsis: true,
      render: (v: string | null) => v ?? NO_DATA },
    { title: "成员数", dataIndex: "member_count", width: 88, align: "right",
      render: (v: number | null) => fmtCount(v) },
    { title: "创建人", dataIndex: "created_by_name", width: 110,
      render: (v: string | null) => v ?? NO_DATA },
    { title: "我的角色", dataIndex: "my_role", width: 104,
      render: (v: string | null) => (v ? (ROLE_NAMES[v] ?? v) : NO_DATA) },
    { title: "状态", dataIndex: "archived", width: 84,
      render: (v: boolean) => (v ? <Tag data-testid="proj-archived-tag">已归档</Tag> : <Typography.Text type="secondary">正常</Typography.Text>) },
    { title: "操作", key: "ops", width: 110, render: (_v, r) => {
      const pats = patternsForProject(r, isSysAdmin);
      const canUpdate = can(pats, "project:update");
      const canDelete = can(pats, "project:delete");
      const items = [
        ...(canUpdate ? [{ key: "rename", label: "重命名", testId: `proj-rename-${r.id}`,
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

  return (
    <div data-testid="page-projects" className="tp-fill-stack">
      <PageHead title="项目列表"
        desc="跨项目管理：归档 = 只读开关，回收站 = 软删可恢复；列表按创建时间倒序，一次取一页，所以页脚写「已取到 N 条」而不是「共 N 条」。" />
      <div className="tp-fill tp-fill-body">
        <ListPanel
          toolbar={(
            <>
            <FilterBar
              actions={(
                <div style={{ display: "flex", gap: "var(--tp-gap-sm)" }}>
                  <Button icon={<RestOutlined />} data-testid="projects-recycle-btn" onClick={() => setRecycleOpen(true)}>回收站</Button>
                  <Button type="primary" icon={<PlusOutlined />} data-testid="projects-create-btn" onClick={() => setCreateOpen(true)}>新建项目</Button>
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
            testId="projects-table" rowKey="id" loading={loading} columns={columns}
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
      </ModalShell>

      <ModalShell size="sm" open={renameTarget != null} title={`重命名「${renameTarget?.name ?? ""}」`}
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
