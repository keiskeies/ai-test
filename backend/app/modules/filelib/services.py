"""文件库 / 附件 @service（D195）：目录树、仓库文件、附件链接。

**上传/下载不是 @service**（multipart/流式返回走不了注册表投影），住 `routes.py`；
本文件只做元数据与链接。blob 引用计数为 0 时删盘上字节（不留 MS 的空体死链）。
D397 追加两个内部只读服务（file_blob_meta / file_blob_resolve），供 env 证书配置经
REGISTRY 校验归属与读取字节；不暴露 HTTP/工具能力。
"""
from __future__ import annotations

import base64
from datetime import UTC, datetime

from sqlalchemy import column, func, select, table

from app.core.errors import ApiError, OkOut, Page, paginate_page
from app.core.service import ServiceResult, ensure_project_access, service
from app.modules.filelib import schemas
from app.modules.filelib.models import (
    STATUS_NORMAL,
    STATUS_RECYCLED,
    FileBlob,
    FileEntry,
    FileFolder,
    FileLink,
)
from app.modules.filelib.storage import (
    delete_key,
    guess_mime,
    open_path,
    safe_filename,
    save_bytes,
    sha256_of,
)
from app.shared.filter_registry import FieldDecl, ListViewFilter, register
from app.shared.reorder import ReorderIn, ReorderOut, reorder_subset, sort_key

APP_USER = table("app_user", column("id"), column("name"), column("account"))
BUG = table("defect", column("id"), column("project_id"))
# D639 ⑥：用例反查要读 num/name/status 三列（表名 join 不 import，契约 1）。
FUNCTIONAL_CASE = table("functional_case", column("id"), column("project_id"),
                        column("num"), column("name"), column("status"))

# D222：文件库列表的可筛面（D47-a 三件套铺到文件管理页）。字段来自列表实际 join 的
# file_entry + file_blob 两张表，全是真实列，白名单外 400 带本页清单。这些轴刻意不进条件组：
# - `folder_id` / `unfiled_only` 是左树目录轴（与条件组并行 AND，不是互相替代）；
# - `keyword` 是快捷搜索框（它本身就同时匹配文件名与描述，再进条件组会出现两套写法）；
# - `recycled` 是视图开关（正常/回收站同一端点）；`status` 随之不可筛；
# - `current` / `size` 是分页参数（`size` 作为 blob 大小的字段名在条件 JSON 里，不与
#   查询串的 page size 混淆——两者不在同一层）。
FILE_LIST_FILTER = ListViewFilter(
    view_type="file",
    label="文件库",
    fields={
        "name": FieldDecl(FileEntry.name, "text", "文件名", nullable=False),
        "description": FieldDecl(FileEntry.description, "text", "描述"),
        "tags": FieldDecl(FileEntry.tags, "text", "标签"),
        "version": FieldDecl(FileEntry.version, "number", "版本", nullable=False),
        "size": FieldDecl(FileBlob.size, "number", "文件大小", nullable=False),
        "mime": FieldDecl(FileBlob.mime, "text", "类型", nullable=False),
        "original_name": FieldDecl(FileBlob.original_name, "text", "原始文件名", nullable=False),
        "created_by": FieldDecl(FileEntry.created_by, "id", "上传人"),
        "updated_by": FieldDecl(FileEntry.updated_by, "id", "更新人"),
        "created_at": FieldDecl(FileEntry.created_at, "time", "创建时间", nullable=False),
        "updated_at": FieldDecl(FileEntry.updated_at, "time", "更新时间", nullable=False),
    },
)
register(FILE_LIST_FILTER)


async def _user_names(db, ids: set[str | None]) -> dict[str, str]:
    real = {i for i in ids if i}
    if not real:
        return {}
    rows = (await db.execute(select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(real)))).all()
    return {r.id: r.name for r in rows}


