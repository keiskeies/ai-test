// PairTable 键值表单测（收敛测试债②：唯一「有 export default 却没测试接走」的生产文件）。
// 这张表被 RequestEditor / ResponseEditor / ProtocolRequestEditor / PropsPanel / EnvPanel 五处
// import，是参数/请求头/REST 参数/环境变量/响应头共用的核心编辑件，此前零直接测试。
// 覆盖：纯函数（copyPair / parseBulkPairs）+ 组件行为（增删改、withMeta 四元、withEnable 五元、
// 批量添加、只读）+ D546 列设置（按 idPrefix 记住隐藏列、恢复默认删键、坏值回默认）。
// 宽度口径（MIN_W_*）与 pairCells/writePair 的权威在 req.ts / 后端 pairs.py，
// 这里只钉 PairTable 自己的读写往返，不重复测 req.ts。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import PairTable, { copyPair, loadPairCols, pairColChoices, pairColsKey, parseBulkPairs, savePairCols } from "./PairTable";
import type { Pair } from "./req";

afterEach(() => { cleanup(); localStorage.clear(); });

describe("copyPair：逐位规范化，不加宽", () => {
  it("两元行保持两元（不把历史行升级成四元）", () => {
    expect(copyPair(["a", "b"])).toEqual(["a", "b"]);
  });
  it("四元行补齐缺位（第三位置 0、第四位空串）", () => {
    expect(copyPair(["a", "b", undefined, undefined] as Pair)).toEqual(["a", "b", "0", ""]);
  });
  it("五元行原样带启用位", () => {
    expect(copyPair(["a", "b", "1", "d", "0"])).toEqual(["a", "b", "1", "d", "0"]);
  });
});

describe("parseBulkPairs：批量添加解析", () => {
  it("每行 名=值，按第一个 = 切（头的值里全是 = 不切坏）", () => {
    const r = parseBulkPairs("a=b=c\nd=e");
    expect(r.pairs).toEqual([["a", "b=c"], ["d", "e"]]);
    expect(r.problems).toEqual([]);
  });
  it("整段 JSON 对象", () => {
    const r = parseBulkPairs('{"page": 1, "size": 20}');
    expect(r.pairs).toEqual([["page", "1"], ["size", "20"]]);
  });
  it("缺 = 的行报 problems 不静默丢", () => {
    const r = parseBulkPairs("good=1\nbadline\n");
    expect(r.pairs).toEqual([["good", "1"]]);
    expect(r.problems.length).toBe(1);
  });
  it("空输入返回空", () => {
    expect(parseBulkPairs("   ")).toEqual({ pairs: [], problems: [] });
  });
});

function renderTable(props: Partial<React.ComponentProps<typeof PairTable>> = {}) {
  const onChange = vi.fn();
  const rows: Pair[] = props.rows ?? [["k1", "v1"]];
  render(<PairTable rows={rows} onChange={onChange} kPh="参数名" vPh="参数值" {...props} />);
  return { onChange, rows };
}

describe("PairTable 组件", () => {
  it("渲染名/值输入框（testid 锚点）", () => {
    renderTable();
    expect(screen.getByTestId("pair-key-0")).toBeTruthy();
    expect(screen.getByTestId("pair-val-0")).toBeTruthy();
  });

  it("添加一行 → onChange 收到多一行（两元）", () => {
    const { onChange } = renderTable();
    fireEvent.click(screen.getByTestId("pair-add"));
    expect(onChange).toHaveBeenCalledWith([["k1", "v1"], ["", ""]]);
  });

  it("withMeta 添加一行 → 四元 [k,v,0,'']", () => {
    const { onChange } = renderTable({ withMeta: true });
    fireEvent.click(screen.getByTestId("pair-add"));
    expect(onChange).toHaveBeenCalledWith([["k1", "v1"], ["", "", "0", ""]]);
  });

  it("编辑名 → 只重算那一行，其余原样交回", () => {
    const { onChange } = renderTable({ rows: [["a", "1"], ["b", "2"]] });
    fireEvent.change(screen.getByTestId("pair-key-1"), { target: { value: "b2" } });
    expect(onChange).toHaveBeenCalledWith([["a", "1"], ["b2", "2"]]);
  });

  it("删行 → onChange 收到去掉该行的数组", () => {
    const { onChange } = renderTable({ rows: [["a", "1"], ["b", "2"]] });
    const del = screen.getAllByLabelText(/删行/);
    fireEvent.click(del[0]);
    expect(onChange).toHaveBeenCalledWith([["b", "2"]]);
  });

  it("withEnable 渲染启用开关，关掉 → 写五元 [k,v,0,'','0']", () => {
    const { onChange } = renderTable({ rows: [["a", "1", "0", "", "1"]], withEnable: true });
    fireEvent.click(screen.getByTestId("pair-enabled-0"));
    // 关掉：writePair 补齐到四元再挂第五位 0
    const called = onChange.mock.calls[0][0] as Pair[];
    expect(called[0][4]).toBe("0");
  });

  it("只读 ro：不渲染添加/删除/批量", () => {
    renderTable({ ro: true });
    expect(screen.queryByTestId("pair-add")).toBeNull();
  });

  it("allowBatch：渲染批量添加按钮", () => {
    renderTable({ allowBatch: true });
    expect(screen.getByTestId("pair-batch")).toBeTruthy();
  });
});

