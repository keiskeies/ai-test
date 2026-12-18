// selectAll 的硬契约（15 处列表「选择所有数据」共用，上限截断错了会静默只选前 N 条）：
//   ① MAX_SELECT_ALL=500（后端 batch schema 同尺）；
//   ② fetchAllIdsByCursor 按游标翻页拉全量 id，去重；到上限看「还有没有下一页」定 truncated；
//   ③ fetchAllIds 按 200/页翻页，不足一页或拿满 total 即止；超 max 才 truncated。
import { describe, expect, it, vi } from "vitest";
import { MAX_SELECT_ALL, fetchAllIdsByCursor, fetchAllIds } from "./selectAll";

describe("MAX_SELECT_ALL", () => {
  it("后端 batch 同尺 500", () => { expect(MAX_SELECT_ALL).toBe(500); });
});

describe("fetchAllIdsByCursor", () => {
  it("按游标翻完所有页，去重", async () => {
    const pages = [
      { items: [{ id: "a" }, { id: "b" }], next_cursor: "c1" },
      { items: [{ id: "c" }, { id: "a" }], next_cursor: null }, // a 重复
    ];
    const fetchPage = vi.fn(async (cur) => pages[cur === null ? 0 : 1]);
    const res = await fetchAllIdsByCursor(fetchPage, (r) => r.id);
    expect(res.ids).toEqual(["a", "b", "c"]);
    expect(res.truncated).toBe(false);
  });

  it("到上限且还有下一页 → truncated=true", async () => {
    const big = Array.from({ length: MAX_SELECT_ALL }, (_, i) => ({ id: `i${i}` }));
    const fetchPage = vi.fn(async () => ({ items: big, next_cursor: "more" }));
    const res = await fetchAllIdsByCursor(fetchPage, (r) => r.id);
    expect(res.ids).toHaveLength(MAX_SELECT_ALL);
    expect(res.truncated).toBe(true);
  });

  it("到上限但无下一页 → 刚好拿满，不算截断", async () => {
    const big = Array.from({ length: MAX_SELECT_ALL }, (_, i) => ({ id: `i${i}` }));
    const fetchPage = vi.fn(async () => ({ items: big, next_cursor: null }));
    const res = await fetchAllIdsByCursor(fetchPage, (r) => r.id);
    expect(res.truncated).toBe(false);
  });
});

describe("fetchAllIds", () => {
  it("不足一页（<200）即止", async () => {
    const fetchPage = vi.fn(async () => ({ items: [{ id: "a" }], total: 1 }));
    const res = await fetchAllIds(fetchPage, (r) => r.id);
    expect(res.ids).toEqual(["a"]);
    expect(res.truncated).toBe(false);
  });

  it("拿满服务端 total 即止", async () => {
    const page200 = Array.from({ length: 200 }, (_, i) => ({ id: `i${i}` }));
    const fetchPage = vi.fn(async () => ({ items: page200, total: 200 }));
    const res = await fetchAllIds(fetchPage, (r) => r.id);
    expect(res.ids).toHaveLength(200);
    expect(res.truncated).toBe(false);
  });

  it("超 max 才 truncated，且截到 max", async () => {
    let call = 0;
    const fetchPage = vi.fn(async () => {
      call += 1;
      const base = (call - 1) * 200;
      return { items: Array.from({ length: 200 }, (_, i) => ({ id: `i${base + i}` })), total: 1000 };
    });
    const res = await fetchAllIds(fetchPage, (r) => r.id);
    expect(res.ids).toHaveLength(MAX_SELECT_ALL);
    expect(res.truncated).toBe(true);
  });
});
