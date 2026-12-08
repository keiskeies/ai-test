"""1.5 功能用例脑图工作视图的读面（B2，计划卡 G16「列表/脑图切换」的后端半边）。

一个只读 `@service`：按模块树取用例骨架（含步骤），供 `MindWorkbench.tsx` 渲染。
刻意不做的事：

- **不出写面**。脑图里的「编辑入口」= 跳详情页（既有页面），就地保存步骤复用既有
  `functional-cases/{id}` PATCH（`steps`/`steps_set` 三态）。这里再开一条写路径就是
  第二份真相，r158 的写动词账也无端多一项。
- **不重算树**。模块嵌套/排序/脏数据孤儿兜底全部复用 `services._build_minder`——同包内
  私有件直借，先例是 `xmind_routes` 直接 import `_dump_steps/_load_steps`。两处各写
  一遍「父链断裂把孤儿补到根层」这种细节，迟早只修一处。

登记：leader 把 `app.modules.functional.mind_services` 加进 `main.py::_SERVICE_MODULES`
（漏登记的表现是 404，不是启动报错）。
"""
from __future__ import annotations

from typing import Any

from sqlalchemy import select

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.modules.functional import mind_schemas as schemas
from app.modules.functional.models import STATUS_NORMAL, FunctionalCase, FunctionalModule
from app.modules.functional.schemas import MinderNodeOut
from app.modules.functional.services import _build_minder, _load_steps


def _subtree_ids(rows: list[Any], root_id: str) -> set[str]:
    """模块子树的 id 集合（含根）。迭代 DFS，visited 兼作父链成环护栏。

    与 `xmind_routes._subtree_ids` 同法：那边受业主禁改清单约束，这里同形复刻一份；
    语义只有一条「children 表 + 栈」。
    """
    children: dict[str, list[str]] = {}
    for r in rows:
        if r.parent_id:
            children.setdefault(str(r.parent_id), []).append(str(r.id))
    out: set[str] = set()
    stack = [root_id]
    while stack:
        cur = stack.pop()
        if cur in out:
            continue
        out.add(cur)
        stack.extend(children.get(cur, []))
    return out


def _to_case(c, steps: list[dict]) -> schemas.MindCaseOut:
    """用例叶 → 带步骤骨架的叶。`c` 收 ORM 行或 MinderCaseOut 都行（只取四个标量列）。"""
    return schemas.MindCaseOut(id=c.id, num=c.num, name=c.name, priority=c.priority,
                               steps=steps, step_count=len(steps))


def _convert(n: MinderNodeOut, steps_by_case: dict[str, list[dict]]) -> schemas.MindNodeOut:
    """services 的 MinderNodeOut 树 → 带步骤的 MindNodeOut 树（同 id 同序，不重排）。"""
    return schemas.MindNodeOut(
        id=n.id, kind=n.kind, name=n.name, parent_id=n.parent_id, sort=n.sort,
        case_count=n.case_count,
        cases=[_to_case(c, steps_by_case.get(c.id, [])) for c in n.cases],
        children=[_convert(x, steps_by_case) for x in n.children])


def _count_modules(nodes: list[schemas.MindNodeOut]) -> int:
    return sum(1 + _count_modules(n.children) for n in nodes)


@service(
    perm="functional:case:read", effect="read", name="functional_mind_workbench_tree",
    description="脑图工作视图骨架（模块树 + 用例叶 + 步骤；回收站不进脑图；只读）",
    http={"method": "GET", "path": "/functional-mind/tree", "tags": ["functional"]},
    tool=False,
)
async def functional_mind_workbench_tree(payload: schemas.MindWorkbenchIn,
                                         ctx) -> schemas.MindWorkbenchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    modules = (await ctx.db.execute(select(FunctionalModule).where(
        FunctionalModule.project_id == payload.project_id,
        FunctionalModule.status == STATUS_NORMAL))).scalars().all()
    if payload.module_id:
        root = next((m for m in modules if m.id == payload.module_id), None)
        if root is None:
            # 「查一个不存在的模块」不能装成「这个模块下没有用例」——0 不是没有数据。
            raise ApiError("not_found", "模块不存在或已回收", 404,
                           {"module_id": payload.module_id})
        keep = _subtree_ids(list(modules), payload.module_id)
        modules = [m for m in modules if m.id in keep]
    cases = (await ctx.db.execute(select(FunctionalCase).where(
        FunctionalCase.project_id == payload.project_id,
        FunctionalCase.status == STATUS_NORMAL)
        .order_by(FunctionalCase.num))).scalars().all()
    by_module: dict[str, list[FunctionalCase]] = {}
    unfiled: list[FunctionalCase] = []
    # 与 functional_minder_tree 同一口径：正常用例的模块指向回收站/不存在（脏数据）时
    # 归「未分类」而不是隐藏；限定模块子树时，子树外的用例（含脏数据未归类）不进结果——
    # 它们本来就不属于这一棵子树。
    normal_ids = {m.id for m in modules}
    scope = payload.module_id is not None
    for c in cases:
        if c.module_id and c.module_id in normal_ids:
            by_module.setdefault(c.module_id, []).append(c)
        elif not scope:
            unfiled.append(c)
    steps_by_case = {c.id: _load_steps(c.steps) for c in cases}
    # 便签不参与工作视图（kind 只有 module）；树形/排序/孤儿兜底全走 _build_minder。
    nodes = [_convert(n, steps_by_case)
             for n in _build_minder(list(modules), [], by_module)]
    module_count = _count_modules(nodes)
    shown_cases = sum(len(v) for v in by_module.values()) + len(unfiled)
    return schemas.MindWorkbenchOut(
        project_id=payload.project_id,
        module_id=payload.module_id,
        nodes=nodes,
        unfiled_cases=[_to_case(c, steps_by_case.get(c.id, [])) for c in unfiled],
        module_count=module_count,
        # 单一真相口径：只算这次**画得出来**的用例（全项目 = 含未分类；子树 = 子树内），
        # 与 nodes/unfiled_cases 里的叶一一对应，前端不再聚合一遍。
        total_cases=shown_cases,
        # shown_cases 已含未归类叶；未归类还要在画面上多一个合成组节点，所以 +1。
        total_nodes=module_count + shown_cases + (1 if unfiled else 0),
    )
