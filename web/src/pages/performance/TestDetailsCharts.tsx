// 报告「测试详情」8 组图表（P0-3，对齐 MS TestDetails）——纯 SVG，零新图表库。
// 数据全部来自同一次 detail 出参（time_series 逐桶 + request_stats 聚合），不重算：
//   ① 请求数（总/成功/失败/错误） ② 平均响应时间 ③ P90 响应时间（0129 新列，可空）
//   ④ 错误率（失败+错误 / 请求数，分母 0 的桶不画假 0） ⑤ 吞吐量 RPS
//   ⑥ 响应流量（response_bytes，可空） ⑦ 活跃线程（active_threads，可空）
//   ⑧ 响应码分布（request_stats[].status_counts 汇总的横向条形）
// 每组带「全选 / 取消 / 重置」系列开关；空指标如实说「未采集」，不画假平线。
import { useMemo, useState } from "react";
import { Button, Space, Tag, Typography } from "antd";
import type { PerfReportPoint } from "../../api/perfReport";

type Num = number | null | undefined;

type SeriesDef = {
  key: string;
  label: string;
  color: string;
  values: Num[];
};

type GroupDef = {
  key: string;
  title: string;
  unit: string;
  series: SeriesDef[];
};

const PALETTE = ["#1677ff", "#52c41a", "#ff4d4f", "#fa8c16", "#722ed1", "#13c2c2", "#eb2f96"];

function num(v: Num): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function buildGroups(points: PerfReportPoint[]): GroupDef[] {
  const n = points.length;
  const avgSeries: SeriesDef[] = [{
    key: "avg_ms", label: "平均耗时", color: PALETTE[0],
    values: points.map((p) => num(p.avg_ms)),
  }];
  const p90Values = points.map((p) => num(p.p90_ms));
  const bytesValues = points.map((p) => num(p.response_bytes));
  const threadValues = points.map((p) => num(p.active_threads));
  const errRate = points.map((p) => {
    const total = p.success + p.failed + p.error;
    return total > 0 ? ((p.failed + p.error) / total) * 100 : null;
  });
  return [
    {
      key: "requests", title: "请求数", unit: "次", series: [
        { key: "requests", label: "请求总数", color: PALETTE[0], values: points.map((p) => num(p.requests)) },
        { key: "success", label: "成功", color: PALETTE[1], values: points.map((p) => num(p.success)) },
        { key: "failed", label: "失败", color: PALETTE[2], values: points.map((p) => num(p.failed)) },
        { key: "error", label: "错误", color: PALETTE[3], values: points.map((p) => num(p.error)) },
      ],
    },
    { key: "avg", title: "平均响应时间", unit: "ms", series: avgSeries },
    {
      key: "p90", title: "P90 响应时间", unit: "ms",
      series: [{ key: "p90_ms", label: "P90", color: PALETTE[4], values: p90Values }],
    },
    {
      key: "errrate", title: "错误率", unit: "%",
      series: [{ key: "errrate", label: "错误率", color: PALETTE[2], values: errRate }],
    },
    {
      key: "rps", title: "吞吐量", unit: "req/s",
      series: [{ key: "rps", label: "RPS", color: PALETTE[0], values: points.map((p) => num(p.rps)) }],
    },
    {
      key: "bytes", title: "响应流量", unit: "bytes",
      series: [{ key: "response_bytes", label: "响应字节", color: PALETTE[5], values: bytesValues }],
    },
    {
      key: "threads", title: "活跃线程", unit: "个",
      series: [{ key: "active_threads", label: "活跃线程", color: PALETTE[6], values: threadValues }],
    },
  ].map((g) => ({ ...g, series: g.series.map((s) => ({ ...s, values: s.values.slice(0, n) })) }));
}

