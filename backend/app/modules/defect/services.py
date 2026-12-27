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

from sqlalchemy import JSON, DateTime, String, cast, column, func, insert, or_, select, table, update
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
    DEFECT_END_STATUSES,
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
    "api_case": table(
        "api_case", column("id"), column("project_id"), column("name"), column("status"),
        column("priority"), column("definition_id"),
    ),
    "scenario": table(
        "scenario", column("id"), column("project_id"), column("name"), column("status"),
        column("priority"), column("module_id"),
    ),
    "ui_case": table(
        "ui_case", column("id"), column("project_id"), column("name"), column("status"),
        column("priority"), column("module_id"),
    ),
    "adb_case": table(
        "adb_case", column("id"), column("project_id"), column("name"), column("status"),
        column("priority"), column("module_id"),
    ),
    "functional_case": table(
        "functional_case", column("id"), column("project_id"), column("name"), column("status"),
        column("priority"), column("module_id"),
    ),
}
assert frozenset(CASE_TABLES) == frozenset(DEFECT_CASE_TYPES), \
    "CASE_TABLES 与 DEFECT_CASE_TYPES 分叉了：" + str(sorted(CASE_TABLES))

# D1077：关联用例表的只读列「用例等级 / 所属模块 / 所属项目」。五类用例的 priority 与
# module_id 都在各自用例表上，唯独接口用例的 module_id 挂在 api_definition（api_case
# 只有 definition_id，没有 module_id）——一次 join 取回，不落库不改表。
# 五棵模块树各自独立（不共享权限点与父子关系），所以按 case_type 查自己的那棵树。
_MODULE_TABLES = {
    "api_case": table("api_module", column("id"), column("parent_id"), column("name"), column("project_id")),
    "scenario": table("scenario_module", column("id"), column("parent_id"), column("name"), column("project_id")),
    "ui_case": table("ui_module", column("id"), column("parent_id"), column("name"), column("project_id")),
    "adb_case": table("adb_module", column("id"), column("parent_id"), column("name"), column("project_id")),
    "functional_case": table(
        "functional_module", column("id"), column("parent_id"), column("name"), column("project_id")
    ),
}
_API_DEFINITION = table("api_definition", column("id"), column("project_id"), column("module_id"))
PROJECT = table("project", column("id"), column("name"))

CASE_LABELS = {
    "api_case": "接口用例",
    "scenario": "场景",
    "ui_case": "UI 用例",
    "adb_case": "ADB 用例",
    "functional_case": "功能用例",
}
APP_USER = table("app_user", column("id"), column("name"), column("account"))

# S-1 / D682：执行现场那三张表走**表名反射**，不 import execution（契约 1：领域模块之间
# 零横向 import；本文件开头「跨域取数一律表名反射」那条纪律的又一个实例）。
# 为什么不走 REGISTRY 调 execution 的 report_get / report_step_detail：那两个端点的入参形状
# 是「读一份完整报告」（要 summary_graph、要把数据集行折叠成节点、要算通过率），而这里要的
# 是「按精确键取一步的 detail」。借它的返回值 = 让缺陷详情依赖一份为别的页面定的投影形状，
# 那份形状哪天为报告页改一次，缺陷页就跟着变（同类判断见 execution 的 run_rerun_failed：
# 它宁可自己 fold 一遍步骤状态，也不借 report_get 的投影）。
#
# 只列本文件用到的列，且**给 JSON / 时间列带上类型**：`table()/column()` 是手工反射，
# 不带类型就是 NullType，没有结果处理器 —— MySQL 的 JSON 列会以 str 回来（同仓先例：
# `execution/failure_services.py:49` 与 `taskcenter/services.py:55` 反射 kv_setting 时
# 就写了 `column("value", JSON)`；`share/services.py` 反射**同一张 run_record** 时没带类型，
# 于是必须自带一个 `_json_val` 在读取处补 json.loads）。带上类型 = 解码只发生在一处。
_RUN_RECORD = table(
    "run_record", column("id"), column("project_id"), column("subject_type"),
    column("subject_name"), column("status"), column("trigger"),
    column("started_at", DateTime), column("finished_at", DateTime), column("elapsed_ms"),
)
_RUN_STEP = table(
    "run_step_result", column("run_id"), column("step_key"), column("row_no"),
    column("kind"), column("status"), column("subject_name"), column("elapsed_ms"),
    column("detail", JSON),
)
# 冷表（迁移 0087）：过保留期的步骤只剩引用面，detail 随 body 一起 shed。
# 读现场必须回落查它，否则「现场已过保留期」会被画成「没有现场」——两种假空里更坏的一种，
# 因为它把一个真实存在过的证据说成不存在。判法与 execution/report_services.py 的回落同一条。
_RUN_ARCHIVE = table(
    "run_archive", column("run_id"), column("step_key"), column("row_no"),
    column("kind"), column("status"), column("subject_name"), column("elapsed_ms"),
)
_RUN_ARTIFACT = table(
    "run_artifact", column("run_id"), column("step_key"), column("kind"),
    column("ref"), column("bytes"), column("created_at"),
)
# 现场卡的状态词表：值与 `schemas.SceneStatus` 的 Literal **逐字**一致（那边是唯一的定义处，
# 这里的类型标注就是那个别名 —— 抄错字面量在 mypy 阶段就红，而不是等 pydantic 在校验时
# 抛错变成线上 500）。别处不许再抄字面量，前端那份由契约测试对账。
SCENE_NONE: schemas.SceneStatus = "none"
SCENE_OK: schemas.SceneStatus = "ok"
SCENE_ARCHIVED: schemas.SceneStatus = "archived"
SCENE_MISSING: schemas.SceneStatus = "missing"
SCENE_NO_PERM: schemas.SceneStatus = "no_perm"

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
        source_run_id=row.source_run_id, source_step_key=row.source_step_key,
        source_row_no=row.source_row_no,
        # 缺口⑧：第三方平台身份（空 = 本地缺陷）。_out 是列表/详情唯一出口，加这里两处同得。
        platform=row.platform, external_key=row.external_key,
        platform_status=row.platform_status,
    )


