// 指标块要钉的是「数字与单位分离、迷你柱可缺省、口径不折行」三件事——
// 这三条决定了工作台四张卡能否对齐（过去用 antd Statistic，28px 数字把卡撑高 4px）。
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import StatBlock from "./StatBlock";

describe("StatBlock", () => {
  it("标签、数值、单位、口径各就各位", () => {
    render(<StatBlock label="近 7 天通过率" value="85.7" unit="%" hint="有效分母 6/7 天" />);
    expect(screen.getByText("近 7 天通过率")).toBeTruthy();
    expect(screen.getByText("85.7").className).toBe("tp-stat-value");
    expect(screen.getByText("%").className).toBe("tp-stat-unit");
    expect(screen.getByText("有效分母 6/7 天").getAttribute("title")).toBe("有效分母 6/7 天");
  });

  it("三档尺寸落到类名（CSS 里对应 28/20/16）", () => {
    const { container } = render(<StatBlock label="x" value="1" size="lg" />);
    expect(container.querySelector(".tp-stat")?.className).toContain("tp-stat--lg");
  });

  it("迷你柱按点数渲染，最后一格标 current", () => {
    const { container } = render(<StatBlock label="x" value="1" spark={[0, 1, 0, 3, 0, 0, 2]} />);
    const bars = container.querySelectorAll(".tp-stat-bar");
    expect(bars.length).toBe(7);
    expect(bars[6].className).toContain("tp-stat-bar--last");
    // 最大值为 3 的那根满高；0 值保底 2%（否则空柱看不见）
    expect((bars[3] as HTMLElement).style.height).toBe("100%");
    expect((bars[0] as HTMLElement).style.height).toBe("2%");
  });

  it("不给 spark 时不渲染柱子", () => {
    const { container } = render(<StatBlock label="x" value="1" />);
    expect(container.querySelector(".tp-stat-spark")).toBeNull();
  });
});
