// 0127 P0-3：接口定义版本历史页签（对位 MS 版本工作流）。
// 能力：列出血缘各版本行、对比两版（标量字段 + 请求顶层键）、查看某版本行、
// 创建/覆盖到指定版本（可勾选同步 CASE / MOCK / 依赖关系）、设为最新、删除版本行。
// 迁移与后端见 version_services.py（api_definition_versions / version_diff /
// set_latest / version_delete / create_version）。
import { useEffect, useState } from "react";
import { Alert, Button, Checkbox, Modal, Select, Space, Table, Tag, Typography, message } from "antd";
import EmptyState from "../ui/EmptyState";
import ModalShell from "../ui/ModalShell";
import RowActions, { type RowActionItem } from "../ui/RowActions";
import EditorField from "../ui/EditorField";
import { get, post } from "./client";
import type { ApiDef } from "./api";
import { versionApi } from "./version";

export type VersionRow = {
  id: string;
  project_id: string;
  ref_id?: string | null;
  name: string;
  protocol?: string;
  method: string;
  path: string;
  status: string;
  version: number;
  version_id?: string | null;
  version_name?: string | null;
  is_latest: boolean;
  description?: string | null;
  tags?: string[];
  created_at?: string | null;
  updated_at?: string | null;
};

type DiffOut = {
  left: VersionRow | null;
  right: VersionRow | null;
  fields: { field: string; left: unknown; right: unknown }[];
  request_changed: boolean;
  request_diff: { key: string; left?: unknown; right?: unknown }[];
};

const FIELD_LABEL: Record<string, string> = {
  name: "接口名", method: "方法", path: "路径", status: "状态", protocol: "协议",
  description: "描述", tags: "标签", version: "版本号", module_id: "所属模块",
};

function show(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (Array.isArray(v)) return v.length ? v.join("、") : "（空）";
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
}

