"""UI 套件 @service（0094 / G04，计划 3.1）：执行编组的 CRUD + 回收站。

套件是什么、不是什么（models.UiSuite 的 docstring 是同一段判断，这里只补服务层口径）：

- 套件是**跨模块**的一层编组（MS 场景视图的分组单位），与模块树正交：同一批用例可以
  按模块看、也可以按套件看，两把筛子叠加不矛盾。所以这里没有 parent_id、没有环检测、
  没有子孙状态联动 —— 一层扁平列表，回收只影响这一行。
- 可见性与模块不同：UiSuite 表上**没有** owner_id / project_public 两列（0094 建表时
  就没给），所以套件本身对项目成员全员可见，`visible_clause` 在这里用不上、也不该
  硬套（它会去摸不存在的列）。**组内用例数**才是走可见性的那个数：见 `_case_counts`。
- 容器的回收站语义**跟模块走、不跟用例走**：回收套件 = 「这组暂时不看了」，
  组内用例一条都不动（用例回收才是「这条不测了」）。
- 彻底删除同样不陪葬：套件物理删除只把组内用例的 `suite_id` 摘掉（收纳盒是收纳盒，
  资产是资产，与 ui_module_purge 的 1A §5.10 业主口径同源）。回执把摘掉的条数说出来。
- `case_count` 徽标与 `GET /ui-cases?suite_id=` 同源：同一张 ui_case 表、同一套
  可见性谓词（visible_clause(UiCase)）、同样排除回收用例。徽标说 3 列表出 2 是
  schemas.UiSuiteOut 里点名禁掉的那类误导。
- 「启停」：0094 没给套件启停列（表里只有 status normal/recycled 两态），按计划口径
  「容器启停跟模块走」——模块树今天也没有启停位，所以这里**没有** enable/disable 端点，
  不是漏了。要加得先有列（需要 leader 补迁移），编一个不落库的开关是假门。

登记说明：本模块已在 `app/main.py::_SERVICE_MODULES` 登记（`ui_test.suite_services`，
见该文件的 G08 注释行）——漏登记的表现是七个端点全 404 而不是启动报错。
"""
from __future__ import annotations

from pydantic import BaseModel
from sqlalchemy import func, select

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.modules.ui_test import schemas
from app.modules.ui_test.element_services import _user_names
from app.modules.ui_test.models import STATUS_RECYCLED, UiCase, UiSuite
from app.shared.visibility import visible_clause


async def _ui_suite(db, project_id: str, suite_id: str) -> UiSuite:
    """按 (id, project) 取套件；跨项目与不存在同一个 404（不向探测者确认「别处存在」，
    与 case_services._case / module_services._ui_module 同尺）。"""
    s = (await db.execute(select(UiSuite).where(UiSuite.id == suite_id,
                                                UiSuite.project_id == project_id))).scalar_one_or_none()
    if s is None:
        raise ApiError("not_found", "UI 套件不存在", 404, {"suite_id": suite_id})
    return s


async def _dup_check(db, project_id: str, name: str, exclude: str | None = None) -> None:
    """同项目重名（含回收站墓碑）→ 409。

    uq_ui_suite_project_name 是 (project_id, name) 全项目唯一、不含 status——回收站里的
    同名套件在数据库层面就挡着新名字，所以服务层必须把墓碑单独说一句话（「先恢复或彻底
    删除它」），否则用户撞上的是一句读不出所以然的唯一键错误（ui_case._name_dup 同法）。
    """
    stmt = select(UiSuite).where(UiSuite.project_id == project_id, UiSuite.name == name)
    if exclude:
        stmt = stmt.where(UiSuite.id != exclude)
    hit = (await db.execute(stmt)).scalars().first()
    if hit is None:
        return
    if hit.status == STATUS_RECYCLED:
        raise ApiError("conflict", "同名套件在回收站里占着名字：先恢复它，或者彻底删除它", 409,
                       {"name": name, "name_exists": True, "recycled": True})
    raise ApiError("conflict", "UI 套件名已存在", 409, {"name": name, "name_exists": True})


async def _case_counts(db, project_id: str, ctx) -> dict[str, int]:
    """每个套件的**未回收且可见**用例数，一条 group_by（照 module_services._counts）。

    与 `ui_case_list(suite_id=...)` 同源 = 三条谓词逐字相同：project、
    visible_clause(UiCase)、status != recycled。少一条，徽标和列表就会说两句实话。
    """
    rows = (await db.execute(
        select(UiCase.suite_id, func.count())
        .where(UiCase.project_id == project_id, visible_clause(UiCase, ctx),
               UiCase.status != STATUS_RECYCLED)
        .group_by(UiCase.suite_id))).all()
    return {s: c for s, c in rows if s}


