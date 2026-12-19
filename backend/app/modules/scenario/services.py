"""场景资产 @service：CRUD + 乐观锁 + 校验 + 回收站 + 引用检测（计划 Task 10）。

- scenario_create/update 的 step_graph 走 T4 graph.validate()：有 issue → 422
  validation_error + details.issues（画布问题面板可直接消费）。validate 是保存期唯一
  口径，引擎与画布与这里的结论不可能分叉。
- update 带 version 乐观锁：不匹配 → 409 conflict + details.current_version
  （Review Focus 5）。成功则 version+=1、重算 step_count、记 updated_by。
- scenario_get 返回 live issues：打开老场景就看见问题，不必等保存报错。
- scenario_purge：tool=False + 输名确认 + 仅回收站可 purge（R53，与接口/用例同手感）。
- scenario_references：给 definition_id 或 case_id，返回引用的**未回收**场景 + 命中
  步骤 key 列表（Review Focus 9 的资产侧：data_set_delete 的 used_by 口径由协调者接入）。
"""
from __future__ import annotations

import copy
from collections.abc import Callable
from datetime import UTC, datetime
from types import SimpleNamespace
from typing import Any

from pydantic import BaseModel
from sqlalchemy import (
    JSON,
    Boolean,
    DateTime,
    Integer,
    String,
    case,
    column,
    delete,
    func,
    insert,
    select,
    table,
)

from app.core.db import new_id
from app.core.errors import ApiError, Page, paginate, paginate_desc, paginate_page
from app.core.permissions import match_perm
from app.core.service import ServiceResult, ensure_project_access, service, trigger_from_entry
from app.core.versioning import assert_version, resolve_version_id
from app.modules.scenario import schemas
from app.modules.scenario.graph import (
    SCENARIO_KIND,
    check_scenario_refs,
    iter_nodes,
    scan_nodes,
    validate,
)
from app.modules.scenario.models import (
    STATUS_RECYCLED,
    Scenario,
    ScenarioFollower,
    ScenarioRevision,
    sc_now,
)
from app.modules.scenario.module_services import _mod
from app.modules.scenario.snapshot import (
    SNAPSHOT_ASSET_TYPE,
    build_scenario_snapshot,
    next_ref_step_key,
    parse_snapshot,
)
from app.shared.assertions import prune_rows
from app.shared.filter_registry import FieldDecl, ListViewFilter, register
from app.shared.filters import _like
from app.shared.plan_refs import plan_blocked, plan_refs
from app.shared.reorder import ReorderIn, ReorderOut, reorder_subset, sort_key
from app.shared.tags import join_tags, split_tags
from app.shared.visibility import assert_row_visible, visible_clause

# 回收站「删除人」列的人名来源（§11.4.18）：表名反射而非 import iam.models——领域模块之间
# 零横向 import 是 import-linter 契约 1 守着的红线。形状照 workbench/model_usage.py 的
# 同款 APP_USER（那边是 composition 层，这份是 scenario 域自己的；两份各守各的调用点）。
APP_USER = table("app_user", column("id"), column("name"))

# 接口定义 → 它的用例 id（§11.4.3「场景引用」Tab 按 definition_id 查时展开用）。表名反射
# 而非 import api_test，与上面 APP_USER 同理由（契约 1 零横向 import）。
# 为什么不走 REGISTRY 调 api_case_list：那条路先过 `api:case:read`，会把「这个接口被 N 个
# 场景引用」对只有 `scenario:read` 的人整块拒掉——而这条信息本来就归 scenario:read 管。
# 代价是本文件自己认一次软删口径 status=='normal'，由 test_definition_refs 钉住。
# 0140：name/project_public/owner_id 是「场景批量引用导入」查来源用例可读性与快照名用的，
# 与上面 id/project_id/definition_id/status 同一张反射表；接线之外的用到页面不出读面。
API_CASE = table("api_case", column("id"), column("project_id"),
                 column("definition_id"), column("status"), column("name"),
                 column("project_public"), column("owner_id"))

# 0140：场景版本快照侧表（迁移 0119 建表，本文件通过表名反射读写——不 import versioning
# 的模型，契约 1 零横向 import）。asset_type 固定 "api_scenario"，ref_id = 场景 id（场景
# 无血缘表，同版本线用同一 id）；唯一键 (project_id, asset_type, ref_id, version_no)。
AVS = table("asset_version_snapshot", column("id", String(36)),
            column("project_id", String(36)), column("asset_type", String(32)),
            column("asset_id", String(36)), column("ref_id", String(36)),
            column("version_no", Integer), column("name_snapshot", String(255)),
            column("content_json", JSON), column("edit_note", String(512)),
            column("created_by", String(36)), column("created_at", DateTime),
            column("updated_at", DateTime))

# 场景绑环境（env_id）的归属校验用（D181）。表名反射而非 import env.models——领域模块之间
# 零横向 import 是 import-linter 契约 1 的红线，与上面 APP_USER/API_CASE 同理由。
ENVIRONMENT = table("environment", column("id"), column("project_id"), column("name"))

# P1③：场景运行选资源池时的归属校验用（R-6 已把池定在计划级，这里把「本次运行想用的池」
# 校验进 run 快照）。表名反射而非 import platform_ops.models——领域模块之间零横向 import
# 是 import-linter 契约 1 的红线，与上面 ENVIRONMENT/API_CASE 同理由。
RESOURCE_POOL = table("resource_pool", column("id"), column("project_id"),
                      column("name"), column("enabled"))

# D292：场景列表的「运行环境 / 通过率」补列。通过率只取终态（passed/failed/error），
# queued/running/cancelled 不是结论，不进分母；与报告中心同一口径。
RUN_RECORD = table("run_record", column("project_id"), column("subject_type"),
                   column("subject_id"), column("status"))
PROJECT_VERSION = table("project_version", column("id"), column("project_id"), column("name"))

# 0133：场景列表的定时真相（cron / 启用 / 任务数）与定时状态筛选。表名反射而非 import
# schedule.models——领域模块之间零横向 import 是 import-linter 契约 1 的红线，与上面
# ENVIRONMENT/API_CASE 同理由。只借读列，不写 schedule 表。
SCHEDULE_TASK = table("schedule_task", column("id"), column("project_id"),
                      column("subject_type"), column("subject_id"), column("cron"),
                      column("enabled"))

# 0133：场景绑定环境组的归属校验/回显名（同上表名反射，零横向 import）。
ENVIRONMENT_GROUP = table("environment_group", column("id"), column("project_id"),
                          column("name"))
ENVIRONMENT_GROUP_ITEM = table("environment_group_item", column("group_id"),
                               column("env_id"), column("project_id"), column("sort"))


def _issues_for(graph: dict | None) -> list[dict]:
    """live issue（纯 T4 validate；对任何输入都返回列表，绝不抛异常）。"""
    return validate(graph or {"version": 1, "nodes": []})


def _step_count(graph: dict | None) -> int:
    if not isinstance(graph, dict):
        return 0
    n = sum(1 for _ in iter_nodes(graph))
    return n


def _produced(s: Scenario) -> list[dict[str, str]]:
    return [{"kind": "scenario", "id": s.id, "name": s.name, "link": "/scen/" + s.id}]


def _iso(dt: datetime | None) -> str | None:
    """datetime → 带时区标记的 ISO；None 透传（前端画「—」）。

    对外时间戳必须有偏移标记：裸 naive 字符串到了前端 `new Date()` 会**按本地时区**解析，
    整页时间差 8 小时（events.py 里同一件事已经踩过一次，ledger 也记着）。
    ORM 读回来的 datetime 由 UtcDateTime 挂了 tzinfo=UTC，走这里是个 no-op；留着的理由是
    唯一口径：以后谁改成裸 SQL 取时间列（list_projects 就是那种列元组写法）或传进 naive 值，
    在这一个函数里被兜住，而不是在某个字段上静默少个 +00:00。
    """
    if dt is None:
        return None
    return (dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt).isoformat()


def _revision_digest(s: Scenario) -> dict[str, Any]:
    """D262：变更历史快照（只取可安全落盘的摘要）。

    敏感值一律降级成摘要：`variables` 只留键名（值可能是 token/密码），`step_graph`
    只留步骤数（节点 config 里可能内嵌鉴权头）。其余标量字段本身不含密钥，按值记录。
    前后两份 digest 逐键比较即得到 changed；键集合在这里一处定义，读写两侧不会分叉。
    """
    return {
        "name": s.name,
        "priority": s.priority,
        # D284：标签进历史摘要（标签本身不是敏感值，按数组记录）
        "tags": split_tags(s.tags),
        "module_id": s.module_id,
        "fail_fast": bool(s.fail_fast),
        "max_runtime_ms": s.max_runtime_ms,
        "env_id": s.env_id,
        "description": s.description or "",
        "share_cookie": bool(s.share_cookie),
        "headers": {"keys": sorted((s.headers or {}).keys())},
        "env_group_id": s.env_group_id,
        "project_public": bool(s.project_public),
        "step_graph": {"step_count": s.step_count},
        "variables": {"keys": sorted((s.variables or {}).keys())},
        "common_assertions": {"count": len(s.common_assertions or [])},
    }


# ──────────────── 0140：场景版本快照（asset_version_snapshot）落库/读取 ────────────────

async def _save_version_snapshot(db, s: Scenario, *, created_by: str | None,
                                 edit_note: str | None = None) -> None:
    """把场景当前内容写成该版本号的一条快照（同 (project, asset_type, ref_id, version) 幂等）。

    写快照发生在版本号已经 +1 之后（create 的 v1 / update 的新版本 / 恢复后的新版本），
    所以快照始终对应该版本的**新内容**；同版本已有行时只刷新内容，不重复插（唯一键兜底）。
    `content_json` 是完整可回放快照（含 step_graph/variables）——它住 `asset_version_snapshot`，
    不进 `scenario_revision` 的 changed 摘要，所以 D262「历史响应不泄露变量值」口径不破。
    """
    snap = build_scenario_snapshot(s)
    now = sc_now()
    hit = (await db.execute(select(AVS.c.id).where(
        AVS.c.project_id == s.project_id,
        AVS.c.asset_type == SNAPSHOT_ASSET_TYPE,
        AVS.c.ref_id == s.id,
        AVS.c.version_no == s.version,
    ))).first()
    if hit is None:
        await db.execute(AVS.insert().values(
            id=new_id(), project_id=s.project_id, asset_type=SNAPSHOT_ASSET_TYPE,
            asset_id=s.id, ref_id=s.id, version_no=s.version,
            name_snapshot=str(s.name or "")[:255], content_json=snap,
            edit_note=edit_note, created_by=created_by, created_at=now, updated_at=now,
        ))
    else:
        await db.execute(AVS.update().where(AVS.c.id == hit[0]).values(
            name_snapshot=str(s.name or "")[:255], content_json=snap, updated_at=now,
        ))


async def _read_version_snapshot(db, project_id: str, scenario_id: str,
                                 version_no: int) -> dict | None:
    """读某一版本的完整内容快照；没有/形状不是 dict → None（调用方据 None 报 409/404）。"""
    row = (await db.execute(select(AVS.c.content_json).where(
        AVS.c.project_id == project_id,
        AVS.c.asset_type == SNAPSHOT_ASSET_TYPE,
        AVS.c.ref_id == scenario_id,
        AVS.c.version_no == version_no,
    ))).first()
    if row is None or not isinstance(row[0], dict):
        return None
    return row[0]


async def _snapshot_versions(db, project_id: str, scenario_id: str,
                             versions: set[int]) -> set[int]:
    """一次查询把一页历史里「有完整快照」的版本号挑出来（不逐行 N+1）。"""
    if not versions:
        return set()
    rows = (await db.execute(select(AVS.c.version_no).where(
        AVS.c.project_id == project_id,
        AVS.c.asset_type == SNAPSHOT_ASSET_TYPE,
        AVS.c.ref_id == scenario_id,
        AVS.c.version_no.in_(sorted(versions)),
    ))).scalars().all()
    return {int(v) for v in rows if v is not None}


async def _delete_version_snapshots(db, project_id: str, scenario_ids: list[str]) -> None:
    """场景彻底删除时显式清快照（全库无外键，与 ScenarioRevision 同一条级联纪律）。"""
    if not scenario_ids:
        return
    await db.execute(delete(AVS).where(
        AVS.c.project_id == project_id,
        AVS.c.asset_type == SNAPSHOT_ASSET_TYPE,
        AVS.c.asset_id.in_(sorted(scenario_ids)),
    ))


def _issue_messages(issues: list[dict]) -> list[str]:
    """graph.validate/check_scenario_refs 的 issue → 给前端逐条看的短句（保留 code 于括号内）。"""
    out: list[str] = []
    for it in issues or []:
        if not isinstance(it, dict):
            continue
        msg = str(it.get("message") or "").strip()
        code = str(it.get("code") or "").strip()
        if msg:
            out.append(msg + ("（" + code + "）" if code else ""))
    return out


def _out(s: Scenario, *, issues: list[dict] | None = None, produced: bool = False,
         created_by_name: str | None = None, env_name: str | None = None,
         pass_rate: float | None = None, version_name: str | None = None) -> schemas.ScenarioOut:
    return schemas.ScenarioOut(
        id=s.id, project_id=s.project_id, module_id=s.module_id, name=s.name, status=s.status,
        priority=s.priority, step_graph=s.step_graph, variables=dict(s.variables or {}),
        var_types=dict(s.var_types or {}),
        fail_fast=bool(s.fail_fast), max_runtime_ms=s.max_runtime_ms, env_id=s.env_id,
        description=s.description, headers=dict(s.headers or {}),
        share_cookie=bool(s.share_cookie), env_group_id=s.env_group_id,
        common_assertions=list(s.common_assertions or []),
        tree_dataset=s.tree_dataset,
        ctr_state=s.ctr_state,
        tags=split_tags(s.tags),
        owner_id=s.owner_id, project_public=s.project_public, version=s.version,
        step_count=s.step_count, last_run_at=_iso(s.last_run_at),
        last_run_status=s.last_run_status, updated_by=s.updated_by,
        created_at=_iso(s.created_at), updated_at=_iso(s.updated_at),
        created_by=s.created_by, created_by_name=created_by_name,
        env_name=env_name, pass_rate=pass_rate,
        version_id=s.version_id, version_name=version_name,
        issues=issues if issues is not None else _issues_for(s.step_graph),
        produced=(_produced(s) if produced else []),
    )


async def _scen(db, project_id: str, scenario_id: str) -> Scenario:
    s = (await db.execute(select(Scenario).where(Scenario.id == scenario_id,
                                                 Scenario.project_id == project_id))).scalar_one_or_none()
    if s is None:
        raise ApiError("not_found", "场景不存在", 404, {"scenario_id": scenario_id})
    return s


async def _followed_ids(db, scenario_ids: list[str], user_id: str) -> set[str]:
    """D333：本页一次 IN 查「这些人里我关注了哪些」，避免逐行 N+1。"""
    if not scenario_ids or not user_id:
        return set()
    rows = (await db.execute(select(ScenarioFollower.scenario_id).where(
        ScenarioFollower.scenario_id.in_(scenario_ids),
        ScenarioFollower.user_id == user_id))).scalars().all()
    return set(rows)


async def _follower_count(db, scenario_id: str) -> int:
    return int((await db.execute(select(func.count()).select_from(ScenarioFollower).where(
        ScenarioFollower.scenario_id == scenario_id))).scalar_one())


async def _env_group(db, project_id: str, group_id: str) -> str:
    """0133：场景绑环境组前的归属校验（形状照 `_env`）；返回组名供调用方回显。

    查不到（不存在/跨项目）一律 404「环境组不存在」——与 `_env` 同尺，不泄露存在性。
    """
    row = (await db.execute(select(ENVIRONMENT_GROUP.c.name).where(
        ENVIRONMENT_GROUP.c.id == group_id,
        ENVIRONMENT_GROUP.c.project_id == project_id))).first()
    if row is None:
        raise ApiError("not_found", "环境组不存在", 404, {"env_group_id": group_id})
    return str(row[0])


