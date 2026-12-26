// ListFooter.tsx（卡底脚注「左注 + 居中页码」的唯一写法）直挂单测。
// 钉住这份薄壳的两条职责，不重测 ListPager 自身（那是 shared/listPagination.test.tsx 的活）：
//   · 左注恒占位：note 传空串也照画 .tp-list-footer-note（否则页码随注文有无左右横跳）；
//   · total 原样透传给 ListPager：null → 分页器整块不渲染（假「共 0 条」禁令），
//     0 → 「共 0 条」大方说出来，137 → 「共 137 条」。
// matchMedia 桩抄 shared/listPagination.test.tsx（antd 响应式钩子裸 jsdom 会炸）。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import ListFooter from "./ListFooter";

beforeEach(() => { cleanup(); localStorage.clear(); });
afterEach(() => {
  cleanup();
  document.querySelectorAll(".ant-dropdown, .ant-modal-root, .ant-modal-wrap, .ant-modal-confirm, .ant-select-dropdown")
    .forEach((n) => n.remove());
});

// D1210：脚注左注曾被单行省略裁掉半句（api-cases 口径注 603px，左格 1440 只有 452）。
// 这是真 CSS 约定，jsdom 量不了宽度，只能钉住 .tp-list-footer-note 不再 nowrap，必须允许折行。
describe("ListFooter：长注不裁（D1210）", () => {
  it(".tp-list-footer-note 允许折行，不再 white-space: nowrap 单行省略", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const css = fs.readFileSync(path.resolve(__dirname, "../styles.css"), "utf8");
    const rule = css.match(/\.tp-list-footer-note \{([^}]*)\}/)?.[1] ?? "";
    expect(rule).toContain("min-width: 0");
    expect(rule).toContain("white-space: normal");
    expect(rule).not.toContain("text-overflow: ellipsis");
  });
});

describe("ListFooter：左注恒占位 + total 透传", () => {
  it("note 有注文：落进 .tp-list-footer-note 且页码在场", () => {
    const onPage = vi.fn(); const onPageSize = vi.fn();
    render(<ListFooter note="失败行计数不作数" current={1} pageSize={20} total={137}
      onPage={onPage} onPageSize={onPageSize} />);
    const foot = screen.getByTestId("list-footer");
    expect(foot.querySelector(".tp-list-footer-note")).not.toBeNull();
    expect(foot.querySelector(".tp-list-footer-note")!.textContent).toContain("失败行计数不作数");
    expect(screen.getByTestId("list-pager").textContent).toContain("共 137 条");
  });

  it("note 传空串：左格仍占位（tp-list-footer-note 在），页码不横跳", () => {
    render(<ListFooter note="" current={1} pageSize={20} total={50}
      onPage={vi.fn()} onPageSize={vi.fn()} />);
    const foot = screen.getByTestId("list-footer");
    const note = foot.querySelector(".tp-list-footer-note");
    expect(note).not.toBeNull();
    expect(note!.textContent).toBe("");
    expect(screen.getByTestId("list-pager")).not.toBeNull();
  });

  it("total=null：分页器整块不渲染，但左注照画（不挂假「共 0 条」）", () => {
    render(<ListFooter note="回收站视图" current={1} pageSize={20} total={null}
      onPage={vi.fn()} onPageSize={vi.fn()} />);
    const foot = screen.getByTestId("list-footer");
    expect(foot.querySelector(".tp-list-footer-note")!.textContent).toContain("回收站视图");
    expect(screen.queryByTestId("list-pager")).toBeNull();
  });

  it("total=0 是真·查无数据：共 0 条要画出来，和 null 分得开", () => {
    render(<ListFooter note="" current={1} pageSize={20} total={0}
      onPage={vi.fn()} onPageSize={vi.fn()} />);
    expect(screen.getByTestId("list-pager").textContent).toContain("共 0 条");
  });
});
