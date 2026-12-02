// D393 RANDOM 变量腿的前端「能力被派发」腿（第 12 道差集）：后端的 expand_random_vars
// 装配点（orchestration.py 两 run 路径，seed=run_id）只在「UI 有处把随机变量绑进变量行、
// 把 3 格参数写进值层」时才是活能力。本文件钉「场景变量行的 3 格 random 参数区」这一头：
//   ① 选「随机」⇒ var-rand-min/max/fmt-{i} 出现、**var-rand-inc 缺席**（比 COUNTER 少一格）。
//   ② 拆现有 3 格值串 → 3 框；改任一格把 min:max:format 拼回值层（format 可含 ':'＝对旧 split 截断
//      的正面对照，同 D391 那份 format 保尾那格）。
//   ③ 非 random 行仍走值输入框（var-val-0 在、var-rand-*/var-ctr-* 全缺席）。
// node 环境：只 import store，不碰后端；antd 响应式/尺寸观察器 jsdom 无原生，照 bench 同款补壳。
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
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

beforeEach(() => {
  cleanup();
  schedule.listTasks.mockReset(); schedule.listTasks.mockResolvedValue({ items: [], next_cursor: null } as never);
  adb.listDevices.mockReset(); adb.listDevices.mockResolvedValue({ items: [], next_cursor: null } as never);
  assets.scripts.mockReset(); assets.scripts.mockResolvedValue({ items: [], next_cursor: null } as never);
  auth(["*"]);
});
afterEach(() => { cleanup(); message.destroy(); });

describe("D393 ①：场景变量行选「随机」展开 3 格（无 increment 格）", () => {
  it("random 行拆 3 格值串成 min/max/fmt 3 框；改一格把 min:max:format 拼回值层", () => {
    seed({
      variables: { r: "5:10:%02d" }, varTypes: { r: "random" },
    });
    renderPanel(); // selectedKey=null → 场景面板
    expect((screen.getByTestId("var-rand-min-0") as HTMLInputElement).value).toBe("5");
    expect((screen.getByTestId("var-rand-max-0") as HTMLInputElement).value).toBe("10");
    expect((screen.getByTestId("var-rand-fmt-0") as HTMLInputElement).value).toBe("%02d");
    // RANDOM 没有 increment 格（比 COUNTER 少一格）
    expect(screen.queryByTestId("var-rand-inc-0")).toBeNull();
    // 改「最大」10→99：值层重拼成 5:99:%02d（键名不变、类型层不动）
    fireEvent.change(screen.getByTestId("var-rand-max-0"), { target: { value: "99" } });
    expect(useSceneStore.getState().variables.r).toBe("5:99:%02d");
    expect(useSceneStore.getState().varTypes.r).toBe("random");
  });

  it("format 可含冒号：第 3 格照搬尾余（旧 split 截断在此会丢成 a）", () => {
    seed({ variables: { t: "5:50:a:b" }, varTypes: { t: "random" } });
    renderPanel();
    // 正面对照：format 必须是完整 "a:b"，不是被 JS split(2) 截成的 "a"
    expect((screen.getByTestId("var-rand-fmt-0") as HTMLInputElement).value).toBe("a:b");
    // 把 min 从 5 改成 2，其余照原样拼回（含带冒号的 format）
    fireEvent.change(screen.getByTestId("var-rand-min-0"), { target: { value: "2" } });
    expect(useSceneStore.getState().variables.t).toBe("2:50:a:b");
  });
});

describe("D393 ②：非 random 行不出现 random/ctr 参数区", () => {
  it("常量子键行仍走值输入框（var-val-0 在、var-rand-*/var-ctr-* 全缺席）", () => {
    seed({ variables: { port: "8080" }, varTypes: {} });
    renderPanel();
    expect(screen.getByTestId("var-val-0")).toBeTruthy();
    expect(screen.queryByTestId("var-rand-min-0")).toBeNull();
    expect(screen.queryByTestId("var-ctr-start-0")).toBeNull();
  });

  it("counter 行仍走 ctr 4 格区（random 不串进 counter 那格）", () => {
    seed({ variables: { c: "1:3:1:%02d" }, varTypes: { c: "counter" } });
    renderPanel();
    expect(screen.getByTestId("var-ctr-start-0")).toBeTruthy();
    expect(screen.queryByTestId("var-rand-min-0")).toBeNull();
  });
});
