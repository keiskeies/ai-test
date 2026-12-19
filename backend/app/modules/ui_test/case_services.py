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

import copy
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
from app.modules.ui_test.models import STATUS_RECYCLED, UiCase, UiElement, UiModule, UiSuite
from app.modules.ui_test.module_services import _ui_module
from app.modules.ui_test.suite_services import _ui_suite
from app.shared.filter_registry import FieldDecl, ListViewFilter, register
from app.shared.plan_refs import plan_blocked, plan_refs
from app.shared.project_gate import ensure_project_writable
from app.shared.quota_gate import quota_gate
from app.shared.reorder import ReorderIn, ReorderOut, reorder_subset, sort_key
from app.shared.vars import check_placeholders, check_var_name
from app.shared.visibility import assert_row_visible, visible_clause

# 跨域只读投影走表名反射（api_test services._RUN_RECORD / _APP_USER 同款纪律，不 import
# execution/env/schedule 的模型，零横向依赖）：
# · environment 名字 → 列表「环境」列（env_id 是外键语义列，名字不落在 ui_case 上）；
# · run_record → 「通过率」批量口（见 ui_case_run_summary_batch，列表零 run_record 的
#   契约由 test_ui_case.py::test_list_does_not_touch_run_record 钉死，绝不能并进列表）；
# · schedule_task → 「定时」批量口（今天白名单不含 ui_case，恒 0 是诚实测量值，见下）。
# · environment 名字 → 列表「环境」列（env_id 是外键语义列，名字不落在 ui_case 上）；
#   带上 project_id 是给 D679 导入核「这个环境 id 属不属于目标项目」用的（不 import env 模型；
#   加进这张反射表不影响列表——_name_backfill_ids 只 select 它自己要的两列）。
_ENVIRONMENT = table("environment", column("id"), column("name"), column("project_id"))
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


async def _element_states(db, project_id: str, element_ids: list[str]) -> dict[str, tuple[str, str]]:
    """一次 IN 查询把这批 element_id 的**当前状态**取回来：id → (status, name)。

    查不到的 id 根本不出现在返回值里 = 「本项目没有这个元素」（跨项目的 id 与不存在的 id
    天然同形，与 `_check_elements` 的不泄露存在性口径同一件事）。

    为什么要单独拆这一层而不是一路用 `_check_elements`：D679 的导入预览要在**一次请求里**
    判几十条用例的元素引用，逐条查是 N+1；拆出「取状态 + 纯判定」两段后，单条保存、
    复制、批量复制、导入预览/提交五条路共用同一份判定（一份消息文案，五个入口不会分叉）。
    """
    if not element_ids:
        return {}
    rows = (await db.execute(select(UiElement.id, UiElement.status, UiElement.name).where(
        UiElement.project_id == project_id, UiElement.id.in_(element_ids)))).all()
    return {r[0]: (r[1], r[2]) for r in rows}


def _unknown_element_issues(steps: Any, states: dict[str, tuple[str, str]]) -> tuple[list[dict], int]:
    """纯判定：返回 (逐条 issues, 指不到的**元素个数**)。不查库、不抛异常。

    两个返回值的口径不同不是随手写的：issues 是**步**级（编辑器要逐行标红，§11.4.12），
    计数是**元素**级（顶层文案说的是「几个元素」）。同一个 id 被三步用到 = 3 条 issue、
    1 个坏元素，混成一个数就会有一句「有 3 个元素引用指向不到」而实际只有 1 个的故事。
    """
    ids = _element_ids(steps)
    missing = [i for i in ids if i not in states]
    recycled = [i for i in ids if i in states and states[i][0] == STATUS_RECYCLED]
    if not missing and not recycled:
        return [], 0
    bad = set(missing) | set(recycled)
    issues: list[dict] = []
    steps_list = steps if isinstance(steps, list) else []
    for idx, step in enumerate(steps_list):
        eid = step.get("element_id") if isinstance(step, dict) else None
        if isinstance(eid, str) and eid in bad:
            in_bin = eid in states
            name = states[eid][1] if in_bin else eid
            issues.append({"index": idx, "code": "unknown_element",
                           "message": ("元素「" + name + "」在回收站里：先恢复它，或在这一步改用别的元素"
                                       if in_bin else
                                       "element_id " + eid + " 在本项目里不存在（可能是别的项目的元素，"
                                       "或已被彻底删除）：这一步跑起来会找不到定位目标")})
    return issues, len(missing) + len(recycled)


