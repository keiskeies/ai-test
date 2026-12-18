"""跨项目公共用例库 @service（D294）。

库是跨项目资产：public 全项目可读，restricted 仅授权项目可读，写/授权只归库所属项目。
条目是从源项目 functional_case 复制的快照，不持活引用；复制回当前项目是真实写入
functional_case（新 num、新 id、来源写在 description 末尾，不新增列）。

跨域纪律与 functional/review 同款：functional_case / project / app_user 走表名反射，
模板与取号走 REGISTRY 内部服务，零横向 import。
"""
from __future__ import annotations

import json
from datetime import UTC, datetime

from sqlalchemy import column, func, or_, select, table
from sqlalchemy import delete as sa_delete
from sqlalchemy import insert as sa_insert

from app.core.db import new_id
from app.core.errors import ApiError, OkOut, Page, paginate_page
from app.core.registry import REGISTRY
from app.core.service import ServiceResult, ensure_project_access, service
from app.modules.publiccase import schemas
from app.modules.publiccase.models import (
    VISIBILITY_PUBLIC,
    PublicCaseGrant,
    PublicCaseItem,
    PublicCaseLibrary,
)
from app.shared.tags import join_tags, split_tags

APP_USER = table("app_user", column("id"), column("name"))
PROJECT = table("project", column("id"), column("name"))
FUNCTIONAL_CASE = table(
    "functional_case",
    column("id"), column("project_id"), column("num"), column("module_id"),
    column("template_id"), column("name"), column("priority"), column("description"),
    column("precondition"), column("steps"), column("remark"), column("case_status"),
    column("status"), column("owner_id"), column("tags"), column("created_by"),
    column("updated_by"), column("created_at"), column("updated_at"),
)


# ══════════ 内部工具 ══════════
def _visible_condition(project_id: str):
    """当前项目可见 = 自己归属 / public / restricted 且授权过这个项目。"""
    return or_(
        PublicCaseLibrary.project_id == project_id,
        PublicCaseLibrary.visibility == VISIBILITY_PUBLIC,
        PublicCaseLibrary.id.in_(
            select(PublicCaseGrant.library_id).where(PublicCaseGrant.project_id == project_id)),
    )


