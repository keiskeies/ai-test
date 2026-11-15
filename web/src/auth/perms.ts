// 前端权限渲染（§10.1）：与后端 app/core/permissions.py match_perm 逐语义对齐。
// 仅用于按钮/菜单显隐——真正的门禁永远在后端；这里做少了是体验问题，做多了也不会越权。

function matchOne(pattern: string, perm: string): boolean {
  if (pattern === "*") return true;
  if (pattern.endsWith(":*")) return perm.startsWith(pattern.slice(0, -1));
  if (pattern.startsWith("*:")) return perm.endsWith(pattern.slice(1));
  return pattern === perm;
}

export function matchPerm(patterns: string[], perm: string): boolean {
  for (const p of patterns) {
    if (p.startsWith("-") && matchOne(p.slice(1), perm)) return false; // 显式拒绝优先
  }
  return patterns.some((p) => !p.startsWith("-") && matchOne(p, perm));
}

// 内置角色的兜底表：仅在服务端没随项目下发 my_perms 时用（例如 localStorage 里存的是
// 升级前的旧快照）。正常路径见 patternsForProject —— 角色模板可编辑，前端不许猜。
// READONLY 的 `-system:*` 是 R30 第二半：`*:read` 后缀通配会顺手盖住 system:user:read，
// 与后端 iam/project_services.PLATFORM_DENY 保持同一条拒绝。
export const ROLE_PATTERNS: Record<string, string[]> = {
  SYSTEM_ADMIN: ["*"],
  PROJECT_ADMIN: ["*", "-system:*"],
  MEMBER: ["*", "-*:delete", "-*:manage", "-system:*"],
  READONLY: ["*:read", "-system:*"],
};

export function can(patterns: string[] | undefined, perm: string): boolean {
  if (!patterns || patterns.length === 0) return false;
  return matchPerm(patterns, perm);
}

export function patternsForRole(role: string | undefined, isSystemAdmin: boolean | undefined): string[] {
  if (isSystemAdmin) return ROLE_PATTERNS.SYSTEM_ADMIN;
  return ROLE_PATTERNS[role ?? ""] ?? [];
}

/** 当前项目的生效权限模式：服务端 my_perms 优先，前端内置表只兜底。 */
export function patternsForProject(
  project: { my_role?: string | null; my_perms?: string[] | null } | null,
  isSystemAdmin: boolean | undefined,
): string[] {
  if (isSystemAdmin) return ROLE_PATTERNS.SYSTEM_ADMIN;
  if (project?.my_perms && project.my_perms.length > 0) return project.my_perms;
  return ROLE_PATTERNS[project?.my_role ?? ""] ?? [];
}
