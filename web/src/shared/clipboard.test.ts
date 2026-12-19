// clipboard.ts 共享剪贴板写入单测（收敛测试债①：D424③ 三态如实返回，零直接测试）。
// 内网 HTTP 部署下 navigator.clipboard 可能整体 undefined；三态（ok/rejected/unsupported）
// 不能塌成布尔——「不支持」与「用户拒绝」是给用户的两种不同的话。
import { afterEach, describe, expect, it, vi } from "vitest";
import { writeClipboard } from "./clipboard";

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("writeClipboard 三态", () => {
  it("navigator.clipboard 整体缺失 → unsupported", async () => {
    vi.stubGlobal("navigator", {});
    expect(await writeClipboard("x")).toBe("unsupported");
  });
  it("clipboard 存在但无 writeText（非安全上下文）→ unsupported", async () => {
    vi.stubGlobal("navigator", { clipboard: {} });
    expect(await writeClipboard("x")).toBe("unsupported");
  });
  it("writeText 成功 → ok", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockResolvedValue(undefined) } });
    expect(await writeClipboard("hello")).toBe("ok");
  });
  it("writeText reject（权限被拒）→ rejected，永不抛", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("NotAllowedError")) } });
    expect(await writeClipboard("x")).toBe("rejected");
  });
  it("writeText 收到原文", async () => {
    const fn = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText: fn } });
    await writeClipboard("要复制的话");
    expect(fn).toHaveBeenCalledWith("要复制的话");
  });
});