async def _out_one(db, row: Defect, ctx_user: str) -> schemas.DefectOut:
    counts = (await _counts(db, row.project_id, [row.id])).get(row.id, (0, 0, 0))
    followed = row.id in await _followed_ids(db, [row.id], ctx_user)
    names = await _user_names(db, {row.handle_user_id, row.created_by, row.updated_by, row.delete_user})
    custom = (await _load_custom_values(db, [row.id])).get(row.id, {})
    return _out(row, names, counts, followed, custom)


# ══════════════════════════════ 核心 CRUD ══════════════════════════════
async def _check_scene_pointer(db, project_id: str, *, run_id: str | None,
                               step_key: str | None, row_no: int | None) -> None:
    """校验「执行现场」指针（S-1 / D682）。**只回答收不收，不改任何值。**

    两类错误码分得很开，因为它们是两件不同的事：
    - **422 `invalid_pointer`** = 这个形状本身不成话（有步骤却没说哪次执行；有行号却没说
      哪一步）。请求方写错了，与库里有什么无关。
    - **404 `not_found`** = 形状对，但指不到东西（run 不在本项目 / 已被删 / step_key 不是
      那次执行的一步）。为什么不是 422：尺子来自 `report_step_detail`
      （execution/report_services.py:421「跨项目 run_id 一律 404：不泄露存在性」）。
      回 422「run 不属于本项目」就把「那条 run 存在、且在别的项目」告诉了一个连它都
      看不见的调用方 —— 缺陷域不该比执行域更漏。

    校验放在**写入时**而不是读取时：写进去的指针会在缺陷列表里渲染成「来自某次执行」并可点，
    点了 404 的入口就是假入口（AGENTS.md 的假入口铁律）。代价是一条 SELECT，
    收益是**所有**读取方都不必再防半截指针。

    `row_no` 与 `step_key` 必须同时有或同时没有：只给 step_key 时这一条边说不清指到哪一行
    （数据集展开的步骤同名多行），而把缺失的 row_no 当成 0 来存 = 声称「这不是数据集展开的
    那一行」，那是调用方没做过的断言（0106：0 的含义是「非数据集行」，不是「没说」）。
    只给 run 是合法的：意思是「知道是这次执行挂的，没细到某一步」。
    """
    if run_id is None and (step_key is not None or row_no is not None):
        raise ApiError("invalid_pointer", "填了执行步骤就必须填是哪一次执行", 422,
                       {"source_run_id": run_id, "source_step_key": step_key})
    if (step_key is None) != (row_no is None):
        raise ApiError("invalid_pointer", "步骤与数据行必须一起填或一起不填", 422,
                       {"source_step_key": step_key, "source_row_no": row_no})
    if run_id is None:
        return
    hit = (await db.execute(
        select(_RUN_RECORD.c.id).where(_RUN_RECORD.c.id == run_id,
                                       _RUN_RECORD.c.project_id == project_id)
    )).first()
    if hit is None:
        raise ApiError("not_found", "执行现场指向的运行记录不存在或不在本项目", 404,
                       {"source_run_id": run_id})
    if step_key is None:
        return
    step = (await db.execute(
        select(_RUN_STEP.c.step_key).where(
            _RUN_STEP.c.run_id == run_id, _RUN_STEP.c.step_key == step_key,
            _RUN_STEP.c.row_no == row_no)
    )).first()
    if step is None:
        # 归档步也算指得到：冷表里引用面还在（与读腿的回落同一条判法），
        # 否则一份过了保留期的报告就提不了缺陷 —— 那是最容易在归档后才被发现的缺陷。
        archived = (await db.execute(
            select(_RUN_ARCHIVE.c.step_key).where(
                _RUN_ARCHIVE.c.run_id == run_id, _RUN_ARCHIVE.c.step_key == step_key,
                _RUN_ARCHIVE.c.row_no == row_no)
        )).first()
        if archived is None:
            raise ApiError("not_found", "执行现场指向的那一步不存在", 404,
                           {"source_run_id": run_id, "step_key": step_key, "row_no": row_no})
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
    # 0126：平台 / 平台状态 / 创建人筛选（与上面快捷筛选并行 AND）。
    if payload.platform:
        stmt = stmt.where(Defect.platform == payload.platform)
    if payload.platform_status:
        stmt = stmt.where(Defect.platform_status == payload.platform_status)
    if payload.created_by:
        stmt = stmt.where(Defect.created_by == payload.created_by)
    if payload.unclosed:
        # 0135：首页「未结」下钻——终态词表（DEFECT_END_STATUSES）之外都算未结，与 track_bug
        # 的 unclosed 同一把尺（不手抄词表）。
        stmt = stmt.where(Defect.status.notin_(DEFECT_END_STATUSES))
    if payload.tag:
        # 逗号分隔存储 → find_in_set 做精确标签匹配（like '%tag%' 会把 bug1 命中 bug10）
        stmt = stmt.where(func.find_in_set(payload.tag, Defect.tags) > 0)
    if payload.keyword:
        # D1700：线上 MS 缺陷列表搜索框占位是「通过ID或名称搜索」（1440 实测）。
        # 本站 keyword 原只 LIKE title/description；补上人读编号 num 的字符串包含，
        # 让「搜 ID」这句承诺有真实现（num 是 INTEGER，转字符串后 LIKE，纯数字才可能命中）。
        kw = "%" + payload.keyword.replace("%", "\\%").replace("_", "\\_") + "%"
        stmt = stmt.where(or_(Defect.title.like(kw), Defect.description.like(kw),
                             cast(Defect.num, String).like(kw)))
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
    # S-1 / D682：现场指针先校验再落库（口径与越权尺子见 _check_scene_pointer）。
    await _check_scene_pointer(ctx.db, payload.project_id, run_id=payload.source_run_id,
                               step_key=payload.source_step_key, row_no=payload.source_row_no)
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
                 source_run_id=payload.source_run_id, source_step_key=payload.source_step_key,
                 source_row_no=payload.source_row_no,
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
    # S-1 / D682：现场指针的旧值（三列一组，理由与本段其它 from_* 同句）。
    from_scene = (row.source_run_id, row.source_step_key, row.source_row_no)
    # 三态合成：先把「这次请求落地之后那根完整指针」算出来，再校验它。
    # 为什么必须合成了再校验、不能逐列各校各的：只换 run 时步骤列保持不变，
    # 于是「新 run + 旧 step_key」才是真正要写进库的那根指针。逐列各校各的会放过
    # 「run 换了、旧步骤在新 run 里不存在」这种半截指针，而它在列表里照样渲染成可点的入口。
    eff_run = payload.source_run_id if payload.source_run_set else from_scene[0]
    eff_step = payload.source_step_key if payload.source_step_set else from_scene[1]
    eff_row = payload.source_row_no if payload.source_row_no_set else from_scene[2]
    if (eff_run, eff_step, eff_row) != from_scene:
        await _check_scene_pointer(ctx.db, payload.project_id,
                                   run_id=eff_run, step_key=eff_step, row_no=eff_row)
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
    # S-1 / D682：现场指针按**整根**记一条变更，不拆成三条。
    # 为什么不拆：这三列是一个原子的引用，「run 从 A 换成 B」是一件事，拆成
    # 「source_run_id 变了」「source_step_key 变了」两条会让时间线读起来像动了两次手，
    # 而中间那个状态（新 run + 旧步骤）从来没有真实存在过。字段名用 `source_scene`
    # 而不是任何一列的名字，就是为了不让人以为它只是 run_id。
    # 值是 (run_id, step_key, row_no) 三元组：渲染端（defectDetail.tsx:530）本来就
    # 原样 JSON.stringify，而 uuid 出现在时间线里是既有形态（handle_user_id 同列同形）。
    if (eff_run, eff_step, eff_row) != from_scene:
        changes.append({"field": "source_scene", "from": list(from_scene),
                        "to": [eff_run, eff_step, eff_row]})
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
    # S-1 / D682：现场指针三列（已在上面按整根校验过，这里只落值）。
    # ⚠ 别把 `source` / `source_set`（缺陷**来源**，自由文本，D280）与
    # `source_run_id` / `source_run_set`（**执行现场**指针，本刀）看混：两组三态长得很像、
    # 说的是完全不同的事。列名是规格定的（`source_run_id` 与 run_step_result 同族指针命名
    # 一致），不改名 —— 改名会让 0106 与规格分叉，而那比读一次注释贵。
    if payload.source_run_set:
        row.source_run_id = payload.source_run_id
    if payload.source_step_set:
        row.source_step_key = payload.source_step_key
    if payload.source_row_no_set:
        row.source_row_no = payload.source_row_no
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


