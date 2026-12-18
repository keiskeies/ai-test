"""元素库 @service（§11.4.11 / §11.5.4 / R106）：CRUD + 回收站三件套 + 引用检测。

三条本模块特有的判断，都各有一条测试钉着：

**1. `used_by` 与删除拦截同源。** 列表列「关联用例数」和 delete 该不该 409 走的是
同一个 `_scan_element_refs` 调用（列表页每页一次批量扫，不是每行一次）。分成两套算法
就会出现「徽标说 0 条、删除弹 409」——§11.5.4 那个界面能造成的最坏误导。

**2. 引用扫描不看可见性，只有「能不能说出名字」看。** 别人的私有用例指着这个元素，
删了它照样是坏的；可见性只决定明细说不说得出（`details_hidden`）。与
`scenario.services._scan_refs` 的同一判断（R106）。

**3. 元素 purge 也硬拦引用**，不沿用场景「回收拦、彻底删除也拦但先要输名」的两档：
元素被物理删除后，引用它的用例里那个 `element_id` 永久指不到东西，用例只能在执行期炸
（`ui_case_resolve` 会回 executable=False），而用例作者甚至不知道少了什么。用例是资产、
元素也是资产（R99 口径），没有「先毁资产再问名字」的道理。
"""
from __future__ import annotations

from typing import Any

from pydantic import BaseModel
from sqlalchemy import column, select, table

from app.core.errors import ApiError, Page, paginate, paginate_page
from app.core.permissions import match_perm
from app.core.service import ServiceResult, ensure_project_access, service
from app.modules.ui_test import schemas
from app.modules.ui_test.models import STATUS_RECYCLED, UiCase, UiElement, UiModule
from app.modules.ui_test.module_services import _ui_module
from app.shared.filter_registry import FieldDecl, ListViewFilter, register
from app.shared.filters import _like
from app.shared.project_gate import ensure_project_writable
from app.shared.quota_gate import quota_gate
from app.shared.reorder import ReorderIn, ReorderOut, reorder_subset, sort_key
from app.shared.visibility import assert_row_visible, visible_clause

# 表名 join（不 import iam.models，也不跨模块 import workbench——契约 1 领域模块零横向）。
# 形状照 workbench/model_usage.py:46 与 execution/timefmt.py:13：同一段 3 列小表反射，
# 各自域内留一份，重复三处是这套契约的既定代价，抽 shared 反而要动已交付面。
APP_USER = table("app_user", column("id"), column("name"))

# D220：元素库列表的可筛面（D47-a 三件套铺到元素库页）。字段全是 ui_element 上真实存在的
# 列，白名单外 400 带本页清单。四个轴刻意不进条件组：
# - `recycled` 是视图开关（正常/回收站同一端点），进条件组会造出「正常视图里再筛回收站」
#   这种自相矛盾的查询；
# - `module_id` / `module_ids` / `unfiled_only` 是左树的取数轴（本页口径=直属），与条件组
#   是两个入口，混进来会让「左树选中的范围」被条件悄悄换掉；
# - `status` 是视图状态（normal/recycled），业务上不可筛；
# - `used_by`（关联用例数）是列表时现算的引用计数、不是列——SQL 筛不了，摆进白名单就是
#   假筛选项；`current`/`size`/`cursor`/`keyword` 同属取数机制参数。
UI_ELEMENT_LIST_FILTER = ListViewFilter(
    view_type="ui_element",
    label="元素库",
    fields={
        "name": FieldDecl(UiElement.name, "text", "元素名", nullable=False),
        "locator_type": FieldDecl(UiElement.locator_type, "enum", "定位方式", nullable=False),
        "locator": FieldDecl(UiElement.locator, "text", "定位表达式", nullable=False),
        "comment": FieldDecl(UiElement.comment, "text", "备注"),
        "owner_id": FieldDecl(UiElement.owner_id, "id", "负责人"),
        "project_public": FieldDecl(UiElement.project_public, "bool", "项目内公开", nullable=False),
        "updated_by": FieldDecl(UiElement.updated_by, "id", "更新人"),
        "created_at": FieldDecl(UiElement.created_at, "time", "创建时间", nullable=False),
        "updated_at": FieldDecl(UiElement.updated_at, "time", "更新时间", nullable=False),
    },
    # 只搜元素名。定位表达式与备注是给编辑器看的，不是「找东西」的入口。
    keyword_fields=("name",),
)
register(UI_ELEMENT_LIST_FILTER)


async def _user_names(db, user_ids: set[str]) -> dict[str, str]:
    """id → 人名，一次 IN 查询（照 workbench/model_usage._user_names 的形状抄一份）。

    查不到的人**根本不出现在 dict 里**：调用方拿到 None 画「—」，绝不许拿 user id
    冒充人名——uuid 摊进「删除人」列比画个破折号更误导（读的人会以为那是个名字）。
    """
    if not user_ids:
        return {}
    return {
        r[0]: r[1] for r in (await db.execute(
            select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(sorted(user_ids)))
        )).all()
    }


def _el_out(e: UiElement, used_by: int = 0, updated_by_name: str | None = None) -> schemas.UiElementOut:
    return schemas.UiElementOut(
        id=e.id, project_id=e.project_id, module_id=e.module_id, name=e.name,
        locator_type=e.locator_type, locator=e.locator, comment=e.comment,
        owner_id=e.owner_id, project_public=e.project_public, status=e.status,
        updated_by=e.updated_by, updated_by_name=updated_by_name,
        created_at=schemas.iso(e.created_at), updated_at=schemas.iso(e.updated_at),
        used_by=used_by,
    )


