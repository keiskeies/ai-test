"""对象变更时间线读面（D344 / 审计 A12 + B14，台账 §141）。

一条 `dynamic_perm` POST 端点：权限位随 `object_type` 在执行时定（缺陷
`defect:defect:read`、环境 `env:config:read`），项目成员能看、跨项目挡住，
不碰 `system:audit:read`。第一刀只接 defect / env 两类对象，不假装全仓覆盖。
"""
from __future__ import annotations

from sqlalchemy import select

from app.core.errors import ApiError, Page, paginate_page
from app.core.service import ServiceCtx, ensure_project_access, service
from app.shared.object_change import ObjectChange

from . import schemas

# object_type → 该对象的域读位（§141.5 第一刀只这两类）。
_TYPE_READ_PERM: dict[str, str] = {
    "defect": "defect:defect:read",
    "env": "env:config:read",
}


@service(
    perm="objectchange:change:read", effect="read", name="object_change_list",
    description="对象变更时间线（append-only 流水，按 seq 最新在前）",
    http={"method": "POST", "path": "/object-changes", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def object_change_list(payload: schemas.ObjectChangeListIn, ctx: ServiceCtx) -> Page:
    perm = _TYPE_READ_PERM.get(payload.object_type)
    if perm is None:
        # 认不出 object_type 就 400，不静默放行成「全类型可读」。
        raise ApiError("bad_request", "暂不支持的对象类型：" + payload.object_type, 400,
                       {"object_type": payload.object_type})
    await ensure_project_access(ctx, payload.project_id)
    ctx.require(perm)
    assert ctx.db is not None
    stmt = (
        select(ObjectChange)
        .where(
            ObjectChange.project_id == payload.project_id,
            ObjectChange.object_type == payload.object_type,
            ObjectChange.object_id == payload.object_id,
        )
        .order_by(ObjectChange.seq.desc())
    )
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    return Page(
        items=[
            schemas.ObjectChangeOut(
                id=r.id, seq=r.seq, action=r.action, entry=r.entry,
                actor_id=r.actor_id, ts=r.ts.isoformat() if r.ts else None,
                changes=r.changes,
            )
            for r in page.items
        ],
        next_cursor=None,
        total=page.total,
    )
