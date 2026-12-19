// 公共脚本面板（D200 / C2）。D250：接 ListToolbar 三件套（高级搜索 / 视图 / 列设置）。
import { useCallback, useEffect, useState } from "react";
import {
  Alert, Button, Input, Select, Space, Switch, Table, Tabs, Tag, Typography, message,
} from "antd";
import { PlusOutlined } from "../ui/icons";
import {
  projectAssetsApi, type ScriptDebugResult, type ScriptRow, type ScriptTemplate,
} from "../api/projectAssets";
import { ApiErr } from "../api/client";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import type { Option } from "../shared/listToolbar/ListToolbar";
import {
  applyColumnPrefs, emptyFilter, isFilterEmpty,
  type ColumnChoice, type FilterDoc,
} from "../shared/listFilters";
import type { ColumnsType } from "antd/es/table";
import RowActions from "../ui/RowActions";
import ModalShell from "../ui/ModalShell";

const LANGS = [
  { value: "python", label: "Python" }, { value: "javascript", label: "JavaScript" },
  { value: "groovy", label: "Groovy" }, { value: "shell", label: "Shell" },
];

// key 与列定义逐字一致；操作列不可隐藏。
const SCRIPT_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "名称" },
  { key: "language", label: "语言" },
  { key: "version", label: "版本" },
  { key: "enabled", label: "启用" },
  { key: "description", label: "说明" },
  // D639 P1：标签列默认收起（列宽预算，与文件页「标签」同口径）。
  { key: "tags", label: "标签" },
];

const LANGUAGE_OPTIONS: Option[] = LANGS.map((l) => ({ value: l.value, label: l.label }));
const ENABLED_OPTIONS: Option[] = [
  { value: true, label: "启用" }, { value: false, label: "停用" },
];

