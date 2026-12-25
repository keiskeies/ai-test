"""UI 测试报告读面（G06 / 计划 §6.3）：列表 + 详情，主体是 run_record 的 ui_case 切片。

为什么不建新表、不加列：UI 执行的写腿（debug_services._execute_ui_run）早已把报告所需
一切落进执行域三表——run_record（结论与快照名）、run_step_result（R102 一命令一行：
step_key=命令 id、kind=命令类型、parent_step_key="case"、detail={message, assertions}）、
run_artifact（截图/DOM/DOWNLOAD 的相对 ref）。缺的从来不是存储，是一条 UI 域的读腿。

口径全部向报告中心（execution/report_services.py）对齐，两页不该对同一条 run 各说一套：
- 默认过滤 trigger=debug（Review Focus 11：报告是结论，调试过程去运行记录页看）；
- 时间窗与排序共用 COALESCE(started_at, created_at)（R70/D177：口径二处不一致才是缺陷本体）；
- 时刻换算复用 app/shared/daywindow.utc_naive，不在本文件复制第二份（任务卡硬约束）；
- 老数据缺耗时/缺步骤明细一律 None（D10：没记就是没记，不许伪造 0）；
- 跨项目 run_id 一律 404，不泄露存在性；
- 名称列读 subject_name 快照（用例删了报告名还在），不 join ui_case。

依赖方向：ui_test → execution 是契约 1 允许的既有正向依赖（debug_services.py 同例），
本文件只读执行域三表，不碰其它领域模块。
"""
from __future__ import annotations

from datetime import datetime

from pydantic import BaseModel
from sqlalchemy import String, cast, func, or_, select

from app.core.errors import ApiError, Page, paginate_desc, paginate_page
from app.core.service import ServiceResult, ensure_project_access, service
from app.modules.execution.models import RunArtifact, RunRecord, RunStepResult
from app.modules.execution.services import settle_dead_run
from app.modules.execution.timefmt import APP_USER, iso_dt
from app.modules.ui_test import report_schemas as schemas
from app.modules.ui_test.models import UiReportMeta
from app.shared.daywindow import utc_naive

# 本页收的 UI 资产切片：ui_case（单用例执行）与 ui_scenario（场景执行，2026-12 起
# 场景也出报告）。两者共用同一套 run_record/step_result/artifact 落库形状，读面共用
# 一条查询；非这两类的 run 在本页与不存在同 404。
UI_RUN_SUBJECT_TYPES = ("ui_case", "ui_scenario")


def _parse_iso(value: str | None) -> datetime | None:
    """用户 ISO → 库内 naive UTC（§3.4 时刻约定，R62 的坑）。

    换算本体复用 daywindow.utc_naive（aware → 折 UTC 剥偏移），本函数只加两件事：
    空值 → None、坏格式 → 400。naive 输入按 UTC 原样放行——不做 astimezone 到本地，
    否则 Windows 本机会把 naive 当 +8 本地时间再偏一次（execution 同注释同口径）。
    """
    if not value:
        return None
    try:
        dt = datetime.fromisoformat(value)
    except ValueError as e:
        raise ApiError("bad_request", "时间筛选格式应为 ISO 8601", 400,
                       {"field": value}) from e
    return utc_naive(dt)


def _pass_rate(stats: dict | None) -> float | None:
    """pass_rate = pass / (total − skip)（§8.6）；分母 ≤ 0 或缺 stats 返回 None。

    与 execution/report_services._pass_rate 同一口径——stats 是执行器终态回写的
    唯一权威，步骤表只是明细。None 让前端画「-」，把「没分母」演成 0% 是说谎。
    """
    if not stats:
        return None
    denom = int(stats.get("total") or 0) - int(stats.get("skip") or 0)
    if denom <= 0:
        return None
    return float(int(stats.get("pass") or 0) / denom)


def _decode_cursor_dt(value: str) -> datetime:
    """游标里的排序键 → 库内 naive UTC（换算同样走 daywindow.utc_naive）。

    抛 ValueError 让 paginate_desc 统一归成 bad_cursor 400：「游标坏了」与「筛选
    参数格式错」是两个错，信封 code 不该混用（execution 同尺）。
    """
    try:
        dt = datetime.fromisoformat(value)
    except ValueError as e:
        raise ValueError("bad cursor datetime") from e
    return utc_naive(dt)


