// mindLayout.ts 脑图降级布局单测（收敛测试债①：B2 降级口径，零直接测试）。
// 钉住：mindNodeCount 计数口径（合成组本身一个节点 + 组内用例叶，与服务端 total_nodes 对账）、
// pruneToLevels 层级裁剪（只留前 N 层，更深的整棵收掉，不改入参）。
import { describe, expect, it } from "vitest";
import { MIND_DEGRADE_THRESHOLD, MIND_KEEP_LEVELS, mindNodeCount, pruneToLevels } from "./mindLayout";
import type { MindNode, MindWorkbenchTree } from "../../api/functionalMind";

const mc = (id: string) => ({ id, num: 1, name: "用例", priority: "P0", steps: [], step_count: 0 });
const node = (over: Partial<MindNode> = {}): MindNode => ({
  id: "n1", name: "模块", case_count: 0, cases: [], children: [], ...over,
});
const tree = (over: Partial<MindWorkbenchTree> = {}): MindWorkbenchTree => ({
  nodes: [], unfiled_cases: [], module_count: 0, total_cases: 0, total_nodes: 0, ...over,
});

describe("常量", () => {
  it("降级阈值 500、保留 2 层（计划卡 1.5 口径）", () => {
    expect(MIND_DEGRADE_THRESHOLD).toBe(500);
    expect(MIND_KEEP_LEVELS).toBe(2);
  });
});

describe("mindNodeCount：计数口径与服务端 total_nodes 对账", () => {
  it("空树 → 0", () => {
    expect(mindNodeCount(tree())).toBe(0);
  });
  it("一个模块（无用例）→ 1", () => {
    expect(mindNodeCount(tree({ nodes: [node()] }))).toBe(1);
  });
  it("模块带 2 条用例 → 模块 1 + 用例叶 2 = 3", () => {
    expect(mindNodeCount(tree({ nodes: [node({ cases: [mc("c1"), mc("c2")] })] }))).toBe(3);
  });
  it("未归类用例：合成组 1 + 每条用例 1", () => {
    expect(mindNodeCount(tree({ unfiled_cases: [mc("c1"), mc("c2")] }))).toBe(3);
  });
  it("嵌套：父模块 + 子模块 + 用例都计入", () => {
    const t = tree({ nodes: [node({ id: "p", cases: [mc("c1")], children: [node({ id: "ch", cases: [mc("c2") ] })] })] });
    expect(mindNodeCount(t)).toBe(4); // 父1 + 父用例1 + 子1 + 子用例1
  });
});

describe("pruneToLevels：只留前 N 层", () => {
  it("keepLevels=1 → 只留根层，children 清空", () => {
    const nodes = [node({ id: "p", children: [node({ id: "ch" })] })];
    const out = pruneToLevels(nodes, 1);
    expect(out).toHaveLength(1);
    expect(out[0].children).toEqual([]);
  });
  it("keepLevels=2 → 留两层，第三层收掉", () => {
    const nodes = [node({ id: "l1", children: [node({ id: "l2", children: [node({ id: "l3" })] })] })];
    const out = pruneToLevels(nodes, 2);
    expect(out[0].children).toHaveLength(1);
    expect(out[0].children[0].children).toEqual([]);
  });
  it("不改入参（返回新树）", () => {
    const nodes = [node({ id: "p", children: [node({ id: "ch" })] })];
    const out = pruneToLevels(nodes, 1);
    expect(out).not.toBe(nodes);
    expect(nodes[0].children).toHaveLength(1); // 入参未被改
  });
});