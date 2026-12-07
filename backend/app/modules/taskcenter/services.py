"""任务中心 @service（D196）：项目级运行观测、排队位次、停止与重跑。

数据源 = `run_record`（表名反射，不 import execution）；排队位次读 Celery 的 Redis 队列
（`send_task(task_id=run_id)` 之后，队列消息的 headers.id 就是 run id）。
背景任务（导入/导出）目前是同步的，没有独立表；这里只报运行 record，不编造后台队列。
"""
from __future__ import annotations

import json
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import JSON, column, delete, func, insert, or_, select, table, update

from app.core.config import get_settings, resolve_repo_path
from app.core.db import new_id
from app.core.errors import ApiError, Page, paginate_page
from app.core.eventbus import get_bus
from app.core.registry import REGISTRY
from app.core.service import ServiceResult, ensure_project_access, service
from app.modules.taskcenter import schemas
from app.shared.filter_registry import FieldDecl, ListViewFilter, register

APP_USER = table("app_user", column("id"), column("name"), column("account"))
RUN = table(
    "run_record",
    column("id"), column("project_id"), column("subject_type"), column("subject_id"),
    column("subject_name"), column("env_name"), column("trigger"), column("status"),
    column("elapsed_ms"), column("error"), column("created_by"), column("created_at"),
    column("started_at"), column("finished_at"), column("cancel_requested"), column("stats"),
)
# D381 首刀：STEP 只反射 run_id/status 两列够数代价；D389 搬冷表要照 run_step_result
# 步骤引用面逐列取（§210.61.17 fact2：扩的是 STEP 不是 RUN），补到 10 列。
STEP = table(
    "run_step_result",
    column("run_id"), column("step_key"), column("row_no"), column("kind"),
    column("status"), column("parent_step_key"), column("subject_name"),
    column("attempts"), column("elapsed_ms"), column("row_total"),
)
# 制品表反射补 ref（D389 提交后删盘字节要按 ref 拼路径；count 腿只用 run_id，扩列不打红它）。
ARTIFACT = table("run_artifact", column("run_id"), column("id"), column("ref"))
# D389 冷表 run_archive：镜像 run_step_result 的步骤引用面 10 列（复合 PK run_id/step_key/row_no
# 前 3 列），taskcenter 走表名反射写（不 import execution ORM，守独立性契约 §210.61.8）。
RUN_ARCHIVE = table(
    "run_archive",
    column("run_id"), column("step_key"), column("row_no"), column("kind"),
    column("status"), column("parent_step_key"), column("subject_name"),
    column("attempts"), column("elapsed_ms"), column("row_total"),
)
# D389 保留期全局单值住 kv_setting（§210.61.7 表名反射，不 import schedule 的 KvSetting ORM）；
# value 列是 JSON 列（照 schedule KvSetting 的 value=JSON），反射须显式带 JSON 类型：写腿自动
# json 序列化、读腿自动反序列化（否则裸 int 绑进 JSON 列报 3140 非 JSON 文本）；insert 腿要显式
# 给 id/created_at/updated_at（0021 建表这三列无 server_default，§210.61.8 末条）。
KV_SETTING = table(
    "kv_setting", column("key"), column("value", JSON),
    column("id"), column("created_at"), column("updated_at"),
)
# 蓝图 §8.8 的默认保留期；kv_setting 缺行/非 int 时回落这个值（§210.61.7）。D381 播种不插全局行
# ⇒ 回落恒 90，D381 7 腿零回归（§210.61.15a）。
_RETENTION_DEFAULT_DAYS = 90

