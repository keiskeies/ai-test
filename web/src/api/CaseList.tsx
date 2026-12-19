// 接口详情里的用例列表（§11.4.5）：继承 + 按键覆盖 + 数据集绑定 + 单用例调试。
//
// 覆盖层只在「用户真动过」时才提交：打开新建即完全继承（overlay=null），
// 改一项就只有那一项进覆盖层——把接口的 URL 抄一遍存进用例，接口改了用例不会跟，
// 这是继承语义最容易被做错的地方。「恢复继承」走 request_unset 把键真删掉。
import { useEffect, useMemo, useRef, useState } from "react";
import { Alert, Button, Input, Select, Space, Table, Tag, Tooltip, Typography, message, Modal } from "antd";
import { DeleteOutlined, PlayCircleOutlined, PlusOutlined, ReloadOutlined, RestOutlined, StarOutlined, UndoOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import { BatchMenuProvider, type BatchMenuSpec } from "../ui/batchMenu";
import { ApiErr, get, patch, post } from "../api/client";
import type { ApiDef, CaseRow, DatasetRow } from "./api";
import type { Assertion, ExtractorRow } from "./req";
import DebugPanel from "./DebugPanel";
import type { DebugResult } from "./DebugPanel";
import RequestEditor, { fromDraft, toDraft, draftTimeouts } from "./RequestEditor";
import type { Draft } from "./RequestEditor";
import ProtocolRequestEditor from "./ProtocolRequestEditor";
import { protocolIdentity } from "./protocols";
import { fmtTime } from "../shared/timefmt";
import { STATUSES, vocabMeta } from "../shared/runVocab";
import ExtractorListEditor, { cleanExtractors } from "./ExtractorListEditor";
import { can } from "../auth/perms";
import { cleanRequest } from "./req";
import { perfApi, type PerfCaseConvertOut } from "./performance";
import { apiCaseApi } from "./apiCase";
import SelectScopeTitle from "../ui/SelectScopeTitle";
import { SELECT_COL_WIDTH_SCOPE } from "../ui/useRowSelect";
import { MAX_SELECT_ALL, fetchAllIdsByCursor } from "../shared/selectAll";
import { useRowDeepLink } from "../shared/deepLink";
import ModalShell from "../ui/ModalShell";
import EditorField from "../ui/EditorField";
// D685：批量编辑弹窗的「所属版本」候选。与 ApiCaseView 同一份真相（shared/versionOptions），
// 各拉各的会让「关掉版本管理」之后两处下拉分成两半。
import { useVersionOptionsFetch } from "../shared/versionOptions";
import type { ColumnsType } from "antd/es/table";
import { ColumnSettingsPopover, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX, type ColumnChoice } from "../shared/listFilters";
// F-10 接线：行菜单「查看引用」。本页传 api_case ⇒ api/references.ts 发计划轴
// （POST /plan-case-refs）+ 场景轴（GET /scenario-references?case_id=）两发。
import ReferencesDrawer from "../ui/ReferencesDrawer";

const PRIORITIES = ["P0", "P1", "P2", "P3"];
const PRIO_COLOR: Record<string, string> = { P0: "red", P1: "volcano", P2: "blue", P3: "default" };

// D685：批量编辑的三态哨兵（与 ApiCaseView.tsx:101-102 逐字镜像）。「不改动」是显式 KEEP，
// 版本另给 CLEAR（解绑）——用 undefined 兼职「清除」会误改 N 行的版本。
// ApiCase 无 tags 列，故只有优先级/可见性/版本三项，没有标签两项。
const KEEP = "__keep__";
const CLEAR = "__clear__";

// D508：用例列表列设置面板的列描述（顺序即面板顺序）。操作列不进面板——它带着回收/
// 彻底删除的出口，收起来会把出口弄丢。defaultHidden 与 caseColumns 的列定义逐项同值。
const CASE_COL_CHOICES: ColumnChoice[] = [
  { key: "name", label: "用例" },
  { key: "priority", label: "优先级" },
  { key: "st", label: "状态", defaultHidden: true },
  { key: "tg", label: "标签", defaultHidden: true },
  { key: "over", label: "覆盖" },
  { key: "ds", label: "数据集", defaultHidden: true },
  { key: "as", label: "追加断言", defaultHidden: true },
  { key: "ex2", label: "提取器", defaultHidden: true },
  { key: "ex", label: "可执行" },
  { key: "exec", label: "执行结果" },
  { key: "pass", label: "通过率" },
  { key: "ver", label: "版本", defaultHidden: true },
  { key: "owner", label: "创建人", defaultHidden: true },
  { key: "created", label: "创建时间", defaultHidden: true },
  { key: "upd", label: "更新时间", defaultHidden: true },
];
const CASE_COL_KEYS = CASE_COL_CHOICES.map((c) => c.key);
// 用例名列是唯一可伸缩列：吃容器盈余而不是被等比摊薄（ApiCaseView 同口径 NAME_FLOOR）。
const CASE_NAME_FLOOR = 220;

// 0127 P0-2：MS 用例状态词表（与后端 CASE_STATUSES 同串）
const CASE_STATUS_OPTS = ["Prepare", "Underway", "Completed"];
const CASE_STATUS_LABEL: Record<string, string> = {
  Prepare: "未开始", Underway: "进行中", Completed: "已完成",
};
const CASE_STATUS_COLOR: Record<string, string> = {
  Prepare: "default", Underway: "processing", Completed: "success",
};
function splitCaseTags(v: string): string[] {
  return [...new Set(v.split(/[,，]/).map((x) => x.trim()).filter(Boolean))];
}
function isAbortErr(e: unknown): boolean {
  return e instanceof DOMException && e.name === "AbortError";
}
/** 批量执行环境选择：默认当前列表环境；受控值由父组件保存，供确认按钮读取。 */
function BatchRunEnvSelect({ initial, onChange, options }: {
  initial: string | null; onChange: (v: string | null) => void;
  options: { value: string; label: string }[];
}) {
  const [v, setV] = useState<string | null>(initial);
  return (
    <div data-testid="case-batch-run-env" style={{ marginTop: 8 }}>
      <Select style={{ width: "100%" }} value={v ?? undefined} allowClear
        placeholder="执行环境（留空使用当前环境）"
        options={options}
        onChange={(nv) => { const val = nv ?? null; setV(val); onChange(val); }} />
    </div>
  );
}

// D501：「其他设置」四档也进覆盖层（与后端 protocol_specs.OVERLAY_KEYS["http"] 同字符串）。
// D502：再加请求级前置/后置等待两档。
// D506：自动重定向（跟随 + 每跳留痕）与跟随重定向并列同口径。
const OVERLAY_KEYS = ["method", "url", "params", "headers", "auth", "body", "timeout_ms",
  "timeouts", "follow_redirects", "auto_redirects", "connect_retries", "max_redirects",
  "pre_delay_ms", "post_delay_ms", "pre_sql", "post_sql"] as const;
type OverlayKey = (typeof OVERLAY_KEYS)[number];

/**
 * D501：覆盖键 → 草稿里承载它的那几格。timeouts 在草稿里是摊开的 connect_ms/response_ms
 * 两格（输入框直接绑定），比较「改没改」时得按合成后的对象比，不能比 draft.timeouts
 * （Draft 里根本没有这个键）。其余七键同名直取。
 */
const OVERLAY_DRAFT_FIELDS: Record<OverlayKey, (d: Draft) => unknown> = {
  method: (d) => d.method,
  url: (d) => d.url,
  params: (d) => d.params,
  headers: (d) => d.headers,
  auth: (d) => d.auth,
  body: (d) => d.body,
  timeout_ms: (d) => d.timeout_ms,
  timeouts: (d) => draftTimeouts(d),
  // 跟随重定向是开关：false 就是「继承环境」（后端只认 true），比较的是三态投影。
  follow_redirects: (d) => (d.follow_redirects === true ? true : null),
  // D506：自动重定向同口径——只有 true 才是覆盖，false/缺省都等于继承。
  auto_redirects: (d) => (d.auto_redirects === true ? true : null),
  connect_retries: (d) => d.connect_retries,
  max_redirects: (d) => d.max_redirects,
  pre_delay_ms: (d) => d.pre_delay_ms,
  post_delay_ms: (d) => d.post_delay_ms,
  pre_sql: (d) => d.pre_sql,
  post_sql: (d) => d.post_sql,
};

const KEY_LABEL: Record<string, string> = {
  method: "方法", url: "URL", params: "参数", headers: "请求头", auth: "认证", body: "Body",
  timeout_ms: "超时",
  // D501：其他设置四档
  timeouts: "分档超时", follow_redirects: "跟随重定向", connect_retries: "重试次数",
  max_redirects: "重定向上限",
  // D506：自动重定向（跟随 + 每跳留痕）
  auto_redirects: "自动重定向",
  // D502：请求级等待两档
  pre_delay_ms: "前置等待", post_delay_ms: "后置等待",
  // D503：请求级 SQL 两档
  pre_sql: "前置 SQL", post_sql: "后置 SQL",
  // D399：TCP/SQL 覆盖键（与后端 protocol_specs.OVERLAY_KEYS 同字符串）
  host: "主机", port: "端口", payload: "发送内容", encoding: "编码", read_mode: "读取方式",
  read_bytes: "读取字节数", max_bytes: "最大字节数", connect_timeout_ms: "连接超时",
  read_timeout_ms: "读取超时", data_source: "数据源", sql: "SQL", max_rows: "最大行数",
  commit: "允许写入",
  // D400：WebSocket 覆盖键（与后端 protocol_specs.OVERLAY_KEYS 同字符串；url 沿用上面的「URL」）
  send: "发送内容", subprotocols: "子协议", receive: "收帧策略",
  close_after: "收完关闭",
  // D402：SSH 覆盖键（connection 复用上面的「连接」语义，另给 command/pty/read_until）
  connection: "连接", command: "命令", pty: "PTY", read_until: "读到即停",
  // D404/D405：MQTT / AMQP 覆盖键
  operation: "操作", topic: "主题", qos: "QoS", retain: "保留消息",
  payload_encoding: "载荷编码", wait: "等待策略", exchange: "交换机",
  routing_key: "路由键", queue: "队列", declare: "拓扑声明", properties: "消息属性",
  // D406：Dubbo 覆盖键（registry 是「直连地址 / 连接」，与 ssh/mqtt 的 connection 不同名；
  // method 沿用上面的「方法」）
  registry: "直连地址", interface: "接口", service_version: "服务版本", group: "分组",
  parameter_types: "参数类型", args: "参数", attachments: "附加信息",
  serialization: "序列化",
};
/** D399：非 HTTP 协议可覆盖的请求键（HTTP 仍用上面的 OVERLAY_KEYS）。 */
const PROTO_OVERLAY_KEYS: Record<string, readonly string[]> = {
  tcp: ["host", "port", "payload", "encoding", "read_mode", "read_bytes",
        "max_bytes", "connect_timeout_ms", "read_timeout_ms"],
  sql: ["data_source", "sql", "params", "max_rows", "timeout_ms", "commit"],
  websocket: ["url", "headers", "subprotocols", "send", "receive", "close_after"],
  ssh: ["connection", "command", "pty", "timeout_ms", "read_until"],
  mqtt: ["connection", "operation", "topic", "qos", "retain", "payload",
         "payload_encoding", "wait"],
  amqp: ["connection", "operation", "exchange", "routing_key", "queue",
         "declare", "payload", "properties", "wait"],
  dubbo: ["registry", "interface", "service_version", "group", "method",
          "parameter_types", "args", "attachments", "timeout_ms", "serialization"],
};

// —— 「被场景引用」409 的共用拦截态（D86）——
// 接口回收（api.tsx removeDef）与用例回收（本页 remove）吃同一套后端错误体：
// case_services._blocked 与 services._blocked_definition 同码 referenced_by_scenario、
// 同形状 details（只有顶层键 case_id/definition_id 不同），所以两处的拦截 DOM 共用这一份。
// 放本文件、由 api.tsx 具名引入：api.tsx 本就 import 本文件，不引入新循环。
// 口径沿用 uiElements.tsx:320（details 原样列出 + 隐瞒的诚实分支）与
// notifyChannels.tsx:465（count 加粗 + 逐条 <li>），不发明第三种。
export interface ScenarioRefItem { scenario_id: string; scenario_name: string; step_keys: string[] }
export interface ScenarioBlockDetails { count: number; scenarios: ScenarioRefItem[]; reason?: string }

/** 409 referenced_by_scenario → 拦截态数据；其它错误返回 null（照旧走 client 的 toast）。 */
export function scenarioBlockOf(e: unknown): ScenarioBlockDetails | null {
  if (!(e instanceof ApiErr) || e.code !== "referenced_by_scenario") return null;
  const d = (e.details ?? {}) as { count?: number; scenarios?: ScenarioRefItem[]; reason?: string };
  return { count: d.count ?? 0, scenarios: d.scenarios ?? [], reason: d.reason };
}

/**
 * 拦截弹窗：点名引用者（「场景名」步骤 a、b 逐条列出）+ 明细可见时的 force 第二步。
 * reason=missing_scenario_read（明细被隐瞒）时后端连 force 一起拦
 * （case_services.py:269、services.py:243——不知道断的是谁的步骤就不许硬断），
 * 所以这里只给「知道了」：摆一个按下去仍 409 的 force 是假门（§13 纪律 1）。
 */
export function ScenarioRefsBlockModal({ subject, details, blurb, testid, busy, maySeeRefs, onCancel, onForce }: {
  subject: string; details: ScenarioBlockDetails | null; blurb: string; testid: string;
  busy?: boolean; maySeeRefs: boolean; onCancel: () => void; onForce: () => void;
}) {
  // 双保险口径照 notifyChannels.tsx:474（details_hidden || !maySeeSchedule）：
  // 服务端 reason 为准，前端 scenario:read 判定是同尺兜底——两边任一说不许看，
  // 就不摆 force（后端 services.py:243 在 hidden 时连 force 一起拦，摆出来就是假门）。
  const hidden = details?.reason === "missing_scenario_read" || !maySeeRefs;
  const shown = details?.scenarios ?? [];
  return (
    <ModalShell open={details !== null} destroyOnHidden size="md" centered
      title="回收被拦截：还有场景在引用它"
      okText={hidden ? "知道了" : "仍要回收（会断掉这些步骤）"}
      okButtonProps={{ danger: !hidden, loading: busy, ...(hidden ? {} : { "data-testid": testid + "-force" }) }}
      cancelText="取消" cancelButtonProps={hidden ? { style: { display: "none" } } : undefined}
      onOk={() => (hidden ? onCancel() : onForce())} onCancel={onCancel}>
      <div data-testid={testid}>
        <Typography.Paragraph>
          「{subject}」被 <Typography.Text strong>{details?.count ?? 0}</Typography.Text> 个未回收场景引用。
        </Typography.Paragraph>
        {hidden ? (
          <Typography.Paragraph type="secondary" data-testid={testid + "-hidden"}>
            引用明细需要 scenario:read 权限，当前看不到是哪些场景——数量照报、明细隐瞒是刻意的，
            请联系有该权限的成员先在场景里解绑（这种情况带 force 后端同样会拒）。
          </Typography.Paragraph>
        ) : (
          <>
            <ul style={{ margin: 0, paddingLeft: 20 }}>
              {shown.map((s) => (
                <li key={s.scenario_id} data-testid={testid + "-item"}>
                  <Typography.Link href={"#/scene/" + s.scenario_id}>「{s.scenario_name}」</Typography.Link>
                  {s.step_keys.length > 0 && (
                    <Typography.Text type="secondary"> 步骤 {s.step_keys.join("、")}</Typography.Text>
                  )}
                </li>
              ))}
            </ul>
            {(details?.count ?? 0) > shown.length && (
              <Typography.Text type="secondary">…等 {details?.count} 个场景</Typography.Text>
            )}
            <Typography.Paragraph type="secondary" style={{ marginTop: 8 }}>
              {blurb}
            </Typography.Paragraph>
          </>
        )}
      </div>
    </ModalShell>
  );
}

export default function CaseList({ def, envId, perms, onChanged, onCount, locateCaseId }: {
  def: ApiDef; envId: string | null; perms: string[];
  onChanged?: () => void; onCount?: (n: number | null) => void;
  /**
   * L-4「落地即定位」：跨页带来的用例 id，列表落地后把那一行认出来、标出来、滚过去。
   * 出口只有 `pages/api.tsx` 的深链（`?def=<接口>&tab=case&case=<用例>`，来源是
   * `pages/api/ApiCaseView.tsx:178` 的「打开用例」与 Ctrl+K）。可选、缺省 null：
   * 所有既有渲染点不传它就等于「没带定位意图」，行为一字不变。
   */
  locateCaseId?: string | null;
}) {
  const canCreate = can(perms, "api:case:create");
  const canUpdate = can(perms, "api:case:update");
  const canDelete = can(perms, "api:case:delete");
  const canDebug = can(perms, "api:debug:run");
  const canRun = can(perms, "api:case:run");
  // D365：转压测的写位是性能域，不是接口域——用户有 api:case 全权不代表能建性能用例。
  const canPerfCreate = can(perms, "performance:case:create");
  // D508：列显隐偏好。viewType="api_case" 独占一份 localStorage 键，这一页藏列不串到别处。
  const [colPref, setColPref] = useColumnPrefs("api_case", CASE_COL_KEYS);
  // 列表取失败 ≠ 查到了 0 条（第 7 处同款：datasets/reports/runs/scenes/api/adbCases 都改过，
  // 这里漏了）。failed 同时管三件事：表格空态说人话、Tab 计数改口、上方亮一条不可关的横幅。
  const [rows, setRows] = useState<CaseRow[]>([]);
  const [datasets, setDatasets] = useState<DatasetRow[]>([]);
  // 数据集那腿单独一组旗标：它和用例列表是两只独立的 GET，用同一个 failed 会让
  // 「用例取到了、只有数据集没取到」也把整页判成加载失败。
  const [dsFailed, setDsFailed] = useState(false);
  const [dsDenied, setDsDenied] = useState(false);
  const [failed, setFailed] = useState(false);
  // 403 单独一句：刷新的确不会改变结论，而「网络不通」会把缺权限说成等一会儿就好。
  // 两条 403 来路（非成员 / 缺 api:case:read）前端分不出细节，句子按两者并列说。
  const [denied, setDenied] = useState(false);
  const [loading, setLoading] = useState(false);
  const [editing, setEditing] = useState<CaseRow | "new" | null>(null);
  const [name, setName] = useState("");
  const [prio, setPrio] = useState("P2");
  const [caseStatus, setCaseStatus] = useState("Prepare");
  const [tagsText, setTagsText] = useState("");
  const [caseEnvId, setCaseEnvId] = useState<string | null>(null);
  const [envs, setEnvs] = useState<{ id: string; name: string }[]>([]);
  const [envsFailed, setEnvsFailed] = useState(false);
  const [historyCase, setHistoryCase] = useState<CaseRow | null>(null);
  const [historyRows, setHistoryRows] = useState<{
    id: string; status: string; trigger?: string | null; env_name?: string | null;
    elapsed_ms?: number | null; error?: string | null; created_at?: string | null;
    created_by_name?: string | null }[]>([]);
  const [historyTotal, setHistoryTotal] = useState(0);
  const [historyBusy, setHistoryBusy] = useState(false);
  const [syncOpen, setSyncOpen] = useState(false);
  const [syncTarget, setSyncTarget] = useState<string | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [batchEnvId, setBatchEnvId] = useState<string | null>(envId);
  const [editStatus, setEditStatus] = useState<string>(KEEP);
  const [editTagsAdd, setEditTagsAdd] = useState("");
  const [editTagsRemove, setEditTagsRemove] = useState("");
  const debugAbortRef = useRef<AbortController | null>(null);
  const modalAbortRef = useRef<AbortController | null>(null);
  const runAbortRef = useRef<AbortController | null>(null);
  const [dsId, setDsId] = useState<string | null>(null);
  const [draft, setDraft] = useState<Draft>(() => toDraft(null));
  // D399：非 HTTP 的覆盖层单独走原始 JSON（HTTP 仍走 Draft，语义逐字不变）。
  const protocol = def.protocol ?? "http";
  const isHttp = protocol === "http";
  const protoKeys = PROTO_OVERLAY_KEYS[protocol] ?? [];
  const [rawDraft, setRawDraft] = useState<Record<string, unknown>>({});
  const [rawTouched, setRawTouched] = useState<string[]>([]);
  // D356：提取器跟着用例走，不跟请求对象走（后端 api_case.extractors 一列，覆盖层里没有它）。
  // 所以它是与 draft 平级的第二段状态：不进 touched/unset，也没有「恢复继承」——
  // 提取器是这条用例自己的声明，不是从接口继承来的东西。
  const [extractors, setExtractors] = useState<ExtractorRow[]>([]);
  const [touched, setTouched] = useState<OverlayKey[]>([]);
  const [unset, setUnset] = useState<OverlayKey[]>([]);
  const [saving, setSaving] = useState(false);
  const [result, setResult] = useState<DebugResult | null>(null);
  // 「让 Pilot 分析」的对象名：哪条用例只有 debugOne 知道，故跟着 result 成对存、成对清。
  // 单存 result 再让面板猜名字，猜出来的就是撒谎（§13 纪律 1）。
  const [resultSubject, setResultSubject] = useState<string | null>(null);
  const [debugging, setDebugging] = useState<string | null>(null);
  // D498：弹窗内「调试草稿」的进行中旗标（与行操作的 debugging 分开：同时只可能按下一个，
  // 但两把钮的 loading 语义各自独立，混用会让点行上的调试把弹窗里的钮也转起来）。
  const [modalDebugging, setModalDebugging] = useState(false);
  // D228「运行」：独立执行接口用例（落 api_case run，trigger=manual），与「调试」
  // 共用后端执行链；这里只回一句结论并刷新列表，不抢调试面板的位置。
  const [running, setRunning] = useState<string | null>(null);
  // 回收站视图（§11.4.5/§4.4）：用例能回收，就得看得见、回得来、也能彻底删掉
  const [inRecycled, setInRecycled] = useState(false);
  // D273：批量选择（正常视图=批量回收，回收站视图=批量恢复）。换接口/换视图一律清空：
  // 选中行在另一个视图里根本不可见，留着就是拿看不见的名单按下批量钮。
  const [selected, setSelected] = useState<string[]>([]);
  // D396：表头「选择所有数据 / 选择可见数据」。本列表是**游标分页**（后端只有
  // next_cursor，没有 total），所以「所有数据」按游标翻页拉全量 id；
  // 总数未知时菜单如实写「总数未知」，不拿当前页行数冒充总数。
  const [selAll, setSelAll] = useState(false);
  const [selAllBusy, setSelAllBusy] = useState(false);
  const selAllRef = useRef(false);
  const selAllSigRef = useRef("");
  // D396：表格自带分页（antd 默认 10/页，在已加载的 50 行里翻页）。
  // 「可见数据」必须指**当前表格页**这 10 行，而不是已加载的 50 行——
  // 两处计数口径不一致时，用户勾的是眼前这页、批量条却报 50，是第一句谎。
  const TABLE_PAGE_SIZE = 10;
  const [tablePage, setTablePage] = useState(1);
  const [purge, setPurge] = useState<CaseRow | null>(null);
  const [purgeName, setPurgeName] = useState("");
  // F-10「查看引用」的当前行。存**行对象**而不是 id：抽屉标题那句「对象「X」正被谁引用」
  // 要显示看的是谁，拿 id 回当前页的 rows 里查名字是第二次真相（翻过页后就查不到了）。
  const [refsRow, setRefsRow] = useState<CaseRow | null>(null);
  const [purging, setPurging] = useState(false);
  // D685：批量编辑（镜像 ApiCaseView 的三态哨兵）。三项各自独立，「不改动」是显式 KEEP。
  const [editOpen, setEditOpen] = useState(false);
  const [editPrio, setEditPrio] = useState<string>(KEEP);
  const [editPublic, setEditPublic] = useState<string>(KEEP);
  const [editVersion, setEditVersion] = useState<string>(KEEP);
  const [editBusy, setEditBusy] = useState(false);
  const versionOpts = useVersionOptionsFetch(def.project_id);
  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const r = await get<{ items: { id: string; name: string }[] }>(
          "/envs?project_id=" + encodeURIComponent(def.project_id) + "&size=200", { silent: true });
        if (!alive) return;
        setEnvs(r.items ?? []); setEnvsFailed(false);
      } catch {
        if (alive) { setEnvs([]); setEnvsFailed(true); }
      }
    })();
    return () => { alive = false; };
  }, [def.project_id]);
  const envOptions = envs.map((e) => ({ value: e.id, label: e.name }));
  // 回收 409「被场景引用」的拦截态（D86）：非空即弹窗，force 成功后清空
  const [blocked, setBlocked] = useState<{ case: CaseRow; details: ScenarioBlockDetails } | null>(null);
  const [blocking, setBlocking] = useState(false);
  // D365：转压测回执。性能域没有 params/auth/assertions/提取器/数据集槽位，这些进
  // discarded 如实回显；只搬得动的请求面（method/url/headers/body/timeout）进性能用例。
  const [convertOut, setConvertOut] = useState<PerfCaseConvertOut | null>(null);
  const [convertSrc, setConvertSrc] = useState<string | null>(null);
  const [convertBusy, setConvertBusy] = useState(false);
  // D671 行内复制（后端 api_case_copy 早就提交了，界面上一直没有入口 = 零把手）。
  // 存**行对象**而不是 id：弹窗标题与 placeholder 都要念源用例名，拿 id 回 rows 里查是
  // 第二次真相（refsRow 同一条理由）。copyName 空串就是「留空」，不当哨兵用。
  const [copySrc, setCopySrc] = useState<CaseRow | null>(null);
  const [copyName, setCopyName] = useState("");
  const [copying, setCopying] = useState(false);
  async function submitCopy(): Promise<void> {
    if (!copySrc) return;
    setCopying(true);
    try {
      const body: { project_id: string; case_id: string; name?: string } = {
        project_id: def.project_id, case_id: copySrc.id,
      };
      const nm = copyName.trim();
      // 名字留空 = **不发 name 键**（不是发 ""、也不是发 null）：后端 `name` 是
      // min_length=1，空串当场 422；「- 副本」这个后缀由后端一处定（case_services 里
      // f"{src.name} - 副本"），前端再拼一份就是两个名字，而重名 409 的判定只在后端那一处。
      if (nm) body.name = nm;
      // definition_id 同样刻意不发：这一屏本来就钉在 def.id 这一个接口下，「复制到别的接口」
      // 不是这个把手的意图（后端省略 = 留在源定义下）。
      const out = await apiCaseApi.copy(copySrc.id, body);
      message.success("已复制为「" + out.name + "」");
      setCopySrc(null); setCopyName("");
      // 必须重拉：副本是新的一行，列表是后端算的（新建/回收那几条同款），本地拼一行会把
      // 后端的 sort / 责任人 / 可执行判定都说成猜的。onChanged 让外层 Tab 的计数跟着改口。
      await load(); onChanged?.();
    } catch { /* 红字已由 client 弹（默认名撞车 409 / 归档项目 403 原话）；弹窗留着可改名重试 */ }
    finally { setCopying(false); }
  }

  async function openConvert(c: CaseRow): Promise<void> {
    if (!c.effective_request) return; // 缺 URL 的用例源请求都定不了，后端也会 409，前端先拦一句
    setConvertSrc(c.name);
    setConvertOut(null);
    setConvertBusy(true);
    try {
      const out = await perfApi.convert({
        project_id: def.project_id, source_type: "api_case", source_id: c.id,
      });
      setConvertOut(out);
    } catch { /* 409/403/404 由 client 弹；弹窗留着可重试 */ }
    finally { setConvertBusy(false); }
  }

  // 接口的请求对象 = 继承基线：编辑框拿它当显示值，恢复继承也回到它
  const base = useMemo(() => toDraft(def.request ?? null), [def.request]);
  const dsName = useMemo(() => {
    const m: Record<string, string> = {};
    for (const d of datasets) m[d.id] = d.name;
    return m;
  }, [datasets]);

  // D333：只看我关注的。与接口的同名开关同口径（下推 SQL，本地不截断），
  // 之所以放在这里而不是接口抽屉的外层：这一屏的行本来就是这一个接口的用例。
  // 抽屉 destroyOnHidden，换接口就是重新挂载，所以不需要「换接口时关掉」的副作用。
  const [followedOnly, setFollowedOnly] = useState(false);
  // D417（裁定 A）：全页唯一的「被筛了吗」谓词——读的就是 listPath 真编进 WHERE 的轴，
  // 且只看已提交值。listPath 逐行读过：recycled=true 换的是**数据集**（裁定 B，回收站
  // 不是筛选，空回收站说「回收站是空的」而不是「当前筛选下没有」），剩下的尺子只有
  // followed_by_me 一把。&!inRecycled 不是第二把尺子，而是裁定 B 的落点：「我关注的」
  // 开关本就只在正常视图渲染（:716），但 followedOnly 在进回收站后仍为真、参数照发，
  // 空回收站必须走「回收站是空的」而不是筛选口径。它同时驱动空态的 variant、口径句、
  // primary 三样。
  const isFiltered = followedOnly && !inRecycled;

  /** D396：列表地址的唯一组装点——load 与「选择所有数据」的游标翻页共用。 */
  function listPath(size: number, cursor: string | null): string {
    return "/api-cases?project_id=" + encodeURIComponent(def.project_id)
      + "&definition_id=" + encodeURIComponent(def.id)
      + (inRecycled ? "&recycled=true" : "")
      + (followedOnly ? "&followed_by_me=true" : "")
      + "&size=" + size
      + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
  }

  async function load(): Promise<void> {
    setLoading(true);
    setFailed(false);
    try {
      const r = await get<{ items: CaseRow[]; next_cursor?: string | null }>(
        listPath(50, null), { silent: true });
      setRows(r.items);
    } catch (e: unknown) {
      setRows([]); setFailed(true);
      setDenied(e instanceof ApiErr && e.status === 403);
    } finally { setLoading(false); }
  }

  /** D333：行内关注。回执说话，不做乐观翻转（两个人同时点星时数字要只有一个真相）。 */
  async function toggleFollow(c: CaseRow): Promise<void> {
    try {
      const out = await post<{ following: boolean; follower_count: number }>(
        "/api-cases/" + c.id + (c.followed ? "/unfollow" : "/follow"),
        { project_id: def.project_id, case_id: c.id });
      if (followedOnly && !out.following) await load();
      else setRows((prev) => prev.map((x) => (x.id === c.id ? { ...x, followed: out.following } : x)));
    } catch { /* client 已 toast */ }
  }

  useEffect(() => { void load(); }, [def.id, def.version, inRecycled, followedOnly]);
  // 换个接口就退出回收站：停在上一个接口的墓碑堆里看新接口，只会让人以为它被删空了
  useEffect(() => {
    selAllRef.current = false; setSelAll(false);
    setInRecycled(false); setSelected([]); setTablePage(1);
  }, [def.id]);
  // D273：切视图清选择——批量钮只对当前视图的行有意义（回收站的名单不该带进正常视图）
  useEffect(() => {
    selAllRef.current = false; setSelAll(false); setSelected([]); setTablePage(1);
  }, [inRecycled]);
  // D396：「我关注的」是筛选轴，变了就退出全选并清空（不拿旧条件的 id 批量改新结果集）
  const filterSig = JSON.stringify([def.id, inRecycled, followedOnly]);
  useEffect(() => {
    if (selAllRef.current && selAllSigRef.current !== filterSig) {
      selAllRef.current = false; setSelAll(false); setSelected([]); setTablePage(1);
    }
  }, [filterSig]);

  // ── D396：表头全选范围（复刻 MS「选择所有数据 / 选择可见数据」）───────────────
  const lastTablePage = Math.max(1, Math.ceil(rows.length / TABLE_PAGE_SIZE));
  const safeTablePage = Math.min(tablePage, lastTablePage);
  const pageRows = rows.slice((safeTablePage - 1) * TABLE_PAGE_SIZE, safeTablePage * TABLE_PAGE_SIZE);

  // ── L-4 落地即定位 ────────────────────────────────────────────────────────────
  // 这一页是**客户端翻页**：已加载的 50 行在前端切成 10 行/页（D396），所以「带来的
  // 用例在第几页」在这里算得出来，onHit 把页码切过去，DOM 里才有那一行可滚。
  // loading 必须传：换接口/换版本时旧行还挂在屏上（load 的依赖见 :374），
  // 不挡住就会拿上一屏的行认这一屏的定位。
  // 只在已加载的 50 行里认：游标分页（listPath :341）没有按 id 反查页码的能力，
  // 那条用例没在这一批里就老实说「没在这一批里」（下方横幅），绝不静默、也不假装高亮。
  // 空列表不结算 miss（hook 内的 rows.length 闸）：那时空态自己会说「还没有用例」，
  // 比「这条不在列表里」准，两句同时出现反而像是两套口径。
  const deepLink = useRowDeepLink({
    target: locateCaseId ?? null,
    rows,
    loading,
    onHit: (id) => {
      const page = Math.floor(rows.findIndex((r) => r.id === id) / TABLE_PAGE_SIZE) + 1;
      setTablePage(Math.min(Math.max(page, 1), lastTablePage));
    },
  });
  /** 只选当前表格页（MS 的「选择可见数据」） */
  function pickVisible(on: boolean): void {
    selAllRef.current = false;
    setSelAll(false);
    setSelected(on ? pageRows.map((r) => r.id) : []);
  }
  async function selectAllData(): Promise<void> {
    setSelAllBusy(true);
    try {
      const { ids, truncated } = await fetchAllIdsByCursor(
        async (cursor) => {
          const r = await get<{ items: CaseRow[]; next_cursor?: string | null }>(
            listPath(200, cursor), { silent: true });
          return { items: r.items, next_cursor: r.next_cursor ?? null };
        },
        (r) => r.id,
      );
      selAllRef.current = true;
      selAllSigRef.current = filterSig;
      setSelAll(true);
      setSelected(ids);
      if (truncated) message.warning("一次最多全选 " + MAX_SELECT_ALL + " 条，请先用筛选缩小范围");
      else message.success("已选择当前筛选下的 " + ids.length + " 条用例");
    } catch {
      // 取数走 silent（同 load），所以这里必须自己说：翻页半途失败 ≠ 选好了
      message.error("全选失败：没有取完当前筛选下的用例，请重试");
    } finally {
      setSelAllBusy(false);
    }
  }
  /** 批量动作成功后清空选择并退出全选模式 */
  function clearSel(): void {
    selAllRef.current = false;
    setSelAll(false);
    setSelected([]);
  }
  // 计数徽标只报正常视图：切进回收站不该让列表上的「N 条用例」变成墓碑数。
  // 取失败时报 null 而不是 0：Tab 上「用例(0)」是把「没查到」演成「查到了 0 条」，
  // api.tsx:706 收到 null 就只写「用例」，不带数字。
  // D333：勾了「我关注的」也同样报 null——Tab 上那个数是「这条接口有几条用例」，
  // 不是「我关注了几条」，把筛选后的行数填进去是换了一句话还沿用旧标签。
  useEffect(() => {
    if (inRecycled) return;
    onCount?.(failed || followedOnly ? null : rows.length);
  }, [rows.length, onCount, inRecycled, failed, followedOnly]);
  useEffect(() => {
    void (async () => {
      try {
        const r = await get<{ items: DatasetRow[] }>("/datasets?project_id=" + encodeURIComponent(def.project_id),
          { silent: true });
        setDatasets(r.items);
        setDsFailed(false);
        // dsDenied 不在这里清：缺 api:dataset:read 是身份问题，重拉一百次也不会变成有权限。
      } catch (e: unknown) {
        setDatasets([]);
        setDsFailed(true);
        setDsDenied(e instanceof ApiErr && e.status === 403);
      }
    })();
  }, [def.project_id]);

  // P0-6「未保存离开」拦截。判据与接口抽屉那条一致（业主在任务简报里的裁定）：
  // **按下保存会发出去的东西，与打开弹窗那一刻那份是否不同**。
  //
  // 这一段把 save()（:641-693）里「拼请求体」的那套规则原样搬进一个函数，两侧共用：
  // 开弹窗时拿刚灌进去的 state 算一次存成基线，渲染期拿当前 state 再算一次比字符串。
  // 为什么不另写一套「和初始 state 比」的快照：那会造出两份「改没改」的真相，早晚漂一边
  // （同一个理由写在 ui/DrawerShell.tsx:45-49）。搬过来的规则一条都不许改 —— 它改了，
  // dirty 与「实际会发出什么」当场分家。改动 save() 的拼装时记得同步这里。
  //
  // 三段未落盘状态都在指纹里，各自按 save() 的口径归一化：
  //  · 覆盖层 → touched/unset（HTTP）与 rawTouched（非 HTTP）**不直接比数组**，比的是它们
  //    换算出来的 overlay / unsetKeys。于是「点了恢复继承又改回原值」这类回到原点
  //    的操作如实算不脏（overlay 为空、unset 被 touched 吃掉，与基线同串）。
  //  · 提取器 → 过 cleanExtractors（save() :646 就洗这一道）。少洗这一步，
  //    「点一下加一行空的、又删掉」会被算成脏 —— 简报点名的正是这个坑。
  //  · name/priority/dataset_id 是 save() 无条件发的三键，直接进指纹。
  // 断言走 draft.assertions（HTTP 经 cleanRequest 过滤掉无 type 的行，非 HTTP 原样），
  // 所以「点调试」不改它就不脏；反之「生成断言」写回草稿（:1309 onApplyAssertions）会立刻
  // 算脏 —— 那确实是一份没落盘、点保存会发出去的东西。
  //
  // 不算脏的：result / resultSubject（调试结果，debugDraft 一个字节都不写库）、
  // 弹窗里那枚「调试」钮的开关、以及列表侧的一切（selected/tablePage/inRecycled…）——
  // 那些压根不在保存 payload 里。
  function caseFingerprint(s: {
    name: string; prio: string; ds: string | null;
    caseStatusNow: string; tagsNow: string; envNow: string | null;
    draftNow: Draft; rawDraftNow: Record<string, unknown>;
    touchedNow: OverlayKey[]; unsetNow: OverlayKey[]; rawTouchedNow: string[];
    extractorsNow: ExtractorRow[];
  }): string {
    const ex = cleanExtractors(s.extractorsNow);
    const overlay: Record<string, unknown> = {};
    let unsetKeys: string[];
    let caseAssertions: unknown;
    if (isHttp) {
      const full = cleanRequest(fromDraft(s.draftNow));
      for (const k of s.touchedNow) overlay[k] = full[k];
      unsetKeys = s.unsetNow.filter((k) => !s.touchedNow.includes(k));
      caseAssertions = full.assertions ?? [];
    } else {
      const baseReq = (def.request ?? {}) as Record<string, unknown>;
      for (const k of protoKeys) {
        const val = s.rawDraftNow[k];
        if (val === undefined) continue;
        if (JSON.stringify(val) !== JSON.stringify(baseReq[k])) overlay[k] = val;
      }
      unsetKeys = s.rawTouchedNow.filter((k) => !(k in overlay));
      caseAssertions = s.draftNow.assertions ?? [];
    }
    return JSON.stringify({
      name: s.name.trim(), priority: s.prio, dataset_id: s.ds,
      case_status: s.caseStatusNow, tags: splitCaseTags(s.tagsNow), env_id: s.envNow,
      overlay, unsetKeys, assertions: caseAssertions, extractors: ex,
    });
  }

  // 基线用 ref 不用 state：写它的那次调用（openCreate/openEdit）本来就带着 setEditing，
  // 多一个 state 只多一次渲染，还开出「editing 已换、基线仍旧」的可观察空窗。
  const caseBaselineRef = useRef<string | null>(null);

  // 当前指纹 vs 进场指纹。不用 useMemo：ref 进不了依赖表，挂 useMemo 是「看着正确、
  // 实际靠 editing 恰好同批更新」的假正确；这条计算与本页每次渲染已在做的
  // cleanRequest/fromDraft（列表列渲染）同量级，且弹窗没开时第一行就返回。
  const caseDirty = (() => {
    if (editing === null || caseBaselineRef.current === null) return false;
    return caseFingerprint({
      name, prio, ds: dsId, caseStatusNow: caseStatus, tagsNow: tagsText,
      envNow: caseEnvId, draftNow: draft, rawDraftNow: rawDraft,
      touchedNow: touched, unsetNow: unset, rawTouchedNow: rawTouched, extractorsNow: extractors,
    }) !== caseBaselineRef.current;
  })();

  function openCreate(): void {
    setEditing("new"); setName(""); setPrio("P2"); setDsId(null);
    setCaseStatus("Prepare"); setTagsText(""); setCaseEnvId(null);
    // 显示继承来的值（用户看得见将要执行什么），但不写进覆盖层
    const baseDraft: Draft = { ...toDraft(def.request ?? null), assertions: [] };
    setDraft(baseDraft);
    // 基线的 request 段必须与画面同一条链（toDraft 灌进草稿、再经 save() 的清洗），
    // 所以这里把刚 set 的每个 state 原样交给 caseFingerprint，而不是去猜库里的形状。
    const baseRaw = isHttp ? {} : ((def.request ?? {}) as Record<string, unknown>);
    if (!isHttp) {
      setRawDraft(baseRaw);
      setRawTouched([]);
    }
    // 提取器没有「继承」这一说：定义上没有这一列，新建就是空表
    setExtractors([]);
    setTouched([]); setUnset([]); setResult(null); setResultSubject(null);
    caseBaselineRef.current = caseFingerprint({
      name: "", prio: "P2", ds: null, caseStatusNow: "Prepare", tagsNow: "", envNow: null,
      draftNow: baseDraft, rawDraftNow: baseRaw,
      touchedNow: [], unsetNow: [], rawTouchedNow: [], extractorsNow: [],
    });
  }

  function openEdit(c: CaseRow): void {
    setEditing(c); setName(c.name); setPrio(c.priority); setDsId(c.dataset_id);
    setCaseStatus(c.case_status ?? "Prepare"); setTagsText(c.tags ?? ""); setCaseEnvId(c.env_id ?? null);
    // effective_request 是定义←覆盖的合并结果：编辑时展示真正会发出去的东西
    // 断言列表示例自加的追加断言（定义断言在提示里只读列出）——
    // 这里是两次 setDraft（第二次是函数式更新），基线取的是**两次都跑完**的那一份，
    // 所以照式子算出来，不能拿第一次的结果当基准。
    const baseDraft: Draft = {
      ...toDraft(c.effective_request ?? def.request ?? null),
      assertions: (c.assertions ?? []).map((a) => ({ ...a })) as unknown as Assertion[],
    };
    setDraft(baseDraft);
    setDraft((d) => ({ ...d, assertions: (c.assertions ?? []).map((a) => ({ ...a })) as unknown as Assertion[] }));
    const baseRaw = isHttp
      ? {}
      : ((c.effective_request ?? def.request ?? {}) as Record<string, unknown>);
    const baseRawTouched = isHttp
      ? []
      : Object.keys(c.request ?? {}).filter((k) => protoKeys.includes(k));
    if (!isHttp) {
      setRawDraft(baseRaw);
      setRawTouched(baseRawTouched);
    }
    // 复制一份：编辑器写回时替换整个数组，不能把行对象自己的数组交出去
    //（否则「取消」编辑也会改掉列表里那一行的提取器显示值）。
    const baseExtractors = (c.extractors ?? []).map((e) => ({ ...e }));
    setExtractors(baseExtractors);
    const ov = Object.keys(c.request ?? {}) as OverlayKey[];
    const baseTouched = OVERLAY_KEYS.filter((k) => ov.includes(k));
    setTouched(baseTouched);
    setUnset([]); setResult(null); setResultSubject(null);
    caseBaselineRef.current = caseFingerprint({
      name: c.name, prio: c.priority, ds: c.dataset_id,
      caseStatusNow: c.case_status ?? "Prepare", tagsNow: c.tags ?? "", envNow: c.env_id ?? null,
      draftNow: baseDraft, rawDraftNow: baseRaw, touchedNow: baseTouched, unsetNow: [],
      rawTouchedNow: baseRawTouched, extractorsNow: baseExtractors,
    });
  }

  /** 编辑器每次改动：与上一版比，哪些覆盖键变了就标成「已覆盖」。
   *  D501：比较走 OVERLAY_DRAFT_FIELDS 投影（timeouts 在草稿里摊成两格，
   *  开关 false = 继承，得按三态比）。 */
  function editDraft(next: Draft): void {
    const changed = OVERLAY_KEYS.filter(
      (k) => JSON.stringify(OVERLAY_DRAFT_FIELDS[k](draft)) !== JSON.stringify(OVERLAY_DRAFT_FIELDS[k](next)));
    if (changed.length) {
      setTouched((t) => [...new Set([...t, ...changed])]);
      setUnset((u) => u.filter((k) => !changed.includes(k)));
    }
    setDraft(next);
  }

  function reinherit(k: OverlayKey): void {
    // D501：timeouts 要还原到基线里那对值；开关回落 false（= 继承环境），两档计数回 null。
    if (k === "timeouts") {
      setDraft((d) => ({ ...d,
        connect_ms: base.connect_ms, response_ms: base.response_ms }) as Draft);
    } else if (k === "follow_redirects" || k === "auto_redirects"
      || k === "connect_retries" || k === "max_redirects"
      || k === "pre_delay_ms" || k === "post_delay_ms" || k === "pre_sql" || k === "post_sql") {
      const v = OVERLAY_DRAFT_FIELDS[k](base);
      setDraft((d) => ({ ...d, [k]: v }) as Draft);
    } else {
      setDraft((d) => ({ ...d, [k]: base[k] }) as Draft);
    }
    setTouched((t) => t.filter((x) => x !== k));
    // 编辑既有覆盖时要点「恢复继承」才算删键：只把显示值改回基线，库里覆盖还在
    setUnset((u) => (u.includes(k) ? u : [...u, k]));
  }

  /** D399：非 HTTP 的「恢复继承」——显示值回到定义值，保存时自然差不出覆盖。 */
  function reinheritProto(k: string): void {
    const baseReq = (def.request ?? {}) as Record<string, unknown>;
    setRawDraft((d) => ({ ...d, [k]: baseReq[k] }));
    setRawTouched((t) => t.filter((x) => x !== k));
  }

  async function save(saveCreate = false): Promise<void> {
    const v = name.trim();
    if (!v) { message.warning("用例名不能为空"); return; }
    // 空行（没填变量名）在这里洗掉：后端 Extractor.var 有必填校验，把空行发过去会得到
    // 一句「变量名只能是非数字开头的字母/数字/下划线」——那是人还没写完，不是写错了。
    const ex = cleanExtractors(extractors);
    const overlay: Record<string, unknown> = {};
    let unsetKeys: string[];
    let caseAssertions: Assertion[];
    if (isHttp) {
      if (!draft.url.trim()) { message.warning("URL 为空：接口没有请求对象，用例必须自己填"); return; }
      const full = cleanRequest(fromDraft(draft));
      for (const k of touched) overlay[k] = full[k];
      unsetKeys = unset.filter((k) => !touched.includes(k));
      caseAssertions = full.assertions ?? [];
    } else {
      // D399：覆盖层 = 与定义请求不同的键（整键替换，不做深合并）
      if (!protocolIdentity(protocol, rawDraft)) {
        message.warning(protocol === "tcp" ? "主机与端口必填" : "数据源必填"); return;
      }
      const baseReq = (def.request ?? {}) as Record<string, unknown>;
      for (const k of protoKeys) {
        const val = rawDraft[k];
        if (val === undefined) continue;
        if (JSON.stringify(val) !== JSON.stringify(baseReq[k])) overlay[k] = val;
      }
      // 编辑时原先覆盖、这次又改回定义值的键 → 显式恢复继承
      unsetKeys = rawTouched.filter((k) => !(k in overlay));
      caseAssertions = (draft.assertions ?? []) as unknown as Assertion[];
    }
    setSaving(true);
    try {
      if (editing === "new") {
        await post("/api-cases", {
          project_id: def.project_id, definition_id: def.id, name: v, priority: prio,
          case_status: caseStatus, tags: splitCaseTags(tagsText), env_id: caseEnvId,
          request: Object.keys(overlay).length ? overlay : null,
          assertions: caseAssertions, extractors: ex, dataset_id: dsId,
        });
        message.success("用例已创建");
      } else if (editing) {
        await patch<CaseRow>("/api-cases/" + editing.id, {
          project_id: def.project_id, name: v, priority: prio,
          case_status: caseStatus, tags: splitCaseTags(tagsText),
          env_id: caseEnvId, env_set: true,
          request: Object.keys(overlay).length ? overlay : null,
          request_unset: unsetKeys,
          assertions: caseAssertions, extractors: ex, dataset_id: dsId, dataset_set: true,
        });
        message.success("用例已保存");
      }
      if (saveCreate) {
        openCreate();
      } else {
        setEditing(null);
      }
      await load();
      onChanged?.();
    } catch { /* toast */ } finally { setSaving(false); }
  }

  async function remove(c: CaseRow): Promise<void> {
    try {
      await post("/api-cases/" + c.id + "/delete", { project_id: def.project_id });
      message.success("用例已放入回收站");
      await load(); onChanged?.();
    } catch (e) {
      // 被场景引用的 409 不是「一句 toast 就完了」的失败：它是保护，details 里点名了
      // 是谁在引用（case_services._blocked）。摆成拦截弹窗，用户才有的可解（D86）。
      const blk = scenarioBlockOf(e);
      if (blk) setBlocked({ case: c, details: blk });
      // 其余错误 client 已 toast
    }
  }

  /** 行内回收入口（规范 §3.1 后走 ⋯ 菜单）：确认框文案与原 Popconfirm 逐字一致。 */
  function confirmRemove(c: CaseRow): void {
    Modal.confirm({
      centered: true, title: "把这个用例放入回收站？",
      okText: "回收", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => { await remove(c); },
    });
  }

  // force 第二步只对「已看见引用清单」的人开放；hidden 分支弹窗里根本不给这扇钮
  // （后端 case_services.py:269 在 hidden 时连 force 一起拦，UI 不许摆假门）。
  async function forceRemove(): Promise<void> {
    if (!blocked) return;
    setBlocking(true);
    try {
      await post("/api-cases/" + blocked.case.id + "/delete",
        { project_id: def.project_id, force: true });
      message.success("用例已放入回收站（引用它的场景步骤会当场解析失败）");
      setBlocked(null);
      await load(); onChanged?.();
    } catch { /* toast；弹窗保持打开，可取消回场景解绑 */ } finally { setBlocking(false); }
  }

  async function restoreCase(c: CaseRow): Promise<void> {
    try {
      await post("/api-cases/" + c.id + "/restore", { project_id: def.project_id });
      message.success("用例已恢复");
      await load(); onChanged?.();
    } catch { /* toast */ }
  }

  // D332 批量执行（审计 §A22）：一次请求替代 N 次单跑。后端的形状是「预检全有或全无 +
  // 执行逐条进行」，所以回包可能是「跑了 7 条、3 条各自失败」——这种混合结论必须逐条摆出来，
  // 一句 toast「已执行 10 条」会把 3 条没跑的用例说成跑过了。
  type BatchRunRow = { case_id: string; run_id: string; ok: boolean; passed: boolean;
    status: number | null; run_status: string | null };
  type BatchRunFail = { case_id: string; code: string; message: string };
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchResult, setBatchResult] = useState<
    { runs: BatchRunRow[]; failed: BatchRunFail[] } | null>(null);
  const nameOf = (id: string): string => rows.find((r) => r.id === id)?.name ?? id;
  async function doBatchRun(): Promise<void> {
    setBatchRunning(true);
    try {
      const r = await post<{ runs: BatchRunRow[]; failed: BatchRunFail[] }>(
        "/api-cases/batch-run",
        { project_id: def.project_id, case_ids: selected, env_id: batchEnvId ?? envId });
      setBatchResult(r);
      clearSel();
      await load(); onChanged?.();
    } catch { /* 预检段整批拒（404/422）：client 已 toast 原话，没有部分结果可摆 */ }
    finally { setBatchRunning(false); }
  }
  function batchRun(): void {
    // 后端 ApiCaseBatchRunIn.case_ids 上限仍是 100（执行不是软删，几百条一次排队
    // 会把执行队列挤住；D396 只统一了删除/恢复/移动）。全选超过 100 时先拦住说清楚，
    // 不让用户点到 422。
    if (selected.length > 100) {
      message.warning("单次最多批量执行 100 条，请先用筛选缩小范围或分批执行");
      return;
    }
    setBatchEnvId(envId);
    Modal.confirm({
      centered: true,
      title: "执行选中的 " + selected.length + " 条用例？",
      content: (
        <div>
          <div>每条各自真实发送一次请求并各留一条运行记录。预检不过（有用例已回收或环境不可用）整批一条都不发；预检过了之后单条失败只影响那一条。</div>
          <BatchRunEnvSelect initial={envId} onChange={setBatchEnvId}
            options={envOptions} />
          {envsFailed && (
            <div style={{ marginTop: 4 }}>环境列表没取到（不是项目里没有），仍沿用当前环境。</div>
          )}
        </div>
      ),
      okText: "开始执行",
      onOk: doBatchRun,
    });
  }

  // —— D273 批量回收/恢复（判据在后端：全有或全无；批量不提供 force）——
  const [batchRemoving, setBatchRemoving] = useState(false);
  async function doBatchRemove(): Promise<void> {
    setBatchRemoving(true);
    try {
      await post("/api-cases/batch-delete", { project_id: def.project_id, case_ids: selected });
      message.success("已放入回收站（" + selected.length + " 条用例）");
      clearSel();
      await load(); onChanged?.();
    } catch (e) {
      // 与单删的 409 不同，批量的 details 是 blocked 清单（每条各带引用数）：
      // 翻译成弹窗点名，不吞进 toast（api.tsx 的 D251 批量条同口径）。
      const blk = (e instanceof ApiErr
        ? (e.details as { blocked?: { name: string; count: number }[]; reason?: string } | null)
        : null)?.blocked;
      if (blk && blk.length > 0) {
        Modal.error({
          centered: true,
          title: "整批未回收：有用例被场景引用",
          content: (
            <div>
              <p>{blk.map((b) => b.name + "（" + b.count + " 个场景）").join("、")}</p>
              <p>整批一行未动。请先在场景里解除引用；确认要连带断掉场景步骤时，请逐个回收。</p>
            </div>
          ),
        });
      }
      // 其余错误 client 已 toast
    } finally { setBatchRemoving(false); }
  }
  function batchRemove(): void {
    Modal.confirm({
      centered: true,
      title: "把选中的 " + selected.length + " 条用例放入回收站？",
      content: "全有或全无：只要有一条被未回收场景引用，整批都不会删。",
      okText: "放入回收站",
      okButtonProps: { danger: true },
      onOk: doBatchRemove,
    });
  }

  const [batchRestoring, setBatchRestoring] = useState(false);
  async function doBatchRestore(): Promise<void> {
    setBatchRestoring(true);
    try {
      await post("/api-cases/batch-restore", { project_id: def.project_id, case_ids: selected });
      message.success("已恢复（" + selected.length + " 条用例）");
      clearSel();
      await load(); onChanged?.();
    } catch { /* client 已 toast；选择保留让用户改名单 */ }
    finally { setBatchRestoring(false); }
  }
  function batchRestore(): void {
    Modal.confirm({
      centered: true,
      title: "恢复选中的 " + selected.length + " 条用例？",
      content: "全有或全无：只要有一条不在回收站，或绑定的数据集已被删除，整批都不会恢复。",
      okText: "恢复",
      onOk: doBatchRestore,
    });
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

  /**
   * 调试的前置失败（请求根本没发出去）是 422：toast 三秒就没了，用户回头不知道发生了什么，
   * 所以把它摆进结果面板，并给出下一步（缺变量→绑数据集/定义变量；不可执行→补 URL）。
   * 「这类」在后端是两条码：validation_error（缺变量，services.py:432）、
   * validation_failed（不可执行，services.py:397）——少认一条，那条就落回裸 toast。
   * 行调试与弹窗内草稿调试共用：同一颗后端判定，两条路分开写话术迟早分叉。
   */
  function setPrecheckFail(e: unknown, fromDraftDebug = false): void {
    if (e instanceof ApiErr
      && (e.code === "validation_error" || e.code === "validation_failed")) {
      const dv = (e.details as { var?: string } | null)?.var;
      // 刻意不给 resultSubject：这条是**前置**失败（请求根本没发出去），面板里的 error
      // 原话已经给了下一步（绑数据集/定义变量）。若挂上「让 Pilot 分析」，草稿会写
      // 「请求本身失败（没拿到响应）」——那是把「没发出去」说成「发了没回」，一句假话。
      setResultSubject(null);
      setResult({
        run_id: "", ok: false, passed: false, status: null, headers: {}, body_text: null,
        truncated: false, body_size: 0, elapsed_ms: 0, assertions: [], env_name: null,
        error: e.message + (dv
          // 草稿腿走的是 /api-debug 的 request 分支，后端在那里**从不取数据集行**
          // （services.py 的 dataset_row 恒空）——对它说「绑一个数据集」是指错方向。
          ? (fromDraftDebug
            ? "：弹窗里的调试发的是未保存的草稿，不读数据集行——在环境/全局配置里定义 "
              + dv + "，或保存后用行上的「调试」跑（那条路取绑定数据集的首行）"
            : "：绑一个数据集（执行时取首行供给变量）或在环境/全局配置里定义 " + dv)
          : e.code === "validation_failed"
            ? "：编辑用例补上 URL（或给接口定义补上请求对象）"
            : ""),
      });
    }
  }

  async function debugOne(c: CaseRow): Promise<void> {
    debugAbortRef.current?.abort();
    const ac = new AbortController(); debugAbortRef.current = ac;
    setDebugging(c.id);
    try {
      const r = await post<DebugResult>("/api-debug", {
        project_id: def.project_id, case_id: c.id, env_id: envId }, { signal: ac.signal });
      setResult(r); setResultSubject(c.name);
      // D509：行调试走的是 case_id，后端 api_debug 照样 save_run（trigger=debug），
      // 所以「执行结果 / 通过率」两格也会变——与 runOne 同一句重拉。
      // 编辑弹窗里的 debugDraft 不在此列：它跑的是没保存的草稿（不带 case_id），
      // 那条 run 挂在接口名下，不改任何一行的这两格。
      await load(); onChanged?.();
    } catch (e) {
      if (isAbortErr(e)) {
        message.info("已停止等待：请求已中止，后台若仍在执行会继续留在运行记录里");
      } else {
        setPrecheckFail(e); // 其余错误 client 已 toast
      }
    } finally {
      if (debugAbortRef.current === ac) debugAbortRef.current = null;
      setDebugging(null);
    }
  }

  /**
   * D498：编辑弹窗里对**未保存草稿**发起调试（照抄 D497 编辑抽屉的 debugDraft）。
   *
   * 为什么入口必须在弹窗里：真实浏览器实测（2026-12-11）antd Modal 的 .ant-modal-wrap
   * 全屏 pointer-events:auto——编辑弹窗开着时行操作在遮罩后面点不到，「行上调试 →
   * 面板在列表下方补断言」这条 jsdom 全绿的路在真界面是死的。发 request 腿而不是 case_id：
   * 跑的是眼前的草稿（含没保存的覆盖层与追加断言），改了立刻能验证；编辑既有用例时带
   * subject_definition_id，运行记录仍挂在接口名下（与 api.tsx 草稿调试同一口径）。
   */
  async function debugDraft(): Promise<void> {
    if (!draft.url.trim()) {
      message.warning("URL 为空：先把请求补完整再调试");
      return;
    }
    modalAbortRef.current?.abort();
    const ac = new AbortController(); modalAbortRef.current = ac;
    setModalDebugging(true);
    try {
      const r = await post<DebugResult>("/api-debug", {
        project_id: def.project_id, protocol,
        request: cleanRequest(fromDraft(draft)) as unknown as Record<string, unknown>,
        env_id: envId,
        ...(editing && editing !== "new" ? { subject_definition_id: def.id } : {}),
      }, { signal: ac.signal });
      setResult(r); setResultSubject(name.trim() !== "" ? name.trim() : def.name);
      onChanged?.();
    } catch (e) {
      if (isAbortErr(e)) {
        message.info("已停止等待：草稿调试请求已中止，后台若仍在执行会继续留在运行记录里");
      } else {
        setPrecheckFail(e, true); /* 其余错误 client 已 toast */
      }
    } finally {
      if (modalAbortRef.current === ac) modalAbortRef.current = null;
      setModalDebugging(false);
    }
  }

  /** 0127 P0-2：单用例执行历史（GET /api-cases/{case_id}/exec-history）。 */
  async function openHistory(c: CaseRow): Promise<void> {
    setHistoryCase(c);
    setHistoryRows([]);
    setHistoryTotal(0);
    setHistoryBusy(true);
    try {
      const r = await get<{ items: typeof historyRows; total: number }>(
        "/api-cases/" + encodeURIComponent(c.id) + "/exec-history"
        + "?project_id=" + encodeURIComponent(def.project_id) + "&limit=20",
        { silent: true });
      setHistoryRows(r.items ?? []);
      setHistoryTotal(r.total ?? 0);
    } catch {
      message.error("执行历史没取到（不是没有记录）");
    } finally {
      setHistoryBusy(false);
    }
  }

  async function runOne(c: CaseRow): Promise<void> {
    runAbortRef.current?.abort();
    const ac = new AbortController(); runAbortRef.current = ac;
    setRunning(c.id);
    try {
      const r = await post<{
        run_id: string; ok: boolean; passed: boolean; status: number | null;
        // D356 与 DebugOut 同源的一格：同一条用例的「运行」与「调试」必须给同一个提取结论
        extracted?: Record<string, string> | null;
      }>("/api-cases/" + c.id + "/run",
        { project_id: def.project_id, case_id: c.id, env_id: envId }, { signal: ac.signal });
      const code = r.status === null ? "无响应" : "HTTP " + r.status;
      // 提取器配了却没取到 → 单独说一句。这种情况 passed 已经是 false（提取失败行参与判定），
      // 但只报「断言未通过」会把人引去查断言，而真正的原因是取变量那一步；
      // 逐条原因不在这里的响应体上（运行口只回结论，不回响应快照），所以指路到运行记录。
      if (r.extracted != null && Object.keys(r.extracted).length === 0) {
        message.warning("执行完成：提取器有取不到的项，一条变量都没写回（原因看该次运行记录的提取行）");
      } else if (r.passed) message.success("执行通过（" + code + "）");
      else message.warning("执行完成：断言未通过（" + code + "）");
      // D509：跑完必须重拉——「执行结果 / 通过率」两格是后端算的，不重拉就是执行完了
      // 还指着旧值（没跑过的行会永远画「—」）。批量执行一直是 await load()，单条同步。
      await load(); onChanged?.();
    } catch (e) {
      if (isAbortErr(e)) {
        message.info("已停止等待：运行请求已中止，后台若仍在执行会继续留在运行记录里");
      } /* 其余失败原因由 client 统一弹出 */
    } finally {
      if (runAbortRef.current === ac) runAbortRef.current = null;
      setRunning(null);
    }
  }

  /** 停止等待当前行调试 / 运行 / 弹窗草稿调试（中止前端请求，不谎称后台已取消）。 */
  function stopActive(): void {
    debugAbortRef.current?.abort();
    modalAbortRef.current?.abort();
    runAbortRef.current?.abort();
  }

  /** 0127 P0-2：批量同步选中的用例到目标版本。 */
  async function submitBatchSync(): Promise<void> {
    if (!syncTarget) { message.warning("请选择目标版本"); return; }
    setSyncBusy(true);
    try {
      const r = await post<{ created: number; updated: number; skipped: unknown[] }>(
        "/api-cases/batch-sync",
        { project_id: def.project_id, case_ids: selected, target_version_id: syncTarget });
      const skipped = r.skipped?.length ?? 0;
      message.success("同步完成：新建 " + r.created + " 条，覆盖 " + r.updated + " 条"
        + (skipped ? "，跳过 " + skipped + " 条（目标版本没有对应接口定义）" : ""));
      setSyncOpen(false);
      await load(); onChanged?.();
    } catch { /* toast */ } finally { setSyncBusy(false); }
  }

  // D685：批量编辑提交。三项各自独立三态，只把「真动过」的键放进 body；全没动就本地拦
  // （后端 empty_update 会 422，但那一屏用户看不到「哪里没填」，本地先挡一次并说清楚）。
  async function submitEdit(): Promise<void> {
    const body: Record<string, unknown> = { project_id: def.project_id, case_ids: selected };
    if (editPrio !== KEEP) body.priority = editPrio;
    if (editPublic !== KEEP) body.project_public = editPublic === "public";
    if (editStatus !== KEEP) body.case_status = editStatus;
    const addTags = splitCaseTags(editTagsAdd);
    const rmTags = splitCaseTags(editTagsRemove);
    if (addTags.length) body.tags_add = addTags;
    if (rmTags.length) body.tags_remove = rmTags;
    if (editVersion !== KEEP) {
      body.version_set = true;
      body.version_id = editVersion === CLEAR ? null : editVersion;
    }
    // ≤2 是因为 body 必含 project_id + case_ids 两键；只剩这两键 = 一项都没改。
    if (Object.keys(body).length <= 2) {
      message.warning("至少改一项：优先级、可见性或所属版本");
      return;
    }
    setEditBusy(true);
    try {
      const r = await post<{ ok: boolean; affected: number }>("/api-cases/batch-update", body);
      message.success("已更新 " + r.affected + " 条用例");
      setEditOpen(false);
      clearSel();
      await load();
      onChanged?.();
    } catch { /* client 已 toast */ }
    finally { setEditBusy(false); }
  }

  const inherited = (def.request?.assertions ?? []) as { type: string; path?: string }[];
  // 批量入口（2026-12-11 业主口径）：不再插一条横条，收进行首竖排 ⋮ 的小弹窗。
  // 正常视图 [批量执行/批量编辑/批量回收]，回收站 [批量恢复]——彻底删除仍要求逐字确认名称，不做批量。
  //
  // D685 门逻辑改动（业主已批）：正常视图的菜单不再整体挂在 canDelete 上，改成「任一动作
  // 可画就画」——canRun→批量执行、canUpdate→批量编辑、canDelete→批量回收，三者皆无才不画。
  // 理由：后端 api_case_batch_update 只守 api:case:update，与 api:case:delete 无关；旧写法
  // 会让「有 update 位、没有 delete 位」的成员（非删除权限成员）勾了行也没有菜单入口，
  // 等于把批量编辑藏了起来。动作顺序按「安全 → 中性 → 可恢复 → 不可逆」：执行 → 编辑 → 回收。
  const caseBatchMenu: BatchMenuSpec | null = selected.length === 0 ? null : inRecycled
    ? (!canUpdate ? null : {
      count: selected.length,
      scope: selAll ? "all" : "page",
      onClear: clearSel,
      busy: batchRestoring,
      testId: "case-batch-bar",
      actions: [
        { key: "restore", label: "批量恢复", testId: "case-batch-restore", onClick: batchRestore },
      ],
    })
    : (canRun || canUpdate || canDelete) ? {
      count: selected.length,
      scope: selAll ? "all" : "page",
      onClear: clearSel,
      busy: batchRemoving || batchRunning,
      testId: "case-batch-bar",
      actions: [
        ...(canRun ? [{
          key: "run", label: "批量执行", testId: "case-batch-run", onClick: batchRun,
        }] : []),
        ...(canUpdate ? [{
          key: "sync", label: "批量同步到版本", testId: "case-batch-sync",
          onClick: () => { setSyncTarget(null); setSyncOpen(true); },
        }] : []),
        ...(canUpdate ? [{
          key: "edit", label: "批量编辑", testId: "case-batch-edit",
          onClick: () => {
            setEditPrio(KEEP); setEditPublic(KEEP); setEditVersion(KEEP);
            setEditStatus(KEEP); setEditTagsAdd(""); setEditTagsRemove("");
            setEditOpen(true);
          },
        }] : []),
        ...(canDelete ? [{
          key: "del", label: "批量回收", danger: true as const, testId: "case-batch-delete",
          onClick: batchRemove,
        }] : []),
      ],
    } : null;
  // D508：列设置 + 表宽账（规范「首屏可见列（含勾选列与操作列）≤ 8」）。
  // defaultHidden 必须同时写在 CASE_COL_CHOICES 与下面的列定义上：面板按 choices 算勾选，
  // applyColumnPrefs 按列上的 defaultHidden 过滤，漏一处就是「面板说隐藏、表格里还在」。
  // 显式 key 是 applyColumnPrefs 的过滤键（用例名/优先级原本只有 dataIndex，已各补一个）。
  const caseColsInput: Array<ColumnsType<CaseRow>[number] & { defaultHidden?: boolean }> = [
      { title: "用例", key: "name", dataIndex: "name", render: (v: string, r: CaseRow) => (
        <Space size={4}>
          <Typography.Text data-testid="case-row">{v}</Typography.Text>
          {/* D333：行内关注星。回收站视图也画（功能用例 D234 同口径）：回收站列表行同样
              带 followed，后端 api_case_follow/unfollow 也不判回收站——不画就等于把星冻住。
              「我关注的」开关仍只在正常视图出现（那是视图轴，不是每行的事）。 */}
          {canUpdate && (
            <Button type="text" size="small" data-testid={"case-follow-" + r.id}
              data-followed={r.followed ? "1" : "0"}
              aria-label={r.followed ? "取消关注" : "关注"}
              onClick={() => void toggleFollow(r)}
              icon={<StarOutlined
                style={r.followed ? { color: "#faad14" } : { color: "#bfbfbf" }} />} />
          )}
        </Space>
      ) },
      { title: "优先级", key: "priority", dataIndex: "priority", width: 80, render: (v: string) => <Tag color={PRIO_COLOR[v] ?? "default"}>{v}</Tag> },
      { title: "状态", key: "st", width: 92, defaultHidden: true, render: (_: unknown, r: CaseRow) => {
        const st = r.case_status ?? "Prepare";
        return <Tag color={CASE_STATUS_COLOR[st] ?? "default"}>{CASE_STATUS_LABEL[st] ?? st}</Tag>;
      } },
      { title: "标签", key: "tg", width: 140, defaultHidden: true, render: (_: unknown, r: CaseRow) => (
        <span>{splitCaseTags(r.tags ?? "").length
          ? splitCaseTags(r.tags ?? "").map((t) => <Tag key={t}>{t}</Tag>)
          : "—"}</span>
      ) },
      { title: "覆盖", key: "over", width: 140, render: (_: unknown, r: CaseRow) => {
          const keys = OVERLAY_KEYS.filter((k) => k in (r.request ?? {}));
          return keys.length
            ? <Tag data-testid="case-overlay">{keys.map((k) => KEY_LABEL[k]).join("/")}</Tag>
            : <Tag color="blue" data-testid="case-inherit">全继承</Tag>;
        } },
      { title: "数据集", key: "ds", width: 120, defaultHidden: true, render: (_: unknown, r: CaseRow) => (
          r.dataset_id
            ? <Tag color="purple" data-testid="case-dataset-tag">{
                dsDenied ? "无数据集读取权限"
                  : dsFailed ? "数据集没取到"
                  : dsName[r.dataset_id] ?? "已删除"
              }</Tag>
            : <Typography.Text type="secondary">—</Typography.Text>
        ) },
      { title: "追加断言", key: "as", width: 88, defaultHidden: true, render: (_: unknown, r: CaseRow) => `${(r.assertions ?? []).length} 条` },
      // D356：提取器数量单独一列，不并进「追加断言」那一格。两件事的失败方式不同
      //（断言没过 = 结论不对；提取没取到 = 后面每一步拿空值），挤在一格里就说不清是哪一类。
      { title: "提取器", key: "ex2", width: 80, defaultHidden: true, render: (_: unknown, r: CaseRow) => (
          (r.extractors ?? []).length > 0
            ? <Tag color="cyan" data-testid="case-extractor-tag">{(r.extractors ?? []).length} 条</Tag>
            : <Typography.Text type="secondary" data-testid="case-extractor-none">—</Typography.Text>
        ) },
      { title: "可执行", key: "ex", width: 88, render: (_: unknown, r: CaseRow) => (
          r.effective_request ? <Tag color="green">可执行</Tag> : <Tag color="orange">缺 URL</Tag>
        ) },
      // D509：MS 用例列表的「执行结果 / 通过率」两列。口径两句话——执行结果是**最近一次**，
      // 通过率是**历史全量**；把最新一次的结果画进通过率（跑绿就是 100%）就丢掉了
      // 「这条用例历史上挂过几次」这句真话。
      // 没跑过画「—」，跑过零通过画 0%：「没数据」和「全挂」是两句不同的话（后端
      // last_run_status=null 与 pass_rate=0 可分，前端也就不许合并）。
      { title: "执行结果", key: "exec", width: 96, render: (_: unknown, r: CaseRow) => {
          if (!r.last_run_status) {
            return <Typography.Text type="secondary" data-testid={"case-exec-" + r.id}>—</Typography.Text>;
          }
          const m = vocabMeta(STATUSES, r.last_run_status);
          const tag = <Tag color={m.color} data-testid={"case-exec-" + r.id}>{m.label}</Tag>;
          // 点开最近一份报告（MS 同行为）。没有 last_run_id 就不画链接——指向空报告的链接是假门。
          const at = fmtTime(r.last_run_at, { seconds: false });
          const tip = "最近一次执行" + (at ? "：" + at : "") + "（历史通过率看右侧「通过率」列）";
          return r.last_run_id
            ? <Tooltip title={tip}><Typography.Link href={"#/reports/" + r.last_run_id}
                data-testid={"case-exec-link-" + r.id}>{tag}</Typography.Link></Tooltip>
            : <Tooltip title={tip}>{tag}</Tooltip>;
        } },
      { title: "通过率", key: "pass", width: 104, render: (_: unknown, r: CaseRow) => {
          if (!r.pass_total) {
            return <Typography.Text type="secondary" data-testid={"case-pass-" + r.id}>—</Typography.Text>;
          }
          return <Tooltip title={"历史 " + r.pass_total + " 次执行中 " + r.pass_passed + " 次通过"}>
            <span data-testid={"case-pass-" + r.id}>
              {Math.round((r.pass_rate ?? 0) * 100)}%
              <Typography.Text type="secondary" className="tp-text-sm">
                （{r.pass_passed}/{r.pass_total}）
              </Typography.Text>
            </span>
          </Tooltip>;
        } },
      // D507：MS 用例列表有版本列（ApiCaseSimpleList 的 versionId）。后端 D295 起就
      // 一页一次解析好 version_name，此前只断在「界面没画」。空 = 未绑版本、
      // 版本已删，都画「—」——拿 version_id 的 UUID 冒充版本是假话（功能用例 D295 同口径）。
      { title: "版本", key: "ver", width: 96, defaultHidden: true, render: (_: unknown, r: CaseRow) => (
          r.version_name
            ? <Tag data-testid={"case-version-" + r.id}>{r.version_name}</Tag>
            : <Typography.Text type="secondary" data-testid={"case-version-" + r.id}>—</Typography.Text>) },
      // D504：MS 用例列表的创建人 / 创建时间 / 更新时间三列。时间只画 MM-DD HH:mm
      //（完整值进 Tooltip）：整条 ISO 有 25 个字符，三列全写会把行操作挤出屏。
      { title: "创建人", key: "owner", width: 96, defaultHidden: true, render: (_: unknown, r: CaseRow) => (
          !r.owner_id ? <Typography.Text type="secondary">—</Typography.Text>
            : <span data-testid={"case-owner-" + r.id}>{r.owner_name ?? ("已删除 " + r.owner_id.slice(0, 8))}</span>
        ) },
      { title: "创建时间", key: "created", width: 118, defaultHidden: true, render: (_: unknown, r: CaseRow) => (
          <Tooltip title={r.created_at ?? ""}>
            <Typography.Text className="tp-text-sm" data-testid={"case-created-" + r.id}>
              {fmtTime(r.created_at, { seconds: false }) ?? "—"}</Typography.Text>
          </Tooltip>) },
      { title: "更新时间", key: "upd", width: 118, defaultHidden: true, render: (_: unknown, r: CaseRow) => (
          <Tooltip title={r.updated_at ?? ""}>
            <Typography.Text className="tp-text-sm" data-testid={"case-updated-" + r.id}>
              {fmtTime(r.updated_at, { seconds: false }) ?? "—"}</Typography.Text>
          </Tooltip>) },
      // 行操作（规范 §3.1）：一行最多两个点击目标——主操作（文字）+ ⋯。
      // 数组顺序即优先级：运行 > 调试 > 转压测 > 查看引用 > 复制 > 编辑，危险项（回收/彻底删除）落最后，
      // 由 separatorBefore 画分隔线并标红。只剩一个把手时按原样画一颗钮（§3.1 不把单动作
      // 套进 ⋯）；原先那两颗纯图标钮（编辑/回收）在这种组合下改用文字，读得懂比省 20px 重要。
      // 列宽含格子 padding 8×2：主操作（运行 4 字 ≈ 66）+ ⋯ 钮 28 + 4 间距 + 16 ≈ 114 → 给 96 固定列。
      { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, r: CaseRow) => {
        type Act = { key: string; label: string; testId: string; onClick: () => void;
          disabled?: boolean; danger?: boolean };
        // F-10「查看引用」排在运行/调试/转压测这三个读面动作之后、编辑与回收这两个改写动作
        // 之前（RowActions 的「查看 → 修改 → 危险」序）。**不包 can(...)**：plan_case_refs 是
        // dynamic_perm=True（backend/app/modules/testplan/services.py:1734-1755），任何项目
        // 成员 count 照报，缺 testplan:plan:read 只是看不到明细 —— 抽屉自己会画那句
        // 「有 N 个对象引用它，你没有读权限」。页面侧再加一道门会把「我删得掉吗」整项藏掉。
        const refsAct: Act = { key: "refs", label: "查看引用", testId: "case-row-refs",
          onClick: () => setRefsRow(r) };
        const historyAct: Act = { key: "history", label: "执行历史", testId: "case-history",
          onClick: () => void openHistory(r) };
        const acts: Act[] = inRecycled ? [
          ...(canUpdate ? [{ key: "restore", label: "恢复", testId: "case-restore",
            onClick: () => void restoreCase(r) }] : []),
          ...(canDelete ? [{ key: "purge", label: "彻底删除", testId: "case-purge", danger: true,
            onClick: () => { setPurge(r); setPurgeName(""); } }] : []),
        ] : [
          ...(canRun ? [{ key: "run", label: running === r.id ? "运行中…" : "运行",
            testId: "case-run", disabled: running === r.id,
            onClick: () => void runOne(r) }] : []),
          ...(canDebug ? [{ key: "debug", label: "调试", testId: "case-debug",
            disabled: debugging === r.id, onClick: () => void debugOne(r) }] : []),
          // D365：转压测——搬请求面、如实回显丢弃清单（性能域无
          // params/auth/assertions/提取器/数据集槽位）。门在 performance:case:create。
          ...(canPerfCreate && r.effective_request
            ? [{ key: "perf", label: "转压测", testId: "case-convert-perf-" + r.id,
                onClick: () => void openConvert(r) }] : []),
          refsAct,
          historyAct,
          // D671 复制挂 canCreate 而不是 canUpdate：复制造的是新资产，后端 api_case_copy
          // 守的位就是 api:case:create。挂在 update 上会同时造出两种错位——「有更新位的人
          // 看得见按钮、点了 403」与「有创建位的人看不见按钮」（pages/api.tsx 的 D670 同裁定）。
          // 位置在「查看」之后、「编辑」之前：RowActions 的序是 查看 → 造/改 → 危险。
          // 只有创建位（无 run/debug/update/delete）的人因此把「复制」当主操作——那是他在这
          // 一行唯一做得动的动作，与下面 mainIdx 的既有理由一致。
          // 回收站那一支不给复制：后端对回收态源直接 404，摆个必失败的按钮是骗人。
          ...(canCreate ? [{ key: "copy", label: "复制", testId: "case-copy",
            onClick: () => { setCopyName(""); setCopySrc(r); } }] : []),
          ...(canUpdate ? [{ key: "edit", label: "编辑", testId: "case-edit",
            onClick: () => openEdit(r) }] : []),
          ...(canDelete ? [{ key: "del", label: "回收", testId: "case-del", danger: true,
            onClick: () => confirmRemove(r) }] : []),
        ];
        // 主操作取**第一个非引用动作**：上面那条退化分支按位置取 `acts[0]` 当主操作，而
        // F-10 把「查看引用」插在中间，直接 `acts[0]` 会让一个只有回收位的人的主操作从
        // 「回收」变成「查看引用」—— 那是改了本站的主操作，而不只是加了一项次要动作。
        const mainIdx = acts.findIndex((a) => a.key !== "refs" && a.key !== "history");
        if (mainIdx < 0) {
          // 一个写位都没有 ⇒ 这一行只剩「查看引用」，按 §3.1 原样画一颗钮（不进 ⋯）。
          // 这是 F-10 带来的可见变化：以前这种人在这一格什么都没有（`acts` 空 ⇒ null），
          // 现在多了一颗读面入口 —— 引用查询对任何项目成员都开，与写位无关。
          const one = acts[0];
          return <Button size="small" data-testid={one.testId} aria-label={one.label + r.name}
            onClick={one.onClick}>{one.label}</Button>;
        }
        const main = acts[mainIdx];
        const rest = acts.filter((_, i) => i !== mainIdx);
        if (rest.length === 0) {
          return <Button size="small" danger={main.danger} disabled={main.disabled}
            data-testid={main.testId} aria-label={main.label + r.name}
            onClick={main.onClick}>{main.label}</Button>;
        }
        return (
          <RowActions testId="case-row-actions"
            primary={{ label: main.label, testId: main.testId, disabled: main.disabled,
              onClick: main.onClick }}
            items={rest.map((a) => ({ ...a, separatorBefore: a.danger }))} />
        );
      } },
  ];
  const caseColumns = applyColumnPrefs(caseColsInput, colPref);
  const caseScrollX = columnsScrollX(caseColumns, SELECT_COL_WIDTH_SCOPE, CASE_NAME_FLOOR);

  return (
    <div data-testid="case-panel">
      <Space style={{ justifyContent: "space-between", width: "100%", marginBottom: 8 }}>
        <Typography.Text type="secondary">
          用例默认完全继承接口：只改要改的，其余跟着接口走；断言追加在接口断言之后。
        </Typography.Text>
        {(canCreate && !inRecycled) || canUpdate || canDelete ? (
          <Space size={8}>
            {canCreate && !inRecycled && (
              <Button size="small" type="primary" ghost icon={<PlusOutlined />}
                data-testid="case-new" onClick={openCreate}>新建用例</Button>
            )}
            {(canUpdate || canDelete) && (
              <Button size="small" type="text" icon={inRecycled ? <UndoOutlined /> : <RestOutlined />}
                data-testid="case-recycled-toggle"
                onClick={() => { setInRecycled(!inRecycled); setResult(null); setResultSubject(null); }}>
                {inRecycled ? "退出回收站" : "回收站"}
              </Button>
            )}
            {/* D333：「我关注的」开关只在正常视图出现（视图轴筛的是「这一页给不给看」，
                回收站那一页的星是逐行摘除用的，两件事不同源），按 api:case:update 走。
                开关状态用星本身表达（填色=正在只看关注的），文案同时说下一步会看到什么。 */}
            {canUpdate && !inRecycled && (
              <Button size="small" type="text" data-testid="case-followed-only"
                data-active={followedOnly ? "1" : "0"}
                icon={<StarOutlined style={followedOnly
                  ? { color: "#faad14" } : { color: "#bfbfbf" }} />}
                onClick={() => setFollowedOnly((v) => !v)}>
                {followedOnly ? "看全部用例" : "我关注的"}
              </Button>
            )}
            {/* D508：列设置入口放工具栏右组尾部——回收站/我关注是互斥的视图轴，
                列设置是纯前端偏好，不与之抢位，也不受写权限门（藏列不改数据）。 */}
            <ColumnSettingsPopover allColumns={CASE_COL_CHOICES} pref={colPref} onChange={setColPref} />
          </Space>
        ) : null}
      </Space>
      {failed && (
        // 刻意不给 ×：这条横幅是「这一屏没查到」的唯一证据，关掉就等于把失败抹成空列表。
        // 同 scenes.tsx:416 的口径（第十五轮把 closable 摘掉的那一批）。
        <Alert type="error" showIcon style={{ marginBottom: 8 }} data-testid="case-load-error"
          message={inRecycled ? "回收站列表没取到" : "用例列表没取到"}
          description={denied ? "你已不是本项目成员或没有读取这个接口用例的权限，刷新不会改变结论"
            : "可能是网络不通或后端没起，恢复后重新进入本接口即可"} />
      )}
      {/* L-4 深链定位横幅：只在带了 case= 且行已落地时说话（没带就一块空 div 都不画）。
          只有「没找到」这一态：命中时那一行已高亮并滚到眼前，再压一条「已标出」是
          重复信息；而「正在找」在这里也不需要——本面板的列表是一次取满 50 行再前端翻页，
          行没落地时整个表格都在 loading，没有「等一会儿就有了」这中间态。
          miss 为什么不静默：带来的那条用例可能排在 50 行之外（游标分页无法按 id 反查），
          也可能已被回收——两种情况都得说一句话并给出真把手（来源页「接口用例」有关键词框）。 */}
      {deepLink.missed && (
        <Alert type="warning" showIcon style={{ marginBottom: 8 }} data-testid="case-deeplink-miss"
          message="跳转带来的那条用例不在这一批列表里"
          description="这里只列已加载的用例，它可能在更后面，也可能已被回收。回「接口用例」页按名字搜它。" />
      )}
      {/* 批量入口是行首竖排 ⋮（batchMenuColumn），行尾横向 ⋯ 只管本行。 */}
      <BatchMenuProvider value={caseBatchMenu}>
      <Table size="small" rowKey="id" loading={loading} dataSource={rows}
          tableLayout="fixed" scroll={{ x: caseScrollX }}
        // L-4：认出来的那行用全站同一个深链高亮类（tp-row-hit，styles.css:1615）。
        // data-row-id 是 useRowDeepLink 找节点滚动的锚，不是第二枚 testid。
        rowClassName={(r) => (r.id === deepLink.hitId ? "tp-row-hit" : "")}
        // antd 的 onRow 返回类型只认 HTMLAttributes，不吃 data-*；runs.tsx:489 同型断言。
        onRow={(r) => ({ "data-row-id": r.id } as React.HTMLAttributes<HTMLTableRowElement> & { "data-row-id": string })}
        pagination={{
          // D396：受控分页，让「可见数据」与表头计数共用同一个当前页真相
          current: safeTablePage, pageSize: TABLE_PAGE_SIZE, showSizeChanger: false,
          onChange: (p) => setTablePage(p),
        }}
        rowSelection={(!inRecycled && canDelete) || (inRecycled && canUpdate) ? {
          selectedRowKeys: selected,
          // D396：手动勾/取消 = 退出「所有数据」模式
          onChange: (keys) => { selAllRef.current = false; setSelAll(false); setSelected(keys.map(String)); },
          preserveSelectedRowKeys: false,
          columnWidth: SELECT_COL_WIDTH_SCOPE,
          columnTitle: (
            <SelectScopeTitle testIdPrefix="case"
              allSelected={selAll}
              pageAll={pageRows.length > 0 && pageRows.every((r) => selected.includes(r.id))}
              pageSome={pageRows.some((r) => selected.includes(r.id))}
              // 游标分页没有 total：非空时如实写「总数未知」；空列表才是真的 0
              visibleCount={pageRows.length} totalCount={!loading && rows.length === 0 ? 0 : null}
              busy={selAllBusy}
              onToggle={(on) => pickVisible(on)}
              onPickVisible={(on) => pickVisible(on)}
              onSelectAll={() => void selectAllData()} />
          ),
        } : undefined}
        locale={{ emptyText: <EmptyState
          // 归因读真实状态（规范 §6.5）：取数失败 ≠「我关注的」筛空 ≠ 这个接口没建过用例。
          // D417：variant 读唯一谓词 isFiltered（裁定 A/B 的落点见其定义处）。
          variant={failed ? "error" : isFiltered ? "filtered" : "first"}
          title={failed
            ? (inRecycled ? "回收站没取到，以上方的加载失败提示为准" : "用例没取到，以上方的加载失败提示为准")
            : (inRecycled ? "回收站是空的"
              // D417：筛选态不再指路「点『看全部用例』」——那句指针话指着一个要
              // canUpdate 才渲染的钮（:716），没权限的人照着找不到；改成口径句 +
              // 空态自带的清除按钮（裁定 C：清除筛选不需要新建权限）。
              : isFiltered ? "当前筛选下没有关注中的用例" : "还没有用例")}
          primary={failed || inRecycled ? undefined : isFiltered ? (
            <Button size="small" data-testid="case-empty-clear"
              onClick={() => setFollowedOnly(false)}>清除筛选</Button>
          ) : canCreate ? (
            <Button size="small" type="primary" icon={<PlusOutlined />}
              data-testid="case-new-empty" onClick={openCreate}>新建用例</Button>
          ) : undefined} /> }}
        columns={caseColumns}
      />
      </BatchMenuProvider>
      {result && editing === null && (
        <div data-testid="case-debug-panel">
          {/* 行操作的「调试」跑的是**库里已保存**的用例（case_id 腿），结果只报告：
              面板在列表下方，没有一张可当场写回的草稿断言表，在这里画「生成断言」是
              点了没处存的假门。补断言的入口在编辑弹窗里（见下方 case-modal-debug），
              那才是与草稿同屏、点一下当场能存下的位置。 */}
          {(debugging !== null || running !== null) && (
            <Button size="small" danger data-testid="case-row-stop" onClick={stopActive}>
              停止等待
            </Button>
          )}
          <DebugPanel result={result} subject={resultSubject} />
        </div>
      )}
      {/* 960 = 浮层五档：920 不在档上，内嵌 RequestEditor 也吃宽度。 */}
      <ModalShell open={editing !== null} size="xl" centered destroyOnHidden
        title={editing === "new" ? "新建用例 · 继承自「" + def.name + "」"
               : "编辑用例" + (editing ? " · " + editing.name : "")}
        okText={editing === "new" ? "创建" : "保存"} cancelText="取消" confirmLoading={saving}
        dirty={caseDirty}
        onCancel={() => setEditing(null)} onOk={() => void save()}>
        {/* rc-dialog 不透传未知 props，testid 只能挂在 body 包裹层上 */}
        <div data-testid="case-modal">
        <Space direction="vertical" style={{ width: "100%" }} size={12}>
          <Alert type="info" showIcon data-testid="case-hint"
            message={(isHttp ? touched : rawTouched).length
              ? "已覆盖：" + (isHttp ? touched : rawTouched).map((k) => KEY_LABEL[k] ?? k).join("、") + "（其余继承接口）"
              : "完全继承接口「" + def.name + "」的请求对象"}
            description={(isHttp ? touched : rawTouched).length
              ? "改动只存这几项，接口改了其余自动跟着变；点下面的「恢复继承」把某一项交还给接口。"
              : "下面的值是接口当前请求；改动哪一项，执行时就用哪一项覆盖。"} />
          <Space wrap>
            <Input data-testid="case-name" style={{ width: 300 }} maxLength={200} value={name}
              placeholder="用例名，如「已支付订单」" onChange={(e) => setName(e.target.value)} />
            <Select style={{ width: 100 }} value={prio} options={PRIORITIES.map((p) => ({ value: p, label: p }))}
              onChange={setPrio} />
            <Select data-testid="case-dataset" allowClear style={{ width: 260 }} value={dsId ?? undefined}
              placeholder="数据集（执行时取首行做变量）"
              notFoundContent={dsDenied ? "没有数据集读取权限"
                : dsFailed ? "数据集没取到（不是项目里没有）" : "没有匹配的数据集"}
              options={datasets.map((d) => ({ value: d.id, label: d.name + "（" + d.row_count + " 行）" }))}
              onChange={(v) => setDsId(v ?? null)} />
          </Space>
          <Space wrap>
            <Select data-testid="case-status" style={{ width: 120 }} value={caseStatus}
              options={CASE_STATUS_OPTS.map((v) => ({ value: v, label: CASE_STATUS_LABEL[v] ?? v }))}
              onChange={setCaseStatus} />
            <Input data-testid="case-tags" style={{ width: 220 }} value={tagsText}
              placeholder="标签（逗号分隔）" onChange={(e) => setTagsText(e.target.value)} />
            <Select data-testid="case-env" allowClear style={{ width: 240 }} value={caseEnvId ?? undefined}
              placeholder={envsFailed ? "环境没取到（不是项目里没有）" : "用例默认环境（留空用列表环境）"}
              notFoundContent={envsFailed ? "环境没取到（不是项目里没有）" : "没有匹配的环境"}
              options={envOptions} onChange={(v) => setCaseEnvId(v ?? null)} />
            {canCreate && (
              <Button data-testid="case-save-create" loading={saving} onClick={() => void save(true)}>
                {editing === "new" ? "创建并继续新建" : "保存并新建"}
              </Button>
            )}
          </Space>
          {(isHttp ? touched : rawTouched).length > 0 && (
            <Space wrap size={8}>
              <Typography.Text type="secondary">恢复继承：</Typography.Text>
              {(isHttp ? touched : rawTouched).map((k) => (
                <Button key={k} size="small" data-testid={"case-unset-" + k}
                  onClick={() => (isHttp ? reinherit(k as OverlayKey) : reinheritProto(k))}>
                  恢复 {KEY_LABEL[k] ?? k}
                </Button>
              ))}
            </Space>
          )}
          {/* D498：草稿调试 + 「生成断言」必须长在弹窗里——遮罩把行操作挡死（实测），
              弹窗外没有任何位置能既看到响应、又当场写回这张断言表。非 HTTP 不画：
              TCP/SQL 的响应不是 JSON 契约，生成器给不出合法路径（与定义侧 D497 同口径）。 */}
          {isHttp && (
            <Space direction="vertical" style={{ width: "100%" }} size={0}>
              <Space>
                <Button size="small" data-testid="case-modal-debug" loading={modalDebugging}
                  onClick={() => void debugDraft()}>调试</Button>
                {modalDebugging && (
                  <Button size="small" danger data-testid="case-modal-stop"
                    onClick={() => modalAbortRef.current?.abort()}>停止等待</Button>
                )}
                <Typography.Text type="secondary">
                  按上面未保存的草稿发真实请求；结果与「生成断言」就显示在下面。
                </Typography.Text>
              </Space>
              {result && (
                <div data-testid="case-modal-debug-panel">
                  <DebugPanel result={result} subject={resultSubject}
                    requestLine={draft.url.trim() === "" ? null
                      : draft.method + " " + draft.url.trim()}
                    draftAssertions={(draft.assertions ?? []) as unknown as Assertion[]}
                    onApplyAssertions={(rows) => {
                      setDraft((d) => ({ ...d, assertions: rows as unknown as Assertion[] }));
                      message.success("已补进追加断言，保存后生效");
                    }} />
                </div>
              )}
            </Space>
          )}
          {isHttp ? (
            <RequestEditor value={draft} onChange={editDraft} testIdPrefix="case"
              assertLabel="追加断言" assertHint={"这些断言排在接口 " + inherited.length + " 条断言之后一起判定"}
              extractors={extractors} onExtractorsChange={setExtractors}
              extractHint="拿到响应后按顺序取变量：任一条取不到，本次一步都不写回变量表，该步判失败（与场景里的「提取变量」步骤同一口径）。" />
          ) : (
            <>
              {inherited.length > 0 && (
                <Typography.Text type="secondary">
                  接口自带 {inherited.length} 条断言，会与下面这些追加断言一起判定（先接口、后用例）。
                </Typography.Text>
              )}
              <ProtocolRequestEditor protocol={protocol} value={rawDraft}
                onChange={(next) => {
                  setRawDraft(next);
                  const baseReq = (def.request ?? {}) as Record<string, unknown>;
                  setRawTouched(protoKeys.filter(
                    (k) => JSON.stringify(next[k]) !== JSON.stringify(baseReq[k])));
                }} testIdPrefix="case"
                assertions={(draft.assertions ?? []) as unknown as Assertion[]}
                onAssertionsChange={(rows) =>
                  setDraft((d) => ({ ...d, assertions: rows as unknown as Assertion[] }))} />
              <div className="tp-field">
                <div className="tp-field-label">提取器</div>
                <ExtractorListEditor rows={extractors} onChange={setExtractors} prefix="case"
                  addLabel="添加提取器" />
                <div className="tp-field-hint">
                  拿到响应后按顺序取变量：任一条取不到，本次一步都不写回变量表，该步判失败
                  （与场景里的「提取变量」步骤同一口径）。
                </div>
              </div>
            </>
          )}
        </Space>
        </div>
      </ModalShell>
      {/* D332 批量执行结果：通过/未通过/失败逐条各说各话。
          failed 为空时也给一条「全部通过」的结论，别让弹窗看起来像漏了内容。 */}
      <ModalShell open={batchResult !== null} onCancel={() => setBatchResult(null)} destroyOnHidden
        size="md" centered title="批量执行结果" footer={(
          <Button data-testid="case-batch-run-close" onClick={() => setBatchResult(null)}>关闭</Button>
        )}>
        {batchResult && (
          <Space direction="vertical" size={8} style={{ width: "100%" }}>
            <Typography.Text data-testid="case-batch-run-summary">
              共 {batchResult.runs.length + batchResult.failed.length} 条：
              执行 {batchResult.runs.length} 条（通过{" "}
              {batchResult.runs.filter((r) => r.passed).length} 条）
              {batchResult.failed.length > 0 ? "，未执行 " + batchResult.failed.length + " 条" : ""}
            </Typography.Text>
            {batchResult.runs.map((r) => (
              <div key={r.run_id} data-testid="case-batch-run-row">
                <Tag color={r.passed ? "green" : "orange"}>{r.passed ? "通过" : "未通过"}</Tag>
                <Typography.Text>{nameOf(r.case_id)}</Typography.Text>
                <Typography.Text type="secondary">
                  {" "}{r.status === null ? "无响应" : "HTTP " + r.status}
                </Typography.Text>
              </div>
            ))}
            {batchResult.failed.map((f) => (
              <Alert key={f.case_id} type="warning" showIcon data-testid="case-batch-run-failed"
                message={nameOf(f.case_id) + "：未执行"} description={f.message} />
            ))}
          </Space>
        )}
      </ModalShell>

      {/* D365：转压测回执。搬不动的字段摊开给用户看（params/auth/assertions/提取器/数据集），
          不假装搬全了。源用例无 params/auth 时 discarded 可能为空。 */}
      <ModalShell open={convertOut !== null || convertBusy} destroyOnHidden size="md" centered
        title={"转压测" + (convertSrc ? " · " + convertSrc : "")}
        footer={<Button data-testid="case-convert-close" onClick={() => { setConvertOut(null); setConvertSrc(null); }}>关闭</Button>}>
        <div data-testid="case-convert-modal">
          {convertOut ? (
            <Space direction="vertical" size={8} style={{ width: "100%" }}>
              <Typography.Text data-testid="case-convert-case">
                已生成性能用例「{convertOut.perf_case.name}」（源：{convertOut.source.name}）
              </Typography.Text>
              {convertOut.discarded.length > 0 ? (
                <div data-testid="case-convert-discarded">
                  <Typography.Text type="secondary">搬不动、未进性能用例：</Typography.Text>
                  <ul style={{ margin: "6px 0", paddingLeft: 18 }}>
                    {convertOut.discarded.map((d, i) => (
                      <li key={i} data-testid={"case-convert-discard-" + i} style={{ fontSize: 12 }}>
                        <Tag style={{ marginRight: 6 }}>{d.field}</Tag>{d.reason}
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <Typography.Text type="success">请求面已完整搬入，无丢弃项。</Typography.Text>
              )}
            </Space>
          ) : convertBusy ? (
            <Typography.Text type="secondary" data-testid="case-convert-pending">正在转出……</Typography.Text>
          ) : (
            <Typography.Text type="secondary" data-testid="case-convert-empty">
              转出未成功（见上方提示），可关闭后重试。
            </Typography.Text>
          )}
        </div>
      </ModalShell>

      {/* D671 行内复制：只有一个名字框，刻意没有「落到哪个模块」——用例在库里没有模块列，
          它的模块归属就是它所属接口的位置，要挪模块得去接口那边搬。副本能换的落点只有
          「换到另一个同协议接口下」，而这一屏本来就钉在当前接口里，不是这个把手的意图。
          第二句必须让用户在点确定前看见：副本没跑过，「执行结果 / 通过率」两格是「—」，
          不是从源带过来的值。 */}
      <ModalShell centered open={copySrc !== null} destroyOnHidden size="sm"
        title={"复制用例「" + (copySrc?.name ?? "") + "」"}
        okText="复制" cancelText="取消" confirmLoading={copying}
        okButtonProps={{ "data-testid": "case-copy-ok" }}
        onOk={() => void submitCopy()}
        onCancel={() => { setCopySrc(null); setCopyName(""); }}>
        <div data-testid="case-copy-modal">
          <Typography.Paragraph type="secondary" className="tp-text-sm">
            副本是一条新用例：请求覆盖、追加断言与提取器照抄源，没覆盖的部分继续跟着接口走；
            责任人是复制的你，副本没跑过，执行结果与通过率都是「—」。
          </Typography.Paragraph>
          <div className="tp-field">
            <div className="tp-field-label">新名称</div>
            <Input data-testid="case-copy-name" autoFocus allowClear maxLength={200}
              placeholder={"留空则为「" + (copySrc?.name ?? "") + " - 副本」"}
              value={copyName} onChange={(e) => setCopyName(e.target.value)}
              onPressEnter={() => void submitCopy()} />
          </div>
        </div>
      </ModalShell>

      {/* 彻底删除（§11.4.18）：不可逆，手输用例名；服务端同样硬校验，不靠前端拦 */}
      <ModalShell open={purge !== null} onCancel={() => setPurge(null)} destroyOnHidden size="md" centered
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
      </ModalShell>

      {/* 回收被场景引用 409（D86）：点名引用者与命中步骤；明细可见才给 force 第二步 */}
      <ScenarioRefsBlockModal
        subject={blocked?.case.name ?? ""}
        details={blocked?.details ?? null}
        testid="case-scenario-block"
        busy={blocking}
        maySeeRefs={can(perms, "scenario:read")}
        blurb="回收不会删除用例，放进回收站后引用它的场景步骤会当场解析失败（restore 后原样回来）；也可先在场景里改引用。"
        onCancel={() => setBlocked(null)}
        onForce={() => void forceRemove()}
      />

      {/* F-10 查看引用：每页挂一次（不是每行一次）——两轴请求由抽屉按当前行发，挂在行渲染里
          就是 N 份并发请求与 N 个抽屉实例。挂在 CaseList 自己的 JSX 里而不是任何一个宿主
          （pages/api.tsx / pages/apiCases.tsx 都复用本组件），否则换一个宿主这一项就点了没反应。
          open 只认 refsRow 是否为空，所以关掉抽屉只需 setRefsRow(null)，不需要额外的布尔状态。 */}
      <ReferencesDrawer open={refsRow !== null} onClose={() => setRefsRow(null)}
        objectType="api_case" objectId={refsRow?.id ?? ""} projectId={def.project_id}
        objectName={refsRow?.name} />

      {/* D685：批量编辑（镜像 ApiCaseView.tsx:364-400 的弹窗）。三项各自独立三态，
          「不改动」是显式 KEEP，版本额外有 CLEAR（解绑）——用 undefined 兼职「清除」
          会误改 N 行的版本。ApiCase 无 tags 列，故没有标签两项。 */}
      <ModalShell centered open={editOpen} title={"批量编辑 " + selected.length + " 条用例"}
        okText="应用" cancelText="取消" confirmLoading={editBusy} destroyOnHidden size="sm"
        okButtonProps={{ "data-testid": "case-edit-ok" }}
        onOk={() => void submitEdit()} onCancel={() => setEditOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          只改你动过的那几项，其余保持各用例原值；全有或全无，预检不过整批都不改。
        </Typography.Paragraph>
        <EditorField label="优先级">
          <Select data-testid="case-edit-priority" style={{ width: "100%" }} value={editPrio}
            onChange={setEditPrio}
            options={[
              { value: KEEP, label: "不改动" },
              ...PRIORITIES.map((p) => ({ value: p, label: p })),
            ]} />
        </EditorField>
        <EditorField label="可见性">
          <Select data-testid="case-edit-public" style={{ width: "100%" }} value={editPublic}
            onChange={setEditPublic}
            options={[
              { value: KEEP, label: "不改动" },
              { value: "public", label: "项目内公开" },
              { value: "private", label: "仅负责人可见" },
            ]} />
        </EditorField>
        <EditorField label="所属版本">
          <Select data-testid="case-edit-version" style={{ width: "100%" }} value={editVersion}
            onChange={setEditVersion}
            options={[
              { value: KEEP, label: "不改动" },
              { value: CLEAR, label: "解除版本绑定" },
              ...versionOpts.map((v) => ({ value: v.id, label: v.name })),
            ]} />
        </EditorField>
        <EditorField label="用例状态">
          <Select data-testid="case-edit-status" style={{ width: "100%" }} value={editStatus}
            onChange={setEditStatus}
            options={[
              { value: KEEP, label: "不改动" },
              ...CASE_STATUS_OPTS.map((v) => ({ value: v, label: CASE_STATUS_LABEL[v] ?? v })),
            ]} />
        </EditorField>
        <EditorField label="追加标签">
          <Input data-testid="case-edit-tags-add" value={editTagsAdd}
            placeholder="逗号分隔，已存在则合并" onChange={(e) => setEditTagsAdd(e.target.value)} />
        </EditorField>
        <EditorField label="移除标签">
          <Input data-testid="case-edit-tags-remove" value={editTagsRemove}
            placeholder="逗号分隔，没有的忽略" onChange={(e) => setEditTagsRemove(e.target.value)} />
        </EditorField>
      </ModalShell>

      {/* 0127 P0-2：单用例执行历史（最近 20 条） */}
      <ModalShell centered open={historyCase !== null} destroyOnHidden size="md"
        title={"执行历史 · " + (historyCase?.name ?? "")} onCancel={() => setHistoryCase(null)}
        footer={<Button data-testid="case-history-close" onClick={() => setHistoryCase(null)}>关闭</Button>}>
        <div data-testid="case-history">
          {historyBusy ? <Typography.Text type="secondary">加载中…</Typography.Text>
            : historyRows.length === 0 ? (
              <Typography.Text type="secondary">还没有执行记录</Typography.Text>
            ) : (
              <>
                <Typography.Text type="secondary">共 {historyTotal} 条，展示最近 {historyRows.length} 条</Typography.Text>
                <Table size="small" rowKey="id" pagination={false} dataSource={historyRows}
                  columns={[
                    { title: "结果", dataIndex: "status", width: 96, render: (v: string) => {
                      const m = vocabMeta(STATUSES, v);
                      return <Tag color={m.color}>{m.label}</Tag>;
                    } },
                    { title: "触发", dataIndex: "trigger", width: 88, render: (v?: string | null) => v || "—" },
                    { title: "环境", dataIndex: "env_name", width: 120, render: (v?: string | null) => v || "—" },
                    { title: "耗时", dataIndex: "elapsed_ms", width: 84,
                      render: (v?: number | null) => (typeof v === "number" ? v + " ms" : "—") },
                    { title: "时间", dataIndex: "created_at", width: 150, render: (v?: string | null) => fmtTime(v) },
                    { title: "错误", dataIndex: "error", render: (v?: string | null) => v || "—" },
                  ]} />
              </>
            )}
        </div>
      </ModalShell>

      {/* 0127 P0-2：批量同步到目标版本 */}
      <ModalShell centered open={syncOpen} destroyOnHidden size="sm"
        title={"批量同步 " + selected.length + " 条用例到版本"}
        okText="开始同步" cancelText="取消" confirmLoading={syncBusy}
        okButtonProps={{ "data-testid": "case-sync-ok" }}
        onOk={() => void submitBatchSync()} onCancel={() => setSyncOpen(false)}>
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          按用例名在目标版本对应接口定义下新建或覆盖；目标版本没有对应接口定义的会跳过并如实计数。
        </Typography.Paragraph>
        <EditorField label="目标版本">
          <Select data-testid="case-sync-version" style={{ width: "100%" }} value={syncTarget ?? undefined}
            placeholder="选择目标版本"
            options={versionOpts.map((v) => ({ value: v.id, label: v.name }))}
            onChange={(v) => setSyncTarget(v ?? null)} />
        </EditorField>
      </ModalShell>
    </div>
  );
}
