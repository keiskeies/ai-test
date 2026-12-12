"""UI 用例 @service（§7.2 / §11.4.12 / §11.5.4）：CRUD + 回收站 + 两道保存门。

保存期两道门，顺序是定过的，别换：

1. **协议门**（`commands.validate_commands`）：命令结构不合法 → 422 `validation_error`
   + `details.issues`。校验器是画布与后端的同一份规则（前端孪生 `web/src/ui/commands.ts`），
   所以「画布能保存、后端说非法」这种分叉不可能出现。
2. **引用门**（本文件）：`element_id` 必须指向同项目且**未回收**的元素 → 422
   `unknown_element`。协议门只管「有没有给 element_id」，管不了「这个 id 存不存在」——
   存一个指不到的 id 下去，用例保存成功、列表正常，直到执行那一刻才炸
   （`ui_case_resolve` 会回 executable=False）。1B 的 R48 早把这类问题的成本搬到编辑期，
   这里是同一判断。

两道门都用 422 + `details.issues`（每条带 `index`），因为 §11.4.12 的命令列表编辑器
要**逐行标红**：只有顶层错误码的话，用户知道保存失败但不知道是哪一步。
顶层 code 分开（`validation_error` / `unknown_element`）是为了让界面能说清
「格式有问题」和「元素找不到了」是两句不同的话——前者改命令，后者去元素库。
"""
from __future__ import annotations

from typing import Any

from pydantic import BaseModel
from sqlalchemy import select
from sqlalchemy.sql import column, table

from app.core.errors import ApiError, Page, decode_cursor, encode_cursor, paginate, paginate_page
from app.core.service import ServiceResult, ensure_project_access, service
from app.modules.ui_test import schemas
from app.modules.ui_test.commands import validate_commands

# _user_names 住在 element_services：域内正向 import 是既有惯例（ui_element_update 走
# element_services、两文件共用 _ui_module 同法），契约 1 只禁跨领域模块。
from app.modules.ui_test.element_services import _user_names
from app.modules.ui_test.models import STATUS_RECYCLED, UiCase, UiElement, UiSuite
from app.modules.ui_test.module_services import _ui_module
from app.modules.ui_test.suite_services import _ui_suite
from app.shared.filter_registry import FieldDecl, ListViewFilter, register
from app.shared.plan_refs import plan_blocked, plan_refs
from app.shared.reorder import ReorderIn, ReorderOut, reorder_subset, sort_key
from app.shared.vars import check_placeholders, check_var_name
from app.shared.visibility import assert_row_visible, visible_clause

# 跨域只读投影走表名反射（api_test services._RUN_RECORD / _APP_USER 同款纪律，不 import
# execution/env/schedule 的模型，零横向依赖）：
# · environment 名字 → 列表「环境」列（env_id 是外键语义列，名字不落在 ui_case 上）；
# · run_record → 「通过率」批量口（见 ui_case_run_summary_batch，列表零 run_record 的
#   契约由 test_ui_case.py::test_list_does_not_touch_run_record 钉死，绝不能并进列表）；
# · schedule_task → 「定时」批量口（今天白名单不含 ui_case，恒 0 是诚实测量值，见下）。
_ENVIRONMENT = table("environment", column("id"), column("name"))
_RUN_RECORD = table("run_record", column("id"), column("project_id"), column("subject_type"),
                    column("subject_id"), column("status"), column("trigger"),
                    column("stats"), column("created_at"))
_SCHEDULE_TASK = table("schedule_task", column("project_id"), column("subject_type"),
                       column("subject_id"), column("cron"), column("enabled"))
# UI 执行链的终态词表 = ui_test/debug_services.py:79 的 TERMINAL（口径同源：last_run_*
# 冗余列就是「非 debug 且落进这组状态」才回写的）。「通过率」读最近一次正式执行的 stats，
# 排队/运行中的行没有结论性 stats，不算「最近结果」——与列表页冻结文案同一句话。
_UI_TERMINAL = ("passed", "failed", "error", "cancelled")


def _rate_from_stats(stats: Any) -> float | None:
    """pass/(total−skip)，分母 ≤0 → None。

    口径的唯一权威是 execution/report_services._pass_rate（§8.6）；那是 D2 的私有函数，
    契约 1 禁止跨域 import，所以这里是五行的镜像而不是调用。**只镜像公式，不发明口径**：
    stats 是执行器终态回写的唯一真相，前端永远不做二次聚合（shared/passRate.ts 同纲）。
    """
    if not isinstance(stats, dict):
        return None
    denom = int(stats.get("total") or 0) - int(stats.get("skip") or 0)
    if denom <= 0:
        return None
    return float(int(stats.get("pass") or 0) / denom)


def _check_variables(variables: dict[str, str]) -> None:
    """场景变量的写侧门：名字过执行器词法，值过占位符门。

    名字的权威词法住在 shared/vars._VAR_NAME_PAT（与 `${名}` 的写法逐字同一份，
    D367「恰 1 份」的红线），这里只把 ValueError 翻成 422 + 逐条 issues。
    值同样过 check_placeholders：`${a-b}` 这类形状渲染器原样放过，但写侧按全仓
    「这种形状根本存不进来」的口径拦下（与 scenario/api 的写侧门同尺）。
    """
    issues: list[dict] = []
    for name, value in variables.items():
        try:
            check_var_name(name)
        except ValueError as e:
            issues.append({"field": "variables", "name": name, "code": "bad_var_name",
                           "message": str(e)})
        if isinstance(value, str):
            try:
                check_placeholders(value, where="场景变量「" + name + "」的值")
            except ValueError as e:
                issues.append({"field": "variables", "name": name, "code": "bad_placeholder",
                               "message": str(e)})
    if issues:
        raise ApiError("validation_error",
                       "场景变量校验未通过：共 " + str(len(issues)) + " 个问题", 422,
                       {"issues": issues})


def _issues_for(steps: Any) -> list[dict]:
    """live issues（纯 T4 validate；对任何输入都返回列表，绝不抛异常）。"""
    return validate_commands(steps if steps is not None else [])


def _element_ids(steps: Any) -> list[str]:
    """steps 里出现过的 element_id（去重、保序）。非 list / 非 dict 步一律跳过：
    畸形结构由协议门负责报，这里不能因为脏数据抛异常。"""
    if not isinstance(steps, list):
        return []
    out: list[str] = []
    for step in steps:
        if not isinstance(step, dict):
            continue
        eid = step.get("element_id")
        if isinstance(eid, str) and eid != "" and eid not in out:
            out.append(eid)
    return out


async def _check_elements(db, project_id: str, steps: Any) -> None:
    """引用门：每个 element_id 必须存在、属于本项目、未回收。否则 422 unknown_element。

    跨项目的 id 与不存在的 id **同一个码同一句文案**（与 404 不泄露存在性同尺）：
    区分它们等于向别的项目的探测者确认「这个 id 在别处存在」。
    已回收单独给一句——「元素在回收站里，恢复它或改用别的」比「不存在」有用得多，
    而且它是真实存在的状态（元素回收时用例还留着引用；删元素那条路已被 R106 拦住，
    但先删用例引用再回收的路径仍然能把用例留成悬空引用）。
    """
    ids = _element_ids(steps)
    if not ids:
        return
    rows = (await db.execute(select(UiElement).where(
        UiElement.project_id == project_id, UiElement.id.in_(ids)))).scalars().all()
    found = {e.id: e for e in rows}
    missing = [i for i in ids if i not in found]
    recycled = [e for e in found.values() if e.status == STATUS_RECYCLED]
    if not missing and not recycled:
        return
    issues: list[dict] = []
    steps_list = steps if isinstance(steps, list) else []
    for idx, step in enumerate(steps_list):
        eid = step.get("element_id") if isinstance(step, dict) else None
        if isinstance(eid, str) and (eid in missing or eid in {r.id for r in recycled}):
            in_bin = any(r.id == eid for r in recycled)
            name = next((r.name for r in recycled if r.id == eid), eid)
            issues.append({"index": idx, "code": "unknown_element",
                           "message": ("元素「" + name + "」在回收站里：先恢复它，或在这一步改用别的元素"
                                       if in_bin else
                                       "element_id " + eid + " 在本项目里不存在（可能是别的项目的元素，"
                                       "或已被彻底删除）：这一步跑起来会找不到定位目标")})
    raise ApiError("unknown_element",
                   "有 " + str(len(missing) + len(recycled)) + " 个元素引用指向不到的元素：先在元素库处理，"
                   "再来保存用例", 422, {"issues": issues})


