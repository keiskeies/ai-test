"""平台运维 @service（D203）：服务集成 7 / 资源池 5 / 插件 7 / 系统信息 2。

三条「不发请求、不装载、不调度」的边界见 models 模块 docstring；这里的接口
只做**登记面的增删改查**与启停，不制造任何「已接通」的假象。
"""
from __future__ import annotations

import asyncio
import base64
import binascii
import ipaddress
import json
import re
import smtplib
import socket
from datetime import UTC, date, datetime
from email.message import EmailMessage
from urllib.parse import urlparse, urlsplit

import httpx
from sqlalchemy import or_, select, text

from app.core.errors import ApiError, OkOut
from app.core.security import dec_key, enc_key, mask_key
from app.core.service import ensure_project_access, service
from app.modules.platform_ops import schemas
from app.modules.platform_ops.models import (
    INTEGRATION_KINDS,
    PLUGIN_KINDS,
    SYSTEM_PARAMETER_KEYS,
    SYSTEM_PARAMETER_URL_KEYS,
    Plugin,
    ResourcePool,
    ServiceIntegration,
    SystemLicense,
    SystemParameter,
)
from app.shared.project_gate import ensure_project_writable
from app.shared.quota_gate import quota_gate

APP_VERSION = "0.1.0"  # 与 app/main.py 的 FastAPI(version=...) 同值；两处改动同一次提交

# ── 0130 系统设置平台对齐常量 ────────────────────────────────────────────────
# 授权：全表一行（有行 = 上传过授权；无行 = 从未上传，按社区版口径读）。
LICENSE_ROW_ID = "current"
# 本地功能开关位（与既有 /system/license 回退响应逐字一致；许可证 features 可覆盖其中布尔值）。
LICENSE_DEFAULT_FEATURES: dict[str, bool] = {
    "mock": True, "share": True, "reviews": True, "functional_cases": True,
}
LICENSE_NOTE_COMMUNITY = "社区版：不设功能门。MS 的 License 是商业门，复刻口径里主动排除。"
LICENSE_NOTE_LOCAL = (
    "本地仅校验许可证结构与有效期，不做商业签名校验，也不因许可证强制拦截任何功能；"
    "字段保留给将来的商业发行版。"
)
# 模块开关词表（对齐 MS MsModule.vue / MsModule 后端常量：workstation/track/api/ui/performance/report）。
SYSTEM_MODULES: tuple[str, ...] = ("workstation", "track", "api", "ui", "performance", "report")
SYSTEM_MODULE_LABELS: dict[str, str] = {
    "workstation": "工作台", "track": "测试跟踪", "api": "接口测试",
    "ui": "UI 测试", "performance": "性能测试", "report": "报表统计",
}
# 三个 JSON 配置块在 system_parameter 里的固定键（不建新表；SQL 走 ORM 行）。
MODULES_PARAM_KEY = "system_modules"
DISPLAY_PARAM_KEY = "system_display"
SMTP_PARAM_KEY = "smtp_config"
# 显示品牌字段的默认值（空 = 未配置，由前端回落内置主题；不编造品牌名）。
DISPLAY_DEFAULTS: dict[str, str] = {
    "logo": "", "sys_title": "", "login_image": "", "login_logo": "",
    "login_title": "", "page_title": "", "theme_style": "theme-default",
    "theme_color": "", "css": "",
}
DISPLAY_THEME_STYLES = ("theme-default", "theme-light", "theme-customize")
_HEX_COLOR_RE = re.compile(r"^(#[0-9a-fA-F]{6})?$")
# SMTP 出站超时（秒）：测试连接在 asyncio.to_thread 里跑，必须有界，避免服务器无响应时
# 请求线程无限挂起（MS 的 EmailSetting 测试连接同样按连接/读超时处理）。
SMTP_TIMEOUT_SECONDS = 10
# 服务集成连通性探测超时（秒）：与 api_test/import_services._FETCH_TIMEOUT_S 同值（5 秒），
# 手动触发的出站探测必须有界；不跟随重定向，避免把 SSRF 闸校验过的主机再跳到内网。
INT_TEST_TIMEOUT_SECONDS = 5.0


def _check_base_url(url: str) -> None:
    p = urlparse(url)
    if p.scheme not in ("http", "https") or not p.netloc:
        raise ApiError("bad_url", "base_url 必须是 http(s) 且带主机名", 422, {"base_url": url})


def _check_json(name: str, raw: str) -> None:
    try:
        json.loads(raw)
    except (TypeError, ValueError) as e:
        raise ApiError("bad_json", name + " 不是合法 JSON：" + str(e), 422, {}) from e


def _assert_public_host(url: str) -> None:
    """SSRF 闸（0138 服务集成连通性测试）：与 api_test/import_services._assert_public_host
    同一套规则（D345 / §145.3 裁定 1）——先解析主机名，命中 loopback/私网/链路本地/组播/
    保留段或非公网字面量 IP 即 422。

    为什么在这里写一份而不是 import api_test：领域模块之间零横向 import 是 import-linter
    契约 1。规则口径必须与那边逐字一致（改规则时两处同改）；诚实边界同样成立：本闸是
    「先解析、后连接」，挡不住 DNS 重绑定，但把「服务器主动打内网/云元数据地址」关掉。
    """
    p = urlsplit(url)
    if p.scheme not in ("http", "https"):
        raise ApiError("bad_url", "base_url 必须是 http(s) 且带主机名", 422, {"base_url": url})
    host = p.hostname or ""
    if not host:
        raise ApiError("validation_failed", "URL 缺主机名", 422, {"url": url})
    try:
        literal = ipaddress.ip_address(host)
        if not literal.is_global:
            raise ApiError("validation_failed",
                           "URL 指向内网/保留地址，拒绝探测（SSRF 防护）", 422, {"url": url})
        return
    except ValueError:
        pass
    try:
        infos = socket.getaddrinfo(host, None, proto=socket.IPPROTO_TCP)
    except socket.gaierror as e:
        raise ApiError("validation_failed", "URL 主机名解析失败：" + type(e).__name__, 422,
                       {"url": url}) from e
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if not ip.is_global:
            raise ApiError("validation_failed",
                           "URL 主机名解析到内网/保留地址，拒绝探测（SSRF 防护）", 422,
                           {"url": url, "host": host})


# ══════════ 服务集成 ══════════
def _int_out(r: ServiceIntegration) -> schemas.IntegrationOut:
    hint = None
    if r.token_enc:
        try:
            hint = mask_key(dec_key(r.token_enc))
        except ApiError:
            hint = "[解密失败]"
    return schemas.IntegrationOut(
        id=r.id, project_id=r.project_id, kind=r.kind, name=r.name, base_url=r.base_url,
        has_token=bool(r.token_enc), token_hint=hint, description=r.description,
        enabled=r.enabled, created_by=r.created_by,
        created_at=schemas.iso(r.created_at), updated_at=schemas.iso(r.updated_at))