async def _group_first_env_id(db, project_id: str, group_id: str | None) -> str | None:
    """0140：环境组解析为组内首个仍存在的环境（与 testplan._env_group_env_id 同序）。"""
    if not group_id:
        return None
    await _env_group(db, project_id, group_id)
    rows = (await db.execute(select(ENVIRONMENT_GROUP_ITEM.c.env_id).where(
        ENVIRONMENT_GROUP_ITEM.c.group_id == group_id,
        ENVIRONMENT_GROUP_ITEM.c.project_id == project_id,
    ).order_by(ENVIRONMENT_GROUP_ITEM.c.sort, ENVIRONMENT_GROUP_ITEM.c.env_id))).all()
    for (eid,) in rows:
        hit = (await db.execute(select(ENVIRONMENT.c.id).where(
            ENVIRONMENT.c.id == eid, ENVIRONMENT.c.project_id == project_id))).first()
        if hit is not None:
            return str(eid)
    raise ApiError("validation_failed", "环境组内没有可用环境，请先给环境组添加环境", 422,
                   {"env_group_id": group_id})


async def _schedule_map(db, project_id: str, scenario_ids: list[str]) -> dict[str, dict]:
    """0133：一次查询补齐一页场景的定时真相（cron/启用/任务数），不逐行 N+1。

    多条任务口径（诚实优先）：schedule_enabled = 至少一条 enabled=1；
    schedule_cron = 启用中按 id 升序的第一条 cron（没有启用的 = None，不拿停用任务的
    cron 冒充生效中的）；schedule_task_count = 全部任务数（含停用），用来区分
    「有任务但全停用」与「从未配置」。
    """
    if not scenario_ids:
        return {}
    rows = (await db.execute(
        select(SCHEDULE_TASK.c.subject_id, SCHEDULE_TASK.c.cron, SCHEDULE_TASK.c.enabled)
        .where(SCHEDULE_TASK.c.project_id == project_id,
               SCHEDULE_TASK.c.subject_type == "scenario",
               SCHEDULE_TASK.c.subject_id.in_(sorted(scenario_ids)))
        .order_by(SCHEDULE_TASK.c.id))).all()
    out: dict[str, dict] = {}
    for sid, cron, enabled in rows:
        rec = out.setdefault(str(sid), {"count": 0, "cron": None, "enabled": False})
        rec["count"] += 1
        if int(enabled or 0) == 1:
            rec["enabled"] = True
            if rec["cron"] is None:
                rec["cron"] = str(cron)
    return out


async def _env(db, project_id: str, env_id: str) -> None:
    """D181：场景绑环境前的归属校验（形状照 module_services._mod / env_update 的取行 + 404）。

    环境行按 (id, project_id) 双条件取——查不到（不存在、或在别的项目）都回 404「环境不存在」，
    与不存在同码、不泄露存在性（env/services.py resolve_env 的既有口径：跨项目 env 与
    不存在是同一句话）。修的是 D181：B 项目的场景此前可以写上 A 项目环境的 id，保存全绿，
    到点运行才在执行链路 404——病因与现场隔着一次运行。
    """
    hit = (await db.execute(select(ENVIRONMENT.c.id).where(
        ENVIRONMENT.c.id == env_id, ENVIRONMENT.c.project_id == project_id))).first()
    if hit is None:
        raise ApiError("not_found", "环境不存在", 404, {"env_id": env_id})


# P1③：场景运行选资源池的归属校验（镜像 testplan/services.py 的 _pool_ref，表名反射
# 而非 import platform_ops——契约 1 零横向 import）。三种不合法分开说人话：不存在/跨项目
# 与已停用是两句不同的话，状态码刻意用 400 不用 404（testplan 的家规：「你提交的配置值
# 是坏的」，不是「你要操作的对象丢了」）。返回 (id, name) 给 run 快照记「跑在哪个池」。
_POOL_MISSING = "选择的资源池不存在，请重新选择"
_POOL_DISABLED = "资源池「{name}」已被停用，请改用别的池或先到资源池页启用"


async def _pool_ref(db, project_id: str, pool_id: str) -> tuple[str, str]:
    """按 (id, project_id, enabled) 校验资源池，返回 (id, name)。查不到/跨项目 → 400；已停用 → 400。"""
    hit = (await db.execute(
        select(RESOURCE_POOL.c.id, RESOURCE_POOL.c.name, RESOURCE_POOL.c.enabled)
        .where(RESOURCE_POOL.c.id == pool_id, RESOURCE_POOL.c.project_id == project_id)
    )).first()
    if hit is None:
        raise ApiError("invalid", _POOL_MISSING, 400, {"resource_pool_id": pool_id})
    pool_id_, name, enabled = hit
    if not enabled:
        raise ApiError("invalid", _POOL_DISABLED.format(name=name), 400,
                       {"resource_pool_id": pool_id_})
    return pool_id_, name


async def _user_names(db, user_ids: set[str]) -> dict[str, str]:
    """id→人名的小查询（形状照 workbench/model_usage.py 的 _user_names，域内自抄一份：
    领域模块之间零横向 import，也不为一份两用的映射去新建 core/ helper）。

    查不到的 id 不在结果里——调用方落到 None，前端画「—」；用 id 冒充人名是把 uuid
    摊给业主看。
    """
    if not user_ids:
        return {}
    return {
        r[0]: r[1] for r in (await db.execute(
            select(APP_USER.c.id, APP_USER.c.name).where(APP_USER.c.id.in_(sorted(user_ids)))
        )).all()
    }


# ──────────────── D338 ③：保存期的跨图口径 ────────────────

def _refs_sub_scenario(graph: Any) -> bool:
    """图里有没有带 ref 的 scenario 步骤（跨图校验的分母哨）。

    没有就不必为这次保存把全项目场景的图读一遍——`check_scenario_refs` 要拿子图，
    代价是整项目 JSON 列一趟。缺 ref 的那一格归 validate 的 missing_ref，跨图不重复报。
    """
    return any(kind == SCENARIO_KIND and ref
               for _k, kind, ref, _p, _f in scan_nodes(graph))


async def _sub_graph_hook(db, project_id: str) -> Callable[[str], Any]:
    """给 `check_scenario_refs` 喂子图：本项目**未回收**场景 id → step_graph，一次查全。

    回收站与别的项目的场景一律落到 None：`check_scenario_refs` 把非 dict 折成
    `scenario_ref_unresolved`，与运行时 `scenario_resolve` 的 not_found 同一口径——
    「引用一个回收站里的场景」在保存期就该说出口，不等运行时替它兜。

    这里刻意**不**用本次草稿顶替库里 `self_id` 那一格，因为顶替永远不会被读到：
    `check_scenario_refs` 把 `self_id` 放进 chain 起步，所以「子孙指回本场景」一律先撞
    `scenario_ref_cycle` 分支就 continue，`sub_graph_of(self_id)` 根本不会被调用。换句话说
    「A 草稿新增 A→B、库里 B→A」这种环判得到靠的是**按 id 比 chain**，不是按图比内容——
    所以传新图进来既不必要也不充分（2026-11-28 实测：删掉顶替后
    `test_update_draft_adding_a_back_edge_is_a_cycle` 照红）。
    """
    rows = (await db.execute(select(Scenario.id, Scenario.step_graph).where(
        Scenario.project_id == project_id, Scenario.status == "normal"))).all()
    return {r[0]: r[1] for r in rows}.get


async def _all_issues(db, graph: dict | None, *, project_id: str,
                      self_id: str = "") -> list[dict]:
    """单图 `validate` + 跨图 `check_scenario_refs`，返回合并后的 issue 清单。

    为什么保存/调试必须两条尺一起量：`validate` 一次只看一张图，跨图四条（环 / 层数 /
    组合键长 / 组合展开量）只有拿到别场景的图才算得出来。而**运行时的护栏是第三套尺**
    （`h_scenario` 撞的是执行期深度闸），三套尺必须对同一条链给同一个结论，判据见
    tests/test_d338_scenario_ref_db.py 的 `test_runtime_and_save_time_depth_rulers_agree`。

    `self_id` 只在 update/debug 传：它给环检测当 chain 的起点（自己也参与环），并给文案
    当路径首段。新建时留空——那一行还不存在，没有 id 可比。

    issue 清单原样返回、不在这里抛：保存与调试各有自己的话术（「场景校验未通过」/
    「调试图校验未通过」），两条都已被测试钉住字面量，合并成一句话会打红它们。
    """
    issues = _issues_for(graph)
    if _refs_sub_scenario(graph):
        hook = await _sub_graph_hook(db, project_id)
        issues = issues + check_scenario_refs(graph, self_id=self_id, sub_graph_of=hook)
    return issues


async def _validate_for_save(db, graph: dict | None, *, project_id: str,
                             self_id: str = "") -> int:
    """保存期拦截：有 issue → 422 validation_error + details.issues；否则返回步骤数。"""
    issues = await _all_issues(db, graph, project_id=project_id, self_id=self_id)
    if issues:
        raise ApiError("validation_error", "场景校验未通过：请先处理问题面板里的 " +
                       str(len(issues)) + " 个问题", 422, {"issues": issues})
    return _step_count(graph)


# D214：场景列表的可筛面（D47-a 三件套从 api/plan/ui_case 铺到场景页）。字段全是
# Scenario 上真实存在的业务列；project_id / recycled / module_id / module_ids / keyword
# 仍是顶层参数——前两个管越权与视图，后三个是页面既有入口（模块树 / 快捷搜索），
# 进了 filter 就是让两套开关抢同一个名字。
SCENARIO_LIST_FILTER = ListViewFilter(
    view_type="scenario",
    label="场景编排",
    fields={
        "name": FieldDecl(Scenario.name, "text", "场景名称", nullable=False),
        "priority": FieldDecl(Scenario.priority, "enum", "优先级", nullable=False),
        "module_id": FieldDecl(Scenario.module_id, "id", "所属模块"),
        "env_id": FieldDecl(Scenario.env_id, "id", "所属环境"),
        "owner_id": FieldDecl(Scenario.owner_id, "id", "负责人"),
        "fail_fast": FieldDecl(Scenario.fail_fast, "bool", "失败即停", nullable=False),
        "max_runtime_ms": FieldDecl(Scenario.max_runtime_ms, "number", "超时上限(ms)"),
        "project_public": FieldDecl(Scenario.project_public, "bool", "项目内公开", nullable=False),
        "step_count": FieldDecl(Scenario.step_count, "number", "步骤数", nullable=False),
        "last_run_at": FieldDecl(Scenario.last_run_at, "time", "最近执行时间"),
        "last_run_status": FieldDecl(Scenario.last_run_status, "enum", "最近执行结果"),
        "updated_by": FieldDecl(Scenario.updated_by, "id", "更新人"),
        "created_at": FieldDecl(Scenario.created_at, "time", "创建时间", nullable=False),
        "updated_at": FieldDecl(Scenario.updated_at, "time", "更新时间", nullable=False),
    },
)
register(SCENARIO_LIST_FILTER)


async def _pass_rates(db, project_id: str, scenario_ids: list[str]) -> dict[str, float]:
    """D292：一页场景的通过率（终态口径），一次 GROUP BY，无终态不进结果。

    D325 口径裁定：fake_error 分子分母都不进。误报的定义是「命中已知问题、这次不追究」，
    算进分母就是用已知故障压低通过率（与 skip 在 notify/report 的 pass_rate 里同法剔除）；
    算进分子更是谎报通过。刻意把选择写成「分母谓词里没有 fake_error」而不是「终态谓词减一」，
    让改动者一眼看出这是选择而不是漏改。场景列表因此与 MS 的场景通过率同尺。
    """
    if not scenario_ids:
        return {}
    rows = (await db.execute(
        select(RUN_RECORD.c.subject_id,
               func.sum(case((RUN_RECORD.c.status == "passed", 1), else_=0)),
               func.sum(case((RUN_RECORD.c.status.in_(("passed", "failed", "error")), 1), else_=0)))
        .where(RUN_RECORD.c.project_id == project_id,
               RUN_RECORD.c.subject_type == "scenario",
               RUN_RECORD.c.subject_id.in_(scenario_ids))
        .group_by(RUN_RECORD.c.subject_id)
    )).all()
    out: dict[str, float] = {}
    for sid, passed, total in rows:
        n = int(total or 0)
        if n:
            out[str(sid)] = round(int(passed or 0) / n, 4)
    return out


