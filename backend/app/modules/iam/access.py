"""IAM 内部共用的小工具：工作空间级用户组能力（0130）。

只被 iam 内部（workspace_services / quota_services / group_services）import，避免这些
模块互相 import 造成循环。审计模块不 import 本文件（契约 1：audit 不 import iam），
它用 SQL 表名自行核对同一份 `system:workspace:audit:read`。
"""
from __future__ import annotations

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.iam.models import (
    WORKSPACE_ADMIN,
    WORKSPACE_GROUP_PERMS,
    UserGroup,
    UserGroupMember,
    WorkspaceMember,
)


async def workspace_role(db: AsyncSession, workspace_id: str, user_id: str) -> str | None:
    return (await db.execute(select(WorkspaceMember.role_code).where(
        WorkspaceMember.workspace_id == workspace_id,
        WorkspaceMember.user_id == user_id))).scalar_one_or_none()


async def workspace_group_caps(db: AsyncSession, workspace_id: str, user_id: str) -> set[str]:
    """该用户在本空间由 WORKSPACE 类型用户组获得的 cap 集合（白名单外的一律丢弃）。"""
    rows = (await db.execute(
        select(UserGroup.perms)
        .join(UserGroupMember, UserGroupMember.group_id == UserGroup.id)
        .where(UserGroup.type == "WORKSPACE", UserGroup.scope_id == workspace_id,
               UserGroupMember.user_id == user_id)
    )).scalars().all()
    out: set[str] = set()
    for perms in rows:
        for p in perms or []:
            if p in WORKSPACE_GROUP_PERMS:
                out.add(p)
    return out


async def workspace_caps(db: AsyncSession, ctx, workspace_id: str) -> set[str] | None:
    """系统管理员/空间管理员返回全部 cap；普通成员返回组 cap 并集；非成员返回 None。"""
    if ctx.is_system_admin:
        return set(WORKSPACE_GROUP_PERMS)
    role = await workspace_role(db, workspace_id, ctx.user_id)
    if role is None:
        return None
    caps = await workspace_group_caps(db, workspace_id, ctx.user_id)
    if role == WORKSPACE_ADMIN:
        caps |= set(WORKSPACE_GROUP_PERMS)
    return caps
