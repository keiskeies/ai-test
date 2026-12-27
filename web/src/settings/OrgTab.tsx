// 组织（D269/D270）：平台级分组层——管组织、组织成员、项目归属与用户组；
// 组织只做分组，不给项目数据权限（项目可见性仍按成员制）。
//
// D270：本组件同时服务「组织管理员/组织成员的独立组织页」。按钮按后端逐行投影的
// `my_perms` 显隐（组织授权是 dynamic_perm，前端不看项目权限位）：
//   新建/删除组织 → 仅系统管理员（后端独占）；
//   改资料/管成员/管项目归属/管用户组/管缺陷状态流 → 对应组织管理位（ORG_ADMIN 天然全量）。
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Button, Form, Input, Modal, Popconfirm, Select, Space, Table, Tag, Typography, message,
} from "antd";
import type { ColumnsType } from "antd/es/table";
import DrawerShell from "../ui/DrawerShell";
import AdminTable from "../ui/AdminTable";
import { rowSelBatch } from "../ui/batchMenu";
import EmptyState from "../ui/EmptyState";
import ListPanel from "../ui/ListPanel";
import RowActions from "../ui/RowActions";
import { useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import { FilterBar } from "../ui/Toolbar";
import { get } from "../api/client";
import {
  ORG_CAP, hasCap, orgApi, type OrgItem, type OrgMemberRow, type OrgPayload, type OrgProjectRow,
} from "../api/org";
import OrgGroupDrawer from "./OrgGroupDrawer";
import DefectFlowTab from "./DefectFlowTab";

interface ProjectLite {
  id: string;
  name: string;
}

const ROLE_LABEL: Record<string, string> = {
  SYSTEM_ADMIN: "平台管理员", ORG_ADMIN: "组织管理员", ORG_MEMBER: "组织成员",
};

export default function OrgTab({ isSysAdmin }: { isSysAdmin: boolean }) {
  const [rows, setRows] = useState<OrgItem[]>([]);
  const [q, setQ] = useState("");
  const [loadErr, setLoadErr] = useState("");
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState<OrgItem | null>(null);
  const [saving, setSaving] = useState(false);
  const [form] = Form.useForm<OrgPayload>();

  const [memberOrg, setMemberOrg] = useState<OrgItem | null>(null);
  const [members, setMembers] = useState<OrgMemberRow[]>([]);
  const [account, setAccount] = useState("");
  const [role, setRole] = useState("ORG_MEMBER");

  const [projectOrg, setProjectOrg] = useState<OrgItem | null>(null);
  const [orgProjects, setOrgProjects] = useState<OrgProjectRow[]>([]);
  const [allProjects, setAllProjects] = useState<ProjectLite[]>([]);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [groupOrg, setGroupOrg] = useState<OrgItem | null>(null);
  const [flowOrg, setFlowOrg] = useState<OrgItem | null>(null);

  // 勾选列全站统一（2026-12-11）：搜索一变就清空勾选，批量条上的条数必须与眼前这张表对得上。
  const sel = useRowSelect<OrgItem>({
    rows, getId: (r) => r.id, testIdPrefix: "org", resetKey: q,
  });
  const [batchBusy, setBatchBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await orgApi.list(q);
      setRows(r.items);
      setLoadErr("");
    } catch (e) {
      setLoadErr((e as Error).message);
    }
  }, [q]);

  useEffect(() => { void load(); }, [load]);

  const openCreate = () => {
    setEditing(null);
    form.resetFields();
    setOpen(true);
  };

  const openEdit = (org: OrgItem) => {
    setEditing(org);
    form.setFieldsValue({ name: org.name, code: org.code, description: org.description ?? "" });
    setOpen(true);
  };

  const submit = async () => {
    const values = await form.validateFields();
    setSaving(true);
    try {
      if (editing) {
        await orgApi.update(editing.id, {
          name: values.name,
          description: values.description || null,
        });
        message.success("组织已更新");
      } else {
        await orgApi.create({ ...values, description: values.description || null });
        message.success("组织已创建");
      }
      setOpen(false);
      await load();
    } finally {
      setSaving(false);
    }
  };

  const remove = async (org: OrgItem) => {
    try {
      await orgApi.remove(org.id);
      message.success("组织已删除");
      await load();
    } catch {
      // 409 的文案（默认组织 / 仍有项目 / 最后一名管理员）由 client 统一提示
    }
  };

  // 删除确认原先挂在行内 Popconfirm 上；⋯ 浮层里点不到第二层气泡，改走 Modal.confirm。
  // 「组织下的项目需先移出」这句后果逐字保留。
  const confirmRemove = (org: OrgItem) => {
    Modal.confirm({
      centered: true, title: "删除组织？组织下的项目需先移出。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: () => void remove(org),
    });
  };

  /** 批量删除：后端只有单行 /system/orgs/delete，逐条串行发并逐条记账（shared/batchRun.ts）。 */
  const batchRemove = (): void => {
    const targets = rows.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "删除选中的 " + targets.length + " 个组织？组织下的项目需先移出。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (r) => orgApi.remove(r.id).then(() => undefined),
            (r) => r.id, (r) => r.name);
          announceBatch(res, "已删除");
          sel.clear();
          await load();
        } finally { setBatchBusy(false); }
      },
    });
  };

  const openMembers = async (org: OrgItem) => {    setMemberOrg(org);
    setMembers([]);
    setAccount("");
    setRole("ORG_MEMBER");
    try {
      setMembers((await orgApi.members(org.id)).items);
    } catch {
      // 403/404 已由 client 提示
    }
  };

  const addMember = async () => {
    if (!memberOrg) return;
    const acc = account.trim();
    if (!acc) {
      message.warning("先填账号");
      return;
    }
    try {
      await orgApi.setMember(memberOrg.id, acc, role);
      message.success("成员已保存");
      setAccount("");
      setMembers((await orgApi.members(memberOrg.id)).items);
      await load();
    } catch {
      // 404 账号不存在 / 409 最后一名管理员：client 统一提示
    }
  };

  const removeMember = async (m: OrgMemberRow) => {
    if (!memberOrg) return;
    try {
      await orgApi.removeMember(memberOrg.id, m.user_id);
      message.success("已移出组织");
      setMembers((await orgApi.members(memberOrg.id)).items);
      await load();
    } catch {
      // 409 最后一名管理员
    }
  };

  const openProjects = async (org: OrgItem) => {
    setProjectOrg(org);
    setOrgProjects([]);
    setPicked(undefined);
    try {
      const [mine, all] = await Promise.all([
        orgApi.projects(org.id),
        get<{ items: ProjectLite[] }>("/projects?size=200", { silent: true }),
      ]);
      setOrgProjects(mine.items);
      setAllProjects(all.items);
    } catch {
      // 403 等由 client 提示
    }
  };

  const assign = async () => {
    if (!projectOrg || !picked) {
      message.warning("先选一个项目");
      return;
    }
    try {
      await orgApi.assignProject(projectOrg.id, picked);
      message.success("项目已归档到本组织");
      setPicked(undefined);
      setOrgProjects((await orgApi.projects(projectOrg.id)).items);
      await load();
    } catch {
      // 404 项目不存在
    }
  };

  const unassign = async (p: OrgProjectRow) => {
    if (!projectOrg) return;
    try {
      await orgApi.unassignProject(projectOrg.id, p.id);
      message.success("项目已移出组织");
      setOrgProjects((await orgApi.projects(projectOrg.id)).items);
      await load();
    } catch {
      // 404 项目不在该组织
    }
  };

  const projectOptions = useMemo(
    () => allProjects.map((p) => ({ value: p.id, label: p.name })),
    [allProjects],
  );

  // 无删除权的人也有勾选列：批量动作退化为「导出所选」，导出取这里的 title / dataIndex。
  const cols: ColumnsType<OrgItem> = [
    {
      title: "组织", dataIndex: "name", key: "name",
      render: (v: string, r: OrgItem) => (
        <div>
          <Typography.Text strong>{v}</Typography.Text>
          <div className="tp-text-sm" style={{ color: "var(--tp-color-text-secondary, #8c8c8c)" }}>
            {r.code}
          </div>
        </div>
      ),
    },
    {
      title: "说明", dataIndex: "description", key: "desc",
      render: (v: string | null) => <span className="tp-text-sm">{v || "—"}</span>,
    },
    { title: "成员", dataIndex: "member_count", key: "mc", width: 80 },
    { title: "项目", dataIndex: "project_count", key: "pc", width: 80 },
    {
      title: "我的角色", dataIndex: "my_role", key: "my_role", width: 120,
      render: (v: string | null) => (v
        ? <Tag>{ROLE_LABEL[v] ?? v}</Tag>
        : <span className="tp-text-sm">—</span>),
    },
    {
      title: "状态", dataIndex: "status", key: "status", width: 90,
      render: (v: string) => <Tag color={v === "normal" ? "green" : "default"}>
        {v === "normal" ? "正常" : "停用"}
      </Tag>,
    },
    {
      // 2026-12-03 §3：六枚钮收成「成员 + ⋯」。成员最常开、且与各管理位同族，当主操作；
      // 项目/用户组/状态流/编辑按查看→修改排进菜单，删除置底 + 分隔线。
      // 门仍逐行按 my_perms 判（藏钮而不是置灰，口径不变）。
      title: "", key: "ops", width: 96, fixed: "right",
      render: (_: unknown, r: OrgItem) => (
        <RowActions testId="org-row-actions"
          primary={hasCap(r, ORG_CAP.member) ? {
            label: "成员", testId: "org-members-" + r.id, onClick: () => void openMembers(r),
          } : undefined}
          items={[
            { key: "projects", label: "项目", testId: "org-projects-" + r.id,
              onClick: () => void openProjects(r) },
            ...(hasCap(r, ORG_CAP.group) ? [{ key: "group", label: "用户组",
              testId: "org-groups-" + r.id, onClick: () => setGroupOrg(r) }] : []),
            ...(hasCap(r, ORG_CAP.defect) ? [{ key: "flow", label: "状态流",
              testId: "org-flow-" + r.id, onClick: () => setFlowOrg(r) }] : []),
            ...(hasCap(r, ORG_CAP.update) ? [{ key: "edit", label: "编辑",
              testId: "org-edit-" + r.id, onClick: () => openEdit(r) }] : []),
            ...(isSysAdmin ? [{ key: "del", label: "删除", testId: "org-delete-" + r.id,
              danger: true, separatorBefore: true,
              onClick: () => confirmRemove(r) }] : []),
          ]} />
      ),
    },
  ];

  return (
    <div data-testid="tab-orgs" className="tp-fill-body">
      {/* 与接口管理页同一套容器与左右分区（2026-11-26 统一）：一张面板卡，
          左 = 搜索，右 = 新建组织。此前搜索框与主按钮挤在同一行左侧、表裸铺无卡，
          这一页看起来像没做完。 */}
      <ListPanel toolbar={(<>
        <FilterBar actions={isSysAdmin ? (
          <Button type="primary" data-testid="org-create" onClick={openCreate}>新建组织</Button>
        ) : undefined}>
          <Input.Search allowClear placeholder="按名称/代码搜索" style={{ width: 240 }}
            data-testid="org-search" onSearch={(v) => setQ(v)} />
        </FilterBar>
        {loadErr ? <Typography.Text type="danger" data-testid="org-error">{loadErr}</Typography.Text> : null}
      </>)}>
      {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：没有删除权的人勾选照样出现，
          但动作是真能用的「导出所选」——摆一枚点了就 403 的「批量删除」等于骗人。 */}
      <AdminTable<OrgItem> rowKey="id" dataSource={rows}
        batchMenu={rowSelBatch(sel.bulk, isSysAdmin
          ? [{ key: "remove", label: "批量删除", danger: true, testId: "org-batch-remove", onClick: batchRemove }]
          : [{
            key: "export", label: "导出所选", testId: "org-batch-export",
            onClick: () => exportRowsCsv(rows.filter((r) => sel.selected.includes(r.id)), cols, "组织"),
          }], "org-batch-bar", batchBusy)}
        onRow={(r) => ({ "data-testid": "org-row-" + r.id } as React.HTMLAttributes<HTMLTableRowElement>)}
        rowSelection={sel.rowSelection}
        columns={cols}
        // D417：搜索框是服务端条件（load 依赖 q），所以被它筛空要说「筛选」而不是「还没有」。
        // 抽屉里的「还没有成员」「本组织还没有项目」不补把手：各自的入口（组织成员页签的
        // 邀请、项目抽屉上方的选择器 + 「归档到本组织」）就在同一视图里，同一条件下已渲染。
        locale={{ emptyText: loadErr
          ? <EmptyState compact variant="error" title="组织没取到，以上方的加载失败提示为准" />
          : q
            ? <EmptyState compact variant="filtered" title="当前搜索条件下没有匹配的组织"
                primary={<Button size="small" data-testid="org-empty-clear"
                  onClick={() => setQ("")}>清除搜索</Button>} />
            : <EmptyState compact variant="first" title="还没有组织"
                primary={isSysAdmin && (
                  // D1641：空态把手与工具栏「新建组织」同文案同门；一屏只留工具栏那枚 primary。
                  <Button size="small" data-testid="org-create-empty"
                    onClick={openCreate}>新建组织</Button>
                )} /> }} />
      </ListPanel>

      <Modal open={open} title={editing ? "编辑组织" : "新建组织"} okText="保存" cancelText="取消"
        confirmLoading={saving} onOk={() => void submit()} onCancel={() => setOpen(false)}
        destroyOnHidden>
        <Form form={form} layout="vertical" preserve={false}>
          <Form.Item name="name" label="名称" rules={[{ required: true, message: "组织名称必填" }]}>
            <Input data-testid="org-name" maxLength={200} placeholder="例如：研发中心" />
          </Form.Item>
          <Form.Item name="code" label="代码" rules={[
            { required: !editing, message: "组织代码必填" },
            { pattern: /^[a-z0-9][a-z0-9_-]*$/, message: "小写字母/数字开头，可含 -_" },
          ]}>
            <Input data-testid="org-code" maxLength={64} disabled={Boolean(editing)}
              placeholder="例如：rd-center" />
          </Form.Item>
          <Form.Item name="description" label="说明">
            <Input.TextArea data-testid="org-desc" maxLength={2000} rows={3} />
          </Form.Item>
        </Form>
      </Modal>

      <DrawerShell title={memberOrg ? `组织成员 · ${memberOrg.name}` : "组织成员"}
        open={Boolean(memberOrg)} onClose={() => setMemberOrg(null)} destroyOnHidden>
        <div data-testid="org-member-drawer">
          <Space style={{ marginBottom: 12 }} wrap>
            <Input placeholder="账号" style={{ width: 180 }} value={account}
              data-testid="org-member-account" onChange={(e) => setAccount(e.target.value)} />
            <Select style={{ width: 150 }} value={role} data-testid="org-member-role"
              onChange={(v) => setRole(v)} options={[
                { value: "ORG_MEMBER", label: "组织成员" },
                { value: "ORG_ADMIN", label: "组织管理员" },
              ]} />
            <Button type="primary" data-testid="org-member-add"
              onClick={() => void addMember()}>添加/调整</Button>
          </Space>
          <Table<OrgMemberRow> size="small" rowKey="id" dataSource={members} pagination={false}
            columns={[
              { title: "账号", dataIndex: "account", key: "account" },
              { title: "姓名", dataIndex: "name", key: "name" },
              {
                title: "角色", dataIndex: "role_code", key: "role", width: 140,
                render: (v: string) => <Tag>{ROLE_LABEL[v] ?? v}</Tag>,
              },
              {
                title: "操作", key: "ops", width: 100,
                render: (_: unknown, m: OrgMemberRow) => (
                  <Popconfirm title="移出这个成员？" okText="移出" cancelText="取消"
                    onConfirm={() => void removeMember(m)}>
                    <Button size="small" danger data-testid={"org-member-remove-" + m.user_id}>移出</Button>
                  </Popconfirm>
                ),
              },
            ]}
            // D417 判定（裁定 M 同族）：正当无把手——「添加/调整」（org-member-add，上方
            // :329 附近）连账号输入框与角色选择一起，在本抽屉内无条件渲染，添加组员必须
            // 先填账号，空态再递一枚钮没有独立动作可执行，只是把同一个动作画两遍。
            locale={{ emptyText: <EmptyState compact variant="first" title="还没有成员" /> }} />
        </div>
      </DrawerShell>

      <DrawerShell title={projectOrg ? `组织项目 · ${projectOrg.name}` : "组织项目"}
        open={Boolean(projectOrg)} onClose={() => setProjectOrg(null)} destroyOnHidden>
        <div data-testid="org-project-drawer">
          {projectOrg && hasCap(projectOrg, ORG_CAP.project) && (
            <Space style={{ marginBottom: 12 }} wrap>
              <Select showSearch style={{ width: 260 }} placeholder="选择要归档的项目"
                data-testid="org-project-select" value={picked} onChange={(v) => setPicked(v)}
                options={projectOptions} optionFilterProp="label" />
              <Button type="primary" data-testid="org-project-assign"
                onClick={() => void assign()}>归档到本组织</Button>
            </Space>
          )}
          <Table<OrgProjectRow> size="small" rowKey="id" dataSource={orgProjects} pagination={false}
            columns={[
              { title: "项目", dataIndex: "name", key: "name" },
              {
                title: "说明", dataIndex: "description", key: "desc",
                render: (v: string | null) => <span className="tp-text-sm">{v || "—"}</span>,
              },
              {
                title: "操作", key: "ops", width: 100,
                render: (_: unknown, p: OrgProjectRow) => (
                  projectOrg && hasCap(projectOrg, ORG_CAP.project) ? (
                    <Popconfirm title="把项目移出组织？" okText="移出" cancelText="取消"
                      onConfirm={() => void unassign(p)}>
                      <Button size="small" danger data-testid={"org-project-remove-" + p.id}>移出</Button>
                    </Popconfirm>
                  ) : <span className="tp-text-sm">—</span>
                ),
              },
            ]}
            // D417 判定（裁定 M 同族）：正当无把手——归档入口（org-project-select +
            // 「归档到本组织」org-project-assign，上方 :359 附近）就驻在同一抽屉里，对
            // 有 project 管理位者无条件渲染；无管理位者没有归档权限，空态挂钮就是假门。
            // 两个分支各挂一边都错，合起来的正确解是不挂（同 NotifySubscriptionTab 的判词）。
            locale={{ emptyText: <EmptyState compact variant="first" title="本组织还没有项目" /> }} />
        </div>
      </DrawerShell>

      <OrgGroupDrawer org={groupOrg} onClose={() => setGroupOrg(null)}
        onChanged={() => void load()} />

      <DrawerShell title={flowOrg ? `缺陷状态流模板 · ${flowOrg.name}` : "缺陷状态流模板"}
        open={Boolean(flowOrg)} onClose={() => setFlowOrg(null)} destroyOnHidden>
        {flowOrg && <DefectFlowTab orgId={flowOrg.id} />}
      </DrawerShell>
    </div>
  );
}