# D239：任务中心高级搜索（D47-a 三件套铺到本页）。字段白名单只收 run_record 上
# **真实存在且用户看得懂**的列：
# - `queue_position` / `can_stop` / `can_rerun` 是读时算出来的展示量（Celery 队列位次、
#   状态派生的按钮开关），不是列；`cancel_requested` 是 worker 协作旗、列表里不展示，
#   拿它当筛选项等于给一个页面上看不见的状态开口子。
# - `id` 不进白名单：页头 keyword 已同时搜名称与 run id，重复一份只会出现
#   「两个框搜同一列、结果却不一样」这类说不清的镜面。
# - `project_id` 是取数机制参数，由 ensure_project_access 管，不能当业务筛选项。
TASK_LIST_FILTER = ListViewFilter(
    view_type="task_center",
    label="任务中心",
    fields={
        "subject_name": FieldDecl(RUN.c.subject_name, "text", "任务名称", nullable=False),
        "subject_type": FieldDecl(RUN.c.subject_type, "enum", "任务类型", nullable=False),
        "trigger": FieldDecl(RUN.c.trigger, "enum", "触发方式", nullable=False),
        "status": FieldDecl(RUN.c.status, "enum", "状态", nullable=False),
        "env_name": FieldDecl(RUN.c.env_name, "text", "环境"),
        "elapsed_ms": FieldDecl(RUN.c.elapsed_ms, "number", "耗时（ms）"),
        "error": FieldDecl(RUN.c.error, "text", "错误信息"),
        "created_by": FieldDecl(RUN.c.created_by, "id", "触发人"),
        "created_at": FieldDecl(RUN.c.created_at, "time", "创建时间", nullable=False),
        "started_at": FieldDecl(RUN.c.started_at, "time", "开始时间"),
        "finished_at": FieldDecl(RUN.c.finished_at, "time", "结束时间"),
    },
    # 本页前端用的是 payload.keyword（名称 + run id），这里保持同一片语义：名称 + 环境。
    keyword_fields=("subject_name", "env_name"),
)
register(TASK_LIST_FILTER)

ACTIVE = ("queued", "running")
TERMINAL = schemas.TERMINAL


async def _names(db, ids: set[str | None]) -> dict[str, str]:
    real = {i for i in ids if i}
    if not real:
        return {}
    rows = (await db.execute(select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(real)))).all()
    return {r.id: r.name for r in rows}


async def _run(db, project_id: str, run_id: str):
    row = (await db.execute(select(RUN).where(RUN.c.id == run_id, RUN.c.project_id == project_id))).first()
    if row is None:
        raise ApiError("not_found", "运行不存在", 404, {"run_id": run_id})
    return row


def _out(r: Any, names: dict[str, str], positions: dict[str, int] | None = None) -> schemas.TaskOut:
    pos = (positions or {}).get(r.id)
    return schemas.TaskOut(
        id=r.id, project_id=r.project_id, subject_type=r.subject_type,
        subject_id=r.subject_id, subject_name=r.subject_name, env_name=r.env_name,
        trigger=r.trigger, status=r.status, elapsed_ms=r.elapsed_ms, error=r.error,
        created_by=r.created_by, created_by_name=names.get(r.created_by or ""),
        created_at=schemas.iso(r.created_at), started_at=schemas.iso(r.started_at),
        finished_at=schemas.iso(r.finished_at),
        cancel_requested=bool(r.cancel_requested),
        queue_position=pos,
        can_stop=r.status in ACTIVE and not r.cancel_requested,
        can_rerun=r.status in TERMINAL,
    )


async def _queue_positions(ids: list[str]) -> tuple[dict[str, int], int, bool]:
    """返回 (run_id→位次, 队列长度, Redis 是否可用)。位次 1 起。"""
    if not ids:
        return {}, 0, True
    try:
        client = get_bus().client
        queue = get_settings().task_queue
        raw = await client.lrange(queue, 0, -1)
    except Exception:
        return {}, 0, False
    wanted = set(ids)
    positions: dict[str, int] = {}
    for idx, item in enumerate(raw):
        try:
            msg = json.loads(item) if isinstance(item, (str, bytes)) else item
            tid = (msg.get("headers") or {}).get("id")
        except (TypeError, ValueError):
            continue
        if tid in wanted and tid not in positions:
            positions[str(tid)] = idx + 1
    return positions, len(raw), True


