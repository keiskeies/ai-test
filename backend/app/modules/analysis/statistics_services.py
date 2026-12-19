"""项目统计与历史报表 @service（0129/0131 报表统计对齐，对位 MS report-stat）。

**本文件只读领域表**（composition 模块口径，见 `__init__.py`）：四类用例表全部用 SQLAlchemy
Core `table()` 表名反射取数（不 import functional/api_test/scenario/performance 的模型），
时间分桶复用 `shared/daywindow`（`day_local`/`utc_naive`），不在 SQL 里写 DATE()/strftime。
唯一例外是 `functional.models.PRIORITIES/CASE_STATUSES` 常量——词表必须与功能用例域同一份，
复制一份就会出现「词表改了报表还认旧值」的第二真相。

四类用例与 MS `TestCaseCountService` 对齐：testCase（functional_case）、apiCase（api_case，
模块经 api_definition.module_id 关联）、scenarioCase（scenario）、loadCase（perf_case）。
**UI 用例不在 MS 四类轴里**（MS TestCaseCountFilter.vue yAxisOptions 只有四个），本实现不擅自
加第五类——加了后端能算，但对照验收时口径对不上。

MS 的口径取舍（逐条有源码依据，不是省事）：
- 横轴/筛选为 `maintainer`（维护人）时，接口用例与性能用例不参与（MS `selectApi=false`
  `selectLoad=false`）——所以这里显式进 `excluded` 并写明原因，而不是把它们的 0 混进合计。
- 横轴/筛选为 `casestatus` 时接口用例不参与（MS `selectApi=false`）。
- 横轴/筛选为 `caselevel` 时性能用例不参与（MS `selectLoad=false`）。
- `And` + `casetype` 筛选时只查被点名的类型（MS `moreOptionsAboutCaseType` 分流）；
  `Or` 时 casetype 当普通 OR 分支。
- 横轴为 `casetype` 时即使某类 0 条也出一个 0 桶（MS `checkCountChartResultHasColumn` 同义）。
- 横轴与某个高级筛选同名字段时，筛选项里的每个值即使 0 条也出桶（同上）。

本地模型差异（不编造字段，如实分桶并写进 caliber 注）：
- `api_case` 表没有创建人列（模型里确实没有）→ 创建人轴/筛选下接口用例全部落
  「未记录创建人」桶，caliber 里点名；
- `perf_case` 没有优先级/维护人列、`api_case` 没有维护人语义上的独立字段（用 owner_id，
  但 MS 按维护人统计时本就不查接口用例）——按上面的排除表处理；
- 场景/性能用例的 `status` 列在本仓是 normal/recycled 两态（不是执行状态），状态轴原样
  输出列值，不翻译不编中文。

历史报表（`/analysis/statistics-history*`）另起一张 `statistics_report` 表（0046/0129 既有
`analysis_report` 与 `report_definition` 语义不同，不合并）。保存「查询配置 + 展示数据」两份
JSON；动态时间的用例统计报表在读取时按当前时间重算（MS `reportHasUpdated` 同义）。
"""
from __future__ import annotations

import calendar
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

from pydantic import BaseModel, ValidationError
from sqlalchemy import DateTime, String, column, literal, select, table

from app.core.errors import ApiError
from app.core.permissions import match_perm
from app.core.service import ensure_project_access, service
from app.modules.analysis import statistics_schemas as schemas
from app.modules.analysis.datasets import UNASSIGNED, UNSET, UNATTRIBUTED
from app.modules.analysis.models import StatisticsReport
# 词表复用（不是横向 import 领域模型）：等级四档 / 用例状态三态必须与功能用例域同一份。
from app.modules.functional.models import CASE_STATUSES, PRIORITIES
from app.shared.daywindow import DISPLAY_TZ, day_local, utc_naive

# ── 表名反射（Core table；列类型显式给出，DateTime 让绑定参数走 MySQL DATETIME）──
FUNCTIONAL_CASE = table(
    "functional_case",
    column("id", String(36)), column("project_id", String(36)), column("module_id", String(36)),
    column("priority", String(4)), column("case_status", String(24)), column("status", String(16)),
    column("owner_id", String(36)), column("created_by", String(36)),
    column("created_at", DateTime), column("updated_at", DateTime),
)
API_CASE = table(
    "api_case",
    column("id", String(36)), column("project_id", String(36)), column("definition_id", String(36)),
    column("priority", String(4)), column("case_status", String(16)), column("status", String(16)),
    column("owner_id", String(36)), column("created_at", DateTime), column("updated_at", DateTime),
)
API_DEFINITION = table(
    "api_definition", column("id", String(36)), column("module_id", String(36)),
)
SCENARIO = table(
    "scenario",
    column("id", String(36)), column("project_id", String(36)), column("module_id", String(36)),
    column("priority", String(4)), column("status", String(16)), column("owner_id", String(36)),
    column("created_by", String(36)), column("created_at", DateTime), column("updated_at", DateTime),
)
PERF_CASE = table(
    "perf_case",
    column("id", String(36)), column("project_id", String(36)), column("status", String(16)),
    column("created_by", String(36)), column("created_at", DateTime), column("updated_at", DateTime),
)
APP_USER = table("app_user", column("id", String(36)), column("name", String(128)))
PROJECT_MEMBER = table(
    "project_member", column("project_id", String(36)), column("user_id", String(36)),
)

