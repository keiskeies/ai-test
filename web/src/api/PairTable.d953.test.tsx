// D953：PairTable fit 开关（窄容器不设 scroll.x 保底）。只钉「fit 时没有 420 的固定表宽」
// 这条形状（jsdom 不排版；真浏览器 1024 两态实测见 web/.tmp/r3wp-d953-measure.mjs）。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import PairTable from "./PairTable";

afterEach(() => { cleanup(); localStorage.clear(); });

describe("D953 PairTable fit：窄容器不传 scroll.x", () => {
  it("默认（fit 不传）：两元表仍有 420px 的保底表宽（抽屉/弹窗口径不变）", () => {
    render(<PairTable rows={[["k1", "v1"]]} onChange={vi.fn()} kPh="参数名" vPh="参数值" />);
    const t = document.querySelector(".tp-pair-table table") as HTMLElement;
    expect(t).not.toBeNull();
    expect(t.style.width).toBe("420px");
  });

  it("fit：同一张表没有 420 的固定表宽（宽度交给容器）", () => {
    render(<PairTable rows={[["k1", "v1"]]} onChange={vi.fn()} kPh="参数名" vPh="参数值" fit />);
    const t = document.querySelector(".tp-pair-table table") as HTMLElement;
    expect(t).not.toBeNull();
    expect(t.style.width).not.toBe("420px");
    expect(screen.getByTestId("pair-key-0")).not.toBeNull();
  });

  it("fit 不影响 withMeta 的列与读写（四元仍带必填/描述）", () => {
    render(<PairTable rows={[["k1", "v1", "1", "说明"]]} onChange={vi.fn()} kPh="参数名" vPh="参数值" withMeta fit />);
    expect(screen.getByTestId("pair-desc-0")).not.toBeNull();
    expect(screen.getByTestId("pair-required-0")).not.toBeNull();
    const t = document.querySelector(".tp-pair-table table") as HTMLElement;
    expect(t.style.width).not.toBe("520px");
  });
});