def _case_out(c: UiCase, issues: list[dict] | None = None,
              updated_by_name: str | None = None,
              env_name: str | None = None, suite_name: str | None = None) -> schemas.UiCaseOut:
    return schemas.UiCaseOut(
        id=c.id, project_id=c.project_id, module_id=c.module_id, name=c.name,
        priority=c.priority, enabled=bool(c.enabled), steps=list(c.steps or []),
        env_id=c.env_id, owner_id=c.owner_id, project_public=c.project_public,
        status=c.status, step_count=c.step_count, last_run_at=schemas.iso(c.last_run_at),
        last_run_status=c.last_run_status, updated_by=c.updated_by,
        updated_by_name=updated_by_name,
        created_at=schemas.iso(c.created_at), updated_at=schemas.iso(c.updated_at),
        issues=issues if issues is not None else _issues_for(c.steps),
        browser=c.browser, performance_mode=bool(c.performance_mode),
        variables=c.variables, suite_id=c.suite_id,
        env_name=env_name, suite_name=suite_name,
    )


async def _name_backfill_ids(db, project_id: str, env_ids: set[str],
                             suite_ids: set[str]) -> tuple[dict[str, str], dict[str, str]]:
    """「环境 / 套件」两个名字的批量回填（场景视图与指令视图共用）。

    各一条 IN 小查询（updated_by_name 同法，不给主 SELECT 添 join——join 会把两条独立
    回填焊死进用例表扫描，环境/套件谁变了都要重跑整表）。查不到的 id 缺席，前端画「—」。
    environment 走表名反射（跨域零横向 import 的既有纪律）；ui_suite 同域直查。"""
    env_names: dict[str, str] = {}
    suite_names: dict[str, str] = {}
    if env_ids:
        env_names = {e: n for e, n in (await db.execute(
            select(_ENVIRONMENT.c.id, _ENVIRONMENT.c.name)
            .where(_ENVIRONMENT.c.id.in_(sorted(env_ids))))).all()}
    if suite_ids:
        suite_names = {s: n for s, n in (await db.execute(
            select(UiSuite.id, UiSuite.name)
            .where(UiSuite.project_id == project_id, UiSuite.id.in_(sorted(suite_ids))))).all()}
    return env_names, suite_names


async def _name_backfill(db, project_id: str, rows: list[UiCase]) -> tuple[dict[str, str], dict[str, str]]:
    return await _name_backfill_ids(db, project_id,
                                    {r.env_id for r in rows if r.env_id},
                                    {r.suite_id for r in rows if r.suite_id})


async def _case(db, project_id: str, case_id: str) -> UiCase:
    c = (await db.execute(select(UiCase).where(UiCase.id == case_id,
                                               UiCase.project_id == project_id))).scalar_one_or_none()
    if c is None:
        raise ApiError("not_found", "UI 用例不存在", 404, {"case_id": case_id})
    return c


async def _name_dup(db, project_id: str, name: str, exclude: str | None = None) -> None:
    """同项目同名（含回收站墓碑）→ 409。

    码用 `conflict` 而不是新造一个 `name_exists`：全库的重名冲突今天都是 `conflict`，
    连服务层漏检时兜底的 IntegrityError handler（errors.py:83-88）也回 `conflict`——
    同一个人同一个误操作，不能因为撞上唯一键的时机不同而看到两个错误码。
    「是不是重名」放在 details.name_exists 里给前端判。
    """
    stmt = select(UiCase).where(UiCase.project_id == project_id, UiCase.name == name)
    if exclude:
        stmt = stmt.where(UiCase.id != exclude)
    hit = (await db.execute(stmt)).scalars().first()
    if hit is None:
        return
    if hit.status == STATUS_RECYCLED:
        raise ApiError("conflict", "同名用例在回收站里占着名字：先恢复它，或者彻底删除它", 409,
                       {"name": name, "name_exists": True, "recycled": True})
    raise ApiError("conflict", "UI 用例名已存在", 409, {"name": name, "name_exists": True})


async def _gate(db, project_id: str, steps: Any) -> int:
    """两道保存门，返回 step_count（冗余列，列表不 N+1）。"""
    issues = _issues_for(steps)
    if issues:
        raise ApiError("validation_error",
                       "UI 用例校验未通过：共 " + str(len(issues)) + " 个命令问题", 422,
                       {"issues": issues})
    await _check_elements(db, project_id, steps)
    return len(steps) if isinstance(steps, list) else 0


# D213：UI 用例列表的可筛面（D47-a 三件套从 api/plan 铺到 ui_case 页）。字段全是
# ui_case 上真实存在的业务列；project_id / status 之外的取数开关（cursor/current/
# recycled/module_id/unfiled_only）仍是顶层参数——它们一个管可见性、一个管视图，
# 进了 filter 就等于让两套开关抢同一个名字。
# suite_id（0094）同样走**顶层参数**而不进这里：一是套件是树侧栏的常驻筛子（和 module_id
# 的顶层一路同构），二是 test_d213_ui_case_advanced_search.py 把本白名单逐字钉死
# （字段集 == 那 12 个），加列要连着改那条断言——不是错，但那是别的测试主人的门，
# 不该由这条新功能顺手翻案。想进高级搜索条件组请单独提给 leader 裁决。
UI_CASE_LIST_FILTER = ListViewFilter(
    view_type="ui_case",
    label="UI 用例",
    fields={
        "name": FieldDecl(UiCase.name, "text", "用例名称", nullable=False),
        "priority": FieldDecl(UiCase.priority, "enum", "优先级", nullable=False),
        "enabled": FieldDecl(UiCase.enabled, "bool", "是否启用", nullable=False),
        "module_id": FieldDecl(UiCase.module_id, "id", "所属模块"),
        "env_id": FieldDecl(UiCase.env_id, "id", "所属环境"),
        "owner_id": FieldDecl(UiCase.owner_id, "id", "负责人"),
        "step_count": FieldDecl(UiCase.step_count, "number", "步骤数", nullable=False),
        "last_run_at": FieldDecl(UiCase.last_run_at, "time", "最近执行时间"),
        "last_run_status": FieldDecl(UiCase.last_run_status, "enum", "最近执行结果"),
        "updated_by": FieldDecl(UiCase.updated_by, "id", "更新人"),
        "created_at": FieldDecl(UiCase.created_at, "time", "创建时间", nullable=False),
        "updated_at": FieldDecl(UiCase.updated_at, "time", "更新时间", nullable=False),
    },
)
register(UI_CASE_LIST_FILTER)


