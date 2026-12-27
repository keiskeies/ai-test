// 个人中心（D198）：资料保存 / API Key 签发与吊销。
// C1（2026-11-28）：主题选择器必须真的改到 <html data-theme>，语言选择器必须不存在——
// 原来这两个控件只把值往返存进 prefs，页面照旧（第八道差集：文案承诺、无人兑现）。
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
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

import MePage from "./me";
import { ASSET_LABELS } from "../api/personal";
import { useAuth } from "../auth/store";
import { useTheme } from "../ui/themeMode";

const PROFILE = {
  id: "u1", account: "admin", name: "系统管理员", email: "a@b.c", phone: "13800000000",
  is_system_admin: true, prefs: { theme: "system", language: "zh-CN" },
  created_at: "2026-11-14T16:27:58Z",
};
const KEY: {
  id: string; name: string; prefix: string; created_at: string;
  last_used_at: string | null; expires_at: string | null; revoked_at: string | null;
  key_display?: string;
} = {
  id: "k1", name: "CI", prefix: "tp_abcdefghi", created_at: "2026-11-23T10:00:00+08:00",
  last_used_at: null, expires_at: null, revoked_at: null,
};
type KeyRow = typeof KEY & {
  status?: string; active?: boolean; disabled_at?: string | null; key_display?: string;
};
let keysItems: KeyRow[] = [KEY];

const calls: { url: string; method: string; body: unknown }[] = [];

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

// D-3 的对照用例要按用例切换 /personal/my-assets 的返回（500 / 真全 0 / 正常），
// 用可变钩子而不是每条用例重搭整个 fetch stub——其余四条腿的 mock 保持共用。
let assetsResp: () => Response = () => resp(200, { counts: { defects: 2, functional_cases: 3 } });

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  assetsResp = () => resp(200, { counts: { defects: 2, functional_cases: 3 } });
  keysItems = [KEY];
  // 主题状态源是模块级 zustand 单例，且它在 import 时就定型（早于本文件 mock matchMedia）。
  // 每条用例从「没选过 + DOM 干净」起步，生效模式统一记为 light，免得跨用例串味。
  useTheme.setState({ pref: "system", mode: "light" });
  document.documentElement.removeAttribute("data-theme");
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: Record<string, unknown> = {};
    if (typeof init?.body === "string") body = JSON.parse(init.body) as Record<string, unknown>;
    calls.push({ url, method, body });
    if (url.endsWith("/personal/profile") && method === "GET") return resp(200, PROFILE);
    if (url.endsWith("/personal/profile") && method === "PATCH") return resp(200, { ...PROFILE, ...body });
    if (url.endsWith("/personal/my-assets")) return assetsResp();
    if (url.endsWith("/personal/recent-projects")) {
      return resp(200, { items: [{ id: "p1", name: "履约", role_code: "PROJECT_ADMIN", updated_at: null }] });
    }
    if (url.endsWith("/personal/api-keys") && method === "GET") return resp(200, { items: keysItems });
    if (url.endsWith("/personal/api-keys") && method === "POST") {
      return resp(201, { ...KEY, id: "k9", name: body.name, key: "tp_plain_once" });
    }
    const sm = /\/personal\/api-keys\/([^/]+)\/status$/.exec(url);
    if (sm && method === "POST") {
      const id = decodeURIComponent(sm[1]);
      const enabled = Boolean(body.enabled);
      const prev = keysItems.find((k) => k.id === id) ?? KEY;
      const updated: KeyRow = {
        ...prev, id, status: enabled ? "active" : "disabled", active: enabled,
        disabled_at: enabled ? null : "2026-12-20T00:00:00Z",
        key_display: prev.key_display ?? (prev.prefix + "..."),
      };
      keysItems = keysItems.map((k) => (k.id === id ? updated : k));
      return resp(200, updated);
    }
    if (/\/personal\/api-keys\/k1\/revoke$/.test(url) && method === "POST") return resp(200, { ok: true });
    if (url.endsWith("/auth/password") && method === "POST") return resp(200, { ok: true });
    throw new Error("未 mock 的请求: " + method + " " + url);
  }) as unknown as typeof fetch;
  useAuth.setState({
    user: { id: "u1", account: "admin", name: "系统管理员", email: "a@b.c", is_system_admin: true, status: "active" },
    project: null, ready: true,
    refreshProject: async () => undefined,
  } as never);
});
afterEach(cleanup);

