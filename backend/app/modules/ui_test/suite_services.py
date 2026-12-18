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
from app.modules.ui_test.models import STATUS_RECYCLED, UiCase, UiScenario, UiSuite
from app.shared.reorder import ReorderIn, ReorderOut, reorder_subset, sort_key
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
        UiSuite.project_id == payload.project_id).order_by(*sort_key(UiSuite), UiSuite.name))).scalars().all()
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
    perm="ui:suite:update", effect="write", name="ui_suite_sort",
    description="列表拖拽排序（ids 的先后即这些行在列表里的新顺序；只含本次可见的行）",
    http={"method": "POST", "path": "/ui-suites/sort", "tags": ["ui"], "status": 200},
)
async def ui_suite_sort(payload: ReorderIn, ctx) -> ReorderOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:suite:update")
    assert ctx.db is not None
    updated = await reorder_subset(
        ctx.db, UiSuite,
        (UiSuite.project_id == payload.project_id, UiSuite.status != STATUS_RECYCLED),
        payload.ids)
    return ReorderOut(updated=updated)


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


async def _batch_watermark(db, run_ids: list[str]) -> str | None:
    """这批 run 的「最早出生时刻」，给 UI 报告页的 since 参数用（L-1）。

    为什么取 MIN(created_at) 而不是「现在」：created_at 是各行自己的出生列
    （app/core/db.py:57，UTC naive），也是 ui_test/report_services.py:135 那条
    COALESCE(started_at, created_at) 在 queued 阶段实际用来判窗口的列。取当下时间
    等于假设「投递耗时 = 0」，第一条与最后一条之间隔了几百毫秒到几秒时，最早那条
    会掉到窗口外——恰好是用户最关心的那一条。取库里的最小值就没有这个假设。

    不额外加减秒：MySQL DATETIME 默认秒精度（app/core/db.py:27 的 impl=DateTime 没带
    fsp），ISO 串截到秒后 `>=` 是闭区间，同一秒出生的行照样命中，不需要余量。同一秒里
    若还出生了别的批次的行，会被一起带进窗口——那是**多看见几条同期结果**，方向上不撒谎
    （界面按时间倒序，这一批就在最前），比少一条好；且 run_record 没有 batch 列
    （G04 已裁过），本来也收窄不到「只有我这一批」。

    空名单 → None：一条都没投出去就没有「这批」，前端也就不该拼出 since。
    """
    if not run_ids:
        return None
    from app.modules.execution.models import RunRecord  # 惰性 import 见 ui_suite_run 内注释
    from app.modules.execution.timefmt import iso_dt
    born = (await db.execute(
        select(func.min(RunRecord.created_at)).where(RunRecord.id.in_(run_ids))
    )).scalar_one_or_none()
    return iso_dt(born)


