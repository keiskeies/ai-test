"""run 终态 → 功能用例状态回填的桥（D292）。

worker 不 import 功能用例模块（import-linter 契约：执行域不认识业务域），
只用 core 的注册表按服务名取 handler。作用有三：

1. `run_record.plan_id` 为 NULL（这条 run 没盖计划）→ 不是计划执行，直接返回；
2. 计划没开 `automatic_status_update` → 服务内部直接返回，不写任何行；
3. 开了开关且功能用例有自动化关联 → 由 functional 服务按统一口径写 case_status。

失败绝不影响 run 本身的终态：回填是下游副作用，不能把一次已跑完的压测/接口用例
倒回 error。异常吞掉并留日志，与同族 last_run_* 回写的纪律一致。
"""

from __future__ import annotations

import logging
from collections.abc import Mapping
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from app.core.registry import REGISTRY
from app.core.service import ServiceCtx

logger = logging.getLogger(__name__)

SYNC_SERVICE = "functional_case_automation_status_sync"


async def sync_automation_case_status(
    db: AsyncSession, *, run: Any, status: str, actor: Mapping | None = None
) -> None:
    spec = REGISTRY.get(SYNC_SERVICE)
    if spec is None:
        return
    subject_type = str(run.subject_type)
    if subject_type not in ("api_case", "scenario", "ui_case", "adb_case"):
        return
    try:
        a = dict(actor or {})
        payload = spec.model.model_validate({
            "project_id": run.project_id,
            "run_id": run.id,
            "subject_type": subject_type,
            "subject_id": run.subject_id,
            "status": status,
        })
        # 身份如实转达（D371）：is_system_admin/user_name 丢了 ⇒ 非成员系统管理员触发的 run
        # 在 handler 的 ensure_project_access 里被当外人抛 403，再被下面的 except 吞成日志，
        # 整段回填静默不发生（run 绿、功能用例一动不动）。
        # entry 固定 schedule：回填是机器动作，审计行的入口标注不跟随触发人。
        # perms 只塞本服务自己那位：非成员管理员走 ensure_project_access 的快路径不覆写它，
        # 而成员会被 resolver 的真实权限集覆写 ⇒ 自授位对成员构不成提权。
        ctx = ServiceCtx(
            entry="schedule",
            user_id=str(a.get("user_id") or ""),
            db=db,
            user_name=str(a.get("user_name") or ""),
            is_system_admin=bool(a.get("is_system_admin")),
            perms={spec.perm},
        )
        await spec.handler(payload, ctx)
    except Exception:  # noqa: BLE001 下游副作用不许拖垮执行结论
        logger.warning("自动更新功能用例状态失败：run=%s status=%s", run.id, status, exc_info=True)
