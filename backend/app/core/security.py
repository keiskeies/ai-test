"""安全底座：bcrypt 口令、JWT、Fernet 密钥加密、当前用户依赖。"""
from __future__ import annotations

import base64
import hashlib
import uuid
from typing import Annotated

import bcrypt
import jwt
from cryptography.fernet import Fernet, InvalidToken
from fastapi import Depends, Request
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import get_settings
from app.core.db import get_db
from app.core.errors import ApiError

_BEARER = HTTPBearer(auto_error=False)


def hash_password(plain: str) -> str:
    return bcrypt.hashpw(plain.encode("utf-8"), bcrypt.gensalt()).decode("ascii")


def verify_password(plain: str, hashed: str) -> bool:
    try:
        return bcrypt.checkpw(plain.encode("utf-8"), hashed.encode("ascii"))
    except ValueError:
        return False


def create_access_token(user_id: str) -> str:
    s = get_settings()
    import datetime as dt

    now = dt.datetime.now(dt.timezone.utc)
    payload = {
        "sub": str(user_id),
        "iat": int(now.timestamp()),
        "exp": int((now + dt.timedelta(hours=s.jwt_ttl_hours)).timestamp()),
    }
    return jwt.encode(payload, s.secret_key, algorithm="HS256")


def decode_access_token(token: str) -> uuid.UUID:
    s = get_settings()
    try:
        payload = jwt.decode(token, s.secret_key, algorithms=["HS256"])
    except jwt.PyJWTError as e:
        raise ApiError("unauthorized", "登录状态无效或已过期", 401) from e
    try:
        return uuid.UUID(payload["sub"])
    except (KeyError, ValueError, TypeError) as e:
        raise ApiError("unauthorized", "登录状态无效或已过期", 401) from e


def _fernet() -> Fernet:
    s = get_settings()
    if s.fernet_key:
        return Fernet(s.fernet_key.encode("ascii"))
    # 开发便捷：由 secret_key 派生稳定密钥（生产请显式注入 TP_FERNET_KEY）
    digest = hashlib.sha256(s.secret_key.encode("utf-8")).digest()
    return Fernet(base64.urlsafe_b64encode(digest))


def enc_key(plain: str) -> str:
    return _fernet().encrypt(plain.encode("utf-8")).decode("ascii")


def dec_key(token: str) -> str:
    try:
        return _fernet().decrypt(token.encode("ascii")).decode("utf-8")
    except InvalidToken as e:
        raise ApiError("internal", "密钥解密失败（主密钥是否变更？）", 500) from e


def mask_key(plain: str) -> str:
    """回显打码：仅露末 4 位。"""
    if not plain:
        return ""
    return "****" + plain[-4:] if len(plain) > 4 else "****"


async def get_current_user(
    creds: Annotated[HTTPAuthorizationCredentials | None, Depends(_BEARER)],
    db: Annotated[AsyncSession, Depends(get_db)],
):
    """当前登录用户；失败一律 401 unauthorized（Review Focus 1）。"""
    if creds is None or not creds.credentials:
        raise ApiError("unauthorized", "需要登录", 401)
    from sqlalchemy import select

    from app.modules.iam.models import User

    user_id = decode_access_token(creds.credentials)
    user = (await db.execute(select(User).where(User.id == str(user_id)))).scalar_one_or_none()
    if user is None or user.status != "active":
        raise ApiError("unauthorized", "登录状态无效或已过期", 401)
    return user


CurrentUser = Annotated["User", Depends(get_current_user)]  # type: ignore[name-defined]
DbDep = Annotated[AsyncSession, Depends(get_db)]


def client_ip(request: Request) -> str:
    fwd = request.headers.get("x-forwarded-for")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else ""