@service(
    perm="scenario:read", effect="read", name="scenario_list",
    description="列出项目下的场景（默认不含回收站；recycled=true 只看已回收；最近结果来自冗余列，不 N+1 查运行记录）",
    http={"method": "GET", "path": "/scenarios", "tags": ["scenario"]},
)
async def scenario_list(payload: schemas.ScenarioListIn, ctx) -> ServiceResult:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:read")
    assert ctx.db is not None
    # D47-b 步 5b：module_ids / keyword 下推到 SQL（此前是前端拉一页回浏览器内存过滤），
    # 与已有的单值 module_id、recycled、可见性谓词 AND 进同一条 where。
    # - module_ids：前端把直属那一个模块 id 发来（场景树徽标本来就是直属计数，两边口径
    #   已一致，不做子树展开——那是另一刀）。None = 不加这一路；[] 与 None 的区分不可混同。
    #   空列表的渲染实测是 `module_id IN (NULL) AND (1 != 1)`（SQLAlchemy 2.1.8 literal render
    #   现跑）——靠那个恒假项匹配不到任何行，不是靠三值逻辑。
    #   真正与现状等价的是**非空**列表也捞不到未分类行：`NULL IN (...)` 不为真，而老代码
    #   `sub.has(r.module_id ?? "__none")`（HEAD scenes.tsx:144）里那个哨兵永远不在集合里
    #   ——未分类在树上不是可选节点（shared/moduleTree.ts:58-60 写死了不为它造假选项）。
    # - keyword：**只打 name 一列**（现状本地框就只搜 name，别顺手加列 = 行为改变）。
    #   转义复用 shared.filters._like + ESCAPE '\\'：用户敲的 % / _ 是字面量。
    #   大小写不敏感靠列的 utf8mb4_0900_ai_ci（步 4 已取证与浏览器 toLowerCase 同宽）。
    #   全空白 = 没筛选（清空输入框和敲了空格是同一件事）。
    stmt = select(Scenario).where(Scenario.project_id == payload.project_id,
                                  visible_clause(Scenario, ctx),
                                  Scenario.status == (STATUS_RECYCLED if payload.recycled else "normal"),
                                  SCENARIO_LIST_FILTER.parse(payload.filter))
    if payload.module_id:
        stmt = stmt.where(Scenario.module_id == payload.module_id)
    if payload.module_ids is not None:
        stmt = stmt.where(Scenario.module_id.in_(payload.module_ids))
    if payload.keyword and payload.keyword.strip():
        kw = payload.keyword.strip()  # 两端空白不进入匹配（用户看不见也删不掉的空格）
        stmt = stmt.where(Scenario.name.like(f"%{_like(kw)}%", escape="\\"))
    # D284：标签精确筛选走 FIND_IN_SET（逗号串上的 LIKE 会把 bug1 命中 bug10）；
    # 全空白 = 不过滤（与 keyword 同尺）。
    if payload.tag and payload.tag.strip():
        stmt = stmt.where(func.find_in_set(payload.tag.strip(), Scenario.tags) > 0)
    if payload.version_id:
        stmt = stmt.where(Scenario.version_id == payload.version_id)
    # D333：只看我关注的（视图轴）。子查询按 (user, project) 收，所以「我在 A 项目关注的
    # 场景」不会漏进 B 项目的列表。
    if payload.followed_by_me:
        stmt = stmt.where(Scenario.id.in_(
            select(ScenarioFollower.scenario_id).where(
                ScenarioFollower.user_id == ctx.user_id,
                ScenarioFollower.project_id == payload.project_id)))
    # 0133：定时状态快捷筛选（对齐 MS schedule 筛选三态）。走 schedule_task 表名反射：
    # 至少一条 enabled=1 = enabled；有任务但全停用 = disabled；一条任务都没有 = none。
    if payload.schedule_state:
        sub = select(SCHEDULE_TASK.c.subject_id).where(
            SCHEDULE_TASK.c.project_id == payload.project_id,
            SCHEDULE_TASK.c.subject_type == "scenario")
        enabled_sub = sub.where(SCHEDULE_TASK.c.enabled == 1)
        if payload.schedule_state == "enabled":
            stmt = stmt.where(Scenario.id.in_(enabled_sub))
        elif payload.schedule_state == "disabled":
            stmt = stmt.where(Scenario.id.in_(sub), Scenario.id.not_in(enabled_sub))
        else:  # none
            stmt = stmt.where(Scenario.id.not_in(sub))
    # 2026-12-11：页码模式按手工顺序（sort=0 排最后）；键集模式仍按 id（游标谓词要求）。
    stmt = stmt.order_by(*((*sort_key(Scenario), Scenario.id)
                           if payload.current is not None else (Scenario.id,)))
    # D47-b 步 5b：cursor 与 current 二选一（同 /api-definitions 步 4b）。
    # 「我在哪」的两套真相一起到场是调用方的 bug，静默择一会把错位藏进翻页里，所以大声 400。
    if payload.current is not None and payload.cursor is not None:
        raise ApiError("bad_request", "cursor 与 current 只能给一个", 400,
                       {"cursor": payload.cursor, "current": payload.current})
    if payload.current is not None:
        # 页码模式在**同一条已排序 stmt** 上 OFFSET：ORDER BY 与键集逐字同一条（判据 5），
        # 且 total 与 items 用的是同一份谓词——筛选在前、数数在后（MS 的 PageHelper 同构）。
        page = await paginate_page(ctx.db, stmt, current=payload.current, size=payload.size)
    else:
        page = await paginate(ctx.db, stmt, cursor_col=Scenario.id, row_key=lambda r: r.id,
                              cursor=payload.cursor, size=payload.size)
    items = [_out(s) for s in page.items]
    # 回收站「删除人」列（§11.4.18）：先分页拿到结果、再对这一页的 id 补一次小查询填名字。
    # 不在 paginate 的 stmt 上 join APP_USER——那会把 items 从 model 变成 tuple，
    # row_key/游标全要跟着改，而本任务只是给列表加一列展示名（改动半径与本任务不成比例）。
    names = await _user_names(ctx.db, {s.updated_by for s in page.items if s.updated_by}
                              | {s.created_by for s in page.items if s.created_by})
    # D292：本页一次补三列（创建人名 / 环境名 / 通过率），不逐行 N+1。
    env_ids = {s.env_id for s in page.items if s.env_id}
    env_names: dict[str, str] = {}
    if env_ids:
        env_names = {str(r[0]): str(r[1]) for r in (await ctx.db.execute(
            select(ENVIRONMENT.c.id, ENVIRONMENT.c.name)
            .where(ENVIRONMENT.c.id.in_(sorted(env_ids)),
                   ENVIRONMENT.c.project_id == payload.project_id))).all()}
    rates = await _pass_rates(ctx.db, payload.project_id, [s.id for s in page.items])
    version_ids = {s.version_id for s in page.items if s.version_id}
    version_names: dict[str, str] = {}
    if version_ids:
        version_names = {str(r[0]): str(r[1]) for r in (await ctx.db.execute(
            select(PROJECT_VERSION.c.id, PROJECT_VERSION.c.name).where(
                PROJECT_VERSION.c.id.in_(sorted(version_ids)),
                PROJECT_VERSION.c.project_id == payload.project_id))).all()}
    # 0133：本页一次补定时真相（cron/启用/任务数）与环境组名，不逐行 N+1。
    sched = await _schedule_map(ctx.db, payload.project_id, [s.id for s in page.items])
    group_ids = {s.env_group_id for s in page.items if s.env_group_id}
    group_names: dict[str, str] = {}
    if group_ids:
        group_names = {str(r[0]): str(r[1]) for r in (await ctx.db.execute(
            select(ENVIRONMENT_GROUP.c.id, ENVIRONMENT_GROUP.c.name).where(
                ENVIRONMENT_GROUP.c.id.in_(sorted(group_ids)),
                ENVIRONMENT_GROUP.c.project_id == payload.project_id))).all()}
    for it, s in zip(items, page.items, strict=True):
        it.updated_by_name = names.get(s.updated_by) if s.updated_by else None
        it.created_by_name = names.get(s.created_by) if s.created_by else None
        it.env_name = env_names.get(s.env_id) if s.env_id else None
        it.pass_rate = rates.get(s.id)
        it.version_name = version_names.get(s.version_id or "")
        info = sched.get(s.id) or {}
        it.schedule_cron = info.get("cron")
        it.schedule_enabled = bool(info.get("enabled"))
        it.schedule_task_count = int(info.get("count") or 0)
        it.env_group_name = group_names.get(s.env_group_id) if s.env_group_id else None
    # D333：关注态在富化之后贴上去（功能用例同法：本页一次 IN 查完再按行补字段）。
    followed = await _followed_ids(ctx.db, [s.id for s in page.items], ctx.user_id)
    return Page(items=[schemas.ScenarioListRowOut(**it.model_dump(), followed=s.id in followed)
                       for it, s in zip(items, page.items, strict=True)],
                next_cursor=page.next_cursor, total=page.total)


@service(
    perm="scenario:create", effect="write", name="scenario_create",
    description="创建场景（step_graph 过 step_graph 协议校验：有 issue → 422 validation_error + details.issues；同项目重名 409）",
    http={"method": "POST", "path": "/scenarios", "tags": ["scenario"], "status": 201},
)
async def scenario_create(payload: schemas.ScenarioCreateIn, ctx) -> schemas.ScenarioOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:create")
    assert ctx.db is not None
    dup = (await ctx.db.execute(select(Scenario).where(Scenario.project_id == payload.project_id,
                                                       Scenario.name == payload.name))).scalar_one_or_none()
    if dup is not None:
        msg = "场景名在回收站占位，请先恢复或改名" if dup.status == STATUS_RECYCLED else "场景名已存在"
        raise ApiError("conflict", msg, 409, {"name": payload.name})
    if payload.module_id is not None:
        await _mod(ctx.db, payload.project_id, payload.module_id)
    if payload.env_id is not None:
        await _env(ctx.db, payload.project_id, payload.env_id)
    if payload.env_group_id is not None:
        await _env_group(ctx.db, payload.project_id, payload.env_group_id)
    count = await _validate_for_save(ctx.db, payload.step_graph,
                                     project_id=payload.project_id)
    vid = await resolve_version_id(ctx.db, payload.project_id, payload.version_id)
    s = Scenario(project_id=payload.project_id, module_id=payload.module_id, name=payload.name,
                 description=payload.description, headers=dict(payload.headers or {}),
                 share_cookie=bool(payload.share_cookie),
                 env_group_id=payload.env_group_id,
                 priority=payload.priority, step_graph=payload.step_graph,
                 variables=dict(payload.variables or {}),
                 var_types=dict(payload.var_types or {}),
                 fail_fast=payload.fail_fast,
                 max_runtime_ms=payload.max_runtime_ms, env_id=payload.env_id,
                 common_assertions=prune_rows(payload.common_assertions),
                 tree_dataset=payload.tree_dataset,
                 tags=join_tags(payload.tags), version_id=vid,
                 owner_id=ctx.user_id, project_public=payload.project_public,
                 version=1, step_count=count, created_by=ctx.user_id, updated_by=ctx.user_id)
    ctx.db.add(s)
    await ctx.db.flush()
    # 0140：v1 也落一份完整快照，历史版本恢复才有起点（存量旧行没有快照 → 诚实不可恢复）。
    await _save_version_snapshot(ctx.db, s, created_by=ctx.user_id, edit_note="create")
    await ctx.db.commit()
    out = _out(s, issues=[], produced=True)
    if s.env_group_id:
        out.env_group_name = await _env_group(ctx.db, payload.project_id, s.env_group_id)
    return out


@service(
    perm="scenario:read", effect="read", name="scenario_get",
    description="获取场景详情（含 live issues：打开老场景即能看见校验问题，不必等保存报错）",
    http={"method": "GET", "path": "/scenarios/{scenario_id}", "tags": ["scenario"]},
)
async def scenario_get(payload: schemas.ScenarioGetIn, ctx) -> schemas.ScenarioDetailOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:read")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "场景不存在（在回收站）", 404, {"scenario_id": s.id})
    out = _out(s)
    # 0133：详情带定时真相与环境组名（编辑器顶栏/设置要看真实定时与环境组）。
    info = (await _schedule_map(ctx.db, payload.project_id, [s.id])).get(s.id) or {}
    out.schedule_cron = info.get("cron")
    out.schedule_enabled = bool(info.get("enabled"))
    out.schedule_task_count = int(info.get("count") or 0)
    if s.env_group_id:
        row = (await ctx.db.execute(select(ENVIRONMENT_GROUP.c.name).where(
            ENVIRONMENT_GROUP.c.id == s.env_group_id,
            ENVIRONMENT_GROUP.c.project_id == payload.project_id))).first()
        out.env_group_name = str(row[0]) if row is not None else None
    return schemas.ScenarioDetailOut(
        **out.model_dump(),
        followed=bool(await _followed_ids(ctx.db, [s.id], ctx.user_id)),
        follower_count=await _follower_count(ctx.db, s.id))


@service(
    perm="scenario:update",
    effect="write",
    name="scenario_follow",
    description="关注场景（幂等；回执现查关注人数）",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/follow", "tags": ["scenario"]},
    tool=False,
)
async def scenario_follow(payload: schemas.ScenarioFollowIn,
                          ctx) -> schemas.ScenarioFollowOut:
    """D333：接口域三类关注同一套规矩（写副作用走写位、幂等靠先查后插）。
    与 `scenario_get` 的刻意差别：**这里不判回收站**。取关必须永远取得掉——回收站列表
    照样带 `followed`（用户在那一页看得见星），若 follow/unfollow 沿用详情的 404，
    那枚星就摘不掉了。功能用例 D234 的「回收站里的用例仍可关注」同一口径。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    existing = (await ctx.db.execute(select(ScenarioFollower).where(
        ScenarioFollower.scenario_id == s.id,
        ScenarioFollower.user_id == ctx.user_id))).scalar_one_or_none()
    if existing is None:
        ctx.db.add(ScenarioFollower(scenario_id=s.id, user_id=ctx.user_id,
                                    project_id=s.project_id, created_at=datetime.now(UTC)))
        await ctx.db.commit()
    return schemas.ScenarioFollowOut(
        following=True, follower_count=await _follower_count(ctx.db, s.id))


@service(
    perm="scenario:update",
    effect="write",
    name="scenario_unfollow",
    description="取消关注场景（幂等；回执现查关注人数）",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/unfollow", "tags": ["scenario"]},
    tool=False,
)
async def scenario_unfollow(payload: schemas.ScenarioFollowIn,
                            ctx) -> schemas.ScenarioFollowOut:
    """回收站里的场景也能取关（理由同 `scenario_follow`：列表页那枚星必须摘得掉）。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    await ctx.db.execute(delete(ScenarioFollower).where(
        ScenarioFollower.scenario_id == s.id,
        ScenarioFollower.user_id == ctx.user_id))
    await ctx.db.commit()
    return schemas.ScenarioFollowOut(
        following=False, follower_count=await _follower_count(ctx.db, s.id))


@service(
    perm="scenario:update", effect="write", name="scenario_sort",
    description="列表拖拽排序（ids 的先后即这些行在列表里的新顺序；只含本次可见的行）",
    http={"method": "POST", "path": "/scenarios/sort", "tags": ["scenario"], "status": 200},
)
async def scenario_sort(payload: ReorderIn, ctx) -> ReorderOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    updated = await reorder_subset(
        ctx.db, Scenario,
        (Scenario.project_id == payload.project_id,
         visible_clause(Scenario, ctx),
         Scenario.status == "normal"),
        payload.ids)
    return ReorderOut(updated=updated)


@service(
    perm="scenario:update", effect="write", name="scenario_update",
    description="更新场景（乐观锁：version 不匹配 → 409 conflict + details.current_version；成功则 version+=1、重算 step_count、记 updated_by）",
    http={"method": "PATCH", "path": "/scenarios/{scenario_id}", "tags": ["scenario"]},
)
async def scenario_update(payload: schemas.ScenarioUpdateIn, ctx) -> schemas.ScenarioOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "场景不存在（在回收站，请先恢复）", 404, {"scenario_id": s.id})
    if s.version != payload.version:
        raise ApiError("conflict", "版本冲突：他人已修改，请刷新后重试", 409,
                       {"current_version": s.version, "your_version": payload.version})
    # D338 ③：图校验挪到**所有赋值之前**。原来它跟在 name/priority/tags 的赋值后面，
    # 422 一抛就留下一行「名字改了、图没改」的脏 ORM 对象——那不该是一次失败的保存。
    # self_id 是本次要改的场景：草稿里指回自己的那一步靠 self_id 认出环（见 _sub_graph_hook）。
    step_count: int | None = None
    if payload.step_graph is not None:
        step_count = await _validate_for_save(ctx.db, payload.step_graph,
                                              project_id=payload.project_id,
                                              self_id=s.id)
    # D262：变更历史的前像必须在任何赋值之前取（s 是 ORM 行，改字段就是改它）。
    before = _revision_digest(s)
    if payload.name is not None:
        if payload.name != s.name:
            dup = (await ctx.db.execute(select(Scenario).where(
                Scenario.project_id == payload.project_id, Scenario.name == payload.name,
                Scenario.id != s.id))).scalar_one_or_none()
            if dup is not None:
                raise ApiError("conflict", "场景名已存在", 409, {"name": payload.name})
        s.name = payload.name
    if payload.priority is not None:
        s.priority = payload.priority
    # 0133：基础信息编辑（描述/请求头/共享 Cookie/环境组）——落库前校验环境组归属。
    if payload.description_set:
        s.description = (payload.description or "").strip() or None
    if payload.headers is not None:
        s.headers = dict(payload.headers)
    if payload.share_cookie is not None:
        s.share_cookie = payload.share_cookie
    if payload.env_group_set:
        if payload.env_group_id is not None:
            await _env_group(ctx.db, payload.project_id, payload.env_group_id)
        s.env_group_id = payload.env_group_id
    # D284：标签三态（None = 不改、[] = 清空）
    if payload.tags is not None:
        s.tags = join_tags(payload.tags)
    if payload.module_set:
        if payload.module_id is not None:
            await _mod(ctx.db, payload.project_id, payload.module_id)
        s.module_id = payload.module_id
    if payload.step_graph is not None:
        # 校验已在赋值前做完（见上方 step_count），这里只落库。
        s.step_count = step_count
        s.step_graph = payload.step_graph
    if payload.variables is not None:
        s.variables = dict(payload.variables)
    if payload.var_types is not None:
        s.var_types = dict(payload.var_types)
    if payload.fail_fast is not None:
        s.fail_fast = payload.fail_fast
    if payload.max_runtime_set:
        s.max_runtime_ms = payload.max_runtime_ms
    if payload.common_assertions_set:
        # 与 max_runtime_set 同款：显式声明位为真才落库（[] = 清空并停用，None = 不改）。
        # prune_rows：只在这里过一次入库口径（同 api_case 的 exclude_none 落库），
        # 运行期读的是这行，所以快照/detail 里也是剪过的形状，不会出现两套形状。
        s.common_assertions = prune_rows(payload.common_assertions)
    if payload.tree_dataset_set:
        # D392：CSV 数据集三态同 common_assertions_set——声明位为真才落库。
        # tree_dataset=None = 清空（停用数据驱动，回既有单趟）；带值 = 覆盖整块。
        # 数据载荷不做 prune_rows（那是断言行的入库口径，columns/rows 原样存）。
        s.tree_dataset = payload.tree_dataset
    if payload.env_set:
        # D181：改绑/绑定时校验环境归属本项目（env_id=None = 解绑，照旧不校验——
        # 解开一个脏指向不该要求那个指向还有效）。与 _mod 的门位对齐：校验在落库前。
        if payload.env_id is not None:
            await _env(ctx.db, payload.project_id, payload.env_id)
        s.env_id = payload.env_id
    if payload.version_set:
        # D296：非空才校验（null = 解绑版本，不该要求它存在）
        if payload.version_id:
            await assert_version(ctx.db, s.project_id, payload.version_id)
        s.version_id = payload.version_id
    if payload.project_public is not None:
        s.project_public = payload.project_public
    s.version += 1
    s.updated_by = ctx.user_id
    # D262：一次成功 update 落一行历史（version = 变更后的版本号）。没有字段差异也落：
    # version 确实前进了，历史出现空档会让「v5 是谁改的」永久无法回答；changed=[] 就是
    # 「这次保存只推进了版本」的如实记录。
    after = _revision_digest(s)
    ctx.db.add(ScenarioRevision(
        project_id=payload.project_id, scenario_id=s.id, version=s.version,
        actor_id=ctx.user_id,
        changed=[{"field": k, "before": before[k], "after": after[k]}
                 for k in before if before[k] != after[k]],
    ))
    await ctx.db.flush()
    await _save_version_snapshot(ctx.db, s, created_by=ctx.user_id)
    await ctx.db.commit()
    out = _out(s, issues=[])
    info = (await _schedule_map(ctx.db, payload.project_id, [s.id])).get(s.id) or {}
    out.schedule_cron = info.get("cron")
    out.schedule_enabled = bool(info.get("enabled"))
    out.schedule_task_count = int(info.get("count") or 0)
    if s.env_group_id:
        row = (await ctx.db.execute(select(ENVIRONMENT_GROUP.c.name).where(
            ENVIRONMENT_GROUP.c.id == s.env_group_id,
            ENVIRONMENT_GROUP.c.project_id == payload.project_id))).first()
        out.env_group_name = str(row[0]) if row is not None else None
    return out


