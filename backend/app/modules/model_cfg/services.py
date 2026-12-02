"""模型配置 CRUD + 探活（§6.8/§9.10）。

治理决策（ledger R19）：模型池全局共享；读/建/改走权限位（PROJECT_ADMIN 亦可接入模型，
避免每加一个 key 都求超管），**删除仅限系统管理员**（destructive，403 forbidden 不泄露存在性）。
api_key 入参 Fernet 加密落库，回显恒打码；update 留空=保留旧值。
"""
from __future__ import annotations

import time

from sqlalchemy import or_, select, update

from app.core.errors import ApiError, OkOut, Page, paginate
from app.core.security import dec_key, enc_key, mask_key
from app.core.service import ServiceResult, service
from app.modules.model_cfg import probe, schemas
from app.modules.model_cfg.models import ModelConfig, ModelProvider
from app.shared.fakeuri import fixture_path, is_fake
from app.shared.filters import _like
from app.shared.utcnow import utc_now_iso


def _mask(cfg: ModelConfig) -> str:
    if not cfg.api_key_enc:
        return ""
    try:
        return mask_key(dec_key(cfg.api_key_enc))
    except ApiError:  # 主密钥变更：宁可显示占位，不让列表页 500
        return "****(无法解密)"


def thinking_default(levels: list | None) -> str | None:
    """§6.8「默认思考档 medium」的唯一落点：thinking_levels 含 medium 才认 medium。

    放在 temperature_default 旁边的派生位（不改表、不加列——0008 里没这列，
    也不该有：默认档由档位集合推导，存成列就是第二个口径）。
    集合里没有 medium（或没勾思考）→ None，由调用方回落，不硬造。
    """
    if levels and "medium" in levels:
        return "medium"
    return None


def _out(cfg: ModelConfig) -> schemas.CfgOut:
    return schemas.CfgOut(
        id=cfg.id, name=cfg.name, model_type=cfg.model_type, protocol=cfg.protocol,
        base_url=cfg.base_url, model_name=cfg.model_name, api_key_masked=_mask(cfg),
        context_window=cfg.context_window, max_output=cfg.max_output,
        supports_thinking=cfg.supports_thinking, thinking_levels=cfg.thinking_levels,
        supports_vision=cfg.supports_vision, supports_tools=cfg.supports_tools,
        temperature_default=float(cfg.temperature_default) if cfg.temperature_default is not None else None,
        enabled=cfg.enabled, is_default=cfg.is_default,
        embed_dimensions=cfg.embed_dimensions, probe_result=cfg.probe_result,
        thinking_default=thinking_default(cfg.thinking_levels if cfg.supports_thinking else None),
    )


async def _clear_defaults(db, model_type: str, keep_id: str | None = None) -> None:
    stmt = (update(ModelConfig).where(ModelConfig.model_type == model_type,
                                       ModelConfig.is_default.is_(True)).values(is_default=False))
    if keep_id:
        stmt = stmt.where(ModelConfig.id != keep_id)
    await db.execute(stmt)


async def _get(db, cfg_id: str) -> ModelConfig:
    cfg = (await db.execute(select(ModelConfig).where(ModelConfig.id == cfg_id))).scalar_one_or_none()
    if cfg is None:
        raise ApiError("not_found", "模型不存在", 404, {"cfg_id": cfg_id})
    return cfg


@service(
    perm="model:cfg:create", effect="write", name="model_cfg_create",
    description="登记一个模型服务（OpenAI 兼容/Anthropic），api_key 将加密保存",
    http={"method": "POST", "path": "/model-cfgs", "tags": ["model"], "status": 201},
    tool=False, resident=False,
)
async def model_cfg_create(payload: schemas.CfgCreateIn, ctx) -> schemas.CfgOut:
    ctx.require("model:cfg:create")
    assert ctx.db is not None
    dup = (await ctx.db.execute(select(ModelConfig).where(ModelConfig.name == payload.name))).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "模型名称已存在", 409, {"name": payload.name})
    cfg = ModelConfig(
        name=payload.name, model_type=payload.model_type, protocol=payload.protocol,
        base_url=payload.base_url, model_name=payload.model_name,
        api_key_enc=enc_key(payload.api_key) if payload.api_key else None,
        context_window=payload.context_window, max_output=payload.max_output,
        supports_thinking=payload.supports_thinking, thinking_levels=payload.thinking_levels,
        supports_vision=payload.supports_vision, supports_tools=payload.supports_tools,
        temperature_default=payload.temperature_default,
        enabled=payload.enabled, is_default=False,
    )
    ctx.db.add(cfg)
    await ctx.db.flush()
    if payload.is_default:
        await _clear_defaults(ctx.db, cfg.model_type, keep_id=cfg.id)
        cfg.is_default = True
    await ctx.db.commit()
    return _out(cfg)


