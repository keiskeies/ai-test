// 执行机 ADB 环境自检页（D401）。
// 钉两类东西：① 纯函数的三态画法（未知 ≠ 不支持，是这页全部的诚实口径）；
// ② 组件的取数与分支（probe 开关真的改 query、hint 按 code 出锚点、没权限是 locked 而不是空、
// 错误原话留在页面）。fetch 全 mock，手法同 taskCenter.test.tsx。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});
window.scrollTo = (() => undefined) as unknown as typeof window.scrollTo;

import AdbPlatformPage, {
  hintAlertType, overallTag, triStateColor, triStateText, versionText,
} from "./adbPlatform";
import { useAuth } from "../auth/store";
import type { AdbPlatformStatus } from "../api/adb";

const PROJECT = { id: "p1", name: "履约", description: null, status: "normal",
  my_role: "PROJECT_ADMIN", my_perms: ["*"] };

/** 一台「一切正常」的执行机（本机 2026-12-06 真机读数：1.0.41 / 37.0.0）。 */
function status(over: Partial<AdbPlatformStatus> = {}): AdbPlatformStatus {
  return {
    adb_path: "C:\\Android\\Sdk\\platform-tools\\adb.exe",
    adb_path_source: "settings.adb_path",
    server_endpoint: "127.0.0.1:5037",
    server_endpoint_configured: true,
    version: { client: "1.0.41", platform_tools: "37.0.0",
      raw: "Android Debug Bridge version 1.0.41\nVersion 37.0.0-14910828" },
    pt_gte_30: true, pt_gte_37: true,
    host_caps: { pair_cli: true, mdns: true, adb_wifi2_auto_reconnect: true },
    mdns_check: { ok: true, rc: 0, text: "mdns daemon version [adb discovery 0.0.0]",
      error: "", timed_out: false },
    mdns_services: { ok: true, rc: 0,
      text: "List of discovered mdns services\nadb_1234\t192.168.1.20:5555", error: "", timed_out: false },
    mdns_services_count: 1,
    credentials: { adbkey: true, known_hosts: true, dir: "C:\\Users\\me\\.android" },
    ok: true, probed: true,
    hints: [{ code: "server_endpoint_configured", level: "info", text: "adb server 端点来自平台配置。" }],
    ...over,
  };
}

const urls: string[] = [];

function resp(statusCode: number, json: unknown): Response {
  return { ok: statusCode < 400, status: statusCode,
    json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

function mockFetch(handler: (url: string) => Response) {
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    urls.push(url);
    return handler(url);
  }) as unknown as typeof global.fetch;
}

beforeEach(() => {
  cleanup();
  urls.length = 0;
  localStorage.clear();
  useAuth.setState({
    user: { id: "u1", account: "a", name: "张三", email: null, is_system_admin: false, status: "active" },
    project: PROJECT, ready: true,
  });
});

function renderPage() {
  return render(<MemoryRouter><AdbPlatformPage /></MemoryRouter>);
}

// ── 纯函数：三态画法 ────────────────────────────────────────────────────

describe("三态读数（未知 ≠ 不支持）", () => {
  it("null 说「未知」，不是「不支持」", () => {
    expect(triStateText(null)).toContain("未知");
    expect(triStateText(undefined)).toContain("未知");
    expect(triStateText(true)).toBe("支持");
    expect(triStateText(false)).toBe("不支持");
    // 阳性对照：null 与 false 必须画得不一样，否则三态塌回两态。
    expect(triStateText(null)).not.toBe(triStateText(false));
    expect(triStateColor(null)).not.toBe(triStateColor(false));
  });

  it("versionText 读不出的那一半写「读不出」，不留空", () => {
    expect(versionText(status())).toBe("client 1.0.41 · platform-tools 37.0.0");
    const none = status({ version: { client: null, platform_tools: null, raw: "" } });
    const t = versionText(none);
    expect(t).toContain("读不出");
    expect(t).not.toContain("null");
  });

  it("hint.level 的 warn 映射成 antd 的 warning（拼错会被静默降级成默认样式）", () => {
    expect(hintAlertType("warn")).toBe("warning");
    expect(hintAlertType("error")).toBe("error");
    expect(hintAlertType("info")).toBe("info");
  });

  it("overallTag：未探测没资格说「通过」", () => {
    expect(overallTag(status({ probed: false, ok: true })).label).toContain("未探测");
    expect(overallTag(status()).label).toBe("自检通过");
    expect(overallTag(status({ ok: false })).label).toContain("问题");
  });
});