def _step_rows_out(rows: list[RunStepResult], order: list[str]) -> list[schemas.UiReportStepOut]:
    """命令步（parent_step_key="case"，R102）→ 出参；「case」汇总节点不在其中。

    顺序：写腿按命令序逐行写，但 created_at 精度到不了「同一轮里谁先谁后」的粒度，
    真顺序存在 "case" 节点快照 detail.commands 的原生命令序里——有它就照它排（快照
    自包含，§14），没有（老行/半截行）按落库时间兜底。缺 detail 的步行 message 与
    assertions 都是 None：「没记」与「记了但为空」（assertions=[]）不混写。
    """
    rank = {k: i for i, k in enumerate(order)}
    rows_sorted = sorted(
        rows,
        key=lambda r: (rank.get(r.step_key, len(rank)), r.created_at, r.step_key),
    )
    out: list[schemas.UiReportStepOut] = []
    for r in rows_sorted:
        detail = r.detail if isinstance(r.detail, dict) else {}
        out.append(schemas.UiReportStepOut(
            step_key=r.step_key, kind=r.kind, status=r.status,
            elapsed_ms=r.elapsed_ms,
            message=detail.get("message"),
            assertions=detail.get("assertions"),
            # 2026-12：老行 detail 没有 command/logs → 如实 None（与 message 同口径）
            command=detail.get("command"),
            logs=detail.get("logs"),
        ))
    return out