@service(
    perm="ui:case:read", effect="read", name="ui_case_list",
    description="列出项目下的 UI 用例（默认不含回收站；§11.5.4 六列的最近结果读冗余列，不 N+1 查 run_record；"
                "view=command 时同一批用例按步骤摊平成指令视图，两视图吃同一条 WHERE；"
                "module_id/unfiled_only 筛模块轴，suite_id/suite_unfiled_only 筛套件轴，"
                "两轴正交可叠加，同轴内具体值与未编组哨兵互斥）",
    http={"method": "GET", "path": "/ui-cases", "tags": ["ui"]},
)
async def ui_case_list(payload: schemas.UiCaseListIn, ctx) -> ServiceResult:
    """双视图（决策 D4，计划 3.1）：`view=command` 不是第二个对象，是本查询同一批
    ui_case 行的**步骤展开投影**——过滤谓词（project/可见性/status/filter/module/
    unfiled/suite）两视图逐字同一条，所以「指令视图覆盖了多少条用例」与场景视图的
    计数天然一致（command 路径把 case_total 一并回出来，前端要能对账）。

    步骤数、通过率、定时的同源口径：
    · 步骤数 = ui_case.step_count 冗余列（保存期 _gate 算的），不是前端数 steps.length；
    · 通过率不在本查询里（列表对 run_record 零 SELECT 是被钉死的契约，见
      ui_case_run_summary_batch）；
    · 环境/套件两个名字是结果集之后的两次 IN 小查询（updated_by_name 同法）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:read")
    assert ctx.db is not None
    stmt = select(UiCase).where(UiCase.project_id == payload.project_id,
                                visible_clause(UiCase, ctx),
                                UiCase.status == (STATUS_RECYCLED if payload.recycled else "normal"),
                                UI_CASE_LIST_FILTER.parse(payload.filter))
    if payload.unfiled_only:
        stmt = stmt.where(UiCase.module_id.is_(None))
    elif payload.module_id:
        stmt = stmt.where(UiCase.module_id == payload.module_id)
    # G04 补口②：套件轴两个开关语义互斥——suite_id 说「在这组里」、suite_unfiled_only
    # 说「不在任何组里」，不可能同真。互斥时怎么办，本文件里有现成的反例可以抄：
    # cursor 与 current 同时到场是**大声 400**（下面几行）。为什么不跟它，而是静默
    # 取一（if/elif，未编组优先，与模块轴 unfiled_only vs module_id 逐字同族）：
    # · cursor/current 要响，因为「我在第几页」被静默择一会把错位**藏进翻页**——调用方
    #   永远不知道自己拿到的不是要的那一页；而这两把筛子择一的后果当场可见（筛出的行
    #   要么带组要么不带，徽标计数与本查询同源，藏不住第二套真相），响亮化的收益只剩
    #   帮调用方早点发现自己的 bug，代价是给整族树侧栏交互新增一条会红的错误路径。
    # · 择一方向取「未编组赢」：哨兵与具体组同场时两个条件本就无行能同时满足，宽严之辩
    #   是空话；真正立的规矩只有一句——同族两轴，同一件矛盾，同一句处理。
    # · 新轴不替模块轴的旧裁定翻案。若业主日后裁定这一族改 400，两条轴在同一处一起改，
    #   不会留下「模块轴闷声、套件轴报警」的分裂。
    if payload.suite_unfiled_only:
        stmt = stmt.where(UiCase.suite_id.is_(None))
    elif payload.suite_id:
        # 套件轴与模块轴正交（套件是跨模块编组，models.UiSuite docstring），可叠加。
        stmt = stmt.where(UiCase.suite_id == payload.suite_id)
    # 2026-12-11：页码模式按手工顺序（sort=0 排最后）；键集模式仍按 id——
    # 游标分页的谓词是 `id > cursor`，ORDER BY 不是 id 会跳行，两种模式在排序上
    # 只能各守各的契约（前端列表用页码模式）。
    stmt = stmt.order_by(*((*sort_key(UiCase), UiCase.id)
                           if payload.current is not None else (UiCase.id,)))
    # D47-b 步 5a：cursor 与 current 二选一（同 api_definition_list / report_list）。
    # 「我在哪」的两套真相一起到场是调用方的 bug，静默择一会把错位藏进翻页里，所以大声 400。
    if payload.current is not None and payload.cursor is not None:
        raise ApiError("bad_request", "cursor 与 current 只能给一个", 400,
                       {"cursor": payload.cursor, "current": payload.current})
    if payload.view == "command":
        return await _command_page(ctx, payload, stmt)
    if payload.current is not None:
        # 页码模式在**同一条已排序 stmt** 上 OFFSET：ORDER BY 与键集逐字同一条（判据 5），
        # 且 total 与 items 吃同一份 WHERE——筛选在前、数数在后（MS 的 PageHelper 同构）。
        page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    else:
        page = await paginate(ctx.db, stmt, cursor_col=UiCase.id, row_key=lambda r: r.id,
                              cursor=payload.cursor, size=payload.size)
    # last_run_at/last_run_status 是 ui_case 行上的冗余列（终态回写），这里一条 SELECT
    # 都不额外发：照 scenario_list 的做法。「最近结果」查运行表会让列表页随运行数线性变慢。
    # updated_by_name 是唯一的例外：出结果之后一次 IN 小查询补人名（与元素列表同法，
    # 不动 paginate 的键集游标），§11.4.18 回收站的「删除人」列读它。
    names = await _user_names(ctx.db, {c.updated_by for c in page.items if c.updated_by})
    env_names, suite_names = await _name_backfill(ctx.db, payload.project_id, list(page.items))
    return Page(items=[_case_out(c, issues=[], updated_by_name=names.get(c.updated_by or ""),
                                 env_name=env_names.get(c.env_id or ""),
                                 suite_name=suite_names.get(c.suite_id or ""))
                       for c in page.items], next_cursor=page.next_cursor, total=page.total)


def _expand_step(case_row: UiCase, start: int = 0) -> list[schemas.UiCaseCommandRow]:
    """一条用例 → N 行指令投影（start = 跳过前 start 步，续页用）。

    摊平不加工：step 原样带出（含前置/后置/错误处理等进阶键）；非 dict 的畸形旧步骤
    亮成 step=None 的一行——协议问题在指令视图直接可见，与场景视图靠 issues 标红互补。
    """
    rows: list[schemas.UiCaseCommandRow] = []
    steps = case_row.steps if isinstance(case_row.steps, list) else []
    for idx in range(start, len(steps)):
        raw = steps[idx]
        step = raw if isinstance(raw, dict) else None
        sid = step.get("id") if step else None
        stype = step.get("type") if step else None
        rows.append(schemas.UiCaseCommandRow(
            case_id=case_row.id, case_name=case_row.name, case_priority=case_row.priority,
            case_enabled=bool(case_row.enabled), module_id=case_row.module_id,
            suite_id=case_row.suite_id, env_id=case_row.env_id,
            step_index=idx, key=case_row.id + "#" + str(idx),
            step_id=sid if isinstance(sid, str) else None,
            step_type=stype if isinstance(stype, str) else None,
            step=step))
    return rows


async def _command_page(ctx, payload: schemas.UiCaseListIn, stmt) -> BaseModel:
    """指令视图的分页：行序 = (case_id ↑, step_index ↑)，游标/页码都定义在这条摊平序上。

    为什么不把展开下推 SQL：JSON_TABLE 只在部分 MySQL 方言存在（仓内既有纪律就不赌方言
    ——track/services.py:530 同一理由不用窗口函数），摊平只能活在 Python 里。为了不让
    「找第 N 页的起点」扫整行，先取一条 (id, step_count) 轻列（排序键 + 展开长度，与
    场景视图的 COUNT 同量级；定位游标本来就要按 id 走，这一趟不是额外成本），
    再只对覆盖本页所需的用例取整行。

    total = Σstep_count（步数），case_total = COUNT(用例)——两个数一起回，「同一份数据
    两种视图计数一致」（计划 3.1 验收）就有可对账的落点：case_total 恒等于场景视图
    同筛选下的 total。两视图吃同一条已过滤 stmt，这不是巧合，是构造性保证。
    """
    assert ctx.db is not None
    size = max(1, min(int(payload.size or 50), 200))
    sub = stmt.order_by(UiCase.id).subquery()
    counts = [(str(r[0]), int(r[1] or 0))
              for r in (await ctx.db.execute(select(sub.c.id, sub.c.step_count))).all()]
    case_total = len(counts)
    total = sum(sc for _cid, sc in counts)

    # 起点 (case_pos, step_offset)：键集 = 游标之后第一条；页码 = 摊平序 offset 落点。
    start_cid, start_idx = "", -1
    if payload.cursor:
        try:
            raw = decode_cursor(payload.cursor)
            start_cid, idx_s = raw.rsplit("#", 1)
            start_idx = int(idx_s)
        except (ValueError, TypeError) as e:
            raise ApiError("bad_cursor", "游标非法（指令视图游标是 case_id#步序）", 400,
                           {"cursor": payload.cursor}) from e
        if start_idx < 0 or not start_cid:
            raise ApiError("bad_cursor", "游标非法（指令视图游标是 case_id#步序）", 400,
                           {"cursor": payload.cursor})
        need = _window_after(counts, start_cid, start_idx, size)
    elif payload.current is not None:
        need = _window_offset(counts, (max(1, payload.current) - 1) * size, size)
    else:
        need = _window_offset(counts, 0, size)

    rows = await _materialize(ctx.db, payload.project_id, need)
    page_items = rows[:size]
    nxt = encode_cursor(page_items[-1].key) if len(rows) > size and page_items else None
    # 名字回填：只对**本页**行涉及的两个集合各一条 IN（updated_by_name 同法；查不到 →
    # None 画「—」——环境被删/套件被物理摘掉时的诚实形状）。
    env_names, suite_names = await _name_backfill_ids(
        ctx.db, payload.project_id,
        {r.env_id for r in page_items if r.env_id}, {r.suite_id for r in page_items if r.suite_id})
    for r in page_items:
        r.env_name = env_names.get(r.env_id or "")
        r.suite_name = suite_names.get(r.suite_id or "")
    return schemas.UiCaseCommandPageOut(items=page_items, next_cursor=nxt,
                                        total=total, case_total=case_total)


def _window_after(counts: list[tuple[str, int]], start_cid: str,
                  start_idx: int, size: int) -> list[tuple[str, int]]:
    """键集续页窗口：游标 (case_id, step_idx) **之后**至少 size 步的 (用例, 起始步) 序列。"""
    need: list[tuple[str, int]] = []
    window = 0
    for cid, sc in counts:
        if cid < start_cid:
            continue
        if cid == start_cid:
            if start_idx + 1 >= sc:
                continue  # 这条用例在游标之前已取完
            need.append((cid, start_idx + 1))
            window += sc - (start_idx + 1)
        else:
            need.append((cid, 0))
            window += sc
        if window >= size:
            break
    return need


def _window_offset(counts: list[tuple[str, int]], offset: int, size: int) -> list[tuple[str, int]]:
    """页码窗口：摊平序 [offset, offset+size) 覆盖的 (用例, 起始步) 序列。"""
    need: list[tuple[str, int]] = []
    skipped = 0
    for cid, sc in counts:
        if skipped + sc <= offset:
            skipped += sc
            continue
        so = max(0, offset - skipped)
        need.append((cid, so))
        skipped += sc
        if skipped >= offset + size:
            break
    return need


async def _materialize(db, project_id: str, need: list[tuple[str, int]]) -> list[schemas.UiCaseCommandRow]:
    """按 (case_id, start_step) 窗口取整行并摊平（IN 按 300 切块，SQLite 999 参数上限）。"""
    if not need:
        return []
    wanted = {cid for cid, _s in need}
    starts = dict(need)
    out: list[schemas.UiCaseCommandRow] = []
    ids = sorted(wanted)
    rows: dict[str, UiCase] = {}
    for i in range(0, len(ids), 300):
        chunk = ids[i:i + 300]
        for c in (await db.execute(select(UiCase).where(
                UiCase.project_id == project_id, UiCase.id.in_(chunk)))).scalars().all():
            rows[c.id] = c
    for cid in ids:
        c = rows.get(cid)
        if c is not None:
            out.extend(_expand_step(c, starts[cid]))
    return out


@service(
    perm="ui:case:create", effect="write", name="ui_case_create",
    description="创建 UI 用例（steps 过 §7.2 协议校验 + 元素引用完整性：不过 → 422；同项目重名 409）",
    http={"method": "POST", "path": "/ui-cases", "tags": ["ui"], "status": 201},
)
async def ui_case_create(payload: schemas.UiCaseCreateIn, ctx) -> schemas.UiCaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:create")
    assert ctx.db is not None
    if payload.module_id is not None:
        await _ui_module(ctx.db, payload.project_id, payload.module_id)
    # 套件与模块同尺：只验「本项目存在」，不验套件是否回收——suite_id 是归属指针，
    # 挂进回收站套件裸用例跟着不见？不，用例自己的 status 才是生死；指针指向回收
    # 套件的后果只是「套件列表默认不列回收项」，恢复套件时编组原样回来（同 module 纪律）。
    if payload.suite_id is not None:
        await _ui_suite(ctx.db, payload.project_id, payload.suite_id)
    if payload.variables is not None:
        _check_variables(payload.variables)
    await _name_dup(ctx.db, payload.project_id, payload.name)
    # steps 缺省 = None → 协议门给 empty_steps（"空用例跑起来零步全绿是假绿"）。
    # 刻意不给默认 []：那会把「前端忘了传」和「用户真存了空序列」混成同一句话。
    count = await _gate(ctx.db, payload.project_id, payload.steps)
    c = UiCase(project_id=payload.project_id, module_id=payload.module_id, name=payload.name,
               priority=payload.priority, enabled=1 if payload.enabled else 0,
               steps=list(payload.steps or []), env_id=payload.env_id, owner_id=ctx.user_id,
               project_public=payload.project_public, step_count=count, updated_by=ctx.user_id,
               browser=payload.browser, performance_mode=payload.performance_mode,
               variables=payload.variables, suite_id=payload.suite_id)
    ctx.db.add(c)
    await ctx.db.commit()
    return _case_out(c, issues=[])


@service(
    perm="ui:case:read", effect="read", name="ui_case_get",
    description="获取 UI 用例详情（含 live issues：打开老用例就看得见校验问题，不必等保存 422）",
    http={"method": "GET", "path": "/ui-cases/{case_id}", "tags": ["ui"]},
)
async def ui_case_get(payload: schemas.UiCaseGetIn, ctx) -> schemas.UiCaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:read")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    assert_row_visible(c, ctx, what="UI 用例不存在")
    if c.status == STATUS_RECYCLED:
        raise ApiError("not_found", "UI 用例不存在（在回收站）", 404, {"case_id": c.id})
    return _case_out(c)


@service(
    perm="ui:case:update", effect="write", name="ui_case_update",
    description="更新 UI 用例（改 steps 时重过两道门并重算 step_count；无乐观锁，R104 与 ApiCase 对齐）",
    http={"method": "PATCH", "path": "/ui-cases/{case_id}", "tags": ["ui"]},
)
async def ui_case_update(payload: schemas.UiCaseUpdateIn, ctx) -> schemas.UiCaseOut:
    """**没有 version 乐观锁**（R104，业主裁决）：与 ApiCase 同档，后写覆盖先写。

    代价说清楚：两个人同时编辑同一条用例，后保存的会静默覆盖前一个人的命令序列。
    1C 的用例编辑是单人短会话场景，加锁要把 version 透到画布每个保存动作上；
    真要做是独立批次的事（`test_ui_models.py::test_ui_case_has_no_version_column` 钉着
    这个决定，防止有人「顺手补个乐观锁更严谨」把裁决改掉而不说。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:update")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    assert_row_visible(c, ctx, what="UI 用例不存在")
    if c.status == STATUS_RECYCLED:
        raise ApiError("not_found", "UI 用例不存在（在回收站，请先恢复）", 404, {"case_id": c.id})
    if payload.name is not None and payload.name != c.name:
        await _name_dup(ctx.db, payload.project_id, payload.name, exclude=c.id)
        c.name = payload.name
    if payload.priority is not None:
        c.priority = payload.priority
    if payload.enabled is not None:
        c.enabled = 1 if payload.enabled else 0
    if payload.module_set:
        if payload.module_id is not None:
            await _ui_module(ctx.db, payload.project_id, payload.module_id)
        c.module_id = payload.module_id
    if payload.env_set:
        # 与 scenario 一致：环境**不在保存期校验**，跑的时候才解析（env_resolve 失败=跑不了，
        # 不是存不了）。存期拦环境等于把「先存草稿、环境还没建好」的正常顺序堵死。
        c.env_id = payload.env_id
    # ── 0094 场景层四字段（browser 词表在 schema 层已过 pattern=chromium|chrome|msedge，
    # 这里只处理「改不改、清不干净」；firefox 到不了这一行，Pydantic 先挡）──────
    if payload.browser_set:
        # None = 跟随系统默认（执行器读 settings.ui_browser_channel），不是「无浏览器」。
        c.browser = payload.browser
    if payload.performance_mode is not None:
        c.performance_mode = payload.performance_mode
    if payload.variables_set:
        if payload.variables is not None:
            _check_variables(payload.variables)
        # 声明位 + null = 清空回 NULL（「从未配过」），与 {} （配过且清空）保持两态。
        c.variables = payload.variables
    if payload.suite_set:
        if payload.suite_id is not None:
            await _ui_suite(ctx.db, payload.project_id, payload.suite_id)
        c.suite_id = payload.suite_id
    if payload.steps_set:
        c.step_count = await _gate(ctx.db, payload.project_id, payload.steps)
        c.steps = list(payload.steps or [])
    if payload.project_public is not None:
        c.project_public = payload.project_public
    c.updated_by = ctx.user_id
    await ctx.db.commit()
    return _case_out(c, issues=[])


