// G15 · OpenAPI/Swagger 同步源管理（后端 sync_services.py 五端点自 2026-11 起就在，
// 前端此前只有 schedules.tsx 下拉里一次裸 fetch——能选不能建，用户根本没法登记源）。
//
// 权限门（与后端派发逐字对齐，不是抄装饰器注释）：core/service.py 的 HTTP 派发
// GET 与 body 方法都先 ctx.require(spec.perm)，而六条 @service 的 perm 全是
// api:def:create（list 体内再验 api:def:read）。⇒ 只持 *:read 的角色连列表 GET
// 都会在派发层 403。所以页体门 = can("api:def:create")，非持证者整页 PermEmpty、
// 零请求（performanceReports.tsx:250 同法）；页面内部不再画第二层按钮门——五端点
// 同一把尺，能看列表就能建/改/删/跑，拆成四颗钮反而是假分级。
//
// 工具栏走 FilterBar 而不是 ListToolbar（D426 先例，见 performanceReports.tsx 头注）：
// 本页 view_type 没在后端 filter_registry 注册（对照 notify 的 "channel"），塞高级
// 搜索三件套会拖进一个点开只会说「本页不支持按字段组合筛选」的假门。关键词与源
// 类型都是**前端**过滤——后端 GET /api-sync-sources 只有 project_id 一个参数
// （sync_services.py:60-77），没有 keyword/分页可接，选项卡上不能装能接的样子。
// 列表也不是 Page（SyncSourceListOut 只有 items）：不画 ListPager，也不说「共 N 条」。
import { useCallback, useEffect, useMemo, useState } from "react";
import { Alert, Button, Input, Select, Space, Tag, Tooltip, Typography, message, Modal } from "antd";
import { DeleteOutlined, EditOutlined, PlayCircleOutlined, PlusOutlined, ReloadOutlined } from "../ui/icons";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import { rowSelBatch } from "../ui/batchMenu";
import ListPanel from "../ui/ListPanel";
import RowActions from "../ui/RowActions";
import type { RowOperatorItem } from "../ui/RowActions";
import EmptyState from "../ui/EmptyState";
import DrawerShell from "../ui/DrawerShell";
import ModalShell from "../ui/ModalShell";
import { useRowSelect, SELECT_COL_WIDTH } from "../ui/useRowSelect";
import { announceBatch, runEach } from "../shared/batchRun";
import { FilterBar } from "../ui/Toolbar";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr, get } from "../api/client";
import { syncApi, type SyncRunResult, type SyncSourceRow } from "../api/apiSync";
import { fmtTime } from "../shared/timefmt";
import { useServerList } from "../shared/useServerList";
import { ColumnSettingsPopover, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, type ColumnChoice } from "../shared/listFilters";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useNarrowLayout } from "../ui/useNarrowLayout";
import { tp, tpv } from "../theme";

/** 源类型词表：值域 = SyncSourceIn validator（openapi3|swagger2）。脏数据落在词表外
 *  时 Tag 无配色、原样直出——照画一个不认识的枚举比直出更容易被骗。 */
const SOURCE_META: Record<string, { label: string; color: string }> = {
  openapi3: { label: "OpenAPI 3", color: "geekblue" },
  swagger2: { label: "Swagger 2", color: "blue" },
};

// 列设置面板要露的列（key 与下方 columns 的 key 逐字一致；ops 是操作钮，不可隐藏）。
// 首屏 5 列 + 时间列默认收起（≤8 列口径；列宽推导见 columns 注释）。
const COL_CHOICES: ColumnChoice[] = [
  { key: "url", label: "URL" },
  { key: "source", label: "类型" },
  { key: "module", label: "归属模块" },
  { key: "last_result", label: "最近同步" },
  { key: "updated_at", label: "更新时间" },
];

// MeterSphere 列表操作列形态（operator-width 150px）与全站一致。
const SYNC_OPS_WIDTH = 150;

/** 后端/网络原话直出块（同步失败 reason、errors 明细都走这里，不翻译不精简）。 */
function EchoBlock({ text, testid }: { text: string; testid?: string }) {
  return (
    <pre data-testid={testid} className="tp-text-sm" style={{ whiteSpace: "pre-wrap", wordBreak: "break-all",
      background: tpv.bg.layout, padding: 12, borderRadius: tp.radius.md, margin: 0 }}>{text}</pre>
  );
}

/** 最近同步列：last_result 是自由 JSON 列（成功/失败/脏数据三种世界），每个分支都先
 *  typeof 守卫再画（同 schedules.tsx LastRunCell 的纪律）。形状不认识 → 灰色「结果异常」
 *  原样直出，绝不猜成成功或失败。 */
