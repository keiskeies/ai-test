"""功能用例域 @service（D193）：用例本体 + 模块树 + 自定义值 + 回收站。

评审（127 端点里的 38）留给 D194；附件/关系图仍是后续域（需求关联在 D330 补上）。
脑图在 D268 补齐：只读树 + 便签（空白节点）的新增/改名/移动/删除。
模板与取号走 `project_meta` 的内部服务（REGISTRY 派发），零横向 import。
"""
from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import column, func, select, table
from sqlalchemy import delete as sa_delete

from app.core.db import new_id
from app.core.errors import ApiError, OkOut, Page, paginate_page
from app.core.registry import REGISTRY
from app.core.service import (
    ServiceResult,
    ensure_project_access,
    inbox_event,
    object_event,
    service,
)
from app.core.versioning import assert_version, resolve_version_id
from app.modules.functional import schemas
from app.modules.functional.models import (
    CASE_STATUS_DEFAULT,
    CASE_STATUSES,
    PRIORITIES,
    STATUS_NORMAL,
    STATUS_RECYCLED,
    FunctionalCase,
    FunctionalCaseAutomationLink,
    FunctionalCaseComment,
    FunctionalCaseCustomField,
    FunctionalCaseFollower,
    FunctionalCaseRelation,
    FunctionalMinderNote,
    FunctionalModule,
)
from app.shared.custom_fields import (
    CustomFieldError,
    dump_value,
    load_value,
    validate_custom_values,
)
from app.shared.filter_registry import FieldDecl, ListViewFilter, register
from app.shared.object_change import ObjectChange, record_change
from app.shared.plan_refs import plan_blocked, plan_refs
from app.shared.reorder import ReorderIn, ReorderOut, reorder_subset, sort_key
from app.shared.tags import join_tags, split_tags

APP_USER = table("app_user", column("id"), column("name"), column("account"))
# D281：责任人必须是本项目成员（指派给项目外的人 = 一条永远没人认领的假指派）。
PROJECT_MEMBER = table("project_member", column("id"), column("project_id"), column("user_id"))

# D277：列表页的评审/执行结论批量投影。两域都用表名反射（不横向 import review/testplan
# 的领域模型——跨域零横向 import 是既有纪律，testplan 的 _link_results 同款）。
CASE_REVIEW_LINK = table("case_review_case", column("review_id"), column("case_id"),
                         column("result"), column("updated_at"))
CASE_REVIEW = table("case_review", column("id"), column("project_id"), column("name"))
PLAN_FUNCTIONAL_EXEC = table("plan_functional_exec", column("project_id"),
                             column("case_id"), column("result"), column("executed_at"))

# D292：计划开关用表名反射（跨域零横向 import；与上面两族同款）。
PLAN_RECORD = table("plan_record", column("id"), column("project_id"),
                    column("automatic_status_update"), column("repeat_case"))
# D374：回填读 run 行上的 plan_id（出生那一刻盖进），不再读旧的 run→计划关联表（那张表
# D376 已退役）。RUN_RECORD 反射表列：主键 + 作用域 + D374 新增列。
RUN_RECORD = table("run_record", column("id"), column("project_id"), column("plan_id"))
PROJECT_VERSION = table("project_version", column("id"), column("project_id"), column("name"))
# 1.4 关联缺陷（详情读面）：defect 域模型不许横向 import（契约 1），按表名反射只取渲染
# 一行关联缺陷要用的列（testplan D207 / 本文件 D277 同款先例）。写面不在这边——
# 加/删关联永远走 defect 域自己的 defect_link_add / defect_link_remove，写入口只有一份。
DEFECT = table("defect", column("id"), column("project_id"), column("num"), column("title"),
               column("status"), column("priority"), column("severity"),
               column("recycled"), column("handle_user_id"))
DEFECT_CASE_LINK = table("defect_case_link", column("id"), column("project_id"),
                         column("defect_id"), column("case_id"), column("case_type"))
AUTOMATION_SUBJECT_TABLES = {
    "api_case": table("api_case", column("id"), column("project_id"), column("name")),
    "scenario": table("scenario", column("id"), column("project_id"), column("name")),
    "ui_case": table("ui_case", column("id"), column("project_id"), column("name")),
    "adb_case": table("adb_case", column("id"), column("project_id"), column("name")),
    # D-TRACK-GAP5（缺口⑤ 用例关联性能用例）：加 perf_case 进「功能用例可关联的自动化对象」这一轴。
    # 依据：MS PublicTestCase/用例可关联性能用例；本仓 perf_case 已有 name/project_id 两列
    # （performance/models.py:30-35 的 __tablename__="perf_case"，ProjectScopedMixin 带 project_id），
    # 与其余四家同构，故能走同一条 table() 反射 + _automation_subject 现查回填名字的路。
    # 与「计划关联词表」区分：testplan/schemas.py:PLAN_LINK_SUBJECT_TYPES 已含 perf_case（排进计划读侧），
    # 本轴只回答「功能用例能关联哪些自动化对象」，两轴各自诚实（见 test_d364 EXCLUDED_IN_SYNC）。
    # 注意：这里加的是**关联/反查**面，不是**状态回填**面——perf_case 不写 run_record（§173.2），
    # core/automation_sync.py 的白名单刻意仍不含它（d364 S2 钉 A−EXCLUDED，EXCLUDED 含 perf_case）。
    "perf_case": table("perf_case", column("id"), column("project_id"), column("name")),
}

# D219：功能用例列表的可筛面（D47-a 三件套铺到功能用例页）。字段全是 functional_case
# 上真实存在的列，白名单外 400 带本页清单。三个轴刻意不进条件组：
# - `recycled` 是视图开关（正常/回收站同一端点），进条件组会造出「正常视图里再筛回收站」
#   这种自相矛盾的查询；
# - `module_id` / `unfiled_only` 是左树的取数轴（整棵子树 / 未分类），与条件组是两个
#   入口，混进来会让「左树选中的范围」被条件悄悄换掉；
# - `status` 同理是视图状态（normal/recycled），业务上不可筛。
# `module_id` 列本身不作为业务字段暴露：本页的模块归属由左树表达（ADB 页同款裁定）。
FUNCTIONAL_CASE_LIST_FILTER = ListViewFilter(
    view_type="functional_case",
    label="功能用例",
    fields={
        "num": FieldDecl(FunctionalCase.num, "number", "编号", nullable=False),
        "name": FieldDecl(FunctionalCase.name, "text", "用例名称", nullable=False),
        "description": FieldDecl(FunctionalCase.description, "text", "描述"),
        "priority": FieldDecl(FunctionalCase.priority, "enum", "优先级", nullable=False),
        "template_id": FieldDecl(FunctionalCase.template_id, "id", "模板", nullable=False),
        "owner_id": FieldDecl(FunctionalCase.owner_id, "id", "责任人"),
        # D330：需求单号（MS 在列表高级搜索里同样按它筛，ExtTestCaseMapper.xml:112-120）
        "demand_id": FieldDecl(FunctionalCase.demand_id, "text", "需求单号"),
        "created_by": FieldDecl(FunctionalCase.created_by, "id", "创建人"),
        "updated_by": FieldDecl(FunctionalCase.updated_by, "id", "更新人"),
        "created_at": FieldDecl(FunctionalCase.created_at, "time", "创建时间", nullable=False),
        "updated_at": FieldDecl(FunctionalCase.updated_at, "time", "更新时间", nullable=False),
    },
)
register(FUNCTIONAL_CASE_LIST_FILTER)


# D322 对象轴（功能用例侧发射点）。词表与缺陷侧同五个，值必须与 notify/models.py 的
# SUBSCRIPTION_EVENTS 逐字一致；对象值必须与 SUBSCRIPTION_OBJECT_TYPES 的成员一致。
# 两份都不能 import（契约 1：functional 与 notify 互不认识），由
# tests/test_d322_object_axis.py 做相等断言钉住（第 11 道差集：同一枚举两端手写）。
# 逐槽对表 MS 的 message_task.json FUNCTIONAL_CASE_TASK 见
# docs/2026-11-24-metersphere-parity-gap.md 的 D322 一节（REVIEW_* / EXECUTE_* 为何不做）。
OBJECT_TYPE = "FUNCTIONAL_CASE"
# 1.4：object_change 表的 object_type 值（D344 家族用小写域码：defect / env），
# 与上面订阅轴的 OBJECT_TYPE（notify 词表用大写）不是一回事，别混用。
CHANGE_OBJECT_TYPE = "functional_case"
# 关联缺陷读面固定过滤：defect_case_link.case_type 的用例类型码（缺陷域 CASE_TABLES
# 同一字面量；契约 1 不许 import，值由 tests 的相等断言钉住分叉）。
CASE_LINK_TYPE = "functional_case"
CASE_EVENT_CREATE = "CREATE"
CASE_EVENT_STATUS_CHANGED = "STATUS_CHANGED"
CASE_EVENT_DELETED = "DELETED"
CASE_EVENT_COMMENT = "COMMENT"
CASE_EVENT_ASSIGN = "ASSIGN"
# D331：回复评论走盒子（notify/models.INBOX_ONLY_EVENTS），不是可订阅事件；理由与缺陷轴
# 逐字同源，唯一一份记在 defect/services.py 的 DEFECT_EVENT_REPLY 上方。这里照样用常量而不
# 现场写字面量，是为了让 test_d322 第 248 行那条「字面量不得出现在源码」的断言保住分母。
CASE_EVENT_REPLY = "REPLY"

# 用例三态的中文。**这份手抄有两处**（前端 api/functional.ts:24-26 的 CASE_STATUS_LABELS /
# 这里），互相不能 import（前端不可能 import 后端）；notify 侧**故意没有第三份**——状态显示名
# 由发射点作为 status_name / from_status_name 带进载荷（见 _event_row 的 docstring），模板不认识
# 用例状态码。所以钉它的是 tests/test_d322_object_axis.py 的前后端相等断言 + 发射点用例
# ——分叉的表现是「统计图叫『准备中』而通知正文叫『待准备』」，没人会报错。
CASE_STATUS_LABEL = {"prepare": "准备中", "underway": "进行中", "completed": "已完成"}


def _event_row(c: FunctionalCase, **extra: Any) -> dict[str, Any]:
    """事件载荷：够 notify 解接收人（created_by/owner_id）+ 写正文，一个字段不多。
    键名与缺陷侧 `_event_row` 同形（id/num/title/status/from_status + 承办人列原样）。
    承办人列**各自带自己的名字**（用例 owner_id / 缺陷 handle_user_id）：notify 侧有一张
    「对象 → 承办人列」的分叉表，载荷把两列都摊平反而让模板要猜哪个才是这次的承办人。
    状态显示名由**调用方**带（status_name / from_status_name）：模板不 import functional 域，
    而「从哪到哪」是写入方才有的真相——为渲染好看去别处补读一次不值，模板缺行不显。
    """
    return {
        "id": c.id, "num": c.num, "title": c.name, "status": c.case_status,
        "from_status": None, "owner_id": c.owner_id, "created_by": c.created_by,
        **extra,
    }


async def _user_names(db, ids: set[str | None]) -> dict[str, str]:
    real = {i for i in ids if i}
    if not real:
        return {}
    rows = (await db.execute(select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(real)))).all()
    return {r.id: r.name for r in rows}


async def _check_member(db, project_id: str, user_id: str) -> None:
    """D281：责任人必须是本项目成员（422 `invalid_owner`，与计划域 `_check_owner` 同码）。"""
    hit = (await db.execute(select(PROJECT_MEMBER.c.id).where(
        PROJECT_MEMBER.c.project_id == project_id,
        PROJECT_MEMBER.c.user_id == user_id).limit(1))).first()
    if hit is None:
        raise ApiError("invalid_owner", "责任人不是本项目成员", 422, {"owner_id": user_id})


async def _resolve_template(ctx, project_id: str, template_id: str | None):
    spec = REGISTRY.get("project_template_resolve")
    assert spec is not None, "project_meta 服务未注册"
    return await spec.handler(spec.model.model_validate({
        "project_id": project_id, "scene": "functional", "template_id": template_id,
    }), ctx)


async def _next_num(ctx, project_id: str) -> int:
    spec = REGISTRY.get("project_num_next")
    assert spec is not None, "取号服务未注册"
    out = await spec.handler(spec.model.model_validate({
        "project_id": project_id, "scene": "functional",
    }), ctx)
    return int(out.num)


def _validate_custom(fields, values: dict | None, *, require_all: bool) -> dict:
    specs = []
    for f in fields:
        d = f.model_dump()
        d["id"] = d.pop("field_id")
        specs.append(d)
    try:
        return validate_custom_values(specs, values, require_all=require_all)
    except CustomFieldError as e:
        raise ApiError("custom_field_invalid", str(e), 422,
                       {"field_id": e.field_id, "missing": e.missing}) from e


async def _load_custom_values(db, case_ids: list[str]) -> dict[str, dict]:
    if not case_ids:
        return {}
    rows = (await db.execute(select(FunctionalCaseCustomField).where(
        FunctionalCaseCustomField.case_id.in_(case_ids)))).scalars().all()
    out: dict[str, dict] = {i: {} for i in case_ids}
    for r in rows:
        out.setdefault(r.case_id, {})[r.field_id] = load_value(r.value)
    return out


async def _replace_custom_values(db, case_id: str, project_id: str, values: dict) -> None:
    await db.execute(sa_delete(FunctionalCaseCustomField).where(
        FunctionalCaseCustomField.case_id == case_id))
    for fid, v in values.items():
        db.add(FunctionalCaseCustomField(case_id=case_id, field_id=fid,
                                         project_id=project_id, value=dump_value(v)))


def _dump_steps(steps: list[schemas.CaseStep]) -> str | None:
    """D289：只存真填过的行（两列全空的行不落库，回显时也不画假空行）。"""
    rows = [s.model_dump() for s in steps if s.desc.strip() or s.expected.strip()]
    return json.dumps(rows, ensure_ascii=False) if rows else None


def _load_steps(raw: str | None) -> list[dict]:
    """读回步骤。列只由本服务写；老行是 NULL = 没有步骤，不猜内容。"""
    if not raw:
        return []
    try:
        rows = json.loads(raw)
    except (TypeError, ValueError):
        return []
    return rows if isinstance(rows, list) else []


def _case_out(c: FunctionalCase, names: dict[str, str], custom: dict | None = None,
              version_name: str | None = None) -> schemas.CaseOut:
    return schemas.CaseOut(
        id=c.id, num=c.num, project_id=c.project_id, module_id=c.module_id,
        template_id=c.template_id, name=c.name, priority=c.priority,
        description=c.description,
        precondition=c.precondition, steps=_load_steps(c.steps), remark=c.remark,
        case_status=c.case_status or CASE_STATUS_DEFAULT,
        recycled=c.status == STATUS_RECYCLED,
        custom_fields=custom or {},
        owner_id=c.owner_id, owner_name=names.get(c.owner_id or ""),
        tags=split_tags(c.tags),
        version_id=c.version_id, version_name=version_name,
        demand_id=c.demand_id,
        case_type=c.case_type, method=c.method,
        test_id=c.test_id, other_test_name=c.other_test_name,
        step_model=c.step_model, step_description=c.step_description,
        expected_result=c.expected_result,
        demand_platform=c.demand_platform, demand_name=c.demand_name,
        created_by=c.created_by, created_by_name=names.get(c.created_by or ""),
        updated_by=c.updated_by, updated_by_name=names.get(c.updated_by or ""),
        created_at=schemas.iso(c.created_at), updated_at=schemas.iso(c.updated_at),
    )


async def _version_names(db, project_id: str, version_ids: set[str | None]) -> dict[str, str]:
    ids = sorted(i for i in version_ids if i)
    if not ids:
        return {}
    rows = (await db.execute(select(PROJECT_VERSION.c.id, PROJECT_VERSION.c.name).where(
        PROJECT_VERSION.c.project_id == project_id,
        PROJECT_VERSION.c.id.in_(ids)))).all()
    return {str(r[0]): str(r[1]) for r in rows}