async def _check_elements(db, project_id: str, steps: Any) -> None:
    """引用门：每个 element_id 必须存在、属于本项目、未回收。否则 422 unknown_element。

    跨项目的 id 与不存在的 id **同一个码同一句文案**（与 404 不泄露存在性同尺）：
    区分它们等于向别的项目的探测者确认「这个 id 在别处存在」。
    已回收单独给一句——「元素在回收站里，恢复它或改用别的」比「不存在」有用得多，
    而且它是真实存在的状态（元素回收时用例还留着引用；删元素那条路已被 R106 拦住，
    但先删用例引用再回收的路径仍然能把用例留成悬空引用）。
    """
    issues, bad = _unknown_element_issues(steps, await _element_states(db, project_id, _element_ids(steps)))
    if not bad:
        return
    raise ApiError("unknown_element",
                   "有 " + str(bad) + " 个元素引用指向不到的元素：先在元素库处理，"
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
        tags=c.tags,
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
               variables=payload.variables, suite_id=payload.suite_id,
               tags=list(payload.tags) if payload.tags is not None else None)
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
    # 0134：标签（tags_set=True + null = 清空为 NULL，与 [] 两态可分辨；
    # 传了非空数组即使没带声明位也按覆盖处理，与 MS 的 tags 整体替换语义一致）。
    if payload.tags_set:
        c.tags = list(payload.tags) if payload.tags is not None else None
    elif payload.tags is not None:
        c.tags = list(payload.tags)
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
    perm="ui:case:update", effect="write", name="ui_case_batch_update",
    description="批量编辑 UI 用例的列表级字段（缺口 P2「UI 批量编辑」）：优先级/启用/套件/环境。"
                "全有或全无：任一 id 不在本项目正常集合 → 404 整批不动；至少传一个字段。"
                "不含 steps/variables（画布级）也不含 module（移动有 batch-move 专口）。",
    http={"method": "POST", "path": "/ui-cases/batch-update", "tags": ["ui"]},
    tool=False,
    resident=False,
)
async def ui_case_batch_update(payload: schemas.UiCaseBatchUpdateIn, ctx) -> schemas.UiCaseBatchUpdateOut:
    """批量编辑列表级字段（缺口 P2「UI 批量编辑」）。

    纪律与 batch-delete/batch-restore 对齐：全有或全无、可见性逐条把关、重复 id 去重保序。
    字段子集只放列表上能批量改的轴；画布级（steps/variables）与模块移动（batch-move）不进这里。
    至少传一个字段——空批量更新是无效请求，422 说清而不是静默 no-op。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:update")
    assert ctx.db is not None
    if (payload.priority is None and payload.enabled is None and not payload.suite_set
            and not payload.env_set):
        raise ApiError("validation_failed", "至少要改一个字段（优先级/启用/套件/环境）", 422)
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
    # 套件/环境落点先验存在与项目归属（与单条 PATCH 同口径），任一坏 → 整批不动。
    if payload.suite_set and payload.suite_id is not None:
        await _ui_suite(ctx.db, payload.project_id, payload.suite_id)
    if payload.env_set and payload.env_id is not None:
        # 环境不在保存期校验内容（同单条：跑的时候才解析），只验声明位语义。
        pass
    for r in rows:
        if payload.priority is not None:
            r.priority = payload.priority
        if payload.enabled is not None:
            r.enabled = 1 if payload.enabled else 0
        if payload.suite_set:
            r.suite_id = payload.suite_id
        if payload.env_set:
            r.env_id = payload.env_id
        r.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.UiCaseBatchUpdateOut(updated=len(rows))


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


# ══════════════════════════════════ D678：UI 用例复制 ══════════════════════════════════════
# ui_case.name 的列宽（models.UiCase.name = String(200)，按列名对不按行号对：行号会漂）。
# 截断只能按它来：拼出 201 字的名字不报错而是被 MySQL 静默截断（非严格口径下），
# 副本名会丢后缀——后缀是「为什么这条改了名」的唯一证据，丢了它那条副本就自称是原件。
_MAX_NAME = 200
_COPY_SUFFIX = " - 副本"


def _suffixed(base: str, suffix: str) -> str:
    """截断 base 再拼后缀，结果不超列宽。后缀不能被截掉（理由见 `_MAX_NAME`）。"""
    return base[: _MAX_NAME - len(suffix)] + suffix


async def _clone_case(db, project_id: str, src: UiCase, *, name: str,
                      module_id: str | None, suite_id: str | None,
                      owner_id: str) -> UiCase:
    """源用例 → 一条**未提交**的副本（单条复制、批量复制、导入三条路共用同一份「随抄清单」）。

    随抄的是这条用例**自己的内容与归属**：命令序列（深拷贝）、优先级、启用位、环境、
    可见性、浏览器/性能模式/场景变量、套件。
    不随抄的是**源那一行的历史与身份**：`last_run_at` / `last_run_status`（抄过去等于宣称
    这条副本跑过一次并给出了结论，而 §11.5.4 的「最近结果」列就是照这两列画的）、
    `owner_id`（谁复制谁负责，同新建默认责任人）、`sort`（0 = 排到手序列末尾，
    见 shared/reorder.sort_key）。
    命令序列**重过两道保存门**：复制是创建路径，创建路径不许绕过 `ui_case_create` 的门——
    否则「存不进来的东西」有一条存得进来的侧门，源行里那些悬空元素引用会借复制繁殖。
    """
    steps = copy.deepcopy(src.steps) if isinstance(src.steps, list) else []
    count = await _gate(db, project_id, steps)
    c = UiCase(project_id=project_id, module_id=module_id, name=name,
               priority=src.priority, enabled=src.enabled, steps=steps,
               env_id=src.env_id, owner_id=owner_id, project_public=src.project_public,
               step_count=count, updated_by=owner_id, browser=src.browser,
               performance_mode=src.performance_mode,
               variables=copy.deepcopy(src.variables) if isinstance(src.variables, dict) else src.variables,
               suite_id=suite_id, sort=0,
               tags=copy.deepcopy(src.tags) if isinstance(src.tags, list) else src.tags)
    db.add(c)
    # flush 而不是等 commit：副本 id 是 Python 侧默认值（app/core/db.new_id），不 flush
    # 就拿不到 id，批量回执的 case_ids 会是 None 列表。
    await db.flush()
    return c


@service(
    perm="ui:case:create", effect="write", name="ui_case_copy",
    description="D678：复制单条 UI 用例（命令序列整条带走；可指定新名称与目标模块；"
                "默认名「源名 - 副本」；副本不带走源的执行结果与责任人）",
    http={"method": "POST", "path": "/ui-cases/{case_id}/copy", "tags": ["ui"], "status": 201},
    tool=False,
)
async def ui_case_copy(payload: schemas.UiCaseCopyIn, ctx) -> schemas.UiCaseOut:
    """D678 单条复制。三道创建侧门 + 重名/回收判定，顺序与判据照 D670 `api_definition_copy`。

    两道门今天对 UI 的实际作用，如实写在这里（别把注释写成比它做到的更大）：
    - `ensure_project_writable` 是**真门**：归档项目点复制会 403 `project_archived`。
    - `quota_gate(kind="ui", module="ui")`：`module="ui"` 是真档位（QUOTA_MODULES 含 ui），
      硬拦截模式下「UI 测试已停用」的空间里复制 409 `module_disabled`；`kind="ui"` 今天
      不在 QUOTA_KEYS 里（iam/quota_services 的词表常量），check_quota 对词表外的 kind
      明确放行（同文件里 `if kind not in QUOTA_KEYS` 那一支，注释写的理由是「不阻断未知
      键」），所以数量那一格今天不改行为。这一行是给业主补上 ui 那一格时接好的线：
      本模块四个创建入口（create / copy / batch-copy / import-commit）都各带一行，
      补词表那天全线自动生效，不用回头找漏了哪几处。
    漏掉这两道的后果很具体：复制在界面上就是比新建少填三个框的那条路。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:create")
    assert ctx.db is not None
    await ensure_project_writable(ctx, payload.project_id)
    await quota_gate(ctx, payload.project_id, kind="ui", module="ui")
    src = await _case(ctx.db, payload.project_id, payload.case_id)
    assert_row_visible(src, ctx, what="UI 用例不存在")
    # 回收站里的用例复制不出来（同 D670）：从回收站复制 = 用复制绕过恢复，
    # 而 ui_case_restore 那条路有「名字已被占用」检查，绕过它就是再造一份墓碑冲突。
    if src.status != "normal":
        raise ApiError("not_found", "UI 用例不存在（在回收站）", 404, {"case_id": src.id})
    name = (payload.name or src.name + _COPY_SUFFIX).strip()
    if not name:
        raise ApiError("validation_failed", "副本名称不能为空白", 422, {"name": payload.name})
    # 目标模块**先验存在再验名字**（D670 / resource_pool_create 的同一顺序口径：两道都该撞时
    # 先答「这个地方能不能长」，别让 409 把人支去改一个改了也没用的名字）。
    # 三态见 schemas.UiCaseCopyIn：不声明=跟随源；声明+id=落到该模块（验存在）；
    # 声明+null=落未分类（None 就是它的落点，无存在性可验）。
    if payload.module_set:
        module_id = payload.module_id
        if module_id is not None:
            await _ui_module(ctx.db, payload.project_id, module_id)
    else:
        module_id = src.module_id
    await _name_dup(ctx.db, payload.project_id, name)
    c = await _clone_case(ctx.db, payload.project_id, src, name=name,
                          module_id=module_id, suite_id=src.suite_id, owner_id=ctx.user_id)
    await ctx.db.commit()
    return _case_out(c, issues=[])


