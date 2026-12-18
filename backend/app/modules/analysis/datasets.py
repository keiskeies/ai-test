"""报表域数据集目录（0096 / 计划 5.1，G09）：**整个报表域的口径真相源**。

一张报告能算什么，全部只在这一个文件里回答（分子谓词、分母谓词、空值语义、
cancelled 归属、可按哪些维度分组、可按哪些时间字段过滤、缺哪张内容权限位降级）。
`report_definition_services.py` 只按目录里登记的 key 取数——**用户字符串永远不直接
变成列名或 SQL**（导出/筛选条件是注入面，白名单目录是唯一入口）。

目录里每条口径都对齐仓内既有实现（分子/分母不许另起炉灶）：

- run 态分桶词表：`testplan/services.py:2127` 的 TERMINAL/FAILING/INFLIGHT/UNCOUNTED
  /CANCELLED（那里有 `_status_coverage_guard()` 对 RUN_STATUS_PATTERN 逐词对齐；
  这里 import 同一份常量，不复制第二份词表）。D363 裁定：**cancelled 既不计已执行、
  也不计失败，自成一桶**，但在「分母恒为 total」的率里留在分母（拉低通过率，
  与 `plan_report`/`analysis.plan-trend` 的口径注逐字一致）。
- 分母族只有一族：**分母恒为 total**（与 `analysis/schemas.PlanTrendPoint.pass_rate`、
  `testplan._rates` 同）。workbench 的 `_rate` 是另一族（分母扣 skip），那是运行步
  聚合的既有口径，本报表域**不采用**——同一张报表里两族分母并存必然被读错，
  取 plan 报告那一族（报表的主要读者看的是计划级报告）。
- 空值语义（任务书钉死）：**没有执行 ≠ 0%**。率的分母为 0 → 返回 null，
  前端画「—」/「未采集」，永远不画 0（0 冒充实测值是 D343 诚实条款的红线）。
- 计数族的分母语义同样显式：每个率指标带 `denominator_label`（人话口径），
  前端必须把它**显示在屏上**（卡片口径条），不许藏 tooltip。
- debug 运行：`trigger != "debug"` 是 base 谓词（testplan 的 plan_status 同款），
  筛选条件改不动 base（filters 与 base 是 AND 的两叠，白名单字段里没有 trigger 的
  「反选」路径）。
- 时间分桶复用 `shared/daywindow` 的 `window_start_utc`/`day_local`（台账 §139.4：
  全仓 0 处 SQL strftime/DATE(，分桶在 Python 侧，别写第四份）。粒度只开 day/month
  两个**日历**桶——周桶要做也得按日历周边界，拍脑袋的「每 7 天」是编造口径。

数据模型撑不起的 MS 指标（诚实清单，交付报告里同样点名）：评审通过率
（case_review 的结论口径住在 review 域，跨两表聚合的口径没人裁过）、缺陷趋势
（无状态变更流水，只有当前态）、执行耗时分布（elapsed_ms 有列但样本口径未裁）
——目录里**不放**算不出的指标，宁缺毋假。
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import case, column, literal, select, table
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.defect.models import DEFECT_END_STATUSES, Defect
from app.modules.execution.models import RunRecord
from app.modules.functional.models import FunctionalCase, FunctionalModule
from app.modules.testplan.models import PlanCaseLink, PlanFunctionalExec
from app.modules.testplan.services import (
    CANCELLED_STATUSES,
    FAILING_STATUSES,
    TERMINAL_STATUSES,
)
from app.shared.daywindow import day_local, utc_naive

# 口径版本：写进每个快照 payload。目录里的口径将来修订（改分子/分母/词表）必须 bump，
# 历史快照凭这格 + 自己存的 measures 元数据自证「我是按哪一版口径算的」。
# f2（D606）：四个数据集全部新增 created_by（创建人）分组维度——目录的轴清单变了，
# 属口径修订，按本注释的纪律 bump。f1 与 f2 的分子/分母/词表零差异：旧快照凭自存
# measures 元数据重放仍正确，差值对比只是「版本不同要标注」，不是「数变了」。
CALIBER_VERSION = "f2"

# app_user 反射（defect/services.py:83 同款局部 Core 表，不 import 用户域模型）。
APP_USER = table("app_user", column("id"), column("name"))

UNASSIGNED = "未指派"
UNSET = "未设置"
UNFILED = "未分类"   # 与 analysis/services.UNFILED 同词同义（模块维空值桶）
UNJUDGED = "未判定"  # failure_kind 空值桶（execution 模型注：NULL=未判定，不是没失败）
NOT_EXECUTED = "未执行"
# D606 created_by 空值桶。与 UNASSIGNED 刻意不同词：UNASSIGNED 是「有指派这个字段、
# 但没指到人」（如用例责任人、缺陷处理人），本桶是「这一行根本没记录创建人」——
# 前者是业务上的无主，后者是记录上的缺失。混用一个词，按创建人分桶时「没记录的」
# 会被读成「指到了无主」，桶义就脏了。文案与既有空值桶同风格（「未」字头、四字）。
UNATTRIBUTED = "未记录创建人"

GRANULARITIES = ("day", "month")


@dataclass(frozen=True)
class DimSpec:
    """一个可分组维度：列对象 + 空值桶名 + 可选的名字解析（id → 人话名）。"""
    key: str
    label: str
    column: object
    null_label: str
    resolve: str | None = None  # None | "user" | "module"


@dataclass(frozen=True)
class FilterSpec:
    """一个可筛选字段（白名单）：值只作绑定参数，绝不拼进 SQL 文本。"""
    key: str
    label: str
    column: object
    ops: tuple[str, ...] = ("eq", "in")


@dataclass(frozen=True)
class MeasureSpec:
    """一个指标。kind="count" 只有分子；kind="rate" 分子/分母各自独立谓词。

    谓词返回 SQLAlchemy 列表达式（每行 真/假）；引擎把它投影成 0/1 列后在 Python
    侧按桶求和（分桶纪律见模块 docstring）。`numerator=None` = 恒真（纯计数），
    `denominator=None` = 「本桶全部行」。
    """
    key: str
    label: str
    kind: str                          # "count" | "rate"
    numerator: Callable[[], object] | None
    denominator: Callable[[], object] | None
    numerator_label: str               # 分子口径（人话，进目录出参、上屏）
    denominator_label: str             # 分母口径（人话）——**必须显示在屏上，不藏 tooltip**
    null_semantics: str                # 分母 0 → null（画「—」不画 0%）等人话条款
    cancelled_note: str = ""           # cancelled 归属（哪些指标需要特别说明）


@dataclass(frozen=True)
class DatasetSpec:
    key: str
    label: str
    model: object
    time_field: object
    time_note: str
    base: tuple[Callable[[], object], ...]      # 基础谓词（回收站/debug…），筛选改不动
    joins: tuple[tuple[object, object], ...] = ()  # (target, onclause) 一律 LEFT OUTER
    dims: tuple[DimSpec, ...] = ()
    filters: tuple[FilterSpec, ...] = ()
    measures: tuple[MeasureSpec, ...] = ()
    content_perm: str = ""                       # 缺该位时该数据集降级（200+note，非 403）


def _unclosed() -> object:
    return Defect.status.notin_(sorted(DEFECT_END_STATUSES))


CASES = DatasetSpec(
    key="cases", label="功能用例",
    model=FunctionalCase, time_field=FunctionalCase.created_at,
    time_note="时间轴按用例创建时刻（created_at，非空列）",
    base=(lambda: FunctionalCase.status != "recycled",),  # 回收站不进数（D343 同口径）
    dims=(
        DimSpec("module", "模块", FunctionalCase.module_id, UNFILED, resolve="module"),
        DimSpec("priority", "优先级", FunctionalCase.priority, UNSET),
        DimSpec("case_status", "用例状态", FunctionalCase.case_status, UNSET),
        DimSpec("owner", "责任人", FunctionalCase.owner_id, UNASSIGNED, resolve="user"),
        # D606：创建人轴，**追加在尾部**（既有轴顺序一字不动）。owner 可空是常态（无主用例），
        # created_by 空 = 没记录创建人——两种缺失，两句话，所以两个桶不共用一个词。
        DimSpec("created_by", "创建人", FunctionalCase.created_by, UNATTRIBUTED, resolve="user"),
    ),
    filters=(
        FilterSpec("priority", "优先级", FunctionalCase.priority),
        FilterSpec("case_status", "用例状态", FunctionalCase.case_status),
    ),
    measures=(
        MeasureSpec("case_count", "用例数", "count", None, None,
                    numerator_label="窗口内全部未回收用例",
                    denominator_label="（计数指标，无分母）",
                    null_semantics="计数恒有值（0 是真话：窗口内确实没有）"),
        MeasureSpec("completed_rate", "完成率", "rate",
                    lambda: FunctionalCase.case_status == "completed", None,
                    numerator_label="case_status = completed 的用例",
                    denominator_label="全部未回收用例（分母恒为 total，含 prepare/underway）",
                    null_semantics="分母 0 → null（画「—」不画 0%）"),
    ),
    content_perm="functional:case:read",
)

PLAN_EXEC = DatasetSpec(
    key="plan_exec", label="计划执行（关联×结论）",
    model=PlanCaseLink, time_field=PlanCaseLink.created_at,
    time_note="时间轴按关联进入计划的时刻（link.created_at）。不用 executed_at：那列只对"
              "已执行行有值，用它分桶会把未执行行整体丢出分母、凭空抬高通过率",
    # 关联表没有回收站轴（撤关联是物理删行，D183），基础谓词为空是事实而非遗漏；
    # 未执行行必须留在分母，所以这里也不能加任何缩行谓词。
    base=(),
    joins=((PlanFunctionalExec, PlanFunctionalExec.link_id == PlanCaseLink.id),),
    dims=(
        DimSpec("subject_type", "对象类型", PlanCaseLink.subject_type, UNSET),
        DimSpec("result", "执行结论", PlanFunctionalExec.result, NOT_EXECUTED, resolve="result"),
        # D606：谁把这条用例挂进计划的（PlanCaseLink.created_by，testplan models.py 注
        # 「谁关联的」）。注意这是**关联行**的创建人，不是被挂用例的创建人——轴名如实叫
        # 「创建人」，口径在 label 之外的数据集文档里说清。追加在尾部，既有轴顺序不动。
        DimSpec("created_by", "创建人", PlanCaseLink.created_by, UNATTRIBUTED, resolve="user"),
    ),
    filters=(
        FilterSpec("subject_type", "对象类型", PlanCaseLink.subject_type),
        FilterSpec("result", "执行结论", PlanFunctionalExec.result),
    ),
    measures=(
        MeasureSpec("link_count", "关联数", "count", None, None,
                    numerator_label="计划内全部关联行",
                    denominator_label="（计数指标，无分母）",
                    null_semantics="计数恒有值"),
        MeasureSpec("exec_rate", "执行率", "rate",
                    lambda: PlanFunctionalExec.id.is_not(None), None,
                    numerator_label="已有执行结论的关联行（plan_functional_exec 有行）",
                    denominator_label="全部关联行（分母恒为 total，含未执行）",
                    null_semantics="分母 0 → null（画「—」不画 0%）"),
        MeasureSpec("pass_rate", "通过率", "rate",
                    lambda: PlanFunctionalExec.result == "pass", None,
                    numerator_label="结论为 pass 的关联行（blocked/skip 计未通过，"
                                    "口径同 D204 _functional_result：通过率只认 pass）",
                    denominator_label="全部关联行（分母恒为 total，未执行行留在分母拉低率——"
                                      "与 testplan 报告口径一致）",
                    null_semantics="分母 0 → null（画「—」不画 0%）",
                    cancelled_note="人工执行没有取消态；自动化对象的取消体现在 runs 数据集"),
    ),
    content_perm="testplan:plan:read",
)

RUNS = DatasetSpec(
    key="runs", label="运行记录",
    model=RunRecord, time_field=RunRecord.created_at,
    time_note="时间轴按记录创建时刻（created_at）。不用 started_at：排队未开跑的 run 该列为空，"
              "用它分桶会丢行",
    base=(lambda: RunRecord.trigger != "debug",),  # 默认视图不含调试（testplan 同口径）
    dims=(
        DimSpec("subject_type", "对象类型", RunRecord.subject_type, UNSET),
        DimSpec("trigger", "触发方式", RunRecord.trigger, UNSET),
        DimSpec("status", "运行状态", RunRecord.status, UNSET),
        DimSpec("failure_kind", "失败归因", RunRecord.failure_kind, UNJUDGED),
        # D606：谁触发的这次运行。追加在尾部，既有轴顺序不动。
        DimSpec("created_by", "创建人", RunRecord.created_by, UNATTRIBUTED, resolve="user"),
    ),
    filters=(
        FilterSpec("subject_type", "对象类型", RunRecord.subject_type),
        FilterSpec("trigger", "触发方式", RunRecord.trigger),
        FilterSpec("status", "运行状态", RunRecord.status),
    ),
    measures=(
        MeasureSpec("run_total", "运行数", "count", None, None,
                    numerator_label="窗口内全部非调试运行（含排队/执行中/已取消）",
                    denominator_label="（计数指标，无分母）",
                    null_semantics="计数恒有值",
                    cancelled_note="cancelled 计在这一格里：取消是一次真实发生的运行，"
                                   "不是「没发生」（D363，与 run_pass_rate 把它留在分母同源）"),
        MeasureSpec("run_executed", "已执行数", "count",
                    lambda: RunRecord.status.in_(TERMINAL_STATUSES), None,
                    numerator_label="status ∈ " + str(TERMINAL_STATUSES) +
                                    "（fake_error 计已执行、不计失败，D325 口径）",
                    denominator_label="（计数指标，无分母）",
                    null_semantics="计数恒有值",
                    cancelled_note="cancelled ∉ TERMINAL：取消不计已执行（D363）"),
        MeasureSpec("run_failed", "失败数", "count",
                    lambda: RunRecord.status.in_(FAILING_STATUSES), None,
                    numerator_label="status ∈ " + str(FAILING_STATUSES),
                    denominator_label="（计数指标，无分母）",
                    null_semantics="计数恒有值",
                    cancelled_note="cancelled ∉ FAILING：取消不计失败（D363）"),
        MeasureSpec("run_cancelled", "已取消数", "count",
                    lambda: RunRecord.status.in_(CANCELLED_STATUSES), None,
                    numerator_label="status ∈ " + str(CANCELLED_STATUSES) + "（自成一桶）",
                    denominator_label="（计数指标，无分母）",
                    null_semantics="计数恒有值",
                    cancelled_note="D363：取消既不计已执行也不计失败，只在自成一桶与 total 里出现"),
        MeasureSpec("run_pass_rate", "通过率", "rate",
                    lambda: RunRecord.status == "passed", None,
                    numerator_label="status = passed 的运行",
                    denominator_label="窗口内全部非调试运行（分母恒为 total，"
                                      "执行中与已取消都留在分母拉低通过率）",
                    null_semantics="分母 0 → null（画「—」不画 0%）",
                    cancelled_note="cancelled 在分母、不在分子（拉低率，不是「没发生」）"),
        MeasureSpec("run_execute_rate", "执行率", "rate",
                    lambda: RunRecord.status.in_(TERMINAL_STATUSES), None,
                    numerator_label="已执行（status ∈ " + str(TERMINAL_STATUSES) + "）",
                    denominator_label="窗口内全部非调试运行（分母恒为 total，含排队/执行中/已取消）",
                    null_semantics="分母 0 → null（画「—」不画 0%）",
                    cancelled_note="cancelled 计在分母不计在分子：被取消的 run 拉低执行率"),
    ),
    content_perm="api:run:read",
)

DEFECTS = DatasetSpec(
    key="defects", label="缺陷",
    model=Defect, time_field=Defect.created_at,
    time_note="时间轴按缺陷创建时刻（created_at）",
    base=(lambda: Defect.recycled.is_(False),),  # 回收站不进数（defect_export 同口径）
    dims=(
        DimSpec("status", "状态", Defect.status, UNSET),
        DimSpec("severity", "严重程度", Defect.severity, "未评估"),
        DimSpec("priority", "优先级", Defect.priority, UNSET),
        DimSpec("handle_user", "处理人", Defect.handle_user_id, UNASSIGNED, resolve="user"),
        # D606：缺陷登记人。handle_user 空 = 没指派处理人（业务无主），created_by 空 =
        # 没记录登记人（记录缺失）——两种缺失，两句话。追加在尾部，既有轴顺序不动。
        DimSpec("created_by", "创建人", Defect.created_by, UNATTRIBUTED, resolve="user"),
    ),
    filters=(
        FilterSpec("status", "状态", Defect.status),
        FilterSpec("severity", "严重程度", Defect.severity),
        FilterSpec("priority", "优先级", Defect.priority),
    ),
    measures=(
        MeasureSpec("defect_count", "缺陷数", "count", None, None,
                    numerator_label="窗口内全部未回收缺陷",
                    denominator_label="（计数指标，无分母）",
                    null_semantics="计数恒有值"),
        MeasureSpec("unclosed_count", "未关闭数", "count",
                    _unclosed, None,
                    numerator_label="status ∉ " + str(sorted(DEFECT_END_STATUSES)) +
                                    "（DEFECT_END_STATUSES 即「不活跃」集合）",
                    denominator_label="（计数指标，无分母）",
                    null_semantics="计数恒有值"),
        MeasureSpec("close_rate", "关闭率", "rate",
                    lambda: Defect.status.in_(sorted(DEFECT_END_STATUSES)), None,
                    numerator_label="status ∈ " + str(sorted(DEFECT_END_STATUSES)),
                    denominator_label="全部未回收缺陷（分母恒为 total）",
                    null_semantics="分母 0 → null（画「—」不画 0%）"),
    ),
    content_perm="defect:defect:read",
)

DATASETS: dict[str, DatasetSpec] = {d.key: d for d in (CASES, PLAN_EXEC, RUNS, DEFECTS)}


def measure_meta(ms: MeasureSpec) -> dict:
    """指标元数据 → 出参 dict（目录端点与 /data、快照 payload 共用同一份，杜绝两处措辞分叉）。"""
    return {
        "key": ms.key, "label": ms.label, "kind": ms.kind,
        "numerator_label": ms.numerator_label, "denominator_label": ms.denominator_label,
        "null_semantics": ms.null_semantics, "cancelled_note": ms.cancelled_note,
    }


def dataset_meta(ds: DatasetSpec) -> dict:
    return {
        "key": ds.key, "label": ds.label, "time_note": ds.time_note,
        "content_perm": ds.content_perm,
        "dimensions": [
            {"key": "time", "label": "时间", "null_label": "", "granularities": list(GRANULARITIES)}
        ] + [{"key": d.key, "label": d.label, "null_label": d.null_label} for d in ds.dims],
        "filters": [{"key": f.key, "label": f.label, "ops": list(f.ops)} for f in ds.filters],
        "measures": [measure_meta(m) for m in ds.measures],
    }


def _bucket_label(raw: object | None, dim: DimSpec, names: dict[str, str]) -> str:
    if raw is None:
        return dim.null_label
    return names.get(str(raw), str(raw))


def _time_label(dt: object, granularity: str) -> str:
    day = day_local(utc_naive(dt))  # 分桶唯一入口（workbench 纪律）
    return day[:7] if granularity == "month" else day


async def _resolve_names(db: AsyncSession, ds: DatasetSpec, dims: list[DimSpec],
                         rows: list) -> dict[str, str]:
    """把维度里登记的 id（module/user）换成名字；result 维的 NULL 桶由 LEFT JOIN 产生。"""
    user_ids: set[str] = set()
    mod_ids: set[str] = set()
    for i, d in enumerate(dims):
        if d.resolve == "user":
            user_ids |= {str(r[i]) for r in rows if r[i] is not None}
        elif d.resolve == "module":
            mod_ids |= {str(r[i]) for r in rows if r[i] is not None}
    names: dict[str, str] = {}
    if user_ids:
        names |= {r.id: r.name for r in (await db.execute(
            select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(sorted(user_ids)))
        )).all()}
    if mod_ids:
        names |= {r[0]: r[1] for r in (await db.execute(
            select(FunctionalModule.id, FunctionalModule.name)
            .where(FunctionalModule.id.in_(sorted(mod_ids)))
        )).all()}
    return names


class CatalogError(ValueError):
    """目录校验失败（未知数据集/维度/指标/筛选字段）——服务层翻 422。"""


def resolve_dims(ds: DatasetSpec, dimensions: list[dict]) -> list:
    """dimensions payload（≤1 条，报表是单轴表/图）→ DimSpec 或 ("time", granularity)。"""
    if len(dimensions) > 1:
        raise CatalogError("一期只支持单轴（0 或 1 个维度）；多维度交叉表另刀")
    out: list = []
    for d in dimensions:
        field = d.get("field")
        if field == "time":
            g = d.get("granularity") or "day"
            if g not in GRANULARITIES:
                raise CatalogError("时间粒度只认 " + "/".join(GRANULARITIES))
            out.append(("time", g))
            continue
        hit = next((x for x in ds.dims if x.key == field), None)
        if hit is None:
            raise CatalogError("未知维度：" + str(field))
        out.append(hit)
    return out


def resolve_measures(ds: DatasetSpec, keys: list[str]) -> list[MeasureSpec]:
    out: list[MeasureSpec] = []
    for k in keys:
        hit = next((m for m in ds.measures if m.key == k), None)
        if hit is None:
            raise CatalogError("未知指标：" + str(k))
        out.append(hit)
    if not out:
        raise CatalogError("至少要选一个指标")
    return out


def _filter_predicates(ds: DatasetSpec, filters: list[dict]) -> list:
    preds: list = []
    for f in filters or []:
        spec = next((x for x in ds.filters if x.key == f.get("field")), None)
        if spec is None:
            raise CatalogError("未知筛选字段：" + str(f.get("field")))
        op = f.get("op", "eq")
        if op not in spec.ops:
            raise CatalogError("字段 " + str(spec.key) + " 不支持 " + str(op))
        if op == "eq":
            preds.append(spec.column == f.get("value"))
        else:
            vals = list(f.get("values") or [])
            if len(vals) > 500:
                raise CatalogError("筛选值最多 500 个")
            if not vals:
                raise CatalogError("in 筛选至少给一个值")
            preds.append(spec.column.in_(vals))  # 值只作绑定参数（SQLAlchemy 参数化）
    return preds


async def compute_report(
    db: AsyncSession, *, dataset_key: str, project_id: str,
    dimensions: list[dict], measures: list[str], filters: list[dict],
    since_utc: datetime | None = None, until_utc: datetime | None = None,
) -> dict:
    """按目录定义取数并分桶。返回 {rows, scanned, measures(元数据), x_field, x_granularity}。

    聚合形状照 `testplan._link_results` 的**条件计数**思路（每指标投影成 0/1 列），
    分桶在 Python 侧（workbench 纪律：不在 SQL 里 strftime/DATE(）。NULL 桶、词表外
    实见值都当普通桶原样出——不合成 0、不折并。
    """
    ds = DATASETS.get(dataset_key)
    if ds is None:
        raise CatalogError("未知数据集：" + dataset_key)
    dims = resolve_dims(ds, dimensions or [])
    mspecs = resolve_measures(ds, measures)

    dim_specs = [d for d in dims if isinstance(d, DimSpec)]
    time_dim = next((d for d in dims if isinstance(d, tuple)), None)

    cols: list = []
    for d in dim_specs:
        cols.append(d.column)
    if time_dim is not None:
        cols.append(ds.time_field)
    # 每指标 1~2 个 0/1 计数列：count → [num]；rate → [num, den]（条件计数形状照
    # testplan._link_results 的 `case((谓词, 1), else_=0)`——谓词只来自目录登记的列对象）。
    flag_specs: list[tuple[MeasureSpec, bool]] = []
    for m in mspecs:
        num = m.numerator() if m.numerator is not None else literal(1)
        cols.append(case((num, 1), else_=0))
        has_den = m.kind == "rate"
        if has_den:
            den = m.denominator() if m.denominator is not None else literal(1)
            cols.append(case((den, 1), else_=0))
        flag_specs.append((m, has_den))

    where = [ds.model.project_id == project_id]
    where += [p() for p in ds.base]
    where += _filter_predicates(ds, filters or [])
    if since_utc is not None:
        where.append(ds.time_field >= utc_naive(since_utc))
    if until_utc is not None:
        where.append(ds.time_field <= utc_naive(until_utc))

    stmt = select(*cols).select_from(ds.model)
    for target, on in ds.joins:
        stmt = stmt.outerjoin(target, on)  # LEFT OUTER：plan_exec 的「未执行」桶靠它产生
    rows_raw = (await db.execute(stmt.where(*where))).all()
    names = await _resolve_names(db, ds, dim_specs, rows_raw)

    buckets: dict[tuple, dict] = {}
    for r in rows_raw:
        keys: list[str] = []
        i = 0
        for d in dim_specs:
            keys.append(_bucket_label(r[i], d, names))
            i += 1
        if time_dim is not None:
            keys.append(_time_label(r[i], time_dim[1]) if r[i] is not None else "无时刻")
            i += 1
        key = tuple(keys)
        b = buckets.get(key)
        if b is None:
            b = {"keys": keys, "rows": 0, "flags": {}}
            buckets[key] = b
        b["rows"] += 1
        for m, has_den in flag_specs:
            num_v = int(r[i] or 0)
            i += 1
            f = b["flags"].setdefault(m.key, [0, 0])
            if has_den:
                f[0] += num_v
                f[1] += int(r[i] or 0)
                i += 1
            else:
                # 计数指标没有分母列：分母记「本桶行数」（每行 +1），只用于导出展示，
                # 出参只取分子（values[m.key] = num）。
                f[0] += num_v
                f[1] += 1

    out_rows: list[dict] = []
    for key, b in buckets.items():
        values: dict[str, float | int | None] = {}
        for m in mspecs:
            num, den = b["flags"][m.key]
            if m.kind == "count":
                values[m.key] = num
            else:
                # 空值语义（任务书钉死）：分母 0 → None，前端画「—」，永不画 0 冒充实测值。
                values[m.key] = (num / den) if den else None
        out_rows.append({"key": "|".join(key), "label": " / ".join(key) if key else "合计",
                         "values": values})
    x_field = "time" if time_dim is not None else (dim_specs[0].key if dim_specs else "")
    if time_dim is not None:
        out_rows.sort(key=lambda r: r["key"])
    elif dim_specs:
        first = mspecs[0].key
        out_rows.sort(key=lambda r: (-(r["values"].get(first) or 0)
                                     if isinstance(r["values"].get(first), (int, float)) else 0,
                                     r["label"]))
    return {
        "dataset": ds.key,
        "x_field": x_field,
        "x_granularity": time_dim[1] if time_dim is not None else None,
        "measures": [measure_meta(m) for m in mspecs],
        "rows": out_rows,
        "scanned": len(rows_raw),
        "caliber_version": CALIBER_VERSION,
    }
