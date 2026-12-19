"""企业报表 @service（0129/0131，对位 MS report-stat enterprisereport）。

能力面（MS `EnterpriseTestReportController` 逐条对位，权限位复用既有 analysis:read/update，
**零新增权限位**，同 report_definition_services 的 R158/D337 口径）：

- 列表（名称/调度状态筛选 + 页码分页 + 每行调度状态 OPEN/SHUT/NOTSET + 下次触发时刻）；
- 详情 / 新建（草稿或保存并发送）/ 更新（已发送 SENDED 禁止编辑，MS 列表同款）/ 复制
  （`COPY_` 前缀、清空调度与发送时间、状态回 NEW）/ 删除（单删 + 批删，级联删发送记录与
  该报表名下的 `report_email` 定时任务）；
- 发送记录列表 / 预览（不落库，直接预览草稿 steps）/ 测试发送（带测试横幅，stub 如实回执）；
- 收件人候选用户组（本地真实表 = 组织级 org_user_group，按项目所属组织取；不编项目组假数据）；
- 报表级定时配置（cron/启停/绑定渠道），读写既有的 schedule 服务（经 REGISTRY 按名派发，
  不横向 import schedule）：**调度主体就是 schedule 既有的 `report_email`**（subject_id = 本表
  id），到点由 `analysis_report_email_send` 识别「id 不是报表定义而是企业报表」后走本模块
  `send_scheduled_enterprise_report`——不改 schedule 一行代码就能到点真发（stub 则如实不真发）。

发送诚实口径（与本目录 report_email_services 同一条红线）：
- 真实发信通道 = 平台 EMAIL 类型的 notify 渠道（本地没有全局 SMTP 配置，渠道 config 即 SMTP
  配置；存在多条时取最早创建的一条，MS 用系统邮件设置）。没有 EMAIL 渠道时发送失败并写明原因。
- `TP_REPORT_EMAIL_STUB` 缺省开启（stub）：不真发、不写发送记录、不改 last_send_time、状态不变；
  回执带 stub=True + 「stub 模式未真实发送」，绝不谎称「发送成功」。
- 真发成功才置 SENDED + last_send_time + 写发送记录；真发失败置 SEND_FAILED 并返回原因。
- 报表内容里的 `report` 段按 `report_record_id` 现读历史报表渲染成 Markdown 表格；引用的历史
  报表删除/缺数据时写 note 说明，不拿空表格冒充「统计为 0」。
"""
from __future__ import annotations

from datetime import UTC, datetime

from sqlalchemy import JSON, DateTime, Integer, String, SmallInteger, column, delete, select, table

from app.core.errors import ApiError, OkOut
from app.core.registry import REGISTRY
from app.core.service import ensure_project_access, service
from app.modules.analysis import enterprise_report_schemas as schemas
from app.modules.analysis import report_email_schemas as re_schemas
from app.modules.analysis.models import (
    EnterpriseReport,
    EnterpriseReportSendRecord,
    StatisticsReport,
)
# 复用既有邮件服务：stub 开关 / stub 回执文案 / 邮箱清洗 / 测试横幅（同一把尺，不抄第二份）。
from app.modules.analysis.report_email_services import (
    STUB_RECEIPT,
    TEST_BANNER,
    _clean_emails,
    _is_stub,
)
from app.modules.analysis.statistics_schemas import CASE_TYPE_LABELS, CaseCountIn, ProjectStatInitIn
from app.modules.analysis.statistics_services import _compute_case_count
from app.modules.notify import senders
from app.modules.notify.models import NotifyChannel
from app.shared.utcnow import utc_now_iso

# ── 表名反射（schedule_task / 组织用户组 / 用户 / 项目；不横向 import 对应领域模块）──
SCHEDULE_TASK = table(
    "schedule_task",
    column("id", String(36)), column("project_id", String(36)), column("name", String(200)),
    column("subject_type", String(24)), column("subject_id", String(36)),
    column("cron", String(64)), column("enabled", SmallInteger),
    column("notify_channel_ids", JSON), column("last_run", JSON),
    column("created_by", String(36)), column("updated_by", String(36)),
    column("created_at", DateTime), column("updated_at", DateTime),
)
APP_USER = table("app_user", column("id", String(36)), column("name", String(128)), column("email", String(200)))
PROJECT = table(
    "project",
    column("id", String(36)), column("name", String(200)),
    column("organization_id", String(36)),
)
PROJECT_MEMBER = table(
    "project_member", column("project_id", String(36)), column("user_id", String(36)),
)
ORG_GROUP = table(
    "org_user_group",
    column("id", String(36)), column("org_id", String(36)), column("name", String(128)),
    column("created_at", DateTime),
)
ORG_GROUP_MEMBER = table(
    "org_user_group_member", column("group_id", String(36)), column("user_id", String(36)),
)

# 报表类型（与 statistics_schemas.REPORT_TYPES 同值；本地直用字面量避免再切一层）。
TYPE_CASE_COUNT = "TEST_CASE_COUNT"
TYPE_CASE_ANALYSIS = "TEST_CASE_ANALYSIS"
# 复制前缀（MS EnterpriseTestReportService.copy: `newData.setName("COPY_" + ...)`）。
COPY_PREFIX = "COPY_"
# 级联删除发送记录/定时任务的 IN 分块（同仓既有 SQLite/MySQL 绑定参数上限纪律 _CHUNK=300）。
_CHUNK = 300


