// 用户组接进信息架构（G3 / 计划 6.4）：平台设置页里直接进「组织 → 用户组」。
//
// 此前用户组只藏在「组织」列表某一行的 ⋯ 菜单里（OrgTab），没有自己的入口——
// 找它的人要先知道"用户组住在组织下面"。这一页把这条路径摆平：选组织 → 看组列表
// （名称 / 说明 / 组员数 / 管理位），管理动作整套复用 OrgGroupDrawer，不再造一份
// 编辑界面（两份编辑 = 两份会漂移的校验）。
//
// 词表纪律：管理位的称呼只从 ORG_CAP_OPTIONS 推导（与 OrgGroupDrawer 的 CAP_LABEL
// 同源同法），这一页不另抄一份中文映射；词表外的 token 原样显示，不编名字。
// 范围列（用户组作用于哪些项目）是 G26 / P1，本页不开。
//
// 授权口径（后端 org_group_list 逐请求复核）：组列表要求对该组织持有
// 「管用户组」位（系统管理员 / ORG_ADMIN / 持位组员）。没有这枚位的组织照旧出现在
// 选择器里，但读组列表必然 403——所以选中它时如实说读不到，而不是演成「还没有用户组」。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Button, Modal, Select, Space, Tag, Typography } from "antd";
import type { ColumnsType } from "antd/es/table";
import { ReloadOutlined } from "../ui/icons";
import AdminTable from "../ui/AdminTable";
import { rowSelBatch } from "../ui/batchMenu";
import EmptyState from "../ui/EmptyState";
import ListPanel from "../ui/ListPanel";
import { useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import { FilterBar } from "../ui/Toolbar";
import { ORG_CAP, ORG_CAP_OPTIONS, hasCap, orgApi, type OrgGroupRow, type OrgItem } from "../api/org";
import OrgGroupDrawer from "./OrgGroupDrawer";

const CAP_LABEL: Record<string, string> = Object.fromEntries(
  ORG_CAP_OPTIONS.map((o) => [o.value, o.label]),
);

export default function UserGroupsTab() {
  const [orgs, setOrgs] = useState<OrgItem[]>([]);
  const [orgErr, setOrgErr] = useState<string | null>(null);
  const [orgId, setOrgId] = useState<string | null>(null);
  const [groups, setGroups] = useState<OrgGroupRow[]>([]);
  const [groupErr, setGroupErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);

  const loadOrgs = useCallback(async (): Promise<void> => {
    try {
      const r = await orgApi.list();
      setOrgs(r.items);
      setOrgErr(null);
      // 默认停在第一个读得到组列表的组织；一个都没有时保持未选中（选择器自己会说没有）。
      setOrgId((cur) => cur && r.items.some((o) => o.id === cur) ? cur
        : (r.items.find((o) => hasCap(o, ORG_CAP.group))?.id ?? r.items[0]?.id ?? null));
    } catch (e) {
      setOrgErr((e as Error).message);
    }
  }, []);

  useEffect(() => { void loadOrgs(); }, [loadOrgs]);

  const loadGroups = useCallback(async (): Promise<void> => {
    if (!orgId) { setGroups([]); setGroupErr(null); return; }
    // 没有「管用户组」位就不发这次请求：后端 org_group_list 逐请求复核同一枚位，
    // 打过去必然 403。留一个恒 403 的请求会把「没权限」演成「系统报错」（LicenseSection 同族）。
    if (!orgs.some((o) => o.id === orgId && hasCap(o, ORG_CAP.group))) {
      setGroups([]);
      setGroupErr("你在该组织没有「" + CAP_LABEL[ORG_CAP.group] + "」位，组列表不可读");
      return;
    }
    setLoading(true);
    try {
      setGroups((await orgApi.groups(orgId)).items);
      setGroupErr(null);
    } catch (e) {
      setGroups([]);
      setGroupErr((e as Error).message);
    } finally { setLoading(false); }
  }, [orgId, orgs]);

  useEffect(() => { void loadGroups(); }, [loadGroups]);

  const org = useMemo(() => orgs.find((o) => o.id === orgId) ?? null, [orgs, orgId]);
  // 抽屉要的是完整 OrgItem（orgApi.groups 按 org.id 拉数）；没有组管理位时不打开——
  // 抽屉里每个请求都会 403，开一扇必 403 的门比不给按钮坏。
  const canManage = org !== null && hasCap(org, ORG_CAP.group);

  // 勾选列全站统一（2026-12-11）：换组织就清空勾选——组列表整体换了一批行。
  const sel = useRowSelect<OrgGroupRow>({
    rows: groups, getId: (g) => g.id, testIdPrefix: "usergroup", resetKey: orgId ?? "",
  });
  const [batchBusy, setBatchBusy] = useState(false);

  /** 批量删除：后端只有单行 /system/orgs/groups/delete，逐条串行发并逐条记账。 */
  const batchRemove = (): void => {
    const targets = groups.filter((g) => sel.selected.includes(g.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "删除选中的 " + targets.length + " 个用户组？组员关系一并清掉。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (g) => orgApi.removeGroup(g.id).then(() => undefined),
            (g) => g.id, (g) => g.name);
          announceBatch(res, "已删除");
          sel.clear();
          await loadGroups();
        } finally { setBatchBusy(false); }
      },
    });
  };

  const cols: ColumnsType<OrgGroupRow> = [
    { title: "名称", dataIndex: "name", key: "name", render: (v: string) => <Typography.Text strong>{v}</Typography.Text> },
    {
      title: "说明", dataIndex: "description", key: "desc",
      render: (v: string | null) => <span className="tp-text-sm">{v || "—"}</span>,
    },
    { title: "组员", dataIndex: "member_count", key: "mc", width: 80 },
    {
      title: "管理位", dataIndex: "perms", key: "perms",
      render: (v: string[]) => (v.length
        ? <Space size={4} wrap>{v.map((p) => <Tag key={p}>{CAP_LABEL[p] ?? p}</Tag>)}</Space>
        : <span className="tp-text-sm">只读</span>),
    },
    {
      // 唯一动作是「管理」——整套编辑/组员都住在复用的 OrgGroupDrawer 里，
      // 行内不再摊第二套动作（单个动作按规范 §3 不包菜单）。钮开的是本组织的
      // 组管理抽屉（抽屉管整组集合），testId 按行给只是让测试锚点唯一。
      title: "", key: "ops", width: 96, render: (_: unknown, r: OrgGroupRow) => (
        canManage
          ? <Button size="small" data-testid={"user-groups-manage-" + r.id}
              onClick={() => setDrawerOpen(true)}>管理</Button>
          : <span className="tp-text-sm">—</span>
      ),
    },
  ];

  return (
    <div data-testid="user-groups-tab" className="tp-fill-body">
      <ListPanel toolbar={(<>
        <FilterBar actions={(
          <Button icon={<ReloadOutlined />} aria-label="刷新" data-testid="user-groups-refresh"
            loading={loading} onClick={() => { void loadOrgs(); void loadGroups(); }}>刷新</Button>
        )}>
          <Select style={{ minWidth: 240 }} placeholder="选择组织" data-testid="user-groups-org"
            value={orgId ?? undefined} onChange={(v: string) => setOrgId(v)}
            options={orgs.map((o) => ({
              value: o.id,
              label: o.name + (hasCap(o, ORG_CAP.group) ? "" : "（无「" + CAP_LABEL[ORG_CAP.group] + "」位）"),
            }))} />
        </FilterBar>
        {orgErr && <Typography.Text type="danger" data-testid="user-groups-org-error">{orgErr}</Typography.Text>}
        {groupErr && (
          <Typography.Text type="danger" data-testid="user-groups-error">{groupErr}</Typography.Text>
        )}
      </>)}>
      {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：没管理位时勾选照样出现，
          但动作退化为真能用的「导出所选」，不摆一枚点了必然 403 的「批量删除」。 */}
      <AdminTable<OrgGroupRow> rowKey="id" dataSource={groups}
        batchMenu={rowSelBatch(sel.bulk, canManage
          ? [{ key: "remove", label: "批量删除", danger: true, testId: "usergroup-batch-remove", onClick: batchRemove }]
          : [{
            key: "export", label: "导出所选", testId: "usergroup-batch-export",
            onClick: () => exportRowsCsv(groups.filter((g) => sel.selected.includes(g.id)), cols, "用户组"),
          }], "usergroup-batch-bar", batchBusy)}
        onRow={(r) => ({ "data-testid": "user-groups-row-" + r.id } as React.HTMLAttributes<HTMLTableRowElement>)}
        rowSelection={sel.rowSelection}
        columns={cols}
        locale={{ emptyText: groupErr
          ? <EmptyState compact variant="error" title="用户组没取到，以上方的加载失败提示为准" />
          // orgErr 必须先判：组织没取到时 orgId 同样是 null，直接落进下面那一支就会把
          // 「取不到组织」演成「平台还没有组织」——同一屏上错误条与空态各说一套。
          : orgErr
            ? <EmptyState compact variant="error" title="组织没取到，以上方的加载失败提示为准" />
            : !orgId
              // 走到这里只剩一个成因：一个组织都没有（loadOrgs 一有返回就必置 orgId）。
              // 原先写「先选择一个组织」是撒谎的空态——选择器里根本没有可选的组织，
              // 把手也就无处可点。组织在 /orgs 建，所以把手指向那页（navTargets 契约钉得住它）。
              ? <EmptyState compact variant="first" title="还没有组织，用户组挂在组织下"
                  primary={<Link to="/orgs" data-testid="user-groups-empty-go-orgs">去组织页新建</Link>} />
              // 把手复用抽屉顶部那枚「新建用户组」（同一个 openCreate 语义，不另造表单）：
              // 开抽屉不等于替用户建组，建不建仍在抽屉里由人确认——所以它不是假门。
              // 没管理位就不给（后端 org_group_list 逐请求复核同一枚位）。
              : <EmptyState compact variant="first" title="这个组织还没有用户组"
                  primary={canManage && (
                    <Button type="primary" data-testid="user-groups-empty-create"
                      onClick={() => setDrawerOpen(true)}>新建用户组</Button>
                  )} /> }} />
      </ListPanel>

      {/* 编辑整套复用 OrgGroupDrawer（org-group-* 测试锚点随抽屉原样生效）。 */}
      <OrgGroupDrawer org={canManage && drawerOpen ? org : null}
        onClose={() => setDrawerOpen(false)} onChanged={() => void loadGroups()} />
    </div>
  );
}
