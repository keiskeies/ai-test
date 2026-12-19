// 认证源（0116 / 0130）前端镜像：测试连接 / 测试登录两个出站探测端点。
// 后端 iam/auth_provider_services.py：POST /system/auth-providers/{provider_type}/test-connect
// 与 /test-login，权限同为 system:auth:update；配置可不落库地随请求传入（未保存覆盖），
// 敏感键可传明文或打码占位（服务端按「打码回显原样送回 = 未改」保留旧密文）。
// 出站失败转成可读结果（ok=false + message），不抛 500、不回显口令。
import { post } from "./client";

/** 测试连接回执（LDAP 仅 TCP 连通性；CAS/OIDC/OAuth2 探测 HTTP）。 */
export interface AuthProviderTestConnectOut {
  ok: boolean;
  provider_type: string;
  target?: string;
  status?: number;
  message: string;
}

/** 测试登录回执（一期适配器为占位实现，authenticate 恒 None ⇒ ok=false 且 user=null）。 */
export interface AuthProviderTestLoginOut {
  ok: boolean;
  provider_type: string;
  user: { external_id: string; name: string; email: string | null } | null;
  message: string;
}

export const authProviderApi = {
  /** 只覆盖本次传入的字段，其余取已存配置；结果不落库。 */
  testConnect: (providerType: string, config: Record<string, unknown>) =>
    post<AuthProviderTestConnectOut>(
      "/system/auth-providers/" + encodeURIComponent(providerType) + "/test-connect",
      { provider_type: providerType, config }, { silent: true }),
  testLogin: (providerType: string, account: string, password: string,
    config: Record<string, unknown>) =>
    post<AuthProviderTestLoginOut>(
      "/system/auth-providers/" + encodeURIComponent(providerType) + "/test-login",
      { provider_type: providerType, account, password, config }, { silent: true }),
};
