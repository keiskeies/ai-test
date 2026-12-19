"""1E T4 导入向导的服务面：预览（冲突比对）+ 提交（整批一事务）。

解析在 importers.py（纯函数）；这里只做「归一路径撞键 → 新增/冲突」的比对与落库。
权限走 api:def:create（导入就是建接口——计划明文：别造第四个权限位）；
覆盖走 update 语义 + 逐条 before/after diff 进审计（D26 的兜底）。
"""
from __future__ import annotations

import ipaddress
import socket
from typing import Any
from urllib.parse import urlsplit

import httpx
from sqlalchemy import select

from app.core.db import new_id
from app.core.errors import ApiError
from app.core.service import ServiceResult, ensure_project_access, service, write_audit
from app.core.versioning import _find_default, assert_version, resolve_version_id
from app.modules.api_test import (
    importer_har,
    importer_jmeter,
    importer_metersphere,
    importer_postman,
    importers,
    schemas,
)
from app.modules.api_test.models import ApiDefinition
from app.shared.project_gate import ensure_project_writable
from app.shared.quota_gate import quota_gate

# C2 Phase 2.4：六源分派。postman/har 切到同级保真矩阵模块（错误消息与 importers
# 版逐字兼容，增强位只在 auth 提取/聚合计数上新增）；jmeter/metersphere 是新增格式。
# 注意：jmeter/metersphere 从 HTTP 进来要先过 schemas.IMPORT_SOURCES 白名单——
# 集合扩到 6 源由 leader 统一改（含 test_d347 的 422 钉子同步），这里先备好分派。
_PARSERS = {
    "openapi3": importers.parse_openapi3,
    "swagger2": importers.parse_swagger2,
    "postman": importer_postman.parse,
    "har": importer_har.parse,  # D347 / A15：浏览器录制 HAR → 接口定义（不做 HAR→场景）
    "jmeter": importer_jmeter.parse,               # C2 2.4：JMeter JMX（XML，安全解析器）
    "metersphere": importer_metersphere.parse,     # C2 2.4：MS 自有导出包（request 是 JSON 串）
}

# URL 来源（步骤① 的 URL 框）：R143 第四次踩坑预防——代理环境不许悄悄改写请求。
# 本处 trust_env=False 由 tests/test_r143_trust_env_scan.py 全后端扫描钉住（摘参即红，变异实测）。
_FETCH_TIMEOUT_S = 5.0
_FETCH_MAX_BYTES = 2 * 1024 * 1024


def _assert_public_host(url: str) -> None:
    """SSRF 闸（D345 / §145.3 裁定 1）：先解析主机名，命中 loopback/私网/链路本地/组播/保留段
    或字面量 IP 即 422，不留「将来」。

    **诚实边界**（写进注释而非让「有 SSRF 防护」比它实际做到的更大，§145.3 第 8 道差集）：
    这是「先解析、后连接」，挡不住 **DNS 重绑定**——解析与连接之间换 A 记录就绕过去了；
    真要挡必须把连接钉在已校验的 IP 上。本闸至少把「服务器主动打内网/云元数据地址」这条
    beat 到点自己拉取（D345 把威胁模型从「登录用户当场点一下」变「无人值守定时打」）
    的高危面关掉。
    """
    host = urlsplit(url).hostname or ""
    if not host:
        raise ApiError("validation_failed", "URL 缺主机名", 422, {"url": url})
    try:
        literal = ipaddress.ip_address(host)  # 字面量 IP：直接判
        if not literal.is_global:
            raise ApiError("validation_failed",
                           "URL 指向内网/保留地址，拒绝拉取（SSRF 防护）", 422, {"url": url})
        return
    except ValueError:
        pass  # 不是字面量 IP，走域名解析
    try:
        infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
    except socket.gaierror as e:
        raise ApiError("validation_failed", "URL 主机名解析失败：" + type(e).__name__, 422,
                       {"url": url}) from e
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if not ip.is_global:  # loopback/私网/链路本地/组播/保留/版本0 全被 is_global 否掉
            raise ApiError("validation_failed",
                           "URL 主机名解析到内网/保留地址，拒绝拉取（SSRF 防护）", 422,
                           {"url": url, "host": host})