export function LastSyncCell({ row }: { row: SyncSourceRow }) {
  const lr = row.last_result;
  if (!lr || typeof lr !== "object") {
    return <Typography.Text type="secondary" data-testid={"sync-src-result-" + row.id}>从没同步过</Typography.Text>;
  }
  if (lr.ok === true) {
    const failed = typeof lr.failed === "number" ? lr.failed : 0;
    return (
      <span data-testid={"sync-src-result-" + row.id}>
        {failed > 0
          ? <Tag color="orange">同步 {failed} 条未导入</Tag>
          : <Tag color="green">✓ 同步成功</Tag>}
        <Typography.Text type="secondary" className="tp-text-sm">
          新增 {typeof lr.created === "number" ? lr.created : "?"} · 更新 {typeof lr.updated === "number" ? lr.updated : "?"}
        </Typography.Text>
      </span>
    );
  }
  if (lr.ok === false) {
    const reason = typeof lr.reason === "string" && lr.reason ? lr.reason : "（后端未给原因）";
    return (
      <span data-testid={"sync-src-result-" + row.id}>
        <Tag color="red">✗ 同步失败</Tag>
        <Tooltip title={reason}>
          <Typography.Text type="danger" className="tp-text-sm" ellipsis style={{ maxWidth: 130, display: "inline-block" }}>
            {reason}
          </Typography.Text>
        </Tooltip>
      </span>
    );
  }
  return (
    <Typography.Text type="secondary" data-testid={"sync-src-result-" + row.id}>结果形状异常</Typography.Text>
  );
}

/** 模块树拍平成 id→name（含回收站节点：归属可以指向回收站里的模块，名字照样要给）。 */
interface ModNodeLite { id: string; name: string; children?: ModNodeLite[] }
function flattenNames(nodes: ModNodeLite[] | undefined, out: Map<string, string>): Map<string, string> {
  for (const n of nodes ?? []) {
    out.set(n.id, n.name);
    flattenNames(n.children, out);
  }
  return out;
}

/**
 * 归属模块名：GET /api-modules 是独立端点、独立权限位（api:module:read），可能单独 403；
 * 失败/无权限时静默降级——表里显示截断 id，**绝不编名字**。api:module:read 的宽判
 * 口径（perms.ts:55 注：:create 位同时盖得住 :read 服务）对 api:def:create 持证者成立，
 * 正常路径能拿到名字；降级只是防「模块位单独被收走」的世界。
 */
function useModuleNames(projectId: string | undefined): Map<string, string> {
  const [names, setNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    if (!projectId) return;
    let dead = false;
    (async () => {
      try {
        const tree = await get<{ tree: ModNodeLite[]; recycled?: ModNodeLite[] }>(
          "/api-modules?project_id=" + encodeURIComponent(projectId), { silent: true });
        if (!dead) {
          const merged = new Map<string, string>();
          flattenNames(tree?.tree, merged);
          flattenNames(tree?.recycled, merged);
          setNames(merged);
        }
      } catch { /* 403/500：留在空表上，单元格自己降级成截断 id */ }
    })();
    return () => { dead = true; };
  }, [projectId]);
  return names;
}

function moduleLabel(id: string | null, names: Map<string, string>): string {
  if (!id) return "未归属";
  return names.get(id) ?? id.slice(0, 8) + "…";
}

/** 每行 key=value（只写 key = 空值）；空行忽略。 */
function parsePairLines(text: string): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) return null;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1);
  }
  return Object.keys(out).length ? out : null;
}

function pairsToLines(obj: Record<string, string> | null | undefined): string {
  return Object.entries(obj ?? {}).map(([k, v]) => k + "=" + v).join("\n");
}

/** 新建/编辑抽屉。字段一一对应 SyncSourceIn / SyncSourceUpdateIn，零假字段：
 *  后端没有 name/enabled 列（models.py 的 ApiSyncSource），界面上也就不造这两个控件。
 *  0133：接入 0127 后端已实现的认证 / 导入模式 / 覆盖模块 / 覆盖更新版本；默认值不塞进
 *  请求体（省略 = 后端默认），与既有四键/五键请求体逐字兼容。 */
