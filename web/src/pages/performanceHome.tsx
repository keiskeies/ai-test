// 性能首页（4.5，Wave 1 E2）：对位 MS 性能首页的 2×2 四卡「测试 / 报告 / 测试日历 / 运行中的任务」。
// 形状照 track.tsx（workbench 面板同形）：一条 GET（GET /performance-home）回全部分段，每段自带
// state——缺某内容权限位时段内画后端点名的 detail（200 不 403）；请求失败画「未加载」——两种
// 「没取到」都不画 0（计划 D10）。
//
// D1091（2026-12-26）：D910 把「最近用例 / 最近报告」和「性能定时任务」留在 2×2 之外（整页四行），
// 不是 MS 那个四卡两行。本轮把本仓这三段数据并进各自对应的卡：最近用例 → 测试卡，最近报告 →
// 报告卡，性能定时任务 → 运行中的任务卡；外层只剩四张 .ant-card。段与段的 state 各自独立
// （recent_cases 缺 performance:case:read 时只有那一小段降级，不拖累 cases），所以并卡不并权限；
// 原 data-testid 与口径句全部保留（只是搬家）。
//
// 同源红线：这里的数全部由后端 home_services.py 用**与列表同一条谓词**算出，
// 前端只回显、不做第二次计算（各算各的正是要防的分叉源）。
// 「运行中」恒无数据源（perf_run 落库即终态）：画 note 说明，不画「运行中：0」。
// 日历：后端只回有执行的日（UTC 日切），28 格窗口在前端按同一 UTC 尺锚定补空格——
// 空格是无执行的日（真话），不是缺数据（假 0 柱）。零图表库，纯 CSS 网格。
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { tpv } from "../theme";
import { useNavigate } from "react-router-dom";
import { Button, Card, Spin, Switch, Tag, Typography } from "antd";
import EmptyState from "../ui/EmptyState";
import StatBlock from "../ui/StatBlock";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { perfHomeApi, type PerfHome, type PerfHomeSectionState } from "../api/perfHome";
import { rebindTask } from "../api/schedule";
import { useNarrowColumns } from "../shared/useNarrowColumns";
// D618：最近列表要显示时刻。用 shared/timefmt 的 fmtTime（它带仓内统一的展示时区口径），
// 不在页面里 toLocaleString——那样同一份数据在不同浏览器会显示成不同时刻。
import { fmtTime } from "../shared/timefmt";

/** 一段 slice 的「没取到」文案（track.tsx 同式）：请求失败优先，其次后端点名，都没有则 null。 */
function degradeText(failed: boolean, state: PerfHomeSectionState | undefined): string | null {
  if (failed) return "未加载（本次请求失败）——以上不代表 0";
  if (state && !state.ok) return state.detail ?? "缺权限位，该段不可见";
  return null;
}

const CALENDAR_DAYS = 28;

/** 0134：最近报告的触发方式标签（与 performanceReports.tsx 的 TRIGGER_LABELS 同尺）。 */
const TRIGGER_LABELS: Record<string, string> = { manual: "手动执行", schedule: "定时触发" };
/** 0134：用例来源标签（同列表页 source 词表：request/jmx/scenario）。 */
const CASE_SOURCE_LABELS: Record<string, string> = {
  request: "手动配置", jmx: "JMX 导入", scenario: "场景同步",
};
/** D1091：最近用例的 status 是**用例生命周期**（normal/recycled，同列表页的 Tag），不是最近一次
 *  执行结果（后端 home_services 的 PerfHomeRecentCase 没有 last_run，别把生命周期说成执行结果）。
 *  查不到的码原样输出，「缺值」画「—」。 */
const CASE_STATUS_LABELS: Record<string, string> = { normal: "正常", recycled: "已回收" };

/** 与后端 home_services 同尺的 UTC 日窗口：今天（UTC）往前含今天共 28 天，升序。
 *  按整天数减且不改动 UTC 时刻的时分秒以下部分，截出来的 YYYY-MM-DD 与服务端
 *  datetime.now(UTC) 的日切一致（UTC 日期全球同一瞬间相同），不会错格。 */
function utcWindow(days: number): string[] {
  const out: string[] = [];
  const now = Date.now();
  for (let i = days - 1; i >= 0; i -= 1) out.push(new Date(now - i * 86400000).toISOString().slice(0, 10));
  return out;
}

