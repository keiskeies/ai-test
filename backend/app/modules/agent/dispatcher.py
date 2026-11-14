"""工具分发器：Agent 入口的统一执行门（§9.2/§9.3）。

顺序：存在性 → 权限位（与不存在字节一致，不泄露）→ 模式门 → Pydantic 校验 → 执行 → 审计。
"""
from __future__ import annotations

from typing import Any, Literal

from pydantic import BaseModel, ValidationError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.registry import REGISTRY
from app.core.service import ServiceCtx
from app.modules.audit import services as audit

TOOL_DENIED = "工具不存在或无权限"


class ToolResult(BaseModel):
    ok: bool
    content: Any = None
    error: str | None = None
    ui: str | None = None
    produced: list[dict] = []


class NeedApproval(Exception):
    """ASK 模式命中写类工具且未获本会话授权 → runner 落 APPROVAL_REQ 挂起。"""

    def __init__(self, tool_call_id: str, tool_name: str, args: dict) -> None:
        self.tool_call_id = tool_call_id
        self.tool_name = tool_name
        self.args = args
        super().__init__(f"awaiting approval for {tool_name}")


class ToolDispatcher:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def call(
        self,
        tool_name: str,
        args: dict,
        ctx: ServiceCtx,
        *,
        mode: Literal["PLAN", "ASK", "FULL"],
        grants: set[str],
        tool_call_id: str | None = None,
    ) -> ToolResult:
        spec = REGISTRY.get(tool_name)
        if spec is None or not _has_perm(ctx, spec.perm):
            return await self._audit(ctx, tool_name, args, ToolResult(ok=False, error=TOOL_DENIED))
        # 模式门
        if mode == "PLAN" and spec.effect != "read":
            return await self._audit(ctx, tool_name, args, ToolResult(
                ok=False, error="当前为只读（PLAN）模式，写类工具被拒绝。请改用只读工具完成任务或提示用户切换模式。"))
        if mode == "ASK" and spec.effect in ("write", "destructive") and tool_name not in grants:
            raise NeedApproval(tool_call_id or "-", tool_name, args)
        # 参数校验（失败回注给模型自纠 → Review Focus 3）
        try:
            payload = spec.model.model_validate(args)
        except ValidationError as e:
            errs = "; ".join(" -> ".join(str(x) for x in err["loc"]) + ": " + err["msg"] for err in e.errors()[:8])
            return await self._audit(ctx, tool_name, args, ToolResult(ok=False, error="参数校验失败: " + errs))
        # 执行
        try:
            result = await spec.handler(payload, ctx)
        except Exception as exc:  # noqa: BLE001 —— 工具异常必须回注而非炸掉 run
            return await self._audit(ctx, tool_name, args, ToolResult(ok=False, error=f"{type(exc).__name__}: {exc}"))
        content = result.model_dump() if isinstance(result, BaseModel) else result
        produced: list[dict] = []
        ui = None
        if isinstance(content, dict):
            produced = content.get("produced") or []
            ui = content.get("ui")
        return await self._audit(ctx, tool_name, args, ToolResult(ok=True, content=content, ui=ui, produced=produced))

    async def _audit(self, ctx: ServiceCtx, tool_name: str, args: dict, res: ToolResult) -> ToolResult:
        diff: dict[str, Any] | None = None
        if not res.ok:
            diff = {"error": res.error}
        elif res.produced:
            diff = {"produced": res.produced}
        await audit.record(self.db, user_id=ctx.user_id, entry="agent", action=tool_name,
                           target=str(args.get("project_id") or ""), ok=res.ok, diff=diff)
        await self.db.commit()
        return res


def _has_perm(ctx: ServiceCtx, perm: str) -> bool:
    from app.core.permissions import match_perm

    return match_perm(ctx.perms, perm)
