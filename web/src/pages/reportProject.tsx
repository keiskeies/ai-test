// D702：MS 一级模块「报表统计」——项目报表（两张卡：测试用例统计 / 测试用例趋势）。
//
// 对位 MS「报表统计 → 项目报表」（#/report/project-statistics）：正文是「报表」+ 报表类型下拉
// （当前只有「测试跟踪」一档），下面两张卡点开进页内全幅工作台（D840 之前是右侧抽屉），
// 里面复用 /analysis 已有的 CaseCountWorkspace（测试用例统计）与
// CaseAnalysisWorkspace（测试用例趋势）两个工作台。
//
// 历史报表：保存/更新走 /analysis/statistics-history（与项目统计同一套存档），本页只持有一份
//「当前打开的存档」，查询、保存、导出的细节都留在工作台里。权限门取 analysis:read（后端
// project_stat_init 的 ctx.require 位），缺位时早返回 locked，一个请求都不发（没权限 ≠ 加载失败）。
import { Suspense, lazy, useEffect, useState } from "react";
import { Alert, Button, Card, Segmented, Select, Spin, Typography, message } from "antd";
import { tpv } from "../theme";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import EmptyState from "../ui/EmptyState";
import { CloseOutlined, ReloadOutlined } from "../ui/icons";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import {
  analysisApi,
  type ProjectStatInitOut,
  type StatisticsHistoryItem,
  type StatisticsHistoryOut,
} from "../api/analysis";
import type { HistorySaveRequest } from "./analysis/CaseCountWorkspace";
import { useResizableSide } from "../ui/useResizableSide";
import "../ui/sideDrag.css";

// 两个工作台都带 ECharts（按需注册），走 lazy 保住首屏 main chunk（同 analysis.tsx 的拆法）。
const CaseCountWorkspace = lazy(() => import("./analysis/CaseCountWorkspace"));
const CaseAnalysisWorkspace = lazy(() => import("./analysis/CaseAnalysisWorkspace"));

type ReportKind = "count" | "trend";

const REPORT_TYPE_OF: Record<ReportKind, "TEST_CASE_COUNT" | "TEST_CASE_ANALYSIS"> = {
  count: "TEST_CASE_COUNT",
  trend: "TEST_CASE_ANALYSIS",
};

const CARD_META: Array<{ kind: ReportKind; title: string; desc: string }> = [
  { kind: "count", title: "测试用例统计", desc: "测试用例统计情况" },
  { kind: "trend", title: "测试用例趋势", desc: "测试用例活动情况" },
];

// MS「报表统计 → 项目报表」实拍（2026-12-25 1440 截图，perfstat-ms-stat-1440.png）：
// 两张卡各占一行 6 等分中的 1 份（MS el-col-4 / 24），不是铺满整行的宽卡。
// D1851 真浏览器复测（2026-12-28，web/.tmp/r11-ms-projstat-1440.png / -1024.png）：
//   1440：正文 1354 宽，卡 219×205、间距 10（x 64→283→293），插图 217×141；
//   1024：正文 938 宽，卡 149×160、间距 10（x 64→213→223），插图 147×96。
// 6 列 + gap 10：1440 → (1354−50)/6 ≈ 217；1024 → (938−50)/6 = 148，两档都对得上。
// 插图按宽高比 217/141 随卡缩放（1024 实测 147/96 ≈ 1.53），不再写死 118 高。
const REPORT_CARD_COLS = 6;
const REPORT_CARD_GAP = 10;
const REPORT_ART_RATIO = "217 / 141";

/** 两张卡共用的一张柱 + 折线小插图（MS 用的是同一张 test_case_analysis 图）。
 *  坐标是照 218 宽卡内的留白比例画的示意图，全部走主题 token（深色也跟随）。 */
