// DetailPage 的硬契约（10 处复用详情页壳）：
//   ① 恒画根容器（data-testid + 默认 .tp-fill-stack）；
//   ② PageHead 恒渲染（title/desc 透传）；
//   ③ actions 有才画动作行（Space + .mb-16 下边距），无 actions 不留空行；
//   ④ children 原样渲染。
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import DetailPage from "./DetailPage";

/** PageHead 读 useLocation，要包路由。 */
function renderPage(ui: React.ReactNode) {
  return render(<MemoryRouter><Routes><Route path="*" element={<>{ui}</>} /></Routes></MemoryRouter>);
}

describe("DetailPage", () => {
  it("恒画根容器，testId 与默认类名对", () => {
    renderPage(<DetailPage testId="dp" title="详情"><div>正文</div></DetailPage>);
    expect(screen.getByTestId("dp")).toBeTruthy();
    expect(screen.getByTestId("dp").className).toContain("tp-fill-stack");
  });

  it("PageHead 恒渲染（title 透传进 document.title）", () => {
    renderPage(<DetailPage testId="dp" title="用例详情"><div>正文</div></DetailPage>);
    expect(document.title).toContain("用例详情");
  });

  it("actions 有才画动作行，无 actions 不留空行", () => {
    const { container } = renderPage(<DetailPage testId="dp" title="t"><div>正文</div></DetailPage>);
    expect(container.querySelector(".ant-space")).toBeNull();
    renderPage(<DetailPage testId="dp" title="t" actions={<button>返回列表</button>}><div>正文</div></DetailPage>);
    expect(screen.getByText("返回列表")).toBeTruthy();
  });

  it("children 原样渲染", () => {
    renderPage(<DetailPage testId="dp" title="t"><div>正文内容</div></DetailPage>);
    expect(screen.getByText("正文内容")).toBeTruthy();
  });
});