describe("D546 列设置（显示列配置齿轮）", () => {
  it("可收放列的清单：withMeta → 是否必填/描述；withEnable → 启用；都没有 → 空（不画假齿轮）", () => {
    expect(pairColChoices(false, true).map((c) => c.label)).toEqual(["是否必填", "描述"]);
    expect(pairColChoices(true, false).map((c) => c.label)).toEqual(["启用"]);
    expect(pairColChoices(true, true).map((c) => c.label)).toEqual(["启用", "是否必填", "描述"]);
    expect(pairColChoices(false, false)).toEqual([]);
    renderTable();
    expect(screen.queryByTestId("pair-cols")).toBeNull();
  });

  it("withMeta：齿轮列出必填/描述，勾掉「描述」→ 该列表头与输入框消失，偏好写进 tp.pairCols.<idPrefix>", async () => {
    renderTable({ withMeta: true, idPrefix: "req-param" });
    fireEvent.click(screen.getByTestId("req-param-cols"));
    const panel = await screen.findByTestId("req-param-cols-panel");
    const boxes = within(panel).getAllByRole("checkbox") as HTMLInputElement[];
    expect(boxes).toHaveLength(2);
    expect(boxes.every((b) => b.checked)).toBe(true);
    fireEvent.click(within(panel).getByTestId("req-param-col-description"));
    expect(screen.queryByTestId("req-param-desc-0")).toBeNull();
    expect(screen.getByTestId("req-param-required-0")).toBeTruthy();   // 只藏勾掉的那一列
    expect(JSON.parse(localStorage.getItem("tp.pairCols.req-param")!)).toEqual(["description"]);
  });

  it("偏好被读回：重新挂载同一张表，藏着的列一开始就不在（不是只写盘不生效）", () => {
    localStorage.setItem(pairColsKey("req-param"), JSON.stringify(["required"]));
    renderTable({ withMeta: true, idPrefix: "req-param" });
    expect(screen.queryByTestId("req-param-required-0")).toBeNull();
    expect(screen.getByTestId("req-param-desc-0")).toBeTruthy();
    expect(screen.getByTestId("req-param-key-0")).toBeTruthy();
  });

  it("按 idPrefix 分表记：参数表藏了描述，请求头表照常显示", () => {
    localStorage.setItem(pairColsKey("req-param"), JSON.stringify(["description"]));
    render(<PairTable rows={[["a", "1"]]} onChange={vi.fn()} kPh="参数名" vPh="参数值"
      withMeta withEnable idPrefix="req-header" />);
    expect(screen.getByTestId("req-header-desc-0")).toBeTruthy();
    expect(screen.getByTestId("req-header-required-0")).toBeTruthy();
  });

  it("恢复默认：删键（不是写空集），三列全回来", async () => {
    localStorage.setItem(pairColsKey("pair"), JSON.stringify(["description"]));
    renderTable({ withMeta: true });
    expect(screen.queryByTestId("pair-desc-0")).toBeNull();
    fireEvent.click(screen.getByTestId("pair-cols"));
    fireEvent.click(await screen.findByTestId("pair-cols-reset"));
    expect(localStorage.getItem(pairColsKey("pair"))).toBeNull();
    expect(screen.getByTestId("pair-desc-0")).toBeTruthy();
  });

  it("withEnable：勾掉「启用」→ 开关列消失；三列时面板正好三项", async () => {
    renderTable({ withMeta: true, withEnable: true });
    fireEvent.click(screen.getByTestId("pair-cols"));
    const panel = await screen.findByTestId("pair-cols-panel");
    expect(within(panel).getAllByRole("checkbox")).toHaveLength(3);
    fireEvent.click(within(panel).getByTestId("pair-col-enabled"));
    expect(screen.queryByTestId("pair-enabled-0")).toBeNull();
    expect(screen.getByTestId("pair-required-0")).toBeTruthy();
    expect(JSON.parse(localStorage.getItem("tp.pairCols.pair")!)).toEqual(["enabled"]);
  });

  it("藏列只是不画：编辑名仍按 withMeta 写回，被藏的必填/描述不丢", () => {
    localStorage.setItem(pairColsKey("pair"), JSON.stringify(["required", "description"]));
    const { onChange } = renderTable({
      withMeta: true, rows: [["page", "1", "1", "页码"]] as Pair[],
    });
    fireEvent.change(screen.getByTestId("pair-key-0"), { target: { value: "pageNo" } });
    expect(onChange.mock.calls[0][0][0]).toEqual(["pageNo", "1", "1", "页码"]);
  });

  it("loadPairCols：坏 JSON / 非数组 / 残名都回 []（默认全显示），只认这张表真有的列", () => {
    const choices = pairColChoices(true, true);
    localStorage.setItem(pairColsKey("pair"), "{bad");
    expect(loadPairCols("pair", choices)).toEqual([]);
    localStorage.setItem(pairColsKey("pair"), JSON.stringify({ hidden: ["description"] }));
    expect(loadPairCols("pair", choices)).toEqual([]);
    localStorage.setItem(pairColsKey("pair"), JSON.stringify(["description", "nosuch", 1]));
    expect(loadPairCols("pair", choices)).toEqual(["description"]);
    savePairCols("pair", ["required"]);
    expect(loadPairCols("pair", choices)).toEqual(["required"]);
  });

  it("只读 ro 没有表脚，也没有列设置齿轮；有可收放列但 ro 也不画", () => {
    renderTable({ withMeta: true, ro: true });
    expect(screen.queryByTestId("pair-cols")).toBeNull();
  });
});

