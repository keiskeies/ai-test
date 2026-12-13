"""缺陷域 @service（D191：把 D190 裁定的 25 条可做端点接上线）。

口径来源是 `docs/2026-11-22-d190-defect-framediff.md` §4 的「可执行边界」。
本文件覆盖 24 个 @service（MS 的 `/bug/page` 与 `/bug/trash/page` 折叠成一个
`defect_list` + `recycled` 谓词，先例 = ui_case 列表）：

- 核心 10：list / create / update / get / exists / delete / batch_delete /
  batch_update / export_columns / export
- 回收站 4：restore / purge / batch_restore / batch_purge
- 关联 4：candidates / add / list / remove
- 评论 4：list / add / update / delete
- 关注 2：follow / unfollow

**主动不跟 MS 的病**（每条都在 D190 §5 有可复跑理由，这里落成代码）：
1. 写操作一律 POST + 写权限位（MS 的 follow/unfollow 是 GET + READ）。
2. 状态流转在写路径**真校验**，非法转移 409（MS 只拿边表渲染下拉框）。
3. 回收站恢复**清空** delete_user/delete_time（MS 把上一次删除留在行上）。
4. 彻底删除在一个事务里清干净三张子表（MS 只删主表，留下孤儿）。
5. 关联采用 DDL 唯一键判重（MS 代码层判重、两套口径可重复插）。

跨域取数一律**表名反射**，不 import 其他领域模块（import-linter 契约 1）：
用例候选/名称走 `CASE_TABLES`，用户名走 `APP_USER`。
"""
from __future__ import annotations

import csv
import io
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import column, func, or_, select, table
from sqlalchemy import delete as sa_delete

from app.core.errors import ApiError, Page, paginate_page
from app.core.permissions import match_perm
from app.core.registry import REGISTRY
from app.core.service import (
    ServiceResult,
    ensure_project_access,
    inbox_event,
    object_event,
    service,
)
from app.modules.defect import flow as defect_flow
from app.modules.defect import schemas
from app.modules.defect.models import (
    DEFECT_CASE_TYPES,
    Defect,
    DefectCaseLink,
    DefectComment,
    DefectCustomField,
    DefectFollower,
)
from app.shared.custom_fields import (
    CustomFieldError,
    dump_value,
    load_value,
    validate_custom_values,
)
from app.shared.filter_registry import FieldDecl, ListViewFilter, register
from app.shared.object_change import record_change
from app.shared.reorder import ReorderIn, ReorderOut, reorder_subset, sort_key

# 反射表只带本文件用到的列（抄多列 = 对不存在的列写 SQL；抄错 = 运行期才炸）。
# 断言保证词表与反射表不分叉（testplan/services.py 同款 import 期大声失败）。
CASE_TABLES = {
    "api_case": table("api_case", column("id"), column("project_id"), column("name"), column("status")),
    "scenario": table("scenario", column("id"), column("project_id"), column("name"), column("status")),
    "ui_case": table("ui_case", column("id"), column("project_id"), column("name"), column("status")),
    "adb_case": table("adb_case", column("id"), column("project_id"), column("name"), column("status")),
    "functional_case": table(
        "functional_case", column("id"), column("project_id"), column("name"), column("status")
    ),
}
assert frozenset(CASE_TABLES) == frozenset(DEFECT_CASE_TYPES), \
    "CASE_TABLES 与 DEFECT_CASE_TYPES 分叉了：" + str(sorted(CASE_TABLES))

CASE_LABELS = {
    "api_case": "接口用例",
    "scenario": "场景",
    "ui_case": "UI 用例",
    "adb_case": "ADB 用例",
    "functional_case": "功能用例",
}
APP_USER = table("app_user", column("id"), column("name"), column("account"))

# D320 事件词表（发射点侧）。值必须与 notify/models.py 的 SUBSCRIPTION_EVENTS 逐字一致，
# 但**不能 import**：契约 1 让 defect 与 notify 互不认识（两边各自登记在 independence 清单里）。
# 三份手抄（这里 / notify 的表列 / 前端 notifySubscription.ts 的 EVENTS）由
# tests/test_d320_defect_events.py 做双向相等断言钉住——枚举两端手写而无人比对，
# 迟早一端偷偷扩容而通知静默不发（第 11 道差集「同一枚举两端手写」）。
#
# 为什么没有 UPDATE：一次 PATCH 能同时动标题/优先级/标签/自定义字段，
# 「任何更新都发」会让人改一次标题挨一条外呼，用不着几天所有人就把订阅关掉——
# **通知被关掉比没有通知更糟**。D321 补的 COMMENT / ASSIGN 不违反这条：评论与换处理人
# 都是独立动作、各只有一个发射点，不与字段改写混在同一次判定里。
# 批量回收同理不发「批量」事件：一个事件一次外呼，
# 200 条缺陷发 200 封会把人当场劝退，所以批量折叠成一条摘要（见 template.render_object_event）。
DEFECT_EVENT_CREATE = "CREATE"
DEFECT_EVENT_STATUS_CHANGED = "STATUS_CHANGED"
DEFECT_EVENT_DELETED = "DELETED"
# D321 补的两个：COMMENT 是 MS 可订阅面（message_task.json BUG_TASK）里我们缺的那一个；
# ASSIGN 是有意比 MS 宽的一档——MS 只把它当站内信发给新处理人，不挂订阅。
DEFECT_EVENT_COMMENT = "COMMENT"
DEFECT_EVENT_ASSIGN = "ASSIGN"
# D331：回复评论。**不在这五个可订阅事件里**（notify/models.INBOX_ONLY_EVENTS），走
# core.inbox_event 只落被回复者一个人的盒子。放这儿而不是现场写字面量：本文件的纪律是
# 「事件名只能来自常量」（test_d320 第 8 组用「字面量不得出现在 src」那条断言钉），
# 绕过它的人让那条门失去分母。
DEFECT_EVENT_REPLY = "REPLY"

# D322 对象轴：发射点自己说清「这是哪类对象」。值必须与 notify/models.py 的
# SUBSCRIPTION_OBJECT_TYPES 成员逐字一致，同样不能 import（契约 1），由
# tests/test_d322_object_axis.py 做相等断言钉住。为什么写在域里而不在 core 留一个
# defect_event 包装：core 的口径是「只调钩子不认识 defect」，包装就得把对象名硬编码进
# 转发层——那是把唯一一处认识全部对象的地方放错了位置（真正认识对象的是 notify 的分叉表）。
OBJECT_TYPE = "DEFECT"


def _event_row(row: Defect, **extra: Any) -> dict[str, Any]:
    """事件载荷：够 notify 解接收人（created_by/handle_user_id）+ 写正文，一个字段不多。

    状态显示名（status_name/from_status_name）只在调用方**已经**握着状态图时才带
    （create/update 都 load_flow 了，回收站没有这个需要）：为渲染好看去别处补一次
    状态图读取不值当，模板的口径本来就是「缺什么不显什么」，不编标签。
    """
    return {
        "id": row.id, "num": row.num, "title": row.title, "status": row.status,
        "from_status": None, "handle_user_id": row.handle_user_id, "created_by": row.created_by,
        **extra,
    }

# D216：缺陷列表的可筛面（D47-a 三件套铺到缺陷页）。只收 defect 表上有读取方的业务列；
# 三个「轴」不进条件组：
# - `recycled` 是视图开关（与 MS 的 /bug/page 和 /bug/trash/page 折叠成同一端点同源），
#   进条件组会造出「recycled=false 的视图里再筛 recycled=true」这种自相矛盾；
# - `delete_user`/`delete_time` 只在回收站视图有意义，正常列表里恒空，做成条件就是假门；
# - `tag` / `keyword` 是顶层快捷筛选：tags 以逗号串存储，条件组只能 LIKE，
#   会复刻 D190 明令避免的「bug1 命中 bug10」；精确标签匹配留在顶层 find_in_set。
DEFECT_LIST_FILTER = ListViewFilter(
    view_type="defect",
    label="缺陷管理",
    fields={
        "num": FieldDecl(Defect.num, "number", "编号", nullable=False),
        "title": FieldDecl(Defect.title, "text", "标题", nullable=False),
        "status": FieldDecl(Defect.status, "enum", "状态", nullable=False),
        "priority": FieldDecl(Defect.priority, "enum", "优先级", nullable=False),
        # D280：来源自由文本（包含匹配）+ 严重程度四值枚举
        "source": FieldDecl(Defect.source, "text", "缺陷来源"),
        "severity": FieldDecl(Defect.severity, "enum", "严重程度"),
        "handle_user_id": FieldDecl(Defect.handle_user_id, "id", "处理人"),
        "template_id": FieldDecl(Defect.template_id, "id", "模板", nullable=False),
        "created_by": FieldDecl(Defect.created_by, "id", "创建人"),
        "updated_by": FieldDecl(Defect.updated_by, "id", "更新人"),
        "created_at": FieldDecl(Defect.created_at, "time", "创建时间", nullable=False),
        "updated_at": FieldDecl(Defect.updated_at, "time", "更新时间", nullable=False),
    },
)
register(DEFECT_LIST_FILTER)


