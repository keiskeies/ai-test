// 系统参数（对齐 MS「系统参数设置 / 基本配置」）四钉：
// ① 前端预校验与后端口径一致；② siteOrigin 的「配置优先、否则回落浏览器 origin」；
// ③ 分享链接 / Mock 地址真的消费 site_url；④ 页面读 GET、写 PUT、保存后缓存同步。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ConfigProvider } from "antd";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
class RO { observe() {} unobserve() {} disconnect() {} }
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver = RO;

import SystemParametersPage from "./systemParameters";
import { useAuth } from "../auth/store";
import { shareUrl } from "../api/share";
import {
  primeSystemParams, siteOrigin, systemParamsApi, useSiteUrl, validateSystemParameters,
  type SystemParameterValues,
} from "../api/systemParams";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "MEMBER", my_perms: ["*"] };

type Call = { url: string; method: string; body?: Record<string, unknown> };
let calls: Call[] = [];

function mockBackend(initial: Partial<SystemParameterValues> = {}) {
  calls = [];
  let stored: SystemParameterValues = {
    site_name: "", site_url: "", prometheus_url: "", selenium_grid_url: "", help_url: "", ...initial,
  };
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const body = init?.body ? JSON.parse(String(init.body)) as { values: SystemParameterValues } : undefined;
    calls.push({ url, method, body: body as unknown as Record<string, unknown> });
    const resp = (json: unknown, status = 200) =>
      ({ ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) }) as unknown as Response;
    if (url.endsWith("/system-parameters") && method === "GET") {
      return resp({ values: stored, updated_at: "2026-11-25T10:00:00+00:00" });
    }
    if (url.endsWith("/system-parameters") && method === "PUT") {
      stored = body!.values;
      return resp({ values: stored, updated_at: "2026-11-25T11:00:00+00:00" });
    }
    return resp({ code: "not_found", message: "x" }, 404);
  }) as unknown as typeof fetch;
}

const V = (o: Partial<SystemParameterValues>): SystemParameterValues => ({
  site_name: "", site_url: "", prometheus_url: "", selenium_grid_url: "", help_url: "", ...o,
});

beforeEach(() => {
  cleanup();
  localStorage.clear();
  useSiteUrl.setState({ siteUrl: "", helpUrl: "", siteName: "", loaded: true });
  useAuth.setState({
    user: { id: "u1", account: "admin", name: "管理员", email: null, is_system_admin: true, status: "active" },
    project: PROJECT, ready: true,
  });
});

describe("validateSystemParameters（与后端 system_parameters_update 同口径）", () => {
  it("空串一律放行（空 = 清除）", () => {
    expect(validateSystemParameters(V({}))).toBeNull();
  });

  it("非 http(s) / 缺主机名拒绝", () => {
    expect(validateSystemParameters(V({ prometheus_url: "ftp://p:9090" }))).toMatch(/Prometheus/);
    expect(validateSystemParameters(V({ selenium_grid_url: "localhost:4444" }))).toMatch(/Selenium Grid/);
    expect(validateSystemParameters(V({ help_url: "javascript:alert(1)" }))).toMatch(/帮助文档/);
  });

  it("site_url 只许协议+主机(+端口)：带路径/query/锚点拒绝；末尾斜杠放行", () => {
    expect(validateSystemParameters(V({ site_url: "http://192.168.1.5:18000" }))).toBeNull();
    expect(validateSystemParameters(V({ site_url: "https://tp.example.com/" }))).toBeNull();
    expect(validateSystemParameters(V({ site_url: "https://tp.example.com/testpilot" }))).toMatch(/不要带路径/);
    expect(validateSystemParameters(V({ site_url: "https://tp.example.com/?a=1" }))).toMatch(/不要带路径/);
    expect(validateSystemParameters(V({ site_url: "https://tp.example.com/#/x" }))).toMatch(/不要带路径/);
  });

  it("其余三个键允许带路径", () => {
    expect(validateSystemParameters(V({ prometheus_url: "http://p:9090/prometheus" }))).toBeNull();
    expect(validateSystemParameters(V({ help_url: "https://docs.example.com/testpilot/getting-started" }))).toBeNull();
  });
});

