"""项目 / 成员 / 角色服务 + 数据权限（§4.1、§10-2）。

约定：
- 非成员访问项目内资源 → 403 forbidden，且与"项目不存在"响应体完全一致（不泄露存在性）。
- 系统管理员可见全部项目（my_role=SYSTEM_ADMIN）。
"""
from __future__ import annotations

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError, Page, paginate
from app.modules.iam import schemas
from app.modules.iam.models import Project, ProjectMember, RoleTemplate, User
from app.modules.iam.roles import BUILTIN_ROLES, match_perm, role_by_code

FORBIDDEN_BODY = {"code": "forbidden", "message": "无此项目权限", "details": {}}


def forbidden() -> ApiError:
    return ApiError("forbidden", "无此项目权限", 403)


async def list_roles(db: AsyncSession) -> list[schemas.RoleOut]:
    rows = (await db.execute(select(RoleTemplate))).scalars().all()
    if not rows:
        return [schemas.RoleOut(code=r["code"], name=r["name"], perms=list(r["perms"])) for r in BUILTIN_ROLES]
    return [schemas.RoleOut.model_validate(r) for r in rows]


async def perms_for(db: AsyncSession, user: User, project_id: str | None) -> set[str]:
    """解析用户在某项目（None=系统级）下的权限点 pattern 集合。"""
    if user.is_system_admin:
        return {"*"}
    if project_id is None:
        return set()
    m = (
        await db.execute(select(ProjectMember).where(ProjectMember.project_id == project_id, ProjectMember.user_id == user.id))
    ).scalar_one_or_none()
    if m is None:
        return set()
    role = (await db.execute(select(RoleTemplate).where(RoleTemplate.code == m.role_code))).scalar_one_or_none()
    perms = role.perms if role else (role_by_code(m.role_code) or {}).get("perms", [])
    return set(perms or [])


def require_perm(patterns: set[str], perm: str) -> None:
    if not match_perm(patterns, perm):
        raise ApiError("insufficient_permission", "缺少权限：" + perm, 403)


async def ensure_member(db: AsyncSession, user: User, project_id: str) -> tuple[Project, str | None, set[str]]:
    """项目可见性=成员制；返回 (project, role_code, perms)。非成员/不存在 → 同一 403。"""
    proj = (await db.execute(select(Project).where(Project.id == project_id))).scalar_one_or_none()
    if proj is None:
        raise forbidden()
    if user.is_system_admin:
        return proj, "SYSTEM_ADMIN", {"*"}
    m = (
        await db.execute(select(ProjectMember).where(ProjectMember.project_id == project_id, ProjectMember.user_id == user.id))
    ).scalar_one_or_none()
    if m is None:
        raise forbidden()
    perms = await perms_for(db, user, project_id)
    return proj, m.role_code, perms


async def create_project(db: AsyncSession, user: User, payload: schemas.ProjectIn) -> schemas.ProjectOut:
    dup = (await db.execute(select(Project).where(Project.name == payload.name))).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "项目名称已存在", 409, {"name": payload.name})
    proj = Project(name=payload.name, description=payload.description, created_by=user.id)
    db.add(proj)
    await db.flush()
    db.add(ProjectMember(project_id=proj.id, user_id=user.id, role_code="PROJECT_ADMIN"))
    await db.commit()
    return schemas.ProjectOut(id=proj.id, name=proj.name, description=proj.description, status=proj.status,
                              my_role="PROJECT_ADMIN")


async def list_projects(db: AsyncSession, user: User, *, cursor: str | None, size: int) -> Page[schemas.ProjectOut]:
    if user.is_system_admin:
        stmt = select(Project.id, Project.name, Project.description, Project.status).order_by(Project.id)
    else:
        stmt = (
            select(Project.id, Project.name, Project.description, Project.status)
            .join(ProjectMember, ProjectMember.project_id == Project.id)
            .where(ProjectMember.user_id == user.id)
            .order_by(Project.id)
        )
    page = await paginate(db, stmt, cursor_col=Project.id, row_key=lambda r: r[0], cursor=cursor, size=size)
    out: list[schemas.ProjectOut] = []
    for rid, name, desc, status in page.items:
        role = "SYSTEM_ADMIN" if user.is_system_admin else None
        if role is None:
            m = (
                await db.execute(
                    select(ProjectMember.role_code).where(ProjectMember.project_id == rid, ProjectMember.user_id == user.id)
                )
            ).scalar_one_or_none()
            role = m
        out.append(schemas.ProjectOut(id=rid, name=name, description=desc, status=status, my_role=role))
    return Page(items=out, next_cursor=page.next_cursor)