@service(
    perm="scenario:read", effect="read", name="scenario_revisions",
    description="场景变更历史（append-only，最新在前；variables 只回键名、step_graph 只回步骤数，不回敏感原文）",
    http={"method": "GET", "path": "/scenarios/{scenario_id}/revisions", "tags": ["scenario"]},
    resident=False,
)
async def scenario_revisions(payload: schemas.ScenarioRevisionListIn, ctx) -> ServiceResult:
    """D262：场景变更历史。

    可见性口径与 scenario_get 逐字一致（同项目 + 行级可见；回收站中的场景 404）：
    历史里可能含旧名称/旧环境等已不可见的元信息，不能成为绕过「场景在回收站」的第二扇门。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:read")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "场景不存在（在回收站）", 404, {"scenario_id": s.id})
    stmt = (select(ScenarioRevision)
            .where(ScenarioRevision.project_id == payload.project_id,
                   ScenarioRevision.scenario_id == s.id)
            .order_by(ScenarioRevision.version.desc(), ScenarioRevision.id.desc()))
    page = await paginate_desc(
        ctx.db, stmt, key_cols=[ScenarioRevision.version, ScenarioRevision.id],
        row_key=lambda r: [r.version, r.id],
        decode_key=lambda parts: [int(parts[0]), str(parts[1])],
        cursor=payload.cursor, size=payload.size,
    )
    names = await _user_names(ctx.db, {r.actor_id for r in page.items if r.actor_id})
    # 0140：这一页历史里哪些版本有完整内容快照（可「恢复为当前」）。只查一次，不逐行问。
    snap_vers = await _snapshot_versions(
        ctx.db, payload.project_id, s.id, {r.version for r in page.items})
    return Page(items=[schemas.ScenarioRevisionOut(
        id=r.id, scenario_id=r.scenario_id, version=r.version,
        actor_id=r.actor_id, actor_name=names.get(r.actor_id) if r.actor_id else None,
        changed=list(r.changed or []), created_at=_iso(r.created_at),
        has_snapshot=(r.version in snap_vers),
    ) for r in page.items], next_cursor=page.next_cursor)


@service(
    perm="scenario:read", effect="read", name="scenario_revision_diff",
    description="场景版本对比（D694，缺口 B3）：合并 (left,right] 区间内流水的 changed 摘要，输出字段级 before/after",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/revision-diff", "tags": ["scenario"]},
    resident=False,
)
async def scenario_revision_diff(
        payload: schemas.ScenarioRevisionDiffIn, ctx) -> schemas.ScenarioRevisionDiffOut:
    """D694（缺口 B3）：场景版本对比。

    scenario_revision 是 append-only 流水（每行 changed=[{field,before,after}] 摘要）。
    对比 = 取 (left_version, right_version] 区间内各行的 changed，按字段合并：
    同一字段多次变更时，before 取最早一次的 before、after 取最晚一次的 after。
    可见性口径与 scenario_revisions 逐字一致（同项目 + 行级可见；回收站 404）。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:read")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "场景不存在（在回收站）", 404, {"scenario_id": s.id})
    lo, hi = sorted([payload.left_version, payload.right_version])
    if lo == hi:
        raise ApiError("same_version", "两个版本相同，无需对比", 422)
    rows = (await ctx.db.execute(
        select(ScenarioRevision)
        .where(ScenarioRevision.project_id == payload.project_id,
               ScenarioRevision.scenario_id == s.id,
               ScenarioRevision.version > lo, ScenarioRevision.version <= hi)
        .order_by(ScenarioRevision.version.asc(), ScenarioRevision.id.asc())
    )).scalars().all()
    # 按字段合并：before 取最早、after 取最晚（同一字段多次变更）。
    merged: dict[str, dict[str, Any]] = {}
    order: list[str] = []
    for r in rows:
        for ch in (r.changed or []):
            if not isinstance(ch, dict):
                continue
            field = str(ch.get("field") or "")
            if not field:
                continue
            if field not in merged:
                merged[field] = {"before": ch.get("before"), "after": ch.get("after")}
                order.append(field)
            else:
                merged[field]["after"] = ch.get("after")  # 最晚一次覆盖
    fields = [schemas.ScenarioRevisionDiffField(
        field=f, before=merged[f]["before"], after=merged[f]["after"],
        changed=(merged[f]["before"] != merged[f]["after"])) for f in order]
    return schemas.ScenarioRevisionDiffOut(
        scenario_id=s.id, left_version=payload.left_version,
        right_version=payload.right_version, fields=fields)


@service(
    perm="scenario:update", effect="write", name="scenario_version_checkout",
    description="版本检出/回滚：以历史版本快照恢复为当前内容（version+1，历史链不改写；"
                "重过图/跨场景引用/重名/模块/环境/环境组/版本门并落审计与快照）",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/version-checkout",
          "tags": ["scenario"]},
    tool=False,
)
async def scenario_version_checkout(payload: schemas.ScenarioVersionCheckoutIn,
                                    ctx) -> schemas.ScenarioOut:
    """0140：把某个历史版本的完整快照**检出为新当前版本**（回滚/恢复为当前）。

    口径（与设计 §4.5「回退 = 以旧版本快照检出为新最新版本，不改历史链」一致）：
    - 可见性/回收站口径与 scenario_update 逐字一致（同项目 + 行级可见；回收站 404）；
    - 乐观锁 `current_version` 不一致 → 409 conflict + current_version（同 update）；
    - `version` 必须早于当前版本；等于/晚于当前版本 422（不制造一个内容相同的空版本）；
    - 目标版本没有完整快照（存量行/快照能力上线前保存的版本）→ 409 snapshot_missing，
      **不**拿同一行的当前内容伪造成功；
    - 恢复前重过保存期同一把尺：step_graph validate + 跨场景引用检查（成环/深度/展开量、
      指向已回收子场景）、重名、模块/环境/环境组/版本归属；任一不过 → 422/409/404，整行不改；
    - 成功：字段整体取自快照、version+1、updated_by=操作人、落一条 ScenarioRevision（审计）
      并为新版本落一份完整快照。旧版本快照原样保留，再恢复回去仍然可行。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "场景不存在（在回收站，请先恢复）", 404, {"scenario_id": s.id})
    if s.version != payload.current_version:
        raise ApiError("conflict", "版本冲突：他人已修改，请刷新后重试", 409,
                       {"current_version": s.version, "your_version": payload.current_version})
    if payload.version >= s.version:
        raise ApiError("invalid", "目标版本必须早于当前版本（当前 v" + str(s.version) + "）", 422,
                       {"scenario_id": s.id, "version": payload.version,
                        "current_version": s.version})
    raw = await _read_version_snapshot(ctx.db, payload.project_id, s.id, payload.version)
    if raw is None:
        raise ApiError("snapshot_missing",
                       "版本 v" + str(payload.version) + " 没有保存完整内容快照，无法恢复", 409,
                       {"scenario_id": s.id, "version": payload.version})
    vals, err = parse_snapshot(raw)
    if vals is None:
        raise ApiError("snapshot_invalid", err or "该版本快照不可回放", 409,
                       {"scenario_id": s.id, "version": payload.version})
    # ── 赋值前完成全部校验（失败不留半改的 ORM 行）──
    if vals["name"] != s.name:
        dup = (await ctx.db.execute(select(Scenario.id).where(
            Scenario.project_id == payload.project_id,
            Scenario.name == vals["name"],
            Scenario.id != s.id))).first()
        if dup is not None:
            raise ApiError("conflict", "场景名已存在", 409, {"name": vals["name"]})
    if vals["module_id"] is not None:
        await _mod(ctx.db, payload.project_id, vals["module_id"])
    if vals["env_id"] is not None:
        await _env(ctx.db, payload.project_id, vals["env_id"])
    if vals["env_group_id"] is not None:
        await _env_group(ctx.db, payload.project_id, vals["env_group_id"])
    if vals["version_id"]:
        await assert_version(ctx.db, payload.project_id, vals["version_id"])
    step_count = await _validate_for_save(
        ctx.db, vals["step_graph"], project_id=payload.project_id, self_id=s.id)
    # ── 前像必须在任何赋值之前取（s 是 ORM 行）──
    before = _revision_digest(s)
    s.name = vals["name"]
    s.description = vals["description"]
    s.priority = vals["priority"]
    s.module_id = vals["module_id"]
    s.tags = join_tags(vals["tags"])
    s.step_graph = vals["step_graph"]
    s.step_count = step_count
    s.variables = dict(vals["variables"])
    s.var_types = dict(vals["var_types"])
    s.tree_dataset = vals["tree_dataset"]
    s.fail_fast = vals["fail_fast"]
    s.max_runtime_ms = vals["max_runtime_ms"]
    s.common_assertions = prune_rows(vals["common_assertions"])
    s.env_id = vals["env_id"]
    s.headers = dict(vals["headers"])
    s.share_cookie = vals["share_cookie"]
    s.env_group_id = vals["env_group_id"]
    s.version_id = vals["version_id"]
    s.project_public = vals["project_public"]
    s.version += 1
    s.updated_by = ctx.user_id
    after = _revision_digest(s)
    ctx.db.add(ScenarioRevision(
        project_id=payload.project_id, scenario_id=s.id, version=s.version,
        actor_id=ctx.user_id,
        changed=[{"field": k, "before": before[k], "after": after[k]}
                 for k in before if before[k] != after[k]],
    ))
    await ctx.db.flush()
    await _save_version_snapshot(
        ctx.db, s, created_by=ctx.user_id, edit_note="checkout:v" + str(payload.version))
    await ctx.db.commit()
    out = _out(s, issues=[])
    info = (await _schedule_map(ctx.db, payload.project_id, [s.id])).get(s.id) or {}
    out.schedule_cron = info.get("cron")
    out.schedule_enabled = bool(info.get("enabled"))
    out.schedule_task_count = int(info.get("count") or 0)
    if s.env_group_id:
        row = (await ctx.db.execute(select(ENVIRONMENT_GROUP.c.name).where(
            ENVIRONMENT_GROUP.c.id == s.env_group_id,
            ENVIRONMENT_GROUP.c.project_id == payload.project_id))).first()
        out.env_group_name = str(row[0]) if row is not None else None
    return out


@service(
    perm="scenario:update", effect="write", name="scenario_ref_import",
    description="场景批量引用导入：把场景/接口用例作为引用步骤追加到多个目标场景；"
                "逐目标回报新增/跳过/冲突说明（引用重复跳过，成环/深度/不存在不写入）",
    http={"method": "POST", "path": "/scenario-ref-import", "tags": ["scenario"]},
    tool=False,
)
async def scenario_ref_import(payload: schemas.ScenarioRefImportIn,
                              ctx) -> schemas.ScenarioRefImportOut:
    """0140：批量引用导入弹窗的后端（对应 MS 场景引用其他场景/用例，多目标落步骤）。

    口径：
    - 权限：写门 `scenario:update`；读目标/来源场景需 `scenario:read`；来源含接口用例时
      还要 `api:case:read`（缺位整单 403，不悄悄跳过用例）。
    - 每个目标场景**独立成败**：目标不存在/已回收/不可见 → 该条 ok=false + message；
      来源无效列在 source_errors 并附到每个目标的 conflicts，不写入任何目标。
    - 已引用同一 (kind, ref) → 跳过并写进 conflicts（不重复插一步、不报整批失败）。
    - 新增步骤后过保存期同一把 `_all_issues`（单图 validate + 跨场景引用检查）：成环/超深/
      引用已回收场景 → 该目标整条不写，conflicts 给原话。
    - 成功写入的目标：version+1、落一条 ScenarioRevision（审计）、为新版本落完整快照。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    ctx.require("scenario:read")
    assert ctx.db is not None
    pid = payload.project_id
    if len(set(payload.target_ids)) != len(payload.target_ids):
        raise ApiError("validation_failed", "target_ids 不能重复", 422,
                       {"target_ids": payload.target_ids})
    # 来源去重保序：同一条资产在弹窗里被勾两次只应产生一步
    seen: set[tuple[str, str]] = set()
    sources: list[schemas.ScenarioRefSourceIn] = []
    for src in payload.sources:
        k = (src.kind, src.id)
        if k in seen:
            continue
        seen.add(k)
        sources.append(src)
    if not sources:
        raise ApiError("validation_failed", "至少选择一条引用来源", 422, {})
    if any(src.kind == "api_case" for src in sources):
        ctx.require("api:case:read")

    # ── 来源解析（名称/存在/正常/可见）──
    resolved: dict[tuple[str, str], tuple[str, str, str]] = {}
    source_errors: list[str] = []
    case_vis = visible_clause(SimpleNamespace(
        project_public=API_CASE.c.project_public, owner_id=API_CASE.c.owner_id), ctx)
    for src in sources:
        if src.kind == "scenario":
            row = (await ctx.db.execute(select(Scenario).where(
                Scenario.id == src.id, Scenario.project_id == pid))).scalar_one_or_none()
            if row is None or row.status != "normal":
                source_errors.append("场景「" + src.id + "」不存在或已回收，已跳过")
                continue
            try:
                assert_row_visible(row, ctx, what="场景不存在")
            except ApiError:
                source_errors.append("场景「" + str(row.name) + "」不可见，已跳过")
                continue
            resolved[(src.kind, src.id)] = ("scenario", src.id, str(row.name))
        else:
            hit = (await ctx.db.execute(select(API_CASE.c.name).where(
                API_CASE.c.id == src.id, API_CASE.c.project_id == pid,
                API_CASE.c.status == "normal", case_vis))).first()
            if hit is None:
                source_errors.append("接口用例「" + src.id + "」不存在、已回收或不可见，已跳过")
                continue
            resolved[(src.kind, src.id)] = ("api_case", src.id, str(hit[0] or ""))

    results: list[schemas.ScenarioRefImportTargetOut] = []
    pending_snapshots: list[Scenario] = []
    added_total = 0
    skipped_total = 0
    for tid in payload.target_ids:
        t = (await ctx.db.execute(select(Scenario).where(
            Scenario.id == tid, Scenario.project_id == pid))).scalar_one_or_none()
        if t is None or t.status != "normal":
            results.append(schemas.ScenarioRefImportTargetOut(
                target_id=tid, ok=False,
                message="目标场景不存在或已回收，未导入"))
            continue
        try:
            assert_row_visible(t, ctx, what="目标场景不存在")
        except ApiError as e:
            results.append(schemas.ScenarioRefImportTargetOut(
                target_id=tid, ok=False, message=e.message))
            continue
        graph = t.step_graph if isinstance(t.step_graph, dict) else {"version": 1, "nodes": []}
        new_graph = copy.deepcopy(graph)
        nodes = new_graph.get("nodes")
        if not isinstance(nodes, list):
            nodes = []
            new_graph["nodes"] = nodes
        existing_keys = {str(n.get("key")) for n, _p, _d in iter_nodes(new_graph)
                         if isinstance(n, dict) and n.get("key")}
        existing_refs = {(str(kind), str(ref)) for _k, kind, ref, _p, _f in scan_nodes(new_graph)
                         if ref}
        conflicts: list[str] = list(source_errors)
        added = 0
        skipped = 0
        for src in sources:
            hit = resolved.get((src.kind, src.id))
            if hit is None:
                continue  # 已在 source_errors 里点名
            kind, rid, rname = hit
            if (kind, rid) in existing_refs:
                skipped += 1
                conflicts.append(("场景" if kind == "scenario" else "接口用例")
                                 + "「" + rname + "」已在该场景中引用，已跳过")
                continue
            key = next_ref_step_key(existing_keys)
            existing_keys.add(key)
            nodes.append({"key": key, "kind": kind, "ref": rid, "name": rname})
            existing_refs.add((kind, rid))
            added += 1
        if added == 0:
            ok = len(source_errors) == 0
            results.append(schemas.ScenarioRefImportTargetOut(
                target_id=tid, target_name=t.name, ok=ok,
                skipped=skipped, conflicts=conflicts,
                message=None if ok else "没有可导入的引用来源"))
            skipped_total += skipped
            continue
        issues = await _all_issues(ctx.db, new_graph, project_id=pid, self_id=t.id)
        if issues:
            conflicts.extend(_issue_messages(issues))
            results.append(schemas.ScenarioRefImportTargetOut(
                target_id=tid, target_name=t.name, ok=False,
                added=0, skipped=skipped, conflicts=conflicts,
                message="新步骤未通过场景校验，未写入"))
            skipped_total += skipped
            continue
        before = _revision_digest(t)
        t.step_graph = new_graph
        t.step_count = _step_count(new_graph)
        t.version += 1
        t.updated_by = ctx.user_id
        after = _revision_digest(t)
        ctx.db.add(ScenarioRevision(
            project_id=pid, scenario_id=t.id, version=t.version, actor_id=ctx.user_id,
            changed=[{"field": k, "before": before[k], "after": after[k]}
                     for k in before if before[k] != after[k]],
        ))
        pending_snapshots.append(t)
        added_total += added
        skipped_total += skipped
        results.append(schemas.ScenarioRefImportTargetOut(
            target_id=tid, target_name=t.name, ok=True, version=t.version,
            added=added, skipped=skipped, conflicts=conflicts))
    if pending_snapshots:
        await ctx.db.flush()
        for t in pending_snapshots:
            await _save_version_snapshot(ctx.db, t, created_by=ctx.user_id,
                                         edit_note="ref_import")
    await ctx.db.commit()
    return schemas.ScenarioRefImportOut(
        ok=True, results=results, added_total=added_total, skipped_total=skipped_total,
        source_errors=source_errors)


