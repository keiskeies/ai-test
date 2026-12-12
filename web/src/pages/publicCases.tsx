// 跨项目公共用例库（D294）：库列表 + 详情抽屉（快照条目 / 加入 / 授权 / 复制）。
// 只读不是「按钮灰掉」，而是压根不画写入口；后端仍以 perm + 归属项目双重把关。
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert, Button, Card, Checkbox, Input, Modal, Popover, Select, Space,
  Tag, Tooltip, Typography, message,
} from "antd";
import { CopyOutlined, PlusOutlined, ReloadOutlined, SettingOutlined } from "../ui/icons";
import type { ColumnsType } from "antd/es/table";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import DrawerShell from "../ui/DrawerShell";
import AdminTable from "../ui/AdminTable";
import ListPanel from "../ui/ListPanel";
import { rowSelBatch } from "../ui/batchMenu";
import { useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import StateView from "../ui/StateView";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import { FilterBar } from "../ui/Toolbar";
import { ApiErr, get } from "../api/client";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import {
  VISIBILITY_LABELS, publicCaseApi,
  type FunctionalCasePick, type ItemRow, type LibraryDetail, type LibraryRow,
} from "../api/publiccase";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs } from "../shared/listFilters";
import type { ColumnChoice } from "../shared/listFilters";

const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };
const VIS_COLOR: Record<string, string> = { public: "blue", restricted: "orange" };

const COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "库名称" },
  { key: "visibility", label: "可见范围" },
  { key: "item_count", label: "条目数" },
  { key: "created_by", label: "创建人" },
  { key: "updated_at", label: "更新时间" },
];

type ProjectPick = { id: string; name: string };

function errText(e: unknown): string {
  return e instanceof ApiErr ? e.message : "操作失败，请稍后重试";
}

