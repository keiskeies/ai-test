// 授权管理（settings/LicenseTab.tsx，0130）：钉住只读字段如实转述 + 校验/保存/重置三段闭环。
//   ① 无 system:license:read 直接返回 null（不渲染 = 不画假入口）；
//   ② detail 字段逐字展示（缺省画 —，status 只认后端词表 community/valid/invalid）；
//   ③ 校验只 POST /system/license/validate、不落库；保存 POST /system/license 带 license_code；
//   ④ 恢复社区版必须走确认弹窗，点「重置」才 POST /system/license/reset；
//   ⑤ 只有读权限时编辑器不渲染，显示只读说明。
import { beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (q: string) => ({
    matches: false, media: q, onchange: null,
    addListener: () => {}, removeListener: () => {},
    addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import LicenseTab from "./LicenseTab";

const calls: { url: string; method: string; body: unknown }[] = [];

const DETAIL = {
  edition: "enterprise",
  licensed: true,
  enforced: false,
  expires_at: "2027-12-31",
  features: { mock: true, share: false },
  note: "本版本不因许可拦截任何功能",
  status: "valid",
  valid: true,
  corporation: "测试公司",
  product: "TestPilot",
  license_version: "2.0",
  serial_no: "SN-001",
  count: 10,
  remark: "年度授权",
  errors: ["试用剩余 30 天"],
  has_license: true,
  updated_at: "2026-12-01T00:00:00+00:00",
  updated_by: "admin",
};

const VALIDATE_OK = {
  valid: true,
  errors: [],
  edition: "enterprise",
  corporation: "测试公司",
  product: "TestPilot",
  license_version: "2.0",
  serial_no: "SN-002",
  expires_at: "2028-01-01",
  expired: false,
  count: 20,
  remark: null,
  features: {},
  status: "valid",
};

function resp(status: number, json: unknown): Response {
  return { ok: status < 400, status, json: async () => JSON.parse(JSON.stringify(json)) } as unknown as Response;
}

beforeEach(() => {
  cleanup();
  document.querySelectorAll(".ant-modal-root, .ant-modal-confirm").forEach((n) => n.remove());
  calls.length = 0;
  global.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    let body: unknown = null;
    if (typeof init?.body === "string") {
      try { body = JSON.parse(init.body); } catch { body = init.body; }
    }
    calls.push({ url, method, body });
    if (url.includes("/system/license/detail")) return resp(200, DETAIL);
    if (url.includes("/system/license/validate")) return resp(200, VALIDATE_OK);
    if (url.includes("/system/license/reset")) {
      return resp(200, { ...DETAIL, edition: "community", licensed: false, has_license: false, status: "community" });
    }
    if (url.endsWith("/system/license") && method === "POST") return resp(200, DETAIL);
    return resp(200, {});
  }) as unknown as typeof fetch;
});

describe("LicenseTab（0130 授权管理）", () => {
  it("① 无读权限 → 什么都不渲染，也不发请求", () => {
    const { container } = render(<LicenseTab perms={[]} />);
    expect(container.firstChild).toBeNull();
    expect(calls.some((c) => c.url.includes("/system/license"))).toBe(false);
  });

  it("② detail 字段如实展示；缺省项画 —；status 不编词", async () => {
    render(<LicenseTab perms={["system:license:read"]} />);
    await waitFor(() => expect(screen.getByTestId("license-detail")).toBeTruthy());
    expect(screen.getByTestId("license-edition").textContent).toContain("enterprise");
    expect(screen.getByTestId("license-licensed").textContent).toContain("已授权");
    expect(screen.getByTestId("license-has").textContent).toContain("已上传授权");
    expect(screen.getByTestId("license-enforced").textContent).toContain("不校验许可、不限功能");
    expect(screen.getByTestId("license-field-status").textContent).toBe("有效");
    expect(screen.getByTestId("license-field-valid").textContent).toBe("有效");
    expect(screen.getByTestId("license-field-corporation").textContent).toBe("测试公司");
    expect(screen.getByTestId("license-field-serial-no").textContent).toBe("SN-001");
    expect(screen.getByTestId("license-field-count").textContent).toBe("10");
    expect(screen.getByTestId("license-detail-errors").textContent).toContain("试用剩余 30 天");
    expect(screen.getByTestId("license-features").textContent).toContain("Mock可用");
    expect(screen.getByTestId("license-features").textContent).toContain("分享不可用");
    // 只读（无 update）时编辑器不渲染
    expect(screen.queryByTestId("license-editor")).toBeNull();
    expect(screen.getByTestId("license-readonly")).toBeTruthy();
  });

  it("③ 校验走 /validate 不落库；保存 POST /system/license 带 license_code", async () => {
    render(<LicenseTab perms={["system:license:read", "system:license:update"]} />);
    // D1780：更新入口收进「授权验证」弹窗（MS 同形），先点开再操作编辑器。
    fireEvent.click(await screen.findByTestId("license-open"));
    await waitFor(() => expect(screen.getByTestId("license-input")).toBeTruthy());
    const ta = screen.getByTestId("license-input") as HTMLTextAreaElement;
    fireEvent.change(ta, { target: { value: "  CODE-XYZ  " } });
    fireEvent.click(screen.getByTestId("license-validate"));
    await waitFor(() => expect(screen.getByTestId("license-validate-result")).toBeTruthy());
    expect(screen.getByTestId("license-validate-result").textContent).toContain("校验通过（尚未保存）");
    expect(calls.some((c) => c.url.includes("/system/license/validate") && c.method === "POST"
      && (c.body as { license_code: string }).license_code === "CODE-XYZ")).toBe(true);
    expect(calls.some((c) => c.url.endsWith("/system/license") && c.method === "POST")).toBe(false);

    fireEvent.click(screen.getByTestId("license-save"));
    await waitFor(() => expect(calls.some((c) => c.url.endsWith("/system/license") && c.method === "POST")).toBe(true));
    const save = calls.find((c) => c.url.endsWith("/system/license") && c.method === "POST");
    expect(save?.body).toEqual({ license_code: "CODE-XYZ" });
  });

  it("④ 恢复社区版先弹确认，点「重置」才 POST /system/license/reset", async () => {
    render(<LicenseTab perms={["system:license:read", "system:license:update"]} />);
    fireEvent.click(await screen.findByTestId("license-open"));
    await waitFor(() => expect(screen.getByTestId("license-reset")).toBeTruthy());
    fireEvent.click(screen.getByTestId("license-reset"));
    await waitFor(() => expect(document.querySelector(".ant-modal-confirm")).toBeTruthy());
    const box = document.querySelector(".ant-modal-confirm") as HTMLElement;
    expect(box.textContent).toContain("恢复社区版授权？");
    expect(calls.some((c) => c.url.includes("/system/license/reset"))).toBe(false);
    const ok = within(box).getByRole("button", { name: /重\s*置/ });
    fireEvent.click(ok);
    await waitFor(() => expect(calls.some((c) => c.url.includes("/system/license/reset") && c.method === "POST")).toBe(true));
    await waitFor(() => expect(screen.getByTestId("license-edition").textContent).toContain("community"));
  });

  it("⑤ 取 detail 失败如实画错误态，不拿社区版兜底", async () => {
    global.fetch = vi.fn(async () => resp(500, { code: "err", message: "授权服务异常" })) as unknown as typeof fetch;
    render(<LicenseTab perms={["system:license:read"]} />);
    await waitFor(() => expect(screen.getByTestId("license-error")).toBeTruthy());
    expect(screen.queryByTestId("license-detail")).toBeNull();
  });
});