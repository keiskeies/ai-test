// 性能用例列表（D717，MS 9 列：ID/名称/创建人/创建时间/更新时间/报告/状态/操作，+勾选列）。
// 行内「运行」真发 POST /performance-cases/{id}/run，成功后跳报告详情——指标来自后端真压测
// 落库，页面不编造任何数。
//
// G07 起本页只有两个写口：**新建**走 PerfCreateTabs 四来源页签（手动 / 从接口用例转换 /
// 从场景创建 / 导入 JMX），**编辑**走本页原来的弹窗。原弹窗的"新建"那一档已删——同一件事
// 留两条路径，用户无法判断哪条是正门，两个表单也会各自漂移。
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
// D600：创建人筛选要画人名，而列表行只带 created_by（用户 id）——成员表是名字的来源。
// 三态（加载中/拉挂/就绪）用 shared/ownerName 的 MemberLookup，别在本页另写一份。
import type { MemberLookup } from "../shared/ownerName";
import { MEMBERS_FAILED, MEMBERS_LOADING, membersReady } from "../shared/ownerName";
// D296：版本筛选（版本视图页跳进来的入口与手工切换同一个控件）
import { useVersionOptionsFetch } from "../shared/versionOptions";
import { useCurrentVersion, useGlobalVersion } from "../shared/globalVersion";
import { useNavigate } from "react-router-dom";
import { Alert, Button, Form, Input, InputNumber, Modal, Select, Space, Switch, Tabs, Tag, Tooltip, Typography, message } from "antd";
import { ChartOutlined, CopyOutlined, DeleteOutlined, DownloadOutlined, EditOutlined, PlayCircleOutlined, PlusOutlined, ReloadOutlined, StarOutlined, UndoOutlined } from "../ui/icons";
import EmptyState from "../ui/EmptyState";
import RowActions from "../ui/RowActions";
import type { RowOperatorItem } from "../ui/RowActions";
// F-10 接线：行菜单「查看引用」。本页传 perf_case ⇒ 只有计划轴一发
// （POST /plan-case-refs）——场景轴的反查表 SCENARIO_AXIS_ENDPOINT 里没有 perf_case
// （web/src/api/references.ts:190-195：压测用例物理上没法被场景步骤引用），不画恒空页签。
import ReferencesDrawer from "../ui/ReferencesDrawer";
// D598：行内「定时任务」入口——与定时任务管理页共用 ui/ScheduleTaskDrawer.tsx（lockedSubject
// 形态：主体类型 perf_case 与对象定死，抽屉自拉候选名单）。
import ScheduleTaskDrawer from "../ui/ScheduleTaskDrawer";
import InlineSchedule, { type InlineScheduleHandle } from "./performance/InlineSchedule";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import AdminTable from "../ui/AdminTable";
import type { AdminTableProps } from "../ui/AdminTable";
// D1173：≤1200 名称列改双行单行省略（名称 / 方法 + URL）——1024 展开态名称列只有 188px，
// 原来 name + method url + 环境 Tag 挤在一个 Space 里折成 4 行、行高 159。走站内 CellMain 口径。
import CellMain from "../ui/CellMain";
import ListPanel from "../ui/ListPanel";
import { rowSelBatch } from "../ui/batchMenu";
import { SELECT_COL_WIDTH, useRowSelect } from "../ui/useRowSelect";
import { announceBatch, exportRowsCsv, runEach } from "../shared/batchRun";
// F-16「报告」列的三态真源（数字 ↔ 「没取到」哨兵的唯一收口，numfmt.ts 文件头，D420）。
import { fmtCount, NO_DATA } from "../shared/numfmt";
import { fmtTime } from "../shared/timefmt";
import { FilterBar } from "../ui/Toolbar";
import PermEmpty from "../components/PermEmpty";
import { useAuth } from "../auth/store";
import { tpv } from "../theme";
import { can, patternsForProject } from "../auth/perms";
import { ApiErr } from "../api/client";
import { perfApi } from "../api/performance";
import type { AdvancedConfig, LoadConfig, PerfCase, PerfCaseUpdateBody, PerfAssertion, OnSampleError } from "../api/performance";
import { downloadBlob } from "../api/ImportWizard";
import PressureConfigEditor, { loadConfigFromCase } from "./performance/PressureConfig";
import AdvancedConfigEditor, { advancedConfigFromCase } from "./performance/AdvancedConfig";
import PerfHistoryModal from "./performance/PerfHistoryModal";
import { useServerList } from "../shared/useServerList";
import { ListPager } from "../shared/listPagination";
// C-3② + F-14：本站原先**完全没有列设置**（台账 D15：`ColumnChoice|applyColumnPrefs|
// useColumnPrefs|ListToolbar` 只 grep 到 1 处 import、`defaultHidden` 0 处），所以 C-3 要的
// 「创建人 / 持续时间进 defaultHidden」光打标签落不了地 —— 先把这套基础设施接上，
// 形状照 uiCases.tsx 那一份，不另起一套。
// 列设置把手用 ListToolbar 里**抽出来的那个浮层**（ColumnSettingsPopover）而不是整条
// ListToolbar：后者一挂载就打 `/filter-meta?view_type=perf_case`，而 perf_case **没有**登记进
// 后端 `app/shared/filter_registry.py`（get_entry → BadFilter → 400），接上等于在工具栏摆一个
// 恒显「筛选配置加载失败」的假把手。列设置本身是纯前端显示偏好、不吃 meta。
//
// fmtTime 不再由本页直接调：更新时间列改走 ui/assetColumns（D8 的换算收一份）。
import { ColumnSettingsPopover, useColumnPrefs } from "../shared/listToolbar/ListToolbar";
import { applyColumnPrefs, columnsScrollX } from "../shared/listFilters";
import type { ColumnChoice } from "../shared/listFilters";
import { useNarrowColumns } from "../shared/useNarrowColumns";
// D812：≤1200 的主从降级档（左树进抽屉）——与 uiCases/adbCases 同一个 hook。本页在 ≤1200
// 还要再收「并发」列，见下方 shownCols 的算术注释。
import { useNarrowLayout } from "../ui/useNarrowLayout";
// F-14：「更新时间」列（D8）与操作列三个数（D9）收进 ui/assetColumns 一份。
import { assetUpdatedColumn } from "../ui/assetColumns";
import EnvSelect from "../api/EnvPanel";
// D600：环境筛选要画环境下拉；环境行类型与报告页同源（api.ts 的 EnvRow）。
import type { EnvRow, Page } from "../api/api";
import { get } from "../api/client";
// G07：新建的四来源页签（手动/转换/场景/JMX）。组件自带取数与权限判定，本页只管开关与刷新。
import PerfCreateTabs from "./performance/PerfCreateTabs";
// D599：压测预估图（并发-时间曲线 + 总请求量预估）。meanAvgMs 也从这里拿（纯函数）。
import PressurePreview, { meanAvgMs } from "./performance/PressurePreview";
// G08：失败样本策略词表（唯一前端标签源，parity 门对后端 jmx_schemas.ON_SAMPLE_ERRORS）。
import { ON_SAMPLE_ERROR_OPTIONS, ON_SAMPLE_ERROR_DEFAULT, onSampleErrorHint, onSampleErrorLabel } from "./performance/onSampleError";

const METHODS = ["GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"];

// C-3②：本站的列设置清单（原先没有）。`key` 必须与下面列对象的 key 逐字对上 ——
// 对不上就是「面板能勾、表头不动」的假把手（api.tsx:92 那条注释说的同一件事）。
// 「操作」不进清单：它带着运行/恢复的入口，被关掉等于把这张表的主要动作藏起来
// （口径同 uiCases.tsx:86 的 ops）。
//
// D717：列集对齐 MeterSphere 性能用例列表（AUDIT-DOM.md:142 的 9 列）：
//   ID / 名称 / 创建人 / 创建时间 / 更新时间 / 报告 / 状态 / 操作（+ 勾选列）。
// 首屏列数算式（C-3② 的达标依据；「列」按台账 D15 的口径**含勾选列与操作列**）：
//   清单 12 条里 defaultHidden 五条（持续时间、创建人、报告、版本、启用状态）
//   ⇒ 默认可见 12 − 5 = 7，首屏 = 勾选(1) + ID + 名称 + 创建时间 + 并发 + 更新时间
//   + 状态（run 结果）+ 操作(1) = **8 ≤ 8** ✓
//   用户自己在面板勾回时列数会超 8 —— 那是用户点名要的：本站「收的是首屏密度，不是
//   数据」（口径逐字同 uiCases.tsx:90），所以达标按**默认视图**判，与另四站同一把尺子。
// 为什么收这五列：D717 要的 MS 列名里，创建人 / 创建时间 / 报告 / 启用状态都是次级元信息；
// 首屏必须留给「这条压测是什么、上次跑得怎样」的最小集。
// 注意：MS 自己的「状态」列装的是压测执行状态；我方同名 status 存的是 normal/recycled
//   （回收站轴）。为了让 MS 的「状态」列名落在 run 结果徽标上（result 列），
//   把原来的 normal/recycled 列改叫「启用状态」并默认收起（仍可在列设置里勾回）。
const PERF_COL_CHOICES: ColumnChoice[] = [
  { key: "id", label: "ID" },
  { key: "name", label: "名称" },
  // D717：MS「状态」列名给 run 结果（原「最近结果」），标题见 allCols 的 result 列。
  { key: "result", label: "状态" },
  { key: "concurrency", label: "并发" },
  { key: "duration", label: "持续时间", defaultHidden: true },
  // 列名**不改**成「负责人」：D4 实测这列读的是 `created_by_name`，创建人 ≠ 负责人，
  // 改名就是把两个概念说成一件（本站行上也没有 owner_id 可画）。
  { key: "creator", label: "创建人", defaultHidden: true },
  { key: "upd", label: "更新时间" },
  // F-16「报告数」默认收起，位置挨着「最近结果」（两列同属「跑过没有 / 跑过几次」这一族）。
  // 为什么不按计划做首屏可见 —— 依据是真浏览器实测（`web/.tmp/f14-geom-after.json` 的
  // `key === "perf"` 那一条，用 `web/scripts/visual-snapshot.mjs` 量出来的）：
  //   w1440 可见列宽合计 1188 = 容器 clientWidth 1188（tableOverflow **0，正好满**）
  //   w1280 1028 = 1028（同样正好满）
  //   w1024 可见 804 > 容器 772（tableOverflow **32，已经溢出**）
  // 三档没有任何一档留得下一列的余量：w1440/w1280 加宽只会把整表推进横向滚动，
  // w1024 是在既有 32px 溢出上再加 88。而「报告数」相对「最近结果」是**次级**判据 ——
  // 后者已经回答了「跑过没有、结果如何」，前者只补「跑过几次」。所以收进列设置。
  // ⚠️ 这一条与下面窄屏那一支的 `c.key !== "runs"` 是**一个动作的两半**：
  // product.contract.test.ts 的 NARROW_PAIRS 静态对账「窄屏硬收的列 == 清单 defaultHidden 集」，
  // 只改一边必红（它读源文件文本，不是组件行为；jsdom 的 matchMedia 桩恒 false 也永远看不到窄档）。
  { key: "runs", label: "报告", defaultHidden: true },
  // 0129：版本列（列表 version_name 快照，缺省收起，保持首屏 ≤8 列）。
  { key: "version", label: "版本", defaultHidden: true },
  // D717：normal/recycled 这一轴（回收站视图）改叫「启用状态」并默认收起——MS 9 列里
  // 的「状态」是执行结果，不是回收站标记。列仍在，回收站视图照样按它区分行。
  { key: "status", label: "启用状态", defaultHidden: true },
  // D717：新建的「创建时间」列默认可见（MS 9 列里它是首屏列）。
  { key: "created_at", label: "创建时间" },
];

