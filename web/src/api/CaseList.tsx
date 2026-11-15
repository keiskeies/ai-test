// 接口详情里的用例列表（§11.4.5）：继承 + 按键覆盖 + 数据集绑定 + 单用例调试。
//
// 覆盖层只在「用户真动过」时才提交：打开新建即完全继承（overlay=null），
// 改一项就只有那一项进覆盖层——把接口的 URL 抄一遍存进用例，接口改了用例不会跟，
// 这是继承语义最容易被做错的地方。「恢复继承」走 request_unset 把键真删掉。
import { useEffect, useMemo, useState } from "react";
import { Alert, Button, Empty, Input, Modal, Popconfirm, Select, Space, Table, Tag, Typography, message } from "antd";
import { BugOutlined, DeleteOutlined, EditOutlined, PlusOutlined, RestOutlined, UndoOutlined } from "@ant-design/icons";
import { ApiErr, get, patch, post } from "../api/client";
import type { ApiDef, CaseRow, DatasetRow } from "./api";
import type { Assertion } from "./req";
import DebugPanel from "./DebugPanel";
import type { DebugResult } from "./DebugPanel";
import RequestEditor, { fromDraft, toDraft } from "./RequestEditor";
import type { Draft } from "./RequestEditor";
import { can } from "../auth/perms";
import { cleanRequest } from "./req";

const PRIORITIES = ["P0", "P1", "P2", "P3"];
const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };
const OVERLAY_KEYS = ["method", "url", "params", "headers", "body", "timeout_ms"] as const;
type OverlayKey = (typeof OVERLAY_KEYS)[number];
const KEY_LABEL: Record<string, string> = {
  method: "方法", url: "URL", params: "参数", headers: "请求头", body: "Body", timeout_ms: "超时",
};