function ReportCardArt() {
  const bars: Array<[number, number, number]> = [
    // [x, y, height] —— 四根柱子递增，底部对齐 y=114（viewBox 高 118 的 4 留白）
    [18, 66, 48], [52, 44, 70], [86, 54, 60], [120, 26, 88],
  ];
  return (
    <svg role="img" aria-hidden="true" viewBox="0 0 158 118" width="100%"
      style={{ display: "block", width: "100%", aspectRatio: REPORT_ART_RATIO, height: "auto" }}>
      {bars.map(([x, y, h]) => (
        <rect key={x} x={x} y={y} width={22} height={h} rx="var(--tp-radius-xs)"
          fill={tpv.tag.cyan.fg} />
      ))}
      <polyline fill="none" stroke={tpv.tag.cyan.fg} strokeWidth="3" strokeLinecap="round"
        strokeLinejoin="round" points="29,52 63,26 97,34 131,8" />
      {[[29, 52], [63, 26], [97, 34], [131, 8]].map(([cx, cy]) => (
        <circle key={cx} cx={cx} cy={cy} r="5.5" fill={tpv.tag.cyan.fg} />
      ))}
    </svg>
  );
}

function ReportProjectBody() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const canRead = can(perms, "analysis:read");
  const canSave = can(perms, "analysis:update");
  const canReadCase = can(perms, "functional:case:read");
  // D1674：报表内页左侧「全部报表 / 我的报表」历史栏原为 230px 定宽不可拖。
  // 同一把 px 拖拽尺子：默认 230 保原版式，下限 160（「全部报表 / 我的报表」Segmented 两段
  // 在 160px 内容宽 136 时会换行——故下限取 180 让 Segmented 仍一行）、上限 360（1440 展开
  // 主区 1266，历史栏 360 + 12 → 工作台仍有 894 可画 ECharts）。窄档不另设：此页原本无窄屏分支。
  const histResize = useResizableSide({
    storageKey: "report-project.history.width",
    defaultWidth: 230,
    minWidth: 180,
    maxWidth: 360,
    projectId: pid,
    label: "调整历史报表栏宽度",
  });
  const [init, setInit] = useState<ProjectStatInitOut | null>(null);
  const [initFailed, setInitFailed] = useState(false);
  const [active, setActive] = useState<ReportKind | null>(null);
  const [saved, setSaved] = useState<StatisticsHistoryOut | null>(null);
  // D843：MS 报表内页左侧的「全部报表 / 我的报表」历史报表页签 + 列表。
  // 复用 /analysis/statistics-history（与项目统计页同一套存档，不新开接口）。
  const [tab, setTab] = useState<"all" | "mine">("all");
  const [histItems, setHistItems] = useState<StatisticsHistoryItem[]>([]);
  const [histLoading, setHistLoading] = useState(false);
  const [histFailed, setHistFailed] = useState(false);
  const [openingId, setOpeningId] = useState<string | null>(null);
  const [histReload, setHistReload] = useState(0);

  useEffect(() => {
    if (!canRead) return;
    let dead = false;
    setInitFailed(false);
    analysisApi.projectStatInit(pid).then((out) => {
      if (!dead) setInit(out);
    }).catch(() => {
      if (!dead) { setInit(null); setInitFailed(true); }
    });
    return () => { dead = true; };
  }, [pid, canRead]);

  if (!canRead) {
    return (
      <EmptyState variant="locked" testId="report-project-no-gate"
        title="缺少查看报表的权限"
        desc="当前项目角色没有查看报表的权限。" />
    );
  }

  // D843：工作台内页打开时才查历史报表（列表按当前类型 + 全部/我的）。
  useEffect(() => {
    if (active == null || !canRead) return undefined;
    let dead = false;
    setHistLoading(true);
    setHistFailed(false);
    analysisApi.statisticsHistoryList(pid, { report_type: REPORT_TYPE_OF[active], tab })
      .then((out) => { if (!dead) setHistItems(out.items ?? []); })
      .catch(() => { if (!dead) { setHistItems([]); setHistFailed(true); } })
      .finally(() => { if (!dead) setHistLoading(false); });
    return () => { dead = true; };
  }, [pid, active, tab, canRead, histReload]);

  function open(kind: ReportKind) {
    setSaved(null);
    setHistItems([]);
    setActive(kind);
  }
  function close() {
    setActive(null);
    setSaved(null);
    setHistItems([]);
  }
  async function openHistory(item: StatisticsHistoryItem) {
    if (openingId) return;
    setOpeningId(item.id);
    try {
      setSaved(await analysisApi.statisticsHistoryGet(pid, item.id));
    } catch {
      // client.ts 已 toast；不清空当前打开项
    } finally {
      setOpeningId(null);
    }
  }

  async function onSaveHistory(req: HistorySaveRequest) {
    try {
      let out: StatisticsHistoryOut;
      if (req.mode === "update") {
        if (!saved) { message.warning("请先打开一份自己的历史报表再更新"); return; }
        out = await analysisApi.statisticsHistoryUpdate(pid, saved.id, {
          report_type: req.report_type, name: req.name,
          select_option: req.select_option, data_option: req.data_option,
        });
        message.success("历史报表已更新");
      } else {
        out = await analysisApi.statisticsHistoryCreate({
          project_id: pid, report_type: req.report_type,
          name: req.name ?? null, select_option: req.select_option,
          data_option: req.data_option,
        });
        message.success("已保存历史报表「" + out.name + "」");
      }
      setSaved(out);
    } catch {
      // client.ts 已 toast；保留当前页面状态，不假装保存成功
    }
  }

  const matching = saved && active && saved.report_type === REPORT_TYPE_OF[active] ? saved : null;
  const canUpdateLoaded = !!matching && (matching.is_mine || !!user?.is_system_admin);
  const title = active === "count" ? "测试用例统计" : "测试用例趋势";
  const desc = active === "count" ? "测试用例统计情况" : "测试用例活动情况";

  return (
    <div data-testid="report-project">
      {initFailed ? (
        <Alert type="warning" showIcon data-testid="report-project-init-failed" style={{ marginBottom: 12 }}
          message="筛选候选项未加载（本次请求失败）：创建人/维护人/优先级下拉为空，不影响已有报表查看。" />
      ) : null}

      {/* MS 实拍：一条扁的「报表 [测试跟踪 ▼]」选择条，不是一张占满整行的 Card。
          点开某类报表后 MS 是独立内页，选择条让位给工作台自己的标题条。 */}
      {active == null ? (
        <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12,
          paddingLeft: 10, borderLeft: "2px solid " + tpv.primary[600] }}>
          <Typography.Text strong>报表</Typography.Text>
          <Select data-testid="report-project-type" value="track" size="small" style={{ width: 120 }}
            options={[{ value: "track", label: "测试跟踪" }]} onChange={() => undefined} />
        </div>
      ) : null}

      {active == null ? (
        <div style={{ display: "grid", gridTemplateColumns: `repeat(${REPORT_CARD_COLS}, minmax(0, 1fr))`,
          gap: REPORT_CARD_GAP, alignItems: "start" }}>
          {CARD_META.map((c) => (
            <Card key={c.kind} hoverable data-testid={"report-project-card-" + c.kind}
              onClick={() => open(c.kind)}
              // MS 实拍：插图满卡宽贴边（卡 219 宽时图 217），文字区才留 12 内边距。
              styles={{ body: { padding: 0, overflow: "hidden" } }}
              style={{ width: "100%", maxWidth: "100%" }}>
              <ReportCardArt />
              <div style={{ padding: "8px 12px 12px" }}>
                <div>
                  <Typography.Text strong>{c.title}</Typography.Text>
                </div>
                <div style={{ marginTop: 2 }}>
                  <Typography.Text type="secondary" className="tp-text-sm">{c.desc}</Typography.Text>
                </div>
              </div>
            </Card>
          ))}
        </div>
      ) : (
        /* D840：MS 实拍里点开项目报表卡片是**整页内页**（顶部「测试用例统计」+ 右上关闭 X，
           左「全部报表 / 我的报表」，中图表 + 表格，右选项面板），不是右侧抽屉。
           原 D702 用 DrawerShell 只是当时为了复用工作台的最小实现，这里改成页内全幅工作台。 */
        <div data-testid="report-project-workspace">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between",
            gap: 12, padding: "4px 0 8px", borderBottom: "1px solid var(--tp-split)", marginBottom: 12 }}>
            <div style={{ display: "flex", alignItems: "baseline", gap: 8 }}>
              <Typography.Text strong style={{ fontSize: 16 }}>{title}</Typography.Text>
              <Typography.Text type="secondary" className="tp-text-sm">{desc}</Typography.Text>
            </div>
            <Button icon={<CloseOutlined />} data-testid="report-project-close"
              onClick={close}>关闭</Button>
          </div>
          <div style={{ display: "flex", gap: 12, alignItems: "flex-start", position: "relative" }}>
            {/* D843：MS 报表内页左侧「全部报表 / 我的报表」历史报表栏（对齐分析页 an-ps-history 同款数据源）。 */}
            <div data-testid="report-project-history" style={{ width: histResize.width, flex: `0 0 ${histResize.width}px`, minWidth: 0 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 }}>
                <Segmented size="small" data-testid="report-project-history-tab" value={tab}
                  onChange={(v) => setTab(v as "all" | "mine")}
                  options={[{ value: "all", label: "全部报表" }, { value: "mine", label: "我的报表" }]} />
                <Button size="small" type="text" icon={<ReloadOutlined />} aria-label="刷新历史报表"
                  data-testid="report-project-history-reload" onClick={() => setHistReload((n) => n + 1)} />
              </div>
              <div style={{ marginTop: 8 }}>
                {histFailed ? (
                  <Typography.Text type="warning" className="tp-text-sm" data-testid="report-project-history-failed">
                    历史报表未加载（本次请求失败）— 列表为空不是没有
                  </Typography.Text>
                ) : histLoading ? (
                  <Spin size="small" data-testid="report-project-history-loading" />
                ) : histItems.length === 0 ? (
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="report-project-history-empty">
                    {tab === "mine" ? "你还没有保存过这类报表" : "这个项目还没有保存过这类报表"}
                  </Typography.Text>
                ) : (
                  <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                    {histItems.map((it) => (
                      <Button key={it.id} type="text" size="small" block
                        data-testid={"report-project-history-item-" + it.id}
                        loading={openingId === it.id}
                        onClick={() => void openHistory(it)}
                        style={{ justifyContent: "flex-start", textAlign: "left", whiteSpace: "normal",
                          height: "auto", padding: "4px 6px",
                          background: saved?.id === it.id ? "var(--tp-bg-selected)" : undefined }}>
                        {it.name}
                      </Button>
                    ))}
                  </div>
                )}
              </div>
            </div>
            {/* 把手压在历史栏与工作台之间 12px 列距的中点（12 / 2 = 6，同 D1673）。 */}
            <div data-testid="report-project-history-drag" className="tp-side-drag"
              style={{ left: `calc(${histResize.width}px + 6px)` }}
              {...histResize.handleProps} />
            <div style={{ flex: 1, minWidth: 0 }}>
              {active === "count" ? (
                <Suspense fallback={<Spin />}>
                  <CaseCountWorkspace
                    projectId={pid} init={init} canSave={canSave}
                    loaded={saved && saved.report_type === "TEST_CASE_COUNT" ? saved : null}
                    canUpdateLoaded={canUpdateLoaded} onSaveHistory={onSaveHistory} />
                </Suspense>
              ) : active === "trend" ? (
                <Suspense fallback={<Spin />}>
                  <CaseAnalysisWorkspace
                    projectId={pid} projectName={project!.name} init={init} canSave={canSave}
                    canRead={canReadCase}
                    loaded={saved && saved.report_type === "TEST_CASE_ANALYSIS" ? saved : null}
                    canUpdateLoaded={canUpdateLoaded} onSaveHistory={onSaveHistory} />
                </Suspense>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function ReportProjectPage() {
  return (
    <div data-testid="page-report-project" className="tp-fill-stack">
      <PageHead title="项目报表" desc="按测试跟踪查看测试用例统计与测试用例趋势两类报表。" />
      <ProjectGate>
        <ReportProjectBody />
      </ProjectGate>
    </div>
  );
}
