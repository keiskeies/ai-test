"""Mock @service（D201）：服务与规则管理；公开匹配在 routes.py。"""
from __future__ import annotations

import json
import re

from sqlalchemy import column as sa_column
from sqlalchemy import func, select
from sqlalchemy import table as sa_table

from app.core.errors import ApiError, OkOut
from app.core.service import ensure_project_access, service
from app.modules.mock import render, schemas
from app.modules.mock.models import MockRule, MockService
from app.shared.filter_registry import FieldDecl, ListViewFilter, register

# 跨模块 api_definition（契约 1：mock 不 import api_test 模型）：from_api 响应模式要读
# 目标定义的响应示例（request.response.examples[].body），只反射必要三列。
_API_DEF = sa_table("api_definition", sa_column("id"), sa_column("project_id"),
                    sa_column("status"), sa_column("request"))

# D241：Mock 规则页高级搜索（D47-a 三件套铺到 Mock 规则列表）。白名单只收
# mock_rule 上**真实、且用户看得懂**的标量列：
# - `service_id` / `project_id` 是取数作用域（页面已按选中的服务取数），不开放为条件；
# - `headers` / `body` 是 JSON / 长文本响应内容，没有稳定的标量比较语义；
# - `id` 不进：规则表本来就是「当前服务的规则」小集合，页面没有按 id 找的需求。
MOCK_RULE_LIST_FILTER = ListViewFilter(
    view_type="mock_rule",
    label="Mock 规则",
    fields={
        "name": FieldDecl(MockRule.name, "text", "规则名", nullable=False),
        "method": FieldDecl(MockRule.method, "enum", "请求方法", nullable=False),
        "path": FieldDecl(MockRule.path, "text", "匹配路径", nullable=False),
        "match_type": FieldDecl(MockRule.match_type, "enum", "匹配方式", nullable=False),
        "status_code": FieldDecl(MockRule.status_code, "number", "状态码", nullable=False),
        "delay_ms": FieldDecl(MockRule.delay_ms, "number", "延迟（ms）", nullable=False),
        "priority": FieldDecl(MockRule.priority, "number", "优先级", nullable=False),
        # enabled 是 Boolean 列：用 number（1/0）而不是 bool——前端值控件对 bool 没有
        # 稳定的标量输入（Option 值是字符串，后端又只收真布尔），1/0 在 MySQL 上同义。
        "enabled": FieldDecl(MockRule.enabled, "number", "启用（1/0）", nullable=False),
        "created_by": FieldDecl(MockRule.created_by, "id", "创建人"),
        "updated_by": FieldDecl(MockRule.updated_by, "id", "更新人"),
        "created_at": FieldDecl(MockRule.created_at, "time", "创建时间", nullable=False),
        "updated_at": FieldDecl(MockRule.updated_at, "time", "更新时间", nullable=False),
    },
)
register(MOCK_RULE_LIST_FILTER)


