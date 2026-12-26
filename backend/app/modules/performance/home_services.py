"""性能首页只读投影（4.5，Wave 1 E2；对位 MS 性能首页「测试概览 / 报告概览 / 运行中的任务 / 测试日历」）。

形状照 composition 层的 track 首页（workbench 面板同形）：一条 GET 回全部分段，
每段自带 `state`——缺某内容权限位时段内降级「空 + 点名」（200），不拖垮整页；
「没取到」永远画说明条，不画 0（计划 D10）。

**两层权限位**：进门位 `performance:report:read`（@service 静态门 + 体内 require，缺位 403）；
内容位逐段 `performance:case:read`（用例段）／`schedule:task:read`（定时段）——
全部是已存在的位，零新动词、零新权限点。

**同源红线**：
- 用例总数谓词 = `/performance-cases` 列表谓词（project_id + status='normal' + visible_clause），
  报告总数/按状态/近 7 天 = `/performance-runs` 列表谓词（project_id，无其它过滤）。
  首页的数与列表的数分叉的唯一成因是各写各的谓词——这里谓词就是照着列表抄的同一条。
- 定时任务计数走表名 SQL（R28 先例）：schedule 是别的模块，契约 1 不许 import；
  `project_id + subject_type='perf_case'` 与 schedules 列表按主体筛选的谓词一致。

**「运行中任务」的诚实口径**：本仓压测在任务体内一次跑完（services.py 文件头：协程执行，
PerfRun 行在 worker 体内 new_id() 落库即终态）——`perf_run.status` 只有
passed/failed/error 三值，**没有 running 态**，所以这里如实回 running_note 说明
「无运行中数据源」，而不是画一个永远为 0 的「运行中：0」。等执行引擎引入排队/在途态，
这段换成真列表，note 跟着退场。
"""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from celery import Celery
from celery.schedules import crontab
from pydantic import BaseModel, Field
from sqlalchemy import column, func, select, table, text

from app.core.permissions import match_perm
from app.core.service import ensure_project_access, service
from app.modules.performance.models import PerfCase, PerfRun

# 可见性尺借 app.shared（契约 1 允许 shared）。借 _is_project_admin 而不是重抄一遍
# 「管理员 = 持 *:delete」的判据：那条尺在 shared/visibility.py 只应有一份。
from app.shared.visibility import _is_project_admin

# 日历窗口：4 整周（28 天）。月视图要求前端做时区对齐的月首/月末切割，本仓
# created_at 是 UTC，展示时区在浏览器——28 天滚动窗口是把「今天」钉在最后一格的
# 最小诚实形状；桶宽=1 天（按 UTC 日切，note 里说明）。
CALENDAR_DAYS = 28
# 「近 7 天新建/执行」窗口，与 track/workbench 的 window 语义同宽（自然日 7 天）。
WEEK_SECONDS = 7 * 24 * 3600
# D618：「最近 N 条」的 N。取 5 的依据：MS 的两个 recent 端点各取 5
# （PerformanceTestRecentList.vue:50 / PerformanceReportRecentList.vue:54），
# 5 条在首页一屏内放得下两列（2×2 版式），再多就要滚动、首页的「一眼看完」就没了。
# **不是**列表页首屏数（列表页是 20）——首页答「刚才动过什么」，列表页答「全部」，
# 两者条数本就不同尺，各自在 note 里说明。
RECENT_LIMIT = 5
# 首页定时任务明细表最多画 20 行 = 列表页默认页大小（ListPager 档位表 20/50/100）：
# 首页是「一眼看完」的摘要，超过一页就应该去 /schedules 看全量。
HOME_SCHEDULE_LIMIT = 20
# 与 schedule/cron.py 的 DISPLAY_TZ 同值（§3.4-6 展示时区口径）。就地重述不 import：
# 契约 1 禁止 performance import schedule（schedule 是别的模块）。
_DISPLAY_TZ = ZoneInfo("Asia/Shanghai")
# crontab 的 tz 解析需要一个 app 上下文；显式桩（不接 broker），口径同 schedule/cron.py。
_CRON_APP = Celery("testpilot-perf-home-cron")
_CRON_APP.conf.timezone = "UTC"
# app_user 表名反射取人名（契约 1 禁 import iam；与 element_services.APP_USER 同法）。
APP_USER = table("app_user", column("id"), column("name"))


