"""OAuth2 认证提供者（0116，缺口 G24，设计 §4.3）——一期 stub。

MS 参照（只读）：MS 社区版 SSO 留位 OAuth2。OAuth2 是「重定向到授权方 → 带 code 回来 →
换 access_token」的流，不是一问一答的口令认证。一期只落配置形状，authenticate() stub
返回 None。
"""
from __future__ import annotations

from typing import Any

from app.modules.iam.auth_providers import AuthProviderAdapter, AuthResult, register_provider


@register_provider
class Oauth2Adapter(AuthProviderAdapter):
    """OAuth2 认证提供者（一期 stub：零外呼）。

    config 形状：
    - authorize_url / token_url：授权与取 token 端点
    - client_id / client_secret：本系统的客户端凭据（secret 敏感，服务层 Fernet 加密）
    - redirect_uri：本系统回调地址
    """

    name = "oauth2"

    async def authenticate(self, account: str, password: str) -> AuthResult | None:
        """一期 stub：OAuth2 是授权码流，没有同步口令认证路径，恒返回 None。

        二期接真平台时走 authorize + token 换 access_token，不是这里的一问一答。
        """
        return None

    async def validate_config(self) -> bool:
        """一期 stub：authorize_url + client_id 存在即视为形状完整。"""
        return bool(self.config.get("authorize_url")) and bool(self.config.get("client_id"))

    async def sync_users(self) -> list[dict[str, Any]]:
        """一期 stub：OAuth2 不提供用户清单同步，恒返回 []。"""
        return []