@service(
    perm="model:cfg:read", effect="read", name="model_cfg_list",
    description="列出已登记的模型（api_key 打码回显；全局共享池）",
    http={"method": "GET", "path": "/model-cfgs", "tags": ["model"], "status": 200},
    tool=False, resident=False,
)
async def model_cfg_list(payload: schemas.CfgListIn, ctx) -> ServiceResult:
    ctx.require("model:cfg:read")
    assert ctx.db is not None
    stmt = select(ModelConfig).order_by(ModelConfig.id)
    if payload.model_type:
        stmt = stmt.where(ModelConfig.model_type == payload.model_type)
    if payload.keyword and payload.keyword.strip():
        # D260：三列 OR。转义复用 shared.filters._like：用户敲的 % / _ 是字面量，
        # 不转义就是「搜 100% 变成搜任意串」——那种筛选在界面上看不出坏，只是结果多。
        kw = payload.keyword.strip()
        like = f"%{_like(kw)}%"
        stmt = stmt.where(or_(ModelConfig.name.like(like, escape="\\"),
                              ModelConfig.model_name.like(like, escape="\\"),
                              ModelConfig.base_url.like(like, escape="\\")))
    page = await paginate(ctx.db, stmt, cursor_col=ModelConfig.id, row_key=lambda r: r.id,
                          cursor=payload.cursor, size=payload.size)
    return Page(items=[_out(c) for c in page.items], next_cursor=page.next_cursor)


@service(
    perm="model:cfg:update", effect="write", name="model_cfg_update",
    description="修改模型配置；api_key 留空表示保留原密钥",
    http={"method": "PATCH", "path": "/model-cfgs/{cfg_id}", "tags": ["model"], "status": 200},
    tool=False, resident=False,
)
async def model_cfg_update(payload: schemas.CfgUpdateIn, ctx) -> schemas.CfgOut:
    ctx.require("model:cfg:update")
    assert ctx.db is not None
    cfg = await _get(ctx.db, payload.cfg_id)
    data = payload.model_dump(exclude_unset=True)
    new_key = data.pop("api_key", None)
    if new_key:  # 空串/None 均不覆盖（§4.8）
        cfg.api_key_enc = enc_key(new_key)
    for k, v in data.items():
        if k != "cfg_id" and v is not None:
            setattr(cfg, k, v)
    # 人工勾选 = 确定值：同步进 probe_result.capabilities，让首启回填（only_missing）
    # 认得「这是人工值别覆盖」。不记这一步，人工位只活在列上，重启探测就会把它冲掉。
    manual = {k: getattr(cfg, "supports_" + k) for k in probe.CAPS
              if ("supports_" + k) in data}
    if manual:
        prev = dict(cfg.probe_result or {})
        tri = probe.stored_caps(prev)
        tri.update(manual)
        prev["capabilities"] = tri
        cfg.probe_result = prev
    if data.get("is_default"):
        await _clear_defaults(ctx.db, cfg.model_type, keep_id=cfg.id)
    await ctx.db.commit()
    return _out(cfg)


@service(
    perm="model:cfg:delete", effect="destructive", name="model_cfg_delete",
    description="删除模型（仅系统管理员）",
    http={"method": "DELETE", "path": "/model-cfgs/{cfg_id}", "tags": ["model"], "status": 200},
    tool=False, resident=False,
)
async def model_cfg_delete(payload: schemas.CfgIdIn, ctx) -> OkOut:
    if not ctx.is_system_admin:  # 先门后查：不泄露存在性
        raise ApiError("forbidden", "仅系统管理员可删除模型", 403)
    assert ctx.db is not None
    cfg = (await ctx.db.execute(select(ModelConfig).where(ModelConfig.id == payload.cfg_id))).scalar_one_or_none()
    if cfg is None:
        raise ApiError("not_found", "模型不存在", 404, {"cfg_id": payload.cfg_id})
    was_default = cfg.is_default
    await ctx.db.delete(cfg)
    await ctx.db.commit()
    if was_default:  # 默认位不空置：补位给最早启用中的同型模型
        nxt = (await ctx.db.execute(
            select(ModelConfig).where(ModelConfig.model_type == cfg.model_type,
                                       ModelConfig.enabled.is_(True)).order_by(ModelConfig.id)
        )).scalars().first()
        if nxt is not None:
            nxt.is_default = True
            await ctx.db.commit()
    return OkOut(ok=True)


