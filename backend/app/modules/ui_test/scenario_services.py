"""UI 场景 @service（0110 / 设计文档 §4.7，P0-6）：CRUD + 回收站，与 ui_case 同款两道保存门。

场景是什么、不是什么（models.UiScenario 的 docstring 是同一段判断，这里只补服务层口径）：

- 场景 = 「把多条步骤组合起来、带自己的环境与变量、跑一次出一份报告」，步骤仍是
  §7.2 扁平命令列表，不是画布 DAG——组合体现在「一个场景多步、可引用环境/变量」。
- 表上**没有** browser/performance_mode/suite_id/description/sort 列（0110 就没给），
  所以这里不发明这些轴：场景级浏览器选择、拖拽排序都不是 W1 的范围，缺什么界面上
  就缺什么（与 ui_suite 不给启停列是同一条纪律：编一个不落库的开关是假门）。
- version 是**场景内容版本号**（每次保存 +1），不是乐观锁令牌——R104「ui_case 无
  version」的决定钉在 test_ui_models.py，与本表无关；场景这里连乐观锁语义都不接，
  后写覆盖先写（与 ui_case_update 同档）。
- environment_json 一期**只落列不消费**：执行核今天读 run 级 env_id，环境映射的
  执行语义留给后续批次。落列不消费的列要在 Out 里如实回出来，不许悄悄吞掉。
- 删除/彻底删除接入了计划轴引用保护：ui_scenario 已进 PLAN_LINK_SUBJECT_TYPES，
  被未归档计划关联时回收与彻底删除都 409 referenced_by_plan（经 shared/plan_refs 桥问
  plan_case_refs，零横向 import）；没有其它表指回 ui_scenario（ui_case 的
  scenario_case_refs 是「场景步骤引用用例」的反方向），所以没有陪葬动作要摘。
- 执行入口（POST /ui-scenarios/{id}/run）**不住这个文件**：ui_scenario_run 在
  suite_services.py（G08 那批把「跑一个 UI 资产」的三个入口并排放：用例/套件/场景），
  本文件不重复登记，避免一个实体两处注册。

两道保存门与 case_services._gate 逐字同款（协议门 commands.validate_commands →
422 validation_error + details.issues；引用门 element_id 必须指向同项目未回收元素
→ 422 unknown_element）。直接 import case_services 的三个判定件而不是复制：同域
正向 import 是既有惯例（_user_names/_ui_module/_ui_suite 都在走），复制一份必然漂移。
"""
from __future__ import annotations

import copy
from typing import Any

from pydantic import BaseModel
from sqlalchemy import select

from app.core.errors import ApiError
from app.core.service import ensure_project_access, service
from app.modules.ui_test import schemas
from app.modules.ui_test.case_services import _check_elements, _check_variables, _issues_for
from app.modules.ui_test.element_services import _user_names
from app.modules.ui_test.models import STATUS_RECYCLED, UiScenario, UiScenarioVersion
from app.modules.ui_test.module_services import _ui_module
from app.shared.plan_refs import plan_blocked, plan_refs
from app.shared.project_gate import ensure_project_writable
from app.shared.quota_gate import quota_gate
from app.shared.visibility import assert_row_visible, visible_clause


async def _scenario(db, project_id: str, scenario_id: str) -> UiScenario:
    """按 (id, project) 取场景；跨项目与不存在同一个 404（不向探测者确认「别处存在」，
    与 case_services._case / suite_services._ui_suite 同尺）。"""
    s = (await db.execute(select(UiScenario).where(UiScenario.id == scenario_id,
                                                 UiScenario.project_id == project_id))).scalar_one_or_none()
    if s is None:
        raise ApiError("not_found", "UI 场景不存在", 404, {"scenario_id": scenario_id})
    return s


async def _name_dup(db, project_id: str, name: str, exclude: str | None = None) -> None:
    """同项目同名（含回收站墓碑）→ 409。

    uq_ui_scenario_project_name 是 (project_id, name) 全项目唯一、不含 status——回收站里
    的同名场景在数据库层面就挡着新名字，所以服务层必须把墓碑单独说一句话（「先恢复或
    彻底删除它」），否则用户撞上的是一句读不出所以然的唯一键错误（case_services._name_dup
    / suite_services._dup_check 同法）。"""
    stmt = select(UiScenario).where(UiScenario.project_id == project_id, UiScenario.name == name)
    if exclude:
        stmt = stmt.where(UiScenario.id != exclude)
    hit = (await db.execute(stmt)).scalars().first()
    if hit is None:
        return
    if hit.status == STATUS_RECYCLED:
        raise ApiError("conflict", "同名场景在回收站里占着名字：先恢复它，或者彻底删除它", 409,
                       {"name": name, "name_exists": True, "recycled": True})
    raise ApiError("conflict", "UI 场景名已存在", 409, {"name": name, "name_exists": True})