export default function VersionHistoryTab({ def, canUpdate, canDelete, onChanged, onInspect }: {
  def: ApiDef;
  canUpdate: boolean;
  canDelete: boolean;
  onChanged: () => void;
  onInspect?: (definitionId: string) => void;
}) {
  const [rows, setRows] = useState<VersionRow[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [leftId, setLeftId] = useState<string | null>(null);
  const [rightId, setRightId] = useState<string | null>(null);
  const [diff, setDiff] = useState<DiffOut | null>(null);
  const [diffBusy, setDiffBusy] = useState(false);

  // 创建版本模态框
  const [createOpen, setCreateOpen] = useState(false);
  const [versionOpts, setVersionOpts] = useState<{ id: string; name: string; latest: boolean }[]>([]);
  const [targetVersion, setTargetVersion] = useState<string | null>(null);
  const [syncCase, setSyncCase] = useState(false);
  const [syncMock, setSyncMock] = useState(false);
  const [syncRelations, setSyncRelations] = useState(false);
  const [creating, setCreating] = useState(false);

  async function load(): Promise<void> {
    setErr(null);
    try {
      const r = await get<{ items: VersionRow[]; ref_id?: string | null; current_id?: string | null }>(
        "/api-definitions/" + encodeURIComponent(def.id) + "/versions"
        + "?project_id=" + encodeURIComponent(def.project_id), { silent: true });
      setRows(r.items ?? []);
    } catch (e) {
      setRows(null);
      setErr(e instanceof Error ? e.message : "版本历史没取到");
    }
  }

  useEffect(() => { void load(); }, [def.id, def.project_id]);

  async function openCreate(): Promise<void> {
    setTargetVersion(null); setSyncCase(false); setSyncMock(false); setSyncRelations(false);
    setCreateOpen(true);
    try {
      const r = await versionApi.list(def.project_id, { include_closed: true, current: 1, size: 200 });
      setVersionOpts(r.items.map((v) => ({ id: v.id, name: v.name, latest: v.latest })));
    } catch { setVersionOpts([]); }
  }

  async function submitCreate(): Promise<void> {
    if (!targetVersion) { message.warning("请选择目标版本"); return; }
    setCreating(true);
    try {
      await post<ApiDef>("/api-definitions/create-version", {
        project_id: def.project_id, definition_id: def.id, version_id: targetVersion,
        sync_case: syncCase, sync_mock: syncMock, sync_relations: syncRelations,
      });
      message.success("已在目标版本创建/覆盖该接口定义");
      setCreateOpen(false);
      await load();
      onChanged();
    } catch { /* client 已 toast */ } finally { setCreating(false); }
  }

  async function runDiff(): Promise<void> {
    if (!leftId || !rightId) { message.warning("请选择要对比的两个版本行"); return; }
    if (leftId === rightId) { message.warning("左右两侧选了同一个版本行"); return; }
    setDiffBusy(true);
    try {
      const r = await post<DiffOut>("/api-definitions/version-diff", {
        project_id: def.project_id, left_id: leftId, right_id: rightId,
      });
      setDiff(r);
    } catch { /* toast */ } finally { setDiffBusy(false); }
  }

  async function setLatest(row: VersionRow): Promise<void> {
    setBusy(true);
    try {
      const r = await post<{ ok: boolean; version_name?: string | null }>(
        "/api-definitions/set-latest",
        { project_id: def.project_id, definition_id: row.id });
      message.success("已设为最新" + (r.version_name ? "：" + r.version_name : ""));
      await load();
      onChanged();
    } catch { /* toast */ } finally { setBusy(false); }
  }

  function removeRow(row: VersionRow): void {
    Modal.confirm({
      centered: true,
      title: "删除这个版本行？",
      content: "只删除「" + (row.version_name ?? "未绑版本") + "」下这一条接口定义行；仍是血缘最后一行或下面还有未回收用例时后端会拒绝。",
      okText: "删除",
      okButtonProps: { danger: true },
      onOk: async () => {
        setBusy(true);
        try {
          await post("/api-definitions/" + encodeURIComponent(row.id) + "/version-delete",
            { project_id: def.project_id, definition_id: row.id });
          message.success("版本行已删除");
          await load();
          onChanged();
        } catch { /* toast */ } finally { setBusy(false); }
      },
    });
  }

  return (
    <div data-testid="version-history">
      <Space style={{ marginBottom: 12 }} wrap>
        <Button size="small" data-testid="version-refresh" onClick={() => void load()}>刷新</Button>
        {canUpdate && (
          <Button size="small" type="primary" data-testid="version-create"
            onClick={() => void openCreate()}>创建/覆盖到版本</Button>
        )}
        <Typography.Text type="secondary" className="tp-text-sm">
          同一接口血缘在各版本下各有一行；改动互不影响。
        </Typography.Text>
      </Space>
      {err != null ? (
        <Alert type="error" showIcon data-testid="version-error"
          message={"版本历史没取到：" + err}
          action={<Button size="small" onClick={() => void load()}>重试</Button>} />
      ) : rows === null ? (
        <Typography.Text type="secondary">加载中…</Typography.Text>
      ) : rows.length === 0 ? (
        <EmptyState variant="first" title="还没有版本历史" desc="这条接口还没有绑定项目版本" />
      ) : (
        <>
          <Table<VersionRow> size="small" rowKey="id" pagination={false} dataSource={rows}
            data-testid="version-history-table"
            columns={[
              { title: "版本", key: "ver", width: 140, render: (_: unknown, r: VersionRow) => (
                <Space size={4}>
                  <span>{r.version_name ?? "未绑版本"}</span>
                  {r.id === def.id && <Tag color="blue">当前</Tag>}
                  {r.is_latest && <Tag color="gold">最新</Tag>}
                </Space>
              ) },
              { title: "状态", dataIndex: "status", width: 88, render: (v: string) => <Tag>{v}</Tag> },
              { title: "版本号", dataIndex: "version", width: 72, render: (v: number) => "v" + v },
              { title: "更新时间", dataIndex: "updated_at", width: 150,
                render: (v?: string | null) => v ?? "—" },
              { title: "操作", key: "ops", width: 110, render: (_: unknown, r: VersionRow) => {
                const items: RowActionItem[] = [
                  {
                    key: "left", label: "选为左侧对比",
                    testId: "version-left-" + r.id, onClick: () => setLeftId(r.id),
                  },
                  {
                    key: "right", label: "选为右侧对比",
                    testId: "version-right-" + r.id, onClick: () => setRightId(r.id),
                  },
                ];
                if (canUpdate) items.push({
                  key: "latest", label: "设为最新",
                  testId: "version-latest-" + r.id,
                  disabled: busy || r.is_latest,
                  onClick: () => void setLatest(r),
                });
                if (canDelete) items.push({
                  key: "delete", label: "删除", danger: true, separatorBefore: true,
                  testId: "version-delete-" + r.id,
                  disabled: busy || r.id === def.id,
                  onClick: () => removeRow(r),
                });
                return (
                  <RowActions
                    primary={onInspect ? {
                      label: "查看", testId: "version-inspect-" + r.id,
                      onClick: () => onInspect(r.id),
                    } : undefined}
                    items={items} />
                );
              } },
            ]} />
          <Space style={{ marginTop: 12 }} wrap data-testid="version-diff-bar">
            <Typography.Text type="secondary" className="tp-text-sm">
              左：{leftId ? (rows.find((r) => r.id === leftId)?.version_name ?? leftId) : "未选"}
              {" "}／右：{rightId ? (rows.find((r) => r.id === rightId)?.version_name ?? rightId) : "未选"}
            </Typography.Text>
            <Button size="small" type="primary" loading={diffBusy}
              data-testid="version-diff-run" onClick={() => void runDiff()}>对比</Button>
          </Space>
          {diff && (
            <div data-testid="version-diff-result" style={{ marginTop: 12 }}>
              <Typography.Text strong>差异</Typography.Text>
              {diff.fields.length === 0 && !diff.request_changed ? (
                <Typography.Paragraph type="secondary" className="tp-text-sm">
                  两个版本行的基础字段与请求一致
                </Typography.Paragraph>
              ) : (
                <>
                  {diff.fields.length > 0 && (
                    <Table size="small" rowKey="field" pagination={false}
                      dataSource={diff.fields}
                      columns={[
                        { title: "字段", dataIndex: "field", width: 130,
                          render: (f: string) => FIELD_LABEL[f] ?? f },
                        { title: "左", dataIndex: "left", render: (v: unknown) => show(v) },
                        { title: "右", dataIndex: "right", render: (v: unknown) => show(v) },
                      ]} />
                  )}
                  {diff.request_changed && (
                    <div data-testid="version-diff-request">
                      <Typography.Text strong>请求差异</Typography.Text>
                      <Table size="small" rowKey="key" pagination={false}
                        dataSource={diff.request_diff}
                        columns={[
                          { title: "键", dataIndex: "key", width: 150 },
                          { title: "左", dataIndex: "left", render: (v: unknown) => show(v) },
                          { title: "右", dataIndex: "right", render: (v: unknown) => show(v) },
                        ]} />
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </>
      )}

      <ModalShell centered open={createOpen} destroyOnHidden size="sm"
        title="创建/覆盖到版本"
        okText="执行" cancelText="取消" confirmLoading={creating}
        okButtonProps={{ "data-testid": "version-create-ok" }}
        onOk={() => void submitCreate()} onCancel={() => setCreateOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          把当前定义复制到所选目标版本；该血缘在目标版本已有行则覆盖那一行。可同时把用例、MOCK 规则、依赖关系同步过去。
        </Typography.Paragraph>
        <EditorField label="目标版本">
          <Select data-testid="version-create-target" style={{ width: "100%" }}
            value={targetVersion ?? undefined} placeholder="选择版本"
            options={versionOpts.map((v) => ({ value: v.id, label: v.name + (v.latest ? "（最新）" : "") }))}
            onChange={(v) => setTargetVersion(v ?? null)} />
        </EditorField>
        <Space direction="vertical" style={{ width: "100%" }}>
          <Checkbox data-testid="version-create-sync-case" checked={syncCase}
            onChange={(e) => setSyncCase(e.target.checked)}>同步用例（CASE）</Checkbox>
          <Checkbox data-testid="version-create-sync-mock" checked={syncMock}
            onChange={(e) => setSyncMock(e.target.checked)}>同步 MOCK 规则</Checkbox>
          <Checkbox data-testid="version-create-sync-relations" checked={syncRelations}
            onChange={(e) => setSyncRelations(e.target.checked)}>同步依赖关系</Checkbox>
        </Space>
      </ModalShell>
    </div>
  );
}
