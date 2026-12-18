// RowDetailDrawer 的硬契约（2026-12-03 UX §4.3 行详情抽屉，只看不可编辑）：
//   ① 字段以 dl 渲染，label→dt、value→dd；value 缺省画「—」；
//   ② wide 字段占整行（.tp-detail-field--wide）；
//   ③ body 有才画长文本区块；
//   ④ footer：关闭恒在，onOpenFull 有才画「打开完整详情」。
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import RowDetailDrawer from "./RowDetailDrawer";

// antd Drawer 要 matchMedia（全仓同款桩）。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({ matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false }),
});

describe("RowDetailDrawer", () => {
  it("字段 dl 渲染：label→dt、value→dd", () => {
    render(<RowDetailDrawer open onClose={() => {}} title="标题" fields={[{ label: "名称", value: "值一" }]} />);
    expect(screen.getByText("名称")).toBeTruthy();
    expect(screen.getByText("值一")).toBeTruthy();
    expect(document.querySelector(".tp-detail-fields")).toBeTruthy();
  });

  it("value 缺省画「—」", () => {
    render(<RowDetailDrawer open onClose={() => {}} title="t" fields={[{ label: "空字段", value: null }]} />);
    expect(screen.getByText("—")).toBeTruthy();
  });

  it("wide 字段占整行", () => {
    render(<RowDetailDrawer open onClose={() => {}} title="t" fields={[{ label: "描述", value: "长文本", wide: true }]} />);
    expect(document.querySelector(".tp-detail-field--wide")).toBeTruthy();
  });

  it("body 有才画长文本区块", () => {
    const { container } = render(<RowDetailDrawer open onClose={() => {}} title="t" fields={[]} />);
    expect(container.querySelector(".tp-detail-body")).toBeNull();
    render(<RowDetailDrawer open onClose={() => {}} title="t" fields={[]} body={<div>步骤内容</div>} />);
    expect(screen.getByText("步骤内容")).toBeTruthy();
    expect(document.querySelector(".tp-detail-body")).toBeTruthy();
  });
});
