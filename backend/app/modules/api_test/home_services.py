"""接口测试首页只读聚合 @service（Phase 2.1 / 差距 G14，MS「接口测试→概览」的诚实投影）。

composition 读面（与 track/analysis/workbench 同族）：正向读 api_test 的**模型**（同模块
直接 import）；scenario 与 execution 的 run_record 走**表名反射**——契约 1（import-linter
independence）禁止 api_test import scenario/execution 的模型，反射只借表名与列名，
零横向 import 领域模块、也不碰它们的 @service 函数——复用函数会把
"页脚翻页 / 徽标子树"这类调用方上下文错误地继承进首页（设计异议已写进交付报告）。

**同源红线（本任务最容易被做假的一条）**：首页每格数字的取数谓词，与对应列表页在
「默认无筛选」时的谓词逐字同一把尺，登记在下面 `_COUNT_NOTES`，`tests/test_c1_api_home.py`
用"造隐藏行/回收行后首页数字不动"钉住。注意口径**不是**「调同一个函数」：
api_definition_list 默认视图 = 非回收 + 可见性（`API_FILTER` 缺席时列表 SQL 只有这两路，
api.tsx 首屏不带任何筛选）；api_case_list = status=="normal" + 可见性（**不是** !=recycled，
那是 summary_batch 的尺，比用例列表宽——这里跟列表对齐）；场景数与场景列表
scenario_list 默认行集 = status=="normal" + 可见性 同尺。刻意收紧于 summary_batch 是
选择而不是漏改。

**权限两层**（track.services 同形）：进门位 `api:def:read`（缺位整页 403）；内容位逐段
`match_perm`——缺 scenario:read / api:case:read / api:run:read 时该段
**降级为空 + 点名**（200，state.ok=False），不拖垮整页。

**失败率口径（必须写在页面文案上）**：时间窗（默认 7 天，日历日 UTC 起点，复用
workbench 的一份尺）内、非 debug、subject_type=api_case 的运行记录里
failed+error ÷ passed+failed+error。分母为 0 → 页面画「—」不画 0%（passRate.ts 同族口径）；
fake_error/cancelled/非终态不进分子也不进分母（fake_error 剔法与 scenario `_pass_rates`
同一裁定：误报是「这次不追究」，算进分母就是拿已知故障压低失败率）。debug 腿剔除有实测
依据：api_test/services.py:1359 调试 run 写 trigger="debug"，它是「在试」不是「在跑」。
"""
from __future__ import annotations

from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

from pydantic import BaseModel, Field
from sqlalchemy import column as sa_column
from sqlalchemy import func, select
from sqlalchemy import table as sa_table

from app.core.permissions import match_perm
from app.core.service import ensure_project_access, service
from app.modules.api_test.models import ApiCase, ApiDefinition
from app.shared.daywindow import window_start_utc
from app.shared.visibility import visible_clause as _vis

# 跨模块 run_record：表名反射（api_test services._RUN_RECORD / testplan _link_results 同法，
# 契约 1：mock/scenario/home 都不 import execution 的模型）。
_RUN_RECORD = sa_table("run_record", sa_column("id"), sa_column("project_id"),
                       sa_column("subject_type"), sa_column("subject_id"),
                       sa_column("status"), sa_column("trigger"), sa_column("created_at"))


# 跨模块 scenario 计数：同样走表名反射。契约 1（pyproject import-linter）把 api_test 与
# scenario 一起列进 independence——从 scenario.models import Scenario 会直接把契约跑红，
# 而这里只需要一条 COUNT，反射五列即可。
_SCENARIO = sa_table("scenario", sa_column("id"), sa_column("project_id"),
                     sa_column("status"), sa_column("project_public"), sa_column("owner_id"),
                     sa_column("version_id"))


# D616：定时任务段同样走表名反射（schedule 与 api_test 同在 import-linter 的 independence
# 清单里，import schedule.models 会把契约 1 跑红）。只借取数所需的列。
_SCHEDULE_TASK = sa_table("schedule_task", sa_column("id"), sa_column("project_id"),
                          sa_column("subject_type"), sa_column("subject_id"),
                          sa_column("name"), sa_column("cron"), sa_column("enabled"),
                          sa_column("last_run"))