def _next_run_iso(cron: str, base: datetime) -> str | None:
    """下次触发时刻（ISO，Shanghai 日历）；cron 坏了/段数不对 → None（不拖垮首页）。

    算法逐句照 schedule/cron.py 的 next_fire_times：5 段按关键字映射（位置参数序与标准
    段序不同，celery 会静默错排），取 remaining_delta 的 start + ffwd。
    """
    parts = (cron or "").split()
    if len(parts) != 5:
        return None
    minute, hour, dom, month, dow = parts
    try:
        c = crontab(minute=minute, hour=hour, day_of_month=dom, month_of_year=month,
                    day_of_week=dow, app=_CRON_APP)
        start, ends_in, _now = c.remaining_delta(base if base.tzinfo else base.replace(tzinfo=UTC))
        return (start + ends_in).astimezone(_DISPLAY_TZ).isoformat()
    except Exception:  # noqa: BLE001 — 坏 cron 在首页只降级为「下次执行不可算」
        return None


def _default_state() -> PerfHomeSectionState:
    return PerfHomeSectionState()


class PerfHomeSectionState(BaseModel):
    """一段取数状态（track/analysis/workbench 的 PanelState 形状，本包本地一份）。"""

    ok: bool = True
    reason: str | None = None       # 稳定码：no_perm
    detail: str | None = None       # 人话说明（点名缺哪一位）


class PerfHomeIn(BaseModel):
    project_id: str


class PerfHomeCasesOut(BaseModel):
    state: PerfHomeSectionState = Field(default_factory=_default_state)
    total: int = 0                  # 在库用例（normal），谓词同 /performance-cases 列表
    recycled: int = 0               # 回收站（列表 recycled=true 那条轴）
    jmx: int = 0                    # source='jmx' 的用例（0095 三态之一，E1 导入后才有数）
    # 0134：贡献热力图（按 perf_case.created_at 的 UTC 日计数，近 28 天，只含有创建的日）。
    created_calendar: list[PerfHomeCalendarDay] = Field(default_factory=list)
    note: str = ("总数谓词同用例列表：项目内 normal + 可见性；不含回收站。"
                 "perf_case 没有 owner 列，可见性尺 = 管理员全见 / 其余只看 project_public 行")


class PerfHomeCalendarDay(BaseModel):
    day: str                        # YYYY-MM-DD（UTC 日切，前端按本地日期标签展示）
    count: int


class PerfHomeReportsOut(BaseModel):
    state: PerfHomeSectionState = Field(default_factory=_default_state)
    total: int = 0                  # 报告总数，谓词同 /performance-runs 列表（project_id）
    by_status: dict[str, int] = Field(default_factory=dict)
    this_week: int = 0              # 近 7 天（UTC 时刻往前推 7×24h）
    calendar: list[PerfHomeCalendarDay] = Field(default_factory=list)
    note: str = ("计数谓词同报告列表（项目内全量 perf_run）；日历按 UTC 日切，"
                 f"近 {CALENDAR_DAYS} 天，0 执行的日不补格（前端画空日历，不画假 0 柱）")


class PerfHomeRunningOut(BaseModel):
    state: PerfHomeSectionState = Field(default_factory=_default_state)
    running: int | None = None      # 恒 None：无在途态可数（见模块 docstring）
    note: str = ("无运行中数据源：本仓压测在任务体内一次跑完，perf_run 落库即终态，"
                 "没有 running 态可列——这里不画 0（0 也是编的）")


class PerfHomeScheduleItem(BaseModel):
    """首页定时任务明细一行（0134，对齐 MS 性能首页 ScheduleList）。"""

    id: str
    name: str
    subject_id: str
    cron: str
    enabled: bool = False
    updated_at: str | None = None
    # 下次执行时刻（ISO，Shanghai 日历）；停用/坏 cron/算不出 → None（不编时间）
    next_run_at: str | None = None
    # D1092：只读补列（不加列、不改写入）——被测性能用例名（perf_case 表名 join，
    # 用例已不存在 → None）与创建人姓名（schedule_task.created_by 是 user.id，表名 join app_user；
    # 契约 1 禁 import iam）。MS 性能首页 ScheduleList 的列集要这两格。
    subject_name: str | None = None
    created_by_name: str | None = None