@service(
    perm="scenario:delete", effect="destructive", name="scenario_delete",
    description="把场景放入回收站（软删；已回收再删 404；被别的未回收场景当子场景引用 → 409 列出引用者，force=true 才放行）",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/delete", "tags": ["scenario"]},
    resident=False,
)
async def scenario_delete(payload: schemas.ScenarioDeleteIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:delete")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status != "normal":
        raise ApiError("not_found", "场景不存在", 404, {"scenario_id": s.id})
    # D338 ③：回收一个还被父场景引用的子场景，父不会报错，只会在跑到那一步时得到一条
    # error 明细——与「删被引用的用例」是同一个洞（api_test 那边 1B RF9 已经拦过）。
    # 位置在状态判定之后、任何写之前：先看能不能删，再动行。
    # force 只放行「已经看见引用清单」的人（与 api_case_delete 同口径）：明细被隐瞒时
    # force 照样拦下——他不知道该断的是谁的步骤，一键下去坏的是别人的场景。
    ref = (await _sub_refs_of(ctx, payload.project_id, [s.id])).get(s.id)
    if ref and (not payload.force or ref["hidden"]):
        raise _blocked_sub(ref, action="回收", scenario_id=s.id)
    # D335① 计划轴：被未归档计划挂着也拦（回收 ≠ 解绑，无 force 出口，出口是 plan_link_delete）。
    pref = (await plan_refs(ctx, payload.project_id, "scenario", [s.id])).get(s.id)
    if pref:
        raise plan_blocked(pref, action="回收", subject_id=s.id)
    s.status = STATUS_RECYCLED
    # 回收这次写操作落 updated_by：§11.4.18 回收站「删除人」列读的就是它。不写则列上挂着
    # 上一个编辑人（B 改过、A 删的 → 显示 B），而「删除时间」靠 updated_at onupdate 已经
    # 跟上了——时间与人对不上是更难查的半错（与 UI 用例/元素同法）。
    s.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="scenario:update", effect="write", name="scenario_restore",
    description="从回收站恢复场景",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/restore", "tags": ["scenario"]},
    resident=False,
)
async def scenario_restore(payload: schemas.ScenarioGetIn, ctx) -> schemas.ScenarioOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status != STATUS_RECYCLED:
        raise ApiError("not_found", "场景不在回收站", 404, {"scenario_id": s.id})
    s.status = "normal"
    await ctx.db.commit()
    return _out(s)


@service(
    perm="scenario:delete", effect="destructive", name="scenario_purge",
    description="彻底删除回收站中的场景（物理删除，不可恢复；须逐字确认场景名）",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/purge", "tags": ["scenario"]},
    tool=False, resident=False,
)
async def scenario_purge(payload: schemas.ScenarioPurgeIn, ctx) -> BaseModel:
    """回收站出口（R53）：只有软删过的东西能到这里，且必须逐字确认名称。"""
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:delete")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status != STATUS_RECYCLED:
        raise ApiError("not_recycled", "只能彻底删除回收站里的场景：请先放入回收站", 409,
                       {"scenario_id": s.id})
    if payload.confirm_name != s.name:
        raise ApiError("name_mismatch", "确认名称与场景名不一致，未删除", 409,
                       {"scenario_id": s.id})
    # D338 ③：彻底删除同样查引用，且**不给 force**（与 api_case_purge 同口径）：
    # purge 之后父那一步只剩一条运行时 error，没有任何退路。回收时被 force 放行的场景
    # 到这里仍然拦住——「回收 ≠ 解绑」，硬删之前必须真的没人指着它。
    ref = (await _sub_refs_of(ctx, payload.project_id, [s.id])).get(s.id)
    if ref:
        raise _blocked_sub(ref, action="彻底删除", scenario_id=s.id)
    # D335① 计划轴：被未归档计划挂着也拦（无 force 出口）——硬删后计划里那步永久悬空。
    pref = (await plan_refs(ctx, payload.project_id, "scenario", [s.id])).get(s.id)
    if pref:
        raise plan_blocked(pref, action="彻底删除", subject_id=s.id)
    # D262：历史随场景彻底删除显式删净（全库无外键，级联必须写出来；否则留孤儿行
    # 占库且永远无法通过任何入口读到）。
    await ctx.db.execute(delete(ScenarioRevision).where(ScenarioRevision.scenario_id == s.id))
    # 0140：版本快照同属历史面，彻底删除一并清（同一条级联纪律）。
    await _delete_version_snapshots(ctx.db, payload.project_id, [s.id])
    # D333：关注表无外键（全仓口径），物理删必须显式清关注行。软删不清——恢复后关注还在。
    await ctx.db.execute(delete(ScenarioFollower).where(ScenarioFollower.scenario_id == s.id))
    await ctx.db.delete(s)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="scenario:update", effect="write", name="scenario_duplicate",
    description="复制场景（step_graph/variables/priority 原样；新场景名默认加「- 副本」后缀，可覆盖）",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/duplicate", "tags": ["scenario"]},
)
async def scenario_duplicate(payload: schemas.ScenarioDuplicateIn, ctx) -> schemas.ScenarioOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    src = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(src, ctx, what="场景不存在")
    if src.status != "normal":
        raise ApiError("not_found", "场景不存在（回收站中的场景不可复制）", 404, {"scenario_id": src.id})
    name = payload.name or (src.name + " - 副本")
    dup = (await ctx.db.execute(select(Scenario).where(Scenario.project_id == payload.project_id,
                                                       Scenario.name == name))).scalar_one_or_none()
    if dup is not None:
        raise ApiError("conflict", "场景名已存在", 409, {"name": name})
    if payload.module_id is not None:
        await _mod(ctx.db, payload.project_id, payload.module_id)
    s = Scenario(project_id=payload.project_id, module_id=payload.module_id if payload.module_id is not None
                 else src.module_id, name=name, priority=src.priority, step_graph=src.step_graph,
                 variables=dict(src.variables or {}),
                 var_types=dict(src.var_types or {}),
                 fail_fast=bool(src.fail_fast),
                 max_runtime_ms=src.max_runtime_ms, env_id=src.env_id,
                 common_assertions=list(src.common_assertions or []),
                 tree_dataset=src.tree_dataset,
                 tags=src.tags,
                 owner_id=ctx.user_id, project_public=src.project_public, version=1,
                 step_count=src.step_count, updated_by=ctx.user_id)
    ctx.db.add(s)
    await ctx.db.flush()
    await _save_version_snapshot(ctx.db, s, created_by=ctx.user_id, edit_note="duplicate")
    await ctx.db.commit()
    return _out(s, issues=[])


@service(
    perm="scenario:update", effect="write", name="scenario_batch_copy",
    description="批量复制场景（名称自动追加「 - 副本」并按需加数字后缀；回收站中的场景拒 404）；"
                "target_project_id 不同时跨项目复制，另需目标项目的 scenario:create，"
                "环境清空、模块落到目标项目（项目私有资产不跟随）",
    http={"method": "POST", "path": "/scenario-batch-copy", "tags": ["scenario"]},
)
async def scenario_batch_copy(payload: schemas.ScenarioBatchCopyIn, ctx) -> BaseModel:
    """D257：把前端 N 次 single duplicate 循环收成一次事务。

    与单条 duplicate 的两点差异（都在 schemas 的类注释里）：
    - 撞名不再 409，自动找下一个可用后缀——批量里有一个重名就全批失败不可接受；
    - 回包带最终名清单，前端 toast 才能说明「叫什么的副本被建出来了」。

    D261：`target_project_id` 不同 = 跨项目复制。读源要源项目权限，落副本要目标项目的
    `scenario:create`；环境与模块都是项目私有资产，跨项目时 env_id 清空、module_id
    缺省落到目标项目未分类（不能跟随源模块 id，那在目标项目里是另一个/不存在的模块）。
    """
    target = payload.target_project_id or payload.project_id
    cross = target != payload.project_id
    await ensure_project_access(ctx, payload.project_id)  # 读源场景的权限
    assert ctx.db is not None
    if not cross:
        ctx.require("scenario:update")
        if payload.module_id is not None:
            await _mod(ctx.db, payload.project_id, payload.module_id)
        rows = await _batch_rows(ctx, payload.project_id, payload.scenario_ids,
                                 "normal", "不存在（在回收站中的不可复制）")
    else:
        # 源行的可见性必须按**源项目**身份判定：ensure_project_access(target) 会把
        # ctx.perms 换成目标项目的位，先切后查的话，「目标项目管理员、源项目普通成员」
        # 就能看见源项目里别人私有的场景（可见性谓词读的是 ctx.perms）。
        rows = await _batch_rows(ctx, payload.project_id, payload.scenario_ids,
                                 "normal", "不存在（在回收站中的不可复制）")
        await ensure_project_access(ctx, target)
        ctx.require("scenario:create")
        if payload.module_id is not None:
            await _mod(ctx.db, target, payload.module_id)  # 模块必须属于**落点**项目
    taken = {n for n in (await ctx.db.execute(select(Scenario.name).where(
        Scenario.project_id == target))).scalars().all()}
    created: list[str] = []
    dups: list[Scenario] = []
    for src in rows:
        base = src.name + " - 副本"
        name, i = base, 2
        while name in taken:
            name, i = base + " " + str(i), i + 1
        taken.add(name)
        if cross:
            module_id = payload.module_id          # 缺省 = 目标项目未分类
            env_id = None                          # 环境是项目私有资产（D181）
        else:
            module_id = (payload.module_id if payload.module_id is not None
                         else src.module_id)
            env_id = src.env_id
        dup = Scenario(project_id=target, module_id=module_id,
                       name=name, priority=src.priority, step_graph=src.step_graph,
                       variables=dict(src.variables or {}),
                       var_types=dict(src.var_types or {}),
                       fail_fast=bool(src.fail_fast),
                       max_runtime_ms=src.max_runtime_ms, env_id=env_id,
                       common_assertions=list(src.common_assertions or []),
                       tree_dataset=src.tree_dataset,
                       tags=src.tags,
                       owner_id=ctx.user_id, project_public=src.project_public, version=1,
                       step_count=src.step_count, updated_by=ctx.user_id)
        ctx.db.add(dup)
        dups.append(dup)
        created.append(name)
    await ctx.db.flush()
    for dup in dups:
        await _save_version_snapshot(ctx.db, dup, created_by=ctx.user_id, edit_note="copy")
    await ctx.db.commit()
    return schemas.ScenarioBatchCopyOut(created=len(created), names=created)