def _module_path(by_id: dict[str, Any], mid: str | None) -> str | None:
    """D1077：沿模块树父指针拼「根/…/叶」全路径，无前导 `/`；防环，空路径返回 None。"""
    if not mid:
        return None
    parts: list[str] = []
    cur = by_id.get(str(mid))
    seen: set[str] = set()
    while cur is not None and str(cur.id) not in seen:
        seen.add(str(cur.id))
        parts.append(cur.name)
        cur = by_id.get(str(cur.parent_id)) if cur.parent_id else None
    return "/".join(reversed(parts)) or None


async def _case_meta(db, project_id: str, pairs: set[tuple[str, str]]) -> dict[tuple[str, str], dict]:
    """D1077：关联用例表的只读 join 列（用例等级 / 所属模块 / 所属项目），不落库。

    对齐 MS `test-track` 的 `TestCaseIssueList.vue`：列序为 用例等级 / 类型 / 所属模块 /
    所属项目，其中「所属模块」来自 `TestCaseService.setNodePath` 的 nodePath——纯模块
    路径（从项目根到叶、以 `/` 分段，**不含项目名**）；项目名是独立的 `projectName` 列。
    所以这里 module_path 返回 `"父/子"`（无前导 `/`，同 review/services.py 的 `_case_extras`
    口径），前端在它前面拼一个 `/` 展示，项目名另列 `project_name`。

    仍按 (case_type, case_id) 批量取：五类用例各自的模块树独立，不能混用。
    接口用例特别在 api_case 没有 module_id，沿 definition_id 去 api_definition 取；
    用 LEFT JOIN，接口定义缺失时仍能回等级并让 module_id=None（不至于整条读成不存在）。
    对象被物理删的行不出现（调用方照 case_exists=False 兜底），这些行的四个列一律 null。
    """
    by_type: dict[str, set[str]] = {}
    for t, i in pairs:
        by_type.setdefault(t, set()).add(i)
    if not by_type:
        return {}
    pname = (await db.execute(
        select(PROJECT.c.name).where(PROJECT.c.id == project_id))).scalar_one_or_none()
    out: dict[tuple[str, str], dict] = {}
    for t, ids in by_type.items():
        tbl = CASE_TABLES[t]
        if t == "api_case":
            stmt = select(tbl.c.id, tbl.c.priority, _API_DEFINITION.c.module_id).select_from(
                tbl.outerjoin(
                    _API_DEFINITION,
                    (tbl.c.definition_id == _API_DEFINITION.c.id)
                    & (_API_DEFINITION.c.project_id == project_id),
                )
            ).where(tbl.c.project_id == project_id, tbl.c.id.in_(ids))
        else:
            stmt = select(tbl.c.id, tbl.c.priority, tbl.c.module_id).where(
                tbl.c.project_id == project_id, tbl.c.id.in_(ids))
        rows = (await db.execute(stmt)).all()
        if not rows:
            continue
        mtbl = _MODULE_TABLES[t]
        # 向上拼全路径需要祖先节点，故一次读本项目的整棵模块树（同 review `_case_extras`）。
        mrows = (await db.execute(select(
            mtbl.c.id, mtbl.c.parent_id, mtbl.c.name,
        ).where(mtbl.c.project_id == project_id))).all()
        by_id = {str(m.id): m for m in mrows}
        for r in rows:
            out[(t, r.id)] = {
                "priority": r.priority,
                "module_id": r.module_id,
                "module_path": _module_path(by_id, r.module_id),
                "project_name": pname,
            }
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
    meta = await _case_meta(ctx.db, payload.project_id, {(r.case_type, r.case_id) for r in rows})
    items: list[schemas.DefectLinkOut] = []
    for r in rows:
        m = meta.get((r.case_type, r.case_id)) or {}
        items.append(schemas.DefectLinkOut(
            id=r.id, defect_id=r.defect_id, case_type=r.case_type, case_id=r.case_id,
            case_name=names.get((r.case_type, r.case_id)),
            case_exists=(r.case_type, r.case_id) in names,
            priority=m.get("priority"), module_id=m.get("module_id"),
            module_path=m.get("module_path"), project_name=m.get("project_name"),
            created_by=r.created_by, created_at=schemas.iso(r.created_at),
        ))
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
    # 0126：补齐 MS 导出可选字段（严重程度/缺陷来源/描述/平台/平台状态）
    ("severity", "严重程度"),
    ("source", "缺陷来源"),
    ("description", "描述"),
    ("platform", "缺陷平台"),
    ("platform_status", "平台状态"),
)
_EXPORT_COLUMN_LABELS = dict(_EXPORT_COLUMNS)