describe("siteOrigin 与消费点", () => {
  it("未配置 → 回落 window.location.origin；配置 → 用配置值并去掉末尾斜杠", () => {
    expect(siteOrigin()).toBe(window.location.origin);
    primeSystemParams(V({ site_url: "https://tp.example.com/" }));
    expect(siteOrigin()).toBe("https://tp.example.com");
    primeSystemParams(V({}));
    expect(siteOrigin()).toBe(window.location.origin);
  });

  it("分享链接按 site_url 拼（反代/容器部署场景浏览器 origin 不对）", () => {
    primeSystemParams(V({ site_url: "https://tp.example.com" }));
    expect(shareUrl("tok en")).toBe("https://tp.example.com/#/share/tok%20en");
  });

  it("读取失败（非管理员 403）静默回落，不抛、不污染缓存", async () => {
    global.fetch = vi.fn(async () =>
      ({ ok: false, status: 403, json: async () => ({ code: "insufficient_permission", message: "x" }) }) as unknown as Response
    ) as unknown as typeof fetch;
    await expect(systemParamsApi.get()).rejects.toThrow();
    expect(siteOrigin()).toBe(window.location.origin);
  });
});

describe("系统参数页", () => {
  it("进页 GET /system-parameters 并回填四个键；顶栏帮助入口由 help_url 驱动", async () => {
    mockBackend({ site_url: "https://tp.example.com", help_url: "https://docs.example.com" });
    render(<ConfigProvider><MemoryRouter><SystemParametersPage /></MemoryRouter></ConfigProvider>);
    await waitFor(() => expect((screen.getByTestId("sysparam-site_url") as HTMLInputElement).value).toBe("https://tp.example.com"));
    for (const k of ["site_url", "prometheus_url", "selenium_grid_url", "help_url"]) {
      expect(screen.getByTestId("sysparam-" + k), "缺少字段：" + k).not.toBeNull();
    }
    // 预览按已配置的站点地址拼，而不是浏览器 origin
    expect(screen.getByTestId("sysparam-preview-share").textContent).toMatch(/^https:\/\/tp\.example\.com\/#\/share\//);
    expect(screen.getByTestId("sysparam-preview-mock").textContent).toMatch(/^https:\/\/tp\.example\.com\/mock\//);
    // 回填后无改动 → 保存钮禁用
    expect((screen.getByTestId("sysparam-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("两个没有消费点的键，说明文字不许承诺生效（全仓 grep 只有键白名单命中）", async () => {
    // selenium_grid_url / prometheus_url 存得下、校验得了，但**没有任何读取方**：执行器起浏览器
    // 读的是部署配置 settings.ui_browser_channel，性能报告也没接监控源。原话「留空表示使用本地
    // 浏览器」把一栏装饰性输入说成了开关——那是为演示而存在的字段（业主口径 2 / 计划 D10）。
    // 这里钉的是「不许回滚成承诺生效」，不是钉某一句具体措辞：接入真消费点后改文案，
    // 连同这条断言一起改成新口径，而不是把这条删掉。
    mockBackend({});
    render(<ConfigProvider><MemoryRouter><SystemParametersPage /></MemoryRouter></ConfigProvider>);
    await screen.findByTestId("sysparam-site_url");
    for (const k of ["selenium_grid_url", "prometheus_url"]) {
      const hint = screen.getByTestId("sysparam-hint-" + k).textContent ?? "";
      expect(hint, k + " 必须明说当前未接入").toContain("未接入");
      expect(hint, k + " 必须明说存了不生效").toContain("填了不会改变任何一屏");
      // 反向：不许出现「填了就换执行环境」那类因果句。
      expect(hint, k + " 不许承诺留空/填写切换行为").not.toMatch(/留空表示/);
    }
    // 有消费点的两个键反过来：它们本来就在生效，不该被这句「不生效」污染。
    for (const k of ["site_url", "help_url"]) {
      expect(screen.getByTestId("sysparam-hint-" + k).textContent ?? "")
        .not.toContain("填了不会改变任何一屏");
    }
  });

  it("保存：PUT 整批四个键（含空串），成功后缓存同步、保存钮回到禁用", async () => {
    mockBackend({});
    render(<ConfigProvider><MemoryRouter><SystemParametersPage /></MemoryRouter></ConfigProvider>);
    // 等**输入框真出现**，不是等 GET 发出：整张表单在 `<Card loading={loading}>` 里，antd 会把
    // children 换成骨架（systemParameters.tsx:89），请求发出的那一刻 sysparam-site_url 还不在 DOM 上。
    // 快机器上两件事落同一 tick，满负荷下差一帧——本文件在满负荷下变红只可能是这一处。
    await screen.findByTestId("sysparam-site_url");
    fireEvent.change(screen.getByTestId("sysparam-site_url"), { target: { value: "https://tp.example.com" } });
    fireEvent.change(screen.getByTestId("sysparam-prometheus_url"), { target: { value: "http://p:9090" } });
    await waitFor(() => expect((screen.getByTestId("sysparam-save") as HTMLButtonElement).disabled).toBe(false));
    // 预览随输入即时变化
    expect(screen.getByTestId("sysparam-preview-share").textContent).toMatch(/^https:\/\/tp\.example\.com\/#\/share\//);
    fireEvent.click(screen.getByTestId("sysparam-save"));
    await waitFor(() => expect(calls.some((c) => c.method === "PUT")).toBe(true));
    const put = calls.find((c) => c.method === "PUT");
    // D692：site_name 是文本键（系统显示名），整批五键。
    expect(put?.body).toEqual({
      values: { site_name: "", site_url: "https://tp.example.com", prometheus_url: "http://p:9090", selenium_grid_url: "", help_url: "" },
    });
    expect(siteOrigin()).toBe("https://tp.example.com");
    await waitFor(() => expect((screen.getByTestId("sysparam-save") as HTMLButtonElement).disabled).toBe(true));
  });

  it("前端拦下非法 site_url：不发 PUT（后端是最终裁决，但别把明显错的整批送出去）", async () => {
    mockBackend({});
    render(<ConfigProvider><MemoryRouter><SystemParametersPage /></MemoryRouter></ConfigProvider>);
    // 同上一发：等表单落地（Card loading 时 children 是骨架），不是等请求发出。
    await screen.findByTestId("sysparam-site_url");
    fireEvent.change(screen.getByTestId("sysparam-site_url"), { target: { value: "https://tp.example.com/sub" } });
    await waitFor(() => expect((screen.getByTestId("sysparam-save") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("sysparam-save"));
    await waitFor(() => expect(screen.getByText(/不要带路径/)).not.toBeNull());
    expect(calls.some((c) => c.method === "PUT")).toBe(false);
  });

  it("重置：把表单恢复成服务端存的值", async () => {
    mockBackend({ site_url: "https://tp.example.com" });
    render(<ConfigProvider><MemoryRouter><SystemParametersPage /></MemoryRouter></ConfigProvider>);
    await waitFor(() => expect((screen.getByTestId("sysparam-site_url") as HTMLInputElement).value).toBe("https://tp.example.com"));
    fireEvent.change(screen.getByTestId("sysparam-site_url"), { target: { value: "https://other.example.com" } });
    await waitFor(() => expect((screen.getByTestId("sysparam-reset") as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByTestId("sysparam-reset"));
    expect((screen.getByTestId("sysparam-site_url") as HTMLInputElement).value).toBe("https://tp.example.com");
    expect((screen.getByTestId("sysparam-save") as HTMLButtonElement).disabled).toBe(true);
  });

  it("没选项目也能进：平台级页面不套 ProjectGate（验收实测曾把它拦在「先选项目」后面）", async () => {
    useAuth.setState({ project: null, ready: true } as never);
    mockBackend({});
    render(<ConfigProvider><MemoryRouter><SystemParametersPage /></MemoryRouter></ConfigProvider>);
    await waitFor(() => expect(screen.getByTestId("sysparam-site_url")).not.toBeNull());
    expect(screen.queryByTestId("no-project")).toBeNull();
  });

  it("读取失败说出口并给重试，不画成「四个空输入框」", async () => {
    global.fetch = vi.fn(async () =>
      ({ ok: false, status: 500, json: async () => ({ code: "internal", message: "挂了" }) }) as unknown as Response
    ) as unknown as typeof fetch;
    render(<ConfigProvider><MemoryRouter><SystemParametersPage /></MemoryRouter></ConfigProvider>);
    await waitFor(() => expect(screen.getByText(/系统参数没取到/)).not.toBeNull());
    expect(screen.getByRole("button", { name: /重\s*试/ })).not.toBeNull();
  });

  it("无 system:info:read 权限 → 诚实空态，不发请求", async () => {
    useAuth.setState({
      user: { id: "u2", account: "m", name: "成员", email: null, is_system_admin: false, status: "active" },
      project: { ...PROJECT, my_perms: ["*:read", "-system:*"] }, ready: true,
    });
    calls = [];
    mockBackend({});
    render(<ConfigProvider><MemoryRouter><SystemParametersPage /></MemoryRouter></ConfigProvider>);
    await waitFor(() => expect(screen.getByTestId("page-system-parameters")).not.toBeNull());
    expect(screen.queryByTestId("sysparam-site_url")).toBeNull();
    expect(calls.some((c) => c.url.endsWith("/system-parameters"))).toBe(false);
  });
});
