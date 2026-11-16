// UI 用例列表页（§11.5.4，T17 交付完整版）。
// 契约（nav.spec.mjs 钉死）：根 testid `page-ui-cases` + PageHead「UI 用例」+ ProjectGate，
// .tp-page-title 每页恰好一个。六列 = 名称 | 优先级 | 启用 | 最近结果 | 负责人 | 更新时间。
// 名称点击进详情编辑器（最近结果列读后端冗余列，debug 不回写——列表不会把过程演成结论）。
// 按钮按权限**隐藏不是禁用**（settings.spec 钉的手感）：无 ui:case:create 不渲染「新建用例」。
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Empty, Space, Table, Tag, Typography } from "antd";
import { PlusOutlined } from "@ant-design/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { get } from "../api/client";
import { uiApi } from "../api/ui";
import { ownerLabel, MEMBERS_FAILED, MEMBERS_LOADING, membersReady, type MemberLookup } from "../shared/ownerName";
import { fmtTime } from "../shared/timefmt";
import { STATUSES } from "../shared/runVocab";
import type { Page } from "../api/api";
import type { components } from "../api/schema";

type Row = components["schemas"]["UiCaseOut"];
type MemberRow = { user_id: string; account: string | null; name: string | null };

const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };

function CasesList() {
  const { project, user } = useAuth();
  const nav = useNavigate();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canCreate = can(perms, "ui:case:create");
  const [rows, setRows] = useState<Row[]>([]);
  // 成员表是「负责人」列的名字来源。三态而不是 {}：加载中/拉挂了都不能把人判成
  // 「非项目成员」（那是冤枉人），详见 shared/ownerName.ts。
  const [members, setMembers] = useState<MemberLookup>(MEMBERS_LOADING);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await uiApi.listCases({ project_id: pid, size: 200 });
      setRows(r.items);
    } catch { /* toast 已在 client 里弹 */ } finally { setLoading(false); }
  }, [pid]);
  useEffect(() => { void load(); }, [load]);
  // 负责人列要名字不是 id：成员表拉一次。失败如实标 failed（ownerLabel 会说「名字未取到」），
  // 不静默把 uuid 当名字摊出去——同 scenes.tsx 一起改的口径。
  useEffect(() => {
    setMembers(MEMBERS_LOADING);
    void (async () => {
      try {
        const m = await get<Page<MemberRow>>("/projects/" + encodeURIComponent(pid) + "/members", { silent: true });
        const map: Record<string, string> = {};
        for (const x of m.items) map[x.user_id] = x.name ?? x.account ?? x.user_id;
        setMembers(membersReady(map));
      } catch { setMembers(MEMBERS_FAILED); }
    })();
  }, [pid]);

  return (
    <>
      <Space style={{ marginBottom: 12 }}>
        {canCreate && (
          <Button type="primary" icon={<PlusOutlined />} data-testid="ui-case-new"
            onClick={() => nav("/ui/cases/new")}>
            新建用例
          </Button>
        )}
      </Space>
      <Table<Row>
        size="middle" rowKey="id" loading={loading} dataSource={rows}
        locale={{ emptyText: (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
            description={canCreate ? "还没有 UI 用例，点「新建用例」进命令编辑器"
              : "还没有 UI 用例（你没有新建权限）"} />
        ) }}
        columns={[
          { title: "名称", dataIndex: "name", render: (v: string, r) => (
            <Typography.Link data-testid="ui-case-row-name" onClick={() => nav("/ui/cases/" + r.id)}>
              {v}
            </Typography.Link>) },
          { title: "优先级", dataIndex: "priority", width: 80, render: (v: string) => (
            <Tag color={PRIO_COLOR[v] ?? "default"}>{v}</Tag>) },
          { title: "启用", dataIndex: "enabled", width: 70, render: (v: boolean) => (
            <Tag color={v ? "green" : "default"}>{v ? "启用" : "停用"}</Tag>) },
          { title: "最近结果", key: "last", width: 110, render: (_, r) => {
            if (!r.last_run_status) return <Typography.Text type="secondary">未运行</Typography.Text>;
            const m = STATUSES[r.last_run_status] ?? null;
            return <Tag color={m?.color ?? "default"}>{m?.label ?? r.last_run_status}</Tag>;
          } },
          { title: "负责人", key: "owner", width: 110, render: (_, r) => (
            <span>{ownerLabel(r.owner_id, members)}</span>) },
          { title: "更新时间", key: "upd", width: 150, render: (_, r) => (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
            </Typography.Text>) },
        ]}
      />
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        共 {rows.length} 条 · 「最近结果」只记正式执行（调试是过程，不回写结论）
      </Typography.Text>
    </>
  );
}

export default function UiCasesPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-ui-cases">
      <PageHead title="UI 用例" />
      <ProjectGate>{project ? <CasesList /> : null}</ProjectGate>
    </div>
  );
}