function SourceDrawer(props: {
  open: boolean; editing: SyncSourceRow | null; projectId: string;
  moduleOptions: { value: string; label: string }[];
  onClose: () => void; onSaved: (row: SyncSourceRow) => void;
}) {
  const { open, editing, projectId, moduleOptions, onClose, onSaved } = props;
  const [url, setUrl] = useState("");
  const [source, setSource] = useState("openapi3");
  const [moduleId, setModuleId] = useState<string | null>(null);
  const [importMode, setImportMode] = useState<"incrementalMerge" | "fullCoverage">("incrementalMerge");
  const [coverModule, setCoverModule] = useState(false);
  const [versionId, setVersionId] = useState<string | null>(null);
  const [versionOpts, setVersionOpts] = useState<{ id: string; name: string; latest?: boolean }[]>([]);
  const [authType, setAuthType] = useState<"none" | "basic" | "bearer">("none");
  const [authHeaders, setAuthHeaders] = useState("");
  const [authQuery, setAuthQuery] = useState("");
  const [authUsername, setAuthUsername] = useState("");
  const [authPassword, setAuthPassword] = useState("");
  const [authToken, setAuthToken] = useState("");
  const [authDirty, setAuthDirty] = useState(false);
  const [authErr, setAuthErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    setUrl(editing?.url ?? "");
    setSource(SOURCE_META[editing?.source ?? ""] ? editing!.source : "openapi3");
    setModuleId(editing?.module_id ?? null);
    setImportMode(editing?.import_mode === "fullCoverage" ? "fullCoverage" : "incrementalMerge");
    setCoverModule(editing?.cover_module === true);
    setVersionId(editing?.update_version_id ?? null);
    setAuthType((editing?.auth?.auth_type === "basic" || editing?.auth?.auth_type === "bearer")
      ? editing.auth.auth_type : "none");
    setAuthHeaders(""); setAuthQuery(""); setAuthUsername(""); setAuthPassword(""); setAuthToken("");
    setAuthDirty(false); setAuthErr(null);
    // 版本候选：打开抽屉才拉（失败静默 → 下拉只有「不绑定版本」，不影响保存）
    let alive = true;
    get<{ items?: { id: string; name: string; latest?: boolean }[] } | { id: string; name: string; latest?: boolean }[]>(
      "/project-version-options?project_id=" + encodeURIComponent(projectId), { silent: true })
      .then((r) => {
        if (!alive) return;
        const list = Array.isArray(r) ? r : (r?.items ?? []);
        setVersionOpts(Array.isArray(list) ? list : []);
      })
      .catch(() => { if (alive) setVersionOpts([]); });
    return () => { alive = false; };
  }, [open, editing, projectId]);

  /** 组装 UrlAuth：none 且无 headers/query -> null（省略或清除）。格式坏 -> 返回错误串。 */
  function buildAuth(): { auth: { headers?: Record<string, string>; query?: Record<string, string>;
    auth_type?: "none" | "basic" | "bearer"; username?: string; password?: string; token?: string } | null;
    error: string | null } {
    const headers = parsePairLines(authHeaders);
    if (headers === null) return { auth: null, error: "认证请求头格式不对：每行 key=value" };
    const query = parsePairLines(authQuery);
    if (query === null) return { auth: null, error: "认证查询参数格式不对：每行 key=value" };
    if (authType === "basic" && (!authUsername.trim() || !authPassword)) {
      return { auth: null, error: "Basic 认证需要用户名与口令" };
    }
    if (authType === "bearer" && !authToken.trim()) {
      return { auth: null, error: "Bearer 认证需要 token" };
    }
    const anyPart = authType !== "none" || !!headers || !!query;
    if (!anyPart) return { auth: null, error: null };
    const auth: Record<string, unknown> = { auth_type: authType };
    if (headers) auth.headers = headers;
    if (query) auth.query = query;
    if (authType === "basic") { auth.username = authUsername.trim(); auth.password = authPassword; }
    if (authType === "bearer") auth.token = authToken.trim();
    return { auth: auth as ReturnType<typeof buildAuth>["auth"], error: null };
  }

  async function submit(): Promise<void> {
    if (!url.trim()) { message.warning("URL 不能为空"); return; }
    setBusy(true);
    try {
      if (editing) {
        // module_id 永远送出去（后端 update 是无条件赋值，null=显式清空归属）。
        const body: Parameters<typeof syncApi.update>[1] = {
          project_id: projectId, source_id: editing.id,
          url: url.trim(), source, module_id: moduleId,
        };
        if (importMode !== (editing.import_mode === "fullCoverage" ? "fullCoverage" : "incrementalMerge")) {
          body.import_mode = importMode;
        }
        if (coverModule !== (editing.cover_module === true)) body.cover_module = coverModule;
        if (versionId !== (editing.update_version_id ?? null)) {
          body.update_version_id = versionId; body.update_version_set = true;
        }
        if (authDirty) {
          const built = buildAuth();
          if (built.error) { setAuthErr(built.error); return; }
          body.auth_set = true;
          body.auth = built.auth as Parameters<typeof syncApi.update>[1]["auth"];
        }
        onSaved(await syncApi.update(editing.id, body));
        message.success("同步源已保存");
      } else {
        const body: Parameters<typeof syncApi.create>[0] = {
          project_id: projectId, url: url.trim(), source, module_id: moduleId,
        };
        if (importMode !== "incrementalMerge") body.import_mode = importMode;
        if (coverModule) body.cover_module = true;
        if (versionId) body.update_version_id = versionId;
        if (authDirty) {
          const built = buildAuth();
          if (built.error) { setAuthErr(built.error); return; }
          if (built.auth) body.auth = built.auth as Parameters<typeof syncApi.create>[0]["auth"];
        }
        onSaved(await syncApi.create(body));
        message.success("同步源已创建");
      }
      onClose();
    } catch { /* client 已 toast 原话（SSRF 内网 422 / 403 都在这一条路上） */ } finally { setBusy(false); }
  }

  const markAuth = () => { setAuthDirty(true); setAuthErr(null); };

  return (
    <DrawerShell open={open} onClose={onClose}
      title={editing ? "编辑同步源" : "新建同步源"}
      desc={editing ? "URL 就是这条源的身份（后端没有名称列）。" : undefined}
      extra={(
        <Button type="primary" loading={busy} data-testid="sync-src-save" onClick={() => void submit()}>
          保存
        </Button>
      )}>
      <Space direction="vertical" size={12} style={{ width: "100%" }}>
        <div>
          <Typography.Text strong>文档 URL<Typography.Text type="danger"> *</Typography.Text></Typography.Text>
          <Input data-testid="sync-src-field-url" maxLength={500} value={url} autoFocus
            placeholder="https://example.com/openapi.json"
            onChange={(e) => setUrl(e.target.value)} />
          <Typography.Text type="secondary" className="tp-text-sm">
            落库前有 SSRF 闸：指向内网/本机地址会被后端以 422 拦下，原话会弹出。
          </Typography.Text>
        </div>
        <div>
          <Typography.Text strong>规范类型</Typography.Text>
          <Select data-testid="sync-src-field-source" style={{ width: "100%" }} value={source}
            onChange={(v) => setSource(v)}
            options={Object.entries(SOURCE_META).map(([value, m]) => ({ value, label: `${m.label}（${value}）` }))} />
        </div>
        <div>
          <Typography.Text strong>归属模块（可空）</Typography.Text>
          <Select data-testid="sync-src-field-module" style={{ width: "100%" }} allowClear
            placeholder="不选 = 同步进默认模块" value={moduleId ?? undefined}
            onChange={(v) => setModuleId(v ?? null)} options={moduleOptions} />
        </div>
        <div>
          <Typography.Text strong>导入模式</Typography.Text>
          <Select data-testid="sync-src-field-import-mode" style={{ width: "100%" }} value={importMode}
            onChange={(v) => setImportMode(v === "fullCoverage" ? "fullCoverage" : "incrementalMerge")}
            options={[
              { value: "incrementalMerge", label: "增量合并（命中键覆盖，未命中新建）" },
              { value: "fullCoverage", label: "全量覆盖（按本次文档对齐）" },
            ]} />
          <Typography.Text type="secondary" className="tp-text-sm">
            {importMode === "fullCoverage"
              ? "全量覆盖：文档里已不存在的接口不会在本平台被删除（引擎口径：永不删除），只会更新/新建。"
              : "增量合并：文档里没出现的既有接口原样保留。"}
          </Typography.Text>
        </div>
        {importMode === "fullCoverage" && (
          <div data-testid="sync-src-field-cover-module-wrap">
            <label className="tp-text-sm" style={{ display: "flex", alignItems: "center", gap: 6 }}>
              <input type="checkbox" data-testid="sync-src-field-cover-module"
                checked={coverModule} onChange={(e) => setCoverModule(e.target.checked)} />
              覆盖该模块（目标模块内未在文档出现的接口也纳入全量覆盖范围）
            </label>
          </div>
        )}
        <div>
          <Typography.Text strong>全量覆盖更新到版本（可空）</Typography.Text>
          <Select data-testid="sync-src-field-version" style={{ width: "100%" }} allowClear
            placeholder="不选 = 不绑定版本" value={versionId ?? undefined}
            onChange={(v) => setVersionId(v ?? null)}
            options={versionOpts.map((v) => ({ value: v.id, label: v.name + (v.latest ? "（最新）" : "") }))} />
          {versionOpts.length === 0 && (
            <Typography.Text type="secondary" className="tp-text-sm">
              项目未启用版本或版本候选没取到——此处只可选「不绑定版本」。
            </Typography.Text>
          )}
        </div>
        <div data-testid="sync-src-field-auth-section">
          <Typography.Text strong>拉取认证（可空）</Typography.Text>
          {editing?.auth?.has_auth && !authDirty && (
            <Typography.Paragraph className="tp-text-sm" type="secondary"
              data-testid="sync-src-auth-current" style={{ margin: "4px 0" }}>
              当前已配置认证：{editing.auth.auth_type ?? "none"}
              {editing.auth.header_names?.length ? "；请求头 " + editing.auth.header_names.join("、") : ""}
              {editing.auth.query_names?.length ? "；查询参数 " + editing.auth.query_names.join("、") : ""}
              （凭据不回显；改任一项即覆盖，切到「无认证」保存即清除）。
            </Typography.Paragraph>
          )}
          <Select data-testid="sync-src-field-auth-type" style={{ width: "100%" }} value={authType}
            onChange={(v) => {
              setAuthType(v === "basic" || v === "bearer" ? v : "none");
              markAuth();
            }}
            options={[
              { value: "none", label: "无认证" },
              { value: "basic", label: "Basic（用户名/口令）" },
              { value: "bearer", label: "Bearer Token" },
            ]} />
          {authType === "basic" && (
            <Space size={6} style={{ marginTop: 6, width: "100%" }}>
              <Input data-testid="sync-src-field-auth-username" placeholder="用户名"
                value={authUsername} onChange={(e) => { setAuthUsername(e.target.value); markAuth(); }} />
              <Input.Password data-testid="sync-src-field-auth-password" placeholder="口令"
                value={authPassword} onChange={(e) => { setAuthPassword(e.target.value); markAuth(); }} />
            </Space>
          )}
          {authType === "bearer" && (
            <Input.Password data-testid="sync-src-field-auth-token" placeholder="Token"
              style={{ marginTop: 6 }} value={authToken}
              onChange={(e) => { setAuthToken(e.target.value); markAuth(); }} />
          )}
          <Typography.Text type="secondary" className="tp-text-xs">
            附加请求头（每行 key=value，可空）
          </Typography.Text>
          <Input.TextArea data-testid="sync-src-field-auth-headers" rows={2} value={authHeaders}
            placeholder="X-Api-Key=..."
            onChange={(e) => { setAuthHeaders(e.target.value); markAuth(); }} />
          <Typography.Text type="secondary" className="tp-text-xs">
            附加查询参数（每行 key=value，可空）
          </Typography.Text>
          <Input.TextArea data-testid="sync-src-field-auth-query" rows={2} value={authQuery}
            placeholder="token=..."
            onChange={(e) => { setAuthQuery(e.target.value); markAuth(); }} />
          {authErr && <Alert type="warning" showIcon data-testid="sync-src-auth-error" message={authErr} />}
        </div>
      </Space>
    </DrawerShell>
  );
}

