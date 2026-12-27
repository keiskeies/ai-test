// 工作台（§11.5.2 一期简化版）：统计卡 ×4 | 近 7 天通过率趋势 | 最近执行 10 条 |
// 我最近编辑 10 条 | 快捷入口。项目卡列表保留在下方——它是全应用的当前项目开关
// （useAuth().setProject），统计区所有读数都跟着它走。
//
// 诚实条款（§13 纪律 1）：
// - 「我最近编辑」只有 scenario / ui_case 两类可算——api_definition / api_case 表上
//   没有记录编辑者的列（owner_id 是负责人不是编辑者），覆盖范围按后端下发的
//   my_recent_edits_types 如实标注，不假装四类都有。
// - 通过率 null（窗口内没有有效分母）画「-」，不画 0%——「没数据」和「全挂」是两回事。
//   同一把尺管着取不到数的时刻：/workbench-stats 是 silent 请求（api() 不弹 toast），
//   失败/未落定时四张卡一律画「-」并标一行「统计未加载」，不许 `?? 0` 把失败演成实测零值。
// - 快捷入口里未开放的批次 disabled + Tooltip 标批次，与 shell.tsx 侧栏同款，不做点了
//   没动静的假按钮（导入已在 1E T4 兑现为三步向导，不再是 disabled 占位）。
import { lazy, Suspense, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { Button, Card, Checkbox, Col, Form, Input, List, Row, Space, Spin, Tag, Tooltip, Typography, message } from "antd";
import {
  AndroidOutlined, ApiOutlined, ArrowDownOutlined, ArrowUpOutlined, ImportOutlined,
  InfoCircleOutlined, NodeIndexOutlined, PlusOutlined, RobotOutlined, DesktopOutlined, SettingOutlined,
} from "../ui/icons";
import { useNavigate } from "react-router-dom";
import { get, post } from "../api/client";
import { WORKBENCH_CREATION_LABEL } from "../api/workbench";
import ImportWizard from "../api/ImportWizard";
import ScrollArea from "../ui/ScrollArea";
import DrawerShell from "../ui/DrawerShell";
import SectionCard from "../ui/SectionCard";
import EmptyState from "../ui/EmptyState";
import StatBlock from "../ui/StatBlock";
import { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { usePilot } from "../agent/store";
import type { ProjectOut } from "../auth/store";
import { fmtTime } from "../shared/timefmt";
import { createdDrillHref, todoDrillHref } from "../shared/homeDrilldown";
import { useWallWidth, wallColumns, WALL_MIN_CONTENT } from "../shared/statsWall";
import { trendDensity, trendSparseNote, TREND_CALIBER_TIP } from "./workbenchTrendRules";
import { tpv } from "../theme";
import { STATUSES, SUBJECT_TYPES, TRIGGERS, vocabMeta } from "../shared/runVocab";
import { statusMeta } from "../api/defect";
import type { TrendPoint } from "./workbenchTrend";
import ModalShell from "../ui/ModalShell";
import WorkbenchTabs from "../ui/WorkbenchTabs";

// 懒加载同 SceneEditor/报告详情的理由（app.tsx 注释）：工作台是 index 路由，
// 静态引着 ECharts 会让**每一个页面**的首屏 main chunk 都背着它。dynamic import
// 让 echarts 单独成 chunk，只有真正渲染趋势图时才取。
const WorkbenchTrend = lazy(() => import("./workbenchTrend"));
// D324：五块面板（人员概览/覆盖率/处理人/计划概览/接口变更）同理由懒加载——
// 含计划选择器与若干列表，不是首屏必需；而且只在下方缩略区出现，不让每个页面背着它。
const WorkbenchPanels = lazy(() => import("./workbenchPanels"));

const ROLE_NAMES: Record<string, string> = {
  SYSTEM_ADMIN: "系统管理员", PROJECT_ADMIN: "项目管理员", MEMBER: "测试工程师", READONLY: "只读",
};

// —— 响应类型本地声明：**不是**因为端点没进 schema.d.ts（它在），而是因为生成物对这个
// 端点的响应只能给出 `unknown`——`@service` 的返回标注是 BaseModel，_add_route 明确不给
// 裸 BaseModel 挂 response_model（core/service.py），所以 OpenAPI 里就没有形状。这与
// api/ui.ts 的 debugCase 手写 UiDebugResult 是同一条口径（R129 记的「混合类型」）。
// 字段以后端 app/modules/workbench/services.py 的 WorkbenchStatsOut 为准。
export interface WorkbenchStats {
  window: { days: number; since: string; until: string };
  // adb_case 是 1D T8 加的第 5 类资产（services.py AssetCounts）——总数与明细都必须吃进它，
  // 否则统计卡「资产数」系统性少报（1E T6 核对出的真 bug：后端发了、前端漏了）。
  assets: { api_definition: number; api_case: number; scenario: number; ui_case: number; ui_scenario: number; adb_case: number };
  runs_7d: number;
  pass_rate: number | null;
  // subject_type 目前是**可选**的：后端 TopFailScenario 只发 id/name/fail_count
  // （workbench/services.py:72-75）。读法与 projectHome.tsx:143 同形——缺字段就闭嘴，不代替它猜。
  top_fail: { subject_id: string; subject_name: string; fail_count: number; subject_type?: string } | null;
  daily: TrendPoint[];
  recent_runs: Array<{
    id: string; subject_name: string; subject_type: string; trigger: string; status: string;
    started_at: string | null; elapsed_ms: number | null; created_by_name: string | null; pass_rate: number | null;
  }>;
  my_recent_edits: Array<{ id: string; name: string; type: string; updated_at: string | null }>;
  my_recent_edits_types: string[];
  // D227 我的待办：待我执行（计划内指派给我、尚无结论的功能用例）+ 待我评审（我是评审人
  // 且名下有 pending 用例的评审）。total 是全部，列表至多 10 条——卡上读数与列表长度
  // 不一致时必须能说出「另有 N 条」。可选：老后端/老桩没有这一段时按空待办渲染。
  // 0137：我的仪表盘 8 项计数卡（按权限置灰/可下钻）+ 创建分布与本周新增。
  // 独立于 contribution——D238 的键集被既有测试逐键钉死，新数据单独成段。
  dashboard?: {
    cards: Array<{
      key: string; label: string; bucket: string; perm: string;
      allowed: boolean; total: number | null;
    }>;
  };
  creation?: {
    week_start: string | null;
    types: Array<{
      key: string; label: string; total: number; mine: number;
      mine_week: number; unrecorded: number;
    }>;
    mine_total: number;
    mine_week_total: number;
    defect_status_counts: Record<string, number>;
  };
  // 0137 我的待办：性能测试桶（可选，老后端/夹具缺省按 0 / [] 渲染）。
  todos?: {
    my_execution_total: number;
    my_executions: Array<{
      plan_id: string; plan_name: string; link_id: string; case_id: string;
      case_name: string; num: number | null; priority: string | null;
    }>;
    my_review_total: number;
    my_reviews: Array<{ review_id: string; review_name: string; num: number }>;
    todo_perf_case_total?: number;
    todo_perf_cases?: Array<{
      case_id: string; case_name: string; status: string | null;
      report_count?: number; latest_report_id?: string | null;
    }>;
  };
  // D238 我的关注 · 我创建的；D612 把「我创建的」从 2 类补到 4 类（+ 场景 / + 性能用例）；D710 卡名按 MS 拆成两段。
  // 四类的判据是「这张表真有一列 created_by 且建时真写了值」，证据抄在
  // backend/app/modules/workbench/follow_queries.py 模块注。**接口定义 / 接口用例 /
  // UI 用例 / ADB 用例四类不在这里，且这不是「还没做」**：那四张表没有 created_by 列，
  // 后端故意不给键（给一个恒 0 的键等于把「算不出来」谎报成「一个都没建」）。
  // 所以本页画那四类时只能画「—」+ 说明原因，永不画 0。
  // 可选：老后端没有这一段时按全零渲染。
  contribution?: {
    functional_case_created: number;
    defect_created_7d: number;
    scenario_created: number;
    perf_case_created: number;
    followed_plan: number;
    followed_functional_case: number;
    followed_defect: number;
    followed_total: number;
  };
}

// D612：「我创建」四格的**展示词表**（键 = 落点参数，field = 后端读数键，label = 界面文案）。
//
// 为什么键名不直接用后端字段名（functional_case_created）：落点参数是 /workbench-created?tab=
// 的取值，那份枚举的真相在 workbenchCreation.tsx 的 Tab 联合（"case" | "defect" | …）。用
// 两套名字就等于承认「这里一套、那里一套」——台账 §2.2 事实一点名的正是这种散枚举。所以
// key 沿用创建页的桶名，field 才指向后端字段；两者在这一行里对齐，改一处就能看见另一处。
//
// label 里缺陷带「近 7 天」：那一格是四桶里唯一换了尺的（卡专用窗口，见后端
// follow_queries 模块注），标签不写清楚就会被读成「我创建的全部缺陷」。
const CREATED_BUCKETS: ReadonlyArray<{
  key: "case" | "defect" | "scenario" | "perf_case";
  field: "functional_case_created" | "defect_created_7d"
    | "scenario_created" | "perf_case_created";
  label: string;
}> = [
  { key: "case", field: "functional_case_created", label: "功能用例" },
  { key: "defect", field: "defect_created_7d", label: "近 7 天缺陷" },
  { key: "scenario", field: "scenario_created", label: "场景" },
  { key: "perf_case", field: "perf_case_created", label: "压测用例" },
];

const EMPTY_CONTRIBUTION: NonNullable<WorkbenchStats["contribution"]> = {
  functional_case_created: 0, defect_created_7d: 0,
  scenario_created: 0, perf_case_created: 0,
  followed_plan: 0, followed_functional_case: 0, followed_defect: 0, followed_total: 0,
};

const EMPTY_TODOS: NonNullable<WorkbenchStats["todos"]> = {
  my_execution_total: 0, my_executions: [], my_review_total: 0, my_reviews: [],
};

/** 「没有读数」的画法：null（无有效分母 / 没取到）→「-」，绝不画 0% 或 0。 */
const NO_DATA = "-";

/**
 * 仪表盘计数卡 → 待办桶落点（0137）。有桶名的桶走 shared/homeDrilldown 的统一写端；
 * 0137 新增的 perf_case 桶还没登记进 shared TodoBucket（那份文件不归本线改），
 * 在这里集中拼一次，等 shared 登记后替换成 todoDrillHref 即可（NEEDS SHARED）。
 */
const DASH_BUCKETS = ["exec", "review", "case", "plan", "defect",
  "api_def", "api_case", "scenario"] as const;
type DashBucket = (typeof DASH_BUCKETS)[number];

function dashDrillHref(bucket: string): string {
  if (bucket === "perf_case") return "/workbench/todo?bucket=perf_case";
  if ((DASH_BUCKETS as readonly string[]).includes(bucket)) {
    return todoDrillHref(bucket as DashBucket);
  }
  // 后端给了前端不认识的桶：回待办首页，不给一条点了白点的链接。
  return "/workbench/todo";
}

// D803：0137 两块新区的桶名统一到 MS 八桶词表（与待办/关注/创建页同一套叫法）。
// 后端 dashboard.cards[].label 与 creation.types[].label 还是 0137 的老叫法
// （计划 / 缺陷 / 场景 / 压测用例）——这里只改展示层，不回写后端、不重算口径；
// 词表外的 key 一律回落后端原 label，不吞掉后端新加的类别。
const WB_DASH_LABEL: Record<string, string> = {
  case: "功能用例", plan: "测试计划", review: "用例评审", defect: "缺陷管理",
  api_def: "接口定义", api_case: "接口用例", scenario: "接口自动化", perf_case: "性能测试",
};
// D844：分布卡与「我创建的」页 creator_summary 共用 api/workbench 的同一张 MS 桶名词表，
// 两处各抄一份会漂（本文件原先自己留了一份 WB_CREATION_LABEL）。
const WB_CREATION_LABEL = WORKBENCH_CREATION_LABEL;

/** 通过率展示：null（无有效分母）→「-」，绝不画 0%。 */
export function fmtRate(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || Number.isNaN(rate)) return NO_DATA;
  return (rate * 100).toFixed(1) + "%";
}

// 「我最近编辑」注记与条目标签共用这一份人话名，别处不再各抄一份（漂移是实测出来的）。
const ASSET_TYPE_NAMES: Record<string, string> = {
  api_definition: "接口", api_case: "用例", scenario: "场景", ui_case: "UI 用例",
  // MeterSphere 复刻 W1：UI 场景实体（第 6 类可运行资产，与 execution SUBJECT_TYPE_PATTERN 同尺）。
  ui_scenario: "UI 场景", adb_case: "ADB",
};
const ASSET_TYPE_ORDER = ["api_definition", "api_case", "scenario", "ui_case", "ui_scenario", "adb_case"];

/**
 * 「覆盖」后半句：只点名**没进本榜**的类别，且完全由后端下发的 my_recent_edits_types 推。
 * WHY：不能写「接口/用例暂无编辑者记录」——adb_case 有 updated_by（services.py:19-22），
 * 它没进榜是前端分节没加宽的范围决定，不是表上没列；照 types 推也保证后端加宽时这句话自己跟上。
 */
function editScopeNote(types: string[]): string {
  const off = ASSET_TYPE_ORDER.filter((t) => !types.includes(t)).map((t) => ASSET_TYPE_NAMES[t]);
  return off.length ? `（${off.join(" / ")} 未进本榜）` : "";
}

/** 快捷入口（§11.5.2）。to 缺省且 openWizard 缺省且 pilot 缺省 = 未开放批次，disabled + Tooltip 标批次。 */
const QUICK: Array<{ key: string; label: string; icon: ReactNode; to?: string; note?: string; wizard?: boolean; pilot?: boolean }> = [
  { key: "api-new", label: "新建接口", icon: <ApiOutlined />, to: "/api" },
  // 1E T4 兑现：哨兵换真——导入打开三步向导（§11.4.6），不再是 disabled 占位
  { key: "import", label: "导入", icon: <ImportOutlined />, wizard: true },
  { key: "scene-new", label: "新建场景", icon: <NodeIndexOutlined />, to: "/scene" },
  { key: "ui-cases", label: "UI 用例", icon: <DesktopOutlined />, to: "/ui/cases" },
  { key: "adb-cases", label: "ADB 用例", icon: <AndroidOutlined />, to: "/adb/cases" },
  // 2026-12-04 悬浮窗改版：Pilot 不再是 /bench 路由，而是常驻悬浮窗——这一格给的是
  // 「开窗」动作（pilot: true），不跳页，工作台上的滚动位置与已开的向导都不被它换掉。
  { key: "pilot", label: "问 Pilot", icon: <RobotOutlined />, pilot: true },
];

// ── 卡片设置（审计 A 档工作台那一格唯一的新差异：MS 的 cardSettingDrawer 可增删卡片）──
// 口径：这是**本机视图偏好**，不进库（换浏览器不跟随）；顺序与显隐一起存一个键。
// 读的时候对坏 JSON、未知 key、重复 key 都降级到「默认全显示」或跳过该项——偏好坏掉
// 不该让整个工作台白屏。后续版本新增的卡默认可见，自动补在末尾。
type CardKey = "stats" | "trend" | "recent" | "edits" | "todos" | "contribution" | "quick"
  | "panels";
const CARD_DEFS: Array<{ key: CardKey; label: string }> = [
  { key: "stats", label: "统计卡与趋势" },
  { key: "recent", label: "最近执行 / 我最近编辑" },
  { key: "todos", label: "我的待办" },
  { key: "contribution", label: "我的关注 · 我创建的" },
  // D324：五块面板（人员概览/接口覆盖率/缺陷处理人/计划概览/接口变更）
  { key: "panels", label: "工作台面板" },
  { key: "quick", label: "快捷入口" },
];
const CARD_PREF_KEY = "tp_workbench_cards";
type CardPref = { key: CardKey; visible: boolean };

export function loadCardPrefs(): CardPref[] {
  try {
    const raw = localStorage.getItem(CARD_PREF_KEY);
    if (raw) {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr)) {
        const known = new Set(CARD_DEFS.map((d) => d.key));
        const seen = new Set<CardKey>();
        const out: CardPref[] = [];
        for (const it of arr) {
          const k = it && it.key as CardKey;
          if (known.has(k) && !seen.has(k)) {
            seen.add(k);
            out.push({ key: k, visible: it.visible !== false });
          }
        }
        for (const d of CARD_DEFS) if (!seen.has(d.key)) out.push({ key: d.key, visible: true });
        return out;
      }
    }
  } catch {
    // 坏 JSON / 存储被禁用：按默认，不抛
  }
  return CARD_DEFS.map((d) => ({ key: d.key, visible: true }));
}

