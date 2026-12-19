"""定时任务服务面（§11.4.17，1E T1）：CRUD + next_5 预览 + schedule.fire 触发体。

四条这里特有的口径：
- **cron 校验的形状（2026-11-16 实测，覆盖任务原文「ValueError → 422」旧口径）**：
  `crontab(*cron.split())` 单独用不够——① 4 段串（"0 2 * *"）被 celery 静默补位成
  5 段照收（用户写错段数会入库成一个「没打算要」的排期），所以段数必须自己数；
  ② 6 段带秒抛的是 TypeError（crontab.__init__() takes from 1 to 6 positional…）不是
  ValueError，只 except ValueError 会让它变 500。校验器 = 先 `len(parts) != 5 → 422`，
  再 `except (ValueError, TypeError)` 落 422 带 crontab 原话。
- **可见性显式按 project_id 过滤**：schedule_task 没有 project_public 列，
  shared/visibility 的 getattr(row, "project_public", True) 喂它会得到「每行都公开」
  （0018 静默失效教训，models.py docstring 同批记账）——本模块一律不喂 visibility。
- **subject_type 白名单（D30 只放 scenario；D226 增 plan；D229 增 plan_report；D366 增 perf_case）**，
  白名单在这里把守（显式拒绝不静默改值）。plan 分支的语义：到点把计划里每条可投递关联
  经 `plan_execute` 派发（REGISTRY 按名取，不横向 import testplan），回执带
  submitted/skipped 计数；plan_report 分支：到点经 `plan_report_create` 生成一份计划报告
  快照并推任务绑定渠道（报告订阅），回执带 report_id/计数/逐渠道结果。计划类主体
  都没有任务级环境可绑（每条关联各自带 env），带 env_id 的 plan 任务 422。
- **fire 体跨模块取数走表名 SQL**（R28 先例，同 notify 的引用检测）：scenario 名、
  创建者、环境名都不 import 领域模块——契约 1 由 lint-imports 白纸黑字守着。
  run 行的构造用 execution.services.new_run：execution 是底座（契约 4 只禁
  execution→modules 反向），正向 import 与 scenario 同款合法。
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from celery.schedules import crontab
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.pool import NullPool

from app.core.config import get_settings
from app.core.db import new_id
from app.core.errors import ApiError, OkOut, Page, paginate, paginate_page
from app.core.service import (
    ServiceResult,
    ctx_from_actor,
    ensure_project_access,
    notify_report,
    service,
    write_audit,
)
from app.modules.execution.services import new_run
from app.modules.schedule import schemas

# 校验闸/预览/展示日历的单一只在 cron.py（service 与 beat 共用一把尺；段序坑见其 docstring）
from app.modules.schedule.cron import DISPLAY_TZ, crontab_of, next_fire_times
from app.modules.schedule.models import ScheduleTask
from app.shared.filter_registry import FieldDecl, ListViewFilter, register

# D240：定时任务页高级搜索（D47-a 三件套铺到本页）。白名单只收 schedule_task 上
# **真实存在且用户看得懂**的列：
# - `subject_id` 不进：页面「主体」列画的是对象名（查名单），不是 id；按 id 筛等于给
#   用户一个看不见的值开口子（task_center 同尺）。
# - `last_run` / `notify_channel_ids` 是 JSON 回执/引用列：没有稳定的标量比较语义，
#   摆成可筛字段只会得到「选了没反应」的假筛选项。
# - `project_id` 是取数机制参数，由 ensure_project_access 管，不能当业务筛选项。
# - `id` 不进：Ctrl+K ?q=<id> 直达已覆盖「找某一条」，再开一个筛口只会出现两套镜像。
SCHEDULE_LIST_FILTER = ListViewFilter(
    view_type="schedule",
    label="定时任务",
    fields={
        "name": FieldDecl(ScheduleTask.name, "text", "任务名称", nullable=False),
        "subject_type": FieldDecl(ScheduleTask.subject_type, "enum", "主体类型", nullable=False),
        "cron": FieldDecl(ScheduleTask.cron, "text", "cron 表达式", nullable=False),
        "enabled": FieldDecl(ScheduleTask.enabled, "number", "启用（1/0）", nullable=False),
        "env_id": FieldDecl(ScheduleTask.env_id, "id", "环境"),
        "consecutive_failures": FieldDecl(ScheduleTask.consecutive_failures, "number",
                                          "连续失败次数", nullable=False),
        "created_by": FieldDecl(ScheduleTask.created_by, "id", "创建人"),
        "updated_by": FieldDecl(ScheduleTask.updated_by, "id", "更新人"),
        "created_at": FieldDecl(ScheduleTask.created_at, "time", "创建时间", nullable=False),
        "updated_at": FieldDecl(ScheduleTask.updated_at, "time", "更新时间", nullable=False),
    },
    # cron 表达式不进去：没人按 "0 3 * * *" 找任务。
    keyword_fields=("name",),
)
register(SCHEDULE_LIST_FILTER)

# D30 白名单原只允许 scenario；D226 增 plan（计划定时执行）；D229 增 plan_report
# （定时生成计划报告 = MS 的「报告订阅」：到点生成快照并推绑定渠道）；D366 增 perf_case
# （定时压测：到点投 perf_case.run，run 行在 worker 体内才落，故无前置 run_id）；
# D345 增 openapi_sync（OpenAPI 在线同步源到点拉取：走 api_test 的 openapi_sync_run 引擎，
# 经 REGISTRY 按名调，schedule 不反向 import api_test——契约 1，见 §145）。
# 表列是复数语义，服务面收窄。
SUBJECT_TYPES = ("scenario", "plan", "plan_report", "perf_case", "ui_case", "ui_scenario", "openapi_sync", "retention_cleanup", "report_email")
# 主体类型 → 展示名（422 文案与回执共用；与 SUBJECT_TYPES 同步由下面的 assert 钉住）。
SUBJECT_LABELS = {"scenario": "场景", "plan": "测试计划", "plan_report": "计划报告",
                  "perf_case": "性能", "ui_case": "UI 用例", "ui_scenario": "UI 场景",
                  "openapi_sync": "OpenAPI同步", "retention_cleanup": "保留期清理",
                  "report_email": "企业邮件报告"}
assert frozenset(SUBJECT_LABELS) == frozenset(SUBJECT_TYPES)


def _check_cron(cron: str) -> crontab:
    """5 段式硬校验 → 返回 crontab 对象（实现与三条实测坑的单一只在 cron.py：
    段数闸、异常形状 (ValueError, TypeError)、**关键字段序**——celery 位置参数序是
    分 时 **周 日** 月，`crontab(*parts)` 会把「0 2 * * 1」（每周一）错排成每年 1 号）。"""
    return crontab_of(cron)


def _check_subject_type(subject_type: str) -> None:
    if subject_type not in SUBJECT_TYPES:
        raise ApiError("validation_failed",
                       "定时任务主体" + "、".join(
                           k + "（" + v + "）" for k, v in SUBJECT_LABELS.items())
                       + "，只能取其中之一，收到：" + subject_type,
                       422, {"subject_type": subject_type, "allowed": list(SUBJECT_TYPES)})


def _check_env_binding(subject_type: str, env_id: str | None) -> None:
    """计划类主体不绑环境：计划内每条关联各自带 env（只有 scenario 有任务级环境）。

    plan_report 同理：报告是计划的状态快照，环境由关联行各自决定。显式 422 而不是
    静默丢弃——收下一个永远不会被读的 env_id，等于给用户一个「绑了环境」的假象
    （判据 1：有写入方、没有真相）。
    """
    # 计划类子集（S2 门扫的是 `subject_type in (字面量元组)`，勿把 openapi_sync / retention_cleanup
    # 塞进这元组——它们不是「计划类」，只是同样不读任务级 env，一律用裸 `==`（S2 只收 In 比较，
    # 裸 == 对它不可见，与 openapi_sync 同法）。
    if (subject_type in ("plan", "plan_report") or subject_type == "openapi_sync"
            or subject_type == "retention_cleanup"
            or subject_type == "report_email") and env_id:
        raise ApiError("validation_failed",
                       "测试计划任务不绑定环境（计划内每条关联各自带环境），请清空 env_id",
                       422, {"subject_type": subject_type, "env_id": env_id})


def _out(row: ScheduleTask) -> schemas.TaskOut:
    return schemas.TaskOut(
        id=row.id, project_id=row.project_id, name=row.name,
        subject_type=row.subject_type, subject_id=row.subject_id, cron=row.cron,
        env_id=row.env_id, enabled=row.enabled,
        notify_channel_ids=list(row.notify_channel_ids or []),
        last_run=row.last_run, consecutive_failures=row.consecutive_failures,
        created_at=_iso(row.created_at), updated_at=_iso(row.updated_at),
    )


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


async def _task(db: AsyncSession, project_id: str, task_id: str) -> ScheduleTask:
    """按 (id, project_id) 双条件取行——跨项目同 id 与不存在同 404，不泄露存在性。"""
    row = (await db.execute(select(ScheduleTask).where(
        ScheduleTask.id == task_id, ScheduleTask.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "定时任务不存在", 404, {"task_id": task_id})
    return row


# ── next_5 预览（§11.4.17 抽屉「预览未来 5 次」，读未落库草稿也算） ──────────────
#
# 算法（start+ffwd 直取 celery 的「ref 之后第一次」+ fire+1s 推进参考点，单调性由构造
# 保证）与它的两条实测坑住在 cron.next_fire_times——与 beat 的读表共用同一把尺，不抄第二份。


def _parse_base(raw: str | None) -> datetime:
    """预览参考点：缺省=当前 UTC；ISO 串——naive 视为 UTC（库内存储约定），aware 尊重偏移。"""
    if not raw:
        return datetime.now(UTC)
    try:
        dt = datetime.fromisoformat(raw)
    except ValueError as e:
        raise ApiError("validation_failed", "base 必须是 ISO 8601 时刻：" + raw, 422,
                       {"base": raw}) from e
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt


# ── CRUD（perm 三段式 schedule:task:*，读类 :read 结尾——READONLY glob 尺） ──────


@service(
    perm="schedule:task:create", effect="write", name="schedule_task_create",
    description="创建定时任务（cron 入库前 5 段校验，非法 422 带 crontab 原话；"
                "subject_type 支持 scenario / plan / plan_report / perf_case，计划类主体不绑任务级"
                "环境——D226/D229）",
    http={"method": "POST", "path": "/schedule-tasks", "tags": ["schedule"], "status": 201},
    tool=False, resident=False,
)
async def schedule_task_create(payload: schemas.TaskCreateIn, ctx) -> schemas.TaskOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("schedule:task:create")
    assert ctx.db is not None
    _check_cron(payload.cron)
    _check_subject_type(payload.subject_type)
    _check_env_binding(payload.subject_type, payload.env_id)
    if payload.subject_type == "retention_cleanup":
        # D390：到点以创建者身份跑保留期清理（REGISTRY 调 taskcenter 的 retention_cleanup，需
        # task:center:manage）。创建者必须现在就持该位——否则到点 fire 才 403 空转，用户无从察觉。
        # 建侧当场 require，把「到点没权」提前成「建时没权」。
        ctx.require("task:center:manage")
    row = ScheduleTask(
        project_id=payload.project_id, name=payload.name,
        subject_type=payload.subject_type, subject_id=payload.subject_id,
        cron=payload.cron, env_id=payload.env_id, enabled=payload.enabled,
        notify_channel_ids=list(payload.notify_channel_ids),
        created_by=ctx.user_id, updated_by=ctx.user_id,
    )
    ctx.db.add(row)
    await ctx.db.commit()
    return _out(row)


@service(
    perm="schedule:task:read", effect="read", name="schedule_task_list",
    description="列出项目内定时任务（显式按 project_id 过滤——表无 project_public 列，"
                "不许喂 visibility 助手；enabled 可选过滤；filter 高级搜索条件组，D240）",
    http={"method": "GET", "path": "/schedule-tasks", "tags": ["schedule"]},
    resident=False,
)
async def schedule_task_list(payload: schemas.TaskListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("schedule:task:read")
    assert ctx.db is not None
    # 可见性尺：表上没有 project_public，visible_clause 会按「每行公开」放行——
    # 这里必须显式 project_id 过滤（models.py docstring 同款记账）。
    stmt = select(ScheduleTask).where(ScheduleTask.project_id == payload.project_id)
    if payload.enabled is not None:
        stmt = stmt.where(ScheduleTask.enabled == payload.enabled)
    # D240：高级搜索条件组是同一个 WHERE 里的一整个谓词（OR 组自带括号），与 enabled
    # 快捷轴 AND；放在 order_by 之前，翻页接着筛出来的集合走。
    stmt = stmt.where(SCHEDULE_LIST_FILTER.parse(payload.filter))
    stmt = stmt.order_by(ScheduleTask.id)
    # D47-b：cursor 与 current 二选一（同 report_list）。「我在哪」的两套真相一起到场
    # 是调用方的 bug，静默择一会把错位藏进翻页里，所以大声 400，不静默。
    if payload.current is not None and payload.cursor is not None:
        raise ApiError("bad_request", "cursor 与 current 只能给一个", 400,
                       {"cursor": payload.cursor, "current": payload.current})
    if payload.current is not None:
        # 页码模式在同一个已排序 stmt 上 OFFSET：ORDER BY 与键集模式逐字同一条
        # （ScheduleTask.id，判据 5——两制各排各的就不是同一份列表）。
        page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    else:
        page = await paginate(ctx.db, stmt, cursor_col=ScheduleTask.id, row_key=lambda r: r.id,
                              cursor=payload.cursor, size=payload.size)
    # total 透传（D47-b）：键集路径 page.total 恒 None → _dump 不写这个键，现有消费方
    # 的响应逐字节不变；页码路径把筛选后总数带给页脚。
    return Page(items=[_out(r) for r in page.items], next_cursor=page.next_cursor,
                total=page.total)


@service(
    perm="schedule:task:read", effect="read", name="schedule_task_get",
    description="获取单个定时任务（含 last_run 回执与连续失败计数）",
    http={"method": "GET", "path": "/schedule-tasks/{task_id}", "tags": ["schedule"]},
    resident=False,
)
async def schedule_task_get(payload: schemas.TaskGetIn, ctx) -> schemas.TaskOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("schedule:task:read")
    assert ctx.db is not None
    return _out(await _task(ctx.db, payload.project_id, payload.task_id))


@service(
    perm="schedule:task:update", effect="write", name="schedule_task_update",
    description="更新定时任务（cron 改动同样过 5 段校验；enabled 开关即启停调度）",
    http={"method": "PATCH", "path": "/schedule-tasks/{task_id}", "tags": ["schedule"]},
    tool=False, resident=False,
)
async def schedule_task_update(payload: schemas.TaskUpdateIn, ctx) -> schemas.TaskOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("schedule:task:update")
    assert ctx.db is not None
    row = await _task(ctx.db, payload.project_id, payload.task_id)
    # 先全量校验后落值：一条非法字段不许把行改成半新半旧
    if payload.cron is not None:
        _check_cron(payload.cron)
    if payload.subject_type is not None:
        _check_subject_type(payload.subject_type)
    # 环境校验看「改完之后的类型」（改类型与环境一起提交也要被拦）；不看 payload 单项。
    next_type = payload.subject_type or row.subject_type
    _check_env_binding(next_type, payload.env_id)
    if payload.name is not None:
        row.name = payload.name
    if payload.subject_type is not None:
        row.subject_type = payload.subject_type
        if payload.subject_type in ("plan", "plan_report"):
            # 切到计划类主体：旧的场景级环境对新主体没有意义，显式清掉（GET 即刻可见，
            # 不是留一个孤儿 env_id 让读面各自猜）。PATCH 无法用 null 解绑，所以清空
            # 必须由这里做——先校验后落值，非法提交不会走到这行。
            row.env_id = None
    if payload.subject_id is not None:
        row.subject_id = payload.subject_id
    if payload.cron is not None:
        row.cron = payload.cron
    if payload.env_id is not None:
        row.env_id = payload.env_id
    if payload.enabled is not None:
        row.enabled = payload.enabled
    if payload.notify_channel_ids is not None:
        row.notify_channel_ids = list(payload.notify_channel_ids)
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return _out(row)


@service(
    perm="schedule:task:delete", effect="destructive", name="schedule_task_delete",
    description="删除定时任务（调度真相在读表侧，删行即停排——无本地状态要清理）",
    http={"method": "POST", "path": "/schedule-tasks/{task_id}/delete", "tags": ["schedule"]},
    tool=False, resident=False,
)
async def schedule_task_delete(payload: schemas.TaskGetIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("schedule:task:delete")
    assert ctx.db is not None
    row = await _task(ctx.db, payload.project_id, payload.task_id)
    await ctx.db.delete(row)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="schedule:task:update", effect="write", name="schedule_task_run_now",
    description="手动「立即触发一次」定时任务（§145.2 缺口 1）：复用 fire_task 的按类型派发"
                "（不复制 if 链＝第二份真相，§145.3.2）；回执＝本次触发的 last_run 形状",
    http={"method": "POST", "path": "/schedule-tasks/{task_id}/run-now", "tags": ["schedule"]},
    tool=False, resident=False,
)
async def schedule_task_run_now(payload: schemas.TaskRunNowIn, ctx) -> schemas.TaskRunNowOut:
    # 权限体（现成位，不新开——零权限迁移）+ 数据门；派发复用 fire_task 本体。
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("schedule:task:update")
    assert ctx.db is not None
    await _task(ctx.db, payload.project_id, payload.task_id)  # 行存在性（404 早报，不带进 fire）
    receipt = await fire_task(payload.task_id)
    return schemas.TaskRunNowOut(ok=bool(receipt.get("ok")), receipt=receipt)


@service(
    perm="schedule:task:read", effect="read", name="schedule_task_next_5",
    description="预览未来 5 次触发时刻（§11.4.17 抽屉：保存前也能算——读草稿 cron 不落库；"
                "UTC 进 Shanghai 日历出，5 个时刻严格递增；cron 非法同样 422）",
    http={"method": "POST", "path": "/schedule-tasks/next-5", "tags": ["schedule"]},
    resident=False,
)
async def schedule_task_next_5(payload: schemas.Next5In, ctx) -> schemas.Next5Out:
    # payload 带 project_id → build_ctx 走项目权限门；预览是读类动作，perm 以 :read 结尾
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("schedule:task:read")
    base = _parse_base(payload.base)
    times = next_fire_times(payload.cron, base)
    return schemas.Next5Out(
        cron=payload.cron,
        times=[t.astimezone(DISPLAY_TZ).isoformat() for t in times],
    )


# ── schedule.fire 触发体（worker 任务体在任务体内 import 这里；R142/R144） ────────
#
# 语义（计划 R144）：定时触发没有人格化操作者——审计 entry="schedule"、user_id NULL、
# action="schedule_task.run"；run 行的 actor = 任务创建者快照（engine 的 api_case/环境
# 解析以创建者身份过权限门，创建者已删除时 actor=None，engine 有「缺少发起人身份」
# 的人话报错兜底）。零执行逻辑：建 run 行 + send_task "scenario.run" + 回执落 last_run。
#
# 跨模块取数全走表名 SQL（R28 先例，同 notify 引用检测）：scenario/environment/app_user
# 一张都不 import——契约 1 白纸黑字，lint-imports 守着。

FIRE_TASK_NAME = "schedule.fire"
SCENARIO_RUN_TASK_NAME = "scenario.run"
# D366：性能用例定时执行。投递口认得 worker 登记的 perf_case.run 任务名（amain_perf_case
# 在任务体内领 project_id + case_id 真压测落 perf_run）。与 scenario.run 同为「按名字投」
# （R42：不 import 任务对象），区别是它不领已建 run 行，perf 的 run 行在 worker 体内才落。
PERF_CASE_RUN_TASK_NAME = "perf_case.run"
# MeterSphere 复刻 W1：UI 用例定时执行（worker 侧 ui_case.run 任务，见 app/worker.py）。
UI_CASE_RUN_TASK_NAME = "ui_case.run"
# UI 场景定时执行：worker 侧同名任务 ui_scenario.run（与 debug_services.
# UI_SCENARIO_RUN_TASK_NAME 逐字相等，跨模块键）。
UI_SCENARIO_RUN_TASK_NAME = "ui_scenario.run"


def _celery_client():
    """按名字投递用的惰性 Celery 客户端（形状同 orchestration._celery_client）。

    不复用 app.worker.celery_app：schedule 模块 import 它等于把 worker 的整条依赖链
    拖进来（且测试要能换成 spy——fire 的投递必须可 monkeypatch）。
    """
    from celery import Celery

    s = get_settings()
    c = Celery("testpilot-schedule", broker=s.redis_url, backend=s.redis_url)
    c.conf.update(task_serializer="json", accept_content=["json"],
                  broker_transport_options={"max_retries": 0})
    return c


def _task_session():
    """一副 NullPool 引擎用完即弃（形状同 orchestration._task_session）。

    solo 池每任务一个 asyncio.run、pytest 每用例一个新循环——asyncmy 连接绑死首次
    使用的 loop，全局 sessionmaker 的连接池跨循环必炸 "attached to a different loop"。
    """
    eng = create_async_engine(get_settings().db_url, poolclass=NullPool)
    return eng, async_sessionmaker(bind=eng, expire_on_commit=False, autoflush=False,
                                   class_=AsyncSession)


async def _scenario_brief(db: AsyncSession, project_id: str,
                          scenario_id: str) -> tuple[str, str] | None:
    """场景名 + status（表名 SQL，不 import scenario）；行不存在 → None。"""
    row = (await db.execute(
        text("SELECT name, status FROM scenario WHERE id=:s AND project_id=:p"),
        {"s": scenario_id, "p": project_id})).first()
    return (str(row[0]), str(row[1])) if row is not None else None


async def _perf_case_brief(db: AsyncSession, project_id: str,
                           case_id: str) -> tuple[str, str] | None:
    """性能用例名 + status（表名 SQL，不 import performance，R28 先例同 _scenario_brief）。

    status 只有 normal/recycled 两态（perf_case 与 api_case 同款）：回收态「既存在也没删」，
    与「不存在」是两件真事各说各的（fire 腿据此把两态分开口径，同 scenario 腿 :597）。
    """
    row = (await db.execute(
        text("SELECT name, status FROM perf_case WHERE id=:c AND project_id=:p"),
        {"c": case_id, "p": project_id})).first()
    return (str(row[0]), str(row[1])) if row is not None else None


async def _precreate_perf_run(db: AsyncSession, project_id: str, case_id: str,
                              case_name: str, created_by: str | None) -> str:
    """预建一条 status="queued" 的 perf_run 行，返回 run_id（raw SQL，R28 表名先例）。

    为什么 raw SQL 而不是 import PerfRun：契约 1——schedule 不许横向 import performance。
    这条行是 fire 腿投递前的「认领锚点」：worker 的 amain_perf_case 按 run_id 认领它
    （queued→running→终态），与 perf_case_run HTTP 入口预建同款（services._enqueue_perf_case）。
    列与 PerfRun 模型逐一对齐：所有 NOT NULL 列给值（指标列 0 占位，终态由 worker 回写），
    时间戳存 UTC naive（UtcDateTime.process_bind_param 的口径，不用 NOW()——它跟会话时区走）。
    """
    run_id = new_id()
    now = datetime.now(UTC).replace(tzinfo=None)  # UTC naive：对齐 UtcDateTime 的存储口径
    await db.execute(
        text(
            "INSERT INTO perf_run (id, project_id, case_id, case_name, status, "
            "total_requests, success, failed, error, avg_ms, min_ms, max_ms, "
            "p50_ms, p90_ms, p95_ms, p99_ms, rps, error_rate, duration_seconds, "
            "actual_seconds, concurrency, env_id, created_by, trigger_source, "
            "request_stats, error_log, config_snapshot, created_at, updated_at) "
            "VALUES (:id, :p, :c, :cn, 'queued', 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, "
            "0, 0, 0, 0, 0, :env, :by, 'schedule', NULL, NULL, NULL, :now, :now)"
        ),
        # trigger_source 写死 'schedule'：本函数**只**被定时任务的 fire 腿调用
        # （D593 前置）。它是认领锚点的预建点，不是通用建 run 的口——界面上点执行那条腿
        # 走 performance.services._enqueue_perf_case 写 manual。两边各写自己那一档，
        # 不做成参数：做成参数就多一条能传错的路，而这里的来源是调用点唯一确定的事实。
        {"id": run_id, "p": project_id, "c": case_id, "cn": case_name,
         "env": None, "by": created_by, "now": now})
    return run_id


async def _ui_case_brief(db: AsyncSession, project_id: str,
                         case_id: str) -> tuple[str, str] | None:
    """UI 用例名 + status（表名 SQL，不 import ui_test，R28 先例同 _scenario_brief）。

    status 只有 normal/recycled 两态（ui_case/models.py）：回收态「既存在也没删」，
    与「不存在」是两件真事各说各的（fire 腿据此把两态分开口径，同 scenario 腿）。
    """
    row = (await db.execute(
        text("SELECT name, status FROM ui_case WHERE id=:c AND project_id=:p"),
        {"c": case_id, "p": project_id})).first()
    return (str(row[0]), str(row[1])) if row is not None else None


async def _ui_scenario_brief(db: AsyncSession, project_id: str,
                             scenario_id: str) -> tuple[str, str] | None:
    """UI 场景名 + status（表名 SQL，不 import ui_test；口径同 _ui_case_brief）。"""
    row = (await db.execute(
        text("SELECT name, status FROM ui_scenario WHERE id=:s AND project_id=:p"),
        {"s": scenario_id, "p": project_id})).first()
    return (str(row[0]), str(row[1])) if row is not None else None


async def _env_name(db: AsyncSession, project_id: str, env_id: str) -> str | None:
    row = (await db.execute(
        text("SELECT name FROM environment WHERE id=:e AND project_id=:p"),
        {"e": env_id, "p": project_id})).scalar_one_or_none()
    return str(row) if row is not None else None


# D345：OpenAPI 在线同步源 brief（表名 SQL，不 import api_test，R28 先例同 _scenario_brief）。
OPENAPI_SYNC_SERVICE = "openapi_sync_run"

# D390：报告保留期清理（MS CLEAN_UP_REPORT）——经 REGISTRY 按名调 taskcenter 的
# retention_preview/retention_cleanup，schedule 不横向 import taskcenter（契约 1，
# 与 OPENAPI_SYNC_SERVICE 同法：本地字符串常量 → REGISTRY.get，独立 ④ 4 kept/0 broken 保持）。
RETENTION_PREVIEW_SERVICE = "retention_preview"
RETENTION_CLEANUP_SERVICE = "retention_cleanup"


async def _sync_source_brief(db: AsyncSession, project_id: str,
                             source_id: str) -> str | None:
    """同步源的 url（表名 SQL 读 api_sync_source）；行不存在 → None。"""
    row = (await db.execute(
        text("SELECT url FROM api_sync_source WHERE id=:s AND project_id=:p"),
        {"s": source_id, "p": project_id})).first()
    return str(row[0]) if row is not None else None


async def _creator_actor(db: AsyncSession, created_by: str | None) -> dict | None:
    """创建者身份快照（表名 SQL 读 app_user）；创建者已删除 → None（engine 兜底报错）。

    perms 口径复刻 build_ctx：系统管理员 {"*"}，其余给空集——引擎服务里的
    ensure_project_access 会按 (user, project) 现查重填，这里伪造权限集就是撒谎。
    """
    if not created_by:
        return None
    row = (await db.execute(
        text("SELECT name, is_system_admin FROM app_user WHERE id=:u"),
        {"u": created_by})).first()
    if row is None:
        return None
    is_admin = bool(row[1])
    return {"user_id": created_by, "user_name": str(row[0]),
            "is_system_admin": is_admin, "perms": ["*"] if is_admin else [],
            "entry": "schedule"}


async def update_last_run(db: AsyncSession, row: ScheduleTask | None, receipt: dict) -> None:
    """回执落 last_run（计划 T1「update_last_run 回执」；flush 不 commit，时机归调用方）。"""
    if row is None:
        return
    row.last_run = receipt


# ── D226：plan 主体的 fire 支路 ────────────────────────────────────────────────
#
# 语义：到点把计划整批投递一遍，投递面**复用 plan_execute**（testplan 的 @service），
# 经 REGISTRY 按名取——schedule 不横向 import testplan（契约 1），也不抄一份逐条派发
# 逻辑（两套判定 = 两份会各自漂移的真相）。计划级不建外层 run：计划执行是 N 条子 run
# 的聚合，run_record 没有 plan 主体类型；回执里带 submitted/skipped 计数。

PLAN_EXECUTE_SERVICE = "plan_execute"


async def _plan_brief(db: AsyncSession, project_id: str,
                      plan_id: str) -> tuple[str, bool] | None:
    """计划名 + archived（表名 SQL，不 import testplan）；行不存在 → None。"""
    row = (await db.execute(
        text("SELECT name, archived FROM plan_record WHERE id=:p AND project_id=:proj"),
        {"p": plan_id, "proj": project_id})).first()
    return (str(row[0]), bool(row[1])) if row is not None else None


async def _fire_plan(db: AsyncSession, *, task_id: str, project_id: str,
                     plan_id: str, created_by: str | None) -> dict[str, Any]:
    """计划任务到点触发：校验计划 → 以创建者身份调 plan_execute → 回执落 last_run。"""
    fresh = datetime.now(UTC).isoformat()
    brief = await _plan_brief(db, project_id, plan_id)
    reason: str | None = None
    actor = None
    out = None
    if brief is None:
        reason = "计划不存在，未投递"
    elif brief[1]:
        reason = "计划已归档，未投递——归档是终态，请改绑别的计划"
    else:
        actor = await _creator_actor(db, created_by)
        if actor is None:
            reason = "任务创建者已删除，无法以创建者身份投递"
    if reason is None:
        from app.core.registry import REGISTRY

        spec = REGISTRY.get(PLAN_EXECUTE_SERVICE)
        if spec is None:  # pragma: no cover - create_app 后必然在册
            reason = PLAN_EXECUTE_SERVICE + " 未注册（服务尚未初始化完成）"
        else:
            ctx = ctx_from_actor(actor, db)
            try:
                out = await spec.handler(
                    spec.model.model_validate({"project_id": project_id, "plan_id": plan_id}), ctx)
            except ApiError as e:
                reason = e.message
            except Exception as e:  # noqa: BLE001 - 回执必须说得出话，worker 不许炸红
                reason = "计划执行派发失败：" + str(e)[:180]
    if out is None:
        receipt: dict[str, Any] = {"ok": False, "reason": reason, "fired_at": fresh}
        diff = {"task_id": task_id, "subject_type": "plan", "plan_id": plan_id, "error": reason}
    else:
        receipt = {"ok": True, "plan_id": plan_id, "submitted": out.submitted,
                   "skipped": out.skipped, "fired_at": fresh}
        diff = {"task_id": task_id, "subject_type": "plan", "plan_id": plan_id,
                "submitted": out.submitted, "skipped": out.skipped}
    row = await db.get(ScheduleTask, task_id)
    await update_last_run(db, row, receipt)
    await write_audit(db, user_id=None, action="schedule_task.run", target=project_id,
                      ok=bool(receipt["ok"]), diff=diff, entry="schedule")
    await db.commit()
    return receipt


# ── D229：plan_report 主体的 fire 支路（定时生成计划报告 = 报告订阅） ─────────────
#
# 语义：到点把计划**当下的状态**做成一份报告快照（plan_report_create），再把摘要推给
# 任务绑定的通知渠道（notify_report 走 core 钩子，schedule 不 import notify）。
# 三条判断：
#  1. **生成复用 plan_report_create**（REGISTRY 按名取）：报告与实时状态同一份口径是
#     那条服务的既有保证；这里另写一份取数 = 第二份会漂移的真相。
#  2. **归档计划照样出报告**（与 plan_report_create 判断 3 逐字同源）：归档封的是
#     「继续执行它」，不封「给它的历史出凭证」——所以 plan 任务 409 的规则不搬到这。
#  3. **报告先成立、通知后发生**：报告行已 commit 才调钩子；通知失败只体现在回执
#     channels/notified 上，不会把「报告没生成」这种假话写进 last_run。

PLAN_REPORT_SERVICE = "plan_report_create"
# G30（W2 dev-report）：企业邮件报告定时发送服务（analysis 域，http=None 只给 schedule 派发）。
REPORT_EMAIL_SEND_SERVICE = "analysis_report_email_send"


async def _fire_report(db: AsyncSession, *, task_id: str, project_id: str, plan_id: str,
                       created_by: str | None,
                       channel_ids: list[str]) -> dict[str, Any]:
    """计划报告任务到点触发：校验计划 → 以创建者身份生成报告 → 推渠道 → 回执落 last_run。"""
    fresh = datetime.now(UTC).isoformat()
    brief = await _plan_brief(db, project_id, plan_id)
    reason: str | None = None
    actor = None
    out = None
    if brief is None:
        reason = "计划不存在，未生成报告"
    else:
        actor = await _creator_actor(db, created_by)
        if actor is None:
            reason = "任务创建者已删除，无法以创建者身份生成报告"
    if reason is None:
        from app.core.registry import REGISTRY

        spec = REGISTRY.get(PLAN_REPORT_SERVICE)
        if spec is None:  # pragma: no cover - create_app 后必然在册
            reason = PLAN_REPORT_SERVICE + " 未注册（服务尚未初始化完成）"
        else:
            ctx = ctx_from_actor(actor, db)
            try:
                out = await spec.handler(
                    spec.model.model_validate({"project_id": project_id, "plan_id": plan_id}), ctx)
            except ApiError as e:
                reason = e.message
            except Exception as e:  # noqa: BLE001 - 回执必须说得出话，worker 不许炸红
                reason = "报告生成失败：" + str(e)[:180]
    if out is None:
        receipt: dict[str, Any] = {"ok": False, "reason": reason, "fired_at": fresh}
        diff: dict[str, Any] = {"task_id": task_id, "subject_type": "plan_report",
                                "plan_id": plan_id, "error": reason}
    else:
        # 报告已 commit（plan_report_create 的「大声失败」事务边界）：从这里往下，
        # 无论通知成什么样，回执都必须说「报告生成了」。
        report = {"id": out.id, "plan_id": plan_id, "plan_name": brief[0], "name": out.name,
                  "status": out.status, "total": out.total, "passed": out.passed,
                  "failed": out.failed, "executed": out.executed,
                  "not_executed": out.not_executed, "pass_rate": out.pass_rate,
                  "execute_rate": out.execute_rate}
        channels = await notify_report(db, project_id=project_id, report=report,
                                       channel_ids=channel_ids)
        notified = any(bool(c.get("ok")) for c in channels)
        receipt = {"ok": True, "plan_id": plan_id, "report_id": out.id,
                   "report_name": out.name, "status": out.status, "total": out.total,
                   "passed": out.passed, "failed": out.failed,
                   "executed": out.executed, "not_executed": out.not_executed,
                   "notified": notified, "channels": channels, "fired_at": fresh}
        if not channel_ids:
            receipt["reason"] = "未绑定通知渠道"
        elif not channels:
            # 绑了渠道却零回执 = 通知钩子自身异常（core.notify_report 吞异常后返回 []）：
            # 不许冒充「未绑定通知渠道」，报告仍是真生成的。
            receipt["reason"] = "通知发送异常（已记日志），报告已生成"
        diff = {"task_id": task_id, "subject_type": "plan_report", "plan_id": plan_id,
                "report_id": out.id, "total": out.total, "passed": out.passed,
                "notified": notified}
    row = await db.get(ScheduleTask, task_id)
    await update_last_run(db, row, receipt)
    await write_audit(db, user_id=None, action="schedule_task.run", target=project_id,
                      ok=bool(receipt["ok"]), diff=diff, entry="schedule")
    await db.commit()
    return receipt


async def _fire_report_email(db: AsyncSession, *, task_id: str, project_id: str,
                             definition_id: str,
                             created_by: str | None,
                             channel_ids: list[str]) -> dict[str, Any]:
    """G30（W2 dev-report）：企业邮件报告任务到点触发：以创建者身份把某报表定义发成邮件 → 回执落 last_run。

    与 _fire_report 同族口径：定义算出来了就说算出来了；渠道发没发如实逐条报；
    stub 下 sent 恒 False（回执带 stub=True，绝不谎称发了）；缺内容位/轴坏抛 ApiError 由这里
    的 try/except 收成 reason（「大声失败」不吞）。subject_id 即报表定义 id（definition_id）。
    """
    fresh = datetime.now(UTC).isoformat()
    reason: str | None = None
    actor = None
    out = None
    actor = await _creator_actor(db, created_by)
    if actor is None:
        reason = "任务创建者已删除，无法以创建者身份发送邮件报告"
    if reason is None:
        from app.core.registry import REGISTRY

        spec = REGISTRY.get(REPORT_EMAIL_SEND_SERVICE)
        if spec is None:  # pragma: no cover - create_app 后必然在册
            reason = REPORT_EMAIL_SEND_SERVICE + " 未注册（服务尚未初始化完成）"
        else:
            ctx = ctx_from_actor(actor, db)
            try:
                out = await spec.handler(
                    spec.model.model_validate(
                        {"project_id": project_id, "definition_id": definition_id,
                         "channel_ids": channel_ids}), ctx)
            except ApiError as e:
                reason = e.message
            except Exception as e:  # noqa: BLE001 - 回执必须说得出话，worker 不许炸红
                reason = "邮件报告发送失败：" + str(e)[:180]
    if out is None:
        receipt: dict[str, Any] = {"ok": False, "reason": reason, "fired_at": fresh}
        diff: dict[str, Any] = {"task_id": task_id, "subject_type": "report_email",
                                "definition_id": definition_id, "error": reason}
    else:
        # 发送服务已回执（stub 下 sent 恒 False）：从这里往下，回执如实带渠道逐条结果。
        results = [r.model_dump() for r in (getattr(out, "results", None) or [])]
        sent = any(bool(r.get("sent")) for r in results)
        receipt = {"ok": True, "definition_id": definition_id,
                   "definition_name": getattr(out, "definition_name", None),
                   "stub": bool(getattr(out, "stub", False)),
                   "sent": sent, "results": results, "fired_at": fresh}
        if not channel_ids:
            receipt["reason"] = "未绑定通知渠道"
        diff = {"task_id": task_id, "subject_type": "report_email",
                "definition_id": definition_id, "sent": sent, "stub": receipt["stub"]}
    row = await db.get(ScheduleTask, task_id)
    await update_last_run(db, row, receipt)
    await write_audit(db, user_id=None, action="schedule_task.run", target=project_id,
                      ok=bool(receipt["ok"]), diff=diff, entry="schedule")
    await db.commit()
    return receipt


async def _fire_openapi_sync(db: AsyncSession, *, task_id: str, project_id: str,
                             source_id: str, created_by: str | None) -> dict[str, Any]:
    """D345：OpenAPI 在线同步源到点拉取。

    引擎在 api_test 的 `openapi_sync_run`（REGISTRY 按名取，契约 1 不反向 import api_test），
    与手动腿共用同一派发逻辑（§145.3.2 不复制 if 链）。回执带 created/updated/failed +
    人话错误清单（引擎把解析 errors 与逐条失败都回显，无人值守也能看出哪一步坏了）。
    """
    fresh = datetime.now(UTC).isoformat()
    url = await _sync_source_brief(db, project_id, source_id)
    reason: str | None = None
    actor = None
    out = None
    if url is None:
        reason = "同步源不存在，未拉取"
    else:
        actor = await _creator_actor(db, created_by)
        if actor is None:
            reason = "任务创建者已删除，无法以创建者身份拉取"
    if reason is None:
        from app.core.registry import REGISTRY

        spec = REGISTRY.get(OPENAPI_SYNC_SERVICE)
        if spec is None:  # pragma: no cover - create_app 后必然在册
            reason = OPENAPI_SYNC_SERVICE + " 未注册（服务尚未初始化完成）"
        else:
            ctx = ctx_from_actor(actor, db)
            try:
                out = await spec.handler(
                    spec.model.model_validate(
                        {"project_id": project_id, "source_id": source_id}), ctx)
            except ApiError as e:
                reason = e.message
            except Exception as e:  # noqa: BLE001 - 回执必须说得出话，worker 不许炸红
                reason = "OpenAPI 同步失败：" + str(e)[:180]
    if out is None:
        receipt: dict[str, Any] = {"ok": False, "reason": reason, "fired_at": fresh}
        diff: dict[str, Any] = {"task_id": task_id, "subject_type": "openapi_sync",
                                "source_id": source_id, "error": reason}
    else:
        receipt = {"ok": True, "source_id": source_id, "url": url,
                   "created": out.created, "updated": out.updated, "failed": out.failed,
                   "errors": out.errors, "fired_at": fresh}
        diff = {"task_id": task_id, "subject_type": "openapi_sync", "source_id": source_id,
                "created": out.created, "updated": out.updated, "failed": out.failed}
    row = await db.get(ScheduleTask, task_id)
    await update_last_run(db, row, receipt)
    await write_audit(db, user_id=None, action="schedule_task.run", target=project_id,
                      ok=bool(receipt["ok"]), diff=diff, entry="schedule")
    await db.commit()
    return receipt


async def _fire_retention(db: AsyncSession, *, task_id: str, project_id: str,
                          created_by: str | None) -> dict[str, Any]:
    """D390：到点按项目做保留期清理（搬冷表→删热表→删盘），以创建者身份经 REGISTRY 跑。

    有界内联（不投 celery、不占 solo-worker）。确认门 set-time 化：先 preview（读侧，拿全局
    保留期天数 days），再 cleanup 把**同一个** days 同时填 retention_days 与 confirm_retention_days
    ⇒ 门 `confirm==days` 恒过、且套的是同一个已定值。回执只带 archived_runs/steps/artifacts
    三格（回执没 archived_artifact_files，读侧只画这三格，不造 D384 形状孤儿字段）。
    """
    fresh = datetime.now(UTC).isoformat()
    reason: str | None = None
    out = None
    actor = await _creator_actor(db, created_by)
    if actor is None:
        reason = "任务创建者已删除，无法以创建者身份触发保留期清理"
    if reason is None:
        from app.core.registry import REGISTRY
        pv = REGISTRY.get(RETENTION_PREVIEW_SERVICE)
        cl = REGISTRY.get(RETENTION_CLEANUP_SERVICE)
        if pv is None or cl is None:  # pragma: no cover - create_app 后必然在册
            reason = "保留期服务未注册（服务尚未初始化完成）"
        else:
            ctx = ctx_from_actor(actor, db)
            try:
                pvo = await pv.handler(pv.model.model_validate(
                    {"project_id": project_id, "retention_days": None}), ctx)
                days = pvo.retention_days
                out = await cl.handler(cl.model.model_validate(
                    {"project_id": project_id, "retention_days": days,
                     "confirm_retention_days": days}), ctx)
            except ApiError as e:
                reason = e.message
            except Exception as e:  # noqa: BLE001 - 回执必须说得出话，worker 不许炸红
                reason = "保留期清理派发失败：" + str(e)[:180]
    if out is None:
        receipt: dict[str, Any] = {"ok": False, "reason": reason, "fired_at": fresh}
        diff: dict[str, Any] = {"task_id": task_id, "subject_type": "retention_cleanup",
                                "project_id": project_id, "error": reason}
    else:
        receipt = {"ok": True, "archived_runs": out.archived_runs,
                   "archived_steps": out.archived_steps, "archived_artifacts": out.archived_artifacts,
                   "fired_at": fresh}
        diff = {"task_id": task_id, "subject_type": "retention_cleanup",
                "project_id": project_id, "archived_runs": out.archived_runs,
                "archived_steps": out.archived_steps, "archived_artifacts": out.archived_artifacts}
    row = await db.get(ScheduleTask, task_id)
    await update_last_run(db, row, receipt)
    await write_audit(db, user_id=None, action="schedule_task.run", target=project_id,
                      ok=bool(receipt["ok"]), diff=diff, entry="schedule")
    await db.commit()
    return receipt


async def fire_task(task_id: str) -> dict[str, Any]:
    """到点触发：读任务行 → 按主体类型派发 → 回执。

    - scenario（D30）：建 run（trigger="schedule"）→ 投 scenario.run → 回执。
    - plan（D226）：以创建者身份调 plan_execute（逐条投递，见 _fire_plan）→ 计数回执。
    - plan_report（D229）：以创建者身份调 plan_report_create 生成快照 → 摘要推任务绑定
      渠道（见 _fire_report）→ 回执带 report_id/计数/逐渠道结果。

    供 worker 的 schedule.fire 任务体调用（worker 模块级不 import schedule）。
    幂等防重入靠 beat 侧（D22：错过不补、单 beat 实例）；这里对「行已删除/停用」
    只回一句人话回执——beat 与 worker 之间没有锁，编锁就是顺手加 scope。
    投递失败：删 run 行不留孤儿 queued（R42 同款），失败回执落 last_run、
    审计落 ok=False——fire_task 本身不抛（solo 池里炸一条定时不该让 worker 记红账，
    真相都在 last_run 与审计里）。
    """
    eng, maker = _task_session()
    try:
        async with maker() as db:
            row = (await db.execute(select(ScheduleTask).where(
                ScheduleTask.id == task_id))).scalar_one_or_none()
            if row is None:
                return {"ok": False, "reason": "任务已删除"}
            if not row.enabled:
                return {"ok": False, "reason": "任务已停用"}
            project_id, cron = row.project_id, row.cron  # 先取标量：commit 过期实例
            if row.subject_type == "plan":
                return await _fire_plan(db, task_id=task_id, project_id=project_id,
                                        plan_id=row.subject_id, created_by=row.created_by)
            if row.subject_type == "plan_report":
                return await _fire_report(db, task_id=task_id, project_id=project_id,
                                          plan_id=row.subject_id, created_by=row.created_by,
                                          channel_ids=list(row.notify_channel_ids or []))
            if row.subject_type == "report_email":
                # G30（W2 dev-report）：企业邮件报告定时发送。subject_id 即报表定义 id。
                return await _fire_report_email(db, task_id=task_id, project_id=project_id,
                                                definition_id=row.subject_id, created_by=row.created_by,
                                                channel_ids=list(row.notify_channel_ids or []))
            if row.subject_type == "perf_case":
                # D366/W1：性能用例定时执行。异步化后与 scenario/ui_case 腿同款——**预建
                # queued run 行**（worker 的 amain_perf_case 按 run_id 认领，不再自己落行），
                # 回执带 run_id。brief 检 name/status 把「不存在」与「在回收站」分开口径（两态，
                # 同 scenario 腿）。perf 引擎不读任务级 env（_build_request_kwargs 从不
                # 用 c.env_id），所以这里不走 _env_name，run 行的 env_id 留 NULL。
                brief = await _perf_case_brief(db, project_id, row.subject_id)
                case_id = row.subject_id
                if brief is None or brief[1] != "normal":
                    reason = ("性能用例不存在，未投递" if brief is None
                              else "性能用例在回收站，未投递——恢复用例或改绑别的用例")
                    receipt = {"ok": False, "reason": reason,
                               "fired_at": datetime.now(UTC).isoformat()}
                    fresh = await db.get(ScheduleTask, task_id)
                    await update_last_run(db, fresh, receipt)
                    await write_audit(db, user_id=None, action="schedule_task.run",
                                      target=project_id, ok=False,
                                      diff={"task_id": task_id, "error": receipt["reason"]},
                                      entry="schedule")
                    await db.commit()
                    return receipt
                actor = await _creator_actor(db, row.created_by)
                run_id = await _precreate_perf_run(db, project_id, case_id, brief[0],
                                                   row.created_by)
                await db.commit()
                try:
                    _celery_client().send_task(PERF_CASE_RUN_TASK_NAME,
                                               args=[project_id, case_id, actor, run_id],
                                               queue=get_settings().task_queue)
                except Exception as e:
                    # 预建了 run 行 ⇒ 投递失败要删孤儿（同 ui_case 腿 :855 的删除分支），
                    # 不留一条永远 queued 的报告行。只删仍 queued 的（worker 已认领则不碰）。
                    await db.execute(
                        text("DELETE FROM perf_run WHERE id=:r AND status='queued'"),
                        {"r": run_id})
                    receipt = {"ok": False, "reason": "投递失败：" + str(e)[:180],
                               "fired_at": datetime.now(UTC).isoformat()}
                    fresh = await db.get(ScheduleTask, task_id)
                    await update_last_run(db, fresh, receipt)
                    await write_audit(db, user_id=None, action="schedule_task.run",
                                      target=project_id, ok=False,
                                      diff={"task_id": task_id, "error": receipt["reason"]},
                                      entry="schedule")
                    await db.commit()
                    return receipt
                receipt = {"ok": True, "run_id": run_id, "case_id": case_id,
                           "fired_at": datetime.now(UTC).isoformat()}
                fresh = await db.get(ScheduleTask, task_id)
                await update_last_run(db, fresh, receipt)
                await write_audit(db, user_id=None, action="schedule_task.run",
                                  target=project_id, ok=True,
                                  diff={"task_id": task_id, "run_id": run_id, "cron": cron},
                                  entry="schedule")
                await db.commit()
                return receipt
            if row.subject_type == "ui_case":
                # MeterSphere 复刻 W1：UI 用例定时执行。与 scenario 腿同款——预建 run 行
                # （trigger="schedule"）→ 投 ui_case.run → 回执带 run_id。UI 用例的 status
                # 同样只有 normal/recycled 两态，两态分开口径（同 scenario 腿）。
                brief = await _ui_case_brief(db, project_id, row.subject_id)
                case_id = row.subject_id
                if brief is None or brief[1] != "normal":
                    reason = ("UI 用例不存在，未投递" if brief is None
                              else "UI 用例在回收站，未投递——恢复用例或改绑别的用例")
                    receipt = {"ok": False, "reason": reason,
                               "fired_at": datetime.now(UTC).isoformat()}
                    fresh = await db.get(ScheduleTask, task_id)
                    await update_last_run(db, fresh, receipt)
                    await write_audit(db, user_id=None, action="schedule_task.run",
                                      target=project_id, ok=False,
                                      diff={"task_id": task_id, "error": receipt["reason"]},
                                      entry="schedule")
                    await db.commit()
                    return receipt
                env_name = None
                if row.env_id:
                    env_name = await _env_name(db, project_id, row.env_id)
                actor = await _creator_actor(db, row.created_by)
                rec = await new_run(db, project_id=project_id, subject_type="ui_case",
                                    subject_id=row.subject_id, subject_name=brief[0],
                                    env_id=row.env_id, env_name=env_name,
                                    trigger="schedule", created_by=row.created_by,
                                    request_snapshot={"schedule_task_id": task_id},
                                    request_snapshot_grade="metadata",
                                    report_id=None)
                rid = rec.id
                await db.commit()
                try:
                    _celery_client().send_task(UI_CASE_RUN_TASK_NAME, args=[rid, actor],
                                               queue=get_settings().task_queue)
                except Exception as e:
                    orphan = await db.get(type(rec), rid)
                    if orphan is not None:
                        await db.delete(orphan)
                    receipt = {"ok": False, "reason": "投递失败：" + str(e)[:180],
                               "fired_at": datetime.now(UTC).isoformat()}
                    fresh = await db.get(ScheduleTask, task_id)
                    await update_last_run(db, fresh, receipt)
                    await write_audit(db, user_id=None, action="schedule_task.run",
                                      target=project_id, ok=False,
                                      diff={"task_id": task_id, "error": receipt["reason"]},
                                      entry="schedule")
                    await db.commit()
                    return receipt
                receipt = {"ok": True, "run_id": rid,
                           "fired_at": datetime.now(UTC).isoformat()}
                fresh = await db.get(ScheduleTask, task_id)
                await update_last_run(db, fresh, receipt)
                await write_audit(db, user_id=None, action="schedule_task.run",
                                  target=project_id, ok=True,
                                  diff={"task_id": task_id, "run_id": rid, "cron": cron},
                                  entry="schedule")
                await db.commit()
                return receipt
            if row.subject_type == "ui_scenario":
                # 2026-12：UI 场景定时执行。与 ui_case 腿逐字同款——预建 run 行
                # （subject_type="ui_scenario"，trigger="schedule"）→ 投 ui_scenario.run →
                # 回执带 run_id。场景 status 同样只有 normal/recycled 两态，分开口径。
                brief = await _ui_scenario_brief(db, project_id, row.subject_id)
                if brief is None or brief[1] != "normal":
                    reason = ("UI 场景不存在，未投递" if brief is None
                              else "UI 场景在回收站，未投递——恢复场景或改绑别的场景")
                    receipt = {"ok": False, "reason": reason,
                               "fired_at": datetime.now(UTC).isoformat()}
                    fresh = await db.get(ScheduleTask, task_id)
                    await update_last_run(db, fresh, receipt)
                    await write_audit(db, user_id=None, action="schedule_task.run",
                                      target=project_id, ok=False,
                                      diff={"task_id": task_id, "error": receipt["reason"]},
                                      entry="schedule")
                    await db.commit()
                    return receipt
                env_name = None
                if row.env_id:
                    env_name = await _env_name(db, project_id, row.env_id)
                actor = await _creator_actor(db, row.created_by)
                rec = await new_run(db, project_id=project_id, subject_type="ui_scenario",
                                    subject_id=row.subject_id, subject_name=brief[0],
                                    env_id=row.env_id, env_name=env_name,
                                    trigger="schedule", created_by=row.created_by,
                                    request_snapshot={"schedule_task_id": task_id},
                                    request_snapshot_grade="metadata",
                                    report_id=None)
                rid = rec.id
                await db.commit()
                try:
                    _celery_client().send_task(UI_SCENARIO_RUN_TASK_NAME, args=[rid, actor],
                                               queue=get_settings().task_queue)
                except Exception as e:
                    orphan = await db.get(type(rec), rid)
                    if orphan is not None:
                        await db.delete(orphan)
                    receipt = {"ok": False, "reason": "投递失败：" + str(e)[:180],
                               "fired_at": datetime.now(UTC).isoformat()}
                    fresh = await db.get(ScheduleTask, task_id)
                    await update_last_run(db, fresh, receipt)
                    await write_audit(db, user_id=None, action="schedule_task.run",
                                      target=project_id, ok=False,
                                      diff={"task_id": task_id, "error": receipt["reason"]},
                                      entry="schedule")
                    await db.commit()
                    return receipt
                receipt = {"ok": True, "run_id": rid,
                           "fired_at": datetime.now(UTC).isoformat()}
                fresh = await db.get(ScheduleTask, task_id)
                await update_last_run(db, fresh, receipt)
                await write_audit(db, user_id=None, action="schedule_task.run",
                                  target=project_id, ok=True,
                                  diff={"task_id": task_id, "run_id": rid, "cron": cron},
                                  entry="schedule")
                await db.commit()
                return receipt
            if row.subject_type == "openapi_sync":
                # D345：OpenAPI 在线同步源到点拉取（引擎在 api_test，经 REGISTRY 按名调）。
                return await _fire_openapi_sync(db, task_id=task_id, project_id=project_id,
                                                 source_id=row.subject_id,
                                                 created_by=row.created_by)
            if row.subject_type == "retention_cleanup":
                # D390：到点按项目做保留期清理（搬冷表→删热表→删盘），经 REGISTRY 调 taskcenter
                # 的 retention_preview/retention_cleanup，不横向 import（契约 1）。无任务级对象，
                # project_id 直取行，_fire_retention 不接 source_id/plan_id。
                return await _fire_retention(db, task_id=task_id, project_id=project_id,
                                             created_by=row.created_by)
            if row.subject_type != "scenario":
                # D377：白名单加了词而派发器没分支时，症状必须说清是「派发器不认」，
                # 不能落到 scenario 腿演成「场景不存在」——那是把用户支去查错的域。
                receipt = {"ok": False,
                           "reason": "主体类型 " + str(row.subject_type)
                                     + " 未实现派发：白名单加了词但派发器没有分支，请联系开发",
                           "fired_at": datetime.now(UTC).isoformat()}
                fresh = await db.get(ScheduleTask, task_id)
                await update_last_run(db, fresh, receipt)
                await write_audit(db, user_id=None, action="schedule_task.run",
                                  target=project_id, ok=False,
                                  diff={"task_id": task_id, "error": receipt["reason"]},
                                  entry="schedule")
                await db.commit()
                return receipt
            brief = await _scenario_brief(db, project_id, row.subject_id)
            if brief is None or brief[1] != "normal":
                # WHY: status 只有 normal/recycled 两态（scenario/models.py）——回收态既存在也没删，
                # 与「不存在」是两件真事各说各的；把回收态演成 absence，用户会去找回收站而非恢复/改绑。
                reason = ("场景不存在，未投递" if brief is None
                          else "场景在回收站，未投递——恢复场景或改绑别的场景")
                receipt = {"ok": False, "reason": reason,
                           "fired_at": datetime.now(UTC).isoformat()}
                fresh = await db.get(ScheduleTask, task_id)
                await update_last_run(db, fresh, receipt)
                await write_audit(db, user_id=None, action="schedule_task.run",
                                  target=project_id, ok=False,
                                  diff={"task_id": task_id, "error": receipt["reason"]},
                                  entry="schedule")
                await db.commit()
                return receipt
            env_name = None
            if row.env_id:
                env_name = await _env_name(db, project_id, row.env_id)
            actor = await _creator_actor(db, row.created_by)
            rec = await new_run(db, project_id=project_id, subject_type="scenario",
                                subject_id=row.subject_id, subject_name=brief[0],
                                env_id=row.env_id, env_name=env_name,
                                trigger="schedule", created_by=row.created_by,
                                request_snapshot={"schedule_task_id": task_id},
                                request_snapshot_grade="metadata",
                                # R-1 T2 明确的**显式 None**：场景定时直跑不是计划投递，这条路
                                # 上根本没有 ServiceCtx（只有 _creator_actor 的身份快照，且它
                                # 不进 run 行的这一格），也没有报告可挂——报告是 plan_report，
                                # 属于计划维度。写 None 而不是留空，是为了让「16 处出生点里
                                # 这一处是想过才空的」在读代码时可见：这一格的 NULL 是裁定
                                # （§二.3），不是漏改。
                                report_id=None)
            rid = rec.id  # 先取标量（commit/rollback 过期实例，同 scenario_run 的坑账）
            await db.commit()
            try:
                _celery_client().send_task(SCENARIO_RUN_TASK_NAME, args=[rid, actor],
                                           queue=get_settings().task_queue)
            except Exception as e:
                orphan = await db.get(type(rec), rid)
                if orphan is not None:
                    await db.delete(orphan)  # 行是这次触发建的，删它不伤任何人（R42）
                receipt = {"ok": False, "reason": "投递失败：" + str(e)[:180],
                           "fired_at": datetime.now(UTC).isoformat()}
                fresh = await db.get(ScheduleTask, task_id)
                await update_last_run(db, fresh, receipt)
                await write_audit(db, user_id=None, action="schedule_task.run",
                                  target=project_id, ok=False,
                                  diff={"task_id": task_id, "error": receipt["reason"]},
                                  entry="schedule")
                await db.commit()
                return receipt
            receipt = {"ok": True, "run_id": rid,
                       "fired_at": datetime.now(UTC).isoformat()}
            fresh = await db.get(ScheduleTask, task_id)
            await update_last_run(db, fresh, receipt)
            await write_audit(db, user_id=None, action="schedule_task.run",
                              target=project_id, ok=True,
                              diff={"task_id": task_id, "run_id": rid, "cron": cron},
                              entry="schedule")
            await db.commit()
            return receipt
    finally:
        await eng.dispose()
