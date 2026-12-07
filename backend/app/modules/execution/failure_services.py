"""D422 失败可解释性的读面：失败类型分布聚合 + 单 run 的 flaky（疑似不稳定）判定。

为什么单独成文件（同 report_services 与 services 分文件的判据）：读面口径不同——
运行记录页看单行，报告中心看结论集，这里看**聚合与推断**。两半都 import 词表真源
`app/shared/failure_kind.py`，本文件不另造失败定义。

分布端点与 flaky 端点放一起的理由：它们是同一份数据的两种读法（词表桶计数 /
同主体窗口采样），共享 KV/词表 import 与「终态集合」口径，拆开只会让两处各自漂。

口径纪律：
- 分布只数「会被归因的终态」（WRITTEN_STATUSES = failed/error/cancelled）。
  passed/fake_error 不是失败，queued/running 没有结论——都不进分母。
- `failure_kind IS NULL` 单列成「未分类」桶（UNCLASSIFIED_KEY），**不并入任何具名
  类型**：NULL = 未判定（含词表落地前的全部存量，迁移 0092 零回填），把它算进
  「超时」就是说谎。
- flaky 是**推断**，不是结论：响应字段叫 suspect/「疑似不稳定」，证据（样本/通过/
  失败数）随行给出；UI 侧只做提示语气，不许渲染成「失败」。
"""
from __future__ import annotations

from pydantic import BaseModel, Field
from sqlalchemy import JSON, column, func, select, table

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.modules.execution.models import RunRecord
from app.modules.execution.report_services import _parse_iso
from app.modules.execution.services import (
    SUBJECT_TYPE_PATTERN,
    RunGetIn,
    settle_dead_run,
)
from app.shared.failure_kind import (
    FAILURE_KIND_LABELS,
    FAILURE_KIND_SUGGESTIONS,
    FAILURE_KINDS,
    FLAKY_FAIL_STATUSES,
    FLAKY_MIN_SAMPLES,
    FLAKY_PASS_STATUSES,
    FLAKY_SAMPLE_STATUSES,
    UNCLASSIFIED_KEY,
    UNCLASSIFIED_LABEL,
    WRITTEN_STATUSES,
)

# 表名反射 kv_setting（taskcenter/services.py 同款先例，§210.61.7：不 import 别的模块
# 的 ORM；value 列是 JSON 列，反射须显式带 JSON 类型，否则读腿拿到裸文本）。
KV_SETTING = table(
    "kv_setting", column("key"), column("value", JSON),
    column("id"), column("created_at"), column("updated_at"),
)

# flaky 窗口的默认样本数 N=15，推导（不是拍脑袋）：
# - 地板是 FLAKY_MIN_SAMPLES=5：少于 5 个样本时，一次「配置改坏了又改回来」的
#   两连败+三连过就冒充随机不稳定，没有统计资格。
# - 上限侧：小团队 CI 的常态是每晚/每触发跑一轮，15 个已完成样本 ≈ 1~2 周窗口，
#   足够看出「过-败-过」两次来回（flaky 的行为定义就是来回，不是各一次）；
#   同时不至于旧到把「三个月前的老故障」混进今天的判定。
# - kv_setting `flaky_window_samples` 可配置：读腿只在 int 且 ≥ FLAKY_MIN_SAMPLES
#   时采用（配一个 2 进去 = 造一台专门产误报的机器，那不是一个诚实的窗口），
#   缺行/非 int/过小一律回落 15——同 report_retention_days 的回落纪律。
FLAKY_WINDOW_KEY = "flaky_window_samples"
FLAKY_WINDOW_DEFAULT = 15

# 未分类桶的「下一步建议」也是话术，但 NULL 不是词表键，建议不进 FAILURE_KIND_SUGGESTIONS
# （那张表逐键对应 pattern 里的键，测试对表会盯）。
_UNCLASSIFIED_SUGGESTION = ("这批行没有归因依据（词表落地前的存量，或定论句里信号不足）："
                            "逐条看错误信息；确认口径后可回填，不自动猜。")