async def _element(db, project_id: str, element_id: str) -> UiElement:
    """按 (id, project_id) 取行；跨项目 → 404 与不存在同码同文案（不泄露存在性）。"""
    e = (await db.execute(select(UiElement).where(UiElement.id == element_id,
                                                  UiElement.project_id == project_id))).scalar_one_or_none()
    if e is None:
        raise ApiError("not_found", "元素不存在", 404, {"element_id": element_id})
    return e


async def _name_dup(db, project_id: str, name: str, exclude: str | None = None) -> None:
    """同项目同名（**含回收站墓碑**）→ 409 name_exists，文案给出口。

    元素是扁平命名空间（uq_ui_element_project_name 不含 module_id），所以这里不查
    parent/module。放过墓碑行会在回收站和正常列表里同时出现两个同名元素，
    引用检测的用例清单就成了谜题（谁引用的是哪一个？）。
    """
    stmt = select(UiElement).where(UiElement.project_id == project_id, UiElement.name == name)
    if exclude:
        stmt = stmt.where(UiElement.id != exclude)
    hit = (await db.execute(stmt)).scalars().first()
    if hit is None:
        return
    if hit.status == STATUS_RECYCLED:
        raise ApiError("conflict", "同名元素在回收站里占着名字：先恢复它，或者彻底删除它", 409,
                       {"name": name, "name_exists": True, "recycled": True})
    raise ApiError("conflict", "元素名已存在", 409, {"name": name, "name_exists": True})


async def _scan_element_refs(db, project_id: str,
                             element_ids: set[str]) -> dict[str, list[schemas.UiCaseRefItem]]:
    """一趟扫完全项目**未回收** UI 用例，按 element_id 归组。回收的用例不算引用。

    回收的不算：回收站是「已经决定不要了」的暂存区，把它计成引用会让「先把那条用例
    扔了再来删元素」变成不可能完成的任务（T5 Step 1 ③ 钉的就是这条）。
    内存里数而不是 SQL JSON 函数：steps 是 JSON 列，MySQL 的 JSON_SEARCH 写法在
    SQLite/MySQL 之间不可移植，而且一个项目的 UI 用例量级本来就该整表扫（与
    `scenario._scan_refs` 全表扫 step_graph 同一取舍）。
    """
    out: dict[str, list[schemas.UiCaseRefItem]] = {}
    if not element_ids:
        return out
    rows = (await db.execute(
        select(UiCase).where(UiCase.project_id == project_id, UiCase.status == "normal")
    )).scalars().all()
    for c in rows:
        steps = c.steps if isinstance(c.steps, list) else []
        hits: dict[str, list[int]] = {}
        for idx, step in enumerate(steps):
            if not isinstance(step, dict):
                continue
            eid = step.get("element_id")
            if isinstance(eid, str) and eid in element_ids:
                hits.setdefault(eid, []).append(idx)
        for eid, indexes in hits.items():
            bucket = out.setdefault(eid, [])
            # 同一用例多处引用同一元素只出一条，index 合并（按用例一行才读得懂）
            found = next((i for i in bucket if i.case_id == c.id), None)
            if found is None:
                bucket.append(schemas.UiCaseRefItem(case_id=c.id, case_name=c.name,
                                                    step_indexes=sorted(indexes),
                                                    sort=c.priority or "P2"))
            else:
                found.step_indexes = sorted(set(found.step_indexes + indexes))
    for bucket in out.values():
        bucket.sort(key=lambda x: (x.sort, x.case_id))
    return out


async def _guard_delete(db, ctx, project_id: str, element: UiElement, *, action: str) -> None:
    """引用硬拦（R106）。delete / purge 两条路共用，409 的 details.cases 直接给清单。

    明细可见性：调用方没有 `ui:case:read` 时**数量照报、名字不说**（details_hidden）。
    「拦住了但说不清被谁拦」是必要的诚实——那人的用例可能是私有的，
    但删掉元素照样会把它弄坏，所以保护照常生效。
    """
    found = await _scan_element_refs(db, project_id, {element.id})
    items = found.get(element.id) or []
    if not items:
        return
    may_see = match_perm(ctx.perms, "ui:case:read")
    # 两句「说一半」的诚实，都只加文案不动行为：
    # ① 回收站口径 —— _scan_element_refs 只数 normal 用例（:105，刻意的：回收站是
    #    「已决定不要了」的暂存区，数进来会让删除永远做不到）。照 N 条解完绑删除会成功，
    #    而回收站里那条一恢复就悬空引用、执行期才炸，所以「回收 ≠ 解绑」必须此刻说出口
    #    （与 api_test/case_services.py:127 同一条口径）。
    # ② 明细可见性 —— 无 ui:case:read 时数量照报、名字隐瞒（本文件 :134 的既有纪律，
    #    scenario/services.py:475 同款），「名单在哪、要什么权限」不说，用户会以为没人名。
    tail = "（回收站里的用例也一样：回收 ≠ 解绑，那里的引用没算进这个数量）"
    if not may_see:
        tail += "；用例名单需要 ui:case:read 权限，请联系有该权限的成员解引用"
    raise ApiError("referenced_by_case",
                   "这个元素还被 " + str(len(items)) + " 条 UI 用例用着，先在用例里解引用再来"
                   + ("（" + action + "）" if action else "") + tail,
                   409,
                   {"cases": [{"id": i.case_id, "name": i.case_name, "step_indexes": i.step_indexes}
                              for i in items] if may_see else [],
                    "referenced_by": len(items),
                    "details_hidden": not may_see})


