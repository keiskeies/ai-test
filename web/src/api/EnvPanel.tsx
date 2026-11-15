// 环境下拉 + 环境与全局配置管理（§7.5 分层变量）。
// 变量优先级：请求内写死 > 环境 vars > 项目全局配置；这里把两层都摊开，避免用户猜哪层生效。
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert, Button, Col, Empty, Input, InputNumber, List, Modal, Row, Select, Space, Tabs, Tag,
  Tooltip, Typography, message,
} from "antd";
import { DeleteOutlined, PlusOutlined, SettingOutlined } from "@ant-design/icons";
import { del, get, patch, post } from "./client";
import { PairTable } from "./RequestEditor";
import type { Pair } from "./req";
import type { EnvRow, Page } from "./api";

type Rows = Pair[];
const toRows = (ps: unknown): Rows => (Array.isArray(ps) ? (ps as Pair[]).map((p) => [p[0] ?? "", p[1] ?? ""]) : []);
const toPairs = (rs: Rows): Pair[] => rs.filter((p) => p[0].trim() !== "").map((p) => [p[0].trim(), p[1]]);
const sortEnvs = (xs: EnvRow[]) => [...xs].sort((a, b) => a.position - b.position || a.name.localeCompare(b.name));

interface DraftEnv {
  id: string | null;
  name: string;
  position: number;
  vars: Rows;
  headers: Rows;
  timeout_ms: number | null;
}

const blankEnv = (position: number): DraftEnv => ({
  id: null, name: "", position, vars: [["", ""]], headers: [["", ""]], timeout_ms: null,
});
const draftFrom = (e: EnvRow): DraftEnv => ({
  id: e.id,
  name: e.name,
  position: e.position,
  vars: (() => { const v = toRows((e.config ?? {}).vars); return v.length ? v : [["", ""]]; })(),
  headers: (() => { const v = toRows((e.config ?? {}).headers); return v.length ? v : [["", ""]]; })(),
  timeout_ms: typeof (e.config ?? {}).timeout_ms === "number" ? ((e.config ?? {}).timeout_ms as number) : null,
});