// 名称列地板。依据（web/.tmp/f14-geom.json，真浏览器实测）：w1024 档接口页收列后名称列
// 180px 可读，而本站那一档实测被压到 **36px**（名称与状态两列都没写 width，摊薄后同宽）。
// 180 与本页改前 w1280 的实测 145 同一量级，只增不减。
const PERF_NAME_FLOOR = 180;

// ── D600：筛选用的小工具与类型（都从报告页 performanceReports.tsx 抄来，保持两页口径一致）──
// 为什么抄而不是抽公共模块：本页与报告页的筛选是两套独立的状态机，抽出去要动两个文件的
// 公共依赖，超出本次写范围；口径一致靠注释钉住，别靠共享文件。

/** 报告页同款成员行（performanceReports.tsx:79）：成员表返回 user_id/account/name 三列。 */
type MemberRow = { user_id: string; account: string | null; name: string | null };

/**
 * 把日历格里的「某日」换算成 [since, until) 半开区间的 ISO 串（报告页 windowUtc 同款，
 * performanceReports.tsx:87-92）。
 *
 * - kind="since"：当天 00:00:00（本地时区）的 ISO 串——「从这天起」。
 * - kind="until"：**次日** 00:00:00 的 ISO 串——「到这日之前」（含当天全天）。
 *   上界用次日零点而不是当天 23:59:59，是为了与后端 [since, until) 的半开语义对齐：
 *   until 当天 00:00:00 整点那条不会被圈进来（services.py 的 < 谓词）。
 *
 * ⚠️ 用本地时区构造再 toISOString：日历格是用户本地的「某天」，不是 UTC 的某天。
 */
function windowUtc(day: string, kind: "since" | "until"): string {
  const base = new Date(day + "T00:00:00");
  if (kind === "until") base.setDate(base.getDate() + 1);
  return base.toISOString();
}

/** 取数失败的整页口径（P0-3 起由 useServerList 的 errorText 完全接管，见 Workbench 内注释）。
 *  两个消费点共用这一句：卡头 Alert 与空态的 error 变体 —— 同一件事在一张卡里说两遍时，
 *  措辞必须一字不差，否则用户会以为是两个不同的故障。 */
const FAILURE_TEXT = "性能用例列表没取到（网络不通或权限变了）";
// 最近结果徽标：异步化后 run 行预建即 queued/running，worker 收口才落终态——五态都要画，
// 否则刚点完「运行」的用户会看到一条没有徽标的空行（他正等那个结果）。词与 runVocab.STATUSES
// 同义（排队中/运行中/通过/断言失败/请求失败），但这里是列表徽标的简写映射，沿用本页既有配色。
const RESULT_META: Record<string, { color: string; label: string }> = {
  queued: { color: "default", label: "排队中" },
  running: { color: "processing", label: "运行中" },
  passed: { color: "success", label: "通过" },
  failed: { color: "error", label: "失败" },
  error: { color: "warning", label: "错误" },
};

type Draft = {
  name: string;
  method: string;
  url: string;
  headersText: string;
  bodyType: string;
  bodyContent: string;
  assertionsText: string;
  concurrency: number;
  duration_seconds: number;
  ramp_up_seconds: number;
  think_time_seconds: number;
  timeout_ms: number;
  /** G08 失败样本策略。**只有 source=request 的用例读它执行**（services.py:316-323），
   *  所以编辑弹窗只在 request 形态出现这一栏——jmx/scenario 改了不会生效，画出来就是撒谎。 */
  on_sample_error: OnSampleError;
  env_id: string;
  tagsText: string;
  description: string;
  version_id: string;
  project_public: boolean;
};

function toDraft(c: PerfCase | null): Draft {
  return {
    name: c?.name ?? "",
    method: c?.method ?? "GET",
    url: c?.url ?? "",
    headersText: (c?.headers ?? []).map((h) => `${h[0]}: ${h[1]}`).join("\n"),
    bodyType: c?.body?.type ?? "none",
    bodyContent: c?.body?.content ?? "",
    assertionsText: JSON.stringify(c?.assertions ?? [], null, 2),
    concurrency: c?.concurrency ?? 10,
    duration_seconds: c?.duration_seconds ?? 5,
    ramp_up_seconds: c?.ramp_up_seconds ?? 0,
    think_time_seconds: c?.think_time_seconds ?? 0,
    timeout_ms: c?.timeout_ms ?? 10000,
    on_sample_error: c?.on_sample_error ?? ON_SAMPLE_ERROR_DEFAULT,
    env_id: c?.env_id ?? "",
    tagsText: (c?.tags ?? []).join(","),
    description: c?.description ?? "",
    version_id: c?.version_id ?? "",
    project_public: c?.project_public ?? true,
  };
}

/** jmx/scenario 形态的组级失败策略回显：读 thread_groups 快照（执行读的正是这一份），
 *  多个线程组各写各的，所以逐个点名，不折成一句"按 X 执行"糊过去。 */
function groupPolicies(groups: PerfCase["thread_groups"]): string {
  if (!groups || groups.length === 0) return "快照里没有线程组（请重新导入 JMX）";
  return groups.map((g) => {
    const name = typeof g.name === "string" && g.name ? g.name : "未命名组";
    // 老快照（0099 之前入库）没有这一键：执行侧兜底 continue（executor_map.py:252），
    // 这里照实说"快照里没写、按 continue 跑"，而不是替它伪装成用户选过 continue。
    const raw = typeof g.on_sample_error === "string" ? g.on_sample_error : "";
    return `${name}：${raw ? onSampleErrorLabel(raw) : "快照未记录（按「继续」执行）"}`;
  }).join("；");
}

function parseHeaders(text: string): string[][] {
  return text.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const i = line.indexOf(":");
    if (i < 0) throw new Error(`请求头「${line}」缺少冒号（格式：Key: Value）`);
    return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
  });
}

function parseAssertions(text: string): PerfAssertion[] {
  if (!text.trim()) return [];
  let v: unknown;
  try { v = JSON.parse(text); } catch { throw new Error("断言必须是合法 JSON 数组，如 [{\"type\":\"status_code\",\"expected\":200}]"); }
  if (!Array.isArray(v)) throw new Error("断言必须是 JSON 数组");
  return v as PerfAssertion[];
}

function Workbench() {
  const nav = useNavigate();
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "performance:case:read");
  const canCreate = can(perms, "performance:case:create");
  const canUpdate = can(perms, "performance:case:update");
  const canDelete = can(perms, "performance:case:delete");
  const canRun = can(perms, "performance:case:run");

  // P0-3：页码分页。此前本页**没有页码**（请求不带 current/size → 后端按 size=50 出第一页、
  // total 白拿），第 51 条起在界面上物理不存在，而「新建用例」的空态照样只在零行时出现 ——
  // 用户看到的是「我这有 200 条压测用例，界面里只有 50 条」，没有任何一句话说得出这件事。
  // 默认档位 10 = ListPager 档位表（5/10/20/50，D1790 对齐 MS 实测，shared/listPagination.tsx:23）里的真值，
  // 口径同 adbCases.tsx:101 孪生页。
  const [current, setCurrent] = useState(1);
