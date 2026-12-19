"""用户组与权限模型（0130，对齐 MS Group/UserGroup/GroupPermission）。

三类用户组（SYSTEM / WORKSPACE / PROJECT）共表 `user_group` + `user_group_member`：
- **SYSTEM**：平台级权限位组，scope_id 为空；仅系统管理员可管；成员无需其他归属。
  权限位当前只做登记与权限树数据源（平台 perms 解析器由 core/service.py 收口，
  接入方案见交付报告 NEEDS SHARED）。
- **WORKSPACE**：空间治理权限组，scope_id=workspace_id；只可承载 WORKSPACE_GROUP_PERMS；
  成员必须先是该工作空间成员；由系统管理员/空间管理员/持 member:manage cap 者管理。
- **PROJECT**：项目权限组，scope_id=project_id；承载具体项目权限位（禁止 system:/auth: 前缀）；
  成员必须先是项目成员；能力并入 project_services.perms_for（角色位 ∪ 组位，仍套 -system:*）。
  项目组的读写门走项目作用域（`project_id` 顶层 + ensure_project_access + ctx.require），
  与既有自定义角色同口径；统一管理口（/system/user-groups*）按组的 type/scope 现场授权。

所有接口 `tool=False`（权限治理面不进 agent 工具面）；读口用 GET/动态位，写口用 POST。
"""
from __future__ import annotations

import re
from datetime import UTC, datetime

from sqlalchemy import delete as sa_delete
from sqlalchemy import func, select

from app.core.errors import ApiError
from app.core.registry import REGISTRY
from app.core.service import ensure_project_access, service
from app.modules.iam import group_schemas as schemas
from app.modules.iam.access import workspace_caps, workspace_role
from app.modules.iam.models import (
    GROUP_TYPES,
    PROJECT_GROUP_DENY_PREFIXES,
    WORKSPACE_ADMIN,
    WORKSPACE_GROUP_PERMS,
    Project,
    ProjectMember,
    User,
    UserGroup,
    UserGroupMember,
    Workspace,
)
from app.modules.iam.roles import match_perm
from app.modules.iam import project_services

# 权限位形状：2–4 段小写 snake（与 test_d337_perm_key_parity.PERM_SHAPE 同口径）。
_PERM_RE = re.compile(r"^[a-z][a-z0-9_]*(:[a-z][a-z0-9_]*){1,3}$")

_CAP_LABELS: dict[str, str] = {
    "system:workspace:read": "查看工作空间",
    "system:workspace:update": "编辑工作空间与项目归属",
    "system:workspace:member:manage": "管理工作空间成员与用户组",
    "system:workspace:quota:manage": "管理工作空间与项目配额",
    "system:workspace:audit:read": "查看工作空间操作日志",
    "project:user_group:read": "查看项目用户组",
    "project:user_group:manage": "管理项目用户组与权限",
}


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


def _forbidden(msg: str = "无权管理该用户组") -> ApiError:
    return ApiError("forbidden", msg, 403)


def _member_count_expr():
    return (
        select(func.count(UserGroupMember.id))
        .where(UserGroupMember.group_id == UserGroup.id)
        .correlate(UserGroup).scalar_subquery()
    )


def _group_out(g: UserGroup, member_count: int) -> dict:
    return schemas.GroupOut(
        id=g.id, name=g.name, description=g.description, type=g.type,
        scope_id=g.scope_id, is_global=bool(g.is_global), perms=list(g.perms or []),
        member_count=member_count, created_by=g.created_by,
        created_at=_iso(g.created_at), updated_at=_iso(g.updated_at),
    ).model_dump()


