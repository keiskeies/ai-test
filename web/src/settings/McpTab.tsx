// MCP 服务（§11.4.24 / §11.5.8）：列表 + 编辑抽屉形的弹窗 + 连接测试 + 工具预览。
// 治理（§9.8）：只有系统管理员能进本 Tab；env/headers 只回键名，值永远不回显。
// 状态点的三种取值各有含义：在线（最近探测/常驻会话）/ 离线（最近探测失败）/ 停用。
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Badge, Button, Descriptions, Divider, Input, Modal, Select, Space, Switch, Tag, Tooltip, Typography, message,
} from "antd";
import { PlusOutlined, ReloadOutlined } from "../ui/icons";
import AdminTable from "../ui/AdminTable";
import { rowSelBatch } from "../ui/batchMenu";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import { ApiErr, del, get, patch, post } from "../api/client";
import ListPanel from "../ui/ListPanel";
import { fmtTime } from "../shared/timefmt";
import ModalShell from "../ui/ModalShell";
import type { ColumnsType } from "antd/es/table";
import { SELECT_COL_WIDTH, useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
import { columnsScrollX } from "../shared/listFilters";
import { useNarrowColumns } from "../shared/useNarrowColumns";

export type Transport = "stdio" | "sse" | "http";

export interface McpServer {
  id: string;
  name: string;
  transport: Transport;
  command: string;
  args: string[];
  url: string;
  env_keys: string[];
  has_headers: boolean;
  enabled: boolean;
  status: "online" | "offline" | "disabled";
  tool_count: number;
  tool_effects: Record<string, string>;
  last_error: string | null;
  last_checked_at: string | null;
  last_latency_ms: number | null;
}

export interface McpTool {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
}

/** 逐行参数：去空行；stdio 的 args 一行一个（npx -y ... 拆成三行）。 */
export function parseLines(text: string): string[] {
  return text.split("\n").map((s) => s.trim()).filter(Boolean);
}

/** KEY=VALUE 逐行：忽略空行与 # 注释；没有 = 的行忽略（不静默变成空值键）。 */
export function parseKv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const s = line.trim();
    if (!s || s.startsWith("#")) continue;
    const i = s.indexOf("=");
    if (i <= 0) continue;
    out[s.slice(0, i).trim()] = s.slice(i + 1).trim();
  }
  return out;
}

/** tool_effects 文本：`工具名=read` 一行一条；写侧只接受 read，其余按 write（后端保守默认）。 */
export function parseEffects(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parseKv(text))) {
    if (v === "read" || v === "write") out[k] = v;
  }
  return out;
}

export function statusMeta(status: McpServer["status"]): { badge: "success" | "error" | "default"; label: string } {
  if (status === "online") return { badge: "success", label: "在线" };
  if (status === "disabled") return { badge: "default", label: "停用" };
  return { badge: "error", label: "离线" };
}

interface FormState {
  name: string;
  transport: Transport;
  command: string;
  argsText: string;
  url: string;
  envText: string;
  headersText: string;
  effectsText: string;
  enabled: boolean;
  clearSecrets: boolean;
}

function blankForm(): FormState {
  return {
    name: "", transport: "stdio", command: "", argsText: "", url: "",
    envText: "", headersText: "", effectsText: "", enabled: true, clearSecrets: false,
  };
}

function toForm(s: McpServer): FormState {
  return {
    name: s.name, transport: s.transport, command: s.command, argsText: s.args.join("\n"),
    url: s.url, envText: "", headersText: "",
    effectsText: Object.entries(s.tool_effects).map(([k, v]) => k + "=" + v).join("\n"),
    enabled: s.enabled, clearSecrets: false,
  };
}

