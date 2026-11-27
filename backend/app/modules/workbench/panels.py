"""工作台面板清单（D324）：MS 首页有、本仓首页没有的那五块。

落点与记账在台账 §114、gap 文档「D324 落地」。这里只写实现口径、以及它答不出的事。

**为什么另开一个端点，而不是把字段塞进 `/workbench-stats`**
- 失效半径：stats 是资产/趋势/待办，一次原子请求；面板里「计划概览」跨域调
  `plan_status_batch`、「接口变更」要扫全项目接口，任一条腿慢或错都会盖掉统计卡。
  分端点 = 一块失败只盖住它自己那张卡。
- 取数节奏不同：stats 恒 7 天窗口；面板的「接口变更/缺陷处理人」是调用方可旋的窗口。
- 权限形状不同：stats 是进门位 workbench:read 一道门；面板逐段还有内容位（见下）。

**逐段判位、逐段降级**（对齐 MS 的逐卡 checkModule：MS 取不到回 `errorCode` 而不是抛，
整页不会因一块卡 403）：`workbench:read` 是**进门位**；每段的 `*:read` 是**内容位**。
缺内容位只让该段 `ok=false` 并点名缺哪一位，其余四段照常出数。

**答不出的事不许画成 0**（与 stats 的 docstring 同一把尺，覆盖面字段逐条在）：
- 人员概览两轴分开：**created**（created_by）只有 functional_case/defect/scenario/plan_record
  四表有列；**owned**（owner_id）api_definition/api_case/ui_case/adb_case 有、无 created_by。
  缺失列的类型进 `created_unavailable_types`，不合成一个「产出数」——合成数会让人以为
  某人的接口产出是 0。
- 接口变更：`api_definition` 有 `updated_at` 无 `updated_by` ⇒ 只有时间没有编辑者，
  `has_editor_column=false` 说出口，前端不许拿空串冒充「未知作者」。
- 覆盖率/接口数按**整项目**计（MS 的 api_count 也是全项目）；READMEONLY 成员看到的
  是项目级指标而非「我可见的行」。这与 stats 的「可见资产」是两把尺：右侧卡片是
  「我可见的行」，这是「项目的面板」。MS 同此。

**计划概览**：进度**不自己算**，经 REGISTRY 调 `plan_status_batch`，复用同一份
`_rates`/`_plan_display`/`_link_result`。在 composition 层重写一份「长得像」的算式就是
D183 记过的「六份算式四个文件」复发。

**接口覆盖率的场景半步**经 REGISTRY 调 `scenario_case_refs`（删除保护同一份扫图），
不在这里第二次认识 step_graph 的结构。
"""
from __future__ import annotations

from datetime import UTC, datetime
from typing import Any

from pydantic import BaseModel, Field
from sqlalchemy import String, cast, column, func, select, table

from app.core.errors import ApiError
from app.core.permissions import match_perm
from app.core.service import ensure_project_access, service
from app.modules.adb_test.models import AdbCase
from app.modules.api_test.models import ApiCase, ApiDefinition
from app.modules.defect.models import DEFECT_END_STATUSES, DEFECT_STATUSES, Defect
from app.modules.functional.models import FunctionalCase
from app.modules.scenario.models import Scenario
from app.modules.testplan.models import PlanCaseLink, PlanRecord
from app.modules.ui_test.models import UiCase
from app.modules.workbench.services import window_start_utc

# 表名反射（不 import iam.models——存量先例：`execution/timefmt` 有同名常量，把入库的
# 人名字查出来；workbench 在此前的 recent_runs 里也是 APP_USER 表名 join）。
APP_USER = table("app_user", column("id"), column("name"))
PROJECT_MEMBER = table("project_member", column("project_id"),
                       column("user_id"), column("role_code"))

