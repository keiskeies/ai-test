"""项目生命周期（6.3 / G10）：软删、回收站、恢复、彻底删除、归档只读门。

0098 把生命周期拆成两轴，都不折进 `status`（旧读路径的 `status == "normal"` 谓词继续为真）：
- `archived`：归档 = 只读态。拦不拦由这一列决定，集中在 `ensure_project_writable` 一个
  辅助函数里（前端藏按钮不是门，后端每条创建路径都经它）。
- `deleted_at`：软删。IS NULL 与否 = 是否在回收站，时间戳 = 回收站倒序口径，
  恢复 = 置回 NULL（同 `share_link.revoked_at` 的一份真相两件事）。列是裸 DateTime
  （0098 定的），写入按全仓口径存 naive UTC（adb_test/debug_services._now_naive 同款）。

权限边界（业主裁定 L5：不开新动词）：删除/彻底删除挂 `project:delete`、恢复挂
`project:update`——两个位都靠本模块的装饰器 perm 投影进权限树（此前树上没有它们）。
内置角色拒绝优先（roles.py：MEMBER 带 `-*:delete`），所以删除/彻底删除事实上只有
PROJECT_ADMIN / SYSTEM_ADMIN 做得动；恢复挂 update 位（adb_case_restore 同款口径），
MEMBER 也能救回误删的项目。这条边界怎么兜住的、哪里是有意留的口子，写在本文件与
project_services.perms_for_user 的注释里。
"""
from __future__ import annotations

from datetime import UTC, datetime

from pydantic import BaseModel, Field
from sqlalchemy import delete, select

from app.core.errors import ApiError, OkOut, Page, paginate_page
from app.core.service import ensure_project_access, service
from app.modules.iam.models import Project, ProjectMember
from app.modules.iam.personal_schemas import iso as _iso


def _now_naive() -> datetime:
    """软删时间戳：naive UTC（列是裸 DateTime，全仓存 UTC naive，读回不 attach tz）。"""
    return datetime.now(UTC).replace(tzinfo=None)


class ProjectRefIn(BaseModel):
    """回收站条目操作的公共入参。project_id 让 build_ctx 的 resolver 落数据权限门。

    注意 resolver（perms_for_user）**刻意不查 deleted_at**：软删项目的成员角色照旧解析得动，
    否则回收站里的项目谁都够不着、恢复成了死路。这个口子是有意的，边界全文见
    project_services.perms_for_user 的注释。
    """

    project_id: str


class ProjectDeleteIn(ProjectRefIn):
    # 与 adb_case_purge 同款逐字确认，只是前置到软删这一步：软删在 0098 之前不存在，
    # 「确认名称」从第一天就是它的一部分，不是硬删语义换软删后补的兼容层。
    confirm_name: str = Field(min_length=1, max_length=200)


class ProjectPurgeIn(ProjectRefIn):
    confirm_name: str = Field(min_length=1, max_length=200)


class ProjectRecycleIn(BaseModel):
    """回收站列表只认当前登录人（同 personal_recent_projects：路径不收 user_id）。"""

    current: int = 1
    size: int = 20


class RecycleProjectOut(BaseModel):
    id: str
    name: str
    description: str | None = None
    deleted_at: str | None = None
    deleted_by: str | None = None
    deleted_by_name: str | None = None
    my_role: str | None = None


