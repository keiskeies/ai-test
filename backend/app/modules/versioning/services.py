"""项目版本 @service（D295）。"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import column, func, select, table
from sqlalchemy import update as sa_update
from sqlalchemy.exc import IntegrityError

from app.core.errors import ApiError, OkOut, Page, paginate_page
from app.core.service import ServiceResult, ensure_project_access, service

# 默认版本那一行的字面量住在 core（创建路径也要用它，而 core 不许认识本模块 —— 契约 2）。
# 这里反向读同一份：两条创建路径（读时惰性建 / 创建资产时发现没有）必须造出**同一个**东西，
# 否则 `tests/test_d295_project_versions.py` 钉的 `description == "系统默认版本"` 会按入口分叉。
from app.core.versioning import DEFAULT_VERSION_DESCRIPTION, DEFAULT_VERSION_NAME
from app.modules.versioning import schemas
from app.modules.versioning.models import ProjectVersion, ProjectVersionSetting

APP_USER = table("app_user", column("id"), column("name"), column("account"))
# 五类带 version_id 的资产。status 列一起选进来：版本视图要区分「含回收站」与「在库」——
# 回收站里的用例不是「这个版本的内容」，但恢复后仍然需要这个版本存在（所以删除拦截用含回收站的口径）。
ASSET_TABLES = {
    "functional_case": table("functional_case", column("id"), column("project_id"),
                             column("version_id"), column("status")),
    "scenario": table("scenario", column("id"), column("project_id"),
                      column("version_id"), column("status")),
    "api_definition": table("api_definition", column("id"), column("project_id"),
                            column("version_id"), column("status")),
    "api_case": table("api_case", column("id"), column("project_id"),
                      column("version_id"), column("status")),
    "perf_case": table("perf_case", column("id"), column("project_id"),
                       column("version_id"), column("status")),
}

# 版本视图的展示顺序与跳转目标。接口用例没有独立列表页（在定义详情里看）→ route=None，
# 前端就不画「去查看」链接——画一个跳到不存在的列表等于把「没做」演成「做好了」。
ASSET_META: tuple[tuple[str, str, str | None], ...] = (
    ("functional_case", "功能用例", "/functional/cases"),
    ("scenario", "场景", "/scene"),
    ("api_definition", "接口定义", "/api"),
    ("api_case", "接口用例", None),
    ("perf_case", "性能用例", "/performance-cases"),
)


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).astimezone(UTC).isoformat()


async def _ensure_default(db, project_id: str) -> ProjectVersion:
    existing = (await db.execute(select(ProjectVersion).where(
        ProjectVersion.project_id == project_id).order_by(ProjectVersion.created_at).limit(1)
    )).scalar_one_or_none()
    if existing is not None:
        return existing
    v = ProjectVersion(project_id=project_id, name=DEFAULT_VERSION_NAME,
                       description=DEFAULT_VERSION_DESCRIPTION,
                       status="open", latest=True)
    db.add(v)
    try:
        await db.commit()
    except IntegrityError:
        # 冷启动竞态：顶栏的 options 与页面的 list 会同时打到这里，两个事务都先 SELECT 到空、
        # 各自 INSERT v1.0.0，第二个撞 uq_project_version_name。回滚自己那次 INSERT，
        # 让另一条先到的一赢——两条走的是同一条读路径，赢家是谁不重要，答案得是同一份。
        # rollback 结束当前事务，MySQL 下一次 SELECT 是**新快照**，能看到别人已提交的那一条。
        await db.rollback()
        raced = (await db.execute(select(ProjectVersion).where(
            ProjectVersion.project_id == project_id).order_by(ProjectVersion.created_at).limit(1)
        )).scalar_one_or_none()
        if raced is None:
            raise
        return raced
    return v


async def _version(db, project_id: str, version_id: str) -> ProjectVersion:
    v = (await db.execute(select(ProjectVersion).where(
        ProjectVersion.id == version_id, ProjectVersion.project_id == project_id))).scalar_one_or_none()
    if v is None:
        raise ApiError("not_found", "版本不存在", 404, {"version_id": version_id})
    return v


async def _usage(db, project_id: str, version_id: str) -> dict[str, int]:
    out: dict[str, int] = {}
    for name, tbl in ASSET_TABLES.items():
        out[name] = int((await db.execute(select(func.count()).select_from(tbl).where(
            tbl.c.project_id == project_id, tbl.c.version_id == version_id))).scalar_one())
    return out


async def _live_usage(db, project_id: str, version_id: str) -> dict[str, int]:
    """在库计数：排除回收站。与 `_usage`（删除拦截用的含回收站口径）分开两个函数，
    而不是加个参数——两个口径服务两件事，混在一起早晚有人传错。"""
    out: dict[str, int] = {}
    for name, tbl in ASSET_TABLES.items():
        out[name] = int((await db.execute(
            select(func.count()).select_from(tbl).where(
                tbl.c.project_id == project_id,
                tbl.c.version_id == version_id,
                tbl.c.status != "recycled")
        )).scalar_one())
    return out


async def _out(db, v: ProjectVersion, usage: dict[str, int] | None = None) -> schemas.VersionOut:
    name = None
    if v.create_user:
        name = (await db.execute(select(APP_USER.c.name).where(
            APP_USER.c.id == v.create_user))).scalar_one_or_none()
    usage = usage or await _usage(db, v.project_id, v.id)
    return schemas.VersionOut(
        id=v.id, project_id=v.project_id, name=v.name, description=v.description,
        status=v.status, latest=bool(v.latest),
        publish_time=_iso(v.publish_time), start_time=_iso(v.start_time),
        end_time=_iso(v.end_time), create_user=v.create_user,
        create_user_name=str(name) if name else None,
        usage_count=sum(usage.values()), created_at=_iso(v.created_at),
        updated_at=_iso(v.updated_at),
    )


async def _set_latest(db, project_id: str, version_id: str) -> None:
    await db.execute(sa_update(ProjectVersion).where(
        ProjectVersion.project_id == project_id).values(latest=False))
    await db.execute(sa_update(ProjectVersion).where(
        ProjectVersion.id == version_id).values(latest=True, status="open"))


@service(perm="project:version:read", effect="read", name="version_list",
         description="列出项目版本（含资产引用数；无版本时自动建 v1.0.0）",
         http={"method": "GET", "path": "/project-versions", "tags": ["versioning"]})
async def version_list(payload: schemas.VersionListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:version:read")
    assert ctx.db is not None
    await _ensure_default(ctx.db, payload.project_id)
    stmt = select(ProjectVersion).where(ProjectVersion.project_id == payload.project_id)
    if payload.keyword and payload.keyword.strip():
        stmt = stmt.where(ProjectVersion.name.like("%" + payload.keyword.strip() + "%"))
    if not payload.include_closed:
        stmt = stmt.where(ProjectVersion.status == "open")
    if payload.status:
        stmt = stmt.where(ProjectVersion.status == payload.status)
    if payload.create_user:
        stmt = stmt.where(ProjectVersion.create_user == payload.create_user)
    col = getattr(ProjectVersion, payload.order_by)
    order = col.asc() if payload.order_dir == "asc" else col.desc()
    stmt = stmt.order_by(ProjectVersion.latest.desc(), order, ProjectVersion.id)
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    items = [await _out(ctx.db, v) for v in page.items]
    return Page(items=items, next_cursor=None, total=page.total)


@service(perm="project:version:read", effect="read", name="version_get",
         description="版本详情",
         http={"method": "GET", "path": "/project-versions/{version_id}", "tags": ["versioning"]})
async def version_get(payload: schemas.VersionGetIn, ctx) -> schemas.VersionOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:version:read")
    assert ctx.db is not None
    return await _out(ctx.db, await _version(ctx.db, payload.project_id, payload.version_id))


@service(perm="project:version:read", effect="read", name="version_overview",
         description="版本视图：该版本下五类资产的计数（含回收站与在库两个口径）",
         http={"method": "GET", "path": "/project-versions/{version_id}/overview",
               "tags": ["versioning"]})
async def version_overview(payload: schemas.VersionGetIn, ctx) -> schemas.VersionOverviewOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:version:read")
    assert ctx.db is not None
    v = await _version(ctx.db, payload.project_id, payload.version_id)
    usage = await _usage(ctx.db, payload.project_id, v.id)
    live = await _live_usage(ctx.db, payload.project_id, v.id)
    assets = [schemas.VersionAssetOut(key=k, label=label, count=usage.get(k, 0),
                                      live_count=live.get(k, 0), route=route)
              for k, label, route in ASSET_META]
    return schemas.VersionOverviewOut(
        version=await _out(ctx.db, v, usage),
        assets=assets,
        total=sum(usage.values()),
        live_total=sum(live.values()),
    )


@service(perm="project:version:create", effect="write", name="version_create",
         description="新建版本（同名 409；latest=true 时先清掉其它最新版）",
         http={"method": "POST", "path": "/project-versions", "tags": ["versioning"], "status": 201})
async def version_create(payload: schemas.VersionCreateIn, ctx) -> schemas.VersionOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:version:create")
    assert ctx.db is not None
    dup = (await ctx.db.execute(select(ProjectVersion.id).where(
        ProjectVersion.project_id == payload.project_id,
        ProjectVersion.name == payload.name))).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "版本名已存在", 409, {"name": payload.name})
    v = ProjectVersion(
        project_id=payload.project_id, name=payload.name, description=payload.description,
        status=payload.status, latest=False, publish_time=payload.publish_time,
        start_time=payload.start_time, end_time=payload.end_time, create_user=ctx.user_id,
    )
    ctx.db.add(v)
    await ctx.db.flush()
    if payload.latest:
        await _set_latest(ctx.db, payload.project_id, v.id)
        v.latest = True
    await ctx.db.commit()
    return await _out(ctx.db, v)


@service(perm="project:version:update", effect="write", name="version_update",
         description="更新版本；latest=true 会切换项目最新版",
         http={"method": "PATCH", "path": "/project-versions/{version_id}", "tags": ["versioning"]})
async def version_update(payload: schemas.VersionUpdateIn, ctx) -> schemas.VersionOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:version:update")
    assert ctx.db is not None
    v = await _version(ctx.db, payload.project_id, payload.version_id)
    if payload.name is not None and payload.name != v.name:
        dup = (await ctx.db.execute(select(ProjectVersion.id).where(
            ProjectVersion.project_id == payload.project_id,
            ProjectVersion.name == payload.name,
            ProjectVersion.id != v.id))).scalar_one_or_none()
        if dup is not None:
            raise ApiError("conflict", "版本名已存在", 409, {"name": payload.name})
        v.name = payload.name
    if payload.description_set:
        v.description = payload.description
    if payload.status is not None:
        v.status = payload.status
    if payload.publish_time_set:
        v.publish_time = payload.publish_time
    if payload.start_time_set:
        v.start_time = payload.start_time
    if payload.end_time_set:
        v.end_time = payload.end_time
    if payload.latest is True:
        await _set_latest(ctx.db, payload.project_id, v.id)
        v.latest = True
    elif payload.latest is False:
        v.latest = False
    await ctx.db.commit()
    return await _out(ctx.db, v)


@service(perm="project:version:update", effect="write", name="version_set_latest",
         description="设为项目最新版本（同时 open）",
         http={"method": "POST", "path": "/project-versions/{version_id}/set-latest",
               "tags": ["versioning"]})
async def version_set_latest(payload: schemas.VersionGetIn, ctx) -> schemas.VersionOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:version:update")
    assert ctx.db is not None
    v = await _version(ctx.db, payload.project_id, payload.version_id)
    await _set_latest(ctx.db, payload.project_id, v.id)
    await ctx.db.commit()
    return await _out(ctx.db, v)


@service(perm="project:version:delete", effect="destructive", name="version_delete",
         description="删除版本（最新版/仍有资产引用 409，不做隐含级联）",
         http={"method": "POST", "path": "/project-versions/{version_id}/delete",
               "tags": ["versioning"]})
async def version_delete(payload: schemas.VersionDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:version:delete")
    assert ctx.db is not None
    v = await _version(ctx.db, payload.project_id, payload.version_id)
    if v.latest:
        raise ApiError("conflict", "最新版本不能删除，请先把其它版本设为最新", 409)
    usage = await _usage(ctx.db, payload.project_id, v.id)
    if sum(usage.values()):
        raise ApiError("version_in_use", "版本仍被资产引用，不能删除", 409, usage)
    await ctx.db.delete(v)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(perm="project:version:read", effect="read", name="version_delete_check",
         description="删除前预检（最新版/被引用会拦，先把原因与用量摊开）",
         http={"method": "GET", "path": "/project-versions/{version_id}/delete-check",
               "tags": ["versioning"]})
async def version_delete_check(payload: schemas.VersionGetIn,
                               ctx) -> schemas.VersionDeleteCheckOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:version:read")
    assert ctx.db is not None
    v = await _version(ctx.db, payload.project_id, payload.version_id)
    usage = await _usage(ctx.db, payload.project_id, v.id)
    blockers: list[str] = []
    if v.latest:
        blockers.append("latest")
    if sum(usage.values()):
        blockers.append("in_use")
    return schemas.VersionDeleteCheckOut(
        version_id=v.id, can_delete=not blockers, latest=bool(v.latest),
        in_use=bool(sum(usage.values())), blockers=blockers,
        usage=schemas.VersionUsageOut(version_id=v.id, total=sum(usage.values()), **usage))


@service(perm="project:version:read", effect="read", name="version_usage",
         description="版本资产引用数（功能用例/场景/接口定义/接口用例/性能用例）",
         http={"method": "GET", "path": "/project-versions/{version_id}/usage",
               "tags": ["versioning"]})
async def version_usage(payload: schemas.VersionGetIn, ctx) -> schemas.VersionUsageOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:version:read")
    assert ctx.db is not None
    v = await _version(ctx.db, payload.project_id, payload.version_id)
    usage = await _usage(ctx.db, v.project_id, v.id)
    return schemas.VersionUsageOut(version_id=v.id, total=sum(usage.values()), **usage)


@service(perm="project:version:read", effect="read", name="version_options",
         description="版本下拉选项（只列 open；项目关闭版本管理时回空）",
         http={"method": "GET", "path": "/project-version-options", "tags": ["versioning"]})
async def version_options(payload: schemas.VersionOptionsIn, ctx) -> list[schemas.VersionOptionOut]:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:version:read")
    assert ctx.db is not None
    # 「启用版本管理」开关兑现它自己的承诺（版本管理页那句 tooltip：关闭后，资产表单不再显示
    # 版本下拉）。此前这个标志只有管理页自己读，关掉之后那些下拉一个都不消失——开关成了摆设。
    # 在这里回空而不是各消费点各读一次标志：消费点的既有约定就是「候选为空 = 不画这个控件」
    # （shell.tsx 的 opts.length===0、各页 versionOpts.length>0），一处改完全站生效。
    # 只影响「候选」，不动数据：已有行的 version_id 与出参 version_name 一律保留。
    setting = await ctx.db.get(ProjectVersionSetting, payload.project_id)
    if setting is not None and not setting.enabled:
        return []
    await _ensure_default(ctx.db, payload.project_id)
    rows = (await ctx.db.execute(select(ProjectVersion).where(
        ProjectVersion.project_id == payload.project_id,
        ProjectVersion.status == "open",
    ).order_by(ProjectVersion.latest.desc(), ProjectVersion.created_at.desc()))).scalars().all()
    return [schemas.VersionOptionOut(id=v.id, name=v.name, latest=bool(v.latest)) for v in rows]


@service(perm="project:version:read", effect="read", name="version_enable_get",
         description="版本管理是否启用（默认启用）",
         http={"method": "GET", "path": "/project-version-enable", "tags": ["versioning"]})
async def version_enable_get(payload: schemas.VersionOptionsIn, ctx) -> schemas.VersionEnableOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:version:read")
    assert ctx.db is not None
    row = await ctx.db.get(ProjectVersionSetting, payload.project_id)
    return schemas.VersionEnableOut(project_id=payload.project_id,
                                    enabled=True if row is None else bool(row.enabled))


@service(perm="project:version:update", effect="write", name="version_enable_set",
         description="启用/关闭项目版本管理",
         http={"method": "POST", "path": "/project-version-enable", "tags": ["versioning"]})
async def version_enable_set(payload: schemas.VersionEnableIn, ctx) -> schemas.VersionEnableOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("project:version:update")
    assert ctx.db is not None
    row = await ctx.db.get(ProjectVersionSetting, payload.project_id)
    if row is None:
        row = ProjectVersionSetting(project_id=payload.project_id, enabled=payload.enabled)
        ctx.db.add(row)
    else:
        row.enabled = payload.enabled
    await ctx.db.commit()
    return schemas.VersionEnableOut(project_id=payload.project_id, enabled=payload.enabled)
