// G05 分类插入面板（ui/CommandInsertMenu.tsx）的组件级钉：7 分类分组、可折叠、可搜索、
// 空结果走 EmptyState、键盘可达、说明一句话。表与词全部 import 真模块（与
// pages/uiCaseDetail.tsx 的 descriptor 同源），不造玩具表。
// jsdom 没有排版引擎：滚动容器这里钉的是**声明**（style.overflowY/maxHeight）——排版实测
// 属浏览器层，见交付报告「未实测」。Escape 关闭走 AnchorMenu 的 window 监听，是真链路。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ConfigProvider } from "antd";
import CommandInsertMenu from "./CommandInsertMenu";
import { COMMAND_CATEGORIES, COMMAND_HINTS, COMMAND_TYPES, INSERTABLE_UI, LABELS } from "./commands";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

const panelCmdButtons = () => Array.from(document.querySelectorAll<HTMLElement>(
  "[data-testid^='cmd-insert-panel-cmd-']"))
  .map((el) => el.getAttribute("data-testid")!.replace("cmd-insert-panel-cmd-", ""));

function mount(over: Partial<Parameters<typeof CommandInsertMenu>[0]> = {}) {
  const onPick = vi.fn();
  const onClose = vi.fn();
  render(<ConfigProvider theme={{ token: { motion: false } }}>
    <CommandInsertMenu
      open anchor={document.createElement("div")} onClose={onClose} onPick={onPick}
      categories={COMMAND_CATEGORIES} labels={LABELS} descriptions={COMMAND_HINTS}
      insertable={INSERTABLE_UI} testId="cmd-insert-panel" {...over} />
  </ConfigProvider>);
  return { onPick, onClose };
}

afterEach(() => cleanup());

describe("G05 插入面板：分组来自 COMMAND_CATEGORIES，一条命令都不许丢", () => {
  it("7 个分类头按表序渲染且带计数；命令行 = 各分类成员合计 = 44；「UI 列表导入」保留空组并写明暂无命令", () => {
    mount();
    const heads = COMMAND_CATEGORIES.map((c) =>
      screen.getByTestId("cmd-insert-panel-cat-" + c.key).textContent);
    expect(heads).toEqual(["浏览器操作（8）", "弹窗操作（2）", "元素操作（19）", "鼠标操作（6）",
      "输入操作（4）", "流程控制（5）", "UI 列表导入（0）"]);
    expect(panelCmdButtons().sort()).toEqual([...COMMAND_TYPES].sort());
    expect(screen.getByTestId("cmd-insert-panel-cat-list_import").parentElement?.textContent)
      .toContain("暂无命令");
  });

  it("命令行带一句话说明（COMMAND_HINTS），且被拦/表外类型进不来：insertable 收口后 cmd 数缩水", () => {
    mount();
    expect(screen.getByTestId("cmd-insert-panel-cmd-drag").textContent)
      .toContain("把源元素拖到目标元素上");
    mountReset();
    mount({ insertable: ["click", "open"] });
    expect(panelCmdButtons().sort()).toEqual(["click", "open"]);
    expect(screen.queryByTestId("cmd-insert-panel-cmd-js")).toBeNull();
  });
});

describe("G05 插入面板：折叠", () => {
  it("点分类头收起该类命令（aria-expanded 翻面），再点恢复；其它分类不受牵连", () => {
    mount();
    const head = screen.getByTestId("cmd-insert-panel-cat-browser");
    expect(head.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("cmd-insert-panel-cmd-open")).toBeNull();
    expect(screen.getByTestId("cmd-insert-panel-cmd-click")).not.toBeNull(); // 鼠标操作还在
    fireEvent.click(head);
    expect(screen.getByTestId("cmd-insert-panel-cmd-open")).not.toBeNull();
  });
});

describe("G05 插入面板：搜索真的能定位命令", () => {
  it("按中文名搜「拖」只剩拖拽；按说明搜「存进变量」命中 get_text/get_attr；按类型原文也命中", () => {
    mount();
    fireEvent.change(screen.getByTestId("cmd-insert-panel-search"), { target: { value: "拖" } });
    expect(panelCmdButtons()).toEqual(["drag"]);
    fireEvent.change(screen.getByTestId("cmd-insert-panel-search"), { target: { value: "存进变量" } });
    expect(panelCmdButtons()).toEqual(["extract", "get_text", "get_attr"]);
    fireEvent.change(screen.getByTestId("cmd-insert-panel-search"), { target: { value: "assert_element" } });
    expect(panelCmdButtons()).toEqual(["assert_element"]);
  });

  it("无命中走 EmptyState(filtered) 带「清空搜索」主行动；点它恢复全量（空组在搜索态隐藏）", () => {
    mount();
    fireEvent.change(screen.getByTestId("cmd-insert-panel-search"), { target: { value: "zzz不存在" } });
    const empty = screen.getByTestId("cmd-insert-panel-empty");
    expect(empty.textContent).toContain("没有匹配");
    expect(empty.textContent).toContain("清空搜索");
    expect(screen.queryByTestId("cmd-insert-panel-cat-list_import")).toBeNull(); // 搜索态无空组噪音
    fireEvent.click(screen.getByText("清空搜索"));
    expect(screen.queryByTestId("cmd-insert-panel-empty")).toBeNull();
    expect(panelCmdButtons().sort()).toEqual([...COMMAND_TYPES].sort());
  });
});

describe("G05 插入面板：键盘可达 + 显式滚动容器 + 选中语义", () => {
  it("分类头与命令行都是原生 button（可 Tab 聚焦、Enter 即点击是浏览器原生行为）；搜索框 autofocus；Esc 关面板", () => {
    const { onClose } = mount();
    expect(screen.getByTestId("cmd-insert-panel-cat-browser").tagName).toBe("BUTTON");
    expect(screen.getByTestId("cmd-insert-panel-cmd-click").tagName).toBe("BUTTON");
    expect(document.activeElement).toBe(screen.getByTestId("cmd-insert-panel-search"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("滚动容器是显式声明（overflowY:auto + maxHeight）——jsdom 量不了排版，钉声明", () => {
    mount();
    const list = screen.getByTestId("cmd-insert-panel-list");
    expect(list.style.overflowY).toBe("auto");
    expect(list.style.maxHeight).toBe("300px");
  });

  it("点命令 → onPick(type) + onClose 各一次；点分类头不触发 onPick", () => {
    const { onPick, onClose } = mount();
    fireEvent.click(screen.getByTestId("cmd-insert-panel-cmd-drag"));
    expect(onPick.mock.calls).toEqual([["drag"]]);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByTestId("cmd-insert-panel-cat-mouse"));
    expect(onPick).toHaveBeenCalledTimes(1);
  });
});

function mountReset(): void { cleanup(); }
