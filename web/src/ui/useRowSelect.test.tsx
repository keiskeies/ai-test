// useRowSelect 的六条硬契约（44 处列表复用，勾选语义坏了批量条全错）：
//   ① pickVisible 勾/取消只作用本页，且退出「所有数据」态；
//   ② selectAll 走 fetchAllIds，truncated 时不许叫「已全选」（selAll=false）并 toast 截断；
//   ③ resetKey 变（筛选变）就清空勾选并退出所有数据；首次挂载不清；
//   ④ enabled=false → rowSelection 为 undefined（不画勾选列）；
//   ⑤ 列宽按有无 fetchAllIds 在 72/88 间自动选；
//   ⑥ 跨页勾选（选中数 ≠ 本页命中数）时 bulk 给 pageLabel 说清分布，pageCount 置 undefined。
import { renderHook, act } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useRowSelect, SELECT_COL_WIDTH, SELECT_COL_WIDTH_SCOPE } from "./useRowSelect";

type Row = { id: string };
const rows: Row[] = [{ id: "a" }, { id: "b" }, { id: "c" }];
const getId = (r: Row) => r.id;
const base = { rows, getId, testIdPrefix: "t" } as const;

describe("useRowSelect", () => {
  it("pickVisible(true) 勾上本页全部，再点取消只移除本页", () => {
    const { result } = renderHook(() => useRowSelect({ ...base }));
    act(() => result.current.pickVisible(true));
    expect(result.current.selected).toEqual(["a", "b", "c"]);
    act(() => result.current.pickVisible(false));
    expect(result.current.selected).toEqual([]);
  });

  it("selectAll 拉全量；truncated=false 才算全选", async () => {
    const fetchAllIds = vi.fn(async () => ({ ids: ["a", "b", "c", "d"], truncated: false }));
    const { result } = renderHook(() => useRowSelect({ ...base, fetchAllIds }));
    await act(() => result.current.selectAll());
    expect(result.current.selected).toEqual(["a", "b", "c", "d"]);
    expect(result.current.selAll).toBe(true);
  });

  it("selectAll 被上限截断时 selAll=false（前 N 条不是全量）", async () => {
    const fetchAllIds = vi.fn(async () => ({ ids: ["a"], truncated: true }));
    const { result } = renderHook(() => useRowSelect({ ...base, fetchAllIds }));
    await act(() => result.current.selectAll());
    expect(result.current.selected).toEqual(["a"]);
    expect(result.current.selAll).toBe(false);
  });

  it("resetKey 变化清空勾选并退出所有数据", async () => {
    const fetchAllIds = vi.fn(async () => ({ ids: ["a"], truncated: false }));
    const { result, rerender } = renderHook(({ rk }: { rk: string }) => useRowSelect({ ...base, fetchAllIds, resetKey: rk }), { initialProps: { rk: "f1" } });
    await act(() => result.current.selectAll());
    expect(result.current.selAll).toBe(true);
    rerender({ rk: "f2" });
    expect(result.current.selected).toEqual([]);
    expect(result.current.selAll).toBe(false);
  });

  it("enabled=false → rowSelection 为 undefined（不画勾选列）", () => {
    const { result } = renderHook(() => useRowSelect({ ...base, enabled: false }));
    expect(result.current.rowSelection).toBeUndefined();
  });

  it("列宽按有无 fetchAllIds 自动选 72/88", () => {
    const noScope = renderHook(() => useRowSelect({ ...base }));
    expect((noScope.result.current.rowSelection as any)?.columnWidth).toBe(SELECT_COL_WIDTH);
    const withScope = renderHook(() => useRowSelect({ ...base, fetchAllIds: async () => ({ ids: [], truncated: false }) }));
    expect((withScope.result.current.rowSelection as any)?.columnWidth).toBe(SELECT_COL_WIDTH_SCOPE);
  });

  it("跨页勾选时 bulk 给 pageLabel、pageCount 置 undefined", async () => {
    const fetchAllIds = vi.fn(async () => ({ ids: ["a", "z"], truncated: false })); // z 不在本页
    const { result } = renderHook(() => useRowSelect({ ...base, fetchAllIds }));
    await act(() => result.current.selectAll());
    expect(result.current.bulk.count).toBe(2);
    expect(result.current.bulk.pageCount).toBeUndefined();
    expect(result.current.bulk.pageLabel).toBeTruthy();
  });
});