async def _folder(db, project_id: str, folder_id: str, *, include_recycled: bool = False) -> FileFolder:
    row = (await db.execute(select(FileFolder).where(
        FileFolder.id == folder_id, FileFolder.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "目录不存在", 404, {"folder_id": folder_id})
    if row.status == STATUS_RECYCLED and not include_recycled:
        raise ApiError("not_found", "目录不存在（在回收站）", 404, {"folder_id": folder_id})
    return row


async def _entry(db, project_id: str, file_id: str, *, include_recycled: bool = False) -> FileEntry:
    row = (await db.execute(select(FileEntry).where(
        FileEntry.id == file_id, FileEntry.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "文件不存在", 404, {"file_id": file_id})
    if row.status == STATUS_RECYCLED and not include_recycled:
        raise ApiError("not_found", "文件不存在（在回收站）", 404, {"file_id": file_id})
    return row


def _split_tags(raw: str | None) -> list[str]:
    return [t for t in (x.strip() for x in (raw or "").split(",")) if t]


def _join_tags(tags: list[str] | None) -> str | None:
    if not tags:
        return None
    out: list[str] = []
    for t in tags:
        t = t.strip()
        if t and t not in out:
            out.append(t)
    return ",".join(out) or None


async def _blob(db, project_id: str, blob_id: str) -> FileBlob:
    row = (await db.execute(select(FileBlob).where(
        FileBlob.id == blob_id, FileBlob.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "文件内容不存在", 404, {"blob_id": blob_id})
    return row


async def _blob_refs(db, blob_id: str) -> int:
    entries = int((await db.execute(select(func.count()).select_from(FileEntry).where(
        FileEntry.blob_id == blob_id))).scalar_one())
    links = int((await db.execute(select(func.count()).select_from(FileLink).where(
        FileLink.blob_id == blob_id))).scalar_one())
    return entries + links


async def _gc_blob(db, blob: FileBlob) -> None:
    if await _blob_refs(db, blob.id) == 0:
        delete_key(blob.storage_key)
        await db.delete(blob)


def _blob_out(b: FileBlob) -> schemas.FileBlobOut:
    return schemas.FileBlobOut(
        id=b.id, sha256=b.sha256, size=b.size, mime=b.mime,
        original_name=b.original_name, created_at=schemas.iso(b.created_at))


def _entry_out(e: FileEntry, b: FileBlob, names: dict[str, str]) -> schemas.FileEntryOut:
    return schemas.FileEntryOut(
        id=e.id, project_id=e.project_id, folder_id=e.folder_id, name=e.name,
        description=e.description, tags=_split_tags(e.tags), version=e.version,
        is_latest=e.is_latest, recycled=e.status == STATUS_RECYCLED,
        blob=_blob_out(b), created_by=e.created_by,
        created_by_name=names.get(e.created_by or ""), updated_at=schemas.iso(e.updated_at))


async def entry_detail(db, project_id: str, entry: FileEntry) -> schemas.FileEntryOut:
    b = await _blob(db, project_id, entry.blob_id)
    names = await _user_names(db, {entry.created_by})
    return _entry_out(entry, b, names)


async def _name_taken(db, project_id: str, folder_id: str | None, name: str,
                      exclude: str | None = None) -> bool:
    stmt = select(FileEntry.id).where(
        FileEntry.project_id == project_id, FileEntry.name == name,
        FileEntry.status == STATUS_NORMAL)
    stmt = stmt.where(FileEntry.folder_id.is_(None)) if folder_id is None \
        else stmt.where(FileEntry.folder_id == folder_id)
    if exclude:
        stmt = stmt.where(FileEntry.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


async def create_blob(db, *, project_id: str, data: bytes, filename: str,
                      created_by: str) -> FileBlob:
    """内容落盘 + blob 去重（不建仓库条目）。调用方 commit。"""
    sha = sha256_of(data)
    blob = (await db.execute(select(FileBlob).where(
        FileBlob.project_id == project_id, FileBlob.sha256 == sha))).scalar_one_or_none()
    if blob is None:
        _, key = save_bytes(project_id, data)
        blob = FileBlob(project_id=project_id, sha256=sha, size=len(data),
                        mime=guess_mime(filename), original_name=safe_filename(filename),
                        storage_key=key, created_by=created_by, created_at=datetime.now(UTC))
        db.add(blob)
        await db.flush()
    return blob


async def create_uploaded_entry(db, *, project_id: str, folder_id: str | None, name: str,
                                description: str | None, tags: list[str] | None,
                                data: bytes, filename: str, created_by: str) -> FileEntry:
    """上传路由调用：内容落盘 + blob 去重 + 仓库条目。调用方 commit。"""
    if folder_id:
        await _folder(db, project_id, folder_id)
    name = safe_filename(name or filename)
    if await _name_taken(db, project_id, folder_id, name):
        raise ApiError("conflict", "同目录下文件重名", 409, {"name": name})
    blob = await create_blob(db, project_id=project_id, data=data, filename=filename,
                             created_by=created_by)
    entry = FileEntry(project_id=project_id, folder_id=folder_id, blob_id=blob.id,
                      name=name, description=description, tags=_join_tags(tags),
                      root_id="", version=1, is_latest=True, status=STATUS_NORMAL,
                      created_by=created_by, updated_by=created_by)
    db.add(entry)
    await db.flush()
    entry.root_id = entry.id
    return entry


# ══════════ 目录树 ══════════
def _tree(nodes: list[FileFolder], counts: dict[str, int]) -> list[schemas.FolderNode]:
    by_id = {n.id: schemas.FolderNode(id=n.id, parent_id=n.parent_id, name=n.name,
                                      sort=n.sort, status=n.status,
                                      file_count=counts.get(n.id, 0)) for n in nodes}
    roots: list[schemas.FolderNode] = []
    for n in sorted(nodes, key=lambda x: (x.sort, x.name, x.id)):
        node = by_id[n.id]
        if n.parent_id and n.parent_id in by_id:
            by_id[n.parent_id].children.append(node)
        else:
            roots.append(node)
    return roots


@service(
    perm="file:folder:read", effect="read", name="file_folder_tree",
    description="文件库目录树（含每个目录的直属文件数；回收站另列）",
    http={"method": "GET", "path": "/file-folders/tree", "tags": ["file"]},
)
async def file_folder_tree(payload: schemas.FolderTreeIn, ctx) -> schemas.FolderTreeOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:folder:read")
    assert ctx.db is not None
    rows = (await ctx.db.execute(select(FileFolder).where(
        FileFolder.project_id == payload.project_id))).scalars().all()
    normal = [f for f in rows if f.status == STATUS_NORMAL]
    recycled = [f for f in rows if f.status == STATUS_RECYCLED]
    counts: dict[str, int] = {}
    if normal:
        cr = (await ctx.db.execute(select(FileEntry.folder_id, func.count()).where(
            FileEntry.project_id == payload.project_id,
            FileEntry.status == STATUS_NORMAL,
            FileEntry.folder_id.is_not(None)).group_by(FileEntry.folder_id))).all()
        counts = {fid: int(n) for fid, n in cr}
    return schemas.FolderTreeOut(
        tree=_tree(normal, counts),
        recycled=[schemas.FolderNode(id=f.id, parent_id=f.parent_id, name=f.name,
                                     sort=f.sort, status=f.status) for f in recycled]
        if payload.include_recycled else [])


async def _sibling_taken(db, project_id: str, parent_id: str | None, name: str,
                         exclude: str | None = None) -> bool:
    stmt = select(FileFolder.id).where(
        FileFolder.project_id == project_id, FileFolder.name == name,
        FileFolder.status == STATUS_NORMAL)
    stmt = stmt.where(FileFolder.parent_id.is_(None)) if parent_id is None \
        else stmt.where(FileFolder.parent_id == parent_id)
    if exclude:
        stmt = stmt.where(FileFolder.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


@service(
    perm="file:folder:create", effect="write", name="file_folder_create",
    description="新建文件库目录（同父重名 409）",
    http={"method": "POST", "path": "/file-folders", "tags": ["file"], "status": 201},
)
async def file_folder_create(payload: schemas.FolderCreateIn, ctx) -> schemas.FolderNode:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:folder:create")
    assert ctx.db is not None
    if payload.parent_id:
        await _folder(ctx.db, payload.project_id, payload.parent_id)
    if await _sibling_taken(ctx.db, payload.project_id, payload.parent_id, payload.name):
        raise ApiError("conflict", "同一父目录下名称已存在", 409, {"name": payload.name})
    f = FileFolder(project_id=payload.project_id, parent_id=payload.parent_id,
                   name=payload.name, sort=payload.sort)
    ctx.db.add(f)
    await ctx.db.commit()
    return schemas.FolderNode(id=f.id, parent_id=f.parent_id, name=f.name, sort=f.sort, status=f.status)


async def _would_cycle(db, project_id: str, folder_id: str, new_parent: str | None) -> bool:
    cur, guard = new_parent, 0
    while cur:
        if cur == folder_id:
            return True
        row = (await db.execute(select(FileFolder.parent_id).where(
            FileFolder.id == cur, FileFolder.project_id == project_id))).first()
        cur = row[0] if row else None
        guard += 1
        if guard > 10000:
            return True
    return False


@service(
    perm="file:folder:update", effect="write", name="file_folder_update",
    description="更新/移动文件库目录（防环、同父重名 409）",
    http={"method": "PATCH", "path": "/file-folders/{folder_id}", "tags": ["file"]},
)
async def file_folder_update(payload: schemas.FolderUpdateIn, ctx) -> schemas.FolderNode:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:folder:update")
    assert ctx.db is not None
    f = await _folder(ctx.db, payload.project_id, payload.folder_id)
    parent_id = f.parent_id
    if payload.parent_set:
        parent_id = payload.parent_id
        if parent_id:
            await _folder(ctx.db, payload.project_id, parent_id)
            if await _would_cycle(ctx.db, payload.project_id, f.id, parent_id):
                raise ApiError("cycle", "不能把目录移动到自己的子树里", 422, {"folder_id": f.id})
    name = payload.name if payload.name is not None else f.name
    if (payload.name is not None and payload.name != f.name) or payload.parent_set:
        if await _sibling_taken(ctx.db, payload.project_id, parent_id, name, exclude=f.id):
            raise ApiError("conflict", "同一父目录下名称已存在", 409, {"name": name})
    f.name, f.parent_id = name, parent_id
    if payload.sort is not None:
        f.sort = payload.sort
    await ctx.db.commit()
    return schemas.FolderNode(id=f.id, parent_id=f.parent_id, name=f.name, sort=f.sort, status=f.status)


async def _folder_child_counts(db, folder_id: str) -> tuple[int, int]:
    """目录的**正常态**子项数 (子目录数, 直属文件数)——「能不能回收」的唯一一处算法。

    只数 STATUS_NORMAL：回收站里的子项不算障碍（它们本来就等着被处理）。
    D681 把这把尺从单条 `file_folder_delete` 里提出来给批量口共用——两处若各写一份，
    迟早一份加了条件另一份忘了，届时批量比单条松（或反过来），而两处的 409 文案都还说
    自己在讲同一条规则。
    """
    kids = int((await db.execute(select(func.count()).select_from(FileFolder).where(
        FileFolder.parent_id == folder_id, FileFolder.status == STATUS_NORMAL))).scalar_one())
    files = int((await db.execute(select(func.count()).select_from(FileEntry).where(
        FileEntry.folder_id == folder_id, FileEntry.status == STATUS_NORMAL))).scalar_one())
    return kids, files


@service(
    perm="file:folder:delete", effect="destructive", name="file_folder_delete",
    description="目录放入回收站（有子目录或正常文件 → 409）",
    http={"method": "POST", "path": "/file-folders/{folder_id}/delete", "tags": ["file"]},
)
async def file_folder_delete(payload: schemas.FolderGetIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:folder:delete")
    assert ctx.db is not None
    f = await _folder(ctx.db, payload.project_id, payload.folder_id)
    kids, files = await _folder_child_counts(ctx.db, f.id)
    if kids or files:
        raise ApiError("folder_not_empty",
                       "目录下还有 " + str(kids) + " 个子目录、" + str(files) + " 个文件，不能回收",
                       409, {"folder_id": f.id, "children": kids, "files": files})
    f.status = STATUS_RECYCLED
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="file:folder:update", effect="write", name="file_folder_restore",
    description="从回收站恢复目录（父在回收站/同级重名 → 409）",
    http={"method": "POST", "path": "/file-folders/{folder_id}/restore", "tags": ["file"]},
)
async def file_folder_restore(payload: schemas.FolderGetIn, ctx) -> schemas.FolderNode:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:folder:update")
    assert ctx.db is not None
    f = await _folder(ctx.db, payload.project_id, payload.folder_id, include_recycled=True)
    if f.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "目录不在回收站", 404, {"folder_id": f.id})
    if f.parent_id:
        parent = await _folder(ctx.db, payload.project_id, f.parent_id, include_recycled=True)
        if parent.status == STATUS_RECYCLED:
            raise ApiError("parent_recycled", "父目录在回收站：先恢复父目录", 409, {"folder_id": f.id})
    if await _sibling_taken(ctx.db, payload.project_id, f.parent_id, f.name, exclude=f.id):
        raise ApiError("conflict", "回收期间同级出现了同名目录：先处理它再恢复", 409, {"name": f.name})
    f.status = STATUS_NORMAL
    await ctx.db.commit()
    return schemas.FolderNode(id=f.id, parent_id=f.parent_id, name=f.name, sort=f.sort, status=f.status)


@service(
    perm="file:folder:delete", effect="destructive", name="file_folder_purge",
    description="彻底删除目录（必须已回收且无子目录/文件；逐字确认名称）",
    http={"method": "POST", "path": "/file-folders/{folder_id}/purge", "tags": ["file"]},
    tool=False,
)
async def file_folder_purge(payload: schemas.FolderPurgeIn, ctx) -> schemas.FolderPurgeOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:folder:delete")
    assert ctx.db is not None
    f = await _folder(ctx.db, payload.project_id, payload.folder_id, include_recycled=True)
    if f.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "只能彻底删除回收站里的目录", 409, {"folder_id": f.id})
    if payload.confirm_name != f.name:
        raise ApiError("name_mismatch", "确认名称与目录名不一致，未删除", 409, {"folder_id": f.id})
    kids = int((await ctx.db.execute(select(func.count()).select_from(FileFolder).where(
        FileFolder.parent_id == f.id))).scalar_one())
    files = int((await ctx.db.execute(select(func.count()).select_from(FileEntry).where(
        FileEntry.folder_id == f.id))).scalar_one())
    if kids or files:
        raise ApiError("folder_not_empty", "目录下仍有子目录或文件，不能彻底删除", 409,
                       {"folder_id": f.id, "children": kids, "files": files})
    await ctx.db.delete(f)
    await ctx.db.commit()
    return schemas.FolderPurgeOut(ok=True, purged_folders=1)


# ══════════ 仓库文件 ══════════
@service(
    perm="file:file:read", effect="read", name="file_list",
    description="仓库文件列表（目录/关键词/回收站；页码分页）",
    http={"method": "GET", "path": "/files", "tags": ["file"]},
)
async def file_list(payload: schemas.FileListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:read")
    assert ctx.db is not None
    stmt = select(FileEntry, FileBlob).join(FileBlob, FileBlob.id == FileEntry.blob_id).where(
        FileEntry.project_id == payload.project_id,
        FileEntry.status == (STATUS_RECYCLED if payload.recycled else STATUS_NORMAL))
    if payload.unfiled_only:
        stmt = stmt.where(FileEntry.folder_id.is_(None))
    elif payload.folder_id:
        stmt = stmt.where(FileEntry.folder_id == payload.folder_id)
    if payload.keyword:
        kw = "%" + payload.keyword.replace("%", "\\%").replace("_", "\\_") + "%"
        stmt = stmt.where(FileEntry.name.like(kw) | FileEntry.description.like(kw))
    # D222：高级搜索条件组进同一个 WHERE（OR 组自带括号，吃不掉项目/目录/回收站谓词）。
    # 谓词写在 order_by 与 paginate_page 之前——total 与 items 吃同一份条件。
    stmt = stmt.where(FILE_LIST_FILTER.parse(payload.filter))
    stmt = stmt.order_by(*sort_key(FileEntry), FileEntry.created_at.desc(), FileEntry.id.desc())
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    rows = page.items
    names = await _user_names(ctx.db, {e.created_by for e, _ in rows})
    return Page(items=[_entry_out(e, b, names) for e, b in rows],
                next_cursor=None, total=page.total)


@service(
    perm="file:file:read", effect="read", name="file_get",
    description="仓库文件详情（元数据）",
    http={"method": "GET", "path": "/files/{file_id}", "tags": ["file"]},
)
async def file_get(payload: schemas.FileGetIn, ctx) -> schemas.FileEntryOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:read")
    assert ctx.db is not None
    e = await _entry(ctx.db, payload.project_id, payload.file_id)
    b = await _blob(ctx.db, payload.project_id, e.blob_id)
    names = await _user_names(ctx.db, {e.created_by})
    return _entry_out(e, b, names)


@service(
    perm="file:file:update", effect="write", name="file_sort",
    description="列表拖拽排序（ids 的先后即这些行在列表里的新顺序；只含本次可见的行）",
    http={"method": "POST", "path": "/files/sort", "tags": ["file"], "status": 200},
)
async def file_sort(payload: ReorderIn, ctx) -> ReorderOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:update")
    assert ctx.db is not None
    updated = await reorder_subset(
        ctx.db, FileEntry,
        (FileEntry.project_id == payload.project_id, FileEntry.status == STATUS_NORMAL),
        payload.ids)
    return ReorderOut(updated=updated)


@service(
    perm="file:file:update", effect="write", name="file_update",
    description="更新仓库文件元数据（改名/描述/标签/移动目录）",
    http={"method": "PATCH", "path": "/files/{file_id}", "tags": ["file"]},
)
async def file_update(payload: schemas.FileUpdateIn, ctx) -> schemas.FileEntryOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:update")
    assert ctx.db is not None
    e = await _entry(ctx.db, payload.project_id, payload.file_id)
    folder_id = e.folder_id
    if payload.folder_set:
        folder_id = payload.folder_id
        if folder_id:
            await _folder(ctx.db, payload.project_id, folder_id)
    name = payload.name if payload.name is not None else e.name
    if (payload.name is not None and payload.name != e.name) or payload.folder_set:
        if await _name_taken(ctx.db, payload.project_id, folder_id, name, exclude=e.id):
            raise ApiError("conflict", "同目录下文件重名", 409, {"name": name})
    e.name, e.folder_id = name, folder_id
    if payload.description is not None:
        e.description = payload.description
    if payload.tags is not None:
        e.tags = _join_tags(payload.tags)
    e.updated_by = ctx.user_id
    await ctx.db.commit()
    b = await _blob(ctx.db, payload.project_id, e.blob_id)
    names = await _user_names(ctx.db, {e.created_by})
    return _entry_out(e, b, names)


@service(
    perm="file:file:delete", effect="destructive", name="file_delete",
    description="仓库文件放入回收站",
    http={"method": "POST", "path": "/files/{file_id}/delete", "tags": ["file"]},
)
async def file_delete(payload: schemas.FileGetIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:delete")
    assert ctx.db is not None
    e = await _entry(ctx.db, payload.project_id, payload.file_id)
    e.status = STATUS_RECYCLED
    e.updated_by = ctx.user_id
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="file:file:update", effect="write", name="file_restore",
    description="从回收站恢复仓库文件（同目录重名 → 409）",
    http={"method": "POST", "path": "/files/{file_id}/restore", "tags": ["file"]},
)
async def file_restore(payload: schemas.FileGetIn, ctx) -> schemas.FileEntryOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:update")
    assert ctx.db is not None
    e = await _entry(ctx.db, payload.project_id, payload.file_id, include_recycled=True)
    if e.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "文件不在回收站", 404, {"file_id": e.id})
    if await _name_taken(ctx.db, payload.project_id, e.folder_id, e.name, exclude=e.id):
        raise ApiError("conflict", "回收期间同目录出现了同名文件：先处理它再恢复", 409, {"name": e.name})
    e.status = STATUS_NORMAL
    e.updated_by = ctx.user_id
    await ctx.db.commit()
    b = await _blob(ctx.db, payload.project_id, e.blob_id)
    names = await _user_names(ctx.db, {e.created_by})
    return _entry_out(e, b, names)


@service(
    perm="file:file:delete", effect="destructive", name="file_purge",
    description="彻底删除回收站文件（逐字确认名称；零引用时删盘上字节）",
    http={"method": "POST", "path": "/files/{file_id}/purge", "tags": ["file"]},
    tool=False,
)
async def file_purge(payload: schemas.FilePurgeIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:delete")
    assert ctx.db is not None
    e = await _entry(ctx.db, payload.project_id, payload.file_id, include_recycled=True)
    if e.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "只能彻底删除回收站里的文件", 409, {"file_id": e.id})
    if payload.confirm_name != e.name:
        raise ApiError("name_mismatch", "确认名称与文件名不一致，未删除", 409, {"file_id": e.id})
    b = await _blob(ctx.db, payload.project_id, e.blob_id)
    await ctx.db.delete(e)
    await ctx.db.flush()
    await _gc_blob(ctx.db, b)
    await ctx.db.commit()
    return OkOut(ok=True)


# ══════════ 版本历史（D639 ⑥）══════════
# 形状对齐 MS FileRepositoryController.selectFileVersion（GET fileVersion/{refId}）：
# 同根（root_id）的全部版本行倒序。MS 的版本行带 Git commitId/commitMessage；
# 本仓没有 Git 存储，版本行的可观测事实是「谁在什么时候传了哪份内容」——
# 出参如实给 version/上传人/时间/大小，不编造 commit 字段。


async def create_version_entry(db, *, project_id: str, file_id: str, data: bytes,
                               filename: str, created_by: str) -> FileEntry:
    """上传新版本：同根插新条目（version=旧+1），旧条目 is_latest=False。调用方 commit。

    与 create_uploaded_entry 的差别只在「根」：新上传 root_id=自己的 id、version=1；
    新版本沿用旧条目的 root_id，并把旧的最新标记摘掉。同名不拦（同根本来就该同名），
    目录/名字/描述/标签都继承旧条目——新版本是「同一份文件的新内容」，不是新文件。
    """
    old = await _entry(db, project_id, file_id)
    blob = await create_blob(db, project_id=project_id, data=data, filename=filename,
                             created_by=created_by)
    new = FileEntry(project_id=project_id, folder_id=old.folder_id, blob_id=blob.id,

                    name=old.name, description=old.description, tags=old.tags,
                    root_id=old.root_id, version=old.version + 1, is_latest=True,
                    status=STATUS_NORMAL, created_by=created_by, updated_by=created_by,
                    sort=old.sort)
    db.add(new)
    await db.flush()
    old.is_latest = False
    old.updated_by = created_by
    return new


@service(
    perm="file:file:read", effect="read", name="file_version_list",
    description="文件版本历史（同根全部版本，按版本号倒序；对齐 MS fileVersion/{refId}）",
    http={"method": "GET", "path": "/files/{file_id}/versions", "tags": ["file"]},
)
async def file_version_list(payload: schemas.FileVersionListIn,
                            ctx) -> schemas.FileVersionListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:read")
    assert ctx.db is not None
    e = await _entry(ctx.db, payload.project_id, payload.file_id)
    # 同根全部版本（含回收站的：版本链是审计面，回收不该让历史断档）。
    rows = (await ctx.db.execute(select(FileEntry).where(
        FileEntry.project_id == payload.project_id,
        FileEntry.root_id == e.root_id).order_by(FileEntry.version.desc()))).scalars().all()
    blobs = {b.id: b for b in (await ctx.db.execute(select(FileBlob).where(
        FileBlob.project_id == payload.project_id,
        FileBlob.id.in_({r.blob_id for r in rows})))).scalars().all()}
    names = await _user_names(ctx.db, {r.created_by for r in rows})
    return schemas.FileVersionListOut(items=[
        schemas.FileVersionOut(
            id=r.id, version=r.version, is_latest=r.is_latest, name=r.name,
            size=blobs[r.blob_id].size, mime=blobs[r.blob_id].mime,
            created_by=r.created_by, created_by_name=names.get(r.created_by or ""),
            created_at=schemas.iso(r.created_at))
        for r in rows if r.blob_id in blobs])


@service(
    perm="file:file:read", effect="read", name="file_relevance_case",
    description="文件被哪些用例引用（反查 file_link；对齐 MS relevance/case/{refId}）",
    http={"method": "GET", "path": "/files/{file_id}/relevance", "tags": ["file"]},
)
async def file_relevance_case(payload: schemas.FileRelevanceCaseIn,
                              ctx) -> schemas.FileRelevanceCaseListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:read")
    assert ctx.db is not None
    e = await _entry(ctx.db, payload.project_id, payload.file_id)
    # 「这个文件」= 同根全部版本的所有 blob：版本升级换新 blob，旧版本的引用不断链。
    root_rows = (await ctx.db.execute(select(FileEntry).where(
        FileEntry.project_id == payload.project_id,
        FileEntry.root_id == e.root_id))).scalars().all()
    blob_version = {r.blob_id: r.version for r in root_rows}
    if not blob_version:
        return schemas.FileRelevanceCaseListOut(items=[])
    links = (await ctx.db.execute(select(FileLink).where(
        FileLink.project_id == payload.project_id,
        FileLink.target_type == "functional_case",
        FileLink.blob_id.in_(list(blob_version))).order_by(FileLink.created_at))).scalars().all()
    if not links:
        return schemas.FileRelevanceCaseListOut(items=[])
    # 跨域取用例标题/编号走表名反射 join（services.py:38-39 同一先例，契约 1 不许 import）。
    case_rows = (await ctx.db.execute(select(FUNCTIONAL_CASE.c.id, FUNCTIONAL_CASE.c.num,
                                             FUNCTIONAL_CASE.c.name, FUNCTIONAL_CASE.c.status)
                                      .where(FUNCTIONAL_CASE.c.id.in_(
                                          {lnk.target_id for lnk in links})))).all()
    cases = {row[0]: row for row in case_rows}
    return schemas.FileRelevanceCaseListOut(items=[
        schemas.FileRelevanceCaseOut(
            link_id=lnk.id, case_id=lnk.target_id,
            case_num=cases[lnk.target_id][1] if lnk.target_id in cases else None,
            case_name=cases[lnk.target_id][2] if lnk.target_id in cases else None,
            case_status=cases[lnk.target_id][3] if lnk.target_id in cases else None,
            file_version=blob_version.get(lnk.blob_id, 1))
        for lnk in links if lnk.target_id in cases])


# ══════════ 批量动作（D681）══════════
# 四个口全部**全有或全无**：校验一趟走完、一次 commit 落盘，任何一条不过就整批不动。
# 每道校验都调单条动作用的同一个 helper（`_entry` / `_folder` / `_name_taken` / `_blob` /
# `_gc_blob`），不抄第二份——两份校验迟早分叉，而分叉的方向永远是「批量比单条松」。
# 与 MS 的差别写在本模块 schemas.py 的批量段注释里（它无事务、move 无 project_id 条件）。


def _uniq_or_422(ids: list[str], field: str) -> list[str]:
    """去重保序；有重复就 422 并指出是哪几个（同 `shared/reorder.py:66-69` 的口径）。

    不静默去重：「勾了两次同一条」和「勾了两条不同的」是两件事，去重会把前者演成成功。
    顺序保留 = 错误里的 id 顺序与用户提交的一致，排查时对得上号。
    """
    uniq = list(dict.fromkeys(ids))
    if len(uniq) != len(ids):
        dup = sorted({x for x in ids if ids.count(x) > 1})
        raise ApiError("validation_failed", field + " 里有重复 id", 422, {"duplicated": dup})
    return uniq


async def _entries_for_batch(db, project_id: str, ids: list[str], *,
                             include_recycled: bool, detail_field: str) -> list[FileEntry]:
    """按 id 批查**本项目内**的条目；任何一个取不到 → 404 且把所有缺的 id 一起带回。

    这是「全有或全无」的实现点，也是最要紧的那道安全闸：WHERE 里 `project_id` 与 `id IN`
    是**同一个条件**，所以跨项目的 id 物理上取不到行，和不存在同码。漏掉 project_id
    就是数据越权（本仓最严重的一类）——批量口最容易被写成「按 id 捞，捞到就动」，
    那等于给每个拿到 `file:file:*` 位的人开了一个改别项目文件的后门。
    MS 正是这么写的：move 的 UPDATE 只有 `id in (...)`（BaseFileMetadataMapper.xml:144-150）。

    `detail_field` 只影响 details 的键名（file_ids / folder_ids），让调用方不必猜哪个轴空了。
    """
    rows = (await db.execute(select(FileEntry).where(
        FileEntry.project_id == project_id,
        FileEntry.id.in_(ids)).order_by(FileEntry.id))).scalars().all()
    found = {r.id: r for r in rows}
    missing = [i for i in ids if i not in found
               or (found[i].status == STATUS_RECYCLED and not include_recycled)]
    if missing:
        raise ApiError("not_found", "文件不存在（或状态不符：正常态与回收态不可混用）", 404,
                       {detail_field: missing})
    # 返回顺序 = 调用方给的顺序（错误信息里的 id 顺序与提交顺序一致，排查时对得上号）
    return [found[i] for i in ids]


@service(
    perm="file:file:update", effect="write", name="file_batch_move",
    description="批量把仓库文件移动到目录（folder_id=null = 移到未分类，该字段必填；"
                "全有或全无：任一不存在/已回收/跨项目 → 404 整批不动；落点重名 → 409）",
    http={"method": "POST", "path": "/files/batch-move", "tags": ["file"]},
    tool=False,
)
async def file_batch_move(payload: schemas.FileBatchMoveIn, ctx) -> schemas.FileBatchOut:
    """D681：MS `POST /file/metadata/move` 的对应物（其 BATCH+MOVE 位守的那条）。

    与单条 `file_update` 移动那一半同口径：目标目录只验**存在与项目归属**（`_folder`），
    重名走 `_name_taken`（同目录同名 409）。跨项目的目标目录必须 404——否则「批量移动」
    成了往别人项目塞文件的后门。MS 的 move 恰好在两处都反着来：目标目录按主键取、
    取不到就**静默 no-op 返回 200**（FileMetadataService.java:233-248 那个包住整个方法体的
    `if (fileModule != null ...)`），而 UPDATE 语句没有 project_id 条件。

    `payload.folder_id` 是必填轴（无默认值，见 schemas.FileBatchMoveIn 的理由）：
    None 只可能来自「显式传了 null」= 移到未分类，于是这里可以直接赋值，
    不必再背一个 `folder_set` 开关去猜调用方的意思。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:update")
    assert ctx.db is not None
    ids = _uniq_or_422(payload.file_ids, "file_ids")
    folder_id = payload.folder_id
    # 先验落点再验行：落点不存在时「这 3 个文件都找不到」是假的诊断，真凶是那个目录 id。
    if folder_id:
        await _folder(ctx.db, payload.project_id, folder_id)
    rows = await _entries_for_batch(ctx.db, payload.project_id, ids,
                                    include_recycled=False, detail_field="file_ids")
    # 批内互撞：单条动作不可能造出「同一目录两个同名文件」，批量能——两个同名文件一起
    # 搬进同一个目录时，`_name_taken`（排除自己）对两条都放行，落库就是两行同名，
    # 而文件库靠「同目录唯一名」定位文件（`_name_taken` 自己就是这条规则的读者）。
    # 所以除了逐行查库，还得看这批里有没有第二行也要占同一个名字。
    seen: set[str] = set()
    clash: list[str] = []
    for r in rows:
        if r.folder_id == folder_id:
            continue  # 原地不动的行不参与本批的落点冲突（它占的名字没人来抢）
        if r.name in seen:
            clash.append(r.name)
            continue
        seen.add(r.name)
        if await _name_taken(ctx.db, payload.project_id, folder_id, r.name, exclude=r.id):
            clash.append(r.name)
    if clash:
        raise ApiError("conflict", "目标目录下已有同名文件（或这批里有同名文件）", 409,
                       {"folder_id": folder_id, "names": sorted(set(clash))})
    for r in rows:
        r.folder_id = folder_id
        r.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.FileBatchOut(ok=True, affected=len(rows))


@service(
    perm="file:file:delete", effect="destructive", name="file_batch_delete",
    description="批量把仓库文件放入回收站（全有或全无；任一不存在/已回收/跨项目 → 404 整批不动）",
    http={"method": "POST", "path": "/files/batch-delete", "tags": ["file"]},
    tool=False,
)
async def file_batch_delete(payload: schemas.FileBatchDeleteIn, ctx) -> schemas.FileBatchOut:
    """D681：MS `POST /file/metadata/delete/batch` 的对应物（BATCH+DELETE 位守的那条）。

    语义与单条 `file_delete` 一致 = **放入回收站**（软删），不是 MS 那种一层硬删：
    MS 的 `deleteBatch` 是个 forEach，逐条走 `deleteFile`（四次物理删 + 删对象存储），
    而且那条循环**没有事务**（FileMetadataService.java:221-227，类上无 @Transactional），
    第 k 条炸了前 k-1 条已经没了。我方把批量删除做成可逆的回收，正是为了让
    「点错了一整批」这件事有解。彻底删除是另一个口（file_batch_purge）。

    已在回收站的文件按 404 处理（`_entry` 的同一条规则）：它对这批操作来说与不存在等价，
    而且「已经回收了」不该被算成一次成功的回收。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:delete")
    assert ctx.db is not None
    ids = _uniq_or_422(payload.file_ids, "file_ids")
    rows = await _entries_for_batch(ctx.db, payload.project_id, ids,
                                    include_recycled=False, detail_field="file_ids")
    for r in rows:
        r.status = STATUS_RECYCLED
        r.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.FileBatchOut(ok=True, affected=len(rows))


@service(
    perm="file:file:delete", effect="destructive", name="file_batch_purge",
    description="批量彻底删除回收站文件（file_ids 与 confirm_names 逐位对齐；"
                "全有或全无：状态不对/确认名不符/跨项目 → 409|404 一个都不删；零引用时删盘上字节）",
    http={"method": "POST", "path": "/files/batch-purge", "tags": ["file"]},
    tool=False,
)
async def file_batch_purge(payload: schemas.FileBatchPurgeIn, ctx) -> schemas.FileBatchOut:
    """D681：MS 那一档硬删的批量口（MS 的 delete/batch 本身就是硬删，我方拆成两层后的第二层）。

    三道校验全部**先做完再动手**：状态（必须已回收）、确认名（逐位比对）、blob 归属。
    任何一道不过就抛，此时会话里一条 UPDATE/DELETE 都没发过，所以「一个都没删」是真的。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:delete")
    assert ctx.db is not None
    if len(payload.confirm_names) != len(payload.file_ids):
        raise ApiError("validation_failed", "confirm_names 与 file_ids 数量不一致", 422,
                       {"file_ids": len(payload.file_ids), "confirm_names": len(payload.confirm_names)})
    ids = _uniq_or_422(payload.file_ids, "file_ids")
    # 去重之后才能按位配对：重复 id 已在上面 404/422 掉，这里 id→确认名是一对一的。
    confirm = dict(zip(payload.file_ids, payload.confirm_names, strict=True))
    rows = await _entries_for_batch(ctx.db, payload.project_id, ids,
                                    include_recycled=True, detail_field="file_ids")
    wrong_state = [r.id for r in rows if r.status != STATUS_RECYCLED]
    if wrong_state:
        raise ApiError("not_recycled", "只能彻底删除回收站里的文件", 409, {"file_ids": wrong_state})
    mismatch = [r.id for r in rows if confirm[r.id] != r.name]
    if mismatch:
        raise ApiError("name_mismatch", "确认名称与文件名不一致，未删除", 409, {"file_ids": mismatch})
    blobs: dict[str, FileBlob] = {}
    for r in rows:
        # `_blob` 带 project_id 条件：条目在本项目、内容却在别的项目 = 数据坏了，
        # 这里必须 404 停下来，不能"找不到就跳过"继续删（删一半是最难查的形状）。
        b = await _blob(ctx.db, payload.project_id, r.blob_id)
        blobs[b.id] = b
    for r in rows:
        await ctx.db.delete(r)
    # 一次 flush 后再算引用计数：blob 是按 sha256 去重共享的，同批两条条目可能指向同一份
    # 内容，逐条 flush 会让第一条删完时计数还剩 1（另一条还没删），于是字节留在盘上变孤儿。
    await ctx.db.flush()
    for b in blobs.values():
        await _gc_blob(ctx.db, b)
    await ctx.db.commit()
    return schemas.FileBatchOut(ok=True, affected=len(rows))


@service(
    perm="file:folder:delete", effect="destructive", name="file_folder_batch_delete",
    description="批量把目录放入回收站（每个目录都必须无正常子目录与正常文件；"
                "全有或全无：任一不满足/不存在/跨项目 → 409|404 整批不动）",
    http={"method": "POST", "path": "/file-folders/batch-delete", "tags": ["file"]},
    tool=False,
)
async def file_folder_batch_delete(payload: schemas.FileFolderBatchDeleteIn,
                                   ctx) -> schemas.FileBatchOut:
    """D681：MS `POST /file/module/delete` 的对应物（与单条删除共用 BATCH+DELETE 位）。

    校验逐字沿用单条 `file_folder_delete`：有正常子目录或正常文件就 409，一个都不回收。
    于是「父目录和子目录一起勾」必然 409（父还有正常子目录），这条不是我漏了，是口径：
    全有或全无 + 「空目录才能回收」组合出来的唯一解就是**从叶子往上分批做**，
    409 的文案正好这么指路。MS 在这里是硬删且连目录里的文件一起硬删
    （FileModuleService.java:231 `deleteByExample`），我方不跟——那正是它的事故来源。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:folder:delete")
    assert ctx.db is not None
    ids = _uniq_or_422(payload.folder_ids, "folder_ids")
    rows = (await ctx.db.execute(select(FileFolder).where(
        FileFolder.project_id == payload.project_id,
        FileFolder.id.in_(ids)).order_by(FileFolder.id))).scalars().all()
    found = {r.id: r for r in rows}
    missing = [i for i in ids if i not in found or found[i].status == STATUS_RECYCLED]
    if missing:
        raise ApiError("not_found", "目录不存在（或状态不符：已在回收站）", 404,
                       {"folder_ids": missing})
    # 逐目录数子项（与单条共用 `_folder_child_counts`，回收站里的子项不算障碍）。
    # 批内关系也吃这条规则——父在批内、子也在批内时，父的子此刻仍是 normal，所以整批 409：
    # 全有或全无 + 「空目录才能回收」组合出来的唯一解是从叶子往上分批做，文案这么指路。
    # （MS 在这里是把目录连同里面的文件一起硬删，FileModuleService.java:231，不跟。）
    blocked: list[dict[str, object]] = []
    for f in rows:
        kids, files = await _folder_child_counts(ctx.db, f.id)
        if kids or files:
            blocked.append({"folder_id": f.id, "name": f.name, "children": kids, "files": files})
    if blocked:
        raise ApiError("folder_not_empty",
                       "目录里还有子目录或文件，不能回收（请先从最里层逐层回收）", 409,
                       {"folders": blocked})
    for f in rows:
        f.status = STATUS_RECYCLED
    await ctx.db.commit()
    return schemas.FileBatchOut(ok=True, affected=len(rows))


# ══════════ 附件链接 ══════════
async def _validate_target(db, project_id: str, target_type: str, target_id: str) -> None:
    tbl = BUG if target_type == "bug" else FUNCTIONAL_CASE
    hit = (await db.execute(select(tbl.c.id).where(
        tbl.c.id == target_id, tbl.c.project_id == project_id))).first()
    if hit is None:
        raise ApiError("not_found", "附件目标不存在或不属于本项目", 404,
                       {"target_type": target_type, "target_id": target_id})


@service(
    perm="file:attachment:create", effect="write", name="file_attachment_link",
    description="把已有文件内容挂到缺陷/用例上（重复跳过；role=attachment|richtext）",
    http={"method": "POST", "path": "/attachments", "tags": ["file"], "status": 201},
)
async def file_attachment_link(payload: schemas.AttachmentLinkIn,
                               ctx) -> schemas.AttachmentLinkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:attachment:create")
    assert ctx.db is not None
    await _validate_target(ctx.db, payload.project_id, payload.target_type, payload.target_id)
    blob_ids = list(dict.fromkeys(payload.blob_ids))
    blobs = {b.id: b for b in (await ctx.db.execute(select(FileBlob).where(
        FileBlob.project_id == payload.project_id,
        FileBlob.id.in_(blob_ids)))).scalars().all()}
    missing = [b for b in blob_ids if b not in blobs]
    if missing:
        raise ApiError("unknown_blob", "有文件内容不存在或不属于本项目", 422, {"missing": missing})
    existing = set((await ctx.db.execute(select(FileLink.blob_id).where(
        FileLink.project_id == payload.project_id,
        FileLink.target_type == payload.target_type,
        FileLink.target_id == payload.target_id,
        FileLink.role == payload.role,
        FileLink.blob_id.in_(blob_ids)))).scalars().all())
    created = 0
    for bid in blob_ids:
        if bid in existing:
            continue
        ctx.db.add(FileLink(
            project_id=payload.project_id, target_type=payload.target_type,
            target_id=payload.target_id, blob_id=bid, role=payload.role,
            display_name=(payload.display_names or {}).get(bid) or blobs[bid].original_name,
            created_by=ctx.user_id, created_at=datetime.now(UTC)))
        created += 1
    await ctx.db.commit()
    return schemas.AttachmentLinkOut(created=created, skipped=len(payload.blob_ids) - created)


@service(
    perm="file:attachment:delete", effect="destructive", name="file_target_purge",
    description="内部服务：删除某缺陷/用例的全部附件链接并回收零引用 blob（宿主彻底删除时调用）",
    http=None, tool=False, dynamic_perm=True,
)
async def file_target_purge(payload: schemas.TargetPurgeIn, ctx) -> schemas.TargetPurgeOut:
    assert ctx.db is not None
    links = (await ctx.db.execute(select(FileLink).where(
        FileLink.project_id == payload.project_id,
        FileLink.target_type == payload.target_type,
        FileLink.target_id == payload.target_id))).scalars().all()
    for lnk in links:
        b = await _blob(ctx.db, payload.project_id, lnk.blob_id)
        await ctx.db.delete(lnk)
        await ctx.db.flush()
        await _gc_blob(ctx.db, b)
    return schemas.TargetPurgeOut(ok=True, removed_links=len(links))


@service(
    perm="file:attachment:read", effect="read", name="file_attachment_list",
    description="列出缺陷/用例的附件与富文本贴图",
    http={"method": "GET", "path": "/attachments", "tags": ["file"]},
)
async def file_attachment_list(payload: schemas.AttachmentListIn,
                               ctx) -> schemas.AttachmentListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:attachment:read")
    assert ctx.db is not None
    await _validate_target(ctx.db, payload.project_id, payload.target_type, payload.target_id)
    rows = (await ctx.db.execute(
        select(FileLink, FileBlob).join(FileBlob, FileBlob.id == FileLink.blob_id).where(
            FileLink.project_id == payload.project_id,
            FileLink.target_type == payload.target_type,
            FileLink.target_id == payload.target_id,
            FileLink.role == payload.role,
        ).order_by(FileLink.created_at, FileLink.id))).all()
    names = await _user_names(ctx.db, {lnk.created_by for lnk, _ in rows})
    return schemas.AttachmentListOut(items=[schemas.AttachmentOut(
        id=lnk.id, target_type=lnk.target_type, target_id=lnk.target_id, role=lnk.role,
        display_name=lnk.display_name, blob=_blob_out(b), created_by=lnk.created_by,
        created_by_name=names.get(lnk.created_by or ""),
        created_at=schemas.iso(lnk.created_at)) for lnk, b in rows])


@service(
    perm="file:attachment:delete", effect="destructive", name="file_attachment_delete",
    description="取消附件链接（零引用时删盘上字节）",
    http={"method": "POST", "path": "/attachments/{link_id}/delete", "tags": ["file"]},
)
async def file_attachment_delete(payload: schemas.AttachmentDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:attachment:delete")
    assert ctx.db is not None
    lnk = (await ctx.db.execute(select(FileLink).where(
        FileLink.id == payload.link_id,
        FileLink.project_id == payload.project_id))).scalar_one_or_none()
    if lnk is None:
        raise ApiError("not_found", "附件不存在", 404, {"link_id": payload.link_id})
    b = await _blob(ctx.db, payload.project_id, lnk.blob_id)
    await ctx.db.delete(lnk)
    await ctx.db.flush()
    await _gc_blob(ctx.db, b)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="file:file:read", effect="read", name="file_blob_meta",
    description="读 blob 元数据（供环境证书配置校验归属/大小；内部服务）",
    http=None, tool=False, resident=False,
)
async def file_blob_meta(payload: schemas.BlobGetIn, ctx) -> schemas.BlobMetaOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:read")
    assert ctx.db is not None
    b = await _blob(ctx.db, payload.project_id, payload.blob_id)
    return schemas.BlobMetaOut(id=b.id, size=b.size, mime=b.mime,
                               original_name=b.original_name, sha256=b.sha256)


@service(
    perm="file:file:read", effect="read", name="file_blob_resolve",
    description="读 blob 内容（base64；供环境证书配置解析 PEM/PKCS12；内部服务）",
    http=None, tool=False, resident=False,
)
async def file_blob_resolve(payload: schemas.BlobGetIn, ctx) -> schemas.BlobContentOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("file:file:read")
    assert ctx.db is not None
    b = await _blob(ctx.db, payload.project_id, payload.blob_id)
    try:
        data = open_path(b.storage_key).read_bytes()
    except FileNotFoundError as exc:
        raise ApiError("not_found", "文件内容不存在", 404, {"blob_id": payload.blob_id}) from exc
    return schemas.BlobContentOut(content_b64=base64.b64encode(data).decode("ascii"),
                                  size=len(data))
