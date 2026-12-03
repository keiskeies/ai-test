// 两个浮层壳的契约：宽度只走档位、desc 进标题区、footer 走同一条停靠带。
// 这三条一旦松动，87 个浮层会各自长回字面量宽度与各自的按钮排布。
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import DrawerShell from "./DrawerShell";
import ModalShell from "./ModalShell";

// antd 的 Drawer/Modal 渲染在 portal 里（document.body），不在 render 的 container 下；
// 组件还会问 matchMedia（jsdom 没有），照项目惯例就地补一个。
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

afterEach(cleanup);

const q = <T extends Element = HTMLElement>(sel: string): T | null =>
  document.body.querySelector<T>(sel);

describe("DrawerShell", () => {
  it("四档宽度按 480/640/800/1000 映射，full 为 100%", () => {
    for (const [size, w] of [["sm", 480], ["md", 640], ["lg", 800], ["xl", 1000]] as const) {
      render(<DrawerShell open size={size} title="t">x</DrawerShell>);
      const wrap = q<HTMLElement>(".ant-drawer-content-wrapper");
      expect(wrap?.style.width, size).toBe(`${w}px`);
      cleanup();
    }
    render(<DrawerShell open size="full" title="t">x</DrawerShell>);
    expect(q<HTMLElement>(".ant-drawer-content-wrapper")?.style.width).toBe("100%");
  });

  it("desc 渲染在标题下方，footer 进停靠带", () => {
    render(
      <DrawerShell open title="编辑用例" desc="保存后立即生效" footer={<button>保存</button>}>x</DrawerShell>,
    );
    expect(q(".tp-shell-title")?.textContent).toBe("编辑用例");
    expect(q(".tp-shell-desc")?.textContent).toBe("保存后立即生效");
    expect(q(".tp-shell-footer")).not.toBeNull();
  });

  it("bodyPadding=flush 时 body 零内边距，但仍保留调用方的 body 样式", () => {
    render(
      <DrawerShell open title="t" bodyPadding="flush" styles={{ body: { background: "red" } }}>x</DrawerShell>,
    );
    const body = q<HTMLElement>(".ant-drawer-body")!;
    expect(body.style.padding).toBe("0px");
    expect(body.style.background).toBe("red");
  });
});

describe("ModalShell", () => {
  it("四档宽度按 480/640/840/960 映射", () => {
    for (const [size, w] of [["sm", 480], ["md", 640], ["lg", 840], ["xl", 960]] as const) {
      render(<ModalShell open size={size} title="t">x</ModalShell>);
      const modal = q<HTMLElement>(".ant-modal");
      expect(modal?.style.width, size).toBe(`${w}px`);
      cleanup();
    }
  });

  it("footer 走停靠带；不传 footer 时交给 antd 默认（不渲染空条）", () => {
    render(<ModalShell open title="t" footer={<button>确定</button>}>x</ModalShell>);
    expect(q(".tp-shell-footer")).not.toBeNull();
    cleanup();
    render(<ModalShell open title="t">x</ModalShell>);
    expect(q(".tp-shell-footer")).toBeNull();
  });

  it("body 上限吃视口高（100dvh - 240），不整页滚", () => {
    render(<ModalShell open title="t">x</ModalShell>);
    const body = q<HTMLElement>(".ant-modal-body")!;
    expect(body.style.maxHeight).toBe("calc(100dvh - 240px)");
    expect(body.style.overflowY).toBe("auto");
  });
});