async def _apply_probe(ctx, cfg: ModelConfig, out: probe.ProbeOutcome) -> schemas.ProbeOut:
    """探测结果落库。假阴性红线（计划原话）：含糊/超时 → 能力位**不改存储值**，
    probe_result 的 capabilities 原样存三态（None=unknown，前端渲染 ?? 而非 ✗）。

    存储位基表取 supports_* 列本身（人工勾选值也在列上）：merge 后含糊档 = 列原值，
    「不改」由构造保证而非事后补救。
    """
    stored = {k: getattr(cfg, "supports_" + k) for k in probe.CAPS}
    caps = probe.merge_caps(stored, out.caps, only_missing=False)
    for k in probe.CAPS:
        # 含糊档 merge 回来就是列原值——「不改存储值」由构造保证（变异红线测试的靶点）
        setattr(cfg, "supports_" + k, bool(caps[k]))
    if out.dimensions is not None:
        cfg.embed_dimensions = out.dimensions  # §6.8：embed("ping") 回填维度
    result = {"ok": out.ok, "latency_ms": out.latency_ms, "capabilities": dict(out.caps),
              "dimensions": out.dimensions, "error": out.error,
              "checked_at": utc_now_iso()}
    cfg.probe_result = result
    await ctx.db.commit()
    return schemas.ProbeOut(ok=out.ok, latency_ms=out.latency_ms, capabilities=dict(caps),
                            error=out.error, embed_dimensions=cfg.embed_dimensions,
                            probe_result=result)


@service(
    perm="model:cfg:update", effect="write", name="model_cfg_probe",
    description="逐能力真探（§6.8）：连通 + tools/thinking/vision 逐项探测回填能力位；"
                "EMBEDDING 走 embed(ping) 回填 embed_dimensions；含糊态标 unknown 不改存储值。"
                "D319 起权限位是 update：它拿密钥真打模型、还把 probe_result 落库，"
                "声明成 :read 等于让只读角色（位集是 *:read 通配）触发外呼与写入",
    http={"method": "POST", "path": "/model-cfgs/{cfg_id}/probe", "tags": ["model"], "status": 200},
    tool=False, resident=False,
)
async def model_cfg_probe(payload: schemas.CfgIdIn, ctx) -> schemas.ProbeOut:
    ctx.require("model:cfg:update")
    assert ctx.db is not None
    cfg = await _get(ctx.db, payload.cfg_id)
    caps = {"tools": cfg.supports_tools, "thinking": cfg.supports_thinking, "vision": cfg.supports_vision}
    if is_fake(cfg.base_url):  # 演示/测试模型：脚本逐行可读即算通（不依赖 agent 网关，shared 约定）
        t0 = time.perf_counter()
        n = len([ln for ln in fixture_path(cfg.base_url).read_text(encoding="utf-8").splitlines() if ln.strip()])
        latency = int((time.perf_counter() - t0) * 1000)
        result = {"ok": True, "latency_ms": latency, "events": n, "capabilities": caps,
                  "checked_at": utc_now_iso()}
        cfg.probe_result = result
        await ctx.db.commit()
        return schemas.ProbeOut(ok=True, latency_ms=latency, capabilities=caps, probe_result=result)
    if cfg.protocol != "OPENAI_COMPAT":  # 探测形状只按 OAI 兼容设计；没测过就不假装测过
        return await _apply_probe(ctx, cfg, probe.ProbeOutcome(
            False, 0, {k: None for k in probe.CAPS} if cfg.model_type == "CHAT" else {},
            None, "探测未实现该协议（ANTHROPIC 未实测，能力位保持 unknown）"))
    try:
        key = dec_key(cfg.api_key_enc) if cfg.api_key_enc else ""
    except ApiError:  # 主密钥变更：不带 key 照样探连通，探测不许 500
        key = ""
    target = probe.ProbeTarget(base_url=cfg.base_url, api_key=key,
                               model_name=cfg.model_name, model_type=cfg.model_type)
    return await _apply_probe(ctx, cfg, await probe.run_probe(target))