export default function EnvSelect({ projectId, value, onChange, canManage, canCreate }: {
  projectId: string;
  value: string | null;
  onChange: (id: string | null) => void;
  canManage: boolean;
  canCreate: boolean;
}) {
  const [envs, setEnvs] = useState<EnvRow[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async (): Promise<EnvRow[]> => {
    setLoading(true);
    try {
      const r = await get<Page<EnvRow>>("/envs?project_id=" + encodeURIComponent(projectId) + "&size=200",
        { silent: true });
      const items = sortEnvs(r.items);
      setEnvs(items);
      return items;
    } catch {
      setEnvs([]);
      return [];
    } finally {
      setLoading(false);
    }
  }, [projectId]);

  // 默认选中第一个环境：项目里配好环境后开箱即用，不用每次手选
  useEffect(() => {
    void (async () => {
      const items = await load();
      if (value === null && items.length) onChange(items[0].id);
      if (value && !items.some((e) => e.id === value)) onChange(items.length ? items[0].id : null);
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  return (
    <>
      <Tooltip title="调试时使用的环境：变量与公共请求头来自这里">
        <Space.Compact block style={{ width: 236 }}>
          <Select
            data-testid="env-select" style={{ flex: 1 }} value={value ?? undefined} loading={loading}
            placeholder={envs.length ? "环境" : "还没有环境"}
            options={envs.map((e) => ({ value: e.id, label: e.name }))}
            onChange={(v) => onChange(v)}
          />
          <Tooltip title="管理环境与变量">
            <Button data-testid="env-manage" icon={<SettingOutlined />} onClick={() => setOpen(true)} />
          </Tooltip>
        </Space.Compact>
      </Tooltip>
      <EnvManager
        open={open} onClose={() => setOpen(false)} projectId={projectId}
        envs={envs} onReload={load} canManage={canManage} canCreate={canCreate}
        selected={value} onSelect={onChange}
      />
    </>
  );
}

function EnvManager({ open, onClose, projectId, envs, onReload, canManage, canCreate, selected, onSelect }: {
  open: boolean;
  onClose: () => void;
  projectId: string;
  envs: EnvRow[];
  onReload: () => Promise<EnvRow[]>;
  canManage: boolean;
  canCreate: boolean;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const [tab, setTab] = useState("env");
  const [draft, setDraft] = useState<DraftEnv | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!open) { setDraft(null); return; }
    const cur = envs.find((e) => e.id === selected) ?? envs[0];
    setDraft(cur ? draftFrom(cur) : envs.length ? null : blankEnv(0));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  async function save() {
    if (!draft) return;
    const name = draft.name.trim();
    if (!name) { message.warning("环境名必填"); return; }
    setSaving(true);
    try {
      const config: Record<string, unknown> = { vars: toPairs(draft.vars), headers: toPairs(draft.headers) };
      if (draft.timeout_ms && draft.timeout_ms > 0) config.timeout_ms = draft.timeout_ms;
      if (draft.id) {
        await patch<EnvRow>("/envs/" + draft.id, { project_id: projectId, name, position: draft.position, config });
        message.success("环境已保存");
      } else {
        const out = await post<EnvRow>("/envs", { project_id: projectId, name, position: draft.position, config });
        onSelect(out.id);
        message.success("环境已创建并选中");
      }
      await onReload();
    } catch { /* toast */ } finally { setSaving(false); }
  }

  function remove(e: EnvRow) {
    Modal.confirm({
      title: "删除环境？",
      content: `「${e.name}」的变量与请求头会一并删除，接口与用例不受影响（改用其它环境即可）。`,
      okText: "删除", okButtonProps: { danger: true }, cancelText: "取消",
      onOk: async () => {
        try {
          await del("/envs/" + e.id, { project_id: projectId });
          message.success("已删除");
          const items = await onReload();
          if (selected === e.id) onSelect(items.length ? items[0].id : null);
          if (draft?.id === e.id) setDraft(null);
        } catch { /* toast */ }
      },
    });
  }

  return (
    <Modal open={open} onCancel={onClose} width={920} destroyOnHidden title="环境与全局配置"
      footer={<Button type="primary" data-testid="env-close" onClick={onClose}>完成</Button>}
    >
      <Tabs activeKey={tab} onChange={setTab} items={[
        { key: "env", label: "环境", children: (
          <Row gutter={16}>
            <Col span={8}>
              <Space direction="vertical" style={{ width: "100%" }} size={8}>
                <List size="small" bordered
                  dataSource={envs}
                  locale={{ emptyText: <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="还没有环境" /> }}
                  renderItem={(e) => (
                    <List.Item
                      data-testid="env-item"
                      style={{
                        cursor: "pointer",
                        background: draft?.id === e.id || (!draft && e.id === selected) ? "#f2f6ff" : undefined,
                        paddingLeft: 8,
                      }}
                      onClick={() => setDraft(draftFrom(e))}
                      actions={canManage ? [
                        <Tooltip key="d" title="删除环境">
                          <Button size="small" type="text" danger icon={<DeleteOutlined />}
                            data-testid="env-delete" aria-label={"删除环境-" + e.name}
                            onClick={(ev) => { ev.stopPropagation(); remove(e); }} />
                        </Tooltip>,
                      ] : []}
                    >
                      <Space>
                        <Typography.Text>{e.name}</Typography.Text>
                        {e.id === selected && <Tag color="blue">当前</Tag>}
                      </Space>
                    </List.Item>
                  )}
                />
                {canCreate && (
                  <Button block icon={<PlusOutlined />} data-testid="env-new"
                    onClick={() => setDraft(blankEnv(envs.length ? Math.max(...envs.map((x) => x.position)) + 1 : 0))}>
                    新建环境
                  </Button>
                )}
              </Space>
            </Col>
            <Col span={16}>
              {!draft ? (
                <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="选择左侧环境进行编辑" />
              ) : (
                <Space direction="vertical" style={{ width: "100%" }} size={10}>
                  <Space wrap>
                    <Input data-testid="env-name" style={{ width: 220 }} maxLength={200}
                      placeholder="环境名，如 测试环境" value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                    <Tooltip title="序号小的排在前面，默认选中最小的那个">
                      <InputNumber data-testid="env-position" min={0} max={999} style={{ width: 110 }}
                        addonBefore="#" value={draft.position}
                        onChange={(v) => setDraft({ ...draft, position: Number(v ?? 0) })} />
                    </Tooltip>
                    <Tooltip title="请求未单独设置超时时使用；留空用请求自己的超时">
                      <InputNumber data-testid="env-timeout" min={0} max={120000} step={500} style={{ width: 170 }}
                        addonBefore="超时" addonAfter="ms" value={draft.timeout_ms}
                        onChange={(v) => setDraft({ ...draft, timeout_ms: v == null ? null : Number(v) })} />
                    </Tooltip>
                    {(canCreate || canManage) && (
                      <Button type="primary" data-testid="env-save" loading={saving} onClick={() => void save()}>
                        保存环境
                      </Button>
                    )}
                  </Space>
                  <Tabs size="small" items={[
                    { key: "vars", label: `变量（${toPairs(draft.vars).length}）`, children: (
                      <PairTable idPrefix="env-var" rows={draft.vars} onChange={(v) => setDraft({ ...draft, vars: v })}
                        ro={false} kPh="变量名，如 base_url" vPh="值，如 http://127.0.0.1:9999" />
                    ) },
                    { key: "headers", label: `公共请求头（${toPairs(draft.headers).length}）`, children: (
                      <PairTable idPrefix="env-header" rows={draft.headers} onChange={(v) => setDraft({ ...draft, headers: v })}
                        ro={false} kPh="Header 名，如 Authorization" vPh="值，可写 Bearer ${token}" />
                    ) },
                  ]} />
                  <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                    在 URL、参数、请求头、断言里用 `${"{"}变量名{"}"}` 引用；同名时这里覆盖全局配置。
                  </Typography.Text>
                </Space>
              )}
            </Col>
          </Row>
        ) },
        { key: "global", label: "项目全局配置", children: <GlobalConfig projectId={projectId} canManage={canManage} /> },
      ]} />
    </Modal>
  );
}

function GlobalConfig({ projectId, canManage }: { projectId: string; canManage: boolean }) {
  const [scopes, setScopes] = useState<Record<string, unknown>>({ VAR: [], HEADER: [], ASSERT: [], EXTRACT: [] });
  const [vars, setVars] = useState<Rows>([["", ""]]);
  const [headers, setHeaders] = useState<Rows>([["", ""]]);
  const [saving, setSaving] = useState<"VAR" | "HEADER" | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await get<{ scopes: Record<string, unknown> }>(
        "/envs/global-config?project_id=" + encodeURIComponent(projectId), { silent: true });
      setScopes(r.scopes);
      const v = toRows(r.scopes.VAR); setVars(v.length ? v : [["", ""]]);
      const h = toRows(r.scopes.HEADER); setHeaders(h.length ? h : [["", ""]]);
    } catch { /* toast */ }
  }, [projectId]);
  useEffect(() => { void load(); }, [load]);

  async function saveScope(scope: "VAR" | "HEADER", rows: Rows) {
    setSaving(scope);
    try {
      await post("/envs/global-config", { project_id: projectId, scope_type: scope, items: toPairs(rows) });
      message.success(scope === "VAR" ? "全局变量已保存" : "全局请求头已保存");
      await load();
    } catch { /* toast */ } finally { setSaving(null); }
  }

  const assertCount = toRows(scopes.ASSERT).length + toRows(scopes.EXTRACT).length;
  return (
    <Space direction="vertical" style={{ width: "100%" }} size={10}>
      <Alert type="info" showIcon data-testid="global-hint"
        message="全局配置对所有环境生效；环境里同名变量会覆盖这里。"
        description={`典型用法：base_url 这类跨环境不变的值放这里，环境里只写差异项。` +
          (assertCount ? ` 已保存 ${assertCount} 条全局断言/提取配置（1B 执行链路生效）。` : "")}
      />
      <Tabs size="small" items={[
        { key: "VAR", label: `全局变量（${toPairs(vars).length}）`, children: (
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <PairTable idPrefix="gvar" rows={vars} onChange={setVars} ro={!canManage} kPh="变量名，如 base_url" vPh="值" />
            {canManage && (
              <Button type="primary" data-testid="global-save-var" loading={saving === "VAR"}
                onClick={() => void saveScope("VAR", vars)}>保存全局变量</Button>
            )}
          </Space>
        ) },
        { key: "HEADER", label: `全局请求头（${toPairs(headers).length}）`, children: (
          <Space direction="vertical" style={{ width: "100%" }} size={8}>
            <PairTable idPrefix="ghdr" rows={headers} onChange={setHeaders} ro={!canManage} kPh="Header 名" vPh="值" />
            {canManage && (
              <Button type="primary" data-testid="global-save-header" loading={saving === "HEADER"}
                onClick={() => void saveScope("HEADER", headers)}>保存全局请求头</Button>
            )}
          </Space>
        ) },
      ]} />
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        引用写法：`${"{"}base_url{"}"}` —— 缺失变量时调试会直接报错并指出变量名，不会静默发半个 URL。
      </Typography.Text>
    </Space>
  );
}
