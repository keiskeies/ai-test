"""列表拖拽排序的公共实现（2026-12-11，铺到各列表页）。

口径（与 testplan.services.plan_link_sort 的「整批覆盖」不同，这里是**可见子集**）：

- 前端把当前看到的行 id 按新顺序传上来，只要求覆盖「它看得见的那些行」，
  不要求覆盖项目内全部行——列表带筛选/分页时，要求全覆盖等于把把手藏起来；
- 服务层把这些 id 放回它们在完整有序列表里占用的**位置槽位**，其余行的相对
  顺序一根毫毛不动，再把整个作用域重编号为 1..N；
- 从未排过的行 `sort = 0`，列表 ORDER BY 用 `sort_key` 把它排到最后
  （新行落末尾），排过的行从 1 起、按用户拖出来的先后。

为什么重编号整个作用域而不是只给传上来的行赋值：只给子集赋值会让子集与
未列出的行撞同一个序号（0 或重复值），列表 ORDER BY 的兜底键一变，序就漂了。
全量重编号一次 commit，代价是作用域行数条 UPDATE——列表级的数据量（几百到几千）
可以接受，换来的是「序只有一个真相」。
"""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from pydantic import BaseModel, Field
from sqlalchemy import case, select

from app.core.errors import ApiError


class ReorderIn(BaseModel):
    """拖拽排序入参：`ids` 的先后即这些行在列表里的新相对顺序。

    `ids` 只含本次可见的行（前端按当前页/筛选传）；重复 id 由服务层 422。
    """

    project_id: str
    ids: list[str] = Field(min_length=1, max_length=500)


class ReorderOut(BaseModel):
    """排序回执：`updated` = 本次重编号的行数（含未在 ids 里、被保序带着走的行）。"""

    updated: int


def sort_key(model: Any, field: str = "sort") -> tuple:
    """列表 ORDER BY 的共用前缀：`sort = 0`（从未排过）排最后，再按 sort 升序。

    返回元组供 `stmt.order_by(*sort_key(Model), ...)` 展开。各页原来的兜底键
    （id / created_at desc / 名称）接在它后面，所以「全都没排过」时列表原样不变。
    """
    col = getattr(model, field)
    return (case((col == 0, 1), else_=0), col)


async def reorder_subset(
    db: Any, model: Any, scope_where: Sequence[Any], ids: list[str],
    *, field: str = "sort",
) -> int:
    """把 `ids` 按给定先后放回作用域内的位置槽位，整体重编号为 1..N。

    - 作用域 = `scope_where`（调用方给：项目 + 未回收 + 可见性），这里不猜；
    - 重复 id → 422 validation_failed（不静默去重：去重会把「拖了两次」演成成功）；
    - 有 id 不在作用域 → 404 not_found 并点名（不回 422 冒充参数格式问题）；
    - 一次 commit；任何校验失败都在写之前抛，库里零半成品。
    """
    uniq = list(dict.fromkeys(ids))
    if len(uniq) != len(ids):
        dup = sorted({x for x in ids if ids.count(x) > 1})
        raise ApiError("validation_failed", "排序列表里有重复 id", 422, {"duplicated": dup})

    rows = (await db.execute(
        select(model).where(*scope_where).order_by(*sort_key(model, field), model.id)
    )).scalars().all()
    by_id = {r.id: r for r in rows}
    missing = [x for x in ids if x not in by_id]
    if missing:
        raise ApiError("not_found", "要排序的行不在当前项目里（或已回收/不可见）", 404,
                       {"ids": missing})

    order = [r.id for r in rows]
    wanted = set(ids)
    slots = [i for i, rid in enumerate(order) if rid in wanted]
    if len(slots) != len(ids):
        # 理论上到不了这里（missing 已查过）；留着是为了「槽位与 id 一一对应」这条不变量
        raise ApiError("incomplete_sort", "排序名单与可排位置对不上", 422,
                       {"expected": len(slots), "given": len(ids)})
    for slot, rid in zip(slots, ids, strict=True):
        order[slot] = rid
    for idx, rid in enumerate(order, start=1):
        setattr(by_id[rid], field, idx)
    await db.commit()
    return len(order)