def _blocked(ref: dict, *, action: str, case_id: str) -> ApiError:
    """把「被场景引用」拼成给用户看的 409（与 adb_test / api_test 的 _blocked 同口径）：
    点名引用者与命中步骤，他才有的可解；无 scenario:read 时数量照报、明细隐瞒。"""
    details: dict = {"case_id": case_id, "count": ref["count"], "scenarios": ref["scenarios"]}
    if ref["hidden"]:
        return ApiError("referenced_by_scenario",
                        "该用例被 " + str(ref["count"]) + " 个未回收场景引用，不能" + action
                        + "；引用明细需要 scenario:read 权限，请联系有该权限的成员在场景里先解绑",
                        409, {**details, "reason": "missing_scenario_read"})
    names = "、".join("「" + s["scenario_name"] + "」步骤 " + "、".join(s["step_keys"])
                      for s in ref["scenarios"][:5])
    more = " 等 " + str(ref["count"]) + " 个场景" if ref["count"] > 5 else ""
    head = "该用例被 " + str(ref["count"]) + " 个未回收场景引用：" + names + more
    tail = ("；先在场景里改引用，或确认要连带断掉这些步骤后带 force=true 重试" if action == "回收"
            else "；彻底删除不可回退，请先在场景里改引用（回收站里的用例也一样：回收 ≠ 解绑）")
    return ApiError("referenced_by_scenario", head + tail, 409, details)