# 「本项目算不算接口侧的定时任务」的判据 = subject_type 白名单。**不写死字符串**：
# schedule 侧的白名单与展示名是 service.SUBJECT_TYPES / SUBJECT_LABELS 的既有真源
# （那里还有一条 assert 钉住两者同步）。首页要数「场景 + 计划 + 计划报告 + 压测用例」
# 四类，这四类是产品口径而不是技术巧合：它们的主体都在接口/测试域内，首页才有的可谈。
# plan_report 也算，因为它是计划的一条产出而不是独立实体。
_SCENARIO_SUBJECTS = ("scenario", "plan", "plan_report", "perf_case")


def _scn_vis(ctx):
    """可见性谓词仍然吃 shared/visibility.visible_clause 同一个函数（同源红线的一部分：
    谓词是别人的，不许手抄一份同名表达式）。visible_clause 只摸 model.project_public /
    model.owner_id 两个属性，不依赖 ORM 映射；反射 Table 的属性访问不可用（TableClause
    没有列属性），所以拿 SimpleNamespace 把反射列递进去——函数还是那一个，只是喂法不同。"""
    return _vis(SimpleNamespace(project_public=_SCENARIO.c.project_public,
                                owner_id=_SCENARIO.c.owner_id), ctx)

# 失败率词表：分子/分母各是什么，与页面文案一字对应（词表真源在此一处，前端不重抄）。
_FAIL_STATUSES = ("failed", "error")
_RATE_DENOM_STATUSES = ("passed", "failed", "error")
# 0140：首页「周执行次数」的窗口长度。MS 首页仪表盘的 executed_times_in_week 固定是
# 「近一周」（ApiCaseDashboard.vue / ScenarioDashboard.vue 的文案），与页面顶部的统计窗口
# 天数筛选（1/7/30/90）是两根轴；这里取自然日 7 天，与窗口缺省 7 对齐但不受它影响。
_WEEK_DAYS = 7
# 0140：算「执行过」的终态集合。fake_error 也代表这次真的跑完了（误报是结论不是未执行），
# 所以计入 executed；但通过数只认 passed（误报不是通过）。失败率段仍按既有三值口径，
# 不把 fake_error 拉进分子/分母（同 D325/scenario `_pass_rates` 的裁定）。
_EXECUTED_STATUSES = ("passed", "failed", "error", "fake_error")
# 最近更新清单的上限（total 按全量报、items 裁到这条线，track FAILED_ITEM_LIMIT 同纪律）。
_RECENT_LIMIT = 50

# 0140：深度仪表盘口径（前端原样上屏，不重抄公式）。每条都以真实表/谓词为准：
_DEEP_ENTITY_NOTE = (
    "执行率＝有至少一次已结束（passed/failed/error/fake_error）非调试运行的对象数 ÷ 对象总数；"
    "通过率＝最近一次已结束运行状态为 passed 的对象数 ÷ 对象总数（同 MS 首页口径）；"
    "周执行次数＝近 " + str(_WEEK_DAYS) + " 天已结束非调试运行条数；分母为 0 不画率（—）"
)
_DEEP_SCHEDULE_NOTE = (
    "场景定时任务统计：任务总数/已启用取 schedule_task(subject_type=scenario) 且主体在当前"
    "场景默认视图内（选版本时按版本收窄）；周执行次数＝近 " + str(_WEEK_DAYS) + " 天 "
    "trigger=schedule 的场景已结束运行条数；通过率＝passed ÷ (passed+failed+error)"
    "（全量定时运行，误报不计入分母；分母为 0 画—）"
)
_DEEP_STATUS_NOTE = "按接口定义默认视图同源行集的状态分组计数（draft/complete 原码）"
_DEEP_PROTOCOL_NOTE = (
    "按接口定义默认视图同源行集按协议分组；覆盖率＝该协议下有用例的接口 ÷ 该协议接口数；"
    "缺 api:case:read 时覆盖率不可见（—）"
)