@service(
    perm="ui:case:create", effect="write", name="ui_case_batch_copy",
    description="D678：批量复制 UI 用例（命令序列整条带走；重复 id 去重保序；"
                "只复制正常态：任一不存在/已回收/跨项目 → 404 且整批一条不写；"
                "未指定名字时撞名自动加数字后缀，不整批失败）",
    http={"method": "POST", "path": "/ui-cases/batch-copy", "tags": ["ui"], "status": 201},
    tool=False,
    resident=False,
)
async def ui_case_batch_copy(payload: schemas.UiCaseBatchCopyIn,
                             ctx) -> schemas.UiCaseBatchCopyOut:
    """D678 批量复制。逐条口径照 `functional_case_batch_copy`（D233）+ `scenario_batch_copy`（D257）。

    与单条复制的两点分歧，都是批量这个形状逼出来的（判据抄 D257）：
    - **撞名不 409，自动找下一个可用后缀**：勾 20 条里有一条撞名就整批失败不可接受，
      而「副本」这个名字本来就是机器起的；回包带最终名清单，前端才说得出「建出了什么」。
      例外是用户**显式给了 name**：那时这个名字是他打的，自动加后缀等于改口，
      所以只允许勾一条，且撞名照样 409。
    - **重复 id 去重保序而不是 422**：与本页 batch-move/batch-delete 的 422 相反，
      因为那两个动作重复一次不改变结果（移动两次还是移动），而复制重复一次会多出
      一条资产——去重才是「他勾的是这一条」的正确解释（同 functional_case_batch_copy）。
    全有或全无：任一 id 不在「本项目的正常且对你可见」集合（不存在/已回收/跨项目/别人的私有
    同码同文案，既不泄露别项目用例的存在性、也不泄露别人私有资产的存在性）→ 404 整批一条不写；
    验与写在同一事务，抛错时未 commit 的改动由 get_db 的 async with 一律作废。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:create")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.case_ids))
    if payload.name is not None and len(uniq) > 1:
        raise ApiError("validation_failed",
                       "name 只在勾选一条用例时可用：批量复制共用一个名字必然重名，"
                       "请逐条复制或不传 name 用默认后缀",
                       422, {"name": payload.name, "case_ids": payload.case_ids})
    rows = (await ctx.db.execute(select(UiCase).where(
        UiCase.project_id == payload.project_id,
        # 可见性围栏**进 WHERE**，而不是取回来再逐行 `assert_row_visible`：行级校验只回
        # 码与文案、不带 details，那会让回执的形状取决于「为什么被拒」——勾到别人的私有
        # 用例时前端读不到 `details.case_ids`，而这条门存在的全部意义就是点名是哪几条。
        # 摆进谓词后，不存在 / 已回收 / 跨项目 / 不可见四条腿共用同一个 404 + 同一份
        # 点名清单 + 同一句文案（既不向别的项目、也不向别人的私有资产确认存在性）。
        visible_clause(UiCase, ctx),
        UiCase.id.in_(uniq),
    ).order_by(UiCase.id))).scalars().all()
    found = {r.id: r for r in rows}
    missing = [i for i in uniq if i not in found or found[i].status != "normal"]
    if missing:
        raise ApiError("not_found", "用例不存在", 404, {"case_ids": missing})
    if payload.module_set and payload.module_id is not None:
        await _ui_module(ctx.db, payload.project_id, payload.module_id)
    # 归档门 + 配额门（G10 / G25）。位置在逐条校验之后、落新行之前，照 api_import_commit：
    # `adding` 要写这一批真会新增几条，写死 1 等于门形同虚设（上限 5 的空间一次复制 300 条
    # 照样过）。放在可见性判定之后，是因为「你勾的那条根本不存在」比「这个项目不让长」
    # 更接近用户能自己动手解决的事。
    await ensure_project_writable(ctx, payload.project_id)
    await quota_gate(ctx, payload.project_id, kind="ui", module="ui", adding=len(rows))
    # 撞名集合一次取全（含回收站墓碑：uq_ui_case_project_name 不认 status，墓碑照样占位）
    taken = set((await ctx.db.execute(select(UiCase.name).where(
        UiCase.project_id == payload.project_id))).scalars().all())
    if payload.name is not None:
        name = payload.name.strip()
        if not name:
            raise ApiError("validation_failed", "副本名称不能为空白", 422, {"name": payload.name})
        if name in taken:
            raise ApiError("conflict", "UI 用例名已存在（回收站里的同名行同样占位）", 409,
                           {"name": name, "name_exists": True})
    else:
        name = None
    created: list[str] = []
    for cid in uniq:
        src = found[cid]
        final = name if name is not None else src.name + _COPY_SUFFIX
        if name is None:
            base, i = final, 2
            while final in taken:
                final, i = _suffixed(base, " " + str(i)), i + 1
            taken.add(final)
        c = await _clone_case(ctx.db, payload.project_id, src, name=final,
                              module_id=payload.module_id if payload.module_set else src.module_id,
                              suite_id=src.suite_id, owner_id=ctx.user_id)
        created.append(c.id)
    await ctx.db.commit()
    return schemas.UiCaseBatchCopyOut(copied=len(created), case_ids=created)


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
    description="UI 用例列表「定时」批量投影（schedule_task 计数；subject_type 白名单已含 "
                "ui_case，按表名反射直读 schedule_task，有定时即出数、无则 0）",
    http={"method": "POST", "path": "/ui-cases/schedule-batch", "tags": ["ui"], "status": 200},
)
async def ui_case_schedule_batch(
    payload: schemas.UiCaseScheduleIn, ctx,
) -> schemas.UiCaseScheduleOut:
    """跨域只读投影走表名反射（_SCHEDULE_TASK，api_test._RUN_RECORD 同款纪律）。

    schedule_task 的 subject_type 白名单（schedule/service.py 的 SUBJECT_TYPES）已含 ui_case，
    所以这个口按 subject_type=="ui_case" 直读 schedule_task 计数：有定时任务即出数、没有则 0。
    做成批量投影而不是冗余列，正是为了白名单放开那天零改动开始出数（冗余列则要补回写触发器
    + 回填）——那一天已经到了，这里只是把过期的「恒 0」说明改成如实口径。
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