@service(
    perm="ui:report:read", effect="read", name="ui_report_list",
    description="UI 测试报告列表：结果/触发/时间窗/关键词筛选，默认不含调试运行（Review Focus 11）",
    http={"method": "GET", "path": "/ui-reports", "tags": ["ui"]},
    resident=False,
)
async def ui_report_list(payload: schemas.UiReportListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:report:read")
    assert ctx.db is not None
    stmt = (
        select(RunRecord, APP_USER.c.name)
        .outerjoin(APP_USER, RunRecord.created_by == cast(APP_USER.c.id, String(36)))
        .where(RunRecord.project_id == payload.project_id,
               # 本页只看 UI：报告中心（/reports）混排所有对象类型，这一页是 UI 资产切片
               # （ui_case 用例执行 + ui_scenario 场景执行，2026-12 起两者都入 UI 报告页）
               RunRecord.subject_type.in_(UI_RUN_SUBJECT_TYPES),
               # P1-5 裁定 A：删除=隐藏投影（run_record 永不物理删）。报告列表只读 visible，
               # hidden=1 的行不进列表（详情页也不该再reachable——见 ui_report_get 同判据）。
               RunRecord.hidden == 0)
    )
    if not payload.include_debug:
        stmt = stmt.where(RunRecord.trigger != "debug")
    if payload.trigger:
        stmt = stmt.where(RunRecord.trigger == payload.trigger)
    if payload.status:
        stmt = stmt.where(RunRecord.status == payload.status)
    # 0138：按对象类型筛（用例 / 场景）；不传 = 沿用旧行为两类一起看。
    if payload.subject_type:
        stmt = stmt.where(RunRecord.subject_type == payload.subject_type)
    kw = (payload.keyword or "").strip()
    if kw:
        # 名称列是执行时快照（subject_name），命中它就不必 join ui_case——用例被删后
        # 报告依然按历史名字筛得出（§14 自包含）。autoescape 把 %/_ 按字面量处理。
        # 0138：P1-5 重命名后的自有名（title）也一起按字面量匹配——列表显示的是
        # title ?? subject_name，只搜快照会让改过名的报告按屏上看到的名字搜不到。
        stmt = stmt.where(or_(
            RunRecord.subject_name.contains(kw, autoescape=True),
            RunRecord.title.contains(kw, autoescape=True),
        ))
    # R70/D177：排序键与时间窗共用这一条 COALESCE。queued/running 与 1A 老行
    # started_at IS NULL，MySQL DESC 把 NULL 排最后 + 游标键吐 "" → 下一页必 400；
    # 窗口若用裸 started_at，NULL 开始行可排序却永不可命中。对外仍回真 started_at。
    sort_key = func.coalesce(RunRecord.started_at, RunRecord.created_at)
    since = _parse_iso(payload.since)
    until = _parse_iso(payload.until)
    if since:
        stmt = stmt.where(sort_key >= since)
    if until:
        stmt = stmt.where(sort_key <= until)
    stmt = stmt.order_by(sort_key.desc(), RunRecord.id.desc())
    # D47-b：cursor 与 current 是两套「我在哪」的真相，同时到场大声 400，不静默择一。
    if payload.current is not None and payload.cursor is not None:
        raise ApiError("bad_request", "cursor 与 current 只能给一个", 400,
                       {"cursor": payload.cursor, "current": payload.current})
    if payload.current is not None:
        page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    else:
        page = await paginate_desc(
            ctx.db, stmt, key_cols=[sort_key, RunRecord.id],
            row_key=lambda row: [(row[0].started_at or row[0].created_at).isoformat(), row[0].id],
            decode_key=lambda parts: [_decode_cursor_dt(str(parts[0])), str(parts[1])],
            cursor=payload.cursor, size=payload.size,
        )
    items = [schemas.UiReportItemOut(
        id=r.id, subject_id=r.subject_id, subject_name=r.subject_name,
        title=r.title,
        trigger=r.trigger, subject_type=r.subject_type, env_name=r.env_name,
        created_by_name=n, status=r.status,
        stats=r.stats, pass_rate=_pass_rate(r.stats),
        elapsed_ms=r.elapsed_ms, started_at=iso_dt(r.started_at),
        created_at=iso_dt(r.created_at), finished_at=iso_dt(r.finished_at),
    ) for r, n in page.items]
    # total 透传（D47-b）：键集路径恒 None → _dump 不写这个键；页码路径带筛选后总数给页脚。
    return Page(items=items, next_cursor=page.next_cursor, total=page.total)


@service(
    perm="ui:report:read", effect="read", name="ui_report_get",
    description="UI 测试报告详情：概要 + 命令步明细（状态/耗时/失败原因）+ 制品引用（截图/DOM）",
    http={"method": "GET", "path": "/ui-reports/{run_id}", "tags": ["ui"]},
    resident=False,
)
async def ui_report_get(payload: schemas.UiReportGetIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:report:read")
    assert ctx.db is not None
    row = (await ctx.db.execute(
        select(RunRecord, APP_USER.c.name)
        .outerjoin(APP_USER, RunRecord.created_by == cast(APP_USER.c.id, String(36)))
        # 跨项目 run_id 与不存在同 404（与报告中心同尺：不泄露存在性）；
        # 非 ui_case 的 run 在这一页同样 404——「这个 id 不是 UI 报告」与「不存在」
        # 对 UI 报告页的读者是同一句话。
        # P1-5 裁定 A：hidden=1（已「删除」）的行与不存在同 404——删除是隐藏投影，
        # 详情页不该再 reachable（与列表 hidden=0 同判据，不泄露被隐藏报告的存在性）。
        .where(RunRecord.id == payload.run_id,
               RunRecord.project_id == payload.project_id,
               RunRecord.subject_type.in_(UI_RUN_SUBJECT_TYPES),
               RunRecord.hidden == 0)
    )).first()
    if row is None:
        raise ApiError("not_found", "UI 报告不存在", 404, {"run_id": payload.run_id})
    r, n = row
    # RF6：running 而租约键已消失 = 执行进程中断——报告页也要给中断态上色，
    # 报告里的假「执行中」比一句「执行进程中断」坏得多（execution.report_get 同判据）。
    await settle_dead_run(ctx.db, r)

    rows = (await ctx.db.execute(
        select(RunStepResult).where(RunStepResult.run_id == payload.run_id)
        .order_by(RunStepResult.step_key, RunStepResult.row_no)
    )).scalars().all()
    # UI 无数据集展开（row_no 恒 0，debug_services._write_step）；汇总节点是 `case`
    # （ui_case）或 `scenario`（ui_scenario），parent_step_key 为空——它的 elapsed/error/
    # stats 就是顶层字段，不重复混进步骤列表。
    summary_row = next((s for s in rows if s.parent_step_key is None
                        and s.step_key in ("case", "scenario")
                        and s.kind in ("ui_case", "ui_scenario")), None)
    command_rows = [s for s in rows if s is not summary_row]
    order: list[str] = []
    if summary_row is not None and isinstance(summary_row.detail, dict):
        commands = summary_row.detail.get("commands")
        if isinstance(commands, list):
            order = [str(c.get("id")) for c in commands if isinstance(c, dict) and c.get("id")]

    meta = await ctx.db.get(UiReportMeta, payload.run_id)

    arts = (await ctx.db.execute(
        select(RunArtifact).where(RunArtifact.run_id == payload.run_id)
        .order_by(RunArtifact.created_at)
    )).scalars().all()
    return schemas.UiReportGetOut(
        id=r.id, subject_id=r.subject_id, subject_name=r.subject_name,
        title=r.title,
        trigger=r.trigger, subject_type=r.subject_type,
        env_id=r.env_id, env_name=r.env_name, created_by_name=n,
        status=r.status, error=r.error, failure_kind=r.failure_kind,
        started_at=iso_dt(r.started_at), finished_at=iso_dt(r.finished_at),
        elapsed_ms=r.elapsed_ms, stats=r.stats, pass_rate=_pass_rate(r.stats),
        summary_graph=r.summary_graph,
        summary=(meta.summary if meta is not None else None),
        steps=_step_rows_out(command_rows, order),
        # ref 直出：下载走统一端点 GET /api/v1/artifacts/{run_id}/{name}?project_id=
        # （execution/artifacts.py::artifact_download），本读面不复制第二份制品字节。
        artifacts=[schemas.UiReportArtifactOut(
            step_key=a.step_key, kind=a.kind, ref=a.ref, bytes=a.bytes,
            created_at=iso_dt(a.created_at),
        ) for a in arts],
    )


async def _ui_run_or_404(db, project_id: str, run_id: str) -> RunRecord:
    """写腿共用的归属校验：跨项目 / 非 UI 资产 / 已隐藏 与不存在同 404（不泄露存在性）。"""
    r = (await db.execute(select(RunRecord).where(
        RunRecord.id == run_id, RunRecord.project_id == project_id,
        RunRecord.subject_type.in_(UI_RUN_SUBJECT_TYPES), RunRecord.hidden == 0))).scalar_one_or_none()
    if r is None:
        raise ApiError("not_found", "UI 报告不存在", 404, {"run_id": run_id})
    return r


@service(
    perm="api:run:update", effect="write", name="ui_report_summary_update",
    description="保存/清空 UI 报告总结（ui_report_meta upsert；权限位同报告重命名/移除 "
                "api:run:update；summary=None 清空；上限 60000 字符）",
    http={"method": "PATCH", "path": "/ui-reports/{run_id}/summary", "tags": ["ui"]},
    resident=False,
)
async def ui_report_summary_update(payload: schemas.UiReportSummaryIn,
                                    ctx) -> schemas.UiReportSummaryOut:
    """报告总结写腿：run 必须属于本项目且是 UI 资产且未隐藏（与读面同一把尺）。
    upsert 到 ui_report_meta（迁移 0128）；summary 全空白也如实存原串（不悄悄 trim）。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:update")
    assert ctx.db is not None
    await _ui_run_or_404(ctx.db, payload.project_id, payload.run_id)
    meta = await ctx.db.get(UiReportMeta, payload.run_id)
    if meta is None:
        meta = UiReportMeta(run_id=payload.run_id, project_id=payload.project_id,
                            summary=payload.summary, updated_by=ctx.user_id)
        ctx.db.add(meta)
    else:
        meta.summary = payload.summary
        meta.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.UiReportSummaryOut(ok=True, run_id=payload.run_id, summary=payload.summary)


@service(
    perm="api:run:update", effect="write", name="ui_report_batch_hide",
    description="批量从列表移除 UI 报告（hidden 投影，不物理删——P1-5 裁定 D：run_record "
                "永不物理删；与单条移除同一把尺，只动 hidden=0 的 UI 资产 run）",
    http={"method": "POST", "path": "/ui-reports/batch-hide", "tags": ["ui"]},
    resident=False,
)
async def ui_report_batch_hide(payload: schemas.UiReportBatchHideIn,
                                ctx) -> schemas.UiReportBatchHideOut:
    """批量隐藏投影：只对「本项目 + UI 资产 + 未隐藏」的 run 生效，回执 hidden 是实际
    置 1 的条数（已隐藏/不存在/非 UI 的 id 不计入——调用方拿着旧列表批量点移除时，
    已隐藏的行不该让整批 404）。不提供物理删：P1-5 裁定 A/D 把 run_record 定为不可变
    审计事实，物理删需业主另改裁定，这里不做半套。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:update")
    assert ctx.db is not None
    ids = list(dict.fromkeys(payload.run_ids))
    if not ids:
        return schemas.UiReportBatchHideOut(ok=True, hidden=0)
    rows = (await ctx.db.execute(select(RunRecord).where(
        RunRecord.project_id == payload.project_id,
        RunRecord.subject_type.in_(UI_RUN_SUBJECT_TYPES),
        RunRecord.hidden == 0,
        RunRecord.id.in_(ids)))).scalars().all()
    for r in rows:
        r.hidden = 1
    await ctx.db.commit()
    return schemas.UiReportBatchHideOut(ok=True, hidden=len(rows))