const [pageSize, setPageSize] = useState(10);
  // 编辑弹窗只服务"改一条既有用例"；新建另走 PerfCreateTabs（见文件头）。
  const canSchedCreate = can(perms, "schedule:task:create");
  const canSchedUpdate = can(perms, "schedule:task:update");
  const canSchedRead = can(perms, "schedule:task:read");
  const [editing, setEditing] = useState<PerfCase | null>(null);
  // 0129：编辑弹窗三段页签（基本配置默认激活，既有 perf-form-* 仍在首屏）；
  // 负载/高级配置用受控 state，只有真的改过（dirty）才把整键发进 PATCH，
  // 存量用例打开就保存的请求体逐字不变（既有测试与旧后端兼容）。
  const [editTab, setEditTab] = useState("basic");
  const [loadCfg, setLoadCfg] = useState<LoadConfig>(() => loadConfigFromCase(null));
  const [advCfg, setAdvCfg] = useState<AdvancedConfig>(() => advancedConfigFromCase(null));
  const [loadDirty, setLoadDirty] = useState(false);
  const [advDirty, setAdvDirty] = useState(false);
  // 版本/变更历史弹窗目标行（null = 关）。
  const [historyRow, setHistoryRow] = useState<PerfCase | null>(null);
  // 行拖拽排序：仅当当前页即全量（无分页/无筛选/非回收站）且有权更新时开启。
  const [dragId, setDragId] = useState<string | null>(null);
  const [reordering, setReordering] = useState(false);
  // F-10「查看引用」的当前行。存**行对象**而不是 id：抽屉标题那句「对象「X」正被谁引用」
  // 要显示看的是谁，拿 id 回列表里查名字是第二次真相（翻过页后就查不到了）。
  const [refsRow, setRefsRow] = useState<PerfCase | null>(null);
  // D598：行内定时任务抽屉的目标行（null = 关）。open 只认它是否为空，不另设布尔。
  const [scheduleRow, setScheduleRow] = useState<PerfCase | null>(null);
  // 0134：编辑弹窗「定时配置」内联表单（保存用例时一起提交定时任务创建/更新）。
  const inlineSchedRef = useRef<InlineScheduleHandle>(null);
  const bootEditRef = useRef(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [runningId, setRunningId] = useState<string | null>(null);
  // D601：关注/取关的忙位（同 plans.tsx busyId 口径：一颗星一次在途，防连点打两次后端）。
  const [busyId, setBusyId] = useState<string | null>(null);
  // 「改了筛选轴必回第 1 页」钉在写入口（adbCases.patchFilters 同款）：停在第 3 页换轴，
  // 落的是新条件下无关的切片、甚至越过末页的空页（listPagination.tsx 注释③ 的 hazard）。
  const [recycled, setRecycledRaw] = useState(false);
  const setRecycled = (v: boolean): void => { setRecycledRaw(v); setCurrent(1); };
  const [copying, setCopying] = useState<PerfCase | null>(null);
  const [copyName, setCopyName] = useState("");
  // 快捷搜索（服务端 keyword：名称/请求地址/标签三列 OR）。打字只动 kwDraft，
  // 提交才进 query 依赖——否则「下单压测」四个字会打出四条请求。
  const [kwDraft, setKwDraft] = useState("");
  const [kw, setKwRaw] = useState("");
  // 提交搜索同样回第 1 页：在第 3 页搜一个只命中 2 条的词，页码留着就是一张空表配
  // 「共 2 条」，而那句「当前筛选下没有性能用例」会是假话（筛选明明有命中）。
  const setKw = (v: string): void => { setKwRaw(v); setCurrent(1); };
  // ── D600：创建人 / 更新时间区间 / 环境三个新筛选轴（台账 gap-E :71「用例列表筛选项补全」）──
  // 三个轴都下推 SQL（services.py 的 perf_case_list），空串归一成 undefined 再进 query
  // （qs 会跳过 undefined，但 created_by="" 会被后端当成「筛 created_by 为空串」）。
  // 每个 setter 都包 setCurrent(1)：换轴必回第 1 页（口径同 setKw / setRecycled）。
  const [creator, setCreatorRaw] = useState<string | undefined>(undefined);
  const setCreator = (v: string | undefined): void => { setCreatorRaw(v); setCurrent(1); };
  const [since, setSinceRaw] = useState("");
  const setSince = (v: string): void => { setSinceRaw(v); setCurrent(1); };
  const [until, setUntilRaw] = useState("");
  const setUntil = (v: string): void => { setUntilRaw(v); setCurrent(1); };
  const [envFilter, setEnvFilterRaw] = useState<string | undefined>(undefined);
  const setEnvFilter = (v: string | undefined): void => { setEnvFilterRaw(v); setCurrent(1); };
  // 创建人候选：成员表 user_id → 人名（报告页 performanceReports.tsx:357-368 同款）。
  // 三态不混：加载中 / 拉挂 / 就绪（shared/ownerName 的 MemberLookup）。拉挂时下拉不渲染
  // 候选但控件还在（allowClear 可清），不假称「这个人不存在」。
  const [members, setMembers] = useState<MemberLookup>(MEMBERS_LOADING);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const m = await get<Page<MemberRow>>("/projects/" + encodeURIComponent(pid) + "/members",
          { silent: true });
        const names: Record<string, string> = {};
        for (const row of m.items) names[row.user_id] = row.name ?? row.account ?? row.user_id;
        if (alive) setMembers(membersReady(names));
      } catch {
        if (alive) setMembers(MEMBERS_FAILED);
      }
    })();
    return () => { alive = false; };
  }, [pid]);
  // 环境候选：/envs 的项目环境表（EnvSelect 同源，但筛选下拉不要它那个「自动选第一个 +
  // 管理钮」的形状——那是编辑表单的口径，筛选只要一个 allowClear 的普通 Select）。
  const [envOpts, setEnvOpts] = useState<EnvRow[]>([]);
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const r = await get<Page<EnvRow>>("/envs?project_id=" + encodeURIComponent(pid) + "&size=200",
          { silent: true });
        if (alive) setEnvOpts(r.items);
      } catch {
        if (alive) setEnvOpts([]);
      }
    })();
    return () => { alive = false; };
  }, [pid]);
  // D296：版本筛选的真相在全局（顶栏与页面控件同一个 store）；URL 只做进场口径。
  const [sp] = useSearchParams();
  const gvVersion = useCurrentVersion(pid);
  const setGvVersionRaw = useGlobalVersion((s) => s.setVersion);
  // 版本轴同理回第 1 页。顶栏那枚控件写的也是同一个 store，所以本页不能替它记页码 ——
  // 这里包一层只动 current，不动版本真相（真相仍在全局 store）。
  const setGvVersion = useCallback((v: string | null): void => {
    setGvVersionRaw(v); setCurrent(1);
  }, [setGvVersionRaw]);
  // 认领：本页挂载即声明「我现在在 pid 这个项目」——项目变了要清掉上一个项目的版本，
  // 否则会拿旧项目的版本 id 去筛，界面上看就是「这个项目的用例全没了」。
  const bindGv = useGlobalVersion((s) => s.bind);
  useEffect(() => { bindGv(pid); }, [bindGv, pid]);
  const versionFilter = gvVersion ?? undefined;
  const [form] = Form.useForm<Draft>();
  // 失败样本策略的副标题要随选择变（getFieldValue 不触发重渲染，useWatch 才会）。
  const oseValue = Form.useWatch("on_sample_error", form);
  // D599：压测预估图要随负载参数变。三个字段都用 useWatch（同 oseValue 的理由：
  // getFieldValues 不触发重渲染）。并发/时长/爬坡任一改动 ⇒ 曲线与预估跟着重算。
  const previewConcurrency = Form.useWatch("concurrency", form);
  const previewDuration = Form.useWatch("duration_seconds", form);
  const previewRamp = Form.useWatch("ramp_up_seconds", form);
  // D599：预估总请求量要历史平均响应耗时（avg_ms 均值）。编辑弹窗打开时拉一次该用例的
  // 历史运行（perfApi.runs），取均值；没有历史运行 ⇒ avgMs=null ⇒ 图说「无法预估」。
  // 只在 editing 非空时拉（新建走 PerfCreateTabs，不在本弹窗里）。
  const [previewAvgMs, setPreviewAvgMs] = useState<number | null>(null);
  useEffect(() => {
    if (!editing) { setPreviewAvgMs(null); return; }
    let alive = true;
    void (async () => {
      try {
        // perfApi.runs 的第 3 参是 cursor、第 4 参是 sort，opts 在第 5 参——这里不要
        // 游标/排序，size 由 runs 内部定死 200（见 api/performance.ts:427），取首页即可。
        const page = await perfApi.runs(pid, editing.id);
        if (!alive) return;
        setPreviewAvgMs(meanAvgMs(page.items.map((r) => r.avg_ms)));
      } catch {
        if (alive) setPreviewAvgMs(null);
      }
    })();
    return () => { alive = false; };
  }, [editing, pid]);

  // 取数交 shared/useServerList（P0-3）。为什么不是继续自己写 load()：分页一旦存在，
  // 「连点第 2 页、第 3 页」就是可达路径，而旧 load() 谁先回来谁上屏 ——
  // 结果是页脚写着第 3 页、表里是第 2 页的内容。useServerList 的请求代次（②）与
  // 「失败清行清 total」（③）正是为这两件事写的（shared/useServerList.ts 文件头）。
  const query = useMemo(() => ({
    pid, recycled, kw: kw.trim(), versionFilter, current, pageSize,
    // D600：三个新轴。空串归一成 undefined（qs 跳过 undefined；created_by="" 会变成
    // 「筛 created_by 为空串」——那是假条件）。since/until 经 windowUtc 换算成
    // [since, until) 半开区间的 ISO 串（报告页同款，见文件上方 windowUtc 注释）。
    creator: creator || undefined,
    since: since ? windowUtc(since, "since") : undefined,
    until: until ? windowUtc(until, "until") : undefined,
    envFilter: envFilter || undefined,
  }), [pid, recycled, kw, versionFilter, current, pageSize, creator, since, until, envFilter]);
  const { rows: items, total, loading, error, reload, setRows } = useServerList<PerfCase, typeof query>({
    query,
    enabled: canRead,
    load: async (q) => {
      const page = await perfApi.list(q.pid, {
        version_id: q.versionFilter, recycled: q.recycled, keyword: q.kw || undefined,
        // 只带 current、**永不带 cursor**：两者同时到场后端 400
        // （performance/services.py:543-547，「我在哪」的两套真相一起到场）。
        current: q.current, size: q.pageSize,
        // D600：三个新轴下推（后端 PerfCaseListIn 同名字段，services.py 的谓词见 :916-931）。
        created_by: q.creator, since: q.since, until: q.until, env_id: q.envFilter,
      });
      // total 只从响应来，永不由 rows.length 现攒（adbCases.tsx:189 同口径）；
      // 缺键 → null → ListPager 整块不渲染（假「共 0 条」禁令，listPagination.tsx:43）。
      return { items: page.items, total: page.total ?? null };
    },
    // 本页的失败口径是**整页一句话**（卡头 Alert 与空态共用，见下方 failed 的两处用法），
    // 不是逐错的诊断文本 ⇒ errorText 传函数＝完全接管，后端原文不进界面。
    // 这是本页既有行为（原 `catch {}` 本就丢弃后端 message），本次只是搬进 hook。
    errorText: () => FAILURE_TEXT,
  });
  // 「没取到」在本页有两个形状（卡头 Alert + 空态 error 变体），必须同一拍 ⇒ 同一个 error。
  const failed = error !== null;

  // 越过末页自己收回来：停在第 3 页把这一页最后几条回收掉，后端回 items 空 + total 照实
  // （`core/errors.py:218` 明文「current 越过末页不是错误」），于是屏上是一张空表配一句
  // 「共 40 条」，而空态会按「零行 = 真没建过」说「还没有性能用例」并劝人新建 —— 三张嘴
  // 互相打脸。页码归属是页面的事（listPagination.tsx:66），所以由页面把它夹回末页。
  // 收敛性：目标页 = ceil(total/size)，夹过一次 current === 目标页，之后每条前置条件都
  // 不成立 ⇒ 单步收敛，不会来回翻页；`!loading` 保证不与在途请求抢着改 query。
  useEffect(() => {
    if (loading || failed || total === null || items.length > 0) return;
    // 目标末页由 total/pageSize 现算，不是常量：写死「回到第 1 页」会把用户从第 3 页
    // 踹到第 1 页 —— 他要看的行不在那儿，那样只是换一种谎。
    const lastPage = Math.max(1, Math.ceil(total / pageSize));
    if (current > lastPage) setCurrent(lastPage);
  }, [loading, failed, total, items.length, current, pageSize]);

  /** 「服务端说有、这一页没取回」：上面那一夹能治的都已经治了，剩下的这种（同页里最后一批
   *  被别人删掉、total 与页切片的瞬时不一致）界面上仍会出现零行 + 非零 total。
   *  这一格必须自己有一句话，因为 `first` 那两句「还没有性能用例」会被页脚「共 N 条」
   *  当场反驳；而 `error` 也不对 —— 请求是成功的，我们不知道出了什么错。
   *  变体取 `filtered` 是三者里唯一不说谎的：它说的是「这套条件下没拿到行」，
   *  既不承诺"库是空的"，也不承诺"取数坏了"。 */
  const beyondEnd = !failed && total !== null && total > 0 && items.length === 0;
  // D600：「有没有任何筛选条件」——关键词 / 回收站 / 创建人 / 时间区间 / 环境 / 版本。
  // 空态的 filtered 变体与「清除筛选」按钮都看它（口径同报告页 hasFilter :379）。
  // 版本轴（versionFilter）也算：它是顶栏/本页共用的筛选轴，筛空了同样该给「清除筛选」。
  const hasFilter = Boolean(kw.trim() || creator || since || until || envFilter || versionFilter);
  // D600：清除全部筛选条件（关键词 + 三个新轴）。版本轴不在这里清：它的真相在全局
  // store（顶栏同一枚控件），清了顶栏会跟着变——那是顶栏的事，本页不替它做主。
  const clearFilters = (): void => {
    setKwDraft(""); setKwRaw(""); setCreatorRaw(undefined);
    setSinceRaw(""); setUntilRaw(""); setEnvFilterRaw(undefined);
    setCurrent(1);
  };
  // D296：URL 只做进场口径（版本视图页跳过来时写进全局一次）
  useEffect(() => {
    const v = sp.get("version_id");
    if (v) setGvVersion(v);
  }, [sp, setGvVersion]);
  // D296：版本下拉候选（一份共用，见 shared/versionOptions；关掉/无权限 → 空 → 控件不出现）
  const versionOpts = useVersionOptionsFetch(pid);

  // 勾选列全站统一（2026-12-11）：版本 / 回收站视图 / 关键词都是「看到什么」的筛选轴，
  // 变一个就清空勾选。P0-3 起**页码也算这一类轴**：批量动作只按当前可见行算目标
  // （下面的 batchRemove 就是 `items.filter(...)`），第 2 页留下的勾选翻到第 3 页再按下去，
  // 操作的是屏幕上根本看不见的行 —— adbCases.tsx:118 把 current/pageSize 一并纳入 resetKey，同口径。
  // C-3②：列偏好（落盘键 perf_case）+ 窄档收列开关。这两个 Hook 必须在下面那个
  // `if (!canRead) return …` 之前 —— 条件里调 Hook 会改 Hook 调用次序。
  // jsdom 的 matchMedia 桩恒 false ⇒ 既有测试看到的仍是宽档列集。
  const [colPref, setColPref] = useColumnPrefs("perf_case", PERF_COL_CHOICES.map((c) => c.key));
  const narrowCols = useNarrowColumns();
  // D812：1160/1152/1024 两态实测（web/.tmp/lead-perf-threshold.mjs）：侧栏展开时容器 1016→
  // 830，折叠时 1152 的 1064 已装得下 1018、但 1024 的 936 不够。≤1439 收 defaultHidden 五列
  // 后 858；1024 展开态 830 仍差 28 ⇒ ≤1200 再收「并发」80 ⇒ 778 全部两态零溢出。
  const narrowLayout = useNarrowLayout();
  const sel = useRowSelect<PerfCase>({
    rows: items, getId: (r) => r.id, testIdPrefix: "perf-case",
    // D600：三个新筛选轴也进 resetKey——勾选是「看到什么」的函数，换了轴不清勾选，
    // 第 2 页留下的勾选翻到新轴的第 1 页再按批量，操作的是新轴下根本不可见的行
    // （口径同 adbCases.tsx:118 把 current/pageSize 纳入 resetKey）。
    resetKey: (versionFilter ?? "") + "|" + String(recycled) + "|" + kw + "|"
      + String(current) + "|" + String(pageSize) + "|" + (creator ?? "") + "|"
      + since + "|" + until + "|" + (envFilter ?? ""),
  });
  const [batchBusy, setBatchBusy] = useState(false);

  useEffect(() => {
    if (!editing) return;
    form.setFieldsValue(toDraft(editing));
    setEditTab("basic");
    setLoadCfg(loadConfigFromCase(editing));
    setAdvCfg(advancedConfigFromCase(editing));
    setLoadDirty(false);
    setAdvDirty(false);
  }, [editing, form]);

  function open(c: PerfCase): void {
    setEditing(c);
  }

  // 0134：/?edit=<id> 直达编辑（性能首页「最近用例」与首页定时明细的链接落点）。
  // 只认首次进入：之后用户关掉弹窗不再被 URL 强行重开；同一 id 刷新后不再触发。
  useEffect(() => {
    const id = sp.get("edit");
    if (!id || bootEditRef.current || !pid) return;
    bootEditRef.current = true;
    let alive = true;
    void (async () => {
      try {
        const c = await perfApi.get(id, pid);
        if (alive) setEditing(c);
      } catch { /* client 已 toast；允许后续手动重试 */ if (alive) bootEditRef.current = false; }
    })();
    return () => { alive = false; };
  }, [sp, pid]);

  /** 两个脚部按钮（保存 / 保存并执行）共用的那一条提交路径（F-16 ②）。
   *
   * 参数化而不是复制一份「保存并执行」：先例是 functionalCases.tsx:242 的
   * `submit(mode: "once" | "again" | "library")`（F-1/F-2），台账 F-12 判定 2 的原话是
   * 「布尔只装得下两个，第三个必然要另开一条提交路径 —— 那正是这次要避免的重复」。
   * 两种 exit 发的请求**逐字节相同**，差别只在成功后往哪儿走。
   *
   * 为什么绝不允许「保存并执行」直接 perfApi.run：那样未保存的编辑会被静默丢掉、
   * 跑的是数据库里的旧配置 —— 而弹窗里那几个档位（并发/时长/思考时间）正是用户刚改过的，
   * 这一条是这一功能最坏的实现形状（performanceCases.test.tsx 里那条**断请求先后顺序**的
   * 用例钉的就是它：只断「发过 run」挡不住这个失效形状）。
   *
   * ⚠️ 成功后一定要 `setEditing(null)` 再跑：`runOne` 用的是**闭包里那份 editing**，
   * 而它带的 id 正是这一条（不是列表里同名行）；执行成功它自己 nav 走，所以弹窗不留转圈。
   */
  async function save(exit: "close" | "run" = "close"): Promise<void> {
    // 编辑弹窗只服务既有用例（新建走 PerfCreateTabs，见文件头），所以 editing 恒非空；
    // 「跑哪一条」必须在 save 开头就抓下来：setEditing(null) 之后闭包里那个 state 已清。
    const target = editing;
    let d: Draft;
    try {
      d = await form.validateFields() as Draft;
    } catch { return; }
    let headers: string[][];
    let assertions: PerfAssertion[];
    try {
      headers = parseHeaders(d.headersText);
      assertions = parseAssertions(d.assertionsText);
    } catch (e) {
      message.error(e instanceof Error ? e.message : "字段格式错误");
      return;
    }
    const body = { type: d.bodyType, content: d.bodyContent || null };
    setSaving(true);
    try {
      if (target) {
        // source != request 时**不发**这一键：后端 update 白名单里有它（services.py:494），
        // 发过去就写进列，而执行侧根本不读那一列（:316-318）——存一个没人读的值就是
        // 把"我改过了"演成"生效了"。同口径处理见表单里这一栏只在 request 形态出现。
        // 这一句读 `editing` 而不是开头那份 `target`：两者在这一行恒等（`if (target)` 之内、
        // `setEditing(null)` 之后也还在同一次 render 的闭包里），但
        // performanceCases.ose.contract.test.ts:32 是按**字面文本**钉它的（改一个变量名就红），
        // 那个门不在本任务的改动封闭集里 ⇒ 照原样写，别为了统一变量名去动它。
        const editablePolicy = (editing.source || "request") === "request";
        const payload: PerfCaseUpdateBody = {
          project_id: pid, case_id: target.id, name: d.name, method: d.method, url: d.url,
          headers, body, assertions, concurrency: d.concurrency,
          duration_seconds: d.duration_seconds, ramp_up_seconds: d.ramp_up_seconds,
          think_time_seconds: d.think_time_seconds, timeout_ms: d.timeout_ms,
          ...(editablePolicy ? { on_sample_error: d.on_sample_error } : {}),
          env_id: d.env_id || null, env_id_set: true,
          tags: d.tagsText.split(",").map((t) => t.trim()).filter(Boolean),
          description: d.description || null, description_set: true,
          project_public: d.project_public, version_id: d.version_id || null, version_set: true,
          // 0129：负载/高级配置只在本次弹窗里真改过时才整键替换（三态 *_set 同 env_id_set）。
          ...(loadDirty ? { load_config: loadCfg, load_config_set: true } : {}),
          ...(advDirty ? { advanced_config: advCfg, advanced_config_set: true } : {}),
        };
        await perfApi.update(target.id, payload);
        // 0134：内联定时配置随用例保存一起落地（未开启则不触碰定时任务）。
        const sr = await inlineSchedRef.current?.commit(target.id, d.name);
        if (sr && !sr.ok) message.warning("用例已保存，但定时配置未保存：" + (sr.error ?? "未知原因"));
        else message.success("已保存");
      }
      setEditing(null);
      void reload();
      // 保存失败时上面那个 await 就抛了（client 已 toast），走不到这里 ⇒ 绝不跑旧配置。
      if (exit === "run" && target) void runOne(target);
    } catch { /* client 已 toast */ } finally { setSaving(false); }
  }

  async function runOne(c: PerfCase): Promise<void> {
    setRunningId(c.id);
    try {
      // 异步化（W1）：run 只受理（建 queued 行 + 投递），立即跳报告详情——那页轮询
      // queued/running 到终态并停测。这里不再等压测跑完（旧同步语义会卡住整个点击）。
      const out = await perfApi.run(c.id, { project_id: pid, case_id: c.id });
      message.success("压测已受理，正在执行…");
      nav("/performance-reports/" + out.run_id + "?from=performance-cases");
      void reload();
    } catch { /* client 已 toast */ } finally { setRunningId(null); }
  }

  function removeOne(c: PerfCase): void {
    Modal.confirm({
      title: `回收性能用例「${c.name}」？`,
      content: "软删后可恢复；已产生的执行报告仍可按 run_id 查看。",
      okText: "回收", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        try {
          await perfApi.remove(c.id, { project_id: pid, case_id: c.id });
          message.success("已回收");
          void reload();
        } catch { /* client 已 toast */ }
      },
    });
  }

  async function submitCopy(): Promise<void> {
    if (!copying) return;
    if (!copyName.trim()) { message.warning("副本名称必填"); return; }
    setSaving(true);
    try {
      await perfApi.copy(copying.id, { project_id: pid, case_id: copying.id, name: copyName.trim() });
      message.success("性能用例已复制");
      setCopying(null);
      setCopyName("");
      void reload();
    } catch { /* client 已 toast */ } finally { setSaving(false); }
  }

  async function restoreOne(c: PerfCase): Promise<void> {
    try {
      await perfApi.restore(c.id, { project_id: pid, case_id: c.id });
      message.success("已恢复性能用例");
      void reload();
    } catch { /* client 已 toast */ }
  }

  /** 0129：导出 JMX（GET export-jmx 回 XML 文本载体，落地为 .jmx）。 */
  async function exportJmx(c: PerfCase): Promise<void> {
    setBusyId(c.id);
    try {
      const out = await perfApi.exportJmx(c.id, pid);
      downloadBlob(new Blob([out.content], { type: out.media_type }), out.filename);
      message.success("已导出 " + out.filename);
    } catch { /* client 已 toast */ } finally { setBusyId(null); }
  }

  /** 0129：同步来源场景（只对 source=scenario 且有来源场景 id 的用例给出入口）。 */
  function syncScenario(c: PerfCase): void {
    Modal.confirm({
      title: `同步来源场景到「${c.name}」？`,
      content: "会用源场景最新的 HTTP 请求步骤替换本用例的采样器快照；线程组压力参数保留当前配置。",
      okText: "同步", cancelText: "取消",
      onOk: async () => {
        try {
          await perfApi.syncScenario(c.id, { project_id: pid, case_id: c.id });
          message.success("已同步来源场景");
          void reload();
        } catch { /* client 已 toast */ }
      },
    });
  }

  /** 0129：行拖拽排序（仅当前页即全量时启用；落库失败回滚重拉）。 */
  function dropRow(targetId: string): void {
    const from = dragId;
    setDragId(null);
    if (!from || from === targetId || reordering) return;
    const fromIdx = items.findIndex((r) => r.id === from);
    const toIdx = items.findIndex((r) => r.id === targetId);
    if (fromIdx < 0 || toIdx < 0) return;
    const next = [...items];
    const [moved] = next.splice(fromIdx, 1);
    next.splice(toIdx, 0, moved);
    setRows(next);
    void (async () => {
      setReordering(true);
      try {
        await perfApi.reorderCases({ project_id: pid, ids: next.map((r) => r.id) });
        message.success("顺序已保存");
      } catch {
        // client 已 toast；恢复服务端顺序（不保留乐观更新）。
        void reload();
      } finally { setReordering(false); }
    })();
  }

  /** 批量回收：后端只有单行 POST /performance-cases/{id}/delete，逐条串行发并逐条记账
   *  （见 shared/batchRun.ts）；一条失败不停下整批，但结果里必须说清是哪几条。 */
  function batchRemove(): void {
    const targets = items.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    Modal.confirm({
      centered: true,
      title: `回收选中的 ${targets.length} 条性能用例？`,
      content: "软删后可恢复；已产生的执行报告仍可按 run_id 查看。",
      okText: "回收", cancelText: "取消", okButtonProps: { danger: true },
      onOk: async () => {
        setBatchBusy(true);
        try {
          const res = await runEach(targets,
            (c) => perfApi.remove(c.id, { project_id: pid, case_id: c.id }).then(() => undefined),
            (c) => c.id, (c) => c.name);
          announceBatch(res, "已回收");
          sel.clear();
          await reload();
        } finally { setBatchBusy(false); }
      },
    });
  }

  /** 批量恢复（回收站视图）：走行级同一条 POST /restore；恢复不是破坏动作，不再二次确认。 */
  async function batchRestore(): Promise<void> {
    const targets = items.filter((r) => sel.selected.includes(r.id));
    if (!targets.length) return;
    setBatchBusy(true);
    try {
      const res = await runEach(targets,
        (c) => perfApi.restore(c.id, { project_id: pid, case_id: c.id }).then(() => undefined),
        (c) => c.id, (c) => c.name);
      announceBatch(res, "已恢复");
      sel.clear();
      await reload();
    } finally { setBatchBusy(false); }
  }

  // D601：关注/取关（后端 perf_case_follow / perf_case_unfollow，幂等）。回执带操作后的
  // 真实状态，本页只把行上的 followed 改成后端答的那一位（不本地 +1/-1 冒充计数——
  // follower_count 列表行本来就不带，总数只在详情回答）。同 plans.tsx toggleFollow 口径。
  async function toggleFollow(row: PerfCase): Promise<void> {
    setBusyId(row.id);
    try {
      const out = row.followed
        ? await perfApi.unfollow(row.id, { project_id: pid, case_id: row.id })
        : await perfApi.follow(row.id, { project_id: pid, case_id: row.id });
      setRows((prev) => prev.map((r) => (r.id === row.id ? { ...r, followed: out.following } : r)));
      message.success(out.following ? "已关注" : "已取消关注");
    } catch { /* toast 已在 client 弹 */ } finally { setBusyId(null); }
  }

  // F-14：列数组按**可见列**现算（同 api.tsx / uiCases.tsx 的做法）：先套窄屏收列、
  // 再套用户偏好，最后按可见列算列宽保底。列对象的 title/dataIndex 一字未改
  // （⇒ 表头文案与 CSV 表头逐字不变，那是冻结口径）。
  // 0129：拖拽排序开关——只有当前页即全量（total === 当前行数）且无筛选/回收站/重排中时允许。
  // 多页时拖动只改当前页会与后端 1..N 重编号冲突（会把第 2 页顶到最前），所以宁可不给。
  const reorderEnabled = !recycled && canUpdate && !saving && !reordering && total !== null
    && items.length > 1 && items.length === total && !hasFilter && !failed;
  const allCols: NonNullable<AdminTableProps<PerfCase>["columns"]> = [
    // D717：MS 列表首列「ID」。我方 id 是 UUID，整条画会把这一列撑到 200+；画前 8 位 +
    // Tooltip 完整值——够当交叉引用，又不吃预算（照 api.tsx:1548-1554 的同款口径）。
    { title: "ID", key: "id", width: 96,
      render: (_: unknown, r: PerfCase) => (
        <Tooltip title={r.id}>
          <Typography.Text className="tp-text-sm" style={{ fontFamily: "monospace" }}
            data-testid={"perf-id-" + r.id}>{r.id.slice(0, 8)}</Typography.Text>
        </Tooltip>
      ) },
    {
      title: "名称", dataIndex: "name", key: "name",
      render: (v: string, r: PerfCase) => (narrowLayout ? (
        // D1173：≤1200（1024 展开态名称列仅 188px）改双行单行省略：主行名称、副行 method+url，
        // 揭示完整 URL 交给 title；环境 Tag 与关注星保留在右侧真实可见/可点。行高 159 → 52。
        <div style={{ display: "flex", alignItems: "center", gap: 4, minWidth: 0 }}>
          {reorderEnabled && (
            <span title="拖拽行可排序" aria-label={"拖拽排序 " + r.name}
              data-testid={"perf-drag-" + r.id}
              style={{ cursor: "grab", color: tpv.text[3], userSelect: "none" }}>⠿</span>
          )}
          {/* width:0 + flex:1：表格是 table-layout:auto，flex:1 的 min-content（不换行的 CellMain
              文本）会把名称列撑到 433，反倒把 ID/更新时间压到 36（实测 1024 展开态 rowH 294）。
              width:0 把 min-content 贡献归零、再由 flex-grow 吃掉实际余量（同表功能用例页
              flex:1 的写法在 fixed 布局下才成立，这里不能用）。 */}
          <div style={{ minWidth: 0, flex: 1, width: 0 }}>
            <CellMain title={v} sub={`${r.method} ${r.url}`}
              main={<Typography.Text strong>{v}</Typography.Text>} />
          </div>
          {canUpdate && (
            <Button type="text" size="small" disabled={busyId === r.id}
              data-testid={"perf-follow-" + r.id} data-followed={String(!!r.followed)}
              aria-label={r.followed ? "取消关注" : "关注"} title={r.followed ? "取消关注" : "关注"}
              onClick={(e) => { e.stopPropagation(); void toggleFollow(r); }}
              icon={<StarOutlined
                fill={r.followed ? "currentColor" : "none"}
                style={{ color: r.followed ? tpv.func.warning : tpv.text[3] }} />} />
          )}
          <Tag color={r.env_name ? "blue" : "default"} data-testid={"perf-env-" + r.id}>
            {r.env_name ?? "未配环境"}
          </Tag>
        </div>
      ) : (
        <Space size={4} wrap>
          {reorderEnabled && (
            <span title="拖拽行可排序" aria-label={"拖拽排序 " + r.name}
              data-testid={"perf-drag-" + r.id}
              style={{ cursor: "grab", color: tpv.text[3], userSelect: "none" }}>⠿</span>
          )}
          {/* D601：关注星（同 plans.tsx:767-777 口径）。关注是写副作用
              （performance:case:update），缺位不渲染——无权限的按钮不渲染，不是置灰。
              followed 来自列表行的现查结果（perf_case_list 批量 IN 查询），不在前端存第二份。 */}
          {canUpdate && (
            <Button type="text" size="small" disabled={busyId === r.id}
              data-testid={"perf-follow-" + r.id} data-followed={String(!!r.followed)}
              aria-label={r.followed ? "取消关注" : "关注"} title={r.followed ? "取消关注" : "关注"}
              onClick={(e) => { e.stopPropagation(); void toggleFollow(r); }}
              icon={<StarOutlined
                fill={r.followed ? "currentColor" : "none"}
                style={{ color: r.followed ? tpv.func.warning : tpv.text[3] }} />} />
          )}
          <Typography.Text strong>{v}</Typography.Text>
          <Typography.Text type="secondary" className="tp-text-sm">{r.method} {r.url}</Typography.Text>
          {/* 环境必须在这里可见：行内「运行」用的就是这条用例自己保存的 env_id，
              列表不显示它等于让用户盲跑（执行链已真正消费该环境，见 services._resolve_perf_env）。 */}
          <Tag color={r.env_name ? "blue" : "default"} data-testid={"perf-env-" + r.id}>
            {r.env_name ?? "未配环境"}
          </Tag>
        </Space>
      )),
    },
    // width 96 是**这次新加的**（原先这列没写 width，于是和名称列争同一份盈余 ⇒ w1024
    //   两列各 36px 竖排）。96 的依据：同域列表同一列取 88–96（api.tsx:1284 的 88、
    //   defects.tsx:993 的 96、runs.tsx:333 的 88、plans.tsx:794 的 96），而本页只画
    //   「正常 / 已回收」两个短词，取上界 96 不裁字。
    // D717：MS 9 列里的「状态」是执行结果（见下面 result 列），这一轴（normal/recycled）
    //   改叫「启用状态」并默认收起（清单里同步 defaultHidden）。
    { title: "启用状态", dataIndex: "status", key: "status", width: 96, defaultHidden: true,
      render: (v: string) => <Tag color={v === "normal" ? "success" : "default"}>{v === "normal" ? "正常" : "已回收"}</Tag> },
    { title: "并发", dataIndex: "concurrency", key: "concurrency", width: 80 },
    // defaultHidden 与清单里那条**逐字同一件事**：`applyColumnPrefs(cols, null)`（没设过
    // 偏好时）读的是**列对象上**这个标记，不是清单（`shared/listFilters.ts:298-300`），
    // 所以只在清单里标一下等于没标 —— uiCases.tsx:755 / adbCases.tsx:502 也是两边都写。
    { title: "持续时间", dataIndex: "duration_seconds", key: "duration", width: 100, defaultHidden: true,
      render: (v: number) => `${v} 秒`,
    },
    // 同上：默认收起，且**列名不改**成「负责人」（D4：读 created_by_name，创建人 ≠ 负责人）。
    { title: "创建人", dataIndex: "created_by_name", key: "creator", width: 110, defaultHidden: true,
      render: (v: string | null) => v || "—",
    },
    // D717：MS 9 列里的「创建时间」。后端 PerfCaseOut 目前没回 created_at（schemas.py:339-378
    //   只有 updated_at；模型上有 created_at）——按可选字段读，取不到画 NO_DATA 哨兵，
    //   不拿 updated_at 顶替（两种时刻是两件事）。已作为 NEEDS SHARED 上报：后端 PerfCaseOut
    //   需补 created_at（services._case_out）。
    { title: "创建时间", key: "created_at", width: 160,
      render: (_: unknown, r: PerfCase) =>
        fmtTime((r as PerfCase & { created_at?: string | null }).created_at, { seconds: false }) ?? NO_DATA },
    // 模板默认 defaultHidden（计划 F-14 的统一策略），本站**显式豁免**：改前这列恒可见，
    //   顺手收掉它就是动了 C-3 没点名的列。宽度 160 保留本站原值（D8 记的四档之一）。
    //   精度跟着模板收成「到分钟」：原先这里写 fmtTime(v) 不带选项 ⇒ 画到秒，是 D8 记的
    //   「精度两档」里唯一的异类（另四站都到分钟）。这是本次**唯一一处刻意的可见行为变化**，
    //   方向与 F-14「同义列同换算」一致；160px 那一格连秒位一起挤也是实测的痛处。
    assetUpdatedColumn<PerfCase>({ get: (r) => r.updated_at, width: 160, defaultHidden: false }),
    {
      // F-16「报告数」。width 88 的依据（同族取数，不许凭空发明）：全站「一个计数」这一族列
      //   的实测取值区间是 76–96 —— 接口页「用例数」76（api.tsx:1317）、缺陷页「用例数」80
      //   （defects.tsx:1022）、Mock「规则数」80（mock.tsx:298）、项目「成员数」88
      //   （projects.tsx:274）、公共库「条目数」90（publicCases.tsx:399）。88 是这一族里
      //   **已经出现过**的那一档（成员数那一列同为三字表头 + 数字），照抄它，不另起一个数。
      // 三态渲染（口径与后端 schemas.PerfCaseOut.run_count 的注释逐字对齐）：
      //   null/undefined ⇒ NO_DATA（这一份读面没算它：缺 performance:report:read，
      //     或调用方不是列表端点）；
      //   0 ⇒ 画 0（查过且确实零份 —— 那是个真答案，不许画成「没取到」）；
      //   >0 ⇒ 画数字。
      //   走 numfmt.fmtCount 而不是就地 `?? NO_DATA`：它就是 D420 为「计数（条/个/N）」
      //   这一族立的三态真源（null/NaN ⇒ NO_DATA、真 0 ⇒ "0"、正数 ⇒ 十进制字面量），
      //   同族先例见 projects.tsx:275 的「成员数」。把「没取到」与「真 0」用同一个兜底是
      //   numfmt.ts 文件头点名的旧谎。
      //   符号一律走真源、不手敲字符 —— numfmt.ts:22 那个 NO_DATA 是**半角连字符**，
      //   而本页「创建人」列的兜底是手敲的全角「—」（`render: (v) => v || "—"` 那一行，
      //   存量一处，不在本次范围：简报的改动封闭集里没有它，且它是 C-3 冻结过的列）。
      //   同一个「没取到」在一页里出现两种符号就是两套口径，所以新代码一律从 numfmt 导入，
      //   不再各页自定（D420 立这条的原文）。
      // 不给 align：本页另两列数字（并发 80 / 持续时间 100）都不对齐，右对齐会让这一列
      //   成为全页唯一一根右靠齐的数字（projects.tsx 那一份右对齐是**它自己页**的口径，
      //   defects.tsx:1022 同族列又是居中 —— 全站本来没有统一数，仿谁都不算依据）。
      // 纯文本、**不做成链接**：报告列表页 performanceReports.tsx 今天不读任何 URL 查询参数
      //   （整页无 useSearchParams，只有本地 state），要做成「点数字跳到该用例的报告列表」
      //   得先给那一页接 `case_id` 入口（api 层 perfApi.runs 早就支持这个过滤位），
      //   那是另一条车道的文件 + 要过 navTargets 门。已作为残留上报 leader。
      // dataIndex 必须写：批量「导出所选」把 allCols 整份交给 `exportRowsCsv`（:712），
      //   而它只认有 dataIndex 的列（shared/batchRun.ts:60 过滤掉纯 key 列）——不写的话
      //   表上看得见这一列、导出文件里压根没有这一列（导出走的是列定义而不是勾选偏好，
      //   所以这一列在导出里恒在，恒在的前提就是它有 dataIndex）。null 在 CSV 里是空格
      //   （cellText 对 null 出 ""，:45）、0 是 "0"，与屏上的 NO_DATA / 0 同一句话两种载体。
      title: "报告", key: "runs", dataIndex: "run_count", width: 88, defaultHidden: true,
      // 带行锚点 testid 而不是让测试去 body 里数裸数字：本页同时画并发数、持续时间、
      // 创建人等一串数字，`getAllByText("3")` 抓到的可能是并发那一格（假绿），
      // 口径同上面名称列的 perf-env-{id}、publicCases.tsx:400 的 pc-count-{id}。
      render: (_: unknown, r: PerfCase) => (
        <span data-testid={"perf-runs-" + r.id}
          title="查看该用例的性能报告"
          style={{ cursor: "pointer", color: tpv.func.processing }}
          onClick={() => nav("/performance-reports?case_id=" + encodeURIComponent(r.id))}>
          {fmtCount(r.run_count)}
        </span>
      ),
    },
    // 0129：版本列（所属版本名快照；列为空画全角「—」，与创建人列同一兜底）。
    // 默认收起（同时进 PERF_COL_CHOICES 与窄屏 filter，口径一致由 product.contract 门对账）。
    {
      title: "版本", key: "version", dataIndex: "version_name", width: 100, defaultHidden: true,
      render: (v: string | null | undefined) => v || "—",
    },
    {
      title: "状态", key: "result", width: 120,
      render: (_: unknown, r: PerfCase) => {
        if (!r.last_run_id || !r.last_run_status) return <Typography.Text type="secondary">未运行</Typography.Text>;
        const m = RESULT_META[r.last_run_status] ?? { color: "default", label: r.last_run_status };
        return <Tag color={m.color} style={{ cursor: "pointer" }}
          onClick={() => nav("/performance-reports/" + r.last_run_id + "?from=performance-cases")}>{m.label}</Tag>;
      },
    },
    {
      // 2026-12-20：对位 MeterSphere 性能用例列表操作列（operator-width="150px"）——
      // 行内圆形图标：运行（蓝，:run）/编辑（:update）/复制（:create）/删除（:delete）；
      // 低频项（查看引用/版本历史/导出 JMX/同步场景/定时任务）留在 ⋯ 菜单。
      // 回收站行只有恢复圆形（本页无彻底删除后端入口）；缺位按权限**不渲染**。
      title: "操作", key: "ops", width: 150, fixed: "right",
      render: (_: unknown, r: PerfCase) => {
        if (recycled) {
          const restoreOps: RowOperatorItem[] = canUpdate ? [{
            key: "restore", label: "恢复", icon: <UndoOutlined />, tone: "primary" as const,
            testId: "perf-restore-" + r.id, onClick: () => void restoreOne(r),
          }] : [];
          return <RowActions testId="perf-row-actions" operators={restoreOps} />;
        }
        const ops: RowOperatorItem[] = [
          ...(canRun ? [{
            key: "run", label: runningId === r.id ? "运行中…" : "运行",
            icon: <PlayCircleOutlined />, tone: "info" as const,
            disabled: runningId === r.id,
            testId: "perf-run-" + r.id, onClick: () => void runOne(r),
          }] : []),
          ...(canUpdate ? [{
            key: "edit", label: "编辑", icon: <EditOutlined />, tone: "primary" as const,
            testId: "perf-edit-" + r.id, onClick: () => open(r),
          }] : []),
          ...(canCreate ? [{
            key: "copy", label: "复制", icon: <CopyOutlined />, tone: "primary" as const,
            testId: "perf-copy-" + r.id,
            onClick: () => { setCopying(r); setCopyName(r.name + " - 副本"); },
          }] : []),
          ...(canDelete ? [{
            key: "del", label: "删除", icon: <DeleteOutlined />, tone: "danger" as const,
            testId: "perf-del-" + r.id, onClick: () => removeOne(r),
          }] : []),
        ];
        return <RowActions testId="perf-row-actions" operators={ops}
          items={[
            // F-10「查看引用」是读面动作；回收站那一分支不挂 ⋯。
            { key: "refs", label: "查看引用", testId: "perf-row-refs-" + r.id, onClick: () => setRefsRow(r) },
            // 0129：版本与变更历史（读面；无写权也能看历史与差异）。
            { key: "history", label: "版本历史", testId: "perf-history-" + r.id,
              onClick: () => setHistoryRow(r) },
            // 0129：导出 JMX（读 permission performance:case:read，与页面门槛同）。
            { key: "jmx", label: "导出 JMX", testId: "perf-export-jmx-" + r.id,
              onClick: () => void exportJmx(r) },
            ...(canUpdate && (r.source || "request") === "scenario" && r.source_scenario_id ? [{
              key: "sync", label: "同步场景", testId: "perf-sync-scenario-" + r.id,
              onClick: () => syncScenario(r),
            }] : []),
            // D598：定时任务入口。权限位跟 schedule:task:create（后端 @service 同尺）；
            // 缺位不渲染（不是置灰）。点击只开抽屉，不落库——保存口径与定时任务页一致。
            ...(can(perms, "schedule:task:create") ? [{
              key: "schedule", label: "定时任务", testId: "perf-schedule-" + r.id,
              onClick: () => setScheduleRow(r),
            }] : []),
          ]} />;
      },
    },
  ];
  // 窄档收列（F-14 第 3 项）。先收清单里 defaultHidden 那五条（持续时间、创建人、报告、版本、
  // 启用状态）；D812 起按 uiCases 的 ⊇ 先例（product.contract.test.ts 的 NARROW_SUPERSET）
  // 再额外收创建时间（≤1439）与并发（≤1200）。product.contract.test.ts 的 NARROW_PAIRS 读源
  // 文件文本对账「窄屏收 ⊇ 桌面 defaultHidden」（jsdom 的 matchMedia 桩恒 false ⇒ 窄档在任何
  // 渲染断言里都看不见），漏收或收错 key 必红。本站原先窄屏一列不收（9 列硬塞）。
  const shownCols = narrowCols
    ? allCols.filter((c) => c.key !== "duration" && c.key !== "creator" && c.key !== "runs" && c.key !== "version" && c.key !== "status"
      && c.key !== "created_at" && (!narrowLayout || c.key !== "concurrency"))
    : allCols;
  // D812：≤1439 再收「创建时间」160（D788 uiCases 先例：窄屏只许比桌面 defaultHidden 多收，
  // 不可漏收）；≤1200 再收「并发」80。真浏览器两态实测（web/.tmp/lead-perf-threshold.mjs）：
  //   桌面全列 = 1018（ID96+创建时间160+并发80+更新时间160+状态120+操作150+勾选72+名称地板180）。
  //   1152 折叠 1064 ✓ / 1152 展开 958 差 60 ⇒ 收掉创建时间后 858 ✓；
  //   1024 折叠 936 差 82 / 1024 展开 830 差 188 ⇒ 收掉创建时间后 858（折叠）✓、展开仍差 28 ⇒
  //   ≤1200 再收并发 80 后 778 ⇒ 两态都零溢出（1024 折叠 936、展开 830）。
  // 无偏好（首次访问）时 applyColumnPrefs 只看列对象 defaultHidden：这里把「并发」仅在
  // ≤1200 从列集里删掉，不会影响用户的显式列偏好（键不在 shown 里就自然不画）。
  const columns = applyColumnPrefs(shownCols, colPref);
  // 表宽算术（`ui/AdminTable.tsx:65-70`：≥3 列写数字 width 且合计 ≥800 才自动给保底）：
  // D717：列集加了 ID(96) + 创建时间(160)，并把「状态」(96) 改成默认收起的启用状态。
  //   默认视图定宽 = ID96 + 创建时间160 + 并发80 + 更新时间160 + 状态(result)120 + 操作150
  //   = **766**；再加勾选列 72（`useRowSelect`：本页无跨页全选 fetchAllIds ⇒ 72 不是 88）
  //   + 名称地板 180 = **1018**。
  //   实测容器：w1440 = 1188（不溢出）、w1280 = 1028（不溢出，差 10）、w1024 = 772
  //   ⇒ w1024 下溢出 1018 − 772 = **246**（D717 加列前同一档就溢 32）。
  //   这是 D717 列集的硬后果：MS 9 列（含勾选 8 根 + 操作）在 1024 容器里装不下，
  //   取舍仍是「出横向滚动条」而不是「名称压成一条缝」——竖排是信息不可读，滚动可恢复。
  //   要零溢出得砍列或压 ops 宽（150 是 MS operator-width，product.contract 门钉死），
  //   不在 D717 授权内，作为 NEEDS SHARED 上报。
  //   全列（含 5 根 defaultHidden）定宽 = 766 + 96(status) + 100(duration) + 110(creator)
  //   + 88(runs) + 100(version) = 1260；name 吃余量（`columnsScrollX` 只算数值型 width）。
  // 保底取数：`columnsScrollX` 可见定宽和 + SELECT_COL_WIDTH 72 + PERF_NAME_FLOOR 180。
  const perfMinWidth = columnsScrollX(columns, SELECT_COL_WIDTH, PERF_NAME_FLOOR);

  if (!canRead) {
    const err = new ApiErr("insufficient_permission", "缺少权限：performance:case:read", 403,
      { perm: "performance:case:read" });
    return <PermEmpty error={err} projectName={project?.name ?? "当前项目"} context="性能用例列表" />;
  }

  return (
    /* 版式与接口管理页统一（2026-11-26）：一张面板卡 = 工具栏 + 表 + 卡底页码。
       此前工具栏是一组右对齐的裸按钮浮在页面底色上，表卡里又冒出 ProTable 自带的
       刷新/密度/设置三枚图标（options.setting）——同一条「版本/新建/刷新」被画了两遍。 */
    <div className="tp-fill tp-fill-body" data-testid="perf-workbench">
      {/* D1095：编辑是整页态，列表让位（同一时刻只画一块；关掉编辑回来列表仍在原处）。 */}
      {editing === null && (
      <ListPanel toolbar={(<>
      {failed && <Alert type="error" showIcon style={{ marginBottom: 12 }}
        message={error ?? FAILURE_TEXT} />}
      {/* 批量入口（2026-12-11 收进行首竖排 ⋮ 的菜单）：正常视图 [批量回收]
          （performance:case:delete），回收站 [批量恢复]（performance:case:update）；
          两位都没有的人只看到「导出所选」——勾选列照常出现，但不摆一颗点了就 403 的假按钮。 */}
      {/* 一条线口径（同接口页 / ListToolbar 内部）：左 = 影响「看到什么」（版本 + 回收站
          视图轴），右 = 动作且只有一个 primary 恒最右；次要动作只留图标 + Tooltip + aria-label。 */}
      <FilterBar actions={(
        <>
          {/* C-3②：列设置把手（本站原先没有）。testid 沿用 ListToolbar 那一份
              （lt-cols / lt-col-panel），因为它就是同一个组件，不是本站第二套把手。 */}
          <ColumnSettingsPopover allColumns={PERF_COL_CHOICES} pref={colPref} onChange={setColPref} />
          <Tooltip title="刷新"><Button icon={<ReloadOutlined />} aria-label="刷新"
            data-testid="perf-reload" onClick={() => void reload()} /></Tooltip>
          <Tooltip title="性能报告"><Button icon={<ChartOutlined />} aria-label="性能报告"
            data-testid="perf-open-reports" onClick={() => nav("/performance-reports")} /></Tooltip>
          {!recycled && canCreate && <Button type="primary" icon={<PlusOutlined />} data-testid="perf-new"
            onClick={() => setCreateOpen(true)}>创建测试</Button>}
        </>
      )}>
        <Input.Search data-testid="perf-search" allowClear style={{ width: 220 }}
          placeholder="根据名称搜索" value={kwDraft}
          onChange={(e) => {
            setKwDraft(e.target.value);
            // 清空即撤条件（不要求再按一次 Enter）：框空了列表还在筛，是最典型的假控件
            if (e.target.value === "" && kw) setKw("");
          }}
          onSearch={(v) => setKw(v.trim())} />
        {versionOpts.length > 0 && (
          <Select allowClear data-testid="perf-version-filter" style={{ width: 150 }}
            placeholder="版本" value={versionFilter}
            options={versionOpts.map((v) => ({
              value: v.id, label: v.name + (v.latest ? "（最新）" : ""),
            }))}
            onChange={(v) => setGvVersion(v ?? null)} />
        )}
        {/* ── D600：创建人 / 更新时间区间 / 环境三个新筛选轴（台账 gap-E :71）。
            形状照报告页 performanceReports.tsx 的对应控件（creator Select :579-584、
            日期 Input :592-598），保持两页口径一致。allowClear：清掉即撤条件。
            创建人候选来自成员表（三态见 members state）；拉挂时候选为空但控件还在，
            不假称「这个人不存在」。环境候选来自 /envs（envOpts）。 */}
        <Select allowClear showSearch optionFilterProp="label" data-testid="perf-creator-filter"
          style={{ width: 150 }} placeholder="创建人" value={creator}
          listHeight={256}
          options={members.state === "ready"
            ? Object.entries(members.names).map(([id, name]) => ({ value: id, label: name }))
            : []}
          onChange={(v) => setCreator(v ?? undefined)} />
        <Space size={4}>
          <Input type="date" aria-label="开始日期" data-testid="perf-since-filter"
            style={{ width: 140 }} value={since} onChange={(e) => setSince(e.target.value)} />
          <Typography.Text>至</Typography.Text>
          <Input type="date" aria-label="结束日期" data-testid="perf-until-filter"
            style={{ width: 140 }} value={until} onChange={(e) => setUntil(e.target.value)} />
        </Space>
        {envOpts.length > 0 && (
          <Select allowClear data-testid="perf-env-filter" style={{ width: 140 }}
            placeholder="环境" value={envFilter}
            options={envOpts.map((e) => ({ value: e.id, label: e.name }))}
            onChange={(v) => setEnvFilter(v ?? undefined)} />
        )}
        <Space size={6}>
          <Switch data-testid="perf-recycled-switch" checked={recycled} onChange={setRecycled} />
          <Typography.Text>回收站</Typography.Text>
        </Space>
      </FilterBar>
      </>)}>
      <AdminTable<PerfCase> rowKey="id" loading={loading} dataSource={items}
        columns={columns}
        // F-14：显式列宽保底（先例：McpTab.tsx:416 的 980 / adbDiscover.tsx:262 的 1001）。
        // 不传时本站定宽合计最多 762 < 800 ⇒ AdminTable 的自动保底从未生效，这正是 w1024
        // 实测名称列 36px 的直接原因（算术见 perfMinWidth 旁）。
        tableMinWidth={perfMinWidth}
        batchMenu={rowSelBatch(sel.bulk, (recycled ? canUpdate : canDelete)
          ? (recycled
            ? [{ key: "restore", label: "批量恢复", testId: "perf-case-batch-restore", onClick: () => void batchRestore() }]
            : [{ key: "remove", label: "批量回收", danger: true, testId: "perf-case-batch-remove", onClick: batchRemove }])
          : [{
            key: "export", label: "导出所选", testId: "perf-case-batch-export",
            // 导出一律按**全部列**（allCols），不按可见列：C-3② 之后「持续时间/创建人」
            // 默认收起，若按可见列导，用户的导出文件会**悄悄少两列** —— 列设置管的是屏幕，
            // 不该管数据。表头由 title/dataIndex 生成，两者逐字未动（冻结口径）。
            // 类型：allCols 是 AdminTable 的列形状（antd 列 + 一个可选的 defaultHidden），
            // 比 exportRowsCsv 要的 ColumnsType 只多那个键，断言是收窄、不是撒谎。
            onClick: () => exportRowsCsv(items.filter((r) => sel.selected.includes(r.id)),
              allCols as unknown as Parameters<typeof exportRowsCsv<PerfCase>>[1], "性能用例"),
          }], "perf-case-batch-bar", batchBusy)}
        rowSelection={sel.rowSelection}
        onRow={(r) => ({
          "data-testid": "perf-row",
          // 0129：可排序时整行可拖（HTML5 DnD，不引入新依赖）；不可排序时逐字仍是旧属性。
          ...(reorderEnabled ? {
            draggable: true,
            onDragStart: () => setDragId(r.id),
            onDragOver: (e: React.DragEvent<HTMLTableRowElement>) => { e.preventDefault(); },
            onDrop: (e: React.DragEvent<HTMLTableRowElement>) => { e.preventDefault(); dropRow(r.id); },
            onDragEnd: () => setDragId(null),
          } : {}),
        } as React.HTMLAttributes<HTMLTableRowElement>)}
        locale={{ emptyText: (
          <div data-testid="perf-empty">
            {/* 四种空态里这一页有四种要说：取数失败 / 库里明明有条数但这一页没取回 /
                筛选空手 / 真的还没建过。
                拿「还没有性能用例」盖住搜索结果为空，等于让用户再建一条；
                盖住「第 3 页越过了末尾」同理 —— 页脚那句「共 40 条」会当场反驳它。
                D417（规范 §8）：空态自带主行动——被筛空给「清除筛选」，真没建过给
                「新建用例」（复用工具栏那枚的同一个 setCreateOpen(true)，不另造第二条创建路径）。
                「清除筛选」不看新建权限：把自己筛空的人未必有建权，摘条件是读动作。 */}
            <EmptyState compact
              variant={failed ? "error" : beyondEnd ? "filtered"
                : recycled || hasFilter ? "filtered" : "first"}
              title={failed ? "列表没取到"
                : beyondEnd ? `共 ${total} 条，但这一页没有取回任何一行`
                : recycled ? "回收站是空的"
                : hasFilter ? "当前筛选下没有性能用例"
                : canCreate ? "还没有性能用例"
                : "还没有性能用例"}
              desc={failed ? "以上方的失败提示为准。" : undefined}
              primary={failed ? <Button size="small" onClick={() => void reload()}>重试</Button>
                : beyondEnd ? <Button size="small" data-testid="perf-empty-reload"
                    onClick={() => void reload()}>刷新</Button>
                  : recycled ? undefined
                  : hasFilter ? (
                    <Button size="small" data-testid="perf-empty-clear"
                      onClick={() => { setKwDraft(""); setKw(""); clearFilters(); }}>清除筛选</Button>
                  ) : canCreate ? (
                    <Button size="small" type="primary" icon={<PlusOutlined />}
                      data-testid="perf-new-empty" onClick={() => setCreateOpen(true)}>新建用例</Button>
                  ) : undefined} />
          </div>
        ) }}
        // P0-3：页码住进卡底（业主点名：卡有边有角，小字却散在卡外的页面底色上），
        // 形状照抄 reports.tsx:518-528 —— 本页脚注无小字，所以是单子的居中版而不是三列 grid。
        // `total === null` 时连壳一起撤：ListPager 自己不渲染（假「共 0 条」禁令），
        // 留着 div 就只剩一条没有内容的卡底分隔线。
        cardFooter={total === null ? undefined : (
          <div className="tp-cardfoot--center">
            <ListPager current={current} pageSize={pageSize} total={total}
              onPage={setCurrent}
              // 换档位必回第 1 页由**页面**负责（listPagination.tsx 注释③ + :66「第几页才算数
              // 是页面的业务，不是控件的算术」）；口径同 caseReviews.tsx:630。
              onPageSize={(s) => { setPageSize(s); setCurrent(1); }} />
          </div>
        )}
      />
      </ListPanel>
      )}

      {/* D1095：编辑由弹窗改整页态（对齐 MeterSphere 的性能用例编辑页）——列表让位，
          顶部一条操作条（标题 + 取消/保存/保存并执行），下面四页签吃满整页剩余高度。 */}
      {editing !== null && (
        <div className="tp-editor-page" data-testid="perf-editor-page">
          {/* F-16 ②「保存并执行」：三枚按钮仍平铺在 .tp-shell-footer 里（主按钮最右），
              沿用弹窗时代的右对齐语言；saving 与 runningId 两股 in-flight 全部手工接到
              按钮上（下面 loading/disabled 两处），否则保存途中还能再点一次 = 两次 PATCH。
              三枚的 loading 都吃同一个 saving：照 functionalCases.tsx:340-361 那条先例
              （三条出口共用同一条提交路径，也共用同一个 busy），不区分「是按下哪一枚开始在转」
              ——那是多一个 state 换一点装饰，还会让两条路径的忙碌形状不一致。 */}
          <div className="tp-editor-page__bar">
            <span className="tp-shell-title">编辑性能用例</span>
            <div className="tp-shell-footer" data-testid="perf-editor-actions">
              <Button data-testid="perf-cancel" onClick={() => setEditing(null)}>取消</Button>
              <Button data-testid="perf-save" loading={saving} disabled={runningId !== null}
                onClick={() => void save("close")}>保存</Button>
              {/* 缺 performance:case:run 时整枚不进 DOM —— 本仓口径：无权限的入口不渲染，
                  不置灰（置灰是一扇按不动的门，用户只能猜为什么）。行首那个「运行」同一把尺
                  （见上面 allCols 的 ops 列 canRun ? ... : undefined）。 */}
              {canRun && (
                <Button type="primary" data-testid="perf-save-run" loading={saving}
                  disabled={runningId !== null} onClick={() => void save("run")}>
                  保存并执行
                </Button>
              )}
            </div>
          </div>
          <div className="tp-fill-body tp-perf-editor__body">
        <Tabs activeKey={editTab} onChange={setEditTab} data-testid="perf-edit-tabs"
          items={[
            {
              key: "basic", label: "基本配置", forceRender: true,
              children: (
        <Form form={form} layout="vertical" initialValues={toDraft(null)}>
          <Form.Item label="名称" name="name" rules={[{ required: true, message: "请输入名称" }]}>
            <Input data-testid="perf-form-name" maxLength={200} placeholder="如：首页压测" />
          </Form.Item>
          <Space size={12} style={{ display: "flex" }}>
            <Form.Item label="方法" name="method" rules={[{ required: true }]}>
              <Select data-testid="perf-form-method" style={{ width: 120 }}
                options={METHODS.map((m) => ({ label: m, value: m }))} />
            </Form.Item>
            <Form.Item label="URL" name="url" rules={[{ required: true, message: "请输入 URL" }]} style={{ flex: 1 }}>
              <Input data-testid="perf-form-url" placeholder="http://host/path" />
            </Form.Item>
          </Space>
          <Form.Item label="请求头（每行 Key: Value）" name="headersText">
            <Input.TextArea data-testid="perf-form-headers" rows={2} placeholder={"Content-Type: application/json"} />
          </Form.Item>
          <Space size={12} style={{ display: "flex" }}>
            <Form.Item label="请求体类型" name="bodyType">
              <Select data-testid="perf-form-body-type" style={{ width: 140 }}
                options={["none", "json", "text", "form"].map((t) => ({ label: t, value: t }))} />
            </Form.Item>
            <Form.Item label="请求体内容" name="bodyContent" style={{ flex: 1 }}>
              <Input.TextArea data-testid="perf-form-body-content" rows={2} placeholder='{"a":1}' />
            </Form.Item>
          </Space>
          <Form.Item label='断言（JSON 数组，如 [{"type":"status_code","expected":200}]）' name="assertionsText">
            <Input.TextArea data-testid="perf-form-assertions" rows={3} />
          </Form.Item>
          <Space size={12} wrap>
            <Form.Item label="并发数（1-200）" name="concurrency" rules={[{ required: true }]}>
              <InputNumber data-testid="perf-form-concurrency" min={1} max={200} />
            </Form.Item>
            <Form.Item label="持续时间秒（1-60）" name="duration_seconds" rules={[{ required: true }]}>
              <InputNumber data-testid="perf-form-duration" min={1} max={60} />
            </Form.Item>
            <Form.Item label="爬坡秒数" name="ramp_up_seconds">
              <InputNumber data-testid="perf-form-ramp" min={0} max={60} />
            </Form.Item>
            <Form.Item label="思考时间秒" name="think_time_seconds">
              <InputNumber data-testid="perf-form-think" min={0} max={60} />
            </Form.Item>
            <Form.Item label="超时毫秒" name="timeout_ms" rules={[{ required: true }]}>
              <InputNumber data-testid="perf-form-timeout" min={1} max={120000} />
            </Form.Item>
          </Space>
          {/* D599：压测预估图。挂在负载参数（并发/时长/爬坡）正下方——用户刚改完这几个数，
              曲线与预估就在他眼前变，这是「先看一下压力曲线长什么样」的位置（台账 :81）。
              三态不混：参数不完整 ⇒ 一句说明；无历史运行 ⇒ 曲线照画、预估说「无法预估」。
              ⚠️ 只服务 request 形态：jmx/scenario 的负载形状在快照里，本弹窗改不了这几个数，
              画一张「改了也不生效」的预估图比不画更糟（同下面 G08 的口径）。 */}
          {(editing === null || (editing.source || "request") === "request") && (
            <Form.Item label="压测预估">
              <PressurePreview
                concurrency={previewConcurrency ?? 0}
                duration={previewDuration ?? 0}
                rampUp={previewRamp ?? 0}
                avgMs={previewAvgMs} />
            </Form.Item>
          )}
          {/* G08 失败样本策略：**只在 request 形态出现**（同 save() 里的 editablePolicy）。
              jmx/scenario 的组级策略在 thread_groups 快照里，改这一列执行侧不读；给一个
              改了不生效的下拉，比不给这一栏更糟。 */}
          {editing !== null && (editing.source || "request") === "request" && (
            <Form.Item label="取样器错误后的动作" name="on_sample_error"
              extra={<span data-testid="perf-form-ose-hint">{onSampleErrorHint(oseValue)}</span>}>
              <Select data-testid="perf-form-ose" showSearch optionFilterProp="searchText"
                style={{ width: 320 }} options={ON_SAMPLE_ERROR_OPTIONS} />
            </Form.Item>
          )}
          {editing !== null && (editing.source || "request") !== "request" && (
            <Alert type="info" showIcon data-testid="perf-ose-source-note" style={{ marginBottom: 12 }}
              message={`这条用例的负载形状由${editing.source === "jmx" ? "导入的 JMX" : "引用的场景"}定义，压力参数（并发/时长/失败动作）在各自的快照里，本弹窗改不了`}
              description={`当前失败样本策略：${groupPolicies(editing.thread_groups)}`} />
          )}
          <Form.Item label="运行环境" name="env_id">
            <EnvSelect projectId={pid} testId="perf-form-env" width={360}
              canManage={can(perms, "env:config:update")} canCreate={can(perms, "env:config:create")} />
          </Form.Item>
          <Form.Item label="所属版本" name="version_id">
            <Select allowClear data-testid="perf-form-version" style={{ width: 240 }}
              placeholder="不选则使用项目最新版本"
              options={versionOpts.map((v) => ({ value: v.id, label: v.name + (v.latest ? "（最新）" : "") }))} />
          </Form.Item>
          <Form.Item label="项目内公开" name="project_public" valuePropName="checked">
            <Switch data-testid="perf-form-public" />
          </Form.Item>
          <Form.Item label="标签（逗号分隔）" name="tagsText">
            <Input data-testid="perf-form-tags" placeholder="冒烟,核心" />
          </Form.Item>
          <Form.Item label="描述" name="description">
            <Input.TextArea data-testid="perf-form-desc" rows={2} />
          </Form.Item>
        </Form>
              ),
            },
            {
              key: "load", label: "压力配置",
              children: (
                <PressureConfigEditor value={loadCfg} testId="perf-load"
                  onChange={(v) => { setLoadCfg(v); setLoadDirty(true); }} />
              ),
            },
            {
              key: "adv", label: "高级配置",
              children: (
                <AdvancedConfigEditor value={advCfg} testId="perf-adv"
                  onChange={(v) => { setAdvCfg(v); setAdvDirty(true); }} />
              ),
            },
            {
              // 0134：内联定时配置（cron/启停/通知渠道）。forceRender 保证切页签不丢草稿、
              // 保存时 ref 始终已挂载；已有定时任务在打开弹窗时读取回填。
              key: "schedule", label: "定时配置", forceRender: true,
              children: (
                <InlineSchedule ref={inlineSchedRef} projectId={pid}
                  subjectId={editing?.id ?? null}
                  canRead={canSchedRead} canCreate={canSchedCreate} canUpdate={canSchedUpdate}
                  testIdPrefix="perf-inline" />
              ),
            },
          ]} />
          </div>
        </div>
      )}

      {/* G07：新建的四来源页签。手动/JMX 建完关窗刷列表；转换/场景留窗看 discarded 回显
          （那两条是"批量转 + 哪些被丢掉"，窗一关用户就看不见丢了什么、为什么丢）。 */}
      <PerfCreateTabs projectId={pid} open={createOpen} onClose={() => setCreateOpen(false)}
        permsCan={(p) => can(perms, p)}
        onCreated={(source) => {
          if (source === "manual" || source === "jmx") setCreateOpen(false);
          void reload();
        }} />

      {/* 复制弹窗：深拷贝请求头/体/断言/负载参数/环境/标签/版本/公开性，不复制历史报告。 */}
      <Modal open={copying !== null} title="复制性能用例" okText="复制" cancelText="取消"
        confirmLoading={saving} destroyOnHidden okButtonProps={{ "data-testid": "perf-copy-save" }}
        onCancel={() => { setCopying(null); setCopyName(""); }}
        onOk={() => void submitCopy()}>
        <Form layout="vertical">
          <Form.Item label="原用例">
            <Input data-testid="perf-copy-source" value={copying?.name ?? ""} disabled />
          </Form.Item>
          <Form.Item label="副本名称" required>
            <Input data-testid="perf-copy-name" value={copyName} maxLength={200}
              onChange={(e) => setCopyName(e.target.value)}
              onPressEnter={() => void submitCopy()}
              placeholder="同项目内不能与正常用例重名" />
          </Form.Item>
          <Typography.Text type="secondary" className="tp-text-sm">
            将复制请求头、请求体、断言、负载参数、运行环境、标签、所属版本与公开性；历史压测报告不会带入副本。
          </Typography.Text>
        </Form>
      </Modal>

      {/* F-10 查看引用：每页挂一次（不是每行一次）——请求由抽屉按当前行发，挂在行渲染里
          就是 N 份并发请求与 N 个抽屉实例。open 只认 refsRow 是否为空，所以关掉抽屉只需
          setRefsRow(null)，不需要额外的布尔状态（两个状态会不同步）。 */}
      <ReferencesDrawer open={refsRow !== null} onClose={() => setRefsRow(null)}
        objectType="perf_case" objectId={refsRow?.id ?? ""} projectId={pid}
        objectName={refsRow?.name} />

      {/* 0129：版本快照与变更历史（版本对比 / 删除历史快照）。 */}
      <PerfHistoryModal open={historyRow !== null} projectId={pid} current={historyRow}
        canDelete={canDelete} onClose={() => setHistoryRow(null)} />

      {/* D598：行内定时任务——lockedSubject 形态：主体类型 perf_case 与对象定死，
          候选名单由抽屉自拉单份（页体供候选的六份名单本页没有也不该有）。 */}
      <ScheduleTaskDrawer open={scheduleRow !== null} editing={null} projectId={pid}
        lockedSubject={{ type: "perf_case", subjectId: scheduleRow?.id ?? null }}
        onClose={() => setScheduleRow(null)}
        onSaved={() => setScheduleRow(null)} />
    </div>
  );
}

export default function PerformanceCasesPage() {
  return (
    <div data-testid="page-performance-cases" className="tp-fill-stack">
      <PageHead title="性能测试"
        desc="真实 HTTP 并发压测：按持续时间采样，报告给出 RPS、分位耗时与每秒明细。" />
      <ProjectGate><Workbench /></ProjectGate>
    </div>
  );
}