# ── 供应商层（2026-11-26）：一家厂商一条记录，模型挂在它下面 ──────────────────
_PROTO_TO_CFG = {"anthropic": "ANTHROPIC"}


def _cfg_protocol(protocol: str) -> str:
    return _PROTO_TO_CFG.get(protocol, "OPENAI_COMPAT")


def _model_out(cfg: ModelConfig) -> schemas.ModelOut:
    return schemas.ModelOut(
        id=cfg.id, model_id=cfg.model_name, display_name=cfg.display_name,
        model_type=cfg.model_type, context_window=cfg.context_window, max_output=cfg.max_output,
        input_modalities=cfg.input_modalities, reasoning_levels=cfg.reasoning_levels,
        supports_thinking=cfg.supports_thinking, supports_vision=cfg.supports_vision,
        supports_tools=cfg.supports_tools, embed_dimensions=cfg.embed_dimensions,
        enabled=cfg.enabled, probe_result=cfg.probe_result,
    )


def _provider_out(p: ModelProvider, models: list[ModelConfig]) -> schemas.ProviderOut:
    try:
        masked = mask_key(dec_key(p.api_key_enc)) if p.api_key_enc else ""
    except ApiError:  # 主密钥变更：列表页不许 500
        masked = "****(无法解密)"
    return schemas.ProviderOut(
        id=p.id, name=p.name, provider_type=p.provider_type, api_base=p.api_base,
        api_key_masked=masked, has_key=bool(p.api_key_enc), protocol=p.protocol,
        retry_policy=p.retry_policy, enabled=p.enabled, sort_order=p.sort_order,
        models=[_model_out(m) for m in models],
    )


async def _models_of(db, provider_ids: list[str]) -> dict[str, list[ModelConfig]]:
    out: dict[str, list[ModelConfig]] = {i: [] for i in provider_ids}
    if not provider_ids:
        return out
    rows = (await db.execute(
        select(ModelConfig).where(ModelConfig.provider_id.in_(provider_ids)).order_by(ModelConfig.id)
    )).scalars().all()
    for r in rows:
        out.setdefault(r.provider_id or "", []).append(r)
    return out


async def _apply_models(db, p: ModelProvider, items: list[schemas.ModelIn]) -> None:
    """整表覆盖：带 id 的更新、不带的插入、没出现在入参里的删除。

    每一行仍把 provider 的 base_url / 密钥 / 协议**抄一遍**——agent 那条老路径直接读
    cfg.api_key_enc 与 cfg.base_url，供应商化不该要求它改成两跳查询。
    """
    existing = {m.id: m for m in (await db.execute(
        select(ModelConfig).where(ModelConfig.provider_id == p.id))).scalars().all()}
    keep: set[str] = set()
    for it in items:
        cfg = existing.get(it.id) if it.id else None
        if cfg is None:
            label = (p.name + " · " + it.model_id)[:100]
            # name 是全局唯一列：同名先让路（同一模型在两家的场景走「显示名」区分）
            base_label, n = label, 2
            while (await db.execute(select(ModelConfig.id).where(ModelConfig.name == label))).first():
                label = (base_label + " (" + str(n) + ")")[:100]
                n += 1
            cfg = ModelConfig(name=label, base_url=p.api_base, model_name=it.model_id)
            db.add(cfg)
        keep.add(cfg.id)
        cfg.provider_id = p.id
        cfg.model_name = it.model_id
        cfg.display_name = it.display_name or None
        cfg.model_type = it.model_type
        cfg.base_url = p.api_base
        cfg.api_key_enc = p.api_key_enc
        cfg.protocol = _cfg_protocol(p.protocol)
        cfg.context_window = it.context_window
        cfg.max_output = it.max_output
        cfg.input_modalities = it.input_modalities or ["text"]
        cfg.reasoning_levels = it.reasoning_levels
        # thinking_levels 是老口径（§6.8）：档位名镜像进去，别让老消费方读空
        cfg.thinking_levels = [str(x.get("label")) for x in (it.reasoning_levels or [])
                               if isinstance(x, dict) and x.get("label")] or None
        cfg.supports_thinking = it.supports_thinking
        cfg.supports_vision = it.supports_vision
        cfg.supports_tools = it.supports_tools
        cfg.embed_dimensions = it.embed_dimensions
        cfg.enabled = it.enabled
    for mid, cfg in existing.items():
        if mid not in keep:
            await db.delete(cfg)