/** 「立即同步」结果弹窗：成功/失败/部分失败三种回执都从这一入口画，失败绝不 success toast。 */
function RunResultModal({ res, onClose }: { res: { url: string; ok: boolean; body: SyncRunResult | null; reason: string } | null; onClose: () => void }) {
  if (!res) return null;
  const partial = res.ok && (res.body?.failed ?? 0) > 0;
  return (
    <ModalShell open title={"立即同步：" + res.url} size="md" centered okText="关闭"
      cancelButtonProps={{ style: { display: "none" } }}
      okButtonProps={{ "data-testid": "sync-run-close" }}
      onOk={onClose} onCancel={onClose}>
      <div data-testid="sync-run-result">
        <Alert style={{ marginBottom: 12 }} showIcon
          type={res.ok ? (partial ? "warning" : "success") : "error"}
          data-testid="sync-run-alert"
          message={res.ok
            ? (partial
              ? `同步完成，但 ${res.body!.failed} 条未导入（本次导入整批回滚，接口库未写入这批）`
              : `同步完成：新增 ${res.body?.created ?? 0} · 更新 ${res.body?.updated ?? 0} · 失败 ${res.body?.failed ?? 0}`)
            : `同步失败：${res.reason}`} />
        {res.ok && (res.body?.errors?.length ?? 0) > 0 && (
          <>
            <Typography.Text type="secondary" className="tp-text-sm">未导入明细（后端原话，未改写）：</Typography.Text>
            <EchoBlock text={res.body!.errors.join("\n")} testid="sync-run-errors" />
          </>
        )}
        {!res.ok && (
          <>
            <Typography.Text type="secondary" className="tp-text-sm">失败原因（后端原话，未改写）：</Typography.Text>
            <EchoBlock text={res.reason} testid="sync-run-reason" />
            <Typography.Text type="secondary" className="tp-text-sm">
              这一笔已由后端记进该源的「最近同步」，列表已同步刷新。
            </Typography.Text>
          </>
        )}
      </div>
    </ModalShell>
  );
}

