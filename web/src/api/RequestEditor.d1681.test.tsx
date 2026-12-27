// D1681：请求参数表头文案对齐 MS —— QUERY / REST 两张表是「名称 / 值 / 是否必填 / 描述」，
// 不是「参数名 / 参数值 / 必填」。jsdom 只测文本；列宽/换行在真浏览器量（见 D1681 记录）。
import { describe, expect, it, vi } from "vitest";
import { render, screen, within } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null, addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
vi.mock("../components/CodeEditor", () => ({ default: () => <textarea data-testid="code-editor-stub" /> }));

import RequestEditor, { toDraft } from "./RequestEditor";

describe("D1681 参数表头对齐 MS", () => {
  it("QUERY 参数表：名称 / 值 / 是否必填 / 描述", () => {
    render(<RequestEditor value={toDraft({ method: "GET", url: "/x" })} />);
    const table = screen.getByTestId("req-param-add").closest(".tp-pair-table") as HTMLElement;
    const heads = within(table).getAllByRole("columnheader").map((th) => (th.textContent || "").trim());
    expect(heads).toContain("名称");
    expect(heads).toContain("值");
    expect(heads).toContain("是否必填");
    expect(heads).not.toContain("必填");
    expect(heads).not.toContain("参数名");
  });
});