def _bad(msg: str) -> ApiError:
    return ApiError("invalid_param", msg, 422)


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)).isoformat()


def _chunks(ids: list[str]) -> list[list[str]]:
    return [ids[i:i + _CHUNK] for i in range(0, len(ids), _CHUNK)]


async def _user_names(db, ids: list[str]) -> dict[str, str]:
    ids = [i for i in dict.fromkeys(ids) if i]
    if not ids:
        return {}
    return {r[0]: r[1] for r in (await db.execute(
        select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(ids))
    )).all()}


async def _get_report(db, project_id: str, report_id: str) -> EnterpriseReport:
    row = (await db.execute(
        select(EnterpriseReport).where(
            EnterpriseReport.id == report_id,
            EnterpriseReport.project_id == project_id,
        )
    )).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "企业报表不存在", 404, {"report_id": report_id})
    return row


def _steps_from_row(row: EnterpriseReport) -> list[schemas.EnterpriseReportStep]:
    out: list[schemas.EnterpriseReportStep] = []
    for raw in row.report_content or []:
        if not isinstance(raw, dict):
            continue
        try:
            out.append(schemas.EnterpriseReportStep.model_validate(raw))
        except Exception:  # noqa: BLE001  旧行/手改脏数据跳过该段，下面渲染按缺失说明（不崩接口）
            continue
    return out


async def _validate_steps(db, project_id: str, steps: list[schemas.EnterpriseReportStep]) -> None:
    """report 段必须指向本项目真实存在的历史报表（不存在就 422，不落一个永不渲染的引用）。"""
    for idx, step in enumerate(steps, 1):
        if step.type != "report":
            continue
        if not step.report_record_id:
            raise _bad("第 " + str(idx) + " 段为统计报表段，但没有选择已保存的统计报表")
        exists = (await db.execute(
            select(StatisticsReport.id).where(
                StatisticsReport.id == step.report_record_id,
                StatisticsReport.project_id == project_id,
            )
        )).first()
        if exists is None:
            raise _bad("第 " + str(idx) + " 段引用的统计报表不存在")


# ── 报表内容渲染（预览 / 测试发送 / 真发 / 定时发共用一份，保证「预览=发出去的」）──
def _md_cell(v: object) -> str:
    return str(v if v is not None else "—").replace("|", "\\|").replace("\n", " ")


def _render_case_count(result: dict) -> str:
    yaxis = [t for t in (result.get("yaxis") or []) if t in CASE_TYPE_LABELS]
    groups = result.get("groups") or []
    headers = ["分组"] + [CASE_TYPE_LABELS[t] for t in yaxis] + ["合计"]
    lines = ["| " + " | ".join(headers) + " |", "|" + "---|" * len(headers)]
    for g in groups:
        if not isinstance(g, dict):
            continue
        counts = g.get("counts") or {}
        row = [g.get("label") or g.get("key") or ""]
        for t in yaxis:
            v = counts.get(t)
            row.append("—" if v is None else v)
        row.append("—" if g.get("total") is None else g.get("total"))
        lines.append("| " + " | ".join(_md_cell(c) for c in row) + " |")
    if not groups:
        lines.append("| （查询窗口内没有可展示的分组） |" + "  |" * (len(headers) - 1))
    return "\n".join(lines)


def _render_case_analysis(result: dict) -> str:
    rows = result.get("rows") or []
    lines = ["| 日期 | 新增用例 | 修改用例 |", "|---|---|---|"]
    for r in rows:
        if not isinstance(r, dict):
            continue
        lines.append("| " + " | ".join(_md_cell(x) for x in (
            r.get("date", ""), r.get("create_count", 0), r.get("update_count", 0))) + " |")
    if not rows:
        lines.append("| （时间窗内没有数据行） |  |  |")
    if any(isinstance(r, dict) and r.get("children") for r in rows):
        lines.append("")
        lines.append("（按维护人拆分的明细见平台报表页）")
    return "\n".join(lines)