async def _fetch_url(url: str, auth: schemas.UrlAuth | None = None) -> str:
    """拉取远程文档文本（SSRF 闸 + trust_env=False）；0127 起支持 URL 认证配置。

    auth.headers/query 附加到拉取请求；basic 用 HTTP Basic，bearer 用 Authorization 头
    （bearer 优先覆盖 auth.headers 里同名头，避免两处冲突时行为不可解释）。
    """
    if not url.startswith(("http://", "https://")):
        raise ApiError("validation_failed", "URL 只支持 http/https", 422, {"url": url})
    _assert_public_host(url)
    headers = dict(auth.headers or {}) if auth else {}
    params = dict(auth.query or {}) if auth else {}
    basic = None
    if auth and auth.auth_type == "basic" and auth.username and auth.password is not None:
        basic = (auth.username, auth.password)
    if auth and auth.auth_type == "bearer" and auth.token:
        headers["Authorization"] = "Bearer " + auth.token
    try:
        async with httpx.AsyncClient(timeout=_FETCH_TIMEOUT_S, follow_redirects=False,
                                     trust_env=False) as client:
            async with client.stream("GET", url, headers=headers, params=params,
                                     auth=basic) as resp:
                if resp.status_code != 200:
                    raise ApiError("validation_failed", f"URL 拉取失败：HTTP {resp.status_code}", 422)
                chunks: list[bytes] = []
                size = 0
                async for chunk in resp.aiter_bytes():
                    size += len(chunk)
                    if size > _FETCH_MAX_BYTES:
                        raise ApiError("validation_failed", "URL 内容超过 2MB 上限", 422)
                    chunks.append(chunk)
    except httpx.HTTPError as e:
        raise ApiError("validation_failed", "URL 拉取失败：" + type(e).__name__, 422) from e
    return b"".join(chunks).decode("utf-8", errors="replace")


def _key(method: str, path: str) -> tuple[str, str]:
    """冲突比对键：method + 归一路径（`/order/:id` 与 `/order/{id}` 是同一个键）。"""
    return (method.upper(), importers.normalize_path(path))


