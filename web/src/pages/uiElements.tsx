// 元素库骨架页（§11.4.11，T13）：只解锁导航并展示**真实数据**，不做假按钮。
// 契约（nav.spec.mjs 钉死，T14 替换本文件时必须保留）：
//   ① 根节点 data-testid="page-ui-elements"；② PageHead 标题「元素库」（每页恰好一个
//   .tp-page-title，nav.spec 用 strict-mode toHaveText）。
// T14 交付完整功能（模块树、新建弹窗、回收站、引用检测删除）；骨架阶段这里只有
// 真实列表 + 诚实空态，没有任何写入口——不给点了没反应的按钮。
import { useCallback, useEffect, useState } from "react";
import { Empty, Table, Tag, Typography } from "antd";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { uiApi } from "../api/ui";
import { fmtTime } from "../shared/timefmt";
import type { components } from "../api/schema";

// 行类型直接引生成物（与 scene.ts 口径一致：字段一改这里先编译报错）。
type Row = components["schemas"]["UiElementOut"];

// 定位方式词表 = 后端 ELEMENT_TYPES 全集（id/css/xpath/text/name，R100：§4.4 表 5 个，
// 第 6 种待业主点名 D2）。这里逐一对色，**不留词表外的键**——多一个 `test_id` 之类
// 的键就是给界面挂一个后端给不出的类型，读代码的人会以为它存在。
const LOCATOR_COLOR: Record<string, string> = {
  id: "green", css: "blue", xpath: "purple", text: "cyan", name: "orange",
};

function ElementsList() {
  const { project } = useAuth();
  const pid = project!.id;
  const [rows, setRows] = useState<Row[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await uiApi.listElements({ project_id: pid, size: 200 });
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
            description="还没有元素——新建元素入口在本批次（1C）随后开放" />
        ) }}
        columns={[
          { title: "名称", dataIndex: "name", render: (v: string) => (
            <span data-testid="ui-element-row-name">{v}</span>) },
          { title: "定位方式", dataIndex: "locator_type", width: 110, render: (v: string) => (
            <Tag color={LOCATOR_COLOR[v] ?? "default"}>{v}</Tag>) },
          { title: "表达式", dataIndex: "locator", ellipsis: true },
          { title: "关联用例数", dataIndex: "used_by", width: 100 },
          { title: "更新时间", key: "upd", width: 150, render: (_, r) => (
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
            </Typography.Text>) },
        ]}
      />
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        共 {rows.length} 条 · 模块树 / 新建 / 回收站在本批次（1C）随后开放
      </Typography.Text>
    </>
  );
}

export default function UiElementsPage() {
  const { project } = useAuth();
  return (
    <div data-testid="page-ui-elements">
      <PageHead title="元素库" />
      <ProjectGate>{project ? <ElementsList /> : null}</ProjectGate>
    </div>
  );
}