async def _render_steps(ctx, project_id: str, steps: list[schemas.EnterpriseReportStep],
                        cache: dict | None = None) -> tuple[str, list[str]]:
    """steps → Markdown 正文 + 诚实说明。引用段按当前数据渲染（动态时间历史报表现重算）。"""
    assert ctx.db is not None
    db = ctx.db
    notes: list[str] = []
    parts: list[str] = []
    for idx, step in enumerate(steps, 1):
        title = (step.name or "").strip() or ("段落 " + str(idx))
        parts.append("## " + title)
        if step.type == "txt":
            text = (step.preview_context or "").strip()
            if text:
                parts.append(text)
            else:
                notes.append("文本段「" + title + "」内容为空")
            continue
        if not step.report_record_id:
            notes.append("报表段「" + title + "」未选择已保存的统计报表")
            continue
        row = (await db.execute(
            select(StatisticsReport).where(
                StatisticsReport.id == step.report_record_id,
                StatisticsReport.project_id == project_id,
            )
        )).scalar_one_or_none()
        if row is None:
            notes.append("报表段「" + title + "」引用的统计报表不存在或已删除，未包含其数据")
            continue
        data = dict(row.data_option or {})
        select_option = dict(row.select_option or {})
        # 动态时间历史报表：发送/预览时按当前时间重算（与 history get 同口径），
        # 同一份引用在本次渲染内只算一次。
        if (row.report_type == TYPE_CASE_COUNT
                and select_option.get("time_type") == "dynamicTime"):
            key = row.id
            cache = cache if cache is not None else {}
            if key not in cache:
                try:
                    req = CaseCountIn.model_validate({**select_option, "project_id": project_id})
                    res = await _compute_case_count(ctx, req)
                    cache[key] = {"kind": "case-count", "result": res.model_dump()}
                except Exception:  # noqa: BLE001  重算失败退回保存快照并写明（不吞成空表）
                    cache[key] = data
                    notes.append("报表段「" + title + "」动态时间重算失败，使用保存时快照")
            data = cache[key]
        kind = data.get("kind")
        result = data.get("result") if isinstance(data.get("result"), dict) else None
        if kind == "case-count" and result:
            parts.append("### " + row.name)
            parts.append(_render_case_count(result))
        elif kind == "case-analysis" and result:
            parts.append("### " + row.name)
            parts.append(_render_case_analysis(result))
        else:
            notes.append("报表段「" + title + "」引用的历史报表缺少可渲染数据")
    return "\n\n".join(p for p in parts if p.strip()), notes


async def _pick_email_channel(db, channel_ids: list[str] | None = None) -> NotifyChannel | None:
    """选真实发信用的 EMAIL 渠道：优先点名列表里的 EMAIL 渠道，否则平台最早创建的 EMAIL 渠道。"""
    if channel_ids:
        rows = (await db.execute(select(NotifyChannel).where(
            NotifyChannel.id.in_(channel_ids), NotifyChannel.type == "EMAIL",
        ))).scalars().all()
        by_id = {r.id: r for r in rows}
        for cid in channel_ids:
            if cid in by_id:
                return by_id[cid]
    return (await db.execute(
        select(NotifyChannel).where(NotifyChannel.type == "EMAIL")
        .order_by(NotifyChannel.created_at.asc(), NotifyChannel.id.asc()).limit(1)
    )).scalars().first()


async def _send_rendered(db, *, name: str, markdown: str, to: list[str], cc: list[str],
                         channel_ids: list[str] | None = None) -> dict:
    """按统一口径发出一封企业报表邮件，返回如实回执 {sent, ok, stub, errors, recipients}。

    stub 下不碰渠道、不真发；真发走既有 senders.send（永不抛，异常收成 errors）。
    """
    recipients = list(dict.fromkeys([a for a in [*to, *cc] if a]))
    if not recipients:
        return {"sent": False, "ok": False, "stub": _is_stub(), "errors": ["没有收件人"],
                "recipients": []}
    if _is_stub():
        return {"sent": False, "ok": False, "stub": True, "errors": [STUB_RECEIPT],
                "recipients": recipients}
    chan = await _pick_email_channel(db, channel_ids)
    if chan is None:
        return {"sent": False, "ok": False, "stub": False,
                "errors": ["未配置 EMAIL 通知渠道，无法发送企业报表邮件"], "recipients": recipients}
    body = "# " + name + "\n\n" + markdown
    try:
        res = await senders.send({"type": chan.type, "config": dict(chan.config or {})},
                                 body, to_addrs=recipients)
    except Exception as e:  # noqa: BLE001  send 契约不抛；真抛兜成回执，不上抛成 500
        res = senders.SendResult(ok=False, error=type(e).__name__ + ": " + str(e)[:180])
    chan.last_send = {"ok": res.ok, "latency_ms": res.latency_ms, "error": res.error,
                      "raw": res.raw, "checked_at": utc_now_iso(), "stub": False}
    return {"sent": bool(res.ok), "ok": bool(res.ok), "stub": False,
            "errors": [] if res.ok else [res.error or "发送失败"], "recipients": recipients}


# ── 调度信息（schedule_task 表名反射 + 既有 schedule 服务算下次触发时刻）──
async def _schedule_map(db, project_id: str, report_ids: list[str] | None = None) -> dict[str, dict]:
    stmt = select(SCHEDULE_TASK).where(
        SCHEDULE_TASK.c.project_id == project_id,
        SCHEDULE_TASK.c.subject_type == "report_email",
    )
    if report_ids is not None:
        if not report_ids:
            return {}
        stmt = stmt.where(SCHEDULE_TASK.c.subject_id.in_(report_ids))
    rows = (await db.execute(
        stmt.order_by(SCHEDULE_TASK.c.created_at.desc(), SCHEDULE_TASK.c.id.desc())
    )).mappings().all()
    out: dict[str, dict] = {}
    for r in rows:
        item = dict(r)
        item["notify_channel_ids"] = list(item.get("notify_channel_ids") or [])
        out.setdefault(str(item["subject_id"]), item)
    return out