# ══════════════════════════════ 小工具 ══════════════════════════════
def _split_tags(raw: str | None) -> list[str]:
    if not raw:
        return []
    return [t for t in (x.strip() for x in raw.split(",")) if t]


def _join_tags(tags: list[str] | None) -> str | None:
    if not tags:
        return None
    seen: list[str] = []
    for t in tags:
        if t not in seen:
            seen.append(t)
    return ",".join(seen)


def _merge_tags(raw: str | None, extra: list[str]) -> str | None:
    return _join_tags(_split_tags(raw) + list(extra))


async def _user_names(db, ids: set[str | None]) -> dict[str, str]:
    real = {i for i in ids if i}
    if not real:
        return {}
    rows = (await db.execute(select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(real)))).all()
    return {r.id: r.name for r in rows}


async def _user_exists(db, user_id: str) -> bool:
    return (await db.execute(select(APP_USER.c.id).where(APP_USER.c.id == user_id))).first() is not None


async def _defect(db, project_id: str, defect_id: str, *, include_recycled: bool = False) -> Defect:
    """按 (id, project_id) 取行；跨项目与不存在同码同文案（不泄露存在性）。"""
    row = (await db.execute(
        select(Defect).where(Defect.id == defect_id, Defect.project_id == project_id)
    )).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "缺陷不存在", 404, {"defect_id": defect_id})
    if row.recycled and not include_recycled:
        raise ApiError("not_found", "缺陷不存在（在回收站，请先恢复）", 404, {"defect_id": defect_id})
    return row


def _check_transition(flow: defect_flow.DefectFlow, old: str, new: str) -> None:
    if not flow.has(new):
        raise ApiError("invalid_status", "未知的缺陷状态：" + new, 422, {"status": new})
    if not flow.allows(old, new):
        raise ApiError("invalid_transition",
                       "缺陷状态不能从「" + flow.name_of(old) + "」直接变为「" + flow.name_of(new) + "」", 409,
                       {"from": old, "to": new, "allowed": list(flow.allowed(old))})

async def _counts(db, project_id: str, defect_ids: list[str]) -> dict[str, tuple[int, int, int]]:
    """一次批量取三组计数：关联用例 / 评论 / 关注人。返回 {defect_id: (link, comment, follower)}。"""
    if not defect_ids:
        return {}
    out: dict[str, tuple[int, int, int]] = {i: (0, 0, 0) for i in defect_ids}
    # 三组分开写而不是循环：三张模型的列类型不同，循环里 model 会被推成 type[Base]，
    # mypy 看不见 project_id/defect_id（Write 一次一处，读起来也比 zip 元组直白）。
    link_rows = (await db.execute(
        select(DefectCaseLink.defect_id, func.count()).where(
            DefectCaseLink.project_id == project_id, DefectCaseLink.defect_id.in_(defect_ids)
        ).group_by(DefectCaseLink.defect_id))).all()
    comment_rows = (await db.execute(
        select(DefectComment.defect_id, func.count()).where(
            DefectComment.project_id == project_id, DefectComment.defect_id.in_(defect_ids)
        ).group_by(DefectComment.defect_id))).all()
    follower_rows = (await db.execute(
        select(DefectFollower.defect_id, func.count()).where(
            DefectFollower.project_id == project_id, DefectFollower.defect_id.in_(defect_ids)
        ).group_by(DefectFollower.defect_id))).all()
    for did, n in link_rows:
        out[did] = (int(n), out[did][1], out[did][2])
    for did, n in comment_rows:
        out[did] = (out[did][0], int(n), out[did][2])
    for did, n in follower_rows:
        out[did] = (out[did][0], out[did][1], int(n))
    return out


async def _followed_ids(db, defect_ids: list[str], user_id: str) -> set[str]:
    if not defect_ids:
        return set()
    rows = (await db.execute(
        select(DefectFollower.defect_id).where(DefectFollower.user_id == user_id,
                                               DefectFollower.defect_id.in_(defect_ids))
    )).scalars().all()
    return set(rows)


# ══════════════════════════════ 模板 / 取号 / 自定义值 ══════════════════════════════
async def _resolve_template(ctx, project_id: str, template_id: str | None):
    """调 project_meta 的内部服务（REGISTRY 派发，不 import 领域模块）。"""
    spec = REGISTRY.get("project_template_resolve")
    assert spec is not None, "project_meta 服务未注册（main._SERVICE_MODULES 漏了？）"
    return await spec.handler(spec.model.model_validate({
        "project_id": project_id, "scene": "bug", "template_id": template_id,
    }), ctx)


async def _next_num(ctx, project_id: str) -> int:
    spec = REGISTRY.get("project_num_next")
    assert spec is not None, "取号服务未注册（main._SERVICE_MODULES 漏了？）"
    out = await spec.handler(spec.model.model_validate({
        "project_id": project_id, "scene": "bug",
    }), ctx)
    return int(out.num)


def _validate_custom(fields, values: dict | None, *, require_all: bool) -> dict:
    # 模板字段对外叫 field_id；shared 校验器统一用 id（与值表的键一致）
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


async def _load_custom_values(db, defect_ids: list[str]) -> dict[str, dict]:
    if not defect_ids:
        return {}
    rows = (await db.execute(select(DefectCustomField).where(
        DefectCustomField.defect_id.in_(defect_ids)))).scalars().all()
    out: dict[str, dict] = {i: {} for i in defect_ids}
    for r in rows:
        out.setdefault(r.defect_id, {})[r.field_id] = load_value(r.value)
    return out


async def _replace_custom_values(db, defect_id: str, project_id: str, values: dict) -> None:
    await db.execute(sa_delete(DefectCustomField).where(DefectCustomField.defect_id == defect_id))
    for fid, v in values.items():
        db.add(DefectCustomField(defect_id=defect_id, field_id=fid, project_id=project_id,
                                 value=dump_value(v)))


def _out(row: Defect, names: dict[str, str], counts: tuple[int, int, int], followed: bool,
         custom_fields: dict | None = None) -> schemas.DefectOut:
    link, comment, follower = counts
    return schemas.DefectOut(
        id=row.id, num=row.num, project_id=row.project_id, template_id=row.template_id,
        title=row.title, description=row.description,
        status=row.status, priority=row.priority, handle_user_id=row.handle_user_id,
        source=row.source, severity=row.severity,
        handle_user_name=names.get(row.handle_user_id or ""), tags=_split_tags(row.tags),
        custom_fields=custom_fields or {},
        recycled=row.recycled, created_by=row.created_by,
        created_by_name=names.get(row.created_by or ""), updated_by=row.updated_by,
        updated_by_name=names.get(row.updated_by or ""),
        created_at=schemas.iso(row.created_at), updated_at=schemas.iso(row.updated_at),
        delete_user=row.delete_user, delete_user_name=names.get(row.delete_user or ""),
        delete_time=schemas.iso(row.delete_time), link_count=link, comment_count=comment,
        follower_count=follower, followed=followed,
    )


async def _out_one(db, row: Defect, ctx_user: str) -> schemas.DefectOut:
    counts = (await _counts(db, row.project_id, [row.id])).get(row.id, (0, 0, 0))
    followed = row.id in await _followed_ids(db, [row.id], ctx_user)
    names = await _user_names(db, {row.handle_user_id, row.created_by, row.updated_by, row.delete_user})
    custom = (await _load_custom_values(db, [row.id])).get(row.id, {})
    return _out(row, names, counts, followed, custom)


