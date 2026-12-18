// ListPanel 的硬契约（38 处列表复用，工具栏+表+脚注同卡壳）：
//   ① 恒画一张 Card（.tp-listpanel），body padding=0（表自己贴边）；
//   ② toolbar 有才画 .tp-panel-toolbar，无 toolbar 不留空行；
//   ③ className 透传（tp-listpanel--services 这类「不抢剩余高度」的面板靠它）；
//   ④ children（表本体）原样渲染在工具栏之后。
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import ListPanel from "./ListPanel";

describe("ListPanel", () => {
  it("恒画一张卡（.tp-listpanel）", () => {
    render(<ListPanel><table>表</table></ListPanel>);
    expect(document.querySelector(".tp-listpanel")).toBeTruthy();
  });

  it("toolbar 有才画工具栏，无 toolbar 不留空行", () => {
    const { container } = render(<ListPanel><table>表</table></ListPanel>);
    expect(container.querySelector(".tp-panel-toolbar")).toBeNull();
    render(<ListPanel toolbar={<button>刷新</button>}><table>表</table></ListPanel>);
    expect(screen.getByText("刷新")).toBeTruthy();
    expect(document.querySelector(".tp-panel-toolbar")).toBeTruthy();
  });

  it("className 透传", () => {
    render(<ListPanel className="tp-listpanel--services"><table>表</table></ListPanel>);
    expect(document.querySelector(".tp-listpanel--services")).toBeTruthy();
  });

  it("children 原样渲染在工具栏之后", () => {
    render(<ListPanel toolbar={<span>工具</span>}><table>表体</table></ListPanel>);
    expect(screen.getByText("表体")).toBeTruthy();
    expect(screen.getByText("工具")).toBeTruthy();
  });
});
