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

// 角色 → 权限模式串（与后端 iam/roles.py 模板一致；后端若调整，改这里必须同步改测试）
export const ROLE_PATTERNS: Record<string, string[]> = {
  SYSTEM_ADMIN: ["*"],
  PROJECT_ADMIN: ["*", "-system:*"],
  MEMBER: ["*", "-*:delete", "-*:manage", "-system:*"],
  READONLY: ["*:read"],
};

export function can(patterns: string[] | undefined, perm: string): boolean {
  if (!patterns || patterns.length === 0) return false;
  return matchPerm(patterns, perm);
}

export function patternsForRole(role: string | undefined, isSystemAdmin: boolean | undefined): string[] {
  if (isSystemAdmin) return ROLE_PATTERNS.SYSTEM_ADMIN;
  return ROLE_PATTERNS[role ?? ""] ?? [];
}