function SeriesChart(props: {
  group: GroupDef; points: PerfReportPoint[]; visible: Set<string>;
}) {
  const { group, points, visible } = props;
  const shown = group.series.filter((s) => visible.has(s.key));
  if (!points.length) {
    return (
      <Typography.Text type="secondary" className="tp-text-sm"
        data-testid={`perf-chart-${group.key}-empty`}>
        暂无逐秒采样（本次没有产出时间序列）
      </Typography.Text>
    );
  }
  if (!shown.length) {
    return (
      <Typography.Text type="secondary" className="tp-text-sm"
        data-testid={`perf-chart-${group.key}-none`}>
        已取消全部系列（点「重置」恢复默认）
      </Typography.Text>
    );
  }
  const allVals = shown.flatMap((s) => s.values).filter((v): v is number => v !== null);
  if (!allVals.length) {
    return (
      <Typography.Text type="secondary" className="tp-text-sm"
        data-testid={`perf-chart-${group.key}-uncollected`}>
        该指标未采集（存量报告未记录此维度，不画 0 冒充测量值）
      </Typography.Text>
    );
  }
  const W = 640, H = 150, PAD = 24;
  const max = Math.max(1e-9, ...allVals);
  const stepX = points.length > 1 ? (W - PAD * 2) / (points.length - 1) : 0;
  const h = H - PAD * 2;
  const xAt = (i: number): number => PAD + (points.length > 1 ? i * stepX : (W - PAD * 2) / 2);
  const yAt = (v: number): number => H - PAD - (Math.max(0, v) / max) * h;

  return (
    <svg viewBox={`0 0 ${W} ${H}`} width="100%" height={H} role="img"
      aria-label={`${group.title}图`} data-testid={`perf-chart-${group.key}`}>
      <line x1={PAD} y1={H - PAD} x2={W - PAD} y2={H - PAD} stroke="#bbb" strokeWidth={1} />
      <text x={PAD} y={PAD - 8} fontSize={11} fill="#888">
        峰值 {max.toFixed(max >= 100 ? 0 : 1)} {group.unit}
      </text>
      {shown.map((s) => {
        // 逐段折线：null 处断线（分母 0 / 未采集的桶不画假 0）。
        const segments: Array<Array<{ x: number; y: number }>> = [];
        let cur: Array<{ x: number; y: number }> = [];
        s.values.forEach((raw, i) => {
          if (raw === null || raw === undefined) {
            if (cur.length) segments.push(cur);
            cur = [];
            return;
          }
          cur.push({ x: xAt(i), y: yAt(raw) });
        });
        if (cur.length) segments.push(cur);
        return (
          <g key={s.key} data-testid={`perf-chart-${group.key}-series-${s.key}`}>
            {segments.map((seg, si) => (
              seg.length === 1
                ? <circle key={si} cx={seg[0].x} cy={seg[0].y} r={2.5} fill={s.color} />
                : <polyline key={si} fill="none" stroke={s.color} strokeWidth={1.8}
                    points={seg.map((p) => `${p.x},${p.y}`).join(" ")} />
            ))}
          </g>
        );
      })}
      <text x={PAD} y={H - 6} fontSize={11} fill="#888">第 {points[0].second}s</text>
      <text x={W - PAD} y={H - 6} fontSize={11} fill="#888" textAnchor="end">
        第 {points[points.length - 1].second}s
      </text>
    </svg>
  );
}

/** ⑧ 响应码分布：把 request_stats 里每个 label 的 status_counts 汇总成横向条形。 */
function StatusCodeBars(props: { stats: Array<Record<string, unknown>>; visible: Set<string> }) {
  const { stats, visible } = props;
  const counts = new Map<string, number>();
  for (const row of stats) {
    const sc = row.status_counts;
    if (!sc || typeof sc !== "object") continue;
    for (const [code, v] of Object.entries(sc as Record<string, unknown>)) {
      if (typeof v !== "number") continue;
      counts.set(code, (counts.get(code) ?? 0) + v);
    }
  }
  const rows = Array.from(counts.entries()).sort((a, b) => b[1] - a[1]);
  if (!rows.length) {
    return (
      <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-chart-codes-empty">
        没有状态码分布（存量报告或未产出请求级明细）
      </Typography.Text>
    );
  }
  const shown = rows.filter(([code]) => visible.has(code));
  if (!shown.length) {
    return (
      <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-chart-codes-none">
        已取消全部系列（点「重置」恢复默认）
      </Typography.Text>
    );
  }
  const total = rows.reduce((acc, [, c]) => acc + c, 0);
  return (
    <div data-testid="perf-chart-codes">
      {shown.map(([code, count], i) => (
        <div key={code} data-testid={"perf-code-bar-" + code} style={{ marginBottom: 6 }}>
          <Space size={8}>
            <Tag color={code === "200" ? "green" : code === "error" ? "red" : "blue"}>{code}</Tag>
            <Typography.Text>{count} 次</Typography.Text>
            <Typography.Text type="secondary" className="tp-text-sm">
              {total > 0 ? ((count / total) * 100).toFixed(2) + "%" : "—"}
            </Typography.Text>
          </Space>
          <div style={{ height: 8, background: "rgba(0,0,0,0.06)", borderRadius: "var(--tp-radius-sm)" }}>
            <div style={{ height: 8, width: `${total > 0 ? (count / total) * 100 : 0}%`,
              background: PALETTE[i % PALETTE.length] }} />
          </div>
        </div>
      ))}
    </div>
  );
}