def _no_perm(perm: str) -> HomeSectionState:
    return HomeSectionState(ok=False, reason="no_perm", detail="缺 " + perm)


# 每格数字的同源登记（报告 §六 同一段话的代码内副本——改列表谓词的人在这里能被叫醒）。
_COUNT_NOTES = {
    "definitions": "与 GET /api-definitions（api_definition_list）默认视图同源："
                   "project + 非回收(status!=recycled) + 可见性(visible_clause)",
    "cases": "与 GET /api-cases（api_case_list）默认视图同源："
             "project + status==normal + 可见性；刻意严于 api_def_case_summary_batch 的 !=recycled",
    "scenarios": "与 GET /scenarios（scenario_list）默认视图同源："
                 "project + status==normal + 可见性",
    # D616：定时任务段的同源登记。注意它**不过滤可见性**——定时任务是项目级配置资产
    # （谁建的都要看得见才会去关它），与内容行不同尺；这条刻意的差异必须写出来，
    # 否则下一个人会「顺手补齐」成一个说不清的数。
    # 谓词与 performance/home_services.py 的定时段同族（那边是 perf_case 单类，
    # 这边四类）：project_id + subject_type IN (...)，与定时列表按主体筛选一致。
    "schedules": "与 GET /schedule-tasks 默认视图同源：project + subject_type 四类；"
                 "刻意不带可见性（项目级配置，不是内容行）",
    # P1-10：接口首页仪表盘（覆盖率/完成率）。分子分母都来自接口定义默认视图的同一把尺；
    # 版本筛选时定义/用例/场景都按该版本过滤（见 api_home_summary 的 version_id 分支）。
    "completion": "完成率＝状态为 complete 的接口定义 ÷ 接口定义总数（同定义默认视图）；"
                  "分母为 0 不画率（—）",
    "coverage": "覆盖率＝有至少一条可见正常用例的接口定义 ÷ 接口定义总数；"
                "分母为 0 不画率（—）；缺 api:case:read 时该格降级为空+点名",
}


class HomeSectionState(BaseModel):
    """一段取数状态（track SectionState 形状，本文件自带一份不跨模块 import）：ok=False 画说明条。"""

    ok: bool = True
    reason: str | None = None       # 稳定码：no_perm
    detail: str | None = None       # 人话说明（点名缺哪一位）


class HomeIn(BaseModel):
    project_id: str
    # 失败率时间窗（自然日，UTC 日界）：前端默认传 7；范围与页面档位表一致。
    days: int = Field(default=7, ge=1, le=90)
    # P1-10：项目版本筛选（None=全部版本）。与列表页 version_id 同尺：定义/用例/场景
    # 都按该版本过滤；不传则保持原有全量口径。
    version_id: str | None = None


class HomeRecentItem(BaseModel):
    kind: str                 # "api_definition"（词表 = run_record.subject_type 既有值）
    id: str
    name: str
    method: str
    path: str
    updated_at: str | None = None


class HomeRecentBlock(BaseModel):
    state: HomeSectionState = HomeSectionState()
    items: list[HomeRecentItem] = []
    total: int = 0            # 窗口内（非回收+可见）更新的接口定义数；items 裁到 _RECENT_LIMIT
    days: int = 0


class HomeScheduleItem(BaseModel):
    """首页「定时任务」段的一行。"""

    id: str
    name: str
    subject_type: str
    cron: str
    enabled: bool
    # 最近一次触发回执原样递出（last_run 是 JSON，键由 schedule 侧写）；没有就是 null，
    # **不编「从未执行」**——null 与「跑了但没记回执」在库里是同一件事。
    last_run: dict | None = None


class HomeScheduleBlock(BaseModel):
    """D616：本项目接口侧的定时任务（计数 + 已启用清单）。"""

    state: HomeSectionState = HomeSectionState()
    total: int = 0          # 四类 subject_type 的全部（含停用）
    enabled: int = 0        # 其中的 enabled=1
    items: list[HomeScheduleItem] = []   # 只列 enabled=1（首页要的是「正在跑的那些」）
    note: str = _COUNT_NOTES["schedules"]