@service(
    perm="ui:case:run", effect="write", name="ui_suite_run",
    description="执行套件：按下这一刻现查「组内当前可见且正常」的用例，逐条独立入列（名单不由调用方给）；"
                "套件级预检（存在/不在回收站/统一环境可解析）全有或全无，投递逐条进行并逐条回报失败"
                "（停用用例进 failed 不炸整批）；空名单回 enqueued=0 的诚实回执，不是 404；"
                "env_id 只做统一覆盖，缺省时每条用例各用自己保存的环境",
    http={"method": "POST", "path": "/ui-suites/{suite_id}/run", "tags": ["ui"]},
)
async def ui_suite_run(payload: schemas.UiSuiteRunIn, ctx) -> schemas.UiSuiteRunOut:
    """G04 补口③：套件级执行。口径承 `scenario_batch_run`（「预检全有或全无，投递逐条
    进行并逐条回报失败」），判定本体一条都不重写——全部复用 `debug_services._enqueue_case_run`
    （ui_case_run 的同一条共用体：可见性/回收站/D308 停用/broker 探针/R42 不留孤儿）。

    **全有或全无知止于套件的门口；进了门就是逐条**。这条线画在这里：
    · 套件不存在 → 404；套件在回收站 → 409 `not_recycled`（跑一个「暂时不看了」的容器
      是把软删读成没删；与 purge 的 not_recycled 同码反义：那边拦「没删的别彻底删」，
      这边拦「删了的别跑」）；统一环境解析不出来 → 404 在门口先炸——参数错了比
      「没东西可跑」更根本，空名单也不许洗白一个坏 env_id（scenario_batch_run 同序）。
    · 单条用例的任何毛病 → `failed[{case_id, code, message}]` 一行，批次继续。**停用用例
      特意划进这一侧**：「套件里有一条停用的」与「这个套件不能跑」是两句不同的话，
      前者只需要 failed 里一句诚实的 `subject_disabled`，把后者演成整批 409 等于让
      一条停用用例否决另外 N-1 条的执行权。回收站与可见性在这一侧实际到不了
      （名单查询已经先筛），共用体里的这两条检查在套件路径上是 belt-and-suspenders。

    **名单按下那一刻现查**（project_id + visible_clause(UiCase, ctx) + status normal +
    suite_id，order_by(UiCase.id)）：不收 case_ids 是刻意的——收 id 清单就是让调用方
    替服务器记名单，页面上点开按钮到请求落地之间被人移出/移入/回收的用例会带着
    过期名单开跑。名单谓词与 `case_count` 徽标（`_case_counts`）同源：同一张表、
    同一条 visible_clause、同样排除回收（徽标用 != recycled、这里用 == normal，
    两态表下等价，写 == normal 是执行名单宁严勿宽的取态）；order_by(id) 与
    `ui_case_list` 逐字同一条，回执的 run_ids 对着列表核对不用先洗顺序。
    执行侧的 lens 就是列表侧的 lens：MEMBER 点「跑这个套件」只跑自己看得见的，
    看不见的私有用例不会被这次点击偷偷跑掉——这是可见性在**写路径**上的投影，
    不是筛选项。

    **为什么不设投递上限**：MAX_SELECT_ALL=500 那把尺量的是「人肉勾选的 id 清单」
    （UiCaseBatchSuiteIn.case_ids 这类），上限防的是调用方塞超长 body。这里的名单是
    服务器自己查出来的，body 里一个 id 都没有，500 拦不住任何它宣称拦住的东西；
    反而会造出新谎——「套件有 600 条，前 500 条跑了，回执看起来像全跑了」。真要给
    硬熔断，正确形态是响亮 409（「名单太大，请拆分」）而不是静默截断，那需要业主
    先裁定阈值依据，这里不编数字。

    **为什么不加 `UiSuiteOut.runnable_count` 徽标**（leader 要求留结论）：`case_count`
    数的就是「未回收且可见」，与本名单谓词集在现行两态表下**可证相同**；再挂一个
    runnable_count 只是同一句话的第二处落笔——第二处就是第二个能撒谎的地方。停用
    （enabled=False）的用例今天照常计入 case_count、执行时以 failed 逐条现形，
    「可跑数 = case_count − 停用数」这种推导留给读的人，服务端不复述。

    **空名单 → enqueued=0**：套件在、能跑、此刻没东西可跑，这是一句完整的实话，
    不是 404（数据明明在）也不是 500。回执里 enqueued == len(run_ids) 恒成立
    （R42：投不出去的那条已删行并进了 failed，两个数不是两句可以各自圆的话）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:run")
    assert ctx.db is not None
    # 惰性 import：模块顶层会成环——suite_services ← case_services（_ui_suite 在此）
    # ← debug_services（_case 在那边），故共用件按函数内 import（scenario_batch_run
    # 对 orchestration.enqueue 同法先例）。
    from app.modules.ui_test.debug_services import _enqueue_case_run, _env_via_registry

    s = await _ui_suite(ctx.db, payload.project_id, payload.suite_id)
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_recycled", "回收站里的套件不能跑：先恢复它", 409,
                       {"suite_id": s.id})
    if payload.env_id:
        # 统一环境在门口解析一次（404 不拖到第一条用例头上才炸）；**故意丢弃返回值**：
        # 这里只要「它现在解析得出来」这个事实，真正的 env/env_name 由共用体按
        # 「override or 用例自己的」逐条解析，预检不许替那一步提前定答案。
        await _env_via_registry(ctx, payload.project_id, payload.env_id)
    suite_id, suite_name = s.id, s.name  # 先取标量：下面每条 enqueue 各自 commit
    roster = (await ctx.db.execute(
        select(UiCase).where(UiCase.project_id == payload.project_id,
                             visible_clause(UiCase, ctx),
                             UiCase.status == "normal",
                             UiCase.suite_id == suite_id)
        .order_by(UiCase.id))).scalars().all()
    # roster 里是 ORM 实例、循环里逐条 commit——靠的是本仓 app/core/db.py 与测试
    # conftest 一致的 expire_on_commit=False（既有事实，非本函数引入的假设）。
    run_ids: list[str] = []
    failed: list[schemas.UiSuiteRunFailed] = []
    for c in roster:
        try:
            run_ids.append(await _enqueue_case_run(ctx.db, ctx, c,
                                                   env_id_override=payload.env_id))
        except ApiError as e:
            failed.append(schemas.UiSuiteRunFailed(
                case_id=c.id, code=e.code, message=e.message))
    return schemas.UiSuiteRunOut(ok=True, enqueued=len(run_ids), run_ids=run_ids,
                                 failed=failed, suite_id=suite_id, suite_name=suite_name,
                                 enqueued_from=await _batch_watermark(ctx.db, run_ids))


@service(
    perm="ui:scenario:run", effect="write", name="ui_scenario_run",
    description="执行 UI 场景：投 worker（trigger=manual，R42 按名字投递 ui_scenario.run）；"
                "单实体没有名单——场景在/能跑就投一条 run，broker 不可达 503 且不留 queued 孤儿；"
                "env_id 只做统一覆盖，缺省用场景自己保存的环境；返回 queued 的 run_id"
                "（执行链复用 ui_case 的 resolve→run_ui→落库，见 debug_services._enqueue_scenario_run）",
    http={"method": "POST", "path": "/ui-scenarios/{scenario_id}/run", "tags": ["ui"]},
)
async def ui_scenario_run(payload: schemas.UiScenarioRunIn, ctx) -> schemas.UiScenarioRunOut:
    """MeterSphere 复刻 W1：UI 场景执行。一个场景一条 run，没有 case_ids 这类名单字段——
    收 id 清单等于让调用方替服务器记名单（ui_suite_run 的同一条理由，这里更彻底：连「组内
    现查」都没有，点的是哪一个场景就跑哪一个）。

    **门位 ui:scenario:run 是取消钥匙的镜像**（scenario/services._RUN_CANCEL_PERM 的 ui_scenario
    腿，test_d164 逐字钉）：跑用这把钥匙，取消 run 也用这把钥匙，两把不许漂。

    **判定与入列全部复用 debug_services._enqueue_scenario_run**：可见性 / 回收站 / D308 停用 /
    broker 探针 / R42「投不出去删行 503」四条与 ui_case_run 同源一份，这里不重写——复制粘贴
    必然漂移。本函数只做三件本域的事：查场景（404）、过门（require）、把 ApiError 原样冒泡。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:run")
    assert ctx.db is not None
    # 惰性 import：模块顶层会成环——suite_services ← case_services（_ui_suite 在此）
    # ← debug_services（_case 在那边），与 ui_suite_run 对 _enqueue_case_run 的同款先例。
    from app.modules.ui_test.debug_services import _enqueue_scenario_run

    s = (await ctx.db.execute(select(UiScenario).where(
        UiScenario.id == payload.scenario_id,
        UiScenario.project_id == payload.project_id))).scalar_one_or_none()
    if s is None:
        raise ApiError("not_found", "UI 场景不存在", 404, {"scenario_id": payload.scenario_id})
    rid = await _enqueue_scenario_run(ctx.db, ctx, s, env_id_override=payload.env_id)
    return schemas.UiScenarioRunOut(run_id=rid, status="queued")
