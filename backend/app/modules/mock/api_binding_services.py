"""单接口 MOCK Tab 的绑定面 @service（Phase 2.3 / 差距 G14）。

归属轴 = `mock_rule.api_definition_id`（0097 落地的身份列）。刻意**不**按
method+path 反推关联：models.py 注释原文——「接口 path 一改，Mock『消失』在用户眼里
就是丢了配置——静默断链。绑定的是身份不是坐标」。

本文件只做「绑定轴」上缺的四件事：按接口列规则 / 在指定服务下为本接口建规则 /
改本接口规则的启停 / 删。其余通用面（服务 CRUD、按服务列规则、试匹配）原样复用
`app.modules.mock.services` 既有 @service，一行不碰（任务卡禁改 + 无需改）。

service_id 必须显式给：一个项目可以有多个 Mock 服务，同一条接口往哪个服务上挂
是用户的选择，猜一个出来就是替用户编配置。前端从既有 GET /mock-services 拿列表。

可见性口径（写清边界）：mock_rule 自身没有 project_public/owner_id 列（models.py），
既有 mock_rule_update/delete 也只按 project 圈行——本模块不凭空收紧单条操作。
但「按接口列规则」多守一道：接口的私有行对非归属者不可见（api_definition 的
visible_clause 同一函数），否则别人私有接口的 Mock 配置会顺着绑定轴漏进列表——
这是绑定面自己造成的泄露面，守的是绑定面自己的责任。

权限：列/建/改/删吃既有 mock:mock:read|create|update|delete；启停单独收
`mock:mock:disable`（动词在 R158 白名单内；**角色模板何时授予由 leader 裁定**，
交付报告已登记——未授予前按钮对普通成员不可见，后端恒拦）。
"""
from __future__ import annotations

from types import SimpleNamespace

from pydantic import BaseModel, Field
from sqlalchemy import column as sa_column
from sqlalchemy import select
from sqlalchemy import table as sa_table

from app.core.errors import ApiError, OkOut
from app.core.service import ensure_project_access, service
from app.modules.mock import schemas
from app.modules.mock.models import MockRule, MockService
from app.modules.mock.services import (
    _apply_new_fields,
    _check_render_config,
    _rule,
    _rule_out,
    _service,
    check_regex,
)
from app.shared.visibility import visible_clause

# 跨模块 api_definition：表名反射（契约 1：mock 与 api_test 互不 import 模型；
# 只为校验绑定目标存在/存活/可见，反射用到的列）。
_API_DEFINITION = sa_table("api_definition", sa_column("id"), sa_column("project_id"),
                           sa_column("status"), sa_column("project_public"),
                           sa_column("owner_id"))


class BoundRuleOut(schemas.RuleOut):
    """RuleOut + 绑定身份 + 所属服务的可复制信息（前端拼 Mock URL 不再二次请求）。"""

    api_definition_id: str | None = None
    service_name: str = ""
    service_enabled: bool = True
    # "/mock/{service_id}" —— 完整 URL 由前端拼 location.origin（后端不知道外部域名）。
    mock_base: str = ""
    # 前端拼好的相对 URL（base + 规则 path）；regex/prefix 规则下这是「示例入口」，
    # 页面文案必须说明匹配语义，不能把它说成唯一可用地址。
    mock_url: str = ""


class BoundRuleListIn(BaseModel):
    project_id: str
    api_definition_id: str


class BoundRuleListOut(BaseModel):
    items: list[BoundRuleOut] = []
    # 本接口可见性被拒时不 403（列表页整体权限已在进门处），给空集 + 点名，与首页降级同形。
    note: str | None = None


class DefinitionRuleCreateIn(schemas.RuleCreateIn):
    """既有 RuleCreateIn（含 path/regex/match_req 校验器）+ 必填绑定身份。"""

    api_definition_id: str = Field(min_length=1)


class DefinitionRuleEnableIn(BaseModel):
    project_id: str
    rule_id: str
    enabled: bool