# ══════════════════════════════ 核心 CRUD ══════════════════════════════
@service(
    perm="defect:defect:read", effect="read", name="defect_list",
    description="列出项目缺陷（页码分页；recycled=true 看回收站；支持状态/优先级/处理人/标签/关键词/我关注的）",
    http={"method": "GET", "path": "/defects", "tags": ["defect"]},
)
async def defect_list(payload: schemas.DefectListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:read")
    assert ctx.db is not None
    stmt = select(Defect).where(Defect.project_id == payload.project_id,
                                Defect.recycled.is_(payload.recycled),
                                # D216：高级搜索条件与项目/回收站轴并行 AND；OR 组自带括号，
                                # 不会把 project_id 或 recycled 谓词吃进 OR 里。
                                DEFECT_LIST_FILTER.parse(payload.filter))
    if payload.status:
        stmt = stmt.where(Defect.status == payload.status)
    if payload.priority:
        stmt = stmt.where(Defect.priority == payload.priority)
    if payload.handle_user_id:
        stmt = stmt.where(Defect.handle_user_id == payload.handle_user_id)
    if payload.template_id:
        stmt = stmt.where(Defect.template_id == payload.template_id)
    if payload.tag:
        # 逗号分隔存储 → find_in_set 做精确标签匹配（like '%tag%' 会把 bug1 命中 bug10）
        stmt = stmt.where(func.find_in_set(payload.tag, Defect.tags) > 0)
    if payload.keyword:
        kw = "%" + payload.keyword.replace("%", "\\%").replace("_", "\\_") + "%"
        stmt = stmt.where(or_(Defect.title.like(kw), Defect.description.like(kw)))
    if payload.followed_by_me:
        stmt = stmt.where(Defect.id.in_(
            select(DefectFollower.defect_id).where(DefectFollower.user_id == ctx.user_id)
        ))
    # 2026-12-11：正常列表按手工顺序（sort=0 排最后），未排过时创建时间倒序原样；
    # 回收站仍按删除时间倒序（手工顺序对墓碑没有意义，也不摆拖拽把手）。
    if payload.recycled:
        stmt = stmt.order_by(Defect.delete_time.desc(), Defect.id.desc())
    else:
        stmt = stmt.order_by(*sort_key(Defect), Defect.created_at.desc(), Defect.id.desc())
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    rows = page.items
    ids = [r.id for r in rows]
    counts = await _counts(ctx.db, payload.project_id, ids)
    followed = await _followed_ids(ctx.db, ids, ctx.user_id)
    names = await _user_names(ctx.db, {r.handle_user_id for r in rows} | {r.created_by for r in rows}
                             | {r.updated_by for r in rows} | {r.delete_user for r in rows})
    custom = await _load_custom_values(ctx.db, ids)
    return Page(items=[_out(r, names, counts.get(r.id, (0, 0, 0)), r.id in followed,
                            custom.get(r.id, {})) for r in rows],
                next_cursor=None, total=page.total)


@service(
    perm="defect:defect:create", effect="write", name="defect_create",
    description="新建缺陷（默认落状态图起始态，可显式指定图中状态；标题 1-255；标签去重；处理人可为空）",
    http={"method": "POST", "path": "/defects", "tags": ["defect"], "status": 201},
)
async def defect_create(payload: schemas.DefectCreateIn, ctx) -> schemas.DefectOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:create")
    assert ctx.db is not None
    if payload.handle_user_id is not None and not await _user_exists(ctx.db, payload.handle_user_id):
        raise ApiError("unknown_user", "处理人不存在", 422, {"handle_user_id": payload.handle_user_id})
    resolved = await _resolve_template(ctx, payload.project_id, payload.template_id)
    values = _validate_custom(resolved.fields, payload.custom_fields, require_all=True)
    num = await _next_num(ctx, payload.project_id)
    flow = await defect_flow.load_flow(ctx.db, payload.project_id)
    # D289：表单可带状态；不指定就落起始态，指定了必须是这张图里真有的 key。
    status = payload.status or flow.start_key
    if not flow.has(status):
        raise ApiError("invalid_status", "未知的缺陷状态：" + status, 422, {"status": status})
    row = Defect(project_id=payload.project_id, num=num, template_id=resolved.template_id,
                 title=payload.title, description=payload.description,
                 status=status, priority=payload.priority,
                 source=payload.source, severity=payload.severity,
                 handle_user_id=payload.handle_user_id, tags=_join_tags(payload.tags),
                 recycled=False, created_by=ctx.user_id, updated_by=ctx.user_id)
    ctx.db.add(row)
    await ctx.db.flush()
    await _replace_custom_values(ctx.db, row.id, payload.project_id, values)
    await ctx.db.commit()
    # D320 发射点：commit 之后才发（缺陷已成立是通知的前提，不是侥幸躲过的竞态）。
    # 返回值不读、不参与响应——通知失败不改写「缺陷已建」这个事实（口径见 core.object_event）。
    await object_event(ctx.db, project_id=row.project_id, object_type=OBJECT_TYPE,
                       event=DEFECT_EVENT_CREATE, operator_id=ctx.user_id,
                       objects=[_event_row(row, status_name=flow.name_of(row.status))])
    return await _out_one(ctx.db, row, ctx.user_id)


@service(
    perm="defect:defect:update", effect="write", name="defect_sort",
    description="列表拖拽排序（ids 的先后即这些行在列表里的新顺序；只含本次可见的行）",
    http={"method": "POST", "path": "/defects/sort", "tags": ["defect"], "status": 200},
)
async def defect_sort(payload: ReorderIn, ctx) -> ReorderOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:update")
    assert ctx.db is not None
    updated = await reorder_subset(
        ctx.db, Defect,
        (Defect.project_id == payload.project_id, Defect.recycled.is_(False)),
        payload.ids)
    return ReorderOut(updated=updated)


@service(
    perm="defect:defect:update", effect="write", name="defect_update",
    description="更新缺陷（PATCH；改状态必须过状态图，非法转移 409；tags=[] 清空）",
    http={"method": "PATCH", "path": "/defects/{defect_id}", "tags": ["defect"]},
)
async def defect_update(payload: schemas.DefectUpdateIn, ctx) -> schemas.DefectOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:update")
    assert ctx.db is not None
    row = await _defect(ctx.db, payload.project_id, payload.defect_id)
    # D320：旧状态在动手**之前**取快照——下面 row.status 会被改写，届时再读 ORM 属性只会
    # 拿到新值。「状态真变了吗」这个问题必须趁旧值还在的时候问，否则要么漏发（读到自己
    # 写的新值，永远判「没变」）要么错发（拿起始态当旧值）。显示名同理在这里定：
    # flow 只在带 status 的分支才 load，不为渲染专门多读一次状态图。
    from_status = row.status
    from_status_name: str | None = None
    to_status_name: str | None = None
    # D321：处理人旧值同样要趁改写之前取快照，理由与 from_status 同一句话。分开发两条
    # 事件（而不是与状态合成一条「更新」）是 D320 定下的窄口径：一条事件只说一件事。
    from_handle_user_id = row.handle_user_id
    # D344：对象变更时间线（台账 §141）——旧值必须在动手**之前**全量快照，理由与
    # from_status 同句。下面逐字段比对、只收「真变了」的进 changes；没改任何东西的
    # 保存不往时间线塞空流水（record_change 对空 changes 返回 0、不落行）。
    from_title, from_description, from_priority = row.title, row.description, row.priority
    from_source, from_severity = row.source, row.severity
    from_tags, from_template_id = row.tags, row.template_id
    changes: list[dict] = []
    if payload.title is not None and payload.title != from_title:
        changes.append({"field": "title", "from": from_title, "to": payload.title})
    if payload.description_set and payload.description != from_description:
        changes.append({"field": "description", "from": from_description, "to": payload.description})
    if payload.priority is not None and payload.priority != from_priority:
        changes.append({"field": "priority", "from": from_priority, "to": payload.priority})
    if payload.source_set and payload.source != from_source:
        changes.append({"field": "source", "from": from_source, "to": payload.source})
    if payload.severity_set and payload.severity != from_severity:
        changes.append({"field": "severity", "from": from_severity, "to": payload.severity})
    if payload.handle_user_set and payload.handle_user_id != from_handle_user_id:
        changes.append({"field": "handle_user_id", "from": from_handle_user_id, "to": payload.handle_user_id})
    if payload.status is not None and payload.status != from_status:
        changes.append({"field": "status", "from": from_status, "to": payload.status})
    if payload.tags is not None:
        new_tags = _join_tags(payload.tags)
        if new_tags != from_tags:
            changes.append({"field": "tags", "from": from_tags, "to": new_tags})
    if payload.title is not None:
        row.title = payload.title
    if payload.description_set:
        row.description = payload.description
    if payload.priority is not None:
        row.priority = payload.priority
    # D280：三态用 *_set 哨兵（不带 = 不改；带 null = 清空）。
    if payload.source_set:
        row.source = payload.source
    if payload.severity_set:
        row.severity = payload.severity
    if payload.handle_user_set:
        if payload.handle_user_id is not None and not await _user_exists(ctx.db, payload.handle_user_id):
            raise ApiError("unknown_user", "处理人不存在", 422, {"handle_user_id": payload.handle_user_id})
        row.handle_user_id = payload.handle_user_id
    if payload.status is not None:
        flow = await defect_flow.load_flow(ctx.db, payload.project_id)
        _check_transition(flow, row.status, payload.status)
        row.status = payload.status
        from_status_name = flow.name_of(from_status)
        to_status_name = flow.name_of(payload.status)
    if payload.tags is not None:
        row.tags = _join_tags(payload.tags)
    if payload.template_id is not None or payload.custom_fields is not None:
        current = (await _load_custom_values(ctx.db, [row.id])).get(row.id, {})
        target_tid = payload.template_id or row.template_id
        resolved = await _resolve_template(ctx, payload.project_id, target_tid)
        if resolved.template_id != row.template_id:
            # 换模板：旧值只保留新模板仍有的字段，其余按新模板必填规则重新校验
            allowed = {f.field_id for f in resolved.fields}
            current = {k: v for k, v in current.items() if k in allowed}
        incoming = current if payload.custom_fields is None else payload.custom_fields
        values = _validate_custom(resolved.fields, incoming, require_all=True)
        await _replace_custom_values(ctx.db, row.id, payload.project_id, values)
        row.template_id = resolved.template_id
        if resolved.template_id != from_template_id:
            changes.append({"field": "template_id", "from": from_template_id, "to": resolved.template_id})
    row.updated_by = ctx.user_id
    # D344：变更流水与缺陷本体同事务落库（调用方 commit 一并提交）；actor 记当前操作人。
    await record_change(
        ctx.db, project_id=row.project_id, object_type="defect", object_id=row.id,
        action="defect_update", changes=changes or None, actor_id=ctx.user_id,
    )
    await ctx.db.commit()
    # D320 发射点：只有状态**真的**换了才发。`payload.status` 带了和当前一样的值很常见
    # （表单原样送回），而状态图对 from==to 的自环是放行的——若按「请求带了 status 就发」写，
    # 一次只改标题的保存会顺带发一条状态通知，那正是 D320 立「三条事件」时要堵的洞。
    if row.status != from_status:
        await object_event(ctx.db, project_id=row.project_id, object_type=OBJECT_TYPE,
                           event=DEFECT_EVENT_STATUS_CHANGED,
                           operator_id=ctx.user_id,
                           objects=[_event_row(row, status_name=to_status_name,
                                           from_status=from_status,
                                           from_status_name=from_status_name)])
    # D321 发射点：处理人**真的换了人**才发 ASSIGN，判据与上面同形（MS 同判据，取证
    # BugService.java:1076-1078 `!equals(originalBug.getHandleUser(), bug.getHandleUser())`）。
    # 清空处理人（handle_user_set + null）也算一次分配吗？算：接手的人没了，创建人需要知道。
    # 但收件人这时解不出 PROCESSOR——subscription_hooks 按「解不出人就不发」的既有口径
    # 处理（口径③），不为本事件另开一条兜底路径。
    if row.handle_user_id != from_handle_user_id:
        await object_event(ctx.db, project_id=row.project_id, object_type=OBJECT_TYPE,
                           event=DEFECT_EVENT_ASSIGN,
                           operator_id=ctx.user_id, objects=[_event_row(row)])
    return await _out_one(ctx.db, row, ctx.user_id)


# ══════════════════════════════ 状态流转配置（D267）══════════════════════════
def _flow_out(project_id: str, flow: defect_flow.DefectFlow) -> schemas.DefectFlowOut:
    return schemas.DefectFlowOut(
        project_id=project_id,
        customized=flow.customized,
        source=flow.source,
        start_key=flow.start_key,
        statuses=[schemas.DefectFlowStatusOut(key=s.key, name=s.name, is_start=s.is_start, is_end=s.is_end)
                  for s in flow.statuses],
        transitions=[schemas.DefectFlowEdgeOut(from_key=frm, to_key=to)
                     for frm, tos in flow.edges.items() for to in tos],
    )


@service(
    perm="defect:defect:read", effect="read", name="defect_flow_get",
    description="项目的缺陷状态图（未定制时回落内置默认图，customized=false）",
    http={"method": "GET", "path": "/defect-statuses", "tags": ["defect"]},
    tool=False,
)
async def defect_flow_get(payload: schemas.DefectFlowGetIn, ctx) -> schemas.DefectFlowOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:read")
    assert ctx.db is not None
    return _flow_out(payload.project_id, await defect_flow.load_flow(ctx.db, payload.project_id))


@service(
    perm="defect:flow:manage", effect="write", name="defect_flow_save",
    description="整份替换项目的缺陷状态图（恰好一个起始态；删仍在用的状态 409）",
    http={"method": "POST", "path": "/defect-statuses", "tags": ["defect"]},
    tool=False,
)
async def defect_flow_save(payload: schemas.DefectFlowIn, ctx) -> schemas.DefectFlowOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:flow:manage")
    assert ctx.db is not None
    flow = await defect_flow.save_flow(
        ctx.db, payload.project_id,
        [(s.key, s.name, s.is_start, s.is_end) for s in payload.statuses],
        [(e.from_key, e.to_key) for e in payload.transitions],
    )
    await ctx.db.commit()
    return _flow_out(payload.project_id, flow)


@service(
    perm="defect:flow:manage", effect="destructive", name="defect_flow_reset",
    description="清空项目的状态图定制，回到内置默认图",
    http={"method": "POST", "path": "/defect-statuses/reset", "tags": ["defect"]},
    tool=False,
)
async def defect_flow_reset(payload: schemas.DefectFlowResetIn, ctx) -> schemas.DefectFlowOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:flow:manage")
    assert ctx.db is not None
    await defect_flow.reset_flow(ctx.db, payload.project_id)
    await ctx.db.commit()
    return _flow_out(payload.project_id, await defect_flow.load_flow(ctx.db, payload.project_id))


# ══════════════════════ 组织级状态流模板（D271）══════════════════════
# 与 MS 的 OrganizationStatusFlowSetting 对齐：模板不复制到项目，改模板对「未自定义」的
# 项目立即生效（优先级 项目 > 组织 > 内置默认，见 flow.py 头注释）。
# 授权不在静态位上：`_require_org_defect_manage` 经 REGISTRY 调 iam 的 `org_cap_check`，
# 由它判定系统管理员 / ORG_ADMIN / 持 `system:org:defect:manage` 的组员——本模块不 import iam。
def _org_flow_out(org_id: str, flow: defect_flow.DefectFlow | None) -> schemas.OrgDefectFlowOut:
    f = defect_flow.DEFAULT_FLOW if flow is None else flow
    return schemas.OrgDefectFlowOut(
        org_id=org_id,
        customized=flow is not None,
        start_key=f.start_key,
        statuses=[schemas.DefectFlowStatusOut(key=s.key, name=s.name, is_start=s.is_start, is_end=s.is_end)
                  for s in f.statuses],
        transitions=[schemas.DefectFlowEdgeOut(from_key=frm, to_key=to)
                     for frm, tos in f.edges.items() for to in tos],
    )


async def _require_org_defect_manage(ctx, org_id: str) -> None:
    spec = REGISTRY.get("org_cap_check")
    assert spec is not None, "iam 的 org_cap_check 未注册"
    await spec.handler(spec.model.model_validate({
        "org_id": org_id, "cap": "system:org:defect:manage",
    }), ctx)


@service(
    perm="system:org:read", effect="read", name="defect_org_flow_get",
    description="组织的缺陷状态流模板（没建模板时回内置默认图，customized=false）",
    http={"method": "POST", "path": "/system/orgs/defect-flow/get", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def defect_org_flow_get(payload: schemas.OrgDefectFlowGetIn, ctx) -> schemas.OrgDefectFlowOut:
    await _require_org_defect_manage(ctx, payload.org_id)
    assert ctx.db is not None
    return _org_flow_out(payload.org_id, await defect_flow.load_org_flow(ctx.db, payload.org_id))


@service(
    perm="system:org:update", effect="write", name="defect_org_flow_save",
    description="整份替换组织的缺陷状态流模板（影响所有未自定义状态流的项目）",
    http={"method": "POST", "path": "/system/orgs/defect-flow/save", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def defect_org_flow_save(payload: schemas.OrgDefectFlowIn, ctx) -> schemas.OrgDefectFlowOut:
    await _require_org_defect_manage(ctx, payload.org_id)
    assert ctx.db is not None
    flow = await defect_flow.save_org_flow(
        ctx.db, payload.org_id,
        [(s.key, s.name, s.is_start, s.is_end) for s in payload.statuses],
        [(e.from_key, e.to_key) for e in payload.transitions],
    )
    await ctx.db.commit()
    return _org_flow_out(payload.org_id, flow)


@service(
    perm="system:org:update", effect="destructive", name="defect_org_flow_reset",
    description="删除组织的状态流模板，继承它的项目回落内置默认图",
    http={"method": "POST", "path": "/system/orgs/defect-flow/reset", "tags": ["system"]},
    tool=False, dynamic_perm=True,
)
async def defect_org_flow_reset(payload: schemas.OrgDefectFlowResetIn, ctx) -> schemas.OrgDefectFlowOut:
    await _require_org_defect_manage(ctx, payload.org_id)
    assert ctx.db is not None
    await defect_flow.reset_org_flow(ctx.db, payload.org_id)
    await ctx.db.commit()
    return _org_flow_out(payload.org_id, await defect_flow.load_org_flow(ctx.db, payload.org_id))


@service(
    perm="defect:defect:read", effect="read", name="defect_get",
    description="缺陷详情（含计数与当前用户是否关注）",
    http={"method": "GET", "path": "/defects/{defect_id}", "tags": ["defect"]},
)
async def defect_get(payload: schemas.DefectGetIn, ctx) -> schemas.DefectOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:read")
    assert ctx.db is not None
    row = await _defect(ctx.db, payload.project_id, payload.defect_id)
    return await _out_one(ctx.db, row, ctx.user_id)


@service(
    perm="defect:defect:read", effect="read", name="defect_exists",
    description="缺陷存在性探测（回收站里的也算存在）",
    http={"method": "GET", "path": "/defects/{defect_id}/exists", "tags": ["defect"]},
)
async def defect_exists(payload: schemas.DefectGetIn, ctx) -> schemas.DefectExistsOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:read")
    assert ctx.db is not None
    found = (await ctx.db.execute(
        select(Defect.id).where(Defect.id == payload.defect_id, Defect.project_id == payload.project_id)
    )).first()
    return schemas.DefectExistsOut(exists=found is not None)


@service(
    perm="defect:defect:delete", effect="destructive", name="defect_delete",
    description="把缺陷放入回收站（软删；工作流状态保持不变）",
    http={"method": "POST", "path": "/defects/{defect_id}/delete", "tags": ["defect"]},
)
async def defect_delete(payload: schemas.DefectDeleteIn, ctx) -> schemas.DefectBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:delete")
    assert ctx.db is not None
    row = await _defect(ctx.db, payload.project_id, payload.defect_id)
    row.recycled = True
    row.delete_user = ctx.user_id
    row.delete_time = datetime.now(UTC)
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    # D320 发射点：进回收站 = DELETED。彻底删除（purge）与恢复**不发**——前者是回收站里
    # 的清库动作（订阅者早已被「进回收站」通知过一次），后者方向相反而词表里没有对应事件，
    # 硬套 DELETED 就是在骗订阅者。恢复要不要通知待 D320-next 裁（记在 parity 文档）。
    await object_event(ctx.db, project_id=row.project_id, object_type=OBJECT_TYPE,
                       event=DEFECT_EVENT_DELETED, operator_id=ctx.user_id,
                       objects=[_event_row(row)])
    return schemas.DefectBatchOut(ok=True, affected=1)


@service(
    perm="defect:defect:delete", effect="destructive", name="defect_batch_delete",
    description="批量放入回收站（只影响未回收的缺陷；不存在的 id 静默忽略）",
    http={"method": "POST", "path": "/defects/batch-delete", "tags": ["defect"]},
    tool=False,
)
async def defect_batch_delete(payload: schemas.DefectBatchIn, ctx) -> schemas.DefectBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:delete")
    assert ctx.db is not None
    rows = (await ctx.db.execute(
        select(Defect).where(Defect.project_id == payload.project_id,
                             Defect.id.in_(payload.defect_ids), Defect.recycled.is_(False))
    )).scalars().all()
    now = datetime.now(UTC)
    for row in rows:
        row.recycled = True
        row.delete_user = ctx.user_id
        row.delete_time = now
        row.updated_by = ctx.user_id
    await ctx.db.commit()
    # D320 发射点：一批 = **一条**事件载荷（一条通知），不是逐条各发一封。
    # 200 条发 200 封会把人当场劝退（关掉订阅比不订阅更糟），而"只发第一条 + 提示还有 199 条"
    # 会让人漏掉后面 199 个真实存在的缺陷——模板拿到列表就整行列出（正文长度由模板负责）。
    # rows 为空（id 全是已回收/不存在的）时不发：没有任何东西发生变化。
    if rows:
        await object_event(ctx.db, project_id=payload.project_id, object_type=OBJECT_TYPE,
                           event=DEFECT_EVENT_DELETED, operator_id=ctx.user_id,
                           objects=[_event_row(r) for r in rows])
    return schemas.DefectBatchOut(ok=True, affected=len(rows))


@service(
    perm="defect:defect:update", effect="write", name="defect_batch_update",
    description="批量编辑标签（add_tags 追加去重 / clear_tags 清空 / replace_tags 覆盖）",
    http={"method": "POST", "path": "/defects/batch-update", "tags": ["defect"]},
    tool=False,
)
async def defect_batch_update(payload: schemas.DefectBatchUpdateIn, ctx) -> schemas.DefectBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:update")
    assert ctx.db is not None
    rows = (await ctx.db.execute(
        select(Defect).where(Defect.project_id == payload.project_id,
                             Defect.id.in_(payload.defect_ids), Defect.recycled.is_(False))
    )).scalars().all()
    for row in rows:
        if payload.action == "clear_tags":
            row.tags = None
        elif payload.action == "add_tags":
            row.tags = _merge_tags(row.tags, payload.tags)
        else:
            row.tags = _join_tags(payload.tags)
        row.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.DefectBatchOut(ok=True, affected=len(rows))


# ══════════════════════════════ 回收站 ══════════════════════════════
@service(
    perm="defect:defect:update", effect="write", name="defect_restore",
    description="从回收站恢复缺陷（清空删除人/删除时间；工作流状态不受影响）",
    http={"method": "POST", "path": "/defects/{defect_id}/restore", "tags": ["defect"]},
)
async def defect_restore(payload: schemas.DefectGetIn, ctx) -> schemas.DefectOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:update")
    assert ctx.db is not None
    row = await _defect(ctx.db, payload.project_id, payload.defect_id, include_recycled=True)
    if not row.recycled:
        raise ApiError("not_recycled", "缺陷不在回收站", 404, {"defect_id": payload.defect_id})
    row.recycled = False
    row.delete_user = None
    row.delete_time = None
    row.updated_by = ctx.user_id
    await ctx.db.commit()
    return await _out_one(ctx.db, row, ctx.user_id)


async def _purge_one(db, row: Defect, ctx) -> None:
    """彻底删除 + 四张子表/附件链接清理（D190 §5 第 3 条：MS 只删主表，留下孤儿）。"""
    await db.execute(sa_delete(DefectCaseLink).where(DefectCaseLink.defect_id == row.id))
    await db.execute(sa_delete(DefectComment).where(DefectComment.defect_id == row.id))
    await db.execute(sa_delete(DefectFollower).where(DefectFollower.defect_id == row.id))
    await db.execute(sa_delete(DefectCustomField).where(DefectCustomField.defect_id == row.id))
    spec = REGISTRY.get("file_target_purge")
    assert spec is not None, "filelib 服务未注册"
    await spec.handler(spec.model.model_validate({
        "project_id": row.project_id, "target_type": "bug", "target_id": row.id,
    }), ctx)
    await db.delete(row)


@service(
    perm="defect:defect:delete", effect="destructive", name="defect_purge",
    description="彻底删除回收站中的缺陷（物理删除并清空关联/评论/关注/自定义值；须逐字确认标题）",
    http={"method": "POST", "path": "/defects/{defect_id}/purge", "tags": ["defect"]},
    tool=False,
)
async def defect_purge(payload: schemas.DefectPurgeIn, ctx) -> schemas.DefectBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:delete")
    assert ctx.db is not None
    row = await _defect(ctx.db, payload.project_id, payload.defect_id, include_recycled=True)
    if not row.recycled:
        raise ApiError("not_recycled", "只能彻底删除回收站里的缺陷：请先放入回收站", 409,
                       {"defect_id": row.id})
    if payload.confirm_title != row.title:
        raise ApiError("title_mismatch", "确认标题与缺陷标题不一致，未删除", 409,
                       {"defect_id": row.id})
    await _purge_one(ctx.db, row, ctx)
    await ctx.db.commit()
    return schemas.DefectBatchOut(ok=True, affected=1)


@service(
    perm="defect:defect:update", effect="write", name="defect_batch_restore",
    description="批量恢复回收站中的缺陷",
    http={"method": "POST", "path": "/defects/batch-restore", "tags": ["defect"]},
    tool=False,
)
async def defect_batch_restore(payload: schemas.DefectBatchIn, ctx) -> schemas.DefectBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:update")
    assert ctx.db is not None
    rows = (await ctx.db.execute(
        select(Defect).where(Defect.project_id == payload.project_id,
                             Defect.id.in_(payload.defect_ids), Defect.recycled.is_(True))
    )).scalars().all()
    for row in rows:
        row.recycled = False
        row.delete_user = None
        row.delete_time = None
        row.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.DefectBatchOut(ok=True, affected=len(rows))


@service(
    perm="defect:defect:delete", effect="destructive", name="defect_batch_purge",
    description="批量彻底删除回收站中的缺陷（不可恢复）",
    http={"method": "POST", "path": "/defects/batch-purge", "tags": ["defect"]},
    tool=False,
)
async def defect_batch_purge(payload: schemas.DefectBatchIn, ctx) -> schemas.DefectBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:delete")
    assert ctx.db is not None
    rows = (await ctx.db.execute(
        select(Defect).where(Defect.project_id == payload.project_id,
                             Defect.id.in_(payload.defect_ids), Defect.recycled.is_(True))
    )).scalars().all()
    for row in rows:
        await _purge_one(ctx.db, row, ctx)
    await ctx.db.commit()
    return schemas.DefectBatchOut(ok=True, affected=len(rows))


# ══════════════════════════════ 关联用例 ══════════════════════════════
async def _case_map(db, project_id: str, pairs: set[tuple[str, str]]) -> dict[tuple[str, str], str]:
    """按类型批量取用例名。返回 {(case_type, case_id): name}；对象不存在则键缺失。"""
    out: dict[tuple[str, str], str] = {}
    by_type: dict[str, set[str]] = {}
    for t, i in pairs:
        by_type.setdefault(t, set()).add(i)
    for t, ids in by_type.items():
        tbl = CASE_TABLES[t]
        rows = (await db.execute(select(tbl.c.id, tbl.c.name).where(
            tbl.c.project_id == project_id, tbl.c.id.in_(ids)))).all()
        for r in rows:
            out[(t, r.id)] = r.name
    return out


@service(
    perm="defect:defect:read", effect="read", name="defect_link_list",
    description="列出缺陷关联的用例（对象被删后保留关联行并标 case_exists=false）",
    http={"method": "GET", "path": "/defects/{defect_id}/case-links", "tags": ["defect"]},
)
async def defect_link_list(payload: schemas.DefectLinkListIn, ctx) -> schemas.DefectLinkListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:read")
    assert ctx.db is not None
    await _defect(ctx.db, payload.project_id, payload.defect_id, include_recycled=True)
    rows = (await ctx.db.execute(
        select(DefectCaseLink).where(DefectCaseLink.project_id == payload.project_id,
                                     DefectCaseLink.defect_id == payload.defect_id)
        .order_by(DefectCaseLink.created_at, DefectCaseLink.id)
    )).scalars().all()
    names = await _case_map(ctx.db, payload.project_id, {(r.case_type, r.case_id) for r in rows})
    items = [schemas.DefectLinkOut(
        id=r.id, defect_id=r.defect_id, case_type=r.case_type, case_id=r.case_id,
        case_name=names.get((r.case_type, r.case_id)),
        case_exists=(r.case_type, r.case_id) in names,
        created_by=r.created_by, created_at=schemas.iso(r.created_at),
    ) for r in rows]
    return schemas.DefectLinkListOut(items=items, total=len(items))


@service(
    perm="defect:link:update", effect="write", name="defect_link_add",
    description="批量关联用例（case_type 取 DEFECT_CASE_TYPES；重复关联跳过）",
    http={"method": "POST", "path": "/defect-links", "tags": ["defect"], "status": 201},
)
async def defect_link_add(payload: schemas.DefectLinkAddIn, ctx) -> schemas.DefectLinkAddOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:link:update")
    assert ctx.db is not None
    await _defect(ctx.db, payload.project_id, payload.defect_id)
    tbl = CASE_TABLES[payload.case_type]
    found = set((await ctx.db.execute(select(tbl.c.id).where(
        tbl.c.project_id == payload.project_id, tbl.c.id.in_(payload.case_ids)))).scalars().all())
    missing = [i for i in payload.case_ids if i not in found]
    if missing:
        raise ApiError("unknown_case", "有 " + str(len(missing)) + " 个用例不存在或不属于本项目",
                       422, {"case_type": payload.case_type, "missing": missing})
    # 请求体自身的重复先去重：同一个事务里插两条相同唯一键会在 flush 时撞 DDL 唯一键，
    # 那不是「重复关联跳过」的语义（跳过的是库里已有的），而是调用方把同一对写了两遍。
    unique_ids = list(dict.fromkeys(payload.case_ids))
    existing = set((await ctx.db.execute(select(DefectCaseLink.case_id).where(
        DefectCaseLink.defect_id == payload.defect_id,
        DefectCaseLink.case_type == payload.case_type,
        DefectCaseLink.case_id.in_(unique_ids)))).scalars().all())
    created = 0
    for cid in unique_ids:
        if cid in existing:
            continue
        ctx.db.add(DefectCaseLink(project_id=payload.project_id, defect_id=payload.defect_id,
                                  case_id=cid, case_type=payload.case_type, created_by=ctx.user_id))
        created += 1
    await ctx.db.commit()
    return schemas.DefectLinkAddOut(created=created, skipped=len(payload.case_ids) - created)


@service(
    perm="defect:link:update", effect="write", name="defect_link_remove",
    description="取消一条用例关联（硬删）",
    http={"method": "POST", "path": "/defect-links/{link_id}/delete", "tags": ["defect"]},
)
async def defect_link_remove(payload: schemas.DefectLinkRemoveIn, ctx) -> schemas.DefectBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:link:update")
    assert ctx.db is not None
    link = (await ctx.db.execute(
        select(DefectCaseLink).where(DefectCaseLink.id == payload.link_id,
                                     DefectCaseLink.project_id == payload.project_id,
                                     DefectCaseLink.defect_id == payload.defect_id)
    )).scalar_one_or_none()
    if link is None:
        raise ApiError("not_found", "关联不存在", 404, {"link_id": payload.link_id})
    await ctx.db.delete(link)
    await ctx.db.commit()
    return schemas.DefectBatchOut(ok=True, affected=1)


@service(
    perm="defect:defect:read", effect="read", name="defect_link_candidates",
    description="候选用例（按类型列未关联的用例，支持关键词；供关联弹窗）",
    http={"method": "GET", "path": "/defect-link-candidates", "tags": ["defect"]},
)
async def defect_link_candidates(payload: schemas.DefectLinkCandidateIn, ctx) -> schemas.DefectCaseOptionOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:read")
    assert ctx.db is not None
    await _defect(ctx.db, payload.project_id, payload.defect_id, include_recycled=True)
    tbl = CASE_TABLES[payload.case_type]
    linked = select(DefectCaseLink.case_id).where(DefectCaseLink.defect_id == payload.defect_id,
                                                  DefectCaseLink.case_type == payload.case_type)
    stmt = select(tbl.c.id, tbl.c.name, tbl.c.status).where(
        tbl.c.project_id == payload.project_id,
        tbl.c.status == "normal",
        tbl.c.id.not_in(linked),
    ).order_by(tbl.c.name)
    if payload.keyword:
        kw = "%" + payload.keyword.replace("%", "\\%").replace("_", "\\_") + "%"
        stmt = stmt.where(tbl.c.name.like(kw))
    page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    return schemas.DefectCaseOptionOut(
        items=[schemas.DefectCaseOption(id=r.id, name=r.name, status=r.status) for r in page.items],
        total=page.total or 0,
    )


# ══════════════════════════════ 评论 ══════════════════════════════
@service(
    perm="defect:defect:read", effect="read", name="defect_comment_list",
    description="缺陷评论（两层嵌套：顶层带 children）",
    http={"method": "GET", "path": "/defects/{defect_id}/comments", "tags": ["defect"]},
)
async def defect_comment_list(payload: schemas.DefectCommentListIn, ctx) -> schemas.DefectCommentListOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:read")
    assert ctx.db is not None
    await _defect(ctx.db, payload.project_id, payload.defect_id, include_recycled=True)
    rows = (await ctx.db.execute(
        select(DefectComment).where(DefectComment.project_id == payload.project_id,
                                    DefectComment.defect_id == payload.defect_id)
        .order_by(DefectComment.created_at, DefectComment.id)
    )).scalars().all()
    names = await _user_names(ctx.db, {r.created_by for r in rows} | {r.reply_user_id for r in rows})
    nodes = {r.id: schemas.DefectCommentOut(
        id=r.id, defect_id=r.defect_id, parent_id=r.parent_id, content=r.content,
        reply_user_id=r.reply_user_id, reply_user_name=names.get(r.reply_user_id or ""),
        created_by=r.created_by, created_by_name=names.get(r.created_by),
        created_at=schemas.iso(r.created_at), updated_at=schemas.iso(r.updated_at),
    ) for r in rows}
    roots: list[schemas.DefectCommentOut] = []
    for r in rows:
        node = nodes[r.id]
        if r.parent_id and r.parent_id in nodes:
            nodes[r.parent_id].children.append(node)
        else:
            roots.append(node)
    return schemas.DefectCommentListOut(items=roots, total=len(rows))


@service(
    perm="defect:defect:comment", effect="write", name="defect_comment_add",
    description="新增评论（parent_id 指向顶层评论时成为回复）",
    http={"method": "POST", "path": "/defects/{defect_id}/comments", "tags": ["defect"], "status": 201},
)
async def defect_comment_add(payload: schemas.DefectCommentAddIn, ctx) -> schemas.DefectCommentOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:comment")
    assert ctx.db is not None
    defect = await _defect(ctx.db, payload.project_id, payload.defect_id)
    reply_user: str | None = None
    if payload.parent_id:
        parent = (await ctx.db.execute(
            select(DefectComment).where(DefectComment.id == payload.parent_id,
                                        DefectComment.project_id == payload.project_id,
                                        DefectComment.defect_id == payload.defect_id)
        )).scalar_one_or_none()
        if parent is None:
            raise ApiError("not_found", "父评论不存在", 404, {"parent_id": payload.parent_id})
        if parent.parent_id:
            raise ApiError("bad_request", "只支持两级评论：回复不能挂在回复上", 422,
                           {"parent_id": payload.parent_id})
        reply_user = parent.created_by
    row = DefectComment(project_id=payload.project_id, defect_id=payload.defect_id,
                        parent_id=payload.parent_id, content=payload.content,
                        reply_user_id=reply_user, created_by=ctx.user_id)
    ctx.db.add(row)
    await ctx.db.commit()
    # D321 顶层评论发 COMMENT；D331 回复走另一条投递面（inbox_event，只写盒子）。
    # 原先这段注释写的是「回复不发，与 MS 同裁」，那条取证是错的（台账 §129.1 已推翻）：
    # v2.10 的评论没有父子关系（IssueComment.java 无 parent_id）、词表里也没有 REPLY，
    # 所以 MS 那边压根没有「被回复者」这个人；做 REPLY 的是 v3，且 v3 把它做成
    # 「前端传 replyUser + 只发那个人 + 发送前过一遍项目成员」。本仓的 reply_user_id 是
    # 服务端从父评论算的（比 v3 可信：客户端报不出别人），接收人同样只有被回复者一人。
    # 为什么不走 object_event：回复是点对点的既成事实，不是「项目里谁订了这条」；
    # 做成订阅项的后果是没勾那条的人被回复时一声不响，而回复的人以为对方知道了。
    if not payload.parent_id:
        await object_event(ctx.db, project_id=row.project_id, object_type=OBJECT_TYPE,
                           event=DEFECT_EVENT_COMMENT, operator_id=ctx.user_id,
                           objects=[_event_row(defect, comment=row.content)])
    else:
        # 被回复者已经不在项目里也照样调：成员过滤在钩子里做（口径 ①），
        # 这里再判一次会让人以为「不发」有两个原因，而实际只有一个判定处。
        await inbox_event(ctx.db, project_id=row.project_id, object_type=OBJECT_TYPE,
                          event=DEFECT_EVENT_REPLY, operator_id=ctx.user_id,
                          objects=[_event_row(defect, comment=row.content)],
                          receiver_ids=[reply_user] if reply_user else [])
    names = await _user_names(ctx.db, {ctx.user_id, reply_user})
    return schemas.DefectCommentOut(
        id=row.id, defect_id=row.defect_id, parent_id=row.parent_id, content=row.content,
        reply_user_id=row.reply_user_id, reply_user_name=names.get(reply_user or ""),
        created_by=row.created_by, created_by_name=names.get(ctx.user_id),
        created_at=schemas.iso(row.created_at), updated_at=schemas.iso(row.updated_at),
    )


async def _comment(db, project_id: str, comment_id: str) -> DefectComment:
    row = (await db.execute(
        select(DefectComment).where(DefectComment.id == comment_id,
                                    DefectComment.project_id == project_id)
    )).scalar_one_or_none()
    if row is None:
        raise ApiError("not_found", "评论不存在", 404, {"comment_id": comment_id})
    return row


@service(
    perm="defect:defect:comment", effect="write", name="defect_comment_update",
    description="编辑评论（仅创建人可编辑）",
    http={"method": "PATCH", "path": "/defect-comments/{comment_id}", "tags": ["defect"]},
)
async def defect_comment_update(payload: schemas.DefectCommentUpdateIn, ctx) -> schemas.DefectCommentOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:comment")
    assert ctx.db is not None
    row = await _comment(ctx.db, payload.project_id, payload.comment_id)
    if row.created_by != ctx.user_id:
        raise ApiError("forbidden", "只有评论创建人可以编辑", 403, {"comment_id": row.id})
    row.content = payload.content
    await ctx.db.commit()
    names = await _user_names(ctx.db, {row.created_by, row.reply_user_id})
    return schemas.DefectCommentOut(
        id=row.id, defect_id=row.defect_id, parent_id=row.parent_id, content=row.content,
        reply_user_id=row.reply_user_id, reply_user_name=names.get(row.reply_user_id or ""),
        created_by=row.created_by, created_by_name=names.get(row.created_by),
        created_at=schemas.iso(row.created_at), updated_at=schemas.iso(row.updated_at),
    )


@service(
    perm="defect:defect:comment", effect="destructive", name="defect_comment_delete",
    description="删除评论（仅创建人；父评论连同子回复一起删）",
    http={"method": "POST", "path": "/defect-comments/{comment_id}/delete", "tags": ["defect"]},
)
async def defect_comment_delete(payload: schemas.DefectCommentDeleteIn, ctx) -> schemas.DefectBatchOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:comment")
    assert ctx.db is not None
    row = await _comment(ctx.db, payload.project_id, payload.comment_id)
    if row.created_by != ctx.user_id:
        raise ApiError("forbidden", "只有评论创建人可以删除", 403, {"comment_id": row.id})
    await ctx.db.execute(sa_delete(DefectComment).where(DefectComment.parent_id == row.id))
    await ctx.db.delete(row)
    await ctx.db.commit()
    return schemas.DefectBatchOut(ok=True, affected=1)


# ══════════════════════════════ 关注 ══════════════════════════════
async def _follower_count(db, defect_id: str) -> int:
    return int((await db.execute(select(func.count()).select_from(DefectFollower)
                                 .where(DefectFollower.defect_id == defect_id))).scalar_one())


@service(
    perm="defect:defect:update", effect="write", name="defect_follow",
    description="关注缺陷（幂等；写位，不借用 read）",
    http={"method": "POST", "path": "/defects/{defect_id}/follow", "tags": ["defect"]},
)
async def defect_follow(payload: schemas.DefectFollowIn, ctx) -> schemas.DefectFollowOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:update")
    assert ctx.db is not None
    await _defect(ctx.db, payload.project_id, payload.defect_id)
    exists = (await ctx.db.execute(
        select(DefectFollower).where(DefectFollower.defect_id == payload.defect_id,
                                     DefectFollower.user_id == ctx.user_id)
    )).scalar_one_or_none()
    if exists is None:
        ctx.db.add(DefectFollower(defect_id=payload.defect_id, user_id=ctx.user_id,
                                  project_id=payload.project_id,
                                  created_at=datetime.now(UTC)))
        await ctx.db.commit()
    return schemas.DefectFollowOut(following=True, follower_count=await _follower_count(ctx.db, payload.defect_id))


@service(
    perm="defect:defect:update", effect="write", name="defect_unfollow",
    description="取消关注缺陷（幂等）",
    http={"method": "POST", "path": "/defects/{defect_id}/unfollow", "tags": ["defect"]},
)
async def defect_unfollow(payload: schemas.DefectFollowIn, ctx) -> schemas.DefectFollowOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:update")
    assert ctx.db is not None
    await _defect(ctx.db, payload.project_id, payload.defect_id)
    row = (await ctx.db.execute(
        select(DefectFollower).where(DefectFollower.defect_id == payload.defect_id,
                                     DefectFollower.user_id == ctx.user_id)
    )).scalar_one_or_none()
    if row is not None:
        await ctx.db.delete(row)
        await ctx.db.commit()
    return schemas.DefectFollowOut(following=False, follower_count=await _follower_count(ctx.db, payload.defect_id))


# ══════════════════════════════ 导出 ══════════════════════════════
def _csv_safe(v: object) -> object:
    """CSV 公式注入防护：以 = + - @ 或制表/回车开头的单元格加前导单引号。

    缺陷标题是用户可控文本，Excel 打开导出文件时会把 `=cmd|...` 当公式执行。
    只动"看起来像公式"的文本单元格；数字/时刻不经过这里（本导出的列全是文本）。
    """
    if not isinstance(v, str):
        return v
    if v.startswith(("=", "+", "-", "@", "\t", "\r")):
        return "'" + v
    return v


_EXPORT_COLUMNS = (
    ("num", "ID"),
    ("id", "内部 ID"),
    ("title", "标题"),
    ("status", "状态"),
    ("priority", "优先级"),
    ("tags", "标签"),
    ("handle_user_name", "处理人"),
    ("created_by_name", "创建人"),
    ("created_at", "创建时间"),
    ("updated_at", "更新时间"),
)


@service(
    perm="defect:defect:read", effect="read", name="defect_export_columns",
    description="缺陷导出的固定列配置（num + 固定列；自定义字段列随功能用例导出一起接）",
    http={"method": "GET", "path": "/defect-export-columns", "tags": ["defect"]},
)
async def defect_export_columns(payload: schemas.DefectExportColumnsIn, ctx) -> schemas.DefectExportColumnsOut:
    # 该端点只回静态列，但仍要过项目门：项目不存在/不可见时不能拿到一份「导出面」。
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:read")
    return schemas.DefectExportColumnsOut(
        columns=[schemas.DefectExportColumn(key=k, label=v) for k, v in _EXPORT_COLUMNS])


@service(
    perm="defect:defect:read", effect="read", name="defect_export",
    description="导出缺陷为 CSV（勾选或全量非回收；固定列含 num；读类动作，POST 不影响 READONLY glob）",
    http={"method": "POST", "path": "/defects/export", "tags": ["defect"]},
    tool=False,
)
async def defect_export(payload: schemas.DefectExportIn, ctx) -> schemas.DefectExportOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:read")
    assert ctx.db is not None
    stmt = select(Defect).where(Defect.project_id == payload.project_id, Defect.recycled.is_(False))
    notes: list[str] = []
    if payload.defect_ids is not None:
        wanted = set(payload.defect_ids)
        stmt = stmt.where(Defect.id.in_(wanted))
    rows = (await ctx.db.execute(stmt.order_by(Defect.created_at.desc(), Defect.id.desc()))).scalars().all()
    if payload.defect_ids is not None and len(rows) != len(set(payload.defect_ids)):
        missing = sorted(set(payload.defect_ids) - {r.id for r in rows})
        notes.append("有 " + str(len(missing)) + " 个缺陷未导出（不存在、在回收站或不属于本项目）")
    names = await _user_names(ctx.db, {r.handle_user_id for r in rows} | {r.created_by for r in rows})
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([label for _, label in _EXPORT_COLUMNS])
    for r in rows:
        writer.writerow([_csv_safe(c) for c in (
            r.num, r.id, r.title, r.status, r.priority, ",".join(_split_tags(r.tags)),
            names.get(r.handle_user_id or "", ""), names.get(r.created_by or "", ""),
            schemas.iso(r.created_at) or "", schemas.iso(r.updated_at) or "",
        )])
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    return schemas.DefectExportOut(filename="defects-" + stamp + ".csv",
                                   content="\ufeff" + buf.getvalue(), exported=len(rows), notes=notes)


# ══════════════════ F-10：反查轴「这个用例被哪些缺陷挂着」 ══════════════════


@service(
    perm="defect:defect:read", effect="read", name="defect_case_references",
    description="对象反查：这个用例被哪些缺陷挂着（供「查看引用」抽屉与删除确认）。"
                "无 defect:defect:read 时数量照报、明细隐瞒",
    # dynamic_perm=True（同 defect_org_flow_get，本文件内就有先例）：静态 perm 只作 OpenAPI
    # 投影占位，路由层不再 ctx.require。契约是「任何项目成员 count 照报、只有缺陷读位看得到
    # 明细」，静态门会把没有 defect:defect:read 的成员整请求 403 掉，连「有 3 个缺陷挂着它」
    # 都报不出来，删除保护从「有引用但说不出」变形为「查询被拒」。鉴权唯一体内：
    # ensure_project_access（成员位）+ match_perm（明细位），与计划轴 plan_case_refs 同一判断
    # （`testplan/services.py` 的 plan_case_refs 装饰器旁有同一段理由）。GET 分支过去漏了
    # 这一豁免，由本批的 core/service.py 改动补齐。
    # tool/resident 保持 False：这条面只管删除保护与抽屉，不进常驻 agent 工具箱
    # （plan_case_refs 同口径 —— 它答的是「删它会不会牵连」，不是「帮我找个缺陷」）。
    http={"method": "GET", "path": "/defect-case-references", "tags": ["defect"], "status": 200},
    tool=False, resident=False, dynamic_perm=True,
)
async def defect_case_references(payload: schemas.DefectCaseReferencesIn,
                                 ctx) -> schemas.DefectCaseReferencesOut:
    """F-10 缺陷轴反查：单条用例 → 挂着它的缺陷（`num` 升序 + `defect_id` 次键）。

    口径逐字照抄计划轴 `plan_case_refs`：count 永远照报、明细按 `defect:defect:read` 给不给、
    有引用但看不见名字时 `details_hidden=True`。不新发明。逐条判据：

    1. `case_type` 词表外 ⇒ pydantic pattern 当场 422（`_CASE_TYPE_PATTERN` 由
       `DEFECT_CASE_TYPES` 生成，不抄字面量）。刻意不静默回空桶：空桶会被调用方读成
       「没有缺陷挂着它，放心删」，那是比 422 危险得多的静默漏拦（`plan_case_refs` 同一判断）。
    2. **关联行指向的缺陷已被彻底删除 → 那一行 join 不到，自然不进桶**。与反方向的
       `defect_link_list` 的「保留关联行并标 case_exists=false」**刻意不同**：那条面是
       「这个缺陷关联了哪些用例」的管理视图，要点开每一行，所以必须把断链说出来；这一条面
       回答的是「删它会不会牵连到谁」，一个点开就 404 的缺陷**不构成牵连**，列出来才是噪音。
       （差异写在这里，否则下一个人会当成 bug「修」掉。）正常路径下 `_purge_one` 同事务删净
       关联行、根本不留这种行；留得下来只有「别的删除入口没清干净」，那正是本条要兜住的形状。
    3. **回收站里的缺陷不进桶**（`Defect.recycled == True` 排除）：回收站里的缺陷不是活跃
       工作项，删掉用例不会有人在被回收的缺陷上被打扰。与计划轴「只数未归档计划」是同一判据
       ——**终态对象不构成悬空引用**（`plan_case_refs` docstring 原话）。注意这与 `status`
       无关：`recycled` 与 `status` 是两轴（`models.py` 那一大段注释），终态工作流状态
       （closed/rejected）**不**排除 —— 已关闭的缺陷照样挂着这条关联行，用户会拿它追溯。
    4. 排序 `num` 升序 + `defect_id` 次键：人读编号即「越早提的越靠前」，与缺陷列表同向；
       次键让同 num（uq_defect_project_num 让这不可能）也保持序确定。
    5. 隐瞒时 `items=[]`、`total=真数`、`details_hidden=True`。

    三态互不相同是本刀的立身之本：查过且为零 = `items=[]`/`total=0`/`details_hidden=false`；
    有引用但看不见名字 = `items=[]`/`total=真数`/`details_hidden=true`；
    非项目成员 = 403「无此项目权限」，连 count 都没有。

    那条 403 在**本路由上由 `build_ctx` 出**（`core/service.py:346-348`，进 handler 之前），
    本函数第一行那次归属检查对这个调用方走不到：它是**不经 `build_ctx` 的入口**的第二道防线
    （agent 面的 `get_agent_ctx` 直接构造 ctx、`ToolDispatcher.call` 直调 handler，那条腿只有
    这一道门）。两处抛的是同一个 code 与同一句话，从响应上永远分不出「这一格是谁拦的」，
    所以不要在 HTTP 响应上加「一定是体内拦的」那种断言（要钉得走 ToolDispatcher 直调腿，
    仓内先例 `test_d164_run_cancel_domain_perm.py`）；本刀只靠 R157 的源码扫描钉它的**存在性**。
    **这段说明里刻意不写「函数名 + 左括号」的调用形状**：R157 扫的是整个函数源码（含 docstring），
    这里写出括号会让「docstring 提一嘴」被当成「带了门」——正是它自己要防的那种假绿。
    """
    await ensure_project_access(ctx, payload.project_id)  # 只查归属，不 require 明细权限
    assert ctx.db is not None
    rows = await _defect_ref_rows(ctx.db, payload.project_id, payload.case_type, payload.case_id)
    total = len(rows)
    may_see = match_perm(ctx.perms, "defect:defect:read")
    # 隐瞒时 items 必须是空列表而不是 None：调用方按「有行就画表」渲染，None 与 [] 在
    # JSON 里是两种形状，前端会把它读成「请求坏了」。
    items = ([schemas.DefectCaseRefItem(defect_id=d, num=n, title=t, status=s)
              for n, d, t, s in rows] if may_see else [])
    return schemas.DefectCaseReferencesOut(
        items=items, total=total,
        details_hidden=not may_see and total > 0,
    )


async def _defect_ref_rows(db, project_id: str, case_type: str,
                           case_id: str) -> list[tuple[int, str, str, str]]:
    """挂着这条用例的**活跃**缺陷，回 [(num, defect_id, title, status)]，已按 num 升序。

    `defect_link_list` 是「缺陷 → 它的用例」，那是方向反过来的一面；这一面必须新写 SQL
    （`WHERE case_type=:t AND case_id=:i`）。关联表在 `(defect_id, case_id, case_type)` 上
    有唯一键，`case_id` 侧的过滤走不了那个键的**前缀** —— 但 `case_id` 单列索引早就在
    （`migrations/versions/0027_defect.py:65` 的 `index=True`，`models.py:218` 的列注释
    写的就是「这个方向的索引服务反查」），所以这里**不需要**再加索引，别照本行早期版本
    那句「不为此加索引」去补一枚重复的。真正让它便宜的是基数：单条用例的关联行个位数。

    先查关联行再按 id 取缺陷头（而不是 join）：两张表都得各自带 `project_id` 谓词，
    库里无外键，只筛一边时「A 项目的关联行 + B 项目的缺陷」这种跨项目脏行会进桶。
    """
    link_defect_ids = list(dict.fromkeys(
        (await db.execute(
            select(DefectCaseLink.defect_id).where(
                DefectCaseLink.project_id == project_id,
                DefectCaseLink.case_type == case_type,
                DefectCaseLink.case_id == case_id,
            )
        )).scalars().all()))
    if not link_defect_ids:
        return []
    defects = (await db.execute(
        select(Defect).where(
            Defect.id.in_(link_defect_ids),
            Defect.project_id == project_id,
            Defect.recycled.is_(False),  # 判据③：回收站里的缺陷不算牵连
        )
    )).scalars().all()
    # 判据②：in_ 之后拿不到的行 = 缺陷已被删而关联行留了下来，不进桶。
    return sorted((d.num, d.id, d.title, d.status) for d in defects)