class FailureDistributionIn(BaseModel):
    project_id: str
    # 时间窗：COALESCE(started_at, created_at) 闭区间（D177 口径与报告中心同尺——
    # 裸 started_at 会让 queued/老行可排序却永不可命中，默认视图静默漏行）。
    since: str | None = None
    until: str | None = None
    # 主体轴（可选）：按对象类型/具体对象下钻。project_id 仍是作用域参数，不是筛选项。
    subject_type: str | None = Field(default=None, pattern=SUBJECT_TYPE_PATTERN)
    subject_id: str | None = None
    # 视图口径与报告中心同默认（Review Focus 11：调试过程不污染质量结论）；可显式放开。
    include_debug: bool = False


class FailureDistributionItem(BaseModel):
    kind: str          # 词表键，或 unknown（NULL 桶）
    label: str
    suggestion: str
    count: int


class FailureDistributionOut(BaseModel):
    project_id: str
    since: str | None = None      # 回显生效窗口（原样回显入参，口径解释权在调用方）
    until: str | None = None
    include_debug: bool = False
    subject_type: str | None = None
    subject_id: str | None = None
    total: int                    # 被统计的终态行合计（failed+error+cancelled，含未判定）
    items: list[FailureDistributionItem] = Field(default_factory=list)


class FlakyOut(BaseModel):
    run_id: str
    subject_type: str
    subject_id: str
    # suspect 是推断位：True 只说「近窗内既过又败且样本够」，不说「这次运行的错是假的」。
    suspect: bool
    label: str | None = None      # suspect=True 时为「疑似不稳定」，否则 None（前端不猜）
    samples: int                  # 窗口内已完成样本数（含误报/取消——它们占样本位）
    passes: int                   # passed 数
    fails: int                    # failed+error 数（workbench FAIL_STATUSES 同尺）
    inconclusive: int             # 两桶都不进的样本（fake_error/cancelled）
    window: int                   # 生效的 N（kv_setting 或回落值）
    min_samples: int              # 判定地板：samples < 此值时 suspect 恒 False


