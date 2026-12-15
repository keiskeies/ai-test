// 环境组面板（D200 / C1）。D249：接 ListToolbar 三件套（高级搜索 / 视图 / 列设置）。
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Button, Input, Select, Space, Table, Tag, Typography, message,
} from "antd";
import { PlusOutlined } from "../ui/icons";
import { projectAssetsApi, type EnvGroup } from "../api/projectAssets";
import { get, ApiErr } from "../api/client";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import {
  applyColumnPrefs, emptyFilter, isFilterEmpty,
  type ColumnChoice, type FilterDoc,
} from "../shared/listFilters";
import type { ColumnsType } from "antd/es/table";
import ModalShell from "../ui/ModalShell";
import RowActions from "../ui/RowActions";
import EmptyState from "../ui/EmptyState";

type EnvRow = { id: string; name: string };

// key 与列定义逐字一致；操作钮列（ops）不可隐藏，不列入候选。
const ENV_GROUP_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "envs", label: "环境" },
  { key: "description", label: "说明" },
];

export default function EnvGroupsPanel({ projectId, canCreate, canUpdate, canDelete,
  canSaveView, canDeleteView }: {
  projectId: string;
  /**
   * 三枚位分开接，是因为后端就是三个位（`env:group:create/update/delete`，
   * `env/group_services.py:114/136/171`）。合成一枚 `canEdit` 的代价是假门：
   * 内置 MEMBER 的模式表是 `["*", "-*:delete", …]`，它有 create/update 却没有 delete，
   * 合成位为真时删除钮照样画出来，点下去必 403。口径与全站一致——**无权限的钮不渲染**。
   */
  canCreate: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  /** D249：视图写入位（search:view:create/delete）。 */
  canSaveView: boolean;
  canDeleteView: boolean;
}) {
  const [groups, setGroups] = useState<EnvGroup[]>([]);
  const [envs, setEnvs] = useState<EnvRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [modal, setModal] = useState<{ editing: EnvGroup | null } | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [envIds, setEnvIds] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs(
    "env_group", ENV_GROUP_COL_CHOICES.map((c) => c.key));

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      const [g, e] = await Promise.all([
        // 空条件不拼 filter（URL 里不出现骗人的 filter=）。
        projectAssetsApi.envGroups(projectId,
          isFilterEmpty(advFilter) ? undefined : JSON.stringify(advFilter)),
        get<{ items: EnvRow[] }>("/envs" + "?project_id=" + encodeURIComponent(projectId), { silent: true }),
      ]);
      setGroups(g.items); setEnvs(e.items);
    } catch (e2) {
      setErr(e2 instanceof ApiErr ? e2.message : "环境组加载失败");
    } finally { setLoading(false); }
  }, [projectId, advFilter]);
  useEffect(() => { void load(); }, [load]);

  function open(editing: EnvGroup | null): void {
    setName(editing?.name ?? ""); setDescription(editing?.description ?? "");
    setEnvIds((editing?.envs ?? []).map((x) => x.id));
    setModal({ editing });
  }

  async function submit(): Promise<void> {
    if (!name.trim()) { message.warning("组名必填"); return; }
    setBusy(true);
    try {
      if (modal?.editing) {
        await projectAssetsApi.updateEnvGroup(modal.editing.id, {
          project_id: projectId, name: name.trim(), description, env_ids: envIds,
        });
      } else {
        await projectAssetsApi.createEnvGroup({
          project_id: projectId, name: name.trim(), description, env_ids: envIds,
        });
      }
      message.success("已保存");
      setModal(null); await load();
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : "保存失败");
    } finally { setBusy(false); }
  }

  async function remove(g: EnvGroup): Promise<void> {
    await projectAssetsApi.deleteEnvGroup(projectId, g.id);
    message.success("已删除");
    await load();
  }

  const cols: ColumnsType<EnvGroup> = applyColumnPrefs([
    { title: "名称", key: "name", dataIndex: "name" },
    { title: "环境", key: "envs", render: (_: unknown, g: EnvGroup) => g.envs.length
      ? g.envs.map((e) => <Tag key={e.id}>{e.name}</Tag>)
      : <Typography.Text type="secondary">—</Typography.Text> },
    { title: "说明", key: "description", dataIndex: "description", ellipsis: true },
    // 2026-12-03 §3：编辑 + 删除收成「编辑 + ⋯」——删除是危险项，进菜单置底并加分隔线。
    // 整列的门禁是「两位里至少有一位」：只有 update 的人不该看见 ⋯（里面只有删除），
    // 只有 delete 的人也不该因为编辑钮缺席而连 ⋯ 都没有。
    { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, g: EnvGroup) => (canUpdate || canDelete) && (
      <RowActions testId="env-group-row-actions"
        primary={canUpdate ? { label: "编辑", testId: "env-group-edit", onClick: () => open(g) } : undefined}
        items={canDelete ? [{
          key: "del", label: "删除", danger: true, testId: "env-group-del",
          // 分隔线画在「编辑」与「删除」之间；只有删除位、没有编辑位时上面没有主操作，
          // 这条线就变成孤立菜单顶上的一道空线，所以跟着 canUpdate 走。
          separatorBefore: canUpdate,
          onClick: () => void remove(g),
        }] : []} />
    ) },
  ], colPref);

  return (
    <div data-testid="env-groups-panel">
      <Space style={{ marginBottom: 8 }}>
        <Typography.Title level={5} style={{ margin: 0 }}>环境组</Typography.Title>
        {canCreate && (
          <Button size="small" icon={<PlusOutlined />} data-testid="env-group-new"
            onClick={() => open(null)}>新建环境组</Button>
        )}
      </Space>
      {err && <Alert type="error" showIcon message={err} style={{ marginBottom: 8 }} />}
      <ListToolbar projectId={projectId} viewType="env_group" filter={advFilter}
        onFilterChange={setAdvFilter} allColumns={ENV_GROUP_COL_CHOICES}
        quickSearch
        columnPref={colPref} onColumnPrefChange={setColPref}
        canSaveView={canSaveView} canDeleteView={canDeleteView} />
      <Table rowKey="id" size="small" loading={loading} pagination={false} dataSource={groups}
        // 三种空法说三种话：取失败/被筛空/真没有——挤在同一句「还没有」里就是拿空态骗人。
        // D417：三种空态各带把手——被筛空的人递「清除筛选」，真没有的人递「新建环境组」
        // （复用工具栏旁边那枚的同一个 open(null)）。「清除筛选」是读动作，不看任何写位。
        locale={{ emptyText: err
          ? <EmptyState compact variant="error" title="环境组没取到，以上方的加载失败提示为准" />
          : !isFilterEmpty(advFilter)
            ? <EmptyState compact variant="filtered" title="当前筛选条件下没有匹配的环境组"
                primary={<Button size="small" data-testid="env-group-empty-clear"
                  onClick={() => setAdvFilter(emptyFilter())}>清除筛选</Button>} />
            : <EmptyState compact variant="first" title="还没有环境组"
                primary={canCreate && (
                  <Button size="small" type="primary" icon={<PlusOutlined />}
                    data-testid="env-group-new-empty" onClick={() => open(null)}>新建环境组</Button>
                )} /> }} columns={cols} />
      <ModalShell open={modal !== null} onCancel={() => setModal(null)} centered size="md"
        title={modal?.editing ? "编辑环境组" : "新建环境组"} okText="保存" cancelText="取消"
        okButtonProps={{ loading: busy, "data-testid": "env-group-save" }} onOk={() => void submit()}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Input placeholder="组名" value={name} onChange={(e) => setName(e.target.value)} />
          <Input.TextArea rows={2} placeholder="说明" value={description}
            onChange={(e) => setDescription(e.target.value)} />
          <Select mode="multiple" style={{ width: "100%" }} value={envIds} onChange={setEnvIds}
            optionFilterProp="label" placeholder="选择环境"
            options={envs.map((e) => ({ value: e.id, label: e.name }))} />
        </Space>
      </ModalShell>
    </div>
  );
}
