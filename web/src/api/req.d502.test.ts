/**
 * D502 请求级等待（前端侧）：其他设置里的「前置等待 / 后置等待」两格。
 *
 * 后端语义已在 test_d502_request_waits.py 钉死（发送前/响应后真等、不传=零、封顶 30s、
 * 越界 422）。这一份只钉「从输入框到请求体」不断链：
 * 1. 填了 → cleanRequest 落键，值原样。
 * 2. 没填 / 0 → 不落键（0 与不落键执行上等价，落 0 只是给每版快照添 diff 噪声）。
 * 3. 脏值（字符串/负数/小数/bool）不落键。
 * 4. 空态与默认口径：两个框空着 = 不等。
 */
import { describe, expect, it } from "vitest";

import { cleanNonNeg, cleanRequest } from "./req";
import type { RequestObject } from "./req";

describe("D502 请求级等待", () => {
  it("cleanNonNeg：非负整数才收，其余一律 null", () => {
    expect(cleanNonNeg(0)).toBe(0);
    expect(cleanNonNeg(200)).toBe(200);
    for (const bad of [-1, 1.5, "3", true, null, undefined, {}]) {
      expect(cleanNonNeg(bad)).toBeNull();
    }
  });

  it("填了两档 → cleanRequest 落键，值原样", () => {
    const out = cleanRequest({ method: "GET", url: "/x", pre_delay_ms: 200, post_delay_ms: 300 } as never);
    expect(out.pre_delay_ms).toBe(200);
    expect(out.post_delay_ms).toBe(300);
  });

  it("没填 / 0 → 不落键", () => {
    const bare = cleanRequest({ method: "GET", url: "/x" });
    expect("pre_delay_ms" in bare).toBe(false);
    expect("post_delay_ms" in bare).toBe(false);
    const zero = cleanRequest({ method: "GET", url: "/x", pre_delay_ms: 0, post_delay_ms: 0 } as never);
    expect("pre_delay_ms" in zero).toBe(false);
    expect("post_delay_ms" in zero).toBe(false);
  });

  it("脏值不落键", () => {
    for (const v of ["200", -5, 1.5, true, {}]) {
      const out = cleanRequest({ method: "GET", url: "/x", pre_delay_ms: v } as never);
      expect("pre_delay_ms" in out).toBe(false);
    }
  });
});