@service(
    perm="model:cfg:read", effect="read", name="model_provider_list",
    description="列出供应商及其名下的模型（api_key 打码回显）",
    http={"method": "GET", "path": "/model-providers", "tags": ["model"], "status": 200},
    tool=False, resident=False,
)
async def model_provider_list(payload: schemas.ProviderListIn, ctx) -> list[schemas.ProviderOut]:
    ctx.require("model:cfg:read")
    assert ctx.db is not None
    stmt = select(ModelProvider).order_by(ModelProvider.sort_order, ModelProvider.created_at)
    if payload.keyword and payload.keyword.strip():
        stmt = stmt.where(ModelProvider.name.like(f"%{_like(payload.keyword.strip())}%", escape="\\"))
    rows = (await ctx.db.execute(stmt)).scalars().all()
    by_provider = await _models_of(ctx.db, [p.id for p in rows])
    return [_provider_out(p, by_provider.get(p.id, [])) for p in rows]


@service(
    perm="model:cfg:create", effect="write", name="model_provider_create",
    description="新增一个供应商（预设或自定义），可同时带上模型档案",
    http={"method": "POST", "path": "/model-providers", "tags": ["model"], "status": 201},
    tool=False, resident=False,
)
async def model_provider_create(payload: schemas.ProviderSaveIn, ctx) -> schemas.ProviderOut:
    ctx.require("model:cfg:create")
    assert ctx.db is not None
    dup = (await ctx.db.execute(
        select(ModelProvider).where(ModelProvider.name == payload.name))).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "同名供应商已存在", 409, {"name": payload.name})
    p = ModelProvider(
        name=payload.name, provider_type=payload.provider_type, api_base=payload.api_base,
        api_key_enc=enc_key(payload.api_key) if payload.api_key else None,
        protocol=payload.protocol, retry_policy=payload.retry_policy, enabled=payload.enabled,
    )
    ctx.db.add(p)
    await ctx.db.flush()
    await _apply_models(ctx.db, p, payload.models)
    await ctx.db.commit()
    models = (await ctx.db.execute(
        select(ModelConfig).where(ModelConfig.provider_id == p.id).order_by(ModelConfig.id)
    )).scalars().all()
    return _provider_out(p, list(models))


@service(
    perm="model:cfg:update", effect="write", name="model_provider_update",
    description="整表保存供应商：地址/协议/密钥/重试策略 + 名下模型目录（新增/改/删）",
    http={"method": "PUT", "path": "/model-providers/{provider_id}", "tags": ["model"], "status": 200},
    tool=False, resident=False,
)
async def model_provider_update(payload: schemas.ProviderUpdateIn, ctx) -> schemas.ProviderOut:
    ctx.require("model:cfg:update")
    assert ctx.db is not None
    p = (await ctx.db.execute(
        select(ModelProvider).where(ModelProvider.id == payload.provider_id))).scalar_one_or_none()
    if p is None:
        raise ApiError("not_found", "供应商不存在", 404, {"provider_id": payload.provider_id})
    if payload.name != p.name:
        dup = (await ctx.db.execute(
            select(ModelProvider).where(ModelProvider.name == payload.name))).scalar_one_or_none()
        if dup is not None:
            raise ApiError("conflict", "同名供应商已存在", 409, {"name": payload.name})
    p.name = payload.name
    p.provider_type = payload.provider_type
    p.api_base = payload.api_base
    if payload.api_key:  # 空串/None = 保留旧密钥（与模型配置同口径）
        p.api_key_enc = enc_key(payload.api_key)
    p.protocol = payload.protocol
    p.retry_policy = payload.retry_policy
    p.enabled = payload.enabled
    await _apply_models(ctx.db, p, payload.models)
    await ctx.db.commit()
    models = (await ctx.db.execute(
        select(ModelConfig).where(ModelConfig.provider_id == p.id).order_by(ModelConfig.id)
    )).scalars().all()
    return _provider_out(p, list(models))


