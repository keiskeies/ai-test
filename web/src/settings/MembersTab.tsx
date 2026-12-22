// 项目成员（§11.4.27 Tab1）。
// 弹窗里的候选查找按账号/姓名而不是让人粘 UUID：UUID 的唯一来源 /system/users 是平台权限，
// 项目管理员拿不到——所以后端开了 GET /project-member-candidates 这条项目范围内的查找。
// 「加入项目」本身不是搜索而是授权：PUT 落库角色下拉当前值（默认 MEMBER），对已存在行整体覆盖。
import { useCallback, useEffect, useState } from "react";
import AdminTable from "../ui/AdminTable";
import { Alert, Button, Modal, Popconfirm, Select, Space, Tag, Tooltip, Typography, message } from "antd";
import { PlusOutlined, ReloadOutlined, SearchOutlined } from "../ui/icons";
import type { ColumnsType } from "antd/es/table";
import { del, get, put, ApiErr } from "../api/client";
import type { CandidateRow, MemberRow, Page, RoleRow } from "../api/api";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import EmptyState from "../ui/EmptyState";
import { rowSelBatch } from "../ui/batchMenu";
import { useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import type { Option } from "../shared/listToolbar/ListToolbar";
import {
  applyColumnPrefs, emptyFilter, isFilterEmpty,
  type ColumnChoice, type FilterDoc,
} from "../shared/listFilters";
import { projectGroupsApi, type ProjectGroup } from "../api/projectGroups";

// 0130：MemberOut 新增邮箱/电话/项目用户组归属（api.ts 的 MemberRow 是旧读模型，本地扩展）。
type MemberRowOut = MemberRow & {
  email?: string | null;
  phone?: string | null;
  group_ids?: string[];
  groups?: Array<{ id: string; name: string; type: string; scope_id?: string | null; is_global?: boolean }>;
};

// D245：列设置面板要露的列（key 与下方 cols 的 key 逐字一致；ops 是操作钮，不可隐藏）。
const MEMBER_COL_CHOICES: ColumnChoice[] = [
  { key: "account", label: "账号" },
  { key: "name", label: "姓名" },
  { key: "role", label: "角色" },
  // 0130：对齐 MS Member.vue 列（ID/邮箱/电话/项目用户组）。
  // ID 与电话是 P2 元信息，默认收起（首屏可见列含勾选/操作 ≤8 纪律）。
  { key: "id", label: "ID", defaultHidden: true },
  { key: "email", label: "邮箱" },
  { key: "phone", label: "电话", defaultHidden: true },
  { key: "groups", label: "用户组" },
];

export default function MembersTab({ projectId, canManage, canSaveView, canDeleteView, selfId, onChanged }: {
  projectId: string; canManage: boolean;
  /** D245：视图写入位（search:view:create/delete）。READONLY 只有 *:read，
   *  保存按钮不该摆给他们——摆了就是点一次 403 的假门。 */
  canSaveView: boolean; canDeleteView: boolean;
  selfId: string;
  /** 成员或角色变了就通知外层重取项目 my_perms（改的是自己时按钮必须立刻跟着变） */
  onChanged?: () => void;
}) {
  const [rows, setRows] = useState<MemberRowOut[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [denied, setDenied] = useState(false);
  const [open, setOpen] = useState(false);
  const [cands, setCands] = useState<CandidateRow[]>([]);
  const [searching, setSearching] = useState(false);
  // 候选查失败与「查了但没匹配」在两行字上分开：catch 里 setCands([]) 之后，
  // notFoundContent 那句「没有匹配的用户」是对一个根本没成功的查询下的结论。
  const [searchFailed, setSearchFailed] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [role, setRole] = useState<string>("MEMBER");
  // 0130：项目用户组多选（可选；不选 = 不改动组归属，与后端 group_ids=None 语义一致）。
  const [pickedGroups, setPickedGroups] = useState<string[]>([]);
  const [groupOpts, setGroupOpts] = useState<ProjectGroup[]>([]);
  const [saving, setSaving] = useState(false);
  // D245：高级搜索条件组 + 列设置偏好（视图按项目存；成员表本身在项目作用域内）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs("member", MEMBER_COL_CHOICES.map((c) => c.key));
  // 勾选列全站统一（2026-12-11）：筛选一变就清空勾选，避免批量条上的条数与本表对不上。
  const sel = useRowSelect<MemberRowOut>({
    rows, getId: (r) => r.id, testIdPrefix: "member",
    resetKey: projectId + JSON.stringify(advFilter),
  });
  const [batchBusy, setBatchBusy] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoading(true);
    setFailed(false);
    setDenied(false);
    try {
      // D245：空条件不拼参数（URL 里不出现骗人的 filter=），非空才交给后端编 WHERE。
      const fq = isFilterEmpty(advFilter) ? "" : "?filter=" + encodeURIComponent(JSON.stringify(advFilter));
      const m = await get<{ items: MemberRowOut[] }>("/projects/" + projectId + "/members" + fq, { silent: true });
      setRows(m.items);
      const r = await get<{ items: RoleRow[] }>("/roles", { silent: true });
      // D37：自定义角色并进下拉数据源（内置在前）；读失败不拦成员页——
      // 内置角色照常可挂，只是这次刷新里看不到自定义项。
      let custom: RoleRow[] = [];
      try {
        const c = await get<{ items: { code: string; name: string; perms: string[] }[] }>(
          "/custom-roles?project_id=" + encodeURIComponent(projectId) + "&size=200", { silent: true });
        custom = c.items.map((x) => ({ code: x.code, name: x.name + "（自定义）", perms: x.perms }));
      } catch { /* 无 iam:role:read 或网络失败：内置照常用 */ }
      setRoles([...r.items, ...custom.filter((x) => !r.items.some((y) => y.code === x.code))]);
    } catch (e) {
      // 403（routes.py:123 → ensure_member → forbidden）是稳定结论：你已不是成员，刷新不会变；
      // 其余失败才是传输问题。分句口径同 schedules.tsx:362/535，只有 ApiErr.status=403 配喊权限。
      setFailed(true);
      setDenied(e instanceof ApiErr && e.status === 403);
    }
    finally { setLoading(false); }
  }, [projectId, advFilter]);

  useEffect(() => { void load(); }, [load]);

  // 打开添加弹窗时取项目用户组选项（无 project:user_group:read 或失败时不拦成员页，
  // 只是这次下拉里没有组可选）。
  useEffect(() => {
    if (!open) return;
    let alive = true;
    projectGroupsApi.list(projectId).then((r) => {
      if (alive) setGroupOpts(r.items);
    }).catch(() => { if (alive) setGroupOpts([]); });
    return () => { alive = false; };
  }, [open, projectId]);

  async function search(q: string): Promise<void> {
    setSearching(true);
    setSearchFailed(false);
    try {
      const r = await get<Page<CandidateRow>>("/project-member-candidates?project_id="
        + encodeURIComponent(projectId) + "&q=" + encodeURIComponent(q) + "&size=20", { silent: true });
      setCands(r.items);
    } catch { setCands([]); setSearchFailed(true); }
    finally { setSearching(false); }
  }

  async function add(): Promise<void> {
    if (!picked) { message.warning("先选一个用户"); return; }
    setSaving(true);
    // 同一个 PUT 在后端是两条分支：无行则建（project_services.py:274-276），
    // 有行则整体覆盖 role_code（:277-280）。候选行的 is_member 标的就是这个，
    // 所以「已添加」只在真的建行时成立——对已在项目的人喊「已添加成员」是把覆盖说成新增。
    const already = cands.find((c) => c.id === picked)?.is_member ?? false;
    try {
      // group_ids 仅在选择组时携带：不选 = 不传 = 后端 None 分支不改组归属。
      await put("/projects/" + projectId + "/members/" + picked,
        pickedGroups.length ? { role_code: role, group_ids: pickedGroups } : { role_code: role });
      message.success(already ? "该成员的角色已覆盖为「" + roleName(role) + "」" : "已添加成员");
      setOpen(false); setPicked(null); setPickedGroups([]);
      await load();
      onChanged?.();
    } catch { /* client 已 toast */ }
    finally { setSaving(false); }
  }

  const roleName = (code: string) => roles.find((r) => r.code === code)?.name ?? code;

  async function changeRole(userId: string, code: string): Promise<void> {
    try {
      await put("/projects/" + projectId + "/members/" + userId, { role_code: code });
      message.success("角色已更新");
      await load();
      onChanged?.();
    } catch { await load(); }
  }

  // D245：key 与 MEMBER_COL_CHOICES 逐字一致——applyColumnPrefs 只按 key 过滤，
  // 只写 dataIndex 的列永远藏不掉。
  const cols: Array<ColumnsType<MemberRowOut>[number] & { defaultHidden?: boolean }> = [
    { title: "账号", key: "account", dataIndex: "account", render: (v: string | null, r: MemberRowOut) => (
      <Space size={6}>
        <Typography.Text data-testid="member-account">{v ?? r.user_id.slice(0, 8)}</Typography.Text>
        {r.user_id === selfId && <Tag color="blue">我</Tag>}
      </Space>) },
    { title: "姓名", key: "name", dataIndex: "name", render: (v: string | null) => v ?? "—" },
    // 0130：ID / 邮箱 / 电话 / 项目用户组标签（对齐 MS Member.vue 列）。
    { title: "ID", key: "id", dataIndex: "user_id", width: 150, defaultHidden: true, render: (v: string) => (
      <Typography.Text className="tp-mono tp-text-sm" ellipsis={{ tooltip: v }}
        data-testid="member-id">{v}</Typography.Text>) },
    { title: "邮箱", key: "email", dataIndex: "email", width: 190, render: (v: string | null | undefined) => (
      <span data-testid="member-email" className="tp-text-sm">{v || "—"}</span>) },
    { title: "电话", key: "phone", dataIndex: "phone", width: 140, defaultHidden: true, render: (v: string | null | undefined) => (
      <span data-testid="member-phone" className="tp-text-sm">{v || "—"}</span>) },
    { title: "用户组", key: "groups", dataIndex: "groups", width: 180, render: (_: unknown, r: MemberRowOut) => (
      (r.groups ?? []).length === 0
        ? <span data-testid="member-groups" className="tp-text-sm">—</span>
        : <Space size={4} wrap data-testid="member-groups">
          {(r.groups ?? []).map((g) => <Tag key={g.id}>{g.name}</Tag>)}
        </Space>) },
    { title: "角色", key: "role", dataIndex: "role_code", width: 210, render: (v: string, r: MemberRowOut) => (
      canManage ? (
        <Select size="small" style={{ width: 180 }} value={v} data-testid="member-role"
          onChange={(c) => void changeRole(r.user_id, c)}
          options={roles.map((x) => ({ value: x.code, label: x.name }))} />
      ) : (
        <Tag data-testid="member-role-static">{roleName(v)}</Tag>
      )) },
    // D728：MS 项目成员列末列表头是「操作」（原为空字符串）。
    { title: "操作", key: "ops", width: 80, render: (_: unknown, r: MemberRowOut) => (
      canManage && (
        <Popconfirm title="把该成员移出项目？" okText="移出" cancelText="取消"
          onConfirm={() => void remove(r.user_id)}
          okButtonProps={{ danger: true, "data-testid": "member-remove-ok" } as never}>
          <Button size="small" type="text" danger data-testid="member-remove">移出</Button>
        </Popconfirm>
      )) },
  ];

  async function remove(userId: string): Promise<void> {
    try {
      await del("/projects/" + projectId + "/members/" + userId);
      message.success("已移出");
      await load();
      onChanged?.();
    } catch { await load(); }
  }

  /** 批量移出：后端只有单行 DELETE，逐条串行发并逐条记账（见 shared/batchRun.ts）。 */
  function batchRemove(): void {
    const targets = rows.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "把选中的 " + targets.length + " 人移出本项目？",
      content: "移出后他们立即失去本项目的访问权限；已分配的角色一并解除。",
      okText: "移出", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (r) => del("/projects/" + projectId + "/members/" + r.user_id).then(() => undefined),
            (r) => r.id, (r) => r.account ?? r.user_id.slice(0, 8));
          announceBatch(res, "已移出");
          sel.clear();
          await load();
          onChanged?.();
        } finally { setBatchBusy(false); }
      },
    });
  }

  return (
    <div data-testid="tab-members" className="tp-fill-tab">
      {/* D245：高级搜索三件套。条件是 WHERE（后端 MEMBER_LIST_FILTER），且始终在
          项目作用域之内；角色候选直接用本页角色词表（内置 + 自定义）。 */}
      <ListToolbar projectId={projectId} viewType="member"
        filter={advFilter} onFilterChange={setAdvFilter}
        quickSearch
        allColumns={MEMBER_COL_CHOICES} columnPref={colPref} onColumnPrefChange={setColPref}
        valueOptions={{ role_code: roles.map((x): Option => ({ value: x.code, label: x.name })) }}
        canSaveView={canSaveView} canDeleteView={canDeleteView}
        /* 一条线口径（同接口页）：人数是「看到什么」的说明放左槽，动作放右槽。
           此前这是 ListToolbar 之下的第二条工具栏——同一页两条工具栏。 */
        filters={(
          <Typography.Text type="secondary" className="tp-text-sm">
            {failed ? "成员列表没取到（见下方提示）" : loading ? "加载中…" : `本项目成员 ${rows.length} 人`}
          </Typography.Text>
        )}
        extra={(<>
          <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
            loading={loading} onClick={() => void load()} /></Tooltip>
          {canManage && (
            // 打开时把角色退回 MEMBER：弹窗文案承诺「默认 MEMBER」（:145），而 role 是
            // 组件级 state、只初始化一次——上一个人在这里被设成 READONLY 后，第二次打开
            // 仍停在 READONLY，文案却在说默认 MEMBER。destroyOnHidden 清不掉父组件的 state。
            <Button type="primary" icon={<PlusOutlined />} data-testid="member-add"
              onClick={() => { setOpen(true); setPicked(null); setRole("MEMBER"); setPickedGroups([]); void search(""); }}>添加成员</Button>
          )}
        </>)} />
      {failed && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }} message="成员列表没取到"
          description={denied ? "你已不是本项目成员或没有读取权限，刷新不会改变结论"
            : "可能是网络不通，点「刷新」重试"} />
      )}
      {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：没有管理权的人也有勾选列，
          给他们一个真能用的动作（导出所选），而不是一个点了就 403 的假「移出」。 */}
      {/* 外壳只有 AdminTable 自己那一层 tp-tablecard：此前外面又包了一层 tp-card tp-tablecard，
          双白卡双描边 + 4px 手抄 padding（2026-11-22 审计定罪）。 */}
      <AdminTable<MemberRowOut> rowKey="id" loading={loading}
        batchMenu={rowSelBatch(sel.bulk, canManage
          ? [{ key: "remove", label: "批量移出", danger: true, testId: "member-batch-remove", onClick: batchRemove }]
          : [{
            key: "export", label: "导出所选", testId: "member-batch-export",
            onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), cols, "项目成员"),
          }], "member-batch-bar", batchBusy)}
        rowSelection={sel.rowSelection}
        columns={applyColumnPrefs(cols, colPref)} dataSource={rows}
        locale={{ emptyText: failed
          // catch 里 rows 不清（与 UsersTab 不同），但首拉就失败时 rows 本就是空——
          // 这一格和「项目里真没人」长得一模一样，得说清是哪一种。
          ? <EmptyState compact variant="error"
              title="成员列表没取到，以上方的加载失败提示为准" /> : !isFilterEmpty(advFilter)
            // 带筛选的 0 条只说明「这些条件下没匹配」，不配说「还没有成员」。
            ? <EmptyState compact variant="filtered" title="当前筛选下没有匹配的成员"
                primary={<Button size="small" data-testid="member-empty-clear"
                  onClick={() => setAdvFilter(emptyFilter())}>清除筛选</Button>} />
            : <EmptyState compact variant="first" title="还没有成员"
                // D417：文案是冻结口径（"还没有成员"被测试钉着），只补把手不改口。
                // 复用卡头「添加成员」的同一串 onClick——角色重置为 MEMBER 这一步不能漏。
                primary={canManage && (
                  <Button size="small" type="primary" icon={<PlusOutlined />}
                    data-testid="member-add-empty"
                    onClick={() => { setOpen(true); setPicked(null); setRole("MEMBER"); setPickedGroups([]); void search(""); }}>添加成员</Button>
                )} /> }} />
      <Modal centered open={open} title="添加成员" data-testid="member-modal" okText="加入项目" cancelText="取消"
        okButtonProps={{ loading: saving, "data-testid": "member-add-ok" } as never}
        onOk={() => void add()} onCancel={() => setOpen(false)} destroyOnHidden>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          按账号或姓名搜索平台用户。点「加入项目」即把该人设为下方「角色」下拉当前选中的角色（每次打开都是 MEMBER）；已在项目的人点确定会覆盖其原角色（后端只在「降级唯一的项目管理员」时拦下，平台管理员不受这条限制）。
        </Typography.Paragraph>
        <Select showSearch filterOption={false}
          notFoundContent={searching ? "搜索中…" : searchFailed ? "候选用户没取到，重新输入可重试" : "没有匹配的用户"}
          style={{ width: "100%" }} placeholder="输入账号或姓名" data-testid="member-candidate"
          suffixIcon={<SearchOutlined />} onSearch={(q) => void search(q)} value={picked}
          onChange={(v) => setPicked(v)} loading={searching}
          options={cands.map((c) => ({ value: c.id, label: c.account + " · " + c.name
            + (c.is_member ? "（已在项目）" : "") }))} />
        <div style={{ marginTop: "var(--tp-gap-sm)" }}>
          <Typography.Text type="secondary">角色</Typography.Text>
          <Select style={{ width: "100%" }} value={role} data-testid="member-new-role"
            onChange={setRole} options={roles.map((x) => ({ value: x.code,
              label: <Tooltip title={(x.perms ?? []).join(" ")}>{x.name}</Tooltip> }))} />
        </div>
        <div style={{ marginTop: "var(--tp-gap-sm)" }}>
          <Typography.Text type="secondary">项目用户组（可选；不选 = 不改动该成员现有组归属）</Typography.Text>
          <Select mode="multiple" allowClear style={{ width: "100%" }} value={pickedGroups}
            data-testid="member-new-groups" placeholder="选择项目用户组"
            onChange={(v) => setPickedGroups(v as string[])}
            options={groupOpts.map((g) => ({ value: g.id, label: g.name }))}
            notFoundContent={groupOpts.length ? "没有匹配的用户组" : "没有可选的项目用户组"} />
        </div>
      </Modal>
    </div>
  );
}
