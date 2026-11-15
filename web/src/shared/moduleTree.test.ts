// 1C T14：模块树共用纯件（flatten / subtreeIds / purgeDetachedCount）单测。
// purgeDetachedCount 钉的是 ModuleTree 彻底删除回执缺陷：旧代码只认
// detached_definitions / detached_scenarios，UI 模块 purge 回的是 detached_elements，
// 「N 个元素转为未分类」会被静默算成 0（成功提示说错话，R112 同型缺陷）。
import { describe, expect, it } from "vitest";
import { flatten, purgeDetachedCount, subtreeIds, type PurgeReceipt } from "./moduleTree";
import type { ModNode } from "../api/ModuleTree";

function node(id: string, name: string, children: ModNode[] = []): ModNode {
  return { id, parent_id: null, name, sort: 0, status: "normal", count: 0, children };
}

// 两棵树：root > (a, b > b1)；root2 独立
const tree: ModNode[] = [
  node("root", "根", [node("a", "甲"), node("b", "乙", [node("b1", "乙一")])]),
  node("root2", "根二"),
];

describe("flatten：树摊平成下拉选项（缩进表层级）", () => {
  it("深度优先 + 每层一个全角空格缩进", () => {
    expect(flatten(tree)).toEqual([
      { value: "root", label: "根" },
      { value: "a", label: "　甲" },
      { value: "b", label: "　乙" },
      { value: "b1", label: "　　乙一" },
      { value: "root2", label: "根二" },
    ]);
  });
  it("空树 → 空数组", () => {
    expect(flatten([])).toEqual([]);
  });
});

describe("subtreeIds：子树 id 集合（含自身）", () => {
  // ⚠ 实测钉行为：这份从 api.tsx/scenes.tsx 逐字搬来的实现**不收集子孙**——命中节点后
  // 对每个子节点调 walk(c) 是在「子树里再找同一个 id」，永远 null，所以返回的只有 {id}。
  // 函数名与注释说的「子树/全部子孙」是它想做但没做到的事（父模块筛选实际不含子模块行，
  // 而 scenes.tsx 底部文案写着「含子模块」）。T14 只准纯搬移不改行为（api/scenes e2e
  // 是搬对了的证据），这条缺陷单独上报；等裁定修的时候这条测试跟着改。
  it("命中返回 {自身}（现状：不含子孙）", () => {
    expect(subtreeIds(tree, "b")).toEqual(new Set(["b"]));
    expect(subtreeIds(tree, "root")).toEqual(new Set(["root"]));
  });
  it("叶子只含自身；找不到返回 null（调用方视为不过滤）", () => {
    expect(subtreeIds(tree, "b1")).toEqual(new Set(["b1"]));
    expect(subtreeIds(tree, "nope")).toBeNull();
    expect(subtreeIds([], "root")).toBeNull();
  });
});

describe("purgeDetachedCount：三棵模块树的彻底删除回执都要接住", () => {
  const r = (extra: Partial<PurgeReceipt>): PurgeReceipt =>
    ({ purged_modules: 2, ...extra });
  it("api 树：detached_definitions", () => {
    expect(purgeDetachedCount(r({ detached_definitions: 5 }))).toBe(5);
  });
  it("场景树：detached_scenarios", () => {
    expect(purgeDetachedCount(r({ detached_scenarios: 3 }))).toBe(3);
  });
  it("UI 树：detached_elements（缺陷回归：旧链式取值漏掉这个键 → 0 → 文案丢clause）", () => {
    expect(purgeDetachedCount(r({ detached_elements: 1, detached_cases: 2 }))).toBe(1);
  });
  it("回执没有任何转出键 → 0（调用方据此省略从句）", () => {
    expect(purgeDetachedCount(r({}))).toBe(0);
  });
});