async def _gate(db, project_id: str, steps: Any) -> int:
    """两道保存门，返回 step_count（冗余列，列表不 N+1）。与 case_services._gate 同款：
    协议门在前（结构不对就别谈引用），引用门在后（元素指向不到的步骤跑起来必炸）。"""
    issues = _issues_for(steps)
    if issues:
        raise ApiError("validation_error",
                       "UI 场景校验未通过：共 " + str(len(issues)) + " 个命令问题", 422,
                       {"issues": issues})
    await _check_elements(db, project_id, steps)
    return len(steps) if isinstance(steps, list) else 0


def _scenario_out(s: UiScenario, issues: list[dict] | None = None,
                  updated_by_name: str | None = None) -> schemas.UiScenarioOut:
    """行 → 出参。issues 缺省 live 算（打开就看见问题，不必等保存 422）；列表侧传 []
    省掉逐行校验（与 case_services._case_out 同法）。"""
    return schemas.UiScenarioOut(
        id=s.id, project_id=s.project_id, module_id=s.module_id, name=s.name,
        priority=s.priority, enabled=bool(s.enabled), steps=list(s.steps or []),
        variables=s.variables, environment_json=s.environment_json, env_id=s.env_id,
        owner_id=s.owner_id, project_public=s.project_public, status=s.status,
        step_count=s.step_count, version=s.version,
        last_run_at=schemas.iso(s.last_run_at), last_run_status=s.last_run_status,
        updated_by=s.updated_by, updated_by_name=updated_by_name,
        created_at=schemas.iso(s.created_at), updated_at=schemas.iso(s.updated_at),
        issues=issues if issues is not None else _issues_for(s.steps),
        tags=s.tags,
    )


def _scenario_snapshot(s: UiScenario) -> dict[str, Any]:
    """版本快照：场景可编辑字段副本（与 UiScenarioUpdateIn 的可写字段同表）。"""
    return {
        "name": s.name,
        "priority": s.priority,
        "enabled": bool(s.enabled),
        "steps": copy.deepcopy(s.steps if isinstance(s.steps, list) else []),
        "variables": copy.deepcopy(s.variables) if isinstance(s.variables, dict) else s.variables,
        "environment_json": (copy.deepcopy(s.environment_json)
                             if isinstance(s.environment_json, dict) else s.environment_json),
        "env_id": s.env_id,
        "module_id": s.module_id,
        "project_public": s.project_public,
        "tags": copy.deepcopy(s.tags) if isinstance(s.tags, list) else s.tags,
    }


def _save_scenario_version(db, ctx, s: UiScenario, action: str) -> None:
    """落一份场景版本快照（0134）。调用方负责 flush（新建行拿到 id）与 commit。"""
    db.add(UiScenarioVersion(
        project_id=s.project_id, scenario_id=s.id, version_no=s.version,
        action=action, snapshot=_scenario_snapshot(s),
        created_by=ctx.user_id, created_by_name=ctx.user_name or ctx.user_id,
    ))