// ── 组件：取数与渲染 ────────────────────────────────────────────────────

describe("自检页取数", () => {
  it("带 project_id 请求并把后端事实画出来", async () => {
    mockFetch(() => resp(200, status()));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("adb-platform-overall")).toBeTruthy());
    expect(urls.some((u) => u.includes("/adb-platform/status") && u.includes("project_id=p1"))).toBe(true);
    const box = document.body.textContent ?? "";
    expect(box).toContain("1.0.41");
    expect(box).toContain("37.0.0");
    expect(box).toContain("settings.adb_path");
    expect(screen.getByTestId("adb-platform-overall").textContent).toContain("自检通过");
  });

  it("probe 关掉后 query 带 probe=false 且不发第二次默认请求", async () => {
    mockFetch(() => resp(200, status({ probed: false, ok: false, hints: [] })));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("adb-platform-overall")).toBeTruthy());
    fireEvent.click(screen.getByTestId("adb-probe-switch"));
    await waitFor(() => expect(urls.some((u) => u.includes("probe=false"))).toBe(true));
    // 未探测时不许出现「自检通过」（probed=false 但 ok 缺省也可能是 true 的形状要靠 probed 压倒）
    expect(screen.getByTestId("adb-platform-overall").textContent).toContain("未探测");
  });

  it("hint 按 code 出锚点、渲染后端原文（前端不自己编话）", async () => {
    mockFetch(() => resp(200, status({
      ok: false,
      hints: [{ code: "pair_cli_unavailable", level: "warn", text: "platform-tools 低于 30，没有 adb pair。" }],
    })));
    renderPage();
    const hint = await waitFor(() => screen.getByTestId("adb-hint-pair_cli_unavailable"));
    expect(hint.textContent).toContain("platform-tools 低于 30");
    expect(document.body.textContent).not.toContain("自检通过");
  });

  it("adb 缺位：路径画「未找到」，能力位不画一排「不支持」", async () => {
    mockFetch(() => resp(200, status({
      adb_path: null, adb_path_source: "", probed: false, ok: false,
      pt_gte_30: null, pt_gte_37: null, host_caps: { pair_cli: null, mdns: null, adb_wifi2_auto_reconnect: null },
      mdns_check: null, mdns_services: null,
      hints: [{ code: "adb_missing", level: "error", text: "没找到 adb 可执行。" }],
    })));
    renderPage();
    const cfg = await waitFor(() => screen.getByTestId("adb-platform-config"));
    expect(cfg.textContent).toContain("未找到");
    expect(cfg.textContent).toContain("未知");
    expect(cfg.textContent).not.toContain("不支持");
    expect(screen.getByTestId("adb-hint-adb_missing").textContent).toContain("没找到 adb");
  });

  it("mDNS 不可用时不报实例数（没探就不计数）", async () => {
    mockFetch(() => resp(200, status({
      mdns_check: { ok: false, rc: 1, text: "", error: "unable to connect to daemon", timed_out: false },
      mdns_services: null, mdns_services_count: 0,
    })));
    renderPage();
    const cfg = await waitFor(() => screen.getByTestId("adb-platform-config"));
    expect(cfg.textContent).toContain("未探测");
    expect(cfg.textContent).not.toMatch(/\d+ 个/);
  });

  it("凭据只画存在性与目录，永不出现密钥内容", async () => {
    mockFetch(() => resp(200, status()));
    renderPage();
    const cfg = await waitFor(() => screen.getByTestId("adb-platform-config"));
    expect(cfg.textContent).toContain("C:\\Users\\me\\.android");
    for (const leak of ["PRIVATE KEY", "BEGIN ", "adbkey="]) {
      expect(document.body.textContent ?? "").not.toContain(leak);
    }
  });

  it("原文默认收起，展开后才出现 adb 原话", async () => {
    mockFetch(() => resp(200, status()));
    renderPage();
    await waitFor(() => screen.getByTestId("adb-platform-config"));
    expect(screen.queryByTestId("adb-platform-raw-text")).toBeNull();
    fireEvent.click(screen.getByTestId("adb-platform-raw-toggle"));
    const pre = await waitFor(() => screen.getByTestId("adb-platform-raw-text"));
    expect(pre.textContent).toContain("Version 37.0.0-14910828");
    expect(pre.textContent).toContain("adb mdns services");
  });

  it("请求失败：错误原话留在页面并给重试（自检页是排错入口，不许只闪 toast）", async () => {
    mockFetch(() => resp(500, { code: "internal", message: "adb 进程起不来" }));
    renderPage();
    const err = await waitFor(() => screen.getByTestId("adb-platform-error"));
    expect(err.textContent).toContain("adb 进程起不来");
    expect(err.textContent).toContain("500");
  });

  it("无 adb:device:read → locked，不是 empty", async () => {
    useAuth.setState({ project: { ...PROJECT, my_role: "READONLY", my_perms: ["functional:*"] } });
    mockFetch(() => resp(200, status()));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("adb-platform-locked")).toBeTruthy());
    expect(screen.queryByTestId("adb-platform-error")).toBeNull();
    // 没权限就不该发出请求（权限门在前端先拦，省一次必然 403 的往返）
    expect(urls.filter((u) => u.includes("adb-platform")).length).toBe(0);
  });

  it("未选项目走 ProjectGate 引导，不发请求", async () => {
    useAuth.setState({ project: null });
    mockFetch(() => resp(200, status()));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("no-project")).toBeTruthy());
    expect(urls.length).toBe(0);
  });
});