async def _service(db, project_id: str, service_id: str) -> MockService:
    row = (await db.execute(select(MockService).where(
        MockService.id == service_id,
        MockService.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "Mock 服务不存在", 404, {"service_id": service_id})
    return row


async def _rule(db, project_id: str, rule_id: str) -> MockRule:
    row = (await db.execute(select(MockRule).where(
        MockRule.id == rule_id, MockRule.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "Mock 规则不存在", 404, {"rule_id": rule_id})
    return row


async def _service_out(db, s: MockService) -> schemas.ServiceOut:
    n = int((await db.execute(select(func.count()).select_from(MockRule).where(
        MockRule.service_id == s.id))).scalar_one())
    return schemas.ServiceOut(
        id=s.id, project_id=s.project_id, name=s.name, description=s.description,
        enabled=s.enabled, rule_count=n, mock_base="/mock/" + s.id,
        created_at=schemas.iso(s.created_at), updated_at=schemas.iso(s.updated_at))


def _rule_out(r: MockRule) -> schemas.RuleOut:
    return schemas.RuleOut(
        id=r.id, project_id=r.project_id, service_id=r.service_id, name=r.name,
        method=r.method, path=r.path, match_type=r.match_type,
        status_code=r.status_code, headers=r.headers, body=r.body,
        match_req=r.match_req,
        match_rules=r.match_rules, match_all=bool(r.match_all),
        request_body_schema=r.request_body_schema,
        body_type=r.body_type or "raw", body_schema=r.body_schema,
        from_api_id=r.from_api_id, rsp_encode=r.rsp_encode or "utf-8",
        variables=r.variables, script=r.script,
        delay_ms=r.delay_ms, priority=r.priority, enabled=r.enabled,
        created_at=schemas.iso(r.created_at), updated_at=schemas.iso(r.updated_at))


async def from_api_body(db, project_id: str, from_api_id: str | None) -> str | None:
    """body_type=from_api：取目标接口定义响应契约里的第一条示例正文（P0-1）。

    读 request.response.examples[].body（与 RequestEditor 响应契约同一份数据）；
    定义不存在/已回收/没有示例 → None（渲染层会记一条 note，不编正文）。
    """
    if not from_api_id:
        return None
    row = (await db.execute(select(_API_DEF.c.request).where(
        _API_DEF.c.id == from_api_id,
        _API_DEF.c.project_id == project_id,
        _API_DEF.c.status != "recycled",
    ).limit(1))).first()
    if row is None:
        return None
    req = row[0] or {}
    resp = req.get("response") if isinstance(req, dict) else None
    examples = (resp or {}).get("examples") if isinstance(resp, dict) else None
    for ex in examples or []:
        if isinstance(ex, dict) and ex.get("body"):
            return str(ex["body"])
    return None


def _apply_new_fields(r: MockRule, payload) -> None:
    """0127 新增列的逐键「给了就改」+ 显式清空位（RuleUpdateIn 口径）。"""
    if getattr(payload, "match_all", None) is not None:
        r.match_all = bool(payload.match_all)
    if getattr(payload, "request_body_schema_clear", False):
        r.request_body_schema = None
    elif payload.request_body_schema is not None:
        r.request_body_schema = payload.request_body_schema
    if getattr(payload, "body_type", None) is not None:
        r.body_type = payload.body_type
    if getattr(payload, "body_schema_clear", False):
        r.body_schema = None
    elif payload.body_schema is not None:
        r.body_schema = payload.body_schema
    if getattr(payload, "from_api_id_clear", False):
        r.from_api_id = None
    elif getattr(payload, "from_api_id", None) is not None:
        r.from_api_id = payload.from_api_id
    if getattr(payload, "rsp_encode", None) is not None:
        r.rsp_encode = payload.rsp_encode
    if getattr(payload, "match_rules_clear", False):
        r.match_rules = None
    elif payload.match_rules is not None:
        r.match_rules = [c.model_dump(exclude_none=True) for c in payload.match_rules]
    if getattr(payload, "variables_clear", False):
        r.variables = None
    elif payload.variables is not None:
        r.variables = [v.model_dump(exclude_none=True) for v in payload.variables]
    if getattr(payload, "script_clear", False):
        r.script = None
    elif payload.script is not None:
        r.script = payload.script


def _check_render_config(r: MockRule) -> None:
    """落库后仍须自洽的渲染配置（PATCH 逐键改时可能出现半套配置）。"""
    bt = r.body_type or "raw"
    if bt not in render.RESPONSE_BODY_TYPES:
        raise ApiError("validation_failed", "body_type 不合法", 422, {"body_type": bt})
    if bt == "from_api" and not (r.from_api_id or "").strip():
        raise ApiError("validation_failed", "body_type=from_api 时必须指定 from_api_id", 422)
    if bt == "json_schema" and not r.body_schema:
        raise ApiError("validation_failed", "body_type=json_schema 时必须填 body_schema", 422)
    enc = r.rsp_encode or "utf-8"
    if enc not in render.RSP_ENCODES:
        raise ApiError("validation_failed", "rsp_encode 不合法", 422, {"rsp_encode": enc})


async def _service_name_taken(db, project_id: str, name: str, exclude: str | None = None) -> bool:
    stmt = select(MockService.id).where(MockService.project_id == project_id,
                                        MockService.name == name)
    if exclude:
        stmt = stmt.where(MockService.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


def check_regex(match_type: str, path: str) -> None:
    if match_type == "regex":
        try:
            re.compile(path)
        except re.error as e:
            raise ApiError("bad_regex", "路径正则非法：" + str(e), 422, {"path": path}) from e


def _req_ctx_ok(cond: dict | None, req_ctx: dict | None) -> bool:
    """入站请求维度是否满足条件（D357 + 0127 扩展 rest/body）。

    - cond 为 None/空：该规则无请求维度要求，任何入站请求都满足（今天「纯方法+路径」的行为）。
    - cond 非空但 req_ctx 缺失（调用方没给入站请求）：视为不满足。
    - 逐键比对：cond 里声明的每个键必须在入站侧存在且值相等。头名大小写不敏感、参数名大小写敏感。
    - rest：精确比对；body：对象/数组按 JSON 深等、标量按文本等（body_json 优先）。
    """
    if not cond:
        return True
    if not req_ctx:
        return False
    want_h = {str(k).lower(): v for k, v in (cond.get("headers") or {}).items()}
    got_h = {str(k).lower(): v for k, v in (req_ctx.get("headers") or {}).items()}
    for k, v in want_h.items():
        if got_h.get(k) != v:
            return False
    for k, v in (cond.get("params") or {}).items():
        if (req_ctx.get("params") or {}).get(k) != v:
            return False
    for k, v in (cond.get("rest") or {}).items():
        if (req_ctx.get("rest") or {}).get(k) != v:
            return False
    if "body" in cond and cond.get("body") is not None:
        want_body = cond.get("body")
        if isinstance(want_body, (dict, list)):
            if req_ctx.get("body_json") != want_body:
                return False
        else:
            got_raw = req_ctx.get("body")
            if got_raw is None:
                return False
            if str(got_raw) != str(want_body):
                return False
    return True


def match_rule(rules: list[MockRule], method: str, path: str,
               req_ctx: dict | None = None) -> MockRule | None:
    """方法 + 路径匹配；按 priority desc、created_at asc 取第一条。

    D357：`req_ctx`（入站请求维度）非空时，带 `match_req` 条件的规则要逐键满足才算命中；
    无条件的规则行为逐字不变。同级优先下，声明了请求条件者（更具体）排在纯路径规则之前。
    0127：`match_rules` 条件链（AND/OR）同口径参与判定；带任一种条件的规则都更具体。
    """
    candidates: list[tuple[MockRule, dict | None]] = []
    for r in rules:
        if not r.enabled:
            continue
        if r.method not in (method.upper(), "ANY"):
            continue
        rest_captured: dict | None = None
        if r.match_type == "exact":
            if r.path != path:
                rest_captured = render.match_path_template(r.path, path)
                if rest_captured is None:
                    continue
        if r.match_type == "prefix" and not path.startswith(r.path):
            continue
        if r.match_type == "regex":
            try:
                if re.fullmatch(r.path, path) is None:
                    continue
            except re.error:
                continue
        local_ctx = req_ctx
        if rest_captured is not None and req_ctx is not None:
            local_ctx = {**req_ctx, "rest": {**(req_ctx.get("rest") or {}), **rest_captured}}
        if not _req_ctx_ok(r.match_req, local_ctx):
            continue
        if not render.match_rules_ok(r.match_rules, bool(r.match_all), local_ctx):
            continue
        candidates.append((r, rest_captured))
    if not candidates:
        return None
    # `0 if x.match_req else 1`：带请求条件者更具体、同级排前；无请求维度条件时全体为 1，
    # 排序退化成原来的 (-priority, created_at, id)，逐字不变。0127 起 match_rules 同属条件。
    candidates.sort(key=lambda pair: (
        -pair[0].priority, 0 if (pair[0].match_req or pair[0].match_rules) else 1,
        pair[0].created_at, pair[0].id))
    hit, captured = candidates[0]
    # 模板路径捕获的 REST 参数回填进调用方的 ctx（dict），后续响应变量能读到
    if captured and isinstance(req_ctx, dict):
        req_ctx["rest"] = {**(req_ctx.get("rest") or {}), **captured}
    return hit


def build_req_ctx(headers: dict | None, params: dict | None,
                  rest: dict | None = None, body: str | None = None) -> dict:
    """组装 match_rule/render 共用入站上下文（body_json 解析失败 = None，不抛）。"""
    body_json = None
    if isinstance(body, str) and body.strip():
        try:
            body_json = json.loads(body)
        except (TypeError, ValueError):
            body_json = None
    return {
        "headers": headers or {},
        "params": params or {},
        "rest": rest or {},
        "body": body,
        "body_json": body_json,
    }


async def render_rule_response(db, rule: MockRule, req_ctx: dict) -> dict:
    """按规则渲染响应（from_api 先查示例正文），返回 render.render_response 的结果。"""
    from_body = None
    if (rule.body_type or "raw") == "from_api":
        from_body = await from_api_body(db, rule.project_id, rule.from_api_id)
    return render.render_response(rule, req_ctx, from_api_body=from_body)


@service(
    perm="mock:mock:read", effect="read", name="mock_service_list",
    description="Mock 服务列表（含规则数与公开基址）",
    http={"method": "GET", "path": "/mock-services", "tags": ["mock"]},
)
async def mock_service_list(payload: schemas.ServiceListIn, ctx) -> schemas.ServiceListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:read")
    assert ctx.db is not None
    rows = (await ctx.db.execute(select(MockService).where(
        MockService.project_id == payload.project_id
    ).order_by(MockService.created_at, MockService.id))).scalars().all()
    return schemas.ServiceListOut(items=[await _service_out(ctx.db, s) for s in rows])


@service(
    perm="mock:mock:read", effect="read", name="mock_service_get",
    description="Mock 服务详情",
    http={"method": "GET", "path": "/mock-services/{service_id}", "tags": ["mock"]},
)
async def mock_service_get(payload: schemas.ServiceGetIn, ctx) -> schemas.ServiceOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:read")
    assert ctx.db is not None
    return await _service_out(ctx.db, await _service(ctx.db, payload.project_id, payload.service_id))


@service(
    perm="mock:mock:create", effect="write", name="mock_service_create",
    description="新建 Mock 服务（名称项目内唯一）",
    http={"method": "POST", "path": "/mock-services", "tags": ["mock"], "status": 201},
)
async def mock_service_create(payload: schemas.ServiceCreateIn, ctx) -> schemas.ServiceOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:create")
    assert ctx.db is not None
    if await _service_name_taken(ctx.db, payload.project_id, payload.name):
        raise ApiError("conflict", "Mock 服务名已存在", 409, {"name": payload.name})
    s = MockService(project_id=payload.project_id, name=payload.name,
                    description=payload.description, enabled=payload.enabled,
                    created_by=ctx.user_id, updated_by=ctx.user_id)
    ctx.db.add(s)
    await ctx.db.commit()
    return await _service_out(ctx.db, s)


@service(
    perm="mock:mock:update", effect="write", name="mock_service_update",
    description="更新 Mock 服务（含启停）",
    http={"method": "PATCH", "path": "/mock-services/{service_id}", "tags": ["mock"]},
)
async def mock_service_update(payload: schemas.ServiceUpdateIn, ctx) -> schemas.ServiceOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:update")
    assert ctx.db is not None
    s = await _service(ctx.db, payload.project_id, payload.service_id)
    if payload.name is not None and payload.name != s.name:
        if await _service_name_taken(ctx.db, payload.project_id, payload.name, exclude=s.id):
            raise ApiError("conflict", "Mock 服务名已存在", 409, {"name": payload.name})
        s.name = payload.name
    if payload.description is not None:
        s.description = payload.description
    if payload.enabled is not None:
        s.enabled = payload.enabled
    s.updated_by = ctx.user_id
    await ctx.db.commit()
    return await _service_out(ctx.db, s)


@service(
    perm="mock:mock:delete", effect="destructive", name="mock_service_delete",
    description="删除 Mock 服务（连同规则）",
    http={"method": "POST", "path": "/mock-services/{service_id}/delete", "tags": ["mock"]},
)
async def mock_service_delete(payload: schemas.ServiceDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:delete")
    assert ctx.db is not None
    s = await _service(ctx.db, payload.project_id, payload.service_id)
    from sqlalchemy import delete as sa_delete

    await ctx.db.execute(sa_delete(MockRule).where(MockRule.service_id == s.id))
    await ctx.db.delete(s)
    await ctx.db.commit()
    return OkOut(ok=True)


# ══════════ 规则 ══════════
@service(
    perm="mock:mock:read", effect="read", name="mock_rule_list",
    description="Mock 服务的规则列表（priority desc；filter 高级搜索条件组，D241）",
    http={"method": "GET", "path": "/mock-services/{service_id}/rules", "tags": ["mock"]},
)
async def mock_rule_list(payload: schemas.RuleListIn, ctx) -> schemas.RuleListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:read")
    assert ctx.db is not None
    await _service(ctx.db, payload.project_id, payload.service_id)
    stmt = select(MockRule).where(
        MockRule.project_id == payload.project_id,
        MockRule.service_id == payload.service_id
    )
    # D241：条件在服务作用域内再 AND（作用域由上面的 where 把关，filter 不碰它）。
    stmt = stmt.where(MOCK_RULE_LIST_FILTER.parse(payload.filter))
    rows = (await ctx.db.execute(
        stmt.order_by(MockRule.priority.desc(), MockRule.created_at, MockRule.id))).scalars().all()
    return schemas.RuleListOut(items=[_rule_out(r) for r in rows])


@service(
    perm="mock:mock:read", effect="read", name="mock_rule_get",
    description="Mock 规则详情",
    http={"method": "GET", "path": "/mock-rules/{rule_id}", "tags": ["mock"]},
)
async def mock_rule_get(payload: schemas.RuleGetIn, ctx) -> schemas.RuleOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:read")
    assert ctx.db is not None
    return _rule_out(await _rule(ctx.db, payload.project_id, payload.rule_id))


@service(
    perm="mock:mock:create", effect="write", name="mock_rule_create",
    description="新建 Mock 规则（regex 路径先编译）",
    http={"method": "POST", "path": "/mock-rules", "tags": ["mock"], "status": 201},
)
async def mock_rule_create(payload: schemas.RuleCreateIn, ctx) -> schemas.RuleOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:create")
    assert ctx.db is not None
    await _service(ctx.db, payload.project_id, payload.service_id)
    check_regex(payload.match_type, payload.path)
    r = MockRule(project_id=payload.project_id, service_id=payload.service_id,
                 name=payload.name, method=payload.method.upper(), path=payload.path,
                 match_type=payload.match_type, status_code=payload.status_code,
                 headers=payload.headers, body=payload.body,
                 match_req=payload.match_req,
                 match_rules=([c.model_dump(exclude_none=True) for c in payload.match_rules]
                              if payload.match_rules else None),
                 match_all=payload.match_all,
                 request_body_schema=payload.request_body_schema,
                 body_type=payload.body_type, body_schema=payload.body_schema,
                 from_api_id=(payload.from_api_id or None),
                 rsp_encode=payload.rsp_encode,
                 variables=([v.model_dump(exclude_none=True) for v in payload.variables]
                            if payload.variables else None),
                 script=payload.script,
                 delay_ms=payload.delay_ms, priority=payload.priority, enabled=payload.enabled,
                 created_by=ctx.user_id, updated_by=ctx.user_id)
    _check_render_config(r)
    ctx.db.add(r)
    await ctx.db.commit()
    return _rule_out(r)


@service(
    perm="mock:mock:update", effect="write", name="mock_rule_update",
    description="更新 Mock 规则",
    http={"method": "PATCH", "path": "/mock-rules/{rule_id}", "tags": ["mock"]},
)
async def mock_rule_update(payload: schemas.RuleUpdateIn, ctx) -> schemas.RuleOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:update")
    assert ctx.db is not None
    r = await _rule(ctx.db, payload.project_id, payload.rule_id)
    if payload.name is not None:
        r.name = payload.name
    if payload.method is not None:
        r.method = payload.method.upper()
    if payload.path is not None:
        r.path = payload.path
    if payload.match_type is not None:
        r.match_type = payload.match_type
    if payload.status_code is not None:
        r.status_code = payload.status_code
    if payload.headers is not None:
        r.headers = payload.headers
    if payload.body is not None:
        r.body = payload.body
    if payload.match_req is not None:
        r.match_req = payload.match_req
    if payload.delay_ms is not None:
        r.delay_ms = payload.delay_ms
    if payload.priority is not None:
        r.priority = payload.priority
    if payload.enabled is not None:
        r.enabled = payload.enabled
    _apply_new_fields(r, payload)
    check_regex(r.match_type, r.path)
    _check_render_config(r)
    r.updated_by = ctx.user_id
    await ctx.db.commit()
    return _rule_out(r)


@service(
    perm="mock:mock:delete", effect="destructive", name="mock_rule_delete",
    description="删除 Mock 规则",
    http={"method": "POST", "path": "/mock-rules/{rule_id}/delete", "tags": ["mock"]},
)
async def mock_rule_delete(payload: schemas.RuleDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:delete")
    assert ctx.db is not None
    r = await _rule(ctx.db, payload.project_id, payload.rule_id)
    await ctx.db.delete(r)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="mock:mock:read", effect="read", name="mock_rule_test",
    description="用方法与路径试探会命中哪条规则（管理页调试）",
    http={"method": "POST", "path": "/mock-rules/test", "tags": ["mock"]},
)
async def mock_rule_test(payload: schemas.RuleTestIn, ctx) -> schemas.RuleTestOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:read")
    assert ctx.db is not None
    await _service(ctx.db, payload.project_id, payload.service_id)
    rows = (await ctx.db.execute(select(MockRule).where(
        MockRule.project_id == payload.project_id,
        MockRule.service_id == payload.service_id))).scalars().all()
    req_ctx = build_req_ctx(payload.req_headers, payload.req_params,
                            payload.req_rest, payload.req_body)
    hit = match_rule(list(rows), payload.method, payload.path, req_ctx)
    if hit is not None:
        rendered = await render_rule_response(ctx.db, hit, req_ctx)
        return schemas.RuleTestOut(
            matched=True, rule=_rule_out(hit),
            response=schemas.MockResponseOut(**{
                k: rendered.get(k) for k in (
                    "status_code", "headers", "body", "body_type", "encode",
                    "media_type", "notes", "console", "variables")}))
    return schemas.RuleTestOut(matched=False, rule=None, response=None)