class PerfHomeSchedulesOut(BaseModel):
    state: PerfHomeSectionState = Field(default_factory=_default_state)
    total: int = 0                  # 绑定性能用例的定时任务（含停用）
    enabled: int = 0                # 启用中（schedules 列表 enabled=1 轴）
    # 0134：明细表（按更新时间倒序最多 HOME_SCHEDULE_LIMIT 条；总数仍看 total）
    items: list[PerfHomeScheduleItem] = Field(default_factory=list)
    note: str = ("表名 SQL 读 schedule_task（契约 1），谓词同定时列表按 perf_case 主体筛选；"
                 "明细按更新时间倒序取前 20 条，启停开关写走定时任务端点，本页只读")


class PerfHomeRecentCase(BaseModel):
    """D618：最近更新的压测用例一行。0134：补状态与来源（MS 列表列）。"""

    id: str
    name: str
    updated_at: str | None = None
    status: str = "normal"
    source: str = "request"
    # D1092：只读补列——perf_case 既有列的透出，MS 列表的「创建时间 / 创建人」两格。
    # created_by_name 是创建时刻的人名快照列（存量 NULL 如实回 None，不拿当前用户名代填）。
    created_at: str | None = None
    created_by_name: str | None = None


class PerfHomeRecentRun(BaseModel):
    """D618：最近生成的压测报告一行。0134：补触发方式与创建人（MS 列表列）。"""

    id: str
    case_name: str
    status: str
    created_at: str | None = None
    trigger_source: str | None = None
    created_by_name: str | None = None


class PerfHomeRecentCasesOut(BaseModel):
    """D618：最近用例（与用例段同权限位 performance:case:read）。"""

    state: PerfHomeSectionState = Field(default_factory=_default_state)
    items: list[PerfHomeRecentCase] = Field(default_factory=list)
    note: str = (f"按更新时间倒序取最近 {RECENT_LIMIT} 条（首页看「刚才动过什么」，"
                 "与用例列表页的 20 条/页不同尺）；不含回收站")


class PerfHomeRecentRunsOut(BaseModel):
    """D618：最近报告（与报告段同权限位 performance:report:read = 进门位）。"""

    state: PerfHomeSectionState = Field(default_factory=_default_state)
    items: list[PerfHomeRecentRun] = Field(default_factory=list)
    note: str = (f"按生成时刻倒序取最近 {RECENT_LIMIT} 条；计数谓词同报告列表页，"
                 "这里只是同一把尺上的最近一段")


class PerfHomeOut(BaseModel):
    cases: PerfHomeCasesOut = PerfHomeCasesOut()
    reports: PerfHomeReportsOut = PerfHomeReportsOut()
    running: PerfHomeRunningOut = PerfHomeRunningOut()
    schedules: PerfHomeSchedulesOut = PerfHomeSchedulesOut()
    # D618：两条最近列表（MS 有而本仓无的那一件）。
    recent_cases: PerfHomeRecentCasesOut = PerfHomeRecentCasesOut()
    recent_runs: PerfHomeRecentRunsOut = PerfHomeRecentRunsOut()


def _iso(dt: datetime | None) -> str | None:
    """UTC 时刻 → ISO 串（api_test/home_services.py 同名函数同法：库内存 naive-UTC，
    出参补 tzinfo 让前端能按本地时区显示）。"""
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


def _no_perm(perm: str) -> PerfHomeSectionState:
    return PerfHomeSectionState(ok=False, reason="no_perm", detail="缺 " + perm)


def _case_visible(ctx):
    """perf_case 的可见性尺。shared.visible_clause 要求 owner_id 列，PerfCase 没有这一列，
    非管理员走到它里面会 AttributeError（E1 的 perf_case_list 同一潜在雷，已作为跨 agent
    需求上报）。判据对齐 shared 的语义：管理员全见，其余只看 project_public 行——
    「自己 owner 的行」在没有 owner 列的表上就是没有这一档，不猜。"""
    if _is_project_admin(ctx):
        return True
    return PerfCase.project_public.is_(True)