@service(
    perm="ui:scenario:read", effect="read", name="ui_scenario_list",
    description="列出项目下的 UI 场景（默认不含回收站；include_recycled=true 时 recycled 数组另给回收站行）；"
                "step_count 读冗余列不 N+1 数 steps；module_id/unfiled_only 筛模块轴",
    http={"method": "GET", "path": "/ui-scenarios", "tags": ["ui"]},
)
async def ui_scenario_list(payload: schemas.UiScenarioListIn, ctx) -> schemas.UiScenarioListOut:
    """一期整表拉取（无服务端分页）：场景是本地小表量级，与 ui_suite_list 同口径。

    为什么不上 cursor/current：那两套机制的排序契约是「ORDER BY 与游标谓词逐字同一条」，
    而 ui_scenario 表上**没有 sort 列**（0110 没给拖拽排序），排序键只能落在 (updated_at
    倒序, id) 这类可随写入漂移的列上——键集游标在这种排序上会跳行/重复。等真要分页时
    连排序键一起设计（先补 sort 列），而不是先分页再发现排序站不住。

    updated_by_name 是结果集之后一次 IN 小查询补人名（回收站「删除人」列读它，
    §11.4.18 同口径；查不到 → None，前端画「—」，不许拿 user id 冒充人名）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:read")
    assert ctx.db is not None
    stmt = select(UiScenario).where(UiScenario.project_id == payload.project_id,
                                    visible_clause(UiScenario, ctx))
    if payload.unfiled_only:
        stmt = stmt.where(UiScenario.module_id.is_(None))
    elif payload.module_id:
        stmt = stmt.where(UiScenario.module_id == payload.module_id)
    # 0134：多条件筛选（与模块轴并行 AND）。关键词只打 name（strip 后进 LIKE，空白=不筛）。
    if payload.keyword and payload.keyword.strip():
        from app.shared.filters import _like
        stmt = stmt.where(UiScenario.name.like(f"%{_like(payload.keyword.strip())}%", escape="\\"))
    if payload.priority:
        stmt = stmt.where(UiScenario.priority == payload.priority)
    if payload.enabled is not None:
        stmt = stmt.where(UiScenario.enabled == (1 if payload.enabled else 0))
    if payload.owner_id:
        stmt = stmt.where(UiScenario.owner_id == payload.owner_id)
    stmt = stmt.order_by(UiScenario.updated_at.desc(), UiScenario.id)
    rows = (await ctx.db.execute(stmt)).scalars().all()
    if payload.tag and payload.tag.strip():
        want = payload.tag.strip()
        rows = [r for r in rows if isinstance(r.tags, list) and want in r.tags]
    names = await _user_names(ctx.db, {s.updated_by for s in rows if s.updated_by})
    items: list[schemas.UiScenarioOut] = []
    recycled: list[schemas.UiScenarioOut] = []
    for s in rows:
        row = _scenario_out(s, issues=[], updated_by_name=names.get(s.updated_by or ""))
        (recycled if s.status == STATUS_RECYCLED else items).append(row)
    # 0134：current 缺省 = 旧全量模式（形状/行为与 0110 逐字兼容，total=None）；
    # 给了 current 就按页回：total 是当前筛选下正常场景总数（「共 N 条」唯一来源）。
    total: int | None = None
    if payload.current is not None:
        total = len(items)
        start = (payload.current - 1) * payload.size
        items = items[start:start + payload.size]
    return schemas.UiScenarioListOut(
        # items 恒为正常场景、recycled 仅在 include_recycled=true 时给（回收站是**附加**
        # 数组不是切换视图，与 ui_suite_list / ui_module_tree 的 tree+recycled 形状同构）。
        items=items,
        recycled=recycled if payload.include_recycled else [],
        total=total,
    )


@service(
    perm="ui:scenario:create", effect="write", name="ui_scenario_create",
    description="新建 UI 场景（steps 过 §7.2 协议校验 + 元素引用完整性：不过 → 422；同项目重名 409；"
                "steps 缺省=None 会被协议门判 empty_steps，不给默认 []）",
    http={"method": "POST", "path": "/ui-scenarios", "tags": ["ui"], "status": 201},
)
async def ui_scenario_create(payload: schemas.UiScenarioCreateIn, ctx) -> schemas.UiScenarioOut:
    """门序与 ui_case_create 逐字同族：项目门 → 权限 → 归档门 → 配额门 → 模块/变量校验
    → 重名 → steps 两道门 → 落行。

    owner_id 缺省 = 创建人（UiScenarioCreateIn.owner_id 显式给了就用给的）——场景的
    「负责人」列不能是空着等人认领的无主状态，与 ui_case_create 的 owner_id=ctx.user_id
    同法。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:create")
    assert ctx.db is not None
    await ensure_project_writable(ctx, payload.project_id)
    # kind="ui" 今天不在 QUOTA_KEYS（iam/quota_services 五格词表没有 ui 档）——check_quota
    # 对未知键放行（quota_services.py:217），module="ui" 是 QUOTA_MODULES 真档位、停用开关
    # 今天就能拦人。接线照 ui_case_copy 原样：将来词表加 ui 档，这里不用改一行。
    await quota_gate(ctx, payload.project_id, kind="ui", module="ui")
    if payload.module_id is not None:
        await _ui_module(ctx.db, payload.project_id, payload.module_id)
    if payload.variables is not None:
        _check_variables(payload.variables)
    await _name_dup(ctx.db, payload.project_id, payload.name)
    # steps 缺省 = None → 协议门给 empty_steps（"空场景跑起来零步全绿是假绿"）。
    # 刻意不给默认 []：那会把「前端忘了传」和「用户真存了空序列」混成同一句话。
    count = await _gate(ctx.db, payload.project_id, payload.steps)
    s = UiScenario(project_id=payload.project_id, module_id=payload.module_id, name=payload.name,
                   priority=payload.priority, enabled=1 if payload.enabled else 0,
                   steps=list(payload.steps or []), variables=payload.variables,
                   environment_json=payload.environment_json, env_id=payload.env_id,
                   owner_id=payload.owner_id or ctx.user_id, project_public=payload.project_public,
                   step_count=count, version=1, updated_by=ctx.user_id,
                   tags=list(payload.tags) if payload.tags is not None else None)
    ctx.db.add(s)
    await ctx.db.flush()
    _save_scenario_version(ctx.db, ctx, s, "create")
    await ctx.db.commit()
    return _scenario_out(s, issues=[])