@service(
    perm="ui:case:update", effect="write", name="ui_case_sort",
    description="列表拖拽排序（ids 的先后即这些行在列表里的新顺序；只含本次可见的行）",
    http={"method": "POST", "path": "/ui-cases/sort", "tags": ["ui"], "status": 200},
)
async def ui_case_sort(payload: ReorderIn, ctx) -> ReorderOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:update")
    assert ctx.db is not None
    updated = await reorder_subset(
        ctx.db, UiCase,
        (UiCase.project_id == payload.project_id,
         visible_clause(UiCase, ctx),
         UiCase.status == "normal"),
        payload.ids)
    return ReorderOut(updated=updated)


@service(
    perm="ui:case:delete", effect="destructive", name="ui_case_delete",
    description="把 UI 用例放入回收站（软删；已回收再删 404；被未回收场景引用时 409 并列出引用者，确认要连带断掉这些步骤才带 force）",
    http={"method": "POST", "path": "/ui-cases/{case_id}/delete", "tags": ["ui"]},
    resident=False,
)
async def ui_case_delete(payload: schemas.UiCaseDeleteIn, ctx) -> BaseModel:
    """1C T10 接上场景引用拦截（与 adb_case_delete / api_case_delete 同款 force 两段式）。

    T6 时这里刻意不写：BLOCKED_1B 让场景存不下 ui_case 节点，恒为 0 的保护是
    §13 纪律 1 禁止的假门。T10 摘插槽（graph.py:25 清空）后通道真出数
    （ui_case_refs），保护随之生效——ADB 侧在 1D T8 记过同一笔账，UI 这边欠到今天。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:delete")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    assert_row_visible(c, ctx, what="UI 用例不存在")
    if c.status != "normal":
        raise ApiError("not_found", "UI 用例不存在", 404, {"case_id": c.id})
    # 先查引用再改状态：409 必须是一条什么都没改的失败（否则重试看到的就是「已回收」）
    ref = (await _scenario_refs(ctx, payload.project_id, [c.id])).get(c.id)
    # force 只放行「已经看见引用清单」的人：明细被隐瞒时 force 同样拦下——
    # 他不知道该断的是谁的步骤，一键下去坏的是别人的场景。
    if ref and (not payload.force or ref["hidden"]):
        raise _blocked(ref, action="回收", case_id=c.id)
    # D335① 计划轴：被未归档计划挂着也拦（回收 ≠ 解绑，无 force 出口，出口是 plan_link_delete）。
    pref = (await plan_refs(ctx, payload.project_id, "ui_case", [c.id])).get(c.id)
    if pref:
        raise plan_blocked(pref, action="回收", subject_id=c.id)
    c.status = STATUS_RECYCLED
    # 回收这次写操作落 updated_by：§11.4.18 回收站「删除人」列读的就是它。
    # 不写则列上挂着上一个编辑人（B 改过、A 删的 → 显示 B），而「删除时间」靠
    # updated_at onupdate 已经跟上了——时间与人对不上是更难查的半错（与元素同法）。
    c.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="ui:case:update", effect="write", name="ui_case_restore",
    description="从回收站恢复 UI 用例（回收期间名字被占 → 409，不静默改名）",
    http={"method": "POST", "path": "/ui-cases/{case_id}/restore", "tags": ["ui"]},
    resident=False,
)
async def ui_case_restore(payload: schemas.UiCaseGetIn, ctx) -> schemas.UiCaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:update")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    assert_row_visible(c, ctx, what="UI 用例不存在")
    if c.status != STATUS_RECYCLED:
        raise ApiError("not_found", "UI 用例不在回收站", 404, {"case_id": c.id})
    stmt = select(UiCase).where(UiCase.project_id == payload.project_id,
                                UiCase.name == c.name, UiCase.id != c.id,
                                UiCase.status == "normal")
    if (await ctx.db.execute(stmt)).scalars().first() is not None:
        raise ApiError("conflict", "回收期间这个名字已经被另一条用例占用：先处理它再恢复", 409,
                       {"name": c.name, "name_exists": True})
    # 恢复不做元素引用体检：里面可能有已被回收的元素（那是允许的，跑的时候 resolve 会说），
    # 也可能有已被彻底删除的元素（元素 purge 有 R106 硬拦，理论到不了这里）。
    # 在这里拦恢复等于把回收站变成一个需要元素库先健康的入口。
    c.status = "normal"
    await ctx.db.commit()
    return _case_out(c)


@service(
    perm="ui:case:delete", effect="destructive", name="ui_case_purge",
    description="彻底删除回收站中的 UI 用例（物理删除，不可恢复；须逐字确认用例名）",
    http={"method": "POST", "path": "/ui-cases/{case_id}/purge", "tags": ["ui"]},
    tool=False, resident=False,
)
async def ui_case_purge(payload: schemas.UiCasePurgeIn, ctx) -> BaseModel:
    """回收站出口（R53）：只有软删过的东西能到这里，且必须逐字确认名称。

    D335② 起与 `adb_case_purge` 同口径接了两道硬拦（无 force 出口）：
    - 场景轴：被未回收场景引用 → 拦（回收 ≠ 解绑，物理删掉 = 场景那步永久悬空）；
    - 计划轴（D335①）：被未归档计划挂着 → 拦。
    此前这里**不**查引用（docstring 自认与 adb_case_purge 分歧）；`test_golden_1c` 的
    force 回收→purge 链因此要先在场景/计划里解绑，再 purge。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:delete")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    assert_row_visible(c, ctx, what="UI 用例不存在")
    if c.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "只能彻底删除回收站里的用例：请先放入回收站", 409,
                       {"case_id": c.id})
    if payload.confirm_name != c.name:
        raise ApiError("name_mismatch", "确认名称与用例名不一致，未删除", 409, {"case_id": c.id})
    # D335② 场景轴硬拦（照 adb_case_purge:346-348 原样）：回收 ≠ 解绑，场景步骤还指着它。
    ref = (await _scenario_refs(ctx, payload.project_id, [c.id])).get(c.id)
    if ref:
        raise _blocked(ref, action="彻底删除", case_id=c.id)
    # D335① 计划轴：被未归档计划挂着也拦（无 force 出口）。
    pref = (await plan_refs(ctx, payload.project_id, "ui_case", [c.id])).get(c.id)
    if pref:
        raise plan_blocked(pref, action="彻底删除", subject_id=c.id)
    await ctx.db.delete(c)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="ui:case:delete", effect="destructive", name="ui_case_batch_delete",
    description="批量把 UI 用例放入回收站（全有或全无：任一不存在/已回收 → 404 整批不动；"
                "任一被未回收场景引用 → 409 整批不动，不提供批量 force）",
    http={"method": "POST", "path": "/ui-cases/batch-delete", "tags": ["ui"]},
    tool=False,
    resident=False,
)
async def ui_case_batch_delete(payload: schemas.UiCaseBatchDeleteIn, ctx) -> BaseModel:
    """D273：UI 用例批量回收（纪律同 api_case_batch_delete / D251）。

    引用检查一次批量问完；任一被引用 → 409 + blocked 清单、零写入。
    不提供批量 force：N 份引用清单叠一键，坏的是别人的场景步骤。
    回收逐行落 updated_by（§11.4.18 回收站「删除人」列），与单删同法。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:delete")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.case_ids))
    if len(uniq) != len(payload.case_ids):
        raise ApiError("validation_failed", "case_ids 不能重复", 422,
                       {"case_ids": payload.case_ids})
    rows = (await ctx.db.execute(select(UiCase).where(
        UiCase.project_id == payload.project_id,
        UiCase.id.in_(uniq),
    ).order_by(UiCase.id))).scalars().all()
    found = {r.id: r for r in rows}
    missing = [i for i in uniq if i not in found or found[i].status != "normal"]
    if missing:
        raise ApiError("not_found", "用例不存在", 404, {"case_ids": missing})
    for r in rows:
        assert_row_visible(r, ctx, what="UI 用例不存在")
    refs = await _scenario_refs(ctx, payload.project_id, [r.id for r in rows])
    blocked = [r for r in rows if (refs.get(r.id) or {}).get("count")]
    if blocked:
        details_list = []
        hidden = False
        for r in blocked:
            ref = refs[r.id]
            item: dict = {"case_id": r.id, "name": r.name,
                          "count": ref["count"], "scenarios": ref["scenarios"]}
            if ref["hidden"]:
                item["hidden"] = True
                hidden = True
            details_list.append(item)
        names = "、".join("「" + b["name"] + "」" for b in details_list[:5])
        more = " 等 " + str(len(blocked)) + " 条用例" if len(blocked) > 5 else ""
        details: dict = {"blocked": details_list}
        if hidden:
            details["reason"] = "missing_scenario_read"
        raise ApiError(
            "referenced_by_scenario",
            "有 " + str(len(blocked)) + " 条用例被未回收场景引用：" + names + more
            + "；整批一行未动。批量不提供 force——确认要连带断掉场景步骤请逐个回收",
            409, details)
    for r in rows:
        r.status = STATUS_RECYCLED
        r.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="ui:case:update", effect="write", name="ui_case_batch_restore",
    description="批量从回收站恢复 UI 用例（全有或全无：任一不在回收站 → 404；"
                "任一名被占用 → 409 整批不动，不静默改名）",
    http={"method": "POST", "path": "/ui-cases/batch-restore", "tags": ["ui"]},
    tool=False,
    resident=False,
)
async def ui_case_batch_restore(payload: schemas.UiCaseBatchRestoreIn, ctx) -> BaseModel:
    """与批量回收对称的出口（D273）。

    重名检查逐条做（uq_ui_case_project_name 让「回收期间名字被占」成为真实风险，
    单条 restore 的 409 口径不许在批量里退化成覆盖或改名）：任一被占 → 409 点名两条用例。
    同批内两条回收用例撞同名也是冲突（数据库唯一约束不认「都是恢复中的」）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:update")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.case_ids))
    if len(uniq) != len(payload.case_ids):
        raise ApiError("validation_failed", "case_ids 不能重复", 422,
                       {"case_ids": payload.case_ids})
    rows = (await ctx.db.execute(select(UiCase).where(
        UiCase.project_id == payload.project_id,
        UiCase.id.in_(uniq),
    ).order_by(UiCase.id))).scalars().all()
    found = {r.id: r for r in rows}
    bad = [i for i in uniq if i not in found or found[i].status != STATUS_RECYCLED]
    if bad:
        raise ApiError("not_found", "有用例不存在或不在回收站", 404, {"case_ids": bad})
    for r in rows:
        assert_row_visible(r, ctx, what="UI 用例不存在")
    names = [r.name for r in rows]
    if len(set(names)) != len(names):
        dup = sorted({n for n in names if names.count(n) > 1})
        raise ApiError("conflict", "勾选的用例里有重名，恢复后会撞唯一约束："
                       + "、".join("「" + n + "」" for n in dup)
                       + "；整批未恢复", 409, {"names": dup})
    taken = (await ctx.db.execute(select(UiCase.name, UiCase.id).where(
        UiCase.project_id == payload.project_id,
        UiCase.name.in_(names),
        UiCase.status == "normal",
        UiCase.id.notin_(uniq),
    ))).all()
    if taken:
        raise ApiError("conflict", "回收期间这些名字已被占用："
                       + "、".join("「" + t[0] + "」" for t in taken)
                       + "；先处理它们再恢复（整批未恢复）", 409,
                       {"names": [t[0] for t in taken], "name_exists": True})
    for r in rows:
        r.status = "normal"
        r.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="ui:case:update", effect="write", name="ui_case_batch_move",
    description="批量把 UI 用例移动到模块（module_id=null = 移到未分类；全有或全无："
                "任一不存在/已回收 → 404 整批不动）",
    http={"method": "POST", "path": "/ui-cases/batch-move", "tags": ["ui"]},
    tool=False,
    resident=False,
)
async def ui_case_batch_move(payload: schemas.UiCaseBatchMoveIn, ctx) -> BaseModel:
    """D307：模块维度的「移动」这一半（树的筛选/徽标在 D303 已落）。

    与单条 PATCH 的 module_id 同口径：目标模块只验**存在与项目归属**（`_ui_module`），
    不额外禁「回收站里的模块」——单条移动今天也不禁，两处口径不许分叉。
    前端只把正常树列进候选，界面不会给出那个落点。

    全有或全无：任一 id 不在本项目的正常集合（含已回收）就整批不动——半批移走的
    结果比不动更难收拾（用户勾的是「这一批」，不是「能移的那几条」）。
    可见性逐行按 assert_row_visible 判：看不见的行不许借批量接口被移动（同批量回收）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:update")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.case_ids))
    if len(uniq) != len(payload.case_ids):
        raise ApiError("validation_failed", "case_ids 不能重复", 422,
                       {"case_ids": payload.case_ids})
    if payload.module_id is not None:
        await _ui_module(ctx.db, payload.project_id, payload.module_id)
    rows = (await ctx.db.execute(select(UiCase).where(
        UiCase.project_id == payload.project_id,
        UiCase.id.in_(uniq),
    ).order_by(UiCase.id))).scalars().all()
    found = {r.id: r for r in rows}
    missing = [i for i in uniq if i not in found or found[i].status != "normal"]
    if missing:
        raise ApiError("not_found", "用例不存在", 404, {"case_ids": missing})
    for r in rows:
        assert_row_visible(r, ctx, what="UI 用例不存在")
    for r in rows:
        r.module_id = payload.module_id
        r.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.UiCaseBatchMoveOut(moved=len(rows))


@service(
    perm="ui:case:update", effect="write", name="ui_case_batch_suite",
    description="批量把 UI 用例移入/移出套件（suite_id=null = 移出编组；全有或全无："
                "任一不存在/已回收 → 404 整批不动）",
    http={"method": "POST", "path": "/ui-cases/batch-suite", "tags": ["ui"]},
    tool=False,
    resident=False,
)
async def ui_case_batch_suite(payload: schemas.UiCaseBatchSuiteIn, ctx) -> BaseModel:
    """套件维度的批量编组（计划 3.1）：与 ui_case_batch_move 逐字同纪律。

    目标套件只验**存在与项目归属**（`_ui_suite`），不验其是否回收——与单条 PATCH 的
    suite_set 口径一致，两处不许分叉；回收套件下的裸用例照常可见可执行（套件的回收
    只影响套件列表默认列不列它）。全有或全无与逐行可见性判定的理由同 batch_move。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:update")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.case_ids))
    if len(uniq) != len(payload.case_ids):
        raise ApiError("validation_failed", "case_ids 不能重复", 422,
                       {"case_ids": payload.case_ids})
    if payload.suite_id is not None:
        await _ui_suite(ctx.db, payload.project_id, payload.suite_id)
    rows = (await ctx.db.execute(select(UiCase).where(
        UiCase.project_id == payload.project_id,
        UiCase.id.in_(uniq),
    ).order_by(UiCase.id))).scalars().all()
    found = {r.id: r for r in rows}
    missing = [i for i in uniq if i not in found or found[i].status != "normal"]
    if missing:
        raise ApiError("not_found", "用例不存在", 404, {"case_ids": missing})
    for r in rows:
        assert_row_visible(r, ctx, what="UI 用例不存在")
    for r in rows:
        r.suite_id = payload.suite_id
        r.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.UiCaseBatchSuiteOut(moved=len(rows))


