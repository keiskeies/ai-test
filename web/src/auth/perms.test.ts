// 权限模式串单测。两件东西合在本文件（原来第二半是 `e2e/perms.spec.ts`）：
//  · `isReadOnlyPatterns`（§11.5.1 只读横幅的唯一信号）；
//  · `can` / `matchPerm` / `patternsFor*`（与后端 match_perm 同语义：拒绝优先 / 三段通配 / 角色模板）。
//
// 为什么从 e2e 搬进来：那四条一条都不用 `page`（浏览器 fixture 用量为 0），
// 却住在 `web/e2e/` 里 —— 于是「改了 perms.ts 的一句话」要等一整条 e2e 链路
// （`pnpm build` 出 dist + 起 8321 后端 + alembic upgrade head + e2e 库）才拿得到答案，
// 而它在开发期根本不会被跑到（业主口径：全部做完才统一跑 e2e）。
// 纯函数的断言属单测车道：这里跑一次是秒级，且每次改 `perms.ts` 都真的会跑。
// 判「算不算 e2e」的准绳因此写死成一句：**要不要真浏览器才量得出来**。
//
// isReadOnlyPatterns 判歪的形态必须逐个钉死：把缺某一位写权限的 MEMBER 说成只读、
// 或把真只读说成可写，都是对用户撒谎（§13 纪律 1）——它只决定一条横幅的显隐，
// 但撒谎就是撒谎。
import { describe, expect, it } from "vitest";
import {
  ROLE_PATTERNS, can, isReadOnlyPatterns, matchPerm, patternsForProject, patternsForRole,
} from "./perms";

describe("isReadOnlyPatterns（只读横幅信号）", () => {
  it("READONLY 内置模式 [\"*:read\",\"-system:*\"] → 只读", () => {
    expect(isReadOnlyPatterns(ROLE_PATTERNS.READONLY)).toBe(true);
  });

  it("自定义角色只给精确读位 → 只读", () => {
    expect(isReadOnlyPatterns(["api:def:read", "api:case:read", "env:config:read"])).toBe(true);
  });

  it("[\"*\"] → 非只读（全通配必含写）", () => {
    expect(isReadOnlyPatterns(["*"])).toBe(false);
  });

  it("[\"*\",\"-system:*\"]（PROJECT_ADMIN）→ 非只读：拒绝条目不抹掉 * 的写入能力", () => {
    expect(isReadOnlyPatterns(ROLE_PATTERNS.PROJECT_ADMIN)).toBe(false);
  });

  it("MEMBER 内置模式 → 非只读：缺 delete/manage 不等于没有任何写权限", () => {
    // 这条就是「拿单个权限位反推只读」会翻车的现场：MEMBER 没有 api:def:delete，
    // 但它 api:def:create/update 齐全。
    expect(isReadOnlyPatterns(ROLE_PATTERNS.MEMBER)).toBe(false);
  });

  it("单个写位挂在读位旁边 → 非只读（精确 create/update/run/debug 各验一型）", () => {
    expect(isReadOnlyPatterns(["*:read", "api:def:create"])).toBe(false);
    expect(isReadOnlyPatterns(["*:read", "api:def:update"])).toBe(false);
    expect(isReadOnlyPatterns(["*:read", "api:debug:run"])).toBe(false);
    expect(isReadOnlyPatterns(["*:read", "project:member:manage"])).toBe(false);
  });

  it("disable 是写：R158 实测抓到第一版词表漏了 system:user:disable", () => {
    expect(isReadOnlyPatterns(["*:read", "system:user:disable"])).toBe(false);
  });

  it("前缀通配 x:* 与 *:动词 后缀通配按语义判定", () => {
    expect(isReadOnlyPatterns(["api:def:*"])).toBe(false); // 必含 create
    expect(isReadOnlyPatterns(["*:update"])).toBe(false);  // 后缀通配命中 update
    expect(isReadOnlyPatterns(["*:read"])).toBe(true);     // 后缀通配只读
  });

  it("空数组 / undefined → 非只读：patternsForProject 对未知角色的空兜底是「无情报」不是「查过确实读」", () => {
    expect(isReadOnlyPatterns([])).toBe(false);
    expect(isReadOnlyPatterns(undefined)).toBe(false);
  });
});

// ── 以下四条自 `e2e/perms.spec.ts` 原样搬入（断言一字未改，只换车道）──────────────