class HomeFailRateBlock(BaseModel):
    state: HomeSectionState = HomeSectionState()
    window_days: int = 0
    # 三格全 None = 「本窗没有可计的运行」——None 不是 0（分母 0 画「—」，不画 0%）。
    failed: int | None = None
    total: int | None = None
    rate: float | None = None
    note: str = ("分母＝窗口内 passed+failed+error（非 debug）；fake_error/cancelled 不计入分子分母")


class HomeEntityStats(BaseModel):
    """0140：用例/场景的周执行、执行率、通过率（分母为 0 或缺权限时全 None → 画「—」）。"""

    state: HomeSectionState = HomeSectionState()
    total: int | None = None
    executed: int | None = None
    executed_rate: float | None = None
    passed: int | None = None
    pass_rate: float | None = None
    runs_week: int | None = None
    week_days: int = _WEEK_DAYS
    note: str = _DEEP_ENTITY_NOTE


class HomeScenarioScheduleStats(BaseModel):
    """0140：场景定时任务统计（已启用/停用、近 7 天定时运行次数、定时运行通过率）。"""

    state: HomeSectionState = HomeSectionState()
    total: int | None = None
    enabled: int | None = None
    disabled: int | None = None
    runs_week: int | None = None
    terminal: int | None = None
    passed: int | None = None
    pass_rate: float | None = None
    week_days: int = _WEEK_DAYS
    note: str = _DEEP_SCHEDULE_NOTE


class HomeStatusStat(BaseModel):
    status: str
    count: int


class HomeProtocolStat(BaseModel):
    protocol: str
    definitions: int
    completed: int
    covered: int | None = None
    coverage_rate: float | None = None


class ApiHomeDeepOut(BaseModel):
    """0140：接口首页深度仪表盘（独立成块，老响应缺 `deep` 时前端整块兜底不崩）。"""

    case_stats: HomeEntityStats = HomeEntityStats()
    scenario_stats: HomeEntityStats = HomeEntityStats()
    scenario_schedule: HomeScenarioScheduleStats = HomeScenarioScheduleStats()
    definition_statuses: list[HomeStatusStat] = []
    definition_protocols: list[HomeProtocolStat] = []
    status_note: str = _DEEP_STATUS_NOTE
    protocol_note: str = _DEEP_PROTOCOL_NOTE


class ApiHomeOut(BaseModel):
    state: HomeSectionState = HomeSectionState()      # counts 段（api:case:read 缺位时点名）
    definitions: int = 0
    cases: int | None = None
    scenarios: int | None = None
    cases_note: str = _COUNT_NOTES["cases"]
    definitions_note: str = _COUNT_NOTES["definitions"]
    scenarios_note: str = _COUNT_NOTES["scenarios"]
    # P1-10：仪表盘指标（定义完成度 + 用例覆盖率）。None = 分母为 0 或缺权限位，前端画「—」。
    completed: int = 0
    completion_rate: float | None = None   # completed / definitions；definitions==0 ⇒ None
    covered_definitions: int | None = None  # 缺 api:case:read ⇒ None（不画 0）
    coverage_rate: float | None = None      # covered / definitions；分母 0 或缺权限 ⇒ None
    completion_note: str = _COUNT_NOTES["completion"]
    coverage_note: str = _COUNT_NOTES["coverage"]
    recent: HomeRecentBlock = HomeRecentBlock()
    # D616：定时任务段（MS「接口首页」第④⑥块）。放在 fail_rate 之前——因为 fail_rate
    # 那段缺 api:run:read 时会提前 return，排它后面就是「缺执行位时连定时任务也看不见」，
    # 两件事没有权限关系。
    schedules: HomeScheduleBlock = HomeScheduleBlock()
    # 0140：深度仪表盘（用例/场景执行统计、场景定时统计、状态/协议分布）。单独成块：老响应
    # 没有这个键时前端只少一段，不崩整页（schedules 同款的兼容纪律）。
    deep: ApiHomeDeepOut | None = None
    fail_rate: HomeFailRateBlock = HomeFailRateBlock()


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