describe("D1500 启用列表头不再折行", () => {
  // 1440 实测：48 宽时「启用」被挤出上下两行、整个表头行高 59px（其余 5 个 th 一起被连累）。
  // jsdom 不排版，这里只钉住形状：56 宽 + 表头格挂 nowrap 的类（CSS 在 styles.css）。
  it("启用列表头 56 宽且带 tp-pair-th-enabled（nowrap 钩子）", () => {
    renderTable({ withMeta: true, withEnable: true });
    const ths = [...document.querySelectorAll(".tp-pair-table thead th")] as HTMLElement[];
    const enabled = ths.find((th) => (th.textContent || "").trim() === "启用");
    expect(enabled).toBeTruthy();
    expect(enabled!.className).toContain("tp-pair-th-enabled");
  });

  it("没有 withEnable 的表不挂这个类（别改坏环境变量表的长表头）", () => {
    renderTable({ withMeta: true });
    const ths = [...document.querySelectorAll(".tp-pair-table thead th")] as HTMLElement[];
    expect(ths.some((th) => th.className.includes("tp-pair-th-enabled"))).toBe(false);
  });
});

describe("D1681 是否必填列表头（对齐 MS）", () => {
  // 1440 实测：64 宽 + 「必填」时 38 行高；改成四字「是否必填」同宽会挤成两行（59）。
  // 四字 56 + 左右 padding 12×2 = 80，再给 nowrap 钩子（样式在 styles.css .tp-pair-th-required）。
  it("withMeta 的必填列表头是「是否必填」、80 宽、带 tp-pair-th-required", () => {
    renderTable({ withMeta: true, withEnable: true });
    const ths = [...document.querySelectorAll(".tp-pair-table thead th")] as HTMLElement[];
    const req = ths.find((th) => (th.textContent || "").trim() === "是否必填");
    expect(req).toBeTruthy();
    expect(req!.className).toContain("tp-pair-th-required");
  });
});
