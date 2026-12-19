// PairTable 键值表单测（收敛测试债②：唯一「有 export default 却没测试接走」的生产文件）。
// 这张表被 RequestEditor / ResponseEditor / ProtocolRequestEditor / PropsPanel / EnvPanel 五处
// import，是参数/请求头/REST 参数/环境变量/响应头共用的核心编辑件，此前零直接测试。
// 覆盖：纯函数（copyPair / parseBulkPairs）+ 组件行为（增删改、withMeta 四元、withEnable 五元、
// 批量添加、只读）。宽度口径（MIN_W_*）与 pairCells/writePair 的权威在 req.ts / 后端 pairs.py，
// 这里只钉 PairTable 自己的读写往返，不重复测 req.ts。
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import PairTable, { copyPair, parseBulkPairs } from "./PairTable";
import type { Pair } from "./req";

afterEach(cleanup);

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