/** 口径说明折叠块：后端每段 note 是人话口径但很长，摊在卡片正文里像开发注释。
 *  收进默认折叠的 <details>，文案与 data-testid 一字未动（测试仍读得到 textContent）。 */
function NoteDisclosure({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <details style={{ marginTop: 8 }}>
      <summary className="tp-text-sm" style={{ cursor: "pointer", color: tpv.text[3] }}>统计口径</summary>
      <Typography.Text type="secondary" className="tp-text-sm" data-testid={testId}
        style={{ display: "block", marginTop: 4 }}>{children}</Typography.Text>
    </details>
  );
}

function HomeBody() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const noGate = !can(perms, "performance:report:read");
  const nav = useNavigate();
  // D1091：并卡后表更窄（1024 展开侧栏正文 406px），窄档把次要列降到名称下的第二行。
  // 与 useNarrowColumns 同尺（max-width:1439）；jsdom 桩 matches=false ⇒ 测试仍是宽档。
  const narrowCols = useNarrowColumns();

  const [data, setData] = useState<PerfHome | null>(null);
  const [failed, setFailed] = useState(false);
  // 0134：定时明细里的启用开关（只影响 perf_home 的 schedule 段）。
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const canToggleSchedule = can(perms, "schedule:task:update");

  const load = useCallback(async () => {
    if (noGate) return;   // 没有进门位就不打请求：画一句说明，不拿 0 冒充实测
    setFailed(false);
    try {
      setData(await perfHomeApi.summary(pid));
    } catch {
      setData(null); setFailed(true);
    }
  }, [pid, noGate]);
  useEffect(() => { void load(); }, [load]);

  async function toggleTask(id: string, next: boolean): Promise<void> {
    setTogglingId(id);
    try {
      await rebindTask(id, { project_id: pid, enabled: next ? 1 : 0 });
      await load();
    } catch { /* toast 已在 client 弹 */ } finally { setTogglingId(null); }
  }

  if (noGate) {
    return (
      <Card size="small" data-testid="perf-home-no-gate">
        <EmptyState variant="locked" testId="perf-home-no-gate-body"
          title="缺少 performance:report:read 权限，本页概览不可见" />
      </Card>
    );
  }

  const casesDeg = degradeText(failed, data?.cases.state);
  const reportsDeg = degradeText(failed, data?.reports.state);
  const runningDeg = degradeText(failed, data?.running.state);
  const schedulesDeg = degradeText(failed, data?.schedules.state);

  const calCounts = new Map((data?.reports.calendar ?? []).map((d) => [d.day, d.count]));

  // D1091 窄档列（useNarrowColumns 的 max-width:1439 尺）：时间列跟正文一起缩，次要列并到
  // 名称下方的小字行里，每个 span 的 data-testid 不因宽窄而消失。
  // 宽档实测留量：报告列 112+72+70+64 + gap 8×4 = 350，1440 展开正文 614 → 名称列 264；
  // 窄档 1024 展开正文 406：报告 112+70 + gap 8×2 = 198 → 名称列 208。日期格 tp-text-sm（12px）约 16 字符宽。
  // D1093：MS 列集补上「创建时间 / 创建人」（最近用例）与「测试名称 / 创建人」（定时表），
  // 两段名称列被再挤窄；窄档（≤1439）把这两格折到名称下方的小字行，testid 宽窄都在。
  // 真浏览器 8 档实测（web/.tmp/r5-perfstat-d1093-measure.json）：
  //   1440 展开：最近用例列 206/112/112/64/64 → 名称列 206；定时 146/84/52/104/64/100 → 名称列 146。
  //   1024 展开：最近用例名称列 190；定时名称列 118（收起侧栏分别 243 / 171）。
  //   八档 docSW==innerWidth，无横溢；名称列 ellipsis + title 兜底，窄档长名称会截断。
  const rcCols = narrowCols
    ? "minmax(0, 1fr) 112px 64px"
    : "minmax(0, 1fr) 112px 112px 64px 64px";
  const runCols = narrowCols
    ? "minmax(0, 1fr) 112px 70px"
    : "minmax(0, 1fr) 112px 72px 70px 64px";
  const schedCols = narrowCols
    ? "minmax(0, 1fr) 84px 52px 104px"
    : "minmax(0, 1fr) 84px 52px 104px 64px 100px";

  return (
    <div data-testid="perf-home-body">
      {failed && (
        <Typography.Text type="danger" data-testid="perf-home-fetch-failed" style={{ display: "block", marginBottom: 12 }}>
          概览请求失败——以下各段说明「未加载」，不代表 0
        </Typography.Text>
      )}
      {!data && !failed && <Spin data-testid="perf-home-loading" />}

      {/* D910：MS 性能首页首屏实测（1440×900，2026-12-25，r3-perfstat-ms-perfhome-loaded.png）是
          2×2 网格四张卡：第一行「测试」686×343 +「报告」686×343，第二行「测试日历」686×337
          +「运行中的任务」686×332；卡左缘 54 / 745（列宽 686，中缝 ≈5px）。
          D1091：四张卡就位后，最近用例/最近报告/性能定时任务不再是第 5~8 张卡，而是折进各自
          卡内的明细段（见上）。网格继续用 D735 的 auto-fit+minmax，下限 460：auto-fit 在 1354
          正文（1440 收起侧栏）给出 2 列 (667)——3 列需 (1354-32)/3=440.7，下限 460 > 440.7，
          所以 1440 只铺 2 列；1280 正文 1194 → 2 列 (589)；1024 正文 938 → 2 列 (461)。
          1024 展开侧栏后正文只剩 832，纯 460 下限会掉成 1 列；所以下限写成
          min(460px, calc(50% - 2.5px))（2.5 = gap 5 的一半）：460 负责 1440 时只铺 2 列，
          50% - 2.5 负责窄容器时仍保住 2 列（832 → 413.5 两列）。
          D1852：gap 由 16 改 5，依据 2026-12-28 真浏览器复测（web/.tmp/r11-perf-home-measure.mjs）：
          MS 1440 卡 x=54/745（宽 686）→ 中缝 5px；MS 1024 卡 x=54/537（宽 478）→ 中缝 5px。
          本地正文 1354 时两卡 674.5（原 669），1024 正文 938 时 466.5（原 461）。
          D1091 改后四档两态（1440/1280/1152/1024 × 展开/收起侧栏）实测见
          web/.tmp/r5-perfstat-d1091-after-*.png 与 measure 输出：正文宽 614/667、534/587、
          470/523、406/459，八档 documentElement.scrollWidth == innerWidth（无横溢）。 */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(460px, calc(50% - 2.5px)), 1fr))", gap: 5,
        marginBottom: 16 }}>
      <Card size="small" title="测试" data-testid="perf-home-cases">
        {casesDeg ? (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-home-cases-degrade">{casesDeg}</Typography.Text>
        ) : data && (
          <>
            <div className="tp-statstrip" data-testid="perf-home-cases-strip">
              <StatBlock size="md" label="在用例数" value={data.cases.total} testId="perf-home-cases-total" />
              <StatBlock size="md" label="回收站" value={data.cases.recycled} testId="perf-home-cases-recycled" />
              <StatBlock size="md" label="JMX 导入" value={data.cases.jmx} testId="perf-home-cases-jmx" />
            </div>
            {Array.isArray(data.cases.created_calendar) && (
              data.cases.created_calendar.length === 0 ? (
                <Typography.Text type="secondary" className="tp-text-sm"
                  data-testid="perf-home-created-calendar-empty" style={{ display: "block", marginTop: 8 }}>
                  近 28 天没有新建用例（这是测量结果，不是缺数据）
                </Typography.Text>
              ) : (
                <div data-testid="perf-home-created-calendar" role="img" aria-label="近 28 天新建用例热力图"
                  style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
                    gap: 4, marginTop: 12 }}>
                  {(() => {
                    const createdCounts = new Map(data.cases.created_calendar!.map((d) => [d.day, d.count]));
                    return utcWindow(CALENDAR_DAYS).map((day) => {
                      const n = createdCounts.get(day);
                      return (
                        <div key={day} data-testid={"perf-home-ccday-" + day}
                          title={day + "（UTC 日）：" + (n ? "新建 " + n + " 条" : "无新建")}
                          style={{ borderRadius: "var(--tp-radius-sm)", padding: "4px 2px", textAlign: "center",
                            background: n ? "rgba(82,196,26,0.12)" : "transparent",
                            border: "1px solid var(--tp-split)" }}>
                          <div className="tp-text-sm">{day.slice(8)}</div>
                          {n ? <div data-testid={"perf-home-ccday-count-" + day}>{n}</div> : null}
                        </div>
                      );
                    });
                  })()}
                </div>
              )
            )}
            <NoteDisclosure testId="perf-home-cases-note">{data.cases.note}</NoteDisclosure>
          </>
        )}
        {/* D1091：最近用例并入「测试」卡（原第 7 格整张卡 → 卡内明细段）。外层 div 的
            data-testid 恒在（e2e 在空项目也要可见）；degrade / empty / list 三支互斥，沿用 D618 的
            空态句与跳转参数（?edit=<id>，见下方原注释）。 */}
        <div data-testid="perf-home-recent-cases" style={{ marginTop: 16, paddingTop: 10,
          borderTop: "1px solid var(--tp-split)" }}>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
            <Typography.Text strong>最近用例</Typography.Text>
            <Button size="small" type="link" style={{ padding: 0 }}
              data-testid="perf-home-recent-cases-open" onClick={() => nav("/performance-cases")}>
              打开用例列表
            </Button>
          </div>
          {(() => {
            const d = degradeText(failed, data?.recent_cases.state);
            if (d) {
              return (
                <Typography.Text type="secondary" className="tp-text-sm"
                  data-testid="perf-home-recent-cases-degrade">{d}</Typography.Text>
              );
            }
            if (!data) return null;
            const items = data.recent_cases.items;
            if (items.length === 0) {
              // 取到但为空：说怎么创建，不画一张空列表（空列表 + 表头会让人以为没加载完）。
              return (
                <Typography.Text type="secondary" className="tp-text-sm"
                  data-testid="perf-home-recent-cases-empty">
                  还没有压测用例。
                </Typography.Text>
              );
            }
            return (
              <>
                <div data-testid="perf-home-recent-cases-list" style={{ marginTop: 6 }}>
                  <div style={{ display: "grid", gridTemplateColumns: rcCols, gap: 8, padding: "4px 0",
                    borderBottom: "1px solid var(--tp-split)" }}>
                    <Typography.Text type="secondary" className="tp-text-sm">名称</Typography.Text>
                    {narrowCols ? (
                      <>
                        <Typography.Text type="secondary" className="tp-text-sm">更新时间</Typography.Text>
                        <Typography.Text type="secondary" className="tp-text-sm">状态</Typography.Text>
                      </>
                    ) : (
                      <>
                        <Typography.Text type="secondary" className="tp-text-sm">创建时间</Typography.Text>
                        <Typography.Text type="secondary" className="tp-text-sm">更新时间</Typography.Text>
                        <Typography.Text type="secondary" className="tp-text-sm">状态</Typography.Text>
                        <Typography.Text type="secondary" className="tp-text-sm">创建人</Typography.Text>
                      </>
                    )}
                  </div>
                  {items.map((it) => {
                    // D1093：空值如实画「—」（不写「未知」）；窄档折到名称下的小字行，testid 两档都在。
                    const created = it.created_at ? fmtTime(it.created_at, { seconds: false }) ?? "—" : "—";
                    const createdBy = it.created_by_name || "—";
                    return (
                      <div key={it.id} data-testid={"perf-home-rc-" + it.id}
                        style={{ display: "grid", gridTemplateColumns: rcCols, gap: 8, alignItems: "center",
                          padding: "4px 0", borderBottom: "1px solid var(--tp-split)" }}>
                        <span style={{ minWidth: 0 }}>
                          <span style={{ display: "flex", gap: 4, alignItems: "baseline", minWidth: 0 }}>
                            {/* 0134：直达编辑——用例页认 ?edit=<id>，自动拉详情并打开编辑弹窗。 */}
                            <Typography.Link
                              onClick={() => nav("/performance-cases?edit=" + encodeURIComponent(it.id))}
                              data-testid={"perf-home-rc-link-" + it.id}
                              title={it.name || "（未命名）"}
                              style={{ minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {it.name || "（未命名）"}
                            </Typography.Link>
                            {it.source && (
                              <Tag data-testid={"perf-home-rc-source-" + it.id} style={{ flexShrink: 0, marginInlineEnd: 0 }}>
                                {CASE_SOURCE_LABELS[it.source] ?? it.source}
                              </Tag>
                            )}
                          </span>
                          {narrowCols && (
                            // D1250：1024 展开侧栏时名称列 190px，而这行「创建 2026-12-02 17:57 · 系统管理员」
                            // 天然宽 197.4px（实测把 white-space 改回 nowrap 量得），原本折成两行、行高 67px；
                            // 关掉折行后单行 18px、行高 49px，省略后 title 留全量，与上一行名称链接同一把尺。
                            <Typography.Text type="secondary" className="tp-text-sm"
                              style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                              title={"创建 " + created + " · " + createdBy}>
                              {"创建 "}
                              <span data-testid={"perf-home-rc-created-" + it.id}>{created}</span>
                              {" · "}
                              <span data-testid={"perf-home-rc-by-" + it.id}>{createdBy}</span>
                            </Typography.Text>
                          )}
                        </span>
                        {narrowCols ? (
                          <>
                            <Typography.Text type="secondary" className="tp-text-sm">
                              {/* 时间为空如实画「—」：不写「未知」，那听起来像我们查丢了。 */}
                              {it.updated_at ? fmtTime(it.updated_at, { seconds: false }) ?? "—" : "—"}
                            </Typography.Text>
                            <span>
                              {it.status ? (
                                <Tag color={it.status === "normal" ? "success" : undefined}
                                  data-testid={"perf-home-rc-status-" + it.id}>
                                  {CASE_STATUS_LABELS[it.status] ?? it.status}
                                </Tag>
                              ) : ("—")}
                            </span>
                          </>
                        ) : (
                          <>
                            <Typography.Text type="secondary" className="tp-text-sm"
                              data-testid={"perf-home-rc-created-" + it.id}>
                              {created}
                            </Typography.Text>
                            <Typography.Text type="secondary" className="tp-text-sm">
                              {/* 时间为空如实画「—」：不写「未知」，那听起来像我们查丢了。 */}
                              {it.updated_at ? fmtTime(it.updated_at, { seconds: false }) ?? "—" : "—"}
                            </Typography.Text>
                            <span>
                              {it.status ? (
                                <Tag color={it.status === "normal" ? "success" : undefined}
                                  data-testid={"perf-home-rc-status-" + it.id}>
                                  {CASE_STATUS_LABELS[it.status] ?? it.status}
                                </Tag>
                              ) : ("—")}
                            </span>
                            <Typography.Text type="secondary" className="tp-text-sm"
                              data-testid={"perf-home-rc-by-" + it.id}
                              title={it.created_by_name || undefined}
                              style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                              {createdBy}
                            </Typography.Text>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>
                <NoteDisclosure testId="perf-home-recent-cases-note">{data.recent_cases.note}</NoteDisclosure>
              </>
            );
          })()}
        </div>
      </Card>

      <Card size="small" title="报告" data-testid="perf-home-reports">
        {reportsDeg ? (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-home-reports-degrade">{reportsDeg}</Typography.Text>
        ) : data && (
          <>
            <div className="tp-statstrip" data-testid="perf-home-reports-strip">
              <StatBlock size="md" label="报告总数" value={data.reports.total} testId="perf-home-reports-total" />
              <StatBlock size="md" label="近 7 天执行" value={data.reports.this_week} testId="perf-home-reports-week" />
            </div>
            {data.reports.total > 0 && (
              <div style={{ marginTop: 12 }}>
                {Object.entries(data.reports.by_status).sort((x, y) => y[1] - x[1]).map(([s, n]) => (
                  <Tag key={s} data-testid={"perf-home-status-" + s}>{s} · {n}</Tag>
                ))}
              </div>
            )}
            <NoteDisclosure testId="perf-home-reports-note">{data.reports.note}</NoteDisclosure>
          </>
        )}
        {/* D1091：最近报告并入「报告」卡（原第 8 格整张卡 → 卡内明细段）。 */}
        <div data-testid="perf-home-recent-runs" style={{ marginTop: 16, paddingTop: 10,
          borderTop: "1px solid var(--tp-split)" }}>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
            <Typography.Text strong>最近报告</Typography.Text>
            <Button size="small" type="link" style={{ padding: 0 }}
              data-testid="perf-home-recent-runs-open" onClick={() => nav("/performance-reports")}>
              打开报告列表
            </Button>
          </div>
          {(() => {
            const d = degradeText(failed, data?.recent_runs.state);
            if (d) {
              return (
                <Typography.Text type="secondary" className="tp-text-sm"
                  data-testid="perf-home-recent-runs-degrade">{d}</Typography.Text>
              );
            }
            if (!data) return null;
            const items = data.recent_runs.items;
            if (items.length === 0) {
              return (
                <Typography.Text type="secondary" className="tp-text-sm"
                  data-testid="perf-home-recent-runs-empty">
                  还没有压测报告。
                </Typography.Text>
              );
            }
            return (
              <>
                <div data-testid="perf-home-recent-runs-list" style={{ marginTop: 6 }}>
                  <div style={{ display: "grid", gridTemplateColumns: runCols, gap: 8, padding: "4px 0",
                    borderBottom: "1px solid var(--tp-split)" }}>
                    <Typography.Text type="secondary" className="tp-text-sm">名称</Typography.Text>
                    <Typography.Text type="secondary" className="tp-text-sm">创建时间</Typography.Text>
                    {narrowCols ? (
                      <Typography.Text type="secondary" className="tp-text-sm">状态</Typography.Text>
                    ) : (
                      <>
                        <Typography.Text type="secondary" className="tp-text-sm">触发方式</Typography.Text>
                        <Typography.Text type="secondary" className="tp-text-sm">状态</Typography.Text>
                        <Typography.Text type="secondary" className="tp-text-sm">创建人</Typography.Text>
                      </>
                    )}
                  </div>
                  {items.map((it) => (
                    <div key={it.id} data-testid={"perf-home-rr-" + it.id}
                      style={{ display: "grid", gridTemplateColumns: runCols, gap: 8, alignItems: "center",
                        padding: "4px 0", borderBottom: "1px solid var(--tp-split)" }}>
                      <span style={{ minWidth: 0 }}>
                        {/* 报告有详情路由，这里就是真直达（与上面用例那格不同）。 */}
                        <Typography.Link
                          // ?from=performance-home：详情页的「返回」要能退回首页。名单在
                          // performanceReport.tsx 的 PERF_REPORT_ORIGINS，那里有一条扫源码的门
                          // 对账两侧（漏登记红的是门，不是用户点错地方）。
                          onClick={() => nav("/performance-reports/" + it.id + "?from=performance-home")}
                          data-testid={"perf-home-rr-link-" + it.id}
                          title={it.case_name || "（用例已删除）"}
                          style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                          {it.case_name || "（用例已删除）"}
                        </Typography.Link>
                        {narrowCols && (
                          <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}>
                            <span data-testid={"perf-home-rr-trigger-" + it.id}>
                              {it.trigger_source ? (TRIGGER_LABELS[it.trigger_source] ?? it.trigger_source) : "—"}
                            </span>
                            {" · "}
                            <span data-testid={"perf-home-rr-by-" + it.id}>{it.created_by_name || "—"}</span>
                          </Typography.Text>
                        )}
                      </span>
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {it.created_at ? fmtTime(it.created_at, { seconds: false }) ?? "—" : "—"}
                      </Typography.Text>
                      {narrowCols ? (
                        <span>
                          <Tag data-testid={"perf-home-rr-status-" + it.id}>{it.status}</Tag>
                        </span>
                      ) : (
                        <>
                          <span style={{ minWidth: 0 }}>
                            {it.trigger_source ? (
                              <Tag data-testid={"perf-home-rr-trigger-" + it.id}>
                                {TRIGGER_LABELS[it.trigger_source] ?? it.trigger_source}
                              </Tag>
                            ) : ("—")}
                          </span>
                          <span>
                            <Tag data-testid={"perf-home-rr-status-" + it.id}>{it.status}</Tag>
                          </span>
                          <Typography.Text type="secondary" className="tp-text-sm"
                            data-testid={"perf-home-rr-by-" + it.id}>
                            {it.created_by_name || "—"}
                          </Typography.Text>
                        </>
                      )}
                    </div>
                  ))}
                </div>
                <NoteDisclosure testId="perf-home-recent-runs-note">{data.recent_runs.note}</NoteDisclosure>
              </>
            );
          })()}
        </div>
      </Card>

      {/* D910·测试日历：从「报告」卡里拆出来的独立格（MS 2×2 第三格）。里面仍是同一条
          reports.calendar 的 28 天 UTC 窗口与同一批 testid（perf-home-calendar/-cday/-empty），
          只是搬家不换名——测试里那几条断言照旧钉在它上面。缺 reports 权限段（reportsDeg）时
          也照段内说明，不画 0 格。cards 的 data-testid 用新名 perf-home-test-calendar 便于量具定位。 */}
      <Card size="small" title="测试日历" data-testid="perf-home-test-calendar">
        {reportsDeg ? (
          <Typography.Text type="secondary" className="tp-text-sm"
            data-testid="perf-home-calendar-degrade">{reportsDeg}</Typography.Text>
        ) : data && (
          data.reports.calendar.length === 0 ? (
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-home-calendar-empty"
              style={{ display: "block" }}>
              近 28 天没有执行记录（这是测量结果，不是缺数据）
            </Typography.Text>
          ) : (
            <div data-testid="perf-home-calendar" role="img" aria-label="近 28 天执行日历"
              style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
                gap: 4 }}>
              {utcWindow(CALENDAR_DAYS).map((day) => {
                const n = calCounts.get(day);
                return (
                  <div key={day} data-testid={"perf-home-cday-" + day}
                    title={day + "（UTC 日）：" + (n ?? "无执行")}
                    style={{ borderRadius: "var(--tp-radius-sm)", padding: "4px 2px", textAlign: "center",
                      background: n ? "rgba(22,119,255,0.10)" : "transparent",
                      border: "1px solid var(--tp-split)" }}>
                    <div className="tp-text-sm">{day.slice(8)}</div>
                    {n ? <div data-testid={"perf-home-cday-count-" + day}>{n}</div> : null}
                  </div>
                );
              })}
            </div>
          )
        )}
      </Card>

      {/* D910·运行中的任务：MS 2×2 的第四格（实测 686×332，与测试日历同行）。
          D1091：性能定时任务整张卡并进本格下半段（原第 5 格整宽卡 → 卡内明细段）。
          running 与 schedules 的 state 各自独立，degrade 各画各的。 */}
      <Card size="small" title="运行中的任务" data-testid="perf-home-running-card">
        {runningDeg ? (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-home-running-degrade">{runningDeg}</Typography.Text>
        ) : data && (
          data.running.running === null ? (
            <NoteDisclosure testId="perf-home-running-note">{data.running.note}</NoteDisclosure>
          ) : (
            <StatBlock size="md" label="运行中" value={data.running.running} testId="perf-home-running-count" />
          )
        )}
        <div data-testid="perf-home-schedules" style={{ marginTop: 16, paddingTop: 10,
          borderTop: "1px solid var(--tp-split)" }}>
          <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: 8 }}>
            <Typography.Text strong>性能定时任务</Typography.Text>
            <Button size="small" type="link" style={{ padding: 0 }} data-testid="perf-home-goto-schedules"
              onClick={() => nav("/schedules")}>管理定时任务</Button>
          </div>
          {schedulesDeg ? (
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-home-schedules-degrade">{schedulesDeg}</Typography.Text>
          ) : data && (
            <>
              <div className="tp-statstrip" data-testid="perf-home-schedules-strip" style={{ marginTop: 6 }}>
                <StatBlock size="md" label="绑定性能用例的任务" value={data.schedules.total} testId="perf-home-sched-total" />
                <StatBlock size="md" label="启用中" value={data.schedules.enabled} testId="perf-home-sched-enabled" />
              </div>
              {Array.isArray(data.schedules.items) && data.schedules.items.length > 0 && (
                <div data-testid="perf-home-schedules-table" style={{ marginTop: 12 }}>
                  <div style={{ display: "grid", gridTemplateColumns: schedCols,
                    gap: 8, padding: "4px 0", borderBottom: "1px solid var(--tp-split)" }}>
                    <Typography.Text type="secondary" className="tp-text-sm">测试名称</Typography.Text>
                    <Typography.Text type="secondary" className="tp-text-sm">运行规则</Typography.Text>
                    <Typography.Text type="secondary" className="tp-text-sm">任务状态</Typography.Text>
                    <Typography.Text type="secondary" className="tp-text-sm">下次执行</Typography.Text>
                    {!narrowCols && (
                      <>
                        <Typography.Text type="secondary" className="tp-text-sm">创建人</Typography.Text>
                        <Typography.Text type="secondary" className="tp-text-sm">更新时间</Typography.Text>
                      </>
                    )}
                  </div>
                  {data.schedules.items.map((it) => (
                    <div key={it.id} data-testid={"perf-home-sched-row-" + it.id}
                      style={{ display: "grid", gridTemplateColumns: schedCols,
                        gap: 8, padding: "4px 0", alignItems: "center",
                        borderBottom: "1px solid var(--tp-split)" }}>
                      <span style={{ minWidth: 0 }}>
                        {/* D1093：MS「测试名称」列取被测性能用例名（D1092 的 subject_name）；
                            用例已删/查不到时回退到任务名，不写「—」。任务名仍留在小字行与 title 里。 */}
                        <Typography.Link data-testid={"perf-home-sched-link-" + it.id}
                          title={it.subject_name ? it.subject_name + "（任务：" + it.name + "）" : it.name}
                          style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                          onClick={() => nav("/performance-cases?edit=" + encodeURIComponent(it.subject_id))}>
                          {it.subject_name || it.name}
                        </Typography.Link>
                        {it.subject_name && (
                          <Typography.Text type="secondary" className="tp-text-sm"
                            style={{ display: "block", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
                            title={"任务 " + it.name}>
                            {"任务 "}{it.name}
                          </Typography.Text>
                        )}
                        {narrowCols && (
                          <Typography.Text type="secondary" className="tp-text-sm" style={{ display: "block" }}>
                            {"更新 "}
                            <span data-testid={"perf-home-sched-upd-" + it.id}>
                              {it.updated_at ? fmtTime(it.updated_at, { seconds: false }) ?? "—" : "—"}
                            </span>
                            {" · 创建人 "}
                            <span data-testid={"perf-home-sched-by-" + it.id}>{it.created_by_name || "—"}</span>
                          </Typography.Text>
                        )}
                      </span>
                      <code data-testid={"perf-home-sched-cron-" + it.id}>{it.cron}</code>
                      <span>
                        {canToggleSchedule ? (
                          <Switch size="small" checked={it.enabled}
                            loading={togglingId === it.id}
                            data-testid={"perf-home-sched-toggle-" + it.id}
                            aria-label={(it.enabled ? "停用" : "启用") + "定时任务 " + it.name}
                            onChange={(next) => void toggleTask(it.id, next)} />
                        ) : (
                          <Tag data-testid={"perf-home-sched-state-" + it.id}>{it.enabled ? "启用" : "停用"}</Tag>
                        )}
                      </span>
                      <span data-testid={"perf-home-sched-next-" + it.id} className="tp-text-sm">
                        {it.enabled ? (it.next_run_at ? fmtTime(it.next_run_at, { seconds: false }) ?? "—" : "—") : "—"}
                      </span>
                      {!narrowCols && (
                        <>
                          <Typography.Text type="secondary" className="tp-text-sm"
                            data-testid={"perf-home-sched-by-" + it.id}
                            title={it.created_by_name || undefined}
                            style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                            {it.created_by_name || "—"}
                          </Typography.Text>
                          <Typography.Text type="secondary" className="tp-text-sm"
                            data-testid={"perf-home-sched-upd-" + it.id}>
                            {it.updated_at ? fmtTime(it.updated_at, { seconds: false }) ?? "—" : "—"}
                          </Typography.Text>
                        </>
                      )}
                    </div>
                  ))}
                </div>
              )}
              <NoteDisclosure testId="perf-home-schedules-note">{data.schedules.note}</NoteDisclosure>
            </>
          )}
        </div>
      </Card>
      </div>
    </div>
  );
}

export default function PerformanceHomePage() {
  return (
    <div data-testid="page-performance-home" className="tp-fill-stack">
      <PageHead title="性能首页"
        desc="用例/报告计数、近 28 天执行日历、运行中任务与性能定时任务（这一页只汇总不改动任何东西，计数口径与对应列表页一致；缺数据画说明不画 0）。" />
      <ProjectGate>
        <HomeBody />
      </ProjectGate>
    </div>
  );
}