# 动态时间窗上限：抄 MS TestCaseCountFilter.vue 的 timeRangeNumberMax（day=31 / month=12 / year=1）。
# 超出即 422——不是保守，是 MS 筛选器本身就只给到这几个数，后端放宽会让前端造不出来的请求合法。
MAX_DYNAMIC_DAYS = 31
MAX_DYNAMIC_MONTHS = 12
MAX_DYNAMIC_YEARS = 1
# 用例分析趋势最多展开 366 天：与仓库既有 days le=366（report_def_schemas / analysis.schemas）
# 同一把尺，防止一个 1970→现在 的固定区间把逐日序列撑爆响应体。
MAX_ANALYSIS_DAYS = 366
# MS TestAnalysisService:34-35 缺省「最近七天」。
ANALYSIS_DEFAULT_DAYS = 7
# MS TestCaseCountFilter.vue timeRangeNumberMax 缺省 7 天（option.timeFilter.timeRange=7）。
CASE_COUNT_DEFAULT_RANGE = 7
# MS TestCaseCountService 的标题（ReportStatisticsService:40-45 缺省报表名同源）。
TYPE_DESC = {"testCase": "功能用例", "apiCase": "接口用例",
             "scenarioCase": "场景用例", "loadCase": "性能用例"}


def _bad(msg: str) -> ApiError:
    return ApiError("invalid_param", msg, 422)


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)).isoformat()


def _key(value: object | None, sentinel: str) -> str:
    """空值 → 哨兵桶（与 datasets.py 的 UNATTRIBUTED/UNASSIGNED/UNSET 同词同义）。"""
    if value is None or str(value).strip() == "":
        return sentinel
    return str(value)


def _status_key(value: object | None) -> str:
    if value is None or str(value).strip() == "":
        return UNSET
    return str(value).strip().lower()


# ── 四类用例的列映射 ─────────────────────────────────────────────────────
@dataclass(frozen=True)
class CaseTypeDef:
    key: str
    label: str
    tbl: object
    content_perm: str
    creator_col: object | None
    maintainer_col: object | None
    level_col: object | None
    status_col: object | None


CASE_TYPES: dict[str, CaseTypeDef] = {
    "testCase": CaseTypeDef(
        key="testCase", label=TYPE_DESC["testCase"], tbl=FUNCTIONAL_CASE,
        content_perm="functional:case:read",
        creator_col=FUNCTIONAL_CASE.c.created_by,
        maintainer_col=FUNCTIONAL_CASE.c.owner_id,
        level_col=FUNCTIONAL_CASE.c.priority,
        status_col=FUNCTIONAL_CASE.c.case_status,
    ),
    "apiCase": CaseTypeDef(
        key="apiCase", label=TYPE_DESC["apiCase"], tbl=API_CASE,
        content_perm="api:case:read",
        creator_col=None,  # api_case 表无创建人列（模型事实），见模块头「本地模型差异」
        maintainer_col=API_CASE.c.owner_id,
        level_col=API_CASE.c.priority,
        status_col=API_CASE.c.case_status,
    ),
    "scenarioCase": CaseTypeDef(
        key="scenarioCase", label=TYPE_DESC["scenarioCase"], tbl=SCENARIO,
        content_perm="scenario:read",
        creator_col=SCENARIO.c.created_by,
        maintainer_col=SCENARIO.c.owner_id,
        level_col=SCENARIO.c.priority,
        status_col=SCENARIO.c.status,
    ),
    "loadCase": CaseTypeDef(
        key="loadCase", label=TYPE_DESC["loadCase"], tbl=PERF_CASE,
        content_perm="performance:case:read",
        creator_col=PERF_CASE.c.created_by,
        maintainer_col=None,  # perf_case 表无维护人列（模型事实）
        level_col=None,        # perf_case 表无优先级列（模型事实）
        status_col=PERF_CASE.c.status,
    ),
}


async def _resolve_users(db, ids: list[str]) -> dict[str, str]:
    ids = [i for i in dict.fromkeys(ids) if i]
    if not ids:
        return {}
    return {r[0]: r[1] for r in (await db.execute(
        select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(ids))
    )).all()}


def _shift_calendar(local_dt: datetime, amount: int, unit: str) -> datetime:
    """按上海日历回退 N 个 time unit（MS DateUtils.dateSum 的 Calendar.add 语义）。

    月/年用日历减法并钳住月末（3/31 − 1 月 = 2/28），不用「30 天≈一个月」的近似——
    近似会让「最近 1 个月」在 2 月少 2 天，口径与 MS 对不上。
    """
    if unit == "day":
        return local_dt - timedelta(days=amount)
    months = amount if unit == "month" else amount * 12
    y, m = local_dt.year, local_dt.month - months
    while m <= 0:
        m += 12
        y -= 1
    day = min(local_dt.day, calendar.monthrange(y, m)[1])
    return local_dt.replace(year=y, month=m, day=day)