@service(
    perm="api:run:read", effect="read", name="run_failure_distribution",
    description="失败类型分布聚合：项目内 failed/error/cancelled 终态按 failure_kind 计数"
                "（NULL 单列未分类桶），支持时间窗与主体轴",
    http={"method": "GET", "path": "/runs/failure-distribution", "tags": ["execution"]},
    resident=False,
)
async def run_failure_distribution(payload: FailureDistributionIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:read")
    assert ctx.db is not None
    # 静态段路由 /runs/failure-distribution 不会被 /runs/{run_id} 吃掉：build_router
    # 按路径参数个数排序（静态段先注册），test_d403 的教训在投影层兑现，不靠 import 顺序。
    stmt = (
        select(RunRecord.failure_kind, func.count())
        .where(RunRecord.project_id == payload.project_id,
               RunRecord.status.in_(WRITTEN_STATUSES))
    )
    if not payload.include_debug:
        stmt = stmt.where(RunRecord.trigger != "debug")
    if payload.subject_type:
        stmt = stmt.where(RunRecord.subject_type == payload.subject_type)
    if payload.subject_id:
        stmt = stmt.where(RunRecord.subject_id == payload.subject_id)
    since = _parse_iso(payload.since)
    until = _parse_iso(payload.until)
    if since or until:
        sort_key = func.coalesce(RunRecord.started_at, RunRecord.created_at)
        if since:
            stmt = stmt.where(sort_key >= since)
        if until:
            stmt = stmt.where(sort_key <= until)
    rows = (await ctx.db.execute(stmt.group_by(RunRecord.failure_kind))).all()
    counts: dict[str | None, int] = {k: int(c) for k, c in rows}
    # 展示序 = 词表枚举序（两端同一份固定序，前端不排序）；NULL 桶固定垫底。
    # 计数为 0 的键也出行：词表是稳定骨架，缺桶 = 「这类今天没有」，不是「这类不存在」。
    items = [FailureDistributionItem(
        kind=k, label=FAILURE_KIND_LABELS[k],
        suggestion=FAILURE_KIND_SUGGESTIONS[k], count=counts.get(k, 0))
        for k in FAILURE_KINDS]
    unknown = counts.get(None, 0)
    items.append(FailureDistributionItem(
        kind=UNCLASSIFIED_KEY, label=UNCLASSIFIED_LABEL,
        suggestion=_UNCLASSIFIED_SUGGESTION, count=unknown))
    return FailureDistributionOut(
        project_id=payload.project_id, since=payload.since, until=payload.until,
        include_debug=payload.include_debug, subject_type=payload.subject_type,
        subject_id=payload.subject_id, total=sum(counts.values()), items=items)


async def _flaky_window(db) -> int:
    """窗口 N：kv_setting `flaky_window_samples`（int 且 ≥ 地板才采用），否则回落 15。

    回落纪律同 report_retention_days：缺行/非 int/低于地板都用默认值——把地板配穿
    等于给「一次抖动冒充 flaky」开门，那不是可配置项而是误报发生器。
    """
    val = (await db.execute(
        select(KV_SETTING.c.value).where(KV_SETTING.c.key == FLAKY_WINDOW_KEY)
    )).scalar()
    if isinstance(val, int) and not isinstance(val, bool) and val >= FLAKY_MIN_SAMPLES:
        return val
    return FLAKY_WINDOW_DEFAULT


@service(
    perm="api:run:read", effect="read", name="run_flaky",
    description="单 run 所属对象的 flaky 推断：同主体近 N 次已完成运行既过又败 ⇒ 疑似不稳定"
                "（返回样本/通过/失败数等证据，不只布尔）",
    http={"method": "GET", "path": "/runs/{run_id}/flaky", "tags": ["execution"]},
    resident=False,
)
async def run_flaky(payload: RunGetIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("api:run:read")
    assert ctx.db is not None
    r = (await ctx.db.execute(
        select(RunRecord).where(RunRecord.id == payload.run_id,
                                RunRecord.project_id == payload.project_id)
    )).scalars().first()
    if r is None:
        raise ApiError("not_found", "运行记录不存在", 404, {"run_id": payload.run_id})
    await settle_dead_run(ctx.db, r)  # 查询即自愈（同 run_get）：死 running 先定论再采样
    window = await _flaky_window(ctx.db)
    # 采样窗 = 同项目同主体的最近 N 个**已完成**样本（含 trigger=debug 与本次自身）：
    # flaky 问的是「这个对象的行为会不会来回摆」，每一次已完成执行都是行为证据，
    # debug 也不例外（api_definition 主体的运行本来就全是 debug——排除 debug 就永远零样本）。
    # queued/running 没有结论不进样本；fake_error/cancelled 占样本位但不进通过/失败两桶。
    rows = (await ctx.db.execute(
        select(RunRecord.status)
        .where(RunRecord.project_id == payload.project_id,
               RunRecord.subject_type == r.subject_type,
               RunRecord.subject_id == r.subject_id,
               RunRecord.status.in_(FLAKY_SAMPLE_STATUSES))
        .order_by(RunRecord.created_at.desc(), RunRecord.id.desc())
        .limit(window)
    )).scalars().all()
    statuses = [str(s) for s in rows]
    passes = sum(1 for s in statuses if s in FLAKY_PASS_STATUSES)
    fails = sum(1 for s in statuses if s in FLAKY_FAIL_STATUSES)
    samples = len(statuses)
    # 「既过又败」的判定不含样本量门槛的是行为，含门槛的才是结论——样本不足时
    # passes×fails>0 也压不住「配置改坏两天又修好」的形态，所以 suspect 三条腿缺一不可。
    suspect = samples >= FLAKY_MIN_SAMPLES and passes > 0 and fails > 0
    return FlakyOut(
        run_id=r.id, subject_type=r.subject_type, subject_id=r.subject_id,
        suspect=suspect, label="疑似不稳定" if suspect else None,
        samples=samples, passes=passes, fails=fails,
        inconclusive=samples - passes - fails, window=window,
        min_samples=FLAKY_MIN_SAMPLES)