@service(
    perm="scenario:run", effect="write", name="scenario_batch_run",
    description="批量执行场景：预检全有或全无，投递逐条进行并逐条回报失败",
    http={"method": "POST", "path": "/scenario-batch-run", "tags": ["scenario"]},
)
async def scenario_batch_run(payload: schemas.ScenarioBatchRunIn, ctx) -> BaseModel:
    """D258：替代前端 N 次单跑。

    - 预检（重复/存在/状态/统一环境可解析）全有或全无：任何一条不合格 → 一个 run
      都不建；
    - 投递阶段逐条 enqueue（它自己 commit，攒批会拖垮 broker 失败时的清理），
      中途 broker 挂掉时回包用 `failed` 逐条说明，不假装整批成功。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:run")
    assert ctx.db is not None
    if payload.env_id:
        await _env_name_for(ctx, payload.project_id, payload.env_id)  # 环境不可用当场 404
    batch_env_override = payload.env_id
    if batch_env_override is None and payload.env_group_id:
        batch_env_override = await _group_first_env_id(ctx.db, payload.project_id, payload.env_group_id)
        await _env_name_for(ctx, payload.project_id, batch_env_override)
    # P1③：批量也带资源池覆写。预检全有或全无（与 env 同款放在投递之前）：坏池 400 抛穿
    # 整个函数，一个 run 都不建——不许「投了一半才发现池是坏的」。
    batch_pool: tuple[str, str] | None = None
    if payload.resource_pool_id is not None:
        batch_pool = await _pool_ref(ctx.db, payload.project_id, payload.resource_pool_id)
    rows = await _batch_rows(ctx, payload.project_id, payload.scenario_ids,
                             "normal", "不存在（在回收站中的不可执行）")
    from app.modules.scenario.orchestration import enqueue

    trigger = trigger_from_entry(ctx.entry)
    transport = _transport_factory() if _transport_factory else None
    # 先取标量：enqueue 内部 commit，之后不能再摸 ORM 属性（同 T9 的「先取标量」坑）
    items = [(s.id, s.name, s.env_id, s.max_runtime_ms) for s in rows]
    run_ids: list[str] = []
    failed: list[schemas.ScenarioBatchRunFailed] = []
    for sid, sname, s_env, s_max in items:
        env_id = batch_env_override or s_env
        try:
            env_name = await _env_name_for(ctx, payload.project_id, env_id)
            rec = await enqueue(ctx.db, project_id=payload.project_id, subject_id=sid,
                                subject_name=sname, trigger=trigger, created_by=ctx.user_id,
                                env_id=env_id, env_name=env_name,
                                max_runtime_ms=s_max, actor=_actor_from(ctx),
                                transport=transport,
                                # R-1 T2：批量执行的 ctx 就是那个 HTTP ctx（plan_execute 只逐条
                                # 投单跑口，不投批量口），所以今天恒 None；与单跑口透传同一个值。
                                report_id=ctx.report_id,
                                fail_fast=payload.fail_fast,
                                resource_pool_id=batch_pool[0] if batch_pool else None,
                                resource_pool_name=batch_pool[1] if batch_pool else None)
            run_ids.append(rec.id)
        except ApiError as e:
            failed.append(schemas.ScenarioBatchRunFailed(
                scenario_id=sid, code=e.code, message=e.message))
    return schemas.ScenarioBatchRunOut(run_ids=run_ids, failed=failed)


@service(
    perm="scenario:update", effect="write", name="scenario_batch_move",
    description="批量移动场景到某模块（module_id=None 移到根/未分类；回收站中的场景被拒 404）",
    http={"method": "POST", "path": "/scenario-batch-move", "tags": ["scenario"]},
)
async def scenario_batch_move(payload: schemas.ScenarioBatchMoveIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    if payload.module_id is not None:
        await _mod(ctx.db, payload.project_id, payload.module_id)
    rows = (await ctx.db.execute(select(Scenario).where(Scenario.project_id == payload.project_id,
                                                        Scenario.id.in_(payload.scenario_ids)))).scalars().all()
    if len(rows) != len(set(payload.scenario_ids)):
        raise ApiError("not_found", "部分场景不存在（可能已回收或属于其他项目）", 404)
    for s in rows:
        # 回收站中的场景不能被批量移动：它是「已删除」状态，移动是写操作，不该救活它。
        if s.status != "normal":
            raise ApiError("not_found", "部分场景在回收站中，不能批量移动", 404, {"scenario_id": s.id})
        s.module_id = payload.module_id
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="scenario:update", effect="write", name="scenario_batch_update",
    description="批量编辑场景（可见性 / 版本 / 标签增删；只影响本项目正常且可见的场景，"
                "移模块走 scenario_batch_move，改内容不算批量编辑）",
    http={"method": "POST", "path": "/scenario-batch-update", "tags": ["scenario"]},
    tool=False,
)
async def scenario_batch_update(payload: schemas.ScenarioBatchUpdateIn,
                                ctx) -> schemas.ScenarioBatchUpdateOut:
    """W2（P1①）：一条循环覆盖选中的正常场景（MS ApiScenarioBatchRequest 批量编辑的等价面）。

    口径逐条镜像 api_definition_batch_update（D332，api_test/services.py:1307）：
    - **至少给一个字段**：project_public / version_set / tags_add / tags_remove 全缺 → 422。
      空列表按「没给」算——只给 tags_add=[] 什么都改不了，回 affected=N 是说假话。
    - **重复 id → 422 整批不动**（同 D251/D332：同一场景改两次没有第二种语义）。
    - **缺行/已回收 → 404 且列出缺的 ids**：分母用「用户勾的那批」，不许悄悄缩成「能改的
      那几条」。可见性逐行走 assert_row_visible——批量口不是私有条目的后门。
    - **version 逐行 +1**：批量不改就等于让「刚被批量改过」在别人的编辑请求里看不出来。
    - **标签是增删不是覆盖**：覆盖写法会静默清掉 N 行各自的标签（同 D332）。
    - **每行落一条 ScenarioRevision**：与单条 scenario_update 的历史口径一致（D262），
      批量不许成为「改了却查不到谁改的」的黑洞。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    tags_add = [t for t in (payload.tags_add or []) if (t or "").strip()]
    tags_remove = [t for t in (payload.tags_remove or []) if (t or "").strip()]
    if (payload.project_public is None and not payload.version_set
            and not tags_add and not tags_remove and payload.priority is None):
        raise ApiError("empty_update", "至少指定公开性、所属版本、优先级或标签增删", 422, {})
    uniq = list(dict.fromkeys(payload.scenario_ids))
    if len(uniq) != len(payload.scenario_ids):
        raise ApiError("validation_failed", "scenario_ids 不能重复", 422,
                       {"scenario_ids": payload.scenario_ids})
    # 版本只验「给的那个」：null 是解绑，不需要一个存在的版本（同单条 D296 那句）
    if payload.version_set and payload.version_id:
        await assert_version(ctx.db, payload.project_id, payload.version_id)
    rows = (await ctx.db.execute(select(Scenario).where(
        Scenario.project_id == payload.project_id,
        Scenario.id.in_(uniq),
    ).order_by(Scenario.id))).scalars().all()
    found = {r.id: r for r in rows}
    missing = [i for i in uniq if i not in found or found[i].status != "normal"]
    if missing:
        raise ApiError("not_found", "场景不存在（在回收站中的不可编辑）", 404,
                       {"scenario_ids": missing})
    # 前像在任何赋值之前取（s 是 ORM 行，改字段就是改它）——同单条 update 的 D262 坑。
    befores = {r.id: _revision_digest(r) for r in rows}
    for r in rows:
        # 可见性在写入之前逐行走：批量口不是私有条目的后门
        assert_row_visible(r, ctx, what="场景不存在")
        if payload.project_public is not None:
            r.project_public = payload.project_public
        if payload.version_set:
            r.version_id = payload.version_id
        if payload.priority is not None:
            r.priority = payload.priority
        if tags_add or tags_remove:
            cur = split_tags(r.tags)
            drop = {(t or "").strip() for t in tags_remove}
            merged = [t for t in cur if t not in drop]
            for t in tags_add:
                v = t.strip()
                if v not in merged:
                    merged.append(v)
            r.tags = join_tags(merged)
        r.version += 1
        r.updated_by = ctx.user_id
        ctx.db.add(ScenarioRevision(
            project_id=payload.project_id, scenario_id=r.id, version=r.version,
            actor_id=ctx.user_id,
            changed=[{"field": k, "before": befores[r.id][k], "after": v}
                     for k, v in _revision_digest(r).items()
                     if befores[r.id][k] != v],
        ))
    await ctx.db.flush()
    for r in rows:
        await _save_version_snapshot(ctx.db, r, created_by=ctx.user_id)
    await ctx.db.commit()
    return schemas.ScenarioBatchUpdateOut(ok=True, affected=len(rows))


async def _batch_rows(ctx, project_id: str, ids: list[str], want_status: str,
                      what: str) -> list:
    """批量取行并校验状态；任一不合规 → 404 + 具体 ids（整批不动）。

    `what` 是给用户看的短语：「不存在或已回收」/「不存在或不在回收站」。
    """
    uniq = list(dict.fromkeys(ids))
    if len(uniq) != len(ids):
        raise ApiError("validation_failed", "scenario_ids 不能重复", 422,
                       {"scenario_ids": ids})
    rows = (await ctx.db.execute(select(Scenario).where(
        Scenario.project_id == project_id, Scenario.id.in_(uniq)))).scalars().all()
    found = {s.id: s for s in rows}
    bad = [i for i in uniq if i not in found or found[i].status != want_status]
    if bad:
        raise ApiError("not_found", "有场景" + what, 404, {"scenario_ids": bad})
    for s in rows:
        assert_row_visible(s, ctx, what="场景不存在")
    return rows


@service(
    perm="scenario:delete", effect="destructive", name="scenario_batch_delete",
    description="批量放入回收站（全有或全无：任一不存在/已回收 → 404 整批不动）",
    http={"method": "POST", "path": "/scenario-batch-delete", "tags": ["scenario"]},
    resident=False,
)
async def scenario_batch_delete(payload: schemas.ScenarioBatchIn, ctx) -> BaseModel:
    """替代前端 N 次单删循环：要么整批进回收站，要么一行都没动。

    `updated_by` 逐行写删除人——回收站「删除人」列读的就是它（同单删）。

    D338 ③：任一场景还被**批外**的未回收场景当子场景引用 → 409 + blocked 清单，零写入。
    批内互指（A、B 都在这一批里，A 指 B）不算阻塞：一起进回收站正好是「这段编排整体停用」
    的语义，恢复也一起恢复——逐条单删反而能做到的事，批量不许更严。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:delete")
    assert ctx.db is not None
    rows = await _batch_rows(ctx, payload.project_id, payload.scenario_ids,
                             "normal", "不存在或已在回收站")
    refs = await _sub_refs_of(ctx, payload.project_id, [s.id for s in rows])
    blocked = [s for s in rows if (refs.get(s.id) or {}).get("count")]
    if blocked:
        raise _blocked_sub_batch(blocked, refs, action="回收")
    for s in rows:
        s.status = STATUS_RECYCLED
        s.updated_by = ctx.user_id
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="scenario:update", effect="write", name="scenario_batch_restore",
    description="批量从回收站恢复（全有或全无：任一不存在/不在回收站 → 404 整批不动）",
    http={"method": "POST", "path": "/scenario-batch-restore", "tags": ["scenario"]},
    resident=False,
)
async def scenario_batch_restore(payload: schemas.ScenarioBatchIn, ctx) -> BaseModel:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:update")
    assert ctx.db is not None
    rows = await _batch_rows(ctx, payload.project_id, payload.scenario_ids,
                             STATUS_RECYCLED, "不存在或不在回收站")
    for s in rows:
        s.status = "normal"
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


@service(
    perm="scenario:delete", effect="destructive", name="scenario_batch_purge",
    description="批量彻底删除回收站中的场景（物理删除；服务端验固定确认短语）",
    http={"method": "POST", "path": "/scenario-batch-purge", "tags": ["scenario"]},
    tool=False, resident=False,
)
async def scenario_batch_purge(payload: schemas.ScenarioBatchPurgeIn, ctx) -> BaseModel:
    """D256：回收站批量物理删除。

    单条 purge 的护栏是「逐字输入场景名」；批量里 N 个名字逐个输不现实，降级为固定
    短语「彻底删除」——但**服务端必须验**，不能只靠前端禁用按钮。先验短语再验行，
    保证「短语错」不会被行不存在/状态不对的错误掩盖。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:delete")
    assert ctx.db is not None
    if payload.confirm_word != "彻底删除":
        raise ApiError("confirm_word_mismatch",
                       "请逐字输入「彻底删除」以确认，未执行任何删除", 409,
                       {"expected": "彻底删除"})
    rows = await _batch_rows(ctx, payload.project_id, payload.scenario_ids,
                             STATUS_RECYCLED, "不存在或不在回收站")
    # D338 ③：批量硬删同样查引用，且**不给 force**（同单条 purge）。回收时 force 放行的
    # 场景到这里仍然拦住——回收 ≠ 解绑，物理删除之前必须真的没人指着它。
    refs = await _sub_refs_of(ctx, payload.project_id, [s.id for s in rows])
    blocked = [s for s in rows if (refs.get(s.id) or {}).get("count")]
    if blocked:
        raise _blocked_sub_batch(blocked, refs, action="彻底删除")
    # D262：批量彻底删除同样显式清历史（与单条 purge 同一口径，一次 IN 删净）。
    await ctx.db.execute(delete(ScenarioRevision).where(
        ScenarioRevision.scenario_id.in_([s.id for s in rows])))
    await _delete_version_snapshots(ctx.db, payload.project_id, [s.id for s in rows])
    for s in rows:
        await ctx.db.delete(s)
    await ctx.db.commit()
    return schemas.OkOut(ok=True)


def _ref_hit(kind: Any, ref: str, *, hit_case_ids: set[str] | None,
             hit_def_ids: set[str], hit_sub_ids: set[str] | None) -> bool:
    """一步的 (kind, ref) 是否命中查询目标——整条反查轴唯一的命中规则。

    三种 kind 各自只在自己的桶里比：拿 definition_id 去比 api_case 的 ref 恒不命中，
    拿 case_id 去比 scenario 的 ref 同理。落不到这三种 kind 的一步一律不算命中——
    否则一个带同名 ref 的 sleep/data_set 步骤会混进引用清单，删除保护就会拦错东西。
    """
    if kind == "api_case":
        return hit_case_ids is not None and ref in hit_case_ids
    if kind == SCENARIO_KIND:
        return hit_sub_ids is not None and ref in hit_sub_ids
    if kind in ("ui_case", "adb_case"):
        return ref in hit_def_ids
    return False


@service(
    perm="scenario:read", effect="read", name="scenario_references",
    description="查引用某用例/接口定义/子场景的未回收场景（含命中步骤 key 列表；供接口详情「场景引用」Tab 与场景详情「被引用」区）",
    http={"method": "GET", "path": "/scenario-references", "tags": ["scenario"]},
)
async def scenario_references(payload: schemas.ScenarioReferencesIn, ctx) -> schemas.ScenarioReferencesOut:
    if not (payload.case_id or payload.definition_id or payload.sub_scenario_id):
        raise ApiError("validation_failed", "case_id / definition_id / sub_scenario_id 必须至少给一个", 422)
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:read")
    assert ctx.db is not None
    # definition_id 是**接口定义**的 id，而 step_graph 里 api_case 步骤的 ref 是**用例** id
    # （见 _ref_hit：definition_ids 只喂 ui_case/adb_case）。直接拿定义 id 去比 ref 恒不命中，
    # 「场景引用」Tab 就会对每个接口都显示「暂无引用」——一个骗人放心删的假空态，比报错更坏。
    # 所以先把定义展开成它下面的未回收用例，再按用例 ref 查。
    # definition_id 同时继续喂 hit_def_ids：ui_case/adb_case 步骤的 ref 走的是这个桶——注意桶名
    # 与内容不一致：那两步的 ref 是**用例** id（`ui_case_resolve` 入参就是 case_id），1B 把它塞进
    # definition_ids 通道至今没改（`ui_test/case_services.py:_scenario_refs` 把这段写成了测试口径）。
    # 接口侧不能顺手砍掉这条通路：test_ui_case.py 与 test_d338_scenario_ref_save_guard.py 各钉一头。
    hit_case_ids: set[str] = set()
    hit_def_ids: set[str] = set()
    if payload.case_id:
        hit_case_ids.add(payload.case_id)
    if payload.definition_id:
        hit_def_ids.add(payload.definition_id)
        rows_ = (await ctx.db.execute(
            select(API_CASE.c.id).where(API_CASE.c.project_id == payload.project_id,
                                        API_CASE.c.definition_id == payload.definition_id,
                                        API_CASE.c.status == "normal")
        )).all()
        hit_case_ids.update(r[0] for r in rows_)
    found = await _scan_refs(ctx.db, payload.project_id,
                             hit_case_ids=hit_case_ids or None,
                             hit_def_ids=hit_def_ids,
                             hit_sub_ids=({payload.sub_scenario_id}
                                         if payload.sub_scenario_id else None))
    # 响应形状仍是「一场景一行」：一个场景同时引用多个目标时，各桶的行按场景合并、
    # step_keys 取并集——Tab 上「谁引用了它」按场景列才读得懂，按引用对列会出现同一场景多行。
    merged: dict[str, schemas.ScenarioReferenceItem] = {}
    for bucket in found.values():
        for it in bucket:
            keep = merged.get(it.scenario_id)
            if keep is None:
                merged[it.scenario_id] = it.model_copy()
            else:
                keep.step_keys = sorted(set(keep.step_keys) | set(it.step_keys))
    items = list(merged.values())
    # 稳定排序：优先级字典序 + 场景 id（避免同一数据下列表顺序随机抖动）
    items.sort(key=lambda x: (x.sort, x.scenario_id))
    return schemas.ScenarioReferencesOut(items=items)


