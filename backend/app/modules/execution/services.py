"""运行记录服务：写入口 save_run + 查询 @service（§13 简易运行记录；1B 报告中心升级）。

契约 4：execution 不 import 其他 modules —— created_by_name 用表名 join app_user。
"""
from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel, Field
from sqlalchemy import String, cast, select
from sqlalchemy.sql import column, table

from app.core.errors import ApiError, Page, paginate_desc
from app.core.service import ensure_project_access, service
from app.modules.execution.models import RunRecord

_APP_USER = table("app_user", column("id"), column("name"))


class RunListIn(BaseModel):
    project_id: str
    subject_id: str | None = None
    # 与 RunRecord.trigger 注释同一张词表（R46）：曾经允许库里从不写的 "case"、却拒绝
    # 模型自己声明的 manual/webhook，1B 一写 manual 就会被自己的列表接口 422。
    trigger: str | None = Field(default=None, pattern="^(debug|manual|schedule|agent|webhook)$")
    status: str | None = Field(default=None, pattern="^(passed|failed|error)$")
    cursor: str | None = None
    size: int = Field(default=20, ge=1, le=200)


class RunGetIn(BaseModel):
    project_id: str
    run_id: str


class RunOut(BaseModel):
    id: str
    subject_type: str
    subject_id: str
    subject_name: str | None = None
    env_name: str | None = None
    trigger: str
    status: str
    status_code: int | None = None
    elapsed_ms: int | None = None
    error: str | None = None
    created_at: str | None = None
    created_by_name: str | None = None
    # 1B 报告中心：真实执行窗口与统计（1A 老记录为 None）
    started_at: str | None = None
    finished_at: str | None = None
    stats: dict | None = None


class RunDetailOut(RunOut):
    request_snapshot: dict | None = None
    response_snapshot: dict | None = None
    assertions: list | None = None


def _iso(dt) -> str | None:
    return dt.isoformat() if dt is not None else None


def _base_out(r: RunRecord, name: str | None) -> dict:
    return dict(id=r.id, subject_type=r.subject_type, subject_id=r.subject_id,
                subject_name=r.subject_name, env_name=r.env_name, trigger=r.trigger,
                status=r.status, status_code=r.status_code, elapsed_ms=r.elapsed_ms,
                error=r.error, created_at=r.created_at.isoformat() if r.created_at else None,
                created_by_name=name, started_at=_iso(r.started_at), finished_at=_iso(r.finished_at),
                stats=r.stats)


@service(
    perm="api:run:read", effect="read", name="run_record_list",
    description="分页查询运行记录（列表不带响应体；过滤 subject_id/trigger/status）",
    http={"method": "GET", "path": "/runs", "tags": ["execution"]},
    resident=False,
)
async def run_record_list(payload: RunListIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:read")
    assert ctx.db is not None
    stmt = (
        select(RunRecord, _APP_USER.c.name)
        .outerjoin(_APP_USER, RunRecord.created_by == cast(_APP_USER.c.id, String(36)))
        .where(RunRecord.project_id == payload.project_id)
    )
    if payload.subject_id:
        stmt = stmt.where(RunRecord.subject_id == payload.subject_id)
    if payload.trigger:
        stmt = stmt.where(RunRecord.trigger == payload.trigger)
    if payload.status:
        stmt = stmt.where(RunRecord.status == payload.status)
    # 最新在前：列表徽标取 size=1 即最近一次；同秒记录用 id 兜底，翻页不重不漏
    stmt = stmt.order_by(RunRecord.created_at.desc(), RunRecord.id.desc())
    page = await paginate_desc(
        ctx.db, stmt, key_cols=[RunRecord.created_at, RunRecord.id],
        row_key=lambda row: [row[0].created_at.isoformat(), row[0].id],
        decode_key=lambda parts: [datetime.fromisoformat(str(parts[0])), str(parts[1])],
        cursor=payload.cursor, size=payload.size,
    )
    return Page(items=[RunOut(**_base_out(r, n)) for r, n in page.items],
                next_cursor=page.next_cursor)


@service(
    perm="api:run:read", effect="read", name="run_get",
    description="单条运行记录详情（含请求/响应快照与断言明细）",
    http={"method": "GET", "path": "/runs/{run_id}", "tags": ["execution"]},
    resident=False,
)
async def run_get(payload: RunGetIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:read")
    assert ctx.db is not None
    row = (await ctx.db.execute(
        select(RunRecord, _APP_USER.c.name)
        .outerjoin(_APP_USER, RunRecord.created_by == cast(_APP_USER.c.id, String(36)))
        .where(RunRecord.id == payload.run_id, RunRecord.project_id == payload.project_id)
    )).first()
    if row is None:
        raise ApiError("not_found", "运行记录不存在", 404, {"run_id": payload.run_id})
    r, n = row
    return RunDetailOut(**_base_out(r, n), request_snapshot=r.request_snapshot,
                        response_snapshot=r.response_snapshot, assertions=r.assertions)


async def save_run(db, *, project_id: str, subject_type: str, subject_id: str,
                   subject_name: str | None, env_id: str | None, env_name: str | None,
                   trigger: str, result, request_snapshot: dict, created_by: str,
                   started_at: datetime | None = None, finished_at: datetime | None = None,
                   stats: dict | None = None, summary_graph: dict | None = None,
                   max_runtime_ms: int | None = None) -> RunRecord:
    """运行历史的唯一写入口（commit 由调用方负责）。result = execution.core.RunResult。

    1A 的调用方不传终态字段（单接口调试没有步骤树），1B 场景执行传全：
    写入口保持唯一，避免两处各自决定 status 口径（1A Review Focus 的教训）。
    """
    status = "error" if not result.ok else ("passed" if result.passed() else "failed")
    resp = None
    if result.status is not None:
        resp = {"status": result.status, "headers": result.headers, "elapsed_ms": result.elapsed_ms,
                "truncated": result.truncated, "body_size": result.body_size}
        if result.body_text is not None:
            resp["body_text"] = result.body_text
    rec = RunRecord(project_id=project_id, subject_type=subject_type, subject_id=subject_id,
                    subject_name=subject_name, env_id=env_id, env_name=env_name,
                    trigger=trigger, status=status, status_code=result.status,
                    elapsed_ms=result.elapsed_ms, request_snapshot=request_snapshot,
                    response_snapshot=resp, assertions=result.assertions or None,
                    error=result.error, created_by=created_by,
                    started_at=started_at, finished_at=finished_at, stats=stats,
                    summary_graph=summary_graph, max_runtime_ms=max_runtime_ms)
    db.add(rec)
    await db.flush()
    return rec