"""审计：写入（同事务落 audit_log，唯一写入口）+ 查询（@service，T16）。

写入不设权限位（由调用方的写入口触发），查询只给系统管理员——见 audit_list 的门。
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, Field
from sqlalchemy import String, cast, select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.sql import column, table

from app.core.errors import Page, paginate_desc
from app.core.service import ensure_project_access, service
from app.modules.audit.models import AuditLog


async def record(
    db: AsyncSession,
    *,
    user_id: str | None,
    entry: str,
    action: str,
    target: str | None = None,
    ok: bool = True,
    diff: dict[str, Any] | None = None,
    ip: str | None = None,
) -> AuditLog:
    row = AuditLog(ts=datetime.now(UTC), user_id=user_id, entry=entry, action=action,
                   target=target, ok=ok, diff=diff, ip=ip)
    db.add(row)
    return row


# —————————————————————————— 查询面（T16） ——————————————————————————
# 契约 1：audit 不 import iam → user_name 用表名 join（与 execution 同手法）。
_APP_USER = table("app_user", column("id"), column("name"))


class AuditListIn(BaseModel):
    project_id: str | None = None
    entry: str | None = Field(default=None, pattern="^(http|agent|schedule)$")
    action: str | None = Field(default=None, max_length=128)
    user_id: str | None = None
    ok: bool | None = None
    cursor: str | None = None
    size: int = Field(default=20, ge=1, le=200)


class AuditOut(BaseModel):
    id: str
    ts: str | None = None
    user_id: str | None = None
    user_name: str | None = None
    entry: str
    action: str
    target: str | None = None
    ok: bool
    diff: dict[str, Any] | None = None


@service(
    perm="system:audit:read", effect="read", name="audit_list",
    description="查询审计日志（入口 http/agent/schedule + 动作 + 成败筛选；最新在前）",
    http={"method": "GET", "path": "/audit", "tags": ["system"]},
    resident=False,
)
async def audit_list(payload: AuditListIn, ctx) -> BaseModel:
    """审计只读口：业主在此核查人与 Pilot 各自做了什么（§11.4.27、§11.4.37）。"""
    if payload.project_id:
        await ensure_project_access(ctx, payload.project_id)
    ctx.require("system:audit:read")
    assert ctx.db is not None
    stmt = (
        select(AuditLog, _APP_USER.c.name)
        .outerjoin(_APP_USER, AuditLog.user_id == cast(_APP_USER.c.id, String(36)))
    )
    if payload.project_id:
        # target 就是 project_id（写入口统一以项目为对象落审计，见 core.service._http_audit）
        stmt = stmt.where(AuditLog.target == payload.project_id)
    if payload.entry:
        stmt = stmt.where(AuditLog.entry == payload.entry)
    if payload.action:
        stmt = stmt.where(AuditLog.action == payload.action)
    if payload.user_id:
        stmt = stmt.where(AuditLog.user_id == payload.user_id)
    if payload.ok is not None:
        stmt = stmt.where(AuditLog.ok.is_(payload.ok))
    # 最新在前；ts 是秒级 DATETIME，同秒并列用 id 兜底保证翻页不重不漏（同 run_record 契约）
    stmt = stmt.order_by(AuditLog.ts.desc(), AuditLog.id.desc())
    page = await paginate_desc(
        ctx.db, stmt, key_cols=[AuditLog.ts, AuditLog.id],
        row_key=lambda row: [row[0].ts.isoformat(), row[0].id],
        decode_key=lambda parts: [datetime.fromisoformat(str(parts[0])), str(parts[1])],
        cursor=payload.cursor, size=payload.size,
    )
    return Page(items=[AuditOut(
        id=a.id, ts=a.ts.isoformat() if a.ts else None, user_id=a.user_id, user_name=n,
        entry=a.entry, action=a.action, target=a.target, ok=a.ok, diff=a.diff
    ) for a, n in page.items], next_cursor=page.next_cursor)