function saveCardPrefs(prefs: CardPref[]): void {
  try { localStorage.setItem(CARD_PREF_KEY, JSON.stringify(prefs)); } catch { /* 隐私模式 */ }
}

// cardsOpen 由页面持有（2026-12-05）：齿轮原先在统计区里自起一行右对齐，
// 与顶栏下那条「让 Pilot 生成 / 新建项目」动作条重复成两行——第二行只剩一个孤零零的
// 图标，右侧 1000px 空着，读起来像掉下来的一个零件。视图开关与页面动作同一排，
// 才是「这一页能做的事」；抽屉本身仍住在统计区（它只管统计卡）。
function StatsSection({ project, cardsOpen, onCardsClose }: {
  project: ProjectOut; cardsOpen: boolean; onCardsClose: () => void;
}) {
  const nav = useNavigate();
  const [st, setSt] = useState<WorkbenchStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [wizardOpen, setWizardOpen] = useState(false);
  // D419 缺陷 1：统计墙的列数跟**容器实测宽**走（jsdom 量不到时 width=null，
  // 不写行内覆盖，CSS auto-fill 兜底——机制与 useNarrowColumns 同族）。
  const wall = useWallWidth();

  useEffect(() => {
    let dead = false;
    setLoading(true);
    get<WorkbenchStats>("/workbench-stats?project_id=" + encodeURIComponent(project.id), { silent: true })
      .then((r) => { if (!dead) setSt(r); })
      .catch(() => { if (!dead) setSt(null); })
      .finally(() => { if (!dead) setLoading(false); });
    return () => { dead = true; };
  }, [project.id]);

  const noRuns = st !== null && st.runs_7d === 0;
  // 有「有效分母」的天数：只有 1~2 天时画折线等于画一条空坐标系（七格七条网格线里一个点），
  // 观感上像图挂了。§7.2 阈值表（D419 严格执行，判据住在 workbenchTrendRules.ts）：
  // ≥5 画折线；2–4 主数字 + 迷你柱 + 一句为什么；0–1 **连迷你柱都不画**（坐标系零痕迹），
  // 主数字 + 最近一次执行摘要 + 去运行按钮。口径注意：这把尺数的是 pass_rate !== null 的
  // 天数（有有效分母），不是「有运行的日子」——跑过但分母为 0 的那天同样不算。
  const validRateDays = st ? st.daily.filter((d) => d.pass_rate !== null).length : 0;
  const density = trendDensity(validRateDays);
  const totalAssets = st
    ? (st.assets.api_definition ?? 0) + (st.assets.api_case ?? 0) + (st.assets.scenario ?? 0)
      + (st.assets.ui_case ?? 0) + (st.assets.ui_scenario ?? 0) + (st.assets.adb_case ?? 0)
    : 0;
  // 请求失败（silent 之下 api() 不弹 toast）必须自己显形：否则 st=null && !loading 会
  // 让四张卡把「没取到」画成 0/0/-/「无」——四个数冒充实测结果。
  const failed = st === null && !loading;
  // §7.3（D419）：≥2 张卡「没数可说」时在卡上方给**一条**「下一步」，而不是每张卡
  // 各挂一句解释。空判据 = 该卡读数无信息量：资产 0 / 窗口 0 次 / 通过率无有效分母 /
  // 无失败 TOP1。只在数据已落定时算（st 在场）——请求失败有 wb-stats-failed 那一行
  // 在说「没取到」，两种缺数不叠加提示。
  const emptyCards = st
    ? [totalAssets === 0, st.runs_7d === 0, st.pass_rate === null, st.top_fail === null]
      .filter(Boolean).length
    : 0;
  const todos = st?.todos ?? EMPTY_TODOS;
  const contrib = st?.contribution ?? EMPTY_CONTRIBUTION;
  // D612：「我创建」四桶的合计。**这里相加的是四个真读数**，不是「共 N 条」那种服务端
  // total——它是四个桶各自 count 的和，所以相加合法；而缺陷那桶是**近 7 天**（卡专用尺），
  // 与创建页的 defect_total（全部）不同源，故下面那行说明必须写明两数之别，不含糊成「共」。
  const createdTotal = contrib.functional_case_created + contrib.defect_created_7d
    + contrib.scenario_created + contrib.perf_case_created;
  const editTypeLabel = ASSET_TYPE_NAMES;
  // 「→ 打开」的目标路由（app.tsx 实有：/scene/:id、/ui/cases/:id）。后端 my_recent_edits
  // 只发这两类（services.py docstring 口径），表外类型前端渲染纯文本——宁缺毋伪。
  // 没有 api 条目不是漏写：api_definition/api_case 表上确实没有编辑者列。
  const EDIT_ROUTES: Record<string, string> = { scenario: "/scene/", ui_case: "/ui/cases/" };

  // 卡片设置（本机偏好）：order 只改视觉顺序，不动任何取数——隐藏卡片不触发请求变化。
  const [prefs, setPrefs] = useState<CardPref[]>(loadCardPrefs);
  const prefIndex = new Map(prefs.map((p, i) => [p.key, i]));
  const prefVisible = new Map(prefs.map((p) => [p.key, p.visible]));
  const cardStyle = (key: CardKey): React.CSSProperties => ({
    order: prefIndex.get(key) ?? 0,
    display: prefVisible.get(key) ? undefined : "none",
  });
  function applyPrefs(next: CardPref[]): void {
    setPrefs(next);
    saveCardPrefs(next);
  }
  function toggleCard(key: CardKey, visible: boolean): void {
    applyPrefs(prefs.map((p) => (p.key === key ? { ...p, visible } : p)));
  }
  function moveCard(index: number, delta: number): void {
    const target = index + delta;
    if (target < 0 || target >= prefs.length) return;
    const next = [...prefs];
    [next[index], next[target]] = [next[target], next[index]];
    applyPrefs(next);
  }

  return (
    <Spin spinning={loading}>
      {/* 卡片设置抽屉：只留抽屉，按钮已上移到页级动作条（与「让 Pilot 生成」同一排）。
          抽屉仍住这里——它管的只有下面这几张统计卡。 */}
      <DrawerShell title="卡片设置" open={cardsOpen} onClose={onCardsClose}
        data-testid="wb-card-drawer">
        <Typography.Paragraph type="secondary" className="tp-text-sm">
          勾选要显示的卡片，用上下箭头调整顺序；设置只保存在本机浏览器，不影响他人。
        </Typography.Paragraph>
        <List size="small" dataSource={prefs} rowKey={(p) => p.key}
          renderItem={(p, idx) => {
            const def = CARD_DEFS.find((d) => d.key === p.key);
            return (
              <List.Item data-testid={"wb-card-setting-" + p.key}
                actions={[
                  <Button key="up" size="small" type="text" icon={<ArrowUpOutlined />}
                    data-testid={"wb-card-up-" + p.key} disabled={idx === 0}
                    onClick={() => moveCard(idx, -1)} />,
                  <Button key="down" size="small" type="text" icon={<ArrowDownOutlined />}
                    data-testid={"wb-card-down-" + p.key} disabled={idx === prefs.length - 1}
                    onClick={() => moveCard(idx, 1)} />,
                ]}>
                <Checkbox checked={p.visible} data-testid={"wb-card-visible-" + p.key}
                  onChange={(e) => toggleCard(p.key, e.target.checked)}>
                  {def?.label ?? p.key}
                </Checkbox>
              </List.Item>
            );
          }} />
      </DrawerShell>
      <div style={{ display: "flex", flexDirection: "column" }}>
      <div style={cardStyle("stats")}>
      {/* §7.3（D419）：≥2 张卡没数可说时，卡上方给**这一条**「下一步」——口径解释集中
          说一次，不逐卡各挂一句（四张卡四句解释 = 四遍噪音）。数据落定（st 在场）且
          emptyCards ≥ 2 才出现；取数失败走 wb-stats-failed 那条「没取到」，互不叠加。 */}
      {emptyCards >= 2 && (
        <div className="tp-card tp-cardfoot-strip" style={{ marginBottom: "var(--tp-gap-xs)" }}>
          <Typography.Text type="secondary" data-testid="wb-stats-nextstep" className="tp-text-sm">
            下一步：先接入接口、编排场景并跑一次——四张卡（当前 {emptyCards} 张还没数可说）就会有读数。
          </Typography.Text>
        </div>
      )}
      {/* tp-wall：列数跟容器实测宽走，视口断点量不到本项目容器（见 statsWall.ts 头注）。
          D419 缺陷 1：纯 CSS auto-fill 只看「min 塞不塞得下」、不知道卡数——1285 视口下容器
          1029、旧内联 min=260 时它给 3 列，4 张卡成了 3+1 孤行。现由 wallColumns 显式定列：
          装得下的最大 c（c×240+(c−1)×16 ≤ W）且 cards mod c ≠ 1。240 是实算下限
          （36px tnum 锚点数字「100.0%」138.4px + 行内 gap 2 + spark 8+64 + Card 内边距 24，
          推导逐项写在 shared/statsWall.ts，不是拍的）。卡数就是下面四张 <Card>（卡片设置
          抽屉管的是区块显隐，不动这四张），故 cards=4；函数本身按卡数参数化，加卡不用改规则。
          jsdom/无 ResizeObserver：wall.width=null → 不写行内覆盖，回退 CSS auto-fill，
          --tp-wall-min 同取推导值 240（1029 容器下 auto-fill 也给 4 列，两条路同结果）。
          四卡补齐同一内容层级（标题+值+一行副说明）：2/3 卡副行由后端真给的 daily/window 字段换算，
          4 卡副行读 top_fail；均不是新字段，不造数据。 */}
      <div ref={wall.ref} className="tp-wall" data-testid="wb-stats"
        style={{
          "--tp-wall-min": `${WALL_MIN_CONTENT}px`,
          ...(wall.width !== null
            ? { gridTemplateColumns: `repeat(${wallColumns(wall.width, 4)}, minmax(${WALL_MIN_CONTENT}px, 1fr))` }
            : {}),
        } as React.CSSProperties}>
        <Card size="small" data-testid="wb-card-assets">
          <StatBlock label="资产数" size="md"
            value={st
              ? (st.assets.api_definition ?? 0) + (st.assets.api_case ?? 0)
                + (st.assets.scenario ?? 0) + (st.assets.ui_case ?? 0)
                + (st.assets.ui_scenario ?? 0) + (st.assets.adb_case ?? 0)
              : NO_DATA}
            hint={st
              ? <>接口 {st.assets.api_definition ?? 0} · 用例 {st.assets.api_case ?? 0} · 场景 {st.assets.scenario ?? 0} · UI {st.assets.ui_case ?? 0} · UI场景 {st.assets.ui_scenario ?? 0} · ADB {st.assets.adb_case ?? 0}</>
              : <>接口 {NO_DATA} · 用例 {NO_DATA} · 场景 {NO_DATA} · UI {NO_DATA} · UI场景 {NO_DATA} · ADB {NO_DATA}</>} />
        </Card>
        <Card size="small" data-testid="wb-card-runs">
          <StatBlock label="近 7 天执行" size="md" value={st ? st.runs_7d : NO_DATA}
            hint={st
              ? <>单日峰值 {Math.max(0, ...st.daily.map((d) => d.runs))} 次 · 有执行 {st.daily.filter((d) => d.runs > 0).length} / {st.window.days} 天</>
              : <>单日峰值 {NO_DATA} 次 · 有执行 {NO_DATA}</>} />
        </Card>
        {/* 主指标：整页唯一一处 28px，其余三卡 20px。一屏一个锚点，是这个页面
            从「四个等权方块」变成「有主次」的关键一步。 */}
        <Card size="small" data-testid="wb-card-rate">
          <StatBlock label="近 7 天通过率" size="xl"
            value={fmtRate(st?.pass_rate)}
            spark={st && validRateDays >= 2
              ? st.daily.map((d) => (d.pass_rate === null ? 0 : Math.round(d.pass_rate * 100)))
              : undefined}
            hint={st
              ? <>有效分母天数 {st.daily.filter((d) => d.pass_rate !== null).length} / {st.window.days}</>
              : <>有效分母天数 {NO_DATA}</>} />
        </Card>
        <Card size="small" data-testid="wb-card-topfail">
          {/* C-5 标题统一：这一侧此前叫「失败 TOP1 场景」，projectHome 同一份数据叫「失败 TOP1」。
              统一到不带类型的「失败 TOP1」，对象类型进副行——且只认载荷里真有的 subject_type
              （经共用词表 SUBJECT_TYPES 翻译，未知码原样生码）。今天后端只聚合
              stype=="scenario" 的行（workbench/services.py:341）而**不发这个字段**，所以副行
              今天画不出类型：不许把「场景」写死回去，那是把后端一条 if 的巧合说成数据事实，
              聚合口径一改这行字就开始撒谎（projectHome.test.tsx:87 钉的就是这种写法）。
              空态那句也跟着统一：两侧读同一个 top_fail，就不该一个说「没有场景失败」
              一个说「没有失败记录」——前者的「场景」同样是载荷里没有的事实。 */}
          <StatBlock label="失败 TOP1" size="sm"
            value={st ? (st.top_fail ? st.top_fail.subject_name : "无") : NO_DATA}
            hintTone={st?.top_fail ? "danger" : "default"}
            hint={st
              ? (st.top_fail
                ? [st.top_fail.subject_type ? vocabMeta(SUBJECT_TYPES, st.top_fail.subject_type).label : null,
                   `失败 ${st.top_fail.fail_count} 次`].filter(Boolean).join(" · ")
                : "窗口内没有失败记录")
              : <>失败次数 {NO_DATA}</>} />
        </Card>
      </div>

      {/* 静默失败（silent 请求）api() 不弹 toast，页面自己说明白：「-」是没取到，不是 0 */}
      {failed && (
        // 同列表页脚注口径：这句话此前裸画在页面底色上（卡有边有角它没有），现在穿同一套外壳。
        <div className="tp-card tp-cardfoot-strip" style={{ marginTop: 8 }}>
        <Typography.Text type="secondary" data-testid="wb-stats-failed" className="tp-text-sm">
          统计未加载（本次请求失败）——以上「-」表示没取到，不是 0
        </Typography.Text>
        </div>
      )}

      {/* 0137：我的仪表盘 8 项计数卡（对齐 MS MyDashboardCard：按权限置灰、按桶下钻）。
          卡上的数来自后端 dashboard.cards（与待办桶同源谓词），前端不自己数。
          无权限的卡画「-」且点击无效——不渲染假 0，也不跳到一个 403 的列表。 */}
      {st?.dashboard?.cards?.length ? (
        <SectionCard title="我的仪表盘" className="mt-16" testId="wb-dash"
          desc="八项待办计数，按模块查看权限展示：有权限的卡点进去就是对应待办清单，无权限的置灰不显示数字。">
          <div className="tp-statstrip" data-testid="wb-dash-cards">
            {st.dashboard.cards.map((c) => {
              const allowed = c.allowed && c.total != null;
              return (
                <div key={c.key} data-testid={"wb-dash-card-" + c.key}
                  data-allowed={allowed ? "true" : "false"}
                  style={{ cursor: allowed ? "pointer" : "not-allowed", opacity: allowed ? 1 : 0.5 }}
                  onClick={() => { if (allowed) nav(dashDrillHref(c.bucket)); }}>
                  <StatBlock label={WB_DASH_LABEL[c.bucket] ?? c.label} size="sm" testId={"wb-dash-count-" + c.key}
                    value={allowed ? c.total : NO_DATA}
                    hint={allowed ? "查看待办" : "无查看权限"} />
                </div>
              );
            })}
          </div>
        </SectionCard>
      ) : null}

      {/* 0137：我创建的分布 + 本周新增（对齐 MS MyCaseCard / MyFlawCard）。
          unrecorded = created_by 没记录（接口/UI 三张表 0137 才补列）——单列不归任何人。 */}
      {st?.creation && st.creation.types?.length ? (
        <SectionCard title="我创建的分布与本周新增" className="mt-16" testId="wb-creation"
          desc="按七类资产分别列出我创建的数量与本周新增；本周从周一 00:00 起算。没记创建人的行不归到任何人名下。">
          <div data-testid="wb-creation-summary">
            <Space wrap size={16}>
              <StatBlock label="我创建合计" size="md" testId="wb-creation-total"
                value={st.creation.mine_total} hint="七类里有创建人记录且是我建的行之和" />
              <StatBlock label="本周新增" size="md" testId="wb-creation-week"
                value={st.creation.mine_week_total}
                hint={st.creation.week_start ? "周一 00:00（Asia/Shanghai）起" : undefined} />
            </Space>
            <div className="tp-statstrip tp-statstrip--wrap tp-statstrip--wide" data-testid="wb-creation-types">
              {st.creation.types.map((t) => (
                <StatBlock key={t.key} label={WB_CREATION_LABEL[t.key] ?? t.label} size="sm" testId={"wb-creation-type-" + t.key}
                  value={t.mine}
                  hint={`项目共 ${t.total} · 本周 +${t.mine_week}`
                    + (t.unrecorded > 0 ? ` · 未记创建人 ${t.unrecorded}` : "")} />
              ))}
            </div>
            {st.creation.types.filter((t) => t.unrecorded > 0).length > 0 && (
              <div data-testid="wb-creation-unrecorded">
                {st.creation.types.filter((t) => t.unrecorded > 0).map((t) => (
                  <Tag key={t.key} data-testid={"wb-creation-unrecorded-" + t.key}>
                    {WB_CREATION_LABEL[t.key] ?? t.label}：未记创建人 {t.unrecorded} 条
                  </Tag>
                ))}
              </div>
            )}
            {Object.keys(st.creation.defect_status_counts).length > 0 && (
              <Space wrap size={6} data-testid="wb-creation-defect-status" style={{ marginTop: 8 }}>
                <Typography.Text type="secondary" className="tp-text-sm">我创建的缺陷状态：</Typography.Text>
                {Object.entries(st.creation.defect_status_counts).map(([k, n]) => (
                  <Tag key={k} color={statusMeta(k).color}>{statusMeta(k).label} {n}</Tag>
                ))}
              </Space>
            )}
          </div>
        </SectionCard>
      ) : null}

      {st && totalAssets === 0 && (
        <SectionCard title="三步开始" className="mt-16" testId="wb-onboard"
          desc="项目里还没有资产。按顺序走完这三步，工作台就会有数据。">
          <ol className="tp-onboard">
            {[
              { n: 1, title: "接入接口", desc: "导入接口文档或手动新建", to: "/api", id: "wb-onboard-api" },
              { n: 2, title: "编排场景", desc: "把接口串成可回归的链路", to: "/scene", id: "wb-onboard-scene" },
              { n: 3, title: "运行计划", desc: "建立计划并跑一次，产出报告", to: "/plans", id: "wb-onboard-plan" },
            ].map((s) => (
              <li key={s.n} className="tp-onboard-step">
                <span className="tp-onboard-num">{s.n}</span>
                <div className="tp-onboard-text">
                  <div className="tp-onboard-title">{s.title}</div>
                  <div className="tp-onboard-desc">{s.desc}</div>
                </div>
                <Button size="small" data-testid={s.id} onClick={() => nav(s.to)}>去{s.title}</Button>
              </li>
            ))}
          </ol>
        </SectionCard>
      )}

      {/* 口径解释（§7.2「不写字在画布旁」，D419）：这句话此前是卡头 desc，现逐字搬进
          标题旁 info 浮层（TREND_CALIBER_TIP 常量在 workbenchTrendRules.ts，一字未动）。 */}
      <SectionCard title="近 7 天通过率趋势" className="mt-16" testId="wb-trend"
        actions={
          <Tooltip title={TREND_CALIBER_TIP}>
            <Button size="small" type="text" data-testid="wb-trend-tip" aria-label="口径说明"
              icon={<InfoCircleOutlined />} />
          </Tooltip>
        }>
        {noRuns ? (
          <EmptyState compact testId="wb-trend-empty" title="近 7 天还没有执行记录"
            desc="去运行一次场景或用例，这里会出现每日通过率。"
            primary={<Button size="small" type="primary" onClick={() => nav("/runs")}>查看运行记录</Button>} />
        ) : st && density === "chart" ? (
          <Suspense fallback={<Spin style={{ display: "block", margin: "40px auto" }} />}>
            <WorkbenchTrend points={st.daily} />
          </Suspense>
        ) : st && density === "sparse" ? (
          // 稀疏态（2–4 天有效分母）：不画坐标系。保留主数字，柱的高度仍是每日通过率，
          // 空白天画 2%（与 StatBlock 同一口径：柱看不见等于把「没数据」画成「0%」）。
          <div className="tp-trend-sparse" data-testid="wb-trend-sparse">
            <span className="tp-display tp-num">{fmtRate(st.pass_rate)}</span>
            <div className="tp-trend-sparse-bars" aria-hidden>
              {st.daily.map((d, i) => (
                <i key={i} className="tp-trend-sparse-bar"
                  style={{ height: `${d.pass_rate === null ? 2 : Math.max(2, Math.round(d.pass_rate * 100))}%` }} />
              ))}
            </div>
            <span className="tp-text-sm tp-secondary" data-testid="wb-trend-sparse-note">
              {trendSparseNote(validRateDays)}
            </span>
            <Button type="link" size="small" data-testid="wb-trend-go-runs" onClick={() => nav("/runs")}>
              查看运行记录
            </Button>
          </div>
        ) : st ? (
          // 0–1 天（D419 缺陷 2）：§7.2 的 0–1 档**不画坐标系**——一根柱立在七格轨道上
          // 仍是一副坐标系，所以迷你柱也去掉。给：主数字（通过率 0 或无有效分母 →
          // 「暂无数据」）、最近一次执行摘要、「去运行」按钮。那句「近 7 天只有 1 天有执行」
          // 是冻结的诚实口径句子，从画布旁的 note 原样搬进数字旁的 info 浮层（字不改，只挪位置）。
          <div className="tp-trend-sparse" data-testid="wb-trend-single">
            <span style={{ display: "inline-flex", alignItems: "center", gap: "var(--tp-gap-xs)" }}>
              <span className="tp-display tp-num" data-testid="wb-trend-single-main">
                {st.pass_rate === null || st.pass_rate === 0 ? "暂无数据" : fmtRate(st.pass_rate)}
              </span>
              {validRateDays === 1 && (
                <Tooltip title={trendSparseNote(1)}>
                  <Button size="small" type="text" data-testid="wb-trend-single-tip" aria-label="为什么只有一个数"
                    icon={<InfoCircleOutlined />} />
                </Tooltip>
              )}
            </span>
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="wb-trend-single-summary">
              {st.recent_runs.length > 0
                ? `最近一次：${st.recent_runs[0].subject_name} · ${vocabMeta(STATUSES, st.recent_runs[0].status).label}`
                  + ` · ${fmtTime(st.recent_runs[0].started_at, { seconds: false }) ?? "—"}`
                  + ` · ${st.recent_runs[0].elapsed_ms == null ? "—" : st.recent_runs[0].elapsed_ms + " ms"}`
                : "窗口内有执行但记录列表为空（以运行记录为准）"}
            </Typography.Text>
            <Button type="link" size="small" data-testid="wb-trend-go-runs" onClick={() => nav("/runs")}>
              查看运行记录
            </Button>
          </div>
        ) : null}
      </SectionCard>
      </div>

      <div style={cardStyle("recent")}>
      {/* 同排两卡各挂 .tp-list-window（定高 344）：两侧列表都 ≤10 条（后端 limit(10)），
          按内容撑高时 10 条的 452 对 2 条的 101，右卡下悬空 351（2026-11-22 审计实测）。
          定高 + 窗内滚后两卡恒等，空态在窗内垂直居中。 */}
      <Row gutter={[16, 16]} style={{ marginTop: 16 }}>
        <Col xs={24} lg={12}>
          <Card size="small" title="最近执行" data-testid="wb-recent-runs">
            {(st?.recent_runs.length ?? 0) === 0 ? (
              <div className="tp-list-window tp-list-window--empty">
                <EmptyState compact title="还没有执行记录" />
              </div>
            ) : (
            <ScrollArea height={344} label="最近执行记录，可滚动" className="wb-list">
              <List size="small" dataSource={st?.recent_runs ?? []} rowKey={(r) => r.id}
                renderItem={(r) => {
                  const stt = vocabMeta(STATUSES, r.status);
                  const spt = vocabMeta(SUBJECT_TYPES, r.subject_type);
                  // 未知 trigger 渲染原文（runVocab.ts 注释承诺的降级，也是同栏 STATUSES/SUBJECT_TYPES
                  // 同款降级）：旧的 TRIGGERS[r.trigger] + {trg && <Tag>} 把库里存着的触发方式静默吞掉——
                  // 同第 22 轮「静默假零」一族：发生了的事不许装作没发生。本页触发徽标本来就不画图标，
                  // 降级就只有原文。
                  const trg = TRIGGERS[r.trigger] ?? { label: r.trigger };
                  return (
                    <List.Item>
                      <Space size={8} wrap>
                        <Tag color={spt.color}>{spt.label}</Tag>
                        <Typography.Text ellipsis style={{ maxWidth: 220 }}>{r.subject_name}</Typography.Text>
                        <Tag color={stt.color}>{stt.label}</Tag>
                        <Tag>{trg.label}</Tag>
                        <Typography.Text type="secondary" className="tp-text-sm">
                          {r.elapsed_ms == null ? "—" : r.elapsed_ms + " ms"}
                        </Typography.Text>
                        <Typography.Text type="secondary" className="tp-text-sm">
                          {fmtTime(r.started_at, { seconds: false }) ?? "—"}
                          {r.created_by_name ? " · " + r.created_by_name : ""}
                        </Typography.Text>
                      </Space>
                    </List.Item>
                  );
                }} />
            </ScrollArea>
            )}
          </Card>
        </Col>
        <Col xs={24} lg={12}>
          <Card size="small" title="我最近编辑" data-testid="wb-my-edits"
            extra={st && (
              <Typography.Text type="secondary" className="tp-text-sm">
                覆盖：{(st.my_recent_edits_types ?? []).map((t) => editTypeLabel[t] ?? t).join(" / ")}
                {editScopeNote(st.my_recent_edits_types ?? [])}
              </Typography.Text>
            )}>
            {(st?.my_recent_edits.length ?? 0) === 0 ? (
              <div className="tp-list-window tp-list-window--empty">
                <EmptyState compact title="最近没有你编辑的资产" />
              </div>
            ) : (
            <ScrollArea height={344} label="我最近编辑的资产，可滚动" className="wb-list">
              <List size="small" dataSource={st?.my_recent_edits ?? []} rowKey={(r) => r.type + r.id}
                renderItem={(r) => (
                  <List.Item>
                    <Space size={8}>
                      <Tag color={r.type === "scenario" ? "purple" : "green"}>{editTypeLabel[r.type] ?? r.type}</Tag>
                      {/* §11.4.1「名称·类型·时间 → 打开」：名字即入口，跳各类型详情页；
                          未知类型（后端加宽覆盖面而前端没跟上时）保持纯文本，不给死链。 */}
                      {EDIT_ROUTES[r.type] ? (
                        <Typography.Link data-testid={"wb-edit-open-" + r.id}
                          onClick={() => nav(EDIT_ROUTES[r.type] + r.id)}
                          style={{ maxWidth: 220 }} ellipsis>{r.name}</Typography.Link>
                      ) : (
                        <Typography.Text ellipsis style={{ maxWidth: 220 }}>{r.name}</Typography.Text>
                      )}
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {fmtTime(r.updated_at, { seconds: false }) ?? "—"}
                      </Typography.Text>
                    </Space>
                  </List.Item>
                )} />
            </ScrollArea>
            )}
          </Card>
        </Col>
      </Row>
      </div>

      <div style={cardStyle("todos")}>
      {/* D227 我的待办：两块各数「指派给我且还没交结论」的事。total 与列表分账——
          「待我执行 12」而列表 10 条时必须写出「另有 2 条」，不许让列表长度冒充总数。 */}
      <Card size="small" title="我的待办" style={{ marginTop: 16 }} data-testid="wb-todos"
        extra={st && (
          <Space size={10}>
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="wb-todos-counts">
              待我执行 {todos.my_execution_total} · 待我评审 {todos.my_review_total}
            </Typography.Text>
            {/* 7.1（G18）整页入口：卡只列前 10 条，翻页去 /workbench/todo。
                那个列表页与这里的 total 在后端吃同一份谓词（todo_queries），不是第二把尺子。 */}
            <Typography.Link className="tp-text-sm" data-testid="wb-todos-all"
              onClick={() => nav("/workbench/todo")}>看全部</Typography.Link>
          </Space>
        )}>
        {failed ? (
          <Typography.Text type="secondary">统计未加载</Typography.Text>
        ) : !st ? (
          <div className="tp-list-window tp-list-window--empty" style={{ minHeight: 80 }} />
        ) : todos.my_execution_total === 0 && todos.my_review_total === 0 ? (
          <div className="tp-list-window tp-list-window--empty">
            <EmptyState compact title="暂无待办" testId="wb-todos-empty" />
          </div>
        ) : (
          <Row gutter={[16, 8]}>
            <Col xs={24} lg={12} data-testid="wb-todos-exec">
              {/* D617：桶标题可点 → 整页待办并切到该桶（写端走 shared/homeDrilldown 的 todoDrillHref，
                  不许手拼 '?bucket='）。落点页 workbenchTodo 用 ?bucket= 读端（写法 B）接住。 */}
              <Typography.Link strong data-testid="wb-todos-exec-link" onClick={() => nav(todoDrillHref("exec"))}>
                待我执行
              </Typography.Link>
              <Typography.Text type="secondary" className="tp-text-sm">
                （计划内指派给我、尚未记录结论的功能用例）
              </Typography.Text>
              {todos.my_executions.length === 0 ? (
                <div className="tp-text-sm">
                  <Typography.Text type="secondary">暂无</Typography.Text>
                </div>
              ) : (
                <List size="small" dataSource={todos.my_executions} rowKey={(r) => r.link_id}
                  renderItem={(r) => (
                    <List.Item data-testid={"wb-todo-exec-" + r.link_id}>
                      <Space size={8} wrap>
                        <Typography.Link onClick={() => nav("/plans/" + r.plan_id)}>
                          {r.plan_name}
                        </Typography.Link>
                        <Typography.Text ellipsis style={{ maxWidth: 240 }}>{r.case_name}</Typography.Text>
                        {r.priority && <Tag>{r.priority}</Tag>}
                      </Space>
                    </List.Item>
                  )} />
              )}
              {todos.my_execution_total > todos.my_executions.length && (
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="wb-todo-exec-more">
                  另有 {todos.my_execution_total - todos.my_executions.length} 条未列出
                </Typography.Text>
              )}
            </Col>
            <Col xs={24} lg={12} data-testid="wb-todos-review">
              {/* D617：同上，评审桶下钻。 */}
              <Typography.Link strong data-testid="wb-todos-review-link" onClick={() => nav(todoDrillHref("review"))}>
                待我评审
              </Typography.Link>
              <Typography.Text type="secondary" className="tp-text-sm">
                （我是评审人、且名下有未出结论的用例）
              </Typography.Text>
              {todos.my_reviews.length === 0 ? (
                <div className="tp-text-sm">
                  <Typography.Text type="secondary">暂无</Typography.Text>
                </div>
              ) : (
                <List size="small" dataSource={todos.my_reviews} rowKey={(r) => r.review_id}
                  renderItem={(r) => (
                    <List.Item data-testid={"wb-todo-review-" + r.review_id}>
                      <Space size={8} wrap>
                        <Typography.Link onClick={() => nav("/reviews/" + r.review_id)}>
                          {r.review_name}
                        </Typography.Link>
                        <Tag>#{r.num}</Tag>
                      </Space>
                    </List.Item>
                  )} />
              )}
              {todos.my_review_total > todos.my_reviews.length && (
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="wb-todo-review-more">
                  另有 {todos.my_review_total - todos.my_reviews.length} 条未列出
                </Typography.Text>
              )}
            </Col>
          </Row>
        )}
      </Card>
      </div>

      <div style={cardStyle("contribution")}>
      {/* D238 + D612：我的关注 · 我创建的（D710 卡名按 MS 对齐）。四桶来自 contribution 的四个 *_created 字段，
          判据（哪四类有 created_by、哪四类没有且为什么没有）抄在 WorkbenchStats 的
          contribution 注释与后端 follow_queries 模块注——这里只画数，不重述判据。 */}
      <Card size="small" title="我的关注 · 我创建的" style={{ marginTop: 16 }} data-testid="wb-contribution"
        extra={st && (
          <Space size={10}>
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="wb-contribution-counts">
              我关注 {contrib.followed_total} · 我创建 {createdTotal}
            </Typography.Text>
            {/* 7.1（G18）整页入口：关注明细在 /workbench/focus、创建明细在 /workbench/creation，
                两页的 total 与这里的分桶数在后端同出一份 Select（follow_queries）。 */}
            <Typography.Link className="tp-text-sm" data-testid="wb-contrib-focus-all"
              onClick={() => nav("/workbench/focus")}>我的关注</Typography.Link>
            <Typography.Link className="tp-text-sm" data-testid="wb-contrib-created-all"
              onClick={() => nav("/workbench/creation")}>我创建的</Typography.Link>
          </Space>
        )}>
        {failed ? (
          <Typography.Text type="secondary">统计未加载</Typography.Text>
        ) : !st ? (
          <div className="tp-list-window tp-list-window--empty" style={{ minHeight: 60 }} />
        ) : (
          <Row gutter={[16, 8]}>
            <Col xs={24} lg={12} data-testid="wb-contrib-created">
              <Typography.Text strong>我创建</Typography.Text>
              <Typography.Text type="secondary" className="tp-text-sm">
                （只算有创建者列的四类；接口定义 / 接口用例 / UI 用例 / ADB 用例没有这一列）
              </Typography.Text>
              {/* D612：四类逐条列出，不并成一个总数——并起来就看不出「缺陷那格是近 7 天，
                  另三格是全量」。每格可点进 /workbench-created?tab=<桶>（D611 读端）。
                  顺序固定：先「建得多的一般在前三」的功能用例，再缺陷，再两类资产。 */}
              <div className="tp-text-sm">
                {CREATED_BUCKETS.map((b, i) => (
                  <span key={b.key}>
                    {i > 0 ? " · " : null}
                    <Typography.Link data-testid={"wb-contrib-created-" + b.key}
                      onClick={() => nav(createdDrillHref(b.key))}>{b.label}</Typography.Link>
                    {" "}{contrib[b.field]}
                  </span>
                ))}
              </div>
              {/* 缺列的四类如实标注不可用：画「—」并说清为什么，不画 0（0 会被读成
                  「一个都没建」，而那四类的事实是「建过，但没人记得是谁建的」）。 */}
              <Typography.Text type="secondary" className="tp-text-sm"
                data-testid="wb-contrib-created-unavailable">
                接口定义 / 接口用例 / UI 用例 / ADB 用例：这些对象不记创建人，算不出「我创建的」，
                所以不列数字（拿资产总数或负责人冒充都会给出一个假数）。
              </Typography.Text>
            </Col>
            <Col xs={24} lg={12} data-testid="wb-contrib-followed">
              <Typography.Text strong>我关注</Typography.Text>
              <Typography.Text type="secondary" className="tp-text-sm">
                （计划 / 功能用例 / 缺陷三张关注表）
              </Typography.Text>
              <div className="tp-text-sm">
                计划 {contrib.followed_plan} · 功能用例 {contrib.followed_functional_case}
                {" · "}缺陷 {contrib.followed_defect}（共 {contrib.followed_total}）
              </div>
            </Col>
          </Row>
        )}
      </Card>
      </div>

      <div style={cardStyle("panels")}>
      {/* D324：五块面板（人员概览/覆盖率/处理人/计划概览/接口变更）。
          独立请求 /workbench-panels（stats 是另一个端点）——失效半径分离：面板失败只盖住
          这一区，不许把上方统计卡一起拖黑。懒加载：/workbench-panels 与计划选择器只在
          这一区渲染时才请求。 */}
      {/* 这一层不再自己加 16：区块头 .tp-band-head 自带 24 上边距，
          两层相加会得到 40px 的孤立留白（比 s1 卡距大两倍多，读起来像一段空区）。 */}
      <div>
        <Suspense fallback={<Spin style={{ display: "block", margin: "32px auto" }} />}>
          <WorkbenchPanels project={project} />
        </Suspense>
      </div>
      </div>

      <div style={cardStyle("quick")}>
      <Card size="small" title="快捷入口" style={{ marginTop: 16 }} data-testid="wb-quick">
        <Space wrap>
          {QUICK.map((q) => {
            const btn = (
              <Button key={q.key} icon={q.icon}
                disabled={!q.to && !q.wizard && !q.pilot} data-testid={"wb-quick-" + q.key}
                onClick={() => {
                  if (q.wizard) setWizardOpen(true);
                  else if (q.pilot) usePilot.getState().openWindow();
                  else if (q.to) nav(q.to);
                }}>
                {q.label}
              </Button>
            );
            return q.note
              ? <Tooltip key={q.key} title={q.note}><span>{btn}</span></Tooltip>
              : btn;
          })}
        </Space>
        <ImportWizard projectId={project.id} open={wizardOpen} onClose={() => setWizardOpen(false)}
          onImported={() => nav("/api")} />
      </Card>
      </div>
      </div>
    </Spin>
  );
}

