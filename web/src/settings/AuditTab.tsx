// 审计日志（§11.4.27 Tab4 子集）：时间区间 + 入口 + 动作 + 成败筛选，游标「加载更多」。
// 读的是 GET /audit；只有 write 以上入口才落审计（GET 不审计是设计决定），所以这里看到
// 的永远是「动过东西」的记录——空列表不是 bug，得在空态里说清楚。
// 1E T7：区间端点发 YYYY-MM-DD，后端按 Shanghai 日历日解释（与工作台窗口同尺，§3.4-6）；
// 行 [diff] 开双栏 JSON 对照模态（§11.4.27 画的是双栏并排，不是行内 diff）。
import { useCallback, useEffect, useRef, useState } from "react";
import AdminTable from "../ui/AdminTable";
import { rowSelBatch } from "../ui/batchMenu";
import { Alert, Button, Card, DatePicker, Input, Select, Tag, Tooltip, Typography } from "antd";
import { ReloadOutlined } from "../ui/icons";
import type { ColumnsType } from "antd/es/table";
import RowActions from "../ui/RowActions";
import { get, ApiErr } from "../api/client";
import { fmtTime } from "../shared/timefmt";
import AuditDiffModal, { hasComparison } from "./AuditDiffModal";
import { ListToolbar, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import StateView from "../ui/StateView";
import { SELECT_COL_WIDTH, useRowSelect } from "../ui/useRowSelect";
import { exportRowsCsv } from "../shared/batchRun";
import type { Option } from "../shared/listToolbar/ListToolbar";
import {
  applyColumnPrefs, columnsScrollX, emptyFilter, isFilterEmpty,
  type ColumnChoice, type FilterDoc,
} from "../shared/listFilters";
import type { CandidateRow, Page } from "../api/api";
import { auditApi, type AuditLogRow, type AuditMeta } from "../api/audit";
import { workspaceApi } from "../api/workspaces";
import { useNarrowColumns } from "../shared/useNarrowColumns";
import { useNarrowLayout } from "../ui/useNarrowLayout";

const PAGE = 20;
const ENTRIES: Record<string, string> = { http: "HTTP", agent: "Pilot", schedule: "定时" };

/** 三级作用域（0130）：legacy = 旧 /system/audit-logs 行为（GET /audit?project_id=，保持不变）。 */
export type AuditScope = "legacy" | "system" | "workspace" | "project";

// D246：列设置面板要露的列（key 与下方 cols 的 key 逐字一致；ops 是操作钮，不可隐藏）。
const AUDIT_COL_CHOICES: ColumnChoice[] = [
  { key: "time", label: "时间" },
  { key: "user", label: "操作人" },
  { key: "entry", label: "入口" },
  { key: "action", label: "动作" },
  { key: "ok", label: "结果" },
];
// 0130 作用域日志的扩展列（工作空间 / 项目 / 模块 / 对象；对象名可跳转到后端给的 object_link）。
const AUDIT_SCOPE_COL_CHOICES: ColumnChoice[] = [
  { key: "workspace", label: "工作空间" },
  { key: "project", label: "项目" },
  { key: "module", label: "模块" },
  { key: "object", label: "对象" },
];

/** 字段变更表（changes.before/after 的对象键并集；缺侧画「—」，不做推断）。 */
function ChangeDiffTable({ changes }: {
  changes: { before: Record<string, unknown> | null; after: Record<string, unknown> | null };
}) {
  const before = changes.before ?? {};
  const after = changes.after ?? {};
  const keys = Array.from(new Set([...Object.keys(before), ...Object.keys(after)]));
  const fmt = (v: unknown): string => (v === undefined ? "—" : JSON.stringify(v));
  return (
    <table data-testid="audit-changes-table" className="tp-text-sm" style={{ width: "100%", borderCollapse: "collapse" }}>
      <thead>
        <tr>
          <th style={{ textAlign: "left" }}>字段</th>
          <th style={{ textAlign: "left" }}>变更前</th>
          <th style={{ textAlign: "left" }}>变更后</th>
        </tr>
      </thead>
      <tbody>
        {keys.map((k) => (
          <tr key={k} data-testid={"audit-change-" + k}>
            <td className="tp-mono">{k}</td>
            <td className="tp-mono" style={{ wordBreak: "break-all" }}>{fmt(before[k])}</td>
            <td className="tp-mono" style={{ wordBreak: "break-all" }}>{fmt(after[k])}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function AuditTab({ projectId, canSaveView, canDeleteView,
  scope = "legacy", workspaceId }: {
  projectId: string;
  /** D246：视图写入位（search:view:create/delete）——READONLY 不摆保存/删除按钮。 */
  canSaveView: boolean; canDeleteView: boolean;
  /** 0130 三级作用域：不传 = legacy（旧 /audit 语义与已有测试保持不变）。 */
  scope?: AuditScope;
  /** workspace 作用域的目标工作空间 id。 */
  workspaceId?: string;
}) {
  const [items, setItems] = useState<AuditLogRow[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [entry, setEntry] = useState<string | undefined>(undefined);
  const [action, setAction] = useState("");
  // 输入框的草稿值：只在回车/点「搜索」/点 × 时与已生效的 action 同步（见下面 Input.Search）
  const [actionDraft, setActionDraft] = useState("");
  const [ok, setOk] = useState<string | undefined>(undefined);
  // §11.5.1 操作人筛选：后端 GET /audit 早收了 user_id（services 里 WHERE 都在），这里补前端接线
  const [uid, setUid] = useState<string | undefined>(undefined);
  const [ops, setOps] = useState<CandidateRow[]>([]);
  // 0130：对象类型/模块/关键字 + 系统作用域的工作空间/项目过滤（只有非 legacy 作用域才画）。
  const [objectType, setObjectType] = useState<string | undefined>(undefined);
  const [module, setModule] = useState<string | undefined>(undefined);
  const [keyword, setKeyword] = useState("");
  const [keywordDraft, setKeywordDraft] = useState("");
  const [meta, setMeta] = useState<AuditMeta | null>(null);
  const [wsFilter, setWsFilter] = useState<string | undefined>(undefined);
  const [projFilter, setProjFilter] = useState<string | undefined>(undefined);
  const [wsOpts, setWsOpts] = useState<Array<{ value: string; label: string }>>([]);
  const [projOpts, setProjOpts] = useState<Array<{ value: string; label: string }>>([]);
  // RangePicker 的已选日历日对（"YYYY-MM-DD"）；后端把纯日期按 Shanghai 日历日归界
  const [range, setRange] = useState<[string, string] | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  // 报错分句：只有 403 配喊「权限/重新登录」，其余失败喊网络——口径同 MembersTab.tsx:46-51
  const [denied, setDenied] = useState(false);
  const [openRow, setOpenRow] = useState<AuditLogRow | null>(null);
  const [diffRow, setDiffRow] = useState<AuditLogRow | null>(null);
  // D246：高级搜索条件组 + 列设置偏好（高级搜索条件是 WHERE，与上面五条快捷轴并行 AND）。
  const [advFilter, setAdvFilter] = useState<FilterDoc>(emptyFilter());
  const allChoices = scope === "legacy"
    ? AUDIT_COL_CHOICES : [...AUDIT_COL_CHOICES, ...AUDIT_SCOPE_COL_CHOICES];
  const [colPref, setColPref] = useColumnPrefs("audit", allChoices.map((c) => c.key));
  // D849：≤1639 收四列作用域扩展列（工作空间/项目/模块/对象），≤1200 再收「入口」。
  // 真浏览器实测：宽屏 10 列（含勾选/操作）1354px；工作空间日志展开态容器 = 视口−260，
  // 1620 只剩 1252 仍溢，≥1640 才装得下 1354（1640 展开 1380）。收扩展列 550 剩 804
  // （1440/1280 两态均过），≤1200 再收入口 78 剩 726（1024 展开最小 764 也过）。
  // 1639 不是 1439：useNarrowColumns 的默认档只到 1439，1440–1639 仍会横向滚 36–174px。
  // D856：1280 展开容器 786（视口 1280 − 侧栏 150 − 壳外边距 344），收扩展列后 804 仍差
  // 18px；≤1319 再收入口 78 ⇒ 726，786 起装得下（1319 展开容器约 825，仍 > 804）。
  // 1201–1319 的「入口」是唯一留给当前屏的一列；宽屏回来它还在原处。
  // jsdom 的 matchMedia 桩恒 false ⇒ 组件测试默认仍是宽档列集。
  const narrowCols = useNarrowColumns("(max-width: 1639px)");
  const narrowLayout = useNarrowLayout();
  const tightCols = useNarrowColumns("(max-width: 1319px)");
  // D954：D931 把 ≤1200 的左栏固定后，1024 展开再量：系统审计 562 对 726、工作空间日志
  // 530 对 726（差 196）。≤1200（与 useNarrowLayout 同一条查询）再收「操作人」110 与
  // 「结果」78，并把「时间」150→110（150 下时间本来就是两行 78+53，110 的内容宽 86 仍
  // >78，还是两行不更多折）⇒ 定宽 72+110+220+96=498：1024 展开 530/562 过，1152 展开
  // 690/658 过。>1200 三档与改前逐列同宽（1201 展开 739 本来就是刚好装下的临界点，
  // 不能动）。操作人/结果不丢：细节卡里补字段，打开行即可见。
  const compactCols = useNarrowColumns("(max-width: 1200px)");
  // D1460：视口断点罩不住同一条视口下侧栏展开/收起相差一百多的表卡容器。改按表卡实测宽
  // 从低优先级列逐列收（先例 uiElements.tsx:200-214 / D1160、caseReviewDetail.tsx:193-208）。
  // 实测（expanded，四档）：1024 表体 470 对 498（差 28）→ 收「操作人」110 后 388 过；
  // 1216 662 对 726 → 收「操作人」110 后 616 过；1280 726 对 726、1440 886 对 886 刚好过。
  // 收列次序：操作人 → 结果 → 入口（都比「时间」可丢，细节卡里补）；都收完仍差就把
  // 「动作」弹性地板从 220 压到 160 为限（1024 展开落在 192，时间列保住）；再不够才收时间。
  // jsdom 量不到（clientWidth=0、无 ResizeObserver）→ null，回退上面的视口列集，宽档断言不变。
  const [tableBoxEl, setTableBoxEl] = useState<HTMLDivElement | null>(null);
  const [tableBoxW, setTableBoxW] = useState<number | null>(null);
  useEffect(() => {
    if (!tableBoxEl) { setTableBoxW(null); return undefined; }
    const measure = () => setTableBoxW(tableBoxEl.clientWidth > 0 ? tableBoxEl.clientWidth : null);
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(tableBoxEl);
    return () => ro.disconnect();
  }, [tableBoxEl]);

  // 请求代次（同 uiElements D180 loadGen / bench stGen 的惯法）：挂载时的无筛选 load 与
  // 筛选提交后的 load 会**同时**在途；冷后端下旧的（无筛选）可能后落，把新筛出的表盖掉
  // ——settingsTabs 审计 diff 就这么红过（action=api_import_commit 的表里冒出
  // api_definition_create 行）。只有最新一次 load 能落库，stale 响应一行不碰。
  const loadGen = useRef(0);
  const load = useCallback(async (reset: boolean): Promise<void> => {
    setLoading(true);
    setFailed(false);
    const gen = ++loadGen.current;
    if (scope === "workspace" && !workspaceId) {
      setItems([]); setCursor(null); setLoading(false); return;
    }
    try {
      const next = reset ? null : cursor;
      const q = scope === "legacy"
        ? new URLSearchParams({ project_id: projectId, size: String(PAGE) })
        : new URLSearchParams({ size: String(PAGE) });
      if (scope === "project") q.set("project_id", projectId);
      if (scope === "workspace" && workspaceId) q.set("workspace_id", workspaceId);
      if (scope === "system" && wsFilter) q.set("workspace_id", wsFilter);
      if ((scope === "workspace" || scope === "system") && projFilter) {
        q.set("target_project_id", projFilter);
      }
      if (entry) q.set("entry", entry);
      if (action.trim()) q.set("action", action.trim());
      if (ok) q.set("ok", ok);
      if (uid) q.set("user_id", uid);
      if (range) { q.set("ts_from", range[0]); q.set("ts_to", range[1]); }
      if (scope !== "legacy") {
        if (objectType) q.set("object_type", objectType);
        if (module) q.set("module", module);
        if (keyword.trim()) q.set("keyword", keyword.trim());
      }
      // 空条件不拼参数（URL 里不出现骗人的 filter=），非空才交给后端编 WHERE。
      if (!isFilterEmpty(advFilter)) q.set("filter", JSON.stringify(advFilter));
      if (next) q.set("cursor", next);
      const base = scope === "system" ? "/audit/system"
        : scope === "workspace" ? "/audit/workspace"
          : scope === "project" ? "/audit/project" : "/audit";
      const r = await get<Page<AuditLogRow>>(base + "?" + q.toString(), { silent: true });
      if (gen !== loadGen.current) return; // 更旧的一次：新筛选已发出，这份结果不许盖上去
      setItems((prev) => (next === null ? r.items : [...prev, ...r.items]));
      setCursor(r.next_cursor);
    } catch (e) {
      if (gen !== loadGen.current) return; // 旧 load 失败回来，不许把新请求的 failed/denied 翻掉
      setFailed(true); setDenied(e instanceof ApiErr && e.status === 403); if (reset) { setItems([]); setCursor(null); }
    } finally {
      if (gen === loadGen.current) setLoading(false); // 只让最新一次 load 收起 spinner
    }
  }, [projectId, scope, workspaceId, wsFilter, projFilter, objectType, module, keyword,
    entry, action, ok, uid, range, advFilter, cursor]);

  // D128：这是真·受控输入框——value 绑草稿 state，onChange 只改草稿（不是每敲一键查一次）。
  // onSearch 仍守「回车/点钮才查」（业主裁过）；点 × 由 onClear 把已生效的 action 一并清掉，
  // 否则框里空了、查询还带着旧 action（旧注释把没绑 value 的框叫「受控值」，是假的）。
  // 依赖里保留 action：onSearch 改 action → effect 重查，与上面「入口」等筛选同机制。
  // 曾经漏过它——「动作」框回车后状态变了、请求却一个不发，直到动「入口」才把 action 顺带
  // 捎上；而审计页默认列表恰好含那条动作，e2e 就一路绿着（settings.spec.mjs 同形）。
  // load 写 cursor（分页状态），不能进依赖组：进了会让每次翻页再触发一次 reset 查询。
  // 下面列出的就是「换筛选条件必须重查」的那组 state，与 load 的闭包变量逐项对应。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { void load(true); },
    [projectId, scope, workspaceId, wsFilter, projFilter, objectType, module, keyword,
      entry, action, ok, uid, range, advFilter]);

  // 0130：三级作用域的筛选词表（对象类型/模块）来自 GET /audit/meta；legacy 页不取（旧测试口径不变）。
  useEffect(() => {
    if (scope === "legacy") return;
    let alive = true;
    auditApi.meta().then((m) => { if (alive) setMeta(m); }).catch(() => { if (alive) setMeta(null); });
    return () => { alive = false; };
  }, [scope]);

  // 系统作用域的工作空间选项 + 工作空间作用域/系统作用域的项目选项（只用于过滤，失败留空）。
  useEffect(() => {
    if (scope !== "system") return;
    let alive = true;
    workspaceApi.list("").then((r) => {
      if (alive) setWsOpts(r.items.map((w) => ({ value: w.id, label: w.name })));
    }).catch(() => { if (alive) setWsOpts([]); });
    return () => { alive = false; };
  }, [scope]);

  useEffect(() => {
    const wsId = scope === "system" ? wsFilter : scope === "workspace" ? workspaceId : undefined;
    setProjFilter(undefined);
    if (!wsId) { setProjOpts([]); return; }
    let alive = true;
    workspaceApi.projects(wsId).then((r) => {
      if (alive) setProjOpts(r.items.map((p) => ({ value: p.id, label: p.name })));
    }).catch(() => { if (alive) setProjOpts([]); });
    return () => { alive = false; };
  }, [scope, wsFilter, workspaceId]);

  // 操作人下拉的数据源：复用 MembersTab 加人用的项目内查找（UUID 的唯一合法项目级来源；
  // /system/users 是平台权限位，即使本页只给系统管理员，也保持同一条读法不另开口子）。
  // 拉取失败留空列表即可：筛选是可选件，不该把整页变成报错。
  // 但「列表是空的」不等于「没有匹配的用户」——把没取到说成查无此人，就是拿取数失败化妆成没有数据。
  const [opsLoading, setOpsLoading] = useState(false);
  const [opsFailed, setOpsFailed] = useState(false);
  // 403 单独一句：审计是系统级读（system:audit:read），候选名单是项目级读（project:member:manage），
  // 系统管理员读别人项目的审计是常态，这时喊「重新输入可重试」是死路。分句口径同上面 denied。
  const [opsDenied, setOpsDenied] = useState(false);
  const searchOps = useCallback(async (q: string): Promise<void> => {
    setOpsLoading(true);
    setOpsFailed(false);
    setOpsDenied(false);
    try {
      const r = await get<Page<CandidateRow>>("/project-member-candidates?project_id="
        + encodeURIComponent(projectId) + "&q=" + encodeURIComponent(q) + "&size=50", { silent: true });
      setOps(r.items);
    } catch (e) {
      setOps([]); setOpsFailed(true); setOpsDenied(e instanceof ApiErr && e.status === 403);
    }
    finally { setOpsLoading(false); }
  }, [projectId]);
  useEffect(() => { void searchOps(""); }, [searchOps]);

  // 空态文案要分清「没筛出东西」和「什么都没发生」：五个快捷筛选项或高级搜索条件
  // 任一有值即算带筛选。
  // 注意 action 读的是已生效的 state（onSearch/onClear 才改，草稿 actionDraft 不算），与 load 的口径一致。
  const anyFilter = Boolean(entry || action.trim() || ok || uid || range || !isFilterEmpty(advFilter)
    || objectType || module || keyword.trim()
    || (scope === "system" && (wsFilter || projFilter))
    || ((scope === "workspace") && projFilter));

  // 审计只读：勾选只服务于「导出所选」，所以筛选一变就清空（批量条上的条数必须与本表对得上）。
  // 不传 fetchAllIds：本页是游标分页，一次只加载一段，跨页全选没有可信的总数。
  const sel = useRowSelect<AuditLogRow>({
    rows: items, getId: (r) => r.id, testIdPrefix: "audit",
    resetKey: [projectId, scope, workspaceId ?? "", entry ?? "", action, ok ?? "", uid ?? "",
      objectType ?? "", module ?? "", keyword, wsFilter ?? "", projFilter ?? "",
      range ? range.join("~") : "", JSON.stringify(advFilter)].join("|"),
  });

  // D246：key 与 AUDIT_COL_CHOICES 逐字一致——applyColumnPrefs 只按 key 过滤，
  // 只写 dataIndex 的列永远藏不掉。
  const allCols: ColumnsType<AuditLogRow> = [
    // 宽 150 与 UsersTab 创建时间列同尺：「2026-11-15 11:24:05」19 字符在 12/13 号
    // 数字字距下渲染约 123px + 单元格左右 8+8，150 装得下，168 是过度预留。
    { title: "时间", key: "time", dataIndex: "ts", width: compactCols ? 110 : 150, render: (v: string | null) => (
      // 换算走 shared/timefmt（§3.4-6：UTC 存储 / Asia/Shanghai 展示）。
      // 原先是 slice(0,19)：形状对、钟点比真实时间早 8 小时，而形状正则的测试抓不到。
      <Typography.Text data-testid="audit-time" className="tp-text-sm"
        >{fmtTime(v) ?? "—"}</Typography.Text>) },
    { title: "操作人", key: "user", dataIndex: "user_name", width: 110, render: (v: string | null) => v ?? "未知" },
    { title: "入口", key: "entry", dataIndex: "entry", width: 78, render: (v: string) => (
      <Tag data-testid="audit-entry" color={v === "agent" ? "purple" : v === "schedule" ? "geekblue" : "default"}
        >{ENTRIES[v] ?? v}</Tag>) },
    ...(scope === "legacy" ? [] : [
      { title: "工作空间", key: "workspace", dataIndex: "workspace_name", width: 130,
        render: (v: string | null | undefined) => (
          <span data-testid="audit-workspace" className="tp-text-sm">{v || "—"}</span>) },
      { title: "项目", key: "project", dataIndex: "project_name", width: 130,
        render: (v: string | null | undefined) => (
          <span data-testid="audit-project" className="tp-text-sm">{v || "—"}</span>) },
      { title: "模块", key: "module", dataIndex: "module", width: 100,
        render: (v: string | null | undefined) => (
          <span data-testid="audit-module" className="tp-text-sm">{v || "—"}</span>) },
      { title: "对象", key: "object", width: 190,
        render: (_: unknown, r: AuditLogRow) => {
          const label = r.object_name || r.title || r.object_type || "—";
          if (r.object_link) {
            return (
              <a href={"#" + r.object_link} data-testid="audit-object-link"
                title={r.title ?? r.object_name ?? ""}>{label}</a>
            );
          }
          return <span data-testid="audit-object-name" className="tp-text-sm" title={r.title ?? ""}>{label}</span>;
        } },
    ] as ColumnsType<AuditLogRow>),
    { title: "动作", key: "action", dataIndex: "action", render: (v: string) => (
      <Typography.Text className="tp-mono" data-testid="audit-action">{v}</Typography.Text>) },
    { title: "结果", key: "ok", dataIndex: "ok", width: 78, render: (v: boolean) => (
      <Tag data-testid="audit-ok" color={v ? "green" : "red"}>{v ? "成功" : "失败"}</Tag>) },
    // 2026-12-03 §3：两枚钮收成「细节 + ⋯」——每行只留一个决策点。
    // diff 的可用性说明原先挂在 Tooltip 上，搬进菜单项的 label 里原样保留（置灰而非隐藏：
    // 「这条没有对照物」是这一行的结论，不是我没权限）。
    { title: "", key: "ops", width: 96, fixed: "right", render: (_: unknown, r: AuditLogRow) => (
      <RowActions testId="audit-row-actions"
        primary={{ label: "细节", testId: "audit-detail", onClick: () => setOpenRow(r) }}
        items={[{
          key: "diff", testId: "audit-diff", disabled: !hasComparison(r.diff),
          label: (
            <Tooltip title={hasComparison(r.diff) ? "before/after 双栏对照" : "该记录没有 before/after 快照"}>
              diff
            </Tooltip>
          ),
          onClick: () => setDiffRow(r),
        }]} />
    ) },
  ];
  const shownCols = narrowCols
    ? allCols.filter((c) => c.key !== "workspace" && c.key !== "project" && c.key !== "module"
      && c.key !== "object" && (!(narrowLayout || tightCols) || c.key !== "entry")
      // D954：≤1200 再收「操作人」「结果」（细节卡里能看回）。
      && (!compactCols || (c.key !== "user" && c.key !== "ok")))
    : allCols;
  // D1460：容器实宽收列的次序按「丢得起」排：操作人 110 → 结果 78 → 入口 78 → 时间 110。
  // 每步都拿 applyColumnPrefs 之后的可见列现算（列设置真藏了列，账就跟着小），
  // 只有 columnsScrollX > 容器才收，刚好装下（1280 的 726 ≤ 726、1440 的 804 ≤ 886）不一列。
  // .tp-tablecard 有 1px 左右边框（styles.css:1222），wrapper clientWidth 比表体可视宽多 2：
  // 实测 1024 展开 wrapper 472 / .ant-table-content 470，按 472 算会把弹性地板多给 2px 又溢出。
  const auditBoxW = tableBoxW == null ? null : tableBoxW - 2;
  let colsForWidth = shownCols;
  let auditFlexFloor = 220;
  if (auditBoxW != null) {
    for (const k of ["user", "ok", "entry"] as const) {
      const shownNow = applyColumnPrefs(colsForWidth, colPref);
      if (columnsScrollX(shownNow, SELECT_COL_WIDTH, auditFlexFloor) <= auditBoxW) break;
      colsForWidth = colsForWidth.filter((c) => c.key !== k);
    }
    // D1460：低优先列都收完还差时，先压「动作」弹性列的地板（220 是 p90 名长的推导，见
    // scroll.x 注释），用余量把它按到 160 为止——1024 展开 470 实测：470 − 勾选 72 −（时间 110
    // + 操作 96）= 192 ≥ 160，于是「时间」保住，只把动作弹性地板 220 收到 192。
    // 余量 < 160（动作名会被压成竖排）才收「时间」，并在细节卡里补时间。
    const shownNow = applyColumnPrefs(colsForWidth, colPref);
    if (columnsScrollX(shownNow, SELECT_COL_WIDTH, 220) > auditBoxW) {
      const fixedSum = shownNow.reduce(
        (a, c) => a + (typeof c.width === "number" ? c.width : 0), 0);
      const rest = auditBoxW - SELECT_COL_WIDTH - fixedSum;
      if (rest >= 160) auditFlexFloor = rest;
      else colsForWidth = colsForWidth.filter((c) => c.key !== "time");
    }
  }
  const cols: ColumnsType<AuditLogRow> = applyColumnPrefs(colsForWidth, colPref);
  // D1460：被容器收掉的列在细节卡里补回来（同 D954「操作人/结果不丢：细节卡里补字段」）。
  const widthDroppedTime = !colsForWidth.some((c) => c.key === "time");
  const widthDroppedUser = !colsForWidth.some((c) => c.key === "user");
  const widthDroppedOk = !colsForWidth.some((c) => c.key === "ok");

  return (
    <div data-testid="tab-audit" className="tp-fill-tab">
      {/* D246：高级搜索三件套。条件进后端 AUDIT_LIST_FILTER（WHERE），始终叠加在
          project 作用域与下面五条快捷轴之后——两条筛选面同时生效、互不覆盖。 */}
      <ListToolbar projectId={projectId} viewType="audit" filter={advFilter}
        onFilterChange={setAdvFilter} allColumns={allChoices}
        quickSearch
        columnPref={colPref} onColumnPrefChange={setColPref}
        canSaveView={canSaveView} canDeleteView={canDeleteView}
        valueOptions={{
          entry: Object.entries(ENTRIES).map(([value, label]) => ({ value, label })),
          // bool 列只收真布尔：字符串 "true" 后端 400（D246 契约）。
          ok: [{ value: true, label: "成功" }, { value: false, label: "失败" }] as Option[],
        }}
        /* 五个快捷筛选走 filters 槽、刷新走 extra 槽——与接口页同一条线。此前它们是
           ListToolbar 之下的第二条 FilterBar：同一页两条工具栏、刷新孤零零占满一行。
           承载 testid 的那层用 display:contents：DOM 上的包含关系仍在（AuditTab.test 钉
           的就是这个），但布局上不存在，间距由 .tp-filterbar-main 的 gap 给一份。 */
        filters={(
          <div data-testid="audit-filters" style={{ display: "contents" }}>
            {/* 端点发纯日期串（onChange 第二参已格式化好），Shanghai 日历日归界在后端——
                前端不当 UTC 也不当浏览器本地，§3.4-6 的尺只有一把 */}
            <DatePicker.RangePicker allowClear data-testid="audit-filter-range"
              onChange={(_, strs) => setRange(strs[0] && strs[1] ? [strs[0], strs[1]] : null)} />
            <Select allowClear placeholder="操作人" style={{ width: 160 }} value={uid} data-testid="audit-filter-user"
              onChange={setUid} showSearch optionFilterProp="label" onSearch={(q) => void searchOps(q)}
              notFoundContent={opsLoading ? "搜索中…" : opsDenied ? "这个项目里没有成员名单读取权限"
                : opsFailed ? "操作人名单没取到（不是项目里没人）" : "没有匹配的用户"}
              options={ops.map((c) => ({ value: c.id, label: c.account + " · " + c.name }))} />
            <Select allowClear placeholder="入口" style={{ width: 120 }} value={entry} data-testid="audit-filter-entry"
              onChange={setEntry} options={Object.entries(ENTRIES).map(([v, l]) => ({ value: v, label: l }))} />
            {/* 宽 120：与「入口」同档，也是筛选控件的常用窄档——110 不在常规档上（2026-11-22 审计）。 */}
            <Select allowClear placeholder="结果" style={{ width: 120 }} value={ok} data-testid="audit-filter-ok"
              onChange={setOk} options={[{ value: "true", label: "成功" }, { value: "false", label: "失败" }]} />
            <Input.Search allowClear placeholder="动作，如 env_create" style={{ width: 220 }} data-testid="audit-filter-action"
              value={actionDraft} onChange={(e) => setActionDraft(e.target.value)}
              onSearch={(v) => { setActionDraft(v); setAction(v); }}
              onClear={() => { setActionDraft(""); setAction(""); }} />
            {scope !== "legacy" && (<>
              <Select allowClear placeholder="对象类型" style={{ width: 130 }} value={objectType}
                data-testid="audit-filter-object-type" onChange={setObjectType}
                options={(meta?.object_types ?? []).map((o) => ({ value: o.value, label: o.label }))} />
              <Select allowClear placeholder="模块" style={{ width: 130 }} value={module}
                data-testid="audit-filter-module" onChange={setModule}
                options={(meta?.modules ?? []).map((o) => ({ value: o.value, label: o.label }))} />
              <Input.Search allowClear placeholder="关键字（对象/标题/动作）" style={{ width: 220 }}
                data-testid="audit-filter-keyword" value={keywordDraft}
                onChange={(e) => setKeywordDraft(e.target.value)}
                onSearch={(v) => { setKeywordDraft(v); setKeyword(v); }}
                onClear={() => { setKeywordDraft(""); setKeyword(""); }} />
              {scope === "system" && (
                <Select allowClear showSearch optionFilterProp="label" placeholder="工作空间"
                  style={{ width: 150 }} value={wsFilter} data-testid="audit-filter-workspace"
                  onChange={(v) => { setWsFilter(v); setProjFilter(undefined); }} options={wsOpts} />
              )}
              {(scope === "system" || scope === "workspace") && (
                <Select allowClear showSearch optionFilterProp="label" placeholder="项目"
                  style={{ width: 160 }} value={projFilter} data-testid="audit-filter-project"
                  onChange={setProjFilter} options={projOpts}
                  disabled={scope === "system" && !wsFilter} />
              )}
            </>)}
          </div>
        )}
        extra={(
          <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
            loading={loading} onClick={() => void load(true)} /></Tooltip>
        )} />
      {failed && (
        <Alert type="warning" showIcon style={{ marginBottom: 12 }} message="审计日志没取到"
          description={denied
            ? "审计只有系统管理员能读；若你刚被改动角色，请重新登录"
            : "可能是网络不通或后端没起，点「刷新」重试"} />
      )}
      {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：
          审计没有删除语义，批量动作只有「导出所选」（导出的就是行级同一份数据，不写库）。 */}
      {/* D1460：表卡容器实测宽（ResizeObserver）——给 .tp-tablecard 的 flex 链补一环，
          与 uiElements.tsx:1196 的包裹同形；inline 是为了让这层本身参与满高链。 */}
      <div ref={setTableBoxEl}
        style={{ flex: "1 1 auto", minHeight: 0, minWidth: 0, display: "flex", flexDirection: "column" }}>
      <AdminTable<AuditLogRow> rowKey="id" loading={loading} rowSelection={sel.rowSelection}
          batchMenu={rowSelBatch(sel.bulk, [{
            key: "export", label: "导出所选", testId: "audit-batch-export",
            onClick: () => exportRowsCsv(items.filter((r) => sel.selected.includes(r.id)), cols, "审计日志"),
          }], "audit-batch-bar")}
          columns={cols} dataSource={items}
          // 表宽现算（交互规范 §7，同 reports.tsx:317）：写死的 860 藏列后不缩，多出的
          // 那一截全灌进唯一没有宽的「动作」列——藏掉「操作人」110px 它反而更宽，横滚还在，
          // 藏列等于白藏。SELECT_COL_WIDTH = 勾选列宽（本页已接勾选列，不能再按 0 算）；
          // 220 是「动作」列的下限，推导：审计动作 = 注册服务的 name（core/service.py 的
          // _http_audit(action=spec.name)），540 条注册名的 p90 是 24~26 字符；取盘上真值
          // `api_def_case_summary_batch`（26 字符）在浏览器里量 tp-mono @13px（表格正文档
          // --tp-fs-md，styles.css:1021）= 186px，加单元格左右各 12（antdTheme.ts:312/314
          // SM/MD 同值）= 210，取整 220。**不是按「字符宽 × 字符数」乘出来的**——那是第二套
          // 口径，换字体就假。超过 p90 的长尾（最长 38 字符）宁可横向滚动也不夸大下限：
          // 按 38 字符定宽会让 90% 的行右边拖一条空白。
          scroll={{ x: columnsScrollX(cols, SELECT_COL_WIDTH, auditFlexFloor) }}
          onRow={(r: AuditLogRow) => ({ "data-testid": "audit-row", "data-audit-id": r.id } as React.HTMLAttributes<HTMLTableRowElement>)}
          expandable={{ expandedRowRender: (r: AuditLogRow) => (
            <pre className="tp-mono" style={{ margin: 0, maxHeight: 240, overflow: "auto" }}
              >{JSON.stringify(r.diff ?? {}, null, 2)}</pre>
          ), showExpandColumn: false }}
          locale={{ emptyText: failed ? (
            // 没取到 ≠ 查到了 0 条：失败时不许借用「没有记录」的口径，判词交给上面的报错条
            <StateView compact kind="error" title="审计记录没取到，这次列表是空的——原因见上方提示"
              action={<Button size="small" loading={loading} onClick={() => void load(true)}>重试</Button>} />
          ) : anyFilter ? (
            // 空态不许超出当前筛选条件说话：带筛选时的 0 条只说明「这些条件下没匹配」
            // D427：既然说「筛选下没匹配」，就得当场给撤掉筛选的手（裁定 C：清的是本页
            // 六条就地轴，与新建权限无关）。六条轴的复位值与各控件 allowClear 的原值
            // 一一对应（action 是受控字符串，清成 ""；advFilter 清回 emptyFilter()），
            // 复位后上面那条「换筛选条件必须重查」的 effect 自己把表拉回来。
            <StateView compact title="当前筛选条件下没有匹配的记录"
              action={(
                <Button size="small" onClick={() => {
                  setEntry(undefined); setOk(undefined); setUid(undefined); setRange(null);
                  setAction(""); setActionDraft(""); setAdvFilter(emptyFilter());
                  setObjectType(undefined); setModule(undefined);
                  setKeyword(""); setKeywordDraft("");
                  if (scope === "system") setWsFilter(undefined);
                  if (scope === "system" || scope === "workspace") setProjFilter(undefined);
                }}>清除筛选</Button>
              )} />
          ) : (
            // D427 豁免：这是「全局普查句」——没有任何筛选、这段时间确实零写操作，本页
            // 根本没有新建入口（审计只由写操作被动产生，没有「新建一条审计」这种动作），
            // 空态无把手可挂，也不该挂；括号里那句就是「为什么这是设计如此」的说明。
            <StateView compact title="这段时间没有写操作被记录（只读查询不进审计，这是设计如此）" />
          ) }}
        cardFooter={(cursor ? (
          // 「加载更多」住进卡底（同列表页脚注口径：卡有边有角，控件不该散在卡外的页面底色上）。
          <div className="tp-cardfoot--center">
            <Button data-testid="audit-more" loading={loading} onClick={() => void load(false)}>加载更多</Button>
          </div>) : undefined)} />
      </div>
      {openRow && (
        <Card size="small" style={{ marginTop: 12 }} title={"细节 · " + openRow.action}
          data-testid="audit-detail-card" extra={<Button type="link" size="small" data-testid="audit-detail-close"
            onClick={() => setOpenRow(null)}>收起</Button>}>
          <Typography.Paragraph className="tp-text-sm" style={{ marginBottom: 6 }}>
            目标：{openRow.target || "—"} · 用户 id：{openRow.user_id ?? "—"}
            {widthDroppedTime && <> · 时间：{fmtTime(openRow.ts) ?? "—"}</>}
            {(compactCols || widthDroppedUser || widthDroppedOk) && (
              <> · 操作人：{openRow.user_name ?? "未知"} · 结果：{openRow.ok ? "成功" : "失败"}</>
            )}
            {openRow.workspace_name ? " · 工作空间：" + openRow.workspace_name : ""}
            {openRow.project_name ? " · 项目：" + openRow.project_name : ""}
            {openRow.module ? " · 模块：" + openRow.module : ""}
            {openRow.title ? " · 标题：" + openRow.title : ""}
            {openRow.object_link && (
              <> · <a href={"#" + openRow.object_link} data-testid="audit-detail-link">查看对象</a></>
            )}
          </Typography.Paragraph>
          {openRow.changes != null && (
            <div data-testid="audit-detail-changes" style={{ marginBottom: 8 }}>
              <Typography.Text type="secondary" className="tp-text-sm">字段变更</Typography.Text>
              {openRow.changes && !Array.isArray(openRow.changes)
                && typeof openRow.changes === "object"
                && "before" in (openRow.changes as Record<string, unknown>)
                && "after" in (openRow.changes as Record<string, unknown>) ? (
                  <ChangeDiffTable changes={openRow.changes as { before: Record<string, unknown> | null; after: Record<string, unknown> | null }} />
                ) : (
                  <pre className="tp-mono" style={{ margin: 0, maxHeight: 200, overflow: "auto" }}>
                    {JSON.stringify(openRow.changes, null, 2)}
                  </pre>
                )}
            </div>
          )}
          {openRow.request != null && (
            <div data-testid="audit-detail-request" style={{ marginBottom: 8 }}>
              <Typography.Text type="secondary" className="tp-text-sm">请求详情</Typography.Text>
              <pre className="tp-mono" style={{ margin: 0, maxHeight: 200, overflow: "auto" }}>
                {JSON.stringify(openRow.request, null, 2)}
              </pre>
            </div>
          )}
          <pre className="tp-mono" data-testid="audit-detail-body" style={{ margin: 0, maxHeight: 240, overflow: "auto" }}
            >{JSON.stringify(openRow.diff ?? {}, null, 2)}</pre>
        </Card>
      )}
      {diffRow && (
        <AuditDiffModal diff={diffRow.diff} action={diffRow.action} onClose={() => setDiffRow(null)} />
      )}
    </div>
  );
}