// D417：这一格原来的话是「先点「测试连接」」，而它出现时预览弹窗正盖在表上——
// 指路句指的是被遮罩挡住、还要先收进行动菜单里的东西。把手直接放进空态：重新探测。
// 探测是只读动作（行主操作「工具预览」同一 handler），所以不受 canManage 门。
function ToolList({ items, busy, onReprobe }: {
  items: McpTool[]; busy: boolean; onReprobe: () => void;
}) {
  if (!items.length) {
    return (
      <EmptyState compact title="还没有发现工具"
        desc="连接通了才会列出工具；没探到就先确认服务能连上，再重新探测一次。"
        primary={(
          <Button size="small" type="primary" loading={busy}
            data-testid="mcp-tools-reprobe" onClick={onReprobe}>重新探测工具</Button>
        )} />
    );
  }
  return (
    <Space direction="vertical" size={8} style={{ width: "100%" }}>
      {items.map((t) => (
        <div key={t.name} className="tp-card" style={{ padding: "var(--tp-gap-sm) var(--tp-gap-md)" }}>
          <Space size={8} wrap>
            <Typography.Text strong>{t.name}</Typography.Text>
            <Typography.Text type="secondary" className="tp-text-sm">{t.description || "（无描述）"}</Typography.Text>
          </Space>
          <pre data-testid={"mcp-schema-" + t.name}
            style={{ margin: "6px 0 0", fontSize: 12, whiteSpace: "pre-wrap", wordBreak: "break-all" }}>
            {JSON.stringify(t.input_schema, null, 2)}
          </pre>
        </div>
      ))}
    </Space>
  );
}