@service(
    perm="task:center:read", effect="read", name="task_summary",
    description="项目任务概览（各状态计数、活跃数、通过率、平均耗时）",
    http={"method": "GET", "path": "/task-center/summary", "tags": ["task"]},
)
async def task_summary(payload: schemas.TaskSummaryIn, ctx) -> schemas.TaskSummaryOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("task:center:read")
    assert ctx.db is not None
    rows = (await ctx.db.execute(select(RUN.c.status, func.count()).where(
        RUN.c.project_id == payload.project_id).group_by(RUN.c.status))).all()
    counts = {s: int(n) for s, n in rows}
    passed = counts.get("passed", 0)
    # 已执行 = 未通过 + 误报 + 通过（口径同 MS 的 executedCount）：误报计「跑过了」，
    # 不计通过，所以它进 executed、不进分子 ⇒ 通过率不被已知问题稀释，也不被藏起来。
    executed = (passed + counts.get("failed", 0) + counts.get("error", 0)
                + counts.get("fake_error", 0))
    avg = (await ctx.db.execute(select(func.avg(RUN.c.elapsed_ms)).where(
        RUN.c.project_id == payload.project_id,
        RUN.c.status.in_(TERMINAL),
        RUN.c.elapsed_ms.is_not(None)))).scalar_one()
    return schemas.TaskSummaryOut(
        total=sum(counts.values()), queued=counts.get("queued", 0),
        running=counts.get("running", 0), passed=passed,
        failed=counts.get("failed", 0), error=counts.get("error", 0),
        cancelled=counts.get("cancelled", 0), fake_error=counts.get("fake_error", 0),
        active=counts.get("queued", 0) + counts.get("running", 0),
        # D420：executed 就是上面那个权威变量本体（不是前端可拼的桶组合镜像），
        # pass_rate 与它共用同一分母——回执里两者永远对得上。
        executed=executed,
        pass_rate=round(passed * 100.0 / executed, 2) if executed else 0,
        avg_elapsed_ms=int(avg) if avg is not None else None,
    )