async def _followed_ids(db, case_ids: list[str], user_id: str) -> set[str]:
    """D234：一页一条 IN 查完「我关注了哪几条」，不逐行问（同 D231 计划口径）。"""
    if not case_ids or not user_id:
        return set()
    rows = (await db.execute(select(FunctionalCaseFollower.case_id).where(
        FunctionalCaseFollower.case_id.in_(case_ids),
        FunctionalCaseFollower.user_id == user_id))).scalars().all()
    return set(rows)


async def _follower_count(db, case_id: str) -> int:
    return int((await db.execute(select(func.count()).select_from(FunctionalCaseFollower).where(
        FunctionalCaseFollower.case_id == case_id))).scalar_one())


async def _case(db, project_id: str, case_id: str, *, include_recycled: bool = False) -> FunctionalCase:
    row = (await db.execute(select(FunctionalCase).where(
        FunctionalCase.id == case_id, FunctionalCase.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "用例不存在", 404, {"case_id": case_id})
    if row.status == STATUS_RECYCLED and not include_recycled:
        raise ApiError("not_found", "用例不存在（在回收站，请先恢复）", 404, {"case_id": case_id})
    return row


async def _module(db, project_id: str, module_id: str, *, include_recycled: bool = False) -> FunctionalModule:
    row = (await db.execute(select(FunctionalModule).where(
        FunctionalModule.id == module_id, FunctionalModule.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "模块不存在", 404, {"module_id": module_id})
    if row.status == STATUS_RECYCLED and not include_recycled:
        raise ApiError("not_found", "模块不存在（在回收站）", 404, {"module_id": module_id})
    return row


# ══════════════════════════════ 模块树 ══════════════════════════════
def _build_tree(nodes: list[FunctionalModule], counts: dict[str, int]) -> list[schemas.ModuleNode]:
    by_id = {n.id: schemas.ModuleNode(id=n.id, parent_id=n.parent_id, name=n.name,
                                      sort=n.sort, status=n.status,
                                      case_count=counts.get(n.id, 0)) for n in nodes}
    roots: list[schemas.ModuleNode] = []
    for n in sorted(nodes, key=lambda x: (x.sort, x.name, x.id)):
        node = by_id[n.id]
        if n.parent_id and n.parent_id in by_id:
            by_id[n.parent_id].children.append(node)
        else:
            roots.append(node)
    return roots


@service(
    perm="functional:module:read", effect="read", name="functional_module_tree",
    description="功能用例模块树（含每个模块的用例数；回收站另列）",
    http={"method": "GET", "path": "/functional-modules/tree", "tags": ["functional"]},
)
async def functional_module_tree(payload: schemas.ModuleTreeIn, ctx) -> schemas.ModuleTreeOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:module:read")
    assert ctx.db is not None
    rows = (await ctx.db.execute(select(FunctionalModule).where(
        FunctionalModule.project_id == payload.project_id))).scalars().all()
    normal = [m for m in rows if m.status == STATUS_NORMAL]
    recycled = [m for m in rows if m.status == STATUS_RECYCLED]
    counts: dict[str, int] = {}
    if normal:
        cr = (await ctx.db.execute(
            select(FunctionalCase.module_id, func.count())
            .where(FunctionalCase.project_id == payload.project_id,
                   FunctionalCase.status == STATUS_NORMAL,
                   FunctionalCase.module_id.is_not(None))
            .group_by(FunctionalCase.module_id))).all()
        counts = {mid: int(n) for mid, n in cr}
    return schemas.ModuleTreeOut(
        tree=_build_tree(normal, counts),
        recycled=[schemas.ModuleNode(id=m.id, parent_id=m.parent_id, name=m.name,
                                     sort=m.sort, status=m.status) for m in recycled]
        if payload.include_recycled else [],
    )


async def _sibling_name_taken(db, project_id: str, parent_id: str | None, name: str,
                              exclude: str | None = None) -> bool:
    stmt = select(FunctionalModule.id).where(
        FunctionalModule.project_id == project_id,
        FunctionalModule.name == name,
        FunctionalModule.status == STATUS_NORMAL)
    stmt = stmt.where(FunctionalModule.parent_id.is_(None)) if parent_id is None \
        else stmt.where(FunctionalModule.parent_id == parent_id)
    if exclude:
        stmt = stmt.where(FunctionalModule.id != exclude)
    return (await db.execute(stmt.limit(1))).first() is not None


@service(
    perm="functional:module:create", effect="write", name="functional_module_create",
    description="新建用例模块（同父下重名 409；父模块必须在正常状态）",
    http={"method": "POST", "path": "/functional-modules", "tags": ["functional"], "status": 201},
)
async def functional_module_create(payload: schemas.ModuleCreateIn, ctx) -> schemas.ModuleNode:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:module:create")
    assert ctx.db is not None
    if payload.parent_id:
        await _module(ctx.db, payload.project_id, payload.parent_id)
    if await _sibling_name_taken(ctx.db, payload.project_id, payload.parent_id, payload.name):
        raise ApiError("conflict", "同一父模块下名称已存在", 409, {"name": payload.name})
    m = FunctionalModule(project_id=payload.project_id, parent_id=payload.parent_id,
                         name=payload.name, sort=payload.sort)
    ctx.db.add(m)
    await ctx.db.commit()
    return schemas.ModuleNode(id=m.id, parent_id=m.parent_id, name=m.name,
                              sort=m.sort, status=m.status)


async def _would_cycle(db, project_id: str, module_id: str, new_parent: str | None) -> bool:
    cur = new_parent
    guard = 0
    while cur:
        if cur == module_id:
            return True
        row = (await db.execute(select(FunctionalModule.parent_id).where(
            FunctionalModule.id == cur, FunctionalModule.project_id == project_id))).first()
        cur = row[0] if row else None
        guard += 1
        if guard > 10000:
            return True
    return False


@service(
    perm="functional:module:update", effect="write", name="functional_module_update",
    description="更新/移动模块（防环、同父重名 409）",
    http={"method": "PATCH", "path": "/functional-modules/{module_id}", "tags": ["functional"]},
)
async def functional_module_update(payload: schemas.ModuleUpdateIn, ctx) -> schemas.ModuleNode:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:module:update")
    assert ctx.db is not None
    m = await _module(ctx.db, payload.project_id, payload.module_id)
    parent_id = m.parent_id
    if payload.parent_set:
        parent_id = payload.parent_id
        if parent_id:
            await _module(ctx.db, payload.project_id, parent_id)
            if await _would_cycle(ctx.db, payload.project_id, m.id, parent_id):
                raise ApiError("cycle", "不能把模块移动到自己的子树里", 422, {"module_id": m.id})
    name = payload.name if payload.name is not None else m.name
    if (payload.name is not None and payload.name != m.name) or payload.parent_set:
        if await _sibling_name_taken(ctx.db, payload.project_id, parent_id, name, exclude=m.id):
            raise ApiError("conflict", "同一父模块下名称已存在", 409, {"name": name})
    m.name = name
    m.parent_id = parent_id
    if payload.sort is not None:
        m.sort = payload.sort
    await ctx.db.commit()
    return schemas.ModuleNode(id=m.id, parent_id=m.parent_id, name=m.name,
                              sort=m.sort, status=m.status)


@service(
    perm="functional:module:delete", effect="destructive", name="functional_module_delete",
    description="模块放入回收站（有正常子模块或用例 → 409）",
    http={"method": "POST", "path": "/functional-modules/{module_id}/delete", "tags": ["functional"]},
)
async def functional_module_delete(payload: schemas.ModuleGetIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:module:delete")
    assert ctx.db is not None
    m = await _module(ctx.db, payload.project_id, payload.module_id)
    kids = int((await ctx.db.execute(select(func.count()).select_from(FunctionalModule).where(
        FunctionalModule.parent_id == m.id,
        FunctionalModule.status == STATUS_NORMAL))).scalar_one())
    cases = int((await ctx.db.execute(select(func.count()).select_from(FunctionalCase).where(
        FunctionalCase.module_id == m.id,
        FunctionalCase.status == STATUS_NORMAL))).scalar_one())
    if kids or cases:
        raise ApiError("module_not_empty",
                       "模块下还有 " + str(kids) + " 个子模块、" + str(cases) + " 条用例，不能回收",
                       409, {"module_id": m.id, "children": kids, "cases": cases})
    m.status = STATUS_RECYCLED
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="functional:module:update", effect="write", name="functional_module_restore",
    description="从回收站恢复模块（父模块在回收站/同级重名 → 409）",
    http={"method": "POST", "path": "/functional-modules/{module_id}/restore", "tags": ["functional"]},
)
async def functional_module_restore(payload: schemas.ModuleGetIn, ctx) -> schemas.ModuleNode:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:module:update")
    assert ctx.db is not None
    m = await _module(ctx.db, payload.project_id, payload.module_id, include_recycled=True)
    if m.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "模块不在回收站", 404, {"module_id": m.id})
    if m.parent_id:
        parent = await _module(ctx.db, payload.project_id, m.parent_id, include_recycled=True)
        if parent.status == STATUS_RECYCLED:
            raise ApiError("parent_recycled", "父模块在回收站：先恢复父模块", 409,
                           {"module_id": m.id})
    if await _sibling_name_taken(ctx.db, payload.project_id, m.parent_id, m.name, exclude=m.id):
        raise ApiError("conflict", "回收期间同级出现了同名模块：先处理它再恢复", 409,
                       {"name": m.name})
    m.status = STATUS_NORMAL
    await ctx.db.commit()
    return schemas.ModuleNode(id=m.id, parent_id=m.parent_id, name=m.name,
                              sort=m.sort, status=m.status)


@service(
    perm="functional:module:delete", effect="destructive", name="functional_module_purge",
    description="彻底删除模块（必须已回收且无任何子模块/用例；逐字确认名称）",
    http={"method": "POST", "path": "/functional-modules/{module_id}/purge", "tags": ["functional"]},
    tool=False,
)
async def functional_module_purge(payload: schemas.ModulePurgeIn, ctx) -> schemas.ModulePurgeOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:module:delete")
    assert ctx.db is not None
    m = await _module(ctx.db, payload.project_id, payload.module_id, include_recycled=True)
    if m.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "只能彻底删除回收站里的模块", 409, {"module_id": m.id})
    if payload.confirm_name != m.name:
        raise ApiError("name_mismatch", "确认名称与模块名不一致，未删除", 409, {"module_id": m.id})
    kids = int((await ctx.db.execute(select(func.count()).select_from(FunctionalModule).where(
        FunctionalModule.parent_id == m.id))).scalar_one())
    cases = int((await ctx.db.execute(select(func.count()).select_from(FunctionalCase).where(
        FunctionalCase.module_id == m.id))).scalar_one())
    if kids or cases:
        raise ApiError("module_not_empty", "模块下仍有子模块或用例（含回收站），不能彻底删除",
                       409, {"module_id": m.id, "children": kids, "cases": cases})
    await ctx.db.delete(m)
    await ctx.db.commit()
    return schemas.ModulePurgeOut(ok=True, purged_modules=1)


# ══════════════════════════════ 用例 ══════════════════════════════
@service(
    perm="functional:case:read", effect="read", name="functional_case_list",
    description="列出功能用例（模块/优先级/关键词/回收站/高级搜索；页码分页；含自定义值）",
    http={"method": "GET", "path": "/functional-cases", "tags": ["functional"]},
)
async def functional_case_list(payload: schemas.CaseListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    stmt = select(FunctionalCase).where(
        FunctionalCase.project_id == payload.project_id,
        FunctionalCase.status == (STATUS_RECYCLED if payload.recycled else STATUS_NORMAL))
    if payload.unfiled_only:
        stmt = stmt.where(FunctionalCase.module_id.is_(None))
    elif payload.module_id:
        stmt = stmt.where(FunctionalCase.module_id == payload.module_id)
    if payload.priority:
        stmt = stmt.where(FunctionalCase.priority == payload.priority)
    if payload.keyword:
        kw = "%" + payload.keyword.replace("%", "\\%").replace("_", "\\_") + "%"
        stmt = stmt.where(FunctionalCase.name.like(kw) | FunctionalCase.description.like(kw))
    # D283：标签精确匹配（逗号串上 FIND_IN_SET > 0；LIKE 会把 bug1 命中 bug10）
    if payload.tag and payload.tag.strip():
        stmt = stmt.where(func.find_in_set(payload.tag.strip(), FunctionalCase.tags) > 0)
    if payload.version_id:
        stmt = stmt.where(FunctionalCase.version_id == payload.version_id)
    if payload.case_type:
        stmt = stmt.where(FunctionalCase.case_type == payload.case_type)
    if payload.method:
        stmt = stmt.where(FunctionalCase.method == payload.method)
    if payload.followed_by_me:
        stmt = stmt.where(FunctionalCase.id.in_(select(FunctionalCaseFollower.case_id).where(
            FunctionalCaseFollower.user_id == ctx.user_id,
            FunctionalCaseFollower.project_id == payload.project_id)))
    stmt = stmt.where(FUNCTIONAL_CASE_LIST_FILTER.parse(payload.filter))
    stmt = stmt.order_by(*sort_key(FunctionalCase), FunctionalCase.created_at.desc(),
                         FunctionalCase.id.desc())
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    ids = [c.id for c in page.items]
    names = await _user_names(ctx.db, {c.created_by for c in page.items}
                              | {c.updated_by for c in page.items}
                              | {c.owner_id for c in page.items})
    custom = await _load_custom_values(ctx.db, ids)
    followed = await _followed_ids(ctx.db, ids, ctx.user_id)
    versions = await _version_names(ctx.db, payload.project_id, {c.version_id for c in page.items})
    return Page(items=[schemas.CaseListRowOut(
        **_case_out(c, names, custom.get(c.id, {}), versions.get(c.version_id or "")).model_dump(),
        followed=c.id in followed) for c in page.items],
        next_cursor=None, total=page.total)


@service(
    perm="functional:case:update", effect="write", name="functional_case_sort",
    description="列表拖拽排序（ids 的先后即这些行在列表里的新顺序；只含本次可见的行）",
    http={"method": "POST", "path": "/functional-cases/sort", "tags": ["functional"], "status": 200},
)
async def functional_case_sort(payload: ReorderIn, ctx) -> ReorderOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    updated = await reorder_subset(
        ctx.db, FunctionalCase,
        (FunctionalCase.project_id == payload.project_id,
         FunctionalCase.status == STATUS_NORMAL),
        payload.ids)
    return ReorderOut(updated=updated)


@service(
    perm="functional:case:create", effect="write", name="functional_case_create",
    description="新建功能用例（模板必填值校验；num 项目内唯一；模块可空；责任人须为项目成员）",
    http={"method": "POST", "path": "/functional-cases", "tags": ["functional"], "status": 201},
)
async def functional_case_create(payload: schemas.CaseCreateIn, ctx) -> schemas.CaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:create")
    assert ctx.db is not None
    if payload.module_id:
        await _module(ctx.db, payload.project_id, payload.module_id)
    if payload.owner_id:
        await _check_member(ctx.db, payload.project_id, payload.owner_id)
    resolved = await _resolve_template(ctx, payload.project_id, payload.template_id)
    values = _validate_custom(resolved.fields, payload.custom_fields, require_all=True)
    num = await _next_num(ctx, payload.project_id)
    vid = await resolve_version_id(ctx.db, payload.project_id, payload.version_id)
    c = FunctionalCase(project_id=payload.project_id, num=num, module_id=payload.module_id,
                       version_id=vid,
                       template_id=resolved.template_id, name=payload.name,
                       priority=payload.priority, description=payload.description,
                       precondition=payload.precondition, steps=_dump_steps(payload.steps),
                       remark=payload.remark, case_status=payload.case_status,
                       owner_id=payload.owner_id, tags=join_tags(payload.tags),
                       demand_id=payload.demand_id,
                       case_type=payload.case_type, method=payload.method,
                       test_id=payload.test_id, other_test_name=payload.other_test_name,
                       step_model=payload.step_model,
                       step_description=payload.step_description,
                       expected_result=payload.expected_result,
                       demand_platform=payload.demand_platform,
                       demand_name=payload.demand_name,
                       # 缺口⑥：首版 ref_id=id（同 MS createNewVersionOrNot 首版语义），
                       # is_latest=1（当前版本）。ref_id 在 flush 后回填（id 是 flush 才生成的）。
                       is_latest=1,
                       status=STATUS_NORMAL, created_by=ctx.user_id, updated_by=ctx.user_id)
    ctx.db.add(c)
    await ctx.db.flush()
    # 缺口⑥：首版 ref_id=id（id 是 flush 才生成的，这里回填）
    c.ref_id = c.id
    await _replace_custom_values(ctx.db, c.id, payload.project_id, values)
    await ctx.db.commit()
    # D322 发射点：功能用例是对象轴上第二类走 object_event 的（口径与缺陷侧逐字同源：
    # commit 之后才发、返回值不读——通知失败不改写「用例已建」这个事实）。
    await object_event(ctx.db, project_id=c.project_id, object_type=OBJECT_TYPE,
                       event=CASE_EVENT_CREATE, operator_id=ctx.user_id,
                       objects=[_event_row(c)])
    names = await _user_names(ctx.db, {ctx.user_id, payload.owner_id})
    # D295：出参带版本名（单行查一次，与详情/更新同一条路）
    vname = (await _version_names(ctx.db, payload.project_id, {c.version_id})).get(c.version_id or "")
    return _case_out(c, names, values, vname)


@service(
    perm="functional:case:read", effect="read", name="functional_case_get",
    description="用例详情（含自定义值）",
    http={"method": "GET", "path": "/functional-cases/{case_id}", "tags": ["functional"]},
)
async def functional_case_get(payload: schemas.CaseGetIn, ctx) -> schemas.CaseDetailOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    names = await _user_names(ctx.db, {c.created_by, c.updated_by, c.owner_id})
    custom = (await _load_custom_values(ctx.db, [c.id])).get(c.id, {})
    followed = await _followed_ids(ctx.db, [c.id], ctx.user_id)
    vname = (await _version_names(ctx.db, payload.project_id, {c.version_id})).get(c.version_id or "")
    return schemas.CaseDetailOut(**_case_out(c, names, custom, vname).model_dump(),
                                 followed=c.id in followed,
                                 follower_count=await _follower_count(ctx.db, c.id))


@service(
    perm="functional:case:update", effect="write", name="functional_case_follow",
    description="关注功能用例（幂等；回执现查关注人数）",
    http={"method": "POST", "path": "/functional-cases/{case_id}/follow", "tags": ["functional"]},
    tool=False,
)
async def functional_case_follow(payload: schemas.CaseFollowIn,
                                 ctx) -> schemas.CaseFollowOut:
    """D234：关注是个人行为，但写副作用一律走写位（`functional:case:update`），
    不借 read——只读角色不该改动关注行。回收站里的用例仍可关注（用户可能先关注等恢复）。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id, include_recycled=True)
    existing = (await ctx.db.execute(select(FunctionalCaseFollower).where(
        FunctionalCaseFollower.case_id == c.id,
        FunctionalCaseFollower.user_id == ctx.user_id))).scalar_one_or_none()
    if existing is None:
        ctx.db.add(FunctionalCaseFollower(case_id=c.id, user_id=ctx.user_id,
                                          project_id=c.project_id,
                                          created_at=datetime.now(UTC)))
        await ctx.db.commit()
    return schemas.CaseFollowOut(following=True,
                                 follower_count=await _follower_count(ctx.db, c.id))


@service(
    perm="functional:case:update", effect="write", name="functional_case_unfollow",
    description="取消关注功能用例（幂等；回执现查关注人数）",
    http={"method": "POST", "path": "/functional-cases/{case_id}/unfollow", "tags": ["functional"]},
    tool=False,
)
async def functional_case_unfollow(payload: schemas.CaseFollowIn,
                                   ctx) -> schemas.CaseFollowOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id, include_recycled=True)
    await ctx.db.execute(sa_delete(FunctionalCaseFollower).where(
        FunctionalCaseFollower.case_id == c.id,
        FunctionalCaseFollower.user_id == ctx.user_id))
    await ctx.db.commit()
    return schemas.CaseFollowOut(following=False,
                                 follower_count=await _follower_count(ctx.db, c.id))


@service(
    perm="functional:case:update", effect="write", name="functional_case_update",
    description="更新用例（模块移动、模板切换、自定义值全量替换）",
    http={"method": "PATCH", "path": "/functional-cases/{case_id}", "tags": ["functional"]},
)
async def functional_case_update(payload: schemas.CaseUpdateIn, ctx) -> schemas.CaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    # 缺口⑥（设计 §4.5）：跨版本编辑插新行（同 MS createNewVersionOrNot）。
    # 判定：payload 带 version_id 且与当前行 version_id 不同、且本次改了内容字段
    # （name/description/precondition/steps/remark 任一 *_set 或 name 非 None）。
    # 同版本内编辑（含空 version_id 视为默认版本）原地 update，不插行。
    # 插新行：新 UUID、继承 num/order/ref_id、旧行 is_latest=0、新行 is_latest=1。
    _CONTENT_FIELDS = ("name", "description", "precondition", "steps", "remark",
                       "step_description", "expected_result")
    _cross_version = (
        payload.version_id is not None
        and payload.version_id != c.version_id
        and any(
            getattr(payload, f + "_set", False) or (f == "name" and payload.name is not None)
            for f in _CONTENT_FIELDS
        )
    )
    if _cross_version:
        new_c = FunctionalCase(
            id=new_id(), project_id=c.project_id, num=c.num,
            module_id=c.module_id, template_id=c.template_id,
            name=payload.name if payload.name is not None else c.name,
            priority=payload.priority if payload.priority is not None else c.priority,
            description=payload.description if payload.description_set else c.description,
            precondition=payload.precondition if payload.precondition_set else c.precondition,
            # steps 是 list[CaseStep]（payload）/ JSON 文本（c.steps）——payload 带了就
            # dump 成文本，没带就继承旧行文本（两处都是文本，类型一致）。
            # steps_set 为真时 steps 必非 None（schema 哨兵语义），断言给 mypy。
            steps=_dump_steps(payload.steps) if payload.steps_set and payload.steps is not None else c.steps,
            remark=payload.remark if payload.remark_set else c.remark,
            case_status=payload.case_status if payload.case_status is not None else c.case_status,
            owner_id=payload.owner_id if payload.owner_set else c.owner_id,
            tags=payload.tags if payload.tags is not None else c.tags,
            version_id=payload.version_id,
            ref_id=c.ref_id or c.id,  # 继承血缘键（首版 ref_id=id）
            is_latest=1,
            sort=c.sort, demand_id=c.demand_id,
            case_type=payload.case_type if payload.case_type is not None else c.case_type,
            method=payload.method if payload.method is not None else c.method,
            test_id=payload.test_id if payload.test_id_set else c.test_id,
            other_test_name=(payload.other_test_name if payload.other_test_name_set
                             else c.other_test_name),
            step_model=payload.step_model if payload.step_model is not None else c.step_model,
            step_description=(payload.step_description if payload.step_description_set
                              else c.step_description),
            expected_result=(payload.expected_result if payload.expected_result_set
                             else c.expected_result),
            demand_platform=(payload.demand_platform if payload.demand_platform_set
                             else c.demand_platform),
            demand_name=payload.demand_name if payload.demand_name_set else c.demand_name,
            status=STATUS_NORMAL, created_by=ctx.user_id, updated_by=ctx.user_id,
        )
        # 旧行置非 latest（同 ref_id 血缘内唯一 latest）
        c.is_latest = 0
        c.updated_by = ctx.user_id
        ctx.db.add(new_c)
        await ctx.db.flush()
        # 自定义字段随抄（同 MS dealWithOtherInfoOfNewVersion）
        old_custom = (await _load_custom_values(ctx.db, [c.id])).get(c.id, {})
        if old_custom:
            await _replace_custom_values(ctx.db, new_c.id, c.project_id, old_custom)
        await ctx.db.commit()
        names = await _user_names(ctx.db, {new_c.created_by, new_c.updated_by, new_c.owner_id})
        custom = (await _load_custom_values(ctx.db, [new_c.id])).get(new_c.id, {})
        vname = (await _version_names(ctx.db, payload.project_id, {new_c.version_id})).get(new_c.version_id or "")
        return _case_out(new_c, names, custom, vname)
    content_changed = False
    # 1.4 变更流水（对齐 D344 口径，写法照 defect_update）：旧值必须在动手**之前**取，
    # 下面逐字段比对、只收「真变了」的进 changes（每条 append 都写在该字段赋值之前）；
    # 没改任何东西的保存不往时间线塞空流水（record_change 对空 changes 返回 0、不落行）。
    changes: list[dict] = []
    if payload.name is not None:
        if payload.name != c.name:
            content_changed = True
            changes.append({"field": "name", "from": c.name, "to": payload.name})
        c.name = payload.name
    if payload.priority is not None:
        if payload.priority != c.priority:
            changes.append({"field": "priority", "from": c.priority, "to": payload.priority})
        c.priority = payload.priority
    if payload.description_set:
        if (payload.description or "") != (c.description or ""):
            content_changed = True
            changes.append({"field": "description", "from": c.description,
                            "to": payload.description})
        c.description = payload.description
    # D289：前置条件/步骤/备注是「用例内容」，改动同样触发自动重评审。
    if payload.precondition_set:
        if (payload.precondition or "") != (c.precondition or ""):
            content_changed = True
            changes.append({"field": "precondition", "from": c.precondition,
                            "to": payload.precondition})
        c.precondition = payload.precondition
    if payload.steps_set:
        dumped = _dump_steps(payload.steps or [])
        if dumped != c.steps:
            content_changed = True
            # 步骤是 JSON 结构体：整体记 from/to（摊平成字段级没有稳定 key，整体才是事实）
            changes.append({"field": "steps", "from": c.steps, "to": dumped})
        c.steps = dumped
    if payload.remark_set:
        if (payload.remark or "") != (c.remark or ""):
            content_changed = True
            changes.append({"field": "remark", "from": c.remark, "to": payload.remark})
        c.remark = payload.remark
    # 用例状态是流程轴，不是内容：改了不该触发重评审。
    # D322：快照原值供发射点判「真的变了没」——payload 带了和当前一样的值很常见（表单原样
    # 送回），按「请求带了就发」写会让一次只改标题的保存顺带发一条状态通知（缺陷轴同一洞）。
    from_case_status = c.case_status
    if payload.case_status is not None:
        if payload.case_status != c.case_status:
            changes.append({"field": "case_status", "from": c.case_status,
                            "to": payload.case_status})
        c.case_status = payload.case_status
    # D281：责任人三态——不带 = 不改、带 null = 清空、带值 = 改且必须是本项目成员。
    from_owner_id = c.owner_id
    if payload.owner_set:
        if payload.owner_id is not None:
            await _check_member(ctx.db, payload.project_id, payload.owner_id)
        if payload.owner_id != c.owner_id:
            changes.append({"field": "owner_id", "from": c.owner_id, "to": payload.owner_id})
        c.owner_id = payload.owner_id
    # D283：标签 None = 不改、[] = 清空
    if payload.tags is not None:
        new_tags = join_tags(payload.tags)
        if new_tags != c.tags:
            changes.append({"field": "tags", "from": c.tags, "to": new_tags})
        c.tags = new_tags
    if payload.module_set:
        if payload.module_id is not None:
            await _module(ctx.db, payload.project_id, payload.module_id)
        if payload.module_id != c.module_id:
            changes.append({"field": "module_id", "from": c.module_id, "to": payload.module_id})
        c.module_id = payload.module_id
    # D295：版本三态（version_set=true 时 version_id 可为 null 清空）
    if payload.version_set:
        if payload.version_id:
            await assert_version(ctx.db, c.project_id, payload.version_id)
        if payload.version_id != c.version_id:
            changes.append({"field": "version_id", "from": c.version_id,
                            "to": payload.version_id})
        c.version_id = payload.version_id
    # D330：需求单号三态（不带 = 不改、带 null = 解绑、带值 = 改）。没有成员/项目归属可校验
    # ——它是别家系统的单号，本仓没有需求平台，校验「存在」等于凭空发明一个真值来源。
    if payload.demand_id_set:
        if payload.demand_id != c.demand_id:
            changes.append({"field": "demand_id", "from": c.demand_id, "to": payload.demand_id})
        c.demand_id = payload.demand_id
    # 0125：用例类型 / 执行方式 / 关联测试 / 步骤模型 / 需求平台级联。
    if payload.case_type is not None and payload.case_type != c.case_type:
        changes.append({"field": "case_type", "from": c.case_type, "to": payload.case_type})
        c.case_type = payload.case_type
    if payload.method is not None and payload.method != c.method:
        changes.append({"field": "method", "from": c.method, "to": payload.method})
        c.method = payload.method
    if payload.test_id_set:
        if (payload.test_id or None) != c.test_id:
            changes.append({"field": "test_id", "from": c.test_id, "to": payload.test_id})
        c.test_id = payload.test_id or None
    if payload.other_test_name_set:
        if (payload.other_test_name or None) != c.other_test_name:
            changes.append({"field": "other_test_name", "from": c.other_test_name,
                            "to": payload.other_test_name})
        c.other_test_name = payload.other_test_name or None
    if payload.step_model is not None and payload.step_model != c.step_model:
        changes.append({"field": "step_model", "from": c.step_model, "to": payload.step_model})
        c.step_model = payload.step_model
    if payload.step_description_set:
        if (payload.step_description or "") != (c.step_description or ""):
            content_changed = True
            changes.append({"field": "step_description", "from": c.step_description,
                            "to": payload.step_description})
        c.step_description = payload.step_description
    if payload.expected_result_set:
        if (payload.expected_result or "") != (c.expected_result or ""):
            content_changed = True
            changes.append({"field": "expected_result", "from": c.expected_result,
                            "to": payload.expected_result})
        c.expected_result = payload.expected_result
    if payload.demand_platform_set:
        if (payload.demand_platform or None) != c.demand_platform:
            changes.append({"field": "demand_platform", "from": c.demand_platform,
                            "to": payload.demand_platform})
        c.demand_platform = payload.demand_platform or None
    if payload.demand_name_set:
        if (payload.demand_name or None) != c.demand_name:
            changes.append({"field": "demand_name", "from": c.demand_name,
                            "to": payload.demand_name})
        c.demand_name = payload.demand_name or None
    if payload.template_id is not None or payload.custom_fields is not None:
        current = (await _load_custom_values(ctx.db, [c.id])).get(c.id, {})
        target_tid = payload.template_id or c.template_id
        resolved = await _resolve_template(ctx, payload.project_id, target_tid)
        if resolved.template_id != c.template_id:
            allowed = {f.field_id for f in resolved.fields}
            current = {k: v for k, v in current.items() if k in allowed}
        incoming = current if payload.custom_fields is None else payload.custom_fields
        values = _validate_custom(resolved.fields, incoming, require_all=True)
        await _replace_custom_values(ctx.db, c.id, payload.project_id, values)
        if resolved.template_id != c.template_id:
            changes.append({"field": "template_id", "from": c.template_id,
                            "to": resolved.template_id})
        c.template_id = resolved.template_id
    if content_changed:
        spec = REGISTRY.get("project_application_enabled")
        if spec is not None:
            enabled = await spec.handler(spec.model.model_validate({
                "project_id": payload.project_id, "key": "functional.re_review",
            }), ctx)
            if enabled.enabled:
                rr = REGISTRY.get("review_case_auto_re_review")
                if rr is not None:
                    await rr.handler(rr.model.model_validate({
                        "project_id": payload.project_id, "case_id": c.id,
                    }), ctx)
    c.updated_by = ctx.user_id
    # 1.4：变更流水与用例本体同事务落库（调用方 commit 一并提交）；actor 记当前操作人。
    # 口径与 defect_update 的 D344 调用逐字同源。已知边界：自定义字段的值级 diff 不入
    # 流水（只在模板切换时记 template_id 一项）——值的载荷形状经 load/dump 两次变换，
    # 直接比对会造出假 diff，留给值快照口径统一后再补，不假装已有。
    await record_change(
        ctx.db, project_id=c.project_id, object_type=CHANGE_OBJECT_TYPE, object_id=c.id,
        action="functional_case_update", changes=changes or None, actor_id=ctx.user_id,
    )
    await ctx.db.commit()
    # D322 发射点：状态**真的**换了才发（判据与缺陷轴同形）。payload 带了与当前一样的值很常见
    # （表单原样送回），按「请求带了 case_status 就发」写会让一次只改标题的保存顺带发一条状态通知。
    if c.case_status != from_case_status:
        await object_event(ctx.db, project_id=c.project_id, object_type=OBJECT_TYPE,
                           event=CASE_EVENT_STATUS_CHANGED, operator_id=ctx.user_id,
                           objects=[_event_row(
                               c, status_name=CASE_STATUS_LABEL.get(c.case_status, c.case_status),
                               from_status=from_case_status,
                               from_status_name=CASE_STATUS_LABEL.get(from_case_status,
                                                                      from_case_status))])
    # D322 发射点：责任人真的换了人才发 ASSIGN。清空责任人（owner_set + null）也算一次分配——
    # 活儿没人接了，创建人需要知道；这时收件人解不出 PROCESSOR，由 notify 侧按「解不出人
    # 就不发」的既有口径处理，不为本事件另开兜底路径（与缺陷轴同尺）。
    if c.owner_id != from_owner_id:
        await object_event(ctx.db, project_id=c.project_id, object_type=OBJECT_TYPE,
                           event=CASE_EVENT_ASSIGN, operator_id=ctx.user_id,
                           objects=[_event_row(c)])
    names = await _user_names(ctx.db, {c.created_by, c.updated_by, c.owner_id})
    custom = (await _load_custom_values(ctx.db, [c.id])).get(c.id, {})
    vname = (await _version_names(ctx.db, payload.project_id, {c.version_id})).get(c.version_id or "")
    return _case_out(c, names, custom, vname)


@service(
    perm="functional:case:delete", effect="destructive", name="functional_case_delete",
    description="用例放入回收站",
    http={"method": "POST", "path": "/functional-cases/{case_id}/delete", "tags": ["functional"]},
)
async def functional_case_delete(payload: schemas.CaseGetIn, ctx) -> schemas.CaseBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:delete")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    # D335① 计划轴：被未归档计划挂着也拦（回收 ≠ 解绑，无 force 出口，出口是 plan_link_delete）。
    pref = (await plan_refs(ctx, payload.project_id, "functional_case", [c.id])).get(c.id)
    if pref:
        raise plan_blocked(pref, action="回收", subject_id=c.id)
    c.status = STATUS_RECYCLED
    c.updated_by = ctx.user_id
    await ctx.db.commit()
    # D322 发射点：进回收站 = DELETED。彻底删除（purge）与恢复**不发**，口径与缺陷轴逐字
    # 同源：purge 是回收站里的清库动作（订阅者早已被「进回收站」通知过一次），恢复方向
    # 相反而词表里没有对应事件，硬套 DELETED 就是在骗订阅者。
    await object_event(ctx.db, project_id=c.project_id, object_type=OBJECT_TYPE,
                       event=CASE_EVENT_DELETED, operator_id=ctx.user_id,
                       objects=[_event_row(c)])
    return schemas.CaseBatchOut(ok=True, affected=1)


@service(
    perm="functional:case:update", effect="write", name="functional_case_restore",
    description="从回收站恢复用例",
    http={"method": "POST", "path": "/functional-cases/{case_id}/restore", "tags": ["functional"]},
)
async def functional_case_restore(payload: schemas.CaseGetIn, ctx) -> schemas.CaseOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id, include_recycled=True)
    if c.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "用例不在回收站", 404, {"case_id": c.id})
    c.status = STATUS_NORMAL
    c.updated_by = ctx.user_id
    await ctx.db.commit()
    names = await _user_names(ctx.db, {c.created_by, c.updated_by, c.owner_id})
    custom = (await _load_custom_values(ctx.db, [c.id])).get(c.id, {})
    vname = (await _version_names(ctx.db, payload.project_id, {c.version_id})).get(c.version_id or "")
    return _case_out(c, names, custom, vname)


async def _purge_one(db, c: FunctionalCase, ctx) -> None:
    await db.execute(sa_delete(FunctionalCaseCustomField).where(
        FunctionalCaseCustomField.case_id == c.id))
    await db.execute(sa_delete(FunctionalCaseFollower).where(
        FunctionalCaseFollower.case_id == c.id))
    await db.execute(sa_delete(FunctionalCaseComment).where(
        FunctionalCaseComment.case_id == c.id))
    await db.execute(sa_delete(FunctionalCaseRelation).where(
        (FunctionalCaseRelation.from_case_id == c.id)
        | (FunctionalCaseRelation.to_case_id == c.id)))
    # D292：自动化关联随用例彻底删除清掉（软删不清——恢复后关联还在，与评论/关注同款）。
    await db.execute(sa_delete(FunctionalCaseAutomationLink).where(
        FunctionalCaseAutomationLink.case_id == c.id))
    spec = REGISTRY.get("file_target_purge")
    assert spec is not None, "filelib 服务未注册"
    await spec.handler(spec.model.model_validate({
        "project_id": c.project_id, "target_type": "functional_case", "target_id": c.id,
    }), ctx)
    await db.delete(c)


@service(
    perm="functional:case:delete", effect="destructive", name="functional_case_purge",
    description="彻底删除回收站中的用例（逐字确认名称；同事务清自定义值）",
    http={"method": "POST", "path": "/functional-cases/{case_id}/purge", "tags": ["functional"]},
    tool=False,
)
async def functional_case_purge(payload: schemas.CasePurgeIn, ctx) -> schemas.CaseBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:delete")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id, include_recycled=True)
    if c.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "只能彻底删除回收站里的用例", 409, {"case_id": c.id})
    if payload.confirm_name != c.name:
        raise ApiError("name_mismatch", "确认名称与用例名不一致，未删除", 409, {"case_id": c.id})
    # D335① 计划轴：被未归档计划挂着也拦（无 force 出口）——硬删后计划里那步永久悬空。
    pref = (await plan_refs(ctx, payload.project_id, "functional_case", [c.id])).get(c.id)
    if pref:
        raise plan_blocked(pref, action="彻底删除", subject_id=c.id)
    await _purge_one(ctx.db, c, ctx)
    await ctx.db.commit()
    return schemas.CaseBatchOut(ok=True, affected=1)


@service(
    perm="functional:case:delete", effect="destructive", name="functional_case_batch_delete",
    description="批量放入回收站（只影响正常用例）",
    http={"method": "POST", "path": "/functional-cases/batch-delete", "tags": ["functional"]},
    tool=False,
)
async def functional_case_batch_delete(payload: schemas.CaseBatchIn, ctx) -> schemas.CaseBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:delete")
    assert ctx.db is not None
    rows = (await ctx.db.execute(select(FunctionalCase).where(
        FunctionalCase.project_id == payload.project_id,
        FunctionalCase.id.in_(payload.case_ids),
        FunctionalCase.status == STATUS_NORMAL))).scalars().all()
    for c in rows:
        c.status = STATUS_RECYCLED
        c.updated_by = ctx.user_id
    await ctx.db.commit()
        # D322 发射点：一批 = **一条**事件载荷（一条通知），不是逐条各发一封——批量回收 200
    # 条发 200 封会把人当场劝退，而「只发第一条 + 提示还有 199 条」会让人漏掉后面 199 个
    # 真实存在的用例；模板按列表整行列出，并在正文点名「另有几条」（计数永远是全量）。
    # rows 为空（id 全是已回收/不存在的）时不发：没有任何东西发生变化。
    if rows:
        await object_event(ctx.db, project_id=payload.project_id, object_type=OBJECT_TYPE,
                           event=CASE_EVENT_DELETED, operator_id=ctx.user_id,
                           objects=[_event_row(c) for c in rows])
    return schemas.CaseBatchOut(ok=True, affected=len(rows))


@service(
    perm="functional:case:update", effect="write", name="functional_case_batch_restore",
    description="批量恢复回收站用例",
    http={"method": "POST", "path": "/functional-cases/batch-restore", "tags": ["functional"]},
    tool=False,
)
async def functional_case_batch_restore(payload: schemas.CaseBatchIn, ctx) -> schemas.CaseBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    rows = (await ctx.db.execute(select(FunctionalCase).where(
        FunctionalCase.project_id == payload.project_id,
        FunctionalCase.id.in_(payload.case_ids),
        FunctionalCase.status == STATUS_RECYCLED))).scalars().all()
    for c in rows:
        c.status = STATUS_NORMAL
        c.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.CaseBatchOut(ok=True, affected=len(rows))


@service(
    perm="functional:case:delete", effect="destructive", name="functional_case_batch_purge",
    description="批量彻底删除回收站用例（不可恢复）",
    http={"method": "POST", "path": "/functional-cases/batch-purge", "tags": ["functional"]},
    tool=False,
)
async def functional_case_batch_purge(payload: schemas.CaseBatchIn, ctx) -> schemas.CaseBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:delete")
    assert ctx.db is not None
    rows = (await ctx.db.execute(select(FunctionalCase).where(
        FunctionalCase.project_id == payload.project_id,
        FunctionalCase.id.in_(payload.case_ids),
        FunctionalCase.status == STATUS_RECYCLED))).scalars().all()
    for c in rows:
        await _purge_one(ctx.db, c, ctx)
    await ctx.db.commit()
    return schemas.CaseBatchOut(ok=True, affected=len(rows))


@service(
    perm="functional:case:update", effect="write", name="functional_case_batch_update",
    description="批量编辑用例（优先级 / 模块 / 需求单号；只影响本项目正常用例，回收站不参与）",
    http={"method": "POST", "path": "/functional-cases/batch-update", "tags": ["functional"]},
    tool=False,
)
async def functional_case_batch_update(payload: schemas.CaseBatchUpdateIn,
                                       ctx) -> schemas.CaseBatchOut:
    """D232：一条 UPDATE 覆盖选中的正常用例。

    口径（每条都有测试）：
    - **至少给一个字段**：priority / module_set / demand_id_set 全缺 → 422，不做
      「空更新却回 affected=N」（那会让人以为改了东西）。D330 起第三个字段参与判据。
    - **module_set 哨兵**：`module_set=true + module_id=null` = 移到未分组；`module_set=false`
      = 不动模块（JSON 分不清 null 与缺省，故用哨兵，同 CaseUpdateIn）。
    - **模块必须在本项目**（`_module` 404）——跨项目模块 id 不能被「编辑」进来。
    - **重复 id → 422 整批不动**（D209 计划批量删除同尺：重复不是「改两次」，是客户端错误）。
    - **只改正常态**：回收站里的 id 不在 WHERE 里，affected 也不含它（批量编辑不是恢复）。
    - 只动 priority / module_id / updated_by；名称、描述、模板与自定义值一概不碰
      （批量覆盖内容是「覆盖」不是「编辑」，本刀不做）。返回 affected = 真正改到的行数。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    if (payload.priority is None and not payload.module_set
            and not payload.demand_id_set and not payload.tags_set):
        # 判据必须把新哨兵算进来：漏掉的话「只点清空需求单号」会得到 422，
        # 而 422 的文案还在说「至少指定优先级或模块」——对用户是假话。
        raise ApiError("empty_update", "至少指定优先级、模块、需求单号或标签", 422, {})
    if len(set(payload.case_ids)) != len(payload.case_ids):
        raise ApiError("duplicate_case_ids", "case_ids 有重复项，未修改", 422, {})
    if payload.module_set and payload.module_id is not None:
        await _module(ctx.db, payload.project_id, payload.module_id)
    rows = (await ctx.db.execute(select(FunctionalCase).where(
        FunctionalCase.project_id == payload.project_id,
        FunctionalCase.id.in_(payload.case_ids),
        FunctionalCase.status == STATUS_NORMAL))).scalars().all()
    for c in rows:
        if payload.priority is not None:
            c.priority = payload.priority
        if payload.module_set:
            c.module_id = payload.module_id
        if payload.demand_id_set:
            c.demand_id = payload.demand_id
            c.demand_platform = payload.demand_platform or None
            c.demand_name = payload.demand_name or None
        # D551：标签。tags_replace 给定时是「替换」（结果 = replace 集合，忽略 add/remove）；
        # 否则在每条用例自己的标签上做加/删（去重保序由 join_tags 统一收口，与单条 PATCH 同尺）。
        if payload.tags_set:
            if payload.tags_replace is not None:
                c.tags = join_tags(payload.tags_replace)
            else:
                cur = split_tags(c.tags)
                if payload.tags_remove:
                    rem = {(t or "").strip() for t in payload.tags_remove}
                    cur = [t for t in cur if t not in rem]
                cur = cur + [t for t in payload.tags_add]
                c.tags = join_tags(cur)
        c.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.CaseBatchOut(ok=True, affected=len(rows))


@service(
    perm="functional:case:create", effect="write", name="functional_case_batch_copy",
    description="批量复制用例（副本进本项目；可选目标模块与名称后缀；评论/关系不复制）",
    http={"method": "POST", "path": "/functional-cases/batch-copy", "tags": ["functional"]},
    tool=False,
)
async def functional_case_batch_copy(payload: schemas.CaseBatchCopyIn,
                                     ctx) -> schemas.CaseBatchCopyOut:
    """D233：逐条复制选中的正常用例。

    口径（每条都有测试）：
    - **复制 = 新建**：副本走 `functional:case:create` 位（本仓没有 MS 的 copy 专用位；
      复制产出的就是一条新用例，用 create 位才与「能不能建」同尺），每条新取一个 num。
    - **module_set 哨兵**：缺省 = 各副本留在源用例自己的模块；`module_set=true` 时
      全部落到 `module_id`（null = 未分类）。
    - **只复制正常态**：回收站/跨项目/不存在的 id 一律 404 且**整批不写**（不复制半批，
      也不泄露别项目用例的存在性）。
    - **content 全抄、关系不抄**：模板、名称+后缀、优先级、描述、责任人、自定义值随行复制；
      评论与前后置关系说的是「源那一条」的事，不复制。
    - 重复 id 去重保序（复制两次同一条不是两个请求，去重后只产出一个副本）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:create")
    assert ctx.db is not None
    if payload.module_set and payload.module_id is not None:
        await _module(ctx.db, payload.project_id, payload.module_id)
    ids = list(dict.fromkeys(payload.case_ids))
    rows = (await ctx.db.execute(select(FunctionalCase).where(
        FunctionalCase.project_id == payload.project_id,
        FunctionalCase.id.in_(ids),
        FunctionalCase.status == STATUS_NORMAL))).scalars().all()
    by_id = {r.id: r for r in rows}
    missing = [cid for cid in ids if cid not in by_id]
    if missing:
        raise ApiError("not_found", "用例不存在", 404, {"case_ids": missing})
    customs = await _load_custom_values(ctx.db, ids)
    created: list[str] = []
    for cid in ids:
        src = by_id[cid]
        name = src.name + payload.name_suffix
        if len(name) > 255:
            raise ApiError("name_too_long", "复制后的用例名称超过 255 字",
                           422, {"case_id": src.id})
        c = FunctionalCase(
            project_id=payload.project_id, num=await _next_num(ctx, payload.project_id),
            module_id=payload.module_id if payload.module_set else src.module_id,
            template_id=src.template_id, name=name, priority=src.priority,
            description=src.description, owner_id=src.owner_id, tags=src.tags,
            # D330：需求单号随抄。判据不是「MS 也随抄」而是「复制 = 新建、内容全抄」——
            # 与责任人(D281)、项目版本(D295) 同一侧；原先记的「需求不随抄」把 A10 的
            # 用例版本轴当成了本仓真实存在的**项目**版本轴，台账 §122.1 已推翻。
            demand_id=src.demand_id,
            case_type=src.case_type, method=src.method,
            test_id=src.test_id, other_test_name=src.other_test_name,
            step_model=src.step_model, step_description=src.step_description,
            expected_result=src.expected_result,
            demand_platform=src.demand_platform, demand_name=src.demand_name,
            status=STATUS_NORMAL,
            created_by=ctx.user_id, updated_by=ctx.user_id,
        )
        ctx.db.add(c)
        await ctx.db.flush()
        await _replace_custom_values(ctx.db, c.id, payload.project_id, customs.get(cid, {}))
        created.append(c.id)
    await ctx.db.commit()
    return schemas.CaseBatchCopyOut(ok=True, affected=len(created), case_ids=created)


@service(
    perm="functional:case:update", effect="write", name="functional_case_batch_move",
    description="批量把功能用例移动到模块（module_id=null = 移到未分类；全有或全无："
                "任一不存在/已回收 → 404 整批不动）",
    http={"method": "POST", "path": "/functional-cases/batch-move", "tags": ["functional"]},
    tool=False,
)
async def functional_case_batch_move(payload: schemas.CaseBatchMoveIn,
                                     ctx) -> schemas.CaseBatchMoveOut:
    """D676：功能用例的模块维度「移动」这一半，形状逐字对标 `api_definition_batch_move`
    （同入参、同出参、同错误码与 details 字段名）——四套批量移动长得一样，前端才只用一个
    组件；这里若自创一套（比如加 module_set 声明位），前端就得为功能用例另写一份分支。

    目标模块只验**存在 + 项目归属 + 未回收**（`_module` 自带这三条，404 带 module_id）：
    与单条 PATCH 的 `module_set` 那一段、批量编辑 D232 是同一个 helper，三处口径不许分叉。
    跨项目的模块 id 在这里必须 404，否则「批量移动」成了往别人项目塞用例的后门。
    `module_id=null` = 移到未分类，与单条 PATCH 同口径。

    全有或全无：任一 id 不在**本项目的正常集合**（跨项目、不存在、已回收都算）→ 404 且
    整批一行不动。用户勾的是「这一批」，半批移走的结果比不动更难收拾；验与写在同一个
    事务里，抛错时未 commit 的改动由 `get_db` 的 `async with` 一律作废。
    重复 id → 422：同一批里同一条出现两次是客户端拼错了列表，不是「移两次」
    （与 api/ui/adb/review 四个 batch-move 以及本页 D232 批量编辑同一把尺）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    uniq = list(dict.fromkeys(payload.case_ids))
    if len(uniq) != len(payload.case_ids):
        raise ApiError("validation_failed", "case_ids 不能重复", 422,
                       {"case_ids": payload.case_ids})
    if payload.module_id is not None:
        await _module(ctx.db, payload.project_id, payload.module_id)
    rows = (await ctx.db.execute(select(FunctionalCase).where(
        FunctionalCase.project_id == payload.project_id,
        FunctionalCase.id.in_(uniq),
    ).order_by(FunctionalCase.id))).scalars().all()
    found = {r.id: r for r in rows}
    missing = [i for i in uniq if i not in found or found[i].status != STATUS_NORMAL]
    if missing:
        raise ApiError("not_found", "用例不存在", 404, {"case_ids": missing})
    for r in rows:
        r.module_id = payload.module_id
        r.updated_by = ctx.user_id
    # 变更流水这里刻意不记：与 D232 批量编辑同口径（batch_update 同样改 module_id 而不落
    # object_change）。单条 PATCH 记流水是因为它是「一次有对象的编辑」，批量一次改 500 条
    # 会瞬间灌满 N 人的时间线；这条不对称是已知边界，不是漏写。
    await ctx.db.commit()
    return schemas.CaseBatchMoveOut(ok=True, moved=len(rows))


# ══════════════════════════════ 统计 ══════════════════════════════
@service(
    perm="functional:case:read", effect="read", name="functional_case_stats",
    description="功能用例统计（按优先级/模块/创建人/责任人/用例状态分组计数；含回收站总数）",
    http={"method": "POST", "path": "/functional-cases/stats", "tags": ["functional"]},
    tool=False,
)
async def functional_case_stats(payload: schemas.CaseStatsIn, ctx) -> schemas.CaseStatsOut:
    """D236：分组计数（MS `/report/test/case/count/getReport` 的 X 轴子集）。

    口径：`total` / `groups` 吃**当前视图**（`recycled` 开关），`recycled_total` 永远
    是回收站的行数——两个数并排出现，用户才分得清「在用多少」与「删了多少」。
    `groups` 的计数之和必须等于 `total`：同一份 `where`（项目 + 视图状态）分两路
    取数（一次 count、一次 group by），两路复用同一个条件元组，不各写一遍。
    D281 补 `owner` 轴（MS maintainer）：未指派归「—」，与创建人轴同口径。
    D291 补 `case_status` 轴：三态固定列出，词表外的值另起一组不吞。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    status = STATUS_RECYCLED if payload.recycled else STATUS_NORMAL
    scope = (FunctionalCase.project_id == payload.project_id,
             FunctionalCase.status == status)
    total = int((await ctx.db.execute(
        select(func.count()).select_from(FunctionalCase).where(*scope))).scalar_one())
    recycled_total = int((await ctx.db.execute(
        select(func.count()).select_from(FunctionalCase).where(
            FunctionalCase.project_id == payload.project_id,
            FunctionalCase.status == STATUS_RECYCLED))).scalar_one())

    groups: list[schemas.CaseStatGroup] = []
    if payload.group_by == "case_status":
        # D291：三态固定列出（缺的记 0），与优先级轴同款「横轴不因数据缺口变形」。
        # 存量行回填 prepare，词表外的值绝不静默丢——照原值另起一组，别骗用户。
        rows = (await ctx.db.execute(
            select(FunctionalCase.case_status, func.count()).where(*scope)
            .group_by(FunctionalCase.case_status))).all()
        counts = {str(k): int(n) for k, n in rows}
        labels = CASE_STATUS_LABEL
        groups = [schemas.CaseStatGroup(key=s, label=labels[s], count=counts.get(s, 0))
                  for s in CASE_STATUSES]
        known = set(CASE_STATUSES)
        for key, n in sorted(counts.items()):
            if key not in known:
                groups.append(schemas.CaseStatGroup(key=key, label=key, count=n))
    elif payload.group_by == "priority":
        rows = (await ctx.db.execute(
            select(FunctionalCase.priority, func.count()).where(*scope)
            .group_by(FunctionalCase.priority))).all()
        counts = {str(k): int(n) for k, n in rows}
        # 四个优先级**全部列出**（没有用例的记 0）：统计图的横轴不因数据缺口变形，
        # 「P0 一条都没有」本身就是要看的事实。
        groups = [schemas.CaseStatGroup(key=p, label=p, count=counts.get(p, 0))
                  for p in PRIORITIES]
    elif payload.group_by == "module":
        rows = (await ctx.db.execute(
            select(FunctionalCase.module_id, func.count()).where(*scope)
            .group_by(FunctionalCase.module_id))).all()
        mod_rows = (await ctx.db.execute(select(FunctionalModule.id, FunctionalModule.name).where(
            FunctionalModule.project_id == payload.project_id))).all()
        names = {str(mid): str(name) for mid, name in mod_rows}
        for mid, n in rows:
            key = str(mid) if mid else ""
            # 模块彻底删除要求「无任何用例」，所以正常数据里不会出现查不到名字的 id；
            # 真出现了（历史脏数据）也如实标「未知模块」，不把行藏起来。
            label = "未分类" if not mid else names.get(key, "未知模块")
            groups.append(schemas.CaseStatGroup(key=key, label=label, count=int(n)))
        groups.sort(key=lambda g: (-g.count, g.label))
    else:  # creator / owner（D281）——两轴口径一致：空值归「—」，名字批量解析
        col = FunctionalCase.created_by if payload.group_by == "creator" else FunctionalCase.owner_id
        rows = (await ctx.db.execute(
            select(col, func.count()).where(*scope)
            .group_by(col))).all()
        names = await _user_names(ctx.db, {str(uid) for uid, _ in rows if uid})
        for uid, n in rows:
            key = str(uid) if uid else ""
            label = "—" if not uid else names.get(key, key)
            groups.append(schemas.CaseStatGroup(key=key, label=label, count=int(n)))
        groups.sort(key=lambda g: (-g.count, g.label))
    return schemas.CaseStatsOut(total=total, recycled_total=recycled_total,
                                group_by=payload.group_by, groups=groups)


# ══════════════════════════════ 评论 ══════════════════════════════
async def _comment(db, project_id: str, comment_id: str) -> FunctionalCaseComment:
    row = (await db.execute(select(FunctionalCaseComment).where(
        FunctionalCaseComment.id == comment_id,
        FunctionalCaseComment.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "评论不存在", 404, {"comment_id": comment_id})
    return row


@service(
    perm="functional:case:read", effect="read", name="functional_case_comment_list",
    description="用例评论（两层嵌套）",
    http={"method": "GET", "path": "/functional-cases/{case_id}/comments", "tags": ["functional"]},
)
async def functional_case_comment_list(payload: schemas.CaseCommentListIn,
                                       ctx) -> schemas.CaseCommentListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    await _case(ctx.db, payload.project_id, payload.case_id, include_recycled=True)
    rows = (await ctx.db.execute(select(FunctionalCaseComment).where(
        FunctionalCaseComment.project_id == payload.project_id,
        FunctionalCaseComment.case_id == payload.case_id
    ).order_by(FunctionalCaseComment.created_at, FunctionalCaseComment.id))).scalars().all()
    names = await _user_names(ctx.db, {r.created_by for r in rows} | {r.reply_user_id for r in rows})
    nodes = {r.id: schemas.CaseCommentOut(
        id=r.id, case_id=r.case_id, parent_id=r.parent_id, content=r.content,
        reply_user_id=r.reply_user_id, reply_user_name=names.get(r.reply_user_id or ""),
        created_by=r.created_by, created_by_name=names.get(r.created_by),
        created_at=schemas.iso(r.created_at), updated_at=schemas.iso(r.updated_at),
    ) for r in rows}
    roots: list[schemas.CaseCommentOut] = []
    for r in rows:
        node = nodes[r.id]
        if r.parent_id and r.parent_id in nodes:
            nodes[r.parent_id].children.append(node)
        else:
            roots.append(node)
    return schemas.CaseCommentListOut(items=roots, total=len(rows))


@service(
    perm="functional:case:comment", effect="write", name="functional_case_comment_add",
    description="新增评论（parent_id 指向顶层评论时成为回复）",
    http={"method": "POST", "path": "/functional-cases/{case_id}/comments", "tags": ["functional"], "status": 201},
)
async def functional_case_comment_add(payload: schemas.CaseCommentAddIn,
                                      ctx) -> schemas.CaseCommentOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:comment")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    reply_user: str | None = None
    if payload.parent_id:
        parent = await _comment(ctx.db, payload.project_id, payload.parent_id)
        if parent.case_id != payload.case_id:
            raise ApiError("not_found", "父评论不属于该用例", 404, {"parent_id": payload.parent_id})
        if parent.parent_id:
            raise ApiError("bad_request", "只支持两级评论：回复不能挂在回复上", 422,
                           {"parent_id": payload.parent_id})
        reply_user = parent.created_by
    row = FunctionalCaseComment(project_id=payload.project_id, case_id=payload.case_id,
                                parent_id=payload.parent_id, content=payload.content,
                                reply_user_id=reply_user, created_by=ctx.user_id)
    ctx.db.add(row)
    await ctx.db.commit()
    # D322 顶层评论发 COMMENT；D331 回复走盒子（inbox_event）。口径与缺陷轴逐字同源，
    # 取证（含「先前那条 MS 取证是错的」）唯一一份记在 defect_comment_add 的注释上。
    if not payload.parent_id:
        await object_event(ctx.db, project_id=c.project_id, object_type=OBJECT_TYPE,
                           event=CASE_EVENT_COMMENT, operator_id=ctx.user_id,
                           objects=[_event_row(c, comment=row.content)])
    else:
        await inbox_event(ctx.db, project_id=c.project_id, object_type=OBJECT_TYPE,
                          event=CASE_EVENT_REPLY, operator_id=ctx.user_id,
                          objects=[_event_row(c, comment=row.content)],
                          receiver_ids=[reply_user] if reply_user else [])
    names = await _user_names(ctx.db, {ctx.user_id, reply_user})
    return schemas.CaseCommentOut(
        id=row.id, case_id=row.case_id, parent_id=row.parent_id, content=row.content,
        reply_user_id=row.reply_user_id, reply_user_name=names.get(reply_user or ""),
        created_by=row.created_by, created_by_name=names.get(ctx.user_id),
        created_at=schemas.iso(row.created_at), updated_at=schemas.iso(row.updated_at),
    )


@service(
    perm="functional:case:comment", effect="write", name="functional_case_comment_update",
    description="编辑评论（仅创建人）",
    http={"method": "PATCH", "path": "/functional-case-comments/{comment_id}", "tags": ["functional"]},
)
async def functional_case_comment_update(payload: schemas.CaseCommentUpdateIn,
                                         ctx) -> schemas.CaseCommentOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:comment")
    assert ctx.db is not None
    row = await _comment(ctx.db, payload.project_id, payload.comment_id)
    if row.created_by != ctx.user_id:
        raise ApiError("forbidden", "只有评论创建人可以编辑", 403, {"comment_id": row.id})
    row.content = payload.content
    await ctx.db.commit()
    names = await _user_names(ctx.db, {row.created_by, row.reply_user_id})
    return schemas.CaseCommentOut(
        id=row.id, case_id=row.case_id, parent_id=row.parent_id, content=row.content,
        reply_user_id=row.reply_user_id, reply_user_name=names.get(row.reply_user_id or ""),
        created_by=row.created_by, created_by_name=names.get(row.created_by),
        created_at=schemas.iso(row.created_at), updated_at=schemas.iso(row.updated_at),
    )


@service(
    perm="functional:case:comment", effect="destructive", name="functional_case_comment_delete",
    description="删除评论（仅创建人；父评论连子回复一起删）",
    http={"method": "POST", "path": "/functional-case-comments/{comment_id}/delete", "tags": ["functional"]},
)
async def functional_case_comment_delete(payload: schemas.CaseCommentDeleteIn,
                                         ctx) -> schemas.CaseBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:comment")
    assert ctx.db is not None
    row = await _comment(ctx.db, payload.project_id, payload.comment_id)
    if row.created_by != ctx.user_id:
        raise ApiError("forbidden", "只有评论创建人可以删除", 403, {"comment_id": row.id})
    await ctx.db.execute(sa_delete(FunctionalCaseComment).where(
        FunctionalCaseComment.parent_id == row.id))
    await ctx.db.delete(row)
    await ctx.db.commit()
    return schemas.CaseBatchOut(ok=True, affected=1)


# ══════════════════════════════ 前后置关系 ══════════════════════════════
def _case_brief(c: FunctionalCase) -> schemas.CaseBrief:
    return schemas.CaseBrief(id=c.id, num=c.num, name=c.name)


@service(
    perm="functional:case:read", effect="read", name="functional_case_relation_list",
    description="用例的前置/后置用例",
    http={"method": "GET", "path": "/functional-cases/{case_id}/relations", "tags": ["functional"]},
)
async def functional_case_relation_list(payload: schemas.CaseRelationListIn,
                                        ctx) -> schemas.CaseRelationListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    case = await _case(ctx.db, payload.project_id, payload.case_id, include_recycled=True)
    pre_edges = (await ctx.db.execute(select(FunctionalCaseRelation).where(
        FunctionalCaseRelation.project_id == payload.project_id,
        FunctionalCaseRelation.to_case_id == case.id,
        FunctionalCaseRelation.relation_type == "predecessor"))).scalars().all()
    succ_edges = (await ctx.db.execute(select(FunctionalCaseRelation).where(
        FunctionalCaseRelation.project_id == payload.project_id,
        FunctionalCaseRelation.from_case_id == case.id,
        FunctionalCaseRelation.relation_type == "predecessor"))).scalars().all()
    ids = {e.from_case_id for e in pre_edges} | {e.to_case_id for e in succ_edges}
    cases = {c.id: c for c in (await ctx.db.execute(select(FunctionalCase).where(
        FunctionalCase.id.in_(ids)))).scalars().all()} if ids else {}
    return schemas.CaseRelationListOut(
        predecessors=[schemas.CaseRelationOut(
            relation_id=e.id, case=_case_brief(cases[e.from_case_id]),
            relation_type="predecessor") for e in pre_edges if e.from_case_id in cases],
        successors=[schemas.CaseRelationOut(
            relation_id=e.id, case=_case_brief(cases[e.to_case_id]),
            relation_type="successor") for e in succ_edges if e.to_case_id in cases],
    )


@service(
    perm="functional:case:update", effect="write", name="functional_case_relation_add",
    description="加前置/后置用例（自环/直接反向环 409；同边幂等）",
    http={"method": "POST", "path": "/functional-cases/{case_id}/relations", "tags": ["functional"], "status": 201},
)
async def functional_case_relation_add(payload: schemas.CaseRelationAddIn,
                                       ctx) -> schemas.CaseRelationOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    case = await _case(ctx.db, payload.project_id, payload.case_id)
    target = await _case(ctx.db, payload.project_id, payload.target_case_id)
    if target.id == case.id:
        raise ApiError("self_relation", "用例不能与自己建立前后置关系", 422, {"case_id": case.id})
    if payload.relation_type == "predecessor":
        frm, to = target, case
    else:
        frm, to = case, target
    reverse = (await ctx.db.execute(select(FunctionalCaseRelation.id).where(
        FunctionalCaseRelation.project_id == payload.project_id,
        FunctionalCaseRelation.from_case_id == to.id,
        FunctionalCaseRelation.to_case_id == frm.id))).first()
    if reverse is not None:
        raise ApiError("cycle", "这会与已有关系形成直接环", 409,
                       {"case_id": case.id, "target_case_id": target.id})
    existing = (await ctx.db.execute(select(FunctionalCaseRelation).where(
        FunctionalCaseRelation.project_id == payload.project_id,
        FunctionalCaseRelation.from_case_id == frm.id,
        FunctionalCaseRelation.to_case_id == to.id))).scalar_one_or_none()
    if existing is not None:
        return schemas.CaseRelationOut(relation_id=existing.id, case=_case_brief(target),
                                       relation_type=payload.relation_type)
    row = FunctionalCaseRelation(project_id=payload.project_id, from_case_id=frm.id,
                                 to_case_id=to.id, relation_type="predecessor",
                                 created_by=ctx.user_id, created_at=datetime.now(UTC))
    ctx.db.add(row)
    await ctx.db.commit()
    return schemas.CaseRelationOut(relation_id=row.id, case=_case_brief(target),
                                   relation_type=payload.relation_type)


@service(
    perm="functional:case:update", effect="write", name="functional_case_relation_delete",
    description="删除一条前后置关系",
    http={"method": "POST", "path": "/functional-case-relations/{relation_id}/delete", "tags": ["functional"]},
)
async def functional_case_relation_delete(payload: schemas.CaseRelationDeleteIn,
                                          ctx) -> schemas.CaseBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    row = (await ctx.db.execute(select(FunctionalCaseRelation).where(
        FunctionalCaseRelation.id == payload.relation_id,
        FunctionalCaseRelation.project_id == payload.project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "关系不存在", 404, {"relation_id": payload.relation_id})
    await ctx.db.delete(row)
    await ctx.db.commit()
    return schemas.CaseBatchOut(ok=True, affected=1)

# ══════════════════════════════ 脑图（D268）══════════════════════════════
MINDER_NOTE_MAX = 500


def _minder_case(c: FunctionalCase) -> schemas.MinderCaseOut:
    return schemas.MinderCaseOut(id=c.id, num=c.num, name=c.name, priority=c.priority)


def _minder_sort_key(n: schemas.MinderNodeOut) -> tuple[int, str, str]:
    return (n.sort, n.name, n.id)


def _build_minder(
    modules: list[FunctionalModule],
    notes: list[FunctionalMinderNote],
    cases_by_module: dict[str, list[FunctionalCase]],
) -> list[schemas.MinderNodeOut]:
    """模块 + 便签合成一棵树（用例叶只挂模块）。

    数据异常（父链断裂/成环）不让整棵脑图消失：DFS 走完把没访问到的节点补到根层。
    宁可多画一个节点，也不静默吞掉用例。
    """
    children: dict[str | None, list[tuple[str, object]]] = {}
    for m in modules:
        children.setdefault(m.parent_id, []).append(("module", m))
    for n in notes:
        children.setdefault(n.parent_id, []).append(("note", n))
    visited: set[tuple[str, str]] = set()

    def make(kind: str, row: object) -> schemas.MinderNodeOut:
        if kind == "module":
            m = row
            assert isinstance(m, FunctionalModule)
            cases = cases_by_module.get(m.id, [])
            return schemas.MinderNodeOut(
                id=m.id, kind="module", name=m.name, parent_id=m.parent_id, sort=m.sort,
                case_count=len(cases), cases=[_minder_case(c) for c in cases],
                children=build(m.id))
        n = row
        assert isinstance(n, FunctionalMinderNote)
        return schemas.MinderNodeOut(
            id=n.id, kind="note", name=n.name, parent_id=n.parent_id, sort=n.sort,
            children=build(n.id))

    def build(parent_id: str | None) -> list[schemas.MinderNodeOut]:
        out: list[schemas.MinderNodeOut] = []
        for kind, row in children.get(parent_id, []):
            if (kind, row.id) in visited:  # type: ignore[attr-defined]
                continue
            visited.add((kind, row.id))  # type: ignore[attr-defined]
            out.append(make(kind, row))
        out.sort(key=_minder_sort_key)
        return out

    tree = build(None)
    for kind, row in ([("module", m) for m in modules]
                      + [("note", n) for n in notes]):
        if (kind, row.id) in visited:
            continue
        visited.add((kind, row.id))
        tree.append(make(kind, row))
    tree.sort(key=_minder_sort_key)
    return tree


async def _minder_note(db, project_id: str, note_id: str) -> FunctionalMinderNote:
    row = (await db.execute(select(FunctionalMinderNote).where(
        FunctionalMinderNote.id == note_id,
        FunctionalMinderNote.project_id == project_id))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "便签不存在", 404, {"note_id": note_id})
    return row


def _note_out(n: FunctionalMinderNote) -> schemas.MinderNodeOut:
    return schemas.MinderNodeOut(id=n.id, kind="note", name=n.name,
                                 parent_id=n.parent_id, sort=n.sort)


async def _minder_parent(db, project_id: str, parent_id: str) -> None:
    """父节点只能是本项目的正常模块或便签。

    便签可以挂便签（脑图里再分层）；**模块仍只能挂模块**——模块写路径不认便签父节点，
    所以「模块挂在便签下」只可能是脏数据，`_build_minder` 与删除护栏都按脏数据兜底。
    """
    m = (await db.execute(select(FunctionalModule.id).where(
        FunctionalModule.id == parent_id,
        FunctionalModule.project_id == project_id,
        FunctionalModule.status == STATUS_NORMAL))).first()
    if m is not None:
        return
    n = (await db.execute(select(FunctionalMinderNote.id).where(
        FunctionalMinderNote.id == parent_id,
        FunctionalMinderNote.project_id == project_id))).first()
    if n is not None:
        return
    raise ApiError("not_found", "父节点不存在（只能是本项目的模块或便签）", 404,
                   {"parent_id": parent_id})


async def _note_would_cycle(db, project_id: str, note_id: str,
                            new_parent: str) -> bool:
    cur: str | None = new_parent
    guard = 0
    while cur:
        if cur == note_id:
            return True
        row = (await db.execute(select(FunctionalMinderNote.parent_id).where(
            FunctionalMinderNote.id == cur,
            FunctionalMinderNote.project_id == project_id))).first()
        if row is None:
            return False  # 模块是链的终点
        cur = row[0]
        guard += 1
        if guard > 10000:
            return True
    return False


@service(
    perm="functional:case:read", effect="read", name="functional_minder_tree",
    description="功能用例脑图（模块 + 便签 + 用例叶；回收站不进脑图）",
    http={"method": "GET", "path": "/functional-minder", "tags": ["functional"]},
    tool=False,
)
async def functional_minder_tree(payload: schemas.MinderTreeIn,
                                 ctx) -> schemas.MinderTreeOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    modules = (await ctx.db.execute(select(FunctionalModule).where(
        FunctionalModule.project_id == payload.project_id,
        FunctionalModule.status == STATUS_NORMAL))).scalars().all()
    notes = (await ctx.db.execute(select(FunctionalMinderNote).where(
        FunctionalMinderNote.project_id == payload.project_id))).scalars().all()
    cases = (await ctx.db.execute(select(FunctionalCase).where(
        FunctionalCase.project_id == payload.project_id,
        FunctionalCase.status == STATUS_NORMAL)
        .order_by(FunctionalCase.num))).scalars().all()
    by_module: dict[str, list[FunctionalCase]] = {}
    unfiled: list[FunctionalCase] = []
    # 模块回收前必须先清空用例（`functional_module_delete` 409 护栏），所以正常用例的
    # 模块理论上都在。脏数据下若指向回收站/不存在的模块，宁可归到「未分类」也不隐藏。
    normal_ids = {m.id for m in modules}
    for c in cases:
        if c.module_id and c.module_id in normal_ids:
            by_module.setdefault(c.module_id, []).append(c)
        else:
            unfiled.append(c)
    return schemas.MinderTreeOut(
        project_id=payload.project_id,
        nodes=_build_minder(list(modules), list(notes), by_module),
        unfiled_cases=[_minder_case(c) for c in unfiled],
        total_cases=len(cases),
    )


@service(
    perm="functional:case:update", effect="write", name="functional_minder_note_create",
    description="脑图新建便签（空白节点；父节点只能是本项目的模块或便签）",
    http={"method": "POST", "path": "/functional-minder/notes",
          "tags": ["functional"], "status": 201},
    tool=False,
)
async def functional_minder_note_create(payload: schemas.MinderNoteCreateIn,
                                        ctx) -> schemas.MinderNodeOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    if payload.parent_id:
        await _minder_parent(ctx.db, payload.project_id, payload.parent_id)
    total = int((await ctx.db.execute(select(func.count()).select_from(
        FunctionalMinderNote).where(
        FunctionalMinderNote.project_id == payload.project_id))).scalar_one())
    if total >= MINDER_NOTE_MAX:
        raise ApiError("too_many_notes", "便签最多 " + str(MINDER_NOTE_MAX) + " 个",
                       422, {"limit": MINDER_NOTE_MAX})
    n = FunctionalMinderNote(project_id=payload.project_id, parent_id=payload.parent_id,
                             name=payload.name, sort=payload.sort, created_by=ctx.user_id)
    ctx.db.add(n)
    await ctx.db.commit()
    return _note_out(n)


@service(
    perm="functional:case:update", effect="write", name="functional_minder_note_update",
    description="脑图便签改名/移动（防环）",
    http={"method": "PATCH", "path": "/functional-minder/notes/{note_id}",
          "tags": ["functional"]},
    tool=False,
)
async def functional_minder_note_update(payload: schemas.MinderNoteUpdateIn,
                                        ctx) -> schemas.MinderNodeOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    n = await _minder_note(ctx.db, payload.project_id, payload.note_id)
    parent_id = n.parent_id
    if payload.parent_set:
        parent_id = payload.parent_id
        if parent_id:
            await _minder_parent(ctx.db, payload.project_id, parent_id)
            if await _note_would_cycle(ctx.db, payload.project_id, n.id, parent_id):
                raise ApiError("cycle", "不能把便签移动到自己的子树里", 422,
                               {"note_id": n.id})
    if payload.name is not None:
        n.name = payload.name
    n.parent_id = parent_id
    if payload.sort is not None:
        n.sort = payload.sort
    await ctx.db.commit()
    return _note_out(n)


@service(
    perm="functional:case:update", effect="destructive", name="functional_minder_note_delete",
    description="删除脑图便签（连子便签一起；下面还有模块 → 409）",
    http={"method": "POST", "path": "/functional-minder/notes/{note_id}/delete",
          "tags": ["functional"]},
    tool=False,
)
async def functional_minder_note_delete(payload: schemas.MinderNoteGetIn, ctx) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    n = await _minder_note(ctx.db, payload.project_id, payload.note_id)
    rows = (await ctx.db.execute(select(FunctionalMinderNote).where(
        FunctionalMinderNote.project_id == payload.project_id))).scalars().all()
    kids: dict[str | None, list[str]] = {}
    for r in rows:
        kids.setdefault(r.parent_id, []).append(r.id)
    doomed: set[str] = set()
    stack = [n.id]
    while stack:
        cur = stack.pop()
        if cur in doomed:
            continue
        doomed.add(cur)
        stack.extend(kids.get(cur, []))
    mods = int((await ctx.db.execute(select(func.count()).select_from(FunctionalModule).where(
        FunctionalModule.project_id == payload.project_id,
        FunctionalModule.parent_id.in_(doomed)))).scalar_one())
    if mods:
        raise ApiError("note_not_empty",
                       "便签下还有 " + str(mods) + " 个模块，先把它们移走", 409,
                       {"note_id": n.id, "modules": mods})
    await ctx.db.execute(sa_delete(FunctionalMinderNote).where(
        FunctionalMinderNote.project_id == payload.project_id,
        FunctionalMinderNote.id.in_(doomed)))
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="functional:case:read",
    effect="read",
    name="functional_case_summary_batch",
    description="功能用例列表的评审/执行结论批量投影（当前页一次：最近一次评审结论 + "
    "最近一次计划内人工执行结论；没发生过就是 null，不画成未通过）",
    http={"method": "POST", "path": "/functional-case-summary-batch",
          "tags": ["functional"], "status": 200},
)
async def functional_case_summary_batch(
    payload: schemas.CaseSummaryBatchIn, ctx,
) -> schemas.CaseSummaryBatchOut:
    """MS 列表的「评审结果 / 执行结果」两列。

    - 评审结果 = 该用例所在**最近一次评审**里的当前结论（pending/pass/fail）；
    - 执行结果 = 计划内人工执行的**最近一次**结论（pass/fail/blocked/skip，按 executed_at）；
    - 两者都没发生过 → null。null 与 fail 是两句话，前端必须分开画。
    只回仍存在的用例（页面取数间隙被删的行不回摘要）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    ids = list(dict.fromkeys(payload.case_ids))
    alive = set((await ctx.db.execute(select(FunctionalCase.id).where(
        FunctionalCase.project_id == payload.project_id,
        FunctionalCase.id.in_(ids),
    ))).scalars().all())
    review_by: dict[str, tuple[str, str]] = {}
    if alive:
        rows = (await ctx.db.execute(
            select(CASE_REVIEW_LINK.c.case_id, CASE_REVIEW_LINK.c.result,
                   CASE_REVIEW.c.name, CASE_REVIEW_LINK.c.updated_at)
            .select_from(CASE_REVIEW_LINK.join(
                CASE_REVIEW, CASE_REVIEW.c.id == CASE_REVIEW_LINK.c.review_id))
            .where(CASE_REVIEW.c.project_id == payload.project_id,
                   CASE_REVIEW_LINK.c.case_id.in_(sorted(alive)))
            .order_by(CASE_REVIEW_LINK.c.updated_at)
        )).all()
        for case_id, result, review_name, _upd in rows:
            review_by[str(case_id)] = (str(result), str(review_name))  # 升序遍历，最后写入=最新
    exec_by: dict[str, tuple[str, str]] = {}
    if alive:
        rows = (await ctx.db.execute(
            select(PLAN_FUNCTIONAL_EXEC.c.case_id, PLAN_FUNCTIONAL_EXEC.c.result,
                   PLAN_FUNCTIONAL_EXEC.c.executed_at)
            .where(PLAN_FUNCTIONAL_EXEC.c.project_id == payload.project_id,
                   PLAN_FUNCTIONAL_EXEC.c.case_id.in_(sorted(alive)))
            .order_by(PLAN_FUNCTIONAL_EXEC.c.executed_at)
        )).all()
        for case_id, result, executed_at in rows:
            exec_by[str(case_id)] = (str(result), schemas.iso(executed_at) or "")
    items = [
        schemas.CaseSummaryOut(
            case_id=cid,
            review_result=review_by.get(cid, (None, None))[0],
            review_name=review_by.get(cid, (None, None))[1],
            exec_result=exec_by.get(cid, (None, ""))[0],
            exec_at=exec_by.get(cid, (None, ""))[1] or None,
        )
        for cid in ids if cid in alive
    ]
    return schemas.CaseSummaryBatchOut(items=items, total=len(items))


# ══════════ D292：功能用例 ↔ 自动化用例关联 / 自动回填用例状态 ══════════


async def _automation_subject(
    db, project_id: str, subject_type: str, subject_id: str
) -> str | None:
    """校验自动化对象属于本项目，并回名字快照；查不到一律 404（与跨域取行同尺）。"""
    tbl = AUTOMATION_SUBJECT_TABLES[subject_type]
    row = (await db.execute(select(tbl.c.name).where(
        tbl.c.id == subject_id, tbl.c.project_id == project_id))).first()
    if row is None:
        raise ApiError("not_found", "自动化用例不存在", 404,
                       {"subject_type": subject_type, "subject_id": subject_id})
    return str(row[0])


@service(
    perm="functional:case:update", effect="write", name="functional_case_automation_link_add",
    description="给功能用例关联一条自动化用例（接口/场景/UI/ADB；同项目同对象只挂一次）",
    http={"method": "POST", "path": "/functional-cases/{case_id}/automation-links",
          "tags": ["functional"], "status": 201},
)
async def functional_case_automation_link_add(
    payload: schemas.AutomationLinkIn, ctx,
) -> schemas.AutomationLinkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    case = await _case(ctx.db, payload.project_id, payload.case_id)
    subject_name = await _automation_subject(
        ctx.db, payload.project_id, payload.subject_type, payload.subject_id)
    dup = (await ctx.db.execute(select(FunctionalCaseAutomationLink.id).where(
        FunctionalCaseAutomationLink.project_id == payload.project_id,
        FunctionalCaseAutomationLink.case_id == payload.case_id,
        FunctionalCaseAutomationLink.subject_type == payload.subject_type,
        FunctionalCaseAutomationLink.subject_id == payload.subject_id,
    ))).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "该自动化用例已关联到本功能用例", 409,
                       {"case_id": payload.case_id, "subject_id": payload.subject_id})
    row = FunctionalCaseAutomationLink(
        project_id=payload.project_id, case_id=case.id,
        subject_type=payload.subject_type, subject_id=payload.subject_id,
        created_by=ctx.user_id,
    )
    ctx.db.add(row)
    await ctx.db.commit()
    return schemas.AutomationLinkOut(
        id=row.id, case_id=row.case_id, subject_type=row.subject_type,
        subject_id=row.subject_id, subject_name=subject_name,
        created_by=row.created_by, created_at=schemas.iso(row.created_at))


@service(
    perm="functional:case:read", effect="read", name="functional_case_automation_link_list",
    description="列出功能用例关联的自动化用例（名字从对象表现读；对象已删则画 —）",
    http={"method": "GET", "path": "/functional-cases/{case_id}/automation-links",
          "tags": ["functional"], "status": 200},
)
async def functional_case_automation_link_list(
    payload: schemas.AutomationLinkListIn, ctx,
) -> schemas.AutomationLinkListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    await _case(ctx.db, payload.project_id, payload.case_id)
    rows = (await ctx.db.execute(select(FunctionalCaseAutomationLink).where(
        FunctionalCaseAutomationLink.project_id == payload.project_id,
        FunctionalCaseAutomationLink.case_id == payload.case_id,
    ).order_by(FunctionalCaseAutomationLink.created_at,
               FunctionalCaseAutomationLink.id))).scalars().all()
    names: dict[tuple[str, str], str] = {}
    for st, tbl in AUTOMATION_SUBJECT_TABLES.items():
        ids = [r.subject_id for r in rows if r.subject_type == st]
        if ids:
            for sid, nm in (await ctx.db.execute(select(tbl.c.id, tbl.c.name).where(
                    tbl.c.id.in_(ids), tbl.c.project_id == payload.project_id))).all():
                names[(st, str(sid))] = str(nm)
    return schemas.AutomationLinkListOut(items=[
        schemas.AutomationLinkOut(
            id=r.id, case_id=r.case_id, subject_type=r.subject_type,
            subject_id=r.subject_id,
            subject_name=names.get((r.subject_type, r.subject_id)),
            created_by=r.created_by, created_at=schemas.iso(r.created_at))
        for r in rows
    ], total=len(rows))


@service(
    perm="functional:case:update", effect="destructive",
    name="functional_case_automation_link_delete",
    description="解除功能用例与自动化用例的关联（只删关联行，不碰两侧对象）",
    http={"method": "DELETE", "path": "/functional-cases/{case_id}/automation-links/{link_id}",
          "tags": ["functional"], "status": 200},
)
async def functional_case_automation_link_delete(
    payload: schemas.AutomationLinkDeleteIn, ctx,
) -> OkOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    row = (await ctx.db.execute(select(FunctionalCaseAutomationLink).where(
        FunctionalCaseAutomationLink.id == payload.link_id,
        FunctionalCaseAutomationLink.project_id == payload.project_id,
        FunctionalCaseAutomationLink.case_id == payload.case_id,
    ))).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "关联不存在", 404, {"link_id": payload.link_id})
    await ctx.db.delete(row)
    await ctx.db.commit()
    return OkOut(ok=True)


@service(
    perm="functional:case:update", effect="write", name="functional_case_automation_status_sync",
    description="计划内自动化用例执行完成后，按计划的「自动更新状态」开关回填功能用例状态",
    http={"method": "POST", "path": "/functional-cases/automation-status-sync",
          "tags": ["functional"], "status": 200},
    tool=False,
)
async def functional_case_automation_status_sync(
    payload: schemas.AutomationStatusSyncIn, ctx,
) -> OkOut:
    """run 终态 → 功能用例 case_status（仅在计划开关打开时生效）。

    口径：passed → completed（跑通了），failed/error → underway（跑挂了要接着处理）。
    「自动更新」只写 case_status，不覆盖人工执行结论（plan_functional_exec）——
    那是两套真相：一个是用例当前处于流程哪一步，一个是这次计划执行得到什么结论。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    hit = (await ctx.db.execute(
        select(RUN_RECORD.c.plan_id, PLAN_RECORD.c.automatic_status_update)
        .select_from(RUN_RECORD.join(PLAN_RECORD, PLAN_RECORD.c.id == RUN_RECORD.c.plan_id))
        .where(RUN_RECORD.c.id == payload.run_id,
               RUN_RECORD.c.project_id == payload.project_id,
               PLAN_RECORD.c.automatic_status_update.is_(True))
    )).first()
    if hit is None:
        return OkOut(ok=True)  # 非计划 run（plan_id NULL）/ 开关未开 / 计划已删（plan_id 悬挂）
    case_ids = (await ctx.db.execute(
        select(FunctionalCaseAutomationLink.case_id).where(
            FunctionalCaseAutomationLink.project_id == payload.project_id,
            FunctionalCaseAutomationLink.subject_type == payload.subject_type,
            FunctionalCaseAutomationLink.subject_id == payload.subject_id,
        )
    )).scalars().all()
    if not case_ids:
        return OkOut(ok=True)
    target = "completed" if payload.status == "passed" else "underway"
    # D322 判据改成「先读当前值再写」：原来是盲覆盖（一条 UPDATE 打全部 case_ids），
    # 拿不到「从哪到哪」也就无从判断有没有变。只取当前值 ≠ target 的行——已经是目标态的
    # 用例这次**什么都没变**，给它发一条「状态变化」是假事件（跑一次就通知一次的狼来了）。
    rows = (await ctx.db.execute(
        select(FunctionalCase).where(
            FunctionalCase.project_id == payload.project_id,
            FunctionalCase.id.in_(case_ids),
            FunctionalCase.case_status != target,
        )
    )).scalars().all()
    from_status = [(c, c.case_status) for c in rows]
    for c in rows:
        c.case_status = target
        c.updated_by = ctx.user_id
    await ctx.db.commit()
    # OPERATOR 解的是 ctx.user_id = run 的触发人（core/automation_sync 把 actor 塞进 ctx）；
    # 定时跑时它是空串，notify 侧按「解不出人就不写这一行」处理，不编「系统」这种主语。
    if from_status:
        await object_event(ctx.db, project_id=payload.project_id, object_type=OBJECT_TYPE,
                           event=CASE_EVENT_STATUS_CHANGED,
                           operator_id=ctx.user_id or None,
                           objects=[_event_row(
                               c, status_name=CASE_STATUS_LABEL[target],
                               from_status=old,
                               from_status_name=CASE_STATUS_LABEL.get(old, old))
                               for c, old in from_status])
    return OkOut(ok=True)


# ══════════════════ 1.4 详情补齐：关联缺陷 / 变更历史（2026-12-08 对齐波 B1） ══════════════════


@service(
    perm="functional:case:read", effect="read", name="functional_case_defect_links",
    description="用例视角的关联缺陷（双向读面的用例侧；写面在 defect 域）",
    http={"method": "GET", "path": "/functional-cases/{case_id}/defect-links",
          "tags": ["functional"]},
)
async def functional_case_defect_links(payload: schemas.CaseDefectListIn,
                                       ctx) -> schemas.CaseDefectListOut:
    """关联缺陷的用例侧读面：`defect_case_link(case_id, case_type)` 反查 + defect 行投影。

    双向口径：缺陷侧已有 `defect_link_list`（GET /defects/{id}/case-links），这边补上
    反方向，两条读腿查同一张表，没有第二张关联表（对齐计划 D3）。加/删关联永远走
    defect 域的 defect_link_add / defect_link_remove（perm defect:link:update），
    本域不开写腿——写入口只有一份，权限语义也只在缺陷域解释一次。

    回收站里的缺陷照常列出并带 recycled=True：关联是事实，缺陷进回收站不抹掉事实；
    前端如实标注，不静默消失（对齐计划 D10 的反面——「藏着不算没有」）。
    悬挂链接（defect 行被彻底删除）不显示——行没了就没有可渲染的事实，与 defect 侧
    对悬挂用例的「查不到即不显示」同口径（DefectCaseLink 类注释登记的已知债）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    await _case(ctx.db, payload.project_id, payload.case_id, include_recycled=True)
    links = (await ctx.db.execute(
        select(DEFECT_CASE_LINK.c.id, DEFECT_CASE_LINK.c.defect_id)
        .where(DEFECT_CASE_LINK.c.project_id == payload.project_id,
               DEFECT_CASE_LINK.c.case_id == payload.case_id,
               DEFECT_CASE_LINK.c.case_type == CASE_LINK_TYPE)
    )).all()
    if not links:
        return schemas.CaseDefectListOut(items=[], total=0)
    defect_ids = [d for _, d in links]
    defects = (await ctx.db.execute(
        select(DEFECT).where(DEFECT.c.id.in_(defect_ids))
    )).all()
    by_id = {d.id: d for d in defects}
    # 原写法把 `if did in by_id` 挂在外层推导式上，而 did 只在内层生成器里绑定 →
    # 只要有一条关联就 NameError（能 import、能过类型检查，跑起来必炸）。
    # 改成显式循环，语义与原意图一致：关联行指向已物理删除的缺陷 → 跳过，不画半行。
    items: list[schemas.CaseDefectOut] = []
    for link_id, defect_id in links:
        d = by_id.get(defect_id)
        if d is None:
            continue
        items.append(schemas.CaseDefectOut(
            link_id=link_id, defect_id=d.id, num=d.num, title=d.title, status=d.status,
            priority=d.priority, severity=d.severity, recycled=bool(d.recycled),
            handle_user_id=d.handle_user_id))
    # 人读编号降序：新缺陷在上面，与缺陷列表默认排序同一口径（defect 列表按 num 排）。
    items.sort(key=lambda x: x.num, reverse=True)
    return schemas.CaseDefectListOut(items=items, total=len(items))


@service(
    perm="functional:case:read", effect="read", name="functional_case_change_list",
    description="用例变更历史（object_change 流水，seq 最新在前）",
    http={"method": "GET", "path": "/functional-cases/{case_id}/changes",
          "tags": ["functional"]},
)
async def functional_case_change_list(payload: schemas.CaseChangeListIn,
                                      ctx) -> schemas.CaseChangeListOut:
    """功能用例的变更时间线读面。

    为什么不复用 `object_change_list`（POST /object-changes）：那张读面的
    `_TYPE_READ_PERM` 只认 defect / env，未知类型 400（D344 第一刀口径），而
    objectchange 模块在只读名单里不许我动。查询形状逐字同源：同一张
    `app.shared.object_change`、同样按 (object_type, object_id) 过滤 + seq 降序 +
    paginate_page 翻页——读的是同一份事实，只是权限位换成用例域的读位。

    诚实边界：流水自 functional_case_update 接入 record_change 那天起才有；此前改过
    多少轮，没有可考的记录，空列表就渲染空态，不编历史。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    await _case(ctx.db, payload.project_id, payload.case_id, include_recycled=True)
    stmt = (
        select(ObjectChange)
        .where(
            ObjectChange.project_id == payload.project_id,
            ObjectChange.object_type == CHANGE_OBJECT_TYPE,
            ObjectChange.object_id == payload.case_id,
        )
        .order_by(ObjectChange.seq.desc())
    )
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    names = await _user_names(ctx.db, {r.actor_id for r in page.items})
    return schemas.CaseChangeListOut(
        items=[schemas.CaseChangeOut(
            id=r.id, seq=r.seq, action=r.action, entry=r.entry,
            actor_id=r.actor_id, actor_name=names.get(r.actor_id or ""),
            ts=schemas.iso(r.ts), changes=r.changes,
        ) for r in page.items],
        total=page.total,
    )


# ══════════ 缺口⑥：用例版本链（设计 §4.5，对齐 MS test_case 版本语义）══════════
# 同一条用例的多个版本共享 num（人读编号跨版本复用，TestCaseService.java:572
# setNum(oldTestCase.getNum()) 原样继承），靠 ref_id 区分血缘、is_latest 标记当前版本。
# 编辑跨版本插新行（同 MS createNewVersionOrNot），检出=以旧版本快照插新行（不改历史链）。


@service(
    perm="functional:case:read", effect="read", name="functional_case_versions",
    description="用例版本链（按 ref_id 返回全链，含非 latest）",
    http={"method": "GET", "path": "/functional-cases/{case_id}/versions",
          "tags": ["functional"]},
)
async def functional_case_versions(payload: schemas.CaseVersionsIn,
                                   ctx) -> schemas.CaseVersionsOut:
    """按 ref_id 返回版本链（含非 latest），latest 行标 is_latest=true。

    口径：ref_id 是血缘键（首版 ref_id=id）；同 ref_id 的所有行按 created_at 升序
    排列（最老在前、最新在后）。is_latest 行只有一行（同 MS checkAndSetLatestVersion）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    ref = c.ref_id or c.id
    stmt = (
        select(FunctionalCase)
        .where(
            FunctionalCase.project_id == payload.project_id,
            FunctionalCase.ref_id == ref,
            FunctionalCase.status == STATUS_NORMAL,
        )
        .order_by(FunctionalCase.created_at.asc())
    )
    rows = (await ctx.db.execute(stmt)).scalars().all()
    names = await _user_names(ctx.db, {r.created_by for r in rows})
    vnames = await _version_names(ctx.db, payload.project_id, {r.version_id for r in rows})
    return schemas.CaseVersionsOut(
        ref_id=ref,
        items=[schemas.CaseVersionRow(
            id=r.id, num=r.num, name=r.name,
            version_id=r.version_id, version_name=vnames.get(r.version_id or ""),
            is_latest=bool(r.is_latest),
            created_by=r.created_by, created_by_name=names.get(r.created_by or ""),
            created_at=schemas.iso(r.created_at), updated_at=schemas.iso(r.updated_at),
        ) for r in rows],
    )


@service(
    perm="functional:case:read", effect="read", name="functional_case_diff",
    description="用例字段级并排对比（名称/优先级/状态/步骤/前置/备注）",
    http={"method": "POST", "path": "/functional-cases/diff",
          "tags": ["functional"]},
)
async def functional_case_diff(payload: schemas.CaseDiffIn,
                               ctx) -> schemas.CaseDiffOut:
    """字段级并排对比：left/right 两个版本的六个内容字段逐字段比。

    口径：只比内容字段（名称/优先级/用例状态/步骤/前置/备注），不比 id/num/ref_id
    这些血缘键（它们本来就该相同）。changed=true 表示两个版本的值不同。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    left = await _case(ctx.db, payload.project_id, payload.left_id, include_recycled=True)
    right = await _case(ctx.db, payload.project_id, payload.right_id, include_recycled=True)
    # 血缘校验：两个版本必须同 ref_id（否则不是同一条用例的版本）
    if (left.ref_id or left.id) != (right.ref_id or right.id):
        raise ApiError("not_same_case", "两个版本不属于同一条用例（ref_id 不同）", 422)
    names = await _user_names(ctx.db, {left.created_by, right.created_by})
    vnames = await _version_names(ctx.db, payload.project_id,
                                  {left.version_id, right.version_id})

    def _row(c: FunctionalCase) -> schemas.CaseVersionRow:
        return schemas.CaseVersionRow(
            id=c.id, num=c.num, name=c.name,
            version_id=c.version_id, version_name=vnames.get(c.version_id or ""),
            is_latest=bool(c.is_latest),
            created_by=c.created_by, created_by_name=names.get(c.created_by or ""),
            created_at=schemas.iso(c.created_at), updated_at=schemas.iso(c.updated_at),
        )

    _FIELDS = [
        ("name", "名称"), ("priority", "优先级"), ("case_status", "用例状态"),
        ("case_type", "用例类型"), ("method", "执行方式"),
        ("step_model", "步骤模型"),
        ("steps", "步骤"), ("step_description", "步骤描述"),
        ("expected_result", "预期结果"),
        ("precondition", "前置条件"), ("remark", "备注"),
    ]
    fields = []
    for key, label in _FIELDS:
        lv = getattr(left, key, None)
        rv = getattr(right, key, None)
        # steps 是 JSON 文本，比对时解析成数组再比（避免格式差异造成假 diff）
        if key == "steps":
            try:
                lv = json.dumps(json.loads(lv or "[]"), ensure_ascii=False, sort_keys=True)
            except (json.JSONDecodeError, TypeError):
                lv = lv or ""
            try:
                rv = json.dumps(json.loads(rv or "[]"), ensure_ascii=False, sort_keys=True)
            except (json.JSONDecodeError, TypeError):
                rv = rv or ""
        fields.append(schemas.CaseDiffField(
            field=key, label=label,
            left=lv if lv is not None else None,
            right=rv if rv is not None else None,
            changed=(lv or "") != (rv or ""),
        ))
    return schemas.CaseDiffOut(
        ref_id=left.ref_id or left.id, left=_row(left), right=_row(right), fields=fields,
    )


@service(
    perm="functional:case:update", effect="write", name="functional_case_checkout",
    description="检出=以旧版本快照插新行（不改历史链）",
    http={"method": "POST", "path": "/functional-cases/checkout",
          "tags": ["functional"]},
)
async def functional_case_checkout(payload: schemas.CaseCheckoutIn,
                                   ctx) -> schemas.CaseOut:
    """检出=以旧版本快照插新行（不改历史链，同 §4.5 裁定）。

    口径：旧版本行原样不动（历史链保持完整），新行继承旧版本的所有内容字段 +
    num/order/ref_id，is_latest=1（旧行置 0）。新行 id 是新 UUID。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    old = await _case(ctx.db, payload.project_id, payload.version_id, include_recycled=True)
    # 血缘校验：检出的版本必须与当前用例同 ref_id
    cur = await _case(ctx.db, payload.project_id, payload.case_id)
    if (old.ref_id or old.id) != (cur.ref_id or cur.id):
        raise ApiError("not_same_case", "检出的版本不属于同一条用例（ref_id 不同）", 422)
    new_c = FunctionalCase(
        id=new_id(), project_id=old.project_id, num=old.num,
        module_id=old.module_id, template_id=old.template_id,
        name=old.name, priority=old.priority, description=old.description,
        precondition=old.precondition, steps=old.steps, remark=old.remark,
        case_status=old.case_status, owner_id=old.owner_id, tags=old.tags,
        version_id=old.version_id,
        ref_id=old.ref_id or old.id,  # 继承血缘键
        is_latest=1,
        sort=old.sort, demand_id=old.demand_id,
        case_type=old.case_type, method=old.method,
        test_id=old.test_id, other_test_name=old.other_test_name,
        step_model=old.step_model, step_description=old.step_description,
        expected_result=old.expected_result,
        demand_platform=old.demand_platform, demand_name=old.demand_name,
        status=STATUS_NORMAL, created_by=ctx.user_id, updated_by=ctx.user_id,
    )
    # 当前 latest 行让位（同 ref_id 血缘内唯一 latest）：检出的新行成为 latest，
    # 原来的当前行（cur）置非 latest。被检出的旧行（old）保持原样——它是历史行，
    # 本来就该是 is_latest=0（除非血缘里只有它一行，那时 cur==old，置 0 也无妨）。
    cur.is_latest = 0
    cur.updated_by = ctx.user_id
    ctx.db.add(new_c)
    await ctx.db.flush()
    # 自定义字段随抄（同 MS dealWithOtherInfoOfNewVersion）
    old_custom = (await _load_custom_values(ctx.db, [old.id])).get(old.id, {})
    if old_custom:
        await _replace_custom_values(ctx.db, new_c.id, old.project_id, old_custom)
    await ctx.db.commit()
    names = await _user_names(ctx.db, {new_c.created_by, new_c.updated_by, new_c.owner_id})
    custom = (await _load_custom_values(ctx.db, [new_c.id])).get(new_c.id, {})
    vname = (await _version_names(ctx.db, payload.project_id, {new_c.version_id})).get(new_c.version_id or "")
    return _case_out(new_c, names, custom, vname)


# ══════════ 0125：版本写操作（创建版本 / 置为最新 / 删除版本）══════════


async def _lineage(db, project_id: str, ref_id: str) -> list[FunctionalCase]:
    return list((await db.execute(
        select(FunctionalCase).where(
            FunctionalCase.project_id == project_id,
            FunctionalCase.ref_id == ref_id,
            FunctionalCase.status == STATUS_NORMAL,
        ).order_by(FunctionalCase.created_at.asc(), FunctionalCase.id.asc())
    )).scalars().all())


@service(
    perm="functional:case:create", effect="write", name="functional_case_version_create",
    description="创建用例版本（以当前最新版本内容为快照新建一行，绑定到指定项目版本）",
    http={"method": "POST", "path": "/functional-cases/{case_id}/versions", "tags": ["functional"]},
    tool=False,
)
async def functional_case_version_create(payload: schemas.CaseVersionCreateIn,
                                         ctx) -> schemas.CaseOut:
    """对齐 MS TestCaseEdit.vue:1600-1615 + VersionCreateOtherInfoSelect：在用例的版本链上
    新建一个版本行。内容从当前最新行快照复制（自定义字段随抄），num/ref_id 继承，
    新行 is_latest=1、旧 latest 行让位。同一项目版本在血缘里已存在 → 409。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:create")
    assert ctx.db is not None
    c = await _case(ctx.db, payload.project_id, payload.case_id)
    ref = c.ref_id or c.id
    await assert_version(ctx.db, payload.project_id, payload.version_id)
    rows = await _lineage(ctx.db, payload.project_id, ref)
    if any(r.version_id == payload.version_id for r in rows):
        raise ApiError("version_exists", "这条用例在该版本下已有版本行", 409,
                       {"version_id": payload.version_id})
    latest = next((r for r in rows if r.is_latest), c)
    new_c = FunctionalCase(
        id=new_id(), project_id=latest.project_id, num=latest.num,
        module_id=latest.module_id, template_id=latest.template_id,
        name=latest.name, priority=latest.priority, description=latest.description,
        precondition=latest.precondition, steps=latest.steps, remark=latest.remark,
        case_status=latest.case_status, owner_id=latest.owner_id, tags=latest.tags,
        version_id=payload.version_id, ref_id=ref, is_latest=1,
        sort=latest.sort, demand_id=latest.demand_id,
        case_type=latest.case_type, method=latest.method,
        test_id=latest.test_id, other_test_name=latest.other_test_name,
        step_model=latest.step_model, step_description=latest.step_description,
        expected_result=latest.expected_result,
        demand_platform=latest.demand_platform, demand_name=latest.demand_name,
        status=STATUS_NORMAL, created_by=ctx.user_id, updated_by=ctx.user_id,
    )
    for r in rows:
        if r.is_latest:
            r.is_latest = 0
            r.updated_by = ctx.user_id
    ctx.db.add(new_c)
    await ctx.db.flush()
    old_custom = (await _load_custom_values(ctx.db, [latest.id])).get(latest.id, {})
    if old_custom:
        await _replace_custom_values(ctx.db, new_c.id, new_c.project_id, old_custom)
    await ctx.db.commit()
    names = await _user_names(ctx.db, {new_c.created_by, new_c.updated_by, new_c.owner_id})
    custom = (await _load_custom_values(ctx.db, [new_c.id])).get(new_c.id, {})
    vname = (await _version_names(ctx.db, payload.project_id, {new_c.version_id})).get(new_c.version_id or "")
    return _case_out(new_c, names, custom, vname)


@service(
    perm="functional:case:update", effect="write", name="functional_case_set_latest",
    description="把用例版本链里的某一行置为当前最新版本（is_latest 唯一）",
    http={"method": "POST", "path": "/functional-cases/versions/set-latest", "tags": ["functional"]},
    tool=False,
)
async def functional_case_set_latest(payload: schemas.CaseSetLatestIn,
                                     ctx) -> schemas.CaseVersionsOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:update")
    assert ctx.db is not None
    cur = await _case(ctx.db, payload.project_id, payload.case_id)
    ref = cur.ref_id or cur.id
    rows = await _lineage(ctx.db, payload.project_id, ref)
    target = next((r for r in rows if r.id == payload.version_id), None)
    if target is None:
        raise ApiError("not_found", "版本不在该用例的版本链里", 404,
                       {"version_id": payload.version_id})
    for r in rows:
        r.is_latest = 1 if r.id == target.id else 0
    target.updated_by = ctx.user_id
    await ctx.db.commit()
    names = await _user_names(ctx.db, {r.created_by for r in rows})
    vnames = await _version_names(ctx.db, payload.project_id, {r.version_id for r in rows})
    return schemas.CaseVersionsOut(
        ref_id=ref,
        items=[schemas.CaseVersionRow(
            id=r.id, num=r.num, name=r.name,
            version_id=r.version_id, version_name=vnames.get(r.version_id or ""),
            is_latest=bool(r.is_latest),
            created_by=r.created_by, created_by_name=names.get(r.created_by or ""),
            created_at=schemas.iso(r.created_at), updated_at=schemas.iso(r.updated_at),
        ) for r in rows],
    )


@service(
    perm="functional:case:delete", effect="destructive", name="functional_case_version_delete",
    description="删除一个历史版本行（不能删当前最新版本；至少保留一个版本）",
    http={"method": "POST", "path": "/functional-cases/versions/delete", "tags": ["functional"]},
    tool=False,
)
async def functional_case_version_delete(payload: schemas.CaseVersionDeleteIn,
                                         ctx) -> schemas.CaseBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:delete")
    assert ctx.db is not None
    cur = await _case(ctx.db, payload.project_id, payload.case_id)
    ref = cur.ref_id or cur.id
    rows = await _lineage(ctx.db, payload.project_id, ref)
    target = next((r for r in rows if r.id == payload.version_id), None)
    if target is None:
        raise ApiError("not_found", "版本不在该用例的版本链里", 404,
                       {"version_id": payload.version_id})
    if len(rows) <= 1:
        raise ApiError("last_version", "至少保留一个版本；删除整条用例请用回收站", 409,
                       {"version_id": target.id})
    if target.is_latest:
        raise ApiError("latest_version", "不能删除当前最新版本，请先把其他版本置为最新", 409,
                       {"version_id": target.id})
    pref = (await plan_refs(ctx, payload.project_id, "functional_case", [target.id])).get(target.id)
    if pref:
        raise plan_blocked(pref, action="删除版本", subject_id=target.id)
    await _purge_one(ctx.db, target, ctx)
    await ctx.db.commit()
    return schemas.CaseBatchOut(ok=True, affected=1)


# ══════════ 0125：批量依赖图（按勾选 id 生成）══════════


@service(
    perm="functional:case:read", effect="read", name="functional_case_graph",
    description="按用例 id 集合生成依赖关系图（节点 + 边；含与集合外用例的直连边节点）",
    http={"method": "POST", "path": "/functional-cases/graph", "tags": ["functional"]},
    tool=False,
)
async def functional_case_graph(payload: schemas.CaseGraphIn, ctx) -> schemas.CaseGraphOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("functional:case:read")
    assert ctx.db is not None
    wanted = list(dict.fromkeys(payload.case_ids))
    rows = (await ctx.db.execute(select(FunctionalCase).where(
        FunctionalCase.project_id == payload.project_id,
        FunctionalCase.id.in_(wanted),
        FunctionalCase.status == STATUS_NORMAL,
    ))).scalars().all()
    found = {r.id for r in rows}
    if len(found) != len(wanted):
        missing = [i for i in wanted if i not in found]
        raise ApiError("not_found", "有用例不存在或已回收", 404, {"case_ids": missing})
    rels = (await ctx.db.execute(select(FunctionalCaseRelation).where(
        FunctionalCaseRelation.project_id == payload.project_id,
        (FunctionalCaseRelation.from_case_id.in_(wanted))
        | (FunctionalCaseRelation.to_case_id.in_(wanted)),
    ))).scalars().all()
    node_ids = set(wanted)
    for r in rels:
        node_ids.add(r.from_case_id)
        node_ids.add(r.to_case_id)
    extra = [i for i in node_ids if i not in found]
    nodes_by_id = {r.id: r for r in rows}
    if extra:
        more = (await ctx.db.execute(select(FunctionalCase).where(
            FunctionalCase.project_id == payload.project_id,
            FunctionalCase.id.in_(extra),
            FunctionalCase.status == STATUS_NORMAL,
        ))).scalars().all()
        for r in more:
            nodes_by_id[r.id] = r
    nodes = [schemas.CaseGraphNode(
        id=r.id, num=r.num, name=r.name, priority=r.priority, module_id=r.module_id,
    ) for r in sorted(nodes_by_id.values(), key=lambda x: (x.num, x.id))]
    edges = [schemas.CaseGraphEdge(
        source=r.from_case_id, target=r.to_case_id, relation_type=r.relation_type,
    ) for r in rels if r.from_case_id in nodes_by_id and r.to_case_id in nodes_by_id]
    return schemas.CaseGraphOut(nodes=nodes, edges=edges)