async def _next_fire(ctx, project_id: str, cron: str, cache: dict[str, str | None]) -> str | None:
    """用 schedule 既有 next_5 服务算下次触发时刻（不复制 cron 算术）；算不出/无权限 = None。"""
    if cron in cache:
        return cache[cron]
    spec = REGISTRY.get("schedule_task_next_5")
    result: str | None = None
    if spec is not None:
        try:
            payload = spec.model.model_validate({"project_id": project_id, "cron": cron})
            out = await spec.handler(payload, ctx)
            times = getattr(out, "times", None)
            if times:
                result = str(times[0])
        except Exception:  # noqa: BLE001  缺 schedule:task:read 或 cron 非法：下次触发时刻留空
            result = None
    cache[cron] = result
    return result


def _item(row: EnterpriseReport, *, uid: str, names: dict[str, str], sched: dict | None,
          execute_time: str | None) -> schemas.EnterpriseReportItem:
    schedule_status = "NOTSET"
    schedule_is_open = False
    if sched is not None:
        schedule_is_open = bool(sched.get("enabled"))
        schedule_status = "OPEN" if schedule_is_open else "SHUT"
    return schemas.EnterpriseReportItem(
        id=row.id, project_id=row.project_id, name=row.name, status=row.status,
        addressee=list(row.addressee or []), duplicated=list(row.duplicated or []),
        report_content=list(row.report_content or []),
        last_send_time=_iso(row.last_send_time),
        created_by=row.created_by, created_by_name=names.get(row.created_by or "", None),
        created_at=_iso(row.created_at), updated_at=_iso(row.updated_at),
        is_mine=(row.created_by == uid),
        schedule_status=schedule_status,
        schedule_id=(str(sched["id"]) if sched is not None else None),
        schedule_is_open=schedule_is_open,
        schedule_cron=(str(sched["cron"]) if sched is not None else None),
        schedule_execute_time=execute_time,
        schedule_last_run=(sched.get("last_run") if sched is not None else None),
    )


async def _build_item(ctx, row: EnterpriseReport, sched: dict | None,
                      names: dict[str, str] | None, exec_cache: dict[str, str | None]) -> schemas.EnterpriseReportItem:
    if names is None:
        names = await _user_names(ctx.db, [row.created_by] if row.created_by else [])
    execute_time = None
    if sched is not None and bool(sched.get("enabled")) and sched.get("cron"):
        execute_time = await _next_fire(ctx, row.project_id, str(sched["cron"]), exec_cache)
    return _item(row, uid=ctx.user_id, names=names, sched=sched, execute_time=execute_time)


async def _record_send(db, row: EnterpriseReport) -> None:
    db.add(EnterpriseReportSendRecord(
        report_id=row.id, project_id=row.project_id,
        addressee=list(row.addressee or []), duplicated=list(row.duplicated or []),
        report_content=list(row.report_content or []),
        created_by=row.updated_by or row.created_by,
        created_at=datetime.now(UTC),
    ))