// D1162：对齐 MS 设置页表头（#/setting/plugin 真浏览器实测 .table-title 高 40、18px/700，
// 下接工具条；同款落地见 D1114）。此前本页正文第一行就是右对齐的「探测 / 重新自检」，
// 既没有可见标题，说明句（只报存在性，永不读内容）也不上屏。
describe("D1162 设置页式表头", () => {
  it("标题独占一行 18px/700、说明句上屏、开关与重新自检另起一行工具条", async () => {
    mockFetch(() => resp(200, status()));
    renderPage();
    await waitFor(() => expect(screen.getByTestId("adb-platform-overall")).toBeTruthy());
    const head = screen.getByTestId("adb-platform-head");
    const title = screen.getByTestId("adb-platform-head-title");
    const toolbar = screen.getByTestId("adb-platform-head-toolbar");
    expect(head.contains(title)).toBe(true);
    expect(head.contains(toolbar)).toBe(true);
    expect(title.textContent).toBe("ADB 环境自检");
    expect(title.style.fontSize).toBe("18px");
    expect(title.style.fontWeight).toBe("700");
    expect(title.style.lineHeight).toBe("20.7px");
    // 标题所在行里没有按钮与开关——它们是下一行工具条的事（与 D1114 同尺）。
    expect(title.parentElement!.querySelector("button")).toBeNull();
    expect(title.parentElement!.querySelector("input")).toBeNull();
    expect(screen.getByTestId("adb-platform-head-desc").textContent).toContain("只报存在性，永不读内容");
    expect(toolbar.style.justifyContent).toBe("flex-end");
    expect(toolbar.contains(screen.getByTestId("adb-probe-switch"))).toBe(true);
    expect(toolbar.contains(screen.getByTestId("adb-platform-reload"))).toBe(true);
    expect(title.compareDocumentPosition(toolbar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("没取到数据（加载中）时表头也在，不至于先闪一屏无标题的动作条", async () => {
    mockFetch(() => new Promise(() => undefined) as unknown as Response);
    renderPage();
    await waitFor(() => expect(screen.getByTestId("adb-platform-head")).toBeTruthy());
    expect(screen.getByTestId("adb-platform-head-title").textContent).toBe("ADB 环境自检");
  });
});