WINDOW_DEFAULT_DAYS = 7
WINDOW_MAX_DAYS = 90
# 「接口变更」MS 是分页表，本仓首页只是一块卡 ⇒ 只取最近 N 条，**如实回 total**：
# 「共 47 条、这里只画 10 条」必须说得出口（与 stats 最近执行的 limit(10) 同道德）。
CHANGE_LIMIT = 10
HANDLER_LIMIT = 12
# 未指派的固定名。**不是**空串也不是「未知」：它是「没指派任何人」这个真实状态，
# 写成空会被读成「数据丢了」。
UNASSIGNED = "未指派"


class WorkbenchPanelsIn(BaseModel):
    project_id: str
    # 计划概览是**单计划**面板（MS `plan_view` 的 planId 同形）：不给 plan_id 不猜
    # 「最新一条」——猜出来的进度会被读成「项目进度」。
    plan_id: str | None = None
    days: int = WINDOW_DEFAULT_DAYS


class PanelState(BaseModel):
    """一段面板的取数状态。`ok=false` 时该段数据字段为空，前端画说明条而不是 0。"""

    ok: bool = True
    reason: str | None = None   # 稳定码：no_perm / no_plan / not_found
    detail: str | None = None   # 人话说明（含缺哪一位）


class MemberRow(BaseModel):
    """人员概览的一行 = 一个项目成员。轴是成员、不是「有产出的人」——

    MS `projectMemberView` 的 X 轴就是项目成员列表；前成员的产出仍留在资产行上，
    但把它画成一根属于「本项目某人」的柱子，会让人去找一个已经不在项目里的人。
    """

    user_id: str
    user_name: str
    created: dict[str, int] = Field(default_factory=dict)
    owned: dict[str, int] = Field(default_factory=dict)
    created_total: int = 0
    owned_total: int = 0


class StaffOverview(BaseModel):
    state: PanelState = Field(default_factory=PanelState)
    rows: list[MemberRow] = Field(default_factory=list)
    member_total: int = 0
    created_types: list[str] = Field(default_factory=list)   # 有 created_by 列、本文统计的类型
    owned_types: list[str] = Field(default_factory=list)     # 有 owner_id 列、本文统计的类型
    # 无 created_by 列的类型（created 里恒缺席=列不存在，不是产出 0）
    created_unavailable_types: list[str] = Field(default_factory=list)


class ApiCoverage(BaseModel):
    state: PanelState = Field(default_factory=PanelState)
    definition_total: int = 0
    with_cases: int = 0        # 名下有 ≥1 条非回收用例
    in_scenario: int = 0       # 名下用例被某条未回收场景的步骤引用
    covered: int = 0           # 两者并集（MS 口径原文「有（用例或场景步骤）数／接口总数」）
    coverage_rate: float | None = None   # 无接口 → None（画「—」），不是 0%
    scenario_ref_hidden: bool = False    # 无 scenario:read 时引用数照报、明细隐瞒


class DefectHandlerRow(BaseModel):
    user_id: str              # 空串 = 未指派那一组
    user_name: str
    total: int = 0
    open: int = 0             # status 不在 DEFECT_END_STATUSES（「终态=不活跃」同 defect 口径）
    by_status: dict[str, int] = Field(default_factory=dict)


class DefectHandlers(BaseModel):
    state: PanelState = Field(default_factory=PanelState)
    rows: list[DefectHandlerRow] = Field(default_factory=list)
    statuses: list[str] = Field(default_factory=list)   # 词表 + 词表外实见值
    total_defects: int = 0                               # 参与聚合的缺陷总数（回收站不进）
    truncated: bool = False


class PlanExecutorRow(BaseModel):
    user_id: str              # 空串 = 未指派
    user_name: str
    total: int = 0


class PlanOverview(BaseModel):
    state: PanelState = Field(default_factory=PanelState)
    plan_id: str | None = None
    plan_name: str | None = None
    status: str | None = None
    archived: bool | None = None
    total: int = 0
    passed: int = 0
    failed: int = 0
    executed: int = 0
    executing: int = 0
    pass_rate: float | None = None      # 由 plan_status_batch 给，本文件不再算一次
    execute_rate: float | None = None
    counts: dict[str, int] = Field(default_factory=dict)
    by_executor: list[PlanExecutorRow] = Field(default_factory=list)