# ══════════════════════════════════ D679：UI 用例导出 / 导入 ══════════════════════════════════════
# 三段，各回答一个独立的问题：
#   ui_case_export         — 这些东西**长什么样**（只读快照）
#   ui_case_import_preview — 这份文件灌进来**会变成什么**（只读判定）
#   ui_case_import_commit  — 真落库（唯一写点，整批一事务）
# 形状照 `api_test/import_services.py` 的两段式（`api_import_preview` 是 effect="read"、
# `api_import_commit` 是 effect="write"），**不是一步导入**：导入是往项目里灌一批看不见的
# 新资产，一步做完等于用户在没看到清单的情况下改了数据。
# 与 api_test 那两处的一处改进：预览与提交吃同一个 `UiCaseImportIn` 模型并共用
# `_ui_import_plan`。api_test 的 preview 与 commit 是两份相似但独立的判定，那正是
# 「预览说 3 条新增、提交落出 5 条」这类漂移的温床；让两段跑同一段代码，漂移在结构上不可能。
_IMPORT_SUFFIX = " (导入)"
# 后缀字面量要说进 notes 给人看，但「 (导入)」带前导空格读起来像半句话，notes 里用去空格的形态。
_IMPORT_SUFFIX_LABEL = _IMPORT_SUFFIX.strip()


