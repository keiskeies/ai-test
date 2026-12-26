// 测试管理首页统计（D388 / MS TrackController 只读投影面，对位 §210.58）。
//
// 三条只读 slice，一次 Promise.allSettled，逐段渲染。每段两种「没取到」都画说明条、不画 0：
// - HTTP rejected（请求失败）→「未加载」；
// - 后端 state.ok=false（缺某内容权限位，回「空 + 点名」不 403）→ 画后端给的 detail。
// 一块卡降级不拖垮整页（workbench 面板同形）。
//
// 三条 slice：缺陷概览（BugStatistics 的诚实投影；本周新建是项目全域、非「我的贡献」）／
// 四类用例关联概览（内部 6 类 subject_type，前端只显 4 类、如实回显不假装）／
// 计划里失败态的用例（失败判定走后端 FAILING_STATUSES 尺，前端不重抄）。
//
// 诚实条款（§210.58 假缺口四条）：不画「每计划 bug 数」（本仓 defect_case_link 无 plan_id）、
// 不画 failureTimes（无累计列）、六类→四类如实映射、this_week 走项目全域。
// G13 扩展（1.3 完整面板，2026-12-08）：新增八块卡（等级/覆盖/责任人/评审率/待我评审/
// 通过率/失败执行 TOP/定时任务），每块**独立**请求、独立降级，一块红不拖垮整页。
// 「不画 failureTimes」这条**没有被推翻**：「失败执行 TOP」画的是 run_record/perf_run 的
// 查询时聚合次数（本仓真算得出、每次查都重算），不是 MS 那个存量 failureTimes 累积列——
// 两张卡两把尺（当前失败态 vs 历史执行次数），note 与卡内文案各自点名。「每计划 bug」维持不做。
// 率类卡（覆盖/评审/通过）：分母口径写在卡面正文（不藏 tooltip）；分母 0 → 后端回 null → 画「—」。
// perm 门在**页内**（`can(perms, "track:read")`，同 analysis 不在路由层）。
import { useCallback, useEffect, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { Button, Card, Col, Row, Space, Table, Tag, Typography } from "antd";
import EmptyState from "../ui/EmptyState";
import StatBlock from "../ui/StatBlock";
import ProjectGate, { PageHead } from "../layout/ProjectGate";
import { useAuth } from "../auth/store";
import { can, patternsForProject } from "../auth/perms";
import { patch } from "../api/client";
import { REVIEW_STAGE_META, REVIEW_STATUS_META } from "../api/review";
import { ListPager } from "../shared/listPagination";
import {
  trackApi, type TrackBugOut, type TrackCaseMaintenanceOut, type TrackCoverageOut,
  type TrackFailedOut, type TrackFailedTopOut, type TrackMyReviewOut, type TrackOwnerOut,
  type TrackPassRateOut, type TrackPriorityOut, type TrackRelevanceOut,
  type TrackReviewItem, type TrackReviewListOut, type TrackReviewRateOut,
  type TrackSchedulesOut, type TrackSectionState,
} from "../api/track";

/** 一段 slice 的「没取到」文案：请求失败优先，其次后端点名，都没有则 null（画正常数据）。 */
function degradeText(failed: boolean, state: TrackSectionState | undefined): string | null {
  if (failed) return "未加载（本次请求失败）——以上不代表 0";
  if (state && !state.ok) return state.detail ?? "缺权限位，该段不可见";
  return null;
}

/** 率的画法：null（分母 0，「没有分母」）→「—」；有值 → 一位小数百分比。「—」≠ 0%。 */
function rateText(rate: number | null): string {
  return rate === null ? "—" : (rate * 100).toFixed(1);
}

/** 关联总数：后端恒出 4 张卡（count 可为 0），所以「有没有关联」只能把卡上的数加起来。 */
function relTotal(buckets: { count: number }[]): number {
  return buckets.reduce((s, bk) => s + bk.count, 0);
}

/** D1223：MS 首页「关联用例数量统计」图例顺序是 性能 / UI / 接口 / 场景（MS 截图 0 关联态），
 *  与后端 TRACK_DISPLAY_TYPES 的返回序（接口/场景/性能/UI）不同；只调展示序，不动数据与 testid。
 *  未知类型排最后，保持后端原序（稳定排序）。 */
const REL_LEGEND_ORDER = ["perf_case", "ui_case", "api_case", "scenario"];
function relOrdered<T extends { type: string }>(buckets: T[]): T[] {
  const rank = (t: string) => { const i = REL_LEGEND_ORDER.indexOf(t); return i < 0 ? REL_LEGEND_ORDER.length : i; };
  return [...buckets].sort((a, b) => rank(a.type) - rank(b.type));
}

/** 环图一段的配色：只用主题 token，浅/深两档主题自动跟随。 */
const PRIO_RING_COLOR: Record<string, string> = {
  P0: "var(--tp-func-error)",
  P1: "var(--tp-func-warning)",
  P2: "var(--tp-domain-ui)",
  P3: "var(--tp-domain-logic)",
};
const REL_RING_COLOR: Record<string, string> = {
  api_case: "var(--tp-domain-api)",
  scenario: "var(--tp-domain-adb)",
  perf_case: "var(--tp-domain-pilot)",
  ui_case: "var(--tp-domain-ui)",
};
const BUG_STATUS_RING_COLOR: Record<string, string> = {
  new: "var(--tp-func-processing)",
  in_process: "var(--tp-domain-ui)",
  resolved: "var(--tp-func-success)",
  rejected: "var(--tp-func-warning)",
  closed: "var(--tp-domain-logic)",
};

/** 图例色点：与环图同色，纯展示（aria-hidden，不抢读屏）。 */
function LegendDot({ color }: { color: string }) {
  return (
    <span aria-hidden style={{ display: "inline-block", width: 8, height: 8,
      borderRadius: "var(--tp-radius-xs)", background: color }} />
  );
}

/**
 * 只读环图（D703）：SVG stroke-dasharray 画段，零图表依赖。
 * 分母取后端 total 与各段和二者较大值——不一致时差额留底轨（不静默补段，也不画成 0）。
 * 中心数值走 valueTestId，沿用原卡的数字锚点（不新造一把数）。
 */
function TrackRing({ total, segs, label, value, valueTestId, sub, testIdPrefix }: {
  total: number;
  segs: { key: string; count: number; color: string }[];
  label: string;
  value: ReactNode;
  valueTestId?: string;
  sub?: ReactNode;
  testIdPrefix: string;
}) {
  const SIZE = 148;
  const R = 56;
  const SW = 14;
  const C = 2 * Math.PI * R;
  const denom = Math.max(total, segs.reduce((s, x) => s + x.count, 0), 1);
  let offset = 0;
  return (
    <div style={{ position: "relative", width: SIZE, height: SIZE, flex: "0 0 auto" }}>
      <svg width={SIZE} height={SIZE} viewBox={"0 0 " + SIZE + " " + SIZE} role="img" aria-label={label}>
        <circle cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none" stroke="var(--tp-split)" strokeWidth={SW} />
        {segs.map((s) => {
          if (s.count <= 0) return null;
          const len = (s.count / denom) * C;
          const el = (
            <circle key={s.key} data-testid={testIdPrefix + "-seg-" + s.key}
              cx={SIZE / 2} cy={SIZE / 2} r={R} fill="none"
              stroke={s.color} strokeWidth={SW}
              strokeDasharray={len + " " + (C - len)} strokeDashoffset={-offset}
              transform={"rotate(-90 " + SIZE / 2 + " " + SIZE / 2 + ")"} />
          );
          offset += len;
          return el;
        })}
      </svg>
      <div style={{ position: "absolute", inset: 0, display: "flex", flexDirection: "column",
        alignItems: "center", justifyContent: "center", textAlign: "center", pointerEvents: "none" }}>
        <span className="tp-text-xs tp-tertiary">{label}</span>
        <span data-testid={valueTestId} style={{ fontSize: "var(--tp-fs-display-sm)",
          lineHeight: 1, fontWeight: 600 }}>{value}</span>
        {sub ? <span className="tp-text-xs tp-tertiary">{sub}</span> : null}
      </div>
    </div>
  );
}

function TrackOwnerBars({ items, total }: {
  items: { user_id: string | null; name: string; count: number }[];
  total: number;
}) {
  // 柱长按「占未回收功能用例总数的百分比」量，不是把最大一项拉满：否则 TOP1 永远满格，
  // 读图的人会把 7/12 看成 100%。分母取后端 total（可能含长尾，柱短是如实的）。
  const denom = Math.max(total, 1);
  return (
    <div data-testid="tk-owner-bars" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
      {items.map((it) => {
        const key = it.user_id ?? "__unowned__";
        const pct = Math.min(100, (it.count / denom) * 100);
        return (
          <div key={key} data-testid={"tk-owner-bar-" + key}
            style={{ display: "flex", alignItems: "center", gap: "var(--tp-gap-sm)" }}>
            <span className="tp-text-xs tp-secondary"
              style={{ flex: "0 0 96px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
              {it.user_id === null ? "未定责" : (it.name || it.user_id)}
            </span>
            <span style={{ flex: 1, height: 12, background: "var(--tp-bg-inset)",
              borderRadius: "var(--tp-radius-xs)", overflow: "hidden" }}>
              <span style={{ display: "block", height: "100%", width: pct + "%",
                background: "var(--tp-primary-500)", borderRadius: "var(--tp-radius-xs)" }} />
            </span>
            <span className="tp-text-xs" style={{ flex: "0 0 32px", textAlign: "right" }}
              data-testid={"tk-owner-bar-count-" + key}>{it.count}</span>
          </div>
        );
      })}
    </div>
  );
}

function TrackBody() {
  const nav = useNavigate();
  const { project, user } = useAuth();
  const pid = project!.id;
  const perms = patternsForProject(project, user?.is_system_admin);
  const noGate = !can(perms, "track:read");
  const canCloseTask = can(perms, "schedule:task:update");

  const [bug, setBug] = useState<TrackBugOut | null>(null);
  const [bugErr, setBugErr] = useState(false);
  const [rel, setRel] = useState<TrackRelevanceOut | null>(null);
  const [relErr, setRelErr] = useState(false);
  const [fail, setFail] = useState<TrackFailedOut | null>(null);
  const [failErr, setFailErr] = useState(false);
  // G13 八块新卡各自一份「数据 + 请求失败位」——独立降级的前提是独立状态。
  const [prio, setPrio] = useState<TrackPriorityOut | null>(null);
  const [prioErr, setPrioErr] = useState(false);
  const [cov, setCov] = useState<TrackCoverageOut | null>(null);
  const [covErr, setCovErr] = useState(false);
  const [own, setOwn] = useState<TrackOwnerOut | null>(null);
  const [ownErr, setOwnErr] = useState(false);
  const [rrate, setRrate] = useState<TrackReviewRateOut | null>(null);
  const [rrateErr, setRrateErr] = useState(false);
  const [mrev, setMrev] = useState<TrackMyReviewOut | null>(null);
  const [mrevErr, setMrevErr] = useState(false);
  const [pas, setPas] = useState<TrackPassRateOut | null>(null);
  const [pasErr, setPasErr] = useState(false);
  const [ftop, setFtop] = useState<TrackFailedTopOut | null>(null);
  const [ftopErr, setFtopErr] = useState(false);
  const [sch, setSch] = useState<TrackSchedulesOut | null>(null);
  const [schErr, setSchErr] = useState(false);
  // ⑫ 用例维护趋势（近 7 天新建/更新）
  const [maint, setMaint] = useState<TrackCaseMaintenanceOut | null>(null);
  const [maintErr, setMaintErr] = useState(false);
  // ⑬ 评审列表（我评审的 / 我创建的）
  const [revScope, setRevScope] = useState<"reviewer" | "creator">("reviewer");
  const [revPage, setRevPage] = useState(1);
  const [revSize, setRevSize] = useState(10);
  const [rev, setRev] = useState<TrackReviewListOut | null>(null);
  const [revErr, setRevErr] = useState(false);
  const [closingId, setClosingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (noGate) return;   // 没有进门位就不打这些请求：画一句说明，不拿 0 冒充实测
    setBugErr(false); setRelErr(false); setFailErr(false);
    setPrioErr(false); setCovErr(false); setOwnErr(false); setRrateErr(false);
    setMrevErr(false); setPasErr(false); setFtopErr(false); setSchErr(false);
    setMaintErr(false);
    const settled = await Promise.allSettled([
      trackApi.bug(pid), trackApi.relevance(pid), trackApi.failedCases(pid),
      trackApi.priority(pid), trackApi.coverage(pid), trackApi.owner(pid),
      trackApi.reviewRate(pid), trackApi.myReview(pid), trackApi.passRate(pid),
      trackApi.failedTop(pid), trackApi.schedules(pid),
      trackApi.caseMaintenance(pid),
    ]);
    // 一条 rejected 只把自己置 err，别的一律不受影响（Promise.allSettled 的本意）。
    const apply = <T,>(
      res: PromiseSettledResult<T>,
      setData: (v: T | null) => void,
      setErr: (v: boolean) => void,
    ) => {
      setData(res.status === "fulfilled" ? res.value : null);
      setErr(res.status === "rejected");
    };
    apply(settled[0], setBug, setBugErr);
    apply(settled[1], setRel, setRelErr);
    apply(settled[2], setFail, setFailErr);
    apply(settled[3], setPrio, setPrioErr);
    apply(settled[4], setCov, setCovErr);
    apply(settled[5], setOwn, setOwnErr);
    apply(settled[6], setRrate, setRrateErr);
    apply(settled[7], setMrev, setMrevErr);
    apply(settled[8], setPas, setPasErr);
    apply(settled[9], setFtop, setFtopErr);
    apply(settled[10], setSch, setSchErr);
    apply(settled[11], setMaint, setMaintErr);
  }, [pid, noGate]);

  // ⑬ 评审表独立取数（换 scope/翻页只重取这张表，不重刷整页）
  useEffect(() => {
    if (noGate) return;
    let alive = true;
    setRevErr(false);
    trackApi.reviewList(pid, revScope, revPage, revSize)
      .then((r) => { if (alive) setRev(r); })
      .catch(() => { if (alive) { setRev(null); setRevErr(true); } });
    return () => { alive = false; };
  }, [pid, noGate, revScope, revPage, revSize]);

  useEffect(() => { void load(); }, [load]);

  async function closeTask(id: string): Promise<void> {
    setClosingId(id);
    try {
      await patch("/schedule-tasks/" + encodeURIComponent(id), { project_id: pid, enabled: 0 });
      const next = await trackApi.schedules(pid);
      setSch(next);
    } catch { /* client 已 toast */ } finally { setClosingId(null); }
  }

  if (noGate) {
    return (
      <Card size="small" data-testid="track-no-gate">
        <EmptyState variant="locked" testId="track-no-gate-body"
          title="缺少 track:read 权限，本页统计不可见" />
      </Card>
    );
  }

  const bugDeg = degradeText(bugErr, bug?.state);
  const relDeg = degradeText(relErr, rel?.state);
  const failDeg = degradeText(failErr, fail?.state);
  const prioDeg = degradeText(prioErr, prio?.state);
  const covDeg = degradeText(covErr, cov?.state);
  const ownDeg = degradeText(ownErr, own?.state);
  const rrateDeg = degradeText(rrateErr, rrate?.state);
  const mrevDeg = degradeText(mrevErr, mrev?.state);
  const pasDeg = degradeText(pasErr, pas?.state);
  const ftopDeg = degradeText(ftopErr, ftop?.state);
  const schDeg = degradeText(schErr, sch?.state);
  const maintDeg = degradeText(maintErr, maint?.state);
  const revDeg = degradeText(revErr, rev?.state);
  const maintItems = Array.isArray(maint?.items) ? maint.items : [];
  const maintMax = Math.max(1, ...maintItems.map((b) => Math.max(b.created, b.updated)));
  const revItems = Array.isArray(rev?.items) ? rev.items : [];

  return (
    <div data-testid="track-body">
      <Row gutter={[16, 16]}>

        {/* ══ D703：MS 首页四卡（等级环图 / 关联环图 / 缺陷状态环图 / 责任人柱状图）══ */}
        <Col xs={24} lg={12} style={{ display: "flex" }}>
          <Card size="small" style={{ flex: 1 }} title="用例数量统计" data-testid="tk-prio"
            extra={<Typography.Text type="secondary" className="tp-text-sm">未回收功能用例 · 本仓四档 P0–P3</Typography.Text>}>
            {prioDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-prio-degrade">{prioDeg}</Typography.Text>
            ) : prio && (
              <>
                {/* D703：MS 首页的环形等级分布。数值锚点沿用原 tk-prio-*（环中心是合计）。 */}
                <div style={{ display: "flex", gap: "var(--tp-gap-lg)", alignItems: "center", flexWrap: "wrap" }}>
                  <TrackRing total={prio.total} testIdPrefix="tk-prio-ring"
                    label="用例数量" value={prio.total} valueTestId="tk-prio-total"
                    sub={"P0–P3 · 共 " + prio.total + " 条"}
                    segs={prio.buckets.map((bk) => ({ key: bk.level, count: bk.count,
                      color: PRIO_RING_COLOR[bk.level] ?? "var(--tp-text-3)" }))} />
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 120 }}>
                    {prio.buckets.map((bk) => (
                      <span key={bk.level} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <LegendDot color={PRIO_RING_COLOR[bk.level] ?? "var(--tp-text-3)"} />
                        <span className="tp-text-sm tp-secondary">{bk.level}</span>
                        <span className="tp-text-sm" data-testid={"tk-prio-" + bk.level}>{bk.count}</span>
                      </span>
                    ))}
                  </div>
                </div>
                {prio.out_of_vocab.length > 0 && (
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-prio-ooV">
                    另有等级 {prio.out_of_vocab.join(" / ")} 不在词表内（存量行如实计数，不并进四档）
                  </Typography.Text>
                )}
              </>
            )}
            {/* D723：MS 用例数量统计卡上的「评审率 / 评审通过率」。前者直接回显 /track/review-rate
                （分母＝进入评审的用例行，口径仍在下方评审率卡）；后者本仓没有聚合端点（评审列表只有
                当前登录人的结论分布，不能当全量分母），画「—」并写明原因，不拿别处的数冒充。 */}
            {(rrate || rrateDeg) && (
              <div className="tp-statstrip" data-testid="tk-prio-review-strip" style={{ marginTop: 12 }}>
                {rrateDeg ? (
                  <Typography.Text type="secondary" className="tp-text-sm"
                    data-testid="tk-prio-review-degrade">{rrateDeg}</Typography.Text>
                ) : rrate && (
                  <>
                    <StatBlock size="md" label="评审率" value={rateText(rrate.rate)}
                      unit={rrate.rate === null ? undefined : "%"} testId="tk-prio-review-rate" />
                    <StatBlock size="md" label="评审通过率" value="—"
                      hint="后端无评审通过率聚合，暂无法计算"
                      testId="tk-prio-review-pass-rate" />
                  </>
                )}
              </div>
            )}
          </Card>
        </Col>

        <Col xs={24} lg={12} style={{ display: "flex" }}>
          <Card size="small" style={{ flex: 1 }} title="关联用例数量统计" data-testid="tk-relevance"
            extra={<Tag data-testid="tk-relevance-note">内部 6 类 · 显 4 类</Tag>}>
            {relDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-relevance-degrade">{relDeg}</Typography.Text>
            ) : rel && (
              <>
                {/* D1222：MS「关联用例数量统计」一条关联都没有时仍画 148px 灰底环 + 四类图例 0，
                    不是换成一块空态提示文字（MS 首页截图 0 关联态）。灰底是 TrackRing 既有底轨，不画假分段。
                    D703：MS「关联用例数量统计」环形：四类占比；数值锚点沿用 tk-relevance-<type>。 */}
                <div style={{ display: "flex", gap: "var(--tp-gap-lg)", alignItems: "center", flexWrap: "wrap" }}>
                  <TrackRing total={relTotal(rel.buckets)} testIdPrefix="tk-relevance-ring"
                    label="关联用例" value={relTotal(rel.buckets)}
                    sub={"四类 · 共 " + relTotal(rel.buckets) + " 条"}
                    segs={relOrdered(rel.buckets).map((bk) => ({ key: bk.type, count: bk.count,
                      color: REL_RING_COLOR[bk.type] ?? "var(--tp-text-3)" }))} />
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, minWidth: 140 }}>
                    {relOrdered(rel.buckets).map((bk) => (
                      <span key={bk.type} style={{ display: "flex", alignItems: "center", gap: 6 }}>
                        <LegendDot color={REL_RING_COLOR[bk.type] ?? "var(--tp-text-3)"} />
                        <span className="tp-text-sm tp-secondary">{bk.label}</span>
                        <span className="tp-text-sm" data-testid={"tk-relevance-" + bk.type}>{bk.count}</span>
                      </span>
                    ))}
                  </div>
                </div>
                {/* 判定条件是「一条关联都没有」而不是「buckets 为空」：后端那 4 张卡恒出
                    （TRACK_DISPLAY_TYPES，count 可为 0），undisplayed 只收 count>0 的隐藏类，
                    两者同时为 0 才是真没有。这句说明不再独占一块空态，挂在图下方，锚点保留给读屏与测试。 */}
                {relTotal(rel.buckets) === 0 && rel.undisplayed.length === 0 && (
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-relevance-empty"
                    style={{ position: "absolute", width: 1, height: 1, margin: -1, padding: 0, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap", border: 0 }}>
                    本项目的计划里还没有关联任何用例
                  </Typography.Text>
                )}
                {rel.undisplayed.length > 0 && (
                  <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-relevance-undisp">
                    另有内部类型 {rel.undisplayed.join(" / ")} 不在本页四类里（如实回显，不假装能画）
                  </Typography.Text>
                )}
              </>
            )}
            {/* D723：MS 关联用例数量统计卡上的「覆盖率」。回显 /track/coverage 的同一点值
                （分母＝未回收功能用例，口径在同名自动化覆盖率卡），不另算一份。 */}
            {cov && !covDeg && (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-relevance-coverage-rate"
                style={{ display: "block", marginTop: 8 }}>
                覆盖率 {rateText(cov.rate)}{cov.rate === null ? "" : "%"}（与下方自动化覆盖率同源）
              </Typography.Text>
            )}
          </Card>
        </Col>

        <Col xs={24} lg={12} style={{ display: "flex" }}>
          <Card size="small" style={{ flex: 1 }} title="测试计划遗留缺陷统计" data-testid="tk-bug"
            extra={<Typography.Text type="secondary" className="tp-text-sm">未回收 · 项目全域</Typography.Text>}>
            {bugDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-bug-degrade">{bugDeg}</Typography.Text>
            ) : bug && (
              <>
                {/* 2026-12-04 模块分隔审计：这里原是「卡里再放三张卡」（双层边框 + 两块白底压白底），
                    一屏里第一眼看到的是两个相框而不是三个数。指标属于「卡内的一组」，
                    按分隔规矩应走底色（.tp-statstrip 的竖线 + 无边框），不再各套一张卡。
                    条要**横跨整张卡**：只占 3/8 宽时右侧空出一大块，竖线又短，读起来像残表。 */}
                {/* D1134：按这条自身的容器宽换行，不看视口——同样 1024 宽，侧栏展开时条宽 382
                    四格每格 95.5（内容宽 63）「100.0」+「%」值行要 72，溢出 9px 顶到分隔线；
                    收起时 435 却装得下，1152/1280/1440 也都原来就够。所以用容器查询把 ≤419 的
                    那一档退回 2×2（190 最小列，同 tp-statstrip--wrap 口径），其余档原样一行
                    四格 + 竖线。阈值推导与 8 档实测见 styles.css 的 D1134 注释。 */}
                <div className="tp-bugstrip">
                  <div className="tp-statstrip" data-testid="tk-bug-strip">
                    {/* 下钻（L-2）：总数→/defects；未结→/defects?unclosed=1（后端 DefectListIn.unclosed
                        与 track_bug.unclosed 同一把尺 DEFECT_END_STATUSES）。遗留率/本周新建没有对应
                        过滤维度，不挂假链接。 */}
                    <StatBlock size="md" label="缺陷总数" value={bug.total} testId="tk-bug-total"
                      to="/defects" />
                    <StatBlock size="md" label="未结" value={bug.unclosed} testId="tk-bug-unclosed"
                      to="/defects?unclosed=1" />
                    <StatBlock size="md" label="遗留率" value={rateText(bug.residual_rate)}
                      unit={bug.residual_rate === null ? undefined : "%"} testId="tk-bug-residual" />
                    <StatBlock size="md" label="本周新建" value={bug.this_week} testId="tk-bug-week" />
                  </div>
                </div>
                {bug.statuses.length > 0 && (
                  <div style={{ display: "flex", gap: "var(--tp-gap-lg)", alignItems: "center",
                    flexWrap: "wrap", marginTop: 16 }}>
                    {/* D703：MS「测试计划遗留缺陷统计」环形。图形按 by_status 实见值画，中心为未结数
                        （与「未结」指标同数，不另造数）；数值锚点仍在上面的 statstrip。 */}
                    <TrackRing total={bug.total} testIdPrefix="tk-bug-ring"
                      label="遗留缺陷" value={bug.unclosed} sub={"未结 / 共 " + bug.total + " 条"}
                      segs={Object.entries(bug.by_status).sort((x, y) => y[1] - x[1]).map(([s, n]) => ({
                        key: s, count: n,
                        color: BUG_STATUS_RING_COLOR[s] ?? "var(--tp-text-3)",
                      }))} />
                    <Space size={8} wrap data-testid="tk-bug-statuses">
                      {Object.entries(bug.by_status).sort((x, y) => y[1] - x[1]).map(([s, n]) => (
                        <Tag key={s} data-testid={"tk-bug-status-" + s} style={{ cursor: "pointer" }}
                          onClick={() => nav("/defects?status=" + encodeURIComponent(s))}
                          title={"查看状态为 " + s + " 的缺陷"}>{s} · {n}</Tag>
                      ))}
                    </Space>
                  </div>
                )}
              </>
            )}
          </Card>
        </Col>

        <Col xs={24} lg={12} style={{ display: "flex" }}>
          <Card size="small" style={{ flex: 1 }} title="用例责任人分布" data-testid="tk-owner"
            extra={<Typography.Text type="secondary" className="tp-text-sm">未回收功能用例 · 按用例数 TOP 10</Typography.Text>}>
            {ownDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-owner-degrade">{ownDeg}</Typography.Text>
            ) : own && own.items.length === 0 ? (
              // D417 账上正当无把手：本页只读摘要卡（TOP 10 分布），新建入口在功能用例页，
              // 挂在这里等于把「去别处建数据」伪装成本卡的行动。
              <EmptyState testId="tk-owner-empty" title="还没有未回收的功能用例" />
            ) : own && (
              <>
                {/* D703：MS 的「用例责任人分布」是柱状图。本页用同源 own.items 画水平柱
                    （不引图表库）；每根柱的数值与占比分母 total 都在柱标与指纹里。 */}
                <TrackOwnerBars items={own.items} total={own.total} />
                <Table<TrackOwnerOut["items"][number]> size="small" rowKey={(r) => r.user_id ?? "__unowned__"}
                  data-testid="tk-owner-table" pagination={false} dataSource={own.items}
                  columns={[
                    { title: "责任人", key: "n", render: (_, r) => r.user_id === null ? "未定责" : (r.name || r.user_id) },
                    { title: "用例数", dataIndex: "count", key: "c", width: 90 },
                  ]} />
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-owner-total">
                  共 {own.total} 条用例；榜外长尾 {own.other_count} 条（TOP 之外的如实合计，不是 0）
                </Typography.Text>
              </>
            )}
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="过去7天测试计划失败用例TOP 10" data-testid="tk-ftop"
            extra={<Tag data-testid="tk-ftop-note">历史累计 · 不含 debug</Tag>}>
            {ftopDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-ftop-degrade">{ftopDeg}</Typography.Text>
            ) : ftop && ftop.items.length === 0 ? (
              // D417 账上正当无把手：只读 TOP 榜（历史累计），本页无「造失败记录」的动作。
              <EmptyState testId="tk-ftop-empty" title="还没有失败过的执行记录" />
            ) : ftop && (
              <>
                <Table<TrackFailedTopOut["items"][number]> size="small"
                  rowKey={(r) => r.subject_type + ":" + r.subject_id}
                  data-testid="tk-ftop-table" pagination={false} dataSource={ftop.items}
                  columns={[
                    // D723：MS「过去7天测试计划失败用例TOP 10」5 列。排名＝后端已按 (-次数, 类型, id)
                    // 排好序的当前行序（index+1），不另造名次；后端窗口是历史累计、非过去 7 天，
                    // 由卡内 note 原样点名，别把「过去7天」误读成数据已经被裁过窗。
                    { title: "排名", key: "rank", width: 60,
                      render: (_: unknown, __: TrackFailedTopOut["items"][number], i: number) => i + 1 },
                    { title: "用例名称", dataIndex: "subject_name", key: "n" },
                    { title: "用例类型", dataIndex: "subject_type", key: "t", width: 120,
                      render: (t: string) => <Tag>{t}</Tag> },
                    // 后端 TrackFailedTopItem 只有 subject_type/subject_id/subject_name/fail_count，
                    // 没有所属计划字段，也不做 join 猜；画「—」并在卡底写明，不编。
                    { title: "所属测试计划", key: "plan", width: 120,
                      render: (_: unknown, r: TrackFailedTopOut["items"][number]) => (
                        <span data-testid={"tk-ftop-plan-" + r.subject_id}>—</span>) },
                    { title: "失败次数", dataIndex: "fail_count", key: "c", width: 100 },
                  ]} />
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-ftop-total">
                  共 {ftop.subject_total} 个对象失败过 {ftop.exec_total} 次（查询时聚合的历史执行次数，
                  与上方「当前失败态」是两把尺）
                </Typography.Text>
                {/* D723 诚实占位：后端 /track/failed-top 只回 subject_type/subject_id/subject_name/
                    fail_count，无「所属测试计划」字段（run_record 未存 plan，不凭名字猜关联）。 */}
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-ftop-plan-note"
                  style={{ display: "block" }}>
                  所属测试计划：当前后端聚合未返回该字段，暂无法显示（占位「—」，不猜关联）。
                </Typography.Text>
                {/* D723 口径提示：标题对齐 MS「过去7天…」，但本仓 /track/failed-top 是历史累计
                    全窗聚合，没有 7 天时间窗参数——必须在卡面写明，不能让标题替数据改口径。 */}
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-ftop-window-note"
                  style={{ display: "block" }}>
                  口径说明：本仓该榜为历史累计（后端未按 7 天窗口裁剪），不是严格的「过去7天」；标题沿用 MS 版式。
                </Typography.Text>
              </>
            )}
          </Card>
        </Col>

        {/* ⑬ 评审列表（我评审的 / 我创建的）：只列当前登录人的评审，行名进 /reviews/:id。 */}
        <Col span={24}>
          <Card size="small" title="用例评审" data-testid="tk-reviewlist"
            extra={<Space size={8}>
              <Button size="small" type={revScope === "reviewer" ? "primary" : "default"}
                data-testid="tk-reviewlist-scope-reviewer"
                onClick={() => { setRevScope("reviewer"); setRevPage(1); }}>我评审的</Button>
              <Button size="small" type={revScope === "creator" ? "primary" : "default"}
                data-testid="tk-reviewlist-scope-creator"
                onClick={() => { setRevScope("creator"); setRevPage(1); }}>我创建的</Button>
              <Typography.Text type="secondary" className="tp-text-sm">当前登录人</Typography.Text>
            </Space>}>
            {revDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-reviewlist-degrade">
                {revDeg}
              </Typography.Text>
            ) : rev && revItems.length === 0 ? (
              <EmptyState testId="tk-reviewlist-empty"
                title={revScope === "reviewer" ? "没有指派我评审的评审" : "我还没有创建过评审"} />
            ) : rev ? (
              <>
                <Table<TrackReviewItem> size="small" rowKey={(r) => r.id}
                  data-testid="tk-reviewlist-table" pagination={false} dataSource={revItems}
                  columns={[
                    // D723：MS「用例评审」首列序号＝后端评审单自带的 num（不按页内 index 另编号）。
                    { title: "序号", dataIndex: "num", key: "num", width: 60,
                      render: (v: number, r: TrackReviewItem) => (
                        <span data-testid={"tk-reviewlist-num-" + r.id}>{v}</span>) },
                    { title: "名称", key: "n",
                      render: (_, r) => (
                        <a data-testid={"tk-reviewlist-name-" + r.id}
                          onClick={() => nav("/reviews/" + r.id)}>{r.name}</a>) },
                    { title: "状态", key: "st", width: 110,
                      render: (_, r) => {
                        const sm = REVIEW_STATUS_META[r.status];
                        const gm = REVIEW_STAGE_META[r.stage];
                        return <Space size={4} wrap>
                          <Tag color={sm?.color} data-testid={"tk-reviewlist-status-" + r.id}>
                            {sm?.label ?? r.status}
                          </Tag>
                          {gm && <Tag data-testid={"tk-reviewlist-stage-" + r.id}>{gm.label}</Tag>}
                        </Space>;
                      } },
                    { title: "创建人", dataIndex: "creator_name", key: "cb", width: 100,
                      render: (v: string) => v || "—" },
                    { title: "评审人", key: "rv", width: 180,
                      render: (_, r) => (r.reviewer_names?.length ? r.reviewer_names.join("、") : "—") },
                    { title: "结果分布", key: "dist", width: 220,
                      render: (_, r) => (
                        <Space size={4} wrap data-testid={"tk-reviewlist-dist-" + r.id}>
                          <Tag color="green">通过 {r.pass_count}</Tag>
                          <Tag color="red">不通过 {r.fail_count}</Tag>
                          <Tag>待评审 {r.pending_count}</Tag>
                          {r.other_count > 0 && <Tag>其他 {r.other_count}</Tag>}
                        </Space>) },
                    { title: "用例数", dataIndex: "case_count", key: "cc", width: 80 },
                  ]} />
                <ListPager current={revPage} pageSize={revSize} total={rev.total}
                  onPage={setRevPage}
                  onPageSize={(s) => { setRevSize(s); setRevPage(1); }} />
              </>
            ) : null}
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="运行中的定时任务" data-testid="tk-schedule"
            extra={<Space size={8}>
              <Typography.Text type="secondary" className="tp-text-sm">本仓无「运行中」瞬时态 · 列表为启用中 + 最近回执</Typography.Text>
              <Button size="small" type="link" data-testid="tk-schedule-drill"
                onClick={() => nav("/schedules")}>打开调度</Button>
            </Space>}>
            {schDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-schedule-degrade">{schDeg}</Typography.Text>
            ) : sch && sch.items.length === 0 ? (
              // D417 账上正当无把手：只读摘要卡，新建定时任务住在调度页，不在本卡。
              <EmptyState testId="tk-schedule-empty" title="没有启用中的定时任务" />
            ) : sch && (
              <>
                <Table<TrackSchedulesOut["items"][number]> size="small" rowKey={(r) => r.id}
                  data-testid="tk-schedule-table" pagination={false} dataSource={sch.items}
                  columns={[
                    // D723：MS「运行中的定时任务」7 列 + 条件操作列（有 schedule:task:update 才出）。
                    // 序号按后端已定的 updated_at 倒序行序编号（index+1，不另排序）；「任务类型」
                    // 沿用原「对象」列的内容（subject_type + subject_id 前 8 位，锚点不变，仍能
                    // 认到具体对象）；「运行规则」＝cron 原文；「任务状态」＝最近回执三态。
                    { title: "序号", key: "rank", width: 60,
                      render: (_: unknown, __: TrackSchedulesOut["items"][number], i: number) => i + 1 },
                    { title: "名称", dataIndex: "name", key: "n" },
                    { title: "任务类型", key: "s", width: 110,
                      render: (_, r) => (
                        <span data-testid={"tk-schedule-subject-" + r.id}>
                          {r.subject_type + (r.subject_id ? " · " + r.subject_id.slice(0, 8) : "")}
                        </span>) },
                    { title: "运行规则", dataIndex: "cron", key: "c", width: 120,
                      render: (v: string) => <code>{v}</code> },
                    { title: "任务状态", key: "f", width: 200,
                      // 回执三态如实画：null＝从没触发过（不代表失败），true/false＝最近一次成败
                      render: (_, r) => r.last_ok === null
                        ? <Tag data-testid={"tk-schedule-ok-" + r.id}>从没触发</Tag>
                        : <Tag color={r.last_ok ? "success" : "error"} data-testid={"tk-schedule-ok-" + r.id}>
                            {r.last_ok ? "成" : "败"}{r.last_fired_at ? " · " + r.last_fired_at : ""}
                            {r.consecutive_failures > 0 ? ` · 连败 ${r.consecutive_failures}` : ""}
                          </Tag> },
                    // D723 诚实占位：TrackScheduleItem 只有 id/name/subject_type/subject_id/cron/
                    // last_fired_at/last_ok/consecutive_failures，没有 next_run 与 creator；
                    // schedule 表也没有下回触发时刻的快照，画「—」不猜。
                    { title: "下次执行时间", key: "next", width: 110,
                      render: (_, r) => <span data-testid={"tk-schedule-next-" + r.id}>—</span> },
                    { title: "创建人", key: "creator", width: 80,
                      render: (_, r) => <span data-testid={"tk-schedule-creator-" + r.id}>—</span> },
                    ...(canCloseTask ? [{ title: "操作", key: "ops", width: 88,
                      render: (_: unknown, r: TrackSchedulesOut["items"][number]) => (
                        <Button size="small" danger loading={closingId === r.id}
                          data-testid={"tk-schedule-close-" + r.id}
                          onClick={() => void closeTask(r.id)}>关闭</Button>
                      ) }] : []),
                  ]} />
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-schedule-total">
                  启用中 {sch.enabled_total} 个（榜上列最近更新的 {sch.items.length} 个）
                </Typography.Text>
                {/* D723 诚实占位说明：MS 的「下次执行时间 / 创建人」本仓 schedule 表没有该列。 */}
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-schedule-placeholder-note"
                  style={{ display: "block" }}>
                  下次执行时间 / 创建人：当前后端未返回这两个字段，占位「—」，不猜。
                </Typography.Text>
              </>
            )}
          </Card>
        </Col>

        {/* ══ 其余统计卡（G13 扩展；每卡独立请求独立降级，率类卡分母口径写在卡面正文）══ */}

        <Col span={24}>
          <Card size="small" title="计划里失败态的用例" data-testid="tk-failed">
            {failDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-failed-degrade">{failDeg}</Typography.Text>
            ) : fail && fail.items.length === 0 ? (
              <EmptyState testId="tk-failed-empty" title="当前计划里没有失败态的用例" />
            ) : fail ? (
              <>
                <Table<TrackFailedOut["items"][number]> size="small"
                  rowKey={(row) => row.id}
                  data-testid="tk-failed-table" pagination={{ pageSize: 10 }} dataSource={fail.items}
                  columns={[
                    { title: "类型", dataIndex: "subject_type", key: "t", width: 120,
                      render: (t: string) => <Tag data-testid={"tk-failed-type-" + t}>{t}</Tag> },
                    { title: "用例", dataIndex: "subject_name", key: "n" },
                    { title: "所在计划", dataIndex: "plan_name", key: "p", width: 180 },
                  ]} />
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-failed-total">
                  共 {fail.total} 条处于失败态
                </Typography.Text>
              </>
            ) : null}
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card size="small" title="自动化覆盖率" data-testid="tk-coverage">
            {covDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-coverage-degrade">{covDeg}</Typography.Text>
            ) : cov && (
              <>
                <div className="tp-statstrip">
                  <StatBlock size="md" label="覆盖率" value={rateText(cov.rate)}
                    unit={cov.rate === null ? undefined : "%"} testId="tk-coverage-rate" />
                  <StatBlock size="md" label="已挂自动化" value={cov.covered} testId="tk-coverage-covered" />
                </div>
                {/* 分母口径进正文（D10：不藏 tooltip）；「—」代表没有分母，不是 0%。 */}
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-coverage-denom">
                  分母＝未回收功能用例 {cov.case_total} 条{cov.case_total === 0 ? "（分母为 0，无率可画，「—」不代表 0%）" : ""}
                </Typography.Text>
              </>
            )}
          </Card>
        </Col>

        <Col xs={24} lg={12}>
          <Card size="small" title="用例评审率" data-testid="tk-review">
            {rrateDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-review-degrade">{rrateDeg}</Typography.Text>
            ) : rrate && (
              <>
                <div className="tp-statstrip">
                  <StatBlock size="md" label="评审率" value={rateText(rrate.rate)}
                    unit={rrate.rate === null ? undefined : "%"} testId="tk-review-rate" />
                  <StatBlock size="md" label="已出结论" value={rrate.reviewed} testId="tk-review-reviewed" />
                  <StatBlock size="md" label="仍待评审" value={rrate.pending} testId="tk-review-pending" />
                </div>
                {/* 分母口径进正文（D10：不藏 tooltip）——「进入评审的行」与「用例全集」是两个数。 */}
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-review-denom">
                  分母＝进入评审的用例行 {rrate.total} 条（是用例行、不是用例全集）
                  {rrate.total === 0 ? "；分母为 0，无率可画，「—」不代表 0%" : ""}
                </Typography.Text>
              </>
            )}
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="待我评审" data-testid="tk-myreview"
            extra={<Typography.Text type="secondary" className="tp-text-sm">当前登录人 · 我名下的待办</Typography.Text>}>
            {mrevDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-myreview-degrade">{mrevDeg}</Typography.Text>
            ) : mrev && (
              <div className="tp-statstrip">
                <StatBlock size="md" label="待我评审（评审数）" value={mrev.review_count} testId="tk-myreview-count" />
                <StatBlock size="md" label="待我评审（用例行数）" value={mrev.case_count} testId="tk-myreview-cases" />
              </div>
            )}
            {mrev && !mrevDeg && (
              <Button size="small" type="link" data-testid="tk-myreview-drill"
                onClick={() => nav("/reviews")}>打开评审列表</Button>
            )}
          </Card>
        </Col>

        {/* ⑫ 用例维护趋势：未回收功能用例近 7 天按上海日历日的新建/更新（两列不互斥）。 */}
        <Col span={24}>
          <Card size="small" title="用例维护趋势" data-testid="tk-maint"
            extra={<Typography.Text type="secondary" className="tp-text-sm">
              未回收功能用例 · 近 {maint?.days ?? 7} 天（上海日历日）
            </Typography.Text>}>
            {maintDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-maint-degrade">
                {maintDeg}
              </Typography.Text>
            ) : maint && maintItems.length === 0 ? (
              <EmptyState testId="tk-maint-empty" title="近 7 天没有功能用例维护记录" />
            ) : maint ? (
              <>
                <div className="tp-statstrip" data-testid="tk-maint-strip">
                  <StatBlock size="md" label="新建合计" value={maint.total_created} testId="tk-maint-total-created" />
                  <StatBlock size="md" label="更新合计" value={maint.total_updated} testId="tk-maint-total-updated" />
                </div>
                <Table<{ date: string; created: number; updated: number }> size="small"
                  rowKey={(r) => r.date} pagination={false} dataSource={maintItems}
                  data-testid="tk-maint-table"
                  columns={[
                    { title: "日期", dataIndex: "date", key: "d", width: 110,
                      render: (v: string) => (
                        <span data-testid={"tk-maint-date-" + v}>{v}</span>) },
                    { title: "新建", key: "c", width: 220,
                      render: (_, r) => (
                        <Space size={6}>
                          <span data-testid={"tk-maint-created-" + r.date}>{r.created}</span>
                          <span style={{ display: "inline-block", height: 8, minWidth: 2,
                            width: Math.round((r.created / maintMax) * 120),
                            background: "var(--tp-primary-400, #1677ff)", borderRadius: "var(--tp-radius-xs)" }} />
                        </Space>) },
                    { title: "更新", key: "u", width: 220,
                      render: (_, r) => (
                        <Space size={6}>
                          <span data-testid={"tk-maint-updated-" + r.date}>{r.updated}</span>
                          <span style={{ display: "inline-block", height: 8, minWidth: 2,
                            width: Math.round((r.updated / maintMax) * 120),
                            background: "var(--tp-primary-200, #91caff)", borderRadius: "var(--tp-radius-xs)" }} />
                        </Space>) },
                  ]} />
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-maint-note">
                  {maint.note}
                </Typography.Text>
              </>
            ) : null}
          </Card>
        </Col>

        <Col span={24}>
          <Card size="small" title="计划通过率" data-testid="tk-pass">
            {pasDeg ? (
              <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-pass-degrade">{pasDeg}</Typography.Text>
            ) : pas && (
              <>
                <div className="tp-statstrip">
                  <StatBlock size="md" label="通过率" value={rateText(pas.rate)}
                    unit={pas.rate === null ? undefined : "%"} testId="tk-pass-rate" />
                  <StatBlock size="md" label="通过（快照和）" value={pas.passed} testId="tk-pass-passed" />
                  <StatBlock size="md" label="失败（快照和）" value={pas.failed} hintTone={pas.failed > 0 ? "danger" : "default"}
                    hint="最近一次报告快照口径" testId="tk-pass-failed" />
                </div>
                <Typography.Text type="secondary" className="tp-text-sm" data-testid="tk-pass-denom">
                  分母＝{pas.plan_with_report}/{pas.plan_total} 个有报告计划的最近一次快照 total 之和（{pas.total} 条）；
                  没生成过报告的计划不进分母{pas.rate === null ? "，分母为 0 时无率可画，「—」不代表 0%" : ""}
                </Typography.Text>
                <Button size="small" type="link" data-testid="tk-pass-drill"
                  onClick={() => nav("/plan-reports")}>查看计划报告</Button>
              </>
            )}
          </Card>
        </Col>
      </Row>
    </div>
  );
}

export default function TrackPage() {
  return (
    <div data-testid="page-track" className="tp-fill-stack">
      <PageHead title="测试管理首页"
        desc="缺陷概览、用例关联/等级/覆盖率/责任人、评审率与待我评审、计划通过率、失败态与失败执行 TOP、启用中定时任务（这一页只汇总不改动任何东西，各块数字与对应列表页同口径）。" />
      <ProjectGate>
        <TrackBody />
      </ProjectGate>
    </div>
  );
}