@service(
    perm="ui:scenario:read", effect="read", name="ui_scenario_get",
    description="获取 UI 场景详情（含 live issues：打开老场景就看得见校验问题，不必等保存 422）",
    http={"method": "GET", "path": "/ui-scenarios/{scenario_id}", "tags": ["ui"]},
)
async def ui_scenario_get(payload: schemas.UiScenarioGetIn, ctx) -> schemas.UiScenarioOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:read")
    assert ctx.db is not None
    s = await _scenario(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="UI 场景不存在")
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "UI 场景不存在（在回收站）", 404, {"scenario_id": s.id})
    names = await _user_names(ctx.db, {s.updated_by} if s.updated_by else set())
    return _scenario_out(s, updated_by_name=names.get(s.updated_by or ""))


@service(
    perm="ui:scenario:update", effect="write", name="ui_scenario_update",
    description="更新 UI 场景（PATCH 语义：None=不改，可清空字段各配声明位；改 steps 时重过两道门"
                "并重算 step_count；内容字段真变了 version +1——是内容版本号，不是乐观锁，R104 口径）",
    http={"method": "PATCH", "path": "/ui-scenarios/{scenario_id}", "tags": ["ui"]},
)
async def ui_scenario_update(payload: schemas.UiScenarioUpdateIn, ctx) -> schemas.UiScenarioOut:
    """**没有 version 乐观锁**（R104 同款口径，ui_case_update 的 docstring 是同一段判断）：
    后写覆盖先写。场景表的 version 列只数内容改过几次（每次真改动 +1），不拿来做并发裁决。

    改 steps 时重过两道门（协议 + 元素引用）并重算 step_count；改名过 _name_dup 且
    exclude 自己（测试库 collation 不判大小写，「改个大小写改不动」的假冲突靠 exclude
    摘掉自己，test_g04_ui_suite ③ 钉过这条腿）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:update")
    assert ctx.db is not None
    s = await _scenario(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="UI 场景不存在")
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "UI 场景不存在（在回收站，请先恢复）", 404, {"scenario_id": s.id})
    touched = False
    if payload.name is not None and payload.name != s.name:
        await _name_dup(ctx.db, payload.project_id, payload.name, exclude=s.id)
        s.name = payload.name
        touched = True
    if payload.priority is not None and payload.priority != s.priority:
        s.priority = payload.priority
        touched = True
    if payload.enabled is not None and payload.enabled != bool(s.enabled):
        s.enabled = 1 if payload.enabled else 0
        touched = True
    if payload.module_set:
        if payload.module_id is not None:
            await _ui_module(ctx.db, payload.project_id, payload.module_id)
        if payload.module_id != s.module_id:
            s.module_id = payload.module_id
            touched = True
    if payload.env_set:
        # 与 ui_case_update 一致：环境**不在保存期校验**，跑的时候才解析（env_resolve 失败
        # =跑不了，不是存不了）。存期拦环境等于把「先存草稿、环境还没建好」堵死。
        if payload.env_id != s.env_id:
            s.env_id = payload.env_id
            touched = True
    if payload.owner_set:
        if payload.owner_id != s.owner_id:
            s.owner_id = payload.owner_id
            touched = True
    if payload.variables_set:
        if payload.variables is not None:
            _check_variables(payload.variables)
        # 声明位 + null = 清空回 NULL（「从未配过」），与 {}（配过且清空）保持两态。
        if payload.variables != s.variables:
            s.variables = payload.variables
            touched = True
    if payload.environment_json_set:
        if payload.environment_json != s.environment_json:
            s.environment_json = payload.environment_json
            touched = True
    if payload.steps_set:
        s.step_count = await _gate(ctx.db, payload.project_id, payload.steps)
        s.steps = list(payload.steps or [])
        touched = True
    if payload.project_public is not None:
        s.project_public = payload.project_public
    # 0134：标签（tags_set=True + null = 清空为 NULL，与 [] 两态可分辨；
    # 传了非空数组即使没带声明位也按覆盖处理，与 MS 的 tags 整体替换语义一致）。
    tags_touched = payload.tags_set or payload.tags is not None
    if tags_touched:
        new_tags = list(payload.tags) if payload.tags is not None else None
        if new_tags != s.tags:
            s.tags = new_tags
            touched = True
    # 内容版本号：任何真改动 +1（models.UiScenario.version 注释原话「保存 +1」）。
    # 只改 project_public 这类元数据不 +1——它不是「场景内容」。
    if touched:
        s.version += 1
    s.updated_by = ctx.user_id
    if touched:
        _save_scenario_version(ctx.db, ctx, s, "save")
    await ctx.db.commit()
    return _scenario_out(s)


@service(
    perm="ui:scenario:delete", effect="destructive", name="ui_scenario_delete",
    description="把 UI 场景放入回收站（软删；已回收再删 404；被未归档计划引用时 409 referenced_by_plan 拦截）",
    http={"method": "POST", "path": "/ui-scenarios/{scenario_id}/delete", "tags": ["ui"]},
    resident=False,
)
async def ui_scenario_delete(payload: schemas.UiScenarioDeleteIn, ctx) -> BaseModel:
    """回收 UI 场景：被未归档计划关联时拒绝（回收 ≠ 解绑，计划里的关联行会悬空）。

    计划轴经 shared/plan_refs 桥问 plan_case_refs（无 testplan:plan:read 时数量照报、明细隐瞒）；
    除此之外没有别的表指回 ui_scenario，所以没有其它引用轴要拦、也没有陪葬动作要摘。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:delete")
    assert ctx.db is not None
    s = await _scenario(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="UI 场景不存在")
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "UI 场景不存在", 404, {"scenario_id": s.id})
    # 计划轴硬拦（与 ui_case_delete 同口径，无 force 出口）。
    pref = (await plan_refs(ctx, payload.project_id, "ui_scenario", [s.id])).get(s.id)
    if pref:
        raise plan_blocked(pref, action="回收", subject_id=s.id)
    s.status = STATUS_RECYCLED
    # 回收这次写操作落 updated_by：§11.4.18 回收站「删除人」列读的就是它（与 ui_case/
    # ui_suite 同法——不写则列上挂着上一个编辑人，时间跟得上、人对不上是更难查的半错）。
    s.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="ui:scenario:update", effect="write", name="ui_scenario_restore",
    description="从回收站恢复 UI 场景（回收期间名字被占 → 409，不静默改名）",
    http={"method": "POST", "path": "/ui-scenarios/{scenario_id}/restore", "tags": ["ui"]},
    resident=False,
)
async def ui_scenario_restore(payload: schemas.UiScenarioDeleteIn, ctx) -> schemas.OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:update")
    assert ctx.db is not None
    s = await _scenario(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="UI 场景不存在")
    if s.status != STATUS_RECYCLED:
        raise ApiError("not_found", "UI 场景不在回收站", 404, {"scenario_id": s.id})
    # 恢复期的重名查 normal 行（ui_case_restore / ui_suite_restore 同法）。当前 schema 下
    # 这段在「墓碑占名 → create 早被 _name_dup 拦死」时走不到，属结构上不可达的防御
    # 代码（test_g04_ui_suite 对套件点名过同一件事）——留着，等哪天唯一约束加 status
    # 它就是活的；删了就是「约束一改这里全线撞库」。
    hit = (await ctx.db.execute(select(UiScenario).where(
        UiScenario.project_id == payload.project_id, UiScenario.name == s.name,
        UiScenario.id != s.id, UiScenario.status == "normal"))).scalars().first()
    if hit is not None:
        raise ApiError("conflict", "回收期间这个名字已经被另一个场景占用：先处理它再恢复", 409,
                       {"name": s.name, "name_exists": True})
    # 刻意不写 updated_by（ui_case_restore / ui_suite_restore 同法）：回收站「删除人」列
    # 的真相是「谁删的」，恢复动作把那个人抹掉就把唯一一次可追责的写丢了。
    s.status = "normal"
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="ui:scenario:delete", effect="destructive", name="ui_scenario_purge",
    description="彻底删除回收站中的 UI 场景（物理删除，不可恢复；须逐字确认场景名；"
                "被未归档计划引用时 409 referenced_by_plan 拦截）",
    http={"method": "POST", "path": "/ui-scenarios/{scenario_id}/purge", "tags": ["ui"]},
    tool=False, resident=False,
)
async def ui_scenario_purge(payload: schemas.UiScenarioPurgeIn, ctx) -> schemas.OkOut:
    """回收站出口（R53）：只有软删过的场景能到这里，且必须逐字确认名称。

    计划轴硬拦（与 ui_case_purge 同口径，无 force 出口）：归档计划不拦、未归档计划挂着就拦；
    除此之外没有表指回 ui_scenario，没有 detached 计数可报——不编一个假的 detached_cases。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:delete")
    assert ctx.db is not None
    s = await _scenario(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="UI 场景不存在")
    if s.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "只能彻底删除回收站里的场景：请先放入回收站", 409,
                       {"scenario_id": s.id})
    if payload.confirm_name != s.name:
        raise ApiError("name_mismatch", "确认名称与场景名不一致，未删除", 409, {"scenario_id": s.id})
    pref = (await plan_refs(ctx, payload.project_id, "ui_scenario", [s.id])).get(s.id)
    if pref:
        raise plan_blocked(pref, action="彻底删除", subject_id=s.id)
    # 同事务清掉该场景的附件链接并回收零引用 blob（经 REGISTRY，零横向 import；
    # 与 defect/functional 彻底删除同款）。
    from app.core.registry import REGISTRY
    spec = REGISTRY.get("file_target_purge")
    assert spec is not None, "filelib 服务未注册"
    await spec.handler(spec.model.model_validate({
        "project_id": payload.project_id, "target_type": "ui_scenario", "target_id": s.id,
    }), ctx)
    await ctx.db.delete(s)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


_MAX_NAME = 200  # 与 models.UiScenario.name 列宽一致（同 case_services._MAX_NAME 口径）
_COPY_SUFFIX = " - 副本"


@service(
    perm="ui:scenario:create", effect="write", name="ui_scenario_copy",
    description="复制 UI 场景（步骤/变量/环境整份深拷贝；默认名「源名 - 副本」；"
                "副本不带走源的执行结果与责任人；回收站里的场景不能复制）",
    http={"method": "POST", "path": "/ui-scenarios/{scenario_id}/copy", "tags": ["ui"], "status": 201},
    tool=False,
)
async def ui_scenario_copy(payload: schemas.UiScenarioCopyIn,
                            ctx) -> schemas.UiScenarioOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:create")
    assert ctx.db is not None
    await ensure_project_writable(ctx, payload.project_id)
    await quota_gate(ctx, payload.project_id, kind="ui", module="ui")
    src = await _scenario(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(src, ctx, what="UI 场景不存在")
    if src.status != "normal":
        raise ApiError("not_found", "UI 场景不存在（在回收站）", 404, {"scenario_id": src.id})
    raw_name = (payload.name or (src.name + _COPY_SUFFIX)).strip()
    if not raw_name:
        raise ApiError("validation_failed", "副本名称不能为空白", 422, {"name": payload.name})
    if len(raw_name) > _MAX_NAME:
        raise ApiError("validation_failed", "副本名称过长（最多 " + str(_MAX_NAME) + " 字符）",
                       422, {"name": payload.name})
    if payload.module_set:
        if payload.module_id is not None:
            await _ui_module(ctx.db, payload.project_id, payload.module_id)
        module_id = payload.module_id
    else:
        module_id = src.module_id
    await _name_dup(ctx.db, payload.project_id, raw_name)
    steps = copy.deepcopy(src.steps) if isinstance(src.steps, list) else []
    count = await _gate(ctx.db, payload.project_id, steps)
    s = UiScenario(project_id=payload.project_id, module_id=module_id, name=raw_name,
                   priority=src.priority, enabled=src.enabled, steps=steps,
                   variables=copy.deepcopy(src.variables) if isinstance(src.variables, dict) else src.variables,
                   environment_json=(copy.deepcopy(src.environment_json)
                                     if isinstance(src.environment_json, dict) else src.environment_json),
                   env_id=src.env_id, owner_id=ctx.user_id,
                   project_public=src.project_public, step_count=count, version=1,
                   updated_by=ctx.user_id,
                   tags=copy.deepcopy(src.tags) if isinstance(src.tags, list) else src.tags)
    ctx.db.add(s)
    await ctx.db.flush()
    _save_scenario_version(ctx.db, ctx, s, "copy")
    await ctx.db.commit()
    return _scenario_out(s, issues=[])


@service(
    perm="ui:scenario:delete", effect="destructive", name="ui_scenario_batch_delete",
    description="批量把 UI 场景放入回收站（全有或全无：任一不存在/已回收 → 404 整批不动；"
                "任一被未归档计划引用 → 409 整批不动，不提供批量 force）",
    http={"method": "POST", "path": "/ui-scenarios/batch-delete", "tags": ["ui"]},
    tool=False, resident=False,
)
async def ui_scenario_batch_delete(payload: schemas.UiScenarioBatchDeleteIn,
                                   ctx) -> schemas.OkOut:
    """批量回收 UI 场景（纪律同 ui_case_batch_delete：全有或全无、可见性逐条把关）。

    计划引用一次批量问完（plan_refs 桥）；任一被未归档计划挂着 → 409 referenced_by_plan
    + blocked 清单、零写入。不提供批量 force：N 份引用清单叠一键，坏的是别人的计划。
    回收逐行落 updated_by（回收站「删除人」列读它），与单删同法。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:delete")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.scenario_ids))
    if len(uniq) != len(payload.scenario_ids):
        raise ApiError("validation_failed", "scenario_ids 不能重复", 422,
                       {"scenario_ids": payload.scenario_ids})
    rows = (await ctx.db.execute(select(UiScenario).where(
        UiScenario.project_id == payload.project_id,
        UiScenario.id.in_(uniq),
    ).order_by(UiScenario.id))).scalars().all()
    found = {r.id: r for r in rows}
    missing = [i for i in uniq if i not in found or found[i].status != "normal"]
    if missing:
        raise ApiError("not_found", "UI 场景不存在", 404, {"scenario_ids": missing})
    for r in rows:
        assert_row_visible(r, ctx, what="UI 场景不存在")
    refs = await plan_refs(ctx, payload.project_id, "ui_scenario", [r.id for r in rows])
    blocked = [r for r in rows if (refs.get(r.id) or {}).get("count")]
    if blocked:
        details_list: list[dict] = []
        hidden = False
        for r in blocked:
            ref = refs[r.id]
            item: dict = {"scenario_id": r.id, "name": r.name, "count": ref["count"],
                          "plans": ref["plans"]}
            if ref["hidden"]:
                item["hidden"] = True
                hidden = True
            details_list.append(item)
        names = "、".join("「" + b["name"] + "」" for b in details_list[:5])
        more = " 等 " + str(len(blocked)) + " 个场景" if len(blocked) > 5 else ""
        details: dict = {"blocked": details_list}
        if hidden:
            details["reason"] = "missing_plan_read"
        raise ApiError(
            "referenced_by_plan",
            "有 " + str(len(blocked)) + " 个场景被未归档计划关联：" + names + more
            + "；整批一行未动。批量不提供 force——请先在计划里解除关联（或归档该计划）",
            409, details)
    for r in rows:
        r.status = STATUS_RECYCLED
        r.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="ui:scenario:update", effect="write", name="ui_scenario_batch_move",
    description="批量移动 UI 场景到模块（module_id=null 落未分类；全有或全无：任一不存在/"
                "已回收/跨项目 → 404 整批不动；逐行可见性拦截同 ui_case_batch_move）",
    http={"method": "POST", "path": "/ui-scenarios/batch-move", "tags": ["ui"]},
    tool=False, resident=False,
)
async def ui_scenario_batch_move(payload: schemas.UiScenarioBatchMoveIn,
                                  ctx) -> schemas.UiScenarioBatchMoveOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:update")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.scenario_ids))
    if len(uniq) != len(payload.scenario_ids):
        raise ApiError("validation_failed", "scenario_ids 不能重复", 422,
                       {"scenario_ids": payload.scenario_ids})
    if payload.module_id is not None:
        await _ui_module(ctx.db, payload.project_id, payload.module_id)
    rows = (await ctx.db.execute(select(UiScenario).where(
        UiScenario.project_id == payload.project_id,
        UiScenario.id.in_(uniq),
    ).order_by(UiScenario.id))).scalars().all()
    found = {r.id: r for r in rows}
    missing = [i for i in uniq if i not in found or found[i].status != "normal"]
    if missing:
        raise ApiError("not_found", "UI 场景不存在", 404, {"scenario_ids": missing})
    for r in rows:
        assert_row_visible(r, ctx, what="UI 场景不存在")
    for r in rows:
        r.module_id = payload.module_id
        r.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.UiScenarioBatchMoveOut(moved=len(rows))


