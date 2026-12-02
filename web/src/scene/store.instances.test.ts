// D299 多标签页的地基：**每个画布实例一份 store**，互不可见。
//
// 改造前 `scene/store.ts` 是模块级单例（`export const useSceneStore = create(...)`），
// 两个编辑器实例必然共用同一份 graph/undo/dirty——这就是「场景多标签页」一直没做的
// 真实原因（切到 B 标签，A 的画布也变成 B，比不做更糟）。
//
// 这条文件钉三件事：
// ① createSceneStore() 彼此独立（节点/脏判定/只读位都不串）；
// ② 静态兼容口 `useSceneStore.getState/setState` 恒指**默认实例**——单测和 /scene/:id
//    单画布靠它，标签页则靠 useSceneApi() 取当前实例；
// ③ 因此组件源码里不允许再用静态口取「当前画布」（那条由 store.instanceBoundary.test.ts 扫）。
import { describe, expect, it } from "vitest";
import { createSceneStore, defaultSceneStore, selectDirty, useSceneStore } from "./store";

const NODE = { key: "n1", kind: "sleep", name: "等 1s", config: { ms: 1000 }, children: [] };

describe("createSceneStore：实例之间不共享状态", () => {
  it("A 落进去的节点不会出现在 B 里（两个实例的 state 不是同一个对象）", () => {
    const a = createSceneStore();
    const b = createSceneStore();
    a.setState({ nodes: [NODE] } as never);
    b.setState({ nodes: [] } as never);
    expect(a.getState().nodes).toHaveLength(1);
    expect(b.getState().nodes).toHaveLength(0);
    expect(a.getState()).not.toBe(b.getState());
  });

  it("脏判定按实例算：只改了 A 的图，B 仍是干净的", () => {
    const a = createSceneStore();
    const b = createSceneStore();
    expect(selectDirty(a.getState())).toBe(false);
    a.setState({ nodes: [NODE] } as never); // 基线 baselineNodes 仍是 "[]"
    expect(selectDirty(a.getState())).toBe(true);
    expect(selectDirty(b.getState())).toBe(false);
  });

  it("只读位/选中也是实例级（只读标签页不影响另一个可写标签页）", () => {
    const a = createSceneStore();
    const b = createSceneStore();
    a.setState({ readOnly: true, selectedKey: "n1" } as never);
    expect(b.getState().readOnly).toBe(false);
    expect(b.getState().selectedKey).toBeNull();
  });
});

describe("静态兼容口的边界（useSceneStore.getState/setState 恒指默认实例）", () => {
  it("静态 setState 改的是默认实例，标签页实例不受影响", () => {
    const tab = createSceneStore();
    useSceneStore.setState({ readOnly: true } as never);
    expect(defaultSceneStore.getState().readOnly).toBe(true);
    expect(tab.getState().readOnly).toBe(false);
    useSceneStore.setState({ readOnly: false } as never); // 复位，别污染同文件其它断言
  });

  it("两个默认入口指向同一个实例（defaultSceneStore 与静态口不是两份状态）", () => {
    defaultSceneStore.setState({ selectedKey: "kx" } as never);
    expect(useSceneStore.getState().selectedKey).toBe("kx");
    defaultSceneStore.setState({ selectedKey: null } as never);
  });
});
