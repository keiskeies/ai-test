// previewLink.ts 候选卡→预览页接缝单测（收敛测试债①：纯函数 + 三态校验，零直接测试）。
// 钉住：storage 键拼接、hash 路由地址、readPreviewEntry 的四态（ok/missing/corrupt/bad_graph）、
// previewableGraph 的 §7.4 形状判定。sessionStorage 用 stub（jsdom 环境）。
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PREVIEW_KEY_PREFIX, previewStorageKey, previewPageUrl, readPreviewEntry, previewableGraph,
} from "./previewLink";

afterEach(() => { vi.restoreAllMocks(); });

describe("previewStorageKey / previewPageUrl", () => {
  it("键 = 前缀:runId:planIndex", () => {
    expect(previewStorageKey("run-1", 2)).toBe(PREVIEW_KEY_PREFIX + ":run-1:2");
  });
  it("地址是 hash 路由 + encodeURIComponent 键", () => {
    expect(previewPageUrl("a b")).toBe("#/scene-preview?k=a%20b");
  });
});

describe("readPreviewEntry 四态", () => {
  it("空键 → missing", () => {
    expect(readPreviewEntry(null)).toEqual({ kind: "missing" });
    expect(readPreviewEntry(undefined)).toEqual({ kind: "missing" });
    expect(readPreviewEntry("")).toEqual({ kind: "missing" });
  });
  it("键不存在 → missing", () => {
    vi.stubGlobal("sessionStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    expect(readPreviewEntry("k")).toEqual({ kind: "missing" });
  });
  it("JSON 解析不出 → corrupt", () => {
    vi.stubGlobal("sessionStorage", { getItem: () => "not json", setItem: () => {}, removeItem: () => {} });
    expect(readPreviewEntry("k")).toEqual({ kind: "corrupt" });
  });
  it("graph 无 nodes 数组 → bad_graph", () => {
    vi.stubGlobal("sessionStorage", { getItem: () => JSON.stringify({ plan_name: "p", graph: {} }), setItem: () => {}, removeItem: () => {} });
    expect(readPreviewEntry("k")).toEqual({ kind: "bad_graph" });
  });
  it("合法信封 → ok（planName/graph/projectId）", () => {
    const env = { plan_name: "方案A", graph: { nodes: [] }, project_id: "p1" };
    vi.stubGlobal("sessionStorage", { getItem: () => JSON.stringify(env), setItem: () => {}, removeItem: () => {} });
    const r = readPreviewEntry("k");
    expect(r.kind).toBe("ok");
    if (r.kind === "ok") { expect(r.planName).toBe("方案A"); expect(r.projectId).toBe("p1"); }
  });
  it("plan_name 缺失 → 兜底「未命名方案」；project_id 非串 → null", () => {
    vi.stubGlobal("sessionStorage", { getItem: () => JSON.stringify({ graph: { nodes: [] } }), setItem: () => {}, removeItem: () => {} });
    const r = readPreviewEntry("k");
    if (r.kind === "ok") { expect(r.planName).toBe("未命名方案"); expect(r.projectId).toBeNull(); }
  });
});

describe("previewableGraph：§7.4 形状判定", () => {
  it("对象 + nodes 数组 → true", () => {
    expect(previewableGraph({ nodes: [] })).toBe(true);
  });
  it("无 nodes / nodes 非数组 / 数组本身 / null → false", () => {
    expect(previewableGraph({})).toBe(false);
    expect(previewableGraph({ nodes: "x" })).toBe(false);
    expect(previewableGraph([])).toBe(false);
    expect(previewableGraph(null)).toBe(false);
  });
});