// D318：项目应用开关缓存（shared/projectApps.ts）的三条口径。
// ① 取不到 = 全开（不按后端代码默认渲染：api.test 默认开、mock/share/minder 默认关，
//    拿默认值当回落等于「网络抖一下就把模块从别人手里拿走」）；
// ② 按项目隔离（上一项目的答案不能回答新项目）；
// ③ 同项目复用同一次请求，切项目才重发。
// 手法照 ui/antdTheme.static.contract.test.tsx：renderHook 才有合法的 hook 上下文
// ——选择器在 React 之外直接调会拿不到订阅，别在这上面写「纯函数式」的假单测。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import {
  APP_FLAG_KEYS, bootstrapProjectApps, primeProjectApp, resetProjectApps,
  useAppEnabled, useAppEnabledFn, useProjectApps,
} from "./projectApps";

function resp(status: number, body: unknown) {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as unknown as Response;
}

/** 开关清单桩：全部 enabled=false，好让「读到关」与「没读到」在断言里必然分得开。 */
function allOff() {
  return { items: APP_FLAG_KEYS.map((k) => ({
    key: k, group: "g", label: k, description: "", default: false, enabled: false,
  })) };
}

/** 在 hook 上下文里取一次生效值（useAppEnabled 与 useAppEnabledFn 是同一条规则的两种形状）。 */
function enabledOf(projectId: string | null, key: (typeof APP_FLAG_KEYS)[number]): boolean {
  const { result } = renderHook(() => useAppEnabled(projectId, key));
  return result.current;
}

beforeEach(() => {
  resetProjectApps();
  localStorage.clear();
});

describe("取不到就全开", () => {
  it("GET 失败 → 每个键都按开渲染，且 loaded 翻真（「拉挂了」与「还在拉」要能分开）", async () => {
    global.fetch = vi.fn(async () =>
      resp(500, { code: "http_500", message: "服务开小差了", details: {} })) as unknown as typeof fetch;
    await bootstrapProjectApps("p1");
    for (const k of APP_FLAG_KEYS) expect(enabledOf("p1", k), k).toBe(true);
    expect(useProjectApps.getState().loaded).toBe(true);
  });

  it("读到 false 就是 false（正对照：防把「全开」写成恒真）", async () => {
    global.fetch = vi.fn(async () => resp(200, allOff())) as unknown as typeof fetch;
    await bootstrapProjectApps("p1");
    for (const k of APP_FLAG_KEYS) expect(enabledOf("p1", k), k).toBe(false);
  });

  it("还没 bootstrap 也按全开：菜单不许等一次往返才画出来", () => {
    expect(enabledOf("p1", "api.test")).toBe(true);
    const { result } = renderHook(() => useAppEnabledFn("p1"));
    expect(result.current("mock.enable")).toBe(true);
  });
});

describe("按项目隔离", () => {
  it("p1 读到关 → p2/未绑定按「没读到」开", async () => {
    global.fetch = vi.fn(async () => resp(200, allOff())) as unknown as typeof fetch;
    await bootstrapProjectApps("p1");
    expect(enabledOf("p1", "mock.enable")).toBe(false);
    expect(enabledOf("p2", "mock.enable")).toBe(true);
    expect(enabledOf(null, "mock.enable")).toBe(true);
  });

  it("在途响应晚到不能污染新项目：p1 的 false 一个字都不落进 p2", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((r) => { release = r; });
    global.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const pid = new URL(String(input), "http://x").searchParams.get("project_id");
      await gate;
      return resp(200, pid === "p1" ? allOff() : { items: [] });
    }) as unknown as typeof fetch;
    const first = bootstrapProjectApps("p1");
    resetProjectApps();                        // 人已切走：壳下一步会 bind 新项目
    useProjectApps.getState().bind("p2");
    release!();
    await first;
    expect(useProjectApps.getState().projectId).toBe("p2");
    expect(useProjectApps.getState().flags).toEqual({});
    expect(enabledOf("p2", "api.test")).toBe(true);
  });
});

describe("请求复用", () => {
  it("同项目连续 bootstrap 只发一次；换项目重发；已落定不重拉", async () => {
    const f = vi.fn(async () => resp(200, allOff()));
    global.fetch = f as unknown as typeof fetch;
    await Promise.all([bootstrapProjectApps("p1"), bootstrapProjectApps("p1"), bootstrapProjectApps("p1")]);
    expect(f.mock.calls.length).toBe(1);
    await bootstrapProjectApps("p2");
    expect(f.mock.calls.length).toBe(2);
    await bootstrapProjectApps("p2");
    expect(f.mock.calls.length).toBe(2);
  });

  it("未选项目时一个字都不请求", async () => {
    const f = vi.fn(async () => resp(200, allOff()));
    global.fetch = f as unknown as typeof fetch;
    await bootstrapProjectApps(null);
    expect(f.mock.calls.length).toBe(0);
  });
});

describe("设置页保存后的缓存同步", () => {
  it("primeProjectApp 只写当前项目", () => {
    useProjectApps.getState().bind("p1");
    primeProjectApp("share.enable", true);
    expect(enabledOf("p1", "share.enable")).toBe(true);
    expect(useProjectApps.getState().projectId).toBe("p1");
  });

  it("未绑定项目时 prime 不生效（设置页在项目外不该造出一份状态）", () => {
    primeProjectApp("mock.enable", true);
    expect(useProjectApps.getState().flags).toEqual({});
  });
});