@service(
    perm="api:def:create",
    effect="read",
    name="api_import_preview",
    description="导入向导步骤②：解析 OpenAPI3/Swagger2/Postman/HAR/JMeter/MeterSphere "
                "并与现有接口做冲突比对"
                "（method+归一路径；解析错误进 errors 人话列表，不抛）",
    http={"method": "POST", "path": "/api-import-preview", "tags": ["api_test"], "status": 200},
    tool=False,
)
async def api_import_preview(payload: schemas.ImportPreviewIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:create")
    assert ctx.db is not None
    text = payload.text if payload.text is not None else await _fetch_url(
        payload.url or "", payload.url_auth)
    outcome = _PARSERS[payload.source](text)
    rows = (
        await ctx.db.execute(select(ApiDefinition).where(ApiDefinition.project_id == payload.project_id,
                                                          ApiDefinition.status != "recycled",
                                                          # D399：导入只处理 HTTP；非 HTTP 的派生物
                                                          # （如 host:port）不能撞 HTTP 的 method+path 键
                                                          ApiDefinition.protocol == "http"))
    ).scalars().all()
    existing = {_key(d.method, d.path): d.id for d in rows}
    items: list[schemas.ImportPreviewItem] = []
    for it in outcome.items:
        did = existing.get(_key(it.method, it.path))
        items.append(schemas.ImportPreviewItem(
            name=it.name, method=it.method, path=it.path, request=it.request,
            source_ref=it.source_ref, exists=did is not None, definition_id=did,
        ))
    return schemas.ImportPreviewOut(
        new_count=sum(1 for i in items if not i.exists),
        conflict_count=sum(1 for i in items if i.exists),
        items=items, errors=outcome.errors,
    )


def _validate_request(raw: dict[str, Any]) -> dict[str, Any]:
    """§7.1 校验：不合法不在这抛，由调用方收成失败原因（回执「失败逐条原因」）。"""
    req = schemas.RequestObject.model_validate(raw)
    return req.model_dump(exclude_none=True)


@service(
    perm="api:def:create",
    effect="write",
    name="api_import_commit",
    description="导入向导步骤③：整批一事务落库（任一失败 = 不 commit，整批回滚）；"
                "冲突按逐条策略 跳过/覆盖（D26 无「新版本」），覆盖 diff 进审计",
    http={"method": "POST", "path": "/api-import-commit", "tags": ["api_test"], "status": 200},
    tool=False,
)
async def api_import_commit(payload: schemas.ImportCommitIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:create")
    assert ctx.db is not None
    rows = (
        await ctx.db.execute(select(ApiDefinition).where(ApiDefinition.project_id == payload.project_id))
    ).scalars().all()
    by_key = {_key(d.method, d.path): d for d in rows
              if d.status != "recycled" and (getattr(d, "protocol", "http") or "http") == "http"}
    by_id = {d.id: d for d in rows}
    by_id = {d.id: d for d in rows}
    # 0124：重名检查作用域收窄到「同版本内」（跨版本同名合法），故先定一个「目标版本」用于
    # name_taken 的过滤。**这里刻意用防御式解析**：payload.version_id 是别的项目的版本时
    # resolve_version_id 会抛 unknown_version，但导入的既有口径是「整批一事务、逐条兜成
    # failures、不 422」（见 test_commit_rejects_foreign_version）——那个校验必须留在下面
    # 逐条 try 里软兜。这里只用 _find_default 拿项目默认版本兜底，绝不抛。
    target_vid = payload.version_id or await _find_default(ctx.db, payload.project_id)
    # 唯一约束含回收站行，占名一并算；0124 后约束是 (project_id, name, version_id)，
    # 故只把**同版本**的行算进 name_taken（跨版本同名合法，不该拦导入）。
    name_taken = {d.name for d in rows if d.version_id == target_vid}
    # 0127 P0-5：覆盖既有接口时更新到的版本（给了就校验归属；不给 = 保持原版本）
    update_vid = payload.update_version_id
    if update_vid:
        await assert_version(ctx.db, payload.project_id, update_vid)
    if payload.cover_module and payload.mode != "fullCoverage":
        raise ApiError("validation_failed", "cover_module 只在 fullCoverage 模式下生效", 422)

    failures: list[schemas.ImportFailure] = []
    planned: list[tuple[schemas.ImportCommitItem, ApiDefinition | None, bool]] = []  # (条目, 覆盖目标, 是否跳过)
    batch_names: set[str] = set()
    for item in payload.items:
        # skip 就是 skip——哪怕条目其实是新增也不建它：界面勾了「跳过」还落库 = 骗人。
        # 0127：fullCoverage 全量覆盖模式下忽略逐条 skip（命中键一律覆盖）。
        if item.strategy == "skip" and payload.mode != "fullCoverage":
            planned.append((item, None, True))
            continue
        target = by_id.get(item.definition_id) if item.definition_id else by_key.get(_key(item.method, item.path))
        if target is not None and (getattr(target, "protocol", "http") or "http") != "http":
            # 按 id 点名了一个非 HTTP 接口：导入的请求对象是 §7.1 HTTP 形状，覆盖它会写坏请求
            failures.append(schemas.ImportFailure(
                name=item.name, reason="该接口不是 HTTP 协议，导入/同步只处理 HTTP 接口"))
            continue
        try:
            req = _validate_request(item.request)
        except Exception as e:  # noqa: BLE001 —— 逐条人话原因，绝不 500
            failures.append(schemas.ImportFailure(name=item.name, reason="请求对象不合法：" + str(e)[:200]))
            continue
        if target is None and (item.name in name_taken or item.name in batch_names):
            failures.append(schemas.ImportFailure(name=item.name, reason="接口名已存在（导入批次内或库内重名）"))
            continue
        if target is None:
            batch_names.add(item.name)
        planned.append((item.model_copy(update={"request": req}), target, False))

    if failures:
        # 整批一事务：有任何失败 → 什么都不 commit（步骤③「回滚整批」的全部实现）。
        await ctx.db.rollback()
        return schemas.ImportCommitOut(
            ok=False, created=0, updated=0, skipped=0, failed=len(failures), failures=failures,
        )

    # 项目级两道门（G10 归档 / G25 配额）。这里的位置和单条创建（services.py
    # api_definition_create：紧接 ensure_project_access）不一样，是被 `adding` 逼的——
    # 只有逐条校验跑完才知道这批真会新增几条，而 adding 写死 1 等于门形同虚设：
    # 上限 5 的空间一次导 300 条照样过（计划对性能导入腿的警告，这里是它的另一半）。
    # 顺带一个好处：一批里有不合法条目时先报校验失败，不会把用户引向「去找配额」。
    # 覆盖既有接口不计、也不拦：归档门的口径是「新增资产不行」，配额数的也是新增行。
    to_create = sum(1 for _item, target, is_skip in planned if not is_skip and target is None)
    if to_create:
        await ensure_project_writable(ctx, payload.project_id)
        await quota_gate(ctx, payload.project_id, kind="api", module="api", adding=to_create)

    created = updated = skipped = 0
    produced: list[schemas.ProducedRef] = []
    touched_ids: set[str] = set()
    touched_keys: set[tuple[str, str]] = set()
    try:
        for item, target, is_skip in planned:
            if is_skip:
                skipped += 1
                continue
            touched_keys.add(_key(item.method, item.path))
            if target is None:
                # D295 的口径必须与新建同源：没点名版本 = 落项目默认版本（open+latest），
                # 不是 version_id=NULL。此前导入这条路漏了这一步，231 条 KBook 接口全成了
                # 无版本孤儿，「全部版本」筛选对这些行等于没有——下拉里明明有 v1.0.0，
                # 选它却一条都筛不出来。覆盖既有接口不动版本（同编辑口径：导入不是搬迁）。
                new_def = ApiDefinition(project_id=payload.project_id, name=item.name,
                                        protocol="http",
                                        method=item.method.upper(), path=item.path, request=item.request,
                                        module_id=payload.module_id,
                                        # 逐条解析版本（在 try 里软兜）：payload.version_id 是别项目的
                                        # 版本时这里抛 unknown_version → 被兜成 failures 一条，不 422。
                                        version_id=await resolve_version_id(
                                            ctx.db, payload.project_id, payload.version_id),
                                        # 0124：导入新建的每条接口自成一条版本线，ref_id=id
                                        # （同 MS createTest 首版语义：ref_id 缺省时用 id 自己）
                                        ref_id=new_id(),
                                        status="complete", owner_id=ctx.user_id, project_public=True)
                ctx.db.add(new_def)
                await ctx.db.flush()
                touched_ids.add(new_def.id)
                created += 1
                produced.append(schemas.ProducedRef(kind="api_definition", id=new_def.id, name=new_def.name,
                                                    link="/api/definition/" + new_def.id))
            else:
                before = {"request": target.request, "method": target.method, "path": target.path,
                          "version": target.version, "version_id": target.version_id}
                target.request = item.request
                target.method = item.request["method"]
                target.path = item.path
                target.status = "complete"
                target.version += 1
                # 0127：全量/增量都支持把覆盖后的行更新到指定版本（不给 = 保持原版本）
                if update_vid:
                    target.version_id = update_vid
                await ctx.db.flush()
                touched_ids.add(target.id)
                updated += 1
                # D26 兜底：覆盖 = last-write-wins，变更历史靠这条 diff（before/after）
                await write_audit(ctx.db, user_id=ctx.user_id, action="api_import_commit",
                                  target=payload.project_id, ok=True,
                                  diff={"overwrite": target.id, "name": target.name, "before": before,
                                        "after": {"request": target.request, "method": target.method,
                                                  "path": target.path, "version": target.version}})
                produced.append(schemas.ProducedRef(kind="api_definition", id=target.id, name=target.name,
                                                    link="/api/definition/" + target.id))
        # 0127 P0-5：cover_module——目标模块里本次没出现的 HTTP 接口移入回收站（软删，可恢复）
        removed = 0
        if payload.cover_module and payload.mode == "fullCoverage":
            module_filter = (ApiDefinition.module_id.is_(None) if payload.module_id is None
                             else ApiDefinition.module_id == payload.module_id)
            scope_rows = (await ctx.db.execute(select(ApiDefinition).where(
                ApiDefinition.project_id == payload.project_id,
                ApiDefinition.status != "recycled",
                ApiDefinition.protocol == "http",
                module_filter,
            ))).scalars().all()
            import_keys = {_key(i.method, i.path) for i in payload.items}
            for d in scope_rows:
                if d.id in touched_ids or _key(d.method, d.path) in import_keys:
                    continue
                d.status = "recycled"
                d.version += 1
                removed += 1
        await ctx.db.commit()  # 唯一的 commit 点：没走到这里 = 整批未落库
    except Exception as e:  # noqa: BLE001 —— 半途炸 = 整批回滚，现有接口一行不动
        await ctx.db.rollback()
        return schemas.ImportCommitOut(
            ok=False, created=0, updated=0, skipped=0, failed=1,
            failures=[schemas.ImportFailure(name="整批", reason="落库失败，整批已回滚：" + str(e)[:200])],
        )
    return schemas.ImportCommitOut(ok=True, created=created, updated=updated, skipped=skipped,
                                   failed=0, removed=removed, failures=[], produced=produced)
