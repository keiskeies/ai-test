"""分享链接 @service（D202）：创建/列表/吊销 + 公开解析（供 routes.py）。"""
from __future__ import annotations

import json
import secrets
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import column, select, table

from app.core.config import get_settings
from app.core.errors import ApiError, OkOut
from app.core.registry import REGISTRY
from app.core.security import hash_password, verify_password
from app.core.service import ensure_project_access, service
from app.modules.share import schemas
from app.modules.share.models import ShareLink

RUN_RECORD = table(
    "run_record",
    column("id"), column("project_id"), column("subject_type"), column("subject_name"),
    column("status"), column("stats"), column("summary_graph"), column("started_at"),
    column("finished_at"), column("elapsed_ms"), column("error"),
)
PLAN_REPORT = table(
    "plan_report",
    column("id"), column("project_id"), column("plan_id"), column("name"), column("status"),
    column("total"), column("passed"), column("failed"), column("executed"), column("executing"),
    column("created_at"),
)
PLAN_REPORT_ITEM = table(
    "plan_report_item",
    column("id"), column("project_id"), column("report_id"), column("subject_type"),
    column("subject_id"), column("subject_name"), column("env_id"), column("executed"),
    column("executing"), column("result"),
)
API_DEF = table(
    "api_definition",
    column("id"), column("project_id"), column("name"), column("method"), column("path"),
    column("request"), column("status"), column("version"),
)
PERF_RUN = table(
    "perf_run",
    column("id"), column("project_id"), column("case_id"), column("case_name"),
    column("status"), column("total_requests"), column("success"), column("failed"),
    column("error"), column("avg_ms"), column("min_ms"), column("max_ms"),
    column("p50_ms"), column("p90_ms"), column("p95_ms"), column("p99_ms"),
    column("rps"), column("error_rate"), column("duration_seconds"),
    column("actual_seconds"), column("concurrency"), column("env_id"),
    column("error_message"), column("created_at"),
)
PERF_RUN_SAMPLE = table(
    "perf_run_sample",
    column("id"), column("run_id"), column("second"), column("requests"),
    column("success"), column("failed"), column("error"), column("rps"),
    column("avg_ms"),
)
# D688：UI 报告的命令级明细住执行域的 run_step_result（一命令一行，R102）。
# 分享模块用 table() 声明跨域只读投影是既有手法（上面 RUN_RECORD/PLAN_REPORT 同例），
# 不 import ui_test/execution 任何模块（契约 1：领域模块零横向 import）。
RUN_STEP_RESULT = table(
    "run_step_result",
    column("id"), column("run_id"), column("step_key"), column("row_no"), column("kind"),
    column("status"), column("parent_step_key"), column("subject_name"), column("elapsed_ms"),
    column("detail"), column("created_at"),
)


def _json_val(v: Any) -> Any:
    if isinstance(v, (str, bytes)):
        try:
            return json.loads(v)
        except (TypeError, ValueError):
            return v
    return v


def _iso(dt: Any) -> str | None:
    if dt is None:
        return None
    if isinstance(dt, datetime):
        return schemas.iso(dt)
    return str(dt)


async def _target(db, project_id: str, target_type: str, target_id: str) -> tuple[str, Any]:
    """返回 (标题, 行)；目标不存在/跨项目同 404。"""
    tbl = {"report": RUN_RECORD, "plan_report": PLAN_REPORT,
           "api_doc": API_DEF, "perf_report": PERF_RUN, "ui_report": RUN_RECORD}[target_type]
    row = (await db.execute(select(tbl).where(
        tbl.c.id == target_id, tbl.c.project_id == project_id))).first()
    if row is None:
        raise ApiError("not_found", "分享目标不存在", 404,
                       {"target_type": target_type, "target_id": target_id})
    # 各表的展示标题列不同：report/ui_report→subject_name、perf_report→case_name、其余→name。
    # D688：ui_report 与 report 同指 run_record，标题同取 subject_name（UI 用例名快照）。
    title = row.subject_name if target_type in ("report", "ui_report") else (
        row.case_name if target_type == "perf_report" else row.name)
    return title, row


def _out(link: ShareLink) -> schemas.ShareOut:
    return schemas.ShareOut(
        id=link.id, token=link.token, share_path="/share/" + link.token,
        target_type=link.target_type, target_id=link.target_id, title=link.title,
        has_password=bool(link.password_hash), expires_at=schemas.iso(link.expires_at),
        revoked_at=schemas.iso(link.revoked_at), view_count=link.view_count,
        last_viewed_at=schemas.iso(link.last_viewed_at),
        created_at=schemas.iso(link.created_at),
        created_by=link.created_by)


