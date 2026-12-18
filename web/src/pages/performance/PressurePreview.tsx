// D599：压测预估图（台账 2026-12-15-gap-E-perf-report.md:81「右侧『压测预估图』」）。
//
// MeterSphere 在压力配置页右侧画一张「提交前先看一下压力曲线长什么样」的图。本仓的执行核
// （backend performance/services.py run_load:577-578）的语义是：concurrency 个 worker 同时在
// 跑，ramp_up 把它们的**启动时刻**错峰摊到 [0, ramp_up]，之后一起跑到 duration 截止。所以
// 「并发随时间」这条曲线是纯算术就能算出来的：0→ramp_up 线性爬升到 concurrency，之后平着走。
// 这不是预测真实吞吐，是**计划形状**的可视化——执行核就是按这个形状起 worker 的（run_load
// :642 的 allowed_at = start + ramp*idx/conc 逐字对应）。
//
// 总请求量预估同理是算术：并发-时间曲线下的面积（并发·秒）÷ 单请求平均耗时（秒）= 请求数。
// 平均耗时取**历史运行**的 avg_ms 均值（不是最新一次：单次受抖动影响大，均值更稳；见下方
// estimateRequests 的注释）。没有历史运行就没有 avg_ms ⇒ 返回 null ⇒ UI 说「暂无历史数据，
// 无法预估」——不编一个数（口径纪律：拿不到就不画数字）。
//
// 纯 SVG 而不是 echarts：① jsdom 里没有 canvas/排版引擎，echarts 在测试里全是假绿；② 这张
// 图只有「一条折线 + 一个面积」，SVG polyline 足够，零新依赖。

import { useMemo } from "react";
import { Typography } from "antd";

/** 曲线上的一个采样点：t = 秒（从 0 起），users = 该时刻的并发数。 */
export type CurvePoint = { t: number; users: number };

/**
 * 并发-时间曲线（计划形状，不是实测）。
 *
 * 语义对齐执行核 run_load（backend performance/services.py:577-578、:642）：
 *   - [0, rampUp]：worker 启动时刻线性错峰，并发从 0 线性爬到 concurrency；
 *   - (rampUp, duration]：全部 worker 已起，并发平着走 concurrency；
 *   - rampUp=0（或负）：没有爬坡，全程并发 = concurrency（阶跃，不是从 0 爬）。
 *
 * 返回按秒采样的点列。duration 秒 ⇒ duration+1 个点（0..duration 含两端）。
 * 不做插值美化：执行核就是按整秒分桶记样本的（run_load :614 的 second_bucket），
 * 整秒采样与它对得上。
 */
export function buildCurve(concurrency: number, duration: number, rampUp: number): CurvePoint[] {
  const c = Math.max(0, Math.floor(concurrency));
  const d = Math.max(0, Math.floor(duration));
  // rampUp 夹到 [0, duration]：执行核里 ramp 不会超过 duration（schemas 校验 ramp<=duration），
  // 这里再夹一次是防 UI 传进越界值时画出一条「爬升还没完就结束了」的假曲线。
  const r = Math.min(Math.max(0, rampUp), d);
  const pts: CurvePoint[] = [];
  for (let t = 0; t <= d; t += 1) {
    // 爬坡段：线性 0→c；t=0 时 ramp 还没起 ⇒ 0（除非 ramp=0，下面那条 else 接管）。
    // ⚠️ 必须夹到 c：(t/r)*c 在 t>r 后会**继续爬**（t=2r 时爬到 2c），那是假曲线——
    // 执行核里 worker 起满 ramp 后就平着走（run_load :642 的 allowed_at 只错峰启动时刻，
    // 之后并发恒为 conc）。Math.min(c, ...) 把「爬升段」和「平走段」在 t=r 处接上。
    const users = r > 0 ? Math.min(c, (t / r) * c) : c;
    pts.push({ t, users: Math.round(users * 100) / 100 });
  }
  return pts;
}

/**
 * 总请求量预估 = 并发-时间曲线下的面积（并发·秒）÷ 单请求平均耗时（秒）。
 *
 * 面积（并发·秒）分两段算，与 buildCurve 同口径：
 *   - 爬坡段 [0, r]：三角形，面积 = c * r / 2；
 *   - 平走段 (r, d]：矩形，面积 = c * (d - r)。
 * 合计 = c * (d - r/2)（并发·秒）。
 *
 * 除以单请求平均耗时（秒）= avgMs/1000 ⇒ 预估请求数。
 *
 * ⚠️ 这是**理想上限**：它假设每个 worker 的请求一个接一个、没有 think_time、没有网络/服务端
 * 排队。真实执行里 think_time 会拉低吞吐，所以这个数偏乐观——UI 上必须说清是「预估上限」。
 * 但不编造：只要 avgMs 有依据（历史运行均值），这个算术就是诚实的。
 *
 * avgMs 为 null（没有历史运行）⇒ 返回 null，UI 说「暂无历史数据，无法预估」。
 */
export function estimateRequests(
  concurrency: number,
  duration: number,
  rampUp: number,
  avgMs: number | null,
): number | null {
  if (avgMs === null || avgMs <= 0) return null;
  const c = Math.max(0, Math.floor(concurrency));
  const d = Math.max(0, Math.floor(duration));
  const r = Math.min(Math.max(0, rampUp), d);
  const areaUserSeconds = c * (d - r / 2); // 并发·秒（见上注释的分段面积）
  const avgSeconds = avgMs / 1000;
  if (avgSeconds <= 0) return null;
  return Math.round(areaUserSeconds / avgSeconds);
}