@service(
    perm="ui:case:read", effect="read", name="ui_case_run_summary_batch",
    description="UI 用例列表「通过率」批量投影：最近一次正式执行的 pass/(total−skip)"
                "（只回仍存在且可见的用例；从没跑过 → null，不是 0）",
    http={"method": "POST", "path": "/ui-cases/run-summary-batch", "tags": ["ui"], "status": 200},
)
async def ui_case_run_summary_batch(
    payload: schemas.UiCaseRunSummaryIn, ctx,
) -> schemas.UiCaseRunSummaryOut:
    """「通过率」为什么住在这个批量口而不是 GET /ui-cases 的一列：

    列表有一条钉死的契约——纯列表查询对 run_record **零 SELECT**
    （test_ui_case.py::test_list_does_not_touch_run_record），所以这列必须走二次请求
    （`api_def_case_summary_batch` 同法，列表渲染完当前页后补）。

    判据与 ui_case.last_run_* 冗余列逐字同一句话：`trigger != "debug"` 且状态落进
    执行链终态（_UI_TERMINAL）才算「正式执行的最近结果」——调试是过程，不回写结论
    （列表页那句冻结文案）。口径 pass/(total−skip) 镜像 report_services._pass_rate，
    分母 ≤0 → None；前端只渲染不回算（shared/passRate.ts）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:read")
    assert ctx.db is not None
    ids = list(dict.fromkeys(payload.case_ids))
    live = set((await ctx.db.execute(select(UiCase.id).where(
        UiCase.project_id == payload.project_id,
        UiCase.id.in_(ids),
        UiCase.status != STATUS_RECYCLED,
        visible_clause(UiCase, ctx),
    ))).scalars().all())
    # 每个用例取「最近一条正式执行的终态记录」：一次 IN 扫（300 一切片，绑定参数
    # 分块纪律同 _materialize/_link_results），Python 侧按 created_at（同刻按 id）取最新。
    # 不在 SQL 里做 window/子查询：仓内既有纪律不赌方言（track/services.py:530 同理由）；
    # 单页 ≤500 个 id 的候选行数 = 这些用例的历史正式执行数，Python 取最新最稳。
    latest: dict[str, tuple] = {}   # case_id -> (created_at, run_id, stats)
    live_ids = sorted(live)
    for i in range(0, len(live_ids), 300):
        chunk = live_ids[i:i + 300]
        rows = (await ctx.db.execute(
            select(_RUN_RECORD.c.subject_id, _RUN_RECORD.c.stats,
                   _RUN_RECORD.c.created_at, _RUN_RECORD.c.id)
            .where(_RUN_RECORD.c.project_id == payload.project_id,
                   _RUN_RECORD.c.subject_type == "ui_case",
                   _RUN_RECORD.c.subject_id.in_(chunk),
                   _RUN_RECORD.c.status.in_(_UI_TERMINAL),
                   _RUN_RECORD.c.trigger != "debug")
        )).all()
        for sid, stats, created_at, rid in rows:
            key = str(sid)
            prev = latest.get(key)
            cur = (created_at, str(rid), stats)
            if prev is None or (cur[0], cur[1]) > (prev[0], prev[1]):
                latest[key] = cur
    return schemas.UiCaseRunSummaryOut(items=[
        schemas.UiCaseRunSummaryRow(case_id=cid, pass_rate=_rate_from_stats(latest[cid][2]))
        for cid in ids if cid in live])


@service(
    perm="ui:case:read", effect="read", name="ui_case_schedule_batch",
    description="UI 用例列表「定时」批量投影（schedule_task 计数；today 白名单不含 ui_case，"
                "恒 0 是诚实测量值，等 C2 加白名单后零改动开始出数）",
    http={"method": "POST", "path": "/ui-cases/schedule-batch", "tags": ["ui"], "status": 200},
)
async def ui_case_schedule_batch(
    payload: schemas.UiCaseScheduleIn, ctx,
) -> schemas.UiCaseScheduleOut:
    """跨域只读投影走表名反射（_SCHEDULE_TASK，api_test._RUN_RECORD 同款纪律）。

    今天 schedule_task 的 subject_type 白名单（C2 域）不含 ui_case，所以这个口对任何
    用例都回 0——这是**诚实测量值**，不是没接好：把它做成批量投影而不是冗余列，就是为了
    让白名单放开的那天零改动开始出数（冗余列则要补回写触发器 + 回填）。
    前端今天把这列渲染成「—」并说明原因，不放假数。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:read")
    assert ctx.db is not None
    ids = list(dict.fromkeys(payload.case_ids))
    live = set((await ctx.db.execute(select(UiCase.id).where(
        UiCase.project_id == payload.project_id,
        UiCase.id.in_(ids),
        UiCase.status != STATUS_RECYCLED,
        visible_clause(UiCase, ctx),
    ))).scalars().all())
    total_by: dict[str, int] = {}
    enabled_by: dict[str, int] = {}
    cron_by: dict[str, set[str]] = {}
    live_ids = sorted(live)
    for i in range(0, len(live_ids), 300):
        chunk = live_ids[i:i + 300]
        for sid, cron, enabled in (await ctx.db.execute(
            select(_SCHEDULE_TASK.c.subject_id, _SCHEDULE_TASK.c.cron,
                   _SCHEDULE_TASK.c.enabled)
            .where(_SCHEDULE_TASK.c.project_id == payload.project_id,
                   _SCHEDULE_TASK.c.subject_type == "ui_case",
                   _SCHEDULE_TASK.c.subject_id.in_(chunk))
        )).all():
            key = str(sid)
            total_by[key] = total_by.get(key, 0) + 1
            enabled_by[key] = enabled_by.get(key, 0) + int(enabled or 0)
            cron_by.setdefault(key, set()).add(str(cron))
    return schemas.UiCaseScheduleOut(items=[
        schemas.UiCaseScheduleRow(
            case_id=cid,
            schedule_total=total_by.get(cid, 0),
            schedule_enabled=enabled_by.get(cid, 0),
            # 恰好一条定时才给 cron（多行拼一格读不出下次触发，见 schema 注释）
            cron=(next(iter(cron_by[cid])) if total_by.get(cid) == 1 and len(cron_by.get(cid) or ()) == 1
                  else None))
        for cid in ids if cid in live])