# ══════════════════════════ 0134：UI 场景版本历史 / 回滚 / 删除版本 ══════════════════════════
def _version_out(v: UiScenarioVersion) -> schemas.UiScenarioVersionOut:
    return schemas.UiScenarioVersionOut(
        id=v.id, version_no=v.version_no, action=v.action,
        snapshot=dict(v.snapshot or {}), created_by=v.created_by,
        created_by_name=v.created_by_name, created_at=schemas.iso(v.created_at))


@service(
    perm="ui:scenario:read", effect="read", name="ui_scenario_versions",
    description="UI 场景版本历史（快照按 version_no 倒序；每次创建/保存/复制/回滚落一份）",
    http={"method": "GET", "path": "/ui-scenarios/{scenario_id}/versions", "tags": ["ui"]},
    tool=False,
)
async def ui_scenario_versions(payload: schemas.UiScenarioVersionsIn,
                               ctx) -> schemas.UiScenarioVersionsOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:read")
    assert ctx.db is not None
    s = await _scenario(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="UI 场景不存在")
    rows = (await ctx.db.execute(
        select(UiScenarioVersion).where(
            UiScenarioVersion.project_id == payload.project_id,
            UiScenarioVersion.scenario_id == payload.scenario_id)
        .order_by(UiScenarioVersion.version_no.desc(), UiScenarioVersion.created_at.desc())
    )).scalars().all()
    return schemas.UiScenarioVersionsOut(items=[_version_out(v) for v in rows],
                                         total=len(rows))