async def _library(db, library_id: str) -> PublicCaseLibrary:
    row = (await db.execute(select(PublicCaseLibrary).where(
        PublicCaseLibrary.id == library_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "公共用例库不存在", 404, {"library_id": library_id})
    return row


async def _visible_library(db, library_id: str, project_id: str) -> PublicCaseLibrary:
    """读面统一走这里：不存在的库与未授权的库同码，不泄露存在性。"""
    row = (await db.execute(select(PublicCaseLibrary).where(
        PublicCaseLibrary.id == library_id, _visible_condition(project_id)))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "公共用例库不存在或未授权", 404, {"library_id": library_id})
    return row


def _assert_owner(lib: PublicCaseLibrary, project_id: str) -> None:
    """写/授权门：public 也只是可读，跨项目写一律 403。"""
    if lib.project_id != project_id:
        raise ApiError("forbidden", "只有库所属项目成员可写/授权", 403,
                       {"library_id": lib.id, "owner_project_id": lib.project_id})


async def _user_names(db, ids: set[str | None]) -> dict[str, str]:
    real = {i for i in ids if i}
    if not real:
        return {}
    rows = (await db.execute(select(APP_USER.c.id, APP_USER.c.name).where(
        APP_USER.c.id.in_(real)))).all()
    return {r.id: r.name for r in rows}


def _steps(raw: str | None) -> list[dict]:
    if not raw:
        return []
    try:
        rows = json.loads(raw)
    except (TypeError, ValueError):
        return []
    return rows if isinstance(rows, list) else []


def _dump_steps(steps: list[schemas.CaseStep] | None) -> str | None:
    """编辑入参的 steps 落库形态：与 functional.services._dump_steps 同尺
    （只存真填过的行，两列全空不落库；空集 = None 不存 "[]"）。

    None = 没传（不改）；[] / 全空行 = 明确清空（落 None，回显 _steps 给 []）。
    """
    if steps is None:
        return None
    rows = [s.model_dump() for s in steps if s.desc.strip() or s.expected.strip()]
    return json.dumps(rows, ensure_ascii=False) if rows else None


def _item_out(i: PublicCaseItem, names: dict[str, str] | None = None) -> schemas.ItemOut:
    names = names or {}
    return schemas.ItemOut(
        id=i.id, library_id=i.library_id, case_name=i.case_name, priority=i.priority,
        description=i.description, precondition=i.precondition, remark=i.remark,
        steps=[schemas.CaseStep(desc=str(s.get("desc") or ""), expected=str(s.get("expected") or ""))
               for s in _steps(i.steps) if isinstance(s, dict)],
        case_status=i.case_status or "prepare", tags=split_tags(i.tags),
        source_project_id=i.source_project_id, source_case_id=i.source_case_id,
        added_by=i.added_by, added_by_name=names.get(i.added_by or ""),
        created_at=schemas.iso(i.created_at),
    )


async def _item_counts(db, library_ids: list[str]) -> dict[str, int]:
    if not library_ids:
        return {}
    rows = (await db.execute(select(PublicCaseItem.library_id, func.count()).where(
        PublicCaseItem.library_id.in_(library_ids)).group_by(PublicCaseItem.library_id))).all()
    return {lid: int(n) for lid, n in rows}


async def _grant_ids(db, library_id: str) -> list[str]:
    rows = (await db.execute(select(PublicCaseGrant.project_id).where(
        PublicCaseGrant.library_id == library_id).order_by(PublicCaseGrant.project_id))).scalars().all()
    return list(rows)


async def _library_out(db, lib: PublicCaseLibrary, viewer_project_id: str,
                       item_count: int = 0, names: dict[str, str] | None = None) -> schemas.LibraryOut:
    names = names or {}
    own = lib.project_id == viewer_project_id
    return schemas.LibraryOut(
        id=lib.id, project_id=lib.project_id, name=lib.name, description=lib.description,
        visibility=lib.visibility, item_count=item_count,
        created_by=lib.created_by, created_by_name=names.get(lib.created_by or ""),
        created_at=schemas.iso(lib.created_at), updated_at=schemas.iso(lib.updated_at),
        can_write=own, can_grant=own,
    )


async def _resolve_template(ctx, project_id: str):
    spec = REGISTRY.get("project_template_resolve")
    assert spec is not None, "project_meta 服务未注册"
    return await spec.handler(spec.model.model_validate({
        "project_id": project_id, "scene": "functional", "template_id": None,
    }), ctx)


async def _next_num(ctx, project_id: str) -> int:
    spec = REGISTRY.get("project_num_next")
    assert spec is not None, "取号服务未注册"
    out = await spec.handler(spec.model.model_validate({
        "project_id": project_id, "scene": "functional",
    }), ctx)
    return int(out.num)


# ══════════ 库 ══════════
@service(
    perm="publiccase:library:read", effect="read", name="public_library_list",
    description="列出当前项目可见的公共用例库（public 全可见 / restricted 需授权 / 自己归属）",
    http={"method": "GET", "path": "/public-libraries", "tags": ["publiccase"]},
)
async def public_library_list(payload: schemas.LibraryListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("publiccase:library:read")
    assert ctx.db is not None
    stmt = select(PublicCaseLibrary).where(_visible_condition(payload.project_id))
    if payload.keyword and payload.keyword.strip():
        kw = "%" + payload.keyword.strip().replace("%", "\\%").replace("_", "\\_") + "%"
        stmt = stmt.where(PublicCaseLibrary.name.like(kw) | PublicCaseLibrary.description.like(kw))
    stmt = stmt.order_by(PublicCaseLibrary.updated_at.desc(), PublicCaseLibrary.id.desc())
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    counts = await _item_counts(ctx.db, [lib.id for lib in page.items])
    names = await _user_names(ctx.db, {lib.created_by for lib in page.items})
    return Page(
        items=[await _library_out(ctx.db, lib, payload.project_id, counts.get(lib.id, 0), names)
               for lib in page.items],
        next_cursor=None, total=page.total,
    )


@service(
    perm="publiccase:library:read", effect="read", name="public_library_get",
    description="公共用例库详情（含授权项目名单；不可见与不存在同码）",
    http={"method": "GET", "path": "/public-libraries/{library_id}", "tags": ["publiccase"]},
)
async def public_library_get(payload: schemas.LibraryGetIn, ctx) -> schemas.LibraryDetailOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("publiccase:library:read")
    assert ctx.db is not None
    lib = await _visible_library(ctx.db, payload.library_id, payload.project_id)
    counts = await _item_counts(ctx.db, [lib.id])
    names = await _user_names(ctx.db, {lib.created_by})
    out = await _library_out(ctx.db, lib, payload.project_id, counts.get(lib.id, 0), names)
    return schemas.LibraryDetailOut(
        **out.model_dump(), granted_project_ids=await _grant_ids(ctx.db, lib.id))


@service(
    perm="publiccase:library:create", effect="write", name="public_library_create",
    description="新建公共用例库（归属当前项目；只有归属项目成员能写/授权）",
    http={"method": "POST", "path": "/public-libraries", "tags": ["publiccase"], "status": 201},
)
async def public_library_create(payload: schemas.LibraryCreateIn, ctx) -> schemas.LibraryDetailOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("publiccase:library:create")
    assert ctx.db is not None
    lib = PublicCaseLibrary(
        project_id=payload.project_id, name=payload.name, description=payload.description,
        visibility=payload.visibility, created_by=ctx.user_id)
    ctx.db.add(lib)
    await ctx.db.commit()
    names = await _user_names(ctx.db, {ctx.user_id})
    out = await _library_out(ctx.db, lib, payload.project_id, 0, names)
    return schemas.LibraryDetailOut(**out.model_dump(), granted_project_ids=[])


@service(
    perm="publiccase:library:update", effect="write", name="public_library_update",
    description="更新公共用例库（仅归属项目成员；可改名称/描述/可见范围）",
    http={"method": "PATCH", "path": "/public-libraries/{library_id}", "tags": ["publiccase"]},
)
async def public_library_update(payload: schemas.LibraryUpdateIn, ctx) -> schemas.LibraryOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("publiccase:library:update")
    assert ctx.db is not None
    lib = await _library(ctx.db, payload.library_id)
    _assert_owner(lib, payload.project_id)
    if payload.name is not None:
        lib.name = payload.name
    if payload.description_set:
        lib.description = payload.description
    if payload.visibility is not None:
        lib.visibility = payload.visibility
    await ctx.db.commit()
    counts = await _item_counts(ctx.db, [lib.id])
    names = await _user_names(ctx.db, {lib.created_by})
    return await _library_out(ctx.db, lib, payload.project_id, counts.get(lib.id, 0), names)


@service(
    perm="publiccase:library:delete", effect="destructive", name="public_library_delete",
    description="删除公共用例库（仅归属项目成员；同事务清净条目与授权）",
    http={"method": "DELETE", "path": "/public-libraries/{library_id}", "tags": ["publiccase"]},
)
async def public_library_delete(payload: schemas.LibraryDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("publiccase:library:delete")
    assert ctx.db is not None
    lib = await _library(ctx.db, payload.library_id)
    _assert_owner(lib, payload.project_id)
    await ctx.db.execute(sa_delete(PublicCaseItem).where(PublicCaseItem.library_id == lib.id))
    await ctx.db.execute(sa_delete(PublicCaseGrant).where(PublicCaseGrant.library_id == lib.id))
    await ctx.db.delete(lib)
    await ctx.db.commit()
    return OkOut()


@service(
    perm="publiccase:library:grant", effect="write", name="public_library_grant",
    description="全量替换 restricted 库的可读项目名单（仅归属项目成员）",
    http={"method": "POST", "path": "/public-libraries/{library_id}/grant", "tags": ["publiccase"]},
)
async def public_library_grant(payload: schemas.GrantIn, ctx) -> schemas.GrantOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("publiccase:library:grant")
    assert ctx.db is not None
    lib = await _library(ctx.db, payload.library_id)
    _assert_owner(lib, payload.project_id)
    ids = list(dict.fromkeys(payload.project_ids))
    if ids:
        found = set((await ctx.db.execute(select(PROJECT.c.id).where(
            PROJECT.c.id.in_(ids)))).scalars().all())
        missing = [p for p in ids if p not in found]
        if missing:
            raise ApiError("invalid_project", "授权项目不存在", 422, {"project_ids": missing})
    await ctx.db.execute(sa_delete(PublicCaseGrant).where(PublicCaseGrant.library_id == lib.id))
    for pid in ids:
        ctx.db.add(PublicCaseGrant(library_id=lib.id, project_id=pid, created_by=ctx.user_id))
    await ctx.db.commit()
    return schemas.GrantOut(library_id=lib.id, granted_project_ids=ids)


# ══════════ 条目 ══════════
@service(
    perm="publiccase:item:read", effect="read", name="public_library_item_list",
    description="列出库内快照条目（可见范围按当前项目判定）",
    http={"method": "GET", "path": "/public-libraries/{library_id}/items", "tags": ["publiccase"]},
)
async def public_library_item_list(payload: schemas.ItemListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("publiccase:item:read")
    assert ctx.db is not None
    await _visible_library(ctx.db, payload.library_id, payload.project_id)
    stmt = select(PublicCaseItem).where(PublicCaseItem.library_id == payload.library_id) \
        .order_by(PublicCaseItem.created_at.desc(), PublicCaseItem.id.desc())
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    names = await _user_names(ctx.db, {i.added_by for i in page.items})
    return Page(items=[_item_out(i, names) for i in page.items],
                next_cursor=None, total=page.total)


@service(
    perm="publiccase:item:add", effect="write", name="public_library_item_add",
    description="从库所属项目的功能用例复制一份快照进库（源用例删除不影响快照）",
    http={"method": "POST", "path": "/public-libraries/{library_id}/items", "tags": ["publiccase"], "status": 201},
)
async def public_library_item_add(payload: schemas.ItemAddIn, ctx) -> schemas.ItemOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("publiccase:item:add")
    assert ctx.db is not None
    lib = await _library(ctx.db, payload.library_id)
    _assert_owner(lib, payload.project_id)
    src = (await ctx.db.execute(select(
        FUNCTIONAL_CASE.c.name, FUNCTIONAL_CASE.c.priority, FUNCTIONAL_CASE.c.description,
        FUNCTIONAL_CASE.c.precondition, FUNCTIONAL_CASE.c.steps, FUNCTIONAL_CASE.c.remark,
        FUNCTIONAL_CASE.c.case_status, FUNCTIONAL_CASE.c.tags,
    ).where(FUNCTIONAL_CASE.c.id == payload.case_id,
            FUNCTIONAL_CASE.c.project_id == lib.project_id,
            FUNCTIONAL_CASE.c.status == "normal"))).mappings().first()
    if src is None:
        raise ApiError("not_found", "源功能用例不存在", 404, {"case_id": payload.case_id})
    item = PublicCaseItem(
        library_id=lib.id, case_name=src["name"], priority=src["priority"],
        description=src["description"], precondition=src["precondition"], steps=src["steps"],
        remark=src["remark"], case_status=src["case_status"] or "prepare", tags=src["tags"],
        source_project_id=lib.project_id, source_case_id=payload.case_id, added_by=ctx.user_id,
    )
    ctx.db.add(item)
    await ctx.db.commit()
    names = await _user_names(ctx.db, {ctx.user_id})
    return _item_out(item, names)


@service(
    perm="publiccase:item:add", effect="write", name="public_library_batch_item_add",
    description="批量把功能用例复制成库快照（全有或全无：任一条源用例不存在/已回收，整批不写）",
    http={"method": "POST", "path": "/public-libraries/{library_id}/items/batch", "tags": ["publiccase"], "status": 200},
)
async def public_library_batch_item_add(payload: schemas.BatchItemAddIn, ctx) -> schemas.BatchItemAddOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("publiccase:item:add")
    assert ctx.db is not None
    if not payload.case_ids:
        raise ApiError("invalid", "case_ids 不能为空", 422)
    lib = await _library(ctx.db, payload.library_id)
    _assert_owner(lib, payload.project_id)
    # 全有或全无：先把全部源用例查回来，任一条缺失/已回收就整批 404（不写半截）。
    rows = (await ctx.db.execute(select(
        FUNCTIONAL_CASE.c.id, FUNCTIONAL_CASE.c.name, FUNCTIONAL_CASE.c.priority,
        FUNCTIONAL_CASE.c.description, FUNCTIONAL_CASE.c.precondition, FUNCTIONAL_CASE.c.steps,
        FUNCTIONAL_CASE.c.remark, FUNCTIONAL_CASE.c.case_status, FUNCTIONAL_CASE.c.tags,
    ).where(FUNCTIONAL_CASE.c.id.in_(payload.case_ids),
            FUNCTIONAL_CASE.c.project_id == lib.project_id,
            FUNCTIONAL_CASE.c.status == "normal"))).mappings().all()
    found = {r["id"]: r for r in rows}
    missing = [cid for cid in payload.case_ids if cid not in found]
    if missing:
        raise ApiError("not_found", "源功能用例不存在或已回收", 404, {"missing": missing})
    for cid in payload.case_ids:
        src = found[cid]
        ctx.db.add(PublicCaseItem(
            library_id=lib.id, case_name=src["name"], priority=src["priority"],
            description=src["description"], precondition=src["precondition"], steps=src["steps"],
            remark=src["remark"], case_status=src["case_status"] or "prepare", tags=src["tags"],
            source_project_id=lib.project_id, source_case_id=cid, added_by=ctx.user_id,
        ))
    await ctx.db.commit()
    return schemas.BatchItemAddOut(added=len(payload.case_ids))


@service(
    perm="publiccase:item:copy", effect="write", name="public_case_copy",
    description="把库条目复制成当前项目一条新的功能用例（新 num/id，来源写在描述末尾）",
    http={"method": "POST", "path": "/public-cases/{item_id}/copy", "tags": ["publiccase"], "status": 201},
)
async def public_case_copy(payload: schemas.ItemCopyIn, ctx) -> schemas.ItemCopyOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("publiccase:item:copy")
    # 真的往 functional_case 落一行，与直接用功能用例建用例同尺。
    ctx.require("functional:case:create")
    assert ctx.db is not None
    item = (await ctx.db.execute(select(PublicCaseItem).where(
        PublicCaseItem.id == payload.item_id))).scalar_one_or_none()
    if item is None:
        raise ApiError("not_found", "库条目不存在", 404, {"item_id": payload.item_id})
    lib = await _library(ctx.db, item.library_id)
    readable = (lib.project_id == payload.project_id
                or lib.visibility == VISIBILITY_PUBLIC
                or (await ctx.db.execute(select(PublicCaseGrant.id).where(
                    PublicCaseGrant.library_id == lib.id,
                    PublicCaseGrant.project_id == payload.project_id).limit(1))).first() is not None)
    if not readable:
        raise ApiError("not_found", "库条目不存在或未授权", 404, {"item_id": payload.item_id})

    resolved = await _resolve_template(ctx, payload.project_id)
    num = await _next_num(ctx, payload.project_id)
    trace = (f"来源：公共用例库「{lib.name}」/ 条目「{item.case_name}」"
             f"（源项目 {item.source_project_id}，源用例 {item.source_case_id}）")
    desc = (item.description or "").strip()
    description = desc + "\n\n" + trace if desc else trace
    new_id_ = new_id()
    now = datetime.now(UTC).replace(tzinfo=None)
    await ctx.db.execute(sa_insert(FUNCTIONAL_CASE).values(
        id=new_id_, project_id=payload.project_id, num=num, module_id=None,
        template_id=resolved.template_id, name=item.case_name, priority=item.priority,
        description=description, precondition=item.precondition, steps=item.steps,
        remark=item.remark, case_status=item.case_status or "prepare", status="normal",
        owner_id=None, tags=item.tags, created_by=ctx.user_id, updated_by=ctx.user_id,
        created_at=now, updated_at=now,
    ))
    await ctx.db.commit()
    return schemas.ItemCopyOut(case_id=new_id_, num=num, name=item.case_name)

# ══════════ 条目就地编辑 / 从库移除（缺口④，仅归属项目成员）══════════
# 口径与 public_library_item_add / public_case_copy 同款：写门 = _assert_owner（库归属项目），
# public 库也只是可读；MEMBER 角色带 *:delete deny，所以 delete 位的真边界是归属判定，
# 不是角色位（与 public_library_delete 同构）。
@service(
    perm="publiccase:item:update", effect="write", name="public_case_item_update",
    description="就地编辑一条库快照（仅归属项目成员；来源追踪列不可改）",
    http={"method": "PATCH", "path": "/public-cases/{item_id}", "tags": ["publiccase"]},
)
async def public_case_item_update(payload: schemas.ItemUpdateIn, ctx) -> schemas.ItemOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("publiccase:item:update")
    assert ctx.db is not None
    item = (await ctx.db.execute(select(PublicCaseItem).where(
        PublicCaseItem.id == payload.item_id))).scalar_one_or_none()
    if item is None:
        raise ApiError("not_found", "库条目不存在", 404, {"item_id": payload.item_id})
    lib = await _library(ctx.db, item.library_id)
    _assert_owner(lib, payload.project_id)
    # 三态哨兵（不带 = 不改、带值 = 改、带 null/[] = 清空）与 functional 同步口径：
    # _set 列用 description_set/precondition_set/remark_set 区分「没传」与「清空」。
    if payload.case_name is not None:
        item.case_name = payload.case_name
    if payload.priority is not None:
        item.priority = payload.priority
    if payload.description_set:
        item.description = payload.description
    if payload.precondition_set:
        item.precondition = payload.precondition
    if payload.steps is not None:
        # 空列表 = 明确清空：_dump_steps 给 None，直接赋值把旧步骤抹掉。
        item.steps = _dump_steps(payload.steps)
    if payload.remark_set:
        item.remark = payload.remark
    if payload.case_status is not None:
        item.case_status = payload.case_status
    if payload.tags is not None:
        item.tags = join_tags(payload.tags)
    await ctx.db.commit()
    names = await _user_names(ctx.db, {item.added_by})
    return _item_out(item, names)


@service(
    perm="publiccase:item:delete", effect="destructive", name="public_case_item_delete",
    description="从库移除一条快照（仅归属项目成员；已复制到各项目的用例不受影响）",
    http={"method": "DELETE", "path": "/public-cases/{item_id}", "tags": ["publiccase"]},
)
async def public_case_item_delete(payload: schemas.ItemDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("publiccase:item:delete")
    assert ctx.db is not None
    item = (await ctx.db.execute(select(PublicCaseItem).where(
        PublicCaseItem.id == payload.item_id))).scalar_one_or_none()
    if item is None:
        raise ApiError("not_found", "库条目不存在", 404, {"item_id": payload.item_id})
    lib = await _library(ctx.db, item.library_id)
    _assert_owner(lib, payload.project_id)
    await ctx.db.delete(item)
    await ctx.db.commit()
    return OkOut()
