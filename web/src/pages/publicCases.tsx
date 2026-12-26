// 跨项目公共用例库（D294）：库列表 + 详情抽屉（快照条目 / 加入 / 授权 / 复制）。
// 只读不是「按钮灰掉」，而是压根不画写入口；后端仍以 perm + 归属项目双重把关。
import { useCallback, useEffect, useRef, useState } from "react";
import {
  Alert, Button, Card, Checkbox, Input, Modal, Popover, Select, Space,
  Table, Tag, Tooltip, Typography, message,
} from "antd";
import { DeleteOutlined, FileTextOutlined, PlusOutlined, ReloadOutlined, SettingOutlined } from "../ui/icons";
import ModalShell from "../ui/ModalShell";
import EditorField from "../ui/EditorField";
import { CASE_STATUS_OPTIONS, caseStatusLabel } from "../api/functional";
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
import type { RowActionItem, RowOperatorItem } from "../ui/RowActions";
import { FilterBar } from "../ui/Toolbar";
import { ApiErr, get } from "../api/client";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import {
  VISIBILITY_LABELS, publicCaseApi,
  type FunctionalCasePick, type ItemRow, type ItemUpdateBody, type LibraryDetail, type LibraryRow,
  type PublicCaseStep,
} from "../api/publiccase";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import { useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, checkedKeys, hiddenFromChecked, columnsScrollX } from "../shared/listFilters";
import type { ColumnChoice } from "../shared/listFilters";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import { SELECT_COL_WIDTH } from "../ui/useRowSelect";

const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };
const VIS_COLOR: Record<string, string> = { public: "blue", restricted: "orange" };
// 对位 MeterSphere 列表操作列形态（容器列表固定右 150）。
const LIB_OPS_WIDTH = 150;

const COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "库名称" },
  { key: "visibility", label: "可见范围" },
  { key: "item_count", label: "条目数" },
  // D858：创建人 / 更新时间是 P2 快照字段，默认收进列设置（可勾回）；首屏只留 4 个真列。
  // defaultHidden 必须同时写在 COL_CHOICES 与下方列定义上：面板按 choices 算勾选，
  // applyColumnPrefs 按列对象过滤。两处不同步会出现「面板勾着但表里没有」。
  { key: "created_by", label: "创建人", defaultHidden: true },
  { key: "updated_at", label: "更新时间", defaultHidden: true },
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
  // 就地编辑弹窗（缺口④）：editing 非 null 时打开，表单字段从被编辑行预填。
  const [editing, setEditing] = useState<ItemRow | null>(null);
  // D1064：只读查看弹窗（MS PublicTestCaseShow 的只读抽屉）：viewing 非 null 时打开。
  const [viewing, setViewing] = useState<ItemRow | null>(null);
  const [edName, setEdName] = useState("");
  const [edPriority, setEdPriority] = useState("P2");
  const [edStatus, setEdStatus] = useState("prepare");
  const [edDesc, setEdDesc] = useState("");
  const [edPre, setEdPre] = useState("");
  const [edSteps, setEdSteps] = useState<PublicCaseStep[]>([]);
  const [edRemark, setEdRemark] = useState("");
  const [edTags, setEdTags] = useState<string[]>([]);
  const [edBusy, setEdBusy] = useState(false);
  const [edErr, setEdErr] = useState<string | null>(null);
  const canAdd = can(perms, "publiccase:item:add");
  const canGrant = can(perms, "publiccase:library:grant");
  const canCopy = can(perms, "publiccase:item:copy");
  const canUpdate = can(perms, "publiccase:item:update");
  const canDeleteItem = can(perms, "publiccase:item:delete");
  // 就地编辑 / 从库移除只对库归属项目成员开放（detail.can_write）；public 库对别人也只读。
  const canWrite = detail?.can_write === true;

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

  /** 打开就地编辑弹窗：从被编辑行预填全部字段（缺口④）。 */
  function openEdit(item: ItemRow): void {
    setEditing(item);
    setEdName(item.case_name);
    setEdPriority(item.priority);
    setEdStatus(item.case_status);
    setEdDesc(item.description ?? "");
    setEdPre(item.precondition ?? "");
    setEdSteps(item.steps);
    setEdRemark(item.remark ?? "");
    setEdTags(item.tags);
    setEdErr(null);
  }

  /** 保存就地编辑：全字段提交（快照可改内容列；来源追踪列后端拒改）。
   *  三态哨兵：描述/前置/备注用 *_set 区分「没传」与「清空」；steps/tags 给空数组 = 清空。 */
  async function saveEdit(): Promise<void> {
    if (!editing) return;
    if (!edName.trim()) { message.warning("用例名称必填"); return; }
    setEdBusy(true); setEdErr(null);
    const body: ItemUpdateBody = {
      project_id: projectId,
      case_name: edName.trim(),
      priority: edPriority,
      case_status: edStatus,
      description: edDesc, description_set: true,
      precondition: edPre, precondition_set: true,
      steps: edSteps,
      remark: edRemark, remark_set: true,
      tags: edTags,
    };
    try {
      await publicCaseApi.updateItem(editing.id, body);
      message.success("条目已更新");
      setEditing(null);
      await reload();
      onChanged();
    } catch (e) { setEdErr(errText(e)); } finally { setEdBusy(false); }
  }

  /** 从库移除一条快照（缺口④）：危险动作，先确认；已复制到项目的用例不受影响。 */
  function removeItem(item: ItemRow): void {
    Modal.confirm({
      title: `从库移除「${item.case_name}」？`,
      content: "只删这条库快照，不可恢复；已复制到各项目的用例不受影响。",
      okText: "移除", cancelText: "取消", okButtonProps: { danger: true },
      async onOk() {
        try {
          await publicCaseApi.deleteItem(item.id, projectId);
          message.success("已从库移除");
          await reload();
          onChanged();
        } catch (e) { setError(errText(e)); }
      },
    });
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

  /** 批量从库移除（缺口④）：逐条串行调用并逐条记账（同 batchCopy 口径）。
   *  危险动作先过确认；已复制到各项目的用例不受影响。 */
  function batchRemove(): void {
    const targets = items.filter((r) => selItems.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      title: `从库移除所选 ${targets.length} 条快照？`,
      content: "只删这些库快照，不可恢复；已复制到各项目的用例不受影响。",
      okText: "移除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (r) => publicCaseApi.deleteItem(r.id, projectId).then(() => undefined),
            (r) => r.id, (r) => r.case_name);
          announceBatch(res, "已从库移除");
          selItems.clear();
          onChanged();
        } finally { setBatchBusy(false); }
      },
    });
  }

  // 列提到变量：批量条「导出所选」要用同一套列（表头文案与导出内容同源）。
  const itemCols: ColumnsType<ItemRow> = [
    // D1064：用例名称做只读查看入口（MS PublicTestCaseList 的「预览」el-link / operators
    // 首项 commons.view → PublicTestCaseShow 只读抽屉）。不放操作列：170px 内宽 147px、
    // 两枚文字按钮 + ⋯ 已占满，第三枚会挤出去（实测）。
    { title: "用例名称", dataIndex: "case_name", key: "case_name", width: 200,
      render: (v: string, r) => (
        <Typography.Link data-testid={"pc-view-" + r.id} title={v}
          onClick={() => setViewing(r)}>
          {v}
        </Typography.Link>
      ) },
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
      title: "操作", key: "op", width: 170,
      // 对位 MeterSphere PublicTestCaseList（operator-width 170px）：文字按钮形态。
      // D1064：操作列只有 170px（内宽约 147px），实测两枚文字按钮 + ⋯ 已占满 147px，
      // 第三枚文字按钮放不下——所以「查看」做成用例名称链接（见 name 列 render）。
      // 复制与编辑是行内文字按钮；移除（危险动作）仍收在 ⋯ 菜单里。
      // 无任何动作的行画「—」，不摆禁用按钮（读侧查看走名称链接，不受此门影响）。
      render: (_, r) => {
        const writeable = canWrite && (canUpdate || canDeleteItem);
        if (!canCopy && !writeable) return <Typography.Text type="secondary">—</Typography.Text>;
        const ops: RowOperatorItem[] = [
          ...(canCopy ? [{
            key: "copy", label: "复制", icon: null, variant: "text" as const,
            testId: "pc-copy-" + r.id, onClick: () => void copyItem(r),
          }] : []),
          ...(canUpdate && canWrite ? [{
            key: "edit", label: "编辑", icon: null, variant: "text" as const,
            testId: "pc-edit-" + r.id, onClick: () => openEdit(r),
          }] : []),
        ];
        const items: RowActionItem[] = canDeleteItem && canWrite ? [{
          key: "remove", label: "从库移除", danger: true,
          testId: "pc-remove-" + r.id, onClick: () => removeItem(r),
        }] : [];
        return (
          <RowActions
            testId={"pc-item-ops-" + r.id}
            operators={ops}
            items={items}
          />
        );
      },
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
          {/* 抽屉内表的批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：有复制位时菜单是
              「复制到当前项目」；缺口④后又给归属项目成员（canWrite && canDeleteItem）加了
              「从库移除」（danger 置底）。两者都没有的人只看到「导出所选」。 */}
          <AdminTable<ItemRow>
            rowKey="id"
            loading={busy}
            dataSource={items}
            pagination={false}
            batchMenu={rowSelBatch(selItems.bulk, (() => {
              const opts = [] as { key: string; label: string; testId: string; onClick: () => void; danger?: boolean }[];
              if (canCopy) opts.push({ key: "copy", label: "复制到当前项目", testId: "public-case-item-batch-copy", onClick: () => void batchCopy() });
              if (canWrite && canDeleteItem) opts.push({ key: "remove", label: "从库移除", testId: "public-case-item-batch-remove", danger: true, onClick: batchRemove });
              if (opts.length > 0) return opts;
              return [{
                key: "export", label: "导出所选", testId: "public-case-item-batch-export",
                onClick: () => exportRowsCsv(items.filter((r) => selItems.selected.includes(r.id)), itemCols, "公共库条目"),
              }];
            })(), "public-case-item-batch-bar", batchBusy)}
            rowSelection={selItems.rowSelection}
            locale={{ emptyText: (
              <EmptyState title={detail?.can_write && canAdd
                ? "库里还没有条目，用上方「加入库」挑一条当前项目的功能用例"
                : "库里还没有条目"} />
            ) }}
            columns={itemCols}
          />
          {/* 就地编辑弹窗（缺口④）：改的是库快照，来源追踪列（source_project_id /
              source_case_id / added_by）只读展示——快照的出处是事实，不给改。 */}
          <ModalShell
            open={editing !== null}
            title={editing ? "编辑库快照：" + editing.case_name : "编辑库快照"}
            size="lg"
            onCancel={() => setEditing(null)}
            footer={(
              <Space>
                <Button onClick={() => setEditing(null)}>取消</Button>
                <Button type="primary" data-testid="pc-edit-save" loading={edBusy} onClick={() => void saveEdit()}>
                  保存
                </Button>
              </Space>
            )}
          >
            {editing && (
              <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                {edErr && <Alert type="error" showIcon data-testid="pc-edit-error" message={edErr} />}
                <EditorField label="用例名称" required>
                  <Input data-testid="pc-edit-name" maxLength={255} value={edName}
                    placeholder="一句话说清要验证什么" onChange={(e) => setEdName(e.target.value)} />
                </EditorField>
                <Space size={12} wrap style={{ gap: 12 }}>
                  <EditorField label="优先级" required>
                    <Select data-testid="pc-edit-priority" style={{ width: 160 }} value={edPriority}
                      onChange={setEdPriority}
                      options={["P0", "P1", "P2", "P3"].map((v) => ({ value: v, label: v }))} />
                  </EditorField>
                  <EditorField label="用例状态" required>
                    <Select data-testid="pc-edit-status" style={{ width: 160 }} value={edStatus}
                      onChange={setEdStatus} options={CASE_STATUS_OPTIONS} />
                  </EditorField>
                </Space>
                <EditorField label="描述" hint="留空并保存 = 清空描述">
                  <Input.TextArea data-testid="pc-edit-desc" rows={3} value={edDesc}
                    onChange={(e) => setEdDesc(e.target.value)} />
                </EditorField>
                <EditorField label="前置条件">
                  <Input.TextArea data-testid="pc-edit-pre" rows={2} value={edPre}
                    onChange={(e) => setEdPre(e.target.value)} />
                </EditorField>
                <EditorField label="步骤" hint="每行一步；两列都空的行保存时会被跳过">
                  {edSteps.map((s, i) => (
                    <Space key={i} align="start" style={{ display: "flex", marginBottom: 6 }}>
                      <Input data-testid={"pc-edit-step-desc-" + i} style={{ width: 300 }} value={s.desc}
                        placeholder="这一步做了什么"
                        onChange={(e) => setEdSteps((xs) => xs.map((x, j) => (j === i ? { ...x, desc: e.target.value } : x)))} />
                      <Input data-testid={"pc-edit-step-exp-" + i} style={{ width: 300 }} value={s.expected}
                        placeholder="应该看到什么"
                        onChange={(e) => setEdSteps((xs) => xs.map((x, j) => (j === i ? { ...x, expected: e.target.value } : x)))} />
                      <Button type="text" danger data-testid={"pc-edit-step-del-" + i}
                        onClick={() => setEdSteps((xs) => xs.filter((_, j) => j !== i))}>删</Button>
                    </Space>
                  ))}
                  <Button type="dashed" block data-testid="pc-edit-step-add"
                    onClick={() => setEdSteps((xs) => [...xs, { desc: "", expected: "" }])}>
                    添加步骤
                  </Button>
                </EditorField>
                <EditorField label="备注" hint="只给组内看，不影响执行判定">
                  <Input.TextArea data-testid="pc-edit-remark" rows={2} value={edRemark}
                    onChange={(e) => setEdRemark(e.target.value)} />
                </EditorField>
                <EditorField label="标签">
                  <Select mode="tags" data-testid="pc-edit-tags" style={{ width: "100%" }} value={edTags}
                    placeholder="回车或逗号分隔" tokenSeparators={[",", "，"]}
                    onChange={(v: string[]) => setEdTags(v)} />
                </EditorField>
                <EditorField label="来源追踪（只读）" hint="快照从哪来是事实，不在这里改">
                  <Typography.Text type="secondary" data-testid="pc-edit-source">
                    {editing.source_project_id} / {editing.source_case_id.slice(0, 8)}
                    {editing.added_by_name ? " · 加入人 " + editing.added_by_name : ""}
                  </Typography.Text>
                </EditorField>
              </div>
            )}
          </ModalShell>
          {/* D1064：只读查看快照（对位 MS PublicTestCaseShow 只读抽屉 + 列表「预览」链接）。
              入口在各行「用例名称」链接上（操作列 170px 装不下第三枚文字按钮，实测）。
              这里不渲染任何 input/textarea，也不发请求；读侧动作，无写权限也能开。 */}
          <ModalShell
            open={viewing !== null}
            title={viewing ? "查看库快照：" + viewing.case_name : "查看库快照"}
            size="lg"
            centered
            destroyOnHidden
            data-testid="pc-view-modal"
            onCancel={() => setViewing(null)}
            footer={<Button data-testid="pc-view-close" onClick={() => setViewing(null)}>关闭</Button>}
          >
            {viewing && (
              <div data-testid="pc-view-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
                <Typography.Text type="secondary">
                  这是在加入库时留下的快照：源用例之后改过也不会同步到这里。
                </Typography.Text>
                <EditorField label="用例名称">
                  <Typography.Text data-testid="pc-view-name">{viewing.case_name}</Typography.Text>
                </EditorField>
                <Space size={24} wrap>
                  <EditorField label="优先级">
                    <Tag color={PRIO_COLOR[viewing.priority] ?? "default"} data-testid="pc-view-priority">
                      {viewing.priority}
                    </Tag>
                  </EditorField>
                  <EditorField label="用例状态">
                    <Typography.Text data-testid="pc-view-status">
                      {caseStatusLabel(viewing.case_status)}
                    </Typography.Text>
                  </EditorField>
                  <EditorField label="标签">
                    {(viewing.tags ?? []).length > 0 ? (
                      <Space size={4} wrap data-testid="pc-view-tags">
                        {(viewing.tags ?? []).map((t) => <Tag key={t}>{t}</Tag>)}
                      </Space>
                    ) : (
                      <Typography.Text type="secondary" data-testid="pc-view-tags">—</Typography.Text>
                    )}
                  </EditorField>
                </Space>
                <EditorField label="描述">
                  {viewing.description
                    ? <Typography.Text data-testid="pc-view-desc">{viewing.description}</Typography.Text>
                    : <Typography.Text type="secondary" data-testid="pc-view-desc">—</Typography.Text>}
                </EditorField>
                <EditorField label="前置条件">
                  {viewing.precondition
                    ? <Typography.Text data-testid="pc-view-pre">{viewing.precondition}</Typography.Text>
                    : <Typography.Text type="secondary" data-testid="pc-view-pre">—</Typography.Text>}
                </EditorField>
                <EditorField label="步骤">
                  {(viewing.steps ?? []).length === 0 ? (
                    <Typography.Text type="secondary" data-testid="pc-view-steps-empty">
                      这条快照没有步骤
                    </Typography.Text>
                  ) : (
                    <Table<PublicCaseStep & { key: string }>
                      size="small" pagination={false} rowKey="key"
                      className="tp-step-table" data-testid="pc-view-steps"
                      dataSource={viewing.steps.map((s, i) => ({ ...s, key: String(i) }))}
                      columns={[
                        { title: "序号", width: 56,
                          render: (_: unknown, __: PublicCaseStep, i: number) => i + 1 },
                        { title: "步骤描述", width: 300,
                          render: (_: unknown, r: PublicCaseStep, i: number) => (
                            <span data-testid={"pc-view-step-desc-" + i}>{r.desc || "—"}</span>
                          ) },
                        { title: "预期结果",
                          render: (_: unknown, r: PublicCaseStep, i: number) => (
                            <span data-testid={"pc-view-step-exp-" + i}>{r.expected || "—"}</span>
                          ) },
                      ]}
                    />
                  )}
                </EditorField>
                <EditorField label="备注">
                  {viewing.remark
                    ? <Typography.Text data-testid="pc-view-remark">{viewing.remark}</Typography.Text>
                    : <Typography.Text type="secondary" data-testid="pc-view-remark">—</Typography.Text>}
                </EditorField>
                <EditorField label="来源追踪（只读）">
                  <Typography.Text type="secondary" data-testid="pc-view-source">
                    {viewing.source_project_id} / {viewing.source_case_id.slice(0, 8)}
                    {viewing.added_by_name ? " · 加入人 " + viewing.added_by_name : ""}
                    {" · 加入时间 " + (fmtTime(viewing.created_at, { seconds: false }) ?? "—")}
                  </Typography.Text>
                </EditorField>
              </div>
            )}
          </ModalShell>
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
  // D858 窄档两级收列（同 D854/D855 先例）：≤1439 先让位「条目数」，≤1200 再让位「可见范围」。
  // 让位只作用于「当前屏画哪些列」，不写偏好；宽屏回来列仍按用户列设置原样显示。
  const narrowCols = useNarrowColumns();
  const narrowLayout = useNarrowLayout();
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
  // AntD 列类型没有 defaultHidden（AdminTableProps 的列类型交集才有）：按 D854 projectVersions
  // 先例在列类型上并上可选 defaultHidden，标纯 ColumnsType 会 TS2353。
  const cols: Array<ColumnsType<LibraryRow>[number] & { defaultHidden?: boolean }> = [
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
      defaultHidden: true,
      render: (v: string | null) => v ?? "—" },
    { title: "更新时间", dataIndex: "updated_at", key: "updated_at", width: 170,
      defaultHidden: true,
      render: (v: string | null) => fmtTime(v, { seconds: false }) ?? "—" },
    // 对位 MeterSphere 列表操作列形态：详情（primary）与删除（danger，仅库归属方）为圆形图标。
    { title: "操作", key: "ops", width: LIB_OPS_WIDTH, fixed: "right",
      render: (_, r) => {
        const ops: RowOperatorItem[] = [
          {
            key: "detail", label: "详情", icon: <FileTextOutlined />, tone: "primary" as const,
            testId: "pc-detail-" + r.id, onClick: () => setDetailId(r.id),
          },
          ...(r.can_write && canDelete ? [{
            key: "del", label: "删除", icon: <DeleteOutlined />, tone: "danger" as const,
            testId: "pc-delete-" + r.id, onClick: () => confirmDelete(r),
          }] : []),
        ];
        return <RowActions testId="publicCases-row-actions" operators={ops} />;
    } },
  ];
  // D858：真浏览器实测（web/.tmp/track/measure-pc.mjs，四档×侧栏两态）改前 1024 展开
  //   .ant-table-content scrollWidth 890 / clientWidth 830，横向溢 60（1440/1280/1152 六格不溢）。
  //   默认列 = 勾选 72 + 库名称 220 + 可见范围 140 + 条目数 90 + 操作 150 = 672（创建人 120 / 更新时间 170 默认收）。
  //   ≤1439 收「条目数」90 ⇒ 582；≤1200 再收「可见范围」140 ⇒ 442，1024 展开 830 才装得下。
  //   收列发生在 applyColumnPrefs 之前：只是当前屏让位，用户勾选一件不动（同 D854/D855）。
  const hiddenByWidth = new Set<string>();
  if (narrowCols) hiddenByWidth.add("item_count");
  if (narrowLayout) hiddenByWidth.add("visibility");
  const baseCols = hiddenByWidth.size ? cols.filter((c) => !hiddenByWidth.has(String(c.key))) : cols;
  const shownCols = applyColumnPrefs(baseCols, colPref);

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
              value={checkedKeys(COL_CHOICES, colPref)}
              options={COL_CHOICES.map((c) => ({ value: c.key, label: c.label }))}
              onChange={(keys) => {
                setColPref(hiddenFromChecked(COL_CHOICES, keys.map(String)));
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
            onClick: () => exportRowsCsv(selectedRows, shownCols, "公共用例库"),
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
        columns={shownCols}
        // D858：scroll.x 现算（勾选列 72 + 可见列声明宽），不许写死数字（scrollX.contract 门）。
        scroll={{ x: columnsScrollX(shownCols, SELECT_COL_WIDTH, 0) }}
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
