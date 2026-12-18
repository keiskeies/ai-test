// PageHead 的三条硬契约，这里逐条钉住（它被 70 处页面复用，坏了是全站面包屑/标签一起坏）：
//   ① title/desc 登记进 pageMeta store（顶栏面包屑的唯一数据源，path 用当前路由防串味）；
//   ② document.title = 「页面名 · TestPilot」，无 title 时回落「TestPilot」；
//   ③ 没有 extra 时**零高度**（返回 null，正文第一行就是内容）；有 extra 才画动作条。
// 第③条是 2026-11-26 业主裁定的形态：页头不画大标题块，标题收进顶栏面包屑。
import { render, screen, cleanup } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import PageHead from "./PageHead";
import { resetPageMeta, usePageMeta } from "../layout/pageMeta";

/** 把组件放进路由里：PageHead 读 useLocation().pathname 当 meta.path。 */
function renderAt(path: string, ui: React.ReactNode) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="*" element={<>{ui}</>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("PageHead", () => {
  beforeEach(() => resetPageMeta());
  afterEach(() => { cleanup(); resetPageMeta(); });

  it("把 title/desc 登记进 pageMeta，path 取当前路由", () => {
    renderAt("/cases", <PageHead title="用例管理" desc="全部用例的口径" />);
    const meta = usePageMeta.getState().meta;
    expect(meta?.title).toBe("用例管理");
    expect(meta?.desc).toBe("全部用例的口径");
    expect(meta?.path).toBe("/cases");
  });

  it("设置浏览器标签为「页面名 · TestPilot」", () => {
    renderAt("/cases", <PageHead title="用例管理" />);
    expect(document.title).toBe("用例管理 · TestPilot");
  });

  it("无 title 时标签回落为 TestPilot", () => {
    renderAt("/cases", <PageHead title="" />);
    expect(document.title).toBe("TestPilot");
  });

  it("没有 extra 时零高度：不画任何 DOM（页头不占正文空间）", () => {
    const { container } = renderAt("/cases", <PageHead title="用例管理" desc="x" />);
    expect(container.querySelector(".tp-page-actions")).toBeNull();
    expect(container.innerHTML).toBe("");
  });

  it("有 extra 时画右对齐动作条，动作原样渲染", () => {
    renderAt("/cases", <PageHead title="用例管理" extra={<button>新建用例</button>} />);
    expect(screen.getByText("新建用例")).toBeTruthy();
    expect(document.querySelector(".tp-page-actions")).toBeTruthy();
  });
});