async def _entity_run_stats(db, *, pid: str, subject_type: str, id_subq,
                            total: int, since7: datetime) -> HomeEntityStats:
    """0140：按对象当前行集聚合执行次数/执行率/通过率（口径见 `_DEEP_ENTITY_NOTE`）。

    id_subq 是「当前筛选下该对象的 id」子查询（含可见性/版本收窄），所以删除对象的历史
    运行不会把分子撑大——分子分母始终同一批对象。
    """
    base = [
        _RUN_RECORD.c.project_id == pid,
        _RUN_RECORD.c.subject_type == subject_type,
        _RUN_RECORD.c.trigger != "debug",
        _RUN_RECORD.c.subject_id.in_(id_subq),
    ]
    runs_week = int((await db.execute(
        select(func.count()).select_from(_RUN_RECORD).where(
            *base, _RUN_RECORD.c.created_at >= since7,
            _RUN_RECORD.c.status.in_(_EXECUTED_STATUSES))
    )).scalar_one())
    if total <= 0:
        return HomeEntityStats(total=total, executed=0, executed_rate=None,
                               passed=0, pass_rate=None, runs_week=runs_week)
    rows = (await db.execute(
        select(_RUN_RECORD.c.subject_id, _RUN_RECORD.c.status)
        .where(*base, _RUN_RECORD.c.status.in_(_EXECUTED_STATUSES))
        .order_by(_RUN_RECORD.c.created_at.desc(), _RUN_RECORD.c.id.desc())
    )).all()
    latest: dict[str, str] = {}
    for sid, st in rows:
        key = str(sid)
        if key not in latest:
            latest[key] = str(st)
    executed = len(latest)
    passed = sum(1 for st in latest.values() if st == "passed")
    return HomeEntityStats(
        total=total, executed=executed, executed_rate=executed / total,
        passed=passed, pass_rate=passed / total, runs_week=runs_week)


async def _scenario_schedule_stats(db, *, pid: str, scen_id_subq, since7: datetime
                                   ) -> HomeScenarioScheduleStats:
    """0140：场景定时任务统计（口径见 `_DEEP_SCHEDULE_NOTE`）。"""
    sbase = [
        _SCHEDULE_TASK.c.project_id == pid,
        _SCHEDULE_TASK.c.subject_type == "scenario",
        _SCHEDULE_TASK.c.subject_id.in_(scen_id_subq),
    ]
    total = int((await db.execute(
        select(func.count()).select_from(_SCHEDULE_TASK).where(*sbase))).scalar_one())
    enabled = int((await db.execute(
        select(func.count()).select_from(_SCHEDULE_TASK).where(
            *sbase, _SCHEDULE_TASK.c.enabled == 1))).scalar_one())
    rbase = [
        _RUN_RECORD.c.project_id == pid,
        _RUN_RECORD.c.subject_type == "scenario",
        _RUN_RECORD.c.subject_id.in_(scen_id_subq),
        _RUN_RECORD.c.trigger == "schedule",
    ]
    runs_week = int((await db.execute(
        select(func.count()).select_from(_RUN_RECORD).where(
            *rbase, _RUN_RECORD.c.created_at >= since7,
            _RUN_RECORD.c.status.in_(_EXECUTED_STATUSES))
    )).scalar_one())
    rows = (await db.execute(
        select(_RUN_RECORD.c.status, func.count())
        .where(*rbase, _RUN_RECORD.c.status.in_(_RATE_DENOM_STATUSES))
        .group_by(_RUN_RECORD.c.status)
    )).all()
    by = {str(st): int(n) for st, n in rows}
    terminal = sum(by.values())
    passed = int(by.get("passed", 0))
    return HomeScenarioScheduleStats(
        total=total, enabled=enabled, disabled=total - enabled, runs_week=runs_week,
        terminal=terminal, passed=passed,
        pass_rate=(passed / terminal) if terminal > 0 else None)