def _export_cell(r: Defect, key: str, names: dict[str, str]) -> Any:
    if key == "num":
        return r.num
    if key == "id":
        return r.id
    if key == "title":
        return r.title
    if key == "status":
        return r.status
    if key == "priority":
        return r.priority
    if key == "tags":
        return ",".join(_split_tags(r.tags))
    if key == "handle_user_name":
        return names.get(r.handle_user_id or "", "")
    if key == "created_by_name":
        return names.get(r.created_by or "", "")
    if key == "created_at":
        return schemas.iso(r.created_at) or ""
    if key == "updated_at":
        return schemas.iso(r.updated_at) or ""
    if key == "severity":
        return r.severity or ""
    if key == "source":
        return r.source or ""
    if key == "description":
        return r.description or ""
    if key == "platform":
        return r.platform or ""
    if key == "platform_status":
        return r.platform_status or ""
    return ""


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
    # 0126：导出字段选择（MS IssueExportFieldSelect）；未知键 422 并列出可选键。
    selected = list(_EXPORT_COLUMNS)
    if payload.columns:
        unknown = [k for k in payload.columns if k not in _EXPORT_COLUMN_LABELS]
        if unknown:
            raise ApiError(
                "validation_failed", "未知的导出字段：" + "/".join(unknown), 422,
                {"columns": unknown, "allowed": [k for k, _ in _EXPORT_COLUMNS]},
            )
        ordered = list(dict.fromkeys(payload.columns))
        selected = [(k, _EXPORT_COLUMN_LABELS[k]) for k in ordered]
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow([label for _, label in selected])
    for r in rows:
        writer.writerow([_csv_safe(_export_cell(r, k, names)) for k, _ in selected])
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


# ══════════════════════════ S-1 / D682 执行现场卡 ══════════════════════════
_CASE_SUMMARY_KINDS = frozenset({"ui_case", "adb_case"})


