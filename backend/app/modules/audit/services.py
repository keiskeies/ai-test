"""审计写入：同事务落 audit_log（唯一写入口）。"""
from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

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
    row = AuditLog(ts=datetime.now(timezone.utc), user_id=user_id, entry=entry, action=action,
                   target=target, ok=ok, diff=diff, ip=ip)
    db.add(row)
    return row