export default function TestDetailsCharts(props: {
  points: PerfReportPoint[];
  requestStats: Array<Record<string, unknown>>;
}) {
  const { points, requestStats } = props;
  const groups = useMemo(() => buildGroups(points), [points]);
  const statusKeys = useMemo(() => {
    const set = new Set<string>();
    for (const row of requestStats) {
      const sc = row.status_counts;
      if (sc && typeof sc === "object") for (const k of Object.keys(sc as Record<string, unknown>)) set.add(k);
    }
    return Array.from(set).sort();
  }, [requestStats]);
  // 每个图组各自维护可见系列集合（默认全选）；重置 = 回到全选。
  const [hidden, setHidden] = useState<Record<string, Set<string>>>({});
  const [hiddenCodes, setHiddenCodes] = useState<Set<string>>(() => new Set());

  const visibleOf = (g: GroupDef): Set<string> =>
    new Set(g.series.map((s) => s.key).filter((k) => !(hidden[g.key]?.has(k) ?? false)));
  const setVisible = (key: string, next: Set<string>): void => {
    setHidden((old) => ({ ...old, [key]: next }));
  };
  const visibleCodes = new Set(statusKeys.filter((k) => !hiddenCodes.has(k)));

  return (
    <div data-testid="perf-testdetails">
      <Typography.Text type="secondary" className="tp-text-sm" data-testid="perf-testdetails-note"
        style={{ display: "block", marginBottom: 10 }}>
        测试详情按 8 组指标展示逐桶曲线与状态码分布；数据直读本次报告，未采集的维度如实标注，不画假 0。
      </Typography.Text>
      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))", gap: 12 }}>
        {groups.map((g) => {
          const visible = visibleOf(g);
          const allKeys = g.series.map((s) => s.key);
          const hideAll = new Set(allKeys);
          return (
            <div key={g.key} data-testid={"perf-chart-group-" + g.key}
              style={{ border: "1px solid var(--tp-split)", borderRadius: "var(--tp-radius-sm)", padding: 10 }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
                <Typography.Text strong>{g.title}（{g.unit}）</Typography.Text>
                <Space size={2}>
                  <Button size="small" type="link" data-testid={`perf-chart-${g.key}-all`}
                    onClick={() => setVisible(g.key, new Set())}>全选</Button>
                  <Button size="small" type="link" data-testid={`perf-chart-${g.key}-none`}
                    onClick={() => setVisible(g.key, hideAll)}>取消</Button>
                  <Button size="small" type="link" data-testid={`perf-chart-${g.key}-reset`}
                    onClick={() => setVisible(g.key, new Set())}>重置</Button>
                </Space>
              </div>
              <Space size={4} wrap style={{ marginBottom: 4 }}>
                {g.series.map((s) => {
                  const on = visible.has(s.key);
                  return (
                    <Button key={s.key} size="small" type={on ? "default" : "dashed"}
                      data-testid={`perf-chart-${g.key}-legend-${s.key}`}
                      onClick={() => {
                        const next = new Set(visible);
                        if (on) next.delete(s.key); else next.add(s.key);
                        setVisible(g.key, new Set(allKeys.filter((k) => !next.has(k))));
                      }}>
                      <span style={{ display: "inline-block", width: 8, height: 8, borderRadius: "var(--tp-radius-sm)",
                        background: on ? s.color : "transparent", border: `1px solid ${s.color}`,
                        marginRight: 4 }} />
                      {s.label}
                    </Button>
                  );
                })}
              </Space>
              <SeriesChart group={g} points={points} visible={visible} />
            </div>
          );
        })}
        {/* ⑧ 响应码分布 */}
        <div data-testid="perf-chart-group-codes"
          style={{ border: "1px solid var(--tp-split)", borderRadius: "var(--tp-radius-sm)", padding: 10 }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 6 }}>
            <Typography.Text strong>响应码分布（次）</Typography.Text>
            <Space size={2}>
              <Button size="small" type="link" data-testid="perf-chart-codes-all"
                onClick={() => setHiddenCodes(new Set())}>全选</Button>
              <Button size="small" type="link" data-testid="perf-chart-codes-none"
                onClick={() => setHiddenCodes(new Set(statusKeys))}>取消</Button>
              <Button size="small" type="link" data-testid="perf-chart-codes-reset"
                onClick={() => setHiddenCodes(new Set())}>重置</Button>
            </Space>
          </div>
          <Space size={4} wrap style={{ marginBottom: 6 }}>
            {statusKeys.map((code) => {
              const on = visibleCodes.has(code);
              return (
                <Button key={code} size="small" type={on ? "default" : "dashed"}
                  data-testid={`perf-chart-codes-legend-${code}`}
                  onClick={() => {
                    const next = new Set(hiddenCodes);
                    if (on) next.add(code); else next.delete(code);
                    setHiddenCodes(next);
                  }}>{code}</Button>
              );
            })}
          </Space>
          <StatusCodeBars stats={requestStats} visible={visibleCodes} />
        </div>
      </div>
    </div>
  );
}
