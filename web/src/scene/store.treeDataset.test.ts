// D392 场景级数据驱动（CSV N 行循环）· 前端消费链腿（第 12 道「能力被派发」）。
//
// 后端 tree_dataset 列 + 引擎 N 趟循环是另一刀（①-gated），本刀只钉前端消费链：
// 面板整包编辑 → saveBody 把 tree_dataset + tree_dataset_set 发出去 → 回显后脏点熄灭。
// 若 saveBody 漏发那格（后端 plain BaseModel extra=ignore 会静默丢），用户「存过了」
// 但库里没有——这里必须发干净且成功后熄脏，否则亮「已保存」的假象。
// node 环境：只 import store（纯 zustand 模块），不碰 React/DOM。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { selectDirty, useSceneStore } from "./store";
import { sceneApi } from "../api/scene";

type ScenarioOut = Awaited<ReturnType<typeof sceneApi.update>>;

const SCEN = {
  id: "s1", project_id: "p1", module_id: null, name: "场景", status: "normal", priority: "P2",
  step_graph: { version: 1, nodes: [] }, variables: {}, fail_fast: true, max_runtime_ms: null,
  env_id: null, owner_id: "u1", project_public: true, version: 3, step_count: 0, issues: [],
  produced: [], last_run_at: null, last_run_status: null, updated_by: "u1",
  created_at: null, updated_at: null,
} as unknown as ScenarioOut;

const TD = { columns: ["want"], rows: [["a"], ["b"], ["c"]] };

beforeEach(() => {
  useSceneStore.setState({
    readOnly: false, scenario: SCEN, projectId: "p1", nodes: [], layout: {}, baselineNodes: "[]",
    envId: null, baselineEnvId: null, variables: {}, baselineVariables: "{}",
    failFast: true, baselineFailFast: true, maxRuntimeMs: null, baselineMaxRuntimeMs: null,
    projectPublic: true, baselineProjectPublic: true,
    commonAssertions: [], baselineCommonAssertions: "[]", serverIssues: [], conflict: null,
    treeDataset: null, baselineTreeDataset: "null",
    refused: false, saving: false,
  });
  vi.restoreAllMocks();
});

describe("D392：场景级数据驱动保存消费链", () => {
  it("编辑数据集 → 脏点亮；save 的 body 带 tree_dataset 原样 + tree_dataset_set=true；回显后熄脏", async () => {
    useSceneStore.setState({ treeDataset: TD });
    expect(selectDirty(useSceneStore.getState())).toBe(true);

    const upd = vi.spyOn(sceneApi, "update")
      .mockResolvedValue({ ...SCEN, version: 4, tree_dataset: TD } as ScenarioOut);

    await useSceneStore.getState().save();

    const body = upd.mock.calls[0][1] as unknown as Record<string, unknown>;
    expect(body.tree_dataset).toEqual(TD);
    expect(body.tree_dataset_set).toBe(true);
    expect(selectDirty(useSceneStore.getState())).toBe(false);
  });

  it("没碰数据集（null）→ 仍发 tree_dataset=null + set=true（不是省键：省了等于永远不改）", async () => {
    const upd = vi.spyOn(sceneApi, "update").mockResolvedValue(SCEN as unknown as ScenarioOut);
    useSceneStore.setState({ treeDataset: null, baselineTreeDataset: "null" });
    expect(selectDirty(useSceneStore.getState())).toBe(false);

    await useSceneStore.getState().save();

    const body = upd.mock.calls[0][1] as unknown as Record<string, unknown>;
    expect(body.tree_dataset).toBeNull();
    expect(body.tree_dataset_set).toBe(true);
    expect(selectDirty(useSceneStore.getState())).toBe(false);
  });

  it("正对照：真改了列头必须亮脏（防上面 null 腿绿成「脏判据整个失效」的副产品）", () => {
    useSceneStore.setState({ treeDataset: { columns: ["want", "code"], rows: [["a"]] } });
    expect(selectDirty(useSceneStore.getState())).toBe(true);
  });
});
