// subjectHref 的口径测试：有路由的六跳里五跳、没有的画纯文本、非法输入不拼 href。
// 路由字符串必须与 app.tsx 一致——写错由 navTargets.contract.test.ts 兜底，这里只管映射表本身。
import { describe, expect, it } from "vitest";

import { subjectHref } from "./subjectRoute";

describe("subjectHref：主体类型 → 详情深链", () => {
  it("四条在册的 :id 路由逐条对上 app.tsx", () => {
    expect(subjectHref("scenario", "s1")).toBe("/scene/s1");
    expect(subjectHref("ui_case", "u1")).toBe("/ui/cases/u1");
    expect(subjectHref("adb_case", "a1")).toBe("/adb/cases/a1");
    expect(subjectHref("functional_case", "f1")).toBe("/functional/cases/f1");
  });

  it("接口定义走 ?def= 深链（api.tsx 认的唯一深链参数）", () => {
    expect(subjectHref("api_definition", "d1")).toBe("/api?def=d1");
  });

  it("api_case / perf_case 没有深链 → null（画纯文本，不拼假链接）", () => {
    // apiCases.tsx 无 searchParams 深链；app.tsx 无 performance-cases/:id。
    // 造一个点了白点的链接比不画更糟（口径见 subjectRoute.ts 注释）。
    expect(subjectHref("api_case", "c1")).toBeNull();
    expect(subjectHref("perf_case", "p1")).toBeNull();
  });

  it("未知类型与空 id 都是 null——JSON 里冒出来的脏值不许拼进 href", () => {
    expect(subjectHref("widget", "x1")).toBeNull();
    expect(subjectHref("", "x1")).toBeNull();
    expect(subjectHref("ui_case", "")).toBeNull();
    expect(subjectHref("ui_case", "   ")).toBeNull();
  });

  it("id 两端空白裁掉再拼（复制粘贴带空格是常态）", () => {
    expect(subjectHref("ui_case", " u1 ")).toBe("/ui/cases/u1");
  });
});