function renderPage(): void {
  render(<MemoryRouter><MePage /></MemoryRouter>);
}

/** 7.2 四页签：antd Tabs 只挂载当前页签，测试按名切过去（与真实用户同路径）。 */
async function openTab(name: string): Promise<void> {
  fireEvent.click(await screen.findByRole("tab", { name }));
}

/** 打开 antd Select 并点掉某个选项（下拉是 portal，只能从 document 里捞）。 */
async function pickOption(testId: string, label: string): Promise<void> {
  const sel = screen.getByTestId(testId);
  fireEvent.mouseDown(sel.querySelector(".ant-select-selector") as Element);
  await waitFor(() => {
    const ok = Array.from(
      document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option"),
    ).some((n) => n.textContent === label);
    expect(ok).toBe(true);
  });
  const opt = Array.from(
    document.querySelectorAll(".ant-select-dropdown:not(.ant-select-dropdown-hidden) .ant-select-item-option"),
  ).find((n) => n.textContent === label) as Element;
  fireEvent.click(opt);
}

describe("个人中心", () => {
  it("四页签齐；默认页签渲染资料/资产/最近项目，Key 表在 API Keys 页签里", async () => {
    renderPage();
    // 7.2/G17：Tabs 只挂载当前页签，Key 表不再与资料同屏——按用户路径切过去看。
    for (const name of ["个人设置", "API Keys", "修改密码", "UI 设置"]) {
      expect(await screen.findByRole("tab", { name })).toBeTruthy();
    }
    expect((screen.getByTestId("me-name") as HTMLInputElement).value).toBe("系统管理员");
    expect(screen.getByText("缺陷")).toBeTruthy();
    expect(screen.getByText("履约")).toBeTruthy();
    await openTab("API Keys");
    await waitFor(() => expect(screen.getByText("CI")).toBeTruthy());
  });

  // ── D-3：资产条的「没取到」与「真的全是 0」是两句话 ──────────────────────────
  // 这两条用例互相对照：把失败态从「整块换 + 重试」改成「每张卡片画 0」会红①；
  // 把失败判定写宽（如 loadFailed 连坐）或干脆逢失败也画 0，同样红①；
  // 反过来把成功路径也换成占位符，红②。任何一路"顺手统一成 0"的改动都过不了这对门。
  it("D-3 ①：my-assets 置 500 → 资产块不出现任何 0，换成 error 空态与重试入口", async () => {
    assetsResp = () => resp(500, { code: "boom", message: "资产服务炸了" });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("me-assets-error")).toBeTruthy());
    // 六/七张卡整块撤下：me-assets 这条指标条不存在，自然一处 0 都没有。
    expect(screen.queryByTestId("me-assets")).toBeNull();
    const box = screen.getByTestId("me-assets-error");
    // 「没取到」的说法不许改成「没有资产」（那是对数据的陈述，不是对请求的陈述）。
    expect(box.textContent).toContain("没取到");
    expect(box.textContent).not.toContain("0");
    // 重试只重拉资产这一条腿——点下去不能把资料/Key 那三条也再轰一遍。
    const before = calls.length;
    fireEvent.click(within(box).getByTestId("me-assets-retry"));
    await waitFor(() => {
      expect(calls.some((c) => c.url.endsWith("/personal/my-assets"))).toBe(true);
    });
    const assetCalls = calls.slice(before).filter((c) => c.url.endsWith("/personal/my-assets"));
    expect(assetCalls.length).toBe(1);
    expect(calls.slice(before).some((c) => c.url.endsWith("/personal/api-keys"))).toBe(false);
  });

  it("D-3 ②：my-assets 真返回全 0 → 照旧画 0（『真的没有』不许被失败态口径吞掉）", async () => {
    const zeros = Object.fromEntries(Object.keys(ASSET_LABELS).map((k) => [k, 0]));
    assetsResp = () => resp(200, { counts: zeros });
    renderPage();
    await waitFor(() => expect(screen.getByTestId("me-assets")).toBeTruthy());
    expect(screen.queryByTestId("me-assets-error")).toBeNull();
    const strip = screen.getByTestId("me-assets");
    // 每张卡都真的渲染了数字 0，而不是「—」或占位符。
    expect(within(strip).getAllByText("0").length).toBe(Object.keys(ASSET_LABELS).length);
  });

  it("保存资料：PATCH 带 name/email，不再带没有任何消费者的 prefs", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("me-name")).toBeTruthy());
    fireEvent.change(screen.getByTestId("me-name"), { target: { value: "新名字" } });
    fireEvent.click(screen.getByText("保存资料"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "PATCH" && x.url.endsWith("/personal/profile"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ name: "新名字", email: "a@b.c" });
    });
  });

  it("切主题：真正改到 <html data-theme> 与 tp_theme，不再只是存值", async () => {
    renderPage();
    await openTab("UI 设置");
    await waitFor(() => expect(screen.getByTestId("me-theme")).toBeTruthy());
    expect(document.documentElement.dataset.theme).toBeUndefined();
    await pickOption("me-theme", "深色");
    expect(localStorage.getItem("tp_theme")).toBe("dark");
    expect(document.documentElement.dataset.theme).toBe("dark");
    // 切回「跟随系统」＝清键（本下拉仍留这一挡；顶栏开关 2026-12-04 起只有日间/夜间两挡，
    // 两处的存储口径同见 themeMode.test.tsx）
    await pickOption("me-theme", "跟随系统");
    expect(localStorage.getItem("tp_theme")).toBeNull();
  });

  it("语言选择器不存在：全仓无 i18n 承载，留着就是死控件", async () => {
    renderPage();
    await waitFor(() => expect(screen.getByTestId("me-name")).toBeTruthy());
    expect(screen.queryByText("语言")).toBeNull();
    expect(screen.queryByTestId("me-language")).toBeNull();
  });
  it("修改密码页签：入口打开复用弹窗，提交走 POST /auth/password", async () => {
    renderPage();
    await openTab("修改密码");
    fireEvent.click(await screen.findByTestId("me-pwd-open"));
    await waitFor(() => expect(screen.getByTestId("pwd-change-modal")).toBeTruthy());
    fireEvent.change(screen.getByTestId("pwd-field-old"), { target: { value: "oldpass1" } });
    fireEvent.change(screen.getByTestId("pwd-field-new"), { target: { value: "newpass123" } });
    fireEvent.change(screen.getByTestId("pwd-field-confirm"), { target: { value: "newpass123" } });
    fireEvent.click(screen.getByTestId("pwd-change-ok"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/auth/password"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ old_password: "oldpass1", new_password: "newpass123" });
    });
  });

  it("签发 Key：明文只显示一次；吊销走 revoke", async () => {
    renderPage();
    await openTab("API Keys");
    await waitFor(() => expect(screen.getByTestId("me-key-new")).toBeTruthy());
    fireEvent.click(screen.getByTestId("me-key-new"));
    fireEvent.change(screen.getByPlaceholderText("名称（如 CI）"), { target: { value: "CI2" } });
    fireEvent.click(screen.getByTestId("me-key-ok"));
    await waitFor(() => expect(screen.getByTestId("me-key-plain").textContent).toContain("tp_plain_once"));
    fireEvent.click(screen.getByTestId("me-key-revoke"));
    await waitFor(() => {
      expect(calls.some((x) => /\/personal\/api-keys\/k1\/revoke$/.test(x.url))).toBe(true);
    });
  });
});

