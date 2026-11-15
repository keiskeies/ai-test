"""场景资产 @service：CRUD + 乐观锁 + 校验 + 回收站 + 引用检测（计划 Task 10）。

- scenario_create/update 的 step_graph 走 T4 graph.validate()：有 issue → 422
  validation_error + details.issues（画布问题面板可直接消费）。validate 是保存期唯一
  口径，引擎与画布与这里的结论不可能分叉。
- update 带 version 乐观锁：不匹配 → 409 conflict + details.current_version
  （Review Focus 5）。成功则 version+=1、重算 step_count、记 updated_by。
- scenario_get 返回 live issues：打开老场景就看见问题，不必等保存报错。
- scenario_purge：tool=False + 输名确认 + 仅回收站可 purge（R53，与接口/用例同手感）。
- scenario_references：给 definition_id 或 case_id，返回引用的**未回收**场景 + 命中
  步骤 key 列表（Review Focus 9 的资产侧：data_set_delete 的 used_by 口径由协调者接入）。
"""
from __future__ import annotations

from pydantic import BaseModel
from sqlalchemy import select

from app.core.errors import ApiError, Page, paginate
from app.core.service import ensure_project_access, service
from app.modules.scenario import schemas
from app.modules.scenario.graph import iter_nodes, validate
from app.modules.scenario.models import STATUS_RECYCLED, Scenario
from app.modules.scenario.module_services import _mod
from app.shared.visibility import assert_row_visible, visible_clause


def _issues_for(graph: dict | None) -> list[dict]:
    """live issue（纯 T4 validate；对任何输入都返回列表，绝不抛异常）。"""
    return validate(graph or {"version": 1, "nodes": []})


def _step_count(graph: dict | None) -> int:
    if not isinstance(graph, dict):
        return 0
    n = sum(1 for _ in iter_nodes(graph))
    return n


def _produced(s: Scenario) -> list[dict[str, str]]:
    return [{"kind": "scenario", "id": s.id, "name": s.name, "link": "/scen/" + s.id}]


def _out(s: Scenario, *, issues: list[dict] | None = None, produced: bool = False) -> schemas.ScenarioOut:
    return schemas.ScenarioOut(
        id=s.id, project_id=s.project_id, module_id=s.module_id, name=s.name, status=s.status,
        priority=s.priority, step_graph=s.step_graph, variables=dict(s.variables or {}),
        fail_fast=bool(s.fail_fast), max_runtime_ms=s.max_runtime_ms, env_id=s.env_id,
        owner_id=s.owner_id, project_public=s.project_public, version=s.version,
        step_count=s.step_count, last_run_at=(s.last_run_at.isoformat() if s.last_run_at else None),
        last_run_status=s.last_run_status, updated_by=s.updated_by,
        issues=issues if issues is not None else _issues_for(s.step_graph),
        produced=(_produced(s) if produced else []),
    )


async def _scen(db, project_id: str, scenario_id: str) -> Scenario:
    s = (await db.execute(select(Scenario).where(Scenario.id == scenario_id,
                                                 Scenario.project_id == project_id))).scalar_one_or_none()
    if s is None:
        raise ApiError("not_found", "场景不存在", 404, {"scenario_id": scenario_id})
    return s


async def _validate_and_count(graph: dict | None) -> int:
    """T4 validate 的保存期拦截：有 issue → 422 validation_error + details.issues。"""
    issues = _issues_for(graph)
    if issues:
        raise ApiError("validation_error", "场景校验未通过：请先处理问题面板里的 " +
                       str(len(issues)) + " 个问题", 422, {"issues": issues})
    return _step_count(graph)


