"""接口依赖关系（D505）：对齐 MS「其他信息 → 依赖关系」的前置/后置接口。

**语义边界（写在这里给下一个看代码的人）**：这套边只做关联与导航。MS 的执行路径
（`ApiDefinitionService` 的 run、`ApiScenarioService` 的编排）都不读 relationship edge，
我方也不读——把「配了前置接口」演成「执行时自动带跑」是反向的假门（界面看着生效，
执行核里没有人读它）。真要按序执行，请用场景编排把两个接口串成两步，那是已经
存在且看得见执行结果的机制。

方向口径与 MS `RelationshipEdgeService` 逐字对齐：
- 边 (source=我, target=对方) 表示「对方是我的前置」；
- 查我的 PRE → 我作 source 的行；查我的 POST → 我作 target 的行；
- 计数 = 两边并集条数。
"""
from __future__ import annotations

from pydantic import BaseModel
from sqlalchemy import delete as sa_delete
from sqlalchemy import func, or_, select

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.modules.api_test import schemas
from app.modules.api_test.models import ApiDefinition, ApiDefinitionRelation
from app.shared.visibility import assert_row_visible


async def _visible_def(ctx, project_id: str, definition_id: str, what: str) -> ApiDefinition:
    """同项目 + 可见 + 未回收才准建边：关系不泄露看不见的接口存在性。"""
    e = (await ctx.db.execute(select(ApiDefinition).where(
        ApiDefinition.id == definition_id,
        ApiDefinition.project_id == project_id))).scalar_one_or_none()
    if e is None or e.status == "recycled":
        raise ApiError("not_found", what, 404, {"definition_id": definition_id})
    assert_row_visible(e, ctx, what=what)
    return e


async def clear_relations_for(db, definition_ids: list[str]) -> None:
    """清掉这些接口的出入边（回收/彻底删除时调用，不留悬空引用）。"""
    if not definition_ids:
        return
    await db.execute(sa_delete(ApiDefinitionRelation).where(or_(
        ApiDefinitionRelation.source_id.in_(definition_ids),
        ApiDefinitionRelation.target_id.in_(definition_ids))))


@service(
    perm="api:def:read", effect="read", name="api_definition_relations",
    description="接口的依赖列表：direction=PRE 列出我的前置接口，POST 列出把我当前置的接口",
    http={"method": "GET",
          "path": "/api-definitions/{definition_id}/relations", "tags": ["api_test"]},
    resident=False,
)
async def api_definition_relations(payload: schemas.DefinitionRelationListIn,
                                   ctx) -> schemas.RelationListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    await _visible_def(ctx, payload.project_id, payload.definition_id, "接口定义不存在")
    if payload.direction == "PRE":
        col, other = ApiDefinitionRelation.source_id, ApiDefinitionRelation.target_id
    else:
        col, other = ApiDefinitionRelation.target_id, ApiDefinitionRelation.source_id
    ids = (await ctx.db.execute(select(other).where(
        col == payload.definition_id,
        ApiDefinitionRelation.project_id == payload.project_id))).scalars().all()
    if not ids:
        return schemas.RelationListOut(items=[])
    rows = (await ctx.db.execute(select(ApiDefinition).where(
        ApiDefinition.id.in_(list(ids)),
        ApiDefinition.status != "recycled").order_by(ApiDefinition.name, ApiDefinition.id)
    )).scalars().all()
    return schemas.RelationListOut(items=[
        schemas.RelationOut(id=r.id, name=r.name, method=r.method, path=r.path) for r in rows])


@service(
    perm="api:def:read", effect="read", name="api_definition_relations_count",
    description="接口依赖总数（PRE ∪ POST；依赖页签上的角标）",
    http={"method": "GET",
          "path": "/api-definitions/{definition_id}/relations/count", "tags": ["api_test"]},
    resident=False,
)
async def api_definition_relations_count(payload: schemas.DefinitionRelationCountIn,
                                         ctx) -> schemas.RelationCountOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")
    assert ctx.db is not None
    await _visible_def(ctx, payload.project_id, payload.definition_id, "接口定义不存在")
    n = (await ctx.db.execute(select(func.count()).select_from(ApiDefinitionRelation).where(
        ApiDefinitionRelation.project_id == payload.project_id,
        or_(ApiDefinitionRelation.source_id == payload.definition_id,
            ApiDefinitionRelation.target_id == payload.definition_id)))).scalar_one()
    return schemas.RelationCountOut(count=int(n or 0))


@service(
    perm="api:def:update", effect="write", name="api_definition_relation_add",
    description="把 target 加为 source 的前置接口（同一条边重复提交幂等；拒绝自环与跨项目）",
    http={"method": "POST", "path": "/api-definitions/relations", "tags": ["api_test"]},
    resident=False,
)
async def api_definition_relation_add(payload: schemas.DefinitionRelationIn,
                                      ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    if payload.source_id == payload.target_id:
        raise ApiError("validation_failed", "接口不能把自己设为前置接口", 422)
    await _visible_def(ctx, payload.project_id, payload.source_id, "接口定义不存在")
    await _visible_def(ctx, payload.project_id, payload.target_id, "要关联的接口不存在")
    exists = (await ctx.db.execute(select(ApiDefinitionRelation.id).where(
        ApiDefinitionRelation.source_id == payload.source_id,
        ApiDefinitionRelation.target_id == payload.target_id))).scalar_one_or_none()
    if exists is None:
        ctx.db.add(ApiDefinitionRelation(project_id=payload.project_id,
                                         source_id=payload.source_id,
                                         target_id=payload.target_id))
        await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="api:def:update", effect="write", name="api_definition_relation_delete",
    description="删掉 source 的前置接口 target（只删这一条边；404 = 两边本来就没关联）",
    http={"method": "DELETE",
          "path": "/api-definitions/{definition_id}/relations/{target_id}", "tags": ["api_test"]},
    resident=False,
)
async def api_definition_relation_delete(payload: schemas.DefinitionRelationDeleteIn,
                                         ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:update")
    assert ctx.db is not None
    row = (await ctx.db.execute(select(ApiDefinitionRelation).where(
        ApiDefinitionRelation.project_id == payload.project_id,
        ApiDefinitionRelation.source_id == payload.definition_id,
        ApiDefinitionRelation.target_id == payload.target_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "这两个接口之间没有依赖关系", 404)
    await ctx.db.delete(row)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)