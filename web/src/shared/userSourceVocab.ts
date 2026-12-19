// 用户来源词表（D691，缺口 S5：0116 认证源四列之一的展示面）。
//
// 为什么单独一个文件：source 词表必须与后端 iam/models.py:134 的注释词表
// （local/ldap/cas/oidc/oauth2 = 认证提供者注册表键 + local）**逐字相等**。
// 后端 AUTH_PROVIDER_REGISTRY（auth_providers.py:66）一期只注册 ldap/cas/oidc/oauth2
// 四个适配器骨架，local 是存量行回填值——五个键都是真实可能落库的值，不裁 reserved。
// 未知值落各页徽标既有降级（label=原文，不编友好标签，口径同 runVocab STATUSES）。
import type { TagProps } from "antd";

export interface SourceMeta { label: string; color: TagProps["color"] }

/** 用户来源：local=本地账号，其余四个=对应认证源（二期接真平台时写入）。 */
export const USER_SOURCES: Record<string, SourceMeta> = {
  local: { label: "本地", color: "default" },
  ldap: { label: "LDAP", color: "geekblue" },
  cas: { label: "CAS", color: "cyan" },
  oidc: { label: "OIDC", color: "purple" },
  oauth2: { label: "OAuth2", color: "gold" },
};

/** 查不到就原样出码（词表纪律：不编中文）。 */
export function sourceMeta(v: string | null | undefined): SourceMeta {
  return USER_SOURCES[v ?? ""] ?? { label: v ?? "—", color: "default" };
}