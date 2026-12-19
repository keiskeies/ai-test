"""工作空间层服务（计划 6.1 / G1，方案 B「组织是工作空间的脸」）。

口径（兼容期 Plan B，不回归是验收主线）：
- 工作空间是**治理分组层**：可见 / 可切换 / 可配额。本模块**不**给空间成员任何
  项目数据访问，也不改任何既有读路径谓词（`perms_for_user`、项目内 visibility
  一概不碰）；切换工作空间只影响治理页与项目列表口径。
- 空间角色两枚：`WORKSPACE_ADMIN`（管本空间成员与项目归属）/ `WORKSPACE_MEMBER`
  （只读本空间）。系统管理员对所有空间等价于 WORKSPACE_ADMIN，并独占创建/删除。
- 授权与 org_services 同构：读接口也用 POST + `dynamic_perm=True`，因为授权按
  「是否为该空间成员/管理员」在体内定，静态位投影不出来。
- 配额（6.2）在这里只落「成员数 / 项目数」两格的入口调用；计数的唯一入口是
  `quota_services.check_quota`，本模块不散布配额 if。
"""
from __future__ import annotations

from sqlalchemy import bindparam, text
from sqlalchemy import delete as sa_delete
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.db import new_id
from app.core.errors import ApiError
from app.core.permissions import match_perm
from app.core.service import service
from app.modules.iam import project_services
from app.modules.iam import workspace_schemas as schemas
from app.modules.iam.access import workspace_caps, workspace_role
from app.modules.iam.models import (
    WORKSPACE_ROLES,
    CustomRole,
    Org,
    Project,
    ProjectMember,
    RoleTemplate,
    User,
    UserGroup,
    UserGroupMember,
    Workspace,
    WorkspaceMember,
    WorkspaceQuota,
)
from app.modules.iam.quota_services import check_quota
from app.modules.iam.roles import role_by_code


def _forbidden() -> ApiError:
    """不存在与不可见同一响应：空间 id 不该成为探测面（与 org 同口径）。"""
    return ApiError("forbidden", "无此工作空间权限", 403)


def _role_of_ctx(ctx, role: str | None) -> str | None:
    return "SYSTEM_ADMIN" if ctx.is_system_admin else role


async def _workspace(db: AsyncSession, workspace_id: str) -> Workspace:
    row = (await db.execute(
        select(Workspace).where(Workspace.id == workspace_id))).scalar_one_or_none()
    if row is None:
        raise _forbidden()
    return row


async def _member(db: AsyncSession, workspace_id: str, user_id: str) -> WorkspaceMember | None:
    return (await db.execute(
        select(WorkspaceMember).where(
            WorkspaceMember.workspace_id == workspace_id,
            WorkspaceMember.user_id == user_id))).scalar_one_or_none()


async def _role_of(db: AsyncSession, ctx, workspace_id: str) -> str | None:
    if ctx.is_system_admin:
        return "SYSTEM_ADMIN"
    m = await _member(db, workspace_id, ctx.user_id)
    return m.role_code if m is not None else None


async def _require_read(db: AsyncSession, ctx, workspace_id: str) -> Workspace:
    """系统管理员或该空间任意成员可读。"""
    ws = await _workspace(db, workspace_id)
    if ctx.is_system_admin:
        return ws
    if await _member(db, ws.id, ctx.user_id) is None:
        raise _forbidden()
    return ws


async def _require_admin(db: AsyncSession, ctx, workspace_id: str) -> Workspace:
    """系统管理员或该空间 WORKSPACE_ADMIN 才能管理（保留旧调用口径）。"""
    ws = await _workspace(db, workspace_id)
    if ctx.is_system_admin:
        return ws
    m = await _member(db, ws.id, ctx.user_id)
    if m is None or m.role_code != "WORKSPACE_ADMIN":
        raise _forbidden()
    return ws


async def _require_cap(db: AsyncSession, ctx, workspace_id: str, cap: str) -> Workspace:
    """系统管理员 / 空间管理员 / 持该 WORKSPACE 用户组 cap 的空间成员（0130）。"""
    ws = await _workspace(db, workspace_id)
    if ctx.is_system_admin:
        return ws
    role = await workspace_role(db, ws.id, ctx.user_id)
    if role is None:
        raise _forbidden()
    if role == "WORKSPACE_ADMIN":
        return ws
    caps = await workspace_caps(db, ctx, ws.id) or set()
    if cap not in caps:
        raise _forbidden()
    return ws


