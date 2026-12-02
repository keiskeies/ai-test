// D352 参数化类型层的前端「能力被派发」腿（第 12 道差集：后端的 var_types 存了，
// 前端选择器必须把选中的类型真的送进保存请求体——否则是「能力存在但没人派发」的死能力）。
//
// 钉三件事（对齐 store.saveAssertions 的「保存→回显」形状契约纪律）：
// ① 请求体带 var_types（选了 list 的那行必须进 body，不是只亮在本地草稿上）；
// ② 空 key 的草稿位随 variables 一起滤掉（没敲完的变量名没有类型语义）；
// ③ 脏判据把类型层算进去（改了就亮、保存后熄灭）。
// node 环境：只 import store（纯 zustand 模块），不碰 React/DOM。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { selectDirty, useSceneStore } from "./store";
import { sceneApi } from "../api/scene";

type ScenarioOut = Awaited<ReturnType<typeof sceneApi.update>>;

const SCEN = {
  id: "s1", project_id: "p1", module_id: null, name: "场景", status: "normal", priority: "P2",
  step_graph: { version: 1, nodes: [] }, variables: {}, var_types: {}, fail_fast: true,
  max_runtime_ms: null, env_id: null, owner_id: "u1", project_public: true, version: 3,
  step_count: 0, issues: [], produced: [], last_run_at: null, last_run_status: null,
  updated_by: "u1", created_at: null, updated_at: null,
} as unknown as ScenarioOut;

beforeEach(() => {
  useSceneStore.setState({
    readOnly: false, scenario: SCEN, projectId: "p1", nodes: [], layout: {}, baselineNodes: "[]",
    envId: null, baselineEnvId: null, versionId: null, baselineVersionId: null,
    variables: {}, baselineVariables: "{}", varTypes: {}, baselineVarTypes: "{}",
    failFast: true, baselineFailFast: true, maxRuntimeMs: null, baselineMaxRuntimeMs: null,
    projectPublic: true, baselineProjectPublic: true,
    commonAssertions: [], baselineCommonAssertions: "[]", serverIssues: [], conflict: null,
    refused: false, saving: false,
  });
  vi.restoreAllMocks();
});

describe("D352：类型层跟着保存请求体走", () => {
  it("选了 list 的行进请求体；空 key 草稿位随 variables 一起滤掉", async () => {
    useSceneStore.setState({
      variables: { k: "a,b,c", "": "草稿" },
      varTypes: { k: "list", "": "list" },
      baselineVariables: "{}", baselineVarTypes: "{}",
    });
    // ③ 类型层偏离基线 ⇒ 脏（这是这条能力真正对用户可见的那一格）
    expect(selectDirty(useSceneStore.getState())).toBe(true);
    const seen: unknown[] = [];
    vi.spyOn(sceneApi, "update").mockImplementation(async (_id, body) => {
      seen.push(body);
      return { ...SCEN, version: 4, var_types: body.var_types ?? {}, common_assertions: [] };
    });
    await useSceneStore.getState().save();
    const body = seen[0] as { var_types: Record<string, string>; variables: Record<string, string> };
    // ① 请求体真的带 var_types（后端 ScenarioUpdateIn.var_types 的字段名对齐）
    expect(body.var_types).toEqual({ k: "list" });
    // ② 空 key 行被滤掉（草稿位不发）；非空键原样过去
    expect(body.variables).toEqual({ k: "a,b,c" });
    // ③ 保存成功后基线钉到这次发出去的草稿 ⇒ 脏熄灭
    expect(selectDirty(useSceneStore.getState())).toBe(false);
  });

  it("没碰类型层时仍照带现状（能力不被 dirty 判据门住）", async () => {
    useSceneStore.setState({ varTypes: { k: "list" }, baselineVarTypes: '{"k":"list"}' });
    // 类型层与基线一致 ⇒ 单看这条轴不脏
    expect(selectDirty(useSceneStore.getState())).toBe(false);
    const seen: unknown[] = [];
    vi.spyOn(sceneApi, "update").mockImplementation(async (_id, body) => {
      seen.push(body);
      return { ...SCEN, version: 4, var_types: body.var_types ?? {}, common_assertions: [] };
    });
    await useSceneStore.getState().save();
    const body = seen[0] as { var_types: Record<string, string> };
    expect(body.var_types).toEqual({ k: "list" });
  });
});