def _suite_out(s: UiSuite, case_count: int = 0,
               updated_by_name: str | None = None) -> schemas.UiSuiteOut:
    return schemas.UiSuiteOut(
        id=s.id, project_id=s.project_id, name=s.name, description=s.description,
        sort=s.sort, status=s.status, case_count=case_count,
        created_by=s.created_by, updated_by=s.updated_by, updated_by_name=updated_by_name,
        created_at=schemas.iso(s.created_at), updated_at=schemas.iso(s.updated_at),
    )


@service(
    perm="ui:suite:read", effect="read", name="ui_suite_list",
    description="列出项目下的 UI 套件（默认不含回收站；include_recycled=true 时 recycled 数组另给回收站行）；"
                "case_count=组内未回收且可见的用例数，与 GET /ui-cases?suite_id= 同源",
    http={"method": "GET", "path": "/ui-suites", "tags": ["ui"]},
)
async def ui_suite_list(payload: schemas.UiSuiteListIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:suite:read")
    assert ctx.db is not None
    suites = (await ctx.db.execute(select(UiSuite).where(
        UiSuite.project_id == payload.project_id).order_by(UiSuite.sort, UiSuite.name))).scalars().all()
    counts = await _case_counts(ctx.db, payload.project_id, ctx)
    # 回收站没有「删除人」独立列的设计？有——与 ui_module/ui_case 同口径读 updated_by，
    # 一次 IN 小查询补人名（查不到 → None，前端画「—」，不许拿 id 冒充人名）。
    names = await _user_names(ctx.db, {s.updated_by for s in suites if s.updated_by})
    items: list[schemas.UiSuiteOut] = []
    recycled: list[schemas.UiSuiteOut] = []
    for s in suites:
        row = _suite_out(s, counts.get(s.id, 0), names.get(s.updated_by or ""))
        (recycled if s.status == STATUS_RECYCLED else items).append(row)
    return schemas.UiSuiteListOut(
        # items 恒为正常套件、recycled 仅在 include_recycled=true 时给（回收站是**附加**
        # 数组，不是切换视图——套件列表是执行编排的常驻筛子，树侧栏一次请求要同时拿两摞，
        # 与 ui_module_tree 的 tree/recycled 形状同构）。
        items=items,
        recycled=recycled if payload.include_recycled else [],
    )


@service(
    perm="ui:suite:create", effect="write", name="ui_suite_create",
    description="新建 UI 套件（同项目重名 409；回收站墓碑同样占名）",
    http={"method": "POST", "path": "/ui-suites", "tags": ["ui"], "status": 201},
)
async def ui_suite_create(payload: schemas.UiSuiteCreateIn, ctx) -> schemas.UiSuiteOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:suite:create")
    assert ctx.db is not None
    await _dup_check(ctx.db, payload.project_id, payload.name)
    s = UiSuite(project_id=payload.project_id, name=payload.name,
                description=payload.description, sort=payload.sort,
                created_by=ctx.user_id, updated_by=ctx.user_id)
    ctx.db.add(s)
    await ctx.db.commit()
    return _suite_out(s, case_count=0)


@service(
    perm="ui:suite:update", effect="write", name="ui_suite_update",
    description="改名/描述/排序 UI 套件（PATCH 语义：None=不改；description_set=true 才允许清空描述）",
    http={"method": "PATCH", "path": "/ui-suites/{suite_id}", "tags": ["ui"]},
)
async def ui_suite_update(payload: schemas.UiSuiteUpdateIn, ctx) -> schemas.UiSuiteOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:suite:update")
    assert ctx.db is not None
    s = await _ui_suite(ctx.db, payload.project_id, payload.suite_id)
    if payload.name is not None and payload.name != s.name:
        await _dup_check(ctx.db, payload.project_id, payload.name, exclude=s.id)
        s.name = payload.name
    if payload.description_set:
        s.description = payload.description
    if payload.sort is not None:
        s.sort = payload.sort
    s.updated_by = ctx.user_id
    await ctx.db.commit()
    counts = await _case_counts(ctx.db, payload.project_id, ctx)
    return _suite_out(s, case_count=counts.get(s.id, 0))


@service(
    perm="ui:suite:delete", effect="destructive", name="ui_suite_delete",
    description="把 UI 套件放入回收站（软删；组内用例一条都不动——容器回收 ≠ 用例回收）",
    http={"method": "POST", "path": "/ui-suites/{suite_id}/delete", "tags": ["ui"]},
    resident=False,
)
async def ui_suite_delete(payload: schemas.UiSuiteDeleteIn, ctx) -> BaseModel:
    """套件没有「被引用」拦截轴：ui_case.suite_id 是指向容器的归属指针，不是引用——
    容器进回收站，用例上的指针还在、用例照常可跑，`suite_id` 筛选照筛得到（列表不 join
    套件状态，筛的是用例行自己的列）。这与元素/用例的删除保护是两类东西：那两条拦的是
    「执行语义会悬空」，这里什么都不会悬空。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:suite:delete")
    assert ctx.db is not None
    s = await _ui_suite(ctx.db, payload.project_id, payload.suite_id)
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "UI 套件不存在", 404, {"suite_id": s.id})
    s.status = STATUS_RECYCLED
    # 回收落 updated_by：回收站「删除人」列读它（与 ui_case/ui_element 同法，
    # 不写则列上挂着上一个编辑人——时间跟得上、人对不上是更难查的半错）。
    s.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="ui:suite:update", effect="write", name="ui_suite_restore",
    description="从回收站恢复 UI 套件（回收期间名字被占 → 409，不静默改名）",
    http={"method": "POST", "path": "/ui-suites/{suite_id}/restore", "tags": ["ui"]},
    resident=False,
)
async def ui_suite_restore(payload: schemas.UiSuiteDeleteIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:suite:update")
    assert ctx.db is not None
    s = await _ui_suite(ctx.db, payload.project_id, payload.suite_id)
    if s.status != STATUS_RECYCLED:
        raise ApiError("not_found", "UI 套件不在回收站", 404, {"suite_id": s.id})
    # 恢复期的重名查 normal 行：墓碑唯一约束已经保证不会有第二块墓碑，这里只可能撞上
    # 活着的新套件（ui_case_restore 同法）。
    hit = (await ctx.db.execute(select(UiSuite).where(
        UiSuite.project_id == payload.project_id, UiSuite.name == s.name,
        UiSuite.id != s.id, UiSuite.status == "normal"))).scalars().first()
    if hit is not None:
        raise ApiError("conflict", "回收期间这个名字已经被另一个套件占用：先处理它再恢复", 409,
                       {"name": s.name, "name_exists": True})
    # 刻意不写 updated_by（ui_case_restore / ui_module_restore 同法）：回收站「删除人」
    # 列的真相是「谁删的」，恢复动作把那个人抹掉就把唯一一次可追责的写丢了。
    s.status = "normal"
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="ui:suite:delete", effect="destructive", name="ui_suite_purge",
    description="彻底删除回收站中的 UI 套件（物理删除，不可恢复；组内用例不陪葬，只摘掉 suite_id；"
                "须逐字确认套件名）",
    http={"method": "POST", "path": "/ui-suites/{suite_id}/purge", "tags": ["ui"]},
    tool=False, resident=False,
)
async def ui_suite_purge(payload: schemas.UiSuitePurgeIn, ctx) -> schemas.UiSuitePurgeOut:
    """回收站出口（R53）：只有软删过的套件能到这里，且必须逐字确认名称。

    与 ui_module_purge 同口径的「资产不陪葬」：物理删盒子只把组内用例的 suite_id 置
    None（含回收站里的用例——指针清干净比留给下次恢复踩雷诚实）。摘掉的条数进回执，
    前端提示「套件已删除，N 条用例回到未编组」要用它。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:suite:delete")
    assert ctx.db is not None
    s = await _ui_suite(ctx.db, payload.project_id, payload.suite_id)
    if s.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "只能彻底删除回收站里的套件：请先放入回收站", 409,
                       {"suite_id": s.id})
    if payload.confirm_name != s.name:
        raise ApiError("name_mismatch", "确认名称与套件名不一致，未删除", 409, {"suite_id": s.id})
    cases = (await ctx.db.execute(select(UiCase).where(
        UiCase.project_id == payload.project_id, UiCase.suite_id == s.id))).scalars().all()
    for c in cases:
        c.suite_id = None
    await ctx.db.delete(s)
    await ctx.db.commit()
    return schemas.UiSuitePurgeOut(ok=True, purged_suites=1, detached_cases=len(cases))