def _ui_case_entry(c: UiCase) -> dict[str, Any]:
    """一条用例 → 只读快照。字段全是 ui_case 上真实存在的列（名与 UiCaseCreateIn 对齐）；
    多出的 `case_id` / `validation` / `element_ids` 是溯源与可核对性，不是第二套配置。"""
    steps = copy.deepcopy(c.steps) if isinstance(c.steps, list) else []
    return {
        "case_id": c.id,
        "name": c.name,
        "priority": c.priority,
        "enabled": bool(c.enabled),
        "steps": steps,
        "step_count": c.step_count,
        "module_id": c.module_id,
        "suite_id": c.suite_id,
        "env_id": c.env_id,
        "project_public": c.project_public,
        "browser": c.browser,
        "performance_mode": bool(c.performance_mode),
        "variables": copy.deepcopy(c.variables) if isinstance(c.variables, dict) else c.variables,
        "tags": copy.deepcopy(c.tags) if isinstance(c.tags, list) else c.tags,
        # 保存期同一口径的 validate（空 = 命令序列合法）。老用例可能带历史坏命令，
        # ui_case_get 用同一个函数暴露 live issues，导出保持一致；导入侧不信任它、重算。
        "validation": _issues_for(steps),
        # 元素引用是原样 id 指针（scenario_export 的 refs 同一取舍：不跨域解析、不代查名字）。
        # 不内嵌定位器：元素是另一张表的资产，抄一份进文件就有第二份真相，
        # 元素改了定位器之后这份文件说的是旧话。
        "element_ids": _element_ids(steps),
    }