@service(
    perm="task:center:read", effect="read", name="task_list",
    description="任务列表（运行中/已结束、域/触发/关键词筛选；页码分页）",
    http={"method": "GET", "path": "/task-center/tasks", "tags": ["task"]},
)
async def task_list(payload: schemas.TaskListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("task:center:read")
    assert ctx.db is not None
    stmt = select(RUN).where(RUN.c.project_id == payload.project_id)
    if payload.state == "active":
        stmt = stmt.where(RUN.c.status.in_(ACTIVE))
    elif payload.state == "finished":
        stmt = stmt.where(RUN.c.status.in_(TERMINAL))
    if payload.subject_type:
        stmt = stmt.where(RUN.c.subject_type == payload.subject_type)
    if payload.trigger:
        stmt = stmt.where(RUN.c.trigger == payload.trigger)
    if payload.keyword:
        kw = "%" + payload.keyword.replace("%", "\\%").replace("_", "\\_") + "%"
        stmt = stmt.where(or_(RUN.c.subject_name.like(kw), RUN.c.id.like(kw)))
    # D239：高级搜索与上面的快捷筛选同一层 AND；条件进 SQL（不在页内过滤），
    # 所以下面的 total 与翻页都吃同一份集合。空条件 = None，等价于没传。
    stmt = stmt.where(TASK_LIST_FILTER.parse(payload.filter))
    stmt = stmt.order_by(RUN.c.created_at.desc(), RUN.c.id.desc())
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    rows = page.items
    names = await _names(ctx.db, {r.created_by for r in rows})
    queued = [r.id for r in rows if r.status == "queued"]
    positions, _, _ = await _queue_positions(queued)
    return Page(items=[_out(r, names, positions) for r in rows],
                next_cursor=None, total=page.total)


@service(
    perm="task:center:read", effect="read", name="task_queue",
    description="排队视图（项目内 queued run + 队列位次与队列总长；Redis 不可用如实报）",
    http={"method": "GET", "path": "/task-center/queue", "tags": ["task"]},
)
async def task_queue(payload: schemas.TaskQueueIn, ctx) -> schemas.TaskQueueOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("task:center:read")
    assert ctx.db is not None
    rows = (await ctx.db.execute(select(RUN).where(
        RUN.c.project_id == payload.project_id,
        RUN.c.status == "queued").order_by(RUN.c.created_at, RUN.c.id))).all()
    names = await _names(ctx.db, {r.created_by for r in rows})
    positions, length, available = await _queue_positions([r.id for r in rows])
    items = [_out(r, names, positions) for r in rows]
    items.sort(key=lambda x: (x.queue_position is None, x.queue_position or 0, x.created_at or ""))
    return schemas.TaskQueueOut(available=available, queue_length=length, items=items)


@service(
    perm="task:center:read", effect="read", name="task_detail",
    description="任务详情（run_record 头 + 统计 + 步骤状态计数）",
    http={"method": "GET", "path": "/task-center/tasks/{run_id}", "tags": ["task"]},
)
async def task_detail(payload: schemas.TaskGetIn, ctx) -> schemas.TaskDetailOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("task:center:read")
    assert ctx.db is not None
    r = await _run(ctx.db, payload.project_id, payload.run_id)
    names = await _names(ctx.db, {r.created_by})
    positions, _, _ = await _queue_positions([r.id] if r.status == "queued" else [])
    base = _out(r, names, positions)
    steps = (await ctx.db.execute(select(STEP.c.status, func.count()).where(
        STEP.c.run_id == r.id).group_by(STEP.c.status))).all()
    return schemas.TaskDetailOut(
        **base.model_dump(), stats=r.stats,
        step_counts={s: int(n) for s, n in steps},
    )


@service(
    perm="task:center:stop", effect="write", name="task_stop",
    description="停止排队/运行中的任务（复用 run_cancel 的域权限与取消旗）",
    http={"method": "POST", "path": "/task-center/tasks/{run_id}/stop", "tags": ["task"]},
)
async def task_stop(payload: schemas.TaskStopIn, ctx) -> schemas.TaskStopOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("task:center:stop")
    assert ctx.db is not None
    r = await _run(ctx.db, payload.project_id, payload.run_id)
    if r.status not in ACTIVE:
        raise ApiError("already_finished", "任务已结束（" + r.status + "），无需停止", 409,
                       {"run_id": r.id, "status": r.status})
    spec = REGISTRY.get("run_cancel")
    assert spec is not None
    out = await spec.handler(spec.model.model_validate({
        "project_id": payload.project_id, "run_id": payload.run_id,
    }), ctx)
    return schemas.TaskStopOut(ok=True, status=getattr(out, "status", r.status))


@service(
    perm="task:center:run", effect="write", name="task_rerun",
    description="按原任务类型重新执行（场景/UI 用例/ADB 用例；其余类型如实 422）",
    http={"method": "POST", "path": "/task-center/tasks/{run_id}/rerun", "tags": ["task"]},
)
async def task_rerun(payload: schemas.TaskRerunIn, ctx) -> schemas.TaskRerunOut:
    await ensure_project_access(ctx, payload.project_id)
    # D337：这里原本写 `task:center:rerun`——树上没有这一位（装饰器、权限树、前端按钮
    # 三处都是 `task:center:run`）。后果不是「严」而是「死」：角色编辑器里勾不到，
    # 内置模板靠 `*` 兜住所以看不出来，自定义角色永远拿不到重跑，一旦被拒就报一个
    # 界面上不存在的权限名。真正的执行能力在派发目标身上（scenario_run / ui_case_run /
    # adb_case_run 各自 ctx.require 自己域的 run 位），所以这行不需要第二把新钥匙。
    ctx.require("task:center:run")
    assert ctx.db is not None
    r = await _run(ctx.db, payload.project_id, payload.run_id)
    if r.subject_type == "scenario":
        spec = REGISTRY.get("scenario_run")
        # D384：重跑**不转发** r.env_id。run 行的 env_id 是「出生时请求的环境」快照、不参与
        # 执行（见 execution/models.py env_id 注释）。这里更硬的一条：taskcenter 的表名反射
        # 投影（本文件顶部 RUN = table(...)）只列 env_name、**没有 env_id** 列——`r.env_id`
        # 直接在 core row 上抛 AttributeError，场景重跑整条 500（latent，此前无测试走到这分支）。
        # 重跑应跟场景**当前**绑定走：scenario_run 缺省 payload.env_id 时取 s.env_id，恰是
        # 引擎真实读的那份。ui_case/adb_case 分支本就不带 env，scenario 与它们对齐。
        body = {"project_id": payload.project_id, "scenario_id": r.subject_id}
    elif r.subject_type == "ui_case":
        spec = REGISTRY.get("ui_case_run")
        body = {"project_id": payload.project_id, "case_id": r.subject_id}
    elif r.subject_type == "adb_case":
        spec = REGISTRY.get("adb_case_run")
        body = {"project_id": payload.project_id, "case_id": r.subject_id}
    else:
        raise ApiError("rerun_unsupported",
                       "该任务类型（" + r.subject_type + "）暂不支持从任务中心重跑", 422,
                       {"subject_type": r.subject_type})
    assert spec is not None
    out = await spec.handler(spec.model.model_validate(body), ctx)
    return schemas.TaskRerunOut(run_id=out.run_id, status=getattr(out, "status", "queued"))


@service(
    perm="task:center:stop", effect="write", name="task_batch_stop",
    description="批量停止排队/运行中的任务（逐条复用 run_cancel；已结束的跳过，缺 id 整批 404）",
    http={"method": "POST", "path": "/task-center/tasks/batch-stop", "tags": ["task"]},
)
async def task_batch_stop(payload: schemas.TaskBatchStopIn, ctx) -> schemas.TaskBatchStopOut:
    """D237：MS `/task/center/stop/batch` 的等价物。

    分账口径（与单条 stop 的差异写在前面，避免两处规则漂移）：
    1. **缺 id / 跨项目 id → 404 且整批零写入**（与 batch-update / batch-copy 同一把尺：
       请求里点到的东西有一半不存在时，不能悄悄只做存在的那半）。
    2. **已结束 / 已在取消中 → skipped**：单条 stop 对已结束回 409（用户点错了要告知），
       批量里这类行是选择集的常态（列表停在页上，任务自己跑完了），逐条 409 会让整批
       变成不可用；skip 计数 + `skipped_ids` 一样说清，不静默。
    3. **逐条失败不回滚**：每条 run_cancel 自己 commit（取消旗 + 队列摘除），批量不假装
       有跨行事务；`failed` 带 code/message，调用方按条处理。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("task:center:stop")
    assert ctx.db is not None
    ids = list(dict.fromkeys(payload.run_ids))  # 去重保序：同一 run 点两次只算一条
    rows = (await ctx.db.execute(select(RUN).where(
        RUN.c.project_id == payload.project_id, RUN.c.id.in_(ids)))).all()
    found = {r.id: r for r in rows}
    missing = [i for i in ids if i not in found]
    if missing:
        raise ApiError("not_found", "部分任务不存在，整批未停止", 404, {"run_ids": missing})
    spec = REGISTRY.get("run_cancel")
    assert spec is not None
    out = schemas.TaskBatchStopOut()
    for rid in ids:
        r = found[rid]
        if r.status not in ACTIVE or r.cancel_requested:
            out.skipped += 1
            out.skipped_ids.append(rid)
            continue
        try:
            await spec.handler(spec.model.model_validate(
                {"project_id": payload.project_id, "run_id": rid}), ctx)
        except ApiError as e:
            out.failed.append(schemas.TaskBatchFailure(
                run_id=rid, code=e.code, message=e.message))
            continue
        out.stopped += 1
        out.stopped_ids.append(rid)
    return out


async def _resolve_retention_days(ctx, requested: int | None) -> int:
    """保留期解析（§210.61.7）：显式 requested（正整数）用那个窗；缺省读全局 kv_setting
    `report_retention_days`（缺行/非 int 回落 90）。首刀 preview 的硬编码 90 换成此共享
    resolver，D381 缺省腿行为不变（kv 无行→90）。
    """
    if requested is not None:
        return requested
    val = (await ctx.db.execute(
        select(KV_SETTING.c.value).where(KV_SETTING.c.key == "report_retention_days")
    )).scalar()
    if isinstance(val, int):
        return val
    return _RETENTION_DEFAULT_DAYS


@service(
    perm="task:center:read", effect="read", name="retention_preview",
    description="报告保留期 dry-run：预览按当前保留期有多少终态 run 及其明细/制品将进冷表（不删除）",
    http={"method": "GET", "path": "/task-center/retention-preview", "tags": ["task"]},
)
async def retention_preview(payload: schemas.RetentionPreviewIn, ctx) -> schemas.RetentionPreviewOut:
    """D381 首刀：蓝图 §8.8 的保留期承诺只做**读侧预览**，不碰 kv_setting 也不删。

    三条口径（都钉在 test_d381_retention_preview.py）：
    - 「终态」用 schemas.TERMINAL（D386 的权威桶，不手抄词表）；queued/running 永不进
      保留期（它们没有 finished_at，就算误进 status 过滤也会被 cutoff 排除）。
    - 「将清理」= finished_at 早过 cutoff（cutoff = now - 保留期天）。finished_at 是
      **朴素 UTC**（execution/services.py:145 `now(UTC).replace(tzinfo=None)`），所以
      now 也取朴素 UTC 相减，两边同一时区域。
    - 明细/制品两条腿按「将清理的 run 集合」计数（蓝图 §8.8 删除面＝明细转冷表＋制品
      随保留期任务清），run 行本身、明细、制品三数各自报，调用方看清的是**代价**不是
      一个笼统的「N 条」。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("task:center:read")
    assert ctx.db is not None
    days = await _resolve_retention_days(ctx, payload.retention_days)
    now = datetime.now(UTC).replace(tzinfo=None)
    cutoff = now - timedelta(days=days)
    terminal = (RUN.c.status.in_(TERMINAL), RUN.c.project_id == payload.project_id)
    archive_pred = (*terminal, RUN.c.finished_at.is_not(None), RUN.c.finished_at < cutoff)
    total = int((await ctx.db.execute(
        select(func.count()).select_from(RUN).where(*terminal))).scalar_one() or 0)
    would = int((await ctx.db.execute(
        select(func.count()).select_from(RUN).where(*archive_pred))).scalar_one() or 0)
    archive = select(RUN.c.id).where(*archive_pred)
    # 明细/制品两条腿按「将清理的 run 集合」计数（蓝图 §8.8 删除面＝明细转冷表＋制品
    # 随保留期任务清）；标量子查询空时 IN () 在 MySQL 上不报错但 0 命中，仍各出 0。
    steps = int((await ctx.db.execute(
        select(func.count()).select_from(STEP).where(STEP.c.run_id.in_(archive)))).scalar_one() or 0)
    artifacts = int((await ctx.db.execute(
        select(func.count()).select_from(ARTIFACT).where(ARTIFACT.c.run_id.in_(archive)))).scalar_one() or 0)
    return schemas.RetentionPreviewOut(
        retention_days=days, cutoff=cutoff.isoformat(), terminal_total=total,
        would_archive=would, would_archive_steps=steps, would_archive_artifacts=artifacts,
        note="dry-run：仅预览将清理数量，不删除任何 run/明细/制品；删除需二次确认（第二刀）")


@service(
    perm="task:center:manage", effect="write", name="retention_cleanup",
    description="报告保留期真清理：某项目终态 run 超保留期→明细转冷表 run_archive＋删热表明细/制品＋提交后删盘字节",
    http={"method": "POST", "path": "/task-center/retention-cleanup", "tags": ["task"]},
)
async def retention_cleanup(payload: schemas.RetentionCleanupIn, ctx) -> schemas.RetentionCleanupOut:
    """D389 第二刀：首刀只读预览的那把尺＋真删除。蓝图 §8.8 三件事——
    ① 步骤明细转冷表 run_archive；② 明细删（热表 run_step_result/run_artifact）；
    ③ 报告列表与统计永久保留（run_record 行**不删**，§210.61.18 第 1/3 点）。

    搬删序＝一个 DB 事务（逐步骤行 insert 冷表→删两张热表→commit，任一步抛错整体回滚，
    热表/冷表不出「明细删了冷表没搬」的中间态），提交**之后**再 best-effort 删盘字节
    （磁盘 unlink 非事务、不可回滚，排 commit 后＝「DB 已一致落库，再尽力清盘」；越界 ref
    进 skipped_bad_ref 不删、不回滚，§210.61.6）。幂等靠「要搬的 run 集从热表选、但排除已
    进冷表的（run_id NOT IN run_archive）」：二次清理这些 run 被滤掉，报全 0（§210.61.8）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("task:center:manage")
    assert ctx.db is not None
    days = await _resolve_retention_days(ctx, payload.retention_days)
    now = datetime.now(UTC).replace(tzinfo=None)
    cutoff = now - timedelta(days=days)
    # 二次确认门：前端把「保留期预览」回执的保留期天数回填到执行钮，不符 409（防无差别删）。
    if payload.confirm_retention_days != days:
        raise ApiError("confirm_mismatch", "确认的保留期天数与实际解析值不符", 409,
                       {"expected": days, "got": payload.confirm_retention_days})
    # 要搬的 run 集：终态＋过 cutoff＋本项目＋尚未进冷表（NOT IN run_archive＝幂等）。
    arch_ids = select(RUN.c.id).where(
        RUN.c.status.in_(TERMINAL), RUN.c.project_id == payload.project_id,
        RUN.c.finished_at.is_not(None), RUN.c.finished_at < cutoff,
        RUN.c.id.not_in(select(RUN_ARCHIVE.c.run_id)),
    )
    arch_ids_l = list((await ctx.db.execute(arch_ids)).scalars().all())
    if not arch_ids_l:
        return schemas.RetentionCleanupOut(
            retention_days=days, cutoff=cutoff.isoformat(),
            note="无过保留期的未归档终态 run，未删除任何行/字节")
    # ① 逐步骤行搬冷表（照热表 run_step_result 步骤行取 10 列引用面，§210.61.17 fact4 逐列源覆盖）
    step_rows = (await ctx.db.execute(
        select(STEP).where(STEP.c.run_id.in_(arch_ids_l))))
    arch_inserts = [{
        "run_id": r.run_id, "step_key": r.step_key, "row_no": r.row_no, "kind": r.kind,
        "status": r.status, "parent_step_key": r.parent_step_key, "subject_name": r.subject_name,
        "attempts": r.attempts, "elapsed_ms": r.elapsed_ms, "row_total": r.row_total,
    } for r in step_rows.all()]
    if arch_inserts:
        await ctx.db.execute(insert(RUN_ARCHIVE).values(arch_inserts))
    archived_runs = len(arch_ids_l)
    # ② 删两张热表（run_step_result＋run_artifact；run_record 永久保留不删）
    res_steps = await ctx.db.execute(delete(STEP).where(STEP.c.run_id.in_(arch_ids_l)))
    archived_steps = res_steps.rowcount
    art_refs = (await ctx.db.execute(
        select(ARTIFACT.c.ref).where(ARTIFACT.c.run_id.in_(arch_ids_l)))).scalars().all()
    res_art = await ctx.db.execute(delete(ARTIFACT).where(ARTIFACT.c.run_id.in_(arch_ids_l)))
    archived_artifacts = res_art.rowcount
    # ③ 提交（搬冷＋删热是一个原子事务）
    await ctx.db.commit()
    # ④ 提交后 best-effort 删盘字节（§210.61.6 越界守卫：resolve 后 is_relative_to 根，坏 ref 不删）
    root = resolve_repo_path(get_settings().artifacts_dir).resolve()
    archived_artifact_files = 0
    skipped_bad_ref = 0
    for ref in art_refs:
        p = (root / ref).resolve()
        if not p.is_relative_to(root):
            skipped_bad_ref += 1
            continue
        if p.is_file():
            p.unlink()
            archived_artifact_files += 1
    return schemas.RetentionCleanupOut(
        retention_days=days, cutoff=cutoff.isoformat(),
        archived_runs=archived_runs, archived_steps=archived_steps,
        archived_artifacts=archived_artifacts,
        archived_artifact_files=archived_artifact_files, skipped_bad_ref=skipped_bad_ref,
        note=f"已按保留期归档 {archived_runs} run，删热表明细/制品/字节；越界 ref 已跳过 {skipped_bad_ref}")


@service(
    perm="system:info:update", effect="write", name="retention_set",
    description="全局报告保留期写入（系统级 kv_setting 单值，无项目作用域）",
    http={"method": "PUT", "path": "/task-center/retention", "tags": ["task"]},
)
async def retention_set(payload: schemas.RetentionSetIn, ctx) -> schemas.RetentionSetOut:
    """D389：保留期天数的全局单值写进 kv_setting（§210.61.7：kv_setting 无项目列＝系统级单值，
    门复用既有 system:info:update，不新增位）。两腿表名反射（缺行 insert、有行 update），守
    独立性契约不 import schedule 的 KvSetting ORM。端点**无 project_id** ⇒ build_ctx 给平台位
    （系统管理员 {"*"} 含 system:info:update，非管理员 {"auth:*"} 不含 ⇒ 403），不 ensure_project_access。
    insert 腿显式给 id/created_at/updated_at（0021 建表这三列无 server_default，§210.61.8 末条）。
    """
    ctx.require("system:info:update")
    assert ctx.db is not None
    days = payload.retention_days
    now = datetime.now(UTC).replace(tzinfo=None)
    key = "report_retention_days"
    existing = (await ctx.db.execute(
        select(KV_SETTING.c.value).where(KV_SETTING.c.key == key))).scalar()
    if existing is not None:
        await ctx.db.execute(update(KV_SETTING).where(KV_SETTING.c.key == key)
                             .values(value=days, updated_at=now))
    else:
        await ctx.db.execute(insert(KV_SETTING).values(id=new_id(), key=key, value=days,
                                                        created_at=now, updated_at=now))
    await ctx.db.commit()
    return schemas.RetentionSetOut(retention_days=days, source="kv_setting",
                                   note=f"全局保留期已写入 kv_setting（{days} 天）")