async def _scan_refs(db, project_id: str, *, hit_case_ids: set[str] | None,
                     hit_def_ids: set[str], hit_sub_ids: set[str] | None,
                     exclude_ids: set[str] | None = None
                     ) -> dict[str, list[schemas.ScenarioReferenceItem]]:
    """一趟扫完全项目**未回收**场景，按被引用 id 归组。返回 {被引用 id: [引用者]}。

    这是引用反查的唯一实现，三个出口共用它（各自只补自己那层的口径）：
    - `scenario_references`（HTTP）：单个 id → 一个桶；
    - `scenario_case_refs`（接口/元素侧删除保护）：批量 id，再经 `_ref_groups` 加权限口径；
    - `_sub_refs_of`（场景自己的回收保护）：同上，再加 `exclude_ids` 排除自己。

    命中规则只有 `_ref_hit` 一份：api_case 步骤的 ref 是 case_id、ui_case/adb_case 的是定义
    id、scenario 的是子场景 id（D338 ③）——三个模块的 docstring 都指到这里，别再开第二份。

    不用 visible_clause：删除保护的口径必须比「看得见」更宽——别人的私有场景也指着
    这条资产，删了它照样是坏的。可见性只影响**能不能说出名字**（见 details_hidden）。

    `exclude_ids` 只给场景轴用：被引用者与引用者是同一张表，回收 X 时「X 自己指着 X」
    不该算成「别人还指着 X」（那条自引用本就该在保存期被 scenario_ref_cycle 拦掉，
    真在老数据里出现了也不该让 X 永久删不掉）。用例/定义轴没有这种同源关系，不传即不排除。
    """
    out: dict[str, list[schemas.ScenarioReferenceItem]] = {}
    if not (hit_case_ids or hit_def_ids or hit_sub_ids):
        return out
    rows = (await db.execute(
        select(Scenario).where(Scenario.project_id == project_id, Scenario.status == "normal")
    )).scalars().all()
    for s in rows:
        if exclude_ids and s.id in exclude_ids:
            continue
        if not isinstance(s.step_graph, dict):
            continue
        for node, _parent, _depth in iter_nodes(s.step_graph):
            ref = str(node.get("ref") or "")
            if not ref:
                continue
            if not _ref_hit(node.get("kind"), ref, hit_case_ids=hit_case_ids,
                            hit_def_ids=hit_def_ids, hit_sub_ids=hit_sub_ids):
                continue
            node_key = str(node.get("key") or "")
            bucket = out.setdefault(ref, [])
            # 同一场景里多处引用同一目标只出一条，key 合并（引用表按场景一行才读得懂）
            found = next((i for i in bucket if i.scenario_id == s.id), None)
            if found is None:
                bucket.append(schemas.ScenarioReferenceItem(
                    scenario_id=s.id, scenario_name=s.name, step_keys=[node_key],
                    sort=s.priority or "P2"))
            else:
                found.step_keys.append(node_key)
    for bucket in out.values():
        for it in bucket:
            it.step_keys = sorted(set(it.step_keys))
        bucket.sort(key=lambda x: (x.sort, x.scenario_id))
    return out


def _ref_groups(found: dict[str, list[schemas.ScenarioReferenceItem]],
                may_see: bool) -> schemas.ScenarioCaseRefsOut:
    """把「id → 引用者清单」折成删除保护的回包（refs 出口与场景自身保护共用）。

    两条口径写在这里而不是各调用点写一遍：count 永远照报（拦不拦由**数据**决定，不由
    查看引用所需的权限决定，否则没有场景权限的人反而能绕开保护直接删）；明细按
    scenario:read 决定给不给；有引用但看不见名字时 details_hidden=True —— 「查不到是谁」
    要说出口，不能退化成「没人引用」这种会让人误删的假安慰。
    """
    groups = [schemas.ScenarioRefGroup(ref_id=rid, count=len(items),
                                       items=items if may_see else [])
              for rid, items in sorted(found.items()) if items]
    return schemas.ScenarioCaseRefsOut(
        groups=groups, details_hidden=not may_see and any(g.count for g in groups))


async def _sub_refs_of(ctx, project_id: str, scenario_ids: list[str]) -> dict[str, dict]:
    """D338 ③：谁把「这些场景」当子场景步骤。返回 {被引用场景 id: {count, scenarios, hidden}}。

    与 api_test 的 `_scenario_refs` 同形状，但这里是**同模块直调扫描器**——跨模块才需要
    经 REGISTRY（契约 1），本模块绕一圈注册表只会多一次无谓的模型校验。

    `exclude_ids` 排掉被删集合自己：回收 X 时「X 自己指着 X」不算「别人还指着 X」，
    否则一条历史遗留的自引用会让那个场景永久删不掉。
    """
    ids = [s for s in dict.fromkeys(scenario_ids) if s]
    if not ids:
        return {}
    found = await _scan_refs(ctx.db, project_id, hit_case_ids=None, hit_def_ids=set(),
                             hit_sub_ids=set(ids), exclude_ids=set(ids))
    may_see = match_perm(ctx.perms, "scenario:read")
    out: dict[str, dict] = {}
    for rid, items in found.items():
        if not items:
            continue
        out[rid] = {"count": len(items),
                    "scenarios": [i.model_dump() for i in items] if may_see else [],
                    "hidden": not may_see}
    return out


def _blocked_sub(ref: dict, *, action: str, scenario_id: str) -> ApiError:
    """「被别的场景当子场景引用」拼成 409：点名引用者与命中步骤，用户才有的可解。

    软删（回收）给 force 出口，硬删（彻底删除）不给——回收可回退，断掉的步骤还能靠恢复
    源场景缓过来；purge 之后父那一步只剩一条运行时的 error，没有任何退路。
    与 api_test.case_services._blocked 同手感（那边是「用例被场景引用」，这边是「场景被场景引用」）。
    """
    details: dict = {"scenario_id": scenario_id, "count": ref["count"],
                     "scenarios": ref["scenarios"]}
    if ref["hidden"]:
        return ApiError("referenced_by_scenario",
                        "该场景被 " + str(ref["count"]) + " 个未回收场景当作子场景引用，不能"
                        + action + "；引用明细需要 scenario:read 权限，请联系有该权限的成员先解绑",
                        409, {**details, "reason": "missing_scenario_read"})
    names = "、".join("「" + s["scenario_name"] + "」步骤 " + "、".join(s["step_keys"])
                      for s in ref["scenarios"][:5])
    more = " 等 " + str(ref["count"]) + " 个场景" if ref["count"] > 5 else ""
    head = "该场景被 " + str(ref["count"]) + " 个未回收场景当作子场景引用：" + names + more
    tail = ("；先在父场景里改掉这一步，或确认要连带断掉这些步骤后带 force=true 重试"
            if action == "回收" else
            "；彻底删除不可回退，请先在父场景里改掉这一步（回收站里的场景也一样：回收 ≠ 解绑）")
    return ApiError("referenced_by_scenario", head + tail, 409, details)


def _blocked_sub_batch(rows: list[Scenario], refs: dict[str, dict], *,
                       action: str) -> ApiError:
    """批量回收/批量彻底删除的 409：点名**哪几个**场景被引用、被谁引用，整批不动。

    与单删的 `_blocked_sub` 分开写而不是套循环：批量里 N 份清单叠一个错误必须一次说清，
    逐个抛会让第一个失败者掩盖后面那几个（用户修完一个又撞上下一个）。
    **不提供批量 force**——强删必须逐个过「你已看见这一个的引用清单」那段确认
    （api_case_batch_delete 同裁定）。
    """
    details_list: list[dict] = []
    hidden = False
    for s in rows:
        ref = refs.get(s.id) or {}
        if not ref.get("count"):
            continue
        item: dict = {"scenario_id": s.id, "name": s.name, "count": ref["count"],
                      "scenarios": ref["scenarios"]}
        if ref["hidden"]:
            item["hidden"] = True
            hidden = True
        details_list.append(item)
    names = "、".join("「" + d["name"] + "」" for d in details_list[:5])
    more = " 等 " + str(len(details_list)) + " 个场景" if len(details_list) > 5 else ""
    details: dict = {"blocked": details_list}
    if hidden:
        details["reason"] = "missing_scenario_read"
    return ApiError(
        "referenced_by_scenario",
        "有 " + str(len(details_list)) + " 个场景被未回收场景当作子场景引用：" + names + more
        + "；整批未执行任何" + action + "，请先在父场景里改掉这些步骤",
        409, details)


@service(
    perm="scenario:read", effect="read", name="scenario_case_refs",
    description="批量查引用这些用例/接口定义的未回收场景（供删除保护内部调用；无 scenario:read 时数量照报、明细隐瞒）",
    http=None, tool=False, resident=False,
)
async def scenario_case_refs(payload: schemas.ScenarioCaseRefsIn, ctx) -> schemas.ScenarioCaseRefsOut:
    """删除保护的引用查询（1B Review Focus 9 勘误后的 ①② 两条都走这里）。

    与 scenario_references 的两点有意分歧：① 批量入参（数据集删除会牵出一批用例，
    逐个问是 N+1 次全场景扫）；② 不因缺 scenario:read 而 403。两条都落在 `_ref_groups`。

    D338 ③ 的场景回收保护**不**走这个服务：调用方就在本模块，直接调 `_scan_refs`
    即可（跨模块才需要经 REGISTRY，见 api_test.case_services._scenario_refs）。
    """
    await ensure_project_access(ctx, payload.project_id)  # 只查归属，不 require scenario:read
    assert ctx.db is not None
    found = await _scan_refs(ctx.db, payload.project_id,
                             hit_case_ids=set(payload.case_ids) or None,
                             hit_def_ids=set(payload.definition_ids), hit_sub_ids=None)
    return _ref_groups(found, match_perm(ctx.perms, "scenario:read"))


