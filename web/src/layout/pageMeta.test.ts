// pageMeta.ts 页面元数据 store 单测（收敛测试债①：同值不重渲染优化，零直接测试）。
// 钉住：setMeta 同值跳过（页面重渲染不拖顶栏重渲染）、null 复位、resetPageMeta 清空。
import { afterEach, describe, expect, it } from "vitest";
import { usePageMeta, resetPageMeta } from "./pageMeta";

afterEach(() => { resetPageMeta(); });

describe("usePageMeta.setMeta", () => {
  it("初始 meta = null", () => {
    expect(usePageMeta.getState().meta).toBeNull();
  });
  it("setMeta 写入新 meta", () => {
    usePageMeta.getState().setMeta({ path: "/a", title: "页A" });
    expect(usePageMeta.getState().meta?.title).toBe("页A");
  });
  it("同值 setMeta 不产生新对象（不拖顶栏重渲染）", () => {
    usePageMeta.getState().setMeta({ path: "/a", title: "页A" });
    const first = usePageMeta.getState().meta;
    usePageMeta.getState().setMeta({ path: "/a", title: "页A" });
    expect(usePageMeta.getState().meta).toBe(first);
  });
  it("path 变了 → 产生新对象", () => {
    usePageMeta.getState().setMeta({ path: "/a", title: "页A" });
    const first = usePageMeta.getState().meta;
    usePageMeta.getState().setMeta({ path: "/b", title: "页A" });
    expect(usePageMeta.getState().meta).not.toBe(first);
  });
  it("title 变了 → 产生新对象", () => {
    usePageMeta.getState().setMeta({ path: "/a", title: "页A" });
    const first = usePageMeta.getState().meta;
    usePageMeta.getState().setMeta({ path: "/a", title: "页B" });
    expect(usePageMeta.getState().meta).not.toBe(first);
  });
  it("setMeta(null) 复位", () => {
    usePageMeta.getState().setMeta({ path: "/a", title: "页A" });
    usePageMeta.getState().setMeta(null);
    expect(usePageMeta.getState().meta).toBeNull();
  });
  it("已是 null 再 setMeta(null) 不产生新对象", () => {
    usePageMeta.getState().setMeta(null);
    const before = usePageMeta.getState().meta;
    usePageMeta.getState().setMeta(null);
    expect(usePageMeta.getState().meta).toBe(before);
  });
});

describe("resetPageMeta", () => {
  it("清空 meta", () => {
    usePageMeta.getState().setMeta({ path: "/a", title: "页A" });
    resetPageMeta();
    expect(usePageMeta.getState().meta).toBeNull();
  });
});