def _scene_artifacts(step_out: schemas.DefectSceneStep | None,
                     table_rows: list[Any]) -> list[schemas.DefectSceneArtifact]:
    """现场卡的制品清单 = 这一步的 detail 摘要（用例类汇总节点）**优先** + 表里补剩下的。

    **为什么必须补 detail 摘要这一腿**（真浏览器实测到的缺陷，不是假想）：独立跑一条 UI 用例，
    报告落 `case` 汇总节点 + 每条命令一行（R102），而截图是**命令失败时**落的，所以
    `run_artifact.step_key` 是命令 id（实测 `s4`），而缺陷指针指的是画布上那个节点
    （实测 `case`）。只按 `step_key == 指针` 筛表 ⇒ 这张卡对 UI/ADB 缺陷**永远是一张空图**，
    而「执行现场」的验收口径明写「详情能看到该步断言差异与截图」。

    **为什么补的是 detail 摘要、而不是放宽表的过滤**：
    · 摘要本来就是这一步的制品清单的权威口径 —— 报告页给同一个节点画截图读的就是它
      （`web/src/pages/reportDetail.tsx` 的 `uiShots` 取 `detail.artifacts`），两处同源才
      不会出现「报告页有图、现场卡没图」这种自相矛盾；
    · 放宽成「表的 step_key ∈ 该节点的子步集合」要靠 `run_step_result.parent_step_key` 反查
      一层，而那会把**兄弟命令**的图一起带进来（一次跑 4 条命令就是 4 组截图混成一张卡），
      恰好是这张卡刻意躲开的形状（同 run 另一步的制品混进来 = 让人在图里猜哪张是这一步）。

    **为什么摘要排在前、同 ref 时丢掉表里那条**：摘要多带一个 `reason`（「命令失败自动截图」
    / 「整案终态截图」），表里没有这一列。同一份字节两路都有时（实测独立 UI 运行的 ref 两边
    **逐字相同**，都是 `{run_id}/{uuid}.png`），留下带 reason 的那条才能给人说出这两张长得
    一模一样的图分别是为什么拍的 —— 实测这一步就有两张内容相同的 PNG，不带 reason 时它们
    看起来就像同一张图被画了两遍（报告页正是靠 reason 区分这两张的）。
    ref 去重也因此是**合并**而非「表里有了就不补」：表在前、摘要在后会把 reason 丢掉。

    只认 kind 不认「detail 里有没有 commands」是有依据的：`detail.commands` 这个形状就是
    `h_ui_case` / `h_adb_case` 写进汇总步 detail 的（`scenario/engine/handlers.py` 的
    `detail["commands"] = result.commands`），API 步的 detail 里没有这一键；按 kind 分流，
    API 步即使哪天多出同名键也不会被顺手带进这条腿。
    摘要形状（`{kind, step_key, ref, bytes, reason}`，`ui_core` 的 artifact 摘要）里缺哪个键
    就给 None；缺 ref 或缺 kind 的直接跳过 —— 没有 ref 的条目前端取不到字节，画出来是一张坏图。
    """
    out: list[schemas.DefectSceneArtifact] = []
    seen: set[str] = set()

    def add(*, step_key: object, kind: object, ref: object,
            bytes_: object, reason: object = None) -> None:
        if not isinstance(ref, str) or ref == "" or ref in seen:
            return
        if not isinstance(kind, str) or kind == "":
            return
        seen.add(ref)
        out.append(schemas.DefectSceneArtifact(
            step_key=step_key if isinstance(step_key, str) else None,
            kind=kind, ref=ref,
            bytes=bytes_ if isinstance(bytes_, int) else None,
            reason=reason if isinstance(reason, str) and reason != "" else None,
        ))

    detail = step_out.detail if step_out is not None else None
    if (step_out is not None and step_out.kind in _CASE_SUMMARY_KINDS
            and isinstance(detail, dict) and isinstance(detail.get("artifacts"), list)):
        for a in detail["artifacts"]:
            if isinstance(a, dict):
                add(step_key=a.get("step_key"), kind=a.get("kind"), ref=a.get("ref"),
                    bytes_=a.get("bytes"), reason=a.get("reason"))
    for a in table_rows:
        add(step_key=a.step_key, kind=a.kind, ref=a.ref, bytes_=a.bytes)
    return out