// 「控件存在但无人消费」在渲染测试里只会表现为一堆恒绿断言（原 me.test.tsx:85 就是这样绿的）。
// 所以再加一道源码门：把「主题只有一个状态源、语言没有残留」钉在文件文本上，
// 谁再把 language 塞回 prefs 就直接红，而不是再养一条往返存值的假测试。
describe("C1 死控源码门", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const src = readFileSync(join(here, "me.tsx"), "utf8");

  it("me.tsx 不再出现 language，也不往 prefs 里写", () => {
    expect(src).not.toMatch(/language/i);
    expect(src).not.toMatch(/prefs/);
  });

  it("主题只经 themeMode 的 setPref 落地", () => {
    expect(src).toMatch(/from "\.\.\/ui\/themeMode"/);
    expect(src).toMatch(/setPref: setTheme/);
  });
});

// ── 0130：资料手机号/ID、API Key 状态开关与访问/密钥分开展示、UI 设置 Selenium 口径 ──

describe("个人中心 0130", () => {
  it("资料：展示用户 ID 与手机号；手机号改动才进 PATCH，清空传空串", async () => {
    renderPage();
    await waitFor(() => expect((screen.getByTestId("me-id") as HTMLInputElement).value).toBe("u1"));
    expect((screen.getByTestId("me-phone") as HTMLInputElement).value).toBe("13800000000");

    fireEvent.change(screen.getByTestId("me-phone"), { target: { value: "13900000000" } });
    fireEvent.click(screen.getByText("保存资料"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "PATCH" && x.url.endsWith("/personal/profile"));
      expect(c).toBeTruthy();
      expect(c!.body).toEqual({ name: "系统管理员", email: "a@b.c", phone: "13900000000" });
    });

    fireEvent.change(screen.getByTestId("me-phone"), { target: { value: "" } });
    fireEvent.click(screen.getByText("保存资料"));
    await waitFor(() => {
      const patches = calls.filter((x) => x.method === "PATCH" && x.url.endsWith("/personal/profile"));
      expect(patches.length).toBe(2);
      expect(patches[1]!.body).toEqual({ name: "系统管理员", email: "a@b.c", phone: "" });
    });
  });

  it("API Key：状态四档上屏；启停开关只给 active/disabled，POST /status 带 key_id/enabled 并更新行", async () => {
    keysItems = [
      { ...KEY, status: "active", active: true, key_display: "tp_abcdefghi..." },
      { ...KEY, id: "k2", name: "停用Key", prefix: "tp_disabled", status: "disabled", active: false,
        disabled_at: "2026-12-01T00:00:00Z", key_display: "tp_disabled..." },
      { ...KEY, id: "k3", name: "吊销Key", prefix: "tp_rev", revoked_at: "2026-12-01T00:00:00Z",
        status: "revoked", active: false, key_display: "tp_rev..." },
      { ...KEY, id: "k4", name: "过期Key", prefix: "tp_exp", expires_at: "2020-01-01T00:00:00Z",
        status: "expired", active: false, key_display: "tp_exp..." },
    ];
    renderPage();
    await openTab("API Keys");
    await waitFor(() => expect(screen.getByTestId("me-key-status-tag-k1")).toBeTruthy());
    expect(screen.getByTestId("me-key-status-tag-k1").textContent).toBe("有效");
    expect(screen.getByTestId("me-key-status-tag-k2").textContent).toBe("已停用");
    expect(screen.getByTestId("me-key-status-tag-k3").textContent).toBe("已吊销");
    expect(screen.getByTestId("me-key-status-tag-k4").textContent).toBe("已过期");
    expect(screen.getByTestId("me-key-display-k1").textContent).toBe("tp_abcdefghi...");
    expect(screen.getByTestId("me-key-enable-k1")).toBeTruthy();
    expect(screen.getByTestId("me-key-enable-k2")).toBeTruthy();
    // 吊销/过期不给启停开关（吊销后端 409；过期开关也救不回有效期）——无权限/不适用不渲染
    expect(screen.queryByTestId("me-key-enable-k3")).toBeNull();
    expect(screen.queryByTestId("me-key-enable-k4")).toBeNull();

    fireEvent.click(screen.getByTestId("me-key-enable-k1"));
    await waitFor(() => expect(calls.some(
      (c) => c.method === "POST" && c.url.endsWith("/personal/api-keys/k1/status"))).toBe(true));
    const c = calls.find((x) => x.method === "POST" && x.url.endsWith("/personal/api-keys/k1/status"))!;
    expect(c.body).toEqual({ key_id: "k1", enabled: false });
    await waitFor(() => expect(screen.getByTestId("me-key-status-tag-k1").textContent).toBe("已停用"));
  });

  it("签发回执：访问 Key 前缀与 Secret Key 明文分开展示、各有复制按钮", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    renderPage();
    await openTab("API Keys");
    await screen.findByTestId("me-key-new");
    fireEvent.click(screen.getByTestId("me-key-new"));
    fireEvent.change(screen.getByPlaceholderText("名称（如 CI）"), { target: { value: "CI2" } });
    fireEvent.click(screen.getByTestId("me-key-ok"));
    await waitFor(() => expect(screen.getByTestId("me-key-access").textContent).toContain("tp_abcdefghi…"));
    expect(screen.getByTestId("me-key-plain").textContent).toContain("tp_plain_once");
    fireEvent.click(screen.getByTestId("me-key-copy-access-created"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("tp_abcdefghi…"));
    fireEvent.click(screen.getByTestId("me-key-copy-secret"));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith("tp_plain_once"));
  });

  it("UI 设置：Selenium 只指向平台级系统参数说明，不画只存不用的死控件", async () => {
    renderPage();
    await openTab("UI 设置");
    const note = await screen.findByTestId("me-ui-selenium-note");
    expect(note.textContent).toContain("系统参数");
    expect(note.textContent).toContain("尚未接入");
    expect(screen.queryByTestId("me-selenium")).toBeNull();
  });

  // D1113：MS 个人设置是「标签右对齐 100px 列 + 输入框」的行式表单，名称/邮箱带红色必填星号。
  it("D1113 资料字段是标签列 + 输入框的行：名称/邮箱带必填星号，星号对读屏隐藏", async () => {
    renderPage();
    await waitFor(() => expect((screen.getByTestId("me-id") as HTMLInputElement).value).toBe("u1"));
    const rowOf = (id: string) => screen.getByTestId(id).parentElement!.parentElement!;
    for (const [id, label, required] of [
      ["me-id", "用户 ID", false], ["me-name", "名称", true],
      ["me-email", "邮箱", true], ["me-phone", "手机号", false],
    ] as const) {
      const labelCol = rowOf(id).firstElementChild as HTMLElement;
      expect(labelCol.textContent).toContain(label);
      expect(labelCol.style.textAlign).toBe("right");
      expect(labelCol.style.flex).toContain("100px");
      const star = Array.from(labelCol.querySelectorAll("span")).find((s) => s.textContent === "*");
      if (required) {
        expect(star, label + " 应有必填星号").toBeTruthy();
        expect(star!.getAttribute("aria-hidden")).toBe("true");
      } else {
        expect(star).toBeFalsy();
      }
    }
  });

  it("D1441 资料补齐创建时间（只读）：按展示时区显示 Profile.created_at，不随 PATCH 提交", async () => {
    renderPage();
    await waitFor(() => expect((screen.getByTestId("me-id") as HTMLInputElement).value).toBe("u1"));
    // PROFILE.created_at = 2026-11-14T16:27:58Z → Asia/Shanghai 2026-11-15 00:27:58
    expect(screen.getByTestId("me-created").textContent).toBe("2026-11-15 00:27:58");
    expect(screen.getByText("创建时间")).toBeTruthy();
    fireEvent.click(screen.getByText("保存资料"));
    await waitFor(() => {
      const c = calls.find((x) => x.method === "PATCH" && x.url.endsWith("/personal/profile"));
      expect(c).toBeTruthy();
      // 未改手机号就不带 phone（与「手机号改动才进 PATCH」同口径），创建时间不进 PATCH。
      expect(c!.body).toEqual({ name: "系统管理员", email: "a@b.c" });
    });
  });
});
