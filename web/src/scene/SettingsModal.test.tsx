// 场景设置面板（D309）：失败即停 / 执行超时 / 可见性。
//
// 这三项此前「库里有、store 有、保存会发、界面没有」——max_runtime_ms 永远 null、
// project_public 永远 true。这一份钉四件事：
// ① 三个控件读的是 store 现状（不是各自内部 state）；
// ② 改值立刻进 store（落库靠顶栏保存，所以这里唯一的出口就是 setter）；
// ③ 超时单位换算：界面秒、store 毫秒；清空 = null（跟随全局默认），不是 0；
// ④ 只读：三个控件都 disabled（能看现状，不能改），关闭钮仍在。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import SettingsModal from "./SettingsModal";
import { createSceneStore, SceneStoreProvider } from "./store";

function renderPanel(over: Record<string, unknown> = {}) {
  const st = createSceneStore();
  st.setState({ readOnly: false, failFast: true, maxRuntimeMs: null, projectPublic: true, ...over });
  const onClose = vi.fn();
  render(
    <SceneStoreProvider value={st}>
      <SettingsModal open onClose={onClose} />
    </SceneStoreProvider>,
  );
  return { st, onClose };
}

beforeEach(() => { cleanup(); });

describe("场景设置：三项改的都是 store 草稿", () => {
  it("失败即停：默认开；切一下 store.failFast 变 false", async () => {
    const { st } = renderPanel();
    const sw = await screen.findByTestId("scene-settings-failfast");
    expect(sw.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(sw);
    await waitFor(() => expect(st.getState().failFast).toBe(false));
  });

  it("执行超时：store 毫秒 → 界面秒；填 90 → 90000；清空 → null（跟随全局默认）", async () => {
    const { st } = renderPanel({ maxRuntimeMs: 30000 });
    // antd InputNumber 把 data-testid 透传到 <input> 本身（不是外层 span）
    const el = await screen.findByTestId("scene-settings-timeout") as unknown as HTMLInputElement;
    expect(el.value).toBe("30");

    fireEvent.change(el, { target: { value: "90" } });
    await waitFor(() => expect(st.getState().maxRuntimeMs).toBe(90000));

    fireEvent.change(el, { target: { value: "" } });
    await waitFor(() => expect(st.getState().maxRuntimeMs).toBeNull());
  });

  it("可见性：切「仅自己可见」→ store.projectPublic=false", async () => {
    const { st } = renderPanel();
    const sel = await screen.findByTestId("scene-settings-visibility");
    expect(sel.textContent).toContain("项目公开");

    fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
    const opt = await waitFor(() => {
      const o = Array.from(document.querySelectorAll(".ant-select-item-option"))
        .find((e) => (e.textContent ?? "").includes("仅自己可见"));
      if (!o) throw new Error("下拉里没有「仅自己可见」");
      return o as HTMLElement;
    });
    fireEvent.click(opt);
    await waitFor(() => expect(st.getState().projectPublic).toBe(false));
  });

  it("只读：三个控件都 disabled（看得见现状、改不了），关闭钮可用", async () => {
    const { onClose } = renderPanel({ readOnly: true });
    const sw = (await screen.findByTestId("scene-settings-failfast")) as HTMLButtonElement;
    const timeout = screen.getByTestId("scene-settings-timeout") as unknown as HTMLInputElement;
    const vis = screen.getByTestId("scene-settings-visibility")
      .querySelector("input") as HTMLInputElement | null;
    expect(sw.disabled).toBe(true);
    expect(timeout.disabled).toBe(true);
    // 只读 Select：antd 在 disabled 时可能不渲染 search input → 断言容器带 disabled 类
    if (vis) expect(vis.disabled).toBe(true);
    else expect(screen.getByTestId("scene-settings-visibility").className).toContain("disabled");

    fireEvent.click(screen.getByTestId("scene-settings-close"));
    expect(onClose).toHaveBeenCalled();
  });
});
