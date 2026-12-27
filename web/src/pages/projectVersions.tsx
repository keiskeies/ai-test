// 项目版本管理（D295，对齐 MS「项目设置 → 版本管理」/ project_version）。
//
// 语义取自 MS 源码（取证见 docs 台账 D295 条）：
// - 版本三列：名称 / 状态（open 出现在下拉、closed 只留历史）/ 是否最新（每项目唯一）；
// - 「最新版」不是排序标记而是**默认值来源**：新建功能用例/场景/接口/性能用例时，
//   没指定版本就落到 latest（后端 core.versioning.default_version_id 按 open+latest 取）；
// - 删除有两条硬拦：最新版不能删（否则默认值没了落脚点）、仍被资产引用不能删
//   （后端 409 version_in_use + 五类计数；前端把计数摊开说清是谁占着，不做隐含级联）。
//
// 本页不画「版本」本身的内容（用例/场景），只做这层容器：那是各资产页的版本列。
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Button, Descriptions, Input, Modal, Select, Space, Switch, Table, Tag, Tooltip, Typography,
  message,
} from "antd";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import { BatchMenuProvider, rowSelBatch } from "../ui/batchMenu";
import { SELECT_COL_WIDTH, useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import type { ColumnsType } from "antd/es/table";
import { useAuth } from "../auth/store";
import ProjectScopePicker from "../components/ProjectScopePicker";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import {
  versionApi, type ProjectVersion, type VersionDeleteCheck, type VersionStatus, type VersionUsage,
} from "../api/version";
import { fmtTime } from "../shared/timefmt";
import { refreshVersionOptions } from "../shared/versionOptions";
import { ListPager } from "../shared/listPagination";
import ListPanel from "../ui/ListPanel";
import { FilterBar } from "../ui/Toolbar";
import { applyColumnPrefs, columnsScrollX, timeFromLocalInput, timeToLocalInput, type ColumnChoice } from "../shared/listFilters";
import ModalShell from "../ui/ModalShell";
import { ColumnSettingsPopover, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useNarrowLayout } from "../ui/useNarrowLayout";

const STATUS_META: Record<VersionStatus, { color: string; label: string }> = {
  open: { color: "green", label: "未关闭" },
  closed: { color: "default", label: "已关闭" },
};

/** 引用明细的中文名（键与后端 VersionUsageOut 逐字一致）。 */
const USAGE_LABEL: Record<string, string> = {
  functional_case: "功能用例",
  scenario: "场景",
  api_definition: "接口定义",
  api_case: "接口用例",
  perf_case: "性能用例",
};

function usageText(u: VersionUsage): string {
  const parts = Object.entries(USAGE_LABEL)
    .map(([k, label]) => [label, (u as unknown as Record<string, number>)[k] ?? 0] as const)
    .filter(([, n]) => n > 0)
    .map(([label, n]) => `${label} ${n}`);
  return parts.length ? parts.join("、") : "没有被任何资产引用";
}

/** 只读用户导出用的列（表格自己的列是内联 JSX，不为此搬动整段）。 */
const EXPORT_COLS: ColumnsType<ProjectVersion> = [
  { title: "版本名称", dataIndex: "name" },
  { title: "状态", dataIndex: "status" },
  { title: "说明", dataIndex: "description" },
  { title: "引用资产", dataIndex: "usage_count" },
  { title: "创建人", dataIndex: "create_user_name" },
  { title: "创建时间", dataIndex: "created_at" },
];

/** D854 列设置：列口径见下注释。默认只留 6 个数据列 + 勾选 + 操作 = 8 根 th。 */
const VERSION_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "版本名称" },
  { key: "status", label: "状态" },
  // 四个时间/最新版列宽 96–170，是首屏最不常看的四列；默认收起，列设置里随时可勾回。
  { key: "latest", label: "最新版", defaultHidden: true },
  { key: "description", label: "说明" },
  { key: "usage_count", label: "引用资产" },
  { key: "publish_time", label: "发布时间", defaultHidden: true },
  { key: "start_time", label: "开始时间", defaultHidden: true },
  { key: "end_time", label: "结束时间", defaultHidden: true },
  { key: "create_user_name", label: "创建人" },
  { key: "created_at", label: "创建时间" },
  { key: "ops", label: "操作" },
];
const VERSION_COL_KEYS = VERSION_COL_CHOICES.map((c) => c.key);
const VERSION_DEFAULT_HIDDEN = new Set(VERSION_COL_CHOICES.filter((c) => c.defaultHidden).map((c) => c.key));
/** 说明列是唯一没有定宽的柔性列；定宽合计 + 勾选列（72）+ 此下限 = scroll.x。 */
/** 最窄档（1024 折叠）容器 936：窄档去创建人、≤1200 再去创建时间后，定宽和 556 + 72 + 120 = 748，留 188 余量。 */
const VERSION_DESC_FLOOR = 120;
function VersionModal({ open, projectId, editing, onClose, onSaved }: {
  open: boolean;
  projectId: string;
  editing: ProjectVersion | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<VersionStatus>("open");
  const [latest, setLatest] = useState(false);
  const [publishTime, setPublishTime] = useState("");
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? "");
    setDescription(editing?.description ?? "");
    setStatus(editing?.status ?? "open");
    setLatest(editing?.latest ?? false);
    setPublishTime(timeToLocalInput(editing?.publish_time));
    setStartTime(timeToLocalInput(editing?.start_time));
    setEndTime(timeToLocalInput(editing?.end_time));
    setErr(null);
  }, [open, editing]);

  async function submit(createAnother = false): Promise<void> {
    if (!name.trim()) { message.warning("版本名称必填"); return; }
    const s = timeFromLocalInput(startTime);
    const e = timeFromLocalInput(endTime);
    // 顺序校验前端先说一句（后端不判这层，它只是三个独立时刻；但「结束早于开始」
    // 在自己界面上能拦住就别让人存进去，免得事后没人说得清哪个才是真的）
    if (s && e && s > e) { setErr("结束时间不能早于开始时间"); return; }
    setBusy(true); setErr(null);
    try {
      if (editing) {
        await versionApi.update(editing.id, {
          project_id: projectId, version_id: editing.id,
          name: name.trim(), description, description_set: true, status,
          // 三个时刻一律 *_set=true：控件里的值就是用户看到的值，空串 = 清空
          publish_time: timeFromLocalInput(publishTime) ?? null, publish_time_set: true,
          start_time: s ?? null, start_time_set: true,
          end_time: e ?? null, end_time_set: true,
          latest: latest || undefined,
        });
      } else {
        await versionApi.create({
          project_id: projectId, name: name.trim(), description, status, latest,
          publish_time: timeFromLocalInput(publishTime) ?? null,
          start_time: s ?? null, end_time: e ?? null,
        });
      }
      message.success("已保存");
      onSaved();
      if (createAnother) {
        // 「保存并新建」：保留弹窗继续录下一条，日期与名称清空（状态/最新沿用上次选择）。
        setName(""); setDescription("");
        setPublishTime(""); setStartTime(""); setEndTime("");
        setErr(null);
      } else {
        onClose();
      }
    } catch (e2) {
      setErr(e2 instanceof ApiErr ? e2.message : "保存失败");
    } finally { setBusy(false); }
  }

  return (
    <ModalShell open={open} onCancel={onClose} centered size="md" title={editing ? "编辑版本" : "新建版本"}
      footer={(
        <Space>
          <Button onClick={onClose}>取消</Button>
          {!editing && (
            <Button loading={busy} data-testid="version-save-new"
              onClick={() => void submit(true)}>保存并新建</Button>
          )}
          <Button type="primary" loading={busy} data-testid="version-save"
            onClick={() => void submit(false)}>保存</Button>
        </Space>
      )}>
      <Space direction="vertical" size={10} style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>版本名称</Typography.Text>
          <Input data-testid="version-field-name" placeholder="如 v1.0.0" value={name}
            maxLength={100} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <Typography.Text strong>说明</Typography.Text>
          <Input.TextArea data-testid="version-field-description" rows={2} maxLength={200}
            value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <Space size={16} wrap>
          <div>
            <Typography.Text strong>状态</Typography.Text>
            <div>
              <Switch data-testid="version-field-open" checked={status === "open"}
                onChange={(v) => setStatus(v ? "open" : "closed")} />
              <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
                {status === "open" ? "未关闭（出现在版本下拉）" : "已关闭（只留历史）"}
              </Typography.Text>
            </div>
          </div>
          <div>
            <Typography.Text strong>设为最新版本</Typography.Text>
            <div>
              <Switch data-testid="version-field-latest" checked={latest}
                onChange={setLatest} />
              <Typography.Text type="secondary" style={{ marginLeft: 8 }}>
                新建资产的默认版本
              </Typography.Text>
            </div>
          </div>
        </Space>
        <div>
          <Typography.Text strong>发布时间</Typography.Text>
          <Input type="datetime-local" data-testid="version-field-publish"
            value={publishTime} onChange={(e) => setPublishTime(e.target.value)} />
        </div>
        <Space size={12} wrap>
          <div>
            <Typography.Text strong>开始时间</Typography.Text>
            <Input type="datetime-local" data-testid="version-field-start"
              value={startTime} onChange={(e) => setStartTime(e.target.value)} />
          </div>
          <div>
            <Typography.Text strong>结束时间</Typography.Text>
            <Input type="datetime-local" data-testid="version-field-end"
              value={endTime} onChange={(e) => setEndTime(e.target.value)} />
          </div>
        </Space>
        {err && <Alert type="error" showIcon message={err} />}
      </Space>
    </ModalShell>
  );
}