@service(
    perm="scenario:read", effect="read", name="scenario_resolve",
    description="解析子场景的可执行形态（图 + 变量层 + 执行策略）；供场景执行引擎内部调用",
    http=None, tool=False, resident=False,
)
async def scenario_resolve(payload: schemas.ScenarioResolveIn,
                           ctx) -> schemas.ScenarioResolveOut:
    """D338 执行引擎出口：`scenario` 步骤取被引用场景的那几样。

    与 `scenario_get` 的分工同 `api_case_resolve` 对 `api_case_get`：详情给人看（含 live
    issues、关注人、版本号），resolve 给引擎跑（只有可执行所需的那几件）。共用一份读取
    路径的代价是「界面看到的图」与「实际跑的图」可能分叉，所以这里也走 `_scen` +
    `assert_row_visible` —— 可见性口径一处定义，两处不许各写一遍。

    回收站场景一律 not_found：引用一个回收站里的场景执行，与引用一个已 purge 的场景在
    执行侧没有区别（都不该跑）；「保存期就拦住回收站引用」是 check_scenario_refs 的
    scenario_ref_unresolved 的活，不是运行时替它兜。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:read")
    assert ctx.db is not None
    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status == STATUS_RECYCLED:
        raise ApiError("not_found", "场景不存在（在回收站）", 404, {"scenario_id": s.id})
    return schemas.ScenarioResolveOut(
        scenario_id=s.id, scenario_name=s.name,
        step_graph=s.step_graph if isinstance(s.step_graph, dict) else {},
        variables={str(k): str(v) for k, v in (s.variables or {}).items()},
        var_types={str(k): str(v) for k, v in (s.var_types or {}).items()},
        fail_fast=bool(s.fail_fast), max_runtime_ms=s.max_runtime_ms,
        common_assertions=list(s.common_assertions or []))


# ══════════════════════════ T11：执行 / 调试 / 取消 / 单步重跑 ══════════════════════════
#
# 分工重申：@service 只做「资格判定 + 参数口径 + 投递」，编排在 orchestration，
# 引擎在 engine/。run_rerun_step 例外——单步重跑是同步等待的（run_single_step 本就
# await 到终态，裁定⑤），所以 web 进程必须装载引擎：这不是对 R42「web 不加载引擎」
# 的背叛——那条纪律约束的是**批量执行**的投递路径（celery 档下 web 连引擎都不 import）；
# 重跑一次只跑一步、当场回结果，硬套 worker 队列只会把一个同步交互拆成轮询。

# 仅供测试注入（1A set_debug_transport 同款，裁定②）。类型写成 object 会让调用点
# 报「object not callable」，而它确实是零参工厂（tests 注入 lambda: ASGITransport(...)）。
_transport_factory: Callable[[], Any] | None = None


def set_debug_transport(factory) -> None:
    global _transport_factory
    _transport_factory = factory


def _actor_from(ctx) -> dict:
    """身份快照随 run 走（T9 裁定：由触发点携带，orchestration 不反查 IAM）。"""
    return {"user_id": ctx.user_id, "user_name": ctx.user_name,
            "is_system_admin": bool(ctx.is_system_admin), "perms": set(ctx.perms or set()),
            "entry": ctx.entry}


async def _env_name_for(ctx, project_id: str, env_id: str | None) -> str | None:
    """run 行的 env_name 展示快照：经注册表问 env 模块（契约 1）。

    env_id 给了就必须解析得出——「选了个不存在/没权限的环境」要在**点运行的时候**
    失败，而不是让 run 出生后再在执行期报「环境不可用」。
    """
    if not env_id:
        return None
    from app.core.registry import REGISTRY

    spec = REGISTRY.get("env_resolve")
    if spec is None:
        raise ApiError("internal_error", "env_resolve 未注册（服务尚未初始化完成）", 500)
    out = await spec.handler(spec.model.model_validate({"project_id": project_id,
                                                        "env_id": env_id}), ctx)
    return out.model_dump().get("env_name") or None


@service(
    perm="scenario:run", effect="write", name="scenario_run",
    description="执行场景：建 queued run 并投递给 worker（inline 档为同进程协程）；"
                "trigger 由入口自动决定（HTTP=manual，Agent=agent），调用方不可自选",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/run", "tags": ["scenario"]},
)
async def scenario_run(payload: schemas.ScenarioRunIn, ctx) -> schemas.RunEnqueueOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:run")
    assert ctx.db is not None
    from app.modules.scenario.orchestration import enqueue

    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status != "normal":
        raise ApiError("not_found", "场景不存在（在回收站）", 404, {"scenario_id": s.id})
    env_id = payload.env_id
    if env_id is None and payload.env_group_id:
        env_id = await _group_first_env_id(ctx.db, payload.project_id, payload.env_group_id)
    env_id = env_id or s.env_id
    env_name = await _env_name_for(ctx, payload.project_id, env_id)
    # P1③：本次运行选资源池 → 真校验（不存在/跨项目/已停用 400）+ 快照记 id+名。
    # 没给池就什么都不做（与 R-6「有池才校验」同口径），fail_fast 覆写同理只在真给了时落。
    pool_ref: tuple[str, str] | None = None
    if payload.resource_pool_id is not None:
        pool_ref = await _pool_ref(ctx.db, payload.project_id, payload.resource_pool_id)
    # trigger 是事实记录（裁定⑥）：入口是什么就写什么；schedule 是第三种真实入口
    # （计划定时执行经本服务建子 run，entry="schedule" → trigger="schedule"）。
    trigger = trigger_from_entry(ctx.entry)
    rec = await enqueue(ctx.db, project_id=payload.project_id, subject_id=s.id,
                        subject_name=s.name, trigger=trigger, created_by=ctx.user_id,
                        env_id=env_id, env_name=env_name,
                        max_runtime_ms=s.max_runtime_ms, actor=_actor_from(ctx),
                        transport=_transport_factory() if _transport_factory else None,
                        plan_id=ctx.plan_id, report_id=ctx.report_id,
                        fail_fast=payload.fail_fast,
                        resource_pool_id=pool_ref[0] if pool_ref else None,
                        resource_pool_name=pool_ref[1] if pool_ref else None)
    rid = rec.id  # 先取标量（commit 过期实例的坑，同 T9）
    return schemas.RunEnqueueOut(run_id=rid, status=rec.status)


@service(
    perm="scenario:run", effect="write", name="scenario_debug",
    description="调试场景：跑**传入**的 step_graph（未保存也许可 debug，§11.5.6）；"
                "trigger=debug，图随 run 行快照自包含，不回写「最近结果」",
    http={"method": "POST", "path": "/scenarios/{scenario_id}/debug", "tags": ["scenario"]},
)
async def scenario_debug(payload: schemas.ScenarioDebugIn, ctx) -> schemas.RunEnqueueOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:run")
    assert ctx.db is not None
    from app.modules.scenario.orchestration import enqueue

    s = await _scen(ctx.db, payload.project_id, payload.scenario_id)
    assert_row_visible(s, ctx, what="场景不存在")
    if s.status != "normal":
        raise ApiError("not_found", "场景不存在（在回收站）", 404, {"scenario_id": s.id})
    # 保存期同一口径的校验（T4 validate + D338 跨图四条）：画布问题面板的 issue 原样带回 422。
    # 跨图四条在调试这一道也量：草稿图里新增一条会成环的引用，保存被拦、调试却能投进队列，
    # 那「跑出来的结果」与「保存不了的图」就是两套结论。self_id=本次调试的场景（草稿里指回
    # 自己的那一步要靠它认出环，见 _sub_graph_hook）。
    issues = await _all_issues(ctx.db, payload.graph, project_id=payload.project_id,
                               self_id=s.id)
    if issues:
        raise ApiError("validation_error", "调试图校验未通过：共 " + str(len(issues)) +
                       " 个问题", 422, {"issues": issues})
    env_id = payload.env_id
    if env_id is None and payload.env_group_id:
        env_id = await _group_first_env_id(ctx.db, payload.project_id, payload.env_group_id)
    env_id = env_id or s.env_id
    env_name = await _env_name_for(ctx, payload.project_id, env_id)
    # 快照三件套同源（T11 裁定①）：graph/variables 本来就取草稿，fail_fast 也是草稿的一部分——
    # 抽屉显示草稿策略而执行用库里旧策略，同一个函数里自相矛盾，截图即穿帮。
    # None=本次没改，继承保存行；入队后快照自包含，_run_claimed 只读快照。
    # T20b：common_assertions 也在入队时解析进快照（取保存行——公共断言在场景级面板编辑，
    # 调试抽屉不携带草稿值）：debug 与 manual 同路都读快照，行在执行前被改也不漂移（裁定①）。
    # D352：var_types（参数化类型层）同 common_assertions 一样取保存行、随快照自包含——
    # 类型层是场景级配置，调试抽屉不携带草稿值；_run_claimed 只读快照做 LIST 展开。
    # D392：CSV 数据集（场景级配置）同 var_types 取保存行、随快照自包含——调试抽屉不携带
    # 草稿值；_run_claimed 只读快照做 N 趟循环（入队快照记了 tree_dataset＝走快照键而非活行，
    # 入队后编辑数据集不漂移，裁定①）。
    snapshot = {"graph": payload.graph, "variables": dict(payload.variables or {}),
                "var_types": dict(s.var_types or {}),
                "tree_dataset": s.tree_dataset,
                "fail_fast": bool(s.fail_fast) if payload.fail_fast is None
                else payload.fail_fast,
                "common_assertions": list(s.common_assertions or [])}
    rec = await enqueue(ctx.db, project_id=payload.project_id, subject_id=s.id,
                        subject_name=s.name, trigger="debug", created_by=ctx.user_id,
                        env_id=env_id, env_name=env_name,
                        max_runtime_ms=s.max_runtime_ms, actor=_actor_from(ctx),
                        transport=_transport_factory() if _transport_factory else None,
                        request_snapshot=snapshot,
                        request_snapshot_grade="blueprint",
                        # R-1 T2：调试不传 plan_id（D374 的裁定：试跑不是计划成员），这里也不
                        # 该漏掉 report_id 这一格——ctx 里有就如实传，HTTP 的 ctx 恒 None。
                        report_id=ctx.report_id)
    rid = rec.id
    return schemas.RunEnqueueOut(run_id=rid, status=rec.status)


# D164 裁定①：取消钥匙按 run 的域解析 = 三个执行门位的逐字镜像（scenario_run / ui_case_run /
# adb_case_run 的 perm，逐字相等由 test_d164 对 REGISTRY 实钉）；未知域 fail closed（宁抛不装绿）。
_RUN_CANCEL_PERM = {"scenario": "scenario:run", "ui_case": "ui:case:run", "ui_scenario": "ui:scenario:run", "adb_case": "adb:case:run"}


@service(
    perm="scenario:run", effect="write", name="run_cancel",
    description="取消执行中的 run：置取消旗（步骤边界生效，§8.2）；已完成步骤保留可读",
    http={"method": "POST", "path": "/runs/{run_id}/cancel", "tags": ["scenario"]},
    resident=False, dynamic_perm=True,
)
async def run_cancel(payload: schemas.RunCancelIn, ctx) -> schemas.RunCancelOut:
    await ensure_project_access(ctx, payload.project_id)
    assert ctx.db is not None
    from app.core.eventbus import get_bus
    from app.modules.execution.models import RunRecord
    from app.modules.scenario.engine.events import request_cancel

    rec = (await ctx.db.execute(
        select(RunRecord).where(RunRecord.id == payload.run_id,
                                RunRecord.project_id == payload.project_id)
    )).scalars().first()
    if rec is None:
        raise ApiError("not_found", "运行不存在", 404, {"run_id": payload.run_id})
    perm = _RUN_CANCEL_PERM.get(rec.subject_type)  # D164：先读行、域定钥匙；未知域 fail closed
    if perm is None:
        raise ApiError("ungoverned_subject", "该 run 的域（" + rec.subject_type + "）没有已知的执行权限位可以治理取消",
                       403, {"subject_type": rec.subject_type})
    ctx.require(perm)
    if rec.status in ("passed", "failed", "error", "cancelled", "fake_error"):
        # 取消一个跑完的 run 是用户点错了，不是成功 no-op（裁定④）：说清楚。
        raise ApiError("already_finished", "运行已结束（" + rec.status + "），无需取消",
                       409, {"run_id": payload.run_id, "status": rec.status})
    await request_cancel(get_bus(), payload.run_id)
    rec.cancel_requested = 1
    await ctx.db.commit()
    return schemas.RunCancelOut(ok=True, status=rec.status)


@service(
    perm="scenario:run", effect="write", name="run_rerun_step",
    description="单步重跑：从来源 run 的落库快照重建上下文只跑该步（§8.3）；"
                "同步等待，响应即终态；明细缺失 409 snapshot_missing",
    http={"method": "POST", "path": "/runs/{run_id}/rerun-step", "tags": ["scenario"]},
    resident=False,
)
async def run_rerun_step(payload: schemas.RerunStepIn, ctx) -> schemas.RerunStepOut:
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:run")
    assert ctx.db is not None
    from app.modules.execution.models import RunRecord
    from app.modules.scenario.engine.runner import run_single_step

    src = (await ctx.db.execute(
        select(RunRecord.id).where(RunRecord.id == payload.run_id,
                                   RunRecord.project_id == payload.project_id)
    )).first()
    if src is None:
        raise ApiError("not_found", "运行不存在", 404, {"run_id": payload.run_id})
    new_id = await run_single_step(
        ctx.db, project_id=payload.project_id, source_run_id=payload.run_id,
        step_key=payload.step_key, row_no=payload.row_no, env_id=payload.env_id,
        transport=_transport_factory() if _transport_factory else None,
        actor=_actor_from(ctx), trigger="manual", created_by=ctx.user_id,
        # R-1 T2：重跑出的是一条**新 run**，它属于哪份报告由调用现场决定，所以走 ctx 透传
        # 而不是继承源 run（源 run 的 report_id 是那份已定稿的账）。HTTP ctx 恒 None。
        report_id=ctx.report_id)
    # 先取标量：run_single_step 内部多次 commit 会过期实例
    new = await ctx.db.get(RunRecord, new_id)
    return schemas.RerunStepOut(run_id=new_id, status=new.status,
                                rerun_of=payload.run_id)


# D336（审计 A7′）：只重跑失败步骤 = run_rerun_step 的批处理腿。
# 「整报告重跑」不在这里，是**有意的**：`task_rerun`（taskcenter/services.py:249）早已按
# subject_type 分派到 scenario/ui/adb 三条真执行路，那才是整跑的唯一出口。在 scenario 里
# 再开一条 = 第二条执行入口 + 第二份手写域枚举（第 11 道差集点名的「同一枚举两端手写」形状），
# 未来两处漂移。所以本服务只做「失败步批处理」这件确实没有的新事。
#
# 判定词表（裁定③）：只重跑 fold 后是 fail/error 的**顶层**步骤。
# - `skip` 不自动重跑：MS 的 `scenarioReRun` 把 `unExecuteTotal>0` 也算进重跑集
#   （ApiScenarioRerunService.java:139-191，只读取证）。我们不做——skip 有两种来源（fail_fast
#   挡下的、条件分支不成立的），后者重跑会执行一条本不该跑的路。改成只报数
#   （`not_rerun_skipped`），要不要跑由人点单步重跑决定。
# - `fake_error` 不重跑：D325 已裁「误报＝已执行、已知问题、这次不追究」，把它拉进重跑集
#   等于让一次判定作废。词表口径统一住在 shared/fake_error.STEP_NOT_FAILING，但这里是
#   「白名单」不是「黑名单」，所以正面列出 fail/error 而不是取非。
# - 与 report_get 的节点折叠同源（row_no=0 行优先，缺失时展开行归并）但**自己算**：
#   report_get 是 api:run:read 的读面，借它的返回值等于让写操作依赖另一个门的投影形状；
#   两处口径一旦分叉就会出现「报告页显示通过、重跑却把它当失败」这种最难查的矛盾。
_RERUN_RERUNNABLE = ("fail", "error")


def _rerun_failed_targets(sg: Any, rows: list) -> tuple[list[str], int]:
    """折叠出「该重跑的顶层步骤 step_key」+ 被 skip 掉的顶层步骤数。

    顺序是**图的执行顺序**（不排序不分组）：重跑顺序与原始顺序一致，人才能拿几份报告逐步对。
    只认顶层节点（parent 为空）——容器整棵子树随自身重跑（run_single_step 把 children 原样
    带上），子步单独重跑会拿到一个没有容器上下文的半截快照。
    """
    order: list[str] = []  # 顶层节点 key，按图的执行顺序
    if isinstance(sg, dict):
        for n, parent_key, _d in iter_nodes(sg):
            k = str(n.get("key") or "")
            if k and parent_key is None:  # 只认顶层：iter_nodes 的第二位就是父 key
                order.append(k)
    by_key: dict[str, list[tuple[int, str]]] = {}
    for sr in rows:
        by_key.setdefault(sr.step_key, []).append((int(sr.row_no), str(sr.status)))
    # 自己排序，不指望调用方给的顺序：折叠规则是「按 row_no 升序取首个非 pass」，把它交给
    # SQL 的返回顺序＝口径由 InnoDB 选哪条索引决定。实测（§131 变异 A8）：删掉
    # run_rerun_failed 里那句 .order_by(step_key,row_no) 全绿，因为
    # uq_step_run_key_row(run_id,step_key,row_no) 本来就按这个顺序返回——那条腿绿是索引
    # 替它兜着，不是有门；口径写在这里才既与 report_get 一致、又不靠索引脸色。
    for st in by_key.values():
        st.sort(key=lambda t: t[0])

    def folded(key: str) -> str | None:
        st = by_key.get(key) or []
        base = [s for rn, s in st if rn == 0]
        if base:
            return base[0]
        expanded = [s for rn, s in st if rn > 0]
        if not expanded:
            return None  # 图上有节点但零明细＝没执行过：既不重跑也不算 skip
        return "pass" if all(s == "pass" for s in expanded) else next(
            s for s in expanded if s != "pass")

    targets: list[str] = []
    skipped = 0
    for key in order:
        status = folded(key)
        if status in _RERUN_RERUNNABLE:
            targets.append(key)
        elif status == "skip":
            skipped += 1
    return targets, skipped


@service(
    perm="scenario:run", effect="write", name="run_rerun_failed",
    description="只重跑失败步骤：把来源报告里 fold 后为 fail/error 的顶层步骤逐个走单步重跑，"
                "每步各自成一份新报告，原报告一律不改写（§14 审计事实）。无失败步 409 "
                "nothing_to_rerun；重建失败的步骤在响应里以错误码占位、不静默丢条。",
    http={"method": "POST", "path": "/runs/{run_id}/rerun-failed", "tags": ["scenario"]},
    resident=False,
)
async def run_rerun_failed(payload: schemas.RerunFailedIn, ctx) -> schemas.RerunFailedOut:
    """一批失败步 → N 份子报告。

    原报告不改写（裁定①）：MS 在原报告里删旧结果再 merge（`deleteHisReportResult` +
    `marge()`，只读取证），我们每次重跑产新 run 并在 `stats.rerun_of` 记来源。理由是 §14
    「执行记录是审计事实」——同一份报告两次内容不同，等于把结论变成可覆写的草稿。
    代价是「一份报告 = 最终结论」在 MS 那边成立、在这边要看 lineage，这是有意分歧。

    只服务场景报告（裁定②）：ui/adb 的 summary_graph 是各自域手写的单节点图
    （ui_test/debug_services.py:349、adb_test/debug_services.py:359），节点**没有 ref**，
    引擎的 h_ui_case/h_adb_case 拿不到引用就跑不起来。所以那里如实 422，而不是先建一个
    注定 error 的子 run 再告诉你「重跑失败」——那是把「这条路不存在」伪装成「这条路跑挂了」。
    前端报告页的同一条规则长在 `isCmdRow`（reportDetail.tsx:418）：两处口径一致。
    """
    await ensure_project_access(ctx, payload.project_id)
    ctx.require("scenario:run")  # 与 run_rerun_step 同一把钥匙：同一件事的批处理不该更松
    assert ctx.db is not None
    from app.modules.execution.models import RunRecord, RunStepResult
    from app.modules.scenario.engine.runner import run_single_step

    src = (await ctx.db.execute(
        select(RunRecord).where(RunRecord.id == payload.run_id,
                                RunRecord.project_id == payload.project_id)
    )).scalars().first()
    if src is None:
        raise ApiError("not_found", "运行不存在", 404, {"run_id": payload.run_id})
    if src.subject_type != "scenario":
        raise ApiError("rerun_unsupported",
                       "只有场景报告能按失败步骤重跑（" + src.subject_type +
                       " 报告的步骤没有可重建的引擎引用）；整跑请到任务中心重跑",
                       422, {"subject_type": src.subject_type})
    rows = (await ctx.db.execute(
        select(RunStepResult).where(RunStepResult.run_id == src.id)
        # 排序与 report_get 逐字相同（report_services.py:329）：无 base 行时「取首个非 pass」
        # 是按 row_no 升序取的，换了顺序就可能把一份 fail(row1)+skip(row2) 的数据集节点
        # 归并成 skip（于是不重跑）。口径同源不只是判定规则同源，也包括喂给规则的那张表。
        .order_by(RunStepResult.step_key, RunStepResult.row_no)
    )).scalars().all()
    targets, skipped = _rerun_failed_targets(src.summary_graph, list(rows))
    if not targets:
        raise ApiError("nothing_to_rerun",
                       "这份报告里没有失败或错误的步骤可重跑", 409, {"run_id": src.id})
    transport = _transport_factory() if _transport_factory else None
    actor = _actor_from(ctx)
    children: list[schemas.RerunFailedChild] = []
    for key in targets:
        try:
            new_id = await run_single_step(
                ctx.db, project_id=payload.project_id, source_run_id=src.id,
                step_key=key, env_id=None, transport=transport, actor=actor,
                trigger="manual", created_by=ctx.user_id,
                # R-1 T2：与 run_rerun_step 同一格、同一个理由（每条子 run 都问当场 ctx，
                # 不抄源 run 的 report_id）。
                report_id=ctx.report_id)
        except ApiError as e:
            # 重建失败的那步没有 run：run_single_step 在建 run **之前**就挡住（T9 不留孤儿
            # run）。这里必须给它留一条，否则「重跑 3 步、1 步没出生」在响应里只剩 2 条。
            children.append(schemas.RerunFailedChild(step_key=key, status=e.code,
                                                     message=(e.message or "")[:300]))
            continue
        rec = await ctx.db.get(RunRecord, new_id)
        children.append(schemas.RerunFailedChild(step_key=key, run_id=new_id,
                                                 status=rec.status if rec else "error"))
    # 整份结论：任一步没跑成（重建失败）或有子 run 没过 ⇒ failed。全过才是 passed——
    # 「重跑 3 步、1 步重建失败」报成 passed 是假绿（记忆「工具假绿」同族）。
    ok = all(c.run_id is not None and c.status == "passed" for c in children)
    return schemas.RerunFailedOut(rerun_of=src.id, status="passed" if ok else "failed",
                                  runs=children, not_rerun_skipped=skipped)