async def _def_visible(db, ctx, project_id: str, definition_id: str) -> bool:
    """绑定目标必须是本项目存活且当前用户可见的接口；返回 False 由调用方决定 404/空集。"""
    row = (await db.execute(
        select(_API_DEFINITION.c.id).where(
            _API_DEFINITION.c.id == definition_id,
            _API_DEFINITION.c.project_id == project_id,
            _API_DEFINITION.c.status != "recycled",
            visible_clause(SimpleNamespace(
                project_public=_API_DEFINITION.c.project_public,
                owner_id=_API_DEFINITION.c.owner_id), ctx),
        ).limit(1)
    )).scalar_one_or_none()
    return row is not None


async def _bound_out(db, r: MockRule) -> BoundRuleOut:
    s = (await db.execute(select(MockService).where(
        MockService.id == r.service_id,
        MockService.project_id == r.project_id))).scalar_one_or_none()
    base = "/mock/" + r.service_id
    return BoundRuleOut(**_rule_out(r).model_dump(),
                        api_definition_id=r.api_definition_id,
                        service_name=s.name if s else "（服务已删除）",
                        service_enabled=bool(s.enabled) if s else False,
                        mock_base=base, mock_url=base + r.path)


@service(
    perm="mock:mock:read", effect="read", name="mock_rules_by_definition",
    description="按接口定义列 Mock 规则（G14/2.3 绑定轴：mock_rule.api_definition_id，"
                "不按 method+path 猜关联）。接口不可见/不存在 → 空集 + note 点名，不 403。",
    http={"method": "GET", "path": "/mock-rules-by-definition", "tags": ["mock"], "status": 200},
    tool=False,
)
async def mock_rules_by_definition(payload: BoundRuleListIn, ctx) -> BoundRuleListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:read")
    assert ctx.db is not None
    db = ctx.db
    if not await _def_visible(db, ctx, payload.project_id, payload.api_definition_id):
        # 与 assert_row_visible 同纪律：不可见 = 与不存在同文案，不泄露存在性。
        return BoundRuleListOut(items=[], note="接口定义不存在，或你无权查看")
    rows = (await db.execute(
        select(MockRule).where(
            MockRule.project_id == payload.project_id,
            MockRule.api_definition_id == payload.api_definition_id)
        .order_by(MockRule.priority.desc(), MockRule.created_at, MockRule.id)
    )).scalars().all()
    return BoundRuleListOut(items=[await _bound_out(db, r) for r in rows])


@service(
    perm="mock:mock:create", effect="write", name="mock_rule_create_for_definition",
    description="为指定接口在指定 Mock 服务下新建规则（service_id 必填显式给，不猜；"
                "绑定目标必须是存活且可见的接口，否则 404）",
    http={"method": "POST", "path": "/mock-rules-for-definition", "tags": ["mock"], "status": 201},
    tool=False,
)
async def mock_rule_create_for_definition(payload: DefinitionRuleCreateIn, ctx) -> BoundRuleOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:create")
    assert ctx.db is not None
    db = ctx.db
    await _service(db, payload.project_id, payload.service_id)  # 服务不存在 → 404（复用既有 helper）
    if not await _def_visible(db, ctx, payload.project_id, payload.api_definition_id):
        raise ApiError("not_found", "接口定义不存在", 404,
                       {"api_definition_id": payload.api_definition_id})
    check_regex(payload.match_type, payload.path)
    r = MockRule(project_id=payload.project_id, service_id=payload.service_id,
                 name=payload.name, method=payload.method.upper(), path=payload.path,
                 match_type=payload.match_type, status_code=payload.status_code,
                 headers=payload.headers, body=payload.body, match_req=payload.match_req,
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
                 api_definition_id=payload.api_definition_id,
                 created_by=ctx.user_id, updated_by=ctx.user_id)
    _check_render_config(r)
    db.add(r)
    await db.commit()
    return await _bound_out(db, r)


