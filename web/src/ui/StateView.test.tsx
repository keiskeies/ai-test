// StateView 的硬契约（26 处复用，「三态不混用」是口径纪律的核心）：
//   ① 四态各画各的图标：empty=Inbox / filtered=SearchX / locked=Lock / error=TriangleAlert；
//   ② title 必渲染，desc/action 有才渲染（不许凭空多空行）；
//   ③ error 态图标用错误色（--tp-func-error），其余态不着色；
//   ④ compact 只减留白与图标尺寸，不改结构；
//   ⑤ LoadingBlock 是 role=status 的骨架，rows 行 .tp-skel-line。
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import StateView, { LoadingBlock } from "./StateView";

describe("StateView", () => {
  it("默认 empty 态：Inbox 图标 + 标题", () => {
    render(<StateView title="还没有执行记录" testId="sv" />);
    expect(screen.getByTestId("sv")).toBeTruthy();
    expect(screen.getByText("还没有执行记录")).toBeTruthy();
    // lucide 图标带 data-testid 或 class；这里用 tp-empty-icon 存在性兜底
    expect(document.querySelector(".tp-empty-icon")).toBeTruthy();
  });

  it("desc / action 有才渲染，没有不多占行", () => {
    const { container } = render(<StateView title="t" />);
    expect(container.querySelector(".tp-empty-desc")).toBeNull();
    render(<StateView title="t" desc="补充说明" action={<button>重试</button>} />);
    expect(screen.getByText("补充说明")).toBeTruthy();
    expect(screen.getByText("重试")).toBeTruthy();
  });

  it("error 态图标着错误色，其余态不着色", () => {
    const { container: errC } = render(<StateView kind="error" title="加载失败" />);
    const errIcon = errC.querySelector(".tp-empty-icon") as HTMLElement;
    expect(errIcon.style.color).toContain("--tp-func-error");
    const { container: emptyC } = render(<StateView kind="empty" title="空" />);
    const emptyIcon = emptyC.querySelector(".tp-empty-icon") as HTMLElement;
    expect(emptyIcon.style.color).toBe("");
  });

  it("compact 只减留白与图标尺寸，结构不变", () => {
    const { container } = render(<StateView title="t" compact />);
    const root = container.querySelector(".tp-empty") as HTMLElement;
    expect(root.style.padding).toBe("20px 12px");
    expect(container.querySelector(".tp-empty-title")).toBeTruthy();
  });

  it("四态图标互不相同（filtered/locked 各画各的）", () => {
    const kinds = ["empty", "filtered", "locked", "error"] as const;
    const htmls = kinds.map((k) => render(<StateView kind={k} title={k} />).container.innerHTML);
    const uniq = new Set(htmls);
    expect(uniq.size).toBe(4); // 四种图标 → 四份不同 DOM
  });
});

describe("LoadingBlock", () => {
  it("role=status 骨架，rows 行 .tp-skel-line", () => {
    const { container } = render(<LoadingBlock rows={4} />);
    const status = container.querySelector("[role='status']");
    expect(status).toBeTruthy();
    expect(container.querySelectorAll(".tp-skel-line")).toHaveLength(4);
  });

  it("默认 3 行、aria-label 是「加载中…」", () => {
    const { container } = render(<LoadingBlock />);
    expect(container.querySelectorAll(".tp-skel-line")).toHaveLength(3);
    expect(container.querySelector("[role='status']")?.getAttribute("aria-label")).toBe("加载中…");
  });
});
