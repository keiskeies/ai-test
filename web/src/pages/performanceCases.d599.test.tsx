// D599：压测预估图（并发-时间曲线 + 总请求量预估）。
//
// 两层钉：
// ① 纯函数（buildCurve / estimateRequests / meanAvgMs）——算术正确性，零 DOM；
// ② 组件挂载（PressurePreview）——三态不混：参数不完整 / 无历史 / 有历史。
//
// 曲线语义对齐执行核 run_load（backend performance/services.py:577-578、:642）：
// [0,ramp] 线性爬升、(ramp,duration] 平走。预估 = 曲线面积 ÷ 单请求平均耗时。
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

import PressurePreview, {
  buildCurve, estimateRequests, meanAvgMs,
} from "./performance/PressurePreview";

// 组件测试每个 it 都 render 一次，不清理就会「Found multiple elements」（同一 testid 挂多份）。
afterEach(() => { cleanup(); });

describe("D599 buildCurve：并发-时间曲线（计划形状）", () => {
  it("ramp=0：全程并发 = concurrency（阶跃，不从 0 爬）", () => {
    const pts = buildCurve(10, 3, 0);
    expect(pts).toHaveLength(4); // 0..3 含两端
    expect(pts.map((p) => p.users)).toEqual([10, 10, 10, 10]);
  });

  it("ramp>0：[0,ramp] 线性 0→C，(ramp,duration] 平走 C", () => {
    // 并发 10、时长 4、爬坡 2 ⇒ t=0:0, t=1:5, t=2:10, t=3:10, t=4:10
    const pts = buildCurve(10, 4, 2);
    expect(pts.map((p) => [p.t, p.users])).toEqual([[0, 0], [1, 5], [2, 10], [3, 10], [4, 10]]);
  });

  it("ramp 超过 duration 时夹到 duration（不画「爬升没完就结束」的假曲线）", () => {
    const pts = buildCurve(10, 2, 10);
    // ramp 夹到 2 ⇒ t=0:0, t=1:5, t=2:10
    expect(pts.map((p) => p.users)).toEqual([0, 5, 10]);
  });

  it("并发或时长为 0 ⇒ 不炸（返回全 0 点列，组件层会说「参数不完整」）", () => {
    expect(buildCurve(0, 3, 1)).toHaveLength(4);
    expect(buildCurve(10, 0, 1)).toHaveLength(1); // 只有 t=0
  });
});

describe("D599 estimateRequests：总请求量预估 = 曲线面积 ÷ 单请求耗时", () => {
  it("ramp=0：面积 = C×D ⇒ 请求数 = C×D ÷ (avgMs/1000)", () => {
    // 并发 10、时长 5、ramp 0 ⇒ 面积 50 并发·秒；avg 500ms ⇒ 50/0.5 = 100 条
    expect(estimateRequests(10, 5, 0, 500)).toBe(100);
  });

  it("ramp>0：面积 = C×(D − ramp/2)（爬坡段是三角形）", () => {
    // 并发 10、时长 5、ramp 2 ⇒ 面积 = 10×(5−1) = 40；avg 400ms ⇒ 40/0.4 = 100 条
    expect(estimateRequests(10, 5, 2, 400)).toBe(100);
  });

  it("无历史（avgMs=null）⇒ 返回 null（UI 说「无法预估」，不编数）", () => {
    expect(estimateRequests(10, 5, 0, null)).toBeNull();
  });

  it("avgMs≤0（哨兵：没跑成/没样本）⇒ 返回 null", () => {
    expect(estimateRequests(10, 5, 0, 0)).toBeNull();
    expect(estimateRequests(10, 5, 0, -1)).toBeNull();
  });

  it("并发 0 ⇒ 预估 0（面积 0，诚实：没有并发就没有请求）", () => {
    expect(estimateRequests(0, 5, 0, 500)).toBe(0);
  });
});

describe("D599 meanAvgMs：历史平均响应耗时", () => {
  it("取均值，只算 avg_ms>0 的行（0 是哨兵不是「耗时为 0」）", () => {
    expect(meanAvgMs([100, 200, 300])).toBe(200);
    expect(meanAvgMs([100, 0, 300])).toBe(200); // 0 被滤掉
  });

  it("全为 0 / 空 ⇒ null（没有可用历史）", () => {
    expect(meanAvgMs([0, 0])).toBeNull();
    expect(meanAvgMs([])).toBeNull();
  });
});

describe("D599 PressurePreview 组件：三态不混", () => {
  it("参数完整 + 有历史 ⇒ 画曲线 + 画预估数字", () => {
    render(<PressurePreview concurrency={10} duration={5} rampUp={2} avgMs={400} />);
    expect(screen.getByTestId("perf-pressure-svg")).not.toBeNull();
    expect(screen.getByTestId("perf-pressure-line")).not.toBeNull();
    const est = screen.getByTestId("perf-pressure-estimate-value");
    expect(est.textContent).toContain("100"); // 10×(5−1)÷0.4 = 100
  });

  it("参数完整 + 无历史 ⇒ 曲线照画，预估说「无法预估」", () => {
    render(<PressurePreview concurrency={10} duration={5} rampUp={2} avgMs={null} />);
    expect(screen.getByTestId("perf-pressure-svg")).not.toBeNull(); // 曲线不依赖历史
    expect(screen.getByTestId("perf-pressure-no-history").textContent)
      .toContain("暂无历史运行数据");
  });

  it("参数不完整（并发 0）⇒ 一句说明，不画假曲线", () => {
    render(<PressurePreview concurrency={0} duration={5} rampUp={0} avgMs={400} />);
    expect(screen.getByTestId("perf-pressure-invalid").textContent).toContain("负载参数不完整");
    expect(screen.queryByTestId("perf-pressure-svg")).toBeNull();
  });

  it("ramp>0 时画爬坡拐点标记", () => {
    render(<PressurePreview concurrency={10} duration={5} rampUp={2} avgMs={400} />);
    expect(screen.getByTestId("perf-pressure-ramp-marker")).not.toBeNull();
  });

  it("ramp=0 时不画爬坡拐点标记（没有爬坡就没有拐点）", () => {
    render(<PressurePreview concurrency={10} duration={5} rampUp={0} avgMs={400} />);
    expect(screen.queryByTestId("perf-pressure-ramp-marker")).toBeNull();
  });
});

