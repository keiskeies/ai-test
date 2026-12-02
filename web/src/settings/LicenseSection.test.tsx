// 系统与许可块（D311）：GET /system/license 的唯一界面读者。
//
// 钉四件：
// ① 有 system:info:read 才请求、才渲染（隐藏不是禁用——非系统管理员请求恒 403，
//    留一块恒 403 的面等于把「没权限」演成「系统坏了」）；
// ② edition / licensed / enforced 逐项上屏，enforced=false 的说法是「不校验、不限功能」，
//    不是「试用/即将到期」这类推断；
// ③ features 每个开关都画出来（可用/不可用），不挑着画；
// ④ 取不到就说取不到（Alert），不拿「社区版」当兜底——那是编的。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import LicenseSection from "./LicenseSection";

const LICENSE = {
  edition: "community", licensed: true, enforced: false, expires_at: null,
  features: { mock: true, share: true, reviews: true, functional_cases: true },
  note: "不校验许可证、不因许可证拒绝任何功能；字段保留给将来的商业发行版。",
};

function mockLicense(status = 200, over: Record<string, unknown> = {}) {
  const calls: string[] = [];
  global.fetch = vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes("/system/license")) {
      calls.push(url);
      return {
        ok: status < 400, status,
        json: async () => (status < 400 ? { ...LICENSE, ...over }
          : { code: "insufficient_permission", message: "缺少权限：system:info:read", details: null }),
      } as unknown as Response;
    }
    throw new Error("未 mock 的请求: " + url);
  }) as unknown as typeof fetch;
  return calls;
}

beforeEach(() => { cleanup(); });

describe("系统与许可：如实转述，不做推断", () => {
  it("有 system:info:read → 请求一次并逐项上屏；enforced=false 的说法是「不校验许可」", async () => {
    const calls = mockLicense();
    render(<LicenseSection perms={["system:info:read"]} />);
    await waitFor(() => expect(screen.getByTestId("license-edition")).not.toBeNull());

    expect(calls).toHaveLength(1);
    expect(screen.getByTestId("license-edition").textContent).toBe("community");
    expect(screen.getByTestId("license-licensed").textContent).toContain("已授权");
    expect(screen.getByTestId("license-enforced").textContent).toContain("不校验许可");
    expect(screen.getByTestId("license-expires").textContent).toContain("不设到期");
    // 功能四个开关都画（不挑着画）
    const feats = screen.getByTestId("license-features").textContent ?? "";
    for (const label of ["Mock可用", "分享可用", "评审可用", "功能用例可用"]) {
      expect(feats).toContain(label);
    }
    expect(screen.getByTestId("license-note").textContent).toContain("不因许可证拒绝任何功能");
  });

  it("没有 system:info:read → 整块不渲染，且一个请求都不发", async () => {
    const calls = mockLicense();
    const { container } = render(<LicenseSection perms={["project:read"]} />);
    expect(container.textContent).toBe("");
    expect(calls).toHaveLength(0);
  });

  it("接口挂了 → 说「没取到」，不拿社区版当兜底文案", async () => {
    mockLicense(500);
    render(<LicenseSection perms={["system:info:read"]} />);
    await waitFor(() => expect(screen.getByTestId("license-error")).not.toBeNull());
    expect(screen.queryByTestId("license-edition")).toBeNull();
  });
});