@service(
    perm="ui:scenario:update", effect="write", name="ui_scenario_version_delete",
    description="删除一条 UI 场景历史版本快照（只删这条历史，不动场景当前内容）",
    http={"method": "POST", "path": "/ui-scenarios/{scenario_id}/versions/delete",
          "tags": ["ui"]},
    tool=False,
)
async def ui_scenario_version_delete(payload: schemas.UiScenarioVersionDeleteIn,
                                     ctx) -> schemas.OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:update")
    assert ctx.db is not None
    s = await _scenario(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="UI 场景不存在")
    v = (await ctx.db.execute(select(UiScenarioVersion).where(
        UiScenarioVersion.project_id == payload.project_id,
        UiScenarioVersion.scenario_id == payload.scenario_id,
        UiScenarioVersion.version_no == payload.version_no))).scalars().first()
    if v is None:
        raise ApiError("not_found", "没有这一版快照", 404,
                       {"scenario_id": payload.scenario_id, "version_no": payload.version_no})
    await ctx.db.delete(v)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="ui:scenario:update", effect="write", name="ui_scenario_restore_version",
    description="把 UI 场景回滚到指定版本快照（重过协议门/元素引用门/重名门，version +1，"
                "回滚本身落一条 restore_version 快照，不抹历史）",
    http={"method": "POST", "path": "/ui-scenarios/{scenario_id}/restore-version",
          "tags": ["ui"]},
    tool=False,
)
async def ui_scenario_restore_version(payload: schemas.UiScenarioRestoreVersionIn,
                                      ctx) -> schemas.UiScenarioOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("ui:scenario:update")
    assert ctx.db is not None
    s = await _scenario(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="UI 场景不存在")
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "UI 场景不存在（在回收站，请先恢复）", 404,
                       {"scenario_id": s.id})
    v = (await ctx.db.execute(select(UiScenarioVersion).where(
        UiScenarioVersion.project_id == payload.project_id,
        UiScenarioVersion.scenario_id == payload.scenario_id,
        UiScenarioVersion.version_no == payload.version_no))).scalars().first()
    if v is None or not isinstance(v.snapshot, dict):
        raise ApiError("not_found", "没有这一版快照", 404,
                       {"scenario_id": payload.scenario_id, "version_no": payload.version_no})
    snap = v.snapshot
    new_name = str(snap.get("name") or s.name)
    if new_name != s.name:
        await _name_dup(ctx.db, payload.project_id, new_name, exclude=s.id)
    new_steps = snap.get("steps") if isinstance(snap.get("steps"), list) else None
    count = await _gate(ctx.db, payload.project_id, new_steps)
    new_vars = snap.get("variables")
    if isinstance(new_vars, dict):
        _check_variables(new_vars)
    mod_id = snap.get("module_id")
    if mod_id is not None:
        await _ui_module(ctx.db, payload.project_id, mod_id)
    s.name = new_name
    if snap.get("priority"):
        s.priority = str(snap["priority"])
    s.enabled = 1 if snap.get("enabled", True) else 0
    s.steps = list(new_steps or [])
    s.step_count = count
    s.variables = new_vars if isinstance(new_vars, dict) or new_vars is None else s.variables
    env_json = snap.get("environment_json")
    s.environment_json = env_json if isinstance(env_json, dict) or env_json is None         else s.environment_json
    s.env_id = snap.get("env_id")
    s.module_id = mod_id
    s.project_public = bool(snap.get("project_public", s.project_public))
    tags = snap.get("tags")
    s.tags = list(tags) if isinstance(tags, list) else None
    s.version += 1
    s.updated_by = ctx.user_id
    _save_scenario_version(ctx.db, ctx, s, "restore_version")
    await ctx.db.commit()
    return _scenario_out(s)