@service(
    perm="share:link:create", effect="write", name="share_link_create",
    description="创建分享链接（报告/计划报告/接口文档；可选密码与过期）",
    http={"method": "POST", "path": "/share-links", "tags": ["share"], "status": 201},
)
async def share_link_create(payload: schemas.ShareCreateIn, ctx) -> schemas.ShareOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("share:link:create")
    assert ctx.db is not None
    title, _ = await _target(ctx.db, payload.project_id, payload.target_type, payload.target_id)
    now = datetime.now(UTC)
    if payload.expires_at is not None and payload.expires_at.replace(tzinfo=UTC) <= now:
        raise ApiError("bad_expiry", "过期时间必须晚于现在", 422, {})
    # D619：公开链接发出去就收不回（吊销只对本仓可见，URL 本身在外部），所以不给
    # 「永不过期」这个默认值。两件事都不信任前端：
    #   · 没填 → 按 share_expire_max_days 兜底（原先 None = 永久）；
    #   · 填了但超上限 → 夹到上限，而不是报错——报错会让用户以为「必须填得更近」，
    #     实际我们要的是「最多这么久」，夹逼比拒绝更符合意图，且回执里会如实带出
    #     真实到期时间（前端画的就是落库值，不是请求值）。
    cap = now + timedelta(days=get_settings().share_expire_max_days)
    expires_at = payload.expires_at.replace(tzinfo=UTC) if payload.expires_at else cap
    if expires_at > cap:
        expires_at = cap
    # D318：项目应用开关 share.enable（默认关）。设置页那句「允许生成报告/文档分享链接」
    # 必须有真拦截——权限位管「这个人能不能建分享」，开关管「这个项目让不让分享」，两个轴缺一不可。
    # 顺序放在取目标/校参数之后、写库之前：与上面两条一致（先确认对象与请求本身，
    # 再落项目策略），也保证被拒时库里干干净净。
    # 口径：只拦新建。已建好的链接照常公开解析与吊销——关开关 ≠ 批量吊销别人发出去的链接。
    spec = REGISTRY.get("project_application_enabled")
    assert spec is not None, "project_settings 服务未注册（main._SERVICE_MODULES 漏了？）"
    flag = await spec.handler(spec.model.model_validate({
        "project_id": payload.project_id, "key": "share.enable",
    }), ctx)
    if not flag.enabled:
        raise ApiError("application_disabled",
                       "该项目未开启「分享链接」（项目设置 → 应用开关）", 409,
                       {"key": "share.enable"})
    link = ShareLink(
        project_id=payload.project_id, token=secrets.token_urlsafe(24),
        target_type=payload.target_type, target_id=payload.target_id,
        title=payload.title or title,
        password_hash=hash_password(payload.password) if payload.password else None,
        expires_at=expires_at, view_count=0, created_by=ctx.user_id,
    )
    ctx.db.add(link)
    await ctx.db.commit()
    return _out(link)


@service(
    perm="share:link:read", effect="read", name="share_link_list",
    description="分享链接列表（可按目标过滤）",
    http={"method": "GET", "path": "/share-links", "tags": ["share"]},
)
async def share_link_list(payload: schemas.ShareListIn, ctx) -> schemas.ShareListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("share:link:read")
    assert ctx.db is not None
    stmt = select(ShareLink).where(ShareLink.project_id == payload.project_id)
    if payload.target_type:
        stmt = stmt.where(ShareLink.target_type == payload.target_type)
    if payload.target_id:
        stmt = stmt.where(ShareLink.target_id == payload.target_id)
    rows = (await ctx.db.execute(stmt.order_by(ShareLink.created_at.desc()))).scalars().all()
    return schemas.ShareListOut(items=[_out(x) for x in rows])


@service(
    perm="share:link:read", effect="read", name="share_link_get",
    description="分享链接详情（元数据）",
    http={"method": "GET", "path": "/share-links/{share_id}", "tags": ["share"]},
)
async def share_link_get(payload: schemas.ShareGetIn, ctx) -> schemas.ShareOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("share:link:read")
    assert ctx.db is not None
    link = (await ctx.db.execute(select(ShareLink).where(
        ShareLink.id == payload.share_id,
        ShareLink.project_id == payload.project_id))).scalar_one_or_none()
    if link is None:
        raise ApiError("not_found", "分享链接不存在", 404, {"share_id": payload.share_id})
    return _out(link)


