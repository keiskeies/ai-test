// D292：功能用例详情的「关联自动化用例」区块。
// 这是计划表单「自动更新状态」的写入面：没有关联，开关就没有可回填的对象。
import { useCallback, useEffect, useState } from "react";
import { Button, Input, Select, Space, Table, Typography, message } from "antd";
import type { ColumnsType } from "antd/es/table";
import { functionalApi, type AutomationLink } from "../api/functional";

const TYPE_LABELS: Record<string, string> = {
  api_case: "接口用例",
  scenario: "场景",
  ui_case: "UI 用例",
  adb_case: "ADB 用例",
};

export default function AutomationLinks({ projectId, caseId, canEdit }: {
  projectId: string; caseId: string; canEdit: boolean;
}) {
  const [items, setItems] = useState<AutomationLink[]>([]);
  const [type, setType] = useState("api_case");
  const [subjectId, setSubjectId] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const r = await functionalApi.automationLinks(projectId, caseId);
      setItems(r.items);
    } catch {
      setItems([]);
    }
  }, [projectId, caseId]);

  useEffect(() => { void load(); }, [load]);

  async function add(): Promise<void> {
    const sid = subjectId.trim();
    if (!sid) { message.warning("请填写自动化用例 ID"); return; }
    setBusy(true);
    try {
      await functionalApi.addAutomationLink(projectId, caseId, type, sid);
      setSubjectId("");
      await load();
      message.success("已关联");
    } catch (e) {
      message.error(e instanceof Error ? e.message : "关联失败");
    } finally { setBusy(false); }
  }

  async function remove(linkId: string): Promise<void> {
    try {
      await functionalApi.deleteAutomationLink(projectId, caseId, linkId);
      await load();
      message.success("已解除关联");
    } catch (e) {
      message.error(e instanceof Error ? e.message : "解除失败");
    }
  }

  const columns: ColumnsType<AutomationLink> = [
    { title: "类型", dataIndex: "subject_type", key: "type", width: 110,
      render: (v: string) => TYPE_LABELS[v] ?? v },
    { title: "对象", key: "subject", render: (_, r) => r.subject_name ?? r.subject_id },
    { title: "操作", key: "ops", width: 90,
      render: (_, r) => canEdit ? (
        <Button type="link" size="small" data-testid={"auto-link-del-" + r.id}
          onClick={() => void remove(r.id)}>解除</Button>) : null },
  ];

  return (
    <div data-testid="automation-links">
      <Space style={{ width: "100%", justifyContent: "space-between" }}>
        <Typography.Title level={5} style={{ margin: 0 }}>关联自动化用例</Typography.Title>
        {canEdit && (
          <Space>
            <Select value={type} style={{ width: 120 }} data-testid="auto-link-type"
              onChange={setType} options={Object.entries(TYPE_LABELS).map(([value, label]) => ({ value, label }))} />
            <Input value={subjectId} style={{ width: 220 }} data-testid="auto-link-subject"
              placeholder="自动化用例 ID" onChange={(e) => setSubjectId(e.target.value)} />
            <Button type="primary" loading={busy} data-testid="auto-link-add"
              onClick={() => void add()}>关联</Button>
          </Space>
        )}
      </Space>
      <Table<AutomationLink> rowKey="id" columns={columns} dataSource={items}
        pagination={false} size="small" style={{ marginTop: 10 }}
        locale={{ emptyText: "暂无关联（计划开启「自动更新状态」后不会回填本用例）" }} />
    </div>
  );
}