// ── 详情抽屉：条目 + 加入 + 授权 + 复制 ──────────────────────────────────
function LibraryDrawer({ libraryId, projectId, perms, onClose, onChanged }: {
  libraryId: string;
  projectId: string;
  perms: string[];
  onClose: () => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<LibraryDetail | null>(null);
  const [items, setItems] = useState<ItemRow[]>([]);
  const [cases, setCases] = useState<FunctionalCasePick[]>([]);
  const [projects, setProjects] = useState<ProjectPick[]>([]);
  const [sourceId, setSourceId] = useState<string | undefined>();
  const [grantIds, setGrantIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const canAdd = can(perms, "publiccase:item:add");
  const canGrant = can(perms, "publiccase:library:grant");
  const canCopy = can(perms, "publiccase:item:copy");

  const reload = useCallback(async () => {
    setError(null);
    try {
      const [d, r] = await Promise.all([
        publicCaseApi.library(libraryId, projectId),
        publicCaseApi.listItems({ project_id: projectId, library_id: libraryId, current: 1, size: 200 }),
      ]);
      setDetail(d);
      setItems(r.items);
      setGrantIds(d.granted_project_ids);
    } catch (e) {
      setDetail(null);
      setError(errText(e));
    }
  }, [libraryId, projectId]);

  useEffect(() => {
    void reload();
    // 候选源与授权名单只有真正有写/授权位时才拉，不给只读用户制造无谓的 403 噪声。
    if (canAdd) {
      void publicCaseApi.projectCases(projectId).then((r) => setCases(r.items)).catch(() => setCases([]));
    }
    if (canGrant) {
      void get<{ items: ProjectPick[] }>("/projects?size=200", { silent: true })
        .then((r) => setProjects(r.items)).catch(() => setProjects([]));
    }
  }, [reload, canAdd, canGrant, projectId]);

  async function addItem(): Promise<void> {
    if (!sourceId) { message.warning("请先选一条当前项目的功能用例"); return; }
    setBusy(true); setError(null);
    try {
      await publicCaseApi.addItem(libraryId, { project_id: projectId, library_id: libraryId, case_id: sourceId });
      message.success("已把用例快照加入公共库");
      setSourceId(undefined);
      await reload();
      onChanged();
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }

  async function saveGrant(): Promise<void> {
    setBusy(true); setError(null);
    try {
      await publicCaseApi.grant(libraryId, { project_id: projectId, library_id: libraryId, project_ids: grantIds });
      message.success("授权项目已保存");
      await reload();
      onChanged();
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }

  async function copyItem(item: ItemRow): Promise<void> {
    setBusy(true); setError(null);
    try {
      const out = await publicCaseApi.copyItem(item.id, { project_id: projectId, item_id: item.id });
      message.success(`「${out.name}」已复制到当前项目（编号 ${out.num}）`);
    } catch (e) { setError(errText(e)); } finally { setBusy(false); }
  }

  // 抽屉里这张表也带勾选列（与列表页同一个 hook）。勾选范围是「库内快照」，
  // 换库（libraryId 变）就清空——跨库残留的勾选会让批量条上的条数对不上眼前这张表。
  const selItems = useRowSelect<ItemRow>({
    rows: items, getId: (r) => r.id, testIdPrefix: "public-case-item", resetKey: libraryId,
  });
  const [batchBusy, setBatchBusy] = useState(false);

  /** 批量复制：行级动作只有「复制到当前项目」这一条真接口，逐条串行调用并逐条记账。
   *  这里直接调 api 而不复用 copyItem（它自己弹 success、自己翻 busy），否则 N 条就是
   *  N 条 toast。 */
  async function batchCopy(): Promise<void> {
    const targets = items.filter((r) => selItems.selected.includes(r.id));
    if (!targets.length) return;
    setBatchBusy(true);
    try {
      const res = await runEach(targets,
        (r) => publicCaseApi.copyItem(r.id, { project_id: projectId, item_id: r.id }).then(() => undefined),
        (r) => r.id, (r) => r.case_name);
      announceBatch(res, "已复制到当前项目");
      selItems.clear();
      onChanged();
    } finally { setBatchBusy(false); }
  }

  // 列提到变量：批量条「导出所选」要用同一套列（表头文案与导出内容同源）。
  const itemCols: ColumnsType<ItemRow> = [
    { title: "用例名称", dataIndex: "case_name", key: "case_name", width: 200 },
    { title: "优先级", dataIndex: "priority", key: "priority", width: 80,
      render: (v: string) => <Tag color={PRIO_COLOR[v] ?? "default"}>{v}</Tag> },
    { title: "来源项目", dataIndex: "source_project_id", key: "source", width: 180,
      render: (v: string, r) => (
        <Typography.Text type="secondary" data-testid={"pc-source-" + r.id}>
          {v} / {r.source_case_id.slice(0, 8)}
        </Typography.Text>) },
    { title: "加入人", dataIndex: "added_by_name", key: "added_by", width: 100,
      render: (v: string | null) => v ?? "—" },
    { title: "加入时间", dataIndex: "created_at", key: "created_at", width: 160,
      render: (v: string | null) => fmtTime(v, { seconds: false }) ?? "—" },
    {
      title: "操作", key: "op", width: 140,
      render: (_, r) => canCopy ? (
        <Button
          size="small"
          icon={<CopyOutlined />}
          data-testid={"pc-copy-" + r.id}
          loading={busy}
          onClick={() => void copyItem(r)}
        >复制到当前项目</Button>
      ) : <Typography.Text type="secondary">—</Typography.Text>,
    },
  ];

  return (
    <DrawerShell
      title={detail ? detail.name : "公共用例库详情"}
      open
      onClose={onClose}
      destroyOnHidden
      data-testid="pc-drawer"
    >
      {error && (
        <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="pc-action-error"
          message="操作未完成" description={error} />
      )}
      {/* D427 豁免：这是抽屉里「详情还没到货」的加载占位，不是空数据空态——口径句
          「库详情加载中」说的就是还在读，加载完成前后这里换成真实内容或错误条。 */}
      {!detail && !error ? <StateView title="库详情加载中" /> : (
        <>
          {detail && (
            <Space size={8} wrap style={{ marginBottom: 16 }}>
              <Tag color={VIS_COLOR[detail.visibility] ?? "default"} data-testid="pc-drawer-vis">
                {VISIBILITY_LABELS[detail.visibility] ?? detail.visibility}
              </Tag>
              <Typography.Text type="secondary" data-testid="pc-drawer-count">
                共 {items.length} 条快照
              </Typography.Text>
            </Space>
          )}
          {detail && detail.can_write && canAdd && (
            <Card size="small" title="从当前项目功能用例加入" style={{ marginBottom: 16 }}>
              <Space wrap>
                <Select
                  showSearch
                  allowClear
                  style={{ width: 360 }}
                  placeholder="选一条当前项目的功能用例"
                  data-testid="pc-source-select"
                  value={sourceId}
                  onChange={setSourceId}
                  options={cases.map((c) => ({ value: c.id, label: `${c.num} ${c.name}` }))}
                />
                <Button type="primary" data-testid="pc-add" loading={busy} onClick={() => void addItem()}>
                  加入库
                </Button>
              </Space>
            </Card>
          )}
          {detail && detail.can_grant && canGrant && (
            <Card size="small" title="授权项目（restricted 库可读名单）" style={{ marginBottom: 16 }}>
              <Space wrap>
                <Select
                  mode="multiple"
                  allowClear
                  style={{ width: 440 }}
                  placeholder="选择可读取本库的项目"
                  data-testid="pc-grant-select"
                  value={grantIds}
                  onChange={setGrantIds}
                  options={projects.map((p) => ({ value: p.id, label: p.name }))}
                />
                <Button data-testid="pc-grant-save" loading={busy} onClick={() => void saveGrant()}>
                  保存授权
                </Button>
              </Space>
            </Card>
          )}
          {/* 抽屉内表的批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：行级动作只有「复制到当前项目」
              （publiccase:item:copy），没有删除条目接口；没复制位的人只看到「导出所选」。 */}
          <AdminTable<ItemRow>
            rowKey="id"
            loading={busy}
            dataSource={items}
            pagination={false}
            batchMenu={rowSelBatch(selItems.bulk, canCopy
              ? [{ key: "copy", label: "复制到当前项目", testId: "public-case-item-batch-copy", onClick: () => void batchCopy() }]
              : [{
                key: "export", label: "导出所选", testId: "public-case-item-batch-export",
                onClick: () => exportRowsCsv(items.filter((r) => selItems.selected.includes(r.id)), itemCols, "公共库条目"),
              }], "public-case-item-batch-bar", batchBusy)}
            rowSelection={selItems.rowSelection}
            locale={{ emptyText: (
              <EmptyState title={detail?.can_write && canAdd
                ? "库里还没有条目，用上方「加入库」挑一条当前项目的功能用例"
                : "库里还没有条目"} />
            ) }}
            columns={itemCols}
          />
        </>
      )}
    </DrawerShell>
  );
}

function LibraryList() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "publiccase:library:create");
  const canDelete = can(perms, "publiccase:library:delete");

  const [rows, setRows] = useState<LibraryRow[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [keywordDraft, setKeywordDraft] = useState("");
  const [keyword, setKeyword] = useState("");
  const [current, setCurrent] = useState(1);
  const [size, setSize] = useState(20);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newVis, setNewVis] = useState<"public" | "restricted">("public");
  const [createBusy, setCreateBusy] = useState(false);
  const [createErr, setCreateErr] = useState<string | null>(null);
  const [colPref, setColPref] = useColumnPrefs("public_case_library",
    COL_CHOICES.map((c) => c.key));
  // 勾选列全站统一（2026-12-11）：关键词是唯一筛选轴（变一个就清空勾选）；页码不是筛选，
  // 所以 resetKey 不含 current——切页不清勾选。
  const sel = useRowSelect<LibraryRow>({
    rows, getId: (r) => r.id, testIdPrefix: "public-case", resetKey: keyword,
  });
  const [batchBusy, setBatchBusy] = useState(false);
  // 库列表是页码分页：勾选跨页保留，但 rows 只有当前页；把见过的行按 id 记下来，
  // 批量删除的条数与「导出所选」的内容才不会漏掉前几页勾上的行。
  const libSeen = useRef(new Map<string, LibraryRow>());
  useEffect(() => { for (const r of rows) libSeen.current.set(r.id, r); }, [rows]);

  const load = useCallback(async () => {
    setLoading(true); setError(null);
    try {
      const r = await publicCaseApi.listLibraries({ project_id: pid, keyword, current, size });
      setRows(r.items);
      setTotal(r.total);
    } catch (e) {
      setRows([]); setTotal(null); setError(errText(e));
    } finally { setLoading(false); }
  }, [pid, keyword, current, size]);
  useEffect(() => { void load(); }, [load]);

  async function createLibrary(): Promise<void> {
    if (!newName.trim()) { message.warning("库名称必填"); return; }
    setCreateBusy(true); setCreateErr(null);
    try {
      await publicCaseApi.createLibrary({
        project_id: pid, name: newName.trim(), description: newDesc.trim() || null, visibility: newVis,
      });
      setCreateOpen(false);
      setNewName(""); setNewDesc(""); setNewVis("public");
      message.success("公共用例库已创建");
      setCurrent(1);
      await load();
    } catch (e) { setCreateErr(errText(e)); } finally { setCreateBusy(false); }
  }

  async function deleteLibrary(row: LibraryRow): Promise<void> {
    setError(null);
    try {
      await publicCaseApi.deleteLibrary(row.id, pid);
      message.success(`已删除「${row.name}」`);
      await load();
    } catch (e) { setError(errText(e)); }
  }

  /** P0-7：单行删除此前点了就走，批量删除却有确认——同一个不可恢复的危险动作不许
   *  两套口径（点一下 ⋯→删除 就能毁掉一库，比勾选后删除更容易失手）。
   *  弹窗与 batchDelete 同用 Modal.confirm，后果句（content）与批量一字不差，
   *  okText/危险色也同源；只有主语不同：批量报条数，单行报库名。 */
  function confirmDelete(row: LibraryRow): void {
    Modal.confirm({
      centered: true,
      title: `删除公共用例库「${row.name}」？`,
      content: "库内快照条目与授权名单一并删除，不可恢复；已复制到各项目的用例不受影响。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: () => deleteLibrary(row),
    });
  }

  // 删除位是**按行**判的（can_write = 库所属项目成员）：选中行里只要有一条删不了，
  // 批量动作就退化成「导出所选」——不做把没权限的行静默跳过的假批量。
  const selectedRows = sel.selected
    .map((id) => libSeen.current.get(id))
    .filter((r): r is LibraryRow => r != null);
  const deletableAll = selectedRows.length > 0 && selectedRows.every((r) => r.can_write && canDelete);

  /** 批量删除：后端只有单行 DELETE /public-libraries/{id}，逐条串行并逐条记账；
   *  后端同事务清掉条目与授权（publiccase/services.py:251-253），所以这里说清后果。 */
  function batchDelete(): void {
    if (!selectedRows.length) return;
    Modal.confirm({
      centered: true,
      title: `删除选中的 ${selectedRows.length} 个公共用例库？`,
      content: "库内快照条目与授权名单一并删除，不可恢复；已复制到各项目的用例不受影响。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(selectedRows,
            (r) => publicCaseApi.deleteLibrary(r.id, pid).then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已删除");
          sel.clear();
          await load();
        } finally { setBatchBusy(false); }
      },
    });
  }

  // 列提到变量：批量条「导出所选」要用同一套列（表头文案与导出内容同源）。
  const cols: ColumnsType<LibraryRow> = applyColumnPrefs([
    { title: "库名称", dataIndex: "name", key: "name", width: 220,
      render: (v: string, r) => (
        <Typography.Link data-testid={"pc-open-" + r.id} onClick={() => setDetailId(r.id)}>
          {v}
        </Typography.Link>) },
    { title: "可见范围", dataIndex: "visibility", key: "visibility", width: 140,
      render: (v: string, r) => (
        <Tag color={VIS_COLOR[v] ?? "default"} data-testid={"pc-vis-" + r.id}>
          {VISIBILITY_LABELS[v] ?? v}
        </Tag>) },
    { title: "条目数", dataIndex: "item_count", key: "item_count", width: 90,
      render: (v: number, r) => <span data-testid={"pc-count-" + r.id}>{v}</span> },
    { title: "创建人", dataIndex: "created_by_name", key: "created_by", width: 120,
      render: (v: string | null) => v ?? "—" },
    { title: "更新时间", dataIndex: "updated_at", key: "updated_at", width: 170,
      render: (v: string | null) => fmtTime(v, { seconds: false }) ?? "—" },
    // §3.1 两目标：详情直出，删除（只有本库归属方才给）收进 ⋯，危险项不再常驻行内。
    { title: "", key: "ops", width: 96, fixed: "right",
      render: (_, r) => (
        <RowActions testId="publicCases-row-actions"
          primary={{ label: "详情", testId: "pc-detail-" + r.id, onClick: () => setDetailId(r.id) }}
          items={(r.can_write && canDelete ? [{
            key: "del", label: "删除", danger: true, separatorBefore: true,
            testId: "pc-delete-" + r.id, onClick: () => confirmDelete(r),
          }] : [])} />
      ) },
  ], colPref);

  return (
    <div data-testid="page-public-cases" className="tp-fill tp-fill-body">
      {/* 与接口管理页同一套容器：一张面板卡（工具栏 + 表 + 卡底页码）。此前工具栏浮在
          页面底色上、页码又掉在卡外，一页三种容器。 */}
      <ListPanel toolbar={(<>
      {/* 一条线口径（同接口页 / ListToolbar 内部）：列设置是「看到什么」→ 左槽和关键词
          并列；右槽只留动作，次要动作只留图标 + Tooltip + aria-label，primary 恒最右。 */}
      <FilterBar actions={(
        <>
          <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
            onClick={() => void load()} /></Tooltip>
          {canCreate && (
            <Button type="primary" icon={<PlusOutlined />} data-testid="pc-new"
              onClick={() => { setCreateErr(null); setCreateOpen(true); }}>
              新建公共库
            </Button>
          )}
        </>
      )}>
        <Input.Search
          allowClear
          placeholder="库名称关键词"
          data-testid="pc-keyword"
          style={{ width: 220 }}
          value={keywordDraft}
          onChange={(e) => setKeywordDraft(e.target.value)}
          onSearch={(v) => { setKeyword(v.trim()); setCurrent(1); }}
        />
        <Popover trigger="click" title="列设置" content={(
          <div data-testid="pc-col-panel" style={{ width: 180 }}>
            <Checkbox.Group
              value={COL_CHOICES.filter((c) => !(colPref?.hidden ?? []).includes(c.key)).map((c) => c.key)}
              options={COL_CHOICES.map((c) => ({ value: c.key, label: c.label }))}
              onChange={(keys) => {
                const shown = keys.map(String);
                setColPref({
                  hidden: COL_CHOICES.map((c) => c.key).filter((k) => !shown.includes(k)),
                });
              }}
            />
          </div>
        )}>
          <Tooltip title="列设置"><Button icon={<SettingOutlined />} aria-label="列设置" data-testid="pc-cols" /></Tooltip>
        </Popover>
      </FilterBar>

      {error && (
        <Alert type="error" showIcon data-testid="pc-load-error" style={{ marginBottom: 12 }}
          message="公共用例库加载失败" description={error} />
      )}
      {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：行级动作是「删除库」
          （publiccase:library:delete 且得是库归属项目成员），所以批量版就是批量删除；
          没有删除位的人只看到「导出所选」。 */}
      </>)}>
      <AdminTable<LibraryRow>
        rowKey="id"
        loading={loading}
        dataSource={rows}
        pagination={false}
        batchMenu={rowSelBatch(sel.bulk, deletableAll
          ? [{ key: "delete", label: "批量删除", danger: true, testId: "public-case-batch-delete", onClick: batchDelete }]
          : [{
            key: "export", label: "导出所选", testId: "public-case-batch-export",
            onClick: () => exportRowsCsv(selectedRows, cols, "公共用例库"),
          }], "public-case-batch-bar", batchBusy)}
        rowSelection={sel.rowSelection}
        locale={{ emptyText: error ? (
          <EmptyState variant="error" title="公共用例库没取到" desc="以上方的失败提示为准。"
            primary={<Button size="small" onClick={() => void load()}>重试</Button>} />
        ) : (
          // D417（规范 §8）：空态自带主行动，「被筛空」与「真没有」分两句话。
          // 关键词是**已提交**值（onSearch 才写），输入框里的草稿不背锅（D47-b 口径）。
          // 抽屉里那张「加入库」卡片不在此列：它的出口就在同一个视图里、同一个谓词下渲染，
          // 指路是真的能走到——空态自带主行动针对的是「把手在工具栏、要用户自己去找」。
          <EmptyState variant={keyword.trim() ? "filtered" : "first"}
            title={keyword.trim() ? "当前关键词下没有公共用例库"
              : canCreate ? "还没有公共用例库" : "还没有公共用例库（你没有新建权限）"}
            primary={keyword.trim() ? (
              <Button size="small" data-testid="pc-empty-clear"
                onClick={() => { setKeywordDraft(""); setKeyword(""); setCurrent(1); }}>
                清除筛选
              </Button>
            ) : canCreate ? (
              <Button type="primary" icon={<PlusOutlined />} data-testid="pc-new-empty"
                onClick={() => { setCreateErr(null); setCreateOpen(true); }}>新建公共库</Button>
            ) : undefined} />
        ) }}
        columns={cols}
        cardFooter={(
          <div className="tp-cardfoot--center">
            <ListPager current={current} pageSize={size} total={total}
              onPage={setCurrent} onPageSize={(s) => { setSize(s); setCurrent(1); }} />
          </div>
        )}
      />
      </ListPanel>

      <Modal
        centered
        open={createOpen}
        title="新建公共用例库"
        onCancel={() => setCreateOpen(false)}
        onOk={() => void createLibrary()}
        okText="创建"
        cancelText="取消"
        confirmLoading={createBusy}
        okButtonProps={{ "data-testid": "pc-create-ok" }}
      >
        {createErr && (
          <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="pc-create-error"
            message="创建失败" description={createErr} />
        )}
        <div style={{ display: "grid", gap: 12, marginTop: 12 }}>
          <label>
            <span>库名称</span>
            <Input style={{ marginTop: 4 }} data-testid="pc-create-name"
              value={newName} onChange={(e) => setNewName(e.target.value)} />
          </label>
          <label>
            <span>描述</span>
            <Input.TextArea style={{ marginTop: 4 }} rows={3} data-testid="pc-create-desc"
              value={newDesc} onChange={(e) => setNewDesc(e.target.value)} />
          </label>
          <label>
            <span>可见范围</span>
            <Select style={{ marginTop: 4, width: "100%" }} data-testid="pc-create-vis"
              value={newVis} onChange={setNewVis}
              options={[
                { value: "public", label: VISIBILITY_LABELS.public },
                { value: "restricted", label: VISIBILITY_LABELS.restricted },
              ]}
            />
          </label>
        </div>
      </Modal>

      {detailId !== null && (
        <LibraryDrawer libraryId={detailId} projectId={pid} perms={perms}
          onClose={() => setDetailId(null)} onChanged={() => void load()} />
      )}
    </div>
  );
}

export default function PublicCasesPage() {
  const { project } = useAuth();
  return (
    <>
      <PageHead title="公共用例库" desc="跨项目复用用例快照：可见范围由库决定，写入只归库所属项目。" />
      <ProjectGate>{project ? <LibraryList /> : null}</ProjectGate>
    </>
  );
}