@service(
    perm="ui:case:read", effect="read", name="ui_case_export",
    description="D679：导出 UI 用例（勾选/全量 → 快照 JSON；steps 逐字 + 保存期同口径校验判定"
                "+ 元素 id 原样指针；读类动作，函数体零写库零外呼；D679 起可用 "
                "/ui-case-import-preview → /ui-case-import-commit 回灌成新用例）",
    http={"method": "POST", "path": "/ui-case-export", "tags": ["ui"], "status": 200},
    tool=False,
)
async def ui_case_export(payload: schemas.UiCaseExportIn,
                         ctx) -> schemas.UiCaseExportOut:
    """围栏三件套逐字照 `scenario_export`（它自己照 `api_export`）。

    围栏 = project_id + visible_clause + 非回收：别人私有的用例在这一步就被 SQL 挡掉，
    泄不进 rows，也就泄不进一份被带出平台的文件。
    为什么 perm 以 `:read` 结尾却走 POST：GET 把 list 字段投影成 query 参数会永远 422
    （本文件 ui_case_references 的 docstring 记着这条实测坑），而导出要能装下一批勾选 id。
    函数体只有一次 select，无 add/flush/commit/外呼——它是真的只读。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:read")
    assert ctx.db is not None
    stmt = select(UiCase).where(UiCase.project_id == payload.project_id,
                                visible_clause(UiCase, ctx),
                                UiCase.status != "recycled")
    if payload.case_ids is not None:
        if len(set(payload.case_ids)) != len(payload.case_ids):
            raise ApiError("validation_failed", "case_ids 含重复 id", 422)
        stmt = stmt.where(UiCase.id.in_(payload.case_ids))
    rows = (await ctx.db.execute(stmt.order_by(UiCase.id))).scalars().all()
    if payload.case_ids is not None:
        # 整批 404 fail-fast，不是「跳过 + 报告」：勾了 3 条只回来 2 条还回 200，
        # 会把半份备份当成全份带走（api_export / scenario_export 的同一裁定）。
        missing = sorted(set(payload.case_ids) - {r.id for r in rows})
        if missing:
            raise ApiError("not_found", "用例不存在、已回收或不可见：" + ", ".join(missing), 404,
                           {"case_ids": missing})
    entries = [_ui_case_entry(r) for r in rows]
    notes: list[str] = []
    for e in entries:
        if e["validation"]:
            notes.append("「" + e["name"] + "」的命令序列有 " + str(len(e["validation"]))
                         + " 个校验问题（明细见该条 validation），照常导出（如实报）")
        if e["element_ids"]:
            notes.append("「" + e["name"] + "」引用 " + str(len(e["element_ids"]))
                         + " 个元素（明细见该条 element_ids）：文件里只有 id 指针，"
                           "不含定位器——导入到别的项目时这些引用会对不到元素（如实报）")
    if entries:
        notes.append("本导出是用例快照：可在 UI 用例列表用「导入」回灌成本项目的新用例"
                     "（id 会重新生成，旧场景/计划的关联不会指到新行；module/suite/env 在目标"
                     "项目不存在时清空；元素引用是 id 指针，到别的项目对不到时只告警不拒导入，"
                     "这些用例导入后需先补建元素才跑得起来）")
    return schemas.UiCaseExportOut(cases=entries, exported=len(entries), notes=notes)


async def _import_plan(ctx, payload: schemas.UiCaseImportIn) -> dict[str, Any]:
    """预览与提交**共用**的判定段：纯读，零 add/flush/commit。

    返回的键集合恒定（早退分支也不例外）——两段各读自己那几把，少一个键就是提交侧 KeyError。

    判定分四类，但只有前两类是**错误**（进 `items[i].issues` 并让提交整批拒绝）：
    ① 命令序列不合法（协议门 `_issues_for`，不信任文件里那份 validation，重算）；
    ② 场景变量不合法（写侧门 `_check_variables`，与 ui_case_create 同一函数）。
    后两类是**会被改写的输入**或**本项目的资产缺口**，只点名不阻断：
    ③ 元素引用指不到（`_unknown_element_issues`）→ 进 `warnings`，见下；
    ④ 归属指针（模块/套件/环境）在本项目不存在 → `*_cleared`，提交时清空并点名。

    ③ 为什么不阻断导入（与新建用例的口径**刻意不同**，必须说清否则读起来像漏了一道门）：
    新建用例时元素对不到就 422，那是「你自己在本项目里指了一个不存在的东西」，
    当场可解（去元素库建它）。导入的常见场景是**跨项目搬**，steps 里的 element_id 是
    **源项目**的元素 id，在目标项目天然对不到——把它判成文件坏了，等于「UI 用例永远无法
    跨项目导入」，而这不是这份文件的错。所以：文件自身的错硬拦，平台本地的资产缺口软报
    （预览说清「这些用例导入后执行会失败，先补元素或改用别的元素」，
    并且这些用例照常过 `_ui_case_entry` 的 validation 展示，用户看得见是哪一步）。
    """
    assert ctx.db is not None
    # ③ 的前半：一次 IN 查完**整批**的元素状态。逐条查是 N+1（一次导入最多 200 条用例），
    # 而这里必须与保存期同一条判定，所以拆出 `_element_states` + 纯判定两段。
    all_ids = sorted({x for e in payload.cases for x in _element_ids(e.steps)})
    states = await _element_states(ctx.db, payload.project_id, all_ids)
    # 项目私有 id 的归属集合（整表取 id，不逐条查：这几张表在项目内的行数本来就该整表扫，
    # 与 _scan_element_refs 同一取舍）。模块只认**未回收**：挂进回收站模块的用例在树侧栏
    # 筛不出来，导入时清成未分类是当场能看见的事实，比留一个树画不出来的指针诚实。
    module_ids = set((await ctx.db.execute(select(UiModule.id).where(
        UiModule.project_id == payload.project_id,
        UiModule.status == "normal"))).scalars().all())
    suite_ids = set((await ctx.db.execute(select(UiSuite.id).where(
        UiSuite.project_id == payload.project_id))).scalars().all())
    env_ids = set((await ctx.db.execute(select(_ENVIRONMENT.c.id).where(
        _ENVIRONMENT.c.project_id == payload.project_id))).scalars().all())
    # 整批落点（可选）：换了落点**再**进存在性判定——所以一个不存在的落点会被如实清成
    # 未分类并点名，而不是落一个悬空指针。
    #
    # 为什么判据是「声明位 **或** 给了 id」，而不是像 `UiCaseCopyIn` 那样只判声明位：
    # `module_id=null` 在本入参里**已经**是默认档「不发这个键 = 按文件里写的落」，于是
    # 「落到未分类」原先无形状可发 —— 导入弹窗的模块下拉确实摆了「未分类」，那一档发出去的
    # null 被 `is not None` 读成「没选」，用例照样落在文件里写的模块：界面选了未分类、库里
    # 不是（假门）。这里**保留**裸 `module_id` 的既有含义，只用声明位**新增**第三档，
    # 而不是把含义整体搬到声明位上 —— 后者会让「直连 API、只发 module_id 不声明」的老调用方
    # 静默丢掉落点，而那正是本条在修的那类病（静默 ≠ 报错）。测试 ⑧ 钉老含义、⑧b 钉新档。
    # 四档因此是：不发（按文件里写的落） / 裸 id（整批落到该处，老含义） /
    # 声明位 + 真 id（同上） / 声明位 + null（整批落到未分类、未编组）。
    mod_override = payload.module_set or payload.module_id is not None
    suite_override = payload.suite_set or payload.suite_id is not None
    rows_in = list(payload.cases)
    if mod_override or suite_override:
        rows_in = [e.model_copy(update={
            "module_id": payload.module_id if mod_override else e.module_id,
            "suite_id": payload.suite_id if suite_override else e.suite_id,
        }) for e in rows_in]
    # 撞名集合含回收站墓碑：uq_ui_case_project_name 不含 status，墓碑照样占位。
    existing = (await ctx.db.execute(select(UiCase.name, UiCase.status).where(
        UiCase.project_id == payload.project_id))).all()
    existing_status = dict(existing)
    taken = set(existing_status)
    items: list[schemas.UiCaseImportPreviewItem] = []
    batch_names: set[str] = set()
    unknown_all: set[str] = set()
    for i, e in enumerate(rows_in):
        issues = _issues_for(e.steps)
        if e.variables is not None:
            # 变量门与创建路径同一个函数；它抛 ApiError，这里把 details.issues 取回来
            # 并入本条，不重抄判定逻辑（一份词法在 shared/vars）。
            try:
                _check_variables(e.variables)
            except ApiError as exc:
                issues = issues + list((exc.details or {}).get("issues") or [])
        # 元素引用 = 软告警（口径见函数 docstring 的 ③）：同一个 unknown_element code，
        # 让前端逐行标红可以复用编辑器那一套渲染。
        element_issues, _bad = _unknown_element_issues(e.steps, states)
        unknown = {x for x in _element_ids(e.steps) if x not in states}
        unknown_all |= unknown
        # 撞名 → 最终名。**自动改名而不是整批失败**（此处与 api_import_commit 分道，
        # 与 scenario_import 同路）：导入文件的常见来源就是「把同一份文件再灌一次」，
        # 重名是这条路的常态；让它每次整批失败等于逼人手改文件名，而「(导入)」后缀是
        # 机器替你做的、读得懂也删得掉的改名，并且在回包里逐条点名（不是静默改名）。
        final = e.name
        if final in taken or final in batch_names:
            # 第 1 次让位用不带数字的「 (导入)」，之后依次「 (导入) 2」「 (导入) 3」……
            # 编号从 2 起是给「副本、副本 2」这一族口径对齐（见 ui_case_batch_copy 的
            # 「X - 副本」→「X - 副本 2」）：第一份就是「那份导入的」，只有再撞上才需要序号。
            # 计数器**必须另起名字**：`i` 是本条在文件里的行号，要原样进 `items[].index`
            # （前端逐行标红、提交侧 422 的 details.items[].index 都读它），
            # 早先这里复用了 `i`，于是一撞名行号就被后缀序号顶掉（改名的那条报成第 2 行）。
            n = 1
            while final in taken or final in batch_names:
                final = _suffixed(e.name, _IMPORT_SUFFIX
                                  if n == 1 else _IMPORT_SUFFIX + " " + str(n))
                n += 1
        batch_names.add(final)
        items.append(schemas.UiCaseImportPreviewItem(
            index=i, name=e.name, target_name=final,
            exists=e.name in existing_status,
            exists_recycled=existing_status.get(e.name) == STATUS_RECYCLED,
            invalid=bool(issues), issues=issues,
            warnings=element_issues,
            module_cleared=e.module_id is not None and e.module_id not in module_ids,
            suite_cleared=e.suite_id is not None and e.suite_id not in suite_ids,
            env_cleared=e.env_id is not None and e.env_id not in env_ids,
            unknown_element_ids=sorted(unknown),
        ))
    return {
        "items": items, "rows_in": rows_in,
        "invalid": [{"index": it.index, "name": it.name, "issues": it.issues}
                    for it in items if it.invalid],
        "new_count": sum(1 for it in items if not it.exists),
        "conflict_count": sum(1 for it in items if it.exists),
        "unknown_total": sorted(unknown_all),
    }


def _import_reject(plan: dict[str, Any]) -> ApiError:
    """把 plan 里的事实翻成提交侧的 422（**整批一条不写**的唯一实现）。

    拦的只有 `plan["invalid"]`，也就是**文件自身**的错（命令序列 + 场景变量）：与保存期两道门
    同一个口径——`ui_case_create` 存不进来的东西，导入也不许存进来，否则「这条用例存不进来」
    会多出一条侧门，坏数据借繁殖（模块 docstring 的 R48 判断：把这类问题的成本搬到编辑期，
    而不是搬到执行期）。**元素引用对不到不在这里**（`_import_plan` 的 ③：那是目标项目的资产
    缺口，不是文件的错，硬拦等于 UI 用例永远搬不动），它走 `items[].warnings` + 预览 notes。
    """
    bad = plan["invalid"]
    return ApiError("validation_error",
                    "导入取消：" + str(len(bad)) + " 条用例未通过校验，未写入任何一条"
                    "（导入与新建走同一道门：这些用例现在也存不进来）",
                    422, {"items": bad[:50]})


@service(
    perm="ui:case:create", effect="read", name="ui_case_import_preview",
    description="D679：导入向导第一步（只读）——把本平台导出的 JSON 摊开逐条判定："
                "会不会改名、模块/套件/环境会不会被清空、命令序列与变量合不合法、"
                "元素引用对不对得到；函数体零写库（POST 只承载文件），故 effect=read",
    http={"method": "POST", "path": "/ui-case-import-preview", "tags": ["ui"], "status": 200},
    tool=False, resident=False,
)
async def ui_case_import_preview(payload: schemas.UiCaseImportIn,
                                 ctx) -> schemas.UiCaseImportPreviewOut:
    """预览不抛 422：**不合法也是要在点「导入」之前读到的事实**。

    把不合法做成 422 等于让人换个方式再猜，而预览存在的全部理由就是替人把后果摊开。
    同一份事实在提交那一步才变成 422 + 整批不写（`_import_reject`）。
    权限走 `ui:case:create` 而不是 `:read`（G01 口径）：吃一个导入文件本身就是「打算建东西」
    的动作，位与提交那一步同尺才不会「能预览但不能导入」；也因此它不进 D110 的
    「:read 位 + 写形状」名单——它压根不是 :read 位。
    不接归档门/配额门：预览不落新行，问了就是把一道只读浏览挡在 403 后面。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:create")
    plan = await _import_plan(ctx, payload)
    items = plan["items"]
    notes: list[str] = []
    if plan["invalid"]:
        notes.append("有 " + str(len(plan["invalid"])) + " 条未通过校验：提交会整批拒绝、"
                     "一条都不写（明细见 items[].issues）。它们今天也过不了新建用例的门")
    if plan["conflict_count"]:
        notes.append(str(plan["conflict_count"]) + " 条与项目内现有用例同名（回收站里的同名行"
                     "同样占位），提交时自动加「" + _IMPORT_SUFFIX_LABEL + "」后缀改名，"
                     "不覆盖、不合并（明细见 items[].target_name）")
    cleared = [it for it in items if it.module_cleared or it.suite_cleared or it.env_cleared]
    if cleared:
        notes.append(str(len(cleared)) + " 条引用的模块/套件/环境在本项目不存在，提交时会被清空"
                     "（模块落未分类、套件落未编组、环境清空；明细见 items[].module_cleared 等）")
    if plan["unknown_total"]:
        # 软告警，不是拒绝（口径见 _import_plan 的 ③）：element_id 是源项目的资产指针，
        # 跨项目导入时天然对不到；拒掉等于 UI 用例永远搬不动，而那不是这份文件的错。
        # 但它必须在点导入之前说出口：这些用例导进来后执行会失败（R48 的判断是把成本
        # 搬到编辑期，这里的编辑期就是这一刻）。
        notes.append("命令序列里引用了 " + str(len(plan["unknown_total"]))
                     + " 个本项目不存在或已回收的元素：导入**不改写** steps，这些用例会带着"
                       "悬空引用落库、执行时跑不起来（先在本项目补建这些元素，或导入后编辑用例）。"
                       "明细见 items[].warnings")
    notes.append("导入总会生成新的用例 id：这是新增资产，不是恢复旧 id 的备份")
    return schemas.UiCaseImportPreviewOut(new_count=plan["new_count"],
                                          conflict_count=plan["conflict_count"],
                                          invalid_count=len(plan["invalid"]),
                                          items=items, notes=notes)