async def _member_groups(db: AsyncSession, workspace_id: str,
                         user_ids: list[str]) -> dict[str, list[schemas.GroupRefOut]]:
    """批量取成员的用户组标签：SYSTEM 组 + 本空间 WORKSPACE 组。"""
    if not user_ids:
        return {}
    rows = (await db.execute(
        select(UserGroupMember.user_id, UserGroup.id, UserGroup.name,
               UserGroup.type, UserGroup.scope_id, UserGroup.is_global)
        .join(UserGroup, UserGroup.id == UserGroupMember.group_id)
        .where(UserGroupMember.user_id.in_(user_ids),
               ((UserGroup.type == "WORKSPACE") & (UserGroup.scope_id == workspace_id))
               | (UserGroup.type == "SYSTEM"))
        .order_by(UserGroup.name)
    )).all()
    out: dict[str, list[schemas.GroupRefOut]] = {}
    for uid, gid, gname, gtype, gscope, gglobal in rows:
        out.setdefault(uid, []).append(schemas.GroupRefOut(
            id=gid, name=gname, type=gtype, scope_id=gscope, is_global=bool(gglobal)))
    return out


async def _set_workspace_member_groups(db: AsyncSession, workspace_id: str, user_id: str,
                                       group_ids: list[str]) -> None:
    """替换成员在本空间 WORKSPACE 用户组里的归属（只动本空间的组，不碰 SYSTEM/项目组）。"""
    groups = (await db.execute(select(UserGroup).where(
        UserGroup.type == "WORKSPACE",
        UserGroup.scope_id == workspace_id))).scalars().all()
    by_id = {g.id: g for g in groups}
    unknown = [gid for gid in group_ids if gid not in by_id]
    if unknown:
        raise ApiError("not_found", "本工作空间的用户组不存在", 404, {"group_ids": unknown})
    wanted = set(group_ids)
    cur = (await db.execute(select(UserGroupMember).where(
        UserGroupMember.user_id == user_id,
        UserGroupMember.group_id.in_(list(by_id.keys()))))).scalars().all() if by_id else []
    have = {m.group_id for m in cur}
    for m in cur:
        if m.group_id not in wanted:
            await db.delete(m)
    for gid in wanted - have:
        db.add(UserGroupMember(group_id=gid, user_id=user_id))


async def _ws_counts(db: AsyncSession, workspace_id: str) -> tuple[int, int]:
    mc = (await db.execute(select(func.count(WorkspaceMember.id)).where(
        WorkspaceMember.workspace_id == workspace_id))).scalar_one()
    pc = (await db.execute(select(func.count(Project.id)).where(
        Project.workspace_id == workspace_id))).scalar_one()
    return int(mc), int(pc)


async def _admin_count(db: AsyncSession, workspace_id: str) -> int:
    n = (await db.execute(select(func.count(WorkspaceMember.id)).where(
        WorkspaceMember.workspace_id == workspace_id,
        WorkspaceMember.role_code == "WORKSPACE_ADMIN"))).scalar_one()
    return int(n)


def _ws_out(ws: Workspace, org_name: str | None, member_count: int, project_count: int,
            my_role: str | None, description: str | None = None) -> schemas.WorkspaceOut:
    return schemas.WorkspaceOut(
        id=ws.id, org_id=ws.org_id, org_name=org_name, name=ws.name,
        description=description,
        member_count=member_count, project_count=project_count,
        my_role=my_role, created_at=ws.created_at,
    )


# 0138：workspace.description 列由迁移 0138 落库；iam/models.py 不在本车道文件所有权内，
# 在这里用表名 SQL 读写该列（与 dashboard_services 跨表 SQL 同口径），避免动公共模型文件。
# NEEDS SHARED: iam/models.py 给 Workspace 补 description 映射后，可把这三处 SQL 换回 ORM 属性。
async def _desc_map(db: AsyncSession, workspace_ids: list[str]) -> dict[str, str | None]:
    if not workspace_ids:
        return {}
    rows = (await db.execute(
        text("SELECT id, description FROM workspace WHERE id IN :ids").bindparams(
            bindparam("ids", expanding=True)),
        {"ids": list(workspace_ids)},
    )).all()
    return {r[0]: r[1] for r in rows}


def _norm_description(raw: str | None) -> str | None:
    if raw is None:
        return None
    s = raw.strip()
    return s or None


