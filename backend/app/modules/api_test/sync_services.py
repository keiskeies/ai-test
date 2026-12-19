"""D345 OpenAPI 在线同步源 @service（§145 / 审计 A17）。

URL 拉取（_fetch_url，含 SSRF 闸）与解析器（importers）早已存在；本模块只补「谁存这个 URL +
谁来跑它」：

- 源 CRUD（create/update/delete/list/get）：api_sync_source 一行存 url / source / module_id。
- **同步引擎**（`openapi_sync_run`，http=None 仅工具）：拉 → 解析 → 走 api_import_commit 的
  同一事务语义落库（命中键 ⇒ 覆盖 version+=1、未命中 ⇒ 新建进 module_id、**永不删除**，
  §145.3 裁定 4），回执写 source.last_result + 审计。定时腿与手动腿共用这一条。

契约 1：本文件在 api_test 域内，schedule 侧经 REGISTRY 按名 `openapi_sync_run` 调它（不反向
import schedule）。SSRF 闸落点仍在 import_services._fetch_url 本体（§145.3 裁定 1，本仓 0 处
出网校验，本条 beat「beat 到点自己打内网」的高危面）。
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import TypedDict

from sqlalchemy import select

from app.core.errors import ApiError
from app.core.service import ServiceResult, ensure_project_access, service, write_audit
from app.modules.api_test import import_services, schemas
from app.modules.api_test.models import ApiSyncSource


def _iso(dt: datetime | None) -> str:
    return dt.astimezone(UTC).isoformat() if dt else ""


async def _source(ctx, project_id: str, source_id: str) -> ApiSyncSource:
    row = (await ctx.db.execute(  # type: ignore[arg-type]
        select(ApiSyncSource).where(ApiSyncSource.id == source_id,
                                    ApiSyncSource.project_id == project_id)
    )).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "同步源不存在", 404, {"source_id": source_id})
    return row


def _out(row: ApiSyncSource) -> schemas.SyncSourceOut:
    # 出参不回显 auth 明文凭据：只回形状布尔（has_auth）+ 模式配置
    return schemas.SyncSourceOut(
        project_id=row.project_id, url=row.url, source=row.source,
        module_id=row.module_id, last_result=row.last_result,
        created_at=_iso(row.created_at), updated_at=_iso(row.updated_at), id=row.id,
        auth={"has_auth": bool(row.auth),
              "auth_type": (row.auth or {}).get("auth_type", "none"),
              "header_names": sorted((row.auth or {}).get("headers") or {}),
              "query_names": sorted((row.auth or {}).get("query") or {})}
        if row.auth else None,
        import_mode=getattr(row, "import_mode", None) or "incrementalMerge",
        cover_module=bool(getattr(row, "cover_module", False)),
        update_version_id=getattr(row, "update_version_id", None))


class _SyncCounts(TypedDict):
    ok: bool
    created: int
    updated: int
    failed: int
    errors: list[str]


# —— 同步引擎核心：拉 → 解析 → 复用导入事务落库 + 回执 ——
async def _run_sync(ctx, src: ApiSyncSource) -> _SyncCounts:
    """§145.3.4 无人值守覆盖口径：命中键 ⇒ 覆盖 version+=1、未命中 ⇒ 新建进 module_id，永不删除。

    复用 `api_import_commit` 的整批一事务（任一失败＝整批回滚，现有接口一行不动）；回执
    created/updated/failed + 解析 errors（importers 的人话列表）如实回显。
    """
    auth = (schemas.UrlAuth.model_validate(src.auth) if src.auth else None)
    text = await import_services._fetch_url(src.url, auth)  # SSRF 闸在此（§145.3.1）
    outcome = import_services._PARSERS[src.source](text)
    commit_items = [schemas.ImportCommitItem(
        name=it.name, method=it.method, path=it.path, request=it.request,
        strategy="overwrite") for it in outcome.items]
    payload = schemas.ImportCommitIn(
        project_id=src.project_id, items=commit_items, module_id=src.module_id,
        mode=getattr(src, "import_mode", None) or "incrementalMerge",
        cover_module=bool(getattr(src, "cover_module", False)),
        update_version_id=getattr(src, "update_version_id", None),
    )
    result = await import_services.api_import_commit(payload, ctx)
    return {"ok": result.ok, "created": result.created, "updated": result.updated,
            "failed": result.failed, "errors": outcome.errors + [f.reason for f in result.failures]}


@service(
    perm="api:def:create", effect="read", name="api_sync_source_list",
    description="列出项目内 OpenAPI 在线同步源（url / source / module_id / 最近一次回执）",
    http={"method": "GET", "path": "/api-sync-sources", "tags": ["api_test"]},
    tool=False, resident=False,
)
async def api_sync_source_list(payload: schemas.SyncSourceListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    rows = (await ctx.db.execute(select(ApiSyncSource).where(
        ApiSyncSource.project_id == payload.project_id).order_by(ApiSyncSource.id)
    )).scalars().all()
    return schemas.SyncSourceListOut(items=[_out(r) for r in rows])


@service(
    perm="api:def:create", effect="write", name="api_sync_source_create",
    description="新建 OpenAPI 在线同步源（url 落库前过 SSRF 闸：内网/保留地址 422）",
    http={"method": "POST", "path": "/api-sync-sources", "tags": ["api_test"], "status": 201},
    tool=False, resident=False,
)
async def api_sync_source_create(payload: schemas.SyncSourceIn, ctx) -> schemas.SyncSourceOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:create")
    assert ctx.db is not None
    import_services._assert_public_host(payload.url)  # 落库前就拦内网，不留到触发才报错
    if payload.update_version_id:
        from app.core.versioning import assert_version
        await assert_version(ctx.db, payload.project_id, payload.update_version_id)
    row = ApiSyncSource(project_id=payload.project_id, url=payload.url, source=payload.source,
                        module_id=payload.module_id,
                        auth=(payload.auth.model_dump(exclude_none=True)
                              if payload.auth else None),
                        import_mode=payload.import_mode,
                        cover_module=payload.cover_module,
                        update_version_id=payload.update_version_id)
    ctx.db.add(row)
    await ctx.db.commit()
    await write_audit(ctx.db, user_id=ctx.user_id, action="api_sync_source.create",
                      target=payload.project_id, ok=True,
                      diff={"id": row.id, "url": row.url, "source": row.source})
    return _out(row)


@service(
    perm="api:def:create", effect="write", name="api_sync_source_update",
    description="更新同步源（改 url 同样先过 SSRF 闸）",
    http={"method": "PATCH", "path": "/api-sync-sources/{source_id}", "tags": ["api_test"]},
    tool=False, resident=False,
)
async def api_sync_source_update(payload: schemas.SyncSourceUpdateIn,
                                 ctx) -> schemas.SyncSourceOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:create")
    assert ctx.db is not None
    row = await _source(ctx, payload.project_id, payload.source_id)
    if payload.url is not None:
        import_services._assert_public_host(payload.url)
        row.url = payload.url
    if payload.source is not None:
        if payload.source not in ("openapi3", "swagger2"):
            raise ApiError("validation_failed", "同步源 source 只能是 openapi3 / swagger2", 422)
        row.source = payload.source
    row.module_id = payload.module_id  # 显式可清空（null）
    # 0127 P0-5：认证/导入模式/覆盖模块/覆盖更新版本
    if payload.auth_set:
        row.auth = payload.auth.model_dump(exclude_none=True) if payload.auth else None
    elif payload.auth is not None:
        row.auth = payload.auth.model_dump(exclude_none=True)
    if payload.import_mode is not None:
        row.import_mode = payload.import_mode
    if payload.cover_module is not None:
        row.cover_module = payload.cover_module
    if payload.update_version_set:
        if payload.update_version_id:
            from app.core.versioning import assert_version
            await assert_version(ctx.db, payload.project_id, payload.update_version_id)
        row.update_version_id = payload.update_version_id
    await ctx.db.commit()
    return _out(row)


@service(
    perm="api:def:create", effect="destructive", name="api_sync_source_delete",
    description="删除同步源（只删配置行，不碰已同步出的接口；到点触发的 schedule_task 需另删）",
    http={"method": "POST", "path": "/api-sync-sources/{source_id}/delete", "tags": ["api_test"]},
    tool=False, resident=False,
)
async def api_sync_source_delete(payload: schemas.SyncSourceDeleteIn, ctx) -> schemas.OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:create")
    assert ctx.db is not None
    row = await _source(ctx, payload.project_id, payload.source_id)
    await ctx.db.delete(row)
    await ctx.db.commit()
    await write_audit(ctx.db, user_id=ctx.user_id, action="api_sync_source.delete",
                      target=payload.project_id, ok=True, diff={"id": row.id, "url": row.url})
    return schemas.OkOut(ok=True)


@service(
    perm="api:def:create", effect="write", name="api_sync_source_run",
    description="手动「立即同步一次」这个源（§145.2 缺口 1）：走与定时触发同一条引擎，"
                "不用配 schedule_task 也能当场验 URL 对不对",
    http={"method": "POST", "path": "/api-sync-sources/{source_id}/run", "tags": ["api_test"]},
    tool=False, resident=False,
)
async def api_sync_source_run(payload: schemas.SyncRunIn, ctx) -> schemas.SyncRunOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:create")
    # 复用引擎本体（同一事务语义、同一回执）；api 面把 entry 留在 http，审计仍记 schedule 键
    # 是因为回执口径统一在引擎内——这里不重写派发逻辑（§145.3.2 同源判据）。
    return await openapi_sync_run(payload, ctx)


@service(
    perm="api:def:create", effect="write", name="openapi_sync_run",
    description="OpenAPI 在线同步引擎（§145.3.4）：拉取（SSRF 闸）→ 解析 → 复用导入事务落库"
                "（命中覆盖、未命中新建进 module_id，永不删除）；回执写 source.last_result + 审计。"
                "定时腿（schedule fire）与手动腿（api_sync_source_run_now）共用这一条，不复制派发逻辑。",
    http=None,  # 仅工具：不经 HTTP 暴露，手动触发走 schedule_task_run_now / 本仓 api 面
    tool=True,
)
async def openapi_sync_run(payload: schemas.SyncRunIn, ctx) -> schemas.SyncRunOut:
    """同步引擎（tool 面，不经 HTTP 派发）；被 schedule fire / 手动触发按名调用。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:create")
    assert ctx.db is not None
    src = await _source(ctx, payload.project_id, payload.source_id)
    try:
        counts = await _run_sync(ctx, src)
    except ApiError as e:
        src.last_result = {"ok": False, "reason": e.message,
                           "fired_at": datetime.now(UTC).isoformat()}
        await ctx.db.commit()
        await write_audit(ctx.db, user_id=ctx.user_id, action="schedule_task.run",
                          target=payload.project_id, ok=False,
                          diff={"source_id": src.id, "url": src.url, "reason": e.message},
                          entry="schedule")
        raise
    receipt = {"ok": True, "created": counts["created"], "updated": counts["updated"],
               "failed": counts["failed"], "errors": counts["errors"],
               "fired_at": datetime.now(UTC).isoformat()}
    src.last_result = receipt
    await ctx.db.commit()
    await write_audit(ctx.db, user_id=ctx.user_id, action="schedule_task.run",
                      target=payload.project_id, ok=True,
                      diff={"source_id": src.id, "url": src.url,
                            "created": counts["created"], "updated": counts["updated"],
                            "failed": counts["failed"]},
                      entry="schedule")
    return schemas.SyncRunOut(ok=True, created=counts["created"], updated=counts["updated"],
                              failed=counts["failed"], errors=counts["errors"])
