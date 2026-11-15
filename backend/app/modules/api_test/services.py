"""api_definition @service 四件套（金线全形：HTTP+工具+权限+审计）。"""
from __future__ import annotations

from pydantic import BaseModel
from sqlalchemy import select

from app.core.errors import ApiError, Page, paginate
from app.core.service import ensure_project_access, service
from app.modules.api_test import schemas
from app.modules.api_test.models import ApiCase, ApiDefinition, DataSet
from app.modules.execution.core import run_api
from app.modules.execution.services import save_run
from app.shared.vars import MissingVar, merge_vars
from app.shared.visibility import assert_row_visible, visible_clause


def _produced(e: ApiDefinition) -> list[dict]:
    return [{"kind": "api_definition", "id": e.id, "name": e.name, "link": "/api/definition/" + e.id}]


def _out(e: ApiDefinition, produced: bool = False) -> schemas.ApiDefOut:
    return schemas.ApiDefOut(
        id=e.id, project_id=e.project_id, module_id=e.module_id, name=e.name, method=e.method, path=e.path,
        request=e.request, status=e.status, version=e.version,
        owner_id=e.owner_id, project_public=e.project_public,
        produced=(_produced(e) if produced else []),
    )


def _norm_method(m: str) -> str:
    m = m.upper()
    if m not in {"GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"}:
        raise ApiError("validation_failed", "不支持的 HTTP 方法：" + m, 422, {"method": m})
    return m


@service(
    perm="api:def:create",
    effect="write",
    name="api_definition_create",
    description="创建 API 接口定义（request 为 §7.1 请求对象；name+project 唯一）",
    http={"method": "POST", "path": "/api-definitions", "tags": ["api_test"], "status": 201},
)
async def api_definition_create(payload: schemas.ApiDefCreateIn, ctx) -> schemas.ApiDefOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:create")
    assert ctx.db is not None
    dup = (
        await ctx.db.execute(select(ApiDefinition).where(ApiDefinition.project_id == payload.project_id,
                                                          ApiDefinition.name == payload.name))
    ).scalar_one_or_none()
    if dup is not None:
        msg = "接口名在回收站占位，请先恢复或改名" if dup.status == "recycled" else "接口名已存在"
        raise ApiError("conflict", msg, 409, {"name": payload.name})
    method = _norm_method(payload.method)
    req = payload.request.model_dump(exclude_none=True) if payload.request else None
    e = ApiDefinition(project_id=payload.project_id, module_id=payload.module_id, name=payload.name,
                      method=method, path=payload.path, request=req,
                      status="complete" if payload.request else "draft",
                      owner_id=ctx.user_id, project_public=payload.project_public)
    ctx.db.add(e)
    await ctx.db.commit()
    return _out(e, produced=True)


