// 「候选方案保存为正式场景」交互件（shared/SavePlanAction.tsx）——此前零测试（债单 ①）。
//
// 本组件的三条诚实纪律，测试逐条钉住：
//  · 缺 onSave（宿主没接落库）→ 整个组件不渲染，不画假门（:28 `if (!onSave) return null`）；
//  · 保存成功 → 切 saved 态：Tag「已保存」+ Link「打开场景」，href 走 openHref 或默认
//    #/scene/{id}（:33-35），并把回执交回 onSaved；
//  · 空名本地拦截（:68「场景名不能为空」+ 不发请求）；失败弹窗留原地可重试（:77-79）。
// 手法照 statusCard.test.tsx：组件不碰 fetch，onSave 是注入的 stub，直接断 DOM 与调用参数。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

// antd 组件在 jsdom 里读 matchMedia（ResponsiveObserve），缺了会崩。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import SavePlanAction from "./SavePlanAction";

beforeEach(() => {
  cleanup();
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("SavePlanAction · 渲染门与 saved 态", () => {
  it("缺 onSave：整个组件不渲染（不画假门），一个 testid 都不在场", () => {
    const { container } = render(<SavePlanAction planName="下单链路回归" />);
    expect(container.innerHTML).toBe("");
    expect(screen.queryByTestId("plan-save")).toBeNull();
  });

  it("有 onSave：画保存钮；saved 态画 Tag「已保存」+ Link「打开场景」（默认 #/scene/{id}）", async () => {
    const onSave = vi.fn(async () => ({ id: "sc9", name: "下单链路回归-正式" }));
    render(<SavePlanAction planName="下单链路回归" onSave={onSave} />);
    fireEvent.click(screen.getByTestId("plan-save"));
    fireEvent.change(screen.getByTestId("plan-save-name"), { target: { value: "下单链路回归-正式" } });
    fireEvent.click(screen.getByTestId("plan-save-ok"));
    await waitFor(() => expect(screen.getByTestId("plan-saved").textContent).toBe("已保存"));
    const open = screen.getByTestId("plan-saved-open") as HTMLAnchorElement;
    expect(open.getAttribute("href")).toBe("#/scene/sc9");
    expect(open.textContent).toBe("打开场景");
    // 保存钮与弹窗都已让位给 saved 态
    expect(screen.queryByTestId("plan-save")).toBeNull();
  });

  it("openHref 在场：Link 用它而不是默认 hash 路由", async () => {
    const onSave = vi.fn(async () => ({ id: "sc7", name: "n" }));
    render(<SavePlanAction planName="n" onSave={onSave}
      openHref={(id) => "/scenes/" + id + "/edit"} />);
    fireEvent.click(screen.getByTestId("plan-save"));
    fireEvent.click(screen.getByTestId("plan-save-ok"));
    await waitFor(() => expect(screen.getByTestId("plan-saved-open").textContent).toBe("打开场景"));
    expect((screen.getByTestId("plan-saved-open") as HTMLAnchorElement).getAttribute("href"))
      .toBe("/scenes/sc7/edit");
  });
});

describe("SavePlanAction · disabledReason 与提交路径", () => {
  it("disabledReason 非空：保存钮禁用（disabled 属性在场）", () => {
    render(<SavePlanAction planName="n" onSave={async () => ({ id: "x", name: "x" })}
      disabledReason="方案没带步骤图，不能落库" />);
    const btn = screen.getByTestId("plan-save") as HTMLButtonElement;
    expect(btn.disabled).toBe(true);
  });

  it("空名（全空格）：本地拦截 + 警告，onSave 一次都不调", async () => {
    const onSave = vi.fn(async () => ({ id: "x", name: "x" }));
    render(<SavePlanAction planName="n" onSave={onSave} />);
    fireEvent.click(screen.getByTestId("plan-save"));
    fireEvent.change(screen.getByTestId("plan-save-name"), { target: { value: "   " } });
    fireEvent.click(screen.getByTestId("plan-save-ok"));
    await waitFor(() => expect(document.body.textContent).toContain("场景名不能为空"));
    expect(onSave).toHaveBeenCalledTimes(0);
    // 弹窗留在原地（没切 saved、没关闭）
    expect(screen.queryByTestId("plan-saved")).toBeNull();
  });

  it("成功：onSave 收到 trim 后的名字，回执交回 onSaved，弹 success", async () => {
    const onSave = vi.fn(async (name: string) => ({ id: "sc1", name }));
    const onSaved = vi.fn();
    render(<SavePlanAction planName="  原方案名  " onSave={onSave} onSaved={onSaved} />);
    fireEvent.click(screen.getByTestId("plan-save"));
    // 输入框预填 planName；改成带空格的版本验证 trim
    fireEvent.change(screen.getByTestId("plan-save-name"), { target: { value: "  新场景名  " } });
    fireEvent.click(screen.getByTestId("plan-save-ok"));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    expect(onSave).toHaveBeenCalledWith("新场景名");
    expect(onSaved).toHaveBeenCalledWith({ id: "sc1", name: "新场景名" });
    await waitFor(() => expect(document.body.textContent).toContain("已保存为场景「新场景名」"));
  });

  it("onSave 抛错：弹窗留在原地、不切 saved、onSaved 不调", async () => {
    const onSave = vi.fn(async () => { throw new Error("409 同名场景已存在"); });
    const onSaved = vi.fn();
    render(<SavePlanAction planName="n" onSave={onSave} onSaved={onSaved} />);
    fireEvent.click(screen.getByTestId("plan-save"));
    fireEvent.click(screen.getByTestId("plan-save-ok"));
    await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
    // 失败后仍是保存态：没有 saved、onSaved 未调
    expect(screen.queryByTestId("plan-saved")).toBeNull();
    expect(onSaved).toHaveBeenCalledTimes(0);
    expect(screen.getByTestId("plan-save-name")).toBeTruthy();
  });
});