@service(
    perm="model:cfg:delete", effect="destructive", name="model_provider_delete",
    description="删除供应商及其名下模型（仅系统管理员）",
    http={"method": "DELETE", "path": "/model-providers/{provider_id}", "tags": ["model"], "status": 200},
    tool=False, resident=False,
)
async def model_provider_delete(payload: schemas.ProviderIdIn, ctx) -> OkOut:
    if not ctx.is_system_admin:  # 先门后查：不泄露存在性
        raise ApiError("forbidden", "仅系统管理员可删除供应商", 403)
    assert ctx.db is not None
    p = (await ctx.db.execute(
        select(ModelProvider).where(ModelProvider.id == payload.provider_id))).scalar_one_or_none()
    if p is None:
        raise ApiError("not_found", "供应商不存在", 404, {"provider_id": payload.provider_id})
    for m in (await ctx.db.execute(
            select(ModelConfig).where(ModelConfig.provider_id == p.id))).scalars().all():
        await ctx.db.delete(m)
    await ctx.db.delete(p)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="model:cfg:update", effect="write", name="model_provider_fetch_models",
    description="向供应商拉取可用模型清单（OpenAI 兼容 GET /models；Ollama /api/tags）。"
                "D319 起权限位是 update：它是一次带密钥的出网请求，声明成 :read 等于让只读角色外呼",
    http={"method": "POST", "path": "/model-providers/fetch-models", "tags": ["model"], "status": 200},
    tool=False, resident=False,
)
async def model_provider_fetch_models(payload: schemas.FetchModelsIn, ctx) -> schemas.FetchModelsOut:
    ctx.require("model:cfg:update")
    assert ctx.db is not None
    base = (payload.api_base or "").rstrip("/")
    key = payload.api_key or ""
    # D319：密钥只跟着**它自己的地址**走。此前写的是「provider_id 在场就拿库里的密钥，
    # 地址用调用者传进来的那个」——于是任何人都能指着自己的主机发一次 fetch-models，
    # 把别人的供应商密钥原样送到自己服务器上（当时 perm 是 :read，只读角色也算）。
    # 这就是把「读个模型清单」做成了「外传凭据」的门。现在只有地址确实指向该供应商时才补密钥。
    stored_base = ""
    stored_key_enc: str = ""
    if payload.provider_id:
        p = (await ctx.db.execute(
            select(ModelProvider).where(ModelProvider.id == payload.provider_id))).scalar_one_or_none()
        if p is not None:
            stored_base = p.api_base.rstrip("/")
            stored_key_enc = p.api_key_enc or ""
            base = base or stored_base
    if not key and stored_key_enc and stored_base and base == stored_base:
        try:
            key = dec_key(stored_key_enc)
        except ApiError:  # 主密钥变更：不带 key 照样拉，拉不到就说拉不到
            key = ""
    if not base:
        return schemas.FetchModelsOut(items=[], error="还没填 API 地址")
    if is_fake(base):  # 演示网关：模型清单来自脚本里的 model 字段，不联网
        return schemas.FetchModelsOut(items=[])
    import httpx  # 局部导入：只有这个接口需要出网，模块顶层不绑定

    try:
        async with httpx.AsyncClient(timeout=10.0, trust_env=False) as client:
            if payload.protocol == "ollama":
                root = base[:-3] if base.endswith("/v1") else base
                r = await client.get(root + "/api/tags")
                if r.status_code >= 400:
                    return schemas.FetchModelsOut(error="HTTP " + str(r.status_code))
                data = r.json()
                items = [schemas.FetchedModel(id=m.get("name", ""), owned_by="ollama")
                         for m in (data.get("models") or []) if m.get("name")]
                return schemas.FetchModelsOut(items=items)
            r = await client.get(base + "/models",
                                 headers={"Authorization": "Bearer " + (key or "EMPTY")})
            if r.status_code >= 400:
                return schemas.FetchModelsOut(error="HTTP " + str(r.status_code)
                                              + ("（密钥无效或地址不对）" if r.status_code in (401, 403) else ""))
            data = r.json()
            raw = data.get("data") if isinstance(data, dict) else data
            items = [schemas.FetchedModel(id=str(m.get("id", "")), owned_by=m.get("owned_by"))
                     for m in (raw or []) if isinstance(m, dict) and m.get("id")]
            return schemas.FetchModelsOut(items=items)
    except Exception as e:  # noqa: BLE001  连不上就说连不上，不假装空清单
        return schemas.FetchModelsOut(error=type(e).__name__ + ": " + str(e)[:160])