@service(
    perm="performance:report:read", effect="read", name="perf_home_summary",
    description="性能首页只读投影（4.5）：用例/报告计数（与列表谓词同源）、近 28 天执行日历、"
                "运行中任务（如实：无在途态数据源，不画 0）、性能定时任务计数（表名 SQL，契约 1）。"
                "内容位 performance:case:read / schedule:task:read 缺位时段内降级为空 + 点名（200）。",
    http={"method": "GET", "path": "/performance-home", "tags": ["performance"]},
    resident=False,
)
async def perf_home_summary(payload: PerfHomeIn, ctx) -> PerfHomeOut:
    pid = payload.project_id
    await ensure_project_access(ctx, pid)
    ctx.require("performance:report:read")
    assert ctx.db is not None
    db = ctx.db
    out = PerfHomeOut()

    # ── 段① 测试概览（内容位 performance:case:read）──
    if not match_perm(ctx.perms, "performance:case:read"):
        out.cases.state = _no_perm("performance:case:read")
    else:
        async def _count(status: str, **kw) -> int:
            stmt = select(func.count()).select_from(PerfCase).where(
                PerfCase.project_id == pid, PerfCase.status == status,
                _case_visible(ctx))
            if kw.get("jmx"):
                stmt = stmt.where(PerfCase.source == "jmx")
            return int((await db.execute(stmt)).scalar_one())

        out.cases.total = await _count("normal")
        out.cases.recycled = await _count("recycled")
        out.cases.jmx = await _count("normal", jmx=True)
        # 0134：测试创建热力图（近 CALENDAR_DAYS 天，UTC 日切，只回有创建的日）。
        cal_since_c = (datetime.now(UTC).replace(tzinfo=None)
                       .replace(hour=0, minute=0, second=0, microsecond=0)
                       - timedelta(days=CALENDAR_DAYS - 1))
        made_rows = (await db.execute(
            select(func.date(PerfCase.created_at), func.count()).where(
                PerfCase.project_id == pid, PerfCase.created_at >= cal_since_c,
                _case_visible(ctx))
            .group_by(func.date(PerfCase.created_at)))).all()
        out.cases.created_calendar = [PerfHomeCalendarDay(day=str(d), count=int(n))
                                      for d, n in sorted(made_rows, key=lambda x: str(x[0]))]

    # ── 段② 报告概览 + 日历（进门位已保证 performance:report:read）──
    rows = (await db.execute(
        select(PerfRun.status, func.count()).where(PerfRun.project_id == pid)
        .group_by(PerfRun.status))).all()
    for status, n in rows:
        out.reports.total += int(n)
        out.reports.by_status[str(status)] = out.reports.by_status.get(str(status), 0) + int(n)
    since = datetime.now(UTC) - timedelta(seconds=WEEK_SECONDS)
    since_naive = since.replace(tzinfo=None)  # UtcDateTime 列存 naive-UTC，比较用同族值
    out.reports.this_week = int((await db.execute(
        select(func.count()).select_from(PerfRun).where(
            PerfRun.project_id == pid, PerfRun.created_at >= since_naive)
    )).scalar_one())
    # 日历窗口：含今天在内 4 整周，起点 = （今天的 UTC 日首 − 27 天）。
    cal_since = (datetime.now(UTC).replace(tzinfo=None)
                 .replace(hour=0, minute=0, second=0, microsecond=0)
                 - timedelta(days=CALENDAR_DAYS - 1))
    cal_rows = (await db.execute(
        select(func.date(PerfRun.created_at), func.count()).where(
            PerfRun.project_id == pid, PerfRun.created_at >= cal_since)
        .group_by(func.date(PerfRun.created_at)))).all()
    out.reports.calendar = [PerfHomeCalendarDay(day=str(d), count=int(n)) for d, n in
                            sorted(cal_rows, key=lambda x: str(x[0]))]

    # ── 段③ 运行中任务：无数据源，note 说真话（构造默认即 running=None + note）──

    # ── 段④ 性能定时（内容位 schedule:task:read；表名 SQL，R28 先例）──
    if not match_perm(ctx.perms, "schedule:task:read"):
        out.schedules.state = _no_perm("schedule:task:read")
    else:
        row = (await db.execute(text(
            "SELECT COUNT(*), COALESCE(SUM(enabled = 1), 0) FROM schedule_task "
            "WHERE project_id = :p AND subject_type = 'perf_case'"),
            {"p": pid})).first()
        if row is not None:
            out.schedules.total = int(row[0])
            out.schedules.enabled = int(row[1])
        sched_rows = (await db.execute(text(
            "SELECT st.id, st.name, st.subject_id, st.cron, st.enabled, st.updated_at, "
            "       pc.name AS subject_name, u.name AS created_by_name "
            "FROM schedule_task st "
            # D1092 只读补列：两条表名 LEFT JOIN（不 import performance/schedule 以外模块，
            # 契约 1）。perf_case 用 id+project_id 双键，防跨项目同 id 串行；
            # app_user 只取 name（创建人已删除 → NULL → 前端画「—」）。
            "LEFT JOIN perf_case pc ON pc.id = st.subject_id AND pc.project_id = :p "
            "LEFT JOIN app_user u ON u.id = st.created_by "
            "WHERE st.project_id = :p AND st.subject_type = 'perf_case' "
            "ORDER BY st.updated_at DESC, st.id DESC LIMIT :lim"),
            {"p": pid, "lim": HOME_SCHEDULE_LIMIT})).all()
        now = datetime.now(UTC)
        for sr in sched_rows:
            upd = sr[5]
            upd_iso = _iso(upd) if isinstance(upd, datetime) else (str(upd) if upd else None)
            out.schedules.items.append(PerfHomeScheduleItem(
                id=str(sr[0]), name=str(sr[1] or ""), subject_id=str(sr[2] or ""),
                cron=str(sr[3] or ""), enabled=bool(sr[4]),
                updated_at=upd_iso,
                next_run_at=(_next_run_iso(str(sr[3] or ""), now) if bool(sr[4]) else None),
                subject_name=(str(sr[6]) if sr[6] is not None else None),
                created_by_name=(str(sr[7]) if sr[7] is not None else None),
            ))

    # ── D618 段⑤ 最近用例（与段①同权限位，同一把尺上的最近一段）──
    # 谓词照段①：project + status='normal' + 可见性。只是排序换成 updated_at 倒序、
    # 裁到 RECENT_LIMIT。**不另起一把尺**——首页两处说同一个数集才对。
    if match_perm(ctx.perms, "performance:case:read"):
        cs = (await db.execute(
            select(PerfCase.id, PerfCase.name, PerfCase.updated_at, PerfCase.status,
                   PerfCase.source, PerfCase.created_at, PerfCase.created_by_name)
            .where(PerfCase.project_id == pid, PerfCase.status == "normal",
                   _case_visible(ctx))
            # updated_at 倒序 + id 兜底：同秒内 created 的行 updated_at 相同，
            # 不兜底会让翻页/刷新时同一行反复出现在第 5 位。
            .order_by(PerfCase.updated_at.desc(), PerfCase.id.desc())
            .limit(RECENT_LIMIT)
        )).all()
        out.recent_cases.items = [PerfHomeRecentCase(
            id=r[0], name=r[1], updated_at=_iso(r[2]),
            status=str(r[3] or "normal"), source=str(r[4] or "request"),
            created_at=_iso(r[5]), created_by_name=r[6]) for r in cs]
    else:
        out.recent_cases.state = _no_perm("performance:case:read")

    # ── D618 段⑥ 最近报告（进门位已保证 report:read，无需再判）──
    rs = (await db.execute(
        select(PerfRun.id, PerfRun.case_name, PerfRun.status, PerfRun.created_at,
               PerfRun.trigger_source, PerfRun.created_by)
        .where(PerfRun.project_id == pid)
        .order_by(PerfRun.created_at.desc(), PerfRun.id.desc())
        .limit(RECENT_LIMIT)
    )).all()
    U = APP_USER
    uids = sorted({r[5] for r in rs if r[5]})
    names = ({u[0]: u[1] for u in (await db.execute(
        select(U.c.id, U.c.name).where(U.c.id.in_(uids)))).all()} if uids else {})
    out.recent_runs.items = [PerfHomeRecentRun(
        id=r[0], case_name=r[1] or "", status=str(r[2]), created_at=_iso(r[3]),
        trigger_source=r[4], created_by_name=names.get(r[5] or "")) for r in rs]
    return out