@service(
    perm="ui:case:read", effect="read", name="ui_case_references",
    description="查引用这条 UI 用例的未回收场景（含命中步骤 key；供用例详情「场景引用」Tab）",
    http={"method": "GET", "path": "/ui-case-references", "tags": ["ui"]},
)
async def ui_case_references(payload: schemas.UiCaseReferencesIn, ctx) -> schemas.UiCaseReferencesOut:
    """HTTP 面是**单条查询**（scalar case_id），批量口径在内部件 `ui_case_refs`。

    为什么不是 GET + `case_ids=[...]`：路由是注册表的投影，`core/service.py:262-270`
    把 GET 的 payload 字段摊成 query 参数，而 FastAPI 把 required 的 list 当 **body**——
    写出来会是「路由存在但永远 422 body required」。这与 1B 的分工完全同构：
    `scenario_references`（GET 单查，给界面）+ `scenario_case_refs`（批量，给删除保护）。
    """
    if not payload.case_id:
        raise ApiError("validation_failed", "case_id 必填", 422)
    found = await _scenario_refs(ctx, payload.project_id, [payload.case_id])
    ref = found.get(payload.case_id)
    if not ref:
        return schemas.UiCaseReferencesOut(items=[], details_hidden=False)
    # 明细可见性：没有 scenario:read 时数量照报、名字不说（与 scenario_references 同尺）
    items = [] if ref["hidden"] else [
        schemas.ScenarioRefItem(scenario_id=i["scenario_id"], scenario_name=i["scenario_name"],
                                step_keys=list(i["step_keys"]), sort=i.get("sort") or "P2")
        for i in ref["scenarios"]]
    return schemas.UiCaseReferencesOut(items=items, details_hidden=bool(ref["hidden"]))


