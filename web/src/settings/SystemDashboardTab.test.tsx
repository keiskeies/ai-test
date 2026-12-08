// 系统仪表盘的诚实口径用例（G3）。
//
// 钉四件：
// ① 有 system:info:read 才请求、才渲染（同 LicenseSection：隐藏不是禁用）；
// ② 数字照后端字段原样上屏——前端不重算（users 不许被 users_disabled 悄悄减掉）；
// ③ 请求失败只给说明条，页面上不出现任何一个零位数字：「取不到」演成 0 就是编数字；
// ④ 字段为 null 渲染「未加载」，与数字 0 是两种画法。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import SystemDashboardTab from "./SystemDashboardTab";

const DASH = {
  users: 10, users_disabled: 3, orgs: 2, workspaces: 4, projects: 7, projects_archived: 1,
  runs_today: 25, runs_today_failed: 4, notify_sent_today: 9,
  channels: 3, channels_last_send_ok: 2, channels_last_send_failed: 1,
  day_timezone: "Asia/Shanghai", generated_at: "2026-12-08T01:00:00+00:00",
};

function mockDash(opts: { status?: number; over?: Record<string, unknown> } = {}) {
  const status = opts.status ?? 200;
  const calls: string[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/system/dashboard")) {
      calls.push(url);
      return {
        ok: status < 400, status,
        json: async () => (status < 400 ? { ...DASH, ...opts.over }
          : { code: "internal", message: "库查询失败", details: null }),
      } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(() => cleanup());

describe("系统仪表盘：一个出处、零位不冒充未加载", () => {
  it("有 system:info:read → 请求一次，数字原样上屏且前端不重算", async () => {
    const calls = mockDash();
    render(<SystemDashboardTab perms={["system:info:read"]} />);
    await waitFor(() => expect(screen.getByTestId("sys-dash-users")).not.toBeNull());
    expect(calls).toHaveLength(1);
    // users 位是 10 本身——不是 10−3。禁用数只做 hint，不参与任何减法。
    expect(screen.getByTestId("sys-dash-users").textContent).toContain("10");
    expect(screen.getByTestId("sys-dash-users").textContent).toContain("其中禁用 3");
    expect(screen.getByTestId("sys-dash-projects").textContent).toContain("7");
    expect(screen.getByTestId("sys-dash-runs").textContent).toContain("25");
    expect(screen.getByTestId("sys-dash-runs-failed").textContent).toContain("4");
    expect(screen.getByTestId("sys-dash-notify").textContent).toContain("9");
    expect(screen.getByTestId("sys-dash-chan-ok").textContent).toContain("2");
    expect(screen.getByTestId("sys-dash-generated").textContent).toContain(DASH.generated_at);
  });

  it("没有 system:info:read → 整块不渲染，一个请求都不发", async () => {
    const calls = mockDash();
    const { container } = render(<SystemDashboardTab perms={["project:read"]} />);
    expect(container.textContent).toBe("");
    expect(calls).toHaveLength(0);
  });

  it("请求失败 → 说明条 + 零个数字位：不拿 0 冒充「取不到」", async () => {
    mockDash({ status: 500 });
    render(<SystemDashboardTab perms={["system:info:read"]} />);
    const alert = await screen.findByTestId("system-dash-error");
    expect(alert.textContent).toContain("未加载（本次请求失败）——这一屏不代表 0");
    expect(screen.queryByTestId("sys-dash-users")).toBeNull();
    expect(screen.queryByTestId("sys-dash-runs")).toBeNull();
  });

  it("字段为 null → 该位渲染「未加载」，与数字 0 是两种画法", async () => {
    mockDash({ over: { runs_today: null, runs_today_failed: null, channels_last_send_ok: null } });
    render(<SystemDashboardTab perms={["system:info:read"]} />);
    await waitFor(() => expect(screen.getByTestId("sys-dash-users")).not.toBeNull());
    expect(screen.getByTestId("sys-dash-runs").textContent).toContain("未加载");
    expect(screen.getByTestId("sys-dash-chan-ok").textContent).toContain("未加载");
    // 同屏其他位照旧是数字：null 的降级只落在它自己那一格。
    expect(screen.getByTestId("sys-dash-users").textContent).toContain("10");
  });

  it("0 是查过了确实没有：0 位正常渲染成 0，不渲染成未加载", async () => {
    mockDash({ over: { runs_today: 0, runs_today_failed: 0 } });
    render(<SystemDashboardTab perms={["system:info:read"]} />);
    await waitFor(() => expect(screen.getByTestId("sys-dash-users")).not.toBeNull());
    expect(screen.getByTestId("sys-dash-runs").textContent).toContain("0");
    expect(screen.getByTestId("sys-dash-runs").textContent).not.toContain("未加载");
  });

  it("刷新钮再发一次请求", async () => {
    const calls = mockDash();
    render(<SystemDashboardTab perms={["system:info:read"]} />);
    // 等**首屏落地**再点，不是等请求发出：antd 的 Button 在 loading 期间直接吞掉点击
    // （button.js:184 `if (innerLoading || mergedDisabled) return`），而 mockDash 在发请求的
    // 那一刻就 push，所以按 calls 长度等会点在一次加载的中途——机器快时绿、满负荷时红。
    // 数字上屏＝setData 与 setLoading(false) 同批落地，这才是「按钮可点」的真前置。
    await waitFor(() => expect(screen.getByTestId("sys-dash-users")).not.toBeNull());
    expect(calls).toHaveLength(1);
    fireEvent.click(screen.getByTestId("system-dash-refresh"));
    await waitFor(() => expect(calls).toHaveLength(2));
  });
});