@service(
    perm="scenario:read", effect="read", name="scenario_list",
    description="列出项目下的场景（默认不含回收站；recycled=true 只看已回收；最近结果来自冗余列，不 N+1 查运行记录）",
    http={"method": "GET", "path": "/scenarios", "tags": ["scenario"]},
)
async def scenario_list(payload: schemas.ScenarioListIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:read")
    assert ctx.db is not None
    stmt = select(Scenario).where(Scenario.project_id == payload.project_id,
                                  visible_clause(Scenario, ctx),
                                  Scenario.status == (STATUS_RECYCLED if payload.recycled else "normal"))
    if payload.module_id:
        stmt = stmt.where(Scenario.module_id == payload.module_id)
    stmt = stmt.order_by(Scenario.id)
    page = await paginate(ctx.db, stmt, cursor_col=Scenario.id, row_key=lambda r: r.id,
                          cursor=payload.cursor, size=payload.size)
    return Page(items=[_out(s) for s in page.items], next_cursor=page.next_cursor)


@service(
    perm="scenario:create", effect="write", name="scenario_create",
    description="创建场景（step_graph 过 step_graph 协议校验：有 issue → 422 validation_error + details.issues；同项目重名 409）",
    http={"method": "POST", "path": "/scenarios", "tags": ["scenario"], "status": 201},
)
async def scenario_create(payload: schemas.ScenarioCreateIn, ctx) -> schemas.ScenarioOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:create")
    assert ctx.db is not None
    dup = (await ctx.db.execute(select(Scenario).where(Scenario.project_id == payload.project_id,
                                                       Scenario.name == payload.name))).scalar_one_or_none()
    if dup is not None:
        msg = "场景名在回收站占位，请先恢复或改名" if dup.status == STATUS_RECYCLED else "场景名已存在"
        raise ApiError("conflict", msg, 409, {"name": payload.name})
    if payload.module_id is not None:
        await _mod(ctx.db, payload.project_id, payload.module_id)
    count = await _validate_and_count(payload.step_graph)
    s = Scenario(project_id=payload.project_id, module_id=payload.module_id, name=payload.name,
                 priority=payload.priority, step_graph=payload.step_graph,
                 variables=dict(payload.variables or {}), fail_fast=payload.fail_fast,
                 max_runtime_ms=payload.max_runtime_ms, env_id=payload.env_id,
                 owner_id=ctx.user_id, project_public=payload.project_public,
                 version=1, step_count=count, updated_by=ctx.user_id)
    ctx.db.add(s)
    await ctx.db.commit()
    return _out(s, issues=[], produced=True)


@service(
    perm="scenario:read", effect="read", name="scenario_get",
    description="获取场景详情（含 live issues：打开老场景即能看见校验问题，不必等保存报错）",
    http={"method": "GET", "path": "/scenarios/{scenario_id}", "tags": ["scenario"]},
)
async def scenario_get(payload: schemas.ScenarioGetIn, ctx) -> schemas.ScenarioOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:read")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "场景不存在（在回收站）", 404, {"scenario_id": s.id})
    return _out(s)


@service(
    perm="scenario:update", effect="write", name="scenario_update",
    description="更新场景（乐观锁：version 不匹配 → 409 conflict + details.current_version；成功则 version+=1、重算 step_count、记 updated_by）",
    http={"method": "PATCH", "path": "/scenarios/{scenario_id}", "tags": ["scenario"]},
)
async def scenario_update(payload: schemas.ScenarioUpdateIn, ctx) -> schemas.ScenarioOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "场景不存在（在回收站，请先恢复）", 404, {"scenario_id": s.id})
    if s.version != payload.version:
        raise ApiError("conflict", "版本冲突：他人已修改，请刷新后重试", 409,
                       {"current_version": s.version, "your_version": payload.version})
    if payload.name is not None:
        if payload.name != s.name:
            dup = (await ctx.db.execute(select(Scenario).where(
                Scenario.project_id == payload.project_id, Scenario.name == payload.name,
                Scenario.id != s.id))).scalar_one_or_none()
            if dup is not None:
                raise ApiError("conflict", "场景名已存在", 409, {"name": payload.name})
        s.name = payload.name
    if payload.priority is not None:
        s.priority = payload.priority
    if payload.module_set:
        if payload.module_id is not None:
            await _mod(ctx.db, payload.project_id, payload.module_id)
        s.module_id = payload.module_id
    if payload.step_graph is not None:
        s.step_count = await _validate_and_count(payload.step_graph)
        s.step_graph = payload.step_graph
    if payload.variables is not None:
        s.variables = dict(payload.variables)
    if payload.fail_fast is not None:
        s.fail_fast = payload.fail_fast
    if payload.max_runtime_set:
        s.max_runtime_ms = payload.max_runtime_ms
    if payload.env_set:
        s.env_id = payload.env_id
    if payload.project_public is not None:
        s.project_public = payload.project_public
    s.version += 1
    s.updated_by = ctx.user_id
    await ctx.db.commit()
    return _out(s, issues=[])


@service(
    perm="scenario:delete", effect="destructive", name="scenario_delete",
    description="把场景放入回收站（软删；已回收再删 404）",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/delete", "tags": ["scenario"]},
    resident=False,
)
async def scenario_delete(payload: schemas.ScenarioGetIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:delete")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status != "normal":
        raise ApiError("not_found", "场景不存在", 404, {"scenario_id": s.id})
    s.status = STATUS_RECYCLED
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="scenario:update", effect="write", name="scenario_restore",
    description="从回收站恢复场景",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/restore", "tags": ["scenario"]},
    resident=False,
)
async def scenario_restore(payload: schemas.ScenarioGetIn, ctx) -> schemas.ScenarioOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status != STATUS_RECYCLED:
        raise ApiError("not_found", "场景不在回收站", 404, {"scenario_id": s.id})
    s.status = "normal"
    await ctx.db.commit()
    return _out(s)