describe("can / matchPerm：与后端 match_perm 同语义", () => {
  it("拒绝优先：MEMBER 有 * 但无删除/管理", () => {
    const m = ROLE_PATTERNS.MEMBER;
    expect(can(m, "api:def:create")).toBe(true);
    expect(can(m, "api:def:read")).toBe(true);
    expect(can(m, "api:def:delete")).toBe(false);
    expect(can(m, "api:module:delete")).toBe(false);
    expect(can(m, "system:user:create")).toBe(false);
    expect(can(m, "api:def:manage")).toBe(false);
  });

  it("只读只见读；项目管理员可管不可碰系统", () => {
    expect(can(ROLE_PATTERNS.READONLY, "api:def:read")).toBe(true);
    expect(can(ROLE_PATTERNS.READONLY, "api:def:create")).toBe(false);
    expect(can(ROLE_PATTERNS.PROJECT_ADMIN, "api:def:delete")).toBe(true);
    expect(can(ROLE_PATTERNS.PROJECT_ADMIN, "system:user:create")).toBe(false);
    expect(can(ROLE_PATTERNS.SYSTEM_ADMIN, "system:user:create")).toBe(true);
  });

  it("matchPerm 边界：空集合全拒；前缀/后缀通配；无权限位默认拒", () => {
    expect(matchPerm([], "*")).toBe(false);
    expect(can(undefined, "api:def:read")).toBe(false);
    expect(matchPerm(["api:*"], "api:def:read")).toBe(true);
    expect(matchPerm(["api:*"], "api_test:def:read")).toBe(false);
    expect(matchPerm(["*:read"], "auth:password:self")).toBe(false);
    // READONLY 必须自带 -system:*：单看 "*:read" 这条后缀通配会顺手盖住
    // system:user:read / system:audit:read（R30 泄漏），拒绝项才是止血的地方。
    expect(can(ROLE_PATTERNS.READONLY, "system:user:read")).toBe(false);
    expect(can(ROLE_PATTERNS.READONLY, "system:audit:read")).toBe(false);
    expect(patternsForRole("READONLY", false)).toContain("-system:*");
    expect(patternsForRole("READONLY", true)).toEqual(["*"]);
    // 未知角色（自定义模板）在前端没有兜底表 → 空集合，只渲染只读外壳
    expect(patternsForRole("QA_JUNIOR", false)).toEqual([]);
  });
});

describe("patternsForProject：服务端下发的 my_perms 优先", () => {
  it("生效权限以服务端下发的 my_perms 为准（前端不许猜自定义角色）", () => {
    // 与后端真实词表同形（三段：域:资源:动作），自定义模板只会给出更窄的读位
    const proj = { my_role: "QA_JUNIOR", my_perms: ["api:def:read", "api:run:read", "-system:*"] };
    const p = patternsForProject(proj, false);
    expect(p).toEqual(proj.my_perms);
    expect(can(p, "api:def:read")).toBe(true);
    expect(can(p, "env:config:read")).toBe(false);   // 模板没给就是没有，不继承任何默认读
    expect(can(p, "system:audit:read")).toBe(false);  // 平台口一律拒绝
    // 系统管理员无视项目角色
    expect(patternsForProject(proj, true)).toEqual(["*"]);
    // 旧快照没有 my_perms → 退回内置表，不至于把所有按钮藏光
    expect(patternsForProject({ my_role: "PROJECT_ADMIN" }, false)).toContain("-system:*");
    expect(can(patternsForProject({ my_role: "PROJECT_ADMIN" }, false), "api:def:delete")).toBe(true);
    expect(patternsForProject(null, false)).toEqual([]);
  });
});

// ── 以下为补充分支（matchPerm 通配细分 / patternsForProject 优先级细分），
//    与上面 e2e 搬迁的四条互补：上面钉「角色模板的实战语义」，这里钉「通配规则本身」。──

describe("matchPerm 通配规则细分", () => {
  it("前缀通配 x:* 只命中同前缀子位", () => {
    expect(matchPerm(["api:*"], "api:def:create")).toBe(true);
    expect(matchPerm(["api:*"], "perf:case:read")).toBe(false);
  });
  it("后缀通配 *:read 只命中读位", () => {
    expect(matchPerm(["*:read"], "api:def:read")).toBe(true);
    expect(matchPerm(["*:read"], "api:def:create")).toBe(false);
  });
  it("精确位相等才命中", () => {
    expect(matchPerm(["api:def:create"], "api:def:create")).toBe(true);
    expect(matchPerm(["api:def:create"], "api:def:update")).toBe(false);
  });
  it("拒绝只挡它匹配的位，不挡其他", () => {
    expect(matchPerm(["*", "-*:delete"], "api:def:delete")).toBe(false);
    expect(matchPerm(["*", "-*:delete"], "api:def:create")).toBe(true);
  });
});

describe("patternsForProject 优先级细分", () => {
  it("服务端 my_perms 优先于内置角色表（自定义模板只给更窄读位）", () => {
    const proj = { my_role: "READONLY", my_perms: ["api:def:read"] };
    expect(patternsForProject(proj, false)).toEqual(["api:def:read"]);
  });
  it("my_perms 为空数组 = 无情报，回落内置角色表", () => {
    expect(patternsForProject({ my_role: "MEMBER", my_perms: [] }, false)).toEqual(ROLE_PATTERNS.MEMBER);
  });
  it("未知角色 = 空（无情报），不是只读", () => {
    expect(patternsForRole("GUEST", false)).toEqual([]);
  });
});