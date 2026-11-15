// 权限模式串单测：钉死与后端 match_perm 同语义（拒绝优先 / 三段通配 / 角色模板）。
import { test, expect } from "@playwright/test";
import { can, matchPerm, patternsForRole, ROLE_PATTERNS } from "../src/auth/perms";

test("拒绝优先：MEMBER 有 * 但无删除/管理", () => {
  const m = ROLE_PATTERNS.MEMBER;
  expect(can(m, "api:def:create")).toBe(true);
  expect(can(m, "api:def:read")).toBe(true);
  expect(can(m, "api:def:delete")).toBe(false);
  expect(can(m, "api:module:delete")).toBe(false);
  expect(can(m, "system:user:create")).toBe(false);
  expect(can(m, "api:def:manage")).toBe(false);
});

test("只读只见读；项目管理员可管不可碰系统", () => {
  expect(can(ROLE_PATTERNS.READONLY, "api:def:read")).toBe(true);
  expect(can(ROLE_PATTERNS.READONLY, "api:def:create")).toBe(false);
  expect(can(ROLE_PATTERNS.PROJECT_ADMIN, "api:def:delete")).toBe(true);
  expect(can(ROLE_PATTERNS.PROJECT_ADMIN, "system:user:create")).toBe(false);
  expect(can(ROLE_PATTERNS.SYSTEM_ADMIN, "system:user:create")).toBe(true);
});

test("matchPerm 边界：空集合全拒；前缀/后缀通配；无权限位默认拒", () => {
  expect(matchPerm([], "*")).toBe(false);
  expect(can(undefined, "api:def:read")).toBe(false);
  expect(matchPerm(["api:*"], "api:def:read")).toBe(true);
  expect(matchPerm(["api:*"], "api_test:def:read")).toBe(false);
  expect(matchPerm(["*:read"], "auth:password:self")).toBe(false);
  expect(patternsForRole("READONLY", false)).toEqual(["*:read"]);
  expect(patternsForRole("READONLY", true)).toEqual(["*"]);
});