class ApiChangeItem(BaseModel):
    id: str
    name: str
    method: str
    path: str
    updated_at: str | None = None
    case_count: int = 0
    scenario_count: int = 0


class ApiChanges(BaseModel):
    state: PanelState = Field(default_factory=PanelState)
    items: list[ApiChangeItem] = Field(default_factory=list)
    total: int = 0          # 窗口内全部变更数（items 只是前 limit 条）
    limit: int = CHANGE_LIMIT
    has_editor_column: bool = False     # api_definition 无 updated_by ⇒ 没有「谁改的」这一维


class WorkbenchPanelsOut(BaseModel):
    project_id: str
    window: dict  # {days, since, until}（ISO UTC，展示换算交给 shared/timefmt）
    staff_overview: StaffOverview
    api_coverage: ApiCoverage
    defect_handlers: DefectHandlers
    plan_overview: PlanOverview
    api_changes: ApiChanges


def _no_perm(perm: str) -> PanelState:
    return PanelState(ok=False, reason="no_perm", detail=f"缺少权限位 {perm}")


async def _names(db, user_ids: set[str]) -> dict[str, str]:
    """user_id → 名字。已注销的 id 不在 app_user ⇒ 拿不到名字，由调用方画「已注销用户」。"""
    ids = [i for i in user_ids if i]
    if not ids:
        return {}
    rows = (await db.execute(
        select(APP_USER.c.id, APP_USER.c.name).where(cast(APP_USER.c.id, String(36)).in_(ids))
    )).all()
    return {i: n for i, n in rows}


async def _count_by(db, model, col: str, project_id: str, *extra: Any) -> dict[str, int]:
    """按某列 group by 计数（NULL 不进桶：那行代表「没填」，不是「某个人的产出」）。"""
    attr = getattr(model, col)
    extras = [e for e in extra if e is not None]
    rows = (await db.execute(
        select(attr, func.count()).where(
            model.project_id == project_id, attr.is_not(None), *extras)
        .group_by(attr)
    )).all()
    return {u: int(n) for u, n in rows}


async def _scenario_ref_counts(db, ctx, project_id: str, case_ids: list[str]) -> dict[str, int]:
    """这些**用例**分别被多少条未回收场景引用（走 `scenario_case_refs`，不二次扫图）。

    为什么走 REGISTRY：step_graph 的结构是 scenario 域的知识（kind/ref、api_case 步骤的
    ref 是**用例 id**）；scenario/services 的 `_scan_refs` 是那个结构的唯一权威。删除保护
    刻意**不因缺 scenario:read 而 403**——本面板也不该把「引用数」和「看得到引用明细」
    绑在一起：无 scenario:read 时数量照报、明细由该服务隐掉，本面板只要数。
    """
    from app.core.registry import REGISTRY

    ids = [i for i in dict.fromkeys(case_ids) if i]
    if not ids:
        return {}
    spec = REGISTRY.get("scenario_case_refs")
    if spec is None:
        raise ApiError("internal_error", "scenario_case_refs 未注册（服务尚未初始化完成）", 500)
    out = await spec.handler(spec.model.model_validate(
        {"project_id": project_id, "case_ids": ids, "definition_ids": []}), ctx)
    data = out.model_dump()
    return {g["ref_id"]: int(g["count"]) for g in data["groups"]}