@service(
    perm="ui:element:read", effect="read", name="ui_element_list",
    description="列出项目下的元素（默认不含回收站；recycled=true 只看已回收；"
                "used_by=未回收 UI 用例引用数，与删除拦截同源，批量一次算不 N+1）",
    http={"method": "GET", "path": "/ui-elements", "tags": ["ui"]},
)
async def ui_element_list(payload: schemas.UiElementListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:element:read")
    assert ctx.db is not None
    stmt = select(UiElement).where(UiElement.project_id == payload.project_id,
                                   visible_clause(UiElement, ctx),
                                   UiElement.status == (STATUS_RECYCLED if payload.recycled else "normal"))
    if payload.unfiled_only:
        stmt = stmt.where(UiElement.module_id.is_(None))
    elif payload.module_id:
        stmt = stmt.where(UiElement.module_id == payload.module_id)
    # D47-b 步 5c 的两路下推谓词，形态逐字照步 4a 的 api_definition_list；口径差异在
    # schemas.UiElementListIn 的注释里说清：**直属**，这一刀不翻子树、徽标一行没动。
    # - module_ids：None = 不加这一路；[] = `IN (NULL)`，对任何行都不成立——含 module_id
    #   IS NULL 的未分类行，空集就是空集。
    # - keyword：只打 name 一列。单列 LIKE 本身就是一个谓词，不存在步 4a 那个「OR 逃出
    #   括号」的问题，所以这里没有 or_/self_group 可用武之地。转义复用 filters._like +
    #   ESCAPE '\\'：用户敲的 %/_ 是字面量；大小写不敏感由 utf8mb4_0900_ai_ci 提供
    #   （步 4 已取证）。全空白 = 没筛选；strip 后的词进 LIKE（用户看不见也删不掉的
    #   两端空白不进入匹配，api 页同款坑）。
    if payload.module_ids is not None:
        stmt = stmt.where(UiElement.module_id.in_(payload.module_ids))
    if payload.keyword and payload.keyword.strip():
        kw = payload.keyword.strip()
        stmt = stmt.where(UiElement.name.like(f"%{_like(kw)}%", escape="\\"))
    # D220：高级搜索条件组进同一个 WHERE（OR 组自带括号，吃不掉 project/visible/recycled
    # 那几个谓词）。谓词写在 paginate_page 之前——total 与 items 吃同一份条件。
    stmt = stmt.where(UI_ELEMENT_LIST_FILTER.parse(payload.filter))
    # 2026-12-11：页码模式按手工顺序（sort=0 排最后）；键集模式仍按 id（游标谓词要求）。
    stmt = stmt.order_by(*((*sort_key(UiElement), UiElement.id)
                           if payload.current is not None else (UiElement.id,)))
    # D47-b 步 5c：cursor 与 current 二选一（逐字照姊妹刀 ui_case_list 步 5a）。
    # 「我在哪」的两套真相一起到场是调用方的 bug，静默择一会把错位藏进翻页里，所以大声 400。
    if payload.current is not None and payload.cursor is not None:
        raise ApiError("bad_request", "cursor 与 current 只能给一个", 400,
                       {"cursor": payload.cursor, "current": payload.current})
    if payload.current is not None:
        # 页码模式在**同一条已排序 stmt** 上 OFFSET：ORDER BY 与键集逐字同一条（判据 5），
        # 且 total 与 items 吃同一份 WHERE——筛选在前、数数在后（MS 的 PageHelper 同构）。
        page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    else:
        page = await paginate(ctx.db, stmt, cursor_col=UiElement.id, row_key=lambda r: r.id,
                              cursor=payload.cursor, size=payload.size)
    # 一次批量扫拿全页 used_by：每行单独扫是 N+1，各自另写一套计数则迟早与 409 分叉
    used = await _scan_element_refs(ctx.db, payload.project_id, {e.id for e in page.items})
    # 出结果之后再补一次小查询取人名（照 model_usage 的「分页/过滤后再回填」手法，
    # 不改 paginate 的键集游标——改 join 会把 items 从 model 变 tuple，与本端点无关）。
    # 正常视图也带这个字段是刻意的：字段语义随视图变（回收站=删除人，正常行=最后编辑人），
    # 变的是**列的标题与出现与否**（前端只在回收站视图渲染），不是数字本身。
    names = await _user_names(ctx.db, {e.updated_by for e in page.items if e.updated_by})
    return Page(items=[_el_out(e, used_by=len(used.get(e.id) or []),
                               updated_by_name=names.get(e.updated_by or ""))
                       for e in page.items],
                next_cursor=page.next_cursor, total=page.total)


@service(
    perm="ui:element:create", effect="write", name="ui_element_create",
    description="新建元素（同项目重名含回收站墓碑 → 409 name_exists；定位器类型限 5 种，R100/D2）",
    http={"method": "POST", "path": "/ui-elements", "tags": ["ui"], "status": 201},
)
async def ui_element_create(payload: schemas.UiElementCreateIn, ctx) -> schemas.UiElementOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:element:create")
    assert ctx.db is not None
    if payload.module_id is not None:
        await _ui_module(ctx.db, payload.project_id, payload.module_id)
    await _name_dup(ctx.db, payload.project_id, payload.name)
    e = UiElement(project_id=payload.project_id, module_id=payload.module_id, name=payload.name,
                  locator_type=payload.locator_type, locator=payload.locator,
                  comment=payload.comment, owner_id=ctx.user_id,
                  project_public=payload.project_public, updated_by=ctx.user_id)
    ctx.db.add(e)
    await ctx.db.commit()
    return _el_out(e)


@service(
    perm="ui:element:read", effect="read", name="ui_element_get",
    description="获取元素详情（回收站中的元素 404；used_by 与删除拦截同源）",
    http={"method": "GET", "path": "/ui-elements/{element_id}", "tags": ["ui"]},
)
async def ui_element_get(payload: schemas.UiElementGetIn, ctx) -> schemas.UiElementOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:element:read")
    assert ctx.db is not None
    e = await _element(ctx.db, payload.project_id, payload.element_id)
    assert_row_visible(e, ctx, what="元素不存在")
    if e.status == STATUS_RECYCLED:
        raise ApiError("not_found", "元素不存在（在回收站）", 404, {"element_id": e.id})
    used = await _scan_element_refs(ctx.db, payload.project_id, {e.id})
    return _el_out(e, used_by=len(used.get(e.id) or []))


@service(
    perm="ui:element:update", effect="write", name="ui_element_update",
    description="改元素（改名/定位器/备注/移动模块/可见性）。**有引用时改 locator_type 或 locator "
                "→ 409 referenced_by_case**：用例的 steps 不存定位器副本，改了等于静默改写别人的用例",
    http={"method": "PATCH", "path": "/ui-elements/{element_id}", "tags": ["ui"]},
)
async def ui_element_update(payload: schemas.UiElementUpdateIn, ctx) -> schemas.UiElementOut:
    """两处引用检测（R106 点名的两条路）：delete 与「改定位器」。

    改定位器为什么也要拦：`ui_case.steps` 只存 `element_id`，**不存定位器快照**
    （T6 的 `ui_case_resolve` 才在执行时解析）。所以改一个被引用的元素 = 把所有引用它
    的用例的定位器一起改掉，而且没有任何一处会提示。这与改 `locator_type` 是同一件事
    ——换类型（css → xpath）比换表达式的破坏性更大，两者一起改更是常见误操作，
    所以两条一起拦，不玩「改表达式放过、改类型才拦」那种读起来别扭的区分。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:element:update")
    assert ctx.db is not None
    e = await _element(ctx.db, payload.project_id, payload.element_id)
    assert_row_visible(e, ctx, what="元素不存在")
    if e.status == STATUS_RECYCLED:
        raise ApiError("not_found", "元素不存在（在回收站，请先恢复）", 404, {"element_id": e.id})
    changing_locator = ((payload.locator_type is not None and payload.locator_type != e.locator_type)
                        or (payload.locator is not None and payload.locator != e.locator))
    if changing_locator:
        await _guard_delete(ctx.db, ctx, payload.project_id, e, action="改定位器会让引用它的用例改指向")
    if payload.name is not None and payload.name != e.name:
        await _name_dup(ctx.db, payload.project_id, payload.name, exclude=e.id)
        e.name = payload.name
    if payload.locator_type is not None:
        e.locator_type = payload.locator_type
    if payload.locator is not None:
        e.locator = payload.locator
    if payload.comment is not None:
        e.comment = payload.comment
    if payload.module_set:
        if payload.module_id is not None:
            await _ui_module(ctx.db, payload.project_id, payload.module_id)
        e.module_id = payload.module_id
    if payload.project_public is not None:
        e.project_public = payload.project_public
    e.updated_by = ctx.user_id
    await ctx.db.commit()
    return _el_out(e)


@service(
    perm="ui:element:create", effect="write", name="ui_element_copy",
    description="D677：复制元素（副本进本项目；可指定新名称与目标模块；定位器/备注/可见性随抄，"
                "used_by 不随抄——引用说的是源那一行）",
    http={"method": "POST", "path": "/ui-elements/{element_id}/copy", "tags": ["ui"], "status": 201},
    tool=False,
)
async def ui_element_copy(payload: schemas.UiElementCopyIn, ctx) -> schemas.UiElementOut:
    """D677：元素复制。创建侧三道门的顺序与判据逐字照 `api_definition_copy`（D670）。

    为什么本模块第一次接 ensure_project_writable / quota_gate：这两道门都只拦
    「在这个项目里长一行新资产」，而本模块此前的 create 路径没接（那是历史缺口，
    补它属于配额/归档那两期的活，不在本刀范围内）；但**复制**是新增一条创建路径，
    新路径漏门是可避免的错。漏 quota_gate 的后果很具体：把 UI 模块在本空间停掉之后，
    列表页的「复制」照样能长出元素，而它比新建还少填三个框。
    kind 传 "ui" 而不是 api/performance 那两个真档位：QUOTA_KEYS 今天只有五格
    （member/project/api/performance/resource_pool，iam/quota_services:41），没有 ui——
    check_quota 对词表外的 kind 明确放行（同文件 :216「防止将来加词表时旧调用点全线报错」），
    所以这一行今天不改任何行为。为什么还写：业主补上 ui 这一格的那天，这一处自动开始
    生效；写 None 就是把那条线剪断。反过来硬编一个真去计数的 kind（借 "api" 的计数）
    才是自造口径，绝对不行。module 传 "ui" 是**真档位**
    （QUOTA_MODULES 含 ui），所以模块开关在硬拦截模式下真的拦得住复制——这条是本行的实际作用。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:element:create")
    assert ctx.db is not None
    await ensure_project_writable(ctx, payload.project_id)
    await quota_gate(ctx, payload.project_id, kind="ui", module="ui")
    e = await _element(ctx.db, payload.project_id, payload.element_id)
    assert_row_visible(e, ctx, what="元素不存在")
    # 回收站里的元素复制不出来。为什么不在「status != normal」处放行：回收站是
    # 「已经决定不要了」的暂存区，从那里复制一份出来等于用复制绕过恢复，
    # 而恢复那条路有重名检查（本文件 ui_element_restore）；绕过它就是把墓碑又立一遍。
    if e.status != "normal":
        raise ApiError("not_found", "元素不存在（在回收站）", 404, {"element_id": e.id})
    name = (payload.name or e.name + " - 副本").strip()
    if not name:
        # 「源名 - 副本」被用户改成纯空白 = 他确实改过名，只是改成了一串看不见东西的字。
        # 让它落库会得到一列画不出名字的资产；也不能静默退回默认名（那是替用户改口）。
        raise ApiError("validation_failed", "副本名称不能为空白", 422, {"name": payload.name})
    # 目标模块**先验存在再验名字**：判据照 resource_pool_create 的顺序口径（两道都该撞时
    # 先答「这个地方能不能长」，别让 409 把用户支去改一个改了也没用的名字）。
    # 三态（见 schemas.UiElementCopyIn）：module_set=False 跟随源；True + 给了 id 落到该模块
    # （要验存在）；True + null 落未分类（不需要验，None 就是它的落点）。
    if payload.module_set:
        module_id = payload.module_id
        if module_id is not None:
            await _ui_module(ctx.db, payload.project_id, module_id)
    else:
        module_id = e.module_id
    await _name_dup(ctx.db, payload.project_id, name)
    cp = UiElement(
        project_id=payload.project_id, module_id=module_id, name=name,
        locator_type=e.locator_type, locator=e.locator, comment=e.comment,
        # 谁复制谁负责，与新建的默认责任人同口径（不抄源的 owner_id：源可能属于一个
        # 已经把这条元素交给别人维护的人，副本是这次动作产出的新资产）。
        owner_id=ctx.user_id, updated_by=ctx.user_id,
        # 可见性随源而不是默认 True：私有元素复制出一份公开的 = 顺手摊给全项目。
        project_public=e.project_public,
        status="normal",
        # 0 = 从未排过序：列表 ORDER BY（sort_key）把副本排到最后，不插进用户手工排好的序列
        sort=0,
    )
    ctx.db.add(cp)
    await ctx.db.commit()
    return _el_out(cp, used_by=0)


@service(
    perm="ui:element:update", effect="write", name="ui_element_sort",
    description="列表拖拽排序（ids 的先后即这些行在列表里的新顺序；只含本次可见的行）",
    http={"method": "POST", "path": "/ui-elements/sort", "tags": ["ui"], "status": 200},
)
async def ui_element_sort(payload: ReorderIn, ctx) -> ReorderOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:element:update")
    assert ctx.db is not None
    updated = await reorder_subset(
        ctx.db, UiElement,
        (UiElement.project_id == payload.project_id,
         visible_clause(UiElement, ctx),
         UiElement.status == "normal"),
        payload.ids)
    return ReorderOut(updated=updated)


@service(
    perm="ui:element:delete", effect="destructive", name="ui_element_delete",
    description="把元素放入回收站（软删；被未回收 UI 用例引用 → 409 referenced_by_case + 用例清单，R106）",
    http={"method": "POST", "path": "/ui-elements/{element_id}/delete", "tags": ["ui"]},
    resident=False,
)
async def ui_element_delete(payload: schemas.UiElementGetIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:element:delete")
    assert ctx.db is not None
    e = await _element(ctx.db, payload.project_id, payload.element_id)
    assert_row_visible(e, ctx, what="元素不存在")
    if e.status != "normal":
        raise ApiError("not_found", "元素不存在", 404, {"element_id": e.id})
    # 与场景删除的差别：场景删了只是收不起来，元素删了**引用它的用例会在执行期炸**
    # （steps 里只剩一个指不到东西的 element_id），所以这里必须硬拦而不是提示（R106）。
    await _guard_delete(ctx.db, ctx, payload.project_id, e, action="回收后引用它的用例会跑不起来")
    e.status = STATUS_RECYCLED
    # 回收这次写操作也要落 updated_by：§11.4.18 回收站的「删除人」读的就是这一列。
    # 不落库的话列上挂着的是**上一个编辑人**——B 改过、A 删的，列会说「B 删的」，
    # 而这条软删恰恰是 A 按的钮（「删除时间」靠 updated_at 的 onupdate 自动跟上了，
    # 操作者不跟就是半对半错，比全错更难查）。
    e.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="ui:element:update", effect="write", name="ui_element_restore",
    description="从回收站恢复元素（同名已被别人占走 → 409 name_exists，不静默改名）",
    http={"method": "POST", "path": "/ui-elements/{element_id}/restore", "tags": ["ui"]},
    resident=False,
)
async def ui_element_restore(payload: schemas.UiElementGetIn, ctx) -> schemas.UiElementOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:element:update")
    assert ctx.db is not None
    e = await _element(ctx.db, payload.project_id, payload.element_id)
    assert_row_visible(e, ctx, what="元素不存在")
    if e.status != STATUS_RECYCLED:
        raise ApiError("not_found", "元素不在回收站", 404, {"element_id": e.id})
    # 墓碑期间可能有人建了同名元素（墓碑占名的另一侧：墓碑让新建撞名，这里让恢复撞名）。
    # 静默改名会让引用清单和用户的记忆分叉，所以给 409 让人自己处理。
    stmt = select(UiElement).where(UiElement.project_id == payload.project_id,
                                   UiElement.name == e.name, UiElement.id != e.id,
                                   UiElement.status == "normal")
    if (await ctx.db.execute(stmt)).scalars().first() is not None:
        raise ApiError("conflict", "回收期间这个名字已经被另一个元素占用：先处理它再恢复", 409,
                       {"name": e.name, "name_exists": True})
    e.status = "normal"
    await ctx.db.commit()
    return _el_out(e)


@service(
    perm="ui:element:delete", effect="destructive", name="ui_element_purge",
    description="彻底删除回收站中的元素（物理删除；被引用同样硬拦；须逐字确认元素名）",
    http={"method": "POST", "path": "/ui-elements/{element_id}/purge", "tags": ["ui"]},
    tool=False, resident=False,
)
async def ui_element_purge(payload: schemas.UiElementPurgeIn, ctx) -> BaseModel:
    """回收站出口（R53：只有软删过的东西能到这里，且必须逐字确认名称）。

    **与 scenario_purge 的有意分歧**：场景 purge 只校验「在回收站 + 输名」，元素 purge
    多一道引用硬拦。理由在文件头第 3 条——物理删掉一个被引用的元素，用例里那个
    `element_id` 永久指不到东西（软删还能靠恢复补救，物理删不行），
    而用例作者只会看到执行期一句「元素不存在」。输名确认挡不住这种损坏：
    名字打对了照样把 20 条用例一起毁掉。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:element:delete")
    assert ctx.db is not None
    e = await _element(ctx.db, payload.project_id, payload.element_id)
    assert_row_visible(e, ctx, what="元素不存在")
    if e.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "只能彻底删除回收站里的元素：请先放入回收站", 409,
                       {"element_id": e.id})
    if payload.confirm_name != e.name:
        raise ApiError("name_mismatch", "确认名称与元素名不一致，未删除", 409, {"element_id": e.id})
    await _guard_delete(ctx.db, ctx, payload.project_id, e, action="彻底删除后引用它的用例永久损坏")
    await ctx.db.delete(e)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="ui:case:read", effect="read", name="ui_element_refs",
    description="批量查引用这些元素的未回收 UI 用例（供删除保护内部调用；"
                "无 ui:case:read 时数量照报、明细隐瞒）",
    http=None, tool=False, resident=False,
)
async def ui_element_refs(payload: schemas.UiElementRefsIn, ctx) -> schemas.UiElementRefsOut:
    """删除保护的引用查询。照 `scenario_case_refs`（services.py:411-435）的三点分歧：

    ① 批量入参——一次删多个元素时逐个问是 N+1 次全用例扫；
    ② **不因缺 `ui:case:read` 而 403**——拦不拦由**数据**决定，不由查看引用所需的权限
       决定，否则一个没有用例权限的人反而能绕开保护直接删；
    ③ 无权限时 `details_hidden=True` 且明细为空——「查不到是谁」要说出口，
       不能退化成「没人引用」这种会让人误删的假安慰。
    """
    await ensure_project_access(ctx, payload.project_id)  # 只查归属，不 require ui:case:read
    assert ctx.db is not None
    found = await _scan_element_refs(ctx.db, payload.project_id, set(payload.element_ids))
    may_see = match_perm(ctx.perms, "ui:case:read")
    groups = [schemas.UiElementRefGroup(element_id=eid, count=len(items),
                                        items=items if may_see else [])
              for eid, items in sorted(found.items()) if items]
    return schemas.UiElementRefsOut(groups=groups,
                                    details_hidden=bool(not may_see and any(g.count for g in groups)))


# ═══════════════════════════ P0-1：元素库导入导出（D677 同款，镜像 D679）═══════════════════════════
# 设计判断整体照 case_services 的 ui_case_export / _import_plan / import_preview / import_commit：
# 同一套围栏（project + visible + 非回收）、同一套两段式（预览只读摊开 → 提交才落库）、
# 同一套撞名自动加后缀。差异只在元素没有派生值（steps/validation/element_ids），
# 所以预览项没有 invalid/issues 那对键——元素文件不存在「不合法」的逐条判定。

# 与 D679 共用的后缀词族。不在这里 import case_services（域内正向 import 虽合法，但让
# 元素导入依赖用例模块没有必要的耦合）；两处各自声明同一字面量，由测试钉住同值。
_ELEMENT_IMPORT_SUFFIX = " (导入)"
_ELEMENT_IMPORT_SUFFIX_LABEL = _ELEMENT_IMPORT_SUFFIX.strip()


def _suffixed_element(base: str, suffix: str) -> str:
    """撞名让位：截到长度上限再拼后缀。与 case_services._suffixed 同一条裁量（200 上限）。"""
    if len(base) + len(suffix) <= 200:
        return base + suffix
    return base[: 200 - len(suffix)].rstrip() + suffix


def _ui_element_entry(e: UiElement) -> dict[str, Any]:
    """一条元素 → 只读快照。字段全是 ui_element 上真实存在的列（名与 UiElementCreateIn 对齐）；
    多出的 `element_id` 是溯源，不是第二套配置。
    """
    return {
        "element_id": e.id,
        "name": e.name,
        "locator_type": e.locator_type,
        "locator": e.locator,
        "comment": e.comment,
        "module_id": e.module_id,
        "project_public": e.project_public,
    }


@service(
    perm="ui:element:read", effect="read", name="ui_element_export",
    description="P0-1：导出 UI 元素（勾选/全量 → 快照 JSON；围栏 = 项目 + 可见 + 非回收；"
                "读类动作，函数体零写库零外呼；可用 /ui-element-import-preview → "
                "/ui-element-import-commit 回灌成新元素）",
    http={"method": "POST", "path": "/ui-element-export", "tags": ["ui"], "status": 200},
    tool=False,
)
async def ui_element_export(payload: schemas.UiElementExportIn, ctx) -> schemas.UiElementExportOut:
    """围栏三件套逐字照 `ui_case_export`（它自己照 `scenario_export`）。

    围栏 = project_id + visible_clause + 非回收：别人私有的元素在这一步就被 SQL 挡掉，
    泄不进 rows，也就泄不进一份被带出平台的文件。
    为什么 perm 以 `:read` 结尾却走 POST：GET 把 list 字段投影成 query 参数会永远 422
    （case_services.ui_case_references 记着这条实测坑），而导出要能装下一批勾选 id。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:element:read")
    assert ctx.db is not None
    stmt = select(UiElement).where(UiElement.project_id == payload.project_id,
                                visible_clause(UiElement, ctx),
                                UiElement.status != "recycled")
    if payload.element_ids is not None:
        if len(set(payload.element_ids)) != len(payload.element_ids):
            raise ApiError("validation_failed", "element_ids 含重复 id", 422)
        stmt = stmt.where(UiElement.id.in_(payload.element_ids))
    rows = (await ctx.db.execute(stmt.order_by(UiElement.id))).scalars().all()
    if payload.element_ids is not None:
        # 整批 404 fail-fast，不是「跳过 + 报告」：勾了 3 条只回来 2 条还回 200，
        # 会把半份备份当成全份带走（ui_case_export / api_export 的同一裁定）。
        missing = sorted(set(payload.element_ids) - {r.id for r in rows})
        if missing:
            raise ApiError("not_found", "元素不存在、已回收或不可见：" + ", ".join(missing), 404,
                           {"element_ids": missing})
    entries = [_ui_element_entry(r) for r in rows]
    notes: list[str] = []
    if entries:
        notes.append("本导出是元素快照：可在元素库列表用「导入」回灌成本项目的新元素"
                     "（id 会重新生成；module 在目标项目不存在时清空；跨项目导入时用例里的"
                     " element_id 指向的是源项目元素，到别的项目天然对不到，需重新指认）")
    return schemas.UiElementExportOut(elements=entries, exported=len(entries), notes=notes)


async def _element_import_plan(ctx, payload: schemas.UiElementImportIn) -> dict[str, Any]:
    """预览与提交**共用**的判定段：纯读，零 add/flush/commit。

    判定只有两类（与 ui_case 的 `_import_plan` 相比少了「文件自身不合法」那一类——
    元素没有命令序列可校验，定位器词表在入口 _LOCATOR_PATTERN 就挡了）：
    ① 撞名 → 提交时自动加「 (导入)」后缀改名（不覆盖、不合并，逐条点名）；
    ② 归属指针（模块）在本项目不存在 → `module_cleared`，提交时清空并点名。
    """
    assert ctx.db is not None
    module_ids = set((await ctx.db.execute(select(UiModule.id).where(
        UiModule.project_id == payload.project_id,
        UiModule.status == "normal"))).scalars().all())
    # 整批落点（可选）：换了落点**再**进存在性判定。三态与 ui_case_import 逐字同一条。
    mod_override = payload.module_set or payload.module_id is not None
    rows_in = list(payload.elements)
    if mod_override:
        rows_in = [e.model_copy(update={"module_id": payload.module_id}) for e in rows_in]
    # 撞名集合含回收站墓碑：uq_ui_element_project_name 不含 status，墓碑照样占位。
    existing = (await ctx.db.execute(select(UiElement.name, UiElement.status).where(
        UiElement.project_id == payload.project_id))).all()
    existing_status = dict(existing)
    taken = set(existing_status)
    items: list[schemas.UiElementImportPreviewItem] = []
    batch_names: set[str] = set()
    for i, e in enumerate(rows_in):
        # 撞名 → 最终名。**自动改名而不是整批失败**（与 ui_case_import 同路）：导入文件的
        # 常见来源就是「把同一份文件再灌一次」，重名是这条路的常态。
        final = e.name
        if final in taken or final in batch_names:
            n = 1
            while final in taken or final in batch_names:
                final = _suffixed_element(e.name, _ELEMENT_IMPORT_SUFFIX
                                  if n == 1 else _ELEMENT_IMPORT_SUFFIX + " " + str(n))
                n += 1
        batch_names.add(final)
        items.append(schemas.UiElementImportPreviewItem(
            index=i, name=e.name, target_name=final,
            exists=e.name in existing_status,
            exists_recycled=existing_status.get(e.name) == STATUS_RECYCLED,
            module_cleared=e.module_id is not None and e.module_id not in module_ids,
        ))
    return {"items": items, "rows_in": rows_in,
            "new_count": sum(1 for it in items if not it.exists),
            "conflict_count": sum(1 for it in items if it.exists)}


@service(
    perm="ui:element:create", effect="read", name="ui_element_import_preview",
    description="P0-1：元素导入向导第一步（只读）——把本平台导出的 JSON 摊开逐条判定："
                "会不会改名、模块会不会被清空；函数体零写库（POST 只承载文件），故 effect=read",
    http={"method": "POST", "path": "/ui-element-import-preview", "tags": ["ui"], "status": 200},
    tool=False, resident=False,
)
async def ui_element_import_preview(payload: schemas.UiElementImportIn,
                                 ctx) -> schemas.UiElementImportPreviewOut:
    """预览不抛 422：**不合法也是要在点「导入」之前读到的事实**（与 ui_case 同口径）。
    权限走 `ui:element:create` 而不是 `:read`（G01 口径，与 ui_case_import_preview 同）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:element:create")
    plan = await _element_import_plan(ctx, payload)
    items = plan["items"]
    notes: list[str] = []
    if plan["conflict_count"]:
        notes.append(str(plan["conflict_count"]) + " 条与项目内现有元素同名（回收站里的同名行"
                     "同样占位），提交时自动加「" + _ELEMENT_IMPORT_SUFFIX_LABEL + "」后缀改名，"
                     "不覆盖、不合并（明细见 items[].target_name）")
    cleared = [it for it in items if it.module_cleared]
    if cleared:
        notes.append(str(len(cleared)) + " 条引用的模块在本项目不存在，提交时会被清空"
                     "（落到未分类；明细见 items[].module_cleared）")
    notes.append("导入总会生成新的元素 id：这是新增资产，不是恢复旧 id 的备份")
    return schemas.UiElementImportPreviewOut(new_count=plan["new_count"],
                                           conflict_count=plan["conflict_count"],
                                           items=items, notes=notes)


@service(
    perm="ui:element:create", effect="write", name="ui_element_import_commit",
    description="P0-1：元素导入向导第二步——整批一事务落库；撞名自动加后缀、模块不在本项目"
                "则清空，回包逐项点名",
    http={"method": "POST", "path": "/ui-element-import-commit", "tags": ["ui"], "status": 201},
    tool=False, resident=False,
)
async def ui_element_import_commit(payload: schemas.UiElementImportIn,
                                 ctx) -> schemas.UiElementImportCommitOut:
    """写点只有这一个，且只有一次 commit（与 ui_case_import_commit 同构）。

    元素导入没有「文件自身不合法」的整批拒绝分支：定位器词表在入口 _LOCATOR_PATTERN
    就挡了（那是 422 不是逐条判定），所以这里不需要 _import_reject 那一步。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:element:create")
    assert ctx.db is not None
    plan = await _element_import_plan(ctx, payload)
    # 归档门 + 配额门（G10 / G25）。位置在落新行之前，照 ui_case_import_commit。
    await ensure_project_writable(ctx, payload.project_id)
    await quota_gate(ctx, payload.project_id, kind="ui", module="ui", adding=len(plan["rows_in"]))
    created: list[UiElement] = []
    renamed: list[dict[str, str]] = []
    cleared_modules: list[str] = []
    for it, e in zip(plan["items"], plan["rows_in"], strict=True):
        if it.module_cleared:
            cleared_modules.append(it.target_name)
        if it.target_name != e.name:
            renamed.append({"from": e.name, "to": it.target_name})
        el = UiElement(project_id=payload.project_id,
                   module_id=None if it.module_cleared else e.module_id,
                   name=it.target_name, locator_type=e.locator_type, locator=e.locator,
                   comment=e.comment, owner_id=ctx.user_id,
                   project_public=e.project_public, updated_by=ctx.user_id, sort=0)
        ctx.db.add(el)
        created.append(el)
    await ctx.db.commit()  # 唯一的 commit 点
    notes: list[str] = []
    if renamed:
        notes.append(str(len(renamed)) + " 条与现有元素重名，已自动改名（明细见 renamed）")
    if cleared_modules:
        notes.append(str(len(cleared_modules)) + " 条引用的模块在本项目不存在，已落到未分类"
                     "（明细见 cleared_modules）")
    return schemas.UiElementImportCommitOut(
        imported=len(created), element_ids=[el.id for el in created],
        names=[it.target_name for it in plan["items"]],
        renamed=renamed, cleared_modules=cleared_modules, notes=notes)