// ── 页体 ─────────────────────────────────────────────────────────────────────

function SourcesPanel() {
  const { project } = useAuth();
  const projectId = project!.id;
  const [keyword, setKeyword] = useState("");
  const [sourceFilter, setSourceFilter] = useState<string | undefined>();
  const [colPref, setColPref] = useColumnPrefs("sync-source", COL_CHOICES.map((c) => c.key));
  // D855：窄档两级收列（同 D830/D854 口径）：≤1439 先收「最近同步」，≤1200 再收「归属模块」。
  const narrowCols = useNarrowColumns();
  const narrowLayout = useNarrowLayout();
  const [drawer, setDrawer] = useState<{ editing: SyncSourceRow | null } | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [runRes, setRunRes] = useState<{ url: string; ok: boolean; body: SyncRunResult | null; reason: string } | null>(null);

  // 列表不是 Page（SyncSourceListOut 只有 items，后端一次全量）：total 恒 null ⇒ 不画
  // ListPager、不说「共 N 条」。keyword/源类型是纯前端过滤——后端这条 GET 没有
  // 对应参数，接不上就不装接得上的样子。
  const load = useCallback(async () => {
    const shell = await syncApi.list(projectId, { silent: true });
    return { items: shell?.items ?? [], total: null as number | null };
  }, [projectId]);
  const { rows, loading, error: loadError, reload, setRows } = useServerList({
    query: projectId,
    load,
    errorText: (e) => (e instanceof ApiErr ? e.message : "同步源列表加载失败"),
  });

  const moduleNames = useModuleNames(projectId);
  const moduleOptions = useMemo(
    () => Array.from(moduleNames.entries()).map(([value, name]) => ({ value, label: name })),
    [moduleNames]);

  const isFiltered = keyword.trim() !== "" || sourceFilter !== undefined;
  const filtered = useMemo(() => rows.filter((r) =>
    (!keyword.trim() || r.url.toLowerCase().includes(keyword.trim().toLowerCase()))
    && (!sourceFilter || r.source === sourceFilter)), [rows, keyword, sourceFilter]);

  // 勾选列全站统一（2026-12-11）：勾的就是表里画着的那批行（filtered），关键词/类型一变
  // 就清空——跨筛选的残留勾选会让批量条上的条数对不上眼前这张表。本表不分页，不涉及切页。
  const sel = useRowSelect<SyncSourceRow>({
    rows: filtered, getId: (r) => r.id, testIdPrefix: "sync-src",
    resetKey: projectId + "|" + keyword.trim() + "|" + (sourceFilter ?? ""),
  });
  const [batchBusy, setBatchBusy] = useState(false);

  /** 批量移除：后端只有单行 POST /api-sync-sources/{id}/delete（体内要 project_id/source_id），
   *  逐条串行并逐条记账；只删配置行，已同步进来的接口不动（与行级删除同一口径）。 */
  function batchRemove(): void {
    const targets = filtered.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: "移除选中的 " + targets.length + " 条同步源？",
      content: "只删同步配置，已同步进来的接口不会被动；URL 是这条源唯一的身份。",
      okText: "移除", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (r) => syncApi.remove(r.id, { project_id: projectId, source_id: r.id }).then(() => undefined),
            (r) => r.id, (r) => r.url);
          announceBatch(res, "已移除");
          sel.clear();
          await reload();
        } finally { setBatchBusy(false); }
      },
    });
  }

  const upsert = (row: SyncSourceRow) => setRows((prev) => {
    const i = prev.findIndex((r) => r.id === row.id);
    if (i < 0) return [...prev, row];
    const next = [...prev];
    next[i] = row;
    return next;
  });

  /**
   * 立即同步：真发网络、真等结果。失败时后端已把 {ok:false, reason} 写进 last_result
   * 再抛错——所以成功和失败都要 await reload()，让表里的「最近同步」与弹窗口径一致。
   * 失败绝不 message.success；reason 用 ApiErr.message 原文进弹窗（拉不到就说拉不到）。
   */
  async function runOne(row: SyncSourceRow): Promise<void> {
    setRunningId(row.id);
    try {
      const out = await syncApi.run(row.id, { project_id: projectId, source_id: row.id });
      setRunRes({ url: row.url, ok: true, body: out, reason: "" });
    } catch (e) {
      setRunRes({ url: row.url, ok: false, body: null,
        reason: e instanceof ApiErr ? e.message : "同步请求未能送达后端（网络/网关层失败）" });
    } finally { setRunningId(null); }
    try { await reload(); } catch { /* 表上已有 loadError Alert 兜底，弹窗不因此改口径 */ }
  }

  function removeOne(row: SyncSourceRow): void {
    Modal.confirm({
      title: "删除这条同步源？",
      content: "只删同步配置，已同步进来的接口不会被动。URL 是这条源唯一的身份。",
      okText: "删除", okButtonProps: { danger: true, "data-testid": "sync-src-delete-ok" },
      cancelText: "取消", centered: true,
      onOk: async () => {
        try {
          await syncApi.remove(row.id, { project_id: projectId, source_id: row.id });
          message.success("已删除");
          setRows((prev) => prev.filter((r) => r.id !== row.id));
        } catch { /* client 已 toast 原话 */ }
      },
    });
  }

  const cols = [
    // URL 列不定宽：整表唯一的柔性列（floor 见 scroll.x 那笔账）。URL 是这条源唯一的
    // 身份标签（后端无 name 列），所以它必须全量可复读——word-break 换行而不是省略号。
    { title: "文档 URL", dataIndex: "url", key: "url",
      render: (v: string, row: SyncSourceRow) => (
        <div>
          <Typography.Text style={{ wordBreak: "break-all" }} className="tp-text-sm">{v}</Typography.Text>
          <div style={{ display: "flex", gap: 4, flexWrap: "wrap", marginTop: 2 }}>
            {row.import_mode === "fullCoverage" && (
              <Tag data-testid={"sync-src-mode-" + row.id} color="orange">全量覆盖</Tag>
            )}
            {row.auth?.has_auth && (
              <Tag data-testid={"sync-src-auth-" + row.id} color="purple">
                认证：{row.auth.auth_type ?? "已配置"}
              </Tag>
            )}
          </div>
        </div>) },
    { title: "类型", dataIndex: "source", key: "source", width: 130,
      render: (s: string) => {
        const m = SOURCE_META[s];
        return <Tag color={m?.color ?? "default"} data-testid="sync-src-tag">{m ? `${m.label}` : s}</Tag>;
      } },
    { title: "归属模块", dataIndex: "module_id", key: "module", width: 160,
      render: (id: string | null, row: SyncSourceRow) => (
        <Typography.Text data-testid={"sync-src-module-" + row.id}>{moduleLabel(id, moduleNames)}</Typography.Text>) },
    { title: "最近同步", dataIndex: "last_result", key: "last_result", width: 220,
      render: (_: unknown, row: SyncSourceRow) => <LastSyncCell row={row} /> },
    { title: "更新时间", dataIndex: "updated_at", key: "updated_at", width: 160, defaultHidden: true,
      render: (v: string) => fmtTime(v) || "—" },
    // 对位 MeterSphere 列表操作列形态：立即同步（info，执行中 loading/禁用）/ 编辑（primary）/
    // 删除（danger）三枚圆形图标。
    { title: "操作", key: "ops", width: SYNC_OPS_WIDTH, fixed: "right" as const,
      render: (_: unknown, row: SyncSourceRow) => {
        const ops: RowOperatorItem[] = [
          {
            key: "run", label: "立即同步", icon: <PlayCircleOutlined />, tone: "info" as const,
            disabled: runningId !== null, loading: runningId === row.id,
            testId: "sync-src-run-" + row.id, onClick: () => void runOne(row),
          },
          {
            key: "edit", label: "编辑", icon: <EditOutlined />, tone: "primary" as const,
            testId: "sync-src-edit-" + row.id, onClick: () => setDrawer({ editing: row }),
          },
          {
            key: "del", label: "删除", icon: <DeleteOutlined />, tone: "danger" as const,
            testId: "sync-src-remove-" + row.id, onClick: () => removeOne(row),
          },
        ];
        return <RowActions testId="sync-src-row-actions" operators={ops} />;
      } },
  ];
  // D855：窄档收列。真浏览器实测（web/.tmp/r2-api-d855-measure.mjs，四档×侧栏两态）改前：
  //   scroll.x 972（勾选实测 72 + URL 地板 240 + 类型 130 + 归属模块 160 + 最近同步 220
  //   + 操作 150）；1440/1280 两态装得下，1152 展开 958 差 14、1024 展开 830 差 142、
  //   1024 折叠 936 差 36。
  //   ≤1439（narrowCols）先收「最近同步」220 ⇒ 752：1152 两态、1024 折叠都过。
  //   ≤1200（narrowLayout）再收「归属模块」160 ⇒ 592：1024 展开 830 也过。
  //   最近同步是状态快照、归属模块可回到源抽屉里看；URL/类型/操作不动。
  //   收列在 applyColumnPrefs **之前**：只是当前屏不让位，用户的列设置勾选/偏好一件不动，
  //   宽屏回来列还在原处（D854 projectVersions 同法）。
  const hiddenByWidth = new Set<string>();
  if (narrowCols) hiddenByWidth.add("last_result");
  if (narrowLayout) hiddenByWidth.add("module");
  const baseCols = hiddenByWidth.size ? cols.filter((c) => !hiddenByWidth.has(String(c.key))) : cols;
  const shownCols = applyColumnPrefs(baseCols, colPref);

  return (
    <div className="tp-fill tp-fill-body" data-testid="api-sync-sources-body">
      <ListPanel toolbar={(<>
        {loadError && (
          // 不 closable（notifyChannels.tsx:503 同法）：失败时表里零行，这条是「这一屏
          // 没取到」的唯一证据，× 掉它就只剩一张看起来「还没有同步源」的空表。
          <Alert type="error" showIcon style={{ marginBottom: 12 }} data-testid="sync-src-load-error"
            message="同步源列表没取到" description={<EchoBlock text={loadError} />} />
        )}
        <FilterBar actions={(
          <>
            <ColumnSettingsPopover allColumns={COL_CHOICES} pref={colPref} onChange={setColPref} />
            <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
              data-testid="sync-src-reload" onClick={() => void reload()} /></Tooltip>
            <Button type="primary" icon={<PlusOutlined />} data-testid="sync-src-create"
              onClick={() => setDrawer({ editing: null })}>新建同步源</Button>
          </>
        )}>
          <Input.Search allowClear placeholder="按 URL 关键词（本页过滤）" value={keyword}
            style={{ width: 220 }} data-testid="sync-src-search"
            onChange={(e) => setKeyword(e.target.value)} />
          <Select allowClear placeholder="规范类型" value={sourceFilter} style={{ width: 150 }}
            data-testid="sync-src-filter-source" onChange={(v) => setSourceFilter(v)}
            options={Object.entries(SOURCE_META).map(([value, m]) => ({ value, label: `${m.label}（${value}）` }))} />
        </FilterBar>
      </>)}>
        {/* 权限门在页体：本面板只对 can("api:def:create") 渲染（后端六条 @service 同一把尺，
            能看列表就能建/改/删/跑），所以批量移除恒是真动作；没有这位的人看到的是 PermEmpty
            而不是一张带假删除钮的表——这里不需要「退化成导出」的分支。
            批量入口 2026-12-11 收进行首竖排 ⋮ 的菜单（见 batchMenu），不再在表上方插一条横条。 */}
        <AdminTable<SyncSourceRow> rowKey="id" loading={loading} dataSource={filtered} columns={shownCols}
          batchMenu={rowSelBatch(sel.bulk, [{
            key: "remove", label: "批量移除", danger: true, testId: "sync-src-batch-remove", onClick: batchRemove,
          }], "sync-src-batch-bar", batchBusy)}
          // 勾选列宽（SELECT_COL_WIDTH = 72）计入横向溢出的那笔账（columnsScrollX 的 selectWidth 就是它）。
          rowSelection={sel.rowSelection}
          scroll={{ x: columnsScrollX(shownCols, SELECT_COL_WIDTH, 240) }}
          locale={{ emptyText: (
            <EmptyState testId="sync-src-empty"
              variant={loadError ? "error" : isFiltered ? "filtered" : "first"}
              title={loadError ? "同步源列表未取到，以上方提示为准"
                : isFiltered ? "当前筛选下没有同步源" : "还没有同步源"}
              desc={loadError ? undefined
                : isFiltered ? "清掉 URL 关键词或类型即可看到全部同步源（关键词只在本页已取回的列表里过滤）。"
                  : "登记一个 OpenAPI/Swagger 文档地址，之后可手动或定时同步成接口。"}
              primary={loadError ? undefined
                : isFiltered ? (
                  <Button size="small" data-testid="sync-src-empty-clear"
                    onClick={() => { setKeyword(""); setSourceFilter(undefined); }}>清除筛选</Button>
                ) : (
                  <Button type="primary" icon={<PlusOutlined />} data-testid="sync-src-create-empty"
                    onClick={() => setDrawer({ editing: null })}>新建同步源</Button>
                )} />
          ) }}
          cardFooter={(
            <div className="tp-cardfoot">
              <Typography.Text className="tp-cardfoot-note tp-text-sm" type="secondary">
                同步源由后端整表返回（无分页/服务端搜索）；「立即同步」与定时任务走同一个同步引擎。
              </Typography.Text>
            </div>
          )} />
      </ListPanel>
      <SourceDrawer open={drawer !== null} editing={drawer?.editing ?? null} projectId={projectId}
        moduleOptions={moduleOptions} onClose={() => setDrawer(null)} onSaved={upsert} />
      <RunResultModal res={runRes} onClose={() => setRunRes(null)} />
    </div>
  );
}

export default function ApiSyncSourcesPage() {
  const { project, user } = useAuth();
  // 门 = api:def:create，不是 :read——这是后端 HTTP 派发真正验的那一位（core/service.py
  // 对 GET 也先 ctx.require(spec.perm)，而 list 的 spec.perm 就是 api:def:create）。
  // 按 :read 画门会放行一个连列表请求都会 403 的角色，属于最恶劣的假门。
  const perms = patternsForProject(project, user?.is_system_admin);
  const mayManage = can(perms, "api:def:create");
  return (
    <div data-testid="page-api-sync-sources" className="tp-fill-stack">
      <PageHead title="同步源" desc="OpenAPI / Swagger 文档地址的登记与同步（手动或配合定时任务）。" />
      <ProjectGate>
        {mayManage ? <SourcesPanel /> : (
          <PermEmpty
            error={new ApiErr("insufficient_permission", "缺少权限：api:def:create", 403, { perm: "api:def:create" })}
            projectName={project?.name ?? "当前项目"} context="同步源管理" />
        )}
      </ProjectGate>
    </div>
  );
}