@service(
    perm="ui:case:create", effect="write", name="ui_case_import_commit",
    description="D679：导入向导第二步——整批一事务落库（任一条未通过校验 = 422 且一条不写）；"
                "撞名自动加后缀、模块/套件/环境不在本项目则清空，回包逐项点名",
    http={"method": "POST", "path": "/ui-case-import-commit", "tags": ["ui"], "status": 201},
    tool=False, resident=False,
)
async def ui_case_import_commit(payload: schemas.UiCaseImportIn,
                                ctx) -> schemas.UiCaseImportCommitOut:
    """写点只有这一个，且只有一次 commit。

    与预览共用 `_import_plan`：「预览说会改名的那几条，提交真的改了名」不是巧合，
    是同一段判定在同一请求里各跑一次（两次请求之间项目内容可能变了，所以提交不缓存预览结论、
    重新算一遍——预览是**建议**，提交才是**事实**）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:case:create")
    assert ctx.db is not None
    plan = await _import_plan(ctx, payload)
    if plan["invalid"]:
        raise _import_reject(plan)
    # 归档门 + 配额门（G10 / G25）。位置在逐条校验之后、落新行之前，照 api_import_commit：
    # `adding` 要写这一批真会新增几条（写死 1 = 上限 5 的空间一次导 200 条照样过），
    # 而校验在前是不把人支去找配额——真正拦住他的是他自己文件里那一条坏命令。
    await ensure_project_writable(ctx, payload.project_id)
    await quota_gate(ctx, payload.project_id, kind="ui", module="ui", adding=len(plan["rows_in"]))
    created: list[UiCase] = []
    renamed: list[dict[str, str]] = []
    cleared_modules: list[str] = []
    cleared_suites: list[str] = []
    cleared_envs: list[str] = []
    for it, e in zip(plan["items"], plan["rows_in"], strict=True):
        if it.module_cleared:
            cleared_modules.append(it.target_name)
        if it.suite_cleared:
            cleared_suites.append(it.target_name)
        if it.env_cleared:
            cleared_envs.append(it.target_name)
        if it.target_name != e.name:
            renamed.append({"from": e.name, "to": it.target_name})
        steps = copy.deepcopy(e.steps) if isinstance(e.steps, list) else []
        c = UiCase(project_id=payload.project_id,
                   module_id=None if it.module_cleared else e.module_id,
                   name=it.target_name, priority=e.priority,
                   enabled=1 if e.enabled else 0, steps=steps,
                   env_id=None if it.env_cleared else e.env_id,
                   owner_id=ctx.user_id, project_public=e.project_public,
                   # step_count 直接数 steps，不再跑一遍 `_gate`：两道门（协议 + 元素）
                   # 已在上面的 `_import_plan` 对同一份数据跑过（同请求、同事务），
                   # 再跑一遍是 200 次额外查询而不是多一道保障。`_gate` 的返回值就是
                   # len(steps)（见其函数体），这里取的是同一个数，不是另一套口径。
                   step_count=len(steps), updated_by=ctx.user_id, browser=e.browser,
                   performance_mode=e.performance_mode,
                   variables=copy.deepcopy(e.variables) if isinstance(e.variables, dict) else e.variables,
                   suite_id=None if it.suite_cleared else e.suite_id, sort=0,
                   tags=copy.deepcopy(e.tags) if isinstance(e.tags, list) else e.tags)
        ctx.db.add(c)
        created.append(c)
    await ctx.db.commit()  # 唯一的 commit 点：没走到这里 = 整批未落库
    notes: list[str] = []
    if renamed:
        notes.append(str(len(renamed)) + " 条与现有用例重名，已自动改名（明细见 renamed）")
    if cleared_modules:
        notes.append(str(len(cleared_modules)) + " 条引用的模块在本项目不存在，已落到未分类"
                     "（明细见 cleared_modules）")
    if cleared_suites:
        notes.append(str(len(cleared_suites)) + " 条引用的套件在本项目不存在，已落到未编组"
                     "（明细见 cleared_suites）")
    if cleared_envs:
        notes.append(str(len(cleared_envs)) + " 条引用的环境在本项目不存在，已清空"
                     "（明细见 cleared_envs）")
    if plan["unknown_total"]:
        # 落库侧也要说这句：直连 API 的调用方（含 Pilot）可以跳过预览直接提交，
        # 只在预览里报过的告警对它就是凭空消失的事实（软报不等于不报）。
        notes.append(str(len(plan["unknown_total"]))
                     + " 个元素引用在本项目不存在或已回收，steps 原样落库未改写："
                       "这些用例现在执行会失败，先在本项目补建同名元素或改用例")
    notes.append("导入生成了新的用例 id：这是新增资产，不是恢复旧 id 的备份")
    return schemas.UiCaseImportCommitOut(
        imported=len(created), case_ids=[c.id for c in created],
        names=[c.name for c in created], renamed=renamed,
        cleared_modules=cleared_modules, cleared_suites=cleared_suites,
        cleared_envs=cleared_envs, notes=notes)
