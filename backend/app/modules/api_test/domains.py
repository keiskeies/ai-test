"""接口模块链解析：环境「域名设置」按模块就近匹配时，需要从接口所属模块一路走到根。

单独一个文件而不是塞进 services.py：api_debug（services）与 api_case_resolve
（case_services）都要用，任何一边 import 另一边都会形成不必要的耦合。
"""
from __future__ import annotations

from app.modules.api_test.models import ApiModule

# 模块树是无限级的，但环与超深数据（外力写坏）不能让一次调试挂死：64 层足够。
MAX_DEPTH = 64


async def module_chain(db, project_id: str, module_id: str | None) -> list[str]:
    """叶子 → 根的模块 id 列表；模块不存在/不属于本项目/成环时提前收束。

    收束而不是报错：域名只是「地址前缀」，模块数据坏了不该让调试直接 422；
    取到的前缀越少，越会回落到默认域名，这正是可解释的降级。
    """
    if not module_id:
        return []
    chain: list[str] = []
    seen: set[str] = set()
    cur: str | None = module_id
    while cur and cur not in seen and len(chain) < MAX_DEPTH:
        seen.add(cur)
        row = await db.get(ApiModule, cur)
        if row is None or row.project_id != project_id:
            break
        chain.append(str(row.id))
        cur = row.parent_id
    return chain


__all__ = ["MAX_DEPTH", "module_chain"]
