// 性能首页（4.5，Wave 1 E2）：对位 MS 性能首页的「测试概览 / 报告概览 / 运行中任务 / 测试日历」，
// 外加性能定时任务计数。形状照 track.tsx（workbench 面板同形）：一条 GET
// （GET /performance-home）回全部分段，每段自带 state——缺某内容权限位时段内画后端
// 点名的 detail（200 不 403）；请求失败画「未加载」——两种「没取到」都不画 0（计划 D10）。
//
// 同源红线：这里的数全部由后端 home_services.py 用**与列表同一条谓词**算出，
// 前端只回显、不做第二次计算（各算各的正是要防的分叉源）。
// 「运行中」恒无数据源（perf_run 落库即终态）：画 note 说明，不画「运行中：0」。
// 日历：后端只回有执行的日（UTC 日切），28 格窗口在前端按同一 UTC 尺锚定补空格——
// 空格是无执行的日（真话），不是缺数据（假 0 柱）。零图表库，纯 CSS 网格。
import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Card, Spin, Tag, Typography } from "antd";
import EmptyState from "../ui/EmptyState";
import StatBlock from "../ui/StatBlock";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { perfHomeApi, type PerfHome, type PerfHomeSectionState } from "../api/perfHome";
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

/** 与后端 home_services 同尺的 UTC 日窗口：今天（UTC）往前含今天共 28 天，升序。
 *  按整天数减且不改动 UTC 时刻的时分秒以下部分，截出来的 YYYY-MM-DD 与服务端
 *  datetime.now(UTC) 的日切一致（UTC 日期全球同一瞬间相同），不会错格。 */
function utcWindow(days: number): string[] {
  const out: string[] = [];
  const now = Date.now();
  for (let i = days - 1; i >= 0; i -= 1) out.push(new Date(now - i * 86400000).toISOString().slice(0, 10));
  return out;
}