async def get_project(db: AsyncSession, user: User, project_id: str) -> schemas.ProjectOut:
    proj, role, _ = await ensure_member(db, user, project_id)
    return schemas.ProjectOut(id=proj.id, name=proj.name, description=proj.description, status=proj.status, my_role=role)


async def update_project(db: AsyncSession, user: User, project_id: str, payload: schemas.ProjectUpdateIn) -> schemas.ProjectOut:
    proj, _, perms = await ensure_member(db, user, project_id)
    require_perm(perms, "project:update")
    if payload.name is not None:
        proj.name = payload.name
    if payload.description is not None:
        proj.description = payload.description
    await db.commit()
    return schemas.ProjectOut(id=proj.id, name=proj.name, description=proj.description, status=proj.status,
                              my_role=role_of(perms))


def role_of(perms: set[str]) -> str | None:
    return "PROJECT_ADMIN" if "*" in perms else None


async def list_members(db: AsyncSession, user: User, project_id: str) -> list[schemas.MemberOut]:
    await ensure_member(db, user, project_id)
    rows = (
        await db.execute(
            select(ProjectMember, User.account, User.name)
            .join(User, User.id == ProjectMember.user_id)
            .where(ProjectMember.project_id == project_id)
        )
    ).all()
    return [
        schemas.MemberOut(id=m.id, project_id=m.project_id, user_id=m.user_id, role_code=m.role_code, account=acc, name=nm)
        for m, acc, nm in rows
    ]


async def set_member(db: AsyncSession, user: User, project_id: str, member_user_id: str,
                     payload: schemas.MemberIn) -> schemas.MemberOut:
    _, _, perms = await ensure_member(db, user, project_id)
    require_perm(perms, "project:member:manage")
    if role_by_code(payload.role_code) is None:
        rows = (await db.execute(select(RoleTemplate.code))).scalars().all()
        if payload.role_code not in set(rows):
            raise ApiError("not_found", "角色不存在", 404, {"role_code": payload.role_code})
    target = (await db.execute(select(User).where(User.id == member_user_id))).scalar_one_or_none()
    if target is None:
        raise ApiError("not_found", "用户不存在", 404, {"user_id": member_user_id})
    m = (
        await db.execute(
            select(ProjectMember).where(ProjectMember.project_id == project_id, ProjectMember.user_id == member_user_id)
        )
    ).scalar_one_or_none()
    if m is None:
        m = ProjectMember(project_id=project_id, user_id=member_user_id, role_code=payload.role_code)
        db.add(m)
    else:
        m.role_code = payload.role_code
    await db.commit()
    return schemas.MemberOut(id=m.id, project_id=m.project_id, user_id=m.user_id, role_code=m.role_code,
                             account=target.account, name=target.name)


async def remove_member(db: AsyncSession, user: User, project_id: str, member_user_id: str) -> None:
    """移除成员需要 project:member:manage；本人退出项目不受限。"""
    _, _, perms = await ensure_member(db, user, project_id)
    if user.id != member_user_id:
        require_perm(perms, "project:member:manage")
    m = (
        await db.execute(
            select(ProjectMember).where(ProjectMember.project_id == project_id, ProjectMember.user_id == member_user_id)
        )
    ).scalar_one_or_none()
    if m is None:
        raise ApiError("not_found", "该用户不是项目成员", 404)
    await db.delete(m)
    await db.commit()


async def perms_for_user(db: AsyncSession, user_id: str, is_admin: bool, project_id: str) -> set[str] | None:
    """perms resolver 实现：不可见（不存在/非成员）→ None。"""
    if is_admin:
        return {"*"}
    proj = (await db.execute(select(Project.id).where(Project.id == project_id))).scalar_one_or_none()
    if proj is None:
        return None
    m = (
        await db.execute(select(ProjectMember).where(ProjectMember.project_id == project_id, ProjectMember.user_id == user_id))
    ).scalar_one_or_none()
    if m is None:
        return None
    role = (await db.execute(select(RoleTemplate).where(RoleTemplate.code == m.role_code))).scalar_one_or_none()
    perms = role.perms if role else (role_by_code(m.role_code) or {}).get("perms", [])
    return set(perms or [])