export default function ScriptsPanel({ projectId, canCreate, canUpdate, canDelete,
  canSaveView, canDeleteView }: {
  projectId: string;
  /**
   * D673：三枚位分开接，因为后端就是三个位（`project:script:create/update/delete`，
   * `project_settings/services.py:360/445/473`），而**复制挂 create**（`:380`）——
   * 复制就是造一条新资产，能新建的人一定能复制，反过来不成立。
   * 合成一枚 canEdit 会造出假门：内置 MEMBER 是 `["*", "-*:delete", …]`，
   * 有 create/update 却没 delete，合成位为真时「删除」照画，点下去必 403。
   * 全站口径是无权限的钮**不渲染**。
   */
  canCreate: boolean;
  canUpdate: boolean;
  canDelete: boolean;
  /** D250：视图写入位（search:view:create/delete）。 */
  canSaveView: boolean;
  canDeleteView: boolean;
}) {
  const [rows, setRows] = useState<ScriptRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [modal, setModal] = useState<{ editing: ScriptRow | null } | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [language, setLanguage] = useState("python");
  const [content, setContent] = useState("");
  const [enabled, setEnabled] = useState(true);
  // D639 P1：标签（编辑/新建表单）。Select mode=tags 自由输入，逗号分隔提交。
  const [tags, setTags] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  // 0132：脚本模板词表 + 编辑器草稿调试（代码/结果 Tabs；只有 Python 进沙箱）。
  const [tpls, setTpls] = useState<ScriptTemplate[]>([]);
  const [draftTab, setDraftTab] = useState("code");
  const [draftInput, setDraftInput] = useState("");
  const [draftResult, setDraftResult] = useState<ScriptDebugResult | null>(null);
  const [draftBusy, setDraftBusy] = useState(false);
  const [draftErr, setDraftErr] = useState<string | null>(null);
  // D639 P1：调试运行。debugTarget 非空 = 调试弹窗开着。
  const [debugTarget, setDebugTarget] = useState<ScriptRow | null>(null);
  const [debugInput, setDebugInput] = useState("");
  const [debugResult, setDebugResult] = useState<ScriptDebugResult | null>(null);
  const [debugBusy, setDebugBusy] = useState(false);
  // D673 复制：copySrc 非空 = 复制弹窗开着。名称单独一份 state，不复用上方的 name
  // （那是编辑/新建表单的字段，混用会让「关弹窗后编辑另一条」带出上一次复制的残值）。
  const [copySrc, setCopySrc] = useState<ScriptRow | null>(null);
  const [copyName, setCopyName] = useState("");
  const [copying, setCopying] = useState(false);
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const [colPref, setColPref] = useColumnPrefs(
    "public_script", SCRIPT_COL_CHOICES.map((c) => c.key));

  const load = useCallback(async () => {
    setLoading(true); setErr(null);
    try {
      setRows((await projectAssetsApi.scripts(projectId,
        isFilterEmpty(advFilter) ? {} : { filter: JSON.stringify(advFilter) })).items);
    } catch (e) { setErr(e instanceof ApiErr ? e.message : "脚本加载失败"); }
    finally { setLoading(false); }
  }, [projectId, advFilter]);
  useEffect(() => { void load(); }, [load]);

  function open(editing: ScriptRow | null): void {
    setName(editing?.name ?? ""); setDescription(editing?.description ?? "");
    setLanguage(editing?.language ?? "python"); setContent(editing?.content ?? "");
    setEnabled(editing?.enabled ?? true);
    setTags(editing?.tags ?? []);
    setDraftTab("code"); setDraftInput(""); setDraftResult(null); setDraftErr(null);
    setModal({ editing });
    // 模板词表是读动作且可能失败：单独一路拉，取不到就只剩手写，不打断编辑。
    void projectAssetsApi.scriptTemplates(projectId)
      .then((r) => setTpls(r.items ?? []))
      .catch(() => setTpls([]));
  }

  async function runDraft(): Promise<void> {
    if (!content.trim()) { message.warning("脚本内容为空"); return; }
    setDraftBusy(true); setDraftResult(null); setDraftErr(null);
    try {
      const out = await projectAssetsApi.debugDraft({
        project_id: projectId, language, content, ctx_vars: parseDebugInput(draftInput),
      });
      setDraftResult(out);
      setDraftTab("result");
    } catch (e) {
      setDraftErr(e instanceof ApiErr ? e.message : "草稿运行失败");
      setDraftTab("result");
    } finally { setDraftBusy(false); }
  }

  function applyTemplate(key: string): void {
    const tpl = tpls.find((t) => t.key === key);
    if (!tpl) return;
    setContent(tpl.content);
    if (LANGS.some((l) => l.value === tpl.language)) setLanguage(tpl.language);
    message.success("已填入模板「" + tpl.name + "」");
  }

  async function submit(): Promise<void> {
    if (!name.trim() || !content.trim()) { message.warning("名称与内容必填"); return; }
    setBusy(true);
    try {
      if (modal?.editing) {
        await projectAssetsApi.updateScript(modal.editing.id, {
          project_id: projectId, name: name.trim(), description, language, content, enabled, tags,
        });
      } else {
        await projectAssetsApi.createScript({
          project_id: projectId, name: name.trim(), description, language, content, enabled, tags,
        });
      }
      message.success("已保存");
      setModal(null); await load();
    } catch (e) {
      message.error(e instanceof ApiErr ? e.message : "保存失败");
    } finally { setBusy(false); }
  }

  // 删除没有二次确认——脚本行原有口径；本次只把它从行内挪进 ⋯，「已删除」那句不改。
  async function remove(r: ScriptRow): Promise<void> {
    await projectAssetsApi.deleteScript(projectId, r.id);
    message.success("已删除");
    await load();
  }

  /**
   * D673 复制。名称留空就**不传 name**，由后端定「源名 - 副本」：
   * 前端自己拼一遍、后端再拼一遍，改天一侧改了就是两个名字，而重名判定（409）只在后端一处。
   * 409（重名）与 422（纯空白名）由 api/client.ts 统一弹红字，这里只负责不再关弹窗 ——
   * 弹窗留着用户才改得动名字，关掉等于把他的输入连同错误提示一起吞了。
   */
  async function submitCopy(): Promise<void> {
    if (!copySrc) return;
    const trimmed = copyName.trim();
    setCopying(true);
    try {
      const out = await projectAssetsApi.copyScript(copySrc.id, {
        project_id: projectId,
        ...(trimmed ? { name: trimmed } : {}),
      });
      // 回包里的名字要念给用户：名称留空时那条名字是后端拼的，界面上不显示的话
      // 用户只知道「多了两行很像的」，不知道哪一行是自己刚造的。同 D670 复制接口。
      message.success("已复制为「" + out.name + "」");
      setCopySrc(null); setCopyName("");
      await load();
    } catch { /* 红字已由 client 弹；弹窗留着让用户改名重试 */ }
    finally { setCopying(false); }
  }

  // D639 P1：调试运行。输入是一行一组的 `key=value`（值按 JSON 解析，解析不了按字符串）；
  // 空输入 = 不带变量跑。结果如实回显 ok/vars/logs/error，不落库。
  function parseDebugInput(raw: string): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const line of raw.split("\n")) {
      const t = line.trim();
      if (!t) continue;
      const eq = t.indexOf("=");
      if (eq < 1) continue;
      const key = t.slice(0, eq).trim();
      const valRaw = t.slice(eq + 1).trim();
      try { out[key] = JSON.parse(valRaw); }
      catch { out[key] = valRaw; }
    }
    return out;
  }

  async function runDebug(): Promise<void> {
    if (!debugTarget) return;
    setDebugBusy(true); setDebugResult(null);
    try {
      setDebugResult(await projectAssetsApi.debugScript(debugTarget.id, {
        project_id: projectId, ctx_vars: parseDebugInput(debugInput),
      }));
    } catch { /* 红字已由 client 弹 */ }
    finally { setDebugBusy(false); }
  }

  function openDebug(r: ScriptRow): void {
    setDebugTarget(r); setDebugInput(""); setDebugResult(null);
  }

  const cols: ColumnsType<ScriptRow> = applyColumnPrefs([
    { title: "名称", key: "name", dataIndex: "name" },
    { title: "语言", key: "language", dataIndex: "language", width: 110,
      render: (v: string) => <Tag>{v}</Tag> },
    { title: "版本", key: "version", dataIndex: "version", width: 70,
      render: (v: number) => "v" + v },
    { title: "启用", key: "enabled", dataIndex: "enabled", width: 80,
      render: (v: boolean, r: ScriptRow) => (
        <Switch size="small" checked={v} disabled={!canUpdate}
          onChange={async (checked) => {
            try {
              await projectAssetsApi.updateScript(r.id, {
                project_id: projectId, enabled: checked,
              });
              // 筛「启用=是」时把行改停用，它已不属于当前结果集——重拉而不是留一张
              // 与条件不符的旧脸（无筛选时仍走本地打补丁，省一次往返）。
              if (isFilterEmpty(advFilter)) {
                setRows((prev) => prev.map((x) => x.id === r.id ? { ...x, enabled: checked } : x));
              } else { await load(); }
            } catch { /* toast */ }
          }} />) },
    { title: "说明", key: "description", dataIndex: "description", ellipsis: true },
    // D639 P1：标签列（默认收起，见 SCRIPT_COL_CHOICES）。
    { title: "标签", key: "tags", dataIndex: "tags", render: (v: string[]) => (
      v && v.length ? v.map((t) => <Tag key={t}>{t}</Tag>) : "—") },
    // 2026-12-03 §3：行内两枚钮收成「编辑 + ⋯」，删除进菜单置底（红字 + 上面一条分隔线）。
    // D673 起整列门禁改成「三位里至少有一位」：只读角色这里仍然什么都不画，
    // 但只有 delete 位的人不该因为「没有编辑位」而连 ⋯ 都点不开。
    { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, r: ScriptRow) => (canUpdate || canCreate || canDelete) && (
      <RowActions testId="script-row-actions"
        primary={canUpdate ? { label: "编辑", testId: "script-edit", onClick: () => open(r) } : undefined}
        items={[
          // D639 P1：调试运行挂 read 位（与后端 public_script_debug 的 perm 一致）——
          // 能看脚本就能调试它，调试不产生持久副作用。
          { key: "debug", label: "调试运行", testId: "script-debug",
            onClick: () => openDebug(r) },
          // 复制挂 canCreate 而不是 canUpdate：复制造的是新资产，后端守的就是
          // project:script:create（services.py:380）。挂错位会同时造出两种错位——
          // 有更新位的人看得见、点了 403；有创建位的人压根看不见。与 D670 复制接口同尺。
          ...(canCreate ? [{
            key: "copy", label: "复制", testId: "script-copy",
            onClick: () => { setCopyName(""); setCopySrc(r); },
          }] : []),
          ...(canDelete ? [{
            key: "del", label: "删除", testId: "script-del", danger: true,
            // 分隔线画在「修改 → 危险」之间；上面一项都没有时它是孤线，所以跟着有没有上文走。
            separatorBefore: canUpdate || canCreate,
            onClick: () => void remove(r),
          }] : []),
        ]} />) },
  ], colPref);

  return (
    <div data-testid="scripts-panel">
      <Space style={{ marginBottom: 8 }}>
        <Typography.Title level={5} style={{ margin: 0 }}>公共脚本</Typography.Title>
        {canCreate && (
          <Button size="small" icon={<PlusOutlined />} data-testid="script-new"
            onClick={() => open(null)}>新建脚本</Button>
        )}
      </Space>
      {err && <Alert type="error" showIcon message={err} style={{ marginBottom: 8 }} />}
      <ListToolbar projectId={projectId} viewType="public_script" filter={advFilter}
        onFilterChange={setAdvFilter} allColumns={SCRIPT_COL_CHOICES}
        quickSearch
        columnPref={colPref} onColumnPrefChange={setColPref}
        canSaveView={canSaveView} canDeleteView={canDeleteView}
        valueOptions={{ language: LANGUAGE_OPTIONS, enabled: ENABLED_OPTIONS }} />
      <Table rowKey="id" size="small" loading={loading} pagination={false} dataSource={rows}
        locale={{ emptyText: "还没有公共脚本" }} columns={cols} />
      <ModalShell open={modal !== null} onCancel={() => setModal(null)} centered size="lg"
        title={modal?.editing ? "编辑公共脚本" : "新建公共脚本"} okText="保存" cancelText="取消"
        okButtonProps={{ loading: busy, "data-testid": "script-save" }} onOk={() => void submit()}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Space size={12} wrap>
            <Input placeholder="脚本名" value={name} style={{ width: 260 }}
              onChange={(e) => setName(e.target.value)} />
            <Select value={language} style={{ width: 140 }} onChange={setLanguage} options={LANGS} />
            <Switch checked={enabled} onChange={setEnabled} />
          </Space>
          <Input placeholder="说明" value={description} onChange={(e) => setDescription(e.target.value)} />
          {/* D639 P1：标签（自由输入，回车或逗号分隔；空 = 无标签） */}
          <Select mode="tags" value={tags} style={{ width: "100%" }}
            placeholder="标签（回车添加，可多个）" onChange={setTags}
            tokenSeparators={[",", "，"]} open={false} suffixIcon={null} />
          <Space wrap size={8}>
            <Select style={{ width: 240 }} data-testid="script-template-select"
              placeholder="从脚本模板填入…" value={null}
              onChange={(v: string) => applyTemplate(v)}
              options={tpls.map((t) => ({ value: t.key, label: t.name + "（" + t.language + "）" }))} />
            <Input style={{ width: 220 }} data-testid="script-draft-input"
              placeholder="测试变量 key=value（可空，一行一个）"
              value={draftInput} onChange={(e) => setDraftInput(e.target.value)} />
            <Button data-testid="script-draft-run" loading={draftBusy}
              onClick={() => void runDraft()}>测试</Button>
            <Typography.Text type="secondary" className="tp-text-sm">
              沙箱仅支持 Python；其他语言点「测试」会如实报不支持。
            </Typography.Text>
          </Space>
          <Tabs activeKey={draftTab} onChange={setDraftTab}
            items={[
              { key: "code", label: "代码", children: (
                <Input.TextArea rows={14} value={content} style={{ fontFamily: "monospace" }}
                  placeholder="脚本内容" onChange={(e) => setContent(e.target.value)} />
              ) },
              { key: "result", label: "结果", children: (
                <div data-testid="script-draft-result">
                  {draftErr && <Alert type="error" showIcon message={draftErr} />}
                  {!draftErr && !draftResult && (
                    <Typography.Text type="secondary" className="tp-text-sm">
                      点「测试」后在这里看执行结果（未保存草稿，不落库）。
                    </Typography.Text>
                  )}
                  {draftResult && (
                    <Space direction="vertical" size={8} style={{ width: "100%" }}>
                      <Space>
                        <Tag color={draftResult.ok ? "green" : "red"}>
                          {draftResult.ok ? "执行成功" : "执行失败"}
                        </Tag>
                        {draftResult.truncated && <Tag>日志已截断</Tag>}
                      </Space>
                      {draftResult.error && <Alert type="error" showIcon message={draftResult.error} />}
                      {draftResult.logs.length > 0 && (
                        <Input.TextArea readOnly rows={Math.min(8, draftResult.logs.length)}
                          style={{ fontFamily: "monospace" }}
                          value={draftResult.logs.join("\n")} />
                      )}
                      <Typography.Text type="secondary" className="tp-text-sm">
                        变量：{Object.keys(draftResult.vars).length === 0 ? "（无）"
                          : Object.entries(draftResult.vars)
                            .map(([k, v]) => k + " = " + JSON.stringify(v)).join("，")}
                      </Typography.Text>
                    </Space>
                  )}
                </div>
              ) },
            ]} />
        </Space>
      </ModalShell>

      {/* D673 复制脚本。只给一枚名称，不给语言/正文/启用位：
          · 语言不开放 —— 它决定正文按哪种语法被沙箱 exec，而沙箱只有 CPython，
            给一份 python 正文挂上 javascript 的结果是「存进去、跑的时候报语言不支持」，
            用户解不开这句报错，只能回来改字段（要换语言是新建的活）；
          · 正文与启用位跟着源走 —— 复制的用途就是「拿这份现成的改一改」，
            副本内容缺了或变了就是个空壳，改无可改。
          所以这里唯一要问的就是名字，而名字留空后端会定「源名 - 副本」。 */}
      <ModalShell centered open={copySrc !== null} size="sm"
        title={"复制脚本「" + (copySrc?.name ?? "") + "」"}
        okText="复制" cancelText="取消"
        okButtonProps={{ loading: copying, "data-testid": "script-copy-ok" }}
        onOk={() => void submitCopy()}
        onCancel={() => { setCopySrc(null); setCopyName(""); }}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ margin: 0 }}>
            正文、语言与启用状态都跟随源脚本；副本是独立的一条，之后改动互不影响。
          </Typography.Paragraph>
          <Input data-testid="script-copy-name" allowClear maxLength={200}
            placeholder={"留空则为「" + (copySrc?.name ?? "") + " - 副本」"}
            value={copyName} onChange={(e) => setCopyName(e.target.value)}
            onPressEnter={() => void submitCopy()} />
        </Space>
      </ModalShell>

      {/* D639 P1：调试运行弹窗。喂输入变量 → 跑脚本 → 回显 ok/vars/logs/error。 */}
      <ModalShell centered open={debugTarget !== null} size="md"
        title={"调试脚本「" + (debugTarget?.name ?? "") + "」"}
        okText="运行" cancelText="关闭"
        okButtonProps={{ loading: debugBusy, "data-testid": "script-debug-ok" }}
        onOk={() => void runDebug()}
        onCancel={() => { setDebugTarget(null); setDebugResult(null); }}>
        <Space direction="vertical" size={10} style={{ width: "100%" }}>
          <Typography.Paragraph type="secondary" className="tp-text-sm" style={{ margin: 0 }}>
            一行一个输入变量，格式 key=value（值按 JSON 解析，解析不了按字符串）。
            调试在受限沙箱里跑，不落库、不改脚本内容。
          </Typography.Paragraph>
          <Input.TextArea rows={4} data-testid="script-debug-input" style={{ fontFamily: "monospace" }}
            placeholder={"如：\nname=张三\ncount=3"}
            value={debugInput} onChange={(e) => setDebugInput(e.target.value)} />
          {debugResult && (
            <div data-testid="script-debug-result">
              <Space style={{ marginBottom: 8 }}>
                <Tag color={debugResult.ok ? "green" : "red"}>
                  {debugResult.ok ? "执行成功" : "执行失败"}
                </Tag>
                {debugResult.truncated && <Tag>日志已截断</Tag>}
              </Space>
              {debugResult.error && (
                <Alert type="error" showIcon message={debugResult.error}
                  style={{ marginBottom: 8 }} />
              )}
              {debugResult.logs.length > 0 && (
                <Input.TextArea readOnly rows={Math.min(6, debugResult.logs.length)}
                  style={{ fontFamily: "monospace", marginBottom: 8 }}
                  value={debugResult.logs.join("\n")} />
              )}
              <Typography.Text type="secondary" className="tp-text-sm">
                变量：{Object.keys(debugResult.vars).length === 0 ? "（无）"
                  : Object.entries(debugResult.vars)
                    .map(([k, v]) => k + " = " + JSON.stringify(v)).join("，")}
              </Typography.Text>
            </div>
          )}
        </Space>
      </ModalShell>
    </div>
  );
}
