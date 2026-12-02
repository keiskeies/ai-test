// D391 COUNTER 变量腿的前端「能力被派发」腿（第 12 道差集）：后端的 foreach 推进腿
// （handlers.h_foreach 读 config.counters + ctx.vars["__ctr_"+name]）只在「UI 有处把计数器变量
// 绑到这段 foreach、把 4 格参数写进值层」时才是活能力。本文件钉两头：
//   ① foreach「计数器绑定」多选：候选只列 counter 类型的变量键，选中落到 node.config.counters，
//      清空＝写 undefined（不留半套 []）。
//   ② 场景变量行的 4 格参数区：仅在 varTypes[k]==="counter" 时展开；拆现有值串→4 框、改任一框
//      把 start:end:increment:format 拼回值层（format 可含 ':'——这是本条对旧 split 截断的正面对照）。
// node 环境：只 import store，不碰后端；antd 响应式/尺寸观察器 jsdom 无原生，照 bench 同款补壳。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ConfigProvider, message } from "antd";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
class FakeResizeObserver { observe() {} unobserve() {} disconnect() {} }
(globalThis as Record<string, unknown>).ResizeObserver = FakeResizeObserver;

vi.mock("../components/CodeEditor", () => ({
  default: (props: { value?: string; onChange?: (v: string) => void }) => (
    <textarea data-testid="code-editor-stub" value={props.value ?? ""}
      onChange={(e) => props.onChange?.(e.target.value)} />
  ),
}));
const schedule = vi.hoisted(() => ({
  listTasks: vi.fn(async () => ({ items: [] as unknown[], next_cursor: null })),
  rebindTask: vi.fn(async (id: string) => ({ id })),
}));
vi.mock("../api/schedule", () => ({ listTasks: schedule.listTasks, rebindTask: schedule.rebindTask }));
const adb = vi.hoisted(() => ({ listDevices: vi.fn(async () => ({ items: [] as unknown[], next_cursor: null })) }));
vi.mock("../api/adb", () => ({ adbApi: adb }));
const assets = vi.hoisted(() => ({ scripts: vi.fn(async () => ({ items: [] as unknown[], next_cursor: null })) }));
vi.mock("../api/projectAssets", () => ({ projectAssetsApi: { scripts: assets.scripts } }));

import PropsPanel from "./PropsPanel";
import { findByKey } from "./graphOps";
import type { StepNode } from "./stepTypes";
import { useSceneStore } from "./store";
import { useAuth } from "../auth/store";