# ═══════════ 列表 / 详情 ═══════════════════════════════════════════════════
@service(
    perm="analysis:read", effect="read", name="analysis_enterprise_report_list",
    description="企业报表列表（0129/0131，对位 MS /enterprise/test/report/list）：名称搜索 + 调度"
                "状态筛选（OPEN/SHUT/NOTSET）+ 页码分页 + 每行调度状态与下次触发时刻。",
    http={"method": "GET", "path": "/analysis/enterprise-reports", "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_enterprise_report_list(
        payload: schemas.EnterpriseReportListIn, ctx) -> schemas.EnterpriseReportListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    db = ctx.db
    stmt = select(EnterpriseReport).where(EnterpriseReport.project_id == payload.project_id)
    if payload.name and payload.name.strip():
        stmt = stmt.where(EnterpriseReport.name.contains(payload.name.strip(), autoescape=True))
    rows = list((await db.execute(
        stmt.order_by(EnterpriseReport.created_at.desc(), EnterpriseReport.id.desc())
    )).scalars().all())
    sched_map = await _schedule_map(db, payload.project_id, [r.id for r in rows])
    # 调度状态筛选在 Python 侧做（调度真相在 schedule_task 表，不是本表列；项目内报表量有界）。
    if payload.schedule_status:
        def _status(r: EnterpriseReport) -> str:
            s = sched_map.get(r.id)
            if s is None:
                return "NOTSET"
            return "OPEN" if bool(s.get("enabled")) else "SHUT"
        rows = [r for r in rows if _status(r) == payload.schedule_status]
    total = len(rows)
    start = (payload.current - 1) * payload.size
    page_rows = rows[start:start + payload.size]
    names = await _user_names(db, [r.created_by for r in page_rows if r.created_by])
    exec_cache: dict[str, str | None] = {}
    items: list[schemas.EnterpriseReportItem] = []
    for r in page_rows:
        items.append(await _build_item(ctx, r, sched_map.get(r.id), names, exec_cache))
    return schemas.EnterpriseReportListOut(
        items=items, total=total, current=payload.current, size=payload.size)


@service(
    perm="analysis:read", effect="read", name="analysis_enterprise_report_get",
    description="企业报表详情（0129/0131，对位 MS /enterprise/test/report/get/{id}）：含收件人/"
                "抄送/内容 steps/调度状态，供编辑与预览回填。",
    http={"method": "GET", "path": "/analysis/enterprise-reports/{report_id}",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_enterprise_report_get(
        payload: schemas.EnterpriseReportGetIn, ctx) -> schemas.EnterpriseReportItem:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    row = await _get_report(ctx.db, payload.project_id, payload.report_id)
    sched_map = await _schedule_map(ctx.db, payload.project_id, [row.id])
    return await _build_item(ctx, row, sched_map.get(row.id), None, {})


# ═══════════ 新建 / 更新 / 复制 / 删除 ═══════════════════════════════════
async def _create_or_update_common(ctx, *, row: EnterpriseReport, payload: schemas.EnterpriseReportIn,
                                   sched: dict | None) -> schemas.EnterpriseReportActionOut:
    assert ctx.db is not None
    db = ctx.db
    addressee = _clean_emails(list(payload.addressee), "收件人")
    duplicated = _clean_emails(list(payload.duplicated), "抄送")
    steps = list(payload.report_content)
    await _validate_steps(db, payload.project_id, steps)
    if payload.status == "send" and not addressee:
        raise _bad("收件人不能为空，无法发送（可先存草稿）")
    row.addressee = addressee
    row.duplicated = duplicated
    row.report_content = [s.model_dump() for s in steps]
    row.updated_by = ctx.user_id

    sent = False
    stub = False
    errors: list[str] = []
    if payload.status == "send":
        rendered, _notes = await _render_steps(ctx, payload.project_id, steps)
        resp = await _send_rendered(db, name=row.name, markdown=rendered,
                                    to=addressee, cc=duplicated)
        sent, stub, errors = resp["sent"], resp["stub"], list(resp["errors"])
        if sent:
            row.status = "SENDED"
            row.last_send_time = datetime.now(UTC)
            await db.flush()
            await _record_send(db, row)
        elif not stub:
            # stub 不是真失败：不真发就不改状态（草稿仍是草稿）；真发失败才落 SEND_FAILED。
            row.status = "SEND_FAILED"
    await db.commit()
    await db.refresh(row)
    item = await _build_item(ctx, row, sched, {ctx.user_id: ctx.user_name} if ctx.user_name else None, {})
    return schemas.EnterpriseReportActionOut(
        report=item, sent=sent, stub=stub,
        error="；".join(errors) if errors else None, errors=errors)


@service(
    perm="analysis:update", effect="write", name="analysis_enterprise_report_create",
    description="新建企业报表（0129/0131，对位 MS /enterprise/test/report/create）：status=NEW 存"
                "草稿；status=send 保存并发送（stub 下不真发、如实回执、不写发送记录）。",
    http={"method": "POST", "path": "/analysis/enterprise-reports",
          "tags": ["analysis"], "status": 201},
    tool=False, resident=False,
)
async def analysis_enterprise_report_create(
        payload: schemas.EnterpriseReportCreateIn, ctx) -> schemas.EnterpriseReportActionOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    row = EnterpriseReport(
        project_id=payload.project_id, name=payload.name.strip(), status="NEW",
        addressee=[], duplicated=[], report_content=[],
        created_by=ctx.user_id, updated_by=ctx.user_id,
    )
    ctx.db.add(row)
    await ctx.db.flush()
    return await _create_or_update_common(ctx, row=row, payload=payload, sched=None)


@service(
    perm="analysis:update", effect="write", name="analysis_enterprise_report_update",
    description="更新企业报表（0129/0131，对位 MS /enterprise/test/report/update）：已发送（SENDED）"
                "的报表不允许编辑（409，同 MS 列表对 SENDED 禁用编辑）；status=send 保存并发送。",
    http={"method": "POST", "path": "/analysis/enterprise-reports/{report_id}/update",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_enterprise_report_update(
        payload: schemas.EnterpriseReportUpdateIn, ctx) -> schemas.EnterpriseReportActionOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    row = await _get_report(ctx.db, payload.project_id, payload.report_id)
    if row.status == "SENDED":
        raise ApiError("conflict", "已发送的报表不可编辑，请复制后修改", 409,
                       {"report_id": row.id})
    row.name = payload.name.strip()
    sched_map = await _schedule_map(ctx.db, payload.project_id, [row.id])
    return await _create_or_update_common(
        ctx, row=row, payload=payload, sched=sched_map.get(row.id))


@service(
    perm="analysis:update", effect="write", name="analysis_enterprise_report_copy",
    description="复制企业报表（0129/0131，对位 MS /enterprise/test/report/copy）：名称加 COPY_ 前缀，"
                "状态回 NEW，不继承最后发送时间（调度任务不复制，需在新报表上重新配置）。",
    http={"method": "POST", "path": "/analysis/enterprise-reports/{report_id}/copy",
          "tags": ["analysis"], "status": 201},
    tool=False, resident=False,
)
async def analysis_enterprise_report_copy(
        payload: schemas.EnterpriseReportGetIn, ctx) -> schemas.EnterpriseReportItem:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    src = await _get_report(ctx.db, payload.project_id, payload.report_id)
    copied = EnterpriseReport(
        project_id=payload.project_id,
        name=(COPY_PREFIX + src.name)[:200],
        status="NEW",
        addressee=list(src.addressee or []), duplicated=list(src.duplicated or []),
        report_content=list(src.report_content or []),
        last_send_time=None,
        created_by=ctx.user_id, updated_by=ctx.user_id,
    )
    ctx.db.add(copied)
    await ctx.db.commit()
    await ctx.db.refresh(copied)
    return await _build_item(ctx, copied, None, {ctx.user_id: ctx.user_name} if ctx.user_name else None, {})


async def _purge_reports(db, project_id: str, ids: list[str]) -> int:
    """删报表 + 级联删发送记录与该报表名下的 report_email 定时任务。返回删除的报表数。"""
    if not ids:
        return 0
    deleted = 0
    for chunk in _chunks(ids):
        rows = (await db.execute(select(EnterpriseReport).where(
            EnterpriseReport.project_id == project_id,
            EnterpriseReport.id.in_(chunk),
        ))).scalars().all()
        for r in rows:
            await db.delete(r)
            deleted += 1
        await db.execute(delete(EnterpriseReportSendRecord).where(
            EnterpriseReportSendRecord.project_id == project_id,
            EnterpriseReportSendRecord.report_id.in_(chunk),
        ))
        # 级联清理本报表的定时任务：该 schedule_task 是报表生命周期的一部分（随报表删除），
        # 不是独立资产；直接用表名反射删行，避免「MEMBER 无 schedule:task:delete 权限时
        # 留下永远触发的孤儿任务（subject_id 指向已删报表）」。
        await db.execute(delete(SCHEDULE_TASK).where(
            SCHEDULE_TASK.c.project_id == project_id,
            SCHEDULE_TASK.c.subject_type == "report_email",
            SCHEDULE_TASK.c.subject_id.in_(chunk),
        ))
    return deleted


@service(
    perm="analysis:update", effect="destructive", name="analysis_enterprise_report_delete",
    description="删除企业报表（0129/0131，对位 MS /enterprise/test/report/delete）：级联删发送记录"
                "与定时任务；单删按 report_id。",
    http={"method": "POST", "path": "/analysis/enterprise-reports/{report_id}/delete",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_enterprise_report_delete(
        payload: schemas.EnterpriseReportDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    if not payload.report_id:
        raise _bad("缺少 report_id")
    await _get_report(ctx.db, payload.project_id, payload.report_id)
    await _purge_reports(ctx.db, payload.project_id, [payload.report_id])
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="analysis:update", effect="destructive", name="analysis_enterprise_report_batch_delete",
    description="批量删除企业报表（0129/0131，对位 MS /enterprise/test/report/delete 的 ids 分支）："
                "按项目作用域内存在的 id 批量删除并级联清理发送记录/定时任务。",
    http={"method": "POST", "path": "/analysis/enterprise-reports/batch-delete",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_enterprise_report_batch_delete(
        payload: schemas.EnterpriseReportDeleteIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    ids = [i for i in dict.fromkeys(payload.ids) if i]
    if not ids:
        raise _bad("至少选择一条企业报表")
    await _purge_reports(ctx.db, payload.project_id, ids)
    await ctx.db.commit()
    return OkOut(ok=True)


# ═══════════ 发送记录 / 预览 / 测试发送 ═══════════════════════════════════
@service(
    perm="analysis:read", effect="read", name="analysis_enterprise_report_send_records",
    description="企业报表发送记录（0129/0131）：只列真实发送成功的记录（stub 不真发不落账），"
                "按发送时间倒序。",
    http={"method": "GET", "path": "/analysis/enterprise-reports/{report_id}/send-records",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_enterprise_report_send_records(
        payload: schemas.EnterpriseReportGetIn, ctx) -> schemas.EnterpriseReportSendRecordsOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    await _get_report(ctx.db, payload.project_id, payload.report_id)
    rows = (await ctx.db.execute(
        select(EnterpriseReportSendRecord).where(
            EnterpriseReportSendRecord.project_id == payload.project_id,
            EnterpriseReportSendRecord.report_id == payload.report_id,
        ).order_by(EnterpriseReportSendRecord.created_at.desc(),
                   EnterpriseReportSendRecord.id.desc())
    )).scalars().all()
    names = await _user_names(ctx.db, [r.created_by for r in rows if r.created_by])
    return schemas.EnterpriseReportSendRecordsOut(
        report_id=payload.report_id,
        items=[schemas.EnterpriseReportSendRecordItem(
            id=r.id, report_id=r.report_id, addressee=list(r.addressee or []),
            duplicated=list(r.duplicated or []), report_content=list(r.report_content or []),
            created_by=r.created_by, created_by_name=names.get(r.created_by or "", None),
            created_at=_iso(r.created_at)) for r in rows])


@service(
    perm="analysis:read", effect="read", name="analysis_enterprise_report_preview",
    description="企业报表预览（0129/0131，对位 MS EmailPreview）：按草稿 steps 现渲染 Markdown，"
                "不落库不发信；引用段按历史报表当前数据渲染，异常写 notes。",
    http={"method": "POST", "path": "/analysis/enterprise-reports/preview",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_enterprise_report_preview(
        payload: schemas.EnterpriseReportPreviewIn, ctx) -> schemas.EnterpriseReportPreviewOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    markdown, notes = await _render_steps(ctx, payload.project_id, list(payload.report_content))
    return schemas.EnterpriseReportPreviewOut(
        project_id=payload.project_id, subject=payload.name, markdown=markdown, notes=notes)


@service(
    perm="analysis:update", effect="write", name="analysis_enterprise_report_test_send",
    description="企业报表测试发送（0129/0131，对位 MS 预览发送）：带「测试发送」横幅发一次；"
                "stub 下不真发、如实回执；不改报表状态/最后发送时间、不写发送记录。",
    http={"method": "POST", "path": "/analysis/enterprise-reports/{report_id}/test-send",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_enterprise_report_test_send(
        payload: schemas.EnterpriseReportTestSendIn, ctx) -> schemas.EnterpriseReportTestSendOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    row = await _get_report(ctx.db, payload.project_id, payload.report_id)
    steps = _steps_from_row(row)
    if payload.to:
        to = _clean_emails(list(payload.to), "测试收件人")
    else:
        to = list(row.addressee or [])
    if not to:
        raise _bad("收件人不能为空：请填写测试收件人或先保存报表收件人")
    rendered, notes = await _render_steps(ctx, payload.project_id, steps)
    markdown = TEST_BANNER + rendered
    if notes:
        markdown += "\n\n" + "\n".join("- " + n for n in notes)
    resp = await _send_rendered(ctx.db, name=row.name, markdown=markdown, to=to, cc=[])
    await ctx.db.commit()  # 渠道 last_send 的落账要 commit（stub 下无副作用）
    return schemas.EnterpriseReportTestSendOut(
        project_id=payload.project_id, report_id=row.id, stub=resp["stub"],
        subject=row.name, recipients=list(resp["recipients"]),
        sent=resp["sent"], ok=resp["ok"], errors=list(resp["errors"]))


# ═══════════ 收件人候选用户组 ═════════════════════════════════════════════
@service(
    perm="analysis:read", effect="read", name="analysis_enterprise_report_groups",
    description="企业报表收件人候选（0129/0131，对位 MS /enterprise/test/report/initUserGroupInfo）："
                "按项目所属组织返回组织用户组及组员邮箱（本地无项目级用户组模型，不编假组）。",
    http={"method": "GET", "path": "/analysis/enterprise-reports/user-groups",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_enterprise_report_groups(
        payload: ProjectStatInitIn, ctx) -> schemas.EnterpriseReportGroupsOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    db = ctx.db
    org_id = (await db.execute(
        select(PROJECT.c.organization_id).where(PROJECT.c.id == payload.project_id)
    )).scalar_one_or_none()
    if not org_id:
        return schemas.EnterpriseReportGroupsOut(
            project_id=payload.project_id, groups=[],
            note="项目未归属组织，暂无可用用户组（可手动输入收件人邮箱）")
    rows = (await db.execute(
        select(ORG_GROUP.c.id, ORG_GROUP.c.name, APP_USER.c.id, APP_USER.c.name, APP_USER.c.email)
        .select_from(ORG_GROUP
                     .outerjoin(ORG_GROUP_MEMBER, ORG_GROUP_MEMBER.c.group_id == ORG_GROUP.c.id)
                     .outerjoin(APP_USER, APP_USER.c.id == ORG_GROUP_MEMBER.c.user_id))
        .where(ORG_GROUP.c.org_id == org_id)
        .order_by(ORG_GROUP.c.name.asc(), ORG_GROUP.c.id.asc())
    )).all()
    grouped: dict[str, dict] = {}
    for gid, gname, uid, uname, email in rows:
        g = grouped.setdefault(str(gid), {"name": str(gname), "emails": [], "members": []})
        if uid is None:
            continue
        g["members"].append({"user_id": uid, "name": uname, "email": email})
        if email and email not in g["emails"]:
            g["emails"].append(email)
    groups = [schemas.EnterpriseReportUserGroup(
        group_name=g["name"], emails=g["emails"], members=g["members"])
        for g in grouped.values()]
    return schemas.EnterpriseReportGroupsOut(
        project_id=payload.project_id, groups=groups,
        note="本地用户组为组织级用户组（org_user_group）；仅组员邮箱会加入收件人")


# ═══════════ 报表级定时配置（读写既有 schedule 服务）═══════════════════════
def _schedule_out(project_id: str, report_id: str, sched: dict | None,
                  execute_time: str | None) -> schemas.EnterpriseReportScheduleOut:
    if sched is None:
        return schemas.EnterpriseReportScheduleOut(project_id=project_id, report_id=report_id)
    enabled = bool(sched.get("enabled"))
    return schemas.EnterpriseReportScheduleOut(
        project_id=project_id, report_id=report_id,
        status="OPEN" if enabled else "SHUT",
        schedule_id=str(sched["id"]), cron=str(sched["cron"]), enabled=enabled,
        channel_ids=list(sched.get("notify_channel_ids") or []),
        execute_time=execute_time if enabled else None,
        last_run=sched.get("last_run") if isinstance(sched.get("last_run"), dict) else None,
    )


@service(
    perm="analysis:read", effect="read", name="analysis_enterprise_report_schedule_get",
    description="读企业报表的定时调度状态（0129/0131，对位 MS /enterprise/test/report/schedule/"
                "findOne）：无调度 = NOTSET；启用 = OPEN + 下次触发时刻；停用 = SHUT。",
    http={"method": "GET", "path": "/analysis/enterprise-reports/{report_id}/schedule",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_enterprise_report_schedule_get(
        payload: schemas.EnterpriseReportScheduleGetIn, ctx) -> schemas.EnterpriseReportScheduleOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    await _get_report(ctx.db, payload.project_id, payload.report_id)
    sched_map = await _schedule_map(ctx.db, payload.project_id, [payload.report_id])
    sched = sched_map.get(payload.report_id)
    execute_time = None
    if sched is not None and bool(sched.get("enabled")) and sched.get("cron"):
        execute_time = await _next_fire(ctx, payload.project_id, str(sched["cron"]), {})
    return _schedule_out(payload.project_id, payload.report_id, sched, execute_time)


@service(
    perm="analysis:update", effect="write", name="analysis_enterprise_report_schedule_set",
    description="创建/更新企业报表的定时调度（0129/0131，对位 MS /enterprise/test/report/schedule/"
                "create|update）：经 REGISTRY 派发既有 schedule 服务（cron 5 段校验、权限位沿用"
                "schedule:task:create/update）；调度主体为 report_email（subject_id=本报表 id）。",
    http={"method": "POST", "path": "/analysis/enterprise-reports/{report_id}/schedule",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_enterprise_report_schedule_set(
        payload: schemas.EnterpriseReportScheduleIn, ctx) -> schemas.EnterpriseReportScheduleOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    report = await _get_report(ctx.db, payload.project_id, payload.report_id)
    sched_map = await _schedule_map(ctx.db, payload.project_id, [report.id])
    existing = sched_map.get(report.id)
    if existing is not None:
        spec = REGISTRY.get("schedule_task_update")
        body = {"project_id": payload.project_id, "task_id": str(existing["id"]),
                "name": report.name[:200],
                "cron": payload.cron, "enabled": payload.enabled,
                "notify_channel_ids": list(payload.channel_ids)}
    else:
        spec = REGISTRY.get("schedule_task_create")
        body = {"project_id": payload.project_id, "name": report.name[:200],
                "subject_type": "report_email", "subject_id": report.id,
                "cron": payload.cron, "enabled": payload.enabled,
                "notify_channel_ids": list(payload.channel_ids)}
    if spec is None:  # pragma: no cover  create_app 后必然在册
        raise ApiError("internal", "schedule 服务未注册", 500)
    await spec.handler(spec.model.model_validate(body), ctx)
    fresh_map = await _schedule_map(ctx.db, payload.project_id, [report.id])
    sched = fresh_map.get(report.id)
    execute_time = None
    if sched is not None and bool(sched.get("enabled")) and sched.get("cron"):
        execute_time = await _next_fire(ctx, payload.project_id, str(sched["cron"]), {})
    return _schedule_out(payload.project_id, report.id, sched, execute_time)


# ═══════════ 定时到点发送（schedule._fire_report_email → report_email_services 转来）══
async def send_scheduled_enterprise_report(ctx, report: EnterpriseReport,
                                           channel_ids: list[str]) -> re_schemas.ReportEmailSendOut:
    """企业报表到点发送：返回既有 ReportEmailSendOut 形状，复用 schedule 的回执落账。

    stub 下不真发、不写发送记录、回执 sent 恒 False（带 STUB_RECEIPT）。
    """
    assert ctx.db is not None
    db = ctx.db
    step_notes: list[str] = []
    rendered = ""
    try:
        rendered, step_notes = await _render_steps(ctx, report.project_id, _steps_from_row(report))
    except Exception as e:  # noqa: BLE001  渲染失败要大声失败，让 schedule 收成 reason（不吞成空邮件）
        raise ApiError("internal", "企业报表内容渲染失败：" + str(e)[:180], 500) from e
    if step_notes:
        rendered += "\n\n" + "\n".join("- " + n for n in step_notes)
    out = re_schemas.ReportEmailSendOut(
        project_id=report.project_id, definition_id=report.id,
        definition_name=report.name, stub=_is_stub(), fired_at=utc_now_iso())
    recipients = list(dict.fromkeys([*(report.addressee or []), *(report.duplicated or [])]))
    if not recipients:
        out.ok = False
        out.reason = "未配置收件人，未发送"
        return out
    resp = await _send_rendered(db, name=report.name, markdown=rendered,
                                to=list(report.addressee or []),
                                cc=list(report.duplicated or []),
                                channel_ids=list(channel_ids))
    chan = await _pick_email_channel(db, channel_ids) if not resp["stub"] else None
    out.results = [re_schemas.ChannelSendResult(
        channel_id=(chan.id if chan is not None else ""),
        name=(chan.name if chan is not None else "EMAIL"),
        type="EMAIL", sent=resp["sent"], ok=resp["ok"],
        error=("；".join(resp["errors"]) if resp["errors"] else None))]
    out.stub = resp["stub"]
    if resp["sent"]:
        report.status = "SENDED"
        report.last_send_time = datetime.now(UTC)
        report.updated_by = report.updated_by or report.created_by
        await db.flush()
        await _record_send(db, report)
        out.ok = True
    elif resp["stub"]:
        # stub 模式：动作跑完（不等于发送成功）；状态不变，绝不写 last_send_time / 发送记录。
        out.ok = True
    else:
        report.status = "SEND_FAILED"
        out.ok = False
        out.reason = "；".join(resp["errors"]) if resp["errors"] else "无渠道发送成功"
    await db.commit()
    return out