@service(
    perm="project:delete", effect="destructive", name="project_delete",
    description="把项目放入回收站（软删：deleted_at 落时间戳，不物理删任何数据；"
                "已回收再删 403 与不存在同码；须逐字确认项目名）",
    http={"method": "POST", "path": "/projects/{project_id}/delete", "tags": ["iam"]},
    tool=False, resident=False,
)
async def project_delete(payload: ProjectDeleteIn, ctx) -> OkOut:
    """软删一个项目（6.3）。这是 0098 生命周期轴的新入口，不是「硬删改软删」——
    本仓此前根本没有任何项目删除端点（routes.py 手写路由只有成员 DELETE），没有旧语义可回归。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:delete")
    assert ctx.db is not None
    proj = (await ctx.db.execute(
        select(Project).where(Project.id == payload.project_id)
    )).scalar_one_or_none()
    if proj is None or proj.deleted_at is not None:
        # 与「不存在/非成员」同码同文案（ensure_member 口径）：回收站之外，删不掉的东西不存在。
        raise ApiError("forbidden", "无此项目权限", 403)
    if payload.confirm_name != proj.name:
        raise ApiError("name_mismatch", "确认名称与项目名不一致，未放入回收站", 409,
                       {"project_id": proj.id})
    proj.deleted_at = _now_naive()
    proj.deleted_by = ctx.user_id
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="project:delete", effect="destructive", name="project_purge",
    description="彻底删除回收站中的项目（物理删行，不可恢复；只有回收站里的项目能到这里；"
                "须逐字确认项目名）",
    http={"method": "POST", "path": "/projects/{project_id}/purge", "tags": ["iam"]},
    tool=False, resident=False,
)
async def project_purge(payload: ProjectPurgeIn, ctx) -> OkOut:
    """回收站出口：只有软删过的项目能到这里，且必须逐字确认名称（adb_case_purge 同款）。

    有意不拦「项目下还有资产」：级联清库是另一条量级的改动（每域都要引用反查 + 孤儿行
    策略），0098 的口径是先让回收站可用、把风险交给逐字确认 + `project:delete`
    （MEMBER 被 `-*:delete` 拒掉）两层兜。这条要在评审里被看见，不是遗漏。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:delete")
    assert ctx.db is not None
    proj = (await ctx.db.execute(
        select(Project).where(Project.id == payload.project_id)
    )).scalar_one_or_none()
    if proj is None:
        raise ApiError("forbidden", "无此项目权限", 403)
    if proj.deleted_at is None:
        raise ApiError("not_recycled", "只能彻底删除回收站里的项目：请先放入回收站", 409,
                       {"project_id": proj.id})
    if payload.confirm_name != proj.name:
        raise ApiError("name_mismatch", "确认名称与项目名不一致，未删除", 409,
                       {"project_id": proj.id})
    # project_member 与 project 之间没有库级外键（models.py 是裸 String(36) 弱关联），
    # 删项目行不会带走成员行。成员行是 iam 自己表里的东西，不留孤儿：显式清掉。
    # 其他域的资产行仍按上面写的口径不级联（逐域反查是另一条量级的改动）。
    await ctx.db.execute(delete(ProjectMember).where(ProjectMember.project_id == proj.id))
    await ctx.db.delete(proj)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="project:update", effect="write", name="project_restore",
    description="从回收站恢复项目（deleted_at/deleted_by 置回 NULL；恢复是写操作不是删除，"
                "所以挂 update 位——MEMBER 也能救回误删的项目；回收期间重名 → 409 不静默改名）",
    http={"method": "POST", "path": "/projects/{project_id}/restore", "tags": ["iam"]},
    resident=False,
)
async def project_restore(payload: ProjectRefIn, ctx) -> OkOut:
    """恢复 = 两列置回 NULL。名字唯一性没有库约束（create_project 的查重是应用层），
    回收期间同名新项目能建出来——同 adb_case_restore 的口径：409 说清楚，不静默改名。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:update")
    assert ctx.db is not None
    proj = (await ctx.db.execute(
        select(Project).where(Project.id == payload.project_id)
    )).scalar_one_or_none()
    if proj is None:
        raise ApiError("forbidden", "无此项目权限", 403)
    if proj.deleted_at is None:
        raise ApiError("not_recycled", "项目不在回收站", 409, {"project_id": proj.id})
    dup = (await ctx.db.execute(
        select(Project.id).where(Project.name == proj.name, Project.id != proj.id,
                                 Project.deleted_at.is_(None)).limit(1)
    )).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "回收期间这个名字已经被另一个项目占用：先处理它再恢复", 409,
                       {"name": proj.name, "name_exists": True})
    proj.deleted_at = None
    proj.deleted_by = None
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="auth:self", effect="read", name="project_recycle_list",
    description="我的回收站：我参与且被软删的项目（按删除时间倒序，页码分页带总数）",
    http={"method": "GET", "path": "/project-recycle", "tags": ["iam"]},
    dynamic_perm=True, tool=False, resident=False,
)
async def project_recycle_list(payload: ProjectRecycleIn, ctx) -> Page[RecycleProjectOut]:
    """回收站列表是**人面**的（perm auth:self + dynamic_perm，同 personal_recent_projects）。

    为什么不是项目面：软删的项目从 /projects 与 ensure_member 都消失了，"按项目看回收站"
    是个够不着的入口——人必须先能在列表里看见它。作用域 = 自己在 project_member 里有
    角色行的项目（系统管理员见全部）；恢复/彻底删除仍按项目面收权（见那两个服务）。
    """
    assert ctx.db is not None
    from app.modules.iam.project_services import _user_names_map

    if ctx.is_system_admin:
        # 管理员见全部。role_code 必须是**我自己**在那个项目里的角色（通常没有成员行），
        # 不能裸 join——否则 outerjoin 会把别人的角色行带出来冒充 my_role。
        stmt = (select(Project, ProjectMember.role_code)
                .outerjoin(ProjectMember, (ProjectMember.project_id == Project.id)
                           & (ProjectMember.user_id == ctx.user_id))
                .where(Project.deleted_at.is_not(None))
                .order_by(Project.deleted_at.desc(), Project.id.desc()))
    else:
        stmt = (select(Project, ProjectMember.role_code)
                .join(ProjectMember, ProjectMember.project_id == Project.id)
                .where(ProjectMember.user_id == ctx.user_id, Project.deleted_at.is_not(None))
                .order_by(Project.deleted_at.desc(), Project.id.desc()))
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    # paginate_page 对多列 select 走 .all() 分支：items 里是 (Project, role_code) 行元组。
    names = await _user_names_map(ctx.db, [r[0].deleted_by for r in page.items])
    out = [RecycleProjectOut(
        id=p.id, name=p.name, description=p.description,
        deleted_at=_iso(p.deleted_at),
        deleted_by=p.deleted_by,
        deleted_by_name=names.get(p.deleted_by) if p.deleted_by else None,
        my_role=(role if role is not None
                 else ("SYSTEM_ADMIN" if ctx.is_system_admin else None)),
    ) for p, role in page.items]
    return Page(items=out, next_cursor=None, total=page.total)
