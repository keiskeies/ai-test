"""用户管理 + 自助改密 + 角色目录（1A §4.1；权限体系外的自助动作见 ledger R30）。"""
from __future__ import annotations

from pydantic import BaseModel
from sqlalchemy import select

from app.core.errors import ApiError, OkOut, Page, paginate
from app.core.security import hash_password, verify_password
from app.core.service import service
from app.modules.iam import schemas
from app.modules.iam.models import User


def _out(u: User) -> schemas.UserOut:
    return schemas.UserOut.model_validate(u)


async def _get_user(db, user_id: str) -> User:
    u = (await db.execute(select(User).where(User.id == user_id))).scalar_one_or_none()
    if u is None:
        raise ApiError("not_found", "用户不存在", 404, {"user_id": user_id})
    return u


@service(
    perm="system:user:read", effect="read", name="user_list",
    description="分页列出平台用户（仅系统管理员可见）",
    http={"method": "GET", "path": "/system/users", "tags": ["system"]},
    resident=False,
)
async def user_list(payload: schemas.UserListIn, ctx) -> BaseModel:
    ctx.require("system:user:read")
    assert ctx.db is not None
    stmt = select(User).order_by(User.id)
    page = await paginate(ctx.db, stmt, cursor_col=User.id, row_key=lambda r: r.id,
                          cursor=payload.cursor, size=payload.size)
    return Page(items=[_out(u) for u in page.items], next_cursor=page.next_cursor)


@service(
    perm="system:user:create", effect="write", name="user_create",
    description="创建平台用户（仅系统管理员；密码只存哈希）",
    http={"method": "POST", "path": "/system/users", "tags": ["system"], "status": 201},
    resident=False,
)
async def user_create(payload: schemas.UserCreateIn, ctx) -> schemas.UserOut:
    ctx.require("system:user:create")
    assert ctx.db is not None
    dup = (await ctx.db.execute(select(User).where(User.account == payload.account))).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "账号已存在", 409, {"account": payload.account})
    u = User(account=payload.account, name=payload.name, email=payload.email,
             password_hash=hash_password(payload.password),
             is_system_admin=payload.is_system_admin, status="active")
    ctx.db.add(u)
    await ctx.db.commit()
    return _out(u)


@service(
    perm="system:user:update", effect="write", name="user_update",
    description="修改用户资料或重置密码（仅系统管理员；审计不落密码）",
    http={"method": "PATCH", "path": "/system/users/{user_id}", "tags": ["system"]},
    resident=False,
)
async def user_update(payload: schemas.UserUpdateIn, ctx) -> schemas.UserOut:
    ctx.require("system:user:update")
    assert ctx.db is not None
    u = await _get_user(ctx.db, payload.user_id)
    if payload.name is not None:
        u.name = payload.name
    if payload.email is not None:
        u.email = payload.email
    if payload.password is not None:
        u.password_hash = hash_password(payload.password)
    await ctx.db.commit()
    return _out(u)


@service(
    perm="system:user:disable", effect="write", name="user_status",
    description="启用/禁用平台用户（禁用即刻生效：登录拒绝且旧 token 失效）",
    http={"method": "POST", "path": "/system/users/{user_id}/status", "tags": ["system"]},
    resident=False,
)
async def user_status(payload: schemas.UserStatusIn, ctx) -> schemas.UserOut:
    ctx.require("system:user:disable")
    assert ctx.db is not None
    if payload.user_id == ctx.user_id:
        raise ApiError("invalid_input", "不能禁用自己的账号", 400)
    u = await _get_user(ctx.db, payload.user_id)
    if payload.status == "disabled" and u.is_system_admin:
        # 最后一个可用系统管理员保护：禁用唯一的管理员 = 全平台失去管理入口
        others = (await ctx.db.execute(
            select(User.id).where(User.is_system_admin.is_(True), User.status == "active", User.id != u.id)
        )).scalars().all()
        if not others:
            raise ApiError("invalid_input", "这是最后一个可用的系统管理员", 400)
    u.status = payload.status
    await ctx.db.commit()
    return _out(u)


@service(
    perm="auth:password:self", effect="write", name="password_change_self",
    description="修改自己的登录密码（任何认证用户；需提供旧密码）",
    http={"method": "POST", "path": "/auth/password", "tags": ["auth"]},
    resident=False,  # R30：自助改密不进 agent 工具——会话被劫持时这是攻击面，零收益
)
async def password_change_self(payload: schemas.PasswordChangeIn, ctx) -> OkOut:
    ctx.require("auth:password:self")
    assert ctx.db is not None
    u = await _get_user(ctx.db, ctx.user_id)
    if not verify_password(payload.old_password, u.password_hash):
        raise ApiError("bad_credentials", "旧密码不正确", 403)
    u.password_hash = hash_password(payload.new_password)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="auth:self", effect="read", name="role_template_list",
    description="列出内置角色模板（成员管理下拉数据源；任何认证用户可见）",
    http={"method": "GET", "path": "/role-templates", "tags": ["iam"]},
    resident=False,
)
async def role_template_list(payload: schemas.RoleTemplateListIn, ctx) -> BaseModel:
    from app.modules.iam.roles import BUILTIN_ROLES

    items = [schemas.RoleTemplateOut(code=r["code"], name=r["name"], perms=list(r["perms"]))
             for r in BUILTIN_ROLES]
    return Page(items=items, next_cursor=None)


class RoleTemplateListIn(BaseModel):
    pass