function VersionsWorkbench() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "project:version:create");
  const canUpdate = can(perms, "project:version:update");
  const canDelete = can(perms, "project:version:delete");

  const [rows, setRows] = useState<ProjectVersion[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [current, setCurrent] = useState(1);
  const [size, setSize] = useState(10);
  const [keyword, setKeyword] = useState("");
  const [includeClosed, setIncludeClosed] = useState(true);
  const [statusFilter, setStatusFilter] = useState<"all" | VersionStatus>("all");
  const [createUser, setCreateUser] = useState("");
  const [sortField, setSortField] = useState("created_at");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("desc");
  const [enabled, setEnabled] = useState(true);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [modal, setModal] = useState<{ editing: ProjectVersion | null } | null>(null);
  const [usageFor, setUsageFor] = useState<{ row: ProjectVersion; usage: VersionUsage } | null>(null);

  // D854：列设置偏好（localStorage，viewType 全仓唯一）+ 窄屏两级收列。
  const [colPref, setColPref] = useColumnPrefs("project_version", VERSION_COL_KEYS);
  const narrowCols = useNarrowColumns();
  const narrowLayout = useNarrowLayout();

  // 勾选列全站统一（ui/useRowSelect.tsx）。resetKey 只读筛选状态、不含页码：翻页不清选择。
  const sel = useRowSelect<ProjectVersion>({
    rows, getId: (r) => r.id, total, testIdPrefix: "version",
    resetKey: pid + "|" + keyword + "|" + includeClosed + "|" + statusFilter + "|"
      + createUser + "|" + sortField + "|" + sortDir,
  });
  const [batchBusy, setBatchBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const [page, en] = await Promise.all([
        versionApi.list(pid, {
          keyword: keyword.trim(), include_closed: includeClosed, current, size,
          status: statusFilter === "all" ? undefined : statusFilter,
          create_user: createUser.trim() || undefined,
          order_by: sortField, order_dir: sortDir,
        }),
        versionApi.enableGet(pid),
      ]);
      setRows(page.items); setTotal(page.total ?? null); setEnabled(en.enabled);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "版本加载失败");
    } finally { setLoading(false); }
  }, [pid, keyword, includeClosed, statusFilter, createUser, sortField, sortDir, current, size]);
  useEffect(() => { void load(); }, [load]);

  /**
   * 本页任何写完之后要做两件事：重拉自己的表，**并把版本候选推平给全站**。
   * 顶栏与各列表/表单读的是 shared/versionOptions 那一份；本页不推的话，
   * 新建的版本要刷新页面才出现在下拉里，关掉「启用版本管理」后那些下拉还挂着。
   * force=true：刚发出去的改动不能复用改动之前的在途请求。
   */
  const afterMutate = useCallback(async (): Promise<void> => {
    await load();
    void refreshVersionOptions(pid, true);
  }, [load, pid]);

  async function remove(row: ProjectVersion): Promise<void> {
    try {
      await versionApi.remove(row.id, { project_id: pid, version_id: row.id });
      message.success("已删除");
      await afterMutate();
    } catch (e) {
      if (e instanceof ApiErr) {
        // 409 version_in_use：details 是五类计数（functional_case/scenario/api_definition/
        // api_case/perf_case，无 total 键——total 是 GET usage 的现算值）。摊开说清是谁
        // 占着，而不是只说「不能删」。
        const d = e.details as Partial<VersionUsage> | undefined;
        if (d && typeof d === "object" && "functional_case" in d) {
          const usage = d as VersionUsage;
          setUsageFor({ row, usage: { ...usage, version_id: row.id,
            total: (usage.functional_case ?? 0) + (usage.scenario ?? 0)
              + (usage.api_definition ?? 0) + (usage.api_case ?? 0) + (usage.perf_case ?? 0) } });
        } else {
          message.error(e.message);
        }
      } else message.error("删除失败");
    }
  }

  // 删除前预检（0132 对齐 MS checkForDelete）：先问后端这一版能不能删，
  // 最新版/被引用/只读等在 confirm 之前就把原因摊开；预检接口本身挂了不拦人，
  // 仍按原口径进二确、由删除动作的 409 兜底（诚实：不拿「预检没取到」冒充「可以删」）。
  async function confirmRemove(row: ProjectVersion): Promise<void> {
    let check: VersionDeleteCheck | null = null;
    try {
      const out = await versionApi.deleteCheck(row.id, pid);
      if (out && typeof out.can_delete === "boolean") check = out;
    } catch { /* 预检失败不阻断，删除时的后端硬拦仍是最终判据 */ }
    if (check && !check.can_delete) {
      const blockers = (check.blockers ?? []).join("；");
      Modal.warning({
        centered: true,
        title: "版本「" + row.name + "」现在不能删除",
        content: blockers || (check.latest
          ? "最新版本不能删除：先把别的版本设为最新"
          : "仍被资产引用，请先改绑到别的版本。"),
        okText: "知道了",
      });
      return;
    }
    const usage = check?.usage;
    const usageTotal = usage ? (usage.total ?? 0) : 0;
    Modal.confirm({
      centered: true,
      title: "删除版本「" + row.name + "」？",
      content: row.latest
        ? "最新版本不能删除：先把别的版本设为最新"
        : usageTotal > 0
          ? "不可回退；这一版目前仍被 " + usageTotal + " 项资产引用，删除会被拒绝：" + usageText(usage!)
          : "不可回退；仍被资产引用时会被拒绝",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: () => void remove(row),
    });
  }

  // 批量删除：后端只有单行入口，逐条串行并逐条记账。最新版/被引用的会被后端拒，
  // runEach 把失败的条数与第一条原因如实播报，不把「部分成功」说成「已删除全部」。
  function batchRemove(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "删除选中的 " + targets.length + " 个版本？",
      content: "不可回退；最新版与仍被资产引用的会被逐条拒绝，结果里会说清是哪几条、为什么。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (r) => versionApi.remove(r.id, { project_id: pid, version_id: r.id }).then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已删除");
          sel.clear();
          await afterMutate();
        } finally { setBatchBusy(false); }
      },
    });
  }

  // 批量入口（2026-12-11）：收进行首竖排 ⋮ 的菜单，不再在表上方插一条横条。
  const versionBatchMenu = rowSelBatch(sel.bulk, canDelete
    ? [{ key: "delete", label: "批量删除", danger: true, testId: "version-batch-delete", onClick: batchRemove }]
    // 没有删除位的人退化为导出所选（同 uiSuites）：不给他一个按了会被 403 拒的假按钮。
    : [{
      key: "export", label: "导出所选", testId: "version-batch-export",
      onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), EXPORT_COLS, "项目版本"),
    }], "version-batch-bar", batchBusy);

  // D854 列设置（ColumnSettingsPopover 与其它列表共用）：columns 是内联 JSX 搬过来的，
  // render 原样不动。defaultHidden 必须同时写在 VERSION_COL_CHOICES 与列定义上：
  // 面板按 choices 算勾选、applyColumnPrefs 按列上的 defaultHidden 过滤，漏一处就是假把手。
  const columns = useMemo<Array<ColumnsType<ProjectVersion>[number] & { defaultHidden?: boolean }>>(() => [
            { title: "版本名称", dataIndex: "name", key: "name", width: 200, render: (v: string, r) => (
              <Space size={6}>
                <Typography.Text strong>{v}</Typography.Text>
                {r.latest && <Tag color="blue">最新</Tag>}
              </Space>) },
            { title: "状态", dataIndex: "status", key: "status", width: 160,
              render: (v: VersionStatus, r) => (
                <Space size={6}>
                  <Switch size="small" data-testid={"version-status-" + r.id} checked={v === "open"}
                    disabled={!canUpdate}
                    onChange={async (checked) => {
                      try {
                        await versionApi.update(r.id, {
                          project_id: pid, version_id: r.id, status: checked ? "open" : "closed",
                        });
                        message.success(checked ? "已设为未关闭" : "已关闭");
                        await afterMutate();
                      } catch (e) { message.error(e instanceof ApiErr ? e.message : "状态保存失败"); }
                    }} />
                  <Tag color={STATUS_META[v]?.color}>{STATUS_META[v]?.label ?? v}</Tag>
                </Space>) },
            { title: "最新版", key: "latest", defaultHidden: true, width: 96,
              render: (_: unknown, r: ProjectVersion) => (
                <Tooltip title={r.latest ? "当前最新版（把别的版本设为最新即可切换）" : "设为最新版本"}>
                  <Switch size="small" data-testid={"version-latest-" + r.id} checked={r.latest}
                    disabled={!canUpdate || r.latest}
                    onChange={async (checked) => {
                      if (!checked) return;
                      try {
                        await versionApi.setLatest(r.id, { project_id: pid, version_id: r.id });
                        message.success("已设为最新版本");
                        await afterMutate();
                      } catch (e) { message.error(e instanceof ApiErr ? e.message : "设置失败"); }
                    }} />
                </Tooltip>) },
            { title: "说明", dataIndex: "description", key: "description", ellipsis: true,
              render: (v: string | null) => v || <Typography.Text type="secondary">—</Typography.Text> },
            { title: "引用资产", dataIndex: "usage_count", key: "usage_count", width: 100,
              render: (v: number, r) => (
                <Button type="link" size="small" style={{ padding: 0 }}
                  onClick={async () => {
                    try {
                      setUsageFor({ row: r, usage: await versionApi.usage(r.id, pid) });
                    } catch (e) { message.error(e instanceof ApiErr ? e.message : "查询失败"); }
                  }}>{v}</Button>) },
            { title: "发布时间", dataIndex: "publish_time", key: "publish_time", defaultHidden: true, width: 150,
              render: (v: string | null) => (v ? fmtTime(v, { seconds: false }) : "—") },
            { title: "开始时间", dataIndex: "start_time", key: "start_time", defaultHidden: true, width: 150,
              render: (v: string | null) => (v ? fmtTime(v, { seconds: false }) : "—") },
            { title: "结束时间", dataIndex: "end_time", key: "end_time", defaultHidden: true, width: 150,
              render: (v: string | null) => (v ? fmtTime(v, { seconds: false }) : "—") },
            { title: "创建人", dataIndex: "create_user_name", key: "create_user_name", width: 110,
              render: (v: string | null) => v || <Typography.Text type="secondary">—</Typography.Text> },
            { title: "创建时间", dataIndex: "created_at", key: "created_at", width: 170,
              render: (v: string | null) => (v ? fmtTime(v) : "—") },
            { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, r) => (
              // §3 两目标：编辑直出，「设为最新 / 删除」进 ⋯。最新版那条留禁用态并把原因写进
              // 文案——藏掉就等于让用户以为这一版可以删，试一下才报错。
              <RowActions testId="projectVersions-row-actions"
                primary={canUpdate ? {
                  label: "编辑", testId: "version-edit-" + r.name, onClick: () => setModal({ editing: r }),
                } : undefined}
                items={[
                  ...(canUpdate && !r.latest ? [{
                    key: "latest", label: "设为最新", testId: "version-set-latest-" + r.name,
                    onClick: async () => {
                      try {
                        await versionApi.setLatest(r.id, { project_id: pid, version_id: r.id });
                        message.success("已设为最新版本");
                        await afterMutate();
                      } catch (e) { message.error(e instanceof ApiErr ? e.message : "设置失败"); }
                    },
                  }] : []),
                  ...(canDelete ? [{
                    key: "del", label: r.latest ? "删除（最新版不可删）" : "删除",
                    disabled: r.latest, danger: true, separatorBefore: true,
                    testId: "version-delete-" + r.name, onClick: () => void confirmRemove(r),
                  }] : []),
                ]} />) },
  ], [canUpdate, canDelete, pid, afterMutate]);

  // 窄屏两级收列（先例 performanceReports / planReports）：≤1439 收创建人 110，≤1200 再收创建时间 170。
  // 列设置只在用户手动勾选后写偏好，窄屏收列不进 colPref——宽屏回来列还在原处。
  const shownCols = useMemo(() => {
    const hiddenByWidth = new Set<string>();
    if (narrowCols) hiddenByWidth.add("create_user_name");
    if (narrowLayout) hiddenByWidth.add("created_at");
    const base = hiddenByWidth.size ? columns.filter((c) => !hiddenByWidth.has(String(c.key))) : columns;
    return applyColumnPrefs(base, colPref);
  }, [columns, colPref, narrowCols, narrowLayout]);

  return (
    /* 版式与接口管理页同一套（2026-11-26 统一）：工具栏 + 表 + 卡底页码住进一张面板卡。
       此前搜索框/开关/新建按钮浮在页面底色上、表裸铺、页码掉在卡外成一行。 */
    <div className="tp-fill tp-fill-body">
      <ListPanel toolbar={(
        <FilterBar actions={(
          <>
            {/* D1181：对齐 MS 版本页工具栏——搜索在最右（「根据名称搜索」），不再是第一个控件。 */}
            <Input.Search data-testid="version-search" allowClear placeholder="根据名称搜索" style={{ width: 220 }}
              value={keyword} onChange={(e) => setKeyword(e.target.value)}
              onSearch={() => { setCurrent(1); void load(); }} />
            {/* 次要动作只留图标 + Tooltip + aria-label，刷新列设置保持最右。 */}
            <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
              onClick={() => void load()} /></Tooltip>
            <ColumnSettingsPopover allColumns={VERSION_COL_CHOICES} pref={colPref} onChange={setColPref} />
          </>
        )}>
          {/* D1181：对齐 MS——左起先是「启用版本管理」开关与「创建版本」主按钮；本仓独有的
              状态/创建人/排序筛选排在主按钮之后，不删不改 testid。 */}
          <Tooltip title="关闭后，资产表单不再显示版本下拉（已有版本数据保留）">
            <Space size={6}>
              <Switch data-testid="version-enable" checked={enabled} disabled={!canUpdate}
                onChange={async (v) => {
                  try {
                    const r = await versionApi.enableSet(pid, v);
                    setEnabled(r.enabled);
                    // 关掉开关要立刻让全站的下拉消失（承诺就写在这颗开关的 tooltip 里）
                    void refreshVersionOptions(pid, true);
                    message.success(r.enabled ? "已启用版本管理" : "已关闭版本管理");
                  } catch (e) { message.error(e instanceof ApiErr ? e.message : "设置失败"); }
                }} />
              <Typography.Text>启用版本管理</Typography.Text>
            </Space>
          </Tooltip>
          {canCreate && (
            <Button type="primary" icon={<PlusOutlined />} data-testid="version-new"
              onClick={() => setModal({ editing: null })}>创建版本</Button>
          )}
          <Space size={6}>
            <Switch data-testid="version-include-closed" checked={includeClosed}
              onChange={(v) => { setIncludeClosed(v); setCurrent(1); }} />
            <Typography.Text>显示已关闭</Typography.Text>
          </Space>
          <Select style={{ width: 120 }} data-testid="version-filter-status" value={statusFilter}
            onChange={(v) => { setStatusFilter(v); setCurrent(1); }}
            options={[
              { value: "all", label: "全部状态" },
              { value: "open", label: "未关闭" },
              { value: "closed", label: "已关闭" },
            ]} />
          <Input style={{ width: 150 }} data-testid="version-filter-creator" allowClear
            placeholder="创建人 user id" value={createUser}
            onChange={(e) => { setCreateUser(e.target.value); setCurrent(1); }} />
          <Select style={{ width: 140 }} data-testid="version-sort-field" value={sortField}
            onChange={(v) => { setSortField(v); setCurrent(1); }}
            options={[
              { value: "created_at", label: "按创建时间" },
              { value: "name", label: "按名称" },
              { value: "status", label: "按状态" },
              { value: "publish_time", label: "按发布时间" },
              { value: "start_time", label: "按开始时间" },
              { value: "end_time", label: "按结束时间" },
              { value: "create_user", label: "按创建人" },
            ]} />
          <Select style={{ width: 90 }} data-testid="version-sort-dir" value={sortDir}
            onChange={(v) => { setSortDir(v); setCurrent(1); }}
            options={[{ value: "desc", label: "降序" }, { value: "asc", label: "升序" }]} />
        </FilterBar>
      )}>
      {err && <Alert type="error" showIcon className="tp-panel-alert" message={err} />}
      {!enabled && (
        <Alert type="warning" showIcon className="tp-panel-alert"
          message="版本管理已关闭：资产表单不再要求版本，已有版本数据保留。" />
      )}
      {/* 批量入口在勾选列右侧的竖排 ⋮（2026-12-11）：见 versionBatchMenu。 */}
      <BatchMenuProvider value={versionBatchMenu}>
      <Table<ProjectVersion> rowKey="id" size="small" loading={loading} dataSource={rows}
        className="tp-tablecard" rowSelection={sel.rowSelection}
        pagination={false} locale={{ emptyText: err ? (
          <EmptyState variant="error" title="版本列表没取到" desc="以上方的失败提示为准。"
            primary={<Button size="small" onClick={() => void load()}>重试</Button>} />
        ) : (
          // D417（规范 §8）：空态自带主行动。此前 variant 会随筛选切成 filtered，标题却
          // 永远说「还没有版本」——按了「只看进行中」之后被筛空，也被告知一个版本都没有。
          // 两个筛选件（关键词 / 含已关闭）都是服务端参数，一起摘才叫清除筛选。
          <EmptyState variant={keyword.trim() || !includeClosed ? "filtered" : "first"}
            title={keyword.trim() || !includeClosed
              ? "当前筛选下没有版本（关键词或「只看进行中」挡住了）"
              : canCreate ? "还没有版本" : "还没有版本（你没有新建权限）"}
            primary={keyword.trim() || !includeClosed ? (
              <Button size="small" data-testid="version-empty-clear"
                onClick={() => {
                  setKeyword(""); setIncludeClosed(true); setStatusFilter("all"); setCreateUser("");
                }}>清除筛选</Button>
            ) : canCreate ? (
              <Button type="primary" icon={<PlusOutlined />} data-testid="version-new-empty"
                onClick={() => setModal({ editing: null })}>新建版本</Button>
            ) : undefined} />
        ) }}
        data-testid="version-table"
        columns={shownCols}
        scroll={{ x: columnsScrollX(shownCols, SELECT_COL_WIDTH, VERSION_DESC_FLOOR) }}
        />
      </BatchMenuProvider>
      {/* 页码进卡底（与接口管理 / 运行记录同一处）：此前它掉在卡外，成了页面底色上的一行 */}
      <div className="tp-panel-foot">
        <div className="tp-cardfoot--center">
          <ListPager current={current} pageSize={size} total={total}
            onPage={setCurrent} onPageSize={(n) => { setSize(n); setCurrent(1); }} />
        </div>
      </div>
      </ListPanel>

      <VersionModal open={modal !== null} projectId={pid} editing={modal?.editing ?? null}
        onClose={() => setModal(null)} onSaved={() => void afterMutate()} />

      <ModalShell open={usageFor !== null} onCancel={() => setUsageFor(null)} footer={null} centered
        size="sm" title={"版本引用明细 · " + (usageFor?.row.name ?? "")}>
        {usageFor && (
          <>
            <Descriptions column={1} size="small" bordered>
              {Object.entries(USAGE_LABEL).map(([k, label]) => (
                <Descriptions.Item key={k} label={label}>
                  {(usageFor.usage as unknown as Record<string, number>)[k] ?? 0}
                </Descriptions.Item>
              ))}
              <Descriptions.Item label="合计">{usageFor.usage.total}</Descriptions.Item>
            </Descriptions>
            <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ margin: "10px 0 0" }}>
              {usageFor.usage.total > 0
                ? usageText(usageFor.usage) + "；删除版本不会连带删除这些资产，请先改绑到别的版本。"
                : "没有被任何资产引用，可以删除。"}
            </Typography.Paragraph>
          </>
        )}
      </ModalShell>
    </div>
  );
}

export default function ProjectVersionsPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-project-versions" className="tp-fill-stack">
      <PageHead title="版本管理"
        desc="项目版本容器：新建资产默认落到「最新版本」；最新版与仍被引用的版本不可删除。" />
      {/* 项目选择框（业主 2026-12-10）：版本是按项目存的，这一页自己带选择框，
          不必先去顶栏切项目。位置与「环境管理」一致：内容顶上、右对齐一行。 */}
      <div className="tp-scope-bar"><ProjectScopePicker /></div>
      <ProjectGate>{project ? <VersionsWorkbench /> : null}</ProjectGate>
    </div>
  );
}