@service(
    perm="ui:case:read", effect="read", name="ui_case_refs",
    description="批量查引用这些用例的未回收场景（供 T10 删除保护内部调用；"
                "无 scenario:read 时数量照报、明细隐瞒）",
    http=None, tool=False, resident=False,
)
async def ui_case_refs(payload: schemas.UiCaseRefsIn, ctx) -> schemas.UiCaseRefsOut:
    """T10 的 `ui_case` 步骤删除保护走这里（与 `ui_element_refs` 同款三点分歧）。"""
    if not payload.case_ids:
        return schemas.UiCaseRefsOut(groups=[])
    found = await _scenario_refs(ctx, payload.project_id, list(payload.case_ids))
    groups = [schemas.UiCaseRefGroup(
        case_id=cid, count=ref["count"],
        items=[schemas.ScenarioRefItem(scenario_id=i["scenario_id"], scenario_name=i["scenario_name"],
                                       step_keys=list(i["step_keys"]), sort=i.get("sort") or "P2")
               for i in ref["scenarios"]] if not ref["hidden"] else [])
        for cid, ref in sorted(found.items()) if ref["count"]]
    return schemas.UiCaseRefsOut(groups=groups,
                                 details_hidden=bool(any(r["hidden"] for r in found.values())))


async def _scenario_refs(ctx, project_id: str, case_ids: list[str]) -> dict[str, dict]:
    """跨模块问「这些 UI 用例被哪些未回收场景当一步」：只经注册表调 `scenario_case_refs`（契约 1）。

    `scenario_case_refs` 把非 `api_case` 步骤的 `ref` 当作 definition_ids 匹配
    （`scenario/services.py:392`）——`ui_case` 步骤的 ref 就是 UI 用例 id（T10 的
    `ui_case_resolve` 入参就是 case_id），所以走 definition_ids 这个通道是对的。
    名字读起来别扭（用例走"定义"通道）是 1B 留下的形状，`test_ui_case.py` 里那条
    直插 step_graph 的测试钉住了这个耦合，T10 改不动它而不红。

    未注册时按「零引用」放行是不可接受的：那等于注册顺序悄悄决定删除保护生不生效
    （`api_test/case_services.py:89-103` 的同一口径）。

    1C T10 起真出数：`graph.BLOCKED_1B` 清空后场景保存能收下 `ui_case` 节点，
    本通道零改动自动开始匹配（`ui_case_delete` 的保护与 test_ui_case.py 的 HTTP
    保存路径钉住出数；ADB 侧 1D T8 走的是同一通道、同一形状）。
    """
    from app.core.registry import REGISTRY

    ids = [c for c in dict.fromkeys(case_ids) if c]
    if not ids:
        return {}
    spec = REGISTRY.get("scenario_case_refs")
    if spec is None:
        raise ApiError("internal_error", "scenario_case_refs 未注册（服务尚未初始化完成）", 500)
    out = await spec.handler(spec.model.model_validate(
        {"project_id": project_id, "definition_ids": ids}), ctx)
    data = out.model_dump()
    return {g["ref_id"]: {"count": g["count"], "scenarios": g["items"],
                          "hidden": bool(data["details_hidden"]) and g["count"] > 0}
            for g in data["groups"]}