/**
 * 历史运行的平均响应耗时（毫秒），取均值。runs 里没有 avg_ms>0 的行 ⇒ null。
 *
 * 为什么是均值不是最新一次：单次 avg_ms 受当时网络/被测端抖动影响大，拿它当「单请求耗时」
 * 会把预估图钉在一次偶然上。均值是这批历史运行的中心趋势，更稳。只取 avg_ms>0 的行：
 * avg_ms=0 是「没跑成/没样本」的哨兵，不是「耗时为 0」。
 */
export function meanAvgMs(avgValues: number[]): number | null {
  const valid = avgValues.filter((v) => Number.isFinite(v) && v > 0);
  if (valid.length === 0) return null;
  return valid.reduce((a, b) => a + b, 0) / valid.length;
}

// SVG 画布尺寸与留白（写死在组件里，不是魔数——是图形布局常量，旁边注明用途）。
const W = 320;      // 画布宽（px）
const H = 120;      // 画布高（px）
const PAD_L = 34;   // 左留白：放 y 轴刻度（并发数）
const PAD_R = 8;    // 右留白
const PAD_T = 8;    // 上留白
const PAD_B = 20;   // 下留白：放 x 轴刻度（秒）

export type PressurePreviewProps = {
  concurrency: number;
  duration: number;
  rampUp: number;
  /** 历史运行平均响应耗时（毫秒）；null = 没有历史数据，UI 说「无法预估」。 */
  avgMs: number | null;
};

/**
 * 压测预估图：一条「并发随时间」折线（计划形状）+ 总请求量预估文字。
 *
 * 三态不混（口径纪律）：
 *   - avgMs 有值 ⇒ 画曲线 + 画预估请求数；
 *   - avgMs 为 null ⇒ 仍画曲线（曲线只依赖并发/时长/爬坡，不依赖历史），
 *     但预估文字说「暂无历史运行数据，无法预估总请求量」；
 *   - 并发/时长非法（≤0）⇒ 一句「负载参数不完整，无法预估」，不画假曲线。
 */
export default function PressurePreview({ concurrency, duration, rampUp, avgMs }: PressurePreviewProps) {
  const valid = concurrency > 0 && duration > 0;
  const curve = useMemo(() => buildCurve(concurrency, duration, rampUp),
    [concurrency, duration, rampUp]);
  const estimate = useMemo(() => estimateRequests(concurrency, duration, rampUp, avgMs),
    [concurrency, duration, rampUp, avgMs]);

  if (!valid) {
    return (
      <div data-testid="perf-pressure-preview">
        <Typography.Text type="secondary" data-testid="perf-pressure-invalid">
          负载参数不完整（并发数与持续时间需大于 0），无法预估
        </Typography.Text>
      </div>
    );
  }

  // 坐标换算：x = 秒 → px，y = 并发 → px（y 轴向上，SVG 的 y 向下，所以翻转）。
  const maxT = Math.max(1, duration);
  const maxUsers = Math.max(1, concurrency);
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const x = (t: number): number => PAD_L + (t / maxT) * plotW;
  const y = (u: number): number => PAD_T + plotH - (u / maxUsers) * plotH;
  const points = curve.map((p) => `${x(p.t).toFixed(1)},${y(p.users).toFixed(1)}`).join(" ");
  // 面积闭合：折线 + 右下角 + 左下角，填成半透明区域（「并发·秒」的直观形状）。
  const area = `${PAD_L},${y(0).toFixed(1)} ${points} ${x(maxT).toFixed(1)},${y(0).toFixed(1)}`;

  return (
    <div data-testid="perf-pressure-preview">
      <Typography.Text type="secondary" style={{ fontSize: 12 }}>
        压测预估图（计划形状，非实测）
      </Typography.Text>
      <svg width={W} height={H} role="img" aria-label="并发随时间变化的预估曲线"
        data-testid="perf-pressure-svg">
        {/* 面积：并发-时间曲线下的区域，直观表示「并发·秒」总量 */}
        <polygon points={area} fill="rgba(22,119,255,0.15)" data-testid="perf-pressure-area" />
        {/* 折线：并发随时间的计划形状 */}
        <polyline points={points} fill="none" stroke="#1677ff" strokeWidth={2}
          data-testid="perf-pressure-line" />
        {/* y 轴顶端刻度：最大并发 */}
        <text x={4} y={y(maxUsers) + 4} fontSize={10} fill="#888">{maxUsers}</text>
        {/* x 轴两端刻度：0 与 duration 秒 */}
        <text x={PAD_L - 4} y={H - 6} fontSize={10} fill="#888" textAnchor="end">0</text>
        <text x={x(maxT)} y={H - 6} fontSize={10} fill="#888" textAnchor="middle">{maxT}s</text>
        {/* 爬坡拐点标记：ramp>0 时标出「爬到顶」的时刻 */}
        {rampUp > 0 && rampUp <= duration && (
          <line x1={x(rampUp)} y1={y(0)} x2={x(rampUp)} y2={y(concurrency)}
            stroke="#bbb" strokeDasharray="3,3" data-testid="perf-pressure-ramp-marker" />
        )}
      </svg>
      <div data-testid="perf-pressure-estimate">
        {estimate === null ? (
          <Typography.Text type="secondary" data-testid="perf-pressure-no-history">
            暂无历史运行数据，无法预估总请求量
          </Typography.Text>
        ) : (
          <Typography.Text data-testid="perf-pressure-estimate-value">
            预估总请求量约 
            <strong>{estimate.toLocaleString()}</strong> 条
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              （理想上限：按并发-时间曲线面积 ÷ 历史平均响应 {Math.round(avgMs ?? 0)}ms 估算，
              未计思考时间与网络开销）
            </Typography.Text>
          </Typography.Text>
        )}
      </div>
    </div>
  );
}