@service(
    perm="workbench:read", effect="read", name="workbench_panels",
    description="工作台面板清单（D324）：人员概览/接口覆盖率（有（用例或场景步骤）数／接口总数）"
                "/缺陷处理人统计/计划概览（单计划，需 plan_id）/接口变更（最近 N 条+真实 total）。"
                "逐段判内容权限位并逐段降级：缺位只让该段 ok=false+点名，其余段照常出数。",
    http={"method": "GET", "path": "/workbench-panels", "tags": ["workbench"]},
    resident=False,
)
async def workbench_panels(payload: WorkbenchPanelsIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("workbench:read")
    assert ctx.db is not None
    db = ctx.db
    pid = payload.project_id
    if payload.days < 1 or payload.days > WINDOW_MAX_DAYS:
        raise ApiError("validation_failed", f"days 必须在 1~{WINDOW_MAX_DAYS} 之间", 422)
    now = datetime.now(UTC)
    since = window_start_utc(now, payload.days)
    window = {"days": payload.days, "since": since.isoformat(), "until": now.isoformat()}

    # ═══════════ 段 1/5：人员概览（两轴分开，逐类型判内容位） ═══════════
    staff = StaffOverview()
    member_ids = list((await db.execute(
        select(PROJECT_MEMBER.c.user_id).where(PROJECT_MEMBER.c.project_id == pid)
    )).scalars().all())
    staff.member_total = len(member_ids)
    member_set = set(member_ids)
    per_user: dict[str, dict[str, dict[str, int]]] = {
        u: {"created": {}, "owned": {}} for u in member_ids}
    # (类型键, 模型类, 内容权限位, 有 created_by, 有 owner_id, 回收排除谓词) —— 列存在性、回收
    # 形状实测，见各 models；回收站不进数（与 stats 的资产计数同一把尺，MS 的 userCreate*Count 同此）。
    staff_types: tuple[tuple[str, Any, str, bool, bool, Any | None], ...] = (
        ("api_definition", ApiDefinition, "api:def:read", False, True,
         ApiDefinition.status != "recycled"),
        ("api_case", ApiCase, "api:case:read", False, True, ApiCase.status != "recycled"),
        ("functional_case", FunctionalCase, "functional:case:read", True, True,
         FunctionalCase.status != "recycled"),
        ("defect", Defect, "defect:defect:read", True, False, Defect.recycled.is_(False)),
        ("scenario", Scenario, "scenario:read", True, True, Scenario.status != "recycled"),
        ("ui_case", UiCase, "ui:case:read", False, True, UiCase.status != "recycled"),
        ("adb_case", AdbCase, "adb:case:read", False, True, AdbCase.status != "recycled"),
        ("plan_record", PlanRecord, "testplan:plan:read", True, True, None),
    )
    for key, model, perm, has_created, has_owner, rec_extra in staff_types:
        if not match_perm(ctx.perms, perm):
            continue  # 这段内容位缺席：该类型不进任何轴（stats 卡片同理只看有位的）
        if has_created:
            staff.created_types.append(key)
            got = await _count_by(db, model, "created_by", pid, rec_extra)
            for uid, n in got.items():
                if uid in member_set:
                    per_user[uid]["created"][key] = n
        else:
            staff.created_unavailable_types.append(key)
        if has_owner:
            staff.owned_types.append(key)
            got = await _count_by(db, model, "owner_id", pid, rec_extra)
            for uid, n in got.items():
                if uid in member_set:
                    per_user[uid]["owned"][key] = n
    name_map = await _names(db, member_set)
    for uid in member_ids:
        buckets = per_user[uid]
        staff.rows.append(MemberRow(
            user_id=uid, user_name=name_map.get(uid) or "已注销用户",
            created=buckets["created"], owned=buckets["owned"],
            created_total=sum(buckets["created"].values()),
            owned_total=sum(buckets["owned"].values()),
        ))
    # 柱子按产出总量排，同量按 user_id 定序（分页/复跑要能对上）
    staff.rows.sort(key=lambda r: (-(r.created_total + r.owned_total), r.user_id))

    # ═══════════ 段 2&5：接口覆盖率 + 接口变更（同一份「定义→用例→场景引用」取数） ═══════════
    coverage = ApiCoverage()
    changes = ApiChanges()
    can_api = match_perm(ctx.perms, "api:def:read")
    if not can_api:
        coverage.state = _no_perm("api:def:read")
        changes.state = _no_perm("api:def:read")
    else:
        def_ids = set((await db.execute(
            select(ApiDefinition.id).where(ApiDefinition.project_id == pid,
                                           ApiDefinition.status != "recycled")
        )).scalars().all())
        case_rows = (await db.execute(
            select(ApiCase.id, ApiCase.definition_id).where(
                ApiCase.project_id == pid, ApiCase.status != "recycled")
        )).all() if def_ids else []
        cases_by_def: dict[str, list[str]] = {}
        for case_id, def_id in case_rows:
            if def_id in def_ids:
                cases_by_def.setdefault(def_id, []).append(case_id)
        ref_counts = await _scenario_ref_counts(db, ctx, pid,
                                                [c for cs in cases_by_def.values() for c in cs])
        coverage.definition_total = len(def_ids)
        cov_defs: set[str] = set()
        for def_id, case_ids in cases_by_def.items():
            if case_ids:
                cov_defs.add(def_id)
                coverage.with_cases += 1
        for def_id, case_ids in cases_by_def.items():
            if any(ref_counts.get(c, 0) for c in case_ids):
                cov_defs.add(def_id)
                coverage.in_scenario += 1
        coverage.covered = len(cov_defs)
        coverage.coverage_rate = (coverage.covered / coverage.definition_total
                                  if coverage.definition_total else None)
        # 无 scenario:read 时 scenario_case_refs 只隐明细、数照给 ⇒ 覆盖率不受影响，
        # 但**不能**让人以为这张卡读过场景内容——如实标一个旗子。
        coverage.scenario_ref_hidden = not match_perm(ctx.perms, "scenario:read")

        # 接口变更：窗口内 updated_at/created_at 动过的定义。⚠ 只有时间没有编辑者（docstring）。
        sort_key = func.coalesce(ApiDefinition.updated_at, ApiDefinition.created_at)
        recent = (await db.execute(
            select(ApiDefinition.id, ApiDefinition.name, ApiDefinition.method,
                   ApiDefinition.path, ApiDefinition.updated_at)
            .where(ApiDefinition.project_id == pid,
                   ApiDefinition.status != "recycled",
                   ApiDefinition.id.in_(sorted(def_ids)),
                   sort_key >= since)
            .order_by(sort_key.desc(), ApiDefinition.id.desc())
            .limit(CHANGE_LIMIT)
        )).all()
        # total 必须独立于 limit 统计（上面 `.limit()` 会裁掉越界行）
        total = (await db.execute(
            select(func.count()).select_from(ApiDefinition).where(
                ApiDefinition.project_id == pid,
                ApiDefinition.status != "recycled",
                ApiDefinition.id.in_(sorted(def_ids)),
                sort_key >= since)
        )).scalar_one()
        changes.total = int(total)
        for did, name, method, path, updated_at in recent:
            case_ids = cases_by_def.get(did, [])
            changes.items.append(ApiChangeItem(
                id=did, name=name, method=method, path=path,
                updated_at=updated_at.isoformat() if updated_at is not None else None,
                case_count=len(case_ids),
                scenario_count=sum(1 for c in case_ids if ref_counts.get(c, 0)),
            ))

    # ═══════════ 段 3/5：缺陷处理人统计（按 handle_user_id × status；回收站不进数） ═══════════
    handlers = DefectHandlers()
    if not match_perm(ctx.perms, "defect:defect:read"):
        handlers.state = _no_perm("defect:defect:read")
    else:
        rows = (await db.execute(
            select(Defect.handle_user_id, Defect.status, func.count())
            .where(Defect.project_id == pid, Defect.recycled.is_(False))
            .group_by(Defect.handle_user_id, Defect.status)
        )).all()
        agg: dict[str, dict[str, int]] = {}
        seen: set[str] = set()
        for uid, status, n in rows:
            bucket = agg.setdefault(uid or "", {})
            bucket[status] = bucket.get(status, 0) + int(n)
            seen.add(status)
            handlers.total_defects += int(n)
        hrows = [DefectHandlerRow(
            user_id=(uid or ""),
            user_name=(await _names(db, {uid})).get(uid, "") if uid else UNASSIGNED,
            total=sum(b.values()),
            open=sum(n for s, n in b.items() if s not in DEFECT_END_STATUSES),
            by_status=dict(b),
        ) for uid, b in agg.items()]
        hrows.sort(key=lambda r: (-r.total, r.user_id))
        handlers.rows = hrows[:HANDLER_LIMIT]
        handlers.truncated = len(hrows) > HANDLER_LIMIT
        # 词表三档固定列出 + 词表外实见值另起（同 defect 统计轴的口径：词表改过，存量行不改）
        handlers.statuses = list(DEFECT_STATUSES) + sorted(seen - set(DEFECT_STATUSES))
        # 处理人名字批量补一次（未指派组没有 user_id，跳过）
        unknown = {r.user_id for r in handlers.rows if r.user_id} - set(name_map)
        if unknown:
            name_map.update(await _names(db, unknown))
        for r in handlers.rows:
            if r.user_id:
                r.user_name = name_map.get(r.user_id) or "已注销用户"

    # ═══════════ 段 4/5：计划概览（进度走 plan_status_batch；加「按执行人」分组） ═══════════
    plan = PlanOverview()
    if not payload.plan_id:
        plan.state = PanelState(ok=False, reason="no_plan",
                                detail="计划概览是单计划面板，需要 plan_id")
    elif not match_perm(ctx.perms, "testplan:plan:read"):
        plan.state = _no_perm("testplan:plan:read")
    else:
        from app.core.registry import REGISTRY

        spec = REGISTRY.get("plan_status_batch")
        if spec is None:
            raise ApiError("internal_error", "plan_status_batch 未注册（服务尚未初始化完成）", 500)
        out = await spec.handler(spec.model.model_validate(
            {"project_id": pid, "plan_ids": [payload.plan_id]}), ctx)
        items = out.model_dump()["items"]
        if not items:
            # 不返回摘要 = 这条计划不存在或被删。画 0 会被读成「计划里没用例」。
            plan.state = PanelState(ok=False, reason="not_found",
                                    detail="该计划在本项目内不存在")
        else:
            it = items[0]
            plan.plan_id = payload.plan_id
            plan.status = it["status"]
            plan.archived = it["archived"]
            plan.total = it["total"]
            plan.passed = it["passed"]
            plan.failed = it["failed"]
            plan.executed = it["executed"]
            plan.executing = it["executing"]
            plan.pass_rate = it["pass_rate"]
            plan.execute_rate = it["execute_rate"]
            plan.counts = {k: int(v) for k, v in (it.get("counts") or {}).items()}
            plan.plan_name = (await db.execute(
                select(PlanRecord.name).where(PlanRecord.project_id == pid,
                                              PlanRecord.id == payload.plan_id)
            )).scalar_one_or_none()
            ex_rows = (await db.execute(
                select(PlanCaseLink.executor_id, func.count())
                .where(PlanCaseLink.project_id == pid,
                       PlanCaseLink.plan_id == payload.plan_id)
                .group_by(PlanCaseLink.executor_id)
            )).all()
            ex_map = await _names(db, {u for u, _ in ex_rows if u})
            plan.by_executor = [
                PlanExecutorRow(user_id=uid or "",
                                user_name=ex_map.get(uid, "已注销用户") if uid else UNASSIGNED,
                                total=int(n))
                for uid, n in sorted(ex_rows, key=lambda r: (not bool(r[0]), -(r[1] or 0), r[0] or ""))
            ]

    return WorkbenchPanelsOut(
        project_id=pid, window=window,
        staff_overview=staff, api_coverage=coverage, defect_handlers=handlers,
        plan_overview=plan, api_changes=changes,
    )


__all__ = ["WorkbenchPanelsIn", "WorkbenchPanelsOut", "window_start_utc"]