@service(
    perm="share:link:delete", effect="destructive", name="share_link_revoke",
    description="吊销分享链接（幂等）",
    http={"method": "POST", "path": "/share-links/{share_id}/revoke", "tags": ["share"]},
)
async def share_link_revoke(payload: schemas.ShareRevokeIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("share:link:delete")
    assert ctx.db is not None
    link = (await ctx.db.execute(select(ShareLink).where(
        ShareLink.id == payload.share_id,
        ShareLink.project_id == payload.project_id))).scalar_one_or_none()
    if link is None:
        raise ApiError("not_found", "分享链接不存在", 404, {"share_id": payload.share_id})
    if link.revoked_at is None:
        link.revoked_at = datetime.now(UTC)
        await ctx.db.commit()
    return OkOut(ok=True)


# ══════════ 公开解析 ══════════
async def resolve_share(db, token: str, password: str | None) -> dict[str, Any]:
    link = (await db.execute(select(ShareLink).where(ShareLink.token == token))).scalar_one_or_none()
    if link is None or link.revoked_at is not None:
        raise ApiError("not_found", "分享不存在或已失效", 404)
    if link.expires_at is not None and link.expires_at.replace(tzinfo=UTC) <= datetime.now(UTC):
        raise ApiError("expired", "分享已过期", 410)
    if link.password_hash:
        if not password or not verify_password(password, link.password_hash):
            raise ApiError("password_required", "该分享需要访问密码", 401,
                           {"password_required": True})
    title, row = await _target(db, link.project_id, link.target_type, link.target_id)
    payload: dict[str, Any] = {"type": link.target_type, "title": title}
    if link.target_type == "report":
        payload["report"] = {
            "id": row.id, "subject_type": row.subject_type, "subject_name": row.subject_name,
            "status": row.status, "stats": _json_val(row.stats),
            "summary_graph": _json_val(row.summary_graph),
            "started_at": _iso(row.started_at), "finished_at": _iso(row.finished_at),
            "elapsed_ms": row.elapsed_ms, "error": row.error,
        }
    elif link.target_type == "ui_report":
        # D688：UI 报告 = run_record（subject_type="ui_case"）+ 命令级明细（run_step_result，
        # 一命令一行 R102）。通用 report 分支只有 run_record 汇总、没有命令步，所以单列这一支：
        # payload.report 多带 steps（命令/状态/耗时/信息/断言），与 uiReports.ReportDrawer 同一份口径。
        # 查询与 ui_test/report_services.ui_report_get 同尺：按 (step_key, row_no) 排、剔掉
        # 「case」汇总节点（它的耗时/结论是顶层字段，不重复混进步骤列表）。老行没写步骤就是
        # 空列表（不伪造）；截图/制品字节不在分享范围内（同 report 分支）。
        rows = (await db.execute(select(RUN_STEP_RESULT).where(
            RUN_STEP_RESULT.c.run_id == row.id,
        ).order_by(RUN_STEP_RESULT.c.step_key, RUN_STEP_RESULT.c.row_no))).all()
        steps = []
        for x in rows:
            if x.step_key == "case":
                continue
            detail = _json_val(x.detail)
            detail = detail if isinstance(detail, dict) else {}
            steps.append({
                "step_key": x.step_key, "kind": x.kind, "status": x.status,
                "elapsed_ms": x.elapsed_ms,
                "message": detail.get("message"), "assertions": detail.get("assertions"),
            })
        payload["report"] = {
            "id": row.id, "subject_type": row.subject_type, "subject_name": row.subject_name,
            "status": row.status, "stats": _json_val(row.stats),
            "started_at": _iso(row.started_at), "finished_at": _iso(row.finished_at),
            "elapsed_ms": row.elapsed_ms, "error": row.error,
            "steps": steps,
        }
    elif link.target_type == "plan_report":
        items = (await db.execute(select(PLAN_REPORT_ITEM).where(
            PLAN_REPORT_ITEM.c.report_id == row.id))).all()
        payload["report"] = {
            "id": row.id, "plan_id": row.plan_id, "name": row.name, "status": row.status,
            "total": row.total, "passed": row.passed, "failed": row.failed,
            "executed": row.executed, "executing": row.executing,
            "created_at": _iso(row.created_at),
            "items": [{
                "subject_type": x.subject_type, "subject_id": x.subject_id,
                "subject_name": x.subject_name, "env_id": x.env_id,
                "executed": x.executed, "executing": x.executing, "result": x.result,
            } for x in items],
        }
    elif link.target_type == "perf_report":
        samples = (await db.execute(select(PERF_RUN_SAMPLE).where(
            PERF_RUN_SAMPLE.c.run_id == row.id))).all()
        payload["report"] = {
            "id": row.id, "case_id": row.case_id, "case_name": row.case_name,
            "status": row.status, "total_requests": row.total_requests,
            "success": row.success, "failed": row.failed, "error": row.error,
            "avg_ms": row.avg_ms, "min_ms": row.min_ms, "max_ms": row.max_ms,
            "p50_ms": row.p50_ms, "p90_ms": row.p90_ms, "p95_ms": row.p95_ms,
            "p99_ms": row.p99_ms, "rps": row.rps, "error_rate": row.error_rate,
            "duration_seconds": row.duration_seconds, "actual_seconds": row.actual_seconds,
            "concurrency": row.concurrency, "env_id": row.env_id,
            "error_message": row.error_message, "created_at": _iso(row.created_at),
            # D621：分位 0.0 是引擎占位（空样本 → 0.0），不是测量值。详情腿靠这个字段
            # 画「样本不足」（report_services.py:206 同源 total > 0）；分享页同样要它，
            # 否则拿到链接的人会把占位 0 当成「耗时 0 ms」。
            "samples_enough": row.total_requests > 0,
            "samples": [{
                "second": x.second, "requests": x.requests, "success": x.success,
                "failed": x.failed, "error": x.error, "rps": x.rps, "avg_ms": x.avg_ms,
            } for x in samples],
        }
    else:
        payload["definition"] = {
            "id": row.id, "name": row.name, "method": row.method, "path": row.path,
            "request": _json_val(row.request), "status": row.status, "version": row.version,
        }
    link.view_count += 1
    link.last_viewed_at = datetime.now(UTC)
    await db.commit()
    return payload