export default function McpTab({ canManage }: { canManage: boolean }) {
  const [items, setItems] = useState<McpServer[]>([]);
  // 本页列表一次性返回，关键词在本地筛（不打服务端，MCP 服务量级是个位数到几十）。
  const [kw, setKw] = useState("");
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [editing, setEditing] = useState<McpServer | null>(null);
  const [form, setForm] = useState<FormState | null>(null);
  const [formErr, setFormErr] = useState<string | null>(null);
  const [preview, setPreview] = useState<{ server: McpServer; items: McpTool[] } | null>(null);
  // D856：≤1439 收「最近探测」（190）。
  // 真浏览器四档两态实测（web/.tmp/r2ss-d856-final.json）：1152 展开 958、1024 折叠 936、
  // 1024 展开 830 都装不下原 980 保底（勾选 72 + 名称 322 + transport 110 + 状态 100
  // + 工具数 90 + 最近探测 190 + 操作 96 = 980）。
  // 最近探测只是状态快照（状态列已给在线/离线），窄屏让位后保底 790 = 980 − 190，
  // 最窄 830 也过。只影响当前屏的列集：导出仍用完整 columns，用户不丢数据。
  const narrowCols = useNarrowColumns();

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const out = await get<{ items: McpServer[] }>("/mcp-servers?size=200");
      setItems(out.items);
      setFailed(false);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  function openCreate(): void {
    setEditing(null);
    setForm(blankForm());
    setFormErr(null);
  }

  function openEdit(s: McpServer): void {
    setEditing(s);
    setForm(toForm(s));
    setFormErr(null);
  }

  async function submit(): Promise<void> {
    if (!form) return;
    const name = form.name.trim();
    if (!name) { setFormErr("名称必填"); return; }
    if (form.transport === "stdio" && !form.command.trim()) { setFormErr("stdio 型必须填写启动命令"); return; }
    if (form.transport !== "stdio" && !form.url.trim()) { setFormErr("sse/http 型必须填写 URL"); return; }
    const body: Record<string, unknown> = {
      name, transport: form.transport, enabled: form.enabled,
      tool_effects: parseEffects(form.effectsText),
    };
    if (form.transport === "stdio") {
      body.command = form.command.trim();
      body.args = parseLines(form.argsText);
    } else {
      body.url = form.url.trim();
    }
    // env/headers：编辑时留空 = 保留旧值（密钥不回显，用户无法「原样提交」）；
    // 勾选「清空」才发 {}，与后端 None=保留 / {}=清空 的语义对齐。
    if (!editing || form.envText.trim() || form.clearSecrets) {
      body.env = form.envText.trim() ? parseKv(form.envText) : {};
    }
    if (!editing || form.headersText.trim() || form.clearSecrets) {
      body.headers = form.headersText.trim() ? parseKv(form.headersText) : {};
    }
    setBusy(editing ? editing.id : "__create");
    setFormErr(null);
    try {
      if (editing) {
        await patch("/mcp-servers/" + editing.id, body);
        message.success("已保存并重连");
      } else {
        await post("/mcp-servers", body);
        message.success("MCP 服务已登记");
      }
      setForm(null);
      setEditing(null);
      await load();
    } catch (e) {
      // 409 同名 / 422 校验 / 403：都按后端原话留在弹窗里，不关窗丢输入
      setFormErr(e instanceof ApiErr ? e.message : "保存失败");
    } finally {
      setBusy(null);
    }
  }

  async function test(s: McpServer): Promise<void> {
    setBusy("test:" + s.id);
    try {
      const out = await post<{ ok: boolean; latency_ms: number; tool_count: number; error: string | null }>(
        "/mcp-servers/" + s.id + "/test", {});
      if (out.ok) message.success(`连接成功：${out.tool_count} 个工具，${out.latency_ms}ms`);
      else message.error("连接失败：" + (out.error || "未知错误"));
      await load();
    } catch {
      // client 已 toast
    } finally {
      setBusy(null);
    }
  }

  async function toggle(s: McpServer, enabled: boolean): Promise<void> {
    setBusy("toggle:" + s.id);
    try {
      await post("/mcp-servers/" + s.id + "/toggle", { enabled });
      message.success(enabled ? "已启用并重连" : "已停用");
      await load();
    } catch {
      // client 已 toast
    } finally {
      setBusy(null);
    }
  }

  async function previewTools(s: McpServer): Promise<void> {
    setBusy("tools:" + s.id);
    try {
      const out = await get<{ items: McpTool[] }>("/mcp-servers/" + s.id + "/tools");
      setPreview({ server: s, items: out.items });
    } catch {
      // client 已 toast
    } finally {
      setBusy(null);
    }
  }

  async function remove(s: McpServer): Promise<void> {
    setBusy("del:" + s.id);
    try {
      await del("/mcp-servers/" + s.id);
      message.success("已删除");
      await load();
    } catch {
      // client 已 toast
    } finally {
      setBusy(null);
    }
  }

  function confirmRemove(s: McpServer): void {
    // 行内 Popconfirm 在 ⋯ 弹层里点不到，确认改成另起一层；文案逐字不动。
    Modal.confirm({
      centered: true, title: "删除后不可恢复，确定？",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: () => void remove(s),
    });
  }

  const columns: ColumnsType<McpServer> = [
    {
      title: "名称", dataIndex: "name", key: "name",
      render: (_: unknown, s: McpServer) => (
        <div>
          <Typography.Text strong>{s.name}</Typography.Text>
          {s.last_error ? (
            <Tooltip title={s.last_error}>
              <div data-testid={"mcp-error-" + s.id} className="tp-text-sm"
                style={{ color: "var(--tp-color-error, #cf1322)", maxWidth: 360,
                  overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                最近错误：{s.last_error}
              </div>
            </Tooltip>
          ) : null}
        </div>
      ),
    },
    {
      title: "transport", dataIndex: "transport", key: "transport", width: 110,
      render: (v: string) => <Tag data-testid="mcp-transport">{v}</Tag>,
    },
    {
      title: "状态", dataIndex: "status", key: "status", width: 100,
      render: (v: McpServer["status"]) => {
        const m = statusMeta(v);
        return <Badge data-testid="mcp-status" data-state={v} status={m.badge} text={m.label} />;
      },
    },
    {
      title: "工具数", dataIndex: "tool_count", key: "tool_count", width: 90,
      render: (v: number, s: McpServer) => (s.status === "disabled" || !s.tool_count ? "—" : v),
    },
    {
      title: "最近探测", dataIndex: "last_checked_at", key: "checked", width: 190,
      render: (v: string | null, s: McpServer) => (
        <span className="tp-text-sm">
          {fmtTime(v) ?? "—"}{s.last_latency_ms != null ? ` · ${s.last_latency_ms}ms` : ""}
        </span>
      ),
    },
    {
      // 2026-12-03 §3：五枚钮收成「工具预览 + ⋯」。工具预览是唯一只读动作，当主操作；
      // 测试连接 → 启停 → 编辑按查看/修改排，删除置底加分隔线。
      // 无管理位仍是「置灰」而不是藏掉（本页原有口径，测的就是这条）；请求在途靠禁用表达。
      title: "", key: "ops", width: 96, fixed: "right" as const,
      render: (_: unknown, s: McpServer) => (
        <RowActions testId="mcp-row-actions"
          primary={{
            label: "工具预览", testId: "mcp-tools-" + s.id,
            disabled: busy === "tools:" + s.id, onClick: () => void previewTools(s),
          }}
          items={[
            { key: "test", label: "测试连接", testId: "mcp-test-" + s.id,
              disabled: !canManage || busy === "test:" + s.id, onClick: () => void test(s) },
            { key: "toggle", label: s.enabled ? "停用" : "启用", testId: "mcp-toggle-" + s.id,
              disabled: !canManage || busy === "toggle:" + s.id, onClick: () => void toggle(s, !s.enabled) },
            { key: "edit", label: "编辑", testId: "mcp-edit-" + s.id,
              disabled: !canManage, onClick: () => openEdit(s) },
            { key: "del", label: "删除", testId: "mcp-del-" + s.id,
              danger: true, separatorBefore: true, disabled: !canManage,
              onClick: () => confirmRemove(s) },
          ]} />
      ),
    },
  ];

  // D856：收列在列设置之后、渲染之前；宽屏回来列还在原处。
  const shownColumns = narrowCols ? columns.filter((c) => c.key !== "checked") : columns;
  // 名称列地板 322 沿用原 980 的推导（980 − 勾选 72 − 其余定宽 586）；按当前列集现算，
  // 收掉「最近探测」后 72 + 586−190 + 322 = 790，不再写死一个不随列集缩的 980。
  const tableMinWidth = columnsScrollX(shownColumns, SELECT_COL_WIDTH, 322);

  const needle = kw.trim().toLowerCase();
  const shown = needle
    ? items.filter((x) => (x.name + " " + x.command + " " + x.url).toLowerCase().includes(needle))
    : items;

  // 勾选列全站统一（2026-12-11）：关键词一变就清空勾选——被过滤掉的行不该留在批量条里。
  const sel = useRowSelect<McpServer>({
    rows: shown, getId: (s) => s.id, testIdPrefix: "mcp", resetKey: kw,
  });
  const [batchBusy, setBatchBusy] = useState(false);

  /** 批量删除：后端只有单行 DELETE /mcp-servers/{id}，逐条串行发并逐条记账。 */
  function batchRemove(): void {
    const targets = shown.filter((s) => sel.selected.includes(s.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "删除选中的 " + targets.length + " 个 MCP 服务？删除后不可恢复。",
      okText: "删除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (s) => del("/mcp-servers/" + s.id).then(() => undefined),
            (s) => s.id, (s) => s.name);
          announceBatch(res, "已删除");
          sel.clear();
          await load();
        } finally { setBatchBusy(false); }
      },
    });
  }

  return (
    <>
      {/* 版式与「接口管理」同一套：一张面板卡 = 工具栏（左筛选 / 右动作）+ 表 + 卡底脚注。
          此前是本页自己的一行按钮 + 裸 Table，进每一页都要重新找「新建」在哪。 */}
      <ListPanel toolbar={
        <div className="tp-filterbar">
          <div className="tp-filterbar-main">
            <Input.Search allowClear data-testid="mcp-filter" placeholder="按名称 / 命令 / 地址过滤"
              style={{ width: 320 }} value={kw} onChange={(e) => setKw(e.target.value)} />
          </div>
          <div className="tp-filterbar-actions">
            <Tooltip title="刷新"><Button icon={<ReloadOutlined />} data-testid="mcp-reload"
              aria-label="刷新" onClick={() => void load()} /></Tooltip>
            <Button type="primary" icon={<PlusOutlined />} data-testid="mcp-add"
              disabled={!canManage} onClick={openCreate}>添加 MCP 服务</Button>
          </div>
        </div>
      }>
        {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：没管理位时勾选列照常出现，
            动作退化为真能用的「导出所选」——摆一枚点了必然 403 的删除钮是假门。 */}
        {failed ? (
          <div style={{ padding: 12 }}>
            <Alert type="error" showIcon data-testid="mcp-load-failed"
              message="没取到 MCP 服务列表" description="可能是网络/服务故障，稍后重试；本页仅系统管理员可读。" />
          </div>
        ) : (
          <AdminTable<McpServer> rowKey="id" loading={loading} testId="mcp-table"
            tableMinWidth={tableMinWidth} rowSelection={sel.rowSelection} columns={shownColumns} dataSource={shown}
            batchMenu={rowSelBatch(sel.bulk, canManage
              ? [{ key: "remove", label: "批量删除", danger: true, testId: "mcp-batch-remove", onClick: batchRemove }]
              : [{
                key: "export", label: "导出所选", testId: "mcp-batch-export",
                onClick: () => exportRowsCsv(shown.filter((s) => sel.selected.includes(s.id)), columns, "MCP 服务"),
              }], "mcp-batch-bar", batchBusy)}
            cardFooter={(
              <div className="tp-cardfoot">
                <Typography.Text type="secondary" className="tp-cardfoot-note tp-text-sm">
                  共 {shown.length} 个服务 · 工具以 mcp__&lt;server&gt;__&lt;tool&gt; 的名字进入 Pilot 工具箱，写类默认需审批
                </Typography.Text>
              </div>
            )}
            // D417：过滤是纯客户端（shown = items.filter），所以被它挡住的 0 条是「筛选」空态。
            // 主钮沿用本页口径「无管理位置灰而不藏」（行操作同一套），不是换一套隐藏逻辑。
            locale={{ emptyText: kw
              ? <EmptyState compact variant="filtered" title="没有匹配的服务"
                  primary={<Button size="small" data-testid="mcp-empty-clear"
                    onClick={() => setKw("")}>清除关键词</Button>} />
              : <EmptyState compact variant="first"
                  title="还没有 MCP 服务。stdio 型会拉起服务器上的命令，登记前请确认来源可信。"
                  primary={(
                    // D1641：空态把手与工具栏「添加 MCP 服务」同文案同门；一屏只留工具栏那枚 primary。
                    <Button size="small" icon={<PlusOutlined />} disabled={!canManage}
                      data-testid="mcp-add-empty" onClick={openCreate}>添加 MCP 服务</Button>
                  )} /> }} />
        )}
      </ListPanel>

      <ModalShell open={form !== null} size="md" centered title={editing ? "编辑 MCP 服务" : "添加 MCP 服务"}
        okText="保存并重连" cancelText="取消" confirmLoading={busy !== null} data-testid="mcp-form-modal"
        onCancel={() => { setForm(null); setEditing(null); }} onOk={() => void submit()} destroyOnHidden>
        {form ? (
          <Space direction="vertical" size={10} style={{ width: "100%" }}>
            {formErr ? <Alert type="error" showIcon message={formErr} data-testid="mcp-form-error" /> : null}
            <div>
              <Typography.Text strong>名称</Typography.Text>
              <Input data-testid="mcp-form-name" maxLength={100} value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })} />
            </div>
            <Space size={12} wrap>
              <div>
                <Typography.Text strong>transport</Typography.Text>
                <Select data-testid="mcp-form-transport" style={{ width: 180 }} value={form.transport}
                  onChange={(v) => setForm({ ...form, transport: v as Transport })}
                  options={[{ value: "stdio", label: "stdio（本机命令）" },
                    { value: "sse", label: "SSE（远程 URL）" }, { value: "http", label: "HTTP（远程 URL）" }]} />
              </div>
              <div>
                <Typography.Text strong>启用</Typography.Text>
                <Switch data-testid="mcp-form-enabled" checked={form.enabled}
                  onChange={(v) => setForm({ ...form, enabled: v })} />
              </div>
            </Space>
            {form.transport === "stdio" ? (
              <>
                <div>
                  <Typography.Text strong>启动命令</Typography.Text>
                  <Input data-testid="mcp-form-command" placeholder="npx / uvx / python 的绝对路径"
                    value={form.command} onChange={(e) => setForm({ ...form, command: e.target.value })} />
                </div>
                <div>
                  <Typography.Text strong>参数（一行一个）</Typography.Text>
                  <Input.TextArea data-testid="mcp-form-args" rows={3} value={form.argsText}
                    placeholder={"-y\n@modelcontextprotocol/server-filesystem\n/data"}
                    onChange={(e) => setForm({ ...form, argsText: e.target.value })} />
                </div>
              </>
            ) : (
              <div>
                <Typography.Text strong>URL</Typography.Text>
                <Input data-testid="mcp-form-url" placeholder="https://host/mcp"
                  value={form.url} onChange={(e) => setForm({ ...form, url: e.target.value })} />
              </div>
            )}
            <Divider style={{ margin: "4px 0" }} />
            <div>
              <Typography.Text strong>环境变量</Typography.Text>
              <Typography.Text type="secondary" className="tp-text-sm">
                {" "}一行一条 KEY=VALUE，加密保存、不回显
                {editing && form.envText === "" ? "；留空=保留现有" : ""}
              </Typography.Text>
              <Input.TextArea data-testid="mcp-form-env" rows={2} value={form.envText}
                placeholder={editing && editing.env_keys.length ? "已保存：" + editing.env_keys.join(", ") : "KEY=VALUE"}
                onChange={(e) => setForm({ ...form, envText: e.target.value })} />
            </div>
            {form.transport !== "stdio" ? (
              <div>
                <Typography.Text strong>请求头</Typography.Text>
                <Input.TextArea data-testid="mcp-form-headers" rows={2} value={form.headersText}
                  placeholder={editing && editing.has_headers ? "已保存请求头（不回显）；留空=保留现有" : "Authorization=Bearer ..."}
                  onChange={(e) => setForm({ ...form, headersText: e.target.value })} />
              </div>
            ) : null}
            {editing && (editing.env_keys.length > 0 || editing.has_headers) ? (
              <Space size={8}>
                <Switch size="small" data-testid="mcp-form-clear" checked={form.clearSecrets}
                  onChange={(v) => setForm({ ...form, clearSecrets: v })} />
                <Typography.Text className="tp-text-sm">清空已保存的环境变量与请求头</Typography.Text>
              </Space>
            ) : null}
            <div>
              <Typography.Text strong>逐工具权限</Typography.Text>
              <Typography.Text type="secondary" className="tp-text-sm">
                {" "}一行一条 工具名=read|write；缺省 write（ASK 模式需审批）
              </Typography.Text>
              <Input.TextArea data-testid="mcp-form-effects" rows={2} value={form.effectsText}
                placeholder={"search=read\nread_file=read"} onChange={(e) => setForm({ ...form, effectsText: e.target.value })} />
            </div>
          </Space>
        ) : null}
      </ModalShell>

      <ModalShell open={preview !== null} size="lg" centered footer={null} destroyOnHidden
        title={"工具预览 · " + (preview?.server.name ?? "")}
        onCancel={() => setPreview(null)}>
        <Descriptions size="small" column={2} style={{ marginBottom: 12 }}>
          <Descriptions.Item label="transport">{preview?.server.transport ?? ""}</Descriptions.Item>
          <Descriptions.Item label="工具数">{preview?.items.length ?? 0}</Descriptions.Item>
          <Descriptions.Item label="最近探测">{fmtTime(preview?.server.last_checked_at) ?? "—"}</Descriptions.Item>
          <Descriptions.Item label="状态">
            {preview ? statusMeta(preview.server.status).label : ""}
          </Descriptions.Item>
        </Descriptions>
        <ToolList items={preview?.items ?? []} busy={busy === "tools:" + (preview?.server.id ?? "")}
          onReprobe={() => { if (preview) void previewTools(preview.server); }} />
      </ModalShell>
    </>
  );
}