export default function Workbench() {
  const { project, setProject } = useAuth();
  const [items, setItems] = useState<ProjectOut[]>([]);
  const [loading, setLoading] = useState(true);
  const [open, setOpen] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  // 项目卡默认只画前 12 个：一个账号下可能有数百个项目（实测 200 个 ≈ 10000px 页面），
  // 全量渲染会让滚动条变成一根极细的线、页面像「长得离谱」。需要时一键展开全部。
  const [showAllProjects, setShowAllProjects] = useState(false);
  // 卡片设置抽屉的开关（2026-12-05 从 StatsSection 提到页面：按钮进了页级动作条，
  // 抽屉还留在统计区——一份状态，两个位置，不许各起一个）
  const [cardsOpen, setCardsOpen] = useState(false);
  const [form] = Form.useForm();

  // P0-2（2026-12-12 计划 §1 P0-2）：/projects 拉失败时 items 保持 [] —— 旧代码把
  // 「没取到」直接画成「还没有项目 + 新建项目」，等于用一次网络抖动冒充业务事实。
  // 三态分开（agent-rules §4）：取到且为空＝引导创建；没取到＝error + 重试。
  const [failed, setFailed] = useState(false);

  async function load() {
    setLoading(true);
    try {
      const r = await get<{ items: ProjectOut[] }>("/projects?size=200");
      setItems(r.items);
      setFailed(false);
    } catch {
      // 只记「这次没取到」，不动 items：重试成功后照常填墙。
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  useEffect(() => { void load(); }, []);

  async function create(v: { name: string; description?: string }) {
    if (submitting) return; // Enter+OK 双触发的防抖
    setSubmitting(true);
    try {
      const pr = await post<ProjectOut>("/projects", v);
      message.success("项目已创建");
      setOpen(false);
      form.resetFields();
      setProject(pr);
      void load();
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div data-testid="workbench">
      <PageHead title="工作台"
        desc={project
          ? "当前项目的资产规模、近 7 天执行与通过率、最近编辑；项目卡决定全站范围。"
          // P0-1：未选项目时说明行改成动作句——空态页讲「这里有什么数据」没有意义，
          // 该讲的是下一步做什么（选一个，或者建一个）。
          : "在下方选一个项目开始；没有项目就新建一个。"}
        extra={(<Space>
          {/* 视图开关与页面动作同一排：齿轮在最前（它调的是「这一页怎么摆」，
              不改任何数据），两个动作钮在后。图标 + tooltip，与列表页「列设置」同语义。
              只在有项目时出现：抽屉住在统计区里，没项目就没有那几张卡可设置。 */}
          {project && (
            <Tooltip title="卡片设置（显示哪些卡、什么顺序，只存本机）">
              <Button data-testid="wb-card-settings" icon={<SettingOutlined />} aria-label="卡片设置"
                onClick={() => setCardsOpen(true)} />
            </Tooltip>
          )}
          {/* 1F T6 哨兵翻真：此前 disabled + title「由 1F 开放」（ledger R69 的批次口径），
              1F 落地后改真入口——2026-12-04 悬浮窗改版后是打开 Pilot 的悬浮窗（候选场景卡
              在窗里出卡），不再跳 /bench。「生成即落库」仍是二期（§4 :206 draft 表 /
              §13 :1604 create_scenario），这里给的是出候选卡的入口，口径不变。 */}
          <Button icon={<RobotOutlined />} data-testid="wb-pilot-generate"
            onClick={() => usePilot.getState().openWindow()}>让 Pilot 生成</Button>
          {/* P0-2 反证口径：列表没取到时页头也不许出现「新建项目」——「没取到」时
              页面唯一该给的动作是「重试」，不是拿新建来掩盖取数失败。 */}
          {!failed && (
            <Button type="primary" icon={<PlusOutlined />} data-testid="project-create" onClick={() => setOpen(true)}>
              新建项目
            </Button>
          )}
        </Space>)} />

      <WorkbenchTabs active="dash" />

      {/* §11.5.2 统计区：跟着当前项目走；没选项目时不猜一个项目画数（那是假数据） */}
      {project ? (
        <div data-testid="wb-stats-section">
          <StatsSection project={project} cardsOpen={cardsOpen} onCardsClose={() => setCardsOpen(false)} />
        </div>
      ) : (
        <Card style={{ marginTop: 8 }}>
          <EmptyState compact title="先在下方选择项目" desc="统计区随项目切换。" />
        </Card>
      )}

      <Typography.Title level={5} style={{ margin: "24px 0 8px" }}>项目</Typography.Title>
      <Spin spinning={loading}>
        {failed ? (
          // P0-2：取数失败 ≠ 零项目。error 态 + 重试，不画项目墙，也不给「新建项目」
          // （新建解决不了「看不见列表」的问题，画它只会把故障粉饰成引导）。
          // 变体是 error，不进 D417 棘轮扫描面（那门只扫 first/filtered）。
          <Card style={{ marginTop: 8 }}>
            <EmptyState variant="error" testId="project-list-error" title="项目列表加载失败"
              desc="网络或服务端没答上来——这不是你没有项目，重试一下。"
              primary={<Button type="primary" data-testid="project-list-retry" onClick={() => void load()}>重试</Button>} />
          </Card>
        ) : items.length === 0 && !loading ? (
          <Card style={{ marginTop: 8 }}>
            <EmptyState variant="first" title="还没有项目">
              <Button type="primary" onClick={() => setOpen(true)}>新建项目</Button>
            </EmptyState>
          </Card>
        ) : (
          // tp-wall（--tp-wall-min=320）：与手搓 grid 的既有 minmax(320px) 同参，收敛到统一类。
          // 展开全部时墙高封顶 70dvh 内部滚动：200 项 ≈ 6400px 文档高才是病灶（滚动条细成线、
          // 页内任何定位都被卷走），节点数本身一次画得动——「展开全部」的本意是一次看全，
          // 所以封窗口不加分页，不把它变成要点 10 次下一页。
          <div data-testid="project-list" className="tp-wall"
            style={{ "--tp-wall-min": "320px", marginTop: 8,
              ...(showAllProjects ? { maxHeight: "70dvh", overflowY: "auto" } : null) } as React.CSSProperties}>
            {(showAllProjects ? items : items.slice(0, 12)).map((it) => {
              const active = project?.id === it.id;
              return (
                <Card
                  key={it.id}
                  hoverable
                  onClick={() => { setProject(it); message.success("已切换到「" + it.name + "」"); }}
                  style={{
                    borderLeft: active ? "3px solid var(--tp-primary-600)" : "3px solid transparent",
                    background: active ? "var(--tp-bg-selected)" : "var(--tp-bg-container)",
                    boxShadow: tpv.shadow.s1,
                  }}>
                  <Space direction="vertical" size={4} style={{ width: "100%" }}>
                    <Space>
                      <Typography.Text strong className="tp-text-lg">{it.name}</Typography.Text>
                      {active && <Tag color="green">当前</Tag>}
                    </Space>
                    <Typography.Paragraph type="secondary" className="tp-text-md"
                      ellipsis={{ rows: 2 }} style={{ marginBottom: 0 }}>
                      {it.description || "（暂无描述）"}
                    </Typography.Paragraph>
                    <Typography.Text type="secondary" className="tp-text-sm">
                      {"我的角色：" + String(ROLE_NAMES[it.my_role] ?? it.my_role)}
                    </Typography.Text>
                  </Space>
                </Card>
              );
            })}
          </div>
        )}
        {items.length > 12 && (
          <div style={{ marginTop: 12 }}>
            <Button data-testid="project-list-toggle"
              onClick={() => setShowAllProjects((v) => !v)}>
              {showAllProjects ? "只看前 12 个" : `显示全部 ${items.length} 个项目`}
            </Button>
          </div>
        )}
      </Spin>
      <ModalShell title="新建项目" open={open} size="md" centered onCancel={() => setOpen(false)} onOk={() => form.submit()} okText="创建" confirmLoading={submitting} cancelText="取消">
        <Form form={form} layout="vertical" onFinish={create}>
          <Form.Item name="name" label="项目名称" rules={[{ required: true, message: "请输入项目名称" }]} style={{ marginBottom: 16 }}>
            <Input data-testid="project-name" placeholder="如：履约回归" autoFocus />
          </Form.Item>
          <Form.Item name="description" label="描述（可选）">
            <Input.TextArea rows={3} maxLength={500} showCount />
          </Form.Item>
        </Form>
      </ModalShell>
    </div>
  );
}