@service(
    perm="scenario:delete", effect="destructive", name="scenario_purge",
    description="彻底删除回收站中的场景（物理删除，不可恢复；须逐字确认场景名）",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/purge", "tags": ["scenario"]},
    tool=False, resident=False,
)
async def scenario_purge(payload: schemas.ScenarioPurgeIn, ctx) -> BaseModel:
    """回收站出口（R53）：只有软删过的东西能到这里，且必须逐字确认名称。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:delete")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "只能彻底删除回收站里的场景：请先放入回收站", 409,
                       {"scenario_id": s.id})
    if payload.confirm_name != s.name:
        raise ApiError("name_mismatch", "确认名称与场景名不一致，未删除", 409,
                       {"scenario_id": s.id})
    await ctx.db.delete(s)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="scenario:update", effect="write", name="scenario_duplicate",
    description="复制场景（step_graph/variables/priority 原样；新场景名默认加「- 副本」后缀，可覆盖）",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/duplicate", "tags": ["scenario"]},
)
async def scenario_duplicate(payload: schemas.ScenarioDuplicateIn, ctx) -> schemas.ScenarioOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    src = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(src, ctx, what="场景不存在")
    if src.status != "normal":
        raise ApiError("not_found", "场景不存在（回收站中的场景不可复制）", 404, {"scenario_id": src.id})
    name = payload.name or (src.name + " - 副本")
    dup = (await ctx.db.execute(select(Scenario).where(Scenario.project_id == payload.project_id,
                                                       Scenario.name == name))).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "场景名已存在", 409, {"name": name})
    if payload.module_id is not None:
        await _mod(ctx.db, payload.project_id, payload.module_id)
    s = Scenario(project_id=payload.project_id, module_id=payload.module_id if payload.module_id is not None
                 else src.module_id, name=name, priority=src.priority, step_graph=src.step_graph,
                 variables=dict(src.variables or {}), fail_fast=bool(src.fail_fast),
                 max_runtime_ms=src.max_runtime_ms, env_id=src.env_id,
                 owner_id=ctx.user_id, project_public=src.project_public, version=1,
                 step_count=src.step_count, updated_by=ctx.user_id)
    ctx.db.add(s)
    await ctx.db.commit()
    return _out(s, issues=[])


@service(
    perm="scenario:update", effect="write", name="scenario_batch_move",
    description="批量移动场景到某模块（module_id=None 移到根/未分类；回收站中的场景被拒 404）",
    http={"method": "POST", "path": "/scenario-batch-move", "tags": ["scenario"]},
)
async def scenario_batch_move(payload: schemas.ScenarioBatchMoveIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    if payload.module_id is not None:
        await _mod(ctx.db, payload.project_id, payload.module_id)
    rows = (await ctx.db.execute(select(Scenario).where(Scenario.project_id == payload.project_id,
                                                        Scenario.id.in_(payload.scenario_ids)))).scalars().all()
    if len(rows) != len(set(payload.scenario_ids)):
        raise ApiError("not_found", "部分场景不存在（可能已回收或属于其他项目）", 404)
    for s in rows:
        # 回收站中的场景不能被批量移动：它是「已删除」状态，移动是写操作，不该救活它。
        if s.status != "normal":
            raise ApiError("not_found", "部分场景在回收站中，不能批量移动", 404, {"scenario_id": s.id})
        s.module_id = payload.module_id
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


def _find_refs(graph: dict | None, hit_case_ids: set[str] | None,
               hit_def_ids: set[str]) -> list[str]:
    """在 step_graph 里兜出命中引用的事实 key：api_case 步骤的 ref 是 case_id；
    ui_case/adb_case 的 ref 是定义 id（二期）。"""
    keys: list[str] = []
    if not isinstance(graph, dict):
        return keys
    for node, _parent, _depth in iter_nodes(graph):
        kind = node.get("kind")
        ref = str(node.get("ref") or "")
        if not ref:
            continue
        if kind == "api_case" and hit_case_ids is not None and ref in hit_case_ids:
            keys.append(str(node.get("key") or ""))
        elif kind in ("ui_case", "adb_case") and ref in hit_def_ids:
            keys.append(str(node.get("key") or ""))
    return keys


@service(
    perm="scenario:read", effect="read", name="scenario_references",
    description="查引用某用例/接口定义的未回收场景（含命中步骤 key 列表；供接口详情「场景引用」Tab）",
    http={"method": "GET", "path": "/scenario-references", "tags": ["scenario"]},
)
async def scenario_references(payload: schemas.ScenarioReferencesIn, ctx) -> schemas.ScenarioReferencesOut:
    if not payload.case_id and not payload.definition_id:
        raise ApiError("validation_failed", "case_id 与 definition_id 必须至少给一个", 422)
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:read")
    assert ctx.db is not None
    stmt = select(Scenario).where(Scenario.project_id == payload.project_id,
                                  Scenario.status == "normal")
    rows = (await ctx.db.execute(stmt)).scalars().all()
    items: list[schemas.ScenarioReferenceItem] = []
    for s in rows:
        keys = _find_refs(s.step_graph, {payload.case_id} if payload.case_id else None,
                          {payload.definition_id} if payload.definition_id else set())
        if keys:
            items.append(schemas.ScenarioReferenceItem(
                scenario_id=s.id, scenario_name=s.name, step_keys=sorted(keys), sort=s.priority or "P2"))
    # 稳定排序：优先级字典序 + 场景 id（避免同一数据下列表顺序随机抖动）
    items.sort(key=lambda x: (x.sort, x.scenario_id))
    return schemas.ScenarioReferencesOut(items=items)