def _epoch_ms_to_naive_utc(ms: int) -> datetime:
    try:
        return datetime.fromtimestamp(int(ms) / 1000.0, UTC).replace(tzinfo=None)
    except (OverflowError, OSError, ValueError) as e:
        raise _bad("时间戳非法：" + str(ms)) from e


def _validate_times(times: list[int] | None, label: str) -> tuple[datetime, datetime]:
    if not times or len(times) != 2:
        raise _bad(label + "需要给出开始与结束两个时间戳（毫秒）")
    start = _epoch_ms_to_naive_utc(times[0])
    end = _epoch_ms_to_naive_utc(times[1])
    if start > end:
        raise _bad("开始时间不能晚于结束时间")
    return start, end


# ═══════════ ① /analysis/project-statistics/init ═════════════════════
@service(
    perm="analysis:read", effect="read", name="analysis_project_stat_init",
    description="项目统计筛选候选项（0129/0131，对位 MS /report/test/case/count/initData）："
                "用例类型/等级/状态/创建人/维护人。创建人/维护人取项目成员（project_member）。",
    http={"method": "GET", "path": "/analysis/project-statistics/init", "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_project_stat_init(
        payload: schemas.ProjectStatInitIn, ctx) -> schemas.ProjectStatInitOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    members = (await ctx.db.execute(
        select(APP_USER.c.id, APP_USER.c.name)
        .select_from(PROJECT_MEMBER.join(APP_USER, PROJECT_MEMBER.c.user_id == APP_USER.c.id))
        .where(PROJECT_MEMBER.c.project_id == payload.project_id)
    )).all()
    user_opts = sorted(
        [schemas.OptionItem(id=r[0], label=r[1] or r[0]) for r in members],
        key=lambda o: (o.label, o.id),
    )
    # 等级四档直接来自 functional.models.PRIORITIES（P0..P3，与 MS 一致的 4 档）；
    # 状态三态来自 CASE_STATUSES（prepare/underway/completed）——label 用原码，
    # 中文显示由前端既有词表 api/functional.ts:CASE_STATUS_LABELS 负责（不在此另写一份中文）。
    return schemas.ProjectStatInitOut(
        casetype=[schemas.OptionItem(id=k, label=v)
                  for k, v in schemas.CASE_TYPE_LABELS.items()],
        caselevel=[schemas.OptionItem(id=p, label=p) for p in PRIORITIES],
        casestatus=[schemas.OptionItem(id=s, label=s) for s in CASE_STATUSES],
        creator=user_opts,
        maintainer=user_opts,
        notes=[],
    )


# ═══════════ ② 用例统计（case-count）═════════════════════════════════
def _validated_filters(payload: schemas.CaseCountIn) -> list[schemas.CaseCountFilterIn]:
    out: list[schemas.CaseCountFilterIn] = []
    for f in payload.filters:
        if not f.type and not f.values:
            continue  # MS 筛选器初始空行（type=""），不是一条真筛选
        if f.type not in schemas.FILTER_TYPES:
            raise _bad("未知筛选项：" + str(f.type))
        vals = [str(v).strip() for v in f.values if str(v).strip() != ""]
        if not vals:
            continue  # MS 只在 values 非空时 setFilterSearchList
        out.append(schemas.CaseCountFilterIn(type=f.type, values=vals))
    return out


def _resolve_case_count_window(
        payload: schemas.CaseCountIn, now_utc: datetime) -> tuple[datetime, datetime, dict]:
    if payload.time_type == "fixedTime":
        start, end = _validate_times(payload.times, "固定时间")
        return start, end, {"time_type": "fixedTime", "start": _iso(start), "end": _iso(end)}
    tf = payload.time_filter
    if tf.time_range_unit == "day" and tf.time_range > MAX_DYNAMIC_DAYS:
        raise _bad("动态时间按「天」最多 " + str(MAX_DYNAMIC_DAYS) + "（MS 筛选上限）")
    if tf.time_range_unit == "month" and tf.time_range > MAX_DYNAMIC_MONTHS:
        raise _bad("动态时间按「月」最多 " + str(MAX_DYNAMIC_MONTHS) + "（MS 筛选上限）")
    if tf.time_range_unit == "year" and tf.time_range > MAX_DYNAMIC_YEARS:
        raise _bad("动态时间按「年」最多 " + str(MAX_DYNAMIC_YEARS) + "（MS 筛选上限）")
    local_now = now_utc.astimezone(DISPLAY_TZ)
    start_local = _shift_calendar(local_now, tf.time_range, tf.time_range_unit)
    start = start_local.astimezone(UTC).replace(tzinfo=None)
    end = local_now.astimezone(UTC).replace(tzinfo=None)
    return start, end, {
        "time_type": "dynamicTime", "start": _iso(start), "end": _iso(end),
        "time_range": tf.time_range, "time_range_unit": tf.time_range_unit,
    }


def _planned_exclusions(xaxis: str, filters: list[schemas.CaseCountFilterIn]) -> dict[str, list[str]]:
    """按 MS TestCaseCountService 的排除表算出「哪些类型不参与」及原因（逐类型累积）。"""
    out: dict[str, list[str]] = {}

    def add(t: str, why: str) -> None:
        out.setdefault(t, []).append(why)

    if xaxis == "maintainer":
        add("apiCase", "按维护人统计时接口用例不参与（MS TestCaseCountService 同口径）")
        add("loadCase", "按维护人统计时性能用例不参与（MS TestCaseCountService 同口径）")
    if xaxis == "casestatus":
        add("apiCase", "按用例状态统计时接口用例不参与（MS TestCaseCountService 同口径）")
    if xaxis == "caselevel":
        add("loadCase", "按用例等级统计时性能用例不参与（MS TestCaseCountService 同口径）")
    ftypes = {f.type for f in filters}
    if "maintainer" in ftypes:
        add("apiCase", "存在维护人筛选时接口用例不参与（MS 同口径）")
        add("loadCase", "存在维护人筛选时性能用例不参与（MS 同口径）")
    if "casestatus" in ftypes:
        add("apiCase", "存在用例状态筛选时接口用例不参与（MS 同口径）")
    if "caselevel" in ftypes:
        add("loadCase", "存在用例等级筛选时性能用例不参与（MS 同口径）")
    return out


async def _fetch_count_rows(db, spec: CaseTypeDef, project_id: str,
                            start: datetime, end: datetime) -> list[tuple]:
    """取一类用例在窗口内的行（created_at 落窗；回收站不进数）。

    选 5 列：created_at / creator / maintainer / level / status。该类型没有的列用
    `literal(None)` 占位，读侧统一按「空值 → 哨兵桶」处理。
    """
    cols = [
        spec.tbl.c.created_at,
        spec.creator_col if spec.creator_col is not None else literal(None),
        spec.maintainer_col if spec.maintainer_col is not None else literal(None),
        spec.level_col if spec.level_col is not None else literal(None),
        spec.status_col if spec.status_col is not None else literal(None),
    ]
    stmt = select(*cols).where(
        spec.tbl.c.project_id == project_id,
        spec.tbl.c.status != "recycled",
        spec.tbl.c.created_at >= start,
        spec.tbl.c.created_at <= end,
    )
    rows = (await db.execute(stmt)).all()
    return [(r[0], r[1], r[2], r[3], r[4]) for r in rows]


def _row_keys(spec: CaseTypeDef, creator: object, maintainer: object,
              level: object, status: object) -> dict[str, str]:
    return {
        "casetype": spec.key,
        "creator": _key(creator, UNATTRIBUTED),
        "maintainer": _key(maintainer, UNASSIGNED),
        "casestatus": _status_key(status),
        "caselevel": _key(level, UNSET),
    }


def _filter_values(f: schemas.CaseCountFilterIn) -> set[str]:
    if f.type == "casestatus":
        return {v.strip().lower() for v in f.values}
    return {v.strip() for v in f.values}


def _matches(keys: dict[str, str], filters: list[schemas.CaseCountFilterIn],
             filter_type: str) -> bool:
    if not filters:
        return True
    results = [keys[f.type] in _filter_values(f) for f in filters]
    return all(results) if filter_type == "And" else any(results)


async def _compute_case_count(ctx, payload: schemas.CaseCountIn) -> schemas.CaseCountOut:
    """用例统计核心计算（服务与历史报表动态时间重算共用同一份，不写第二份口径）。"""
    assert ctx.db is not None
    db = ctx.db
    pid = payload.project_id
    if payload.xaxis not in schemas.XAXIS_VALUES:
        raise _bad("未知横轴：" + str(payload.xaxis))
    requested: list[str] = []
    for t in payload.yaxis or list(schemas.CASE_TYPE_KEYS):
        if t not in schemas.CASE_TYPE_KEYS:
            raise _bad("未知纵轴用例类型：" + str(t))
        if t not in requested:
            requested.append(t)
    if not requested:
        requested = list(schemas.CASE_TYPE_KEYS)
    filters = _validated_filters(payload)
    start, end, window = _resolve_case_count_window(payload, datetime.now(UTC))

    out = schemas.CaseCountOut(project_id=pid, xaxis=payload.xaxis, yaxis=requested, window=window)
    planned = _planned_exclusions(payload.xaxis, filters)
    computed: list[CaseTypeDef] = []
    for t in requested:
        spec = CASE_TYPES[t]
        if t in planned:
            out.excluded.append(schemas.ExclusionOut(
                type=t, label=spec.label, reason="；".join(dict.fromkeys(planned[t]))))
            continue
        if not match_perm(ctx.perms, spec.content_perm):
            out.unavailable.append(schemas.ExclusionOut(
                type=t, label=spec.label, perm=spec.content_perm,
                reason="缺 " + spec.content_perm + "，该类未取数（非 0）"))
            continue
        computed.append(spec)
    out.computed_types = [s.key for s in computed]
    out.caliber = [
        "四类用例与 MS TestCaseCountService 同口径（功能/接口/场景/性能）；UI 用例不在该四类轴内",
        "时间轴按创建时间过滤；回收站（status=recycled）不进数",
    ]
    if any(s.key == "apiCase" for s in computed) and payload.xaxis == "creator":
        out.caliber.append("接口用例模型未记录创建人列，创建人轴归「" + UNATTRIBUTED + "」桶")
    if payload.xaxis == "casestatus" and any(s.key in ("scenarioCase", "loadCase") for s in computed):
        out.caliber.append("场景/性能用例的状态列在本仓是 normal/recycled 两态，原值分桶不翻译")

    if not computed:
        out.note = "当前条件下没有可统计的用例类型（见 excluded / unavailable）"
        return out

    agg: dict[str, dict[str, int]] = {}
    order: list[str] = []
    scanned = 0
    user_ids: set[str] = set()
    for spec in computed:
        rows = await _fetch_count_rows(db, spec, pid, start, end)
        for _created_at, creator, maintainer, level, status in rows:
            keys = _row_keys(spec, creator, maintainer, level, status)
            if not _matches(keys, filters, payload.filter_type):
                continue
            scanned += 1
            gkey = keys[payload.xaxis]
            if gkey not in agg:
                agg[gkey] = {}
                order.append(gkey)
            agg[gkey][spec.key] = agg[gkey].get(spec.key, 0) + 1
            if payload.xaxis in ("creator", "maintainer") and gkey not in (UNATTRIBUTED, UNASSIGNED):
                user_ids.add(gkey)

    # MS 的零值补桶：xaxis=casetype 时每个已计算类型都出桶；筛选字段与横轴同名时，
    # 每个被选中的筛选值都出桶（选中即展示，哪怕真实 0 条）。
    if payload.xaxis == "casetype":
        for spec in computed:
            if spec.key not in agg:
                agg[spec.key] = {}
                order.append(spec.key)
    for f in filters:
        if f.type != payload.xaxis:
            continue
        for raw_v in f.values:
            v = raw_v.strip().lower() if payload.xaxis == "casestatus" else raw_v.strip()
            if v and v not in agg:
                agg[v] = {}
                order.append(v)

    def total_of(k: str) -> int:
        return sum(agg[k].get(s.key, 0) for s in computed)

    if payload.order == "desc":
        order = sorted(order, key=lambda k: (-total_of(k), order.index(k)))
    elif payload.order == "asc":
        order = sorted(order, key=lambda k: (total_of(k), order.index(k)))

    names = await _resolve_users(db, sorted(user_ids))
    for k in order:
        if payload.xaxis in ("creator", "maintainer"):
            label = k if k in (UNATTRIBUTED, UNASSIGNED) else names.get(k, k)
        elif payload.xaxis == "casetype":
            label = CASE_TYPES[k].label if k in CASE_TYPES else k
        else:
            label = k
        counts: dict[str, int | None] = {}
        for t in requested:
            counts[t] = agg[k].get(t, 0) if t in out.computed_types else None
        out.groups.append(schemas.CaseCountGroup(
            key=k, label=label, counts=counts, total=total_of(k)))
    out.categories = [g.label for g in out.groups]
    for spec in computed:
        out.series.append(schemas.CaseCountSeries(
            type=spec.key, label=spec.label,
            values=[g.counts.get(spec.key) for g in out.groups]))
    out.scanned = scanned
    out.total_partial = bool(out.unavailable)
    notes: list[str] = []
    if out.unavailable:
        notes.append("合计不含未取数类型：" + "、".join(u.label for u in out.unavailable))
    if out.excluded:
        notes.append("本次口径未包含：" + "、".join(e.label for e in out.excluded) + "（原因见 excluded）")
    out.note = "；".join(notes)
    return out


@service(
    perm="analysis:read", effect="read", name="analysis_project_stat_case_count",
    description="项目统计·用例统计（0129/0131，对位 MS /report/test/case/count/getReport）："
                "横轴 creator/maintainer/casetype/casestatus/caselevel × 四类用例纵轴，固定/动态"
                "时间窗，And/Or 高级筛选（最多 5 条），排序 default/desc/asc；缺某类内容位时该类"
                "计数为 null（非 0）并进 unavailable。",
    http={"method": "POST", "path": "/analysis/project-statistics/case-count",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_project_stat_case_count(
        payload: schemas.CaseCountIn, ctx) -> schemas.CaseCountOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    return await _compute_case_count(ctx, payload)


# ═══════════ ③ 用例分析（case-analysis，趋势/活动）═════════════════════
async def _compute_case_analysis(ctx, payload: schemas.CaseAnalysisIn) -> schemas.CaseAnalysisOut:
    """功能用例逐日新增/修改序列（对位 MS TestAnalysisService，只统计功能用例）。

    时间口径（MS TestAnalysisService）：
    - 缺省时间窗 = 最近 7 天（now-7d → now）；
    - 「新增用例」按 created_at 落桶；「修改用例」按 updated_at 落桶且要求
      updated_at != created_at（纯新建只进新增，不进修改——MS track remote 同口径）；
    - 逐日补全（含 0 的日期也出一行/一点），前端绘图不跳日。
    """
    assert ctx.db is not None
    db = ctx.db
    now = datetime.now(UTC)
    if payload.times:
        start, end = _validate_times(payload.times, "时间范围")
    else:
        end = now.replace(tzinfo=None)
        start = (now - timedelta(days=ANALYSIS_DEFAULT_DAYS)).replace(tzinfo=None)
    span_days = (date.fromisoformat(day_local(end))
                 - date.fromisoformat(day_local(start))).days
    if span_days > MAX_ANALYSIS_DAYS:
        raise _bad("时间跨度最多 " + str(MAX_ANALYSIS_DAYS) + " 天")

    projects = list(dict.fromkeys(payload.projects or [payload.project_id]))
    out = schemas.CaseAnalysisOut(
        project_id=payload.project_id, projects=projects,
        window={"start": _iso(start), "end": _iso(end)},
        caliber=[
            "数据源为功能用例（functional_case）；MS 用例分析同样只统计功能用例",
            "「新增用例」按 created_at 分桶；「修改用例」按 updated_at 分桶且要求 updated_at≠created_at"
            "（同一条用例一天内多次修改只计 1 次）",
        ])
    allowed: list[str] = []
    warnings: list[str] = []
    # 跨项目逐个过数据权限门（非成员 403）；内容位逐项目判，缺位的项目不进数。
    origin_perms = set(ctx.perms)
    for p in projects:
        await ensure_project_access(ctx, p)
        if match_perm(ctx.perms, "functional:case:read"):
            allowed.append(p)
        else:
            warnings.append("项目 " + p + " 缺 functional:case:read，未计入")
    ctx.perms = origin_perms
    out.note = "；".join(warnings)
    if not allowed:
        out.note = "缺 functional:case:read，用例分析未出数（非 0）"
        return out
    if len(allowed) > 1 and payload.modules:
        raise _bad("多项目时不支持按模块筛选（MS 筛选器在多项目时同样禁用模块树）")

    stmt = select(
        FUNCTIONAL_CASE.c.created_at, FUNCTIONAL_CASE.c.updated_at, FUNCTIONAL_CASE.c.owner_id,
    ).where(
        FUNCTIONAL_CASE.c.project_id.in_(allowed),
        FUNCTIONAL_CASE.c.status != "recycled",
        ((FUNCTIONAL_CASE.c.created_at >= start) & (FUNCTIONAL_CASE.c.created_at <= end))
        | ((FUNCTIONAL_CASE.c.updated_at >= start) & (FUNCTIONAL_CASE.c.updated_at <= end)),
    )
    if payload.modules:
        stmt = stmt.where(FUNCTIONAL_CASE.c.module_id.in_(payload.modules))
    if payload.prioritys:
        stmt = stmt.where(FUNCTIONAL_CASE.c.priority.in_(payload.prioritys))
    if payload.users:
        stmt = stmt.where(FUNCTIONAL_CASE.c.owner_id.in_(payload.users))
    rows_raw = (await db.execute(stmt)).all()

    start_day = date.fromisoformat(day_local(start))
    end_day = date.fromisoformat(day_local(end))
    dates = [(start_day + timedelta(days=i)).isoformat() for i in range((end_day - start_day).days + 1)]
    date_set = set(dates)
    create_by_day: dict[str, int] = {}
    update_by_day: dict[str, int] = {}
    per_user: dict[str, dict[str, dict[str, int]]] = {}

    def _bump(bucket: dict[str, int], d: str) -> None:
        if d in date_set:
            bucket[d] = bucket.get(d, 0) + 1

    for created_at, updated_at, owner_id in rows_raw:
        c_naive = utc_naive(created_at) if created_at is not None else None
        u_naive = utc_naive(updated_at) if updated_at is not None else None
        c_day = None
        if c_naive is not None and start <= c_naive <= end:
            c_day = day_local(c_naive)
            if c_day in date_set:
                _bump(create_by_day, c_day)
                if owner_id:
                    _bump(per_user.setdefault(owner_id, {"create": {}, "update": {}})["create"], c_day)
        if u_naive is not None and (c_naive is None or u_naive != c_naive) and start <= u_naive <= end:
            u_day = day_local(u_naive)
            if u_day in date_set:
                _bump(update_by_day, u_day)
                if owner_id:
                    _bump(per_user.setdefault(owner_id, {"create": {}, "update": {}})["update"], u_day)

    if payload.users:
        user_names = await _resolve_users(db, payload.users)
        for d in dates:
            children: list[schemas.CaseAnalysisChild] = []
            for u in payload.users:
                counts = per_user.get(u, {"create": {}, "update": {}})
                children.append(schemas.CaseAnalysisChild(
                    user_id=u, name=user_names.get(u, u),
                    create_count=counts["create"].get(d, 0),
                    update_count=counts["update"].get(d, 0),
                ))
            out.rows.append(schemas.CaseAnalysisRow(
                date=d,
                create_count=sum(c.create_count for c in children),
                update_count=sum(c.update_count for c in children),
                children=children,
            ))
        for u in payload.users:
            counts = per_user.get(u, {"create": {}, "update": {}})
            uname = user_names.get(u, u)
            for kind, suffix, label in (("create", "新增用例", "新增用例"),
                                        ("update", "修改用例", "修改用例")):
                out.series.append(schemas.CaseAnalysisSeries(
                    key=u + ":" + kind, name=uname + "-" + label, kind=kind, user_id=u,
                    values=[counts[kind].get(d, 0) for d in dates]))
    else:
        for d in dates:
            out.rows.append(schemas.CaseAnalysisRow(
                date=d, create_count=create_by_day.get(d, 0),
                update_count=update_by_day.get(d, 0)))
        out.series.append(schemas.CaseAnalysisSeries(
            key="create", name="新增用例", kind="create",
            values=[create_by_day.get(d, 0) for d in dates]))
        out.series.append(schemas.CaseAnalysisSeries(
            key="update", name="修改用例", kind="update",
            values=[update_by_day.get(d, 0) for d in dates]))
    out.dates = dates
    out.total_create = sum(r.create_count for r in out.rows)
    out.total_update = sum(r.update_count for r in out.rows)
    if payload.projects:
        out.caliber.append("多项目口径：按所选项目合并统计（已逐项目校验成员与内容权限）")
    return out


@service(
    perm="analysis:read", effect="read", name="analysis_project_stat_case_analysis",
    description="项目统计·用例分析（0129/0131，对位 MS /report/test/analysis/getReport）：功能"
                "用例逐日新增/修改序列，支持时间范围、多项目、模块、优先级 P0-P3、维护人筛选；"
                "指定维护人时按维护人拆子行（树表）。缺 functional:case:read 降级为空+说明。",
    http={"method": "POST", "path": "/analysis/project-statistics/case-analysis",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_project_stat_case_analysis(
        payload: schemas.CaseAnalysisIn, ctx) -> schemas.CaseAnalysisOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    return await _compute_case_analysis(ctx, payload)


# ═══════════ ④ 历史报表（/analysis/statistics-history*）══════════════════
DEFAULT_HISTORY_NAME = {"TEST_CASE_COUNT": "用例统计报表", "TEST_CASE_ANALYSIS": "用例分析报表"}


def _history_item(r: StatisticsReport, uid: str | None) -> schemas.StatisticsHistoryItem:
    return schemas.StatisticsHistoryItem(
        id=r.id, project_id=r.project_id, name=r.name, report_type=r.report_type,
        created_by=r.created_by, created_at=_iso(r.created_at), updated_at=_iso(r.updated_at),
        is_mine=(r.created_by == uid),
    )


def _history_out(r: StatisticsReport, uid: str | None, *, recomputed: bool = False,
                 note: str = "", data_option: dict | None = None) -> schemas.StatisticsHistoryOut:
    return schemas.StatisticsHistoryOut(
        id=r.id, project_id=r.project_id, name=r.name, report_type=r.report_type,
        created_by=r.created_by, created_at=_iso(r.created_at), updated_at=_iso(r.updated_at),
        is_mine=(r.created_by == uid),
        select_option=dict(r.select_option or {}),
        data_option=dict(data_option if data_option is not None else (r.data_option or {})),
        recomputed=recomputed, note=note,
    )


async def _get_history(db, project_id: str, report_id: str) -> StatisticsReport:
    row = (await db.execute(
        select(StatisticsReport).where(
            StatisticsReport.id == report_id,
            StatisticsReport.project_id == project_id,
        )
    )).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "历史报表不存在", 404, {"report_id": report_id})
    return row


def _check_history_owner(row: StatisticsReport, ctx) -> None:
    if row.created_by != ctx.user_id and not ctx.is_system_admin:
        raise ApiError("forbidden", "只有报表创建人或管理员能修改/删除这份历史报表", 403)


@service(
    perm="analysis:read", effect="read", name="analysis_statistics_history_list",
    description="历史报表列表（0129/0131，对位 MS /history/report/selectByParams）：按项目+报表"
                "类型+名称筛选，tab=mine 只看我创建的；创建时间倒序。不含展示数据体。",
    http={"method": "GET", "path": "/analysis/statistics-history", "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_statistics_history_list(
        payload: schemas.StatisticsHistoryListIn, ctx) -> schemas.StatisticsHistoryListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    if payload.report_type and payload.report_type not in schemas.REPORT_TYPES:
        raise _bad("未知报表类型：" + str(payload.report_type))
    stmt = select(StatisticsReport).where(StatisticsReport.project_id == payload.project_id)
    if payload.report_type:
        stmt = stmt.where(StatisticsReport.report_type == payload.report_type)
    if payload.name and payload.name.strip():
        stmt = stmt.where(StatisticsReport.name.contains(payload.name.strip(), autoescape=True))
    if payload.tab == "mine":
        stmt = stmt.where(StatisticsReport.created_by == ctx.user_id)
    rows = (await ctx.db.execute(
        stmt.order_by(StatisticsReport.created_at.desc(), StatisticsReport.id.desc())
    )).scalars().all()
    return schemas.StatisticsHistoryListOut(
        items=[_history_item(r, ctx.user_id) for r in rows])


@service(
    perm="analysis:update", effect="write", name="analysis_statistics_history_create",
    description="保存历史报表（0129/0131，对位 MS /history/report/create）：存查询配置 select_option"
                "与当时展示数据 data_option；缺省名按类型取「用例统计报表/用例分析报表」（MS 同）。",
    http={"method": "POST", "path": "/analysis/statistics-history",
          "tags": ["analysis"], "status": 201},
    tool=False, resident=False,
)
async def analysis_statistics_history_create(
        payload: schemas.StatisticsHistoryIn, ctx) -> schemas.StatisticsHistoryOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    if payload.report_type not in schemas.REPORT_TYPES:
        raise _bad("未知报表类型：" + str(payload.report_type))
    name = (payload.name or "").strip() or DEFAULT_HISTORY_NAME[payload.report_type]
    row = StatisticsReport(
        project_id=payload.project_id, name=name[:200], report_type=payload.report_type,
        select_option=dict(payload.select_option or {}),
        data_option=dict(payload.data_option or {}),
        created_by=ctx.user_id, updated_by=ctx.user_id,
    )
    ctx.db.add(row)
    await ctx.db.commit()
    await ctx.db.refresh(row)
    return _history_out(row, ctx.user_id)


@service(
    perm="analysis:read", effect="read", name="analysis_statistics_history_get",
    description="读取历史报表（0129/0131，对位 MS /history/report/selectById）：动态时间的用例统计"
                "报表按当前时间重算 data_option（MS reportHasUpdated 同义），固定时间原样回放。",
    http={"method": "GET", "path": "/analysis/statistics-history/{report_id}",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_statistics_history_get(
        payload: schemas.StatisticsHistoryGetIn, ctx) -> schemas.StatisticsHistoryOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:read")
    assert ctx.db is not None
    row = await _get_history(ctx.db, payload.project_id, payload.report_id)
    data = dict(row.data_option or {})
    recomputed = False
    note = ""
    select_option = dict(row.select_option or {})
    if row.report_type == "TEST_CASE_COUNT" and select_option.get("time_type") == "dynamicTime":
        try:
            req = schemas.CaseCountIn.model_validate(
                {**select_option, "project_id": payload.project_id})
            result = await _compute_case_count(ctx, req)
            data = {**data, "kind": "case-count", "result": result.model_dump()}
            recomputed = True
        except (ValidationError, ApiError) as e:
            note = "动态时间重算失败，返回保存时的数据：" + str(getattr(e, "message", e))[:120]
    return _history_out(row, ctx.user_id, recomputed=recomputed, note=note, data_option=data)


@service(
    perm="analysis:update", effect="write", name="analysis_statistics_history_update",
    description="更新历史报表（0129/0131，对位 MS /history/report/update 与 updateByRequest 合并）："
                "支持重命名与整包更新 select_option/data_option；仅创建人或管理员可改。",
    http={"method": "POST", "path": "/analysis/statistics-history/{report_id}/update",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_statistics_history_update(
        payload: schemas.StatisticsHistoryUpdateIn, ctx) -> schemas.StatisticsHistoryOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    row = await _get_history(ctx.db, payload.project_id, payload.report_id)
    _check_history_owner(row, ctx)
    if payload.report_type is not None:
        if payload.report_type not in schemas.REPORT_TYPES:
            raise _bad("未知报表类型：" + str(payload.report_type))
        row.report_type = payload.report_type
    if payload.name is not None:
        name = payload.name.strip()
        if not name:
            raise _bad("报表名称不能为空")
        row.name = name[:200]
    if payload.select_option is not None:
        row.select_option = dict(payload.select_option)
    if payload.data_option is not None:
        row.data_option = dict(payload.data_option)
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    await ctx.db.refresh(row)
    return _history_out(row, ctx.user_id)


@service(
    perm="analysis:update", effect="destructive", name="analysis_statistics_history_delete",
    description="删除历史报表（0129/0131，对位 MS /history/report/deleteByParam）：只删这份存档，"
                "不碰它查询的用例数据；仅创建人或管理员可删。",
    http={"method": "POST", "path": "/analysis/statistics-history/{report_id}/delete",
          "tags": ["analysis"]},
    tool=False, resident=False,
)
async def analysis_statistics_history_delete(
        payload: schemas.StatisticsHistoryDeleteIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("analysis:update")
    assert ctx.db is not None
    row = await _get_history(ctx.db, payload.project_id, payload.report_id)
    _check_history_owner(row, ctx)
    await ctx.db.delete(row)
    await ctx.db.commit()
    return schemas.StatisticsHistoryListOut(items=[])
