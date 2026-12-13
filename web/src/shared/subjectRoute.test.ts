// subjectHref / subjectReadPerm 的口径测试：有路由的六跳里五跳、没有的画纯文本、非法输入不拼 href；
// 读权限位与路由表**同表同序**（有路由才谈得上有没有位，两表的 null 必须落在同两类上）。
// 路由字符串必须与 app.tsx 一致——写错由 navTargets.contract.test.ts 兜底，这里只管映射表本身。
// 权限位的真源是各模块 @service(perm=…) 的读端点（表注释逐条带 path:line）；这里钉的是
// 「这一位是不是那一位」，而「这个位存不存在」由后端启动时的 perm 校验兜。
import { describe, expect, it } from "vitest";

import { subjectHref, subjectReadPerm } from "./subjectRoute";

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

describe("subjectReadPerm：主体类型 → 读权限位（L-1 链接的权限轴）", () => {
  // 逐位对 @service(perm=…) 的读端点（后端逐条实测 2026-12-13）：位名写错不会编译失败、
  // 也不会 403，只会让链接**永远不画**（can() 查不到这枚位），或反过来给一个看不了的页
  // 面递门牌号。所以这一表要逐字钉，不能只钉形状。
  it("五类有详情面的对象逐字对后端的位", () => {
    expect(subjectReadPerm("api_definition")).toBe("api:def:read");
    expect(subjectReadPerm("scenario")).toBe("scenario:read");
    expect(subjectReadPerm("ui_case")).toBe("ui:case:read");
    expect(subjectReadPerm("adb_case")).toBe("adb:case:read");
    expect(subjectReadPerm("functional_case")).toBe("functional:case:read");
  });

  // 这条是两表之间的**结构**合同：无路由 ⇔ 无位。哪天给 api_case 补了 ?case= 深链，
  // 只改 ROUTE_BY_SUBJECT 会让这里红——那是设计：一边补了去处、另一边还答「没有位」，
  // 链接就永远画不出来（调用方要求 href 与 perm 双双非 null 才画）。
  it("认得出的类型里，有路由的都有位、没路由的都没位", () => {
    const types = ["api_definition", "api_case", "scenario", "ui_case", "adb_case",
      "functional_case", "perf_case"];
    for (const t of types) {
      expect(subjectReadPerm(t) !== null, t + " 的位与路由不同步")
        .toBe(subjectHref(t, "x1") !== null);
    }
  });

  it("未知类型 → null（判不了就当没位，链接不画）", () => {
    expect(subjectReadPerm("widget")).toBeNull();
    expect(subjectReadPerm("")).toBeNull();
  });
});
