// ErrorBoundary 的硬契约：① 子树 throw 时不白屏，画 EmptyState error 变体 + 重试；
// ② 点重试清错误态、子树恢复；③ 子树不 throw 时原样渲染 children（不包一层多余 DOM）。
//
// 本仓没装 @testing-library/jest-dom（见 CaseComments.test.tsx 文件头），断言用
// toBeNull() / toBeTruthy()，不用 toBeInTheDocument。每条用例后 cleanup，否则
// error-boundary 残留在 document 里，下一条用 queryByTestId 会「Found multiple elements」。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import ErrorBoundary from "./ErrorBoundary";

afterEach(cleanup);

describe("ErrorBoundary", () => {
  it("子树 throw 时画错误态而不是白屏", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    function Boom(): React.ReactElement {
      throw new Error("炸了");
    }
    render(<ErrorBoundary><Boom /></ErrorBoundary>);
    expect(screen.queryByTestId("error-boundary")).toBeTruthy();
    expect(screen.queryByText("页面出错了")).toBeTruthy();
    spy.mockRestore();
  });

  it("点重试后子树恢复（错误态清掉）", () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    let shouldThrow = true;
    function Child(): React.ReactElement {
      if (shouldThrow) throw new Error("炸了");
      return <div data-testid="boom-child">子树正常</div>;
    }
    render(<ErrorBoundary><Child /></ErrorBoundary>);
    expect(screen.queryByTestId("error-boundary")).toBeTruthy();
    shouldThrow = false;
    fireEvent.click(screen.getByTestId("error-boundary-retry"));
    expect(screen.queryByTestId("boom-child")).toBeTruthy();
    expect(screen.queryByTestId("error-boundary")).toBeNull();
    spy.mockRestore();
  });

  it("子树不 throw 时原样渲染 children", () => {
    function Ok(): React.ReactElement {
      return <div data-testid="boom-child">子树正常</div>;
    }
    render(<ErrorBoundary><Ok /></ErrorBoundary>);
    expect(screen.queryByTestId("boom-child")).toBeTruthy();
    expect(screen.queryByTestId("error-boundary")).toBeNull();
  });
});
