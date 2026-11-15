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

from datetime import UTC, datetime

from pydantic import BaseModel
from sqlalchemy import select

from app.core.errors import ApiError, Page, paginate
from app.core.permissions import match_perm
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


def _iso(dt: datetime | None) -> str | None:
    """datetime → 带时区标记的 ISO；None 透传（前端画「—」）。

    对外时间戳必须有偏移标记：裸 naive 字符串到了前端 `new Date()` 会**按本地时区**解析，
    整页时间差 8 小时（events.py 里同一件事已经踩过一次，ledger 也记着）。
    ORM 读回来的 datetime 由 UtcDateTime 挂了 tzinfo=UTC，走这里是个 no-op；留着的理由是
    唯一口径：以后谁改成裸 SQL 取时间列（list_projects 就是那种列元组写法）或传进 naive 值，
    在这一个函数里被兜住，而不是在某个字段上静默少个 +00:00。
    """
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


def _out(s: Scenario, *, issues: list[dict] | None = None, produced: bool = False) -> schemas.ScenarioOut:
    return schemas.ScenarioOut(
        id=s.id, project_id=s.project_id, module_id=s.module_id, name=s.name, status=s.status,
        priority=s.priority, step_graph=s.step_graph, variables=dict(s.variables or {}),
        fail_fast=bool(s.fail_fast), max_runtime_ms=s.max_runtime_ms, env_id=s.env_id,
        common_assertions=list(s.common_assertions or []),
        owner_id=s.owner_id, project_public=s.project_public, version=s.version,
        step_count=s.step_count, last_run_at=_iso(s.last_run_at),
        last_run_status=s.last_run_status, updated_by=s.updated_by,
        created_at=_iso(s.created_at), updated_at=_iso(s.updated_at),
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
                 common_assertions=list(payload.common_assertions or []),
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
    if payload.common_assertions_set:
        # 与 max_runtime_set 同款：显式声明位为真才落库（[] = 清空并停用，None = 不改）。
        s.common_assertions = list(payload.common_assertions or [])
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
                 common_assertions=list(src.common_assertions or []),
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


async def _scan_refs(db, project_id: str, hit_case_ids: set[str],
                     hit_def_ids: set[str]) -> dict[str, list[schemas.ScenarioReferenceItem]]:
    """一趟扫完全项目未回收场景，按被引用 id 归组。返回 {case_id|definition_id: [引用者]}。

    不用 visible_clause：删除保护的口径必须比「看得见」更宽——别人的私有场景也指着
    这条用例，删了它照样是坏的。可见性只影响**能不能说出名字**（见 details_hidden）。
    """
    out: dict[str, list[schemas.ScenarioReferenceItem]] = {}
    if not (hit_case_ids or hit_def_ids):
        return out
    rows = (await db.execute(
        select(Scenario).where(Scenario.project_id == project_id, Scenario.status == "normal")
    )).scalars().all()
    for s in rows:
        if not isinstance(s.step_graph, dict):
            continue
        for node, _parent, _depth in iter_nodes(s.step_graph):
            kind, ref = node.get("kind"), str(node.get("ref") or "")
            if not ref:
                continue
            hit = ref in hit_case_ids if kind == "api_case" else ref in hit_def_ids
            if not hit:
                continue
            bucket = out.setdefault(ref, [])
            # 同一场景里多处引用同一目标只出一条，key 合并（引用表按场景一行才读得懂）
            found = next((i for i in bucket if i.scenario_id == s.id), None)
            if found is None:
                bucket.append(schemas.ScenarioReferenceItem(
                    scenario_id=s.id, scenario_name=s.name,
                    step_keys=[str(node.get("key") or "")], sort=s.priority or "P2"))
            else:
                found.step_keys.append(str(node.get("key") or ""))
    for bucket in out.values():
        for it in bucket:
            it.step_keys = sorted(set(it.step_keys))
        bucket.sort(key=lambda x: (x.sort, x.scenario_id))
    return out


@service(
    perm="scenario:read", effect="read", name="scenario_case_refs",
    description="批量查引用这些用例/接口定义的未回收场景（供删除保护内部调用；无 scenario:read 时数量照报、明细隐瞒）",
    http=None, tool=False, resident=False,
)
async def scenario_case_refs(payload: schemas.ScenarioCaseRefsIn, ctx) -> schemas.ScenarioCaseRefsOut:
    """删除保护的引用查询（1B Review Focus 9 勘误后的 ①② 两条都走这里）。

    与 scenario_references 的三点有意分歧：
    ① 批量入参——数据集删除会牵出一批用例，逐个问是 N+1 次全场景扫；
    ② 不因缺 scenario:read 而 403——拦不拦由**数据**决定，不由查看引用所需的权限决定，
       否则一个没有场景权限的人反而能绕开保护直接删；
    ③ 无权限时 details_hidden=True 且明细为空——「查不到是谁」要说出口，
       不能退化成「没人引用」这种会让人误删的假安慰。
    """
    await ensure_project_access(ctx, payload.project_id)  # 只查归属，不 require scenario:read
    assert ctx.db is not None
    found = await _scan_refs(ctx.db, payload.project_id, set(payload.case_ids),
                             set(payload.definition_ids))
    may_see = match_perm(ctx.perms, "scenario:read")
    groups = [schemas.ScenarioRefGroup(ref_id=rid, count=len(items),
                                      items=items if may_see else [])
              for rid, items in sorted(found.items()) if items]
    return schemas.ScenarioCaseRefsOut(
        groups=groups, details_hidden=not may_see and any(g.count for g in groups))



# ══════════════════════════ T11：执行 / 调试 / 取消 / 单步重跑 ══════════════════════════
#
# 分工重申：@service 只做「资格判定 + 参数口径 + 投递」，编排在 orchestration，
# 引擎在 engine/。run_rerun_step 例外——单步重跑是同步等待的（run_single_step 本就
# await 到终态，裁定⑤），所以 web 进程必须装载引擎：这不是对 R42「web 不加载引擎」
# 的背叛——那条纪律约束的是**批量执行**的投递路径（celery 档下 web 连引擎都不 import）；
# 重跑一次只跑一步、当场回结果，硬套 worker 队列只会把一个同步交互拆成轮询。

_transport_factory: object | None = None  # 仅供测试注入（1A set_debug_transport 同款，裁定②）


def set_debug_transport(factory) -> None:
    global _transport_factory
    _transport_factory = factory


def _actor_from(ctx) -> dict:
    """身份快照随 run 走（T9 裁定：由触发点携带，orchestration 不反查 IAM）。"""
    return {"user_id": ctx.user_id, "user_name": ctx.user_name,
            "is_system_admin": bool(ctx.is_system_admin), "perms": set(ctx.perms or set()),
            "entry": ctx.entry}


async def _env_name_for(ctx, project_id: str, env_id: str | None) -> str | None:
    """run 行的 env_name 展示快照：经注册表问 env 模块（契约 1）。

    env_id 给了就必须解析得出——「选了个不存在/没权限的环境」要在**点运行的时候**
    失败，而不是让 run 出生后再在执行期报「环境不可用」。
    """
    if not env_id:
        return None
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("env_resolve")
    if spec is None:
        raise ApiError("internal_error", "env_resolve 未注册（服务尚未初始化完成）", 500)
    out = await spec.handler(spec.model.model_validate({"project_id": project_id,
                                                        "env_id": env_id}), ctx)
    return out.model_dump().get("env_name") or None


@service(
    perm="scenario:run", effect="write", name="scenario_run",
    description="执行场景：建 queued run 并投递给 worker（inline 档为同进程协程）；"
                "trigger 由入口自动决定（HTTP=manual，Agent=agent），调用方不可自选",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/run", "tags": ["scenario"]},
)
async def scenario_run(payload: schemas.ScenarioRunIn, ctx) -> schemas.RunEnqueueOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:run")
    assert ctx.db is not None
    from app.modules.scenario.orchestration import enqueue

    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status != "normal":
        raise ApiError("not_found", "场景不存在（在回收站）", 404, {"scenario_id": s.id})
    env_id = payload.env_id or s.env_id
    env_name = await _env_name_for(ctx, payload.project_id, env_id)
    # trigger 是事实记录（裁定⑥）：入口是什么就写什么；schedule/webhook 链路 1B 不存在。
    trigger = "agent" if ctx.entry == "agent" else "manual"
    rec = await enqueue(ctx.db, project_id=payload.project_id, subject_id=s.id,
                        subject_name=s.name, trigger=trigger, created_by=ctx.user_id,
                        env_id=env_id, env_name=env_name,
                        max_runtime_ms=s.max_runtime_ms, actor=_actor_from(ctx),
                        transport=_transport_factory() if _transport_factory else None)
    rid = rec.id  # 先取标量（commit 过期实例的坑，同 T9）
    return schemas.RunEnqueueOut(run_id=rid, status=rec.status)


@service(
    perm="scenario:run", effect="write", name="scenario_debug",
    description="调试场景：跑**传入**的 step_graph（未保存也许可 debug，§11.5.6）；"
                "trigger=debug，图随 run 行快照自包含，不回写「最近结果」",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/debug", "tags": ["scenario"]},
)
async def scenario_debug(payload: schemas.ScenarioDebugIn, ctx) -> schemas.RunEnqueueOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:run")
    assert ctx.db is not None
    from app.modules.scenario.orchestration import enqueue

    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status != "normal":
        raise ApiError("not_found", "场景不存在（在回收站）", 404, {"scenario_id": s.id})
    # 保存期同一口径的 validate（T4）：画布问题面板的 issue 原样带回 422
    issues = _issues_for(payload.graph)
    if issues:
        raise ApiError("validation_error", "调试图校验未通过：共 " + str(len(issues)) +
                       " 个问题", 422, {"issues": issues})
    env_id = payload.env_id or s.env_id
    env_name = await _env_name_for(ctx, payload.project_id, env_id)
    # 快照三件套同源（T11 裁定①）：graph/variables 本来就取草稿，fail_fast 也是草稿的一部分——
    # 抽屉显示草稿策略而执行用库里旧策略，同一个函数里自相矛盾，截图即穿帮。
    # None=本次没改，继承保存行；入队后快照自包含，_run_claimed 只读快照。
    # T20b：common_assertions 也在入队时解析进快照（取保存行——公共断言在场景级面板编辑，
    # 调试抽屉不携带草稿值）：debug 与 manual 同路都读快照，行在执行前被改也不漂移（裁定①）。
    snapshot = {"graph": payload.graph, "variables": dict(payload.variables or {}),
                "fail_fast": bool(s.fail_fast) if payload.fail_fast is None
                else payload.fail_fast,
                "common_assertions": list(s.common_assertions or [])}
    rec = await enqueue(ctx.db, project_id=payload.project_id, subject_id=s.id,
                        subject_name=s.name, trigger="debug", created_by=ctx.user_id,
                        env_id=env_id, env_name=env_name,
                        max_runtime_ms=s.max_runtime_ms, actor=_actor_from(ctx),
                        transport=_transport_factory() if _transport_factory else None,
                        request_snapshot=snapshot)
    rid = rec.id
    return schemas.RunEnqueueOut(run_id=rid, status=rec.status)


@service(
    perm="scenario:run", effect="write", name="run_cancel",
    description="取消执行中的 run：置取消旗（步骤边界生效，§8.2）；已完成步骤保留可读",
    http={"method": "POST", "path": "/runs/{run_id}/cancel", "tags": ["scenario"]},
    resident=False,
)
async def run_cancel(payload: schemas.RunCancelIn, ctx) -> schemas.RunCancelOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:run")
    assert ctx.db is not None
    from app.core.eventbus import get_bus
    from app.modules.execution.models import RunRecord
    from app.modules.scenario.engine.events import request_cancel

    rec = (await ctx.db.execute(
        select(RunRecord).where(RunRecord.id == payload.run_id,
                                RunRecord.project_id == payload.project_id)
    )).scalars().first()
    if rec is None:
        raise ApiError("not_found", "运行不存在", 404, {"run_id": payload.run_id})
    if rec.status in ("passed", "failed", "error", "cancelled"):
        # 取消一个跑完的 run 是用户点错了，不是成功 no-op（裁定④）：说清楚。
        raise ApiError("already_finished", "运行已结束（" + rec.status + "），无需取消",
                       409, {"run_id": payload.run_id, "status": rec.status})
    await request_cancel(get_bus(), payload.run_id)
    rec.cancel_requested = 1
    await ctx.db.commit()
    return schemas.RunCancelOut(ok=True, status=rec.status)


@service(
    perm="scenario:run", effect="write", name="run_rerun_step",
    description="单步重跑：从来源 run 的落库快照重建上下文只跑该步（§8.3）；"
                "同步等待，响应即终态；明细缺失 409 snapshot_missing",
    http={"method": "POST", "path": "/runs/{run_id}/rerun-step", "tags": ["scenario"]},
    resident=False,
)
async def run_rerun_step(payload: schemas.RerunStepIn, ctx) -> schemas.RerunStepOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:run")
    assert ctx.db is not None
    from app.modules.execution.models import RunRecord
    from app.modules.scenario.engine.runner import run_single_step

    src = (await ctx.db.execute(
        select(RunRecord.id).where(RunRecord.id == payload.run_id,
                                   RunRecord.project_id == payload.project_id)
    )).first()
    if src is None:
        raise ApiError("not_found", "运行不存在", 404, {"run_id": payload.run_id})
    new_id = await run_single_step(
        ctx.db, project_id=payload.project_id, source_run_id=payload.run_id,
        step_key=payload.step_key, row_no=payload.row_no, env_id=payload.env_id,
        transport=_transport_factory() if _transport_factory else None,
        actor=_actor_from(ctx), trigger="manual", created_by=ctx.user_id)
    # 先取标量：run_single_step 内部多次 commit 会过期实例
    new = await ctx.db.get(RunRecord, new_id)
    return schemas.RerunStepOut(run_id=new_id, status=new.status,
                                rerun_of=payload.run_id)
