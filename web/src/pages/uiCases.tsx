// UI 用例骨架页（§11.4.12 / §11.5.4，T13）：只解锁导航并展示**真实数据**，不做假按钮。
// 契约（nav.spec.mjs 钉死，T17 替换本文件时必须保留）：
//   ① 根节点 data-testid="page-ui-cases"；② PageHead 标题「UI 用例」（每页恰好一个
//   .tp-page-title，nav.spec 用 strict-mode toHaveText）。
// T17 交付完整功能（模块树、新建、六列完整版、进详情编辑器）；骨架阶段这里只有真实
// 列表 + 诚实空态。行**没有**「查看/编辑」入口——详情页 T17 才有内容，
// 跳过去看不到东西的链接就是假按钮（§13 纪律 1），宁可不给。
import { useCallback, useEffect, useState } from "react";
import { Empty, Table, Tag, Typography } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { uiApi } from "../api/ui";
import { fmtTime } from "../shared/timefmt";
import type { components } from "../api/schema";

type Row = components["schemas"]["UiCaseOut"];

const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };

function CasesList() {
  const { project } = useAuth();
  const pid = project!.id;
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await uiApi.listCases({ project_id: pid, size: 200 });
      setRows(r.items);
    } catch { /* toast 已在 client 里弹 */ } finally { setLoading(false); }
  }, [pid]);
  useEffect(() => { void load(); }, [load]);

  return (
    <>
      <Table<Row>
        size="middle" rowKey="id" loading={loading} dataSource={rows}
        locale={{ emptyText: (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="还没有 UI 用例——新建用例入口在本批次（1C）随后开放" />
        ) }}
        columns={[
          { title: "名称", dataIndex: "name", render: (v: string) => (
            <span data-testid="ui-case-row-name">{v}</span>) },
          { title: "优先级", dataIndex: "priority", width: 80, render: (v: string) => (
            <Tag color={PRIO_COLOR[v] ?? "default"}>{v}</Tag>) },
          { title: "启用", dataIndex: "enabled", width: 70, render: (v: boolean) => (
            <Tag color={v ? "green" : "default"}>{v ? "启用" : "停用"}</Tag>) },
          { title: "步骤数", dataIndex: "step_count", width: 80 },
          { title: "更新时间", key: "upd", width: 150, render: (_, r) => (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
            </Typography.Text>) },
        ]}
      />
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        共 {rows.length} 条 · 用例编辑器与调试面板随 T17 落地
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
