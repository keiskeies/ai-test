"""6.3（G10）归档只读门：项目 `archived` 轴的单一实现。

为什么放 shared 而不是 iam.project_lifecycle_services：import-linter 契约 1（pyproject）
把 `app.modules.iam` 与各领域模块声明为互相独立——六域创建服务 `from app.modules.iam…`
拿那道门会直接把 lint-imports 改红。同形状先例是 plan_refs / visibility：行为与文案住
shared，各调用点只一行 `await ensure_project_writable(ctx, payload.project_id)`，门不随域分叉。
project 行用表名反射读（personal_services.ASSET_TABLES 同款），零 import iam。

口径（业主裁定，Phase 6.3）：**归档 = 只读浏览可以，新增资产不行。**
- 这一列怎么翻（`project_update` PATCH /projects/{id}）不经这里——不然归档进去就再也出不来。
- 读路径零改动：归档项目的列表/详情/浏览一切照旧，门只拦「落新行」。
- 软删（deleted_at 非空）一并拦：回收站里的项目不该长出任何新资产，403 与 ensure_member
  的「无此项目权限」同码同文案——回收站之外，看不见的东西不存在（不泄露存在性口径不破）。
"""
from __future__ import annotations

from sqlalchemy import column, select, table

from app.core.errors import ApiError

_project = table("project", column("id"), column("archived"), column("deleted_at"))


async def ensure_project_writable(ctx, project_id: str | None) -> None:
    """创建路径的一行式接法，位置钉在 `ensure_project_access` 之后、落新行之前。

    - project_id 空 → 放行：那条服务不挂项目（公共用例库这类），不归本门管。
    - 查无此项目 → 放行：存在性门是调用方的（ensure_project_access / 自己的 404 语义），
      本函数只认生命周期轴，不替别人报错。
    """
    if not project_id:
        return
    assert ctx.db is not None
    row = (await ctx.db.execute(
        select(_project.c.archived, _project.c.deleted_at).where(_project.c.id == project_id)
    )).first()
    if row is None:
        return
    if row.deleted_at is not None:
        raise ApiError("forbidden", "无此项目权限", 403)
    if row.archived:
        raise ApiError("project_archived",
                       "项目已归档：只读浏览可以，新增资产不行。如需继续录入，"
                       "请先在「项目设置」解除归档", 403,
                       {"project_id": project_id, "archived": True})
