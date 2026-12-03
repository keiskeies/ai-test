// 列表页的「列宽被压扁」是全站通病（2026-11-25 场景编排实机截图：中文一字一行、
// 表头 100px 高）。修法在 AdminTable 适配层按业务列 width 合计写 CSS 变量，
// 由 styles.css 给 table 设 min-width。这里钉住「合计够大才写、小表不写、
// 调用方的 style 不被吃掉」三件事——漏掉任何一件都会让某一页重新变乱。
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import AdminTable from "./AdminTable";

// antd 的响应式观察器要 matchMedia，jsdom 没有（同 AdbDebugPanel.test.tsx:37 的项目惯例）
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

const cols = (widths: number[]) => widths.map((w, i) => ({
  title: "列" + i, dataIndex: "c" + i, width: w,
}));

function rootStyle(widths: number[], extraStyle?: React.CSSProperties): string {
  const { container } = render(
    <AdminTable rowKey="id" dataSource={[]} columns={cols(widths)} style={extraStyle} />,
  );
  // ProTable 把 style 透传给自己内部的某个节点（版本间会换），别绑死具体选择器——
  // 这里扫整棵子树，只要有一处写下变量就算接通（styles.css 的选择器也不绑节点）。
  return [...container.querySelectorAll<HTMLElement>("[style]")]
    .map((n) => n.getAttribute("style") ?? "").join(" | ");
}

describe("AdminTable 列宽保底", () => {
  it("列宽合计 ≥800 时写出 --tp-table-min", () => {
    // 200+100+700 = 1000
    expect(rootStyle([200, 100, 700])).toContain("--tp-table-min: 1000px");
  });

  it("列少 / 合计不足时什么都不写（小表仍自适应撑满容器）", () => {
    expect(rootStyle([200, 100])).not.toContain("--tp-table-min");
    expect(rootStyle([120, 120, 130])).not.toContain("--tp-table-min");
  });

  it("调用方自己的 style 不被覆盖", () => {
    const s = rootStyle([200, 100, 700], { marginTop: 12 });
    expect(s).toContain("margin-top: 12px");
    expect(s).toContain("--tp-table-min: 1000px");
  });
});


// 密度是固定的版式决定（业主 2026-12-02 否掉「舒适/紧凑」开关）：
// 全站列表恒 compact，没有开关、没有本地偏好；只有调用点显式传 size 才能改。
describe("列表密度恒为标准（2026-12-03：单行 40 / 双行 48）", () => {
  beforeEach(() => { cleanup(); localStorage.clear(); });

  it("默认就是 middle，不再读任何本地偏好", () => {
    const { container } = render(
      <AdminTable rowKey="id" dataSource={[]} columns={cols([200])} />,
    );
    expect((container.querySelector(".ant-table") as HTMLElement).className)
      .toContain("ant-table-middle");
    expect(localStorage.getItem("tp.ui._global.table.density")).toBeNull();
  });

  it("调用点显式 size 仍优先（个别页面要用大行高时不被迫改适配层）", () => {
    const { container } = render(
      <AdminTable rowKey="id" dataSource={[]} columns={cols([200])} size="middle" />,
    );
    expect((container.querySelector(".ant-table") as HTMLElement).className)
      .not.toContain("ant-table-small");
  });
});

describe("网格键盘（交互规范 §9）", () => {
  const data = [{ id: "1", name: "A" }, { id: "2", name: "B" }];
  function renderGrid() {
    return render(
      <AdminTable rowKey="id" dataSource={data} rowSelection={{}}
        columns={[{ title: "名称", dataIndex: "name",
          render: (v: string) => <a href="#" data-testid={"open-" + v}>{v}</a> }]} />,
    );
  }

  it("行可聚焦，↑↓ 移动焦点，Space 勾选，Enter 打开", () => {
    const { container } = renderGrid();
    const rows = container.querySelectorAll<HTMLElement>("tr.ant-table-row");
    expect(rows[0].getAttribute("tabindex")).toBe("0");
    rows[0].focus();
    fireEvent.keyDown(rows[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows[1]);
    fireEvent.keyDown(rows[1], { key: "ArrowUp" });
    expect(document.activeElement).toBe(rows[0]);

    const cb = rows[1].querySelector<HTMLInputElement>("input[type=checkbox]")!;
    expect(cb.checked).toBe(false);
    fireEvent.keyDown(rows[1], { key: " " });
    expect(cb.checked).toBe(true);

    const link = within(rows[1]).getByTestId("open-B");
    const click = vi.spyOn(link, "click").mockImplementation(() => {});
    fireEvent.keyDown(rows[1], { key: "Enter" });
    expect(click).toHaveBeenCalledTimes(1);
    click.mockRestore();
  });
});
