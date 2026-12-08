"""6.2（G25）配额/模块开关的创建入口门：跨模块调用的单一实现。

为什么放 shared 而不是直接 import iam：import-linter 契约 1（pyproject）把
`app.modules.iam` 与各领域模块声明为互相独立，`from app.modules.iam.quota_services…`
会把 lint-imports 直接改红。口径抄 defect/services.py:610 调 `org_cap_check` 的写法——
REGISTRY 派发，零 import iam。同形状的另一例是 shared/project_gate（归档只读门）。

**为什么要有这个文件**：`workspace_quota_check` 注册了却只有 iam 自己两处调用
（加成员 / 建项目），另外三格（api / performance / resource_pool）零调用点——
配额页能把接口数上限改成 3、接口照样能建到第 300 条。那就是计划 D10 说的假门：
一个能设、能显示、但不拦任何东西的控件。缺的那三格现已全部接线（api 2 处 = create +
import-commit，performance 1 个 helper 覆盖五个建入口，resource_pool 1 处 = create），
本文件是它们共用的唯一调用形态。各创建入口各写一段 REGISTRY 取 spec 的样板也是 D9
明令禁止的「散落 if」，所以样板收在这一个函数里，调用点只一行。

口径（与 iam/quota_services.check_quota 一致，本文件不复制判定逻辑）：
- **硬拦截（hard_enforce=True）**：超限 409 `quota_exceeded`、停用模块 409
  `module_disabled`，文案由 iam 那一份给出，这里不重写。
- **软模式（默认）**：创建照常成功，本函数不抛。软告警**不塞进每个创建响应**——
  那要在 ApiDefOut 这类共用出参上加一个只有创建路径算过的键（D333 为 `followed`
  拆出参模型时写的就是同一个理由），而且五个创建弹窗逐个接、漏一个就是谎。
  超限与否统一在配额页看（用量五格都在那里），改上限的人也只在那里改。
- 定位不到工作空间（项目没归档进任何空间）→ 放行：兼容期口径，同 check_quota。
"""
from __future__ import annotations

from app.core.registry import REGISTRY


async def quota_gate(ctx, project_id: str | None, *, kind: str,
                     module: str | None = None, adding: int = 1) -> None:
    """创建路径的一行式接法，位置钉在 `ensure_project_writable` 之后、落新行之前。

    顺序有讲究：先归档门再配额门。归档项目里根本不该长出资产，那笔新增既不该
    计数、也不该因为「顺便超限」而报成一个误导的原因（同 workspace_project_assign
    里「先判归属再判配额」的理由：409 的原因必须是真凶）。

    project_id 空 → 放行：那条服务不挂项目（公共用例库这类），配额按空间算，
    定位不到空间就无从核起——与 check_quota 的兼容期口径同一个方向。
    """
    if not project_id:
        return
    spec = REGISTRY.get("workspace_quota_check")
    assert spec is not None, "iam 的 workspace_quota_check 未注册（main._SERVICE_MODULES 漏了？）"
    await spec.handler(spec.model.model_validate({
        "target_project_id": project_id,
        "kind": kind,
        "adding": adding,
        "module": module,
    }), ctx)