@service(
    perm="api:def:read", effect="read", name="api_home_summary",
    description="接口测试首页只读聚合（G14/2.1）：定义/用例/场景计数 + 最近更新 + 时间窗失败率。"
                "数字与对应列表默认视图同源（口径写在 *_note 出参与本模块 docstring）。"
                "缺 scenario:read / api:case:read / api:run:read 的段降级为空+点名，不 403。",
    http={"method": "GET", "path": "/api-home", "tags": ["api_test"], "status": 200},
)
async def api_home_summary(payload: HomeIn, ctx) -> ApiHomeOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:def:read")   # 进门位：定义数画不出来的首页没有意义，整页拒
    assert ctx.db is not None
    db = ctx.db
    pid = payload.project_id
    out = ApiHomeOut()
    deep = ApiHomeDeepOut()
    now = datetime.now(UTC)

    # ── counts：定义数只吃进门位；用例/场景各吃自己的读位（缺位=None + 点名，不是 0）──
    # 每格 where 与对应列表服务的默认谓词逐字同列（同源红线，见文件头 _COUNT_NOTES）。
    # visible_clause 是列表用的同一个函数，不是手抄的同名表达式。
    # P1-10：version_id 筛选与列表页同尺（api_definition_list / api_case_list /
    # scenario_list 都直接 `== payload.version_id`），三格按同一版本口径收窄。
    ver = payload.version_id
    def_clauses: list[Any] = [
        ApiDefinition.project_id == pid,
        ApiDefinition.status != "recycled",
        _vis(ApiDefinition, ctx),
    ]
    if ver:
        def_clauses.append(ApiDefinition.version_id == ver)
    out.definitions = int((await db.execute(
        select(func.count()).select_from(ApiDefinition).where(*def_clauses)
    )).scalar_one())
    out.completed = int((await db.execute(
        select(func.count()).select_from(ApiDefinition).where(
            *def_clauses, ApiDefinition.status == "complete")
    )).scalar_one())
    if out.definitions > 0:
        out.completion_rate = out.completed / out.definitions

    # 0140：定义状态/协议分布（同一定义行集；协议覆盖率的分子取「有正常可见用例」的定义）
    status_rows = (await db.execute(
        select(ApiDefinition.status, func.count())
        .where(*def_clauses).group_by(ApiDefinition.status)
        .order_by(ApiDefinition.status)
    )).all()
    deep.definition_statuses = [
        HomeStatusStat(status=str(st), count=int(n)) for st, n in status_rows]
    proto_rows = (await db.execute(
        select(ApiDefinition.protocol, ApiDefinition.status, func.count())
        .where(*def_clauses)
        .group_by(ApiDefinition.protocol, ApiDefinition.status)
        .order_by(ApiDefinition.protocol)
    )).all()
    proto_map: dict[str, dict[str, int]] = {}
    for proto, st, n in proto_rows:
        rec = proto_map.setdefault(str(proto), {"definitions": 0, "completed": 0})
        rec["definitions"] += int(n)
        if str(st) == "complete":
            rec["completed"] += int(n)

    case_clauses: list[Any] = [
        ApiCase.project_id == pid, ApiCase.status == "normal", _vis(ApiCase, ctx)]
    if ver:
        case_clauses.append(ApiCase.version_id == ver)
    case_def_subq = None
    if match_perm(ctx.perms, "api:case:read"):
        out.cases = int((await db.execute(
            select(func.count()).select_from(ApiCase).where(*case_clauses)
        )).scalar_one())
        case_def_subq = select(ApiCase.definition_id).where(*case_clauses)
        out.covered_definitions = int((await db.execute(
            select(func.count()).select_from(ApiDefinition).where(
                *def_clauses, ApiDefinition.id.in_(case_def_subq))
        )).scalar_one())
        if out.definitions > 0:
            out.coverage_rate = out.covered_definitions / out.definitions
        covered_proto_rows = (await db.execute(
            select(ApiDefinition.protocol, func.count())
            .where(*def_clauses, ApiDefinition.id.in_(case_def_subq))
            .group_by(ApiDefinition.protocol)
        )).all()
        covered_proto = {str(p): int(n) for p, n in covered_proto_rows}
        deep.definition_protocols = [
            HomeProtocolStat(
                protocol=proto, definitions=rec["definitions"],
                completed=rec["completed"], covered=covered_proto.get(proto, 0),
                coverage_rate=(covered_proto.get(proto, 0) / rec["definitions"]
                               if rec["definitions"] > 0 else None))
            for proto, rec in sorted(proto_map.items())
        ]
    else:
        out.state = _no_perm("api:case:read")
        out.coverage_note = _no_perm("api:case:read").detail or "缺 api:case:read"
        # 缺 api:case:read：分布仍可给出「接口数/完成数」，覆盖率格诚实留空（None → —）。
        deep.definition_protocols = [
            HomeProtocolStat(
                protocol=proto, definitions=rec["definitions"],
                completed=rec["completed"], covered=None, coverage_rate=None)
            for proto, rec in sorted(proto_map.items())
        ]
    scn_clauses: list[Any] = [
        _SCENARIO.c.project_id == pid, _SCENARIO.c.status == "normal", _scn_vis(ctx)]
    if ver:
        scn_clauses.append(_SCENARIO.c.version_id == ver)
    scn_id_subq = select(_SCENARIO.c.id).where(*scn_clauses)
    if match_perm(ctx.perms, "scenario:read"):
        out.scenarios = int((await db.execute(
            select(func.count()).select_from(_SCENARIO).where(*scn_clauses)
        )).scalar_one())
    else:
        out.scenarios_note = _no_perm("scenario:read").detail or "缺 scenario:read"

    # ── 0140 deep：用例/场景执行统计、场景定时统计（各自读位缺位 → 该段降级点名）──
    since7 = window_start_utc(now, days=_WEEK_DAYS)
    if not match_perm(ctx.perms, "api:case:read"):
        deep.case_stats.state = _no_perm("api:case:read")
    elif not match_perm(ctx.perms, "api:run:read"):
        deep.case_stats.state = _no_perm("api:run:read")
    else:
        deep.case_stats = await _entity_run_stats(
            db, pid=pid, subject_type="api_case",
            id_subq=select(ApiCase.id).where(*case_clauses),
            total=int(out.cases or 0), since7=since7)

    if not match_perm(ctx.perms, "scenario:read"):
        deep.scenario_stats.state = _no_perm("scenario:read")
    elif not match_perm(ctx.perms, "api:run:read"):
        deep.scenario_stats.state = _no_perm("api:run:read")
    else:
        deep.scenario_stats = await _entity_run_stats(
            db, pid=pid, subject_type="scenario", id_subq=scn_id_subq,
            total=int(out.scenarios or 0), since7=since7)

    if not match_perm(ctx.perms, "schedule:task:read"):
        deep.scenario_schedule.state = _no_perm("schedule:task:read")
    elif not match_perm(ctx.perms, "scenario:read"):
        deep.scenario_schedule.state = _no_perm("scenario:read")
    elif not match_perm(ctx.perms, "api:run:read"):
        deep.scenario_schedule.state = _no_perm("api:run:read")
    else:
        deep.scenario_schedule = await _scenario_schedule_stats(
            db, pid=pid, scen_id_subq=scn_id_subq, since7=since7)
    out.deep = deep

    # ── recent：更新时间↓（更新时间是列表可筛列 API_LIST_FILTER，排序真相是 id——
    #    UUID 无时间序，所以这里用时间降序是「最近更新」这一格的专属尺，注明于此）──
    if not match_perm(ctx.perms, "api:def:read"):   # 理论不可达（进门位已含），防御式保留
        out.recent.state = _no_perm("api:def:read")
    else:
        since = window_start_utc(datetime.now(UTC), days=payload.days)
        rows = (await db.execute(
            select(ApiDefinition)
            .where(ApiDefinition.project_id == pid,
                   ApiDefinition.status != "recycled",
                   _vis(ApiDefinition, ctx),
                   ApiDefinition.updated_at >= since)
            .order_by(ApiDefinition.updated_at.desc(), ApiDefinition.id.desc())
            .limit(_RECENT_LIMIT)
        )).scalars().all()
        out.recent.items = [HomeRecentItem(
            kind="api_definition", id=r.id, name=r.name, method=r.method,
            path=r.path, updated_at=_iso(r.updated_at)) for r in rows]
        out.recent.total = int((await db.execute(
            select(func.count()).select_from(ApiDefinition).where(
                ApiDefinition.project_id == pid,
                ApiDefinition.status != "recycled",
                _vis(ApiDefinition, ctx),
                ApiDefinition.updated_at >= since)
        )).scalar_one())
        out.recent.days = payload.days

    # ── D616 schedules：本项目接口侧定时任务（四类 subject_type）──
    # 权限位用 schedule:task:read，**不是** scenario:read：定时段的读位是「定时任务」
    # 自己的位（performance/home_services.py:8,126 同族口径，那边缺位是「空 + 点名」）。
    # 第一版我写成了 scenario:read，理由是「看不见场景的人不该看见场景在定时跑」——
    # 那个理由听着对，但它会让同一个人在接口首页与性能首页对「定时任务」这一格看到
    # 不同的权限反应。跨页一致优先于单页的自洽。
    if match_perm(ctx.perms, "schedule:task:read"):
        base = (_SCHEDULE_TASK.c.project_id == pid,
                _SCHEDULE_TASK.c.subject_type.in_(_SCENARIO_SUBJECTS))
        out.schedules.total = int((await db.execute(
            select(func.count()).select_from(_SCHEDULE_TASK).where(*base)
        )).scalar_one())
        out.schedules.enabled = int((await db.execute(
            select(func.count()).select_from(_SCHEDULE_TASK).where(*base,
                _SCHEDULE_TASK.c.enabled == 1)
        )).scalar_one())
        # 「运行中」在本仓的语义 = enabled=1。**没有 running 态**：Beat Scheduler 每轮
        # 读 enabled 行现算 crontab，行本身不处于「执行中」状态。所以这一段不叫「正在运行」
        # 而叫「已启用」，页面文案照此写——把配置态说成运行态是撒谎。
        rows = (await db.execute(
            select(_SCHEDULE_TASK.c.id, _SCHEDULE_TASK.c.name,
                   _SCHEDULE_TASK.c.subject_type, _SCHEDULE_TASK.c.cron,
                   _SCHEDULE_TASK.c.enabled, _SCHEDULE_TASK.c.last_run)
            .where(*base, _SCHEDULE_TASK.c.enabled == 1)
            # 名称升序：UUID 无时间序，而「已启用的定时任务」一屏能看完（不会很多），
            # 按名称排比按创建时间排更容易找到要找的那条。
            .order_by(_SCHEDULE_TASK.c.name.asc())
            .limit(_RECENT_LIMIT)
        )).all()
        out.schedules.items = [HomeScheduleItem(
            id=r[0], name=r[1], subject_type=r[2], cron=r[3],
            enabled=bool(r[4]), last_run=r[5]) for r in rows]
    else:
        out.schedules.state = _no_perm("schedule:task:read")

    # ── fail rate：时间窗内 api_case 非 debug 运行（口径见文件头，页面文案必须带分母）──
    out.fail_rate.window_days = payload.days
    if not match_perm(ctx.perms, "api:run:read"):
        out.fail_rate.state = _no_perm("api:run:read")
        return out
    since = window_start_utc(datetime.now(UTC), days=payload.days)
    rows = (await db.execute(
        select(_RUN_RECORD.c.status, func.count())
        .where(_RUN_RECORD.c.project_id == pid,
               _RUN_RECORD.c.subject_type == "api_case",
               _RUN_RECORD.c.trigger != "debug",
               _RUN_RECORD.c.created_at >= since,
               _RUN_RECORD.c.status.in_(_RATE_DENOM_STATUSES))
        .group_by(_RUN_RECORD.c.status)
    )).all()
    by = {str(st): int(n) for st, n in rows}   # 谓词已限定三值，键必落在词表内
    denom = sum(by.values())
    if denom == 0:
        return out                              # 三格保持 None：页面画「—」，不画 0%
    out.fail_rate.failed = sum(by.get(s, 0) for s in _FAIL_STATUSES)
    out.fail_rate.total = denom
    out.fail_rate.rate = out.fail_rate.failed / denom
    return out