async def _write_description(db: AsyncSession, workspace_id: str,
                             description: str | None) -> None:
    await db.execute(
        text("UPDATE workspace SET description = :d WHERE id = :id"),
        {"d": description, "id": workspace_id},
    )


async def _org_name(db: AsyncSession, org_id: str) -> str | None:
    return (await db.execute(select(Org.name).where(Org.id == org_id))).scalar_one_or_none()


# 注册表要求 perm 是 module:action 形状；`system` 族已在权限矩阵的已知前缀里
# （计划里的 `workspace:read` 前缀会踩 leader 的 test_perm_prefix_coverage，故随 system:org 命名）。
@service(
    perm="system:workspace:read", effect="read", name="workspace_list",
    description="列出工作空间（系统管理员看全部；成员只看自己所在的空间）",
    http={"method": "POST", "path": "/system/workspaces/query", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_list(payload: schemas.WorkspaceListIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    q = payload.q.strip()
    member_count = (
        select(func.count(WorkspaceMember.id))
        .where(WorkspaceMember.workspace_id == Workspace.id)
        .correlate(Workspace).scalar_subquery()
    )
    project_count = (
        select(func.count(Project.id))
        .where(Project.workspace_id == Workspace.id)
        .correlate(Workspace).scalar_subquery()
    )
    if ctx.is_system_admin:
        stmt = select(Workspace, Org.name, member_count, project_count).join(
            Org, Org.id == Workspace.org_id)
        if q:
            stmt = stmt.where(Workspace.name.contains(q, autoescape=True))
        if payload.org_id:
            stmt = stmt.where(Workspace.org_id == payload.org_id)
        rows = (await db.execute(
            stmt.order_by(Workspace.created_at.desc(), Workspace.id.desc()))).all()
        descs = await _desc_map(db, [w.id for w, *_rest in rows])
        items = [_ws_out(w, on, int(mc), int(pc), "SYSTEM_ADMIN", descs.get(w.id))
                 for w, on, mc, pc in rows]
    else:
        stmt = (
            select(Workspace, Org.name, member_count, project_count, WorkspaceMember.role_code)
            .join(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
            .join(Org, Org.id == Workspace.org_id)
            .where(WorkspaceMember.user_id == ctx.user_id)
        )
        if q:
            stmt = stmt.where(Workspace.name.contains(q, autoescape=True))
        if payload.org_id:
            stmt = stmt.where(Workspace.org_id == payload.org_id)
        rows = (await db.execute(
            stmt.order_by(Workspace.created_at.desc(), Workspace.id.desc()))).all()
        descs = await _desc_map(db, [w.id for w, *_rest in rows])
        items = [_ws_out(w, on, int(mc), int(pc), role, descs.get(w.id))
                 for w, on, mc, pc, role in rows]
    return {"items": [x.model_dump() for x in items]}


@service(
    perm="system:workspace:read", effect="read", name="workspace_get",
    description="工作空间详情（含成员数/项目数；系统管理员或该空间成员）",
    http={"method": "POST", "path": "/system/workspaces/get", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_get(payload: schemas.WorkspaceGetIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_read(db, ctx, payload.workspace_id)
    mc, pc = await _ws_counts(db, ws.id)
    descs = await _desc_map(db, [ws.id])
    return _ws_out(ws, await _org_name(db, ws.org_id), mc, pc,
                   await _role_of(db, ctx, ws.id), descs.get(ws.id)).model_dump()


@service(
    perm="system:workspace:create", effect="write", name="workspace_create",
    description="创建工作空间（仅系统管理员；创建者自动成为该空间管理员）",
    http={"method": "POST", "path": "/system/workspaces", "tags": ["system"], "status": 201},
    tool=False,
)
async def workspace_create(payload: schemas.WorkspaceIn, ctx) -> dict:
    ctx.require("system:workspace:create")
    assert ctx.db is not None
    db = ctx.db
    org = (await db.execute(select(Org).where(Org.id == payload.org_id))).scalar_one_or_none()
    if org is None:
        raise ApiError("not_found", "所属组织不存在", 404, {"org_id": payload.org_id})
    # 同组织内不重名。workspace 表没有 (org_id, name) 唯一约束（蓝图未承诺，见模型
    # docstring），这是应用层守卫；跨组织重名允许。
    dup = (await db.execute(select(Workspace.id).where(
        Workspace.org_id == org.id, Workspace.name == payload.name))).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "同组织下已有同名工作空间", 409, {"name": payload.name})
    ws = Workspace(id=new_id(), org_id=org.id, name=payload.name)
    desc = _norm_description(payload.description)
    db.add(ws)
    db.add(WorkspaceMember(workspace_id=ws.id, user_id=ctx.user_id, role_code="WORKSPACE_ADMIN"))
    await db.flush()
    if desc is not None:
        await _write_description(db, ws.id, desc)
    await db.commit()
    return _ws_out(ws, org.name, 1, 0, "SYSTEM_ADMIN", desc).model_dump()


@service(
    perm="system:workspace:update", effect="write", name="workspace_update",
    description="改工作空间名称与描述（系统管理员或该空间管理员）",
    http={"method": "POST", "path": "/system/workspaces/update", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_update(payload: schemas.WorkspaceUpdateIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_cap(db, ctx, payload.workspace_id, "system:workspace:update")
    if payload.name is not None and payload.name != ws.name:
        dup = (await db.execute(select(Workspace.id).where(
            Workspace.org_id == ws.org_id, Workspace.name == payload.name,
            Workspace.id != ws.id))).scalar_one_or_none()
        if dup is not None:
            raise ApiError("conflict", "同组织下已有同名工作空间", 409, {"name": payload.name})
        ws.name = payload.name
    desc = _norm_description(payload.description) if payload.description is not None else None
    if payload.description is not None:
        await _write_description(db, ws.id, desc)
    await db.commit()
    if payload.description is None:
        desc = (await _desc_map(db, [ws.id])).get(ws.id)
    mc, pc = await _ws_counts(db, ws.id)
    return _ws_out(ws, await _org_name(db, ws.org_id), mc, pc,
                   await _role_of(db, ctx, ws.id), desc).model_dump()


@service(
    perm="system:workspace:delete", effect="destructive", name="workspace_delete",
    description="删除工作空间（仅系统管理员；仍有项目的空间不可删；不删项目本身）",
    http={"method": "POST", "path": "/system/workspaces/delete", "tags": ["system"]},
    tool=False,
)
async def workspace_delete(payload: schemas.WorkspaceDeleteIn, ctx) -> dict:
    ctx.require("system:workspace:delete")
    assert ctx.db is not None
    db = ctx.db
    ws = await _workspace(db, payload.workspace_id)
    mc, pc = await _ws_counts(db, ws.id)
    if pc > 0:
        raise ApiError("workspace_not_empty", "工作空间下仍有项目，先移出再删除", 409,
                       {"project_count": pc})
    await db.execute(sa_delete(WorkspaceMember).where(WorkspaceMember.workspace_id == ws.id))
    # 配额行是空间附属数据，随空间一起清。
    await db.execute(sa_delete(WorkspaceQuota).where(WorkspaceQuota.workspace_id == ws.id))
    await db.delete(ws)
    await db.commit()
    return {"ok": True}


@service(
    perm="system:workspace:read", effect="read", name="workspace_member_list",
    description="工作空间成员列表（系统管理员或该空间成员；空间是成员可见的分组）",
    http={"method": "POST", "path": "/system/workspaces/members/query", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_member_list(payload: schemas.WorkspaceMemberListIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_read(db, ctx, payload.workspace_id)
    rows = (await db.execute(
        select(WorkspaceMember, User.account, User.name, User.email, User.phone)
        .join(User, User.id == WorkspaceMember.user_id)
        .where(WorkspaceMember.workspace_id == ws.id)
        .order_by(WorkspaceMember.created_at, WorkspaceMember.id)
    )).all()
    gmap = await _member_groups(db, ws.id, [m.user_id for m, *_rest in rows])
    items = []
    for m, account, name, email, phone in rows:
        groups = gmap.get(m.user_id, [])
        items.append(schemas.WorkspaceMemberOut(
            id=m.id, workspace_id=m.workspace_id, user_id=m.user_id, role_code=m.role_code,
            account=account, name=name, email=email, phone=phone,
            group_ids=[g.id for g in groups], groups=groups).model_dump())
    return {"items": items}


async def _member_out_with_groups(db: AsyncSession, ws_id: str, m: WorkspaceMember,
                                  target: User, quota_warning: str | None = None) -> dict:
    gmap = await _member_groups(db, ws_id, [target.id])
    groups = gmap.get(target.id, [])
    return schemas.WorkspaceMemberOut(
        id=m.id, workspace_id=m.workspace_id, user_id=m.user_id, role_code=m.role_code,
        account=target.account, name=target.name, email=target.email, phone=target.phone,
        group_ids=[g.id for g in groups], groups=groups,
        quota_warning=quota_warning).model_dump()


@service(
    perm="system:workspace:member:manage", effect="write", name="workspace_member_set",
    description="添加/调整工作空间成员角色与组归属（系统管理员或该空间管理员/持成员管理位）",
    http={"method": "POST", "path": "/system/workspaces/members/set", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_member_set(payload: schemas.WorkspaceMemberSetIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_cap(db, ctx, payload.workspace_id,
                            "system:workspace:member:manage")
    target = (await db.execute(
        select(User).where(User.account == payload.account))).scalar_one_or_none()
    if target is None:
        raise ApiError("not_found", "用户不存在", 404, {"account": payload.account})
    if payload.role_code not in WORKSPACE_ROLES:
        raise ApiError("bad_request", "工作空间角色不合法", 400, {"role_code": payload.role_code})
    if payload.group_ids is not None:
        # 先校验组归属合法性：非法组在任何写入之前拒绝（不留半截状态）。
        allowed = set((await db.execute(select(UserGroup.id).where(
            UserGroup.type == "WORKSPACE",
            UserGroup.scope_id == ws.id))).scalars().all())
        unknown = [gid for gid in payload.group_ids if gid not in allowed]
        if unknown:
            raise ApiError("not_found", "本工作空间的用户组不存在", 404,
                           {"group_ids": unknown})
    m = await _member(db, ws.id, target.id)
    warning: str | None = None
    if m is None:
        # 新增成员才计成员数配额（改角色不计数）；软模式带告警不阻断，硬模式 409。
        # 告警走响应的 quota_warning 字段（6.2 验收「超限提示可读；关闭硬拦截后不阻断」）。
        check = await check_quota(db, workspace_id=ws.id, kind="member", adding=1)
        warning = check.warning
        m = WorkspaceMember(workspace_id=ws.id, user_id=target.id,
                            role_code=payload.role_code)
        db.add(m)
    else:
        if m.role_code == "WORKSPACE_ADMIN" and payload.role_code != "WORKSPACE_ADMIN":
            if await _admin_count(db, ws.id) <= 1:
                raise ApiError("last_workspace_admin", "工作空间至少保留一名管理员", 409)
        m.role_code = payload.role_code
    await db.flush()
    if payload.group_ids is not None:
        await _set_workspace_member_groups(db, ws.id, target.id, payload.group_ids)
    await db.commit()
    return await _member_out_with_groups(db, ws.id, m, target, warning)


@service(
    perm="system:workspace:member:manage", effect="destructive", name="workspace_member_remove",
    description="移出工作空间成员（系统管理员或该空间管理员；最后一名管理员不可移出）",
    http={"method": "POST", "path": "/system/workspaces/members/remove", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_member_remove(payload: schemas.WorkspaceMemberRemoveIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_cap(db, ctx, payload.workspace_id,
                            "system:workspace:member:manage")
    m = await _member(db, ws.id, payload.user_id)
    if m is None:
        raise ApiError("not_found", "该用户不是工作空间成员", 404)
    if m.role_code == "WORKSPACE_ADMIN" and await _admin_count(db, ws.id) <= 1:
        raise ApiError("last_workspace_admin", "工作空间至少保留一名管理员", 409)
    # 0130：移出空间时清掉其在本空间 WORKSPACE 用户组里的归属。
    await db.execute(sa_delete(UserGroupMember).where(
        UserGroupMember.user_id == payload.user_id,
        UserGroupMember.group_id.in_(select(UserGroup.id).where(
            UserGroup.type == "WORKSPACE", UserGroup.scope_id == ws.id))))
    await db.delete(m)
    await db.commit()
    return {"ok": True}


@service(
    perm="system:workspace:member:manage", effect="write", name="workspace_member_batch_set",
    description="批量添加/调整空间成员角色（一次事务；未知账号逐条报失败，成员数配额整批核验）",
    http={"method": "POST", "path": "/system/workspaces/members/batch-set",
          "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_member_batch_set(payload: schemas.WorkspaceMemberBatchSetIn,
                                     ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_cap(db, ctx, payload.workspace_id,
                            "system:workspace:member:manage")
    if payload.role_code not in WORKSPACE_ROLES:
        raise ApiError("bad_request", "工作空间角色不合法", 400, {"role_code": payload.role_code})
    if payload.group_ids is not None:
        allowed = set((await db.execute(select(UserGroup.id).where(
            UserGroup.type == "WORKSPACE",
            UserGroup.scope_id == ws.id))).scalars().all())
        unknown_groups = [gid for gid in payload.group_ids if gid not in allowed]
        if unknown_groups:
            raise ApiError("not_found", "本工作空间的用户组不存在", 404,
                           {"group_ids": unknown_groups})
    accounts = list(dict.fromkeys(a.strip() for a in payload.accounts if a.strip()))
    failures: list[schemas.WorkspaceMemberBatchFailure] = []
    if not accounts:
        raise ApiError("bad_request", "账号列表不能为空", 400)
    users = {u.account: u for u in (await db.execute(
        select(User).where(User.account.in_(accounts)))).scalars().all()}
    members = {m.user_id: m for m in (await db.execute(
        select(WorkspaceMember).where(WorkspaceMember.workspace_id == ws.id))).scalars().all()}
    planned: list[tuple[User, WorkspaceMember | None]] = []
    for acc in accounts:
        u = users.get(acc)
        if u is None:
            failures.append(schemas.WorkspaceMemberBatchFailure(
                account=acc, reason="用户不存在，已跳过"))
            continue
        planned.append((u, members.get(u.id)))
    new_count = sum(1 for _u, m in planned if m is None)
    admin_after = sum(1 for m in members.values() if m.role_code == "WORKSPACE_ADMIN")
    admin_after += sum(1 for _u, m in planned
                       if m is None and payload.role_code == "WORKSPACE_ADMIN")
    admin_after -= sum(1 for _u, m in planned
                       if m is not None and m.role_code == "WORKSPACE_ADMIN"
                       and payload.role_code != "WORKSPACE_ADMIN")
    if admin_after <= 0:
        raise ApiError("last_workspace_admin", "工作空间至少保留一名管理员", 409)
    warning: str | None = None
    if new_count:
        check = await check_quota(db, workspace_id=ws.id, kind="member", adding=new_count)
        warning = check.warning
    created = updated = 0
    items: list[dict] = []
    for u, m in planned:
        if m is None:
            m = WorkspaceMember(workspace_id=ws.id, user_id=u.id,
                                role_code=payload.role_code)
            db.add(m)
            created += 1
        else:
            m.role_code = payload.role_code
            updated += 1
        await db.flush()
        if payload.group_ids is not None:
            await _set_workspace_member_groups(db, ws.id, u.id, payload.group_ids)
            await db.flush()
        items.append(await _member_out_with_groups(db, ws.id, m, u, warning))
    await db.commit()
    return {"items": items, "created": created, "updated": updated,
            "failures": [f.model_dump() for f in failures], "quota_warning": warning}


@service(
    perm="system:workspace:member:manage", effect="destructive",
    name="workspace_member_batch_remove",
    description="批量移出工作空间成员（一次事务；不存在的记为 not_member；最后一名管理员保护）",
    http={"method": "POST", "path": "/system/workspaces/members/batch-remove",
          "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_member_batch_remove(payload: schemas.WorkspaceMemberBatchRemoveIn,
                                        ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_cap(db, ctx, payload.workspace_id,
                            "system:workspace:member:manage")
    uids = list(dict.fromkeys(payload.user_ids))
    rows = (await db.execute(select(WorkspaceMember).where(
        WorkspaceMember.workspace_id == ws.id,
        WorkspaceMember.user_id.in_(uids)))).scalars().all()
    found = {m.user_id: m for m in rows}
    remain_admins = int((await db.execute(select(func.count(WorkspaceMember.id)).where(
        WorkspaceMember.workspace_id == ws.id,
        WorkspaceMember.role_code == "WORKSPACE_ADMIN"))).scalar_one())
    remain_admins -= sum(1 for m in rows if m.role_code == "WORKSPACE_ADMIN")
    if remain_admins <= 0 and any(m.role_code == "WORKSPACE_ADMIN" for m in rows):
        raise ApiError("last_workspace_admin", "工作空间至少保留一名管理员", 409)
    removed: list[str] = []
    not_member: list[str] = []
    for uid in uids:
        m = found.get(uid)
        if m is None:
            not_member.append(uid)
            continue
        await db.execute(sa_delete(UserGroupMember).where(
            UserGroupMember.user_id == uid,
            UserGroupMember.group_id.in_(select(UserGroup.id).where(
                UserGroup.type == "WORKSPACE", UserGroup.scope_id == ws.id))))
        await db.delete(m)
        removed.append(uid)
    await db.commit()
    return {"ok": True, "removed": removed, "not_member": not_member}


@service(
    perm="system:workspace:member:manage", effect="write",
    name="workspace_member_batch_add_project",
    description="把本空间成员批量加入空间内某项目（逐条结果；目标项目必须在空间内；"
                "非系统管理员需在该项目持有 project:member:manage）",
    http={"method": "POST", "path": "/system/workspaces/members/add-to-project",
          "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_member_batch_add_project(
        payload: schemas.WorkspaceMemberAddToProjectIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_cap(db, ctx, payload.workspace_id,
                            "system:workspace:member:manage")
    proj = (await db.execute(select(Project).where(
        Project.id == payload.target_project_id,
        Project.deleted_at.is_(None)))).scalar_one_or_none()
    if proj is None:
        raise ApiError("not_found", "项目不存在", 404,
                       {"project_id": payload.target_project_id})
    # 项目越权防护一：治理目标必须属于当前工作空间（不能借空间口给别人空间/未归属的项目加人）。
    if proj.workspace_id != ws.id:
        raise ApiError("project_not_in_workspace", "目标项目不在该工作空间下", 409,
                       {"target_project_id": payload.target_project_id})
    # 项目越权防护二：非系统管理员还必须在该项目持有成员管理位（空间角色不自动获得项目权限）。
    if not ctx.is_system_admin:
        caller = await db.get(User, ctx.user_id)
        if caller is None:
            raise _forbidden()
        proj_perms = await project_services.perms_for(db, caller, proj.id)
        if not match_perm(proj_perms, "project:member:manage"):
            raise ApiError("insufficient_permission", "缺少权限：project:member:manage", 403,
                           {"perm": "project:member:manage"})
    # 角色校验与项目成员接口同口径（内置模板 / 快照模板 / 本项目自定义角色）。
    role_code = payload.role_code
    if role_by_code(role_code) is None:
        tpl_codes = set((await db.execute(select(RoleTemplate.code))).scalars().all())
        custom_codes = set((await db.execute(select(CustomRole.code).where(
            CustomRole.project_id == proj.id))).scalars().all())
        if role_code not in tpl_codes | custom_codes:
            raise ApiError("not_found", "角色不存在", 404, {"role_code": role_code})
    uids = list(dict.fromkeys(payload.user_ids))
    users = {u.id: u for u in (await db.execute(
        select(User).where(User.id.in_(uids)))).scalars().all()}
    ws_member_ids = set((await db.execute(select(WorkspaceMember.user_id).where(
        WorkspaceMember.workspace_id == ws.id,
        WorkspaceMember.user_id.in_(uids)))).scalars().all())
    existing_member_ids = set((await db.execute(select(ProjectMember.user_id).where(
        ProjectMember.project_id == proj.id,
        ProjectMember.user_id.in_(uids)))).scalars().all())
    added = 0
    skipped = 0
    failed = 0
    items: list[schemas.WorkspaceProjectMemberAddItem] = []
    for uid in uids:
        u = users.get(uid)
        if u is None:
            failed += 1
            items.append(schemas.WorkspaceProjectMemberAddItem(
                user_id=uid, status="failed", reason="用户不存在"))
            continue
        if uid not in ws_member_ids:
            failed += 1
            items.append(schemas.WorkspaceProjectMemberAddItem(
                user_id=uid, account=u.account, status="failed",
                reason="不是本工作空间成员，已跳过"))
            continue
        if uid in existing_member_ids:
            skipped += 1
            items.append(schemas.WorkspaceProjectMemberAddItem(
                user_id=uid, account=u.account, status="already_member",
                reason="已是项目成员，未改动角色"))
            continue
        db.add(ProjectMember(project_id=proj.id, user_id=uid, role_code=role_code))
        added += 1
        items.append(schemas.WorkspaceProjectMemberAddItem(
            user_id=uid, account=u.account, status="added"))
    await db.commit()
    return schemas.WorkspaceProjectMemberAddOut(
        target_project_id=proj.id, added=added, skipped=skipped, failed=failed,
        items=items).model_dump()


@service(
    perm="system:workspace:read", effect="read", name="workspace_project_list",
    description="工作空间下的项目列表（系统管理员或任意空间成员；只列治理信息）",
    http={"method": "POST", "path": "/system/workspaces/projects/query", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_project_list(payload: schemas.WorkspaceProjectListIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_read(db, ctx, payload.workspace_id)
    rows = (await db.execute(
        select(Project).where(Project.workspace_id == ws.id)
        .order_by(Project.created_at.desc(), Project.id.desc())
    )).scalars().all()
    item_user = None if ctx.is_system_admin else await db.get(User, ctx.user_id)
    items: list[dict] = []
    for p in rows:
        if ctx.is_system_admin:
            can_manage = True
        elif item_user is None:
            can_manage = False
        else:
            perms = await project_services.perms_for(db, item_user, p.id)
            can_manage = match_perm(perms, "project:member:manage")
        items.append(schemas.WorkspaceProjectOut(
            id=p.id, name=p.name, description=p.description, status=p.status,
            can_manage_members=can_manage).model_dump())
    return {"items": items}


@service(
    perm="system:workspace:update", effect="write", name="workspace_project_assign",
    description="把项目归档到工作空间（系统管理员或该空间管理员；不改变项目成员与数据权限）",
    http={"method": "POST", "path": "/system/workspaces/projects/assign", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_project_assign(payload: schemas.WorkspaceProjectAssignIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_cap(db, ctx, payload.workspace_id, "system:workspace:update")
    proj = (await db.execute(
        select(Project).where(Project.id == payload.target_project_id))).scalar_one_or_none()
    if proj is None:
        raise ApiError("not_found", "项目不存在", 404, {"project_id": payload.target_project_id})
    # 非系统管理员不能把别的空间的项目抢过来（与 org_project_assign 同口径）。
    # 先判归属再判配额：抢别人的项目时 409 原因必须是「归属冲突」，不是配额。
    if (proj.workspace_id is not None and proj.workspace_id != ws.id
            and not ctx.is_system_admin):
        raise ApiError("project_in_other_workspace", "该项目属于其他工作空间，先由原空间移出",
                       409)
    if proj.workspace_id is None:
        # 归档进空间才计项目数配额；换空间（旧->新）总数不变，不重复计数。
        check = await check_quota(db, workspace_id=ws.id, kind="project", adding=1)
    else:
        check = None
    proj.workspace_id = ws.id
    await db.commit()
    return schemas.WorkspaceProjectOut(
        id=proj.id, name=proj.name, description=proj.description, status=proj.status,
        quota_warning=check.warning if check is not None else None).model_dump()


@service(
    perm="system:workspace:update", effect="destructive", name="workspace_project_unassign",
    description="把项目移出工作空间（系统管理员或该空间管理员；项目本身不删）",
    http={"method": "POST", "path": "/system/workspaces/projects/remove", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def workspace_project_unassign(payload: schemas.WorkspaceProjectAssignIn, ctx) -> dict:
    assert ctx.db is not None
    db = ctx.db
    ws = await _require_cap(db, ctx, payload.workspace_id, "system:workspace:update")
    proj = (await db.execute(
        select(Project).where(Project.id == payload.target_project_id))).scalar_one_or_none()
    if proj is None or proj.workspace_id != ws.id:
        raise ApiError("not_found", "项目不在该工作空间下", 404)
    proj.workspace_id = None
    await db.commit()
    return {"ok": True}


@service(
    perm="auth:self", effect="read", name="workspace_mine",
    description="当前用户可切换的工作空间（自助；顶部切换器与登录后默认空间的数据源）",
    http={"method": "POST", "path": "/my-workspaces", "tags": ["iam"]},
    tool=False,
)
async def workspace_mine(payload: schemas.WorkspaceMineIn, ctx) -> dict:
    ctx.require("auth:self")
    assert ctx.db is not None
    db = ctx.db
    if ctx.is_system_admin:
        rows = (await db.execute(
            select(Workspace, Org.name)
            .join(Org, Org.id == Workspace.org_id)
            .order_by(Workspace.created_at.desc(), Workspace.id.desc())
        )).all()
        return {"items": [schemas.WorkspaceMineOut(
            workspace_id=w.id, name=w.name, org_id=w.org_id, org_name=on,
            role_code="SYSTEM_ADMIN").model_dump() for w, on in rows]}
    rows = (await db.execute(
        select(Workspace, Org.name, WorkspaceMember.role_code)
        .join(WorkspaceMember, WorkspaceMember.workspace_id == Workspace.id)
        .join(Org, Org.id == Workspace.org_id)
        .where(WorkspaceMember.user_id == ctx.user_id)
        .order_by(Workspace.created_at.desc(), Workspace.id.desc())
    )).all()
    return {"items": [schemas.WorkspaceMineOut(
        workspace_id=w.id, name=w.name, org_id=w.org_id, org_name=on,
        role_code=role).model_dump() for w, on, role in rows]}