async def _integration(db, project_id: str, iid: str) -> ServiceIntegration:
    row = (await db.execute(select(ServiceIntegration).where(
        ServiceIntegration.id == iid,
        ServiceIntegration.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "服务集成不存在", 404, {"integration_id": iid})
    return row


async def _int_name_taken(db, project_id: str, name: str, exclude: str | None = None) -> bool:
    stmt = select(ServiceIntegration.id).where(
        ServiceIntegration.project_id == project_id, ServiceIntegration.name == name)
    if exclude:
        stmt = stmt.where(ServiceIntegration.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


@service(
    perm="integration:integration:read", effect="read", name="integration_meta",
    description="服务集成支持的平台类型（github/gitlab/gitee）",
    http={"method": "GET", "path": "/service-integrations/meta", "tags": ["platform_ops"]},
)
async def integration_meta(payload: schemas.IntegrationMetaIn,
                           ctx) -> schemas.IntegrationMetaOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("integration:integration:read")
    return schemas.IntegrationMetaOut(kinds=list(INTEGRATION_KINDS))


@service(
    perm="integration:integration:read", effect="read", name="integration_list",
    description="服务集成列表（关键词/只看启用；token 只回末 4 位）",
    http={"method": "GET", "path": "/service-integrations", "tags": ["platform_ops"]},
)
async def integration_list(payload: schemas.IntegrationListIn, ctx) -> schemas.IntegrationListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("integration:integration:read")
    assert ctx.db is not None
    stmt = select(ServiceIntegration).where(
        ServiceIntegration.project_id == payload.project_id)
    if payload.enabled_only:
        stmt = stmt.where(ServiceIntegration.enabled.is_(True))
    if payload.keyword:
        stmt = stmt.where(or_(
            ServiceIntegration.name.contains(payload.keyword, autoescape=True),
            ServiceIntegration.base_url.contains(payload.keyword, autoescape=True),
        ))
    rows = (await ctx.db.execute(stmt.order_by(
        ServiceIntegration.created_at, ServiceIntegration.id))).scalars().all()
    return schemas.IntegrationListOut(items=[_int_out(r) for r in rows])


@service(
    perm="integration:integration:read", effect="read", name="integration_get",
    description="服务集成详情",
    http={"method": "GET", "path": "/service-integrations/{integration_id}",
          "tags": ["platform_ops"]},
)
async def integration_get(payload: schemas.IntegrationGetIn,
                          ctx) -> schemas.IntegrationOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("integration:integration:read")
    assert ctx.db is not None
    return _int_out(await _integration(ctx.db, payload.project_id, payload.integration_id))


@service(
    perm="integration:integration:create", effect="write", name="integration_create",
    description="新建服务集成（名称项目内唯一；token Fernet 加密）",
    http={"method": "POST", "path": "/service-integrations", "tags": ["platform_ops"],
          "status": 201},
)
async def integration_create(payload: schemas.IntegrationCreateIn,
                             ctx) -> schemas.IntegrationOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("integration:integration:create")
    assert ctx.db is not None
    if await _int_name_taken(ctx.db, payload.project_id, payload.name):
        raise ApiError("conflict", "服务集成名已存在", 409, {"name": payload.name})
    _check_base_url(payload.base_url)
    row = ServiceIntegration(
        project_id=payload.project_id, kind=payload.kind, name=payload.name,
        base_url=payload.base_url, token_enc=enc_key(payload.token) if payload.token else None,
        description=payload.description, enabled=payload.enabled,
        created_by=ctx.user_id, updated_by=ctx.user_id)
    ctx.db.add(row)
    await ctx.db.commit()
    return _int_out(row)


@service(
    perm="integration:integration:update", effect="write", name="integration_update",
    description="更新服务集成（token=None 保留、空串清除）",
    http={"method": "PATCH", "path": "/service-integrations/{integration_id}",
          "tags": ["platform_ops"]},
)
async def integration_update(payload: schemas.IntegrationUpdateIn,
                             ctx) -> schemas.IntegrationOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("integration:integration:update")
    assert ctx.db is not None
    row = await _integration(ctx.db, payload.project_id, payload.integration_id)
    if payload.name is not None and payload.name != row.name:
        if await _int_name_taken(ctx.db, payload.project_id, payload.name, exclude=row.id):
            raise ApiError("conflict", "服务集成名已存在", 409, {"name": payload.name})
        row.name = payload.name
    if payload.base_url is not None:
        _check_base_url(payload.base_url)
        row.base_url = payload.base_url
    if payload.token is not None:
        row.token_enc = enc_key(payload.token) if payload.token else None
    if payload.description is not None:
        row.description = payload.description
    if payload.enabled is not None:
        row.enabled = payload.enabled
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _int_out(row)


@service(
    perm="integration:integration:delete", effect="destructive", name="integration_delete",
    description="删除服务集成",
    http={"method": "POST", "path": "/service-integrations/{integration_id}/delete",
          "tags": ["platform_ops"]},
)
async def integration_delete(payload: schemas.IntegrationDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("integration:integration:delete")
    assert ctx.db is not None
    row = await _integration(ctx.db, payload.project_id, payload.integration_id)
    await ctx.db.delete(row)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="integration:integration:update", effect="write", name="integration_status",
    description="启用/停用服务集成",
    http={"method": "POST", "path": "/service-integrations/{integration_id}/status",
          "tags": ["platform_ops"]},
)
async def integration_status(payload: schemas.IntegrationStatusIn,
                             ctx) -> schemas.IntegrationOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("integration:integration:update")
    assert ctx.db is not None
    row = await _integration(ctx.db, payload.project_id, payload.integration_id)
    row.enabled = payload.enabled
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _int_out(row)


def _probe_result(status: int, method: str, authenticated: bool) -> schemas.IntegrationTestOut:
    """把一次真实探测响应翻成可读结论；无令牌时如实标注「匿名探测」，绝不冒充已认证。"""
    ok = 200 <= status < 400
    if authenticated:
        if ok:
            return schemas.IntegrationTestOut(
                ok=True, http_status=status, authenticated=True,
                message=f"服务可达（{method} HTTP {status}）")
        return schemas.IntegrationTestOut(
            ok=False, http_status=status, authenticated=True,
            message=f"服务返回 HTTP {status}（请检查访问令牌或 base_url）")
    suffix = "；未配置访问令牌，本次为匿名探测"
    if ok:
        return schemas.IntegrationTestOut(
            ok=True, http_status=status, authenticated=False,
            message=f"服务可达（{method} HTTP {status}）" + suffix)
    return schemas.IntegrationTestOut(
        ok=False, http_status=status, authenticated=False,
        message=f"服务返回 HTTP {status}" + suffix)


async def _http_probe(url: str, token: str) -> schemas.IntegrationTestOut:
    """按保存的 base_url 真实发起有限出站请求（HEAD，405/501 回退 GET）；单测可 monkeypatch。"""
    headers = {"Accept": "application/json, */*"}
    if token:
        headers["Authorization"] = "Bearer " + token
    try:
        async with httpx.AsyncClient(
            timeout=INT_TEST_TIMEOUT_SECONDS, follow_redirects=False, trust_env=False,
        ) as client:
            resp = await client.head(url, headers=headers)
            method, status = "HEAD", resp.status_code
            if status in (405, 501):
                async with client.stream("GET", url, headers=headers) as r2:
                    method, status = "GET", r2.status_code
    except httpx.HTTPError as e:
        return schemas.IntegrationTestOut(
            ok=False, message="连接失败：" + type(e).__name__ + "：" + str(e)[:200],
            http_status=None, authenticated=bool(token))
    return _probe_result(status, method, bool(token))


async def _probe_integration(url: str, token: str) -> schemas.IntegrationTestOut:
    _check_base_url(url)
    _assert_public_host(url)
    return await _http_probe(url, token)


@service(
    perm="integration:integration:update", effect="write", name="integration_test",
    description="测试服务集成连通性（SSRF 闸 + 5 秒超时 + 不跟随重定向；无令牌如实标注匿名探测）",
    http={"method": "POST", "path": "/service-integrations/{integration_id}/test",
          "tags": ["platform_ops"]},
)
async def integration_test(payload: schemas.IntegrationTestIn,
                           ctx) -> schemas.IntegrationTestOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("integration:integration:update")
    assert ctx.db is not None
    row = await _integration(ctx.db, payload.project_id, payload.integration_id)
    token = ""
    if row.token_enc:
        try:
            token = dec_key(row.token_enc)
        except ApiError:
            return schemas.IntegrationTestOut(
                ok=False, message="保存的令牌无法解密，请重新填写令牌后再测试",
                http_status=None, authenticated=False)
    return await _probe_integration(row.base_url, token)


# ══════════ 资源池 ══════════
def _pool_out(r: ResourcePool) -> schemas.PoolOut:
    return schemas.PoolOut(
        id=r.id, project_id=r.project_id, name=r.name, kind=r.kind,
        description=r.description, capacity=r.capacity, enabled=r.enabled,
        created_by=r.created_by, created_at=schemas.iso(r.created_at),
        updated_at=schemas.iso(r.updated_at))


async def _pool(db, project_id: str, pid: str) -> ResourcePool:
    row = (await db.execute(select(ResourcePool).where(
        ResourcePool.id == pid, ResourcePool.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "资源池不存在", 404, {"pool_id": pid})
    return row


async def _pool_name_taken(db, project_id: str, name: str, exclude: str | None = None) -> bool:
    stmt = select(ResourcePool.id).where(
        ResourcePool.project_id == project_id, ResourcePool.name == name)
    if exclude:
        stmt = stmt.where(ResourcePool.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


@service(
    perm="resource:pool:read", effect="read", name="resource_pool_list",
    description="资源池列表（关键词/只看启用）",
    http={"method": "GET", "path": "/resource-pools", "tags": ["platform_ops"]},
)
async def resource_pool_list(payload: schemas.PoolListIn, ctx) -> schemas.PoolListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("resource:pool:read")
    assert ctx.db is not None
    stmt = select(ResourcePool).where(ResourcePool.project_id == payload.project_id)
    if payload.enabled_only:
        stmt = stmt.where(ResourcePool.enabled.is_(True))
    if payload.keyword:
        stmt = stmt.where(ResourcePool.name.contains(payload.keyword, autoescape=True))
    rows = (await ctx.db.execute(stmt.order_by(
        ResourcePool.created_at, ResourcePool.id))).scalars().all()
    return schemas.PoolListOut(items=[_pool_out(r) for r in rows])


@service(
    perm="resource:pool:read", effect="read", name="resource_pool_get",
    description="资源池详情",
    http={"method": "GET", "path": "/resource-pools/{pool_id}", "tags": ["platform_ops"]},
)
async def resource_pool_get(payload: schemas.PoolGetIn, ctx) -> schemas.PoolOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("resource:pool:read")
    assert ctx.db is not None
    return _pool_out(await _pool(ctx.db, payload.project_id, payload.pool_id))


@service(
    perm="resource:pool:create", effect="write", name="resource_pool_create",
    description="新建资源池（名称项目内唯一；容量仅登记）",
    http={"method": "POST", "path": "/resource-pools", "tags": ["platform_ops"],
          "status": 201},
)
async def resource_pool_create(payload: schemas.PoolCreateIn, ctx) -> schemas.PoolOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("resource:pool:create")
    assert ctx.db is not None
    # 五格配额里 resource_pool 这一格此前也是假门（配额页能改、资源池照样建）。
    # 门挪到重名判断之前：与 api/performance 两域同一个顺序口径——两道都该撞时先答
    # 「能不能长」，别让 409 把用户支去改一个改了也没用的名字。
    # module 传 None：QUOTA_MODULES 只有五个测试域，资源池不是模块开关的一档，
    # 硬编一个"资源池模块"等于自造词表（该词表扩展属业主裁定）。
    await ensure_project_writable(ctx, payload.project_id)
    await quota_gate(ctx, payload.project_id, kind="resource_pool")
    if await _pool_name_taken(ctx.db, payload.project_id, payload.name):
        raise ApiError("conflict", "资源池名已存在", 409, {"name": payload.name})
    row = ResourcePool(project_id=payload.project_id, name=payload.name, kind=payload.kind,
                       description=payload.description, capacity=payload.capacity,
                       enabled=payload.enabled, created_by=ctx.user_id,
                       updated_by=ctx.user_id)
    ctx.db.add(row)
    await ctx.db.commit()
    return _pool_out(row)


@service(
    perm="resource:pool:update", effect="write", name="resource_pool_update",
    description="更新资源池（含启停）",
    http={"method": "PATCH", "path": "/resource-pools/{pool_id}", "tags": ["platform_ops"]},
)
async def resource_pool_update(payload: schemas.PoolUpdateIn, ctx) -> schemas.PoolOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("resource:pool:update")
    assert ctx.db is not None
    row = await _pool(ctx.db, payload.project_id, payload.pool_id)
    if payload.name is not None and payload.name != row.name:
        if await _pool_name_taken(ctx.db, payload.project_id, payload.name, exclude=row.id):
            raise ApiError("conflict", "资源池名已存在", 409, {"name": payload.name})
        row.name = payload.name
    if payload.kind is not None:
        row.kind = payload.kind
    if payload.description is not None:
        row.description = payload.description
    if payload.capacity is not None:
        row.capacity = payload.capacity
    if payload.enabled is not None:
        row.enabled = payload.enabled
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _pool_out(row)


@service(
    perm="resource:pool:delete", effect="destructive", name="resource_pool_delete",
    description="删除资源池",
    http={"method": "POST", "path": "/resource-pools/{pool_id}/delete",
          "tags": ["platform_ops"]},
)
async def resource_pool_delete(payload: schemas.PoolDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("resource:pool:delete")
    assert ctx.db is not None
    row = await _pool(ctx.db, payload.project_id, payload.pool_id)
    await ctx.db.delete(row)
    await ctx.db.commit()
    return OkOut(ok=True)


# ── 系统级资源池（0138；project_id IS NULL，仅系统管理员） ────────────────
async def _system_pool(db, pid: str) -> ResourcePool:
    row = (await db.execute(select(ResourcePool).where(
        ResourcePool.id == pid, ResourcePool.project_id.is_(None)))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "系统级资源池不存在", 404, {"pool_id": pid})
    return row


async def _system_pool_name_taken(db, name: str, exclude: str | None = None) -> bool:
    stmt = select(ResourcePool.id).where(
        ResourcePool.project_id.is_(None), ResourcePool.name == name)
    if exclude:
        stmt = stmt.where(ResourcePool.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


@service(
    perm="system:resource_pool:read", effect="read", name="system_resource_pool_list",
    description="系统级资源池列表（project_id 为空的注册项；关键词/只看启用）",
    http={"method": "GET", "path": "/system/resource-pools", "tags": ["platform_ops"]},
    tool=False,
)
async def system_resource_pool_list(payload: schemas.SystemPoolListIn,
                                    ctx) -> schemas.PoolListOut:
    ctx.require("system:resource_pool:read")
    assert ctx.db is not None
    stmt = select(ResourcePool).where(ResourcePool.project_id.is_(None))
    if payload.enabled_only:
        stmt = stmt.where(ResourcePool.enabled.is_(True))
    if payload.keyword:
        stmt = stmt.where(ResourcePool.name.contains(payload.keyword, autoescape=True))
    rows = (await ctx.db.execute(stmt.order_by(
        ResourcePool.created_at, ResourcePool.id))).scalars().all()
    return schemas.PoolListOut(items=[_pool_out(r) for r in rows])


@service(
    perm="system:resource_pool:read", effect="read", name="system_resource_pool_get",
    description="系统级资源池详情",
    http={"method": "GET", "path": "/system/resource-pools/{pool_id}",
          "tags": ["platform_ops"]},
    tool=False,
)
async def system_resource_pool_get(payload: schemas.SystemPoolGetIn,
                                   ctx) -> schemas.PoolOut:
    ctx.require("system:resource_pool:read")
    assert ctx.db is not None
    return _pool_out(await _system_pool(ctx.db, payload.pool_id))


@service(
    perm="system:resource_pool:create", effect="write", name="system_resource_pool_create",
    description="新建系统级资源池（仅系统管理员；名称系统级唯一；容量仅登记）",
    http={"method": "POST", "path": "/system/resource-pools", "tags": ["platform_ops"],
          "status": 201},
    tool=False,
)
async def system_resource_pool_create(payload: schemas.SystemPoolCreateIn,
                                      ctx) -> schemas.PoolOut:
    ctx.require("system:resource_pool:create")
    assert ctx.db is not None
    if await _system_pool_name_taken(ctx.db, payload.name):
        raise ApiError("conflict", "系统级资源池名已存在", 409, {"name": payload.name})
    row = ResourcePool(project_id=None, name=payload.name, kind=payload.kind,
                       description=payload.description, capacity=payload.capacity,
                       enabled=payload.enabled, created_by=ctx.user_id,
                       updated_by=ctx.user_id)
    ctx.db.add(row)
    await ctx.db.commit()
    return _pool_out(row)


@service(
    perm="system:resource_pool:update", effect="write", name="system_resource_pool_update",
    description="更新系统级资源池（含启停；仅系统管理员）",
    http={"method": "PATCH", "path": "/system/resource-pools/{pool_id}",
          "tags": ["platform_ops"]},
    tool=False,
)
async def system_resource_pool_update(payload: schemas.SystemPoolUpdateIn,
                                      ctx) -> schemas.PoolOut:
    ctx.require("system:resource_pool:update")
    assert ctx.db is not None
    row = await _system_pool(ctx.db, payload.pool_id)
    if payload.name is not None and payload.name != row.name:
        if await _system_pool_name_taken(ctx.db, payload.name, exclude=row.id):
            raise ApiError("conflict", "系统级资源池名已存在", 409, {"name": payload.name})
        row.name = payload.name
    if payload.kind is not None:
        row.kind = payload.kind
    if payload.description is not None:
        row.description = payload.description
    if payload.capacity is not None:
        row.capacity = payload.capacity
    if payload.enabled is not None:
        row.enabled = payload.enabled
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _pool_out(row)


@service(
    perm="system:resource_pool:update", effect="write", name="system_resource_pool_status",
    description="启用/停用系统级资源池",
    http={"method": "POST", "path": "/system/resource-pools/{pool_id}/status",
          "tags": ["platform_ops"]},
    tool=False,
)
async def system_resource_pool_status(payload: schemas.SystemPoolStatusIn,
                                      ctx) -> schemas.PoolOut:
    ctx.require("system:resource_pool:update")
    assert ctx.db is not None
    row = await _system_pool(ctx.db, payload.pool_id)
    row.enabled = payload.enabled
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _pool_out(row)


@service(
    perm="system:resource_pool:delete", effect="destructive",
    name="system_resource_pool_delete",
    description="删除系统级资源池（仅系统管理员）",
    http={"method": "POST", "path": "/system/resource-pools/{pool_id}/delete",
          "tags": ["platform_ops"]},
    tool=False,
)
async def system_resource_pool_delete(payload: schemas.SystemPoolDeleteIn,
                                      ctx) -> OkOut:
    ctx.require("system:resource_pool:delete")
    assert ctx.db is not None
    row = await _system_pool(ctx.db, payload.pool_id)
    await ctx.db.delete(row)
    await ctx.db.commit()
    return OkOut(ok=True)


# ══════════ 插件 ══════════
def _plugin_out(r: Plugin) -> schemas.PluginOut:
    return schemas.PluginOut(
        id=r.id, project_id=r.project_id, name=r.name, kind=r.kind, version=r.version,
        description=r.description, config=r.config, enabled=r.enabled, loadable=False,
        created_by=r.created_by, created_at=schemas.iso(r.created_at),
        updated_at=schemas.iso(r.updated_at))


async def _plugin(db, project_id: str, pid: str) -> Plugin:
    row = (await db.execute(select(Plugin).where(
        Plugin.id == pid, Plugin.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "插件不存在", 404, {"plugin_id": pid})
    return row


async def _plugin_name_taken(db, project_id: str, name: str, exclude: str | None = None) -> bool:
    stmt = select(Plugin.id).where(Plugin.project_id == project_id, Plugin.name == name)
    if exclude:
        stmt = stmt.where(Plugin.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


@service(
    perm="plugin:plugin:read", effect="read", name="plugin_meta",
    description="插件类型词表与装载状态说明（当前版本无装载点）",
    http={"method": "GET", "path": "/plugins/meta", "tags": ["platform_ops"]},
)
async def plugin_meta(payload: schemas.PluginMetaIn, ctx) -> schemas.PluginMetaOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("plugin:plugin:read")
    return schemas.PluginMetaOut(
        kinds=list(PLUGIN_KINDS),
        note="插件清单只做登记：当前版本没有动态装载点，协议与断言仍走内置实现。")


@service(
    perm="plugin:plugin:read", effect="read", name="plugin_list",
    description="插件列表（关键词/只看启用）",
    http={"method": "GET", "path": "/plugins", "tags": ["platform_ops"]},
)
async def plugin_list(payload: schemas.PluginListIn, ctx) -> schemas.PluginListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("plugin:plugin:read")
    assert ctx.db is not None
    stmt = select(Plugin).where(Plugin.project_id == payload.project_id)
    if payload.enabled_only:
        stmt = stmt.where(Plugin.enabled.is_(True))
    if payload.keyword:
        stmt = stmt.where(or_(
            Plugin.name.contains(payload.keyword, autoescape=True),
            Plugin.description.contains(payload.keyword, autoescape=True),
        ))
    rows = (await ctx.db.execute(stmt.order_by(Plugin.created_at, Plugin.id))).scalars().all()
    return schemas.PluginListOut(items=[_plugin_out(r) for r in rows])


@service(
    perm="plugin:plugin:read", effect="read", name="plugin_get",
    description="插件详情",
    http={"method": "GET", "path": "/plugins/{plugin_id}", "tags": ["platform_ops"]},
)
async def plugin_get(payload: schemas.PluginGetIn, ctx) -> schemas.PluginOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("plugin:plugin:read")
    assert ctx.db is not None
    return _plugin_out(await _plugin(ctx.db, payload.project_id, payload.plugin_id))


@service(
    perm="plugin:plugin:create", effect="write", name="plugin_create",
    description="登记插件（名称项目内唯一；config 必须是合法 JSON）",
    http={"method": "POST", "path": "/plugins", "tags": ["platform_ops"], "status": 201},
)
async def plugin_create(payload: schemas.PluginCreateIn, ctx) -> schemas.PluginOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("plugin:plugin:create")
    assert ctx.db is not None
    if await _plugin_name_taken(ctx.db, payload.project_id, payload.name):
        raise ApiError("conflict", "插件名已存在", 409, {"name": payload.name})
    _check_json("config", payload.config)
    row = Plugin(project_id=payload.project_id, name=payload.name, kind=payload.kind,
                 version=payload.version, description=payload.description,
                 config=payload.config, enabled=payload.enabled,
                 created_by=ctx.user_id, updated_by=ctx.user_id)
    ctx.db.add(row)
    await ctx.db.commit()
    return _plugin_out(row)


@service(
    perm="plugin:plugin:update", effect="write", name="plugin_update",
    description="更新插件登记（config 合法性校验）",
    http={"method": "PATCH", "path": "/plugins/{plugin_id}", "tags": ["platform_ops"]},
)
async def plugin_update(payload: schemas.PluginUpdateIn, ctx) -> schemas.PluginOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("plugin:plugin:update")
    assert ctx.db is not None
    row = await _plugin(ctx.db, payload.project_id, payload.plugin_id)
    if payload.name is not None and payload.name != row.name:
        if await _plugin_name_taken(ctx.db, payload.project_id, payload.name, exclude=row.id):
            raise ApiError("conflict", "插件名已存在", 409, {"name": payload.name})
        row.name = payload.name
    if payload.kind is not None:
        row.kind = payload.kind
    if payload.version is not None:
        row.version = payload.version
    if payload.description is not None:
        row.description = payload.description
    if payload.config is not None:
        _check_json("config", payload.config)
        row.config = payload.config
    if payload.enabled is not None:
        row.enabled = payload.enabled
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _plugin_out(row)


@service(
    perm="plugin:plugin:delete", effect="destructive", name="plugin_delete",
    description="删除插件登记",
    http={"method": "POST", "path": "/plugins/{plugin_id}/delete", "tags": ["platform_ops"]},
)
async def plugin_delete(payload: schemas.PluginDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("plugin:plugin:delete")
    assert ctx.db is not None
    row = await _plugin(ctx.db, payload.project_id, payload.plugin_id)
    await ctx.db.delete(row)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="plugin:plugin:update", effect="write", name="plugin_status",
    description="启用/停用插件登记（不代表已装载）",
    http={"method": "POST", "path": "/plugins/{plugin_id}/status", "tags": ["platform_ops"]},
)
async def plugin_status(payload: schemas.PluginStatusIn, ctx) -> schemas.PluginOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("plugin:plugin:update")
    assert ctx.db is not None
    row = await _plugin(ctx.db, payload.project_id, payload.plugin_id)
    row.enabled = payload.enabled
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _plugin_out(row)


# ── 系统级插件（0138；project_id IS NULL，仅系统管理员） ────────────────
async def _system_plugin(db, pid: str) -> Plugin:
    row = (await db.execute(select(Plugin).where(
        Plugin.id == pid, Plugin.project_id.is_(None)))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "系统级插件不存在", 404, {"plugin_id": pid})
    return row


async def _system_plugin_name_taken(db, name: str, exclude: str | None = None) -> bool:
    stmt = select(Plugin.id).where(Plugin.project_id.is_(None), Plugin.name == name)
    if exclude:
        stmt = stmt.where(Plugin.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


@service(
    perm="system:plugin:read", effect="read", name="system_plugin_meta",
    description="系统级插件类型词表与装载状态说明（当前版本无装载点）",
    http={"method": "GET", "path": "/system/plugins/meta", "tags": ["platform_ops"]},
    tool=False,
)
async def system_plugin_meta(payload: schemas.SystemPluginMetaIn,
                             ctx) -> schemas.PluginMetaOut:
    ctx.require("system:plugin:read")
    return schemas.PluginMetaOut(
        kinds=list(PLUGIN_KINDS),
        note="插件清单只做登记：当前版本没有动态装载点，协议与断言仍走内置实现。")


@service(
    perm="system:plugin:read", effect="read", name="system_plugin_list",
    description="系统级插件登记列表（project_id 为空；关键词/只看启用）",
    http={"method": "GET", "path": "/system/plugins", "tags": ["platform_ops"]},
    tool=False,
)
async def system_plugin_list(payload: schemas.SystemPluginListIn,
                             ctx) -> schemas.PluginListOut:
    ctx.require("system:plugin:read")
    assert ctx.db is not None
    stmt = select(Plugin).where(Plugin.project_id.is_(None))
    if payload.enabled_only:
        stmt = stmt.where(Plugin.enabled.is_(True))
    if payload.keyword:
        stmt = stmt.where(or_(
            Plugin.name.contains(payload.keyword, autoescape=True),
            Plugin.description.contains(payload.keyword, autoescape=True),
        ))
    rows = (await ctx.db.execute(stmt.order_by(Plugin.created_at, Plugin.id))).scalars().all()
    return schemas.PluginListOut(items=[_plugin_out(r) for r in rows])


@service(
    perm="system:plugin:read", effect="read", name="system_plugin_get",
    description="系统级插件详情",
    http={"method": "GET", "path": "/system/plugins/{plugin_id}", "tags": ["platform_ops"]},
    tool=False,
)
async def system_plugin_get(payload: schemas.SystemPluginGetIn,
                            ctx) -> schemas.PluginOut:
    ctx.require("system:plugin:read")
    assert ctx.db is not None
    return _plugin_out(await _system_plugin(ctx.db, payload.plugin_id))


@service(
    perm="system:plugin:create", effect="write", name="system_plugin_create",
    description="登记系统级插件（仅系统管理员；名称系统级唯一；config 必须是合法 JSON）",
    http={"method": "POST", "path": "/system/plugins", "tags": ["platform_ops"],
          "status": 201},
    tool=False,
)
async def system_plugin_create(payload: schemas.SystemPluginCreateIn,
                               ctx) -> schemas.PluginOut:
    ctx.require("system:plugin:create")
    assert ctx.db is not None
    if await _system_plugin_name_taken(ctx.db, payload.name):
        raise ApiError("conflict", "系统级插件名已存在", 409, {"name": payload.name})
    _check_json("config", payload.config)
    row = Plugin(project_id=None, name=payload.name, kind=payload.kind,
                 version=payload.version, description=payload.description,
                 config=payload.config, enabled=payload.enabled,
                 created_by=ctx.user_id, updated_by=ctx.user_id)
    ctx.db.add(row)
    await ctx.db.commit()
    return _plugin_out(row)


@service(
    perm="system:plugin:update", effect="write", name="system_plugin_update",
    description="更新系统级插件登记（配置 JSON 校验；仅系统管理员）",
    http={"method": "PATCH", "path": "/system/plugins/{plugin_id}",
          "tags": ["platform_ops"]},
    tool=False,
)
async def system_plugin_update(payload: schemas.SystemPluginUpdateIn,
                               ctx) -> schemas.PluginOut:
    ctx.require("system:plugin:update")
    assert ctx.db is not None
    row = await _system_plugin(ctx.db, payload.plugin_id)
    if payload.name is not None and payload.name != row.name:
        if await _system_plugin_name_taken(ctx.db, payload.name, exclude=row.id):
            raise ApiError("conflict", "系统级插件名已存在", 409, {"name": payload.name})
        row.name = payload.name
    if payload.kind is not None:
        row.kind = payload.kind
    if payload.version is not None:
        row.version = payload.version
    if payload.description is not None:
        row.description = payload.description
    if payload.config is not None:
        _check_json("config", payload.config)
        row.config = payload.config
    if payload.enabled is not None:
        row.enabled = payload.enabled
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _plugin_out(row)


@service(
    perm="system:plugin:update", effect="write", name="system_plugin_status",
    description="启用/停用系统级插件登记（不代表已装载）",
    http={"method": "POST", "path": "/system/plugins/{plugin_id}/status",
          "tags": ["platform_ops"]},
    tool=False,
)
async def system_plugin_status(payload: schemas.SystemPluginStatusIn,
                               ctx) -> schemas.PluginOut:
    ctx.require("system:plugin:update")
    assert ctx.db is not None
    row = await _system_plugin(ctx.db, payload.plugin_id)
    row.enabled = payload.enabled
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _plugin_out(row)


@service(
    perm="system:plugin:delete", effect="destructive", name="system_plugin_delete",
    description="删除系统级插件登记（仅系统管理员）",
    http={"method": "POST", "path": "/system/plugins/{plugin_id}/delete",
          "tags": ["platform_ops"]},
    tool=False,
)
async def system_plugin_delete(payload: schemas.SystemPluginDeleteIn,
                               ctx) -> OkOut:
    ctx.require("system:plugin:delete")
    assert ctx.db is not None
    row = await _system_plugin(ctx.db, payload.plugin_id)
    await ctx.db.delete(row)
    await ctx.db.commit()
    return OkOut(ok=True)


# ══════════ 系统信息 / 许可证 ══════════
def _decode_license_payload(raw: str) -> tuple[dict | None, list[str]]:
    """把上传的授权文本解成 JSON 对象：支持原始 JSON 或 Base64(JSON)。"""
    s = raw.strip()
    if not s:
        return None, ["授权内容为空"]
    try:
        obj = json.loads(s)
    except (TypeError, ValueError):
        try:
            compact = "".join(s.split())
            pad = "=" * (-len(compact) % 4)
            decoded = base64.b64decode(compact + pad).decode("utf-8")
            obj = json.loads(decoded)
        except (binascii.Error, UnicodeDecodeError, ValueError, TypeError):
            return None, ["不是合法的 JSON 或 Base64 编码的 JSON"]
    if not isinstance(obj, dict):
        return None, ["授权内容必须是 JSON 对象"]
    return obj, []


def _parse_license_expiry(raw: object) -> tuple[str | None, bool, list[str]]:
    """解析到期字段：YYYY-MM-DD 或 ISO 8601。返回 (规范化字符串, 是否已过期, 错误)。"""
    if raw is None or (isinstance(raw, str) and not raw.strip()):
        return None, False, []
    if not isinstance(raw, str):
        return None, False, ["expires_at 必须是日期字符串"]
    s = raw.strip()
    if len(s) == 10:
        try:
            d = date.fromisoformat(s)
        except ValueError:
            return None, False, ["expires_at 必须为 YYYY-MM-DD 或 ISO 8601 时间"]
        return s, d < datetime.now(UTC).date(), []
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        return None, False, ["expires_at 必须为 YYYY-MM-DD 或 ISO 8601 时间"]
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC).isoformat(), dt.astimezone(UTC) <= datetime.now(UTC), []


def _expired_at_read(expires_at: str | None) -> bool:
    """读取存储行时按 expires_at 现算是否过期（保存时有效 ≠ 永远有效）。"""
    _norm, expired, errs = _parse_license_expiry(expires_at)
    return bool(expired and not errs)


def validate_license_code(raw: str) -> schemas.LicenseValidateOut:
    """结构 + 有效期校验（本地能力边界：不验商业签名，也不做任何硬件绑定）。"""
    obj, errors = _decode_license_payload(raw)
    if obj is None:
        return schemas.LicenseValidateOut(valid=False, errors=errors, status="invalid")
    edition = obj.get("edition")
    if not isinstance(edition, str) or not edition.strip():
        errors.append("缺少版本类型（edition）")
    elif len(edition.strip()) > 32:
        errors.append("edition 长度不能超过 32")

    def _opt_str(key: str, cap: int) -> str | None:
        v = obj.get(key)
        if v is None:
            return None
        if not isinstance(v, str):
            errors.append(f"{key} 必须是字符串")
            return None
        if len(v) > cap:
            errors.append(f"{key} 长度不能超过 {cap}")
            return None
        return v.strip()

    corporation = _opt_str("corporation", 200)
    product = _opt_str("product", 128)
    license_version = _opt_str("license_version", 32)
    serial_no = _opt_str("serial_no", 128)
    remark_raw = obj.get("remark")
    remark: str | None = None
    if remark_raw is not None:
        if not isinstance(remark_raw, str):
            errors.append("remark 必须是字符串")
        else:
            remark = remark_raw
    count_raw = obj.get("count")
    count: int | None = None
    if count_raw is not None:
        if isinstance(count_raw, bool) or not isinstance(count_raw, int) or count_raw <= 0:
            errors.append("count 必须是正整数")
        else:
            count = count_raw
    raw_features = obj.get("features")
    features = dict(LICENSE_DEFAULT_FEATURES)
    if raw_features is not None:
        if not isinstance(raw_features, dict):
            errors.append("features 必须是布尔映射")
        else:
            for fk, fv in raw_features.items():
                if not isinstance(fk, str) or not fk.strip():
                    errors.append("features 的键必须是非空字符串")
                    continue
                if not isinstance(fv, bool):
                    errors.append(f"features.{fk} 必须是布尔值")
                    continue
                features[fk.strip()] = fv
    expires_at, expired, exp_errors = _parse_license_expiry(obj.get("expires_at"))
    errors.extend(exp_errors)
    if expired and not exp_errors:
        errors.append("许可证已过期（expires_at=" + str(expires_at) + "）")
    valid = not errors
    return schemas.LicenseValidateOut(
        valid=valid, errors=errors,
        edition=edition.strip() if isinstance(edition, str) and edition.strip() else None,
        corporation=corporation, product=product, license_version=license_version,
        serial_no=serial_no, expires_at=expires_at, expired=expired, count=count,
        remark=remark, features=features, status="valid" if valid else "invalid",
    )


async def _license_row(db) -> SystemLicense | None:
    return (await db.execute(select(SystemLicense).where(
        SystemLicense.id == LICENSE_ROW_ID))).scalar_one_or_none()


def _community_license() -> schemas.LicenseOut:
    return schemas.LicenseOut(
        edition="community", licensed=True, enforced=False, expires_at=None,
        features=dict(LICENSE_DEFAULT_FEATURES), note=LICENSE_NOTE_COMMUNITY,
        status="community", valid=True, errors=[], has_license=False,
    )


def _license_out(row: SystemLicense) -> schemas.LicenseOut:
    expired = _expired_at_read(row.expires_at)
    valid = bool(row.valid) and not expired
    features = dict(LICENSE_DEFAULT_FEATURES)
    if isinstance(row.features, dict):
        for k, v in row.features.items():
            if isinstance(k, str) and isinstance(v, bool):
                features[k] = v
    errors = list(row.errors or [])
    if expired and not any("过期" in e for e in errors):
        errors.append("许可证已过期（expires_at=" + str(row.expires_at) + "）")
    note = LICENSE_NOTE_LOCAL if valid else (
        "许可证已失效或已过期；本版本不启用功能门，不会因许可证拦截任何功能。")
    return schemas.LicenseOut(
        edition=row.edition or "community", licensed=valid, enforced=False,
        expires_at=row.expires_at, features=features, note=note,
        status="valid" if valid else "invalid", valid=valid,
        corporation=row.corporation, product=row.product,
        license_version=row.license_version, serial_no=row.serial_no,
        count=row.count, remark=row.remark, errors=errors, has_license=True,
        updated_at=schemas.iso(row.updated_at), updated_by=row.updated_by,
    )


@service(
    perm="system:info:read", effect="read", name="system_info",
    description="系统信息（版本、迁移头、版本类型；有授权行时反映授权版本）",
    http={"method": "GET", "path": "/system/info", "tags": ["platform_ops"]},
)
async def system_info(payload: schemas.SystemInfoIn, ctx) -> schemas.SystemInfoOut:
    ctx.require("system:info:read")
    assert ctx.db is not None
    row = (await ctx.db.execute(text("SELECT version_num FROM alembic_version"))).first()
    lic_row = await _license_row(ctx.db)
    if lic_row is None:
        edition, licensed, note = "community", True, LICENSE_NOTE_COMMUNITY
    else:
        expired = _expired_at_read(lic_row.expires_at)
        licensed = bool(lic_row.valid) and not expired
        edition = lic_row.edition or "community"
        note = LICENSE_NOTE_LOCAL if licensed else (
            "许可证已失效或已过期；本版本不启用功能门，不会因许可证拦截任何功能。")
    return schemas.SystemInfoOut(
        version=APP_VERSION, migration_head=row[0] if row else None,
        edition=edition, licensed=licensed, license_enforced=False, note=note)


@service(
    perm="system:info:read", effect="read", name="system_license",
    description="许可证状态（有上传授权则读存储并按有效期现算；无则社区版：不强制、无到期）",
    http={"method": "GET", "path": "/system/license", "tags": ["platform_ops"]},
)
async def system_license(payload: schemas.LicenseIn, ctx) -> schemas.LicenseOut:
    ctx.require("system:info:read")
    assert ctx.db is not None
    row = await _license_row(ctx.db)
    if row is None:
        return _community_license()
    return _license_out(row)


@service(
    perm="system:license:read", effect="read", name="system_license_detail",
    description="授权管理详情（系统管理员；含字段表、校验结果与上传时间）",
    http={"method": "GET", "path": "/system/license/detail", "tags": ["platform_ops"]},
    tool=False,
)
async def system_license_detail(payload: schemas.LicenseIn, ctx) -> schemas.LicenseOut:
    ctx.require("system:license:read")
    assert ctx.db is not None
    row = await _license_row(ctx.db)
    if row is None:
        return _community_license()
    return _license_out(row)


@service(
    perm="system:license:update", effect="read", name="system_license_validate",
    description="校验授权码文本（JSON 或 Base64(JSON)；不落库）",
    http={"method": "POST", "path": "/system/license/validate", "tags": ["platform_ops"]},
    tool=False,
)
async def system_license_validate(payload: schemas.LicenseValidateIn,
                                  ctx) -> schemas.LicenseValidateOut:
    ctx.require("system:license:update")
    return validate_license_code(payload.license_code)


@service(
    perm="system:license:update", effect="write", name="system_license_update",
    description="保存授权码（系统管理员；结构与有效期不合法 422 整批拒绝，不落半截）",
    http={"method": "POST", "path": "/system/license", "tags": ["platform_ops"]},
    tool=False,
)
async def system_license_update(payload: schemas.LicenseUpdateIn,
                                ctx) -> schemas.LicenseOut:
    ctx.require("system:license:update")
    assert ctx.db is not None
    result = validate_license_code(payload.license_code)
    if not result.valid:
        raise ApiError("invalid_license", "授权码校验未通过：" + "；".join(result.errors), 422,
                       {"errors": result.errors})
    row = await _license_row(ctx.db)
    if row is None:
        row = SystemLicense(id=LICENSE_ROW_ID)
        ctx.db.add(row)
    row.license_code = payload.license_code.strip()
    row.edition = result.edition
    row.corporation = result.corporation
    row.product = result.product
    row.license_version = result.license_version
    row.serial_no = result.serial_no
    row.expires_at = result.expires_at
    row.count = result.count
    row.remark = result.remark
    row.features = result.features
    row.status = "valid"
    row.valid = True
    row.errors = []
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _license_out(row)


@service(
    perm="system:license:update", effect="destructive", name="system_license_reset",
    description="清除已上传授权（回到社区版默认口径；不影响任何功能可用性）",
    http={"method": "POST", "path": "/system/license/reset", "tags": ["platform_ops"]},
    tool=False,
)
async def system_license_reset(payload: schemas.LicenseIn, ctx) -> schemas.LicenseOut:
    ctx.require("system:license:update")
    assert ctx.db is not None
    row = await _license_row(ctx.db)
    if row is not None:
        await ctx.db.delete(row)
        await ctx.db.commit()
    return _community_license()


@service(
    perm="system:info:read", effect="read", name="system_parameters_get",
    description="读取平台基础参数（站点、监控、浏览器网格、帮助文档）",
    http={"method": "GET", "path": "/system-parameters", "tags": ["platform_ops"]},
)
async def system_parameters_get(payload: schemas.SystemParametersIn,
                                ctx) -> schemas.SystemParametersOut:
    ctx.require("system:info:read")
    assert ctx.db is not None
    rows = (await ctx.db.execute(select(SystemParameter))).scalars().all()
    found = {r.key: r for r in rows}
    latest = max((r.updated_at for r in rows), default=None)
    return schemas.SystemParametersOut(
        values={key: found[key].value if key in found else "" for key in SYSTEM_PARAMETER_KEYS},
        updated_at=schemas.iso(latest),
    )


@service(
    perm="system:info:update", effect="write", name="system_parameters_update",
    description="保存平台基础参数；空值表示清除，非法 URL 整批拒绝",
    http={"method": "PUT", "path": "/system-parameters", "tags": ["platform_ops"]},
)
async def system_parameters_update(payload: schemas.SystemParametersUpdateIn,
                                   ctx) -> schemas.SystemParametersOut:
    ctx.require("system:info:update")
    assert ctx.db is not None
    if set(payload.values) != set(SYSTEM_PARAMETER_KEYS):
        raise ApiError("validation_error", "参数键必须恰好为：" + "、".join(SYSTEM_PARAMETER_KEYS), 422)
    for key, raw in payload.values.items():
        value = raw.strip()
        if not value:
            continue
        # D692（缺口 A3）：site_name 是文本键（系统显示名），不做 URL 校验。
        if key not in SYSTEM_PARAMETER_URL_KEYS:
            continue
        parsed = urlparse(value)
        if parsed.scheme not in ("http", "https") or not parsed.netloc:
            raise ApiError("bad_url", key + " 必须是 http(s) URL", 422, {"key": key})
        if key == "site_url" and (parsed.path not in ("", "/") or parsed.query or parsed.fragment):
            raise ApiError("bad_url", "当前站点 URL 只填协议与主机（可带端口），不要带路径", 422,
                           {"key": key})
    rows = (await ctx.db.execute(select(SystemParameter))).scalars().all()
    found = {r.key: r for r in rows}
    for key in SYSTEM_PARAMETER_KEYS:
        row = found.get(key)
        if row is None:
            row = SystemParameter(key=key, value=payload.values[key].strip())
            ctx.db.add(row)
        else:
            row.value = payload.values[key].strip()
        row.updated_by = ctx.user_id
    await ctx.db.commit()
    return await system_parameters_get(schemas.SystemParametersIn(), ctx)


# ══════════ 模块开关 / 显示品牌 / 全局邮件（0130；存 system_parameter JSON 键）══════════
async def _param_row(db, key: str) -> SystemParameter | None:
    return (await db.execute(select(SystemParameter).where(
        SystemParameter.key == key))).scalar_one_or_none()


def _load_json_obj(row: SystemParameter | None) -> dict:
    if row is None or not row.value:
        return {}
    try:
        data = json.loads(row.value)
    except (TypeError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


async def _save_param_json(db, key: str, obj: dict, user_id: str) -> None:
    row = await _param_row(db, key)
    raw = json.dumps(obj, ensure_ascii=False, sort_keys=True)
    if row is None:
        db.add(SystemParameter(key=key, value=raw, updated_by=user_id))
    else:
        row.value = raw
        row.updated_by = user_id
    await db.commit()


@service(
    perm="system:info:read", effect="read", name="system_modules_get",
    description="模块开关（workstation/track/api/ui/performance/report；缺省全开）",
    http={"method": "GET", "path": "/system/modules", "tags": ["platform_ops"]},
    tool=False,
)
async def system_modules_get(payload: schemas.SystemModulesIn,
                             ctx) -> schemas.SystemModulesOut:
    ctx.require("system:info:read")
    assert ctx.db is not None
    row = await _param_row(ctx.db, MODULES_PARAM_KEY)
    stored = _load_json_obj(row)
    return schemas.SystemModulesOut(
        modules={m: bool(stored.get(m, True)) for m in SYSTEM_MODULES},
        updated_at=schemas.iso(row.updated_at) if row is not None else None,
    )


@service(
    perm="system:info:update", effect="write", name="system_modules_update",
    description="保存模块开关（仅系统管理员；只存显式关闭的模块，缺省全开）",
    http={"method": "PUT", "path": "/system/modules", "tags": ["platform_ops"]},
    tool=False,
)
async def system_modules_update(payload: schemas.SystemModulesUpdateIn,
                                ctx) -> schemas.SystemModulesOut:
    ctx.require("system:info:update")
    assert ctx.db is not None
    unknown = [m for m in payload.modules if m not in SYSTEM_MODULES]
    if unknown:
        raise ApiError("bad_request", "不支持的模块：" + "、".join(unknown) + "；可选："
                       + "、".join(SYSTEM_MODULES), 422, {"modules": unknown})
    row = await _param_row(ctx.db, MODULES_PARAM_KEY)
    stored = _load_json_obj(row)
    for m, enabled in payload.modules.items():
        if bool(enabled):
            stored.pop(m, None)
        else:
            stored[m] = False
    await _save_param_json(ctx.db, MODULES_PARAM_KEY, stored, ctx.user_id)
    return await system_modules_get(schemas.SystemModulesIn(), ctx)


def _display_out(stored: dict, updated_at: datetime | None) -> schemas.SystemDisplayOut:
    data = {k: (stored.get(k) if isinstance(stored.get(k), str) else v)
            for k, v in DISPLAY_DEFAULTS.items()}
    return schemas.SystemDisplayOut(**data, updated_at=schemas.iso(updated_at))


def _check_display(data: dict) -> None:
    if data.get("theme_style") not in DISPLAY_THEME_STYLES:
        raise ApiError("bad_request", "theme_style 必须为 " + "、".join(DISPLAY_THEME_STYLES), 422,
                       {"theme_style": data.get("theme_style")})
    if not _HEX_COLOR_RE.match(str(data.get("theme_color") or "")):
        raise ApiError("bad_request", "theme_color 必须是 #RRGGBB 或空", 422,
                       {"theme_color": data.get("theme_color")})


@service(
    perm="system:info:read", effect="read", name="system_display_get",
    description="显示与品牌配置（logo/标题/登录页/主题/CSS；未配置字段回空串）",
    http={"method": "GET", "path": "/system/display", "tags": ["platform_ops"]},
    tool=False,
)
async def system_display_get(payload: schemas.SystemDisplayIn,
                             ctx) -> schemas.SystemDisplayOut:
    ctx.require("system:info:read")
    assert ctx.db is not None
    row = await _param_row(ctx.db, DISPLAY_PARAM_KEY)
    return _display_out(_load_json_obj(row), row.updated_at if row is not None else None)


@service(
    perm="system:info:update", effect="write", name="system_display_update",
    description="保存显示与品牌配置（仅系统管理员；只改提交的字段，空串 = 清除）",
    http={"method": "PUT", "path": "/system/display", "tags": ["platform_ops"]},
    tool=False,
)
async def system_display_update(payload: schemas.SystemDisplayUpdateIn,
                                ctx) -> schemas.SystemDisplayOut:
    ctx.require("system:info:update")
    assert ctx.db is not None
    row = await _param_row(ctx.db, DISPLAY_PARAM_KEY)
    stored = _display_out(_load_json_obj(row), None).model_dump(exclude={"updated_at"})
    # HTTP 包装层会把 body 过一遍 dict(model) 再 model_validate，默认值也会被灌回来，
    # 所以 model_fields_set 分不出「没传」与「传了 None」——按值判定：None = 不改，空串 = 清除。
    for field in schemas.SystemDisplayUpdateIn.model_fields:
        value = getattr(payload, field)
        if value is not None:
            stored[field] = value.strip() if field != "css" else value
    _check_display(stored)
    await _save_param_json(ctx.db, DISPLAY_PARAM_KEY, stored, ctx.user_id)
    return await system_display_get(schemas.SystemDisplayIn(), ctx)


def _smtp_out(stored: dict, updated_at: datetime | None) -> schemas.SmtpConfigOut:
    tag = stored.get("password_enc")
    hint = None
    if tag:
        try:
            hint = mask_key(dec_key(str(tag)))
        except ApiError:
            hint = "[解密失败]"
    port_val = stored.get("port")
    return schemas.SmtpConfigOut(
        host=str(stored.get("host") or ""), port=port_val if isinstance(port_val, int) else None,
        account=str(stored.get("account") or ""), has_password=bool(tag),
        password_hint=hint, from_addr=str(stored.get("from_addr") or ""),
        recipient=str(stored.get("recipient") or ""), ssl=bool(stored.get("ssl")),
        tls=bool(stored.get("tls")), updated_at=schemas.iso(updated_at),
    )


def _check_smtp(stored: dict) -> None:
    if bool(stored.get("ssl")) and bool(stored.get("tls")):
        raise ApiError("invalid_smtp_config", "SSL 与 STARTTLS 不能同时开启", 422,
                       {"ssl": True, "tls": True})
    port_val = stored.get("port")
    if port_val is not None and (not isinstance(port_val, int) or not (1 <= port_val <= 65535)):
        raise ApiError("invalid_smtp_config", "端口必须在 1..65535 之间", 422,
                       {"port": port_val})


def _safe_dec(token: object) -> str:
    try:
        return dec_key(str(token))
    except ApiError:
        return ""


def _smtp_probe(cfg: dict, send_test: bool) -> schemas.SmtpTestOut:
    """同步 SMTP 探测（asyncio.to_thread 里跑；单测可 monkeypatch 本函数）。"""
    host, port = cfg["host"], cfg["port"]
    server = None
    try:
        if cfg.get("ssl"):
            server = smtplib.SMTP_SSL(host, port, timeout=SMTP_TIMEOUT_SECONDS)
        else:
            server = smtplib.SMTP(host, port, timeout=SMTP_TIMEOUT_SECONDS)
        server.ehlo()
        if cfg.get("tls") and not cfg.get("ssl"):
            server.starttls()
            server.ehlo()
        if cfg.get("account") and cfg.get("password"):
            server.login(cfg["account"], cfg["password"])
        if send_test:
            msg = EmailMessage()
            msg["Subject"] = "TestPilot SMTP 测试邮件"
            msg["From"] = cfg.get("from_addr") or cfg.get("account") or "noreply@testpilot.local"
            msg["To"] = cfg["recipient"]
            msg.set_content("这是一封来自 TestPilot 的 SMTP 测试邮件，用于验证全局邮件配置。")
            server.send_message(msg)
            return schemas.SmtpTestOut(ok=True, message="测试邮件已发送至 " + cfg["recipient"],
                                       sent_to=cfg["recipient"])
        return schemas.SmtpTestOut(ok=True, message="SMTP 连接与登录成功")
    except Exception as e:  # noqa: BLE001 —— 出站失败一律转成可读结果，不抛 500、不回显口令
        return schemas.SmtpTestOut(
            ok=False, message="SMTP 测试失败：" + type(e).__name__ + "：" + str(e)[:200],
            sent_to=None)
    finally:
        if server is not None:
            try:
                server.quit()
            except Exception:  # noqa: BLE001
                try:
                    server.close()
                except Exception:  # noqa: BLE001
                    pass


async def _smtp_stored(db) -> tuple[dict, datetime | None]:
    row = await _param_row(db, SMTP_PARAM_KEY)
    return _load_json_obj(row), row.updated_at if row is not None else None


@service(
    perm="system:info:read", effect="read", name="smtp_config_get",
    description="全局邮件 SMTP 配置（口令不回显，只给打码提示）",
    http={"method": "GET", "path": "/system/smtp-config", "tags": ["platform_ops"]},
    tool=False,
)
async def smtp_config_get(payload: schemas.SmtpConfigIn, ctx) -> schemas.SmtpConfigOut:
    ctx.require("system:info:read")
    assert ctx.db is not None
    stored, updated_at = await _smtp_stored(ctx.db)
    return _smtp_out(stored, updated_at)


@service(
    perm="system:info:update", effect="write", name="smtp_config_update",
    description="保存全局邮件 SMTP 配置（仅系统管理员；口令 None 保留 / 空串清除 / 非空加密）",
    http={"method": "PUT", "path": "/system/smtp-config", "tags": ["platform_ops"]},
    tool=False,
)
async def smtp_config_update(payload: schemas.SmtpConfigUpdateIn,
                             ctx) -> schemas.SmtpConfigOut:
    ctx.require("system:info:update")
    assert ctx.db is not None
    stored, _updated = await _smtp_stored(ctx.db)
    # 同 display：model_fields_set 在 HTTP 包装下恒含全字段，一律按值判定。
    # None = 保留原值；字符串空串 = 清除；password 空串 = 清除、非空 = 加密覆盖。
    for key in ("host", "account", "from_addr", "recipient"):
        val = getattr(payload, key)
        if val is not None:
            stored[key] = val.strip()
    if payload.port is not None:
        stored["port"] = payload.port
    for key in ("ssl", "tls"):
        val = getattr(payload, key)
        if val is not None:
            stored[key] = bool(val)
    if payload.password is not None:
        if payload.password == "":
            stored.pop("password_enc", None)
        else:
            stored["password_enc"] = enc_key(payload.password)
    _check_smtp(stored)
    await _save_param_json(ctx.db, SMTP_PARAM_KEY, stored, ctx.user_id)
    return await smtp_config_get(schemas.SmtpConfigIn(), ctx)


@service(
    perm="system:info:update", effect="write", name="system_smtp_test",
    description="测试 SMTP 连接/发信（只覆盖本次传入字段；结果不落库、不回显口令）",
    http={"method": "POST", "path": "/system/smtp-test", "tags": ["platform_ops"]},
    tool=False,
)
async def system_smtp_test(payload: schemas.SmtpTestIn, ctx) -> schemas.SmtpTestOut:
    ctx.require("system:info:update")
    assert ctx.db is not None
    stored, _updated = await _smtp_stored(ctx.db)
    # None = 沿用已存值；空串 = 本次覆盖为空（不落库）。
    cfg: dict = {
        "host": (payload.host.strip() if isinstance(payload.host, str) and payload.host.strip()
                 else (str(stored.get("host") or "") if payload.host is None else "")),
        "port": payload.port if payload.port is not None else stored.get("port"),
        "account": (payload.account.strip() if isinstance(payload.account, str)
                    else str(stored.get("account") or "")),
        "from_addr": (payload.from_addr.strip() if isinstance(payload.from_addr, str)
                      else str(stored.get("from_addr") or "")),
        "recipient": (payload.recipient.strip() if isinstance(payload.recipient, str)
                      else str(stored.get("recipient") or "")),
        "ssl": payload.ssl if payload.ssl is not None else bool(stored.get("ssl")),
        "tls": payload.tls if payload.tls is not None else bool(stored.get("tls")),
        "password": _safe_dec(stored.get("password_enc")) if stored.get("password_enc") else "",
    }
    if payload.password:
        cfg["password"] = payload.password
    if not cfg["host"]:
        raise ApiError("bad_smtp_config", "未配置 SMTP 服务器地址（host）", 422, {})
    if cfg["port"] is None:
        raise ApiError("bad_smtp_config", "未配置 SMTP 端口（port）", 422, {})
    if bool(cfg["ssl"]) and bool(cfg["tls"]):
        raise ApiError("invalid_smtp_config", "SSL 与 STARTTLS 不能同时开启", 422, {})
    if payload.send_test and not cfg["recipient"]:
        raise ApiError("bad_smtp_config", "测试发信需要填写收件人", 422, {})
    return await asyncio.to_thread(_smtp_probe, cfg, payload.send_test)
