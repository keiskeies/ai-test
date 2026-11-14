"""Agent REST/SSE API（§12.3）。

产品决策（ledger R18）：会话与消息仅要求项目成员（不另设权限位）——
Agent 的写能力完全由工具门把守，READONLY 成员只能触发只读工具（§9.4 可见性过滤）。
"""
from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, Field
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.errors import ApiError
from app.core.service import ServiceCtx, resolve_project_perms
from app.core.sse import sse_response
from app.modules.agent import store, tasks
from app.modules.agent.deps import get_agent_ctx
from app.modules.agent.models import AgentRun, AgentSession

router = APIRouter(tags=["agent"])


class SessionIn(BaseModel):
    project_id: str
    model_id: str | None = None
    thinking: Literal["off", "low", "medium", "high"] = "medium"
    mode: Literal["PLAN", "ASK", "FULL"] = "ASK"


class MessageIn(BaseModel):
    content: str = Field(min_length=1, max_length=20000)


class InterruptIn(BaseModel):
    run_id: str


def _sess_out(s: AgentSession) -> dict:
    return {"id": s.id, "project_id": s.project_id, "user_id": s.user_id, "title": s.title,
            "mode": s.mode, "model_id": s.model_id, "thinking": s.thinking,
            "status": s.status, "created_at": s.created_at.isoformat() if s.created_at else None}


async def _load_session(db: AsyncSession, ctx: ServiceCtx, session_id: str) -> AgentSession:
    """不存在与无权限同响应（403 forbidden，不泄露存在性）。"""
    s = await _fetch(db, session_id)
    if s is None or not await _visible(ctx, s.project_id):
        raise ApiError("forbidden", "无此项目权限", 403)
    return s


async def _fetch(db: AsyncSession, session_id: str) -> AgentSession | None:
    from sqlalchemy import select

    return (await db.execute(select(AgentSession).where(AgentSession.id == session_id))).scalar_one_or_none()


async def _visible(ctx: ServiceCtx, project_id: str) -> bool:
    perms = await resolve_project_perms(ctx.db, ctx.user_id, ctx.is_system_admin, project_id)
    return perms is not None


@router.get("/agent/tools")
async def list_agent_tools(project_id: str = Query(...), ctx: ServiceCtx = Depends(get_agent_ctx)) -> dict:
    """工具元数据（§12.3 试验台）：与 Agent 可见性同一过滤器，READONLY 成员不见写工具。"""
    from app.core.registry import REGISTRY

    perms = await resolve_project_perms(ctx.db, ctx.user_id, ctx.is_system_admin, project_id)
    if perms is None:
        raise ApiError("forbidden", "无此项目权限", 403)
    items = [{"name": t.name, "description": t.description, "effect": t.effect, "perm": t.perm}
             for t in REGISTRY.list_tools(perms)]
    return {"items": items}


@router.post("/agent/sessions", status_code=201)
async def create_session(body: SessionIn, ctx: ServiceCtx = Depends(get_agent_ctx)) -> dict:
    from sqlalchemy import select

    from app.modules.model_cfg.models import ModelConfig

    model_id = body.model_id
    if model_id is None:
        cfg = (await ctx.db.execute(
            select(ModelConfig).where(ModelConfig.model_type == "CHAT",
                                       ModelConfig.is_default.is_(True), ModelConfig.enabled.is_(True))
        )).scalar_one_or_none()
        if cfg is None:
            raise ApiError("validation_failed", "尚未配置默认对话模型，请先在模型配置中心添加", 422)
        model_id = cfg.id
    s = AgentSession(project_id=body.project_id, user_id=ctx.user_id, model_id=model_id,
                     thinking=body.thinking, mode=body.mode)
    ctx.db.add(s)
    await ctx.db.commit()
    return _sess_out(s)


@router.post("/agent/sessions/{session_id}/messages", status_code=202)
async def post_message(session_id: str, body: MessageIn, ctx: ServiceCtx = Depends(get_agent_ctx)) -> dict:
    await _load_session(ctx.db, ctx, session_id)
    try:
        run_id = await tasks.accept_message(ctx.db, session_id, body.content)
    except tasks.Busy:
        raise ApiError("session_busy", "该会话有正在进行的任务，请等待完成或先中断", 409,
                       {"session_id": session_id}) from None
    return {"run_id": run_id}


@router.post("/agent/sessions/{session_id}/interrupt")
async def interrupt(session_id: str, body: InterruptIn, ctx: ServiceCtx = Depends(get_agent_ctx)) -> dict:
    from sqlalchemy import select

    sess = await _load_session(ctx.db, ctx, session_id)
    run = (await ctx.db.execute(
        select(AgentRun).where(AgentRun.id == body.run_id, AgentRun.session_id == session_id)
    )).scalar_one_or_none()
    if run is None:
        raise ApiError("not_found", "运行不存在", 404, {"run_id": body.run_id})
    if run.status in ("RUNNING", "WAIT_APPROVAL"):
        run.status = "CANCELLED"
        await ctx.db.commit()
        await store.append_event(ctx.db, sess.id, run.id, "ERROR", {"reason": "interrupted"})
        await store.append_event(ctx.db, sess.id, run.id, "RUN_END", {"status": "CANCELLED"})
        tasks.cancel_task(session_id)
    return {"ok": True, "run_id": run.id, "status": run.status}


@router.get("/agent/sessions/{session_id}/messages")
async def get_messages(session_id: str, cursor: int = Query(default=0, ge=0),
                       size: int = Query(default=200, ge=1, le=500),
                       ctx: ServiceCtx = Depends(get_agent_ctx)) -> dict:
    await _load_session(ctx.db, ctx, session_id)
    envs = await store.replay(ctx.db, session_id, cursor)
    items = envs[:size]
    nxt = str(items[-1]["seq"]) if len(envs) > size and items else None
    return {"items": items, "next_cursor": nxt}


async def build_agent_sse(db: AsyncSession, request: Request, session_id: str,
                          cursor: int | None) -> sse_response:  # noqa: F821
    return sse_response(request, "agent." + session_id,
                        lambda cur: store.replay(db, session_id, cur), cursor)


@router.get("/events/agent/{session_id}")
async def events(session_id: str, request: Request, cursor: int | None = Query(default=None),
                 ctx: ServiceCtx = Depends(get_agent_ctx)):
    await _load_session(ctx.db, ctx, session_id)
    return await build_agent_sse(ctx.db, request, session_id, cursor)