@service(
    perm="defect:defect:read", effect="read", name="defect_scene",
    description="缺陷的执行现场：按缺陷上的指针取那一次执行的那一步（请求/响应/断言/截图）；"
                "无现场/已过保留期/run 已删/无执行读位四种各有各的 scene_status，一律 200",
    http={"method": "GET", "path": "/defects/{defect_id}/scene", "tags": ["defect"]},
)
async def defect_scene(payload: schemas.DefectSceneIn, ctx) -> schemas.DefectSceneOut:
    """缺陷详情那张「执行现场」卡的数据源。

    **为什么恒 200、状态在 body 里**（五种状态的文案差异见 `schemas.DefectSceneOut` 的 docstring）：
    这一页的主内容（缺陷本身）由 `defect:defect:read` 守，已经过了门；一张附属卡片缺读位
    或缺数据都不该把整页变成 403/404。让 HTTP 码去表达这五种，前端就得反推「这个 404 是
    缺陷没有、还是现场没有、还是 run 被删了」—— 那正是口径纪律禁止的三态混用。

    **为什么读位判 `api:run:read` 而不是新造一个权限位**：现场的内容就是执行报告的内容，
    执行域已经用这一位守了 `report_get` / `report_step_detail`（execution/report_services.py
    逐条都是它）。再造一位 = 同一份数据两把钥匙，早晚一把更松；而「能看报告的人就能从缺陷
    跳回报告」是同一个判断，不该给出不同答案。

    **为什么不横向 import execution**：契约 1（领域模块之间零横向 import），所以三张表走
    表名反射（`_RUN_RECORD` / `_RUN_STEP` / `_RUN_ARCHIVE` / `_RUN_ARTIFACT`）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:read")
    assert ctx.db is not None
    row = await _defect(ctx.db, payload.project_id, payload.defect_id, include_recycled=True)
    # include_recycled=True：回收站里的缺陷照样要能看现场。回收站是「先收起来」不是「不存在」，
    # 而人翻回收站恰恰是为了追溯 —— 在这一页报「缺陷不存在」就是把追溯的路断了。
    # （defect_get 用默认的 False 是对的：那里 404 是在告诉调用方「先去恢复」。）
    # 五个分支都要回显这三列（界面得能说「它曾经指向 run xxxx」），所以收进一个局部工厂：
    # 手抄五次是三处漏一处的位置，而漏掉那次的表现是界面上「有现场但说不出指向谁」。
    # 原来写的是 `base: dict` + `**base` —— mypy 反对得对：一个 dict 摊进六个字段，
    # 类型检查对每个字段的形状全部失效（连"少传一个"都查不出来）。
    def _scene_out(status: schemas.SceneStatus, **extra: Any) -> schemas.DefectSceneOut:
        return schemas.DefectSceneOut(
            scene_status=status,
            source_run_id=row.source_run_id, source_step_key=row.source_step_key,
            source_row_no=row.source_row_no, **extra,
        )

    if row.source_run_id is None:
        return _scene_out(SCENE_NONE)
    if not match_perm(ctx.perms, "api:run:read"):
        # 指针在、内容也在，但这个人看不见执行报告 ⇒ 这张卡不渲染（前端的事，见词表注释）。
        # 这里**不**报 run 的概要：subject_name 也是报告的内容，先给一半再说没权限是自相矛盾。
        return _scene_out(SCENE_NO_PERM)

    run = (await ctx.db.execute(
        select(_RUN_RECORD).where(_RUN_RECORD.c.id == row.source_run_id,
                                  _RUN_RECORD.c.project_id == payload.project_id)
    )).first()
    if run is None:
        # 指针残留：删 run 不回头清这三列（0106 的级联判断），所以这是允许出现的状态。
        return _scene_out(SCENE_MISSING)

    step = None
    archived = False
    if row.source_step_key is not None:
        # row_no 与 step_key 成对（写入侧的 422 保证），所以这里可以直接用 row_no：
        # 指针指向某一步却行号未知是**写入时就被拒**的形状，读侧不必防。
        step = (await ctx.db.execute(
            select(_RUN_STEP).where(
                _RUN_STEP.c.run_id == row.source_run_id,
                _RUN_STEP.c.step_key == row.source_step_key,
                _RUN_STEP.c.row_no == (row.source_row_no or 0))
        )).first()
        if step is None:
            arch = (await ctx.db.execute(
                select(_RUN_ARCHIVE).where(
                    _RUN_ARCHIVE.c.run_id == row.source_run_id,
                    _RUN_ARCHIVE.c.step_key == row.source_step_key,
                    _RUN_ARCHIVE.c.row_no == (row.source_row_no or 0))
            )).first()
            if arch is None:
                # 热表冷表都没有这一步，而 run 在：这只可能是「run 还在、这一步被单独清掉」
                # 或指针写坏（写入侧校验过，所以更要如实说）。不能画成 archived ——
                # 「已过保留期」是一个关于清理策略的断言，拿不准的时候说它就是编。
                return _scene_out(SCENE_MISSING)
            step, archived = arch, True

    arts = (await ctx.db.execute(
        select(_RUN_ARTIFACT).where(_RUN_ARTIFACT.c.run_id == row.source_run_id)
        .order_by(_RUN_ARTIFACT.c.created_at)
    )).all()
    # 用 .all() 而不是 .scalars()：`select(<Table>)` 是 Core 投影，`.scalars()` 只取**第一列**
    # （= run_id，一串字符串），下面 `a.step_key` 当场 AttributeError。Core 的 Row 本身就按
    # 列名属性访问，.all() 拿到的正是要的形状。
    # 制品按「这一步 + run 级（step_key 为 NULL）」筛：同 run 另一步的截图混进来，
    # 用户就得在几张图里猜哪张是这一步 —— 省下的功夫挪到了人身上。
    # （用例类汇总节点的截图不在这一筛里，由 _scene_artifacts 从 detail 摘要补，判据写在那儿。）
    picked = [a for a in arts if a.step_key is None or a.step_key == row.source_step_key]
    run_out = schemas.DefectSceneRun(
        id=run.id, subject_type=run.subject_type, subject_name=run.subject_name,
        status=run.status, trigger=run.trigger,
        started_at=schemas.iso(run.started_at), finished_at=schemas.iso(run.finished_at),
        elapsed_ms=run.elapsed_ms,
    )
    step_out = None
    if step is not None:
        # 归档行的 detail 恒不存在（冷表就没有这一列），所以 archived 的 detail 传 None。
        step_out = schemas.DefectSceneStep(
            step_key=step.step_key, row_no=step.row_no, kind=step.kind, status=step.status,
            subject_name=step.subject_name, elapsed_ms=step.elapsed_ms,
            detail=(None if archived else step.detail),
        )
    return _scene_out(SCENE_ARCHIVED if archived else SCENE_OK,
                      run=run_out, step=step_out,
                      artifacts=_scene_artifacts(step_out, picked))


# ══════════════════════════ 缺口⑧：第三方缺陷平台集成 ══════════════════════════
#
# 适配器在 defect/platforms/（注册表 + 抽象基类 + jira/tapd 骨架，zentao/azure_devops 留位）。
# 平台配置存 kv_setting（表名反射，不 import schedule 的 ORM——契约 1），key 规则：
#   `defect_platform:<project_id>`（项目级：不同项目可连不同平台实例；token 存 value JSON，
#   读出不回显）。


KV_SETTING = table(
    "kv_setting", column("key"), column("value", JSON),
    column("id"), column("created_at"), column("updated_at"),
)


def _platform_key(project_id: str) -> str:
    return "defect_platform:" + project_id


async def _platform_config(db, project_id: str) -> dict[str, Any] | None:
    """读项目级平台配置（缺行 = 没配过，返回 None）。value 是 JSON 列，反射自动反序列化。"""
    return (await db.execute(
        select(KV_SETTING.c.value).where(KV_SETTING.c.key == _platform_key(project_id))
    )).scalar_one_or_none()


async def _platform_config_write(db, project_id: str, value: dict) -> None:
    """upsert 平台配置（kv_setting 无项目列，项目作用域编在 key 里，D389 同款）。"""
    from app.core.db import new_id  # 局部 import：与 taskcenter 同款，避免动文件头 import 区

    now = datetime.now(UTC).replace(tzinfo=None)
    key = _platform_key(project_id)
    existing = (await db.execute(
        select(KV_SETTING.c.value).where(KV_SETTING.c.key == key))).scalar()
    if existing is not None:
        await db.execute(update(KV_SETTING).where(KV_SETTING.c.key == key)
                         .values(value=value, updated_at=now))
    else:
        await db.execute(insert(KV_SETTING).values(id=new_id(), key=key, value=value,
                                                    created_at=now, updated_at=now))


def _adapter_or_422(name: str) -> Any:
    """按注册表名取适配器；未注册 422（platform 必须是注册表里的名字）。"""
    from app.modules.defect.platforms import PLATFORM_REGISTRY

    if name not in PLATFORM_REGISTRY:
        raise ApiError("unknown_platform", "未知的缺陷平台：" + name, 422,
                       {"platform": name, "known": sorted(PLATFORM_REGISTRY.keys())})


@service(
    perm="defect:defect:read", effect="read", name="defect_platform_list",
    description="已注册的第三方缺陷平台列表（含留位空壳）与本项目是否已配置",
    http={"method": "GET", "path": "/defects/platforms", "tags": ["defect"]},
)
async def defect_platform_list(payload: schemas.DefectPlatformListIn, ctx) -> schemas.DefectPlatformListOut:
    """平台列表：注册表全量 + 本项目配置状态（configured）。

    读位复用 `defect:defect:read`：平台列表只是「有哪些平台可连」的目录，不是平台数据本身；
    不新造读位 = 不出现「能看缺陷列表却看不到平台目录」或反过来的错位。
    """
    from app.modules.defect.platforms import PLATFORM_REGISTRY, registered_platforms

    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:read")
    assert ctx.db is not None
    cfg = await _platform_config(ctx.db, payload.project_id)
    labels = {"jira": "Jira", "tapd": "Tapd", "zentao": "ZenTao", "azure_devops": "Azure DevOps"}
    items = [schemas.DefectPlatformOut(
        name=n, label=labels.get(n, n),
        configured=cfg is not None and cfg.get("platform") == n,
    ) for n in registered_platforms()]
    assert PLATFORM_REGISTRY, "平台注册表为空（platforms/__init__ 没登记？）"
    return schemas.DefectPlatformListOut(items=items)


@service(
    perm="defect:defect:update", effect="write", name="defect_platform_config",
    description="配置项目的第三方缺陷平台连接（URL/token/project_key；token 写入后不回显）",
    http={"method": "POST", "path": "/defects/platforms/config", "tags": ["defect"]},
)
async def defect_platform_config(payload: schemas.DefectPlatformConfigIn, ctx) -> schemas.DefectPlatformConfigOut:
    """写平台配置（kv_setting upsert）。

    token 只进不出：响应里只有 configured 布尔，没有 token 字段——「写进去就再也不出来」
    是安全侧的确定形状，前端也不需要再读回来展示。
    """
    from app.modules.defect.platforms import PLATFORM_REGISTRY

    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:update")
    assert ctx.db is not None
    if payload.platform not in PLATFORM_REGISTRY:
        raise ApiError("unknown_platform", "未知的缺陷平台：" + payload.platform, 422,
                       {"platform": payload.platform, "known": sorted(PLATFORM_REGISTRY.keys())})
    value = {
        "platform": payload.platform,
        "platform_url": payload.platform_url,
        "token": payload.token,
        "project_key": payload.project_key,
    }
    await _platform_config_write(ctx.db, payload.project_id, value)
    await ctx.db.commit()
    return schemas.DefectPlatformConfigOut(
        project_id=payload.project_id, platform=payload.platform,
        platform_url=payload.platform_url, project_key=payload.project_key,
        configured=True,
    )


@service(
    perm="defect:defect:update", effect="write", name="defect_platform_sync",
    description="从第三方平台同步缺陷到本项目（取配置→适配器→按 platform+external_key 幂等落库；"
                "适配器未接入真实平台时返回空清单与 0 计数，结果分解 scanned/created/updated/skipped）",
    http={"method": "POST", "path": "/defects/platforms/sync", "tags": ["defect"]},
)
async def defect_platform_sync(payload: schemas.DefectPlatformSyncIn, ctx) -> schemas.DefectPlatformSyncOut:
    """触发一次平台同步。

    **一期是 stub，这是有意的**：没有可连的真实第三方平台，同步逻辑不真发 HTTP
    （tests/test_gap8 用 monkeypatch httpx 断言零调用钉住）。接口形状完整——取配置、
    建适配器、调 sync_issues、按 (platform, external_key) 幂等落库——二期把适配器
    的 stub 换成真实现即可，服务层一行不改。

    写位复用 `defect:defect:update`：同步是「把外部缺陷写进本项目缺陷表」，与手工建缺陷
    同一种权限判断，不新造位。幂等键 = (platform, external_key)：已存在只更新平台侧三列，
    不存在走 defect_create 同款路径（模板解析 + 取号 + 起始态）新建本地行。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:update")
    assert ctx.db is not None
    cfg = await _platform_config(ctx.db, payload.project_id)
    if cfg is None or cfg.get("platform") != payload.platform:
        raise ApiError("platform_not_configured",
                       "本项目未配置该平台，请先在平台设置里配置连接", 422,
                       {"platform": payload.platform})
    _adapter_or_422(payload.platform)
    from app.modules.defect.platforms import get_adapter

    adapter = get_adapter(payload.platform, cfg)
    # 0126：增量起点透传（不传 = 全量）；只有传了 since 才带参，兼容无参 stub/替身。
    external = (
        await adapter.sync_issues(since=payload.since)
        if payload.since else await adapter.sync_issues()
    )
    created = updated = skipped = 0
    for item in external:
        external_key = str(item.get("external_key", ""))
        if not external_key:
            skipped += 1
            continue
        existing = (await ctx.db.execute(
            select(Defect).where(Defect.project_id == payload.project_id,
                                 Defect.platform == payload.platform,
                                 Defect.external_key == external_key)
        )).scalar_one_or_none()
        if existing is not None:
            existing.platform_status = item.get("status")
            existing.updated_by = ctx.user_id
            updated += 1
            continue
        resolved = await _resolve_template(ctx, payload.project_id, None)
        num = await _next_num(ctx, payload.project_id)
        flow = await defect_flow.load_flow(ctx.db, payload.project_id)
        row = Defect(project_id=payload.project_id, num=num, template_id=resolved.template_id,
                     title=str(item.get("title", external_key)),
                     description=item.get("description"), status=flow.start_key,
                     # priority 词表是 P0-P3（models.PRIORITIES）；平台给的值不在词表就落 P2。
                     priority=item.get("priority") if item.get("priority") in ("P0", "P1", "P2", "P3") else "P2",
                     platform=payload.platform, external_key=external_key,
                     platform_status=item.get("status"),
                     recycled=False, created_by=ctx.user_id, updated_by=ctx.user_id)
        ctx.db.add(row)
        await ctx.db.flush()
        created += 1
    await ctx.db.commit()
    return schemas.DefectPlatformSyncOut(
        platform=payload.platform, synced=created + updated, stub=True,
        scanned=len(external), created=created, updated=updated, skipped=skipped,
    )