async def _group(db, group_id: str) -> UserGroup:
    row = (await db.execute(select(UserGroup).where(UserGroup.id == group_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "用户组不存在", 404, {"group_id": group_id})
    return row


def _validate_perms(group_type: str, perms: list[str]) -> list[str]:
    out: list[str] = []
    for p in perms:
        if not isinstance(p, str) or not _PERM_RE.match(p):
            raise ApiError("invalid_input", "权限位格式不合法：" + str(p), 422, {"perms": perms})
        if group_type == "WORKSPACE" and p not in WORKSPACE_GROUP_PERMS:
            raise ApiError(
                "invalid_input",
                "工作空间用户组只允许这些权限位：" + "、".join(WORKSPACE_GROUP_PERMS), 422,
                {"perms": perms, "allowed": list(WORKSPACE_GROUP_PERMS)})
        if group_type == "PROJECT" and p.startswith(PROJECT_GROUP_DENY_PREFIXES):
            raise ApiError(
                "invalid_input", "项目用户组不允许授予平台权限位：" + p, 422, {"perms": perms})
        if p not in out:
            out.append(p)
    return out


async def _scope_project(db, project_id: str) -> Project:
    proj = (await db.execute(select(Project).where(
        Project.id == project_id, Project.deleted_at.is_(None)))).scalar_one_or_none()
    if proj is None:
        raise ApiError("not_found", "项目不存在", 404, {"project_id": project_id})
    return proj


async def _scope_workspace(db, workspace_id: str) -> Workspace:
    ws = (await db.execute(select(Workspace).where(
        Workspace.id == workspace_id))).scalar_one_or_none()
    if ws is None:
        raise ApiError("not_found", "工作空间不存在", 404, {"workspace_id": workspace_id})
    return ws


async def _project_user_perms(db, ctx, project_id: str) -> set[str]:
    from app.modules.iam.models import User as _User

    if ctx.is_system_admin:
        return {"*"}
    u = await db.get(_User, ctx.user_id)
    if u is None:
        return set()
    return await project_services.perms_for(db, u, project_id)


async def _require_group_read(db, ctx, g: UserGroup) -> None:
    if ctx.is_system_admin:
        return
    if g.type == "SYSTEM":
        raise _forbidden("系统用户组仅系统管理员可见")
    if g.type == "WORKSPACE":
        if await workspace_role(db, g.scope_id or "", ctx.user_id) is None:
            raise _forbidden("无此工作空间权限")
        return
    if g.type == "PROJECT":
        member = (await db.execute(select(ProjectMember.id).where(
            ProjectMember.project_id == g.scope_id,
            ProjectMember.user_id == ctx.user_id))).scalar_one_or_none()
        if member is None:
            raise _forbidden()
        return
    raise _forbidden()


async def _require_group_write(db, ctx, g: UserGroup) -> None:
    if ctx.is_system_admin:
        return
    if g.type == "SYSTEM":
        raise _forbidden("系统用户组仅系统管理员可管理")
    if g.type == "WORKSPACE":
        role = await workspace_role(db, g.scope_id or "", ctx.user_id)
        caps = await workspace_caps(db, ctx, g.scope_id or "") or set()
        if role == WORKSPACE_ADMIN or "system:workspace:member:manage" in caps:
            return
        raise _forbidden("无此工作空间权限")
    if g.type == "PROJECT":
        perms = await _project_user_perms(db, ctx, g.scope_id or "")
        if not match_perm(perms, "project:user_group:manage"):
            raise _forbidden()
        return
    raise _forbidden()


async def _require_scope_write(db, ctx, group_type: str, scope_id: str | None) -> None:
    if group_type == "SYSTEM":
        if not ctx.is_system_admin:
            raise _forbidden("系统用户组仅系统管理员可管理")
        return
    if group_type == "WORKSPACE":
        await _scope_workspace(db, scope_id or "")
        if ctx.is_system_admin:
            return
        role = await workspace_role(db, scope_id or "", ctx.user_id)
        caps = await workspace_caps(db, ctx, scope_id or "") or set()
        if role == WORKSPACE_ADMIN or "system:workspace:member:manage" in caps:
            return
        raise _forbidden("无此工作空间权限")
    if group_type == "PROJECT":
        await _scope_project(db, scope_id or "")
        perms = await _project_user_perms(db, ctx, scope_id or "")
        if not match_perm(perms, "project:user_group:manage"):
            raise _forbidden()
        return
    raise ApiError("invalid_input", "未知的用户组类型", 422, {"type": group_type})


async def _name_taken(db, group_type: str, scope_id: str | None, name: str,
                      exclude: str | None = None) -> bool:
    stmt = select(UserGroup.id).where(UserGroup.type == group_type, UserGroup.name == name)
    stmt = stmt.where(UserGroup.scope_id.is_(None) if scope_id is None
                      else UserGroup.scope_id == scope_id)
    if exclude:
        stmt = stmt.where(UserGroup.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


async def _member(db, group_id: str, user_id: str) -> UserGroupMember | None:
    return (await db.execute(select(UserGroupMember).where(
        UserGroupMember.group_id == group_id,
        UserGroupMember.user_id == user_id))).scalar_one_or_none()


async def _require_in_scope(db, g: UserGroup, target: User) -> None:
    """组成员必须先是组作用域的成员（SYSTEM 组除外）——组不是第二套成员制。"""
    if g.type == "WORKSPACE":
        if await workspace_role(db, g.scope_id or "", target.id) is None:
            raise ApiError("not_workspace_member", "请先把该用户加入工作空间，再放入用户组",
                           409, {"account": target.account})
    elif g.type == "PROJECT":
        m = (await db.execute(select(ProjectMember.id).where(
            ProjectMember.project_id == g.scope_id,
            ProjectMember.user_id == target.id))).scalar_one_or_none()
        if m is None:
            raise ApiError("not_project_member", "请先把该用户加入项目，再放入用户组",
                           409, {"account": target.account})


def _member_out(m: UserGroupMember, u: User) -> dict:
    return schemas.GroupMemberOut(
        id=m.id, group_id=m.group_id, user_id=m.user_id, account=u.account, name=u.name,
        email=u.email, phone=u.phone, source_id=m.source_id,
        created_at=_iso(m.created_at)).model_dump()


# ══════════ 统一用户组管理口（SYSTEM / WORKSPACE / PROJECT 都走这里）══════════
@service(
    perm="system:user_group:read", effect="read", name="user_group_list",
    description="用户组列表（按类型/作用域筛；系统管理员全见，其他人须给出自己有权的作用域）",
    http={"method": "GET", "path": "/system/user-groups", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def user_group_list(payload: schemas.GroupListIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    if not ctx.is_system_admin:
        if not payload.group_type or not payload.scope_id or payload.group_type == "SYSTEM":
            raise _forbidden("非系统管理员必须指定可访问的工作空间或项目作用域")
        if payload.group_type == "WORKSPACE":
            if await workspace_role(db, payload.scope_id, ctx.user_id) is None:
                raise _forbidden("无此工作空间权限")
        elif payload.group_type == "PROJECT":
            m = (await db.execute(select(ProjectMember.id).where(
                ProjectMember.project_id == payload.scope_id,
                ProjectMember.user_id == ctx.user_id))).scalar_one_or_none()
            if m is None:
                raise _forbidden()
    cnt = _member_count_expr()
    stmt = select(UserGroup, cnt)
    if payload.group_type:
        stmt = stmt.where(UserGroup.type == payload.group_type)
    if payload.scope_id:
        stmt = stmt.where(UserGroup.scope_id == payload.scope_id)
    if payload.q.strip():
        stmt = stmt.where(UserGroup.name.contains(payload.q.strip(), autoescape=True))
    rows = (await db.execute(
        stmt.order_by(UserGroup.created_at.desc(), UserGroup.id.desc()))).all()
    return schemas.GroupListOut(items=[schemas.GroupOut(
        id=g.id, name=g.name, description=g.description, type=g.type,
        scope_id=g.scope_id, is_global=bool(g.is_global), perms=list(g.perms or []),
        member_count=int(n), created_by=g.created_by,
        created_at=_iso(g.created_at), updated_at=_iso(g.updated_at),
    ) for g, n in rows]).model_dump()


@service(
    perm="system:user_group:read", effect="read", name="user_group_get",
    description="用户组详情（按组作用域授权）",
    http={"method": "GET", "path": "/system/user-groups/detail", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def user_group_get(payload: schemas.GroupGetIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    g = await _group(db, payload.group_id)
    await _require_group_read(db, ctx, g)
    n = (await db.execute(select(func.count(UserGroupMember.id)).where(
        UserGroupMember.group_id == g.id))).scalar_one()
    return _group_out(g, int(n))


@service(
    perm="system:user_group:manage", effect="write", name="user_group_create",
    description="新建用户组（SYSTEM/WORKSPACE/PROJECT；权限位按组类型白名单校验）",
    http={"method": "POST", "path": "/system/user-groups", "tags": ["system"], "status": 201},
    tool=False, dynamic_perm=True,
)
async def user_group_create(payload: schemas.GroupCreateIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    if payload.type not in GROUP_TYPES:
        raise ApiError("invalid_input", "未知的用户组类型", 422, {"type": payload.type})
    scope_id = None if payload.type == "SYSTEM" else payload.scope_id
    if payload.type != "SYSTEM" and not scope_id:
        raise ApiError("invalid_input", "该类型用户组必须指定 scope_id", 422, {"type": payload.type})
    await _require_scope_write(db, ctx, payload.type, scope_id)
    perms = _validate_perms(payload.type, payload.perms)
    if await _name_taken(db, payload.type, scope_id, payload.name):
        raise ApiError("conflict", "同作用域下用户组名称已存在", 409, {"name": payload.name})
    g = UserGroup(name=payload.name, description=payload.description, type=payload.type,
                  scope_id=scope_id, is_global=bool(payload.is_global), perms=perms,
                  created_by=ctx.user_id)
    db.add(g)
    await db.commit()
    return _group_out(g, 0)


@service(
    perm="system:user_group:manage", effect="write", name="user_group_update",
    description="修改用户组（名称/说明/权限位/全局标记；全局标记只影响能否删除）",
    http={"method": "POST", "path": "/system/user-groups/update", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def user_group_update(payload: schemas.GroupUpdateIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    g = await _group(db, payload.group_id)
    await _require_group_write(db, ctx, g)
    if payload.name is not None and payload.name != g.name:
        if await _name_taken(db, g.type, g.scope_id, payload.name, exclude=g.id):
            raise ApiError("conflict", "同作用域下用户组名称已存在", 409, {"name": payload.name})
        g.name = payload.name
    if payload.description is not None:
        g.description = payload.description
    if payload.perms is not None:
        g.perms = _validate_perms(g.type, payload.perms)
    if payload.is_global is not None:
        g.is_global = bool(payload.is_global)
    await db.commit()
    n = (await db.execute(select(func.count(UserGroupMember.id)).where(
        UserGroupMember.group_id == g.id))).scalar_one()
    return _group_out(g, int(n))


@service(
    perm="system:user_group:manage", effect="destructive", name="user_group_delete",
    description="删除用户组（全局受保护组不可删；组成员关系随组清理）",
    http={"method": "POST", "path": "/system/user-groups/delete", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def user_group_delete(payload: schemas.GroupDeleteIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    g = await _group(db, payload.group_id)
    await _require_group_write(db, ctx, g)
    if bool(g.is_global):
        raise ApiError("group_global_protected", "全局用户组受保护，不可删除", 409,
                       {"group_id": g.id})
    await db.execute(sa_delete(UserGroupMember).where(UserGroupMember.group_id == g.id))
    await db.delete(g)
    await db.commit()
    return {"ok": True}


@service(
    perm="system:user_group:read", effect="read", name="user_group_member_list",
    description="用户组成员列表（按组作用域授权）",
    http={"method": "GET", "path": "/system/user-groups/members", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def user_group_member_list(payload: schemas.GroupMemberListIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    g = await _group(db, payload.group_id)
    await _require_group_read(db, ctx, g)
    stmt = (select(UserGroupMember, User)
            .join(User, User.id == UserGroupMember.user_id)
            .where(UserGroupMember.group_id == g.id))
    q = payload.q.strip()
    if q:
        stmt = stmt.where(User.account.contains(q, autoescape=True)
                          | User.name.contains(q, autoescape=True))
    rows = (await db.execute(
        stmt.order_by(UserGroupMember.created_at, UserGroupMember.id))).all()
    return {"items": [_member_out(m, u) for m, u in rows]}


@service(
    perm="system:user_group:manage", effect="write", name="user_group_member_set",
    description="把用户加入用户组（须先是组作用域成员；重复加入幂等）",
    http={"method": "POST", "path": "/system/user-groups/members/set", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def user_group_member_set(payload: schemas.GroupMemberSetIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    g = await _group(db, payload.group_id)
    await _require_group_write(db, ctx, g)
    target: User | None = None
    if payload.user_id:
        target = await db.get(User, payload.user_id)
    elif payload.account:
        target = (await db.execute(select(User).where(
            User.account == payload.account))).scalar_one_or_none()
    else:
        raise ApiError("invalid_input", "user_id 与 account 至少给一个", 400)
    if target is None:
        raise ApiError("not_found", "用户不存在", 404,
                       {"user_id": payload.user_id, "account": payload.account})
    await _require_in_scope(db, g, target)
    m = await _member(db, g.id, target.id)
    if m is None:
        m = UserGroupMember(group_id=g.id, user_id=target.id, source_id=payload.source_id)
        db.add(m)
        await db.commit()
    elif payload.source_id is not None and m.source_id != payload.source_id:
        m.source_id = payload.source_id
        await db.commit()
    return _member_out(m, target)


@service(
    perm="system:user_group:manage", effect="destructive", name="user_group_member_remove",
    description="把用户移出用户组（保留其空间/项目成员身份）",
    http={"method": "POST", "path": "/system/user-groups/members/remove", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def user_group_member_remove(payload: schemas.GroupMemberRemoveIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    g = await _group(db, payload.group_id)
    await _require_group_write(db, ctx, g)
    m = await _member(db, g.id, payload.user_id)
    if m is None:
        raise ApiError("not_found", "该用户不在用户组里", 404)
    await db.delete(m)
    await db.commit()
    return {"ok": True}


def _project_perm_catalog() -> list[schemas.GroupPermItem]:
    out: list[schemas.GroupPermItem] = []
    for p in sorted(REGISTRY.perm_points()):
        if p.startswith(PROJECT_GROUP_DENY_PREFIXES) or not _PERM_RE.match(p):
            continue
        out.append(schemas.GroupPermItem(key=p, label=_CAP_LABELS.get(p, p)))
    return out


@service(
    perm="system:user_group:read", effect="read", name="user_group_permission_catalog",
    description="用户组可授予权限位目录（SYSTEM=全部权限点；WORKSPACE=空间治理位；PROJECT=项目位）",
    http={"method": "GET", "path": "/system/user-groups/permission-catalog", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def user_group_permission_catalog(payload: schemas.GroupPermCatalogIn,
                                        ctx) -> dict:
    assert ctx.db is not None
    if payload.group_type == "WORKSPACE":
        perms = [schemas.GroupPermItem(key=p, label=_CAP_LABELS.get(p, p))
                 for p in WORKSPACE_GROUP_PERMS]
    elif payload.group_type == "PROJECT":
        perms = _project_perm_catalog()
    else:
        perms = [schemas.GroupPermItem(key=p, label=_CAP_LABELS.get(p, p))
                 for p in sorted(REGISTRY.perm_points())]
    return schemas.GroupPermCatalogOut(group_type=payload.group_type, perms=perms).model_dump()


# ══════════ 项目用户组（项目作用域：成员制 + project:user_group:*）══════════
async def _project_group(db, project_id: str, group_id: str) -> UserGroup:
    g = (await db.execute(select(UserGroup).where(
        UserGroup.id == group_id, UserGroup.type == "PROJECT",
        UserGroup.scope_id == project_id))).scalar_one_or_none()
    if g is None:
        raise ApiError("not_found", "项目用户组不存在", 404, {"group_id": group_id})
    return g


@service(
    perm="project:user_group:read", effect="read", name="project_group_list",
    description="项目用户组列表（项目成员可读）",
    http={"method": "GET", "path": "/project-user-groups", "tags": ["iam"]},
    tool=False,
)
async def project_group_list(payload: schemas.ProjectGroupListIn, ctx) -> dict:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:user_group:read")
    assert ctx.db is not None
    db = ctx.db
    cnt = _member_count_expr()
    stmt = select(UserGroup, cnt).where(
        UserGroup.type == "PROJECT", UserGroup.scope_id == payload.project_id)
    if payload.q.strip():
        stmt = stmt.where(UserGroup.name.contains(payload.q.strip(), autoescape=True))
    rows = (await db.execute(
        stmt.order_by(UserGroup.created_at, UserGroup.id))).all()
    return schemas.GroupListOut(items=[schemas.GroupOut(
        id=g.id, name=g.name, description=g.description, type=g.type,
        scope_id=g.scope_id, is_global=bool(g.is_global), perms=list(g.perms or []),
        member_count=int(n), created_by=g.created_by,
        created_at=_iso(g.created_at), updated_at=_iso(g.updated_at),
    ) for g, n in rows]).model_dump()


@service(
    perm="project:user_group:manage", effect="write", name="project_group_create",
    description="新建项目用户组（权限位仅限项目位，禁止平台 system:/auth: 前缀）",
    http={"method": "POST", "path": "/project-user-groups", "tags": ["iam"], "status": 201},
    tool=False,
)
async def project_group_create(payload: schemas.ProjectGroupCreateIn, ctx) -> dict:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:user_group:manage")
    assert ctx.db is not None
    db = ctx.db
    perms = _validate_perms("PROJECT", payload.perms)
    if await _name_taken(db, "PROJECT", payload.project_id, payload.name):
        raise ApiError("conflict", "本项目内用户组名称已存在", 409, {"name": payload.name})
    g = UserGroup(name=payload.name, description=payload.description, type="PROJECT",
                  scope_id=payload.project_id, is_global=False, perms=perms,
                  created_by=ctx.user_id)
    db.add(g)
    await db.commit()
    return _group_out(g, 0)


@service(
    perm="project:user_group:manage", effect="write", name="project_group_update",
    description="修改项目用户组（名称/说明/权限位）",
    http={"method": "POST", "path": "/project-user-groups/update", "tags": ["iam"]},
    tool=False,
)
async def project_group_update(payload: schemas.ProjectGroupUpdateIn, ctx) -> dict:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:user_group:manage")
    assert ctx.db is not None
    db = ctx.db
    g = await _project_group(db, payload.project_id, payload.group_id)
    if payload.name is not None and payload.name != g.name:
        if await _name_taken(db, "PROJECT", payload.project_id, payload.name, exclude=g.id):
            raise ApiError("conflict", "本项目内用户组名称已存在", 409, {"name": payload.name})
        g.name = payload.name
    if payload.description is not None:
        g.description = payload.description
    if payload.perms is not None:
        g.perms = _validate_perms("PROJECT", payload.perms)
    await db.commit()
    n = (await db.execute(select(func.count(UserGroupMember.id)).where(
        UserGroupMember.group_id == g.id))).scalar_one()
    return _group_out(g, int(n))


@service(
    perm="project:user_group:manage", effect="destructive", name="project_group_delete",
    description="删除项目用户组（组成员关系随组清理；不改进项目成员身份）",
    http={"method": "POST", "path": "/project-user-groups/delete", "tags": ["iam"]},
    tool=False,
)
async def project_group_delete(payload: schemas.ProjectGroupDeleteIn, ctx) -> dict:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:user_group:manage")
    assert ctx.db is not None
    db = ctx.db
    g = await _project_group(db, payload.project_id, payload.group_id)
    if bool(g.is_global):
        raise ApiError("group_global_protected", "全局用户组受保护，不可删除", 409,
                       {"group_id": g.id})
    await db.execute(sa_delete(UserGroupMember).where(UserGroupMember.group_id == g.id))
    await db.delete(g)
    await db.commit()
    return {"ok": True}


@service(
    perm="project:user_group:read", effect="read", name="project_group_member_list",
    description="项目用户组成员列表（项目成员可读）",
    http={"method": "GET", "path": "/project-user-groups/members", "tags": ["iam"]},
    tool=False,
)
async def project_group_member_list(payload: schemas.ProjectGroupMemberListIn,
                                    ctx) -> dict:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:user_group:read")
    assert ctx.db is not None
    db = ctx.db
    g = await _project_group(db, payload.project_id, payload.group_id)
    stmt = (select(UserGroupMember, User)
            .join(User, User.id == UserGroupMember.user_id)
            .where(UserGroupMember.group_id == g.id))
    q = payload.q.strip()
    if q:
        stmt = stmt.where(User.account.contains(q, autoescape=True)
                          | User.name.contains(q, autoescape=True))
    rows = (await db.execute(
        stmt.order_by(UserGroupMember.created_at, UserGroupMember.id))).all()
    return {"items": [_member_out(m, u) for m, u in rows]}


@service(
    perm="project:user_group:manage", effect="write", name="project_group_member_set",
    description="把项目成员加入项目用户组（非项目成员 409；重复加入幂等）",
    http={"method": "POST", "path": "/project-user-groups/members/set", "tags": ["iam"]},
    tool=False,
)
async def project_group_member_set(payload: schemas.ProjectGroupMemberSetIn, ctx) -> dict:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:user_group:manage")
    assert ctx.db is not None
    db = ctx.db
    g = await _project_group(db, payload.project_id, payload.group_id)
    target = await db.get(User, payload.user_id)
    if target is None:
        raise ApiError("not_found", "用户不存在", 404, {"user_id": payload.user_id})
    m = (await db.execute(select(ProjectMember.id).where(
        ProjectMember.project_id == payload.project_id,
        ProjectMember.user_id == payload.user_id))).scalar_one_or_none()
    if m is None:
        raise ApiError("not_project_member", "请先把该用户加入项目，再放入用户组", 409,
                       {"user_id": payload.user_id})
    gm = await _member(db, g.id, target.id)
    if gm is None:
        gm = UserGroupMember(group_id=g.id, user_id=target.id)
        db.add(gm)
        await db.commit()
    return _member_out(gm, target)


@service(
    perm="project:user_group:manage", effect="destructive", name="project_group_member_remove",
    description="把用户移出项目用户组（保留其项目成员身份）",
    http={"method": "POST", "path": "/project-user-groups/members/remove", "tags": ["iam"]},
    tool=False,
)
async def project_group_member_remove(payload: schemas.ProjectGroupMemberRemoveIn,
                                      ctx) -> dict:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:user_group:manage")
    assert ctx.db is not None
    db = ctx.db
    g = await _project_group(db, payload.project_id, payload.group_id)
    gm = await _member(db, g.id, payload.user_id)
    if gm is None:
        raise ApiError("not_found", "该用户不在用户组里", 404)
    await db.delete(gm)
    await db.commit()
    return {"ok": True}


async def _project_member_groups_view(db, project_id: str, user_id: str) -> dict:
    groups = (await db.execute(
        select(UserGroup)
        .join(UserGroupMember, UserGroupMember.group_id == UserGroup.id)
        .where(UserGroup.type == "PROJECT", UserGroup.scope_id == project_id,
               UserGroupMember.user_id == user_id)
        .order_by(UserGroup.name)
    )).scalars().all()
    refs = [schemas.GroupRef(id=g.id, name=g.name, type=g.type, scope_id=g.scope_id,
                             is_global=bool(g.is_global)) for g in groups]
    return schemas.ProjectMemberGroupsOut(
        project_id=project_id, user_id=user_id,
        group_ids=[g.id for g in refs], groups=refs).model_dump()


@service(
    perm="project:user_group:read", effect="read", name="project_member_groups_get",
    description="查看项目成员在项目内的多组归属（项目成员可读）",
    http={"method": "GET", "path": "/project-user-groups/member-groups", "tags": ["iam"]},
    tool=False,
)
async def project_member_groups_get(payload: schemas.ProjectMemberGroupsGetIn,
                                    ctx) -> dict:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:user_group:read")
    assert ctx.db is not None
    db = ctx.db
    m = (await db.execute(select(ProjectMember.id).where(
        ProjectMember.project_id == payload.project_id,
        ProjectMember.user_id == payload.user_id))).scalar_one_or_none()
    if m is None:
        raise ApiError("not_found", "该用户不是项目成员", 404, {"user_id": payload.user_id})
    return await _project_member_groups_view(db, payload.project_id, payload.user_id)


@service(
    perm="project:user_group:manage", effect="write", name="project_member_groups_set",
    description="整体替换项目成员在本项目内的多组归属（组须为本项目 PROJECT 用户组）",
    http={"method": "POST", "path": "/project-user-groups/member-groups", "tags": ["iam"]},
    tool=False,
)
async def project_member_groups_set(payload: schemas.ProjectMemberGroupsSetIn,
                                    ctx) -> dict:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:user_group:manage")
    assert ctx.db is not None
    db = ctx.db
    m = (await db.execute(select(ProjectMember.id).where(
        ProjectMember.project_id == payload.project_id,
        ProjectMember.user_id == payload.user_id))).scalar_one_or_none()
    if m is None:
        raise ApiError("not_project_member", "请先把该用户加入项目，再分配项目用户组", 409,
                       {"user_id": payload.user_id})
    await project_services._set_member_project_groups(
        db, payload.project_id, payload.user_id, payload.group_ids)
    await db.commit()
    return await _project_member_groups_view(db, payload.project_id, payload.user_id)