export default function CaseList({ def, envId, perms, onChanged, onCount }: {
  def: ApiDef; envId: string | null; perms: string[];
  onChanged?: () => void; onCount?: (n: number) => void;
}) {
  const canCreate = can(perms, "api:case:create");
  const canUpdate = can(perms, "api:case:update");
  const canDelete = can(perms, "api:case:delete");
  const canDebug = can(perms, "api:debug:run");
  const [rows, setRows] = useState<CaseRow[]>([]);
  const [datasets, setDatasets] = useState<DatasetRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<CaseRow | "new" | null>(null);
  const [name, setName] = useState("");
  const [prio, setPrio] = useState("P2");
  const [dsId, setDsId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(() => toDraft(null));
  const [touched, setTouched] = useState<OverlayKey[]>([]);
  const [unset, setUnset] = useState<OverlayKey[]>([]);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<DebugResult | null>(null);
  const [debugging, setDebugging] = useState<string | null>(null);
  // 回收站视图（§11.4.5/§4.4）：用例能回收，就得看得见、回得来、也能彻底删掉
  const [inRecycled, setInRecycled] = useState(false);
  const [purge, setPurge] = useState<CaseRow | null>(null);
  const [purgeName, setPurgeName] = useState("");
  const [purging, setPurging] = useState(false);

  // 接口的请求对象 = 继承基线：编辑框拿它当显示值，恢复继承也回到它
  const base = useMemo(() => toDraft(def.request ?? null), [def.request]);
  const dsName = useMemo(() => {
    const m: Record<string, string> = {};
    for (const d of datasets) m[d.id] = d.name;
    return m;
  }, [datasets]);

  async function load(): Promise<void> {
    setLoading(true);
    try {
      const r = await get<{ items: CaseRow[] }>("/api-cases?project_id=" + encodeURIComponent(def.project_id)
        + "&definition_id=" + encodeURIComponent(def.id)
        + (inRecycled ? "&recycled=true" : ""), { silent: true });
      setRows(r.items);
    } catch { setRows([]); } finally { setLoading(false); }
  }

  useEffect(() => { void load(); }, [def.id, def.version, inRecycled]);
  // 换个接口就退出回收站：停在上一个接口的墓碑堆里看新接口，只会让人以为它被删空了
  useEffect(() => { setInRecycled(false); }, [def.id]);
  // 计数徽标只报正常视图：切进回收站不该让列表上的「N 条用例」变成墓碑数
  useEffect(() => { if (!inRecycled) onCount?.(rows.length); }, [rows.length, onCount, inRecycled]);
  useEffect(() => {
    void (async () => {
      try {
        const r = await get<{ items: DatasetRow[] }>("/datasets?project_id=" + encodeURIComponent(def.project_id),
          { silent: true });
        setDatasets(r.items);
      } catch { setDatasets([]); }
    })();
  }, [def.project_id]);

  function openCreate(): void {
    setEditing("new"); setName(""); setPrio("P2"); setDsId(null);
    // 显示继承来的值（用户看得见将要执行什么），但不写进覆盖层
    setDraft({ ...toDraft(def.request ?? null), assertions: [] });
    setTouched([]); setUnset([]); setResult(null);
  }

  function openEdit(c: CaseRow): void {
    setEditing(c); setName(c.name); setPrio(c.priority); setDsId(c.dataset_id);
    // effective_request 是定义←覆盖的合并结果：编辑时展示真正会发出去的东西
    setDraft(toDraft(c.effective_request ?? def.request ?? null));
    // 断言列表示例自加的追加断言（定义断言在提示里只读列出）
    setDraft((d) => ({ ...d, assertions: (c.assertions ?? []).map((a) => ({ ...a })) as unknown as Assertion[] }));
    const ov = Object.keys(c.request ?? {}) as OverlayKey[];
    setTouched(OVERLAY_KEYS.filter((k) => ov.includes(k)));
    setUnset([]); setResult(null);
  }

  /** 编辑器每次改动：与上一版比，哪些覆盖键变了就标成「已覆盖」。 */
  function editDraft(next: Draft): void {
    const changed = OVERLAY_KEYS.filter((k) => JSON.stringify(draft[k]) !== JSON.stringify(next[k]));
    if (changed.length) {
      setTouched((t) => [...new Set([...t, ...changed])]);
      setUnset((u) => u.filter((k) => !changed.includes(k)));
    }
    setDraft(next);
  }

  function reinherit(k: OverlayKey): void {
    setDraft((d) => ({ ...d, [k]: base[k] }) as Draft);
    setTouched((t) => t.filter((x) => x !== k));
    // 编辑既有覆盖时要点「恢复继承」才算删键：只把显示值改回基线，库里覆盖还在
    setUnset((u) => (u.includes(k) ? u : [...u, k]));
  }

  async function save(): Promise<void> {
    const v = name.trim();
    if (!v) { message.warning("用例名不能为空"); return; }
    if (!draft.url.trim()) { message.warning("URL 为空：接口没有请求对象，用例必须自己填"); return; }
    const full = cleanRequest(fromDraft(draft));
    const overlay: Record<string, unknown> = {};
    for (const k of touched) overlay[k] = full[k];
    setSaving(true);
    try {
      if (editing === "new") {
        await post("/api-cases", {
          project_id: def.project_id, definition_id: def.id, name: v, priority: prio,
          request: Object.keys(overlay).length ? overlay : null,
          assertions: full.assertions, dataset_id: dsId,
        });
        message.success("用例已创建");
      } else if (editing) {
        await patch<CaseRow>("/api-cases/" + editing.id, {
          project_id: def.project_id, name: v, priority: prio,
          request: Object.keys(overlay).length ? overlay : null,
          request_unset: unset.filter((k) => !touched.includes(k)),
          assertions: full.assertions, dataset_id: dsId, dataset_set: true,
        });
        message.success("用例已保存");
      }
      setEditing(null);
      await load();
      onChanged?.();
    } catch { /* toast */ } finally { setSaving(false); }
  }

  async function remove(c: CaseRow): Promise<void> {
    try {
      await post("/api-cases/" + c.id + "/delete", { project_id: def.project_id });
      message.success("用例已放入回收站");
      await load(); onChanged?.();
    } catch { /* toast */ }
  }

  async function restoreCase(c: CaseRow): Promise<void> {
    try {
      await post("/api-cases/" + c.id + "/restore", { project_id: def.project_id });
      message.success("用例已恢复");
      await load(); onChanged?.();
    } catch { /* toast */ }
  }

  async function submitPurge(): Promise<void> {
    if (!purge) return;
    setPurging(true);
    try {
      await post("/api-cases/" + purge.id + "/purge",
        { project_id: def.project_id, confirm_name: purge.name });
      message.success("已彻底删除");
      setPurge(null); setPurgeName("");
      await load(); onChanged?.();
    } catch { /* toast；保持弹窗打开，改名重试或取消 */ } finally { setPurging(false); }
  }

  async function debugOne(c: CaseRow): Promise<void> {
    setDebugging(c.id);
    try {
      const r = await post<DebugResult>("/api-debug", {
        project_id: def.project_id, case_id: c.id, env_id: envId });
      setResult(r);
      onChanged?.();
    } catch (e) {
      // 缺变量/不可执行这类前置失败是 422：toast 三秒就没了，用户回头不知道发生了什么，
      // 所以把它摆进结果面板，并给出下一步（绑数据集 or 环境里定义变量）
      if (e instanceof ApiErr && e.code === "validation_error") {
        const dv = (e.details as { var?: string } | null)?.var;
        setResult({
          run_id: "", ok: false, passed: false, status: null, headers: {}, body_text: null,
          truncated: false, body_size: 0, elapsed_ms: 0, assertions: [], env_name: null,
          error: e.message + (dv
            ? "：绑一个数据集（执行时取首行供给变量）或在环境/全局配置里定义 " + dv
            : ""),
        });
      }
    } finally { setDebugging(null); }
  }

  const inherited = (def.request?.assertions ?? []) as { type: string; path?: string }[];
  return (
    <div data-testid="case-panel">
      <Space style={{ justifyContent: "space-between", width: "100%", marginBottom: 8 }}>
        <Typography.Text type="secondary">
          用例默认完全继承接口：只改要改的，其余跟着接口走；断言追加在接口断言之后。
        </Typography.Text>
        {(canCreate && !inRecycled) || canUpdate || canDelete ? (
          <Space size={6}>
            {canCreate && !inRecycled && (
              <Button size="small" type="primary" ghost icon={<PlusOutlined />}
                data-testid="case-new" onClick={openCreate}>新建用例</Button>
            )}
            {(canUpdate || canDelete) && (
              <Button size="small" type="text" icon={inRecycled ? <UndoOutlined /> : <RestOutlined />}
                data-testid="case-recycled-toggle"
                onClick={() => { setInRecycled(!inRecycled); setResult(null); }}>
                {inRecycled ? "退出回收站" : "回收站"}
              </Button>
            )}
          </Space>
        ) : null}
      </Space>
      <Table size="small" rowKey="id" loading={loading} dataSource={rows}
        locale={{ emptyText: <Empty description={inRecycled ? "回收站是空的" : "还没有用例"} image={Empty.PRESENTED_IMAGE_SIMPLE} /> }}
        columns={[
          { title: "用例", dataIndex: "name", render: (v: string) => <Typography.Text data-testid="case-row">{v}</Typography.Text> },
          { title: "优先级", dataIndex: "priority", width: 80, render: (v: string) => <Tag color={PRIO_COLOR[v] ?? "default"}>{v}</Tag> },
          { title: "覆盖", key: "over", width: 140, render: (_: unknown, r: CaseRow) => {
              const keys = OVERLAY_KEYS.filter((k) => k in (r.request ?? {}));
              return keys.length
                ? <Tag data-testid="case-overlay">{keys.map((k) => KEY_LABEL[k]).join("/")}</Tag>
                : <Tag color="blue" data-testid="case-inherit">全继承</Tag>;
            } },
          { title: "数据集", key: "ds", width: 120, render: (_: unknown, r: CaseRow) => (
              r.dataset_id
                ? <Tag color="purple" data-testid="case-dataset-tag">{dsName[r.dataset_id] ?? "已删除"}</Tag>
                : <Typography.Text type="secondary">—</Typography.Text>
            ) },
          { title: "追加断言", key: "as", width: 88, render: (_: unknown, r: CaseRow) => `${(r.assertions ?? []).length} 条` },
          { title: "可执行", key: "ex", width: 88, render: (_: unknown, r: CaseRow) => (
              r.effective_request ? <Tag color="green">可执行</Tag> : <Tag color="orange">缺 URL</Tag>
            ) },
          { title: "", key: "ops", width: inRecycled ? 168 : 130, render: (_: unknown, r: CaseRow) => (
              <Space size={4}>
                {!inRecycled && canDebug && (
                  <Button size="small" icon={<BugOutlined />} data-testid="case-debug" loading={debugging === r.id}
                    onClick={() => void debugOne(r)}>调试</Button>
                )}
                {!inRecycled && canUpdate && (
                  <Button size="small" type="text" icon={<EditOutlined />} data-testid="case-edit"
                    aria-label={"编辑" + r.name} onClick={() => openEdit(r)} />
                )}
                {!inRecycled && canDelete && (
                  <Popconfirm title="把这个用例放入回收站？" okText="回收" cancelText="取消" okButtonProps={{ danger: true }}
                    onConfirm={() => void remove(r)}>
                    <Button size="small" type="text" danger icon={<DeleteOutlined />} aria-label={"回收" + r.name} />
                  </Popconfirm>
                )}
                {inRecycled && canUpdate && (
                  <Button size="small" type="text" icon={<UndoOutlined />} data-testid="case-restore"
                    aria-label={"恢复" + r.name} onClick={() => void restoreCase(r)}>恢复</Button>
                )}
                {inRecycled && canDelete && (
                  <Button size="small" type="text" danger icon={<DeleteOutlined />} data-testid="case-purge"
                    aria-label={"彻底删除" + r.name}
                    onClick={() => { setPurge(r); setPurgeName(""); }}>彻底删除</Button>
                )}
              </Space>
            ) },
        ]}
      />
      {result && (
        <div data-testid="case-debug-panel">
          <DebugPanel result={result} />
        </div>
      )}
      <Modal open={editing !== null} width={920} destroyOnHidden
        title={editing === "new" ? "新建用例 · 继承自「" + def.name + "」"
               : "编辑用例" + (editing ? " · " + editing.name : "")}
        okText={editing === "new" ? "创建" : "保存"} cancelText="取消" confirmLoading={saving}
        onCancel={() => setEditing(null)} onOk={() => void save()}>
        {/* rc-dialog 不透传未知 props，testid 只能挂在 body 包裹层上 */}
        <div data-testid="case-modal">
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          <Alert type="info" showIcon data-testid="case-hint"
            message={touched.length
              ? "已覆盖：" + touched.map((k) => KEY_LABEL[k]).join("、") + "（其余继承接口）"
              : "完全继承接口「" + def.name + "」的请求对象"}
            description={touched.length
              ? "改动只存这几项，接口改了其余自动跟着变；点下面的「恢复继承」把某一项交还给接口。"
              : "下面的值是接口当前请求；改动哪一项，执行时就用哪一项覆盖。"} />
          <Space wrap>
            <Input data-testid="case-name" style={{ width: 300 }} maxLength={200} value={name}
              placeholder="用例名，如「已支付订单」" onChange={(e) => setName(e.target.value)} />
            <Select style={{ width: 100 }} value={prio} options={PRIORITIES.map((p) => ({ value: p, label: p }))}
              onChange={setPrio} />
            <Select data-testid="case-dataset" allowClear style={{ width: 260 }} value={dsId ?? undefined}
              placeholder="数据集（执行时取首行做变量）"
              options={datasets.map((d) => ({ value: d.id, label: d.name + "（" + d.row_count + " 行）" }))}
              onChange={(v) => setDsId(v ?? null)} />
          </Space>
          {touched.length > 0 && (
            <Space wrap size={4}>
              <Typography.Text type="secondary">恢复继承：</Typography.Text>
              {touched.map((k) => (
                <Button key={k} size="small" data-testid={"case-unset-" + k}
                  onClick={() => reinherit(k)}>恢复 {KEY_LABEL[k]}</Button>
              ))}
            </Space>
          )}
          <RequestEditor value={draft} onChange={editDraft} testIdPrefix="case"
            assertLabel="追加断言" assertHint={"这些断言排在接口 " + inherited.length + " 条断言之后一起判定"} />
        </Space>
        </div>
      </Modal>
      {/* 彻底删除（§11.4.18）：不可逆，手输用例名；服务端同样硬校验，不靠前端拦 */}
      <Modal open={purge !== null} onCancel={() => setPurge(null)} destroyOnHidden width={520}
        title="彻底删除用例？" okText="我已确认，彻底删除" cancelText="取消"
        okButtonProps={{ danger: true, "data-testid": "case-purge-ok",
          disabled: purgeName !== (purge?.name ?? ""), loading: purging }}
        onOk={() => void submitPurge()}>
        <Typography.Paragraph>
          用例 <Typography.Text code>{purge?.name}</Typography.Text> 将被物理删除，
          <Typography.Text strong>无法恢复</Typography.Text>；接口本身与运行记录不受影响。
        </Typography.Paragraph>
        <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
          输入用例名以确认。
        </Typography.Paragraph>
        <Input data-testid="case-purge-confirm" value={purgeName} autoFocus
          placeholder={purge?.name} onChange={(e) => setPurgeName(e.target.value)} />
      </Modal>
    </div>
  );
}