const USER = { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" };
function auth(perms: string[]): void {
  useAuth.setState({
    user: USER,
    project: { id: "p1", name: "履约", description: null, status: "normal", my_role: "MEMBER", my_perms: perms },
    ready: true,
  });
}
function seed(over: Record<string, unknown> = {}): void {
  useSceneStore.setState({
    loading: false, projectId: "p1", scenarioId: "s1",
    nodes: [], layout: {}, baselineNodes: "[]", selectedKey: null, selectedKeys: [],
    collapsed: [], serverIssues: [], cases: [], uiCases: [], adbCases: [],
    clipboard: null, readOnly: false,
    variables: {}, baselineVariables: "{}", varTypes: {}, baselineVarTypes: "{}",
    failFast: true, baselineFailFast: true,
    maxRuntimeMs: null, baselineMaxRuntimeMs: null,
    commonAssertions: [], baselineCommonAssertions: "[]",
    ...over,
  } as never);
}
function renderPanel(): void {
  render(
    <MemoryRouter>
      <ConfigProvider theme={{ token: { motion: false } }}>
        <PropsPanel />
      </ConfigProvider>
    </MemoryRouter>,
  );
}
function nodeOf(key: string): StepNode {
  const found = findByKey(useSceneStore.getState().nodes, key);
  if (!found) throw new Error("store 里找不到节点 " + key);
  return found[0];
}
function selectSelector(testid: string): HTMLElement {
  const el = screen.getByTestId(testid);
  return (el.querySelector(".ant-select-selector") ?? el) as HTMLElement;
}
function visibleOptions(): HTMLElement[] {
  return Array.from(document.querySelectorAll(
    ".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option")) as HTMLElement[];
}

beforeEach(() => {
  cleanup();
  schedule.listTasks.mockReset(); schedule.listTasks.mockResolvedValue({ items: [], next_cursor: null } as never);
  adb.listDevices.mockReset(); adb.listDevices.mockResolvedValue({ items: [], next_cursor: null } as never);
  assets.scripts.mockReset(); assets.scripts.mockResolvedValue({ items: [], next_cursor: null } as never);
  auth(["*"]);
});
afterEach(() => { cleanup(); message.destroy(); });

describe("D391 ①：foreach「计数器绑定」把候选写进 node.config.counters", () => {
  it("候选只列 counter 类型键；选中落到 config.counters", async () => {
    const node: StepNode = { key: "n1", kind: "foreach", name: "遍历", config: { list_var: "rows", item_var: "row" } };
    seed({
      nodes: [node], selectedKey: "n1",
      variables: { cnt: "1:3:1:%02d", port: "8080" },
      varTypes: { cnt: "counter" },
    });
    renderPanel();
    // 先读候选集（第一次打开）：只列 counter 类型键——port（常量）绝不能进候选。
    // 负面对照放在选中之前的同一份浮层里读，避免「选中后重开」的 rc-select 竞态。
    fireEvent.mouseDown(selectSelector("prop-foreach-counters"));
    await waitFor(() => {
      const labels = visibleOptions().map((o) => (o.textContent ?? "").trim());
      expect(labels).toContain("cnt");
      expect(labels).not.toContain("port");
    });
    // 直接点已打开浮层里的 cnt（不再二次 mouseDown——那会把它 toggle 关）：落到 node.config.counters
    const opt = visibleOptions().find((o) => (o.textContent ?? "").trim() === "cnt");
    expect(opt).toBeTruthy();
    fireEvent.click(opt!);
    expect(nodeOf("n1").config?.counters).toEqual(["cnt"]);
  });

  it("清空多选＝写 undefined（不留半套空数组）", async () => {
    const node: StepNode = { key: "n1", kind: "foreach", name: "遍历", config: { list_var: "rows", item_var: "row", counters: ["cnt"] } };
    seed({ nodes: [node], selectedKey: "n1", variables: { cnt: "1:3:1:%02d" }, varTypes: { cnt: "counter" } });
    renderPanel();
    expect(nodeOf("n1").config?.counters).toEqual(["cnt"]); // 已回显
    // 点掉已选的 cnt（多选里点已选项＝取消）
    fireEvent.mouseDown(selectSelector("prop-foreach-counters"));
    await waitFor(() => {
      const opt = visibleOptions().find((o) => (o.textContent ?? "").trim() === "cnt");
      expect(opt).toBeTruthy();
    });
    fireEvent.click(visibleOptions().find((o) => (o.textContent ?? "").trim() === "cnt")!);
    expect(nodeOf("n1").config?.counters).toBeUndefined();
  });
});

describe("D391 ②：场景变量行的 4 格计数器参数区（只认 counter 类型键）", () => {
  it("counter 行拆值串成 4 框；改一格把 start:end:increment:format 拼回值层", () => {
    seed({
      variables: { cnt: "1:3:1:%02d" }, varTypes: { cnt: "counter" },
    });
    renderPanel(); // selectedKey=null → 场景面板
    expect((screen.getByTestId("var-ctr-start-0") as HTMLInputElement).value).toBe("1");
    expect((screen.getByTestId("var-ctr-end-0") as HTMLInputElement).value).toBe("3");
    expect((screen.getByTestId("var-ctr-inc-0") as HTMLInputElement).value).toBe("1");
    expect((screen.getByTestId("var-ctr-fmt-0") as HTMLInputElement).value).toBe("%02d");
    // 改「终止」3→10：值层重拼成 1:10:1:%02d（键名不变、类型层不动）
    fireEvent.change(screen.getByTestId("var-ctr-end-0"), { target: { value: "10" } });
    expect(useSceneStore.getState().variables.cnt).toBe("1:10:1:%02d");
    expect(useSceneStore.getState().varTypes.cnt).toBe("counter");
  });

  it("format 可含冒号：第 4 格照搬尾余（旧 split 截断在此会丢成 %H）", () => {
    seed({ variables: { t: "5:50:5:%H:%M" }, varTypes: { t: "counter" } });
    renderPanel();
    // 正面对照：format 必须是完整 "%H:%M"，不是被截成的 "%H"
    expect((screen.getByTestId("var-ctr-fmt-0") as HTMLInputElement).value).toBe("%H:%M");
    // 把步长从 5 改成 2，其余 3 格照原样拼回（含带冒号的 format）
    fireEvent.change(screen.getByTestId("var-ctr-inc-0"), { target: { value: "2" } });
    expect(useSceneStore.getState().variables.t).toBe("5:50:2:%H:%M");
  });

  it("非 counter 行仍走值输入框（var-val-0 在、var-ctr-* 缺席）", () => {
    seed({ variables: { port: "8080" }, varTypes: {} });
    renderPanel();
    expect(screen.getByTestId("var-val-0")).toBeTruthy();
    expect(screen.queryByTestId("var-ctr-start-0")).toBeNull();
  });
});
