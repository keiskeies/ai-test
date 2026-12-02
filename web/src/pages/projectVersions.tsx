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
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Button, Descriptions, Input, Modal, Popconfirm, Space, Switch, Table, Tag, Tooltip,
  Typography, message,
} from "antd";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { versionApi, type ProjectVersion, type VersionStatus, type VersionUsage } from "../api/version";
import { fmtTime } from "../shared/timefmt";
import { ListPager } from "../shared/listPagination";
import ListPanel from "../ui/ListPanel";
import { FilterBar } from "../ui/Toolbar";
import { timeFromLocalInput, timeToLocalInput } from "../shared/listFilters";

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

  async function submit(): Promise<void> {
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
      onSaved(); onClose();
    } catch (e2) {
      setErr(e2 instanceof ApiErr ? e2.message : "保存失败");
    } finally { setBusy(false); }
  }

  return (
    <Modal open={open} onCancel={onClose} centered width={560} title={editing ? "编辑版本" : "新建版本"}
      okText="保存" cancelText="取消" okButtonProps={{ loading: busy, "data-testid": "version-save" }}
      onOk={() => void submit()}>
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
    </Modal>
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
  const [size, setSize] = useState(20);
  const [keyword, setKeyword] = useState("");
  const [includeClosed, setIncludeClosed] = useState(true);
  const [enabled, setEnabled] = useState(true);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [modal, setModal] = useState<{ editing: ProjectVersion | null } | null>(null);
  const [usageFor, setUsageFor] = useState<{ row: ProjectVersion; usage: VersionUsage } | null>(null);

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const [page, en] = await Promise.all([
        versionApi.list(pid, { keyword: keyword.trim(), include_closed: includeClosed, current, size }),
        versionApi.enableGet(pid),
      ]);
      setRows(page.items); setTotal(page.total ?? null); setEnabled(en.enabled);
    } catch (e) {
      setErr(e instanceof ApiErr ? e.message : "版本加载失败");
    } finally { setLoading(false); }
  }, [pid, keyword, includeClosed, current, size]);
  useEffect(() => { void load(); }, [load]);

  async function remove(row: ProjectVersion): Promise<void> {
    try {
      await versionApi.remove(row.id, { project_id: pid, version_id: row.id });
      message.success("已删除");
      await load();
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

  return (
    /* 版式与接口管理页同一套（2026-11-26 统一）：工具栏 + 表 + 卡底页码住进一张面板卡。
       此前搜索框/开关/新建按钮浮在页面底色上、表裸铺、页码掉在卡外成一行。 */
    <div className="tp-fill tp-fill-body">
      <ListPanel toolbar={(
        <FilterBar actions={(
          <>
            {/* 一条线口径（同接口页）：次要动作只留图标 + Tooltip + aria-label，primary 恒最右。 */}
            <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
              onClick={() => void load()} /></Tooltip>
            {canCreate && (
              <Button type="primary" icon={<PlusOutlined />} data-testid="version-new"
                onClick={() => setModal({ editing: null })}>新建版本</Button>
            )}
          </>
        )}>
          <Input.Search data-testid="version-search" allowClear placeholder="按名称搜索" style={{ width: 220 }}
            value={keyword} onChange={(e) => setKeyword(e.target.value)}
            onSearch={() => { setCurrent(1); void load(); }} />
          <Space size={6}>
            <Switch data-testid="version-include-closed" checked={includeClosed}
              onChange={(v) => { setIncludeClosed(v); setCurrent(1); }} />
            <Typography.Text>显示已关闭</Typography.Text>
          </Space>
          <Tooltip title="关闭后，资产表单不再显示版本下拉（已有版本数据保留）">
            <Space size={6}>
              <Switch data-testid="version-enable" checked={enabled} disabled={!canUpdate}
                onChange={async (v) => {
                  try {
                    const r = await versionApi.enableSet(pid, v);
                    setEnabled(r.enabled);
                    message.success(r.enabled ? "已启用版本管理" : "已关闭版本管理");
                  } catch (e) { message.error(e instanceof ApiErr ? e.message : "设置失败"); }
                }} />
              <Typography.Text>启用版本管理</Typography.Text>
            </Space>
          </Tooltip>
        </FilterBar>
      )}>
      {err && <Alert type="error" showIcon className="tp-panel-alert" message={err} />}
      {!enabled && (
        <Alert type="warning" showIcon className="tp-panel-alert"
          message="版本管理已关闭：资产表单不再要求版本，已有版本数据保留。" />
      )}
      <Table<ProjectVersion> rowKey="id" size="small" loading={loading} dataSource={rows}
        className="tp-tablecard"
        pagination={false} locale={{ emptyText: "还没有版本" }}
        data-testid="version-table"
        columns={[
          { title: "版本名称", dataIndex: "name", width: 200, render: (v: string, r) => (
            <Space size={6}>
              <Typography.Text strong>{v}</Typography.Text>
              {r.latest && <Tag color="blue">最新</Tag>}
            </Space>) },
          { title: "状态", dataIndex: "status", width: 100,
            render: (v: VersionStatus) => <Tag color={STATUS_META[v]?.color}>{STATUS_META[v]?.label ?? v}</Tag> },
          { title: "说明", dataIndex: "description", ellipsis: true,
            render: (v: string | null) => v || <Typography.Text type="secondary">—</Typography.Text> },
          { title: "引用资产", dataIndex: "usage_count", width: 100,
            render: (v: number, r) => (
              <Button type="link" size="small" style={{ padding: 0 }}
                onClick={async () => {
                  try {
                    setUsageFor({ row: r, usage: await versionApi.usage(r.id, pid) });
                  } catch (e) { message.error(e instanceof ApiErr ? e.message : "查询失败"); }
                }}>{v}</Button>) },
          { title: "创建人", dataIndex: "create_user_name", width: 110,
            render: (v: string | null) => v || <Typography.Text type="secondary">—</Typography.Text> },
          { title: "创建时间", dataIndex: "created_at", width: 170,
            render: (v: string | null) => (v ? fmtTime(v) : "—") },
          { title: "", key: "ops", width: 210, render: (_: unknown, r) => (
            <Space size={4}>
              {canUpdate && <Button size="small" data-testid={"version-edit-" + r.name}
                onClick={() => setModal({ editing: r })}>编辑</Button>}
              {canUpdate && !r.latest && (
                <Button size="small" onClick={async () => {
                  try {
                    await versionApi.setLatest(r.id, { project_id: pid, version_id: r.id });
                    message.success("已设为最新版本");
                    await load();
                  } catch (e) { message.error(e instanceof ApiErr ? e.message : "设置失败"); }
                }}>设为最新</Button>
              )}
              {canDelete && (
                <Popconfirm title={"删除版本「" + r.name + "」？"} okText="删除" cancelText="取消"
                  disabled={r.latest}
                  description={r.latest ? "最新版本不能删除：先把别的版本设为最新" : "不可回退；仍被资产引用时会被拒绝"}
                  onConfirm={() => void remove(r)}>
                  <Button size="small" danger disabled={r.latest}
                    data-testid={"version-delete-" + r.name}>删除</Button>
                </Popconfirm>
              )}
            </Space>) },
        ]} />
      {/* 页码进卡底（与接口管理 / 运行记录同一处）：此前它掉在卡外，成了页面底色上的一行 */}
      <div className="tp-panel-foot">
        <div className="tp-cardfoot--center">
          <ListPager current={current} pageSize={size} total={total}
            onPage={setCurrent} onPageSize={(n) => { setSize(n); setCurrent(1); }} />
        </div>
      </div>
      </ListPanel>

      <VersionModal open={modal !== null} projectId={pid} editing={modal?.editing ?? null}
        onClose={() => setModal(null)} onSaved={() => void load()} />

      <Modal open={usageFor !== null} onCancel={() => setUsageFor(null)} footer={null} centered
        width={520} title={"版本引用明细 · " + (usageFor?.row.name ?? "")}>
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
      </Modal>
    </div>
  );
}

export default function ProjectVersionsPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-project-versions" className="tp-fill-stack">
      <PageHead title="版本管理"
        desc="项目版本容器：新建资产默认落到「最新版本」；最新版与仍被引用的版本不可删除。" />
      <ProjectGate>{project ? <VersionsWorkbench /> : null}</ProjectGate>
    </div>
  );
}