@service(
    perm="api:def:read",
    effect="read",
    name="api_definition_list",
    description="列出项目下的 API 接口定义",
    http={"method": "GET", "path": "/api-definitions", "tags": ["api_test"], "status": 200},
)
async def api_definition_list(payload: schemas.ApiDefListIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    # 定义 status = draft/complete/recycled 三态：正常视图 = 非回收（draft/complete 都算），回收视图 = recycled
    stmt = (
        select(ApiDefinition)
        .where(ApiDefinition.project_id == payload.project_id, visible_clause(ApiDefinition, ctx),
               ApiDefinition.status == "recycled" if payload.recycled else ApiDefinition.status != "recycled")
        .order_by(ApiDefinition.id)
    )
    page = await paginate(ctx.db, stmt, cursor_col=ApiDefinition.id, row_key=lambda r: r.id,
                          cursor=payload.cursor, size=payload.size)
    return Page(items=[_out(e) for e in page.items], next_cursor=page.next_cursor)


@service(
    perm="api:def:read",
    effect="read",
    name="api_definition_get",
    description="获取单个 API 接口定义",
    http={"method": "GET", "path": "/api-definitions/{definition_id}", "tags": ["api_test"], "status": 200},
)
async def api_definition_get(payload: schemas.ApiDefGetIn, ctx) -> schemas.ApiDefOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    if e.status == "recycled":
        raise ApiError("not_found", "接口定义不存在（在回收站）", 404, {"definition_id": e.id})
    return _out(e)


@service(
    perm="api:def:update",
    effect="write",
    name="api_definition_update",
    description="更新 API 接口定义（乐观锁：version 不匹配 → 409 conflict）",
    http={"method": "PATCH", "path": "/api-definitions/{definition_id}", "tags": ["api_test"], "status": 200},
)
async def api_definition_update(payload: schemas.ApiDefUpdateIn, ctx) -> schemas.ApiDefOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    if e.status == "recycled":
        raise ApiError("not_found", "接口定义不存在（在回收站，请先恢复）", 404, {"definition_id": e.id})
    if e.version != payload.version:
        raise ApiError("conflict", "版本冲突：他人已修改，请刷新后重试", 409,
                       {"current_version": e.version, "your_version": payload.version})
    if payload.name is not None:
        e.name = payload.name
    if payload.path is not None:
        e.path = payload.path
    if payload.request is not None:
        e.request = payload.request.model_dump(exclude_none=True)
        e.method = payload.request.method
        e.status = "complete"
    if payload.module_id is not None:
        e.module_id = payload.module_id
    if payload.project_public is not None:
        e.project_public = payload.project_public
    e.version += 1
    await ctx.db.commit()
    return _out(e, produced=True)


async def _fetch(db, project_id: str, definition_id: str) -> ApiDefinition:
    e = (
        await db.execute(select(ApiDefinition).where(ApiDefinition.id == definition_id,
                                                      ApiDefinition.project_id == project_id))
    ).scalar_one_or_none()
    if e is None:
        raise ApiError("not_found", "接口定义不存在", 404, {"definition_id": definition_id})
    return e


@service(
    perm="api:def:delete",
    effect="destructive",
    name="api_definition_delete",
    description="接口定义放入回收站（软删；用例不删，随定义整体不可达，restore 原样回归）",
    http={"method": "POST", "path": "/api-definitions/{definition_id}/delete", "tags": ["api_test"]},
    resident=False,
)
async def api_definition_delete(payload: schemas.ApiDefGetIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:delete")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    if e.status == "recycled":
        raise ApiError("not_found", "接口定义不存在", 404, {"definition_id": e.id})
    e.status = "recycled"
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="api:def:delete",
    effect="destructive",
    name="api_definition_purge",
    description="彻底删除回收站中的接口定义（物理删除，连带其用例；接口名随之释放，不可恢复）",
    http={"method": "POST", "path": "/api-definitions/{definition_id}/purge", "tags": ["api_test"]},
    tool=False,
    resident=False,
)
async def api_definition_purge(payload: schemas.ApiDefPurgeIn, ctx) -> BaseModel:
    """回收站的出口。只有软删过的东西能走到这里，且必须逐字确认名称。

    为什么非做不可：uq_apidef_project_name 把名字连同软删行一起占住，
    没有彻底删除，回收站就是一扇单向门——删错的名字永远腾不出来。
    运行记录不追删：subject_name 是冗余快照，历史调试仍要能查（§6.7）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:delete")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    if e.status != "recycled":
        raise ApiError("not_recycled", "只能彻底删除回收站里的接口：请先放入回收站", 409,
                       {"definition_id": e.id})
    if payload.confirm_name != e.name:
        raise ApiError("name_mismatch", "确认名称与接口名不一致，未删除", 409,
                       {"definition_id": e.id})
    cases = (
        await ctx.db.execute(select(ApiCase).where(ApiCase.definition_id == e.id))
    ).scalars().all()
    for c in cases:
        await ctx.db.delete(c)
    await ctx.db.delete(e)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="api:def:update",
    effect="write",
    name="api_definition_restore",
    description="从回收站恢复接口定义",
    http={"method": "POST", "path": "/api-definitions/{definition_id}/restore", "tags": ["api_test"]},
    resident=False,
)
async def api_definition_restore(payload: schemas.ApiDefGetIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
    assert_row_visible(e, ctx, what="接口定义不存在")
    if e.status != "recycled":
        raise ApiError("not_found", "接口定义不在回收站", 404, {"definition_id": e.id})
    e.status = "complete" if e.request else "draft"
    await ctx.db.commit()
    return _out(e)


# —— 调试执行（T8）：传输钩子仅供测试注入（与 tasks.set_gateway_factory 同款） ——
_transport_factory = None


def set_debug_transport(factory) -> None:
    global _transport_factory
    _transport_factory = factory


async def _resolve_via_registry(ctx, project_id: str, env_id: str | None):
    """跨模块取环境数据：只经注册表调 env_resolve（契约 1：模块间不 import）。"""
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("env_resolve")
    out = await spec.handler(spec.model.model_validate({"project_id": project_id, "env_id": env_id}), ctx)
    return dict(out.model_dump())


@service(
    perm="api:debug:run", effect="write", name="api_debug",
    description="单接口调试：真实发送请求并评估断言（对目标系统有外部副作用；返回全量响应与断言明细）",
    http={"method": "POST", "path": "/api-debug", "tags": ["api_test"]},
)
async def api_debug(payload: schemas.ApiDebugIn, ctx) -> schemas.DebugOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:debug:run")
    assert ctx.db is not None
    given = [payload.definition_id, payload.request, payload.case_id].count(None)
    if given != 2:
        raise ApiError("validation_failed", "definition_id / request / case_id 必须三选一", 422)
    if payload.subject_definition_id is not None and (payload.definition_id or payload.case_id):
        raise ApiError("validation_failed", "subject_definition_id 只在用 request 调试草稿时使用", 422,
                       {"subject_definition_id": payload.subject_definition_id})
    dataset_row: dict[str, str] = {}
    if payload.definition_id is not None:
        e = await _fetch(ctx.db, payload.project_id, payload.definition_id)
        assert_row_visible(e, ctx, what="接口定义不存在")
        if e.status == "recycled":
            raise ApiError("not_found", "接口定义不存在（在回收站）", 404, {"definition_id": e.id})
        req = dict(e.request or {})
        req.setdefault("method", e.method)
        req.setdefault("url", e.path)
        explicit_timeout = True  # 定义内 request 已含显式 timeout 默认值
        subject_type, subject_id, subject_name = "api_definition", e.id, e.name
    elif payload.case_id is not None:
        from app.modules.api_test.case_services import _visible_case, merge_request
        from app.modules.api_test.models import ApiDefinition as _AD

        cs = await _visible_case(ctx.db, ctx, payload.project_id, payload.case_id)
        if cs.status != "normal":
            raise ApiError("not_found", "用例不存在", 404, {"case_id": cs.id})
        defn = await ctx.db.get(_AD, cs.definition_id)
        if defn is None or defn.status == "recycled":
            raise ApiError("not_found", "用例所属接口在回收站", 404, {"case_id": cs.id})
        req = merge_request(defn, cs)
        if req is None:
            raise ApiError("validation_failed", "用例不可执行：定义无请求对象且用例未覆盖 url", 422)
        explicit_timeout = "timeout_ms" in req
        subject_type, subject_id, subject_name = "api_case", cs.id, cs.name
        if cs.dataset_id:
            ds = await ctx.db.get(DataSet, cs.dataset_id)
            if ds is not None and ds.rows:
                # 数据驱动首行层：高于环境、低于调试临时（1B 场景循环时全行驱动）
                dataset_row = {str(k): str(v) for k, v in zip(ds.columns, ds.rows[0], strict=False)}
    else:
        ro = payload.request
        assert ro is not None
        req = ro.model_dump(exclude_none=True)
        explicit_timeout = "timeout_ms" in (ro.model_fields_set or set())
        subject_type, subject_id, subject_name = "inline", "inline", "临时请求"
        if payload.subject_definition_id is not None:
            # 草稿调试也要出现在接口行的「最近结果」里：归属到定义，但跑的仍是编辑器里的请求
            owner = await _fetch(ctx.db, payload.project_id, payload.subject_definition_id)
            assert_row_visible(owner, ctx, what="接口定义不存在")
            if owner.status == "recycled":
                raise ApiError("not_found", "接口定义不存在（在回收站）", 404, {"definition_id": owner.id})
            subject_type, subject_id, subject_name = "api_definition", owner.id, owner.name
    env = await _resolve_via_registry(ctx, payload.project_id, payload.env_id)
    # 变量分层：全局⊕环境（env_resolve 已合并）→ 调试临时覆盖（§7.5 最高优先级）
    variables = merge_vars(dict((k, v) for k, v in env["vars"]), dataset_row, payload.variables)
    # 请求头：环境层为底，请求自身同名（大小写不敏感）覆盖
    own = [[str(k), str(v)] for k, v in (req.get("headers") or [])]
    own_keys = {k.lower() for k, _v in own}
    req["headers"] = [h for h in env["headers"] if h[0].lower() not in own_keys] + own
    if env["timeout_ms"] and not explicit_timeout:
        req["timeout_ms"] = env["timeout_ms"]
    transport = _transport_factory() if _transport_factory else None
    try:
        result = await run_api(req, variables=variables, transport=transport)
    except MissingVar as e:
        raise ApiError("validation_error", "缺少变量：" + e.name, 422, {"var": e.name}) from e
    rec = await save_run(ctx.db, project_id=payload.project_id, subject_type=subject_type,
                         subject_id=subject_id, subject_name=subject_name,
                         env_id=payload.env_id, env_name=env["env_name"],
                         trigger="agent" if ctx.entry == "agent" else "debug",
                         result=result, request_snapshot=req, created_by=ctx.user_id)
    await ctx.db.commit()
    return schemas.DebugOut(run_id=rec.id, ok=result.ok, passed=result.passed(),
                             status=result.status, headers=result.headers,
                             body_text=result.body_text, truncated=result.truncated,
                             body_size=result.body_size, elapsed_ms=result.elapsed_ms,
                             error=result.error, assertions=result.assertions,
                             env_name=env["env_name"])
