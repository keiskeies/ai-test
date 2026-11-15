// 接口详情抽屉里的用例列表：继承定义 + 按键覆盖（§7.5）+ 单用例调试。
// 覆盖层只提交「动过的键」——缺省即继承；断言是追加在定义断言之后（与后端 merge_request 对齐）。
import { useEffect, useState } from "react";
import { Alert, Button, Empty, Input, Modal, Select, Space, Table, Tag, Typography, message } from "antd";
import { BugOutlined, PlusOutlined } from "@ant-design/icons";
import { get, post } from "../api/client";
import type { ApiDef, CaseRow } from "./api";
import RequestEditor, { fromDraft, toDraft } from "./RequestEditor";
import type { Draft } from "./RequestEditor";

const PRIORITIES = ["P0", "P1", "P2", "P3"];
const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };

export default function CasePanel({ def, envId, onChanged, onCount }: {
  def: ApiDef; envId?: string | null; onChanged?: () => void;
  /** 把条数报给详情抽屉的 Tab 文案：只有本组件知道真正的列表长度 */
  onCount?: (n: number) => void;
}) {
  const [rows, setRows] = useState<CaseRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [prio, setPrio] = useState("P2");
  const [draft, setDraft] = useState<Draft>(() => toDraft(null));
  const [saving, setSaving] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const r = await get<{ items: CaseRow[] }>("/api-cases?project_id=" + encodeURIComponent(def.project_id)
        + "&definition_id=" + encodeURIComponent(def.id), { silent: true });
      setRows(r.items);
    } catch { setRows([]); } finally { setLoading(false); }
  }
  useEffect(() => { void load(); }, [def.id, def.version]);
  useEffect(() => { onCount?.(rows.length); }, [rows.length, onCount]);

  async function create() {
    const v = name.trim();
    if (!v) { message.warning("用例名不能为空"); return; }
    if (!draft.url.trim()) { message.warning("覆盖 URL 不能为空（留空则继承定义 URL）"); return; }
    setSaving(true);
    try {
      const req = fromDraft(draft);
      await post("/api-cases", {
        project_id: def.project_id, definition_id: def.id, name: v, priority: prio,
        request: { method: req.method, url: req.url, params: req.params, headers: req.headers,
                   body: req.body, timeout_ms: req.timeout_ms },
        assertions: req.assertions,
      });
      message.success("用例已创建");
      setCreating(false); setName(""); setPrio("P2"); setDraft(toDraft(null));
      await load(); onChanged?.();
    } catch { /* toast */ } finally { setSaving(false); }
  }

  async function debugOne(c: CaseRow) {
    // 单用例调试沿用页面上选中的环境：与定义调试同款语义，结果落运行记录
    try {
      const r = await post<{ ok: boolean; passed: boolean; status: number | null; error: string | null }>(
        "/api-debug", { project_id: def.project_id, case_id: c.id, env_id: envId ?? null });
      if (r.ok) message.success(`「${c.name}」${r.status} · 断言${r.passed ? "全过" : "有失败"}`);
      else message.error(r.error ?? "请求失败");
      onChanged?.();
    } catch { /* toast */ }
  }

  return (
    <div data-testid="case-panel">
      <Space style={{ justifyContent: "space-between", width: "100%", marginBottom: 8 }}>
        <Typography.Text type="secondary">
          用例继承接口的请求对象，只填要改的部分；断言追加在接口断言之后。
        </Typography.Text>
        <Button size="small" type="primary" ghost icon={<PlusOutlined />} data-testid="case-new"
          onClick={() => { setCreating(true); setDraft(toDraft(def.request ?? null)); }}>
          新建用例
        </Button>
      </Space>
      <Table size="small" rowKey="id" loading={loading} dataSource={rows}
        locale={{ emptyText: <Empty description="还没有用例" image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
        columns={[
          { title: "用例", dataIndex: "name", render: (v: string) => <Typography.Text data-testid="case-row">{v}</Typography.Text> },
          { title: "优先级", dataIndex: "priority", width: 88, render: (v: string) => <Tag color={PRIO_COLOR[v] ?? "default"}>{v}</Tag> },
          { title: "覆盖", key: "over", width: 150, render: (_: unknown, r: CaseRow) => {
              const keys = Object.keys(r.request ?? {});
              return keys.length
                ? <Tag data-testid="case-overlay">{keys.join("/")}</Tag>
                : <Tag>全继承</Tag>;
            } },
          { title: "断言", key: "as", width: 76, render: (_: unknown, r: CaseRow) => `${(r.assertions ?? []).length} 条` },
          { title: "可执行", key: "ex", width: 90, render: (_: unknown, r: CaseRow) => (
              r.effective_request ? <Tag color="green">可执行</Tag> : <Tag color="orange">缺 URL</Tag>
            ) },
          { title: "", key: "ops", width: 90, render: (_: unknown, r: CaseRow) => (
              <Button size="small" icon={<BugOutlined />} data-testid="case-debug" onClick={() => void debugOne(r)}>调试</Button>
            ) },
        ]}
      />
      <Modal open={creating} width={880} title={"新建用例 · 继承自「" + def.name + "」"}
        okText="创建" cancelText="取消" confirmLoading={saving}
        onCancel={() => setCreating(false)} onOk={() => void create()}>
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          <Alert type="info" showIcon
            message="下面是接口请求的副本：改动哪一项，执行时就用哪一项覆盖；没改的继续跟接口走。" />
          <Space wrap>
            <Input data-testid="case-name" style={{ width: 320 }} maxLength={200} value={name}
              placeholder="用例名，如「已支付订单」" onChange={(e) => setName(e.target.value)} />
            <Select style={{ width: 110 }} value={prio} options={PRIORITIES.map((p) => ({ value: p, label: p }))}
              onChange={setPrio} />
          </Space>
          <RequestEditor value={draft} onChange={setDraft}
            assertLabel="追加断言" assertHint="这些断言排在接口自带断言之后一起判定" />
        </Space>
      </Modal>
    </div>
  );
}