function HomeBody() {
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const noGate = !can(perms, "performance:report:read");
  const nav = useNavigate();

  const [data, setData] = useState<PerfHome | null>(null);
  const [failed, setFailed] = useState(false);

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

  return (
    <div data-testid="perf-home-body">
      {failed && (
        <Typography.Text type="danger" data-testid="perf-home-fetch-failed" style={{ display: "block", marginBottom: 12 }}>
          概览请求失败——以下各段说明「未加载」，不代表 0
        </Typography.Text>
      )}
      {!data && !failed && <Spin data-testid="perf-home-loading" />}

      <Card size="small" title="测试概览" data-testid="perf-home-cases" style={{ marginBottom: 16 }}>
        {casesDeg ? (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-home-cases-degrade">{casesDeg}</Typography.Text>
        ) : data && (
          <>
            <div className="tp-statstrip" data-testid="perf-home-cases-strip">
              <StatBlock size="md" label="在用例数" value={data.cases.total} testId="perf-home-cases-total" />
              <StatBlock size="md" label="回收站" value={data.cases.recycled} testId="perf-home-cases-recycled" />
              <StatBlock size="md" label="JMX 导入" value={data.cases.jmx} testId="perf-home-cases-jmx" />
            </div>
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-home-cases-note">
              {data.cases.note}
            </Typography.Text>
          </>
        )}
      </Card>

      <Card size="small" title="报告概览与执行日历" data-testid="perf-home-reports" style={{ marginBottom: 16 }}>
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
            {data.reports.calendar.length === 0 ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-home-calendar-empty"
                style={{ display: "block", marginTop: 12 }}>
                近 28 天没有执行记录（这是测量结果，不是缺数据）
              </Typography.Text>
            ) : (
              <div data-testid="perf-home-calendar" role="img" aria-label="近 28 天执行日历"
                style={{ display: "grid", gridTemplateColumns: "repeat(7, minmax(0, 1fr))",
                  gap: 4, marginTop: 12 }}>
                {utcWindow(CALENDAR_DAYS).map((day) => {
                  const n = calCounts.get(day);
                  return (
                    <div key={day} data-testid={"perf-home-cday-" + day} title={`${day}（UTC 日）：${n ?? "无执行"}`}
                      style={{ borderRadius: "var(--tp-radius-sm)", padding: "4px 2px", textAlign: "center",
                        background: n ? "rgba(22,119,255,0.10)" : "transparent",
                        border: "1px solid var(--tp-split)" }}>
                      <div className="tp-text-sm">{day.slice(8)}</div>
                      {n ? <div data-testid={"perf-home-cday-count-" + day}>{n}</div> : null}
                    </div>
                  );
                })}
              </div>
            )}
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-home-reports-note"
              style={{ display: "block", marginTop: 8 }}>
              {data.reports.note}
            </Typography.Text>
          </>
        )}
      </Card>

      <Card size="small" title="运行中任务" data-testid="perf-home-running-card" style={{ marginBottom: 16 }}>
        {runningDeg ? (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-home-running-degrade">{runningDeg}</Typography.Text>
        ) : data && (
          data.running.running === null ? (
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-home-running-note">
              {data.running.note}
            </Typography.Text>
          ) : (
            <StatBlock size="md" label="运行中" value={data.running.running} testId="perf-home-running-count" />
          )
        )}
      </Card>

      <Card size="small" title="性能定时任务" data-testid="perf-home-schedules" style={{ marginBottom: 16 }}
        extra={
          <Button size="small" type="link" data-testid="perf-home-goto-schedules"
            onClick={() => nav("/schedules")}>管理定时任务</Button>
        }>
        {schedulesDeg ? (
          <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-home-schedules-degrade">{schedulesDeg}</Typography.Text>
        ) : data && (
          <>
            <div className="tp-statstrip" data-testid="perf-home-schedules-strip">
              <StatBlock size="md" label="绑定性能用例的任务" value={data.schedules.total} testId="perf-home-sched-total" />
              <StatBlock size="md" label="启用中" value={data.schedules.enabled} testId="perf-home-sched-enabled" />
            </div>
            <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-home-schedules-note">
              {data.schedules.note}
            </Typography.Text>
          </>
        )}
      </Card>

      {/* ── D618：MS 性能首页的两条「最近 N 条」直达（本仓原先只有计数）。 ──
          跳转口径（自行裁定，理由写在紧邻注释）：
          · 最近报告 → **直达详情页** /performance-reports/:id，这条是真定位；
          · 最近用例 → 跳用例列表页 /performance-cases。用例列表页没有「按 id 打开」的路由
            （app.tsx 只有 performance-cases 与 performance-reports/:runId 两条），且它的
            搜索词是纯本地 state、不读 URL —— 所以带 ?kw= 过去会**静默失效**（用户看到
            一个没筛的列表，以为筛了）。宁可只跳列表页并在行内写清是哪条，也不发一个会骗人
            的参数。等列表页接了 URL 搜索词，这里加参数即可。 ── */}
      <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 16 }}>
        <Card size="small" title="最近用例" data-testid="perf-home-recent-cases">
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
                <div data-testid="perf-home-recent-cases-list">
                  {items.map((it) => (
                    <div key={it.id} data-testid={"perf-home-rc-" + it.id}
                      style={{ display: "flex", gap: 8, alignItems: "baseline",
                        padding: "3px 0", borderBottom: "1px solid var(--tp-split)" }}>
                      <Typography.Link onClick={() => nav("/performance-cases")}
                        data-testid={"perf-home-rc-link-" + it.id}>
                        {it.name || "（未命名）"}
                      </Typography.Link>
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {/* 时间为空如实画「—」：不写「未知」，那听起来像我们查丢了。 */}
                        {it.updated_at ? fmtTime(it.updated_at) : "—"}
                      </Typography.Text>
                    </div>
                  ))}
                </div>
                <Typography.Text type="secondary" className="tp-text-sm"
                  data-testid="perf-home-recent-cases-note" style={{ display: "block", marginTop: 8 }}>
                  {data.recent_cases.note}
                </Typography.Text>
                <Button size="small" type="link" style={{ padding: 0, marginTop: 4 }}
                  data-testid="perf-home-recent-cases-open" onClick={() => nav("/performance-cases")}>
                  打开用例列表
                </Button>
              </>
            );
          })()}
        </Card>

        <Card size="small" title="最近报告" data-testid="perf-home-recent-runs">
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
                <div data-testid="perf-home-recent-runs-list">
                  {items.map((it) => (
                    <div key={it.id} data-testid={"perf-home-rr-" + it.id}
                      style={{ display: "flex", gap: 8, alignItems: "baseline",
                        padding: "3px 0", borderBottom: "1px solid var(--tp-split)" }}>
                      {/* 报告有详情路由，这里就是真直达（与上面用例那格不同）。 */}
                      <Typography.Link
                        // ?from=performance-home：详情页的「返回」要能退回首页。名单在
                        // performanceReport.tsx 的 PERF_REPORT_ORIGINS，那里有一条扫源码的门
                        // 对账两侧（漏登记红的是门，不是用户点错地方）。
                        onClick={() => nav("/performance-reports/" + it.id + "?from=performance-home")}
                        data-testid={"perf-home-rr-link-" + it.id}>
                        {it.case_name || "（用例已删除）"}
                      </Typography.Link>
                      <Tag data-testid={"perf-home-rr-status-" + it.id}>{it.status}</Tag>
                      <Typography.Text type="secondary" className="tp-text-sm">
                        {it.created_at ? fmtTime(it.created_at) : "—"}
                      </Typography.Text>
                    </div>
                  ))}
                </div>
                <Typography.Text type="secondary" className="tp-text-sm"
                  data-testid="perf-home-recent-runs-note" style={{ display: "block", marginTop: 8 }}>
                  {data.recent_runs.note}
                </Typography.Text>
                <Button size="small" type="link" style={{ padding: 0, marginTop: 4 }}
                  data-testid="perf-home-recent-runs-open" onClick={() => nav("/performance-reports")}>
                  打开报告列表
                </Button>
              </>
            );
          })()}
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