@service(
    perm="defect:defect:read", effect="read", name="defect_platform_transitions",
    description="缺陷的平台状态流转只读面：platform/platform_status/external_key + 适配器 transitions()。"
                "占位适配器（未接真实平台）transitions 为空列表，前端只展示已同步平台状态与诚实说明，不造假流转",
    http={"method": "GET", "path": "/defects/{defect_id}/platform-transitions", "tags": ["defect"]},
)
async def defect_platform_transitions(payload: schemas.DefectPlatformTransitionsIn,
                                      ctx) -> schemas.DefectPlatformTransitionsOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("defect:defect:read")
    assert ctx.db is not None
    row = await _defect(ctx.db, payload.project_id, payload.defect_id)
    out = schemas.DefectPlatformTransitionsOut(
        defect_id=row.id, platform=row.platform, external_key=row.external_key,
        platform_status=row.platform_status,
    )
    if not row.platform:
        out.note = "本地缺陷未关联第三方平台；platform_status 为空是「未同步」这一档"
        return out
    cfg = await _platform_config(ctx.db, payload.project_id)
    out.configured = cfg is not None and cfg.get("platform") == row.platform
    try:
        from app.modules.defect.platforms import get_adapter

        adapter = get_adapter(row.platform, cfg if out.configured else None)
        edges = await adapter.transitions()
    except Exception:  # noqa: BLE001 - 平台目录/适配器缺失时如实回空表，不把详情拖垮
        edges = []
    for e in edges or []:
        frm = e.get("from_key", e.get("from"))
        to = e.get("to_key", e.get("to"))
        if frm is None or to is None:
            continue
        out.transitions.append(schemas.DefectPlatformTransition(
            from_key=str(frm), to_key=str(to)))
    return out