@service(
    perm="mock:mock:disable", effect="write", name="mock_rule_set_enabled",
    description="启用/停用一条 Mock 规则（G14/2.3 启停位；动词 disable 在 R158 白名单内，"
                "角色模板授予由 owner 裁定）。只动 enabled，其余字段走既有 PATCH /mock-rules。",
    http={"method": "PATCH", "path": "/mock-rules-enabled/{rule_id}", "tags": ["mock"], "status": 200},
    tool=False,
)
async def mock_rule_set_enabled(payload: DefinitionRuleEnableIn, ctx) -> BoundRuleOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:disable")
    assert ctx.db is not None
    r = await _rule(ctx.db, payload.project_id, payload.rule_id)
    r.enabled = payload.enabled
    r.updated_by = ctx.user_id
    await ctx.db.commit()
    return await _bound_out(ctx.db, r)


@service(
    perm="mock:mock:read", effect="read", name="mock_definition_rule_get",
    description="取一条已绑定接口的 Mock 规则（Tab 内编辑弹窗的回显源；未绑定规则 404——"
                "本面只服务绑定轴，通用读走既有 GET /mock-rules/{rule_id}）",
    http={"method": "GET", "path": "/mock-rules-for-definition/{rule_id}", "tags": ["mock"], "status": 200},
    tool=False,
)
async def mock_definition_rule_get(payload: schemas.RuleGetIn, ctx) -> BoundRuleOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:read")
    assert ctx.db is not None
    r = await _rule(ctx.db, payload.project_id, payload.rule_id)
    if not r.api_definition_id:
        raise ApiError("not_found", "规则不存在", 404, {"rule_id": payload.rule_id})
    return await _bound_out(ctx.db, r)


@service(
    perm="mock:mock:update", effect="write", name="mock_rule_update_for_definition",
    description="更新本接口名下的一条 Mock 规则（复用 RuleUpdateIn 形状 + 编辑弹窗全量字段；"
                "规则必须绑定接口，否则 404 同上一段。path/match_type 改动会重跑 regex 编译校验）",
    http={"method": "PATCH", "path": "/mock-rules-for-definition/{rule_id}", "tags": ["mock"], "status": 200},
    tool=False,
)
async def mock_rule_update_for_definition(payload: schemas.RuleUpdateIn, ctx) -> BoundRuleOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:update")
    assert ctx.db is not None
    r = await _rule(ctx.db, payload.project_id, payload.rule_id)
    if not r.api_definition_id:
        raise ApiError("not_found", "规则不存在", 404, {"rule_id": payload.rule_id})
    # 逐键「给了才改」与既有 mock_rule_update 同形（None=不改），enabled 也在通用 PATCH 里——
    # 本面接受它是为了编辑弹窗一次提交；启停快捷钮走 disable 位，两路写的都是同一列。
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
    # 0127：多位置条件 / 响应格式 / 变量 / 后置脚本（None=不改 + 显式清空位）
    _apply_new_fields(r, payload)
    check_regex(r.match_type, r.path)
    _check_render_config(r)
    r.updated_by = ctx.user_id
    await ctx.db.commit()
    return await _bound_out(ctx.db, r)


@service(
    perm="mock:mock:delete", effect="destructive", name="mock_rule_delete_for_definition",
    description="删除本接口名下的一条 Mock 规则（规则必须绑定接口，否则 404；"
                "删接口不级联到这里——接口进回收站时 Mock 还得继续演，见 models.py 0097 注释）",
    http={"method": "POST", "path": "/mock-rules-for-definition/{rule_id}/delete",
          "tags": ["mock"], "status": 200},
    tool=False,
)
async def mock_rule_delete_for_definition(payload: schemas.RuleDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("mock:mock:delete")
    assert ctx.db is not None
    r = await _rule(ctx.db, payload.project_id, payload.rule_id)
    if not r.api_definition_id:
        raise ApiError("not_found", "规则不存在", 404, {"rule_id": payload.rule_id})
    await ctx.db.delete(r)
    await ctx.db.commit()
    return OkOut(ok=True)
